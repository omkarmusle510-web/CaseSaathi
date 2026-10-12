-- One-time central Google Drive administrator bootstrap.
--
-- This function is callable only with the Supabase service-role JWT and only
-- while the administrator table is empty. Ordinary authenticated users cannot
-- invoke it, and an existing administrator cannot use it to add another one.
-- The operator must establish the first administrator out-of-band by calling
-- this function with the intended auth.users UUID.

create or replace function public.zenom_bootstrap_google_drive_admin(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.role() <> 'service_role' then
    raise exception 'service-role bootstrap authorization required';
  end if;
  if p_user_id is null or not exists (select 1 from auth.users where id = p_user_id) then
    raise exception 'bootstrap user must be an existing authenticated user';
  end if;
  -- A fresh snapshot after waiting is required for the one-time check below.
  if pg_catalog.current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'bootstrap requires READ COMMITTED transaction isolation';
  end if;
  -- Shared by every bootstrap caller; held until transaction commit/rollback.
  perform pg_catalog.pg_advisory_xact_lock(1514491725, 1);
  if exists (select 1 from public.google_drive_admins) then
    raise exception 'Google Drive administrator bootstrap is already closed';
  end if;
  insert into public.google_drive_admins (user_id, active) values (p_user_id, true);
end;
$$;

revoke all on function public.zenom_bootstrap_google_drive_admin(uuid) from public;
grant execute on function public.zenom_bootstrap_google_drive_admin(uuid) to service_role;
