// 獨立圖表：BTC_DFV 動態底部估值（3.11.32）
//
// 背景：BTC_DFV 是獨立圖表第一個「需要鏈上基本面」的指標（已實現市值／每日轉移價值），
// 資料不是由 K 線推算，而是由伺服器 /api/btc-dfv 提供。這支測試驗三件事：
//   ① 伺服器真的能回出符合契約的 /api/btc-dfv（上游連不上時只記 SKIP）。
//   ② 指標有註冊在主圖疊加清單，且能由指標面板勾選開啟。
//   ③ 畫面上的估值線對齊到 K 線，且「估值在隔天才可用」：第一根 K 線不該有估值。
//
// 瀏覽器層的 /api/* 都在 CDP 層攔截並回應假資料，因此不依賴網路也不依賴本機已安裝程式。
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.env.TW_ROOT || process.cwd();
const NODE = process.env.TW_NODE || process.execPath;
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 43979, CDP = 9381, base = 'http://127.0.0.1:' + PORT;
const dataDir = mkdtempSync(join(tmpdir(), 'lw-btc-dfv-'));
const profile = mkdtempSync(join(tmpdir(), 'lw-btc-dfv-chrome-'));
const out = [];
const check = (n, c, i = '') => { out.push([c ? 'PASS' : 'FAIL', n, i]); console.log((c ? 'PASS ' : 'FAIL ') + n + (i ? ' | ' + i : '')); };
const skip = (n, i = '') => { console.log('SKIP ' + n + (i ? ' | ' + i : '')); };

const DAY = 86400;
const FLOOR = 50000;
const COST = 52000;

let server, chrome, ws, id = 0;
const pending = new Map();
const errs = [];
const dfvReqs = [];

const send = (method, params = {}) => new Promise((resolve, reject) => { const i = ++id; pending.set(i, { resolve, reject }); ws.send(JSON.stringify({ id: i, method, params })); });

function buildCandles(count, nowSec) {
  const start = Math.floor(nowSec / DAY) * DAY;
  const rows = [];
  for (let i = 0; i < count; i++) {
    const time = start - (count - 1 - i) * DAY;
    const open = 60000 + i * 10;
    const close = open + 30;
    rows.push({ time, open, high: close + 10, low: open - 10, close, volume: 100 + i, closed: true });
  }
  return rows;
}
function buildDfv(count, nowSec) {
  const start = Math.floor(nowSec / DAY) * DAY;
  const daily = [];
  for (let i = 0; i < count; i++) {
    const day = start - (count - 1 - i) * DAY;
    daily.push({ time: day, availableAt: day + DAY, realizedCap: 1.05e12, transferVolume: 1e10, transferVolumeLagDays: 0, costFloor: COST, robustFloor: FLOOR, floor: FLOOR, transferRatio: 0.0095, deduction: 0.09, divergence: 3.85 });
  }
  return {
    daily,
    mode: '穩健模型', sigma: 0.15, maxDeduction: 0.1, transferPeriod: '近365天', smoothLength: 5, zoneWidth: 0.1,
    rollingDays: 365, maxSupply: 21000000, status: '確認正常', sourceLagDays: 0, toleranceDays: 7, exact: false,
    dataDays: daily.length, source: 'CoinMetrics 社群層 CapMrktCurUSD ÷ CapMVRVCur ＋ blockchain.com 估算交易價值',
    warnings: ['轉移價值採用 blockchain.com 的每日估算交易價值，與原腳本 CoinMetrics TxVolUSD 定義不同，屬近似值。'],
    asOf: new Date(Date.now()).toISOString()
  };
}
function stubFor(url) {
  const u = new URL(url);
  const p = u.pathname;
  const q = u.searchParams;
  const nowSec = Math.floor(Date.now() / 1000);
  const interval = q.get('interval') || '1d';
  if (p === '/api/candles') {
    return {
      instrument: { market: 'crypto', symbol: q.get('symbol') || 'BTCUSDT', name: '比特幣 Bitcoin', exchange: 'Binance', currency: 'USDT' },
      interval,
      candles: buildCandles(120, nowSec),
      source: 'Binance 公共加密行情 · BTCUSDT',
      asOf: new Date(Date.now()).toISOString(),
      delayNotice: '交易所公開行情',
      adjustment: '原始成交價格，不復權',
      warnings: [],
      availableIntervals: ['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w', '1M']
    };
  }
  if (p === '/api/btc-dfv') return buildDfv(120, nowSec);
  if (p === '/api/live-quote') return { market: 'crypto', symbol: 'BTCUSDT', interval, status: 'unconfigured' };
  if (p === '/api/search') return { results: [{ symbol: 'BTCUSDT', name: '比特幣 Bitcoin', market: 'crypto', exchange: 'Binance', currency: 'USDT' }] };
  if (p === '/api/symbols') return { symbols: [{ symbol: 'BTCUSDT', name: '比特幣 Bitcoin', market: 'crypto', exchange: 'Binance', currency: 'USDT' }], label: '加密貨幣' };
  if (p === '/api/agent/config') return { config: {} };
  return {};
}

