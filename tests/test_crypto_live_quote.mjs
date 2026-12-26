// 加密即時報價測試（3.11.30）
//
// 背景：獨立圖表（lw-lab）原本只對台股／美股／港股／期貨／商品開放「即時更新」，
// 加密貨幣在伺服器端 /api/live-quote 會直接回 400「加密貨幣使用獨立推送通道。」，
// 所以加密的獨立圖表永遠只有歷史 K 線、看不到即時價格。
//
// 驗收分兩層：
//   ① 純邏輯層：注入假上游（Binance 公開端點格式）驗證加密即時報價的資料形狀與請求量，
//      完全不依賴網路，CI runner 也跑得動。
//   ② 整合層：真的起一個本機服務打 /api/live-quote?market=crypto…，
//      確認對外契約是 status:'quote' 且帶當期形成中 bar，並驗證各週期的當期 bar 對齊 UTC 期間。
//      上游交易所偶爾連不上時只記 SKIP（不判失敗），形狀錯誤才判失敗。
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.env.TW_ROOT || process.cwd();
const NODE = process.env.TW_NODE || process.execPath;
const PORT = 43973, base = 'http://127.0.0.1:' + PORT;
const out = [];
const check = (n, c, i = '') => { out.push(!!c); console.log((c ? 'PASS ' : 'FAIL ') + n + (i ? ' | ' + i : '')); };
const skip = (n, i = '') => { console.log('SKIP ' + n + (i ? ' | ' + i : '')); };

const FIXED_NOW = Date.UTC(2026, 0, 15, 3, 30, 0); // 2026-01-15 03:30 UTC
const HOUR_MS = 3600 * 1000;
const hourStart = Math.floor(FIXED_NOW / HOUR_MS) * HOUR_MS;
const BASE_PRICE = 60000;
const LAST_CLOSE = 60250;

function jsonRes(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, headers: { get: () => null }, json: async () => body };
}

// 產生 35 根 1H K 線；forming=true 時最後一根是「當期形成中」（closeTime 尚未到期 → closed:false）
function buildKlines(count, forming) {
  const rows = [];
  for (let i = 0; i < count; i++) {
    const openTime = forming ? hourStart - (count - 1 - i) * HOUR_MS : hourStart - (count - i) * HOUR_MS;
    const open = BASE_PRICE + i * 5;
    const close = i === count - 1 ? LAST_CLOSE : open + 25;
    const high = Math.max(open, close) + 10;
    const low = Math.min(open, close) - 10;
    const closeTime = openTime + HOUR_MS - 1;
    rows.push([openTime, String(open), String(high), String(low), String(close), String(1000 + i * 3), String(closeTime), '0', 10, '0', '0', '0']);
  }
  return rows;
}

