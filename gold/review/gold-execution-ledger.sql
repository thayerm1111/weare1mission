-- REVIEW ONLY. Never auto-apply. No account, grant, policy or ticket is provisioned here.
-- Depends on gold-live-links.sql and existing FLOW tables. Separate privileged control plane
-- must publish immutable, independently approved versions and fresh, exact signal verdicts.
-- That control plane cannot grant member consent. The service has only named RPC access.
begin;
create schema gold_review;
revoke all on schema gold_review from public, anon, authenticated, service_role;
create table gold_review.approvals (
  revision integer generated always as identity primary key,
  owner_id uuid not null references public.profiles(id),
  environment text not null check (environment in ('demo','live')),
  account_id text not null check (account_id ~ '^[1-9][0-9]{0,31}$'),
  connection_id uuid not null, acc_num text not null, version text not null check (version <> ''),
  risk_pct numeric not null check (risk_pct > 0 and risk_pct <= 0.25),
  trade_usd numeric not null check (trade_usd > 0 and trade_usd < 1000000),
  daily_usd numeric not null check (daily_usd >= trade_usd and daily_usd < 1000000),
  approved boolean not null default false, isolated boolean not null default false,
  valid_until timestamptz not null, confirmed_at timestamptz, revoked_at timestamptz,
  real_money boolean not null default false
);
create unique index gold_one_consent on gold_review.approvals(environment,account_id)
  where confirmed_at is not null and revoked_at is null;

-- One current, exact published signal per reviewed revision. Missing/stale data means blocked.
create table gold_review.verdicts (
  revision integer primary key references gold_review.approvals(revision),
  signal jsonb not null check (jsonb_typeof(signal)='object'),
  checked_ms bigint not null, market_ms bigint not null, mid numeric not null,
  instrument_id text not null, units numeric not null,
  commission numeric not null, slippage numeric not null, max_spread numeric not null,
  min_distance numeric not null, news_clear boolean not null default false,
  market_open boolean not null default false, data_fresh boolean not null default false,
  recovery_online boolean not null default false
);
create table gold_review.intents (
  claim_key text primary key, owner_id uuid not null, environment text not null,
  account_id text not null, revision integer not null references gold_review.approvals(revision),
  signal_id text not null, reserved_usd numeric not null check (reserved_usd > 0),
  intent jsonb not null, state text not null default 'reserved'
    check (state in ('reserved','unknown','protected','safety_review','settled')),
  result jsonb, reserved_at timestamptz not null default clock_timestamp(),
  settled_at timestamptz, realized_loss_usd numeric,
  check (state <> 'settled' or (settled_at is not null and realized_loss_usd is not null and realized_loss_usd >= 0)),
  unique(environment,account_id,signal_id)
);
-- No timeout, release or retry RPC. Only independent, audited reconciliation of broker history
-- and fees may settle a position or prove a non-fill. Any interrupted dispatch stays quarantined.
create unique index gold_one_exposure on gold_review.intents(environment,account_id) where state <> 'settled';
create index gold_daily on gold_review.intents(environment,account_id,settled_at);
alter table gold_review.approvals enable row level security;
alter table gold_review.verdicts enable row level security;
alter table gold_review.intents enable row level security;
revoke all on all tables in schema gold_review from public, anon, authenticated, service_role;
revoke all on all sequences in schema gold_review from public, anon, authenticated, service_role;

