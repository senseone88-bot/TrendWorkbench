import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const base = '..' + '/';
const { createPaperEngine } = await import(base + 'paper-engine.mjs');
const out = []; const check = (n,c,i='') => { out.push([c?'PASS':'FAIL',n,i]); console.log((c?'PASS ':'FAIL ')+n+(i?' | '+i:'')); };
const dir = mkdtempSync(join(tmpdir(), 'tw-paper-'));
let clock = 1700000000000; let price = 100;
const mk = (dataDir=dir) => createPaperEngine({ dataDir, getCandles: async () => ({ candles:[{time:1000, close:price}] }), getWorkbenchLiveQuote: async () => ({ status:'quote', quote:{ price } }), normalizeSymbol: (m,s)=>s.toUpperCase(), now:()=>clock, pollMs: 1000000 });
try {
  const pe = mk();
  await pe.open({ market:'tw', symbol:'2330.TW', name:'台積電', interval:'1d', side:'long', type:'market', qty:2 });
  let s = await pe.snapshot();
  check('long open', s.positions.length===1 && s.cash===99800 && s.equity===100000 && s.positions[0].mark===100, 'cash='+s.cash);
  clock += 10000; price = 110; s = await pe.snapshot();
  check('mark/unrealized updates', s.positions[0].mark===110 && s.unrealizedPnl===20 && s.equity===100020 && s.returnPct===0.02, JSON.stringify({mark:s.positions[0].mark,u:s.unrealizedPnl,eq:s.equity,ret:s.returnPct}));
  await pe.open({ market:'tw', symbol:'2330.TW', name:'台積電', interval:'1d', side:'long', type:'market', qty:1, stopLoss:105, takeProfit:120 });
  clock += 10000; price = 104; await pe.checkPassiveOrders(); s = await pe.snapshot();
  check('stop-loss triggers', s.positions.length===1 && s.trades[0].action==='close' && s.trades[0].reason==='stop-loss' && s.realizedPnl===-6, JSON.stringify(s.trades[0]));
  const pos1 = s.positions[0].id;
  await pe.updatePosition({ id: pos1, stopLoss: 100, takeProfit: 124 });
  clock += 10000; price = 125; await pe.checkPassiveOrders(); s = await pe.snapshot();
  check('take-profit triggers & realized total', s.positions.length===0 && s.trades[0].reason==='take-profit' && s.realizedPnl===44 && s.equity===100044 && s.cash===100044, JSON.stringify({r:s.realizedPnl,eq:s.equity,cash:s.cash,reason:s.trades[0].reason}));
  const lr = await pe.open({ market:'tw', symbol:'2330.TW', name:'台積電', interval:'1d', side:'long', type:'limit', limitPrice:110, qty:1 });
  s = await pe.snapshot(); check('limit buy rests when price above', lr.kind==='order' && s.orders.length===1 && s.positions.length===0, 'orders='+s.orders.length);
  clock += 10000; price = 109; await pe.checkPassiveOrders(); s = await pe.snapshot();
  check('limit buy fills at limit price', s.orders.length===0 && s.positions.length===1 && s.positions[0].entryPrice===110 && s.trades[0].reason==='limit-open', JSON.stringify({entry:s.positions[0]?.entryPrice,reason:s.trades[0]?.reason}));
  clock += 10000; price = 109; const sr = await pe.open({ market:'tw', symbol:'2330.TW', name:'台積電', interval:'1d', side:'short', type:'market', qty:1 });
  clock += 10000; price = 100; s = await pe.snapshot();
  const shortPos = s.positions.find(p=>p.side==='short');
  check('short unrealized profit', !!shortPos && shortPos.unrealized===9, JSON.stringify({mark:shortPos?.mark,u:shortPos?.unrealized}));
  const before = s.realizedPnl; const c = await pe.close({ positionId: shortPos.id });
  check('close short realized +9', c.realizedPnl===9, JSON.stringify(c));
  // persistence reload
  const pe2 = mk(); const s2 = await pe2.snapshot();
  check('state persisted', s2.positions.length===1 && s2.trades.length>0 && Math.abs(s2.realizedPnl - (await pe.snapshot()).realizedPnl)<1e-6);
  let bad=false; try { await pe2.open({ market:'tw', symbol:'2330.TW', interval:'1d', side:'long', type:'market', qty:100000 }); } catch(e){ bad=/本金不足/.test(e.message); }
  check('insufficient cash rejected', bad);
  let badStop=false; try { await pe2.open({ market:'tw', symbol:'2330.TW', interval:'1d', side:'long', type:'market', qty:1, stopLoss:200 }); } catch(e){ badStop=/停損/.test(e.message); }
  check('invalid stop direction rejected', badStop);
  await pe2.reset({ initialCash: 50000 }); const s3 = await pe2.snapshot();
  check('reset', s3.initialCash===50000 && s3.cash===50000 && s3.positions.length===0 && s3.trades.length===0 && s3.realizedPnl===0);
} catch(e){ console.log('ERR', e && e.stack || e); out.push(['FAIL','exception',String(e)]); }
finally { try{ rmSync(dir,{recursive:true,force:true}); }catch{} }
console.log('SUMMARY', out.filter(x=>x[0]==='PASS').length + '/' + out.length);
process.exit(out.some(x=>x[0]==='FAIL') ? 1 : 0);
