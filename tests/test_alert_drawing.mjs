// 畫線警示測試（3.11.16）：水平線／趨勢線／射線的幾何判定與逐筆觸發。
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const base = '..' + '/';
const { createAlertEngine, evaluateDrawingAlert, isDrawingAlert, linePriceAt } = await import(base + 'alert-engine.mjs');
const out = []; const check = (n,c,i='') => { out.push([c?'PASS':'FAIL',n,i]); console.log((c?'PASS ':'FAIL ')+n+(i?' | '+i:'')); };
const dir = mkdtempSync(join(tmpdir(), 'tw-drawalert-'));

const horizontal = { kind: 'horizontal', op: 'cross_above', geometry: { p1: 105, t1: 1000, p2: null, t2: null } };
const trend = { kind: 'trendline', op: 'cross_above', geometry: { p1: 100, t1: 1000, p2: 110, t2: 2000 } };
const ray = { kind: 'ray', op: 'cross_above', geometry: { p1: 100, t1: 1000, p2: 110, t2: 2000 } };

try {
  check('畫線警示可被辨識', isDrawingAlert(horizontal) && !isDrawingAlert({ kind: 'condition' }), '');
  check('水平線在任意時間的價格固定', linePriceAt(horizontal, 1000) === 105 && linePriceAt(horizontal, 999999) === 105, String(linePriceAt(horizontal, 999999)));
  check('趨勢線在兩點之間線性內插', linePriceAt(trend, 1500) === 105, String(linePriceAt(trend, 1500)));
  check('趨勢線可往前外推', linePriceAt(trend, 500) === 95, String(linePriceAt(trend, 500)));
  check('射線在起點之前沒有價格', linePriceAt(ray, 500) === null && linePriceAt(ray, 3000) === 120, String(linePriceAt(ray, 3000)));

  const up = evaluateDrawingAlert(horizontal, [{ time: 1, price: 100 }, { time: 2, price: 107 }]);
  check('上穿判定正確', !!up && up.close === 107 && up.linePrice === 105, JSON.stringify(up));
  const noCross = evaluateDrawingAlert(horizontal, [{ time: 1, price: 100 }, { time: 2, price: 103 }]);
  check('未穿越不觸發', noCross === null, JSON.stringify(noCross));
  const down = evaluateDrawingAlert({ ...horizontal, op: 'cross_below' }, [{ time: 1, price: 110 }, { time: 2, price: 101 }]);
  check('下穿判定正確', !!down && down.close === 101 && down.linePrice === 105, JSON.stringify(down));
  const trendHit = evaluateDrawingAlert(trend, [{ time: 1400, price: 100 }, { time: 1600, price: 108 }]);
  check('趨勢線依當下線價判定穿越', !!trendHit && Math.abs(trendHit.linePrice - 106) < 1e-9, JSON.stringify(trendHit));
  check('樣本不足兩點不判定', evaluateDrawingAlert(horizontal, [{ time: 1, price: 100 }]) === null, '');

  // ---- 引擎端：逐筆觸發 ----
  let clock = 1700000000000;
  let tick = { price: 100, time: Math.floor(clock / 1000), source: 'test' };
  const engine = createAlertEngine({
    dataDir: dir,
    getCandles: async () => ({ candles: [{ time: 1000, close: 100, closed: true }, { time: 1060, close: 100, closed: true }] }),
    getTick: async () => tick,
    normalizeSymbol: (m, s) => s.toUpperCase(),
    now: () => clock, pollMs: 1000000
  });
  const alert = await engine.create({ market: 'crypto', symbol: 'BTCUSDT', interval: '1m', kind: 'horizontal', op: 'cross_above', geometry: { p1: 105, t1: 1000 } });
  check('畫線警示建立成功且帶幾何', !!alert.id && alert.kind === 'horizontal' && alert.geometry.p1 === 105, JSON.stringify(alert.geometry));
  await engine.checkOnce();
  let list = await engine.list();
  check('第一輪只記錄基準、不觸發', list.events.length === 0 && list.alerts[0].lastTick != null, JSON.stringify(list.alerts[0].lastTick));
  clock += 1000; tick = { price: 107, time: Math.floor(clock / 1000), source: 'test' };
  await engine.checkOnce();
  list = await engine.list();
  check('逐筆穿越水平線後觸發', list.events.length === 1 && list.events[0].close === 107 && list.events[0].left === 105,
    'events=' + list.events.length + ' ' + JSON.stringify(list.events[0] || {}).slice(0, 200));
  check('觸發訊息含線的說明與觸發價', /水平線/.test(list.events[0].message) && /107/.test(list.events[0].message), list.events[0].message.replace(/\n/g, ' / ').slice(0, 160));

  // 冷卻：同一方向持續上穿不應重複觸發
  clock += 1000; tick = { price: 108, time: Math.floor(clock / 1000), source: 'test' };
  await engine.checkOnce();
  list = await engine.list();
  check('冷卻期間不重複觸發', list.events.length === 1, 'events=' + list.events.length);

  // ---- 引擎端：沒有逐筆來源時改用已收盤 K 線 ----
  const dir2 = mkdtempSync(join(tmpdir(), 'tw-drawalert2-'));
  let candles = [{ time: 1000, close: 100, closed: true }, { time: 1060, close: 100, closed: true }];
  const engine2 = createAlertEngine({
    dataDir: dir2,
    getCandles: async () => ({ candles }),
    normalizeSymbol: (m, s) => s.toUpperCase(),
    now: () => clock, pollMs: 1000000
  });
  await engine2.create({ market: 'tw', symbol: '2330.TW', interval: '1m', kind: 'horizontal', op: 'cross_above', geometry: { p1: 105, t1: 1000 } });
  await engine2.checkOnce();
  candles = [{ time: 1000, close: 100, closed: true }, { time: 1060, close: 107, closed: true }];
  await engine2.checkOnce();
  const list2 = await engine2.list();
  check('無逐筆來源時以已收盤 K 線判定', list2.events.length === 1 && list2.events[0].close === 107, 'events=' + list2.events.length);
  rmSync(dir2, { recursive: true, force: true });

  // ---- 引擎端：盤中即時報價判定（非加密市場）----
  // 這是「畫線警示沒跳出」的真正原因：舊版只取已收盤 K 線的收盤價，
  // 盤中價格穿越線完全看不到（台股日線要等隔天收盤才會判定一次）。
  const dir3 = mkdtempSync(join(tmpdir(), 'tw-drawalert3-'));
  let clock3 = 1700000000000;
  let livePrice = 100;
  let liveCalls = 0;
  const engine3 = createAlertEngine({
    dataDir: dir3,
    getCandles: async () => ({ candles: [{ time: 1000, close: 100, closed: true }, { time: 1060, close: 100, closed: true }] }),
    getLiveQuote: async (params) => {
      liveCalls++;
      if (params.get('market') !== 'tw' || params.get('symbol') !== '2330.TW' || params.get('interval') !== '1d') return { status: 'closed' };
      return { status: 'quote', quote: { price: livePrice } };
    },
    normalizeSymbol: (m, s) => s.toUpperCase(),
    now: () => clock3, pollMs: 1000000
  });
  await engine3.create({ market: 'tw', symbol: '2330.TW', interval: '1d', kind: 'horizontal', op: 'cross_above', geometry: { p1: 105, t1: 1000 } });
  await engine3.checkOnce();
  let list3 = await engine3.list();
  check('盤中即時報價：第一輪只記基準、不觸發', list3.events.length === 0 && liveCalls > 0, 'events=' + list3.events.length + ' liveCalls=' + liveCalls);
  clock3 += 1000; livePrice = 107;
  await engine3.checkOnce();
  list3 = await engine3.list();
  check('盤中價格穿越水平線即觸發（不必等收盤）', list3.events.length === 1 && list3.events[0].close === 107, 'events=' + list3.events.length + ' ' + JSON.stringify(list3.events[0] || {}).slice(0, 160));
  check('觸發訊息標示線的說明與觸發價', /水平線/.test(list3.events[0].message) && /107/.test(list3.events[0].message), list3.events[0].message.replace(/\n/g, ' / ').slice(0, 160));
  clock3 += 1000; livePrice = 108;
  await engine3.checkOnce();
  list3 = await engine3.list();
  check('冷卻期間不重複觸發', list3.events.length === 1, 'events=' + list3.events.length);
  rmSync(dir3, { recursive: true, force: true });

  // ---- 基準過期（休市再開／程式重啟）要重新佈防，不能誤判成穿越 ----
  const dir4 = mkdtempSync(join(tmpdir(), 'tw-drawalert4-'));
  let clock4 = 1700000000000;
  let price4 = 100;
  const engine4 = createAlertEngine({
    dataDir: dir4,
    getCandles: async () => ({ candles: [{ time: 1000, close: 100, closed: true }] }),
    getLiveQuote: async () => ({ status: 'quote', quote: { price: price4 } }),
    normalizeSymbol: (m, s) => s.toUpperCase(),
    now: () => clock4, pollMs: 1000000
  });
  await engine4.create({ market: 'tw', symbol: '2330.TW', interval: '1d', kind: 'horizontal', op: 'cross_above', geometry: { p1: 105, t1: 1000 } });
  await engine4.checkOnce();
  clock4 += 300000;
  price4 = 107;
  await engine4.checkOnce();
  let list4 = await engine4.list();
  check('基準過期（休市再開）會重新佈防，不誤判成穿越', list4.events.length === 0, 'events=' + list4.events.length);
  clock4 += 1000; price4 = 95;
  await engine4.checkOnce();
  clock4 += 1000; price4 = 107;
  await engine4.checkOnce();
  list4 = await engine4.list();
  check('重新佈防之後真正的穿越仍會觸發', list4.events.length === 1, 'events=' + list4.events.length);
  rmSync(dir4, { recursive: true, force: true });

  // ---- 休市或即時報價失敗時，仍要能退回已收盤 K 線判定 ----
  const dir5 = mkdtempSync(join(tmpdir(), 'tw-drawalert5-'));
  let clock5 = 1700000000000;
  let bars5 = [{ time: 1000, close: 100, closed: true }, { time: 1060, close: 100, closed: true }];
  const engine5 = createAlertEngine({
    dataDir: dir5,
    getCandles: async () => ({ candles: bars5 }),
    getLiveQuote: async () => ({ status: 'closed' }),
    normalizeSymbol: (m, s) => s.toUpperCase(),
    now: () => clock5, pollMs: 1000000
  });
  await engine5.create({ market: 'tw', symbol: '2330.TW', interval: '1d', kind: 'horizontal', op: 'cross_above', geometry: { p1: 105, t1: 1000 } });
  await engine5.checkOnce();
  bars5 = [{ time: 1000, close: 100, closed: true }, { time: 1060, close: 107, closed: true }];
  await engine5.checkOnce();
  let list5 = await engine5.list();
  check('休市（無即時報價）時退回已收盤 K 線判定', list5.events.length === 1 && list5.events[0].close === 107, 'events=' + list5.events.length);
  rmSync(dir5, { recursive: true, force: true });

  const dir6 = mkdtempSync(join(tmpdir(), 'tw-drawalert6-'));
  let clock6 = 1700000000000;
  let bars6 = [{ time: 1000, close: 100, closed: true }, { time: 1060, close: 100, closed: true }];
  const engine6 = createAlertEngine({
    dataDir: dir6,
    getCandles: async () => ({ candles: bars6 }),
    getLiveQuote: async () => { throw new Error('加密貨幣使用獨立推送通道。'); },
    normalizeSymbol: (m, s) => s.toUpperCase(),
    now: () => clock6, pollMs: 1000000
  });
  await engine6.create({ market: 'tw', symbol: '2330.TW', interval: '1d', kind: 'horizontal', op: 'cross_above', geometry: { p1: 105, t1: 1000 } });
  await engine6.checkOnce();
  bars6 = [{ time: 1000, close: 100, closed: true }, { time: 1060, close: 107, closed: true }];
  await engine6.checkOnce();
  let list6 = await engine6.list();
  check('即時報價拋例外時不影響引擎、退回已收盤 K 線', list6.events.length === 1 && list6.events[0].close === 107, 'events=' + list6.events.length);
  rmSync(dir6, { recursive: true, force: true });

  // ---- 輸入驗證 ----
  let bad = '';
  try { await engine.create({ market: 'crypto', symbol: 'BTCUSDT', interval: '1m', kind: 'horizontal', geometry: { p1: -5, t1: 1000 } }); }
  catch (e) { bad = e.message; }
  check('參考價必須大於 0', /參考價/.test(bad), bad);
  bad = '';
  try { await engine.create({ market: 'crypto', symbol: 'BTCUSDT', interval: '1m', kind: 'trendline', geometry: { p1: 100, t1: 2000, p2: 110, t2: 1000 } }); }
  catch (e) { bad = e.message; }
  check('趨勢線終點時間必須晚於起點', /終點時間/.test(bad), bad);
  bad = '';
  try { await engine.create({ market: 'crypto', symbol: 'BTCUSDT', interval: '1m', kind: 'trendline', op: 'greater', geometry: { p1: 100, t1: 1000, p2: 110, t2: 2000 } }); }
  catch (e) { bad = e.message; }
  check('畫線警示只支援上穿或下穿', /上穿|下穿/.test(bad), bad);
} catch (e) {
  check('測試未拋出例外', false, e && e.stack ? e.stack.split('\n')[0] : String(e));
} finally {
  try { rmSync(dir, { recursive: true, force: true }); } catch {}
}
const fails = out.filter(x => x[0] === 'FAIL');
console.log('SUMMARY pass=' + (out.length - fails.length) + ' fail=' + fails.length);
if (fails.length) process.exitCode = 1;
