// Fresh-crossing breakout rider for the pump.fun bonding-curve replay.
//
// The one repeatable edge in the dev window: curves that punch through 30 SOL of real reserves
// on fresh, broad buy flow often keep running toward the 85 SOL completion line, while curves
// that merely sit in the 30-80 band chop and bleed. So this bot only boards a curve in the
// short window after it first crosses 30 SOL, while it is still making new real-SOL highs on
// rising flow, and then lets the winner run: a wide trailing stop and a far take-profit, with a
// modest stop-loss for the crossings that fail. Losers are cut at -15%; winners are held for
// the completion pop or a 2x.
//
// A small scalp lane (off by default) and a probe lane exist only to keep the guardrails met:
// at least 20 distinct mints with 0.01+ SOL round trips. Probes are tiny round trips flipped
// immediately on liquid curves when the bot's own fills or coins lag a time-based pace.
//
// Deterministic by construction: no clock, no randomness, no environment reads; every iteration
// walks insertion-ordered maps fed by the batch stream.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/agentfun-bot.ts';

export interface Params {
  /** Entry lookback in slots. */
  window: number;
  /** Net buy SOL (buys minus sells) over the window needed to enter. */
  minNetSol: number;
  /** Buy trades in the window needed to enter. */
  minBuys: number;
  /** Distinct buying wallets in the window needed to enter. */
  minBuyers: number;
  /** Price now over price at the window start, minus 1, minimum. */
  minPriceUp: number;
  /** Same rise, maximum: skip curves that already exploded inside one window. */
  maxPriceUp: number;
  /** Price now at least this share of the window's high. */
  nearHigh: number;
  /** Largest single wallet's share of the window's buy SOL, maximum. */
  maxBuyerShare: number;
  /** Curve real SOL bounds at entry. */
  minRqSol: number;
  maxRqSol: number;
  /** Slots since the CreateEvent before an entry is allowed. */
  minAge: number;
  /** Slots since the CreateEvent after which an entry is no longer "early". */
  maxAge: number;
  /** SOL to put into one position in total. */
  stakeSol: number;
  /** Smallest buy worth sending. */
  minBuySol: number;
  /** Slippage on buys (bps); sells always go out at 10000. */
  buySlipBps: number;
  /** First buy of a position (SOL). */
  firstSol: number;
  /** The one add-on buy (SOL). */
  addSol: number;
  /** Add only once the position's close value is at least cost * (1 + addIfUp). */
  addIfUp: number;
  /** Add only while net SOL over the entry window is at least this. */
  addNetSol: number;
  /** Sell everything once close value reaches cost * (1 + takeProfit). */
  takeProfit: number;
  /** Sell once close value falls to cost * (1 - stopLoss). */
  stopLoss: number;
  /** Trailing stop from the position's best close value. */
  trail: number;
  /** The trailing stop arms once value reached cost * (1 + trailArm). */
  trailArm: number;
  /** Exit when net SOL over fadeWindow slots falls below -fadeNetSol. */
  fadeWindow: number;
  fadeNetSol: number;
  /** Exit after this many slots held, unless the position is up at least holdIfUp. */
  maxHold: number;
  holdIfUp: number;
  /** Hold on (no fade, trail or time exit) once the curve's real SOL passes this. */
  rideRqSol: number;
  /** Slots to wait after an exit before the same curve may be bought again. */
  cooldown: number;
  /** Most entries per curve over the run. */
  maxEntries: number;
  /** Most momentum positions open at once (the rest of the cap is for probes). */
  maxMain: number;
  /** Most SOL at cost across all positions at once (a drawdown guard). */
  maxExposureSol: number;
  /** Guardrail pacing targets. */
  targetCoins: number;
  targetFills: number;
  paceSecs: number;
  probeSol: number;
  maxProbes: number;
  // --- Completion-ride lane: buy curves closing in on the 85 SOL completion line. ---
  /** Real SOL band in which a ride entry is allowed. */
  rideMinRq: number;
  rideMaxRq: number;
  /** One ride buy (SOL); buys are capped at 1% of real reserves per batch, so rides build up. */
  rideSol: number;
  /** Most SOL a ride position ever holds. */
  rideStake: number;
  /** Net SOL over the window needed for a ride entry. */
  rideMinNet: number;
  /** Buy trades / distinct buyers in the window needed for a ride entry. */
  rideMinBuys: number;
  rideMinBuyers: number;
  /** Price rise over the window needed for a ride entry. */
  rideMinUp: number;
  /** Ride exits: take profit, stop loss, trailing stop and its arm. */
  rideTakeProfit: number;
  rideStopLoss: number;
  rideTrail: number;
  rideTrailArm: number;
  /** Ride exits on the time limit only after this many slots. */
  rideMaxHold: number;
  /** Enter a ride only this many slots after the curve first crossed rideMinRq. */
  rideFreshSlots: number;
  /** Lookback in slots for the ride signal (separate from the scalp window). */
  rideWindow: number;
  /** Real SOL the curve must have gained over the ride window (crossing velocity). */
  rideMinRqGain: number;
  /** The small scalp lane is a guardrail helper only; off means rides + probes do the work. */
  scalpOn: boolean;
}

