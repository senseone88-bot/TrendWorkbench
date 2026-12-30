// 守門：主介面圖表分時週期的「換日分隔線 + 日期標籤」。
// public/app.js 是外部預先建置的 minified bundle，以 tools/patch_day_marks.mjs 做字串層修補。
// 用真實伺服器 + headless Chrome 驗實際畫面；資料目錄以 TREND_WORKBENCH_DATA 隔離，不碰使用者的 data/。
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const ROOT = process.env.TW_ROOT || process.cwd();
const NODE = process.env.TW_NODE || process.execPath;
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 44047, CDP = 9447, base = 'http://127.0.0.1:' + PORT;
const dataDir = mkdtempSync(join(tmpdir(), 'tw-daymarks-'));
const profile = mkdtempSync(join(tmpdir(), 'tw-daymarks-chrome-'));
const out = []; const check = (n, c, i = '') => { out.push([c ? 'PASS' : 'FAIL', n, i]); console.log((c ? 'PASS ' : 'FAIL ') + n + (i ? ' | ' + i : '')); };
const pad2 = n => String(n).padStart(2, '0');
const localDate = t => { const d = new Date(t * 1000); return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); };
let server, chrome, ws, id = 0; const pending = new Map(); const errs = [];
let ev, waitEval;
try {
  // ---- 靜態檢查 ----
  const bundle = readFileSync(join(ROOT, 'public', 'app.js'), 'utf8');
  check('app.js 已套用換日標記修補', bundle.includes('chart-day-marks') && bundle.includes('twDmIntraday') && bundle.includes('twDmDt'), 'guard=' + bundle.includes('chart-day-marks'));
  const dry = spawnSync(NODE, [join(ROOT, 'tools', 'patch_day_marks.mjs'), '--dry-run'], { encoding: 'utf8', cwd: ROOT });
  check('修補腳本重跑冪等（--dry-run 回報已套用）', dry.status === 0 && /已套用/.test(dry.stdout || ''), (dry.stdout || dry.stderr || '').trim().slice(0, 160));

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
    const svg = document.querySelector('.terminal-chart');
    const g = document.querySelector('[data-testid="chart-day-marks"]');
    const iv = (document.querySelector('.interval-buttons button.active') || {}).innerText || '';
    const plot = svg ? svg.querySelector('clipPath rect') : null;
    if (!g) return { interval: iv, marks: 0, items: [], aria: null };
    const items = [...g.children].map(k => {
      const line = k.querySelector('line');
      const text = k.querySelector('text');
      return {
        date: k.getAttribute('data-date'),
        index: Number(k.getAttribute('data-index')),
        x1: line ? Number(line.getAttribute('x1')) : null,
        x2: line ? Number(line.getAttribute('x2')) : null,
        y1: line ? Number(line.getAttribute('y1')) : null,
        y2: line ? Number(line.getAttribute('y2')) : null,
        label: text ? (text.textContent || '').trim() : null,
        lx: text ? Number(text.getAttribute('x')) : null,
        ly: text ? Number(text.getAttribute('y')) : null,
      };
    });
    return { interval: iv, marks: items.length, items, aria: g.getAttribute('aria-label') };
  })()`;

  const wellFormed = s => {
    if (!s || !Array.isArray(s.items)) return { ok: false, why: 'no items' };
    for (const m of s.items) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(m.date))) return { ok: false, why: 'date format ' + m.date };
      if (!Number.isInteger(m.index)) return { ok: false, why: 'index ' + m.index };
      if (!(m.x1 === m.x2) || !(m.y1 < m.y2)) return { ok: false, why: 'line ' + JSON.stringify(m) };
      if (m.label !== null) {
        const short = String(m.date).slice(5).replace(/-/g, '/');
        const full = String(m.date).replace(/-/g, '/');
        if (m.label !== short && m.label !== full) return { ok: false, why: 'label ' + m.label + ' vs ' + m.date };
        if (!(m.lx >= m.x1) || !(m.ly > m.y1)) return { ok: false, why: 'label pos ' + JSON.stringify(m) };
      }
    }
    for (let i = 1; i < s.items.length; i++) {
      if (!(s.items[i].date > s.items[i - 1].date)) return { ok: false, why: 'dates not increasing' };
      if (!(s.items[i].index > s.items[i - 1].index)) return { ok: false, why: 'index not increasing' };
    }
    const labeled = s.items.filter(m => m.label !== null);
    for (let i = 1; i < labeled.length; i++) {
      if (labeled[i].x1 - labeled[i - 1].x1 < 63.9) return { ok: false, why: 'labels too close ' + (labeled[i].x1 - labeled[i - 1].x1) };
    }
    return { ok: true, why: '' };
  };

  // ---- 預設 1 小時 ----
  await send('Page.navigate', { url: base + '/' });
  await waitEval('!!(document.querySelector(".terminal-chart") && document.querySelector(".data-source"))', v => v === true);
  const s1 = await waitEval(SNAP, v => v && v.marks > 0, 60, 500);
  check('1 小時圖有換日分隔線', !!s1 && s1.marks > 0, JSON.stringify(s1 && { interval: s1.interval, marks: s1.marks }));
  const wf1 = wellFormed(s1);
  check('換日標記格式正確（日期遞增、線貫穿繪圖區、標籤等於日期）', wf1.ok, wf1.ok ? '' : wf1.why);
  check('標籤去擠：相鄰日期標籤距離 >= 64px', wf1.ok, wf1.ok ? ('labels=' + (s1.items || []).filter(m => m.label !== null).length) : wf1.why);
  check('換日標記群組有 aria-label', !!s1 && !!s1.aria, JSON.stringify(s1 && s1.aria));

  // ---- 標記日期確實是 K 線資料的換日點 ----
  const api = await (await fetch(base + '/api/candles?market=crypto&symbol=BTCUSDT&interval=1h')).json();
  const candles = api.candles || [];
  const dayStarts = new Set();
  let prev = '';
  for (const c of candles) { const d = localDate(c.time); if (d !== prev) { dayStarts.add(d); prev = d; } }
  const missing = (s1 && s1.items ? s1.items : []).map(m => m.date).filter(d => !dayStarts.has(d));
  check('每個標記日期都是資料中的換日點', candles.length > 0 && missing.length === 0, JSON.stringify({ candles: candles.length, marks: s1 && s1.marks, missing }));

  // ---- 4 小時：跨多天，標記更多 ----
  await ev('(()=>{const b=[...document.querySelectorAll(".interval-buttons button")].find(x=>(x.innerText||"").trim()==="4小時"); if(b) b.click(); return !!b;})()');
  const s4 = await waitEval(SNAP, v => v && v.marks > 0, 60, 500);
  check('4 小時圖有換日分隔線', !!s4 && s4.marks > 0, JSON.stringify(s4 && { interval: s4.interval, marks: s4.marks }));
  const wf4 = wellFormed(s4);
  check('4 小時換日標記格式正確', wf4.ok, wf4.ok ? '' : wf4.why);

  // ---- 日線：不畫換日標記 ----
  await ev('(()=>{const b=[...document.querySelectorAll(".interval-buttons button")].find(x=>(x.innerText||"").trim()==="日線"); if(b) b.click(); return !!b;})()');
  const sD = await waitEval(SNAP, v => v && v.interval === '日線', 60, 500);
  check('日線不畫換日分隔線（只在分時生效）', !!sD && sD.marks === 0, JSON.stringify(sD && { interval: sD.interval, marks: sD.marks }));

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