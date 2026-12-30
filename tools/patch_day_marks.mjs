#!/usr/bin/env node
/**
 * 主介面圖表（public/app.js）分時週期加上「換日分隔線 + 日期標籤」。
 * ------------------------------------------------------------
 * 背景：public/app.js 是外部預先建置的 minified bundle（repo 內無原始碼）。
 * 主圖表元件 mh 原本只有底部一排等距時間刻度（1 小時顯示「12/28 05:00」），
 * 分時圖看不出哪裡換日。這支腳本用字串層修補注入兩段：
 *   1. 資料層：在宣告區（wn=v?.status; 之後）算出可視範圍內每一個「換日點」
 *      - 只在分時週期（1m/5m/15m/30m/1h/4h）生效，日線以上不畫
 *      - 換日基準優先用主程式自己的市場交易日函式 mt(time, market).date
 *        （台股／美股／港股／陸股／外匯／指數／商品／永續都按自己的交易日換日）；
 *        mt 沒有時區設定的市場（例如加密貨幣）會拋錯，改用瀏覽器本地日期，
 *        與底部刻度 fo() 的顯示時區一致，分隔線才會對齊使用者看到的日期
 *      - 位置取新一天第一根 K 線的左緣：ke(index) - Ct/2
 *      - 標籤格式：可視範圍跨年度用 YYYY/MM/DD，否則 MM/DD
 *      - 標籤去擠：與上一個已標示的換日點距離 < 64px 就不放文字（分隔線照畫）
 *   2. 繪製層：在圖表 SVG 內、既有時間刻度之後插入一個 <g data-testid="chart-day-marks">，
 *      每個換日點一條貫穿繪圖區的細線 +（未擁擠時）日期文字。
 *
 * 不動的部分：既有底部時間刻度、價格軸、成交量／MACD 副圖、任何分析圖層。
 *
 * 每條規則必須唯一命中，否則中止；守衛確保冪等（重跑不重複套用）；
 * 寫入前用 node --check 驗證「修補後」的內容（不是原檔）。
 * 用法：node tools/patch_day_marks.mjs [--dry-run] [目標檔]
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

// bundle 的中文以 \uXXXX 大寫跳脫儲存；本腳本字串全為 ASCII（中文僅出現在 aria-label，經 E() 轉換）。
const esc = (s) => Array.from(s).map(c => (c.charCodeAt(0) > 126 ? '\\u' + c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0') : c)).join('');
const E = esc;

// 注入用識別字（twDm 前綴）；套用前會檢查 bundle 內不得出現，避免蓋掉 minified 短變數。
const IDENTS = ['twDmMarks', 'twDmIntraday', 'twDmPrev', 'twDmLastX', 'twDmFirst', 'twDmLast', 'twDmI', 'twDmC', 'twDmD', 'twDmX', 'twDmShow', 'twDmJ', 'twDmM', 'twDmSpan', 'twDmE', 'twDmDt'];

const COMPUTE =
  'let twDmIntraday=!!(d&&(d.endsWith("m")||d.endsWith("h"))),twDmMarks=[];' +
  'if(twDmIntraday&&Rt>Ut&&_t.length){' +
  'let twDmPrev="",twDmLastX=-1e9,twDmFirst="",twDmLast="";' +
  'for(let twDmI=Ut;twDmI<Rt;twDmI++){' +
  'let twDmC=_t[twDmI];' +
  'if(!twDmC||!Number.isSafeInteger(twDmC.time))continue;' +
  'let twDmD="";' +
  'try{twDmD=mt(twDmC.time,m).date||""}catch(twDmE){twDmD=""}' +
  'if(!twDmD){' +
  'let twDmDt=new Date(twDmC.time*1e3);' +
  'if(!Number.isNaN(twDmDt.getTime()))twDmD=twDmDt.getFullYear()+"-"+String(twDmDt.getMonth()+1).padStart(2,"0")+"-"+String(twDmDt.getDate()).padStart(2,"0")' +
  '}' +
  'if(!twDmD)continue;' +
  'if(!twDmFirst)twDmFirst=twDmD;' +
  'twDmLast=twDmD;' +
  'if(twDmPrev&&twDmD!==twDmPrev){' +
  'let twDmX=ke(twDmI)-Ct/2;' +
  'if(twDmX>=fe&&twDmX<=Ge){' +
  'let twDmShow=twDmX-twDmLastX>=64;' +
  'if(twDmShow)twDmLastX=twDmX;' +
  'twDmMarks.push({key:twDmD+":"+twDmI,x:twDmX,date:twDmD,show:twDmShow,index:twDmI})' +
  '}' +
  '}' +
  'twDmPrev=twDmD' +
  '}' +
  'let twDmSpan=twDmFirst.slice(0,4)!==twDmLast.slice(0,4);' +
  'for(let twDmJ=0;twDmJ<twDmMarks.length;twDmJ++){let twDmM=twDmMarks[twDmJ];twDmM.label=twDmSpan?twDmM.date.replace(/-/g,"/"):twDmM.date.slice(5).replace(/-/g,"/")}' +
  '}';

const JSX =
  'twDmMarks.length>0&&(0,F.jsxs)("g",{"data-testid":"chart-day-marks","aria-label":S("換日分隔線","Day separators"),pointerEvents:"none",children:' +
  'twDmMarks.map(twDmM=>(0,F.jsxs)("g",{"data-date":twDmM.date,"data-index":twDmM.index,children:[' +
  '(0,F.jsx)("line",{x1:twDmM.x,x2:twDmM.x,y1:ye,y2:ye+Z,stroke:"var(--chart-muted)",strokeWidth:"1",opacity:".5"}),' +
  'twDmM.show&&(0,F.jsx)("text",{x:twDmM.x+4,y:ye+12,fill:"var(--chart-muted)",fontSize:"11",children:twDmM.label})' +
  ']},twDmM.key))}),';

const JSX_ANCHOR = 'nt&&Mo>=0&&(0,F.jsxs)("g",{children:[(0,F.jsx)("line",{x1:ke(Mo+.5)';

const RULES = [
  {
    id: 'day-marks-compute',
    guard: 'twDmIntraday',
    find: 'wn=v?.status;',
    replace: 'wn=v?.status;' + COMPUTE,
  },
  {
    id: 'day-marks-render',
    guard: 'chart-day-marks',
    find: JSX_ANCHOR,
    replace: JSX + JSX_ANCHOR,
  },
];

const raw = readFileSync(TARGET, 'utf8');

for (const id of IDENTS) {
  if (raw.includes(id) && !raw.includes(E(RULES[0].guard))) {
    console.error('識別字 ' + id + ' 在 bundle 內已存在，未寫入檔案。');
    process.exit(1);
  }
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
for (const [id, n, st] of report) console.log(String(id).padEnd(22) + ' match=' + n + '  ' + st);

if (applied === 0 && report.every(x => x[2] === 'ALREADY APPLIED')) {
  console.log('\n已套用（所有規則的守衛都在場），不做任何變更。');
  process.exit(0);
}
if (report.some(x => x[2].startsWith('NOT UNIQUE'))) { console.error('\n有規則未唯一命中，未寫入檔案。'); process.exit(1); }
if (report.some(x => x[2] === 'NOT FOUND')) { console.error('\n有規則找不到錨點，未寫入檔案。'); process.exit(1); }
if (DRY) { console.log('\nDRY RUN：未寫入。'); process.exit(0); }

// 語法驗證：把「修補後」的內容寫成 .mjs 再 --check（檢查的是修補後，不是原檔）。
const dir = mkdtempSync(join(tmpdir(), 'tw-patch-day-marks-'));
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