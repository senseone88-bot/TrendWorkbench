// 主介面圖表右鍵選單：一鍵清除畫線（含復原）
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.env.TW_ROOT || process.cwd();
const NODE = process.env.TW_NODE || process.execPath;
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 43997, CDP = 9377, base = 'http://127.0.0.1:' + PORT;
const dataDir = mkdtempSync(join(tmpdir(), 'main-draw-'));
const profile = mkdtempSync(join(tmpdir(), 'main-draw-chrome-'));

const out = [];
const check = (n, c, i = '') => { out.push([c ? 'PASS' : 'FAIL', n, i]); console.log((c ? 'PASS ' : 'FAIL ') + n + (i ? ' | ' + i : '')); };
let server, chrome, ws, id = 0;
const pending = new Map();
const errs = [];
const send = (method, params = {}) => new Promise((resolve, reject) => { const i = ++id; pending.set(i, { resolve, reject }); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async expr => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result?.value;
};
const waitFor = async (expr, ok, tries = 60, ms = 400) => {
  let v = null;
  for (let i = 0; i < tries; i++) { await delay(ms); try { v = await ev(expr); } catch {} if (ok(v)) return v; }
  return v;
};
const clickAt = async (x, y) => {
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
};
const rightClickAt = async (x, y) => {
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'right', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'right', clickCount: 1 });
};

