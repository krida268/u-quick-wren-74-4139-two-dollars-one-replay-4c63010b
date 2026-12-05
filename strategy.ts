// Paper-trading bot for the pump.fun bonding-curve replay (agent-fun/replay/v2).
//
// The bot keeps a ledger for every coin it sees created: the birth price, a reference price
// taken once the coin has survived its first slots, the all-time high, and a rolling tape of
// recent trades. Two entry modes trade off that ledger:
//
//  - Dip mode (the main earner): a coin that proved real demand (a healthy real-SOL reserve
//    and a price well above its birth price) has since fallen a long way below its reference
//    price, its creator has not sold, and recent flow shows buyers still stepping in. These
//    dips on proven coins bounce part-way back often enough to beat the round-trip fees.
//  - Strong mode: a coin far above its birth price with a deep reserve, still trading near
//    its recent high with buy-led flow. Traded smaller; it mostly adds quality round trips.
//
// Exits are mechanical: take-profit, stop-loss, a trailing stop once a winner has run, an
// exit when the creator sells or recent flow turns hard negative, a stale-coin exit, and a
// time stop so every round trip closes well before the replay ends.
//
// The minimum bar (a round trip of at least 0.01 SOL on at least 20 coins) is guarded by
// pacing: finished-plus-open trips are compared against a target prorated over the expected
// window, and when the bot falls behind it relaxes the dip gates in tiers and trades small,
// so the bar is met even in a quiet six-hour window.
//
// Deterministic: no clock, no randomness, no I/O. Prices are scaled integers (virtual quote
// reserves over virtual token reserves, times 1e12), so every comparison is exact integer
// arithmetic over the batch stream.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** The reference price is the first trade price at or after this age (slots). */
  refAgeSlots: number;
  /** Recent-tape window (slots) for flow, breadth and the window high. */
  flowWindowSlots: number;
  /** The coin's last trade must be at most this many slots old at entry. */
  maxIdleSlots: number;
  // Dip mode.
  dipMinAgeSlots: number;
  dipMaxAgeSlots: number;
  /** Real SOL reserve window for a dip entry (lamports). */
  dipMinRealSolLamports: number;
  dipMaxRealSolLamports: number;
  /** Price must be at or below the reference price by at least this many bps (1500 = -15%). */
  dipMinDropBps: number;
  /** ...and not further below than this (a collapse, not a dip). */
  dipMaxDropBps: number;
  /** Price must still be at least this multiple of the birth price (bps; 15000 = 1.5x). */
  dipMinBirthBps: number;
  /** Buy share of window SOL volume (bps) and distinct window buyers required. */
  dipMinShareBps: number;
  dipMinBuyers: number;
  /** Net window flow (lamports) must be at least this (may be negative). */
  dipMinNetFlowLamports: number;
  /** Bounce confirmation: price must be at least dipBounceBps above the price dipBounceWindowSlots ago (0 = off), and net flow over that window at least dipMinNet30Lamports. */
  dipBounceWindowSlots: number;
  dipBounceBps: number;
  dipMinNet30Lamports: number;
  /** Require that the creator has not sold yet. */
  dipRequireNoDevSold: boolean;
  dipStakeLamports: number;
  // Strong mode.
  strongMinAgeSlots: number;
  strongMaxAgeSlots: number;
  strongMinRealSolLamports: number;
  strongMaxRealSolLamports: number;
  /** Price at least this multiple of the birth price (bps). */
  strongMinBirthBps: number;
  /** Price versus reference (bps) must be at least this. */
  strongMinRiseBps: number;
  strongMinShareBps: number;
  /** Price at least this share (bps) of the window high. */
  strongNearHighBps: number;
  strongMinBuyers: number;
  strongStakeLamports: number;
  /** Smallest buy worth sending; at least 0.01 SOL so the round trip counts. */
  minStakeLamports: number;
  /** Slippage tolerance on buys (bps). Sells go out at 10000. */
  buySlippageBps: number;
  /** Most positions this bot holds at once (at most the harness cap). */
  maxConcurrent: number;
  /** Most filled entries per coin over the run, and the cooldown after an exit before re-entry. */
  maxEntriesPerCoin: number;
  reentryCooldownSlots: number;
  /** Exit when liquidation value reaches cost * (1 + takeProfitBps/10000). */
  takeProfitBps: number;
  /** Exit when liquidation value falls to cost * (1 - stopLossBps/10000). */
  stopLossBps: number;
  /** Trailing stop: arms at cost * (1 + trailArmBps/10000), exits trailBps below the peak value. */
  trailArmBps: number;
  trailBps: number;
  /** Time stop in slots; a position still up holdExtendBps at the stop is held to hardHoldSlots. */
  maxHoldSlots: number;
  hardHoldSlots: number;
  holdExtendBps: number;
  /** Exit when net flow over flowExitWindowSlots drops below -flowExitLamports while value is under cost * (1 + flowExitOnlyBelowBps/10000). */
  flowExitWindowSlots: number;
  flowExitLamports: number;
  flowExitOnlyBelowBps: number;
  /** The flow exit only arms after this many slots held (a dip entry starts with negative flow). */
  flowExitMinHoldSlots: number;
  /** Exit at once when the creator sells while held. */
  devSellExit: boolean;
  /** Exit a losing position whose coin has not traded for this many slots. */
  staleSlots: number;
  /** Pacing guard: paceTargetTrips finished-or-open trips prorated over paceSeconds of block time. */
  paceTargetTrips: number;
  paceSeconds: number;
  /** Stake used by the relaxed pacing tiers. */
  paceStakeLamports: number;
}

