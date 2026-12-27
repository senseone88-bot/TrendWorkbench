/* crypto-office.js：加密貨幣模擬交易戰情室（獨立頁面）
   資料全部走本機服務：/api/candles、/api/live-quote、/api/symbols、/api/paper*。
   不使用任何外部資源、不使用內嵌事件處理器（CSP 允許的只有同源腳本）。 */
(function () {
  'use strict';

  var LW = window.LightweightCharts;
  var IND = window.LWLabInd;
  var MARKET = 'crypto';
  var TIMEFRAMES = ['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w'];
  var FALLBACK_SYMBOLS = [
    { symbol: 'BTCUSDT', name: 'Bitcoin' },
    { symbol: 'ETHUSDT', name: 'Ethereum' },
    { symbol: 'SOLUSDT', name: 'Solana' }
  ];
  var POLL_MS = 8000;

  var state = {
    symbol: 'BTCUSDT',
    name: 'Bitcoin',
    interval: '1h',
    candles: [],
    ind: { ma: true, boll: false, rsi: false, macd: false },
    tab: 'positions',
    snapshot: null,
    loadToken: 0,
    paperEpoch: 0,
    allSymbols: [],
    symbolQuery: '',
    resultsIndex: -1
  };

  var chart = null;
  var series = { main: null, ma20: null, ma60: null, bollU: null, bollM: null, bollL: null, rsi: null, macdHist: null, macdDif: null, macdDea: null };

  function $(id) { return document.getElementById(id); }
  function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }
  function num(v, d) { var n = Number(v); return Number.isFinite(n) ? n.toLocaleString('en-US', { maximumFractionDigits: d == null ? 2 : d }) : '—'; }
  function signed(v, d, suffix) { var n = Number(v); if (!Number.isFinite(n)) return '—'; return (n > 0 ? '+' : '') + n.toLocaleString('en-US', { maximumFractionDigits: d == null ? 2 : d }) + (suffix || ''); }
  function amt(v) { var n = Number(v); if (!Number.isFinite(n)) return '—'; var d = (n !== 0 && Math.abs(n) < 0.01) ? 6 : 2; return (n > 0 ? '+' : '') + n.toLocaleString('en-US', { maximumFractionDigits: d }); }
  function cls(v) { var n = Number(v); return !Number.isFinite(n) ? '' : (n > 0 ? 'co-pos' : (n < 0 ? 'co-neg' : '')); }
  function when(iso) { if (!iso) return '—'; var d = new Date(iso); return isNaN(d.getTime()) ? String(iso) : d.toLocaleString('zh-TW', { hour12: false }); }

  function api(path, opts) {
    opts = opts || {};
    var headers = { Accept: 'application/json' };
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    var init = { method: opts.method || 'GET', headers: headers };
    if (opts.body !== undefined) init.body = JSON.stringify(opts.body);
    return fetch(path, init).then(function (r) {
      return r.text().then(function (text) {
        var data = null;
        try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
        if (!r.ok) throw new Error((data && data.error) || ('伺服器回應 ' + r.status));
        return data;
      });
    });
  }

  function setStatus(text, kind) { var el = $('co-status'); if (!el) return; el.textContent = text; el.setAttribute('data-state', kind || ''); }
  function setMsg(id, text, kind) { var el = $(id); if (!el) return; el.textContent = text || ''; if (kind) el.setAttribute('data-kind', kind); else el.removeAttribute('data-kind'); }

  // ---------- 圖表 ----------
  function lineOpts(extra) {
    var base = { priceScaleId: 'right', lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false };
    for (var k in extra) if (Object.prototype.hasOwnProperty.call(extra, k)) base[k] = extra[k];
    return base;
  }

  function initChart() {
    var el = $('co-chart');
    if (!LW || typeof LW.createChart !== 'function') { setMsg('co-chart-msg', '無法載入圖表套件（/vendor/lightweight-charts）。', 'err'); return false; }
    chart = LW.createChart(el, {
      autoSize: true,
      layout: { background: { type: LW.ColorType.Solid, color: '#0b1424' }, textColor: '#d7e5f5', fontSize: 11 },
      grid: { vertLines: { color: 'rgba(143,168,198,.08)' }, horzLines: { color: 'rgba(143,168,198,.08)' } },
      rightPriceScale: { borderColor: '#20324b', scaleMargins: { top: 0.08, bottom: 0.08 } },
      timeScale: { borderColor: '#20324b', timeVisible: true, secondsVisible: false, rightOffset: 4, barSpacing: 8, minBarSpacing: 0.5 },
      crosshair: { mode: LW.CrosshairMode.Normal },
      localization: { locale: 'zh-TW' }
    });
    series.main = chart.addSeries(LW.CandlestickSeries, {
      upColor: '#16c784', downColor: '#ef5563', wickUpColor: '#16c784', wickDownColor: '#ef5563',
      borderVisible: false, lastValueVisible: true, priceLineVisible: true
    }, 0);
    series.ma20 = chart.addSeries(LW.LineSeries, lineOpts({ color: '#f0a63a', lineWidth: 1.4 }), 0);
    series.ma60 = chart.addSeries(LW.LineSeries, lineOpts({ color: '#4f8cff', lineWidth: 1.4 }), 0);
    series.bollU = chart.addSeries(LW.LineSeries, lineOpts({ color: 'rgba(167,139,250,.85)', lineWidth: 1.1, lineStyle: LW.LineStyle.Dashed }), 0);
    series.bollM = chart.addSeries(LW.LineSeries, lineOpts({ color: 'rgba(167,139,250,.6)', lineWidth: 1 }), 0);
    series.bollL = chart.addSeries(LW.LineSeries, lineOpts({ color: 'rgba(167,139,250,.85)', lineWidth: 1.1, lineStyle: LW.LineStyle.Dashed }), 0);
    return true;
  }

  function ensureSubPanes() {
    if (!chart) return;
    if (state.ind.rsi && !series.rsi) {
      series.rsi = chart.addSeries(LW.LineSeries, lineOpts({ color: '#35c3d6', lineWidth: 1.4, lastValueVisible: true }), 1);
    }
    if (state.ind.macd && !series.macdHist) {
      series.macdHist = chart.addSeries(LW.HistogramSeries, { priceScaleId: 'right', lastValueVisible: false, priceLineVisible: false }, 2);
      series.macdDif = chart.addSeries(LW.LineSeries, lineOpts({ color: '#f0a63a', lineWidth: 1.3 }), 2);
      series.macdDea = chart.addSeries(LW.LineSeries, lineOpts({ color: '#4f8cff', lineWidth: 1.3 }), 2);
    }
  }

  function toLineData(list, values) {
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var v = values ? values[i] : null;
      if (v == null || !Number.isFinite(Number(v))) continue;
      out.push({ time: list[i].time, value: Number(v) });
    }
    return out;
  }

  function toHistData(list, values) {
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var v = values ? values[i] : null;
      if (v == null || !Number.isFinite(Number(v))) continue;
      out.push({ time: list[i].time, value: Number(v), color: Number(v) >= 0 ? 'rgba(22,199,132,.65)' : 'rgba(239,85,99,.65)' });
    }
    return out;
  }

  function applyIndicators() {
    if (!chart || !IND || typeof IND.computeIndicators !== 'function') return;
    var list = state.candles;
    var ind = IND.computeIndicators(list, { intraday: true });
    series.ma20.setData(state.ind.ma ? toLineData(list, ind.sma20) : []);
    series.ma60.setData(state.ind.ma ? toLineData(list, ind.sma60) : []);
    series.bollU.setData(state.ind.boll ? toLineData(list, ind.boll.upper) : []);
    series.bollM.setData(state.ind.boll ? toLineData(list, ind.boll.mid) : []);
    series.bollL.setData(state.ind.boll ? toLineData(list, ind.boll.lower) : []);
    ensureSubPanes();
    if (series.rsi) series.rsi.setData(state.ind.rsi ? toLineData(list, ind.rsi) : []);
    if (series.macdHist) {
      series.macdHist.setData(state.ind.macd ? toHistData(list, ind.macd.hist) : []);
      series.macdDif.setData(state.ind.macd ? toLineData(list, ind.macd.dif) : []);
      series.macdDea.setData(state.ind.macd ? toLineData(list, ind.macd.dea) : []);
    }
  }

  function renderOhlc() {
    var list = state.candles;
    var last = list.length ? list[list.length - 1] : null;
    $('co-ohlc-sym').textContent = state.symbol + ' · ' + state.interval;
    $('co-o').textContent = last ? num(last.open, 4) : '—';
    $('co-h').textContent = last ? num(last.high, 4) : '—';
    $('co-l').textContent = last ? num(last.low, 4) : '—';
    $('co-c').textContent = last ? num(last.close, 4) : '—';
    $('co-v').textContent = last ? num(last.volume, 2) : '—';
  }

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

  function loadCandles() {
    var token = ++state.loadToken;
    setMsg('co-chart-msg', '載入 K 線中…', '');
    var q = '/api/candles?market=' + encodeURIComponent(MARKET) + '&symbol=' + encodeURIComponent(state.symbol) + '&interval=' + encodeURIComponent(state.interval) + '&limit=500';
    return api(q).then(function (data) {
      if (token !== state.loadToken) return;
      if (!data || !data.instrument || !Array.isArray(data.candles)) throw new Error('伺服器回應缺少 instrument 或 candles。');
      var list = normalizeCandles(data.candles);
      if (!list.length) throw new Error('此標的目前沒有可用的 K 線資料。');
      state.candles = list;
      state.name = data.instrument.name || state.symbol;
      series.main.setData(list.map(function (c) { return { time: c.time, open: c.open, high: c.high, low: c.low, close: c.close }; }));
      applyIndicators();
      renderOhlc();
      setMsg('co-chart-msg', '已載入 ' + list.length + ' 根 K 線（' + (data.instrument.exchange || '交易所') + '）。', '');
      setStatus('已連線・' + state.symbol, 'ok');
    }).catch(function (e) {
      if (token !== state.loadToken) return;
      state.candles = [];
      try { series.main.setData([]); } catch (err) { /* ignore */ }
      applyIndicators();
      renderOhlc();
      setMsg('co-chart-msg', 'K 線載入失敗：' + e.message, 'err');
      setStatus('行情異常', 'err');
    });
  }

  // 切換目前標的：同步幣種下拉、載入 K 線並接著更新即時報價。
  // 持倉表格的「標的」欄與幣種下拉都走這裡，行為一致。
  function selectSymbol(sym) {
    if (!sym) return Promise.resolve();
    var changed = sym !== state.symbol;
    state.symbol = sym;
    state.name = sym;
    var sel = $('co-symbol');
    if (sel) {
      var has = false;
      for (var i = 0; i < sel.options.length; i++) { if (sel.options[i].value === sym) { has = true; break; } }
      if (!has) {
        // 持倉標的可能不在目前搜尋結果裡：補一個選項，維持下拉與圖表一致
        var opt = document.createElement('option');
        opt.value = sym;
        opt.textContent = sym + '（目前標的）';
        sel.appendChild(opt);
      }
      sel.value = sym;
    }
    if (changed) renderTable();
    return loadCandles().then(refreshLive);
  }

  function refreshLive() {
    var q = '/api/live-quote?market=' + encodeURIComponent(MARKET) + '&symbol=' + encodeURIComponent(state.symbol) + '&interval=' + encodeURIComponent(state.interval);
    return api(q).then(function (data) {
      var el = $('co-live');
      if (!data || data.status !== 'quote' || !data.quote || !(Number(data.quote.price) > 0)) { el.textContent = '即時報價：暫無'; return; }
      var price = Number(data.quote.price);
      el.textContent = '即時報價 ' + num(price, 4);
      var list = state.candles;
      if (list.length) {
        var last = list[list.length - 1];
        var t = Number(data.quote.time);
        if (Number.isFinite(t) && t > last.time) {
          list.push({ time: t, open: price, high: price, low: price, close: price, volume: 0 });
          series.main.update({ time: t, open: price, high: price, low: price, close: price });
        } else {
          last.close = price;
          if (price > last.high) last.high = price;
          if (price < last.low) last.low = price;
          series.main.update({ time: last.time, open: last.open, high: last.high, low: last.low, close: last.close });
        }
        renderOhlc();
      }
    }).catch(function () { var el = $('co-live'); if (el) el.textContent = '即時報價：暫無'; });
  }

  // ---------- 模擬帳戶 ----------
  function renderAccount() {
    var s = state.snapshot;
    if (!s) return;
    $('co-cash').textContent = num(s.cash, 2);
    var exposure = 0;
    (s.positions || []).forEach(function (p) {
      var mark = Number(p.mark != null ? p.mark : p.lastMark);
      var qty = Number(p.qty);
      if (Number.isFinite(mark) && Number.isFinite(qty)) exposure += Math.abs(mark * qty);
    });
    $('co-exposure').textContent = num(exposure, 2);
    var u = $('co-unrealized'); u.textContent = amt(s.unrealizedPnl); u.className = cls(s.unrealizedPnl);
    $('co-equity').textContent = num(s.equity, 2);
    var r = $('co-return'); r.textContent = signed(s.returnPct, 2, '%'); r.className = cls(s.returnPct);
    var risk = s.risk || {};
    var riskText = risk.tripped ? ('已觸發：' + (risk.tripReason || '')) : ('正常・回撤 ' + num(risk.drawdownPct, 2) + '%');
    var rk = $('co-risk'); rk.textContent = riskText; rk.className = risk.tripped ? 'co-neg' : '';
    $('co-n-pos').textContent = String((s.positions || []).length);
    $('co-n-ord').textContent = String((s.orders || []).length);
    $('co-n-trd').textContent = String((s.trades || []).length);
    renderTable();
  }

  function renderTable() {
    var s = state.snapshot;
    var wrap = $('co-table');
    if (!s || !wrap) return;
    var html = '';
    if (state.tab === 'positions') {
      var rows = s.positions || [];
      if (!rows.length) { wrap.innerHTML = '<div class="co-empty">目前沒有持倉。</div>'; return; }
      html = '<table class="co-table"><thead><tr><th>標的</th><th>方向</th><th>數量</th><th>進場價</th><th>現價</th><th>未實現</th><th>停損</th><th>停利</th><th>操作</th></tr></thead><tbody>';
      rows.forEach(function (p) {
        var mark = p.mark != null ? p.mark : p.lastMark;
        var isCrypto = p.market === MARKET;
        var isCurrent = isCrypto && p.symbol === state.symbol;
        var symCell = isCrypto
          ? '<button type="button" class="co-sym-link' + (isCurrent ? ' is-current' : '') + '" data-act="pick-symbol" data-symbol="' + esc(p.symbol) + '"' + (isCurrent ? ' aria-current="true"' : '') + ' title="切換圖表到此標的">' + esc(p.symbol) + '</button>'
          : '<span class="co-sym-plain" title="非加密貨幣持倉，請到主工作台查看">' + esc(p.symbol) + '</span>';
        html += '<tr data-pos-id="' + esc(p.id) + '">' +
          '<td>' + symCell + '</td>' +
          '<td>' + (p.side === 'short' ? '做空' : '做多') + '</td>' +
          '<td class="num">' + num(p.qty, 6) + '</td>' +
          '<td class="num">' + num(p.entryPrice, 4) + '</td>' +
          '<td class="num">' + (p.stale ? num(mark, 4) + '（最後已知）' : num(mark, 4)) + '</td>' +
          '<td class="num ' + cls(p.unrealized) + '">' + (p.unrealized == null ? '—' : amt(p.unrealized) + ' (' + signed(p.unrealizedPct, 2, '%') + ')' + (p.stale ? '（估）' : '')) + '</td>' +
          '<td><input type="number" step="any" min="0" data-sl value="' + esc(p.stopLoss == null ? '' : p.stopLoss) + '"></td>' +
          '<td><input type="number" step="any" min="0" data-tp value="' + esc(p.takeProfit == null ? '' : p.takeProfit) + '"></td>' +
          '<td><button type="button" class="co-btn" data-act="save-stops">儲存</button> <button type="button" class="co-btn co-danger" data-act="close-pos">平倉</button></td>' +
          '</tr>';
      });
      html += '</tbody></table>';
    } else if (state.tab === 'orders') {
      var orders = s.orders || [];
      if (!orders.length) { wrap.innerHTML = '<div class="co-empty">目前沒有委託。</div>'; return; }
      html = '<table class="co-table"><thead><tr><th>標的</th><th>方向</th><th>限價</th><th>數量</th><th>建立時間</th><th>狀態</th><th>操作</th></tr></thead><tbody>';
      orders.forEach(function (o) {
        html += '<tr data-order-id="' + esc(o.id) + '">' +
          '<td>' + esc(o.symbol) + '</td>' +
          '<td>' + (o.side === 'short' ? '做空' : '做多') + '</td>' +
          '<td class="num">' + num(o.limitPrice, 4) + '</td>' +
          '<td class="num">' + num(o.qty, 6) + '</td>' +
          '<td>' + esc(when(o.createdAt)) + '</td>' +
          '<td>' + esc(o.lastError || '等待成交') + '</td>' +
          '<td><button type="button" class="co-btn" data-act="cancel-order">取消</button></td>' +
          '</tr>';
      });
      html += '</tbody></table>';
    } else {
      var trades = s.trades || [];
      if (!trades.length) { wrap.innerHTML = '<div class="co-empty">目前沒有成交紀錄。</div>'; return; }
      html = '<table class="co-table"><thead><tr><th>時間</th><th>標的</th><th>動作</th><th>方向</th><th>數量</th><th>價格</th><th>已實現盈虧</th><th>原因</th></tr></thead><tbody>';
      trades.forEach(function (t) {
        html += '<tr>' +
          '<td>' + esc(when(t.at)) + '</td>' +
          '<td>' + esc(t.symbol) + '</td>' +
          '<td>' + (t.action === 'close' ? '平倉' : '開倉') + '</td>' +
          '<td>' + (t.side === 'short' ? '做空' : '做多') + '</td>' +
          '<td class="num">' + num(t.qty, 6) + '</td>' +
          '<td class="num">' + num(t.price, 4) + '</td>' +
          '<td class="num ' + cls(t.realizedPnl) + '">' + (t.realizedPnl == null ? '—' : signed(t.realizedPnl, 2)) + '</td>' +
          '<td>' + esc(t.reason || '') + '</td>' +
          '</tr>';
      });
      html += '</tbody></table>';
    }
    wrap.innerHTML = html;
  }

  function applySnapshot(snapshot) {
    if (!snapshot) return;
    state.paperEpoch++;
    state.snapshot = snapshot;
    setMsg('co-paper-msg', '帳戶更新於 ' + when(snapshot.asOf || snapshot.updatedAt) + (snapshot.lastEngineError ? '・引擎訊息：' + snapshot.lastEngineError : ''), snapshot.lastEngineError ? 'err' : '');
    renderAccount();
  }

  function refreshPaper() {
    var ep = ++state.paperEpoch;
    return api('/api/paper').then(function (data) {
      if (ep !== state.paperEpoch) return;
      applySnapshot(data);
    }).catch(function (e) {
      setMsg('co-paper-msg', '帳戶資料取得失敗：' + e.message, 'err');
    });
  }

  function submitOrder(ev) {
    ev.preventDefault();
    var sideEl = document.querySelector('input[name="co-side"]:checked');
    var side = sideEl ? sideEl.value : 'long';
    var type = $('co-type').value;
    var qty = Number($('co-qty').value);
    if (!Number.isFinite(qty) || qty <= 0) { setMsg('co-order-msg', '數量必須大於 0。', 'err'); return; }
    var body = { market: MARKET, symbol: state.symbol, name: state.name, interval: state.interval, side: side, type: type, qty: qty };
    if (type === 'limit') {
      var limRaw = $('co-limit').value.trim(), lim = Number(limRaw);
      if (limRaw === '' || !Number.isFinite(lim) || lim <= 0) { setMsg('co-order-msg', '限價單請填寫大於 0 的限價。', 'err'); return; }
      body.limitPrice = lim;
    }
    var slRaw = $('co-sl').value.trim(), tpRaw = $('co-tp').value.trim();
    body.stopLoss = slRaw === '' ? null : Number(slRaw);
    body.takeProfit = tpRaw === '' ? null : Number(tpRaw);
    var btn = $('co-submit'); btn.disabled = true;
    setMsg('co-order-msg', '送出中…', '');
    api('/api/paper/order', { method: 'POST', body: body }).then(function (res) {
      if (!res || !res.snapshot) throw new Error('伺服器回應格式無效');
      applySnapshot(res.snapshot);
      var kind = res.result && res.result.kind;
      setMsg('co-order-msg', kind === 'order' ? '已送出限價委託。' : '已以市價成交（' + num(res.result && res.result.price, 4) + '）。', 'ok');
    }).catch(function (e) {
      setMsg('co-order-msg', '下單失敗：' + e.message, 'err');
    }).then(function () { btn.disabled = false; });
  }

  function onTableClick(ev) {
    var btn = ev.target.closest ? ev.target.closest('[data-act]') : null;
    if (!btn) return;
    var act = btn.getAttribute('data-act');
    if (act === 'pick-symbol') { selectSymbol(btn.getAttribute('data-symbol')); return; }
    var row = btn.closest('tr');
    if (!row) return;
    if (act === 'close-pos') {
      var id = row.getAttribute('data-pos-id');
      btn.disabled = true;
      api('/api/paper/close', { method: 'POST', body: { positionId: id } }).then(function (res) {
        applySnapshot(res.snapshot);
        setMsg('co-order-msg', '已平倉。', 'ok');
      }).catch(function (e) { setMsg('co-order-msg', '平倉失敗：' + e.message, 'err'); })
        .then(function () { btn.disabled = false; });
    } else if (act === 'cancel-order') {
      var oid = row.getAttribute('data-order-id');
      btn.disabled = true;
      api('/api/paper/cancel', { method: 'POST', body: { id: oid } }).then(function (res) {
        applySnapshot(res.snapshot);
        setMsg('co-order-msg', '已取消委託。', 'ok');
      }).catch(function (e) { setMsg('co-order-msg', '取消失敗：' + e.message, 'err'); })
        .then(function () { btn.disabled = false; });
    } else if (act === 'save-stops') {
      var slInput = row.querySelector('[data-sl]'), tpInput = row.querySelector('[data-tp]');
      var pid = row.getAttribute('data-pos-id');
      var slRaw = slInput ? slInput.value.trim() : '', tpRaw = tpInput ? tpInput.value.trim() : '';
      btn.disabled = true;
      api('/api/paper/position', { method: 'POST', body: { id: pid, stopLoss: slRaw === '' ? null : Number(slRaw), takeProfit: tpRaw === '' ? null : Number(tpRaw) } }).then(function (res) {
        applySnapshot(res.snapshot);
        setMsg('co-order-msg', '已更新停損／停利。', 'ok');
      }).catch(function (e) { setMsg('co-order-msg', '更新失敗：' + e.message, 'err'); })
        .then(function () { btn.disabled = false; });
    }
  }

  function armButton(btn, armedText, onConfirm) {
    if (btn.getAttribute('data-armed') === '1') { onConfirm(); return; }
    var original = btn.textContent;
    btn.setAttribute('data-armed', '1');
    btn.textContent = armedText;
    setTimeout(function () { if (btn.getAttribute('data-armed') === '1') { btn.removeAttribute('data-armed'); btn.textContent = original; } }, 4000);
  }

  // 一鍵平倉只平「加密貨幣」持倉：模擬帳戶是共用的，其他市場（台股／美股…）的部位
  // 仍會顯示在這裡，但不會被這個按鈕動到，要平請到主工作台的模擬交易面板。
  function closeAllPositions() {
    var btn = $('co-close-all');
    armButton(btn, '確認平倉（僅加密貨幣）', function () {
      var snap = state.snapshot || {};
      var ids = (snap.positions || []).filter(function (p) { return p && p.market === MARKET; }).map(function (p) { return p.id; });
      btn.removeAttribute('data-armed'); btn.textContent = '一鍵平倉（僅加密）'; btn.disabled = true;
      if (!ids.length) { setMsg('co-order-msg', '目前沒有加密貨幣持倉可平倉。', ''); btn.disabled = false; return; }
      var done = 0, failedCount = 0, lastErr = '';
      var chain = Promise.resolve();
      ids.forEach(function (id) {
        chain = chain.then(function () {
          return api('/api/paper/close', { method: 'POST', body: { positionId: id } }).then(function (res) {
            if (res && res.snapshot) applySnapshot(res.snapshot);
            done++;
          }).catch(function (e) { failedCount++; lastErr = e.message; });
        });
      });
      chain.then(function () {
        if (failedCount) setMsg('co-order-msg', '已平倉 ' + done + ' 筆，' + failedCount + ' 筆失敗：' + lastErr, 'err');
        else setMsg('co-order-msg', '已平倉 ' + done + ' 筆加密貨幣持倉。', 'ok');
      }).then(function () { btn.disabled = false; });
    });
  }

  function resetAccount() {
    var btn = $('co-reset');
    armButton(btn, '確認重設（清除持倉與紀錄）', function () {
      btn.removeAttribute('data-armed'); btn.textContent = '重設模擬帳戶'; btn.disabled = true;
      api('/api/paper/reset', { method: 'POST', body: { initialCash: 100000 } }).then(function (res) {
        applySnapshot(res.snapshot);
        setMsg('co-order-msg', '已重設模擬帳戶（初始本金 100,000）。', 'ok');
      }).catch(function (e) { setMsg('co-order-msg', '重設失敗：' + e.message, 'err'); })
        .then(function () { btn.disabled = false; });
    });
  }

  // ---------- 介面初始化 ----------
  function loadSymbols() {
    return api('/api/symbols?market=' + encodeURIComponent(MARKET)).then(function (data) {
      var rows = data && Array.isArray(data.symbols) ? data.symbols : [];
      if (!rows.length) return FALLBACK_SYMBOLS;
      return rows.filter(function (r) { return r && r.symbol; }).slice(0, 800);
    }).catch(function () { return FALLBACK_SYMBOLS; });
  }

  function matchSymbol(r, q) {
    if (!q) return true;
    var hay = (String(r.symbol) + ' ' + String(r.name || '')).toLowerCase();
    return hay.indexOf(q) >= 0;
  }

  // rows：完整清單；query：搜尋關鍵字（代碼或名稱，不分大小寫）
  function fillSymbols(rows, query) {
    var sel = $('co-symbol');
    var q = String(query == null ? '' : query).trim().toLowerCase();
    sel.textContent = '';
    var seen = {};
    var matched = [];
    var total = 0;
    rows.forEach(function (r) {
      var sym = String(r && r.symbol ? r.symbol : '');
      if (!sym || seen[sym]) return;
      seen[sym] = 1;
      total++;
      if (matchSymbol(r, q)) matched.push({ symbol: sym, name: r.name || '' });
    });
    matched.forEach(function (r) {
      var opt = document.createElement('option');
      opt.value = r.symbol;
      opt.textContent = r.symbol + (r.name ? ' · ' + r.name : '');
      sel.appendChild(opt);
    });
    if (!matched.length) {
      // 沒有符合的標的：只放一個停用的提示選項，狀態與圖表維持不變
      var none = document.createElement('option');
      none.value = '';
      none.textContent = q ? '找不到符合的幣種' : '沒有可用幣種';
      none.disabled = true;
      none.selected = true;
      sel.appendChild(none);
    } else {
      var hasCurrent = matched.some(function (r) { return r.symbol === state.symbol; });
      if (!hasCurrent) {
        // 過濾後不含目前標的：補上目前標的，維持選取值與狀態一致
        var cur = document.createElement('option');
        cur.value = state.symbol;
        cur.textContent = state.symbol + '（目前標的）';
        sel.appendChild(cur);
      }
      sel.value = state.symbol;
    }
    var cnt = $('co-symbol-count');
    if (cnt) cnt.textContent = q ? ('符合 ' + matched.length + ' / ' + total + ' 檔') : ('共 ' + total + ' 檔');
    renderResults(matched, q);
  }

  // 搜尋結果清單：打字時直接顯示在搜尋框下方，點一下就切換標的（不必另外點開原生下拉）。
  var RESULT_CAP = 50;
  function hideResults() {
    var box = $('co-symbol-results');
    state.resultsIndex = -1;
    if (box) box.hidden = true;
  }
  function renderResults(matched, q) {
    var box = $('co-symbol-results');
    if (!box) return;
    state.resultsIndex = -1;
    if (!q) { box.textContent = ''; box.hidden = true; return; }
    var list = matched || [];
    var html = '';
    if (!list.length) {
      html = '<div class="co-result-empty">找不到符合的幣種</div>';
    } else {
      list.slice(0, RESULT_CAP).forEach(function (r) {
        html += '<button type="button" class="co-result' + (r.symbol === state.symbol ? ' is-current' : '') + '" role="option" data-symbol="' + esc(r.symbol) + '">' + esc(r.symbol) + (r.name ? ' · ' + esc(r.name) : '') + '</button>';
      });
      if (list.length > RESULT_CAP) html += '<div class="co-result-more">還有 ' + (list.length - RESULT_CAP) + ' 筆，請輸入更多關鍵字</div>';
    }
    box.innerHTML = html;
    box.hidden = false;
  }
  function fillTimeframes() {
    var box = $('co-tf');
    box.textContent = '';
    TIMEFRAMES.forEach(function (tf) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = tf;
      b.setAttribute('data-tf', tf);
      b.setAttribute('aria-pressed', tf === state.interval ? 'true' : 'false');
      box.appendChild(b);
    });
  }

  function bind() {
    $('co-symbol').addEventListener('change', function () {
      var picked = $('co-symbol').value;
      if (!picked) return;
      selectSymbol(picked);
    });
    var search = $('co-symbol-search');
    if (search) {
      search.addEventListener('input', function () {
        state.symbolQuery = search.value;
        fillSymbols(state.allSymbols, state.symbolQuery);
      });
      search.addEventListener('keydown', function (ev) {
        var box = $('co-symbol-results');
        var items = box ? box.querySelectorAll('[data-symbol]') : [];
        if (ev.key === 'Enter') {
          ev.preventDefault();
          if (!String(state.symbolQuery || '').trim()) return;
          if (items.length && state.resultsIndex >= 0 && items[state.resultsIndex]) {
            var hit = items[state.resultsIndex].getAttribute('data-symbol');
            hideResults();
            selectSymbol(hit);
            return;
          }
          var sel = $('co-symbol');
          for (var i = 0; i < sel.options.length; i++) {
            var o = sel.options[i];
            if (o.disabled || !o.value || o.value === state.symbol) continue;
            sel.value = o.value;
            sel.dispatchEvent(new Event('change', { bubbles: true }));
            break;
          }
          hideResults();
        } else if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
          if (!items.length) return;
          ev.preventDefault();
          var idx = state.resultsIndex;
          idx = ev.key === 'ArrowDown' ? Math.min(items.length - 1, idx + 1) : Math.max(0, idx - 1);
          state.resultsIndex = idx;
          Array.prototype.forEach.call(items, function (el, i) { el.classList.toggle('is-active', i === idx); });
          if (items[idx].scrollIntoView) items[idx].scrollIntoView({ block: 'nearest' });
        } else if (ev.key === 'Escape') {
          if (!search.value) return;
          search.value = '';
          state.symbolQuery = '';
          fillSymbols(state.allSymbols, '');
        }
      });
      search.addEventListener('focus', function () {
        if (String(state.symbolQuery || '').trim()) fillSymbols(state.allSymbols, state.symbolQuery);
      });
      search.addEventListener('blur', function () { setTimeout(hideResults, 200); });
    }
    var resultsBox = $('co-symbol-results');
    if (resultsBox) {
      // mousedown 先擋掉預設行為，避免輸入框先失焦而讓清單消失
      resultsBox.addEventListener('mousedown', function (ev) { ev.preventDefault(); });
      resultsBox.addEventListener('click', function (ev) {
        var b = ev.target.closest ? ev.target.closest('[data-symbol]') : null;
        if (!b) return;
        hideResults();
        selectSymbol(b.getAttribute('data-symbol'));
      });
    }
    $('co-tf').addEventListener('click', function (ev) {
      var b = ev.target.closest ? ev.target.closest('[data-tf]') : null;
      if (!b) return;
      state.interval = b.getAttribute('data-tf');
      Array.prototype.forEach.call($('co-tf').querySelectorAll('button'), function (x) {
        x.setAttribute('aria-pressed', x.getAttribute('data-tf') === state.interval ? 'true' : 'false');
      });
      loadCandles().then(refreshLive);
    });
    document.querySelector('.co-controls').addEventListener('click', function (ev) {
      var b = ev.target.closest ? ev.target.closest('[data-ind]') : null;
      if (!b) return;
      var key = b.getAttribute('data-ind');
      state.ind[key] = !state.ind[key];
      b.setAttribute('aria-pressed', state.ind[key] ? 'true' : 'false');
      applyIndicators();
    });
    $('co-type').addEventListener('change', function () {
      $('co-limit-wrap').hidden = $('co-type').value !== 'limit';
    });
    $('co-order-form').addEventListener('submit', submitOrder);
    $('co-table').addEventListener('click', onTableClick);
    $('co-close-all').addEventListener('click', closeAllPositions);
    $('co-reset').addEventListener('click', resetAccount);
    document.querySelector('.co-tabbar').addEventListener('click', function (ev) {
      var b = ev.target.closest ? ev.target.closest('[data-tab]') : null;
      if (!b) return;
      state.tab = b.getAttribute('data-tab');
      Array.prototype.forEach.call(document.querySelectorAll('.co-tabbar [data-tab]'), function (x) {
        x.setAttribute('aria-selected', x.getAttribute('data-tab') === state.tab ? 'true' : 'false');
      });
      renderTable();
    });
    document.querySelector('.co-top-right').addEventListener('click', function (ev) {
      var b = ev.target.closest ? ev.target.closest('[data-theme-btn]') : null;
      if (!b) return;
      var theme = b.getAttribute('data-theme-btn');
      document.body.setAttribute('data-theme', theme);
      Array.prototype.forEach.call(document.querySelectorAll('[data-theme-btn]'), function (x) {
        x.setAttribute('aria-pressed', x.getAttribute('data-theme-btn') === theme ? 'true' : 'false');
      });
      try { localStorage.setItem('co-theme', theme); } catch (e) { /* 忽略 */ }
    });
  }

  function init() {
    try { var saved = localStorage.getItem('co-theme'); if (saved) document.body.setAttribute('data-theme', saved); } catch (e) { /* 忽略 */ }
    Array.prototype.forEach.call(document.querySelectorAll('[data-theme-btn]'), function (x) {
      x.setAttribute('aria-pressed', x.getAttribute('data-theme-btn') === document.body.getAttribute('data-theme') ? 'true' : 'false');
    });
    fillTimeframes();
    bind();
    if (!initChart()) return;
    loadSymbols().then(function (rows) {
      state.allSymbols = rows;
      fillSymbols(state.allSymbols, state.symbolQuery);
      return loadCandles();
    }).then(refreshLive);
    refreshPaper();
    setInterval(refreshPaper, POLL_MS);
    setInterval(refreshLive, POLL_MS);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
