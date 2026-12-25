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
