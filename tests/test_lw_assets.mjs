import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { containsAdvice } from '../agent.mjs';
const ROOT = process.env.TW_ROOT || process.cwd();
const NODE = process.env.TW_NODE || process.execPath;
const PORT = 43896, base = 'http://127.0.0.1:' + PORT;
const dataDir = mkdtempSync(join(tmpdir(), 'lw-assets-'));
const out=[]; const check=(n,c,i='')=>{out.push([c?'PASS':'FAIL',n,i]);console.log((c?'PASS ':'FAIL ')+n+(i?' | '+i:''));};
let server;
try {
  server = spawn(NODE, ['server.mjs','--port',String(PORT)], { cwd: ROOT, env: { ...process.env, TREND_WORKBENCH_DATA: dataDir }, stdio: ['ignore','pipe','pipe'], windowsHide: true });
  let health; for (let i=0;i<50;i++){ try { const r=await fetch(base+'/health'); if(r.ok){ health=await r.json(); break; } } catch {} await delay(300); }
  check('isolated server up', !!health);
  const txt = async (p) => { const r = await fetch(base + p); const b = Buffer.from(await r.arrayBuffer()); return { status: r.status, type: r.headers.get('content-type') || '', bytes: b.length, head: b.subarray(0, 200).toString('utf8'), buf: b }; };
  const lab = await txt('/lw-lab.html');
  check('GET /lw-lab.html 200 html traditional chinese (獨立圖表)', lab.status === 200 && /text\/html/.test(lab.type) && lab.buf.toString('utf8').includes('獨立圖表') && !lab.buf.toString('utf8').includes('實驗圖表') && lab.buf.toString('utf8').includes('/vendor/lightweight-charts.standalone.production.js') && lab.buf.toString('utf8').includes('/lw-lab.js') && lab.buf.toString('utf8').includes('/lw-lab-ind.js') && lab.buf.toString('utf8').includes('/lw-lab-agent.js') && lab.buf.toString('utf8').includes('lab-news-panel') && lab.buf.toString('utf8').includes('lab-agent-panel') && lab.buf.toString('utf8').includes('/lw-lab-agent-guide.html') && lab.buf.toString('utf8').includes('lab-agent-provider-hint') && lab.buf.toString('utf8').includes('lab-agent-settings-view') && lab.buf.toString('utf8').includes('lab-agent-settings-back') && lab.buf.toString('utf8').includes('lab-agent-banner'));
  const js = await txt('/lw-lab.js');
  check('GET /lw-lab.js 200 with debug hook', js.status === 200 && /text\/javascript/.test(js.type) && js.buf.toString('utf8').includes('__lwLab'));
  const labText = lab.buf.toString('utf8'), jsText = js.buf.toString('utf8');
  check('獨立圖表頁面不再顯示 lightweight-charts 徽章與版本字號', !labText.includes('lab-badge') && !labText.includes('lab-version') && !/lightweight-charts\s*5\.\d/.test(labText) && !jsText.includes('lab-version') && !jsText.includes('LW.version'), 'badge=' + labText.includes('lab-badge') + ' htmlHasVer=' + /lightweight-charts\s*5\.\d/.test(labText) + ' jsHasVer=' + jsText.includes('LW.version'));
  const ind = await txt('/lw-lab-ind.js');
  const indText = ind.buf.toString('utf8');
  check('GET /lw-lab-ind.js 200 with full computeIndicators (50 core + 4 TV templates)', ind.status === 200 && /text\/javascript/.test(ind.type) && indText.includes('computeIndicators') && indText.includes('breakoutChannelCalc') && indText.includes('coilCalc') && indText.includes('zigzagPivots') && indText.includes('twBottomSqueezeCalc') && indText.includes('rsiDivergence') && indText.includes('momentumRangeSeries') && indText.includes('superTrendScript'));
  const lag = await txt('/lw-lab-agent.js');
  const lagText = lag.buf.toString('utf8');
  check('GET /lw-lab-agent.js 200 with local agent engine', lag.status === 200 && /text\/javascript/.test(lag.type) && lagText.includes('buildSnapshot') && lagText.includes('buildReport') && lagText.includes('answerQuestion') && lagText.includes('QUICK_QUESTIONS'));
  // ---- 法遵守門（收費版合規）：軟體不對個別證券提供多空結論、買賣訊號或停損目標價 ----
  check('判讀引擎不再輸出多空結論、總分、信心度與停損價位', !/bias\s*:|score\s*:|agreement\s*:|confidence\s*:|stopLong|stopShort|綜合評分|訊號一致度|多方停損參考|以 1\.5 倍 ATR/.test(lagText));
  check('判讀引擎改以盤面事實輸出（訊號分布、近期高低點區、觸及次數）', /signalMix/.test(lagText) && /近期低點區/.test(lagText) && /近期高點區/.test(lagText) && /觸及/.test(lagText) && /不構成投資建議/.test(lagText));
  check('問到買賣建議時改為拒答並說明可提供的盤面事實', /不提供買賣建議/.test(lagText) && /只呈現技術指標/.test(lagText));
  const ovBlock = (jsText.match(/var OVERLAYS = \[[\s\S]*?\n  \];/) || [''])[0];
  check('內建指標清單不含買賣訊號型指標（艾略特波浪為唯一例外，標示為模擬參考）', !/tv_buy_sell_rev|buy_sell_signal|tv_ma_vegas|trade_plan|supertrend_cost|tv_tw_bottom_squeeze/.test(ovBlock) && /id: 'elliott'/.test(ovBlock) && /模擬參考/.test(ovBlock) && /tradePlanCalc/.test(indText) && /buySellSignalCalc/.test(indText) && /twBottomSqueezeCalc/.test(indText) && /emaScalperCalc/.test(indText), 'overlayBlock=' + ovBlock.length);
  const markersBlock = (jsText.match(/function collectMarkers\(\)[\s\S]*?\n  \}/) || [''])[0].replace(/\/\/[^\n]*/g, '');
  const markerLabels = markersBlock.match(/'[^'\n]*'/g) || [];
  const adviceLabels = markerLabels.filter(s => /買|賣/.test(s));
  check('圖表標記層的買賣訊號標籤一律帶「（模擬參考）」，且不出現停損／目標價', markersBlock.length > 200 && adviceLabels.length > 0 && adviceLabels.every(s => s.includes('（模擬參考）')) && !/停損|目標價|GO/.test(markersBlock), 'advice=' + adviceLabels.join('|'));
  check('艾略特波浪警語存在於指標面板並由狀態切換', labText.includes('僅供學習使用與模擬參考，非投資建議、非建議買賣點。') && /lab-ind-elliott-note/.test(jsText));
  const agentMjsText = readFileSync(join(ROOT, 'agent.mjs'), 'utf8');
  check('雲端 AI 系統提示為事實型且具輸出攔截', /只描述盤面事實/.test(agentMjsText) && /不要判斷多空方向/.test(agentMjsText) && /containsAdvice/.test(agentMjsText) && /ADVICE_PATTERNS/.test(agentMjsText));
  const adviceCases = [['建議買進', true], ['可以考慮賣出', true], ['偏多，信心高', true], ['目前偏多', true], ['收盤在 EMA20 上方，RSI 58', false], ['近期低點區 106.10～106.32，近 60 根 K 線觸及 3 次', false], ['ATR(14) 約 0.33（0.31%）', false]];
  let adviceOk = true; const adviceDetail = [];
  for (const [txt, want] of adviceCases) { const got = containsAdvice(txt); adviceDetail.push(txt + '=' + got); if (got !== want) adviceOk = false; }
  check('買賣建議攔截規則：事實內容不誤判、買賣建議與方向結論必被攔下', adviceOk, adviceDetail.join(' | '));
  const vendor = await txt('/vendor/lightweight-charts.standalone.production.js');
  check('vendored lightweight-charts 5.4.0 served', vendor.status === 200 && vendor.bytes > 190000 && vendor.buf.toString('utf8').includes('v5.4.0'));
  const lic = await txt('/vendor/lightweight-charts.LICENSE.txt');
  const notice = await txt('/vendor/lightweight-charts.NOTICE.txt');
  check('vendor Apache-2.0 LICENSE and NOTICE present', lic.status === 200 && lic.buf.toString('utf8').includes('Apache License') && notice.status === 200 && notice.buf.toString('utf8').includes('Lightweight Charts'));
  const wavGone = await fetch(base + '/battle-audio/impact.wav');
  check('old wav assets removed (404)', wavGone.status === 404, 'status=' + wavGone.status);
  for (const n of ['rifle','cannon','impact']) {
    const r = await fetch(base + '/battle-audio/' + n + '.mp3');
    const b = Buffer.from(await r.arrayBuffer());
    const mpeg = b.length > 3 && (b.subarray(0,3).toString('latin1') === 'ID3' || (b[0] === 0xFF && (b[1] & 0xE0) === 0xE0));
    check('battle audio ' + n + '.mp3 served as audio/mpeg and is valid MP3', r.status === 200 && (r.headers.get('content-type') || '') === 'audio/mpeg' && mpeg && b.length > 5000, 'bytes=' + b.length + ' type=' + r.headers.get('content-type'));
  }
  const enhance = await txt('/tw-enhance.js');
  check('dock link renamed to 獨立圖表 with main palette hook', enhance.status === 200 && enhance.buf.toString('utf8').includes('獨立圖表') && !enhance.buf.toString('utf8').includes('實驗圖表') && enhance.buf.toString('utf8').includes('/lw-lab.html'));
  const guide = await txt('/lw-lab-agent-guide.html');
  const guideText = guide.buf.toString('utf8');
  check('GET /lw-lab-agent-guide.html 200 with guide sections and free API site links', guide.status === 200 && /text\/html/.test(guide.type) && guideText.includes('設定引導教學') && guideText.includes('快速開始') && guideText.includes('免費 API 站點') && guideText.includes('常見錯誤排除') && guideText.includes('隱私與安全') && guideText.includes('https://aistudio.google.com/apikey') && guideText.includes('https://console.groq.com/keys') && guideText.includes('https://openrouter.ai/keys') && guideText.includes('https://ollama.com/download') && guideText.includes('href="/lw-lab.html"') && guideText.includes('id="guide-back"') && guideText.includes('返回上一頁'));
  const app = await txt('/app.js');
  const appText = app.buf.toString('utf8');
  check('app.js fetch path switched to .mp3', appText.includes('"/battle-audio/"+n+".mp3"') && !appText.includes('/battle-audio/"+n+".wav"'));
  const credits = await txt('/battle-audio/credits.txt');
  check('credits.txt updated to mp3 names and re-encode note', credits.head.includes('rifle.mp3') && credits.buf.toString('utf8').includes('160 kbps'));
  const size = (await import('node:fs')).statSync(ROOT + '/public/vendor/lightweight-charts.standalone.production.js').size;
  check('vendor bundle size stable (199,981 bytes)', size === 199981, String(size));
} catch (e) { console.log('TEST ERROR', e && e.stack || e); out.push(['FAIL','exception',String(e)]); }
finally { if (server?.pid) try { spawnSync('taskkill', ['/PID', String(server.pid), '/T', '/F'], { stdio:'ignore' }); } catch {} try { rmSync(dataDir, { recursive:true, force:true }); } catch {} }
const fails = out.filter(x => x[0] === 'FAIL');
console.log('SUMMARY pass=' + (out.length - fails.length) + ' fail=' + fails.length);
process.exit(fails.length ? 1 : 0);
