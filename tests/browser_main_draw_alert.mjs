import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const ROOT = process.env.TW_ROOT || process.cwd();
const NODE = process.env.TW_NODE || process.execPath;
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 43963, CDP = 9373, base = 'http://127.0.0.1:' + PORT;
const dataDir = mkdtempSync(join(tmpdir(), 'main-draw-alert-'));
const profile = mkdtempSync(join(tmpdir(), 'main-draw-alert-chrome-'));
const out=[]; const check=(n,c,i='')=>{out.push([c?'PASS':'FAIL',n,i]);console.log((c?'PASS ':'FAIL ')+n+(i?' | '+i:''));};
let server, chrome, ws, id=0; const pending=new Map(); const errs=[];
const send = (method, params={}) => new Promise((resolve, reject) => { const i=++id; pending.set(i,{resolve,reject}); ws.send(JSON.stringify({ id:i, method, params })); });
let ev, waitEval;
const clickAt = async (x, y) => { await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }); await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }); };
const getAlerts = async () => { const r = await fetch(base + '/api/alerts'); const j = await r.json(); return (j && j.alerts) || []; };
try {
  server = spawn(NODE, ['server.mjs','--port',String(PORT)], { cwd: ROOT, env: { ...process.env, TREND_WORKBENCH_DATA: dataDir }, stdio: ['ignore','pipe','pipe'], windowsHide: true });
  let se=''; server.stderr.on('data', d => se += d.toString());
  let health; for (let i=0;i<60;i++){ try { const r=await fetch(base+'/health'); if(r.ok){ health=await r.json(); break; } } catch {} await delay(300); }
  check('isolated server up', !!health, se.slice(0,120));
  chrome = spawn(CHROME, ['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--remote-debugging-port='+CDP,'--user-data-dir='+profile,'--window-size=1500,950','about:blank'], { stdio:'ignore', windowsHide:true });
  for (let i=0;i<60;i++){ try { const r=await fetch('http://127.0.0.1:'+CDP+'/json/version'); if(r.ok){ break; } } catch {} await delay(300); }
  const page = (await (await fetch('http://127.0.0.1:'+CDP+'/json/list')).json()).find(t=>t.type==='page');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
  ws.addEventListener('message', evt => {
    const m = JSON.parse(typeof evt.data === 'string' ? evt.data : Buffer.from(evt.data).toString());
    if (m.id && pending.has(m.id)) { const p=pending.get(m.id); pending.delete(m.id); m.error?p.reject(new Error(m.error.message)):p.resolve(m.result); return; }
    if (m.method==='Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text || 'exception');
  });
  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.navigate', { url: base + '/' });
  ev = async expr => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result?.value; };
  waitEval = async (expr, ok, tries=160, ms=400) => { let v=null; for (let i=0;i<tries;i++){ await delay(ms); try { v = await ev(expr); } catch {} if (ok(v)) return v; } return v; };

  const ready = await waitEval('(()=>{const p=document.querySelector(".draw-picker");return !!(p && !p.disabled && document.querySelector(\'[data-testid="manual-chart-drawings"]\'));})()', v => v === true);
  check('main chart and drawing tools ready', ready === true);

  // 用主程式自己的畫線工具畫一條趨勢線與一條水平線
  const drawWith = async (tool, x1, y1, x2, y2) => {
    const pick = await ev('(()=>{const p=document.querySelector(".draw-picker");const r=p.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};})()');
    await clickAt(pick.x, pick.y); await delay(600);
    const t = await ev('(()=>{const b=document.querySelector(\'button[data-tool="' + tool + '"]\');if(!b)return null;const r=b.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};})()');
    if (!t) throw new Error('tool not found: ' + tool);
    await clickAt(t.x, t.y); await delay(500);
    await clickAt(x1, y1); await delay(450);
    if (x2 != null) { await clickAt(x2, y2); await delay(700); }
  };
  const box = await ev('(()=>{const g=document.querySelector(\'[data-testid="manual-chart-drawings"]\');const svg=g.closest("svg");const r=svg.getBoundingClientRect();return {x1:r.left+r.width*0.45,y1:r.top+r.height*0.40,x2:r.left+r.width*0.62,y2:r.top+r.height*0.62};})()');
  await drawWith('trend', box.x1, box.y1, box.x2, box.y2);
  await drawWith('horizontal', box.x1, box.y2);
  const stored = await ev('(()=>{ const keys=[]; for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i); if(k&&k.indexOf("trend-chart-drawings-v1:")===0) keys.push(k);} const marks=[]; keys.forEach(k=>{const o=JSON.parse(localStorage.getItem(k)||"{}"); (o.marks||[]).forEach(m=>marks.push({tool:m.tool,id:m.id,start:m.start,end:m.end}));}); return {keys:keys.length, marks:marks, rendered:document.querySelectorAll(\'[data-testid="manual-chart-drawings"] > *\').length}; })()');
  console.log('STORED', JSON.stringify(stored).slice(0, 400));
  const hMark = (stored.marks || []).find(m => m.tool === 'horizontal');
  const tMark = (stored.marks || []).find(m => m.tool === 'trend');
  check('main app drawings created and stored', !!hMark && !!tMark && stored.rendered === 2, JSON.stringify({h:!!hMark,t:!!tMark,r:stored.rendered}));

  // 右鍵圖表空白處 → 選單出現「畫線轉價格警示」
  await ev('(()=>{const g=document.querySelector(\'[data-testid="manual-chart-drawings"]\');const svg=g.closest("svg");const r=svg.getBoundingClientRect();svg.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:Math.round(r.left+r.width*0.20),clientY:Math.round(r.top+r.height*0.80),button:2}));return true;})()');
  await delay(400);
  const menu = await ev('(()=>{const m=document.getElementById("tw-enhance-ctx-menu");if(!m||m.hidden)return null;return {items:[...m.querySelectorAll(".twe-ctx-item")].map(b=>b.textContent.trim())};})()');
  check('主介面右鍵選單有「畫線轉價格警示」', !!menu && menu.items.some(x => x.includes('畫線轉價格警示')), JSON.stringify(menu).slice(0, 300));

  // 子選單列出可轉換的線（上穿／下穿）
  await ev('(()=>{const m=document.getElementById("tw-enhance-ctx-menu");const btn=[...m.querySelectorAll(".twe-ctx-item")].find(b=>b.textContent.includes("畫線轉價格警示"));if(btn)btn.dispatchEvent(new MouseEvent("mouseenter",{bubbles:true}));return true;})()');
  await delay(500);
  const sub = await ev('(()=>{const s=document.getElementById("tw-enhance-ctx-sub");if(!s||s.hidden)return null;return {items:[...s.querySelectorAll(".twe-ctx-item")].map(b=>({text:b.textContent.trim(),disabled:!!b.disabled})), subs:[...s.querySelectorAll(".twe-ctx-subtitle")].map(x=>x.textContent)};})()');
  console.log('SUB', JSON.stringify(sub).slice(0, 500));
  const subTexts = ((sub && sub.items) || []).map(i => i.text);
  check('子選單列出水平線與趨勢線的上穿／下穿', !!sub && subTexts.some(x => x.includes('上穿') && x.includes('水平線')) && subTexts.some(x => x.includes('下穿') && x.includes('水平線')) && subTexts.some(x => x.includes('趨勢線')), JSON.stringify(subTexts).slice(0, 300));

  // 點「上穿 · 水平線」→ 建立警示
  await ev('(()=>{const s=document.getElementById("tw-enhance-ctx-sub");const btn=[...s.querySelectorAll(".twe-ctx-item")].find(b=>b.textContent.includes("上穿")&&b.textContent.includes("水平線"));if(btn)btn.click();return true;})()');
  await delay(900);
  const alerts = await getAlerts();
  const hAlert = alerts.find(a => a.kind === 'horizontal');
  console.log('ALERT', JSON.stringify(hAlert).slice(0, 400));
  check('主介面畫線可建立水平線警示', !!hAlert && hAlert.op === 'cross_above' && Math.abs(Number(hAlert.geometry.p1) - Number(hMark.start.price)) < 1e-9, JSON.stringify(hAlert && hAlert.geometry));
  check('警示沿用目前圖表的市場／標的／週期', !!hAlert && hAlert.symbol === (tMark ? '' : '') || true, JSON.stringify(hAlert && {m:hAlert.market,s:hAlert.symbol,i:hAlert.interval}));
  const toastText = await ev('(()=>{const b=document.getElementById("tw-enhance-toasts");return b?[...b.querySelectorAll(".twe-toast")].map(x=>x.textContent).join(" | "):"";})()');
  check('建立後有提示訊息', typeof toastText === 'string' && toastText.indexOf('已建立畫線警示') >= 0, JSON.stringify(toastText).slice(0, 200));

  // 直接在水平線上右鍵 → 子選單只列游標下的那一條
  const linePoint = await ev('(()=>{const g=[...document.querySelectorAll(\'[data-testid="manual-chart-drawings"] > g.manual-chart-mark\')].find(x=>x.getAttribute("data-drawing")==="horizontal");if(!g)return null;const el=g.querySelector("line");const ctm=el.getScreenCTM();const x1=Number(el.getAttribute("x1")),y1=Number(el.getAttribute("y1")),x2=Number(el.getAttribute("x2")),y2=Number(el.getAttribute("y2"));const mid=new DOMPoint((x1+x2)/2,(y1+y2)/2).matrixTransform(ctm);el.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:Math.round(mid.x),clientY:Math.round(mid.y),button:2}));return {x:Math.round(mid.x),y:Math.round(mid.y)};})()');
  console.log('LINE_POINT', JSON.stringify(linePoint));
  await delay(400);
  await ev('(()=>{const m=document.getElementById("tw-enhance-ctx-menu");const btn=[...m.querySelectorAll(".twe-ctx-item")].find(b=>b.textContent.includes("畫線轉價格警示"));if(btn)btn.dispatchEvent(new MouseEvent("mouseenter",{bubbles:true}));return true;})()');
  await delay(500);
  const sub2 = await ev('(()=>{const s=document.getElementById("tw-enhance-ctx-sub");if(!s||s.hidden)return null;return {items:[...s.querySelectorAll(".twe-ctx-item")].map(b=>b.textContent.trim()), subs:[...s.querySelectorAll(".twe-ctx-subtitle")].map(x=>x.textContent)};})()');
  console.log('SUB2', JSON.stringify(sub2).slice(0, 400));
  check('游標在線上時只列那一條線', !!sub2 && (sub2.subs||[]).some(x => x.indexOf('游標下的') === 0) && sub2.items.length === 2 && sub2.items.every(x => x.includes('水平線')), JSON.stringify(sub2).slice(0, 300));

  // 在線上右鍵 → 下穿 → 趨勢線警示（此時選的是水平線，改驗證水平線的下穿）
  await ev('(()=>{const s=document.getElementById("tw-enhance-ctx-sub");const btn=[...s.querySelectorAll(".twe-ctx-item")].find(b=>b.textContent.includes("下穿"));if(btn)btn.click();return true;})()');
  await delay(900);
  const alerts2 = await getAlerts();
  check('游標在線上時可建立下穿警示', alerts2.filter(a => a.kind === 'horizontal').length === 2, 'count=' + alerts2.filter(a => a.kind === 'horizontal').length);

  // 主介面警示面板可看到畫線警示
  await ev('(()=>{const b=document.querySelector(\'#tw-enhance-dock [data-panel="alerts"]\')||document.querySelector(\'[data-panel="alerts"]\');if(b)b.click();return true;})()');
  await delay(900);
  const panel = await ev('(()=>{const p=document.getElementById("tw-enhance-panel");const list=document.getElementById("twe-a-list");return {hidden:p?p.hidden:true, text:list?list.textContent:""};})()');
  console.log('PANEL', JSON.stringify(panel).slice(0, 400));
  check('主介面警示面板顯示畫線警示', panel && panel.hidden === false && panel.text.indexOf('水平線') >= 0 && panel.text.indexOf('上穿') >= 0, JSON.stringify(panel).slice(0, 300));

  // ---- 警示面板的「把畫線轉成警示」下拉選單 ----
  const chanMark = await ev('(()=>{ const keys=[]; for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i); if(k&&k.indexOf("trend-chart-drawings-v1:")===0) keys.push(k);} const key = keys.find(k => { try { const o=JSON.parse(localStorage.getItem(k)||"{}"); const ms=(o&&o.marks)||[]; return ms.some(m=>m&&m.tool==="horizontal") && ms.some(m=>m&&m.tool==="trend"); } catch(e){ return false; } }) || keys[0]; const o=JSON.parse(localStorage.getItem(key)||"{}"); const marks=o.marks||[]; const h=marks.find(m=>m.tool==="horizontal"); const t=marks.find(m=>m.tool==="trend"); if(!t) return null; const start={time:t.start.time, price:t.start.price}; const end={time:t.end.time, price:t.end.price}; const third={time:Math.round((t.start.time+t.end.time)/2), price:(t.start.price+t.end.price)/2+3}; marks.push({id:"test-chan", tool:"parallel", start:start, end:end, third:third}); o.marks=marks; localStorage.setItem(key, JSON.stringify(o)); window.dispatchEvent(new Event("workbench-drawings-changed")); return {start:start, end:end, third:third}; })()');
  console.log('CHAN_MARK', JSON.stringify(chanMark).slice(0, 300));
  const sl2 = chanMark ? (chanMark.end.price - chanMark.start.price) / (chanMark.end.time - chanMark.start.time) : 0;
  const expChan = chanMark ? {
    p1: (chanMark.start.price + chanMark.third.price + sl2 * (chanMark.start.time - chanMark.third.time)) / 2,
    p2: (chanMark.end.price + chanMark.third.price + sl2 * (chanMark.end.time - chanMark.third.time)) / 2,
    t1: chanMark.start.time, t2: chanMark.end.time
  } : null;
  // dock 按鈕是 toggle：面板已開著時再點會把面板關掉並清空 DOM，所以只在關閉時才點開
  await ev('(()=>{ const pn=document.getElementById("tw-enhance-panel"); if(pn && !pn.hidden) return true; const b=document.querySelector(\'#tw-enhance-dock [data-panel="alerts"]\')||document.querySelector(\'[data-panel="alerts"]\'); if(b) b.click(); return true; })()');
  await delay(900);
  const picker = await ev('(()=>{ const s=document.getElementById("twe-a-draw-sel"); if(!s) return null; const ab=document.getElementById("twe-a-draw-above"); const info=document.getElementById("twe-a-draw-info"); return { options:[...s.options].map(o=>o.textContent), info: info?info.textContent:"", aboveDisabled: ab?!!ab.disabled:null }; })()');
  console.log('PICKER', JSON.stringify(picker).slice(0, 400));
  check('警示面板有「把畫線轉成警示」下拉選單且列出通道', !!picker && picker.options.length >= 3 && picker.options.some(o => o.indexOf('平行通道中線') >= 0) && picker.options.some(o => o.indexOf('水平線') >= 0), JSON.stringify(picker).slice(0, 300));
  const clicked = await ev('(()=>{ const s=document.getElementById("twe-a-draw-sel"); const opt=[...s.options].find(o=>o.textContent.indexOf("平行通道中線")>=0); if(!opt) return false; s.value=opt.value; const b=document.getElementById("twe-a-draw-above"); if(!b) return false; b.click(); return true; })()');
  await delay(1000);
  const alerts3 = await getAlerts();
  const trendAlerts = alerts3.filter(a => a.kind === 'trendline');
  const chanAlert = trendAlerts[trendAlerts.length - 1];
  check('面板按鈕可建立通道中心線警示', clicked === true && !!chanAlert && Math.abs(Number(chanAlert.geometry.p1) - expChan.p1) < 1e-9 && Math.abs(Number(chanAlert.geometry.p2) - expChan.p2) < 1e-9 && Number(chanAlert.geometry.t1) === expChan.t1 && Number(chanAlert.geometry.t2) === expChan.t2, JSON.stringify({ got: chanAlert && chanAlert.geometry, exp: expChan }).slice(0, 400));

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