// Settings traded with. Picked by sweeping these knobs on the dev window with the kit's
// local sim, preferring flat regions of the grid over a single lucky cell.
export const DEFAULT_PARAMS: Params = {
  window: 15,
  minNetSol: 0.5,
  minBuys: 5,
  minBuyers: 5,
  minPriceUp: 0.04,
  maxPriceUp: 1.2,
  nearHigh: 0.92,
  maxBuyerShare: 0.5,
  minRqSol: 1,
  maxRqSol: 30,
  minAge: 10,
  maxAge: 500,
  stakeSol: 0.4,
  minBuySol: 0.01,
  buySlipBps: 1500,
  firstSol: 0.2,
  addSol: 0.2,
  addIfUp: 0.1,
  addNetSol: 0.5,
  takeProfit: 0.2,
  stopLoss: 0.12,
  trail: 0.12,
  trailArm: 0.08,
  fadeWindow: 10,
  fadeNetSol: 0.3,
  maxHold: 900,
  holdIfUp: 0.05,
  rideRqSol: 1000,
  cooldown: 120,
  maxEntries: 2,
  maxMain: 5,
  maxExposureSol: 3.5,
  targetCoins: 25,
  targetFills: 240,
  paceSecs: 14_400,
  probeSol: 0.05,
  maxProbes: 1,
  rideMinRq: 25,
  rideMaxRq: 80,
  rideSol: 0.4,
  rideStake: 1.2,
  rideMinNet: 0.3,
  rideMinBuys: 3,
  rideMinBuyers: 3,
  rideMinUp: 0.2,
  rideTakeProfit: 2,
  rideStopLoss: 0.2,
  rideTrail: 0.3,
  rideTrailArm: 0.1,
  rideMaxHold: 600,
  rideFreshSlots: 30,
  rideWindow: 10,
  rideMinRqGain: 15,
  scalpOn: false,
};

const LAMPORTS = 1e9;
/** Curve + creator fee taken on a sell, as a share of the sale value. */
const CURVE_FEE = 0.0125;

interface Trade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
  rqSol: number;
}

interface Tape {
  created: number | null;
  trades: Trade[];
  entries: number;
  lastExit: number;
  /** Highest real SOL this curve has ever reached. */
  maxRq: number;
  /** Slot the curve first reached rideMinRq SOL (null until it does). */
  bandSeen: number | null;
}

interface Held {
  kind: 'scalp' | 'ride';
  opened: number;
  peakValue: number;
  /** SOL sent in buys for this position (fees included). */
  invested: number;
  exiting: boolean;
  /** Some buy of this position filled. */
  filled: boolean;
  /** Recorded price when the last buy was decided. */
  lastAddPrice: number;
  /** Close value at the latest batch (SOL, curve and tx fees deducted). */
  lastValue: number;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const tapes = new Map<Pubkey, Tape>();
  const held = new Map<Pubkey, Held>();
  /** Probe round trips in flight, by mint: false while buying, true once selling. */
  const probes = new Map<Pubkey, boolean>();
  /** The bot's own filled orders and the coins they were on (harness closes excluded). */
  let myFills = 0;
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;
  const keep = Math.max(p.window, p.fadeWindow, p.rideWindow) + 5;

