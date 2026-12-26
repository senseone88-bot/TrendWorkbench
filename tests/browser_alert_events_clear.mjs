// 警示面板「最近觸發」紀錄可清除的瀏覽器層驗收（3.11.31）
//
// 背景：警示面板底部的「最近觸發」區塊只能看、不能清，紀錄會一直累積（引擎最多存 200 筆）。
// 這支測試走真實使用路徑：開主介面 → 點開「警示」面板 → 對「清除紀錄」按鈕真的點兩下。
//
// 觸發紀錄是直接寫進本機暫存資料夾的 alerts.json（模擬已觸發的歷史紀錄），
// 因此不依賴行情上游、也不依賴本機已安裝程式，CI runner 可以直接跑。
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.env.TW_ROOT || process.cwd();
const NODE = process.env.TW_NODE || process.execPath;
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 43977, CDP = 9379, base = 'http://127.0.0.1:' + PORT;
const dataDir = mkdtempSync(join(tmpdir(), 'tw-evt-clear-'));
const profile = mkdtempSync(join(tmpdir(), 'tw-evt-clear-chrome-'));
const out = [];
const check = (n, c, i = '') => { out.push([c ? 'PASS' : 'FAIL', n, i]); console.log((c ? 'PASS ' : 'FAIL ') + n + (i ? ' | ' + i : '')); };

// 先寫入兩筆「已觸發」的歷史紀錄
const seed = {
  alerts: [],
  events: [
    { seq: 1, id: 'evt-1', alertId: 'a-1', alertName: '測試警示甲', market: 'tw', symbol: '2330.TW', interval: '1d', message: '第一筆觸發紀錄', barTime: 1700000000, close: 101, left: 99, right: 101, at: '2026-01-01T00:00:00.000Z', barAt: null, telegram: null },
    { seq: 2, id: 'evt-2', alertId: 'a-1', alertName: '測試警示乙', market: 'us', symbol: 'AAPL', interval: '1h', message: '第二筆觸發紀錄', barTime: 1700003600, close: 202, left: 199, right: 202, at: '2026-01-01T01:00:00.000Z', barAt: null, telegram: null }
  ],
  lastSeq: 2
};
writeFileSync(join(dataDir, 'alerts.json'), JSON.stringify(seed), 'utf8');

let server, chrome, ws, id = 0;
const pending = new Map();
const errs = [];
const send = (method, params = {}) => new Promise((resolve, reject) => { const i = ++id; pending.set(i, { resolve, reject }); ws.send(JSON.stringify({ id: i, method, params })); });
const serverEvents = async () => { const r = await fetch(base + '/api/alerts'); const j = await r.json(); return (j && j.events) || []; };

