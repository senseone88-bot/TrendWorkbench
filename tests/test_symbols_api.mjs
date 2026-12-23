import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CACHE_SCHEMA } from '../symbols.mjs';
const ROOT = process.env.TW_ROOT || process.cwd();
const NODE = process.env.TW_NODE || process.execPath, PORT = 43893, base = 'http://127.0.0.1:' + PORT;
const dataDir = mkdtempSync(join(tmpdir(), 'tw-symbols-api-'));
const out = []; const check = (n, c, i = '') => { out.push([c ? 'PASS' : 'FAIL', n, i]); console.log((c ? 'PASS ' : 'FAIL ') + n + (i ? ' | ' + i : '')); };
let child;
async function get(path) { const r = await fetch(base + path); let d = {}; try { d = await r.json(); } catch {} return { status: r.status, data: d }; }
try {
  child = spawn(NODE, ['server.mjs', '--port', String(PORT)], { cwd: ROOT, env: { ...process.env, TREND_WORKBENCH_DATA: dataDir }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let err = ''; child.stderr.on('data', d => err += d.toString());
  let health; for (let i = 0; i < 40; i++) { try { const r = await fetch(base + '/health'); if (r.ok) { health = await r.json(); break; } } catch {} await delay(300); }
  check('server up', !!health, err.slice(0, 120));
  // 預先寫入舊格式快取（無 schema、含權證）→ 必須立即失效並重新抓取
  const staleCache = { market: 'tw', label: '台股（上市＋上櫃）', source: '舊快取', updatedAt: Date.now(), symbols: [{ symbol: '700001.TWO', name: '舊權證購01', exchange: 'TPEx' }] };
  writeFileSync(join(dataDir, 'symbols-tw.json'), JSON.stringify(staleCache), 'utf8');
  let r = await get('/api/symbols?market=tw');
  const tw = r.data.symbols || [];
  check('GET /api/symbols?market=tw full list', r.status === 200 && tw.length > 2000 && tw.length < 4000 && /證交所|櫃買/.test(r.data.source || ''), 'n=' + tw.length + ' source=' + r.data.source);
  check('stale cache (no schema, contains warrants) is discarded and refetched', r.data.cached === false && !tw.find(x => x.symbol === '700001.TWO'), 'cached=' + r.data.cached);
  const has2330 = tw.find(x => x.symbol === '2330.TW'), hasOtc = tw.find(x => x.symbol === '6488.TWO');
  check('tw list contains 2330.TW (上市) and 6488.TWO (上櫃)', !!has2330 && !!hasOtc && /台積電/.test(has2330.name || '') && /環球晶/.test(hasOtc.name || ''), JSON.stringify({ a: has2330, b: hasOtc }).slice(0, 200));
  check('tw symbols all end with .TW/.TWO', tw.every(x => /\.(TW|TWO)$/.test(x.symbol)), 'bad=' + tw.filter(x => !/\.(TW|TWO)$/.test(x.symbol)).length);
  // 權證移除驗證
  const twWarrantCode = tw.filter(x => /^7\d{5}$/.test(String(x.symbol || '').replace(/\.(TW|TWO)$/, '')));
  check('tw list has no warrant codes (7xxxxx)', twWarrantCode.length === 0, 'count=' + twWarrantCode.length + ' sample=' + JSON.stringify(twWarrantCode.slice(0, 3)));
  const twWarrantName = tw.filter(x => /[購賣]\d{1,2}$|[牛熊]$/.test(String(x.name || '').trim()));
  check('tw list has no warrant names (購NN/賣NN/牛/熊)', twWarrantName.length === 0, 'count=' + twWarrantName.length + ' sample=' + JSON.stringify(twWarrantName.slice(0, 3)));
  const twHasEtf = tw.find(x => x.symbol === '0050.TW');
  check('tw list keeps ETFs (0050.TW)', !!twHasEtf, JSON.stringify(twHasEtf || null));
  check('tw cache file written', existsSync(join(dataDir, 'symbols-tw.json')), 'dataDir=' + dataDir);
  const cacheRaw = JSON.parse(readFileSync(join(dataDir, 'symbols-tw.json'), 'utf8'));
  check('tw cache file carries current schema', cacheRaw.schema === CACHE_SCHEMA, 'schema=' + cacheRaw.schema + ' expect=' + CACHE_SCHEMA + ' n=' + (cacheRaw.symbols || []).length);
  r = await get('/api/symbols?market=tw');
  check('second call served from cache', r.status === 200 && r.data.cached === true && (r.data.symbols || []).length === tw.length, 'cached=' + r.data.cached);
  r = await get('/api/symbols?market=us');
  const us = r.data.symbols || [];
  check('GET /api/symbols?market=us full list', r.status === 200 && us.length > 3000 && !!us.find(x => x.symbol === 'AAPL'), 'n=' + us.length);
  check('us symbols plain tickers', us.every(x => /^[A-Z][A-Z0-9.-]{0,9}$/.test(x.symbol)), 'bad=' + us.filter(x => !/^[A-Z][A-Z0-9.-]{0,9}$/.test(x.symbol)).length);
  const usWarrant = us.filter(x => /Warrant|Preferred|\bUnits?\b|\bRights?\b/i.test(String(x.name || '')));
  check('us list has no warrants/units/preferred/rights', usWarrant.length === 0, 'count=' + usWarrant.length + ' sample=' + JSON.stringify(usWarrant.slice(0, 3)));
  r = await get('/api/symbols?market=crypto');
  const cr = r.data.symbols || [];
  check('GET /api/symbols?market=crypto full list', r.status === 200 && cr.length > 200 && !!cr.find(x => x.symbol === 'BTCUSDT'), 'n=' + cr.length);
  check('crypto symbols end with USDT', cr.every(x => x.symbol.endsWith('USDT')), 'bad=' + cr.filter(x => !x.symbol.endsWith('USDT')).length);
  r = await get('/api/symbols?market=fx');
  check('market without full source -> 400 with guidance', r.status === 400 && /完整清單/.test(r.data.error || ''), r.status + ' ' + JSON.stringify(r.data).slice(0, 120));
  r = await get('/api/symbols?market=zzz');
  check('invalid market -> 400', r.status === 400, 'status ' + r.status);
  const post = await fetch(base + '/api/symbols?market=tw', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: '{}' });
  check('POST /api/symbols rejected 405', post.status === 405, 'status ' + post.status);
} catch (e) { console.log('ERR', e && e.stack || e); out.push(['FAIL', 'exception', String(e)]); }
finally { if (child?.pid) try { spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {} try { rmSync(dataDir, { recursive: true, force: true }); } catch {} }
const fails = out.filter(x => x[0] === 'FAIL'); console.log('SUMMARY pass=' + (out.length - fails.length) + ' fail=' + fails.length);
process.exit(fails.length ? 1 : 0);
