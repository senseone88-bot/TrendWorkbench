import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const ROOT = process.env.TW_ROOT || process.cwd();
const NODE = process.env.TW_NODE || process.execPath;
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 43894, CDP = 9347, base = 'http://127.0.0.1:' + PORT;
const dataDir = mkdtempSync(join(tmpdir(), 'lw-symbols-'));
const profile = mkdtempSync(join(tmpdir(), 'lw-symbols-chrome-'));
const out = []; const check = (n, c, i = '') => { out.push([c ? 'PASS' : 'FAIL', n, i]); console.log((c ? 'PASS ' : 'FAIL ') + n + (i ? ' | ' + i : '')); };
let server, chrome, ws, id = 0; const pending = new Map(); const errs = [];
try {
  server = spawn(NODE, ['server.mjs', '--port', String(PORT)], { cwd: ROOT, env: { ...process.env, TREND_WORKBENCH_DATA: dataDir }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let se = ''; server.stderr.on('data', d => se += d.toString());
  let health; for (let i = 0; i < 50; i++) { try { const r = await fetch(base + '/health'); if (r.ok) { health = await r.json(); break; } } catch {} await delay(300); }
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
  const ev = async expr => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result?.value; };
  const waitFor = async (expr, ms = 120000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { if (await ev(expr)) return true; } catch {} await delay(400); } return false; };
  const count = () => ev('document.getElementById("lab-symbols").options.length');
  const dirLen = () => ev('__lwLab.state.symbolDirectory.length');
  const has = (sym) => ev('!!document.getElementById("lab-symbols").querySelector(\'option[value="' + sym + '"]\')');
  const setMarket = (m) => ev('(()=>{const ms=document.getElementById("lab-market"); ms.value="' + m + '"; ms.dispatchEvent(new Event("change",{bubbles:true})); return ms.value;})()');
  // 台股完整清單（權證已移除：筆數落在 2,000～4,000）
  const twReady = await waitFor('__lwLab.state.market === "tw" && __lwLab.state.symbolDirectory.length > 2000 && __lwLab.state.symbolDirectory.length < 4000');
  const twCount = await count();
  check('台股完整清單載入（2,000～4,000 檔，權證已移除）', twReady === true && twCount > 2000 && twCount < 4000, 'n=' + twCount);
  check('含上市 2330.TW 與上櫃 6488.TWO', (await has('2330.TW')) === true && (await has('6488.TWO')) === true);
  const twWarrantOpt = await ev('(()=>{const dl=document.getElementById("lab-symbols"); return [...dl.options].filter(o => /^7\\d{5}\\.(TW|TWO)$/.test(o.value)).length;})()');
  check('下拉清單不含任何 7xxxxx 權證', twWarrantOpt === 0, 'warrants=' + twWarrantOpt);
  const hint = await ev('document.getElementById("lab-symbol-count").textContent');
  check('完整清單載入提示顯示筆數', /已載入 [\d,]+ 檔/.test(hint), hint.slice(0, 140));
  // 搜尋過濾
  await ev('(()=>{const si=document.getElementById("lab-symbol"); si.value="2330"; si.dispatchEvent(new Event("input",{bubbles:true}));})()');
  await delay(700);
  const filtered = await ev('(()=>{const dl=document.getElementById("lab-symbols"); return {n:dl.options.length, first: dl.options[0]? dl.options[0].value : "", has2330: !!dl.querySelector(\'option[value="2330.TW"]\')};})()');
  check('輸入代碼即過濾清單', filtered.n > 0 && filtered.n < twCount && filtered.has2330 === true, JSON.stringify(filtered));
  const nameFiltered = await ev('(()=>{const si=document.getElementById("lab-symbol"); si.value="台積電"; si.dispatchEvent(new Event("input",{bubbles:true})); return document.getElementById("lab-symbols").options.length;})()');
  check('以中文名稱搜尋亦有結果', nameFiltered > 0, 'n=' + nameFiltered);
  await ev('(()=>{const si=document.getElementById("lab-symbol"); si.value=""; si.dispatchEvent(new Event("input",{bubbles:true}));})()');
  await delay(500);
  check('清空輸入後還原完整清單', (await count()) === twCount, 'n=' + (await count()));
  // 由清單選取上櫃標的並載入 K 線
  await ev('(()=>{const si=document.getElementById("lab-symbol"); si.value="6488.TWO"; si.dispatchEvent(new Event("change",{bubbles:true}));})()');
  const loaded = await waitFor('window.__lwLab && __lwLab.state.symbol==="6488.TWO" && __lwLab.state.candles.length>0 && !__lwLab.state.loading', 40000);
  const snap = await ev('window.__lwLab ? __lwLab.snapshot() : null');
  check('從完整清單選取上櫃標的並自動載入 K 線', loaded === true && snap && snap.symbol === '6488.TWO' && snap.candles > 0, snap ? ('symbol=' + snap.symbol + ' candles=' + snap.candles) : 'no snap');
  // 美股
  await setMarket('us');
  const usReady = await waitFor('__lwLab.state.market === "us" && __lwLab.state.symbolDirectory.length > 3000');
  const usCount = await count();
  check('美股完整清單載入（>3,000 檔）', usReady === true && usCount > 3000 && (await has('AAPL')) === true, 'n=' + usCount);
  const usWarrantOpt = await ev('(()=>{const dl=document.getElementById("lab-symbols"); return [...dl.options].filter(o => /Warrant|Preferred|Units?|Rights?/i.test(o.textContent)).length;})()');
  check('美股下拉清單不含權證／單位／優先股／權利', usWarrantOpt === 0, 'count=' + usWarrantOpt);
  // 加密貨幣
  await setMarket('crypto');
  const crReady = await waitFor('__lwLab.state.market === "crypto" && __lwLab.state.symbolDirectory.length > 200');
  const crCount = await count();
  const crInfo = await ev('(()=>{const dl=document.getElementById("lab-symbols"); const vals=[...dl.options].map(o=>o.value); return {btc: vals.indexOf("BTCUSDT")>=0, first: vals.slice(0,4), dirN: __lwLab.state.symbolDirectory.length, dirBtc: __lwLab.state.symbolDirectory.some(r=>r.symbol==="BTCUSDT"), input: document.getElementById("lab-symbol").value};})()');
  console.log('CRYPTO', JSON.stringify(crInfo).slice(0, 400));
  check('加密貨幣完整清單載入（>200 檔）', crReady === true && crCount > 200 && (crInfo.btc || crInfo.dirBtc), 'n=' + crCount + ' ' + JSON.stringify(crInfo).slice(0, 200));
  const perf = await ev('(()=>{const t0=performance.now(); const si=document.getElementById("lab-symbol"); si.value="BTC"; si.dispatchEvent(new Event("input",{bubbles:true})); return Math.round(performance.now()-t0);})()');
  check('搜尋過濾回應低於 300ms', typeof perf === 'number' && perf < 300, perf + 'ms');
  check('無執行期例外', errs.length === 0, errs.slice(0, 3).join(' ;; ').slice(0, 300));
} catch (e) { console.log('TEST ERROR', e && e.stack || e); out.push(['FAIL', 'exception', String(e)]); }
finally { try { ws?.close(); } catch {} if (chrome?.pid) try { spawnSync('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {} if (server?.pid) try { spawnSync('taskkill', ['/PID', String(server.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {} try { rmSync(dataDir, { recursive: true, force: true }); } catch {} try { rmSync(profile, { recursive: true, force: true }); } catch {} }
const fails = out.filter(x => x[0] === 'FAIL'); console.log('SUMMARY pass=' + (out.length - fails.length) + ' fail=' + fails.length);
process.exit(fails.length ? 1 : 0);
