-- Independent, simulated research accounts only. No broker or delivery permissions.
create table public.gold_validation_accounts (
  profile text primary key check (profile in ('fiveDayBreak','alignedSweep')),
  revision bigint not null default 0 check(revision>=0),
  state jsonb,
  last_signal bigint not null default 0 check(last_signal>=0),
  updated_at timestamptz not null default now(),
  check ((revision=0 and state is null) or
         (revision>0 and state is not null and (state->>'mode') is not distinct from 'paper'))
);
alter table public.gold_validation_accounts enable row level security;
revoke all on public.gold_validation_accounts from public, anon, authenticated, service_role;
grant select, update (revision,state,last_signal,updated_at) on public.gold_validation_accounts to service_role;
insert into public.gold_validation_accounts(profile) values ('fiveDayBreak'),('alignedSweep');
