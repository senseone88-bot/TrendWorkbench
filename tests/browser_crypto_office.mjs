// 加密貨幣模擬交易戰情室（public/crypto-office.html）— 路線 B
//
// 驗收重點：
//   1. 頁面在既有 CSP 下可運作（沒有任何 CSP 違規、沒有未捕捉例外）
//   2. 沒有任何外部請求（全部同源；設計稿原本的 CDN 與直接打 Binance 都不允許）
//   3. 圖表、幣種選單、週期、帳戶數字都真的渲染出來
//   4. 下單 → 停損停利 → 一鍵全部平倉（兩段式確認）→ 分頁 → 指標子窗格 → 限價委託 → 主題 → 重設帳戶
//
// 這支測試不攔截任何 /api/*：直接用真實服務與真實上游。
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.env.TW_ROOT || process.cwd();
const NODE = process.env.TW_NODE || process.execPath;
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 43993, CDP = 9391, base = 'http://127.0.0.1:' + PORT;
const dataDir = mkdtempSync(join(tmpdir(), 'co-office-'));
const profile = mkdtempSync(join(tmpdir(), 'co-office-chrome-'));

const out = [];
const check = (n, c, i = '') => { out.push([c ? 'PASS' : 'FAIL', n, i]); console.log((c ? 'PASS ' : 'FAIL ') + n + (i ? ' | ' + i : '')); };