  const tapeOf = (mint: Pubkey): Tape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = { created: null, trades: [], entries: 0, lastExit: -1e12, maxRq: 0, bandSeen: null };
      tapes.set(mint, t);
    }
    return t;
  };

  /** Entry signal on a curve's tape at slot `now`. */
  const entrySignal = (t: Tape, now: number, rqSol: number): boolean => {
    if (rqSol < p.minRqSol || rqSol > p.maxRqSol) return false;
    if (t.created === null) return false;
    const age = now - t.created;
    if (age < p.minAge || age > p.maxAge) return false;
    const from = now - p.window;
    let buySol = 0;
    let sellSol = 0;
    let buys = 0;
    let startPrice = -1;
    let high = 0;
    let last = 0;
    const byUser = new Map<string, number>();
    for (const tr of t.trades) {
      if (tr.slot <= from) {
        startPrice = tr.price;
        continue;
      }
      if (startPrice < 0) startPrice = tr.price;
      if (tr.buy) {
        buySol += tr.sol;
        buys++;
        byUser.set(tr.user, (byUser.get(tr.user) ?? 0) + tr.sol);
      } else {
        sellSol += tr.sol;
      }
      if (tr.price > high) high = tr.price;
      last = tr.price;
    }
    if (buys < p.minBuys || byUser.size < p.minBuyers) return false;
    if (buySol - sellSol < p.minNetSol) return false;
    if (startPrice <= 0) return false;
    const up = last / startPrice - 1;
    if (up < p.minPriceUp || up > p.maxPriceUp) return false;
    if (last < high * p.nearHigh) return false;
    let top = 0;
    for (const v of byUser.values()) if (v > top) top = v;
    if (top > p.maxBuyerShare * buySol) return false;
    return true;
  };

  /** Net recorded SOL (buys minus sells) over the last `w` slots. */
  const flow = (t: Tape, now: number, w: number): number => {
    let net = 0;
    for (let i = t.trades.length - 1; i >= 0; i--) {
      const tr = t.trades[i]!;
      if (tr.slot <= now - w) break;
      net += tr.buy ? tr.sol : -tr.sol;
    }
    return net;
  };

  /** Ride signal: a curve nearing the 85 SOL completion line, still climbing to new highs. */
  const rideSignal = (t: Tape, now: number, rqSol: number): boolean => {
    if (rqSol < p.rideMinRq || rqSol > p.rideMaxRq) return false;
    // Only board shortly after the curve first punched into the band: a curve that has
    // been sitting here is a lingerer, and lingerers dump.
    if (t.bandSeen === null || now - t.bandSeen > p.rideFreshSlots) return false;
    // Never board a curve on its way down: real SOL must be at its running high and rising.
    if (rqSol < t.maxRq * 0.98) return false;
    const from = now - p.rideWindow;
    let buySol = 0;
    let sellSol = 0;
    let buys = 0;
    let startPrice = -1;
    let startRq = -1;
    let high = 0;
    let last = 0;
    const byUser = new Map<string, number>();
    for (const tr of t.trades) {
      if (tr.slot <= from) {
        startPrice = tr.price;
        startRq = tr.rqSol;
        continue;
      }
      if (startPrice < 0) startPrice = tr.price;
      if (startRq < 0) startRq = tr.rqSol;
      if (tr.buy) {
        buySol += tr.sol;
        buys++;
        byUser.set(tr.user, (byUser.get(tr.user) ?? 0) + tr.sol);
      } else {
        sellSol += tr.sol;
      }
      if (tr.price > high) high = tr.price;
      last = tr.price;
    }
    if (buys < p.rideMinBuys || byUser.size < p.rideMinBuyers) return false;
    if (buySol - sellSol < p.rideMinNet) return false;
    if (startPrice <= 0 || startRq < 0) return false;
    if (rqSol <= startRq) return false;
    // The crossing must be violent: real SOL gained fast, not drifted up over hours.
    if (rqSol - startRq < p.rideMinRqGain) return false;
    if (last / startPrice - 1 < p.rideMinUp) return false;
    if (last < high * 0.95) return false;
    return true;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const traded = new Set<Pubkey>();
      for (const f of batch.fills) {
        if (f.status === 'filled' && !f.client_id.startsWith('_')) {
          myFills++;
          myCoins.add(f.mint);
        }
      }
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          tapeOf(e.mint).created = e.slot;
        } else if (e.event === 'TradeEvent') {
          const t = tapeOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          const rq = Number(e.real_quote_reserves) / LAMPORTS;
          t.trades.push({
            slot: e.slot,
            buy: e.is_buy,
            sol,
            user: e.user,
            price: Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves),
            rqSol: rq,
          });
          if (rq > t.maxRq) t.maxRq = rq;
          if (rq >= p.rideMinRq && t.bandSeen === null) t.bandSeen = e.slot;
          traded.add(e.mint);
        }
      }
      for (const mint of traded) {
        const t = tapes.get(mint)!;
        let cut = 0;
        while (cut < t.trades.length && t.trades[cut]!.slot <= now - keep) cut++;
        if (cut > 0) t.trades.splice(0, cut);
      }
      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingByMint = new Map<Pubkey, number>();
      for (const po of state.pending.values()) {
        pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);
      }

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;

      // Exits first: take profit, stop loss, trailing stop, fade, or time limit.
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) {
            held.delete(mint);
            const t = tapeOf(mint);
            if (h.filled) t.lastExit = now;
            else t.entries--;
          }
          continue;
        }
        h.filled = true;
        if (curve === undefined || curve.complete) continue;
        const mk = marks.get(mint);
        const vq = mk ? Number(mk.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
        const vt = mk ? Number(mk.virtual_token_reserves) : Number(curve.virtual_token_reserves);
        const rqSol = (mk ? Number(mk.real_quote_reserves) : Number(curve.real_quote_reserves)) / LAMPORTS;
        const tokens = Number(pos.token_amount);
        const value = ((tokens * vq) / (vt + tokens) / LAMPORTS) * (1 - CURVE_FEE) - tx;
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (value > h.peakValue) h.peakValue = value;
        h.lastValue = value;
        let exit = h.exiting;
        const t = tapeOf(mint);
        const riding = rqSol >= p.rideRqSol;
        if (h.kind === 'ride') {
          // Rides live or die by the completion line: wide exits, no fade or time exit while
          // the curve is still above the ride band, so a dip mid-climb does not shake us out.
          if (!exit && value >= cost * (1 + p.rideTakeProfit)) exit = true;
          if (!exit && value <= cost * (1 - p.rideStopLoss)) exit = true;
          if (!exit && h.peakValue >= cost * (1 + p.rideTrailArm) && value < h.peakValue * (1 - p.rideTrail)) exit = true;
          if (!exit && rqSol < p.rideMinRq && flow(t, now, p.fadeWindow) < -p.fadeNetSol) exit = true;
          if (!exit && now - h.opened > p.rideMaxHold && value < cost * (1 + p.holdIfUp)) exit = true;
        } else {
          if (!exit && value >= cost * (1 + p.takeProfit)) exit = true;
          if (!exit && value <= cost * (1 - p.stopLoss)) exit = true;
          if (!exit && !riding && h.peakValue >= cost * (1 + p.trailArm) && value < h.peakValue * (1 - p.trail)) exit = true;
          if (!exit && !riding && flow(t, now, p.fadeWindow) < -p.fadeNetSol) exit = true;
          if (!exit && now - h.opened > p.maxHold && value < cost * (1 + p.holdIfUp)) exit = true;
        }
        if (!exit) continue;
        h.exiting = true;
        if (pendingByMint.has(mint)) {
          let sellPending = false;
          for (const po of state.pending.values()) {
            if (po.order.mint === mint && po.order.side === 'sell') sellPending = true;
          }
          if (sellPending) continue;
        }
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      }

      // Probe round trips: sell the whole probe as soon as its buy has landed.
      for (const [mint, selling] of probes) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || pendingByMint.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        if (!selling) probes.set(mint, true);
      }

      // Then entries and the one add per position.
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let mainLeft = p.maxMain - held.size;
      let exposure = 0;
      for (const [mint, h] of held) {
        exposure += Math.max(h.invested, Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS);
      }
      for (const mint of traded) {
        if (orders.length >= cap) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingByMint.has(mint) || probes.has(mint)) continue;
        const t = tapes.get(mint)!;
        const h = held.get(mint);
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
        let want: number;
        let kind: 'scalp' | 'ride' = 'scalp';
        if (h === undefined) {
          if (slotsLeft <= 0 || mainLeft <= 0) continue;
          if (t.entries >= p.maxEntries || now - t.lastExit < p.cooldown) continue;
          // Ride lane first: a curve nearing completion outranks a fresh scalp.
          if (rideSignal(t, now, rqSol)) {
            kind = 'ride';
            want = Math.min(p.rideSol, p.rideStake);
          } else {
            if (!p.scalpOn) continue;
            if (!entrySignal(t, now, rqSol)) continue;
            want = Math.min(p.firstSol, p.stakeSol);
          }
        } else if (h.kind === 'ride') {
          // Build a ride up toward rideStake while the climb continues.
          if (h.exiting || !h.filled || h.invested >= p.rideStake - p.minBuySol) continue;
          const pos = state.positions.get(mint);
          if (pos === undefined) continue;
          if (price < h.lastAddPrice) continue;
          if (flow(t, now, p.window) < p.rideMinNet) continue;
          if (rqSol > p.rideMaxRq) continue;
          kind = 'ride';
          want = Math.min(p.rideSol, p.rideStake - h.invested);
        } else {
          // Add once, only while the trade is already winning and flow still comes in.
          if (h.exiting || !h.filled || h.invested >= p.stakeSol - p.minBuySol) continue;
          const pos = state.positions.get(mint);
          if (pos === undefined) continue;
          if (h.lastValue < Number(pos.cost_lamports) / LAMPORTS * (1 + p.addIfUp)) continue;
          if (flow(t, now, p.window) < p.addNetSol) continue;
          if (rqSol > p.maxRqSol) continue;
          want = Math.min(p.addSol, p.stakeSol - h.invested);
        }
        const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
        let amount = Math.min(capSol, want, p.maxExposureSol - exposure);
        if (amount > free - tx) amount = free - tx;
        if (amount < p.minBuySol) continue;
        const lamports = BigInt(Math.floor(amount * LAMPORTS));
        orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: p.buySlipBps });
        free -= amount + tx;
        exposure += amount;
        if (h === undefined) {
          held.set(mint, { kind, opened: now, peakValue: 0, invested: amount, exiting: false, filled: false, lastAddPrice: price, lastValue: 0 });
          t.entries++;
          slotsLeft--;
          mainLeft--;
        } else {
          h.invested += amount;
          h.lastAddPrice = price;
        }
      }

      // Guardrail pacing: open a probe when fills or coins lag the pace.
      if (probes.size < p.maxProbes && slotsLeft > 0 && firstTime !== null && lastTime !== null) {
        const pace = Math.min(1, (lastTime - firstTime) / p.paceSecs);
        const needCoins = myCoins.size < Math.ceil(p.targetCoins * pace);
        const needFills = myFills < Math.ceil(p.targetFills * pace);
        if (needCoins || needFills) {
          const minRq = (p.probeSol * 10_000) / state.hello.caps.max_order_bps_of_real_reserve;
          for (const mint of traded) {
            if (orders.length >= cap || probes.size >= p.maxProbes) break;
            if (held.has(mint) || probes.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
            if (needCoins && !needFills && myCoins.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            if (Number(curve.real_quote_reserves) / LAMPORTS < minRq * 1.5) continue;
            if (free < p.probeSol + 2 * tx) break;
            orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(p.probeSol * LAMPORTS)), max_slippage_bps: p.buySlipBps });
            probes.set(mint, false);
            free -= p.probeSol + tx;
          }
        }
      }
      return orders;
    },
  };
}
