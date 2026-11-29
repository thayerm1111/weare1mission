-- Durable auto-refill only. Does not backfill consent, enable members, or charge cards.
alter table public.user_autorefill
  add column if not exists consent_at timestamptz,
  add column if not exists consent_source text,
  add column if not exists consent_reference text,
  add column if not exists setup_session_id text,
  add column if not exists setup_requested_at timestamptz,
  add column if not exists settings_revision uuid not null default gen_random_uuid(),
  add column if not exists last_checked_at timestamptz;

create table if not exists public.autorefill_attempts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  state text not null check (state in ('created','submitting','unknown','retryable','processing','requires_action',
    'requires_setup','reconciliation_required','succeeded','credited','failed','canceled')),
  idempotency_key text not null unique,
  stripe_payment_intent_id text unique,
  credits integer not null check (credits > 0 and credits <= 100000),
  amount_cents integer not null check (amount_cents >= 50 and amount_cents <= 1000000),
  currency text not null default 'usd' check (currency = 'usd'),
  threshold integer not null check (threshold > 0),
  customer_id text not null,
  payment_method_id text not null,
  consent_at timestamptz not null,
  consent_source text not null,
  consent_reference text not null,
  settings_revision uuid not null,
  recovery_authorized boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  submitted_at timestamptz,
  credited_at timestamptz,
  closed_at timestamptz,
  lease_owner uuid,
  lease_expires_at timestamptz,
  next_retry_at timestamptz,
  error_code text,
  error_detail text
);
create unique index if not exists autorefill_one_open_attempt on public.autorefill_attempts(user_id) where closed_at is null;
create index if not exists autorefill_attempt_reconciliation on public.autorefill_attempts(updated_at) where closed_at is null;
create index if not exists autorefill_attempt_member_history on public.autorefill_attempts(user_id, created_at desc);
alter table public.autorefill_attempts enable row level security;
revoke all on public.autorefill_attempts from public, anon, authenticated;
grant select, insert, update on public.autorefill_attempts to service_role;

create table if not exists public.autorefill_credit_deliveries (
  payment_intent_id text primary key,
  attempt_id uuid not null unique references public.autorefill_attempts(id),
  user_id uuid not null,
  credits integer not null check (credits > 0),
  amount_cents integer not null check (amount_cents > 0),
  credited_at timestamptz not null default now()
);
alter table public.autorefill_credit_deliveries enable row level security;
revoke all on public.autorefill_credit_deliveries from public, anon, authenticated;
grant select, insert on public.autorefill_credit_deliveries to service_role;

