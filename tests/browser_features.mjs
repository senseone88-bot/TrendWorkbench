import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const ROOT = process.env.TW_ROOT || process.cwd(), NODE = process.env.TW_NODE || process.execPath, CHROME=process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT=43882, CDP=9337, base='http://127.0.0.1:'+PORT;
const dataDir=mkdtempSync(join(tmpdir(),'tw-feat-ui-'));
const profile=mkdtempSync(join(tmpdir(),'tw-feat-chrome-'));
const out=[]; const check=(n,c,i='')=>{out.push([c?'PASS':'FAIL',n,i]);console.log((c?'PASS ':'FAIL ')+n+(i?' | '+i:''));};
let server, chrome, ws, id=0; const pending=new Map(); const errs=[];
try{
  server=spawn(NODE,['server.mjs','--port',String(PORT)],{cwd:ROOT,env:{...process.env,TREND_WORKBENCH_DATA:dataDir},stdio:['ignore','pipe','pipe'],windowsHide:true});
  let se=''; server.stderr.on('data',d=>se+=d.toString());
  let health; for(let i=0;i<40;i++){ try{const r=await fetch(base+'/health'); if(r.ok){health=await r.json();break;}}catch{} await delay(300); }
  check('server up', !!health, se.slice(0,100));
  chrome=spawn(CHROME,['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--remote-debugging-port='+CDP,'--user-data-dir='+profile,'--window-size=1500,950','about:blank'],{stdio:'ignore',windowsHide:true});
  let ver; for(let i=0;i<40;i++){ try{const r=await fetch('http://127.0.0.1:'+CDP+'/json/version'); if(r.ok){ver=await r.json();break;}}catch{} await delay(300); }
  const page=(await (await fetch('http://127.0.0.1:'+CDP+'/json/list')).json()).find(t=>t.type==='page');
  ws=new WebSocket(page.webSocketDebuggerUrl); await new Promise((res,rej)=>{ws.addEventListener('open',res);ws.addEventListener('error',rej);});
  const send=(method,params={})=>new Promise((resolve,reject)=>{const i=++id;pending.set(i,{resolve,reject});ws.send(JSON.stringify({id:i,method,params}));});
  ws.addEventListener('message',ev=>{const m=JSON.parse(typeof ev.data==='string'?ev.data:Buffer.from(ev.data).toString());if(m.id&&pending.has(m.id)){const p=pending.get(m.id);pending.delete(m.id);m.error?p.reject(new Error(m.error.message)):p.resolve(m.result);return;}if(m.method==='Runtime.exceptionThrown')errs.push(m.params.exceptionDetails?.exception?.description||m.params.exceptionDetails?.text||'exception');if(m.method==='Runtime.consoleAPICalled'&&m.params.type==='error')errs.push(m.params.args?.map(a=>a.value||a.description||'').join(' '));});
  await send('Runtime.enable'); await send('Page.enable'); await send('Page.navigate',{url:base+'/'}); await delay(4500);
  const ev=async e=>{const r=await send('Runtime.evaluate',{expression:e,returnByValue:true,awaitPromise:true}); if(r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text); return r.result?.value;};
  const dock=await ev('!!document.getElementById("tw-enhance-dock") && document.querySelectorAll("#tw-enhance-dock .twe-dock-btn").length');
  // 工具列自 3.11.25 起多一顆「⟳ 更新」按鈕（共 6 顆）。
  check('enhance dock injected (6 buttons incl. lab link and update)', dock===6, 'count='+dock);
  // switch to TW tab and open 2330
  await ev('(()=>{const el=Array.from(document.querySelectorAll("button,[role=button]")).find(b=>(b.innerText||"").includes("台股")); if(el) el.click(); })()');
  await delay(1500);
  await ev('(()=>{const el=Array.from(document.querySelectorAll("button,[role=button]")).find(b=>/2330|台積電/.test(b.innerText||"")); if(el) el.click(); })()');
  await delay(12000);
  const red=await ev('document.documentElement.classList.contains("tw-red-up")');
  const cols=await ev('(()=>{const el=document.querySelector(".trading-chart"); if(!el) return null; const cs=getComputedStyle(el); return {long:cs.getPropertyValue("--chart-long").trim(), short:cs.getPropertyValue("--chart-short").trim()};})()');
  check('TW red-up color class on', red===true, JSON.stringify(cols));
  check('TW chart vars red/green swapped', cols && cols.long.toLowerCase()==='#d63b4a' && cols.short.toLowerCase()==='#0d946b');
  // indicators panel
  await ev('document.querySelector("[data-panel=indicators]").click()');
  await delay(2500);
  const indText=await ev('document.getElementById("tw-enhance-panel").innerText');
  const indCanvas=await ev('(()=>{const c=document.getElementById("twe-ind-main"); return c?{w:c.width,h:c.height}:null;})()');
  check('indicator panel opened', /技術指標/.test(indText) && /EMA 20/.test(indText) && /RSI\(14\)/.test(indText) && /KDJ/.test(indText), indText.split('\n').filter(x=>/EMA|RSI|KDJ|BOLL|ATR/.test(x)).slice(0,8).join(' | ').slice(0,220));
  check('indicator values computed (non dash)', /EMA 20[\s\S]{0,40}?[0-9]/.test(indText) && !/RSI\(14\)\n—/.test(indText), 'canvas='+JSON.stringify(indCanvas));
  check('indicator canvas drawn', indCanvas && indCanvas.w>200 && indCanvas.h>100);
  // alerts panel create
  await ev('document.querySelector("[data-panel=alerts]").click()');
  await delay(1200);
  const alertForm=await ev('!!document.getElementById("twe-a-create") && !!document.getElementById("twe-a-rvalue")');
  check('alerts panel opened', alertForm===true);
  await ev('document.getElementById("twe-a-rvalue").value=""; document.getElementById("twe-a-create").click()');
  await delay(400);
  const emptyMsg = await ev('document.getElementById("twe-a-msg").textContent');
  check('alert form rejects empty numeric value', /比較數值/.test(emptyMsg), emptyMsg);
  await ev('document.getElementById("twe-a-rvalue").value="99999"; document.getElementById("twe-a-name").value="UI 測試警示"; document.getElementById("twe-a-create").click()');
  await delay(1500);
  const alertsText=await ev('document.getElementById("tw-enhance-panel").innerText');
  check('alert created via UI', /UI 測試警示/.test(alertsText) && /2330\.TW/.test(alertsText), alertsText.split('\n').filter(x=>/UI 測試警示|2330\.TW|建立/.test(x)).slice(0,4).join(' | ').slice(0,160));
  // paper panel order + close
  await ev('document.querySelector("[data-panel=paper]").click()');
  await delay(1500);
  const paperText0=await ev('document.getElementById("tw-enhance-panel").innerText');
  check('paper panel opened', /模擬交易/.test(paperText0) && /下單/.test(paperText0));
  const exch = await ev('(()=>{ const box=document.getElementById("twe-paper-exchanges"); if(!box) return null; const links=[...box.querySelectorAll("a.twe-live-link")].map(a=>({id:a.getAttribute("data-exchange"), href:a.getAttribute("href"), target:a.target, rel:a.rel, name:a.querySelector(".twe-live-name")?.textContent||"", note:a.querySelector(".twe-live-note")?.textContent||"", title:a.getAttribute("title")||""})); return { title:box.querySelector(".twe-section-title")?.innerText||"", links }; })()');
  console.log('EXCH', JSON.stringify(exch).slice(0, 800));
  check('paper panel shows 推薦交易所 (真實交易開戶) with Binance / Pionex / Mitrade referral links', exch && exch.title.indexOf('推薦交易所') >= 0 && exch.title.indexOf('真實交易開戶') >= 0 && exch.links.length === 3 && exch.links[0].id === 'binance' && exch.links[0].name === '幣安 Binance' && exch.links[0].href === 'https://www.binance.com/en/register?ref=RA1H0KB2&registerChannel=user_center' && exch.links[1].id === 'pionex' && exch.links[1].href === 'https://accounts.pionex.com/zh-TW/signUp?r=0y6ySFSJUJe' && exch.links[2].id === 'mitrade' && exch.links[2].href === 'https://i.miactivitys.com/zephyr/invitations-landing?activityId=invite_Q4_500&inviteCode=VX3SU&shareType=line&position=invite_v2_footer&campaign=invitation&t=1797802004785' && exch.links[2].note === 'CFD 差價合約' && exch.links.every(l => l.target === '_blank' && l.rel.indexOf('noopener') >= 0 && l.rel.indexOf('noreferrer') >= 0), JSON.stringify(exch).slice(0, 400));
  await ev('document.getElementById("twe-p-qty").value="1"; document.getElementById("twe-p-submit").click()');
  for (let i = 0; i < 50; i++) { if (await ev('!!document.querySelector("[data-pos-close]")')) break; await delay(500); }
  const orderMsg = await ev('document.getElementById("twe-p-msg").textContent');
  console.log('ORDER_MSG', orderMsg);
  const paperText1=await ev('document.getElementById("tw-enhance-panel").innerText');
  check('paper order filled & position shown', /平倉/.test(paperText1) && /做多/.test(paperText1) && /台積電/.test(paperText1), paperText1.split('\n').filter(x=>/持倉|均價|未實現|平倉|做多|台積電/.test(x)).slice(0,8).join(' | ').slice(0,240));
  await ev('document.querySelector("[data-pos-edit]").click()');
  await delay(500);
  const editorOpen = await ev('!!document.getElementById("twe-edit-sl") && !!document.getElementById("twe-edit-tp") && !!document.getElementById("twe-edit-save")');
  check('inline SL/TP editor opens', editorOpen===true);
  await ev('document.getElementById("twe-edit-sl").value="2000"; document.getElementById("twe-edit-tp").value="2400"; document.getElementById("twe-edit-save").click()');
  await delay(1600);
  const editedText = await ev('document.getElementById("tw-enhance-panel").innerText');
  check('inline SL/TP saved', /停損 2,000/.test(editedText) && /停利 2,400/.test(editedText), editedText.split('\n').filter(x=>/停損|停利/.test(x)).slice(0,4).join(' | ').slice(0,180));
  const posCloseClicked=await ev('(()=>{const b=document.querySelector("[data-pos-close]"); if(!b) return false; b.click(); return true;})()');
  await delay(2000);
  const paperText2=await ev('document.getElementById("tw-enhance-panel").innerText');
  const stillHasClose = await ev('!!document.querySelector("[data-pos-close]")');
  check('paper position closed & trade logged', posCloseClicked===true && stillHasClose===false, paperText2.split('\n').filter(x=>/平倉|成交|手動/.test(x)).slice(0,6).join(' | ').slice(0,220));
  check('no runtime exceptions', errs.length===0, errs.slice(0,3).join(' ;; ').slice(0,400));
  // screenshot for record
  try { const shot=await send('Page.captureScreenshot',{format:'png'}); const fs=await import('node:fs'); fs.writeFileSync(join(tmpdir(),'tw-feat-shot.png'), Buffer.from(shot.data,'base64')); } catch {}
}catch(e){ console.log('TEST ERROR', e && e.stack || e); out.push(['FAIL','exception',String(e)]); }
finally{ try{ws?.close();}catch{} if(chrome?.pid) try{spawnSync('taskkill',['/PID',String(chrome.pid),'/T','/F'],{stdio:'ignore'});}catch{} if(server?.pid) try{spawnSync('taskkill',['/PID',String(server.pid),'/T','/F'],{stdio:'ignore'});}catch{} try{rmSync(dataDir,{recursive:true,force:true});}catch{} try{rmSync(profile,{recursive:true,force:true});}catch{} }
const fails=out.filter(x=>x[0]==='FAIL'); console.log('SUMMARY pass='+(out.length-fails.length)+' fail='+fails.length);
process.exit(fails.length?1:0);
