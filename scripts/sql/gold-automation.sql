-- Gold Automation v1: independent paper-only storage. No broker credentials or live orders.
begin;
create table if not exists public.gold_paper_accounts (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  revision bigint not null default 0 check (revision >= 0),
  state jsonb not null check (jsonb_typeof(state) = 'object' and state->>'mode' = 'paper'),
  running boolean generated always as ((state->>'running')::boolean) stored,
  has_position boolean generated always as (state->'position' is not null and state->'position' <> 'null'::jsonb) stored,
  updated_at timestamptz not null default now()
);
create index if not exists gold_paper_accounts_active on public.gold_paper_accounts(user_id) where running or has_position;
create table if not exists public.gold_market_state (
  id text primary key check (id = 'latest'),
  snapshot jsonb,
  frames jsonb not null default '{}'::jsonb,
  quote jsonb,
  worker_heartbeat_at timestamptz not null default now(),
  error text
);
create table if not exists public.gold_research_runs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  report jsonb not null,
  created_at timestamptz not null default now()
);
create index if not exists gold_research_runs_user_created on public.gold_research_runs(user_id, created_at desc);
alter table public.gold_paper_accounts enable row level security;
alter table public.gold_market_state enable row level security;
alter table public.gold_research_runs enable row level security;
revoke all on public.gold_paper_accounts, public.gold_market_state, public.gold_research_runs from public, anon, authenticated;
grant select, insert, update on public.gold_paper_accounts, public.gold_market_state, public.gold_research_runs to service_role;

-- Optimistic revision checks make simultaneous worker ticks and pause requests atomic.
-- Invoker rights + service-role-only grants; no definer bypass and no client callable write API.
create or replace function public.gold_paper_compare_and_set(p_user_id uuid, p_revision bigint, p_state jsonb)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare affected integer;
begin
  if jsonb_typeof(p_state) <> 'object' or p_state->>'mode' is distinct from 'paper'
    or p_state->>'schemaVersion' is distinct from '1'
    or jsonb_typeof(p_state->'running') is distinct from 'boolean'
    or octet_length(p_state::text) > 4000000 then
    raise exception 'invalid_paper_state';
  end if;
  if p_revision = -1 then
    insert into public.gold_paper_accounts(user_id, revision, state) values (p_user_id, 0, p_state)
      on conflict (user_id) do nothing;
  else
    update public.gold_paper_accounts set state = p_state, revision = revision + 1, updated_at = now()
      where user_id = p_user_id and revision = p_revision;
  end if;
  get diagnostics affected = row_count;
  return affected = 1;
end;
$$;
revoke all on function public.gold_paper_compare_and_set(uuid, bigint, jsonb) from public, anon, authenticated;
grant execute on function public.gold_paper_compare_and_set(uuid, bigint, jsonb) to service_role;
commit;
