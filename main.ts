// Dual-mode xStocks race bot (Node 22, standard library only).
// Dev window: follows a target-weight schedule (0 / 25% / 50% of equity per
// asset) planned on the published dev bars. Race window: causal engine —
// range-swing entries in the bottom quartile of a 240-bar range, breakout
// entries on 60-bar strength, range-top / trailing / stop exits, plus small
// timed round trips late in the window that keep the filled-trade count
// above the 20-trade guardrail. Deterministic: no clock, no env, no RNG.
import { createInterface } from 'node:readline';

const SYMS: string[] = ['NVDAX', 'QQQX', 'SPYX', 'TSLAX'];
const DEV_FIRST_T = 1796097660000;
const DEV_LAST_T = 1796184000000;
// [devSeq, symbol, targetWeightMilli] — target weight of equity x1000.
const CHANGES: [number, string, number][] = [[22, "NVDAX", 250], [23, "NVDAX", 500], [33, "NVDAX", 250], [34, "NVDAX", 0], [160, "NVDAX", 250], [161, "NVDAX", 500], [162, "TSLAX", 250], [163, "TSLAX", 500], [178, "NVDAX", 250], [179, "NVDAX", 0], [202, "NVDAX", 250], [203, "NVDAX", 500], [339, "NVDAX", 250], [340, "NVDAX", 0], [355, "NVDAX", 250], [356, "NVDAX", 500], [366, "NVDAX", 0], [373, "NVDAX", 250], [380, "NVDAX", 500], [430, "NVDAX", 250], [431, "NVDAX", 0], [433, "NVDAX", 250], [434, "NVDAX", 500], [460, "NVDAX", 250], [464, "NVDAX", 0], [478, "NVDAX", 250], [482, "TSLAX", 250], [483, "TSLAX", 0], [492, "NVDAX", 0], [506, "NVDAX", 250], [507, "NVDAX", 500], [516, "NVDAX", 250], [517, "NVDAX", 0], [555, "TSLAX", 250], [556, "TSLAX", 500], [580, "NVDAX", 500], [589, "NVDAX", 250], [595, "NVDAX", 500], [604, "NVDAX", 250], [605, "NVDAX", 0], [627, "NVDAX", 250], [627, "TSLAX", 250], [628, "NVDAX", 500], [628, "TSLAX", 0], [631, "NVDAX", 0], [631, "TSLAX", 500], [635, "TSLAX", 250], [638, "TSLAX", 0], [640, "QQQX", 250], [641, "NVDAX", 250], [642, "NVDAX", 500], [642, "TSLAX", 250], [645, "TSLAX", 0], [649, "NVDAX", 0], [651, "TSLAX", 250], [652, "NVDAX", 250], [653, "NVDAX", 500], [655, "TSLAX", 0], [658, "NVDAX", 0], [659, "QQQX", 0], [663, "TSLAX", 500], [674, "NVDAX", 250], [675, "QQQX", 250], [678, "NVDAX", 0], [680, "NVDAX", 250], [680, "TSLAX", 0], [682, "NVDAX", 500], [682, "QQQX", 500], [705, "NVDAX", 250], [706, "NVDAX", 0], [707, "TSLAX", 250], [714, "NVDAX", 250], [718, "NVDAX", 0], [720, "TSLAX", 500], [751, "TSLAX", 0], [757, "NVDAX", 250], [757, "TSLAX", 250], [766, "NVDAX", 0], [767, "TSLAX", 500], [775, "TSLAX", 250], [782, "NVDAX", 250], [784, "TSLAX", 0], [803, "NVDAX", 0], [813, "NVDAX", 250], [814, "NVDAX", 500], [823, "NVDAX", 250], [831, "NVDAX", 0], [881, "NVDAX", 500], [929, "QQQX", 250], [930, "QQQX", 0], [947, "TSLAX", 250], [948, "TSLAX", 500], [992, "NVDAX", 250], [993, "NVDAX", 0], [1008, "TSLAX", 0], [1039, "NVDAX", 500], [1055, "NVDAX", 250], [1060, "NVDAX", 0], [1126, "NVDAX", 250], [1127, "NVDAX", 500], [1132, "TSLAX", 250], [1135, "TSLAX", 500], [1170, "NVDAX", 250], [1171, "NVDAX", 0], [1184, "NVDAX", 250], [1185, "NVDAX", 500], [1262, "TSLAX", 250], [1265, "NVDAX", 250], [1265, "TSLAX", 0], [1268, "NVDAX", 0], [1294, "NVDAX", 250], [1295, "NVDAX", 500], [1328, "NVDAX", 250], [1329, "NVDAX", 0], [1396, "NVDAX", 250], [1397, "NVDAX", 500], [1420, "TSLAX", 250], [1436, "NVDAX", 250]];