try {
  server = spawn(NODE, ['server.mjs', '--port', String(PORT)], { cwd: ROOT, env: { ...process.env, TREND_WORKBENCH_DATA: dataDir }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let se = ''; server.stderr.on('data', d => { se += d.toString(); });
  let health = null;
  for (let i = 0; i < 60; i++) { try { const r = await fetch(base + '/health'); if (r.ok) { health = await r.json(); break; } } catch {} await delay(300); }
  check('本機服務啟動', !!health, se.slice(0, 120));

  // ① 真實上游整合層：直接打 /api/btc-dfv（Node 的 fetch 不經過 CDP 攔截）
  let apiBody = null, apiErr = '';
  try {
    const r = await fetch(base + '/api/btc-dfv?mode=' + encodeURIComponent('穩健模型') + '&maxDeduction=10&transferPeriod=' + encodeURIComponent('近365天') + '&smoothLength=5&zoneWidth=10');
    apiBody = r.ok ? await r.json() : null;
    if (!r.ok) apiErr = 'HTTP ' + r.status;
  } catch (e) { apiErr = String(e && e.message || e); }
  if (!apiBody || !Array.isArray(apiBody.daily) || !apiBody.daily.length) {
    skip('真實上游整合層（/api/btc-dfv 取得資料）', apiErr || '沒有資料');
  } else {
    const last = apiBody.daily[apiBody.daily.length - 1];
    check('/api/btc-dfv 回出每日估值序列', apiBody.daily.length > 100, 'days=' + apiBody.daily.length);
    check('/api/btc-dfv 的每筆都有可用時間（隔天才可用）',
      apiBody.daily.every(d => Number.isFinite(Number(d.availableAt)) && Number(d.availableAt) === Number(d.time) + DAY));
    check('/api/btc-dfv 的成本模型估值落在合理量級',
      Number.isFinite(Number(last.costFloor)) && last.costFloor > 1000 && last.costFloor < 500000,
      'costFloor=' + last.costFloor);
    check('/api/btc-dfv 回報模型狀態與來源說明',
      typeof apiBody.status === 'string' && apiBody.status.length > 0 && typeof apiBody.source === 'string' && apiBody.source.length > 0,
      'status=' + apiBody.status);
    check('/api/btc-dfv 明示免費來源的近似性質',
      Array.isArray(apiBody.warnings) && apiBody.warnings.some(w => w.includes('blockchain.com')));
  }

  chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=' + CDP, '--user-data-dir=' + profile, '--window-size=1400,900', 'about:blank'], { stdio: 'ignore', windowsHide: true });
  for (let i = 0; i < 60; i++) { try { const r = await fetch('http://127.0.0.1:' + CDP + '/json/version'); if (r.ok) break; } catch {} await delay(300); }
  const page = (await (await fetch('http://127.0.0.1:' + CDP + '/json/list')).json()).find(t => t.type === 'page');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
  ws.addEventListener('message', evt => {
    const m = JSON.parse(typeof evt.data === 'string' ? evt.data : Buffer.from(evt.data).toString());
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); return; }
    if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text || 'exception');
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errs.push((m.params.args || []).map(a => a.value || a.description || '').join(' '));
    if (m.method === 'Fetch.requestPaused') {
      const url = m.params.request.url;
      if (url.includes('/api/btc-dfv')) dfvReqs.push(url.replace(base, ''));
      const body = Buffer.from(JSON.stringify(stubFor(url)), 'utf8').toString('base64');
      send('Fetch.fulfillRequest', { requestId: m.params.requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'application/json; charset=utf-8' }], body }).catch(() => {});
    }
  });
  await send('Runtime.enable'); await send('Page.enable');
  await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*' }] });

  const ev = async expr => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result?.value; };
  const waitEval = async (expr, ok, tries = 80, ms = 400) => { let v = null; for (let i = 0; i < tries; i++) { await delay(ms); try { v = await ev(expr); } catch {} if (ok(v)) return v; } return v; };

  await send('Page.navigate', { url: base + '/lw-lab.html?market=crypto&symbol=BTCUSDT&interval=1d' });
  const loaded = await waitEval('(()=>{const s=window.__lwLab&&window.__lwLab.state; return s&&s.candles.length?{market:s.market,symbol:s.symbol,interval:s.interval,candles:s.candles.length}:null;})()', v => v && v.candles > 0, 60, 500);
  check('獨立圖表載入加密貨幣 K 線', !!(loaded && loaded.market === 'crypto' && loaded.symbol === 'BTCUSDT'), JSON.stringify(loaded));

  const registered = await ev('(()=>{const L=window.__lwLab; return L&&L.OVERLAYS?L.OVERLAYS.map(d=>({id:d.id,label:d.label})):null;})()');
  const reg = Array.isArray(registered) ? registered.find(d => d.id === 'btc_dfv') : null;
  check('BTC_DFV 已註冊在主圖疊加指標清單', !!reg, JSON.stringify(reg));
  check('BTC_DFV 標籤明示轉移價值為近似', !!(reg && reg.label.indexOf('近似') >= 0), reg && reg.label);
  check('BTC_DFV 預設關閉（需要鏈上資料，不預設索取）',
    await ev('(()=>{const s=window.__lwLab.state; return s.show.btc_dfv===false;})()') === true);

  // 從指標面板真的勾選開啟
  const clicked = await ev('(()=>{const boxes=[...document.querySelectorAll("#lab-ind-panel input[data-ind]")]; const cb=boxes.find(b=>b.getAttribute("data-ind")==="btc_dfv"); if(!cb) return false; cb.click(); return true;})()');
  check('指標面板有 BTC_DFV 的勾選框且可點擊', clicked === true, String(clicked));
  const got = await waitEval('(()=>{const s=window.__lwLab&&window.__lwLab.state; if(!s||!s.btcDfv) return null; const ov=window.__lwLab.overlays(); const arr=ov&&ov.btc_dfv?ov.btc_dfv:[]; const floor=arr[0]?arr[0].data():[]; return {on:s.show.btc_dfv, status:s.btcDfv.status, days:s.btcDfv.daily.length, floorCount:floor.length, first:floor[0]||null, last:floor[floor.length-1]||null, total:s.candles.length, c1:s.candles[0].time, c2:s.candles[1].time};})()', v => v && v.floorCount > 0, 60, 500);
  check('勾選後有向伺服器索取 /api/btc-dfv', dfvReqs.length >= 1, dfvReqs.join(','));
  check('勾選後取得估值資料並畫到圖上', !!(got && got.on && got.floorCount > 0), JSON.stringify(got));
  check('畫出的估值數值等於伺服器回傳的底部估值', !!(got && got.last && Math.abs(Number(got.last.value) - FLOOR) < 1e-6), JSON.stringify(got && got.last));
  check('第一根 K 線沒有估值（估值要隔天才可用，無前視）',
    !!(got && got.first && got.first.time === got.c2 && got.floorCount === got.total - 1),
    JSON.stringify(got && { first: got.first, total: got.total, floorCount: got.floorCount }));
  const msg = await ev('(()=>{const el=document.getElementById("lab-msg"); return el?el.textContent.trim():"";})()');
  check('訊息列顯示 BTC_DFV 狀態與近似說明', typeof msg === 'string' && msg.indexOf('BTC_DFV') >= 0, String(msg).slice(0, 160));

  check('頁面沒有未捕捉的例外', errs.length === 0, errs.slice(0, 3).join(' | '));
} catch (e) {
  check('測試執行未中斷', false, String(e && e.stack ? e.stack : e));
} finally {
  try { if (ws) ws.close(); } catch {}
  try { if (chrome) chrome.kill(); } catch {}
  try { if (server) server.kill(); } catch {}
  try { rmSync(dataDir, { recursive: true, force: true }); } catch {}
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
}
const failed = out.filter((v) => v[0] === 'FAIL').length;
console.log('SUMMARY ' + (out.length - failed) + '/' + out.length);
process.exit(failed ? 1 : 0);
