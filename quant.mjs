// 量化工具：誠實回測（luck bar／trial log）、晉升檢查、當日復盤。
// 核心公式移植自 maxdeg0/opus-5.6（MIT）：luck_bar / backtest / tstat / verdict / promote gate / autopsy，
// 改寫為零依賴 JS（不引入 pandas/numpy/scipy），並以繁體中文輸出。
import { mkdir, readFile, appendFile } from 'node:fs/promises';
import { join } from 'node:path';

const G = 0.5772156649; // Euler-Mascheroni
const round = (n, d = 4) => Number.isFinite(n) ? Number(Number(n).toFixed(d)) : null;
function badReq(msg) { const e = new Error(msg); e.status = 400; return e; }

// Acklam 逆常態累積分配（norm.ppf 替代）
export function normPpf(p) {
  if (!(p > 0 && p < 1)) throw new Error('p 必須介於 0 與 1 之間');
  const a = [-3.969683028665376e+01, 2.209460984245205e+02, -2.759285104469687e+02, 1.383577518672690e+02, -3.066479806614716e+01, 2.506628277459239e+00];
  const b = [-5.447609879822406e+01, 1.615858368580409e+02, -1.556989798598866e+02, 6.680131188771972e+01, -1.328068155288572e+01];
  const c = [-7.784894002430293e-03, -3.223964580411365e-01, -2.400758277161838e+00, -2.549732539343734e+00, 4.374664141464968e+00, 2.938163982698783e+00];
  const d = [7.784695709041462e-03, 3.224671290700398e-01, 2.445134137142996e+00, 3.754408661907416e+00];
  const pl = 0.02425, ph = 1 - pl;
  let q, r, x;
  if (p < pl) { q = Math.sqrt(-2 * Math.log(p)); x = (((((c[0]*q+c[1])*q+c[2])*q+c[3])*q+c[4])*q+c[5]) / ((((d[0]*q+d[1])*q+d[2])*q+d[3])*q+1); }
  else if (p <= ph) { q = p - 0.5; r = q*q; x = (((((a[0]*r+a[1])*r+a[2])*r+a[3])*r+a[4])*r+a[5])*q / (((((b[0]*r+b[1])*r+b[2])*r+b[3])*r+b[4])*r+1); }
  else { q = Math.sqrt(-2 * Math.log(1 - p)); x = -(((((c[0]*q+c[1])*q+c[2])*q+c[3])*q+c[4])*q+c[5]) / ((((d[0]*q+d[1])*q+d[2])*q+d[3])*q+1); }
  return x;
}

// Bailey, Borwein, Lopez de Prado & Zhu (2014)：試過 `trials` 個無效想法時，最佳 t 值的期望門檻
export function luckBar(trials) {
  if (!(trials >= 2)) return 0;
  return (1 - G) * normPpf(1 - 1 / trials) + G * normPpf(1 - 1 / (trials * Math.E));
}

function sma(arr, w) {
  const out = new Array(arr.length).fill(null); let sum = 0;
  for (let i = 0; i < arr.length; i++) { sum += arr[i]; if (i >= w) sum -= arr[i - w]; if (i >= w - 1) out[i] = sum / w; }
  return out;
}
function rollingStd(arr, w) {
  const out = new Array(arr.length).fill(null);
  for (let i = w - 1; i < arr.length; i++) {
    let m = 0; for (let j = i - w + 1; j <= i; j++) m += arr[j]; m /= w;
    let ss = 0; for (let j = i - w + 1; j <= i; j++) ss += (arr[j] - m) * (arr[j] - m);
    out[i] = Math.sqrt(ss / Math.max(1, w - 1));
  }
  return out;
}

