// BTC_DFV 轉移價值備援來源鏈與金鑰優先（3.11.33）
//
// 背景：3.11.32 的轉移價值只打 api.blockchain.info 一個端點，而該端點實測經常回 502/503，
// 一掛掉整個穩健模型就沒有轉移價值可用。3.11.33 改成「多網域 × 多計價單位」的備援鏈，
// 並且把金鑰路徑從「有金鑰就硬打付費指標」改成「金鑰優先、失敗自動退回社群層」。
//
// 這支測試只驗純邏輯層（注入假上游），完全不依賴網路。
import { createBtcDfvClient } from '../market-data.mjs';

const out = [];
const check = (n, c, i = '') => { out.push(!!c); console.log((c ? 'PASS ' : 'FAIL ') + n + (i ? ' | ' + i : '')); };

const DAY = 86400;
const START = Date.UTC(2023, 0, 1) / 1000;
function dayIso(day) { return new Date(day * 1000).toISOString().slice(0, 10) + 'T00:00:00.000000000Z'; }
const NOW = () => (START + 800 * DAY) * 1000;
const reply = (body) => ({ ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify(body) });
const fail = (status) => ({ ok: false, status, headers: { get: () => null }, text: async () => '' });
const OPTS = { mode: '穩健模型', sigma: 0.15, maxDeduction: 0.1, transferPeriod: '近365天', smoothLength: 5, zoneWidth: 0.1 };

function communityRows(days) {
  const rows = [];
  for (let i = 0; i < days; i++) {
    const mvrv = 1 + (i % 5) * 0.1;
    rows.push({ time: dayIso(START + i * DAY), CapMrktCurUSD: String((1e12 + i * 1e9) * mvrv), CapMVRVCur: String(mvrv), PriceUSD: '50000' });
  }
  return rows;
}
function priceRows(days) {
  const rows = [];
  for (let i = 0; i < days; i++) rows.push({ time: dayIso(START + i * DAY), PriceUSD: '50000' });
  return rows;
}

