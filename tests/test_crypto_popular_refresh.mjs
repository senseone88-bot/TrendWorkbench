#!/usr/bin/env node
/**
 * 「常用標的」加密幣市值排名的守門測試。
 * ------------------------------------------------------------
 * 驗的是三件事：
 *   1. config/crypto-popular.json 格式正確（schema／順序／無重複／有更新時間）
 *   2. 伺服器的 /api/symbols?market=crypto 真的把這份排名回傳出去
 *   3. 排名裡的每一個幣都真的有 Binance USDT 交易對（不能有買不到的幣混在前面）
 * 另外確認更新器 --dry-run 不會動到檔案。
 */
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = process.env.TW_ROOT || resolve(HERE, '..');
const NODE = process.env.TW_NODE || process.execPath;
const POPULAR_FILE = join(ROOT, 'config', 'crypto-popular.json');
const REFRESH = join(ROOT, 'tools', 'refresh_crypto_popular.mjs');
const PORT = 43951, base = 'http://127.0.0.1:' + PORT;

const out = [];
const check = (n, c, i = '') => { out.push([c ? 'PASS' : 'FAIL', n, i]); console.log((c ? 'PASS ' : 'FAIL ') + n + (i ? ' | ' + i : '')); };

const dataDir = mkdtempSync(join(tmpdir(), 'crypto-rank-'));
let server;
try {
  // ---- 1. 排名檔格式 ----
  let file = null;
  try { file = JSON.parse(readFileSync(POPULAR_FILE, 'utf8')); } catch (e) { file = null; }
  check('config/crypto-popular.json exists and is valid JSON', !!file);
  check('ranking file has the expected schema version', !!file && file.schema === 1, 'schema=' + (file && file.schema));
  check('ranking file has a non-empty order array', !!file && Array.isArray(file.order) && file.order.length >= 20, 'n=' + (file && file.order && file.order.length));
  const order = (file && file.order) || [];
  const badFmt = order.filter((s) => !/^[A-Z0-9]{2,20}$/.test(String(s)));
  check('every ranking entry is a plain uppercase symbol', badFmt.length === 0, 'bad=' + badFmt.slice(0, 5).join(','));
  check('ranking has no duplicate entries', new Set(order).size === order.length, 'n=' + order.length);
  check('ranking contains BTC and ETH', order.includes('BTC') && order.includes('ETH'));
  check('ranking has a parseable updatedAt', !!file && !isNaN(Date.parse(file.updatedAt)), 'updatedAt=' + (file && file.updatedAt));
  check('ranking records its data source', !!file && typeof file.source === 'string' && file.source.length > 0, 'source=' + (file && file.source));

  // ---- 2. 伺服器有把排名回傳出去 ----
  server = spawn(NODE, ['server.mjs', '--port', String(PORT)], { cwd: ROOT, env: { ...process.env, TREND_WORKBENCH_DATA: dataDir }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let se = ''; server.stderr.on('data', d => se += d.toString());
  let health = null;
  for (let i = 0; i < 60; i++) { try { const r = await fetch(base + '/health'); if (r.ok) { health = await r.json(); break; } } catch {} await delay(300); }
  check('isolated server is up', !!health, se.slice(0, 120));

  const res = await (await fetch(base + '/api/symbols?market=crypto')).json();
  const popular = res && Array.isArray(res.popular) ? res.popular : null;
  check('GET /api/symbols?market=crypto returns the popular ranking', !!popular && popular.length === order.length && popular.join(',') === order.join(','), 'n=' + (popular ? popular.length : 0));
  check('ranking returned by the API starts with BTC', !!popular && popular[0] === 'BTC', 'first=' + (popular && popular[0]));

  // ---- 3. 排名裡的幣都真的有交易對 ----
  const pairs = new Set(((res && res.symbols) || []).map((s) => s.symbol));
  const dead = popular ? popular.filter((b) => !pairs.has(b + 'USDT')) : ['no-ranking'];
  check('every ranked coin has a tradable USDT pair', dead.length === 0, 'dead=' + dead.slice(0, 6).join(','));

  // ---- 3b. 完整清單依市值名次排序（獨立圖表下拉／瀏覽清單、加密辦公室幣種下拉都吃這份順序）----
  const listSyms = ((res && res.symbols) || []).map((s) => String(s.symbol || ''));
  const rankedWant = (popular || []).filter((b) => pairs.has(b + 'USDT')).map((b) => b + 'USDT');
  const front = listSyms.slice(0, rankedWant.length);
  check('full list puts ranked coins first, in market-cap order', rankedWant.length > 0 && front.join(',') === rankedWant.join(','), 'ranked=' + rankedWant.length + ' first=' + listSyms[0]);
  const tail = listSyms.slice(rankedWant.length);
  check('unranked coins stay after the ranking, in alphabetical order', tail.join(',') === tail.slice().sort((a, b) => a.localeCompare(b)).join(','), 'tail=' + tail.length + ' head=' + tail.slice(0, 4).join(','));
  check('full list keeps every symbol and has no duplicates', listSyms.length === pairs.size && new Set(listSyms).size === listSyms.length, 'n=' + listSyms.length);

  // ---- 4. --dry-run 不會動到檔案 ----
  const before = readFileSync(POPULAR_FILE, 'utf8');
  const dry = spawnSync(NODE, [REFRESH, '--dry-run'], { encoding: 'utf8', cwd: ROOT, timeout: 120000 });
  const after = readFileSync(POPULAR_FILE, 'utf8');
  check('--dry-run never rewrites the ranking file', before === after, 'exit=' + dry.status);
  check('refresh tool reports its result', /crypto-popular/.test((dry.stdout || '') + (dry.stderr || '')));
} catch (e) {
  console.log('TEST ERROR', e && e.stack || e);
  out.push(['FAIL', 'exception', String(e)]);
} finally {
  if (server && server.pid) { try { spawnSync('taskkill', ['/PID', String(server.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {} }
  try { rmSync(dataDir, { recursive: true, force: true }); } catch {}
}

const fails = out.filter((x) => x[0] === 'FAIL');
console.log('SUMMARY pass=' + (out.length - fails.length) + ' fail=' + fails.length);
process.exit(fails.length ? 1 : 0);
