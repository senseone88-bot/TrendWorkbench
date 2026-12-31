import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const ROOT = process.env.TW_ROOT || process.cwd();
const NODE = process.env.TW_NODE || process.execPath;
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 43899, CDP = 9349, base = 'http://127.0.0.1:' + PORT;
const dataDir = mkdtempSync(join(tmpdir(), 'lw-draw-'));
const profile = mkdtempSync(join(tmpdir(), 'lw-draw-chrome-'));
const out=[]; const check=(n,c,i='')=>{out.push([c?'PASS':'FAIL',n,i]);console.log((c?'PASS ':'FAIL ')+n+(i?' | '+i:''));};
let server, chrome, ws, id=0; const pending=new Map(); const errs=[];
const send = (method, params={}) => new Promise((resolve, reject) => { const i=++id; pending.set(i,{resolve,reject}); ws.send(JSON.stringify({ id:i, method, params })); });
let ev, waitEval;
try {
  server = spawn(NODE, ['server.mjs','--port',String(PORT)], { cwd: ROOT, env: { ...process.env, TREND_WORKBENCH_DATA: dataDir }, stdio: ['ignore','pipe','pipe'], windowsHide: true });
  let se=''; server.stderr.on('data', d => se += d.toString());
  let health; for (let i=0;i<50;i++){ try { const r=await fetch(base+'/health'); if(r.ok){ health=await r.json(); break; } } catch {} await delay(300); }
  check('isolated server up', !!health, se.slice(0,100));
  chrome = spawn(CHROME, ['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--remote-debugging-port='+CDP,'--user-data-dir='+profile,'--window-size=1500,950','about:blank'], { stdio:'ignore', windowsHide:true });
  for (let i=0;i<50;i++){ try { const r=await fetch('http://127.0.0.1:'+CDP+'/json/version'); if(r.ok){ break; } } catch {} await delay(300); }
  const page = (await (await fetch('http://127.0.0.1:'+CDP+'/json/list')).json()).find(t=>t.type==='page');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
  ws.addEventListener('message', evt => {
    const m = JSON.parse(typeof evt.data === 'string' ? evt.data : Buffer.from(evt.data).toString());
    if (m.id && pending.has(m.id)) { const p=pending.get(m.id); pending.delete(m.id); m.error?p.reject(new Error(m.error.message)):p.resolve(m.result); return; }
    if (m.method==='Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text || 'exception');
  });
  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.navigate', { url: base + '/lw-lab.html' });
  ev = async expr => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result?.value; };
  waitEval = async (expr, ok, tries=60, ms=500) => { let v=null; for (let i=0;i<tries;i++){ await delay(ms); try { v = await ev(expr); } catch {} if (ok(v)) return v; } return v; };

  await waitEval('window.__lwLab && __lwLab.snapshot()', v => v && v.candles > 0 && !v.loading, 120, 500);
  if (!await ev('window.__lwLab && __lwLab.snapshot().candles > 0').catch(() => false)) {
    // 上游暫時逾時時按一次重新載入再等，避免單次網路抖動就判定失敗
    await ev('(()=>{ const b=document.getElementById("lab-reload"); if(b) b.click(); })()').catch(()=>{});
    await waitEval('window.__lwLab && __lwLab.snapshot()', v => v && v.candles > 0 && !v.loading, 120, 500);
  }
  const snap = await ev('__lwLab.snapshot()');
  check('lab page loaded with K-line data', !!snap && snap.candles >= 800 && snap.errors.length === 0, JSON.stringify({candles: snap && snap.candles, errors: snap && snap.errors}).slice(0, 200));

  // ---- toolbar ----
  const bar0 = await ev(`(()=>{ const picker=document.getElementById("lab-draw-picker"); const menu=document.getElementById("lab-draw-menu"); picker.click(); const groups=[...menu.querySelectorAll(".lab-draw-group-title")].map(x=>x.textContent); const items=[...menu.querySelectorAll(".lab-draw-item")].map(b=>({tool:b.getAttribute("data-tool"), label:b.querySelector("span").textContent, kbd:b.querySelector("kbd")?.textContent||""})); return {pickerText:picker.innerText.replace(/\\s+/g," ").trim(), expanded:picker.getAttribute("aria-expanded"), menuHidden:menu.hidden, groups, items, exitHidden:document.getElementById("lab-draw-exit").hidden, undoDisabled:document.getElementById("lab-draw-undo").disabled, clearDisabled:document.getElementById("lab-draw-clear").disabled, pickerDisabled:picker.disabled, svg:!!document.getElementById("lab-draw-svg"), layerPointer:getComputedStyle(document.getElementById("lab-draw-layer")).pointerEvents}; })()`);
  console.log('BAR0', JSON.stringify(bar0).slice(0, 900));
  check('draw toolbar: grouped picker menu with 17 tools matching main interface', bar0 && bar0.groups.join(',')==='線條,通道,矩形與測量' && bar0.items.length===17 && bar0.items.map(i=>i.tool).join(',')==='trend,ray,info,extended,trendAngle,horizontal,hray,vertical,cross,fib,fibExt,parallel,regress,flat,disjoint,box,measure' && bar0.items.find(i=>i.tool==='trend').label==='趨勢線' && bar0.items.find(i=>i.tool==='trend').kbd==='Alt+T' && bar0.items.find(i=>i.tool==='cross').kbd==='Alt+C' && bar0.items.find(i=>i.tool==='horizontal').kbd==='Alt+H' && bar0.svg && bar0.layerPointer==='none' && bar0.pickerDisabled===false && bar0.expanded==='true' && bar0.exitHidden===true && bar0.undoDisabled===true && bar0.clearDisabled===true, JSON.stringify(bar0).slice(0, 300));

  // ---- pick a tool from menu ----
  await ev(`document.querySelector('#lab-draw-menu .lab-draw-item[data-tool="trend"]').click()`);
  const toolOn = await ev(`(()=>({label:document.getElementById("lab-draw-picker-label").textContent, expanded:document.getElementById("lab-draw-picker").getAttribute("aria-expanded"), menuHidden:document.getElementById("lab-draw-menu").hidden, exitHidden:document.getElementById("lab-draw-exit").hidden, hint:document.getElementById("lab-draw-hint").textContent, active:document.getElementById("lab-chart").classList.contains("lab-draw-active"), checked:document.querySelector('#lab-draw-menu .lab-draw-item[data-tool="trend"]').getAttribute("aria-checked")}))()`);
  check('choosing 趨勢線 activates drawing mode with hint and exit button', toolOn && toolOn.label==='趨勢線' && toolOn.expanded==='false' && toolOn.menuHidden===true && toolOn.exitHidden===false && toolOn.hint.includes('起點') && toolOn.active===true && toolOn.checked==='true', JSON.stringify(toolOn));

  const geo = await ev(`(()=>{const r=document.getElementById("lab-chart").getBoundingClientRect(); return {left:r.left, top:r.top, w:__lwLab.chart.timeScale().width(), h:__lwLab.chart.panes()[0].getHeight()};})()`);
  console.log('GEO', JSON.stringify(geo));
  const P = (fx, fy) => ({ x: Math.round(geo.left + geo.w * fx), y: Math.round(geo.top + geo.h * fy) });
  const p1 = P(0.40, 0.30), p2 = P(0.62, 0.50), p3 = P(0.52, 0.72);
  const moveTo = async (p) => send('Input.dispatchMouseEvent', { type:'mouseMoved', x:p.x, y:p.y, button:'none', buttons:0 });
  const down = async (p, button='left', buttons=1) => send('Input.dispatchMouseEvent', { type:'mousePressed', x:p.x, y:p.y, button, buttons, clickCount:1 });
  const up = async (p, button='left', buttons=0) => send('Input.dispatchMouseEvent', { type:'mouseReleased', x:p.x, y:p.y, button, buttons, clickCount:1 });
  const clickAt = async (p) => { await moveTo(p); await down(p); await up(p); await delay(70); };
  const keyEsc = async () => { await send('Input.dispatchKeyEvent', { type:'keyDown', key:'Escape', code:'Escape', windowsVirtualKeyCode:27, nativeVirtualKeyCode:27 }); await send('Input.dispatchKeyEvent', { type:'keyUp', key:'Escape', code:'Escape', windowsVirtualKeyCode:27, nativeVirtualKeyCode:27 }); await delay(120); };

  // ---- draw trend line with preview ----
  await clickAt(p1);
  await moveTo(p2); await delay(100);
  const draft = await ev(`({draft:__lwLab.drawState().draft.length, draftEl:!!document.querySelector("#lab-draw-svg .lab-draw-mark.draft"), draftLine:document.querySelectorAll("#lab-draw-svg .lab-draw-mark.draft line").length, hint:document.getElementById("lab-draw-hint").textContent})`);
  check('first click anchors a point and mouse move shows dashed preview line', draft && draft.draft===1 && draft.draftEl===true && draft.draftLine>=1 && draft.hint.includes('1/2'), JSON.stringify(draft));
  await clickAt(p2);
  const afterTrend = await ev(`(()=>{ const st=__lwLab.drawState(); const g=document.querySelector("#lab-draw-svg .lab-draw-mark:not(.draft)"); const key="lw-lab:drawings-v1:tw:2330.TW:1d"; return {marks:st.marks.length, tool:st.marks[0]&&st.marks[0].tool, lineCount:g?g.querySelectorAll("line.draw-stroke").length:0, draft:st.draft.length, dataTool:g?g.getAttribute("data-tool"):"", stored:Object.keys(localStorage).filter(k=>k.indexOf("lw-lab:drawings-v1:")===0).length, rawTool:((JSON.parse(localStorage.getItem(key)||"{}").marks||[])[0]||{}).tool||"", hint:document.getElementById("lab-draw-hint").textContent}; })()`);
  console.log('AFTER_TREND', JSON.stringify(afterTrend));
  check('trend line: two clicks create a saved mark with SVG line and localStorage entry', afterTrend && afterTrend.marks===1 && afterTrend.tool==='trend' && afterTrend.lineCount>=1 && afterTrend.draft===0 && afterTrend.dataTool==='trend' && afterTrend.stored===1 && afterTrend.rawTool==='trend', JSON.stringify(afterTrend));

  // ---- draw all remaining 16 tools ----
  const tools = [['ray',2],['info',2],['extended',2],['trendAngle',2],['horizontal',1],['hray',1],['vertical',1],['cross',1],['fib',2],['fibExt',2],['parallel',3],['regress',2],['flat',3],['disjoint',3],['box',2],['measure',2]];
  const pts = [p1, p2, p3];
  let allOk = true; const drawn = [];
  for (const [tid, n] of tools) {
    await ev(`document.querySelector('#lab-draw-menu .lab-draw-item[data-tool="${tid}"]').click()`);
    const before = await ev('__lwLab.drawState().marks.length');
    for (let k = 0; k < n; k++) await clickAt(pts[k]);
    const after = await ev(`(()=>{ const st=__lwLab.drawState(); const m=st.marks[st.marks.length-1]; const g=document.querySelector('#lab-draw-svg .lab-draw-mark[data-tool="${tid}"]'); return {len:st.marks.length, tool:m&&m.tool, hasEnd:!!(m&&m.end), hasThird:!!(m&&m.third), el:!!g, shapes:g?g.querySelectorAll("line,rect,text").length:0}; })()`);
    drawn.push({ tid, before, after: after.len, tool: after.tool, shapes: after.shapes });
    if (!(after.len === before + 1 && after.tool === tid && after.el && after.shapes >= 1 && (n < 2 || after.hasEnd) && (n < 3 || after.hasThird))) allOk = false;
  }
  console.log('DRAWN', JSON.stringify(drawn));
  const total = await ev('__lwLab.drawState().marks.length');
  check('all 17 tools create marks with SVG shapes (1/2/3-point tools)', allOk && total === 17, 'marks=' + total + ' bad=' + JSON.stringify(drawn.filter(d => !(d.after === d.before + 1 && d.shapes >= 1))));

  const features = await ev(`(()=>{ const svg=document.getElementById("lab-draw-svg"); const mm=(tool)=>{ const g=svg.querySelector('.lab-draw-mark[data-tool="'+tool+'"]'); return g?{lines:g.querySelectorAll("line").length, rects:g.querySelectorAll("rect").length, texts:[...g.querySelectorAll("text")].map(t=>t.textContent)}:null; }; return {horizontal:mm("horizontal"), hray:mm("hray"), vertical:mm("vertical"), cross:mm("cross"), info:mm("info"), angle:mm("trendAngle"), regress:mm("regress"), parallel:mm("parallel"), flat:mm("flat"), disjoint:mm("disjoint"), box:mm("box"), measure:mm("measure"), ray:mm("ray"), extended:mm("extended")}; })()`);
  console.log('FEATURES', JSON.stringify(features).slice(0, 1200));
  check('tool geometry: horizontal/cross labels, trend angle, regression channel, parallel/disjoint/flat, box/measure', features && features.horizontal && features.horizontal.texts.length===1 && features.cross.lines===2 && features.cross.texts.length===1 && features.angle.texts.some(t=>/°$/.test(t)) && features.regress.lines>=3 && features.regress.texts.includes('回歸') && features.parallel.lines>=2 && features.disjoint.lines>=2 && features.flat.lines>=1 && features.box.rects>=1 && features.measure.rects>=1 && features.measure.texts.some(t=>/%/.test(t)) && features.info.texts.some(t=>/%/.test(t)) && features.ray.lines>=1 && features.extended.lines>=1 && features.vertical.lines===1 && features.hray.lines===1 && features.horizontal.lines===1, JSON.stringify(features).slice(0, 300));

  // ---- Esc exits drafting tool ----
  await keyEsc();
  const escExit = await ev(`({tool:__lwLab.drawState().tool, label:document.getElementById("lab-draw-picker-label").textContent, exitHidden:document.getElementById("lab-draw-exit").hidden, hint:document.getElementById("lab-draw-hint").textContent})`);
  check('Esc exits drawing tool and restores selection mode', escExit && escExit.tool === null && escExit.label === '畫線' && escExit.exitHidden === true && escExit.hint === '', JSON.stringify(escExit));

  // ---- clear all (two-step) ----
  await ev(`document.getElementById("lab-draw-clear").click()`);
  const clearArmed = await ev(`({text:document.getElementById("lab-draw-clear").textContent, marks:__lwLab.drawState().marks.length})`);
  await ev(`document.getElementById("lab-draw-clear").click()`);
  const cleared = await ev(`({text:document.getElementById("lab-draw-clear").textContent, marks:__lwLab.drawState().marks.length, marksEl:document.querySelectorAll("#lab-draw-svg .lab-draw-mark").length, storage:localStorage.getItem("lw-lab:drawings-v1:tw:2330.TW:1d")})`);
  check('清除全部 needs confirmation then removes all marks + SVG groups', clearArmed && clearArmed.text === '確認清除' && clearArmed.marks === 17 && cleared && cleared.text === '清除全部' && cleared.marks === 0 && cleared.marksEl === 0 && cleared.storage === '{"marks":[]}', JSON.stringify(cleared).slice(0, 200));

  // ---- future dates extension + drawing into future ----
  const futureInfo = await ev(`(()=>{ const st=__lwLab.state; const s=__lwLab.snapshot(); return { candles:st.candles.length, futures:(st.futureTimes||[]).length, snapFuture:s.futureBars, lastCandle:st.candles[st.candles.length-1].time, firstFuture:st.futureTimes[0], lastFuture:st.futureTimes[st.futureTimes.length-1] }; })()`);
  console.log('FUTURE', JSON.stringify(futureInfo));
  check('time scale has future whitespace dates after last candle', futureInfo && futureInfo.futures >= 24 && futureInfo.snapFuture === futureInfo.futures && futureInfo.firstFuture > futureInfo.lastCandle && futureInfo.lastFuture > futureInfo.firstFuture, JSON.stringify(futureInfo));
  await ev(`document.querySelector('#lab-draw-menu .lab-draw-item[data-tool="vertical"]').click()`);
  await clickAt(P(0.90, 0.40));
  const futureMark = await ev(`(()=>{ const st=__lwLab.drawState(); const m=st.marks[st.marks.length-1]; const stt=__lwLab.state; return { marks:st.marks.length, tool:m&&m.tool, time:m&&m.start&&m.start.time, isFuture: !!(m&&m.start&&stt.futureTimes.indexOf(m.start.time)>=0), futureAfterLast: !!(m&&m.start&&m.start.time>stt.candles[stt.candles.length-1].time), svg:!!document.querySelector('#lab-draw-svg .lab-draw-mark[data-tool="vertical"]') }; })()`);
  console.log('FUTUREMARK', JSON.stringify(futureMark));
  check('drawing can anchor in the future date area (future whitespace time)', futureMark && futureMark.marks === 1 && futureMark.tool === 'vertical' && futureMark.isFuture === true && futureMark.futureAfterLast === true && futureMark.svg === true, JSON.stringify(futureMark));
  await keyEsc();
  await ev(`document.getElementById("lab-draw-clear").click(); document.getElementById("lab-draw-clear").click();`);
  await delay(150);

  // ---- single trend line: select / drag handle / delete / undo ----
  await ev(`document.querySelector('#lab-draw-menu .lab-draw-item[data-tool="trend"]').click()`);
  await clickAt(p1); await clickAt(p2);
  await keyEsc();
  const selGeo = await ev(`(()=>{ const id=__lwLab.drawState().marks[0].id; const g=document.querySelector('#lab-draw-svg .lab-draw-mark[data-id="'+id+'"] line.draw-stroke'); const r=document.getElementById("lab-chart").getBoundingClientRect(); const x1=parseFloat(g.getAttribute("x1")), y1=parseFloat(g.getAttribute("y1")), x2=parseFloat(g.getAttribute("x2")), y2=parseFloat(g.getAttribute("y2")); return {id, x:r.left+(x1+x2)/2, y:r.top+(y1+y2)/2}; })()`);
  await clickAt({ x: Math.round(selGeo.x), y: Math.round(selGeo.y) });
  const selected = await ev(`(()=>{ const st=__lwLab.drawState(); const g=document.querySelector("#lab-draw-svg .lab-draw-mark.sel"); return {selectedId:st.selectedId, selEl:!!g, handles:g?g.querySelectorAll("circle.draw-handle").length:0, hitHandles:st.handles, delDisabled:document.getElementById("lab-draw-delete").disabled, matches:st.selectedId==='${selGeo.id}'}; })()`);
  check('clicking a drawn line selects it, shows 2 handles and enables delete', selected && selected.selectedId===selGeo.id && selected.matches===true && selected.selEl===true && selected.handles===2 && selected.hitHandles>=2 && selected.delDisabled===false, JSON.stringify(selected));

  const hGeo = await ev(`(()=>{ const c=document.querySelector('#lab-draw-svg .lab-draw-mark.sel circle.draw-handle'); const r=document.getElementById("lab-chart").getBoundingClientRect(); return {x:parseFloat(c.getAttribute("cx"))+r.left, y:parseFloat(c.getAttribute("cy"))+r.top}; })()`);
  const beforeDrag = await ev('JSON.stringify(__lwLab.drawState().marks[0])');
  await moveTo({x: Math.round(hGeo.x), y: Math.round(hGeo.y)});
  await down({x: Math.round(hGeo.x), y: Math.round(hGeo.y)});
  await delay(60);
  await send('Input.dispatchMouseEvent', { type:'mouseMoved', x: Math.round(hGeo.x + 45), y: Math.round(hGeo.y + 25), button:'left', buttons:1 });
  await delay(90);
  await up({x: Math.round(hGeo.x + 45), y: Math.round(hGeo.y + 25)});
  await delay(140);
  const afterDrag = await ev('JSON.stringify(__lwLab.drawState().marks[0])');
  check('dragging a handle moves the anchor and persists', beforeDrag !== afterDrag && (await ev('__lwLab.drawState().selectedId')) === selGeo.id, beforeDrag.slice(0, 110) + ' -> ' + afterDrag.slice(0, 110));

  await send('Input.dispatchKeyEvent', { type:'keyDown', key:'Delete', code:'Delete', windowsVirtualKeyCode:46, nativeVirtualKeyCode:46 });
  await send('Input.dispatchKeyEvent', { type:'keyUp', key:'Delete', code:'Delete', windowsVirtualKeyCode:46, nativeVirtualKeyCode:46 });
  await delay(140);
  const afterDel = await ev(`({marks:__lwLab.drawState().marks.length, selectedId:__lwLab.drawState().selectedId, marksEl:document.querySelectorAll("#lab-draw-svg .lab-draw-mark").length})`);
  check('Delete key removes the selected mark', afterDel && afterDel.marks === 0 && afterDel.selectedId === null && afterDel.marksEl === 0, JSON.stringify(afterDel));

  // ---- undo button ----
  await ev(`document.querySelector('#lab-draw-menu .lab-draw-item[data-tool="horizontal"]').click()`);
  await clickAt(p2); await keyEsc();
  const beforeUndo = await ev('__lwLab.drawState().marks.length');
  await ev(`document.getElementById("lab-draw-undo").click()`);
  const afterUndo = await ev(`({marks:__lwLab.drawState().marks.length, marksEl:document.querySelectorAll("#lab-draw-svg .lab-draw-mark").length, undoDisabled:document.getElementById("lab-draw-undo").disabled})`);
  check('撤銷 removes the last mark and re-renders', beforeUndo === 1 && afterUndo && afterUndo.marks === 0 && afterUndo.marksEl === 0 && afterUndo.undoDisabled === true, JSON.stringify(afterUndo));

  // ---- right-click cancels draft (tool stays) ----
  await ev(`document.querySelector('#lab-draw-menu .lab-draw-item[data-tool="trend"]').click()`);
  await clickAt(p1);
  await down(p2, 'right', 2); await up(p2, 'right', 0);
  await delay(150);
  const ctxDraft = await ev(`({draft:__lwLab.drawState().draft.length, tool:__lwLab.drawState().tool, menuHidden:document.getElementById("lab-ctx-menu") ? document.getElementById("lab-ctx-menu").hidden : true})`);
  check('right-click cancels current draft anchors and keeps tool active', ctxDraft && ctxDraft.draft === 0 && ctxDraft.tool === 'trend', JSON.stringify(ctxDraft));
  await ev(`document.getElementById("lab-draw-exit").click()`);

  // ---- keyboard shortcut Alt+H (horizontal) ----
  await send('Input.dispatchKeyEvent', { type:'keyDown', key:'h', code:'KeyH', modifiers:1, windowsVirtualKeyCode:72, nativeVirtualKeyCode:72 });
  await send('Input.dispatchKeyEvent', { type:'keyUp', key:'h', code:'KeyH', modifiers:1, windowsVirtualKeyCode:72, nativeVirtualKeyCode:72 });
  await delay(150);
  const shortcut = await ev(`({tool:__lwLab.drawState().tool, label:document.getElementById("lab-draw-picker-label").textContent, exitHidden:document.getElementById("lab-draw-exit").hidden})`);
  check('Alt+H selects 水平線 shortcut (same as main interface)', shortcut && shortcut.tool === 'horizontal' && shortcut.label === '水平線' && shortcut.exitHidden === false, JSON.stringify(shortcut));
  await clickAt(p2);
  const onePt = await ev(`(()=>{ const st=__lwLab.drawState(); return {marks:st.marks.length, tool:st.marks[0]&&st.marks[0].tool, label:document.querySelector("#lab-draw-svg .lab-draw-mark text.draw-label")?.textContent||""}; })()`);
  check('horizontal line: single click creates mark with price label', onePt && onePt.marks === 1 && onePt.tool === 'horizontal' && onePt.label.length > 0, JSON.stringify(onePt));

  // ---- persistence across reload ----
  await send('Page.navigate', { url: base + '/lw-lab.html' });
  await waitEval('window.__lwLab && __lwLab.snapshot()', v => v && v.candles > 0 && !v.loading, 80, 500);
  await delay(500);
  const persisted = await ev(`(()=>{ const st=__lwLab.drawState(); return {key:st.key, marks:st.marks.length, tool:st.marks[0]&&st.marks[0].tool, svgMarks:document.querySelectorAll("#lab-draw-svg .lab-draw-mark").length, storage:!!localStorage.getItem("lw-lab:drawings-v1:tw:2330.TW:1d")}; })()`);
  console.log('PERSISTED', JSON.stringify(persisted));
  check('drawings persist across page reload for the same chart key', persisted && persisted.key === 'tw:2330.TW:1d' && persisted.marks === 1 && persisted.tool === 'horizontal' && persisted.svgMarks === 1 && persisted.storage === true, JSON.stringify(persisted));

  // ---- right-click context menu: AI 智能體 / 快速分析 / 自訂提問 / 新增畫線 / 新增指標 ----
  const rc = P(0.45, 0.40);
  const rightClick = async (p) => { await moveTo(p); await down(p, 'right', 2); await up(p, 'right', 0); await delay(160); };
  const menuItemCenter = async (rootId, label) => ev(`(()=>{ const root=document.getElementById(${JSON.stringify(rootId)}); if(!root) return null; const b=[...root.querySelectorAll(".lab-ctx-item")].find(x=>x.querySelector(".lab-ctx-label")?.textContent===${JSON.stringify(label)}); if(!b) return null; const r=b.getBoundingClientRect(); return {x:Math.round(r.left+r.width/2), y:Math.round(r.top+r.height/2)}; })()`);

  await rightClick(rc);
  const ctx0 = await ev(`(()=>{ const m=document.getElementById("lab-ctx-menu"); if(!m) return null; const sub=document.getElementById("lab-ctx-sub"); return { hidden:m.hidden, title:m.querySelector(".lab-ctx-title")?.textContent||"", items:[...m.querySelectorAll(".lab-ctx-item")].map(b=>({id:b.id||"", label:b.querySelector(".lab-ctx-label")?.textContent||"", arrow:!!b.querySelector(".lab-ctx-arrow"), haspopup:b.getAttribute("aria-haspopup")||"", icon:b.querySelector(".lab-ctx-ico")?.textContent||"", disabled:b.disabled})), seps:m.querySelectorAll(".lab-ctx-sep").length, subHidden:sub?sub.hidden:null, z:getComputedStyle(m).zIndex }; })()`);
  console.log('CTX0', JSON.stringify(ctx0).slice(0, 800));
  // 3.11.49 起多了「依圖層刪除畫線」（子選單），位置在「畫線轉價格警示」與「清除指標」之間；
  // 既有的四個清除項與兩條分隔線維持不變。
  check('right-click on chart opens context menu with AI 智能體 group + clear items', ctx0 && ctx0.hidden === false && ctx0.title === 'AI 智能體' && ctx0.items.map(i=>i.label).join(',') === '問 AI 智能體...,AI 快速分析,自訂提問,新增畫線,新增指標...,K 線回放,畫線轉價格警示,依圖層刪除畫線,清除指標,清除繪圖,清除智能體畫線,全部清除' && ctx0.items[1].arrow && ctx0.items[1].haspopup === 'menu' && ctx0.items[2].arrow && ctx0.items[3].arrow && ctx0.items[4].arrow === false && ctx0.items[5].arrow && ctx0.items[6].arrow && ctx0.items[7].arrow && ctx0.items[7].haspopup === 'menu' && ctx0.seps === 2 && ctx0.subHidden === true && ctx0.items[0].icon.length > 0, JSON.stringify(ctx0).slice(0, 300));

  let c = await menuItemCenter('lab-ctx-menu', 'AI 快速分析');
  await moveTo(c); await delay(200);
  const sub1 = await ev(`(()=>{ const s=document.getElementById("lab-ctx-sub"); return {hidden:s.hidden, labels:[...s.querySelectorAll(".lab-ctx-item .lab-ctx-label")].map(x=>x.textContent), left:parseFloat(s.style.left), top:parseFloat(s.style.top), w:s.offsetWidth}; })()`);
  check('AI 快速分析 submenu lists quick analysis + structure + quick questions', sub1 && sub1.hidden === false && sub1.labels.join(',') === '快速分析,結構分析（畫線）,均線結構,高低點區,指標數值,波動與風險,量能', JSON.stringify(sub1));
  c = await menuItemCenter('lab-ctx-sub', '快速分析');
  await clickAt(c);
  await delay(350);
  const qa = await ev(`(()=>{ const st=window.__lwLab.state.agent; const msgs=st.messages||[]; const last=msgs[msgs.length-1]; return { menuHidden:document.getElementById("lab-ctx-menu").hidden, subHidden:document.getElementById("lab-ctx-sub").hidden, panelHidden:document.getElementById("lab-agent-panel").hidden, count:msgs.length, lastReport:!!(last&&last.report), lastTitle:last&&last.report?last.report.title:"", chatHidden:document.getElementById("lab-agent-chat").hidden }; })()`);
  check('clicking 快速分析 opens agent drawer and renders quick analysis report', qa && qa.menuHidden === true && qa.subHidden === true && qa.panelHidden === false && qa.chatHidden === false && qa.lastReport === true && qa.lastTitle === '快速分析報告', JSON.stringify(qa).slice(0, 260));

  await rightClick(rc);
  c = await menuItemCenter('lab-ctx-menu', '自訂提問');
  await moveTo(c); await delay(200);
  const sub2 = await ev(`(()=>{ const s=document.getElementById("lab-ctx-sub"); return {hidden:s.hidden, labels:[...s.querySelectorAll(".lab-ctx-item .lab-ctx-label")].map(x=>x.textContent)}; })()`);
  check('自訂提問 submenu offers free input + 4 custom question templates', sub2 && sub2.hidden === false && sub2.labels[0] === '輸入自訂問題…' && sub2.labels.length === 5 && sub2.labels.indexOf('波動與風險因子') >= 0, JSON.stringify(sub2));
  c = await menuItemCenter('lab-ctx-sub', '波動與風險因子');
  await clickAt(c);
  await delay(450);
  const cq = await ev(`(()=>{ const st=window.__lwLab.state.agent; const msgs=st.messages||[]; const users=msgs.filter(m=>m.role==="user").map(m=>m.text); const last=msgs[msgs.length-1]; return { panelHidden:document.getElementById("lab-agent-panel").hidden, menuHidden:document.getElementById("lab-ctx-menu").hidden, asked: users.some(t=>t.indexOf("目前的波動幅度與風險因子有哪些？")>=0), lastRole:last&&last.role, lastText:(last&&last.text||"").slice(0,40), busy:st.busy }; })()`);
  check('clicking a custom question sends it to the agent (local answer when no key)', cq && cq.panelHidden === false && cq.menuHidden === true && cq.asked === true && cq.lastRole === 'assistant' && cq.lastText.length > 0 && cq.busy === false, JSON.stringify(cq));

  await rightClick(rc);
  c = await menuItemCenter('lab-ctx-menu', '新增畫線');
  await moveTo(c); await delay(200);
  const sub3 = await ev(`(()=>{ const s=document.getElementById("lab-ctx-sub"); return {hidden:s.hidden, groups:[...s.querySelectorAll(".lab-ctx-subtitle")].map(x=>x.textContent), count:s.querySelectorAll(".lab-ctx-item").length, hasTrend:[...s.querySelectorAll(".lab-ctx-item .lab-ctx-label")].some(x=>x.textContent.indexOf("趨勢線（Alt+T）")>=0)}; })()`);
  check('新增畫線 submenu groups all 17 drawing tools (with shortcuts)', sub3 && sub3.hidden === false && sub3.groups.join(',') === '線條,通道,矩形與測量' && sub3.count === 17 && sub3.hasTrend === true, JSON.stringify(sub3));
  c = await menuItemCenter('lab-ctx-sub', '趨勢線（Alt+T）');
  await clickAt(c);
  await delay(220);
  const dt = await ev(`({menuHidden:document.getElementById("lab-ctx-menu").hidden, subHidden:document.getElementById("lab-ctx-sub").hidden, tool:__lwLab.drawState().tool, label:document.getElementById("lab-draw-picker-label").textContent, exitHidden:document.getElementById("lab-draw-exit").hidden})`);
  check('choosing a drawing tool from the context menu activates drawing mode', dt && dt.menuHidden === true && dt.subHidden === true && dt.tool === 'trend' && dt.label === '趨勢線' && dt.exitHidden === false, JSON.stringify(dt));
  await keyEsc();

  await rightClick(rc);
  c = await menuItemCenter('lab-ctx-menu', '新增指標...');
  await clickAt(c);
  await delay(220);
  const indOpen = await ev(`({menuHidden:document.getElementById("lab-ctx-menu").hidden, panelHidden:document.getElementById("lab-ind-panel").hidden, expanded:document.getElementById("lab-ind-toggle").getAttribute("aria-expanded")})`);
  check('新增指標... opens the indicator panel', indOpen && indOpen.menuHidden === true && indOpen.panelHidden === false && indOpen.expanded === 'true', JSON.stringify(indOpen));
  await ev(`document.getElementById("lab-ind-toggle").click()`);
  await delay(120);

  await ev(`if (!document.getElementById("lab-agent-panel").hidden) document.getElementById("lab-agent-close").click()`);
  await delay(200);
  await rightClick(rc);
  c = await menuItemCenter('lab-ctx-menu', '問 AI 智能體...');
  await clickAt(c);
  await delay(300);
  const ask = await ev(`({menuHidden:document.getElementById("lab-ctx-menu").hidden, panelHidden:document.getElementById("lab-agent-panel").hidden, chatHidden:document.getElementById("lab-agent-chat").hidden, active:document.activeElement && document.activeElement.id || ""})`);
  check('問 AI 智能體... opens agent drawer and focuses the question input', ask && ask.menuHidden === true && ask.panelHidden === false && ask.chatHidden === false && ask.active === 'lab-agent-input', JSON.stringify(ask));

  await rightClick(rc);
  const beforeEsc = await ev(`({ctxHidden:document.getElementById("lab-ctx-menu").hidden, panelHidden:document.getElementById("lab-agent-panel").hidden})`);
  await keyEsc();
  const afterEsc = await ev(`({ctxHidden:document.getElementById("lab-ctx-menu").hidden, panelHidden:document.getElementById("lab-agent-panel").hidden})`);
  check('Esc closes the context menu first without closing the agent drawer', beforeEsc && beforeEsc.ctxHidden === false && afterEsc && afterEsc.ctxHidden === true && afterEsc.panelHidden === false, JSON.stringify({beforeEsc, afterEsc}));

  // ---- context menu clear items: 清除繪圖 / 清除指標 / 全部清除 ----
  const hasBefore = await ev(`(()=>{ const st=__lwLab.state; return { onOv:__lwLab.OVERLAYS.filter(d=>st.show[d.id]).length, onSub:__lwLab.SUBS.filter(d=>st.show[d.id]).length, marks:__lwLab.drawState().marks.length, panes:__lwLab.snapshot().panes.length }; })()`);
  console.log('HASBEFORE', JSON.stringify(hasBefore));
  await rightClick(rc);
  const ctxClear = await ev(`(()=>{ const m=document.getElementById("lab-ctx-menu"); const ids=["lab-ctx-clear-ind","lab-ctx-clear-draw","lab-ctx-clear-agent-draw","lab-ctx-clear-all"].map(id=>{ const b=document.getElementById(id); return b?{id, label:b.querySelector(".lab-ctx-label")?.textContent||"", disabled:b.disabled}:null; }); return { labels:[...m.querySelectorAll(".lab-ctx-item .lab-ctx-label")].map(x=>x.textContent), seps:m.querySelectorAll(".lab-ctx-sep").length, ids }; })()`);
  console.log('CTXCLEAR', JSON.stringify(ctxClear).slice(0, 600));
  // 清除智能體畫線只在真的有智能體線時才可按（此情境沒有智能體線 → 應為 disabled）
  check('context menu adds 清除指標 / 清除繪圖 / 清除智能體畫線 / 全部清除 items', ctxClear && ctxClear.labels.slice(-4).join(',') === '清除指標,清除繪圖,清除智能體畫線,全部清除' && ctxClear.seps === 2 && ctxClear.ids.length === 4 && ctxClear.ids[0].disabled === false && ctxClear.ids[1].disabled === false && ctxClear.ids[3].disabled === false && ctxClear.ids[2].disabled === true, JSON.stringify(ctxClear).slice(0, 400));
  await ev(`document.getElementById("lab-ctx-clear-draw").click()`);
  await delay(200);
  const afterClearDraw = await ev(`(()=>{ const st=__lwLab.state; return { marks:__lwLab.drawState().marks.length, marksEl:document.querySelectorAll("#lab-draw-svg .lab-draw-mark").length, storage:localStorage.getItem("lw-lab:drawings-v1:tw:2330.TW:1d"), onOv:__lwLab.OVERLAYS.filter(d=>st.show[d.id]).length, onSub:__lwLab.SUBS.filter(d=>st.show[d.id]).length }; })()`);
  check('清除繪圖 removes drawings only (indicators untouched)', hasBefore && hasBefore.marks === 1 && afterClearDraw && afterClearDraw.marks === 0 && afterClearDraw.marksEl === 0 && afterClearDraw.storage === '{"marks":[]}' && afterClearDraw.onOv === hasBefore.onOv && afterClearDraw.onSub === hasBefore.onSub, JSON.stringify({hasBefore, afterClearDraw}));
  await rightClick(rc);
  await ev(`document.getElementById("lab-ctx-clear-ind").click()`);
  await delay(300);
  const afterClearInd = await ev(`(()=>{ const st=__lwLab.state; const snap=__lwLab.snapshot(); return { onOv:__lwLab.OVERLAYS.filter(d=>st.show[d.id]).length, onSub:__lwLab.SUBS.filter(d=>st.show[d.id]).length, showLive:!!st.show.live, panes:snap.panes.length, subIds:snap.subIds, markers:__lwLab.markers().length, indCount:document.getElementById("lab-ind-count")?.textContent||"", marks:__lwLab.drawState().marks.length, checked:[...document.querySelectorAll("#lab-ind-panel input[data-ind]")].filter(c=>c.checked).length }; })()`);
  console.log('AFTERCLEARIND', JSON.stringify(afterClearInd));
  check('清除指標 turns off all overlays and sub panes but keeps candles/live', hasBefore && (hasBefore.onOv + hasBefore.onSub) > 0 && afterClearInd && afterClearInd.onOv === 0 && afterClearInd.onSub === 0 && afterClearInd.panes === 1 && afterClearInd.subIds.length === 0 && afterClearInd.markers === 0 && afterClearInd.indCount === '(0)' && afterClearInd.showLive === true && afterClearInd.checked === 0 && afterClearInd.marks === 0, JSON.stringify(afterClearInd));
  await rightClick(rc);
  const ctxDisabled = await ev(`({ menuHidden:document.getElementById("lab-ctx-menu").hidden, ind:document.getElementById("lab-ctx-clear-ind").disabled, draw:document.getElementById("lab-ctx-clear-draw").disabled, all:document.getElementById("lab-ctx-clear-all").disabled })`);
  check('clear items disable when nothing left to clear', ctxDisabled && ctxDisabled.menuHidden === false && ctxDisabled.ind === true && ctxDisabled.draw === true && ctxDisabled.all === true, JSON.stringify(ctxDisabled));
  await keyEsc();
  await ev(`__lwLab.setIndicator("ema", true); __lwLab.setIndicator("volume", true);`);
  await delay(350);
  await ev(`__lwLab.drawTool("horizontal")`);
  await clickAt(p2);
  await ev(`__lwLab.drawTool(null)`);
  const beforeAll = await ev(`({ marks:__lwLab.drawState().marks.length, onOv:__lwLab.OVERLAYS.filter(d=>__lwLab.state.show[d.id]).length, onSub:__lwLab.SUBS.filter(d=>__lwLab.state.show[d.id]).length })`);
  await rightClick(rc);
  const ctxAllEnabled = await ev(`document.getElementById("lab-ctx-clear-all").disabled === false && document.getElementById("lab-ctx-clear-ind").disabled === false && document.getElementById("lab-ctx-clear-draw").disabled === false`);
  await ev(`document.getElementById("lab-ctx-clear-all").click()`);
  await delay(300);
  const afterAll = await ev(`(()=>{ const st=__lwLab.state; const snap=__lwLab.snapshot(); return { marks:__lwLab.drawState().marks.length, marksEl:document.querySelectorAll("#lab-draw-svg .lab-draw-mark").length, onOv:__lwLab.OVERLAYS.filter(d=>st.show[d.id]).length, onSub:__lwLab.SUBS.filter(d=>st.show[d.id]).length, panes:snap.panes.length, errors:snap.errors.length }; })()`);
  check('全部清除 removes both indicators and drawings', ctxAllEnabled === true && beforeAll && beforeAll.marks === 1 && (beforeAll.onOv + beforeAll.onSub) >= 2 && afterAll && afterAll.marks === 0 && afterAll.marksEl === 0 && afterAll.onOv === 0 && afterAll.onSub === 0 && afterAll.panes === 1 && afterAll.errors === 0, JSON.stringify({beforeAll, afterAll}));

  await ev(`document.getElementById("lab-draw-clear").click(); document.getElementById("lab-draw-clear").click();`);
  await delay(120);
  check('no runtime exceptions on lab page with drawing tools', errs.length === 0, errs.slice(0,3).join(' ;; ').slice(0, 300));
} catch (e) { console.log('TEST ERROR', e && e.stack || e); out.push(['FAIL','exception',String(e)]); }
finally {
  if (ws) try { ws.close(); } catch {}
  if (chrome?.pid) try { spawnSync('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio:'ignore' }); } catch {}
  if (server?.pid) try { spawnSync('taskkill', ['/PID', String(server.pid), '/T', '/F'], { stdio:'ignore' }); } catch {}
  try { rmSync(dataDir, { recursive:true, force:true }); } catch {}
  try { rmSync(profile, { recursive:true, force:true }); } catch {}
}
const fails = out.filter(x => x[0] === 'FAIL');
console.log('SUMMARY pass=' + (out.length - fails.length) + ' fail=' + fails.length);
process.exit(fails.length ? 1 : 0);
