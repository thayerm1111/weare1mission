-- A purchase authorizes one fixed basket for its first three five-minute windows.
-- A retained receipt ID prevents a retried purchase from charging again after expiry.
create table public.cashtrap_scan_receipts (
  user_id uuid not null references auth.users(id) on delete cascade,
  request_id uuid not null,
  lease_id uuid not null default gen_random_uuid(),
  lease_until timestamptz not null default (now() + interval '120 seconds'),
  completed_at timestamptz,
  watch_expires_at timestamptz,
  balance_after integer,
  snapshot jsonb,
  primary key (user_id, request_id),
  check ((completed_at is null and watch_expires_at is null and balance_after is null and snapshot is null)
      or (completed_at is not null and watch_expires_at is not null and balance_after is not null and balance_after >= 0))
);
create unique index cashtrap_scan_one_pending on public.cashtrap_scan_receipts(user_id) where completed_at is null;
create index cashtrap_scan_recent on public.cashtrap_scan_receipts(user_id, completed_at desc) where completed_at is not null;
alter table public.cashtrap_scan_receipts enable row level security;
revoke all on public.cashtrap_scan_receipts from public, anon, authenticated;
grant select, insert, update, delete on public.cashtrap_scan_receipts to service_role;

insert into public.credit_tariffs(feature,cost) values ('cashtrap_scan',3)
on conflict (feature) do update set cost=excluded.cost;

create function public.cashtrap_begin_paid_scan(p_user uuid, p_request uuid) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  rec public.cashtrap_scan_receipts%rowtype;
  wk date := date_trunc('week', now() at time zone 'utc')::date;
  allowance int := coalesce((select value from public.credit_settings where key='daily_free'),5);
  available int;
begin
  if p_user is null or p_request is null then raise exception 'Missing scan identity'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,41073));

  update public.cashtrap_scan_receipts set snapshot=null
   where user_id=p_user and watch_expires_at<=now() and snapshot is not null;
  delete from public.cashtrap_scan_receipts
   where user_id=p_user and completed_at is null and lease_until<=now();

  select * into rec from public.cashtrap_scan_receipts where user_id=p_user and request_id=p_request;
  if found and rec.completed_at is not null then
    return jsonb_build_object('status',case when rec.watch_expires_at<=now() then 'expired' else 'complete' end,
      'requestId',rec.request_id,'snapshot',rec.snapshot,'balance',rec.balance_after,
      'watchExpiresAt',extract(epoch from rec.watch_expires_at)::bigint);
  end if;
  select * into rec from public.cashtrap_scan_receipts where user_id=p_user and completed_at is null;
  if found then return jsonb_build_object('status','busy','requestId',rec.request_id); end if;

  -- Read the effective balance without granting or charging on a failed market request.
  select case when coalesce(topped_up_on,wk-1)<wk then greatest(balance,allowance) else balance end
    into available from public.user_credits where user_id=p_user;
  if not found then available := greatest(5,allowance); end if;
  if available < 3 then return jsonb_build_object('status','insufficient','balance',available); end if;

  insert into public.cashtrap_scan_receipts(user_id,request_id) values(p_user,p_request) returning * into rec;
  return jsonb_build_object('status','claimed','leaseId',rec.lease_id);
end $$;

create function public.cashtrap_finish_paid_scan(p_user uuid,p_request uuid,p_lease uuid,p_snapshot jsonb)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  rec public.cashtrap_scan_receipts%rowtype;
  starts_at bigint;
  allowance int := coalesce((select value from public.credit_settings where key='daily_free'),5);
  spend jsonb;
  remaining int;
begin
  select * into rec from public.cashtrap_scan_receipts
   where user_id=p_user and request_id=p_request for update;
  if not found or rec.lease_id is distinct from p_lease then return jsonb_build_object('status','lease_lost'); end if;
  if rec.completed_at is not null then
    return jsonb_build_object('status',case when rec.watch_expires_at<=now() then 'expired' else 'complete' end,
      'requestId',rec.request_id,'snapshot',rec.snapshot,'balance',rec.balance_after,
      'watchExpiresAt',extract(epoch from rec.watch_expires_at)::bigint);
  end if;
  if rec.lease_until<=clock_timestamp() then return jsonb_build_object('status','lease_lost'); end if;
  if not exists (select 1 from public.profiles where id=p_user and
    (role='admin' or (status='active' and (access_expires_at is null or access_expires_at>now())))) then
    delete from public.cashtrap_scan_receipts where user_id=p_user and request_id=p_request;
    return jsonb_build_object('status','forbidden');
  end if;
  starts_at := (p_snapshot->>'window')::bigint;
  if starts_at is distinct from (floor(extract(epoch from clock_timestamp())/300)::bigint*300)
     or (p_snapshot->>'purchaseWindow')::bigint is distinct from starts_at
     or octet_length(p_snapshot::text)>16384
     or (p_snapshot->>'expiresAt')::bigint is distinct from starts_at+300
     or (p_snapshot->>'watchExpiresAt')::bigint is distinct from starts_at+900
     or coalesce((p_snapshot->>'freshCount')::int,0)<1 or jsonb_typeof(p_snapshot->'records') is distinct from 'array' then
    return jsonb_build_object('status','no_market');
  end if;
  if jsonb_array_length(p_snapshot->'records') not between 1 and 5 then
    return jsonb_build_object('status','no_market');
  end if;

  -- Reuse the site wallet and spend ledger under the same transaction as the receipt.
  spend := public.spend_credits_for(p_user,3,allowance,'cashtrap_scan');
  if (spend->>'ok')::boolean is not true then
    if spend->>'error' = 'insufficient' then
      delete from public.cashtrap_scan_receipts where user_id=p_user and request_id=p_request;
      return jsonb_build_object('status','insufficient','balance',(spend->>'daily_left')::int+(spend->>'purchased')::int);
    end if;
    raise exception 'Cashtrap credit debit unavailable';
  end if;
  remaining := (spend->>'daily_left')::int+(spend->>'purchased')::int;
  update public.cashtrap_scan_receipts set completed_at=now(), watch_expires_at=to_timestamp(starts_at+900),
      snapshot=p_snapshot,balance_after=remaining where user_id=p_user and request_id=p_request;
  return jsonb_build_object('status','complete','requestId',p_request,'snapshot',p_snapshot,
    'watchExpiresAt',starts_at+900,'balance',remaining);
end $$;

revoke all on function public.cashtrap_begin_paid_scan(uuid,uuid) from public, anon, authenticated;
revoke all on function public.cashtrap_finish_paid_scan(uuid,uuid,uuid,jsonb) from public, anon, authenticated;
grant execute on function public.cashtrap_begin_paid_scan(uuid,uuid) to service_role;
grant execute on function public.cashtrap_finish_paid_scan(uuid,uuid,uuid,jsonb) to service_role;
