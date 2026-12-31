/* lw-lab.js：獨立圖表（lightweight-charts 附加模式）
   以既有 /api/candles（UTC 秒 time + OHLCV）與 /api/live-quote（即時 bar）驅動，
   提供簡潔看盤模式、主圖疊加指標與可自選的多窗格指標小圖。
   內建指標清單：29 組主圖疊圖＋22 組副圖窗格，共 51 組；計算在 lw-lab-ind.js。
   買賣訊號型指標不列入內建清單，計算邏輯保留供公開範例腳本使用（法遵）。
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
    { id: 'index', label: '各國指數' },
    { id: 'crypto', label: '加密貨幣' }
  ];
  var INTERVAL_LABEL = {
    '1m': '1分', '5m': '5分', '15m': '15分', '30m': '30分',
    '1h': '1小時', '4h': '4小時', '1d': '日線', '1w': '週線', '1M': '月線'
  };
  var ALL_INTERVALS = ['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w', '1M'];
  var INTRADAY = { '1m': 1, '5m': 1, '15m': 1, '30m': 1, '1h': 1, '4h': 1 };
  var LIVE_MARKETS = { tw: 1, us: 1, hk: 1, cnf: 1, commodity: 1, usf: 1, crypto: 1 };
  var LIVE_INTERVALS = { '1m': 1, '5m': 1, '15m': 1, '30m': 1, '1h': 1, '4h': 1, '1d': 1, '1w': 1, '1M': 1 };
  var PERIOD_LABEL = { '1w': '週 K 線', '1M': '月 K 線' };
  var POLL_MS = 8000;
  var LS_RED_UP = 'tw-enhance:red-up';
  var LS_PREFS = 'lw-lab:prefs';
  var DEFAULT_SYMBOLS = { tw: '2330.TW', us: 'AAPL', hk: '0700.HK', index: '^TWII' };

  // 指標登記表：主圖疊加（28 組）與副圖窗格（22 組），id 對齊智圖目錄。
  // 買賣訊號型指標（買賣轉折訊號／SuperTrend+平均成本／Buy Sell Signal／維加斯訊號／
  // 交易計畫／TW 底部擠壓）已改為公開範例腳本，不再列入內建清單：
  // 軟體不對個別有價證券內建提供買賣訊號、停損或目標價位（法遵）。
  // 計算邏輯保留於 lw-lab-ind.js（公開原始碼），參數與匯入說明見 README。
  // 例外：艾略特波浪五浪（elliott）依使用者要求保留「第 2 浪」參考訊號與 ABC 回撤價位，
  // 但每個訊號標籤一律帶「（模擬參考）」，並在指標面板顯示警語
  // 「僅供學習使用與模擬參考，非投資建議、非建議買賣點。」；仍不提供停損價位。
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
    { id: 'ema_scalper', label: 'EMA(20) 穿越標記' },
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
    { id: 'tv_martingale', label: '馬丁格爾平均成本（DCA）' },
    { id: 'volume_profile', label: '錨定成交量分佈（120 根）' },
    { id: 'range_extremes', label: '區間高低點（可見範圍）' },
    { id: 'tv_coil', label: 'Coil Reclaim（日線天花板／地板）' },
    { id: 'btc_dfv', label: 'BTC_DFV 動態底部估值（鏈上；轉移價值近似）' },
    { id: 'elliott', label: '艾略特波浪五浪（QuantEdge；訊號為模擬參考）' }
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

  // BTC_DFV 的參數預設值與合法範圍（與 market-data.mjs 的 clamp 規則對齊）。
  var DFV_PARAM_LIMITS = {
    sigma: { min: 0, max: 0.9, fallback: 0.15 },
    maxDeduction: { min: 0, max: 50, fallback: 10 },
    smoothLength: { min: 1, max: 90, fallback: 5 },
    zoneWidth: { min: 0, max: 50, fallback: 10 }
  };
  function defaultDfvParams() {
    return { mode: '穩健模型', transferPeriod: '近365天', sigma: 0.15, maxDeduction: 10, smoothLength: 5, zoneWidth: 10 };
  }
  function clampDfvNumber(key, value) {
    var lim = DFV_PARAM_LIMITS[key];
    var n = Number(value);
    if (!Number.isFinite(n)) return lim.fallback;
    if (n < lim.min) return lim.min;
    if (n > lim.max) return lim.max;
    return key === 'smoothLength' ? Math.round(n) : n;
  }
  function normalizeDfvParams(saved) {
    var out = defaultDfvParams();
    if (saved && typeof saved === 'object') {
      if (saved.mode === '成本模型' || saved.mode === '穩健模型') out.mode = saved.mode;
      if (saved.transferPeriod === '全歷史' || saved.transferPeriod === '近365天') out.transferPeriod = saved.transferPeriod;
      Object.keys(DFV_PARAM_LIMITS).forEach(function (k) {
        if (saved[k] !== undefined && saved[k] !== null && saved[k] !== '') out[k] = clampDfvNumber(k, saved[k]);
      });
    }
    return out;
  }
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
    market: 'tw', symbol: '', interval: '1d', limit: 800,
    candles: [], futureTimes: [], indicators: null, meta: null, source: '', asOf: '', delayNotice: '', adjustment: '', btcDfv: null, btcDfvError: '',
    warnings: [], availableIntervals: ALL_INTERVALS.slice(),
    loading: false, token: 0, errors: [], lastLoadedAt: null,
    liveTimer: null, liveBusy: false, liveInfo: null, symbols: {}, symbolDirectory: [], symbolPopular: [],
    // datalist 被輸入過濾縮窄後的旗標：離開輸入框時要還原完整清單
    datalistNarrowed: false,
    // 完整標的清單瀏覽面板（3.11.21）：資料來源為完整清單本身，不受 datalist 縮窄影響
    browse: { open: false, query: '', shown: 0, rows: [], remote: false, remoteRows: null },
    show: defaultShow(), indPanelOpen: false,
    // BTC_DFV 可調參數（3.11.33）：與伺服器 /api/btc-dfv 的夾邊界規則一致。
    btcDfvParams: defaultDfvParams(),
    // K 線回放（3.11.16）：只裁切「顯示用視窗」，原始 K 線資料完全不動
    replay: { active: false, index: 0, playing: false, speed: 1, timer: null, rangeOn: false, rangeStart: 0, rangeEnd: null },
    news: { open: false, loading: false, seq: 0, keyword: '', items: [], sources: [], fetchedAt: '', cached: false, stale: false, staleReason: '', timer: null },
    agent: { open: false, busy: false, settingsOpen: false, bannerExpanded: false, messages: [], config: null, configLoaded: false, configError: '', reqSeq: 0 }
  };

  // ---------- 偏好設定 ----------
  function readPrefs() {
    try {
      var p = JSON.parse(localStorage.getItem(LS_PREFS) || 'null');
      if (p && typeof p === 'object') {
        if (p.symbols && typeof p.symbols === 'object') state.symbols = p.symbols;
        if (p.show) state.show = normalizeShow(p.show);
        if (p.btcDfvParams) state.btcDfvParams = normalizeDfvParams(p.btcDfvParams);
        if (typeof p.interval === 'string' && ALL_INTERVALS.indexOf(p.interval) >= 0) state.interval = p.interval;
        if (typeof p.market === 'string' && MARKETS.some(function (m) { return m.id === p.market; })) state.market = p.market;
      }
    } catch (e) {}
  }
  function savePrefs() {
    try {
      localStorage.setItem(LS_PREFS, JSON.stringify({ market: state.market, interval: state.interval, symbols: state.symbols, show: state.show, btcDfvParams: state.btcDfvParams }));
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
  var FUTURE_BARS = { '1m': 60, '5m': 60, '15m': 48, '30m': 48, '1h': 48, '4h': 40, '1d': 45, '1w': 26, '1M': 24 };
  function intervalSeconds(iv) { return ({ '1m': 60, '5m': 300, '15m': 900, '30m': 1800, '1h': 3600, '4h': 14400 })[iv] || 0; }
  function futureBarCount(iv) { var n = FUTURE_BARS[iv]; return Number.isInteger(n) ? n : 45; }
  function buildFutureTimes(lastTime, iv, count) {
    var out = [];
    if (!Number.isFinite(lastTime) || lastTime <= 0) return out;
    var n = count == null ? futureBarCount(iv) : count;
    if (iv === '1M') {
      var d = new Date(lastTime * 1000), y = d.getUTCFullYear(), m = d.getUTCMonth();
      for (var i = 1; i <= n; i++) out.push(Math.floor(Date.UTC(y, m + i, 1) / 1000));
      return out;
    }
    var step = iv === '1w' ? 7 * 86400 : iv === '1d' ? 86400 : intervalSeconds(iv);
    if (!step) step = 86400;
    for (var k = 1; k <= n; k++) out.push(lastTime + step * k);
    return out;
  }
  function futureSeriesData(list) {
    var fut = state.futureTimes || [], out = [];
    if (!fut.length || !list.length) return out;
    var v = list[list.length - 1].close;
    for (var i = 0; i < fut.length; i++) out.push({ time: fut[i], value: v });
    return out;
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
    add('ema_scalper', [lineEntry(mk({ color: '#35c3d6', lineWidth: 1.4 }), function (ind) { return ind.emaScalper.ema; })]);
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
    add('tv_coil', [
      lineEntry(mk({ color: '#ffca70', lineWidth: 2 }), function (ind) { return ind.coil.ceiling; }, { gaps: true }),
      lineEntry(mk({ color: '#ff9a52', lineWidth: 2 }), function (ind) { return ind.coil.floor; }, { gaps: true })
    ]);
    add('btc_dfv', [
      lineEntry(mk({ color: '#e9f0fa', lineWidth: 1.8 }), function (ind) { return ind.btcDfv.floor; }),
      lineEntry(mk({ color: 'rgba(143,168,198,.55)', lineWidth: 1, lineStyle: LW.LineStyle.Dashed }), function (ind) { return ind.btcDfv.cost; }),
      lineEntry(mk({ color: 'rgba(233,240,250,.3)', lineWidth: 1, lineStyle: LW.LineStyle.Dashed }), function (ind) { return ind.btcDfv.upper; }),
      lineEntry(mk({ color: 'rgba(233,240,250,.3)', lineWidth: 1, lineStyle: LW.LineStyle.Dashed }), function (ind) { return ind.btcDfv.lower; })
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
    // 標記只呈現客觀型態（穿越、交叉、突破方向），不畫買賣訊號或停損價位（法遵）
    if (state.show.ema_scalper && ind.emaScalper) {
      for (i = 0; i < n; i++) { if (ind.emaScalper.buy[i]) add(i, 'belowBar', 'arrowUp', '#15b17b', '上穿EMA20'); else if (ind.emaScalper.sell[i]) add(i, 'aboveBar', 'arrowDown', '#ef5563', '下穿EMA20'); }
    }
    if (state.show.tv_ma_7_21 && ind.maCross) {
      for (i = 0; i < n; i++) if (ind.maCross.cross[i]) add(i, 'aboveBar', 'circle', '#4f8cff', '交叉');
    }
    if (state.show.tv_breakout_channel && ind.breakout) {
      for (i = 0; i < n; i++) {
        if (ind.breakout.upBreak[i]) add(i, 'belowBar', 'arrowUp', '#00ff84', '▲');
        if (ind.breakout.downBreak[i]) add(i, 'aboveBar', 'arrowDown', '#ff5a4d', '▼');
      }
    }
    // 艾略特波浪「第 2 浪」參考訊號：依使用者要求保留，標籤一律帶「（模擬參考）」並附面板警語。
    if (state.show.elliott && ind.elliott) {
      for (i = 0; i < n; i++) {
        if (ind.elliott.signalBull[i]) add(i, 'belowBar', 'arrowUp', '#00e676', 'W2買點（模擬參考）');
        else if (ind.elliott.signalBear[i]) add(i, 'aboveBar', 'arrowDown', '#ff5252', 'W2空點（模擬參考）');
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
    S.future = chart.addSeries(LW.LineSeries, {
      color: 'rgba(0, 0, 0, 0)', lineVisible: false, lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false,
      autoscaleInfoProvider: function () { return null; }
    }, 0);
    addOverlaySeries();
    rebuildSubPanes();
    try {
      chart.timeScale().subscribeVisibleLogicalRangeChange(function () {
        if (rangeBusy) return;
        renderDrawings();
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
    renderDrawings();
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
  function fmtDay(sec) { try { return new Date(sec * 1000).toLocaleDateString('zh-TW', { hour12: false }); } catch (e) { return String(sec); } }
  function liveText() {
    var li = state.liveInfo;
    if (!LIVE_MARKETS[state.market] || !LIVE_INTERVALS[state.interval]) return '此市場或週期不提供即時 bar（僅顯示歷史 K 線）';
    if (!state.show.live) return '即時更新已關閉';
    if (state.liveError) return '即時更新失敗：' + state.liveError;
    if (!li) return '即時更新：等待首次輪詢…';
    if (li.status === 'quote-no-bar') {
      return '即時報價 ' + fmtNumber(li.price, 4) + ' · 但本期間 K 線未更新（最後更新 ' + (li.barTime ? fmtDay(li.barTime) : '—') + '）· ' + fmtClock(li.quoteTime || Math.floor(Date.now() / 1000));
    }
    if (li.status === 'quote' && li.price != null) return '即時報價 ' + fmtNumber(li.price, 4) + (li.barLabel ? ' · ' + li.barLabel : (li.barTime ? ' · bar ' + fmtClock(li.barTime) : '')) + (li.volumeStale ? ' · 成交量沿用上一期間值' : '') + ' · ' + fmtClock(li.quoteTime || Math.floor(Date.now() / 1000));
    if (li.status === 'closed') return '即時更新：休市中（僅顯示已收盤 K 線）';
    if (li.status === 'unconfigured') return '即時更新：此市場未提供即時報價';
    if (li.status === 'stale') return '即時更新：即時報價暫時不可用';
    return '即時更新：' + (li.status || '等待中');
  }
  function liveClass() {
    if (state.liveError) return 'live-err';
    var li = state.liveInfo;
    if (li && li.status === 'quote' && li.price != null) return 'live-on';
    if (li && (li.status === 'stale' || li.status === 'closed' || li.status === 'unconfigured' || li.status === 'quote-no-bar')) return 'live-warn';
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
    var vis = visibleCandles();
    if (cnt) cnt.textContent = (state.replay.active ? '回放顯示 ' + vis.length + ' / ' + state.candles.length + ' 根 K 線' : '已載入 ' + state.candles.length + ' 根 K 線') + '（time 為 UTC 秒） · 資料時間 ' + fmtDateTime(state.asOf);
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
    var dfvGroup = $('lab-dfv-group'); if (dfvGroup) dfvGroup.hidden = !state.show.btc_dfv;
    var elNote = $('lab-ind-elliott-note'); if (elNote) elNote.hidden = !state.show.elliott;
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
    bindDfvParamPanel();
    SUBS.forEach(function (d) { make(d, subs); });
    updateIndicatorUI();
  }
  // BTC_DFV 參數表單：讀取欄位、夾邊界、套用後重新向伺服器索取。
  function syncDfvParamPanel() {
    var p = normalizeDfvParams(state.btcDfvParams);
    var map = { 'lab-dfv-mode': 'mode', 'lab-dfv-period': 'transferPeriod', 'lab-dfv-sigma': 'sigma', 'lab-dfv-maxdeduction': 'maxDeduction', 'lab-dfv-smooth': 'smoothLength', 'lab-dfv-zone': 'zoneWidth' };
    Object.keys(map).forEach(function (id) {
      var el = $(id); if (el) el.value = String(p[map[id]]);
    });
  }
  function readDfvParamPanel() {
    var p = defaultDfvParams();
    var mode = $('lab-dfv-mode'), period = $('lab-dfv-period');
    if (mode) p.mode = mode.value === '成本模型' ? '成本模型' : '穩健模型';
    if (period) p.transferPeriod = period.value === '全歷史' ? '全歷史' : '近365天';
    Object.keys(DFV_PARAM_LIMITS).forEach(function (k) {
      var el = $('lab-dfv-' + (k === 'maxDeduction' ? 'maxdeduction' : k === 'smoothLength' ? 'smooth' : k === 'zoneWidth' ? 'zone' : k));
      if (el) p[k] = clampDfvNumber(k, el.value);
    });
    return normalizeDfvParams(p);
  }
  function setDfvHint(text, isErr) {
    var el = $('lab-dfv-hint'); if (!el) return;
    el.textContent = text || ''; el.className = 'lab-dfv-hint' + (isErr ? ' err' : '');
  }
  function bindDfvParamPanel() {
    var applyBtn = $('lab-dfv-apply'), defaultBtn = $('lab-dfv-default');
    if (!applyBtn || !defaultBtn) return;
    applyBtn.addEventListener('click', function () {
      state.btcDfvParams = readDfvParamPanel();
      savePrefs();
      syncDfvParamPanel();
      state.btcDfv = null; state.btcDfvError = '';
      if (!state.show.btc_dfv) { setDfvHint('請先勾選 BTC_DFV 指標', true); return; }
      setDfvHint('已套用，重新載入估值…', false);
      loadBtcDfv();
    });
    defaultBtn.addEventListener('click', function () {
      state.btcDfvParams = defaultDfvParams();
      savePrefs();
      syncDfvParamPanel();
      state.btcDfv = null; state.btcDfvError = '';
      if (!state.show.btc_dfv) { setDfvHint('已還原預設（勾選 BTC_DFV 後生效）', false); return; }
      setDfvHint('已還原預設，重新載入估值…', false);
      loadBtcDfv();
    });
    syncDfvParamPanel();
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
      if (id === 'btc_dfv') {
        if (on && !state.btcDfv && !state.btcDfvError) loadBtcDfv();
        if (on) syncDfvParamPanel();
        setDfvHint('', false);
        refreshBtcDfvMessage();
      }
      applyMarkers();
      try { renderDrawings(); } catch (errEl) { recordSeriesError('elliott', errEl); }
    } else if (isSub) {
      rebuildSubPanes();
    }
    updateIndicatorUI();
    refreshTreePanel();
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
    try { renderDrawings(); } catch (errEl) { recordSeriesError('elliott', errEl); }
    syncIndicatorChecks();
  }

  // ---------- 載入 K 線 ----------
  function isTimeoutError(e) { return !!(e && (e.name === 'TimeoutError' || e.name === 'AbortError')); }
  function getJson(url, timeoutMs) {
    return fetch(url, { headers: { Accept: 'application/json' }, cache: 'no-store', signal: AbortSignal.timeout(timeoutMs || 60000) }).then(function (r) {
      return r.text().then(function (text) {
        var data = {};
        if (text) { try { data = JSON.parse(text); } catch (e) { if (r.ok) throw new Error('伺服器回應格式無效'); } }
        if (!r.ok) throw new Error((data && data.error) || ('HTTP ' + r.status));
        if (!data || typeof data !== 'object') throw new Error('伺服器回應格式無效');
        return data;
      });
    }).catch(function (e) { if (isTimeoutError(e)) throw new Error('請求逾時，請稍後再試。'); throw e; });
  }
  function postJson(url, body, timeoutMs) {
    return fetch(url, { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}), cache: 'no-store', signal: AbortSignal.timeout(timeoutMs || 60000) }).then(function (r) {
      return r.text().then(function (text) {
        var data = {};
        if (text) { try { data = JSON.parse(text); } catch (e) { if (r.ok) throw new Error('伺服器回應格式無效'); } }
        if (!r.ok) throw new Error((data && data.error) || ('HTTP ' + r.status));
        if (!data || typeof data !== 'object') throw new Error('伺服器回應格式無效');
        return data;
      });
    }).catch(function (e) { if (isTimeoutError(e)) throw new Error('請求逾時，請稍後再試。'); throw e; });
  }

  // ---------- 右側抽屜共用（新聞／智能體） ----------
  function syncDrawerGeometry() {
    var header = document.querySelector('.lab-top'), foot = document.querySelector('.lab-foot');
    var top = header ? header.getBoundingClientRect().bottom + 8 : 112;
    // 抽屜下緣：避開頁腳（若還在），否則貼近視窗底部。回放工具列已移入頁首，抽屜上緣自然在它下方。
    var edge = window.innerHeight;
    if (foot) edge = Math.min(edge, foot.getBoundingClientRect().top);
    var bottom = (window.innerHeight - edge) + 8;
    document.documentElement.style.setProperty('--drawer-top', Math.round(top) + 'px');
    document.documentElement.style.setProperty('--drawer-bottom', Math.round(bottom) + 'px');
  }
  function closeDrawers(except) {
    if (except !== 'news' && state.news.open) closeNews();
    if (except !== 'agent' && state.agent.open) closeAgent();
    if (except !== 'tree' && treeState.open) closeTree();
  }
  function relTime(iso) {
    var t = Date.parse(iso);
    if (!Number.isFinite(t)) return '';
    var diff = Date.now() - t;
    if (diff < 0) diff = 0;
    var min = Math.floor(diff / 60000);
    if (min < 1) return '剛剛';
    if (min < 60) return min + ' 分鐘前';
    var hr = Math.floor(min / 60);
    if (hr < 24) return hr + ' 小時前';
    var d = new Date(t);
    function p(x) { return String(x).padStart(2, '0'); }
    return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  // ---------- 新聞抽屜 ----------
  function setNewsStatus(text, kind) {
    var el = $('lab-news-status'); if (!el) return;
    if (!text) { el.hidden = true; el.textContent = ''; el.className = 'lab-news-status'; return; }
    el.hidden = false; el.textContent = text; el.className = 'lab-news-status' + (kind ? ' ' + kind : '');
  }
  function updateNewsContext() {
    var el = $('lab-news-context'); if (!el) return;
    if (state.news.keyword) { el.textContent = '搜尋：' + state.news.keyword; return; }
    var m = state.meta;
    el.textContent = m ? ((m.name && m.name !== m.symbol ? m.name + ' ' : '') + m.symbol) : '';
  }
  function renderNews(data) {
    var list = $('lab-news-list'), foot = $('lab-news-foot'); if (!list) return;
    list.textContent = '';
    var items = Array.isArray(data.items) ? data.items : [];
    state.news.items = items;
    state.news.sources = Array.isArray(data.sources) ? data.sources : [];
    state.news.fetchedAt = data.fetchedAt || '';
    state.news.cached = !!data.cached;
    state.news.stale = !!data.stale;
    state.news.staleReason = data.staleReason || '';
    if (!items.length) {
      var empty = document.createElement('div'); empty.className = 'lab-news-empty';
      empty.textContent = state.news.keyword ? ('目前沒有找到「' + state.news.keyword + '」的相關新聞，可按右上角重新整理再試一次。') : '目前沒有找到此標的的相關新聞，可按右上角重新整理再試一次。';
      list.appendChild(empty);
      if (foot) foot.textContent = '';
      return;
    }
    items.forEach(function (it) {
      var a = document.createElement('a'); a.className = 'lab-news-item';
      a.href = /^https?:\/\//i.test(it.link || '') ? it.link : '#';
      a.target = '_blank'; a.rel = 'noopener noreferrer'; a.title = it.title || '';
      var t = document.createElement('div'); t.className = 'lab-news-item-title'; t.textContent = it.title || ''; a.appendChild(t);
      if (it.summary) { var s = document.createElement('div'); s.className = 'lab-news-item-summary'; s.textContent = it.summary; a.appendChild(s); }
      var meta = document.createElement('div'); meta.className = 'lab-news-item-meta';
      var src = document.createElement('span'); src.className = 'lab-news-item-source'; src.textContent = it.source || '新聞來源'; meta.appendChild(src);
      var rt = relTime(it.publishedAt);
      if (rt) {
        var dot = document.createElement('span'); dot.textContent = '·'; meta.appendChild(dot);
        var tm = document.createElement('span'); tm.className = 'lab-news-item-time'; tm.textContent = rt; meta.appendChild(tm);
      }
      var go = document.createElement('span'); go.className = 'lab-news-item-go'; go.textContent = '↗'; go.setAttribute('aria-hidden', 'true'); meta.appendChild(go);
      a.appendChild(meta); list.appendChild(a);
    });
    if (foot) {
      var parts = [];
      if (state.news.sources.length) parts.push('來源：' + state.news.sources.join('、'));
      var ft = Date.parse(state.news.fetchedAt);
      if (Number.isFinite(ft)) {
        var d = new Date(ft);
        function p2(x) { return String(x).padStart(2, '0'); }
        parts.push('更新 ' + (d.getMonth() + 1) + '/' + d.getDate() + ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes()) + ':' + p2(d.getSeconds()));
      }
      if (state.news.stale) parts.push(state.news.staleReason ? ('上次結果（' + state.news.staleReason + '）') : '離線快取（來源暫時無法連線）');
      else if (state.news.cached) parts.push('伺服器快取（3 分鐘內）');
      foot.textContent = parts.join(' · ');
    }
  }
  function loadNews(refresh) {
    var token = ++state.news.seq;
    state.news.loading = true;
    var btn = $('lab-news-refresh'); if (btn) btn.disabled = true;
    if (!state.news.items.length) setNewsStatus(state.news.keyword ? ('正在搜尋「' + state.news.keyword + '」…') : '正在載入新聞…', 'loading');
    var url;
    if (state.news.keyword) url = '/api/news?q=' + encodeURIComponent(state.news.keyword) + '&limit=30';
    else {
      var m = state.meta || {};
      url = '/api/news?symbol=' + encodeURIComponent(m.symbol || state.symbol || '') + '&market=' + encodeURIComponent(m.market || state.market || '') + '&name=' + encodeURIComponent(m.name || '') + '&limit=30';
    }
    if (refresh) url += '&refresh=1';
    getJson(url, 90000).then(function (data) {
      if (token !== state.news.seq) return;
      state.news.loading = false; if (btn) btn.disabled = false;
      renderNews(data);
      if (data && data.stale && refresh && data.warning) setNewsStatus(data.warning, 'error');
      else if (data && data.partial && Array.isArray(data.warnings) && data.warnings.length && data.items && data.items.length) setNewsStatus('部分新聞來源失敗：' + data.warnings.join('；').slice(0, 160), 'error');
      else setNewsStatus('', '');
    }).catch(function (e) {
      if (token !== state.news.seq) return;
      state.news.loading = false; if (btn) btn.disabled = false;
      state.news.items = []; state.news.sources = []; state.news.fetchedAt = ''; state.news.cached = false; state.news.stale = false; state.news.staleReason = '';
      var list = $('lab-news-list'); if (list) list.textContent = '';
      var foot = $('lab-news-foot'); if (foot) foot.textContent = '';
      setNewsStatus('新聞載入失敗：' + (e && e.message ? e.message : e), 'error');
    });
  }
  function applyNewsSearch() {
    var input = $('lab-news-input'), clearBtn = $('lab-news-clear');
    var v = (input && input.value ? input.value : '').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (input) input.value = v;
    if (clearBtn) clearBtn.hidden = !v;
    if (!v) {
      if (state.news.keyword) clearNewsSearch();
      return;
    }
    if (v === state.news.keyword) return;
    state.news.keyword = v; state.news.items = [];
    updateNewsContext(); loadNews(false);
  }
  function clearNewsSearch() {
    var input = $('lab-news-input'), clearBtn = $('lab-news-clear');
    if (input) input.value = '';
    if (clearBtn) clearBtn.hidden = true;
    if (!state.news.keyword) return;
    state.news.keyword = ''; state.news.items = [];
    updateNewsContext(); loadNews(false);
  }
  function openNews() {
    if (state.indPanelOpen) setIndicatorPanel(false);
    closeDrawers('news');
    state.news.open = true;
    var panel = $('lab-news-panel'), btn = $('lab-news-toggle');
    if (panel) panel.hidden = false;
    if (btn) btn.setAttribute('aria-expanded', 'true');
    syncDrawerGeometry(); updateNewsContext();
    if (state.news.timer) clearInterval(state.news.timer);
    state.news.timer = setInterval(function () { if (state.news.open && !state.news.loading) loadNews(false); }, 120000);
    loadNews(false);
  }
  function closeNews() {
    state.news.open = false;
    var panel = $('lab-news-panel'), btn = $('lab-news-toggle');
    if (panel) panel.hidden = true;
    if (btn) btn.setAttribute('aria-expanded', 'false');
    if (state.news.timer) { clearInterval(state.news.timer); state.news.timer = null; }
    state.news.seq++;
    state.news.loading = false;
    var rb = $('lab-news-refresh'); if (rb) rb.disabled = false;
  }
  function bindNewsEvents() {
    var btn = $('lab-news-toggle'); if (btn) btn.addEventListener('click', function () { if (state.news.open) closeNews(); else openNews(); });
    var closeBtn = $('lab-news-close'); if (closeBtn) closeBtn.addEventListener('click', closeNews);
    var refreshBtn = $('lab-news-refresh'); if (refreshBtn) refreshBtn.addEventListener('click', function () { if (!state.news.loading) loadNews(true); });
    var form = $('lab-news-form'); if (form) form.addEventListener('submit', function (e) { e.preventDefault(); applyNewsSearch(); });
    var input = $('lab-news-input'), clearBtn = $('lab-news-clear');
    if (input) input.addEventListener('input', function () { if (clearBtn) clearBtn.hidden = !input.value.trim(); });
    if (clearBtn) clearBtn.addEventListener('click', function () { clearNewsSearch(); if (input) input.focus(); });
  }

  // ---------- 圖表智能體抽屜 ----------
  var AGENT_WELCOME = '你好，我是獨立圖表的圖表智能體。我會依目前載入的 K 線與技術指標（趨勢、動能、量能、波動、關鍵價位）回答問題；未設定 AI 模型時以本機規則分析，設定金鑰後可改用外部模型對話。\n可以點下方快速提問，或直接輸入你的問題。需要申請免費 API 金鑰或設定步驟，請看下方「AI 模型設定」內的「設定引導教學與免費 API 站點」。';
  var PROVIDER_HINTS = {
    openai: 'OpenAI 官方 API（付費，需綁定付款方式）。',
    gemini: 'Google AI Studio 提供免費額度（免綁卡、部分地區不支援）；申請金鑰與免費模型清單見教學。',
    groq: 'Groq 免綁卡、限速免費，回應快；申請金鑰與建議模型見教學。',
    openrouter: 'OpenRouter 有標示 :free 的免費模型（每日上限）；申請金鑰與免費模型清單見教學。',
    ollama: 'Ollama 在本機執行模型，完全免費、可離線；先安裝並 ollama pull 模型，金鑰欄填任意字串即可。',
    anthropic: 'Anthropic Claude API（付費）。',
    custom: '自訂 OpenAI 相容端點；可填 Cloudflare Workers AI、Pollinations、SiliconFlow 等免費站點，詳見教學。'
  };
  function updateProviderHint() {
    var el = $('lab-agent-provider-hint'), sel = $('lab-agent-provider');
    if (!el) return;
    var id = sel ? sel.value : '';
    el.textContent = PROVIDER_HINTS[id] || '';
  }
  function agentContextText() {
    var m = state.meta;
    return m ? ((m.name && m.name !== m.symbol ? m.name + ' ' : '') + m.symbol + ' · ' + (INTERVAL_LABEL[state.interval] || state.interval)) : '';
  }
  function updateAgentContext() { var el = $('lab-agent-context'); if (el) el.textContent = agentContextText(); }
  function agentModeText() {
    var c = state.agent.config;
    if (c && c.hasKey) {
      var p = (c.providers || []).filter(function (x) { return x.id === c.provider; })[0];
      return 'AI 模型：' + (p ? p.label : c.provider) + ' · ' + c.model + '（金鑰 ' + c.keyMasked + '）';
    }
    if (state.agent.configError) return '無法讀取 AI 設定，暫以本機技術分析模式 · 內容僅供參考，不構成投資建議';
    return '本機技術分析模式 · 內容僅供參考，不構成投資建議';
  }
  function updateAgentFoot() { var el = $('lab-agent-foot'); if (el) el.textContent = agentModeText(); }
  function setAgentView(showSettings) {
    state.agent.settingsOpen = !!showSettings;
    var chat = $('lab-agent-chat'), view = $('lab-agent-settings-view'), banner = $('lab-agent-banner'), btn = $('lab-agent-settings-btn');
    if (chat) chat.hidden = state.agent.settingsOpen;
    if (view) view.hidden = !state.agent.settingsOpen;
    if (banner) banner.hidden = state.agent.settingsOpen;
    if (btn) btn.setAttribute('aria-pressed', state.agent.settingsOpen ? 'true' : 'false');
    if (state.agent.settingsOpen) {
      if (!state.agent.configLoaded) loadAgentConfig();
      var back = $('lab-agent-settings-back'); if (back) { try { back.focus(); } catch (e) {} }
    } else if (state.agent.open) {
      var input = $('lab-agent-input'); if (input) { try { input.focus(); } catch (e) {} }
    }
  }
  function updateAgentBanner() {
    var host = $('lab-agent-banner'); if (!host) return;
    host.textContent = '';
    var cfg = state.agent.config;
    var has = !!(cfg && cfg.hasKey);
    var configError = !has && !!state.agent.configError;
    if (!has) state.agent.bannerExpanded = false;
    var expanded = has && !!state.agent.bannerExpanded;
    var compact = has && !expanded;
    host.className = 'lab-agent-banner' + (has ? ' ai' : '') + (compact ? ' compact' : '') + (configError ? ' err' : '');
    var p = (has && cfg.providers) ? cfg.providers.filter(function (x) { return x.id === cfg.provider; })[0] : null;
    var label = p ? p.label : (has ? cfg.provider : '');
    if (compact) {
      var toggle = document.createElement('button');
      toggle.type = 'button'; toggle.id = 'lab-agent-banner-toggle'; toggle.className = 'lab-agent-banner-chip';
      toggle.title = 'AI 模型已啟用：' + label + ' · ' + cfg.model + '（金鑰 ' + cfg.keyMasked + '，只存本機）｜點擊展開詳細';
      toggle.setAttribute('aria-expanded', 'false');
      var dot = document.createElement('span'); dot.className = 'lab-agent-banner-dot'; dot.setAttribute('aria-hidden', 'true'); dot.textContent = '●';
      toggle.appendChild(dot);
      var chipText = document.createElement('span'); chipText.className = 'lab-agent-banner-chip-text';
      chipText.textContent = 'AI 已啟用 · ' + label + ' · ' + cfg.model;
      toggle.appendChild(chipText);
      var caret = document.createElement('span'); caret.className = 'lab-agent-banner-caret'; caret.setAttribute('aria-hidden', 'true'); caret.textContent = '▾';
      toggle.appendChild(caret);
      toggle.addEventListener('click', function () { state.agent.bannerExpanded = true; updateAgentBanner(); });
      host.appendChild(toggle);
      return;
    }
    var text = document.createElement('div'); text.className = 'lab-agent-banner-text';
    var main = document.createElement('span');
    if (has) {
      main.textContent = 'AI 模型已啟用：' + label + ' · ' + cfg.model;
      text.appendChild(main);
      var sub = document.createElement('small'); sub.textContent = '金鑰 ' + cfg.keyMasked + '（只存本機）；對話會送到此站點。'; text.appendChild(sub);
    } else if (configError) {
      main.textContent = '無法讀取 AI 設定：' + state.agent.configError;
      text.appendChild(main);
      var subErr = document.createElement('small'); subErr.textContent = '目前暫以本機技術分析模式回覆；請確認本機服務正常後重試。'; text.appendChild(subErr);
    } else {
      main.textContent = '目前使用本機技術分析模式（未設定 AI 金鑰）';
      text.appendChild(main);
      var sub2 = document.createElement('small'); sub2.textContent = '想改用生成式 AI 對話？可從 Gemini／Groq／OpenRouter／本機 Ollama 免費站點申請金鑰。'; text.appendChild(sub2);
    }
    host.appendChild(text);
    var b = document.createElement('button'); b.type = 'button'; b.className = 'lab-btn lab-small' + (has ? '' : ' lab-primary'); b.id = 'lab-agent-banner-btn'; b.textContent = has ? '變更設定' : configError ? '重試讀取' : '立即設定 AI 模型';
    b.addEventListener('click', function () { if (configError) { setAgentConfigMsg('讀取中…', false); loadAgentConfig(); } else setAgentView(true); });
    host.appendChild(b);
    var a = document.createElement('a'); a.href = '/lw-lab-agent-guide.html'; a.target = '_blank'; a.rel = 'noopener'; a.id = 'lab-agent-banner-guide'; a.textContent = '免費 API 站點與教學 ↗';
    host.appendChild(a);
    if (has) {
      var col = document.createElement('button'); col.type = 'button'; col.id = 'lab-agent-banner-collapse'; col.className = 'lab-btn lab-small lab-agent-banner-collapse'; col.title = '收合提示'; col.textContent = '收合 ▴';
      col.addEventListener('click', function () { state.agent.bannerExpanded = false; updateAgentBanner(); });
      host.appendChild(col);
    }
  }
  function setAgentConfigMsg(text, isErr) {
    var el = $('lab-agent-config-msg'); if (!el) return;
    el.textContent = text || ''; el.className = 'lab-agent-config-msg' + (isErr ? ' err' : '');
  }
  function applyAgentConfigUI() {
    var cfg = state.agent.config; if (!cfg) return;
    var sel = $('lab-agent-provider');
    if (sel) {
      sel.textContent = '';
      (cfg.providers || []).forEach(function (p) { var o = document.createElement('option'); o.value = p.id; o.textContent = p.label; sel.appendChild(o); });
      sel.value = cfg.provider;
    }
    var base = $('lab-agent-base'), model = $('lab-agent-model'), key = $('lab-agent-key');
    if (base) base.value = cfg.baseUrl || '';
    if (model) model.value = cfg.model || '';
    if (key) { key.value = ''; key.placeholder = cfg.hasKey ? ('已儲存 ' + cfg.keyMasked + '（留空表示不變更）') : '尚未設定'; }
    updateProviderHint();
    updateAgentFoot();
    updateAgentBanner();
    if (cfg.configWarning) setAgentConfigMsg(cfg.configWarning + '；儲存時會先將原檔備份為 agent.json.bak。', true);
    else setAgentConfigMsg('', false);
  }
  function loadAgentConfig() {
    return getJson('/api/agent/config', 15000).then(function (cfg) {
      state.agent.config = cfg; state.agent.configLoaded = true; state.agent.configError = '';
      applyAgentConfigUI(); return cfg;
    }).catch(function (e) {
      var msg = (e && e.message ? e.message : String(e));
      state.agent.configLoaded = false; state.agent.configError = msg;
      setAgentConfigMsg('讀取設定失敗：' + msg, true);
      updateAgentFoot(); updateAgentBanner();
      return null;
    });
  }
  function saveAgentConfig(clearKey) {
    var cfg = state.agent.config; if (!cfg) { setAgentConfigMsg(clearKey ? '尚未成功讀取 AI 設定，金鑰未清除；請返回聊天檢視按「重試讀取」後再試。' : '尚未成功讀取 AI 設定，請返回聊天檢視按「重試讀取」後再試。', true); return; }
    var sel = $('lab-agent-provider'), base = $('lab-agent-base'), model = $('lab-agent-model'), key = $('lab-agent-key');
    var body = { provider: sel ? sel.value : cfg.provider, baseUrl: base ? base.value.trim() : cfg.baseUrl, model: model ? model.value.trim() : cfg.model };
    if (clearKey) body.clearKey = true;
    else { var kv = key ? key.value.trim() : ''; if (kv) body.apiKey = kv; }
    setAgentConfigMsg('儲存中…', false);
    postJson('/api/agent/config', body).then(function (res) {
      state.agent.config = res.config || res;
      state.agent.bannerExpanded = false;
      applyAgentConfigUI();
      setAgentConfigMsg(clearKey ? '已清除金鑰。' : (state.agent.config.hasKey ? ('已儲存設定（金鑰 ' + state.agent.config.keyMasked + '）。') : '已儲存設定。'), false);
      if (state.agent.settingsOpen) setAgentView(false);
    }).catch(function (e) { setAgentConfigMsg('儲存失敗：' + (e && e.message ? e.message : e), true); });
  }
  function buildAgentChips() {
    var host = $('lab-agent-chips'); if (!host || !window.LWLabAgent) return;
    host.textContent = '';
    (window.LWLabAgent.QUICK_QUESTIONS || []).forEach(function (item) {
      var b = document.createElement('button'); b.type = 'button'; b.className = 'lab-chip-btn'; b.textContent = item.label;
      b.addEventListener('click', function () { if (item.id === 'analyze') runQuickAnalysis(); else if (item.id === 'structure') runStructureAnalysis(); else sendAgentQuestion(item.question); });
      host.appendChild(b);
    });
  }
  function renderAgentMessages() {
    var box = $('lab-agent-messages'); if (!box) return;
    box.textContent = '';
    state.agent.messages.forEach(function (msg) {
      var row = document.createElement('div'); row.className = 'lab-msg-row ' + (msg.role === 'user' ? 'user' : 'agent');
      var bubble = document.createElement('div');
      bubble.className = 'lab-bubble ' + (msg.role === 'user' ? 'user' : msg.role === 'error' ? 'error' : msg.role === 'pending' ? 'pending' : 'agent');
      if (msg.report) renderReportInto(bubble, msg.report); else bubble.textContent = msg.text || '';
      row.appendChild(bubble); box.appendChild(row);
    });
    box.scrollTop = box.scrollHeight;
  }
  function renderReportInto(bubble, report) {
    function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
    bubble.appendChild(el('div', 'lab-report-title', report.title || '快速分析報告'));
    bubble.appendChild(el('div', 'lab-report-bias', report.biasLine || ''));
    if (report.summary) bubble.appendChild(el('div', 'lab-report-summary', report.summary));
    (report.sections || []).forEach(function (sec) {
      bubble.appendChild(el('div', 'lab-report-sec-title', sec.title));
      var ul = el('ul', 'lab-report-list');
      (sec.items || []).forEach(function (item) { ul.appendChild(el('li', '', item)); });
      bubble.appendChild(ul);
    });
    if (report.disclaimer) bubble.appendChild(el('div', 'lab-report-note', report.disclaimer));
  }
  var localSnapshotError = '';
  function localSnapshot() {
    localSnapshotError = '';
    if (!window.LWLabAgent) { localSnapshotError = '本機分析模組尚未載入，請重新整理頁面後再試。'; return null; }
    if (!state.candles.length || !state.indicators) return null;
    try { return window.LWLabAgent.buildSnapshot(state.candles, state.indicators, state.meta || {}, state.interval); } catch (e) { recordSeriesError('agent', e); localSnapshotError = '本機分析失敗：' + (e && e.message ? e.message : String(e)); return null; }
  }
  function localReportText(snapshot) {
    if (!snapshot) return '目前尚未載入可分析的 K 線資料。';
    var out = [snapshot.summary, ''];
    snapshot.sections.forEach(function (sec) { if (sec.title === '風險提醒') return; out.push('【' + sec.title + '】'); out.push(sec.items.join('\n')); });
    out.push(''); out.push(snapshot.disclaimer);
    return out.join('\n');
  }
  function appendAgent(role, text, report) {
    state.agent.messages.push({ role: role, text: text || '', report: report || null });
    renderAgentMessages();
  }
  function updateAgentBusy() {
    var btn = $('lab-agent-send'), input = $('lab-agent-input');
    if (btn) btn.disabled = !!state.agent.busy;
    if (input) input.disabled = !!state.agent.busy;
  }
  function welcomeAgent() {
    state.agent.messages = [{ role: 'assistant', text: AGENT_WELCOME, report: null, welcome: true }];
    renderAgentMessages();
  }
  function runQuickAnalysis() {
    if (state.agent.busy) return;
    var snap = localSnapshot();
    if (!snap) { appendAgent('error', localSnapshotError || '目前尚未載入 K 線資料，請先載入標的。'); return; }
    appendAgent('user', '快速分析');
    appendAgent('assistant', '', window.LWLabAgent.buildReport(snap));
  }
  function sendAgentQuestion(text) {
    var q = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 200);
    if (!q || state.agent.busy) return;
    var snap = localSnapshot();
    appendAgent('user', q);
    var input = $('lab-agent-input'); if (input) input.value = '';
    if (!snap) { appendAgent('error', localSnapshotError || '目前尚未載入 K 線資料，請先載入標的後再問我。'); return; }
    var cfg = state.agent.config;
    if (!(cfg && cfg.hasKey)) {
      if (state.agent.configError) appendAgent('error', '無法讀取 AI 設定：' + state.agent.configError + '；本次改用本機分析回覆。');
      appendAgent('assistant', window.LWLabAgent.answerQuestion(q, snap));
      return;
    }
    state.agent.busy = true; updateAgentBusy();
    appendAgent('pending', '智能體思考中…');
    var pendingMsg = state.agent.messages[state.agent.messages.length - 1];
    var history = state.agent.messages.slice(0, -1).filter(function (m) {
      return (m.role === 'user' || m.role === 'assistant') && m.text && !m.welcome;
    }).slice(-10).map(function (m) { return { role: m.role, content: m.text }; });
    var firstC = state.candles[0], lastC = state.candles[state.candles.length - 1];
    var context = {
      market: state.market, symbol: state.symbol, name: state.meta ? state.meta.name : '', interval: state.interval,
      bars: state.candles.length,
      rangeFrom: firstC ? new Date(firstC.time * 1000).toISOString() : '',
      rangeTo: lastC ? new Date(lastC.time * 1000).toISOString() : '',
      recentBars: window.LWLabAgent.recentBarsText ? window.LWLabAgent.recentBarsText(state.candles, 40) : '',
      summary: localReportText(snap)
    };
    var seq = ++state.agent.reqSeq;
    postJson('/api/agent/chat', { messages: history, context: context }, 60000).then(function (res) {
      if (seq !== state.agent.reqSeq) return;
      var reply = { role: 'assistant', text: String(res.reply || ''), report: null };
      var idx = state.agent.messages.indexOf(pendingMsg);
      if (idx >= 0) state.agent.messages[idx] = reply; else state.agent.messages.push(reply);
      state.agent.busy = false; updateAgentBusy(); renderAgentMessages();
    }).catch(function (e) {
      if (seq !== state.agent.reqSeq) return;
      var msg = e && e.message ? e.message : String(e);
      var errMsg = { role: 'error', text: 'AI 模型回覆失敗：' + msg, report: null };
      var idx = state.agent.messages.indexOf(pendingMsg);
      if (idx >= 0) state.agent.messages[idx] = errMsg; else state.agent.messages.push(errMsg);
      state.agent.busy = false; updateAgentBusy(); renderAgentMessages();
      appendAgent('assistant', '（改以本機分析回覆）\n' + window.LWLabAgent.answerQuestion(q, snap));
    });
  }
  // ---------- 智能體視窗：橫向拉伸與一鍵放大 ----------
  var LS_AGENT_PANEL = 'lw-lab:agent-panel';
  var agentPanelState = { width: 400, maximized: false };
  function clampAgentPanelWidth(w) {
    var maxW = Math.max(320, window.innerWidth - 28);
    return Math.max(320, Math.min(maxW, Math.round(w)));
  }
  function saveAgentPanelState() { try { localStorage.setItem(LS_AGENT_PANEL, JSON.stringify(agentPanelState)); } catch (e) {} }
  function readAgentPanelState() {
    try {
      var p = JSON.parse(localStorage.getItem(LS_AGENT_PANEL) || 'null');
      if (p && typeof p === 'object') {
        if (Number.isFinite(Number(p.width))) agentPanelState.width = clampAgentPanelWidth(Number(p.width));
        if (typeof p.maximized === 'boolean') agentPanelState.maximized = p.maximized;
      }
    } catch (e) {}
  }
  function applyAgentPanelWidth() {
    var panel = $('lab-agent-panel'); if (!panel) return;
    var maxW = Math.max(320, window.innerWidth - 28);
    var w = agentPanelState.maximized ? maxW : clampAgentPanelWidth(agentPanelState.width);
    if (!agentPanelState.maximized) agentPanelState.width = w;
    panel.style.width = w + 'px';
    panel.classList.toggle('maximized', agentPanelState.maximized);
    var btn = $('lab-agent-expand');
    if (btn) {
      btn.textContent = agentPanelState.maximized ? '還原' : '放大';
      btn.title = agentPanelState.maximized ? '還原視窗大小' : '一鍵放大視窗';
      btn.setAttribute('aria-pressed', agentPanelState.maximized ? 'true' : 'false');
    }
  }
  function toggleAgentMaximize() {
    agentPanelState.maximized = !agentPanelState.maximized;
    applyAgentPanelWidth();
    saveAgentPanelState();
  }
  function initAgentPanel() {
    readAgentPanelState();
    applyAgentPanelWidth();
    var panel = $('lab-agent-panel'), handle = $('lab-agent-resize'), btn = $('lab-agent-expand');
    if (btn) btn.addEventListener('click', function () { toggleAgentMaximize(); });
    if (!panel || !handle) return;
    var drag = null;
    function endDrag() {
      if (!drag) return;
      drag = null;
      panel.classList.remove('resizing');
      document.body.classList.remove('lab-drawer-resizing');
      handle.classList.remove('dragging');
      applyAgentPanelWidth();
      saveAgentPanelState();
    }
    handle.addEventListener('pointerdown', function (e) {
      if (e.button !== undefined && e.button !== 0) return;
      if (agentPanelState.maximized) return;
      e.preventDefault(); e.stopPropagation();
      drag = { startX: e.clientX, startW: panel.getBoundingClientRect().width };
      try { handle.setPointerCapture(e.pointerId); } catch (err) {}
      panel.classList.add('resizing');
      document.body.classList.add('lab-drawer-resizing');
      handle.classList.add('dragging');
    });
    handle.addEventListener('pointermove', function (e) {
      if (!drag) return;
      var w = clampAgentPanelWidth(drag.startW + (drag.startX - e.clientX));
      agentPanelState.width = w;
      panel.style.width = w + 'px';
    });
    handle.addEventListener('pointerup', endDrag);
    handle.addEventListener('pointercancel', endDrag);
    handle.addEventListener('lostpointercapture', endDrag);
    handle.addEventListener('dblclick', function () { toggleAgentMaximize(); });
  }

  function openAgent() {
    if (state.indPanelOpen) setIndicatorPanel(false);
    closeDrawers('agent');
    state.agent.open = true;
    var panel = $('lab-agent-panel'), btn = $('lab-agent-toggle');
    if (panel) panel.hidden = false;
    if (btn) btn.setAttribute('aria-expanded', 'true');
    syncDrawerGeometry(); updateAgentContext();
    updateAgentBanner();
    if (!state.agent.messages.length) welcomeAgent();
    if (!state.agent.configLoaded) loadAgentConfig();
    updateAgentBusy();
    setAgentView(false);
  }
  function closeAgent() {
    state.agent.open = false;
    var panel = $('lab-agent-panel'), btn = $('lab-agent-toggle');
    if (panel) panel.hidden = true;
    if (btn) btn.setAttribute('aria-expanded', 'false');
    setAgentView(false);
  }
  function newAgentChat() {
    state.agent.reqSeq++; state.agent.busy = false; updateAgentBusy(); setAgentConfigMsg('', false); setAgentView(false); welcomeAgent();
  }
  function bindAgentEvents() {
    var btn = $('lab-agent-toggle'); if (btn) btn.addEventListener('click', function () { if (state.agent.open) closeAgent(); else openAgent(); });
    var closeBtn = $('lab-agent-close'); if (closeBtn) closeBtn.addEventListener('click', closeAgent);
    var newBtn = $('lab-agent-new'); if (newBtn) newBtn.addEventListener('click', newAgentChat);
    var settingsBtn = $('lab-agent-settings-btn'); if (settingsBtn) settingsBtn.addEventListener('click', function () { setAgentView(!state.agent.settingsOpen); });
    var backBtn = $('lab-agent-settings-back'); if (backBtn) backBtn.addEventListener('click', function () { setAgentView(false); });
    var backBtn2 = $('lab-agent-settings-back2'); if (backBtn2) backBtn2.addEventListener('click', function () { setAgentView(false); });
    var form = $('lab-agent-form'); if (form) form.addEventListener('submit', function (e) {
      e.preventDefault(); var input = $('lab-agent-input'); if (input) sendAgentQuestion(input.value);
    });
    var sel = $('lab-agent-provider');
    if (sel) sel.addEventListener('change', function () {
      var cfg = state.agent.config; if (!cfg) { setAgentConfigMsg('尚未成功讀取 AI 設定，請返回聊天檢視按「重試讀取」後再試。', true); return; }
      var p = (cfg.providers || []).filter(function (x) { return x.id === sel.value; })[0]; if (!p) return;
      var base = $('lab-agent-base'), model = $('lab-agent-model');
      if (base) base.value = p.defaultBaseUrl || '';
      if (model) model.value = p.defaultModel || '';
      updateProviderHint();
      setAgentConfigMsg('', false);
    });
    var saveBtn = $('lab-agent-save'); if (saveBtn) saveBtn.addEventListener('click', function () { saveAgentConfig(false); });
    var clearBtn = $('lab-agent-clear-key');
    if (clearBtn) clearBtn.addEventListener('click', function () {
      if (clearBtn.getAttribute('data-armed') !== '1') {
        clearBtn.setAttribute('data-armed', '1'); clearBtn.textContent = '確認清除';
        setTimeout(function () { if (clearBtn) { clearBtn.removeAttribute('data-armed'); clearBtn.textContent = '清除金鑰'; } }, 3500);
        return;
      }
      clearBtn.removeAttribute('data-armed'); clearBtn.textContent = '清除金鑰';
      saveAgentConfig(true);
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
    // 以「市場＋標的＋週期＋筆數」標記載入意圖：同一意圖的重複請求不再互相丟棄，
    // 只有切換標的或週期才會讓先前的回應失效（避免慢速網路下重複載入互相覆蓋）。
    var intent = state.market + '|' + state.symbol + '|' + state.interval + '|' + state.limit;
    state.token++;
    state.loadIntent = intent;
    stopLive();
    state.loading = true;
    state.liveBusy = false;
    state.liveInfo = null;
    state.liveError = null;
    var btn = $('lab-load'); if (btn) btn.disabled = true;
    setMsg('載入中…', '');
    var q = '/api/candles?market=' + encodeURIComponent(state.market) + '&symbol=' + encodeURIComponent(state.symbol) + '&interval=' + encodeURIComponent(state.interval) + '&limit=' + state.limit;
    getJson(q).then(function (data) {
      if (state.loadIntent !== intent) return;
      state.loading = false;
      if (btn) btn.disabled = false;
      try { applyPayload(data); } catch (e) { onLoadError(e); return; }
      state.loadedIntent = intent;
      if (state.show.live && LIVE_MARKETS[state.market] && LIVE_INTERVALS[state.interval]) startLive();
    }).catch(function (e) {
      if (state.loadIntent !== intent) return;
      state.loading = false;
      if (btn) btn.disabled = false;
      // 同一意圖已有資料時保留舊資料，只是不再顯示錯誤訊息
      if (state.loadedIntent === intent) return;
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
    replayStopTimer();
    state.replay.active = false;
    state.replay.playing = false;
    state.replay.index = Math.max(0, list.length - 1);
    // 換標的／換週期後，舊的區間索引不再對應任何 K 線 → 一律清除，避免回放範圍錯位。
    state.replay.rangeOn = false;
    state.replay.rangeStart = 0;
    state.replay.rangeEnd = null;
    state.symbols[state.market] = state.symbol;
    savePrefs();
    syncUrl();
    var ms = $('lab-market'); if (ms) ms.value = state.market;
    var si = $('lab-symbol'); if (si && si.value.trim().toUpperCase() !== state.symbol) si.value = state.symbol;
    populateIntervals(state.availableIntervals, state.interval);
    renderAll();
    drawOnChartChange();
    renderMeta();
    updateNewsContext();
    updateAgentContext();
    if (state.news.open && !state.news.keyword) { state.news.items = []; loadNews(false); }
    if (state.warnings.length) setMsg(state.warnings.join('；'), '');
    else setMsg('已載入 ' + list.length + ' 根 K 線' + (data.history && data.history.status ? '（' + data.history.status + '）' : ''), 'ok');
    loadBtcDfv();
  }
  // ---------- BTC_DFV 動態底部估值（3.11.32）----------
  // 鏈上基本面（已實現市值／轉移價值）由伺服器 /api/btc-dfv 提供，
  // 只在加密貨幣的 BTC 標的上有意義；其他標的會直接提示不適用。
  function isBtcSymbol() { return state.market === 'crypto' && /^BTC/i.test(String(state.symbol || '')); }
  function refreshBtcDfvMessage() {
    if (!state.show.btc_dfv) return;
    if (!isBtcSymbol()) { setMsg('BTC_DFV 只適用於比特幣（BTC）標的，目前標的：' + (state.symbol || '—'), 'err'); return; }
    if (state.btcDfvError) { setMsg('BTC_DEV 資料取得失敗：' + state.btcDfvError, 'err'); return; }
    if (!state.btcDfv) return;
    var d = state.btcDfv;
    var parts = ['BTC_DFV：' + (d.status || '—')];
    var daily = Array.isArray(d.daily) ? d.daily : [];
    if (daily.length) {
      var last = daily[daily.length - 1];
      if (Number.isFinite(Number(last.floor)) && Number(last.floor) > 0) parts.push('底部估值 ' + fmtNumber(last.floor, 2) + ' USD');
      if (Number.isFinite(Number(last.transferVolumeLagDays)) && Number(last.transferVolumeLagDays) > 0) parts.push('轉移價值落後 ' + last.transferVolumeLagDays + ' 天');
    }
    if (d.floorModel) parts.push('目前顯示：' + d.floorModel + '估值');
    parts = parts.concat(Array.isArray(d.warnings) ? d.warnings : []);
    setMsg(parts.join('；'), d.status === '確認正常' ? '' : 'err');
  }
  function loadBtcDfv() {
    if (!state.show.btc_dfv) { state.btcDfv = null; state.btcDfvError = ''; return; }
    if (!isBtcSymbol()) { state.btcDfv = null; state.btcDfvError = ''; refreshBtcDfvMessage(); return; }
    var token = state.token;
    var from = state.candles.length ? Math.floor(state.candles[0].time) : 0;
    var p = normalizeDfvParams(state.btcDfvParams);
    state.btcDfvParams = p;
    var q = '/api/btc-dfv?mode=' + encodeURIComponent(p.mode) +
      '&sigma=' + encodeURIComponent(p.sigma) +
      '&maxDeduction=' + encodeURIComponent(p.maxDeduction) +
      '&transferPeriod=' + encodeURIComponent(p.transferPeriod) +
      '&smoothLength=' + encodeURIComponent(p.smoothLength) +
      '&zoneWidth=' + encodeURIComponent(p.zoneWidth) +
      '&from=' + from;
    getJson(q, 45000).then(function (data) {
      if (token !== state.token) return;
      state.btcDfv = data;
      state.btcDfvError = '';
      renderAll();
      refreshBtcDfvMessage();
    }).catch(function (e) {
      if (token !== state.token) return;
      state.btcDfv = null;
      state.btcDfvError = (e && e.message) ? e.message : String(e);
      renderAll();
      refreshBtcDfvMessage();
    });
  }

  // ---------- K 線回放（3.11.16）----------
  // 回放只裁切「顯示用視窗」：state.candles 保持完整，圖表、指標與畫線都改用 visibleCandles()。
  // 回放期間停止即時報價推進，回到最新一根時才恢復。
  var REPLAY_SPEEDS = [1, 2, 5, 10];
  var REPLAY_BASE_MS = 500;
  function replaySpeed() { var s = Number(state.replay.speed) || 1; return REPLAY_SPEEDS.indexOf(s) >= 0 ? s : 1; }
  // ---------- 回放區間（3.11.40：可選手動選區間）----------
  // 區間只限制「播放與游標的範圍」：起點之前的 K 線照常顯示（保留歷史背景），
  // 游標不會離開 [起點, 終點]。未開啟時行為與舊版完全相同（整段回放）。
  function replayClampIndex(i, fallback) {
    var n = state.candles.length;
    if (!n) return 0;
    var v = Math.round(Number(i));
    if (!isFinite(v)) v = fallback;
    return Math.max(0, Math.min(v, n - 1));
  }
  function replayBounds() {
    var n = state.candles.length;
    if (!n) return { start: 0, end: -1, on: false };
    if (!state.replay.rangeOn) return { start: 0, end: n - 1, on: false };
    var s = replayClampIndex(state.replay.rangeStart, 0);
    var e = state.replay.rangeEnd == null ? n - 1 : replayClampIndex(state.replay.rangeEnd, n - 1);
    if (e < s) e = s;
    return { start: s, end: e, on: true };
  }
  function replaySetRange(startIdx, endIdx) {
    if (!state.candles.length) { setMsg('請先載入 K 線資料再設定回放區間。', 'err'); return false; }
    var n = state.candles.length;
    var s = startIdx == null ? 0 : replayClampIndex(startIdx, 0);
    var e = endIdx == null ? n - 1 : replayClampIndex(endIdx, n - 1);
    if (e < s) e = s;
    state.replay.rangeOn = true;
    state.replay.rangeStart = s;
    state.replay.rangeEnd = e;
    if (state.replay.active) {
      state.replay.index = Math.max(s, Math.min(state.replay.index, e));
      replayRender();
    } else replayUpdateUI();
    return true;
  }
  function replayClearRange() {
    state.replay.rangeOn = false;
    state.replay.rangeStart = 0;
    state.replay.rangeEnd = null;
    if (state.replay.active) { state.replay.index = replayClampIndex(state.replay.index, 0); replayRender(); }
    else replayUpdateUI();
  }
  function visibleCandles() {
    if (!state.replay.active) return state.candles;
    var n = Math.max(0, Math.min(state.replay.index + 1, state.candles.length));
    return state.candles.slice(0, n);
  }
  function replayLimitTime() {
    if (!state.replay.active) return null;
    var bar = state.candles[state.replay.index];
    return bar ? Number(bar.time) : null;
  }
  function replayStopTimer() { if (state.replay.timer) { clearInterval(state.replay.timer); state.replay.timer = null; } }
  // 回放是定時器驅動的迴圈：任何一次例外都會讓整段回放停住（畫面不再更新，看起來像失效）。
  // 這裡逐段包住，確保單一指標出錯不會中斷回放。
  function replayRender() {
    try { renderAll(); } catch (errA) { recordSeriesError('replay-render', errA); }
    try { renderDrawings(); } catch (errB) { recordSeriesError('replay-drawings', errB); }
    try { drawUpdateUI(); } catch (errC) { recordSeriesError('replay-draw-ui', errC); }
    try { renderMeta(); } catch (errD) { recordSeriesError('replay-meta', errD); }
    replayUpdateUI();
  }
  function replaySetIndex(i) {
    if (!state.candles.length) { setMsg('請先載入 K 線資料再使用回放。', 'err'); return; }
    var b = replayBounds();
    var v = Math.round(Number(i));
    if (!isFinite(v)) v = b.start;
    state.replay.active = true;
    state.replay.index = Math.max(b.start, Math.min(v, b.end));
    replayRender();
  }
  function replayStep(delta) { replaySetIndex(state.replay.index + delta); }
  function replayPlay() {
    if (!state.candles.length) { setMsg('請先載入 K 線資料再使用回放。', 'err'); return; }
    if (state.replay.playing) return;
    // 還沒進入回放、或游標已停在區間終點 → 一律從區間起點開始播。
    // 停在尾端時定時器會立刻暫停，等於按了「播放」沒反應。
    var b = replayBounds();
    if (!state.replay.active || state.replay.index >= b.end) {
      state.replay.active = true;
      state.replay.index = b.start;
      // 立刻重繪，讓畫面直接回到回放起點，不要停在最後一根再跳動。
      replayRender();
    }
    state.replay.playing = true;
    replayStopTimer();
    state.replay.timer = setInterval(function () {
      var bb = replayBounds();
      if (!state.candles.length || state.replay.index >= bb.end) { replayPause(); return; }
      state.replay.index++;
      replayRender();
    }, Math.max(80, Math.round(REPLAY_BASE_MS / replaySpeed())));
    replayUpdateUI();
  }
  function replayPause() { replayStopTimer(); state.replay.playing = false; replayUpdateUI(); }
  // 進入回放＝回到第一根 K 線的起點，準備從頭播放。
  // 舊版停在最後一根，結果按「播放」時定時器第一個 tick 就發現已在尾端而立刻暫停，
  // 使用者按了完全沒反應，看起來就是整個回放失效。
  function replayToggle() { if (state.replay.active) { replayReset(); return; } replaySetIndex(replayBounds().start); }
  function replayReset() {
    replayStopTimer();
    state.replay.active = false;
    state.replay.playing = false;
    state.replay.index = Math.max(0, state.candles.length - 1);
    replayRender();
  }
  function replayUpdateUI() {
    // 回放工具列只在進入回放時顯示（入口是圖表右鍵選單的「K 線回放」）
    var bar = $('lab-replay-bar'); if (bar) bar.hidden = !state.replay.active;
    var toggle = $('lab-replay-toggle'), play = $('lab-replay-play'), prev = $('lab-replay-prev'), next = $('lab-replay-next'), back = $('lab-replay-latest'), speed = $('lab-replay-speed'), info = $('lab-replay-info');
    if (toggle) { toggle.textContent = state.replay.active ? '離開回放' : 'K 線回放'; toggle.setAttribute('aria-pressed', state.replay.active ? 'true' : 'false'); }
    if (play) { play.textContent = state.replay.playing ? '暫停' : '播放'; play.disabled = !state.candles.length; }
    var b = replayBounds();
    var n = state.candles.length;
    if (prev) prev.disabled = !n || state.replay.index <= b.start;
    if (next) next.disabled = !n || state.replay.index >= b.end;
    if (back) back.disabled = !state.replay.active;
    if (speed) speed.value = String(replaySpeed());
    if (info) {
      if (!n) info.textContent = '';
      else {
        var rangeTxt = b.on ? '（區間 ' + (b.start + 1) + '–' + (b.end + 1) + '）' : '';
        if (state.replay.active) info.textContent = '回放中：第 ' + (state.replay.index + 1) + ' / ' + n + ' 根' + rangeTxt + ' · ' + replaySpeed() + '×';
        else info.textContent = '共 ' + n + ' 根 K 線' + rangeTxt;
      }
    }
    var rOn = $('lab-replay-range-on'), rBox = $('lab-replay-range'), rS = $('lab-replay-range-start'), rE = $('lab-replay-range-end'), rClear = $('lab-replay-range-clear');
    if (rOn) rOn.checked = !!state.replay.rangeOn;
    if (rBox) rBox.hidden = !state.replay.rangeOn || !n;
    if (rS) { rS.max = String(Math.max(1, n)); if (document.activeElement !== rS) rS.value = n ? String(b.start + 1) : ''; }
    if (rE) { rE.max = String(Math.max(1, n)); if (document.activeElement !== rE) rE.value = n ? String(b.end + 1) : ''; }
    if (rClear) rClear.disabled = !state.replay.rangeOn;
    // 回放工具列的顯示與否會改變頁首高度，抽屜上緣要跟著重算
    syncDrawerGeometry();
  }
  function bindReplayEvents() {
    var toggle = $('lab-replay-toggle'), play = $('lab-replay-play'), prev = $('lab-replay-prev'), next = $('lab-replay-next'), back = $('lab-replay-latest'), speed = $('lab-replay-speed');
    if (toggle) toggle.addEventListener('click', function () { replayToggle(); });
    if (play) play.addEventListener('click', function () { if (state.replay.playing) replayPause(); else replayPlay(); });
    if (prev) prev.addEventListener('click', function () { replayPause(); replayStep(-1); });
    if (next) next.addEventListener('click', function () { replayPause(); replayStep(1); });
    if (back) back.addEventListener('click', function () { replayReset(); });
    if (speed) speed.addEventListener('change', function () {
      var v = Number(speed.value);
      if (REPLAY_SPEEDS.indexOf(v) >= 0) state.replay.speed = v;
      if (state.replay.playing) { replayPause(); replayPlay(); }
      replayUpdateUI();
    });
    // ---- 手動選區間（3.11.40）----
    var rOn = $('lab-replay-range-on'), rS = $('lab-replay-range-start'), rE = $('lab-replay-range-end'), setS = $('lab-replay-range-set-start'), setE = $('lab-replay-range-set-end'), rClear = $('lab-replay-range-clear');
    function applyRangeInputs() {
      if (!state.candles.length) return;
      var n = state.candles.length;
      var s = Math.round(Number(rS.value)) - 1;
      var e = Math.round(Number(rE.value)) - 1;
      if (!isFinite(s)) s = 0;
      if (!isFinite(e)) e = n - 1;
      replaySetRange(Math.max(0, Math.min(s, n - 1)), Math.max(0, Math.min(e, n - 1)));
    }
    function setRangeFromCursor(kind) {
      if (!state.candles.length) { setMsg('請先載入 K 線資料再設定回放區間。', 'err'); return; }
      if (!state.replay.active) { setMsg('請先按「K 線回放」進入回放，再把目前位置設為起點或終點。', 'err'); return; }
      var n = state.candles.length;
      var cur = state.replay.index;
      var s = kind === 'start' ? cur : (state.replay.rangeOn ? state.replay.rangeStart : 0);
      var e = kind === 'end' ? cur : (state.replay.rangeOn && state.replay.rangeEnd != null ? state.replay.rangeEnd : n - 1);
      if (e < s) { if (kind === 'start') e = s; else s = e; }
      replaySetRange(s, e);
    }
    if (rOn) rOn.addEventListener('change', function () {
      if (!state.candles.length) { rOn.checked = false; setMsg('請先載入 K 線資料再設定回放區間。', 'err'); return; }
      if (!rOn.checked) { replayClearRange(); return; }
      state.replay.rangeOn = true;
      if (state.replay.rangeEnd == null) state.replay.rangeEnd = state.candles.length - 1;
      replaySetRange(state.replay.rangeStart, state.replay.rangeEnd);
    });
    if (rS) rS.addEventListener('change', applyRangeInputs);
    if (rE) rE.addEventListener('change', applyRangeInputs);
    if (setS) setS.addEventListener('click', function () { setRangeFromCursor('start'); });
    if (setE) setE.addEventListener('click', function () { setRangeFromCursor('end'); });
    if (rClear) rClear.addEventListener('click', function () { replayClearRange(); });
    replayUpdateUI();
  }
  // ---------- 畫線轉價格警示（3.11.16；3.11.18 支援通道中線與游標判線）----------
  var ALERTABLE_TOOLS = { horizontal: 'horizontal', hray: 'horizontal', trend: 'trendline', ray: 'ray', extended: 'trendline', parallel: 'trendline', disjoint: 'trendline', flat: 'trendline', fib: 'horizontal', fibExt: 'horizontal' };
  var ALERT_TOOL_LABEL = { horizontal: '水平線', hray: '水平射線', trend: '趨勢線', ray: '射線', extended: '延長線', parallel: '平行通道中線', disjoint: '不相交通道中線', flat: '平頂平底中線', fib: '斐波回測', fibExt: '斐波擴展' };
  // 斐波回測／擴展的各比例價（與渲染同一組級距）：0% 在起點價、100% 在終點價，中間依比例內插。
  function fibLevelPrices(mark) {
    var s = mark && mark.start ? mark.start : null, e = mark && mark.end ? mark.end : null;
    if (!s || !e) return [];
    var p1 = Number(s.price), p2 = Number(e.price);
    if (!Number.isFinite(p1) || !Number.isFinite(p2)) return [];
    var lv = mark.tool === 'fibExt' ? FIB_EXT_LEVELS : FIB_LEVELS;
    var tx = mark.tool === 'fibExt' ? FIB_EXT_LEVEL_TEXT : FIB_LEVEL_TEXT;
    var rows = [];
    for (var i = 0; i < lv.length; i++) rows.push({ price: p1 + (p2 - p1) * lv[i], levelText: tx[i] });
    return rows;
  }
  // 通道類工具（平行通道／不相交通道／平頂平底）以「中心線」當參考：
  // 兩條邊界線中間那條。第二條邊界是「通過第三點、與基底線平行」的那條線；
  // 平頂平底的第二條邊界則是第三點價格的水平線。
  function alertGeometryOf(mark, kind) {
    // 斐波的每一條比例線都是水平線：以游標壓到的那一條的價格當參考價（只選取整組不算，避免猜錯比例）。
    if (mark && (mark.tool === 'fib' || mark.tool === 'fibExt')) {
      var fseg = draw.alertSeg && draw.alertSeg.markId === mark.id ? draw.alertSeg : null;
      if (!fseg || !(Number(fseg.price) > 0)) return null;
      var ft = Number(mark.start && mark.start.time);
      if (!Number.isFinite(ft) || !(ft > 0)) return null;
      return { p1: Number(fseg.price), t1: ft, p2: null, t2: null };
    }
    var s = mark && mark.start ? mark.start : null; if (!s) return null;
    var p1 = Number(s.price), t1 = Number(s.time);
    // 參考價必須大於 0（與伺服器端 cleanDrawingGeometry 的驗證一致），
    // 否則零價的線會被選單列出卻建立不了警示。
    if (!Number.isFinite(p1) || !(p1 > 0) || !Number.isFinite(t1) || !(t1 > 0)) return null;
    if (kind === 'horizontal') return { p1: p1, t1: t1, p2: null, t2: null };
    var e = mark.end ? mark.end : null; if (!e) return null;
    var p2 = Number(e.price), t2 = Number(e.time);
    if (!Number.isFinite(p2) || !(p2 > 0) || !Number.isFinite(t2) || !(t2 > t1)) return null;
    var tool = String(mark.tool || '');
    if (tool === 'parallel' || tool === 'disjoint') {
      var c = mark.third ? mark.third : null; if (!c) return null;
      var pc = Number(c.price), tc = Number(c.time);
      if (!Number.isFinite(pc) || !Number.isFinite(tc)) return null;
      var sl = (p2 - p1) / (t2 - t1);
      var m1 = (p1 + pc + sl * (t1 - tc)) / 2;
      var m2 = (p2 + pc + sl * (t2 - tc)) / 2;
      if (!(m1 > 0) || !(m2 > 0)) return null;
      return { p1: m1, t1: t1, p2: m2, t2: t2 };
    }
    if (tool === 'flat') {
      var cf = mark.third ? mark.third : null; if (!cf) return null;
      var pf = Number(cf.price);
      if (!Number.isFinite(pf)) return null;
      var f1 = (p1 + pf) / 2, f2 = (p2 + pf) / 2;
      if (!(f1 > 0) || !(f2 > 0)) return null;
      return { p1: f1, t1: t1, p2: f2, t2: t2 };
    }
    return { p1: p1, t1: t1, p2: p2, t2: t2 };
  }
  function alertPriceText(v) {
    var n = Number(v); if (!Number.isFinite(n)) return '—';
    return Math.abs(n) >= 1000 ? n.toLocaleString('en-US', { maximumFractionDigits: 2 }) : String(Number(n.toPrecision(7)));
  }
  function alertMarkLabel(mark, kind) {
    var tool = String((mark && mark.tool) || '');
    var name = ALERT_TOOL_LABEL[tool] || (kind === 'horizontal' ? '水平線' : kind === 'trendline' ? '趨勢線' : '射線');
    var g = alertGeometryOf(mark, kind);
    if (!g) return name;
    if (tool === 'fib' || tool === 'fibExt') {
      var lseg = draw.alertSeg && draw.alertSeg.markId === mark.id ? draw.alertSeg : null;
      return name + (lseg && lseg.levelText ? ' ' + lseg.levelText : '') + ' ' + alertPriceText(g.p1);
    }
    if (kind === 'horizontal') return name + ' ' + alertPriceText(g.p1);
    return name + ' ' + alertPriceText(g.p1) + ' → ' + alertPriceText(g.p2);
  }
  // 畫線層是自繪的 SVG（pointer-events:none），事件抓不到線本身，
  // 因此把每條線算成圖表座標的線段，再用游標與線段的距離判斷選中（6px 內）。
  function markSegmentsPx(mark) {
    var segs = [], m = drawMetrics();
    if (!m) return segs;
    var a = drawPointPx(mark.start), b = drawPointPx(mark.end), c = mark.third ? drawPointPx(mark.third) : null;
    if (!a) return segs;
    var tool = String(mark.tool || '');
    if (tool === 'horizontal' || tool === 'cross') segs.push({ x1: 0, y1: a.y, x2: m.w, y2: a.y });
    else if (tool === 'hray') segs.push({ x1: Math.max(0, Math.min(m.w, a.x)), y1: a.y, x2: m.w, y2: a.y });
    else if (tool === 'trend' || tool === 'extended' || tool === 'info' || tool === 'trendAngle') { if (b) segs.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y }); }
    else if (tool === 'ray') { if (b) { var r = clipLine(a, b, m.w, m.h, 0, 1e9); if (r) segs.push({ x1: r.x1, y1: r.y1, x2: r.x2, y2: r.y2 }); } }
    else if (tool === 'parallel' || tool === 'disjoint') {
      if (b) segs.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y });
      if (c && b) segs.push({ x1: c.x, y1: c.y, x2: c.x + (b.x - a.x), y2: c.y + (b.y - a.y) });
    } else if (tool === 'flat') {
      if (b) { segs.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y }); if (c) segs.push({ x1: a.x, y1: c.y, x2: b.x, y2: c.y }); }
    } else if (tool === 'fib' || tool === 'fibExt') {
      if (b) {
        var fx1 = Math.min(a.x, b.x), fx2 = Math.max(a.x, b.x);
        fibLevelPrices(mark).forEach(function (lv) {
          var fy = S.main.priceToCoordinate(lv.price);
          if (fy == null || !Number.isFinite(fy)) return;
          segs.push({ x1: fx1, y1: fy, x2: fx2, y2: fy, price: lv.price, levelText: lv.levelText });
        });
      }
    }
    return segs;
  }
  function alertPointSegDist(px, py, x1, y1, x2, y2) {
    var dx = x2 - x1, dy = y2 - y1, len2 = dx * dx + dy * dy;
    var t = len2 > 0 ? ((px - x1) * dx + (py - y1) * dy) / len2 : 0;
    if (t < 0) t = 0; else if (t > 1) t = 1;
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }
  // 游標下的線（優先於選取中的線）
  function markUnderCursor() {
    var pt = draw.ctxPoint; if (!pt) return null;
    var m = drawMetrics(); if (!m) return null;
    var cx = pt.x - m.rect.left, cy = pt.y - m.rect.top;
    var best = null, bestD = 6, bestSeg = null;
    draw.marks.forEach(function (mark) {
      if (!mark || !ALERTABLE_TOOLS[mark.tool] || drawIsHidden(mark.id)) return;
      markSegmentsPx(mark).forEach(function (s) {
        var d = alertPointSegDist(cx, cy, s.x1, s.y1, s.x2, s.y2);
        if (d < bestD) { bestD = d; best = mark; bestSeg = s; }
      });
    });
    // 斐波要靠游標判斷壓在哪一條比例線上；每次重算都覆蓋，沒有命中就清掉避免殘留。
    draw.alertSeg = best && bestSeg && bestSeg.price != null ? { markId: best.id, price: bestSeg.price, levelText: bestSeg.levelText || '' } : null;
    return best;
  }
  function alertableMark() {
    if (draw.alertTarget) {
      var tg = draw.alertTarget;
      // 斐波只認游標壓到的那一條比例線；沒有有效參考價就不列出選單。
      if ((tg.tool === 'fib' || tg.tool === 'fibExt') && !alertGeometryOf(tg, ALERTABLE_TOOLS[tg.tool])) return null;
      return tg;
    }
    if (!draw.selectedId) return null;
    var mark = drawMarkBy(draw.selectedId);
    if (!mark || !ALERTABLE_TOOLS[mark.tool]) return null;
    if (ALERTABLE_TOOLS[mark.tool] !== 'horizontal' && !mark.end) return null;
    if (!alertGeometryOf(mark, ALERTABLE_TOOLS[mark.tool])) return null;
    return mark;
  }
  function alertableDrawing() { return !!alertableMark(); }
  function postJson(path, body) {
    return fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) {
          if (!res.ok) throw new Error((data && data.error) || ('HTTP ' + res.status));
          return data;
        });
      });
  }
  function createDrawingAlert(op) {
    var mark = alertableMark();
    if (!mark) { setMsg('請先選取一條水平線／趨勢線／射線，或把游標壓在斐波比例線上，再設定警示。', 'err'); return; }
    var kind = ALERTABLE_TOOLS[mark.tool];
    var geometry = alertGeometryOf(mark, kind);
    if (!geometry) { setMsg('這條線無法轉成警示（參考價必須大於 0，且終點時間要晚於起點）。', 'err'); return; }
    var body = { market: state.market, symbol: state.symbol, interval: state.interval, kind: kind, op: op, geometry: geometry };
    postJson('/api/alerts', body).then(function (res) {
      var a = res && res.alert;
      setMsg('已建立畫線警示：' + (a ? a.name : '（未命名）') + '（可在主介面的「警示」面板管理或停用）', 'ok');
    }).catch(function (e) { setMsg('建立畫線警示失敗：' + (e && e.message ? e.message : String(e)), 'err'); });
  }
  function renderAll() {
    var list = visibleCandles();
    // 沒有 K 線時直接清空畫面：指標計算需要至少 1 根 K 線，
    // 少了這個保護會在「載入完成前按了回到最新」時讓 fibArrays 取到 undefined 而中斷整頁。
    if (!list.length) {
      state.indicators = null;
      state.futureTimes = [];
      try { S.main.setData([]); } catch (errE) { recordSeriesError('main', errE); }
      if (S.future) { try { S.future.setData([]); } catch (errF) { recordSeriesError('future', errF); } }
      replayUpdateUI();
      return;
    }
    var ind = IND.computeIndicators(list, { intraday: !!INTRADAY[state.interval], btcDfv: state.btcDfv });
    state.indicators = ind;
    var p = palette();
    S.main.applyOptions({ upColor: p.up, downColor: p.down, wickUpColor: p.up, wickDownColor: p.down });
    state.futureTimes = state.replay.active ? [] : buildFutureTimes(list[list.length - 1].time, state.interval);
    S.main.setData(list.map(function (c) { return { time: c.time, open: c.open, high: c.high, low: c.low, close: c.close }; }));
    if (S.future) { try { S.future.setData(state.replay.active ? [] : futureSeriesData(list)); } catch (errF) { recordSeriesError('future', errF); } }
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
    try { renderDrawings(); } catch (errEl) { recordSeriesError('elliott', errEl); }
    chart.applyOptions({ timeScale: { timeVisible: !!INTRADAY[state.interval], secondsVisible: false } });
    var n = list.length, total = n + state.futureTimes.length;
    rangeBusy = true;
    try { chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - 120), to: total + 1 }); } catch (e) {}
    rangeBusy = false;
    if (state.show.range_extremes) updateRangeExtremes();
    replayUpdateUI();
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
  // 週K／月K：伺服器刻意不提供即時 bar（避免月線套用未核驗的月首 OHLC），
  // 改以最後一根「當期」K 線合成，只帶入即時價格與高低點，成交量維持歷史值。
  function synthPeriodBar(quote) {
    var iv = state.interval;
    if (iv !== '1w' && iv !== '1M') return null;
    var list = state.candles;
    if (!list || !list.length) return null;
    var px = Number(quote && quote.price);
    if (!Number.isFinite(px) || px <= 0) return null;
    var last = list[list.length - 1];
    var now = Math.floor(Date.now() / 1000);
    if (!Number.isFinite(last.time) || now < last.time) return null;
    var tz = MARKET_TZ[state.market] || 'Asia/Taipei';
    var ps = currentPeriodStart(iv, tz, now);
    if (ps == null || last.time !== ps) {
      // 伺服器的期間對齊不是「週一 00:00／每月 1 號 00:00」（例如期貨週別可能從週日起算）時，
      // 退回以最後一根為基準的保守判斷：最後一根必須仍落在「當前期間」內才允許合成。
      var lp = tzParts(last.time, tz), np = tzParts(now, tz);
      if (!lp || !np) return null;
      if (iv === '1M') { if (lp.year !== np.year || lp.month !== np.month) return null; }
      else if (now - last.time >= 7 * 86400) return null;
    }
    var o = Number(last.open), h = Number(last.high), l = Number(last.low);
    return {
      start: last.time,
      open: Number.isFinite(o) ? o : px,
      high: Math.max(Number.isFinite(h) ? h : px, px),
      low: Math.min(Number.isFinite(l) ? l : px, px),
      close: px,
      volume: last.volume,
      volumeIsStale: true
    };
  }
  // 市場時區（用於日曆推算「當期」起點）
  var MARKET_TZ = { tw: 'Asia/Taipei', hk: 'Asia/Hong_Kong', cn: 'Asia/Shanghai', us: 'America/New_York', cnf: 'America/New_York', usf: 'America/New_York', commodity: 'America/New_York', crypto: 'UTC' };
  function tzParts(epochSec, tz) {
    var p = { year: 1970, month: 1, day: 1, hour: 0, minute: 0, second: 0 };
    try {
      var fmt = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
      fmt.formatToParts(new Date(epochSec * 1000)).forEach(function (x) {
        if (x.type === 'year') p.year = +x.value;
        else if (x.type === 'month') p.month = +x.value;
        else if (x.type === 'day') p.day = +x.value;
        else if (x.type === 'hour') p.hour = +(x.value === '24' ? '00' : x.value);
        else if (x.type === 'minute') p.minute = +x.value;
        else if (x.type === 'second') p.second = +x.value;
      });
    } catch (e) { return null; }
    return p;
  }
  function tzOffsetSec(epochSec, tz) {
    var p = tzParts(epochSec, tz);
    if (!p) return 0;
    return Math.round((Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - epochSec * 1000) / 1000);
  }
  function tzEpoch(year, month, day, hour, minute, second, tz) {
    var wall = Date.UTC(year, month - 1, day, hour, minute, second);
    var off = tzOffsetSec(wall / 1000, tz);
    var guess = Math.round((wall - off * 1000) / 1000);
    off = tzOffsetSec(guess, tz);
    return Math.round((wall - off * 1000) / 1000);
  }
  // 當期起點：週 = 市場當地時間的週一 00:00；月 = 當月 1 號 00:00
  function currentPeriodStart(iv, tz, nowSec) {
    var p = tzParts(nowSec, tz);
    if (!p) return null;
    if (iv === '1M') return tzEpoch(p.year, p.month, 1, 0, 0, 0, tz);
    var dow = new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay();
    var delta = (dow + 6) % 7;
    return tzEpoch(p.year, p.month, p.day - delta, 0, 0, 0, tz);
  }
  function applyLiveBar(bar, quote, barLabel) {
    if (!bar || !state.candles.length) return false;
    var t = Number(bar.start), o = Number(bar.open), h = Number(bar.high), l = Number(bar.low), c = Number(bar.close), v = Number(bar.volume);
    if (![t, o, h, l, c].every(Number.isFinite) || t <= 0) return false;
    h = Math.max(h, o, c); l = Math.min(l, o, c);
    var list = state.candles, last = list[list.length - 1];
    if (t < last.time) return false;
    var barObj = { time: t, open: o, high: h, low: l, close: c, volume: Number.isFinite(v) ? v : (last.volume == null ? 0 : last.volume) };
    if (t === last.time) list[list.length - 1] = barObj; else list.push(barObj);
    try { S.main.update({ time: t, open: o, high: h, low: l, close: c }); } catch (err) { recordSeriesError('main', err); }
    if (t !== last.time && S.future) {
      state.futureTimes = buildFutureTimes(t, state.interval);
      var keepRange = null;
      try { keepRange = chart.timeScale().getVisibleLogicalRange(); } catch (e1) {}
      try { S.future.setData(futureSeriesData(list)); } catch (errF) { recordSeriesError('future', errF); }
      if (keepRange) { try { chart.timeScale().setVisibleLogicalRange(keepRange); } catch (e2) {} }
    }
    var ind = IND.computeIndicators(list, { intraday: !!INTRADAY[state.interval], btcDfv: state.btcDfv });
    state.indicators = ind;
    updateAllSeriesForLive(t, ind, list);
    if (state.show.range_extremes) updateRangeExtremes();
    applyMarkers();
    renderDrawings();
    state.liveInfo = { status: 'quote', price: c, barTime: t, quoteTime: (quote && quote.time) || Math.floor(Date.now() / 1000), barLabel: barLabel || '', volumeStale: !!bar.volumeIsStale };
    renderMeta();
    return true;
  }
  function pollLive() {
    if (!liveAllowed() || state.liveBusy || state.replay.active) return;
    var token = state.token;
    state.liveBusy = true;
    var q = '/api/live-quote?market=' + encodeURIComponent(state.market) + '&symbol=' + encodeURIComponent(state.symbol) + '&interval=' + encodeURIComponent(state.interval);
    getJson(q).then(function (data) {
      if (token !== state.token) return;
      state.liveError = null;
      if (data && data.status === 'quote' && data.quote) {
        var bar = data.quote.bar || null;
        var barLabel = '';
        if (!bar) {
          bar = synthPeriodBar(data.quote);
          if (bar) barLabel = PERIOD_LABEL[state.interval] || '';
        }
        var applied = bar ? applyLiveBar(bar, data.quote, barLabel) : false;
        if (!applied) {
          // 合成失敗（伺服器尚未給出當期週／月 K 線）時不可沿用綠色「即時報價」：
          // 畫面看起來是即時的，圖上 K 線其實停在上一個已收盤期間 → 改用使用者看得見的警告狀態。
          var lastBar = state.candles[state.candles.length - 1] || null;
          state.liveInfo = { status: 'quote-no-bar', price: data.quote.price, quoteTime: data.quote.time, barTime: lastBar ? lastBar.time : 0 };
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
    }).finally(function () { state.liveBusy = false; });
  }

  // ---------- 市場清單（datalist）：熱門清單 ＋ 交易所完整清單 ＋ 輸入即搜尋 ----------
  var DATALIST_MAX = 20000, DATALIST_SEARCH_MAX = 400;
  function mergeRows(a, b) {
    var seen = {}, out = [];
    (a || []).concat(b || []).forEach(function (r) {
      if (!r || !r.symbol) return;
      var key = String(r.symbol).toUpperCase();
      if (seen[key]) return;
      seen[key] = 1; out.push(r);
    });
    return out;
  }
  function fillDatalist(results) {
    var dl = $('lab-symbols'); if (!dl) return 0;
    dl.textContent = '';
    var frag = document.createDocumentFragment();
    (results || []).slice(0, DATALIST_MAX).forEach(function (r) {
      if (!r || !r.symbol) return;
      var o = document.createElement('option');
      o.value = r.symbol;
      if (r.name) o.label = r.name;
      frag.appendChild(o);
    });
    dl.appendChild(frag);
    return dl.options.length;
  }
  function loadPopular(market) {
    return getJson('/api/search?market=' + encodeURIComponent(market) + '&q=').then(function (data) {
      // 切換市場後不套用舊市場的回應，否則舊清單會覆蓋新選擇
      if (state.market !== market) return [];
      var results = Array.isArray(data.results) ? data.results : [];
      state.symbolPopular = results;
      // 熱門清單與完整清單是並行載入的：若熱門回應較晚，會把已載好的完整清單
      // 覆蓋回 12／60 筆，結果下拉清單只剩少數幾檔、其餘標的全部看不到。
      // 因此完整清單已就緒時，只補進缺少的熱門項目，不覆寫。
      if (state.symbolDirectory.length) {
        var merged = mergeRows(state.symbolDirectory, results);
        if (merged.length !== state.symbolDirectory.length) {
          state.symbolDirectory = merged;
          fillDatalist(state.symbolDirectory);
        }
      } else {
        fillDatalist(results);
      }
      return results;
    }).catch(function () {
      // 切換市場後不動新市場的清單狀態
      if (state.market !== market) return [];
      // 搜尋失敗時保留既有清單，避免整份標的清單被清空而無法選取
      state.symbolPopular = [];
      var dl = $('lab-symbols');
      if (!dl || !dl.options.length) fillDatalist([]);
      return [];
    });
  }
  // 完整清單：台股（上市＋上櫃）、美股、加密貨幣，來源為交易所公開資料
  function loadFullList(market) {
    if (['tw', 'us', 'crypto'].indexOf(market) < 0) return Promise.resolve([]);
    var url = '/api/symbols?market=' + encodeURIComponent(market);
    return getJson(url, 50000).catch(function () { return getJson(url, 50000); }).then(function (data) {
      // 切換市場後不套用舊市場的回應，否則舊清單會覆蓋新選擇
      if (state.market !== market) return [];
      var rows = Array.isArray(data && data.symbols) ? data.symbols : [];
      if (!rows.length) return [];
      state.symbolDirectory = mergeRows(rows, state.symbolPopular);
      state.datalistNarrowed = false;
      state.browse.remote = false; state.browse.remoteRows = null;
      var count = fillDatalist(state.symbolDirectory);
      var label = (data && data.label) || '';
      var hint = $('lab-symbol-count');
      if (hint) hint.textContent = count ? ('已載入 ' + count.toLocaleString('en-US') + ' 檔' + label + '標的（' + ((data && data.source) || '交易所公開資料') + '）') : '';
      if (count) setMsg('已載入完整標的清單，可直接輸入代碼或名稱搜尋，或按「瀏覽清單」查看全部。', '');
      if (state.browse.open) renderBrowse(false);
      return state.symbolDirectory;
    }).catch(function () {
      // 完整清單載入失敗（逾時或來源異常）：保留熱門清單並明確提示可重試，
      // 避免使用者只看到 12／60 檔卻以為完整清單只有那些。
      var failHint = $('lab-symbol-count');
      if (failHint && !state.symbolDirectory.length) failHint.textContent = '完整清單尚未載入，可按「瀏覽清單 → 重新載入」重試。';
      if (state.browse.open) renderBrowse(false);
      return [];
    });
  }
  function loadMarketList(market, delayMs) {
    // 完整清單較慢，切換市場時先讓 K 線請求取得連線，
    // 避免同源連線池被同時塞滿而排隊逾時（跨國網路尤甚）。
    var wait = delayMs ? new Promise(function (resolve) { setTimeout(resolve, delayMs); }) : Promise.resolve();
    return wait.then(function () {
      return Promise.all([loadPopular(market), loadFullList(market)]);
    }).then(function (both) {
      return both[1] && both[1].length ? both[1] : both[0];
    });
  }
  // 輸入時以完整清單過濾：代碼開頭優先，其後為代碼／名稱關鍵字
  function filterDirectory(query) {
    var q = String(query || '').trim().toUpperCase();
    var rows = state.symbolDirectory.length ? state.symbolDirectory : state.symbolPopular;
    if (!q) return rows;
    var codeHit = [], other = [];
    for (var i = 0; i < rows.length && codeHit.length + other.length < DATALIST_SEARCH_MAX; i++) {
      var sym = String(rows[i].symbol).toUpperCase(), name = String(rows[i].name || '').toUpperCase();
      if (sym.indexOf(q) === 0) codeHit.push(rows[i]);
      else if (sym.indexOf(q) >= 0 || (name && name.indexOf(q) >= 0)) other.push(rows[i]);
    }
    return codeHit.concat(other).slice(0, DATALIST_SEARCH_MAX);
  }

  // ---------- 完整標的清單瀏覽面板（3.11.21） ----------
  // 原生 datalist 只能顯示「相符項」，輸入框一旦有值就永遠看不到其他標的；
  // 此面板直接以完整清單為資料來源，可過濾、可捲動、能完整載入所有類別的所有標的。
  var BROWSE_CHUNK = 300;
  // 伺服器的完整清單端點目前只支援台股／美股／加密貨幣；其餘市場（港股、期貨、外匯…）
  // 沒有完整清單來源，改用 /api/search 逐筆搜尋，一樣找得到標的。
  var FULL_LIST_MARKETS = ['tw', 'us', 'crypto'];
  function marketHasFullList(market) { return FULL_LIST_MARKETS.indexOf(market) >= 0; }
  function browseSource() {
    if (state.browse.remote && state.browse.remoteRows) return state.browse.remoteRows;
    return state.symbolDirectory.length ? state.symbolDirectory : (state.symbolPopular || []);
  }
  function browseMatch(query) {
    var q = String(query || '').trim().toUpperCase();
    var rows = browseSource();
    if (!q) return rows;
    var codeHit = [], other = [];
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i]; if (!r || !r.symbol) continue;
      var sym = String(r.symbol).toUpperCase(), name = String(r.name || '').toUpperCase();
      if (sym.indexOf(q) === 0) codeHit.push(r);
      else if (sym.indexOf(q) >= 0 || (name && name.indexOf(q) >= 0)) other.push(r);
    }
    return codeHit.concat(other);
  }
  function renderBrowse(append) {
    var list = $('lab-symbol-list'); if (!list) return 0;
    var rows = browseMatch(state.browse.query);
    state.browse.rows = rows;
    if (!append) { list.textContent = ''; state.browse.shown = 0; }
    var end = Math.min(rows.length, state.browse.shown + BROWSE_CHUNK);
    var frag = document.createDocumentFragment();
    var cur = String(state.symbol || '').toUpperCase();
    for (var i = state.browse.shown; i < end; i++) {
      var r = rows[i];
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'lab-symbol-row' + (String(r.symbol).toUpperCase() === cur ? ' sel' : '');
      b.setAttribute('role', 'option');
      b.setAttribute('data-symbol', r.symbol);
      var code = document.createElement('span'); code.className = 'lab-symbol-code'; code.textContent = r.symbol;
      var nm = document.createElement('span'); nm.className = 'lab-symbol-name'; nm.textContent = r.name || '';
      b.appendChild(code); b.appendChild(nm);
      frag.appendChild(b);
    }
    state.browse.shown = end;
    list.appendChild(frag);
    updateBrowseMeta(rows.length);
    return end;
  }
  function updateBrowseMeta(total) {
    var cnt = $('lab-symbol-panel-count'), more = $('lab-symbol-more');
    if (more) more.hidden = state.browse.shown >= total;
    if (!cnt) return;
    var dir = state.symbolDirectory.length;
    var txt;
    if (state.browse.remote) txt = '搜尋結果 ' + total.toLocaleString('en-US') + ' 檔（' + (state.browse.query || '') + '）';
    else if (!dir && !marketHasFullList(state.market)) txt = '本市場沒有完整清單來源，請在上方輸入關鍵字搜尋（目前 ' + total.toLocaleString('en-US') + ' 筆熱門）';
    else if (!dir) txt = '完整清單尚未載入（僅 ' + total.toLocaleString('en-US') + ' 筆熱門），請按「重新載入」';
    else if (state.browse.query) txt = '符合 ' + total.toLocaleString('en-US') + ' 檔（清單共 ' + dir.toLocaleString('en-US') + ' 檔）';
    else txt = '清單共 ' + dir.toLocaleString('en-US') + ' 檔標的';
    if (state.browse.shown < total) txt += '，已顯示 ' + state.browse.shown.toLocaleString('en-US') + ' 檔';
    cnt.textContent = txt;
  }
  function openBrowse() {
    var panel = $('lab-symbol-panel'); if (!panel) return;
    state.browse.open = true;
    panel.hidden = false;
    var btn = $('lab-symbol-browse'); if (btn) btn.setAttribute('aria-expanded', 'true');
    // 開啟面板時還原完整 datalist，避免原生下拉仍停在被縮窄的結果
    if (state.symbolDirectory.length) { fillDatalist(state.symbolDirectory); state.datalistNarrowed = false; }
    var f = $('lab-symbol-filter');
    state.browse.query = f ? (f.value || '') : '';
    // 完整清單已就緒時回到本地清單模式；否則保留伺服器搜尋結果
    if (state.symbolDirectory.length) { state.browse.remote = false; state.browse.remoteRows = null; }
    var reload = $('lab-symbol-reload');
    if (reload) reload.hidden = !marketHasFullList(state.market);
    if (f) f.placeholder = marketHasFullList(state.market) ? '過濾：代碼或名稱' : '搜尋：代碼或名稱';
    renderBrowse(false);
    if (f) { try { f.focus(); } catch (e) {} }
  }
  function closeBrowse() {
    var panel = $('lab-symbol-panel'); if (!panel) return;
    state.browse.open = false;
    panel.hidden = true;
    var btn = $('lab-symbol-browse'); if (btn) btn.setAttribute('aria-expanded', 'false');
  }
  function toggleBrowse() { if (state.browse.open) closeBrowse(); else openBrowse(); }
  function selectBrowseSymbol(sym) {
    var si = $('lab-symbol'); if (!si) return;
    var v = String(sym || '').trim().toUpperCase();
    if (!v) return;
    si.value = v;
    closeBrowse();
    si.dispatchEvent(new Event('change', { bubbles: true }));
  }
  // 沒有完整清單來源的市場，改向伺服器要搜尋結果（debounce 250ms，避免每敲一字就打一次）
  var browseSearchTimer = null, browseSearchSeq = 0;
  function scheduleBrowseSearch() {
    if (browseSearchTimer) clearTimeout(browseSearchTimer);
    var q = String(state.browse.query || '').trim();
    if (!q) {
      state.browse.remote = false; state.browse.remoteRows = null;
      renderBrowse(false);
      return;
    }
    browseSearchTimer = setTimeout(function () {
      var market = state.market, seq = ++browseSearchSeq;
      getJson('/api/search?market=' + encodeURIComponent(market) + '&q=' + encodeURIComponent(q), 20000).then(function (data) {
        // 切換市場或又打了新的關鍵字就捨棄這次回應
        if (seq !== browseSearchSeq || state.market !== market || !state.browse.open) return;
        state.browse.remoteRows = Array.isArray(data.results) ? data.results : [];
        state.browse.remote = true;
        renderBrowse(false);
      }).catch(function () {
        if (seq !== browseSearchSeq || state.market !== market) return;
        state.browse.remoteRows = [];
        state.browse.remote = true;
        renderBrowse(false);
      });
    }, 250);
  }
  function bindBrowseEvents() {
    var btn = $('lab-symbol-browse');
    if (btn) btn.addEventListener('click', function () { toggleBrowse(); });
    var closeBtn = $('lab-symbol-panel-close');
    if (closeBtn) closeBtn.addEventListener('click', function () { closeBrowse(); });
    var filter = $('lab-symbol-filter');
    if (filter) filter.addEventListener('input', function () {
      state.browse.query = filter.value || '';
      if (state.symbolDirectory.length) {
        state.browse.remote = false; state.browse.remoteRows = null;
        renderBrowse(false);
      } else {
        renderBrowse(false);
        scheduleBrowseSearch();
      }
    });
    var more = $('lab-symbol-more');
    if (more) more.addEventListener('click', function () { renderBrowse(true); });
    var list = $('lab-symbol-list');
    if (list) list.addEventListener('click', function (e) {
      var t = e.target;
      var row = t && typeof t.closest === 'function' ? t.closest('.lab-symbol-row') : null;
      if (!row) return;
      selectBrowseSymbol(row.getAttribute('data-symbol'));
    });
    var reload = $('lab-symbol-reload');
    if (reload) reload.addEventListener('click', function () {
      setMsg('正在重新載入完整標的清單…', '');
      loadMarketList(state.market).then(function () {
        var n = state.symbolDirectory.length;
        var f = $('lab-symbol-filter'); if (f) f.value = '';
        state.browse.query = '';
        renderBrowse(false);
        if (n) setMsg('已重新載入完整標的清單（' + n.toLocaleString('en-US') + ' 檔）。', 'ok');
        else setMsg('完整標的清單載入失敗，請稍後再試。', 'err');
      });
    });
  }

  // ---------- 畫線工具（15 種工具對齊主介面：線條／通道／矩形與測量） ----------
  var DRAW_TOOLS = [
    { id: 'trend', label: '趨勢線', points: 2, group: 'line', shortcut: 'Alt+T' },
    { id: 'ray', label: '射線', points: 2, group: 'line' },
    { id: 'info', label: '資訊線', points: 2, group: 'line' },
    { id: 'extended', label: '延長線', points: 2, group: 'line' },
    { id: 'trendAngle', label: '趨勢角度', points: 2, group: 'line' },
    { id: 'horizontal', label: '水平線', points: 1, group: 'line', shortcut: 'Alt+H' },
    { id: 'hray', label: '水平射線', points: 1, group: 'line', shortcut: 'Alt+J' },
    { id: 'vertical', label: '垂直線', points: 1, group: 'line', shortcut: 'Alt+V' },
    { id: 'cross', label: '橫線', points: 1, group: 'line', shortcut: 'Alt+C' },
    { id: 'fib', label: '斐波回測', points: 2, group: 'line', shortcut: 'Alt+F' },
    { id: 'fibExt', label: '斐波擴展', points: 2, group: 'line', shortcut: 'Alt+E' },
    { id: 'parallel', label: '平行通道', points: 3, group: 'channel' },
    { id: 'regress', label: '回歸趨勢', points: 2, group: 'channel' },
    { id: 'flat', label: '平頂/平底', points: 3, group: 'channel' },
    { id: 'disjoint', label: '不相交通道', points: 3, group: 'channel' },
    { id: 'box', label: '矩形區間', points: 2, group: 'measure' },
    { id: 'measure', label: '區間測量', points: 2, group: 'measure' }
  ];
  var DRAW_GROUPS = [['line', '線條'], ['channel', '通道'], ['measure', '矩形與測量']];
  // 斐波回測的比例級距：0% 落在波段起點價、100% 落在波段終點價，中間依比例內插。
  var FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
  var FIB_LEVEL_TEXT = ['0%', '23.6%', '38.2%', '50%', '61.8%', '78.6%', '100%'];
  // 斐波擴展：同一組起訖價，級距往波段外延伸（0% 在起點價、100% 在終點價，超過 100% 即延伸段）。
  var FIB_EXT_LEVELS = [0, 0.618, 1, 1.272, 1.618, 2.618, 4.236];
  var FIB_EXT_LEVEL_TEXT = ['0%', '61.8%', '100%', '127.2%', '161.8%', '261.8%', '423.6%'];
  var DRAW_NS = 'http://www.w3.org/2000/svg';
  var LS_DRAWINGS = 'lw-lab:drawings-v1:';
  var DRAW_MAX_MARKS = 200;
  var draw = { key: '', tool: null, draft: [], marks: [], selectedId: null, menuOpen: false, hover: null, hits: [], handles: [], drag: null, clearArmed: false, clearTimer: null, alertTarget: null, alertSeg: null };

  function drawToolDef(id) { for (var i = 0; i < DRAW_TOOLS.length; i++) if (DRAW_TOOLS[i].id === id) return DRAW_TOOLS[i]; return null; }
  function drawStoreKey() { return state.market + ':' + state.symbol + ':' + state.interval; }
  function drawStorageKey() { return LS_DRAWINGS + (draw.key || drawStoreKey()); }
  function drawSave() { try { localStorage.setItem(drawStorageKey(), JSON.stringify({ marks: draw.marks.slice(0, DRAW_MAX_MARKS) })); } catch (e) {} refreshTreePanel(); }
  function drawLoad() {
    drawHiddenLoad();
    draw.marks = []; draw.selectedId = null; draw.draft = []; draw.drag = null; draw.hover = null;
    try {
      var raw = JSON.parse(localStorage.getItem(LS_DRAWINGS + draw.key) || 'null');
      if (!raw || !Array.isArray(raw.marks)) return;
      raw.marks.forEach(function (m) {
        if (!m || !drawToolDef(m.tool)) return;
        var okPt = function (p) { return p && Number.isFinite(p.time) && Number.isFinite(p.price); };
        if (!okPt(m.start)) return;
        var mark = { id: String(m.id || ('d' + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36))), tool: m.tool, start: { time: m.start.time, price: m.start.price } };
        if (okPt(m.end)) mark.end = { time: m.end.time, price: m.end.price };
        if (okPt(m.third)) mark.third = { time: m.third.time, price: m.third.price };
        draw.marks.push(mark);
      });
      if (draw.marks.length > DRAW_MAX_MARKS) draw.marks = draw.marks.slice(-DRAW_MAX_MARKS);
    } catch (e) {}
  }
  function drawId() { return 'd' + Date.now().toString(36) + Math.floor(Math.random() * 1e5).toString(36); }
  function drawCandleIndex(time) { for (var i = 0; i < state.candles.length; i++) if (state.candles[i].time === time) return i; return -1; }
  function drawIndexTime(time) {
    var ci = drawCandleIndex(time); if (ci >= 0) return ci;
    var f = state.futureTimes || [];
    for (var j = 0; j < f.length; j++) if (f[j] === time) return state.candles.length + j;
    return -1;
  }
  function drawTimeAt(idx) {
    var n = state.candles.length, f = state.futureTimes || [];
    if (idx < n) return state.candles[idx] ? state.candles[idx].time : null;
    var fi = idx - n;
    return fi >= 0 && fi < f.length ? f[fi] : null;
  }
  function drawMarkBy(id) { for (var i = draw.marks.length - 1; i >= 0; i--) if (draw.marks[i].id === id) return draw.marks[i]; return null; }
  function drawMetrics() {
    if (!chart || !S.main) return null;
    var host = $('lab-chart'); if (!host) return null;
    var rect = host.getBoundingClientRect(), w = 0, h = 0;
    try { w = chart.timeScale().width(); } catch (e) {}
    try { var pane = chart.panes()[0]; h = pane && typeof pane.getHeight === 'function' ? pane.getHeight() : 0; } catch (e) {}
    if (!(w > 0 && h > 0)) return null;
    return { rect: rect, w: w, h: h };
  }
  function drawEventPos(e, m) { return { x: e.clientX - m.rect.left, y: e.clientY - m.rect.top }; }
  function drawPanePoint(x, y) {
    if (!state.candles.length) return null;
    var ts = chart.timeScale();
    var logical = ts.coordinateToLogical(x);
    if (logical == null || !Number.isFinite(logical)) return null;
    var idx = Math.round(logical), total = state.candles.length + (state.futureTimes ? state.futureTimes.length : 0);
    if (idx < 0) idx = 0; else if (idx > total - 1) idx = total - 1;
    var time = drawTimeAt(idx);
    if (time == null) return null;
    var price = S.main.coordinateToPrice(y);
    if (price == null || !Number.isFinite(price)) return null;
    return { time: time, price: price };
  }
  function drawPointPx(pt) {
    if (!pt) return null;
    try {
      var x = chart.timeScale().timeToCoordinate(pt.time);
      var y = S.main.priceToCoordinate(pt.price);
      if (x == null || y == null || !Number.isFinite(x) || !Number.isFinite(y)) return null;
      return { x: x, y: y };
    } catch (e) { return null; }
  }
  function svgEl(tag, attrs, text) {
    var el = document.createElementNS(DRAW_NS, tag);
    if (attrs) Object.keys(attrs).forEach(function (k) { if (attrs[k] !== null && attrs[k] !== undefined) el.setAttribute(k, attrs[k]); });
    if (text !== undefined && text !== null) el.textContent = text;
    return el;
  }
  function clipLine(p1, p2, w, h, tMin, tMax) {
    var dx = p2.x - p1.x, dy = p2.y - p1.y, t0 = tMin, t1 = tMax;
    function clip(p, q) {
      if (Math.abs(p) < 1e-12) return q >= 0;
      var r = q / p;
      if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r; }
      else { if (r < t0) return false; if (r < t1) t1 = r; }
      return true;
    }
    if (!clip(-dx, p1.x) || !clip(dx, w - p1.x) || !clip(-dy, p1.y) || !clip(dy, h - p1.y)) return null;
    if (t0 > t1) return null;
    return { x1: p1.x + dx * t0, y1: p1.y + dy * t0, x2: p1.x + dx * t1, y2: p1.y + dy * t1 };
  }
  function distToSeg(px0, py0, x1, y1, x2, y2) {
    var dx = x2 - x1, dy = y2 - y1, len2 = dx * dx + dy * dy;
    var t = len2 ? ((px0 - x1) * dx + (py0 - y1) * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px0 - (x1 + t * dx), py0 - (y1 + t * dy));
  }

  // 艾略特波浪疊加層：五浪折線、浪級標籤與 ABC 回撤虛線。
  // 純顯示用途，不登記畫線命中（draw.hits），因此不會被選取、拖曳或轉成警示。
  function renderElliottOverlay(plot, w, h, prec) {
    var ind = state.indicators;
    if (!state.show.elliott || !ind || !ind.elliott || !ind.elliott.wave) return 0;
    var wv = ind.elliott.wave;
    var grp = svgEl('g', { 'class': 'lab-elliott', 'data-dir': wv.dir });
    plot.appendChild(grp);
    var strokeCls = 'draw-stroke ' + (wv.dir === 'bull' ? 'draw-elliott-bull' : 'draw-elliott-bear');
    var count = 0;
    function num(v) { return Math.round(v * 10) / 10; }
    function line(x1, y1, x2, y2, cls) { grp.appendChild(svgEl('line', { x1: num(x1), y1: num(y1), x2: num(x2), y2: num(y2), 'class': cls })); count++; }
    function label(x, y, text, anchor, cls) {
      grp.appendChild(svgEl('text', { x: num(Math.max(6, Math.min(w - 6, x))), y: num(Math.max(13, Math.min(h - 5, y))), 'text-anchor': anchor, 'class': 'draw-label ' + cls }, text));
    }
    var pts = wv.points.map(function (pt) { return { pt: pt, px: drawPointPx(pt) }; });
    for (var i = 0; i + 1 < pts.length; i++) {
      if (!pts[i].px || !pts[i + 1].px) continue;
      line(pts[i].px.x, pts[i].px.y, pts[i + 1].px.x, pts[i + 1].px.y, strokeCls);
    }
    pts.forEach(function (o) {
      if (!o.px) return;
      var up = o.pt.type === 'high';
      grp.appendChild(svgEl('circle', { cx: num(o.px.x), cy: num(o.px.y), r: 3, 'class': 'draw-handle draw-elliott-dot' }));
      label(o.px.x, o.px.y + (up ? -8 : 16), o.pt.label, 'middle', 'draw-elliott-label');
    });
    var last = pts[pts.length - 1];
    if (last && last.px) {
      var x2 = w;
      var endTime = drawTimeAt(wv.endIndex + (ind.elliott.forwardBars || 15));
      if (endTime != null) {
        try { var cx = chart.timeScale().timeToCoordinate(endTime); if (cx != null && Number.isFinite(cx)) x2 = cx; } catch (e) {}
      }
      (wv.fib || []).forEach(function (fib) {
        var y = S.main.priceToCoordinate(fib.price);
        if (y == null || !Number.isFinite(y)) return;
        line(last.px.x, y, x2, y, 'draw-stroke draw-elliott-fib');
        label(x2, y - 4, 'ABC目標 ' + fib.text + ' ' + fmtNumber(fib.price, prec) + '（模擬參考）', 'end', 'draw-elliott-fib-label');
      });
    }
    return count;
  }

  // 價格刻度會在可視範圍變更「之後」才重新自動縮放，當下重畫的 SVG 會停在舊座標。
  // 這裡只重畫艾略特圖層（不碰手動畫線），在範圍變更後補兩次，確保線條貼齊 K 線。
  var elliottSettleTimers = [], elliottSettlePending = 0;
  function refreshElliottLayer() {
    var svg = $('lab-draw-svg'); if (!svg) return;
    var olds = svg.querySelectorAll('.lab-elliott');
    Array.prototype.forEach.call(olds, function (n) { if (n.parentNode) n.parentNode.removeChild(n); });
    var ind = state.indicators;
    if (!state.show.elliott || !ind || !ind.elliott || !ind.elliott.wave) return;
    var m = drawMetrics(); if (!m || !state.candles.length) return;
    var holder = svgEl('g', { 'class': 'lab-elliott-holder', 'clip-path': 'url(#lab-draw-plot-clip)' });
    svg.insertBefore(holder, svg.firstChild);
    try { renderElliottOverlay(holder, m.w, m.h, pricePrecision(state.candles[state.candles.length - 1].close)); } catch (err) { recordSeriesError('elliott', err); }
  }
  function scheduleElliottSettle() {
    while (elliottSettleTimers.length) clearTimeout(elliottSettleTimers.pop());
    elliottSettlePending = 2;
    [60, 240].forEach(function (ms) {
      elliottSettleTimers.push(setTimeout(function () { refreshElliottLayer(); elliottSettlePending--; }, ms));
    });
  }

  // 重畫全部畫線（SVG 圖層覆蓋主圖窗格，依 lightweight-charts 座標換算）
  function renderDrawings() {
    var svg = $('lab-draw-svg'); if (!svg) return;
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    draw.hits = []; draw.handles = [];
    var m = drawMetrics();
    if (!m || !state.candles.length) { drawUpdateUI(); return; }
    var w = m.w, h = m.h;
    var prec = pricePrecision(state.candles[state.candles.length - 1].close);
    var plotClip = svgEl('clipPath', { id: 'lab-draw-plot-clip' });
    plotClip.appendChild(svgEl('rect', { x: 0, y: 0, width: w, height: h }));
    svg.appendChild(plotClip);
    var root = svgEl('g', {});
    svg.appendChild(root);
    var plot = svgEl('g', { 'clip-path': 'url(#lab-draw-plot-clip)' });
    root.appendChild(plot);
    try { renderElliottOverlay(plot, w, h, prec); } catch (errEl) { recordSeriesError('elliott', errEl); }
    if (elliottSettlePending === 0) scheduleElliottSettle();

    function px(pt) { return drawPointPx(pt); }
    function num(v) { return Math.round(v * 10) / 10; }
    function lineEl(parent, x1, y1, x2, y2, cls) { parent.appendChild(svgEl('line', { x1: num(x1), y1: num(y1), x2: num(x2), y2: num(y2), 'class': cls || 'draw-stroke' })); }
    function rectEl(parent, x, y, rw, rh, cls) { parent.appendChild(svgEl('rect', { x: num(Math.min(x, x + rw)), y: num(Math.min(y, y + rh)), width: num(Math.max(1, Math.abs(rw))), height: num(Math.max(1, Math.abs(rh))), 'class': cls || 'draw-fill' })); }
    function textEl(parent, x, y, text, anchor) {
      parent.appendChild(svgEl('text', { x: num(Math.max(6, Math.min(w - 6, x))), y: num(Math.max(13, Math.min(h - 5, y))), 'text-anchor': anchor || 'start', 'class': 'draw-label' }, text));
    }
    function circleEl(parent, x, y, r, cls) { parent.appendChild(svgEl('circle', { cx: num(x), cy: num(y), r: r, 'class': cls || 'draw-handle' })); }
    function emitLine(id, x1, y1, x2, y2) { if (id) draw.hits.push({ id: id, kind: 'line', x1: x1, y1: y1, x2: x2, y2: y2 }); }
    function emitRect(id, x, y, rw, rh) { if (id) draw.hits.push({ id: id, kind: 'rect', x: Math.min(x, x + rw), y: Math.min(y, y + rh), w: Math.abs(rw), h: Math.abs(rh) }); }
    function fmtP(v) { return fmtNumber(v, prec); }
    function pctText(v) { return (v > 0 ? '+' : '') + v.toFixed(2) + '%'; }

    function drawMark(mark, draft, selected) {
      var def = drawToolDef(mark.tool); if (!def) return;
      var limit = replayLimitTime();
      if (!draft && limit != null && Number(mark.start.time) > limit) return;
      var id = draft ? null : mark.id;
      var grp = svgEl('g', { 'class': 'lab-draw-mark' + (draft ? ' draft' : '') + (selected ? ' sel' : ''), 'data-tool': mark.tool, 'data-id': draft ? 'draft' : (mark.id || ''), 'data-selected': selected ? '1' : null });
      plot.appendChild(grp);
      var tool = mark.tool, a = px(mark.start), b = px(mark.end), c = px(mark.third);
      function anchorDots(showHandles) {
        [['start', a], ['end', b], ['third', c]].forEach(function (pair) {
          var pt = pair[1]; if (!pt) return;
          if (draft) circleEl(grp, pt.x, pt.y, 3.2, 'draw-handle');
          else if (showHandles) {
            circleEl(grp, pt.x, pt.y, 4.4, 'draw-handle');
            draw.handles.push({ id: mark.id, handle: pair[0], x: pt.x, y: pt.y });
          }
        });
      }
      if (def.points === 1) {
        if (!a) return;
        if (tool === 'horizontal') {
          lineEl(grp, 0, a.y, w, a.y); emitLine(id, 0, a.y, w, a.y);
          if (!draft) textEl(grp, w - 6, a.y - 4, fmtP(mark.start.price), 'end');
        } else if (tool === 'vertical') {
          lineEl(grp, a.x, 0, a.x, h); emitLine(id, a.x, 0, a.x, h);
        } else if (tool === 'hray') {
          var sx = Math.max(0, Math.min(w, a.x));
          lineEl(grp, sx, a.y, w, a.y); emitLine(id, sx, a.y, w, a.y);
          if (!draft) textEl(grp, w - 6, a.y - 4, fmtP(mark.start.price), 'end');
        } else if (tool === 'cross') {
          lineEl(grp, 0, a.y, w, a.y); lineEl(grp, a.x, 0, a.x, h);
          emitLine(id, 0, a.y, w, a.y); emitLine(id, a.x, 0, a.x, h);
          if (!draft) textEl(grp, w - 6, a.y - 4, fmtP(mark.start.price), 'end');
        }
        anchorDots(selected);
        return;
      }
      if (!b) { anchorDots(selected); return; }
      if (tool === 'trend') {
        lineEl(grp, a.x, a.y, b.x, b.y); emitLine(id, a.x, a.y, b.x, b.y);
      } else if (tool === 'ray') {
        var r = clipLine(a, b, w, h, 0, 1e9);
        if (r) { lineEl(grp, r.x1, r.y1, r.x2, r.y2); emitLine(id, r.x1, r.y1, r.x2, r.y2); }
      } else if (tool === 'extended') {
        var ex = clipLine(a, b, w, h, -1e9, 1e9);
        if (ex) { lineEl(grp, ex.x1, ex.y1, ex.x2, ex.y2); emitLine(id, ex.x1, ex.y1, ex.x2, ex.y2); }
      } else if (tool === 'info' || tool === 'measure') {
        var lx = (a.x + b.x) / 2, ly = (a.y + b.y) / 2;
        if (tool === 'measure') {
          rectEl(grp, Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y), 'draw-fill');
          emitRect(id, Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
        } else { lineEl(grp, a.x, a.y, b.x, b.y); emitLine(id, a.x, a.y, b.x, b.y); }
        var diff = mark.end.price - mark.start.price;
        var pct = mark.start.price ? diff / mark.start.price * 100 : 0;
        textEl(grp, lx, ly - 6, (diff >= 0 ? '+' : '') + fmtNumber(diff, prec) + '（' + pctText(pct) + '）', 'middle');
      } else if (tool === 'trendAngle') {
        lineEl(grp, a.x, a.y, b.x, b.y); emitLine(id, a.x, a.y, b.x, b.y);
        var ang = Math.atan2(a.y - b.y, b.x - a.x) * 180 / Math.PI;
        textEl(grp, b.x, b.y - 8, ang.toFixed(1) + '°', 'middle');
      } else if (tool === 'fib' || tool === 'fibExt') {
        // 斐波回測／擴展：起點＝波段起點、終點＝波段終點；每條比例線都標出「比例 價位」，
        // 標籤彼此擠在一起時往旁邊錯開，不省略任何一條。繪製途中（draft）也即時顯示。
        var fLevels = tool === 'fib' ? FIB_LEVELS : FIB_EXT_LEVELS;
        var fTexts = tool === 'fib' ? FIB_LEVEL_TEXT : FIB_EXT_LEVEL_TEXT;
        var fx1 = Math.min(a.x, b.x), fx2 = Math.max(a.x, b.x), lastFy = null, lastFx = null;
        lineEl(grp, a.x, a.y, b.x, b.y, 'draw-stroke draw-dim');
        for (var fi = 0; fi < fLevels.length; fi++) {
          var fp = mark.start.price + (mark.end.price - mark.start.price) * fLevels[fi];
          var fy = S.main.priceToCoordinate(fp);
          if (fy == null || !Number.isFinite(fy)) continue;
          lineEl(grp, fx1, fy, fx2, fy, 'draw-stroke draw-fib');
          emitLine(id, fx1, fy, fx2, fy);
          var fAnchor = 'start', fx = fx2 + 6;
          if (fx + 120 > w) { fAnchor = 'end'; fx = fx1 - 6; if (fx < 120) { fAnchor = 'start'; fx = fx1 + 6; } }
          if (lastFy != null && Math.abs(fy - lastFy) < 12) fx = lastFx + (fAnchor === 'end' ? -96 : 96);
          textEl(grp, fx, fy - 4, fTexts[fi] + ' ' + fmtP(fp), fAnchor);
          lastFy = fy; lastFx = fx;
        }
      } else if (tool === 'box') {
        rectEl(grp, a.x, a.y, b.x - a.x, b.y - a.y, 'draw-fill');
        emitRect(id, Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
      } else if (tool === 'regress') {
        var i1 = drawCandleIndex(mark.start.time), i2 = drawCandleIndex(mark.end.time), drawn = false;
        if (i1 >= 0 && i2 >= 0 && Math.abs(i2 - i1) >= 1) {
          var lo = Math.min(i1, i2), hi = Math.max(i1, i2), nn = hi - lo + 1, sx = 0, sy = 0, sxx = 0, sxy = 0, k;
          for (k = lo; k <= hi; k++) { var xk = k - lo, yk = state.candles[k].close; sx += xk; sy += yk; sxx += xk * xk; sxy += xk * yk; }
          var den = nn * sxx - sx * sx;
          if (den !== 0) {
            var slope = (nn * sxy - sx * sy) / den, inter = (sy - slope * sx) / nn;
            var fitAt = function (xpos) { return inter + slope * xpos; };
            var maxDev = 0;
            for (k = lo; k <= hi; k++) { var dv = Math.abs(state.candles[k].close - fitAt(k - lo)); if (dv > maxDev) maxDev = dv; }
            var xa = chart.timeScale().timeToCoordinate(state.candles[lo].time), xb = chart.timeScale().timeToCoordinate(state.candles[hi].time);
            var c1 = S.main.priceToCoordinate(fitAt(0)), c2 = S.main.priceToCoordinate(fitAt(hi - lo));
            var up1 = S.main.priceToCoordinate(fitAt(0) + maxDev), up2 = S.main.priceToCoordinate(fitAt(hi - lo) + maxDev);
            var dn1 = S.main.priceToCoordinate(fitAt(0) - maxDev), dn2 = S.main.priceToCoordinate(fitAt(hi - lo) - maxDev);
            if (xa != null && xb != null && [c1, c2, up1, up2, dn1, dn2].every(Number.isFinite)) {
              lineEl(grp, xa, c1, xb, c2);
              grp.appendChild(svgEl('line', { x1: num(xa), y1: num(up1), x2: num(xb), y2: num(up2), 'class': 'draw-stroke draw-dim' }));
              grp.appendChild(svgEl('line', { x1: num(xa), y1: num(dn1), x2: num(xb), y2: num(dn2), 'class': 'draw-stroke draw-dim' }));
              emitLine(id, xa, c1, xb, c2); emitLine(id, xa, up1, xb, up2); emitLine(id, xa, dn1, xb, dn2);
              textEl(grp, (xa + xb) / 2, Math.min(c1, c2) - 8, '回歸', 'middle');
              drawn = true;
            }
          }
        }
        if (!drawn && (tool === 'regress')) { lineEl(grp, a.x, a.y, b.x, b.y); emitLine(id, a.x, a.y, b.x, b.y); }
      } else if (tool === 'parallel') {
        var l1 = clipLine(a, b, w, h, -1e9, 1e9);
        if (l1) { lineEl(grp, l1.x1, l1.y1, l1.x2, l1.y2); emitLine(id, l1.x1, l1.y1, l1.x2, l1.y2); }
        if (c) {
          var ddx = b.x - a.x, ddy = b.y - a.y;
          var l2 = clipLine(c, { x: c.x + ddx, y: c.y + ddy }, w, h, -1e9, 1e9);
          if (l2) { lineEl(grp, l2.x1, l2.y1, l2.x2, l2.y2); emitLine(id, l2.x1, l2.y1, l2.x2, l2.y2); }
          lineEl(grp, a.x, a.y, c.x, c.y, 'draw-stroke draw-dim'); emitLine(id, a.x, a.y, c.x, c.y);
        }
      } else if (tool === 'flat') {
        if (c) { lineEl(grp, a.x, c.y, b.x, c.y); emitLine(id, a.x, c.y, b.x, c.y); }
        else { lineEl(grp, a.x, a.y, b.x, b.y); emitLine(id, a.x, a.y, b.x, b.y); }
      } else if (tool === 'disjoint') {
        var vx = b.x - a.x, vy = b.y - a.y;
        lineEl(grp, a.x, a.y, b.x, b.y); emitLine(id, a.x, a.y, b.x, b.y);
        if (c) { lineEl(grp, c.x, c.y, c.x + vx, c.y + vy); emitLine(id, c.x, c.y, c.x + vx, c.y + vy); }
      }
      anchorDots(selected);
    }

    var selId = draw.selectedId;
    draw.marks.forEach(function (mark) { if (mark.id !== selId && !drawIsHidden(mark.id)) drawMark(mark, false, false); });
    if (selId) { var selMark = drawMarkBy(selId); if (selMark && !drawIsHidden(selId)) drawMark(selMark, false, true); }
    if (draw.tool) {
      var def = drawToolDef(draw.tool);
      if (def) {
        var anchors = draw.draft.slice();
        if (draw.hover && anchors.length < def.points) anchors.push(draw.hover);
        var pm = { tool: draw.tool, start: anchors[0] || null, end: anchors[1] || null, third: anchors[2] || null };
        if (pm.start) drawMark(pm, true, false);
      }
    }
    drawUpdateUI();
  }

  function drawHitTest(mx, my) {
    for (var i = draw.handles.length - 1; i >= 0; i--) {
      var hd = draw.handles[i];
      if (Math.abs(mx - hd.x) <= 9 && Math.abs(my - hd.y) <= 9) return { id: hd.id, handle: hd.handle };
    }
    for (var j = draw.hits.length - 1; j >= 0; j--) {
      var g = draw.hits[j];
      if (g.kind === 'line') { if (distToSeg(mx, my, g.x1, g.y1, g.x2, g.y2) <= 7) return { id: g.id, handle: 'body' }; }
      else if (g.kind === 'rect') {
        if (mx >= g.x - 5 && mx <= g.x + g.w + 5 && my >= g.y - 5 && my <= g.y + g.h + 5) return { id: g.id, handle: 'body' };
      }
    }
    return null;
  }

  function drawOnDown(e) {
    if (e.button !== undefined && e.button !== 0) return;
    var m = drawMetrics(); if (!m || !state.candles.length) return;
    var pos = drawEventPos(e, m);
    if (pos.x < 0 || pos.x > m.w || pos.y < 0 || pos.y > m.h) return;
    if (draw.tool) {
      var def = drawToolDef(draw.tool); if (!def) return;
      e.preventDefault(); e.stopPropagation();
      var pt = drawPanePoint(pos.x, pos.y); if (!pt) return;
      draw.draft.push(pt);
      if (draw.draft.length >= def.points) {
        draw.marks.push({ id: drawId(), tool: def.id, start: draw.draft[0] || null, end: draw.draft[1] || null, third: draw.draft[2] || null });
        if (draw.marks.length > DRAW_MAX_MARKS) draw.marks.shift();
        draw.draft = []; draw.selectedId = null;
        drawSave();
      }
      drawUpdateUI(); renderDrawings();
      return;
    }
    var hit = drawHitTest(pos.x, pos.y);
    if (!hit) {
      if (draw.selectedId) { draw.selectedId = null; drawUpdateUI(); renderDrawings(); }
      return;
    }
    e.preventDefault(); e.stopPropagation();
    draw.selectedId = hit.id;
    var mark = drawMarkBy(hit.id);
    if (!mark) { drawUpdateUI(); renderDrawings(); return; }
    var ptr = drawPanePoint(pos.x, pos.y);
    draw.drag = {
      id: hit.id, handle: hit.handle, startX: pos.x, startY: pos.y,
      startLogical: chart.timeScale().coordinateToLogical(pos.x),
      startPrice: ptr ? ptr.price : null,
      orig: {
        start: mark.start ? { time: mark.start.time, price: mark.start.price } : null,
        end: mark.end ? { time: mark.end.time, price: mark.end.price } : null,
        third: mark.third ? { time: mark.third.time, price: mark.third.price } : null
      }
    };
    drawUpdateUI(); renderDrawings();
  }

  function drawOnMove(e) {
    if (!draw.drag && !draw.tool) return;
    var m = drawMetrics(); if (!m) return;
    var pos = drawEventPos(e, m);
    if (draw.drag) {
      var mark = drawMarkBy(draw.drag.id); if (!mark) return;
      var pt = drawPanePoint(pos.x, pos.y); if (!pt) return;
      if (draw.drag.handle === 'body') {
        var curLogical = chart.timeScale().coordinateToLogical(pos.x);
        if (curLogical == null || draw.drag.startLogical == null) return;
        var deltaIdx = Math.round(curLogical - draw.drag.startLogical);
        var dPrice = (draw.drag.startPrice != null && Number.isFinite(pt.price)) ? (pt.price - draw.drag.startPrice) : 0;
        ['start', 'end', 'third'].forEach(function (k) {
          var o = draw.drag.orig[k]; if (!o || !mark[k]) return;
          var oi = drawIndexTime(o.time);
          if (oi < 0) return;
          var totalIdx = state.candles.length + (state.futureTimes ? state.futureTimes.length : 0);
          var ni = Math.max(0, Math.min(totalIdx - 1, oi + deltaIdx));
          var nt = drawTimeAt(ni);
          if (nt != null) mark[k] = { time: nt, price: o.price + dPrice };
        });
      } else {
        if (draw.drag.orig[draw.drag.handle] && mark[draw.drag.handle]) mark[draw.drag.handle] = { time: pt.time, price: pt.price };
      }
      if (e.preventDefault) e.preventDefault();
      renderDrawings();
      return;
    }
    if (draw.tool) {
      var inPane = pos.x >= 0 && pos.x <= m.w && pos.y >= 0 && pos.y <= m.h;
      var np = inPane ? drawPanePoint(pos.x, pos.y) : null;
      var changed = (!!np !== !!draw.hover) || (np && draw.hover && (np.time !== draw.hover.time || np.price !== draw.hover.price));
      draw.hover = np;
      if (changed) renderDrawings();
    }
  }

  function drawOnUp() {
    if (!draw.drag) return;
    draw.drag = null;
    drawSave(); drawUpdateUI(); renderDrawings();
  }

  function drawOnContext(e) {
    if (draw.tool) {
      e.preventDefault(); e.stopPropagation();
      if (draw.draft.length) { draw.draft = []; drawUpdateUI(); renderDrawings(); }
      else setDrawTool(null);
      return;
    }
    e.preventDefault(); e.stopPropagation();
    draw.ctxPoint = { x: e.clientX, y: e.clientY };
    ctxOpen(e.clientX, e.clientY);
  }

  // ---------- 圖表右鍵選單（對齊主介面：AI 智能體／快速分析／自訂提問／新增畫線／新增指標） ----------
  var ctxMenuEl = null, ctxSubEl = null, ctxState = { open: false };
  var CTX_CUSTOM_QUESTIONS = [
    { label: '用三句話整理盤面事實', question: '請用三句話整理目前的均線位置、動能與量能。' },
    { label: '波動與風險因子', question: '目前的波動幅度與風險因子有哪些？' },
    { label: '近期高低點區', question: '近期低點區與高點區在哪裡？' },
    { label: '量價與動能是否配合', question: '成交量與動能指標是否互相配合？' }
  ];
  function ctxEnsure() {
    if (ctxMenuEl) return;
    ctxMenuEl = document.createElement('div'); ctxMenuEl.id = 'lab-ctx-menu'; ctxMenuEl.className = 'lab-ctx-menu';
    ctxMenuEl.setAttribute('role', 'menu'); ctxMenuEl.setAttribute('aria-label', '圖表右鍵選單'); ctxMenuEl.hidden = true;
    ctxSubEl = document.createElement('div'); ctxSubEl.id = 'lab-ctx-sub'; ctxSubEl.className = 'lab-ctx-sub';
    ctxSubEl.setAttribute('role', 'menu'); ctxSubEl.setAttribute('aria-label', '子選單'); ctxSubEl.hidden = true;
    document.body.appendChild(ctxMenuEl); document.body.appendChild(ctxSubEl);
    document.addEventListener('mousedown', function (e) {
      if (!ctxState.open) return;
      var t = e.target;
      if (t && ((ctxMenuEl && ctxMenuEl.contains(t)) || (ctxSubEl && ctxSubEl.contains(t)))) return;
      ctxClose();
    }, true);
    window.addEventListener('blur', function () { ctxClose(); });
    window.addEventListener('resize', function () { ctxClose(); });
    document.addEventListener('scroll', function () { if (ctxState.open) ctxClose(); }, true);
  }
  function ctxIsOpen() { return !!(ctxMenuEl && ctxState.open); }
  function ctxCloseSub() {
    if (ctxSubEl) ctxSubEl.hidden = true;
    if (ctxMenuEl) { var open = ctxMenuEl.querySelectorAll('.lab-ctx-item.open'); Array.prototype.forEach.call(open, function (x) { x.classList.remove('open'); }); }
  }
  function ctxClose() {
    if (!ctxMenuEl) return;
    ctxCloseSub(); ctxMenuEl.hidden = true; ctxState.open = false;
  }
  function ctxBuild(rows, host, isSub) {
    host.textContent = '';
    rows.forEach(function (row) {
      if (row.type === 'title') { var t = document.createElement('div'); t.className = 'lab-ctx-title'; t.textContent = row.text; host.appendChild(t); return; }
      if (row.type === 'subtitle') { var st = document.createElement('div'); st.className = 'lab-ctx-subtitle'; st.textContent = row.text; host.appendChild(st); return; }
      if (row.type === 'sep') { var sep = document.createElement('div'); sep.className = 'lab-ctx-sep'; sep.setAttribute('role', 'separator'); host.appendChild(sep); return; }
      var b = document.createElement('button'); b.type = 'button'; b.className = 'lab-ctx-item'; b.setAttribute('role', 'menuitem');
      if (row.id) b.id = row.id;
      if (row.disabled) { b.disabled = true; b.setAttribute('aria-disabled', 'true'); }
      if (row.icon) { var ico = document.createElement('span'); ico.className = 'lab-ctx-ico'; ico.setAttribute('aria-hidden', 'true'); ico.textContent = row.icon; b.appendChild(ico); }
      var lb = document.createElement('span'); lb.className = 'lab-ctx-label'; lb.textContent = row.label; b.appendChild(lb);
      if (row.sub) {
        var ar = document.createElement('span'); ar.className = 'lab-ctx-arrow'; ar.setAttribute('aria-hidden', 'true'); ar.textContent = '›'; b.appendChild(ar);
        b.setAttribute('aria-haspopup', 'menu');
        b.addEventListener('mouseenter', function () { ctxOpenSub(row, b); });
        b.addEventListener('focus', function () { ctxOpenSub(row, b); });
        b.addEventListener('click', function (e) { e.stopPropagation(); ctxOpenSub(row, b); });
      } else {
        b.addEventListener('mouseenter', function () { if (!isSub) ctxCloseSub(); });
        b.addEventListener('click', function (e) {
          e.stopPropagation();
          ctxClose();
          if (row.action) { try { row.action(); } catch (err) { setMsg('選單動作失敗：' + (err && err.message ? err.message : err), 'err'); } }
        });
      }
      host.appendChild(b);
    });
  }
  function ctxOpenSub(row, ownerBtn) {
    var items = typeof row.sub === 'function' ? row.sub() : row.sub;
    if (!items || !items.length) return;
    ctxBuild(items, ctxSubEl, true);
    ctxSubEl.hidden = false;
    var open = ctxMenuEl.querySelectorAll('.lab-ctx-item.open');
    Array.prototype.forEach.call(open, function (x) { if (x !== ownerBtn) x.classList.remove('open'); });
    ownerBtn.classList.add('open');
    var r = ownerBtn.getBoundingClientRect();
    var sw = ctxSubEl.offsetWidth, sh = ctxSubEl.offsetHeight;
    var left = r.right + 2;
    if (left + sw > window.innerWidth - 8) left = Math.max(8, r.left - sw - 2);
    var top = r.top - 6;
    if (top + sh > window.innerHeight - 8) top = Math.max(8, window.innerHeight - 8 - sh);
    ctxSubEl.style.left = Math.round(left) + 'px';
    ctxSubEl.style.top = Math.round(top) + 'px';
  }
  function ctxOpen(x, y) {
    ctxEnsure();
    ctxBuild(ctxMenuRows(), ctxMenuEl, false);
    ctxCloseSub();
    ctxMenuEl.hidden = false;
    var mw = ctxMenuEl.offsetWidth, mh = ctxMenuEl.offsetHeight;
    var left = Math.min(Math.max(8, x), Math.max(8, window.innerWidth - mw - 8));
    var top = Math.min(Math.max(8, y), Math.max(8, window.innerHeight - mh - 8));
    ctxMenuEl.style.left = Math.round(left) + 'px';
    ctxMenuEl.style.top = Math.round(top) + 'px';
    ctxState.open = true;
  }
  function ctxOpenAgentDrawer() {
    if (state.news.open) closeNews();
    openAgent();
  }
  function ctxAskAgent() {
    ctxOpenAgentDrawer();
    var inp = $('lab-agent-input'); if (inp) { try { inp.focus(); } catch (e) {} }
  }
  function hasActiveIndicators() {
    return OVERLAYS.some(function (d) { return !!state.show[d.id]; }) || SUBS.some(function (d) { return !!state.show[d.id]; });
  }
  function hasDrawingsToClear() { return (draw.marks && draw.marks.length > 0) || (draw.draft && draw.draft.length > 0); }
  function clearChartIndicators() {
    OVERLAYS.forEach(function (d) { state.show[d.id] = false; });
    SUBS.forEach(function (d) { state.show[d.id] = false; });
    savePrefs();
    rebuildSubPanes();
    applyOverlayVisibility();
    applyMarkers();
    try { renderDrawings(); } catch (errEl) { recordSeriesError('elliott', errEl); }
    updateIndicatorUI();
    syncIndicatorChecks();
  }
  // ---------- 智能體結構畫線（把結構化分析的結果畫到獨立圖表） ----------
  // 結構線以 'agent-' 前綴標記，可與使用者手動畫的線分開管理，並支援一鍵清除。
  var AGENT_MARK_PREFIX = 'agent-';
  function isAgentMark(mark) { return !!(mark && String(mark.id || '').indexOf(AGENT_MARK_PREFIX) === 0); }
  function agentMarkCount() { var n = 0; draw.marks.forEach(function (m) { if (isAgentMark(m)) n++; }); return n; }
  function clearAgentDrawings() {
    var before = draw.marks.length;
    draw.marks = draw.marks.filter(function (m) { return !isAgentMark(m); });
    var removed = before - draw.marks.length;
    if (removed) { draw.selectedId = null; drawSave(); drawUpdateUI(); renderDrawings(); }
    return removed;
  }
  // ---------- 依圖層刪除畫線 ----------
  // 只動「手動畫的線」：智能體結構線（id 以 agent- 開頭）不納入，避免誤刪分析結果；
  // 要清智能體線請用右鍵選單既有的「清除智能體畫線」。
  // 圖層 = DRAW_GROUPS 的三組（線條／通道／矩形與測量），細項 = DRAW_TOOLS 的各工具。
  function manualMarks() { return draw.marks.filter(function (m) { return m && !isAgentMark(m) && !!drawToolDef(m.tool); }); }
  function drawLayerCounts() {
    var counts = { total: 0, groups: {}, tools: {} };
    manualMarks().forEach(function (m) {
      var def = drawToolDef(m.tool); if (!def) return;
      counts.total++;
      counts.groups[def.group] = (counts.groups[def.group] || 0) + 1;
      counts.tools[def.id] = (counts.tools[def.id] || 0) + 1;
    });
    return counts;
  }
  // 刪除符合條件的手動畫線；回傳實際刪掉的筆數（0 表示沒動到任何東西，不重繪也不寫檔）。
  function drawClearWhere(pred) {
    var before = draw.marks.length;
    draw.marks = draw.marks.filter(function (m) {
      if (!m || isAgentMark(m)) return true;
      var def = drawToolDef(m.tool); if (!def) return true;
      return !pred(def);
    });
    var removed = before - draw.marks.length;
    if (removed) {
      // 被刪掉的線可能正是選取中／游標下／拖曳中的那條 → 全部收回，避免殘留指向不存在的 id
      if (draw.selectedId && !drawMarkBy(draw.selectedId)) draw.selectedId = null;
      draw.hover = null; draw.alertTarget = null; draw.alertSeg = null; draw.drag = null;
      drawSave(); drawUpdateUI(); renderDrawings();
    }
    return removed;
  }
  function drawClearByGroup(groupId) { return drawClearWhere(function (def) { return def.group === groupId; }); }
  function drawClearByTool(toolId) { return drawClearWhere(function (def) { return def.id === toolId; }); }
  function ctxLayerRows() {
    var counts = drawLayerCounts();
    if (!counts.total) return [{ type: 'item', label: '目前沒有手動畫線', disabled: true }];
    var rows = [];
    DRAW_GROUPS.forEach(function (g) {
      var n = counts.groups[g[0]] || 0;
      rows.push({ type: 'subtitle', text: g[1] });
      rows.push({ type: 'item', id: 'lab-ctx-layer-' + g[0], label: '刪除整個圖層（' + n + ' 筆）', disabled: !n, action: function () { drawClearByGroup(g[0]); } });
      DRAW_TOOLS.forEach(function (def) {
        if (def.group !== g[0]) return;
        var t = counts.tools[def.id] || 0;
        if (!t) return;
        rows.push({ type: 'item', id: 'lab-ctx-tool-' + def.id, label: '\u3000只刪「' + def.label + '」（' + t + ' 筆）', action: function () { drawClearByTool(def.id); } });
      });
    });
    return rows;
  }

  // 套用結構線：每次重畫都先清掉舊的智能體線，避免重複疊圖
  function applyStructureDrawings(snapshot) {
    if (!snapshot || !snapshot.structure) return { ok: false, count: 0, message: '目前資料不足以做結構化分析（需要至少 30 根 K 線）。' };
    if (!window.LWLabAgent || !window.LWLabAgent.structureMarks) return { ok: false, count: 0, message: '本機分析模組尚未載入，請重新整理頁面後再試。' };
    var marks = window.LWLabAgent.structureMarks(snapshot.structure) || [];
    if (!marks.length) return { ok: false, count: 0, message: '目前沒有可畫出的結構（轉折點不足）。' };
    clearAgentDrawings();
    var kept = draw.marks.slice();
    draw.marks = kept.concat(marks);
    if (draw.marks.length > DRAW_MAX_MARKS) draw.marks = draw.marks.slice(-DRAW_MAX_MARKS);
    draw.selectedId = null;
    drawSave(); drawUpdateUI(); renderDrawings();
    return { ok: true, count: marks.length, message: '已畫出 ' + marks.length + ' 筆結構線（' + marks.filter(function (m) { return m.tool === 'trend'; }).length + ' 條斜線、' + marks.filter(function (m) { return m.tool === 'horizontal'; }).length + ' 條水平位）。' };
  }
  function runStructureAnalysis() {
    if (state.agent.busy) return;
    var snap = localSnapshot();
    if (!snap) { appendAgent('error', localSnapshotError || '目前尚未載入 K 線資料，請先載入標的。'); return; }
    var res = applyStructureDrawings(snap);
    appendAgent('user', '結構分析（畫線）');
    if (!res.ok) { appendAgent('assistant', res.message + '\n\n' + (snap.disclaimer || '')); return; }
    appendAgent('assistant', res.message + '\n\n' + window.LWLabAgent.structureText(snap.structure));
  }

  function ctxMenuRows() {
    // 開選單時先判定游標壓在哪條線上（優先於選取中的線）
    draw.alertTarget = markUnderCursor();
    var quicks = (window.LWLabAgent && window.LWLabAgent.QUICK_QUESTIONS) || [];
    var quickRows = quicks.map(function (item) {
      return { type: 'item', label: item.label, action: function () { ctxOpenAgentDrawer(); if (item.id === 'analyze') runQuickAnalysis(); else if (item.id === 'structure') runStructureAnalysis(); else sendAgentQuestion(item.question); } };
    });
    if (!quickRows.length) quickRows = [{ type: 'item', label: '快速分析報告', action: function () { ctxOpenAgentDrawer(); runQuickAnalysis(); } }];
    var customRows = [{ type: 'item', label: '輸入自訂問題…', action: function () { ctxAskAgent(); } }, { type: 'sep' }];
    CTX_CUSTOM_QUESTIONS.forEach(function (q) {
      customRows.push({ type: 'item', label: q.label, action: function () { ctxOpenAgentDrawer(); sendAgentQuestion(q.question); } });
    });
    var replayRows = [
      { type: 'item', label: '進入／離開回放', action: function () { replayToggle(); } },
      { type: 'item', label: '播放／暫停', action: function () { if (state.replay.playing) replayPause(); else replayPlay(); } },
      { type: 'item', label: '回到最新一根', action: function () { replayReset(); } }
    ];
    var alertTarget = alertableMark();
    var alertName = alertTarget ? ('（' + alertMarkLabel(alertTarget, ALERTABLE_TOOLS[alertTarget.tool]) + '）') : '';
    var alertRows = [
      { type: 'item', label: '上穿此線' + alertName, disabled: !alertTarget, action: function () { createDrawingAlert('cross_above'); } },
      { type: 'item', label: '下穿此線' + alertName, disabled: !alertTarget, action: function () { createDrawingAlert('cross_below'); } }
    ];
    var drawRows = [];
    DRAW_GROUPS.forEach(function (g) {
      drawRows.push({ type: 'subtitle', text: g[1] });
      DRAW_TOOLS.forEach(function (def) {
        if (def.group !== g[0]) return;
        drawRows.push({ type: 'item', label: def.label + (def.shortcut ? '（' + def.shortcut + '）' : ''), action: function () { setDrawTool(def.id); } });
      });
    });
    return [
      { type: 'title', text: 'AI 智能體' },
      { type: 'item', icon: '✦', label: '問 AI 智能體...', action: function () { ctxAskAgent(); } },
      { type: 'item', icon: '✦', label: 'AI 快速分析', sub: quickRows },
      { type: 'item', icon: '✦', label: '自訂提問', sub: customRows },
      { type: 'sep' },
      { type: 'item', icon: '✎', label: '新增畫線', sub: drawRows },
      { type: 'item', icon: '＋', label: '新增指標...', action: function () { setIndicatorPanel(true); } },
      { type: 'item', icon: '⏱', label: 'K 線回放', sub: replayRows },
      { type: 'item', icon: '🔔', label: '畫線轉價格警示', sub: alertRows },
      { type: 'sep' },
      { type: 'item', id: 'lab-ctx-clear-layer', icon: '🗑', label: '依圖層刪除畫線', sub: ctxLayerRows },
      { type: 'item', id: 'lab-ctx-clear-ind', icon: '⌫', label: '清除指標', disabled: !hasActiveIndicators(), action: function () { clearChartIndicators(); } },
      { type: 'item', id: 'lab-ctx-clear-draw', icon: '⌫', label: '清除繪圖', disabled: !hasDrawingsToClear(), action: function () { drawClearAll(); } },
      { type: 'item', id: 'lab-ctx-clear-agent-draw', icon: '⌫', label: '清除智能體畫線', disabled: !agentMarkCount(), action: function () { clearAgentDrawings(); } },
      { type: 'item', id: 'lab-ctx-clear-all', icon: '⌫', label: '全部清除', disabled: !hasActiveIndicators() && !hasDrawingsToClear(), action: function () { clearChartIndicators(); drawClearAll(); } }
    ];
  }

  function drawHintText() {
    if (!draw.tool) return '';
    var def = drawToolDef(draw.tool); if (!def) return '';
    if (def.id === 'fib' || def.id === 'fibExt') return draw.draft.length === 0 ? '點擊圖表設定波段起點（右鍵或 Esc 取消）' : '再點一下設定波段終點（右鍵或 Esc 取消）';
    if (def.points === 1) return '點擊圖表放置' + def.label + '（右鍵或 Esc 取消，Esc 再按退出）';
    if (draw.draft.length === 0) return '點擊圖表設定起點（右鍵或 Esc 取消）';
    return '已放置 ' + draw.draft.length + '/' + def.points + ' 點，再點一下設定下一點（右鍵或 Esc 取消）';
  }

  function drawUpdateUI() {
    var picker = $('lab-draw-picker'), label = $('lab-draw-picker-label'), menu = $('lab-draw-menu');
    var exitBtn = $('lab-draw-exit'), undoBtn = $('lab-draw-undo'), delBtn = $('lab-draw-delete'), clearBtn = $('lab-draw-clear'), hint = $('lab-draw-hint');
    var def = draw.tool ? drawToolDef(draw.tool) : null, noData = !state.candles.length;
    if (picker) {
      picker.disabled = noData;
      picker.setAttribute('aria-expanded', draw.menuOpen ? 'true' : 'false');
      picker.setAttribute('data-active', draw.tool ? 'true' : 'false');
      picker.title = noData ? '等待 K 線資料' : (def ? ('目前工具：' + def.label + '（點擊更換）') : '選擇畫線工具');
    }
    if (label) label.textContent = def ? def.label : '畫線';
    if (menu) {
      menu.hidden = !draw.menuOpen;
      var items = menu.querySelectorAll('.lab-draw-item');
      Array.prototype.forEach.call(items, function (b) { b.setAttribute('aria-checked', b.getAttribute('data-tool') === draw.tool ? 'true' : 'false'); });
    }
    if (exitBtn) exitBtn.hidden = !draw.tool;
    if (undoBtn) undoBtn.disabled = !(draw.draft.length || draw.marks.length);
    if (delBtn) delBtn.disabled = !draw.selectedId;
    if (clearBtn) { clearBtn.disabled = !draw.marks.length && !draw.draft.length; clearBtn.textContent = draw.clearArmed ? '確認清除' : '清除全部'; }
    if (hint) hint.textContent = drawHintText();
  }

  function drawBuildMenu() {
    var menu = $('lab-draw-menu'); if (!menu) return;
    menu.textContent = '';
    DRAW_GROUPS.forEach(function (g) {
      var grp = document.createElement('div'); grp.className = 'lab-draw-group'; grp.setAttribute('role', 'group'); grp.setAttribute('aria-label', g[1]);
      var title = document.createElement('div'); title.className = 'lab-draw-group-title'; title.setAttribute('aria-hidden', 'true'); title.textContent = g[1];
      grp.appendChild(title);
      DRAW_TOOLS.forEach(function (def) {
        if (def.group !== g[0]) return;
        var b = document.createElement('button'); b.type = 'button'; b.className = 'lab-draw-item';
        b.setAttribute('role', 'menuitemradio'); b.setAttribute('data-tool', def.id); b.setAttribute('aria-checked', 'false');
        var sp = document.createElement('span'); sp.textContent = def.label; b.appendChild(sp);
        if (def.shortcut) { var k = document.createElement('kbd'); k.textContent = def.shortcut; b.appendChild(k); }
        b.addEventListener('click', function (e) { e.stopPropagation(); setDrawTool(def.id); });
        grp.appendChild(b);
      });
      menu.appendChild(grp);
    });
  }

  function setDrawTool(id) {
    ctxClose();
    if (id && !state.candles.length) { setMsg('請先載入 K 線資料再使用畫線工具。', 'err'); return; }
    draw.tool = id && drawToolDef(id) ? id : null;
    draw.draft = []; draw.hover = null; draw.selectedId = null; draw.drag = null; draw.menuOpen = false; draw.clearArmed = false;
    var host = $('lab-chart'); if (host) host.classList.toggle('lab-draw-active', !!draw.tool);
    drawUpdateUI(); renderDrawings();
  }
  function drawUndo() {
    if (draw.draft.length) draw.draft.pop();
    else if (draw.marks.length) { var last = draw.marks.pop(); if (draw.selectedId === last.id) draw.selectedId = null; drawSave(); }
    drawUpdateUI(); renderDrawings();
  }
  function drawDeleteSelected() {
    if (!draw.selectedId) return;
    var id = draw.selectedId;
    draw.marks = draw.marks.filter(function (mk) { return mk.id !== id; });
    draw.selectedId = null; drawSave(); drawUpdateUI(); renderDrawings();
  }
  function drawClearAll() {
    draw.marks = []; draw.draft = []; draw.selectedId = null; draw.hover = null; draw.clearArmed = false;
    drawSave(); drawUpdateUI(); renderDrawings();
  }

  function drawKeydown(e) {
    if (e.key === 'Escape' && ctxIsOpen()) { ctxClose(); return true; }
    var t = e.target, tag = t && t.tagName ? t.tagName.toUpperCase() : '';
    var typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || !!(t && t.isContentEditable);
    if (e.altKey && !e.ctrlKey && !e.metaKey && !typing) {
      var codeMap = { KeyT: 'trend', KeyH: 'horizontal', KeyJ: 'hray', KeyV: 'vertical', KeyC: 'cross', KeyF: 'fib', KeyE: 'fibExt' };
      var keyMap = { t: 'trend', h: 'horizontal', j: 'hray', v: 'vertical', c: 'cross', f: 'fib', e: 'fibExt' };
      var tool = codeMap[e.code] || keyMap[String(e.key || '').toLowerCase()];
      if (tool) { e.preventDefault(); setDrawTool(draw.tool === tool ? null : tool); return true; }
    }
    if (e.key === 'Escape') {
      if (draw.menuOpen) { draw.menuOpen = false; drawUpdateUI(); return true; }
      if (draw.draft.length) { draw.draft = []; draw.hover = null; drawUpdateUI(); renderDrawings(); return true; }
      if (draw.tool) { setDrawTool(null); return true; }
      if (draw.selectedId) { draw.selectedId = null; drawUpdateUI(); renderDrawings(); return true; }
      return false;
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && !typing && !draw.tool && draw.selectedId) { e.preventDefault(); drawDeleteSelected(); return true; }
    return false;
  }

  function drawOnChartChange() {
    var key = state.market + ':' + state.symbol + ':' + state.interval;
    if (key !== draw.key) {
      draw.key = key; drawLoad(); draw.draft = []; draw.selectedId = null; draw.drag = null; draw.hover = null;
    }
    drawUpdateUI(); renderDrawings();
  }

  function bindDrawEvents() {
    var host = $('lab-chart'), picker = $('lab-draw-picker'), undoBtn = $('lab-draw-undo'), exitBtn = $('lab-draw-exit'), delBtn = $('lab-draw-delete'), clearBtn = $('lab-draw-clear');
    if (picker) picker.addEventListener('click', function (e) { e.stopPropagation(); if (!state.candles.length) return; draw.menuOpen = !draw.menuOpen; drawUpdateUI(); });
    if (undoBtn) undoBtn.addEventListener('click', function () { drawUndo(); });
    if (exitBtn) exitBtn.addEventListener('click', function () { setDrawTool(null); });
    if (delBtn) delBtn.addEventListener('click', function () { drawDeleteSelected(); });
    if (clearBtn) clearBtn.addEventListener('click', function () {
      if (!draw.clearArmed) {
        draw.clearArmed = true;
        if (draw.clearTimer) clearTimeout(draw.clearTimer);
        draw.clearTimer = setTimeout(function () { draw.clearArmed = false; draw.clearTimer = null; drawUpdateUI(); }, 3500);
        drawUpdateUI(); return;
      }
      draw.clearArmed = false;
      if (draw.clearTimer) { clearTimeout(draw.clearTimer); draw.clearTimer = null; }
      drawClearAll();
    });
    if (host) {
      host.addEventListener('mousedown', drawOnDown, true);
      host.addEventListener('contextmenu', drawOnContext, true);
    }
    window.addEventListener('mousemove', drawOnMove);
    window.addEventListener('mouseup', drawOnUp);
    document.addEventListener('click', function (e) {
      if (!draw.menuOpen) return;
      var t = e.target;
      if (t && typeof t.closest === 'function' && t.closest('#lab-draw-menu, #lab-draw-picker')) return;
      draw.menuOpen = false; drawUpdateUI();
    });
  }

  function drawInit() {
    var host = $('lab-chart');
    if (host && !$('lab-draw-layer')) {
      var layer = document.createElement('div'); layer.id = 'lab-draw-layer'; layer.className = 'lab-draw-layer'; layer.setAttribute('aria-hidden', 'true');
      var svg = document.createElementNS(DRAW_NS, 'svg'); svg.id = 'lab-draw-svg'; svg.setAttribute('class', 'lab-draw-svg');
      layer.appendChild(svg); host.appendChild(layer);
    }
    drawBuildMenu();
    bindDrawEvents();
    if (window.ResizeObserver && host) { try { new ResizeObserver(function () { renderDrawings(); }).observe(host); } catch (e) {} }
    drawUpdateUI();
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
      var v = (si.value || '').trim().toUpperCase();
      if (!v) return;
      si.value = v;
      var opts = si.list ? si.list.options : [];
      var opt = Array.prototype.find.call(opts, function (o) { return String(o.value).toUpperCase() === v; });
      if (v !== state.symbol || (!state.candles.length && !state.loading)) {
        if (opt && opt.label) setMsg('已選擇 ' + v + '（' + opt.label + '），自動載入中…', '');
        if (v !== state.symbol) { state.symbol = v; state.symbols[state.market] = v; savePrefs(); }
        loadCandles();
      } else if (opt && opt.label) setMsg('已選擇 ' + v + '（' + opt.label + '）', '');
    });
    if (si) si.addEventListener('input', function () {
      var v = (si.value || '').trim();
      if (!v) { if (state.symbolDirectory.length) { fillDatalist(state.symbolDirectory); state.datalistNarrowed = false; } return; }
      var rows = filterDirectory(v);
      if (rows.length) { fillDatalist(rows); state.datalistNarrowed = true; }
      var opts = si.list ? si.list.options : [];
      var hit = Array.prototype.find.call(opts, function (o) { return String(o.value).toUpperCase() === v.toUpperCase(); });
      if (hit) { si.value = v.toUpperCase(); si.dispatchEvent(new Event('change', { bubbles: true })); }
    });
    // 輸入過濾會把 datalist 永久縮成「相符項」，原生下拉從此只看得到少數幾筆。
    // 離開輸入框時還原完整清單，讓使用者下次開啟下拉仍能看到全部標的。
    if (si) si.addEventListener('blur', function () {
      if (!state.datalistNarrowed) return;
      setTimeout(function () {
        if (state.datalistNarrowed && state.symbolDirectory.length) {
          fillDatalist(state.symbolDirectory);
          state.datalistNarrowed = false;
        }
      }, 0);
    });
    if (ms) ms.addEventListener('change', function () {
      state.market = ms.value;
      // 切換市場時讓先前的載入回應失效，否則舊市場的資料會覆蓋新選擇
      state.token++;
      state.loadIntent = 'market:' + ms.value;
      state.symbolDirectory = [];
      state.datalistNarrowed = false;
      // 切換市場後先清掉面板的過濾字串：舊市場的關鍵字在新清單多半沒有命中，
      // 留著會讓面板看起來像「沒有載入任何標的」。
      var browseFilterBox = $('lab-symbol-filter'); if (browseFilterBox) browseFilterBox.value = '';
      state.browse.query = '';
      state.browse.remote = false; state.browse.remoteRows = null;
      if (state.browse.open) renderBrowse(false);
      var hintBox = $('lab-symbol-count'); if (hintBox) hintBox.textContent = '';
      savePrefs();
      var saved = state.symbols[state.market];
      var sym = saved || DEFAULT_SYMBOLS[state.market] || '';
      if (si) si.value = sym;
      state.symbol = sym;
      // 先載入 K 線，再於短暫延遲後補上完整標的清單：
      // 清單請求較慢，若與 K 線同時送出會佔滿瀏覽器同源連線而互相排隊逾時。
      if (sym) { setMsg('已切換市場，自動載入 ' + sym + '…', ''); loadCandles(); }
      loadMarketList(state.market, 700).then(function (results) {
        var has = function (s) { return results.some(function (r) { return r.symbol === s; }); };
        if (state.market !== ms.value) return;
        if (!state.symbol || (!has(state.symbol) && !state.candles.length)) {
          var pick = (DEFAULT_SYMBOLS[state.market] && has(DEFAULT_SYMBOLS[state.market]) ? DEFAULT_SYMBOLS[state.market] : (results[0] && results[0].symbol) || DEFAULT_SYMBOLS[state.market] || '');
          if (pick) { if (si) si.value = pick; state.symbol = pick; loadCandles(); }
          else setMsg('請輸入標的代碼。', 'err');
        }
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
    document.addEventListener('click', function (e) {
      if (!state.browse.open) return;
      var t = e.target;
      if (t && typeof t.closest === 'function' && t.closest('#lab-symbol-panel, #lab-symbol-browse')) return;
      closeBrowse();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && state.browse.open) { closeBrowse(); return; }
      if (drawKeydown(e)) return;
      if (e.key !== 'Escape') return;
      if (state.indPanelOpen) setIndicatorPanel(false);
      else if (state.news.open) closeNews();
      else if (state.agent.open && state.agent.settingsOpen) setAgentView(false);
      else if (state.agent.open && state.agent.bannerExpanded) { state.agent.bannerExpanded = false; updateAgentBanner(); }
      else if (state.agent.open) closeAgent();
    });
    bindBrowseEvents();
    bindNewsEvents();
    bindAgentEvents();
    bindReplayEvents();
    window.addEventListener('resize', function () { syncDrawerGeometry(); applyAgentPanelWidth(); });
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
    // 與主介面相同：頁面開著時保持本機服務連線，避免服務在無其他視窗時自動結束
    try { window.__lwSession = new EventSource('/session'); } catch (e) {}
    readPrefs();
    readQuery();
    buildMarketSelect();
    populateIntervals(ALL_INTERVALS, state.interval);
    initChart();
    drawInit();
    buildIndicatorPanel();
    bindEvents();
    initAgentPanel();
    buildAgentChips();
    initTreePanel();
    syncDrawerGeometry();
    renderMeta();
    if (state.symbol) {
      var si = $('lab-symbol'); if (si) si.value = state.symbol;
      loadMarketList(state.market);
      loadCandles();
    } else {
      loadMarketList(state.market).then(function (results) {
        var sym = (DEFAULT_SYMBOLS[state.market] && results.some(function (r) { return r.symbol === DEFAULT_SYMBOLS[state.market]; }) ? DEFAULT_SYMBOLS[state.market] : (results[0] && results[0].symbol) || DEFAULT_SYMBOLS[state.market] || '');
        var si = $('lab-symbol'); if (si && sym) si.value = sym;
        state.symbol = sym || '';
        if (state.symbol) loadCandles(); else setMsg('請輸入標的代碼或從清單選取。', '');
      });
    }
  }

  // ---------- 物件樹與數據視窗 ----------
  // 物件樹：標的 + 畫線 + 指標，工具列只做「顯示切換」與「刪除」。
  // 數據視窗：跟著十字游標，顯示游標所在 K 線的 OHLCV 與各指標當根數值（純事實數字，不含任何評級或價位建議）。
  // 指標 entries 本身沒有顯示名稱欄位，故以「指標組 id → 各線名稱」對照；未登記者退回「#n」。
  var SERIES_NAMES = {
    ema: ['EMA 20', 'EMA 60'],
    sma: ['SMA 20', 'SMA 60'],
    wma: ['WMA 20'],
    hma: ['HMA 20'],
    vwma: ['VWMA 20'],
    alma: ['ALMA 20'],
    bb: ['BOLL 上軌', 'BOLL 中軌', 'BOLL 下軌'],
    tv_bb_channel: ['布林通道 上軌', '布林通道 中軌', '布林通道 下軌'],
    vwap: ['VWAP'],
    supertrend: ['Supertrend 多頭', 'Supertrend 空頭'],
    ema_scalper: ['EMA 20（穿越標記）'],
    tv_ma_rain: ['SMA 7', 'SMA 30', 'SMA 60', 'SMA 90', 'SMA 138', 'EMA 20'],
    tv_ma_7_21: ['SMA 7', 'SMA 21'],
    tv_avg_cost: ['即時平均成本'],
    kc: ['Keltner 上軌', 'Keltner 中軌', 'Keltner 下軌'],
    donchian: ['Donchian 上軌', 'Donchian 中軌', 'Donchian 下軌'],
    sar: ['Parabolic SAR'],
    linreg_channel: ['回歸通道 上軌', '回歸通道 中軌', '回歸通道 下軌'],
    tv_trend_channel: ['趨勢通道 上軌', '趨勢通道 中軌', '趨勢通道 下軌'],
    tv_momentum_range: ['動能區間 上緣', '動能區間 中線', '動能區間 下緣', '動能區間 POC'],
    tv_fib_retracement: ['斐波回測 0%', '斐波回測 23.6%', '斐波回測 38.2%', '斐波回測 50%', '斐波回測 61.8%', '斐波回測 78.6%', '斐波回測 100%'],
    tv_fib_extension: ['斐波擴展 0%', '斐波擴展 61.8%', '斐波擴展 100%', '斐波擴展 127.2%', '斐波擴展 161.8%', '斐波擴展 261.8%', '斐波擴展 423.6%'],
    tv_box_pattern: ['亞洲時段 高', '亞洲時段 中', '亞洲時段 低'],
    tv_breakout_channel: ['突破通道 上緣', '突破通道 中線', '突破通道 下緣'],
    tv_martingale: ['馬丁格爾平均成本'],
    volume_profile: ['成交量分佈 POC', '成交量分佈 VAH', '成交量分佈 VAL'],
    range_extremes: ['區間高點', '區間低點'],
    tv_coil: ['Coil 天花板', 'Coil 地板'],
    btc_dfv: ['BTC_DFV 底部', 'BTC_DFV 成本', 'BTC_DFV 上緣', 'BTC_DFV 下緣'],
    volume: ['成交量'],
    rsi: ['RSI(14)'],
    macd: ['MACD 柱', 'DIF', 'DEA'],
    tv_macd: ['MACD 柱', 'MACD 線', '訊號線'],
    kdj: ['K', 'D', 'J'],
    tv_kdj: ['K', 'D', 'J'],
    stoch: ['%K', '%D'],
    dmi: ['+DI', '-DI', 'ADX'],
    atr: ['ATR(14)'],
    obv: ['OBV', 'OBV EMA20'],
    mfi: ['MFI(14)'],
    cci: ['CCI(20)'],
    wpr: ['Williams %R(14)'],
    roc: ['ROC(14)'],
    mom: ['Momentum(10)'],
    tsi: ['TSI(13,25)'],
    ma_deviation: ['均線偏離度'],
    session_volume_cum: ['時段成交量累計'],
    tv_volume24h: ['24小時成交量'],
    tv_cvd: ['CVD'],
    tv_open_interest: ['未平倉合約（代理）'],
    tv_rsi_div: ['RSI(14)', 'RSI 多頭背離', 'RSI 空頭背離']
  };
  var LS_DRAW_HIDDEN = 'lw-lab:draw-hidden-v1:';
  // open：抽屜是否展開；sections：兩個區塊是否展開；hidden：被隱藏的畫線 id；time：十字游標所在 K 線時間；
  // indTouched：曾從物件樹關掉、仍要列出的指標（讓使用者能從物件樹再開回來）。
  var treeState = { open: false, sections: { objects: true, data: true }, hidden: {}, time: null, bound: false, indTouched: {} };

  function treeEl(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = text; return e; }

  // ---- 畫線的顯示／隱藏（與刪除分開：隱藏只是不畫、不給點選，資料仍在） ----
  function drawHiddenKey() { return LS_DRAW_HIDDEN + (draw.key || drawStoreKey()); }
  function drawHiddenLoad() {
    treeState.hidden = {};
    try {
      var raw = JSON.parse(localStorage.getItem(drawHiddenKey()) || 'null');
      if (raw && Array.isArray(raw.ids)) raw.ids.forEach(function (id) { if (id) treeState.hidden[String(id)] = true; });
    } catch (e) {}
  }
  function drawHiddenSave() {
    try {
      var ids = Object.keys(treeState.hidden).filter(function (id) { return treeState.hidden[id] && !!drawMarkBy(id); });
      localStorage.setItem(drawHiddenKey(), JSON.stringify({ ids: ids }));
    } catch (e) {}
  }
  function drawIsHidden(id) { return !!(id && treeState.hidden[id]); }
  function drawSetHidden(id, hidden) {
    if (!id || !drawMarkBy(id)) return false;
    if (hidden) treeState.hidden[id] = true; else delete treeState.hidden[id];
    if (hidden && draw.selectedId === id) draw.selectedId = null;
    drawHiddenSave(); renderDrawings(); refreshTreePanel();
    return true;
  }
  function drawSetAllHidden(hidden) {
    draw.marks.forEach(function (m) { if (!m || !m.id) return; if (hidden) treeState.hidden[m.id] = true; else delete treeState.hidden[m.id]; });
    if (hidden) draw.selectedId = null;
    drawHiddenSave(); renderDrawings(); refreshTreePanel();
  }
  // 依圖層批次隱藏／顯示：範圍與「依圖層刪除畫線」一致，只動手動畫的線，智能體結構線不納入。
  function drawGroupHiddenState(groupId) {
    var total = 0, hidden = 0;
    manualMarks().forEach(function (m) {
      var def = drawToolDef(m.tool); if (!def || def.group !== groupId) return;
      total++;
      if (drawIsHidden(m.id)) hidden++;
    });
    return { total: total, hidden: hidden };
  }
  function drawSetGroupHidden(groupId, hidden) {
    var changed = 0;
    manualMarks().forEach(function (m) {
      var def = drawToolDef(m.tool); if (!def || def.group !== groupId) return;
      if (hidden) { if (!treeState.hidden[m.id]) { treeState.hidden[m.id] = true; changed++; } }
      else if (treeState.hidden[m.id]) { delete treeState.hidden[m.id]; changed++; }
    });
    if (hidden && draw.selectedId && drawIsHidden(draw.selectedId)) draw.selectedId = null;
    drawHiddenSave(); renderDrawings(); refreshTreePanel();
    return changed;
  }
  function drawDeleteById(id) {
    if (!id || !drawMarkBy(id)) return 0;
    draw.marks = draw.marks.filter(function (m) { return m.id !== id; });
    delete treeState.hidden[id];
    if (draw.selectedId === id) draw.selectedId = null;
    if (draw.alertTarget && draw.alertTarget.id === id) draw.alertTarget = null;
    if (draw.alertSeg && draw.alertSeg.markId === id) draw.alertSeg = null;
    draw.hover = null; draw.drag = null;
    drawSave(); drawUpdateUI(); renderDrawings();
    return 1;
  }

  // ---- 物件樹資料模型（畫面與自動化驗證共用同一份） ----
  function treeMarkLabel(mark) {
    var def = drawToolDef(mark.tool);
    var name = def ? def.label : '畫線';
    if (isAgentMark(mark)) name = '智能體 ' + name;
    var p = mark.start && Number.isFinite(Number(mark.start.price)) ? Number(mark.start.price) : null;
    return p == null ? name : name + ' ' + fmtNumber(p, pricePrecision(p));
  }
  function treeGroupLabel(groupId) {
    for (var i = 0; i < DRAW_GROUPS.length; i++) if (DRAW_GROUPS[i][0] === groupId) return DRAW_GROUPS[i][1];
    return '';
  }
  function treeObjectRows() {
    var rows = [], m = state.meta;
    var symName = m ? ((m.name && m.name !== m.symbol ? m.name + ' ' : '') + m.symbol) : (state.symbol || '尚未載入');
    rows.push({ kind: 'symbol', label: symName, sub: (INTERVAL_LABEL[state.interval] || state.interval) + ' · ' + state.candles.length + ' 根' });
    DRAW_GROUPS.forEach(function (g) {
      var st = drawGroupHiddenState(g[0]);
      rows.push({ kind: 'layer', id: g[0], label: g[1], total: st.total, hidden: st.hidden });
    });
    draw.marks.forEach(function (mark) {
      if (!mark || !mark.id) return;
      var def = drawToolDef(mark.tool);
      rows.push({ kind: 'drawing', id: mark.id, tool: mark.tool, agent: isAgentMark(mark), label: treeMarkLabel(mark), sub: def ? treeGroupLabel(def.group) : '', hidden: drawIsHidden(mark.id), selected: draw.selectedId === mark.id });
    });
    OVERLAYS.forEach(function (d) { if (state.show[d.id] || treeState.indTouched[d.id]) rows.push({ kind: 'indicator', scope: 'overlay', id: d.id, label: d.label, on: !!state.show[d.id] }); });
    SUBS.forEach(function (d) { if (state.show[d.id] || treeState.indTouched[d.id]) rows.push({ kind: 'indicator', scope: 'sub', id: d.id, label: d.label, on: !!state.show[d.id] }); });
    return rows;
  }
  function treeIconButton(cls, glyph, title, onClick) {
    var b = document.createElement('button');
    b.type = 'button'; b.className = 'lab-tree-icon ' + cls;
    b.setAttribute('aria-label', title); b.title = title; b.textContent = glyph;
    b.addEventListener('click', function (e) { e.stopPropagation(); onClick(); });
    return b;
  }
  function renderTreeObjects(host) {
    if (!host) return;
    host.textContent = '';
    var rows = treeObjectRows();
    var groups = [['symbol', '標的'], ['drawing', '畫線'], ['indicator', '指標']];
    groups.forEach(function (g) {
      var list = rows.filter(function (r) { return r.kind === g[0]; });
      var box = treeEl('div', 'lab-tree-group');
      box.appendChild(treeEl('div', 'lab-tree-group-title', g[1] + '（' + list.length + '）'));
      if (!list.length) box.appendChild(treeEl('div', 'lab-tree-empty', g[0] === 'drawing' ? '目前沒有畫線' : '目前沒有指標'));
      if (g[0] === 'drawing') {
        // 圖層列：一次隱藏／顯示整層的手動畫線（智能體結構線不納入，維持逐條控制）
        rows.filter(function (r) { return r.kind === 'layer' && r.total > 0; }).forEach(function (r) {
          var allHidden = r.hidden === r.total;
          var row = treeEl('div', 'lab-tree-row layer' + (allHidden ? ' off' : ''));
          row.setAttribute('data-layer-id', r.id);
          row.appendChild(treeEl('span', 'lab-tree-name', r.label));
          row.appendChild(treeEl('span', 'lab-tree-sub', r.hidden + '/' + r.total + ' 隱藏'));
          row.appendChild(treeIconButton('eye', allHidden ? '\uD83D\uDEAB' : '\uD83D\uDC41', allHidden ? '顯示整個圖層' : '隱藏整個圖層', function () { drawSetGroupHidden(r.id, !allHidden); }));
          box.appendChild(row);
        });
      }
      list.forEach(function (r) {
        var row = treeEl('div', 'lab-tree-row' + (r.kind === 'drawing' ? ' pick' : '') + (r.hidden || (r.kind === 'indicator' && !r.on) ? ' off' : '') + (r.selected ? ' sel' : ''));
        row.appendChild(treeEl('span', 'lab-tree-name', r.label));
        if (r.sub) row.appendChild(treeEl('span', 'lab-tree-sub', r.sub));
        if (r.kind === 'drawing') {
          row.setAttribute('data-draw-id', r.id);
          row.addEventListener('click', function () { draw.selectedId = r.id; drawUpdateUI(); renderDrawings(); refreshTreePanel(); });
          row.appendChild(treeIconButton('eye', r.hidden ? '\uD83D\uDEAB' : '\uD83D\uDC41', r.hidden ? '顯示這條畫線' : '隱藏這條畫線', function () { drawSetHidden(r.id, !r.hidden); }));
          row.appendChild(treeIconButton('del', '\uD83D\uDDD1', '刪除這條畫線', function () { drawDeleteById(r.id); }));
        } else if (r.kind === 'indicator') {
          row.setAttribute('data-ind-id', r.id);
          row.appendChild(treeIconButton('eye', r.on ? '\uD83D\uDC41' : '\uD83D\uDEAB', r.on ? '關閉這個指標' : '重新開啟這個指標', function () {
            treeState.indTouched[r.id] = true;
            setIndicator(r.id, !r.on);
            if (state.show[r.id]) delete treeState.indTouched[r.id];
            refreshTreePanel();
          }));
        }
        box.appendChild(row);
      });
      host.appendChild(box);
    });
    host.appendChild(treeEl('div', 'lab-tree-hint', '圖層列可一次隱藏／顯示整層的手動畫線；關閉的指標仍會列在這裡，可按眼睛圖示再開回來，完全移除請用上方「指標」面板。'));
  }

  // ---- 數據視窗資料模型 ----
  function dataWindowModel() {
    var list = state.candles;
    if (!list.length) return { ok: false, reason: '尚未載入 K 線資料', rows: [], groups: [] };
    var idx = treeState.time == null ? list.length - 1 : drawCandleIndex(treeState.time);
    if (idx < 0) return { ok: false, reason: '游標所在位置沒有 K 線資料', rows: [], groups: [] };
    var c = list[idx], prec = pricePrecision(list[list.length - 1].close), ind = state.indicators;
    var rows = [
      ['開', fmtNumber(c.open, prec)],
      ['高', fmtNumber(c.high, prec)],
      ['低', fmtNumber(c.low, prec)],
      ['收', fmtNumber(c.close, prec)],
      ['量', c.volume == null ? '—' : fmtNumber(c.volume, 0)]
    ];
    var prev = idx > 0 ? list[idx - 1].close : null;
    if (prev != null && Number.isFinite(prev) && prev !== 0) {
      var chg = c.close - prev;
      rows.push(['漲跌', (chg > 0 ? '+' : '') + fmtNumber(chg, prec)]);
      rows.push(['漲跌幅', (chg > 0 ? '+' : '') + (chg / prev * 100).toFixed(2) + '%']);
    }
    var groups = [];
    function collect(def, entries) {
      if (!state.show[def.id] || !entries || !entries.length) return;
      var names = SERIES_NAMES[def.id] || [], out = [];
      entries.forEach(function (e, i) {
        var val = null;
        try {
          if (e.kind === 'volume') val = c.volume;
          else if (e.values && ind) { var arr = e.values(ind); val = arr ? arr[idx] : null; }
        } catch (err) { val = null; }
        var num = Number(val);
        var text = (val == null || !Number.isFinite(num)) ? '—' : fmtNumber(num, e.kind === 'volume' ? 0 : 2);
        out.push([names[i] || (def.label + ' #' + (i + 1)), text]);
      });
      groups.push({ id: def.id, label: def.label, rows: out });
    }
    overlayEntries.forEach(function (g) {
      var def = null;
      for (var i = 0; i < OVERLAYS.length; i++) if (OVERLAYS[i].id === g.id) { def = OVERLAYS[i]; break; }
      if (def) collect(def, g.entries);
    });
    SUBS.forEach(function (def) { if (subEntries[def.id]) collect(def, subEntries[def.id]); });
    return {
      ok: true, time: c.time, index: idx, symbol: (state.meta && state.meta.symbol) || state.symbol || '',
      timeText: fmtDay(c.time) + ' ' + fmtClock(c.time), rows: rows, groups: groups
    };
  }
  function renderDataWindow(host) {
    if (!host) return;
    host.textContent = '';
    var m = dataWindowModel();
    if (!m.ok) { host.appendChild(treeEl('div', 'lab-tree-empty', m.reason)); return; }
    var head = treeEl('div', 'lab-dw-head');
    head.appendChild(treeEl('span', 'lab-dw-sym', m.symbol));
    head.appendChild(treeEl('span', 'lab-dw-time', m.timeText));
    host.appendChild(head);
    function grid(pairs) {
      var g = treeEl('div', 'lab-dw-grid');
      pairs.forEach(function (p) { g.appendChild(treeEl('span', 'lab-dw-k', p[0])); g.appendChild(treeEl('span', 'lab-dw-v', p[1])); });
      return g;
    }
    host.appendChild(grid(m.rows));
    m.groups.forEach(function (grp) {
      host.appendChild(treeEl('div', 'lab-dw-group', grp.label));
      host.appendChild(grid(grp.rows));
    });
  }

  // ---- 抽屜開合 ----
  function treeSyncDom() {
    var panel = $('lab-tree-panel');
    if (panel) panel.hidden = !treeState.open;
    var ob = $('lab-tree-objects-body'), dw = $('lab-tree-data-body');
    if (ob) ob.hidden = !treeState.sections.objects;
    if (dw) dw.hidden = !treeState.sections.data;
    var oHead = $('lab-tree-objects-head'), dHead = $('lab-tree-data-head');
    if (oHead) oHead.setAttribute('aria-expanded', treeState.sections.objects ? 'true' : 'false');
    if (dHead) dHead.setAttribute('aria-expanded', treeState.sections.data ? 'true' : 'false');
    var tBtn = $('lab-tree-toggle'), dBtn = $('lab-data-toggle');
    if (tBtn) tBtn.setAttribute('aria-expanded', treeState.open && treeState.sections.objects ? 'true' : 'false');
    if (dBtn) dBtn.setAttribute('aria-expanded', treeState.open && treeState.sections.data ? 'true' : 'false');
  }
  function refreshTreePanel() {
    if (!treeState.open) return;
    // 標的與週期已經顯示在「標的」那一列，抽屜標題不再重複，避免標題被擠成兩行。
    if (treeState.sections.objects) renderTreeObjects($('lab-tree-objects-body'));
    if (treeState.sections.data) renderDataWindow($('lab-tree-data-body'));
  }
  function setTreeSection(which, open) {
    treeState.sections[which] = !!open;
    treeState.open = treeState.sections.objects || treeState.sections.data;
    treeSyncDom();
    if (treeState.open) { syncDrawerGeometry(); refreshTreePanel(); }
  }
  function toggleTreeButton(which) {
    if (!treeState.open) {
      if (state.indPanelOpen) setIndicatorPanel(false);
      closeDrawers('tree');
      // 任一顆按鈕都把抽屜打開並展開兩個區塊，再把對應區塊捲到可視範圍；
      // 抽屜已開時，按鈕只切換自己那一個區塊的收合。
      treeState.sections.objects = true;
      treeState.sections.data = true;
      treeState.open = true;
      treeSyncDom(); syncDrawerGeometry(); refreshTreePanel();
      var sec = which === 'data' ? $('lab-tree-data') : $('lab-tree-objects');
      if (sec && sec.scrollIntoView) { try { sec.scrollIntoView({ block: 'nearest' }); } catch (e) {} }
      return;
    }
    setTreeSection(which, !treeState.sections[which]);
  }
  function closeTree() { treeState.open = false; treeSyncDom(); }
  function initTreePanel() {
    var tBtn = $('lab-tree-toggle'), dBtn = $('lab-data-toggle'), closeBtn = $('lab-tree-close');
    if (tBtn) tBtn.addEventListener('click', function () { toggleTreeButton('objects'); });
    if (dBtn) dBtn.addEventListener('click', function () { toggleTreeButton('data'); });
    if (closeBtn) closeBtn.addEventListener('click', function () { closeTree(); });
    var oHead = $('lab-tree-objects-head'), dHead = $('lab-tree-data-head');
    if (oHead) oHead.addEventListener('click', function () { setTreeSection('objects', !treeState.sections.objects); });
    if (dHead) dHead.addEventListener('click', function () { setTreeSection('data', !treeState.sections.data); });
    var showAll = $('lab-tree-show-all'), hideAll = $('lab-tree-hide-all');
    if (showAll) showAll.addEventListener('click', function () { drawSetAllHidden(false); });
    if (hideAll) hideAll.addEventListener('click', function () { drawSetAllHidden(true); });
    if (chart && !treeState.bound) {
      try {
        chart.subscribeCrosshairMove(function (param) {
          var t = param && param.time != null ? Number(param.time) : null;
          if (!Number.isFinite(t)) return; // 游標離開圖表時保留最後一根，避免面板跳動
          treeState.time = t;
          if (treeState.open && treeState.sections.data) renderDataWindow($('lab-tree-data-body'));
        });
        treeState.bound = true;
      } catch (e) {}
    }
    treeSyncDom();
  }
  // renderMeta 是載入完成與即時更新都會走的出口，借它把物件樹／數據視窗一起刷新。
  (function () {
    var origRenderMeta = renderMeta;
    renderMeta = function () { origRenderMeta.apply(null, arguments); refreshTreePanel(); };
  })();
  // 供除錯與自動化驗證使用（不影響 UI 行為）
  window.__lwLab = {
    state: state,
    get chart() { return chart; },
    series: S,
    OVERLAYS: OVERLAYS,
    btcDfvParams: function () { return normalizeDfvParams(state.btcDfvParams); },
    defaultDfvParams: defaultDfvParams,
    SUBS: SUBS,
    computeIndicators: IND.computeIndicators,
    normalizeCandles: normalizeCandles,
    loadCandles: loadCandles,
    pollLive: pollLive,
    applyLiveBar: applyLiveBar,
    replaySetIndex: replaySetIndex,
    replayStep: replayStep,
    replayPlay: replayPlay,
    replayPause: replayPause,
    replayToggle: replayToggle,
    replayReset: replayReset,
    replaySetRange: replaySetRange,
    replayClearRange: replayClearRange,
    replayBounds: replayBounds,
    replayState: function () { var rb = replayBounds(); return { active: state.replay.active, index: state.replay.index, playing: state.replay.playing, speed: replaySpeed(), total: state.candles.length, visible: visibleCandles().length, rangeOn: rb.on, rangeStart: rb.start, rangeEnd: rb.end }; },
    visibleCandles: visibleCandles,
    createDrawingAlert: createDrawingAlert,
    alertableDrawing: alertableDrawing,
    selectDrawing: function (id) { draw.selectedId = id; drawUpdateUI(); renderDrawings(); },
    setIndicator: setIndicator,
    setIndicatorPanel: setIndicatorPanel,
    resetIndicators: resetIndicators,
    markers: collectMarkers,
    elliott: function () {
      var ind = state.indicators, nodes = document.querySelectorAll('#lab-draw-svg .lab-elliott');
      return {
        on: !!state.show.elliott,
        data: ind ? ind.elliott : null,
        groups: nodes.length,
        lines: document.querySelectorAll('#lab-draw-svg .lab-elliott line').length,
        labels: Array.prototype.map.call(document.querySelectorAll('#lab-draw-svg .lab-elliott text'), function (t) { return t.textContent; }),
        dir: nodes.length ? nodes[0].getAttribute('data-dir') : null
      };
    },
    agentSnapshot: localSnapshot,
    agentPanel: agentPanelState,
    applyAgentPanelWidth: applyAgentPanelWidth,
    toggleAgentMaximize: toggleAgentMaximize,
    draw: draw,
    drawTool: setDrawTool,
    drawToolDef: drawToolDef,
    fibLevels: FIB_LEVELS,
    fibLevelText: FIB_LEVEL_TEXT,
    fibExtLevels: FIB_EXT_LEVELS,
    fibExtLevelText: FIB_EXT_LEVEL_TEXT,
    drawState: function () { return { key: draw.key, tool: draw.tool, marks: draw.marks.slice(), selectedId: draw.selectedId, draft: draw.draft.slice(), hits: draw.hits.length, handles: draw.handles.length }; },
    drawUndo: drawUndo,
    drawDeleteSelected: drawDeleteSelected,
    drawClear: drawClearAll,
    applyStructureDrawings: applyStructureDrawings,
    runStructureAnalysis: runStructureAnalysis,
    clearAgentDrawings: clearAgentDrawings,
    agentMarkCount: agentMarkCount,
    renderDrawings: renderDrawings,
    overlays: function () { var m = {}; overlayEntries.forEach(function (g) { m[g.id] = g.entries.map(function (e) { return e.s; }); }); return m; },
    subs: function () { var m = {}; Object.keys(subEntries).forEach(function (id) { m[id] = subEntries[id].map(function (e) { return e.s; }); }); return m; },
    treeState: function () { return { open: treeState.open, sections: { objects: treeState.sections.objects, data: treeState.sections.data }, hidden: Object.keys(treeState.hidden).filter(function (id) { return treeState.hidden[id]; }), time: treeState.time }; },
    treeRows: treeObjectRows,
    dataWindow: dataWindowModel,
    toggleTree: toggleTreeButton,
    closeTree: closeTree,
    drawSetHidden: drawSetHidden,
    drawSetAllHidden: drawSetAllHidden,
    drawSetGroupHidden: drawSetGroupHidden,
    drawGroupHiddenState: drawGroupHiddenState,
    drawDeleteById: drawDeleteById,
    openBrowse: openBrowse,
    closeBrowse: closeBrowse,
    loadPopular: loadPopular,
    loadFullList: loadFullList,
    browse: function () {
      return {
        open: state.browse.open, query: state.browse.query, shown: state.browse.shown,
        total: browseMatch(state.browse.query).length, dir: state.symbolDirectory.length,
        popular: state.symbolPopular.length, datalist: ($('lab-symbols') ? $('lab-symbols').options.length : 0)
      };
    },
    snapshot: function () {
      return {
        market: state.market, symbol: state.symbol, interval: state.interval, loading: state.loading,
        candles: state.candles.length, futureBars: state.futureTimes.length, errors: state.errors.slice(),
        panes: chart ? chart.panes().map(function (p) { return { visible: p.visible(), height: p.getHeight(), stretch: p.getStretchFactor(), series: p.getSeries().length }; }) : [],
        mainBars: S.main ? S.main.data().filter(function (b) { return typeof b.close === 'number'; }).length : 0,
        mainTotal: S.main ? S.main.data().length : 0,
        subIds: Object.keys(subEntries),
        overlayIds: overlayEntries.map(function (g) { return g.id; })
      };
    }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