let server, chrome, ws, id = 0;
const pending = new Map();
const errs = [];
const cspErrors = [];
const reqUrls = [];
const send = (method, params = {}) => new Promise((resolve, reject) => { const i = ++id; pending.set(i, { resolve, reject }); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async expr => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result?.value;
};
const waitFor = async (expr, ok, tries = 80, ms = 500) => {
  let v = null;
  for (let i = 0; i < tries; i++) { await delay(ms); try { v = await ev(expr); } catch {} if (ok(v)) return v; }
  return v;
};

// 頁面端腳本一律寫成自足函式再用 toString() 送出（不可引用外層變數）。
function pageReady() { return !!document.getElementById('co-chart'); }
function chartReady() { return !!document.querySelector('#co-chart canvas'); }
function canvasCount() { return document.querySelectorAll('#co-chart canvas').length; }
function uiState() {
  return {
    symbols: document.getElementById('co-symbol') ? document.getElementById('co-symbol').options.length : 0,
    tf: document.querySelectorAll('#co-tf [data-tf]').length,
    cash: (document.getElementById('co-cash') || {}).textContent || '',
    equity: (document.getElementById('co-equity') || {}).textContent || '',
    status: (document.getElementById('co-status') || {}).textContent || '',
    chartMsg: (document.getElementById('co-chart-msg') || {}).textContent || '',
    nPos: (document.getElementById('co-n-pos') || {}).textContent || '',
    theme: document.body.getAttribute('data-theme')
  };
}
function submitOrder(qty) {
  var q = document.getElementById('co-qty');
  if (!q) return false;
  q.value = String(qty);
  var form = document.getElementById('co-order-form');
  form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
  return true;
}
function placeLimit(qty, price) {
  var q = document.getElementById('co-qty'), sel = document.getElementById('co-type'), lim = document.getElementById('co-limit');
  if (!q || !sel || !lim) return false;
  sel.value = 'limit';
  sel.dispatchEvent(new Event('change', { bubbles: true }));
  q.value = String(qty);
  lim.value = String(price);
  document.getElementById('co-order-form').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
  return true;
}
function orderMsg() {
  var el = document.getElementById('co-order-msg');
  return el ? { text: el.textContent || '', kind: el.getAttribute('data-kind') } : null;
}
function closeAllLabel() { var b = document.getElementById('co-close-all'); return b ? { text: b.textContent, armed: b.getAttribute('data-armed') } : null; }
function clickCloseAll() { var b = document.getElementById('co-close-all'); if (!b) return false; b.click(); return true; }
function resetLabel() { var b = document.getElementById('co-reset'); return b ? { text: b.textContent, armed: b.getAttribute('data-armed') } : null; }
function clickReset() { var b = document.getElementById('co-reset'); if (!b) return false; b.click(); return true; }
function clickTab(name) {
  var b = document.querySelector('.co-tabbar [data-tab="' + name + '"]');
  if (!b) return false;
  b.click();
  return true;
}
function tabState() {
  var b = document.querySelector('.co-tabbar [data-tab][aria-selected="true"]');
  return b ? b.getAttribute('data-tab') : null;
}
function tableText() { var t = document.getElementById('co-table'); return t ? (t.textContent || '').slice(0, 200) : ''; }
function nRows() { return document.querySelectorAll('#co-table tbody tr').length; }
function cancelFirstOrder() {
  var b = document.querySelector('#co-table [data-act="cancel-order"]');
  if (!b) return false;
  b.click();
  return true;
}
function saveStops(sl, tp) {
  var row = document.querySelector('#co-table tbody tr');
  if (!row) return false;
  var s = row.querySelector('[data-sl]'), t = row.querySelector('[data-tp]');
  if (!s || !t) return false;
  s.value = String(sl);
  t.value = String(tp);
  var b = row.querySelector('[data-act="save-stops"]');
  if (!b) return false;
  b.click();
  return true;
}
function firstPosition() {
  return fetch('/api/paper').then(function (r) { return r.json(); }).then(function (s) {
    var p = (s.positions || [])[0];
    return p ? { id: p.id, symbol: p.symbol, side: p.side, entry: Number(p.entryPrice), stopLoss: p.stopLoss == null ? null : Number(p.stopLoss), takeProfit: p.takeProfit == null ? null : Number(p.takeProfit) } : null;
  });
}
function positionSymbolButtons() {
  return Array.prototype.map.call(document.querySelectorAll('#co-table [data-act="pick-symbol"]'), function (b) {
    return { symbol: b.getAttribute('data-symbol'), text: b.textContent, current: b.getAttribute('aria-current') };
  });
}
function clickPositionSymbol(sym) {
  var b = document.querySelector('#co-table [data-act="pick-symbol"][data-symbol="' + sym + '"]');
  if (!b) return false;
  b.click();
  return true;
}
function pickSymbol(sym) {
  var sel = document.getElementById('co-symbol');
  if (!sel) return false;
  var found = false;
  for (var i = 0; i < sel.options.length; i++) { if (sel.options[i].value === sym) { found = true; break; } }
  if (!found) return false;
  sel.value = sym;
  sel.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
}
function lastClose() {
  var sel = document.getElementById('co-symbol');
  var sym = sel ? sel.value : 'BTCUSDT';
  return fetch('/api/candles?market=crypto&symbol=' + encodeURIComponent(sym) + '&interval=1h&limit=2')
    .then(function (r) { return r.json(); })
    .then(function (j) { var c = (j.candles || [])[(j.candles || []).length - 1]; return c ? Number(c.close) : null; });
}
function toggleInd(name) { var b = document.querySelector('[data-ind="' + name + '"]'); if (!b) return false; b.click(); return true; }
function indState(name) { var b = document.querySelector('[data-ind="' + name + '"]'); return b ? b.getAttribute('aria-pressed') : null; }
function clickTheme(name) {
  var b = document.querySelector('[data-theme-btn="' + name + '"]');
  if (!b) return false;
  b.click();
  return true;
}
function entryLink() {
  var a = document.querySelector('a[href="/crypto-office.html"]');
  return a ? { ok: true, text: a.textContent, href: a.getAttribute('href') } : { ok: false };
}
function clickEntry() {
  var a = document.querySelector('a[href="/crypto-office.html"]');
  if (!a) return false;
  a.click();
  return true;
}
function hasSearch() { return !!document.getElementById('co-symbol-search'); }
function typeSearch(q) {
  var el = document.getElementById('co-symbol-search');
  if (!el) return false;
  el.value = String(q);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
}
function resultsState() {
  var box = document.getElementById('co-symbol-results');
  if (!box) return null;
  var items = Array.prototype.map.call(box.querySelectorAll('[data-symbol]'), function (b) {
    return { symbol: b.getAttribute('data-symbol'), text: b.textContent, current: b.classList.contains('is-current') };
  });
  var none = box.querySelector('.co-result-empty');
  var more = box.querySelector('.co-result-more');
  return { hidden: !!box.hidden, n: items.length, items: items, empty: none ? none.textContent : '', more: more ? more.textContent : '' };
}
function clickResult(sym) {
  var b = document.querySelector('#co-symbol-results [data-symbol="' + sym + '"]');
  if (!b) return false;
  b.click();
  return true;
}
function searchRect() {
  var s = document.getElementById('co-symbol-search');
  if (!s) return null;
  var r = s.getBoundingClientRect();
  return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
}
function pressSearchKey(key) {
  var el = document.getElementById('co-symbol-search');
  if (!el) return false;
  el.dispatchEvent(new KeyboardEvent('keydown', { key: String(key), bubbles: true, cancelable: true }));
  return true;
}
function searchState() {
  var sel = document.getElementById('co-symbol');
  var cnt = document.getElementById('co-symbol-count');
  var opts = sel ? Array.prototype.map.call(sel.options, function (o) { return { v: o.value, t: o.textContent, d: !!o.disabled }; }) : [];
  return { n: opts.length, opts: opts, count: cnt ? cnt.textContent : '', value: sel ? sel.value : '' };
}

// 帶參數的頁面端呼叫：參數以 JSON 內嵌進運算式，避免 CDP 端無法傳值。
const run = (fn, ...args) => '(' + fn.toString() + ')(' + args.map((a) => JSON.stringify(a)).join(',') + ')';

try {
  server = spawn(NODE, ['server.mjs', '--port', String(PORT)], { cwd: ROOT, env: { ...process.env, TREND_WORKBENCH_DATA: dataDir }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let se = ''; server.stderr.on('data', d => { se += d.toString(); });
  let health = null;
  for (let i = 0; i < 60; i++) { try { const r = await fetch(base + '/health'); if (r.ok) { health = await r.json(); break; } } catch {} await delay(300); }
  check('本機服務啟動', !!health, se.slice(0, 120));

  const pageResp = await fetch(base + '/crypto-office.html');
  check('頁面可取得（HTTP 200）', pageResp.status === 200, 'status=' + pageResp.status);
  const cspHeader = pageResp.headers.get('content-security-policy') || '';
  check('回應帶有 CSP 標頭', cspHeader.includes("default-src 'self'"), cspHeader.slice(0, 80));

  chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=' + CDP, '--user-data-dir=' + profile, '--window-size=1500,950', 'about:blank'], { stdio: 'ignore', windowsHide: true });
  for (let i = 0; i < 60; i++) { try { const r = await fetch('http://127.0.0.1:' + CDP + '/json/version'); if (r.ok) break; } catch {} await delay(300); }
  const page = (await (await fetch('http://127.0.0.1:' + CDP + '/json/list')).json()).find(t => t.type === 'page');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
  ws.addEventListener('message', evt => {
    const m = JSON.parse(typeof evt.data === 'string' ? evt.data : Buffer.from(evt.data).toString());
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); return; }
    if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text || 'exception');
    if (m.method === 'Log.entryAdded') {
      const text = String(m.params.entry?.text || '');
      if (/Content Security Policy|Refused to/i.test(text)) cspErrors.push(text.slice(0, 160));
    }
    if (m.method === 'Network.requestWillBeSent') reqUrls.push(String(m.params.request.url));
  });
  await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable'); await send('Log.enable');

  await send('Page.navigate', { url: base + '/crypto-office.html' });
  check('頁面骨架載入', await waitFor(run(pageReady), v => v === true, 60, 300) === true);
  check('圖表 canvas 渲染', await waitFor(run(chartReady), v => v === true, 120, 500) === true);

  const ui = await waitFor(run(uiState), v => !!v && v.symbols > 0 && v.cash && v.cash !== '—', 120, 500);
  check('幣種選單有選項', !!(ui && ui.symbols > 0), 'symbols=' + (ui && ui.symbols));
  // 幣種下拉順序依市值排名（沒排名的排後面、維持字母序）
  const coOrder = await ev('(async()=>{ const r=await fetch("/api/symbols?market=crypto"); const j=await r.json(); const pop=(j.popular||[]).filter(b=>j.symbols.some(s=>s.symbol===b+"USDT")).map(b=>b+"USDT").slice(0,5); const sel=[...document.getElementById("co-symbol").options].map(o=>o.value).filter(Boolean); return { pop: pop, sel: sel.slice(0,5), n: sel.length }; })()');
  check('幣種下拉依市值排名排序', !!coOrder && coOrder.pop.length === 5 && coOrder.sel.join(',') === coOrder.pop.join(','), JSON.stringify(coOrder));
  check('週期按鈕齊全（8 個）', !!(ui && ui.tf === 8), 'tf=' + (ui && ui.tf));
  check('帳戶數字已渲染', !!(ui && ui.cash && ui.cash !== '—' && ui.equity && ui.equity !== '—'), JSON.stringify(ui && { cash: ui.cash, equity: ui.equity }));
  // 狀態列要等 /api/candles 回來才會變成已連線；獨立等待，避免用到過期快照。
  const st = await waitFor(run(uiState), v => !!v && /已連線/.test(String(v.status)), 120, 500);
  check('狀態列顯示已連線', !!(st && /已連線/.test(String(st.status))), 'status=' + (st && st.status));

  // 下單（市價做多；真實上游報價，風控或上游失敗會回明確錯誤訊息）
  const sent = await ev(run(submitOrder, 0.001));
  check('可以送出模擬單', sent === true, 'submit=' + sent);
  const msg = await waitFor(run(orderMsg), v => !!v && !!v.text && v.text !== '送出中…', 120, 500);
  check('下單有明確結果訊息', !!(msg && msg.text), JSON.stringify(msg));
  const filled = !!(msg && msg.kind === 'ok');

  if (filled) {
    const pos = await waitFor(run(uiState), v => !!v && Number(v.nPos) >= 1, 60, 500);
    check('下單成功後持倉數量增加', !!(pos && Number(pos.nPos) >= 1), 'nPos=' + (pos && pos.nPos));
    const table = await ev(run(tableText));
    check('持倉表格列出標的', /USDT/.test(String(table)), String(table).slice(0, 80));

    const p0 = await ev(run(firstPosition));
    check('API 回報持倉與進場價', !!(p0 && p0.entry > 0), JSON.stringify(p0));
    if (p0) {
      const sl = p0.side === 'short' ? p0.entry * 2 : p0.entry * 0.5;
      const tp = p0.side === 'short' ? p0.entry * 0.5 : p0.entry * 2;
      const saved = await ev(run(saveStops, sl, tp));
      check('可以送出停損／停利', saved === true, 'save=' + saved);
      const p1 = await waitFor(run(firstPosition), v => !!v && v.stopLoss != null && v.takeProfit != null, 40, 300);
      const okStops = !!(p1 && Math.abs(p1.stopLoss - sl) < 1e-6 && Math.abs(p1.takeProfit - tp) < 1e-6);
      check('停損／停利已回寫到帳戶', okStops, JSON.stringify(p1));
      const sMsg = await waitFor(run(orderMsg), v => !!v && /已更新停損/.test(v.text), 20, 200);
      check('儲存停損／停利有明確訊息', !!(sMsg && /已更新停損/.test(sMsg.text)), JSON.stringify(sMsg));
    }

    // 持倉「標的」欄可點選並切換即時 K 線圖（需要第二筆不同標的的持倉）
    const altPicked = await ev(run(pickSymbol, 'ETHUSDT'));
    const altSent = altPicked ? await ev(run(submitOrder, 0.001)) : false;
    const altMsg = altPicked ? await waitFor(run(orderMsg), v => !!v && !!v.text && v.text !== '送出中…', 60, 300) : null;
    const altFilled = !!(altPicked && altSent && altMsg && altMsg.kind === 'ok');
    if (altFilled) {
      const btns = await waitFor(run(positionSymbolButtons), v => !!v && v.length >= 2, 60, 300);
      check('持倉標的欄是可點選的按鈕', !!(btns && btns.length >= 2 && btns.every(b => b.symbol && b.text)), JSON.stringify(btns));
      const cur = (btns || []).find(b => b.current === 'true');
      check('目前圖表標的在持倉列標示為選取狀態', !!cur && cur.symbol === 'ETHUSDT', JSON.stringify(cur));
      const clicked = await ev(run(clickPositionSymbol, 'BTCUSDT'));
      const switched = await waitFor(run(uiState), v => !!v && String(v.status) === '已連線・BTCUSDT', 120, 500);
      check('點選持倉標的會切換圖表到該標的', clicked === true && !!switched && String(switched.status) === '已連線・BTCUSDT', 'clicked=' + clicked + ' status=' + (switched && switched.status));
      const selAfter = await ev(run(searchState));
      check('幣種下拉同步為點選的標的', !!(selAfter && selAfter.value === 'BTCUSDT'), 'value=' + (selAfter && selAfter.value));
      const btns2 = await ev(run(positionSymbolButtons));
      const cur2 = (btns2 || []).find(b => b.current === 'true');
      check('切換後選取狀態移到新標的', !!cur2 && cur2.symbol === 'BTCUSDT', JSON.stringify(btns2));
    } else {
      console.log('SKIP 第二筆持倉未成交（上游或風控），未驗證持倉標的點選切換：' + (altMsg && altMsg.text));
    }

    // 一鍵全部平倉：兩段式確認
    await ev(run(clickCloseAll));
    const armed = await waitFor(run(closeAllLabel), v => !!v && v.armed === '1', 20, 200);
    check('一鍵全部平倉需要二次確認', !!(armed && armed.armed === '1'), JSON.stringify(armed));
    await ev(run(clickCloseAll));
    const after = await waitFor(run(uiState), v => !!v && Number(v.nPos) === 0, 120, 500);
    check('確認後全部平倉、持倉歸零', !!(after && Number(after.nPos) === 0), 'nPos=' + (after && after.nPos));
  } else {
    console.log('SKIP 下單未成交（上游或風控），未驗證持倉／停損停利／全部平倉流程：' + (msg && msg.text));
  }

  // 分頁切換
  check('可以切到委託分頁', await ev(run(clickTab, 'orders')) === true);
  check('委託分頁為選取狀態', (await ev(run(tabState))) === 'orders');
  const ordersText = await ev(run(tableText));
  check('委託分頁有內容或明確空狀態', typeof ordersText === 'string' && ordersText.length > 0, String(ordersText).slice(0, 60));
  check('可以切到歷史成交分頁', await ev(run(clickTab, 'trades')) === true);
  check('歷史成交分頁為選取狀態', (await ev(run(tabState))) === 'trades');
  const tradesText = await ev(run(tableText));
  check('歷史成交分頁有內容或明確空狀態', typeof tradesText === 'string' && tradesText.length > 0, String(tradesText).slice(0, 60));

  // 指標子窗格
  const c0 = await ev(run(canvasCount));
  await ev(run(toggleInd, 'rsi'));
  await ev(run(toggleInd, 'macd'));
  const rsiOn = await waitFor(run(indState, 'rsi'), v => v === 'true', 20, 200);
  check('RSI 開關切換為開啟', rsiOn === 'true', 'aria-pressed=' + rsiOn);
  const c1 = await waitFor(run(canvasCount), v => Number(v) > Number(c0), 40, 300);
  check('開啟 RSI／MACD 後圖表 canvas 增加', Number(c1) > Number(c0), 'canvas ' + c0 + ' → ' + c1);

  // 限價委託 + 取消
  const ref = await ev(run(lastClose));
  const limPrice = ref && ref > 0 ? ref * 0.5 : 1;
  const limSent = await ev(run(placeLimit, 0.001, limPrice));
  check('可以送出限價委託', limSent === true, 'ref=' + ref + ' limit=' + limPrice);
  const limMsg = await waitFor(run(orderMsg), v => !!v && !!v.text && v.text !== '送出中…', 60, 300);
  check('限價委託有明確結果訊息', !!(limMsg && limMsg.text), JSON.stringify(limMsg));
  await ev(run(clickTab, 'orders'));
  const ord = await waitFor(run(nRows), v => Number(v) >= 1, 40, 300);
  check('委託分頁列出限價委託', Number(ord) >= 1, 'rows=' + ord);
  const cancelled = await ev(run(cancelFirstOrder));
  const ord2 = await waitFor(run(nRows), v => Number(v) === 0, 40, 300);
  check('可以取消委託', cancelled === true && Number(ord2) === 0, 'rows=' + ord2);

  // 主題切換
  check('可以切換主題', await ev(run(clickTheme, 'matrix')) === true);
  const themed = await ev(run(uiState));
  check('主題切換生效', !!(themed && themed.theme === 'matrix'), 'theme=' + (themed && themed.theme));

  // 重設帳戶：兩段式確認
  await ev(run(clickReset));
  const rArmed = await waitFor(run(resetLabel), v => !!v && v.armed === '1', 20, 200);
  check('重設模擬帳戶需要二次確認', !!(rArmed && rArmed.armed === '1'), JSON.stringify(rArmed));
  await ev(run(clickReset));
  const afterReset = await waitFor(run(uiState), v => !!v && /^100[,.]?000/.test(String(v.equity)), 60, 300);
  check('確認後帳戶回到初始本金', !!(afterReset && /^100[,.]?000/.test(String(afterReset.equity))), 'equity=' + (afterReset && afterReset.equity));

  const external = reqUrls.filter(u => !u.startsWith(base) && !u.startsWith('data:') && !u.startsWith('blob:'));
  check('沒有任何外部請求', external.length === 0, external.slice(0, 3).join(' | ') || '全部同源，共 ' + reqUrls.length + ' 個請求');
  check('沒有 CSP 違規', cspErrors.length === 0, cspErrors.slice(0, 2).join(' | '));
  check('頁面沒有未捕捉的例外', errs.length === 0, errs.slice(0, 3).join(' | '));

  // 幣種搜尋
  check('幣種選單有搜尋框', await ev(run(hasSearch)) === true);
  const fullList = await ev(run(searchState));
  check('未輸入關鍵字時顯示完整清單', !!(fullList && fullList.n > 100 && /共 \d+ 檔/.test(fullList.count)), 'n=' + (fullList && fullList.n) + ' count=' + (fullList && fullList.count));
  const rect0 = await ev(run(searchRect));
  const resHidden = await ev(run(resultsState));
  check('未輸入關鍵字時結果清單隱藏', !!(resHidden && resHidden.hidden === true && resHidden.n === 0), JSON.stringify(resHidden && { hidden: resHidden.hidden, n: resHidden.n }));

  await ev(run(typeSearch, 'eth'));
  const filtered = await waitFor(run(searchState), v => !!v && v.n > 0 && v.n < fullList.n, 20, 200);
  check('輸入關鍵字會即時過濾幣種清單', !!(filtered && filtered.n > 0 && filtered.n < fullList.n && /符合 \d+ \/ \d+ 檔/.test(filtered.count)), 'n=' + (filtered && filtered.n) + ' count=' + (filtered && filtered.count));
  const allMatch = !!(filtered && filtered.opts.length && filtered.opts.every(o => o.d || /eth/i.test(o.v + ' ' + o.t) || o.v === filtered.value));
  check('過濾後每個選項都符合關鍵字或為目前標的', allMatch, JSON.stringify((filtered && filtered.opts || []).slice(0, 5)));
  check('過濾後仍保留目前選取的幣種', !!(filtered && filtered.value && filtered.opts.some(o => o.v === filtered.value)), 'value=' + (filtered && filtered.value));
  const res1 = await waitFor(run(resultsState), v => !!v && v.hidden === false && v.n > 0, 20, 200);
  check('輸入關鍵字後直接顯示可見結果清單', !!(res1 && res1.hidden === false && res1.n > 0), 'n=' + (res1 && res1.n) + ' items=' + JSON.stringify((res1 && res1.items || []).slice(0, 3)));
  const resMatch = !!(res1 && res1.items.length && res1.items.every(it => /eth/i.test(it.symbol + ' ' + it.text)));
  check('結果清單每筆都符合關鍵字', resMatch, JSON.stringify((res1 && res1.items || []).slice(0, 3)));
  const rect1 = await ev(run(searchRect));
  check('輸入關鍵字時搜尋框位置不變（版面不跳動）', !!(rect0 && rect1 && rect0.x === rect1.x && rect0.y === rect1.y && rect0.w === rect1.w), JSON.stringify({ before: rect0, after: rect1 }));

  await ev(run(typeSearch, 'zzzz-not-exist'));
  const empty = await waitFor(run(searchState), v => !!v && v.n === 1 && v.opts[0] && v.opts[0].d === true, 20, 200);
  check('找不到時顯示明確提示', !!(empty && empty.n === 1 && empty.opts[0].d === true && /找不到/.test(empty.opts[0].t)), JSON.stringify(empty && empty.opts));
  const resEmpty = await waitFor(run(resultsState), v => !!v && v.hidden === false && /找不到/.test(v.empty), 20, 200);
  check('找不到時結果清單顯示明確提示', !!(resEmpty && /找不到/.test(resEmpty.empty)), 'empty=' + (resEmpty && resEmpty.empty));

  await ev(run(typeSearch, ''));
  const restored = await waitFor(run(searchState), v => !!v && v.n === fullList.n, 20, 200);
  check('清除關鍵字會恢復完整清單', !!(restored && restored.n === fullList.n), 'n=' + (restored && restored.n));
  const resHidden2 = await waitFor(run(resultsState), v => !!v && v.hidden === true, 20, 200);
  check('清除關鍵字後結果清單隱藏', !!(resHidden2 && resHidden2.hidden === true), JSON.stringify(resHidden2 && { hidden: resHidden2.hidden, n: resHidden2.n }));

  await ev(run(typeSearch, 'sol'));
  await ev(run(pressSearchKey, 'Enter'));
  const picked = await ev(run(searchState));
  const loaded = await waitFor(run(uiState), v => !!v && String(v.status) === '已連線・' + (picked && picked.value), 120, 500);
  check('按 Enter 會選取符合的標的並載入', !!(picked && picked.value && loaded && String(loaded.status) === '已連線・' + picked.value), 'picked=' + (picked && picked.value) + ' status=' + (loaded && loaded.status));

  await ev(run(typeSearch, 'eth'));
  await ev(run(pressSearchKey, 'Escape'));
  const esc = await waitFor(run(searchState), v => !!v && v.n === fullList.n, 20, 200);
  check('按 Esc 會清除關鍵字並恢復清單', !!(esc && esc.n === fullList.n), 'n=' + (esc && esc.n));

  await ev(run(typeSearch, 'doge'));
  const resClick = await waitFor(run(resultsState), v => !!v && v.hidden === false && v.n > 0, 20, 200);
  const clickedRes = await ev(run(clickResult, 'DOGEUSDT'));
  const afterClick = await waitFor(run(uiState), v => !!v && String(v.status) === '已連線・DOGEUSDT', 120, 500);
  check('點選結果清單會切換圖表到該標的', !!(resClick && clickedRes === true && afterClick && String(afterClick.status) === '已連線・DOGEUSDT'), 'clicked=' + clickedRes + ' status=' + (afterClick && afterClick.status));
  const resAfterPick = await waitFor(run(resultsState), v => !!v && v.hidden === true, 20, 200);
  check('選取後結果清單自動收合', !!(resAfterPick && resAfterPick.hidden === true), JSON.stringify(resAfterPick && { hidden: resAfterPick.hidden }));
  await ev(run(typeSearch, ''));

  // 入口連結：從獨立圖表點進戰情室（放在最後，避免影響上面的同源／CSP 統計）
  await send('Page.navigate', { url: base + '/lw-lab.html' });
  const entry = await waitFor(run(entryLink), v => !!v && v.ok === true, 60, 300);
  check('獨立圖表有戰情室入口連結', !!(entry && entry.ok), JSON.stringify(entry));
  if (entry && entry.ok) {
    const clicked = await ev(run(clickEntry));
    const arrived = await waitFor(run(pageReady), v => v === true, 60, 300);
    let path = ''; try { path = await ev('location.pathname'); } catch {}
    check('點入口連結會進入戰情室頁面', clicked === true && arrived === true && path === '/crypto-office.html', 'clicked=' + clicked + ' path=' + path);
  }
} catch (e) {
  check('測試執行未中斷', false, String(e && e.stack ? e.stack : e));
} finally {
  try { if (ws) ws.close(); } catch {}
  try { if (chrome) chrome.kill(); } catch {}
  try { if (server) server.kill(); } catch {}
  try { rmSync(dataDir, { recursive: true, force: true }); } catch {}
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
}
const failed = out.filter((v) => v[0] === 'FAIL').length;
console.log('SUMMARY ' + (out.length - failed) + '/' + out.length);
process.exit(failed ? 1 : 0);