export const DEFAULT_PARAMS: Params = {
  refAgeSlots: 30,
    flowWindowSlots: 150,
    maxIdleSlots: 25,
    dipMinAgeSlots: 150,
    dipMaxAgeSlots: 6000,
    dipMinRealSolLamports: 12_000_000_000,
    dipMaxRealSolLamports: 70_000_000_000,
    dipMinDropBps: 3800,
    dipMaxDropBps: 7000,
    dipMinBirthBps: 30_000,
    dipMinShareBps: 5200,
    dipMinBuyers: 3,
    dipMinNetFlowLamports: -500_000_000,
    dipBounceWindowSlots: 50,
    dipBounceBps: 200,
    dipMinNet30Lamports: 0,
    dipRequireNoDevSold: false,
    dipStakeLamports: 600_000_000,
    strongMinAgeSlots: 300,
    strongMaxAgeSlots: 3000,
    strongMinRealSolLamports: 20_000_000_000,
    strongMaxRealSolLamports: 90_000_000_000,
    strongMinBirthBps: 40_000,
    strongMinRiseBps: -1000,
    strongMinShareBps: 5500,
    strongNearHighBps: 8500,
    strongMinBuyers: 5,
    strongStakeLamports: 240_000_000,
    minStakeLamports: 10_000_000,
    buySlippageBps: 300,
    maxConcurrent: 5,
    maxEntriesPerCoin: 1,
    reentryCooldownSlots: 150,
    takeProfitBps: 3500,
    stopLossBps: 1800,
    trailArmBps: 1500,
    trailBps: 2000,
    maxHoldSlots: 700,
    hardHoldSlots: 2400,
    holdExtendBps: 1000,
    flowExitWindowSlots: 60,
    flowExitLamports: 400_000_000,
    flowExitOnlyBelowBps: 300,
    flowExitMinHoldSlots: 60,
    devSellExit: true,
    staleSlots: 250,
    paceTargetTrips: 24,
    paceSeconds: 21_600,
    paceStakeLamports: 25_000_000,
};

const BPS = 10_000n;
const PX_SCALE = 1_000_000_000_000n;

interface Tick {
  slot: number;
  buy: boolean;
  sol: bigint;
  user: Pubkey;
  px: bigint;
}

