// 守門：獨立圖表（lw-lab）的「艾略特波浪五浪」指標。
// 規格：ZigZag 轉折（len=10）＋五浪推動結構驗證（多空都做）＋斐波 0.382／0.618 回撤虛線；
// 第 2 浪參考訊號與 ABC 回撤價位一律標「（模擬參考）」並在指標面板顯示警語（法遵）。
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const ROOT = process.env.TW_ROOT || process.cwd();
const NODE = process.env.TW_NODE || process.execPath;
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 44079, CDP = 9479, base = 'http://127.0.0.1:' + PORT;
const dataDir = mkdtempSync(join(tmpdir(), 'lw-elliott-'));
const profile = mkdtempSync(join(tmpdir(), 'lw-elliott-chrome-'));
const out = []; const check = (n, c, i = '') => { out.push([c ? 'PASS' : 'FAIL', n, i]); console.log((c ? 'PASS ' : 'FAIL ') + n + (i ? ' | ' + i : '')); };
let server, chrome, ws, id = 0; const pending = new Map(); const errs = [];
const send = (method, params = {}) => new Promise((resolve, reject) => { const i = ++id; pending.set(i, { resolve, reject }); ws.send(JSON.stringify({ id: i, method, params })); });
let ev, waitEval;
const SIM = '（模擬參考）';
const NOTE = '僅供學習使用與模擬參考，非投資建議、非建議買賣點。';
try {
  // ---- 靜態檢查 ----
  const src = readFileSync(join(ROOT, 'public', 'lw-lab.js'), 'utf8');
  const html = readFileSync(join(ROOT, 'public', 'lw-lab.html'), 'utf8');
  const ind = readFileSync(join(ROOT, 'public', 'lw-lab-ind.js'), 'utf8');
  check('lw-lab-ind.js 已加入 elliottWaveCalc 並掛進 computeIndicators', ind.includes('function elliottWaveCalc') && ind.includes('elliott: elliottWaveCalc(candles)') && ind.includes('elliottWaveCalc: elliottWaveCalc'), 'len=' + ind.length);
  check('lw-lab.js 已登記 elliott 指標、SVG 疊加層與模擬參考標記', src.includes("id: 'elliott'") && src.includes('function renderElliottOverlay') && src.includes('W2買點（模擬參考）') && src.includes('W2空點（模擬參考）'), 'len=' + src.length);
  check('lw-lab.html 已加入艾略特線條樣式與面板警語', html.includes('.draw-stroke.draw-elliott-bull') && html.includes('lab-ind-elliott-note') && html.includes(NOTE), 'len=' + html.length);

  server = spawn(NODE, ['server.mjs', '--port', String(PORT)], { cwd: ROOT, env: { ...process.env, TREND_WORKBENCH_DATA: dataDir }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let se = ''; server.stderr.on('data', d => se += d.toString());
  let health; for (let i = 0; i < 50; i++) { try { const r = await fetch(base + '/health'); if (r.ok) { health = await r.json(); break; } } catch {} await delay(300); }
  check('isolated server up', !!health, se.slice(0, 100));
  chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=' + CDP, '--user-data-dir=' + profile, '--window-size=1500,950', 'about:blank'], { stdio: 'ignore', windowsHide: true });
  for (let i = 0; i < 50; i++) { try { const r = await fetch('http://127.0.0.1:' + CDP + '/json/version'); if (r.ok) break; } catch {} await delay(300); }
  const page = (await (await fetch('http://127.0.0.1:' + CDP + '/json/list')).json()).find(t => t.type === 'page');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
  ws.addEventListener('message', evt => {
    const m = JSON.parse(typeof evt.data === 'string' ? evt.data : Buffer.from(evt.data).toString());
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); return; }
    if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text || 'exception');
  });
  await send('Runtime.enable'); await send('Page.enable');
  ev = async expr => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result?.value; };
  waitEval = async (expr, ok, tries = 60, ms = 500) => { let v = null; for (let i = 0; i < tries; i++) { await delay(ms); try { v = await ev(expr); } catch {} if (ok(v)) return v; } return v; };

  const openPage = async (query) => {
    await send('Page.navigate', { url: base + '/lw-lab.html' + (query || '') });
    await waitEval('window.__lwLab && __lwLab.snapshot()', v => v && v.candles > 0 && !v.loading, 120, 500);
    if (!await ev('window.__lwLab && __lwLab.snapshot().candles > 0').catch(() => false)) {
      await ev('(()=>{ const b=document.getElementById("lab-reload"); if(b) b.click(); })()').catch(() => {});
      await waitEval('window.__lwLab && __lwLab.snapshot()', v => v && v.candles > 0 && !v.loading, 120, 500);
    }
  };
  await openPage('');
  const snap = await ev('__lwLab.snapshot()');
  check('lab page loaded with K-line data', !!snap && snap.candles >= 200 && snap.errors.length === 0, JSON.stringify({ candles: snap && snap.candles, errors: snap && snap.errors }).slice(0, 200));

  // ---- 指標登記與面板 ----
  const reg = await ev("(()=>{ const d=__lwLab.OVERLAYS.filter(function(o){return o.id==='elliott';})[0]; return { has: !!d, label: d ? d.label : '', total: __lwLab.OVERLAYS.length, subs: __lwLab.SUBS.length, overlayIds: __lwLab.snapshot().overlayIds, inEntries: __lwLab.snapshot().overlayIds.indexOf('elliott') >= 0 }; })()");
  check('艾略特波浪已登記為主圖疊加（30 組），且不佔用序列疊加層', !!reg && reg.has && reg.total === 30 && reg.subs === 22 && reg.inEntries === false, JSON.stringify(reg));
  check('指標標籤明示「模擬參考」', !!reg && reg.label.indexOf('模擬參考') >= 0, reg ? reg.label : '');
  const panel = await ev("(()=>{ const btn=document.getElementById('lab-ind-toggle'); btn.click(); const p=document.getElementById('lab-ind-panel'); const r={ open: !p.hidden, count: document.querySelectorAll('#lab-ind-panel input[data-ind]').length, overlays: document.querySelectorAll('#lab-ind-overlays input').length, subs: document.querySelectorAll('#lab-ind-subs input').length, title: p.innerText.includes('主圖疊加（30）') && p.innerText.includes('副圖窗格（22）'), noteHidden: document.getElementById('lab-ind-elliott-note').hidden }; btn.click(); return r; })()");
  check('指標面板列出 52 組（30 主圖＋22 副圖），預設不顯示警語', !!panel && panel.open && panel.count === 52 && panel.overlays === 30 && panel.subs === 22 && panel.title && panel.noteHidden === true, JSON.stringify(panel));

  // ---- 預設關閉 ----
  const off = await ev('__lwLab.elliott()');
  const offMarkers = await ev('__lwLab.markers()');
  check('預設關閉：不畫波浪、不產生 W2 標記', !!off && off.on === false && off.groups === 0 && !offMarkers.some(function (m) { return m.text.indexOf('W2') >= 0; }), JSON.stringify({ on: off && off.on, groups: off && off.groups, markers: offMarkers.length }));

  // ---- 開啟：參數、警語、資料結構 ----
  await ev("__lwLab.setIndicator('elliott', true)");
  await delay(400);
  const on = await ev('__lwLab.elliott()');
  check('開啟後使用固定參數（轉折週期 10、RSI 14、門檻 65／40）', !!on && on.on === true && !!on.data && on.data.len === 10 && on.data.rsiLen === 14 && on.data.rsiOB === 65 && on.data.rsiOS === 40, JSON.stringify(on && on.data ? { len: on.data.len, rsiLen: on.data.rsiLen, ob: on.data.rsiOB, os: on.data.rsiOS, pivots: on.data.pivots.length } : null));
  check('訊號陣列長度等於 K 線根數', !!on && !!on.data && on.data.signalBull.length === snap.candles && on.data.signalBear.length === snap.candles, 'n=' + snap.candles);
  const note = await ev("(()=>{ const el=document.getElementById('lab-ind-elliott-note'); return { hidden: el.hidden, text: el.textContent }; })()");
  check('開啟後指標面板顯示完整警語', !!note && note.hidden === false && note.text.indexOf(NOTE) >= 0, note ? note.text : '');
  const onMarkers = await ev('__lwLab.markers()');
  const advice = onMarkers.filter(function (m) { return /買|賣/.test(m.text); });
  check('所有買賣訊號標記都帶「（模擬參考）」', advice.every(function (m) { return m.text.indexOf(SIM) >= 0; }), JSON.stringify(advice.map(function (m) { return m.text; })).slice(0, 300));
  const snapOn = await ev('__lwLab.snapshot()');
  check('開啟艾略特不新增窗格、不產生序列錯誤', !!snapOn && snapOn.errors.length === 0 && snapOn.panes.length === snap.panes.length, JSON.stringify({ panes: snapOn && snapOn.panes.length, errors: snapOn && snapOn.errors }).slice(0, 200));

  // ---- 計算邏輯：合成資料（多空、規則、訊號） ----
  const SYN = `(()=>{ const mk=function(pts,n){ const out=[]; for(let i=0;i<n;i++){ let price=pts[0][1]; for(let s=0;s<pts.length-1;s++){ if(i>=pts[s][0]&&i<=pts[s+1][0]){ const t=(i-pts[s][0])/(pts[s+1][0]-pts[s][0]); price=pts[s][1]+(pts[s+1][1]-pts[s][1])*t; } } out.push({time:1700000000+i*86400,open:price,high:price+0.5,low:price-0.5,close:price,volume:1000}); } return out; };
    const bull=window.LWLabInd.elliottWaveCalc(mk([[0,110],[20,100],[32,120],[42,112],[54,135],[64,126],[76,150],[120,138]],120));
    const bear=window.LWLabInd.elliottWaveCalc(mk([[0,140],[20,150],[32,130],[42,138],[54,115],[64,124],[76,100],[120,112]],120));
    const bad=window.LWLabInd.elliottWaveCalc(mk([[0,110],[20,100],[32,120],[42,112],[54,135],[64,115],[76,150],[120,140]],120));
    const sig=window.LWLabInd.elliottWaveCalc(mk([[0,110],[20,100],[32,120],[42,112],[54,135],[64,126],[76,150],[86,138],[100,146],[130,140]],130),{rsiOS:200});
    const sigBear=window.LWLabInd.elliottWaveCalc(mk([[0,90],[20,100],[32,80],[42,88],[54,65],[64,74],[76,50],[86,62],[100,54],[130,60]],130),{rsiOB:-200});
    const shortData=window.LWLabInd.elliottWaveCalc(mk([[0,110],[20,100]],15));
    return { bull: bull.wave, bear: bear.wave, badWave: bad.wave, badCount: bad.waveCount, sigBars: sig.signalBull.map(function(v,i){return v?i:-1;}).filter(function(i){return i>=0;}), sigBearBars: sigBear.signalBear.map(function(v,i){return v?i:-1;}).filter(function(i){return i>=0;}), shortPivots: shortData.pivots.length, shortWave: shortData.wave }; })()`;
  const syn = await ev(SYN);
  check('多頭五浪：6 個轉折、0→5 浪級、斐波 0.382／0.618 回撤價位正確', !!syn.bull && syn.bull.dir === 'bull' && syn.bull.points.length === 6 && syn.bull.points[0].label === '0' && syn.bull.points[5].label.indexOf('5') === 0 && syn.bull.points[0].type === 'low' && syn.bull.points[5].type === 'high' && Math.abs(syn.bull.fib[0].price - 131.018) < 0.01 && Math.abs(syn.bull.fib[1].price - 118.982) < 0.01, JSON.stringify(syn.bull).slice(0, 320));
  check('空頭五浪（鏡像規則）：高點起跌、斐波往上回撤', !!syn.bear && syn.bear.dir === 'bear' && syn.bear.points[0].type === 'high' && syn.bear.points[5].type === 'low' && syn.bear.fib[0].price > syn.bear.points[5].price, JSON.stringify(syn.bear).slice(0, 320));
  check('第 4 浪與第 1 浪重疊時不成立（規則 3）', syn.badWave === null && syn.badCount === 0, JSON.stringify({ wave: syn.badWave, count: syn.badCount }));
  check('第 2 浪訊號落在轉折確認的那一根（轉折點 + 轉折週期）', JSON.stringify(syn.sigBars) === '[96]' && JSON.stringify(syn.sigBearBars) === '[96]', JSON.stringify({ bull: syn.sigBars, bear: syn.sigBearBars }));
  check('資料不足時不產生轉折與波浪（不丟例外）', syn.shortPivots === 0 && syn.shortWave === null, JSON.stringify({ pivots: syn.shortPivots, wave: syn.shortWave }));

  // ---- 真實資料：找到一組成立的五浪並檢查 SVG ----
  const CANDIDATES = ['', '?market=crypto&symbol=BTC-USD&interval=1d', '?market=tw&symbol=2330.TW&interval=1d', '?market=us&symbol=AAPL&interval=1d', '?market=crypto&symbol=BTC-USD&interval=4h'];
  let hit = null, tried = [];
  for (const q of CANDIDATES) {
    await openPage(q);
    await ev("__lwLab.setIndicator('elliott', true)");
    await delay(500);
    const e = await ev('__lwLab.elliott()');
    tried.push({ q: q || '(default)', wave: !!(e && e.data && e.data.wave), groups: e ? e.groups : -1 });
    if (e && e.data && e.data.wave) { hit = e; break; }
  }
  check('真實 K 線可找出成立的五浪結構並畫出 SVG', !!hit && hit.groups === 1 && hit.lines === 7 && hit.labels.length === 8, JSON.stringify({ tried, hit: hit ? { dir: hit.dir, lines: hit.lines, labels: hit.labels } : null }).slice(0, 500));
  if (hit) {
    check('SVG 方向與資料一致，浪級標籤為 0～5', hit.dir === hit.data.wave.dir && ['0', '1', '2', '3', '4'].every(function (t, i) { return hit.labels[i] === t; }) && hit.labels[5].indexOf('5') === 0, JSON.stringify(hit.labels));
    check('ABC 回撤標籤帶比例、價位與「（模擬參考）」', hit.labels.slice(6).every(function (t) { return t.indexOf('ABC目標') === 0 && t.indexOf(SIM) >= 0 && /[0-9]/.test(t); }), JSON.stringify(hit.labels.slice(6)));
    const cls = await ev("(()=>{ const g=document.querySelector('#lab-draw-svg .lab-elliott'); return { bull: g.querySelectorAll('line.draw-elliott-bull').length, bear: g.querySelectorAll('line.draw-elliott-bear').length, fib: g.querySelectorAll('line.draw-elliott-fib').length, marks: g.querySelectorAll('.lab-draw-mark').length }; })()");
    check('折線 5 條（多頭綠或空頭紅）＋回撤虛線 2 條，且不登記為可選取的畫線', !!cls && (cls.bull === 5 || cls.bear === 5) && cls.fib === 2 && cls.marks === 0, JSON.stringify(cls));
    const inv = await ev("(()=>{ const w=__lwLab.elliott().data.wave; const cs=__lwLab.state.candles; const bad=[]; w.points.forEach(function(p){ const c=cs[p.index]; if(!c||c.time!==p.time){ bad.push('time:'+p.index); return; } const ref=p.type==='high'?c.high:c.low; if(Math.abs(ref-p.price)>1e-6) bad.push('price:'+p.index); }); const l=document.querySelector('#lab-draw-svg .lab-elliott line'); const y1=Number(l.getAttribute('y1')), x1=Number(l.getAttribute('x1')); const py=__lwLab.series.main.priceToCoordinate(w.points[0].price), px=__lwLab.chart.timeScale().timeToCoordinate(w.points[0].time); return { bad: bad, n: w.points.length, dy: Math.abs(y1-py), dx: Math.abs(x1-px) }; })()");
    check('波浪轉折點等於對應 K 線的高／低點，且 SVG 端點與圖表座標一致', !!inv && inv.bad.length === 0 && inv.n === 6 && inv.dy < 0.2 && inv.dx < 0.2, JSON.stringify(inv));
    const hits = await ev('__lwLab.drawState().hits');
    check('艾略特線條不參與畫線命中測試（不會被選取或轉成警示）', hits === 0, 'hits=' + hits);
  }

  // ---- 關閉後復原 ----
  await ev("__lwLab.setIndicator('elliott', false)");
  await delay(300);
  const off2 = await ev('__lwLab.elliott()');
  const noteOff = await ev("document.getElementById('lab-ind-elliott-note').hidden");
  const mk2 = await ev('__lwLab.markers()');
  check('關閉後 SVG 清除、警語隱藏、W2 標記消失', !!off2 && off2.groups === 0 && noteOff === true && !mk2.some(function (m) { return m.text.indexOf('W2') >= 0; }), JSON.stringify({ groups: off2 && off2.groups, noteHidden: noteOff, markers: mk2.length }));
  check('整個流程沒有未捕捉的例外', errs.length === 0, errs.slice(0, 3).join(' ;; '));
} catch (e) { console.log('TEST ERROR', e && e.stack || e); out.push(['FAIL', 'exception', String(e)]); }
finally {
  try { if (ws) ws.close(); } catch {}
  try { if (chrome && chrome.pid) (await import('node:child_process')).spawnSync('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
  try { if (server && server.pid) (await import('node:child_process')).spawnSync('taskkill', ['/PID', String(server.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
  try { rmSync(dataDir, { recursive: true, force: true }); } catch {}
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
}
const fails = out.filter(x => x[0] === 'FAIL');
console.log('SUMMARY pass=' + (out.length - fails.length) + ' fail=' + fails.length);
process.exit(fails.length ? 1 : 0);