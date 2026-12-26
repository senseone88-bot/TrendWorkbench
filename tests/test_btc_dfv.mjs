// BTC_DFV 動態底部估值測試（3.11.32）
//
// 背景：獨立圖表（lw-lab）內建 51 組指標，其中 BTC_DFV 是第一個需要「鏈上基本面」的指標
// （已實現市值／每日轉移價值），資料來自伺服器 /api/btc-dfv，不是由 K 線推算。
//
// 原 Pine 腳本用 COINMETRICS:BTC_MARKETCAPREAL 與 BTC_TXVOLUMEUSD，兩者都是付費層級，
// 免金鑰的 CoinMetrics 社群 API 拿不到。實作改用：
//   已實現市值＝CapMrktCurUSD ÷ CapMVRVCur 還原（與原腳本同源同定義）
//   轉移價值＝blockchain.com 每日估算交易價值（定義不同，屬近似）
//
// 驗收分三層：
//   ① 純邏輯層：注入假上游，驗證模型計算、連續日期守門、無前視對齊與狀態機，完全不依賴網路。
//   ② 前端對齊層：在 vm 內載入 lw-lab-ind.js，驗證日線估值對齊到圖表 K 線的規則。
//   ③ 整合層：真的打一次 /api/btc-dfv，確認對外契約；上游連不上時只記 SKIP。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { createBtcDfvClient } from '../market-data.mjs';

const ROOT = process.env.TW_ROOT || process.cwd();
const out = [];
const check = (n, c, i = '') => { out.push(!!c); console.log((c ? 'PASS ' : 'FAIL ') + n + (i ? ' | ' + i : '')); };
const skip = (n, i = '') => { console.log('SKIP ' + n + (i ? ' | ' + i : '')); };

const DAY = 86400;
const START = Date.UTC(2023, 0, 1) / 1000;
const MAX_SUPPLY = 21000000;
const SIGMA = 0.15;
const DEDUCTION = 0.1;
const SMOOTH = 5;
const ROLLING = 365;

function dayIso(day) { return new Date(day * 1000).toISOString().slice(0, 10) + 'T00:00:00.000000000Z'; }
function close(a, b, tol = 1e-6) { return Math.abs(a - b) <= tol * Math.max(1, Math.abs(a), Math.abs(b)); }

// 假上游：CoinMetrics 社群層（CapMrktCurUSD/CapMVRVCur）＋ blockchain.com 估算交易價值
function makeFakeFetcher(options = {}) {
  const days = options.days || 800;
  const rcOf = options.realizedCap || ((i) => 1e12 + i * 1e9);
  const tvOf = options.transferVolume || (() => 1e10);
  const rcGap = options.rcGap === undefined ? -1 : options.rcGap;
  const tvGap = options.tvGap === undefined ? -1 : options.tvGap;
  const tvLagDays = options.tvLagDays || 0;
  const calls = [];
  const fetcher = async (url) => {
    const u = String(url);
    calls.push(u);
    const reply = (body) => ({ ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify(body) });
    if (u.includes('coinmetrics.io')) {
      const exact = u.includes('CapRealUSD');
      const rows = [];
      for (let i = 0; i < days; i++) {
        if (i === rcGap) continue;
        const day = START + i * DAY;
        if (exact) rows.push({ time: dayIso(day), CapRealUSD: String(rcOf(i)), TxVolUSD: String(tvOf(i)) });
        else {
          const mvrv = 1 + (i % 5) * 0.1;
          rows.push({ time: dayIso(day), CapMrktCurUSD: String(rcOf(i) * mvrv), CapMVRVCur: String(mvrv) });
        }
      }
      return reply({ data: rows });
    }
    if (u.includes('blockchain.info')) {
      const values = [];
      for (let i = 0; i < days - tvLagDays; i++) {
        if (i === tvGap) continue;
        values.push({ x: START + i * DAY, y: tvOf(i) });
      }
      return reply({ values });
    }
    throw new Error('未預期的請求：' + u);
  };
  return { fetcher, calls };
}

const NOW = () => (START + 800 * DAY) * 1000;
const OPTS = { mode: '穩健模型', sigma: SIGMA, maxDeduction: DEDUCTION, transferPeriod: '近365天', smoothLength: SMOOTH, zoneWidth: 0.1 };

function expectedRcSmooth(i) { return 1e12 + (i - (SMOOTH - 1) / 2) * 1e9; }
function expectedCostFloor(i) { return expectedRcSmooth(i) / MAX_SUPPLY * (1 - SIGMA); }
function expectedRatio(i) { return (ROLLING * 1e10) / expectedRcSmooth(i); }
function expectedDeduction(i) { const r = expectedRatio(i); return DEDUCTION * r / (1 + r); }
function expectedRobust(i) { return expectedCostFloor(i) * (1 - expectedDeduction(i)); }

