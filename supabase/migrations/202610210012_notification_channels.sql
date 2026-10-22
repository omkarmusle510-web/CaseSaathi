-- In-app Trusted Circle notifications.
--
-- This migration deliberately contains no SMS, WhatsApp, push, email, provider
-- callback, or external-delivery state.  An emergency event creates durable
-- recipient inbox rows inside the same database transaction.

-- Supabase installs pgcrypto in the extensions schema. Normalize a
-- fresh/local database that may have run migration 011 before the managed
-- extension was preinstalled, then use explicit schema qualification below.
create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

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

alter table public.trusted_contacts
  add column if not exists recipient_user_id uuid references auth.users(id) on delete set null,
  add column if not exists linked_at timestamptz;

alter table public.emergency_events
  add column if not exists notification_reference text,
  add column if not exists trigger_type text not null default 'pin_lockout',
  add column if not exists idempotency_key text,
  add column if not exists location_stale boolean not null default false;

alter table public.emergency_events
  drop constraint if exists emergency_events_trigger_type_check;
alter table public.emergency_events
  add constraint emergency_events_trigger_type_check
  check (trigger_type in ('pin_lockout', 'manual_emergency'));

alter table public.emergency_events
  alter column notification_reference set default upper(substr(encode(extensions.gen_random_bytes(8), 'hex'), 1, 10));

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

create unique index if not exists trusted_contacts_recipient_link_idx
  on public.trusted_contacts(id)
  where status = 'accepted' and recipient_user_id is not null;

create unique index if not exists emergency_events_owner_idempotency_idx
  on public.emergency_events(owner_id, idempotency_key)
  where idempotency_key is not null;

create index if not exists emergency_events_notification_reference_idx
  on public.emergency_events(notification_reference);

create table if not exists public.notification_inbox (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  recipient_id uuid not null references auth.users(id) on delete cascade,
  event_id uuid not null references public.emergency_events(id) on delete cascade,
  notification_type text not null default 'emergency'
    check (notification_type in ('emergency')),
  title text not null check (char_length(title) between 1 and 120),
  body text not null check (char_length(body) between 1 and 1000),
  reference_code text not null check (reference_code ~ '^[A-Za-z0-9_-]{4,64}$'),
  trigger_type text not null default 'pin_lockout'
    check (trigger_type in ('pin_lockout', 'manual_emergency')),
  location_status text not null default 'not_requested'
    check (location_status in ('not_requested', 'available', 'unavailable', 'permission_denied')),
  latitude double precision,
  longitude double precision,
  accuracy_meters double precision,
  location_captured_at timestamptz,
  location_stale boolean not null default false,
  created_at timestamptz not null default now(),
  read_at timestamptz,
  acknowledged_at timestamptz,
  unique (event_id, recipient_id),
  check (recipient_id <> owner_id),
  check ((location_status <> 'available') or (latitude between -90 and 90 and longitude between -180 and 180))
);

create index if not exists notification_inbox_recipient_idx
  on public.notification_inbox(recipient_id, created_at desc);
create index if not exists notification_inbox_owner_idx
  on public.notification_inbox(owner_id, created_at desc);
create index if not exists notification_inbox_event_idx
  on public.notification_inbox(event_id, created_at);

