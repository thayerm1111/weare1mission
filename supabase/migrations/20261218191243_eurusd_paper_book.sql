-- One paper ledger only. No link or foreign key to an execution account.
create table public.eurusd_paper_book (
  symbol text primary key check (symbol = 'EURUSD'),
  revision bigint not null default 0,
  snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object'),
  checked_at timestamptz not null default now()
);
alter table public.eurusd_paper_book enable row level security;
revoke all on public.eurusd_paper_book from public, anon, authenticated, service_role;
grant select, update on public.eurusd_paper_book to service_role;
insert into public.eurusd_paper_book (symbol,snapshot) values ('EURUSD','{}'::jsonb);