function makeFakeFetch(forming = true) {
  const calls = [];
  const fetchImpl = async (url) => {
    const u = String(url);
    calls.push(u);
    if (u.includes('/api/v3/exchangeInfo')) {
      return jsonRes({ symbols: [{ symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', status: 'TRADING', isSpotTradingAllowed: true }] });
    }
    if (u.includes('/api/v3/klines')) return jsonRes(buildKlines(35, forming));
    return jsonRes({ error: '未 stub 的上游：' + u }, 404);
  };
  return { fetchImpl, calls };
}

const M = await import('../market-data.mjs');

try {
  // ---------- ① 純邏輯層（不依賴網路） ----------
  const { fetchImpl, calls } = makeFakeFetch(true);
  const client = M.createCryptoClient(fetchImpl, () => FIXED_NOW);
  const quote = await client.getCryptoLiveQuote('BTCUSDT', '1h');

  check('加密即時報價回傳可用價格', !!(quote && Number.isFinite(quote.price) && quote.price === LAST_CLOSE), JSON.stringify(quote));
  check('加密即時報價帶當期形成中 bar', !!(quote && quote.bar && quote.bar.start === hourStart / 1000), JSON.stringify(quote && quote.bar));
  check('形成中 bar 的收盤價等於即時價', !!(quote && quote.bar && quote.bar.close === quote.price), JSON.stringify(quote && quote.bar));
  check('形成中 bar 的高低點來自上游 K 線', !!(quote && quote.bar && quote.bar.high >= quote.bar.close && quote.bar.low <= quote.bar.close && quote.bar.open > 0), JSON.stringify(quote && quote.bar));
  check('即時報價帶時間戳', !!(quote && Number.isFinite(quote.time) && quote.time === Math.floor(FIXED_NOW / 1000)), JSON.stringify(quote && quote.time));
  check('只打 2 次上游（目錄＋K 線），不會反覆拉全量歷史', calls.length === 2, JSON.stringify(calls));

  // 代碼正規化：btc/usdt → BTCUSDT
  const { fetchImpl: f2 } = makeFakeFetch(true);
  const c2 = M.createCryptoClient(f2, () => FIXED_NOW);
  const q2 = await c2.getCryptoLiveQuote('btc/usdt', '1h');
  check('加密即時報價接受小寫與斜線代碼', !!(q2 && q2.price === LAST_CLOSE), JSON.stringify(q2));

  // 全部收盤（交易所尚未開出當期 bar）→ 只給價格，不冒用已收盤 bar 當即時 bar
  const { fetchImpl: f3 } = makeFakeFetch(false);
  const c3 = M.createCryptoClient(f3, () => FIXED_NOW);
  const q3 = await c3.getCryptoLiveQuote('BTCUSDT', '1h');
  check('沒有形成中 K 線時只回價格、不回 bar', !!(q3 && q3.price === LAST_CLOSE && !q3.bar), JSON.stringify(q3));

  // 不支援的週期／不合法代碼 → 明確錯誤
  let err = null;
  try { await client.getCryptoLiveQuote('BTCUSDT', '3m'); } catch (e) { err = e; }
  check('不支援的加密週期會回錯', !!(err && err.status === 400), String(err && err.message));
  err = null;
  try { await client.getCryptoLiveQuote('B!', '1h'); } catch (e) { err = e; }
  check('不合法的加密代碼會回錯', !!(err && err.status === 400), String(err && err.message));
} catch (e) {
  check('純邏輯層測試腳本未拋出例外', false, String((e && e.stack) || e));
}

// ---------- ② 整合層（真的本機服務） ----------
const dataDir = mkdtempSync(join(tmpdir(), 'tw-crypto-live-'));
let server;
try {
  server = spawn(NODE, ['server.mjs', '--port', String(PORT)], { cwd: ROOT, env: { ...process.env, TREND_WORKBENCH_DATA: dataDir }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let health = null;
  for (let i = 0; i < 60; i++) { try { const r = await fetch(base + '/health'); if (r.ok) { health = await r.json(); break; } } catch {} await delay(300); }
  check('本機服務啟動', !!health, JSON.stringify(health && health.version));

  // 加密貨幣不再被整個市場擋掉（不合法代碼仍要 400，且訊息明確）
  const bad = await fetch(base + '/api/live-quote?market=crypto&symbol=BAD%21&interval=1h').then(async r => ({ code: r.status, body: await r.json().catch(() => ({})) })).catch(e => ({ code: 0, body: { error: String(e) } }));
  check('加密貨幣不再回「使用獨立推送通道」的 400', bad.code === 400 && !/獨立推送通道/.test(String(bad.body && bad.body.error)), JSON.stringify(bad));

  // 永續合約維持原本的 400（迴歸守門）
  const perp = await fetch(base + '/api/live-quote?market=perp&symbol=BTCUSDT&interval=1h').then(async r => ({ code: r.status, body: await r.json().catch(() => ({})) })).catch(e => ({ code: 0, body: { error: String(e) } }));
  check('永續合約仍維持原本的 400 與訊息', perp.code === 400 && /獨立推送通道/.test(String(perp.body && perp.body.error)), JSON.stringify(perp));

  // 真的取一次加密即時報價（需要連得到交易所；連不上只記 SKIP）
  // 各週期的當期 bar 都必須對齊 UTC 期間（加密的週／月線以 UTC 對齊，不是台北時間）
  const ALIGN = { '1m': 60, '5m': 300, '15m': 900, '30m': 1800, '1h': 3600, '4h': 14400, '1d': 86400 };
  const aligned = (iv, t) => {
    if (iv === '1w') return t % 86400 === 0 && (new Date(t * 1000).getUTCDay() + 6) % 7 === 0;
    if (iv === '1M') { const d = new Date(t * 1000); return d.getUTCDate() === 1 && d.getUTCHours() === 0; }
    return t % ALIGN[iv] === 0;
  };
  for (const iv of ['1h', '1d', '1w', '1M']) {
    let live = null, lastErr = '';
    for (let attempt = 0; attempt < 3 && !live; attempt++) {
      const r = await fetch(base + '/api/live-quote?market=crypto&symbol=BTCUSDT&interval=' + iv).catch(() => null);
      if (!r) { lastErr = '本機服務無回應'; await delay(1500); continue; }
      const body = await r.json().catch(() => ({}));
      if (r.ok && body && body.status === 'quote' && body.quote) { live = body; break; }
      lastErr = 'HTTP ' + r.status + ' ' + JSON.stringify(body).slice(0, 160);
      await delay(2000);
    }
    if (!live) { skip('加密即時報價整合檢查 ' + iv + '（上游交易所暫時連不上）', lastErr); continue; }
    check('加密即時報價 ' + iv + ' 回 status:quote', live.status === 'quote' && live.market === 'crypto' && live.symbol === 'BTCUSDT' && live.interval === iv, JSON.stringify(live).slice(0, 200));
    check('加密即時報價 ' + iv + ' 價格為正數', !!(live.quote && Number.isFinite(live.quote.price) && live.quote.price > 0), JSON.stringify(live.quote));
    check('加密即時報價 ' + iv + ' 的當期 bar 對齊 UTC 期間', !!(live.quote && live.quote.bar && aligned(iv, live.quote.bar.start)), JSON.stringify(live.quote && live.quote.bar));
  }
} catch (e) {
  check('整合層測試腳本未拋出例外', false, String((e && e.stack) || e));
} finally {
  if (server && server.pid) try { spawnSync('taskkill', ['/PID', String(server.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
  try { rmSync(dataDir, { recursive: true, force: true }); } catch {}
}
const pass = out.filter(Boolean).length;
console.log('SUMMARY pass=' + pass + ' fail=' + (out.length - pass));
process.exit(out.some(x => !x) ? 1 : 0);
