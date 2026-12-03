-- Run AFTER applying the membership-expiry migration, in a single SQL request.
-- This verification never inserts, updates or reads real profile rows.
-- All fixtures and cloned functions live in pg_temp and are rolled back.
--
-- Important: SET ROLE authenticated does not change SESSION_USER. The real
-- trigger deliberately trusts a postgres session, so a postgres SQL-console
-- test would otherwise falsely permit every update. This harness clones the
-- deployed definitions and replaces only the profile table/admin dependency
-- and that session-identity expression with isolated fixture dependencies.
-- auth.uid() and auth.role() still read the ordinary request JWT claim settings.
-- This verifies deployed function behavior plus trigger metadata; it is not a
-- live end-to-end PostgREST or RLS penetration test.

begin;
set local statement_timeout = '15s';
set local lock_timeout = '2s';

create temporary table om_verify_profiles (
  id uuid primary key,
  role text not null,
  tier text not null default 'starter',
  status text not null,
  referred_by uuid,
  email text,
  full_name text,
  access_expires_at timestamptz
) on commit drop;

create temporary table om_verify_results (
  name text primary key,
  passed boolean not null
) on commit drop;

create function pg_temp.om_verify_assert(test_name text, passed boolean)
returns void language plpgsql as $assert$
begin
  if passed is distinct from true then
    raise exception 'Membership-expiry verification failed: %', test_name;
  end if;
  insert into pg_temp.om_verify_results values (test_name, true);
end;
$assert$;

do $clone$
declare
  definition text;
begin
  perform pg_temp.om_verify_assert('real profile protection trigger is enabled', exists (
    select 1 from pg_trigger
    where tgrelid = 'public.profiles'::regclass
      and tgfoid = 'public.protect_profile_fields()'::regprocedure
      and not tgisinternal and tgenabled in ('O', 'A') and (tgtype & 19) = 19
  ));

  definition := pg_get_functiondef('public.current_is_admin()'::regprocedure);
  definition := replace(definition, 'public.current_is_admin()', 'pg_temp.om_verify_is_admin()');
  definition := replace(definition, 'public.profiles', 'pg_temp.om_verify_profiles');
  execute definition;

  definition := pg_get_functiondef('public.current_is_active()'::regprocedure);
  definition := replace(definition, 'public.current_is_active()', 'pg_temp.om_verify_is_active()');
  definition := replace(definition, 'public.profiles', 'pg_temp.om_verify_profiles');
  execute definition;

  definition := pg_get_functiondef('public.protect_profile_fields()'::regprocedure);
  perform pg_temp.om_verify_assert('expected postgres-session exception was inspected',
    position('session_user = ''postgres''' in definition) > 0);
  definition := replace(definition, 'public.protect_profile_fields()', 'pg_temp.om_verify_protect_profile_fields()');
  definition := replace(definition, 'public.current_is_admin()', 'pg_temp.om_verify_is_admin()');
  definition := replace(definition, 'session_user = ''postgres''',
    'current_setting(''om.verify_session_user'', true) = ''postgres''');
  execute definition;
end;
$clone$;

create trigger om_verify_profile_fields before update on om_verify_profiles
for each row execute function pg_temp.om_verify_protect_profile_fields();

insert into om_verify_profiles (id, role, status, email, full_name, access_expires_at) values
  ('00000000-0000-4000-8000-000000000001', 'member', 'active', 'fixture@example.invalid', 'Before', now() + interval '1 day'),
  ('00000000-0000-4000-8000-000000000002', 'admin', 'active', null, null, null),
  ('00000000-0000-4000-8000-000000000003', 'member', 'active', null, null, now() - interval '1 second'),
  ('00000000-0000-4000-8000-000000000004', 'member', 'active', null, null, null),
  ('00000000-0000-4000-8000-000000000005', 'member', 'pending', null, null, null),
  ('00000000-0000-4000-8000-000000000006', 'member', 'suspended', null, null, now() + interval '1 day'),
  ('00000000-0000-4000-8000-000000000007', 'member', 'active', null, null, now()),
  ('00000000-0000-4000-8000-000000000008', 'member', 'active', null, null, now() + interval '1 second');

do $verify$
declare
  original_expiry timestamptz;
  profile pg_temp.om_verify_profiles%rowtype;
  candidate record;
