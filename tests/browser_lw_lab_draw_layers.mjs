// 守門：獨立圖表（lw-lab）右鍵選單的「依圖層刪除畫線」。
// 圖層 = DRAW_GROUPS 的三組（線條／通道／矩形與測量），細項 = DRAW_TOOLS 各工具。
// 規格：只刪手動畫的線；智能體結構線（id 以 agent- 開頭）不納入，仍由既有的「清除智能體畫線」處理。
// 用真實伺服器 + headless Chrome 驗實際畫面；資料目錄以 TREND_WORKBENCH_DATA 隔離，不碰使用者的 data/。
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const ROOT = process.env.TW_ROOT || process.cwd();
const NODE = process.env.TW_NODE || process.execPath;
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 44061, CDP = 9461, base = 'http://127.0.0.1:' + PORT;
const dataDir = mkdtempSync(join(tmpdir(), 'lw-layers-'));
const profile = mkdtempSync(join(tmpdir(), 'lw-layers-chrome-'));
const out = []; const check = (n, c, i = '') => { out.push([c ? 'PASS' : 'FAIL', n, i]); console.log((c ? 'PASS ' : 'FAIL ') + n + (i ? ' | ' + i : '')); };
let server, chrome, ws, id = 0; const pending = new Map(); const errs = [];
const send = (method, params = {}) => new Promise((resolve, reject) => { const i = ++id; pending.set(i, { resolve, reject }); ws.send(JSON.stringify({ id: i, method, params })); });
let ev, waitEval;
try {
  // ---- 靜態檢查 ----
  const src = readFileSync(join(ROOT, 'public', 'lw-lab.js'), 'utf8');
  check('lw-lab.js 已加入依圖層刪除畫線', src.includes('依圖層刪除畫線') && src.includes('drawClearByGroup') && src.includes('drawClearByTool') && src.includes('lab-ctx-clear-layer'), 'len=' + src.length);
  check('刪除邏輯排除智能體結構線', src.includes('function manualMarks') && src.includes('!isAgentMark(m)'), '');

  server = spawn(NODE, ['server.mjs', '--port', String(PORT)], { cwd: ROOT, env: { ...process.env, TREND_WORKBENCH_DATA: dataDir }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let se = ''; server.stderr.on('data', d => se += d.toString());
  let health; for (let i = 0; i < 50; i++) { try { const r = await fetch(base + '/health'); if (r.ok) { health = await r.json(); break; } } catch {} await delay(300); }
  check('isolated server up', !!health, se.slice(0, 100));
  chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=' + CDP, '--user-data-dir=' + profile, '--window-size=1500,950', 'about:blank'], { stdio: 'ignore', windowsHide: true });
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
  await send('Page.navigate', { url: base + '/lw-lab.html' });
  ev = async expr => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result?.value; };
  waitEval = async (expr, ok, tries = 60, ms = 500) => { let v = null; for (let i = 0; i < tries; i++) { await delay(ms); try { v = await ev(expr); } catch {} if (ok(v)) return v; } return v; };

  await waitEval('window.__lwLab && __lwLab.snapshot()', v => v && v.candles > 0 && !v.loading, 120, 500);
  if (!await ev('window.__lwLab && __lwLab.snapshot().candles > 0').catch(() => false)) {
    await ev('(()=>{ const b=document.getElementById("lab-reload"); if(b) b.click(); })()').catch(() => {});
    await waitEval('window.__lwLab && __lwLab.snapshot()', v => v && v.candles > 0 && !v.loading, 120, 500);
  }
  const snap = await ev('__lwLab.snapshot()');
  check('lab page loaded with K-line data', !!snap && snap.candles >= 800 && snap.errors.length === 0, JSON.stringify({ candles: snap && snap.candles, errors: snap && snap.errors }).slice(0, 200));

  // ---- 滑鼠與鍵盤 ----
  const GEO = "(()=>{const r=document.getElementById('lab-chart').getBoundingClientRect(); return {left:r.left, top:r.top, w:__lwLab.chart.timeScale().width(), h:__lwLab.chart.panes()[0].getHeight()};})()";
  const geo = await ev(GEO);
  const P = (fx, fy) => ({ x: Math.round(geo.left + geo.w * fx), y: Math.round(geo.top + geo.h * fy) });
  const p1 = P(0.40, 0.30), p2 = P(0.62, 0.50), p3 = P(0.52, 0.72);
  const freshRc = async () => { const g = await ev(GEO); return { x: Math.round(g.left + g.w * 0.45), y: Math.round(g.top + g.h * 0.40) }; };
  const moveTo = async (p) => send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y, button: 'none', buttons: 0 });
  const down = async (p, button = 'left', buttons = 1) => send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button, buttons, clickCount: 1 });
  const up = async (p, button = 'left', buttons = 0) => send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button, buttons, clickCount: 1 });
  const clickAt = async (p) => { await moveTo(p); await down(p); await up(p); await delay(70); };
  const keyEsc = async () => { await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 }); await delay(120); };
  const rightClick = async (p) => { await moveTo(p); await down(p, 'right', 2); await up(p, 'right', 0); await delay(180); };

  // ---- 頁面內觀測 ----
  const MARKS = "(()=>{ const st=__lwLab.drawState(); const G={trend:'line',ray:'line',info:'line',extended:'line',trendAngle:'line',horizontal:'line',hray:'line',vertical:'line',cross:'line',parallel:'channel',regress:'channel',flat:'channel',disjoint:'channel',box:'measure',measure:'measure'}; const byGroup={line:0,channel:0,measure:0}; const byTool={}; let agent=0; st.marks.forEach(function(m){ if(String(m.id||'').indexOf('agent-')===0){ agent++; return; } const g=G[m.tool]; if(g) byGroup[g]++; byTool[m.tool]=(byTool[m.tool]||0)+1; }); const raw=JSON.parse(localStorage.getItem('lw-lab:drawings-v1:'+st.key)||'{}'); return { total:st.marks.length, manual:st.marks.length-agent, agent:agent, byGroup:byGroup, byTool:byTool, selectedId:st.selectedId, svg:document.querySelectorAll('#lab-draw-svg .lab-draw-mark').length, stored:(raw.marks||[]).length }; })()";
  const MENU = "(()=>{ const m=document.getElementById('lab-ctx-menu'); if(!m) return null; return { hidden:m.hidden, labels:[...m.querySelectorAll('.lab-ctx-item .lab-ctx-label')].map(function(x){return x.textContent;}), seps:m.querySelectorAll('.lab-ctx-sep').length, layerBtn:!!document.getElementById('lab-ctx-clear-layer') }; })()";
  const SUB = "(()=>{ const s=document.getElementById('lab-ctx-sub'); if(!s||s.hidden) return null; return { hidden:s.hidden, subs:[...s.querySelectorAll('.lab-ctx-subtitle')].map(function(x){return x.textContent;}), items:[...s.querySelectorAll('.lab-ctx-item')].map(function(b){ return { id:b.id||'', label:(b.querySelector('.lab-ctx-label')||{}).textContent||'', disabled:!!b.disabled }; }) }; })()";
  const HOVER_LAYER = "(()=>{ const b=document.getElementById('lab-ctx-clear-layer'); if(b) b.dispatchEvent(new MouseEvent('mouseenter',{bubbles:true})); return !!b; })()";
  const CLOSED = "(()=>{ const m=document.getElementById('lab-ctx-menu'); const s=document.getElementById('lab-ctx-sub'); return { m:m?m.hidden:null, s:s?s.hidden:null }; })()";
  const openLayerSub = async () => { await rightClick(await freshRc()); await ev(HOVER_LAYER); await delay(280); return ev(SUB); };
  const clickSub = async (id) => { const ok = await ev("(()=>{ const s=document.getElementById('lab-ctx-sub'); if(!s) return false; const b=document.getElementById(" + JSON.stringify(id) + "); if(!b) return false; b.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true})); return true; })()"); await delay(320); return ok; };
  const pickTool = async (tid) => ev("(()=>{ const b=[...document.querySelectorAll('#lab-draw-menu .lab-draw-item')].find(function(x){ return x.getAttribute('data-tool')===" + JSON.stringify(tid) + "; }); if(b) b.click(); return !!b; })()");

  // ---- 畫出三個圖層共 7 筆手動畫線 ----
  const plan = [['trend', 2], ['horizontal', 1], ['vertical', 1], ['regress', 2], ['parallel', 3], ['box', 2], ['measure', 2]];
  const pts = [p1, p2, p3];
  for (const [tid, n] of plan) { await pickTool(tid); for (let k = 0; k < n; k++) await clickAt(pts[k]); }
  await keyEsc();
  const m0 = await ev(MARKS);
  check('已畫出三個圖層共 7 筆手動畫線', m0 && m0.total === 7 && m0.agent === 0 && m0.byGroup.line === 3 && m0.byGroup.channel === 2 && m0.byGroup.measure === 2, JSON.stringify(m0));

  // ---- 主選單結構（不動到既有的四個清除項）----
  await rightClick(await freshRc());
  const menu = await ev(MENU);
  check('右鍵選單新增「依圖層刪除畫線」且既有的四個清除項與分隔線不變', menu && menu.hidden === false && menu.layerBtn === true && menu.labels.indexOf('依圖層刪除畫線') >= 0 && menu.labels.slice(-4).join(',') === '清除指標,清除繪圖,清除智能體畫線,全部清除' && menu.seps === 2, JSON.stringify(menu));

  // ---- 子選單結構 ----
  await ev(HOVER_LAYER); await delay(280);
  const sub = await ev(SUB);
  const gItems = sub ? sub.items.filter(i => i.id.indexOf('lab-ctx-layer-') === 0) : [];
  const tItems = sub ? sub.items.filter(i => i.id.indexOf('lab-ctx-tool-') === 0) : [];
  check('子選單列出三個圖層與各工具細項，筆數正確', sub && sub.hidden === false && sub.subs.join(',') === '線條,通道,矩形與測量' && gItems.length === 3 && gItems.map(i => i.label).join(',') === '刪除整個圖層（3 筆）,刪除整個圖層（2 筆）,刪除整個圖層（2 筆）' && tItems.length === 7 && tItems.every(i => i.disabled === false), JSON.stringify(sub).slice(0, 800));

  // ---- 刪除整個「通道」圖層 ----
  const c1 = await clickSub('lab-ctx-layer-channel');
  const m1 = await ev(MARKS);
  const closed1 = await ev(CLOSED);
  check('刪除「通道」圖層只移除通道的線並關閉選單', c1 === true && m1 && m1.total === 5 && m1.byGroup.channel === 0 && m1.byGroup.line === 3 && m1.byGroup.measure === 2 && m1.svg === 5 && m1.stored === 5 && closed1.m === true && closed1.s === true, JSON.stringify({ m1, closed1 }));

  // ---- 只刪單一工具 ----
  await openLayerSub();
  const c2 = await clickSub('lab-ctx-tool-trend');
  const m2 = await ev(MARKS);
  check('只刪「趨勢線」只移除該工具的線', c2 === true && m2 && m2.total === 4 && m2.byTool.trend === undefined && m2.byGroup.line === 2 && m2.byGroup.measure === 2 && m2.svg === 4 && m2.stored === 4, JSON.stringify(m2));

  // ---- 被刪掉的線若正被選取，選取要收回 ----
  const boxId = await ev("(()=>{ const st=__lwLab.drawState(); const m=st.marks.find(function(x){ return x.tool==='box'; }); if(!m) return null; __lwLab.selectDrawing(m.id); return m.id; })()");
  const selBefore = await ev('__lwLab.drawState().selectedId');
  await openLayerSub();
  const c3 = await clickSub('lab-ctx-layer-measure');
  const m3 = await ev(MARKS);
  check('刪除圖層會收回指向已刪線的選取', !!boxId && selBefore === boxId && c3 === true && m3 && m3.total === 2 && m3.byGroup.measure === 0 && m3.byGroup.line === 2 && m3.selectedId === null, JSON.stringify({ boxId, selBefore, m3 }));

  // ---- 智能體結構線不計入圖層 ----
  await rightClick(await freshRc());
  await ev("(()=>{ const m=document.getElementById('lab-ctx-menu'); if(!m) return false; const b=[...m.querySelectorAll('.lab-ctx-item')].find(function(x){ return (x.querySelector('.lab-ctx-label')||{}).textContent==='AI 快速分析'; }); if(b) b.dispatchEvent(new MouseEvent('mouseenter',{bubbles:true})); return !!b; })()");
  await delay(280);
  const structClicked = await ev("(()=>{ const s=document.getElementById('lab-ctx-sub'); if(!s) return false; const b=[...s.querySelectorAll('.lab-ctx-item')].find(function(x){ return (x.querySelector('.lab-ctx-label')||{}).textContent==='結構分析（畫線）'; }); if(!b) return false; b.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true})); return true; })()");
  await delay(700);
  const m4 = await ev(MARKS);
  check('智能體結構線畫出後不計入圖層筆數', structClicked === true && m4 && m4.agent > 0 && m4.manual === 2 && m4.byGroup.line === 2 && m4.byGroup.channel === 0 && m4.byGroup.measure === 0, JSON.stringify(m4));

  // ---- 沒有畫線的圖層顯示為停用 ----
  const sub2 = await openLayerSub();
  const g2 = sub2 ? sub2.items.filter(i => i.id.indexOf('lab-ctx-layer-') === 0) : [];
  check('沒有畫線的圖層顯示為停用', sub2 && g2.length === 3 && g2[0].disabled === false && g2[1].disabled === true && g2[2].disabled === true, JSON.stringify(sub2).slice(0, 700));

  // ---- 刪除「線條」圖層不動智能體結構線 ----
  const c4 = await clickSub('lab-ctx-layer-line');
  const m5 = await ev(MARKS);
  check('刪除「線條」圖層不會動到智能體結構線', c4 === true && m5 && m5.manual === 0 && m5.agent > 0 && m5.total === m5.agent && m5.svg === m5.agent && m5.stored === m5.total, JSON.stringify(m5));

  // ---- 沒有手動畫線時的提示 ----
  const sub3 = await openLayerSub();
  check('沒有手動畫線時子選單只剩停用的提示', sub3 && sub3.subs.length === 0 && sub3.items.length === 1 && sub3.items[0].disabled === true && sub3.items[0].label === '目前沒有手動畫線', JSON.stringify(sub3));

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
