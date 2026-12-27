// 主介面結論遮罩測試（Tier 2 乙案：tw-enhance.js 前端遮罩）
// 驗證：① 遮罩規則的轉換結果（中英文對照）② 主介面結論面板內不再出現方向／結構結論文字
// ③ 多空百分比（bias-numbers／bias-bar）不顯示 ④ 多空之戰對話框 ⑤ 後續插入的文字同樣被遮
// ⑥ 英文語系同樣被遮 ⑦ 全頁不殘留結構信號名稱與方案方向標籤
//
// 3.11.13 修：原本 ② 的斷言是恆真的（Array.isArray(scopeText) || typeof scopeText === 'string'，
// scopeText 必定是字串），真正算出的 hit 完全沒被拿來斷言；④ 在資料沒載入時也會真空通過。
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
const SCOPE = ".bias-card, .market-battle, .forecast-panel, .trade-setups-panel";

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

  // ① 遮罩規則轉換（純函式，不依賴行情）：中文 + 英文對照
  const cases = [
    ['日線 偏多', '日線 方向不評級'],
    ['結構偏多', '結構方向不評級'],
    ['結構偏空', '結構方向不評級'],
    ['結構均衡', '結構方向不評級'],
    ['方向待明', '方向不評級'],
    ['主動買入佔優', '方向不評級'],
    ['回踩後做多 · 106.30', '回踩後入場參考 · 106.30'],
    ['跌破後做空 · 106.28', '跌破後入場參考 · 106.28'],
    ['突破後做多', '突破後入場參考'],
    ['反彈後做空', '反彈後入場參考'],
    ['Bullish structure', 'Structure direction not rated'],
    ['bullish', 'direction not rated'],
    // 3.11.13：英文語系對稱（原本只認 bullish／bearish 單字，組合句與標題都漏網）
    ['Daily bullish', 'Daily direction not rated'],
    ['Buyers lead the tape', 'Tape flow not rated'],
    ['Sellers lead the tape', 'Tape flow not rated'],
    ['Bull case', 'Scenario not rated'],
    ['Bear case', 'Scenario not rated'],
    ['Buy after breakout', 'Entry reference after breakout'],
    ['Buy after pullback', 'Entry reference after pullback'],
    ['Short after breakdown', 'Entry reference after breakdown'],
    ['Short after rebound', 'Entry reference after rebound'],
    ['Long setup', 'Setup reference'],
    ['Short setup', 'Setup reference'],
    // 3.11.15：英文語系再對稱。app.js 另有「View long/short setup」（按鈕 title 與摘要）
    // 與「unclear／undecided」（＝中文「方向待明」），原本只認大寫的 setup → 英文版會漏出多空結論。
    ['View long setup', 'View setup reference'],
    ['View short setup', 'View setup reference'],
    ['View short setup (alternative)', 'View setup reference (alternative)'],
    ['unclear', 'direction not rated'],
    ['undecided', 'direction not rated'],
    ['4 hours unclear', '4 hours direction not rated'],
    ['Direction is unclear. Watch support and resistance first.', 'Direction is not rated. Watch support and resistance first.'],
    // 3.11.13：結構信號名稱與方案方向標籤（中文版原本也漏網）
    ['類三買', '型態參考'],
    ['三買觀察', '型態觀察參考'],
    ['三賣觀察', '型態觀察參考'],
    ['中樞買觀察', '型態觀察參考'],
    ['中樞賣觀察', '型態觀察參考'],
    ['做多方案', '方案參考'],
    ['做空方案', '方案參考'],
    ['多方觀察', '場景參考'],
    ['空方觀察', '場景參考']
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
  check('遮罩規則：方向／結構結論與做多做空字樣轉為中性說法（中英文對稱）', ruleOk, ruleDetail.join(' | '));

  // ② 結論面板內不再出現結論文字（先確認面板真的有渲染，避免選擇器失配造成空轉通過）
  const scopeTexts = await ev('(()=>{ const scope=' + JSON.stringify(SCOPE) + '; return [...document.querySelectorAll(scope)].map(e=>e.innerText||""); })()');
  const scopeText = (scopeTexts || []).join('\n');
  check('結論面板已渲染（前置守門）', (scopeTexts || []).length > 0 && scopeText.length > 0,
    'panels=' + (scopeTexts || []).length + ' len=' + scopeText.length);
  const forbidden = ['偏多', '偏空', '方向待明', '結構偏多', '結構偏空', '結構均衡', '主動買入佔優', '主動賣出佔優',
    '後做多', '後做空', '做多方案', '做空方案', '多方觀察', '空方觀察', '類三買', '三買觀察', '三賣觀察'];
  const hit = (scopeText || '').split('\n').filter(line => forbidden.some(w => line.includes(w)));
  check('結論面板內不再出現多空結論文字', hit.length === 0, 'hit=' + hit.slice(0, 3).join(' / '));

  // ③ 多空百分比不顯示
  const bias = await ev('(()=>{ const n=document.querySelector(".bias-card .bias-numbers"), b=document.querySelector(".bias-card .bias-bar"); const disp=e=>e?getComputedStyle(e).display:"missing"; return { numbers: disp(n), bar: disp(b), hasCard: !!document.querySelector(".bias-card") }; })()');
  check('多空百分比（bias-numbers）與比例條不顯示', bias && bias.numbers === 'none' && bias.bar === 'none', JSON.stringify(bias));

  // ④ 開啟「多空之戰」：3.11.39 起 K線依據三列（.battle-evidence）已獲使用者授權解除遮罩，
  //    對話框其餘文字仍受遮罩。
  await ev('(()=>{ const all=[...document.querySelectorAll("button,a,span,div")].filter(e=>e.children.length===0 && e.textContent.trim()==="多空之戰"); const e=all[0]; if(e) (e.closest("button")||e).click(); return true; })()');
  await waitFor('(()=>{const d=document.querySelector(".market-battle"); if(!d) return false; const b=[...d.querySelectorAll(".battle-evidence b")].map(x=>x.innerText.trim()); return b.length>0;})()', v => v === true, 40, 500);
  const battle = await ev('(()=>{ const d=document.querySelector(".market-battle"); if(!d) return null; const evEl=d.querySelector(".battle-evidence"); const clone=d.cloneNode(true); clone.querySelectorAll(".battle-evidence").forEach(n=>n.remove()); return { ev:[...d.querySelectorAll(".battle-evidence b")].map(x=>x.innerText.trim()), evTxt: evEl?evEl.innerText:"", sc:[...d.querySelectorAll(".battle-scenario-grid article b")].map(x=>x.innerText.trim()), txt:(clone.innerText||"") }; })()');
  const restHit = (battle && battle.txt ? battle.txt : '').split('\n').filter(line => forbidden.some(w => line.includes(w)));
  check('多空之戰對話框已開啟，且 K線依據以外不再出現多空結論文字', !!battle && restHit.length === 0,
    'hit=' + restHit.slice(0, 3).join(' / ') + ' txtLen=' + (battle && battle.txt ? battle.txt.length : 0));
  check('K線依據三列已解除遮罩（方向與方向評級照實顯示）',
    !!battle && battle.evTxt.includes('方向評級') && !battle.evTxt.includes('方向不評級'),
    battle ? JSON.stringify(battle.ev).slice(0, 200) : 'null');
  const scOk = battle && battle.sc.every(t => !/偏多|偏空|方向待明|做多|做空/.test(t));
  check('多空之戰對話框：情境卡的方向結論與做多做空字樣仍被遮罩', !!scOk, JSON.stringify({ sc: battle?.sc }).slice(0, 300));

  // ⑤ 新插入的結論文字也要被遮罩（MutationObserver 路徑）
  const injected = await ev('(()=>{ const card=document.querySelector(".bias-card"); if(!card) return null; const d=document.createElement("div"); d.textContent="偏多"; card.appendChild(d); return new Promise(res=>setTimeout(()=>res(d.textContent),500)); })()');
  check('遮罩對後續插入的結論文字同樣生效（MutationObserver）', injected === '方向不評級', 'got=' + injected);

  // ⑥ 全頁不殘留結構信號名稱與方案方向標籤（這些用語只出現在結論面板，應整頁清乾淨）
  const docHit = await ev('(()=>{ const bad=' + JSON.stringify(['類三買', '三買觀察', '三賣觀察', '中樞買觀察', '中樞賣觀察', '做多方案', '做空方案', '多方觀察', '空方觀察']) + '; const t=(document.body&&document.body.innerText)||""; return bad.filter(w=>t.includes(w)); })()');
  check('全頁不殘留結構信號名稱與方案方向標籤', Array.isArray(docHit) && docHit.length === 0, JSON.stringify(docHit));

  check('no runtime exceptions on main page', errs.length === 0, errs.slice(0, 3).join(' ;; ').slice(0, 300));

  // ⑦ 英文語系：同一套遮罩規則同樣生效（3.11.13 修：原本英文版幾乎沒遮到）
  await ev('(()=>{ try { localStorage.setItem("chan-language-v1","en"); } catch (e) {} return true; })()');
  await send('Page.reload');
  const readyEn = await waitFor('(()=>{const p=document.querySelector(".draw-picker");return !!(p&&!p.disabled);})()', v => v === true, 120, 500);
  check('英文語系：主介面載入完成', readyEn === true);
  await delay(3000);
  const enState = await ev('(()=>{ const els=[...document.querySelectorAll(' + JSON.stringify(SCOPE) + ')]; const text=els.map(e=>e.innerText||"").join("\\n"); return { panels: els.length, len: text.length, hasBias: !!document.querySelector(".bias-card"), text }; })()');
  check('英文語系：結論面板有渲染（前置守門）', !!(enState && enState.hasBias && enState.len > 0),
    'panels=' + (enState && enState.panels) + ' len=' + (enState && enState.len));
  const enForbidden = ['bullish', 'bearish', 'bull case', 'bear case', 'buy after breakout', 'buy after pullback',
    'short after breakdown', 'short after rebound', 'long setup', 'short setup', 'buyers lead the tape', 'sellers lead the tape',
    'unclear', 'undecided'];
  const enText = (enState && enState.text) || '';
  const enHit = enText.toLowerCase().split('\n').filter(line => enForbidden.some(w => line.toLowerCase().includes(w)));
  check('英文語系：結論面板內不再出現方向／結構結論文字', enHit.length === 0, 'hit=' + enHit.slice(0, 3).join(' / '));

  // ⑧ 3.11.15：title／aria-label 屬性也會把方向用語送到 tooltip 與螢幕閱讀器 → 屬性同樣要乾淨
  const attrHit = await ev('(()=>{ const bad=/long setup|short setup|bullish|bearish|\\bunclear\\b|\\bundecided\\b/i; const out=[]; document.querySelectorAll("[title],[aria-label]").forEach(e=>{ ["title","aria-label"].forEach(a=>{ const v=e.getAttribute(a)||""; if (bad.test(v)) out.push(a+"="+v); }); }); return [...new Set(out)]; })()');
  check('方向用語不出現在 title／aria-label 屬性', Array.isArray(attrHit) && attrHit.length === 0, JSON.stringify(attrHit).slice(0, 300));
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
