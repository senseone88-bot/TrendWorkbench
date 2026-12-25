#!/usr/bin/env node
/**
 * 修掉主介面「常用標的」靜態清單的重複代碼（React duplicate key）。
 * ------------------------------------------------------------
 * 問題：public/app.js 是外部預先建置的 minified bundle，主介面的「常用標的」
 * 吃同一份前端靜態陣列 er。這份清單裡 tw:6488.TWO（環球晶）與 tw:8069.TWO（元太）
 * 各重複出現一次，後果有兩個：
 *   1. 「全部市場」的常用標的會把這兩檔各顯示兩次
 *   2. React 對重複 key 的 child 會留下舊節點 —— 切換市場分類後，
 *      先前市場的殘留列會疊在新的清單上（例如切到加密貨幣時多出兩列台股）
 *
 * 這支腳本只移除重複的那一筆（保留內容完全相同的那一筆），
 * 被移除的是索引 58／59，遠大於 er[0..11]（預設自選清單引用的是前 12 筆），
 * 因此不影響預設自選、側欄與搜尋視窗的既有行為。
 *
 * 注意：bundle 的中文有兩種寫法 —— 多數是 \uXXXX 跳脫，少數是原字。
 * 本腳本每條規則可標 raw:true 表示「不要跳脫，照原字比對」。
 *
 * 每條規則都必須唯一命中，否則中止；寫入前先做語法檢查（node --check）。
 * 用法：node tools/patch_popular_dedup.mjs [--dry-run]
 */
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const TARGET = join(ROOT, 'public', 'app.js');
const DRY = process.argv.includes('--dry-run');

// bundle 的中文以 \uXXXX 大寫跳脫儲存；raw 規則則保留原字比對。
const esc = (s) => Array.from(s).map(c => (c.charCodeAt(0) > 126 ? '\\u' + c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0') : c)).join('');

const RULES = [
  {
    id: 'popular-dedup-tw',
    raw: true,
    find: '{"id":"tw:6488.TWO","symbol":"6488.TWO","name":"環球晶","market":"tw","exchange":"TPEx","currency":"TWD"},{"id":"tw:8069.TWO","symbol":"8069.TWO","name":"元太","market":"tw","exchange":"TPEx","currency":"TWD"},',
    replace: '',
  },
];

const raw = readFileSync(TARGET, 'utf8');
let out = raw;
const report = [];
let applied = 0;
for (const r of RULES) {
  const find = r.raw ? r.find : esc(r.find);
  const replace = r.raw ? r.replace : esc(r.replace);
  const n = out.split(find).length - 1;
  if (n === 0) { report.push([r.id, 0, 'NOT FOUND']); continue; }
  if (n > 1) { report.push([r.id, n, 'NOT UNIQUE — 中止']); continue; }
  out = out.replace(find, replace);
  applied++;
  report.push([r.id, n, 'OK']);
}
for (const [id, n, st] of report) console.log(String(id).padEnd(24) + ' match=' + n + '  ' + st);

if (applied === 0 && report.every(x => x[2] === 'NOT FOUND')) {
  console.log('\n已套用（找不到任何待修補字串），不做任何變更。');
  process.exit(0);
}
const notUnique = report.filter(x => x[2].startsWith('NOT UNIQUE'));
if (notUnique.length) { console.error('\n有規則未唯一命中，未寫入檔案。'); process.exit(1); }
if (DRY) { console.log('\nDRY RUN：未寫入。'); process.exit(0); }

// 語法驗證：把「修補後」的內容寫成 .mjs 再 --check（檢查的是修補結果，不是原檔）
const tmp = mkdtempSync(join(tmpdir(), 'appcheck-'));
const tmpFile = join(tmp, 'app.mjs');
writeFileSync(tmpFile, out, 'utf8');
const chk = spawnSync(process.execPath, ['--check', tmpFile], { encoding: 'utf8' });
try { rmSync(tmp, { recursive: true, force: true }); } catch {}
if (chk.status !== 0) { console.error('\n修補後語法檢查失敗，未寫入檔案：\n' + (chk.stderr || chk.stdout)); process.exit(1); }
writeFileSync(TARGET, out, 'utf8');
console.log('\n已寫入 public/app.js（' + applied + ' 條規則）。');
