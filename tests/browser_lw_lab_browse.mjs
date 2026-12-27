// 驗收「完整標的清單瀏覽面板」（3.11.21）
// 背景：原生 datalist 只顯示「相符項」，輸入框一旦有值就看不到其他標的；
// 且熱門清單與完整清單並行載入時會互相覆蓋，造成所有類別只顯示少數標的。
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.env.TW_ROOT || process.cwd();
const NODE = process.env.TW_NODE || process.execPath;
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 43919, CDP = 9369, base = 'http://127.0.0.1:' + PORT;
const dataDir = mkdtempSync(join(tmpdir(), 'lw-browse-'));
const profile = mkdtempSync(join(tmpdir(), 'lw-browse-chrome-'));
const out = [];
const check = (n, c, i = '') => { out.push([c ? 'PASS' : 'FAIL', n, i]); console.log((c ? 'PASS ' : 'FAIL ') + n + (i ? ' | ' + i : '')); };
let server, chrome, ws, id = 0; const pending = new Map(); const errs = [];

try {
  server = spawn(NODE, ['server.mjs', '--port', String(PORT)], { cwd: ROOT, env: { ...process.env, TREND_WORKBENCH_DATA: dataDir }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let se = ''; server.stderr.on('data', d => se += d.toString());
  let health;
  for (let i = 0; i < 50; i++) { try { const r = await fetch(base + '/health'); if (r.ok) { health = await r.json(); break; } } catch {} await delay(300); }
  check('server up', !!health, se.slice(0, 120));

  chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=' + CDP, '--user-data-dir=' + profile, '--window-size=1500,950', 'about:blank'], { stdio: 'ignore', windowsHide: true });
  for (let i = 0; i < 50; i++) { try { const r = await fetch('http://127.0.0.1:' + CDP + '/json/version'); if (r.ok) break; } catch {} await delay(300); }
  const page = (await (await fetch('http://127.0.0.1:' + CDP + '/json/list')).json()).find(t => t.type === 'page');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
  const send = (method, params = {}) => new Promise((resolve, reject) => { const i = ++id; pending.set(i, { resolve, reject }); ws.send(JSON.stringify({ id: i, method, params })); });
  ws.addEventListener('message', ev => {
    const m = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString());
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); return; }
    if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text || 'exception');
  });
  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.navigate', { url: base + '/lw-lab.html' });

  const ev = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result?.value;
  };
  const waitFor = async (expr, ms = 120000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { try { if (await ev(expr)) return true; } catch {} await delay(400); }
    return false;
  };
  const count = () => ev('document.getElementById("lab-symbols").options.length');
  const dirLen = () => ev('__lwLab.state.symbolDirectory.length');
  const browse = () => ev('__lwLab.browse()');
  const setMarket = (m) => ev('(()=>{const ms=document.getElementById("lab-market"); ms.value="' + m + '"; ms.dispatchEvent(new Event("change",{bubbles:true})); return ms.value;})()');
  const setInput = (id, val) => ev('(()=>{const el=document.getElementById("' + id + '"); el.value=' + JSON.stringify(val) + '; el.dispatchEvent(new Event("input",{bubbles:true})); return el.value;})()');

  // 1) 台股完整清單載入
  const twReady = await waitFor('__lwLab.state.market === "tw" && __lwLab.state.symbolDirectory.length > 2000');
  await delay(1500);
  const twDir = await dirLen();
  check('台股完整清單載入（>2,000 檔）', twReady === true && twDir > 2000, 'dir=' + twDir);

  // 2) 下拉清單筆數必須等於完整清單筆數（熱門清單不可覆蓋完整清單）
  const twDl = await count();
  const twBrowse = await browse();
  check('下拉清單筆數＝完整清單筆數（熱門未覆蓋完整清單）', twDl === twDir, 'dl=' + twDl + ' dir=' + twDir + ' popular=' + twBrowse.popular);

  // 3) 開啟瀏覽面板：可完整瀏覽全部標的
  await ev('document.getElementById("lab-symbol-browse").click()');
  await delay(300);
  const bOpen = await ev('(()=>{const p=document.getElementById("lab-symbol-panel"); return {hidden:p.hidden, rows:document.getElementById("lab-symbol-list").querySelectorAll(".lab-symbol-row").length, more:document.getElementById("lab-symbol-more").hidden};})()');
  const bState = await browse();
  check('開啟瀏覽面板且面板可見', bOpen.hidden === false && bState.open === true, JSON.stringify(bOpen).slice(0, 160));
  check('面板總筆數＝完整清單總數（可全部載入）', bState.total === twDir && bState.total > 2000, 'total=' + bState.total + ' dir=' + twDir);

  // 4) 分頁：先顯示 300 檔，「顯示更多」可繼續載入
  check('面板採分段渲染且「顯示更多」可用', bState.shown === 300 && bOpen.more === false, 'shown=' + bState.shown + ' moreHidden=' + bOpen.more);
  await ev('document.getElementById("lab-symbol-more").click()');
  await delay(300);
  const shown2 = (await browse()).shown;
  check('「顯示更多」可繼續載入後段標的', shown2 === 600, 'shown=' + shown2);

  // 5) 面板過濾：中文名稱可搜尋
  await setInput('lab-symbol-filter', '台積');
  await delay(300);
  const bFilter = await browse();
  const firstRow = await ev('(()=>{const r=document.querySelector("#lab-symbol-list .lab-symbol-row"); return r ? r.getAttribute("data-symbol") : "";})()');
  check('面板可依中文名稱過濾', bFilter.total > 0 && bFilter.total < twDir, 'total=' + bFilter.total);
  check('面板過濾結果以代碼開頭優先（2330.TW）', firstRow === '2330.TW', 'first=' + firstRow);

  // 6) 點面板清單 → 選中並自動載入 K 線，面板自動關閉
  await ev('document.querySelector("#lab-symbol-list .lab-symbol-row").click()');
  await delay(300);
  const closed = await ev('document.getElementById("lab-symbol-panel").hidden');
  check('點選面板標的後面板自動關閉', closed === true, 'hidden=' + closed);
  const loaded = await waitFor('window.__lwLab && __lwLab.state.symbol === "2330.TW" && __lwLab.state.candles.length > 0 && !__lwLab.state.loading', 40000);
  check('由面板選取標的後自動載入 K 線', loaded === true, 'symbol=' + (await ev('__lwLab.state.symbol')));

  // 7) 輸入過濾縮窄下拉清單，離開輸入框後還原完整清單
  const narrowed = await ev('(()=>{const si=document.getElementById("lab-symbol"); si.value="2330"; si.dispatchEvent(new Event("input",{bubbles:true})); return document.getElementById("lab-symbols").options.length;})()');
  check('輸入時下拉清單縮成相符項', narrowed > 0 && narrowed < twDir, 'n=' + narrowed);
  await ev('document.getElementById("lab-symbol").dispatchEvent(new Event("blur"))');
  await delay(600);
  const restored = await count();
  check('離開輸入框後還原完整清單', restored === twDir, 'n=' + restored);

  // 8) 熱門清單晚到不得覆蓋完整清單（主動重跑熱門載入驗證競態）
  await ev('__lwLab.loadPopular("tw")');
  await delay(400);
  const afterPopular = await browse();
  check('熱門清單晚到不覆蓋完整清單', afterPopular.datalist >= twDir && afterPopular.datalist > afterPopular.popular, 'dl=' + afterPopular.datalist + ' popular=' + afterPopular.popular);

  // 9) 切換加密貨幣市場：完整清單載入、面板同步
  await setMarket('crypto');
  const crReady = await waitFor('__lwLab.state.market === "crypto" && __lwLab.state.symbolDirectory.length > 200');
  await delay(1200);
  const crBrowse = await browse();
  const crDir = await dirLen();
  const crDl = await count();
  check('加密貨幣完整清單載入且下拉筆數一致', crReady === true && crDl === crDir && crDir > 200, 'dir=' + crDir + ' dl=' + crDl);
  await ev('document.getElementById("lab-symbol-browse").click()');
  await delay(300);
  const crOpen = await browse();
  check('切換市場後面板同步為新市場清單', crOpen.open === true && crOpen.total === crDir, 'total=' + crOpen.total + ' dir=' + crDir);
  // 加密貨幣的下拉與瀏覽清單順序依市值排名（沒排名的排後面、維持字母序）
  const crOrder = await ev('(async()=>{ const r=await fetch("/api/symbols?market=crypto"); const j=await r.json(); const pop=(j.popular||[]).filter(b=>j.symbols.some(s=>s.symbol===b+"USDT")).map(b=>b+"USDT").slice(0,5); const dl=[...document.getElementById("lab-symbols").options].map(o=>o.value); const rows=[...document.querySelectorAll("#lab-symbol-list .lab-symbol-row")].map(x=>x.getAttribute("data-symbol")); return { pop: pop, dl: dl.slice(0,5), row0: rows[0] || "", n: dl.length }; })()');
  check('加密貨幣下拉與瀏覽清單依市值排名排序', !!crOrder && crOrder.pop.length === 5 && crOrder.dl.join(',') === crOrder.pop.join(',') && crOrder.row0 === crOrder.pop[0], JSON.stringify(crOrder));
  await ev('document.getElementById("lab-symbol-panel-close").click()');
  await delay(200);
  check('面板可手動關閉', (await ev('document.getElementById("lab-symbol-panel").hidden')) === true);

  // 10) 沒有完整清單來源的市場（期貨／外匯／港股…）改用伺服器端搜尋
  await setMarket('commodity');
  await waitFor('__lwLab.state.market === "commodity"');
  await delay(1000);
  await ev('document.getElementById("lab-symbol-browse").click()');
  await delay(400);
  const noFullTxt = await ev('document.getElementById("lab-symbol-panel-count").textContent');
  const reloadHidden = await ev('document.getElementById("lab-symbol-reload").hidden');
  check('無完整清單來源的市場提示改用搜尋且隱藏重新載入', /沒有完整清單來源/.test(noFullTxt) && reloadHidden === true, noFullTxt.slice(0, 100));
  await setInput('lab-symbol-filter', '原油');
  const remoteReady = await waitFor('document.querySelectorAll("#lab-symbol-list .lab-symbol-row").length > 0 && /搜尋結果/.test(document.getElementById("lab-symbol-panel-count").textContent)', 20000);
  const remoteRows = await ev('(()=>{const rs=[...document.querySelectorAll("#lab-symbol-list .lab-symbol-row")].map(r=>r.getAttribute("data-symbol")); return {n:rs.length, first:rs[0]||"", txt:document.getElementById("lab-symbol-panel-count").textContent};})()');
  check('無完整清單來源的市場可用伺服器端搜尋找標的', remoteReady === true && remoteRows.n > 0 && /原油/.test(remoteRows.txt), JSON.stringify(remoteRows).slice(0, 140));

  check('無執行期例外', errs.length === 0, errs.slice(0, 3).join(' ;; ').slice(0, 300));
} catch (e) {
  console.log('TEST ERROR', e && e.stack || e);
  out.push(['FAIL', 'exception', String(e)]);
} finally {
  try { ws?.close(); } catch {}
  if (chrome?.pid) try { spawnSync('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
  if (server?.pid) try { spawnSync('taskkill', ['/PID', String(server.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
  try { rmSync(dataDir, { recursive: true, force: true }); } catch {}
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
}
const fails = out.filter(x => x[0] === 'FAIL');
console.log('SUMMARY pass=' + (out.length - fails.length) + ' fail=' + fails.length);
process.exit(fails.length ? 1 : 0);
