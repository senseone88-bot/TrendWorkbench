// 台股即時報價狀態測試（3.11.13 重寫：不再與台股盤中綁定）
//
// 背景：台股交易時段只有 09:00–13:30 台北，一天有 19.5 小時是休市。
// 舊版把「伺服器回 status:'quote'」當成必要條件，於是休市時必然失敗（實測 pass=6 fail=9），
// CI 一天紅 19.5 小時，而且重試無效——那是時間相依，不是行情偶發。
//
// 現在的驗收語意：休市是合法終態。要驗的是
//   ① 畫面有沒有給出明確的報價狀態（盤中顯示報價／非盤中說明原因）；
//   ② 本機服務中斷時狀態列有沒有說明「本機服務未回應」（overlay 自己的 15 秒心跳，約 30 秒內可偵測）；
//   ③ 服務恢復後那句提示會不會自動消失。
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.env.TW_ROOT || process.cwd();
const NODE = process.env.TW_NODE || process.execPath;
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 43879, CDP = 9329, base = 'http://127.0.0.1:' + PORT;
const dataDir = mkdtempSync(join(tmpdir(), 'tw-lq-status-'));
const profile = mkdtempSync(join(tmpdir(), 'tw-lq-status-chrome-'));
const out = [];
const check = (n, c, i = '') => { out.push([c ? 'PASS' : 'FAIL', n, i]); console.log((c ? 'PASS ' : 'FAIL ') + n + (i ? ' | ' + i : '')); };
let server, chrome, ws, id = 0; const pending = new Map(); const errs = []; const liveReqs = [];
const startServer = () => spawn(NODE, ['server.mjs', '--port', String(PORT)], { cwd: ROOT, env: { ...process.env, TREND_WORKBENCH_DATA: dataDir }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
// app.js 把 .source-quote-line 同時用在「本機快取提示」與「真正的報價列」上，
// 只取帶 <strong>（場站名）且不是 role=status 的那一個才是真報價列。
const QUOTE_LINE = '(()=>{const el=[...document.querySelectorAll(".source-quote-line")].find(e=>e.getAttribute("role")!=="status"&&e.querySelector("strong")); const st=document.querySelector(".twe-live-status"); return {quote:(el&&el.innerText||"").trim(), overlay:st?st.innerText.trim():null};})()';
try {
  server = startServer();
  let health; for (let i = 0; i < 60; i++) { try { const r = await fetch(base + '/health'); if (r.ok) { health = await r.json(); break; } } catch {} await delay(300); }
  check('server up', !!health, JSON.stringify(health && health.version));
  chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=' + CDP, '--user-data-dir=' + profile, '--window-size=1500,950', 'about:blank'], { stdio: 'ignore', windowsHide: true });
  let ver; for (let i = 0; i < 60; i++) { try { const r = await fetch('http://127.0.0.1:' + CDP + '/json/version'); if (r.ok) { ver = await r.json(); break; } } catch {} await delay(300); }
  const page = (await (await fetch('http://127.0.0.1:' + CDP + '/json/list')).json()).find(t => t.type === 'page');
  ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
  const send = (method, params = {}) => new Promise((resolve, reject) => { const i = ++id; pending.set(i, { resolve, reject }); ws.send(JSON.stringify({ id: i, method, params })); });
  ws.addEventListener('message', ev => {
    const m = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString());
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); return; }
    if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text || 'exception');
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errs.push(m.params.args?.map(a => a.value || a.description || '').join(' '));
    if (m.method === 'Network.requestWillBeSent') { const u = m.params.request.url || ''; if (u.includes('/api/live-quote')) liveReqs.push(u.replace(base, '')); }
  });
  await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable');
  const ev = async e => { const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result?.value; };
  const waitEval = async (expr, ok, tries = 40, ms = 500) => { let v = null; for (let i = 0; i < tries; i++) { await delay(ms); try { v = await ev(expr); } catch {} if (ok(v)) return v; } return v; };

  // ---------- 獨立圖表：週K／月K 的即時報價 ----------
  await send('Page.navigate', { url: base + '/lw-lab.html' });
  await waitEval('(()=>{const s=window.__lwLab&&window.__lwLab.state; return !!(s&&s.candles.length&&!s.loading);})()', v => v === true, 60, 500);
  for (const iv of ['1w', '1M']) {
    liveReqs.length = 0;
    await ev("(()=>{const s=document.getElementById('lab-interval'); if(!s) return 'NO'; s.value='" + iv + "'; s.dispatchEvent(new Event('change',{bubbles:true})); return 'ok';})()");
    const st = await waitEval("(()=>{const s=window.__lwLab&&window.__lwLab.state; if(!s) return null; const li=s.liveInfo||{}; const last=s.candles[s.candles.length-1]||{}; return {interval:s.interval, status:li.status, price:li.price, barLabel:li.barLabel, text:(document.getElementById('lab-live-info')||{}).innerText||'', lastClose:last.close, lastTime:last.time};})()", v => v && !!v.status, 60, 500);
    check("獨立圖表 " + iv + " 有明確的報價狀態", !!(st && st.status), JSON.stringify(st));
    check("獨立圖表 " + iv + " 狀態列有說明（不是「等待首次輪詢」）", !!(st && st.text && st.text.length > 0 && !/等待首次輪詢/.test(st.text)), JSON.stringify(st && st.text));
    check("獨立圖表 " + iv + " 實際送出 live-quote 請求", liveReqs.some(u => u.includes('interval=' + iv)), JSON.stringify(liveReqs.slice(0, 2)));
    if (st && st.status === 'quote') {
      check("獨立圖表 " + iv + " 盤中：狀態列顯示即時報價", /即時報價/.test(st.text), JSON.stringify(st.text));
      check("獨立圖表 " + iv + " 盤中：最後一根 K 線收盤價 = 即時報價", st.lastClose === st.price, JSON.stringify({ lastClose: st.lastClose, price: st.price }));
    } else if (st && st.status === 'quote-no-bar') {
      // 合成失敗時必須是「看得出來沒更新」的警告，不可沿用綠色「即時報價」
      check("獨立圖表 " + iv + " 合成失敗：狀態列有可見警告（不得顯示綠色即時報價）", /未更新/.test(st.text) && !/^即時報價/.test(st.text.trim()), JSON.stringify(st.text));
    } else {
      check("獨立圖表 " + iv + " 非盤中：狀態列說明原因（休市／不提供／不可用）", /休市|不提供|未更新|不可用|等待|暫時/.test(st.text), JSON.stringify(st.text));
      check("獨立圖表 " + iv + " 非盤中：沒有宣稱有即時價格", !/即時報價\s*[0-9]/.test(st.text), JSON.stringify(st.text));
    }
  }
  const labErrs = errs.slice(0, 3);
  check('獨立圖表無執行期例外', labErrs.length === 0, JSON.stringify(labErrs));

  // ---------- 主介面：報價狀態列 ----------
  await send('Page.navigate', { url: base + '/' });
  await delay(6000);
  await ev('(()=>{const el=Array.from(document.querySelectorAll("button,[role=button]")).find(b=>(b.innerText||"").includes("台股")); if(el) el.click();})()');
  await delay(2000);
  await ev('(()=>{const el=Array.from(document.querySelectorAll("button,[role=button]")).find(b=>/2330|台積電/.test(b.innerText||"")); if(el) el.click();})()');
  const appQuote = await waitEval(QUOTE_LINE, v => v && (v.quote.length > 0 || !!v.overlay), 60, 500);
  check('主介面有報價，或有明確的狀態說明', !!(appQuote && (appQuote.quote.length > 0 || !!appQuote.overlay)), JSON.stringify(appQuote));
  if (appQuote && appQuote.quote.length > 0) {
    check('主介面有報價時不重複顯示狀態列', !appQuote.overlay, JSON.stringify(appQuote.overlay));
  } else {
    check('主介面無報價時狀態列說明原因', !!(appQuote && appQuote.overlay && /休市|未回應|不可用|不提供|延遲|暫停|未更新/.test(appQuote.overlay)), JSON.stringify(appQuote && appQuote.overlay));
  }

  console.log('--- 模擬本機服務中斷 ---');
  server.kill();
  // overlay 自己的心跳每 15 秒打一次 /health，連續 2 次失敗才升級 → 最長約 30 秒。
  // 舊版只等 15 秒，結構上抓不到（app.js 休市時最長 60 秒才輪詢一次）。
  const down = await waitEval('(()=>{const st=document.querySelector(".twe-live-status"); return st?st.innerText.trim():null;})()', v => !!v && /未回應/.test(v), 110, 500);
  check('服務中斷時狀態列說明「本機服務未回應」', !!down && /未回應/.test(down), String(down));

  console.log('--- 服務恢復 ---');
  server = startServer();
  for (let i = 0; i < 60; i++) { try { const r = await fetch(base + '/health'); if (r.ok) break; } catch {} await delay(300); }
  const back = await waitEval('(()=>{const st=document.querySelector(".twe-live-status"); return st?st.innerText.trim():null;})()', v => v == null || !/未回應/.test(v), 110, 500);
  check('服務恢復後「本機服務未回應」提示自動消失', back == null || !/未回應/.test(back), String(back));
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