-- Only the server can call this. p_owner derives from auth.getUser(), never a request field.
-- An immutable revision binds the broker account, login, strategy, caps and validity window.
create function public.gold_review_consent(p_owner uuid,p_revision integer,p_action text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  if p_action='revoke' then
    update gold_review.approvals set revoked_at=clock_timestamp()
      where revision=p_revision and owner_id=p_owner and revoked_at is null;
  else
    update gold_review.approvals a set confirmed_at=clock_timestamp(),real_money=(environment='live')
      where a.revision=p_revision and a.owner_id=p_owner and a.confirmed_at is null and a.revoked_at is null
      and a.approved and a.isolated and a.valid_until > clock_timestamp()
      and a.valid_until <= clock_timestamp()+interval '24 hours'
      and ((a.environment='live' and p_action='confirm_real_money' and exists(
        select 1 from public.gold_live_links l where l.user_id=p_owner and l.account_id=a.account_id))
        or (a.environment='demo' and p_action='confirm_demo'))
      and exists(select 1 from public.flow_broker_accounts x join public.flow_broker_connections c on c.id=x.connection_id
        where x.user_id=p_owner and c.user_id=p_owner and c.id=a.connection_id and c.status='connected'
        and c.broker='tradelocker' and c.environment=a.environment and x.environment=a.environment
        and x.account_id::text=a.account_id and x.acc_num::text=a.acc_num);
  end if;
  return found;
end;
$$;

create function public.gold_review_permission(p_owner uuid,p_account jsonb,p_signal jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  a gold_review.approvals%rowtype;
  v gold_review.verdicts%rowtype;
  ms bigint;
  remaining numeric;
begin
  if p_account->>'memberId' is distinct from p_owner::text then return null; end if;
  select * into a from gold_review.approvals where owner_id=p_owner and environment=p_account->>'env'
    and account_id=p_account->>'accountId' and connection_id::text=p_account->>'connectionId'
    and acc_num=p_account->>'accNum' and version=p_signal->>'version' and approved and isolated
    and confirmed_at is not null and revoked_at is null and (environment='demo' or real_money)
    for update;
  if not found then return null; end if;
  select * into v from gold_review.verdicts where revision=a.revision and signal=p_signal
    and news_clear and market_open and data_fresh and recovery_online for share;
  if not found then return null; end if;
  perform 1 from public.profiles p join public.flow_broker_connections c on c.user_id=p.id
    join public.flow_broker_accounts x on x.connection_id=c.id and x.user_id=p.id
    where p.id=p_owner and (p.role='admin' or (p.status='active' and
      (p.access_expires_at is null or p.access_expires_at>clock_timestamp())))
    and c.id=a.connection_id and c.status='connected' and c.broker='tradelocker'
    and c.environment=a.environment and x.environment=a.environment
    and x.account_id::text=a.account_id and x.acc_num::text=a.acc_num
    and x.autotrade_enabled and x.manage_trades and x.kill_switch_at is null
    and coalesce(x.permissions->>'allow_entries','true')='true'
    and coalesce(x.permissions->>'allow_close','true')='true'
    and coalesce(x.permissions->>'allow_stop_move','true')='true' for share of p,c,x;
  if not found then return null; end if;
  if a.environment='live' then
    perform 1 from public.gold_live_links where user_id=p_owner and account_id=a.account_id for share;
    if not found then return null; end if;
  end if;
  ms:=floor(extract(epoch from clock_timestamp())*1000);
  if v.checked_ms not between ms-5000 and ms or v.market_ms not between ms-5000 and ms
    or a.valid_until<=clock_timestamp() or p_signal->>'mode' is distinct from 'execution'
    or p_signal->>'symbol' is distinct from 'XAUUSD' or (p_signal->>'expiresAt')::bigint<=ms
    or exists(select 1 from gold_review.intents where environment=a.environment and account_id=a.account_id
      and (state <> 'settled' or signal_id=p_signal->>'id')) then return null; end if;
  select a.daily_usd-coalesce(sum(realized_loss_usd),0) into remaining from gold_review.intents
    where environment=a.environment and account_id=a.account_id and state='settled'
    and settled_at>=date_trunc('day',clock_timestamp(),'UTC');
  if remaining<=0 then return null; end if;
  return jsonb_build_object('account',p_account,'version',a.version,'revision',a.revision,
    'armedAt',ceil(extract(epoch from a.confirmed_at)*1000),'armedUntil',floor(extract(epoch from a.valid_until)*1000),
    'enabled',true,'allowRealMoney',a.real_money,'approvedVersion',a.approved,'memberActive',true,
    'newsClear',v.news_clear,'marketOpen',v.market_open,'dataFresh',v.data_fresh,'isolated',a.isolated,
    'checkedAt',v.checked_ms,'marketAt',v.market_ms,'marketMid',v.mid,'expectedUnits',v.units,
    'expectedInstrumentId',v.instrument_id,'minDistance',v.min_distance,'riskPct',a.risk_pct,
    'maxLossUsd',a.trade_usd,'remainingTodayUsd',remaining,'commissionPerLot',v.commission,
    'slippagePerSide',v.slippage,'maxSpread',v.max_spread);
end;
$$;

create function public.gold_review_claim(p_owner uuid,p_intent jsonb,p_permission jsonb)
returns boolean language plpgsql security definer set search_path='' as $$
declare
  a jsonb:=p_intent->'account'; s jsonb:=p_intent->'signal'; b jsonb:=p_intent->'snapshot';
  p jsonb; ms bigint; cap numeric; loss numeric; expected_key text;
begin
  if p_owner is null or p_intent is null or p_permission is null then return false; end if;
  perform pg_advisory_xact_lock(hashtextextended((a->>'env')||':'||(a->>'accountId'),0));
  p:=public.gold_review_permission(p_owner,a,s);
  if p is null or p is distinct from p_permission then return false; end if;
  ms:=floor(extract(epoch from clock_timestamp())*1000);
  expected_key:='gold:'||(a->>'env')||':'||(a->>'accountId')||':'||((s->>'signalAt')::bigint/300000)::text;
  cap:=(p_intent->>'maxLossUsd')::numeric;
  loss:=(p_intent->>'qty')::numeric * ((abs((p_intent->>'worstEntry')::numeric-(s->>'sl')::numeric)
      +(p->>'slippagePerSide')::numeric)*(p->>'expectedUnits')::numeric+(p->>'commissionPerLot')::numeric);
  if (p_intent->>'key'=expected_key and p_intent->'revision'=p->'revision'
    and p_intent->'instrumentId'=p->'expectedInstrumentId' and b->'units'=p->'expectedUnits'
    and (s->>'signalAt')::bigint between (p->>'armedAt')::bigint and ms
    and (b->>'asOf')::bigint between ms-2000 and ms and (p_intent->>'notAfterMs')::bigint>ms
    and loss>0 and loss<=cap and cap<=(p->>'maxLossUsd')::numeric
    and cap<=(p->>'remainingTodayUsd')::numeric and cap<=(b->>'equity')::numeric*(p->>'riskPct')::numeric/100
    and (p_intent->>'qty')::numeric>0) is not true then return false; end if;
  insert into gold_review.intents(claim_key,owner_id,environment,account_id,revision,signal_id,reserved_usd,intent)
    values(expected_key,p_owner,a->>'env',a->>'accountId',(p->>'revision')::integer,s->>'id',cap,p_intent)
    on conflict do nothing;
  return found;
end;
$$;

create function public.gold_review_record(p_owner uuid,p_result jsonb)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  if p_result->>'status' in ('unknown','protected','safety_review') then
    update gold_review.intents set state=p_result->>'status',result=p_result
      where owner_id=p_owner and claim_key=p_result->>'key' and state='reserved';
    return found;
  end if;
  return false;
end;
$$;
revoke all on function public.gold_review_consent(uuid,integer,text), public.gold_review_permission(uuid,jsonb,jsonb),
  public.gold_review_claim(uuid,jsonb,jsonb), public.gold_review_record(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.gold_review_consent(uuid,integer,text), public.gold_review_permission(uuid,jsonb,jsonb),
  public.gold_review_claim(uuid,jsonb,jsonb), public.gold_review_record(uuid,jsonb) to service_role;
commit;
