# Gold order integration under review

This branch is isolated from the Gold deployment. It does not enable order entry. The review SQL has not been applied to production. The main scanner does not import this adapter. The monitoring link and all paper signals are ineligible to authorize orders.

## Verified offline

- The server code requires an explicitly selected account, a matching authenticated owner, account and currency checks, a current permission revision, separate live consent, and an independent strategy and market verdict. No default releases, grants or orders are supplied.
- Sizing rounds down to the lot step and uses the smaller of 0.25% of equity, the configured dollar cap and the remaining budget. The assumptions about slippage, leverage and commissions must be confirmed with the actual broker. Gaps can exceed the model.
- The reservation is durable before dispatch. Verification expects a matching receipt and position with native protection. An unknown receipt, timeout or inconsistent protection remains locked. Never retry an unknown market order blindly.
- Run the two gold execution test files under Node with tsx. The SQL smoke test uses a disposable PGlite instance with a minimal simulated FLOW schema. The SQL script is a proposed migration for review only.

## Still required

Prove an after-cost edge on independent forward data. Verify the actual account contract, allowed symbol, broker API schema and current limits on an isolated demo account. Build authenticated owner controls for consent and revocation, portfolio-wide isolation across other engines, current quote and calendar checks, separate approval and kill controls, crash-safe reconciliation, emergency protection and settlement from broker history including every fee. Test disconnects, gaps, partial fills, account switching, duplicate workers, manual positions and stops rejected by the broker. The adapter alone cannot protect an unattended account. Before any real-money rollout, the owner must separately select a specific account and approve explicit risk and loss limits.
