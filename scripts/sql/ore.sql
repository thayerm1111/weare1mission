-- Separate from paper balances and view-only account links. No credentials.
create table public.gold_algo_accounts (
 user_id uuid not null references public.profiles(id),
 environment text not null check (environment in ('demo','live')),
 account_id text not null check (account_id ~ '^[1-9][0-9]{0,29}$'),
 connection_id uuid not null,
 acc_num text not null check (acc_num ~ '^[1-9][0-9]{0,29}$'),
 active boolean not null default true,
 state jsonb not null check (jsonb_typeof(state)='object' and state ? 'mode' and state->>'mode' in ('watch','armed','paused','review','locked','stopping')),
 rev uuid not null default gen_random_uuid(),
 busy_until bigint not null default 0,
 command text check (command in ('pause','flatten')),
 updated_at timestamptz not null default now(),
 primary key (user_id,environment,account_id)
);
create unique index gold_algo_one_selected on public.gold_algo_accounts(user_id) where active;
create unique index gold_algo_one_operator on public.gold_algo_accounts(environment,account_id) where active;
create table public.gold_algo_worker (
 id integer primary key check(id=1), at_ms bigint not null default 0
);
insert into public.gold_algo_worker (id) values (1);
alter table public.gold_algo_accounts enable row level security;
alter table public.gold_algo_worker enable row level security;
revoke all on public.gold_algo_accounts,public.gold_algo_worker from public,anon,authenticated;
grant select,insert,update on public.gold_algo_accounts to service_role;
grant select,update on public.gold_algo_worker to service_role;