async function run() {
  // ---------- 備援鏈 ----------
  {
    const calls = [];
    const fetcher = async (url) => {
      const u = String(url); calls.push(u);
      if (u.includes('coinmetrics.io')) return reply({ data: communityRows(800) });
      if (u.includes('api.blockchain.info')) return reply({ values: [{ x: START, y: 1e10 }] });
      throw new Error('未預期的請求：' + u);
    };
    const raw = await createBtcDfvClient(fetcher, NOW).loadRaw(800);
    check('主來源正常時採用 blockchain.info 美元計價', raw.transferSource === 'blockchain-usd' && raw.transfer.get(START) === 1e10, 'src=' + raw.transferSource);
    check('主來源正常時不會去試其他候選來源', calls.filter(u => u.includes('blockchain')).length === 1, 'calls=' + calls.filter(u => u.includes('blockchain')).length);
  }
  {
    const fetcher = async (url) => {
      const u = String(url);
      if (u.includes('coinmetrics.io')) return reply({ data: communityRows(800) });
      if (u.includes('api.blockchain.info')) return fail(502);
      if (u.includes('api.blockchain.com')) return reply({ values: [{ x: START, y: 2e10 }] });
      throw new Error('未預期的請求：' + u);
    };
    const raw = await createBtcDfvClient(fetcher, NOW).loadRaw(800);
    check('主來源 502 時退到 api.blockchain.com', raw.transferSource === 'blockchain-com-usd' && raw.transfer.get(START) === 2e10, 'src=' + raw.transferSource);
  }
  {
    const calls = [];
    const fetcher = async (url) => {
      const u = String(url); calls.push(u);
      if (u.includes('metrics=PriceUSD')) return reply({ data: priceRows(800) });
      if (u.includes('coinmetrics.io')) return reply({ data: communityRows(800) });
      if (u.includes('estimated-transaction-volume-usd')) return fail(503);
      if (u.includes('api.blockchain.info') && u.includes('estimated-transaction-volume?')) return reply({ values: [{ x: START, y: 400 }] });
      if (u.includes('api.blockchain.com')) return fail(503);
      throw new Error('未預期的請求：' + u);
    };
    const raw = await createBtcDfvClient(fetcher, NOW).loadRaw(800);
    check('美元計價來源全掛時退到比特幣計價並乘上當日美元價格',
      raw.transferSource === 'blockchain-btc' && raw.transfer.get(START) === 400 * 50000,
      'src=' + raw.transferSource + ' val=' + raw.transfer.get(START));
    check('比特幣計價的備援真的去抓了 PriceUSD', calls.some(u => u.includes('metrics=PriceUSD')));
  }
  {
    const fetcher = async (url) => {
      const u = String(url);
      if (u.includes('coinmetrics.io')) return reply({ data: communityRows(400) });
      return fail(503);
    };
    const client = createBtcDfvClient(fetcher, () => (START + 400 * DAY) * 1000);
    const raw = await client.loadRaw(400);
    const series = client.computeSeries(raw, OPTS);
    check('四個候選來源全掛時不拋錯且轉移價值為空', raw.transfer.size === 0 && raw.realized.size === 400, 'tv=' + raw.transfer.size);
    check('四個候選來源全掛時成本模型仍可用、狀態明示', series.daily[399].costFloor !== null && series.status === '轉移數據不足', 'status=' + series.status);
  }
  {
    // 回報實際採用的來源，讓介面能說明目前是哪一個近似值
    const fetcher = async (url) => {
      const u = String(url);
      if (u.includes('coinmetrics.io')) return reply({ data: communityRows(800) });
      if (u.includes('api.blockchain.info')) return reply({ values: [{ x: START, y: 1e10 }] });
      throw new Error('未預期的請求：' + u);
    };
    const client = createBtcDfvClient(fetcher, NOW);
    const series = client.computeSeries(await client.loadRaw(800), OPTS);
    check('回應有標明實際採用的轉移價值來源', series.transferSource === 'blockchain-usd', 'transferSource=' + series.transferSource);
    check('來源說明文字有帶到實際採用的來源', typeof series.source === 'string' && series.source.includes('api.blockchain.info'), series.source);
  }

  // ---------- 金鑰優先 ----------
  {
    const prev = process.env.BTC_DFV_COINMETRICS_KEY;
    process.env.BTC_DFV_COINMETRICS_KEY = 'good-key';
    const calls = [];
    const fetcher = async (url) => {
      const u = String(url); calls.push(u);
      if (u.includes('CapRealUSD')) {
        const rows = [];
        for (let i = 0; i < 800; i++) rows.push({ time: dayIso(START + i * DAY), CapRealUSD: String(1e12 + i * 1e9), TxVolUSD: String(1e10) });
        return reply({ data: rows });
      }
      throw new Error('未預期的請求：' + u);
    };
    const raw = await createBtcDfvClient(fetcher, NOW).loadRaw(800);
    check('金鑰有效時採用付費層級的精確指標', raw.exact === true && raw.transferSource === 'coinmetrics-txvol', 'exact=' + raw.exact + ' src=' + raw.transferSource);
    check('金鑰路徑打的是付費層級的 host（社群層對付費指標一律 403）',
      calls.some(u => u.includes('api.coinmetrics.io')), calls[0]);
    check('金鑰有效時完全不需要 blockchain.com', !calls.some(u => u.includes('blockchain')));
    if (prev === undefined) delete process.env.BTC_DFV_COINMETRICS_KEY; else process.env.BTC_DFV_COINMETRICS_KEY = prev;
  }
  {
    const prev = process.env.BTC_DFV_COINMETRICS_KEY;
    process.env.BTC_DFV_COINMETRICS_KEY = 'bad-key';
    const fetcher = async (url) => {
      const u = String(url);
      if (u.includes('CapRealUSD')) return fail(403);
      if (u.includes('coinmetrics.io')) return reply({ data: communityRows(800) });
      if (u.includes('api.blockchain.info')) return reply({ values: [{ x: START, y: 1e10 }] });
      throw new Error('未預期的請求：' + u);
    };
    let raw = null, threw = null;
    try { raw = await createBtcDfvClient(fetcher, NOW).loadRaw(800); } catch (e) { threw = e; }
    check('金鑰失效（403）時自動退回社群層，而不是讓整個指標失敗',
      !threw && raw && raw.exact === false && raw.realized.size === 800,
      'threw=' + (threw && threw.message) + ' exact=' + (raw && raw.exact));
    check('金鑰失效後仍會走轉移價值備援鏈', raw && raw.transferSource === 'blockchain-usd', 'src=' + (raw && raw.transferSource));
    if (prev === undefined) delete process.env.BTC_DFV_COINMETRICS_KEY; else process.env.BTC_DFV_COINMETRICS_KEY = prev;
  }
  {
    const prev = process.env.BTC_DFV_COINMETRICS_KEY;
    process.env.BTC_DFV_COINMETRICS_KEY = 'partial-key';
    const fetcher = async (url) => {
      const u = String(url);
      if (u.includes('CapRealUSD')) return reply({ data: [{ time: dayIso(START), TxVolUSD: '1' }] });
      if (u.includes('coinmetrics.io')) return reply({ data: communityRows(800) });
      if (u.includes('api.blockchain.info')) return reply({ values: [{ x: START, y: 1e10 }] });
      throw new Error('未預期的請求：' + u);
    };
    const raw = await createBtcDfvClient(fetcher, NOW).loadRaw(800);
    check('金鑰有效但回不出 CapRealUSD 時退回社群層', raw.exact === false && raw.realized.size === 800, 'exact=' + raw.exact);
    if (prev === undefined) delete process.env.BTC_DFV_COINMETRICS_KEY; else process.env.BTC_DFV_COINMETRICS_KEY = prev;
  }
}

run().then(() => {
  const failed = out.filter((v) => !v).length;
  console.log('SUMMARY ' + (out.length - failed) + '/' + out.length);
  process.exit(failed ? 1 : 0);
}).catch((e) => {
  console.log('FAIL 測試執行例外 | ' + (e && e.stack ? e.stack : e));
  console.log('SUMMARY 0/' + (out.length + 1));
  process.exit(1);
});
