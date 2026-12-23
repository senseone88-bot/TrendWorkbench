const M = await import('..' + '/market-data.mjs');
const { parseMarket, normalizeSymbol, searchInstruments, getCandles, getWorkbenchLiveQuote, getOlderHistory } = M;
const out = [];
const check = (name, cond, info='') => { out.push([cond?'PASS':'FAIL', name, info]); console.log((cond?'PASS ':'FAIL ') + name + (info?(' | '+info):'')); };
const safe = async (name, fn) => { try { const v = await fn(); return v; } catch (e) { check(name + ' threw', false, (e && e.message || String(e)).slice(0,200)); return null; } };
check('parseMarket tw', parseMarket('tw') === 'tw');
check('normalize 2330', normalizeSymbol('tw','2330') === '2330.TW');
check('normalize 2330.tw', normalizeSymbol('tw','2330.tw') === '2330.TW');
check('normalize 6488.TWO', normalizeSymbol('tw','6488.TWO') === '6488.TWO');
check('normalize 00631L', normalizeSymbol('tw','00631L') === '00631L.TW');
check('normalize ^TWII', normalizeSymbol('tw','^TWII') === '^TWII');
let bad = false; try { normalizeSymbol('tw','ABC'); } catch (e) { bad = e.status === 400; }
check('normalize invalid rejected 400', bad);
const s0 = await safe('search popular', () => searchInstruments('tw',''));
check('search empty returns popular tw', s0 && s0.results.length >= 10 && s0.results.every(r=>r.market==='tw'), s0 ? s0.results.slice(0,3).map(r=>r.symbol+' '+r.name).join(' ; ') : '');
const s1 = await safe('search 2330', () => searchInstruments('tw','2330'));
check('search 2330 top', s1 && s1.results[0]?.symbol === '2330.TW', s1 ? s1.results.slice(0,3).map(r=>r.symbol+' '+r.name).join(' ; ') : '');
const s2 = await safe('search 台積電', () => searchInstruments('tw','台積電'));
check('search 台積電', s2 && s2.results.some(r=>r.symbol==='2330.TW'), s2 ? s2.results.slice(0,3).map(r=>r.symbol+' '+r.name+(r.warning||'')).join(' ; ') : '', );
const s3 = await safe('search 環球晶', () => searchInstruments('tw','環球晶'));
check('search 環球晶 -> 6488.TWO', s3 && s3.results.some(r=>r.symbol==='6488.TWO'), s3 ? s3.results.slice(0,3).map(r=>r.symbol+' '+r.name).join(' ; ') : '');
const s4 = await safe('search 鴻海', () => searchInstruments('tw','鴻海'));
check('search 鴻海', s4 && s4.results.some(r=>r.symbol==='2317.TW'), s4 ? s4.results.slice(0,2).map(r=>r.symbol+' '+r.name).join(' ; ') : '');
const fmt = t => new Date(t*1000).toISOString().slice(0,16);
for (const iv of ['1d','1w','1M','1h','30m','5m','4h']) {
  const d = await safe('candles ' + iv, () => getCandles('tw','2330.TW',iv,120));
  if (!d) continue;
  const ok = d && d.instrument.market==='tw' && d.instrument.symbol==='2330.TW' && d.instrument.currency==='TWD' && d.candles.length>0 && d.candles.every(c=>Number.isFinite(c.time)&&Number.isFinite(c.close)&&c.close>0) && d.candles.every((c,i,a)=>!i||c.time>a[i-1].time);
  check('candles 2330.TW '+iv, ok, d ? ('n='+d.candles.length+' src='+d.source+' last='+fmt(d.candles.at(-1).time)+' closed='+d.candles.at(-1).closed+' adj='+d.adjustment.slice(0,8)) : '');
  if (iv === '1d' && d) {
    const times = d.candles.slice(-3).map(c => new Date(c.time*1000).toISOString());
    check('daily timestamps 01:00Z', times.every(t=>t.endsWith('T01:00:00.000Z')), times.join(','));
  }
  if (iv === '4h' && d) {
    const rows = d.candles.slice(-4).map(c => new Date((c.time+8*3600)*1000).toISOString().slice(0,16));
    check('4h timestamps local 09:00/13:00', rows.every(r=>r.endsWith('T09:00')||r.endsWith('T13:00')), rows.join(','));
    check('4h source suffix', d.source.endsWith(' · 1小時聚合4小時') && d.source.startsWith('Yahoo Finance 台股行情'));
  }
}
const d6488 = await safe('candles 6488.TWO 1d', () => getCandles('tw','6488.TWO','1d',60));
check('candles 6488.TWO 1d', d6488 && d6488.instrument.exchange==='TPEx' && d6488.candles.length>0, d6488 ? ('ex='+d6488.instrument.exchange+' n='+d6488.candles.length+' name='+d6488.instrument.name) : '');
const didx = await safe('candles ^TWII 1d', () => getCandles('tw','^TWII','1d',60));
check('candles ^TWII 1d', didx && didx.candles.length>0, didx ? ('n='+didx.candles.length+' name='+didx.instrument.name) : '');
// older history
if (d6488) {
  const older = await safe('olderHistory 1d', () => getOlderHistory(new URLSearchParams({ market:'tw', symbol:'6488.TWO', interval:'1d', source:d6488.source, adjustment:d6488.adjustment, before:String(d6488.candles[0].time), limit:'50' })));
  check('olderHistory 1d', older && ['more','end'].includes(older.status), older ? ('status='+older.status+' n='+(older.candles?.length||0)) : '');
}
// live quote: mock Date.now and fetch
const d4h = await getCandles('tw','2330.TW','1d',20);
if (d4h) {
  const realNow = Date.now, realFetch = globalThis.fetch;
  const mockMs = Date.parse('2026-12-21T10:00:05+08:00');
  Date.now = () => mockMs;
  globalThis.fetch = async (url) => {
    if (String(url).includes('mis.twse.com.tw')) return new Response(JSON.stringify({ msgArray: [{ c:'2330', n:'台積電', z:'2195.0000', y:'2125.0000', t:'10:00:00', d:'20261221', ex:'tse' }] }), { status:200, headers:{'content-type':'application/json'} });
    throw new Error('unexpected fetch ' + url);
  };
  const q = await safe('live quote mocked', () => getWorkbenchLiveQuote(new URLSearchParams({ market:'tw', symbol:'2330.TW', interval:'1d' })));
  Date.now = realNow; globalThis.fetch = realFetch;
  check('live quote mocked', q && q.status === 'quote' && q.quote?.price === 2195 && q.quote?.currency === 'TWD' && q.quote?.venue === 'TWSE', JSON.stringify(q && (q.status + ' ' + (q.quote?.price||'') + ' ' + (q.quote?.time ? new Date(q.quote.time*1000).toISOString() : ''))));
}
console.log('SUMMARY', out.filter(x=>x[0]==='PASS').length + '/' + out.length);
process.exit(out.some(x=>x[0]==='FAIL') ? 1 : 0);