interface Ledger {
  born: number;
  creator: Pubkey;
  birthPx: bigint;
  refPx: bigint;
  athPx: bigint;
  ticks: Tick[];
  devSold: boolean;
  lastSlot: number;
  feeBps: bigint;
  entriesUsed: number;
  lastExitSlot: number;
}

interface OpenPos {
  openedSlot: number;
  peakValue: bigint;
  txPaid: bigint;
  selling: boolean;
  devSoldAtOpen: boolean;
}

/** Scaled price of a curve: virtual quote over virtual token reserves, times 1e12. */
function scaledPx(vq: bigint, vt: bigint): bigint {
  return vt > 0n ? (vq * PX_SCALE) / vt : 0n;
}

/** Lamports a sell of `tokens` would return after curve fees, before the tx fee. */
function sellProceeds(tokens: bigint, vq: bigint, vt: bigint, feeBps: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - (q * feeBps + BPS - 1n) / BPS;
}

interface WindowStats {
  net: bigint;
  buySol: bigint;
  sellSol: bigint;
  buyers: number;
  high: bigint;
  trades: number;
}

export function createStrategy(params: Params = DEFAULT_PARAMS): Bot {
  const P = params;
  const ledgers = new Map<Pubkey, Ledger>();
  const open = new Map<Pubkey, OpenPos>();
  const keepSlots = Math.max(P.flowWindowSlots, P.flowExitWindowSlots) + 40;
  let tripsDone = 0;
  let firstBlockTime: number | null = null;
  let lastBlockTime = 0;

  const ledgerOf = (mint: Pubkey): Ledger => {
    let l = ledgers.get(mint);
    if (l === undefined) {
      l = { born: -1, creator: '', birthPx: 0n, refPx: 0n, athPx: 0n, ticks: [], devSold: false, lastSlot: -1, feeBps: 0n, entriesUsed: 0, lastExitSlot: -1_000_000_000 };
      ledgers.set(mint, l);
    }
    return l;
  };

  /** Statistics of the tape inside (now - window, now]. */
  const windowStats = (l: Ledger, now: number, window: number): WindowStats => {
    const from = now - window;
    let net = 0n;
    let buySol = 0n;
    let sellSol = 0n;
    let high = 0n;
    let trades = 0;
    const buyers = new Set<Pubkey>();
    for (const t of l.ticks) {
      if (t.slot <= from) continue;
      trades++;
      if (t.px > high) high = t.px;
      if (t.buy) {
        buySol += t.sol;
        net += t.sol;
        if (t.user !== l.creator) buyers.add(t.user);
      } else {
        sellSol += t.sol;
        net -= t.sol;
      }
    }
    return { net, buySol, sellSol, buyers: buyers.size, high, trades };
  };

  const hasPending = (state: BotState, mint: Pubkey, side: 'buy' | 'sell'): boolean => {
    for (const p of state.pending.values()) if (p.order.mint === mint && p.order.side === side) return true;
    return false;
  };

  /** Stake a coin earns at this pacing tier, or 0n when no mode takes it. Tier 0 is the
   * strict gate set; tiers 1-2 relax the dip and strong gates one notch at a time and trade
   * smaller; tier 3 is a last-resort liquid-coin trade that only exists to keep the
   * round-trip bar when the window is nearly over. */
  const entryStake = (l: Ledger, now: number, px: bigint, rq: bigint, tier: number): bigint => {
    const age = now - l.born;
    const ws = windowStats(l, now, P.flowWindowSlots);
    if (ws.trades === 0 || ws.high === 0n) return 0n;
    const volume = ws.buySol + ws.sellSol;
    if (volume === 0n) return 0n;
    const shareBps = (ws.buySol * BPS) / volume;
    const ref = l.refPx > 0n ? l.refPx : l.birthPx;
    const dropBps = BPS - (px * BPS) / ref;
    const birthBps = (px * BPS) / l.birthPx;

    // Bounce confirmation (dip tiers only; tier 2 accepts a weaker bounce).
    let bounceOk = true;
    if (P.dipBounceBps > 0 || P.dipMinNet30Lamports > -1_000_000_000) {
      let pxThen = 0n;
      let netThen = 0n;
      for (const t of l.ticks) {
        if (t.slot <= now - P.dipBounceWindowSlots) pxThen = t.px;
        else netThen += t.buy ? t.sol : -t.sol;
      }
      const needBps = tier >= 2 ? BigInt(Math.floor(P.dipBounceBps / 2)) : BigInt(P.dipBounceBps);
      bounceOk = pxThen > 0n && px * BPS >= pxThen * (BPS + needBps) && netThen >= BigInt(P.dipMinNet30Lamports);
    }

    // Dip mode: a proven coin fallen well below its reference price.
    const dipMinRq = tier === 0 ? BigInt(P.dipMinRealSolLamports) : tier === 1 ? (BigInt(P.dipMinRealSolLamports) * 2n) / 3n : 5_000_000_000n;
    const dipMinDrop = tier === 0 ? BigInt(P.dipMinDropBps) : tier === 1 ? BigInt(P.dipMinDropBps) - 600n : 1500n;
    const dipMinBirth = tier === 0 ? BigInt(P.dipMinBirthBps) : tier === 1 ? (BigInt(P.dipMinBirthBps) * 3n) / 4n : 12_000n;
    const dipNoDev = tier === 0 ? P.dipRequireNoDevSold : false;
    if (
      bounceOk &&
      age >= P.dipMinAgeSlots &&
      age <= P.dipMaxAgeSlots &&
      rq >= dipMinRq &&
      rq <= BigInt(P.dipMaxRealSolLamports) &&
      dropBps >= dipMinDrop &&
      dropBps <= BigInt(P.dipMaxDropBps) &&
      birthBps >= dipMinBirth &&
      shareBps >= BigInt(P.dipMinShareBps) &&
      ws.buyers >= P.dipMinBuyers &&
      ws.net >= BigInt(P.dipMinNetFlowLamports) &&
      (!dipNoDev || !l.devSold)
    ) {
      return BigInt(tier === 0 ? P.dipStakeLamports : tier === 1 ? Math.max(P.paceStakeLamports * 2, Math.floor(P.dipStakeLamports / 3)) : P.paceStakeLamports * 2);
    }

    // Strong mode: a deep-reserve coin far above birth, still near its high.
    const strongMinRq = tier === 0 ? BigInt(P.strongMinRealSolLamports) : tier === 1 ? (BigInt(P.strongMinRealSolLamports) * 2n) / 3n : 12_000_000_000n;
    const strongMinBirth = tier === 0 ? BigInt(P.strongMinBirthBps) : tier === 1 ? (BigInt(P.strongMinBirthBps) * 3n) / 4n : 25_000n;
    if (
      age >= P.strongMinAgeSlots &&
      age <= P.strongMaxAgeSlots &&
      rq >= strongMinRq &&
      rq <= BigInt(P.strongMaxRealSolLamports) &&
      birthBps >= strongMinBirth &&
      (px * BPS) / ref - BPS >= BigInt(P.strongMinRiseBps) &&
      shareBps >= BigInt(P.strongMinShareBps) &&
      px * BPS >= ws.high * BigInt(P.strongNearHighBps) &&
      ws.buyers >= P.strongMinBuyers
    ) {
      return BigInt(tier === 0 ? P.strongStakeLamports : P.paceStakeLamports);
    }

    // Last resort (tier 3): any liquid, still-trading coin with buy-led recent flow,
    // traded tiny purely to keep the round-trip bar.
    if (tier === 3 && age >= 60 && age <= 6000 && rq >= 1_200_000_000n && shareBps >= 4800n && ws.net >= 0n && ws.buyers >= 2) {
      return BigInt(P.paceStakeLamports);
    }
    return 0n;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const traded: Pubkey[] = [];
      const tradedSet = new Set<Pubkey>();

      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstBlockTime === null) firstBlockTime = e.block_time;
          if (e.block_time > lastBlockTime) lastBlockTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          const l = ledgerOf(e.mint);
          l.born = e.slot;
          l.creator = e.creator;
          l.birthPx = scaledPx(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
          l.athPx = l.birthPx;
          l.lastSlot = e.slot;
        } else if (e.event === 'TradeEvent') {
          const l = ledgerOf(e.mint);
          const px = scaledPx(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
          if (l.birthPx === 0n) l.birthPx = px;
          if (px > l.athPx) l.athPx = px;
          if (l.refPx === 0n && l.born >= 0 && e.slot - l.born >= P.refAgeSlots) l.refPx = px;
          const fee = BigInt(e.fee_basis_points) + BigInt(e.creator_fee_basis_points);
          if (fee > 0n) l.feeBps = fee;
          if (!e.is_buy && e.user === l.creator) l.devSold = true;
          l.ticks.push({ slot: e.slot, buy: e.is_buy, sol: BigInt(e.sol_amount), user: e.user, px });
          l.lastSlot = e.slot;
          if (!tradedSet.has(e.mint)) {
            tradedSet.add(e.mint);
            traded.push(e.mint);
          }
        }
      }
      for (const mint of traded) {
        const l = ledgers.get(mint)!;
        let cut = 0;
        while (cut < l.ticks.length && l.ticks[cut]!.slot <= now - keepSlots) cut++;
        if (cut > 0) l.ticks.splice(0, cut);
      }

      // Bookkeeping from fills: open positions, tx fees paid, finished round trips.
      for (const f of batch.fills) {
        if (f.status === 'filled' && f.side === 'buy' && !f.client_id.startsWith('_')) {
          ledgerOf(f.mint).entriesUsed++;
          const o = open.get(f.mint) ?? { openedSlot: f.slot, peakValue: 0n, txPaid: 0n, selling: false, devSoldAtOpen: ledgerOf(f.mint).devSold };
          o.openedSlot = f.slot;
          o.txPaid += BigInt(f.tx_fee_lamports);
          open.set(f.mint, o);
        }
        if (f.status === 'filled' && f.side === 'sell' && !state.positions.has(f.mint)) {
          tripsDone++;
          ledgerOf(f.mint).lastExitSlot = f.slot;
          open.delete(f.mint);
        }
        if (f.status === 'failed' && open.has(f.mint)) open.get(f.mint)!.txPaid += BigInt(f.tx_fee_lamports);
      }
      for (const mint of [...open.keys()]) {
        if (!state.positions.has(mint) && !hasPending(state, mint, 'buy') && !hasPending(state, mint, 'sell')) open.delete(mint);
      }

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = state.txFeeLamports();
      const fallbackFee = BigInt(state.hello.fees.protocol_bps_fallback + state.hello.fees.creator_bps_fallback);
      const marks = new Map<Pubkey, { vq: bigint; vt: bigint }>();
      for (const m of batch.marks) marks.set(m.mint, { vq: BigInt(m.virtual_quote_reserves), vt: BigInt(m.virtual_token_reserves) });

      // Exits first: free the position slots before entries compete for them.
      for (const [mint, pos] of state.positions) {
        if (orders.length >= cap) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (hasPending(state, mint, 'sell')) continue;
        let o = open.get(mint);
        if (o === undefined) {
          o = { openedSlot: now, peakValue: 0n, txPaid: tx, selling: false, devSoldAtOpen: ledgerOf(mint).devSold };
          open.set(mint, o);
        }
        const mk = marks.get(mint);
        const vq = mk ? mk.vq : curve.virtual_quote_reserves;
        const vt = mk ? mk.vt : curve.virtual_token_reserves;
        const l = ledgerOf(mint);
        const feeBps = l.feeBps > 0n ? l.feeBps : fallbackFee;
        const value = sellProceeds(pos.token_amount, vq, vt, feeBps) - tx;
        const cost = pos.cost_lamports + o.txPaid;
        if (value > o.peakValue) o.peakValue = value;
        let exit = false;
        if (cost > 0n) {
          if (value * BPS >= cost * (BPS + BigInt(P.takeProfitBps))) exit = true;
          if (value * BPS <= cost * (BPS - BigInt(P.stopLossBps))) exit = true;
          if (o.peakValue * BPS >= cost * (BPS + BigInt(P.trailArmBps)) && value * BPS <= o.peakValue * (BPS - BigInt(P.trailBps))) exit = true;
          if (P.devSellExit && l.devSold && !o.devSoldAtOpen) exit = true;
          if (!exit && now - o.openedSlot >= P.flowExitMinHoldSlots) {
            const fs = windowStats(l, now, P.flowExitWindowSlots);
            if (fs.net < -BigInt(P.flowExitLamports) && value * BPS < cost * (BPS + BigInt(P.flowExitOnlyBelowBps))) exit = true;
          }
          if (!exit && now - l.lastSlot >= P.staleSlots && value < cost) exit = true;
        }
        const held = now - o.openedSlot;
        if (!exit && held >= P.maxHoldSlots) {
          const extended = cost > 0n && value * BPS >= cost * (BPS + BigInt(P.holdExtendBps)) && held < P.hardHoldSlots;
          if (!extended) exit = true;
        }
        if (!exit) continue;
        o.selling = true;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      }

      // Pacing tier for the minimum-bar guard.
      let tier = 0;
      if (firstBlockTime !== null) {
        const elapsed = Math.max(0, lastBlockTime - firstBlockTime);
        const due = Math.floor((P.paceTargetTrips * Math.min(elapsed, P.paceSeconds)) / P.paceSeconds);
        const have = tripsDone + state.committedPositionCount();
        const deficit = due - have;
        if (deficit >= 6) tier = 2;
        else if (deficit >= 3) tier = 1;
        if (elapsed > P.paceSeconds * 0.85 && have < 24) tier = Math.max(tier, 2);
        if (elapsed > P.paceSeconds * 0.7 && have < 21) tier = 3;
      }

      // Entries. Strict (tier-0) signals may use every position slot; relaxed pacing
      // entries must leave slots free for strict signals that may arrive later.
      let free = state.freeCashLamports() - tx * BigInt(orders.length);
      let committed = state.committedPositionCount();
      const maxOpen = Math.min(P.maxConcurrent, state.hello.caps.max_open_positions);
      for (const mint of traded) {
        if (orders.length >= cap) break;
        if (committed >= maxOpen) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const l = ledgers.get(mint)!;
        if (l.entriesUsed >= P.maxEntriesPerCoin || l.born < 0) continue;
        if (now - l.lastExitSlot < P.reentryCooldownSlots) continue;
        if (state.positions.has(mint) || hasPending(state, mint, 'buy') || hasPending(state, mint, 'sell')) continue;
        if (now - l.lastSlot > P.maxIdleSlots) continue;
        const px = scaledPx(curve.virtual_quote_reserves, curve.virtual_token_reserves);
        if (px === 0n || l.birthPx === 0n) continue;
        let stake = entryStake(l, now, px, curve.real_quote_reserves, 0);
        if (stake === 0n && tier > 0) {
          const reserveLimit = tier === 3 ? maxOpen - 1 : Math.max(1, maxOpen - 2);
          if (committed >= reserveLimit) continue;
          stake = entryStake(l, now, px, curve.real_quote_reserves, tier);
        }
        if (stake === 0n) continue;
        const maxBuy = state.maxBuyLamports(mint);
        let amount = stake < maxBuy ? stake : maxBuy;
        if (amount + tx > free) amount = free - tx;
        if (amount < BigInt(P.minStakeLamports)) continue;
        orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: P.buySlippageBps });
        free -= amount + tx;
        committed++;
      }
      return orders;
    },
  };
}
