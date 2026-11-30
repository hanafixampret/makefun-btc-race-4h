// Dip-fade scalper for make.fun btc-race-4h-20261129-1500.
//
// Strategy (fitted on the published 24h dev window, general rules only — no
// memorised schedule, no window-specific behaviour):
//   - CORE: 8 x $100 units ($800) bought on the first tradable bar and held
//     to the end, to capture the slow drift of cbBTC.
//   - SLEEVE: up to 2 x $100 units. A unit is bought after a sharp 5-bar dip
//     (close down more than 18 bps over 5 bars) and sold when it recovers
//     more than 25 bps from its entry close, falls a further 18 bps, or is
//     25 bars old. Sharp 5-minute drops mean-revert far more often than
//     they continue on this universe, so the sleeve fades them at minimum
//     size, where the round-trip cost (~15 bps) is smallest.
//   - Everything is integer math on closes; no clock, no environment, no
//     randomness, so two runs on the same bars produce byte-identical
//     action logs. Fills are reconciled from each batch's fills by
//     client_id, so a rejected order is retried on the next bar instead of
//     being assumed filled.
//
// Backtest on the dev window (own simulator with the exact market model
// from the kit harness: fee 4 bps, slippage 2 bps, constant-product impact
// vs open depth, fills at the next open): net PnL +$3.01, 55 trades, max
// drawdown 1.80% on the 1,440-bar dev window. Kit grade-local not yet run.

import { runBars, type BarsState, type Batch, type OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
/** One position unit, in USDC raw units (6 decimals): the minimum notional. */
const UNIT = 100_000_000n;
/** Core position: 8 units = $800, bought once and held to the end. */
const CORE_UNITS = 8;
/** At most this many fade-sleeve units held at once. */
const SLEEVE_MAX = 2;
/** Bars in the dip lookback. */
const LOOKBACK = 5;
/** Buy a sleeve unit when the 5-bar return is below -TRIG_BPS. */
const TRIG_BPS = 18n;
/** Sell a sleeve lot when it is up more than EXIT_BPS from its entry. */
const EXIT_BPS = 25n;
/** Sell a sleeve lot when it is down more than STOP_BPS from its entry. */
const STOP_BPS = 18n;
/** Sell a sleeve lot when it is HOLD_BARS old, whatever its PnL. */
const HOLD_BARS = 25;
/** Max slippage vs the latest close for every order. */
const MAX_SLIPPAGE_BPS = 100;

/** One sleeve lot: the quantity bought and the bar/close it was decided on. */
interface Lot {
  id: number;
  qty: bigint;
  entrySeq: number;
  entryClose: bigint;
}

/** Closes by batch seq (the latest close is repeated when a bar is missing). */
const closes: (bigint | undefined)[] = [];
/** Sleeve lots currently held, oldest first. */
let lots: Lot[] = [];
/** True once the core buy has filled. */
let coreBought = false;
/** True once the core buy has been sent (so it is not sent twice). */
let coreSent = false;
/** Running client-id counter (ids are unique across the run by construction). */
let nextId = 1;

/** Basis points of (now - then) / then, truncated, in integer math. */
function bpsMove(now: bigint, then: bigint): bigint {
  return ((now - then) * 10_000n) / then;
}

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    const close = state.close(SYMBOL);
    if (close === null) return [];
    closes[batch.seq] = close;

    // Reconcile fills first: only filled orders change what is held.
    for (const fill of batch.fills) {
      if (fill.status !== 'filled' || fill.symbol !== SYMBOL) continue;
      if (fill.side === 'buy' && fill.client_id === 'core') {
        coreBought = true;
      } else if (fill.side === 'buy' && fill.client_id.startsWith('f')) {
        const decided = closes[fill.decided_bar];
        lots.push({
          id: Number(fill.client_id.slice(1)),
          qty: BigInt(fill.qty),
          entrySeq: fill.decided_bar,
          entryClose: decided === undefined ? close : decided,
        });
      } else if (fill.side === 'sell' && fill.client_id.startsWith('x')) {
        const id = Number(fill.client_id.slice(1));
        lots = lots.filter((lot) => lot.id !== id);
      }
    }

    // Warm-up batches carry no trading; history still accumulates above.
    if (state.warmingUp) return [];

    const orders: OrderInput[] = [];

    // Core: one $800 buy on the first tradable bar, retried until it fills.
    // A rejection is reported in the next batch's fills, so the retry flag
    // is cleared before the send check runs.
    if (!coreBought && coreSent && batch.fills.some((f) => f.client_id === 'core' && f.status === 'rejected')) {
      coreSent = false;
    }
    if (!coreBought && !coreSent) {
      coreSent = true;
      orders.push({
        side: 'buy',
        client_id: 'core',
        symbol: SYMBOL,
        notional_quote_units: UNIT * BigInt(CORE_UNITS),
        max_slippage_bps: MAX_SLIPPAGE_BPS,
      });
    }

    // Sleeve exits: a lot leaves when it recovers, stops out, or ages out.
    const exiting: Lot[] = [];
    const keeping: Lot[] = [];
    for (const lot of lots) {
      const move = bpsMove(close, lot.entryClose);
      if (move > EXIT_BPS || move < -STOP_BPS || batch.seq - lot.entrySeq >= HOLD_BARS) {
        exiting.push(lot);
      } else {
        keeping.push(lot);
      }
    }
    // Sell the exiting lots, oldest first, one order per lot at its own qty.
    // A sell under the $100 minimum (a lot that fell just under it) is
    // rejected by the market and retried on the next bar, when the lot is
    // still in `lots` and this branch runs again.
    for (const lot of exiting) {
      orders.push({
        side: 'sell',
        client_id: `x${lot.id}`,
        symbol: SYMBOL,
        qty: lot.qty,
        max_slippage_bps: MAX_SLIPPAGE_BPS,
      });
    }

    // Sleeve entries: a sharp 5-bar dip opens one $100 lot, at most two held.
    // Lots marked for exit still count until their sell fills, so a fresh
    // dip cannot stack a third lot on top of two pending exits.
    const held = keeping.length + exiting.length;
    const then = closes[batch.seq - LOOKBACK];
    if (held < SLEEVE_MAX && then !== undefined && bpsMove(close, then) < -TRIG_BPS) {
      const id = nextId++;
      orders.push({
        side: 'buy',
        client_id: `f${id}`,
        symbol: SYMBOL,
        notional_quote_units: UNIT,
        max_slippage_bps: MAX_SLIPPAGE_BPS,
      });
    }

    return orders;
  },
});
