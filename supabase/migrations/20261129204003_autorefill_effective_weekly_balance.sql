-- Follow-up to the already-applied durable auto-refill migration. No consent backfill,
-- payment, wallet grant, or ledger mutation occurs here. Pending free credits must count
-- before deciding whether a member needs to buy more credits.
-- Exact source: get_credit_balance/spend_credits use Monday 00:00 UTC and daily_free,
-- defaulting to 5 when that settings row/value is absent. A genuine configured 0 stays 0.
create or replace function public.autorefill_effective_balance(p_balance integer,p_topped_up_on date)
returns integer language sql stable security invoker set search_path = '' as $$
  select case
    when p_balance is null or p_balance < 0 then null
    when coalesce(p_topped_up_on,w.week_start-1) < w.week_start
      then greatest(p_balance,coalesce((select value from public.credit_settings where key='daily_free'),5))
    else p_balance
  end
  from (select (date_trunc('week',now() at time zone 'utc'))::date as week_start) w;
$$;
revoke all on function public.autorefill_effective_balance(integer,date) from public,anon,authenticated;
grant execute on function public.autorefill_effective_balance(integer,date) to service_role;

-- Retain the original lock/consent/lease checks. Only the balance comparison changes;
-- missing wallets still fail closed. The eligibility read never applies a weekly grant.
create or replace function public.autorefill_claim_attempt(
  p_user uuid, p_owner uuid, p_recover_paused boolean default false,
  p_default_threshold integer default 3, p_default_credits integer default 50,
  p_default_amount_cents integer default 1999
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare s public.user_autorefill%rowtype; a public.autorefill_attempts%rowtype;
  v_balance integer; v_topped_up_on date; v_threshold integer; v_credits integer; v_amount integer; v_id uuid;
begin
  if p_user is null or p_owner is null then return jsonb_build_object('ok',false,'reason','invalid_member'); end if;
  perform pg_advisory_xact_lock(hashtextextended('autorefill:' || p_user::text, 0));
  select * into s from public.user_autorefill where user_id = p_user for update;
  update public.user_autorefill set last_checked_at = now() where user_id = p_user;
  select * into a from public.autorefill_attempts where user_id = p_user and closed_at is null for update;
  if found then
    -- A settings change may discard an attempt only when no external payment was ever submitted.
    if a.submitted_at is null and a.stripe_payment_intent_id is null and a.settings_revision is distinct from s.settings_revision then
      update public.autorefill_attempts set state='canceled',closed_at=now(),updated_at=now(),lease_owner=null,lease_expires_at=null,
        error_code='authorization_changed' where id=a.id;
    else
      if a.lease_owner is not null and a.lease_expires_at > now() then return jsonb_build_object('ok',false,'reason','busy'); end if;
      if a.next_retry_at > now() then return jsonb_build_object('ok',false,'reason','retry_wait'); end if;
      if a.state='reconciliation_required' and a.submitted_at is null and a.stripe_payment_intent_id is null then
        return jsonb_build_object('ok',false,'reason','reconciliation_required');
      end if;
      update public.autorefill_attempts set lease_owner=p_owner,lease_expires_at=now()+interval '2 minutes',updated_at=now()
        where id=a.id returning * into a;
      return jsonb_build_object('ok',true,'mode','resume','attempt',to_jsonb(a));
    end if;
  end if;
  if s.user_id is null then return jsonb_build_object('ok',false,'reason','not_enabled'); end if;
  if s.enabled is not true then return jsonb_build_object('ok',false,'reason','disabled'); end if;
  if s.setup_session_id is not null then return jsonb_build_object('ok',false,'reason','setup_in_progress'); end if;
  if s.status is distinct from 'active' and not (p_recover_paused is true and s.status is not distinct from 'paused') then return jsonb_build_object('ok',false,'reason','paused'); end if;
  if s.consent_at is null or s.consent_at > now() or s.consent_source not in ('setup_intent','historical_setup_intent','member_toggle','member_plan')
    or s.consent_source is null or coalesce(length(trim(s.consent_reference)),0)=0 then
    return jsonb_build_object('ok',false,'reason','consent_required');
  end if;
  if not exists (select 1 from public.profiles where id=p_user and status='active' and (access_expires_at is null or access_expires_at > now())) then
    return jsonb_build_object('ok',false,'reason','membership_inactive');
  end if;
  if s.stripe_customer_id is null or s.stripe_payment_method_id is null then return jsonb_build_object('ok',false,'reason','requires_setup'); end if;
  v_threshold := coalesce(s.threshold,p_default_threshold);
  v_credits := coalesce(s.refill_credits,p_default_credits);
  v_amount := coalesce(s.refill_price_cents,p_default_amount_cents);
  if v_threshold is null or v_threshold <= 0 or v_credits is null or v_credits < 1 or v_credits > 100000
    or v_amount is null or v_amount < 50 or v_amount > 1000000 then return jsonb_build_object('ok',false,'reason','invalid_plan'); end if;
  select balance,topped_up_on into v_balance,v_topped_up_on from public.user_credits where user_id=p_user for update;
  v_balance := public.autorefill_effective_balance(v_balance,v_topped_up_on);
  if v_balance is null or v_balance < 0 then return jsonb_build_object('ok',false,'reason','balance_unavailable'); end if;
  if v_balance >= v_threshold then return jsonb_build_object('ok',false,'reason','balance_above_threshold'); end if;
  if s.last_refill_at > now()-interval '15 minutes'
    or exists(select 1 from public.autorefill_credit_deliveries where user_id=p_user and credited_at > now()-interval '15 minutes')
    or exists(select 1 from public.credit_transactions where user_id=p_user and feature='autorefill' and kind='purchase' and created_at > now()-interval '15 minutes')
    or exists(select 1 from public.autorefill_attempts where user_id=p_user and closed_at is not null
      and state in ('failed','requires_setup') and settings_revision=s.settings_revision and created_at > now()-interval '15 minutes') then
    return jsonb_build_object('ok',false,'reason','cooldown');
  end if;
  v_id := gen_random_uuid();
  insert into public.autorefill_attempts(id,user_id,state,idempotency_key,credits,amount_cents,threshold,customer_id,payment_method_id,
    consent_at,consent_source,consent_reference,settings_revision,recovery_authorized,lease_owner,lease_expires_at)
    values(v_id,p_user,'created','autorefill-v1-' || v_id::text,v_credits,v_amount,v_threshold,s.stripe_customer_id,s.stripe_payment_method_id,
      s.consent_at,s.consent_source,s.consent_reference,s.settings_revision,p_recover_paused,p_owner,now()+interval '2 minutes') returning * into a;
  return jsonb_build_object('ok',true,'mode','new','attempt',to_jsonb(a));
end $$;

create or replace function public.autorefill_authorize_attempt(p_attempt uuid,p_owner uuid)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare s public.user_autorefill%rowtype; a public.autorefill_attempts%rowtype; v_user uuid; v_balance integer; v_topped_up_on date; reason text;
begin
  select user_id into v_user from public.autorefill_attempts where id=p_attempt;
  if v_user is null then return jsonb_build_object('ok',false,'reason','attempt_missing'); end if;
  perform pg_advisory_xact_lock(hashtextextended('autorefill:' || v_user::text,0));
  select * into s from public.user_autorefill where user_id=v_user for update;
  select * into a from public.autorefill_attempts where id=p_attempt for update;
  if a.closed_at is not null or p_owner is null or a.lease_owner is distinct from p_owner or a.lease_expires_at is null or a.lease_expires_at <= now() then
    return jsonb_build_object('ok',false,'reason','lease_lost');
  end if;
  if a.stripe_payment_intent_id is not null then return jsonb_build_object('ok',false,'reason','payment_exists'); end if;
  if a.submitted_at <= now()-interval '23 hours' then return jsonb_build_object('ok',false,'reason','idempotency_window_expired'); end if;
  if s.user_id is null or s.enabled is not true then reason := 'disabled';
  elsif s.setup_session_id is not null then reason := 'setup_in_progress';
  elsif s.settings_revision is distinct from a.settings_revision or s.consent_at is distinct from a.consent_at
    or s.consent_source is distinct from a.consent_source or s.consent_reference is distinct from a.consent_reference
    or s.stripe_customer_id is distinct from a.customer_id or s.stripe_payment_method_id is distinct from a.payment_method_id
    or coalesce(s.refill_credits,a.credits) <> a.credits or coalesce(s.refill_price_cents,a.amount_cents) <> a.amount_cents
    or coalesce(s.threshold,a.threshold) <> a.threshold then reason := 'authorization_changed';
  elsif s.status is distinct from 'active' and not (a.recovery_authorized is true and s.status is not distinct from 'paused') then reason := 'paused';
  elsif not exists(select 1 from public.profiles where id=v_user and status='active' and (access_expires_at is null or access_expires_at > now())) then
    reason := 'membership_inactive';
  else
    select balance,topped_up_on into v_balance,v_topped_up_on from public.user_credits where user_id=v_user for update;
    v_balance := public.autorefill_effective_balance(v_balance,v_topped_up_on);
    if v_balance is null or v_balance < 0 then reason := 'balance_unavailable';
    elsif v_balance >= a.threshold then reason := 'balance_above_threshold';
    elsif s.last_refill_at > now()-interval '15 minutes'
      or exists(select 1 from public.autorefill_credit_deliveries where user_id=v_user and credited_at > now()-interval '15 minutes')
      or exists(select 1 from public.credit_transactions where user_id=v_user and feature='autorefill' and kind='purchase' and created_at > now()-interval '15 minutes') then
      reason := 'cooldown';
    end if;
  end if;
  if reason is not null then
    if a.submitted_at is null then
      update public.autorefill_attempts set state='canceled',closed_at=now(),updated_at=now(),error_code=reason where id=a.id;
    else
      update public.autorefill_attempts set state='reconciliation_required',updated_at=now(),error_code=reason where id=a.id;
    end if;
    return jsonb_build_object('ok',false,'reason',reason);
  end if;
  update public.autorefill_attempts set submitted_at=coalesce(submitted_at,now()),state='submitting',updated_at=now(),next_retry_at=null
    where id=a.id returning * into a;
  return jsonb_build_object('ok',true,'attempt',to_jsonb(a));
end $$;

create or replace function public.autorefill_due_members(
  p_limit integer default 40,p_default_threshold integer default 3,
  p_default_credits integer default 50,p_default_amount_cents integer default 1999
) returns table(user_id uuid) language sql stable security invoker set search_path = '' as $$
  with candidates as (
    select a.user_id,coalesce(s.last_checked_at,a.updated_at) as checked_at
    from public.autorefill_attempts a left join public.user_autorefill s on s.user_id=a.user_id
    where a.closed_at is null and (a.lease_expires_at is null or a.lease_expires_at <= now())
      and (a.next_retry_at is null or a.next_retry_at <= now())
      and not (a.state='reconciliation_required' and a.submitted_at is null and a.stripe_payment_intent_id is null)
    union all
    select s.user_id,s.last_checked_at as checked_at
    from public.user_autorefill s join public.user_credits w on w.user_id=s.user_id
      join public.profiles p on p.id=s.user_id
    where s.enabled is true and s.status='active' and s.setup_session_id is null
      and s.consent_at is not null and s.consent_at <= now()
      and s.consent_source in ('setup_intent','historical_setup_intent','member_toggle','member_plan')
      and length(trim(s.consent_reference)) > 0
      and s.stripe_customer_id is not null and s.stripe_payment_method_id is not null
      and p.status='active' and (p.access_expires_at is null or p.access_expires_at > now())
      and coalesce(s.threshold,p_default_threshold) > 0 and w.balance >= 0
      and public.autorefill_effective_balance(w.balance,w.topped_up_on) < coalesce(s.threshold,p_default_threshold)
      and coalesce(s.refill_credits,p_default_credits) between 1 and 100000
      and coalesce(s.refill_price_cents,p_default_amount_cents) between 50 and 1000000
      and (s.last_refill_at is null or s.last_refill_at <= now()-interval '15 minutes')
      and not exists(select 1 from public.autorefill_attempts a where a.user_id=s.user_id and a.closed_at is null)
      and not exists(select 1 from public.autorefill_credit_deliveries d where d.user_id=s.user_id and d.credited_at > now()-interval '15 minutes')
      and not exists(select 1 from public.credit_transactions c where c.user_id=s.user_id and c.feature='autorefill' and c.kind='purchase' and c.created_at > now()-interval '15 minutes')
      and not exists(select 1 from public.autorefill_attempts a where a.user_id=s.user_id and a.closed_at is not null
        and a.state in ('failed','requires_setup') and a.settings_revision=s.settings_revision and a.created_at > now()-interval '15 minutes')
  ) select c.user_id from candidates c order by c.checked_at asc nulls first,c.user_id limit greatest(1,least(coalesce(p_limit,40),100));
$$;

revoke all on function public.autorefill_claim_attempt(uuid,uuid,boolean,integer,integer,integer) from public,anon,authenticated;
revoke all on function public.autorefill_authorize_attempt(uuid,uuid) from public,anon,authenticated;
revoke all on function public.autorefill_due_members(integer,integer,integer,integer) from public,anon,authenticated;
grant execute on function public.autorefill_claim_attempt(uuid,uuid,boolean,integer,integer,integer) to service_role;
grant execute on function public.autorefill_authorize_attempt(uuid,uuid) to service_role;
grant execute on function public.autorefill_due_members(integer,integer,integer,integer) to service_role;
