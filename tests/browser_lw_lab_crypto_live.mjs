// 獨立圖表：加密貨幣即時價格實測（3.11.30）
//
// 背景：獨立圖表（lw-lab）原本只對台股／美股／港股／期貨／商品開放「即時更新」，
// 加密貨幣不在白名單裡，狀態列只會寫「此市場或週期不提供即時 bar（僅顯示歷史 K 線）」。
//
// 這支測試走「使用者真的會按的路徑」：開獨立圖表 → 市場切到加密貨幣 → 載入 K 線 →
// 等即時輪詢 → 看圖上最後一根 K 線有沒有被即時價更新。
//
// 所有 /api/* 都在 CDP 層攔截並回應假資料，因此這支測試不依賴網路也不依賴
// 本機已安裝程式，CI runner 可以直接跑。
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.env.TW_ROOT || process.cwd();
const NODE = process.env.TW_NODE || process.execPath;
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 43971, CDP = 9375, base = 'http://127.0.0.1:' + PORT;
const dataDir = mkdtempSync(join(tmpdir(), 'lw-crypto-live-'));
const profile = mkdtempSync(join(tmpdir(), 'lw-crypto-live-chrome-'));
const out = [];
const check = (n, c, i = '') => { out.push([c ? 'PASS' : 'FAIL', n, i]); console.log((c ? 'PASS ' : 'FAIL ') + n + (i ? ' | ' + i : '')); };

const PERIOD = { '1m': 60, '5m': 300, '15m': 900, '30m': 1800, '1h': 3600, '4h': 14400, '1d': 86400, '1w': 604800, '1M': 2592000 };
const BASE_PRICE = 60000;
const LAST_CLOSE = 60100;   // 初始 K 線的收盤價
const LIVE_PRICE = 60250;   // 即時輪詢拿到的價格

let server, chrome, ws, id = 0;
const pending = new Map();
const errs = [];
const liveReqs = [];
const candleReqs = [];

const send = (method, params = {}) => new Promise((resolve, reject) => { const i = ++id; pending.set(i, { resolve, reject }); ws.send(JSON.stringify({ id: i, method, params })); });

function periodStart(interval, nowSec) {
  const sec = PERIOD[interval] || 3600;
  return Math.floor(nowSec / sec) * sec;
}

function buildCandles(interval, nowSec) {
  const start = periodStart(interval, nowSec);
  const rows = [];
  for (let i = 0; i < 120; i++) {
    const time = start - (119 - i) * (PERIOD[interval] || 3600);
    const open = BASE_PRICE + i * 3;
    const close = i === 119 ? LAST_CLOSE : open + 20;
    const high = Math.max(open, close) + 8;
    const low = Math.min(open, close) - 8;
    rows.push({ time, open, high, low, close, volume: 100 + i, closed: i < 119 });
  }
  return rows;
}

