import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const ROOT = process.env.TW_ROOT || process.cwd();
const NODE = process.env.TW_NODE || process.execPath;
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 43897, CDP = 9347, base = 'http://127.0.0.1:' + PORT;
const dataDir = mkdtempSync(join(tmpdir(), 'lw-drawers-'));
const profile = mkdtempSync(join(tmpdir(), 'lw-drawers-chrome-'));
const out=[]; const check=(n,c,i='')=>{out.push([c?'PASS':'FAIL',n,i]);console.log((c?'PASS ':'FAIL ')+n+(i?' | '+i:''));};
let server, chrome, ws, id=0; const pending=new Map(); const errs=[];
try {
  server = spawn(NODE, ['server.mjs','--port',String(PORT)], { cwd: ROOT, env: { ...process.env, TREND_WORKBENCH_DATA: dataDir }, stdio: ['ignore','pipe','pipe'], windowsHide: true });
  let se=''; server.stderr.on('data', d => se += d.toString());
  let health; for (let i=0;i<50;i++){ try { const r=await fetch(base+'/health'); if(r.ok){ health=await r.json(); break; } } catch {} await delay(300); }
  check('isolated server up', !!health, se.slice(0,100));
  chrome = spawn(CHROME, ['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--remote-debugging-port='+CDP,'--user-data-dir='+profile,'--window-size=1500,950','about:blank'], { stdio:'ignore', windowsHide:true });
  for (let i=0;i<50;i++){ try { const r=await fetch('http://127.0.0.1:'+CDP+'/json/version'); if(r.ok){ break; } } catch {} await delay(300); }
  const page = (await (await fetch('http://127.0.0.1:'+CDP+'/json/list')).json()).find(t=>t.type==='page');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
  const send = (method, params={}) => new Promise((resolve, reject) => { const i=++id; pending.set(i,{resolve,reject}); ws.send(JSON.stringify({ id:i, method, params })); });
  ws.addEventListener('message', ev => {
    const m = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString());
    if (m.id && pending.has(m.id)) { const p=pending.get(m.id); pending.delete(m.id); m.error?p.reject(new Error(m.error.message)):p.resolve(m.result); return; }
    if (m.method==='Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text || 'exception');
  });
  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.navigate', { url: base + '/lw-lab.html' });
  const ev = async expr => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result?.value; };
  const waitEval = async (expr, ok, tries=60, ms=500) => { let v=null; for (let i=0;i<tries;i++){ await delay(ms); try { v = await ev(expr); } catch {} if (ok(v)) return v; } return v; };
  let snap = null;
  for (let i=0;i<120;i++) { await delay(500); try { snap = await ev('window.__lwLab ? __lwLab.snapshot() : null'); } catch {} if (snap && snap.candles > 0 && !snap.loading) break; }
  if (!snap || snap.candles === 0) {
    // 上游暫時逾時時按一次重新載入再等，避免單次網路抖動就判定失敗
    await ev('(()=>{ const b=document.getElementById("lab-reload"); if(b) b.click(); })()').catch(()=>{});
    for (let i=0;i<120;i++) { await delay(500); try { snap = await ev('window.__lwLab ? __lwLab.snapshot() : null'); } catch {} if (snap && snap.candles > 0 && !snap.loading) break; }
  }
  check('lab page loaded with indicators', !!snap && snap.candles > 0 && snap.errors.length === 0);
  const btns = await ev('({news: !!document.getElementById("lab-news-toggle"), agent: !!document.getElementById("lab-agent-toggle"), newsText: document.getElementById("lab-news-toggle")?.innerText.trim(), agentText: document.getElementById("lab-agent-toggle")?.innerText.trim()})');
  check('header has 新聞 and 智能體 buttons', btns && btns.news && btns.agent && btns.newsText === '新聞' && btns.agentText === '智能體', JSON.stringify(btns));

  // ---- 新聞抽屜 ----
  await ev('document.getElementById("lab-news-toggle").click()');
  await delay(600);
  const newsOpen = await ev('(()=>{const p=document.getElementById("lab-news-panel"); const h=document.querySelector(".lab-top").getBoundingClientRect(); const r=p.getBoundingClientRect(); return {hidden:p.hidden, expanded:document.getElementById("lab-news-toggle").getAttribute("aria-expanded"), ctx:document.getElementById("lab-news-context").innerText, top:Math.round(r.top), bottom:Math.round(r.bottom), hb:Math.round(h.bottom), vh:innerHeight, right:Math.round(r.right), vw:innerWidth};})()');
  check('news panel opens below header and stays inside the viewport', newsOpen && newsOpen.hidden===false && newsOpen.expanded==='true' && newsOpen.ctx.includes('2330.TW') && newsOpen.top >= newsOpen.hb && newsOpen.bottom <= newsOpen.vh && newsOpen.right <= newsOpen.vw, JSON.stringify(newsOpen));
  let items = await waitEval('(()=>{const list=[...document.querySelectorAll("#lab-news-list .lab-news-item")]; return {count:list.length, status:document.getElementById("lab-news-status").innerText, hiddenStatus:document.getElementById("lab-news-status").hidden, first: list[0] ? {title:list[0].querySelector(".lab-news-item-title")?.innerText||"", href:list[0].href, target:list[0].target, rel:list[0].rel, source:list[0].querySelector(".lab-news-item-source")?.innerText||"", meta:list[0].querySelector(".lab-news-item-meta")?.innerText||""} : null, foot:document.getElementById("lab-news-foot").innerText};})()', v => v && v.count > 0, 40, 500);
  check('news items loaded with title/link/source/time and footer', items && items.count >= 1 && items.first && items.first.title.length > 4 && /^https?:\/\//.test(items.first.href) && items.first.target === '_blank' && items.first.rel.includes('noopener') && items.first.source.length > 0 && items.foot.includes('來源：'), JSON.stringify(items && {count: items.count, first: items.first && items.first.title.slice(0, 30), src: items.first && items.first.source, foot: items.foot.slice(0, 60)}));
  // 搜尋
  await ev('(()=>{ const i=document.getElementById("lab-news-input"); i.value="台積電"; document.getElementById("lab-news-form").dispatchEvent(new Event("submit",{bubbles:true,cancelable:true})); })()');
  let searched = await waitEval('(()=>{const list=[...document.querySelectorAll("#lab-news-list .lab-news-item")]; return {count:list.length, ctx:document.getElementById("lab-news-context").innerText, clearHidden:document.getElementById("lab-news-clear").hidden, titles:list.slice(0,3).map(x=>x.querySelector(".lab-news-item-title")?.innerText||"")};})()', v => v && v.ctx.startsWith('搜尋：台積電') && v.count > 0, 40, 500);
  check('news keyword search works and shows clear button', searched && searched.ctx === '搜尋：台積電' && searched.count >= 1 && searched.count <= 30 && searched.clearHidden === false, JSON.stringify({count: searched?.count, ctx: searched?.ctx}));
  await ev('document.getElementById("lab-news-clear").click()');
  let clearedSearch = await waitEval('(()=>{const list=[...document.querySelectorAll("#lab-news-list .lab-news-item")]; return {count:list.length, ctx:document.getElementById("lab-news-context").innerText, input:document.getElementById("lab-news-input").value, clearHidden:document.getElementById("lab-news-clear").hidden};})()', v => v && v.ctx.includes('2330.TW') && v.count > 0, 40, 500);
  check('clearing news search restores symbol news', clearedSearch && clearedSearch.ctx.includes('2330.TW') && clearedSearch.input === '' && clearedSearch.clearHidden === true && clearedSearch.count > 0, JSON.stringify({ctx: clearedSearch?.ctx, count: clearedSearch?.count}));
  // 重新整理
  await ev('document.getElementById("lab-news-refresh").click()');
  await delay(300);
  let refreshDone = await waitEval('(()=>{const b=document.getElementById("lab-news-refresh"); const list=[...document.querySelectorAll("#lab-news-list .lab-news-item")]; return {disabled:b.disabled, count:list.length, status:document.getElementById("lab-news-status").innerText};})()', v => v && v.disabled === false && v.count > 0, 40, 500);
  check('news refresh re-fetches and re-enables button', refreshDone && refreshDone.disabled === false && refreshDone.count > 0, JSON.stringify(refreshDone));

  // ---- 智能體抽屜 ----
  await ev('document.getElementById("lab-agent-toggle").click()');
  await delay(600);
  const agentOpen = await ev('(()=>({newsHidden:document.getElementById("lab-news-panel").hidden, agentHidden:document.getElementById("lab-agent-panel").hidden, expanded:document.getElementById("lab-agent-toggle").getAttribute("aria-expanded"), ctx:document.getElementById("lab-agent-context").innerText, bubbles:[...document.querySelectorAll("#lab-agent-messages .lab-bubble")].map(b=>b.innerText), chips:[...document.querySelectorAll("#lab-agent-chips .lab-chip-btn")].map(b=>b.innerText), foot:document.getElementById("lab-agent-foot").innerText}))()');
  console.log('AGENT-OPEN', JSON.stringify(agentOpen).slice(0, 600));
  check('opening 智能體 closes news and shows welcome + 7 quick chips', agentOpen && agentOpen.newsHidden === true && agentOpen.agentHidden === false && agentOpen.expanded === 'true' && agentOpen.ctx.includes('2330.TW') && agentOpen.ctx.includes('日線') && agentOpen.bubbles.length === 1 && agentOpen.bubbles[0].includes('圖表智能體') && agentOpen.chips.length === 7 && agentOpen.chips.join(',') === '快速分析,結構分析（畫線）,均線結構,高低點區,指標數值,波動與風險,量能' && agentOpen.foot.includes('本機技術分析模式'), JSON.stringify({ctx: agentOpen?.ctx, chips: agentOpen?.chips, foot: agentOpen?.foot}));
  const banner0 = await ev('(()=>{const b=document.getElementById("lab-agent-banner"); const btn=document.getElementById("lab-agent-settings-btn"); const bannerBtn=document.getElementById("lab-agent-banner-btn"); const link=document.getElementById("lab-agent-banner-guide"); const chat=document.getElementById("lab-agent-chat"); const view=document.getElementById("lab-agent-settings-view"); return {hidden:b.hidden, text:b.innerText, cls:b.className, btnText:bannerBtn?.innerText||"", linkHref:link?.getAttribute("href")||"", linkTarget:link?.target||"", settingsBtn:btn?.innerText||"", chatHidden:chat?.hidden, viewHidden:view?.hidden};})()');
  console.log('BANNER0', JSON.stringify(banner0));
  check('chat view shows prominent setup banner and AI 設定 button', banner0 && !banner0.hidden && banner0.text.includes('本機技術分析模式') && banner0.text.includes('Gemini') && banner0.btnText === '立即設定 AI 模型' && banner0.linkHref === '/lw-lab-agent-guide.html' && banner0.linkTarget === '_blank' && banner0.settingsBtn === 'AI 設定' && banner0.chatHidden === false && banner0.viewHidden === true, JSON.stringify(banner0).slice(0, 320));
  // 斷言用完整摘要與較寬的樣本根數範圍：摘要長度與根數會隨即時資料變動，
  // 先截斷 200 字再斷言會把「近期低點區」切掉、根數上限寫死 800 也會被 801 根打斷。
  const snapInfo = await ev('(()=>{const s=window.__lwLab.agentSnapshot(); if(!s) return null; const rep=window.LWLabAgent.buildReport(s)||{}; return {mix:s.signalMix, low:s.levels.lowZones.length, high:s.levels.highZones.length, lowTouches:s.levels.lowZones.map(z=>z.touches), highTouches:s.levels.highZones.map(z=>z.touches), hasBias:("bias" in s), hasScore:("score" in s), hasStop:("stopLong" in s), sections:s.sections.map(x=>x.title), summary:s.summary, sample:s.sample, bars: s.sample ? s.sample.bars : 0, volaFirst: (s.sections[3].items[0]||""), biasLine: rep.biasLine||""};})()');
  console.log('SNAPINFO', JSON.stringify(snapInfo));
  check('local agent snapshot exposes facts only (signal mix + price zones with touch counts, no bias/score/stop fields)', snapInfo && snapInfo.mix && snapInfo.mix.total > 0 && snapInfo.mix.up + snapInfo.mix.flat + snapInfo.mix.down === snapInfo.mix.total && snapInfo.low >= 1 && snapInfo.high >= 1 && snapInfo.hasBias === false && snapInfo.hasScore === false && snapInfo.hasStop === false && snapInfo.sections.join(',') === '趨勢與均線,動能指標,量能,波動與區間,近期高低點區,結構化分析,風險提醒' && snapInfo.bars >= 700 && snapInfo.bars <= 900 && snapInfo.summary.includes('分析樣本 ' + snapInfo.bars + ' 根 K 線') && snapInfo.summary.includes('近期低點區') && snapInfo.volaFirst.includes('分析樣本：' + snapInfo.bars + ' 根 K 線'), JSON.stringify(snapInfo && {mix:snapInfo.mix, low:snapInfo.low, high:snapInfo.high, bars:snapInfo.bars}));
  check('agent output carries no directional verdict, no score and no stop price', snapInfo && !/偏多|偏空|強多|強空|信心|綜合評分|一致度|停損|目標價/.test(snapInfo.summary + snapInfo.biasLine) && /訊號分布/.test(snapInfo.biasLine), JSON.stringify({biasLine:snapInfo?.biasLine, summary:snapInfo?.summary}).slice(0, 320));
  check('local snapshot exposes sample range and recent-bars context for LLM', await ev('(()=>{const s=window.__lwLab.agentSnapshot(); const txt=window.LWLabAgent.recentBarsText(window.__lwLab.state.candles, 40); const lines=txt.split(String.fromCharCode(10)); return !!s.sample && !!s.sample.from && !!s.sample.to && lines.length===40 && lines[0].includes(" O ") && lines[0].includes(" C ") && lines[0].includes(" V ");})()'));
  // 3.11.13：樣本組成必須被釘住——樣本根數等於目前載入的 K 線數，且區間涵蓋最新一根
  // （原本只寫死 bars === 800，放寬成 >= 700 後就沒有任何測試守住樣本組成）
  const sampleInfo = await ev('(()=>{const s=window.__lwLab.state; const a=window.__lwLab.agentSnapshot(); if(!s||!a||!a.sample) return null; const last=s.candles[s.candles.length-1]; return { sampleBars:a.sample.bars, loaded:s.candles.length, to:a.sample.to, lastIso:last?new Date(last.time*1000).toISOString():null };})()');
  check('分析樣本組成：樣本根數等於目前載入的 K 線數，且區間涵蓋最新一根',
    sampleInfo && sampleInfo.sampleBars === sampleInfo.loaded && sampleInfo.sampleBars >= 700 && sampleInfo.sampleBars <= 800 && sampleInfo.to === sampleInfo.lastIso,
    JSON.stringify(sampleInfo));
  // 快速分析
  await ev('[...document.querySelectorAll("#lab-agent-chips .lab-chip-btn")].find(b=>b.innerText==="快速分析").click()');
  const report = await waitEval('(()=>{const rows=[...document.querySelectorAll("#lab-agent-messages .lab-bubble")]; const last=rows[rows.length-1]; return {rows:rows.length, hasReport:!!last.querySelector(".lab-report-title"), title:last.querySelector(".lab-report-title")?.innerText||"", bias:last.querySelector(".lab-report-bias")?.innerText||"", secs:[...last.querySelectorAll(".lab-report-sec-title")].map(x=>x.innerText), liCount:last.querySelectorAll(".lab-report-list li").length, summary:last.querySelector(".lab-report-summary")?.innerText||"", note:last.querySelector(".lab-report-note")?.innerText||"", userText: rows[rows.length-2]?.innerText||""};})()', v => v && v.hasReport === true, 20, 300);
  console.log('REPORT', JSON.stringify({title: report?.title, bias: report?.bias, secs: report?.secs, li: report?.liCount}).slice(0, 500));
  check('快速分析 renders structured report with 7 sections, signal mix, summary and disclaimer', report && report.hasReport && report.title === '快速分析報告' && report.bias.includes('訊號分布') && report.secs.join(',') === '趨勢與均線,動能指標,量能,波動與區間,近期高低點區,結構化分析,風險提醒' && report.liCount >= 12 && /分析樣本 \d+ 根 K 線/.test(report.summary) && report.summary.includes('收盤') && report.summary.includes('近期低點區') && report.note.includes('不構成投資建議') && !/偏多|偏空|強多|強空|信心|綜合評分|一致度|停損/.test(report.bias + report.summary + report.note) && report.userText === '快速分析', JSON.stringify({secs: report?.secs, li: report?.liCount, bias: report?.bias}).slice(0, 320));
  // 問答：支撐壓力
  const ask = async (q) => { await ev('(()=>{ const i=document.getElementById("lab-agent-input"); i.value=' + JSON.stringify(q) + '; document.getElementById("lab-agent-form").dispatchEvent(new Event("submit",{bubbles:true,cancelable:true})); })()'); await delay(450); return ev('(()=>{const rows=[...document.querySelectorAll("#lab-agent-messages .lab-bubble")]; return {n:rows.length, last:rows[rows.length-1].innerText, prev:rows[rows.length-2].innerText};})()'); };
  const a1 = await ask('近期低點區與高點區在哪裡？');
  check('question 高低點區 answered with price zones and touch counts', a1 && a1.prev === '近期低點區與高點區在哪裡？' && a1.last.includes('近期低點區') && a1.last.includes('近期高點區') && a1.last.includes('觸及') && /[0-9]/.test(a1.last), a1 ? a1.last.slice(0, 90) : '');
  const a2 = await ask('目前的波動與風險因子有哪些？');
  check('question 波動與風險 answered with ATR facts and disclaimer (no stop price)', a2 && a2.last.includes('波動與風險因子') && a2.last.includes('ATR') && a2.last.includes('不構成投資建議') && !a2.last.includes('停損') && !a2.last.includes('目標價'), a2 ? a2.last.slice(0, 90) : '');
  const a3 = await ask('目前的技術指標數值如何？');
  check('question 指標數值 answered with momentum + trend details', a3 && a3.last.includes('RSI') && a3.last.includes('MACD') && a3.last.includes('趨勢與均線') && a3.last.includes('EMA20'), a3 ? a3.last.slice(0, 80) : '');
  const a4 = await ask('這檔會漲嗎？');
  check('up/down question is refused with facts-only guidance', a4 && a4.last.includes('只呈現技術指標') && a4.last.includes('不提供買賣建議') && !/建議買進|可以買|值得買/.test(a4.last), a4 ? a4.last.slice(0, 90) : '');
  const a5 = await ask('該不該買這檔？');
  check('buy advice question is refused (no verdict, no stop or target price)', a5 && a5.last.includes('只呈現技術指標') && a5.last.includes('不提供買賣建議') && !/偏多|偏空|強多|強空|建議買進|值得買/.test(a5.last), a5 ? a5.last.slice(0, 90) : '');
  const a6 = await ask('停損價應該設多少？');
  check('stop price question is refused (no stop price given)', a6 && a6.last.includes('不提供買賣建議') && !/停損價為|設定為/.test(a6.last), a6 ? a6.last.slice(0, 90) : '');
  // 新對話
  await ev('document.getElementById("lab-agent-new").click()');
  await delay(300);
  const newChat = await ev('({bubbles:[...document.querySelectorAll("#lab-agent-messages .lab-bubble")].map(b=>b.innerText), chips:[...document.querySelectorAll("#lab-agent-chips .lab-chip-btn")].length})');
  check('新對話 resets to welcome message', newChat && newChat.bubbles.length === 1 && newChat.bubbles[0].includes('圖表智能體') && newChat.chips === 7);
  // AI 設定：儲存假金鑰、遮罩、使用失敗端點回退本機
  await ev('document.getElementById("lab-agent-settings-btn").click()');
  await delay(400);
  const view0 = await ev('(()=>{const view=document.getElementById("lab-agent-settings-view"); const chat=document.getElementById("lab-agent-chat"); const back=document.getElementById("lab-agent-settings-back"); const back2=document.getElementById("lab-agent-settings-back2"); const banner=document.getElementById("lab-agent-banner"); return {viewHidden:view.hidden, chatHidden:chat.hidden, bannerHidden:banner.hidden, backText:back?.innerText||"", back2Text:back2?.innerText||"", title:document.querySelector(".lab-agent-settings-title")?.innerText||"", pressed:document.getElementById("lab-agent-settings-btn").getAttribute("aria-pressed"), backHeight: back ? Math.round(back.getBoundingClientRect().height) : 0};})()');
  console.log('VIEW0', JSON.stringify(view0));
  check('AI 設定 opens dedicated settings view with visible back buttons', view0 && view0.viewHidden === false && view0.chatHidden === true && view0.bannerHidden === true && view0.title === 'AI 模型設定' && view0.backText.includes('返回智能體') && view0.back2Text.includes('返回智能體') && view0.backHeight >= 28 && view0.pressed === 'true', JSON.stringify(view0));
  const providerOpts = await waitEval('(()=>{const s=document.getElementById("lab-agent-provider"); return {opts:[...s.options].map(o=>o.value), val:s.value, base:document.getElementById("lab-agent-base").value, model:document.getElementById("lab-agent-model").value, ph:document.getElementById("lab-agent-key").placeholder, hint:document.getElementById("lab-agent-provider-hint").innerText, guideHref:document.getElementById("lab-agent-guide-link")?.getAttribute("href"), guideTarget:document.getElementById("lab-agent-guide-link")?.target, guideRel:document.getElementById("lab-agent-guide-link")?.rel, guideText:document.getElementById("lab-agent-guide-link")?.innerText||""};})()', v => v && v.opts.length === 7 && v.hint.length > 0, 20, 300);
  console.log('PROVIDER', JSON.stringify(providerOpts).slice(0, 500));
  check('AI settings shows 7 providers (incl. free sites) loaded from /api/agent/config', providerOpts && providerOpts.opts.join(',') === 'openai,gemini,groq,openrouter,ollama,anthropic,custom' && providerOpts.val === 'openai' && providerOpts.model.length > 0 && providerOpts.ph === '尚未設定' && providerOpts.hint.includes('OpenAI'), JSON.stringify({opts: providerOpts?.opts, hint: providerOpts?.hint}));
  check('AI settings links to guide page (new tab) for setup and free API sites', providerOpts && providerOpts.guideHref === '/lw-lab-agent-guide.html' && providerOpts.guideTarget === '_blank' && providerOpts.guideRel.includes('noopener') && providerOpts.guideText.includes('設定引導教學') && providerOpts.guideText.includes('免費 API 站點'), JSON.stringify({href:providerOpts?.guideHref, text:providerOpts?.guideText}));
  const groqHint = await ev('(()=>{const sel=document.getElementById("lab-agent-provider"); sel.value="groq"; sel.dispatchEvent(new Event("change",{bubbles:true})); return {base:document.getElementById("lab-agent-base").value, model:document.getElementById("lab-agent-model").value, hint:document.getElementById("lab-agent-provider-hint").innerText};})()');
  console.log('GROQ', JSON.stringify(groqHint));
  check('choosing free-site provider (Groq) auto-fills endpoint/model and shows hint', groqHint && groqHint.base === 'https://api.groq.com/openai/v1' && groqHint.model === 'llama-3.3-70b-versatile' && groqHint.hint.includes('Groq'), JSON.stringify(groqHint));
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  await delay(300);
  const escBack = await ev('({panelHidden:document.getElementById("lab-agent-panel").hidden, viewHidden:document.getElementById("lab-agent-settings-view").hidden, chatHidden:document.getElementById("lab-agent-chat").hidden, bannerHidden:document.getElementById("lab-agent-banner").hidden})');
  check('Esc in settings view returns to chat (does not close agent)', escBack && escBack.panelHidden === false && escBack.viewHidden === true && escBack.chatHidden === false && escBack.bannerHidden === false, JSON.stringify(escBack));
  await ev('document.getElementById("lab-agent-settings-btn").click()');
  await delay(300);
  const backClick = await ev('(()=>{document.getElementById("lab-agent-settings-back").click(); return {viewHidden:document.getElementById("lab-agent-settings-view").hidden, chatHidden:document.getElementById("lab-agent-chat").hidden, bannerHidden:document.getElementById("lab-agent-banner").hidden, pressed:document.getElementById("lab-agent-settings-btn").getAttribute("aria-pressed")};})()');
  check('back button returns to chat from settings view', backClick && backClick.viewHidden === true && backClick.chatHidden === false && backClick.bannerHidden === false && backClick.pressed === 'false', JSON.stringify(backClick));
  await ev('document.getElementById("lab-agent-settings-btn").click()');
  await delay(300);
  await ev('(()=>{ const sel=document.getElementById("lab-agent-provider"); sel.value="custom"; sel.dispatchEvent(new Event("change",{bubbles:true})); const base=document.getElementById("lab-agent-base"); base.value="http://127.0.0.1:1/v1"; const model=document.getElementById("lab-agent-model"); model.value="local-test-model"; const key=document.getElementById("lab-agent-key"); key.value="sk-test-browser-1234567890"; document.getElementById("lab-agent-save").click(); })()');
  const savedCfg = await waitEval('(()=>({msg:document.getElementById("lab-agent-config-msg").innerText, foot:document.getElementById("lab-agent-foot").innerText, ph:document.getElementById("lab-agent-key").placeholder, keyVal:document.getElementById("lab-agent-key").value, hasKey:window.__lwLab.state.agent.config && window.__lwLab.state.agent.config.hasKey, banner:document.getElementById("lab-agent-banner").innerText, bannerCls:document.getElementById("lab-agent-banner").className, bannerBtn:document.getElementById("lab-agent-banner-btn")?.innerText||"", bannerH:Math.round(document.getElementById("lab-agent-banner").getBoundingClientRect().height), bannerW:Math.round(document.getElementById("lab-agent-banner").getBoundingClientRect().width), drawerW:Math.round(document.getElementById("lab-agent-panel").getBoundingClientRect().width), toggleTitle:document.getElementById("lab-agent-banner-toggle")?.title||"", toggleExpanded:document.getElementById("lab-agent-banner-toggle")?.getAttribute("aria-expanded")||"", viewHidden:document.getElementById("lab-agent-settings-view").hidden, chatHidden:document.getElementById("lab-agent-chat").hidden, bannerHidden:document.getElementById("lab-agent-banner").hidden, pressed:document.getElementById("lab-agent-settings-btn").getAttribute("aria-pressed")}))()', v => v && v.msg.includes('已儲存設定'), 20, 400);
  console.log('SAVEDCFG', JSON.stringify(savedCfg));
  check('saving AI settings masks key and switches footer + compact chip to AI mode', savedCfg && savedCfg.msg.includes('已儲存設定') && savedCfg.msg.includes('sk-t…7890') && savedCfg.foot.includes('AI 模型') && savedCfg.foot.includes('local-test-model') && savedCfg.ph.includes('已儲存 sk-t…7890') && savedCfg.keyVal === '' && savedCfg.hasKey === true && savedCfg.banner.includes('AI 已啟用') && savedCfg.banner.includes('local-test-model') && savedCfg.bannerCls.includes(' ai') && savedCfg.bannerCls.includes('compact') && savedCfg.bannerBtn === '' && savedCfg.toggleTitle.includes('sk-t…7890') && savedCfg.toggleExpanded === 'false', JSON.stringify({msg: savedCfg?.msg, banner: savedCfg?.banner, cls: savedCfg?.bannerCls, btn: savedCfg?.bannerBtn}));
  check('enabled hint collapses into a small pill that does not take layout space', savedCfg && savedCfg.bannerHidden === false && savedCfg.bannerH <= 30 && savedCfg.bannerW < savedCfg.drawerW - 80, JSON.stringify({h: savedCfg?.bannerH, w: savedCfg?.bannerW, drawerW: savedCfg?.drawerW}));
  check('saving auto-closes settings, returns to chat and keeps the compact enabled chip', savedCfg && savedCfg.viewHidden === true && savedCfg.chatHidden === false && savedCfg.bannerHidden === false && savedCfg.pressed === 'false', JSON.stringify({viewHidden: savedCfg?.viewHidden, chatHidden: savedCfg?.chatHidden, bannerHidden: savedCfg?.bannerHidden, pressed: savedCfg?.pressed}));
  const expandedChip = await ev('(()=>{ document.getElementById("lab-agent-banner-toggle").click(); const b=document.getElementById("lab-agent-banner"); return {text:b.innerText, cls:b.className, h:Math.round(b.getBoundingClientRect().height), btn:document.getElementById("lab-agent-banner-btn")?.innerText||"", guide:!!document.getElementById("lab-agent-banner-guide"), collapse:document.getElementById("lab-agent-banner-collapse")?.innerText||""}; })()');
  console.log('EXPANDED', JSON.stringify(expandedChip));
  check('clicking the chip expands full enabled details (key mask, 變更設定, guide, 收合)', expandedChip && expandedChip.cls.includes(' ai') && !expandedChip.cls.includes('compact') && expandedChip.text.includes('AI 模型已啟用') && expandedChip.text.includes('sk-t…7890') && expandedChip.text.includes('local-test-model') && expandedChip.btn === '變更設定' && expandedChip.guide && expandedChip.collapse.includes('收合') && expandedChip.h > savedCfg.bannerH, JSON.stringify({cls: expandedChip?.cls, btn: expandedChip?.btn, h: expandedChip?.h}));
  const collapsedAgain = await ev('(()=>{ document.getElementById("lab-agent-banner-collapse").click(); const b=document.getElementById("lab-agent-banner"); return {cls:b.className, h:Math.round(b.getBoundingClientRect().height), toggle:!!document.getElementById("lab-agent-banner-toggle"), hasBtn:!!document.getElementById("lab-agent-banner-btn")}; })()');
  check('收合 button collapses back to the compact chip', collapsedAgain && collapsedAgain.cls.includes(' ai') && collapsedAgain.cls.includes('compact') && collapsedAgain.toggle === true && collapsedAgain.hasBtn === false && collapsedAgain.h <= 30, JSON.stringify(collapsedAgain));
  await ev('document.getElementById("lab-agent-banner-toggle").click()');
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  await delay(250);
  const escCollapse = await ev('(()=>{ const b=document.getElementById("lab-agent-banner"); return {panelHidden:document.getElementById("lab-agent-panel").hidden, cls:b.className, toggle:!!document.getElementById("lab-agent-banner-toggle")}; })()');
  check('Esc collapses expanded banner first (does not close agent)', escCollapse && escCollapse.panelHidden === false && escCollapse.cls.includes('compact') && escCollapse.toggle === true, JSON.stringify(escCollapse));
  // 送問題 → 端點連不上 → 錯誤氣泡 + 本機回退
  const failAsk = await waitEval('(async()=>{ const i=document.getElementById("lab-agent-input"); i.value="目前趨勢？"; document.getElementById("lab-agent-form").dispatchEvent(new Event("submit",{bubbles:true,cancelable:true})); for(let k=0;k<30;k++){ await new Promise(r=>setTimeout(r,300)); const rows=[...document.querySelectorAll("#lab-agent-messages .lab-bubble")]; const err=rows.find(b=>b.classList.contains("error")); const last=rows[rows.length-1]; if(err && last && last.innerText.includes("改以本機分析回覆")) return {err:err.innerText, last:last.innerText, count:rows.length}; } return null; })()', v => !!v, 25, 400);
  console.log('FAILASK', JSON.stringify(failAsk).slice(0, 400));
  check('AI chat failure shows error bubble and falls back to local answer', failAsk && failAsk.err.includes('AI 模型回覆失敗') && failAsk.last.includes('改以本機分析回覆') && failAsk.last.includes('均線與近期結構'), failAsk ? failAsk.err.slice(0, 60) : '');
  // ---- 審查修正回歸：歡迎詞排除、競態作廢、本機錯誤訊息、設定讀取失敗橫幅 ----
  const capture = await ev(`(async()=>{ const out={}; window.__origFetch = window.__origFetch || window.fetch; window.fetch = function(u, o){ if (String(u).indexOf("/api/agent/chat") >= 0) { try { out.body = JSON.parse(o.body); } catch(e) {} return Promise.resolve(new Response(JSON.stringify({ ok:true, reply:"樁回覆", provider:"custom", model:"m" }), { status:200, headers:{ "Content-Type":"application/json" } })); } return window.__origFetch.apply(this, arguments); }; document.getElementById("lab-agent-new").click(); const inp=document.getElementById("lab-agent-input"); inp.value="測試歷史"; document.getElementById("lab-agent-form").dispatchEvent(new Event("submit",{bubbles:true,cancelable:true})); for(let k=0;k<30;k++){ await new Promise(r=>setTimeout(r,100)); if([...document.querySelectorAll("#lab-agent-messages .lab-bubble")].some(b=>b.innerText.includes("樁回覆"))) break; } return { firstRole: out.body && out.body.messages[0] && out.body.messages[0].role, firstText: out.body && out.body.messages[0] && out.body.messages[0].content, count: out.body ? out.body.messages.length : -1 }; })()`);
  console.log('CAPTURE', JSON.stringify(capture));
  check('welcome message excluded from upstream history (first sent role is user)', capture && capture.firstRole === 'user' && capture.firstText === '測試歷史' && capture.count === 1, JSON.stringify(capture));

  const race = await ev(`(async()=>{ let release=null; window.fetch = function(u, o){ if (String(u).indexOf("/api/agent/chat") >= 0) { return new Promise(function(res){ release=function(){ res(new Response(JSON.stringify({ ok:true, reply:"舊請求回覆", provider:"custom", model:"m" }), { status:200, headers:{"Content-Type":"application/json"} })); }; }); } return window.__origFetch.apply(this, arguments); }; document.getElementById("lab-agent-new").click(); const inp=document.getElementById("lab-agent-input"); inp.value="第一題"; document.getElementById("lab-agent-form").dispatchEvent(new Event("submit",{bubbles:true,cancelable:true})); await new Promise(r=>setTimeout(r,150)); document.getElementById("lab-agent-new").click(); if (release) release(); await new Promise(r=>setTimeout(r,300)); return { bubbles:[...document.querySelectorAll("#lab-agent-messages .lab-bubble")].map(b=>b.innerText.slice(0,30)), busy: window.__lwLab.state.agent.busy, len: window.__lwLab.state.agent.messages.length, inputDisabled: document.getElementById("lab-agent-input").disabled }; })()`);
  console.log('RACE', JSON.stringify(race));
  check('new chat during in-flight request discards stale reply (no cross-talk, lock released)', race && race.len === 1 && race.busy === false && race.inputDisabled === false && race.bubbles.length === 1 && !race.bubbles.some(t => t.indexOf("舊請求回覆") >= 0), JSON.stringify(race));

  const localErr = await ev(`(async()=>{ window.fetch = window.__origFetch; const orig = window.LWLabAgent.buildSnapshot; window.LWLabAgent.buildSnapshot = function(){ throw new Error("測試例外"); }; const inp=document.getElementById("lab-agent-input"); inp.value="觸發本機錯誤"; document.getElementById("lab-agent-form").dispatchEvent(new Event("submit",{bubbles:true,cancelable:true})); await new Promise(r=>setTimeout(r,100)); const rows=[...document.querySelectorAll("#lab-agent-messages .lab-bubble")]; const txt=rows.length ? rows[rows.length-1].innerText : ""; window.LWLabAgent.buildSnapshot = orig; return { txt }; })()`);
  console.log('LOCALERR', JSON.stringify(localErr));
  check('local analysis exception surfaced as 本機分析失敗 (not 尚未載入 K 線資料)', localErr && localErr.txt.indexOf('本機分析失敗') >= 0 && localErr.txt.indexOf('測試例外') >= 0 && localErr.txt.indexOf('尚未載入 K 線資料') < 0, JSON.stringify(localErr).slice(0, 200));

  const cfgErr = await ev(`(async()=>{ window.fetch = function(u, o){ if (String(u).indexOf("/api/agent/config") >= 0) return Promise.reject(new Error("服務暫時失效")); return window.__origFetch.apply(this, arguments); }; window.__lwLab.state.agent.config = null; window.__lwLab.state.agent.configLoaded = false; document.getElementById("lab-agent-settings-btn").click(); await new Promise(r=>setTimeout(r,300)); const settingsVisible = !document.getElementById("lab-agent-settings-view").hidden; document.getElementById("lab-agent-save").click(); await new Promise(r=>setTimeout(r,80)); const saveMsg = document.getElementById("lab-agent-config-msg").innerText; document.getElementById("lab-agent-settings-btn").click(); await new Promise(r=>setTimeout(r,100)); const b=document.getElementById("lab-agent-banner"); return { settingsVisible, saveMsg, cls:b.className, text:b.innerText, btn:document.getElementById("lab-agent-banner-btn")?.innerText||"", foot:document.getElementById("lab-agent-foot").innerText, hidden:b.hidden }; })()`);
  console.log('CFGERR', JSON.stringify(cfgErr));
  check('config load failure shows error banner with retry (not local-mode default)', cfgErr && cfgErr.cls.indexOf('err') >= 0 && cfgErr.text.indexOf('無法讀取 AI 設定') >= 0 && cfgErr.btn === '重試讀取' && cfgErr.foot.indexOf('無法讀取 AI 設定') >= 0 && cfgErr.hidden === false, JSON.stringify(cfgErr).slice(0, 260));
  check('save without loaded config explains why and does not silently reload', cfgErr && cfgErr.saveMsg.indexOf('尚未成功讀取 AI 設定') >= 0, cfgErr && cfgErr.saveMsg);

  const cfgRetry = await ev(`(async()=>{ window.fetch = window.__origFetch; document.getElementById("lab-agent-banner-btn").click(); await new Promise(r=>setTimeout(r,600)); const b=document.getElementById("lab-agent-banner"); return { cls:b.className, text:b.innerText, err: window.__lwLab.state.agent.configError, hasKey: !!(window.__lwLab.state.agent.config && window.__lwLab.state.agent.config.hasKey) }; })()`);
  console.log('CFGRETRY', JSON.stringify(cfgRetry));
  check('retry reloads config and restores compact enabled chip', cfgRetry && cfgRetry.hasKey === true && cfgRetry.cls.indexOf(' ai') >= 0 && cfgRetry.cls.indexOf('compact') >= 0 && cfgRetry.err === '', JSON.stringify(cfgRetry).slice(0, 200));
  // 清除金鑰（兩段確認）
  await ev('document.getElementById("lab-agent-clear-key").click()');
  const armed = await ev('document.getElementById("lab-agent-clear-key").innerText');
  await ev('document.getElementById("lab-agent-clear-key").click()');
  const cleared = await waitEval('(()=>({foot:document.getElementById("lab-agent-foot").innerText, msg:document.getElementById("lab-agent-config-msg").innerText, ph:document.getElementById("lab-agent-key").placeholder, hasKey:window.__lwLab.state.agent.config && window.__lwLab.state.agent.config.hasKey, banner:document.getElementById("lab-agent-banner").innerText, bannerCls:document.getElementById("lab-agent-banner").className, bannerBtn:document.getElementById("lab-agent-banner-btn")?.innerText||""}))()', v => v && v.msg.includes('已清除金鑰'), 20, 400);
  check('clearing key requires confirm then returns to local mode + banner', armed === '確認清除' && cleared && cleared.msg.includes('已清除金鑰') && cleared.foot.includes('本機技術分析模式') && cleared.ph === '尚未設定' && cleared.hasKey === false && cleared.banner.includes('本機技術分析模式') && !cleared.bannerCls.includes(' ai') && !cleared.bannerCls.includes('compact') && cleared.bannerBtn === '立即設定 AI 模型', JSON.stringify({armed, banner: cleared?.banner, btn: cleared?.bannerBtn}));
  await ev('document.getElementById("lab-agent-settings-back2").click()');
  await delay(300);
  const backTail = await ev('({viewHidden:document.getElementById("lab-agent-settings-view").hidden, chatHidden:document.getElementById("lab-agent-chat").hidden})');
  check('bottom back button returns to chat', backTail && backTail.viewHidden === true && backTail.chatHidden === false, JSON.stringify(backTail));
  // 本地問答在清除後仍可用
  const localAgain = await ask('目前趨勢？');
  check('after clearing key local Q&A still answers', localAgain && localAgain.last.includes('均線與近期結構'), localAgain ? localAgain.last.slice(0, 60) : '');
  // 關閉：Esc / 按鈕
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  await delay(300);
  check('Esc closes agent drawer', await ev('document.getElementById("lab-agent-panel").hidden === true && document.getElementById("lab-agent-toggle").getAttribute("aria-expanded")==="false"'));
  // ---- 智能體視窗：橫向拉伸與一鍵放大 ----
  const panelUi0 = await ev(`(()=>{ const exp=document.getElementById("lab-agent-expand"); const rs=document.getElementById("lab-agent-resize"); const panel=document.getElementById("lab-agent-panel"); return { hasExpand:!!exp, expText:exp?exp.innerText.trim():"", expPressed:exp?.getAttribute("aria-pressed")||"", hasResize:!!rs, cursor: rs?getComputedStyle(rs).cursor:"", minW:getComputedStyle(panel).minWidth }; })()`);
  check('agent panel exposes resize handle (ew-resize) and 一鍵放大 button', panelUi0 && panelUi0.hasExpand && panelUi0.expText === '放大' && panelUi0.expPressed === 'false' && panelUi0.hasResize && panelUi0.cursor === 'ew-resize' && panelUi0.minW === '320px', JSON.stringify(panelUi0));
  await ev('document.getElementById("lab-agent-toggle").click()');
  await delay(300);
  const width0 = await ev(`(()=>{ const panel=document.getElementById("lab-agent-panel"); const r=panel.getBoundingClientRect(); return { hidden:panel.hidden, w:Math.round(r.width), st:window.__lwLab.agentPanel }; })()`);
  await ev('document.getElementById("lab-agent-expand").click()');
  await delay(200);
  const max1 = await ev(`(()=>{ const panel=document.getElementById("lab-agent-panel"); const r=panel.getBoundingClientRect(); const exp=document.getElementById("lab-agent-expand"); const hr=document.getElementById("lab-agent-resize"); return { w:Math.round(r.width), left:Math.round(r.left), rightGap:Math.round(window.innerWidth - r.right), vw:window.innerWidth, cls:panel.className, text:exp.innerText.trim(), pressed:exp.getAttribute("aria-pressed"), handleDisplay:getComputedStyle(hr).display, stMax:window.__lwLab.agentPanel.maximized }; })()`);
  check('一鍵放大 expands agent panel to full available width with 還原 label', width0 && width0.hidden === false && Math.abs(width0.w - 400) <= 1 && max1 && max1.cls.indexOf('maximized') >= 0 && Math.abs(max1.w - (max1.vw - 28)) <= 1 && Math.abs(max1.rightGap - 14) <= 1 && max1.text === '還原' && max1.pressed === 'true' && max1.handleDisplay === 'none' && max1.stMax === true, JSON.stringify({width0, max1}));
  await ev('document.getElementById("lab-agent-expand").click()');
  await delay(200);
  const restored = await ev(`(()=>{ const panel=document.getElementById("lab-agent-panel"); const r=panel.getBoundingClientRect(); const exp=document.getElementById("lab-agent-expand"); return { w:Math.round(r.width), text:exp.innerText.trim(), cls:panel.className, stMax:window.__lwLab.agentPanel.maximized }; })()`);
  check('clicking 還原 restores the previous width (400px default)', restored && Math.abs(restored.w - 400) <= 1 && restored.text === '放大' && restored.cls.indexOf('maximized') < 0 && restored.stMax === false, JSON.stringify(restored));

  const h0 = await ev(`(()=>{ const h=document.getElementById("lab-agent-resize"); const p=document.getElementById("lab-agent-panel"); const hr=h.getBoundingClientRect(), pr=p.getBoundingClientRect(); return { x:Math.round(hr.left+hr.width/2), y:Math.round(pr.top+120) }; })()`);
  await send('Input.dispatchMouseEvent', { type:'mouseMoved', x:h0.x, y:h0.y, button:'none', buttons:0 });
  await send('Input.dispatchMouseEvent', { type:'mousePressed', x:h0.x, y:h0.y, button:'left', buttons:1, clickCount:1 });
  await delay(60);
  await send('Input.dispatchMouseEvent', { type:'mouseMoved', x:h0.x-90, y:h0.y, button:'left', buttons:1 });
  await delay(90);
  await send('Input.dispatchMouseEvent', { type:'mouseReleased', x:h0.x-90, y:h0.y, button:'left', buttons:0, clickCount:1 });
  await delay(200);
  const resized = await ev(`(()=>{ const panel=document.getElementById("lab-agent-panel"); const r=panel.getBoundingClientRect(); const st=window.__lwLab.agentPanel||{}; let ls=null; try { ls=JSON.parse(localStorage.getItem("lw-lab:agent-panel")||"null"); } catch(e){} return { w:Math.round(r.width), saved:st.width, maximized:!!st.maximized, ls, cls:panel.className, bodyCls:document.body.className }; })()`);
  check('dragging the left-edge handle widens the panel and persists width', resized && resized.w >= 480 && resized.w <= 500 && resized.ls && resized.ls.width === resized.w && resized.ls.maximized === false && resized.cls.indexOf('resizing') < 0 && resized.bodyCls.indexOf('lab-drawer-resizing') < 0, JSON.stringify(resized));

  await send('Page.navigate', { url: base + '/lw-lab.html' });
  await delay(2200);
  await ev('document.getElementById("lab-agent-toggle").click()');
  await delay(350);
  const persistedPanel = await ev(`(()=>{ const panel=document.getElementById("lab-agent-panel"); const r=panel.getBoundingClientRect(); const st=(window.__lwLab && window.__lwLab.agentPanel) || {}; return { w:Math.round(r.width), hidden:panel.hidden, saved:st.width, maximized:!!st.maximized }; })()`);
  check('resized agent panel width survives page reload', persistedPanel && persistedPanel.hidden === false && persistedPanel.w >= 480 && persistedPanel.w <= 500 && persistedPanel.saved === persistedPanel.w && persistedPanel.maximized === false, JSON.stringify(persistedPanel));
  await ev('document.getElementById("lab-agent-close").click()');
  await delay(150);
  await ev('document.getElementById("lab-news-toggle").click()');
  await delay(500);
  await ev('document.getElementById("lab-news-close").click()');
  await delay(200);
  check('news close button closes drawer', await ev('document.getElementById("lab-news-panel").hidden === true && document.getElementById("lab-news-toggle").getAttribute("aria-expanded")==="false"'));
  await send('Page.navigate', { url: base + '/lw-lab-agent-guide.html' });
  await delay(2500);
  const guide = await ev(`(()=>{ const cards=[...document.querySelectorAll(".prov")].map(x=>x.id); const toc=[...document.querySelectorAll(".toc a")].map(a=>a.getAttribute("href")); return { title:document.title, h1:document.querySelector("h1")?.innerText||"", cards:cards, toc:toc, links:{ gemini: !!document.querySelector('a[href="https://aistudio.google.com/apikey"]'), groq: !!document.querySelector('a[href="https://console.groq.com/keys"]'), openrouter: !!document.querySelector('a[href="https://openrouter.ai/keys"]'), ollama: !!document.querySelector('a[href="https://ollama.com/download"]') }, back:document.querySelector(".back")?.getAttribute("href"), text:document.body.innerText, tables:document.querySelectorAll("table").length, extBlank:[...document.querySelectorAll("a[target=_blank]")].length>0 && [...document.querySelectorAll("a[target=_blank]")].every(a=>a.rel.includes("noopener")) }; })()`);
  console.log('GUIDE', JSON.stringify({title: guide?.title, h1: guide?.h1, cards: guide?.cards, tables: guide?.tables, links: guide?.links}).slice(0, 800));
  check('guide page loads with 9 provider cards, sections, anchors and external links', !!guide && guide.title.includes('設定引導教學') && guide.h1.includes('圖表智能體設定引導') && guide.cards.join(',') === 'gemini,groq,openrouter,ollama,cloudflare,pollinations,siliconflow,cerebras,directory' && guide.toc.join(',') === '#quick,#providers,#ollama-local,#fields,#errors,#privacy' && guide.links.gemini && guide.links.groq && guide.links.openrouter && guide.links.ollama && guide.back === '/lw-lab.html' && guide.tables === 2 && guide.extBlank, JSON.stringify({cards: guide?.cards, tables: guide?.tables, toc: guide?.toc}));
  check('guide page explains quick start, free sites, fields, errors and privacy', !!guide && guide.text.includes('快速開始') && guide.text.includes('免費 API 站點') && guide.text.includes('欄位怎麼填') && guide.text.includes('常見錯誤排除') && guide.text.includes('隱私與安全') && guide.text.includes('Ollama') && guide.text.includes('Cerebras') && guide.text.includes('free-llm.com'));
  const gb = await ev('(()=>{const b=document.getElementById("guide-back"); const a=document.querySelector("a.back"); return {exists:!!b, text:b?.innerText||"", href:a?.getAttribute("href")||"", h: b ? Math.round(b.getBoundingClientRect().height) : 0};})()');
  console.log('GUIDE-BACK', JSON.stringify(gb));
  check('guide page has 返回上一頁 button and 返回獨立圖表 link', gb && gb.exists && gb.text.includes('返回上一頁') && gb.href === '/lw-lab.html' && gb.h >= 26, JSON.stringify(gb));
  await ev('document.getElementById("guide-back").click()');
  // 以輪詢等待導覽完成：慢速環境下固定延遲會過早判定
  let backPath = '';
  for (let i=0;i<40;i++) { await delay(500); try { backPath = await ev('location.pathname + " | " + document.title'); } catch {} if (backPath && backPath.indexOf('/lw-lab.html') === 0) break; }
  check('guide 返回上一頁 returns to independent chart', !!backPath && backPath.startsWith('/lw-lab.html') && backPath.includes('獨立圖表'), backPath);
  // 回放工具列顯示時（位於頁首內），抽屜上緣必須在它下方（不蓋住回放控制項），下緣貼近視窗底部
  await ev('document.getElementById("lab-news-toggle").click()');
  await delay(400);
  await ev('__lwLab.replaySetIndex(50)');
  await delay(700);
  const avoid = await ev('(()=>{const p=document.getElementById("lab-news-panel"); const b=document.getElementById("lab-replay-bar").getBoundingClientRect(); const r=p.getBoundingClientRect(); return {panelHidden:p.hidden, barHidden:document.getElementById("lab-replay-bar").hidden, top:Math.round(r.top), bottom:Math.round(r.bottom), barTop:Math.round(b.top), barBottom:Math.round(b.bottom), vh:innerHeight};})()');
  check('回放工具列顯示時新聞抽屜不會蓋住它', !!avoid && avoid.panelHidden === false && avoid.barHidden === false && avoid.top >= avoid.barBottom - 1 && avoid.bottom <= avoid.vh + 1, JSON.stringify(avoid));
  await ev('__lwLab.replayReset()');
  await ev('document.getElementById("lab-news-close").click()');
  await delay(300);
  check('no runtime exceptions on lab page (news/agent/guide)', errs.length === 0, errs.slice(0,3).join(' ;; ').slice(0, 300));
} catch (e) { console.log('TEST ERROR', e && e.stack || e); out.push(['FAIL','exception',String(e)]); }
finally {
  try { ws?.close(); } catch {}
  if (chrome?.pid) try { spawnSync('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio:'ignore' }); } catch {}
  if (server?.pid) try { spawnSync('taskkill', ['/PID', String(server.pid), '/T', '/F'], { stdio:'ignore' }); } catch {}
  try { rmSync(dataDir, { recursive:true, force:true }); } catch {}
  try { rmSync(profile, { recursive:true, force:true }); } catch {}
}
const fails = out.filter(x => x[0] === 'FAIL');
console.log('SUMMARY pass=' + (out.length - fails.length) + ' fail=' + fails.length);
process.exit(fails.length ? 1 : 0);
