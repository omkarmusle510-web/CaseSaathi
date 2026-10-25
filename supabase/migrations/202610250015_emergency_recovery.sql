-- Narrow Trusted Circle-assisted recovery for one emergency lock episode.
-- Recovery codes are server-generated, single-use, short-lived, and never
-- expose evidence or grant a Trusted Circle recipient access to the owner.

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

alter table public.zenom_security_profiles
  add column if not exists phone_e164 text,
  add column if not exists phone_verified_at timestamptz;

alter table public.zenom_security_profiles
  drop constraint if exists zenom_security_profiles_phone_e164_check;
alter table public.zenom_security_profiles
  drop constraint if exists zenom_security_profiles_phone_verification_consistency_check;
alter table public.zenom_security_profiles
  add constraint zenom_security_profiles_phone_e164_check
  check (phone_e164 is null or phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  add constraint zenom_security_profiles_phone_verification_consistency_check
  check (phone_e164 is not null or phone_verified_at is null);

create table if not exists public.emergency_recovery_codes (
  id uuid primary key default extensions.gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  event_id uuid not null references public.emergency_events(id) on delete cascade,
  contact_id uuid not null references public.trusted_contacts(id) on delete cascade,
  code_hash text not null,
  attempts integer not null default 0 check (attempts between 0 and 5),
  expires_at timestamptz not null,
  delivery_status text not null default 'queued'
    check (delivery_status in ('queued', 'sent', 'failed', 'unconfigured')),
  provider text,
  provider_message_id text,
  last_error_code text,
  last_sent_at timestamptz,
  created_at timestamptz not null default now(),
  consumed_at timestamptz,
  revoked_at timestamptz,
  locked_at timestamptz
);

create index if not exists emergency_recovery_codes_owner_event_idx
  on public.emergency_recovery_codes(owner_id, event_id, created_at desc);
create index if not exists emergency_recovery_codes_contact_idx
  on public.emergency_recovery_codes(contact_id, created_at desc);

create table if not exists public.zenom_security_audit_events (
  id uuid primary key default extensions.gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  event_id uuid references public.emergency_events(id) on delete set null,
  contact_id uuid references public.trusted_contacts(id) on delete set null,
  event_type text not null check (char_length(event_type) between 1 and 80),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists zenom_security_audit_owner_idx
  on public.zenom_security_audit_events(owner_id, created_at desc);

alter table public.emergency_recovery_codes enable row level security;
alter table public.zenom_security_audit_events enable row level security;
revoke all on table public.emergency_recovery_codes from public, anon, authenticated;
revoke all on table public.zenom_security_audit_events from public, anon, authenticated;

create or replace function public.zenom_prepare_emergency_recovery_code(
  p_owner_id uuid,
  p_code_hash text,
  p_expires_at timestamptz
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  profile public.zenom_security_profiles%rowtype;
  emergency public.emergency_events%rowtype;
  recovery_contact_id uuid;
  recovery_id uuid;
  bounded_expiry timestamptz;
begin
  if p_owner_id is null or p_code_hash is null or char_length(p_code_hash) <> 64 then
    return jsonb_build_object('status', 'unavailable');
  end if;

  select * into profile
    from public.zenom_security_profiles
   where owner_id = p_owner_id
   for update;

  if not found or profile.lock_episode_id is null
     or profile.lockout_until is null or profile.lockout_until <= now() then
    return jsonb_build_object('status', 'no_active_lock');
  end if;

  select * into emergency
    from public.emergency_events
   where owner_id = p_owner_id
     and lock_episode_id = profile.lock_episode_id
     and expires_at > now()
   order by created_at desc
   limit 1
   for update;

  if not found then
    return jsonb_build_object('status', 'no_active_lock');
  end if;

  select c.id into recovery_contact_id
    from public.trusted_contacts c
   where c.owner_id = p_owner_id
     and c.status = 'accepted'
     and c.recipient_user_id is not null
     and c.linked_at is not null
     and c.revoked_at is null
     and c.recipient_user_id <> p_owner_id
   order by c.updated_at desc, c.created_at desc
   limit 1;

  if recovery_contact_id is null then
    return jsonb_build_object('status', 'no_eligible_contact');
  end if;

  bounded_expiry := least(
    greatest(p_expires_at, now() + interval '1 minute'),
    now() + interval '10 minutes',
    emergency.expires_at
  );

  update public.emergency_recovery_codes
     set revoked_at = coalesce(revoked_at, now())
   where owner_id = p_owner_id
     and event_id = emergency.id
     and consumed_at is null
     and revoked_at is null;

  insert into public.emergency_recovery_codes (
    owner_id, event_id, contact_id, code_hash, expires_at
  ) values (
    p_owner_id, emergency.id, recovery_contact_id, p_code_hash, bounded_expiry
  ) returning id into recovery_id;

  insert into public.zenom_security_audit_events (owner_id, event_id, contact_id, event_type, metadata)
  values (
    p_owner_id,
    emergency.id,
    recovery_contact_id,
    'emergency_recovery_code_issued',
    jsonb_build_object('expires_at', bounded_expiry)
  );

  return jsonb_build_object(
    'status', 'prepared',
    'recoveryId', recovery_id,
    'eventId', emergency.id,
    'contactId', recovery_contact_id,
    'expiresAt', bounded_expiry
  );
end;
$$;

create or replace function public.zenom_redeem_emergency_recovery_code(
  p_code_hash text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  owner_id_value uuid := auth.uid();
  profile public.zenom_security_profiles%rowtype;
  emergency public.emergency_events%rowtype;
  recovery public.emergency_recovery_codes%rowtype;
begin
  if owner_id_value is null or p_code_hash is null or char_length(p_code_hash) <> 64 then
    return jsonb_build_object('status', 'invalid');
  end if;

  select * into profile
    from public.zenom_security_profiles
   where owner_id = owner_id_value
   for update;

  if not found or profile.lock_episode_id is null then
    return jsonb_build_object('status', 'no_active_lock');
  end if;

  select * into emergency
    from public.emergency_events
   where owner_id = owner_id_value
     and lock_episode_id = profile.lock_episode_id
   order by created_at desc
   limit 1
   for update;

  if not found or emergency.expires_at <= now() then
    return jsonb_build_object('status', 'expired');
  end if;

  select * into recovery
    from public.emergency_recovery_codes
   where owner_id = owner_id_value
     and event_id = emergency.id
   order by created_at desc
   limit 1
   for update;

  if not found then
    return jsonb_build_object('status', 'no_code');
  end if;
  if recovery.consumed_at is not null then
    return jsonb_build_object('status', 'reused');
  end if;
  if recovery.revoked_at is not null then
    return jsonb_build_object('status', 'revoked');
  end if;
  if recovery.expires_at <= now() then
    update public.emergency_recovery_codes set revoked_at = now() where id = recovery.id;
    return jsonb_build_object('status', 'expired');
  end if;
  if recovery.delivery_status <> 'sent' then
    return jsonb_build_object('status', 'delivery_unavailable');
  end if;
  if recovery.locked_at is not null or recovery.attempts >= 5 then
    return jsonb_build_object('status', 'too_many_attempts');
  end if;

  if not exists (
    select 1 from public.trusted_contacts c
     where c.id = recovery.contact_id
       and c.owner_id = owner_id_value
       and c.status = 'accepted'
       and c.recipient_user_id is not null
       and c.linked_at is not null
       and c.revoked_at is null
  ) then
    update public.emergency_recovery_codes set revoked_at = now() where id = recovery.id;
    insert into public.zenom_security_audit_events (owner_id, event_id, contact_id, event_type)
    values (owner_id_value, emergency.id, recovery.contact_id, 'emergency_recovery_code_revoked');
    return jsonb_build_object('status', 'revoked');
  end if;

  if recovery.code_hash <> p_code_hash then
    update public.emergency_recovery_codes
       set attempts = least(attempts + 1, 5),
           locked_at = case when attempts + 1 >= 5 then now() else locked_at end
     where id = recovery.id;
    insert into public.zenom_security_audit_events (owner_id, event_id, contact_id, event_type, metadata)
    values (
      owner_id_value,
      emergency.id,
      recovery.contact_id,
      'emergency_recovery_code_failed',
      jsonb_build_object('attempt', least(recovery.attempts + 1, 5))
    );
    return jsonb_build_object(
      'status', case when recovery.attempts + 1 >= 5 then 'too_many_attempts' else 'invalid' end,
      'attemptsRemaining', greatest(0, 4 - recovery.attempts)
    );
  end if;

  update public.emergency_recovery_codes
     set consumed_at = now()
   where id = recovery.id;
  update public.emergency_recovery_codes
     set revoked_at = coalesce(revoked_at, now())
   where event_id = emergency.id
     and id <> recovery.id
     and consumed_at is null;
  update public.zenom_security_profiles
     set consecutive_failures = 0,
         lockout_until = null,
         lock_episode_id = null,
         last_verified_at = now(),
         updated_at = now()
   where owner_id = owner_id_value;
  insert into public.zenom_security_audit_events (owner_id, event_id, contact_id, event_type)
  values (owner_id_value, emergency.id, recovery.contact_id, 'emergency_recovery_code_redeemed');

  return jsonb_build_object('status', 'success', 'eventId', emergency.id);
end;
$$;

create or replace function public.zenom_revoke_emergency_recovery_codes_for_contact()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status = 'revoked' or new.recipient_user_id is null or new.linked_at is null then
    update public.emergency_recovery_codes
       set revoked_at = coalesce(revoked_at, now())
     where contact_id = new.id
       and consumed_at is null
       and revoked_at is null;
  end if;
  return new;
end;
$$;

drop trigger if exists trusted_contacts_revoke_recovery_codes on public.trusted_contacts;
create trigger trusted_contacts_revoke_recovery_codes
  after update of status, recipient_user_id, linked_at on public.trusted_contacts
  for each row execute function public.zenom_revoke_emergency_recovery_codes_for_contact();

revoke all on function public.zenom_prepare_emergency_recovery_code(uuid, text, timestamptz) from public, anon, authenticated;
grant execute on function public.zenom_prepare_emergency_recovery_code(uuid, text, timestamptz) to service_role;
revoke all on function public.zenom_redeem_emergency_recovery_code(text) from public, anon;
grant execute on function public.zenom_redeem_emergency_recovery_code(text) to authenticated, service_role;
revoke all on function public.zenom_revoke_emergency_recovery_codes_for_contact() from public, anon, authenticated;
