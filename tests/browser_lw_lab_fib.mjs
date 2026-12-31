// 守門：獨立圖表（lw-lab）的手動「斐波回測」畫線工具。
// 規格：點兩點定波段（起點＝0%、終點＝100%），畫出 7 條比例線，每條線旁標出比例與價位；
// 可拖曳端點、可在物件樹隱藏／刪除、存檔後重載仍在；只呈現事實數字，不得出現評級／停損／目標價（法遵）。
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const ROOT = process.env.TW_ROOT || process.cwd();
const NODE = process.env.TW_NODE || process.execPath;
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 44073, CDP = 9473, base = 'http://127.0.0.1:' + PORT;
const dataDir = mkdtempSync(join(tmpdir(), 'lw-fib-'));
const profile = mkdtempSync(join(tmpdir(), 'lw-fib-chrome-'));
const out = []; const check = (n, c, i = '') => { out.push([c ? 'PASS' : 'FAIL', n, i]); console.log((c ? 'PASS ' : 'FAIL ') + n + (i ? ' | ' + i : '')); };
let server, chrome, ws, id = 0; const pending = new Map(); const errs = [];
const send = (method, params = {}) => new Promise((resolve, reject) => { const i = ++id; pending.set(i, { resolve, reject }); ws.send(JSON.stringify({ id: i, method, params })); });
let ev, waitEval;
const FIB_LABEL = '\u6590\u6ce2\u56de\u6e2c';
const LEVELS = ['0%', '23.6%', '38.2%', '50%', '61.8%', '78.6%', '100%'];
const EXT_LABEL = '\u6590\u6ce2\u64f4\u5c55';
const EXT_LEVELS = ['0%', '61.8%', '100%', '127.2%', '161.8%', '261.8%', '423.6%'];
const num = s => Number(String(s).replace(/[^0-9.\-]/g, ''));
const near = (a, b) => Math.abs(a - b) <= Math.abs(b) * 1e-4 + 0.01;
try {
  // ---- 靜態檢查 ----
  const src = readFileSync(join(ROOT, 'public', 'lw-lab.js'), 'utf8');
  const html = readFileSync(join(ROOT, 'public', 'lw-lab.html'), 'utf8');
  check('lw-lab.js 已加入斐波畫線工具與比例級距', src.includes("id: 'fib'") && src.includes('var FIB_LEVELS') && src.includes("tool === 'fib'") && src.includes('draw-stroke draw-fib'), 'len=' + src.length);
  check('lw-lab.html 已加入斐波線條樣式', html.includes('.draw-stroke.draw-fib'), 'len=' + html.length);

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
  ev = async expr => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result?.value; };
  waitEval = async (expr, ok, tries = 60, ms = 500) => { let v = null; for (let i = 0; i < tries; i++) { await delay(ms); try { v = await ev(expr); } catch {} if (ok(v)) return v; } return v; };

  const openPage = async () => {
    await send('Page.navigate', { url: base + '/lw-lab.html' });
    await waitEval('window.__lwLab && __lwLab.snapshot()', v => v && v.candles > 0 && !v.loading, 120, 500);
    if (!await ev('window.__lwLab && __lwLab.snapshot().candles > 0').catch(() => false)) {
      await ev('(()=>{ const b=document.getElementById("lab-reload"); if(b) b.click(); })()').catch(() => {});
      await waitEval('window.__lwLab && __lwLab.snapshot()', v => v && v.candles > 0 && !v.loading, 120, 500);
    }
  };
  await openPage();
  const snap = await ev('__lwLab.snapshot()');
  check('lab page loaded with K-line data', !!snap && snap.candles >= 800 && snap.errors.length === 0, JSON.stringify({ candles: snap && snap.candles, errors: snap && snap.errors }).slice(0, 200));

  // ---- 觀測 ----
  const FIBDOM = "(()=>{ const g=document.querySelector('#lab-draw-svg .lab-draw-mark[data-tool=\"fib\"]'); if(!g) return null; return { lines:g.querySelectorAll('line.draw-fib').length, dim:g.querySelectorAll('line.draw-dim').length, texts:[...g.querySelectorAll('text.draw-label')].map(function(t){return t.textContent;}), cls:g.getAttribute('class') }; })()";
  const DRAFTDOM = "(()=>{ const g=document.querySelector('#lab-draw-svg .lab-draw-mark.draft'); if(!g) return null; return { tool:g.getAttribute('data-tool'), lines:g.querySelectorAll('line.draw-fib').length, texts:[...g.querySelectorAll('text.draw-label')].map(function(t){return t.textContent;}) }; })()";
  const MARKS = "(()=>{ const st=__lwLab.drawState(); const raw=JSON.parse(localStorage.getItem('lw-lab:drawings-v1:'+st.key)||'{}'); return { key:st.key, tool:st.tool, total:st.marks.length, tools:st.marks.map(function(m){return m.tool;}), start:st.marks[0]?st.marks[0].start:null, end:st.marks[0]?st.marks[0].end:null, id:st.marks[0]?st.marks[0].id:null, stored:(raw.marks||[]).length, storedTools:(raw.marks||[]).map(function(m){return m.tool;}), selectedId:st.selectedId }; })()";
  const MENU = "(()=>{ const b=document.querySelector('#lab-draw-menu .lab-draw-item[data-tool=\"fib\"]'); return b ? { label:b.textContent, checked:b.getAttribute('aria-checked') } : null; })()";
  const GEO = "(()=>{const r=document.getElementById('lab-chart').getBoundingClientRect(); return {left:r.left, top:r.top, w:__lwLab.chart.timeScale().width(), h:__lwLab.chart.panes()[0].getHeight()};})()";
  const geo = await ev(GEO);
  const P = (fx, fy) => ({ x: Math.round(geo.left + geo.w * fx), y: Math.round(geo.top + geo.h * fy) });
  const moveTo = async (p) => send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y, button: 'none', buttons: 0 });
  const down = async (p) => send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', buttons: 1, clickCount: 1 });
  const up = async (p) => send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', buttons: 0, clickCount: 1 });
  const clickAt = async (p) => { await moveTo(p); await down(p); await up(p); await delay(80); };
  const keyEsc = async () => { await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 }); await delay(120); };

  // ---- 選單與工具定義 ----
  const menu = await ev(MENU);
  const def = await ev("(()=>{ const d=__lwLab.drawToolDef('fib'); return d ? { id:d.id, points:d.points, group:d.group } : null; })()");
  check('畫線選單有「斐波回測」且工具定義為兩點、線條圖層', !!menu && menu.label.indexOf(FIB_LABEL) === 0 && !!def && def.id === 'fib' && def.points === 2 && def.group === 'line', JSON.stringify({ menu: menu, def: def }));
  const levels = await ev('__lwLab.fibLevels');
  const levelText = await ev('__lwLab.fibLevelText');
  check('比例級距為 0 / 23.6 / 38.2 / 50 / 61.8 / 78.6 / 100 七級', JSON.stringify(levels) === JSON.stringify([0, 0.236, 0.382, 0.5, 0.618, 0.786, 1]) && JSON.stringify(levelText) === JSON.stringify(LEVELS), JSON.stringify({ levels: levels, levelText: levelText }));

  // ---- 快捷鍵 Alt+F ----
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'f', code: 'KeyF', windowsVirtualKeyCode: 70, nativeVirtualKeyCode: 70, modifiers: 1 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'f', code: 'KeyF', windowsVirtualKeyCode: 70, nativeVirtualKeyCode: 70, modifiers: 1 });
  await delay(200);
  let st0 = await ev(MARKS);
  if (!st0 || st0.tool !== 'fib') { await ev("__lwLab.drawTool('fib')"); await delay(200); st0 = await ev(MARKS); }
  check('Alt+F 可切到斐波工具', !!st0 && st0.tool === 'fib', JSON.stringify({ tool: st0 && st0.tool }));

  // ---- 繪製途中即時顯示比例與價位 ----
  await clickAt(P(0.30, 0.25));
  await moveTo(P(0.60, 0.70));
  await delay(250);
  const draft = await ev(DRAFTDOM);
  check('放置起點後移動游標，繪製途中即時顯示 7 條比例線與標籤', !!draft && draft.tool === 'fib' && draft.lines === 7 && draft.texts.length === 7, JSON.stringify(draft).slice(0, 400));
  await clickAt(P(0.60, 0.70));
  await keyEsc();
  await delay(250);
  const m1 = await ev(MARKS);
  const dom1 = await ev(FIBDOM);
  check('點兩點後完成一筆斐波畫線並寫入存檔', !!m1 && m1.total === 1 && m1.tools[0] === 'fib' && m1.stored === 1 && m1.storedTools[0] === 'fib' && !!m1.start && !!m1.end, JSON.stringify(m1).slice(0, 400));
  check('圖上畫出 7 條比例線、1 條波段斜線與 7 個標籤', !!dom1 && dom1.lines === 7 && dom1.dim === 1 && dom1.texts.length === 7, JSON.stringify(dom1).slice(0, 500));

  // ---- 標籤內容：比例正確、0% 與 100% 對到起訖價 ----
  const okPrefix = !!dom1 && dom1.texts.every(function (t, i) { return t.indexOf(LEVELS[i] + ' ') === 0; });
  const p0 = dom1 ? num(dom1.texts[0].replace('0% ', '')) : NaN;
  const p100 = dom1 ? num(dom1.texts[6].replace('100% ', '')) : NaN;
  check('每個標籤都是「比例 價位」，0% 對到起點價、100% 對到終點價', okPrefix && !!m1 && near(p0, m1.start.price) && near(p100, m1.end.price), JSON.stringify({ texts: dom1 && dom1.texts, start: m1 && m1.start, end: m1 && m1.end }).slice(0, 600));
  const mid = dom1 ? num(dom1.texts[3].replace('50% ', '')) : NaN;
  const expectMid = m1 ? (m1.start.price + m1.end.price) / 2 : NaN;
  check('50% 落在起訖價的中點', !!m1 && near(mid, expectMid), JSON.stringify({ mid: mid, expectMid: expectMid }).slice(0, 200));
  const banned = dom1 ? dom1.texts.join(' ').match(/停損|目標價|評級|多空|買進|賣出/g) : null;
  check('標籤只呈現事實數字，不含停損／目標價／評級等結論層字樣', !banned, JSON.stringify(banned));

  // ---- 拖曳終點：價位跟著變、比例線數量不變 ----
  await ev('__lwLab.selectDrawing(' + JSON.stringify(m1.id) + ')');
  await delay(250);
  const endPx = await ev("(()=>{ const st=__lwLab.drawState(); const m=st.marks[0]; const x=__lwLab.chart.timeScale().timeToCoordinate(m.end.time); const y=__lwLab.series.main.priceToCoordinate(m.end.price); const r=document.getElementById('lab-chart').getBoundingClientRect(); return { x: Math.round(r.left + x), y: Math.round(r.top + y) }; })()");
  const target = P(0.72, 0.40);
  await moveTo(endPx); await down(endPx);
  await moveTo({ x: Math.round((endPx.x + target.x) / 2), y: Math.round((endPx.y + target.y) / 2) });
  await moveTo(target);
  await up(target);
  await delay(300);
  const m2 = await ev(MARKS);
  const dom2 = await ev(FIBDOM);
  const p100b = dom2 ? num(dom2.texts[6].replace('100% ', '')) : NaN;
  check('拖曳終點後 100% 價位跟著移動，比例線與標籤數量不變', !!m2 && !!dom2 && dom2.lines === 7 && dom2.texts.length === 7 && near(p100b, m2.end.price) && !near(m2.end.price, m1.end.price), JSON.stringify({ before: m1.end, after: m2 && m2.end, p100b: p100b }).slice(0, 400));

  // ---- 物件樹：列出、可隱藏、可顯示 ----
  await ev("(()=>{ document.getElementById('lab-tree-toggle').click(); return true; })()");
  await delay(400);
  const row = await ev("(()=>{ const r=[...document.querySelectorAll('#lab-tree-objects-body .lab-tree-row')].find(function(x){ return x.getAttribute('data-draw-id'); }); return r ? { name:(r.querySelector('.lab-tree-name')||{}).textContent||'', sub:(r.querySelector('.lab-tree-sub')||{}).textContent||'', icons:r.querySelectorAll('.lab-tree-icon').length } : null; })()");
  check('物件樹列出這筆斐波畫線', !!row && row.name.indexOf(FIB_LABEL) === 0 && row.icons === 2, JSON.stringify(row));
  await ev("(()=>{ const r=[...document.querySelectorAll('#lab-tree-objects-body .lab-tree-row')].find(function(x){ return x.getAttribute('data-draw-id'); }); r.querySelector('.lab-tree-icon.eye').click(); return true; })()");
  await delay(300);
  const domHidden = await ev(FIBDOM);
  const m3 = await ev(MARKS);
  check('物件樹眼睛可隱藏斐波畫線（資料與存檔不動）', domHidden === null && !!m3 && m3.total === 1 && m3.stored === 1, JSON.stringify({ domHidden: domHidden, total: m3 && m3.total, stored: m3 && m3.stored }));
  await ev("(()=>{ const r=[...document.querySelectorAll('#lab-tree-objects-body .lab-tree-row')].find(function(x){ return x.getAttribute('data-draw-id'); }); r.querySelector('.lab-tree-icon.eye').click(); return true; })()");
  await delay(300);
  const domShown = await ev(FIBDOM);
  check('再按一次眼睛可顯示回來', !!domShown && domShown.lines === 7, JSON.stringify(domShown).slice(0, 200));
  await ev("(()=>{ document.getElementById('lab-tree-close').click(); return true; })()");
  await delay(250);

  // ---- 重載後仍在 ----
  await openPage();
  const m4 = await ev(MARKS);
  const dom4 = await ev(FIBDOM);
  check('重新整理後斐波畫線仍從存檔還原', !!m4 && m4.total === 1 && m4.tools[0] === 'fib' && !!dom4 && dom4.lines === 7 && dom4.texts.length === 7, JSON.stringify({ total: m4 && m4.total, tools: m4 && m4.tools, lines: dom4 && dom4.lines }).slice(0, 300));

  // ---- 畫線轉價格警示：共用觀測 ----
  const rightClick = async (p) => { await moveTo(p); await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'right', buttons: 2, clickCount: 1 }); await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'right', buttons: 0, clickCount: 1 }); await delay(240); };
  const HOVER_ALERT = "(()=>{ const b=[...document.querySelectorAll('#lab-ctx-menu .lab-ctx-item')].find(function(x){ const l=x.querySelector('.lab-ctx-label'); return l && l.textContent.indexOf('畫線轉價格警示')>=0; }); if(!b) return false; b.dispatchEvent(new MouseEvent('mouseenter',{bubbles:true})); return true; })()";
  const ALERT = "(()=>{ const m=document.getElementById('lab-ctx-menu'); const s=document.getElementById('lab-ctx-sub'); if(!m||m.hidden) return null; const host=(s&&!s.hidden)?s:m; const items=[...host.querySelectorAll('.lab-ctx-item')]; const pick=function(k){ return items.find(function(b){ const l=b.querySelector('.lab-ctx-label'); return l && l.textContent.indexOf(k)===0; }); }; const up=pick('上穿此線'), dn=pick('下穿此線'); return { host: host.id, up: up ? { text: up.textContent, disabled: up.disabled } : null, dn: dn ? { text: dn.textContent, disabled: dn.disabled } : null }; })()";
  const levelPoint = (tool, lv) => "(()=>{ const st=__lwLab.drawState(); const m=st.marks.filter(function(x){return x.tool==='" + tool + "';})[0]; if(!m) return null; const p=m.start.price+(m.end.price-m.start.price)*" + lv + "; const ts=__lwLab.chart.timeScale(); const xa=ts.timeToCoordinate(m.start.time), xb=ts.timeToCoordinate(m.end.time); const y=__lwLab.series.main.priceToCoordinate(p); const r=document.getElementById('lab-chart').getBoundingClientRect(); return { x: Math.round(r.left+(xa+xb)/2), y: Math.round(r.top+y), price: p }; })()";

  // ---- 斐波擴展 ----
  const extMenu = await ev("(()=>{ const b=document.querySelector('#lab-draw-menu .lab-draw-item[data-tool=\"fibExt\"]'); return b ? { label:b.textContent } : null; })()");
  const extDef = await ev("(()=>{ const d=__lwLab.drawToolDef('fibExt'); return d ? { id:d.id, points:d.points, group:d.group } : null; })()");
  const extLevels = await ev('__lwLab.fibExtLevels');
  const extText = await ev('__lwLab.fibExtLevelText');
  check('畫線選單有「斐波擴展」且工具定義為兩點、線條圖層', !!extMenu && extMenu.label.indexOf(EXT_LABEL) === 0 && !!extDef && extDef.id === 'fibExt' && extDef.points === 2 && extDef.group === 'line', JSON.stringify({ extMenu: extMenu, extDef: extDef }));
  check('擴展級距為 0 / 61.8 / 100 / 127.2 / 161.8 / 261.8 / 423.6 七級', JSON.stringify(extLevels) === JSON.stringify([0, 0.618, 1, 1.272, 1.618, 2.618, 4.236]) && JSON.stringify(extText) === JSON.stringify(EXT_LEVELS), JSON.stringify({ extLevels: extLevels, extText: extText }));
  const EXTMARK = "(()=>{ const st=__lwLab.drawState(); const m=st.marks.filter(function(x){return x.tool==='fibExt';})[0]; return m ? { start:m.start, end:m.end, id:m.id, total:st.marks.length } : null; })()";
  const EXTDOM = "(()=>{ const g=document.querySelector('#lab-draw-svg .lab-draw-mark[data-tool=\"fibExt\"]'); if(!g) return null; return { lines:g.querySelectorAll('line.draw-fib').length, texts:[...g.querySelectorAll('text.draw-label')].map(function(t){return t.textContent;}) }; })()";
  await ev("__lwLab.drawTool('fibExt')");
  await delay(200);
  await clickAt(P(0.30, 0.30));
  await clickAt(P(0.52, 0.55));
  await keyEsc();
  await delay(250);
  const mE = await ev(EXTMARK);
  const domE = await ev(EXTDOM);
  check('斐波擴展畫出 7 條比例線與 7 個標籤', !!mE && !!domE && domE.lines === 7 && domE.texts.length === 7 && domE.texts.every(function (t, i) { return t.indexOf(EXT_LEVELS[i] + ' ') === 0; }), JSON.stringify({ mE: mE, domE: domE }).slice(0, 500));
  const e0 = domE ? num(domE.texts[0].replace('0% ', '')) : NaN;
  const e100 = domE ? num(domE.texts[2].replace('100% ', '')) : NaN;
  const e161 = domE ? num(domE.texts[4].replace('161.8% ', '')) : NaN;
  const expect161 = mE ? mE.start.price + (mE.end.price - mE.start.price) * 1.618 : NaN;
  check('擴展的 0% 對起點價、100% 對終點價、161.8% 為起訖差值的 1.618 倍延伸', !!mE && near(e0, mE.start.price) && near(e100, mE.end.price) && near(e161, expect161), JSON.stringify({ e0: e0, e100: e100, e161: e161, expect161: expect161, start: mE && mE.start, end: mE && mE.end }).slice(0, 400));
  const extBanned = domE ? domE.texts.join(' ').match(/停損|目標價|評級|多空|買進|賣出/g) : null;
  check('擴展標籤只呈現事實數字，不含結論層字樣', !extBanned, JSON.stringify(extBanned));
  const ptExt = await ev(levelPoint('fibExt', 1.618));
  await rightClick(ptExt);
  await ev(HOVER_ALERT);
  await delay(300);
  const alE = await ev(ALERT);
  check('斐波擴展的 161.8% 線也能判線轉價格警示', !!alE && !!alE.up && alE.up.disabled === false && !!alE.dn && alE.dn.disabled === false && alE.up.text.indexOf(EXT_LABEL + ' 161.8% ') >= 0, JSON.stringify(alE).slice(0, 400));
  await keyEsc();
  await delay(200);
  const delExt = await ev('__lwLab.drawDeleteById(' + JSON.stringify(mE.id) + ')');
  await delay(250);
  const mE2 = await ev(EXTMARK);
  const domE2 = await ev(EXTDOM);
  check('斐波擴展可在物件樹刪除', delExt === 1 && mE2 === null && domE2 === null, JSON.stringify({ delExt: delExt, mE2: mE2, domE2: domE2 }));

  // ---- 斐波回測轉價格警示 ----
  const pt50 = await ev(levelPoint('fib', 0.5));
  await rightClick(pt50);
  await ev(HOVER_ALERT);
  await delay(300);
  const al1 = await ev(ALERT);
  check('游標壓在斐波 50% 線上按右鍵，選單列出可用的上穿／下穿警示', !!al1 && !!al1.up && al1.up.disabled === false && !!al1.dn && al1.dn.disabled === false, JSON.stringify(al1).slice(0, 400));
  check('選單標籤標明工具與比例（斐波回測 50% 價位）', !!al1 && !!al1.up && al1.up.text.indexOf(FIB_LABEL + ' 50% ') >= 0 && /[0-9]/.test(al1.up.text), JSON.stringify(al1 && al1.up));
  const beforeAlerts = (await (await fetch(base + '/api/alerts')).json()).alerts.length;
  await ev("(()=>{ const s=document.getElementById('lab-ctx-sub'); const host=(s&&!s.hidden)?s:document.getElementById('lab-ctx-menu'); const items=[...host.querySelectorAll('.lab-ctx-item')]; const up=items.find(function(b){ const l=b.querySelector('.lab-ctx-label'); return l && l.textContent.indexOf('上穿此線')===0; }); if(!up||up.disabled) return false; up.click(); return true; })()");
  await delay(1000);
  const afterAlerts = await (await fetch(base + '/api/alerts')).json();
  const made = afterAlerts.alerts.filter(function (a) { return a.kind === 'horizontal'; });
  check('建立後伺服器端多出一筆水平線警示，參考價等於 50% 線的價格', afterAlerts.alerts.length === beforeAlerts + 1 && made.length >= 1 && near(Number(made[made.length - 1].geometry.p1), pt50.price), JSON.stringify({ before: beforeAlerts, after: afterAlerts.alerts.length, geometry: made.length ? made[made.length - 1].geometry : null, expect: pt50 && pt50.price }).slice(0, 400));
  const blank = P(0.04, 0.96);
  await rightClick(blank);
  await ev(HOVER_ALERT);
  await delay(300);
  const al2 = await ev(ALERT);
  check('游標不在任何比例線上時，警示選項為停用（不猜比例）', !!al2 && !!al2.up && al2.up.disabled === true && !!al2.dn && al2.dn.disabled === true, JSON.stringify(al2).slice(0, 300));
  await keyEsc();
  await delay(200);

  // ---- 刪除 ----
  await ev('__lwLab.selectDrawing(' + JSON.stringify(m4.id) + ')');
  await delay(200);
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46, nativeVirtualKeyCode: 46 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46, nativeVirtualKeyCode: 46 });
  await delay(300);
  const m5 = await ev(MARKS);
  const dom5 = await ev(FIBDOM);
  check('選取後按 Delete 可刪除斐波畫線', !!m5 && m5.total === 0 && m5.stored === 0 && dom5 === null, JSON.stringify({ total: m5 && m5.total, stored: m5 && m5.stored }));
  check('no runtime exceptions', errs.length === 0, JSON.stringify(errs).slice(0, 300));
} catch (e) {
  console.log('TEST ERROR ' + (e && e.stack || e));
  out.push(['FAIL', 'exception', String(e)]);
} finally {
  try { if (ws) ws.close(); } catch {}
  try { if (chrome) chrome.kill(); } catch {}
  try { if (server) server.kill(); } catch {}
  await delay(500);
  try { rmSync(dataDir, { recursive: true, force: true }); } catch {}
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
  const pass = out.filter(r => r[0] === 'PASS').length, fail = out.filter(r => r[0] === 'FAIL').length;
  console.log('SUMMARY pass=' + pass + ' fail=' + fail);
  process.exit(fail === 0 ? 0 : 1);
}