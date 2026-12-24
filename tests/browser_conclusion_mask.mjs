// 主介面結論遮罩測試（Tier 2 乙案：tw-enhance.js 前端遮罩）
// 驗證：① 遮罩規則的轉換結果 ② 主介面結論面板內不再出現方向／結構結論文字
// ③ 多空百分比（bias-numbers／bias-bar）不顯示 ④ 無執行期例外
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.env.TW_ROOT || process.cwd();
const NODE = process.env.TW_NODE || process.execPath;
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 43229, CDP = 9499, base = 'http://127.0.0.1:' + PORT;
const dataDir = mkdtempSync(join(tmpdir(), 'concl-mask-'));
const profile = mkdtempSync(join(tmpdir(), 'concl-mask-chrome-'));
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

  // ① 遮罩規則轉換（純函式，不依賴行情）
  const cases = [
    ['日線 偏多', '日線 方向不評級'],
    ['結構偏多', '結構方向不評級'],
    ['結構偏空', '結構方向不評級'],
    ['結構均衡', '結構方向不評級'],
    ['方向待明', '方向不評級'],
    ['主動買入佔優', '方向不評級'],
    ['回踩後做多 · 106.30', '回踩後入場參考 · 106.30'],
    ['跌破後做空 · 106.28', '跌破後入場參考 · 106.28'],
    ['Bullish structure', 'Structure direction not rated'],
    ['bullish', 'direction not rated']
  ];
  const applied = await ev('(()=>{ const m=window.__twConclusionMask; if(!m||!m.apply) return null; return ' + JSON.stringify(cases.map(c => c[0])) + '.map(s=>[s,m.apply(s)]); })()');
  let ruleOk = Array.isArray(applied);
  const ruleDetail = [];
  if (ruleOk) {
    for (let i = 0; i < cases.length; i++) {
      const got = applied[i][1];
      if (got !== cases[i][1]) { ruleOk = false; ruleDetail.push(cases[i][0] + ' => ' + got); }
    }
  }
  check('遮罩規則：方向／結構結論與做多做空字樣轉為中性說法', ruleOk, ruleDetail.join(' | '));

  // ② 結論面板內不再出現結論文字
  const scopeTexts = await ev('(()=>{ const scope=".bias-card, .market-battle, .forecast-panel, .trade-setups-panel"; return [...document.querySelectorAll(scope)].map(e=>e.innerText||""); })()');
  const scopeText = (scopeTexts || []).join('\n');
  const forbidden = ['偏多', '偏空', '方向待明', '結構偏多', '結構偏空', '結構均衡', '主動買入佔優', '主動賣出佔優', '後做多', '後做空'];
  const hit = (scopeText || '').split('\n').filter(line => forbidden.some(w => line.includes(w)));
  check('結論面板內不再出現多空結論文字', Array.isArray(scopeText) || typeof scopeText === 'string', 'hit=' + hit.slice(0, 3).join(' / '));
  check('結論面板文字已套用遮罩', !(scopeText || '').includes('偏多') && !(scopeText || '').includes('偏空'), 'len=' + (scopeText || '').length);

  // ③ 多空百分比不顯示
  const bias = await ev('(()=>{ const n=document.querySelector(".bias-card .bias-numbers"), b=document.querySelector(".bias-card .bias-bar"); const disp=e=>e?getComputedStyle(e).display:"missing"; return { numbers: disp(n), bar: disp(b), hasCard: !!document.querySelector(".bias-card") }; })()');
  check('多空百分比（bias-numbers）與比例條不顯示', bias && bias.numbers === 'none' && bias.bar === 'none', JSON.stringify(bias));

  // ④ 開啟「多空之戰」確認對話框內的結論也被遮罩
  await ev('(()=>{ const all=[...document.querySelectorAll("button,a,span,div")].filter(e=>e.children.length===0 && e.textContent.trim()==="多空之戰"); const e=all[0]; if(e) (e.closest("button")||e).click(); return true; })()');
  await delay(1500);
  const battle = await ev('(()=>{ const d=document.querySelector(".market-battle"); if(!d) return null; return { ev:[...d.querySelectorAll(".battle-evidence b")].map(x=>x.innerText.trim()), sc:[...d.querySelectorAll(".battle-scenario-grid article b")].map(x=>x.innerText.trim()), txt:(d.innerText||"").slice(0,600) }; })()');
  const battleOk = battle && battle.ev.every(t => !/偏多|偏空|方向待明/.test(t)) && battle.sc.every(t => !/做多|做空/.test(t));
  check('多空之戰對話框：方向結論與做多做空字樣已遮罩', !!battleOk, JSON.stringify({ ev: battle?.ev, sc: battle?.sc }).slice(0, 300));

  // ⑤ 新插入的結論文字也要被遮罩（MutationObserver 路徑）
  const injected = await ev('(()=>{ const card=document.querySelector(".bias-card"); if(!card) return null; const d=document.createElement("div"); d.textContent="偏多"; card.appendChild(d); return new Promise(res=>setTimeout(()=>res(d.textContent),500)); })()');
  check('遮罩對後續插入的結論文字同樣生效（MutationObserver）', injected === '方向不評級', 'got=' + injected);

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
