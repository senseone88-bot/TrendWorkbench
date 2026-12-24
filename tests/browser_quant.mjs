import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const ROOT = process.env.TW_ROOT || process.cwd(), NODE = process.env.TW_NODE || process.execPath, CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 43883, CDP = 9339, base = 'http://127.0.0.1:' + PORT;
const dataDir = mkdtempSync(join(tmpdir(), 'tw-quant-ui-'));
const profile = mkdtempSync(join(tmpdir(), 'tw-quant-chrome-'));
const out = []; const check = (n, c, i = '') => { out.push([c ? 'PASS' : 'FAIL', n, i]); console.log((c ? 'PASS ' : 'FAIL ') + n + (i ? ' | ' + i : '')); };
let server, chrome, ws, id = 0; const pending = new Map(); const errs = [];
try {
  server = spawn(NODE, ['server.mjs', '--port', String(PORT)], { cwd: ROOT, env: { ...process.env, TREND_WORKBENCH_DATA: dataDir }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let se = ''; server.stderr.on('data', d => se += d.toString());
  let health; for (let i = 0; i < 40; i++) { try { const r = await fetch(base + '/health'); if (r.ok) { health = await r.json(); break; } } catch {} await delay(300); }
  check('server up', !!health, se.slice(0, 100));
  chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=' + CDP, '--user-data-dir=' + profile, '--window-size=1500,950', 'about:blank'], { stdio: 'ignore', windowsHide: true });
  let ver; for (let i = 0; i < 40; i++) { try { const r = await fetch('http://127.0.0.1:' + CDP + '/json/version'); if (r.ok) { ver = await r.json(); break; } } catch {} await delay(300); }
  const page = (await (await fetch('http://127.0.0.1:' + CDP + '/json/list')).json()).find(t => t.type === 'page');
  ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
  const send = (method, params = {}) => new Promise((resolve, reject) => { const i = ++id; pending.set(i, { resolve, reject }); ws.send(JSON.stringify({ id: i, method, params })); });
  ws.addEventListener('message', ev => { const m = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString()); if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); return; } if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text || 'exception'); if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errs.push(m.params.args?.map(a => a.value || a.description || '').join(' ')); });
  await send('Runtime.enable'); await send('Page.enable'); await send('Page.navigate', { url: base + '/' }); await delay(4500);
  const ev = async e => { const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result?.value; };
  const waitFor = async (expr, ms = 20000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { if (await ev(expr)) return true; } catch {} await delay(400); } return false; };
  await ev('(()=>{const el=Array.from(document.querySelectorAll("button,[role=button]")).find(b=>(b.innerText||"").includes("台股")); if(el) el.click(); })()');
  await delay(1500);
  await ev('(()=>{const el=Array.from(document.querySelectorAll("button,[role=button]")).find(b=>/2330|台積電/.test(b.innerText||"")); if(el) el.click(); })()');
  await delay(12000);
  const ctx = await ev('(()=>{const el=document.getElementById("tw-enhance-panel"); return !!el;})()');
  await ev('document.querySelector("[data-panel=paper]").click()');
  await delay(1800);
  const quantLoaded = await waitFor('(()=>{var s=document.getElementById("twe-q-rule"); return s && s.options.length===4;})()', 8000);
  check('quant UI rendered (rule selects populated)', quantLoaded === true);
  const init = await ev('(()=>({trials:document.getElementById("twe-q-trials").textContent, champ:document.getElementById("twe-q-champ").value, chall:document.getElementById("twe-q-chall").value, risk:/風控：回撤/.test(document.getElementById("tw-enhance-panel").innerText), date:document.getElementById("twe-q-date").value}))()');
  check('trials initial 0 + defaults + risk line', /共 0 次/.test(init.trials) && init.champ === 'trend50' && init.chall === 'trend20' && init.risk === true && /^\d{4}-\d{2}-\d{2}$/.test(init.date), JSON.stringify(init));
  // backtest run
  await ev('document.getElementById("twe-q-min").value="1"; document.getElementById("twe-q-fee").value="10"; document.getElementById("twe-q-exam").value="30"; document.getElementById("twe-q-run").click()');
  const btDone = await waitFor('(()=>{var m=document.getElementById("twe-q-msg").textContent; return m && m.indexOf("回測中")<0 && m.length>0;})()', 30000);
  const bt = await ev('(()=>({msg:document.getElementById("twe-q-msg").textContent, res:document.getElementById("twe-q-result").innerText, trials:document.getElementById("twe-q-trials").textContent}))()');
  check('backtest runs and renders verdict', btDone && /考試段 t =/.test(bt.res) && /(PASS 通過|REJECT 淘汰)/.test(bt.res) && /luck bar =/.test(bt.res), (bt.res || bt.msg).slice(0, 260));
  check('trial log increments to 1', /共 1 次/.test(bt.trials) && /#1/.test(bt.trials), bt.trials.slice(0, 160));
  // promote check
  await ev('document.getElementById("twe-q-promote").click()');
  const prDone = await waitFor('(()=>{var m=document.getElementById("twe-q2-msg").textContent; return m && m.indexOf("晉升檢查中")<0 && m.length>0;})()', 30000);
  const pr = await ev('(()=>({msg:document.getElementById("twe-q2-msg").textContent, rep:document.getElementById("twe-q-report").textContent, disp:document.getElementById("twe-q-report").style.display}))()');
  check('promote check renders 3 gates', prDone && /第 1 關/.test(pr.rep) && /第 2 關/.test(pr.rep) && /第 3 關/.test(pr.rep) && /結果：/.test(pr.rep) && pr.disp !== 'none', (pr.rep || pr.msg).slice(0, 300));
  // autopsy empty day
  await ev('document.getElementById("twe-q-autopsy").click()');
  const auDone = await waitFor('(()=>{var m=document.getElementById("twe-q2-msg").textContent; return m && m.indexOf("正在產生復盤")<0 && m.length>0;})()', 15000);
  const au = await ev('document.getElementById("twe-q-report").textContent');
  check('autopsy empty day report', auDone && /當日復盤/.test(au) && /今日沒有平倉交易/.test(au), au.slice(0, 120));
  // risk gate via UI: stopLoss 1 -> risk far above 0.5%
  await ev('document.getElementById("twe-p-qty").value="1"; document.getElementById("twe-p-sl").value="1"; document.getElementById("twe-p-submit").click()');
  await waitFor('(()=>{var m=document.getElementById("twe-p-msg").textContent; return !!m && m.indexOf("送出中")<0 && m.length>0;})()', 30000);
  const riskMsg = await ev('document.getElementById("twe-p-msg").textContent');
  check('UI order blocked by risk gate (risk > 0.5%)', /風控拒絕/.test(riskMsg) && /每筆風險/.test(riskMsg), riskMsg.slice(0, 160));
  // open without stop, then close
  await ev('document.getElementById("twe-p-sl").value=""; document.getElementById("twe-p-submit").click()');
  await waitFor('!!document.querySelector("[data-pos-close]")', 30000);
  const opened = await ev('!!document.querySelector("[data-pos-close]")');
  await ev('(()=>{var b=document.querySelector("[data-pos-close]"); if(b) b.click();})()');
  await waitFor('!document.querySelector("[data-pos-close]")', 30000);
  const closed = await ev('!document.querySelector("[data-pos-close]")');
  check('open then close position through UI', opened === true && closed === true);
  // autopsy shows the closed trade
  await ev('document.getElementById("twe-q-autopsy").click()');
  await waitFor('(()=>{var m=document.getElementById("twe-q2-msg").textContent; return /已產生/.test(m) && /1 筆平倉/.test(m);})()', 15000);
  const au2 = await ev('document.getElementById("twe-q-report").textContent');
  check('autopsy includes today close trade', /交易 2330\.TW 做多/.test(au2) && /規則 未量測/.test(au2) && /課題 </.test(au2), au2.slice(0, 260));
  const riskLine = await ev('(()=>{var t=document.getElementById("tw-enhance-panel").innerText; var i=t.indexOf("風控："); if(i<0) return ""; var j=t.indexOf(String.fromCharCode(10), i); return j<0? t.slice(i): t.slice(i, j);})()');
  check('risk line visible with drawdown/brake/limits', /風控：回撤/.test(riskLine) && /煞車/.test(riskLine) && /單筆風險上限 0\.5%/.test(riskLine) && /單日虧損熔斷 2%/.test(riskLine), riskLine.slice(0, 200));
  check('no runtime exceptions', errs.length === 0, errs.slice(0, 3).join(' ;; ').slice(0, 400));
  try { const shot = await send('Page.captureScreenshot', { format: 'png' }); const fs = await import('node:fs'); fs.writeFileSync(join(process.env.TEMP || tmpdir(), 'tw-quant-shot.png'), Buffer.from(shot.data, 'base64')); } catch {}
} catch (e) { console.log('TEST ERROR', e && e.stack || e); out.push(['FAIL', 'exception', String(e)]); }
finally { try { ws?.close(); } catch {} if (chrome?.pid) try { spawnSync('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {} if (server?.pid) try { spawnSync('taskkill', ['/PID', String(server.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {} try { rmSync(dataDir, { recursive: true, force: true }); } catch {} try { rmSync(profile, { recursive: true, force: true }); } catch {} }
const fails = out.filter(x => x[0] === 'FAIL'); console.log('SUMMARY pass=' + (out.length - fails.length) + ' fail=' + fails.length);
process.exit(fails.length ? 1 : 0);
