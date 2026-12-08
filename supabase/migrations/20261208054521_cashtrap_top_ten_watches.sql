-- Allow up to ten ranked pairs in a new or restored pass watch. Existing
-- watch snapshots retain their original pair count, sequence and expiry.
create or replace function public.cashtrap_save_pass_scan(p_user uuid,p_pass uuid,p_request uuid,p_snapshot jsonb)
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
    if jsonb_array_length(p_snapshot->'records') not between 1 and 10 then return jsonb_build_object('status','no_market'); end if;
    insert into public.cashtrap_scan_receipts(user_id,request_id,pass_id,completed_at,watch_expires_at,snapshot)
      values(p_user,p_request,p_pass,clock_timestamp(),least(pass_until,to_timestamp(candle+900)),p_snapshot)
      returning * into rec;
  end if;
  return jsonb_build_object('status','complete','replayed',replayed,'requestId',rec.request_id,'snapshot',rec.snapshot,
    'watchExpiresAt',floor(extract(epoch from rec.watch_expires_at))::bigint,'passExpiresAt',floor(extract(epoch from pass_until))::bigint);
end $$;

revoke all on function public.cashtrap_save_pass_scan(uuid,uuid,uuid,jsonb) from public, anon, authenticated;
grant execute on function public.cashtrap_save_pass_scan(uuid,uuid,uuid,jsonb) to service_role;
