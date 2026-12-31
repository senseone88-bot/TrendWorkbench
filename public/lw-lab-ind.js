/* lw-lab-ind.js：獨立圖表的指標計算模組（純運算，不碰 DOM／圖表）
   對齊「智圖・專業看盤室」的 50 項核心指標與 4 項 TradingView 範本（tv_kdj／tv_avg_cost／tv_rsi_div／tv_coil），
   另加上 BTC_DFV 動態底部估值（鏈上基本面，需外部日線資料，由伺服器提供），共 51 組。
   全部以目前圖表 OHLCV 計算；少數原腳本需要外部資料或跨週期者，改用 OHLCV 近似並在 UI 標註（近似）。
   掛在 window.LWLabInd 供 lw-lab.js 使用。 */
(function (global) {
  'use strict';

  function filled(n, v) { var a = new Array(n); for (var i = 0; i < n; i++) a[i] = v; return a; }
  function valid(v) { return v != null && Number.isFinite(v); }

  function sma(values, period) {
    var out = filled(values.length, null), sum = 0;
    for (var i = 0; i < values.length; i++) { sum += values[i]; if (i >= period) sum -= values[i - period]; if (i >= period - 1) out[i] = sum / period; }
    return out;
  }
  function emaSeries(values, period) {
    var out = filled(values.length, null);
    if (values.length < period) return out;
    var k = 2 / (period + 1), sum = 0;
    for (var i = 0; i < period; i++) sum += values[i];
    out[period - 1] = sum / period;
    for (var j = period; j < values.length; j++) out[j] = values[j] * k + out[j - 1] * (1 - k);
    return out;
  }
  // 以首值起算的 EMA（用於週期大於資料筆數時，如 400 根資料的 Vegas 576/676）
  function emaLoose(values, period) {
    if (values.length >= period) return emaSeries(values, period);
    var out = filled(values.length, null);
    if (!values.length) return out;
    var k = 2 / (period + 1);
    out[0] = values[0];
    for (var i = 1; i < values.length; i++) out[i] = values[i] * k + out[i - 1] * (1 - k);
    return out;
  }
  function wmaSeries(values, period) {
    var out = filled(values.length, null), denom = period * (period + 1) / 2;
    if (values.length < period) return out;
    for (var i = period - 1; i < values.length; i++) {
      var sum = 0;
      for (var k = 0; k < period; k++) sum += values[i - k] * (period - k);
      out[i] = sum / denom;
    }
    return out;
  }
  function hmaSeries(values, period) {
    var half = Math.max(1, Math.floor(period / 2)), sqrtP = Math.max(1, Math.floor(Math.sqrt(period)));
    var wHalf = wmaSeries(values, half), wFull = wmaSeries(values, period);
    var diff = filled(values.length, null), first = -1;
    for (var i = 0; i < values.length; i++) if (wHalf[i] != null && wFull[i] != null) { diff[i] = 2 * wHalf[i] - wFull[i]; if (first < 0) first = i; }
    var out = filled(values.length, null);
    if (first < 0) return out;
    var w = wmaSeries(diff.slice(first), sqrtP);
    for (var k = 0; k < w.length; k++) if (w[k] != null) out[first + k] = w[k];
    return out;
  }
  function vwmaSeries(candles, period) {
    var out = filled(candles.length, null);
    for (var i = period - 1; i < candles.length; i++) {
      var pv = 0, vv = 0;
      for (var k = i - period + 1; k <= i; k++) { var v = candles[k].volume == null ? 0 : candles[k].volume; pv += candles[k].close * v; vv += v; }
      out[i] = vv > 0 ? pv / vv : null;
    }
    return out;
  }
  function almaSeries(values, period, offset, sigma) {
    var out = filled(values.length, null);
    if (values.length < period) return out;
    var m = offset * (period - 1), s = period / sigma, w = new Array(period), wsum = 0;
    for (var i = 0; i < period; i++) { var x = i - m; w[i] = Math.exp(-(x * x) / (2 * s * s)); wsum += w[i]; }
    for (var j = period - 1; j < values.length; j++) {
      var sum = 0;
      for (var k = 0; k < period; k++) sum += values[j - period + 1 + k] * w[k];
      out[j] = sum / wsum;
    }
    return out;
  }
  function rsiSeries(values, period) {
    var out = filled(values.length, null);
    if (values.length <= period) return out;
    var g = 0, l = 0;
    for (var i = 1; i <= period; i++) { var d = values[i] - values[i - 1]; if (d >= 0) g += d; else l -= d; }
    var ag = g / period, al = l / period;
    out[period] = al === 0 ? (ag === 0 ? 50 : 100) : 100 - 100 / (1 + ag / al);
    for (var j = period + 1; j < values.length; j++) {
      var dd = values[j] - values[j - 1];
      ag = (ag * (period - 1) + (dd > 0 ? dd : 0)) / period;
      al = (al * (period - 1) + (dd < 0 ? -dd : 0)) / period;
      out[j] = al === 0 ? (ag === 0 ? 50 : 100) : 100 - 100 / (1 + ag / al);
    }
    return out;
  }
  function macdSeries(values, fast, slow, signal) {
    var emaFast = emaSeries(values, fast), emaSlow = emaSeries(values, slow);
    var dif = filled(values.length, null), dea = filled(values.length, null), hist = filled(values.length, null), i;
    for (i = 0; i < values.length; i++) if (emaFast[i] != null && emaSlow[i] != null) dif[i] = emaFast[i] - emaSlow[i];
    var start = -1;
    for (i = 0; i < dif.length; i++) if (dif[i] != null) { start = i; break; }
    if (start >= 0 && dif.length - start >= signal) {
      var k = 2 / (signal + 1), sum = 0;
      for (var a = 0; a < signal; a++) sum += dif[start + a];
      dea[start + signal - 1] = sum / signal;
      for (var b = signal; b < dif.length - start; b++) dea[start + b] = dif[start + b] * k + dea[start + b - 1] * (1 - k);
    }
    for (i = 0; i < values.length; i++) if (dif[i] != null && dea[i] != null) hist[i] = dif[i] - dea[i];
    return { dif: dif, dea: dea, hist: hist };
  }
  function trueRange(candles) {
    var n = candles.length, tr = new Array(n).fill(0);
    for (var i = 0; i < n; i++) {
      var h = candles[i].high, l = candles[i].low, pc = i ? candles[i - 1].close : candles[i].close;
      tr[i] = Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
    }
    return tr;
  }
  // Wilder 平滑（RMA）
  function rma(values, period) {
    var out = filled(values.length, null);
    if (values.length < period) return out;
    var sum = 0, i;
    for (i = 0; i < period; i++) sum += values[i];
    out[period - 1] = sum / period;
    for (i = period; i < values.length; i++) out[i] = (out[i - 1] * (period - 1) + values[i]) / period;
    return out;
  }
  // 對含前置 null 的陣列做 RMA（從第一個有效值起算）
  function rmaSeg(arr, period) {
    var out = filled(arr.length, null), first = 0;
    while (first < arr.length && arr[first] == null) first++;
    if (arr.length - first < period) return out;
    var sum = 0, i;
    for (i = 0; i < period; i++) sum += arr[first + i];
    out[first + period - 1] = sum / period;
    for (i = first + period; i < arr.length; i++) out[i] = (out[i - 1] * (period - 1) + arr[i]) / period;
    return out;
  }
  function atrSeries(candles, period) { return rma(trueRange(candles), period); }
  function bollSeries(closes, period, mult) {
    var mid = sma(closes, period), upper = filled(closes.length, null), lower = filled(closes.length, null);
    for (var i = period - 1; i < closes.length; i++) {
      var m = mid[i], s = 0;
      for (var j = i - period + 1; j <= i; j++) { var d = closes[j] - m; s += d * d; }
      var sd = Math.sqrt(s / period);
      upper[i] = m + mult * sd; lower[i] = m - mult * sd;
    }
    return { mid: mid, upper: upper, lower: lower };
  }
  function kcSeries(closes, candles, period, mult) {
    var mid = emaSeries(closes, period), atr = atrSeries(candles, period);
    var upper = filled(closes.length, null), lower = filled(closes.length, null);
    for (var i = 0; i < closes.length; i++) if (mid[i] != null && atr[i] != null) { upper[i] = mid[i] + mult * atr[i]; lower[i] = mid[i] - mult * atr[i]; }
    return { mid: mid, upper: upper, lower: lower };
  }
  function donchianSeries(candles, period) {
    var n = candles.length, upper = filled(n, null), lower = filled(n, null), mid = filled(n, null);
    for (var i = period - 1; i < n; i++) {
      var hi = -Infinity, lo = Infinity;
      for (var j = i - period + 1; j <= i; j++) { if (candles[j].high > hi) hi = candles[j].high; if (candles[j].low < lo) lo = candles[j].low; }
      upper[i] = hi; lower[i] = lo; mid[i] = (hi + lo) / 2;
    }
    return { upper: upper, lower: lower, mid: mid };
  }
  function vwapSeries(candles, intraday) {
    var n = candles.length, out = filled(n, null), i;
    function typical(c) { return (c.high + c.low + c.close) / 3; }
    function vol(c) { return c.volume == null ? 0 : c.volume; }
    if (intraday) {
      var day = -1, pv = 0, vv = 0;
      for (i = 0; i < n; i++) {
        var key = Math.floor((candles[i].time + 28800) / 86400);
        if (key !== day) { day = key; pv = 0; vv = 0; }
        pv += typical(candles[i]) * vol(candles[i]); vv += vol(candles[i]);
        out[i] = vv > 0 ? pv / vv : typical(candles[i]);
      }
    } else {
      for (i = 0; i < n; i++) {
        var spv = 0, svv = 0, start = Math.max(0, i - 19);
        for (var k = start; k <= i; k++) { spv += typical(candles[k]) * vol(candles[k]); svv += vol(candles[k]); }
        out[i] = svv > 0 ? spv / svv : typical(candles[i]);
      }
    }
    return out;
  }
  // 標準 SuperTrend（既有 Supertrend(10,3)）
  function supertrendSeries(candles, period, mult) {
    var n = candles.length, up = filled(n, null), down = filled(n, null), trend = filled(n, null);
    var atr = atrSeries(candles, period);
    var finalUpper = filled(n, null), finalLower = filled(n, null), dir = filled(n, 0), started = false;
    for (var i = 0; i < n; i++) {
      if (atr[i] == null || !Number.isFinite(atr[i])) continue;
      var hl2 = (candles[i].high + candles[i].low) / 2;
      var basicUpper = hl2 + mult * atr[i], basicLower = hl2 - mult * atr[i];
      if (!started) { finalUpper[i] = basicUpper; finalLower[i] = basicLower; dir[i] = 1; started = true; }
      else {
        var pu = finalUpper[i - 1], pl = finalLower[i - 1], pc = candles[i - 1].close;
        finalUpper[i] = (basicUpper < pu || pc > pu) ? basicUpper : pu;
        finalLower[i] = (basicLower > pl || pc < pl) ? basicLower : pl;
        if (dir[i - 1] === 1) dir[i] = candles[i].close < finalLower[i] ? -1 : 1;
        else dir[i] = candles[i].close > finalUpper[i] ? 1 : -1;
      }
      if (dir[i] === 1) up[i] = finalLower[i]; else down[i] = finalUpper[i];
      trend[i] = dir[i];
    }
    return { up: up, down: down, trend: trend };
  }
  // 智圖劇本（SuperTrend + 平均成本／買賣轉折／MA+EMA 維加斯）使用的 SuperTrend 寫法
  function superTrendScript(candles, period, mult) {
    var n = candles.length, up = filled(n, null), down = filled(n, null), trend = filled(n, 0);
    var atr = atrSeries(candles, period), finalUp = filled(n, null), finalDn = filled(n, null), dir = filled(n, 0), started = false;
    for (var i = 0; i < n; i++) {
      if (atr[i] == null || !Number.isFinite(atr[i])) continue;
      var src = (candles[i].high + candles[i].low) / 2;
      var basicUp = src - mult * atr[i], basicDn = src + mult * atr[i];
      if (!started) { finalUp[i] = basicUp; finalDn[i] = basicDn; dir[i] = 1; started = true; }
      else {
        var pu = finalUp[i - 1], pd = finalDn[i - 1], pc = candles[i - 1].close;
        finalUp[i] = pc > pu ? Math.max(basicUp, pu) : basicUp;
        finalDn[i] = pc < pd ? Math.min(basicDn, pd) : basicDn;
        var t = dir[i - 1];
        if (t === -1 && candles[i].close > pd) dir[i] = 1;
        else if (t === 1 && candles[i].close < pu) dir[i] = -1;
        else dir[i] = t;
      }
      if (dir[i] === 1) up[i] = finalUp[i]; else down[i] = finalDn[i];
      trend[i] = dir[i];
    }
    return { up: up, down: down, trend: trend };
  }
  function psarSeries(candles, step, maxStep) {
    var n = candles.length, out = filled(n, null);
    if (n < 2) return out;
    var up = candles[1].close >= candles[0].close;
    var ep = up ? Math.max(candles[0].high, candles[1].high) : Math.min(candles[0].low, candles[1].low);
    var sar = up ? Math.min(candles[0].low, candles[1].low) : Math.max(candles[0].high, candles[1].high);
    var af = step;
    out[0] = sar;
    for (var i = 1; i < n; i++) {
      sar = sar + af * (ep - sar);
      if (up) {
        sar = Math.min(sar, candles[i - 1].low, i >= 2 ? candles[i - 2].low : candles[i - 1].low);
        if (candles[i].low < sar) { up = false; sar = ep; ep = candles[i].low; af = step; }
        else if (candles[i].high > ep) { ep = candles[i].high; af = Math.min(af + step, maxStep); }
      } else {
        sar = Math.max(sar, candles[i - 1].high, i >= 2 ? candles[i - 2].high : candles[i - 1].high);
        if (candles[i].high > sar) { up = true; sar = ep; ep = candles[i].high; af = step; }
        else if (candles[i].low < ep) { ep = candles[i].low; af = Math.min(af + step, maxStep); }
      }
      out[i] = sar;
    }
    return out;
  }
  // 經典 KDJ（tw-enhance 邏輯：K/D 以 2/3,1/3 遞迴）
  function kdjSeries(candles, period) {
    var n = candles.length, K = filled(n, null), D = filled(n, null), J = filled(n, null), k = 50, d = 50;
    for (var i = 0; i < n; i++) {
      if (i < period - 1) continue;
      var hi = -Infinity, lo = Infinity;
      for (var j = i - period + 1; j <= i; j++) { if (candles[j].high > hi) hi = candles[j].high; if (candles[j].low < lo) lo = candles[j].low; }
      var rsv = hi > lo ? (candles[i].close - lo) / (hi - lo) * 100 : 50;
      k = (2 / 3) * k + (1 / 3) * rsv; d = (2 / 3) * d + (1 / 3) * k;
      K[i] = k; D[i] = d; J[i] = 3 * k - 2 * d;
    }
    return { K: K, D: D, J: J };
  }
  // TradingView 匯入 KDJ：RSV 以 Wilder RMA(3) 平滑
  function tvKdjSeries(candles, ilong, isig) {
    var n = candles.length, rsv = filled(n, null);
    for (var i = ilong - 1; i < n; i++) {
      var hi = -Infinity, lo = Infinity;
      for (var j = i - ilong + 1; j <= i; j++) { if (candles[j].high > hi) hi = candles[j].high; if (candles[j].low < lo) lo = candles[j].low; }
      rsv[i] = hi > lo ? 100 * ((candles[i].close - lo) / (hi - lo)) : 50;
    }
    var K = rmaSeg(rsv, isig), D = rmaSeg(K, isig), J = filled(n, null);
    for (var x = 0; x < n; x++) if (K[x] != null && D[x] != null) J[x] = 3 * K[x] - 2 * D[x];
    return { K: K, D: D, J: J };
  }
  function stochSeries(candles, kPeriod, dPeriod) {
    var n = candles.length, K = filled(n, null), D = filled(n, null), i;
    for (i = kPeriod - 1; i < n; i++) {
      var hi = -Infinity, lo = Infinity;
      for (var j = i - kPeriod + 1; j <= i; j++) { if (candles[j].high > hi) hi = candles[j].high; if (candles[j].low < lo) lo = candles[j].low; }
      K[i] = hi > lo ? (candles[i].close - lo) / (hi - lo) * 100 : 50;
    }
    var sum = 0, count = 0;
    for (i = kPeriod - 1; i < n; i++) {
      sum += K[i]; count++;
      if (count > dPeriod) { sum -= K[i - dPeriod]; count = dPeriod; }
      if (count === dPeriod) D[i] = sum / dPeriod;
    }
    return { K: K, D: D };
  }
  function dmiSeries(candles, diPeriod, adxPeriod) {
    var n = candles.length, plusDI = filled(n, null), minusDI = filled(n, null), adx = filled(n, null);
    if (n < diPeriod + 2) return { plusDI: plusDI, minusDI: minusDI, adx: adx };
    var tr = new Array(n).fill(0), pdm = new Array(n).fill(0), mdm = new Array(n).fill(0), i;
    for (i = 1; i < n; i++) {
      var upMove = candles[i].high - candles[i - 1].high, downMove = candles[i - 1].low - candles[i].low;
      pdm[i] = upMove > downMove && upMove > 0 ? upMove : 0;
      mdm[i] = downMove > upMove && downMove > 0 ? downMove : 0;
      tr[i] = Math.max(candles[i].high - candles[i].low, Math.abs(candles[i].high - candles[i - 1].close), Math.abs(candles[i].low - candles[i - 1].close));
    }
    tr[0] = candles[0].high - candles[0].low;
    var atr = rma(tr, diPeriod), ps = rma(pdm, diPeriod), ms = rma(mdm, diPeriod);
    var dx = filled(n, null);
    for (i = 0; i < n; i++) {
      if (atr[i] == null || atr[i] <= 0) continue;
      plusDI[i] = 100 * ps[i] / atr[i]; minusDI[i] = 100 * ms[i] / atr[i];
      var sum = plusDI[i] + minusDI[i];
      dx[i] = sum > 0 ? 100 * Math.abs(plusDI[i] - minusDI[i]) / sum : 0;
    }
    var firstDx = -1;
    for (i = 0; i < n; i++) if (dx[i] != null) { firstDx = i; break; }
    if (firstDx >= 0) {
      var seg = rma(dx.slice(firstDx), adxPeriod);
      for (i = 0; i < seg.length; i++) if (seg[i] != null) adx[firstDx + i] = seg[i];
    }
    return { plusDI: plusDI, minusDI: minusDI, adx: adx };
  }
  function obvSeries(candles) {
    var n = candles.length, obv = new Array(n).fill(0);
    for (var i = 1; i < n; i++) {
      var v = candles[i].volume == null ? 0 : candles[i].volume;
      obv[i] = obv[i - 1] + (candles[i].close > candles[i - 1].close ? v : candles[i].close < candles[i - 1].close ? -v : 0);
    }
    return obv;
  }
  function mfiSeries(candles, period) {
    var n = candles.length, out = filled(n, null);
    if (n <= period) return out;
    var tp = candles.map(function (c) { return (c.high + c.low + c.close) / 3; });
    var pos = new Array(n).fill(0), neg = new Array(n).fill(0), i;
    for (i = 1; i < n; i++) {
      var flow = tp[i] * (candles[i].volume == null ? 0 : candles[i].volume);
      if (tp[i] > tp[i - 1]) pos[i] = flow; else if (tp[i] < tp[i - 1]) neg[i] = flow;
    }
    var sumPos = 0, sumNeg = 0;
    for (i = 1; i < n; i++) {
      sumPos += pos[i]; sumNeg += neg[i];
      if (i > period) { sumPos -= pos[i - period]; sumNeg -= neg[i - period]; }
      if (i >= period) out[i] = sumNeg === 0 ? (sumPos === 0 ? 50 : 100) : 100 - 100 / (1 + sumPos / sumNeg);
    }
    return out;
  }
  function cciSeries(candles, period) {
    var n = candles.length, tp = candles.map(function (c) { return (c.high + c.low + c.close) / 3; });
    var m = sma(tp, period), out = filled(n, null);
    for (var i = period - 1; i < n; i++) {
      var md = 0; for (var j = i - period + 1; j <= i; j++) md += Math.abs(tp[j] - m[i]);
      md /= period;
      out[i] = md > 0 ? (tp[i] - m[i]) / (0.015 * md) : 0;
    }
    return out;
  }
  function wrSeries(candles, period) {
    var n = candles.length, out = filled(n, null);
    for (var i = period - 1; i < n; i++) {
      var hi = -Infinity, lo = Infinity;
      for (var j = i - period + 1; j <= i; j++) { if (candles[j].high > hi) hi = candles[j].high; if (candles[j].low < lo) lo = candles[j].low; }
      out[i] = hi > lo ? -100 * (hi - candles[i].close) / (hi - lo) : -50;
    }
    return out;
  }
  function rocSeries(closes, period) {
    var out = filled(closes.length, null);
    for (var i = period; i < closes.length; i++) { var prev = closes[i - period]; out[i] = prev !== 0 ? (closes[i] - prev) / prev * 100 : null; }
    return out;
  }
  function momSeries(closes, period) {
    var out = filled(closes.length, null);
    for (var i = period; i < closes.length; i++) out[i] = closes[i] - closes[i - period];
    return out;
  }
  // TSI（13,25）：動量做兩次 EMA 平滑
  function tsiSeries(values, shortP, longP) {
    var n = values.length, out = filled(n, null);
    if (n <= longP + shortP) return out;
    var pc = new Array(n).fill(0), absPc = new Array(n).fill(0);
    for (var i = 1; i < n; i++) { pc[i] = values[i] - values[i - 1]; absPc[i] = Math.abs(pc[i]); }
    var e1 = emaSeries(pc, longP), a1 = emaSeries(absPc, longP);
    var e2 = emaSeg(e1, shortP), a2 = emaSeg(a1, shortP);
    for (var x = 0; x < n; x++) if (e2[x] != null && a2[x] != null && a2[x] !== 0) out[x] = 100 * e2[x] / a2[x];
    return out;
  }
  function emaSeg(arr, period) {
    var out = filled(arr.length, null), first = 0;
    while (first < arr.length && arr[first] == null) first++;
    if (arr.length - first < period) return out;
    var k = 2 / (period + 1), sum = 0, i;
    for (i = 0; i < period; i++) sum += arr[first + i];
    out[first + period - 1] = sum / period;
    for (i = first + period; i < arr.length; i++) out[i] = arr[i] * k + out[i - 1] * (1 - k);
    return out;
  }
  function maDeviationSeries(closes, period) {
    var m = sma(closes, period), out = filled(closes.length, null);
    for (var i = 0; i < closes.length; i++) if (m[i] != null && m[i] !== 0) out[i] = (closes[i] - m[i]) / m[i] * 100;
    return out;
  }
  // 智圖：時段成交量累計（台北時間 08:00–14:00 日盤、15:00–05:00 夜盤，換時段歸零）
  function sessionVolCumSeries(candles) {
    var n = candles.length, out = filled(n, null), curKey = null, cum = 0;
    for (var i = 0; i < n; i++) {
      var local = candles[i].time + 28800;
      var dayIdx = Math.floor(local / 86400);
      var sec = ((local % 86400) + 86400) % 86400;
      var hour = sec / 3600;
      var sess = null;
      if (hour >= 8 && hour < 14) sess = 'D' + dayIdx;
      else if (hour >= 15 || hour < 5) sess = 'N' + (hour >= 15 ? dayIdx : dayIdx - 1);
      if (!sess) { curKey = null; cum = 0; out[i] = null; continue; }
      if (sess !== curKey) { curKey = sess; cum = 0; }
      cum += (candles[i].volume == null ? 0 : candles[i].volume);
      out[i] = cum;
    }
    return out;
  }
  // 智圖 24 小時成交量腳本：以價×量在 24 小時視窗內加總
  function rollingVolume24h(candles) {
    var n = candles.length, out = filled(n, null), left = 0, sum = 0;
    for (var i = 0; i < n; i++) {
      var cv = candles[i].close * (candles[i].volume == null ? 0 : candles[i].volume);
      sum += cv;
      while (left < i && candles[left].time < candles[i].time - 86400) { sum -= candles[left].close * (candles[left].volume == null ? 0 : candles[left].volume); left++; }
      out[i] = sum;
    }
    return out;
  }
  // 實際累積成交量 CVD（以 K 線漲跌方向近似）
  function cvdSeries(candles) {
    var n = candles.length, out = new Array(n).fill(0);
    for (var i = 1; i < n; i++) {
      var v = candles[i].volume == null ? 0 : candles[i].volume;
      var delta = candles[i].close >= candles[i].open ? v : -v;
      out[i] = out[i - 1] + delta;
    }
    return out;
  }
  // RSI 背離（僅常規背離，pivot lookback 左右各 5、間距 5–60 根）
  function rsiDivergence(rsi, candles, lbL, lbR, rangeLower, rangeUpper) {
    var n = rsi.length, bull = new Array(n).fill(false), bear = new Array(n).fill(false);
    var pivLow = [], pivHigh = [], c, j, ok;
    for (c = lbL; c < n - lbR; c++) {
      if (rsi[c] == null) continue;
      ok = true;
      for (j = c - lbL; j <= c + lbR; j++) { if (j === c) continue; if (rsi[j] == null || rsi[j] < rsi[c] || (j < c && rsi[j] <= rsi[c])) { if (rsi[j] != null && (rsi[j] < rsi[c] || (j < c && rsi[j] === rsi[c]))) { ok = false; break; } } }
      if (ok) pivLow.push(c);
      ok = true;
      for (j = c - lbL; j <= c + lbR; j++) { if (j === c) continue; if (rsi[j] == null || rsi[j] > rsi[c]) { ok = false; break; } }
      if (ok) pivHigh.push(c);
    }
    function compare(pivs, isLow) {
      for (var k = 1; k < pivs.length; k++) {
        var p1 = pivs[k - 1], p2 = pivs[k], dist = p2 - p1;
        if (dist < rangeLower || dist > rangeUpper) continue;
        if (isLow) {
          if (candles[p2].low < candles[p1].low && rsi[p2] > rsi[p1]) bull[p2] = true;
        } else {
          if (candles[p2].high > candles[p1].high && rsi[p2] < rsi[p1]) bear[p2] = true;
        }
      }
    }
    compare(pivLow, true); compare(pivHigh, false);
    return { bull: bull, bear: bear };
  }
  function emaScalperCalc(closes) {
    var n = closes.length, ema = emaSeries(closes, 20), buy = new Array(n).fill(false), sell = new Array(n).fill(false);
    for (var i = 1; i < n; i++) {
      if (ema[i] == null || ema[i - 1] == null) continue;
      if (closes[i] > ema[i] && closes[i - 1] <= ema[i - 1]) buy[i] = true;
      if (closes[i] < ema[i] && closes[i - 1] >= ema[i - 1]) sell[i] = true;
    }
    return { ema: ema, buy: buy, sell: sell };
  }
  function crossCalc(fast, slow) {
    var n = fast.length, buy = new Array(n).fill(false), sell = new Array(n).fill(false), cross = new Array(n).fill(false);
    for (var i = 1; i < n; i++) {
      if (fast[i] == null || slow[i] == null || fast[i - 1] == null || slow[i - 1] == null) continue;
      if (fast[i] > slow[i] && fast[i - 1] <= slow[i - 1]) { buy[i] = true; cross[i] = true; }
      else if (fast[i] < slow[i] && fast[i - 1] >= slow[i - 1]) { sell[i] = true; cross[i] = true; }
    }
    return { buy: buy, sell: sell, cross: cross };
  }
  function buySellSignalCalc(closes, atr) {
    var n = closes.length, fast = emaSeries(closes, 5), slow = emaSeries(closes, 13), cs = crossCalc(fast, slow);
    var stop = filled(n, null), target = filled(n, null), seg = null;
    for (var i = 0; i < n; i++) {
      if (cs.buy[i] && atr[i] != null) seg = { end: i + 19, stop: closes[i] - atr[i] * 0.5, target: closes[i] + atr[i] * 0.5 * 3 };
      else if (cs.sell[i] && atr[i] != null) seg = { end: i + 19, stop: closes[i] + atr[i] * 0.5, target: closes[i] - atr[i] * 0.5 * 3 };
      if (seg && i <= seg.end) { stop[i] = seg.stop; target[i] = seg.target; } else if (seg && i > seg.end) seg = null;
    }
    return { fast: fast, slow: slow, buy: cs.buy, sell: cs.sell, stop: stop, target: target };
  }
  function windowAvg(values, win) {
    var n = values.length, out = filled(n, null), start = Math.max(0, n - win), sum = 0;
    for (var i = start; i < n; i++) sum += values[i];
    var avg = sum / Math.max(1, n - start);
    for (var j = start; j < n; j++) out[j] = avg;
    return out;
  }
  // 動態線性回歸通道（linreg_channel／tv_trend_channel 共用）
  function linregChannel(candles, upperMult, lowerMult) {
    var n = candles.length, upper = filled(n, null), mid = filled(n, null), lower = filled(n, null);
    var start = 0;
    for (var i = 1; i < n; i++) {
      var L = i - start + 1;
      if (L < 2) continue;
      var sumX = 0, sumY = 0, sumXX = 0, sumXY = 0, j, y, x;
      for (j = 0; j < L; j++) { y = candles[start + j].close; x = j + 1; sumX += x; sumY += y; sumXX += x * x; sumXY += x * y; }
      var denom = L * sumXX - sumX * sumX;
      if (!denom) continue;
      var slope = (L * sumXY - sumX * sumY) / denom;
      var intercept = (sumY - slope * sumX) / L;
      var lineEnd = intercept + slope * L;
      var ss = 0;
      for (j = 0; j < L; j++) { var resid = candles[start + j].close - (intercept + slope * (j + 1)); ss += resid * resid; }
      var std = Math.sqrt(ss / Math.max(1, L - 1));
      mid[i] = lineEnd; upper[i] = lineEnd + upperMult * std; lower[i] = lineEnd - lowerMult * std;
      if ((candles[i].close > upper[i] || candles[i].close < lower[i]) && i < n - 1) start = i;
    }
    return { upper: upper, mid: mid, lower: lower };
  }
  // 自動偵測交易動能區間（Adaptive Market Profile 近似：最佳回歸週期＋通道＋POC）
  function momentumRangeSeries(candles, devMult) {
    var n = candles.length, upper = filled(n, null), mid = filled(n, null), lower = filled(n, null), poc = filled(n, null);
    var candidates = [50, 100, 150, 200, 250, 300, 350, 400, 450, 500, 550, 600, 650, 700, 750, 800, 850, 900, 950].filter(function (L) { return L <= n; });
    if (!candidates.length) return { upper: upper, mid: mid, lower: lower, poc: poc };
    var best = null;
    candidates.forEach(function (L) {
      var start = n - L, sx = 0, sy = 0, sxx = 0, sxy = 0, j, x, y;
      for (j = 0; j < L; j++) { x = j + 1; y = candles[start + j].close; sx += x; sy += y; sxx += x * x; sxy += x * y; }
      var den = L * sxx - sx * sx; if (!den) return;
      var slope = (L * sxy - sx * sy) / den, intercept = (sy - slope * sx) / L;
      var sdx = 0, sdy = 0, sdxy = 0, mx = (L + 1) / 2, my = sy / L;
      for (var k = 0; k < L; k++) { var dx = (k + 1) - mx, dy = candles[start + k].close - my; sdx += dx * dx; sdy += dy * dy; sdxy += dx * dy; }
      var r = sdx > 0 && sdy > 0 ? sdxy / Math.sqrt(sdx * sdy) : 0;
      if (!best || Math.abs(r) > Math.abs(best.r)) best = { L: L, r: r, slope: slope, intercept: intercept };
    });
    if (!best) return { upper: upper, mid: mid, lower: lower, poc: poc };
    var L = best.L, start = n - L, slope = best.slope, intercept = best.intercept;
    var ss = 0;
    for (var q = 0; q < L; q++) { var rv = candles[start + q].close - (intercept + slope * (q + 1)); ss += rv * rv; }
    var std = Math.sqrt(ss / Math.max(1, L - 1));
    for (var i = start; i < n; i++) { var m = intercept + slope * (i - start + 1); mid[i] = m; upper[i] = m + devMult * std; lower[i] = m - devMult * std; }
    var hi = -Infinity, lo = Infinity, a;
    for (a = start; a < n; a++) { if (candles[a].high > hi) hi = candles[a].high; if (candles[a].low < lo) lo = candles[a].low; }
    var bins = 24, vols = new Array(bins).fill(0);
    if (hi > lo) for (a = start; a < n; a++) {
      var price = (candles[a].high + candles[a].low + candles[a].close) / 3;
      var bi = Math.min(bins - 1, Math.max(0, Math.floor((price - lo) / (hi - lo) * bins)));
      vols[bi] += candles[a].volume == null ? 0 : candles[a].volume;
    }
    var maxBin = 0, maxV = -1;
    for (var u = 0; u < bins; u++) if (vols[u] > maxV) { maxV = vols[u]; maxBin = u; }
    var pocPrice = hi > lo ? lo + (maxBin + 0.5) * (hi - lo) / bins : candles[n - 1].close;
    for (var v = start; v < n; v++) poc[v] = pocPrice;
    return { upper: upper, mid: mid, lower: lower, poc: poc };
  }
  // ZigZag（ATR(10) × deviation 3 的反轉門檻）
  function zigzagPivots(candles, atrMult) {
    var n = candles.length, atr = atrSeries(candles, 10), pivots = [];
    // 不足 3 根 K 線時做不出反轉判定，改用最低／最高點當兩個參考點，
    // 讓 Fibonacci 在回放最前面幾根 K 線時仍畫得出位階。
    if (n < 3) {
      if (n < 1) return pivots;
      var lo0 = candles[0].low, hi0 = candles[0].high, loI0 = 0, hiI0 = 0, k0;
      for (k0 = 1; k0 < n; k0++) {
        if (candles[k0].low < lo0) { lo0 = candles[k0].low; loI0 = k0; }
        if (candles[k0].high > hi0) { hi0 = candles[k0].high; hiI0 = k0; }
      }
      var loP0 = { idx: loI0, price: lo0, type: 'low' }, hiP0 = { idx: hiI0, price: hi0, type: 'high' };
      return loI0 <= hiI0 ? [loP0, hiP0] : [hiP0, loP0];
    }
    var dir = 0, hiPrice = candles[0].high, hiIdx = 0, loPrice = candles[0].low, loIdx = 0, i;
    for (i = 1; i < n; i++) {
      var c = candles[i];
      var thr = Math.max((atr[i] != null && Number.isFinite(atr[i]) ? atr[i] : c.close * 0.01) * atrMult, c.close * 0.002);
      if (dir === 0) {
        if (c.high - loPrice >= thr) { dir = 1; hiPrice = c.high; hiIdx = i; }
        else if (hiPrice - c.low >= thr) { dir = -1; loPrice = c.low; loIdx = i; }
        else { if (c.high > hiPrice) { hiPrice = c.high; hiIdx = i; } if (c.low < loPrice) { loPrice = c.low; loIdx = i; } }
        continue;
      }
      if (dir === 1) {
        if (c.high > hiPrice) { hiPrice = c.high; hiIdx = i; }
        if (hiPrice - c.low >= thr) {
          if (!pivots.length || pivots[pivots.length - 1].idx !== hiIdx) pivots.push({ idx: hiIdx, price: hiPrice, type: 'high' });
          dir = -1; loPrice = c.low; loIdx = i;
        }
      } else {
        if (c.low < loPrice) { loPrice = c.low; loIdx = i; }
        if (c.high - loPrice >= thr) {
          if (!pivots.length || pivots[pivots.length - 1].idx !== loIdx) pivots.push({ idx: loIdx, price: loPrice, type: 'low' });
          dir = 1; hiPrice = c.high; hiIdx = i;
        }
      }
    }
    if (dir === 1 && hiIdx > (pivots.length ? pivots[pivots.length - 1].idx : -1)) pivots.push({ idx: hiIdx, price: hiPrice, type: 'high' });
    if (dir === -1 && loIdx > (pivots.length ? pivots[pivots.length - 1].idx : -1)) pivots.push({ idx: loIdx, price: loPrice, type: 'low' });
    if (pivots.length < 2) {
      var gHi = -Infinity, gHiI = 0, gLo = Infinity, gLoI = 0;
      for (i = 0; i < n; i++) { if (candles[i].high > gHi) { gHi = candles[i].high; gHiI = i; } if (candles[i].low < gLo) { gLo = candles[i].low; gLoI = i; } }
      var a = gLoI <= gHiI ? { idx: gLoI, price: gLo, type: 'low' } : { idx: gHiI, price: gHi, type: 'high' };
      var b = gLoI <= gHiI ? { idx: gHiI, price: gHi, type: 'high' } : { idx: gLoI, price: gLo, type: 'low' };
      return a.idx === b.idx ? [{ idx: 0, price: candles[0].close, type: 'low' }, { idx: n - 1, price: candles[n - 1].close, type: 'high' }] : [a, b];
    }
    return pivots;
  }
  function fibArrays(n, pivots, levels) {
    // 可見 K 線不足時 ZigZag 湊不出兩個轉折點，Fibonacci 會取到 undefined.price 拋例外，
    // 整頁指標計算就中斷了（K 線回放到最前面 1～2 根時必定踩到，畫面會停在原地不動）。
    // 寧可畫不出位階，也不要讓回放迴圈被例外打斷。
    if (!pivots || pivots.length < 2) {
      return levels.map(function (m) { return { level: m, values: filled(n, null) }; });
    }
    var startP = pivots[0], endP = pivots[1];
    var startPrice = endP.price, endPrice = startP.price;
    var height = (startPrice > endPrice ? -1 : 1) * Math.abs(startPrice - endPrice);
    var fromIdx = Math.min(startP.idx, endP.idx);
    return levels.map(function (m) {
      var price = startPrice + height * m, arr = filled(n, null);
      for (var i = fromIdx; i < n; i++) arr[i] = price;
      return { level: m, values: arr };
    });
  }
  // 自動箱型標定：亞洲時段（台北 18:00–02:00）區間高／低／中線
  function asiaSessionLevels(candles) {
    var n = candles.length, hiA = filled(n, null), loA = filled(n, null), midA = filled(n, null);
    var refHi = null, refLo = null, key = null;
    for (var i = 0; i < n; i++) {
      var local = candles[i].time + 28800;
      var dayIdx = Math.floor(local / 86400);
      var sec = ((local % 86400) + 86400) % 86400;
      var hour = sec / 3600;
      if (!(hour >= 18 || hour < 2)) { key = null; refHi = null; refLo = null; continue; }
      var sKey = hour >= 18 ? dayIdx : dayIdx - 1;
      if (sKey !== key) { key = sKey; refHi = candles[i].high; refLo = candles[i].low; }
      else { if (candles[i].high > refHi) refHi = candles[i].high; if (candles[i].low < refLo) refLo = candles[i].low; }
      hiA[i] = refHi; loA[i] = refLo; midA[i] = (refHi + refLo) / 2;
    }
    return { high: hiA, low: loA, mid: midA };
  }
  // 智能資金突破通道（AlgoAlpha 邏輯近似：標準化波動擠壓→通道形成→強勢突破）
  function breakoutChannelCalc(candles) {
    var n = candles.length, top = filled(n, null), bot = filled(n, null), mid = filled(n, null);
    var upBreak = new Array(n).fill(false), downBreak = new Array(n).fill(false);
    var NORM = 100, LEN = 14;
    if (n < NORM + LEN * 2 + 5) return { top: top, bot: bot, mid: mid, upBreak: upBreak, downBreak: downBreak };
    var norm = filled(n, null), i, j;
    for (i = NORM - 1; i < n; i++) {
      var h = -Infinity, l = Infinity;
      for (j = i - NORM + 1; j <= i; j++) { if (candles[j].high > h) h = candles[j].high; if (candles[j].low < l) l = candles[j].low; }
      norm[i] = h > l ? (candles[i].close - l) / (h - l) : 0.5;
    }
    var vol = filled(n, null);
    for (i = NORM - 1 + LEN; i < n; i++) {
      var from = i - LEN + 1;
      if (norm[from] == null) continue;
      var mean = 0, a;
      for (a = from; a <= i; a++) mean += norm[a];
      mean /= LEN;
      var sq = 0;
      for (a = from; a <= i; a++) { var d = norm[a] - mean; sq += d * d; }
      vol[i] = Math.sqrt(sq / LEN);
    }
    var upper = filled(n, null), lower = filled(n, null), firstVol = NORM - 1 + LEN;
    for (i = firstVol + LEN; i < n; i++) {
      if (vol[i] == null || vol[i - LEN] == null) continue;
      var maxIdx = i, minIdx = i;
      for (j = 1; j <= LEN; j++) { var idx = i - j; if (vol[idx] > vol[maxIdx]) maxIdx = idx; if (vol[idx] < vol[minIdx]) minIdx = idx; }
      upper[i] = (LEN - (i - maxIdx)) / LEN;
      lower[i] = (LEN - (i - minIdx)) / LEN;
    }
    var events = [], boxes = [], squeezeAt = null;
    for (var t = firstVol + LEN + 1; t < n; t++) {
      if (upper[t] == null || upper[t - 1] == null || lower[t] == null || lower[t - 1] == null) continue;
      var crossUL = upper[t - 1] <= lower[t - 1] && upper[t] > lower[t];
      var crossLU = lower[t - 1] <= upper[t - 1] && lower[t] > upper[t];
      if (crossLU) squeezeAt = t;
      var duration = squeezeAt == null ? 1 : Math.max(t - squeezeAt, 1);
      var avgCO = (candles[t].close + candles[t].open) / 2;
      for (var b = boxes.length - 1; b >= 0; b--) {
        var bx = boxes[b];
        if (avgCO > bx.top) { bx.end = t; upBreak[t] = true; boxes.splice(b, 1); }
        else if (avgCO < bx.bot) { bx.end = t; downBreak[t] = true; boxes.splice(b, 1); }
      }
      if (crossUL && duration > 10) {
        var leftBar = t - duration, hh = -Infinity, ll = Infinity;
        for (var z = leftBar; z <= t; z++) { if (candles[z].high > hh) hh = candles[z].high; if (candles[z].low < ll) ll = candles[z].low; }
        var can = true;
        for (var q2 = 0; q2 < boxes.length; q2++) if (hh > boxes[q2].bot && ll < boxes[q2].top) { can = false; break; }
        if (can) { var ev = { top: hh, bot: ll, left: leftBar, end: null }; boxes.push(ev); events.push(ev); }
      }
    }
    events.forEach(function (ev) {
      var end = ev.end == null ? n - 1 : ev.end - 1;
      for (var k = Math.max(0, ev.left); k <= end && k < n; k++) {
        if (top[k] == null) top[k] = ev.top;
        if (bot[k] == null) bot[k] = ev.bot;
        mid[k] = (top[k] + bot[k]) / 2;
      }
    });
    return { top: top, bot: bot, mid: mid, upBreak: upBreak, downBreak: downBreak };
  }
  // TW 底部擠壓策略（只算訊號與停損/移停，不下單）
  function twBottomSqueezeCalc(candles, closes, obv, atr) {
    var n = candles.length;
    var out = { ma1: sma(closes, 5), ma2: sma(closes, 10), ma3: sma(closes, 20), ma4: sma(closes, 60), initSL: filled(n, null), trailSL: filled(n, null), go: new Array(n).fill(false) };
    var maMaxA = filled(n, null), maMinA = filled(n, null);
    var bb = bollSeries(closes, 20, 2);
    var bbWidth = filled(n, null), bbRankOk = new Array(n).fill(false), bottomOk = new Array(n).fill(false);
    var volAvg = sma(candles.map(function (c) { return c.volume == null ? 0 : c.volume; }), 20);
    var obvAvg = sma(obv, 10);
    var volBurst = new Array(n).fill(false), obvOk = new Array(n).fill(false), strongOk = new Array(n).fill(false), maSqz = new Array(n).fill(false);
    var i, j;
    for (i = 0; i < n; i++) {
      if (out.ma1[i] != null && out.ma2[i] != null && out.ma3[i] != null && out.ma4[i] != null) {
        maMaxA[i] = Math.max(out.ma1[i], out.ma2[i], out.ma3[i], out.ma4[i]);
        maMinA[i] = Math.min(out.ma1[i], out.ma2[i], out.ma3[i], out.ma4[i]);
        if (out.ma3[i] > 0) maSqz[i] = (maMaxA[i] - maMinA[i]) / out.ma3[i] * 100 <= 4.5;
      }
      if (bb.mid[i] != null && bb.mid[i] > 0) bbWidth[i] = (bb.upper[i] - bb.lower[i]) / bb.mid[i];
    }
    for (i = 0; i < n; i++) {
      if (i >= 60 + 19 && bbWidth[i] != null) {
        var wlo = Infinity, whi = -Infinity;
        for (j = i - 59; j <= i; j++) { if (bbWidth[j] == null) continue; if (bbWidth[j] < wlo) wlo = bbWidth[j]; if (bbWidth[j] > whi) whi = bbWidth[j]; }
        var rank = whi > wlo ? (bbWidth[i] - wlo) / (whi - wlo) : 0.5;
        bbRankOk[i] = rank <= 0.35;
      }
      if (i >= 119) {
        var hh = -Infinity, ll = Infinity;
        for (j = i - 119; j <= i; j++) { if (candles[j].high > hh) hh = candles[j].high; if (candles[j].low < ll) ll = candles[j].low; }
        var pos = hh > ll ? (closes[i] - ll) / (hh - ll) : 0.5;
        bottomOk[i] = pos <= 0.45;
      }
      var v = candles[i].volume == null ? 0 : candles[i].volume;
      if (volAvg[i] != null && v >= volAvg[i] * 1.5) volBurst[i] = true;
      if (obvAvg[i] != null && obv[i] > obvAvg[i]) obvOk[i] = true;
      var rng = Math.max(candles[i].high - candles[i].low, 1e-9);
      var closePos = (closes[i] - candles[i].low) / rng;
      strongOk[i] = closes[i] > candles[i].open && closePos >= 0.6;
    }
    var cond = new Array(n).fill(false);
    for (i = 0; i < n; i++) cond[i] = maSqz[i] && bbRankOk[i] && bottomOk[i];
    var goSignal = new Array(n).fill(false);
    for (i = 1; i < n; i++) {
      var was = cond[i - 1] || cond[i - 2] || cond[i - 3];
      if (was && maMaxA[i - 1] != null && closes[i] > maMaxA[i - 1] && volBurst[i] && obvOk[i] && strongOk[i]) goSignal[i] = true;
    }
    var inPos = false, entryIdx = -1, initSL = null, trailSL = null, peakHigh = null;
    for (i = 0; i < n; i++) {
      if (!inPos && goSignal[i] && maMinA[i - 1] != null && atr[i] != null) {
        inPos = true; entryIdx = i;
        var rawSL = Math.min(maMinA[i - 1], candles[i].low);
        initSL = rawSL * (1 - 0.015); peakHigh = candles[i].high; trailSL = initSL;
        out.go[i] = true;
      }
      if (inPos) {
        if (i > entryIdx) {
          peakHigh = Math.max(peakHigh, candles[i].high);
          var dyn = atr[i] != null ? peakHigh - atr[i] * 2.5 : trailSL;
          trailSL = Math.max(trailSL, initSL, dyn);
        }
        out.initSL[i] = initSL; out.trailSL[i] = trailSL;
        if (i > entryIdx && candles[i].low <= trailSL) { inPos = false; }
      }
    }
    return out;
  }
  // 馬丁格爾 DCA：每月 15 日起第一根買入固定金額，畫平均持倉成本
  function dcaAvgCost(candles, quoteSize) {
    var n = candles.length, out = filled(n, null), qty = 0, cost = 0, lastMonth = null;
    for (var i = 0; i < n; i++) {
      var local = candles[i].time + 28800;
      var d = new Date(local * 1000);
      var key = d.getUTCFullYear() * 12 + d.getUTCMonth();
      var dom = d.getUTCDate();
      if (key !== lastMonth && dom >= 15) { lastMonth = key; qty += quoteSize / candles[i].close; cost += quoteSize; }
      if (qty > 0) out[i] = cost / qty;
    }
    return out;
  }
  // 錨定成交量分佈（最近 lookback 根、rows 層、valueArea%）
  function volumeProfileCalc(candles, lookback, rows, valueAreaPct) {
    var n = candles.length, poc = filled(n, null), vah = filled(n, null), val = filled(n, null);
    var start = Math.max(0, n - lookback), i;
    if (n - start < 2) return { poc: poc, vah: vah, val: val };
    var hi = -Infinity, lo = Infinity;
    for (i = start; i < n; i++) { if (candles[i].high > hi) hi = candles[i].high; if (candles[i].low < lo) lo = candles[i].low; }
    if (!(hi > lo)) return { poc: poc, vah: vah, val: val };
    var bins = new Array(rows).fill(0), total = 0;
    for (i = start; i < n; i++) {
      var price = (candles[i].high + candles[i].low + candles[i].close) / 3;
      var bi = Math.min(rows - 1, Math.max(0, Math.floor((price - lo) / (hi - lo) * rows)));
      var v = candles[i].volume == null ? 0 : candles[i].volume;
      bins[bi] += v; total += v;
    }
    var pocBin = 0;
    for (i = 1; i < rows; i++) if (bins[i] > bins[pocBin]) pocBin = i;
    var loBin = pocBin, hiBin = pocBin, acc = bins[pocBin], target = total * (valueAreaPct / 100);
    while (acc < target && (loBin > 0 || hiBin < rows - 1)) {
      var upNext = hiBin < rows - 1 ? bins[hiBin + 1] : -1;
      var dnNext = loBin > 0 ? bins[loBin - 1] : -1;
      if (upNext >= dnNext) { hiBin++; acc += bins[hiBin]; } else { loBin--; acc += bins[loBin]; }
    }
    var step = (hi - lo) / rows;
    var pocPrice = lo + (pocBin + 0.5) * step, vahPrice = lo + (hiBin + 1) * step, valPrice = lo + loBin * step;
    for (i = start; i < n; i++) { poc[i] = pocPrice; vah[i] = vahPrice; val[i] = valPrice; }
    return { poc: poc, vah: vah, val: val };
  }
  function rangeExtremesCalc(candles, from, to) {
    var n = candles.length, hi = filled(n, null), lo = filled(n, null);
    from = Math.max(0, from); to = Math.min(n - 1, to);
    if (to <= from) return { high: hi, low: lo };
    var h = -Infinity, l = Infinity;
    for (var i = from; i <= to; i++) { if (candles[i].high > h) h = candles[i].high; if (candles[i].low < l) l = candles[i].low; }
    for (var j = from; j <= to; j++) { hi[j] = h; lo[j] = l; }
    return { high: hi, low: lo };
  }
  // 交易計畫（近似）：依 MACD 動量＋EMA20 判方向，以近期擺動高低＋ATR 推入場區／確認價／止損／兩檔目標
  function tradePlanCalc(candles, closes, ema20, macd, atr) {
    var n = candles.length, keys = ['entryTop', 'entryBot', 'confirm', 'stop', 'target1', 'target2'], out = {};
    keys.forEach(function (k) { out[k] = filled(n, null); });
    if (n < 25) return out;
    var last = n - 1, c = closes[last], atrVal = valid(atr[last]) ? atr[last] : c * 0.01;
    var swingHi = -Infinity, swingLo = Infinity;
    for (var i = Math.max(0, n - 20); i < n; i++) { if (candles[i].high > swingHi) swingHi = candles[i].high; if (candles[i].low < swingLo) swingLo = candles[i].low; }
    var range = swingHi - swingLo || atrVal * 2;
    var bearish = macd.hist[last] != null && macd.hist[last] < 0 && ema20[last] != null && c <= ema20[last];
    var levels;
    if (bearish) {
      var confirm = swingLo, stop = swingHi + atrVal * 0.5, risk = Math.max(stop - confirm, atrVal * 0.5);
      levels = { entryTop: swingLo + range * 0.618, entryBot: swingLo + range * 0.382, confirm: confirm, stop: stop, target1: confirm - risk * 1.5, target2: confirm - risk * 3 };
    } else {
      var confirm2 = swingHi, stop2 = swingLo - atrVal * 0.5, risk2 = Math.max(confirm2 - stop2, atrVal * 0.5);
      levels = { entryTop: swingLo + range * 0.618, entryBot: swingLo + range * 0.382, confirm: confirm2, stop: stop2, target1: confirm2 + risk2 * 1.5, target2: confirm2 + risk2 * 3 };
    }
    var from = Math.max(0, n - 60);
    keys.forEach(function (k) { for (var j = from; j < n; j++) out[k][j] = levels[k]; });
    return out;
  }
  // Coil Reclaim：日線天花板（陽線後接陰線，兩根實體最高點）／地板（陰線後接陽線，兩根實體最低點）
  function coilCalc(candles, intraday) {
    var n = candles.length, ceilingA = filled(n, null), floorA = filled(n, null);
    var groups = [], i;
    if (!intraday) {
      for (i = 0; i < n; i++) groups.push({ start: i, end: i, open: candles[i].open, high: candles[i].high, low: candles[i].low, close: candles[i].close });
    } else {
      var cur = null, curKey = null;
      for (i = 0; i < n; i++) {
        var key = Math.floor((candles[i].time + 28800) / 86400);
        if (!cur || key !== curKey) {
          if (cur) groups.push(cur);
          cur = { start: i, end: i, open: candles[i].open, high: candles[i].high, low: candles[i].low, close: candles[i].close }; curKey = key;
        } else {
          cur.end = i; if (candles[i].high > cur.high) cur.high = candles[i].high;
          if (candles[i].low < cur.low) cur.low = candles[i].low; cur.close = candles[i].close;
        }
      }
      if (cur) groups.push(cur);
    }
    var ceilings = [], floors = [];
    groups.forEach(function (g, gi) {
      var prev = gi > 0 ? groups[gi - 1] : null;
      if (prev) {
        var prevBull = prev.close > prev.open, prevBear = prev.close < prev.open, curBull = g.close > g.open, curBear = g.close < g.open;
        if (prevBull && curBear) {
          ceilings.push(Math.max(Math.max(prev.open, prev.close), Math.max(g.open, g.close)));
          if (ceilings.length > 2) ceilings.shift();
        }
        if (prevBear && curBull) {
          floors.push(Math.min(Math.min(prev.open, prev.close), Math.min(g.open, g.close)));
          if (floors.length > 2) floors.shift();
        }
      }
      ceilings = ceilings.filter(function (lvl) { return g.close <= lvl; });
      floors = floors.filter(function (lvl) { return g.close >= lvl; });
      var cAbove = null, fBelow = null;
      ceilings.forEach(function (lvl) { if (lvl >= g.close && (cAbove == null || lvl < cAbove)) cAbove = lvl; });
      floors.forEach(function (lvl) { if (lvl <= g.close && (fBelow == null || lvl > fBelow)) fBelow = lvl; });
      for (var k = g.start; k <= g.end; k++) { ceilingA[k] = cAbove; floorA[k] = fBelow; }
    });
    return { ceiling: ceilingA, floor: floorA };
  }

  // BTC_DFV 動態底部估值（3.11.32）
  // 資料由伺服器 /api/btc-dfv 提供（鏈上基本面日線），這裡只做「日線估值 → 圖表 K 線」的對齊與衍生值。
  // 對齊規則：每根 K 線取「可用時間 <= K 線時間」的最新一筆估值，估值本身在資料日隔天才可用，
  // 因此不會用到未確認的資料（與原 Pine 腳本的 [1] 確認邏輯一致，無前視）。
  function btcDfvCalc(candles, payload) {
    var n = candles.length;
    var out = {
      floor: filled(n, null), cost: filled(n, null), upper: filled(n, null), lower: filled(n, null),
      distance: filled(n, null), ready: false, reason: '', status: '', lagDays: null, warnings: []
    };
    var daily = payload && Array.isArray(payload.daily) ? payload.daily : [];
    if (!daily.length) { out.reason = '沒有可用的鏈上基本面資料'; return out; }
    var zone = Number(payload.zoneWidth);
    if (!Number.isFinite(zone) || zone <= 0) zone = 0.1;
    out.status = payload.status || '';
    out.warnings = Array.isArray(payload.warnings) ? payload.warnings.slice() : [];
    out.lagDays = Number.isFinite(Number(payload.sourceLagDays)) ? Number(payload.sourceLagDays) : null;
    var pointer = 0, current = null;
    for (var i = 0; i < n; i++) {
      var t = candles[i].time;
      while (pointer < daily.length && Number(daily[pointer].availableAt) <= t) { current = daily[pointer]; pointer++; }
      if (!current) continue;
      var floor = Number(current.floor);
      if (!Number.isFinite(floor) || floor <= 0) continue;
      var cost = Number(current.costFloor);
      out.floor[i] = floor;
      if (Number.isFinite(cost) && cost > 0) out.cost[i] = cost;
      out.upper[i] = floor * (1 + zone);
      out.lower[i] = floor * (1 - zone);
      var close = candles[i].close;
      if (Number.isFinite(close) && close > 0) out.distance[i] = (close / floor - 1) * 100;
    }
    out.ready = out.floor.some(function (v) { return v != null; });
    if (!out.ready) out.reason = '估值區間沒有涵蓋目前圖表的時間範圍';
    return out;
  }

  // ---------- 艾略特波浪五浪（QuantEdge Elliott Wave Pro 繁中量化版） ----------
  // 以左右各 len 根的轉折偵測（ZigZag）收集最近 8 個轉折點，驗證五浪推動結構，
  // 並在回撤 0.45～0.786 且通過 RSI 濾網時標出「第 2 浪」參考訊號。
  // 訊號與 ABC 回撤價位屬模擬參考，不是買賣建議（警語由介面負責顯示）。
  var ELLIOTT_DEFAULTS = { len: 10, rsiLen: 14, rsiOB: 65, rsiOS: 40, retMin: 0.45, retMax: 0.786, fibA: 0.382, fibB: 0.618, forwardBars: 15 };
  var ELLIOTT_LABELS = ['0', '1', '2', '3', '4', '5（留意修正）'];
  function elliottWaveCalc(candles, opts) {
    var cfg = Object.assign({}, ELLIOTT_DEFAULTS, opts || {});
    var n = candles.length, len = cfg.len;
    var rsi = rsiSeries(candles.map(function (c) { return c.close; }), cfg.rsiLen);
    var pPrices = [], pBars = [], pTypes = [];
    var signalBull = filled(n, false), signalBear = filled(n, false);
    var wave = null, waveCount = 0;

    function addPivot(price, barIdx, pType) {
      var size = pPrices.length;
      if (!size) { pPrices.push(price); pBars.push(barIdx); pTypes.push(pType); return; }
      var lastType = pTypes[size - 1], lastPrice = pPrices[size - 1];
      if (pType === lastType) {
        // 同方向取極端值更新（不新增轉折點）
        if ((pType === 1 && price > lastPrice) || (pType === -1 && price < lastPrice)) { pPrices[size - 1] = price; pBars[size - 1] = barIdx; }
        return;
      }
      pPrices.push(price); pBars.push(barIdx); pTypes.push(pType);
      if (pPrices.length > 8) { pPrices.shift(); pBars.shift(); pTypes.shift(); }
    }
    function makeWave(dir, prices, bars, types, start, fibA, fibB) {
      var points = [];
      for (var q = 0; q < 6; q++) {
        var idx = bars[start + q];
        points.push({ index: idx, time: candles[idx].time, price: prices[start + q], type: types[start + q] === 1 ? 'high' : 'low', label: ELLIOTT_LABELS[q] });
      }
      return {
        dir: dir, points: points, startIndex: bars[start], endIndex: bars[start + 5],
        fib: [
          { ratio: cfg.fibA, text: '0.382', price: fibA },
          { ratio: cfg.fibB, text: '0.618', price: fibB }
        ]
      };
    }

    for (var i = 0; i < n; i++) {
      var p = i - len, ph = null, pl = null;
      if (p >= len) {
        // 左側必須嚴格極端、右側允許平高／平低：避免盤整等價區段每一根都被當成轉折點。
        var isHigh = true, isLow = true;
        for (var k = p - len; k <= p + len; k++) {
          if (k === p) continue;
          var strict = k < p;
          if (strict ? candles[k].high >= candles[p].high : candles[k].high > candles[p].high) isHigh = false;
          if (strict ? candles[k].low <= candles[p].low : candles[k].low < candles[p].low) isLow = false;
        }
        if (isHigh) ph = candles[p].high;
        if (isLow) pl = candles[p].low;
      }
      if (ph == null && pl == null) continue;
      if (ph != null) addPivot(ph, p, 1);
      if (pl != null) addPivot(pl, p, -1);
      var sz = pPrices.length;
      if (sz < 6) continue;
      var p0 = pPrices[sz - 6], p1 = pPrices[sz - 5], p2 = pPrices[sz - 4];
      var p3 = pPrices[sz - 3], p4 = pPrices[sz - 2], p5 = pPrices[sz - 1];
      var t0 = pTypes[sz - 6];
      if (t0 === -1) {
        // 多頭五浪：0 為低點起漲，1/3/5 為高點
        var w1 = p1 - p0, w3 = p3 - p2, w5 = p5 - p4;
        if (p2 > p0 && (w3 >= w1 || w3 >= w5) && p4 > p1) {
          var totalUp = p5 - p0;
          wave = makeWave('bull', pPrices, pBars, pTypes, sz - 6, p5 - totalUp * cfg.fibA, p5 - totalUp * cfg.fibB);
          waveCount++;
        }
      } else if (t0 === 1) {
        // 空頭五浪：0 為高點起跌，1/3/5 為低點（多頭規則的鏡像）
        var w1d = p0 - p1, w3d = p2 - p3, w5d = p4 - p5;
        if (p2 < p0 && (w3d >= w1d || w3d >= w5d) && p4 < p1) {
          var totalDown = p0 - p5;
          wave = makeWave('bear', pPrices, pBars, pTypes, sz - 6, p5 + totalDown * cfg.fibA, p5 + totalDown * cfg.fibB);
          waveCount++;
        }
      }
      // 第 2 浪參考訊號：回撤 0.45～0.786 且通過 RSI 濾網
      var lastType = pTypes[sz - 1], rv = rsi[i];
      if (lastType === -1) {
        var l0 = pPrices[sz - 3], l1 = pPrices[sz - 2], l2 = pPrices[sz - 1];
        var ret = (l1 - l2) / Math.max(l1 - l0, 0.00001);
        if (l2 > l0 && ret >= cfg.retMin && ret <= cfg.retMax && rv != null && Number.isFinite(rv) && rv < cfg.rsiOS + 15) signalBull[i] = true;
      } else if (lastType === 1) {
        var h0 = pPrices[sz - 3], h1 = pPrices[sz - 2], h2 = pPrices[sz - 1];
        var retDown = (h2 - h1) / Math.max(h0 - h1, 0.00001);
        if (h2 < h0 && retDown >= cfg.retMin && retDown <= cfg.retMax && rv != null && Number.isFinite(rv) && rv > cfg.rsiOB - 15) signalBear[i] = true;
      }
    }

    var pivots = [];
    for (var j = 0; j < pPrices.length; j++) {
      pivots.push({ index: pBars[j], time: candles[pBars[j]].time, price: pPrices[j], type: pTypes[j] === 1 ? 'high' : 'low' });
    }
    return { len: len, rsiLen: cfg.rsiLen, rsiOB: cfg.rsiOB, rsiOS: cfg.rsiOS, forwardBars: cfg.forwardBars, pivots: pivots, wave: wave, waveCount: waveCount, signalBull: signalBull, signalBear: signalBear };
  }

  function computeIndicators(candles, opts) {
    opts = opts || {};
    var n = candles.length;
    var closes = candles.map(function (c) { return c.close; });
    var volumes = candles.map(function (c) { return c.volume == null ? 0 : c.volume; });
    var hl2 = candles.map(function (c) { return (c.high + c.low) / 2; });
    var intraday = !!opts.intraday;
    var atr14 = atrSeries(candles, 14);
    var macd = macdSeries(closes, 12, 26, 9);
    var ema20 = emaSeries(closes, 20);
    var rsi = rsiSeries(closes, 14);
    var obv = obvSeries(candles);
    var st07 = superTrendScript(candles, 7, 0.5);
    var st1005 = superTrendScript(candles, 10, 0.5);
    var zig = zigzagPivots(candles, 3);
    var lastTwo = zig.slice(-2);
    var fibRetLevels = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
    var fibExtLevels = [0, 0.618, 1, 1.272, 1.618, 2.618, 4.236];
    var sma7 = sma(closes, 7), sma21 = sma(closes, 21);
    var s = {
      closes: closes, volumes: volumes,
      ema20: ema20, ema60: emaSeries(closes, 60),
      sma20: sma(closes, 20), sma60: sma(closes, 60), sma7: sma7, sma21: sma21, sma30: sma(closes, 30), sma90: sma(closes, 90), sma138: sma(closes, 138),
      wma20: wmaSeries(closes, 20), hma20: hmaSeries(closes, 20), vwma20: vwmaSeries(candles, 20), alma20: almaSeries(closes, 20, 0.85, 6),
      boll: bollSeries(closes, 20, 2),
      vwap: vwapSeries(candles, intraday),
      supertrend: supertrendSeries(candles, 10, 3),
      st07: st07, st1005: st1005,
      avgClose: windowAvg(closes, 120), avgHl2: windowAvg(hl2, 120),
      sar: psarSeries(candles, 0.02, 0.2),
      kc: kcSeries(closes, candles, 20, 2), donchian: donchianSeries(candles, 20),
      linreg: linregChannel(candles, 2, 2),
      momentumRange: momentumRangeSeries(candles, 2),
      fibRet: fibArrays(n, lastTwo, fibRetLevels), fibExt: fibArrays(n, lastTwo, fibExtLevels),
      asia: asiaSessionLevels(candles),
      breakout: breakoutChannelCalc(candles),
      rsi: rsi, macd: macd,
      kdj: kdjSeries(candles, 9), tvKdj: tvKdjSeries(candles, 9, 3),
      stoch: stochSeries(candles, 14, 3), dmi: dmiSeries(candles, 14, 14), atr: atr14,
      obv: obv, obvEma: emaSeries(obv, 20),
      mfi: mfiSeries(candles, 14), cci: cciSeries(candles, 20), wpr: wrSeries(candles, 14),
      roc: rocSeries(closes, 14), mom: momSeries(closes, 10),
      tsi: tsiSeries(closes, 13, 25), maDeviation: maDeviationSeries(closes, 50),
      sessionVolCum: sessionVolCumSeries(candles), vol24h: rollingVolume24h(candles),
      cvd: cvdSeries(candles), openInterestProxy: volumes.slice(),
      rsiDiv: (function () { var d = rsiDivergence(rsi, candles, 5, 5, 5, 60); return { bull: d.bull, bear: d.bear }; })(),
      emaScalper: emaScalperCalc(closes),
      bss: buySellSignalCalc(closes, atr14),
      maCross: crossCalc(sma7, sma21),
      maVegasEmas: [emaLoose(closes, 144), emaLoose(closes, 169), emaLoose(closes, 288), emaLoose(closes, 388), emaLoose(closes, 576), emaLoose(closes, 676)],
      twSqz: twBottomSqueezeCalc(candles, closes, obv, atr14),
      martingaleAvg: dcaAvgCost(candles, 100),
      volumeProfile: volumeProfileCalc(candles, 120, 24, 70),
      rangeExtremes: rangeExtremesCalc(candles, Math.max(0, n - 120), n - 1),
      tradePlan: tradePlanCalc(candles, closes, ema20, macd, atr14),
      coil: coilCalc(candles, intraday),
      btcDfv: btcDfvCalc(candles, opts.btcDfv),
      elliott: elliottWaveCalc(candles)
    };
    return s;
  }

  global.LWLabInd = {
    computeIndicators: computeIndicators,
    filled: filled,
    rangeExtremesCalc: rangeExtremesCalc,
    zigzagPivots: zigzagPivots,
    elliottWaveCalc: elliottWaveCalc
  };
})(window);
