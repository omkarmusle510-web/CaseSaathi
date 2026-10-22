-- Forward migration: Optional Trusted Circle, email invitations, in-app
-- existing-account requests, discovery opt-in, and phone-ready contact state.
-- Do not edit previously applied migrations (0011, 0012, 0013).

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

-- 1. Discovery opt-in preferences on zenom_security_profiles.
-- Phone numbers stored for discovery remain unverified contact attributes in
-- this phase and never prove account ownership.
alter table public.zenom_security_profiles
  add column if not exists discoverable_by_email boolean not null default false,
  add column if not exists discoverable_by_phone boolean not null default false,
  add column if not exists discovery_phone_e164 text,
  add column if not exists discovery_phone_verified_at timestamptz;

alter table public.zenom_security_profiles
  drop constraint if exists zenom_security_profiles_discovery_phone_check;
alter table public.zenom_security_profiles
  add constraint zenom_security_profiles_discovery_phone_check
  check (
    discovery_phone_e164 is null
    or discovery_phone_e164 ~ '^\+[1-9][0-9]{7,14}$'
  );

create index if not exists zenom_security_profiles_discovery_phone_idx
  on public.zenom_security_profiles(discovery_phone_e164)
  where discoverable_by_phone = true and discovery_phone_e164 is not null;

-- 2. Make phone_e164 optional on trusted_contacts, add email + invitation
-- channel + explicit phone verification state, and keep phone verification
-- strictly separate from account linking.
alter table public.trusted_contacts
  alter column phone_e164 drop not null;

alter table public.trusted_contacts
  add column if not exists email text,
  add column if not exists invitation_channel text not null default 'email_invitation',
  add column if not exists phone_verification_status text not null default 'not_provided';

update public.trusted_contacts
   set phone_verification_status = case
     when phone_e164 is null then 'not_provided'
     when phone_verified_at is not null then 'verified'
     else 'unverified'
   end
 where phone_verification_status is null
    or (phone_e164 is not null and phone_verification_status = 'not_provided')
    or (phone_e164 is null and phone_verification_status <> 'not_provided');

do $$
declare
  rec record;
begin
  for rec in
    select c.conname
      from pg_constraint c
      join pg_class t on t.oid = c.conrelid
      join pg_namespace n on n.oid = t.relnamespace
     where n.nspname = 'public'
       and t.relname = 'trusted_contacts'
       and c.contype = 'c'
       and (
         c.conname in (
           'trusted_contacts_check',
           'trusted_contacts_status_check',
           'trusted_contacts_accepted_access_check',
           'trusted_contacts_phone_e164_check',
           'trusted_contacts_email_check',
           'trusted_contacts_invitation_channel_check',
           'trusted_contacts_phone_verification_status_check',
           'trusted_contacts_phone_verification_consistency_check',
           'trusted_contacts_identifier_required_check'
         )
         or pg_get_constraintdef(c.oid) ilike '%phone_verified_at%'
         or pg_get_constraintdef(c.oid) ilike '%status in%'
       )
  loop
    execute format('alter table public.trusted_contacts drop constraint if exists %I', rec.conname);
  end loop;
end;
$$;

