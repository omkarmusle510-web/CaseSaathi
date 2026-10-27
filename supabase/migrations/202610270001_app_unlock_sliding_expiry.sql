-- App-unlock sessions used to carry a hard 15-minute expiry measured from PIN
-- entry. zenom_validate_app_unlock only bumped last_seen_at, so a user who
-- unlocked once and kept working (for example picking an evidence file in the
-- mobile vault) hit "App lock verification is required." on the next protected
-- call and was bounced to the lock screen mid-task. The session window is now
-- a sliding inactivity window: every successful validation renews expires_at,
-- while an idle session still locks after the same 15 minutes.

create or replace function public.zenom_validate_app_unlock(p_token_hash text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then return false; end if;
  update public.zenom_app_unlock_sessions s
     set last_seen_at = now(),
         expires_at = now() + interval '15 minutes'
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

revoke all on function public.zenom_validate_app_unlock(text) from public, anon;
grant execute on function public.zenom_validate_app_unlock(text) to authenticated, service_role;
