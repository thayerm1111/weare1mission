# One Mission Gold Automation

Member page: `/portal/gold`. Engine version: `om-gold-paper-v1`.

This release is an independent **paper trading and research system** for XAUUSD. It
does not submit broker orders, connect a trading account, activate an existing
automation, or modify Nitrous, Flow, GenX, or Atlas positions. A member explicitly
starts their own paper account. New accounts begin paused with modeled equity.

## Reference and scope

The design was inspired by the twelve-slide Instagram post
<https://www.instagram.com/p/Df_30grkygy/>. That post describes an illustrative
trading-system architecture and example strategy ideas. It is not executable source
code, a complete trading specification, a verified performance record, or evidence
that these rules have an edge.

The rules below are the actual deterministic implementation. Time windows, pivot
confirmation, volatility buffers, expiry, target construction, cost assumptions,
and execution modeling are explicit choices made for this release. No language
model controls trading decisions. No win rate, expected return, or confidence score
is invented from the reference post.

## Market observations and structure

The scanner requests Twelve Data `XAU/USD` candles with `timezone=UTC`:

| Frame | Retained analysis window | Minimum completed bars |
|---|---:|---:|
| M5 | 900 | 40 |
| M15 | 600 | 32 |
| H1 | 320 | 32 |
| H4 | 160 | 24 |

Timestamps identify candle opens in UTC milliseconds. Native UTC H4 alignment was
checked against the existing shared feed cache; the observed bars open at
00:00/04:00/08:00/12:00/16:00/20:00 UTC. The engine and replay reject timestamps
that are not aligned to their timeframe.

Only completed candles can enter analysis. The data adapter fixes its cutoff before
the request and subtracts the configured shared-cache age plus five seconds; with
the default cache setting, this is a 35-second completion allowance. A forming bar
captured earlier cannot become a confirmed candle merely because the request takes
time. Future bars are excluded. Duplicate completed timestamps, impossible OHLC,
missing required history, and missing expected open-market bars block new entries.
Scheduled New York maintenance and weekend gaps are permitted; an H4 bar with some
open trading hours is still expected.

Freshness limits are measured from the latest observed candle's close: seven
minutes for M5, seventeen minutes for M15, sixty-two minutes for H1, and four hours
two minutes for H4. These are availability guards, not proof that a reference price
can be executed at a broker.

Structure is calculated separately on all four frames:

- A swing high/low needs two completed candles on each side, with a strict extreme
  inside that five-candle window. The swing becomes known only at the second
  right-side candle's close.
- Two higher highs and higher lows establish bullish structure; two lower highs
  and lower lows establish bearish structure. Mixed sequences are a range; too
  little confirmed structure is unknown.
- BOS is a completed close crossing a previously confirmed swing. A break against
  the established directional swing sequence is labeled CHoCH. The pivot must
  already be known before the break candle opens.
- A fair value gap uses the wick-to-wick gap across three completed candles, with
  minimum size `max(0.01, 0.1 × ATR14)` in gold-price dollars.
- An order block is the last opposite candle within six bars before a displacement
  candle closes through confirmed structure. The displacement body must be at
  least half the contemporaneous ATR14. The block is known only after that break
  closes. A full wick penetration invalidates a gap or block.
- Equal highs/lows compare successive confirmed pivots using a tolerance of
  `max(0.02, 0.12 × ATR14)`. A later completed native-frame or M5 penetration removes
  an already-taken equal-level liquidity target.

ATR14 is the mean of fourteen true ranges, including gaps from the preceding
completed close. These definitions are mechanical approximations of the displayed
market-structure concepts, not claims about institutional orders.

## Session and liquidity definitions

All session calculations use explicit IANA timezones and follow daylight saving:

- **Asia range:** every M5 candle from 00:00 through 06:55 UTC, completed at 07:00
  UTC. All 84 candles are required before its high or low is usable.
- **London entry window:** 08:00 inclusive to 10:00 exclusive in `Europe/London`.
  This is 08:00–10:00 UTC in winter and 07:00–09:00 UTC in summer.
- **Indicative gold hours:** Sunday 18:00 to Friday 17:00 in
  `America/New_York`, with a daily 17:00–18:00 pause. Broker schedules and holiday
  hours can differ; this paper engine does not interrogate a broker's session.
- **Previous-day high/low:** the most recent prior UTC trading day with complete
  expected M5 coverage, excluding the scheduled closure hours. A missing recent
  trading day is not silently replaced with an older convenient day. Sunday can
  be a shortened prior trading day under this UTC definition.

