-- Real, cumulative viewing browsers. All visitor identity remains server-only.
create table public.stream_audience_sessions (
  session_id uuid primary key,
  total_views bigint not null default 0 check (total_views >= 0),
  created_at timestamptz not null default now(),
  last_viewed_at timestamptz not null default now()
);
create index stream_audience_sessions_created_idx on public.stream_audience_sessions(created_at desc);
create table public.stream_audience_views (
  session_id uuid not null references public.stream_audience_sessions(session_id) on delete cascade,
  viewer_hash text not null check (viewer_hash ~ '^[a-f0-9]{64}$'),
  first_seen_at timestamptz not null default now(),
  primary key (session_id, viewer_hash)
);
alter table public.stream_audience_sessions enable row level security;
alter table public.stream_audience_views enable row level security;
revoke all on public.stream_audience_sessions, public.stream_audience_views from public, anon, authenticated;
grant select, insert, update, delete on public.stream_audience_sessions, public.stream_audience_views to service_role;

create function public.record_stream_view(p_session_id uuid, p_viewer_hash text)
returns bigint language plpgsql security invoker set search_path = '' as $$
declare added integer; result bigint;
begin
  if p_session_id is null or p_viewer_hash is null or p_viewer_hash !~ '^[a-f0-9]{64}$' then
    raise exception 'Invalid stream view';
  end if;
  insert into public.stream_audience_sessions(session_id) values (p_session_id) on conflict do nothing;
  insert into public.stream_audience_views(session_id, viewer_hash) values (p_session_id, p_viewer_hash) on conflict do nothing;
  get diagnostics added = row_count;
  if added = 1 then
    update public.stream_audience_sessions set total_views = total_views + 1, last_viewed_at = now()
      where session_id = p_session_id returning total_views into result;
  else
    select total_views into result from public.stream_audience_sessions where session_id = p_session_id;
  end if;
  return result;
end;
$$;
revoke all on function public.record_stream_view(uuid, text) from public, anon, authenticated;
grant execute on function public.record_stream_view(uuid, text) to service_role;

-- Only deliberately published price snapshots are public. No account, author,
-- broker credentials, private analysis, or viewer identity appears in this table.
create table public.stream_trade_ideas (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null,
  source text not null check (source in ('atlas', 'genx', 'plays')),
  source_id text not null check (length(source_id) between 1 and 100),
  symbol text not null check (symbol ~ '^[A-Z0-9._/-]{2,24}$'),
  side text not null check (side in ('buy', 'sell')),
  entry numeric not null check (entry > 0 and entry < 1e15),
  stop numeric not null check (stop > 0 and stop < 1e15),
  targets jsonb not null check (jsonb_typeof(targets) = 'array' and jsonb_array_length(targets) between 1 and 3),
  order_type text not null check (order_type in ('market', 'limit')),
  entry_mode text not null check (entry_mode in ('market', 'conditional')),
  entry_condition text check (length(entry_condition) <= 500),
  headline text not null check (length(headline) <= 200),
  generated_at timestamptz not null,
  published_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  execution_allowed boolean not null default false,
  unique(session_id, source, source_id),
  check ((side = 'buy' and stop < entry) or (side = 'sell' and stop > entry)),
  check (expires_at > published_at)
);
create index stream_trade_ideas_latest_idx on public.stream_trade_ideas(session_id, published_at desc, id desc);
alter table public.stream_trade_ideas enable row level security;
revoke all on public.stream_trade_ideas from public, anon, authenticated;
grant select on public.stream_trade_ideas to anon, authenticated;
grant select, insert, update, delete on public.stream_trade_ideas to service_role;
create policy "Read deliberately published live ideas" on public.stream_trade_ideas for select to anon, authenticated using (true);
alter publication supabase_realtime add table public.stream_trade_ideas;

-- Durable per-member order reservations. Unknown outcomes retain their unique
-- reservation; timeouts or repeat clicks never authorize another broker order.
create table public.stream_trade_executions (
  id uuid primary key default gen_random_uuid(),
  idea_id uuid not null references public.stream_trade_ideas(id),
  user_id uuid not null references auth.users(id),
  account_key text not null check (length(account_key) between 1 and 160),
  status text not null check (status in ('pending', 'placed', 'refused', 'uncertain')),
  result jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(idea_id, user_id, account_key)
);
create index stream_trade_executions_user_idx on public.stream_trade_executions(user_id);
alter table public.stream_trade_executions enable row level security;
revoke all on public.stream_trade_executions from public, anon, authenticated;
grant select, insert, update on public.stream_trade_executions to service_role;
