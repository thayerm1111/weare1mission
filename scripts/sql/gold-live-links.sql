-- Display preferences only. Never stores broker credentials or trading authorization.
-- FLOW accounts may be listed under multiple logins, so ownership and availability
-- are checked again against both live accounts and live connections on each read.
create table if not exists public.gold_live_links (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  account_id text not null check (char_length(account_id) between 1 and 128),
  linked_at timestamptz not null default now()
);
alter table public.gold_live_links enable row level security;
revoke all on table public.gold_live_links from public, anon, authenticated;
grant select, insert, update, delete on table public.gold_live_links to service_role;
