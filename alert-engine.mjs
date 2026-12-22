// 警示引擎：本機持久化（data/alerts.json、data/notify.json）＋背景輪詢＋選填 Telegram。
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const INTERVALS = ['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w', '1M'];
const LEFT_TYPES = ['price', 'rsi', 'ema', 'sma'];
const RIGHT_TYPES = ['value', 'rsi', 'ema', 'sma'];
const OPS = ['cross_above', 'cross_below', 'greater', 'less'];
const OP_LABEL = { cross_above: '上穿', cross_below: '下穿', greater: '大於', less: '小於' };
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
  const side = s => s.type === 'value' ? fmt(s.value) : (s.type === 'price' ? '價格' : s.type.toUpperCase() + '(' + (s.period || 14) + ')');
  return side(alert.left) + ' ' + (OP_LABEL[alert.op] || alert.op) + ' ' + side(alert.right);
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

export function createAlertEngine({ dataDir, getCandles, normalizeSymbol, parseMarket, fetchImpl = (...a) => fetch(...a), pollMs = 15000, now = () => Date.now() }) {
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
  function neededLimit(alert) {
    const periods = [alert.left, alert.right].map(s => (s && typeof s.period === 'number' ? s.period : 0));
    return Math.min(1000, Math.max(120, Math.max.apply(null, periods) + 2));
  }
  async function checkOnce() {
    if (running) return; running = true;
    try {
      await load();
      const groups = new Map();
      for (const alert of state.alerts) {
        if (!alert.enabled) continue;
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
      if (triggered.length) {
        const backupAlerts = state.alerts.map(a => ({ id: a.id, armed: a.armed, lastTriggeredBarTime: a.lastTriggeredBarTime, lastTriggeredAt: a.lastTriggeredAt, lastError: a.lastError }));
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
          const message = '[趨勢交易分析工具] ' + a.name + '\n' + a.symbol + ' · ' + a.interval + '：' + describe(a) + '\n收盤 ' + fmt(t.result.close) + '（左側 ' + fmt(t.result.left) + '／右側 ' + fmt(t.result.right) + '）· ' + new Date(t.result.barTime * 1000).toLocaleString('zh-TW', { hour12: false });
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
    load, list, create, update, remove, eventsSince, settingsView, saveSettings,
    testTelegram: async () => { await load(); return sendTelegram('[趨勢交易分析工具] 這是一則 Telegram 測試通知。'); },
    checkOnce,
    flush: async () => { try { await saveChain.catch(() => {}); await notifyChain.catch(() => {}); } catch (e) {} },
    start() { if (timer) return; timer = setInterval(() => { checkOnce().catch(() => {}); }, pollMs); if (timer.unref) timer.unref(); },
    stop() { if (timer) clearInterval(timer); timer = null; }
  };
}
