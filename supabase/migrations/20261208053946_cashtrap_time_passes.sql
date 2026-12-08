-- One wallet debit opens thirty minutes of unlimited scans. Unlock request keys
-- remain associated with their original pass, including after that pass expires.
create table public.cashtrap_time_passes (
  user_id uuid not null references auth.users(id) on delete cascade,
  id uuid not null default gen_random_uuid(),
  starts_at timestamptz not null,
  expires_at timestamptz not null,
  balance_after integer not null check (balance_after >= 0),
  primary key (user_id, id),
  check (expires_at = starts_at + interval '30 minutes')
);
create index cashtrap_member_pass_expiry on public.cashtrap_time_passes(user_id, expires_at desc);

create table public.cashtrap_pass_requests (
  user_id uuid not null,
  request_id uuid not null,
  pass_id uuid not null,
  primary key (user_id, request_id),
  foreign key (user_id, pass_id) references public.cashtrap_time_passes(user_id, id) on delete cascade
);
alter table public.cashtrap_time_passes enable row level security;
alter table public.cashtrap_pass_requests enable row level security;
revoke all on public.cashtrap_time_passes, public.cashtrap_pass_requests from public, anon, authenticated, service_role;
grant select, insert on public.cashtrap_time_passes, public.cashtrap_pass_requests to service_role;

-- A scan associated with a pass has no debit or balance of its own. Previously
-- purchased watch windows retain their original expiry and remain restorable.
alter table public.cashtrap_scan_receipts
  add column pass_id uuid,
  add foreign key (user_id, pass_id) references public.cashtrap_time_passes(user_id, id) on delete cascade,
  drop constraint cashtrap_scan_receipts_check,
  add check (
    (completed_at is null and pass_id is null and watch_expires_at is null and balance_after is null and snapshot is null)
    or (completed_at is not null and watch_expires_at is not null and
      ((pass_id is null and balance_after is not null and balance_after >= 0) or (pass_id is not null and balance_after is null)))
  );
create index cashtrap_snapshots_to_release on public.cashtrap_scan_receipts(user_id, watch_expires_at) where snapshot is not null;

-- Stop older clients and deployments from billing per scan at cutover.
revoke execute on function public.cashtrap_begin_paid_scan(uuid,uuid) from service_role;
revoke execute on function public.cashtrap_finish_paid_scan(uuid,uuid,uuid,jsonb) from service_role;
delete from public.credit_tariffs where feature='cashtrap_scan';
insert into public.credit_tariffs(feature,cost) values ('cashtrap_pass',10)
on conflict (feature) do update set cost=excluded.cost;

create function public.cashtrap_unlock_pass(p_user uuid, p_request uuid) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  pass public.cashtrap_time_passes%rowtype;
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

create function public.cashtrap_save_pass_scan(p_user uuid,p_pass uuid,p_request uuid,p_snapshot jsonb)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  pass_until timestamptz;
  rec public.cashtrap_scan_receipts%rowtype;
  candle bigint;
  replayed boolean;
begin
  if p_user is null or p_pass is null or p_request is null then raise exception 'Missing Cashtrap scan identity'; end if;
  -- No market fetch or wallet operation runs while holding the lock. Two
  -- completions with the same UUID must return the same ordered basket.
  perform pg_advisory_xact_lock(hashtextextended(p_user::text, 41073));
  if not exists (select 1 from public.profiles where id=p_user and
    (role='admin' or (status='active' and (access_expires_at is null or access_expires_at>clock_timestamp())))) then
    return jsonb_build_object('status','forbidden');
  end if;
  select expires_at into pass_until from public.cashtrap_time_passes where user_id=p_user and id=p_pass and expires_at>clock_timestamp();
  if not found then return jsonb_build_object('status','pass_expired'); end if;

  update public.cashtrap_scan_receipts set snapshot=null where user_id=p_user and watch_expires_at<=clock_timestamp() and snapshot is not null;
  select * into rec from public.cashtrap_scan_receipts where user_id=p_user and request_id=p_request;
  replayed := found;
  if replayed then
    if rec.pass_id is distinct from p_pass or rec.watch_expires_at<=clock_timestamp() or rec.snapshot is null then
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
    if jsonb_array_length(p_snapshot->'records') not between 1 and 5 then return jsonb_build_object('status','no_market'); end if;
    insert into public.cashtrap_scan_receipts(user_id,request_id,pass_id,completed_at,watch_expires_at,snapshot)
      values(p_user,p_request,p_pass,clock_timestamp(),least(pass_until,to_timestamp(candle+900)),p_snapshot)
      returning * into rec;
  end if;
  return jsonb_build_object('status','complete','replayed',replayed,'requestId',rec.request_id,'snapshot',rec.snapshot,
    'watchExpiresAt',floor(extract(epoch from rec.watch_expires_at))::bigint,'passExpiresAt',floor(extract(epoch from pass_until))::bigint);
end $$;

revoke all on function public.cashtrap_unlock_pass(uuid,uuid) from public, anon, authenticated;
revoke all on function public.cashtrap_save_pass_scan(uuid,uuid,uuid,jsonb) from public, anon, authenticated;
grant execute on function public.cashtrap_unlock_pass(uuid,uuid) to service_role;
grant execute on function public.cashtrap_save_pass_scan(uuid,uuid,uuid,jsonb) to service_role;
