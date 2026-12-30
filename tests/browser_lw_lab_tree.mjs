// 守門：獨立圖表（lw-lab）的「物件樹」與「數據視窗」右側抽屜。
// 規格：物件樹＝標的＋畫線＋指標，工具列只做顯示切換與刪除；數據視窗＝跟著十字游標顯示該根 K 線的 OHLCV 與各指標當根數值。
// 數據視窗只呈現事實數字，不得出現停損／目標價／評級等結論層字樣（法遵）。
// 用真實伺服器 + headless Chrome 驗實際畫面；資料目錄以 TREND_WORKBENCH_DATA 隔離，不碰使用者的 data/。
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const ROOT = process.env.TW_ROOT || process.cwd();
const NODE = process.env.TW_NODE || process.execPath;
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 44067, CDP = 9467, base = 'http://127.0.0.1:' + PORT;
const dataDir = mkdtempSync(join(tmpdir(), 'lw-tree-'));
const profile = mkdtempSync(join(tmpdir(), 'lw-tree-chrome-'));
const out = []; const check = (n, c, i = '') => { out.push([c ? 'PASS' : 'FAIL', n, i]); console.log((c ? 'PASS ' : 'FAIL ') + n + (i ? ' | ' + i : '')); };
let server, chrome, ws, id = 0; const pending = new Map(); const errs = [];
const send = (method, params = {}) => new Promise((resolve, reject) => { const i = ++id; pending.set(i, { resolve, reject }); ws.send(JSON.stringify({ id: i, method, params })); });
let ev, waitEval;
try {
  // ---- 靜態檢查 ----
  const src = readFileSync(join(ROOT, 'public', 'lw-lab.js'), 'utf8');
  const html = readFileSync(join(ROOT, 'public', 'lw-lab.html'), 'utf8');
  check('lw-lab.js 已加入物件樹與數據視窗', src.includes('function treeObjectRows') && src.includes('function dataWindowModel') && src.includes('function initTreePanel') && src.includes('var SERIES_NAMES'), 'len=' + src.length);
  check('lw-lab.html 已加入抽屜與工具列按鈕', html.includes('id="lab-tree-panel"') && html.includes('id="lab-tree-toggle"') && html.includes('id="lab-data-toggle"') && html.includes('lab-tree-objects-body') && html.includes('lab-tree-data-body'), 'len=' + html.length);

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

  // ---- 滑鼠 ----
  const GEO = "(()=>{const r=document.getElementById('lab-chart').getBoundingClientRect(); return {left:r.left, top:r.top, w:__lwLab.chart.timeScale().width(), h:__lwLab.chart.panes()[0].getHeight()};})()";
  const geo = await ev(GEO);
  const P = (fx, fy) => ({ x: Math.round(geo.left + geo.w * fx), y: Math.round(geo.top + geo.h * fy) });
  const moveTo = async (p) => send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y, button: 'none', buttons: 0 });
  const down = async (p, button = 'left', buttons = 1) => send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button, buttons, clickCount: 1 });
  const up = async (p, button = 'left', buttons = 0) => send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button, buttons, clickCount: 1 });
  const clickAt = async (p) => { await moveTo(p); await down(p); await up(p); await delay(70); };
  const keyEsc = async () => { await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 }); await delay(120); };
  const pickTool = async (tid) => ev("(()=>{ const b=[...document.querySelectorAll('#lab-draw-menu .lab-draw-item')].find(function(x){ return x.getAttribute('data-tool')===" + JSON.stringify(tid) + "; }); if(b) b.click(); return !!b; })()");

  // ---- 頁面內觀測 ----
  const PANEL = "(()=>{ const p=document.getElementById('lab-tree-panel'); const ob=document.getElementById('lab-tree-objects-body'); const dw=document.getElementById('lab-tree-data-body'); return { hidden:p?p.hidden:null, objectsHidden:ob?ob.hidden:null, dataHidden:dw?dw.hidden:null, btnTree:document.getElementById('lab-tree-toggle')?document.getElementById('lab-tree-toggle').getAttribute('aria-expanded'):null, btnData:document.getElementById('lab-data-toggle')?document.getElementById('lab-data-toggle').getAttribute('aria-expanded'):null }; })()";
  const TREE = "(()=>{ const rows=[...document.querySelectorAll('#lab-tree-objects-body .lab-tree-row')].map(function(r){ return { cls:r.className, name:(r.querySelector('.lab-tree-name')||{}).textContent||'', sub:(r.querySelector('.lab-tree-sub')||{}).textContent||'', drawId:r.getAttribute('data-draw-id'), indId:r.getAttribute('data-ind-id'), layerId:r.getAttribute('data-layer-id'), icons:r.querySelectorAll('.lab-tree-icon').length }; }); const groups=[...document.querySelectorAll('#lab-tree-objects-body .lab-tree-group-title')].map(function(x){return x.textContent;}); return { groups:groups, rows:rows }; })()";
  const DW = "(()=>{ const m=__lwLab.dataWindow(); const host=document.getElementById('lab-tree-data-body'); return { ok:m.ok, reason:m.reason||'', time:m.time, index:m.index, symbol:m.symbol, timeText:m.timeText, rows:m.rows, groups:(m.groups||[]).map(function(g){ return { id:g.id, label:g.label, names:g.rows.map(function(r){return r[0];}), values:g.rows.map(function(r){return r[1];}) }; }), dom: host?host.textContent.slice(0,600):'' }; })()";
  const MARKS = "(()=>{ const st=__lwLab.drawState(); const raw=JSON.parse(localStorage.getItem('lw-lab:drawings-v1:'+st.key)||'{}'); const hid=JSON.parse(localStorage.getItem('lw-lab:draw-hidden-v1:'+st.key)||'{}'); return { total:st.marks.length, ids:st.marks.map(function(m){return m.id;}), svg:document.querySelectorAll('#lab-draw-svg .lab-draw-mark').length, stored:(raw.marks||[]).length, hiddenIds:(hid.ids||[]), selectedId:st.selectedId }; })()";
  const clickLayerIcon = async (id) => ev("(()=>{ const row=[...document.querySelectorAll('#lab-tree-objects-body .lab-tree-row')].find(function(r){ return r.getAttribute('data-layer-id')===" + JSON.stringify(id) + "; }); if(!row) return false; const b=row.querySelector('.lab-tree-icon.eye'); if(!b) return false; b.click(); return true; })()");
  const clickRowIcon = async (kind, id, cls) => ev("(()=>{ const attr=" + JSON.stringify(kind === 'draw' ? 'data-draw-id' : 'data-ind-id') + "; const row=[...document.querySelectorAll('#lab-tree-objects-body .lab-tree-row')].find(function(r){ return r.getAttribute(attr)===" + JSON.stringify(id) + "; }); if(!row) return false; const b=row.querySelector('.lab-tree-icon.' + " + JSON.stringify(cls) + "); if(!b) return false; b.click(); return true; })()");

  // ---- 預設收合 ----
  const p0 = await ev(PANEL);
  check('面板預設收合且工具列有兩個按鈕', p0 && p0.hidden === true && p0.btnTree === 'false' && p0.btnData === 'false', JSON.stringify(p0));

  // ---- 游標還沒進過圖表時，數據視窗預設顯示最後一根（之後才會跟著游標走） ----
  await ev("(()=>{ document.getElementById('lab-tree-toggle').click(); return true; })()");
  await delay(400);
  const dwInit = await ev(DW);
  const lastIdxInit = await ev('__lwLab.state.candles.length - 1');
  check('游標尚未進圖表時，數據視窗預設顯示最後一根 K 線的 OHLCV', dwInit && dwInit.ok === true && dwInit.index === lastIdxInit && dwInit.rows.length >= 5 && dwInit.rows[0][0] === '開' && dwInit.rows[3][0] === '收' && dwInit.rows[4][0] === '量', JSON.stringify({ index: dwInit && dwInit.index, lastIdxInit, rows: dwInit && dwInit.rows }).slice(0, 400));
  await ev("(()=>{ document.getElementById('lab-tree-close').click(); return true; })()");
  await delay(250);

  // ---- 先畫兩筆手動畫線 ----
  await pickTool('trend'); await clickAt(P(0.35, 0.30)); await clickAt(P(0.55, 0.45));
  await pickTool('horizontal'); await clickAt(P(0.45, 0.60));
  await keyEsc();
  const m0 = await ev(MARKS);
  check('已畫出 2 筆手動畫線', m0 && m0.total === 2 && m0.svg === 2 && m0.stored === 2, JSON.stringify(m0));

  // ---- 開啟物件樹 ----
  await ev("(()=>{ document.getElementById('lab-tree-toggle').click(); return true; })()");
  await delay(400);
  const p1 = await ev(PANEL);
  const t1 = await ev(TREE);
  const drawRows = t1 ? t1.rows.filter(r => r.drawId) : [];
  const indRows = t1 ? t1.rows.filter(r => r.indId) : [];
  const symRows = t1 ? t1.rows.filter(r => !r.drawId && !r.indId && !r.layerId) : [];
  check('工具列按鈕可展開抽屜，兩個區塊都在', p1 && p1.hidden === false && p1.objectsHidden === false && p1.dataHidden === false && p1.btnTree === 'true' && p1.btnData === 'true', JSON.stringify(p1));
  check('物件樹列出標的＋畫線＋指標三組', t1 && t1.groups.length === 3 && t1.groups[0].indexOf('標的') === 0 && t1.groups[1].indexOf('畫線') === 0 && t1.groups[2].indexOf('指標') === 0 && symRows.length === 1 && drawRows.length === 2 && indRows.length > 0, JSON.stringify({ groups: t1 && t1.groups, sym: symRows.length, draw: drawRows.length, ind: indRows.length }).slice(0, 400));
  check('畫線列有眼睛與垃圾桶兩個按鈕，指標列只有眼睛', drawRows.every(r => r.icons === 2) && indRows.every(r => r.icons === 1) && symRows.every(r => r.icons === 0), JSON.stringify({ draw: drawRows.map(r => r.icons), ind: indRows.slice(0, 3).map(r => r.icons) }));

  // ---- 依圖層批次隱藏 ----
  const layerRows0 = t1 ? t1.rows.filter(r => r.layerId) : [];
  check('畫線組只列出有畫線的圖層列', layerRows0.length === 1 && layerRows0[0].layerId === 'line' && layerRows0[0].icons === 1 && /線條/.test(layerRows0[0].name), JSON.stringify(layerRows0));
  const layerHide = await clickLayerIcon('line');
  await delay(300);
  const mL1 = await ev(MARKS);
  const tL1 = await ev(TREE);
  const layerAfter1 = tL1 ? tL1.rows.filter(r => r.layerId) : [];
  check('按圖層眼睛可一次隱藏整層手動畫線（資料與存檔不動）', layerHide === true && mL1 && mL1.total === 2 && mL1.svg === 0 && mL1.stored === 2 && mL1.hiddenIds.length === 2 && layerAfter1.length === 1 && /2\/2/.test(layerAfter1[0].sub), JSON.stringify({ layerHide, mL1, layerAfter1 }).slice(0, 500));
  const layerShow = await clickLayerIcon('line');
  await delay(300);
  const mL2 = await ev(MARKS);
  check('再按一次圖層眼睛可整層顯示回來', layerShow === true && mL2 && mL2.total === 2 && mL2.svg === 2 && mL2.hiddenIds.length === 0, JSON.stringify(mL2));

  // ---- 數據視窗：預設顯示最後一根 ----
  const dw0 = await ev(DW);
  const lastIdx = await ev('__lwLab.state.candles.length - 1');
  const lastClose = await ev('__lwLab.state.candles[__lwLab.state.candles.length-1].close');
  check('數據視窗顯示游標所在 K 線的 OHLCV 與漲跌', dw0 && dw0.ok === true && dw0.index >= 0 && dw0.rows.map(r => r[0]).join(',').indexOf('開,高,低,收,量,漲跌,漲跌幅') === 0 && String(dw0.rows[3][1]).replace(/,/g, '') !== '', JSON.stringify({ index: dw0 && dw0.index, lastIdx, rows: dw0 && dw0.rows, lastClose }).slice(0, 500));
  check('數據視窗列出已開啟指標的當根數值與線名', dw0 && dw0.groups.some(g => g.id === 'ema' && g.names.join(',') === 'EMA 20,EMA 60') && dw0.groups.some(g => g.id === 'volume' && g.names.join(',') === '成交量'), JSON.stringify((dw0 && dw0.groups) || []).slice(0, 600));

  // ---- 數據視窗跟著十字游標 ----
  await moveTo(P(0.30, 0.40));
  await delay(350);
  const dw1 = await ev(DW);
  const cross = await ev("(()=>{ const c=__lwLab.state.candles; const m=__lwLab.dataWindow(); if(!m.ok) return null; const bar=c[m.index]; return { index:m.index, time:bar.time, close:bar.close, rows:m.rows }; })()");
  const shownClose = dw1 && dw1.rows && dw1.rows[3] ? parseFloat(String(dw1.rows[3][1]).replace(/,/g, '')) : NaN;
  check('十字游標移動後數據視窗跟著換成該根 K 線', dw1 && dw1.ok === true && cross && cross.index !== lastIdx && cross.index >= 0 && dw1.time === cross.time && Number.isFinite(shownClose) && Math.abs(shownClose - cross.close) <= Math.max(0.01, Math.abs(cross.close) * 1e-4), JSON.stringify({ dwTime: dw1 && dw1.time, shownClose, cross }).slice(0, 500));

  // ---- 隱藏單一畫線 ----
  const targetId = m0.ids[0];
  const hid1 = await clickRowIcon('draw', targetId, 'eye');
  await delay(300);
  const m1 = await ev(MARKS);
  const t2 = await ev(TREE);
  const rowAfter = t2 ? t2.rows.find(r => r.drawId === targetId) : null;
  check('按眼睛可隱藏單一畫線（不刪資料、SVG 少一條、狀態有存檔）', hid1 === true && m1 && m1.total === 2 && m1.svg === 1 && m1.stored === 2 && m1.hiddenIds.indexOf(targetId) >= 0 && rowAfter && rowAfter.cls.indexOf('off') >= 0, JSON.stringify({ hid1, m1, rowAfter }).slice(0, 500));

  // ---- 全部顯示 ----
  await ev("(()=>{ document.getElementById('lab-tree-show-all').click(); return true; })()");
  await delay(300);
  const m2 = await ev(MARKS);
  check('「全部顯示」把隱藏的畫線叫回來', m2 && m2.total === 2 && m2.svg === 2 && m2.hiddenIds.length === 0, JSON.stringify(m2));

  // ---- 全部隱藏 ----
  await ev("(()=>{ document.getElementById('lab-tree-hide-all').click(); return true; })()");
  await delay(300);
  const m3 = await ev(MARKS);
  check('「全部隱藏」把全部畫線收起來但資料還在', m3 && m3.total === 2 && m3.svg === 0 && m3.stored === 2 && m3.hiddenIds.length === 2, JSON.stringify(m3));
  await ev("(()=>{ document.getElementById('lab-tree-show-all').click(); return true; })()");
  await delay(300);

  // ---- 從物件樹刪除畫線 ----
  const delId = m0.ids[1];
  const del1 = await clickRowIcon('draw', delId, 'del');
  await delay(350);
  const m4 = await ev(MARKS);
  const t3 = await ev(TREE);
  check('按垃圾桶可從物件樹刪除單一畫線', del1 === true && m4 && m4.total === 1 && m4.svg === 1 && m4.stored === 1 && m4.ids.indexOf(delId) < 0 && t3 && t3.rows.filter(r => r.drawId).length === 1, JSON.stringify({ del1, m4 }).slice(0, 400));

  // ---- 指標顯示切換 ----
  const indOff = await clickRowIcon('ind', 'ema', 'eye');
  await delay(400);
  const s1 = await ev("(()=>{ const t=__lwLab.treeRows(); const r=t.find(function(x){ return x.kind==='indicator' && x.id==='ema'; }); return { on:r?r.on:null, listed:!!r }; })()");
  const indOn = await clickRowIcon('ind', 'ema', 'eye');
  await delay(400);
  const s2 = await ev("(()=>{ const t=__lwLab.treeRows(); const r=t.find(function(x){ return x.kind==='indicator' && x.id==='ema'; }); return { on:r?r.on:null, listed:!!r }; })()");
  check('物件樹可關閉並再開回指標', indOff === true && indOn === true && s1 && s1.listed === true && s1.on === false && s2 && s2.listed === true && s2.on === true, JSON.stringify({ indOff, indOn, s1, s2 }));

  // ---- 法遵：數據視窗不得出現結論層字樣 ----
  const dw2 = await ev(DW);
  const banned = ['停損', '目標價', '買進', '賣出', '評級', '建議', '看多', '看空'];
  const hit = banned.filter(w => (dw2 && dw2.dom || '').indexOf(w) >= 0);
  check('數據視窗只呈現事實數字（無停損／目標價／評級等字樣）', hit.length === 0, 'hit=' + JSON.stringify(hit) + ' dom=' + String(dw2 && dw2.dom).slice(0, 200));

  // ---- 關閉 ----
  await ev("(()=>{ document.getElementById('lab-tree-close').click(); return true; })()");
  await delay(250);
  const p2 = await ev(PANEL);
  check('關閉鈕可收起抽屜', p2 && p2.hidden === true && p2.btnTree === 'false' && p2.btnData === 'false', JSON.stringify(p2));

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
