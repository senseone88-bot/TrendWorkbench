// 主介面圖表右鍵選單：AI 智能體／快速分析／自訂提問／新增畫線／新增指標
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.env.TW_ROOT || process.cwd();
const NODE = process.env.TW_NODE || process.execPath;
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 43998, CDP = 9378, base = 'http://127.0.0.1:' + PORT;
const dataDir = mkdtempSync(join(tmpdir(), 'main-ctx-'));
const profile = mkdtempSync(join(tmpdir(), 'main-ctx-chrome-'));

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
  const ready = await waitFor('(()=>{const p=document.querySelector(".draw-picker");return !!(p && !p.disabled);})()', v => v === true, 120, 500);
  check('main chart ready', ready === true);
  await waitFor('(()=>!!(window.__lwLabInd === undefined && document.getElementById("tw-enhance-dock")))()', v => v === true, 40, 300);
  const mod = await ev('({ind: !!window.LWLabInd, agent: !!window.LWLabAgent})');
  check('local analysis modules loaded', mod && mod.ind === true && mod.agent === true, JSON.stringify(mod));

  // 在主圖表上按右鍵
  const box = await ev('(()=>{const g=document.querySelector(".chart-shell.trading-chart")||document.querySelector(".trading-chart")||document.querySelector("svg");const r=g.getBoundingClientRect();return {x:r.left+r.width*0.5,y:r.top+r.height*0.5,w:r.width,h:r.height};})()');
  await rightClickAt(box.x, box.y);
  await delay(600);
  const menu = await ev('(()=>{const m=document.getElementById("tw-enhance-ctx-menu");if(!m||m.hidden)return null;const items=[...m.querySelectorAll(".twe-ctx-item")].map(b=>b.textContent.trim());return {items:items, titles:[...m.querySelectorAll(".twe-ctx-title")].map(x=>x.textContent)};})()');
  check('right-click menu opens on main chart', !!menu, JSON.stringify(menu).slice(0, 200));
  const items = (menu && menu.items) || [];
  const titles = (menu && menu.titles) || [];
  check('menu has agent/drawing/indicator items', items.some(x => x.includes('問 AI 智能體')) && items.some(x => x.includes('AI 快速分析')) && items.some(x => x.includes('自訂提問')) && items.some(x => x.includes('新增畫線')) && items.some(x => x.includes('新增指標')) && items.some(x => x.includes('一鍵清除全部畫線')), JSON.stringify(items).slice(0, 300));
  check('menu groups labelled', titles.includes('AI 智能體') && titles.includes('圖表畫線'), JSON.stringify(titles));

  // 以獨立圖表開啟：開啟 /lw-lab.html 並帶上目前主介面的標的
  check('menu has standalone chart item', items.some(x => x.includes('以獨立圖表開啟')), JSON.stringify(items).slice(0, 300));
  await ev('(()=>{window.__twOpen=[];window.open=function(u,t,f){window.__twOpen.push({u:String(u),t:String(t),f:String(f||"")});return {opener:null,close:function(){}};};return true;})()');
  await ev('(()=>{document.body.dispatchEvent(new MouseEvent("mousedown",{bubbles:true}));return true;})()');
  await delay(250);
  await rightClickAt(box.x, box.y);
  await delay(450);
  await ev('(()=>{const m=document.getElementById("tw-enhance-ctx-menu");const btn=[...m.querySelectorAll(".twe-ctx-item")].find(b=>b.textContent.includes("以獨立圖表開啟"));if(btn)btn.click();return true;})()');
  await delay(400);
  const opened = await ev('(()=>window.__twOpen||[])()');
  const LAB_MARKETS = ['tw','us','hk','commodity','usf','cnf','hkf','perp','fx','index','crypto'];
  let labUrl = null;
  try { if (opened[0]) labUrl = new URL(opened[0].u, base); } catch (e) {}
  check('standalone chart opens with current symbol', !!labUrl && labUrl.pathname === '/lw-lab.html' && LAB_MARKETS.includes(labUrl.searchParams.get('market')) && !!labUrl.searchParams.get('symbol') && !!labUrl.searchParams.get('interval'), JSON.stringify(opened).slice(0, 300));
  const popToast = await ev('(()=>{const b=document.getElementById("tw-enhance-toasts");return b?[...b.querySelectorAll(".twe-toast")].map(x=>x.textContent):[];})()');
  check('standalone chart not reported as popup blocked', !(popToast||[]).some(t => t.includes('瀏覽器擋下新視窗')), JSON.stringify(popToast).slice(0, 200));
  const openCount = opened.length;
  await ev('(()=>{document.dispatchEvent(new KeyboardEvent("keydown",{key:"o",altKey:true,bubbles:true,cancelable:true}));return true;})()');
  await delay(400);
  const opened2 = await ev('(()=>window.__twOpen||[])()');
  check('Alt+O shortcut opens standalone chart', opened2.length === openCount + 1 && !!opened2[opened2.length-1] && String(opened2[opened2.length-1].u||'').startsWith('/lw-lab.html?'), JSON.stringify(opened2).slice(0, 300));

  // 子選單：新增畫線 → 主程式的 15 種畫線工具
  const sub = await ev('(()=>{const m=document.getElementById("tw-enhance-ctx-menu");const btn=[...m.querySelectorAll(".twe-ctx-item")].find(b=>b.textContent.includes("新增畫線"));if(!btn)return null;btn.dispatchEvent(new MouseEvent("mouseenter"));return true;})()');
  await delay(500);
  const drawSub = await ev('(()=>{const s=document.getElementById("tw-enhance-ctx-sub");if(!s||s.hidden)return null;return {items:[...s.querySelectorAll(".twe-ctx-item")].map(b=>b.textContent.trim()), groups:[...s.querySelectorAll(".twe-ctx-subtitle")].map(x=>x.textContent)};})()');
  check('新增畫線 submenu lists main app drawing tools', !!drawSub && drawSub.items.length >= 15 && drawSub.items.some(x => x.includes('趨勢線')) && drawSub.items.some(x => x.includes('矩形區間')) && drawSub.groups.includes('線條') && drawSub.groups.includes('通道'), JSON.stringify(drawSub).slice(0, 300));

  // 點「趨勢線」→ 委派給主程式：主程式的畫線工具選單開啟並選中趨勢線
  await ev('(()=>{const s=document.getElementById("tw-enhance-ctx-sub");const btn=[...s.querySelectorAll(".twe-ctx-item")].find(b=>b.textContent.includes("趨勢線"));if(btn)btn.click();return true;})()');
  await delay(900);
  const delegated = await ev('(()=>{const p=document.querySelector(".draw-picker");return {active:p?p.getAttribute("data-active"):null, expanded:p?p.getAttribute("aria-expanded"):null};})()');
  check('drawing tool delegated to main app (trend selected)', delegated && delegated.active === 'true', JSON.stringify(delegated));

  // 新增指標 → 擴充面板的技術指標
  await ev('(()=>{document.body.dispatchEvent(new MouseEvent("mousedown",{bubbles:true}));return true;})()');
  await delay(300);
  const box2 = await ev('(()=>{const g=document.querySelector(".chart-shell.trading-chart")||document.querySelector(".trading-chart");const r=g.getBoundingClientRect();return {x:r.left+r.width*0.5,y:r.top+r.height*0.5};})()');
  await rightClickAt(box2.x, box2.y);
  await delay(500);
  await ev('(()=>{const m=document.getElementById("tw-enhance-ctx-menu");const btn=[...m.querySelectorAll(".twe-ctx-item")].find(b=>b.textContent.includes("新增指標"));if(btn)btn.click();return true;})()');
  await delay(600);
  const indPanel = await ev('(()=>{const p=document.getElementById("tw-enhance-panel");return {hidden:p?p.hidden:true, title:p&&p.hidden?"":(p.querySelector(".twe-title")?.textContent||"")};})()');
  check('新增指標 opens indicator panel', indPanel && indPanel.hidden === false && indPanel.title.includes('技術指標'), JSON.stringify(indPanel));

  // AI 快速分析 → 開啟智能體面板並顯示本機分析報告
  await ev('(()=>{document.body.dispatchEvent(new MouseEvent("mousedown",{bubbles:true}));return true;})()');
  await delay(300);
  await rightClickAt(box2.x, box2.y);
  await delay(500);
  const quickOpen = await ev('(()=>{const m=document.getElementById("tw-enhance-ctx-menu");const btn=[...m.querySelectorAll(".twe-ctx-item")].find(b=>b.textContent.includes("AI 快速分析"));if(!btn)return false;btn.dispatchEvent(new MouseEvent("mouseenter"));return true;})()');
  await delay(400);
  await ev('(()=>{const s=document.getElementById("tw-enhance-ctx-sub");const btn=[...s.querySelectorAll(".twe-ctx-item")].find(b=>b.textContent.includes("快速分析"));if(btn)btn.click();return true;})()');
  await delay(900);
  const agentPanel = await ev('(()=>{const p=document.getElementById("tw-enhance-panel");const log=document.getElementById("twe-agent-log");return {hidden:p?p.hidden:true, title:p&&p.hidden?"":(p.querySelector(".twe-title")?.textContent||""), msgs:log?log.querySelectorAll(".twe-agent-msg").length:0, text:log?log.textContent.slice(0,200):""};})()');
  check('AI 快速分析 opens agent panel with local report', agentPanel && agentPanel.hidden === false && agentPanel.title.includes('智能體') && agentPanel.msgs >= 1 && agentPanel.text.includes('訊號分布'), JSON.stringify(agentPanel).slice(0, 300));

  // 自訂提問 → 以本機規則回覆
  await ev('(()=>{const i=document.getElementById("twe-agent-input");if(i){i.value="目前趨勢？";i.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}));}return true;})()');
  await delay(1500);
  const answered = await ev('(()=>{const log=document.getElementById("twe-agent-log");const msgs=log?[...log.querySelectorAll(".twe-agent-msg")].map(x=>x.textContent):[];return {n:msgs.length, q:msgs[1]||"", a:msgs[msgs.length-1]||""};})()');
  check('agent answers question with local analysis', answered && answered.n >= 3 && answered.q.includes('目前趨勢') && answered.a.includes('均線與近期結構'), JSON.stringify(answered).slice(0, 300));

  check('no runtime exceptions on main page', errs.length === 0, errs.slice(0, 3).join(' ;; ').slice(0, 300));

  // 實際開啟獨立圖表頁，確認網址參數被正確帶入並載入同一個標的
  if (labUrl) {
    await send('Page.navigate', { url: labUrl.href });
    const labReady = await waitFor('(()=>{const el=document.getElementById("lab-instrument");return !!(el&&el.textContent.trim()&&el.textContent.trim()!=="尚未載入");})()', v => v === true, 90, 500);
    const labState = await ev('(()=>{const i=document.getElementById("lab-instrument");const m=document.getElementById("lab-market");const iv=document.getElementById("lab-interval");return {instrument:i?i.textContent.trim():"",market:m?m.value:"",interval:iv?iv.value:"",query:location.search};})()');
    const wantSymbol = labUrl.searchParams.get('symbol') || '';
    check('standalone chart page loads the same symbol', labReady === true && labState.instrument.toUpperCase().includes(wantSymbol.toUpperCase()) && labState.market === labUrl.searchParams.get('market') && labState.interval === labUrl.searchParams.get('interval'), JSON.stringify(labState).slice(0, 300));
  } else {
    check('standalone chart page loads the same symbol', false, 'no url captured');
  }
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
if (fails.length) process.exitCode = 1;