// 策略庫：每個策略只是一個單純、可檢驗的想法（1 = 做多、0 = 空手）
export const RULES = [
  { id: 'trend50', name: '趨勢50（收盤 > 50 期均線做多）', desc: '收盤價高於 50 期簡單均線時持有多單，跌破則空手。', fn: closes => { const m = sma(closes, 50); return closes.map((c, i) => m[i] != null && c > m[i] ? 1 : 0); } },
  { id: 'trend20', name: '趨勢20（收盤 > 20 期均線做多）', desc: '收盤價高於 20 期簡單均線時持有多單，跌破則空手。', fn: closes => { const m = sma(closes, 20); return closes.map((c, i) => m[i] != null && c > m[i] ? 1 : 0); } },
  { id: 'snapback24', name: '均值回歸24（低於 24 期均線 1.5 個標準差做多）', desc: '收盤價跌破 24 期均線超過 1.5 個標準差時買進（逆勢）。', fn: closes => { const m = sma(closes, 24), sd = rollingStd(closes, 24); return closes.map((c, i) => m[i] != null && sd[i] > 0 && (c - m[i]) / sd[i] < -1.5 ? 1 : 0); } },
  { id: 'breakout20', name: '突破20（收盤創前 20 期新高做多）', desc: '收盤價高於前 20 期最高收盤時持有多單。', fn: closes => closes.map((c, i) => { if (i < 20) return 0; let hi = -Infinity; for (let j = i - 20; j < i; j++) if (closes[j] > hi) hi = closes[j]; return c > hi ? 1 : 0; }) }
];

// 回測：position 採 signal 的下一根才生效（shift(1)，不偷看未來），每次換倉扣 feeBps 手續費
export function backtest(closes, signal, feeBps = 10) {
  const n = closes.length, pnl = new Array(n).fill(0), pos = new Array(n).fill(0);
  const fee = feeBps / 1e4;
  let prevPos = 0;
  for (let i = 0; i < n; i++) {
    const p = i > 0 ? signal[i - 1] : 0;
    pos[i] = p;
    const ret = i > 0 && closes[i - 1] > 0 ? closes[i] / closes[i - 1] - 1 : 0;
    const cost = Math.abs(p - prevPos) * fee;
    pnl[i] = p * ret - cost;
    prevPos = p;
  }
  return { pnl, pos };
}

export function tstat(pnl) {
  const n = pnl.length; if (n < 2) return 0;
  let mean = 0; for (const v of pnl) mean += v; mean /= n;
  let ss = 0; for (const v of pnl) ss += (v - mean) * (v - mean);
  const sd = Math.sqrt(ss / (n - 1));
  if (!(sd > 0)) return 0;
  return mean / sd * Math.sqrt(n);
}

export function maxDrawdown(pnl) {
  let eq = 1, peak = 1, dd = 0;
  for (const r of pnl) { eq *= 1 + r; if (eq > peak) peak = eq; const d = 1 - eq / (peak || 1); if (d > dd) dd = d; }
  return dd;
}

function countTrades(pos, prevPos = 0) {
  let c = 0, p = prevPos;
  for (const v of pos) { if (v !== p) c++; p = v; }
  return c;
}

// 判定：t 必須大於 max(3, luck bar)，且交易次數達到 minTrades
export function verdict(pnl, pos, trials, minTrades = 100, prevPos = 0) {
  const t = tstat(pnl), trades = countTrades(pos, prevPos);
  const bar = Math.max(3, luckBar(trials));
  return { t: round(t, 3), trades, bar: round(bar, 3), minTrades, pass: t > bar && trades >= minTrades };
}

function csvEsc(v) { const s = String(v == null ? '' : v); return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }

function parseCsv(text) {
  const rows = []; let row = [], field = '', inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') inQ = false;
      else field += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n') { row.push(field); field = ''; if (row.some(x => x !== '')) rows.push(row); row = []; }
    else if (ch !== '\r') field += ch;
  }
  if (field !== '' || row.length) { row.push(field); if (row.some(x => x !== '')) rows.push(row); }
  if (!rows.length) return [];
  const header = rows[0];
  return rows.slice(1).map(r => { const o = {}; header.forEach((h, i) => { o[h] = r[i] == null ? '' : r[i]; }); return o; });
}

const clampNum = (v, lo, hi, dflt) => { const n = Number(v); if (!Number.isFinite(n)) return dflt; return Math.min(hi, Math.max(lo, n)); };
const INTERVALS = ['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w', '1M'];

