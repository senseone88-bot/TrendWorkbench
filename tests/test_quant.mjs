import { mkdtempSync, rmSync, writeFileSync, readFileSync, appendFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const base = '..' + '/';
const Q = await import(base + 'quant.mjs');
const out = []; const check = (n, c, i = '') => { out.push([c ? 'PASS' : 'FAIL', n, i]); console.log((c ? 'PASS ' : 'FAIL ') + n + (i ? ' | ' + i : '')); };
const dirs = []; const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'tw-quant-')); dirs.push(d); return d; };

try {
  // 1. normPpf
  check('normPpf(0.975) ≈ 1.959964', Math.abs(Q.normPpf(0.975) - 1.959964) < 2e-3, String(Q.normPpf(0.975)));
  check('normPpf(0.5) ≈ 0', Math.abs(Q.normPpf(0.5)) < 1e-9, String(Q.normPpf(0.5)));
  check('normPpf monotonic', Q.normPpf(0.01) < Q.normPpf(0.5) && Q.normPpf(0.5) < Q.normPpf(0.99) && Q.normPpf(0.01) < 0);
  // 2. luckBar
  let lb0 = Q.luckBar(0), lb1 = Q.luckBar(1), lb2 = Q.luckBar(2), lb5 = Q.luckBar(5), lb100 = Q.luckBar(100), lb1000 = Q.luckBar(1000);
  check('luckBar <2 trials = 0', lb0 === 0 && lb1 === 0, JSON.stringify([lb0, lb1]));
  check('luckBar rises with trials', lb2 > 0 && lb5 > lb2 && lb100 > lb5 && lb1000 > lb100, JSON.stringify([lb2, lb5, lb100, lb1000]));
  check('luckBar(1000) > 3', lb1000 > 3, lb1000.toFixed(3));
  // 3. backtest no peeking + costs
  let bt = Q.backtest([100, 110, 121], [1, 1, 1], 0);
  check('backtest shifts signal by one bar (no peeking)', bt.pos[0] === 0 && bt.pos[1] === 1 && bt.pos[2] === 1 && Math.abs(bt.pnl[1] - 0.1) < 1e-12 && Math.abs(bt.pnl[2] - 0.1) < 1e-12, JSON.stringify(bt));
  bt = Q.backtest([100, 100, 110], [0, 1, 0], 0);
  check('signal at bar i only earns from bar i+1', bt.pos[2] === 1 && bt.pnl[1] === 0 && Math.abs(bt.pnl[2] - 0.1) < 1e-12, JSON.stringify(bt.pnl));
  bt = Q.backtest([100, 110], [1, 1], 10);
  check('fee charged on position change', Math.abs(bt.pnl[1] - (0.1 - 0.001)) < 1e-12, String(bt.pnl[1]));
  // 4. tstat / maxDrawdown
  check('tstat constant series -> 0', Q.tstat([0.01, 0.01, 0.01, 0.01]) === 0);
  const pnlT = [0.02, -0.01, 0.03, 0.01, 0.02];
  const mean = pnlT.reduce((a, b) => a + b, 0) / pnlT.length;
  const sd = Math.sqrt(pnlT.reduce((a, b) => a + (b - mean) * (b - mean), 0) / (pnlT.length - 1));
  check('tstat formula', Math.abs(Q.tstat(pnlT) - mean / sd * Math.sqrt(pnlT.length)) < 1e-9, String(Q.tstat(pnlT)));
  check('maxDrawdown 10%', Math.abs(Q.maxDrawdown([-0.1, 0.05]) - 0.1) < 1e-12, String(Q.maxDrawdown([-0.1, 0.05])));
  check('maxDrawdown 20%', Math.abs(Q.maxDrawdown([0.1, -0.2]) - 0.2) < 1e-12, String(Q.maxDrawdown([0.1, -0.2])));
  // 5. verdict
  const goodPnl = Array.from({ length: 100 }, (_, i) => i % 2 ? 0.009 : 0.011);
  const goodPos = Array.from({ length: 100 }, (_, i) => i % 2);
  let v = Q.verdict(goodPnl, goodPos, 1, 30, 0);
  check('verdict PASS when t>bar and trades>=min', v.pass === true && v.t > 3 && v.trades === 99 && v.bar === 3, JSON.stringify(v));
  v = Q.verdict(goodPnl, goodPos, 1, 500, 0);
  check('verdict REJECT when trades < minTrades', v.pass === false && v.minTrades === 500, JSON.stringify(v));
  const midPnl = Array.from({ length: 100 }, (_, i) => i % 2 ? -0.0067 : 0.0133);
  const vLow = Q.verdict(midPnl, goodPos, 1, 1, 0), vHigh = Q.verdict(midPnl, goodPos, 2000, 1, 0);
  check('verdict threshold rises with trials', vLow.pass === true && vHigh.pass === false && vHigh.bar > 3 && vLow.t > 3 && vLow.t === vHigh.t, JSON.stringify({ low: vLow, high: vHigh }));
  // 6. service with synthetic data
  const synthCandles = (n) => {
    let x = 12345, p = 100; const rnd = () => { x = (x * 1103515245 + 12345) % 2147483648; return x / 2147483648; };
    const arr = [];
    for (let i = 0; i < n; i++) { p = p * (1 + 0.0006 + (rnd() - 0.5) * 0.02 + Math.sin(i / 9) * 0.004); arr.push({ time: 1700000000 + i * 3600, close: Number(p.toFixed(4)) }); }
    return arr;
  };
  const candles = synthCandles(400);
  const svc = Q.createQuantService({ dataDir: tmp(), getCandles: async (m, s, iv, limit) => ({ candles: candles.slice(-limit), instrument: { name: 'TEST' } }), normalizeSymbol: (m, s) => s.toUpperCase(), parseMarket: (m) => m, now: () => 1798000000000 });
  check('rules list has 4 strategies', svc.rules().rules.length === 4 && svc.rules().rules.some(r => r.id === 'trend50') && svc.rules().rules.every(r => r.desc && r.name));
  const r1 = await svc.backtest({ market: 'crypto', symbol: 'testusdt', interval: '1h', rule: 'trend50', feeBps: 10, minTrades: 1, examPct: 30 });
  check('backtest result shape', r1.bars === 400 && r1.examBars === 120 && r1.symbol === 'TESTUSDT' && r1.trials === 1 && r1.trialNo === 1 && (r1.verdict === 'PASS' || r1.verdict === 'REJECT') && Number.isFinite(r1.exam.t) && r1.exam.bar >= 3 && Number.isFinite(r1.practice.t), JSON.stringify(r1).slice(0, 320));
  const r2 = await svc.backtest({ market: 'crypto', symbol: 'TESTUSDT', interval: '1h', rule: 'snapback24', feeBps: 5, minTrades: 1, examPct: 20 });
  check('second backtest increments trials + exam slice', r2.trials === 2 && r2.trialNo === 2 && r2.examBars === 80, JSON.stringify({ trials: r2.trials, examBars: r2.examBars }));
  const tr = await svc.trials();
  check('trial log persisted with 2 rows newest first', tr.count === 2 && tr.rows.length === 2 && String(tr.rows[0].trial) === '2' && String(tr.rows[1].trial) === '1' && tr.rows[0].timestamp_utc === new Date(1798000000000).toISOString().replace(/\.\d{3}Z$/, 'Z'), JSON.stringify(tr.rows[0]).slice(0, 200));
  const trialFile = join(dirs[dirs.length - 1], 'trials.csv');
  const csvText = readFileSync(trialFile, 'utf8');
  check('trials.csv header exact', csvText.startsWith('trial,timestamp_utc,idea,area,by,verdict,notes\n') && csvText.trim().split('\n').length === 3, csvText.split('\n')[0]);
  appendFileSync(trialFile, '3,2026-12-23T01:00:00Z,"a,b ""q""",new ideas,quant,PENDING,\n', 'utf8');
  const tr2 = await svc.trials();
  check('trials.csv quoted field parsed', tr2.count === 3 && tr2.rows[0].idea === 'a,b "q"', JSON.stringify(tr2.rows[0]));
  let bad = null; try { await svc.backtest({ market: 'crypto', symbol: 'X', interval: '1h', rule: 'nope' }); } catch (e) { bad = e; }
  check('unknown rule rejected 400', bad && bad.status === 400 && /未知策略/.test(bad.message), bad && bad.message);
  bad = null; try { await svc.promote({ market: 'crypto', symbol: 'TESTUSDT', interval: '1h', champion: 'trend50', challenger: 'trend50' }); } catch (e) { bad = e; }
  check('promote same strategy rejected 400', bad && bad.status === 400 && /不同/.test(bad.message), bad && bad.message);
  const pr = await svc.promote({ market: 'crypto', symbol: 'TESTUSDT', interval: '1h', champion: 'trend50', challenger: 'trend20', feeBps: 10, minTrades: 1, examPct: 30 });
  check('promote returns 3 checks & consistent verdict', pr.checks.length === 3 && pr.promoted === pr.checks.every(c => c.pass) && (pr.promoted ? pr.result === 'PROMOTED' : pr.result === 'REJECTED') && Number.isFinite(pr.t_challenger) && Number.isFinite(pr.t_gain_vs_champion) && pr.dd_challenger >= 0 && pr.dd_champion >= 0, JSON.stringify({ checks: pr.checks.map(c => c.pass), t: pr.t_challenger, bar: pr.luck_bar, tg: pr.t_gain_vs_champion }).slice(0, 260));
  const prHigh = await svc.promote({ market: 'crypto', symbol: 'TESTUSDT', interval: '1h', champion: 'trend50', challenger: 'trend20', minTrades: 1, examPct: 30, trials: 2000 });
  check('promote trials param raises luck bar', prHigh.luck_bar > 3 && prHigh.trials === 2000, 'bar=' + prHigh.luck_bar);
  // short data
  const shortSvc = Q.createQuantService({ dataDir: tmp(), getCandles: async () => ({ candles: synthCandles(50) }), normalizeSymbol: (m, s) => s.toUpperCase(), parseMarket: (m) => m, now: () => 1798000000000 });
  bad = null; try { await shortSvc.backtest({ market: 'crypto', symbol: 'X', interval: '1h', rule: 'trend50' }); } catch (e) { bad = e; }
  check('insufficient bars rejected 400', bad && bad.status === 400 && /資料不足/.test(bad.message), bad && bad.message);
  // 7. autopsy
  const adir = tmp();
  writeFileSync(join(adir, 'paper.json'), JSON.stringify({
    initialCash: 100000, cash: 99000, realizedPnl: -12, positions: [], orders: [], equityHistory: [],
    trades: [
      { action: 'open', at: '2026-12-21T09:00:00.000Z', symbol: 'BTCUSDT', side: 'long' },
      { action: 'close', closedAt: '2026-12-21T10:00:00.000Z', at: '2026-12-21T10:00:00.000Z', symbol: 'BTCUSDT', side: 'long', qty: 1, price: 1001, entryPrice: 1000, exitPrice: 1001, realizedPnl: -12, reason: 'stop-loss', expectedFill: 1000, actualFill: 1001, slippagePct: 0, costs: 0, worstPointR: -1.2, bestPointR: 0.4, pnlR: -1.2, volAtEntry: null, fundingPctRank: null, ruleFollowed: true },
      { action: 'close', closedAt: '2026-12-20T10:00:00.000Z', symbol: 'ETHUSDT', side: 'short', realizedPnl: 5, pnlR: 0.5 }
    ]
  }));
  const asvc = Q.createQuantService({ dataDir: adir, getCandles: async () => ({ candles: [] }), normalizeSymbol: (m, s) => s.toUpperCase(), parseMarket: (m) => m, now: () => 1798000000000 });
  const au = await asvc.autopsy({ date: '2026-12-21' });
  check('autopsy filters by date and counts closes', au.date === '2026-12-21' && au.count === 1 && au.sumRealizedPnl === -12 && au.avgPnlR === -1.2, JSON.stringify({ c: au.count, s: au.sumRealizedPnl, r: au.avgPnlR }));
  check('autopsy markdown contains key lines', /# 當日復盤 2026-12-21/.test(au.markdown) && /交易 BTCUSDT 做多 · 虧損 1\.20 倍風險（R）/.test(au.markdown) && /滑價 0\.10%/.test(au.markdown) && /最差 -1\.20R · 最佳 \+0\.40R/.test(au.markdown) && /規則 遵守/.test(au.markdown) && /課題 </.test(au.markdown), au.markdown.slice(0, 280));
  const auEmpty = await asvc.autopsy({ date: '2026-12-22' });
  check('autopsy empty day', auEmpty.count === 0 && /今日沒有平倉交易/.test(auEmpty.markdown), auEmpty.markdown);
  const auFallback = await asvc.autopsy({ date: 'bad-date' });
  check('autopsy invalid date falls back to today', /^\d{4}-\d{2}-\d{2}$/.test(auFallback.date) && auFallback.count === 0, auFallback.date);
  const missingSvc = Q.createQuantService({ dataDir: tmp(), getCandles: async () => ({ candles: [] }), normalizeSymbol: (m, s) => s.toUpperCase(), parseMarket: (m) => m, now: () => 1798000000000 });
  const auNone = await missingSvc.autopsy({ date: '2026-12-21' });
  check('autopsy without paper.json returns empty report', auNone.count === 0 && /今日沒有平倉交易/.test(auNone.markdown));
} catch (e) { console.log('ERR', e && e.stack || e); out.push(['FAIL', 'exception', String(e)]); }
finally { for (const d of dirs) { try { rmSync(d, { recursive: true, force: true }); } catch {} } }
console.log('SUMMARY', out.filter(x => x[0] === 'PASS').length + '/' + out.length);
process.exit(out.some(x => x[0] === 'FAIL') ? 1 : 0);