The H1 dealing range uses the maximum of its last two confirmed highs and the
minimum of its last two confirmed lows. Their midpoint is equilibrium. Discount
and premium refer to the appropriate half of this measured range.

## The three strategies

Every strategy requires valid, sufficiently fresh data on all four frames, an open
indicative market session, and a verified clear news window. A candidate explains
each rule as passed or waiting. A blocked or incomplete candidate has no executable
paper plan.

### 1. London breakout

The completed Asia range must have been known before the signal candle opened.
The latest completed M5 close must cross its boundary during the London window:

- Buy when the preceding M5 close is at or below the Asia high and the signal close
  exceeds the high by more than half the stop buffer.
- Sell when the preceding M5 close is at or above the Asia low and the signal close
  falls below the low by more than half the stop buffer.

The reference entry is the signal close. The stop is beyond the **opposite Asia
range boundary**, plus the volatility buffer. A wide Asia range can therefore fail
the maximum stop-distance rule. This implementation does not tighten that stop to
the breakout candle simply to manufacture an entry.

### 2. Liquidity sweep reversal

Eligible reference levels are a completed previous UTC trading-day high/low or a
completed Asia high/low, known before the signal candle opens.

- Buy when the preceding close is at or above a known low, the signal wick trades
  below it by more than half the stop buffer, and the completed signal closes back
  above it.
- Sell uses the symmetric high sweep and close back below.
- A candle sweeping and reclaiming both high-side and low-side levels is
  ambiguous and produces no entry.

The stop sits beyond the sweep wick plus buffer. The nearest verified opposing
liquidity level must exist and leave at least 2R from the reference entry. A closer
barrier is not ignored in favor of a more attractive distant target.

### 3. Trend continuation

H4 and H1 must agree on bullish or bearish confirmed swing structure. The engine
then requires an H1 order block or FVG in discount for a buy, or premium for a sell.
The zone midpoint determines its half of the H1 dealing range.

A completed M5 candle must touch the still-valid zone after its creation, within
the twelve completed M5 candles preceding the signal. A subsequent M5 candle must
close through a previously confirmed M5 swing in the trend direction, by more than
half the stop buffer. The prior close must still be on the other side of that
swing. A zone touch without the later break is insufficient.

The stop protects the pullback extreme and any applicable recent confirmed M5
protective swing, plus buffer. Completed M5 penetration invalidates an H1 zone
immediately; the strategy does not wait for the H1 feed to close before noticing
that the zone failed.

### Shared plan geometry

The stop buffer is `max(0.15, 0.2 × M5 ATR14)`. Structural stop distance must be
between $1 and $15 in gold price, honoring the existing One Mission gold stop
ceiling. Stops round outward to a $0.01 reference tick.
These are model parameters, not broker contract specifications or dollar-account
risk amounts.

TP1 is 1R, TP2 is 2R, and TP3 is the nearest opposing liquidity capped at 3R. TP2
and TP3 may coincide. If breakout/continuation has no nearer verified opposing
liquidity, its proposed TP3 is 3R; the sweep strategy requires a real observed
liquidity target. Reported plan reward/risk refers to the gross TP2 ratio.

A plan expires five minutes after its signal candle closes. Its identifier is
stable across refreshes of the same completed signal. Refreshing cannot extend
expiry. The engine outputs strategies in London, sweep, continuation order; the
paper executor tries the first qualifying candidate under its account constraints.

## News and macro context

The live calendar comes from the Forex Factory weekly calendar distributed at
<https://nfs.faireconomy.media/ff_calendar_thisweek.json>. Event timezone offsets are
parsed explicitly. Coverage is derived from the returned event week, not download
time. The calendar is refreshed every five minutes and its verification expires
after thirty minutes. Failed refreshes retain the previous original verification
time.

High-impact and unclassified USD events block new entries for fifteen minutes
before and after their scheduled time, including the boundary. Coverage must span
the complete buffer. An absent, malformed, stale, empty-unverified, or out-of-week
calendar is not interpreted as clear. The buffer is scheduled-event screening; it
does not predict unscheduled news or guarantee quiet market conditions.

Macro observations are displayed as context only:

