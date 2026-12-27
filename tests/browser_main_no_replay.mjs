// tests/browser_main_no_replay.mjs
// 守門：主介面（index.html）不得再出現「歷史回放」工具列與相關文案；
// 獨立圖表（lw-lab.html）的 K 線回放必須保持可用（避免誤刪）。
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.env.TW_ROOT || process.cwd();
const NODE = process.env.TW_NODE || process.execPath;
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 44011, CDP = 9411, base = 'http://127.0.0.1:' + PORT;
const dataDir = mkdtempSync(join(tmpdir(), 'main-noreplay-'));
const profile = mkdtempSync(join(tmpdir(), 'main-noreplay-chrome-'));

const out = [];
const check = (n, c, i = '') => { out.push([c ? 'PASS' : 'FAIL', n, i]); console.log((c ? 'PASS ' : 'FAIL ') + n + (i ? ' | ' + i : '')); };

let server, chrome, ws, id = 0;
const pending = new Map();
const errs = [];
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const i = ++id; pending.set(i, { resolve, reject });
  ws.send(JSON.stringify({ id: i, method, params }));
});

try {
  server = spawn(NODE, ['server.mjs', '--port', String(PORT)], {
    cwd: ROOT,
    env: { ...process.env, TREND_WORKBENCH_DATA: dataDir },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let se = '';
  server.stderr.on('data', (d) => { se += d.toString(); });
  let health;
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(base + '/health'); if (r.ok) { health = await r.json(); break; } } catch {}
    await delay(300);
  }
  check('isolated server up', !!health, se.slice(0, 100));

  chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--remote-debugging-port=' + CDP, '--user-data-dir=' + profile, '--window-size=1500,950', 'about:blank'],
  { stdio: 'ignore', windowsHide: true });
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch('http://127.0.0.1:' + CDP + '/json/version'); if (r.ok) break; } catch {}
    await delay(300);
  }
  const page = (await (await fetch('http://127.0.0.1:' + CDP + '/json/list')).json()).find((t) => t.type === 'page');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
  ws.addEventListener('message', (evt) => {
    const m = JSON.parse(typeof evt.data === 'string' ? evt.data : Buffer.from(evt.data).toString());
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); return; }
    if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text || 'exception');
  });
  await send('Runtime.enable');
  await send('Page.enable');
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result?.value;
  };
  const waitEval = async (expr, ok, tries = 80, ms = 400) => {
    let v = null;
    for (let i = 0; i < tries; i++) { await delay(ms); try { v = await ev(expr); } catch {} if (ok(v)) return v; }
    return v;
  };

  // ---- 主介面 ----
  await send('Page.navigate', { url: base + '/' });
  const ready = await waitEval(`(()=>{ const p=document.querySelector('.quote-price strong'); const d=document.querySelector('.data-source'); return { price: p ? p.innerText.trim() : '', src: d ? d.innerText.replace(/\\s+/g,' ').trim() : '', canvases: document.querySelectorAll('canvas').length, rows: document.querySelectorAll('.watch-list .watch-row').length }; })()`,
    (v) => v && v.price && v.price !== '—' && v.src && v.rows > 0, 120, 500);
  console.log('MAIN_READY', JSON.stringify(ready).slice(0, 400));
  check('主介面載入完成（有報價、資料來源、觀察清單）', !!ready && ready.price !== '—' && !!ready.src && ready.rows > 0, JSON.stringify(ready).slice(0, 300));

  const probe = await ev(`(()=>{ const t=document.body.innerText; return {
    toolbar: document.querySelectorAll('.replay-toolbar').length,
    counter: document.querySelectorAll('.replay-counter').length,
    returnLive: document.querySelectorAll('.return-live').length,
    rangeReplay: document.querySelectorAll('input[type=range][aria-label*="回放"], input[type=range][aria-label*="Replay"]').length,
    txtReplay: /歷史回放|正在回放|播放歷史|暫停回放|回退一根K線|前進一根K線|回到最新|回放價格|回放進度|截至回放位置/.test(t),
    txtHits: (t.match(/回放/g) || []).length,
    srcLine: (document.querySelector('.data-source') || {innerText:''}).innerText.replace(/\\s+/g,' ').trim(),
  }; })()`);
  console.log('PROBE', JSON.stringify(probe));
  check('主介面不再有 .replay-toolbar 元素', probe.toolbar === 0, 'count=' + probe.toolbar);
  check('主介面不再有回放計數與「回到最新」按鈕', probe.counter === 0 && probe.returnLive === 0, 'counter=' + probe.counter + ' returnLive=' + probe.returnLive);
  check('主介面不再有回放進度滑桿', probe.rangeReplay === 0, 'count=' + probe.rangeReplay);
  check('主介面畫面文字不再出現任何「回放」字樣', probe.txtReplay === false && probe.txtHits === 0, 'hits=' + probe.txtHits);
  check('資料來源列仍正常顯示且未帶回放標記', !!probe.srcLine && probe.srcLine.indexOf('回放') < 0, probe.srcLine.slice(0, 120));
  check('主介面無執行期例外', errs.length === 0, errs.slice(0, 3).join(' ;; ').slice(0, 300));

  // ---- 獨立圖表回放必須保留 ----
  await send('Page.navigate', { url: base + '/lw-lab.html' });
  const lw = await waitEval(`(()=>{ const s = window.__lwLab && __lwLab.snapshot ? __lwLab.snapshot() : null; const btns=[...document.querySelectorAll('button')].map(b=>(b.innerText||b.getAttribute('aria-label')||'').trim()); return { candles: s ? s.candles : 0, loading: s ? s.loading : true, replayBtn: btns.filter(t=>/回放|Replay/i.test(t)).length, replayIds: [...document.querySelectorAll('[id*="replay" i]')].map(e=>e.id) }; })()`,
    (v) => v && v.candles > 0 && !v.loading, 120, 500);
  console.log('LW', JSON.stringify(lw).slice(0, 400));
  check('獨立圖表仍載入 K 線', !!lw && lw.candles > 0 && lw.loading === false, JSON.stringify(lw).slice(0, 200));
  check('獨立圖表回放入口仍存在（未被誤刪）', !!lw && (lw.replayBtn > 0 || lw.replayIds.length > 0), 'btn=' + (lw && lw.replayBtn) + ' ids=' + JSON.stringify(lw && lw.replayIds).slice(0, 200));
  check('獨立圖表無執行期例外', errs.length === 0, errs.slice(0, 3).join(' ;; ').slice(0, 300));
} catch (e) {
  console.log('TEST ERROR', (e && e.stack) || e);
  out.push(['FAIL', 'exception', String(e)]);
} finally {
  if (ws) try { ws.close(); } catch {}
  if (chrome) try { chrome.kill(); } catch {}
  if (server) try { server.kill(); } catch {}
  await delay(300);
  try { rmSync(dataDir, { recursive: true, force: true }); } catch {}
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
  const failed = out.filter((r) => r[0] === 'FAIL').length;
  console.log('SUMMARY ' + (out.length - failed) + '/' + out.length + ' passed');
  process.exit(failed ? 1 : 0);
}