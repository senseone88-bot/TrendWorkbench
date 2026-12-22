/* lw-lab.js：獨立圖表（lightweight-charts 附加模式）
   以既有 /api/candles（UTC 秒 time + OHLCV）與 /api/live-quote（即時 bar）驅動，
   提供簡潔看盤模式、主圖疊加指標與可自選的多窗格指標小圖。
   指標群完整對齊「智圖・專業看盤室」：50 項核心目錄指標＋4 項 TradingView 範本
   （tv_kdj、tv_avg_cost、tv_rsi_div、tv_coil）共 56 組；計算在 lw-lab-ind.js。
   本頁不會改動主工作台的圖表、警示或模擬交易。 */
(function () {
  'use strict';

  var LW = window.LightweightCharts;
  var IND = window.LWLabInd;
  var $ = function (id) { return document.getElementById(id); };
  var msgBox = $('lab-msg');

  function setMsg(text, kind) {
    if (!msgBox) return;
    if (!text) { msgBox.hidden = true; msgBox.textContent = ''; msgBox.className = 'lab-msg'; return; }
    msgBox.hidden = false;
    msgBox.textContent = text;
    msgBox.className = 'lab-msg' + (kind ? ' ' + kind : '');
  }
  function fatal(text) { setMsg(text, 'err'); }

  if (!LW || typeof LW.createChart !== 'function') {
    fatal('無法載入 lightweight-charts 套件（/vendor/lightweight-charts.standalone.production.js）。');
    return;
  }
  if (!IND || typeof IND.computeIndicators !== 'function') {
    fatal('無法載入指標計算模組（/lw-lab-ind.js）。');
    return;
  }

  var MARKETS = [
    { id: 'tw', label: '台股' },
    { id: 'us', label: '美股' },
    { id: 'hk', label: '港股' },
    { id: 'commodity', label: '大宗商品' },
    { id: 'usf', label: '美股期貨' },
    { id: 'cnf', label: '亞洲期貨' },
    { id: 'hkf', label: '港股期貨' },
    { id: 'perp', label: '永續合約' },
    { id: 'fx', label: '外匯與美元指數' },
    { id: 'crypto', label: '加密貨幣' }
  ];
  var INTERVAL_LABEL = {
    '1m': '1分', '5m': '5分', '15m': '15分', '30m': '30分',
    '1h': '1小時', '4h': '4小時', '1d': '日線', '1w': '週線', '1M': '月線'
  };
  var ALL_INTERVALS = ['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w', '1M'];
  var INTRADAY = { '1m': 1, '5m': 1, '15m': 1, '30m': 1, '1h': 1, '4h': 1 };
  var LIVE_MARKETS = { tw: 1, us: 1, hk: 1, cnf: 1, commodity: 1, usf: 1 };
  var LIVE_INTERVALS = { '1m': 1, '5m': 1, '15m': 1, '30m': 1, '1h': 1, '4h': 1, '1d': 1 };
  var POLL_MS = 8000;
  var LS_RED_UP = 'tw-enhance:red-up';
  var LS_PREFS = 'lw-lab:prefs';
  var DEFAULT_SYMBOLS = { tw: '2330.TW', us: 'AAPL', hk: '0700.HK' };

  // 指標登記表：主圖疊加（34 組）與副圖窗格（22 組），id 對齊智圖目錄
  var OVERLAYS = [
    { id: 'ema', label: 'EMA 20/60', on: true },
    { id: 'sma', label: 'SMA 20/60' },
    { id: 'wma', label: 'WMA(20)' },
    { id: 'hma', label: 'HMA(20)' },
    { id: 'vwma', label: 'VWMA(20)' },
    { id: 'alma', label: 'ALMA(20, 0.85, 6)' },
    { id: 'bb', label: '布林帶 BOLL(20,2)' },
    { id: 'tv_bb_channel', label: '布林通道（TradingView 20,2）' },
    { id: 'vwap', label: 'VWAP' },
    { id: 'supertrend', label: 'Supertrend(10,3)' },
    { id: 'supertrend_cost', label: 'SuperTrend + 平均成本(7,0.5)' },
    { id: 'tv_buy_sell_rev', label: '買賣轉折訊號（SuperTrend 7,0.5）' },
    { id: 'ema_scalper', label: 'EMA Scalper(20)' },
    { id: 'buy_sell_signal', label: 'Buy Sell Signal(5/13, ATR14, RR3)' },
    { id: 'tv_ma_vegas', label: 'MA+EMA+維加斯+布林+訊號' },
    { id: 'tv_ma_rain', label: '多均線組合(7/30/60/90/138+EMA20)' },
    { id: 'tv_ma_7_21', label: '均線 7/21' },
    { id: 'tv_avg_cost', label: '即時平均成本' },
    { id: 'kc', label: 'Keltner 通道(20,2)' },
    { id: 'donchian', label: 'Donchian 通道(20)' },
    { id: 'sar', label: 'Parabolic SAR(0.02,0.2)' },
    { id: 'linreg_channel', label: '動態線性回歸通道' },
    { id: 'tv_trend_channel', label: '趨勢通道（線性回歸）' },
    { id: 'tv_momentum_range', label: '自動偵測交易動能區間（近似）' },
    { id: 'tv_fib_retracement', label: '自動斐波回測' },
    { id: 'tv_fib_extension', label: '自動斐波擴展' },
    { id: 'tv_box_pattern', label: '自動箱型標定（亞洲時段 18–02）' },
    { id: 'tv_breakout_channel', label: '智能資金突破通道（近似）' },
    { id: 'tv_tw_bottom_squeeze', label: 'TW 底部擠壓策略' },
    { id: 'tv_martingale', label: '馬丁格爾平均成本（DCA）' },
    { id: 'volume_profile', label: '錨定成交量分佈（120 根）' },
    { id: 'range_extremes', label: '區間高低點（可見範圍）' },
    { id: 'trade_plan', label: '交易計畫（近似）' },
    { id: 'tv_coil', label: 'Coil Reclaim（日線天花板／地板）' }
  ];
  var SUBS = [
    { id: 'volume', label: '成交量', on: true, stretch: 0.22 },
    { id: 'rsi', label: 'RSI(14)', on: true, stretch: 0.26 },
    { id: 'macd', label: 'MACD(12,26,9)', on: true, stretch: 0.28 },
    { id: 'tv_macd', label: 'MACD（TradingView 12,26,9）', stretch: 0.28 },
    { id: 'kdj', label: 'KDJ(9,3,3)', stretch: 0.26 },
    { id: 'tv_kdj', label: 'KDJ（TradingView：RMA 9,3,3）', stretch: 0.26 },
    { id: 'stoch', label: 'Stochastic(14,3)', stretch: 0.26 },
    { id: 'dmi', label: 'DMI / ADX(14,14)', stretch: 0.28 },
    { id: 'atr', label: 'ATR(14)', stretch: 0.24 },
    { id: 'obv', label: 'OBV + EMA20', stretch: 0.26 },
    { id: 'mfi', label: 'MFI(14)', stretch: 0.26 },
    { id: 'cci', label: 'CCI(20)', stretch: 0.26 },
    { id: 'wpr', label: 'Williams %R(14)', stretch: 0.26 },
    { id: 'roc', label: 'ROC(14)', stretch: 0.26 },
    { id: 'mom', label: 'Momentum(10)', stretch: 0.26 },
    { id: 'tsi', label: 'TSI(13,25)', stretch: 0.26 },
    { id: 'ma_deviation', label: '均線偏離度(50, +20/−30)', stretch: 0.26 },
    { id: 'session_volume_cum', label: '時段成交量累計', stretch: 0.24 },
    { id: 'tv_volume24h', label: '24小時成交量', stretch: 0.24 },
    { id: 'tv_cvd', label: '實際累積成交量 CVD', stretch: 0.26 },
    { id: 'tv_open_interest', label: '未平倉合約（成交量代理）', stretch: 0.24 },
    { id: 'tv_rsi_div', label: 'RSI 背離指標(14)', stretch: 0.26 }
  ];

  function defaultShow() {
    var o = { live: true };
    OVERLAYS.forEach(function (d) { o[d.id] = !!d.on; });
    SUBS.forEach(function (d) { o[d.id] = !!d.on; });
    return o;
  }
  function normalizeShow(saved) {
    var out = defaultShow();
    if (saved && typeof saved === 'object') {
      var src = saved;
      // 舊版偏好鍵遷移：vol→volume、boll→bb、psar→sar、wr→wpr
      var aliases = { vol: 'volume', boll: 'bb', psar: 'sar', wr: 'wpr' };
      Object.keys(aliases).forEach(function (k) {
        if (typeof src[k] === 'boolean' && typeof src[aliases[k]] !== 'boolean') {
          var copy = Object.assign({}, src); copy[aliases[k]] = src[k]; src = copy;
        }
      });
      Object.keys(out).forEach(function (k) { if (typeof src[k] === 'boolean') out[k] = src[k]; });
    }
    return out;
  }

  var state = {
    market: 'tw', symbol: '', interval: '1d', limit: 400,
    candles: [], indicators: null, meta: null, source: '', asOf: '', delayNotice: '', adjustment: '',
    warnings: [], availableIntervals: ALL_INTERVALS.slice(),
    loading: false, token: 0, errors: [], lastLoadedAt: null,
    liveTimer: null, liveBusy: false, liveInfo: null, symbols: {},
    show: defaultShow(), indPanelOpen: false
  };

  // ---------- 偏好設定 ----------
  function readPrefs() {
    try {
      var p = JSON.parse(localStorage.getItem(LS_PREFS) || 'null');
      if (p && typeof p === 'object') {
        if (p.symbols && typeof p.symbols === 'object') state.symbols = p.symbols;
        if (p.show) state.show = normalizeShow(p.show);
        if (typeof p.interval === 'string' && ALL_INTERVALS.indexOf(p.interval) >= 0) state.interval = p.interval;
        if (typeof p.market === 'string' && MARKETS.some(function (m) { return m.id === p.market; })) state.market = p.market;
      }
    } catch (e) {}
  }
  function savePrefs() {
    try {
      localStorage.setItem(LS_PREFS, JSON.stringify({ market: state.market, interval: state.interval, symbols: state.symbols, show: state.show }));
    } catch (e) {}
  }
  function redUpEnabled() { try { return localStorage.getItem(LS_RED_UP) !== '0'; } catch (e) { return true; } }
  function palette() {
    if (state.market === 'tw' && redUpEnabled()) {
      return { up: '#d63b4a', down: '#0d946b', upVol: 'rgba(214,59,74,.45)', downVol: 'rgba(13,148,107,.45)', upSoft: 'rgba(214,59,74,.7)', downSoft: 'rgba(13,148,107,.7)' };
    }
    return { up: '#15b17b', down: '#ef5563', upVol: 'rgba(21,177,123,.45)', downVol: 'rgba(239,85,99,.45)', upSoft: 'rgba(21,177,123,.7)', downSoft: 'rgba(239,85,99,.7)' };
  }

  // ---------- 資料格式轉換：/api/candles → lightweight-charts ----------
  function normalizeCandles(raw) {
    var list = [], prev = -Infinity;
    (Array.isArray(raw) ? raw : []).forEach(function (c) {
      if (!c) return;
      var t = Number(c.time), o = Number(c.open), h = Number(c.high), l = Number(c.low), cl = Number(c.close);
      if (![t, o, h, l, cl].every(Number.isFinite) || t <= 0 || t <= prev) return;
      var v = Number(c.volume);
      list.push({ time: t, open: o, high: Math.max(h, o, cl), low: Math.min(l, o, cl), close: cl, volume: Number.isFinite(v) ? v : null });
      prev = t;
    });
    return list;
  }
  function pricePrecision(close) {
    var v = Math.abs(Number(close) || 0);
    if (v === 0) return 2;
    if (v < 2) return 5;
    if (v < 20) return 4;
    if (v < 200) return 3;
    return 2;
  }
  function toLineData(list, arr) {
    var out = [];
    if (!arr) return out;
    for (var i = 0; i < list.length; i++) { var v = arr[i]; if (v != null && Number.isFinite(v)) out.push({ time: list[i].time, value: v }); }
    return out;
  }
  function toGapLineData(list, arr) {
    var out = [], started = false;
    if (!arr) return out;
    for (var i = 0; i < list.length; i++) {
      var v = arr[i];
      if (v != null && Number.isFinite(v)) { out.push({ time: list[i].time, value: v }); started = true; }
      else if (started) out.push({ time: list[i].time });
    }
    return out;
  }
  function toHistData(list, arr, upColor, downColor) {
    var out = [];
    if (!arr) return out;
    for (var i = 0; i < list.length; i++) {
      var v = arr[i];
      if (v != null && Number.isFinite(v)) out.push({ time: list[i].time, value: v, color: v >= 0 ? upColor : downColor });
    }
    return out;
  }
  function toVolumeData(list) {
    var p = palette(), out = [];
    for (var i = 0; i < list.length; i++) {
      var c = list[i];
      out.push({ time: c.time, value: c.volume == null ? 0 : c.volume, color: c.close >= c.open ? p.upVol : p.downVol });
    }
    return out;
  }

  // ---------- 圖表建立 ----------
  var chart, S = { main: null }, overlayEntries = [], subEntries = {}, markerHandle = null, rangeBusy = false, rangeTimer = null;
  var LINE_BASE = { priceScaleId: 'right', lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false };

  function lineOpts(extra) { return Object.assign({}, LINE_BASE, extra); }
  function guideLines(series, prices) {
    prices.forEach(function (price) {
      series.createPriceLine({ price: price, color: 'rgba(143,168,198,.45)', lineWidth: 1, lineStyle: LW.LineStyle.Dashed, axisLabelVisible: false, title: '' });
    });
  }
  function lineEntry(series, values, opts) { return { s: series, kind: 'line', values: values, gaps: !!(opts && opts.gaps) }; }
  function histEntry(series, values) { return { s: series, kind: 'hist', values: values }; }

  function addOverlaySeries() {
    var pane = 0;
    function mk(extra) { return chart.addSeries(LW.LineSeries, lineOpts(extra), pane); }
    function add(id, entries) { overlayEntries.push({ id: id, entries: entries }); }
    function fibGroup(key, colors) {
      var entries = [];
      for (var k = 0; k < 7; k++) {
        entries.push(lineEntry(mk({ color: colors[k % colors.length], lineWidth: 1 }), (function (kk) { return function (ind) { return ind[key][kk].values; }; })(k)));
      }
      return entries;
    }

    add('ema', [
      lineEntry(mk({ color: '#f0a63a', lineWidth: 1.4 }), function (ind) { return ind.ema20; }),
      lineEntry(mk({ color: '#4f8cff', lineWidth: 1.4 }), function (ind) { return ind.ema60; })
    ]);
    add('sma', [
      lineEntry(mk({ color: '#ffca70', lineWidth: 1.3 }), function (ind) { return ind.sma20; }),
      lineEntry(mk({ color: '#7aa7ff', lineWidth: 1.3 }), function (ind) { return ind.sma60; })
    ]);
    add('wma', [lineEntry(mk({ color: '#e6b85c', lineWidth: 1.4 }), function (ind) { return ind.wma20; })]);
    add('hma', [lineEntry(mk({ color: '#c07bff', lineWidth: 1.4 }), function (ind) { return ind.hma20; })]);
    add('vwma', [lineEntry(mk({ color: '#35c3d6', lineWidth: 1.4 }), function (ind) { return ind.vwma20; })]);
    add('alma', [lineEntry(mk({ color: '#ff8a65', lineWidth: 1.4 }), function (ind) { return ind.alma20; })]);
    add('bb', [
      lineEntry(mk({ color: 'rgba(167,139,250,.85)', lineWidth: 1.1, lineStyle: LW.LineStyle.Dashed }), function (ind) { return ind.boll.upper; }),
      lineEntry(mk({ color: 'rgba(167,139,250,.6)', lineWidth: 1 }), function (ind) { return ind.boll.mid; }),
      lineEntry(mk({ color: 'rgba(167,139,250,.85)', lineWidth: 1.1, lineStyle: LW.LineStyle.Dashed }), function (ind) { return ind.boll.lower; })
    ]);
    add('tv_bb_channel', [
      lineEntry(mk({ color: 'rgba(242,54,69,.85)', lineWidth: 1.1 }), function (ind) { return ind.boll.upper; }),
      lineEntry(mk({ color: '#2962ff', lineWidth: 1.1 }), function (ind) { return ind.boll.mid; }),
      lineEntry(mk({ color: 'rgba(8,153,129,.85)', lineWidth: 1.1 }), function (ind) { return ind.boll.lower; })
    ]);
    add('vwap', [lineEntry(mk({ color: '#e6b85c', lineWidth: 1.5 }), function (ind) { return ind.vwap; })]);
    add('supertrend', [
      lineEntry(mk({ color: '#15b17b', lineWidth: 1.5 }), function (ind) { return ind.supertrend.up; }, { gaps: true }),
      lineEntry(mk({ color: '#ef5563', lineWidth: 1.5 }), function (ind) { return ind.supertrend.down; }, { gaps: true })
    ]);
    add('supertrend_cost', [
      lineEntry(mk({ color: '#15b17b', lineWidth: 1.6 }), function (ind) { return ind.st07.up; }, { gaps: true }),
      lineEntry(mk({ color: '#ef5563', lineWidth: 1.6 }), function (ind) { return ind.st07.down; }, { gaps: true }),
      lineEntry(mk({ color: '#d6dd06', lineWidth: 1.2, lineStyle: LW.LineStyle.Dashed }), function (ind) { return ind.avgHl2; })
    ]);
    add('tv_buy_sell_rev', [
      lineEntry(mk({ color: '#15b17b', lineWidth: 1.6 }), function (ind) { return ind.st07.up; }, { gaps: true }),
      lineEntry(mk({ color: '#ef5563', lineWidth: 1.6 }), function (ind) { return ind.st07.down; }, { gaps: true }),
      lineEntry(mk({ color: '#d6dd06', lineWidth: 1.2, lineStyle: LW.LineStyle.Dashed }), function (ind) { return ind.avgHl2; })
    ]);
    add('ema_scalper', [lineEntry(mk({ color: '#35c3d6', lineWidth: 1.4 }), function (ind) { return ind.emaScalper.ema; })]);
    add('buy_sell_signal', [
      lineEntry(mk({ color: '#15b17b', lineWidth: 1.4 }), function (ind) { return ind.bss.fast; }),
      lineEntry(mk({ color: '#ef5563', lineWidth: 1.4 }), function (ind) { return ind.bss.slow; }),
      lineEntry(mk({ color: 'rgba(239,85,99,.85)', lineWidth: 1, lineStyle: LW.LineStyle.Dashed }), function (ind) { return ind.bss.stop; }, { gaps: true }),
      lineEntry(mk({ color: 'rgba(21,177,123,.85)', lineWidth: 1, lineStyle: LW.LineStyle.Dashed }), function (ind) { return ind.bss.target; }, { gaps: true })
    ]);
    add('tv_ma_vegas', [
      lineEntry(mk({ color: '#4f8cff', lineWidth: 1.2 }), function (ind) { return ind.maVegasEmas[0]; }),
      lineEntry(mk({ color: 'rgba(79,140,255,.6)', lineWidth: 1.2 }), function (ind) { return ind.maVegasEmas[1]; }),
      lineEntry(mk({ color: '#c07bff', lineWidth: 1.2 }), function (ind) { return ind.maVegasEmas[2]; }),
      lineEntry(mk({ color: 'rgba(192,123,255,.6)', lineWidth: 1.2 }), function (ind) { return ind.maVegasEmas[3]; }),
      lineEntry(mk({ color: '#8fa8c6', lineWidth: 1.2 }), function (ind) { return ind.maVegasEmas[4]; }),
      lineEntry(mk({ color: 'rgba(143,168,198,.6)', lineWidth: 1.2 }), function (ind) { return ind.maVegasEmas[5]; }),
      lineEntry(mk({ color: '#15b17b', lineWidth: 1.5 }), function (ind) { return ind.st1005.up; }, { gaps: true }),
      lineEntry(mk({ color: '#ef5563', lineWidth: 1.5 }), function (ind) { return ind.st1005.down; }, { gaps: true }),
      lineEntry(mk({ color: '#e6b85c', lineWidth: 1.1, lineStyle: LW.LineStyle.Dashed }), function (ind) { return ind.avgHl2; })
    ]);
    add('tv_ma_rain', [
      lineEntry(mk({ color: '#ffb454', lineWidth: 1.1 }), function (ind) { return ind.sma7; }),
      lineEntry(mk({ color: '#4f8cff', lineWidth: 1.1 }), function (ind) { return ind.sma30; }),
      lineEntry(mk({ color: '#15b17b', lineWidth: 1.1 }), function (ind) { return ind.sma60; }),
      lineEntry(mk({ color: '#c07bff', lineWidth: 1.1 }), function (ind) { return ind.sma90; }),
      lineEntry(mk({ color: '#d7e5f5', lineWidth: 1.1 }), function (ind) { return ind.sma138; }),
      lineEntry(mk({ color: '#a855f7', lineWidth: 1.1 }), function (ind) { return ind.ema20; })
    ]);
    add('tv_ma_7_21', [
      lineEntry(mk({ color: '#ff6d00', lineWidth: 1.4 }), function (ind) { return ind.sma7; }),
      lineEntry(mk({ color: '#43a047', lineWidth: 1.4 }), function (ind) { return ind.sma21; })
    ]);
    add('tv_avg_cost', [lineEntry(mk({ color: '#d6dd06', lineWidth: 1.4, lineStyle: LW.LineStyle.Dashed }), function (ind) { return ind.avgClose; })]);
    add('kc', [
      lineEntry(mk({ color: 'rgba(53,195,214,.85)', lineWidth: 1.1, lineStyle: LW.LineStyle.Dashed }), function (ind) { return ind.kc.upper; }),
      lineEntry(mk({ color: 'rgba(53,195,214,.6)', lineWidth: 1 }), function (ind) { return ind.kc.mid; }),
      lineEntry(mk({ color: 'rgba(53,195,214,.85)', lineWidth: 1.1, lineStyle: LW.LineStyle.Dashed }), function (ind) { return ind.kc.lower; })
    ]);
    add('donchian', [
      lineEntry(mk({ color: 'rgba(69,201,138,.8)', lineWidth: 1.1, lineStyle: LW.LineStyle.Dashed }), function (ind) { return ind.donchian.upper; }),
      lineEntry(mk({ color: 'rgba(143,168,198,.6)', lineWidth: 1 }), function (ind) { return ind.donchian.mid; }),
      lineEntry(mk({ color: 'rgba(239,85,99,.8)', lineWidth: 1.1, lineStyle: LW.LineStyle.Dashed }), function (ind) { return ind.donchian.lower; })
    ]);
    add('sar', [
      lineEntry(chart.addSeries(LW.LineSeries, lineOpts({ color: '#c07bff', lineWidth: 1, lineVisible: false, pointMarkersVisible: true, pointMarkersRadius: 2 }), pane), function (ind) { return ind.sar; })
    ]);
    add('linreg_channel', [
      lineEntry(mk({ color: 'rgba(79,140,255,.85)', lineWidth: 1.1, lineStyle: LW.LineStyle.Dashed }), function (ind) { return ind.linreg.upper; }),
      lineEntry(mk({ color: 'rgba(143,180,255,.7)', lineWidth: 1 }), function (ind) { return ind.linreg.mid; }),
      lineEntry(mk({ color: 'rgba(239,85,99,.85)', lineWidth: 1.1, lineStyle: LW.LineStyle.Dashed }), function (ind) { return ind.linreg.lower; })
    ]);
    add('tv_trend_channel', [
      lineEntry(mk({ color: '#4f8cff', lineWidth: 1.1 }), function (ind) { return ind.linreg.upper; }),
      lineEntry(mk({ color: '#8fa8c6', lineWidth: 1 }), function (ind) { return ind.linreg.mid; }),
      lineEntry(mk({ color: '#ef5563', lineWidth: 1.1 }), function (ind) { return ind.linreg.lower; })
    ]);
    add('tv_momentum_range', [
      lineEntry(mk({ color: '#8fa8c6', lineWidth: 1.1 }), function (ind) { return ind.momentumRange.upper; }),
      lineEntry(mk({ color: 'rgba(143,168,198,.55)', lineWidth: 1, lineStyle: LW.LineStyle.Dashed }), function (ind) { return ind.momentumRange.mid; }),
      lineEntry(mk({ color: '#8fa8c6', lineWidth: 1.1 }), function (ind) { return ind.momentumRange.lower; }),
      lineEntry(mk({ color: '#00bbff', lineWidth: 2 }), function (ind) { return ind.momentumRange.poc; })
    ]);
    add('tv_fib_retracement', fibGroup('fibRet', ['#787b86', '#f44336', '#81c784', '#4caf50', '#009688', '#64b5f6', '#787b86']));
    add('tv_fib_extension', fibGroup('fibExt', ['#787b86', '#009688', '#78909c', '#f44336', '#ff9800', '#e91e63', '#9c27b0']));
    add('tv_box_pattern', [
      lineEntry(mk({ color: '#52e5ff', lineWidth: 1.2 }), function (ind) { return ind.asia.high; }, { gaps: true }),
      lineEntry(mk({ color: '#f0a63a', lineWidth: 1, lineStyle: LW.LineStyle.Dashed }), function (ind) { return ind.asia.mid; }, { gaps: true }),
      lineEntry(mk({ color: '#52e5ff', lineWidth: 1.2 }), function (ind) { return ind.asia.low; }, { gaps: true })
    ]);
    add('tv_breakout_channel', [
      lineEntry(mk({ color: '#00ff84', lineWidth: 1.3 }), function (ind) { return ind.breakout.top; }, { gaps: true }),
      lineEntry(mk({ color: 'rgba(143,168,198,.6)', lineWidth: 1, lineStyle: LW.LineStyle.Dashed }), function (ind) { return ind.breakout.mid; }, { gaps: true }),
      lineEntry(mk({ color: '#ff5a4d', lineWidth: 1.3 }), function (ind) { return ind.breakout.bot; }, { gaps: true })
    ]);
    add('tv_tw_bottom_squeeze', [
      lineEntry(mk({ color: '#f59e0b', lineWidth: 1 }), function (ind) { return ind.twSqz.ma1; }),
      lineEntry(mk({ color: '#38bdf8', lineWidth: 1 }), function (ind) { return ind.twSqz.ma2; }),
      lineEntry(mk({ color: '#a855f7', lineWidth: 2 }), function (ind) { return ind.twSqz.ma3; }),
      lineEntry(mk({ color: '#94a3b8', lineWidth: 2 }), function (ind) { return ind.twSqz.ma4; }),
      lineEntry(mk({ color: '#ef4444', lineWidth: 2 }), function (ind) { return ind.twSqz.initSL; }, { gaps: true }),
      lineEntry(mk({ color: '#f97316', lineWidth: 2 }), function (ind) { return ind.twSqz.trailSL; }, { gaps: true })
    ]);
    add('tv_martingale', [lineEntry(mk({ color: '#d6dd06', lineWidth: 1.6 }), function (ind) { return ind.martingaleAvg; })]);
    add('volume_profile', [
      lineEntry(mk({ color: '#ffb454', lineWidth: 1.5 }), function (ind) { return ind.volumeProfile.poc; }),
      lineEntry(mk({ color: '#52e5ff', lineWidth: 1, lineStyle: LW.LineStyle.Dashed }), function (ind) { return ind.volumeProfile.vah; }),
      lineEntry(mk({ color: '#52e5ff', lineWidth: 1, lineStyle: LW.LineStyle.Dashed }), function (ind) { return ind.volumeProfile.val; })
    ]);
    add('range_extremes', [
      lineEntry(mk({ color: '#52e5ff', lineWidth: 1.2, lineStyle: LW.LineStyle.Dashed }), function (ind) { return ind.rangeExtremes.high; }),
      lineEntry(mk({ color: '#52e5ff', lineWidth: 1.2, lineStyle: LW.LineStyle.Dashed }), function (ind) { return ind.rangeExtremes.low; })
    ]);
    add('trade_plan', [
      lineEntry(mk({ color: '#4f8cff', lineWidth: 1, lineStyle: LW.LineStyle.Dashed }), function (ind) { return ind.tradePlan.entryTop; }),
      lineEntry(mk({ color: '#4f8cff', lineWidth: 1, lineStyle: LW.LineStyle.Dashed }), function (ind) { return ind.tradePlan.entryBot; }),
      lineEntry(mk({ color: '#8fa8c6', lineWidth: 1.2 }), function (ind) { return ind.tradePlan.confirm; }),
      lineEntry(mk({ color: '#ef5563', lineWidth: 1.2 }), function (ind) { return ind.tradePlan.stop; }),
      lineEntry(mk({ color: '#15b17b', lineWidth: 1.2 }), function (ind) { return ind.tradePlan.target1; }),
      lineEntry(mk({ color: 'rgba(21,177,123,.65)', lineWidth: 1.2 }), function (ind) { return ind.tradePlan.target2; })
    ]);
    add('tv_coil', [
      lineEntry(mk({ color: '#ffca70', lineWidth: 2 }), function (ind) { return ind.coil.ceiling; }, { gaps: true }),
      lineEntry(mk({ color: '#ff9a52', lineWidth: 2 }), function (ind) { return ind.coil.floor; }, { gaps: true })
    ]);
  }

  var SUB_BUILDERS = {
    volume: function (idx) {
      var s = chart.addSeries(LW.HistogramSeries, { priceFormat: { type: 'volume' }, priceScaleId: 'right', lastValueVisible: false, priceLineVisible: false }, idx);
      chart.priceScale('right', idx).applyOptions({ scaleMargins: { top: 0.15, bottom: 0 } });
      return [{ s: s, kind: 'volume' }];
    },
    rsi: function (idx) {
      var s = chart.addSeries(LW.LineSeries, lineOpts({ color: '#35c3d6', lineWidth: 1.4, lastValueVisible: true }), idx);
      guideLines(s, [70, 30]);
      return [lineEntry(s, function (ind) { return ind.rsi; })];
    },
    macd: function (idx) {
      var hist = chart.addSeries(LW.HistogramSeries, { priceScaleId: 'right', lastValueVisible: false, priceLineVisible: false }, idx);
      var dif = chart.addSeries(LW.LineSeries, lineOpts({ color: '#f0a63a', lineWidth: 1.3 }), idx);
      var dea = chart.addSeries(LW.LineSeries, lineOpts({ color: '#4f8cff', lineWidth: 1.3 }), idx);
      return [histEntry(hist, function (ind) { return ind.macd.hist; }), lineEntry(dif, function (ind) { return ind.macd.dif; }), lineEntry(dea, function (ind) { return ind.macd.dea; })];
    },
    tv_macd: function (idx) {
      var hist = chart.addSeries(LW.HistogramSeries, { priceScaleId: 'right', lastValueVisible: false, priceLineVisible: false }, idx);
      var macdLine = chart.addSeries(LW.LineSeries, lineOpts({ color: '#2962ff', lineWidth: 1.5 }), idx);
      var signal = chart.addSeries(LW.LineSeries, lineOpts({ color: '#ff6d00', lineWidth: 1.5 }), idx);
      guideLines(macdLine, [0]);
      return [histEntry(hist, function (ind) { return ind.macd.hist; }), lineEntry(macdLine, function (ind) { return ind.macd.dif; }), lineEntry(signal, function (ind) { return ind.macd.dea; })];
    },
    kdj: function (idx) {
      var k = chart.addSeries(LW.LineSeries, lineOpts({ color: '#ffb454', lineWidth: 1.3 }), idx);
      var d = chart.addSeries(LW.LineSeries, lineOpts({ color: '#4f8cff', lineWidth: 1.3 }), idx);
      var j = chart.addSeries(LW.LineSeries, lineOpts({ color: '#c07bff', lineWidth: 1.1 }), idx);
      guideLines(k, [80, 20]);
      return [lineEntry(k, function (ind) { return ind.kdj.K; }), lineEntry(d, function (ind) { return ind.kdj.D; }), lineEntry(j, function (ind) { return ind.kdj.J; })];
    },
    tv_kdj: function (idx) {
      var k = chart.addSeries(LW.LineSeries, lineOpts({ color: '#1e88e5', lineWidth: 1.6 }), idx);
      var d = chart.addSeries(LW.LineSeries, lineOpts({ color: '#ff6f00', lineWidth: 1.6 }), idx);
      var j = chart.addSeries(LW.LineSeries, lineOpts({ color: '#d7e5f5', lineWidth: 1 }), idx);
      guideLines(k, [80, 20]);
      return [lineEntry(k, function (ind) { return ind.tvKdj.K; }), lineEntry(d, function (ind) { return ind.tvKdj.D; }), lineEntry(j, function (ind) { return ind.tvKdj.J; })];
    },
    stoch: function (idx) {
      var k = chart.addSeries(LW.LineSeries, lineOpts({ color: '#35c3d6', lineWidth: 1.3 }), idx);
      var d = chart.addSeries(LW.LineSeries, lineOpts({ color: '#f0a63a', lineWidth: 1.3 }), idx);
      guideLines(k, [80, 20]);
      return [lineEntry(k, function (ind) { return ind.stoch.K; }), lineEntry(d, function (ind) { return ind.stoch.D; })];
    },
    dmi: function (idx) {
      var pdi = chart.addSeries(LW.LineSeries, lineOpts({ color: '#15b17b', lineWidth: 1.3 }), idx);
      var mdi = chart.addSeries(LW.LineSeries, lineOpts({ color: '#ef5563', lineWidth: 1.3 }), idx);
      var adx = chart.addSeries(LW.LineSeries, lineOpts({ color: '#f0a63a', lineWidth: 1.5, lastValueVisible: true }), idx);
      return [lineEntry(pdi, function (ind) { return ind.dmi.plusDI; }), lineEntry(mdi, function (ind) { return ind.dmi.minusDI; }), lineEntry(adx, function (ind) { return ind.dmi.adx; })];
    },
    atr: function (idx) {
      var s = chart.addSeries(LW.LineSeries, lineOpts({ color: '#c07bff', lineWidth: 1.4, lastValueVisible: true }), idx);
      return [lineEntry(s, function (ind) { return ind.atr; })];
    },
    obv: function (idx) {
      var s = chart.addSeries(LW.LineSeries, lineOpts({ color: '#35c3d6', lineWidth: 1.4 }), idx);
      var e = chart.addSeries(LW.LineSeries, lineOpts({ color: '#f0a63a', lineWidth: 1.2 }), idx);
      return [lineEntry(s, function (ind) { return ind.obv; }), lineEntry(e, function (ind) { return ind.obvEma; })];
    },
    mfi: function (idx) {
      var s = chart.addSeries(LW.LineSeries, lineOpts({ color: '#c07bff', lineWidth: 1.4, lastValueVisible: true }), idx);
      guideLines(s, [80, 20]);
      return [lineEntry(s, function (ind) { return ind.mfi; })];
    },
    cci: function (idx) {
      var s = chart.addSeries(LW.LineSeries, lineOpts({ color: '#35c3d6', lineWidth: 1.4, lastValueVisible: true }), idx);
      guideLines(s, [100, -100]);
      return [lineEntry(s, function (ind) { return ind.cci; })];
    },
    wpr: function (idx) {
      var s = chart.addSeries(LW.LineSeries, lineOpts({ color: '#f0a63a', lineWidth: 1.4, lastValueVisible: true }), idx);
      guideLines(s, [-20, -80]);
      return [lineEntry(s, function (ind) { return ind.wpr; })];
    },
    roc: function (idx) {
      var s = chart.addSeries(LW.LineSeries, lineOpts({ color: '#35c3d6', lineWidth: 1.4, lastValueVisible: true }), idx);
      guideLines(s, [0]);
      return [lineEntry(s, function (ind) { return ind.roc; })];
    },
    mom: function (idx) {
      var s = chart.addSeries(LW.LineSeries, lineOpts({ color: '#c07bff', lineWidth: 1.4, lastValueVisible: true }), idx);
      guideLines(s, [0]);
      return [lineEntry(s, function (ind) { return ind.mom; })];
    },
    tsi: function (idx) {
      var s = chart.addSeries(LW.LineSeries, lineOpts({ color: '#35c3d6', lineWidth: 1.4, lastValueVisible: true }), idx);
      guideLines(s, [0]);
      return [lineEntry(s, function (ind) { return ind.tsi; })];
    },
    ma_deviation: function (idx) {
      var s = chart.addSeries(LW.LineSeries, lineOpts({ color: '#c07bff', lineWidth: 1.4, lastValueVisible: true }), idx);
      guideLines(s, [20, -30]);
      return [lineEntry(s, function (ind) { return ind.maDeviation; })];
    },
    session_volume_cum: function (idx) {
      var s = chart.addSeries(LW.HistogramSeries, { priceFormat: { type: 'volume' }, priceScaleId: 'right', lastValueVisible: false, priceLineVisible: false }, idx);
      chart.priceScale('right', idx).applyOptions({ scaleMargins: { top: 0.15, bottom: 0 } });
      return [histEntry(s, function (ind) { return ind.sessionVolCum; })];
    },
    tv_volume24h: function (idx) {
      var s = chart.addSeries(LW.HistogramSeries, { priceScaleId: 'right', lastValueVisible: false, priceLineVisible: false }, idx);
      chart.priceScale('right', idx).applyOptions({ scaleMargins: { top: 0.15, bottom: 0 } });
      return [histEntry(s, function (ind) { return ind.vol24h; })];
    },
    tv_cvd: function (idx) {
      var s = chart.addSeries(LW.LineSeries, lineOpts({ color: '#c07bff', lineWidth: 1.5, lastValueVisible: true }), idx);
      return [lineEntry(s, function (ind) { return ind.cvd; })];
    },
    tv_open_interest: function (idx) {
      var s = chart.addSeries(LW.LineSeries, lineOpts({ color: '#f0a63a', lineWidth: 1.5, lastValueVisible: true }), idx);
      return [lineEntry(s, function (ind) { return ind.openInterestProxy; })];
    },
    tv_rsi_div: function (idx) {
      var s = chart.addSeries(LW.LineSeries, lineOpts({ color: '#2962ff', lineWidth: 1.6, lastValueVisible: true }), idx);
      guideLines(s, [70, 50, 30]);
      var bull = chart.addSeries(LW.LineSeries, lineOpts({ color: '#15b17b', lineWidth: 1, lineVisible: false, pointMarkersVisible: true, pointMarkersRadius: 3 }), idx);
      var bear = chart.addSeries(LW.LineSeries, lineOpts({ color: '#ef5563', lineWidth: 1, lineVisible: false, pointMarkersVisible: true, pointMarkersRadius: 3 }), idx);
      return [
        lineEntry(s, function (ind) { return ind.rsi; }),
        lineEntry(bull, function (ind) { return ind.rsiDiv.bull.map(function (f, i) { return f && ind.rsi[i] != null ? ind.rsi[i] : null; }); }),
        lineEntry(bear, function (ind) { return ind.rsiDiv.bear.map(function (f, i) { return f && ind.rsi[i] != null ? ind.rsi[i] : null; }); })
      ];
    }
  };

  function collectMarkers() {
    var list = state.candles, ind = state.indicators, out = [], seen = {};
    if (!list.length || !ind) return out;
    function add(i, position, shape, color, text) {
      if (i < 0 || i >= list.length) return;
      var key = list[i].time + '|' + position + '|' + text;
      if (seen[key]) return; seen[key] = 1;
      out.push({ time: list[i].time, position: position, shape: shape, color: color, text: text });
    }
    var i, n = list.length;
    if (state.show.ema_scalper && ind.emaScalper) {
      for (i = 0; i < n; i++) { if (ind.emaScalper.buy[i]) add(i, 'belowBar', 'arrowUp', '#15b17b', '買'); else if (ind.emaScalper.sell[i]) add(i, 'aboveBar', 'arrowDown', '#ef5563', '賣'); }
    }
    if (state.show.buy_sell_signal && ind.bss) {
      for (i = 0; i < n; i++) { if (ind.bss.buy[i]) add(i, 'belowBar', 'arrowUp', '#15b17b', '買'); else if (ind.bss.sell[i]) add(i, 'aboveBar', 'arrowDown', '#ef5563', '賣'); }
    }
    if (state.show.tv_ma_7_21 && ind.maCross) {
      for (i = 0; i < n; i++) if (ind.maCross.cross[i]) add(i, 'aboveBar', 'circle', '#4f8cff', '交叉');
    }
    if ((state.show.supertrend_cost || state.show.tv_buy_sell_rev) && ind.st07) {
      for (i = 1; i < n; i++) {
        if (ind.st07.trend[i] === 1 && ind.st07.trend[i - 1] === -1) add(i, 'belowBar', 'arrowUp', '#15b17b', '買');
        else if (ind.st07.trend[i] === -1 && ind.st07.trend[i - 1] === 1) add(i, 'aboveBar', 'arrowDown', '#ef5563', '賣');
      }
    }
    if (state.show.tv_tw_bottom_squeeze && ind.twSqz) {
      for (i = 0; i < n; i++) if (ind.twSqz.go[i]) add(i, 'belowBar', 'arrowUp', '#22c55e', 'GO');
    }
    if (state.show.tv_breakout_channel && ind.breakout) {
      for (i = 0; i < n; i++) {
        if (ind.breakout.upBreak[i]) add(i, 'belowBar', 'arrowUp', '#00ff84', '▲');
        if (ind.breakout.downBreak[i]) add(i, 'aboveBar', 'arrowDown', '#ff5a4d', '▼');
      }
    }
    out.sort(function (a, b) { return a.time - b.time; });
    return out;
  }
  function applyMarkers() {
    if (!markerHandle) return;
    try { markerHandle.setMarkers(collectMarkers()); } catch (err) { recordSeriesError('markers', err); }
  }

  function initChart() {
    var el = $('lab-chart');
    chart = LW.createChart(el, {
      autoSize: true,
      layout: { background: { type: LW.ColorType.Solid, color: '#0b1424' }, textColor: '#d7e5f5', fontSize: 11 },
      grid: { vertLines: { color: 'rgba(143,168,198,.08)' }, horzLines: { color: 'rgba(143,168,198,.08)' } },
      rightPriceScale: { borderColor: '#20324b', scaleMargins: { top: 0.06, bottom: 0.06 } },
      timeScale: { borderColor: '#20324b', timeVisible: false, secondsVisible: false, rightOffset: 4, barSpacing: 8, minBarSpacing: 0.5 },
      crosshair: {
        mode: LW.CrosshairMode.Normal,
        vertLine: { color: 'rgba(82,229,255,.7)', width: 1, style: LW.LineStyle.Dashed, labelBackgroundColor: '#153649' },
        horzLine: { color: 'rgba(82,229,255,.7)', width: 1, style: LW.LineStyle.Dashed, labelBackgroundColor: '#153649' }
      },
      localization: { locale: 'zh-TW' }
    });
    var p = palette();
    S.main = chart.addSeries(LW.CandlestickSeries, {
      upColor: p.up, downColor: p.down, wickUpColor: p.up, wickDownColor: p.down,
      borderVisible: false, lastValueVisible: true, priceLineVisible: true
    }, 0);
    markerHandle = LW.createSeriesMarkers(S.main, []);
    addOverlaySeries();
    rebuildSubPanes();
    try {
      chart.timeScale().subscribeVisibleLogicalRangeChange(function () {
        if (rangeBusy) return;
        if (!state.show.range_extremes || !state.candles.length) return;
        if (rangeTimer) clearTimeout(rangeTimer);
        rangeTimer = setTimeout(function () { rangeTimer = null; updateRangeExtremes(); }, 140);
      });
    } catch (e) {}
  }

  // ---------- 區間高低點：跟隨可見範圍 ----------
  function updateRangeExtremes() {
    if (!state.indicators || !state.candles.length) return;
    var group = null;
    for (var g = 0; g < overlayEntries.length; g++) if (overlayEntries[g].id === 'range_extremes') { group = overlayEntries[g]; break; }
    if (!group) return;
    var n = state.candles.length, from = Math.max(0, n - 120), to = n - 1;
    try {
      var range = chart.timeScale().getVisibleLogicalRange();
      if (range) { from = Math.max(0, Math.floor(range.from)); to = Math.min(n - 1, Math.ceil(range.to)); }
    } catch (e) {}
    if (to - from < 2) return;
    var res = IND.rangeExtremesCalc(state.candles, from, to);
    state.indicators.rangeExtremes = res;
    rangeBusy = true;
    try {
      group.entries[0].s.setData(toLineData(state.candles, res.high));
      group.entries[1].s.setData(toLineData(state.candles, res.low));
    } catch (err) { recordSeriesError('range_extremes', err); }
    rangeBusy = false;
  }

  // ---------- 副圖窗格動態重建 ----------
  function rebuildSubPanes() {
    var ts = chart.timeScale(), range = null;
    try { range = ts.getVisibleLogicalRange(); } catch (e) {}
    while (chart.panes().length > 1) chart.removePane(chart.panes().length - 1);
    subEntries = {};
    SUBS.forEach(function (def) {
      if (!state.show[def.id]) return;
      chart.addPane();
      var paneIndex = chart.panes().length - 1;
      var entries = SUB_BUILDERS[def.id](paneIndex);
      chart.panes()[paneIndex].setStretchFactor(def.stretch || 0.26);
      subEntries[def.id] = entries;
      if (state.indicators) entries.forEach(function (e) { try { setEntryData(e, state.candles, state.indicators); } catch (err) { recordSeriesError(def.id, err); } });
    });
    if (range) { try { ts.setVisibleLogicalRange(range); } catch (e) {} }
    updateIndicatorUI();
  }
  function recordSeriesError(id, err) {
    var text = '指標更新失敗（' + id + '）：' + (err && err.message ? err.message : err);
    if (state.errors.indexOf(text) < 0) state.errors.push(text);
  }

  function setEntryData(e, list, ind) {
    if (e.kind === 'volume') { e.s.setData(toVolumeData(list)); return; }
    var arr = e.values ? e.values(ind) : null;
    if (!arr) return;
    var p = palette();
    if (e.kind === 'hist') { e.s.setData(toHistData(list, arr, p.upSoft, p.downSoft)); return; }
    if (e.gaps) { e.s.setData(toGapLineData(list, arr)); return; }
    e.s.setData(toLineData(list, arr));
  }

  function applyOverlayVisibility() {
    overlayEntries.forEach(function (group) {
      var vis = !!state.show[group.id];
      group.entries.forEach(function (e) { try { e.s.applyOptions({ visible: vis }); } catch (err) {} });
    });
  }

  // ---------- 狀態列 ----------
  function fmtNumber(v, d) { return Number(v).toLocaleString('en-US', { maximumFractionDigits: d == null ? 2 : d, minimumFractionDigits: 0 }); }
  function fmtClock(sec) { try { return new Date(sec * 1000).toLocaleTimeString('zh-TW', { hour12: false, hour: '2-digit', minute: '2-digit' }); } catch (e) { return String(sec); } }
  function fmtDateTime(iso) { var d = new Date(iso); return isNaN(d.getTime()) ? String(iso || '') : d.toLocaleString('zh-TW', { hour12: false }); }
  function liveText() {
    var li = state.liveInfo;
    if (!LIVE_MARKETS[state.market] || !LIVE_INTERVALS[state.interval]) return '此市場或週期不提供即時 bar（僅顯示歷史 K 線）';
    if (!state.show.live) return '即時更新已關閉';
    if (state.liveError) return '即時更新失敗：' + state.liveError;
    if (!li) return '即時更新：等待首次輪詢…';
    if (li.status === 'quote' && li.price != null) return '即時報價 ' + fmtNumber(li.price, 4) + (li.barTime ? ' · bar ' + fmtClock(li.barTime) : '') + ' · ' + fmtClock(li.quoteTime || Math.floor(Date.now() / 1000));
    if (li.status === 'closed') return '即時更新：休市中（僅顯示已收盤 K 線）';
    if (li.status === 'unconfigured') return '即時更新：此市場未提供即時報價';
    if (li.status === 'stale') return '即時更新：即時報價暫時不可用';
    return '即時更新：' + (li.status || '等待中');
  }
  function liveClass() {
    if (state.liveError) return 'live-err';
    var li = state.liveInfo;
    if (li && li.status === 'quote' && li.price != null) return 'live-on';
    if (li && (li.status === 'stale' || li.status === 'closed' || li.status === 'unconfigured')) return 'live-warn';
    return '';
  }
  function renderMeta() {
    var inst = $('lab-instrument'), src = $('lab-source'), cnt = $('lab-count'), live = $('lab-live-info');
    if (!state.meta) { if (inst) inst.textContent = '尚未載入'; return; }
    var m = state.meta;
    var name = m.name && m.name !== m.symbol ? m.name + ' ' : '';
    if (inst) inst.textContent = name + m.symbol + ' · ' + (INTERVAL_LABEL[state.interval] || state.interval) + (m.currency ? ' · ' + m.currency : '');
    if (src) {
      src.textContent = '來源：' + (state.source || '—');
      src.title = [state.delayNotice, state.adjustment].filter(Boolean).join(' · ');
    }
    if (cnt) cnt.textContent = '已載入 ' + state.candles.length + ' 根 K 線（time 為 UTC 秒） · 資料時間 ' + fmtDateTime(state.asOf);
    if (live) { live.textContent = liveText(); live.className = liveClass(); }
  }

  // ---------- 指標面板 ----------
  function updateIndicatorUI() {
    var count = 0;
    OVERLAYS.forEach(function (d) { if (state.show[d.id]) count++; });
    SUBS.forEach(function (d) { if (state.show[d.id]) count++; });
    var badge = $('lab-ind-count'); if (badge) badge.textContent = '(' + count + ')';
    var ovTitle = $('lab-ind-overlays-title'); if (ovTitle) ovTitle.textContent = '主圖疊加（' + OVERLAYS.length + '）';
    var subTitle = $('lab-ind-subs-title'); if (subTitle) subTitle.textContent = '副圖窗格（' + SUBS.length + '）';
    var live = $('lab-live-info'); if (live) { live.className = liveClass(); live.textContent = liveText(); }
  }
  function buildIndicatorPanel() {
    var over = $('lab-ind-overlays'), subs = $('lab-ind-subs');
    if (!over || !subs) return;
    over.textContent = ''; subs.textContent = '';
    function make(def, host) {
      var label = document.createElement('label'); label.className = 'lab-ind-item';
      var cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = !!state.show[def.id]; cb.setAttribute('data-ind', def.id);
      cb.addEventListener('change', function () { setIndicator(def.id, cb.checked); });
      var span = document.createElement('span'); span.textContent = def.label;
      label.appendChild(cb); label.appendChild(span); host.appendChild(label);
    }
    OVERLAYS.forEach(function (d) { make(d, over); });
    SUBS.forEach(function (d) { make(d, subs); });
    updateIndicatorUI();
  }
  function syncIndicatorChecks() {
    var boxes = document.querySelectorAll('#lab-ind-panel input[data-ind]');
    Array.prototype.forEach.call(boxes, function (cb) { cb.checked = !!state.show[cb.getAttribute('data-ind')]; });
    updateIndicatorUI();
  }
  function setIndicator(id, on) {
    state.show[id] = !!on;
    savePrefs();
    var isOverlay = OVERLAYS.some(function (d) { return d.id === id; });
    var isSub = SUBS.some(function (d) { return d.id === id; });
    if (isOverlay) {
      applyOverlayVisibility();
      if (state.indicators) {
        overlayEntries.forEach(function (g) {
          if (g.id !== id) return;
          g.entries.forEach(function (e) { try { setEntryData(e, state.candles, state.indicators); } catch (err) { recordSeriesError(id, err); } });
        });
      }
      if (id === 'range_extremes' && on) updateRangeExtremes();
      applyMarkers();
    } else if (isSub) {
      rebuildSubPanes();
    }
    updateIndicatorUI();
  }
  function setIndicatorPanel(open) {
    state.indPanelOpen = !!open;
    var panel = $('lab-ind-panel'), btn = $('lab-ind-toggle');
    if (panel) panel.hidden = !state.indPanelOpen;
    if (btn) btn.setAttribute('aria-expanded', state.indPanelOpen ? 'true' : 'false');
  }
  function resetIndicators() {
    var live = state.show.live;
    state.show = defaultShow();
    state.show.live = live;
    savePrefs();
    rebuildSubPanes();
    applyOverlayVisibility();
    if (state.indicators) {
      overlayEntries.forEach(function (g) { g.entries.forEach(function (e) { try { setEntryData(e, state.candles, state.indicators); } catch (err) { recordSeriesError(g.id, err); } }); });
    }
    applyMarkers();
    syncIndicatorChecks();
  }

  // ---------- 載入 K 線 ----------
  function getJson(url) {
    return fetch(url, { headers: { Accept: 'application/json' }, cache: 'no-store' }).then(function (r) {
      return r.text().then(function (text) {
        var data = {};
        if (text) { try { data = JSON.parse(text); } catch (e) { if (r.ok) throw new Error('伺服器回應格式無效'); } }
        if (!r.ok) throw new Error((data && data.error) || ('HTTP ' + r.status));
        if (!data || typeof data !== 'object') throw new Error('伺服器回應格式無效');
        return data;
      });
    });
  }
  function syncUrl() {
    try {
      var q = '?market=' + encodeURIComponent(state.market) + '&symbol=' + encodeURIComponent(state.symbol) + '&interval=' + encodeURIComponent(state.interval);
      history.replaceState(null, '', '/lw-lab.html' + q);
    } catch (e) {}
  }
  function populateIntervals(list, selected) {
    var sel = $('lab-interval'); if (!sel) return;
    var options = (Array.isArray(list) && list.length ? list : ALL_INTERVALS).filter(function (v, i, a) { return a.indexOf(v) === i; });
    if (selected && options.indexOf(selected) < 0) options.push(selected);
    sel.textContent = '';
    options.forEach(function (v) {
      var o = document.createElement('option'); o.value = v; o.textContent = (INTERVAL_LABEL[v] || v) + '（' + v + '）';
      sel.appendChild(o);
    });
    sel.value = selected || options[0];
  }
  function stopLive() { if (state.liveTimer) { clearInterval(state.liveTimer); state.liveTimer = null; } }
  function startLive() {
    stopLive();
    if (!state.show.live || !LIVE_MARKETS[state.market] || !LIVE_INTERVALS[state.interval]) { renderMeta(); return; }
    state.liveTimer = setInterval(pollLive, POLL_MS);
    pollLive();
  }
  function liveAllowed() { return !!(state.show.live && LIVE_MARKETS[state.market] && LIVE_INTERVALS[state.interval] && state.candles.length && !state.loading); }

  function loadCandles() {
    var token = ++state.token;
    stopLive();
    state.loading = true;
    state.liveBusy = false;
    state.liveInfo = null;
    state.liveError = null;
    var btn = $('lab-load'); if (btn) btn.disabled = true;
    setMsg('載入中…', '');
    var q = '/api/candles?market=' + encodeURIComponent(state.market) + '&symbol=' + encodeURIComponent(state.symbol) + '&interval=' + encodeURIComponent(state.interval) + '&limit=' + state.limit;
    getJson(q).then(function (data) {
      if (token !== state.token) return;
      state.loading = false;
      if (btn) btn.disabled = false;
      try { applyPayload(data); } catch (e) { onLoadError(e); return; }
      if (state.show.live && LIVE_MARKETS[state.market] && LIVE_INTERVALS[state.interval]) startLive();
    }).catch(function (e) {
      if (token !== state.token) return;
      state.loading = false;
      if (btn) btn.disabled = false;
      onLoadError(e);
    });
  }
  function onLoadError(e) {
    var text = e && e.message ? e.message : String(e);
    state.errors.push(text);
    setMsg('載入失敗：' + text, 'err');
    var live = $('lab-live-info'); if (live) { live.textContent = '即時更新：已停止'; live.className = 'live-err'; }
  }
  function applyPayload(data) {
    if (!data || !data.instrument || !Array.isArray(data.candles)) throw new Error('伺服器回應缺少 instrument 或 candles。');
    var list = normalizeCandles(data.candles);
    if (!list.length) throw new Error('此標的目前沒有可用的 K 線資料。');
    state.meta = { market: data.instrument.market, symbol: data.instrument.symbol, name: data.instrument.name || data.instrument.symbol, exchange: data.instrument.exchange || '', currency: data.instrument.currency || '' };
    state.market = data.instrument.market;
    state.symbol = data.instrument.symbol;
    state.interval = data.interval || state.interval;
    state.source = data.source || '';
    state.asOf = data.asOf || '';
    state.delayNotice = data.delayNotice || '';
    state.adjustment = data.adjustment || '';
    state.warnings = Array.isArray(data.warnings) ? data.warnings.filter(Boolean) : [];
    state.availableIntervals = Array.isArray(data.availableIntervals) && data.availableIntervals.length ? data.availableIntervals : ALL_INTERVALS.slice();
    state.candles = list;
    state.lastLoadedAt = Date.now();
    state.symbols[state.market] = state.symbol;
    savePrefs();
    syncUrl();
    var ms = $('lab-market'); if (ms) ms.value = state.market;
    var si = $('lab-symbol'); if (si && si.value.trim().toUpperCase() !== state.symbol) si.value = state.symbol;
    populateIntervals(state.availableIntervals, state.interval);
    renderAll();
    renderMeta();
    if (state.warnings.length) setMsg(state.warnings.join('；'), '');
    else setMsg('已載入 ' + list.length + ' 根 K 線' + (data.history && data.history.status ? '（' + data.history.status + '）' : ''), 'ok');
  }
  function renderAll() {
    var list = state.candles;
    var ind = IND.computeIndicators(list, { intraday: !!INTRADAY[state.interval] });
    state.indicators = ind;
    var p = palette();
    S.main.applyOptions({ upColor: p.up, downColor: p.down, wickUpColor: p.up, wickDownColor: p.down });
    S.main.setData(list.map(function (c) { return { time: c.time, open: c.open, high: c.high, low: c.low, close: c.close }; }));
    var precision = pricePrecision(list[list.length - 1].close);
    var priceFormat = { type: 'price', precision: precision, minMove: Math.pow(10, -precision) };
    S.main.applyOptions({ priceFormat: priceFormat });
    overlayEntries.forEach(function (group) {
      group.entries.forEach(function (e) {
        try { e.s.applyOptions({ priceFormat: priceFormat }); } catch (err) {}
        try { setEntryData(e, list, ind); } catch (err) { recordSeriesError(group.id, err); }
      });
    });
    Object.keys(subEntries).forEach(function (id) {
      subEntries[id].forEach(function (e) { try { setEntryData(e, list, ind); } catch (err) { recordSeriesError(id, err); } });
    });
    applyOverlayVisibility();
    applyMarkers();
    chart.applyOptions({ timeScale: { timeVisible: !!INTRADAY[state.interval], secondsVisible: false } });
    var n = list.length;
    rangeBusy = true;
    try { chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - 120), to: n + 1 }); } catch (e) {}
    rangeBusy = false;
    if (state.show.range_extremes) updateRangeExtremes();
  }

  // ---------- 即時 bar 更新 ----------
  function updateSeriesLast(seriesObj, arr, t, gaps, id) {
    try {
      if (arr == null) return;
      var v = arr[arr.length - 1];
      if (gaps) seriesObj.update(v != null && Number.isFinite(v) ? { time: t, value: v } : { time: t });
      else if (v != null && Number.isFinite(v)) seriesObj.update({ time: t, value: v });
    } catch (err) { recordSeriesError(id, err); }
  }
  function updateAllSeriesForLive(t, ind, list) {
    var p = palette(), last = list[list.length - 1], up = last.close >= last.open;
    overlayEntries.forEach(function (g) {
      g.entries.forEach(function (e) { updateSeriesLast(e.s, e.values(ind), t, e.gaps, g.id); });
    });
    Object.keys(subEntries).forEach(function (id) {
      subEntries[id].forEach(function (e) {
        if (e.kind === 'volume') {
          try { e.s.update({ time: t, value: last.volume == null ? 0 : last.volume, color: up ? p.upVol : p.downVol }); } catch (err) { recordSeriesError(id, err); }
        } else if (e.kind === 'hist') {
          var hv = e.values(ind)[list.length - 1];
          try { if (hv != null && Number.isFinite(hv)) e.s.update({ time: t, value: hv, color: hv >= 0 ? p.upSoft : p.downSoft }); } catch (err) { recordSeriesError(id, err); }
        } else {
          updateSeriesLast(e.s, e.values(ind), t, e.gaps, id);
        }
      });
    });
  }
  function applyLiveBar(bar, quote) {
    if (!bar || !state.candles.length) return false;
    var t = Number(bar.start), o = Number(bar.open), h = Number(bar.high), l = Number(bar.low), c = Number(bar.close), v = Number(bar.volume);
    if (![t, o, h, l, c].every(Number.isFinite) || t <= 0) return false;
    h = Math.max(h, o, c); l = Math.min(l, o, c);
    var list = state.candles, last = list[list.length - 1];
    if (t < last.time) return false;
    var barObj = { time: t, open: o, high: h, low: l, close: c, volume: Number.isFinite(v) ? v : (last.volume == null ? 0 : last.volume) };
    if (t === last.time) list[list.length - 1] = barObj; else list.push(barObj);
    try { S.main.update({ time: t, open: o, high: h, low: l, close: c }); } catch (err) { recordSeriesError('main', err); }
    var ind = IND.computeIndicators(list, { intraday: !!INTRADAY[state.interval] });
    state.indicators = ind;
    updateAllSeriesForLive(t, ind, list);
    if (state.show.range_extremes) updateRangeExtremes();
    applyMarkers();
    state.liveInfo = { status: 'quote', price: c, barTime: t, quoteTime: (quote && quote.time) || Math.floor(Date.now() / 1000) };
    renderMeta();
    return true;
  }
  function pollLive() {
    if (!liveAllowed() || state.liveBusy) return;
    var token = state.token;
    state.liveBusy = true;
    var q = '/api/live-quote?market=' + encodeURIComponent(state.market) + '&symbol=' + encodeURIComponent(state.symbol) + '&interval=' + encodeURIComponent(state.interval);
    getJson(q).then(function (data) {
      if (token !== state.token) return;
      state.liveError = null;
      if (data && data.status === 'quote' && data.quote) {
        var applied = data.quote.bar ? applyLiveBar(data.quote.bar, data.quote) : false;
        if (!applied) {
          state.liveInfo = { status: 'quote', price: data.quote.price, quoteTime: data.quote.time };
          renderMeta();
        }
      } else {
        state.liveInfo = { status: (data && data.status) || 'stale' };
        renderMeta();
      }
    }).catch(function (e) {
      if (token !== state.token) return;
      state.liveError = e && e.message ? e.message : String(e);
      renderMeta();
    }).then(function () { state.liveBusy = false; });
  }

  // ---------- 市場常用清單（datalist） ----------
  function fillDatalist(results) {
    var dl = $('lab-symbols'); if (!dl) return;
    dl.textContent = '';
    (results || []).slice(0, 80).forEach(function (r) {
      if (!r || !r.symbol) return;
      var o = document.createElement('option');
      o.value = r.symbol;
      if (r.name) o.label = r.name;
      dl.appendChild(o);
    });
  }
  function loadPopular(market) {
    return getJson('/api/search?market=' + encodeURIComponent(market) + '&q=').then(function (data) {
      var results = Array.isArray(data.results) ? data.results : [];
      fillDatalist(results);
      return results;
    }).catch(function () { fillDatalist([]); return []; });
  }

  // ---------- 事件 ----------
  function bindEvents() {
    var form = $('lab-form'), ms = $('lab-market'), is = $('lab-interval'), si = $('lab-symbol');
    if (form) form.addEventListener('submit', function (e) {
      e.preventDefault();
      var v = (si.value || '').trim();
      if (!v) { setMsg('請輸入標的代碼或從清單選取。', 'err'); return; }
      state.symbol = v.toUpperCase();
      loadCandles();
    });
    if (si) si.addEventListener('change', function () {
      var v = (si.value || '').trim();
      var opts = si.list ? si.list.options : [];
      var opt = Array.prototype.find.call(opts, function (o) { return o.value === v; });
      if (opt && opt.label) setMsg('已選擇 ' + v + '（' + opt.label + '）', '');
    });
    if (ms) ms.addEventListener('change', function () {
      state.market = ms.value;
      savePrefs();
      setMsg('載入中…', '');
      loadPopular(state.market).then(function (results) {
        var saved = state.symbols[state.market];
        var has = function (s) { return results.some(function (r) { return r.symbol === s; }); };
        var sym = has(saved) ? saved : (DEFAULT_SYMBOLS[state.market] && has(DEFAULT_SYMBOLS[state.market]) ? DEFAULT_SYMBOLS[state.market] : (results[0] && results[0].symbol) || DEFAULT_SYMBOLS[state.market] || '');
        if (si) si.value = sym;
        state.symbol = sym;
        if (sym) loadCandles(); else setMsg('請輸入標的代碼。', 'err');
      });
    });
    if (is) is.addEventListener('change', function () {
      state.interval = is.value;
      savePrefs();
      if (state.symbol) loadCandles();
    });
    var reload = $('lab-reload'); if (reload) reload.addEventListener('click', function () { if (state.symbol) loadCandles(); });
    var liveCb = $('lab-live');
    if (liveCb) {
      liveCb.checked = !!state.show.live;
      liveCb.addEventListener('change', function () {
        state.show.live = liveCb.checked;
        savePrefs();
        if (state.show.live && state.candles.length) startLive(); else { stopLive(); updateIndicatorUI(); }
      });
    }
    var indBtn = $('lab-ind-toggle'), panel = $('lab-ind-panel');
    if (indBtn) indBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      setIndicatorPanel(!state.indPanelOpen);
    });
    var resetBtn = $('lab-ind-reset');
    if (resetBtn) resetBtn.addEventListener('click', function () { resetIndicators(); });
    if (panel) panel.addEventListener('click', function (e) { e.stopPropagation(); });
    document.addEventListener('click', function () { if (state.indPanelOpen) setIndicatorPanel(false); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && state.indPanelOpen) setIndicatorPanel(false); });
  }
  function buildMarketSelect() {
    var ms = $('lab-market'); if (!ms) return;
    ms.textContent = '';
    MARKETS.forEach(function (m) { var o = document.createElement('option'); o.value = m.id; o.textContent = m.label; ms.appendChild(o); });
    ms.value = state.market;
  }
  function readQuery() {
    try {
      var q = new URLSearchParams(location.search);
      var mk = q.get('market'), sym = q.get('symbol'), iv = q.get('interval');
      if (mk && MARKETS.some(function (m) { return m.id === mk; })) state.market = mk;
      if (iv && ALL_INTERVALS.indexOf(iv) >= 0) state.interval = iv;
      if (sym) { state.symbol = sym.trim().toUpperCase(); state.symbols[state.market] = state.symbol; }
    } catch (e) {}
  }

  // ---------- 啟動 ----------
  function boot() {
    readPrefs();
    readQuery();
    buildMarketSelect();
    populateIntervals(ALL_INTERVALS, state.interval);
    var ver = $('lab-version'); if (ver) ver.textContent = 'lightweight-charts ' + (LW.version ? LW.version() : '5.x');
    initChart();
    buildIndicatorPanel();
    bindEvents();
    renderMeta();
    if (state.symbol) {
      var si = $('lab-symbol'); if (si) si.value = state.symbol;
      loadPopular(state.market);
      loadCandles();
    } else {
      loadPopular(state.market).then(function (results) {
        var sym = (DEFAULT_SYMBOLS[state.market] && results.some(function (r) { return r.symbol === DEFAULT_SYMBOLS[state.market]; }) ? DEFAULT_SYMBOLS[state.market] : (results[0] && results[0].symbol) || DEFAULT_SYMBOLS[state.market] || '');
        var si = $('lab-symbol'); if (si && sym) si.value = sym;
        state.symbol = sym || '';
        if (state.symbol) loadCandles(); else setMsg('請輸入標的代碼或從清單選取。', '');
      });
    }
  }

  // 供除錯與自動化驗證使用（不影響 UI 行為）
  window.__lwLab = {
    state: state,
    get chart() { return chart; },
    series: S,
    OVERLAYS: OVERLAYS,
    SUBS: SUBS,
    computeIndicators: IND.computeIndicators,
    normalizeCandles: normalizeCandles,
    loadCandles: loadCandles,
    pollLive: pollLive,
    applyLiveBar: applyLiveBar,
    setIndicator: setIndicator,
    setIndicatorPanel: setIndicatorPanel,
    resetIndicators: resetIndicators,
    markers: collectMarkers,
    overlays: function () { var m = {}; overlayEntries.forEach(function (g) { m[g.id] = g.entries.map(function (e) { return e.s; }); }); return m; },
    subs: function () { var m = {}; Object.keys(subEntries).forEach(function (id) { m[id] = subEntries[id].map(function (e) { return e.s; }); }); return m; },
    snapshot: function () {
      return {
        market: state.market, symbol: state.symbol, interval: state.interval, loading: state.loading,
        candles: state.candles.length, errors: state.errors.slice(),
        panes: chart ? chart.panes().map(function (p) { return { visible: p.visible(), height: p.getHeight(), stretch: p.getStretchFactor(), series: p.getSeries().length }; }) : [],
        mainBars: S.main ? S.main.data().length : 0,
        subIds: Object.keys(subEntries),
        overlayIds: overlayEntries.map(function (g) { return g.id; })
      };
    }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