- DXY: Yahoo Finance's published `DX-Y.NYB` ICE US Dollar Index quote, verified
  against the response's exact symbol and index metadata. The panel labels it a
  delayed reference quote and preserves `regularMarketTime`; it is not claimed to
  be a completed hourly candle. Source: <https://finance.yahoo.com/quote/DX-Y.NYB/>.
- Ten-year real yield: the U.S. Treasury's daily 10-year TIPS real constant-maturity
  yield, with Federal Reserve/FRED `DFII10` as an independent source. The latest
  valid observation date wins, with Treasury preferred on equal dates. A previous
  month Treasury lookup covers month/year boundaries when neither principal feed
  has data. It is a daily publication, not a live yield tick. Sources:
  <https://home.treasury.gov/resource-center/data-chart-center/interest-rates/TextView?type=daily_treasury_real_yield_curve>
  and <https://fred.stlouisfed.org/series/DFII10>.

The two feeds refresh independently: DXY every five minutes and real yield every
fifteen minutes after success, with ten-second request deadlines. Failures retry
after one minute and retain the last valid in-process observation with its original
date and a cached status. An older response cannot overwrite a newer observation.
DXY expires after four days and daily real yields after ten days, including while
cached. Engine validation independently enforces those age limits. Both Simple
and Advanced views show per-source provenance, observation dates, and separately
labeled source-check times; an unavailable source cannot hide the other one.

Missing values remain unavailable. Neither series is invented, inferred from gold
price, or used as an entry trigger in this version. No macro-news sentiment model
or external AI trading decision is implemented.

## Forward paper automation

Each approved active member has a separate persisted journal. Initial defaults:

| Setting | Default / supported values |
|---|---|
| Starting modeled equity | $10,000 |
| Risk per trade | 0.5%; selectable 0.25%, 0.5%, 1% |
| UTC-day loss allowance | 2% of that day's starting modeled equity |
| Modeled full spread | $0.30 in gold price |
| Modeled slippage | $0.10 per side |
| Modeled round-trip commission | $7 per lot |
| Modeled contract size | 100 oz per lot |
| Quantity step / maximum | 0.01 lot / 100 lots |
| Exit | Entire position at TP2 or stop |

TP1 and TP3 are displayed reference levels; this release does not take partials,
trail a stop, or move it to breakeven. Spread, slippage, and commission are research
assumptions rather than verified account-specific fees. The model does not
simulate margin, leverage limits, swaps/financing, broker refusals, queue position,
or broker-native protection.

Sizing uses current equity, modeled stop loss including costs, and remaining daily
allowance. Minimum-lot overflow skips the trade. Realized losses consume the daily
allowance and winners do not replenish it. Gaps can exceed modeled risk or the
allowance. Only one paper position can be open at once, and consumed plan IDs
prevent duplicate fills. Starting/resuming only permits newly confirmed plans
after activation; it does not retroactively fill an old signal.

The forward quote is the existing shared `market_live_ticks` XAU/USD reference
stream. Delivery age must be at most fifteen seconds. Provider timestamps are
minute-bucketed, so they have a separate bounded age check; the displayed quote
observation time is receipt time, with provider time retained separately. This is
not a broker bid/ask feed. Provider age and receipt-versus-provider lag are capped
at 75 seconds, with no more than two seconds of future clock tolerance. Entry
drift from the signal close may not exceed the
smaller of $1 or 15% of the initial stop distance. Modeled net reward/risk at TP2
must still be at least 1.5 after the configured costs.
The modeled filled entry-to-stop distance, including the entry spread/slippage
effect, must also remain at or below $15. A failed ceiling check skips the entry;
it does not resize or move the structural stop to make the setup fit.

The background scanner runs approximately every thirty seconds. Complete M5 bars
and available quote observations reconcile positions. If a full post-entry candle
touches both stop and TP2, the model scores the stop; adverse opening gaps can worsen
the exit and favorable gaps do not improve target fills.

An entry made partway through an M5 candle has ambiguous pre-entry versus
post-entry OHLC extremes. A stop touched within that overlapping candle is modeled
conservatively as a stop and marked as timing-ambiguous; this can overcount losses
when the touch preceded entry. The overlapping candle cannot itself earn a target
win. A post-entry target quote remains pending until the completed entry candle is
checked for an ambiguous stop; missing entry-candle coverage cannot be credited as
a win. Sampled quotes still cannot reconstruct
every tick or establish the true ordering of all market events. Forward paper
results are modeled observations, not verified executable fills.

