-- Shared reference portfolios. No user IDs, destination IDs or secrets.
create table if not exists public.gold_signal_accounts (
  profile text primary key check (profile in ('original','aggressive')),
  revision bigint not null default 0,
  state jsonb,
  updated_at timestamptz not null default now()
);
create table if not exists public.gold_signal_events (
  signal_at timestamptz primary key,
  profile text not null references public.gold_signal_accounts(profile),
  plan_id text not null unique,
  opened_at timestamptz not null,
  expires_at timestamptz not null,
  delivery text not null check (delivery in ('disabled','claimed','sent','failed','unknown','expired')),
  telegram_message_id bigint,
  error_code text,
  updated_at timestamptz not null default now()
);
alter table public.gold_signal_accounts enable row level security;
alter table public.gold_signal_events enable row level security;
revoke all on public.gold_signal_accounts, public.gold_signal_events from public, anon, authenticated;
grant select, update on public.gold_signal_accounts to service_role;
grant select, insert, update on public.gold_signal_events to service_role;
insert into public.gold_signal_accounts(profile) values ('original'),('aggressive') on conflict do nothing;

-- A single commit advances a profile and claims a fresh signal for the winning worker.
-- The candle key is global, including across restarts and changes to a plan's price.
create or replace function public.gold_commit_signal(
  p_profile text, p_revision bigint, p_state jsonb, p_plan jsonb, p_send boolean
) returns text language plpgsql security invoker set search_path='' as $$
declare
  v_delivery text;
  v_signal timestamptz;
  v_expiry timestamptz;
begin
  if p_state is null or p_state->>'mode' is distinct from 'paper' then
    raise exception 'invalid signal state';
  end if;
  update public.gold_signal_accounts
    set state=p_state, revision=revision+1, updated_at=now()
    where profile=p_profile and revision=p_revision;
  if not found then return 'conflict'; end if;
  if p_plan is null then return 'watching'; end if;
  if p_plan->>'mode' is distinct from 'paper' or p_plan->>'symbol' is distinct from 'XAUUSD'
    or p_state#>>'{position,planId}' is distinct from p_plan->>'id' then
    raise exception 'invalid signal plan';
  end if;
  v_signal := to_timestamp((p_plan->>'signalAt')::double precision/1000);
  v_expiry := to_timestamp((p_plan->>'expiresAt')::double precision/1000);
  v_delivery := case when v_signal > now() or v_expiry <= now() or v_expiry > v_signal+interval '5 minutes'
    then 'expired' when p_send then 'claimed' else 'disabled' end;
  insert into public.gold_signal_events(signal_at,profile,plan_id,opened_at,expires_at,delivery)
    values(v_signal,p_profile,p_plan->>'id',to_timestamp((p_state#>>'{position,openedAt}')::double precision/1000),v_expiry,v_delivery)
    on conflict do nothing;
  if not found then return 'duplicate'; end if;
  return v_delivery;
end;
$$;
revoke all on function public.gold_commit_signal(text,bigint,jsonb,jsonb,boolean) from public, anon, authenticated;
grant execute on function public.gold_commit_signal(text,bigint,jsonb,jsonb,boolean) to service_role;

create table if not exists public.gold_signal_destination (
  id int primary key check (id=1),
  enabled boolean not null default false,
  channel_id text,
  channel_title text,
  bot_id bigint,
  updated_at timestamptz not null default now(),
  check (not enabled or (channel_id is not null and bot_id is not null))
);
alter table public.gold_signal_destination enable row level security;
revoke all on public.gold_signal_destination from public, anon, authenticated;
grant select, update on public.gold_signal_destination to service_role;
insert into public.gold_signal_destination(id) values (1) on conflict do nothing;
create index if not exists gold_signal_events_profile_opened on public.gold_signal_events(profile,opened_at desc);
