// 主工作台：BTC_DFV 動態底部估值圖層（3.11.33）
//
// 背景：3.11.32 的 BTC_DFV 只做在獨立圖表（lw-lab）。3.11.33 把它也接進主工作台。
// 主工作台的圖表是 app.js 內 React 自畫的 SVG，座標映射是元件內部閉包，
// 因此圖層是透過 tools/patch_btc_dfv.mjs 以字串層修補注入 bundle 的。
//
// 圖層工具列（#chart-layers）預設是收合的，要先按工具列上的「圖層」按鈕才會展開。
//
// 這支測試不攔截任何 /api/*：直接用真實服務與真實上游，驗證使用者在主工作台
// 展開圖層、勾選 BTC_DFV 後，畫面上真的出現估值線。
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.env.TW_ROOT || process.cwd();
const NODE = process.env.TW_NODE || process.execPath;
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 43983, CDP = 9385, base = 'http://127.0.0.1:' + PORT;
const dataDir = mkdtempSync(join(tmpdir(), 'main-dfv-'));
const profile = mkdtempSync(join(tmpdir(), 'main-dfv-chrome-'));

const out = [];
const check = (n, c, i = '') => { out.push([c ? 'PASS' : 'FAIL', n, i]); console.log((c ? 'PASS ' : 'FAIL ') + n + (i ? ' | ' + i : '')); };
let server, chrome, ws, id = 0;
const pending = new Map();
const errs = [];
const dfvReqs = [];
const dfvResps = [];
const apiReqs = [];
const send = (method, params = {}) => new Promise((resolve, reject) => { const i = ++id; pending.set(i, { resolve, reject }); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async expr => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result?.value;
};
const waitFor = async (expr, ok, tries = 80, ms = 500) => {
  let v = null;
  for (let i = 0; i < tries; i++) { await delay(ms); try { v = await ev(expr); } catch {} if (ok(v)) return v; }
  return v;
};

// 頁面端腳本一律寫成自足的函式再用 toString() 送出（不可互相參照）。
function chartReady() { return !!document.querySelector('svg.terminal-chart'); }
function openLayerMenu() {
  const host = document.querySelector('#chart-layers');
  if (host) return { alreadyOpen: true };
  const toggle = document.querySelector('button.layer-menu-toggle');
  if (!toggle) return { error: 'no-toggle' };
  toggle.click();
  return { clicked: true };
}
function layerMenuState() {
  const host = document.querySelector('#chart-layers');
  return { open: !!host, buttons: host ? [...host.querySelectorAll('button')].map(b => b.textContent.trim()) : [] };
}
function layerButtonInfo() {
  const host = document.querySelector('#chart-layers');
  if (!host) return null;
  for (const b of host.querySelectorAll('button')) {
    if (b.textContent.indexOf('BTC_DFV') >= 0) return { text: b.textContent.trim(), pressed: b.getAttribute('aria-pressed') };
  }
  return null;
}
function clickLayerButton() {
  const host = document.querySelector('#chart-layers');
  if (!host) return false;
  for (const b of host.querySelectorAll('button')) {
    if (b.textContent.indexOf('BTC_DFV') >= 0) { b.click(); return true; }
  }
  return false;
}
function probeLine() {
  const g = document.querySelector('[data-testid="btc-dfv-line"]');
  if (!g) return null;
  const pl = g.querySelector('polyline');
  const pts = pl ? (pl.getAttribute('points') || '') : '';
  const nums = pts.trim().split(/\s+/).filter(Boolean);
  const ys = nums.map(function (p) { return Number(String(p).split(',')[1]); }).filter(function (n) { return Number.isFinite(n); });
  const svg = g.closest('svg');
  const svgRect = svg ? svg.getBoundingClientRect() : null;
  // 這條線畫在帶 clip-path 的 <g> 內，實際可見範圍是那個 clipPath 的 rect（不是整張 SVG）。
  let cp = g.getAttribute('clip-path') || '';
  if (!cp && g.parentNode && g.parentNode.getAttribute) cp = g.parentNode.getAttribute('clip-path') || '';
  const m = /url\(#([^)]+)\)/.exec(cp);
  let clip = null;
  if (m && svg) {
    const el = svg.querySelector('[id="' + m[1] + '"]');
    const r = el ? el.querySelector('rect') : null;
    if (r) clip = { y: Number(r.getAttribute('y')), h: Number(r.getAttribute('height')) };
  }
  return {
    hasPolyline: !!pl,
    pointCount: nums.length,
    stroke: g.getAttribute('stroke'),
    yMin: ys.length ? Math.min.apply(null, ys) : null,
    yMax: ys.length ? Math.max.apply(null, ys) : null,
    svgH: svgRect ? svgRect.height : null,
    clip: clip
  };
}
function lineGone() { return !document.querySelector('[data-testid="btc-dfv-line"]'); }
function selectBtcSymbol() {
  const list = document.querySelectorAll('button');
  for (const b of list) {
    const t = b.textContent || '';
    if (t.indexOf('BTC/USDT') >= 0 && t.indexOf('Bitcoin') >= 0) { b.click(); return true; }
  }
  return false;
}


const run = (fn) => '(' + fn.toString() + ')()';

try {
  server = spawn(NODE, ['server.mjs', '--port', String(PORT)], { cwd: ROOT, env: { ...process.env, TREND_WORKBENCH_DATA: dataDir }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let se = ''; server.stderr.on('data', d => { se += d.toString(); });
  let health = null;
  for (let i = 0; i < 60; i++) { try { const r = await fetch(base + '/health'); if (r.ok) { health = await r.json(); break; } } catch {} await delay(300); }
  check('本機服務啟動', !!health, se.slice(0, 120));

  chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=' + CDP, '--user-data-dir=' + profile, '--window-size=1500,950', 'about:blank'], { stdio: 'ignore', windowsHide: true });
  for (let i = 0; i < 60; i++) { try { const r = await fetch('http://127.0.0.1:' + CDP + '/json/version'); if (r.ok) break; } catch {} await delay(300); }
  const page = (await (await fetch('http://127.0.0.1:' + CDP + '/json/list')).json()).find(t => t.type === 'page');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
  ws.addEventListener('message', evt => {
    const m = JSON.parse(typeof evt.data === 'string' ? evt.data : Buffer.from(evt.data).toString());
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); return; }
    if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text || 'exception');
    if (m.method === 'Network.requestWillBeSent') {
      const u = String(m.params.request.url);
      if (u.includes('/api/')) apiReqs.push(u.replace(base, ''));
      if (u.includes('/api/btc-dfv')) dfvReqs.push(u.replace(base, ''));
    }
    if (m.method === 'Network.responseReceived' && String(m.params.response.url).includes('/api/btc-dfv')) {
      dfvResps.push(m.params.response.status + ' from=' + (/from=(\d+)/.exec(String(m.params.response.url)) || [])[1]);
    }
  });
  await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable');

  // app.js 不讀網址參數（location.search 0 命中），所以要在側欄真的點選 BTC/USDT。
  await send('Page.navigate', { url: base + '/' });
  const ready = await waitFor(run(chartReady), v => v === true, 160, 500);
  check('主工作台圖表載入', ready === true);
  check('可以在側欄點選 BTC/USDT', await ev(run(selectBtcSymbol)) === true);
  // 標的是否真的切過去，看實際發出的 K 線請求（app.js 不讀網址參數，DOM 上也沒有可靠的標的欄位）。
  let btcCandleReq = null;
  for (let i = 0; i < 120 && !btcCandleReq; i++) {
    await delay(500);
    btcCandleReq = apiReqs.find(u => /\/api\/(cached-)?candles\?/.test(u) && /symbol=BTC/i.test(u)) || null;
  }
  check('圖表已切到比特幣標的（實際發出 BTC K 線請求）', !!btcCandleReq, btcCandleReq || apiReqs.slice(-5).join(','));

  // 圖層工具列預設收合：先展開
  const opened = await ev(run(openLayerMenu));
  const menu = await waitFor(run(layerMenuState), v => !!v && v.open, 40, 400);
  check('可以展開圖層工具列', !!(menu && menu.open), JSON.stringify({ opened, menu: menu && { open: menu.open, n: menu.buttons.length } }));
  check('圖層工具列列出 BTC_DFV', !!(menu && menu.buttons.some(t => t.indexOf('BTC_DFV') >= 0)), JSON.stringify(menu && menu.buttons));

  const btnInfo = await waitFor(run(layerButtonInfo), v => !!v, 40, 400);
  check('BTC_DFV 圖層預設關閉', !!(btnInfo && btnInfo.pressed === 'false'), JSON.stringify(btnInfo));

  check('可以點擊 BTC_DFV 圖層按鈕', await ev(run(clickLayerButton)) === true);
  const pressed = await waitFor(run(layerButtonInfo), v => !!v && v.pressed === 'true', 40, 400);
  check('點擊後圖層切換為開啟', !!(pressed && pressed.pressed === 'true'), JSON.stringify(pressed));

  // 真實上游（CoinMetrics + blockchain.info/com）在流量大時可能慢到數十秒，等待放寬到 60 秒。
  const line = await waitFor(run(probeLine), v => !!v && v.pointCount > 0, 120, 500);
  const respInfo = 'responses=' + (dfvResps.join(',') || '(無)');
  check('主工作台有向伺服器索取 /api/btc-dfv', dfvReqs.length >= 1, dfvReqs.join(','));
  check('主圖出現 BTC_DFV 估值線', !!(line && line.hasPolyline && line.pointCount > 0), JSON.stringify(line) + ' ' + respInfo);
  check('估值線有實際資料點', !!(line && line.pointCount >= 10), 'points=' + (line && line.pointCount));
  check('估值線使用 CSS 變數而非硬寫色碼', !!(line && String(line.stroke || '').indexOf('var(--chart-btc-dfv') === 0), 'stroke=' + (line && line.stroke));
  // 3.11.33 的關鍵驗收：地板價通常遠低於現價，價格軸若沒把估值納進去，線會被 clip 裁掉、
  // 使用者實際看不到。這裡比對的是 clip rect（真正可見的繪圖區），不是整張 SVG。
  const inView = !!(line && line.yMin !== null && line.yMax !== null && (
    line.clip
      ? (line.yMin >= line.clip.y - 0.5 && line.yMax <= line.clip.y + line.clip.h + 0.5)
      : (line.svgH !== null && line.yMin >= 0 && line.yMax <= line.svgH)
  ));
  check('估值線落在可見繪圖區內（未被裁掉）', inView,
    'yMin=' + (line && line.yMin) + ' yMax=' + (line && line.yMax) + ' clip=' + JSON.stringify(line && line.clip) + ' svgH=' + (line && line.svgH));

  await ev(run(clickLayerButton));
  const gone = await waitFor(run(lineGone), v => v === true, 40, 400);
  check('關閉圖層後估值線消失', gone === true);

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