try {
  server = spawn(NODE, ['server.mjs', '--port', String(PORT)], { cwd: ROOT, env: { ...process.env, TREND_WORKBENCH_DATA: dataDir }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let se = ''; server.stderr.on('data', d => se += d.toString());
  let health = null;
  for (let i = 0; i < 60; i++) { try { const r = await fetch(base + '/health'); if (r.ok) { health = await r.json(); break; } } catch {} await delay(300); }
  check('isolated server up', !!health, se.slice(0, 120));

  chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=' + CDP, '--user-data-dir=' + profile, '--window-size=1500,950', 'about:blank'], { stdio: 'ignore', windowsHide: true });
  for (let i = 0; i < 60; i++) { try { const r = await fetch('http://127.0.0.1:' + CDP + '/json/version'); if (r.ok) break; } catch {} await delay(300); }
  const page = (await (await fetch('http://127.0.0.1:' + CDP + '/json/list')).json()).find(t => t.type === 'page');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
  ws.addEventListener('message', evt => {
    const m = JSON.parse(typeof evt.data === 'string' ? evt.data : Buffer.from(evt.data).toString());
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); return; }
    if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text || 'exception');
  });
  await send('Runtime.enable'); await send('Page.enable');

  await send('Page.navigate', { url: base + '/' });
  const ready = await waitFor('(()=>{const p=document.querySelector(".draw-picker");return !!(p && !p.disabled && document.querySelector(\'[data-testid="manual-chart-drawings"]\'));})()', v => v === true, 160, 500);
  check('main chart and drawing tools ready', ready === true);

  // 用主程式自己的畫線工具畫一條趨勢線
  const picker = await ev('(()=>{const p=document.querySelector(".draw-picker");const r=p.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};})()');
  await clickAt(picker.x, picker.y);
  await delay(700);
  const menuOpened = await ev('document.querySelector(".draw-picker").getAttribute("aria-expanded")');
  check('drawing tool menu opens', menuOpened === 'true', 'expanded=' + menuOpened);
  const tool = await ev('(()=>{const b=document.querySelector(\'button[data-tool="trend"]\');if(!b)return null;const r=b.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};})()');
  check('trend line tool available', !!tool);
  await clickAt(tool.x, tool.y);
  await delay(600);
  const box = await ev('(()=>{const g=document.querySelector(\'[data-testid="manual-chart-drawings"]\');const svg=g.closest("svg");const r=svg.getBoundingClientRect();return {x1:r.left+r.width*0.45,y1:r.top+r.height*0.40,x2:r.left+r.width*0.62,y2:r.top+r.height*0.62};})()');
  await clickAt(box.x1, box.y1);
  await delay(500);
  await clickAt(box.x2, box.y2);
  await delay(900);
  const created = await ev(`(()=>{
    const keys = [];
    for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.indexOf('trend-chart-drawings-v1:') === 0) keys.push(k); }
    let marks = 0;
    keys.forEach(k => { try { const o = JSON.parse(localStorage.getItem(k) || '{}'); marks += (o.marks || []).length; } catch (e) {} });
    return { keys, marks, rendered: document.querySelectorAll('[data-testid="manual-chart-drawings"] > *').length };
  })()`);
  check('drawing created via main app tools', created.marks === 1 && created.rendered === 1, JSON.stringify(created));

  // 右鍵圖表 → 右鍵選單
  const ctx = await ev(`(()=>{
    const svg = document.querySelector('[data-testid="manual-chart-drawings"]').closest('svg');
    const r = svg.getBoundingClientRect();
    svg.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 60, clientY: r.top + 60, button: 2 }));
    const m = document.querySelector('#tw-enhance-ctx-menu');
    return { exists: !!m, hidden: m ? m.hidden : null,
      items: m ? [...m.querySelectorAll('.twe-ctx-item')].map(b => ({ label: b.textContent.trim(), disabled: b.disabled })) : [],
      subtitle: m ? (m.querySelector('.twe-ctx-subtitle') || {}).textContent : '' };
  })()`);
  check('right click on chart opens context menu', ctx.exists === true && ctx.hidden === false, JSON.stringify(ctx));
  check('menu shows 一鍵清除全部畫線 (enabled)', ctx.items.some(i => i.label.indexOf('清除全部畫線') >= 0 && i.disabled === false), JSON.stringify(ctx.items));
  check('menu shows symbol scoped clear (enabled)', ctx.items.some(i => i.label.indexOf('只清除') >= 0 && i.disabled === false), JSON.stringify(ctx.items));
  check('menu subtitle reports drawing count', /1 筆/.test(ctx.subtitle || ''), ctx.subtitle);

  // 右鍵圖表以外不開選單
  const outside = await ev(`(()=>{
    const m = document.querySelector('#tw-enhance-ctx-menu');
    m.hidden = true;
    document.body.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5, button: 2 }));
    return { hidden: m.hidden };
  })()`);
  check('right click outside chart does not open menu', outside.hidden === true, JSON.stringify(outside));

  // 一鍵清除全部畫線
  await ev(`(()=>{
    const svg = document.querySelector('[data-testid="manual-chart-drawings"]').closest('svg');
    const r = svg.getBoundingClientRect();
    svg.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 60, clientY: r.top + 60, button: 2 }));
    const btn = [...document.querySelectorAll('#tw-enhance-ctx-menu .twe-ctx-item')].find(b => b.textContent.indexOf('清除全部畫線') >= 0);
    if (btn) btn.click();
    return !!btn;
  })()`);
  await delay(700);
  const afterClear = await ev(`(()=>{
    const keys = [];
    for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.indexOf('trend-chart-drawings-v1:') === 0) keys.push(k); }
    let marks = 0;
    keys.forEach(k => { try { const o = JSON.parse(localStorage.getItem(k) || '{}'); marks += (o.marks || []).length; } catch (e) {} });
    const toast = [...document.querySelectorAll('#tw-enhance-toasts .twe-toast')].map(t => ({ text: t.textContent, undo: !!t.querySelector('.twe-toast-btn') }));
    return { marks, rendered: document.querySelectorAll('[data-testid="manual-chart-drawings"] > *').length, toast };
  })()`);
  check('clear all empties stored drawings', afterClear.marks === 0, JSON.stringify(afterClear));
  check('main app re-renders with no drawings', afterClear.rendered === 0, 'rendered=' + afterClear.rendered);
  check('undo toast appears after clearing', afterClear.toast.some(t => t.undo && /已清除 1 筆/.test(t.text)), JSON.stringify(afterClear.toast));

  // 復原
  const undone = await ev(`(()=>{ const b = document.querySelector('#tw-enhance-toasts .twe-toast-btn'); if (!b) return false; b.click(); return true; })()`);
  await delay(700);
  const afterUndo = await ev(`(()=>{
    const keys = [];
    for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.indexOf('trend-chart-drawings-v1:') === 0) keys.push(k); }
    let marks = 0;
    keys.forEach(k => { try { const o = JSON.parse(localStorage.getItem(k) || '{}'); marks += (o.marks || []).length; } catch (e) {} });
    return { marks, rendered: document.querySelectorAll('[data-testid="manual-chart-drawings"] > *').length };
  })()`);
  check('undo restores the drawing', undone === true && afterUndo.marks === 1 && afterUndo.rendered === 1, JSON.stringify(afterUndo));

  // 只清除目前標的的畫線
  await ev(`(()=>{
    const svg = document.querySelector('[data-testid="manual-chart-drawings"]').closest('svg');
    const r = svg.getBoundingClientRect();
    svg.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 60, clientY: r.top + 60, button: 2 }));
    const btn = [...document.querySelectorAll('#tw-enhance-ctx-menu .twe-ctx-item')].find(b => b.textContent.indexOf('只清除') >= 0);
    if (btn) btn.click();
    return !!btn;
  })()`);
  await delay(700);
  const afterScoped = await ev(`(()=>{
    const keys = [];
    for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.indexOf('trend-chart-drawings-v1:') === 0) keys.push(k); }
    let marks = 0;
    keys.forEach(k => { try { const o = JSON.parse(localStorage.getItem(k) || '{}'); marks += (o.marks || []).length; } catch (e) {} });
    return { marks, rendered: document.querySelectorAll('[data-testid="manual-chart-drawings"] > *').length };
  })()`);
  check('symbol scoped clear removes the drawing', afterScoped.marks === 0 && afterScoped.rendered === 0, JSON.stringify(afterScoped));

  check('no runtime exceptions', errs.length === 0, errs.slice(0, 3).join(' ;; ').slice(0, 300));
} catch (e) {
  console.log('TEST ERROR', e && e.stack || e);
  out.push(['FAIL', 'exception', String(e)]);
} finally {
  if (ws) try { ws.close(); } catch {}
  if (chrome?.pid) try { spawnSync('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
  if (server?.pid) try { spawnSync('taskkill', ['/PID', String(server.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
  try { rmSync(dataDir, { recursive: true, force: true }); } catch {}
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
}
const fails = out.filter(x => x[0] === 'FAIL');
console.log('SUMMARY pass=' + (out.length - fails.length) + ' fail=' + fails.length);
process.exit(fails.length ? 1 : 0);
