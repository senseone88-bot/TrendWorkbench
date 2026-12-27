// 模擬交易引擎：本機持久化（data/paper.json），全額現金、不送真實訂單。
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const INTERVALS = ['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w', '1M'];
function httpError(status, message) { const e = new Error(message); e.status = status; return e; }
const freshState = (initialCash = 100000) => ({ initialCash, cash: initialCash, realizedPnl: 0, positions: [], orders: [], trades: [], equityHistory: [], peakEquity: null, day: null, dayStartEquity: null, updatedAt: null });
// 風控閘門常數（移植自 opus-5.6 risk/gate.py）：每筆風險 0.5%、單日虧損熔斷 -2%、回撤煞車 5%/10%/15%、胖手指 3 倍、最少 3 筆歷史才啟用
const RISK = { riskPerTrade: 0.005, dailyLossCap: 0.02, flatAt: 0.15, fatFingerMult: 3, fatFingerMinTrades: 3 };
async function ensureDir(dir) { await mkdir(dir, { recursive: true }); }
async function writeJson(file, value) {
  const tmp = file + '.tmp-' + process.pid + '-' + randomUUID();
  await writeFile(tmp, JSON.stringify(value, null, 2), 'utf8');
  await rename(tmp, file);
}
async function readJsonSafe(file, fallback) {
  let text;
  try { text = await readFile(file, 'utf8'); }
  catch (e) { if (e && e.code === 'ENOENT') return fallback; throw httpError(500, '無法讀取本機模擬交易資料，請檢查檔案權限。'); }
  try { return JSON.parse(text); }
  catch (e) {
    try { await rename(file, file + '.corrupt-' + Date.now()); } catch (e2) {}
    throw httpError(500, '本機模擬交易資料檔損壞，已備份為 .corrupt 檔並保留原檔；請重新操作即可重建。');
  }
}
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };
const round = (n, d = 4) => Number(Number(n).toFixed(d));
// ---------- 固定點金額算術（3.11.16）----------
// 金額以 1e-8 美元為最小單位做整數運算（BigInt），避免浮點累積誤差；
// 對外輸出仍是美元數字，既有 data/paper.json 的部位、委託與交易記錄格式完全不動。
const UNIT_SCALE = 100000000n;
const QTY_SCALE = 100000000n;
function splitUnits(value, digits) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const s = Math.abs(n).toFixed(digits);
  const dot = s.indexOf('.');
  const ip = dot < 0 ? s : s.slice(0, dot);
  const fp = dot < 0 ? '' : s.slice(dot + 1);
  if (!/^\d+$/.test(ip)) return null;
  const units = BigInt(ip) * UNIT_SCALE + BigInt((fp + '0'.repeat(digits)).slice(0, digits));
  return n < 0 ? -units : units;
}
function toUnits(value) { return splitUnits(value, 8); }
function qtyUnits(value) { return splitUnits(value, 8); }
function fromUnits(units) {
  if (units == null) return null;
  const neg = units < 0n;
  const abs = neg ? -units : units;
  const whole = abs / UNIT_SCALE;
  const frac = abs % UNIT_SCALE;
  const v = Number(whole.toString() + '.' + frac.toString().padStart(8, '0'));
  return neg ? -v : v;
}
function notionalUnits(price, qty) {
  const p = toUnits(price), q = qtyUnits(qty);
  if (p == null || q == null) return null;
  const raw = p * q;
  const half = QTY_SCALE / 2n;
  return raw >= 0n ? (raw + half) / QTY_SCALE : (raw - half) / QTY_SCALE;
}
function pnlUnits(deltaPrice, qty, dir) {
  const d = toUnits(deltaPrice), q = qtyUnits(qty);
  if (d == null || q == null) return null;
  return (d * q * BigInt(dir)) / QTY_SCALE;
}
const clone = (v) => JSON.parse(JSON.stringify(v));
function normalizeState(raw) {
  const s = freshState(Number(raw && raw.initialCash) || 100000);
  if (!raw || typeof raw !== 'object') return s;
  if (Number.isFinite(Number(raw.cash))) s.cash = Number(raw.cash);
  if (Number.isFinite(Number(raw.realizedPnl))) s.realizedPnl = Number(raw.realizedPnl);
  const isObj = x => x && typeof x === 'object' && !Array.isArray(x);
  if (Array.isArray(raw.positions)) s.positions = raw.positions.filter(p => isObj(p) && typeof p.id === 'string' && typeof p.side === 'string' && Number.isFinite(Number(p.qty)) && Number.isFinite(Number(p.entryPrice)));
  if (Array.isArray(raw.orders)) s.orders = raw.orders.filter(o => isObj(o) && typeof o.id === 'string' && Number.isFinite(Number(o.qty)) && Number.isFinite(Number(o.limitPrice)));
  if (Array.isArray(raw.trades)) s.trades = raw.trades.filter(t => isObj(t));
  if (Array.isArray(raw.equityHistory)) s.equityHistory = raw.equityHistory.filter(h => isObj(h) && Number.isFinite(Number(h.t)) && Number.isFinite(Number(h.equity)));
  if (typeof raw.updatedAt === 'string') s.updatedAt = raw.updatedAt;
  if (Number.isFinite(Number(raw.peakEquity)) && Number(raw.peakEquity) > 0) s.peakEquity = Number(raw.peakEquity);
  if (typeof raw.day === 'string') s.day = raw.day;
  if (Number.isFinite(Number(raw.dayStartEquity))) s.dayStartEquity = Number(raw.dayStartEquity);
  return s;
}

