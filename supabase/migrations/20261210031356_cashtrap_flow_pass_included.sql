-- Cashtrap is included in the existing $99 FLOW Pass. Existing credit-purchased
-- thirty-minute passes and their receipts retain their original semantics.
-- Retain zero-cost unlock request IDs, too: a delayed retry after the member's
-- subscription ends must not turn an already-authorized free unlock into a debit.
alter table public.cashtrap_pass_requests
  alter column pass_id drop not null,
  add column subscription_access boolean not null default false,
  add constraint cashtrap_pass_requests_user_fkey foreign key (user_id)
    references auth.users(id) on delete cascade,
  add constraint cashtrap_pass_requests_access_check check (
    (subscription_access and pass_id is null)
    or (not subscription_access and pass_id is not null)
  );

alter table public.cashtrap_scan_receipts
  add column subscription_access boolean not null default false,
  drop constraint cashtrap_scan_receipts_check,
  add constraint cashtrap_scan_receipts_check check (
    (completed_at is null and pass_id is null and watch_expires_at is null
      and balance_after is null and snapshot is null and not subscription_access)
    or (completed_at is not null and watch_expires_at is not null and (
      (subscription_access and pass_id is null and balance_after is null)
      or (not subscription_access and (
        (pass_id is null and balance_after is not null and balance_after >= 0)
        or (pass_id is not null and balance_after is null)
      ))
    ))
  );

-- Keep the same status, renewal grace, cancellation, and pause rules as
-- src/lib/subscription.ts:isActive. This server-only read is the single Cashtrap
-- subscription decision used by the API and both mutation RPCs below.
create function public.cashtrap_flow_pass_access(p_user uuid)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  sub public.user_subscriptions%rowtype;
  evaluated_at timestamptz := clock_timestamp();
  access_until timestamptz;
begin
  select * into sub from public.user_subscriptions where user_id=p_user;
  if not found or sub.plan <> 'flow_pass' or sub.status not in ('active','trialing') then
    return jsonb_build_object('eligible',false);
  end if;

  if sub.paused_at is not null then
    access_until := coalesce(sub.paid_through,sub.current_period_end);
    if access_until is null or not isfinite(access_until) then
      return jsonb_build_object('eligible',false);
    end if;
    access_until := access_until + interval '1 minute';
  elsif sub.current_period_end is null or not isfinite(sub.current_period_end) then
    -- isActive honours active rows without a known date. Return a bounded
    -- deadline for the browser and recheck the authoritative row on every use.
    access_until := evaluated_at + interval '36 hours';
  else
    access_until := sub.current_period_end + case when sub.cancel_at_period_end
      then interval '1 minute' else interval '36 hours' end;
  end if;

  if access_until <= evaluated_at then return jsonb_build_object('eligible',false); end if;
  return jsonb_build_object('eligible',true,
    'startsAt',floor(extract(epoch from least(sub.created_at,evaluated_at)))::bigint,
    'expiresAt',floor(extract(epoch from access_until))::bigint);
end $$;

create function public.cashtrap_save_subscription_scan(p_user uuid,p_request uuid,p_snapshot jsonb)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  access jsonb;
  access_until timestamptz;
  rec public.cashtrap_scan_receipts%rowtype;
  candle bigint;
  replayed boolean;
begin
  if p_user is null or p_request is null then raise exception 'Missing Cashtrap scan identity'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_user::text, 41073));
  if not exists (select 1 from public.profiles where id=p_user and
    (role='admin' or (status='active' and (access_expires_at is null or access_expires_at>clock_timestamp())))) then
    return jsonb_build_object('status','forbidden');
  end if;

  -- Serialize a concurrent subscription update with this final entitlement
  -- check. No wallet operation or market fetch runs under the row lock.
  perform 1 from public.user_subscriptions where user_id=p_user for share;
  access := public.cashtrap_flow_pass_access(p_user);
  if (access->>'eligible')::boolean is not true then
    return jsonb_build_object('status','subscription_expired');
  end if;
  access_until := to_timestamp((access->>'expiresAt')::bigint);
  if access_until <= clock_timestamp() then return jsonb_build_object('status','subscription_expired'); end if;

  update public.cashtrap_scan_receipts set snapshot=null
    where user_id=p_user and watch_expires_at<=clock_timestamp() and snapshot is not null;
  select * into rec from public.cashtrap_scan_receipts where user_id=p_user and request_id=p_request;
  replayed := found;
  if replayed then
    if not rec.subscription_access or rec.watch_expires_at<=clock_timestamp() or rec.snapshot is null then
      return jsonb_build_object('status','expired');
    end if;
  else
    candle := (p_snapshot->>'window')::bigint;
    if candle is distinct from (floor(extract(epoch from clock_timestamp())/300)::bigint*300)
       or (p_snapshot->>'purchaseWindow')::bigint is distinct from candle
       or (p_snapshot->>'expiresAt')::bigint is distinct from candle+300
       or (p_snapshot->>'watchExpiresAt')::bigint is distinct from candle+900
       or octet_length(p_snapshot::text)>16384 or coalesce((p_snapshot->>'freshCount')::integer,0)<1
       or jsonb_typeof(p_snapshot->'records') is distinct from 'array' then
      return jsonb_build_object('status','no_market');
    end if;
    if jsonb_array_length(p_snapshot->'records') not between 1 and 10 then return jsonb_build_object('status','no_market'); end if;
    insert into public.cashtrap_scan_receipts(user_id,request_id,completed_at,watch_expires_at,snapshot,subscription_access)
      values(p_user,p_request,clock_timestamp(),least(access_until,to_timestamp(candle+900)),p_snapshot,true)
      returning * into rec;
  end if;
  return jsonb_build_object('status','complete','replayed',replayed,'requestId',rec.request_id,'snapshot',rec.snapshot,
    'watchExpiresAt',floor(extract(epoch from least(rec.watch_expires_at,access_until)))::bigint,
    'passExpiresAt',floor(extract(epoch from access_until))::bigint,'accessType','flow_pass','cost',0);
