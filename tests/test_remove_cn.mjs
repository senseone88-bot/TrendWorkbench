import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const ROOT = process.env.TW_ROOT || process.cwd(), NODE = process.env.TW_NODE || process.execPath, CHROME=process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT=43883, CDP=9338, base='http://127.0.0.1:'+PORT;
const dataDir=mkdtempSync(join(tmpdir(),'tw-rmcn-'));
const profile=mkdtempSync(join(tmpdir(),'tw-rmcn-chrome-'));
const out=[]; const check=(n,c,i='')=>{out.push([c?'PASS':'FAIL',n,i]);console.log((c?'PASS ':'FAIL ')+n+(i?' | '+i:''));};
let server,chrome,ws,id=0; const pending=new Map(); const errs=[];
const call=async(method,path,body)=>{const opt={method,headers:{Accept:'application/json',Origin: base}};if(body!==undefined){opt.headers['Content-Type']='application/json';opt.body=JSON.stringify(body);}const r=await fetch(base+path,opt);let d={};try{d=await r.json();}catch{}return {status:r.status,data:d};};
try{
  server=spawn(NODE,['server.mjs','--port',String(PORT)],{cwd:ROOT,env:{...process.env,TREND_WORKBENCH_DATA:dataDir},stdio:['ignore','pipe','pipe'],windowsHide:true});
  for(let i=0;i<40;i++){ try{const r=await fetch(base+'/health'); if(r.ok) break;}catch{} await delay(300); }
  check('market=cn search rejected 400', (await call('GET','/api/search?market=cn&q=600519')).status===400);
  check('market=cn candles rejected 400', (await call('GET','/api/candles?market=cn&symbol=600519.SH&interval=1d')).status===400);
  const all=await call('GET','/api/search?market=all&q=600519');
  check('search all no cn results', all.status===200 && !(all.data.results||[]).some(r=>r.market==='cn'), 'n='+(all.data.results||[]).length);
  const tw=await call('GET','/api/search?market=tw&q=2330');
  check('tw search still works', tw.status===200 && (tw.data.results||[]).some(r=>r.symbol==='2330.TW'));
  const a=await call('POST','/api/alerts',{market:'cn',symbol:'600519.SH',interval:'1d',left:{type:'price'},op:'greater',right:{type:'value',value:1}});
  check('cn alert rejected', a.status===400 && /移除/.test(a.data.error||''), a.data.error);
  const p=await call('POST','/api/paper/order',{market:'cn',symbol:'600519.SH',interval:'1d',side:'long',type:'market',qty:1});
  check('cn paper order rejected', p.status===400 && /移除/.test(p.data.error||''), p.data.error);
  // browser
  chrome=spawn(CHROME,['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--remote-debugging-port='+CDP,'--user-data-dir='+profile,'--window-size=1500,950','about:blank'],{stdio:'ignore',windowsHide:true});
  for(let i=0;i<40;i++){ try{const r=await fetch('http://127.0.0.1:'+CDP+'/json/version'); if(r.ok) break;}catch{} await delay(300); }
  const page=(await (await fetch('http://127.0.0.1:'+CDP+'/json/list')).json()).find(t=>t.type==='page');
  ws=new WebSocket(page.webSocketDebuggerUrl); await new Promise((res,rej)=>{ws.addEventListener('open',res);ws.addEventListener('error',rej);});
  const send=(method,params={})=>new Promise((resolve,reject)=>{const i=++id;pending.set(i,{resolve,reject});ws.send(JSON.stringify({id:i,method,params}));});
  ws.addEventListener('message',ev=>{const m=JSON.parse(typeof ev.data==='string'?ev.data:Buffer.from(ev.data).toString());if(m.id&&pending.has(m.id)){const p=pending.get(m.id);pending.delete(m.id);m.error?p.reject(new Error(m.error.message)):p.resolve(m.result);return;}if(m.method==='Runtime.exceptionThrown')errs.push(m.params.exceptionDetails?.exception?.description||m.params.exceptionDetails?.text||'exception');if(m.method==='Runtime.consoleAPICalled'&&m.params.type==='error')errs.push(m.params.args?.map(a=>a.value||a.description||'').join(' '));});
  await send('Runtime.enable'); await send('Page.enable'); await send('Page.navigate',{url:base+'/'}); await delay(4500);
  const ev=async e=>{const r=await send('Runtime.evaluate',{expression:e,returnByValue:true,awaitPromise:true}); if(r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text); return r.result?.value;};
  const body=await ev('document.body.innerText');
  const tabs=await ev('Array.from(document.querySelectorAll("button,[role=button]")).map(b=>b.innerText.trim()).filter(t=>/A股|美股|港股|台股|加密/.test(t))');
  check('no A股 tab/button', !tabs.some(t=>t.includes('A股')), tabs.join(' | ').slice(0,160));
  check('no A股 text in initial UI', !body.includes('A股') && !body.includes('貴州茅台'), body.split('\n').filter(x=>/加密貨幣 ·|美股|港股|台股/.test(x)).slice(0,3).join(' | ').slice(0,160));
  check('footer has 台股 no A股', body.includes('台股') && /大宗商品/.test(body) && !/A股/.test(body));
  // 工具列自 3.11.25 起多一顆「⟳ 更新」按鈕（共 6 顆）。
  check('enhance dock still injected (6 buttons incl. lab link and update)', await ev('document.querySelectorAll("#tw-enhance-dock .twe-dock-btn").length')===6);
  // saved watchlist containing legacy cn item must be filtered on reload
  await ev('localStorage.setItem("chan-watchlist-v1", JSON.stringify([{id:"cn:600519.SH",market:"cn",symbol:"600519.SH",name:"貴州茅台",exchange:"上交所",currency:"CNY"},{id:"tw:2330.TW",market:"tw",symbol:"2330.TW",name:"台積電",exchange:"TWSE",currency:"TWD"}])); location.reload();');
  await delay(4500);
  const body2=await ev('document.body.innerText');
  await ev('(()=>{const el=Array.from(document.querySelectorAll("button,[role=button]")).find(b=>(b.innerText||"").includes("我的自選")); if(el) el.click();})()');
  await delay(900);
  const favBody=await ev('document.body.innerText');
  check('legacy cn watchlist entry filtered, tw kept', !favBody.includes('貴州茅台') && !favBody.includes('A股') && favBody.includes('台積電') && /我的自選\s*1/.test(favBody), favBody.split('\n').filter(x=>/我的自選|台積電|2330|貴州/.test(x)).slice(0,6).join(' | ').slice(0,200));
  const wl=await ev('localStorage.getItem("chan-watchlist-v1")');
  check('persisted watchlist cleans cn', wl && !wl.includes('600519') && wl.includes('2330.TW'), (wl||'').slice(0,120));
  // tw tab still works
  await ev('(()=>{const el=Array.from(document.querySelectorAll("button,[role=button]")).find(b=>(b.innerText||"").includes("台股")); if(el) el.click();})()');
  await delay(1800);
  const body3=await ev('document.body.innerText');
  check('tw tab renders instruments', /2330\.TW/.test(body3) && /台積電/.test(body3));
  check('no runtime errors', errs.length===0, errs.slice(0,3).join(' ;; ').slice(0,300));
}catch(e){ console.log('TEST ERR', e && e.stack || e); out.push(['FAIL','exception',String(e)]); }
finally{ try{ws?.close();}catch{} if(chrome?.pid) try{spawnSync('taskkill',['/PID',String(chrome.pid),'/T','/F'],{stdio:'ignore'});}catch{} if(server?.pid) try{spawnSync('taskkill',['/PID',String(server.pid),'/T','/F'],{stdio:'ignore'});}catch{} try{rmSync(dataDir,{recursive:true,force:true});}catch{} try{rmSync(profile,{recursive:true,force:true});}catch{} }
const fails=out.filter(x=>x[0]==='FAIL'); console.log('SUMMARY pass='+(out.length-fails.length)+' fail='+fails.length);
process.exit(fails.length?1:0);
