// 警示引擎：本機持久化（data/alerts.json、data/notify.json）＋背景輪詢＋選填 Telegram。
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const INTERVALS = ['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w', '1M'];
const LEFT_TYPES = ['price', 'rsi', 'ema', 'sma'];
const RIGHT_TYPES = ['value', 'rsi', 'ema', 'sma'];
const OPS = ['cross_above', 'cross_below', 'greater', 'less'];
const OP_LABEL = { cross_above: '上穿', cross_below: '下穿', greater: '大於', less: '小於' };
// 畫線警示（3.11.16）：把使用者畫的線直接變成可執行條件。
// kind 為 horizontal／trendline／ray 時，geometry 帶線的起點與終點（價格與 UTC 秒）。
const DRAW_KINDS = ['horizontal', 'trendline', 'ray'];
const DRAW_KIND_LABEL = { horizontal: '水平線', trendline: '趨勢線', ray: '射線' };
const DRAW_COOLDOWN_MS = 30000;
// 盤中即時報價的基準有效期：超過這個時間（休市再開、程式重啟）就重新佈防，
// 避免拿休市前的舊價格和新價格比對而誤判成穿越。
const LIVE_STALE_MS = 120000;
function httpError(status, message) { const e = new Error(message); e.status = status; return e; }
async function ensureDir(dir) { await mkdir(dir, { recursive: true }); }
async function writeJson(file, value) {
  const tmp = file + '.tmp-' + process.pid + '-' + randomUUID();
  await writeFile(tmp, JSON.stringify(value, null, 2), 'utf8');
  await rename(tmp, file);
}
async function readJsonSafe(file, fallback) {
  let text;
  try { text = await readFile(file, 'utf8'); }
  catch (e) { if (e && e.code === 'ENOENT') return { value: fallback, exists: false }; throw httpError(500, '無法讀取本機警示資料，請檢查檔案權限。'); }
  try { return { value: JSON.parse(text), exists: true }; }
  catch (e) {
    try { await rename(file, file + '.corrupt-' + Date.now()); } catch (e2) {}
    throw httpError(500, '本機警示資料檔損壞，已備份為 .corrupt 檔並保留原檔；請重新操作即可重建。');
  }
}

export function sma(values, period) {
  const out = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}
export function ema(values, period) {
  const out = new Array(values.length).fill(null);
  if (values.length < period) return out;
  const k = 2 / (period + 1);
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  out[period - 1] = sum / period;
  for (let i = period; i < values.length; i++) out[i] = out[i - 1] + (values[i] - out[i - 1]) * k;
  return out;
}
export function rsi(values, period) {
  const out = new Array(values.length).fill(null);
  if (values.length <= period) return out;
  let gain = 0, loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = values[i] - values[i - 1];
    if (d >= 0) gain += d; else loss -= d;
  }
  let avgGain = gain / period, avgLoss = loss / period;
  out[period] = avgLoss === 0 ? (avgGain === 0 ? 50 : 100) : 100 - 100 / (1 + avgGain / avgLoss);
  for (let i = period + 1; i < values.length; i++) {
    const d = values[i] - values[i - 1];
    const g = d > 0 ? d : 0, l = d < 0 ? -d : 0;
    avgGain = (avgGain * (period - 1) + g) / period;
    avgLoss = (avgLoss * (period - 1) + l) / period;
    out[i] = avgLoss === 0 ? (avgGain === 0 ? 50 : 100) : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}