async function run() {
  // ---------- ① 純邏輯層 ----------
  {
    const { fetcher } = makeFakeFetcher();
    const client = createBtcDfvClient(fetcher, NOW);
    const raw = await client.loadRaw(800);
    check('已實現市值由 CapMrktCurUSD ÷ CapMVRVCur 還原（與原腳本同源同定義）',
      close(raw.realized.get(START), 1e12) && close(raw.realized.get(START + 10 * DAY), 1e12 + 10 * 1e9),
      'first=' + raw.realized.get(START));
    check('社群層拿不到 TxVolUSD 時改用 blockchain.com 估算交易價值',
      raw.transfer.size === 800 && close(raw.transfer.get(START), 1e10), 'transferDays=' + raw.transfer.size);
  }
  {
    const { fetcher } = makeFakeFetcher();
    const client = createBtcDfvClient(fetcher, NOW);
    const raw = await client.loadRaw(800);
    const series = client.computeSeries(raw, OPTS);
    check('每日序列長度與資料日數一致', series.daily.length === 800, 'len=' + series.daily.length);
    check('平滑窗口未滿 5 日時已實現市值為 null', series.daily[3].realizedCap === null && series.daily[4].realizedCap !== null);
    check('成本模型＝已實現市值 ÷ 21000000 ×（1 − 收縮係數）',
      close(series.daily[10].costFloor, expectedCostFloor(10)), 'got=' + series.daily[10].costFloor + ' want=' + expectedCostFloor(10));
    check('穩健模型在 365 日窗口湊齊前為 null', series.daily[367].robustFloor === null && series.daily[368].robustFloor !== null);
    check('穩健模型＝成本模型 ×（1 − 有界扣減）',
      close(series.daily[400].robustFloor, expectedRobust(400)), 'got=' + series.daily[400].robustFloor + ' want=' + expectedRobust(400));
    check('穩健模型有轉移價值時，估值線就是穩健模型並標明模型', close(series.daily[400].floor, series.daily[400].robustFloor) && series.daily[400].floorModel === '穩健模型', 'floorModel=' + series.daily[400].floorModel);

    check('扣減比例不超過上限 10%', series.daily[400].deduction <= DEDUCTION * 100 + 1e-9, 'deduction=' + series.daily[400].deduction);
    check('估值在隔天才可用（無前視）', series.daily[400].availableAt === series.daily[400].time + DAY);
    check('資料日期與轉移價值日期一致時落後 0 天', series.daily[400].transferVolumeLagDays === 0);
    check('狀態機：資料完整時為「確認正常」', series.status === '確認正常', 'status=' + series.status);
    check('來源無落後時容許天數下限為 7 天', series.toleranceDays === 7 && series.sourceLagDays === 0);
  }
  {
    const { fetcher } = makeFakeFetcher({ rcGap: 100 });
    const client = createBtcDfvClient(fetcher, NOW);
    const raw = await client.loadRaw(800);
    const series = client.computeSeries(raw, OPTS);
    check('已實現市值缺漏當日視為無效（對應 continuousDays）',
      series.daily[100].realizedCap === null && series.daily[101].realizedCap === null);
    check('缺漏日之後重新累滿 5 日即恢復有效',
      series.daily[96].realizedCap !== null && series.daily[105].realizedCap !== null);
  }
  {
    const { fetcher } = makeFakeFetcher({ tvLagDays: 10 });
    const client = createBtcDfvClient(fetcher, NOW);
    const raw = await client.loadRaw(800);
    const series = client.computeSeries(raw, OPTS);
    check('轉移價值落後 10 天時回報落後天數', series.sourceLagDays === 10 && series.toleranceDays === 13);
    check('落後天數在容許範圍內仍可算出穩健估值',
      series.daily[799].robustFloor !== null && series.daily[799].transferVolumeLagDays === 10);
    check('狀態機：轉移價值落後時明示天數', series.status === '轉移數據落後 10 天', 'status=' + series.status);
    check('免費來源在介面資料中明示為近似', series.warnings.some((w) => w.includes('blockchain.com')));
  }
  {
    const { fetcher } = makeFakeFetcher({ tvGap: 50 });
    const client = createBtcDfvClient(fetcher, NOW);
    const raw = await client.loadRaw(800);
    const series = client.computeSeries(raw, OPTS);
    check('近365天窗口跨到缺口時轉移價值為 null',
      series.daily[300].transferVolume === null && series.daily[419].transferVolume !== null);
  }
  {
    const { fetcher } = makeFakeFetcher();
    const client = createBtcDfvClient(fetcher, NOW);
    const raw = await client.loadRaw(800);
    const full = client.computeSeries(raw, { ...OPTS, transferPeriod: '全歷史' });
    check('全歷史模式用累計轉移價值的 SMA（對應 ta.sma(cumulativeTV, smoothLength)）', close(full.daily[10].transferVolume, 9 * 1e10), 'got=' + full.daily[10].transferVolume);
    check('全歷史模式在首日起即有效（無缺口時）', full.daily[4].transferVolume !== null);
  }
  {
    const { fetcher } = makeFakeFetcher({ tvGap: 50 });
    const client = createBtcDfvClient(fetcher, NOW);
    const raw = await client.loadRaw(800);
    const full = client.computeSeries(raw, { ...OPTS, transferPeriod: '全歷史' });
    check('全歷史模式遇到日期缺口後整段失效（對應 invalidCount）', full.daily[60].transferVolume === null && full.daily[40].transferVolume !== null);
  }
  {
    const { fetcher } = makeFakeFetcher();
    const client = createBtcDfvClient(fetcher, NOW);
    const raw = await client.loadRaw(800);
    const cost = client.computeSeries(raw, { ...OPTS, mode: '成本模型' });
    check('成本模式輸出等於成本模型估值', close(cost.daily[400].floor, cost.daily[400].costFloor));
    check('模型分歧度＝兩模型差額占成本模型的比例',
      close(cost.daily[400].divergence, Math.abs(cost.daily[400].costFloor - cost.daily[400].robustFloor) / cost.daily[400].costFloor * 100));
  }
  {
    // blockchain.com 偶爾回 503：不能讓整個指標失效。
    // 已實現市值（成本模型）是精確的，來源掛掉時照樣要能輸出，只有穩健模型沒有轉移價值可用。
    const partial = async (url) => {
      const u = String(url);
      const reply = (body) => ({ ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify(body) });
      if (u.includes('coinmetrics.io')) {
        const rows = [];
        for (let i = 0; i < 400; i++) {
          const mvrv = 2;
          rows.push({ time: dayIso(START + i * DAY), CapMrktCurUSD: String((1e12 + i * 1e9) * mvrv), CapMVRVCur: String(mvrv) });
        }
        return reply({ data: rows });
      }
      return { ok: false, status: 503, headers: { get: () => null }, text: async () => '' };
    };
    const client = createBtcDfvClient(partial, () => (START + 400 * DAY) * 1000);
    const raw = await client.loadRaw(400);
    check('轉移價值來源掛掉時仍取得已實現市值', raw.realized.size === 400 && raw.transfer.size === 0, 'rc=' + raw.realized.size + ' tv=' + raw.transfer.size);
    const series = client.computeSeries(raw, OPTS);
    check('轉移價值掛掉時成本模型仍可用、穩健模型為 null',
      series.daily[399].costFloor !== null && series.daily[399].robustFloor === null);
    check('轉移價值掛掉時估值線退回成本模型，並標明目前畫的是成本模型',
      close(series.daily[399].floor, series.daily[399].costFloor) && series.daily[399].floorModel === '成本模型',
      'floorModel=' + series.daily[399].floorModel);

    check('轉移價值掛掉時狀態為「轉移數據不足」', series.status === '轉移數據不足', 'status=' + series.status);
    check('轉移價值掛掉時仍明示成本模型可用', series.warnings.some((w) => w.includes('成本模型')));
  }
  {
    const failing = async () => { throw new Error('boom'); };
    const client = createBtcDfvClient(failing, NOW);
    let threw = null;
    try { await client.loadRaw(800); } catch (e) { threw = e; }
    check('上游連線失敗時拋出可辨識的錯誤', !!threw && threw.status === 504, 'status=' + (threw && threw.status));
  }
  {
    const httpFail = async () => ({ ok: false, status: 503, headers: { get: () => null }, text: async () => '' });
    const client = createBtcDfvClient(httpFail, NOW);
    let threw = null;
    try { await client.loadRaw(800); } catch (e) { threw = e; }
    check('上游回傳 HTTP 錯誤時帶著狀態碼', !!threw && threw.status === 502 && threw.upstreamStatus === 503);
  }
  {
    // 分頁：CoinMetrics 社群 API 預設每頁 100 筆，必須跟著 next_page_url 走完。
    const pages = [[], []];
    const fetcher = async (url) => {
      const u = String(url);
      const reply = (body) => ({ ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify(body) });
      if (u.includes('coinmetrics.io')) {
        const rows = [];
        for (let i = 0; i < 800; i++) {
          if (i === rcGapPage) continue;
          const mvrv = 2;
          rows.push({ time: dayIso(START + i * DAY), CapMrktCurUSD: String((1e12 + i * 1e9) * mvrv), CapMVRVCur: String(mvrv) });
        }
        return reply({ data: rows, next_page_url: 'https://community-api.coinmetrics.io/v4/timeseries/asset-metrics?page=2' });
      }
      const values = [];
      for (let i = 0; i < 800; i++) values.push({ x: START + i * DAY, y: 1e10 });
      return reply({ values });
    };
    const rcGapPage = -1;
    const client = createBtcDfvClient(fetcher, NOW);
    const raw = await client.loadRaw(800);
    check('回應含 next_page_url 時仍能取得完整資料', raw.realized.size === 800, 'days=' + raw.realized.size);
  }
  {
    // 有金鑰時走付費層級的精確 CapRealUSD／TxVolUSD，不再需要 blockchain.com。
    const prev = process.env.BTC_DFV_COINMETRICS_KEY;
    process.env.BTC_DFV_COINMETRICS_KEY = 'test-key';
    const { fetcher, calls } = makeFakeFetcher();
    const client = createBtcDfvClient(fetcher, NOW);
    const raw = await client.loadRaw(800);
    check('設定金鑰後直接採用精確的 CapRealUSD', raw.exact === true && close(raw.realized.get(START), 1e12));
    check('設定金鑰後不再請求 blockchain.com', !calls.some((u) => u.includes('blockchain.info')));
    if (prev === undefined) delete process.env.BTC_DFV_COINMETRICS_KEY;
    else process.env.BTC_DFV_COINMETRICS_KEY = prev;
  }

  // ---------- ② 前端對齊層（lw-lab-ind.js） ----------
  {
    const code = readFileSync(join(ROOT, 'public', 'lw-lab-ind.js'), 'utf8');
    const sandbox = { window: {} };
    vm.createContext(sandbox);
    vm.runInContext(code, sandbox);
    const IND = sandbox.window.LWLabInd;
    check('lw-lab-ind.js 提供 btcDfv 計算', !!IND && typeof IND.computeIndicators === 'function');
    const day = START;
    const candles = [
      { time: day, open: 1, high: 1, low: 1, close: 100, volume: 1 },
      { time: day + DAY, open: 1, high: 1, low: 1, close: 110, volume: 1 },
      { time: day + 2 * DAY, open: 1, high: 1, low: 1, close: 90, volume: 1 }
    ];
    const payload = {
      zoneWidth: 0.1, status: '確認正常', sourceLagDays: 0, warnings: [],
      daily: [{ time: day, availableAt: day + DAY, floor: 100, costFloor: 105 }]
    };
    const res = IND.computeIndicators(candles, { btcDfv: payload }).btcDfv;
    check('估值在可用時間之前不會畫到圖上（無前視）', res.floor[0] === null);
    check('可用時間到達後才對齊到 K 線', res.floor[1] === 100 && res.floor[2] === 100);
    check('底部距離＝（價格 ÷ 估值 − 1）× 100', close(res.distance[1], 10) && close(res.distance[2], -10), 'd1=' + res.distance[1]);
    check('底部區間上下限依 zoneWidth 計算', close(res.upper[1], 110) && close(res.lower[1], 90));
    check('成本基準線一併輸出', res.cost[1] === 105);
    const empty = IND.computeIndicators(candles, {}).btcDfv;
    check('沒有鏈上資料時回傳空結構而不是拋例外', empty.ready === false && empty.floor.length === candles.length);
  }

  // ---------- ③ 整合層（真實上游） ----------
  {
    const url = 'https://community-api.coinmetrics.io/v4/timeseries/asset-metrics?assets=btc&metrics=CapMrktCurUSD,CapMVRVCur&frequency=1d&page_size=5';
    let payload = null;
    try {
      const res = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(20000) });
      payload = res.ok ? await res.json() : null;
    } catch (e) { payload = null; }
    if (!payload || !Array.isArray(payload.data) || !payload.data.length) {
      skip('真實上游整合層（CoinMetrics 連不上）', '上游不可用');
    } else {
      const row = payload.data[payload.data.length - 1];
      const derived = Number(row.CapMrktCurUSD) / Number(row.CapMVRVCur);
      check('真實上游：已實現市值還原結果落在合理量級（1e11～5e12）',
        Number.isFinite(derived) && derived > 1e11 && derived < 5e12, 'derived=' + derived);
    }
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
