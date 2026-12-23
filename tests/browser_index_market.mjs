import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const ROOT = process.env.TW_ROOT || process.cwd();
const NODE = process.env.TW_NODE || process.execPath;
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 43909, CDP = 9359, base = 'http://127.0.0.1:' + PORT;
const dataDir = mkdtempSync(join(tmpdir(), 'idx-market-'));
const profile = mkdtempSync(join(tmpdir(), 'idx-market-chrome-'));
const out=[]; const check=(n,c,i='')=>{out.push([c?'PASS':'FAIL',n,i]);console.log((c?'PASS ':'FAIL ')+n+(i?' | '+i:''));};
let server, chrome, ws, id=0; const pending=new Map(); const errs=[];
const send = (method, params={}) => new Promise((resolve, reject) => { const i=++id; pending.set(i,{resolve,reject}); ws.send(JSON.stringify({ id:i, method, params })); });
let ev, waitEval;
try {
  server = spawn(NODE, ['server.mjs','--port',String(PORT)], { cwd: ROOT, env: { ...process.env, TREND_WORKBENCH_DATA: dataDir }, stdio: ['ignore','pipe','pipe'], windowsHide: true });
  let se=''; server.stderr.on('data', d => se += d.toString());
  let health; for (let i=0;i<50;i++){ try { const r=await fetch(base+'/health'); if(r.ok){ health=await r.json(); break; } } catch {} await delay(300); }
  check('isolated server up', !!health, se.slice(0,100));
  chrome = spawn(CHROME, ['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--remote-debugging-port='+CDP,'--user-data-dir='+profile,'--window-size=1500,950','about:blank'], { stdio:'ignore', windowsHide:true });
  for (let i=0;i<50;i++){ try { const r=await fetch('http://127.0.0.1:'+CDP+'/json/version'); if(r.ok){ break; } } catch {} await delay(300); }
  const page = (await (await fetch('http://127.0.0.1:'+CDP+'/json/list')).json()).find(t=>t.type==='page');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
  ws.addEventListener('message', evt => {
    const m = JSON.parse(typeof evt.data === 'string' ? evt.data : Buffer.from(evt.data).toString());
    if (m.id && pending.has(m.id)) { const p=pending.get(m.id); pending.delete(m.id); m.error?p.reject(new Error(m.error.message)):p.resolve(m.result); return; }
    if (m.method==='Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text || 'exception');
  });
  await send('Runtime.enable'); await send('Page.enable');
  ev = async expr => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result?.value; };
  waitEval = async (expr, ok, tries=80, ms=400) => { let v=null; for (let i=0;i<tries;i++){ await delay(ms); try { v = await ev(expr); } catch {} if (ok(v)) return v; } return v; };

  // ---- API checks ----
  await send('Page.navigate', { url: base + '/' });
  await waitEval('document.querySelectorAll(".market-menu button").length', v => v && v >= 5, 80, 400);
  const apiSearch = await ev(`(async()=>{ const r=await fetch("/api/search?market=index&q="); const j=await r.json(); return { status:r.status, n:(j.results||[]).length, syms:(j.results||[]).map(x=>x.symbol) }; })()`);
  check('GET /api/search?market=index returns 22 index instruments', apiSearch && apiSearch.status === 200 && apiSearch.n === 22 && apiSearch.syms.indexOf('^TWII') >= 0 && apiSearch.syms.indexOf('^GSPC') >= 0 && apiSearch.syms.indexOf('^N225') >= 0 && apiSearch.syms.indexOf('000001.SS') >= 0, JSON.stringify(apiSearch).slice(0, 300));
  const apiSearchQ = await ev(`(async()=>{ const r=await fetch("/api/search?market=index&q=" + encodeURIComponent("道瓊")); const j=await r.json(); return (j.results||[]).map(x=>x.symbol + ':' + x.name); })()`);
  check('index search by Chinese keyword works (道瓊 → ^DJI)', Array.isArray(apiSearchQ) && apiSearchQ.some(x => x.indexOf('^DJI') === 0 && x.indexOf('道瓊工業指數') > 0), JSON.stringify(apiSearchQ));
  const apiCandles = await ev(`(async()=>{ const r=await fetch("/api/candles?market=index&symbol=" + encodeURIComponent("^TWII") + "&interval=1d&limit=800"); const j=await r.json(); return { status:r.status, n:(j.candles||[]).length, name:j.instrument && j.instrument.name, sym:j.instrument && j.instrument.symbol, cur:j.instrument && j.instrument.currency, src:j.source, ivs:j.availableIntervals || j.availableIntervals }; })()`);
  console.log('APICANDLES', JSON.stringify(apiCandles).slice(0, 400));
  check('GET /api/candles market=index ^TWII returns 800 daily candles with Chinese name', apiCandles && apiCandles.status === 200 && apiCandles.n >= 600 && apiCandles.sym === '^TWII' && apiCandles.name === '台灣加權指數' && /Yahoo Finance 指數行情/.test(apiCandles.src || ''), JSON.stringify(apiCandles).slice(0, 300));

  // ---- main app: market nav + index market ----
  const nav = await ev(`(()=>{ const btns=[...document.querySelectorAll(".market-menu button")].map(b=>b.innerText.replace(/\\s+/g,' ').trim()); return { btns, hasIndex: btns.some(t => t.indexOf('各國指數') >= 0) }; })()`);
  console.log('NAV', JSON.stringify(nav).slice(0, 400));
  check('main market navigation includes 各國指數 (GLOBAL INDICES) button', nav && nav.hasIndex === true && nav.btns.length >= 6, JSON.stringify(nav).slice(0, 300));
  await ev(`(()=>{ const b=[...document.querySelectorAll(".market-menu button")].find(x=>(x.innerText||"").indexOf('各國指數')>=0); if(b) b.click(); })()`);
  const mainIdx = await waitEval(`(()=>{ const rows=[...document.querySelectorAll(".watch-list .watch-row")].map(r=>r.innerText.replace(/\\s+/g,' ').trim()); const sel=document.querySelector(".watch-list .watch-row.selected"); const ident=document.querySelector(".instrument-identity") ? document.querySelector(".instrument-identity").innerText.replace(/\\s+/g,' ').trim() : ""; const price=document.querySelector(".quote-price strong") ? document.querySelector(".quote-price strong").innerText.trim() : ""; return { rows, sel: sel ? sel.innerText.replace(/\\s+/g,' ').trim() : "", ident, price }; })()`, v => v && v.rows.length >= 10 && v.sel && v.sel.indexOf('^TWII') >= 0 && v.ident.indexOf('^TWII') >= 0 && v.price && v.price !== '—', 80, 500);
  console.log('MAIN_IDX', JSON.stringify(mainIdx).slice(0, 600));
  check('clicking 各國指數 auto-loads ^TWII and shows all-index watchlist', mainIdx && mainIdx.rows.length === 22 && mainIdx.rows.some(r => r.indexOf('道瓊工業指數') >= 0) && mainIdx.rows.some(r => r.indexOf('日經225指數') >= 0) && mainIdx.sel.indexOf('^TWII') >= 0 && mainIdx.price && mainIdx.price !== '—', JSON.stringify(mainIdx).slice(0, 400));
  await ev(`(()=>{ const b=[...document.querySelectorAll(".watch-list .watch-row button")].find(x=>(x.innerText||"").indexOf('標普 500 指數')>=0); if(b) b.click(); })()`);
  const mainSp = await waitEval(`(()=>{ const sel=document.querySelector(".watch-list .watch-row.selected"); const ident=document.querySelector(".instrument-identity") ? document.querySelector(".instrument-identity").innerText.replace(/\\s+/g,' ').trim() : ""; const price=document.querySelector(".quote-price strong") ? document.querySelector(".quote-price strong").innerText.trim() : ""; return { sel: sel ? sel.innerText.replace(/\\s+/g,' ').trim() : "", ident, price }; })()`, v => v && v.sel && v.sel.indexOf('^GSPC') >= 0 && v.ident.indexOf('^GSPC') >= 0 && v.price && v.price !== '—', 80, 500);
  console.log('MAIN_SP', JSON.stringify(mainSp).slice(0, 400));
  check('clicking 標普 500 指數 in watchlist switches main chart to ^GSPC with quote', mainSp && mainSp.sel.indexOf('^GSPC') >= 0 && mainSp.ident.indexOf('標普 500 指數') >= 0 && mainSp.price && mainSp.price !== '—', JSON.stringify(mainSp).slice(0, 300));
  check('no runtime exceptions on main app with index market', errs.length === 0, errs.slice(0,3).join(' ;; ').slice(0, 300));

  // ---- standalone chart: index market ----
  await send('Page.navigate', { url: base + '/lw-lab.html' });
  await waitEval('window.__lwLab && __lwLab.snapshot()', v => v && v.candles > 0 && !v.loading, 80, 500);
  const lwOpts = await ev(`(()=>{ const sel=document.getElementById("lab-market"); return { opts:[...sel.options].map(o=>({v:o.value,t:o.textContent})), def:__lwLab.state.symbol }; })()`);
  check('standalone chart market select includes 各國指數 option', lwOpts && lwOpts.opts.some(o => o.v === 'index' && o.t === '各國指數'), JSON.stringify(lwOpts.opts).slice(0, 300));
  await ev(`(()=>{ const sel=document.getElementById("lab-market"); sel.value="index"; sel.dispatchEvent(new Event("change",{bubbles:true})); })()`);
  const lwIdxExpr = `(()=>{ const s=__lwLab.snapshot(); return { loading:s.loading, market:s.market, sym:s.symbol, candles:s.candles, inst:document.getElementById("lab-instrument").innerText, input:document.getElementById("lab-symbol").value, dl:[...document.getElementById("lab-symbols").options].map(o=>o.value) }; })()`;
  const lwIdxReady = v => v && v.market === 'index' && v.sym === '^TWII' && v.candles > 0 && !v.loading;
  let lwIdx = await waitEval(lwIdxExpr, lwIdxReady, 150, 500);
  if (!lwIdxReady(lwIdx)) {
    // 上游暫時逾時時按一次重新載入再等，避免單次網路抖動就判定失敗
    await ev('(()=>{ const b=document.getElementById("lab-reload"); if(b) b.click(); })()').catch(()=>{});
    lwIdx = await waitEval(lwIdxExpr, lwIdxReady, 150, 500);
  }
  console.log('LW_IDX', JSON.stringify(lwIdx).slice(0, 500));
  console.log('LW_DIAG', JSON.stringify(await ev('(()=>{ const s=__lwLab.snapshot(); return { errors:s.errors, dlN:(document.getElementById("lab-symbols")||{options:[]}).options.length }; })()').catch(()=>null)).slice(0, 400));
  check('standalone chart switching to 各國指數 auto-loads default ^TWII', lwIdx && lwIdx.market === 'index' && lwIdx.sym === '^TWII' && lwIdx.input === '^TWII' && lwIdx.candles >= 600 && lwIdx.inst.indexOf('台灣加權指數') >= 0, JSON.stringify(lwIdx).slice(0, 300));
  await ev(`(()=>{ const si=document.getElementById("lab-symbol"); si.value="^GSPC"; si.dispatchEvent(new Event("change",{bubbles:true})); })()`);
  const lwSpExpr = `(()=>{ const s=__lwLab.snapshot(); return { loading:s.loading, sym:s.symbol, candles:s.candles, inst:document.getElementById("lab-instrument").innerText }; })()`;
  const lwSpReady = v => v && v.sym === '^GSPC' && v.candles > 0 && !v.loading;
  let lwSp = await waitEval(lwSpExpr, lwSpReady, 120, 500);
  if (!lwSpReady(lwSp)) {
    await ev('(()=>{ const b=document.getElementById("lab-reload"); if(b) b.click(); })()').catch(()=>{});
    lwSp = await waitEval(lwSpExpr, lwSpReady, 120, 500);
  }
  console.log('LW_SP', JSON.stringify(lwSp));
  check('standalone chart loads another index code (^GSPC) with Chinese name', lwSp && lwSp.sym === '^GSPC' && lwSp.candles >= 600 && lwSp.inst.indexOf('標普 500 指數') >= 0, JSON.stringify(lwSp));
  check('no runtime exceptions on standalone chart with index market', errs.length === 0, errs.slice(0,3).join(' ;; ').slice(0, 300));
} catch (e) { console.log('TEST ERROR', e && e.stack || e); out.push(['FAIL','exception',String(e)]); }
finally {
  if (ws) try { ws.close(); } catch {}
  if (chrome?.pid) try { spawnSync('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio:'ignore' }); } catch {}
  if (server?.pid) try { spawnSync('taskkill', ['/PID', String(server.pid), '/T', '/F'], { stdio:'ignore' }); } catch {}
  try { rmSync(dataDir, { recursive:true, force:true }); } catch {}
  try { rmSync(profile, { recursive:true, force:true }); } catch {}
}
const fails = out.filter(x => x[0] === 'FAIL');
console.log('SUMMARY pass=' + (out.length - fails.length) + ' fail=' + fails.length);
process.exit(fails.length ? 1 : 0);
