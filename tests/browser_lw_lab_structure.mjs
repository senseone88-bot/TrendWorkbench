// 智能體結構化分析（可畫線）：引擎正確性 + 獨立圖表畫線 + 主介面畫線接線
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.env.TW_ROOT || process.cwd();
const NODE = process.env.TW_NODE || process.execPath;
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 43877, CDP = 9327, base = 'http://127.0.0.1:' + PORT;
const SEL_DRAW = '[data-testid="manual-chart-drawings"]';
const Q_SEL_DRAW = JSON.stringify(SEL_DRAW);
const dataDir = mkdtempSync(join(tmpdir(), 'lw-struct-'));
const profile = mkdtempSync(join(tmpdir(), 'lw-struct-chrome-'));
const out = [];
const check = (n, c, i = '') => { out.push([c ? 'PASS' : 'FAIL', n, i]); console.log((c ? 'PASS ' : 'FAIL ') + n + (i ? ' | ' + i : '')); };
let server, chrome, ws, id = 0;
const pending = new Map();
const errs = [];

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
  const send = (method, params = {}) => new Promise((resolve, reject) => { const i = ++id; pending.set(i, { resolve, reject }); ws.send(JSON.stringify({ id: i, method, params })); });
  ws.addEventListener('message', evt => {
    const m = JSON.parse(typeof evt.data === 'string' ? evt.data : Buffer.from(evt.data).toString());
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); return; }
    if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text || 'exception');
  });
  await send('Runtime.enable'); await send('Page.enable');
  const ev = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result?.value;
  };
  const waitEval = async (expr, ok, tries = 90, ms = 500) => {
    let v = null;
    for (let i = 0; i < tries; i++) { await delay(ms); try { v = await ev(expr); } catch {} if (ok(v)) return v; }
    return v;
  };

  // ---------- 獨立圖表 ----------
  await send('Page.navigate', { url: base + '/lw-lab.html' });
  let snap = null;
  for (let i = 0; i < 140; i++) { await delay(500); try { snap = await ev('window.__lwLab ? __lwLab.snapshot() : null'); } catch {} if (snap && snap.candles > 0 && !snap.loading) break; }
  if (!snap || snap.candles === 0) {
    await ev('(()=>{ const b=document.getElementById("lab-reload"); if(b) b.click(); })()').catch(() => {});
    for (let i = 0; i < 140; i++) { await delay(500); try { snap = await ev('window.__lwLab ? __lwLab.snapshot() : null'); } catch {} if (snap && snap.candles > 0 && !snap.loading) break; }
  }
  check('lab page loaded with candles', !!snap && snap.candles > 0, JSON.stringify(snap && { c: snap.candles, e: snap.errors }));

  // 引擎：結構化分析欄位
  const struct = await ev('(()=>{ const s=window.__lwLab.agentSnapshot(); if(!s) return null; const st=s.structure; if(!st) return {noStruct:true}; return { bars:s.bars, close:st.close, swings:st.swings.length, lines:st.lines.length, below:st.below.length, above:st.above.length, lineTags:st.lines.map(l=>l.tag), levelPrices:st.below.concat(st.above).map(l=>l.price), touches:st.below.concat(st.above).map(l=>l.touches), secTitles:s.sections.map(x=>x.title), structItems:(s.sections.find(x=>x.title==="結構化分析")||{items:[]}).items }; })()');
  console.log('STRUCT', JSON.stringify(struct).slice(0, 700));
  check('snapshot exposes 結構化分析 section with swings/lines/levels', struct && !struct.noStruct && struct.swings > 0 && struct.lines > 0 && (struct.below + struct.above) > 0 && struct.secTitles.includes('結構化分析'), JSON.stringify(struct && { swings: struct.swings, lines: struct.lines, below: struct.below, above: struct.above }));

  // 引擎：結構只認幾何事實，不輸出方向結論／評分／停損／目標價
  const structText = await ev('(()=>{ const s=window.__lwLab.agentSnapshot(); if(!s||!s.structure) return ""; return window.LWLabAgent.structureText(s.structure); })()');
  check('structure text contains no directional verdict / score / stop / target price', typeof structText === 'string' && structText.includes('結構化分析') && !/偏多|偏空|強多|強空|看多|看空|多頭方向|空頭方向|評分|信心|停損|目標價|建議價位|買進|賣出/.test(structText.replace(/不是建議價位/g, '')), (structText || '').slice(0, 200));

  // 引擎：mark 轉換（格式必須符合主程式 gf/q1 檢查：id 字串、tool 存在、time 安全整數、price 有限）
  const marks = await ev('(()=>{ const s=window.__lwLab.agentSnapshot(); if(!s||!s.structure) return null; const m=window.LWLabAgent.structureMarks(s.structure); if(!Array.isArray(m)) return {notArray:true}; return { n:m.length, tools:m.map(x=>x.tool), ids:m.map(x=>x.id), allStrId:m.every(x=>typeof x.id==="string"), allIntTime:m.every(x=>Number.isSafeInteger(x.start.time)), allFinitePrice:m.every(x=>Number.isFinite(x.start.price)), trendHasEnd:m.filter(x=>x.tool==="trend").every(x=>x.end&&Number.isSafeInteger(x.end.time)), horizNoEnd:m.filter(x=>x.tool==="horizontal").every(x=>!x.end), agentPrefixed:m.every(x=>x.id.indexOf("agent-")===0) }; })()');
  console.log('MARKS', JSON.stringify(marks).slice(0, 500));
  check('structureMarks produces valid marks for the main app mark checker', marks && !marks.notArray && marks.n > 0 && marks.allStrId && marks.allIntTime && marks.allFinitePrice && marks.trendHasEnd && marks.horizNoEnd && marks.agentPrefixed, JSON.stringify(marks && { n: marks.n, tools: marks.tools }));

  // 獨立圖表：晶片「結構分析（畫線）」套用畫線
  const applied = await ev('(()=>{ const before=window.__lwLab.drawState().marks.length; window.__lwLab.runStructureAnalysis(); const st=window.__lwLab.drawState(); const agent=st.marks.filter(m=>String(m.id).indexOf("agent-")===0); const svg=document.getElementById("lab-draw-svg"); const lines=svg?svg.querySelectorAll("line").length:0; const texts=svg?svg.querySelectorAll("text").length:0; return { before, after:st.marks.length, agentCount:agent.length, agentTools:agent.map(m=>m.tool), svgLines:lines, svgTexts:texts, agentCountApi:window.__lwLab.agentMarkCount() }; })()');
  console.log('APPLIED', JSON.stringify(applied));
  check('結構分析（畫線）applies agent-prefixed marks and renders them on the lab chart', applied && applied.after > applied.before && applied.agentCount > 0 && applied.agentCount === applied.agentCountApi && applied.svgLines > 0 && applied.agentTools.some(t => t === 'trend') && applied.agentTools.some(t => t === 'horizontal'), JSON.stringify(applied));

  // 訊息面板有結構化分析文字
  const msgs = await ev('(()=>{ const m=window.__lwLab.state.agent.messages||[]; const last=m[m.length-1]; return { n:m.length, last:(last&&last.text)||"", prev:(m[m.length-2]&&m[m.length-2].text)||"" }; })()');
  check('agent panel shows 結構化分析 text after drawing', msgs && msgs.n >= 2 && msgs.prev.includes('結構分析（畫線）') && msgs.last.includes('結構化分析') && msgs.last.includes('已畫出'), JSON.stringify({ prev: msgs?.prev, last: (msgs?.last || '').slice(0, 120) }));

  // 畫線被保存在 localStorage（lw-lab:drawings-v1:）
  const saved = await ev('(()=>{ const out=[]; for(let i=0;i<localStorage.length;i++){ const k=localStorage.key(i); if(k&&k.indexOf("lw-lab:drawings-v1:")===0){ try { const o=JSON.parse(localStorage.getItem(k)); out.push({ key:k, marks:(o.marks||[]).length, agent:(o.marks||[]).filter(m=>String(m.id).indexOf("agent-")===0).length }); } catch(e){} } } return out; })()');
  check('agent drawings persist in lab localStorage with agent- prefix', Array.isArray(saved) && saved.some(s => s.agent > 0), JSON.stringify(saved));

  // 清除智能體畫線：只清 agent 線，不動使用者手畫的線
  const cleared = await ev('(()=>{ window.__lwLab.draw.marks.push({ id:"user-line-1", tool:"horizontal", start:{ time: Math.floor(Date.now()/1000), price: 100 } }); window.__lwLab.drawClear && null; const before=window.__lwLab.drawState().marks.length; const removed=window.__lwLab.clearAgentDrawings(); const after=window.__lwLab.drawState().marks; return { before, removed, afterCount:after.length, agentLeft:after.filter(m=>String(m.id).indexOf("agent-")===0).length, userLeft:after.filter(m=>m.id==="user-line-1").length, agentCountApi:window.__lwLab.agentMarkCount() }; })()');
  console.log('CLEARED', JSON.stringify(cleared));
  check('清除智能體畫線 removes only agent lines and keeps user drawings', cleared && cleared.removed > 0 && cleared.agentLeft === 0 && cleared.userLeft === 1 && cleared.agentCountApi === 0, JSON.stringify(cleared));

  // ---------- 主介面 ----------
  await send('Page.navigate', { url: base + '/' });
  const mainReady = await waitEval('(()=>{ const g=document.querySelector("[data-testid=manual-chart-drawings]"); return !!(g && document.querySelector(".draw-picker") && !document.querySelector(".draw-picker").disabled); })()', v => v === true, 160, 500);
  check('main chart ready', mainReady === true);
  await delay(2500);
  const mainRes = await ev('(async()=>{ const g=document.querySelector("[data-testid=manual-chart-drawings]"); const before=g?g.children.length:0; const keys=[]; for(let i=0;i<localStorage.length;i++){ const k=localStorage.key(i); if(k&&k.indexOf("trend-chart-drawings-v1:")===0) keys.push(k); } return { before, keys }; })()');
  console.log('MAIN-RES', JSON.stringify(mainRes).slice(0, 400));
  check('main page reachable with drawing layer', mainRes && typeof mainRes.before === 'number');

  // 主介面右鍵選單有「結構分析（畫線）」與「清除智能體畫線」
  const ctxItems = await ev('(()=>{ const g=document.querySelector("[data-testid=manual-chart-drawings]"); if(!g) return null; const svg=g.closest("svg"); const r=svg.getBoundingClientRect(); svg.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:r.left+60,clientY:r.top+60,button:2})); const m=document.getElementById("tw-enhance-ctx-menu"); if(!m||m.hidden) return null; const items=[...m.querySelectorAll(".twe-ctx-item")].map(b=>({ label:b.textContent.trim(), disabled:b.disabled })); const quick=items.find(i=>i.label.indexOf("AI 快速分析")>=0); return { items, quick:!!quick }; })()');
  console.log('CTX-ITEMS', JSON.stringify(ctxItems).slice(0, 600));
  check('main context menu exposes 清除智能體畫線', ctxItems && ctxItems.items.some(i => i.label.indexOf('清除智能體畫線') >= 0), JSON.stringify(ctxItems && ctxItems.items.map(i => i.label)));

  // AI 快速分析 子選單有「結構分析（畫線）」
  const subItems = await ev('(()=>{ const m=document.getElementById("tw-enhance-ctx-menu"); const btn=[...m.querySelectorAll(".twe-ctx-item")].find(b=>b.textContent.indexOf("AI 快速分析")>=0); if(!btn) return null; btn.dispatchEvent(new MouseEvent("mouseenter")); const s=document.getElementById("tw-enhance-ctx-sub"); if(!s||s.hidden) return null; return { items:[...s.querySelectorAll(".twe-ctx-item")].map(b=>b.textContent.trim()) }; })()');
  console.log('SUB-ITEMS', JSON.stringify(subItems));
  check('main AI 快速分析 submenu lists 結構分析（畫線）', subItems && subItems.items.some(x => x.indexOf('結構分析（畫線）') >= 0), JSON.stringify(subItems));

  // 主介面：實際點「結構分析（畫線）」→ 主程式圖表必須真的畫出來（這是主介面接線最關鍵的一環）
  const mainDraw = await ev(`(async()=>{
    const g = document.querySelector("[data-testid=manual-chart-drawings]");
    if (!g) return { noLayer:true };
    const before = g.children.length;
    const m = document.getElementById("tw-enhance-ctx-menu");
    const svg = g.closest("svg");
    const r = svg.getBoundingClientRect();
    svg.dispatchEvent(new MouseEvent("contextmenu", { bubbles:true, cancelable:true, clientX:r.left+60, clientY:r.top+60, button:2 }));
    const quickBtn = [...m.querySelectorAll(".twe-ctx-item")].find(b => b.textContent.indexOf("AI 快速分析") >= 0);
    if (!quickBtn) return { noQuick:true };
    quickBtn.dispatchEvent(new MouseEvent("mouseenter"));
    await new Promise(res => setTimeout(res, 200));
    const sub = document.getElementById("tw-enhance-ctx-sub");
    const item = [...sub.querySelectorAll(".twe-ctx-item")].find(b => b.textContent.indexOf("結構分析（畫線）") >= 0);
    if (!item) return { noItem:true, subItems:[...sub.querySelectorAll(".twe-ctx-item")].map(b=>b.textContent.trim()) };
    item.click();
    await new Promise(res => setTimeout(res, 2500));
    const g2 = document.querySelector("[data-testid=manual-chart-drawings]");
    const groups = [...g2.children];
    const agentGroups = groups.filter(x => (x.getAttribute("data-drawing-id") || "").indexOf("agent-") === 0);
    const keys = [];
    for (let i=0;i<localStorage.length;i++){ const k=localStorage.key(i); if(k && k.indexOf("trend-chart-drawings-v1:")===0){ try { const o=JSON.parse(localStorage.getItem(k)); keys.push({ key:k, marks:(o.marks||[]).length, agent:(o.marks||[]).filter(m=>String(m.id).indexOf("agent-")===0).length }); } catch(e){} } }
    const panel = document.getElementById("twe-agent-log");
    return { before, after: g2.children.length, agentGroups: agentGroups.length, agentGeom: agentGroups.filter(x => x.querySelector("line,rect,path")).length, keys, panelText: panel ? panel.innerText.slice(-300) : "", keysRaw: keys.length };
  })()`);
  console.log('MAIN-DRAW', JSON.stringify(mainDraw).slice(0, 700));
  check('main interface 結構分析（畫線）writes agent marks and the main chart really renders them',
    mainDraw && !mainDraw.noLayer && !mainDraw.noQuick && !mainDraw.noItem && mainDraw.agentGroups > 0 && mainDraw.agentGeom > 0 && mainDraw.keys.some(k => k.agent > 0),
    JSON.stringify(mainDraw && { before: mainDraw.before, after: mainDraw.after, agentGroups: mainDraw.agentGroups, agentGeom: mainDraw.agentGeom, keys: mainDraw.keys }));
  // 主介面：清除智能體畫線 → 只移除 agent 線
  const mainClear = await ev(`(()=>{
    // 右鍵選單在點完結構分析後已關閉 → 重新開一次，才能拿到最新的按鈕狀態
    const g0 = document.querySelector("[data-testid=manual-chart-drawings]");
    const svg0 = g0.closest("svg");
    const rr = svg0.getBoundingClientRect();
    svg0.dispatchEvent(new MouseEvent("contextmenu", { bubbles:true, cancelable:true, clientX:rr.left+60, clientY:rr.top+60, button:2 }));
    const btn = [...document.querySelectorAll("#tw-enhance-ctx-menu .twe-ctx-item")].find(b => b.textContent.indexOf("清除智能體畫線") >= 0);
    const g = document.querySelector("[data-testid=manual-chart-drawings]");
    const before = g ? g.children.length : -1;
    const disabled = btn ? btn.disabled : true;
    if (btn && !btn.disabled) btn.click();
    let agentLeft = 0, total = 0;
    for (let i=0;i<localStorage.length;i++){ const k=localStorage.key(i); if(k && k.indexOf("trend-chart-drawings-v1:")===0){ try { const o=JSON.parse(localStorage.getItem(k)); const ms=(o.marks||[]); total+=ms.length; agentLeft+=ms.filter(m=>String(m.id).indexOf("agent-")===0).length; } catch(e){} } }
    return { before, disabled, agentLeft, total, toast:[...document.querySelectorAll("#tw-enhance-toasts .twe-toast")].map(t=>t.textContent) };
  })()`);
  console.log('MAIN-CLEAR', JSON.stringify(mainClear));
  check('main interface 清除智能體畫線 removes only agent drawings',
    mainClear && mainClear.disabled === false && mainClear.agentLeft === 0 && mainClear.total === 0 && mainClear.toast.some(t => /已清除/.test(t)),
    JSON.stringify(mainClear));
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
