// 固定點金額算術測試（3.11.16）：驗證 micro 整數運算不產生浮點累積誤差。
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const base = '..' + '/';
const { createPaperEngine, fromUnits, notionalUnits, pnlUnits, qtyUnits, toUnits } = await import(base + 'paper-engine.mjs');
const out = []; const check = (n,c,i='') => { out.push([c?'PASS':'FAIL',n,i]); console.log((c?'PASS ':'FAIL ')+n+(i?' | '+i:'')); };
const dir = mkdtempSync(join(tmpdir(), 'tw-fixedpoint-'));
try {
  check('toUnits 以 1e-8 美元為單位', toUnits(1) === 100000000n && toUnits(0.5) === 50000000n, String(toUnits(0.5)));
  check('fromUnits 還原金額', fromUnits(toUnits(47260.43)) === 47260.43, String(fromUnits(toUnits(47260.43))));
  check('0.1 + 0.2 精確等於 0.3（浮點會是 0.30000000000000004）',
    fromUnits(toUnits(0.1) + toUnits(0.2)) === 0.3, String(fromUnits(toUnits(0.1) + toUnits(0.2))));
  check('名目金額精確（47260.43 × 0.5）',
    fromUnits(notionalUnits(47260.43, 0.5)) === 23630.215, String(fromUnits(notionalUnits(47260.43, 0.5))));
  check('名目金額整數情境（100 × 3）',
    fromUnits(notionalUnits(100, 3)) === 300, String(fromUnits(notionalUnits(100, 3))));
  check('數量可帶 8 位小數', qtyUnits(0.12345678) === 12345678n, String(qtyUnits(0.12345678)));
  check('損益符號正確（多頭 +10 × 2）', fromUnits(pnlUnits(10, 2, 1)) === 20, String(fromUnits(pnlUnits(10, 2, 1))));
  check('損益符號正確（空頭 -10 × 2）', fromUnits(pnlUnits(10, 2, -1)) === -20, String(fromUnits(pnlUnits(10, 2, -1))));
  check('損益符號正確（空頭獲利 -10 × 2）', fromUnits(pnlUnits(-10, 2, -1)) === 20, String(fromUnits(pnlUnits(-10, 2, -1))));
  let cash = toUnits(100);
  for (let i = 0; i < 10; i++) cash -= toUnits(0.1);
  check('連續扣 10 次 0.1 後現金精確為 99（浮點會殘留誤差）', fromUnits(cash) === 99, String(fromUnits(cash)));
  check('非有限值一律回 null', toUnits(NaN) === null && toUnits(Infinity) === null && toUnits('abc') === null,
    String(toUnits(NaN)) + '/' + String(toUnits(Infinity)));
  check('大額金額仍在安全範圍（1e9）', fromUnits(toUnits(1e9)) === 1e9, String(fromUnits(toUnits(1e9))));

  // 整合驗證：連續 10 筆 0.1 的成交，現金必須精確為 99900
  let clock = 1700000000000;
  const pe = createPaperEngine({
    dataDir: dir,
    getCandles: async () => ({ candles: [{ time: 1000, close: 100 }] }),
    getWorkbenchLiveQuote: async () => ({ status: 'quote', quote: { price: 100 } }),
    normalizeSymbol: (m, s) => s.toUpperCase(),
    now: () => clock, pollMs: 1000000
  });
  for (let i = 0; i < 10; i++) {
    await pe.open({ market: 'tw', symbol: '2330.TW', interval: '1d', side: 'long', type: 'market', qty: 0.1 });
    clock += 1000;
  }
  const snap = await pe.snapshot();
  check('引擎端現金精確無累積誤差（99900）', snap.cash === 99900, 'cash=' + snap.cash);
  check('引擎端權益精確（99900 + 部位市值）', snap.equity === 99900 + 1 * 100, 'equity=' + snap.equity);
  check('持倉數量正確', snap.positions.length === 10, 'positions=' + snap.positions.length);
} catch (e) {
  check('測試未拋出例外', false, e && e.stack ? e.stack.split('\n')[0] : String(e));
} finally {
  try { rmSync(dir, { recursive: true, force: true }); } catch {}
}
const fails = out.filter(x => x[0] === 'FAIL');
console.log('SUMMARY pass=' + (out.length - fails.length) + ' fail=' + fails.length);
if (fails.length) process.exitCode = 1;
