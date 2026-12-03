create table if not exists public.academy_course_modules (
  module_id text primary key check (module_id ~ '^[a-z0-9][a-z0-9-]{0,79}$'),
  content jsonb not null check (jsonb_typeof(content) = 'object' and content->>'id' = module_id),
  updated_at timestamptz not null default now()
);
alter table public.academy_course_modules enable row level security;
revoke all on table public.academy_course_modules from public, anon, authenticated;
grant select, insert, update, delete on table public.academy_course_modules to service_role;
comment on table public.academy_course_modules is
  'Protected Advanced Gold Academy content. Intentionally service-role-only; account approval and verified foundation completion are checked by the learning API.';