function seriesFor(type, period, closes) {
  if (type === 'price') return closes;
  if (type === 'rsi') return rsi(closes, period || 14);
  if (type === 'ema') return ema(closes, period || 20);
  if (type === 'sma') return sma(closes, period || 20);
  return null;
}
function sideValue(side, closes, index) {
  if (side.type === 'value') return side.value;
  const series = seriesFor(side.type, side.period, closes);
  return series ? series[index] : null;
}
export function evaluateAlert(alert, candles) {
  if (!Array.isArray(candles) || candles.length < 2) return null;
  const closes = candles.map(c => Number(c.close));
  if (!closes.every(Number.isFinite)) return null;
  const i = closes.length - 1;
  const l1 = sideValue(alert.left, closes, i), l0 = sideValue(alert.left, closes, i - 1);
  const r1 = sideValue(alert.right, closes, i), r0 = sideValue(alert.right, closes, i - 1);
  if (![l1, l0, r1, r0].every(Number.isFinite)) return null;
  let hit = false;
  if (alert.op === 'cross_above') hit = l0 <= r0 && l1 > r1;
  else if (alert.op === 'cross_below') hit = l0 >= r0 && l1 < r1;
  else if (alert.op === 'greater') hit = l1 > r1 && !(l0 > r0);
  else if (alert.op === 'less') hit = l1 < r1 && !(l0 < r0);
  if (!hit) return null;
  return { barTime: Number(candles[i].time), close: closes[i], left: l1, right: r1 };
}
function fmt(n) { return Number.isFinite(n) ? (Math.abs(n) >= 1000 ? n.toLocaleString('en-US', { maximumFractionDigits: 2 }) : String(Number(n.toPrecision(7)))) : '—'; }
function describe(alert) {
  if (isDrawingAlert(alert)) return describeDrawing(alert);
  const side = s => s.type === 'value' ? fmt(s.value) : (s.type === 'price' ? '價格' : s.type.toUpperCase() + '(' + (s.period || 14) + ')');
  return side(alert.left) + ' ' + (OP_LABEL[alert.op] || alert.op) + ' ' + side(alert.right);
}
export function isDrawingAlert(alert) { return !!(alert && DRAW_KINDS.includes(String(alert.kind || ''))); }
function stamp(t) {
  if (!Number.isFinite(Number(t))) return '—';
  return new Date(Number(t) * 1000).toISOString().slice(0, 16).replace('T', ' ');
}
function describeDrawing(alert) {
  const g = (alert && alert.geometry) || {};
  const label = DRAW_KIND_LABEL[alert && alert.kind] || String((alert && alert.kind) || '畫線');
  if (alert && alert.kind === 'horizontal') return label + ' ' + fmt(Number(g.p1));
  return label + ' ' + fmt(Number(g.p1)) + ' → ' + fmt(Number(g.p2)) + '（' + stamp(g.t1) + ' → ' + stamp(g.t2) + '）';
}
// 線在指定時間的價格：水平線為固定價；趨勢線為兩點連線（含外推）；射線只往 t1 之後延伸
export function linePriceAt(alert, time) {
  if (!isDrawingAlert(alert)) return null;
  const g = alert.geometry || {};
  const p1 = Number(g.p1), t1 = Number(g.t1), p2 = Number(g.p2), t2 = Number(g.t2);
  if (!Number.isFinite(p1) || !Number.isFinite(t1)) return null;
  if (alert.kind === 'horizontal') return p1;
  if (!Number.isFinite(p2) || !Number.isFinite(t2) || t2 === t1) return null;
  if (alert.kind === 'ray' && Number(time) < t1) return null;
  return p1 + (p2 - p1) * (Number(time) - t1) / (t2 - t1);
}
// 畫線警示判定：samples 為依時間排列的價格點（逐筆成交或已收盤 K 線收盤價）
export function evaluateDrawingAlert(alert, samples) {
  if (!isDrawingAlert(alert) || !Array.isArray(samples) || samples.length < 2) return null;
  const pts = samples
    .filter(s => s && Number.isFinite(Number(s.time)) && Number.isFinite(Number(s.price)))
    .map(s => ({ time: Number(s.time), price: Number(s.price) }));
  if (pts.length < 2) return null;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const la = linePriceAt(alert, a.time), lb = linePriceAt(alert, b.time);
    if (la == null || lb == null) continue;
    const hit = alert.op === 'cross_below' ? (a.price >= la && b.price < lb) : (a.price <= la && b.price > lb);
    if (hit) return { barTime: b.time, close: b.price, left: lb, right: b.price, linePrice: lb };
  }
  return null;
}
function cleanDrawingGeometry(raw, kind) {
  const g = raw && typeof raw === 'object' ? raw : {};
  const p1 = Number(g.p1), t1 = Number(g.t1);
  if (!Number.isFinite(p1) || !(p1 > 0)) throw httpError(400, '畫線警示的參考價必須大於 0。');
  if (!Number.isFinite(t1) || !(t1 > 0)) throw httpError(400, '畫線警示的時間無效。');
  if (kind === 'horizontal') return { p1, t1, p2: null, t2: null };
  const p2 = Number(g.p2), t2 = Number(g.t2);
  if (!Number.isFinite(p2) || !(p2 > 0)) throw httpError(400, '畫線警示的終點價格必須大於 0。');
  if (!Number.isFinite(t2) || !(t2 > t1)) throw httpError(400, '畫線警示的終點時間必須晚於起點。');
  return { p1, t1, p2, t2 };
}
function cleanSpec(raw, allowValue) {
  const type = String(raw?.type || '').toLowerCase();
  if (type === 'value') {
    if (!allowValue) throw httpError(400, '左側運算元不可為數值。');
    if (raw.value === '' || raw.value === null || raw.value === undefined) throw httpError(400, '比較數值不可為空。');
    const value = Number(raw.value);
    if (!Number.isFinite(value)) throw httpError(400, '比較數值無效。');
    return { type, value };
  }
  if (!(allowValue ? RIGHT_TYPES : LEFT_TYPES).includes(type)) throw httpError(400, '不支援的運算元。');
  const period = type === 'price' ? null : Math.round(Number(raw.period));
  if (type !== 'price' && (!Number.isInteger(period) || period < 2 || period > 200)) throw httpError(400, '指標週期須為 2–200。');
  return type === 'price' ? { type } : { type, period };
}
function normalizeAlertsState(raw) {
  const out = { alerts: [], events: [], lastSeq: 0 };
  if (!raw || typeof raw !== 'object') return out;
  if (Array.isArray(raw.alerts)) out.alerts = raw.alerts.filter(a => a && typeof a === 'object' && typeof a.id === 'string');
  if (Array.isArray(raw.events)) out.events = raw.events.filter(e => e && typeof e === 'object');
  if (Number.isSafeInteger(raw.lastSeq) && raw.lastSeq >= 0) out.lastSeq = raw.lastSeq;
  return out;
}
function normalizeNotify(raw) {
  const out = { telegramToken: '', telegramChatId: '' };
  if (!raw || typeof raw !== 'object') return out;
  if (typeof raw.telegramToken === 'string') out.telegramToken = raw.telegramToken;
  if (typeof raw.telegramChatId === 'string' || typeof raw.telegramChatId === 'number') out.telegramChatId = String(raw.telegramChatId);
  return out;
}

