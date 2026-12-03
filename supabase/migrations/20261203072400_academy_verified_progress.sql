-- Already applied on 2026-12-03; retained with the application that uses it.
create table public.academy_learning_progress (
  user_id uuid primary key references auth.users(id) on delete cascade,
  foundation jsonb not null default '{}'::jsonb check (jsonb_typeof(foundation) = 'object'),
  advanced jsonb not null default '{}'::jsonb check (jsonb_typeof(advanced) = 'object'),
  current_session jsonb check (current_session is null or jsonb_typeof(current_session) = 'object'),
  revision bigint not null default 0 check (revision >= 0),
  updated_at timestamptz not null default now()
);
alter table public.academy_learning_progress enable row level security;
revoke all on table public.academy_learning_progress from anon, authenticated;
grant select on table public.academy_learning_progress to authenticated;
grant select, insert, update, delete on table public.academy_learning_progress to service_role;
create policy academy_learning_progress_read_own
on public.academy_learning_progress for select to authenticated
using ((select auth.uid()) = user_id);
comment on table public.academy_learning_progress is
  'Server-verified academy coverage and assessments. Revision-checked writes prevent concurrent learning sessions from double-crediting elapsed time.';
