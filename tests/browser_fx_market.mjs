import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const ROOT = process.env.TW_ROOT || process.cwd();
const NODE = process.env.TW_NODE || process.execPath;
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 43890, CDP = 9345, base = 'http://127.0.0.1:' + PORT;
const dataDir = mkdtempSync(join(tmpdir(), 'tw-fx-ui-'));
const profile = mkdtempSync(join(tmpdir(), 'tw-fx-chrome-'));
const out=[]; const check=(n,c,i='')=>{out.push([c?'PASS':'FAIL',n,i]);console.log((c?'PASS ':'FAIL ')+n+(i?' | '+i:''));};
let server, chrome, ws, id=0; const pending=new Map(); const errs=[];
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
  const send = (method, params={}) => new Promise((resolve, reject) => { const i=++id; pending.set(i,{resolve,reject}); ws.send(JSON.stringify({ id:i, method, params })); });
  ws.addEventListener('message', ev => {
    const m = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString());
    if (m.id && pending.has(m.id)) { const p=pending.get(m.id); pending.delete(m.id); m.error?p.reject(new Error(m.error.message)):p.resolve(m.result); return; }
    if (m.method==='Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text || 'exception');
  });
  await send('Runtime.enable'); await send('Page.enable'); await send('Page.navigate', { url: base + '/' }); await delay(4500);
  const ev = async expr => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result?.value; };
  const clicked = await ev('(()=>{const el=Array.from(document.querySelectorAll("button,[role=button]")).find(b=>(b.innerText||"").includes("外匯")); if(!el) return false; el.click(); return true;})()');
  check('market menu has 外匯 and clicked', clicked === true);
  let body = '';
  for (let i=0;i<20;i++) { await delay(1000); body = await ev('document.body.innerText'); if (body.includes('美元指數') && body.includes('Yahoo Finance 外匯行情')) break; }
  const lines = body.split(/\n/).filter(s=>/外匯|美元指數|DXY|DX-Y|Yahoo Finance|1分|週期|載入失敗|無法取得/.test(s)).slice(0,18);
  check('外匯 default instrument loads (美元指數 DXY)', body.includes('美元指數') && body.includes('Yahoo Finance 外匯行情') && !/載入失敗|無法取得|暫無有效/.test(body), lines.join(' || ').slice(0,400));
  check('fx interval buttons include 1m..monthly', /1分/.test(body) && /5分/.test(body) && /15分/.test(body) && /日線/.test(body) && /月線/.test(body));
  const clicked5 = await ev('(()=>{const el=Array.from(document.querySelectorAll("button,[role=button]")).find(b=>(b.innerText||"").trim()==="5分"); if(!el) return false; el.click(); return true;})()');
  check('switch fx to 5m interval', clicked5 === true);
  await delay(8000);
  const body5 = await ev('document.body.innerText');
  check('fx 5m chart loads', body5.includes('美元指數') && body5.includes('Yahoo Finance 外匯行情') && !/載入失敗|無法取得|暫無有效/.test(body5), body5.split(/\n/).filter(s=>/美元指數|Yahoo Finance|5分|外匯/.test(s)).slice(0,8).join(' || ').slice(0,300));
  const api = await (await fetch(base + '/api/search?market=fx&q=' + encodeURIComponent('TWD'))).json();
  check('server fx search returns TWD=X', Array.isArray(api.results) && api.results.some(r=>r.symbol === 'TWD=X'), JSON.stringify((api.results||[]).slice(0,4).map(r=>r.symbol)));
  const apiTw = await (await fetch(base + '/api/search?market=tw&q=' + encodeURIComponent('玉山金'))).json();
  check('server tw search returns new stock 2884', Array.isArray(apiTw.results) && apiTw.results.some(r=>r.symbol === '2884.TW'), JSON.stringify((apiTw.results||[]).slice(0,3).map(r=>r.symbol)));
  check('no runtime exceptions', errs.length === 0, errs.slice(0,3).join(' ;; ').slice(0,300));
} catch (e) { console.log('TEST ERROR', e && e.stack || e); out.push(['FAIL','exception',String(e)]); }
finally {
  try { ws?.close(); } catch {}
  if (chrome?.pid) try { spawnSync('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio:'ignore' }); } catch {}
  if (server?.pid) try { spawnSync('taskkill', ['/PID', String(server.pid), '/T', '/F'], { stdio:'ignore' }); } catch {}
  try { rmSync(dataDir, { recursive:true, force:true }); } catch {}
  try { rmSync(profile, { recursive:true, force:true }); } catch {}
}
const fails = out.filter(x => x[0] === 'FAIL');
console.log('SUMMARY pass=' + (out.length - fails.length) + ' fail=' + fails.length);
process.exit(fails.length ? 1 : 0);
