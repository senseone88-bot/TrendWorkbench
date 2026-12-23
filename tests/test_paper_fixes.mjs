import { mkdtempSync, rmSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const base = '..' + '/';
const { createPaperEngine } = await import(base + 'paper-engine.mjs');
const out = []; const check=(n,c,i='')=>{out.push([c?'PASS':'FAIL',n,i]);console.log((c?'PASS ':'FAIL ')+n+(i?' | '+i:''));};
const dirs=[]; const tmp=()=>{const d=mkdtempSync(join(tmpdir(),'tw-pfix-'));dirs.push(d);return d;};
try {
  // 1. limit order fill failure must keep order with lastError
  {
    const d=tmp(); let price=100, clock=1700000000000;
    const pe=createPaperEngine({dataDir:d,getCandles:async()=>({candles:[{time:1000,close:price}]}),getWorkbenchLiveQuote:async()=>({status:'quote',quote:{price}}),normalizeSymbol:(m,s)=>s.toUpperCase(),parseMarket:(m)=>m,now:()=>clock,pollMs:1e9});
    await pe.open({market:'tw',symbol:'2330.TW',name:'台積電',interval:'1d',side:'long',type:'limit',limitPrice:110,qty:100000});
    const s=await pe.snapshot();
    check('limit fill failure keeps order + error', s.orders.length===1 && /本金|曝險|現金/.test(s.orders[0].lastError||'') && s.positions.length===0, JSON.stringify(s.orders[0]?.lastError||''));
    check('orders persisted after failure', s.orders.length===1);
  }
  // 2. concurrent exposure TOCTOU serialized
  {
    const d=tmp(); let price=100, clock=1700000000000;
    const pe=createPaperEngine({dataDir:d,getCandles:async()=>({candles:[{time:1000,close:price}]}),getWorkbenchLiveQuote:async()=>({status:'quote',quote:{price}}),normalizeSymbol:(m,s)=>s.toUpperCase(),parseMarket:(m)=>m,now:()=>clock,pollMs:1e9});
    const res=await Promise.allSettled([
      pe.open({market:'tw',symbol:'2330.TW',name:'台積電',interval:'1d',side:'long',type:'market',qty:600}),
      pe.open({market:'tw',symbol:'2330.TW',name:'台積電',interval:'1d',side:'long',type:'market',qty:600})
    ]);
    const ok=res.filter(r=>r.status==='fulfilled').length, bad=res.filter(r=>r.status==='rejected').length;
    const s=await pe.snapshot();
    check('concurrent orders cannot over-expose', ok===1 && bad===1 && s.positions.length===1 && s.cash===40000 && s.equity===100000, JSON.stringify({ok,bad,pos:s.positions.length,cash:s.cash}));
  }
  // 3. stale mark flag instead of entryPrice fake
  {
    const d=tmp(); let price=100, clock=1700000000000, offline=false;
    const pe=createPaperEngine({dataDir:d,getCandles:async()=>{if(offline)throw new Error('offline');return {candles:[{time:1000,close:price}]};},getWorkbenchLiveQuote:async()=>{if(offline)throw new Error('offline');return {status:'quote',quote:{price}};},normalizeSymbol:(m,s)=>s.toUpperCase(),parseMarket:(m)=>m,now:()=>clock,pollMs:1e9});
    await pe.open({market:'tw',symbol:'2330.TW',interval:'1d',side:'long',type:'market',qty:1});
    offline=true; clock+=10000;
    let s=await pe.snapshot();
    const p=s.positions[0];
    check('stale mark flagged, mark null', p && p.stale===true && p.mark===null && !!p.markError && s.staleMarks===1, JSON.stringify({stale:p&&p.stale,mark:p&&p.mark,err:p&&p.markError}));
    check('equity uses last known mark (not fake 0 PnL)', s.equity===100000 && Number.isFinite(p.lastMark));
    offline=false; price=105; clock+=10000;
    s=await pe.snapshot();
    check('recovers mark after online', s.positions[0].stale===false && s.positions[0].mark===105 && s.unrealizedPnl===5, JSON.stringify({m:s.positions[0].mark,u:s.unrealizedPnl}));
  }
  // 4. corrupt paper.json quarantine
  {
    const d=tmp(); writeFileSync(join(d,'paper.json'), '{bad', 'utf8');
    const pe=createPaperEngine({dataDir:d,getCandles:async()=>({candles:[]}),getWorkbenchLiveQuote:async()=>({status:'quote',quote:{price:1}}),normalizeSymbol:(m,s)=>s.toUpperCase(),parseMarket:(m)=>m,now:()=>1700000000000,pollMs:1e9});
    let err=null; try{ await pe.snapshot(); }catch(e){ err=e; }
    check('corrupt paper.json returns 500 & quarantines', err && err.status===500 && readdirSync(d).some(f=>f.startsWith('paper.json.corrupt-')), 'files='+readdirSync(d).join(','));
    const pe2=createPaperEngine({dataDir:d,getCandles:async()=>({candles:[]}),getWorkbenchLiveQuote:async()=>({status:'quote',quote:{price:1}}),normalizeSymbol:(m,s)=>s.toUpperCase(),parseMarket:(m)=>m,now:()=>1700000000000,pollMs:1e9});
    const s=await pe2.snapshot(); check('fresh state after quarantine', s.equity===100000 && s.positions.length===0);
  }
  // 5. persist failure returns 500 and rolls back
  {
    const d=tmp(); const pe=createPaperEngine({dataDir:d,getCandles:async()=>({candles:[{time:1000,close:100}]}),getWorkbenchLiveQuote:async()=>({status:'quote',quote:{price:100}}),normalizeSymbol:(m,s)=>s.toUpperCase(),parseMarket:(m)=>m,now:()=>1700000000000,pollMs:1e9});
    await pe.snapshot(); rmSync(d,{recursive:true,force:true});
    let err=null; try{ await pe.open({market:'tw',symbol:'2330.TW',interval:'1d',side:'long',type:'market',qty:1}); }catch(e){ err=e; }
    const s=await pe.snapshot();
    check('paper persist failure 500 + rollback', err && err.status===500 && s.positions.length===0 && s.cash===100000, JSON.stringify({status:err&&err.status,pos:s.positions.length,cash:s.cash}));
  }
  // 6. updatePosition keeps omitted field
  {
    const d=tmp(); let price=100, clock=1700000000000;
    const pe=createPaperEngine({dataDir:d,getCandles:async()=>({candles:[{time:1000,close:price}]}),getWorkbenchLiveQuote:async()=>({status:'quote',quote:{price}}),normalizeSymbol:(m,s)=>s.toUpperCase(),parseMarket:(m)=>m,now:()=>clock,pollMs:1e9});
    await pe.open({market:'tw',symbol:'2330.TW',interval:'1d',side:'long',type:'market',qty:1,stopLoss:90,takeProfit:120});
    price=105; clock+=10000; let s=await pe.snapshot(); const id=s.positions[0].id;
    await pe.updatePosition({id,stopLoss:88});
    s=await pe.snapshot();
    check('updatePosition keeps omitted takeProfit', s.positions[0].stopLoss===88 && s.positions[0].takeProfit===120, JSON.stringify({sl:s.positions[0].stopLoss,tp:s.positions[0].takeProfit}));
  }
} catch(e){ console.log('ERR', e && e.stack || e); out.push(['FAIL','exception',String(e)]); }
finally { for(const d of dirs){ try{rmSync(d,{recursive:true,force:true});}catch{} } }
console.log('SUMMARY', out.filter(x=>x[0]==='PASS').length + '/' + out.length);
process.exit(out.some(x=>x[0]==='FAIL') ? 1 : 0);
