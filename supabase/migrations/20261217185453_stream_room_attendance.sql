-- Private attendance. Never publish either relation to Realtime or return PII in a guest response.
create table public.stream_attendees (
  id uuid primary key default gen_random_uuid(),
  session_id uuid,
  full_name text not null check (length(full_name) between 2 and 100),
  email text not null check (length(email) between 5 and 254 and email = lower(email)),
  ip inet not null,
  joined_at timestamptz not null default now(),
  seen_at timestamptz not null default now(),
  removed text check (removed in ('remove','meeting','permanent','left'))
);
create index stream_attendees_session on public.stream_attendees (session_id, joined_at desc, id);
create index stream_attendees_ip on public.stream_attendees (ip, joined_at desc);
create index stream_attendees_email on public.stream_attendees (email);
create index stream_attendees_seen on public.stream_attendees (seen_at);

-- Copy identifiers so the attendee log can expire independently of an explicit block.
create table public.stream_entry_blocks (
  id uuid primary key default gen_random_uuid(),
  session_id uuid, -- null is permanent
  full_name text not null,
  email text not null,
  ip inet not null,
  blocked_at timestamptz not null default now(),
  unique nulls not distinct (ip, session_id)
);
create index stream_entry_blocks_email on public.stream_entry_blocks (email,session_id);
alter table public.stream_attendees enable row level security;
alter table public.stream_entry_blocks enable row level security;
revoke all on public.stream_attendees,public.stream_entry_blocks from public, anon, authenticated;
grant select,insert,update,delete on public.stream_attendees,public.stream_entry_blocks to service_role;
create policy stream_attendance_service on public.stream_attendees to service_role using (true) with check (true);
create policy stream_block_service on public.stream_entry_blocks to service_role using (true) with check (true);

create function public.stream_admission(p_id uuid, p_session uuid, p_ip inet, p_name text, p_email text)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  a public.stream_attendees;
  denial text;
begin
  if p_id is null then
    -- Same locks as removal, so concurrent re-entry cannot miss a block.
    perform pg_advisory_xact_lock(hashtextextended(host(p_ip), 11));
    perform pg_advisory_xact_lock(hashtextextended(p_email, 12));
    if (select count(*) from public.stream_attendees where ip=p_ip and joined_at > now()-interval '1 minute') >= 90 then
      return jsonb_build_object('denied','limit');
    end if;
    a.ip := p_ip; a.email := p_email;
  else
    select * into a from public.stream_attendees where id=p_id;
    if not found or a.ip <> p_ip or a.seen_at < now()-interval '2 hours' then
      return jsonb_build_object('denied','expired');
    end if;
    if a.removed is not null then return jsonb_build_object('denied',a.removed); end if;
    if a.session_id is not null and a.session_id is distinct from p_session then
      return jsonb_build_object('denied','ended');
    end if;
  end if;

  select case when session_id is null then 'permanent' else 'meeting' end into denial
    from public.stream_entry_blocks where (ip=a.ip or email=a.email)
    and (session_id is null or session_id=p_session) order by session_id nulls first limit 1;
  if found then return jsonb_build_object('denied',denial); end if;

  if p_id is null then
    insert into public.stream_attendees(session_id,full_name,email,ip)
      values (p_session,p_name,p_email,p_ip) returning * into a;
  elsif a.session_id is distinct from p_session or a.seen_at < now()-interval '15 seconds' then
    update public.stream_attendees set seen_at=now(),session_id=p_session
      where id=p_id and removed is null and (session_id is null or session_id=p_session) returning * into a;
    if not found then return jsonb_build_object('denied','remove'); end if;
  end if;
  return jsonb_build_object('id',a.id);
end $$;

create function public.stream_moderate_attendee(p_id uuid, p_session uuid, p_action text)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare a public.stream_attendees;
begin
  if p_action='unblock' then
    delete from public.stream_entry_blocks where id=p_id;
    return found;
  end if;
  if p_action not in ('remove','meeting','permanent') or (p_action='meeting' and p_session is null) then return false; end if;
  select * into a from public.stream_attendees where id=p_id;
  if not found or (a.session_id is distinct from p_session and p_action <> 'permanent') then return false; end if;
  perform pg_advisory_xact_lock(hashtextextended(host(a.ip), 11));
  perform pg_advisory_xact_lock(hashtextextended(a.email, 12));
  if p_action='remove' then
    -- Close all of this person's tabs without banning the rest of their network.
    update public.stream_attendees set removed='remove' where removed is null
      and ip=a.ip and email=a.email and session_id is not distinct from p_session;
    return found;
  end if;
  insert into public.stream_entry_blocks(session_id,full_name,email,ip)
    values (case when p_action='meeting' then p_session end,a.full_name,a.email,a.ip)
    on conflict (ip,session_id) do nothing;
  update public.stream_attendees set removed=p_action where removed is null
    and (ip=a.ip or email=a.email) and (p_action='permanent' or session_id=p_session);
  return true;
end $$;

-- Hold the admission and pause locks until the existing moderated send commits.
create function public.post_admitted_stream_chat(p_attendee uuid, p_session uuid, p_ip inet, p_id uuid, p_body text,
  p_host boolean, p_scope text, p_browser text, p_account uuid)
returns text language plpgsql security invoker set search_path = '' as $$
declare
  a public.stream_attendees;
  display text := 'Matthew Thayer';
  paused_now boolean;
begin
  if not p_host then
    select * into a from public.stream_attendees where id=p_attendee and ip=p_ip
      and session_id is not distinct from p_session and removed is null and seen_at>now()-interval '2 minutes' for share;
    if not found then return 'rejoin'; end if;
    display := left(split_part(a.full_name,' ',1),28) || ' ' || left(split_part(a.full_name,' ',-1),1) || '.';
    if public.stream_chat_restricted(display) or lower(display) in ('matthew t.','matty p.','one m.')
      then display := 'Guest'; end if;
  end if;
  select paused into strict paused_now from public.stream_chat_settings where singleton for share;
  if paused_now then return 'paused'; end if;
  return public.post_moderated_stream_chat(p_id,display,p_body,p_host,p_scope,p_browser,p_account);
end $$;

revoke all on function public.stream_admission(uuid,uuid,inet,text,text),
  public.stream_moderate_attendee(uuid,uuid,text),
  public.post_admitted_stream_chat(uuid,uuid,inet,uuid,text,boolean,text,text,uuid) from public,anon,authenticated;
grant execute on function public.stream_admission(uuid,uuid,inet,text,text),
  public.stream_moderate_attendee(uuid,uuid,text),
  public.post_admitted_stream_chat(uuid,uuid,inet,uuid,text,boolean,text,text,uuid) to service_role;

select cron.schedule('expire-stream-attendance','22 5 * * *',$cleanup$
  delete from public.stream_attendees where seen_at < now()-interval '30 days';
  delete from public.stream_entry_blocks where session_id is not null and blocked_at < now()-interval '1 day';
$cleanup$);
