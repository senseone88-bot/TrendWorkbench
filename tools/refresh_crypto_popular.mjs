#!/usr/bin/env node
/**
 * 更新主介面「常用標的」用的加密幣市值排名。
 * ------------------------------------------------------------
 * 為什麼需要這支：3.11.19 把完整加密清單接進「常用標的」後，清單長度是自動更新的
 * （Binance 掛牌清單），但「哪些幣排在前面」原本是寫死在 bundle 裡的靜態名單，
 * 會隨時間失真。這支把排名移到伺服器端，前端改讀伺服器提供的順序，
 * 排名檔由本腳本產生、CI 定期重跑後自動 commit。
 *
 * 資料流：
 *   1. CoinGecko 公開端點（免金鑰）取市值前 N 名 → 依市值排序的 base asset 符號
 *   2. 與 Binance「USDT 計價且狀態為 TRADING」的可交易清單取交集
 *      （只列真正買得到的幣；不掛牌的幣不列）
 *   3. 排除穩定幣／錨定資產（USDT、USDC、USDTB…），它們不是投機標的
 *   4. 寫出 config/crypto-popular.json（schema 版本 + 更新時間 + 來源 + order）
 *
 * 失敗時（例如來源暫時不可用）**不覆寫既有檔案**，避免把好資料換成壞資料。
 *
 * 用法：
 *   node tools/refresh_crypto_popular.mjs              # 更新並寫檔
 *   node tools/refresh_crypto_popular.mjs --dry-run    # 只印出結果，不寫檔
 *   node tools/refresh_crypto_popular.mjs --check      # 只比對，有差異時 exit 1（CI 用）
 *   node tools/refresh_crypto_popular.mjs --limit 200  # 取市值前 200 名（預設 100）
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchCryptoTradableSymbols } from '../symbols.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const OUT = join(ROOT, 'config', 'crypto-popular.json');
const SCHEMA = 1;

const argv = process.argv.slice(2);
const DRY = argv.includes('--dry-run');
const CHECK = argv.includes('--check');
const limitArg = argv.indexOf('--limit');
const LIMIT = limitArg >= 0 ? Math.max(1, Number(argv[limitArg + 1]) || 100) : 100;

const UA = { 'User-Agent': 'trend-workbench/1.0 (Windows; local-first market research tool)', Accept: 'application/json' };

// 穩定幣與錨定資產：不是投機標的，列進來只會擠掉真正的幣
const EXCLUDE = new Set([
  'USDT', 'USDC', 'USDS', 'USDE', 'TUSD', 'EURC', 'DAI', 'USDD', 'FDUSD', 'USD1', 'PYUSD',
  'USDP', 'RLUSD', 'BUSD', 'EUTBL', 'USDF', 'USDTB', 'XAUT', 'PAXG', 'WBETH', 'WEETH', 'BGB',
  'BFUSD', 'USDG', 'FDUSD', 'SUSDE', 'USDT0', 'SYRUPUSDC',
]);

async function fetchCapRanking() {
  const url = 'https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=' + LIMIT + '&page=1&sparkline=false';
  let lastErr = null;
  for (const u of [url, url.replace('per_page=' + LIMIT, 'per_page=250')]) {
    try {
      const res = await fetch(u, { headers: UA, signal: AbortSignal.timeout(25000) });
      if (!res.ok) { lastErr = new Error('來源回應 ' + res.status); continue; }
      const j = await res.json();
      if (!Array.isArray(j) || !j.length) { lastErr = new Error('來源回傳空清單'); continue; }
      return j;
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('無法取得市值排名');
}

function normalizeSymbol(s) {
  const v = String(s || '').toUpperCase().trim();
  if (!v) return '';
  if (!/^[A-Z0-9]{2,20}$/.test(v)) return '';   // 含底線或符號的（例如 FIGR_HELOC）不列
  return v;
}

const out = [];
const log = (m) => console.log(m);

async function main() {
  let ranking, tradable;
  try {
    [ranking, tradable] = await Promise.all([fetchCapRanking(), fetchCryptoTradableSymbols()]);
  } catch (e) {
    console.error('[crypto-popular] 來源暫時無法取得（' + (e && e.message ? e.message : e) + '）；既有檔案未變動。');
    process.exit(1);
  }

  const base = new Set();
  for (const sym of tradable) {
    const b = String(sym || '').replace(/USDT$/, '');
    if (b && b !== sym) base.add(b);
  }

  const order = [];
  const seen = new Set();
  for (const coin of ranking) {
    const s = normalizeSymbol(coin && coin.symbol);
    if (!s || seen.has(s)) continue;
    if (EXCLUDE.has(s)) continue;
    if (!base.has(s)) continue;          // 只列 Binance 上真的買得到的
    seen.add(s);
    order.push(s);
  }

  if (order.length < 20) {
    console.error('[crypto-popular] 有效排名只剩 ' + order.length + ' 筆（低於門檻 20），判定為來源異常；既有檔案未變動。');
    process.exit(1);
  }

  const payload = {
    schema: SCHEMA,
    updatedAt: new Date().toISOString(),
    source: 'CoinGecko（市值排名）× Binance（USDT 計價交易對）',
    order,
  };
  const text = JSON.stringify(payload, null, 2) + '\n';

  let prev = null;
  if (existsSync(OUT)) {
    try { prev = JSON.parse(readFileSync(OUT, 'utf8')); } catch (e) { prev = null; }
  }
  const same = prev && prev.schema === SCHEMA && Array.isArray(prev.order) && prev.order.join(',') === order.join(',');

  log('[crypto-popular] 可交易幣 ' + base.size + ' 檔，市值前 ' + ranking.length + ' 名 → 命中 ' + order.length + ' 檔');
  log('[crypto-popular] 前 20 名：' + order.slice(0, 20).join('、'));
  if (prev && Array.isArray(prev.order)) {
    const prevTop = prev.order.slice(0, 20).join('、');
    log('[crypto-popular] 既有前 20 名：' + prevTop);
  }

  if (same) {
    log('[crypto-popular] 排名沒有變更，不寫檔。');
    if (CHECK) process.exit(0);
    return;
  }
  if (CHECK) {
    console.error('[crypto-popular] 排名與檔案內容不同（需要更新）。');
    process.exit(1);
  }
  if (DRY) {
    log('[crypto-popular] DRY RUN：未寫入。');
    return;
  }
  mkdirSync(join(ROOT, 'config'), { recursive: true });
  writeFileSync(OUT, text, 'utf8');
  log('[crypto-popular] 已寫入 config/crypto-popular.json（' + order.length + ' 檔）。');
}

main().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
