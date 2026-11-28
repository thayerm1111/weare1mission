create table public.stream_chat_messages (
  id uuid primary key,
  created_at timestamptz not null default clock_timestamp(),
  display_name text not null check (char_length(display_name) between 1 and 32),
  body text not null check (char_length(body) between 1 and 400),
  is_host boolean not null default false
);
create index stream_chat_messages_recent on public.stream_chat_messages(created_at desc, id desc);
create table public.stream_chat_settings (
  singleton boolean primary key default true check (singleton),
  paused boolean not null default false
);
insert into public.stream_chat_settings(singleton) values (true);
create table public.stream_chat_limits (
  scope text primary key,
  starts_at timestamptz not null,
  sent integer not null
);
alter table public.stream_chat_messages enable row level security;
alter table public.stream_chat_settings enable row level security;
alter table public.stream_chat_limits enable row level security;
revoke all on public.stream_chat_messages, public.stream_chat_settings, public.stream_chat_limits from public, anon, authenticated;
grant select on public.stream_chat_messages, public.stream_chat_settings to anon, authenticated;
create policy stream_chat_public_read on public.stream_chat_messages for select to anon, authenticated using (true);
create policy stream_chat_public_status on public.stream_chat_settings for select to anon, authenticated using (true);
grant select, insert, delete on public.stream_chat_messages to service_role;
grant select, update on public.stream_chat_settings to service_role;
grant select, insert, update, delete on public.stream_chat_limits to service_role;
alter publication supabase_realtime add table public.stream_chat_messages, public.stream_chat_settings;

create function public.post_stream_chat(p_id uuid, p_name text, p_body text, p_host boolean, p_scope text)
returns text language plpgsql security invoker set search_path = '' as $$
declare
  is_paused boolean;
  sent_at timestamptz := clock_timestamp();
begin
  if exists(select 1 from public.stream_chat_messages where id = p_id) then return 'sent'; end if;
  select paused into strict is_paused from public.stream_chat_settings where singleton for share;
  if not p_host then
    if is_paused then return 'paused'; end if;
    insert into public.stream_chat_limits as limits values (p_scope, sent_at, 1)
    on conflict(scope) do update set
      starts_at = case when limits.starts_at <= sent_at - interval '10 seconds' then sent_at else limits.starts_at end,
      sent = case when limits.starts_at <= sent_at - interval '10 seconds' then 1 else limits.sent + 1 end
    where limits.starts_at <= sent_at - interval '10 seconds' or limits.sent < 8;
    if not found then return 'slow_down'; end if;
  end if;
  insert into public.stream_chat_messages(id, display_name, body, is_host)
    values (p_id, p_name, p_body, p_host) on conflict(id) do nothing;
  if random() < 0.015 then
    delete from public.stream_chat_limits where starts_at < sent_at - interval '1 day';
  end if;
  return 'sent';
end;
$$;
revoke all on function public.post_stream_chat(uuid,text,text,boolean,text) from public, anon, authenticated;
grant execute on function public.post_stream_chat(uuid,text,text,boolean,text) to service_role;
