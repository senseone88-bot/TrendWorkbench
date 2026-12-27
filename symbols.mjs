// 完整標的清單目錄：依交易所公開來源抓取，落地 data/symbols-<market>.json 快取（24 小時 TTL）。
// 台股：證交所上市（STOCK_DAY_ALL）＋ 櫃買中心上櫃（tpex_mainboard_peratio_analysis／daily_close_quotes）
// 美股：Nasdaq screener API（NASDAQ＋NYSE＋AMEX＋ETF）為主，NasdaqTrader SymDir 文字檔為後備
// 加密貨幣：Binance exchangeInfo（USDT 計價、TRADING）
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import https from 'node:https';

const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
// 快取格式版本：清單內容規則變更（例如移除權證）時遞增，舊快取立即失效重抓。
export const CACHE_SCHEMA = 5;
const UA = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36', Accept: 'application/json,text/plain,*/*' };
const SUPPORTED = ['tw', 'us', 'crypto'];
const LABEL = { tw: '台股（上市＋上櫃）', us: '美股', crypto: '加密貨幣' };
function badReq(msg) { const e = new Error(msg); e.status = 400; return e; }

// 靜態清單檔走獨立直連通道：不與行情共用代理連線佇列，避免行情塞車時清單一起卡住。
function directGet(url, timeoutMs) {
  return new Promise((resolve, reject) => {
    const secure = url.startsWith('https:');
    const lib = secure ? https : http;
    const req = lib.request(url, { headers: UA, agent: new lib.Agent({ keepAlive: false }) }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const body = Buffer.concat(chunks);
        if (res.statusCode && res.statusCode >= 400) { reject(new Error('來源回應 ' + res.statusCode)); return; }
        resolve(body.toString('utf8'));
      });
    });
    req.setTimeout(timeoutMs, () => { req.destroy(new Error('來源回應逾時')); });
    req.on('error', reject);
    req.end();
  });
}
async function fetchText(url) {
  try { return await directGet(url, 20000); }
  catch (e) {
    // 直連失敗（例如必須走代理）時回退到全域 fetch（沿用應用程式的代理設定）
    const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error('來源回應 ' + res.status);
    return res.text();
  }
}
async function fetchJson(url) { return JSON.parse(await fetchText(url)); }
// Nasdaq screener 主機在 node:https 直連時會卡住（全域 fetch 正常且只需數百毫秒），
// 因此這類端點優先走全域 fetch，失敗時才回退到直連通道。
async function fetchJsonViaFetch(url) {
  const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error('來源回應 ' + res.status);
  return res.json();
}

// 台股權證：上櫃權證代碼為 7xxxxx，名稱多以「購01／賣02／牛／熊」結尾
const TW_WARRANT_CODE = /^7\d{5}$/;
const TW_WARRANT_NAME = /[購賣]\d{1,2}$|[牛熊]$/;
function isTaiwanWarrant(code, name) {
  const c = String(code || '').trim();
  if (TW_WARRANT_CODE.test(c)) return true;
  if (c.length !== 6) return false;
  return TW_WARRANT_NAME.test(String(name || '').trim());
}

function cleanName(name) {
  return String(name || '').replace(/,?\s*(Common Stock|Class [A-Z] Common Stock|Ordinary Shares?|Class [A-Z] Ordinary Shares?|Common Shares?|Class [A-Z] Shares?|American Depositary Shares?|Depositary Shares?)\s*$/i, '').trim();
}
function dedupe(rows) {
  const seen = new Map();
  for (const row of rows) {
    if (!row || !row.symbol) continue;
    const key = String(row.symbol).toUpperCase();
    if (seen.has(key)) { const prev = seen.get(key); if (!prev.name && row.name) prev.name = row.name; continue; }
    seen.set(key, row);
  }
  return [...seen.values()];
}

async function fetchTaiwan() {
  const [listed, otcRatio, otcQuotes] = await Promise.all([
    fetchJson('https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL'),
    fetchJson('https://www.tpex.org.tw/openapi/v1/tpex_mainboard_peratio_analysis'),
    fetchJson('https://www.tpex.org.tw/openapi/v1/tpex_mainboard_daily_close_quotes')
  ]);
  const rows = [];
  for (const r of listed) {
    const code = String((r && r.Code) || '').trim();
    if (!/^\d{4,6}[A-Z]?$/.test(code)) continue;
    if (isTaiwanWarrant(code, r && r.Name)) continue;
    rows.push({ symbol: code + '.TW', name: cleanName(r.Name), exchange: 'TWSE' });
  }
  const otc = new Map();
  for (const r of otcRatio) {
    const code = String((r && r.SecuritiesCompanyCode) || '').trim();
    if (!/^\d{4,6}[A-Z]?$/.test(code)) continue;
    if (isTaiwanWarrant(code, r && r.CompanyName)) continue;
    otc.set(code, { symbol: code + '.TWO', name: cleanName(r.CompanyName), exchange: 'TPEx' });
  }
  for (const r of otcQuotes) {
    const code = String((r && r.SecuritiesCompanyCode) || '').trim();
    if (!/^\d{4,6}[A-Z]?$/.test(code)) continue;
    if (isTaiwanWarrant(code, r && r.CompanyName)) continue;
    if (!otc.has(code)) otc.set(code, { symbol: code + '.TWO', name: cleanName(r.CompanyName), exchange: 'TPEx' });
  }
  rows.push(...otc.values());
  return { rows, source: '證交所上市＋櫃買中心上櫃' };
}

// 美股清單來源：Nasdaq screener API。
// 舊的 NasdaqTrader SymDir 文字檔在部分地區已被上游改成 HTML 阻擋頁（Akamai），
// 因此以 screener 為主、舊來源為後備；任一來源不足 3,000 檔就視為失敗（不回傳空清單）。
// 排除權證、優先股、單位（Units）與權利（Rights）等非普通股標的
const US_SECURITY_NAME_BLOCK = /Warrant|Preferred|\bUnits?\b|\bRights?\b/i;
const US_SCREENER_LISTS = [
  { url: 'https://api.nasdaq.com/api/screener/stocks?tableonly=true&limit=10000&offset=0&exchange=nasdaq', exchange: 'NASDAQ', nameKey: 'name' },
  { url: 'https://api.nasdaq.com/api/screener/stocks?tableonly=true&limit=10000&offset=0&exchange=nyse', exchange: 'NYSE', nameKey: 'name' },
  { url: 'https://api.nasdaq.com/api/screener/stocks?tableonly=true&limit=10000&offset=0&exchange=amex', exchange: 'AMEX', nameKey: 'name' },
  { url: 'https://api.nasdaq.com/api/screener/etf?tableonly=true&limit=10000&download=true', exchange: 'NYSE Arca', nameKey: 'companyName', nameFix: cleanEtfName }
];

function screenerRows(payload) {
  const d = payload && payload.data;
  if (!d) return [];
  if (Array.isArray(d.rows)) return d.rows;
  if (d.table && Array.isArray(d.table.rows)) return d.table.rows;
  if (d.data && Array.isArray(d.data.rows)) return d.data.rows;
  if (d.records && d.records.data && Array.isArray(d.records.data.rows)) return d.records.data.rows;
  return [];
}
function normalizeUsSymbol(sym) { return String(sym || '').trim().toUpperCase().replace(/\//g, '-'); }
// Nasdaq screener 的 ETF 名稱常以「Trust Unit」結尾（例如 SPY、DIA），去掉尾綴保留正式名稱
function cleanEtfName(name) { return String(name || '').replace(/\s+Unit$/i, '').trim(); }
function isUsSymbolOk(symbol, name) {
  if (!symbol || !name) return false;
  if (!/^[A-Z][A-Z0-9.-]{0,9}$/.test(symbol)) return false;
  if (US_SECURITY_NAME_BLOCK.test(name)) return false;
  return true;
}
async function fetchUsScreener() {
  // 單一清單失敗不影響其他清單（上游延遲波動大），最後以總筆數判斷是否可用
  const settled = await Promise.allSettled(US_SCREENER_LISTS.map(async (l) => {
    let payload;
    try { payload = await fetchJsonViaFetch(l.url); }
    catch (e) { payload = await fetchJson(l.url); }
    const rows = screenerRows(payload);
    return rows.map((r) => {
      const raw = cleanName(r[l.nameKey]);
      return { symbol: normalizeUsSymbol(r.symbol), name: l.nameFix ? l.nameFix(raw) : raw, exchange: l.exchange };
    }).filter((r) => isUsSymbolOk(r.symbol, r.name));
  }));
  const rows = settled.filter((s) => s.status === 'fulfilled').flatMap((s) => s.value);
  const failed = settled.filter((s) => s.status === 'rejected').length;
  if (failed) console.error('[symbols] Nasdaq screener 有 ' + failed + ' 個清單取得失敗（其餘清單仍採用）。');
  return { rows, source: 'Nasdaq screener（NASDAQ＋NYSE＋AMEX＋ETF）' };
}

function parseNasdaqFile(text, isOther) {
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line || line.startsWith('File Creation Time') || line.startsWith('Symbol|') || line.startsWith('ACT Symbol|')) continue;
    const f = line.split('|');
    if (f.length < 3) continue;
    const symbol = normalizeUsSymbol(f[0]);
    const name = String(f[1] || '').trim();
    if (!symbol || !name) continue;
    if (symbol.includes('$') || symbol.includes('^')) continue;
    const testField = isOther ? String(f[6] || '').trim() : String(f[3] || '').trim();
    if (testField.toUpperCase() === 'Y') continue;
    if (!/^[A-Z][A-Z0-9.-]{0,9}$/.test(symbol)) continue;
    if (/Warrant|Preferred|\bUnits?\b|\bRights?\b/i.test(name)) continue;
    const exch = isOther ? ({ N: 'NYSE', A: 'AMEX', P: 'NYSE Arca', Z: 'Cboe BZX', V: 'IEX' }[String(f[2] || '').trim()] || 'NYSE') : 'NASDAQ';
    rows.push({ symbol, name: cleanName(name), exchange: exch });
  }
  return rows;
}

// 兩個來源同時取得：任一成功即可用，最壞時間由相加縮短為取最大值。
// （screener 在部分地區可用、NasdaqTrader 文字檔在另一些地區可用，互補。）
async function fetchUsLegacy() {
  const [nasdaqText, otherText] = await Promise.all([
    fetchText('https://www.nasdaqtrader.com/dynamic/SymDir/nasdaqlisted.txt'),
    fetchText('https://www.nasdaqtrader.com/dynamic/SymDir/otherlisted.txt')
  ]);
  const rows = [...parseNasdaqFile(nasdaqText, false), ...parseNasdaqFile(otherText, true)];
  return { rows, source: 'NasdaqTrader（NASDAQ＋NYSE＋AMEX）' };
}
async function fetchUs() {
  const settled = await Promise.allSettled([fetchUsScreener(), fetchUsLegacy()]);
  const problems = [];
  for (let i = 0; i < settled.length; i++) {
    const name = i === 0 ? 'Nasdaq screener' : 'NasdaqTrader';
    const s = settled[i];
    if (s.status === 'rejected') { problems.push(name + '：' + (s.reason && s.reason.message ? s.reason.message : '來源未回應')); continue; }
    if (s.value.rows.length > 3000) return s.value;
    problems.push(name + ' 檔數不足（' + s.value.rows.length + '）');
  }
  // 兩個來源都失敗時明確回報錯誤，不回傳空清單（否則使用者會以為沒有標的可選）
  const detail = problems.join('；');
  console.error('[symbols] 美股完整清單來源不可用：' + detail);
  throw new Error('美股完整清單來源暫時無法取得（' + detail + '）。');
}

// Binance 公開行情端點：data-api.binance.vision 不做地區封鎖（與取價同一來源），
// api.binance.com 在部分地區會被阻擋，故依序嘗試多個端點直到取得完整清單。
const CRYPTO_SOURCES = [
  'https://data-api.binance.vision/api/v3/exchangeInfo?showPermissionSets=false',
  'https://data-api.binance.vision/api/v3/exchangeInfo',
  'https://api1.binance.com/api/v3/exchangeInfo',
  'https://api.binance.us/api/v3/exchangeInfo',
  'https://api.binance.com/api/v3/exchangeInfo'
];
async function fetchCrypto() {
  let lastErr = null;
  for (const url of CRYPTO_SOURCES) {
    let info = null;
    try { info = await fetchJson(url); }
    catch (e) { lastErr = e; continue; }
    const rows = [];
    for (const s of (info && info.symbols) || []) {
      if (s.status !== 'TRADING' || s.quoteAsset !== 'USDT') continue;
      if (!/^[A-Z0-9]{4,30}$/.test(s.symbol)) continue;
      rows.push({ symbol: s.symbol, name: String(s.baseAsset || ''), exchange: 'Binance' });
    }
    // 回應被擋截或只剩零星交易對時視為失敗，改試下一個端點
    if (rows.length > 200) return { rows, source: 'Binance（USDT 計價交易對）' };
    lastErr = new Error('來源回應的交易對過少：' + rows.length);
  }
  throw lastErr || new Error('無法取得加密貨幣清單');
}

const FETCHERS = { tw: fetchTaiwan, us: fetchUs, crypto: fetchCrypto };

// 加密幣市值排名：
//   由 tools/refresh_crypto_popular.mjs 產生（config/crypto-popular.json），CI 定期重跑後自動 commit。
//   這裡讀取後做兩件事：附在加密市場的回應上（前端「常用標的」依此排序），
//   並把完整清單依市值名次重排（獨立圖表的下拉／瀏覽清單、加密辦公室的幣種下拉都吃這份順序）。
//   檔案不存在或格式不符時不附排名，清單維持原本的字母序。
const POPULAR_SCHEMA = 1;
const POPULAR_FILE = join(dirname(fileURLToPath(import.meta.url)), 'config', 'crypto-popular.json');
async function readPopularOrder() {
  try {
    const j = JSON.parse(await readFile(POPULAR_FILE, 'utf8'));
    if (!j || j.schema !== POPULAR_SCHEMA || !Array.isArray(j.order)) return null;
    const order = j.order.map((s) => String(s || '').toUpperCase()).filter((s) => /^[A-Z0-9]{2,20}$/.test(s));
    return order.length ? order : null;
  } catch (e) { return null; }
}

// 完整清單依市值名次重排：有排名的幣照排名在前，沒有排名的維持原本順序（字母序）排在後面。
// 回傳新陣列，不改動快取內容（快取仍是字母序，排名檔更新後回應立即跟著變）。
function sortByMarketCap(symbols, order) {
  const rank = new Map(order.map((s, i) => [s, i]));
  const ranked = [];
  const rest = [];
  for (const row of symbols || []) {
    const sym = String(row && row.symbol || '').toUpperCase();
    const base = sym.endsWith('USDT') && sym.length > 4 ? sym.slice(0, -4) : '';
    const i = base ? rank.get(base) : undefined;
    if (i === undefined) rest.push(row); else ranked.push([i, row]);
  }
  ranked.sort((a, b) => a[0] - b[0]);
  return ranked.map(([, row]) => row).concat(rest);
}

// 供 tools/refresh_crypto_popular.mjs 重用：取得 Binance 上「USDT 計價且在交易」的交易對代號（不寫快取）
export async function fetchCryptoTradableSymbols() {
  const { rows } = await fetchCrypto();
  return rows.map((r) => r.symbol);
}

export function createSymbolDirectory({ dataDir, now = () => Date.now() }) {
  const mem = new Map();
  async function readCache(market) {
    try { return JSON.parse(await readFile(join(dataDir, 'symbols-' + market + '.json'), 'utf8')); }
    catch (e) { if (e && e.code === 'ENOENT') return null; throw e; }
  }
  async function writeCache(market, payload) {
    try {
      await mkdir(dataDir, { recursive: true });
      await writeFile(join(dataDir, 'symbols-' + market + '.json'), JSON.stringify(payload), 'utf8');
    } catch (e) { /* 快取寫入失敗不影響回應 */ }
  }
  async function listInner(market) {
    const key = String(market || '').trim().toLowerCase();
    if (!SUPPORTED.includes(key)) throw badReq('此市場目前沒有完整清單來源（可用：' + SUPPORTED.join('、') + '），請改用代碼或名稱搜尋。');
    const hit = mem.get(key);
    if (hit && now() - hit.at < CACHE_TTL_MS) return { ...hit.payload, cached: true };
    const cached = await readCache(key);
    if (cached && cached.schema === CACHE_SCHEMA && Array.isArray(cached.symbols) && cached.symbols.length && now() - Number(cached.updatedAt || 0) < CACHE_TTL_MS) {
      const payload = { market: key, label: LABEL[key], source: cached.source, updatedAt: cached.updatedAt, symbols: cached.symbols };
      mem.set(key, { at: now(), payload });
      return { ...payload, cached: true };
    }
    let fetched;
    try { fetched = await FETCHERS[key](); }
    catch (e) {
      if (cached && cached.schema === CACHE_SCHEMA && Array.isArray(cached.symbols) && cached.symbols.length) {
        const payload = { market: key, label: LABEL[key], source: String(cached.source || '') + '（來源暫時無法連線，使用快取）', updatedAt: cached.updatedAt, symbols: cached.symbols };
        mem.set(key, { at: now(), payload });
        return { ...payload, cached: true, warning: '完整清單來源暫時無法連線，已使用本機快取。' };
      }
      const err = new Error('無法取得完整標的清單：' + (e && e.message ? e.message : '來源未回應'));
      err.status = 502;
      throw err;
    }
    const symbols = dedupe(fetched.rows).sort((a, b) => a.symbol.localeCompare(b.symbol));
    const payload = { market: key, label: LABEL[key], source: fetched.source, updatedAt: now(), symbols };
    mem.set(key, { at: now(), payload });
    await writeCache(key, { schema: CACHE_SCHEMA, ...payload });
    return { ...payload, cached: false };
  }

  // 加密市場附上「常用標的」的市值排名，並讓完整清單依市值名次排序
  // （每次回應都重讀檔案，CI 更新後重整程式即可生效）
  async function list(market) {
    const out = await listInner(market);
    if (out && out.market === 'crypto') {
      const popular = await readPopularOrder();
      if (popular) {
        out.popular = popular;
        out.symbols = sortByMarketCap(out.symbols, popular);
      }
    }
    return out;
  }
  return { list, supported: () => SUPPORTED.slice() };
}
