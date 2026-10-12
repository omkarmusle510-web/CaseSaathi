-- Secure central Google Drive OAuth authorization.
--
-- OAuth state is short-lived, hashed at rest, and consumed atomically.  The
-- administrator/credential metadata tables contain no token material.  The
-- refresh-token table contains only AES-GCM ciphertext and a fresh nonce; it
-- is intentionally inaccessible to anon/authenticated PostgREST clients.

create table if not exists public.google_drive_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.google_drive_oauth_states (
  state_hash text primary key check (state_hash ~ '^[0-9a-f]{64}$'),
  provider_id text not null check (provider_id in ('google_drive_pro', 'google_drive_plus')),
  administrator_id uuid not null references auth.users(id) on delete cascade,
  redirect_uri text not null check (char_length(redirect_uri) between 1 and 2048),
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists google_drive_oauth_states_expiry_idx
  on public.google_drive_oauth_states(expires_at)
  where consumed_at is null;

create table if not exists public.google_drive_credentials (
  id uuid primary key default gen_random_uuid(),
  provider_id text not null unique check (provider_id in ('google_drive_pro', 'google_drive_plus')),
  account_identifier text not null check (char_length(account_identifier) between 1 and 320),
  google_subject text not null check (char_length(google_subject) between 1 and 320),
  google_email text check (google_email is null or char_length(google_email) between 1 and 320),
  scopes text[] not null default '{}',
  authorization_status text not null default 'authorization_required' check (authorization_status in ('ready', 'authorization_required', 'disabled', 'error')),
  authorized_by uuid not null references auth.users(id) on delete restrict,
  access_token_expires_at timestamptz,
  refresh_token_present boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.google_drive_oauth_tokens (
  credential_id uuid primary key references public.google_drive_credentials(id) on delete cascade,
  ciphertext text not null check (char_length(ciphertext) >= 24),
  nonce text not null check (char_length(nonce) >= 16),
  encryption_key_version text not null check (char_length(encryption_key_version) between 1 and 32),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists google_drive_credentials_status_idx
  on public.google_drive_credentials(provider_id, authorization_status);

alter table public.google_drive_admins enable row level security;
alter table public.google_drive_oauth_states enable row level security;
alter table public.google_drive_credentials enable row level security;
alter table public.google_drive_oauth_tokens enable row level security;

-- No browser/session role can read or write central administrator records,
-- OAuth state, credential metadata, or encrypted token material directly.
revoke all on table public.google_drive_admins from anon, authenticated;
revoke all on table public.google_drive_oauth_states from anon, authenticated;
revoke all on table public.google_drive_credentials from anon, authenticated;
revoke all on table public.google_drive_oauth_tokens from anon, authenticated;

create or replace function public.zenom_google_drive_is_admin(p_user_id uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select auth.uid() is not null
     and auth.uid() = p_user_id
     and exists (
       select 1
       from public.google_drive_admins
       where user_id = p_user_id and active = true
     );
$$;

revoke all on function public.zenom_google_drive_is_admin(uuid) from public;
grant execute on function public.zenom_google_drive_is_admin(uuid) to authenticated;

-- The service-role callback is the only caller.  UPDATE ... RETURNING makes
-- expiry and replay checks one atomic state transition under row locking.
create or replace function public.zenom_consume_google_drive_oauth_state(
  p_state_hash text,
  p_now timestamptz default now()
)
returns table (
  provider_id text,
  administrator_id uuid,
  redirect_uri text,
  expires_at timestamptz,
  consumed_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
begin
  return query
  update public.google_drive_oauth_states as state
     set consumed_at = p_now
   where state.state_hash = p_state_hash
     and state.consumed_at is null
     and state.expires_at > p_now
  returning state.provider_id, state.administrator_id, state.redirect_uri, state.expires_at, state.consumed_at;
end;
$$;

revoke all on function public.zenom_consume_google_drive_oauth_state(text, timestamptz) from public;
grant execute on function public.zenom_consume_google_drive_oauth_state(text, timestamptz) to service_role;

-- Store metadata and encrypted refresh-token material in one transaction.  A
-- null refresh-token payload deliberately preserves an existing token because
-- Google may omit refresh_token on a later consent exchange.  The function
-- never returns the ciphertext or any token material.
create or replace function public.zenom_store_google_drive_credential(
  p_provider_id text,
  p_account_identifier text,
  p_google_subject text,
  p_google_email text,
  p_scopes text[],
  p_access_token_expires_at timestamptz,
  p_authorized_by uuid,
  p_refresh_token_ciphertext text,
  p_refresh_token_nonce text,
  p_encryption_key_version text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_credential_id uuid;
  v_refresh_token_present boolean;
begin
  if p_provider_id not in ('google_drive_pro', 'google_drive_plus') then
    raise exception 'unsupported Google Drive provider';
  end if;
  if not exists (
    select 1 from public.google_drive_admins
    where user_id = p_authorized_by and active = true
  ) then
    raise exception 'active administrator authorization required';
  end if;
  if (p_refresh_token_ciphertext is null) <> (p_refresh_token_nonce is null)
     or (p_refresh_token_ciphertext is null) <> (p_encryption_key_version is null) then
    raise exception 'encrypted refresh-token fields are incomplete';
  end if;

  insert into public.google_drive_credentials (
    provider_id, account_identifier, google_subject, google_email, scopes,
    authorization_status, authorized_by, access_token_expires_at,
    refresh_token_present, updated_at
  ) values (
    p_provider_id, p_account_identifier, p_google_subject, p_google_email,
    coalesce(p_scopes, '{}'), 'ready', p_authorized_by,
    p_access_token_expires_at, p_refresh_token_ciphertext is not null, now()
  )
  on conflict (provider_id) do update set
    account_identifier = excluded.account_identifier,
    google_subject = excluded.google_subject,
    google_email = excluded.google_email,
    scopes = excluded.scopes,
    authorization_status = 'ready',
    authorized_by = excluded.authorized_by,
    access_token_expires_at = excluded.access_token_expires_at,
    refresh_token_present = public.google_drive_credentials.refresh_token_present
      or p_refresh_token_ciphertext is not null,
    updated_at = now()
  returning id, refresh_token_present into v_credential_id, v_refresh_token_present;

  if p_refresh_token_ciphertext is not null then
    insert into public.google_drive_oauth_tokens (
      credential_id, ciphertext, nonce, encryption_key_version, updated_at
    ) values (
      v_credential_id, p_refresh_token_ciphertext, p_refresh_token_nonce,
      p_encryption_key_version, now()
    )
    on conflict (credential_id) do update set
      ciphertext = excluded.ciphertext,
      nonce = excluded.nonce,
      encryption_key_version = excluded.encryption_key_version,
      updated_at = now();
  elsif not v_refresh_token_present
     or not exists (
       select 1 from public.google_drive_oauth_tokens
       where credential_id = v_credential_id
     ) then
    raise exception 'Google Drive refresh-token authorization is required';
  end if;

  return jsonb_build_object(
    'provider_id', p_provider_id,
    'account_identifier', p_account_identifier,
    'authorization_status', 'ready',
    'refresh_token_present', true
  );
end;
$$;

revoke all on function public.zenom_store_google_drive_credential(text, text, text, text, text[], timestamptz, uuid, text, text, text) from public;
grant execute on function public.zenom_store_google_drive_credential(text, text, text, text, text[], timestamptz, uuid, text, text, text) to service_role;

create or replace function public.zenom_mark_google_drive_authorization_error(p_provider_id text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_provider_id not in ('google_drive_pro', 'google_drive_plus') then
    raise exception 'unsupported Google Drive provider';
  end if;
  update public.google_drive_credentials
     set authorization_status = 'error', updated_at = now()
   where provider_id = p_provider_id;
end;
$$;

revoke all on function public.zenom_mark_google_drive_authorization_error(text) from public;
grant execute on function public.zenom_mark_google_drive_authorization_error(text) to service_role;
