# Gold Algo

Open /portal/gold/algo as the owner in production. The Gold paper journal and its view-only link remain independent. No previous connection, saved preference, credit balance or paper account can authorize this strategy.

## Operation

1. Select a dedicated USD TradeLocker account. An additional login can be added from this page. New accounts imported here start with FLOW trading disabled. Refreshing a login preserves existing account settings. Check those before reconnecting because other services may resume.
2. Connect for monitoring. Confirm the account suffix and environment, the balance, equity and both timestamps. Choose a demo first to check the full broker lifecycle.
3. Review risk, then authorize the exact account in the confirmation dialog. The server refuses conflicts, active orders, existing positions, an unavailable worker, unsupported contracts and unavailable margin. The first entry can only occur after the current five-minute slot.
4. Pause prevents new entries. Management continues until the tracked position is flat. Emergency exit targets every position and working entry on that dedicated account, including manual trades. The broker may queue or reject requests. Independently check TradeLocker. Do not disconnect the source login during an exit.
5. An uncertain submission blocks further entries. Check TradeLocker orders, positions and history before acknowledging a reset. Reset requires a fresh flat snapshot, clears risk baselines and returns to monitoring. Disconnect/reconnect alone retains the lock. A login refresh is separate from resetting a lock.

## Decision and risk

The strategy uses completed five-minute bars, two hourly closes, a four-hour directional check, a prior liquidity sweep, a two-hour range break and its first retest. After a five-minute wait it checks actual bid/ask, an independent reference, spread, drift and the USD calendar. Scheduled high or unknown-impact USD events exclude the surrounding 30 minutes on each side. An unverified calendar blocks entries. Existing positions are still managed during news.

Entries run weekdays from 06:00 to 16:55 UTC, at most four requests per UTC day, one position at a time. The target starts two stop distances away. The order includes an absolute stop and target. At one unit of initial risk in profit, management attempts to bring the stop to entry and verifies it before attempting to close half, rounded down, if both lots are valid. Costs can still make the result negative. The time exit is three hours.

Defaults are 0.25% per trade, 0.75% daily and 3% from peak observed equity. The first authorized snapshot sets the original baseline. Later days use the first observed equity in the new UTC day. Open P&L counts. A 1% intraday gain activates a 0.5% profit floor relative to daily opening equity. Daily and profit locks block the rest of the UTC day. Peak and emergency locks require explicit reset. The worker uses sampled readings and does not adjust for deposits or withdrawals. Avoid funding changes while active.

Position sizing includes the executable spread through the bid and ask, plus an estimated $0.27 per ounce for slippage and fees. Gross exposure is capped at the lower of five times equity and four times free margin. Only a validated 100-ounce contract is supported. Broker limits and market gaps can cause losses beyond the budget. The earlier offline strategy used different entry and exit rules and does not establish expected performance here.

## Verification and recovery

Run the offline suite with Node 22 or newer.

```sh
node --test tests/ore-*
```

The database migration is scripts/sql/ore.sql. Both tables require the service role. The production cron checks once per minute and polls about every 5.5 seconds plus request time during its active window. Scheduling and network delays can interrupt this. A lease and versioned writes protect entry reservations. Requests with uncertain outcomes are reconciled without automatic resubmission. An emergency exit requires two flat readings. If a reading is stale or a stop is unconfirmed, check and manage exposure directly with the broker immediately. The background runner cannot guarantee an exit during an outage.
