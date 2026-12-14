-- One receipt and one credit grant in the same transaction. Only the billing backend may call this.
create or replace function public.fulfill_credit_pack(p_session text, p_event text, p_user uuid, p_amount integer, p_kind text)
returns text language plpgsql security invoker set search_path = '' as $$
begin
  if p_user is null or coalesce(p_session,'') !~ '^cs_' or coalesce(p_amount,0) <= 0
     or coalesce(p_kind,'') not in ('pack_starter','pack_trader','pack_pro','pack_refill') then
    raise exception 'invalid_pack';
  end if;
  insert into public.stripe_fulfillments(session_id,event_id,user_id,credits,kind,credited_at)
    values (p_session,p_event,p_user::text,p_amount,p_kind,now())
    on conflict (session_id) do nothing;
  if not found then
    if exists(select 1 from public.stripe_fulfillments where session_id=p_session
      and user_id::text=p_user::text and credits=p_amount and kind=p_kind and credited_at is not null) then
      return 'duplicate';
    end if;
    raise exception 'pack_needs_review';
  end if;
  perform public.add_purchased_credits(p_user,p_amount,p_kind);
  return 'credited';
end;
$$;
revoke execute on function public.fulfill_credit_pack(text,text,uuid,integer,text) from public, anon, authenticated;
grant execute on function public.fulfill_credit_pack(text,text,uuid,integer,text) to service_role;