// 守門：主介面圖表右側「未來區段」（未來換日分隔線 + 日期標籤 + 底部時間刻度延伸）。
// public/app.js 是外部預先建置的 minified bundle，以 tools/patch_future_space.mjs 做字串層修補；
// 工具列輸入框在 public/tw-enhance.js（initFutureSpaceControl）。
// 用真實伺服器 + headless Chrome 驗實際畫面；資料目錄以 TREND_WORKBENCH_DATA 隔離，不碰使用者的 data/。
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const ROOT = process.env.TW_ROOT || process.cwd();
const NODE = process.env.TW_NODE || process.execPath;
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 44053, CDP = 9453, base = 'http://127.0.0.1:' + PORT;
const dataDir = mkdtempSync(join(tmpdir(), 'tw-future-'));
const profile = mkdtempSync(join(tmpdir(), 'tw-future-chrome-'));
const out = []; const check = (n, c, i = '') => { out.push([c ? 'PASS' : 'FAIL', n, i]); console.log((c ? 'PASS ' : 'FAIL ') + n + (i ? ' | ' + i : '')); };
const pad2 = n => String(n).padStart(2, '0');
const localDate = t => { const d = new Date(t * 1000); return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); };
let server, chrome, ws, id = 0; const pending = new Map(); const errs = [];
let ev, waitEval;
try {
  // ---- 靜態檢查 ----
  const bundle = readFileSync(join(ROOT, 'public', 'app.js'), 'utf8');
  check('app.js 已套用未來區段修補', bundle.includes('chart-future') && bundle.includes('twFutPct') && bundle.includes('twFutN'), 'guard=' + bundle.includes('chart-future'));
  const dry = spawnSync(NODE, [join(ROOT, 'tools', 'patch_future_space.mjs'), '--dry-run'], { encoding: 'utf8', cwd: ROOT });
  check('修補腳本重跑冪等（--dry-run 回報已套用）', dry.status === 0 && /已套用/.test(dry.stdout || ''), (dry.stdout || dry.stderr || '').trim().slice(0, 160));
  const enh = readFileSync(join(ROOT, 'public', 'tw-enhance.js'), 'utf8');
  check('tw-enhance.js 已注入未來區段控制項', enh.includes('initFutureSpaceControl') && enh.includes('tw-future-pct') && enh.includes('twFuturePct'), 'len=' + enh.length);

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
  waitEval = async (expr, ok, tries = 80, ms = 500) => { let v = null; for (let i = 0; i < tries; i++) { await delay(ms); try { v = await ev(expr); } catch {} if (ok(v)) return v; } return v; };

  const SNAP = `(()=>{
    const g = document.querySelector('[data-testid="chart-future"]');
    const iv = (document.querySelector('.interval-buttons button.active') || {}).innerText || '';
    const ctl = document.querySelector('[data-testid="future-space-control"]');
    const input = document.getElementById('twe-future-pct');
    const hist = document.querySelector('[data-testid="chart-day-marks"]');
    const o = { interval: iv, present: !!g, ctl: !!ctl, value: input ? input.value : null,
      aria: input ? input.getAttribute('aria-label') : null,
      histMarks: hist ? hist.children.length : 0, start: null, label: null, ticks: [], marks: [], texts: [] };
    if (!g) return o;
    const s = g.querySelector('[data-testid="chart-future-start"]');
    o.start = s ? Number(s.getAttribute('x1')) : null;
    const l = g.querySelector('[data-testid="chart-future-label"]');
    o.label = l ? (l.textContent || '').trim() : null;
    o.ticks = [...g.querySelectorAll('[data-testid="chart-future-tick"]')].map(k => {
      const t = k.querySelector('text');
      return { time: Number(k.getAttribute('data-time')), x: Number(t.getAttribute('x')), label: (t.textContent || '').trim() };
    });
    o.marks = [...g.querySelectorAll('[data-testid="chart-future-day-mark"]')].map(k => {
      const t = k.querySelector('text');
      return { date: k.getAttribute('data-date'), index: Number(k.getAttribute('data-index')),
        x: Number(k.querySelector('line').getAttribute('x1')), label: t ? (t.textContent || '').trim() : null };
    });
    o.texts = [...g.querySelectorAll('text')].map(t => (t.textContent || '').trim());
    return o;
  })()`;

  const SET = v => `(()=>{const i=document.getElementById('twe-future-pct'); if(!i) return null; i.value='${v}'; i.dispatchEvent(new Event('change',{bubbles:true})); return i.value;})()`;

  // 未來換日標記的格式守門（允許 0 筆：百分比太小、未來區段沒跨日時本來就不會有）。
  const futWf = s => {
    if (!s || !Array.isArray(s.marks)) return { ok: false, why: 'no marks array' };
    for (const m of s.marks) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(m.date))) return { ok: false, why: 'date format ' + m.date };
      if (!Number.isInteger(m.index)) return { ok: false, why: 'index ' + m.index };
      if (!(m.x >= s.start)) return { ok: false, why: 'mark left of future start ' + JSON.stringify(m) };
      if (m.label !== null) {
        const short = String(m.date).slice(5).replace(/-/g, '/');
        const full = String(m.date).replace(/-/g, '/');
        if (m.label !== short && m.label !== full) return { ok: false, why: 'label ' + m.label + ' vs ' + m.date };
      }
    }
    for (let i = 1; i < s.marks.length; i++) {
      if (!(s.marks[i].date > s.marks[i - 1].date)) return { ok: false, why: 'dates not increasing' };
      if (!(s.marks[i].x > s.marks[i - 1].x)) return { ok: false, why: 'x not increasing' };
    }
    const labeled = s.marks.filter(m => m.label !== null);
    for (let i = 1; i < labeled.length; i++) {
      if (labeled[i].x - labeled[i - 1].x < 63.9) return { ok: false, why: 'labels too close ' + (labeled[i].x - labeled[i - 1].x) };
    }
    return { ok: true, why: '' };
  };

  // ---- 預設 1 小時 ----
  await send('Page.navigate', { url: base + '/' });
  await waitEval('!!(document.querySelector(".terminal-chart") && document.querySelector(".data-source"))', v => v === true);
  const s1 = await waitEval(SNAP, v => v && v.present && v.ticks.length > 0, 80, 500);
  check('工具列有未來區段控制項，預設 15%', !!s1 && s1.ctl === true && s1.value === '15' && !!s1.aria, JSON.stringify(s1 && { ctl: s1.ctl, value: s1.value, aria: s1.aria }));
  check('1 小時圖有未來區段（起點線 + 「未來」標籤）', !!s1 && s1.present && s1.start > 0 && (s1.label === '未來' || s1.label === 'Future'), JSON.stringify(s1 && { start: s1.start, label: s1.label }));

  const api = await (await fetch(base + '/api/candles?market=crypto&symbol=BTCUSDT&interval=1h')).json();
  const candles = api.candles || [];
  const maxTime = candles.reduce((m, c) => Math.max(m, Number(c.time) || 0), 0);
  const lastDate = maxTime ? localDate(maxTime) : '';
  check('未來底部時間刻度存在且都在最後一根真實 K 線之後', !!s1 && candles.length > 0 && s1.ticks.length > 0 && s1.ticks.every(t => t.time > maxTime && t.x >= s1.start && !!t.label), JSON.stringify({ maxTime, ticks: s1 && s1.ticks.map(t => t.time), x: s1 && s1.ticks.map(t => t.x), start: s1 && s1.start }));
  const inc = !!s1 && s1.ticks.every((t, i) => i === 0 || t.time > s1.ticks[i - 1].time);
  check('未來刻度時間嚴格遞增', inc, JSON.stringify(s1 && s1.ticks.map(t => t.time)));
  // 15% 在 1 小時圖只往後約 9 小時，通常不跨日 → 允許 0 筆；但有的話必須格式正確且日期晚於最後一根真實 K 線。
  const wf15 = futWf(s1);
  check('15%：未來換日標記（若有）格式正確且日期晚於最後一根真實 K 線', wf15.ok && (s1 && s1.marks ? s1.marks : []).every(m => m.date > lastDate), JSON.stringify({ lastDate, marks: s1 && s1.marks.map(m => ({ d: m.date, x: m.x, label: m.label })), why: wf15.why }));
  check('歷史換日標記仍在（未來區段沒有蓋掉舊標記）', !!s1 && s1.histMarks > 0, JSON.stringify(s1 && { histMarks: s1.histMarks }));
  const bad = (s1 && s1.texts ? s1.texts : []).filter(t => /多空|偏多|偏空|評級|分數|信心|停損|目標價|看多|看空|買入|賣出|bias|score|confidence|stop loss|target/i.test(t));
  check('合規：未來區段只出現日期與「未來」字樣，沒有結論層文字', bad.length === 0, JSON.stringify({ texts: s1 && s1.texts, bad }));

  // ---- 調到 30%：未來區段變寬 ----
  const set30 = await ev(SET(30));
  const s30 = await waitEval(SNAP, v => v && v.present && v.value === '30' && v.ticks.length > 0, 60, 500);
  check('輸入 30% 後未來區段變寬（起點左移）', !!s30 && set30 === '30' && s30.start < s1.start, JSON.stringify({ start15: s1 && s1.start, start30: s30 && s30.start, ticks30: s30 && s30.ticks.length }));

  // ---- 調到 0%：未來區段消失 ----
  const set0 = await ev(SET(0));
  const s0 = await waitEval(SNAP, v => v && v.value === '0' && v.present === false, 60, 500);
  check('輸入 0% 後未來區段消失', !!s0 && set0 === '0' && s0.present === false, JSON.stringify(s0 && { value: s0.value, present: s0.present }));

  // ---- 超界 200 → 夾到 80 ----
  const set200 = await ev(SET(200));
  const s80 = await waitEval(SNAP, v => v && v.value === '80' && v.present && v.ticks.length > 0, 60, 500);
  check('輸入 200% 被夾到 80%', !!s80 && set200 === '80' && s80.present === true, JSON.stringify({ set200, value: s80 && s80.value, ticks: s80 && s80.ticks.length }));
  check('80%：未來換日分隔線出現且日期都晚於最後一根真實 K 線的日期', !!s80 && s80.marks.length > 0 && s80.marks.every(m => m.date > lastDate), JSON.stringify({ lastDate, marks: s80 && s80.marks.map(m => ({ d: m.date, x: m.x, label: m.label })) }));
  const wf80 = futWf(s80);
  check('80%：未來換日標記格式正確（日期遞增、標籤等於日期、去擠 >= 64px）', wf80.ok, wf80.ok ? ('marks=' + (s80 ? s80.marks.length : 0)) : wf80.why);

  // ---- 重新整理後設定保留 ----
  await send('Page.navigate', { url: base + '/' });
  await waitEval('!!(document.querySelector(".terminal-chart") && document.querySelector(".data-source"))', v => v === true);
  const sR = await waitEval(SNAP, v => v && v.present && v.value === '80' && v.ticks.length > 0, 80, 500);
  check('重新整理後設定保留（80%）且未來區段仍在', !!sR && sR.value === '80' && sR.present === true, JSON.stringify(sR && { value: sR.value, present: sR.present, ticks: sR.ticks.length }));

  // ---- 日線：不畫未來換日分隔線，但未來刻度仍在 ----
  await ev('(()=>{const b=[...document.querySelectorAll(".interval-buttons button")].find(x=>(x.innerText||"").trim()==="日線"); if(b) b.click(); return !!b;})()');
  const sD = await waitEval(SNAP, v => v && v.interval === '日線' && v.present, 80, 500);
  check('日線：未來底部刻度仍在、未來換日分隔線不畫', !!sD && sD.ticks.length > 0 && sD.marks.length === 0, JSON.stringify(sD && { interval: sD.interval, ticks: sD.ticks.length, marks: sD.marks.length }));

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