alter table public.trusted_contacts
  add constraint trusted_contacts_phone_e164_check
  check (phone_e164 is null or phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  add constraint trusted_contacts_email_check
  check (
    email is null
    or (
      char_length(email) between 3 and 254
      and email = lower(email)
      and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'
    )
  ),
  add constraint trusted_contacts_identifier_required_check
  check (email is not null or phone_e164 is not null),
  add constraint trusted_contacts_invitation_channel_check
  check (invitation_channel in ('in_app_request', 'email_invitation', 'manual_link')),
  add constraint trusted_contacts_phone_verification_status_check
  check (phone_verification_status in ('not_provided', 'unverified', 'pending_verification', 'verified')),
  add constraint trusted_contacts_phone_verification_consistency_check
  check (
    (phone_e164 is null and phone_verification_status = 'not_provided' and phone_verified_at is null)
    or (
      phone_e164 is not null
      and (
        (phone_verification_status = 'verified' and phone_verified_at is not null)
        or (phone_verification_status in ('unverified', 'pending_verification') and phone_verified_at is null)
      )
    )
  ),
  add constraint trusted_contacts_status_check
  check (status in ('pending', 'invited', 'accepted', 'revoked')),
  add constraint trusted_contacts_accepted_access_check
  check (
    status <> 'accepted'
    or (
      accepted_at is not null
      and (
        (recipient_user_id is not null and linked_at is not null)
        or phone_verified_at is not null
      )
    )
  );

create unique index if not exists trusted_contacts_owner_email_idx
  on public.trusted_contacts(owner_id, email)
  where email is not null;

create unique index if not exists trusted_contacts_owner_recipient_idx
  on public.trusted_contacts(owner_id, recipient_user_id)
  where recipient_user_id is not null and status <> 'revoked';

create index if not exists trusted_contacts_recipient_pending_idx
  on public.trusted_contacts(recipient_user_id, status, created_at desc)
  where recipient_user_id is not null;

create index if not exists trusted_contacts_email_pending_idx
  on public.trusted_contacts(email, status, created_at desc)
  where email is not null;

create or replace function public.zenom_handle_trusted_contact_recipient_unlink()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if old.recipient_user_id is not null and new.recipient_user_id is null and new.status = 'accepted' and new.phone_verified_at is null then
    new.status := 'revoked';
    new.linked_at := null;
    new.revoked_at := coalesce(new.revoked_at, now());
    new.updated_at := now();
  end if;
  return new;
end;
$$;

drop trigger if exists trusted_contacts_recipient_unlink_guard on public.trusted_contacts;
create trigger trusted_contacts_recipient_unlink_guard
  before update of recipient_user_id on public.trusted_contacts
  for each row execute function public.zenom_handle_trusted_contact_recipient_unlink();

-- 3. Bind trusted_contact_invitations to intended recipient email / user ID and
-- track explicit revocation and accepting user ID.
alter table public.trusted_contact_invitations
  add column if not exists invited_email text,
  add column if not exists intended_recipient_id uuid references auth.users(id) on delete set null,
  add column if not exists accepted_by_user_id uuid references auth.users(id) on delete set null,
  add column if not exists revoked_at timestamptz;

do $$
declare
  rec record;
begin
  for rec in
    select c.conname
      from pg_constraint c
      join pg_class t on t.oid = c.conrelid
      join pg_namespace n on n.oid = t.relnamespace
     where n.nspname = 'public'
       and t.relname = 'trusted_contact_invitations'
       and c.contype = 'c'
       and (
         c.conname in ('trusted_contact_invitations_delivery_status_check', 'trusted_contact_invitations_invited_email_check')
         or pg_get_constraintdef(c.oid) ilike '%delivery_status%'
       )
  loop
    execute format('alter table public.trusted_contact_invitations drop constraint if exists %I', rec.conname);
  end loop;
end;
$$;

alter table public.trusted_contact_invitations
  add constraint trusted_contact_invitations_delivery_status_check
  check (delivery_status in ('queued', 'sent', 'failed', 'unconfirmed', 'in_app_pending', 'unconfigured')),
  add constraint trusted_contact_invitations_invited_email_check
  check (
    invited_email is null
    or (
      char_length(invited_email) between 3 and 254
      and invited_email = lower(invited_email)
      and invited_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'
    )
  );

-- 4. Server-side rate limiting table and helper for lookup, invitations, and
-- acceptance attempts.
create table if not exists public.trusted_circle_rate_limits (
  id bigserial primary key,
  actor_id uuid not null references auth.users(id) on delete cascade,
  action text not null check (char_length(action) between 1 and 64),
  created_at timestamptz not null default now()
);

create index if not exists trusted_circle_rate_limits_actor_action_idx
  on public.trusted_circle_rate_limits(actor_id, action, created_at desc);

alter table public.trusted_circle_rate_limits enable row level security;
revoke all on table public.trusted_circle_rate_limits from public, anon, authenticated;

create or replace function public.zenom_check_trusted_circle_rate_limit(
  p_actor_id uuid,
  p_action text,
  p_window interval default interval '15 minutes',
  p_max_attempts integer default 10
) returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
begin
  if p_actor_id is null or p_action is null or p_max_attempts < 1 then
    return false;
  end if;

  delete from public.trusted_circle_rate_limits
   where actor_id = p_actor_id
     and action = p_action
     and created_at < now() - greatest(p_window, interval '1 hour');

  select count(*)::integer
    into v_count
    from public.trusted_circle_rate_limits
   where actor_id = p_actor_id
     and action = p_action
     and created_at > now() - p_window;

  if v_count >= p_max_attempts then
    return false;
  end if;

  insert into public.trusted_circle_rate_limits (actor_id, action)
  values (p_actor_id, p_action);

  return true;
end;
$$;

-- 5. Minimally revealing, opt-in server-side account lookup for Trusted Circle
-- requests. Phone matching never marks a phone number as verified.
create or replace function public.zenom_resolve_discoverable_account(
  p_owner_id uuid,
  p_email text default null,
  p_phone_e164 text default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_normalized_email text := nullif(lower(trim(coalesce(p_email, ''))), '');
  v_normalized_phone text := nullif(trim(coalesce(p_phone_e164, '')), '');
  v_recipient_id uuid;
begin
  if p_owner_id is null then
    return jsonb_build_object('matched', false, 'matchType', null, 'recipientUserId', null);
  end if;

  if v_normalized_email is not null then
    select u.id
      into v_recipient_id
      from auth.users u
      left join public.zenom_security_profiles p on p.owner_id = u.id
     where u.id <> p_owner_id
       and lower(trim(u.email)) = v_normalized_email
       and u.email_confirmed_at is not null
       and coalesce(p.discoverable_by_email, false) = true
     limit 1;

    if v_recipient_id is not null then
      return jsonb_build_object(
        'matched', true,
        'matchType', 'email',
        'recipientUserId', v_recipient_id
      );
    end if;
  end if;

  if v_normalized_phone is not null then
    select p.owner_id
      into v_recipient_id
      from public.zenom_security_profiles p
      join auth.users u on u.id = p.owner_id
     where p.owner_id <> p_owner_id
       and p.discoverable_by_phone = true
       and p.discovery_phone_e164 = v_normalized_phone
       and u.email_confirmed_at is not null
       and (v_normalized_email is null or lower(trim(u.email)) = v_normalized_email)
     limit 1;

    if v_recipient_id is not null then
      return jsonb_build_object(
        'matched', true,
        'matchType', 'phone',
        'recipientUserId', v_recipient_id
      );
    end if;
  end if;

  return jsonb_build_object('matched', false, 'matchType', null, 'recipientUserId', null);
end;
$$;

-- 6. App unlock validation no longer requires an accepted Trusted Circle
-- contact. The owner's six-digit PIN profile, session expiry, revocation, and
-- lockout enforcement remain mandatory.
create or replace function public.zenom_validate_app_unlock(p_token_hash text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then return false; end if;
  update public.zenom_app_unlock_sessions s
     set last_seen_at = now()
   where s.owner_id = auth.uid()
     and s.token_hash = p_token_hash
     and s.revoked_at is null
     and s.expires_at > now()
     and exists (
       select 1
         from public.zenom_security_profiles p
        where p.owner_id = auth.uid()
          and (p.lockout_until is null or p.lockout_until <= now())
     );
  return found;
end;
$$;

-- 7. Emergency notification trigger and RPCs record 'no_eligible_contacts'
-- honestly when no accepted & linked Trusted Circle recipient exists.
create or replace function public.zenom_enqueue_emergency_notifications()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  contact record;
  notification_id uuid;
  reference_code text;
  recipient_count integer := 0;
begin
  reference_code := coalesce(nullif(new.notification_reference, ''), upper(substr(encode(extensions.gen_random_bytes(8), 'hex'), 1, 10)));

  for contact in
    select c.recipient_user_id
      from public.trusted_contacts c
     where c.owner_id = new.owner_id
       and c.status = 'accepted'
       and c.recipient_user_id is not null
       and c.linked_at is not null
       and c.recipient_user_id <> new.owner_id
  loop
    recipient_count := recipient_count + 1;

    insert into public.notification_inbox (
      owner_id, recipient_id, event_id, notification_type, title, body,
      reference_code, trigger_type, location_status, latitude, longitude,
      accuracy_meters, location_captured_at, location_stale
    ) values (
      new.owner_id, contact.recipient_user_id, new.id, 'emergency', 'Zenom',
      'A Trusted Circle emergency event was recorded. Open Zenom to review the event-specific details.',
      reference_code, new.trigger_type, new.location_status, new.latitude,
      new.longitude, new.accuracy_meters, new.location_captured_at,
      new.location_stale
    )
    on conflict (event_id, recipient_id) do nothing
    returning id into notification_id;

    if notification_id is null then
      select id into notification_id
        from public.notification_inbox
       where event_id = new.id and recipient_id = contact.recipient_user_id;
    end if;

    insert into public.notification_jobs (
      owner_id, recipient_id, event_id, notification_id, channel, status
    ) values (
      new.owner_id, contact.recipient_user_id, new.id, notification_id, 'in_app', 'created'
    ) on conflict (event_id, recipient_id) do nothing;
  end loop;

  update public.emergency_events
     set notification_reference = coalesce(notification_reference, reference_code),
         alert_status = case when recipient_count > 0 then 'sent' else 'no_eligible_contacts' end
   where id = new.id;

  return new;
end;
$$;

create or replace function public.zenom_record_app_pin_attempt(
  p_owner_id uuid,
  p_candidate_hash text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  profile public.zenom_security_profiles%rowtype;
  next_failures integer;
  episode_id uuid;
  event_id uuid;
  v_alert_status text;
  reference_code text;
  triggered boolean := false;
begin
  select * into profile
    from public.zenom_security_profiles
   where owner_id = p_owner_id
   for update;

  if not found then
    return jsonb_build_object('status', 'setup_required', 'consecutiveFailures', 0, 'triggeredEmergency', false);
  end if;

  if profile.lockout_until is not null and profile.lockout_until > now() then
    return jsonb_build_object(
      'status', 'locked',
      'consecutiveFailures', profile.consecutive_failures,
      'lockoutUntil', profile.lockout_until,
      'triggeredEmergency', false
    );
  end if;

  if profile.last_attempt_at is not null and profile.last_attempt_at > now() - interval '1 second' then
    return jsonb_build_object(
      'status', 'throttled',
      'consecutiveFailures', profile.consecutive_failures,
      'triggeredEmergency', false
    );
  end if;

  if profile.pin_hash = p_candidate_hash then
    update public.zenom_security_profiles
       set consecutive_failures = 0,
           last_attempt_at = now(),
           lockout_until = null,
           lock_episode_id = null,
           last_verified_at = now(),
           updated_at = now()
     where owner_id = p_owner_id;
    return jsonb_build_object('status', 'success', 'consecutiveFailures', 0, 'triggeredEmergency', false);
  end if;

  next_failures := least(profile.consecutive_failures + 1, 3);
  if next_failures < 3 then
    update public.zenom_security_profiles
       set consecutive_failures = next_failures,
           last_attempt_at = now(),
           updated_at = now()
     where owner_id = p_owner_id;
    return jsonb_build_object(
      'status', 'failed',
      'consecutiveFailures', next_failures,
      'remainingAttempts', 3 - next_failures,
      'triggeredEmergency', false
    );
  end if;

  episode_id := coalesce(profile.lock_episode_id, gen_random_uuid());
  if profile.lock_episode_id is null then
    reference_code := upper(substr(encode(extensions.gen_random_bytes(8), 'hex'), 1, 10));
    insert into public.emergency_events (owner_id, lock_episode_id, reference_code_hash)
      values (p_owner_id, episode_id, encode(extensions.digest(reference_code, 'sha256'), 'hex'))
      returning id into event_id;
    triggered := true;
  else
    select id into event_id
      from public.emergency_events
     where owner_id = p_owner_id and lock_episode_id = episode_id;
  end if;

  select alert_status into v_alert_status
    from public.emergency_events
   where id = event_id;

  update public.zenom_security_profiles
     set consecutive_failures = 3,
         last_attempt_at = now(),
         lockout_until = now() + interval '5 minutes',
         lock_episode_id = episode_id,
         updated_at = now()
   where owner_id = p_owner_id;
  update public.zenom_app_unlock_sessions
     set revoked_at = coalesce(revoked_at, now())
   where owner_id = p_owner_id and revoked_at is null;

  return jsonb_build_object(
    'status', 'lockout',
    'consecutiveFailures', 3,
    'lockoutUntil', now() + interval '5 minutes',
    'triggeredEmergency', triggered,
    'eventId', event_id,
    'alertStatus', coalesce(v_alert_status, 'no_eligible_contacts'),
    'referenceCode', reference_code
  );
end;
$$;

create or replace function public.zenom_trigger_manual_emergency(
  p_owner_id uuid,
  p_idempotency_key text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  profile public.zenom_security_profiles%rowtype;
  existing public.emergency_events%rowtype;
  episode_id uuid;
  event_id uuid;
  v_alert_status text;
begin
  if p_owner_id is null or p_idempotency_key is null or char_length(trim(p_idempotency_key)) < 16 then
    raise exception 'manual emergency idempotency key is invalid';
  end if;

  select * into profile
    from public.zenom_security_profiles
   where owner_id = p_owner_id
   for update;
  if not found then raise exception 'app PIN setup is required'; end if;

  select * into existing
    from public.emergency_events
   where owner_id = p_owner_id and idempotency_key = p_idempotency_key
   for update;
  if found then
    return jsonb_build_object(
      'status', 'locked',
      'eventId', existing.id,
      'alertStatus', existing.alert_status,
      'created', false
    );
  end if;

  if profile.lockout_until is not null and profile.lockout_until > now() and profile.lock_episode_id is not null then
    select * into existing
      from public.emergency_events
     where owner_id = p_owner_id and lock_episode_id = profile.lock_episode_id;
    return jsonb_build_object(
      'status', 'already_locked',
      'eventId', existing.id,
      'alertStatus', existing.alert_status,
      'created', false
    );
  end if;

  episode_id := gen_random_uuid();
  insert into public.emergency_events (
    owner_id, lock_episode_id, reference_code_hash, trigger_type, idempotency_key
  ) values (
    p_owner_id,
    episode_id,
    encode(extensions.digest(upper(substr(encode(extensions.gen_random_bytes(8), 'hex'), 1, 10)), 'sha256'), 'hex'),
    'manual_emergency',
    p_idempotency_key
  ) returning id into event_id;

  select alert_status into v_alert_status
    from public.emergency_events
   where id = event_id;

  update public.zenom_security_profiles
     set consecutive_failures = 3,
         lockout_until = now() + interval '5 minutes',
         lock_episode_id = episode_id,
         updated_at = now()
   where owner_id = p_owner_id;
  update public.zenom_app_unlock_sessions
     set revoked_at = coalesce(revoked_at, now())
   where owner_id = p_owner_id and revoked_at is null;

  return jsonb_build_object(
    'status', 'locked',
    'eventId', event_id,
    'alertStatus', coalesce(v_alert_status, 'no_eligible_contacts'),
    'created', true
  );
end;
$$;

-- 8. Invitation token acceptance and in-app request acceptance/decline RPCs.
-- Acceptance is strictly bound to the authenticated recipient's real user ID
-- and verified email in auth.users. Forwarded tokens cannot link a mismatched
-- account, and phone_verified_at is never set by account linking.
drop function if exists public.zenom_link_trusted_invitation(text, uuid);

create or replace function public.zenom_link_trusted_invitation(
  p_token_hash text,
  p_recipient_user_id uuid,
  p_recipient_email text default null,
  p_email_verified boolean default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  invitation public.trusted_contact_invitations%rowtype;
  contact public.trusted_contacts%rowtype;
  v_auth_email text;
  v_auth_verified boolean := false;
  v_expected_email text;
  v_conflicting_id uuid;
begin
  if p_recipient_user_id is null or p_token_hash is null or char_length(trim(p_token_hash)) = 0 then
    return jsonb_build_object('status', 'unavailable');
  end if;

  select lower(trim(u.email)), (u.email_confirmed_at is not null)
    into v_auth_email, v_auth_verified
    from auth.users u
   where u.id = p_recipient_user_id;

  if v_auth_email is null and p_recipient_email is not null then
    v_auth_email := lower(trim(p_recipient_email));
    v_auth_verified := coalesce(p_email_verified, false);
  elsif p_email_verified is not null then
    v_auth_verified := v_auth_verified and p_email_verified;
  end if;

  if not v_auth_verified or v_auth_email is null then
    return jsonb_build_object('status', 'unverified_email');
  end if;

  select i.* into invitation
    from public.trusted_contact_invitations i
   where i.token_hash = p_token_hash
   for update;
  if not found or invitation.expires_at <= now() or invitation.locked_at is not null or invitation.revoked_at is not null then
    return jsonb_build_object('status', 'unavailable');
  end if;

  select c.* into contact
    from public.trusted_contacts c
   where c.id = invitation.contact_id
   for update;
  if not found or contact.owner_id = p_recipient_user_id or contact.status = 'revoked' then
    return jsonb_build_object('status', 'unavailable');
  end if;

  if invitation.intended_recipient_id is not null and invitation.intended_recipient_id <> p_recipient_user_id then
    return jsonb_build_object('status', 'recipient_mismatch');
  end if;

  v_expected_email := lower(trim(coalesce(invitation.invited_email, contact.email, '')));
  if v_expected_email <> '' and v_auth_email <> v_expected_email then
    return jsonb_build_object('status', 'email_mismatch');
  end if;

  if contact.recipient_user_id is not null and contact.recipient_user_id <> p_recipient_user_id then
    return jsonb_build_object('status', 'unavailable');
  end if;

  -- Safe replay for the same authenticated recipient if already accepted.
  if invitation.accepted_at is not null then
    if invitation.accepted_by_user_id = p_recipient_user_id
       and contact.recipient_user_id = p_recipient_user_id
       and contact.status = 'accepted' then
      return jsonb_build_object('status', 'accepted', 'contactId', contact.id, 'replayed', true);
    end if;
    return jsonb_build_object('status', 'unavailable');
  end if;

  select c2.id into v_conflicting_id
    from public.trusted_contacts c2
   where c2.owner_id = contact.owner_id
     and c2.recipient_user_id = p_recipient_user_id
     and c2.id <> contact.id
     and c2.status <> 'revoked'
   limit 1;
  if v_conflicting_id is not null then
    return jsonb_build_object('status', 'unavailable');
  end if;

  update public.trusted_contact_invitations
     set accepted_at = coalesce(accepted_at, now()),
         accepted_by_user_id = p_recipient_user_id
   where id = invitation.id;

  update public.trusted_contacts
     set status = 'accepted',
         email = coalesce(contact.email, v_auth_email),
         recipient_user_id = p_recipient_user_id,
         linked_at = coalesce(linked_at, now()),
         accepted_at = coalesce(accepted_at, now()),
         revoked_at = null,
         updated_at = now()
   where id = contact.id;

  return jsonb_build_object('status', 'accepted', 'contactId', contact.id, 'replayed', false);
end;
$$;

create or replace function public.zenom_accept_trusted_request(
  p_contact_id uuid,
  p_recipient_user_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  contact public.trusted_contacts%rowtype;
  v_auth_email text;
  v_auth_verified boolean := false;
  v_conflicting_id uuid;
begin
  if p_contact_id is null or p_recipient_user_id is null then
    return jsonb_build_object('status', 'unavailable');
  end if;

  select lower(trim(u.email)), (u.email_confirmed_at is not null)
    into v_auth_email, v_auth_verified
    from auth.users u
   where u.id = p_recipient_user_id;

  if not v_auth_verified or v_auth_email is null then
    return jsonb_build_object('status', 'unverified_email');
  end if;

  select c.* into contact
    from public.trusted_contacts c
   where c.id = p_contact_id
   for update;

  if not found or contact.owner_id = p_recipient_user_id or contact.status = 'revoked' then
    return jsonb_build_object('status', 'unavailable');
  end if;

  if contact.recipient_user_id is not null and contact.recipient_user_id <> p_recipient_user_id then
    return jsonb_build_object('status', 'recipient_mismatch');
  end if;

  if contact.email is not null and lower(trim(contact.email)) <> v_auth_email then
    return jsonb_build_object('status', 'email_mismatch');
  end if;

  if contact.recipient_user_id is null and (contact.email is null or lower(trim(contact.email)) <> v_auth_email) then
    return jsonb_build_object('status', 'unavailable');
  end if;

  if contact.status = 'accepted' and contact.recipient_user_id = p_recipient_user_id and contact.linked_at is not null then
    return jsonb_build_object('status', 'accepted', 'contactId', contact.id, 'replayed', true);
  end if;

  select c2.id into v_conflicting_id
    from public.trusted_contacts c2
   where c2.owner_id = contact.owner_id
     and c2.recipient_user_id = p_recipient_user_id
     and c2.id <> contact.id
     and c2.status <> 'revoked'
   limit 1;
  if v_conflicting_id is not null then
    return jsonb_build_object('status', 'unavailable');
  end if;

  update public.trusted_contacts
     set status = 'accepted',
         email = coalesce(contact.email, v_auth_email),
         recipient_user_id = p_recipient_user_id,
         linked_at = coalesce(linked_at, now()),
         accepted_at = coalesce(accepted_at, now()),
         revoked_at = null,
         updated_at = now()
   where id = contact.id;

  update public.trusted_contact_invitations
     set accepted_at = coalesce(accepted_at, now()),
         accepted_by_user_id = p_recipient_user_id
   where contact_id = contact.id
     and accepted_at is null
     and revoked_at is null;

  return jsonb_build_object('status', 'accepted', 'contactId', contact.id, 'replayed', false);
end;
$$;

create or replace function public.zenom_decline_trusted_request(
  p_contact_id uuid,
  p_recipient_user_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  contact public.trusted_contacts%rowtype;
  v_auth_email text;
begin
  if p_contact_id is null or p_recipient_user_id is null then
    return jsonb_build_object('status', 'unavailable');
  end if;

  select lower(trim(u.email))
    into v_auth_email
    from auth.users u
   where u.id = p_recipient_user_id;

  select c.* into contact
    from public.trusted_contacts c
   where c.id = p_contact_id
   for update;

  if not found or contact.owner_id = p_recipient_user_id then
    return jsonb_build_object('status', 'unavailable');
  end if;

  if contact.recipient_user_id <> p_recipient_user_id
     and not (contact.recipient_user_id is null and contact.email is not null and lower(trim(contact.email)) = v_auth_email) then
    return jsonb_build_object('status', 'unavailable');
  end if;

  update public.trusted_contacts
     set status = 'revoked',
         recipient_user_id = null,
         linked_at = null,
         revoked_at = coalesce(revoked_at, now()),
         updated_at = now()
   where id = contact.id;

  update public.trusted_contact_invitations
     set revoked_at = coalesce(revoked_at, now()),
         expires_at = least(expires_at, now())
   where contact_id = contact.id
     and accepted_at is null;

  return jsonb_build_object('status', 'declined', 'contactId', contact.id);
end;
$$;

revoke all on function public.zenom_handle_trusted_contact_recipient_unlink() from public, anon, authenticated;
revoke all on function public.zenom_check_trusted_circle_rate_limit(uuid, text, interval, integer) from public, anon, authenticated;
grant execute on function public.zenom_check_trusted_circle_rate_limit(uuid, text, interval, integer) to service_role;
revoke all on function public.zenom_resolve_discoverable_account(uuid, text, text) from public, anon, authenticated;
grant execute on function public.zenom_resolve_discoverable_account(uuid, text, text) to service_role;
revoke all on function public.zenom_validate_app_unlock(text) from public, anon;
grant execute on function public.zenom_validate_app_unlock(text) to authenticated, service_role;
revoke all on function public.zenom_enqueue_emergency_notifications() from public, anon, authenticated;
revoke all on function public.zenom_record_app_pin_attempt(uuid, text) from public, anon, authenticated;
grant execute on function public.zenom_record_app_pin_attempt(uuid, text) to service_role;
revoke all on function public.zenom_trigger_manual_emergency(uuid, text) from public, anon, authenticated;
grant execute on function public.zenom_trigger_manual_emergency(uuid, text) to service_role;
revoke all on function public.zenom_link_trusted_invitation(text, uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.zenom_link_trusted_invitation(text, uuid, text, boolean) to service_role;
revoke all on function public.zenom_accept_trusted_request(uuid, uuid) from public, anon, authenticated;
grant execute on function public.zenom_accept_trusted_request(uuid, uuid) to service_role;
revoke all on function public.zenom_decline_trusted_request(uuid, uuid) from public, anon, authenticated;
grant execute on function public.zenom_decline_trusted_request(uuid, uuid) to service_role;
