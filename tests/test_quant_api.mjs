import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const ROOT = process.env.TW_ROOT || process.cwd();
const NODE = process.env.TW_NODE || process.execPath, PORT = 43886, base = 'http://127.0.0.1:' + PORT;
const dataDir = mkdtempSync(join(tmpdir(), 'tw-quant-api-'));
const out = []; const check = (n, c, i = '') => { out.push([c ? 'PASS' : 'FAIL', n, i]); console.log((c ? 'PASS ' : 'FAIL ') + n + (i ? ' | ' + i : '')); };
const today = new Date().toISOString().slice(0, 10);
writeFileSync(join(dataDir, 'paper.json'), JSON.stringify({
  initialCash: 100000, cash: 99988, realizedPnl: -12, positions: [], orders: [], equityHistory: [],
  trades: [
    { action: 'open', at: today + 'T01:00:00.000Z', symbol: '2330.TW', side: 'long', qty: 1, price: 1000 },
    { action: 'close', closedAt: today + 'T02:00:00.000Z', at: today + 'T02:00:00.000Z', symbol: '2330.TW', side: 'long', qty: 1, price: 988, entryPrice: 1000, exitPrice: 988, realizedPnl: -12, reason: 'stop-loss', expectedFill: 988, actualFill: 988, costs: 0, worstPointR: -1.2, bestPointR: 0.3, pnlR: -1.2, ruleFollowed: true }
  ]
}), 'utf8');
let child;
async function call(method, path, body) {
  const opt = { method, headers: { Accept: 'application/json', Origin: base } };
  if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
  const r = await fetch(base + path, opt); let d = {}; try { d = await r.json(); } catch {}
  return { status: r.status, data: d };
}
try {
  child = spawn(NODE, ['server.mjs', '--port', String(PORT)], { cwd: ROOT, env: { ...process.env, TREND_WORKBENCH_DATA: dataDir }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let serr = ''; child.stderr.on('data', d => serr += d.toString());
  let health; for (let i = 0; i < 40; i++) { try { const r = await fetch(base + '/health'); if (r.ok) { health = await r.json(); break; } } catch {} await delay(300); }
  check('server up', !!health, serr.slice(0, 120));
  let r = await call('GET', '/api/quant/rules');
  check('GET /api/quant/rules', r.status === 200 && Array.isArray(r.data.rules) && r.data.rules.length === 4 && r.data.rules[0].id === 'trend50' && !!r.data.note, JSON.stringify(r.data).slice(0, 160));
  r = await call('GET', '/api/quant/trials');
  check('GET /api/quant/trials empty', r.status === 200 && r.data.count === 0 && Array.isArray(r.data.rows) && r.data.rows.length === 0, JSON.stringify(r.data).slice(0, 80));
  r = await call('GET', '/api/quant/autopsy?date=' + today);
  check('GET /api/quant/autopsy today', r.status === 200 && r.data.count === 1 && /交易 2330\.TW 做多/.test(r.data.markdown) && /虧損 1\.20 倍風險/.test(r.data.markdown) && r.data.sumRealizedPnl === -12, JSON.stringify({ c: r.data.count, s: r.data.sumRealizedPnl }));
  r = await call('GET', '/api/quant/autopsy?date=2000-01-01');
  check('GET /api/quant/autopsy empty day', r.status === 200 && r.data.count === 0 && /今日沒有平倉交易/.test(r.data.markdown));
  r = await call('POST', '/api/quant/backtest', { market: 'tw', symbol: '2330.TW', interval: '1d', rule: 'nope' });
  check('POST backtest unknown rule -> 400', r.status === 400 && /未知策略/.test(r.data.error || ''), JSON.stringify(r.data).slice(0, 120));
  r = await call('POST', '/api/quant/backtest', { market: 'tw', symbol: '', interval: '1d', rule: 'trend50' });
  check('POST backtest missing symbol -> 400', r.status === 400 && /代碼/.test(r.data.error || ''), JSON.stringify(r.data).slice(0, 120));
  r = await call('POST', '/api/quant/promote', { market: 'tw', symbol: '2330.TW', interval: '1d', champion: 'trend50', challenger: 'trend50' });
  check('POST promote same strategy -> 400', r.status === 400 && /不同/.test(r.data.error || ''), JSON.stringify(r.data).slice(0, 120));
  r = await call('POST', '/api/quant/backtest', { market: 'zzz', symbol: 'X', interval: '1d', rule: 'trend50' });
  check('POST backtest invalid market -> 400', r.status === 400, r.status + ' ' + JSON.stringify(r.data).slice(0, 100));
  r = await call('GET', '/api/quant/nope');
  check('unknown quant endpoint -> 404', r.status === 404, 'status ' + r.status);
  const noOrigin = await fetch(base + '/api/quant/backtest', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  check('quant POST without Origin -> 403', noOrigin.status === 403, 'status ' + noOrigin.status);
  const badCt = await fetch(base + '/api/quant/backtest', { method: 'POST', headers: { Origin: base, 'Content-Type': 'text/plain' }, body: '{}' });
  check('quant POST text/plain -> 415', badCt.status === 415, 'status ' + badCt.status);
  r = await call('GET', '/api/paper');
  check('paper snapshot exposes risk block', r.status === 200 && r.data.risk && r.data.risk.riskPerTradePct === 0.5 && r.data.risk.tripped === false, JSON.stringify(r.data.risk || {}).slice(0, 140));
  r = await call('POST', '/api/paper/order', { market: 'tw', symbol: '2330.TW', name: '台積電', interval: '1d', side: 'long', type: 'market', qty: 1, stopLoss: 1 });
  check('paper order blocked by risk gate via API', r.status === 400 && /風控拒絕/.test(r.data.error || ''), r.status + ' ' + JSON.stringify(r.data).slice(0, 140));
} catch (e) { console.log('ERR', e && e.stack || e); out.push(['FAIL', 'exception', String(e)]); }
finally { if (child?.pid) try { spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {} try { rmSync(dataDir, { recursive: true, force: true }); } catch {} }
const fails = out.filter(x => x[0] === 'FAIL'); console.log('SUMMARY pass=' + (out.length - fails.length) + ' fail=' + fails.length);
process.exit(fails.length ? 1 : 0);