begin
  perform set_config('om.verify_session_user', 'authenticator', true);
  perform set_config('request.jwt.claims', '{}', true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  perform set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000001', true);
  select access_expires_at into original_expiry from pg_temp.om_verify_profiles where id = auth.uid();

  update pg_temp.om_verify_profiles set access_expires_at = now() + interval '100 years' where id = auth.uid();
  perform pg_temp.om_verify_assert('member cannot extend their access expiration',
    (select access_expires_at = original_expiry from pg_temp.om_verify_profiles where id = auth.uid()));

  update pg_temp.om_verify_profiles set access_expires_at = null where id = auth.uid();
  perform pg_temp.om_verify_assert('member cannot clear their access expiration',
    (select access_expires_at = original_expiry from pg_temp.om_verify_profiles where id = auth.uid()));

  update pg_temp.om_verify_profiles set role = 'admin', tier = 'elite', status = 'suspended',
    referred_by = '00000000-0000-4000-8000-000000000002', email = 'changed@example.invalid', full_name = 'After'
    where id = auth.uid();
  select * into profile from pg_temp.om_verify_profiles where id = auth.uid();
  perform pg_temp.om_verify_assert('existing protected fields remain protected',
    profile.role = 'member' and profile.tier = 'starter' and profile.status = 'active'
    and profile.referred_by is null and profile.email = 'fixture@example.invalid');
  perform pg_temp.om_verify_assert('ordinary profile edits still work', profile.full_name = 'After');

  perform set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000002', true);
  update pg_temp.om_verify_profiles set access_expires_at = now() + interval '2 days'
    where id = '00000000-0000-4000-8000-000000000001';
  perform pg_temp.om_verify_assert('admin can extend a member grant',
    (select access_expires_at = now() + interval '2 days' from pg_temp.om_verify_profiles
      where id = '00000000-0000-4000-8000-000000000001'));

  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', 'service_role', true);
  update pg_temp.om_verify_profiles set access_expires_at = null
    where id = '00000000-0000-4000-8000-000000000001';
  perform pg_temp.om_verify_assert('service role can grant indefinite access',
    (select access_expires_at is null from pg_temp.om_verify_profiles
      where id = '00000000-0000-4000-8000-000000000001'));

  perform set_config('request.jwt.claim.role', 'authenticated', true);
  perform set_config('om.verify_session_user', 'postgres', true);
  update pg_temp.om_verify_profiles set access_expires_at = now() + interval '3 days'
    where id = '00000000-0000-4000-8000-000000000001';
  perform pg_temp.om_verify_assert('existing postgres administration exception is unchanged',
    (select access_expires_at = now() + interval '3 days' from pg_temp.om_verify_profiles
      where id = '00000000-0000-4000-8000-000000000001'));
  perform set_config('om.verify_session_user', 'authenticator', true);

  for candidate in select * from (values
    ('00000000-0000-4000-8000-000000000003', false, 'expired active grant is denied'),
    ('00000000-0000-4000-8000-000000000004', true, 'active member without expiry is allowed'),
    ('00000000-0000-4000-8000-000000000005', false, 'pending membership is denied'),
    ('00000000-0000-4000-8000-000000000006', false, 'suspended membership is denied'),
    ('00000000-0000-4000-8000-000000000007', false, 'grant expiring exactly now is denied'),
    ('00000000-0000-4000-8000-000000000008', true, 'active future grant is allowed'),
    ('00000000-0000-4000-8000-000000000009', false, 'missing profile is denied')
  ) as cases(id, expected, label)
  loop
    perform set_config('request.jwt.claim.sub', candidate.id, true);
    perform pg_temp.om_verify_assert(candidate.label,
      pg_temp.om_verify_is_active() is not distinct from candidate.expected);
  end loop;
  perform set_config('request.jwt.claim.sub', '', true);
  perform pg_temp.om_verify_assert('anonymous identity is denied', not pg_temp.om_verify_is_active());
  perform pg_temp.om_verify_assert('all expected assertions ran',
    (select count(*) = 17 from pg_temp.om_verify_results));
end;
$verify$;

-- ROLLBACK clears every fixture/function/claim-setting change in this request.
rollback;
select 'membership expiry verification passed: 18 assertions; temporary fixtures rolled back' as verification;
