/* lw-lab-agent.js：圖表智能體的本機技術分析引擎（未設定外部 AI 模型時使用）
   依目前載入的 K 線與 LWLabInd.computeIndicators 的結果，產生：
   - buildSnapshot(candles, ind, meta, intervalKey)：整理最新一根的均線位置／動能／量能／波動／近期高低點區與訊號分布
   - buildReport(snapshot)：結構化分析報告（summary、sections、levels、risks）
   - answerQuestion(question, snapshot)：規則式問答
   僅供技術面參考，不構成投資建議。 */
(function (global) {
  'use strict';

  // 快速提問只問盤面事實，不問多空結論或買賣建議（軟體不對個別證券提供買賣指示）
  var QUICK_QUESTIONS = [
    { id: 'analyze', label: '快速分析', question: '__analyze__' },
    { id: 'structure', label: '結構分析（畫線）', question: '__structure__' },
    { id: 'trend', label: '均線結構', question: '目前的均線位置與近期結構如何？' },
    { id: 'levels', label: '高低點區', question: '近期低點區與高點區在哪裡？' },
    { id: 'momentum', label: '指標數值', question: '目前的技術指標數值如何？' },
    { id: 'risk', label: '波動與風險', question: '目前的波動與風險因子有哪些？' },
    { id: 'volume', label: '量能', question: '成交量與量能表現如何？' }
  ];

  function valid(v) { return v != null && Number.isFinite(v); }
  function fmt(v, d) { if (!valid(v)) return '—'; return Number(v).toLocaleString('en-US', { maximumFractionDigits: d == null ? 2 : d, minimumFractionDigits: 0 }); }
  function signed(v, d, suffix) {
    if (!valid(v)) return '—';
    var n = Number(v);
    return (n > 0 ? '+' : '') + fmt(n, d == null ? 2 : d) + (suffix || '');
  }
  function lastValid(arr) {
    if (!arr) return null;
    for (var i = arr.length - 1; i >= 0; i--) if (valid(arr[i])) return arr[i];
    return null;
  }
  function smaAt(arr, idx, win) {
    if (idx + 1 < win) return null;
    var sum = 0;
    for (var i = idx - win + 1; i <= idx; i++) sum += arr[i] || 0;
    return sum / win;
  }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function rsiZone(v) { return v >= 70 ? '超買' : v >= 55 ? '偏強' : v > 45 ? '中性' : v > 30 ? '偏弱' : '超賣'; }

  // ---------- 結構化分析（客觀幾何事實；報告與畫線共用） ----------
  // 只辨識能由 K 線直接驗證的東西：顯著轉折點、連接兩個轉折點的斜線、
  // 近期被多次觸及的水平價位。不輸出方向結論、評分、停損或目標價，
  // 與收費版的合規 stance 一致（只呈現盤面事實）。
  var STRUCT_SPAN = 3;        // 轉折點：左右各 N 根內必須是唯一的高／低
  var STRUCT_LOOKBACK = 160;  // 只看最近 N 根 K 線

  function fmtDay(sec) {
    var d = new Date(sec * 1000);
    function p(x) { return String(x).padStart(2, '0'); }
    return d.getFullYear() + '/' + p(d.getMonth() + 1) + '/' + p(d.getDate());
  }

  function structSwings(candles) {
    var k = STRUCT_SPAN, out = [];
    var from = Math.max(k, candles.length - STRUCT_LOOKBACK);
    for (var i = from; i < candles.length - k; i++) {
      var b = candles[i];
      if (!b || !valid(b.high) || !valid(b.low)) continue;
      var isHigh = true, isLow = true;
      for (var j = i - k; j <= i + k; j++) {
        if (j === i) continue;
        var o = candles[j]; if (!o || !valid(o.high) || !valid(o.low)) continue;
        if (o.high >= b.high) isHigh = false;
        if (o.low <= b.low) isLow = false;
      }
      if (isHigh) out.push({ i: i, time: b.time, price: b.high, kind: 'high' });
      else if (isLow) out.push({ i: i, time: b.time, price: b.low, kind: 'low' });
    }
    return out;
  }

  function structLines(swings) {
    var out = [];
    function mk(a, b, tag) {
      if (!a || !b || a.i >= b.i) return;
      var bars = b.i - a.i;
      out.push({
        id: 'line-' + tag + '-' + a.time + '-' + b.time,
        tag: tag,
        start: { time: a.time, price: a.price },
        end: { time: b.time, price: b.price },
        bars: bars,
        perBarPct: a.price ? (b.price - a.price) / a.price / bars * 100 : null
      });
    }
    var lows = swings.filter(function (s) { return s.kind === 'low'; });
    var highs = swings.filter(function (s) { return s.kind === 'high'; });
    if (lows.length >= 2) mk(lows[lows.length - 2], lows[lows.length - 1], 'low');
    if (highs.length >= 2) mk(highs[highs.length - 2], highs[highs.length - 1], 'high');
    return out;
  }

  function structLevels(candles, swings, close, atr) {
    var tol = Math.max((valid(atr) ? atr : 0) * 0.6, close * 0.004);
    var groups = [];
    swings.forEach(function (s) {
      var g = null;
      for (var i = 0; i < groups.length; i++) if (Math.abs(groups[i].price - s.price) <= tol) { g = groups[i]; break; }
      if (!g) { g = { price: s.price, sum: 0, count: 0, times: [], fromHigh: false }; groups.push(g); }
      g.sum += s.price; g.count++;
      g.price = g.sum / g.count;
      g.times.push(s.time);
      if (s.kind === 'high') g.fromHigh = true;
    });
    var from = Math.max(0, candles.length - STRUCT_LOOKBACK);
    function touches(price) {
      var count = 0;
      for (var t = from; t < candles.length; t++) {
        var bar = candles[t]; if (!bar || !valid(bar.low) || !valid(bar.high)) continue;
        if (bar.low <= price + tol && bar.high >= price - tol) count++;
      }
      return count;
    }
    function pick(list) {
      var out = [];
      list.forEach(function (g) {
        var tc = touches(g.price);
        if (tc < 2) return;
        out.push({
          id: 'level-' + Math.round(g.price * 1000),
          price: g.price, touches: tc, times: g.times,
          lastTime: g.times[g.times.length - 1], fromHigh: g.fromHigh
        });
      });
      return out;
    }
    var below = pick(groups.filter(function (g) { return g.price < close; }).sort(function (a, b) { return b.price - a.price; })).slice(0, 2);
    var above = pick(groups.filter(function (g) { return g.price > close; }).sort(function (a, b) { return a.price - b.price; })).slice(0, 2);
    return { below: below, above: above };
  }

  function buildStructure(candles, ind, meta, intervalKey) {
    if (!Array.isArray(candles) || candles.length < 30) return null;
    meta = meta || {};
    var i = candles.length - 1, close = candles[i].close;
    if (!valid(close)) return null;
    var atr = ind && ind.atr ? ind.atr[i] : null;
    var swings = structSwings(candles);
    var lines = structLines(swings);
    var lv = structLevels(candles, swings, close, atr);
    return {
      symbol: meta.symbol || '', market: meta.market || '', interval: intervalKey || '',
      bars: candles.length, close: close,
      swings: swings, lines: lines,
      levels: lv.below.concat(lv.above), below: lv.below, above: lv.above
    };
  }

  function structureItems(structure) {
    if (!structure) return [];
    var items = [], hi = 0, lo = 0;
    structure.swings.forEach(function (s) { if (s.kind === 'high') hi++; else lo++; });
    items.push('顯著轉折點（左右各 ' + STRUCT_SPAN + ' 根內唯一的高／低點）：近 ' + Math.min(structure.bars, STRUCT_LOOKBACK) + ' 根內共 ' + structure.swings.length + ' 個（高點 ' + hi + '、低點 ' + lo + '）');
    if (!structure.lines.length) items.push('連接斜線：轉折點數不足，暫不畫斜線');
    structure.lines.forEach(function (l) {
      items.push((l.tag === 'low' ? '低點連線' : '高點連線') + '：' + fmtDay(l.start.time) + ' ' + fmt(l.start.price, 2) + ' → ' + fmtDay(l.end.time) + ' ' + fmt(l.end.price, 2) + '（跨 ' + l.bars + ' 根，每根 ' + signed(l.perBarPct, 2, '%') + '）');
    });
    if (structure.below.length) items.push('水平參考位（收盤下方）：' + structure.below.map(function (x) { return fmt(x.price, 2) + '（近 ' + STRUCT_LOOKBACK + ' 根觸及 ' + x.touches + ' 次）'; }).join('、'));
    if (structure.above.length) items.push('水平參考位（收盤上方）：' + structure.above.map(function (x) { return fmt(x.price, 2) + '（近 ' + STRUCT_LOOKBACK + ' 根觸及 ' + x.touches + ' 次）'; }).join('、'));
    if (!structure.below.length && !structure.above.length) items.push('水平參考位：近期沒有被反覆觸及的水平價位');
    return items;
  }

  // 結構 → 畫線 mark：獨立圖表（lw-lab.js）與主介面（tw-enhance.js）共用同一格式
  // 格式：{ id, tool, start:{time,price}, end?:{time,price} }
  // tool 只用主程式既有的 'trend'（2 點）與 'horizontal'（1 點），
  // 主程式 app.js 的 mark 檢查（gf/q1）要求 id 為字串、tool 存在、time 為安全整數秒。
  function structureMarks(structure) {
    if (!structure) return [];
    var marks = [], i = 0;
    (structure.lines || []).forEach(function (l) {
      marks.push({
        id: 'agent-line-' + l.tag + '-' + l.start.time + '-' + l.end.time,
        tool: 'trend',
        start: { time: Math.round(l.start.time), price: l.start.price },
        end: { time: Math.round(l.end.time), price: l.end.price }
      });
    });
    (structure.levels || []).forEach(function (lv) {
      marks.push({
        id: 'agent-level-' + (++i) + '-' + Math.round(lv.price * 1000),
        tool: 'horizontal',
        start: { time: Math.round(lv.lastTime || 0), price: lv.price }
      });
    });
    return marks;
  }

  function structureText(structure) {
    if (!structure) return '目前資料不足以做結構化分析（需要至少 30 根 K 線）。';
    var out = ['【結構化分析】（由 K 線幾何推算的客觀事實）'];
    structureItems(structure).forEach(function (t) { out.push('・' + t); });
    out.push('（以上為 K 線幾何與歷史觸及次數的機械化整理，僅供學習與模擬研究使用，不構成投資建議，也不是建議價位。）');
    return out.join('\n');
  }

  function buildSnapshot(candles, ind, meta, intervalKey) {
    if (!Array.isArray(candles) || candles.length < 2 || !ind) return null;
    meta = meta || {};
    var n = candles.length, i = n - 1, c = candles[i], prev = candles[i - 1];
    var close = c.close, open = c.open, high = c.high, low = c.low;
    var chg = close - prev.close, chgPct = prev.close ? chg / prev.close * 100 : 0;
    function changeOver(bars) { var j = Math.max(0, i - bars); var p = candles[j] && candles[j].close; return p ? (close - p) / p * 100 : null; }
    var ema20 = ind.ema20[i], ema60 = ind.ema60[i], sma20 = ind.sma20[i], sma60 = ind.sma60[i];
    var rsi = ind.rsi[i], macd = ind.macd, hist = macd.hist[i], prevHist = i > 0 ? macd.hist[i - 1] : null;
    var dif = macd.dif[i], dea = macd.dea[i];
    var k = ind.kdj.K[i], d = ind.kdj.D[i], jv = ind.kdj.J[i];
    var stDir = ind.supertrend && ind.supertrend.trend ? ind.supertrend.trend[i] : null;
    var stPrev = i > 0 && ind.supertrend && ind.supertrend.trend ? ind.supertrend.trend[i - 1] : null;
    var sar = ind.sar[i];
    var atr = ind.atr[i], atrPct = valid(atr) && close ? atr / close * 100 : null;
    var bbU = ind.boll.upper[i], bbM = ind.boll.mid[i], bbL = ind.boll.lower[i];
    var bbPos = valid(bbU) && valid(bbL) && bbU > bbL ? (close - bbL) / (bbU - bbL) * 100 : null;
    var volumes = candles.map(function (x) { return x.volume == null ? 0 : x.volume; });
    var vol = volumes[i], volAvg = i >= 19 ? smaAt(volumes, i, 20) : null;
    var volRatio = valid(volAvg) && volAvg > 0 ? vol / volAvg : null;
    var obvNow = ind.obv[i], obvEma = ind.obvEma[i];
    var cvd = ind.cvd, cvdSlope = valid(cvd[i]) && i >= 5 ? cvd[i] - cvd[i - 5] : null;
    var mfi = ind.mfi[i], cci = ind.cci[i], wpr = ind.wpr[i], tsi = ind.tsi[i], roc = ind.roc[i], mom = ind.mom[i], maDev = ind.maDeviation[i];
    var stochK = ind.stoch.K[i], stochD = ind.stoch.D[i];
    var dcU = ind.donchian.upper[i], dcL = ind.donchian.lower[i];
    var dcPos = valid(dcU) && valid(dcL) && dcU > dcL ? (close - dcL) / (dcU - dcL) * 100 : null;
    var hi20 = -Infinity, lo20 = Infinity, hi60 = -Infinity, lo60 = Infinity, j;
    for (j = Math.max(0, n - 20); j < n; j++) { if (candles[j].high > hi20) hi20 = candles[j].high; if (candles[j].low < lo20) lo20 = candles[j].low; }
    for (j = Math.max(0, n - 60); j < n; j++) { if (candles[j].high > hi60) hi60 = candles[j].high; if (candles[j].low < lo60) lo60 = candles[j].low; }
    var poc = ind.volumeProfile ? lastValid(ind.volumeProfile.poc) : null;
    var vwap = ind.vwap[i];

    // ---- 訊號評分 ----
    var signals = [];
    function add(name, dir, text) { if (!valid(dir)) return; signals.push({ name: name, dir: clamp(dir, -2, 2), text: text }); }
    if (valid(ema20)) add('價格 vs EMA20', close >= ema20 ? 1 : -1, (close >= ema20 ? '站上' : '跌破') + ' EMA20');
    if (valid(ema20) && valid(ema60)) add('EMA20/60', ema20 >= ema60 ? 1 : -1, ema20 >= ema60 ? 'EMA20 在 EMA60 之上' : 'EMA20 在 EMA60 之下');
    if (valid(sma20) && valid(sma60)) add('SMA20/60', sma20 >= sma60 ? 1 : -1, sma20 >= sma60 ? 'SMA20 在 SMA60 之上' : 'SMA20 在 SMA60 之下');
    if (stDir === 1) add('Supertrend', 2, 'Supertrend 多方趨勢');
    else if (stDir === -1) add('Supertrend', -2, 'Supertrend 空方趨勢');
    if (valid(sar)) add('Parabolic SAR', close >= sar ? 1 : -1, close >= sar ? '價格在 SAR 之上' : '價格在 SAR 之下');
    if (valid(vwap)) add('VWAP', close >= vwap ? 1 : -1, close >= vwap ? '價格在 VWAP 之上' : '價格在 VWAP 之下');
    if (valid(bbPos)) add('BOLL 位置', bbPos > 50 ? 1 : -1, '布林通道位置 ' + fmt(bbPos, 0) + '%');
    if (valid(rsi)) add('RSI(14)', rsi >= 55 ? 1 : rsi <= 45 ? -1 : 0, 'RSI ' + fmt(rsi, 1) + '（' + rsiZone(rsi) + '）');
    if (valid(hist)) add('MACD 柱狀', hist > 0 ? 1 : hist < 0 ? -1 : 0, 'MACD 柱狀 ' + signed(hist, 3));
    if (valid(dif) && valid(dea)) add('MACD DIF/DEA', dif >= dea ? 1 : -1, dif >= dea ? 'DIF 在 DEA 之上' : 'DIF 在 DEA 之下');
    if (valid(k) && valid(d)) add('KDJ', k >= d ? 1 : -1, 'K ' + fmt(k, 1) + ' / D ' + fmt(d, 1));
    if (valid(stochK) && valid(stochD)) add('Stochastic', stochK >= stochD ? 1 : -1, 'K ' + fmt(stochK, 1) + ' / D ' + fmt(stochD, 1));
    if (valid(cci)) add('CCI(20)', cci >= 100 ? 1 : cci <= -100 ? -1 : 0, 'CCI ' + fmt(cci, 1));
    if (valid(wpr)) add('Williams %R', wpr <= -80 ? 1 : wpr >= -20 ? -1 : 0, 'W%R ' + fmt(wpr, 1));
    if (valid(mfi)) add('MFI(14)', mfi >= 50 ? 1 : -1, 'MFI ' + fmt(mfi, 1));
    if (valid(tsi)) add('TSI', tsi >= 0 ? 1 : -1, 'TSI ' + fmt(tsi, 1));
    if (valid(roc)) add('ROC(14)', roc >= 0 ? 1 : -1, 'ROC ' + signed(roc, 2, '%'));
    if (valid(mom)) add('Momentum(10)', mom >= 0 ? 1 : -1, 'Momentum ' + signed(mom, 2));
    if (valid(maDev)) add('均線偏離度', maDev >= 20 ? -1 : maDev <= -30 ? 1 : 0, '偏離 SMA50 ' + signed(maDev, 1, '%'));
    if (valid(volRatio)) add('量能', volRatio >= 1.2 ? (chg >= 0 ? 1 : -1) : 0, '量能為 20 日均量 ' + fmt(volRatio, 2) + ' 倍');
    if (valid(obvNow) && valid(obvEma)) add('OBV', obvNow >= obvEma ? 1 : -1, obvNow >= obvEma ? 'OBV 在 20 均線之上' : 'OBV 在 20 均線之下');
    if (valid(cvdSlope)) add('CVD（近似）', cvdSlope > 0 ? 1 : cvdSlope < 0 ? -1 : 0, '近 5 根 CVD ' + (cvdSlope > 0 ? '增加' : cvdSlope < 0 ? '減少' : '持平'));

    // 訊號分布：只統計各條規則的方向數量，不做多空結論、不輸出總分或評等
    var mix = { up: 0, flat: 0, down: 0, total: signals.length, sufficient: signals.length >= 5 && n >= 60 };
    signals.forEach(function (s) { if (s.dir > 0) mix.up++; else if (s.dir < 0) mix.down++; else mix.flat++; });

    // ---- 近期高低點區 ----
    var candidates = [];
    function lvl(price, label) { if (valid(price) && price > 0) candidates.push({ price: price, label: label }); }
    lvl(lo20, '20 根低點'); lvl(hi20, '20 根高點'); lvl(lo60, '60 根低點'); lvl(hi60, '60 根高點');
    lvl(bbL, '布林下軌'); lvl(bbM, '布林中軌'); lvl(bbU, '布林上軌');
    lvl(ema20, 'EMA20'); lvl(ema60, 'EMA60'); lvl(sma20, 'SMA20'); lvl(sma60, 'SMA60');
    lvl(dcL, 'Donchian 低'); lvl(dcU, 'Donchian 高'); lvl(vwap, 'VWAP'); lvl(poc, '成交量 POC'); lvl(sar, 'SAR');
    // 近期低點區／高點區：只標示歷史價位與觸及次數，不做買賣指示
    var lowZones = candidates.filter(function (x) { return x.price < close; }).sort(function (a, b) { return b.price - a.price; });
    var highZones = candidates.filter(function (x) { return x.price > close; }).sort(function (a, b) { return a.price - b.price; });
    function uniq(list) {
      var out = [], seen = [];
      list.forEach(function (x) {
        for (var q = 0; q < seen.length; q++) if (Math.abs(seen[q] - x.price) / close < 0.002) return;
        seen.push(x.price); out.push(x);
      });
      return out.slice(0, 3);
    }
    // 觸及次數：近 60 根 K 線中，價格區間涵蓋該價位的根數（純歷史統計）
    function countTouches(price) {
      if (!valid(price) || !close) return 0;
      var tol = price * 0.005, count = 0;
      for (var t = Math.max(0, n - 60); t < n; t++) {
        var bar = candles[t];
        if (!bar || !valid(bar.low) || !valid(bar.high)) continue;
        if (bar.low <= price + tol && bar.high >= price - tol) count++;
      }
      return count;
    }
    function withTouches(list) {
      return list.map(function (x) { return { price: x.price, label: x.label, touches: countTouches(x.price) }; });
    }
    lowZones = withTouches(uniq(lowZones)); highZones = withTouches(uniq(highZones));

    // ---- 風險提醒 ----
    var risks = [];
    if (valid(atr)) {
      risks.push('ATR(14) 約 ' + fmt(atr, 4) + '（' + fmt(atrPct, 2) + '%）；近 14 根 K 線平均每根波動約 ' + fmt(atr, 4) + '。');
    }
    if (valid(atrPct) && atrPct >= 3) risks.push('近期波動幅度較大（ATR 約 ' + fmt(atrPct, 1) + '%）。');
    if (valid(rsi) && rsi >= 70) risks.push('RSI ' + fmt(rsi, 1) + '，位於超買區間。');
    if (valid(rsi) && rsi <= 30) risks.push('RSI ' + fmt(rsi, 1) + '，位於超賣區間。');
    if (valid(bbPos) && bbPos >= 100) risks.push('收盤位於布林上軌之外（位置 ' + fmt(bbPos, 0) + '%）。');
    if (valid(bbPos) && bbPos <= 0) risks.push('收盤位於布林下軌之外（位置 ' + fmt(bbPos, 0) + '%）。');
    if (valid(volRatio) && volRatio >= 2.5) risks.push('成交量為 20 日均量的 ' + fmt(volRatio, 1) + ' 倍。');
    if (stDir === 1 && stPrev === -1) risks.push('Supertrend 由空方轉為多方。');
    if (stDir === -1 && stPrev === 1) risks.push('Supertrend 由多方轉為空方。');
    risks.push('以上為技術指標規則的機械化整理，僅呈現盤面事實，不構成投資建議，也不提供任何買賣指示。');

    // ---- 分區文字 ----
    var sections = [];
    var trendItems = [];
    trendItems.push('收盤 ' + fmt(close, 2) + '（近一根 ' + signed(chgPct, 2, '%') + '；區間 ' + fmt(low, 2) + ' ~ ' + fmt(high, 2) + '）');
    if (valid(ema20) || valid(ema60)) {
      var align = valid(ema20) && valid(ema60) ? (ema20 >= ema60 ? '多頭排列' : '空頭排列') : '均線資料不足';
      trendItems.push('EMA20 ' + fmt(ema20, 2) + '、EMA60 ' + fmt(ema60, 2) + '：' + align + '；收盤' + (valid(ema20) ? (close >= ema20 ? '站上' : '跌破') + ' EMA20' : '—'));
    }
    if (valid(sma20) && valid(sma60)) trendItems.push('SMA20 ' + fmt(sma20, 2) + '、SMA60 ' + fmt(sma60, 2) + '：' + (sma20 >= sma60 ? '多頭排列' : '空頭排列'));
    if (stDir === 1 || stDir === -1) {
      var flip = (stDir === 1 && stPrev === -1) ? '（剛翻多）' : (stDir === -1 && stPrev === 1) ? '（剛翻空）' : '';
      trendItems.push('Supertrend(10,3)：' + (stDir === 1 ? '多方趨勢' : '空方趨勢') + flip);
    }
    if (valid(sar)) trendItems.push('Parabolic SAR ' + fmt(sar, 2) + '：價格在' + (close >= sar ? '上' : '下') + '方');
    if (valid(vwap)) trendItems.push('VWAP ' + fmt(vwap, 2) + '：收盤在' + (close >= vwap ? '上' : '下') + '方');
    var maDevText = valid(maDev) ? signed(maDev, 1, '%') : '—';
    trendItems.push('近 20 根 ' + signed(changeOver(20), 2, '%') + '、近 60 根 ' + signed(changeOver(60), 2, '%') + '；均線偏離度(50) ' + maDevText);
    sections.push({ title: '趨勢與均線', items: trendItems });

    var momItems = [];
    if (valid(rsi)) momItems.push('RSI(14) ' + fmt(rsi, 1) + '（' + rsiZone(rsi) + '）');
    if (valid(dif) || valid(dea) || valid(hist)) {
      var histNote = '';
      if (valid(hist) && valid(prevHist)) histNote = hist > prevHist ? '，柱狀較前一根放大' : hist < prevHist ? '，柱狀較前一根縮小' : '';
      momItems.push('MACD(12,26,9)：DIF ' + fmt(dif, 3) + '、DEA ' + fmt(dea, 3) + '、柱狀 ' + signed(hist, 3) + (dif >= dea ? '（DIF 在 DEA 之上）' : '（DIF 在 DEA 之下）') + histNote);
    }
    if (valid(k)) momItems.push('KDJ(9,3,3)：K ' + fmt(k, 1) + '、D ' + fmt(d, 1) + '、J ' + fmt(jv, 1) + '（' + (k >= d ? 'K 在 D 上' : 'K 在 D 下') + '）');
    if (valid(stochK)) momItems.push('Stochastic(14,3)：K ' + fmt(stochK, 1) + '、D ' + fmt(stochD, 1) + (stochK >= 80 ? '（超買）' : stochK <= 20 ? '（超賣）' : ''));
    if (valid(cci)) momItems.push('CCI(20) ' + fmt(cci, 1) + (cci >= 100 ? '（強勢）' : cci <= -100 ? '（弱勢）' : ''));
    if (valid(wpr)) momItems.push('Williams %R(14) ' + fmt(wpr, 1));
    if (valid(mfi)) momItems.push('MFI(14) ' + fmt(mfi, 1) + (mfi >= 80 ? '（超買）' : mfi <= 20 ? '（超賣）' : ''));
    if (valid(tsi) || valid(roc) || valid(mom)) momItems.push('TSI ' + fmt(tsi, 1) + '、ROC(14) ' + signed(roc, 2, '%') + '、Momentum(10) ' + signed(mom, 2));
    sections.push({ title: '動能指標', items: momItems });

    var volItems = [];
    if (valid(volRatio)) volItems.push('成交量 ' + fmt(vol, 0) + '（20 日均量 ' + fmt(volAvg, 0) + ' 的 ' + fmt(volRatio, 2) + ' 倍）');
    if (valid(obvNow) && valid(obvEma)) volItems.push('OBV ' + (obvNow >= obvEma ? '高於' : '低於') + ' 20 均線（累積方向偏' + (obvNow >= obvEma ? '多' : '空') + '）');
    if (valid(cvdSlope)) volItems.push('CVD（漲跌量近似）近 5 根 ' + (cvdSlope > 0 ? '增加 ' : cvdSlope < 0 ? '減少 ' : '持平 ') + fmt(Math.abs(cvdSlope), 0));
    if (!volItems.length) volItems.push('目前資料不足以評估量能。');
    sections.push({ title: '量能', items: volItems });

    var volaItems = [];
    if (valid(atr)) volaItems.push('ATR(14) ' + fmt(atr, 4) + '（佔收盤 ' + fmt(atrPct, 2) + '%）');
    if (valid(bbPos)) volaItems.push('布林帶(20,2) 位置 ' + fmt(bbPos, 0) + '%（下軌 ' + fmt(bbL, 2) + '／中軌 ' + fmt(bbM, 2) + '／上軌 ' + fmt(bbU, 2) + '）');
    if (valid(dcPos)) volaItems.push('Donchian(20) 位置 ' + fmt(dcPos, 0) + '%（' + fmt(dcL, 2) + ' ~ ' + fmt(dcU, 2) + '）');
    volaItems.push('近 20 根區間 ' + fmt(lo20, 2) + ' ~ ' + fmt(hi20, 2) + '；近 60 根區間 ' + fmt(lo60, 2) + ' ~ ' + fmt(hi60, 2));
    if (valid(poc)) volaItems.push('最近 120 根成交量分佈 POC ' + fmt(poc, 2));
    sections.push({ title: '波動與區間', items: volaItems });

    var levelItems = [];
    if (lowZones.length) levelItems.push('近期低點區：' + lowZones.map(function (x) { return fmt(x.price, 2) + '（' + x.label + '，近 60 根 K 線觸及 ' + x.touches + ' 次）'; }).join('、'));
    else levelItems.push('近期低點區：目前收盤下方沒有明顯的技術低點區。');
    if (highZones.length) levelItems.push('近期高點區：' + highZones.map(function (x) { return fmt(x.price, 2) + '（' + x.label + '，近 60 根 K 線觸及 ' + x.touches + ' 次）'; }).join('、'));
    else levelItems.push('近期高點區：目前收盤上方沒有明顯的技術高點區。');
    sections.push({ title: '近期高低點區', items: levelItems });

    // ---- 結構化分析（客觀幾何事實；不輸出方向結論、評分、停損或目標價） ----
    var structure = buildStructure(candles, ind, meta, intervalKey);
    if (structure) sections.push({ title: '結構化分析', items: structureItems(structure) });

    if (n < 200) risks.unshift('目前樣本僅 ' + n + ' 根 K 線（少於 200 根），統計代表性較低，解讀請保守。');
    sections.push({ title: '風險提醒', items: risks.slice() });

    function fmtSampleTime(sec) {
      var d = new Date(sec * 1000);
      function p(x) { return String(x).padStart(2, '0'); }
      return d.getFullYear() + '/' + p(d.getMonth() + 1) + '/' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
    }
    var sampleFrom = candles[0].time, sampleTo = c.time;
    var sampleLabel = '分析樣本：' + n + ' 根 K 線（' + fmtSampleTime(sampleFrom) + ' ~ ' + fmtSampleTime(sampleTo) + '）';
    volaItems.unshift(sampleLabel);
    var nameLabel = (meta.name && meta.name !== meta.symbol ? meta.name + ' ' : '') + (meta.symbol || '');
    var label = (nameLabel || '目前標的') + (intervalKey ? '（' + intervalKey + '）' : '');
    var lowText = lowZones.length ? lowZones.map(function (x) { return fmt(x.price, 2); }).join('、') : '—';
    var highText = highZones.length ? highZones.map(function (x) { return fmt(x.price, 2); }).join('、') : '—';
    // 摘要只列盤面事實：均線位置、動能數值、量能倍數、波動幅度與近期高低點區
    var factParts = [];
    if (valid(ema20) && valid(ema60)) factParts.push('均線：收盤在 EMA20 ' + (close >= ema20 ? '上方' : '下方') + '，EMA20 在 EMA60 ' + (ema20 >= ema60 ? '上方' : '下方'));
    else if (valid(ema20)) factParts.push('均線：收盤在 EMA20 ' + (close >= ema20 ? '上方' : '下方'));
    if (valid(rsi)) factParts.push('動能：RSI ' + fmt(rsi, 1) + '（' + rsiZone(rsi) + '）');
    if (valid(hist)) factParts.push('MACD 柱狀 ' + signed(hist, 3));
    if (valid(volRatio)) factParts.push('量能：20 日均量的 ' + fmt(volRatio, 2) + ' 倍');
    if (valid(atr)) factParts.push('波動：ATR(14) ' + fmt(atr, 4) + '（' + fmt(atrPct, 2) + '%）');
    var summary = '分析樣本 ' + n + ' 根 K 線（' + fmtSampleTime(sampleFrom) + ' ~ ' + fmtSampleTime(sampleTo) + '）。' + label + '收盤 ' + fmt(close, 2) + '，近一根 ' + signed(chgPct, 2, '%') + '。' + factParts.join('；') + '。近期低點區 ' + lowText + '；近期高點區 ' + highText + '。';

    return {
      symbol: meta.symbol || '', name: meta.name || '', market: meta.market || '', interval: intervalKey || '',
      sample: { bars: n, from: new Date(sampleFrom * 1000).toISOString(), to: new Date(sampleTo * 1000).toISOString(), label: sampleLabel },
      close: close, chgPct: chgPct,
      signalMix: mix, signals: signals, summary: summary, sections: sections,
      levels: { lowZones: lowZones, highZones: highZones }, risks: risks,
      structure: structure,
      atr: atr, atrPct: atrPct,
      disclaimer: '以上為技術指標規則的機械化整理，僅呈現盤面事實，不構成投資建議，也不提供任何買賣指示。'
    };
  }

  function buildReport(snapshot) {
    if (!snapshot) return null;
    return {
      title: '快速分析報告',
      biasLine: '訊號分布：多頭方向 ' + snapshot.signalMix.up + ' 項、中性 ' + snapshot.signalMix.flat + ' 項、空頭方向 ' + snapshot.signalMix.down + ' 項（共 ' + snapshot.signalMix.total + ' 項指標規則的機械化結果，非投資建議）',
      summary: snapshot.summary,
      sections: snapshot.sections,
      levels: snapshot.levels,
      risks: snapshot.risks,
      signals: snapshot.signals,
      disclaimer: snapshot.disclaimer
    };
  }

  function sectionText(snapshot, title) {
    for (var i = 0; i < snapshot.sections.length; i++) if (snapshot.sections[i].title === title) return snapshot.sections[i].items.join('\n');
    return '';
  }
  function lines(list) { return list.map(function (x) { return '・' + x; }).join('\n'); }
  function levelLines(snapshot) {
    var s = snapshot.levels.lowZones.map(function (x) { return '・近期低點區 ' + fmt(x.price, 2) + '（' + x.label + '，近 60 根 K 線觸及 ' + x.touches + ' 次）'; });
    var r = snapshot.levels.highZones.map(function (x) { return '・近期高點區 ' + fmt(x.price, 2) + '（' + x.label + '，近 60 根 K 線觸及 ' + x.touches + ' 次）'; });
    return (s.length ? s.join('\n') : '・目前收盤下方沒有明顯的近期低點區') + '\n' + (r.length ? r.join('\n') : '・目前收盤上方沒有明顯的近期高點區');
  }

  function answerQuestionCore(question, snapshot) {
    if (!snapshot) return '目前尚未載入可分析的 K 線資料，請先載入標的後再問我。';
    var q = String(question || '').trim().toLowerCase();
    if (!q) return '請輸入問題，例如「目前的均線位置與近期結構？」「近期低點區與高點區在哪裡？」「波動與風險因子有哪些？」';
    // 買賣建議類問題一律不回答，只說明本工具能提供的盤面事實
    if (/該不該買|該不該賣|要不要買|要不要賣|可以買嗎|可以賣嗎|值得買|值得賣|建議買|建議賣|買進|賣出|進場|出場|停損|止損|目標價|追蹤|跟單|照著訊號|跟著訊號|多空|偏多|偏空|看多|看空|多頭|空頭|會漲|會跌|漲還是跌/.test(q)) {
      return '本工具只呈現技術指標的計算結果（價格與均線的位置、指標數值、量能、近期高低點區），不提供買賣建議、停損價或目標價。\n\n可以改問：\n・目前的均線位置與近期結構如何？\n・近期低點區與高點區在哪裡？\n・目前的波動與風險因子有哪些？\n\n' + snapshot.disclaimer;
    }
    if (/新聞|消息|時事|利多|利空/.test(q)) {
      return '新聞面請點上方「新聞」按鈕查看目前標的的最新報導；本機分析只統計技術指標規則，不把新聞內容納入判讀。\n' + snapshot.summary;
    }
    if (/^__structure__$|結構分析|畫線|畫出|趨勢線|水平線|水平參考|斜線|結構線/.test(q)) {
      if (!snapshot.structure) return '目前資料不足以做結構化分析，請先載入足夠的 K 線資料。\n\n' + snapshot.disclaimer;
      return structureText(snapshot.structure) + '\n\n（可點「結構分析（畫線）」把這些結構直接畫到圖上；畫的是 K 線幾何事實，不是建議價位。）';
    }
    if (/低點|高點|支撐|壓力|價位|關鍵價|點位|高低/.test(q)) {
      return '近期高低點區（由技術指標推算的歷史價位，由近到遠）：\n' + levelLines(snapshot) + '\n\n完整區間與其餘指標請點「快速分析」。';
    }
    if (/風險|波動|小心|注意|危險/.test(q)) {
      var riskItems = snapshot.risks.slice(0, -1);
      return '波動與風險因子：\n' + lines(riskItems) + '\n\n' + snapshot.disclaimer;
    }
    if (/量能|成交量|量價|籌碼|obv|cvd|mfi/.test(q)) {
      return '量能觀察：\n' + sectionText(snapshot, '量能');
    }
    if (/指標|rsi|macd|kdj|stoch|cci|williams|tsi|訊號|動能/.test(q)) {
      return '動能與技術指標：\n' + sectionText(snapshot, '動能指標') + '\n\n趨勢與均線：\n' + sectionText(snapshot, '趨勢與均線');
    }
    if (/趨勢|方向|走勢|前景|強弱|怎麼看|均線|結構/.test(q)) {
      return '均線與近期結構：\n' + sectionText(snapshot, '趨勢與均線') + '\n\n訊號分布：多頭方向 ' + snapshot.signalMix.up + ' 項、中性 ' + snapshot.signalMix.flat + ' 項、空頭方向 ' + snapshot.signalMix.down + ' 項（機械化統計，非投資建議）。';
    }
    if (/分析|總結|綜合|報告|體檢|摘要|summary|全部/.test(q)) {
      var out = [snapshot.summary, ''];
      snapshot.sections.forEach(function (sec) { if (sec.title === '風險提醒') return; out.push('【' + sec.title + '】'); out.push(sec.items.join('\n')); });
      out.push(''); out.push(snapshot.disclaimer);
      return out.join('\n');
    }
    if (/^(hi|hello|你好|嗨|哈囉)/.test(q)) {
      return '你好！我是獨立圖表的圖表智能體，可以依目前載入的技術指標回答：均線位置與近期結構、近期高低點區、指標數值、量能表現與波動因子。也可以點「快速分析」直接產生完整報告。本工具只提供盤面事實，不提供買賣建議。';
    }
    return '我目前是規則式本機分析，只提供盤面事實：\n' + snapshot.summary + '\n\n你可以問我：均線位置與近期結構、近期高低點區、指標數值、量能表現或波動因子，或點「快速分析」看完整報告。';
  }

  function sampleWarning(snapshot) {
    var s = snapshot && snapshot.sample;
    if (!s || !(s.bars < 200)) return '';
    return '（注意：分析樣本僅 ' + s.bars + ' 根 K 線，統計代表性較低，以下僅供參考。）\n';
  }
  function answerQuestion(question, snapshot) {
    return sampleWarning(snapshot) + answerQuestionCore(question, snapshot);
  }

  function recentBarsText(candles, count) {
    if (!Array.isArray(candles) || !candles.length) return '';
    var start = Math.max(0, candles.length - (count || 40)), lines = [];
    function p(x) { return String(x).padStart(2, '0'); }
    for (var i = start; i < candles.length; i++) {
      var b = candles[i], d = new Date(b.time * 1000);
      lines.push((d.getFullYear() + '/' + p(d.getMonth() + 1) + '/' + p(d.getDate())) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) +
        ' O ' + fmt(b.open, 2) + ' H ' + fmt(b.high, 2) + ' L ' + fmt(b.low, 2) + ' C ' + fmt(b.close, 2) + ' V ' + fmt(b.volume == null ? 0 : b.volume, 0));
    }
    return lines.join('\n');
  }

  global.LWLabAgent = {
    QUICK_QUESTIONS: QUICK_QUESTIONS,
    buildSnapshot: buildSnapshot,
    buildReport: buildReport,
    answerQuestion: answerQuestion,
    recentBarsText: recentBarsText,
    buildStructure: buildStructure,
    structureText: structureText,
    structureMarks: structureMarks
  };
})(window);
