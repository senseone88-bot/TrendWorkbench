import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const ROOT = process.env.TW_ROOT || process.cwd();
const NODE = process.env.TW_NODE || process.execPath;
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 43911, CDP = 9359, base = 'http://127.0.0.1:' + PORT;
const dataDir = mkdtempSync(join(tmpdir(), 'lw-replay-'));
const profile = mkdtempSync(join(tmpdir(), 'lw-replay-chrome-'));
const out=[]; const check=(n,c,i='')=>{out.push([c?'PASS':'FAIL',n,i]);console.log((c?'PASS ':'FAIL ')+n+(i?' | '+i:''));};
let server, chrome, ws, id=0; const pending=new Map(); const errs=[];
const send = (method, params={}) => new Promise((resolve, reject) => { const i=++id; pending.set(i,{resolve,reject}); ws.send(JSON.stringify({ id:i, method, params })); });
let ev, waitEval;
const getAlerts = async () => { const r = await fetch(base+'/api/alerts'); const j = await r.json(); return (j && j.alerts) || []; };
try {
  server = spawn(NODE, ['server.mjs','--port',String(PORT)], { cwd: ROOT, env: { ...process.env, TREND_WORKBENCH_DATA: dataDir }, stdio: ['ignore','pipe','pipe'], windowsHide: true });
  let se=''; server.stderr.on('data', d => se += d.toString());
  let health; for (let i=0;i<50;i++){ try { const r=await fetch(base+'/health'); if(r.ok){ health=await r.json(); break; } } catch {} await delay(300); }
  check('isolated server up', !!health, se.slice(0,100));
  chrome = spawn(CHROME, ['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--remote-debugging-port='+CDP,'--user-data-dir='+profile,'--window-size=1400,900','about:blank'], { stdio:'ignore', windowsHide:true });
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
  waitEval = async (expr, ok, tries=80, ms=300) => { let v=null; for (let i=0;i<tries;i++){ await delay(ms); try { v = await ev(expr); } catch {} if (ok(v)) return v; } return v; };

  await waitEval('window.__lwLab && __lwLab.snapshot()', v => v && v.candles > 0 && !v.loading, 60, 500);
  // 上游行情偶爾逾時或限流：最多重試 3 次載入，確認真的有 K 線才往下驗證
  for (let attempt = 0; attempt < 3; attempt++) {
    const st = await ev('({ c: __lwLab.state.candles.length, l: __lwLab.state.loading, e: __lwLab.state.errors.slice() })');
    if (st && st.c > 0) break;
    console.log('RELOAD_TRY ' + (attempt + 1) + ' ' + JSON.stringify(st));
    await ev('__lwLab.loadCandles()');
    await waitEval('__lwLab.state.candles.length > 0 && !__lwLab.state.loading', v => v === true, 60, 500);
  }
  const base0 = await ev('({ candles: __lwLab.state.candles.length, barHidden: document.getElementById("lab-replay-bar").hidden, future: __lwLab.snapshot().futureBars, main: __lwLab.series.main.data().length, sym: __lwLab.state.symbol, errors: __lwLab.state.errors.slice() })');
  console.log('BASE', JSON.stringify(base0));
  check('未進入回放時回放工具列隱藏', base0 && base0.candles > 50 && base0.barHidden === true, JSON.stringify(base0));

  // 版面位置：畫線工具列緊貼圖表上緣（標的資訊列之下）；回放工具列在表單列下方；頁腳已移除
  const bars = await ev('(()=>{const d=document.getElementById("lab-draw-bar").getBoundingClientRect(); const fm=document.getElementById("lab-form").getBoundingClientRect(); const mt=document.querySelector(".lab-meta").getBoundingClientRect(); const ch=document.getElementById("lab-chart").getBoundingClientRect(); const rb=document.getElementById("lab-replay-bar"); const hdr=document.querySelector(".lab-top"); const hb=hdr.getBoundingClientRect(); const rel=(a,b)=>!!(a&&b)&&(a.compareDocumentPosition(b)&Node.DOCUMENT_POSITION_FOLLOWING)!==0; return {draw:{top:Math.round(d.top),bottom:Math.round(d.bottom)}, form:{top:Math.round(fm.top),bottom:Math.round(fm.bottom)}, meta:{top:Math.round(mt.top),bottom:Math.round(mt.bottom)}, chart:{top:Math.round(ch.top),bottom:Math.round(ch.bottom)}, headerBottom:Math.round(hb.bottom), drawIsHeaderLast:hdr.lastElementChild===document.getElementById("lab-draw-bar"), foot:!!document.querySelector(".lab-foot"), replayHidden:rb.hidden, replayInHeader:hdr.contains(rb), domFormBeforeReplay:rel(document.getElementById("lab-form"),rb), domMetaBeforeDraw:rel(document.querySelector(".lab-meta"),document.getElementById("lab-draw-bar")), domDrawBeforeChart:rel(document.getElementById("lab-draw-bar"),document.getElementById("lab-chart"))};})()');
  check('頁腳已移除', !!bars && bars.foot === false, 'foot=' + (bars && bars.foot));
  check('畫線工具列位於標的資訊列下方、貼齊頁首底邊（與圖表零間距）', !!bars && bars.domMetaBeforeDraw === true && bars.domDrawBeforeChart === true && bars.drawIsHeaderLast === true && bars.draw.top >= bars.meta.bottom - 1 && bars.headerBottom - bars.draw.bottom <= 1, JSON.stringify({ draw: bars.draw, meta: bars.meta, headerBottom: bars.headerBottom, chart: bars.chart, drawIsHeaderLast: bars.drawIsHeaderLast }));
  check('回放工具列位於頁首內、表單列下方', !!bars && bars.replayInHeader === true && bars.domFormBeforeReplay === true, JSON.stringify({ replayInHeader: bars.replayInHeader, domFormBeforeReplay: bars.domFormBeforeReplay }));
  if (!(base0 && base0.candles > 50)) {
    check('上游行情有回應（回放測試的前提）', false, 'K 線未載入：' + JSON.stringify(base0));
    throw new Error('上游行情未回應，無法驗證回放功能。');
  }

  // ---- 1) 進入回放：顯示視窗裁切到游標位置 ----
  await ev('__lwLab.replaySetIndex(50)');
  const st = await ev('({ rs: __lwLab.replayState(), vis: __lwLab.visibleCandles().length, main: __lwLab.series.main.data().length, total: __lwLab.state.candles.length, future: __lwLab.snapshot().futureBars })');
  console.log('REPLAY', JSON.stringify(st));
  check('回放會把顯示視窗裁切到游標位置', st.rs.active === true && st.rs.index === 50 && st.vis === 51 && st.main === 51 && st.total > 51, JSON.stringify(st));
  check('回放期間清空未來 K 線區', st.future === 0, JSON.stringify(st));
  // 進入回放後回放工具列才出現，且位於頁首內（表單列下方、圖表上方）
  const barGeo = await ev('(()=>{const el=document.getElementById("lab-replay-bar"); const b=el.getBoundingClientRect(); const c=document.getElementById("lab-chart").getBoundingClientRect(); const f=document.getElementById("lab-form").getBoundingClientRect(); const hdr=document.querySelector(".lab-top"); return {hidden:el.hidden, inHeader:hdr.contains(el), top:Math.round(b.top), bottom:Math.round(b.bottom), formBottom:Math.round(f.bottom), chartTop:Math.round(c.top), vh:innerHeight};})()');
  check('進入回放後回放工具列顯示在頁首內、表單列下方、圖表上方', !!barGeo && barGeo.hidden === false && barGeo.inHeader === true && barGeo.top >= barGeo.formBottom - 1 && barGeo.bottom <= barGeo.chartTop + 1, JSON.stringify(barGeo));

  // ---- 2) 逐步移動 ----
  await ev('__lwLab.replayStep(1)');
  const sNext = await ev('({ i: __lwLab.replayState().index, v: __lwLab.visibleCandles().length })');
  await ev('__lwLab.replayStep(-1)');
  const sPrev = await ev('({ i: __lwLab.replayState().index, v: __lwLab.visibleCandles().length })');
  check('上一根／下一根可逐步移動游標', sNext.i === 51 && sNext.v === 52 && sPrev.i === 50 && sPrev.v === 51, JSON.stringify({ sNext, sPrev }));

  // ---- 3) 播放前進、暫停停止 ----
  await ev('__lwLab.replayPlay()');
  await delay(1700);
  const play1 = await ev('({ rs: __lwLab.replayState() })');
  await ev('__lwLab.replayPause()');
  const pause1 = await ev('__lwLab.replayState().index');
  await delay(900);
  const pause2 = await ev('__lwLab.replayState().index');
  check('播放會自動前進', play1.rs.playing === true && play1.rs.index > 50, JSON.stringify(play1));
  check('暫停後游標不再前進', pause2 === pause1, JSON.stringify({ pause1, pause2 }));

  // ---- 4) 速度切換 ----
  await ev('(()=>{ const s=document.getElementById("lab-replay-speed"); s.value="5"; s.dispatchEvent(new Event("change",{bubbles:true})); })()');
  const sp = await ev('__lwLab.replayState().speed');
  check('回放速度可切換（1/2/5/10）', sp === 5, 'speed=' + sp);

  // ---- 5) 回到最新：離開回放並還原未來 K 線 ----
  await ev('__lwLab.replayReset()');
  const rst = await ev('({ rs: __lwLab.replayState(), future: __lwLab.snapshot().futureBars, main: __lwLab.series.main.data().length, total: __lwLab.state.candles.length })');
  check('回到最新會離開回放並還原未來 K 線', rst.rs.active === false && rst.rs.visible === rst.total && rst.future > 0 && rst.main === rst.total, JSON.stringify(rst));

  // ---- 6) 回放時隱藏游標之後的畫線 ----
  await ev('(()=>{ const c=__lwLab.state.candles; __lwLab.replaySetIndex(40); __lwLab.draw.marks.push({ id:"m-early", tool:"horizontal", start:{ time:c[10].time, price:c[10].close } }); __lwLab.draw.marks.push({ id:"m-late", tool:"horizontal", start:{ time:c[80].time, price:c[80].close } }); __lwLab.renderDrawings(); })()');
  const ids = await ev('Array.from(document.querySelectorAll("#lab-draw-svg .lab-draw-mark")).map(function(e){ return e.getAttribute("data-id"); })');
  check('回放時游標之後的畫線不顯示', Array.isArray(ids) && ids.indexOf('m-early') >= 0 && ids.indexOf('m-late') < 0, JSON.stringify(ids));
  await ev('__lwLab.replayReset()');

  // ---- 6b) 右鍵選單：K 線回放與畫線轉價格警示 ----
  const openCtx = async () => {
    await ev('(()=>{ const el=document.getElementById("lab-chart"); const r=el.getBoundingClientRect(); el.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:Math.round(r.left+r.width*0.45),clientY:Math.round(r.top+r.height*0.40),button:2})); })()');
    await delay(250);
  };
  const closeCtx = async () => { await ev('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))'); await delay(150); };
  const openAlertSub = async () => {
    await ev('(()=>{ const m=document.getElementById("lab-ctx-menu"); const it=[...m.querySelectorAll(".lab-ctx-item")].find(x=>x.querySelector(".lab-ctx-label")?.textContent==="畫線轉價格警示"); if(it) it.dispatchEvent(new MouseEvent("click",{bubbles:true,cancelable:true})); })()');
    await delay(250);
    return ev('(()=>{ const s=document.getElementById("lab-ctx-sub"); if(!s) return null; return { hidden:s.hidden, items:[...s.querySelectorAll(".lab-ctx-item")].map(b=>({label:b.querySelector(".lab-ctx-label")?.textContent||"", disabled:!!b.disabled})) }; })()');
  };
  await openCtx();
  const menu = await ev('(()=>{ const m=document.getElementById("lab-ctx-menu"); if(!m) return null; return { hidden:m.hidden, labels:[...m.querySelectorAll(".lab-ctx-item .lab-ctx-label")].map(x=>x.textContent) }; })()');
  check('右鍵選單含「K 線回放」與「畫線轉價格警示」', menu && menu.hidden === false && menu.labels.indexOf('K 線回放') >= 0 && menu.labels.indexOf('畫線轉價格警示') >= 0, JSON.stringify(menu));
  // 回放工具列只在回放中顯示，入口是右鍵選單的「K 線回放」：點擊後必須真的進入回放並顯示工具列
  const ctxEnter = await ev('(()=>{ const m=document.getElementById("lab-ctx-menu"); const it=[...m.querySelectorAll(".lab-ctx-item")].find(x=>x.querySelector(".lab-ctx-label")?.textContent==="K 線回放"); if(!it) return null; it.dispatchEvent(new MouseEvent("click",{bubbles:true,cancelable:true})); return true; })()');
  await delay(300);
  const ctxSub = await ev('(()=>{ const s=document.getElementById("lab-ctx-sub"); if(!s||s.hidden) return null; const it=[...s.querySelectorAll(".lab-ctx-item")].find(x=>(x.querySelector(".lab-ctx-label")?.textContent||"").indexOf("進入／離開回放")>=0); if(!it) return null; it.dispatchEvent(new MouseEvent("click",{bubbles:true,cancelable:true})); return true; })()');
  await delay(400);
  const ctxState = await ev('({ rs: __lwLab.replayState(), barHidden: document.getElementById("lab-replay-bar").hidden })');
  check('右鍵選單「K 線回放 → 進入／離開回放」可進入回放並顯示工具列', ctxEnter === true && ctxSub === true && !!ctxState && ctxState.rs.active === true && ctxState.barHidden === false, JSON.stringify({ ctxEnter, ctxSub, ctxState }));
  await ev('__lwLab.replayReset()');
  await delay(200);
  const ctxAfter = await ev('({ active: __lwLab.replayState().active, barHidden: document.getElementById("lab-replay-bar").hidden })');
  check('離開回放後工具列再次隱藏', !!ctxAfter && ctxAfter.active === false && ctxAfter.barHidden === true, JSON.stringify(ctxAfter));
  await openCtx();
  const subNoSel = await openAlertSub();
  check('未選取畫線時警示子選單為停用', subNoSel && subNoSel.hidden === false && subNoSel.items.length === 2 && subNoSel.items.every(i => i.disabled), JSON.stringify(subNoSel));
  await closeCtx();

  // ---- 6c) 游標下的線自動判斷（獨立圖表）----
  await ev('(()=>{ const c=__lwLab.state.candles; __lwLab.draw.marks.push({ id:"m-cursor", tool:"horizontal", start:{ time:c[30].time, price:c[30].close } }); __lwLab.renderDrawings(); })()');
  const lineBox = await ev('(()=>{ const g=document.querySelector("#lab-draw-svg g.lab-draw-mark[data-id=m-cursor]"); if(!g) return null; const l=g.querySelector("line"); if(!l) return null; const r=l.getBoundingClientRect(); return { x: Math.round(r.left + r.width/2), y: Math.round(r.top + r.height/2) }; })()');
  console.log('LINE_BOX', JSON.stringify(lineBox));
  check('獨立圖表的水平線可在畫面上定位', !!lineBox && lineBox.x > 0, JSON.stringify(lineBox));
  // 在線上右鍵 → 警示子選單可用且帶線名
  await ev('(()=>{ const el=document.getElementById("lab-chart"); el.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:' + (lineBox ? lineBox.x : 0) + ',clientY:' + (lineBox ? lineBox.y : 0) + ',button:2})); })()');
  await delay(350);
  await ev('(()=>{ const m=document.getElementById("lab-ctx-menu"); const btn=[...m.querySelectorAll(".lab-ctx-item")].find(x=>x.querySelector(".lab-ctx-label")?.textContent==="畫線轉價格警示"); if(btn) btn.dispatchEvent(new MouseEvent("mouseenter",{bubbles:true})); })()');
  await delay(350);
  const sub3 = await ev('(()=>{ const s=document.getElementById("lab-ctx-sub"); if(!s||s.hidden) return null; return { items:[...s.querySelectorAll(".lab-ctx-item")].map(b=>({text:b.textContent.trim(),disabled:!!b.disabled})) }; })()');
  console.log('SUB3', JSON.stringify(sub3).slice(0, 400));
  const s3 = ((sub3 && sub3.items) || []);
  check('游標壓在線上時獨立圖表的警示子選單可用且標示線名', s3.length === 2 && s3.every(i => !i.disabled) && s3.some(i => i.text.includes('水平線')), JSON.stringify(s3).slice(0, 300));
  // 在空白處右鍵 → 沒有選取中的線時應為停用
  await ev('(()=>{ const el=document.getElementById("lab-chart"); el.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:20,clientY:20,button:2})); })()');
  await delay(300);
  await ev('(()=>{ const m=document.getElementById("lab-ctx-menu"); const btn=[...m.querySelectorAll(".lab-ctx-item")].find(x=>x.querySelector(".lab-ctx-label")?.textContent==="畫線轉價格警示"); if(btn) btn.dispatchEvent(new MouseEvent("mouseenter",{bubbles:true})); })()');
  await delay(300);
  const sub4 = await ev('(()=>{ const s=document.getElementById("lab-ctx-sub"); if(!s||s.hidden) return null; return { items:[...s.querySelectorAll(".lab-ctx-item")].map(b=>({text:b.textContent.trim(),disabled:!!b.disabled})) }; })()');
  check('游標不在線上且未選取時警示子選單為停用', !!sub4 && sub4.items.length === 2 && sub4.items.every(i => i.disabled), JSON.stringify(sub4).slice(0, 300));
  await ev('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');
  await delay(200);

  // ---- 7) 畫線轉警示：水平線 ----
  const hPrice = await ev('(()=>{ const c=__lwLab.state.candles; const p=Math.round(c[20].close*100)/100; window.__hPrice=p; window.__hTime=c[20].time; return p; })()');
  await ev('(()=>{ const c=__lwLab.state.candles; __lwLab.draw.marks.push({ id:"m-h", tool:"horizontal", start:{ time:c[20].time, price:window.__hPrice } }); __lwLab.selectDrawing("m-h"); })()');
  const canH = await ev('__lwLab.alertableDrawing()');
  check('選取水平線後可轉成價格警示', canH === true, 'alertable=' + canH);
  await openCtx();
  const subSel = await openAlertSub();
  check('選取水平線後警示子選單可用', subSel && subSel.hidden === false && subSel.items.length === 2 && subSel.items.every(i => !i.disabled), JSON.stringify(subSel));
  await closeCtx();
  await ev('__lwLab.createDrawingAlert("cross_above")');
  let alerts = [];
  for (let i=0;i<40;i++){ await delay(200); alerts = await getAlerts(); if (alerts.length) break; }
  const hAlert = alerts.find(a => a.kind === 'horizontal');
  check('水平線警示建立成功且幾何正確', !!hAlert && hAlert.op === 'cross_above' && Math.abs(Number(hAlert.geometry.p1) - hPrice) < 1e-9 && Number(hAlert.geometry.t1) === Number(await ev('window.__hTime')), JSON.stringify(hAlert && hAlert.geometry) + ' price=' + hPrice);
  const msgH = await ev('document.getElementById("lab-msg").innerText');
  check('建立後有成功訊息', typeof msgH === 'string' && msgH.indexOf('已建立畫線警示') >= 0, JSON.stringify(msgH));

  // ---- 8) 畫線轉警示：趨勢線 ----
  const tGeo = await ev('(()=>{ const c=__lwLab.state.candles; const g={ p1:c[10].close, t1:c[10].time, p2:c[30].close, t2:c[30].time }; window.__tGeo=g; __lwLab.draw.marks.push({ id:"m-t", tool:"trend", start:{ time:c[10].time, price:c[10].close }, end:{ time:c[30].time, price:c[30].close } }); __lwLab.selectDrawing("m-t"); return g; })()');
  const canT = await ev('__lwLab.alertableDrawing()');
  check('選取趨勢線後可轉成價格警示', canT === true, 'alertable=' + canT);
  await ev('__lwLab.createDrawingAlert("cross_below")');
  alerts = [];
  for (let i=0;i<40;i++){ await delay(200); alerts = await getAlerts(); if (alerts.length >= 2) break; }
  const tAlert = alerts.find(a => a.kind === 'trendline');
  check('趨勢線警示帶兩點幾何', !!tAlert && tAlert.op === 'cross_below' && Math.abs(Number(tAlert.geometry.p1) - tGeo.p1) < 1e-9 && Math.abs(Number(tAlert.geometry.p2) - tGeo.p2) < 1e-9 && Number(tAlert.geometry.t2) === Number(tGeo.t2), JSON.stringify(tAlert && tAlert.geometry));
  check('警示清單確實有兩筆畫線警示', alerts.filter(a => a.kind === 'horizontal' || a.kind === 'trendline').length === 2, 'count=' + alerts.length);

  // ---- 9) 非警示工具不可轉 ----
  await ev('(()=>{ const c=__lwLab.state.candles; __lwLab.draw.marks.push({ id:"m-b", tool:"box", start:{ time:c[10].time, price:c[10].close }, end:{ time:c[20].time, price:c[20].close } }); __lwLab.selectDrawing("m-b"); })()');
  const canB = await ev('__lwLab.alertableDrawing()');
  const countBefore = (await getAlerts()).length;
  await ev('__lwLab.createDrawingAlert("cross_above")');
  await delay(600);
  const countAfter = (await getAlerts()).length;
  check('矩形等非警示工具不可轉成警示', canB === false && countAfter === countBefore, 'alertable=' + canB + ' ' + countBefore + '->' + countAfter);

  // ---- 9) 通道類工具：以中心線當參考 ----
  const chan = await ev('(()=>{ const c=__lwLab.state.candles; const g={ start:{ time:c[10].time, price:c[10].close }, end:{ time:c[30].time, price:c[30].close }, third:{ time:c[20].time, price:c[20].close } }; __lwLab.draw.marks.push({ id:"m-chan", tool:"parallel", start:g.start, end:g.end, third:g.third }); __lwLab.draw.alertTarget = null; __lwLab.selectDrawing("m-chan"); return g; })()');
  const sl = (chan.end.price - chan.start.price) / (chan.end.time - chan.start.time);
  const exp = {
    p1: (chan.start.price + chan.third.price + sl * (chan.start.time - chan.third.time)) / 2,
    p2: (chan.end.price + chan.third.price + sl * (chan.end.time - chan.third.time)) / 2,
    t1: chan.start.time, t2: chan.end.time
  };
  const chanOk = await ev('__lwLab.alertableDrawing()');
  check('平行通道可轉成警示（以中心線為參考）', chanOk === true, 'alertable=' + chanOk);
  await ev('__lwLab.createDrawingAlert("cross_above")');
  let chanAlerts = [];
  for (let i=0;i<40;i++){ await delay(200); const r = await fetch(base+'/api/alerts'); const j = await r.json(); chanAlerts = j.alerts || []; if (chanAlerts.some(a => a.kind === 'trendline')) break; }
  const trendAlerts = chanAlerts.filter(a => a.kind === 'trendline');
  const chanAlert = trendAlerts[trendAlerts.length - 1];
  check('通道警示的幾何等於中心線', !!chanAlert && Math.abs(Number(chanAlert.geometry.p1) - exp.p1) < 1e-9 && Math.abs(Number(chanAlert.geometry.p2) - exp.p2) < 1e-9 && Number(chanAlert.geometry.t1) === exp.t1 && Number(chanAlert.geometry.t2) === exp.t2, JSON.stringify({ got: chanAlert && chanAlert.geometry, exp: exp }).slice(0, 400));

  // ---- 10) 真實點擊 UI：使用者實際按的按鈕（回放失效的真正路徑）----
  // 舊版兩個缺陷，舊測試全都碰不到（舊測試全程走 __lwLab API、且固定從 index 50 起播）：
  //   (a) 進入回放後游標停在最後一根 → 按「播放」時定時器第一個 tick 就暫停，按了沒反應
  //   (b) 回放到只剩 1～2 根 K 線時 Fibonacci 取到 undefined.price 拋例外 → 迴圈中斷、畫面不更新
  const clickBtn = async (btnId) => {
    await ev(`(()=>{ const b=document.getElementById("${btnId}"); if(!b) throw new Error("missing #${btnId}"); b.click(); })()`);
    await delay(300);
  };
  await ev('__lwLab.replayReset()');
  await ev('(()=>{ const s=document.getElementById("lab-replay-speed"); s.value="1"; s.dispatchEvent(new Event("change",{bubbles:true})); })()');
  const errBase = await ev('__lwLab.state.errors.length');
  await clickBtn('lab-replay-toggle');
  const uiEnter = await ev('({ rs: __lwLab.replayState(), vis: __lwLab.visibleCandles().length, main: __lwLab.series.main.data().length, info: document.getElementById("lab-replay-info").textContent, label: document.getElementById("lab-replay-toggle").textContent })');
  check('點「K 線回放」從第一根 K 線起點進入回放', uiEnter.rs.active === true && uiEnter.rs.index === 0 && uiEnter.vis === 1 && uiEnter.main === 1, JSON.stringify(uiEnter));
  await clickBtn('lab-replay-play');
  await delay(3000);
  const uiPlay = await ev('({ rs: __lwLab.replayState(), vis: __lwLab.visibleCandles().length, main: __lwLab.series.main.data().length, errCount: __lwLab.state.errors.length })');
  check('點「播放」真的會前進（不再一按就停）', uiPlay.rs.playing === true && uiPlay.rs.index > uiEnter.rs.index, JSON.stringify(uiPlay));
  check('回放經過只剩 1～2 根 K 線的區段時指標不拋例外', uiPlay.errCount === errBase, 'errBase=' + errBase + ' errCount=' + uiPlay.errCount);
  check('回放中圖表資料跟著游標更新（畫面沒有停住）', uiPlay.main === uiPlay.vis && uiPlay.main > 0, JSON.stringify({ main: uiPlay.main, vis: uiPlay.vis }));
  await clickBtn('lab-replay-play');
  await delay(400);
  const uiPause = await ev('__lwLab.replayState()');
  await delay(1000);
  const uiPause2 = await ev('__lwLab.replayState()');
  check('再點一次「播放」按鈕會暫停並停在原地', uiPause.playing === false && uiPause2.index === uiPause.index, JSON.stringify({ uiPause, uiPause2 }));
  await clickBtn('lab-replay-next');
  await clickBtn('lab-replay-next');
  const uiNext = await ev('__lwLab.replayState()');
  check('點「下一根」會前進一根', uiNext.index === uiPause2.index + 2, JSON.stringify({ uiPause2, uiNext }));
  await clickBtn('lab-replay-prev');
  const uiPrev = await ev('__lwLab.replayState()');
  check('點「上一根」會後退一根', uiPrev.index === uiNext.index - 1, JSON.stringify({ uiNext, uiPrev }));
  await clickBtn('lab-replay-latest');
  const uiLatest = await ev('({ rs: __lwLab.replayState(), future: __lwLab.snapshot().futureBars, main: __lwLab.series.main.data().length })');
  check('點「回到最新」會離開回放並還原未來 K 線', uiLatest.rs.active === false && uiLatest.future > 0 && uiLatest.main === uiLatest.rs.total, JSON.stringify(uiLatest));
  const barRule = await ev('(()=>{ const b=document.getElementById("lab-replay-bar"); const was=b.hidden; b.hidden=true; const d=getComputedStyle(b).display; b.hidden=was; return { displayWhenHidden: d, hiddenNow: b.hidden }; })()');
  check('回放工具列的 hidden 屬性真的會隱藏（CSS 規則存在）', barRule.displayWhenHidden === 'none', JSON.stringify(barRule));

  // ---- 11) 可選手動選區間（3.11.40）----
  // 區間只限制播放與游標範圍；起點之前的 K 線照常顯示（保留歷史背景）。
  const defRange = await ev('(()=>{ __lwLab.replayClearRange(); const s=__lwLab.replayState(); return { on:s.rangeOn, start:s.rangeStart, end:s.rangeEnd, total:s.total, boxHidden:document.getElementById("lab-replay-range").hidden, chk:document.getElementById("lab-replay-range-on").checked }; })()');
  check('預設未開啟手動區間（維持整段回放）', defRange.on === false && defRange.start === 0 && defRange.end === defRange.total - 1 && defRange.boxHidden === true && defRange.chk === false, JSON.stringify(defRange));

  await ev('__lwLab.replaySetRange(40, 60)');
  const rng = await ev('(()=>{ const s=__lwLab.replayState(); return { on:s.rangeOn, start:s.rangeStart, end:s.rangeEnd, boxHidden:document.getElementById("lab-replay-range").hidden, chk:document.getElementById("lab-replay-range-on").checked, inS:document.getElementById("lab-replay-range-start").value, inE:document.getElementById("lab-replay-range-end").value }; })()');
  check('設定區間後控制項同步（勾選、起訖輸入框為 1-based）', rng.on === true && rng.start === 40 && rng.end === 60 && rng.boxHidden === false && rng.chk === true && rng.inS === '41' && rng.inE === '61', JSON.stringify(rng));

  await ev('__lwLab.replaySetIndex(0)');
  const clampLow = await ev('({ rs:__lwLab.replayState(), vis:__lwLab.visibleCandles().length, main:__lwLab.series.main.data().length })');
  check('游標不會離開區間起點（設定 0 會被夾到起點）', clampLow.rs.active === true && clampLow.rs.index === 40, JSON.stringify(clampLow));
  check('起點之前的 K 線照常顯示（只限制播放範圍，不裁切畫面）', clampLow.vis === 41 && clampLow.main === 41, JSON.stringify(clampLow));

  await ev('__lwLab.replaySetIndex(999999)');
  const clampHigh = await ev('__lwLab.replayState()');
  check('游標不會超過區間終點', clampHigh.index === 60, JSON.stringify(clampHigh));

  await ev('__lwLab.replayPlay()');
  const playStart = await ev('__lwLab.replayState()');
  check('游標停在終點時按播放會從區間起點重新開始', playStart.playing === true && playStart.index >= 40 && playStart.index <= 45, JSON.stringify(playStart));
  for (let i = 0; i < 80; i++) { await delay(300); const s = await ev('__lwLab.replayState()'); if (!s.playing) break; }
  const playEnd = await ev('__lwLab.replayState()');
  check('播到區間終點會自動暫停', playEnd.playing === false && playEnd.index === 60, JSON.stringify(playEnd));

  await ev('__lwLab.replayClearRange()');
  await ev('__lwLab.replaySetIndex(30)');
  await clickBtn('lab-replay-range-set-start');
  const setStart = await ev('__lwLab.replayState()');
  check('「設為起點」把目前位置設為區間起點（終點維持整段末端）', setStart.rangeOn === true && setStart.rangeStart === 30 && setStart.rangeEnd === setStart.total - 1, JSON.stringify(setStart));
  await ev('__lwLab.replaySetIndex(50)');
  await clickBtn('lab-replay-range-set-end');
  const setEnd = await ev('__lwLab.replayState()');
  check('「設為終點」把目前位置設為區間終點（起點維持不變）', setEnd.rangeStart === 30 && setEnd.rangeEnd === 50, JSON.stringify(setEnd));

  await ev('(()=>{ const s=document.getElementById("lab-replay-range-start"); s.value="20"; s.dispatchEvent(new Event("change",{bubbles:true})); const e=document.getElementById("lab-replay-range-end"); e.value="45"; e.dispatchEvent(new Event("change",{bubbles:true})); })()');
  const typed = await ev('__lwLab.replayState()');
  check('直接輸入起訖根數會套用（1-based）', typed.rangeStart === 19 && typed.rangeEnd === 44, JSON.stringify(typed));

  await clickBtn('lab-replay-range-clear');
  const cleared = await ev('(()=>{ const s=__lwLab.replayState(); return { on:s.rangeOn, start:s.rangeStart, end:s.rangeEnd, total:s.total, chk:document.getElementById("lab-replay-range-on").checked, boxHidden:document.getElementById("lab-replay-range").hidden }; })()');
  check('「清除區間」回到整段回放', cleared.on === false && cleared.start === 0 && cleared.end === cleared.total - 1 && cleared.chk === false && cleared.boxHidden === true, JSON.stringify(cleared));

  await ev('__lwLab.replayReset()');

  check('無 runtime 例外', errs.length === 0, errs.slice(0,3).join(' ;; ').slice(0, 300));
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
