import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const base = '..' + '/';
const { createPaperEngine } = await import(base + 'paper-engine.mjs');
const out = []; const check = (n, c, i = '') => { out.push([c ? 'PASS' : 'FAIL', n, i]); console.log((c ? 'PASS ' : 'FAIL ') + n + (i ? ' | ' + i : '')); };
const dirs = []; const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'tw-risk-')); dirs.push(d); return d; };
const mk = (d, getPrice, getClock) => createPaperEngine({ dataDir: d, getCandles: async () => ({ candles: [{ time: 1000, close: getPrice() }] }), getWorkbenchLiveQuote: async () => ({ status: 'quote', quote: { price: getPrice() } }), normalizeSymbol: (m, s) => s.toUpperCase(), parseMarket: (m) => m, now: getClock, pollMs: 1e9 });

try {
  // A. defaults + trade/position field enrichment
  {
    const d = tmp(); let price = 100, clock = 1700000000000; const pe = mk(d, () => price, () => clock);
    let s = await pe.snapshot();
    check('risk defaults exposed', s.risk && s.risk.enabled === true && s.risk.riskPerTradePct === 0.5 && s.risk.dailyLossCapPct === 2 && s.risk.flatDrawdownPct === 15 && s.risk.brakeScale === 1 && s.risk.drawdownPct === 0 && s.risk.tripped === false && s.risk.peakEquity === 100000, JSON.stringify(s.risk));
    await pe.open({ market: 'tw', symbol: '2330.TW', name: '台積電', interval: '1d', side: 'long', qty: 10, stopLoss: 95, takeProfit: 120 });
    s = await pe.snapshot();
    const ot = s.trades[0], pos = s.positions[0];
    check('open trade has fill/slippage/costs/R placeholders', ot.action === 'open' && ot.expectedFill === 100 && ot.actualFill === 100 && ot.slippagePct === 0 && ot.costs === 0 && ot.pnlR === null && ot.worstPointR === null && ot.fundingPctRank === null && ot.ruleFollowed === null, JSON.stringify(ot).slice(0, 300));
    check('position riskPerUnit and initial excursion', pos.riskPerUnit === 5 && pos.worstPointR === 0 && pos.bestPointR === 0, JSON.stringify({ r: pos.riskPerUnit, w: pos.worstPointR, b: pos.bestPointR }));
    clock += 10000; price = 104; s = await pe.snapshot();
    check('bestPointR updates with favorable mark', s.positions[0].bestPointR === 0.8 && s.positions[0].worstPointR === 0, JSON.stringify({ w: s.positions[0].worstPointR, b: s.positions[0].bestPointR }));
    clock += 10000; price = 97; s = await pe.snapshot();
    check('worstPointR updates with adverse mark', s.positions[0].worstPointR === -0.6 && s.positions[0].bestPointR === 0.8, JSON.stringify({ w: s.positions[0].worstPointR, b: s.positions[0].bestPointR }));
    clock += 10000; price = 120; await pe.checkPassiveOrders(); s = await pe.snapshot();
    const ct = s.trades.find(t => t.action === 'close');
    check('close trade has pnlR/worst/best/closedAt/fills', ct && ct.pnlR === 4 && ct.worstPointR === -0.6 && ct.bestPointR === 4 && ct.entryPrice === 100 && ct.exitPrice === 120 && ct.stopLoss === 95 && ct.takeProfit === 120 && ct.closedAt === new Date(clock).toISOString() && ct.expectedFill === 120 && ct.actualFill === 120 && ct.slippagePct === 0 && ct.costs === 0 && ct.ruleFollowed === true, JSON.stringify(ct).slice(0, 420));
  }
  // B. ruleFollowed false when stop widened
  {
    const d = tmp(); let price = 100, clock = 1700000000000; const pe = mk(d, () => price, () => clock);
    await pe.open({ market: 'tw', symbol: '2330.TW', interval: '1d', side: 'long', qty: 1, stopLoss: 95 });
    let s = await pe.snapshot(); const id = s.positions[0].id;
    await pe.updatePosition({ id, stopLoss: 90 });
    s = await pe.snapshot();
    check('widened stop flagged on position', s.positions[0].stopWidened === true && s.positions[0].stopLoss === 90, JSON.stringify({ w: s.positions[0].stopWidened, sl: s.positions[0].stopLoss }));
    await pe.close({ positionId: id }); s = await pe.snapshot();
    const ct = s.trades.find(t => t.action === 'close');
    check('close trade ruleFollowed=false after widening stop', ct && ct.ruleFollowed === false && ct.pnlR === 0, JSON.stringify({ f: ct && ct.ruleFollowed, r: ct && ct.pnlR }));
  }
  // C. risk-per-trade cap (0.5% * brake)
  {
    const d = tmp(); let price = 100, clock = 1700000000000; const pe = mk(d, () => price, () => clock);
    let rej = null; try { await pe.open({ market: 'tw', symbol: '2330.TW', interval: '1d', side: 'long', qty: 500, stopLoss: 95 }); } catch (e) { rej = e; }
    let s = await pe.snapshot();
    check('per-trade risk over 0.5% rejected', rej && rej.status === 400 && /風控拒絕/.test(rej.message) && /每筆風險/.test(rej.message) && s.positions.length === 0, rej && rej.message);
    // dd 5-10% => brake 0.5 reduces allowed risk
    await pe.open({ market: 'tw', symbol: '2330.TW', interval: '1d', side: 'long', qty: 900 });
    clock += 24 * 3600 * 1000; price = 94; s = await pe.snapshot();
    check('drawdown 5-10% -> brake 0.5', Math.abs(s.risk.drawdownPct - 5.4) < 0.01 && s.risk.brakeScale === 0.5 && s.risk.tripped === false, JSON.stringify(s.risk));
    rej = null; try { await pe.open({ market: 'tw', symbol: '2330.TW', interval: '1d', side: 'long', qty: 60, stopLoss: 90 }); } catch (e) { rej = e; }
    check('brake halves allowed risk (60*4=240 > 94,600*0.5%*0.5=236.5) rejected', rej && rej.status === 400 && /風控拒絕/.test(rej.message) && /回撤煞車 0\.5/.test(rej.message), rej && rej.message);
    clock += 24 * 3600 * 1000; price = 88.8; s = await pe.snapshot();
    check('drawdown 10-15% -> brake 0.25', s.risk.drawdownPct >= 10 && s.risk.drawdownPct < 15 && s.risk.brakeScale === 0.25 && s.risk.tripped === false, JSON.stringify(s.risk));
    clock += 24 * 3600 * 1000; price = 83.3; s = await pe.snapshot();
    check('drawdown >= 15% -> brake 0 tripped', s.risk.drawdownPct >= 15 && s.risk.brakeScale === 0 && s.risk.tripped === true && /回撤/.test(s.risk.tripReason || ''), JSON.stringify(s.risk));
    rej = null; try { await pe.open({ market: 'tw', symbol: '2330.TW', interval: '1d', side: 'long', qty: 1 }); } catch (e) { rej = e; }
    check('tripped blocks new orders', rej && rej.status === 400 && /風控拒絕/.test(rej.message) && /熔斷/.test(rej.message), rej && rej.message);
  }
  // D. daily loss cap -2% + next day reset
  {
    const d = tmp(); let price = 100, clock = Date.UTC(2026, 11, 21, 3, 0, 0); const pe = mk(d, () => price, () => clock);
    await pe.open({ market: 'tw', symbol: '2330.TW', interval: '1d', side: 'long', qty: 900 });
    clock += 10000; price = 97.7; let s = await pe.snapshot();
    check('daily loss <= -2% trips kill switch', s.risk.dayPnlPct <= -2 && s.risk.tripped === true && /當日虧損/.test(s.risk.tripReason || '') && s.risk.dayPnlPct > -5, JSON.stringify(s.risk));
    let rej = null; try { await pe.open({ market: 'tw', symbol: '2330.TW', interval: '1d', side: 'long', qty: 1 }); } catch (e) { rej = e; }
    check('daily-loss trip blocks new orders', rej && rej.status === 400 && /風控拒絕/.test(rej.message) && /當日虧損/.test(rej.message), rej && rej.message);
    clock += 24 * 3600 * 1000; s = await pe.snapshot();
    check('next day resets day baseline and un-trips', s.risk.dayPnlPct === 0 && s.risk.tripped === false && s.risk.day === undefined || (s.risk.dayPnlPct === 0 && s.risk.tripped === false), JSON.stringify(s.risk));
  }
  // E. fat finger: order > 3x recent average notional
  {
    const d = tmp(); let price = 100, clock = 1700000000000; const pe = mk(d, () => price, () => clock);
    for (let i = 0; i < 3; i++) await pe.open({ market: 'tw', symbol: '2330.TW', interval: '1d', side: 'long', qty: 1 });
    let rej = null; try { await pe.open({ market: 'tw', symbol: '2330.TW', interval: '1d', side: 'long', qty: 10 }); } catch (e) { rej = e; }
    check('fat finger 3x rejected', rej && rej.status === 400 && /風控拒絕/.test(rej.message) && /胖手指/.test(rej.message), rej && rej.message);
    await pe.open({ market: 'tw', symbol: '2330.TW', interval: '1d', side: 'long', qty: 2 });
    let s = await pe.snapshot();
    check('order within 3x average accepted', s.positions.length === 4, 'positions=' + s.positions.length);
  }
  // F. reset clears risk state
  {
    const d = tmp(); let price = 100, clock = 1700000000000; const pe = mk(d, () => price, () => clock);
    await pe.open({ market: 'tw', symbol: '2330.TW', interval: '1d', side: 'long', qty: 100 });
    clock += 10000; price = 80; let s = await pe.snapshot();
    const wasTripped = s.risk.tripped;
    await pe.reset({ initialCash: 50000 }); s = await pe.snapshot();
    check('reset clears risk state', wasTripped === true && s.risk.peakEquity === 50000 && s.risk.drawdownPct === 0 && s.risk.dayPnlPct === 0 && s.risk.brakeScale === 1 && s.risk.tripped === false, JSON.stringify(s.risk));
  }
} catch (e) { console.log('ERR', e && e.stack || e); out.push(['FAIL', 'exception', String(e)]); }
finally { for (const d of dirs) { try { rmSync(d, { recursive: true, force: true }); } catch {} } }
console.log('SUMMARY', out.filter(x => x[0] === 'PASS').length + '/' + out.length);
process.exit(out.some(x => x[0] === 'FAIL') ? 1 : 0);
