# Cashtrap live zone entries

The member workspace at `/portal/cashtrap` uses `strategy/engine.js` to prepare fixed levels from the last completed candle. The separate legacy engine and historical confirmation rules remain unchanged.

`traps` arms a band entry with at least four of six checks. A countertrend trap requires RSI, Stochastic and DMI Stochastic at their directional extremes. The band check becomes active when the live quote touches the zone. Levels are frozen for the current five-minute window.

Every pair in the purchased watch (up to ten), plus a direct lookup, receives the existing live feed. `live-trap.js` activates the signal only when a quote no more than five seconds old is inside the zone. The bar must belong to the interval immediately after the analyzed close. A prior wick touch, missing feed, expired access, or a price that has left the zone cannot produce an actionable direction. A confirmed historical setup can activate only on a fresh live retouch of its zone.

The banner, ranking and chart marker use the same live result. The marker is drawn on the forming candle at the prepared entry level. Live entries are labeled unconfirmed and can disappear before close. They are not included as closed-candle wins or sent through the legacy confirmation alert channels. Browser watches stop when the page is hidden or access ends.

Validation: `node --test tests/cashtrap-live-trap.test.mjs tests/cashtrap-flow-pass-ui.test.cjs` and `node --import tsx --test tests/cashtrap-*.test.ts`.