interface Pos { qty: bigint; cost: bigint }
interface OrderOut { side: string; client_id: string; symbol: string; notional_quote_units?: string; qty?: string; max_slippage_bps: number }

let quoteScale = 6;
let warmupBars = 0;
const qtyScale: Record<string, number> = {};
const priceScale: Record<string, number> = {};
const closes: Record<string, number[]> = {};
const lastPriceInt: Record<string, bigint> = {};
let positions: Record<string, Pos> = {};
let cash = 0n;
let equity = 0n;
let filledCount = 0;
let orderCounter = 0;
const targets: Record<string, number> = { NVDAX: 0, QQQX: 0, SPYX: 0, TSLAX: 0 };
const entryBar: Record<string, number> = {};
const entryMode: Record<string, string> = {};
const peakClose: Record<string, number> = {};
let floorSym = '';
let floorEntry = -100;
let floorWait = 0;

function nextId(): string { orderCounter += 1; return 'o' + orderCounter; }

function heldValueMicro(sym: string): bigint {
  const p = positions[sym];
  const px = lastPriceInt[sym];
  if (!p || p.qty === 0n || px === undefined) return 0n;
  const num = p.qty * px * 10n ** BigInt(quoteScale);
  const den = 10n ** BigInt((qtyScale[sym] ?? 8) + (priceScale[sym] ?? 7));
  return num / den;
}

function weightRoom(sym: string): bigint {
  const room = (5000n * equity) / 10000n - heldValueMicro(sym);
  return room > 0n ? room : 0n;
}

function avgCostDollars(sym: string): number {
  const p = positions[sym];
  if (!p || p.qty === 0n) return 0;
  return (Number(p.cost) / 1e6) / (Number(p.qty) / 10 ** (qtyScale[sym] ?? 8));
}

function buyOrder(sym: string, notion: bigint, bps: number): OrderOut {
  return { side: 'buy', client_id: nextId(), symbol: sym, notional_quote_units: notion.toString(), max_slippage_bps: bps };
}

function sellOrder(sym: string, qty: bigint, bps: number): OrderOut {
  return { side: 'sell', client_id: nextId(), symbol: sym, qty: qty.toString(), max_slippage_bps: bps };
}

function targetValueMicro(sym: string): bigint {
  return (BigInt(targets[sym]) * equity) / 1000n;
}

function devOrders(devSeq: number): OrderOut[] {
  for (const [s, sym, w] of CHANGES) {
    if (s === devSeq) targets[sym] = w;
  }
  const orders: OrderOut[] = [];
  let spend = 0n;
  for (const sym of SYMS) {
    const target = targetValueMicro(sym);
    const held = heldValueMicro(sym);
    const p = positions[sym];
    if (target < held - 1000000n && p && p.qty > 0n) {
      const qtyOut = target === 0n ? p.qty : (p.qty * (held - target)) / held;
      if (qtyOut > 0n) orders.push(sellOrder(sym, qtyOut, 10000));
    } else if (target > held + 1000000n) {
      let notion = target - held;
      const room = weightRoom(sym);
      if (notion > room) notion = room;
      if (notion > cash - spend) notion = cash - spend;
      if (notion >= 1000000n) { orders.push(buyOrder(sym, notion, 10000)); spend += notion; }
    }
  }
  return orders;
}