create table if not exists public.notification_jobs (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  recipient_id uuid not null references auth.users(id) on delete cascade,
  event_id uuid not null references public.emergency_events(id) on delete cascade,
  notification_id uuid not null references public.notification_inbox(id) on delete cascade,
  channel text not null default 'in_app' check (channel = 'in_app'),
  status text not null default 'created' check (status in ('created', 'read')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (event_id, recipient_id)
);

create index if not exists notification_jobs_recipient_idx
  on public.notification_jobs(recipient_id, created_at desc);

alter table public.notification_inbox enable row level security;
alter table public.notification_jobs enable row level security;

drop policy if exists notification_inbox_owner_select on public.notification_inbox;
create policy notification_inbox_owner_select
  on public.notification_inbox
  for select to authenticated
  using (
    owner_id = auth.uid()
    or (
      recipient_id = auth.uid()
      and exists (
        select 1 from public.trusted_contacts c
        where c.owner_id = notification_inbox.owner_id
          and c.recipient_user_id = auth.uid()
           and c.status = 'accepted'
           and c.linked_at is not null
      )
    )
  );

drop policy if exists notification_jobs_owner_select on public.notification_jobs;
create policy notification_jobs_owner_select
  on public.notification_jobs
  for select to authenticated
  using (
    owner_id = auth.uid()
    or (
      recipient_id = auth.uid()
      and exists (
        select 1 from public.trusted_contacts c
        where c.owner_id = notification_jobs.owner_id
          and c.recipient_user_id = auth.uid()
          and c.status = 'accepted'
          and c.linked_at is not null
      )
    )
  );

revoke all on table public.notification_inbox from anon, authenticated;
revoke all on table public.notification_jobs from anon, authenticated;
grant select on table public.notification_inbox to authenticated;
grant select on table public.notification_jobs to authenticated;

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
begin
  reference_code := coalesce(nullif(new.notification_reference, ''), upper(substr(encode(extensions.gen_random_bytes(8), 'hex'), 1, 10)));
  if new.notification_reference is null then
    update public.emergency_events
       set notification_reference = reference_code
     where id = new.id and notification_reference is null;
  end if;

  for contact in
    select c.recipient_user_id
      from public.trusted_contacts c
     where c.owner_id = new.owner_id
       and c.status = 'accepted'
       and c.recipient_user_id is not null
       and c.linked_at is not null
       and c.recipient_user_id <> new.owner_id
  loop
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

  return new;
end;
$$;

drop trigger if exists emergency_events_enqueue_notification_jobs on public.emergency_events;
drop trigger if exists emergency_events_enqueue_in_app_notifications on public.emergency_events;
create trigger emergency_events_enqueue_in_app_notifications
  after insert on public.emergency_events
  for each row execute function public.zenom_enqueue_emergency_notifications();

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
    return jsonb_build_object('status', 'locked', 'eventId', existing.id, 'created', false);
  end if;

  if profile.lockout_until is not null and profile.lockout_until > now() and profile.lock_episode_id is not null then
    select * into existing
      from public.emergency_events
     where owner_id = p_owner_id and lock_episode_id = profile.lock_episode_id;
    return jsonb_build_object('status', 'already_locked', 'eventId', existing.id, 'created', false);
  end if;

  episode_id := gen_random_uuid();
  insert into public.emergency_events (
    owner_id, lock_episode_id, reference_code_hash, trigger_type, idempotency_key
  ) values (
    p_owner_id, episode_id, encode(extensions.digest(upper(substr(encode(extensions.gen_random_bytes(8), 'hex'), 1, 10)), 'sha256'), 'hex'), 'manual_emergency', p_idempotency_key
  ) returning id into event_id;

  update public.zenom_security_profiles
     set consecutive_failures = 3,
         lockout_until = now() + interval '5 minutes',
         lock_episode_id = episode_id,
         updated_at = now()
   where owner_id = p_owner_id;
  update public.zenom_app_unlock_sessions
     set revoked_at = coalesce(revoked_at, now())
   where owner_id = p_owner_id and revoked_at is null;

  return jsonb_build_object('status', 'locked', 'eventId', event_id, 'created', true);
end;
$$;

revoke all on function public.zenom_enqueue_emergency_notifications() from public, anon, authenticated;
revoke all on function public.zenom_link_trusted_invitation(text, uuid) from public, anon, authenticated;
revoke all on function public.zenom_trigger_manual_emergency(uuid, text) from public, anon, authenticated;
grant execute on function public.zenom_link_trusted_invitation(text, uuid) to service_role;
grant execute on function public.zenom_trigger_manual_emergency(uuid, text) to service_role;
