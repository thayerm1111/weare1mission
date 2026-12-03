-- Protect a member's time-limited grant at the database boundary as well as in
-- application routes. Preserve the existing function signatures, security
-- context, administrator/service exceptions, ownership and privileges.
-- CREATE OR REPLACE keeps the existing trigger and policy references intact.

CREATE OR REPLACE FUNCTION public.protect_profile_fields()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not (
    public.current_is_admin()
    or coalesce(auth.role(), '') = 'service_role'
    or session_user = 'postgres'
  ) then
    new.role := old.role;
    new.tier := old.tier;
    new.status := old.status;
    new.referred_by := old.referred_by;
    new.email := old.email;
    new.access_expires_at := old.access_expires_at;
  end if;
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION public.current_is_active()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid()
      and p.status = 'active'
      and (p.access_expires_at is null or p.access_expires_at > now())
  );
$function$;