-- Service-only invoker functions retain the existing RLS boundary. Each uses the same per-member
-- transaction lock and a persisted lease; an expired lease resumes the original operation/key.
create or replace function public.autorefill_claim_attempt(
  p_user uuid, p_owner uuid, p_recover_paused boolean default false,
  p_default_threshold integer default 3, p_default_credits integer default 50,
  p_default_amount_cents integer default 1999
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare s public.user_autorefill%rowtype; a public.autorefill_attempts%rowtype;
  v_balance integer; v_threshold integer; v_credits integer; v_amount integer; v_id uuid;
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
  select balance into v_balance from public.user_credits where user_id=p_user for update;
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
declare s public.user_autorefill%rowtype; a public.autorefill_attempts%rowtype; v_user uuid; v_balance integer; reason text;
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
    select balance into v_balance from public.user_credits where user_id=v_user for update;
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

create or replace function public.autorefill_record_attempt(
  p_attempt uuid,p_owner uuid,p_payment_intent text,p_state text,p_error_code text default null,
  p_error_detail text default null,p_close boolean default false,p_retry_seconds integer default 0
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare a public.autorefill_attempts%rowtype; v_user uuid;
begin
  if p_state not in ('submitting','unknown','retryable','processing','requires_action','requires_setup','reconciliation_required','succeeded','failed','canceled') then
    raise exception 'Invalid attempt state';
  end if;
  select user_id into v_user from public.autorefill_attempts where id=p_attempt;
  if v_user is null then raise exception 'Attempt missing'; end if;
  perform pg_advisory_xact_lock(hashtextextended('autorefill:' || v_user::text,0));
  perform 1 from public.user_autorefill where user_id=v_user for update;
  select * into a from public.autorefill_attempts where id=p_attempt for update;
  if a.closed_at is not null then return jsonb_build_object('ok',true,'attempt',to_jsonb(a)); end if;
  if p_owner is not null and (a.lease_owner is distinct from p_owner or a.lease_expires_at is null or a.lease_expires_at <= now()) then raise exception 'Attempt lease lost'; end if;
  if p_payment_intent is not null and a.stripe_payment_intent_id is not null and a.stripe_payment_intent_id <> p_payment_intent then
    raise exception 'Payment does not match attempt';
  end if;
  if p_close and p_state not in ('failed','canceled','requires_setup') then raise exception 'Cannot close unresolved payment'; end if;
  if p_close and p_state='requires_setup' and coalesce(p_payment_intent,a.stripe_payment_intent_id) is not null then raise exception 'Cancel existing payment first'; end if;
  update public.autorefill_attempts set state=p_state,stripe_payment_intent_id=coalesce(p_payment_intent,stripe_payment_intent_id),
    error_code=left(p_error_code,100),error_detail=left(p_error_detail,200),updated_at=now(),
    closed_at=case when p_close then now() else closed_at end,
    next_retry_at=case when p_retry_seconds > 0 then now()+make_interval(secs=>least(p_retry_seconds,3600)) else null end
    where id=a.id returning * into a;
  if p_state in ('requires_action','requires_setup','failed') then
    update public.user_autorefill set status='paused',last_error=coalesce(left(p_error_detail,200),left(p_error_code,100),p_state),updated_at=now()
      where user_id=a.user_id and enabled is true and settings_revision=a.settings_revision
      and stripe_customer_id=a.customer_id and stripe_payment_method_id=a.payment_method_id;
  end if;
  return jsonb_build_object('ok',true,'attempt',to_jsonb(a));
end $$;

-- Called only after the server retrieves and validates a succeeded Stripe PaymentIntent.
-- The payment claim, wallet addition, ledger row and completed attempt commit or roll back together.
create or replace function public.autorefill_credit_attempt(
  p_attempt uuid,p_payment_intent text,p_amount_received integer,p_currency text,p_customer text,p_payment_method text
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare a public.autorefill_attempts%rowtype; d public.autorefill_credit_deliveries%rowtype; v_user uuid; v_balance integer;
begin
  select user_id into v_user from public.autorefill_attempts where id=p_attempt;
  if v_user is null then raise exception 'Attempt missing'; end if;
  perform pg_advisory_xact_lock(hashtextextended('autorefill:' || v_user::text,0));
  perform 1 from public.user_autorefill where user_id=v_user for update;
  select * into a from public.autorefill_attempts where id=p_attempt for update;
  if p_payment_intent is null or p_payment_intent not like 'pi_%' or p_amount_received is distinct from a.amount_cents
    or p_currency is distinct from a.currency or p_customer is distinct from a.customer_id or p_payment_method is distinct from a.payment_method_id
    or (a.stripe_payment_intent_id is not null and a.stripe_payment_intent_id <> p_payment_intent) then raise exception 'Payment proof mismatch'; end if;
  select * into d from public.autorefill_credit_deliveries where payment_intent_id=p_payment_intent;
  if found then
    if d.attempt_id <> a.id or d.user_id <> a.user_id or d.credits <> a.credits then raise exception 'Payment already belongs to another delivery'; end if;
    select balance into v_balance from public.user_credits where user_id=a.user_id;
    return jsonb_build_object('ok',true,'already',true,'balance',coalesce(v_balance,0));
  end if;
  insert into public.autorefill_credit_deliveries(payment_intent_id,attempt_id,user_id,credits,amount_cents)
    values(p_payment_intent,a.id,a.user_id,a.credits,a.amount_cents);
  perform public.add_purchased_credits(a.user_id,a.credits,'autorefill');
  update public.autorefill_attempts set stripe_payment_intent_id=p_payment_intent,state='credited',credited_at=now(),closed_at=now(),updated_at=now(),
    lease_owner=null,lease_expires_at=null,next_retry_at=null,error_code=null,error_detail=null where id=a.id;
  update public.user_autorefill set last_refill_at=now(),updated_at=now(),
    status=case when enabled is true and settings_revision=a.settings_revision then 'active' else status end,
    last_error=case when settings_revision=a.settings_revision then null else last_error end where user_id=a.user_id;
  select balance into v_balance from public.user_credits where user_id=a.user_id;
  return jsonb_build_object('ok',true,'already',false,'balance',coalesce(v_balance,0));
end $$;

create or replace function public.autorefill_release_attempt(p_attempt uuid,p_owner uuid)
returns void language sql security invoker set search_path = '' as $$
  update public.autorefill_attempts set lease_owner=null,lease_expires_at=null
    where id=p_attempt and lease_owner=p_owner;
$$;

-- Select actual due members, not a fixed prefix of all enabled settings. Reconciliation remains
-- eligible after opt-out and uses the same rotating last-check ordering; backoff/leases prevent
-- a slow or unresolved payment from monopolizing every scheduled batch.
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
      and w.balance < coalesce(s.threshold,p_default_threshold)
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
revoke all on function public.autorefill_record_attempt(uuid,uuid,text,text,text,text,boolean,integer) from public,anon,authenticated;
revoke all on function public.autorefill_credit_attempt(uuid,text,integer,text,text,text) from public,anon,authenticated;
revoke all on function public.autorefill_release_attempt(uuid,uuid) from public,anon,authenticated;
revoke all on function public.autorefill_due_members(integer,integer,integer,integer) from public,anon,authenticated;
grant execute on function public.autorefill_claim_attempt(uuid,uuid,boolean,integer,integer,integer) to service_role;
grant execute on function public.autorefill_authorize_attempt(uuid,uuid) to service_role;
grant execute on function public.autorefill_record_attempt(uuid,uuid,text,text,text,text,boolean,integer) to service_role;
grant execute on function public.autorefill_credit_attempt(uuid,text,integer,text,text,text) to service_role;
grant execute on function public.autorefill_release_attempt(uuid,uuid) to service_role;
grant execute on function public.autorefill_due_members(integer,integer,integer,integer) to service_role;