end $$;

-- The billing guard also protects old server deployments and open browser tabs:
-- an entitled subscriber must never reach the ten-credit debit below.
create or replace function public.cashtrap_unlock_pass(p_user uuid, p_request uuid) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  pass public.cashtrap_time_passes%rowtype;
  access jsonb;
  allowance integer;
  wallet jsonb;
  remaining integer;
  start_time timestamptz;
  ny_time timestamp;
  charged boolean := false;
begin
  if p_user is null or p_request is null then raise exception 'Missing Cashtrap unlock identity'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_user::text, 41073));
  if not exists (select 1 from public.profiles where id=p_user and
    (role='admin' or (status='active' and (access_expires_at is null or access_expires_at>clock_timestamp())))) then
    return jsonb_build_object('status','forbidden','charged',false);
  end if;

  perform 1 from public.user_subscriptions where user_id=p_user for share;
  access := public.cashtrap_flow_pass_access(p_user);
  if (access->>'eligible')::boolean is true then
    insert into public.cashtrap_pass_requests(user_id,request_id,pass_id,subscription_access)
      values(p_user,p_request,null,true) on conflict (user_id,request_id) do nothing;
    return jsonb_build_object('status','active','included',true,'cost',0,'durationSeconds',null,
      'startsAt',(access->>'startsAt')::bigint,'expiresAt',(access->>'expiresAt')::bigint,'charged',false);
  end if;

  if exists(select 1 from public.cashtrap_pass_requests
    where user_id=p_user and request_id=p_request and subscription_access) then
    return jsonb_build_object('status','expired','charged',false);
  end if;

  select p.* into pass from public.cashtrap_time_passes p
    join public.cashtrap_pass_requests r on r.user_id=p.user_id and r.pass_id=p.id
   where r.user_id=p_user and r.request_id=p_request;
  if found then
    if pass.expires_at<=clock_timestamp() then return jsonb_build_object('status','expired','charged',false); end if;
  else
    select * into pass from public.cashtrap_time_passes where user_id=p_user and expires_at>clock_timestamp()
     order by expires_at desc limit 1;
    if not found then
      ny_time := clock_timestamp() at time zone 'America/New_York';
      if extract(isodow from ny_time)=6 or (extract(isodow from ny_time)=5 and ny_time::time>=time '17:00')
         or (extract(isodow from ny_time)=7 and ny_time::time<time '17:00') then
        return jsonb_build_object('status','no_market','charged',false);
      end if;
      select coalesce((select value from public.credit_settings where key='daily_free'),5) into allowance;
      wallet := public.spend_credits_for(p_user,10,allowance,'cashtrap_pass');
      if (wallet->>'ok')::boolean is not true then
        if wallet->>'error'='insufficient' then
          return jsonb_build_object('status','insufficient','charged',false,'balance',
            (wallet->>'daily_left')::integer+(wallet->>'purchased')::integer);
        end if;
        raise exception 'Cashtrap credit debit unavailable';
      end if;
      remaining := (wallet->>'daily_left')::integer+(wallet->>'purchased')::integer;
      start_time := clock_timestamp();
      insert into public.cashtrap_time_passes(user_id,starts_at,expires_at,balance_after)
        values(p_user,start_time,start_time+interval '30 minutes',remaining) returning * into pass;
      charged := true;
    end if;
    -- Bind even a second device's independent request to the recovered pass,
    -- so its delayed retry cannot purchase a new pass after expiry.
    insert into public.cashtrap_pass_requests(user_id,request_id,pass_id) values(p_user,p_request,pass.id);
  end if;
  return jsonb_build_object('status','active','passId',pass.id,
    'startsAt',floor(extract(epoch from pass.starts_at))::bigint,
    'expiresAt',floor(extract(epoch from pass.expires_at))::bigint,'balance',pass.balance_after,'charged',charged);
end $$;

revoke all on function public.cashtrap_flow_pass_access(uuid) from public, anon, authenticated;
revoke all on function public.cashtrap_save_subscription_scan(uuid,uuid,jsonb) from public, anon, authenticated;
revoke all on function public.cashtrap_unlock_pass(uuid,uuid) from public, anon, authenticated;
grant execute on function public.cashtrap_flow_pass_access(uuid) to service_role;
grant execute on function public.cashtrap_save_subscription_scan(uuid,uuid,jsonb) to service_role;
grant execute on function public.cashtrap_unlock_pass(uuid,uuid) to service_role;
