create table public.stream_publish_tickets (
  token_hash text primary key check (token_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz not null
);
alter table public.stream_publish_tickets enable row level security;
revoke all on table public.stream_publish_tickets from public, anon, authenticated;
grant select, insert, delete on table public.stream_publish_tickets to service_role;
