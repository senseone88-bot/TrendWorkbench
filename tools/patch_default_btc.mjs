#!/usr/bin/env node
/**
 * 讓主工作台（public/index.html + public/app.js）啟動時預設載入 BTC。
 * ------------------------------------------------------------
 * 背景：public/app.js 是外部預先建置的 minified bundle（repo 內無原始碼），
 * 主工作台元件 b3 的初始狀態是 [c,u]=(0,Q.useState)(er[0])，
 * 而 er（前端靜態標的清單）的第一筆是 {id:"fx:DX-Y.NYB"}（美元指數），
 * 所以每次開啟主程式都是載入美元指數。
 *
 * 這支腳本只改「初始標的」這一個運算式：
 *   er[0] → er.find(<ident>=>ident.id==="crypto:BTCUSDT")??er[0]
 * - 找得到就預設載入 BTC（Binance 現貨 BTCUSDT，market=crypto、currency=USDT）；
 * - 找不到（未來 bundle 改版把 BTC 拿掉）就退回原本的 er[0]，不會變成 undefined。
 * 初始市場狀態本來就是 "crypto"、初始週期是 "1h"，與 BTC 一致，不需另外調整。
 *
 * 不動的部分：
 *   - er 陣列本身（順序、內容都不變）→ 側欄「常用標的」、搜尋視窗、外匯市場預設
 *     （wn("fx") 仍取 er.find(market==="fx") = 美元指數）全部維持原樣。
 *   - 自選清單預設 [er[0],er[1],er[2],er[6],er[7],er[11]]（另一個 useState）不變。
 *
 * 每條規則必須唯一命中，否則中止；守衛確保冪等（重跑不重複套用）；
 * 寫入前用 node --check 驗證「修補後」的內容（不是原檔）。
 * 用法：node tools/patch_default_btc.mjs [--dry-run] [目標檔]
 */
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const ARGV = process.argv.slice(2);
const DRY = ARGV.includes('--dry-run');
const POSITIONAL = ARGV.find(a => !a.startsWith('--'));
const TARGET = POSITIONAL ? resolve(POSITIONAL) : join(ROOT, 'public', 'app.js');

// bundle 的中文以 \uXXXX 大寫跳脫儲存；本腳本字串全為 ASCII，esc 僅保留一致性。
const esc = (s) => Array.from(s).map(c => (c.charCodeAt(0) > 126 ? '\\u' + c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0') : c)).join('');
const E = esc;

// 箭頭函式參數名：避開 minified bundle 的短識別字；套用前會檢查 bundle 內不得出現這個名字。
const IDENT = 'twDefBtc';

const RULES = [
  {
    id: 'default-instrument-btc',
    guard: IDENT + '=>',
    find: '(0,Q.useState)(er[0])',
    replace: '(0,Q.useState)(er.find(' + IDENT + '=>' + IDENT + '.id==="crypto:BTCUSDT")??er[0])',
  },
];

const raw = readFileSync(TARGET, 'utf8');

// 識別字碰撞檢查：bundle 內若已存在這個名字（且不是我們的守衛）就中止，避免蓋掉別人的變數。
if (raw.includes(IDENT) && !raw.includes(E(RULES[0].guard))) {
  console.error('識別字 ' + IDENT + ' 在 bundle 內已存在，未寫入檔案。');
  process.exit(1);
}

let out = raw;
const report = [];
let applied = 0;
for (const r of RULES) {
  if (r.guard && out.includes(E(r.guard))) { report.push([r.id, 0, 'ALREADY APPLIED']); continue; }
  const find = E(r.find);
  const replace = E(r.replace);
  const n = out.split(find).length - 1;
  if (n === 0) { report.push([r.id, 0, 'NOT FOUND']); continue; }
  if (n > 1) { report.push([r.id, n, 'NOT UNIQUE — 中止']); continue; }
  out = out.replace(find, replace);
  applied++;
  report.push([r.id, n, 'OK']);
}
for (const [id, n, st] of report) console.log(String(id).padEnd(26) + ' match=' + n + '  ' + st);

if (applied === 0 && report.every(x => x[2] === 'ALREADY APPLIED')) {
  console.log('\n已套用（守衛在場），不做任何變更。');
  process.exit(0);
}
if (report.some(x => x[2].startsWith('NOT UNIQUE'))) { console.error('\n有規則未唯一命中，未寫入檔案。'); process.exit(1); }
if (report.some(x => x[2] === 'NOT FOUND')) { console.error('\n有規則找不到錨點，未寫入檔案。'); process.exit(1); }
if (DRY) { console.log('\nDRY RUN：未寫入。'); process.exit(0); }

// 語法驗證：把「修補後」的內容寫成 .mjs 再 --check（檢查的是修補後，不是原檔）。
const dir = mkdtempSync(join(tmpdir(), 'tw-patch-default-btc-'));
const probe = join(dir, 'app.patched.mjs');
try {
  writeFileSync(probe, out, 'utf8');
  const chk = spawnSync(process.execPath, ['--check', probe], { encoding: 'utf8' });
  if (chk.status !== 0) {
    console.error('\n修補後的 bundle 語法驗證失敗，未寫入檔案：');
    console.error((chk.stderr || chk.stdout || '').slice(0, 2000));
    process.exit(1);
  }
  writeFileSync(TARGET, out, 'utf8');
  console.log('\n已寫入 ' + TARGET + '（' + out.length + ' bytes）');
} finally {
  try { rmSync(dir, { recursive: true, force: true }); } catch {}
}
