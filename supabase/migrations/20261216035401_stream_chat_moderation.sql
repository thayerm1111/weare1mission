-- No chat identities, IP addresses, or blocked messages in the public feed.
create table public.stream_chat_blocks (
  subject text primary key,
  block_id uuid not null,
  blocked_at timestamptz not null default now(),
  constraint stream_chat_subject check (subject ~ '^(browser:[0-9a-f]{64}|account:[0-9a-f-]{36})$')
);
alter table public.stream_chat_blocks enable row level security;
revoke all on public.stream_chat_blocks from public, anon, authenticated, service_role;
grant select, insert, delete on public.stream_chat_blocks to service_role;

-- Match the whole term, including common spacing, punctuation and Unicode variants.
-- Evaluate names separately from messages so two unrelated fields cannot form a match.
create function public.stream_chat_restricted(p_text text)
returns boolean language sql immutable strict security invoker set search_path = '' as $$
  with folded as (
    select regexp_replace(
      lower(normalize(p_text, NFKD)),
      U&'[\00ad\0300-\036f\200b-\200f\202a-\202e\2060-\206f\fe00-\fe0f\feff]', '', 'g'
    ) as value
  )
  select value ~ ('(^|[^[:alnum:]])('
    || 'f[^[:alnum:]]*t[^[:alnum:]]*c|federal[^[:alnum:]]+trade[^[:alnum:]]+commission'
    || '|s[^[:alnum:]]*c[^[:alnum:]]*a[^[:alnum:]]*m(s|med|ming|mers?|my)?'
    || '|(un[^[:alnum:]]*|not[^[:alnum:]]+)regulated[^[:alnum:]]*broker(s|ages?)?'
    || '|broker(s|ages?)?[^[:alnum:]]+((is|are)[^[:alnum:]]+)?(un[^[:alnum:]]*|not[^[:alnum:]]+)regulated'
    || ')([^[:alnum:]]|$)')
  from folded;
$$;
revoke all on function public.stream_chat_restricted(text) from public, anon, authenticated;
grant execute on function public.stream_chat_restricted(text) to service_role;

-- Keep even an older server or a direct insert from publishing filtered content.
alter table public.stream_chat_messages add constraint stream_chat_moderation
  check (not public.stream_chat_restricted(display_name) and not public.stream_chat_restricted(body))
  not valid;

-- Serialize sends for a given browser/account, independent of shared network rate limits.
create function public.post_moderated_stream_chat(
  p_id uuid, p_name text, p_body text, p_host boolean, p_scope text,
  p_browser text, p_account uuid
) returns text language plpgsql security invoker set search_path = '' as $$
declare
  browser_key text := 'browser:' || p_browser;
  account_key text := 'account:' || p_account::text;
  event_id uuid := gen_random_uuid();
  is_paused boolean;
  sent_at timestamptz := clock_timestamp();
begin
  if p_browser is null or p_browser !~ '^[0-9a-f]{64}$' then return 'invalid'; end if;
  if account_key is not null then
    perform pg_advisory_xact_lock(hashtextextended(account_key, 0));
  end if;
  perform pg_advisory_xact_lock(hashtextextended(browser_key, 0));
  if exists (select 1 from public.stream_chat_blocks where subject in (browser_key, account_key)) then
    return 'blocked';
  end if;
  if public.stream_chat_restricted(p_name) or public.stream_chat_restricted(p_body) then
    insert into public.stream_chat_blocks(subject, block_id)
      select key, event_id from unnest(array[browser_key, account_key]) as keys(key)
      where key is not null on conflict do nothing;
    return 'blocked';
  end if;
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
revoke all on function public.post_moderated_stream_chat(uuid,text,text,boolean,text,text,uuid) from public, anon, authenticated;
grant execute on function public.post_moderated_stream_chat(uuid,text,text,boolean,text,text,uuid) to service_role;
