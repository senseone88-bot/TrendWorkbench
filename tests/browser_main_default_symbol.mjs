// 守門：主工作台（public/index.html）啟動時預設載入 BTC。
// public/app.js 是外部預先建置的 minified bundle，初始標的是用 tools/patch_default_btc.mjs
// 以字串層修補改成 crypto:BTCUSDT；這支測試用真實伺服器 + headless Chrome 驗實際畫面。
// 不攔截 /api/*，走真實上游；資料目錄以 TREND_WORKBENCH_DATA 隔離，不碰使用者的 data/。
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const ROOT = process.env.TW_ROOT || process.cwd();
const NODE = process.env.TW_NODE || process.execPath;
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 44021, CDP = 9421, base = 'http://127.0.0.1:' + PORT;
const dataDir = mkdtempSync(join(tmpdir(), 'tw-default-btc-'));
const profile = mkdtempSync(join(tmpdir(), 'tw-default-btc-chrome-'));
const out = []; const check = (n, c, i = '') => { out.push([c ? 'PASS' : 'FAIL', n, i]); console.log((c ? 'PASS ' : 'FAIL ') + n + (i ? ' | ' + i : '')); };
let server, chrome, ws, id = 0; const pending = new Map(); const errs = [];
let ev, waitEval;
try {
  // ---- 靜態檢查：修補在場、腳本冪等 ----
  const bundle = readFileSync(join(ROOT, 'public', 'app.js'), 'utf8');
  check('app.js 已套用預設 BTC 修補', bundle.includes('twDefBtc=>twDefBtc.id==="crypto:BTCUSDT"') && !bundle.includes('(0,Q.useState)(er[0])'), 'guard=' + bundle.includes('twDefBtc=>'));
  const dry = spawnSync(NODE, [join(ROOT, 'tools', 'patch_default_btc.mjs'), '--dry-run'], { encoding: 'utf8', cwd: ROOT });
  check('修補腳本重跑冪等（--dry-run 回報已套用）', dry.status === 0 && /已套用/.test(dry.stdout || ''), (dry.stdout || dry.stderr || '').trim().slice(0, 200));

  server = spawn(NODE, ['server.mjs', '--port', String(PORT)], { cwd: ROOT, env: { ...process.env, TREND_WORKBENCH_DATA: dataDir }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let se = ''; server.stderr.on('data', d => se += d.toString());
  let health; for (let i = 0; i < 50; i++) { try { const r = await fetch(base + '/health'); if (r.ok) { health = await r.json(); break; } } catch {} await delay(300); }
  check('isolated server up', !!health, se.slice(0, 100));
  chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=' + CDP, '--user-data-dir=' + profile, '--window-size=1500,950', 'about:blank'], { stdio: 'ignore', windowsHide: true });
  for (let i = 0; i < 50; i++) { try { const r = await fetch('http://127.0.0.1:' + CDP + '/json/version'); if (r.ok) break; } catch {} await delay(300); }
  const page = (await (await fetch('http://127.0.0.1:' + CDP + '/json/list')).json()).find(t => t.type === 'page');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
  const send = (method, params = {}) => new Promise((resolve, reject) => { const i = ++id; pending.set(i, { resolve, reject }); ws.send(JSON.stringify({ id: i, method, params })); });
  ws.addEventListener('message', e => {
    const m = JSON.parse(typeof e.data === 'string' ? e.data : Buffer.from(e.data).toString());
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); return; }
    if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text || 'exception');
  });
  await send('Runtime.enable'); await send('Page.enable');
  ev = async expr => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result?.value; };
  waitEval = async (expr, ok, tries = 60, ms = 500) => { let v = null; for (let i = 0; i < tries; i++) { await delay(ms); try { v = await ev(expr); } catch {} if (ok(v)) return v; } return v; };

  const SNAP = `(()=>{
    const sel = document.querySelector('.instrument-selector');
    const row = document.querySelector('.watch-row.selected .asset-symbol');
    const src = document.querySelector('.data-source');
    const body = document.body.innerText || '';
    return {
      selector: sel ? (sel.innerText || '').replace(/\\s+/g, ' ').trim() : null,
      market: row ? (row.className || '') : null,
      rowText: row ? (row.innerText || '').trim() : null,
      source: src ? (src.innerText || '').replace(/\\s+/g, ' ').trim() : null,
      error: /載入失敗|無法取得|暫無有效|等待行情源/.test(body),
    };
  })()`;

  // ---- 第一次載入 ----
  await send('Page.navigate', { url: base + '/' });
  await waitEval('!!document.querySelector(".instrument-selector")', v => v === true);
  const s1 = await waitEval(SNAP, v => v && v.selector && !v.error, 80, 500);
  check('啟動後標的欄顯示 BTC', !!s1 && /BTC/.test(s1.selector || ''), JSON.stringify(s1 && s1.selector));
  check('啟動後市場為加密貨幣（選取列 class 含 crypto）', !!s1 && /crypto/.test(s1.market || ''), JSON.stringify(s1 && { market: s1.market, rowText: s1.rowText }));
  check('BTC K 線實際載入（無錯誤、已有行情源）', !!s1 && s1.error === false && !!s1.source && !/等待行情源/.test(s1.source), JSON.stringify(s1 && s1.source));

  // ---- 重新整理後仍是 BTC ----
  await send('Page.navigate', { url: base + '/' });
  await waitEval('!!document.querySelector(".instrument-selector")', v => v === true);
  const s2 = await waitEval(SNAP, v => v && v.selector && !v.error, 80, 500);
  check('重新整理後仍是 BTC', !!s2 && /BTC/.test(s2.selector || '') && /crypto/.test(s2.market || ''), JSON.stringify(s2 && { selector: s2.selector, market: s2.market }));

  // ---- er 順序未動：切到外匯仍是美元指數 ----
  const clicked = await ev('(()=>{const el=Array.from(document.querySelectorAll(".market-menu button")).find(b=>(b.innerText||"").includes("外匯")); if(!el) return false; el.click(); return true;})()');
  check('市場選單有「外匯」且可點選', clicked === true);
  const fx = await waitEval('(()=>{const b=document.body.innerText||"";return { hasDxy: b.includes("美元指數"), err: /載入失敗|無法取得|暫無有效/.test(b) };})()', v => v && v.hasDxy && !v.err, 60, 500);
  check('切到外匯仍是美元指數（預設清單順序未變）', !!fx && fx.hasDxy === true && fx.err === false, JSON.stringify(fx));

  check('無 runtime 例外', errs.length === 0, errs.slice(0, 3).join(' ;; ').slice(0, 300));
} catch (e) { console.log('TEST ERROR', e && e.stack || e); out.push(['FAIL', 'exception', String(e)]); }
finally {
  try { ws?.close(); } catch {}
  if (chrome?.pid) try { spawnSync('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
  if (server?.pid) try { spawnSync('taskkill', ['/PID', String(server.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
  try { rmSync(dataDir, { recursive: true, force: true }); } catch {}
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
}
const fails = out.filter(x => x[0] === 'FAIL');
console.log('SUMMARY pass=' + (out.length - fails.length) + ' fail=' + fails.length);
process.exit(fails.length ? 1 : 0);
