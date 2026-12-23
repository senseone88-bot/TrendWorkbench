import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const ROOT = process.env.TW_ROOT || process.cwd();
const NODE = process.env.TW_NODE || process.execPath;
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 43895, CDP = 9346, base = 'http://127.0.0.1:' + PORT;
const dataDir = mkdtempSync(join(tmpdir(), 'lw-lab-'));
const profile = mkdtempSync(join(tmpdir(), 'lw-lab-chrome-'));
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
  let snap = null;
  for (let i=0;i<150;i++) { await delay(500); try { snap = await ev('window.__lwLab ? __lwLab.snapshot() : null'); } catch {} if (snap && snap.candles > 0 && !snap.loading) break; }
  if (!snap || snap.candles === 0 || snap.loading) {
    // 上游暫時逾時時按一次重新載入再等，避免單次網路抖動就判定失敗
    await ev('(()=>{ const b=document.getElementById("lab-reload"); if(b) b.click(); })()').catch(()=>{});
    for (let i=0;i<150;i++) { await delay(500); try { snap = await ev('window.__lwLab ? __lwLab.snapshot() : null'); } catch {} if (snap && snap.candles > 0 && !snap.loading) break; }
  }
  console.log('SNAP', JSON.stringify(snap).slice(0, 700));
  check('vendor lightweight-charts 5.4.0 + indicator module loaded', await ev('!!(window.LightweightCharts && LightweightCharts.version && LightweightCharts.version()==="5.4.0" && window.LWLabInd && window.__lwLab)'));
  check('page renamed to 獨立圖表 (title + brand + no 實驗圖表)', await ev('document.title.includes("獨立圖表") && document.querySelector(".lab-brand").innerText.includes("獨立圖表") && !document.body.innerText.includes("實驗圖表")'));
  check('獨立圖表頁不再顯示 lightweight-charts 徽章與版本字號', await ev('(()=>{const b=document.querySelector(".lab-brand"); const t=(b?b.innerText:""); return !document.querySelector(".lab-badge") && !document.getElementById("lab-version") && !/\\d+\\.\\d+(\\.\\d+)?/.test(t) && !t.includes("lightweight-charts") && !document.body.innerText.includes("lightweight-charts 5.");})()'));
  check('back link to workbench', await ev('(()=>{const a=document.querySelector(".lab-back"); return !!a && a.getAttribute("href")==="/";})()'));
  check('main interface palette applied (cyan primary)', await ev('(()=>{const cs=getComputedStyle(document.documentElement); const btn=document.querySelector("#lab-load"); const s=getComputedStyle(btn); return cs.getPropertyValue("--primary").trim().toLowerCase()==="#52e5ff" && s.backgroundColor==="rgb(82, 229, 255)";})()'));
  check('default tw 2330.TW 1d loaded with 800-bar sample', !!snap && snap.market==='tw' && snap.symbol==='2330.TW' && snap.interval==='1d' && (snap.candles === 800 || snap.candles === 801), snap ? ('n='+snap.candles) : 'no snap');
  check('default 4 panes, main pane has 105 series (candle + future-date helper + 103 overlay series)', !!snap && snap.panes.length===4 && snap.subIds.join(',')==='volume,rsi,macd' && snap.panes[0].series===105 && snap.panes.slice(1).map(p=>p.series).join(',')==='1,1,3', snap ? JSON.stringify(snap.panes) : '');
  const heights = snap ? snap.panes.map(p=>p.height) : [];
  check('panes have non-zero heights and main is tallest', heights.length===4 && heights.every(h=>h>0) && heights[0] > heights[1] && heights[0] > heights[2] && heights[0] > heights[3], JSON.stringify(heights));
  const cmp = await ev(`(async () => {
    const lab = window.__lwLab;
    let raw = null;
    for (let i=0;i<4;i++) {
      try {
        const r = await fetch('/api/candles?market=tw&symbol=2330.TW&interval=1d&limit=800');
        const j = await r.json();
        if (j && Array.isArray(j.candles) && j.candles.length) { raw = j; break; }
      } catch {}
      await new Promise(r=>setTimeout(r,3000));
    }
    if (!raw) return { rawN:0, barN:0, wsCount:0, error:'no candles from /api/candles' };
    const norm = lab.normalizeCandles(raw.candles);
    const all = lab.series.main.data();
    const bars = all.filter(b => typeof b.close === 'number');
    const fut = (lab.series.future && lab.series.future.data()) || [];
    const futTimes = lab.state.futureTimes || [];
    const wsCount = fut.length;
    const allAsc = futTimes.length ? (futTimes[0] > bars[bars.length - 1].time && futTimes.every((t, i) => !i || t > futTimes[i - 1])) : false;
    const tscale = lab.chart.timeScale();
    const wpx = tscale.width();
    const lastFutureTime = futTimes.length ? futTimes[futTimes.length - 1] : 0;
    const futureCoord = tscale.timeToCoordinate(lastFutureTime);
    const futureTimeBack = futureCoord != null ? tscale.coordinateToTime(futureCoord) : null;
    const rightLogical = tscale.coordinateToLogical(wpx - 4);
    const futureVisible = futureCoord != null && futureCoord > 0 && futureCoord <= wpx && rightLogical != null && rightLogical >= bars.length - 1 && futureTimeBack === lastFutureTime;
    const subs = lab.subs(), ov = lab.overlays();
    const vol = subs.volume[0].data();
    const rsi = subs.rsi[0].data();
    const ema20 = ov.ema[0].data();
    const dif = subs.macd[1].data();
    const hist = subs.macd[0].data();
    const dea = subs.macd[2].data();
    let asc = true, eq = (bars.length === norm.length || bars.length === norm.length + 1), ohlc = true;
    for (let i = 0; i < bars.length; i++) {
      if (i && !(bars[i].time > bars[i-1].time)) asc = false;
      if (eq && i < norm.length) { const a = bars[i], b = norm[i]; const strict = i < norm.length - 1; if (!(a.time===b.time && (!strict || (a.open===b.open && a.high===b.high && a.low===b.low && a.close===b.close)))) eq = false; }
      if (!(bars[i].high >= Math.max(bars[i].open, bars[i].close) && bars[i].low <= Math.min(bars[i].open, bars[i].close))) ohlc = false;
    }
    let volEq = vol.length === bars.length && vol.every((v,i)=>v.time===bars[i].time);
    let rsiOk = rsi.length > 0 && rsi.every(p=>p.value >= 0 && p.value <= 100);
    let indOk = ema20.length > 0 && dif.length > 0 && dea.length > 0 && hist.length > 0;
    return { rawN: raw.candles.length, barN: bars.length, wsCount, allAsc, lastCandleTime: bars[bars.length - 1] && bars[bars.length - 1].time, lastFutureTime, futureCoord, futureVisible, futureTimeBack, futTimesN: futTimes.length, asc, eq, ohlc, volEq, rsiOk, indOk, emaLast: ema20[ema20.length-1]?.value, rsiLast: rsi[rsi.length-1]?.value, macdLast: hist[hist.length-1]?.value, metaText: document.getElementById('lab-instrument').innerText, countText: document.getElementById('lab-count').innerText, sourceText: document.getElementById('lab-source').innerText };
  })()`);
  console.log('CMP', JSON.stringify(cmp));
  check('candles time(UTC sec) + OHLC map 1:1 to lightweight-charts', cmp && cmp.eq && (cmp.barN === cmp.rawN || cmp.barN === cmp.rawN + 1) && cmp.asc && cmp.ohlc, 'bars=' + cmp?.barN + ' raw=' + cmp?.rawN);
  check('volume histogram times match candle times', cmp && cmp.volEq);
  check('time axis extends to future dates (whitespace bars after last candle, visible by default)', cmp && cmp.wsCount >= 24 && cmp.futTimesN === cmp.wsCount && cmp.allAsc === true && cmp.lastFutureTime > cmp.lastCandleTime && cmp.futureVisible === true, JSON.stringify({futureSeries: cmp?.wsCount, futTimes: cmp?.futTimesN, lastCandle: cmp?.lastCandleTime, lastFuture: cmp?.lastFutureTime, coord: cmp?.futureCoord, timeBack: cmp?.futureTimeBack}));
  check('indicator series populated (EMA20 / RSI bounded / MACD dif,dea,hist)', cmp && cmp.indOk && cmp.rsiOk && cmp.emaLast != null && cmp.rsiLast != null && cmp.macdLast != null);
  check('meta shows instrument/interval/source/count', cmp && cmp.metaText.includes('台積電') && cmp.metaText.includes('2330.TW') && cmp.metaText.includes('日線') && cmp.sourceText.includes('來源：') && cmp.countText.includes('已載入'));
  const panel = await ev(`(()=>{ const btn=document.getElementById('lab-ind-toggle'); btn.click(); const p=document.getElementById('lab-ind-panel'); const boxes=[...document.querySelectorAll('#lab-ind-panel input[data-ind]')]; const r=p.getBoundingClientRect(); return { open: !p.hidden, expanded: btn.getAttribute('aria-expanded'), count: boxes.length, countBadge: document.getElementById('lab-ind-count').innerText, overlays: document.querySelectorAll('#lab-ind-overlays input').length, subs: document.querySelectorAll('#lab-ind-subs input').length, title: p.innerText.includes('主圖疊加（34）') && p.innerText.includes('副圖窗格（22）') && p.innerText.includes('智圖'), rect: { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom), vw: innerWidth, vh: innerHeight } }; })()`);
  console.log('PANEL', JSON.stringify(panel));
  check('indicator panel lists 56 groups: 34 overlay + 22 sub (智圖 50 core + 4 TV templates)', panel && panel.open && panel.expanded==='true' && panel.count===56 && panel.overlays===34 && panel.subs===22 && panel.title && panel.countBadge==='(4)', JSON.stringify({count:panel?.count,ov:panel?.overlays,sub:panel?.subs}));
  check('indicator panel fits in viewport', panel && panel.rect.left >= 0 && panel.rect.right <= panel.rect.vw && panel.rect.top >= 0, JSON.stringify(panel?.rect));
  const toggled = await ev(`(()=>{ const lab=window.__lwLab; const set=(id,on)=>{const cb=document.querySelector('#lab-ind-panel input[data-ind="'+id+'"]'); cb.checked=on; cb.dispatchEvent(new Event('change',{bubbles:true}));}; set('rsi', false); set('volume', false); const snapA = lab.snapshot(); set('ema', false); const emaVisible = lab.overlays().ema[0].options().visible; set('rsi', true); set('volume', true); set('ema', true); const snapB = lab.snapshot(); return { subA: snapA.subIds, panesA: snapA.panes.length, emaVisible, subB: snapB.subIds, panesB: snapB.panes.length, emaBack: lab.overlays().ema[0].options().visible, badge: document.getElementById('lab-ind-count').innerText, errors: snapB.errors }; })()`);
  console.log('TOGGLE', JSON.stringify(toggled));
  check('sub indicator toggles rebuild panes (off -> only macd; on -> all three)', toggled && toggled.subA.join(',')==='macd' && toggled.panesA===2 && toggled.subB.join(',')==='volume,rsi,macd' && toggled.panesB===4 && toggled.errors.length===0);
  check('EMA overlay toggle hides/shows overlay series', toggled && toggled.emaVisible===false && toggled.emaBack===true);
  const allInd = await ev(`(async()=>{
    const lab=window.__lwLab;
    [...document.querySelectorAll('#lab-ind-panel input[data-ind]')].forEach(cb=>{ if(!cb.checked){ cb.checked=true; cb.dispatchEvent(new Event('change',{bubbles:true})); } });
    await new Promise(r=>setTimeout(r,1500));
    const s=lab.snapshot(), subs=lab.subs(), ov=lab.overlays(), ind=lab.state.indicators;
    const valid=a=>a.filter(x=>x!=null&&Number.isFinite(x));
    const inRange=(a,lo,hi)=>{ const v=valid(a); return v.length>0 && v.every(x=>x>=lo-1e-6 && x<=hi+1e-6); };
    const last=a=>{ for(let i=a.length-1;i>=0;i--) if(a[i]!=null&&Number.isFinite(a[i])) return a[i]; return null; };
    const subLens = Object.fromEntries(Object.entries(subs).map(([k,v])=>[k, v.map(x=>x.data().length)]));
    const ovLens = Object.fromEntries(Object.entries(ov).map(([k,v])=>[k, v.map(x=>x.data().length)]));
    const ovVisible = Object.fromEntries(Object.entries(ov).map(([k,v])=>[k, v.every(x=>x.options().visible === true)]));
    let bollOk=true, kcOk=true, dcOk=true, linOk=true, mrOk=true, stOk=true, breach=false;
    for(let i=0;i<ind.closes.length;i++){
      if(ind.boll.upper[i]!=null && !(ind.boll.upper[i]>=ind.boll.mid[i] && ind.boll.mid[i]>=ind.boll.lower[i])) bollOk=false;
      if(ind.kc.upper[i]!=null && !(ind.kc.upper[i]>=ind.kc.mid[i] && ind.kc.mid[i]>=ind.kc.lower[i])) kcOk=false;
      if(ind.donchian.upper[i]!=null && !(ind.donchian.upper[i]>=ind.donchian.lower[i])) dcOk=false;
      if(ind.linreg.upper[i]!=null && !(ind.linreg.upper[i]>=ind.linreg.mid[i] && ind.linreg.mid[i]>=ind.linreg.lower[i])) linOk=false;
      if(ind.momentumRange.upper[i]!=null && !(ind.momentumRange.upper[i]>=ind.momentumRange.mid[i] && ind.momentumRange.mid[i]>=ind.momentumRange.lower[i])) mrOk=false;
      if(ind.supertrend.up[i]!=null && ind.supertrend.down[i]!=null) stOk=false;
      if(ind.st07.up[i]!=null && ind.st07.down[i]!=null) stOk=false;
      if(ind.st1005.up[i]!=null && ind.st1005.down[i]!=null) stOk=false;
    }
    const brkTop = ind.breakout.top.filter(x=>x!=null), brkBot = ind.breakout.bot.filter(x=>x!=null);
    for(let i=0;i<brkTop.length;i++) if (brkTop[i] < brkBot[i]) breach = true;
    const fibOk = (arr) => arr.length===7 && arr.every(x => valid(x.values).length>=2);
    const coilFinite = valid(ind.coil.ceiling).every(x=>x>0) && valid(ind.coil.floor).every(x=>x>0);
    const markers = lab.markers();
    const markerOk = markers.length>0 && markers.every(m => typeof m.time==='number' && typeof m.text==='string' && ['aboveBar','belowBar','inBar'].includes(m.position) && ['circle','square','arrowUp','arrowDown'].includes(m.shape));
    return { panes: s.panes.length, subIds: s.subIds, errors: s.errors, subLens, ovLens, ovVisible, markers: markers.length, markerOk,
      bollOk, kcOk, dcOk, linOk, mrOk, stOk, breach, fibRetOk: fibOk(ind.fibRet), fibExtOk: fibOk(ind.fibExt),
      stHasBoth: ind.supertrend.up.some(x=>x!=null) && ind.supertrend.down.some(x=>x!=null),
      kdjRange: inRange(ind.kdj.K,0,100) && inRange(ind.kdj.D,0,100), tvKdjRange: inRange(ind.tvKdj.K,0,100) && inRange(ind.tvKdj.D,0,100),
      stochRange: inRange(ind.stoch.K,0,100) && inRange(ind.stoch.D,0,100),
      mfiRange: inRange(ind.mfi,0,100), wrRange: inRange(ind.wpr,-100,0), rsiRange: inRange(ind.rsi,0,100),
      dmiOk: ind.dmi.adx.some(x=>x!=null) && valid(ind.dmi.plusDI).every(x=>x>=0) && valid(ind.dmi.adx).every(x=>x>=0),
      atrOk: valid(ind.atr).length>0 && valid(ind.atr).every(x=>x>0),
      finiteLast: ['atr','mfi','cci','wpr','roc','mom','tsi','maDeviation','vol24h','cvd'].every(k=>last(ind[k])!=null) && last(ind.obv)!=null && last(ind.obvEma)!=null && last(ind.sessionVolCum)!=null,
      psarOk: valid(ind.sar).length>300 && valid(ind.sar).every(x=>x>0),
      vwapOk: valid(ind.vwap).length>300 && valid(ind.vwap).every(x=>x>0),
      twSqzOk: (function(){ const t=ind.twSqz; for(let i=0;i<t.initSL.length;i++) if(t.trailSL[i]!=null && t.initSL[i]!=null && t.trailSL[i] < t.initSL[i]-1e-6) return false; return valid(t.ma1).length>300; })(),
      coilFinite,
      tpOk: valid(ind.tradePlan.stop).length>=50 && valid(ind.tradePlan.target2).length>=50
    };
  })()`);
  console.log('ALLIND-SUMMARY', JSON.stringify({ panes: allInd?.panes, subCount: allInd?.subIds?.length, errors: allInd?.errors, markers: allInd?.markers, markerOk: allInd?.markerOk, ovLens: allInd?.ovLens, subLens: allInd?.subLens }).slice(0, 4500));
  check('all 22 sub panes created: main + 22 = 23 panes', allInd && allInd.panes===23 && allInd.subIds.length===22, allInd ? ('panes=' + allInd.panes + ' subs=' + allInd.subIds.length) : '');
  const requireDenseSubs = allInd ? Object.keys(allInd.subLens || {}).filter(k => k !== 'tv_rsi_div') : [];
  const subDenseOk = allInd && allInd.subLens.tv_rsi_div && requireDenseSubs.every(k => (allInd.subLens[k] || []).length > 0 && allInd.subLens[k].every(n => n > 50)) && (allInd.subLens.tv_rsi_div || [])[0] > 50;
  const badSubs = allInd ? requireDenseSubs.filter(k => !(allInd.subLens[k] || []).length || !allInd.subLens[k].every(n => n > 50)) : [];
  check('all 22 sub indicators have finite series data (RSI divergence panel included)', allInd && subDenseOk && allInd.kdjRange && allInd.tvKdjRange && allInd.stochRange && allInd.mfiRange && allInd.wrRange && allInd.rsiRange && allInd.dmiOk && allInd.atrOk && allInd.finiteLast, 'bad=' + badSubs.join(',') + ' ranges:' + JSON.stringify({kdj:allInd?.kdjRange, tvKdj:allInd?.tvKdjRange, stoch:allInd?.stochRange, mfi:allInd?.mfiRange, wr:allInd?.wrRange, rsi:allInd?.rsiRange, dmi:allInd?.dmiOk, atr:allInd?.atrOk, finite:allInd?.finiteLast}));
  const requireAllOver = ['ema','sma','wma','hma','vwma','alma','bb','tv_bb_channel','vwap','ema_scalper','tv_ma_rain','tv_ma_7_21','tv_avg_cost','kc','donchian','sar','linreg_channel','tv_trend_channel','volume_profile','range_extremes','trade_plan','tv_martingale'];
  const ovFail = [];
  if (allInd) {
    for (const id of requireAllOver) { const lens = allInd.ovLens[id] || []; if (!lens.length || !lens.every(n => n > 50)) ovFail.push(id + ':' + lens.join('/')); }
    for (const id of ['supertrend','supertrend_cost','tv_buy_sell_rev']) { const l = allInd.ovLens[id] || []; if (!(l[0] + l[1] > 300)) ovFail.push(id + ':' + l.join('/')); if (id !== 'supertrend' && !(l[2] > 50)) ovFail.push(id + ' avg:' + l.join('/')); }
    const veg = allInd.ovLens.tv_ma_vegas || []; if (!(veg.slice(0,6).every(n => n > 100) && veg[6] + veg[7] > 300 && veg[8] > 50)) ovFail.push('tv_ma_vegas:' + veg.join('/'));
    const mr = allInd.ovLens.tv_momentum_range || []; if (!(mr.length===4 && mr.every(n => n >= 40))) ovFail.push('tv_momentum_range:' + mr.join('/'));
    const bss = allInd.ovLens.buy_sell_signal || []; if (!(bss.length===4 && bss[0] > 50 && bss[1] > 50)) ovFail.push('buy_sell_signal:' + bss.join('/'));
    const tw = allInd.ovLens.tv_tw_bottom_squeeze || []; if (!(tw.length===6 && tw.slice(0,4).every(n => n > 50))) ovFail.push('tv_tw_bottom_squeeze:' + tw.join('/'));
    const fbR = allInd.ovLens.tv_fib_retracement || [], fbE = allInd.ovLens.tv_fib_extension || [];
    if (!(fbR.length===7 && fbR.every(n => n >= 2))) ovFail.push('tv_fib_retracement:' + fbR.join('/'));
    if (!(fbE.length===7 && fbE.every(n => n >= 2))) ovFail.push('tv_fib_extension:' + fbE.join('/'));
    if ((allInd.ovLens.tv_box_pattern || []).length !== 3) ovFail.push('tv_box_pattern');
    if ((allInd.ovLens.tv_breakout_channel || []).length !== 3) ovFail.push('tv_breakout_channel:' + (allInd.ovLens.tv_breakout_channel||[]).join('/'));
    if ((allInd.ovLens.tv_coil || []).length !== 2) ovFail.push('tv_coil:' + (allInd.ovLens.tv_coil||[]).join('/'));
  }
  check('all 34 overlays drawn: dense series populated, split series summed, sparse signal series present', !!allInd && ovFail.length === 0 && Object.values(allInd.ovVisible || {}).every(Boolean), ovFail.join(' ; ').slice(0, 450));
  check('indicator invariants hold (BOLL/KC/Donchian/LinReg/MomentumRange ordering, SuperTrend no overlap, Fib, PSAR/VWAP, TW squeeze SL)', allInd && allInd.bollOk && allInd.kcOk && allInd.dcOk && allInd.linOk && allInd.mrOk && allInd.stOk && allInd.stHasBoth && allInd.fibRetOk && allInd.fibExtOk && allInd.psarOk && allInd.vwapOk && allInd.twSqzOk && !allInd.breach && allInd.coilFinite && allInd.tpOk, allInd ? ('lin=' + allInd.linOk + ' mr=' + allInd.mrOk + ' fib=' + allInd.fibRetOk + '/' + allInd.fibExtOk + ' coil=' + allInd.coilFinite + ' tw=' + allInd.twSqzOk + ' tp=' + allInd.tpOk + ' brk=' + allInd.breach) : '');
  check('signal markers generated (ema_scalper / buy_sell_signal / ma_7_21 / supertrend / squeeze / breakout) with valid shape', allInd && allInd.markerOk && allInd.markers > 0, 'markers=' + allInd?.markers);
  check('no series errors after enabling all 56 indicator groups', allInd && allInd.errors.length===0, (allInd?.errors||[]).join(' ;; ').slice(0, 300));
  const reset = await ev(`(()=>{ document.getElementById('lab-ind-reset').click(); const lab=window.__lwLab; const s=lab.snapshot(); const ov=lab.overlays(); return { subIds: s.subIds, panes: s.panes.length, emaVis: ov.ema[0].options().visible, bbVis: ov.bb[0].options().visible, badge: document.getElementById('lab-ind-count').innerText, checked: [...document.querySelectorAll('#lab-ind-panel input[data-ind]')].filter(c=>c.checked).map(c=>c.getAttribute('data-ind')).join(','), markers: lab.markers().length }; })()`);
  console.log('RESET', JSON.stringify(reset));
  check('reset restores default 4 panes, default checks, and clears markers', reset && reset.subIds.join(',')==='volume,rsi,macd' && reset.panes===4 && reset.emaVis===true && reset.bbVis===false && reset.badge==='(4)' && reset.checked==='ema,volume,rsi,macd' && reset.markers===0, JSON.stringify(reset));
  await ev('document.body.click()');
  check('panel closes on outside click', await ev('document.getElementById("lab-ind-panel").hidden === true && document.getElementById("lab-ind-toggle").getAttribute("aria-expanded")==="false"'));
  const liveInfo = await ev(`(async()=>{ const lab=window.__lwLab; lab.pollLive(); await new Promise(r=>setTimeout(r,2500)); return { info: document.getElementById('lab-live-info').innerText, err: lab.state.liveError, timer: !!lab.state.liveTimer }; })()`);
  check('live poll ran without error and reports status', liveInfo && liveInfo.err == null && typeof liveInfo.info === 'string' && liveInfo.info.length > 0, liveInfo ? liveInfo.info : '');
  const ivRes = await ev(`(async()=>{ const lab=window.__lwLab; const sel=document.getElementById('lab-interval'); const opts=[...sel.options].map(o=>o.value); if(!opts.includes('5m')) return {ok:false, opts}; sel.value='5m'; sel.dispatchEvent(new Event('change',{bubbles:true})); for(let i=0;i<40;i++){ await new Promise(r=>setTimeout(r,500)); const s=lab.snapshot(); if(!s.loading && s.interval==='5m' && s.candles>0) return {ok:true, opts, snap:s, url:location.search}; } return {ok:false, opts, snap:lab.snapshot()}; })()`);
  check('interval switch to 5m reloads and keeps panes', ivRes && ivRes.ok && ivRes.snap.panes.length===4 && ivRes.snap.errors.length===0, ivRes && ivRes.snap ? ('n='+ivRes.snap.candles+' url='+ivRes.url) : '');
  const liveApply = await ev(`(()=>{ const lab=window.__lwLab; lab.setIndicator('ema_scalper', true); const last=lab.state.candles[lab.state.candles.length-1]; const orig={t:last.time, h:last.high, c:last.close, o:last.open, l:last.low}; const before=lab.series.main.data(); const t=last.time; const r1=lab.applyLiveBar({start:t, open:last.open, high:Math.max(last.high,last.close+1), low:last.low, close:last.close+1, volume:(last.volume||0)+100}); const mid=lab.series.main.data(); const lastBar=[...mid].reverse().find(b=>typeof b.close==='number'); const r2=lab.applyLiveBar({start:t+300, open:lastBar.close, high:lastBar.close+2, low:lastBar.close-1, close:lastBar.close+1.5, volume:500}); const after=lab.series.main.data(); return { r1, r2, orig, beforeN: before.length, midN: mid.length, afterN: after.length, afterCandles: after.filter(b=>typeof b.close==='number').length, midLast: {t:lastBar.time, h:lastBar.high, c:lastBar.close}, afterLast: after[after.length-1], afterTimesAsc: after.every((b,i)=>!i||b.time>after[i-1].time), errors: lab.state.errors.slice(), supertrendLen: lab.overlays().supertrend[0].data().length + lab.overlays().supertrend[1].data().length, psarLen: lab.overlays().sar[0].data().length, emaScalperLen: lab.overlays().ema_scalper[0].data().length, markers: lab.markers().length }; })()`);
  console.log('APPLY', JSON.stringify(liveApply).slice(0, 800));
  check('live bar updates last candle in place', liveApply && liveApply.r1===true && liveApply.midN===liveApply.beforeN && liveApply.midLast.t===liveApply.orig.t && liveApply.midLast.c===liveApply.orig.c+1 && liveApply.midLast.h>=liveApply.orig.h);
  check('live bar with newer start appends new candle and keeps time ascending', liveApply && liveApply.r2===true && liveApply.afterN===liveApply.beforeN+1 && liveApply.afterTimesAsc);
  check('live bar updates overlay series (Supertrend gaps / PSAR / EMA Scalper) without errors', liveApply && liveApply.errors.length===0 && liveApply.supertrendLen>0 && liveApply.psarLen===liveApply.afterCandles && liveApply.emaScalperLen>0, 'errors=' + (liveApply?.errors||[]).join(' ;; ').slice(0, 200));
  await send('Page.navigate', { url: base + '/lw-lab.html?market=fx&symbol=DX-Y.NYB&interval=1d' });
  await delay(1500);
  let fxSnap = null;
  for (let i=0;i<60;i++) { await delay(500); try { fxSnap = await ev('window.__lwLab ? __lwLab.snapshot() : null'); } catch {} if (fxSnap && fxSnap.candles > 0 && !fxSnap.loading) break; }
  check('fx market (USD index) loads via same format mapping', !!fxSnap && fxSnap.market==='fx' && fxSnap.symbol==='DX-Y.NYB' && fxSnap.candles > 100 && fxSnap.mainBars === fxSnap.candles && fxSnap.errors.length===0, fxSnap ? ('n='+fxSnap.candles) : 'no snap');
  check('no runtime exceptions on lab page', errs.length === 0, errs.slice(0,3).join(' ;; ').slice(0,300));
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
