# Gold forward validation

Two private paper books run after the public scans in the Gold paper worker. The service-only table is created by scripts/sql/gold-validation-accounts.sql. It has no member accounts, bot credentials, or order rights. Owner summaries live at /portal/gold in the Telegram section. A fresh journal does not imply that its market, quote or news guard passed. A blocked scan can still reconcile exits.

## Frozen paper rules

- Five-day breakout uses the high and low of 460 prior open-market M15 bars, a proxy for five trading days. The close must pass the level by 10% of the mean high-low range of the last 16 prior bars. Signals are allowed from 05:00 through 18:00 UTC. The model targets twice the initial stop distance. The distance must accommodate a $10 floor, twice the recent mean range and the candle extreme with a buffer.
- Trend sweep requires a reversal after sweeping a four-hour extreme, closing back inside with conviction in the direction of the 16-bar versus 80-bar average and price versus slow average. The signal must precede 18:00 UTC. The stop accommodates a $5 floor, 1.5 times the 14-bar mean true range and the buffered candle extreme.
- Both use $10,000 per independent simulation, 0.25% modeled entry risk, a $15 maximum price distance to stop, no minimum-lot inflation, at most two entries per UTC day, one position at a time and a 20:30 UTC session exit. The first scan 60 to 119 seconds after the M15 close is the only entry opportunity. A price received before the one-minute threshold is rejected. No retries on price rejection. M5 bars and reference quotes manage exits. The entry candle is scored conservatively. A missing exit candle can halt a book until the data returns.
- No Telegram, member orders or real balances enter the experiments. Neither a sample threshold nor a performance result can arm them. Forward results include modeled costs. The panel's extra cost deduction holds fills fixed. Historical stress runs instead rerun entry selection, sizing, spread and exits.

## Offline replication

Export the packed rows described by gold/research/archive.sql month by month into a private directory. Keep each block's first UTC date as the filename and use one numeric row per line. Include the prior month for warmup when available. Do not commit the price archive.

```sh
mkdir -p results
node --import tsx gold/research/validate.ts /private/blocks 2024-01-01 2026-01-01 results
```

Dates use an inclusive start and an exclusive end. The other windows used 2020-05-01 through 2024-01-01 exclusive and 2026-01-01 through 2026-11-01 exclusive. The first period starts with no warmup. Each scenario starts with a fresh portfolio. The replay uses cents, one- and two-minute delayed opens and only the remaining portion of each entry bar. A missing minute during exposure is charged as a stop. Stop takes precedence in a bar touching both levels. The optional GOLD_ALLOW_ONE_MISSING=1 sensitivity allows a 14-minute bar during exposure. Historical news vetoes, tick ordering, true bid and ask, outages and broker fills are unavailable. The calendar is enforced prospectively. The original M5 portal replay remains an immediate-fill benchmark with an explicit latency warning.

All 28 research candidates lost at baseline in development. The two displayed models were selected after reviewing later outcomes, so their apparent improvement requires genuinely new data. No historical sample, live-price simulation or dashboard status certifies a profitable system.
