/* tw-enhance.js: 趨勢交易分析工具 擴充前端（技術指標 / 警示 / 模擬交易 / 台股紅漲綠跌）
   以獨立 DOM 疊加在既有 React 介面之上，透過攔截 /api/candles 回應追蹤目前圖表代碼與週期。 */
(function () {
  'use strict';
  if (window.__twEnhanceLoaded) return;
  window.__twEnhanceLoaded = true;
  var nativeFetch = window.fetch.bind(window);
  // 舊自選清單若含已移除的 A 股（cn）項目，在 App 讀取前先清掉，其餘市場保留。
  try {
    var rawWatch = localStorage.getItem('chan-watchlist-v1');
    if (rawWatch) {
      var parsedWatch = JSON.parse(rawWatch);
      if (Array.isArray(parsedWatch)) {
        var keptWatch = parsedWatch.filter(function (w) { return w && w.market !== 'cn'; });
        if (keptWatch.length !== parsedWatch.length) localStorage.setItem('chan-watchlist-v1', JSON.stringify(keptWatch));
      }
    }
  } catch (e) {}
  var LS = { redUp: 'tw-enhance:red-up', ind: 'tw-enhance:ind-toggles', alertSound: 'tw-enhance:alert-sound' };
  var state = {
    context: null, panel: null, indicator: null, indToken: 0,
    alerts: null, lastSeq: null, paper: null, agent: { log: [], busy: false },
    alertTimer: null, paperTimer: null, alertBusy: false, alertPollError: null,
    paperEpoch: 0, paperPointer: false, paperPendingRefresh: false, paperError: null, paperEdit: null,
    indToggles: readJson(LS.ind, { ema20: true, ema60: true, boll: true, rsi: true, kdj: true, atr: true }),
    ctxPoint: null
  };
  function readJson(key, fallback) { try { var v = JSON.parse(localStorage.getItem(key) || 'null'); return v == null ? fallback : v; } catch (e) { return fallback; } }
  function saveJson(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) {} }
  function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }
  function $(sel, root) { return (root || document).querySelector(sel); }
  function num(v, d) { var n = Number(v); return Number.isFinite(n) ? n.toLocaleString('en-US', { maximumFractionDigits: d == null ? 2 : d }) : '—'; }
  function amt(v) { var n = Number(v); if (!Number.isFinite(n)) return '—'; var d = (n !== 0 && Math.abs(n) < 0.01) ? 6 : 2; return (n > 0 ? '+' : '') + n.toLocaleString('en-US', { maximumFractionDigits: d }); }
  function signed(v, d, suffix) { var n = Number(v); if (!Number.isFinite(n)) return '—'; return (n > 0 ? '+' : '') + n.toLocaleString('en-US', { maximumFractionDigits: d == null ? 2 : d }) + (suffix || ''); }
  function api(path, opts) {
    opts = opts || {};
    var headers = Object.assign({ Accept: 'application/json' }, opts.body ? { 'Content-Type': 'application/json' } : {});
    var o = { method: opts.method || 'GET', headers: headers };
    if (opts.body !== undefined) o.body = JSON.stringify(opts.body);
    return nativeFetch(path, o).then(function (r) {
      return r.text().then(function (text) {
        var data = {};
        if (text) { try { data = JSON.parse(text); } catch (e) { if (r.ok) throw new Error('伺服器回應格式無效'); } }
        if (!r.ok) throw new Error((data && data.error) || ('HTTP ' + r.status));
        if (!data || typeof data !== 'object') throw new Error('伺服器回應格式無效');
        return data;
      });
    });
  }
  function toast(text, kind, action) {
    var box = document.getElementById('tw-enhance-toasts');
    if (!box) { box = document.createElement('div'); box.id = 'tw-enhance-toasts'; document.body.appendChild(box); }
    var item = document.createElement('div'); item.className = 'twe-toast'; item.textContent = text;
    // 可選動作按鈕（例如清除畫線後的「復原」）
    if (action && action.label && typeof action.fn === 'function') {
      item.classList.add('twe-toast-action');
      var btn = document.createElement('button');
      btn.type = 'button'; btn.className = 'twe-toast-btn'; btn.textContent = action.label;
      btn.addEventListener('click', function () { try { action.fn(); } catch (e) { toast('動作失敗：' + (e && e.message ? e.message : e), 'err'); } });
      item.appendChild(btn);
    }
    box.appendChild(item);
    setTimeout(function () { if (item.parentNode) item.parentNode.removeChild(item); }, kind === 'sticky' ? 12000 : 5200);
  }
  function redUpEnabled() { try { return localStorage.getItem(LS.redUp) !== '0'; } catch (e) { return true; } }
  function marketColors() { var tw = state.context && state.context.market === 'tw' && redUpEnabled(); return tw ? { up: '#d63b4a', down: '#0d946b' } : { up: '#15b17b', down: '#ef5563' }; }
  function applyRedUp() { var on = !!(state.context && state.context.market === 'tw' && redUpEnabled()); document.documentElement.classList.toggle('tw-red-up', on); }
  function ctxLabel() {
    var c = state.context; if (!c) return '尚未取得目前圖表（請先選擇行情標的）';
    return c.symbol + (c.name && c.name !== c.symbol ? ' ' + c.name : '') + ' · ' + c.interval + (c.currency ? ' · ' + c.currency : '');
  }

  // ---------- 攔截 /api/candles 追蹤目前圖表 ----------
  var NEXT_HIGHER = { '1m': '5m', '5m': '15m', '15m': '1h', '30m': '4h', '1h': '4h', '4h': '1d', '1d': '1w', '1w': '1M', '1M': null };
  function sameKey(a, b) { return !!a && !!b && a.market === b.market && a.symbol === b.symbol && a.interval === b.interval; }
  function keyFromUrl(parsed) {
    return { market: parsed.searchParams.get('market') || '', symbol: (parsed.searchParams.get('symbol') || '').toUpperCase(), interval: parsed.searchParams.get('interval') || '' };
  }
  function acceptCandlePayload(d, fromCache) {
    if (!d || !d.instrument || !Array.isArray(d.candles)) return;
    var got = { market: d.instrument.market, symbol: String(d.instrument.symbol || '').toUpperCase(), interval: d.interval };
    if (state.mainKey && !sameKey(got, state.mainKey)) {
      var higher = NEXT_HIGHER[state.mainKey.interval];
      if (got.market === state.mainKey.market && got.symbol === state.mainKey.symbol && got.interval === higher) return;
      if (!fromCache && got.market === state.mainKey.market && got.symbol === state.mainKey.symbol && got.interval === state.mainKey.interval) return;
      if (!fromCache) state.mainKey = got;
      else return;
    } else if (!state.mainKey) state.mainKey = got;
    setContext({ market: d.instrument.market, symbol: d.instrument.symbol, name: d.instrument.name || d.instrument.symbol, exchange: d.instrument.exchange || '', currency: d.instrument.currency || '', interval: d.interval, source: d.source || '', adjustment: d.adjustment || '', contract: d.instrument.contract || '', asOf: d.asOf || '', candles: d.candles });
  }
  function readClonePayload(res, fromCache) {
    if (!res || !res.ok || typeof res.clone !== 'function') return;
    var copy; try { copy = res.clone(); } catch (e) { return; }
    copy.json().then(function (d) { acceptCandlePayload(d, fromCache); }).catch(function () {});
  }
  window.fetch = function (input, init) {
    var url = typeof input === 'string' ? input : (input && input.url) || '';
    var parsed = null; try { parsed = new URL(url, location.href); } catch (e) {}
    if (parsed && parsed.pathname === '/api/cached-candles') {
      var mk = keyFromUrl(parsed);
      if (mk.market && mk.symbol && mk.interval) state.mainKey = mk;
    } else if (parsed && parsed.pathname === '/api/candles') {
      var rk = keyFromUrl(parsed);
      if (!state.mainKey && rk.market && rk.symbol && rk.interval) state.mainKey = rk;
    }
    var p = nativeFetch(input, init);
    if (parsed && parsed.pathname === '/api/cached-candles') p.then(function (res) { readClonePayload(res, true); }).catch(function () {});
    else if (parsed && parsed.pathname === '/api/candles') p.then(function (res) { readClonePayload(res, false); }).catch(function () {});
    return p;
  };
  function setContext(ctx) {
    var prev = state.context;
    var keyChanged = !prev || prev.market !== ctx.market || prev.symbol !== ctx.symbol || prev.interval !== ctx.interval;
    state.context = ctx;
    applyRedUp();
    updateDock();
    if (state.panel === 'indicators') { if (keyChanged) loadIndicators(); else updateIndCtx(); }
    else if (state.panel === 'alerts') { var c = document.getElementById('twe-alert-ctx'); if (c) c.innerHTML = '目前圖表：<b>' + esc(ctxLabel()) + '</b>'; }
    if (state.panel === 'alerts') renderDrawAlertPicker();
    else if (state.panel === 'paper') { if (keyChanged) renderPaperPanel(); else updatePaperCtx(); }
  }

  // ---------- 指標計算 ----------
  function sma(values, p) { var out = new Array(values.length).fill(null), sum = 0; for (var i = 0; i < values.length; i++) { sum += values[i]; if (i >= p) sum -= values[i - p]; if (i >= p - 1) out[i] = sum / p; } return out; }
  function ema(values, p) { var out = new Array(values.length).fill(null); if (values.length < p) return out; var k = 2 / (p + 1), sum = 0; for (var i = 0; i < p; i++) sum += values[i]; out[p - 1] = sum / p; for (var j = p; j < values.length; j++) out[j] = out[j - 1] + (values[j] - out[j - 1]) * k; return out; }
  function rsi(values, p) {
    var out = new Array(values.length).fill(null); if (values.length <= p) return out;
    var g = 0, l = 0;
    for (var i = 1; i <= p; i++) { var d = values[i] - values[i - 1]; if (d >= 0) g += d; else l -= d; }
    var ag = g / p, al = l / p;
    out[p] = al === 0 ? (ag === 0 ? 50 : 100) : 100 - 100 / (1 + ag / al);
    for (var j = p + 1; j < values.length; j++) { var dd = values[j] - values[j - 1]; ag = (ag * (p - 1) + (dd > 0 ? dd : 0)) / p; al = (al * (p - 1) + (dd < 0 ? -dd : 0)) / p; out[j] = al === 0 ? (ag === 0 ? 50 : 100) : 100 - 100 / (1 + ag / al); }
    return out;
  }
  function kdj(candles, p) {
    var n = candles.length, K = new Array(n).fill(null), D = new Array(n).fill(null), J = new Array(n).fill(null), k = 50, d = 50;
    for (var i = 0; i < n; i++) {
      if (i < p - 1) continue;
      var hi = -Infinity, lo = Infinity;
      for (var j = i - p + 1; j <= i; j++) { if (candles[j].high > hi) hi = candles[j].high; if (candles[j].low < lo) lo = candles[j].low; }
      var rsv = hi > lo ? (candles[i].close - lo) / (hi - lo) * 100 : 50;
      k = (2 / 3) * k + (1 / 3) * rsv; d = (2 / 3) * d + (1 / 3) * k;
      K[i] = k; D[i] = d; J[i] = 3 * k - 2 * d;
    }
    return { K: K, D: D, J: J };
  }
  function boll(closes, p, mult) {
    var mid = sma(closes, p), upper = new Array(closes.length).fill(null), lower = new Array(closes.length).fill(null);
    for (var i = p - 1; i < closes.length; i++) {
      var m = mid[i], s = 0; for (var j = i - p + 1; j <= i; j++) { var d = closes[j] - m; s += d * d; }
      var sd = Math.sqrt(s / p); upper[i] = m + mult * sd; lower[i] = m - mult * sd;
    }
    return { mid: mid, upper: upper, lower: lower };
  }
  function atr(candles, p) {
    var n = candles.length, out = new Array(n).fill(null); if (n <= p) return out;
    var trs = []; for (var i = 1; i < n; i++) { var h = candles[i].high, l = candles[i].low, pc = candles[i - 1].close; trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc))); }
    var sum = 0; for (var j = 0; j < p; j++) sum += trs[j]; var a = sum / p; out[p] = a;
    for (var k = p; k < trs.length; k++) { a = (a * (p - 1) + trs[k]) / p; out[k + 1] = a; }
    return out;
  }
  function computeIndicators(candles) {
    var closes = candles.map(function (c) { return Number(c.close); });
    var highs = candles.map(function (c) { return Number(c.high); });
    var lows = candles.map(function (c) { return Number(c.low); });
    return { closes: closes, ema20: ema(closes, 20), ema60: ema(closes, 60), sma60: sma(closes, 60), boll: boll(closes, 20, 2), rsi: rsi(closes, 14), kdj: kdj(candles, 9), atr: atr(candles, 14), highs: highs, lows: lows };
  }

  // ---------- 外掛 DOM 骨架 ----------
  function ensureUI() {
    if (document.getElementById('tw-enhance-dock')) return;
    var dock = document.createElement('div'); dock.id = 'tw-enhance-dock';
    dock.innerHTML = '<button type="button" class="twe-dock-btn" data-panel="indicators">技術指標</button><button type="button" class="twe-dock-btn" data-panel="agent">AI 智能體</button><button type="button" class="twe-dock-btn" data-panel="alerts">警示</button><button type="button" class="twe-dock-btn" data-panel="paper">模擬交易</button><a class="twe-dock-btn twe-dock-link" href="/lw-lab.html" target="_blank" rel="noopener" aria-label="獨立圖表（另開新視窗）" title="獨立圖表：lightweight-charts 簡潔看盤模式（另開新視窗）">獨立圖表</a>';
    document.body.appendChild(dock);
    var panel = document.createElement('div'); panel.id = 'tw-enhance-panel'; panel.hidden = true; panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-modal', 'false'); panel.setAttribute('aria-label', '擴充功能面板'); document.body.appendChild(panel);
    var toasts = document.createElement('div'); toasts.id = 'tw-enhance-toasts'; toasts.setAttribute('aria-live', 'polite'); document.body.appendChild(toasts);
    panel.addEventListener('pointerdown', function () { state.paperPointer = true; });
    document.addEventListener('pointerup', function () { if (!state.paperPointer) return; state.paperPointer = false; if (state.paperPendingRefresh) { state.paperPendingRefresh = false; if (state.panel === 'paper') refreshPaper(true); } });
    dock.addEventListener('click', function (e) {
      var btn = e.target.closest ? e.target.closest('[data-panel]') : null; if (!btn) return;
      var name = btn.getAttribute('data-panel'); openPanel(state.panel === name ? null : name);
    });
    updateDock();
  }
  function updateDock() {
    var dock = document.getElementById('tw-enhance-dock'); if (!dock) return;
    Array.prototype.forEach.call(dock.querySelectorAll('button.twe-dock-btn[data-panel]'), function (b) { var active = b.getAttribute('data-panel') === state.panel; b.classList.toggle('twe-active', active); b.setAttribute('aria-pressed', active ? 'true' : 'false'); });
  }
  function openPanel(name) {
    state.panel = name; updateDock();
    var panel = document.getElementById('tw-enhance-panel'); if (!panel) return;
    if (!name) { panel.hidden = true; panel.innerHTML = ''; stopPaperTimer(); return; }
    panel.hidden = false; panel.scrollTop = 0;
    panel.setAttribute('aria-label', name === 'indicators' ? '技術指標' : name === 'agent' ? '圖表智能體' : name === 'alerts' ? '價格與指標警示' : '模擬交易');
    if (name === 'indicators') renderIndicatorsFrame();
    else if (name === 'alerts') { renderAlertsFrame(); refreshAlerts(true); }
    else if (name === 'paper') renderPaperFrame();
    else if (name === 'agent') renderAgentFrame();
  }
  function panelHead(title) { return '<div class="twe-head"><div class="twe-title">' + esc(title) + '</div><button type="button" class="twe-close" id="twe-close" aria-label="關閉">×</button></div>'; }
  function bindClose() { var b = document.getElementById('twe-close'); if (b) b.onclick = function () { openPanel(null); }; }
  function msg(id, text, kind) { var m = document.getElementById(id); if (!m) return; m.textContent = text || ''; m.className = 'twe-msg' + (kind ? ' twe-' + kind : ''); }

  // ================= 技術指標 =================
  function renderIndicatorsFrame() {
    var panel = document.getElementById('tw-enhance-panel'); if (!panel) return;
    var t = state.indToggles;
    function chip(id, label) { return '<label class="twe-chip"><input type="checkbox" data-ind="' + id + '"' + (t[id] ? ' checked' : '') + '>' + label + '</label>'; }
    panel.innerHTML = panelHead('技術指標') +
      '<div class="twe-ctx" id="twe-ind-ctx">' + esc(ctxLabel()) + '</div>' +
      '<div class="twe-row"><label class="twe-chip"><input type="checkbox" id="twe-red-up"' + (redUpEnabled() ? ' checked' : '') + '>台股紅漲綠跌（僅台股）</label><button type="button" class="twe-btn twe-small" id="twe-ind-refresh">重新計算</button></div>' +
      '<div class="twe-chips">' + chip('ema20', 'EMA 20') + chip('ema60', 'EMA 60') + chip('boll', 'BOLL(20,2)') + chip('rsi', 'RSI(14)') + chip('kdj', 'KDJ(9,3,3)') + chip('atr', 'ATR(14)') + '</div>' +
      '<canvas class="twe-canvas" id="twe-ind-main" height="190"></canvas>' +
      '<canvas class="twe-canvas" id="twe-ind-sub" height="118"></canvas>' +
      '<div id="twe-ind-stats"></div>' +
      '<div class="twe-msg" id="twe-ind-msg"></div>' +
      '<div class="twe-muted">指標以目前圖表週期的最近 300 根 K 線即時計算，僅供參考，不構成投資建議。</div>';
    bindClose();
    document.getElementById('twe-ind-refresh').onclick = function () { loadIndicators(); };
    document.getElementById('twe-red-up').onchange = function (e) { try { localStorage.setItem(LS.redUp, e.target.checked ? '1' : '0'); } catch (err) {} applyRedUp(); drawIndicators(); };
    Array.prototype.forEach.call(panel.querySelectorAll('[data-ind]'), function (cb) {
      cb.onchange = function () { state.indToggles[cb.getAttribute('data-ind')] = cb.checked; saveJson(LS.ind, state.indToggles); drawIndicators(); };
    });
    if (state.indicator && state.indicator.ctx && state.context && state.indicator.ctx.symbol === state.context.symbol && state.indicator.ctx.interval === state.context.interval) { renderIndicatorStats(); drawIndicators(); }
    else loadIndicators();
  }
  function updateIndCtx() { var e = document.getElementById('twe-ind-ctx'); if (e) e.textContent = ctxLabel(); }
  function loadIndicators() {
    if (!state.context) { msg('twe-ind-msg', '請先在上方選擇行情標的。', 'err'); renderIndicatorStats(); return; }
    var ctx = state.context, token = ++state.indToken;
    msg('twe-ind-msg', '計算中…', '');
    var q = '/api/candles?market=' + encodeURIComponent(ctx.market) + '&symbol=' + encodeURIComponent(ctx.symbol) + '&interval=' + encodeURIComponent(ctx.interval) + '&limit=300';
    api(q).then(function (data) {
      if (token !== state.indToken) return;
      var candles = (data.candles || []).filter(function (c) { return [c.open, c.high, c.low, c.close].every(Number.isFinite); });
      state.indicator = { ctx: { symbol: ctx.symbol, interval: ctx.interval, market: ctx.market }, candles: candles, computed: computeIndicators(candles), error: null };
      msg('twe-ind-msg', candles.length ? ('已載入 ' + candles.length + ' 根 K 線') : '此標的目前沒有可計算的 K 線。', candles.length ? 'ok' : 'err');
      renderIndicatorStats(); drawIndicators();
    }).catch(function (e) { if (token !== state.indToken) return; state.indicator = { ctx: ctx, error: e.message }; msg('twe-ind-msg', '載入失敗：' + e.message, 'err'); renderIndicatorStats(); });
  }
  function lastValid(arr) { for (var i = arr.length - 1; i >= 0; i--) if (arr[i] != null && Number.isFinite(arr[i])) return { v: arr[i], i: i }; return null; }
  function renderIndicatorStats() {
    var box = document.getElementById('twe-ind-stats'); if (!box) return;
    var ind = state.indicator;
    if (!ind || !ind.computed || !ind.candles.length) { box.innerHTML = '<div class="twe-muted">尚無指標數值。</div>'; return; }
    var c = ind.computed, n = c.closes.length - 1, close = c.closes[n];
    var e20 = lastValid(c.ema20), e60 = lastValid(c.ema60), s60 = lastValid(c.sma60);
    var r = lastValid(c.rsi), kk = lastValid(c.kdj.K), dd = lastValid(c.kdj.D), jj = lastValid(c.kdj.J);
    var a = lastValid(c.atr);
    var bu = lastValid(c.boll.upper), bl = lastValid(c.boll.lower), bm = lastValid(c.boll.mid);
    var prevK = c.kdj.K[n - 1], prevD = c.kdj.D[n - 1];
    var trend = (e20 && e60) ? (e20.v > e60.v ? '多頭排列' : '空頭排列') : '—';
    var rsiTag = r ? (r.v >= 70 ? '過熱' : r.v <= 30 ? '超賣' : '中性') : '—';
    var kdjTag = '—';
    if (kk && dd && prevK != null && prevD != null) kdjTag = (kk.v > dd.v && prevK <= prevD) ? '黃金交叉' : (kk.v < dd.v && prevK >= prevD) ? '死亡交叉' : (kk.v > dd.v ? 'K 在 D 上' : 'K 在 D 下');
    var bollTag = '—';
    if (bu && bl) bollTag = close > bu.v ? '突破上軌' : close < bl.v ? '跌破下軌' : (close > (bm ? bm.v : close) ? '上半軌' : '下半軌');
    box.innerHTML =
      '<div class="twe-stats">' +
      '<div class="twe-stat"><small>EMA 20</small><b>' + (e20 ? num(e20.v, 3) : '—') + '</b></div>' +
      '<div class="twe-stat"><small>EMA 60</small><b>' + (e60 ? num(e60.v, 3) : '—') + '</b></div>' +
      '<div class="twe-stat"><small>SMA 60</small><b>' + (s60 ? num(s60.v, 3) : '—') + '</b></div>' +
      '<div class="twe-stat"><small>均線排列</small><b>' + trend + '</b></div>' +
      '<div class="twe-stat"><small>RSI(14)</small><b>' + (r ? num(r.v, 1) : '—') + ' · ' + rsiTag + '</b></div>' +
      '<div class="twe-stat"><small>KDJ</small><b>' + (kk ? (num(kk.v, 1) + ' / ' + num(dd.v, 1) + ' / ' + num(jj.v, 1)) : '—') + '</b></div>' +
      '<div class="twe-stat"><small>KDJ 訊號</small><b>' + kdjTag + '</b></div>' +
      '<div class="twe-stat"><small>BOLL 上／下軌</small><b>' + (bu ? (num(bu.v, 2) + ' / ' + num(bl.v, 2)) : '—') + '</b></div>' +
      '<div class="twe-stat"><small>BOLL 位置</small><b>' + bollTag + '</b></div>' +
      '<div class="twe-stat"><small>ATR(14)</small><b>' + (a ? (num(a.v, 3) + ' (' + num(a.v / close * 100, 2) + '%)') : '—') + '</b></div>' +
      '</div>';
  }
  function setupCanvas(cv, h) {
    var w = Math.max(240, cv.clientWidth || 380), dpr = window.devicePixelRatio || 1;
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); cv.style.height = h + 'px';
    var g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
    return { g: g, w: w, h: h };
  }
  function drawLine(g, arr, x0, x1, y, color, width, dash, xMap) {
    g.save(); g.strokeStyle = color; g.lineWidth = width || 1.2; if (dash) g.setLineDash(dash); g.beginPath(); var started = false;
    for (var i = x0; i <= x1; i++) { var v = arr[i]; if (v == null || !Number.isFinite(v)) { started = false; continue; } var px = xMap ? xMap(i) : 0, py = y(v); if (!started) { g.moveTo(px, py); started = true; } else g.lineTo(px, py); }
    g.stroke(); g.restore();
  }
  function drawIndicators() {
    var ind = state.indicator; if (!ind || !ind.candles || !ind.candles.length) return;
    var mainCv = document.getElementById('twe-ind-main'), subCv = document.getElementById('twe-ind-sub'); if (!mainCv || !subCv) return;
    var candles = ind.candles, c = ind.computed, n = candles.length;
    var N = Math.min(n, 90), start = n - N, t = state.indToggles, cols = marketColors();
    var m = setupCanvas(mainCv, 190), g = m.g, W = m.w, H = m.h;
    var padL = 6, padR = 52, padT = 8, padB = 8, plotW = W - padL - padR, plotH = H - padT - padB;
    var lo = Infinity, hi = -Infinity;
    for (var i = start; i < n; i++) { lo = Math.min(lo, candles[i].low); hi = Math.max(hi, candles[i].high); if (t.boll) { if (c.boll.upper[i] != null) hi = Math.max(hi, c.boll.upper[i]); if (c.boll.lower[i] != null) lo = Math.min(lo, c.boll.lower[i]); } }
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) return; var span = hi - lo || 1; lo -= span * 0.05; hi += span * 0.05;
    var yP = function (v) { return padT + (hi - v) / (hi - lo) * plotH; };
    var step = plotW / N, xAt = function (i) { return padL + (i - start) * step + step / 2; };
    g.strokeStyle = 'rgba(140,160,190,.2)'; g.lineWidth = 1;
    for (var h = 0; h <= 4; h++) { var yy = padT + plotH * h / 4; g.beginPath(); g.moveTo(padL, yy); g.lineTo(W - padR, yy); g.stroke(); }
    g.fillStyle = 'rgba(170,185,205,.85)'; g.font = '10px system-ui, sans-serif'; g.textAlign = 'left';
    g.fillText(num(hi, 2), W - padR + 4, padT + 8); g.fillText(num((hi + lo) / 2, 2), W - padR + 4, padT + plotH / 2); g.fillText(num(lo, 2), W - padR + 4, H - 4);
    var bw = Math.max(1.5, step * 0.62);
    for (var k = start; k < n; k++) {
      var cd = candles[k], up = cd.close >= cd.open, col = up ? cols.up : cols.down, x = xAt(k);
      g.strokeStyle = col; g.fillStyle = col; g.lineWidth = 1;
      g.beginPath(); g.moveTo(x, yP(cd.high)); g.lineTo(x, yP(cd.low)); g.stroke();
      var yo = yP(cd.open), ycl = yP(cd.close), top = Math.min(yo, ycl), bh = Math.max(1, Math.abs(ycl - yo));
      g.fillRect(x - bw / 2, top, bw, bh);
    }
    if (t.boll) {
      drawLine(g, c.boll.upper, start, n - 1, yP, 'rgba(167,139,250,.85)', 1.1, [4, 3], xAt);
      drawLine(g, c.boll.mid, start, n - 1, yP, 'rgba(167,139,250,.55)', 1, null, xAt);
      drawLine(g, c.boll.lower, start, n - 1, yP, 'rgba(167,139,250,.85)', 1.1, [4, 3], xAt);
    }
    if (t.ema20) drawLine(g, c.ema20, start, n - 1, yP, '#f0a63a', 1.4, null, xAt);
    if (t.ema60) drawLine(g, c.ema60, start, n - 1, yP, '#4f8cff', 1.4, null, xAt);
    var s = setupCanvas(subCv, 118), sg = s.g, SW = s.w, SH = s.h;
    sg.strokeStyle = 'rgba(140,160,190,.2)'; sg.lineWidth = 1;
    for (var g2 = 0; g2 <= 2; g2++) { var gy = 8 + (SH - 16) * g2 / 2; sg.beginPath(); sg.moveTo(padL, gy); sg.lineTo(SW - padR, gy); sg.stroke(); }
    var yO = function (v) { return 8 + (100 - Math.max(0, Math.min(100, v))) / 100 * (SH - 16); };
    sg.fillStyle = 'rgba(170,185,205,.85)'; sg.font = '10px system-ui, sans-serif'; sg.textAlign = 'left';
    if (t.rsi) { sg.fillText('RSI 70/30', padL + 2, 14); drawLine(sg, c.rsi, start, n - 1, yO, '#35c3d6', 1.4, null, xAt); sg.save(); sg.setLineDash([3, 3]); sg.strokeStyle = 'rgba(140,160,190,.45)'; sg.beginPath(); sg.moveTo(padL, yO(70)); sg.lineTo(SW - padR, yO(70)); sg.moveTo(padL, yO(30)); sg.lineTo(SW - padR, yO(30)); sg.stroke(); sg.restore(); }
    if (t.kdj) { drawLine(sg, c.kdj.K, start, n - 1, yO, '#ffb454', 1.3, null, xAt); drawLine(sg, c.kdj.D, start, n - 1, yO, '#4f8cff', 1.3, null, xAt); drawLine(sg, c.kdj.J, start, n - 1, yO, '#c07bff', 1.1, null, xAt); sg.fillText('KDJ', SW - padR + 4, 14); }
    sg.fillStyle = 'rgba(170,185,205,.85)'; sg.textAlign = 'left';
    sg.fillText('100', SW - padR + 4, 14); sg.fillText('50', SW - padR + 4, SH / 2 + 3); sg.fillText('0', SW - padR + 4, SH - 4);
  }

  // ================= 警示 =================
  function reportAlertPollError(e) {
    var text = e && e.message ? e.message : '無法連線本機服務';
    if (state.alertPollError === text) return;
    state.alertPollError = text;
    if (state.panel === 'alerts') msg('twe-a-msg', '警示輪詢失敗：' + text, 'err');
    else toast('警示輪詢失敗：' + text);
  }
  function initAlertPolling() {
    if (state.alertTimer) return;
    api('/api/alerts').then(function (data) {
      state.alerts = data;
      if (state.lastSeq == null) state.lastSeq = data.lastSeq || 0;
      state.alertPollError = null;
      if (state.panel === 'alerts') renderAlertsBody();
    }).catch(reportAlertPollError);
    state.alertTimer = setInterval(pollAlertEvents, 6000);
  }
  function pollAlertEvents() {
    if (state.alertBusy) return; state.alertBusy = true;
    api('/api/alerts/events?after=' + encodeURIComponent(state.lastSeq == null ? 0 : state.lastSeq)).then(function (data) {
      if (state.lastSeq == null) { state.lastSeq = data.lastSeq || 0; state.alertBusy = false; return; }
      if (data.lastSeq != null && data.lastSeq < state.lastSeq) { state.lastSeq = data.lastSeq; state.alertBusy = false; return; }
      state.alertPollError = null;
      (data.events || []).forEach(notifyAlertEvent);
      if (data.lastSeq != null) state.lastSeq = Math.max(state.lastSeq || 0, data.lastSeq);
      if (data.events && data.events.length && state.panel === 'alerts') refreshAlerts(false);
    }).catch(reportAlertPollError).then(function () { state.alertBusy = false; });
  }
  // 警示音效（3.11.29）：警示觸發時除了 toast 與桌面通知，再響一聲提示音。
  // 音效檔是本專案自行合成的三音提示音（public/alert-audio/alert.mp3），不依賴外部素材。
  var alertSoundEl = null;
  function alertSoundEnabled() { try { return localStorage.getItem(LS.alertSound) !== 'off'; } catch (e) { return true; } }
  function alertSoundElement() {
    if (alertSoundEl) return alertSoundEl;
    try {
      alertSoundEl = new Audio('/alert-audio/alert.mp3');
      alertSoundEl.preload = 'auto';
      alertSoundEl.volume = 0.6;
    } catch (e) { alertSoundEl = null; }
    return alertSoundEl;
  }
  function playAlertSound() {
    if (!alertSoundEnabled()) return;
    try {
      var el = alertSoundElement(); if (!el) return;
      el.currentTime = 0;
      var p = el.play();
      if (p && typeof p.catch === 'function') p.catch(function () {});
    } catch (e) {}
  }
  // 瀏覽器的自動播放政策：使用者第一次互動時先無聲播放一次，之後警示才能出聲。
  function unlockAlertSound() {
    try {
      var el = alertSoundElement(); if (!el) return;
      var keep = el.volume;
      el.volume = 0;
      var p = el.play();
      if (p && typeof p.catch === 'function') p.catch(function () {});
      setTimeout(function () { try { el.pause(); el.currentTime = 0; el.volume = keep; } catch (e) {} }, 90);
    } catch (e) {}
  }
  function toggleAlertSound() {
    var on = !alertSoundEnabled();
    try { localStorage.setItem(LS.alertSound, on ? 'on' : 'off'); } catch (e) {}
    updateNotifyState();
    if (on) { try { playAlertSound(); } catch (e) {} toast('警示音效已開啟'); }
    else toast('警示音效已關閉');
  }
  function notifyAlertEvent(ev) {
    try { playAlertSound(); } catch (e) {}
    toast(ev.message || ('警示觸發：' + ev.alertName));
    try {
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        var n = new Notification('趨勢交易分析工具 · 警示', { body: ev.message || ev.alertName, tag: 'twe-alert-' + ev.id });
        n.onclick = function () { try { window.focus(); } catch (e) {} if (state.panel !== 'alerts') openPanel('alerts'); };
      }
    } catch (e) {}
  }
  function renderAlertsFrame() {
    var panel = document.getElementById('tw-enhance-panel'); if (!panel) return;
    panel.innerHTML = panelHead('價格／指標警示') +
      '<div class="twe-ctx" id="twe-alert-ctx">目前圖表：<b>' + esc(ctxLabel()) + '</b></div>' +
      '<div class="twe-section-title">新增警示</div>' +
      '<div class="twe-row">' +
      '<label class="twe-field"><span>左側運算元</span><select class="twe-select" id="twe-a-ltype"><option value="price">價格</option><option value="rsi">RSI</option><option value="ema">EMA</option><option value="sma">SMA</option></select></label>' +
      '<label class="twe-field" id="twe-a-lperiod-wrap" style="display:none"><span>左側週期</span><input class="twe-input" id="twe-a-lperiod" type="number" min="2" max="200" value="20"></label>' +
      '<label class="twe-field"><span>條件</span><select class="twe-select" id="twe-a-op"><option value="cross_above">上穿</option><option value="cross_below">下穿</option><option value="greater">大於（由下轉上）</option><option value="less">小於（由上轉下）</option></select></label>' +
      '<label class="twe-field"><span>右側運算元</span><select class="twe-select" id="twe-a-rtype"><option value="value">數值</option><option value="rsi">RSI</option><option value="ema">EMA</option><option value="sma">SMA</option></select></label>' +
      '<label class="twe-field" id="twe-a-rvalue-wrap"><span>數值</span><input class="twe-input" id="twe-a-rvalue" type="number" step="any" placeholder="例如 100"></label>' +
      '<label class="twe-field" id="twe-a-rperiod-wrap" style="display:none"><span>右側週期</span><input class="twe-input" id="twe-a-rperiod" type="number" min="2" max="200" value="20"></label>' +
      '</div>' +
      '<div class="twe-row"><label class="twe-field"><span>K 線週期</span><select class="twe-select" id="twe-a-interval"><option>1m</option><option>5m</option><option>15m</option><option>30m</option><option>1h</option><option>4h</option><option>1d</option><option>1w</option><option>1M</option></select></label>' +
      '<label class="twe-field" style="flex:2 1 140px"><span>名稱（選填）</span><input class="twe-input" id="twe-a-name" type="text" maxlength="60" placeholder="例如 突破前高"></label>' +
      '<button type="button" class="twe-btn twe-primary" id="twe-a-create" style="align-self:flex-end">建立警示</button></div>' +
      '<div class="twe-section" style="border:0;padding:8px 0 4px">' +
      '<div class="twe-section-title">把畫線轉成警示</div>' +
      '<div class="twe-muted" id="twe-a-draw-info" style="margin:2px 0 6px"></div>' +
      '<div class="twe-row"><label class="twe-field" style="flex:2 1 180px"><span>畫線</span><select class="twe-select" id="twe-a-draw-sel"></select></label>' +
      '<button type="button" class="twe-btn" id="twe-a-draw-above">上穿</button>' +
      '<button type="button" class="twe-btn" id="twe-a-draw-below">下穿</button></div>' +
      '<div class="twe-muted" style="margin:2px 0 6px">也可在主圖表或獨立圖表把游標壓在線上按右鍵，用「畫線轉價格警示」直接建立。</div>' +
      '<div class="twe-msg" id="twe-a-msg"></div>' +
      '<div class="twe-section-title">通知設定 <button type="button" class="twe-btn twe-small" id="twe-notify-perm">啟用桌面通知</button> <button type="button" class="twe-btn twe-small" id="twe-sound-toggle" aria-pressed="true">警示音效：開</button></div>' +
      '<div class="twe-muted" id="twe-notify-state"></div>' +
      '<details class="twe-section" style="border:0;padding-top:4px"><summary style="cursor:pointer;font-weight:600">Telegram 推播設定（選填）</summary>' +
      '<div class="twe-row" style="margin-top:8px"><label class="twe-field" style="flex:2 1 180px"><span>Bot Token</span><input class="twe-input" id="twe-tg-token" type="password" autocomplete="off" placeholder="123456:ABC…"></label>' +
      '<label class="twe-field"><span>Chat ID</span><input class="twe-input" id="twe-tg-chat" type="text" placeholder="-100…"></label></div>' +
      '<div class="twe-row"><button type="button" class="twe-btn twe-small" id="twe-tg-save">儲存</button><button type="button" class="twe-btn twe-small" id="twe-tg-test">傳送測試</button><button type="button" class="twe-btn twe-small twe-danger" id="twe-tg-clear">清除 Token</button></div>' +
      '<div class="twe-msg" id="twe-tg-msg"></div></details>' +
      '<div class="twe-section"><div class="twe-section-title">我的警示 <span class="twe-muted" id="twe-a-count"></span></div><div class="twe-list" id="twe-a-list"></div></div>' +
      '<div class="twe-section"><div class="twe-section-title"><span>最近觸發 <span class="twe-muted" id="twe-a-event-count"></span></span> <button type="button" class="twe-btn twe-small twe-danger" id="twe-a-clear-events">清除紀錄</button></div><div class="twe-list" id="twe-a-events"></div></div>';
    bindClose();
    var ltype = document.getElementById('twe-a-ltype'), rtype = document.getElementById('twe-a-rtype');
    function syncForm() {
      document.getElementById('twe-a-lperiod-wrap').style.display = ltype.value === 'price' ? 'none' : '';
      document.getElementById('twe-a-rvalue-wrap').style.display = rtype.value === 'value' ? '' : 'none';
      document.getElementById('twe-a-rperiod-wrap').style.display = rtype.value === 'value' ? 'none' : '';
    }
    ltype.onchange = syncForm; rtype.onchange = syncForm; syncForm();
    if (state.context) { var iv = document.getElementById('twe-a-interval'); if (iv) iv.value = state.context.interval; }
    document.getElementById('twe-a-create').onclick = createAlertFromForm;
    var drawAbove = document.getElementById('twe-a-draw-above'), drawBelow = document.getElementById('twe-a-draw-below');
    if (drawAbove) drawAbove.onclick = function () { drawAlertFromPicker('cross_above'); };
    if (drawBelow) drawBelow.onclick = function () { drawAlertFromPicker('cross_below'); };
    document.getElementById('twe-notify-perm').onclick = requestNotifyPermission;
    var soundBtn = document.getElementById('twe-sound-toggle');
    if (soundBtn) soundBtn.onclick = toggleAlertSound;
    document.getElementById('twe-tg-save').onclick = saveTelegram;
    document.getElementById('twe-tg-test').onclick = testTelegram;
    document.getElementById('twe-tg-clear').onclick = clearTelegram;
    var clearEventsBtn = document.getElementById('twe-a-clear-events');
    if (clearEventsBtn) clearEventsBtn.onclick = clearAlertEvents;
    updateNotifyState();
    if (state.alerts) renderAlertsBody();
  }
  function updateNotifyState() {
    var s = document.getElementById('twe-sound-toggle');
    if (s) { var on = alertSoundEnabled(); s.textContent = on ? '警示音效：開' : '警示音效：關'; s.setAttribute('aria-pressed', on ? 'true' : 'false'); }
    var e = document.getElementById('twe-notify-state'); if (!e) return;
    if (typeof Notification === 'undefined') { e.textContent = '此瀏覽器不支援桌面通知。'; return; }
    var p = Notification.permission;
    e.textContent = '桌面通知權限：' + (p === 'granted' ? '已允許（網頁保持開啟時觸發）' : p === 'denied' ? '已封鎖（請在瀏覽器網站設定允許）' : '尚未允許');
  }
  function requestNotifyPermission() {
    if (typeof Notification === 'undefined') return;
    Notification.requestPermission().then(function () { updateNotifyState(); }).catch(function () {});
  }
  function refreshAlerts(render) {
    api('/api/alerts').then(function (data) {
      state.alerts = data;
      if (state.lastSeq == null) state.lastSeq = data.lastSeq || 0;
      if (render || state.panel === 'alerts') renderAlertsBody();
    }).catch(function (e) { msg('twe-a-msg', '載入警示失敗：' + e.message, 'err'); });
  }
  function renderAlertsBody() {
    if (state.panel !== 'alerts' || !state.alerts) return;
    var data = state.alerts, box = document.getElementById('twe-a-list'); if (!box) return;
    document.getElementById('twe-a-count').textContent = (data.alerts || []).length + ' 筆';
    renderDrawAlertPicker();
    if (!data.alerts || !data.alerts.length) box.innerHTML = '<div class="twe-muted">尚未建立警示。可設定例如「價格 上穿 EMA(20)」或「RSI 上穿 70」。</div>';
    else box.innerHTML = data.alerts.map(function (a) {
      function side(s) { if (!s) return '—'; if (s.type === 'value') return num(s.value, 4); if (s.type === 'price') return '價格'; return String(s.type).toUpperCase() + '(' + s.period + ')'; }
      var opLabel = { cross_above: '上穿', cross_below: '下穿', greater: '大於（轉折）', less: '小於（轉折）' }[a.op] || a.op;
      // 畫線警示（3.11.16）：獨立圖表畫的線轉成的警示，條件欄顯示線的種類與參考價
      var drawingKind = (a.kind === 'horizontal' || a.kind === 'trendline' || a.kind === 'ray') ? a.kind : null;
      var cond = drawingKind
        ? ({ horizontal: '水平線', trendline: '趨勢線', ray: '射線' }[drawingKind] + ' ' + num(a.geometry && a.geometry.p1, 4) + ' ' + opLabel)
        : (side(a.left) + ' ' + opLabel + ' ' + side(a.right));
      return '<div class="twe-card" data-alert="' + esc(a.id) + '">' +
        '<div class="twe-card-head"><span class="twe-card-title">' + esc(a.name) + '</span>' +
        '<span class="twe-inputs-inline"><label class="twe-muted"><input type="checkbox" data-alert-toggle="' + esc(a.id) + '"' + (a.enabled ? ' checked' : '') + '> 啟用</label><button type="button" class="twe-btn twe-small twe-danger" data-alert-del="' + esc(a.id) + '">刪除</button></span></div>' +
        '<div class="twe-card-sub">' + esc(a.symbol) + ' · ' + esc(a.interval) + ' · ' + esc(cond) + '</div>' +
        (a.lastTriggeredAt ? '<div class="twe-card-sub">上次觸發：' + esc(new Date(a.lastTriggeredAt).toLocaleString('zh-TW', { hour12: false })) + '</div>' : '') +
        (a.lastError ? '<div class="twe-card-sub" style="color:#ffb454">檢查錯誤：' + esc(a.lastError) + '</div>' : '') +
        '</div>';
    }).join('');
    box.onclick = function (e) {
      var delBtn = e.target.closest ? e.target.closest('[data-alert-del]') : null;
      if (delBtn) {
        if (delBtn.getAttribute('data-armed') !== '1') { delBtn.setAttribute('data-armed', '1'); delBtn.textContent = '確認刪除'; setTimeout(function () { if (delBtn.parentNode) { delBtn.removeAttribute('data-armed'); delBtn.textContent = '刪除'; } }, 3500); return; }
        var id = delBtn.getAttribute('data-alert-del');
        api('/api/alerts?id=' + encodeURIComponent(id), { method: 'DELETE' }).then(function () { toast('已刪除警示'); refreshAlerts(false); }).catch(function (err) { msg('twe-a-msg', err.message, 'err'); });
      }
    };
    box.onchange = function (e) {
      var cb = e.target.closest ? e.target.closest('[data-alert-toggle]') : null; if (!cb) return;
      api('/api/alerts', { method: 'PATCH', body: { id: cb.getAttribute('data-alert-toggle'), enabled: cb.checked } }).then(function () { refreshAlerts(false); }).catch(function (err) { msg('twe-a-msg', err.message, 'err'); });
    };
    var evBox = document.getElementById('twe-a-events');
    if (evBox) {
      var evs = data.events || [];
      evBox.innerHTML = evs.length ? evs.slice(0, 20).map(function (ev) {
        return '<div class="twe-card"><div class="twe-card-sub">' + esc(ev.symbol) + ' · ' + esc(ev.interval) + ' · ' + esc(new Date(ev.at).toLocaleString('zh-TW', { hour12: false })) + (ev.telegram ? ' · Telegram：' + esc(ev.telegram) : '') + '</div><div>' + esc(ev.message) + '</div></div>';
      }).join('') : '<div class="twe-muted">尚無觸發紀錄。</div>';
      // 筆數要誠實：畫面只顯示最近 20 筆，儲存欄位可能有更多，兩者都要寫出來。
      var evCount = document.getElementById('twe-a-event-count');
      if (evCount) evCount.textContent = evs.length ? (evs.length > 20 ? ('最近 20 筆／共 ' + evs.length + ' 筆') : (evs.length + ' 筆')) : '';
      var evClear = document.getElementById('twe-a-clear-events');
      if (evClear) {
        evClear.disabled = !evs.length;
        if (!evs.length && evClear.getAttribute('data-armed')) { evClear.removeAttribute('data-armed'); evClear.textContent = '清除紀錄'; }
      }
    }
    var notify = data.notify || {};
    var tokenInput = document.getElementById('twe-tg-token'), chatInput = document.getElementById('twe-tg-chat');
    if (tokenInput) tokenInput.placeholder = notify.hasToken ? ('已儲存 ' + notify.tokenMasked + '（留空表示不變更）') : '123456:ABC…';
    if (chatInput && document.activeElement !== chatInput && !chatInput.value) chatInput.placeholder = notify.telegramChatId || '-100…';
  }
  // 清除「最近觸發」紀錄（3.11.31）：兩段式確認，避免誤按就把全部觸發紀錄清掉。
  function clearAlertEvents() {
    var btn = document.getElementById('twe-a-clear-events');
    if (!btn) return;
    if (btn.getAttribute('data-armed') !== '1') {
      btn.setAttribute('data-armed', '1');
      btn.textContent = '確認清除全部';
      setTimeout(function () {
        if (!btn.parentNode) return;
        btn.removeAttribute('data-armed');
        btn.textContent = '清除紀錄';
      }, 3500);
      return;
    }
    btn.disabled = true;
    api('/api/alerts/events', { method: 'DELETE' }).then(function (res) {
      var n = res && res.cleared;
      toast(n ? ('已清除 ' + n + ' 筆觸發紀錄') : '沒有可清除的觸發紀錄');
      if (btn.parentNode) { btn.removeAttribute('data-armed'); btn.textContent = '清除紀錄'; btn.disabled = false; }
      refreshAlerts(false);
    }).catch(function (err) {
      if (btn.parentNode) btn.disabled = false;
      msg('twe-a-msg', '清除觸發紀錄失敗：' + err.message, 'err');
    });
  }
  function createAlertFromForm() {
    if (!state.context) { msg('twe-a-msg', '請先選擇行情標的。', 'err'); return; }
    var lt = document.getElementById('twe-a-ltype').value, rt = document.getElementById('twe-a-rtype').value;
    var left = { type: lt };
    if (lt !== 'price') {
      var lp = Number(document.getElementById('twe-a-lperiod').value);
      if (!Number.isInteger(lp) || lp < 2 || lp > 200) { msg('twe-a-msg', '左側指標週期須為 2–200 的整數。', 'err'); return; }
      left.period = lp;
    }
    var right;
    if (rt === 'value') {
      var rawVal = document.getElementById('twe-a-rvalue').value.trim();
      if (rawVal === '' || !Number.isFinite(Number(rawVal))) { msg('twe-a-msg', '請輸入有效的比較數值。', 'err'); return; }
      right = { type: 'value', value: Number(rawVal) };
    } else {
      var rp = Number(document.getElementById('twe-a-rperiod').value);
      if (!Number.isInteger(rp) || rp < 2 || rp > 200) { msg('twe-a-msg', '右側指標週期須為 2–200 的整數。', 'err'); return; }
      right = { type: rt, period: rp };
    }
    var btn = document.getElementById('twe-a-create'); if (btn && btn.disabled) return; if (btn) btn.disabled = true;
    var body = { market: state.context.market, symbol: state.context.symbol, interval: document.getElementById('twe-a-interval').value, left: left, op: document.getElementById('twe-a-op').value, right: right, name: document.getElementById('twe-a-name').value.trim() };
    msg('twe-a-msg', '建立中…', '');
    api('/api/alerts', { method: 'POST', body: body }).then(function (res) {
      if (!res || !res.alert) throw new Error('伺服器回應格式無效');
      msg('twe-a-msg', '已建立警示：' + (res.alert.name || ''), 'ok');
      toast('已建立警示：' + (res.alert.name || ''));
      document.getElementById('twe-a-name').value = '';
      refreshAlerts(false);
    }).catch(function (e) { msg('twe-a-msg', '建立失敗：' + e.message, 'err'); }).then(function () { if (btn) btn.disabled = false; });
  }
  function saveTelegram() {
    var token = document.getElementById('twe-tg-token').value.trim(), chat = document.getElementById('twe-tg-chat').value.trim();
    var body = {}; if (token) body.telegramToken = token; if (chat) body.telegramChatId = chat;
    msg('twe-tg-msg', '儲存中…', '');
    api('/api/notify/settings', { method: 'POST', body: body }).then(function () {
      document.getElementById('twe-tg-token').value = '';
      msg('twe-tg-msg', '已儲存設定。', 'ok');
      refreshAlerts(false);
    }).catch(function (e) { msg('twe-tg-msg', '儲存失敗：' + e.message, 'err'); });
  }
  function testTelegram() {
    msg('twe-tg-msg', '傳送測試訊息中…', '');
    api('/api/notify/test', { method: 'POST', body: {} }).then(function (res) {
      if (res.ok) msg('twe-tg-msg', '測試訊息已送出。', 'ok'); else msg('twe-tg-msg', '測試失敗：' + (res.error || '未知錯誤'), 'err');
    }).catch(function (e) { msg('twe-tg-msg', '測試失敗：' + e.message, 'err'); });
  }
  function clearTelegram() {
    api('/api/notify/settings', { method: 'POST', body: { clearToken: true } }).then(function () {
      msg('twe-tg-msg', '已清除 Token。', 'ok'); refreshAlerts(false);
    }).catch(function (e) { msg('twe-tg-msg', '清除失敗：' + e.message, 'err'); });
  }

  // ================= 模擬交易 =================
  // 推薦交易所（真實交易開戶；連結與智圖一致，含推薦碼）
  var PAPER_EXCHANGES = [
    { id: 'binance', name: '幣安 Binance', url: 'https://www.binance.com/en/register?ref=RA1H0KB2&registerChannel=user_center' },
    { id: 'pionex', name: 'Pionex 派網', url: 'https://accounts.pionex.com/zh-TW/signUp?r=0y6ySFSJUJe' },
    { id: 'mitrade', name: 'Mitrade', url: 'https://i.miactivitys.com/zephyr/invitations-landing?activityId=invite_Q4_500&inviteCode=VX3SU&shareType=line&position=invite_v2_footer&campaign=invitation&t=1797802004785', note: 'CFD 差價合約' }
  ];
  function paperExchangeLinksHtml() {
    return PAPER_EXCHANGES.map(function (ex) {
      var title = '到' + ex.name + '開戶' + (ex.note ? '（' + ex.note + '，會開啟新分頁）' : '（會開啟新分頁）');
      return '<a class="twe-live-link" href="' + esc(ex.url) + '" target="_blank" rel="noopener noreferrer" data-exchange="' + esc(ex.id) + '" title="' + esc(title) + '">' +
        '<span class="twe-live-name">' + esc(ex.name) + '</span>' +
        (ex.note ? '<span class="twe-live-note">' + esc(ex.note) + '</span>' : '') +
        '<span class="twe-live-arrow" aria-hidden="true">↗</span></a>';
    }).join('');
  }
  function setHtml(el, html) { if (el && el.__tweHtml !== html) { el.innerHTML = html; el.__tweHtml = html; } }
  function renderPaperFrame() {
    var panel = document.getElementById('tw-enhance-panel'); if (!panel) return;
    panel.innerHTML = panelHead('模擬交易（Paper Trading）') +
      '<div class="twe-ctx" id="twe-paper-ctx">' + esc(ctxLabel()) + '</div>' +
      '<div class="twe-muted" style="margin-bottom:8px">全額現金、無槓桿，所有成交僅在本機模擬，不會送出任何真實委託。</div>' +
      '<div class="twe-section" id="twe-paper-exchanges" style="margin-top:0;padding-top:0;border-top:0">' +
      '<div class="twe-section-title">推薦交易所 <span class="twe-muted">真實交易開戶</span></div>' +
      '<div class="twe-muted" style="margin-bottom:6px">想用真實資金下單？選一間交易所開戶（連結含推薦碼，會開啟新分頁；不影響本機模擬交易）。</div>' +
      '<div class="twe-live-links">' + paperExchangeLinksHtml() + '</div></div>' +
      '<div id="twe-paper-summary"></div>' +
      '<canvas class="twe-canvas" id="twe-paper-equity" height="72" style="display:none"></canvas>' +
      '<div class="twe-section"><div class="twe-section-title">下單</div>' +
      '<div class="twe-row">' +
      '<label class="twe-field"><span>方向</span><select class="twe-select" id="twe-p-side"><option value="long">做多</option><option value="short">做空</option></select></label>' +
      '<label class="twe-field"><span>類型</span><select class="twe-select" id="twe-p-type"><option value="market">市價</option><option value="limit">限價</option></select></label>' +
      '<label class="twe-field"><span>數量</span><input class="twe-input" id="twe-p-qty" type="number" min="0" step="any" value="1"></label>' +
      '<label class="twe-field" id="twe-p-limit-wrap" style="display:none"><span>限價</span><input class="twe-input" id="twe-p-limit" type="number" min="0" step="any" placeholder="限價"></label>' +
      '</div><div class="twe-row">' +
      '<label class="twe-field"><span>停損（選填）</span><input class="twe-input" id="twe-p-sl" type="number" min="0" step="any" placeholder="停損價"></label>' +
      '<label class="twe-field"><span>停利（選填）</span><input class="twe-input" id="twe-p-tp" type="number" min="0" step="any" placeholder="停利價"></label>' +
      '<button type="button" class="twe-btn twe-primary" id="twe-p-submit" style="align-self:flex-end">送出模擬單</button></div>' +
      '<div class="twe-msg" id="twe-p-msg"></div></div>' +
      '<div class="twe-section"><div class="twe-section-title">持倉 <span class="twe-muted" id="twe-p-pos-count"></span></div><div id="twe-p-edit"></div><div class="twe-list" id="twe-p-positions"></div></div>' +
      '<div class="twe-section"><div class="twe-section-title">委託</div><div class="twe-list" id="twe-p-orders"></div></div>' +
      '<div class="twe-section"><div class="twe-section-title">近期成交</div><div class="twe-list" id="twe-p-trades"></div></div>' +
      '<div class="twe-section" id="twe-q-section"><div class="twe-section-title">策略回測 <span class="twe-muted">誠實回測・luck bar・試驗紀錄</span></div>' +
      '<div class="twe-muted" style="margin-bottom:6px">使用目前圖表標的與週期，抓最多 1000 根 K 線；訊號在下一根才生效（不偷看未來）、換倉扣手續費、僅最後考試段計分。每執行一次都會寫入試驗紀錄並抬高下一次門檻。</div>' +
      '<div class="twe-row">' +
      '<label class="twe-field"><span>策略</span><select class="twe-select" id="twe-q-rule"></select></label>' +
      '<label class="twe-field"><span>手續費（bps／邊）</span><input class="twe-input" id="twe-q-fee" type="number" min="0" max="200" step="1" value="10"></label>' +
      '<label class="twe-field"><span>最少交易數</span><input class="twe-input" id="twe-q-min" type="number" min="1" step="1" value="100"></label>' +
      '<label class="twe-field"><span>考試段（%）</span><input class="twe-input" id="twe-q-exam" type="number" min="10" max="50" step="5" value="30"></label>' +
      '<button type="button" class="twe-btn twe-primary" id="twe-q-run" style="align-self:flex-end">執行回測</button></div>' +
      '<div class="twe-msg" id="twe-q-msg"></div><div id="twe-q-result"></div>' +
      '<div class="twe-muted" id="twe-q-trials" style="margin-top:6px">試驗紀錄載入中…</div></div>' +
      '<div class="twe-section" id="twe-q2-section"><div class="twe-section-title">復盤與晉升 <span class="twe-muted">autopsy／champion vs challenger</span></div>' +
      '<div class="twe-row">' +
      '<label class="twe-field"><span>復盤日期</span><input class="twe-input" id="twe-q-date" type="date"></label>' +
      '<button type="button" class="twe-btn" id="twe-q-autopsy" style="align-self:flex-end">產生當日復盤</button></div>' +
      '<div class="twe-row">' +
      '<label class="twe-field"><span>冠軍策略</span><select class="twe-select" id="twe-q-champ"></select></label>' +
      '<label class="twe-field"><span>挑戰者策略</span><select class="twe-select" id="twe-q-chall"></select></label>' +
      '<button type="button" class="twe-btn" id="twe-q-promote" style="align-self:flex-end">晉升檢查（三關）</button></div>' +
      '<div class="twe-msg" id="twe-q2-msg"></div><pre class="twe-report" id="twe-q-report" style="display:none"></pre></div>' +
      '<div class="twe-section"><div class="twe-section-title">帳戶重置</div><div class="twe-row"><label class="twe-field"><span>初始本金</span><input class="twe-input" id="twe-p-initial" type="number" min="1000" step="1000" value="100000"></label><button type="button" class="twe-btn twe-danger" id="twe-p-reset" style="align-self:flex-end">重設模擬帳戶</button></div><div class="twe-msg" id="twe-p-reset-msg"></div></div>';
    bindClose();
    var typeSel = document.getElementById('twe-p-type');
    typeSel.onchange = function () { document.getElementById('twe-p-limit-wrap').style.display = typeSel.value === 'limit' ? '' : 'none'; };
    document.getElementById('twe-p-submit').onclick = submitPaperOrder;
    var resetBtn = document.getElementById('twe-p-reset');
    resetBtn.onclick = function () {
      if (resetBtn.getAttribute('data-armed') !== '1') { resetBtn.setAttribute('data-armed', '1'); resetBtn.textContent = '確認重設（清除持倉與紀錄）'; setTimeout(function () { if (resetBtn.parentNode) { resetBtn.removeAttribute('data-armed'); resetBtn.textContent = '重設模擬帳戶'; } }, 4000); return; }
      resetBtn.disabled = true;
      api('/api/paper/reset', { method: 'POST', body: { initialCash: Number(document.getElementById('twe-p-initial').value) } }).then(function (res) {
        if (!res || !res.snapshot) throw new Error('伺服器回應格式無效');
        state.paperEdit = null; applyPaperSnapshot(res.snapshot); renderPaperEdit(); msg('twe-p-reset-msg', '已重設模擬帳戶。', 'ok'); toast('模擬帳戶已重設');
      }).catch(function (e) { msg('twe-p-reset-msg', e.message, 'err'); }).then(function () { resetBtn.disabled = false; });
    };
    document.getElementById('twe-p-positions').onclick = onPaperPositionsClick;
    document.getElementById('twe-p-orders').onclick = onPaperOrdersClick;
    state.paperEdit = null; renderPaperEdit();
    var qd = document.getElementById('twe-q-date'); if (qd && !qd.value) qd.value = new Date().toISOString().slice(0, 10);
    var qRun = document.getElementById('twe-q-run'); if (qRun) qRun.onclick = runQuantBacktest;
    var qAuto = document.getElementById('twe-q-autopsy'); if (qAuto) qAuto.onclick = showAutopsyReport;
    var qProm = document.getElementById('twe-q-promote'); if (qProm) qProm.onclick = runPromoteCheck;
    loadQuantRules(); refreshQuantTrials();
    refreshPaper(true);
    startPaperTimer();
  }
  function updatePaperCtx() { var e = document.getElementById('twe-paper-ctx'); if (e) e.textContent = ctxLabel(); }
  function startPaperTimer() { if (state.paperTimer) return; state.paperTimer = setInterval(function () { if (state.panel === 'paper') refreshPaper(false); }, 8000); }
  function stopPaperTimer() { if (state.paperTimer) clearInterval(state.paperTimer); state.paperTimer = null; }
  function applyPaperSnapshot(snapshot) {
    state.paperEpoch++;
    state.paper = snapshot;
    state.paperError = null;
    if (state.paperEdit && !(snapshot.positions || []).some(function (p) { return p.id === state.paperEdit.id; })) { state.paperEdit = null; renderPaperEdit(); }
    renderPaperBody();
  }
  function refreshPaper(silent) {
    var ep = ++state.paperEpoch;
    api('/api/paper').then(function (data) {
      if (ep !== state.paperEpoch) return;
      if (state.paperPointer && state.panel === 'paper') { state.paperPendingRefresh = true; return; }
      state.paper = data; state.paperError = null; renderPaperBody();
    }).catch(function (e) {
      if (ep !== state.paperEpoch) return;
      if (state.paperError === e.message) return;
      state.paperError = e.message;
      if (state.panel === 'paper') { msg('twe-p-msg', '更新模擬帳戶失敗：' + e.message, 'err'); renderPaperBody(); }
      else if (!silent) toast('更新模擬帳戶失敗：' + e.message);
    });
  }
  function renderPaperEdit() {
    var box = document.getElementById('twe-p-edit'); if (!box) return;
    var e = state.paperEdit;
    if (!e) { setHtml(box, ''); return; }
    setHtml(box, '<div class="twe-card"><div class="twe-card-head"><span class="twe-card-title">修改停損停利：' + esc(e.name || e.symbol) + '</span><button type="button" class="twe-btn twe-small" id="twe-edit-cancel">取消</button></div>' +
      '<div class="twe-row"><label class="twe-field"><span>停損價（留空不設）</span><input class="twe-input" id="twe-edit-sl" type="number" min="0" step="any" value="' + (e.stopLoss != null ? esc(e.stopLoss) : '') + '"></label>' +
      '<label class="twe-field"><span>停利價（留空不設）</span><input class="twe-input" id="twe-edit-tp" type="number" min="0" step="any" value="' + (e.takeProfit != null ? esc(e.takeProfit) : '') + '"></label>' +
      '<button type="button" class="twe-btn twe-primary" id="twe-edit-save" style="align-self:flex-end">儲存</button></div><div class="twe-msg" id="twe-edit-msg"></div></div>');
    var cancel = document.getElementById('twe-edit-cancel');
    if (cancel) cancel.onclick = function () { state.paperEdit = null; renderPaperEdit(); };
    var save = document.getElementById('twe-edit-save');
    if (save) save.onclick = savePaperEdit;
  }
  function savePaperEdit() {
    var e = state.paperEdit; if (!e) return;
    var slRaw = document.getElementById('twe-edit-sl').value.trim(), tpRaw = document.getElementById('twe-edit-tp').value.trim();
    var stopLoss = slRaw === '' ? null : Number(slRaw), takeProfit = tpRaw === '' ? null : Number(tpRaw);
    if (slRaw !== '' && (!Number.isFinite(stopLoss) || stopLoss <= 0)) { msg('twe-edit-msg', '停損價須為大於 0 的數字。', 'err'); return; }
    if (tpRaw !== '' && (!Number.isFinite(takeProfit) || takeProfit <= 0)) { msg('twe-edit-msg', '停利價須為大於 0 的數字。', 'err'); return; }
    var btn = document.getElementById('twe-edit-save'); if (btn && btn.disabled) return; if (btn) btn.disabled = true;
    api('/api/paper/position', { method: 'POST', body: { id: e.id, stopLoss: stopLoss, takeProfit: takeProfit } }).then(function (res) {
      if (!res || !res.snapshot) throw new Error('伺服器回應格式無效');
      state.paperEdit = null; renderPaperEdit(); applyPaperSnapshot(res.snapshot); msg('twe-p-msg', '已更新停損停利。', 'ok');
    }).catch(function (err) { msg('twe-edit-msg', err.message, 'err'); }).then(function () { var b = document.getElementById('twe-edit-save'); if (b) b.disabled = false; });
  }
  function renderPaperBody() {
    if (state.panel !== 'paper' || !state.paper) return;
    var s = state.paper, cols = marketColors();
    var sum = document.getElementById('twe-paper-summary'); if (!sum) return;
    function clr(v) { return v > 0 ? cols.up : v < 0 ? cols.down : ''; }
    var updatedSrc = s.asOf || s.updatedAt; var updated = updatedSrc ? new Date(updatedSrc).toLocaleString('zh-TW', { hour12: false }) : '—';
    var warn = '';
    if (s.staleMarks > 0) warn += '<div class="twe-msg twe-err">有 ' + s.staleMarks + ' 筆持倉報價暫時無法取得，權益以最後已知價格估算。</div>';
    if (s.lastEngineError) warn += '<div class="twe-msg twe-err">背景更新錯誤：' + esc(s.lastEngineError) + '</div>';
    if (state.paperError) warn += '<div class="twe-msg twe-err">帳戶更新失敗：' + esc(state.paperError) + '</div>';
    var rk = s.risk;
    var riskLine = rk ? '<div class="twe-muted">風控：回撤 ' + num(rk.drawdownPct, 2) + '%（峰值 ' + num(rk.peakEquity, 0) + '，煞車 ' + rk.brakeScale + 'x）· 當日損益 ' + signed(rk.dayPnlPct, 2, '%') + ' · 單筆風險上限 ' + num(rk.riskPerTradePct, 1) + '% · 單日虧損熔斷 ' + num(rk.dailyLossCapPct, 0) + '%' + (rk.tripped ? ' · <b style="color:' + cols.down + '">已熔斷：' + esc(rk.tripReason) + '</b>' : '') + '</div>' : '';
    setHtml(sum, '<div class="twe-stats">' +
      '<div class="twe-stat"><small>總權益</small><b>' + num(s.equity, 2) + '</b></div>' +
      '<div class="twe-stat"><small>現金</small><b>' + num(s.cash, 2) + '</b></div>' +
      '<div class="twe-stat"><small>報酬率</small><b style="color:' + clr(s.returnPct) + '">' + signed(s.returnPct, 2, '%') + '</b></div>' +
      '<div class="twe-stat"><small>已實現損益</small><b style="color:' + clr(s.realizedPnl) + '">' + signed(s.realizedPnl, 2) + '</b></div>' +
      '<div class="twe-stat"><small>未實現損益</small><b style="color:' + clr(s.unrealizedPnl) + '">' + amt(s.unrealizedPnl) + '</b></div>' +
      '<div class="twe-stat"><small>初始本金</small><b>' + num(s.initialCash, 0) + '</b></div>' +
      '</div><div class="twe-muted">更新時間：' + esc(updated) + '</div>' + riskLine + warn);
    var eqCv = document.getElementById('twe-paper-equity');
    if (eqCv) {
      var hist = s.equityHistory || [];
      if (hist.length > 1) { eqCv.style.display = ''; var mm = setupCanvas(eqCv, 72), g = mm.g, W = mm.w, H = mm.h; var vals = hist.map(function (h) { return h.equity; }); var lo = Math.min.apply(null, vals.concat([s.initialCash])), hi = Math.max.apply(null, vals.concat([s.initialCash])); if (hi === lo) { hi += 1; lo -= 1; } var x = function (i) { return 4 + i * (W - 8) / (hist.length - 1); }, y = function (v) { return 6 + (hi - v) / (hi - lo) * (H - 12); }; g.strokeStyle = 'rgba(140,160,190,.35)'; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(4, y(s.initialCash)); g.lineTo(W - 4, y(s.initialCash)); g.stroke(); g.setLineDash([]); g.strokeStyle = s.equity >= s.initialCash ? cols.up : cols.down; g.lineWidth = 1.6; g.beginPath(); hist.forEach(function (pt, i) { if (i === 0) g.moveTo(x(i), y(pt.equity)); else g.lineTo(x(i), y(pt.equity)); }); g.stroke(); }
      else eqCv.style.display = 'none';
    }
    var posBox = document.getElementById('twe-p-positions'); var count = document.getElementById('twe-p-pos-count'); if (count) count.textContent = (s.positions || []).length + ' 筆';
    setHtml(posBox, (s.positions && s.positions.length) ? s.positions.map(function (p) {
      var cl = p.unrealized > 0 ? cols.up : p.unrealized < 0 ? cols.down : '';
      var sideCls = p.side === 'long' ? 'twe-badge-long' : 'twe-badge-short';
      var markText = p.stale ? num(p.lastMark, 4) + '（最後已知）' : num(p.mark, 4);
      var pnlText = p.unrealized == null ? '—' : (amt(p.unrealized) + '（' + signed(p.unrealizedPct, 2, '%') + '）' + (p.stale ? '（估）' : ''));
      return '<div class="twe-card" data-pos="' + esc(p.id) + '"><div class="twe-card-head"><span class="twe-card-title">' + esc(p.name || p.symbol) + ' <span class="twe-badge ' + sideCls + '">' + (p.side === 'long' ? '做多' : '做空') + '</span></span><span class="twe-inputs-inline"><button type="button" class="twe-btn twe-small" data-pos-edit="' + esc(p.id) + '">停損停利</button><button type="button" class="twe-btn twe-small twe-danger" data-pos-close="' + esc(p.id) + '">平倉</button></span></div>' +
        '<div class="twe-card-sub">' + esc(p.symbol) + ' · 數量 ' + esc(p.qty) + ' · 均價 ' + num(p.entryPrice, 4) + ' · 現價 ' + markText + '</div>' +
        '<div class="twe-line"><span>未實現 <b style="color:' + cl + '">' + pnlText + '</b></span><span class="twe-muted">停損 ' + (p.stopLoss != null ? num(p.stopLoss, 4) : '—') + ' ／ 停利 ' + (p.takeProfit != null ? num(p.takeProfit, 4) : '—') + '</span></div>' +
        ((p.lastError || p.markError) ? '<div class="twe-card-sub" style="color:#ffb454">報價錯誤：' + esc(p.markError || p.lastError) + '</div>' : '') + '</div>';
    }).join('') : '<div class="twe-muted">目前沒有持倉。</div>');
    var ordBox = document.getElementById('twe-p-orders');
    setHtml(ordBox, (s.orders && s.orders.length) ? s.orders.map(function (o) {
      var sideCls = o.side === 'long' ? 'twe-badge-long' : 'twe-badge-short';
      return '<div class="twe-card" data-order="' + esc(o.id) + '"><div class="twe-card-head"><span class="twe-card-title">' + esc(o.name || o.symbol) + ' <span class="twe-badge ' + sideCls + '">' + (o.side === 'long' ? '做多' : '做空') + '</span> 限價 ' + num(o.limitPrice, 4) + '</span><button type="button" class="twe-btn twe-small twe-danger" data-order-cancel="' + esc(o.id) + '">取消</button></div><div class="twe-card-sub">' + esc(o.symbol) + ' · 數量 ' + esc(o.qty) + ' · 建立 ' + esc(new Date(o.createdAt).toLocaleString('zh-TW', { hour12: false })) + (o.lastError ? ' · 錯誤：' + esc(o.lastError) : '') + '</div></div>';
    }).join('') : '<div class="twe-muted">目前沒有未成交委託。</div>');
    var trBox = document.getElementById('twe-p-trades');
    var reasonLabel = { manual: '手動', 'stop-loss': '停損', 'take-profit': '停利', 'limit-open': '限價成交' };
    setHtml(trBox, (s.trades && s.trades.length) ? s.trades.slice(0, 20).map(function (t) {
      var sideCls = t.side === 'long' ? 'twe-badge-long' : 'twe-badge-short';
      var pnl = t.realizedPnl == null ? '' : ' · 實現 <b style="color:' + (t.realizedPnl > 0 ? cols.up : t.realizedPnl < 0 ? cols.down : '') + '">' + signed(t.realizedPnl, 2) + '</b>';
      var rInfo = (t.action === 'close' && t.pnlR != null) ? ' · R ' + signed(t.pnlR, 2) + (t.worstPointR != null ? '（最差 ' + signed(t.worstPointR, 1) + 'R／最佳 ' + signed(t.bestPointR, 1) + 'R）' : '') : '';
      return '<div class="twe-card"><div class="twe-card-head"><span class="twe-card-title">' + esc(t.symbol) + ' <span class="twe-badge ' + sideCls + '">' + (t.side === 'long' ? '做多' : '做空') + '</span> ' + (t.action === 'open' ? '開倉' : '平倉') + '</span><span class="twe-muted">' + esc(new Date(t.at).toLocaleString('zh-TW', { hour12: false })) + '</span></div><div class="twe-card-sub">' + esc(t.qty) + ' @ ' + num(t.price, 4) + ' · ' + esc(reasonLabel[t.reason] || t.reason) + pnl + rInfo + '</div></div>';
    }).join('') : '<div class="twe-muted">尚無成交紀錄。</div>');
    if (state.paperEdit && !(s.positions || []).some(function (p) { return p.id === state.paperEdit.id; })) { state.paperEdit = null; renderPaperEdit(); }
  }
  function fillSelect(id, rules) {
    var sel = document.getElementById(id); if (!sel) return;
    var prev = sel.value;
    sel.innerHTML = rules.map(function (r) { return '<option value="' + esc(r.id) + '">' + esc(r.name) + '</option>'; }).join('');
    if (prev && rules.some(function (r) { return r.id === prev; })) sel.value = prev;
  }
  function loadQuantRules() {
    api('/api/quant/rules').then(function (data) {
      var rules = (data && data.rules) || [];
      fillSelect('twe-q-rule', rules);
      fillSelect('twe-q-champ', rules);
      fillSelect('twe-q-chall', rules);
      var ch = document.getElementById('twe-q-champ'), cl = document.getElementById('twe-q-chall');
      if (ch && !ch.getAttribute('data-init')) { ch.value = 'trend50'; ch.setAttribute('data-init', '1'); }
      if (cl && !cl.getAttribute('data-init')) { cl.value = 'trend20'; cl.setAttribute('data-init', '1'); }
    }).catch(function (e) { msg('twe-q-msg', '載入策略清單失敗：' + e.message, 'err'); });
  }
  function refreshQuantTrials() {
    api('/api/quant/trials').then(function (data) {
      var el = document.getElementById('twe-q-trials'); if (!el) return;
      var rows = (data && data.rows) || [];
      var last = rows[0];
      el.textContent = '試驗紀錄：共 ' + ((data && data.count) || 0) + ' 次' + (last ? ' · 最近 #' + last.trial + ' ' + last.idea + ' → ' + last.verdict + '（' + last.timestamp_utc + '）' : '（尚無紀錄）') + '。每執行一次回測就會新增一筆並提高下次門檻。';
    }).catch(function (e) {
      var el = document.getElementById('twe-q-trials'); if (el) el.textContent = '試驗紀錄載入失敗：' + e.message;
    });
  }
  function runQuantBacktest() {
    var ctx = state.context; if (!ctx) { msg('twe-q-msg', '請先選擇圖表標的（需要市場、代碼與週期）。', 'err'); return; }
    var btn = document.getElementById('twe-q-run'); if (btn && btn.disabled) return; if (btn) btn.disabled = true;
    msg('twe-q-msg', '回測中…', '');
    var body = { market: ctx.market, symbol: ctx.symbol, interval: ctx.interval,
      rule: (document.getElementById('twe-q-rule') || {}).value || 'trend50',
      feeBps: Number((document.getElementById('twe-q-fee') || {}).value), minTrades: Number((document.getElementById('twe-q-min') || {}).value), examPct: Number((document.getElementById('twe-q-exam') || {}).value) };
    api('/api/quant/backtest', { method: 'POST', body: body }).then(function (res) {
      var r = res && res.result; if (!r) throw new Error('伺服器回應格式無效');
      var cols = marketColors(), ok = r.verdict === 'PASS';
      var color = ok ? cols.up : cols.down;
      var ex = r.exam || {}, pr = r.practice || {};
      var html = '<div class="twe-card"><div class="twe-card-head"><span class="twe-card-title">' + esc(r.ruleName || r.rule) + '</span><span class="twe-badge ' + (ok ? 'twe-badge-long' : 'twe-badge-short') + '">' + (ok ? 'PASS 通過' : 'REJECT 淘汰') + '</span></div>' +
        '<div class="twe-card-sub">' + esc(r.symbol) + ' · ' + esc(r.interval) + ' · ' + num(r.bars, 0) + ' 根（考試段 ' + num(r.examBars, 0) + ' 根）· 手續費 ' + num(r.feeBps, 0) + ' bps／邊</div>' +
        '<div class="twe-card-sub">考試段 t = <b style="color:' + color + '">' + signed(ex.t, 2) + '</b> · luck bar = ' + num(ex.bar, 2) + '（第 ' + num(r.trials, 0) + ' 次試驗）· 交易 ' + num(ex.trades, 0) + ' 筆（最少 ' + num(r.minTrades, 0) + '）</div>' +
        '<div class="twe-card-sub">練習段參考 t = ' + signed(pr.t, 2) + ' · 交易 ' + num(pr.trades, 0) + ' 筆 · 門檻 = max(3, luck bar) = ' + num(Math.max(3, Number(ex.bar) || 0), 2) + '</div>' +
        '<div class="twe-card-sub">' + esc(r.note || '') + '</div></div>';
      setHtml(document.getElementById('twe-q-result'), html);
      msg('twe-q-msg', ok ? '回測通過門檻（已記入試驗紀錄 #' + r.trialNo + '）。' : '回測未通過（已記入試驗紀錄 #' + r.trialNo + '）；這是誠實的淘汰，不是錯誤。', ok ? 'ok' : '');
      refreshQuantTrials();
    }).catch(function (e) { msg('twe-q-msg', '回測失敗：' + e.message, 'err'); }).then(function () { var b = document.getElementById('twe-q-run'); if (b) b.disabled = false; });
  }
  function showAutopsyReport() {
    var btn = document.getElementById('twe-q-autopsy'); if (btn && btn.disabled) return; if (btn) btn.disabled = true;
    var date = ((document.getElementById('twe-q-date') || {}).value || new Date().toISOString().slice(0, 10));
    msg('twe-q2-msg', '正在產生復盤…', '');
    api('/api/quant/autopsy?date=' + encodeURIComponent(date)).then(function (data) {
      var rep = document.getElementById('twe-q-report'); if (!rep) return;
      rep.style.display = ''; rep.textContent = data.markdown || '（無內容）';
      msg('twe-q2-msg', '已產生 ' + (data.date || date) + ' 復盤：' + num(data.count, 0) + ' 筆平倉，已實現合計 ' + signed(data.sumRealizedPnl, 2) + (data.avgPnlR != null ? '，平均 ' + signed(data.avgPnlR, 2) + 'R' : '') + '。', 'ok');
    }).catch(function (e) { msg('twe-q2-msg', '產生復盤失敗：' + e.message, 'err'); }).then(function () { var b = document.getElementById('twe-q-autopsy'); if (b) b.disabled = false; });
  }
  function runPromoteCheck() {
    var ctx = state.context; if (!ctx) { msg('twe-q2-msg', '請先選擇圖表標的（需要市場、代碼與週期）。', 'err'); return; }
    var btn = document.getElementById('twe-q-promote'); if (btn && btn.disabled) return; if (btn) btn.disabled = true;
    msg('twe-q2-msg', '晉升檢查中…', '');
    var body = { market: ctx.market, symbol: ctx.symbol, interval: ctx.interval,
      champion: (document.getElementById('twe-q-champ') || {}).value || 'trend50', challenger: (document.getElementById('twe-q-chall') || {}).value || 'trend20',
      feeBps: Number((document.getElementById('twe-q-fee') || {}).value), minTrades: Number((document.getElementById('twe-q-min') || {}).value), examPct: Number((document.getElementById('twe-q-exam') || {}).value) };
    api('/api/quant/promote', { method: 'POST', body: body }).then(function (res) {
      var r = res && res.result; if (!r) throw new Error('伺服器回應格式無效');
      var lines = ['冠軍：' + r.champion + '　挑戰者：' + r.challenger + '　考試段 ' + r.examBars + ' 根', ''];
      (r.checks || []).forEach(function (c) { lines.push((c.pass ? 'PASS' : 'FAIL') + ' 第 ' + c.id + ' 關 ' + c.label); });
      lines.push('', 't（挑戰者）=' + r.t_challenger + '　luck bar=' + r.luck_bar + '（第 ' + r.trials + ' 次試驗）', '差額 t=' + r.t_gain_vs_champion + '　回撤 挑戰者 ' + num(Number(r.dd_challenger) * 100, 1) + '% vs 冠軍 ' + num(Number(r.dd_champion) * 100, 1) + '%', '', '結果：' + (r.promoted ? 'PROMOTED 通過晉升（三關全過）' : 'REJECTED 未通過'));
      var rep = document.getElementById('twe-q-report'); if (rep) { rep.style.display = ''; rep.textContent = lines.join(String.fromCharCode(10)); }
      msg('twe-q2-msg', r.promoted ? '挑戰者通過三關，可考慮晉升為新冠軍（仍需你人工確認）。' : '挑戰者未通過晉升檢查。', r.promoted ? 'ok' : '');
    }).catch(function (e) { msg('twe-q2-msg', '晉升檢查失敗：' + e.message, 'err'); }).then(function () { var b = document.getElementById('twe-q-promote'); if (b) b.disabled = false; });
  }
  function submitPaperOrder() {
    if (!state.context) { msg('twe-p-msg', '請先選擇行情標的。', 'err'); return; }
    var c = state.context;
    var qty = Number(document.getElementById('twe-p-qty').value);
    if (!Number.isFinite(qty) || qty <= 0) { msg('twe-p-msg', '數量必須大於 0。', 'err'); return; }
    var type = document.getElementById('twe-p-type').value;
    var body = { market: c.market, symbol: c.symbol, name: c.name, interval: c.interval, side: document.getElementById('twe-p-side').value, type: type, qty: qty };
    if (type === 'limit') {
      var limRaw = document.getElementById('twe-p-limit').value.trim(), lim = Number(limRaw);
      if (limRaw === '' || !Number.isFinite(lim) || lim <= 0) { msg('twe-p-msg', '限價單請填寫大於 0 的限價。', 'err'); return; }
      body.limitPrice = lim;
    }
    var slRaw = document.getElementById('twe-p-sl').value.trim(), tpRaw = document.getElementById('twe-p-tp').value.trim();
    if (slRaw !== '' && (!Number.isFinite(Number(slRaw)) || Number(slRaw) <= 0)) { msg('twe-p-msg', '停損價須為大於 0 的數字。', 'err'); return; }
    if (tpRaw !== '' && (!Number.isFinite(Number(tpRaw)) || Number(tpRaw) <= 0)) { msg('twe-p-msg', '停利價須為大於 0 的數字。', 'err'); return; }
    if (slRaw !== '') body.stopLoss = Number(slRaw); if (tpRaw !== '') body.takeProfit = Number(tpRaw);
    var btn = document.getElementById('twe-p-submit'); if (btn && btn.disabled) return; if (btn) btn.disabled = true;
    msg('twe-p-msg', '送出中…', '');
    api('/api/paper/order', { method: 'POST', body: body }).then(function (res) {
      if (!res || !res.result || !res.snapshot) throw new Error('伺服器回應格式無效');
      applyPaperSnapshot(res.snapshot);
      var result = res.result;
      if (result.kind === 'order') {
        var stillPending = (res.snapshot.orders || []).some(function (o) { return o.id === result.order.id; });
        msg('twe-p-msg', stillPending ? ('限價委託已建立（' + num(result.order.limitPrice, 4) + '）') : ('限價單已成交（' + num(result.order.limitPrice, 4) + '）'), 'ok');
      } else msg('twe-p-msg', '市價單已成交（' + num(result.price, 4) + '）', 'ok');
    }).catch(function (e) { msg('twe-p-msg', '下單失敗：' + e.message, 'err'); }).then(function () { if (btn) btn.disabled = false; });
  }
  function onPaperPositionsClick(e) {
    var closeBtn = e.target.closest ? e.target.closest('[data-pos-close]') : null;
    if (closeBtn) {
      api('/api/paper/close', { method: 'POST', body: { positionId: closeBtn.getAttribute('data-pos-close') } }).then(function (res) {
        if (!res || !res.snapshot) throw new Error('伺服器回應格式無效');
        applyPaperSnapshot(res.snapshot); toast('已平倉，實現損益 ' + signed(res.result && res.result.realizedPnl, 2)); msg('twe-p-msg', '已平倉。', 'ok');
      }).catch(function (err) { msg('twe-p-msg', err.message, 'err'); });
      return;
    }
    var editBtn = e.target.closest ? e.target.closest('[data-pos-edit]') : null;
    if (editBtn) {
      var id = editBtn.getAttribute('data-pos-edit'); var p = (state.paper.positions || []).filter(function (x) { return x.id === id; })[0]; if (!p) return;
      state.paperEdit = { id: p.id, name: p.name || p.symbol, stopLoss: p.stopLoss, takeProfit: p.takeProfit };
      renderPaperEdit();
    }
  }
  function onPaperOrdersClick(e) {
    var btn = e.target.closest ? e.target.closest('[data-order-cancel]') : null; if (!btn) return;
    api('/api/paper/cancel', { method: 'POST', body: { id: btn.getAttribute('data-order-cancel') } }).then(function (res) { if (!res || !res.snapshot) throw new Error('伺服器回應格式無效'); applyPaperSnapshot(res.snapshot); toast('已取消委託'); }).catch(function (err) { msg('twe-p-msg', err.message, 'err'); });
  }

  // ---------- 圖表智能體（主介面右鍵選單） ----------
  // 本機分析沿用獨立圖表的技術分析引擎（lw-lab-ind.js／lw-lab-agent.js 為頁面無關的模組），
  // 外部 AI 則走 /api/agent/chat；未設定金鑰或連線失敗時自動改用本機規則回覆。
  var AGENT_CUSTOM_QUESTIONS = [
    { label: '用三句話整理盤面事實', question: '請用三句話整理目前的均線位置、動能與量能。' },
    { label: '波動與風險因子', question: '目前的波動幅度與風險因子有哪些？' },
    { label: '近期高低點區', question: '近期低點區與高點區在哪裡？' },
    { label: '量價與動能是否配合', question: '成交量與動能指標是否互相配合？' }
  ];
  var AGENT_INTRADAY = { '1m': 1, '5m': 1, '15m': 1, '30m': 1, '1h': 1, '4h': 1 };
  function agentCandles() {
    var ctx = state.context;
    if (!ctx || !Array.isArray(ctx.candles)) return [];
    return ctx.candles.filter(function (c) { return c && [c.open, c.high, c.low, c.close].every(Number.isFinite); });
  }
  function agentSnapshot() {
    if (!window.LWLabInd || !window.LWLabAgent) return null;
    var candles = agentCandles();
    if (candles.length < 2) return null;
    try {
      var ctx = state.context;
      var ind = window.LWLabInd.computeIndicators(candles, { intraday: !!AGENT_INTRADAY[ctx.interval] });
      return window.LWLabAgent.buildSnapshot(candles, ind, { market: ctx.market, symbol: ctx.symbol, name: ctx.name, exchange: ctx.exchange, currency: ctx.currency }, ctx.interval);
    } catch (e) { return null; }
  }
  function agentContext() {
    var ctx = state.context; if (!ctx) return null;
    var candles = agentCandles();
    var out = { symbol: ctx.symbol, name: ctx.name, market: ctx.market, interval: ctx.interval, bars: candles.length };
    try { var snap = agentSnapshot(); if (snap && snap.summary) out.summary = snap.summary; } catch (e) {}
    try { if (window.LWLabAgent && window.LWLabAgent.recentBarsText) out.recentBars = window.LWLabAgent.recentBarsText(candles, 40); } catch (e) {}
    return out;
  }
  function agentAppend(role, text) {
    state.agent.log.push({ role: role, text: String(text || '') });
    renderAgentLog();
  }
  function renderAgentLog() {
    var box = document.getElementById('twe-agent-log'); if (!box) return;
    box.textContent = '';
    state.agent.log.forEach(function (m) {
      var el = document.createElement('div');
      el.className = 'twe-agent-msg ' + (m.role === 'user' ? 'twe-agent-user' : 'twe-agent-bot');
      el.textContent = m.text;
      box.appendChild(el);
    });
    box.scrollTop = box.scrollHeight;
  }
  function agentLocalAnswer(question) {
    if (!window.LWLabAgent || !window.LWLabAgent.answerQuestion) return '本機分析模組尚未載入，請重新整理頁面後再試。';
    try { return window.LWLabAgent.answerQuestion(question, agentSnapshot()); }
    catch (e) { return '本機分析失敗：' + (e && e.message ? e.message : e); }
  }
  function agentQuickReport() {
    if (!window.LWLabAgent || !window.LWLabAgent.buildReport) return '本機分析模組尚未載入，請重新整理頁面後再試。';
    var rep = window.LWLabAgent.buildReport(agentSnapshot());
    if (!rep) return '目前尚未載入可分析的 K 線資料，請先載入標的後再試。';
    var out = [];
    if (rep.title) out.push('【' + rep.title + '】');
    if (rep.biasLine) out.push(rep.biasLine);
    if (rep.summary) out.push(rep.summary);
    (rep.sections || []).forEach(function (sec) { if (sec.title === '風險提醒') return; out.push(''); out.push('【' + sec.title + '】'); out.push((sec.items || []).join('\n')); });
    // 近期高低點區已列在報告章節中，不另重複輸出價位清單
    if (rep.risks && rep.risks.length) { out.push(''); out.push('【風險提醒】'); out.push(rep.risks.join('\n')); }
    if (rep.disclaimer) { out.push(''); out.push(rep.disclaimer); }
    return out.join('\n');
  }
  function agentSend(question) {
    var text = String(question || '').trim();
    if (!text || state.agent.busy) return;
    agentAppend('user', text);
    state.agent.busy = true;
    var msgEl = document.getElementById('twe-agent-msg');
    if (msgEl) { msgEl.textContent = '智能體思考中…'; msgEl.className = 'twe-msg'; }
    var ctx = agentContext();
    var messages = state.agent.log.slice(-8).map(function (m) { return { role: m.role === 'user' ? 'user' : 'assistant', content: m.text }; });
    api('/api/agent/chat', { method: 'POST', body: { messages: messages, context: ctx || {} } })
      .then(function (res) {
        if (res && res.reply) agentAppend('assistant', res.reply);
        else agentAppend('assistant', agentLocalAnswer(text));
      })
      .catch(function (err) {
        var why = err && err.message ? err.message : '';
        var note = /金鑰|api key/i.test(why) ? '（尚未設定 AI 模型金鑰，改以本機分析回覆）' : '（改以本機分析回覆）';
        agentAppend('assistant', note + '\n' + agentLocalAnswer(text));
      })
      .then(function () { state.agent.busy = false; if (msgEl) msgEl.textContent = ''; });
  }
  function agentOpen() {
    openPanel('agent');
    setTimeout(function () { var i = document.getElementById('twe-agent-input'); if (i) { try { i.focus(); } catch (e) {} } }, 60);
  }
  function agentQuickAction() {
    openPanel('agent');
    agentAppend('assistant', agentQuickReport());
  }
  function renderAgentFrame() {
    var panel = document.getElementById('tw-enhance-panel'); if (!panel) return;
    var quicks = (window.LWLabAgent && window.LWLabAgent.QUICK_QUESTIONS) || [];
    var quickHtml = quicks.map(function (q, i) { return '<button type="button" class="twe-btn twe-small" data-agent-quick="' + i + '">' + esc(q.label) + '</button>'; }).join('');
    panel.innerHTML = panelHead('圖表智能體') +
      '<div class="twe-ctx" id="twe-agent-ctx">' + esc(ctxLabel()) + '</div>' +
      '<div class="twe-row" id="twe-agent-quick">' + quickHtml + '</div>' +
      '<div class="twe-agent-log" id="twe-agent-log" aria-live="polite"></div>' +
      '<div class="twe-agent-input"><input type="text" id="twe-agent-input" placeholder="向智能體提問…" aria-label="向智能體提問"><button type="button" class="twe-btn" id="twe-agent-send">送出</button></div>' +
      '<div class="twe-msg" id="twe-agent-msg"></div>' +
      '<div class="twe-muted">僅供技術面參考，不構成投資建議。未設定 AI 模型時以本機規則分析回覆。</div>';
    bindClose();
    var input = document.getElementById('twe-agent-input');
    var send = document.getElementById('twe-agent-send');
    if (send) send.onclick = function () { var t = input ? input.value : ''; if (input) input.value = ''; agentSend(t); };
    if (input) input.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      var t = input.value; input.value = ''; agentSend(t);
    });
    Array.prototype.forEach.call(panel.querySelectorAll('[data-agent-quick]'), function (b) {
      b.onclick = function () {
        var item = quicks[Number(b.getAttribute('data-agent-quick'))];
        if (!item) return;
        if (item.question === '__analyze__') agentQuickAction();
        else if (item.question === '__structure__') { openPanel('agent'); agentStructureAction(); }
        else { openPanel('agent'); agentSend(item.question); }
      };
    });
    renderAgentLog();
  }
  // ---------- 主介面圖表右鍵選單（一鍵清除畫線） ----------
  // 主程式把畫線存在 localStorage（鍵前綴 trend-chart-drawings-v1:，內容含市場／標的／週期），
  // 並以 workbench-drawings-changed 事件通知重繪，因此可由外部清空並讓主程式即時更新。
  var DRAW_KEY_PREFIX = 'trend-chart-drawings-v1:';
  var DRAWINGS_EVENT = 'workbench-drawings-changed';
  function drawingKeys() {
    var out = [];
    try { for (var i = 0; i < localStorage.length; i++) { var k = localStorage.key(i); if (k && k.indexOf(DRAW_KEY_PREFIX) === 0) out.push(k); } } catch (e) {}
    return out;
  }
  function drawingMarks(key) {
    try { var raw = JSON.parse(localStorage.getItem(key) || '{}'); return Array.isArray(raw && raw.marks) ? raw.marks : []; } catch (e) { return []; }
  }
  function drawingSymbol(key) {
    try { var info = JSON.parse(key.slice(DRAW_KEY_PREFIX.length)); return info && info[2] ? String(info[2]) : ''; } catch (e) { return ''; }
  }
  function drawingCount(symbol) {
    var n = 0;
    drawingKeys().forEach(function (k) { if (symbol && drawingSymbol(k) !== symbol) return; n += drawingMarks(k).length; });
    return n;
  }
  // 清除畫線：回傳原始內容快照供復原；scopeSymbol 為空代表全部標的
  function clearDrawings(scopeSymbol) {
    var snapshot = [];
    drawingKeys().forEach(function (k) {
      if (scopeSymbol && drawingSymbol(k) !== scopeSymbol) return;
      var marks = drawingMarks(k);
      if (!marks.length) return;
      var raw = null;
      try { raw = localStorage.getItem(k); } catch (e) {}
      snapshot.push([k, raw, marks.length]);
      try { var obj = JSON.parse(raw || '{}'); obj.marks = []; localStorage.setItem(k, JSON.stringify(obj)); } catch (e) {}
    });
    if (!snapshot.length) return 0;
    try { window.dispatchEvent(new Event(DRAWINGS_EVENT)); } catch (e) {}
    return snapshot;
  }
  function restoreDrawings(snapshot) {
    if (!snapshot || !snapshot.length) return;
    snapshot.forEach(function (pair) { try { localStorage.setItem(pair[0], pair[1]); } catch (e) {} });
    try { window.dispatchEvent(new Event(DRAWINGS_EVENT)); } catch (e) {}
  }
  var ctxEl = null, ctxSubEl = null, ctxIsOpen = false;
  function ctxEnsure() {
    if (ctxEl) return;
    ctxEl = document.createElement('div');
    ctxEl.id = 'tw-enhance-ctx-menu'; ctxEl.className = 'twe-ctx-menu';
    ctxEl.setAttribute('role', 'menu'); ctxEl.setAttribute('aria-label', '圖表右鍵選單'); ctxEl.hidden = true;
    ctxSubEl = document.createElement('div');
    ctxSubEl.id = 'tw-enhance-ctx-sub'; ctxSubEl.className = 'twe-ctx-menu';
    ctxSubEl.setAttribute('role', 'menu'); ctxSubEl.setAttribute('aria-label', '子選單'); ctxSubEl.hidden = true;
    document.body.appendChild(ctxEl); document.body.appendChild(ctxSubEl);
    document.addEventListener('mousedown', function (e) {
      if (!ctxIsOpen) return;
      var t = e.target;
      if (t && ((ctxEl && ctxEl.contains(t)) || (ctxSubEl && ctxSubEl.contains(t)))) return;
      ctxClose();
    }, true);
    window.addEventListener('blur', function () { ctxClose(); });
    window.addEventListener('resize', function () { ctxClose(); });
    document.addEventListener('scroll', function () { if (ctxIsOpen) ctxClose(); }, true);
  }
  function ctxCloseSub() {
    if (ctxSubEl) ctxSubEl.hidden = true;
    if (ctxEl) { var open = ctxEl.querySelectorAll('.twe-ctx-item.open'); Array.prototype.forEach.call(open, function (x) { x.classList.remove('open'); }); }
  }
  function ctxClose() { if (!ctxEl) return; ctxCloseSub(); ctxEl.hidden = true; ctxIsOpen = false; }
  // 主程式（app.js）自帶的畫線工具：對齊工具代碼與名稱，點選後直接委派給主程式執行
  var DRAW_TOOL_GROUPS = [
    { id: 'line', label: '線條' },
    { id: 'channel', label: '通道' },
    { id: 'measure', label: '矩形與測量' }
  ];
  var DRAW_TOOLS = [
    { id: 'trend', label: '趨勢線', group: 'line', shortcut: 'Alt+T' },
    { id: 'ray', label: '射線', group: 'line' },
    { id: 'info', label: '資訊線', group: 'line' },
    { id: 'extended', label: '延長線', group: 'line' },
    { id: 'trendAngle', label: '趨勢角度', group: 'line' },
    { id: 'horizontal', label: '水平線', group: 'line', shortcut: 'Alt+H' },
    { id: 'hray', label: '水平射線', group: 'line', shortcut: 'Alt+J' },
    { id: 'vertical', label: '垂直線', group: 'line', shortcut: 'Alt+V' },
    { id: 'cross', label: '橫線', group: 'line', shortcut: 'Alt+C' },
    { id: 'parallel', label: '平行通道', group: 'channel' },
    { id: 'regress', label: '迴歸趨勢', group: 'channel' },
    { id: 'flat', label: '平頂/平底', group: 'channel' },
    { id: 'disjoint', label: '不相交通道', group: 'channel' },
    { id: 'box', label: '矩形區間', group: 'measure' },
    { id: 'measure', label: '區間測量', group: 'measure' }
  ];
  // 委派給主程式的畫線工具選單：主程式用自己的工具選單與畫線邏輯，此處只負責開啟並選取
  function openMainDrawTool(toolId) {
    var picker = document.querySelector('.draw-picker');
    if (!picker) { toast('找不到主程式的畫線工具，請稍後再試', 'err'); return; }
    if (picker.disabled) { toast('畫線工具尚未就緒，請稍後再試', 'err'); return; }
    try { picker.click(); } catch (e) { toast('無法開啟畫線工具', 'err'); return; }
    // 主程式的工具選單是渲染後才出現，改為輪詢等待再點選
    var tries = 0;
    function pick() {
      var btn = document.querySelector('button[data-tool="' + toolId + '"]');
      if (btn) { try { btn.click(); } catch (e) { toast('無法選取畫線工具', 'err'); } return; }
      if (++tries > 25) { toast('找不到畫線工具：' + toolId, 'err'); return; }
      setTimeout(pick, 100);
    }
    setTimeout(pick, 60);
  }
  function ctxDrawRows() {
    var rows = [];
    DRAW_TOOL_GROUPS.forEach(function (g) {
      rows.push({ type: 'subtitle', text: g.label });
      DRAW_TOOLS.forEach(function (def) {
        if (def.group !== g.id) return;
        rows.push({ type: 'item', label: def.label + (def.shortcut ? '（' + def.shortcut + '）' : ''), action: function () { openMainDrawTool(def.id); } });
      });
    });
    return rows;
  }
  // ---------- 主介面：畫線轉價格警示（3.11.17）----------
  // 主程式把畫線存在 localStorage（鍵前綴 trend-chart-drawings-v1:），每筆標記格式為
  // { id, tool, start:{ time, barOffset, price }, end:{ time, barOffset, price } }，time 為 UTC 秒。
  // 水平線／水平射線→horizontal、趨勢線／延長線→trendline、射線→ray；
  // 通道、矩形、測量等工具沒有單一參考價，不提供警示。
  var MAIN_ALERTABLE_TOOLS = { horizontal: 'horizontal', hray: 'horizontal', trend: 'trendline', extended: 'trendline', ray: 'ray', parallel: 'trendline', disjoint: 'trendline', flat: 'trendline' };
  var MAIN_DRAW_TOOL_LABEL = { horizontal: '水平線', hray: '水平射線', trend: '趨勢線', extended: '延長線', ray: '射線', parallel: '平行通道中線', disjoint: '不相交通道中線', flat: '平頂平底中線' };
  function mainAlertableKind(tool) { return MAIN_ALERTABLE_TOOLS[String(tool || '')] || ''; }
  function mainMarkGeometry(kind, mark) {
    var s = mark && mark.start ? mark.start : null; if (!s) return null;
    var p1 = Number(s.price), t1 = Number(s.time);
    // 參考價必須大於 0（與伺服器端 cleanDrawingGeometry 的驗證一致），
    // 否則零價／負價的線會被選單列出卻建立不了警示。
    if (!Number.isFinite(p1) || !(p1 > 0) || !Number.isFinite(t1) || !(t1 > 0)) return null;
    if (kind === 'horizontal') return { p1: p1, t1: t1, p2: null, t2: null };
    var e = mark.end ? mark.end : null; if (!e) return null;
    var p2 = Number(e.price), t2 = Number(e.time);
    if (!Number.isFinite(p2) || !(p2 > 0) || !Number.isFinite(t2) || t2 <= t1) return null;
    var tool = String(mark.tool || '');
    // 通道類工具（平行通道／不相交通道／平頂平底）以「中心線」當參考：兩條邊界線中間那條。
    // 第二條邊界是「通過第三點、與基底線平行」的那條線；平頂平底則是第三點價格的水平線。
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
  function mainDrawPrice(v) {
    var n = Number(v); if (!Number.isFinite(n)) return '—';
    return Math.abs(n) >= 1000 ? n.toLocaleString('en-US', { maximumFractionDigits: 2 }) : String(Number(n.toPrecision(7)));
  }
  function mainMarkLabel(kind, mark) {
    var tool = String(mark && mark.tool || '');
    var name = MAIN_DRAW_TOOL_LABEL[tool] || (kind === 'horizontal' ? '水平線' : kind === 'trendline' ? '趨勢線' : '射線');
    var g = mainMarkGeometry(kind, mark);
    if (!g) return name;
    if (kind === 'horizontal') return name + ' ' + mainDrawPrice(g.p1);
    return name + ' ' + mainDrawPrice(g.p1) + ' → ' + mainDrawPrice(g.p2);
  }
  // 目前圖表（市場＋代碼＋週期）的畫線：依 localStorage 的複合鍵挑出可轉警示的那些
  function mainAlertableMarks() {
    var ctx = state.context; if (!ctx || !ctx.symbol) return [];
    var out = [];
    drawingKeys().forEach(function (k) {
      var info = null; try { info = JSON.parse(k.slice(DRAW_KEY_PREFIX.length)); } catch (e) {}
      if (!Array.isArray(info)) return;
      if (info[1] !== ctx.market || info[2] !== ctx.symbol || info[3] !== ctx.interval) return;
      drawingMarks(k).forEach(function (m) {
        var kind = mainAlertableKind(m && m.tool); if (!kind) return;
        var geo = mainMarkGeometry(kind, m); if (!geo) return;
        out.push({ kind: kind, geometry: geo, label: mainMarkLabel(kind, m), id: String((m && m.id) || '') });
      });
    });
    return out;
  }
  // 螢幕座標換算與線段距離：主程式的畫線是 pointer-events:none 的 SVG，
  // 事件目標抓不到線本身，因此用各線段的螢幕座標與游標做幾何判斷。
  function elPointToScreen(el, ux, uy) {
    if (!Number.isFinite(ux) || !Number.isFinite(uy)) return null;
    var ctm = null; try { ctm = el.getScreenCTM(); } catch (e) { return null; }
    if (!ctm) return null;
    try {
      var p = new DOMPoint(ux, uy).matrixTransform(ctm);
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;
      return { x: p.x, y: p.y };
    } catch (e) { return null; }
  }
  function pointSegDist(px, py, x1, y1, x2, y2) {
    var dx = x2 - x1, dy = y2 - y1, len2 = dx * dx + dy * dy;
    var t = len2 > 0 ? ((px - x1) * dx + (py - y1) * dy) / len2 : 0;
    if (t < 0) t = 0; else if (t > 1) t = 1;
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }
  // 游標下的畫線（6px 內視為選中）
  function mainMarkUnderCursor(x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    var host = document.querySelector('[data-testid="manual-chart-drawings"]'); if (!host) return null;
    var groups = host.querySelectorAll('g.manual-chart-mark');
    var best = null, bestD = 6;
    for (var i = 0; i < groups.length; i++) {
      var shapes = groups[i].querySelectorAll('line');
      for (var j = 0; j < shapes.length; j++) {
        var el = shapes[j];
        var p1 = elPointToScreen(el, Number(el.getAttribute('x1')), Number(el.getAttribute('y1')));
        var p2 = elPointToScreen(el, Number(el.getAttribute('x2')), Number(el.getAttribute('y2')));
        if (!p1 || !p2) continue;
        var d = pointSegDist(x, y, p1.x, p1.y, p2.x, p2.y);
        if (d < bestD) { bestD = d; best = groups[i]; }
      }
    }
    if (!best) return null;
    var id = best.getAttribute('data-drawing-id') || '';
    var tool = best.getAttribute('data-drawing') || '';
    var marks = mainAlertableMarks();
    for (var k = 0; k < marks.length; k++) {
      if (marks[k].id === id && MAIN_ALERTABLE_TOOLS[tool] === marks[k].kind) return marks[k];
    }
    return null;
  }
  // 右鍵選單的「畫線轉價格警示」子選單：游標在某條線上時只列那條線，否則列出目前圖表可轉的線
  function ctxDrawingAlertRows() {
    var marks = mainAlertableMarks();
    if (!marks.length) return [{ type: 'item', label: '（目前圖表沒有可轉成警示的畫線）', disabled: true }];
    var hit = state.ctxPoint ? mainMarkUnderCursor(state.ctxPoint.x, state.ctxPoint.y) : null;
    var list = hit ? [hit] : marks.slice(0, 8);
    var rows = [{ type: 'subtitle', text: hit ? ('游標下的' + hit.label) : ('共 ' + marks.length + ' 條線可轉成警示') }];
    list.forEach(function (m) {
      rows.push({ type: 'item', label: '上穿 · ' + m.label, action: function () { createMainDrawingAlert(m, 'cross_above'); } });
      rows.push({ type: 'item', label: '下穿 · ' + m.label, action: function () { createMainDrawingAlert(m, 'cross_below'); } });
    });
    if (!hit && marks.length > 8) rows.push({ type: 'item', label: '（另有 ' + (marks.length - 8) + ' 條線，請把游標移到線上再試）', disabled: true });
    return rows;
  }
  function createMainDrawingAlert(entry, op) {
    var ctx = state.context;
    if (!ctx || !ctx.symbol) { toast('尚未載入標的，無法建立警示。', 'err'); return; }
    var body = { market: ctx.market, symbol: ctx.symbol, interval: ctx.interval, kind: entry.kind, op: op, geometry: entry.geometry };
    api('/api/alerts', { method: 'POST', body: body }).then(function (res) {
      if (!res || !res.alert) throw new Error('伺服器回應格式無效');
      toast('已建立畫線警示：' + (res.alert.name || ''));
      refreshAlerts(false);
    }).catch(function (err) {
      toast('建立畫線警示失敗：' + (err && err.message ? err.message : String(err)), 'err');
    });
  }
  // ---------- 警示面板：把畫線轉成警示（3.11.18）----------
  // 警示面板直接提供下拉選單與「上穿／下穿」按鈕，不必先在圖表上右鍵。
  function renderDrawAlertPicker() {
    var sel = document.getElementById('twe-a-draw-sel'); if (!sel) return;
    var info = document.getElementById('twe-a-draw-info');
    var above = document.getElementById('twe-a-draw-above'), below = document.getElementById('twe-a-draw-below');
    var marks = mainAlertableMarks();
    var cur = sel.value;
    sel.textContent = '';
    if (!marks.length) {
      var o0 = document.createElement('option'); o0.value = ''; o0.textContent = '（目前圖表沒有可轉成警示的畫線）'; sel.appendChild(o0);
      if (info) info.textContent = '在主圖表畫好線（水平線／趨勢線／射線／通道）後再回來。';
      if (above) above.disabled = true;
      if (below) below.disabled = true;
      return;
    }
    marks.forEach(function (m, i) {
      var o = document.createElement('option'); o.value = String(i); o.textContent = m.label; sel.appendChild(o);
    });
    if (cur !== '' && Number(cur) < marks.length) sel.value = cur;
    if (info) info.textContent = '目前圖表有 ' + marks.length + ' 條線可轉成警示（通道類以中心線為參考）。';
    if (above) above.disabled = false;
    if (below) below.disabled = false;
  }
  function drawAlertFromPicker(op) {
    var sel = document.getElementById('twe-a-draw-sel'); if (!sel) return;
    var marks = mainAlertableMarks();
    var m = marks[Number(sel.value)];
    if (!m) { toast('目前圖表沒有可轉成警示的畫線。', 'err'); return; }
    createMainDrawingAlert(m, op);
  }
  // ---------- 主介面：把智能體結構畫到主程式圖表 ----------
  // 主程式把畫線存在 localStorage（鍵前綴 trend-chart-drawings-v1:，複合鍵為 JSON 陣列
  // [模式, 市場, 代碼, 週期, 調整, 合約]），寫入後 dispatch workbench-drawings-changed 讓主程式重畫。
  // 這裡重現主程式的複合鍵公式；寫入前會比對既有鍵，確保落在主程式正在讀的那一把。
  var AGENT_MARK_PREFIX = 'agent-';
  function isAgentMark(mark) { return !!(mark && String(mark.id || '').indexOf(AGENT_MARK_PREFIX) === 0); }
  // 主程式的複合鍵：[模式, 市場, 代碼, 週期, 調整, 合約]
  // 調整值在加密貨幣是空字串、其餘是資料來源的 adjustment 描述；合約僅商品／美股期貨會帶。
  function mainDrawingKey(contract) {
    var ctx = state.context; if (!ctx || !ctx.symbol) return '';
    var adjustment = ctx.market === 'crypto' ? '' : (ctx.adjustment || '');
    return DRAW_KEY_PREFIX + JSON.stringify(['market', ctx.market, ctx.symbol, ctx.interval, adjustment, contract || '']);
  }
  // 候選鍵：先放主程式自己寫過的那一把（同市場／代碼／週期），
  // 再放依公式重建的鍵（含／不含合約）。寫入後會實際驗證有沒有畫出來，寫錯就換下一把。
  function mainDrawingKeyCandidates() {
    var ctx = state.context; if (!ctx || !ctx.symbol) return [];
    var out = [], seen = {};
    function push(key) { if (key && !seen[key]) { seen[key] = 1; out.push(key); } }
    drawingKeys().forEach(function (k) {
      var info = null;
      try { info = JSON.parse(k.slice(DRAW_KEY_PREFIX.length)); } catch (e) {}
      if (!Array.isArray(info)) return;
      if (info[1] === ctx.market && info[2] === ctx.symbol && info[3] === ctx.interval) push(k);
    });
    push(mainDrawingKey(ctx.contract || ''));
    if (ctx.contract) push(mainDrawingKey(''));
    // 匯入本機 CSV 時主程式用 'csv' 模式，且第 5 欄放的是資料來源
    if (ctx.source) push(DRAW_KEY_PREFIX + JSON.stringify(['csv', ctx.market, ctx.symbol, ctx.interval, ctx.source, ctx.contract || '']));
    return out;
  }
  function mainAgentMarkCount(scopeSymbol) {
    var n = 0;
    drawingKeys().forEach(function (k) {
      if (scopeSymbol && drawingSymbol(k) !== scopeSymbol) return;
      drawingMarks(k).forEach(function (m) { if (isAgentMark(m)) n++; });
    });
    return n;
  }
  function clearMainAgentDrawings(scopeSymbol) {
    var snapshot = [], removed = 0;
    drawingKeys().forEach(function (k) {
      if (scopeSymbol && drawingSymbol(k) !== scopeSymbol) return;
      var marks = drawingMarks(k); if (!marks.length) return;
      var kept = marks.filter(function (m) { return !isAgentMark(m); });
      if (kept.length === marks.length) return;
      removed += marks.length - kept.length;
      var raw = null; try { raw = localStorage.getItem(k); } catch (e) {}
      snapshot.push([k, raw, marks.length]);
      try { var obj = JSON.parse(raw || '{}'); obj.marks = kept; localStorage.setItem(k, JSON.stringify(obj)); } catch (e) {}
    });
    if (!removed) return { removed: 0, snapshot: [] };
    try { window.dispatchEvent(new Event(DRAWINGS_EVENT)); } catch (e) {}
    return { removed: removed, snapshot: snapshot };
  }
  // 主程式把畫線畫在 [data-testid=manual-chart-drawings]，用來驗證「真的有畫出來」
  function mainRenderedMarkStats() {
    var groups = document.querySelectorAll('[data-testid="manual-chart-drawings"] > *');
    var total = groups.length, geom = 0, agent = 0;
    Array.prototype.forEach.call(groups, function (g) {
      // 幾何元素不只 line/rect/path（部分工具畫成 polyline/circle 等），選擇器放寬；
      // 真正用來判定成功的是「畫出的智能體線數」，避免某一筆換了圖元就整批被誤判失敗。
      if (g.querySelector('line,rect,path,polyline,polygon,circle,ellipse')) geom++;
      var did = g.getAttribute('data-drawing-id') || '';
      if (did.indexOf(AGENT_MARK_PREFIX) === 0) agent++;
    });
    return { total: total, geom: geom, agent: agent };
  }
  // 把結構線寫進主程式的畫線儲存；寫完會驗證主程式真的有畫出來，沒有就換下一把候選鍵。
  // 回傳 { ok, count, message, key, marks }；ok=false 表示連候補鍵都沒被主程式採用。
  function applyMainStructureDrawings(snapshot, done) {
    done = done || function () {};
    if (!snapshot || !snapshot.structure) { done({ ok: false, count: 0, message: '目前資料不足以做結構化分析（需要至少 30 根 K 線）。' }); return; }
    if (!window.LWLabAgent || !window.LWLabAgent.structureMarks) { done({ ok: false, count: 0, message: '本機分析模組尚未載入，請重新整理頁面後再試。' }); return; }
    var marks = window.LWLabAgent.structureMarks(snapshot.structure) || [];
    if (!marks.length) { done({ ok: false, count: 0, message: '目前沒有可畫出的結構（轉折點不足）。' }); return; }
    var candidates = mainDrawingKeyCandidates();
    if (!candidates.length) { done({ ok: false, count: 0, message: '尚未載入標的，無法畫線。' }); return; }
    var lines = marks.filter(function (m) { return m.tool === 'trend'; }).length;
    var levels = marks.filter(function (m) { return m.tool === 'horizontal'; }).length;
    var message = '已畫出 ' + marks.length + ' 筆結構線（' + lines + ' 條斜線、' + levels + ' 條水平位）。';
    var idx = 0;
    function tryNext() {
      if (idx >= candidates.length) {
        done({ ok: false, count: 0, message: '結構線已寫入，但主程式沒有畫出來（畫線儲存鍵不一致）。請改用獨立圖表的「結構分析（畫線）」。' });
        return;
      }
      var key = candidates[idx++];
      var raw = null; try { raw = localStorage.getItem(key); } catch (e) {}
      var obj = null;
      try { obj = JSON.parse(raw || '{}'); } catch (e) { obj = {}; }
      if (!obj || typeof obj !== 'object') obj = {};
      var existing = Array.isArray(obj.marks) ? obj.marks : [];
      var kept = existing.filter(function (m) { return !isAgentMark(m); });
      var next = kept.concat(marks);
      if (next.length > 200) next = next.slice(-200);
      obj.marks = next;
      try { localStorage.setItem(key, JSON.stringify(obj)); } catch (e) { tryNext(); return; }
      var before = mainRenderedMarkStats();
      try { window.dispatchEvent(new Event(DRAWINGS_EVENT)); } catch (e) {}
      // 主程式重畫不一定在 240ms 內完成（加密貨幣走即時推播、React 重繪較慢），
      // 原本只等一次就判定失敗，會把正確的鍵誤判成「儲存鍵不一致」並還原。
      // 改成輪詢：最多約 1.5 秒，確認真的畫出來才算成功。
      var pollTries = 0, POLL_MAX = 12, POLL_MS = 120;
      (function poll() {
        var after = mainRenderedMarkStats();
        if (after.total >= before.total + marks.length && after.agent >= marks.length) {
          done({ ok: true, count: marks.length, message: message, key: key, marks: marks });
          return;
        }
        if (++pollTries < POLL_MAX) { setTimeout(poll, POLL_MS); return; }
        // 這把鍵不是主程式在讀的那一把 → 還原（原本沒有就刪掉），再試下一把
        try { if (raw == null) localStorage.removeItem(key); else localStorage.setItem(key, raw); } catch (e) {}
        try { window.dispatchEvent(new Event(DRAWINGS_EVENT)); } catch (e) {}
        tryNext();
      })();
    }
    tryNext();
  }
  function agentStructureAction() {
    var snap = agentSnapshot();
    if (!snap) { agentAppend('assistant', '目前尚未載入可分析的 K 線資料，請先載入標的後再試。'); return; }
    agentAppend('user', '結構分析（畫線）');
    applyMainStructureDrawings(snap, function (res) {
      if (!res.ok) { agentAppend('error', res.message); toast(res.message, 'err'); return; }
      var text = window.LWLabAgent.structureText(snap.structure);
      agentAppend('assistant', res.message + '\n\n' + text);
      toast(res.message);
    });
  }

  function ctxAgentRows() {
    var quicks = (window.LWLabAgent && window.LWLabAgent.QUICK_QUESTIONS) || [];
    var quickRows = quicks.map(function (item) {
      return { type: 'item', label: item.label, action: function () {
        if (item.question === '__analyze__') agentQuickAction();
        else if (item.question === '__structure__') { openPanel('agent'); agentStructureAction(); }
        else { openPanel('agent'); agentSend(item.question); }
      } };
    });
    if (!quickRows.length) quickRows = [{ type: 'item', label: '快速分析報告', action: function () { agentQuickAction(); } }];
    var customRows = [{ type: 'item', label: '輸入自訂問題…', action: function () { agentOpen(); } }, { type: 'sep' }];
    AGENT_CUSTOM_QUESTIONS.forEach(function (q) {
      customRows.push({ type: 'item', label: q.label, action: function () { openPanel('agent'); agentSend(q.question); } });
    });
    return { quickRows: quickRows, customRows: customRows };
  }
  // 獨立圖表可支援的市場（與 lw-lab.js 的 MARKET 清單一致）
  var LAB_MARKETS = ['tw', 'us', 'hk', 'commodity', 'usf', 'cnf', 'hkf', 'perp', 'fx', 'index', 'crypto'];
  function openStandaloneChart() {
    var ctx = state.context;
    if (!ctx || !ctx.symbol) { toast('尚未載入標的，無法開啟獨立圖表', 'err'); return; }
    var market = ctx.market || '';
    if (LAB_MARKETS.indexOf(market) < 0) { toast('獨立圖表不支援此市場（' + market + '）', 'err'); return; }
    var url = '/lw-lab.html?market=' + encodeURIComponent(market) + '&symbol=' + encodeURIComponent(ctx.symbol) + '&interval=' + encodeURIComponent(ctx.interval || '1d');
    var opened = null;
    try {
      opened = window.open(url, '_blank');
      // 不使用 noopener 特性字串：帶 noopener 時 window.open 一律回傳 null，會被誤判成彈出視窗被擋
      if (opened) { try { opened.opener = null; } catch (e) {} }
    } catch (e) { opened = null; }
    if (!opened) toast('瀏覽器擋下新視窗，請允許本頁開啟彈出視窗', 'err');
  }
  function ctxRows() {
    var total = drawingCount();
    var symbol = state.context && state.context.symbol ? state.context.symbol : '';
    var rows = [];
    var agent = ctxAgentRows();
    rows.push({ type: 'item', icon: '↗', label: '以獨立圖表開啟（Alt+O）', action: function () { openStandaloneChart(); } });
    rows.push({ type: 'sep' });
    rows.push({ type: 'title', text: 'AI 智能體' });
    rows.push({ type: 'item', icon: '✦', label: '問 AI 智能體...', action: function () { agentOpen(); } });
    rows.push({ type: 'item', icon: '✦', label: 'AI 快速分析', sub: agent.quickRows });
    rows.push({ type: 'item', icon: '✦', label: '自訂提問', sub: agent.customRows });
    rows.push({ type: 'sep' });
    rows.push({ type: 'item', icon: '✎', label: '新增畫線', sub: ctxDrawRows() });
    rows.push({ type: 'item', icon: '＋', label: '新增指標...', action: function () { openPanel('indicators'); } });
    rows.push({ type: 'sep' });
    rows.push({ type: 'title', text: '圖表畫線' });
    rows.push({ type: 'subtitle', text: total ? ('目前共 ' + total + ' 筆畫線') : '目前沒有畫線' });
    rows.push({ type: 'item', icon: '🔔', label: '畫線轉價格警示', sub: ctxDrawingAlertRows() });
    rows.push({ type: 'item', label: '一鍵清除全部畫線', disabled: !total, action: function () { doClearDrawings(''); } });
    var agentTotal = mainAgentMarkCount(symbol);
    rows.push({ type: 'item', label: '清除智能體畫線', disabled: !agentTotal, action: function () { doClearAgentDrawings(symbol); } });
    if (symbol) {
      var symCount = drawingCount(symbol);
      rows.push({ type: 'item', label: '只清除 ' + symbol + ' 的畫線', disabled: !symCount, action: function () { doClearDrawings(symbol); } });
    }
    return rows;
  }
  function doClearAgentDrawings(scopeSymbol) {
    var res = clearMainAgentDrawings(scopeSymbol);
    if (!res.removed) { toast('沒有可清除的智能體畫線', 'err'); return; }
    var scope = scopeSymbol ? ('（' + scopeSymbol + '）') : '';
    toast('已清除 ' + res.removed + ' 筆智能體畫線' + scope, 'sticky', { label: '復原', fn: function () { restoreDrawings(res.snapshot); toast('已復原 ' + res.removed + ' 筆智能體畫線' + scope); } });
  }
  function doClearDrawings(scopeSymbol) {
    var snapshot = clearDrawings(scopeSymbol);
    if (!snapshot) { toast('沒有可清除的畫線', 'err'); return; }
    var n = 0;
    snapshot.forEach(function (pair) { n += pair[2] || 0; });
    var scope = scopeSymbol ? ('（' + scopeSymbol + '）') : '';
    toast('已清除 ' + n + ' 筆畫線' + scope, 'sticky', { label: '復原', fn: function () { restoreDrawings(snapshot); toast('已復原 ' + n + ' 筆畫線' + scope); } });
  }
  function ctxBuild(rows, host, isSub) {
    host.textContent = '';
    rows.forEach(function (row) {
      if (row.type === 'title') { var t = document.createElement('div'); t.className = 'twe-ctx-title'; t.textContent = row.text; host.appendChild(t); return; }
      if (row.type === 'subtitle') { var st = document.createElement('div'); st.className = 'twe-ctx-subtitle'; st.textContent = row.text; host.appendChild(st); return; }
      if (row.type === 'sep') { var sep = document.createElement('div'); sep.className = 'twe-ctx-sep'; sep.setAttribute('role', 'separator'); host.appendChild(sep); return; }
      var b = document.createElement('button'); b.type = 'button'; b.className = 'twe-ctx-item'; b.setAttribute('role', 'menuitem');
      if (row.disabled) { b.disabled = true; b.setAttribute('aria-disabled', 'true'); }
      if (row.icon) { var ico = document.createElement('span'); ico.className = 'twe-ctx-ico'; ico.setAttribute('aria-hidden', 'true'); ico.textContent = row.icon; b.appendChild(ico); }
      var lb = document.createElement('span'); lb.className = 'twe-ctx-label'; lb.textContent = row.label; b.appendChild(lb);
      if (row.sub) {
        var ar = document.createElement('span'); ar.className = 'twe-ctx-arrow'; ar.setAttribute('aria-hidden', 'true'); ar.textContent = '›'; b.appendChild(ar);
        b.setAttribute('aria-haspopup', 'menu');
        b.addEventListener('mouseenter', function () { ctxOpenSub(row, b); });
        b.addEventListener('focus', function () { ctxOpenSub(row, b); });
        b.addEventListener('click', function (e) { e.stopPropagation(); ctxOpenSub(row, b); });
      } else {
        b.addEventListener('mouseenter', function () { if (!isSub) ctxCloseSub(); });
        b.addEventListener('click', function (e) {
          e.stopPropagation();
          ctxClose();
          if (row.action) { try { row.action(); } catch (err) { toast('選單動作失敗：' + (err && err.message ? err.message : err), 'err'); } }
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
    var open = ctxEl.querySelectorAll('.twe-ctx-item.open');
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
  function ctxOpenAt(x, y) {
    ctxEnsure();
    ctxBuild(ctxRows(), ctxEl, false);
    ctxCloseSub();
    ctxEl.hidden = false;
    var mw = ctxEl.offsetWidth, mh = ctxEl.offsetHeight;
    var left = Math.min(Math.max(8, x), Math.max(8, window.innerWidth - mw - 8));
    var top = Math.min(Math.max(8, y), Math.max(8, window.innerHeight - mh - 8));
    ctxEl.style.left = Math.round(left) + 'px';
    ctxEl.style.top = Math.round(top) + 'px';
    ctxIsOpen = true;
  }
  function onContextMenu(e) {
    var t = e.target;
    if (!t || !t.closest) return;
    if (!t.closest('.chart-shell.trading-chart')) return;
    e.preventDefault();
    state.ctxPoint = { x: e.clientX, y: e.clientY };
    ctxOpenAt(e.clientX, e.clientY);
  }
  // ---------- 未來區段長度（工具列輸入框）----------
  // 主圖表右側留出的未來空間長度，單位是「可視 K 線根數」的百分比。
  // app.js（tools/patch_future_space.mjs 注入）讀 localStorage["twFuturePct"]；
  // 這裡改值後寫回 localStorage 再派 "tw-future-pct" 事件，圖表就會重新計算寬度。
  var FUTURE_KEY = 'twFuturePct';
  var FUTURE_MIN = 0, FUTURE_MAX = 80, FUTURE_DEFAULT = 15;
  function readFuturePct() {
    var raw = null;
    try { raw = localStorage.getItem(FUTURE_KEY); } catch (err) {}
    // 沒設定過時 getItem 回傳 null，而 Number(null) 是 0 → 先擋掉 null 與空字串，否則預設值永遠不會生效。
    if (raw == null || raw === '') return FUTURE_DEFAULT;
    var v = Number(raw);
    return Number.isFinite(v) && v >= FUTURE_MIN && v <= FUTURE_MAX ? v : FUTURE_DEFAULT;
  }
  function onFutureChange(e) {
    var raw = e.target.value === '' ? NaN : Number(e.target.value);
    var v = Number.isFinite(raw) ? Math.max(FUTURE_MIN, Math.min(FUTURE_MAX, Math.round(raw))) : FUTURE_DEFAULT;
    try { localStorage.setItem(FUTURE_KEY, String(v)); } catch (err) {}
    e.target.value = String(v);
    try { window.dispatchEvent(new CustomEvent('tw-future-pct', { detail: v })); } catch (err) {}
  }
  function renderFutureCtl() {
    var host = document.querySelector('.trading-workspace .chart-toolbar');
    if (!host) return;
    var el = host.querySelector('.twe-future-ctl');
    if (!el) {
      el = document.createElement('div');
      el.className = 'twe-future-ctl';
      el.setAttribute('data-testid', 'future-space-control');
      el.innerHTML = '<label for="twe-future-pct">未來</label>' +
        '<input id="twe-future-pct" type="number" min="0" max="80" step="1" inputmode="numeric" aria-label="未來區段長度（百分比）">' +
        '<span class="twe-future-unit">%</span>';
      el.querySelector('input').addEventListener('change', onFutureChange);
      host.appendChild(el);
    }
    var input = el.querySelector('input');
    var cur = String(readFuturePct());
    if (document.activeElement !== input && input.value !== cur) input.value = cur;
  }
  function initFutureSpaceControl() {
    if (window.__twFutureCtl) return;
    window.__twFutureCtl = true;
    // 焦點在輸入框時，不要讓主程式的全域快捷鍵（例如 "/" 開搜尋）被數字鍵盤觸發。
    document.addEventListener('keydown', function (ev) {
      var t = ev.target;
      if (t && t.id === 'twe-future-pct') ev.stopPropagation();
    }, true);
    renderFutureCtl();
    var mo = new MutationObserver(function () { renderFutureCtl(); });
    try { mo.observe(document.body, { childList: true, subtree: true }); }
    catch (err) { console.warn('[tw] 未來區段控制項：MutationObserver 啟動失敗，改用 5 秒輪詢', err); }
    window.setInterval(renderFutureCtl, 5000);
  }
  // ---------- 啟動 ----------
  function boot() {
    ensureUI();
    initConclusionMask();
    initLiveStatus();
    initFutureSpaceControl();
    applyRedUp();
    initAlertPolling();
    var resizeRaf = 0;
    window.addEventListener('resize', function () { if (state.panel !== 'indicators' || resizeRaf) return; resizeRaf = requestAnimationFrame(function () { resizeRaf = 0; if (state.panel === 'indicators') drawIndicators(); }); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && state.panel) { var t = document.activeElement; if (t && /INPUT|SELECT|TEXTAREA/.test(t.tagName)) return; openPanel(null); } });
    // 快捷鍵 Alt+O：以獨立圖表開啟目前主介面的標的
    document.addEventListener('keydown', function (e) {
      if (!e.altKey || e.ctrlKey || e.shiftKey || e.metaKey) return;
      if (String(e.key || '').toLowerCase() !== 'o') return;
      var t = document.activeElement;
      if (t && (/INPUT|SELECT|TEXTAREA/.test(t.tagName) || t.isContentEditable)) return;
      e.preventDefault();
      openStandaloneChart();
    });
    document.addEventListener('contextmenu', onContextMenu, true);
    // 3.11.18：主程式新增／刪除畫線時，若警示面板正開著就刷新「把畫線轉成警示」的下拉清單，
    // 使用者不必關掉面板重開就能看到剛畫的那條線。
    window.addEventListener(DRAWINGS_EVENT, function () { if (state.panel === 'alerts') renderDrawAlertPicker(); });
  }
  // ===== 主介面結論遮罩（Tier 2 乙案：前端遮罩）=====
  // public/app.js 為外部預先建置的 minified bundle（repo 內無原始碼），改在 overlay 層
  // 把「方向／結構結論」換成中性說法；價位本身保留（3.11.9 已標示「（模擬參考）」）。
  // 只作用於下列面板，避免動到回測說明（其中的「偏多遇漲」是方法描述，不是結論）。
  var CONCLUSION_SCOPE = '.bias-card, .market-battle, .forecast-panel, .trade-setups-panel';
  var CONCLUSION_RULES = [
    [/結構偏多|結構偏空|結構均衡|結構無明顯偏向/g, '結構方向不評級'],
    [/主動買入佔優|主動賣出佔優/g, '方向不評級'],
    [/偏多|偏空|方向待明/g, '方向不評級'],
    [/突破後做多/g, '突破後入場參考'],
    [/跌破後做空/g, '跌破後入場參考'],
    [/回踩後做多/g, '回踩後入場參考'],
    [/反彈後做空/g, '反彈後入場參考'],
    [/Bullish structure|Bearish structure|Balanced structure/g, 'Structure direction not rated'],
    [/多空結構傾向/g, '多空結構參考'],
    [/Long \/ short bias/g, 'Long \/ short reference'],
    // 3.11.13：英文語系對稱。原本只認 bullish／bearish 單字（且要整個文字節點剛好等於它），
    // 但 app.js 實際產出的是組合句與標題（Daily bullish／Bull case／Buy after breakout…）→ 英文版幾乎沒遮到。
    [/Bull case|Bear case/g, 'Scenario not rated'],
    [/Buyers lead the tape|Sellers lead the tape/g, 'Tape flow not rated'],
    [/Buy after breakout/g, 'Entry reference after breakout'],
    [/Buy after pullback/g, 'Entry reference after pullback'],
    [/Short after breakdown/g, 'Entry reference after breakdown'],
    [/Short after rebound/g, 'Entry reference after rebound'],
    // 3.11.15：英文語系再對稱。app.js 的英文原文另有「View long/short setup」
    // （方案切換按鈕的 title 與摘要文字）與「unclear／undecided」（＝中文「方向待明」），
    // 原規則只認大寫的 "Long setup|Short setup" → 英文版仍會漏出多空結論。
    [/View (long|short) setup/gi, 'View setup reference'],
    [/Direction is unclear/gi, 'Direction is not rated'],
    [/Long setup|Short setup/gi, 'Setup reference'],
    [/\bunclear\b|\bundecided\b/gi, 'direction not rated'],
    [/\bbullish\b|\bbearish\b/gi, 'direction not rated'],
    // 3.11.13：結構信號名稱與方案方向標籤（中文版原本也漏網，
    // 與 README「不對個別證券輸出多空結論」的宣稱有落差）
    [/類三買/g, '型態參考'],
    [/(中樞|三)買觀察/g, '型態觀察參考'],
    [/(中樞|三)賣觀察/g, '型態觀察參考'],
    [/做多方案/g, '方案參考'],
    [/做空方案/g, '方案參考'],
    [/多方觀察/g, '場景參考'],
    [/空方觀察/g, '場景參考']
  ];
  var CONCLUSION_EXACT = ['bullish', 'bearish', 'Bullish', 'Bearish', 'unclear', 'undecided', 'Mixed'];
  function applyConclusionMask(text) {
    var s = String(text == null ? '' : text);
    var trimmed = s.trim();
    if (CONCLUSION_EXACT.indexOf(trimmed) >= 0) return 'direction not rated';
    var out = s;
    for (var i = 0; i < CONCLUSION_RULES.length; i++) out = out.replace(CONCLUSION_RULES[i][0], CONCLUSION_RULES[i][1]);
    return out;
  }
  var MASK_ATTRS = ['title', 'aria-label'];
  function scrubAttrs(el) {
    // 3.11.39：.battle-evidence 內的 title／aria-label 同樣不遮罩。
    if (!el || !el.getAttribute || (el.closest && el.closest('.battle-evidence'))) return;
    for (var a = 0; a < MASK_ATTRS.length; a++) {
      var v = el.getAttribute(MASK_ATTRS[a]);
      if (!v) continue;
      var out = applyConclusionMask(v);
      if (out !== v) el.setAttribute(MASK_ATTRS[a], out);
    }
  }
  function scrubConclusion(root) {
    if (!root) return;
    var el = root.nodeType === 1 ? root : root.parentElement;
    if (!el || !el.closest) return;
    var scope = el.matches && el.matches(CONCLUSION_SCOPE) ? el : el.closest(CONCLUSION_SCOPE);
    if (scope) {
      var walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT, null, false);
      var n;
      while ((n = walker.nextNode())) {
        var p = n.parentElement;
        // 3.11.39：K線依據三列（.battle-evidence）已獲使用者授權解除遮罩，方向與方向評級照實顯示。
        if (p && p.closest && p.closest('.battle-evidence')) continue;
        if (!p || p.tagName === 'SCRIPT' || p.tagName === 'STYLE') continue;
        var out = applyConclusionMask(n.nodeValue);
        if (out !== n.nodeValue) n.nodeValue = out;
      }
    }
    // 3.11.15：title／aria-label 也會把方向用語送到 tooltip 與螢幕閱讀器，
    // 只遮文字節點會漏掉（例如「View short setup」按鈕的 title）→ 屬性同樣要遮。
    var attrRoot = scope || el;
    scrubAttrs(attrRoot);
    var attrNodes = attrRoot.querySelectorAll ? attrRoot.querySelectorAll('[title],[aria-label]') : [];
    for (var k = 0; k < attrNodes.length; k++) scrubAttrs(attrNodes[k]);
  }
  function initConclusionMask() {
    if (window.__twConclusionMask) return;
    var queue = [], pending = false, retry = [];
    function flush() {
      pending = false;
      var items = queue.splice(0, queue.length);
      for (var i = 0; i < items.length; i++) {
        try { scrubConclusion(items[i]); }
        catch (e) {
          // 單一節點失敗不得讓整批待處理節點被丟棄：那些節點已經在 DOM 中、不會再觸發 mutation，
          // 一旦被吞掉就永遠不會再被遮罩（3.11.13 修：原本 splice 後逐筆處理，一筆例外會丟掉整批）。
          if (retry.length < 100) retry.push(items[i]);
          else console.warn('[tw] 結論遮罩：節點處理失敗且已達重試上限', e);
        }
      }
      if (retry.length) {
        var again = retry.splice(0, retry.length);
        for (var j = 0; j < again.length; j++) { try { scrubConclusion(again[j]); } catch (e) {} }
      }
    }
    function schedule(node) {
      if (!node || queue.indexOf(node) >= 0) return;
      queue.push(node);
      if (pending) return;
      pending = true;
      requestAnimationFrame(flush);
    }
    function scanAll() {
      var list = document.querySelectorAll(CONCLUSION_SCOPE);
      for (var i = 0; i < list.length; i++) scrubConclusion(list[i]);
      // 3.11.15：全頁掃一次 title／aria-label（結論面板外的按鈕提示也要乾淨）
      var all = document.querySelectorAll('[title],[aria-label]');
      for (var j = 0; j < all.length; j++) scrubAttrs(all[j]);
    }
    scanAll();
    var mo = new MutationObserver(function (records) {
      for (var i = 0; i < records.length; i++) {
        var r = records[i];
        if (r.type === 'characterData') { schedule(r.target.parentElement); continue; }
        for (var j = 0; j < r.addedNodes.length; j++) schedule(r.addedNodes[j]);
      }
    });
    var observed = true;
    try { mo.observe(document.body, { childList: true, subtree: true, characterData: true }); }
    catch (e) {
      // 遮罩不可靜默失效：observer 起不來就降級成輪詢補掃，並留下可觀測的痕跡。
      observed = false;
      console.warn('[tw] 結論遮罩：MutationObserver 啟動失敗，改用輪詢補掃', e);
    }
    if (!observed) window.setInterval(function () { try { scanAll(); } catch (e) {} }, 2000);
    window.__twConclusionMask = { scan: scanAll, scope: CONCLUSION_SCOPE, apply: applyConclusionMask, observerOk: observed };
  }
  // ===== 主介面即時報價狀態明示 =====
  // app.js 只在「有報價」時顯示 TWSE 最新報價那一行；休市、來源失效或本機服務未回應時，
  // 畫面不會說明原因，使用者只會看到靜態收盤價。這裡攔截 app.js 自己的 /api/live-quote 回應，
  // 只在 app 沒有顯示報價時補一行說明（不重複顯示、不改動 app.js 本體）。
  var liveWatch = { status: '', symbol: '', at: 0, failCount: 0, lastFailAt: 0, lastFailStatus: 0 };
  var LIVE_STATUS_INFO = {
    closed: { cls: 'warn', text: '目前休市 · 畫面顯示最後收盤價' },
    stale: { cls: 'warn', text: '即時報價來源暫不可用 · 畫面顯示最後收盤價' },
    unavailable: { cls: 'warn', text: '即時報價來源暫不可用 · 畫面顯示最後收盤價' },
    denied: { cls: 'warn', text: '目前行情源不提供實時報價 · 畫面顯示最後收盤價' },
    unconfigured: { cls: 'muted', text: '此市場未提供即時報價' },
    delayed: { cls: 'muted', text: '行情源提供的是延遲資料' },
    offline: { cls: 'err', text: '本機服務未回應 · 報價暫停（畫面保留最後資料）' }
  };
  function initLiveQuoteWatcher() {
    if (window.__twLiveWatcher) return;
    var orig = window.fetch;
    if (typeof orig !== 'function') return;
    window.fetch = function (input) {
      var p = orig.apply(this, arguments);
      var url = '';
      try { url = typeof input === 'string' ? input : (input && input.url) || ''; } catch (e) {}
      var pathname = '';
      try { pathname = new URL(url, location.href).pathname; } catch (e) {}
      if (pathname === '/api/live-quote') {
        p.then(function (res) {
          if (!res || !res.ok) { markLiveHttpFailure(res && res.status); return; }
          var clone = null;
          try { clone = res.clone(); } catch (e) { markLiveHttpFailure(0); return; }
          clone.text().then(function (txt) {
            var j = null;
            try { j = JSON.parse(txt); } catch (e) {}
            if (j && typeof j === 'object' && j.status) {
              liveWatch.status = String(j.status);
              liveWatch.symbol = String(j.symbol || '');
              liveWatch.at = Date.now();
              liveWatch.failCount = 0;
              renderLiveStatus();
            } else {
              // 回應格式不符預期：服務是活的，只是這次報價不可用 → 不得把狀態清成空字串。
              markLiveHttpFailure(res.status);
            }
          }).catch(function () { markLiveHttpFailure(0); });
        }).catch(function (e) {
          // 使用者主動中止（切標的／分頁隱藏／斷網重連）或逾時都不是「本機服務未回應」。
          // app.js 自己用 b===P 守衛排除 abort，這一層原本沒有 → 每次切標的都會閃紅字。
          if (e && (e.name === 'AbortError' || e.name === 'TimeoutError')) return;
          if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
          markLiveTransportFailure();
        });
      }
      return p;
    };
    window.__twLiveWatcher = liveWatch;
  }
  // 連線層失敗（fetch 被 reject）：服務可能真的沒在回應。連續 2 次才升級為 offline。
  function markLiveTransportFailure() {
    liveWatch.failCount = (liveWatch.failCount || 0) + 1;
    liveWatch.lastFailAt = Date.now();
    liveWatch.lastFailStatus = 0;
    if (liveWatch.failCount >= 2) liveWatch.status = 'offline';
    renderLiveStatus();
  }
  // HTTP 層失敗：服務是活的，只是這次報價不可用。不得抹掉先前正確的狀態。
  function markLiveHttpFailure(httpStatus) {
    liveWatch.lastFailAt = Date.now();
    liveWatch.lastFailStatus = httpStatus || 0;
    liveWatch.failCount = 0;
    if (liveWatch.status !== 'closed' && liveWatch.status !== 'unconfigured') liveWatch.status = 'unavailable';
    renderLiveStatus();
  }
  function liveStatusInfo() {
    if (!liveWatch.at && !liveWatch.lastFailAt) return null;
    var appLine = appQuoteLine();
    var hasAppQuote = !!(appLine && appLine.textContent && appLine.textContent.trim());
    var st = liveWatch.status;
    var sym = liveWatch.symbol ? liveWatch.symbol + '：' : '';
    if (st === 'quote') {
      if (hasAppQuote) return null;
      if (Date.now() - liveWatch.at > 45000) return { cls: 'warn', text: sym + '報價更新已暫停 · 畫面顯示最後收盤價' };
      return null;
    }
    if (st === 'offline') {
      var code = liveWatch.lastFailStatus ? '（HTTP ' + liveWatch.lastFailStatus + '）' : '';
      return { cls: 'err', text: sym + '本機服務未回應 · 報價暫停（畫面保留最後資料）' + code };
    }
    var hit = LIVE_STATUS_INFO[st];
    if (!hit) return null;
    if (st === 'closed' && hasAppQuote) return null;
    // app.js 自己已經用 .futures-access-line 說明「此行情源不提供即時報價／為延遲資料」時不再重複一行。
    if ((st === 'unconfigured' || st === 'delayed') && document.querySelector('.futures-access-line')) return null;
    return { cls: hit.cls, text: sym + hit.text };
  }
  // app.js 把 .source-quote-line 同時用在兩種元素：
  //   ①「正在顯示本機儲存的已完成K線」提示（role=status，沒有 <strong>）
  //   ②真正的報價列（含場站名 <strong> 與最新報價）
  // 原本用 querySelector 取第一個，會抓到①而誤判成「app 已經有報價」→ 狀態列反而不出聲。
  function appQuoteLine() {
    var list = document.querySelectorAll('.source-quote-line');
    for (var i = 0; i < list.length; i++) {
      var el = list[i];
      if (el.getAttribute('role') === 'status') continue;
      if (el.querySelector('strong')) return el;
    }
    return null;
  }
  function renderLiveStatus() {
    var host = document.querySelector('.quote-readings');
    if (!host) return;
    var el = host.querySelector('.twe-live-status');
    var info = liveStatusInfo();
    if (!info) { if (el && el.parentNode) el.parentNode.removeChild(el); return; }
    if (!el) {
      el = document.createElement('div');
      el.className = 'twe-live-status';
      host.appendChild(el);
    }
    el.className = 'twe-live-status ' + info.cls;
    if (el.getAttribute('data-text') !== info.text) {
      el.setAttribute('data-text', info.text);
      el.textContent = '';
      var dot = document.createElement('span');
      dot.className = 'twe-live-dot';
      el.appendChild(dot);
      el.appendChild(document.createTextNode(info.text));
    }
  }
  function initLiveStatus() {
    if (window.__twLiveStatus) return;
    window.__twLiveStatus = true;
    var timer = 0, beat = 0;
    function tick() { renderLiveStatus(); }
    var mo = new MutationObserver(function () {
      var host = document.querySelector('.quote-readings');
      if (host && !host.querySelector('.twe-live-status')) renderLiveStatus();
    });
    try { mo.observe(document.body, { childList: true, subtree: true }); }
    catch (e) { console.warn('[tw] 報價狀態列：MutationObserver 啟動失敗，改用 5 秒輪詢', e); }
    timer = window.setInterval(tick, 5000);
    // 心跳：app.js 在休市時最長 60 秒才輪詢一次，原本「本機服務未回應」要等那麼久才會出現。
    // 這裡自己每 15 秒打一次 /health，連續 2 次失敗才升級 → 最長約 30 秒可偵測到服務中斷。
    beat = window.setInterval(heartbeat, 15000);
    window.__twLiveStatusCleanup = function () {
      try { window.clearInterval(timer); } catch (e) {}
      try { window.clearInterval(beat); } catch (e) {}
    };
    renderLiveStatus();
    heartbeat();
  }
  function heartbeat() {
    var p;
    try { p = nativeFetch('/health', { cache: 'no-store' }); } catch (e) { markLiveTransportFailure(); return; }
    p.then(function (r) {
      if (!r || !r.ok) { markLiveTransportFailure(); return; }
      liveWatch.failCount = 0;
      if (liveWatch.status === 'offline') liveWatch.status = '';
      renderLiveStatus();
    }).catch(function (e) {
      if (e && (e.name === 'AbortError' || e.name === 'TimeoutError')) return;
      markLiveTransportFailure();
    });
  }
  // 於模組層安裝報價攔截層（不等 DOMContentLoaded）：app.js 是 type="module"（deferred），
  // 會先於 DOMContentLoaded 執行；等到 boot 才包裝會漏掉 app.js 的第一次 /api/live-quote 回應。
  initLiveQuoteWatcher();
  // 警示音效：瀏覽器自動播放政策要求先有使用者互動，於是第一次點擊／按鍵時無聲解鎖一次。
  try {
    document.addEventListener('pointerdown', unlockAlertSound, { once: true });
    document.addEventListener('keydown', unlockAlertSound, { once: true });
  } catch (e) {}
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
