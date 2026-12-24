import { readFileSync, writeFileSync, copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const TARGET = join(ROOT, 'public', 'app.js');
const DRY = process.argv.includes('--dry-run');

// app.js 是外部預先建置的 minified bundle（repo 內無原始碼），中文以 \uXXXX 大寫跳脫儲存。
// 本腳本只在原始碼不可得時做「字串層」修補：把訊號標籤與警語直接寫進 bundle。
// 每條規則都必須唯一命中，否則中止，避免誤改。

const MARK = '\uFF08\u6A21\u64EC\u53C3\u8003\uFF09';            // （模擬參考）
const WARNING_ZH = '\u50C5\u4F9B\u5B78\u7FD2\u4F7F\u7528\u8207\u6A21\u64EC\u53C3\u8003\uFF0C\u975E\u6295\u8CC7\u5EFA\u8B70\u3001\u975E\u5EFA\u8B70\u8CB7\u8CE3\u9EDE\u3002';
const WARNING_EN = 'For learning and simulation reference only; not investment advice or a buy/sell recommendation.';

const esc = (s) => Array.from(s).map(c => (c.charCodeAt(0) > 126 ? '\\u' + c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0') : c)).join('');
const E = esc;

const RULES = [
  { id: 'ff-label-zh', find: 'Ne(a,e===0?"第一止盈":"第二止盈",', replace: 'Ne(a,e===0?"第一止盈' + MARK + '":"第二止盈' + MARK + '",' },
  { id: 'ff-label-en', find: '\`Take profit $\{e+1}\`', replace: '\`Take profit $\{e+1\} (simulated)\`' },
  { id: 'chart-t1', find: 'S("第一止盈","Take profit 1")', replace: 'S("第一止盈' + MARK + '","Take profit 1 (simulated)")' },
  { id: 'chart-t2', find: 'S("第二止盈","Take profit 2")', replace: 'S("第二止盈' + MARK + '","Take profit 2 (simulated)")' },
  { id: 'chart-stop-after-entry', find: 'S("入場後止損","Stop after entry")', replace: 'S("入場後止損' + MARK + '","Stop after entry (simulated)")' },
  { id: 'chart-stop', find: 'S("止損價","Stop loss")', replace: 'S("止損價' + MARK + '","Stop loss (simulated)")' },
  { id: 'chart-entry-zone', find: 'S("入場區間","Entry zone")', replace: 'S("入場區間' + MARK + '","Entry zone (simulated)")' },
  { id: 'chart-support', find: 'S("參考支撐","Reference support")', replace: 'S("參考支撐' + MARK + '","Reference support (simulated)")' },
  { id: 'chart-resistance', find: 'S("參考阻力","Reference resistance")', replace: 'S("參考阻力' + MARK + '","Reference resistance (simulated)")' },
  { id: 'zone-labels', find: 'breakout:["突破入場區間","Breakout zone"],breakdown:["跌破入場區間","Breakdown zone"],pullback:["回踩入場區間","Pullback zone"],rebound:["反彈入場區間","Rebound zone"]', replace: 'breakout:["突破入場區間' + MARK + '","Breakout zone (simulated)"],breakdown:["跌破入場區間' + MARK + '","Breakdown zone (simulated)"],pullback:["回踩入場區間' + MARK + '","Pullback zone (simulated)"],rebound:["反彈入場區間' + MARK + '","Rebound zone (simulated)"]' },
  { id: 'forecast-card-stop', find: 'n("入場後止損","Stop after entry")', replace: 'n("入場後止損' + MARK + '","Stop after entry (simulated)")' },
  { id: 'setups-intro-open', find: 'className:"setups-intro",children:a?', replace: 'className:"setups-intro",children:[a?' },
  { id: 'setups-intro-warning', find: ',"Long / Short switches the plan being viewed. A triggered plan remains under tracking; it is not a fresh entry signal.")}', replace: ',"Long / Short switches the plan being viewed. A triggered plan remains under tracking; it is not a fresh entry signal.")," ",n("' + WARNING_ZH + '","' + WARNING_EN + '")]}' },
  { id: 'forecast-foot-warning', find: ',"These are reference levels. Take-profit prices are not guaranteed to be reached; the tool does not place orders."),e.context.market==="cn"&&o(', replace: ',"These are reference levels. Take-profit prices are not guaranteed to be reached; the tool does not place orders.")," ",o("' + WARNING_ZH + '","' + WARNING_EN + '"),e.context.market==="cn"&&o(' }
];

const raw = readFileSync(TARGET, 'utf8');
let out = raw;
const report = [];
let applied = 0;
for (const r of RULES) {
  const find = E(r.find);
  const replace = E(r.replace);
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

// 語法驗證：app.js 是 ES module，複製成 .mjs 再 --check
const tmp = mkdtempSync(join(tmpdir(), 'appcheck-'));
const tmpFile = join(tmp, 'app.mjs');
copyFileSync(TARGET, tmpFile);
const chk = spawnSync(process.execPath, ['--check', tmpFile], { encoding: 'utf8' });
try { rmSync(tmp, { recursive: true, force: true }); } catch {}
if (chk.status !== 0) { console.error('\n修補後語法檢查失敗，未寫入檔案：\n' + (chk.stderr || chk.stdout)); process.exit(1); }
writeFileSync(TARGET, out, 'utf8');
console.log('\n已寫入 public/app.js（' + applied + ' 條規則）。');
