create table public.stream_zoom_source (
  singleton boolean primary key default true check (singleton),
  key_hash text not null check (key_hash ~ '^[0-9a-f]{64}$')
);
alter table public.stream_zoom_source enable row level security;
revoke all on table public.stream_zoom_source from public, anon, authenticated;
grant select, insert, update, delete on table public.stream_zoom_source to service_role;