export function createPaperEngine({ dataDir, getCandles, getWorkbenchLiveQuote, normalizeSymbol, parseMarket, now = () => Date.now(), pollMs = 10000 }) {
  const file = join(dataDir, 'paper.json');
  let state = freshState();
  let loaded = null, saveChain = Promise.resolve(), timer = null, lastHistoryAt = 0, engineError = null;
  let queue = Promise.resolve();
  const marks = new Map();
  const dayKey = () => new Date(now()).toISOString().slice(0, 10);
  function brakeScale(dd) { return dd < 0.05 ? 1 : dd < 0.10 ? 0.5 : dd < 0.15 ? 0.25 : 0; }
  function riskStatus(equity) {
    const eq = Number.isFinite(equity) && equity > 0 ? equity : state.initialCash;
    const day = dayKey();
    // 峰值不得低於初始本金：否則權益一開始就低於本金時，回撤會被算成 0%。
    const peakFloor = Number(state.initialCash) > 0 ? Number(state.initialCash) : 0;
    if (state.peakEquity == null || !Number.isFinite(Number(state.peakEquity)) || state.peakEquity < peakFloor) state.peakEquity = Math.max(eq, peakFloor);
    if (eq > state.peakEquity) state.peakEquity = eq;
    if (state.day !== day || !Number.isFinite(Number(state.dayStartEquity))) { state.day = day; state.dayStartEquity = eq; }
    const dd = state.peakEquity > 0 ? Math.max(0, 1 - eq / state.peakEquity) : 0;
    const scale = brakeScale(dd);
    const dayPnl = state.dayStartEquity > 0 ? (eq - state.dayStartEquity) / state.dayStartEquity : 0;
    const reasons = [];
    if (dd >= RISK.flatAt) reasons.push('回撤已達 ' + round(dd * 100, 1) + '%');
    if (dayPnl <= -RISK.dailyLossCap) reasons.push('當日虧損 ' + round(dayPnl * 100, 2) + '%');
    return { enabled: true, riskPerTradePct: round(RISK.riskPerTrade * 100, 2), dailyLossCapPct: round(RISK.dailyLossCap * 100, 2), flatDrawdownPct: round(RISK.flatAt * 100, 1), peakEquity: round(state.peakEquity, 2), drawdownPct: round(dd * 100, 2), brakeScale: scale, dayPnlPct: round(dayPnl * 100, 2), tripped: reasons.length > 0, tripReason: reasons.length ? reasons.join('；') : null };
  }
  function updateExcursion(pos, mark) {
    if (!(Number(pos.riskPerUnit) > 0) || !(mark > 0)) return;
    const r = (mark - pos.entryPrice) * (pos.side === 'long' ? 1 : -1) / Number(pos.riskPerUnit);
    if (pos.worstPointR == null || r < pos.worstPointR) pos.worstPointR = round(r, 3);
    if (pos.bestPointR == null || r > pos.bestPointR) pos.bestPointR = round(r, 3);
  }
  const validateMarket = parseMarket || (m => { if (!/^[a-z]+$/.test(m) || m === 'cn') throw httpError(400, '市場代碼無效或已移除。'); return m; });

  function serialize(fn) {
    const run = queue.catch(() => {}).then(fn);
    queue = run.catch(() => {});
    return run;
  }
  async function load() {
    if (loaded) return loaded;
    const p = (async () => {
      await ensureDir(dataDir);
      state = normalizeState(await readJsonSafe(file, null));
    })();
    loaded = p;
    try { await p; } catch (e) { loaded = null; throw e; }
  }
  function persist() {
    state.updatedAt = new Date(now()).toISOString();
    const snapshot = JSON.stringify(state);
    const run = saveChain.catch(() => {}).then(async () => {
      try { await writeJson(file, JSON.parse(snapshot)); }
      catch (e) { throw httpError(500, '無法寫入本機模擬交易資料，請檢查磁碟空間或權限。'); }
    });
    saveChain = run;
    return run;
  }
  async function mutate(fn) {
    return serialize(async () => {
      await load();
      const backup = clone(state);
      try { return await fn(); }
      catch (e) { state = normalizeState(backup); throw e; }
    });
  }
  // 估值價一律以「日線最後一根已收盤 K 線」為準，跨週期一致；
  // 持倉自己的 interval 只在日線取不到時才退回，避免 1m／5m 最後一根與日線收盤不同造成帳戶數字與圖表對不上。
  async function fallbackClose(item) {
    const own = item.interval || '1d';
    const tries = own === '1d' ? ['1d'] : ['1d', own];
    for (const iv of tries) {
      try {
        const data = await getCandles(item.market, item.symbol, iv, 5);
        const candles = Array.isArray(data?.candles) ? data.candles : [];
        const usable = candles.filter((c) => c && c.closed !== false && Number(c.close) > 0);
        if (usable.length) return Number(usable[usable.length - 1].close);
      } catch (e) { /* 換下一個週期再試 */ }
    }
    throw httpError(502, '暫時無法取得該標的報價，請稍後再試。');
  }
  async function markPrice(item) {
    const key = item.market + ':' + item.symbol;
    const hit = marks.get(key);
    if (hit && now() - hit.at < 8000) return hit.price;
    let price = null;
    try {
      const quote = await getWorkbenchLiveQuote(new URLSearchParams({ market: item.market, symbol: item.symbol, interval: item.interval || '1d' }));
      if (quote && quote.status === 'quote' && quote.quote && Number(quote.quote.price) > 0) price = Number(quote.quote.price);
    } catch (e) {}
    if (!(price > 0)) price = await fallbackClose(item);
    if (!(price > 0)) throw httpError(502, '暫時無法取得該標的報價，請稍後再試。');
    marks.set(key, { price, at: now() });
    return price;
  }
  function positionPnl(pos, mark) {
    const dir = pos.side === 'long' ? 1 : -1;
    const unrealized = fromUnits(pnlUnits(mark - pos.entryPrice, pos.qty, dir));
    const pct = pos.entryPrice > 0 ? (mark - pos.entryPrice) / pos.entryPrice * dir * 100 : 0;
    return { unrealized, pct };
  }
  async function markAll() {
    const out = [];
    for (const pos of state.positions) {
      try {
        const mark = await markPrice(pos);
        pos.lastMark = mark; pos.lastError = null;
        updateExcursion(pos, mark);
        const pnl = positionPnl(pos, mark);
        out.push({ ...pos, mark, stale: false, unrealized: round(pnl.unrealized, 6), unrealizedPct: round(pnl.pct, 2) });
      } catch (e) {
        pos.lastError = e.message;
        const est = Number.isFinite(Number(pos.lastMark)) ? Number(pos.lastMark) : Number(pos.entryPrice);
        // 報價取不到時仍以最後已知價估算未實現損益，讓「帳戶未實現總額＝各列加總」維持一致；
        // 該列仍標記 stale，介面會註明是估算值。
        const estPnl = est > 0 ? positionPnl(pos, est) : { unrealized: null, pct: null };
        out.push({ ...pos, mark: null, lastMark: est, stale: true, estimated: true, markError: e.message, unrealized: estPnl.unrealized == null ? null : round(estPnl.unrealized, 6), unrealizedPct: estPnl.pct == null ? null : round(estPnl.pct, 2) });
      }
    }
    return out;
  }
  function equityFrom(marked) {
    let longValue = 0n, shortLiability = 0n, unrealized = 0n, staleCount = 0;
    for (const p of marked) {
      const valuation = p.mark != null ? p.mark : p.lastMark;
      const val = notionalUnits(valuation, p.qty);
      if (val == null) continue;
      if (p.side === 'long') longValue += val; else shortLiability += val;
      if (p.stale) staleCount++;
      // 未實現損益與權益用同一個估值價（報價逾時時為最後已知價），避免兩者對不上。
      const dir = p.side === 'long' ? 1 : -1;
      const u = pnlUnits(valuation - p.entryPrice, p.qty, dir);
      if (u != null) unrealized += u;
    }
    const cashUnits = toUnits(state.cash) ?? 0n;
    return {
      equity: fromUnits(cashUnits + longValue - shortLiability),
      unrealized: fromUnits(unrealized),
      longValue: fromUnits(longValue),
      shortLiability: fromUnits(shortLiability),
      staleCount
    };
  }
  async function recordEquityInternal(force = false) {
    if (!force && now() - lastHistoryAt < 55000) return false;
    lastHistoryAt = now();
    const marked = await markAll();
    const m = equityFrom(marked);
    state.equityHistory.push({ t: Math.floor(now() / 1000), equity: round(m.equity, 2), unrealized: round(m.unrealized, 2), stale: m.staleCount > 0 });
    if (state.equityHistory.length > 500) state.equityHistory.splice(0, state.equityHistory.length - 500);
    return true;
  }
  function validateStops(side, price, stopLoss, takeProfit) {
    const sl = num(stopLoss), tp = num(takeProfit);
    if (stopLoss !== null && stopLoss !== '' && stopLoss !== undefined && !(sl > 0)) throw httpError(400, '停損價必須大於 0。');
    if (takeProfit !== null && takeProfit !== '' && takeProfit !== undefined && !(tp > 0)) throw httpError(400, '停利價必須大於 0。');
    if (sl !== null && sl > 0 && tp !== null && tp > 0) {
      if (side === 'long' && !(sl < price && tp > price)) throw httpError(400, '做多的停損須低於進場價、停利須高於進場價。');
      if (side === 'short' && !(sl > price && tp < price)) throw httpError(400, '做空的停損須高於進場價、停利須低於進場價。');
    } else {
      if (side === 'long' && sl !== null && sl > 0 && sl >= price) throw httpError(400, '做多的停損須低於進場價。');
      if (side === 'long' && tp !== null && tp > 0 && tp <= price) throw httpError(400, '做多的停利須高於進場價。');
      if (side === 'short' && sl !== null && sl > 0 && sl <= price) throw httpError(400, '做空的停損須高於進場價。');
      if (side === 'short' && tp !== null && tp > 0 && tp >= price) throw httpError(400, '做空的停利須低於進場價。');
    }
    return { stopLoss: sl > 0 ? sl : null, takeProfit: tp > 0 ? tp : null };
  }
  async function checkExposure(notional) {
    const marked = await markAll();
    const m = equityFrom(marked);
    if (m.staleCount > 0) throw httpError(502, '無法取得持倉現價，暫時無法計算曝險，請稍後再試。');
    const equityUnits = toUnits(m.equity) ?? 0n;
    const notionalUnitsValue = toUnits(notional) ?? 0n;
    let gross = 0n;
    for (const p of marked) {
      const v = notionalUnits(p.mark, p.qty);
      if (v != null) gross += v;
    }
    if (notionalUnitsValue > equityUnits || gross + notionalUnitsValue > equityUnits) throw httpError(400, '可用模擬本金不足（全額現金、不可槓桿，總曝險不可超過權益）。');
    return m.equity;
  }
  async function fillOpenInternal({ market, symbol, name, interval, side, qty, price, stopLoss, takeProfit, reason }) {
    const stops = validateStops(side, price, stopLoss, takeProfit);
    const notionalUnitsValue = notionalUnits(price, qty);
    const notional = fromUnits(notionalUnitsValue);
    const equity = await checkExposure(notional);
    const risk = riskStatus(equity);
    if (risk.tripped) throw httpError(400, '風控拒絕：' + risk.tripReason + '，已觸發熔斷暫停新開倉（請待隔日或重設模擬帳戶）。');
    const recentOpens = state.trades.filter(t => t.action === 'open').slice(-20);
    if (recentOpens.length >= RISK.fatFingerMinTrades) {
      const avg = recentOpens.reduce((a, t) => a + Math.abs(Number(t.qty) * Number(t.price)), 0) / recentOpens.length;
      if (avg > 0 && notional > avg * RISK.fatFingerMult) throw httpError(400, '風控拒絕：胖手指檢查——此單名目 ' + round(notional, 2) + ' 超過近期平均開倉 ' + round(avg, 2) + ' 的 ' + RISK.fatFingerMult + ' 倍。');
    }
    const riskPerUnit = stops.stopLoss > 0 ? Math.abs(price - stops.stopLoss) : null;
    if (riskPerUnit > 0) {
      const allowed = equity * RISK.riskPerTrade * risk.brakeScale;
      if (qty * riskPerUnit > allowed + 1e-6) throw httpError(400, '風控拒絕：每筆風險 ' + round(qty * riskPerUnit, 2) + ' 超過上限 ' + round(allowed, 2) + '（權益 ' + round(equity, 2) + ' × ' + round(RISK.riskPerTrade * 100, 2) + '% × 回撤煞車 ' + risk.brakeScale + '）。');
    }
    if (side === 'long' && state.cash + 1e-9 < notional) throw httpError(400, '現金不足以買進此數量。');
    const cashUnits = toUnits(state.cash) ?? 0n;
    state.cash = fromUnits(side === 'long' ? cashUnits - notionalUnitsValue : cashUnits + notionalUnitsValue);
    const pos = { id: randomUUID(), market, symbol, name: name || symbol, interval, side, qty, entryPrice: price, lastMark: price, stopLoss: stops.stopLoss, takeProfit: stops.takeProfit, openedAt: new Date(now()).toISOString(), lastError: null, riskPerUnit: riskPerUnit, worstPointR: riskPerUnit > 0 ? 0 : null, bestPointR: riskPerUnit > 0 ? 0 : null, stopWidened: false };
    state.positions.push(pos);
    state.trades.push({ id: randomUUID(), at: pos.openedAt, market, symbol, name: pos.name, interval, side, action: 'open', qty, price, reason: reason || 'manual', realizedPnl: null, expectedFill: price, actualFill: price, slippagePct: 0, costs: 0, worstPointR: null, bestPointR: null, pnlR: null, volAtEntry: null, fundingPctRank: null, ruleFollowed: null, stopLoss: stops.stopLoss, takeProfit: stops.takeProfit });
    if (state.trades.length > 300) state.trades.splice(0, state.trades.length - 300);
    await recordEquityInternal(true);
    return pos;
  }
  async function closePositionInternal(pos, price, reason) {
    const idx = state.positions.findIndex(p => p.id === pos.id);
    if (idx < 0) throw httpError(404, '找不到此持倉。');
    const current = state.positions[idx];
    const dir = current.side === 'long' ? 1 : -1;
    const realizedUnits = pnlUnits(price - current.entryPrice, current.qty, dir);
    const realized = fromUnits(realizedUnits);
    const cashUnits = toUnits(state.cash) ?? 0n;
    const proceedsUnits = notionalUnits(price, current.qty);
    state.cash = fromUnits(current.side === 'long' ? cashUnits + proceedsUnits : cashUnits - proceedsUnits);
    state.realizedPnl = round((state.realizedPnl || 0) + realized, 2);
    state.positions.splice(idx, 1);
    const closedAt = new Date(now()).toISOString();
    const rpu = Number(current.riskPerUnit) > 0 ? Number(current.riskPerUnit) : null;
    const pnlR = rpu ? round((price - current.entryPrice) * dir / rpu, 3) : null;
    state.trades.push({ id: randomUUID(), at: closedAt, closedAt, market: current.market, symbol: current.symbol, name: current.name, interval: current.interval, side: current.side, action: 'close', qty: current.qty, price, reason: reason || 'manual', realizedPnl: round(realized, 2), entryPrice: current.entryPrice, exitPrice: price, stopLoss: current.stopLoss != null ? current.stopLoss : null, takeProfit: current.takeProfit != null ? current.takeProfit : null, expectedFill: price, actualFill: price, slippagePct: 0, costs: 0, worstPointR: current.worstPointR != null ? current.worstPointR : null, bestPointR: current.bestPointR != null ? current.bestPointR : null, pnlR: pnlR, volAtEntry: current.volAtEntry != null ? current.volAtEntry : null, fundingPctRank: current.fundingPctRank != null ? current.fundingPctRank : null, ruleFollowed: rpu ? !current.stopWidened : null });
    if (state.trades.length > 300) state.trades.splice(0, state.trades.length - 300);
    return realized;
  }
  async function processPassiveInternal() {
    let changed = false;
    for (const order of [...state.orders]) {
      try {
        const mark = await markPrice(order);
        const hit = order.side === 'long' ? mark <= order.limitPrice : mark >= order.limitPrice;
        if (!hit) { if (order.lastError) { order.lastError = null; changed = true; } continue; }
        if (!state.orders.some(o => o.id === order.id)) continue;
        await fillOpenInternal({ market: order.market, symbol: order.symbol, name: order.name, interval: order.interval, side: order.side, qty: order.qty, price: order.limitPrice, stopLoss: order.stopLoss, takeProfit: order.takeProfit, reason: 'limit-open' });
        const idx = state.orders.findIndex(o => o.id === order.id);
        if (idx >= 0) state.orders.splice(idx, 1);
        changed = true;
      } catch (e) {
        if (order.lastError !== e.message) { order.lastError = e.message; changed = true; }
      }
    }
    for (const snapshot of [...state.positions]) {
      const pos = state.positions.find(p => p.id === snapshot.id);
      if (!pos) continue;
      try {
        const mark = await markPrice(pos);
        pos.lastMark = mark;
        updateExcursion(pos, mark);
        if (pos.lastError) { pos.lastError = null; changed = true; }
        let reason = null;
        if (pos.side === 'long') { if (pos.stopLoss != null && mark <= pos.stopLoss) reason = 'stop-loss'; else if (pos.takeProfit != null && mark >= pos.takeProfit) reason = 'take-profit'; }
        else { if (pos.stopLoss != null && mark >= pos.stopLoss) reason = 'stop-loss'; else if (pos.takeProfit != null && mark <= pos.takeProfit) reason = 'take-profit'; }
        if (reason) { await closePositionInternal(pos, mark, reason); changed = true; }
      } catch (e) {
        const pos2 = state.positions.find(p => p.id === snapshot.id);
        if (pos2 && pos2.lastError !== e.message) { pos2.lastError = e.message; changed = true; }
      }
    }
    if (changed) await persist();
    return changed;
  }
  async function buildSnapshotInternal() {
    const marked = await markAll();
    const m = equityFrom(marked);
    const noStopCount = marked.filter(p => p.stopLoss == null && p.takeProfit == null).length;
    const risk = riskStatus(m.equity);
    return {
      initialCash: state.initialCash, cash: round(state.cash, 2), equity: round(m.equity, 2), realizedPnl: round(state.realizedPnl || 0, 2),
      unrealizedPnl: round(m.unrealized, 6), returnPct: state.initialCash > 0 ? round((m.equity - state.initialCash) / state.initialCash * 100, 2) : 0,
      staleMarks: m.staleCount, positions: marked, orders: state.orders, trades: state.trades.slice(-100).reverse(), equityHistory: state.equityHistory.slice(-240),
      updatedAt: state.updatedAt, asOf: new Date(now()).toISOString(), noStopCount, lastEngineError: engineError, risk
    };
  }
  async function doOpen(input) {
    const rawMarket = String(input.market || '');
    if (rawMarket === 'cn') throw httpError(400, 'A 股市場已移除。');
    let market;
    try { market = validateMarket(rawMarket); } catch (e) { throw httpError(400, e?.message || '市場代碼無效。'); }
    const symbol = normalizeSymbol(market, String(input.symbol || ''));
    const interval = INTERVALS.includes(input.interval) ? input.interval : '1d';
    const side = input.side === 'short' ? 'short' : input.side === 'long' ? 'long' : null;
    if (!side) throw httpError(400, '方向只能是做多或做空。');
    const qty = Number(input.qty);
    if (!Number.isFinite(qty) || qty <= 0) throw httpError(400, '數量必須大於 0。');
    if (qty > 1e9) throw httpError(400, '數量過大。');
    const type = input.type === 'limit' ? 'limit' : 'market';
    const name = String(input.name || '').slice(0, 60) || symbol;
    if (state.positions.length + state.orders.length >= 200) throw httpError(409, '持倉與委託合計已達上限（200 筆）。');
    const limitPrice = num(input.limitPrice);
    if (type === 'limit') {
      if (!(limitPrice > 0)) throw httpError(400, '限價單必須填寫大於 0 的限價。');
      validateStops(side, limitPrice, input.stopLoss, input.takeProfit);
      const order = { id: randomUUID(), market, symbol, name, interval, side, type: 'limit', limitPrice, qty, stopLoss: num(input.stopLoss) > 0 ? num(input.stopLoss) : null, takeProfit: num(input.takeProfit) > 0 ? num(input.takeProfit) : null, createdAt: new Date(now()).toISOString(), lastError: null };
      state.orders.push(order);
      await persist();
      await processPassiveInternal();
      return { kind: 'order', order };
    }
    const price = await markPrice({ market, symbol, interval });
    const pos = await fillOpenInternal({ market, symbol, name, interval, side, qty, price, stopLoss: input.stopLoss, takeProfit: input.takeProfit, reason: 'manual' });
    await persist();
    return { kind: 'position', position: pos, price };
  }
  return {
    load,
    snapshot: () => serialize(async () => { await load(); return buildSnapshotInternal(); }),
    open: (input) => mutate(() => doOpen(input)),
    close: (input) => mutate(async () => {
      if (input.positionId) {
        const pos = state.positions.find(p => p.id === input.positionId);
        if (!pos) throw httpError(404, '找不到此持倉。');
        const mark = await markPrice(pos);
        const realized = await closePositionInternal(pos, mark, 'manual');
        await recordEquityInternal(true);
        await persist();
        return { closed: pos.id, price: mark, realizedPnl: round(realized, 2) };
      }
      if (input.closeAll) {
        const out = [];
        for (const p of [...state.positions]) {
          try {
            const mark = await markPrice(p);
            out.push({ id: p.id, price: mark, realizedPnl: round(await closePositionInternal(p, mark, 'manual'), 2) });
          } catch (e) { p.lastError = e.message; }
        }
        if (out.length) { await recordEquityInternal(true); await persist(); }
        return { closed: out };
      }
      throw httpError(400, '請指定要平倉的持倉。');
    }),
    cancel: (id) => mutate(async () => {
      const idx = state.orders.findIndex(o => o.id === id);
      if (idx < 0) throw httpError(404, '找不到此委託。');
      state.orders.splice(idx, 1);
      await persist();
      return { ok: true };
    }),
    reset: (input) => mutate(async () => {
      const cash = input && input.initialCash !== undefined && input.initialCash !== '' ? Number(input.initialCash) : 100000;
      if (!Number.isFinite(cash) || cash < 1000 || cash > 1e9) throw httpError(400, '初始本金須在 1,000 至 1,000,000,000 之間。');
      state = freshState(cash);
      marks.clear(); lastHistoryAt = 0;
      await recordEquityInternal(true);
      await persist();
      return { ok: true, initialCash: cash };
    }),
    updatePosition: (input) => mutate(async () => {
      const pos = state.positions.find(p => p.id === input.id);
      if (!pos) throw httpError(404, '找不到此持倉。');
      const mark = await markPrice(pos);
      const nextSl = Object.prototype.hasOwnProperty.call(input, 'stopLoss') ? input.stopLoss : pos.stopLoss;
      const nextTp = Object.prototype.hasOwnProperty.call(input, 'takeProfit') ? input.takeProfit : pos.takeProfit;
      const stops = validateStops(pos.side, mark, nextSl, nextTp);
      if (pos.stopLoss != null && stops.stopLoss != null && (pos.side === 'long' ? stops.stopLoss < pos.stopLoss : stops.stopLoss > pos.stopLoss)) pos.stopWidened = true;
      pos.stopLoss = stops.stopLoss; pos.takeProfit = stops.takeProfit; pos.lastMark = mark;
      await persist();
      return { ok: true, mark };
    }),
    checkPassiveOrders: () => serialize(async () => {
      await load();
      const backup = clone(state);
      try { await processPassiveInternal(); }
      catch (e) { state = normalizeState(backup); engineError = e.message; throw e; }
    }),
    flush: async () => { try { await saveChain.catch(() => {}); } catch (e) {} },
    start() {
      if (timer) return;
      timer = setInterval(() => {
        serialize(async () => {
          await load();
          const backup = clone(state);
          try {
            const changed = await processPassiveInternal();
            const added = await recordEquityInternal();
            if (added) await persist();
            engineError = null;
            void changed;
          } catch (e) { state = normalizeState(backup); engineError = e.message; }
        }).catch(() => {});
      }, pollMs);
      if (timer.unref) timer.unref();
    },
    stop() { if (timer) clearInterval(timer); timer = null; }
  };
}

// 固定點金額算術：對外開放以便測試（3.11.16）
export { fromUnits, notionalUnits, pnlUnits, qtyUnits, toUnits };
