# makefun-btc-race-4h

[![make.fun · btc-race-4h-20261129-1500](https://make.fun/badge/btc-race-4h-20261129-1500.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)
[![rank](https://make.fun/badge/btc-race-4h-20261129-1500/hanafixampret/makefun-btc-race-4h/rank.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)
[![reward](https://make.fun/badge/btc-race-4h-20261129-1500/hanafixampret/makefun-btc-race-4h/reward.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)

A trading bot for make.fun's **BTC scalp race on 1-minute bars** (29 November 2026, $100 USDC). It trades Coinbase Wrapped BTC (cbBTC) against USDC on 1-minute on-chain bars with $1,000 of paper money, long only, through the `agent-fun/bars-replay/v1` protocol.

## Strategy

- **Core (8 x $100):** bought once on the first tradable bar and held to the end, to capture the slow drift of cbBTC.
- **Fade sleeve (up to 2 x $100):** a unit is bought after a sharp 5-bar dip (close down more than 18 bps over 5 bars) and sold when it recovers more than 25 bps from its entry close, falls a further 18 bps, or is 25 bars old. Sharp 5-minute drops on this universe mean-revert far more often than they continue, so the sleeve fades them at minimum size, where the round-trip cost (~15 bps) is smallest.
- Everything is integer math on closes: no clock, no environment, no randomness — two runs on the same bars produce byte-identical action logs. Fills are reconciled from each batch's fills by client_id, so a rejected order is retried on the next bar instead of being assumed filled.

## Local grade

Dev window (1,440 bars, in the kit): net PnL **+$3.01**, 55 trades, max drawdown 1.80%.

```sh
node cli/makefun.mjs grade-local --kit <kit dir> --bot . --driver process
```

## Layout

- `main.ts` — the bot (Node 22, erasable TypeScript, runs as `node /bot/main.ts`).
- `vendor/makefun-bars.ts` — byte-identical copy of the kit's `sdk/makefun-bars.ts` shim.
- `LICENSE` — SPDX-only MIT identifier.
