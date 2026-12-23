import { mkdtempSync, rmSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const base = '..' + '/';
const { createAlertEngine, evaluateAlert, ema, sma, rsi } = await import(base + 'alert-engine.mjs');
const { normalizeSymbol } = await import(base + 'market-data.mjs');
const out = []; const check=(n,c,i='')=>{out.push([c?'PASS':'FAIL',n,i]);console.log((c?'PASS ':'FAIL ')+n+(i?' | '+i:''));};
const dirs=[]; const tmp=()=>{const d=mkdtempSync(join(tmpdir(),'tw-feat-'));dirs.push(d);return d;};
const mk = arr => arr.map(([time, close, closed=true]) => ({ time, close, closed }));
try {
  check('sma/ema/rsi basic', Math.abs(sma([1,2,3,4],2)[2]-2.5)<1e-9 && Math.abs(ema([1,2,3,4],2)[2]-2.5)<1e-9 && Math.abs(rsi([1,2,3,4,5,6],3)[5]-100)<1e-9);
  check('TW bare OTC 8069 -> TWO', normalizeSymbol('tw','8069') === '8069.TWO', normalizeSymbol('tw','8069'));
  check('TW bare 2330 -> TW', normalizeSymbol('tw','2330') === '2330.TW');
  let candles = mk([[1000,99],[2000,99.5]]); let t0 = 1700000000000; let limitSeen = 0;
  const ae = createAlertEngine({ dataDir: tmp(), getCandles: async (m,s,iv,limit) => { limitSeen = limit; return { candles }; }, normalizeSymbol:(m,s)=>s.toUpperCase(), parseMarket:(m)=>{ if(!['tw','us','hk'].includes(m)) { const e=new Error('市場代碼無效。'); e.status=400; throw e; } return m; }, fetchImpl: async()=>({ok:true,json:async()=>({ok:true})}), now:()=>t0 });
  const alert = await ae.create({ market:'tw', symbol:'2330.TW', interval:'1d', name:'測試突破', left:{type:'price'}, op:'cross_above', right:{type:'value', value:100} });
  check('alert created armed=false', alert.id && alert.armed === false);
  let badFoo=false, badCn=false;
  try{ await ae.create({ market:'foo', symbol:'X', interval:'1d', left:{type:'price'}, op:'cross_above', right:{type:'value', value:1} }); }catch(e){ badFoo = e.status === 400; }
  try{ await ae.create({ market:'cn', symbol:'600519.SH', interval:'1d', left:{type:'price'}, op:'cross_above', right:{type:'value', value:1} }); }catch(e){ badCn = e.status === 400; }
  check('invalid & cn market rejected 400', badFoo && badCn);
  await ae.checkOnce(); let r = await ae.eventsSince(0); check('first check arms only (no old trigger)', r.events.length === 0);
  candles = mk([[1000,99],[2000,99.5],[3000,101]]); await ae.checkOnce(); r = await ae.eventsSince(0);
  check('cross_above triggers on new closed bar', r.events.length === 1 && r.events[0].seq === 1 && r.events[0].close === 101);
  await ae.checkOnce(); r = await ae.eventsSince(0); check('dedupe same bar', r.events.length === 1);
  candles = [...candles, { time:4000, close:200, closed:false }]; await ae.checkOnce(); r = await ae.eventsSince(0);
  check('unclosed bar ignored', r.events.length === 1);
  candles = mk([[1000,99],[2000,99.5],[3000,101],[4000,99],[5000,102]]); await ae.checkOnce(); r = await ae.eventsSince(0);
  check('new closed cross triggers again', r.events.length === 2 && r.events[1].seq === 2);
  await ae.update(alert.id, { enabled:false }); candles.push({time:6000,close:99,closed:true},{time:7000,close:103,closed:true});
  await ae.checkOnce(); r = await ae.eventsSince(0); check('disabled alert silent', r.events.length === 2);
  const big = await ae.create({ market:'tw', symbol:'2330.TW', interval:'1d', left:{type:'ema',period:150}, op:'cross_above', right:{type:'value', value:0}, name:'長週期' });
  candles = Array.from({length:160},(_,i)=>({time:1000*(i+1), close:100+i*0.1, closed:true})); await ae.checkOnce();
  check('period 150 requests >=152 candles', limitSeen >= 152, 'limit=' + limitSeen); await ae.remove(big.id);
  let badToken=false; try{await ae.saveSettings({telegramToken:'bad'});}catch{badToken=true;} check('invalid token rejected 400', badToken);
  const saved = await ae.saveSettings({ telegramToken:'123456789:ABCDEFGHIJKLMNOPQRSTUVWX', telegramChatId:'-1001234567890' });
  check('token masked', saved.hasToken===true && saved.tokenMasked==='••••UVWX' && !JSON.stringify(saved).includes('ABCDEFGH'));
  await ae.saveSettings({clearToken:true}); check('clearToken works', ae.settingsView().hasToken===false);
  const sent = await ae.testTelegram(); check('telegram test without token ok:false', sent.ok === false && /尚未設定/.test(sent.error||''));
  const ae2 = createAlertEngine({ dataDir: dirs[0], getCandles: async()=>({candles}), normalizeSymbol:(m,s)=>s.toUpperCase(), parseMarket:(m)=>m, now:()=>t0 });
  const listed = await ae2.list(); check('alerts persisted & reloaded', listed.alerts.some(a=>a.name==='測試突破'));
  const cdir = tmp(); writeFileSync(join(cdir,'alerts.json'), '{broken json', 'utf8');
  const ae3 = createAlertEngine({ dataDir: cdir, getCandles: async()=>({candles}), normalizeSymbol:(m,s)=>s.toUpperCase(), parseMarket:(m)=>m, now:()=>t0 });
  let corruptErr=null; try{ await ae3.list(); }catch(e){ corruptErr=e; }
  check('corrupt alerts.json returns 500 & quarantines', corruptErr && corruptErr.status===500 && readdirSync(cdir).some(f=>f.startsWith('alerts.json.corrupt-')), 'files=' + readdirSync(cdir).join(','));
  const after = await ae3.list(); check('after quarantine can rebuild', after.alerts.length === 0);
  const wdir = tmp(); const ae4 = createAlertEngine({ dataDir: wdir, getCandles: async()=>({candles}), normalizeSymbol:(m,s)=>s.toUpperCase(), parseMarket:(m)=>m, now:()=>t0 });
  await ae4.list(); rmSync(wdir,{recursive:true,force:true});
  let writeErr=null; try{ await ae4.create({ market:'tw', symbol:'2330.TW', interval:'1d', left:{type:'price'}, op:'cross_above', right:{type:'value', value:1} }); }catch(e){ writeErr=e; }
  check('persist failure returns 500', writeErr && writeErr.status===500, writeErr && writeErr.message);
  let afterFail=null; try{ afterFail = await ae4.list(); }catch(e){ afterFail={alerts:[], err:e}; }
  check('memory rolled back after persist failure', (afterFail.alerts||[]).length === 0, 'alerts=' + (afterFail.alerts||[]).length);
} catch(e){ console.log('ERR', e && e.stack || e); out.push(['FAIL','exception',String(e)]); }
finally { for(const d of dirs){ try{rmSync(d,{recursive:true,force:true});}catch{} } }
console.log('SUMMARY', out.filter(x=>x[0]==='PASS').length + '/' + out.length);
process.exit(out.some(x=>x[0]==='FAIL') ? 1 : 0);
