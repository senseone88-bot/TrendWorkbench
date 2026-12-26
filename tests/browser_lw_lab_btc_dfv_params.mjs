// 獨立圖表：BTC_DFV 參數可調面板（3.11.33）
//
// 背景：3.11.32 的 BTC_DFV 參數是寫死的（穩健模型／σ=0.15／扣減 10%／平滑 5／區間 10%）。
// 3.11.33 把它們變成指標面板裡的可調欄位，套用後重新向伺服器索取。
//
// 這支測試驗五件事：
//   ① 參數區塊只在勾選 BTC_DFV 後才出現（沒勾選時不佔版面）。
//   ② 欄位初值等於預設值。
//   ③ 改參數並套用後，真的用新參數去要 /api/btc-dfv。
//   ④ 超出範圍的值會被夾回合法區間（與伺服器 clamp 規則一致）。
//   ⑤ 參數會存進偏好設定，重新整理後仍在。
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.env.TW_ROOT || process.cwd();
const NODE = process.env.TW_NODE || process.execPath;
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 43981, CDP = 9383, base = 'http://127.0.0.1:' + PORT;
const dataDir = mkdtempSync(join(tmpdir(), 'lw-dfv-params-'));
const profile = mkdtempSync(join(tmpdir(), 'lw-dfv-params-chrome-'));
const out = [];
const check = (n, c, i = '') => { out.push([c ? 'PASS' : 'FAIL', n, i]); console.log((c ? 'PASS ' : 'FAIL ') + n + (i ? ' | ' + i : '')); };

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
function buildDfv(count, nowSec, q) {
  const start = Math.floor(nowSec / DAY) * DAY;
  const daily = [];
  for (let i = 0; i < count; i++) {
    const day = start - (count - 1 - i) * DAY;
    daily.push({ time: day, availableAt: day + DAY, realizedCap: 1.05e12, transferVolume: 1e10, transferVolumeLagDays: 0, costFloor: COST, robustFloor: FLOOR, floor: FLOOR, transferRatio: 0.0095, deduction: 0.09, divergence: 3.85 });
  }
  return {
    daily,
    mode: q.get('mode') || '穩健模型',
    sigma: Number(q.get('sigma') || 0.15),
    maxDeduction: Number(q.get('maxDeduction') || 10) / 100,
    transferPeriod: q.get('transferPeriod') || '近365天',
    smoothLength: Number(q.get('smoothLength') || 5),
    zoneWidth: Number(q.get('zoneWidth') || 10) / 100,
    rollingDays: 365, maxSupply: 21000000, status: '確認正常', floorModel: '穩健模型', sourceLagDays: 0, toleranceDays: 7, exact: false,
    transferSource: 'blockchain-usd',
    dataDays: daily.length, source: '測試用假來源',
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
  if (p === '/api/btc-dfv') return buildDfv(120, nowSec, q);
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
  const readPanel = () => ev('(()=>{const g=document.getElementById("lab-dfv-group");const f=id=>{const e=document.getElementById(id);return e?e.value:null;};return{hidden:g?g.hidden:null,mode:f("lab-dfv-mode"),period:f("lab-dfv-period"),sigma:f("lab-dfv-sigma"),maxDeduction:f("lab-dfv-maxdeduction"),smooth:f("lab-dfv-smooth"),zone:f("lab-dfv-zone"),hint:(document.getElementById("lab-dfv-hint")||{}).textContent||""};})()');

  await send('Page.navigate', { url: base + '/lw-lab.html?market=crypto&symbol=BTCUSDT&interval=1d' });
  await waitEval('(()=>{const s=window.__lwLab&&window.__lwLab.state; return s&&s.candles.length?s.candles.length:0;})()', v => v > 0, 60, 500);

  // ① 沒勾選時參數區塊隱藏
  const before = await readPanel();
  check('未勾選 BTC_DFV 時參數區塊是隱藏的', before.hidden === true, JSON.stringify({ hidden: before.hidden }));
  check('參數區塊的欄位初值等於預設值',
    before.mode === '穩健模型' && before.period === '近365天' && before.sigma === '0.15' && before.maxDeduction === '10' && before.smooth === '5' && before.zone === '10',
    JSON.stringify(before));

  // ② 勾選後出現
  await ev('(()=>{const cb=[...document.querySelectorAll("#lab-ind-panel input[data-ind]")].find(b=>b.getAttribute("data-ind")==="btc_dfv"); cb.click(); return true;})()');
  await waitEval('(()=>{const s=window.__lwLab&&window.__lwLab.state; return !!(s&&s.btcDfv);})()', v => v === true, 60, 400);
  const shown = await readPanel();
  check('勾選 BTC_DFV 後參數區塊顯示', shown.hidden === false, 'hidden=' + shown.hidden);

  // ③ 改參數並套用 → 用新參數重新索取
  const beforeCount = dfvReqs.length;
  await ev('(()=>{const set=(id,v)=>{const e=document.getElementById(id);e.value=v;};set("lab-dfv-mode","成本模型");set("lab-dfv-period","全歷史");set("lab-dfv-sigma","0.3");set("lab-dfv-maxdeduction","25");set("lab-dfv-smooth","20");set("lab-dfv-zone","15");document.getElementById("lab-dfv-apply").click();return true;})()');
  await waitEval('(()=>window.__lwLab.btcDfvParams().mode==="成本模型")()', v => v === true, 40, 300);
  const after = await readPanel();
  check('套用後欄位反映新參數',
    after.mode === '成本模型' && after.period === '全歷史' && after.sigma === '0.3' && after.maxDeduction === '25' && after.smooth === '20' && after.zone === '15',
    JSON.stringify(after));
  check('套用後用新參數重新索取 /api/btc-dfv', dfvReqs.length > beforeCount, 'reqs=' + dfvReqs.length + ' before=' + beforeCount);
  const lastReq = dfvReqs[dfvReqs.length - 1] || '';
  const lq = new URLSearchParams(lastReq.split('?')[1] || '');
  check('重新索取的網址帶著新參數',
    lq.get('mode') === '成本模型' && lq.get('transferPeriod') === '全歷史' && Number(lq.get('sigma')) === 0.3 &&
    Number(lq.get('maxDeduction')) === 25 && Number(lq.get('smoothLength')) === 20 && Number(lq.get('zoneWidth')) === 15,
    lastReq);

  // ④ 超出範圍會被夾回合法區間
  await ev('(()=>{const set=(id,v)=>{const e=document.getElementById(id);e.value=v;};set("lab-dfv-sigma","5");set("lab-dfv-maxdeduction","999");set("lab-dfv-smooth","0");set("lab-dfv-zone","-3");document.getElementById("lab-dfv-apply").click();return true;})()');
  await waitEval('(()=>{const p=window.__lwLab.btcDfvParams();return p.sigma===0.9&&p.maxDeduction===50&&p.smoothLength===1&&p.zoneWidth===0;})()', v => v === true, 40, 300);
  const clamped = await ev('(()=>window.__lwLab.btcDfvParams())()');
  check('超出範圍的值被夾回合法區間',
    clamped.sigma === 0.9 && clamped.maxDeduction === 50 && clamped.smoothLength === 1 && clamped.zoneWidth === 0,
    JSON.stringify(clamped));
  check('夾邊界後欄位也跟著更正',
    (await readPanel()).sigma === '0.9' && (await readPanel()).maxDeduction === '50',
    JSON.stringify(await readPanel()));

  // ⑤ 還原預設
  await ev('(()=>{document.getElementById("lab-dfv-default").click();return true;})()');
  await waitEval('(()=>window.__lwLab.btcDfvParams().sigma===0.15)()', v => v === true, 40, 300);
  const def = await ev('(()=>window.__lwLab.btcDfvParams())()');
  check('還原預設會回到出廠值',
    def.mode === '穩健模型' && def.transferPeriod === '近365天' && def.sigma === 0.15 && def.maxDeduction === 10 && def.smoothLength === 5 && def.zoneWidth === 10,
    JSON.stringify(def));

  // ⑥ 參數有存進偏好設定
  await ev('(()=>{const set=(id,v)=>{const e=document.getElementById(id);e.value=v;};set("lab-dfv-sigma","0.42");document.getElementById("lab-dfv-apply").click();return true;})()');
  await waitEval('(()=>window.__lwLab.btcDfvParams().sigma===0.42)()', v => v === true, 40, 300);
  const stored = await ev('(()=>{const k=Object.keys(localStorage).find(x=>x.indexOf("lab")>=0||x.indexOf("prefs")>=0||x.indexOf("tw")>=0);const raw=localStorage.getItem(k);return raw?JSON.parse(raw).btcDfvParams||null:null;})()');
  check('參數有寫進 localStorage 偏好設定', !!stored && stored.sigma === 0.42, JSON.stringify(stored));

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
