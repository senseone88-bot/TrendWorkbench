// 逐筆報價來源（3.11.16）：加密貨幣的即時成交價。
// 只用交易所的公開端點（Binance／OKX），免金鑰、免帳號；其他市場沒有公開的逐筆串流，
// 回傳 null，警示引擎會改用已收盤 K 線判定（並在介面標示觸發來源）。
const BINANCE_BASE = 'https://data-api.binance.vision';
const OKX_BASE = 'https://www.okx.com';

export function createTickSource({ fetchImpl = (...a) => fetch(...a), now = () => Date.now(), cacheMs = 1500, timeoutMs = 3500 } = {}) {
  const cache = new Map();
  const pending = new Map();

  async function readJson(url) {
    try {
      const res = await fetchImpl(url, {
        credentials: 'omit', redirect: 'error', cache: 'no-store',
        signal: AbortSignal.timeout(timeoutMs), headers: { Accept: 'application/json' }
      });
      if (!res.ok) return null;
      return await res.json().catch(() => null);
    } catch (e) { return null; }
  }

  async function read(symbol) {
    const binance = await readJson(BINANCE_BASE + '/api/v3/ticker/price?symbol=' + symbol);
    const bp = Number(binance && binance.price);
    if (Number.isFinite(bp) && bp > 0) return { price: bp, time: Math.floor(now() / 1000), source: 'Binance' };
    const inst = symbol.endsWith('USDT') ? symbol.slice(0, -4) + '-USDT' : symbol;
    const okx = await readJson(OKX_BASE + '/api/v5/market/ticker?instId=' + inst);
    const row = okx && Array.isArray(okx.data) ? okx.data[0] : null;
    const op = Number(row && row.last);
    if (Number.isFinite(op) && op > 0) {
      const ts = Number(row.ts);
      return { price: op, time: Number.isFinite(ts) && ts > 0 ? Math.floor(ts / 1000) : Math.floor(now() / 1000), source: 'OKX' };
    }
    return null;
  }

  return async function getTick(market, symbol) {
    if (String(market || '') !== 'crypto') return null;
    const sym = String(symbol || '').toUpperCase();
    if (!/^[A-Z0-9]{1,22}USDT$/.test(sym)) return null;
    const hit = cache.get(sym);
    if (hit && now() - hit.at < cacheMs) return hit.tick;
    if (pending.has(sym)) return pending.get(sym);
    const task = read(sym).then(t => {
      if (t) cache.set(sym, { tick: t, at: now() });
      return t;
    }).finally(() => pending.delete(sym));
    pending.set(sym, task);
    return task;
  };
}