Pausing blocks new paper entries while existing paper positions remain monitored.
Expired member access pauses new entries. Journals are not reset on reconnect,
refresh, or invalid persisted state. Revision-based compare-and-set writes prevent
simultaneous scanner and pause requests from overwriting one another. Retention
limits stop new entries at 2,000 journal trades or 4,000 consumed plan IDs rather
than silently discarding audit history.

## Historical research and its limits

Research uses fixed rules on available reference history, up to 5,000 M5 candles.
Each decision is calculated at a completed M5 close using only then-completed
M5/M15/H1/H4 candles and the same capped analysis windows as forward scanning. A
valid plan fills at the next contiguous M5 open, with modeled costs and the same
position-sizing and daily-loss rules. Entries are skipped across missing M5 bars.
An open trade at the sample endpoint is marked `end_of_data` at the final reference
close with modeled exit costs.

The report includes closed-trade metrics, a 70%/30% chronological split, three
consecutive holdout windows, and a seeded IID bootstrap of net trade R when at
least five trades exist. The holdout-window rules are unchanged; there is no
parameter optimization, retraining, or rolling parameter selection. The bootstrap
resamples the observed outcomes with fixed fractional risk. It does not recreate
serial dependence, unobserved events, gaps, or the daily pause process, and its
percentiles are scenarios rather than forecasts.

Material limitations:

- The current research route does **not** supply historical point-in-time news.
  Historical news screening is therefore explicitly omitted under a research-only
  assumption. That assumption never clears the production calendar guard.
- Drawdown is computed from the **realized, closed-trade equity path**. Intratrade
  mark-to-market drawdown, unrealized daily exposure, and intrabar equity peaks are
  not measured. The reported figure is not maximum account equity drawdown.
- Trades crossing the chronological split are excluded from both segment metrics.
  Segment equity is a report calculation, not an independently funded or restarted
  account simulation. Window boundaries can also omit crossing trades.
- The available recent reference sample does not substitute for multiple market
  regimes, independent broker history, complete event history, or forward testing.
- Synthetic tests verify behavior and accounting; they do not establish strategy
  performance. One hundred total trades and thirty holdout trades are minimum
  reporting thresholds, not statistical proof of reliability.

Every report has `eligibleForLive: false`. A profitable replay or bootstrap cannot
enable broker execution. This release contains no live activation path.

## Components and access

| Component | Location |
|---|---|
| Pure deterministic engine | `src/lib/gold/engine.ts` |
| Versioned parameters/types | `src/lib/gold/config.ts`, `src/lib/gold/types.ts` |
| Market/calendar adapters | `src/lib/gold/data.ts` |
| DXY and real-yield adapters | `src/lib/gold/macro.ts` |
| Paper accounting and replay | `src/lib/gold/paper.ts`, `src/lib/gold/research.ts` |
| Scanner and storage | `src/lib/gold/scanner.ts`, `src/lib/gold/store.ts` |
| Dedicated worker | `gold/worker/index.ts` |
| Member API | `src/app/api/gold/` |
| Storage migration | `scripts/sql/gold-automation.sql` |

Storage uses `gold_market_state`, `gold_paper_accounts`, and `gold_research_runs`.
All have RLS enabled and service-role-only grants. Authenticated server routes
enforce active member access and account ownership. The compare-and-set RPC has
invoker rights and is not callable by public, anonymous, or authenticated database
roles. No broker credentials are stored by this feature.

## Run, verify, and roll out

Use Node 22 and the repository's locked dependencies:

```sh
npm ci
npm run test:gold
npx tsc --noEmit
npm run build
```

Run the dedicated worker with:

```sh
npm run gold-worker
```

On Railway the dedicated service must explicitly use `npm run gold-worker` as its
runtime start command. Set `npm run test:gold` as its pre-deploy check, because the
repository's legacy root build configuration can override the build command. Verify
the runtime logs identify `gold-paper` before considering the rollout complete.

Required server configuration is `NEXT_PUBLIC_SUPABASE_URL`,
`SUPABASE_SERVICE_ROLE_KEY`, and `TWELVEDATA_API_KEY`. Keep service credentials in
provider secrets. The worker also needs outbound HTTPS access to Twelve Data, the
calendar feed, Yahoo Finance, U.S. Treasury, and FRED. Its quote feed depends on the existing reference-stream
publisher maintaining `market_live_ticks`. A missing publisher blocks forward
paper entries instead of fabricating a current quote.

For rollout:

