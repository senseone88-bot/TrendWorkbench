// 警示音效的瀏覽器層驗收（3.11.29）：真實 Chrome 能不能解碼並播放這個 MP3。
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const ROOT = process.env.TW_ROOT || process.cwd();
const NODE = process.env.TW_NODE || process.execPath;
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 43943, CDP = 9367, base = 'http://127.0.0.1:' + PORT;
const dataDir = mkdtempSync(join(tmpdir(), 'tw-sound-'));
const profile = mkdtempSync(join(tmpdir(), 'tw-sound-chrome-'));
const out = [];
const check = (n, c, i = '') => { out.push([c ? 'PASS' : 'FAIL', n, i]); console.log((c ? 'PASS ' : 'FAIL ') + n + (i ? ' | ' + i : '')); };
let server, chrome, ws, id = 0; const pending = new Map(); const errs = [];
const send = (method, params = {}) => new Promise((resolve, reject) => { const i = ++id; pending.set(i, { resolve, reject }); ws.send(JSON.stringify({ id: i, method, params })); });
let ev, waitEval;
const PROBE = "(async()=>{const a=document.createElement(\"audio\");a.src=\"/alert-audio/alert.mp3\";const meta=await new Promise((res)=>{a.addEventListener(\"loadedmetadata\",()=>res({dur:a.duration}),{once:true});a.addEventListener(\"error\",()=>res({err:String((a.error&&a.error.code)||\"media error\")}),{once:true});setTimeout(()=>res({err:\"timeout\"}),10000);});let played=null;try{await a.play();await new Promise(r=>setTimeout(r,400));played={t:a.currentTime,paused:a.paused};}catch(e){played={err:String((e&&e.name)||e)};}return {meta:meta,played:played};})()";
const WIRED = "(async()=>{const r=await fetch(\"/tw-enhance.js\");const t=await r.text();return {status:r.status,hasPlay:t.indexOf(\"function playAlertSound(\")>=0,hasCall:t.indexOf(\"playAlertSound();\")>=0,hasPath:t.indexOf(\"/alert-audio/alert.mp3\")>=0,hasToggle:t.indexOf(\"twe-sound-toggle\")>=0,hasKey:t.indexOf(\"tw-enhance:alert-sound\")>=0};})()";
try {
  server = spawn(NODE, ['server.mjs', '--port', String(PORT)], { cwd: ROOT, env: { ...process.env, TREND_WORKBENCH_DATA: dataDir }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let se = ''; server.stderr.on('data', d => se += d.toString());
  let health; for (let i = 0; i < 50; i++) { try { const r = await fetch(base + '/health'); if (r.ok) { health = await r.json(); break; } } catch {} await delay(300); }
  check('isolated server up', !!health, se.slice(0, 100));
  chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--autoplay-policy=no-user-gesture-required', '--remote-debugging-port=' + CDP, '--user-data-dir=' + profile, '--window-size=1400,900', 'about:blank'], { stdio: 'ignore', windowsHide: true });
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
  await send('Page.navigate', { url: base + '/' });
  await waitEval('document.readyState', v => v === 'complete', 60, 300);
  const audio = await ev(PROBE);
  console.log('AUDIO', JSON.stringify(audio));
  check('瀏覽器可解碼音效檔（讀出長度）', audio && audio.meta && !audio.meta.err && audio.meta.dur > 0.3 && audio.meta.dur < 3, JSON.stringify(audio && audio.meta));
  check('瀏覽器可實際播放音效（播放位置有前進）', audio && audio.played && !audio.played.err && audio.played.t > 0 && audio.played.paused === false, JSON.stringify(audio && audio.played));
  const wired2 = await ev(WIRED);
  console.log('WIRED', JSON.stringify(wired2));
  check('主介面載入的 tw-enhance.js 有完整的音效接線與開關', wired2 && wired2.status === 200 && wired2.hasPlay && wired2.hasCall && wired2.hasPath && wired2.hasToggle && wired2.hasKey, JSON.stringify(wired2));
  check('主介面無 runtime 例外', errs.length === 0, errs.slice(0, 3).join(' ;; ').slice(0, 300));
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