export function createQuantService({ dataDir, getCandles, normalizeSymbol, parseMarket, now = () => Date.now() }) {
  const trialsFile = join(dataDir, 'trials.csv');
  const paperFile = join(dataDir, 'paper.json');
  const TRIAL_COLS = ['trial', 'timestamp_utc', 'idea', 'area', 'by', 'verdict', 'notes'];
  let chain = Promise.resolve();
  const serial = fn => { const run = chain.catch(() => {}).then(fn, fn); chain = run.catch(() => {}); return run; };

  async function readTrials() {
    let text;
    try { text = await readFile(trialsFile, 'utf8'); }
    catch (e) { if (e && e.code === 'ENOENT') return []; throw badReq('無法讀取試驗紀錄檔：' + e.message); }
    return parseCsv(text);
  }
  async function appendTrial(fields) {
    await mkdir(dataDir, { recursive: true });
    const rows = await readTrials();
    const rec = { trial: rows.length + 1, timestamp_utc: new Date(now()).toISOString().replace(/\.\d{3}Z$/, 'Z'), idea: fields.idea || '', area: fields.area || 'new ideas', by: fields.by || 'quant', verdict: fields.verdict || 'PENDING', notes: fields.notes || '' };
    const line = TRIAL_COLS.map(k => csvEsc(rec[k])).join(',') + '\n';
    const header = rows.length === 0 ? TRIAL_COLS.join(',') + '\n' : '';
    try { await appendFile(trialsFile, header + line, 'utf8'); }
    catch (e) { throw badReq('無法寫入試驗紀錄檔：' + e.message); }
    return rec;
  }

  async function loadCloses(input) {
    const rawMarket = String(input.market || '');
    let market;
    try { market = parseMarket ? parseMarket(rawMarket) : rawMarket; }
    catch (e) { throw badReq(e && e.message ? e.message : '市場代碼無效。'); }
    const rawSymbol = String(input.symbol || '').trim();
    if (!rawSymbol) throw badReq('請先選擇圖表標的（缺少代碼）。');
    let symbol;
    try { symbol = normalizeSymbol ? normalizeSymbol(market, rawSymbol) : rawSymbol.toUpperCase(); }
    catch (e) { throw badReq(e && e.message ? e.message : '標的代碼無效。'); }
    const interval = INTERVALS.includes(input.interval) ? input.interval : '1d';
    let data;
    try { data = await getCandles(market, symbol, interval, 1000); }
    catch (e) { throw e; }
    const candles = (data && data.candles) || [];
    const closes = [], times = [];
    for (const c of candles) { const v = Number(c && c.close); if (Number.isFinite(v) && v > 0) { closes.push(v); times.push(c.time); } }
    if (closes.length < 120) throw badReq('K 線資料不足（僅 ' + closes.length + ' 根，至少需要 120 根）才能回測。請改用較長週期或等待更多資料。');
    return { market, symbol, interval, closes, times, instrument: data && data.instrument };
  }

  function splitExam(closes, pnl, pos, examPct) {
    const n = closes.length;
    const examStart = Math.max(1, Math.min(n - 1, Math.floor(n * (1 - examPct))));
    return { n, examStart, examPct, examPnl: pnl.slice(examStart), examPos: pos.slice(examStart), prevPos: pos[examStart - 1] || 0, pracPnl: pnl.slice(0, examStart), pracPos: pos.slice(0, examStart) };
  }

  function backtestRun(input) {
    return serial(async () => {
      const ruleId = String(input.rule || 'trend50');
      const rule = RULES.find(r => r.id === ruleId);
      if (!rule) throw badReq('未知策略：' + ruleId + '（可用：' + RULES.map(r => r.id).join('、') + '）');
      const feeBps = clampNum(input.feeBps, 0, 200, 10);
      const minTrades = Math.round(clampNum(input.minTrades, 1, 100000, 100));
      const examPct = clampNum(input.examPct, 10, 50, 30) / 100;
      const { market, symbol, interval, closes, times, instrument } = await loadCloses(input);
      const signal = rule.fn(closes);
      const { pnl, pos } = backtest(closes, signal, feeBps);
      const sp = splitExam(closes, pnl, pos, examPct);
      const prior = (await readTrials()).length;
      const trials = prior + 1;
      const exam = verdict(sp.examPnl, sp.examPos, trials, minTrades, sp.prevPos);
      const practice = { t: round(tstat(sp.pracPnl), 3), trades: countTrades(sp.pracPos, 0) };
      const lastTime = times[times.length - 1];
      const rec = await appendTrial({ idea: rule.id + ' ' + market + ':' + symbol + ' ' + interval, area: 'new ideas', by: 'quant', verdict: exam.pass ? 'PASS' : 'REJECT', notes: 'exam_t=' + exam.t + ' bar=' + exam.bar + ' trades=' + exam.trades + ' feeBps=' + feeBps + ' examPct=' + Math.round(examPct * 100) + ' bars=' + sp.n });
      return {
        rule: rule.id, ruleName: rule.name, market, symbol, interval, name: instrument && instrument.name ? instrument.name : symbol, bars: sp.n, examStart: sp.examStart, examBars: sp.n - sp.examStart,
        feeBps, minTrades, examPct: Math.round(examPct * 100), trials, trialNo: rec.trial, practice, exam, verdict: exam.pass ? 'PASS' : 'REJECT', lastTime,
        note: '交易採上一根訊號（不偷看未來）、每次換倉扣手續費；考試段為最後 ' + Math.round(examPct * 100) + '% 資料；每執行一次就記入試驗紀錄並抬高下次 luck bar。'
      };
    });
  }

  function promoteRun(input) {
    return serial(async () => {
      const champId = String(input.champion || 'trend50'), challId = String(input.challenger || 'trend20');
      const champ = RULES.find(r => r.id === champId), chall = RULES.find(r => r.id === challId);
      if (!champ || !chall) throw badReq('未知策略（可用：' + RULES.map(r => r.id).join('、') + '）');
      if (champ.id === chall.id) throw badReq('冠軍與挑戰者必須是不同的策略。');
      const feeBps = clampNum(input.feeBps, 0, 200, 10);
      const minTrades = Math.round(clampNum(input.minTrades, 1, 100000, 100));
      const examPct = clampNum(input.examPct, 10, 50, 30) / 100;
      const { market, symbol, interval, closes } = await loadCloses(input);
      const bChamp = backtest(closes, champ.fn(closes), feeBps), bChall = backtest(closes, chall.fn(closes), feeBps);
      const sc = splitExam(closes, bChamp.pnl, bChamp.pos, examPct), sh = splitExam(closes, bChall.pnl, bChall.pos, examPct);
      const trialCount = (await readTrials()).length;
      const trials = Math.max(1, Math.round(clampNum(input.trials, 0, 1000000, trialCount || 1)));
      const tCh = tstat(sh.examPnl), bar = Math.max(3, luckBar(trials));
      const diff = sh.examPnl.map((v, i) => v - sc.examPnl[i]);
      const tGain = tstat(diff);
      const ddC = maxDrawdown(sh.examPnl), ddH = maxDrawdown(sc.examPnl);
      const tradesC = countTrades(sh.examPos, sh.prevPos);
      const c1 = tCh > bar && tradesC >= minTrades, c2 = tGain > 2, c3 = ddC <= 1.2 * ddH + 1e-12;
      const promoted = c1 && c2 && c3;
      return {
        market, symbol, interval, champion: champ.id, challenger: chall.id, examPct: Math.round(examPct * 100), examBars: sc.n - sc.examStart, trials, feeBps, minTrades,
        t_challenger: round(tCh, 3), luck_bar: round(bar, 3), t_gain_vs_champion: round(tGain, 3), dd_challenger: round(ddC, 5), dd_champion: round(ddH, 5), trades_challenger: tradesC,
        checks: [
          { id: 1, label: 't 值通過 luck bar 且交易數 ≥ ' + minTrades + '（t=' + round(tCh, 2) + ' vs bar=' + round(bar, 2) + '，交易 ' + tradesC + ' 筆）', pass: c1 },
          { id: 2, label: '逐期打敗冠軍（差額 t=' + round(tGain, 2) + ' > 2）', pass: c2 },
          { id: 3, label: '最大回撤不超過冠軍 1.2 倍（挑戰者 ' + round(ddC * 100, 1) + '% vs 冠軍 ' + round(ddH * 100, 1) + '%）', pass: c3 }
        ],
        promoted, result: promoted ? 'PROMOTED' : 'REJECTED'
      };
    });
  }

  function autopsyRun(input) {
    return (async () => {
      const date = /^\d{4}-\d{2}-\d{2}$/.test(String(input && input.date || '')) ? input.date : new Date(now()).toISOString().slice(0, 10);
      let state = null;
      try { state = JSON.parse(await readFile(paperFile, 'utf8')); }
      catch (e) {
        if (e && e.code === 'ENOENT') state = null;
        else if (e instanceof SyntaxError) throw badReq('模擬交易資料檔 paper.json 無法解析，請先修復或重設。');
        else throw badReq('無法讀取模擬交易資料：' + e.message);
      }
      const all = (state && Array.isArray(state.trades)) ? state.trades : [];
      const day = all.filter(t => t && t.action === 'close' && String(t.closedAt || t.at || '').slice(0, 10) === date);
      const numOr = (v) => v == null || !Number.isFinite(Number(v)) ? null : Number(v);
      const fmt = (v, d) => v == null ? '未量測' : v.toFixed(d);
      const lines = ['# 當日復盤 ' + date + '（模擬交易帳戶）', ''];
      if (!day.length) lines.push('今日沒有平倉交易。課題：無。');
      let sumRealized = 0, sumR = 0, rCount = 0;
      for (const t of day) {
        const pnlR = numOr(t.pnlR), worst = numOr(t.worstPointR), best = numOr(t.bestPointR);
        const dir = t.side === 'long' ? 1 : -1;
        const exp = numOr(t.expectedFill), act = numOr(t.actualFill) != null ? numOr(t.actualFill) : numOr(t.exitPrice);
        const slip = exp > 0 && act != null ? (act - exp) / exp * dir * 100 : null;
        const realized = numOr(t.realizedPnl); if (realized != null) sumRealized += realized;
        if (pnlR != null) { sumR += pnlR; rCount++; }
        lines.push(
          '交易 ' + (t.symbol || '') + ' ' + (t.side === 'long' ? '做多' : '做空') + ' · ' + (pnlR == null ? '損益 ' + fmt(realized, 2) : (pnlR < 0 ? '虧損 ' : '獲利 ') + Math.abs(pnlR).toFixed(2) + ' 倍風險（R）'),
          '成交 預期 ' + fmt(exp, 2) + ' · 實際 ' + fmt(act, 2) + ' · 滑價 ' + (slip == null ? '未量測' : slip.toFixed(2) + '%') + ' · 成本 ' + fmt(numOr(t.costs), 2),
          '極端點 最差 ' + (worst == null ? '未量測' : (worst > 0 ? '+' : '') + worst.toFixed(2) + 'R') + ' · 最佳 ' + (best == null ? '未量測' : (best > 0 ? '+' : '') + best.toFixed(2) + 'R') + ' · 出場 ' + fmt(act, 2) + (t.reason ? '（' + t.reason + '）' : ''),
          '情境 資金費率百分位 ' + (numOr(t.fundingPctRank) == null ? '未量測' : numOr(t.fundingPctRank)) + ' · 進場波動 ' + (t.volAtEntry == null ? '未量測' : t.volAtEntry),
          '規則 ' + (t.ruleFollowed === true ? '遵守' : t.ruleFollowed === false ? '未遵守' : '未量測'),
          ''
        );
      }
      lines.push('課題 <在這裡寫下一條可測試的教訓>', '');
      return { date, count: day.length, sumRealizedPnl: round(sumRealized, 2), avgPnlR: rCount ? round(sumR / rCount, 3) : null, markdown: lines.join('\n') };
    })();
  }

  return {
    rules: () => ({ rules: RULES.map(r => ({ id: r.id, name: r.name, desc: r.desc })), note: '每個策略都是單純、可檢驗的想法；所有回測都用同一組誠實成本與考試段規則。' }),
    trials: () => serial(async () => { const rows = await readTrials(); return { count: rows.length, rows: rows.slice(-100).reverse() }; }),
    backtest: backtestRun,
    promote: promoteRun,
    autopsy: autopsyRun
  };
}
