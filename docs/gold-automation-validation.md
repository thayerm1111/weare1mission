# Gold Automation recorded-data check

Date: December 6, 2026. Strategy version: `om-gold-paper-v1`.

This check validates causal execution and reports the observed modeled outcome.
It does not establish profitability or authorize live trading.

## Source and method

Input was read from One Mission's `genx_candle_archive` for `XAU/USD`, using
recorded one-minute reference prices. Each retained UTC aggregate had all of its
valid, aligned constituent minutes: five for M5, fifteen for M15, sixty for H1,
and 240 for H4. Missing minutes were not filled. These aggregates are not an
independent broker-tick audit and may differ from native provider higher frames.

The replay used 5,000 completed M5 bars from November 19, 2026 at 11:55 UTC
through December 6 at 20:35 UTC, with 2,000 M15, 1,200 H1 and 600 H4 supporting
bars. At each step the engine received only candles that had closed. There were
no analysis errors or rejected M5 bars in this retained sample.

Assumptions: $10,000 simulated starting equity, 0.5% risk per entry, 2% daily
loss allowance, one position, a $15 maximum filled stop distance, full exits at
TP2, $0.30 full spread, $0.10 adverse slippage per side, and $7 round-trip
commission per modeled 100-ounce lot. Historical event filtering was omitted
because no point-in-time historical calendar was supplied.

## Observed modeled results

| Metric | Result |
|---|---:|
| Completed trades | 22 |
| Wins / losses | 2 / 20 |
| Net P&L after modeled costs | −$630.95 |
| Ending simulated equity | $9,369.05 |
| Net R | −16.05R |
| Profit factor | 0.219 |
| Maximum realized-equity drawdown | 8.08% |
| Modeled costs | $111.72 |

| Strategy | Trades | Wins / losses | Net P&L |
|---|---:|---:|---:|
| Liquidity sweep | 19 | 2 / 17 | −$508.65 |
| Trend continuation | 3 | 0 / 3 | −$122.30 |
| London breakout | 0 | — | $0.00 |

The chronological holdout starts December 1 at 15:35 UTC. It contains five
trades and +$48.06 modeled P&L, an inadequate sample for a reliability claim.
Drawdown uses closed-trade equity and excludes intrabar floating drawdown.
Model costs are assumptions rather than observed broker costs. Sampled forward
paper fills also have the separate timing limitations documented in
`gold-automation.md`.

The combined result is negative and does not demonstrate an edge. The release
remains paper-only. No strategy parameters were tuned to improve this sample.

## Runtime verification

Profiling found repeated historical swing filtering in structure classification.
Replacing that traversal with an advancing confirmed-swing cursor reduced this
5,000-bar run from 42.26 seconds to 13.83 seconds on the same host. Every complete
snapshot had an identical aggregate SHA-256 digest, and the full report, trade
list, metrics, Monte Carlo output and diagnostic counts were deeply equal.
Historical timeframe requests now run concurrently, with each request retaining
its twelve-second timeout. These changes reduce server timeout risk without
changing trading rules or modeled outcomes.

## Macro observation repair — December 6, 2026

The prior DXY request used a Twelve Data symbol already recorded as unavailable
on this project's plan. The real-yield adapter also cached a failed read as null
for fifteen minutes and replaced a previously valid value after a failed refresh.
Both failures were hidden behind a generic aggregate unavailable state.

The repaired adapter successfully read these public observations at approximately
22:00 UTC on December 6:

| Observation | Value | Original observation time/date | Selected source |
|---|---:|---|---|
| ICE US Dollar Index | 104.945 | December 4, 2026, 21:59:59 UTC | Yahoo Finance `DX-Y.NYB` |
| Ten-year TIPS real yield | 2.95% | December 3, 2026 | U.S. Treasury daily real-yield curve |

FRED `DFII10` independently returned the same real-yield date and value. These are
published reference observations, not fabricated current-time ticks. The selected
provider, original observation date, latest check time, and any retained-cache
status are now stored independently for each feed.

All 72 Gold tests pass, including 23 new regression cases for source identity,
missing and malformed fields, freshness boundaries, source failures and recovery,
independent cache intervals, prior-month/year rollover, and original-date retention.
A ready breakout fixture produces identical candidates, plans, blockers, and bias
with valid, missing, and rejected macro inputs. Macro remains display context.
