import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const ROOT = process.env.TW_ROOT || process.cwd();
const NODE = process.env.TW_NODE || process.execPath;
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 43907, CDP = 9357, base = 'http://127.0.0.1:' + PORT;
const dataDir = mkdtempSync(join(tmpdir(), 'lw-autoload-'));
const profile = mkdtempSync(join(tmpdir(), 'lw-autoload-chrome-'));
const out=[]; const check=(n,c,i='')=>{out.push([c?'PASS':'FAIL',n,i]);console.log((c?'PASS ':'FAIL ')+n+(i?' | '+i:''));};
let server, chrome, ws, id=0; const pending=new Map(); const errs=[];
const send = (method, params={}) => new Promise((resolve, reject) => { const i=++id; pending.set(i,{resolve,reject}); ws.send(JSON.stringify({ id:i, method, params })); });
let ev, waitEval;
try {
  server = spawn(NODE, ['server.mjs','--port',String(PORT)], { cwd: ROOT, env: { ...process.env, TREND_WORKBENCH_DATA: dataDir }, stdio: ['ignore','pipe','pipe'], windowsHide: true });
  let se=''; server.stderr.on('data', d => se += d.toString());
  let health; for (let i=0;i<50;i++){ try { const r=await fetch(base+'/health'); if(r.ok){ health=await r.json(); break; } } catch {} await delay(300); }
  check('isolated server up', !!health, se.slice(0,100));
  chrome = spawn(CHROME, ['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--remote-debugging-port='+CDP,'--user-data-dir='+profile,'--window-size=1400,900','about:blank'], { stdio:'ignore', windowsHide:true });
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
  await send('Page.navigate', { url: base + '/lw-lab.html' });
  ev = async expr => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result?.value; };
  waitEval = async (expr, ok, tries=80, ms=300) => { let v=null; for (let i=0;i<tries;i++){ await delay(ms); try { v = await ev(expr); } catch {} if (ok(v)) return v; } return v; };

  await waitEval('window.__lwLab && __lwLab.snapshot()', v => v && v.candles > 0 && !v.loading, 80, 500);
  const s0 = await ev('({sym:__lwLab.state.symbol, symInput:document.getElementById("lab-symbol").value, market:__lwLab.state.market})');
  check('initial load 2330.TW with symbol input filled', s0 && s0.sym === '2330.TW' && s0.symInput === '2330.TW' && s0.market === 'tw', JSON.stringify(s0));

  // ---- 1) datalist selection (input event on exact option) auto loads ----
  const optVal = await ev(`(()=>{ const dl=document.getElementById("lab-symbols"); const cur=__lwLab.state.symbol.toUpperCase(); const o=[...dl.options].find(x=>x && String(x.value).toUpperCase()!==cur && String(x.value).trim()); return o?String(o.value).trim():null; })()`);
  console.log('OPT', optVal);
  await ev(`(()=>{ const si=document.getElementById("lab-symbol"); si.value=${JSON.stringify(optVal)}; si.dispatchEvent(new Event("input",{bubbles:true})); })()`);
  const loadedOpt = await waitEval(`(()=>{ const s=__lwLab.snapshot(); return { loading:s.loading, sym:s.symbol, candles:s.candles, input:document.getElementById("lab-symbol").value, msg:document.getElementById("lab-msg").innerText }; })()`, v => v && v.sym === String(optVal).toUpperCase() && v.candles > 0 && !v.loading, 80, 300);
  console.log('LOADED_OPT', JSON.stringify(loadedOpt));
  check('selecting a symbol from the datalist auto-loads it (no click needed)', !!optVal && loadedOpt && loadedOpt.sym === String(optVal).toUpperCase() && loadedOpt.input === String(optVal).toUpperCase() && loadedOpt.candles > 0, JSON.stringify({optVal, loadedOpt}).slice(0, 260));

  // ---- 2) typed code + change (blur / picker) auto loads & uppercases ----
  await ev(`(()=>{ const si=document.getElementById("lab-symbol"); si.value="2454.tw"; si.dispatchEvent(new Event("change",{bubbles:true})); })()`);
  const loadedTyped = await waitEval(`(()=>{ const s=__lwLab.snapshot(); return { loading:s.loading, sym:s.symbol, candles:s.candles, input:document.getElementById("lab-symbol").value, inst:document.getElementById("lab-instrument").innerText, msg:document.getElementById("lab-msg").innerText }; })()`, v => v && v.sym === '2454.TW' && v.candles > 0 && !v.loading, 80, 300);
  console.log('LOADED_TYPED', JSON.stringify(loadedTyped));
  check('typing a symbol code and changing/blurring auto-loads it (normalized to uppercase)', loadedTyped && loadedTyped.sym === '2454.TW' && loadedTyped.input === '2454.TW' && loadedTyped.candles > 0 && loadedTyped.inst.indexOf('2454.TW') >= 0, JSON.stringify(loadedTyped).slice(0, 260));

  // ---- 3) market switch auto loads saved/default symbol of that market ----
  await ev(`(()=>{ const ms=document.getElementById("lab-market"); ms.value="us"; ms.dispatchEvent(new Event("change",{bubbles:true})); })()`);
  const usLoaded = await waitEval(`(()=>{ const s=__lwLab.snapshot(); return { loading:s.loading, market:s.market, sym:s.symbol, candles:s.candles, input:document.getElementById("lab-symbol").value, inst:document.getElementById("lab-instrument").innerText, msg:document.getElementById("lab-msg").innerText }; })()`, v => v && v.market === 'us' && v.sym && v.candles > 0 && !v.loading, 120, 400);
  console.log('US', JSON.stringify(usLoaded));
  check('switching market auto-loads that market symbol without pressing 載入', usLoaded && usLoaded.market === 'us' && usLoaded.sym.length > 0 && usLoaded.input === usLoaded.sym && usLoaded.candles > 0 && usLoaded.inst.indexOf(usLoaded.sym) >= 0, JSON.stringify(usLoaded).slice(0, 260));

  // ---- 4) switch back to tw restores saved tw symbol (2454.TW) and auto loads ----
  await ev(`(()=>{ const ms=document.getElementById("lab-market"); ms.value="tw"; ms.dispatchEvent(new Event("change",{bubbles:true})); })()`);
  const twBack = await waitEval(`(()=>{ const s=__lwLab.snapshot(); return { loading:s.loading, market:s.market, sym:s.symbol, candles:s.candles, input:document.getElementById("lab-symbol").value }; })()`, v => v && v.market === 'tw' && v.sym === '2454.TW' && v.candles > 0 && !v.loading, 120, 400);
  console.log('TW_BACK', JSON.stringify(twBack));
  check('switching back to 台股 auto-loads the saved symbol for that market', twBack && twBack.market === 'tw' && twBack.sym === '2454.TW' && twBack.input === '2454.TW' && twBack.candles > 0, JSON.stringify(twBack));

  // ---- 5) Enter submit still works & empty change is ignored ----
  await ev(`(()=>{ const si=document.getElementById("lab-symbol"); si.value="2317.TW"; document.getElementById("lab-form").dispatchEvent(new Event("submit",{bubbles:true,cancelable:true})); })()`);
  const enterLoaded = await waitEval(`(()=>{ const s=__lwLab.snapshot(); return { loading:s.loading, sym:s.symbol, candles:s.candles }; })()`, v => v && v.sym === '2317.TW' && v.candles > 0 && !v.loading, 80, 300);
  check('pressing Enter (form submit) still loads the typed symbol', enterLoaded && enterLoaded.sym === '2317.TW' && enterLoaded.candles > 0, JSON.stringify(enterLoaded));
  await ev(`(()=>{ const si=document.getElementById("lab-symbol"); si.value=""; si.dispatchEvent(new Event("change",{bubbles:true})); })()`);
  await delay(300);
  const afterEmpty = await ev(`({sym:__lwLab.state.symbol, candles:__lwLab.state.candles.length, loading:__lwLab.state.loading})`);
  check('empty symbol change is ignored (current symbol stays)', afterEmpty && afterEmpty.sym === '2317.TW' && afterEmpty.candles > 0 && afterEmpty.loading === false, JSON.stringify(afterEmpty));

  check('no runtime exceptions during auto-load flow', errs.length === 0, errs.slice(0,3).join(' ;; ').slice(0, 300));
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
