-- Trusted Circle and app-lock control plane.
-- Sensitive verifier material, invitation secrets, emergency references, and
-- delivery records are service-role-only. The browser and mobile clients use
-- the authenticated security Edge Function rather than selecting these tables.

create extension if not exists pgcrypto;

create table if not exists public.zenom_security_profiles (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  pin_salt text not null,
  pin_hash text not null,
  pin_iterations integer not null default 210000 check (pin_iterations between 100000 and 1000000),
  consecutive_failures integer not null default 0 check (consecutive_failures between 0 and 3),
  last_attempt_at timestamptz,
  lockout_until timestamptz,
  lock_episode_id uuid,
  location_consent boolean not null default false,
  last_verified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.zenom_app_unlock_sessions (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  token_hash text not null unique,
  issued_at timestamptz not null default now(),
  expires_at timestamptz not null,
  last_seen_at timestamptz not null default now(),
  revoked_at timestamptz
);

create table if not exists public.trusted_contacts (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 120),
  relationship text not null default '' check (char_length(relationship) <= 120),
  phone_e164 text not null check (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  status text not null default 'pending' check (status in ('pending', 'accepted', 'revoked')),
  phone_verified_at timestamptz,
  accepted_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (owner_id, phone_e164),
  check (status <> 'accepted' or (accepted_at is not null and phone_verified_at is not null))
);

create table if not exists public.trusted_contact_invitations (
  id uuid primary key default gen_random_uuid(),
  contact_id uuid not null references public.trusted_contacts(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  token_hash text not null unique,
  verification_code_hash text not null,
  code_attempts integer not null default 0 check (code_attempts between 0 and 5),
  expires_at timestamptz not null,
  delivery_status text not null default 'queued' check (delivery_status in ('queued', 'sent', 'failed', 'unconfirmed')),
  provider_message_id text,
  last_error_code text,
  accepted_at timestamptz,
  locked_at timestamptz,
  created_at timestamptz not null default now(),
  last_sent_at timestamptz
);

create table if not exists public.emergency_events (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  lock_episode_id uuid not null,
  reference_code_hash text not null,
  alert_status text not null default 'queued' check (alert_status in ('queued', 'sent', 'partial', 'failed', 'no_eligible_contacts')),
  location_status text not null default 'not_requested' check (location_status in ('not_requested', 'available', 'unavailable', 'permission_denied')),
  latitude double precision,
  longitude double precision,
  accuracy_meters double precision,
  location_captured_at timestamptz,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '15 minutes'),
  unique (owner_id, lock_episode_id),
  check ((location_status <> 'available') or (latitude between -90 and 90 and longitude between -180 and 180))
);

create table if not exists public.emergency_deliveries (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.emergency_events(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  contact_id uuid not null references public.trusted_contacts(id) on delete cascade,
  status text not null default 'queued' check (status in ('queued', 'sent', 'failed', 'unconfirmed')),
  provider text,
  provider_message_id text,
  attempts integer not null default 0,
  last_error_code text,
  sent_at timestamptz,
  location_update_status text check (location_update_status is null or location_update_status in ('queued', 'sent', 'failed', 'not_attempted')),
  location_provider_message_id text,
  location_updated_at timestamptz,
  created_at timestamptz not null default now(),
  unique (event_id, contact_id)
);

create table if not exists public.support_requests (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  message text not null check (char_length(message) between 1 and 2000),
  location_included boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.support_request_deliveries (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.support_requests(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  contact_id uuid not null references public.trusted_contacts(id) on delete cascade,
  status text not null default 'queued' check (status in ('queued', 'sent', 'failed', 'unconfirmed')),
  provider text,
  provider_message_id text,
  attempts integer not null default 0,
  last_error_code text,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  unique (request_id, contact_id)
);

create index if not exists trusted_contacts_owner_idx on public.trusted_contacts(owner_id, created_at desc);
create index if not exists trusted_invitations_contact_idx on public.trusted_contact_invitations(contact_id, created_at desc);
create index if not exists emergency_events_owner_idx on public.emergency_events(owner_id, created_at desc);
create index if not exists emergency_deliveries_event_idx on public.emergency_deliveries(event_id, created_at);
create index if not exists support_requests_owner_idx on public.support_requests(owner_id, created_at desc);

alter table public.zenom_security_profiles enable row level security;
alter table public.zenom_app_unlock_sessions enable row level security;
alter table public.trusted_contacts enable row level security;
alter table public.trusted_contact_invitations enable row level security;
alter table public.emergency_events enable row level security;
alter table public.emergency_deliveries enable row level security;
alter table public.support_requests enable row level security;
alter table public.support_request_deliveries enable row level security;

-- Deliberately no client-facing policies are created for these tables. The
-- service-role security function applies the owner check and returns only the
-- minimum safe projection. A trusted contact is never granted a Supabase user
-- session or any policy path to cases/evidence/timeline rows.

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
          and exists (
            select 1 from public.trusted_contacts c
             where c.owner_id = auth.uid()
               and c.status = 'accepted'
               and c.phone_verified_at is not null
          )
     );
  return found;
end;
$$;

create or replace function public.zenom_revoke_app_unlock_session(p_token_hash text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.zenom_app_unlock_sessions
     set revoked_at = coalesce(revoked_at, now())
   where owner_id = auth.uid() and token_hash = p_token_hash;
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
    reference_code := upper(substr(encode(gen_random_bytes(8), 'hex'), 1, 10));
    insert into public.emergency_events (owner_id, lock_episode_id, reference_code_hash)
      values (p_owner_id, episode_id, encode(digest(reference_code, 'sha256'), 'hex'))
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

create or replace function public.zenom_accept_trusted_invitation(
  p_token_hash text,
  p_code_hash text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  invitation public.trusted_contact_invitations%rowtype;
begin
  select * into invitation
    from public.trusted_contact_invitations
   where token_hash = p_token_hash
   for update;

  if not found or invitation.accepted_at is not null or invitation.expires_at <= now() or invitation.locked_at is not null then
    return jsonb_build_object('status', 'unavailable');
  end if;

  if invitation.verification_code_hash <> p_code_hash then
    update public.trusted_contact_invitations
       set code_attempts = least(code_attempts + 1, 5),
           locked_at = case when code_attempts + 1 >= 5 then now() else locked_at end
     where id = invitation.id;
    return jsonb_build_object('status', 'invalid_code');
  end if;

  update public.trusted_contact_invitations
     set accepted_at = now()
   where id = invitation.id;
  update public.trusted_contacts
     set status = 'accepted',
         phone_verified_at = now(),
         accepted_at = now(),
         revoked_at = null,
         updated_at = now()
   where id = invitation.contact_id;
  return jsonb_build_object('status', 'accepted');
end;
$$;

revoke all on function public.zenom_record_app_pin_attempt(uuid, text) from public, anon, authenticated;
grant execute on function public.zenom_record_app_pin_attempt(uuid, text) to service_role;
revoke all on function public.zenom_accept_trusted_invitation(text, text) from public, anon, authenticated;
grant execute on function public.zenom_accept_trusted_invitation(text, text) to service_role;
revoke all on function public.zenom_validate_app_unlock(text) from public, anon;
grant execute on function public.zenom_validate_app_unlock(text) to authenticated, service_role;
revoke all on function public.zenom_revoke_app_unlock_session(text) from public, anon;
grant execute on function public.zenom_revoke_app_unlock_session(text) to authenticated, service_role;