try {
  server = spawn(NODE, ['server.mjs', '--port', String(PORT)], { cwd: ROOT, env: { ...process.env, TREND_WORKBENCH_DATA: dataDir }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let se = ''; server.stderr.on('data', d => { se += d.toString(); });
  let health = null;
  for (let i = 0; i < 60; i++) { try { const r = await fetch(base + '/health'); if (r.ok) { health = await r.json(); break; } } catch {} await delay(300); }
  check('本機服務啟動', !!health, se.slice(0, 120));
  check('預先寫入的觸發紀錄已被讀取', (await serverEvents()).length === 2, JSON.stringify(await serverEvents()));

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
  });
  await send('Runtime.enable'); await send('Page.enable');
  const ev = async expr => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result?.value; };
  const waitEval = async (expr, ok, tries = 80, ms = 400) => { let v = null; for (let i = 0; i < tries; i++) { await delay(ms); try { v = await ev(expr); } catch {} if (ok(v)) return v; } return v; };

  await send('Page.navigate', { url: base + '/' });
  const dock = await waitEval('(()=>{const d=document.getElementById("tw-enhance-dock");return !!d;})()', v => v === true, 60, 300);
  check('主介面的功能列出現', dock === true, String(dock));

  // 點開「警示」面板
  await ev('(()=>{const pn=document.getElementById("tw-enhance-panel"); if(pn && !pn.hidden) return true; const b=document.querySelector("#tw-enhance-dock [data-panel=\\"alerts\\"]")||document.querySelector("[data-panel=\\"alerts\\"]"); if(b) b.click(); return true;})()');
  const ready = await waitEval('(()=>{const b=document.getElementById("twe-a-clear-events");const box=document.getElementById("twe-a-events");return b&&box?{text:b.textContent.trim(),disabled:!!b.disabled,cards:box.querySelectorAll(".twe-card").length,body:box.textContent.trim()}:null;})()', v => v && v.cards === 2, 60, 400);
  console.log('PANEL', JSON.stringify(ready));
  check('警示面板的「最近觸發」顯示 2 筆紀錄', !!(ready && ready.cards === 2), JSON.stringify(ready));
  check('紀錄內容有顯示出來', !!(ready && ready.body.indexOf('第一筆觸發紀錄') >= 0 && ready.body.indexOf('第二筆觸發紀錄') >= 0), JSON.stringify(ready && ready.body));
  check('有「清除紀錄」按鈕且可按', !!(ready && ready.text.indexOf('清除紀錄') >= 0 && ready.disabled === false), JSON.stringify(ready));

  // 第一下：只進入確認狀態，資料不得被清掉
  await ev('(()=>{const b=document.getElementById("twe-a-clear-events"); if(!b) return false; b.click(); return true;})()');
  await delay(300);
  const armed = await ev('(()=>{const b=document.getElementById("twe-a-clear-events");return {text:b?b.textContent.trim():"",armed:b?b.getAttribute("data-armed"):null};})()');
  check('第一下只進入確認狀態（按鈕變成「確認清除全部」）', !!(armed && armed.armed === '1' && armed.text.indexOf('確認清除全部') >= 0), JSON.stringify(armed));
  check('第一下不會真的清除（紀錄仍在）', (await serverEvents()).length === 2, JSON.stringify(await serverEvents()));

  // 第二下：真的清除
  await ev('(()=>{const b=document.getElementById("twe-a-clear-events"); if(!b) return false; b.click(); return true;})()');
  const cleared = await waitEval('(()=>{const box=document.getElementById("twe-a-events");const b=document.getElementById("twe-a-clear-events");return {cards:box?box.querySelectorAll(".twe-card").length:-1,body:box?box.textContent.trim():"",disabled:b?!!b.disabled:null,text:b?b.textContent.trim():""};})()', v => v && v.cards === 0, 40, 300);
  console.log('CLEARED', JSON.stringify(cleared));
  check('第二下後「最近觸發」清空', !!(cleared && cleared.cards === 0 && cleared.body.indexOf('尚無觸發紀錄') >= 0), JSON.stringify(cleared));
  check('清空後按鈕變成不可按', !!(cleared && cleared.disabled === true), JSON.stringify(cleared));
  check('伺服器端紀錄也真的清掉', (await serverEvents()).length === 0, JSON.stringify(await serverEvents()));

  const toastText = await ev('(()=>{const b=document.getElementById("tw-enhance-toasts");return b?[...b.querySelectorAll(".twe-toast")].map(x=>x.textContent).join(" | "):"";})()');
  check('有提示已清除幾筆', typeof toastText === 'string' && toastText.indexOf('已清除') >= 0 && toastText.indexOf('2 筆') >= 0, JSON.stringify(toastText).slice(0, 200));

  check('全流程無執行期例外', errs.length === 0, JSON.stringify(errs.slice(0, 3)));
} catch (e) {
  check('測試腳本未拋出例外', false, String((e && e.stack) || e));
} finally {
  try { ws && ws.close(); } catch {}
  if (chrome && chrome.pid) try { spawnSync('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
  if (server && server.pid) try { spawnSync('taskkill', ['/PID', String(server.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
  try { rmSync(dataDir, { recursive: true, force: true }); } catch {}
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
}
const pass = out.filter(x => x[0] === 'PASS').length, fail = out.filter(x => x[0] === 'FAIL').length;
console.log('SUMMARY pass=' + pass + ' fail=' + fail);
process.exit(fail ? 1 : 0);
