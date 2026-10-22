-- Forward-only fixes for the already-applied Trusted Circle/app-lock migration.
-- Do not edit 202610200011_trusted_circle_app_lock.sql: replace its affected
-- functions safely here and keep account linking separate from phone proof.

create schema if not exists extensions;

do $$
declare
  installed_schema text;
begin
  select n.nspname
    into installed_schema
    from pg_extension e
    join pg_namespace n on n.oid = e.extnamespace
   where e.extname = 'pgcrypto';

  if installed_schema is null then
    execute 'create extension pgcrypto with schema extensions';
  elsif installed_schema <> 'extensions' then
    execute 'alter extension pgcrypto set schema extensions';
  end if;

  select n.nspname
    into installed_schema
    from pg_extension e
    join pg_namespace n on n.oid = e.extnamespace
   where e.extname = 'pgcrypto';
  if installed_schema <> 'extensions' then
    raise exception 'pgcrypto is installed in unexpected schema %', installed_schema;
  end if;
end;
$$;

-- A linked Zenom account is sufficient for account linking. Keep
-- phone_verified_at nullable unless a separate phone-verification flow proves
-- it; legacy phone-verified contacts remain valid during the transition.
alter table public.trusted_contacts
  drop constraint if exists trusted_contacts_status_check;
alter table public.trusted_contacts
  drop constraint if exists trusted_contacts_accepted_access_check;
alter table public.trusted_contacts
  add constraint trusted_contacts_accepted_access_check
  check (
    status <> 'accepted'
    or (
      accepted_at is not null
      and (
        phone_verified_at is not null
        or (recipient_user_id is not null and linked_at is not null)
      )
    )
  );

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
          and exists (
            select 1 from public.trusted_contacts c
             where c.owner_id = auth.uid()
               and c.status = 'accepted'
               and (
                 c.phone_verified_at is not null
                 or (c.recipient_user_id is not null and c.linked_at is not null)
               )
          )
     );
  return found;
end;
$$;

-- Recreate the already-applied PIN-lockout function with explicit pgcrypto
-- qualification. Its behavior is otherwise unchanged.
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
    'referenceCode', reference_code
  );
end;
$$;

-- Re-assert the account-linking RPC in the forward migration as well, so an
-- already-applied 012 receives the same no-phone-claim behavior.
create or replace function public.zenom_link_trusted_invitation(
  p_token_hash text,
  p_recipient_user_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  invitation public.trusted_contact_invitations%rowtype;
  contact public.trusted_contacts%rowtype;
begin
  if p_recipient_user_id is null then
    return jsonb_build_object('status', 'unavailable');
  end if;

  select i.* into invitation
    from public.trusted_contact_invitations i
   where i.token_hash = p_token_hash
   for update;
  if not found or invitation.expires_at <= now() or invitation.locked_at is not null then
    return jsonb_build_object('status', 'unavailable');
  end if;

  select c.* into contact
    from public.trusted_contacts c
   where c.id = invitation.contact_id
   for update;
  if not found or contact.owner_id = p_recipient_user_id or contact.status = 'revoked' then
    return jsonb_build_object('status', 'unavailable');
  end if;
  if contact.recipient_user_id is not null and contact.recipient_user_id <> p_recipient_user_id then
    return jsonb_build_object('status', 'unavailable');
  end if;

  update public.trusted_contact_invitations
     set accepted_at = coalesce(accepted_at, now())
   where id = invitation.id;
  update public.trusted_contacts
     set status = 'accepted',
         recipient_user_id = p_recipient_user_id,
         linked_at = coalesce(linked_at, now()),
         accepted_at = coalesce(accepted_at, now()),
         revoked_at = null,
         updated_at = now()
   where id = contact.id;

  return jsonb_build_object('status', 'accepted', 'contactId', contact.id);
end;
$$;

revoke all on function public.zenom_validate_app_unlock(text) from public, anon;
grant execute on function public.zenom_validate_app_unlock(text) to authenticated, service_role;
revoke all on function public.zenom_record_app_pin_attempt(uuid, text) from public, anon, authenticated;
grant execute on function public.zenom_record_app_pin_attempt(uuid, text) to service_role;
revoke all on function public.zenom_link_trusted_invitation(text, uuid) from public, anon, authenticated;
grant execute on function public.zenom_link_trusted_invitation(text, uuid) to service_role;
