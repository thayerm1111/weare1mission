-- Every supported tool and the host composer use the same public stream cards.
-- Publishing remains server-authorized; existing RLS and table grants are retained.
alter table public.stream_trade_ideas
  drop constraint stream_trade_ideas_source_check;

alter table public.stream_trade_ideas
  add constraint stream_trade_ideas_source_check
  check (source in (
    'atlas', 'genx', 'plays', 'genfx', 'strata', 'pulse', 'scanner',
    'ghost', 'xghost', 'market-command', 'nitrous', 'gold', 'flow', 'manual'
  ));

-- Unverified tool snapshots and personal calls are copyable reference cards.
-- Only sources with an existing server-verified order path may enable a ticket.
alter table public.stream_trade_ideas
  add constraint stream_trade_ideas_execution_source_check
  check (not execution_allowed or source in ('atlas', 'genx', 'plays', 'genfx'));