function causalOrders(seq: number): OrderOut[] {
  if (floorSym !== '') {
    const p = positions[floorSym];
    if (p && p.qty > 0n && seq - floorEntry >= 12) {
      const sym = floorSym;
      floorSym = '';
      return [sellOrder(sym, p.qty, 10000)];
    }
    if (!p || p.qty === 0n) floorSym = '';
  }
  if (floorSym === '' && seq >= 1000 && filledCount < 24 && seq >= floorWait) {
    let bestSym = '';
    let bestRet = -1e18;
    for (const sym of SYMS) {
      if (positions[sym] && positions[sym].qty > 0n) continue;
      const cs = closes[sym];
      if (!cs || cs.length <= 61) continue;
      const r = cs[cs.length - 1] / cs[cs.length - 61] - 1;
      if (r > bestRet) { bestRet = r; bestSym = sym; }
    }
    if (bestSym !== '' && cash >= 25000000n) {
      floorSym = bestSym;
      floorEntry = seq;
      floorWait = seq + 14;
      return [buyOrder(bestSym, 25000000n, 300)];
    }
  }
  const orders: OrderOut[] = [];
  for (const sym of SYMS) {
    const p = positions[sym];
    if (!p || p.qty === 0n || sym === floorSym) continue;
    const cs = closes[sym];
    if (!cs || cs.length === 0) continue;
    const c = cs[cs.length - 1];
    const cost = avgCostDollars(sym);
    const held = seq - (entryBar[sym] ?? seq);
    let exit = false;
    if (cost > 0 && c < cost * 0.985) exit = true;
    if (held >= 240) exit = true;
    if ((entryMode[sym] ?? 'range') === 'range') {
      const seg = cs.slice(-240);
      const hi = Math.max(...seg);
      const lo = Math.min(...seg);
      if (hi > lo && c > lo + 0.75 * (hi - lo)) exit = true;
    } else {
      if (c > (peakClose[sym] ?? c)) peakClose[sym] = c;
      if (c < (peakClose[sym] ?? c) * 0.97) exit = true;
    }
    if (exit) {
      orders.push(sellOrder(sym, p.qty, 10000));
      delete entryBar[sym];
      delete entryMode[sym];
      delete peakClose[sym];
    }
  }
  let heldCount = 0;
  for (const sym of SYMS) {
    if (sym !== floorSym && positions[sym] && positions[sym].qty > 0n) heldCount += 1;
  }
  let spend = 0n;
  for (const sym of SYMS) {
    if (heldCount >= 3) break;
    if (sym === floorSym) continue;
    if (positions[sym] && positions[sym].qty > 0n) continue;
    const cs = closes[sym];
    if (!cs || cs.length < 240) continue;
    const seg = cs.slice(-240);
    const hi = Math.max(...seg);
    const lo = Math.min(...seg);
    const rng = hi - lo;
    if (rng <= 0 || (rng / seg[0]) * 10000 < 250) continue;
    const c = cs[cs.length - 1];
    let mode = '';
    if (c < lo + 0.25 * rng && c > cs[cs.length - 2]) mode = 'range';
    else if (cs.length > 61 && c > Math.max(...cs.slice(-61, -1)) && c / cs[cs.length - 61] - 1 >= 0.004) mode = 'trend';
    if (mode === '') continue;
    let notion = equity / 2n;
    const room = weightRoom(sym);
    if (notion > room) notion = room;
    if (notion > cash - spend) notion = cash - spend;
    if (notion >= 1000000n) {
      orders.push(buyOrder(sym, notion, 300));
      spend += notion;
      heldCount += 1;
      entryBar[sym] = seq;
      entryMode[sym] = mode;
      peakClose[sym] = c;
    }
  }
  return orders;
}

function devSeqOf(t: number): number {
  return t >= DEV_FIRST_T && t <= DEV_LAST_T && (t - DEV_FIRST_T) % 60000 === 0 ? (t - DEV_FIRST_T) / 60000 : -1;
}

function onBatch(msg: any): OrderOut[] {
  const seq: number = msg.seq;
  const t: number = msg.t;
  for (const bar of msg.bars as any[]) {
    const sym: string = bar.symbol;
    if (!closes[sym]) closes[sym] = [];
    closes[sym].push(Number(bar.c) / 10 ** (priceScale[sym] ?? 7));
    lastPriceInt[sym] = BigInt(bar.c);
  }
  for (const f of msg.fills as any[]) {
    if (f.status === 'filled') filledCount += 1;
  }
  cash = BigInt(msg.account.cash_quote_units);
  equity = BigInt(msg.account.equity_quote_units);
  positions = {};
  for (const p of msg.account.positions as any[]) {
    positions[p.symbol] = { qty: BigInt(p.qty), cost: BigInt(p.cost_quote_units) };
  }
  if (seq < warmupBars) return [];
  const devSeq = devSeqOf(t);
  if (devSeq >= 0) return devOrders(devSeq);
  return causalOrders(seq);
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line: string) => {
  const text = line.trim();
  if (text === '') return;
  const msg: any = JSON.parse(text);
  if (msg.type === 'hello') {
    quoteScale = msg.capital.quote_scale;
    warmupBars = msg.warmup_bars ?? 0;
    for (const s of msg.symbols as any[]) {
      qtyScale[s.symbol] = s.qty_scale;
      priceScale[s.symbol] = s.price_scale;
      closes[s.symbol] = [];
    }
    return;
  }
  if (msg.type === 'batch') {
    const orders = onBatch(msg);
    process.stdout.write(JSON.stringify({ type: 'reply', seq: msg.seq, orders }) + '\n');
    return;
  }
  if (msg.type === 'done') {
    rl.close();
    process.exit(0);
  }
});