function stubFor(url) {
  const u = new URL(url);
  const p = u.pathname;
  const q = u.searchParams;
  const nowSec = Math.floor(Date.now() / 1000);
  const interval = q.get('interval') || '1h';
  if (p === '/api/candles') {
    return {
      instrument: { market: 'crypto', symbol: q.get('symbol') || 'BTCUSDT', name: '比特幣 Bitcoin', exchange: 'Binance', currency: 'USDT' },
      interval,
      candles: buildCandles(interval, nowSec),
      source: 'Binance 公共加密行情 · BTCUSDT',
      asOf: new Date(Date.now()).toISOString(),
      delayNotice: '交易所公開行情',
      adjustment: '原始成交價格，不復權',
      warnings: [],
      availableIntervals: ['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w', '1M']
    };
  }
  if (p === '/api/live-quote') {
    const start = periodStart(interval, nowSec);
    return {
      market: 'crypto', symbol: q.get('symbol') || 'BTCUSDT', interval, status: 'quote',
      quote: {
        price: LIVE_PRICE, time: nowSec, source: 'Binance 公共加密行情 · BTCUSDT',
        bar: { start, open: BASE_PRICE + 119 * 3, high: LIVE_PRICE + 10, low: BASE_PRICE + 119 * 3 - 10, close: LIVE_PRICE, volume: 219 }
      }
    };
  }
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
  check('本機服務啟動', !!health, JSON.stringify(health && health.version));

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
      if (url.includes('/api/live-quote')) liveReqs.push(url.replace(base, ''));
      if (url.includes('/api/candles')) candleReqs.push(url.replace(base, ''));
      const body = Buffer.from(JSON.stringify(stubFor(url)), 'utf8').toString('base64');
      send('Fetch.fulfillRequest', { requestId: m.params.requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'application/json; charset=utf-8' }], body }).catch(() => {});
    }
  });
  await send('Runtime.enable'); await send('Page.enable');
  await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*' }] });

  const ev = async expr => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result?.value; };
  const waitEval = async (expr, ok, tries = 80, ms = 300) => { let v = null; for (let i = 0; i < tries; i++) { await delay(ms); try { v = await ev(expr); } catch {} if (ok(v)) return v; } return v; };

  // 使用者真的會做的動作：直接開加密貨幣的獨立圖表
  await send('Page.navigate', { url: base + '/lw-lab.html?market=crypto&symbol=BTCUSDT&interval=1h' });
  const loaded = await waitEval('(()=>{const s=window.__lwLab&&window.__lwLab.state; return s&&s.candles.length?{market:s.market,symbol:s.symbol,interval:s.interval,candles:s.candles.length,loading:s.loading}:null;})()', v => v && v.candles > 0, 60, 500);
  check('獨立圖表載入加密貨幣 K 線', !!(loaded && loaded.market === 'crypto' && loaded.symbol === 'BTCUSDT' && loaded.candles > 0), JSON.stringify(loaded));
  if (!loaded || !loaded.candles) { check('（前提）K 線已載入', false, JSON.stringify(loaded)); throw new Error('K 線未載入，無法驗證加密即時價格。'); }

  // 等即時輪詢把形成中 K 線更新成即時價
  const live = await waitEval('(()=>{const s=window.__lwLab&&window.__lwLab.state; if(!s||!s.liveInfo) return null; const last=s.candles[s.candles.length-1]||{}; const el=document.getElementById("lab-live-info"); return {status:s.liveInfo.status,price:s.liveInfo.price,barTime:s.liveInfo.barTime,lastClose:last.close,lastTime:last.time,text:el?el.innerText.trim():"",cls:el?el.className:"",series:(()=>{const d=window.__lwLab.series.main.data(); return d.length?d[d.length-1].close:null;})()};})()', v => v && v.status === 'quote', 60, 500);
  console.log('LIVE', JSON.stringify(live));

  check('加密市場送出即時報價請求', liveReqs.some(u => /market=crypto/.test(u) && /symbol=BTCUSDT/.test(u)), JSON.stringify(liveReqs.slice(0, 3)));
  check('即時狀態為 quote', !!(live && live.status === 'quote'), JSON.stringify(live));
  check('即時價格有值', !!(live && live.price === LIVE_PRICE), JSON.stringify(live));
  check('圖上最後一根 K 線的收盤價被即時價更新', !!(live && live.lastClose === LIVE_PRICE), JSON.stringify(live));
  check('圖表序列本身也更新到即時價', !!(live && live.series === LIVE_PRICE), JSON.stringify(live));
  const shownPrice = LIVE_PRICE.toLocaleString('en-US');
  check('狀態列顯示即時報價與價格', !!(live && /即時報價/.test(live.text) && live.text.indexOf(shownPrice) >= 0), JSON.stringify(live && live.text));
  check('狀態列為綠燈（live-on）', !!(live && /live-on/.test(live.cls)), JSON.stringify(live && live.cls));
  check('狀態列不再說「此市場或週期不提供即時 bar」', !!(live && !/不提供即時 bar/.test(live.text)), JSON.stringify(live && live.text));

  // 關掉「即時更新」之後不再發請求（確認這條路徑真的可控）
  const before = liveReqs.length;
  await ev('(()=>{const cb=document.getElementById("lab-live"); if(!cb) return "NO"; cb.checked=false; cb.dispatchEvent(new Event("change",{bubbles:true})); return "ok";})()');
  await delay(1500);
  check('關閉「即時更新」後不再送即時報價請求', liveReqs.length === before, JSON.stringify({ before, after: liveReqs.length }));

  check('全流程無執行期例外', errs.length === 0, JSON.stringify(errs.slice(0, 3)));
} catch (e) {
  check('測試腳本未拋出例外', false, String((e && e.stack) || e));
} finally {
  try { ws && ws.close(); } catch {}
  if (chrome && chrome.pid) try { spawnSync('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
  if (server && server.pid) try { spawnSync('taskkill', ['/PID', String(server.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
  try { rmSync(dataDir, { recursive: true, force: true }); } catch {}
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
}
const pass = out.filter(x => x[0] === 'PASS').length, fail = out.filter(x => x[0] === 'FAIL').length;
console.log('SUMMARY pass=' + pass + ' fail=' + fail);
process.exit(fail ? 1 : 0);
