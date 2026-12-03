-- Exact pre-change definitions captured from production on 2026-12-03.
-- Emergency rollback only: this reopens the two documented expiration gaps.
-- CREATE OR REPLACE preserves the existing function owners, ACLs and trigger links.
-- Do not run during normal verification.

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
  select exists (select 1 from public.profiles p where p.id = auth.uid() and p.status = 'active');
  $function$;
