import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// 「加密清單可顯示在常用標的」的端到端驗收：
//   1. 資料來源 /api/symbols?market=crypto 回完整加密清單（Binance USDT 現貨掛牌）
//   2. 主介面側欄「常用標的」在加密市場列出完整清單（不再只有 6 檔）
//   3. 搜尋視窗空查詢時的「常用標的」區塊也列出完整清單
//   4. 點清單中的任一幣可切換主圖表，且全程無執行期例外
const ROOT = process.env.TW_ROOT || process.cwd();
const NODE = process.env.TW_NODE || process.execPath;
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 43927, CDP = 9363, base = 'http://127.0.0.1:' + PORT;
const dataDir = mkdtempSync(join(tmpdir(), 'crypto-popular-'));
const profile = mkdtempSync(join(tmpdir(), 'crypto-popular-chrome-'));
const out = [];
const check = (n, c, i = '') => { out.push([c ? 'PASS' : 'FAIL', n, i]); console.log((c ? 'PASS ' : 'FAIL ') + n + (i ? ' | ' + i : '')); };
let server, chrome, ws, id = 0; const pending = new Map(); const errs = [];
const send = (method, params = {}) => new Promise((resolve, reject) => { const i = ++id; pending.set(i, { resolve, reject }); ws.send(JSON.stringify({ id: i, method, params })); });
let ev, waitEval;
try {
  server = spawn(NODE, ['server.mjs', '--port', String(PORT)], { cwd: ROOT, env: { ...process.env, TREND_WORKBENCH_DATA: dataDir }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let se = ''; server.stderr.on('data', d => se += d.toString());
  let health; for (let i = 0; i < 50; i++) { try { const r = await fetch(base + '/health'); if (r.ok) { health = await r.json(); break; } } catch {} await delay(300); }
  check('isolated server up', !!health, se.slice(0, 120));
  chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=' + CDP, '--user-data-dir=' + profile, '--window-size=1500,950', 'about:blank'], { stdio: 'ignore', windowsHide: true });
  for (let i = 0; i < 50; i++) { try { const r = await fetch('http://127.0.0.1:' + CDP + '/json/version'); if (r.ok) break; } catch {} await delay(300); }
  const page = (await (await fetch('http://127.0.0.1:' + CDP + '/json/list')).json()).find(t => t.type === 'page');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
  ws.addEventListener('message', evt => {
    const m = JSON.parse(typeof evt.data === 'string' ? evt.data : Buffer.from(evt.data).toString());
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); return; }
    if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text || 'exception');
  });
  await send('Runtime.enable'); await send('Page.enable');
  ev = async expr => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result?.value; };
  waitEval = async (expr, ok, tries = 80, ms = 400) => { let v = null; for (let i = 0; i < tries; i++) { await delay(ms); try { v = await ev(expr); } catch {} if (ok(v)) return v; } return v; };

  // 先開啟頁面（後面的 fetch 才有同源 base）
  await send('Page.navigate', { url: base + '/' });

  // ---- 1. 資料來源：完整加密清單 ----
  const apiSym = await ev('(async()=>{ const r=await fetch("/api/symbols?market=crypto"); const j=await r.json(); const s=(j.symbols||[]).map(x=>x.symbol); const p=Array.isArray(j.popular)?j.popular:[]; return { status:r.status, n:s.length, src:j.source, hasBtc:s.includes("BTCUSDT"), hasEth:s.includes("ETHUSDT"), hasSol:s.includes("SOLUSDT"), dup:s.length-new Set(s).size, badQuote:s.filter(x=>!/USDT$/.test(x)).length, sample:s.slice(0,6), popular:p, popularN:p.length }; })()');
  console.log('API_SYMBOLS', JSON.stringify(apiSym).slice(0, 400));
  check('api returns the popular ranking (server-side market-cap order)', apiSym && apiSym.popularN >= 20 && apiSym.popular[0] === 'BTC', 'n=' + (apiSym ? apiSym.popularN : 0) + ' first=' + (apiSym && apiSym.popular && apiSym.popular[0]));
  check('GET /api/symbols?market=crypto returns the full crypto list', apiSym && apiSym.status === 200 && apiSym.n >= 400 && apiSym.hasBtc && apiSym.hasEth && apiSym.hasSol && apiSym.dup === 0 && apiSym.badQuote === 0, JSON.stringify(apiSym).slice(0, 300));

  // ---- 2. 主介面側欄「常用標的」：加密市場列出完整清單 ----
  const sideRows = await waitEval('(()=>{ const rows=[...document.querySelectorAll(".watch-list .watch-row")].map(r=>r.innerText.replace(/\\s+/g," ").trim()); const tab=[...document.querySelectorAll(".sidebar-tabs button")].map(b=>b.innerText.replace(/\\s+/g," ").trim()); return { rows, tab, n:rows.length }; })()', v => v && v.n >= 200, 120, 500);
  console.log('SIDEBAR', JSON.stringify(sideRows).slice(0, 500));
  check('sidebar 常用標的 lists the full crypto list (not just 6 coins)', sideRows && sideRows.n >= 400 && sideRows.rows.some(r => r.indexOf('BTC/USDT') >= 0) && sideRows.rows.some(r => r.indexOf('ETH/USDT') >= 0), 'n=' + (sideRows ? sideRows.n : 0));
  check('sidebar 常用標的 keeps the popular coins at the top', sideRows && sideRows.rows.length && sideRows.rows[0].indexOf('BTC/USDT') >= 0, sideRows && sideRows.rows[0]);
  // 側欄順序必須跟著伺服器提供的市值排名走（3.11.20：排名可由 CI 定期更新）
  const sideBase = sideRows && sideRows.rows.map(r => (r.match(/([A-Z0-9]+)\/USDT/) || [])[1]).filter(Boolean);
  const wantBase = (apiSym && apiSym.popular || []).slice(0, 5);
  check('sidebar order follows the server-side ranking', sideBase && wantBase.length === 5 && wantBase.every((b, i) => sideBase[i] === b), 'side=' + (sideBase || []).slice(0, 5).join(',') + ' want=' + wantBase.join(','));
  check('sidebar 常用標的 tab is present', sideRows && sideRows.tab.some(t => t.indexOf('常用標的') >= 0), JSON.stringify(sideRows && sideRows.tab));

  // ---- 3. 點清單中的冷門幣可切換主圖表 ----
  const STATIC = ['BTC', 'ETH', 'SOL', 'BNB', 'XRP', 'DOGE'];
  const WANT = (sideRows && sideRows.rows.map(r => (r.match(/([A-Z0-9]+)\/USDT/) || [])[1]).filter(Boolean).find(s => s && STATIC.indexOf(s) < 0)) || '';
  console.log('TARGET', WANT);
  await ev('(()=>{ const want=' + JSON.stringify(WANT) + '; const b=[...document.querySelectorAll(".watch-list .watch-row button")].find(x=>(x.innerText||"").indexOf(want)>=0); if(b) b.click(); })()');
  const switched = await waitEval('(()=>{ const sel=document.querySelector(".watch-list .watch-row.selected"); const ident=document.querySelector(".instrument-identity") ? document.querySelector(".instrument-identity").innerText.replace(/\\s+/g," ").trim() : ""; return { sel: sel?sel.innerText.replace(/\\s+/g," ").trim():"", ident }; })()', v => v && ((v.ident || '') + ' ' + (v.sel || '')).indexOf(WANT) >= 0, 60, 400);
  console.log('SWITCHED', JSON.stringify(switched).slice(0, 300));
  check('clicking a coin in the full crypto list switches the main chart', switched && ((switched.ident + ' ' + switched.sel).indexOf(WANT) >= 0), JSON.stringify(switched).slice(0, 250));

  // ---- 4. 搜尋視窗空查詢時的「常用標的」 ----
  await ev('(()=>{ const b=document.querySelector(".global-search"); if(b) b.click(); })()');
  const modalOpen = await waitEval('(()=>{ const m=document.querySelector(".search-modal"); return m ? { open: true, markets:[...m.querySelectorAll(".search-markets button")].map(b=>b.innerText.replace(/\\s+/g," ").trim()) } : { open: false }; })()', v => v && v.open && v.markets.length > 1, 40, 300);
  check('search modal opens with market filters', modalOpen && modalOpen.open && modalOpen.markets.length > 1, JSON.stringify(modalOpen && modalOpen.markets).slice(0, 250));
  await ev('(()=>{ const b=[...document.querySelectorAll(".search-modal .search-markets button")].find(x=>(x.innerText||"").indexOf("加密貨幣")>=0); if(b) b.click(); })()');
  const modalRows = await waitEval('(()=>{ const m=document.querySelector(".search-modal"); if(!m) return null; const sp=m.querySelector(".search-markets span"); const label=sp?sp.innerText:""; const syms=[...m.querySelectorAll(".search-results .search-result-symbol")].map(e=>e.innerText.trim()); return { label, n:syms.length, syms:syms.slice(0,8), hasBtc:syms.some(s=>s.indexOf("BTC/USDT")>=0), bad:syms.filter(s=>!s.endsWith("/USDT")).slice(0,5) }; })()', v => v && v.n >= 400, 80, 400);
  console.log('MODAL', JSON.stringify(modalRows).slice(0, 500));
  check('search modal 常用標的 shows the full crypto list', modalRows && modalRows.n >= 400 && modalRows.hasBtc && modalRows.bad.length === 0 && modalRows.label.indexOf('常用標的') >= 0, JSON.stringify(modalRows).slice(0, 300));

  // ---- 5. 搜尋視窗輸入關鍵字仍可用 ----
  await ev('(()=>{ const i=document.querySelector(".search-modal .modal-search-input input"); if(i){ const set=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,"value").set; set.call(i,"pepe"); i.dispatchEvent(new Event("input",{bubbles:true})); } })()');
  const searched = await waitEval('(()=>{ const m=document.querySelector(".search-modal"); if(!m) return null; const syms=[...m.querySelectorAll(".search-results .search-result-symbol")].map(e=>e.innerText.trim()); const sp=m.querySelector(".search-markets span"); return { n:syms.length, syms:syms.slice(0,5), label:sp?sp.innerText:"" }; })()', v => v && v.n >= 1, 60, 400);
  console.log('SEARCHED', JSON.stringify(searched).slice(0, 400));
  check('typing in the search modal still filters the crypto list', searched && searched.n >= 1 && searched.syms.some(s => s.indexOf('PEPE') >= 0), JSON.stringify(searched).slice(0, 250));

  check('no runtime exceptions on main app with full crypto list', errs.length === 0, errs.slice(0, 3).join(' ;; ').slice(0, 300));
} catch (e) { console.log('TEST ERROR', e && e.stack || e); out.push(['FAIL', 'exception', String(e)]); }
finally {
  if (ws) try { ws.close(); } catch {}
  if (chrome?.pid) try { spawnSync('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
  if (server?.pid) try { spawnSync('taskkill', ['/PID', String(server.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
  try { rmSync(dataDir, { recursive: true, force: true }); } catch {}
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
}
const fails = out.filter(x => x[0] === 'FAIL');
console.log('SUMMARY pass=' + (out.length - fails.length) + ' fail=' + fails.length);
process.exit(fails.length ? 1 : 0);