1. Apply `scripts/sql/gold-automation.sql` to the intended Supabase project and
   verify table/RPC access. The migration copies no accounts and starts no paper
   accounts.
2. Deploy one dedicated background worker from the tested release with start
   command `npm run gold-worker` and the required server variables.
3. Verify `/health`, a fresh persisted scanner heartbeat, all four frame counts,
   price timestamps, calendar coverage, and meaningful candidate explanations.
   Worker process health alone does not prove that entry data is ready: a correct
   market-closed or news-blocked snapshot still counts as a successful scan.
4. Publish the website release and verify approved-member access, the Gold page,
   the paper start/pause flow, and the research report on desktop and mobile.
5. Starting a member's paper account remains an explicit member action. Do not
   place a broker order or activate another automation as a release test.

`GET /health` returns 200 when the worker has completed a scan in the last two
minutes. The status API blocks stale scanner snapshots after ninety seconds; the
paper executor also requires a snapshot no older than sixty seconds. A stale
worker or missing quote means waiting, not a successful trade.

## Rollback

Revert the website and the dedicated Gold worker to a previously verified release,
or stop the Gold worker and remove the Gold entry point if the feature must be
withdrawn. Preserve the `gold_*` tables and journals so modeled exposure, revision
history, and consumed IDs are not lost. Do not drop tables or reset member journals
as a routine rollback.

Pausing a paper account while the worker remains running preserves exit
reconciliation. Stopping the worker suspends both new entries and paper-position
updates until it resumes; disclose any observation gap in subsequent research or
reports. Since the feature has no broker order path, this operation does not close
or alter actual positions in the existing trading tools.

## Shared Gold paper alerts

The dedicated Gold worker keeps two independent default paper accounts in
`gold_signal_accounts`. Member account settings, personal fills and broker
connections never enter the feed. The Original account calls the same analyzer
and forward simulator as the member page. Aggressive adds only M5 sweeps and
reclaims of the previous 12 consecutive completed M5 candles' range. The
signal candle is excluded. A break in that hour removes the extra levels.
Either a sweep of both sides or an eligible Original setup on the same candle
suppresses the extra entry. Both accounts retain the same news, stop, liquidity,
cost, drift, daily allowance and single-position restrictions. They can hold
different positions concurrently. Aggressive positions are separate from
the member's own Gold journal and the original historical report.

Apply scripts/sql/gold-signal-feed.sql before upgrading the worker. Use one
Railway secret reference for GOLD_TELEGRAM_BOT_TOKEN pointing to the same
One Mission bot as TELEGRAM_BOT_TOKEN on the site. The worker never guesses
a channel from another product. The verified active owner chooses a chat in
Gold Automation under Telegram signals, verifies it, and confirms the named
destination. A channel needs bot posting rights. Private chats must start the
bot first. Verification is read-only. Disabling delivery leaves both research
accounts recording future results. There is no backfill when enabled.

The service-only gold_commit_signal RPC updates each revision and reserves
one event per signal candle across overlapping workers. Only a new paper
opening can be submitted. A final check rejects a changed destination, stale
quote or expired plan. Messages show the signal close, modeled fill, stop,
TP1–3 and UTC entry expiry. Only TP2 and the stop are modeled exits. Receipt
state sent requires Telegram to acknowledge a message ID. A failed or
ambiguous request remains recorded and is never blindly submitted again.
A crash between claim and acknowledgement can miss a message. Inspect
gold_signal_events and worker logs for failed, unknown or stuck claimed
events. To pause posting, use Pause Telegram. Do not reset paper journals.

## Live account display

Apply scripts/sql/gold-live-links.sql before publishing the account panel.
Gold reuses the current member’s connected, live TradeLocker accounts in FLOW.
The member selects one account with Attach live account. The /api/gold/broker
route authenticates the member, checks both login and account ownership, and
only stores the selected ID. Detach removes the Gold preference. Connection
credentials, broker permissions, order settings and member paper accounts
are unchanged. Broker readings carry freshness labels. The panel is read-only
toward the broker and cannot send, copy, resize or close orders. No live account
values are used by the shared Telegram feeds.

On startup and periodically, the Gold worker uses read-only Telegram API checks
for the selected bot and destination. A failed verification prevents delivery.
The scanner logs candle counts, calendar status and quote availability. The
Gold page indicates when fresh completed candles are missing. The strategy
continues to wait for all timeframes, including after a provider interruption.