export function createAlertEngine({ dataDir, getCandles, getTick = null, getLiveQuote = null, normalizeSymbol, parseMarket, fetchImpl = (...a) => fetch(...a), pollMs = 15000, now = () => Date.now() }) {
  const alertsFile = join(dataDir, 'alerts.json');
  const notifyFile = join(dataDir, 'notify.json');
  const state = { alerts: [], events: [], lastSeq: 0 };
  const notify = { telegramToken: '', telegramChatId: '' };
  const validateMarket = parseMarket || (m => { if (!/^[a-z]+$/.test(m) || m === 'cn') throw httpError(400, '市場代碼無效或已移除。'); return m; });
  let loaded = null, saveChain = Promise.resolve(), notifyChain = Promise.resolve(), timer = null, running = false;

  async function load() {
    if (loaded) return loaded;
    const p = (async () => {
      await ensureDir(dataDir);
      const a = await readJsonSafe(alertsFile, null);
      Object.assign(state, normalizeAlertsState(a.value));
      const n = await readJsonSafe(notifyFile, null);
      Object.assign(notify, normalizeNotify(n.value));
    })();
    loaded = p;
    try { await p; } catch (e) { loaded = null; throw e; }
  }
  function persist() {
    const snapshot = JSON.stringify(state);
    const run = saveChain.catch(() => {}).then(async () => {
      try { await writeJson(alertsFile, JSON.parse(snapshot)); }
      catch (e) { throw httpError(500, '無法寫入本機警示資料，請檢查磁碟空間或權限。'); }
    });
    saveChain = run;
    return run;
  }
  function persistNotify(notifySnapshot) {
    const snapshot = JSON.stringify(notifySnapshot);
    const run = notifyChain.catch(() => {}).then(async () => {
      try { await ensureDir(dataDir); await writeJson(notifyFile, JSON.parse(snapshot)); }
      catch (e) { throw httpError(500, '無法儲存本機通知設定，請檢查磁碟空間或權限。'); }
    });
    notifyChain = run;
    return run;
  }
  async function sendTelegram(text) {
    if (!notify.telegramToken || !notify.telegramChatId) return { ok: false, error: '尚未設定 Telegram Bot Token 或 Chat ID。' };
    try {
      const res = await fetchImpl('https://api.telegram.org/bot' + notify.telegramToken + '/sendMessage', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: notify.telegramChatId, text, disable_web_page_preview: true }),
        signal: AbortSignal.timeout(8000)
      });
      const data = await res.json().catch(() => ({}));
      return res.ok && data.ok ? { ok: true } : { ok: false, error: data.description || ('HTTP ' + res.status) };
    } catch (e) { return { ok: false, error: e?.message || 'Telegram 連線失敗' }; }
  }

  async function create(input) {
    await load();
    if (state.alerts.length >= 100) throw httpError(409, '警示數量已達上限（100 筆）。');
    const rawMarket = String(input.market || '');
    if (rawMarket === 'cn') throw httpError(400, 'A 股市場已移除。');
    let market;
    try { market = validateMarket(rawMarket); } catch (e) { throw httpError(400, e?.message || '市場代碼無效。'); }
    const interval = String(input.interval || '');
    if (!INTERVALS.includes(interval)) throw httpError(400, 'K 線週期無效。');
    const symbol = normalizeSymbol(market, String(input.symbol || ''));
    const kind = String(input.kind || 'condition');
    if (DRAW_KINDS.includes(kind)) {
      const drawOp = String(input.op || 'cross_above');
      if (drawOp !== 'cross_above' && drawOp !== 'cross_below') throw httpError(400, '畫線警示只支援上穿或下穿。');
      const geometry = cleanDrawingGeometry(input.geometry, kind);
      const alert = {
        id: randomUUID(), name: String(input.name || '').trim().slice(0, 60) || (symbol + ' ' + describeDrawing({ kind, geometry, op: drawOp })),
        market, symbol, interval, kind, op: drawOp, geometry, enabled: input.enabled !== false,
        createdAt: new Date(now()).toISOString(), armed: false, lastTriggeredBarTime: null, lastTriggeredAt: null, lastError: null, lastTick: null
      };
      state.alerts.push(alert);
      try { await persist(); } catch (e) { const i = state.alerts.indexOf(alert); if (i >= 0) state.alerts.splice(i, 1); throw e; }
      return alert;
    }
    const op = String(input.op || '');
    if (!OPS.includes(op)) throw httpError(400, '不支援的比較條件。');
    const left = cleanSpec(input.left, false);
    const right = cleanSpec(input.right, true);
    const alert = {
      id: randomUUID(), name: String(input.name || '').trim().slice(0, 60) || (symbol + ' ' + describe({ left, op, right })),
      market, symbol, interval, op, left, right, enabled: input.enabled !== false,
      createdAt: new Date(now()).toISOString(), armed: false, lastTriggeredBarTime: null, lastTriggeredAt: null, lastError: null
    };
    state.alerts.push(alert);
    try { await persist(); } catch (e) { const i = state.alerts.indexOf(alert); if (i >= 0) state.alerts.splice(i, 1); throw e; }
    return alert;
  }
  async function update(id, patch) {
    await load();
    const alert = state.alerts.find(a => a.id === id);
    if (!alert) throw httpError(404, '找不到此警示。');
    const backup = { enabled: alert.enabled, name: alert.name, armed: alert.armed, lastTriggeredBarTime: alert.lastTriggeredBarTime, lastError: alert.lastError };
    if (typeof patch?.enabled === 'boolean') {
      alert.enabled = patch.enabled;
      if (patch.enabled) { alert.armed = true; alert.lastTriggeredBarTime = null; alert.lastError = null; }
    }
    if (typeof patch?.name === 'string' && patch.name.trim()) alert.name = patch.name.trim().slice(0, 60);
    try { await persist(); } catch (e) { Object.assign(alert, backup); throw e; }
    return alert;
  }
  async function remove(id) {
    await load();
    const idx = state.alerts.findIndex(a => a.id === id);
    if (idx < 0) throw httpError(404, '找不到此警示。');
    const [removed] = state.alerts.splice(idx, 1);
    try { await persist(); } catch (e) { state.alerts.splice(idx, 0, removed); throw e; }
  }
  async function list() {
    await load();
    return { alerts: state.alerts, events: state.events.slice(-50).reverse(), lastSeq: state.lastSeq, notify: settingsView() };
  }
  function settingsView() {
    const token = notify.telegramToken || '';
    return { hasToken: !!token, tokenMasked: token ? '••••' + token.slice(-4) : '', telegramChatId: notify.telegramChatId || '' };
  }
  async function saveSettings(patch) {
    await load();
    const backup = { telegramToken: notify.telegramToken, telegramChatId: notify.telegramChatId };
    if (patch && patch.clearToken) notify.telegramToken = '';
    else if (patch && typeof patch.telegramToken === 'string') {
      const token = patch.telegramToken.trim();
      if (token && !/^\d{5,}:[A-Za-z0-9_-]{10,}$/.test(token)) throw httpError(400, 'Bot Token 格式看起來不正確（應像 123456:ABC…）。');
      else if (token) notify.telegramToken = token;
    }
    if (patch && (typeof patch.telegramChatId === 'string' || typeof patch.telegramChatId === 'number')) {
      const chat = String(patch.telegramChatId).trim();
      if (chat && !/^-?\d{3,20}$/.test(chat)) { Object.assign(notify, backup); throw httpError(400, 'Chat ID 應為數字（群組通常為負數）。'); }
      notify.telegramChatId = chat;
    }
    try { await persistNotify(notify); } catch (e) { Object.assign(notify, backup); throw e; }
    return settingsView();
  }
  async function eventsSince(after) {
    await load();
    const seq = Number(after) || 0;
    return { events: state.events.filter(e => e.seq > seq), lastSeq: state.lastSeq };
  }
  // 清除「最近觸發」紀錄（3.11.31）：只清事件紀錄，不動警示規則本身。
  // lastSeq 保持單調遞增（不清零），否則輪詢端會把已清除的事件重新取回。
  async function clearEvents() {
    await load();
    const backup = state.events.slice();
    const cleared = backup.length;
    state.events = [];
    try { await persist(); } catch (e) { state.events = backup; throw e; }
    return { ok: true, cleared, lastSeq: state.lastSeq };
  }
  function neededLimit(alert) {
    const periods = [alert.left, alert.right].map(s => (s && typeof s.period === 'number' ? s.period : 0));
    return Math.min(1000, Math.max(120, Math.max.apply(null, periods) + 2));
  }
  async function checkOnce() {
    if (running) return; running = true;
    try {
      await load();
      const groups = new Map();
      const drawGroups = new Map();
      for (const alert of state.alerts) {
        if (!alert.enabled) continue;
        if (isDrawingAlert(alert)) {
          const dkey = alert.market + ':' + alert.symbol + ':' + alert.interval;
          const dg = drawGroups.get(dkey) || { market: alert.market, symbol: alert.symbol, interval: alert.interval, alerts: [] };
          dg.alerts.push(alert);
          drawGroups.set(dkey, dg);
          continue;
        }
        const key = alert.market + ':' + alert.symbol + ':' + alert.interval;
        const g = groups.get(key) || { market: alert.market, symbol: alert.symbol, interval: alert.interval, alerts: [], limit: 120 };
        g.alerts.push(alert);
        g.limit = Math.max(g.limit, neededLimit(alert));
        groups.set(key, g);
      }
      const results = [];
      const list = [...groups.values()];
      let cursor = 0;
      async function worker() {
        while (cursor < list.length) {
          const g = list[cursor++];
          try { const data = await getCandles(g.market, g.symbol, g.interval, g.limit); results.push({ g, data }); }
          catch (e) { results.push({ g, error: e?.message || '行情取得失敗' }); }
        }
      }
      await Promise.all(Array.from({ length: Math.min(4, Math.max(1, list.length)) }, worker));
      const triggered = [];
      let changed = false;
      for (const r of results) {
        for (const alert of r.g.alerts) {
          if (r.error) { if (alert.lastError !== r.error) { alert.lastError = r.error; changed = true; } continue; }
          const closed = (r.data?.candles || []).filter(c => c && c.closed === true);
          if (closed.length < 2) { if (alert.lastError !== '尚無足夠的已收盤 K 線。') { alert.lastError = '尚無足夠的已收盤 K 線。'; changed = true; } continue; }
          if (alert.armed === undefined) { alert.armed = true; changed = true; }
          const latestTime = Number(closed[closed.length - 1].time);
          if (!alert.armed) { alert.armed = true; alert.lastTriggeredBarTime = latestTime; alert.lastError = null; changed = true; continue; }
          const result = evaluateAlert(alert, closed);
          if (result && result.barTime !== alert.lastTriggeredBarTime) triggered.push({ alert, result, candles: closed });
          else if (alert.lastError) { alert.lastError = null; changed = true; }
        }
      }
      // 畫線警示（3.11.16）：加密貨幣用逐筆成交判定；其餘市場改以「盤中即時報價」判定——
      // 價格盤中穿越線就能立刻跳，不必等下一根 K 線收盤；
      // 即時報價與逐筆都拿不到時才退回已收盤 K 線的收盤價（休市時的行為）。
      for (const dg of drawGroups.values()) {
        let tick = null;
        if (typeof getTick === 'function') { try { tick = await getTick(dg.market, dg.symbol); } catch (e) { tick = null; } }
        const hasTick = !!(tick && Number.isFinite(Number(tick.price)));
        let live = null;
        if (!hasTick && typeof getLiveQuote === 'function') {
          try {
            const q = await getLiveQuote(new URLSearchParams({ market: dg.market, symbol: dg.symbol, interval: dg.interval }));
            const lp = Number(q && q.quote && q.quote.price);
            if (q && q.status === 'quote' && Number.isFinite(lp) && lp > 0) live = { price: lp, time: Math.floor(now() / 1000) };
          } catch (e) { live = null; }
        }
        const hasLive = !!live;
        let closed = null;
        if (!hasTick) {
          try {
            const data = await getCandles(dg.market, dg.symbol, dg.interval, 6);
            closed = (data?.candles || []).filter(c => c && c.closed === true);
          } catch (e) { closed = null; }
        }
        for (const alert of dg.alerts) {
          if (!hasTick && !hasLive && (!closed || closed.length < 2)) {
            const msg = '尚無足夠的已收盤 K 線、即時報價或逐筆成交資料。';
            if (alert.lastError !== msg) { alert.lastError = msg; changed = true; }
            continue;
          }
          let samples = null;
          if (hasTick) {
            const prev = alert.lastTick && Number.isFinite(Number(alert.lastTick.price)) ? alert.lastTick : null;
            const cur = { time: Number(tick.time) || Math.floor(now() / 1000), price: Number(tick.price) };
            if (prev) samples = [prev, cur];
            alert.lastTick = cur;
            if (!prev) {
              alert.armed = true;
              if (alert.lastError) { alert.lastError = null; changed = true; }
              continue;
            }
          } else if (hasLive) {
            // 盤中即時報價：用「上一輪觀察到的價格」與「本輪價格」判定穿越。
            // 兩點都帶真實時間，趨勢線／射線的線價才會算得對。
            const prevLive = alert.lastLive && Number.isFinite(Number(alert.lastLive.price)) ? alert.lastLive : null;
            const curLive = { time: live.time, price: live.price };
            // 基準過期（休市再開、程式重啟）就重新佈防：只記基準、不誤判成穿越。
            if (!prevLive || (now() - Number(prevLive.at || 0)) > LIVE_STALE_MS) {
              alert.lastLive = { price: curLive.price, time: curLive.time, at: now() };
              if (alert.lastError) { alert.lastError = null; changed = true; }
              continue;
            }
            samples = [{ time: Number(prevLive.time), price: Number(prevLive.price) }, curLive];
            alert.lastLive = { price: curLive.price, time: curLive.time, at: now() };
          } else {
            const n = closed.length;
            samples = [
              { time: Number(closed[n - 2].time), price: Number(closed[n - 2].close) },
              { time: Number(closed[n - 1].time), price: Number(closed[n - 1].close) }
            ];
          }
          const drawResult = evaluateDrawingAlert(alert, samples);
          if (drawResult) {
            const sameBar = !hasTick && drawResult.barTime === alert.lastTriggeredBarTime;
            const lastAt = alert.lastTriggeredAt ? Date.parse(alert.lastTriggeredAt) : 0;
            if (!sameBar && now() - lastAt >= DRAW_COOLDOWN_MS) {
              triggered.push({ alert, result: drawResult, candles: closed || [] });
            }
          }
          if (alert.lastError) { alert.lastError = null; changed = true; }
        }
      }
      if (triggered.length) {
        const backupAlerts = state.alerts.map(a => ({ id: a.id, armed: a.armed, lastTriggeredBarTime: a.lastTriggeredBarTime, lastTriggeredAt: a.lastTriggeredAt, lastError: a.lastError, lastTick: a.lastTick }));
        const backupEvents = state.events.slice();
        const backupSeq = state.lastSeq;
        const newEvents = [];
        let persistedTrigger = false;
        for (const t of triggered) {
          const a = t.alert;
          a.lastTriggeredBarTime = t.result.barTime;
          a.lastTriggeredAt = new Date(now()).toISOString();
          a.lastError = null;
          const seq = ++state.lastSeq;
          const last = t.candles[t.candles.length - 1];
          const message = isDrawingAlert(a)
            ? '[趨勢交易分析工具] ' + a.name + '\n' + a.symbol + ' · ' + a.interval + '：' + describe(a) + '\n觸發價 ' + fmt(t.result.close) + '（線上參考價 ' + fmt(t.result.linePrice) + '）· ' + new Date(t.result.barTime * 1000).toLocaleString('zh-TW', { hour12: false })
            : '[趨勢交易分析工具] ' + a.name + '\n' + a.symbol + ' · ' + a.interval + '：' + describe(a) + '\n收盤 ' + fmt(t.result.close) + '（左側 ' + fmt(t.result.left) + '／右側 ' + fmt(t.result.right) + '）· ' + new Date(t.result.barTime * 1000).toLocaleString('zh-TW', { hour12: false });
          const event = { seq, id: randomUUID(), alertId: a.id, alertName: a.name, market: a.market, symbol: a.symbol, interval: a.interval, message, barTime: t.result.barTime, close: t.result.close, left: t.result.left, right: t.result.right, at: new Date(now()).toISOString(), barAt: last ? new Date(Number(last.time) * 1000).toISOString() : null, telegram: null };
          state.events.push(event);
          newEvents.push(event);
        }
        if (state.events.length > 200) state.events.splice(0, state.events.length - 200);
        try { await persist(); changed = false; persistedTrigger = true; }
        catch (e) {
          const byId = new Map(backupAlerts.map(a => [a.id, a]));
          for (const a of state.alerts) { const b = byId.get(a.id); if (b) Object.assign(a, b); }
          state.events = backupEvents; state.lastSeq = backupSeq;
          for (const t of triggered) t.alert.lastError = e.message;
          changed = true;
        }
        if (persistedTrigger && newEvents.length) {
          const sends = await Promise.all(newEvents.map(ev => sendTelegram(ev.message)));
          newEvents.forEach((ev, i) => { const s = sends[i]; ev.telegram = s.ok ? 'sent' : ('failed: ' + (s.error || '未知錯誤')); });
          try { await persist(); } catch (e) {}
        }
      }
      if (changed) { try { await persist(); } catch (e) {} }
    } finally { running = false; }
  }
  return {
    load, list, create, update, remove, eventsSince, clearEvents, settingsView, saveSettings,
    testTelegram: async () => { await load(); return sendTelegram('[趨勢交易分析工具] 這是一則 Telegram 測試通知。'); },
    checkOnce,
    flush: async () => { try { await saveChain.catch(() => {}); await notifyChain.catch(() => {}); } catch (e) {} },
    start() { if (timer) return; timer = setInterval(() => { checkOnce().catch(() => {}); }, pollMs); if (timer.unref) timer.unref(); },
    stop() { if (timer) clearInterval(timer); timer = null; }
  };
}
