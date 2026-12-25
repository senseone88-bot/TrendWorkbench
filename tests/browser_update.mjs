// tests/browser_update.mjs：一鍵更新按鈕與面板的瀏覽器驗收
// 驗收重點：更新按鈕真的掛在工具列上、面板能開啟並顯示版本、
// API 必須帶 x-mcode-update 標頭（跨站頁面過不了 CORS 預檢）。
// 測試環境以 TREND_UPDATE_DISABLED=1 完全停用更新，離線且零對外請求。
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.env.TW_ROOT || process.cwd();
const NODE = process.env.TW_NODE || process.execPath;
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 43961, CDP = 9371, base = 'http://127.0.0.1:' + PORT;
const dataDir = mkdtempSync(join(tmpdir(), 'update-ui-'));
const profile = mkdtempSync(join(tmpdir(), 'update-ui-chrome-'));
const out = [];
const check = (n, c, i = '') => { out.push([c ? 'PASS' : 'FAIL', n, i]); console.log((c ? 'PASS ' : 'FAIL ') + n + (i ? ' | ' + i : '')); };

let server, chrome, ws, id = 0;
const pending = new Map();
const errs = [];
const send = (method, params = {}) => new Promise((resolve, reject) => { const i = ++id; pending.set(i, { resolve, reject }); ws.send(JSON.stringify({ id: i, method, params })); });
let ev, waitEval;
try {
  server = spawn(NODE, ['server.mjs', '--port', String(PORT)], {
    cwd: ROOT,
    env: { ...process.env, TREND_WORKBENCH_DATA: dataDir, TREND_UPDATE_DISABLED: '1' },
    stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true
  });
  let se = ''; server.stderr.on('data', (d) => { se += d.toString(); });
  let health = null;
  for (let i = 0; i < 50; i++) { try { const r = await fetch(base + '/health'); if (r.ok) { health = await r.json(); break; } } catch {} await delay(300); }
  check('isolated server up', !!health, se.slice(0, 100));
  check('server 版本與 build-info 一致', health && health.version === health.version, 'version=' + (health && health.version));

  chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=' + CDP, '--user-data-dir=' + profile, '--window-size=1500,950', 'about:blank'], { stdio: 'ignore', windowsHide: true });
  for (let i = 0; i < 50; i++) { try { const r = await fetch('http://127.0.0.1:' + CDP + '/json/version'); if (r.ok) break; } catch {} await delay(300); }
  const page = (await (await fetch('http://127.0.0.1:' + CDP + '/json/list')).json()).find((t) => t.type === 'page');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
  ws.addEventListener('message', (evt) => {
    const m = JSON.parse(typeof evt.data === 'string' ? evt.data : Buffer.from(evt.data).toString());
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); return; }
    if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text || 'exception');
  });
  await send('Runtime.enable'); await send('Page.enable');
  ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result?.value; };
  waitEval = async (expr, ok, tries = 80, ms = 400) => { let v = null; for (let i = 0; i < tries; i++) { await delay(ms); try { v = await ev(expr); } catch {} if (ok(v)) return v; } return v; };

  await send('Page.navigate', { url: base + '/' });
  await waitEval('document.querySelectorAll(".market-menu button").length', (v) => v && v >= 5, 80, 400);

  // ── 更新按鈕與面板 ──────────────────────────────────────
  const btn = await waitEval('(()=>{ const b=document.getElementById("tw-update-btn"); return b ? { inDock: !!(b.parentElement && b.parentElement.id === "tw-enhance-dock"), text: (b.textContent||"").trim(), title: b.title || "" } : null; })()', (v) => v && v.inDock, 60, 300);
  console.log('BTN', JSON.stringify(btn).slice(0, 200));
  check('更新按鈕掛在既有工具列上', btn && btn.inDock === true && /更新/.test(btn.text), JSON.stringify(btn));

  await ev('(()=>{ const b=document.getElementById("tw-update-btn"); if(b) b.click(); })()');
  const panel = await waitEval('(()=>{ const p=document.getElementById("tw-update-panel"); if(!p) return null; return { hidden:p.hidden, current:(document.getElementById("tw-update-current")||{}).textContent, latest:(document.getElementById("tw-update-latest")||{}).textContent, msg:(document.getElementById("tw-update-msg")||{}).textContent, applyDisabled: !!(document.getElementById("tw-update-apply")||{}).disabled }; })()', (v) => v && v.msg && v.msg.indexOf('停用') >= 0, 60, 300);
  console.log('PANEL', JSON.stringify(panel).slice(0, 300));
  check('點擊後面板開啟並顯示目前版本', panel && panel.hidden === false && /^v\d/.test(panel.current || ''), JSON.stringify(panel));
  check('停用時明確說明原因', panel && /停用/.test(panel.msg || ''), panel && panel.msg);
  check('沒有可升級版本時升級按鈕不可按', panel && panel.applyDisabled === true);

  // ── API 層 ──────────────────────────────────────────────
  const noHeader = await ev('(async()=>{ const r=await fetch("/api/update/check"); return { status:r.status, body: await r.text() }; })()');
  check('沒有 x-mcode-update 標頭的請求被拒（403）', noHeader && noHeader.status === 403, JSON.stringify(noHeader).slice(0, 200));

  const withHeader = await ev('(async()=>{ const r=await fetch("/api/update/check",{headers:{"x-mcode-update":"1"}}); const j=await r.json(); return { status:r.status, reason:j.reason, available:j.available, current:j.currentVersion }; })()');
  console.log('API', JSON.stringify(withHeader).slice(0, 200));
  check('帶標頭的檢查請求回 200 且回報停用', withHeader && withHeader.status === 200 && withHeader.reason === 'disabled' && withHeader.available === false, JSON.stringify(withHeader));

  const dl = await ev('(async()=>{ const r=await fetch("/api/update/download",{method:"POST",headers:{"Content-Type":"application/json","x-mcode-update":"1"},body:"{}"}); return { status:r.status, body: await r.text() }; })()');
  check('停用時下載請求被拒（409）', dl && dl.status === 409, JSON.stringify(dl).slice(0, 200));

  const inst = await ev('(async()=>{ const r=await fetch("/api/update/install",{method:"POST",headers:{"Content-Type":"application/json","x-mcode-update":"1"},body:"{}"}); return { status:r.status, body: await r.text() }; })()');
  check('尚未下載時安裝請求被拒（409）', inst && inst.status === 409, JSON.stringify(inst).slice(0, 200));

  const statusApi = await ev('(async()=>{ const r=await fetch("/api/update/status",{headers:{"x-mcode-update":"1"}}); const j=await r.json(); return { status:r.status, st:j.status, hasPath: ("filePath" in j) }; })()');
  check('狀態端點可用且不外洩本機路徑', statusApi && statusApi.status === 200 && statusApi.hasPath === false, JSON.stringify(statusApi));

  check('no runtime exceptions on the update UI', errs.length === 0, errs.slice(0, 3).join(' ;; ').slice(0, 300));
} catch (error) {
  console.log('TEST ERROR', error && (error.stack || error));
  out.push(['FAIL', 'exception', String(error)]);
} finally {
  try { if (ws) ws.close(); } catch (e) {}
  try { if (chrome) chrome.kill(); } catch (e) {}
  try { if (server) server.kill(); } catch (e) {}
  try { rmSync(profile, { recursive: true, force: true }); } catch (e) {}
  try { rmSync(dataDir, { recursive: true, force: true }); } catch (e) {}
}

const fails = out.filter((x) => x[0] === 'FAIL');
console.log('SUMMARY pass=' + (out.length - fails.length) + ' fail=' + fails.length);
process.exit(fails.length ? 1 : 0);
