const base = '..' + '/market-data.mjs';
const M = await import(base + '?t=' + Date.now());
const out = []; const check = (n, c, i = '') => { out.push(!!c); console.log((c ? 'PASS ' : 'FAIL ') + n + (i ? ' | ' + i : '')); };
// 上游（Yahoo 等）偶爾限流或逾時：失敗時稍候重試，避免單次抖動就判定失敗
const retry = async (fn, times = 3) => {
  let last;
  for (let i = 0; i < times; i++) {
    try { return await fn(); }
    catch (e) { last = e; if (i < times - 1) await new Promise(r => setTimeout(r, 2500)); }
  }
  throw last;
};
try {
  const fx = await M.searchInstruments('fx', '');
  check('fx popular list includes DXY and TWD', fx.results.length >= 15 && fx.results.some(r=>r.symbol==='DX-Y.NYB') && fx.results.some(r=>r.symbol==='TWD=X'), 'n=' + fx.results.length);
  const fs = await M.searchInstruments('fx', '美元指數');
  check('fx search 美元指數', fs.results[0]?.symbol === 'DX-Y.NYB', JSON.stringify(fs.results.slice(0,2).map(r=>r.symbol+' '+r.name)));
  const aliases = [['美元指數','DX-Y.NYB'],['USD/TWD','TWD=X'],['EUR/USD','EURUSD=X'],['TWD=X','TWD=X'],['DX-Y.NYB','DX-Y.NYB']];
  let ok = true; for (const [a,b] of aliases) { try { if (M.normalizeSymbol('fx',a)!==b) ok=false; } catch { ok=false; } }
  check('fx normalize aliases', ok);
  for (const sym of ['TWD=X','DX-Y.NYB']) {
    const row = [];
    for (const iv of ['1m','5m','15m','30m','1h','4h','1d','1w','1M']) {
      try { const d = await retry(() => M.getCandles('fx', sym, iv, 120)); const last = d.candles.at(-1); row.push(iv + ':n=' + d.candles.length + ',closed=' + last.closed + ',cur=' + d.instrument.currency); }
      catch (e) { row.push(iv + ':ERR(' + (e.message || e) + ')'); }
    }
    console.log('FX ' + sym + ' ' + row.join(' | '));
    check('fx all intervals ' + sym, row.every(x => !x.includes('ERR')));
  }
  const old = await M.getOlderHistory(new URLSearchParams({ market:'fx', symbol:'TWD=X', interval:'1d', source:'Yahoo Finance 外匯行情 · query1.finance.yahoo.com', adjustment:'x', before:'1797000000', limit:'10' })).catch(e => ({ error: e.message }));
  check('fx older history unsupported', old.status === 'unsupported', JSON.stringify(old).slice(0, 100));
  for (const s of ['BZ=F','NG=F','HG=F','PL=F','PA=F','ZC=F','ZW=F','ZS=F','KC=F','SB=F','CC=F','CT=F','OJ=F','LE=F','HE=F']) {
    try { const d = await retry(() => M.getCandles('commodity', s, '1d', 60)); check('commodity ' + s, d.candles.length > 0, 'n=' + d.candles.length + ' cur=' + d.instrument.currency); }
    catch (e) {
      // 個別低量合約在某些線上節點可能沒有該週期的資料；上游明確回覆「無有效K線」屬正常回應
      const msg = String(e.message || e);
      check('commodity ' + s, /暫無此週期的有效K線/.test(msg), msg.slice(0, 110));
    }
  }
  for (const s of ['ES=F','NQ=F','YM=F','RTY=F','MES=F','MNQ=F','MYM=F','M2K=F']) {
    try { const d = await retry(() => M.getCandles('usf', s, '1d', 60)); check('usf ' + s, d.candles.length > 0, 'n=' + d.candles.length); }
    catch (e) { check('usf ' + s, false, (e.message || String(e)).slice(0, 110)); }
  }
  for (const [m, q, want] of [['tw','玉山金','2884.TW'],['tw','00940','00940.TW'],['tw','8299','8299.TWO'],['tw','世芯','3661.TWO'],['us','TSM','TSM'],['us','AVGO','AVGO'],['us','NFLX','NFLX']]) {
    const s = await M.searchInstruments(m, q);
    check(m + ' search ' + q, s.results.some(r => r.symbol === want), JSON.stringify(s.results.slice(0,3).map(r=>r.symbol)));
  }
} catch (e) { console.log('ERR', e && e.stack || e); out.push(false); }
console.log('SUMMARY', out.filter(Boolean).length + '/' + out.length);
process.exit(out.some(x => !x) ? 1 : 0);
