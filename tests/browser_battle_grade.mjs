// K線依據三列的「方向評級」驗證（3.11.39）
// 驗證：① 三列皆渲染方向值與方向評級 ② 評級文字必為五級之一（或暫無資料）
// ③ 評級 class 與文字一致 ④ 這三列已解除合規遮罩 ⑤ 對話框其餘文字仍受遮罩
// ⑥ 警語註記存在 ⑦ twRate5 規則表實測 ⑧ 方向值與評級同向 ⑨ 無執行期例外
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.env.TW_ROOT || process.cwd();
const NODE = process.env.TW_NODE || process.execPath;
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 44051, CDP = 9451, base = 'http://127.0.0.1:' + PORT;
const dataDir = mkdtempSync(join(tmpdir(), 'battle-grade-'));
const profile = mkdtempSync(join(tmpdir(), 'battle-grade-chrome-'));
const out = [];
const check = (n, c, i = '') => { out.push([c ? 'PASS' : 'FAIL', n, i]); console.log((c ? 'PASS ' : 'FAIL ') + n + (i ? ' | ' + i : '')); };
let server, chrome, ws, id = 0;
const pending = new Map();
const errs = [];
const send = (method, params = {}) => new Promise((resolve, reject) => { const i = ++id; pending.set(i, { resolve, reject }); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async expr => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result?.value; };
const waitFor = async (expr, ok, tries = 120, ms = 500) => { let v = null; for (let i = 0; i < tries; i++) { await delay(ms); try { v = await ev(expr); } catch {} if (ok(v)) return v; } return v; };

try {
  server = spawn(NODE, ['server.mjs', '--port', String(PORT)], { cwd: ROOT, env: { ...process.env, TREND_WORKBENCH_DATA: dataDir }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  for (let i = 0; i < 60; i++) { try { const r = await fetch(base + '/health'); if (r.ok) break; } catch {} await delay(300); }
  chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=' + CDP, '--user-data-dir=' + profile, '--window-size=1600,1000', 'about:blank'], { stdio: 'ignore', windowsHide: true });
  for (let i = 0; i < 60; i++) { try { const r = await fetch('http://127.0.0.1:' + CDP + '/json/version'); if (r.ok) break; } catch {} await delay(300); }
  const page = (await (await fetch('http://127.0.0.1:' + CDP + '/json/list')).json()).find(t => t.type === 'page');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
  ws.addEventListener('message', evt => {
    const m = JSON.parse(typeof evt.data === 'string' ? evt.data : Buffer.from(evt.data).toString());
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); return; }
    if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text || 'exception');
  });
  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.navigate', { url: base + '/' });
  const ready = await waitFor('(()=>{const p=document.querySelector(".draw-picker");return !!(p&&!p.disabled);})()', v => v === true, 120, 500);
  check('main chart ready', ready === true);
  await delay(2500);
  // 切到有即時行情的標的（BTC/USDT），讓三列真的帶方向值，而不是停在「暫無資料」
  await ev('(()=>{const b=[...document.querySelectorAll("button")].filter(e=>!e.classList.contains("watch-star") && /BTC\\/USDT/.test(e.innerText||"")); if(b.length) b[0].click(); return true; })()');
  await delay(15000);

  // ⑦ twRate5 規則表（先驗純函式，與行情無關）
  const cases = [
    [['long', ['long', 'long']], 'strong-long'],
    [['long', ['long', 'short']], 'long'],
    [['long', ['short', 'short']], 'neutral'],
    [['long', ['neutral', undefined]], 'long'],
    [['long', ['long', 'neutral']], 'long'],
    [['short', ['short', 'short']], 'strong-short'],
    [['short', ['long', 'long']], 'neutral'],
    [['short', ['short', 'neutral']], 'short'],
    [['neutral', ['long', 'long']], 'neutral'],
    [[undefined, ['long', 'long']], null],
    [['long', ['long', 'short'], 'strengthening'], 'long'],
    [['long', ['long', 'neutral'], 'strengthening'], 'strong-long'],
    [['long', ['long', 'long'], 'weakening'], 'strong-long'],
    [['short', ['short', 'neutral'], 'strengthening'], 'strong-short'],
    [['long', [], 'strengthening'], 'long'],
    [['long', ['short', 'neutral'], 'strengthening'], 'neutral']
  ];
  const rated = await ev('(()=>{ const f=window.__twRate5; if(typeof f!=="function") return null; return ' + JSON.stringify(cases.map(c => c[0])) + '.map(a=>f(a[0],a[1],a[2])); })()');
  let rateOk = Array.isArray(rated);
  const rateDetail = [];
  if (rateOk) {
    for (let i = 0; i < cases.length; i++) {
      if (rated[i] !== cases[i][1]) { rateOk = false; rateDetail.push(JSON.stringify(cases[i][0]) + ' => ' + JSON.stringify(rated[i]) + '（期望 ' + JSON.stringify(cases[i][1]) + '）'); }
    }
  }
  check('twRate5 規則表：三列同向＝強、分歧＝中性、其餘＝偏、無資料＝null', rateOk, rateDetail.join(' | '));

  // 開啟「多空之戰」
  await ev('(()=>{ const all=[...document.querySelectorAll("button,a,span,div")].filter(e=>e.children.length===0 && e.textContent.trim()==="多空之戰"); const e=all[0]; if(e) (e.closest("button")||e).click(); return true; })()');
  const hasGrade = await waitFor('(()=>{const d=document.querySelector(".market-battle"); return !!(d&&d.querySelectorAll(".battle-evidence .battle-grade").length>=3);})()', v => v === true, 60, 500);
  check('多空之戰已開啟且三列皆渲染方向評級', hasGrade === true);

  const st = await ev(`(()=>{ const d=document.querySelector(".market-battle"); if(!d) return null; const evEl=d.querySelector(".battle-evidence");
    const rows=[...d.querySelectorAll(".battle-evidence > div")].map(r=>({ label:(r.querySelector("span")||{}).innerText||"", dir:(()=>{const b=r.querySelector("b");return b?b.innerText.trim():""})(), grade:(()=>{const g=r.querySelector(".battle-grade");return g?g.innerText.trim():""})(), cls:(()=>{const g=r.querySelector(".battle-grade");return g?g.className:""})() }));
    const clone=d.cloneNode(true); clone.querySelectorAll(".battle-evidence").forEach(n=>n.remove());
    return { rows, labels:[...d.querySelectorAll(".battle-evidence .battle-grade-label")].map(x=>x.innerText.trim()), evTxt: evEl?evEl.innerText:"", restTxt: clone.innerText||"", note:(()=>{const n=d.querySelector(".battle-structure .battle-grade-note");return n?n.innerText:""})() }; })()`);

  check('三列標籤為 本週期預判／MACD／更大週期，且各有一個「方向評級」標籤',
    !!st && st.rows.length === 3 && st.labels.length === 3 && st.labels.every(t => t === '方向評級') &&
    /本週期預判/.test(st.rows[0].label) && /MACD/.test(st.rows[1].label) && /更大週期/.test(st.rows[2].label),
    st ? JSON.stringify(st.rows.map(r => r.label)) + ' labels=' + JSON.stringify(st.labels) : 'null');

  const GRADES = ['強多', '偏多', '中性', '偏空', '強空', '暫無資料'];
  const gradeBad = st ? st.rows.filter(r => GRADES.indexOf(r.grade) < 0) : [];
  check('方向評級文字全部屬於五級（強多／偏多／中性／偏空／強空）或暫無資料', !!st && gradeBad.length === 0,
    st ? JSON.stringify(st.rows.map(r => r.grade)) : 'null');

  const CLS = { '強多': 'battle-grade-strong-long', '偏多': 'battle-grade-long', '中性': 'battle-grade-neutral', '偏空': 'battle-grade-short', '強空': 'battle-grade-strong-short', '暫無資料': 'battle-grade-none' };
  const clsBad = st ? st.rows.filter(r => !String(r.cls).includes(CLS[r.grade] || '___')) : [];
  check('評級樣式 class 與文字一致', !!st && clsBad.length === 0,
    st ? JSON.stringify(st.rows.map(r => r.cls + '=' + r.grade)) : 'null');

  check('這三列已解除合規遮罩（不出現「方向不評級」）', !!st && !st.evTxt.includes('方向不評級'), st ? st.evTxt.replace(/\s+/g, ' ').slice(0, 160) : 'null');

  const forbidden = ['偏多', '偏空', '方向待明', '結構偏多', '結構偏空', '結構均衡', '主動買入佔優', '主動賣出佔優', '後做多', '後做空', '做多方案', '做空方案'];
  const restHit = (st ? st.restTxt : '').split('\n').filter(line => forbidden.some(w => line.includes(w)));
  check('對話框其餘文字仍受遮罩（不出現多空結論）', !!st && restHit.length === 0, 'hit=' + restHit.slice(0, 3).join(' / '));

  check('警語註記位於「K線依據」區塊內且含（非投資建議、非建議買賣點）', !!st && /非投資建議/.test(st.note) && /非建議買賣點/.test(st.note), st ? st.note.slice(0, 120) : 'null');

  // 實測行情（不列為失敗條件：離線環境會停在「暫無資料」，結構檢查仍成立）
  const live = st ? st.rows.filter(r => r.dir && r.dir !== '暫無資料') : [];
  console.log('INFO 實測三列 ' + JSON.stringify(st ? st.rows.map(r => r.label + '：' + r.dir + ' → ' + r.grade) : null));
  console.log('INFO 有實際方向值的列數 = ' + live.length);

  // 方向值與評級必須同向（中性／暫無資料除外）
  const dirOf = t => (t.includes('偏多') ? 'long' : t.includes('偏空') ? 'short' : t.includes('方向待明') ? 'neutral' : '');
  const gradeOf = t => (t === '強多' ? 'long' : t === '偏多' ? 'long' : t === '偏空' ? 'short' : t === '強空' ? 'short' : '');
  const mis = st ? st.rows.filter(r => { const d2 = dirOf(r.dir), g2 = gradeOf(r.grade); return g2 && d2 && g2 !== d2; }) : [];
  check('方向值與評級同向（強多／偏多必對應偏多方向，強空／偏空必對應偏空方向）', !!st && mis.length === 0,
    st ? JSON.stringify(st.rows.map(r => r.dir + '→' + r.grade)) : 'null');

  check('no runtime exceptions on main page', errs.length === 0, errs.slice(0, 3).join(' ;; ').slice(0, 300));
} catch (e) { console.log('TEST ERROR', e && e.stack || e); out.push(['FAIL', 'exception', String(e)]); }
finally {
  try { ws?.close(); } catch {}
  if (chrome?.pid) try { spawnSync('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
  if (server?.pid) try { spawnSync('taskkill', ['/PID', String(server.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
  try { rmSync(dataDir, { recursive: true, force: true }); } catch {}
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
}
const fails = out.filter(x => x[0] === 'FAIL');
console.log('SUMMARY pass=' + (out.length - fails.length) + ' fail=' + fails.length);
if (fails.length) process.exitCode = 1;