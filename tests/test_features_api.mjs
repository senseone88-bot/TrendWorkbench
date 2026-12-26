import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const ROOT = process.env.TW_ROOT || process.cwd().replace('趨勢判斷工作台','趨勢交易分析工具');
const NODE = process.env.TW_NODE || process.execPath, PORT=43881, base='http://127.0.0.1:'+PORT;
const dataDir=mkdtempSync(join(tmpdir(),'tw-feat-api-'));
const out=[]; const check=(n,c,i='')=>{out.push([c?'PASS':'FAIL',n,i]);console.log((c?'PASS ':'FAIL ')+n+(i?' | '+i:''));};
let child;
async function call(method, path, body){
  const opt={method, headers:{Accept:'application/json', Origin: base}};
  if(body!==undefined){opt.headers['Content-Type']='application/json';opt.body=JSON.stringify(body);}
  if(method==='DELETE')opt.headers.Origin=base;
  const r=await fetch(base+path,opt); let d={}; try{d=await r.json();}catch{}
  return {status:r.status, data:d};
}
try{
  child=spawn(NODE,['server.mjs','--port',String(PORT)],{cwd:ROOT,env:{...process.env,TREND_WORKBENCH_DATA:dataDir},stdio:['ignore','pipe','pipe'],windowsHide:true});
  let err=''; child.stderr.on('data',d=>err+=d.toString());
  let health; for(let i=0;i<40;i++){ try{const r=await fetch(base+'/health'); if(r.ok){health=await r.json();break;}}catch{} await delay(300); }
  check('server up', !!health, err.slice(0,120));
  let r=await call('GET','/api/alerts');
  check('GET /api/alerts initial', r.status===200 && Array.isArray(r.data.alerts) && r.data.lastSeq===0 && r.data.notify && r.data.notify.hasToken===false, JSON.stringify(r.data).slice(0,80));
  r=await call('POST','/api/alerts',{market:'tw',symbol:'2330.TW',interval:'1d',left:{type:'price'},op:'cross_above',right:{type:'value',value:99999},name:'測試警示'});
  check('POST /api/alerts create', r.status===200 && r.data.alert && r.data.alert.symbol==='2330.TW', r.data.alert ? r.data.alert.id.slice(0,8) : JSON.stringify(r.data));
  const alertId=r.data.alert?.id;
  r=await call('POST','/api/alerts',{market:'tw',symbol:'2330.TW',interval:'1d',left:{type:'price'},op:'bogus',right:{type:'value',value:1}});
  check('invalid alert rejected 400', r.status===400, JSON.stringify(r.data).slice(0,100));
  r=await call('PATCH','/api/alerts',{id:alertId,enabled:false});
  check('PATCH disable', r.status===200 && r.data.alert.enabled===false);
  r=await call('GET','/api/alerts/events?after=0'); check('GET events', r.status===200 && Array.isArray(r.data.events));
  r=await call('DELETE','/api/alerts/events'); check('DELETE /api/alerts/events 清除紀錄', r.status===200 && r.data.ok===true && r.data.cleared===0, JSON.stringify(r.data).slice(0,120));
  r=await call('GET','/api/alerts/events?after=0'); check('清除後事件為空', r.status===200 && Array.isArray(r.data.events) && r.data.events.length===0, JSON.stringify(r.data).slice(0,80));
  r=await call('POST','/api/alerts/events',{}); check('POST /api/alerts/events 仍為 405（端點未被放寬）', r.status===405, 'status='+r.status);
  r=await call('POST','/api/notify/settings',{telegramToken:'bad'}); check('bad token 400', r.status===400);
  r=await call('POST','/api/notify/settings',{telegramToken:'123456789:ABCDEFGHIJKLMNOPQRSTUVWX',telegramChatId:'-1001234567890'});
  check('save settings masked', r.status===200 && r.data.hasToken===true && r.data.tokenMasked==='••••UVWX' && !JSON.stringify(r.data).includes('ABCDEFGH'));
  r=await call('POST','/api/notify/settings',{clearToken:true}); check('clear token', r.status===200 && r.data.hasToken===false);
  r=await call('POST','/api/notify/test',{}); check('telegram test without token -> ok:false', r.status===200 && r.data.ok===false, (r.data.error||'').slice(0,40));
  r=await call('DELETE','/api/alerts?id='+encodeURIComponent(alertId)); check('DELETE alert', r.status===200 && r.data.ok===true);
  r=await call('GET','/api/alerts'); check('alert removed', r.data.alerts.length===0);
  // paper
  r=await call('GET','/api/paper'); check('GET /api/paper initial', r.status===200 && r.data.initialCash===100000 && r.data.positions.length===0, JSON.stringify({eq:r.data.equity,cash:r.data.cash}));
  r=await call('POST','/api/paper/order',{market:'tw',symbol:'2330.TW',name:'台積電',interval:'1d',side:'long',type:'market',qty:1});
  check('POST paper market order', r.status===200 && r.data.ok && r.data.snapshot.positions.length===1, r.status===200 ? ('entry='+r.data.snapshot.positions[0].entryPrice+' cash='+r.data.snapshot.cash) : JSON.stringify(r.data).slice(0,160));
  const posId=r.data.snapshot?.positions?.[0]?.id;
  r=await call('POST','/api/paper/order',{market:'tw',symbol:'2330.TW',interval:'1d',side:'long',type:'limit',limitPrice:1,qty:1});
  check('POST paper limit order rests', r.status===200 && r.data.snapshot.orders.length===1 && r.data.result.kind==='order');
  const orderId=r.data.snapshot.orders[0].id;
  r=await call('POST','/api/paper/cancel',{id:orderId}); check('POST paper cancel', r.status===200 && r.data.snapshot.orders.length===0);
  r=await call('POST','/api/paper/close',{positionId:posId});
  check('POST paper close', r.status===200 && r.data.snapshot.positions.length===0 && r.data.snapshot.trades.length>=2, 'realized='+r.data.result?.realizedPnl);
  r=await call('POST','/api/paper/order',{market:'tw',symbol:'ABC',interval:'1d',side:'long',type:'market',qty:1});
  check('invalid symbol 400', r.status===400, JSON.stringify(r.data).slice(0,100));
  r=await call('POST','/api/paper/reset',{initialCash:50000}); check('POST paper reset', r.status===200 && r.data.snapshot.initialCash===50000 && r.data.snapshot.cash===50000 && r.data.snapshot.trades.length===0);
  r=await call('POST','/api/search?market=tw&q=2330',{}); check('read-only endpoint still rejects POST 405', r.status===405, 'status '+r.status);
  const noOrigin = await fetch(base + '/api/paper/reset', { method:'POST', headers:{ 'Content-Type':'application/json' }, body:'{}' });
  check('feature POST without Origin rejected 403', noOrigin.status===403, 'status '+noOrigin.status);
  const badCt = await fetch(base + '/api/paper/reset', { method:'POST', headers:{ Origin: base, 'Content-Type':'text/plain' }, body:'{}' });
  check('feature POST with non-JSON Content-Type rejected 415', badCt.status===415, 'status '+badCt.status);
  r=await call('DELETE','/api/alerts?id=does-not-exist'); check('delete missing alert returns 404', r.status===404, 'status '+r.status);
  r=await call('GET','/api/notify/settings'); check('GET notify settings has no token leak', r.status===200 && !JSON.stringify(r.data).includes('telegramToken') && r.data.hasToken===false, JSON.stringify(r.data).slice(0,80));
}catch(e){ console.log('ERR', e && e.stack || e); out.push(['FAIL','exception',String(e)]); }
finally{ if(child?.pid) try{spawnSync('taskkill',['/PID',String(child.pid),'/T','/F'],{stdio:'ignore'});}catch{} try{rmSync(dataDir,{recursive:true,force:true});}catch{} }
const fails=out.filter(x=>x[0]==='FAIL'); console.log('SUMMARY pass='+(out.length-fails.length)+' fail='+fails.length);
process.exit(fails.length?1:0);
