#!/usr/bin/env node
/**
 * 主介面圖表（public/app.js）右側留出「未來區段」並延伸日期刻度。
 * ------------------------------------------------------------
 * 背景：public/app.js 是外部預先建置的 minified bundle（repo 內無原始碼），
 * 只能做字串層修補。主圖表元件 mh 的可視範圍右緣只留 xo 根的空白，
 * 使用者看不到未來日期。這支腳本注入五段：
 *
 *   1. hooks：在 [be,St]=useState 之後加一個 twFutPct 狀態 + 監聽
 *      window 的 "tw-future-pct" 事件。工具列輸入框（tw-enhance.js）改值時
 *      寫 localStorage["twFuturePct"] 再派事件，圖表就會重新算寬度。
 *      預設 15（%），允收範圍 0–80，超過就退回 15。
 *   2. 根數：xo 之後加 twFutN = round(可視根數 * 百分比 / 100)。
 *   3. 寬度：Ct 的分母加上 twFutN，K 線變窄、右側讓出未來空間。
 *   4. 資料層：算出未來每一根的時間（取最後 24 根時間差的中位數當步長），
 *      並組出未來區段的
 *        - 換日分隔線 + 日期標籤（只在分時週期，與歷史換日標記同一套規則）
 *        - 底部時間刻度（所有週期都畫，沿用主程式自己的 fo() 格式）
 *      未來時間一律往後推，不會回頭覆蓋任何真實 K 線。
 *   5. 繪製層：在圖表 SVG 內、換日標記之後插入 <g data-testid="chart-future">，
 *      內容為未來起點虛線、「未來」字樣、未來刻度、未來換日分隔線。
 *
 * 前置條件：tools/patch_day_marks.mjs 必須已套用（會用到 twDmMarks / twDmIntraday）。
 * 不動的部分：既有底部時間刻度、價格軸、成交量／MACD 副圖、任何分析圖層、
 * 以及 patch_day_marks.mjs 注入的歷史換日標記。
 *
 * 每條規則必須唯一命中，否則中止；守衛確保冪等（重跑不重複套用）；
 * 寫入前用 node --check 驗證「修補後」的內容（不是原檔）。
 * 用法：node tools/patch_future_space.mjs [--dry-run] [目標檔]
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

// bundle 的中文以 \uXXXX 大寫跳脫儲存；本腳本注入的字串經 E() 轉換後才寫入。
const esc = (s) => Array.from(s).map(c => (c.charCodeAt(0) > 126 ? '\\u' + c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0') : c)).join('');
const E = esc;

// 注入用識別字（twFut 前綴）；套用前會檢查 bundle 內不得出現，避免蓋掉 minified 短變數。
const IDENTS = [
  'twFutPct', 'twFutPctSet', 'twFutN', 'twFutMarks', 'twFutTicks', 'twFutTimes',
  'twFutStartX', 'twFutStep', 'twFutBase', 'twFutDts', 'twFutI', 'twFutA', 'twFutB',
  'twFutDate', 'twFutT', 'twFutD', 'twFutDt', 'twFutE', 'twFutPrev', 'twFutBaseYear',
  'twFutLastX', 'twFutK', 'twFutIdx', 'twFutX', 'twFutShow', 'twFutTickN',
  'twFutPrevTickX', 'twFutLastK', 'twFutJ', 'twFutOff', 'twFutM', 'twFutH', 'twFutV', 'twFutRaw',
];

const GUARD = 'twFutPct';
const PREREQ = 'twDmIntraday';

const HOOKS =
  // 注意：localStorage.getItem 沒值時回傳 null，而 Number(null) 是 0，會通過範圍檢查 → 必須先把 null / 空字串轉成 NaN。
  'let [twFutPct,twFutPctSet]=(0,rt.useState)(()=>{try{let twFutRaw=localStorage.getItem("twFuturePct");let twFutV=twFutRaw==null||twFutRaw===""?NaN:Number(twFutRaw);return Number.isFinite(twFutV)&&twFutV>=0&&twFutV<=80?twFutV:15}catch(twFutE){return 15}});' +
  '(0,rt.useEffect)(()=>{let twFutH=twFutEv=>{let twFutV=twFutEv&&twFutEv.detail!=null?Number(twFutEv.detail):NaN;' +
  'if(!Number.isFinite(twFutV)){try{let twFutRaw=localStorage.getItem("twFuturePct");twFutV=twFutRaw==null||twFutRaw===""?NaN:Number(twFutRaw)}catch(twFutE){twFutV=NaN}}' +
  'twFutPctSet(Number.isFinite(twFutV)&&twFutV>=0&&twFutV<=80?twFutV:15)};' +
  'window.addEventListener("tw-future-pct",twFutH);return()=>window.removeEventListener("tw-future-pct",twFutH)},[]);';

const BARS_FIND = 'xo=nt?18:Math.min(6,Math.floor(ra/8))';
const BARS_REPLACE = BARS_FIND + ',twFutN=Math.max(0,Math.round(qt.length*twFutPct/100))';

const WIDTH_FIND = 'Ct=(Ge-fe)/Math.max(qt.length+xo,Math.min(20,ra+xo))';
const WIDTH_REPLACE = 'Ct=(Ge-fe)/Math.max(qt.length+xo+twFutN,Math.min(20,ra+xo+twFutN))';

const COMPUTE =
  'let twFutMarks=[],twFutTicks=[],twFutTimes=[],twFutStartX=fe+(Rt-Ut)*Ct,twFutStep=0,twFutBase=0;' +
  'if(twFutN>0&&_t.length&&Rt>Ut&&Rt<=_t.length&&_t[Rt-1]&&Number.isSafeInteger(_t[Rt-1].time)){' +
  'let twFutDts=[];' +
  'for(let twFutI=Math.max(1,_t.length-24);twFutI<_t.length;twFutI++){' +
  'let twFutA=_t[twFutI-1],twFutB=_t[twFutI];' +
  'if(twFutA&&twFutB&&Number.isSafeInteger(twFutA.time)&&Number.isSafeInteger(twFutB.time)&&twFutB.time>twFutA.time)twFutDts.push(twFutB.time-twFutA.time)' +
  '}' +
  'twFutDts.sort((twFutA,twFutB)=>twFutA-twFutB);' +
  'twFutStep=twFutDts.length?twFutDts[Math.floor(twFutDts.length/2)]:0;' +
  'twFutBase=_t[Rt-1].time;' +
  'if(twFutStep>0){' +
  'let twFutDate=twFutT=>{let twFutD="";try{twFutD=mt(twFutT,m).date||""}catch(twFutE){twFutD=""}' +
  'if(!twFutD){let twFutDt=new Date(twFutT*1e3);' +
  'if(!Number.isNaN(twFutDt.getTime()))twFutD=twFutDt.getFullYear()+"-"+String(twFutDt.getMonth()+1).padStart(2,"0")+"-"+String(twFutDt.getDate()).padStart(2,"0")}' +
  'return twFutD};' +
  'let twFutPrev=twFutDate(twFutBase),twFutBaseYear=twFutPrev.slice(0,4),twFutLastX=twDmMarks.length?twDmMarks[twDmMarks.length-1].x:-1e9;' +
  'for(let twFutK=1;twFutK<=twFutN;twFutK++){' +
  'let twFutT=twFutBase+twFutStep*twFutK,twFutIdx=Rt+twFutK-1,twFutD=twFutDate(twFutT);' +
  'twFutTimes.push(twFutT);' +
  'if(twDmIntraday&&twFutD&&twFutPrev&&twFutD!==twFutPrev){' +
  'let twFutX=ke(twFutIdx)-Ct/2;' +
  'if(twFutX>=fe&&twFutX<=Ge){' +
  'let twFutShow=twFutX-twFutLastX>=64;' +
  'if(twFutShow)twFutLastX=twFutX;' +
  'twFutMarks.push({key:twFutD+":f"+twFutK,x:twFutX,date:twFutD,index:twFutIdx,show:twFutShow,' +
  'label:twFutD.slice(0,4)!==twFutBaseYear?twFutD.replace(/-/g,"/"):twFutD.slice(5).replace(/-/g,"/")})' +
  '}' +
  '}' +
  'if(twFutD)twFutPrev=twFutD' +
  '}' +
  'let twFutW=Ge-twFutStartX;' +
  'let twFutTickN=twFutW>=40?Math.max(1,Math.floor(twFutW/kl)):0;' +
  'let twFutPrevTickX=-1e9;' +
  'if(nu>0&&qt.length>0){let twFutLastK=Ut+Math.floor(qt.length*(w?nu-1+.5:nu-1)/nu);twFutPrevTickX=Math.max(48,ke(twFutLastK))}' +
  'let twFutFallback=null;' +
  'for(let twFutJ=1;twFutJ<=twFutTickN;twFutJ++){' +
  'let twFutOff=Math.min(twFutN-1,Math.floor((twFutJ-.5)*twFutN/twFutTickN));' +
  'let twFutIdx=Rt+twFutOff,twFutX=Math.max(48,ke(twFutIdx));' +
  'if(twFutX>Ge)continue;' +
  'let twFutItem={key:"f"+twFutOff,x:twFutX,time:twFutTimes[twFutOff],label:fo(twFutTimes[twFutOff],!1,d,x)};' +
  'if(twFutX-twFutPrevTickX<60){if(!twFutFallback||twFutX>twFutFallback.x)twFutFallback=twFutItem;continue}' +
  'twFutPrevTickX=twFutX;' +
  'twFutTicks.push(twFutItem)' +
  '}' +
  'if(!twFutTicks.length&&twFutFallback)twFutTicks.push(twFutFallback);' +
  '}' +
  '}';

const COMPUTE_FIND = 'function ru(A=!1){let H=A&&wn==="error";';

const JSX =
  'twFutN>0&&twFutTimes.length>0&&(0,F.jsxs)("g",{"data-testid":"chart-future","aria-label":S("未來區段","Future range"),pointerEvents:"none",children:[' +
  '(0,F.jsx)("line",{"data-testid":"chart-future-start",x1:twFutStartX,x2:twFutStartX,y1:ye,y2:ye+Z,stroke:"var(--chart-muted)",strokeWidth:"1",strokeDasharray:"4 4",opacity:".75"}),' +
  'twFutStartX+4<Ge&&(0,F.jsx)("text",{"data-testid":"chart-future-label",x:twFutStartX+4,y:ye+26,fill:"var(--chart-muted)",fontSize:"11",children:S("未來","Future")}),' +
  'twFutTicks.map(twFutT=>(0,F.jsxs)("g",{"data-testid":"chart-future-tick","data-time":twFutT.time,children:[' +
  '(0,F.jsx)("line",{x1:twFutT.x,x2:twFutT.x,y1:ye,y2:He-28,stroke:"var(--chart-grid)",strokeWidth:".7"}),' +
  '(0,F.jsx)("text",{x:twFutT.x,y:He-9,fill:"var(--chart-muted)",fontSize:"12",textAnchor:"middle",children:twFutT.label})' +
  ']},twFutT.key)),' +
  'twFutMarks.map(twFutM=>(0,F.jsxs)("g",{"data-testid":"chart-future-day-mark","data-date":twFutM.date,"data-index":twFutM.index,children:[' +
  '(0,F.jsx)("line",{x1:twFutM.x,x2:twFutM.x,y1:ye,y2:ye+Z,stroke:"var(--chart-muted)",strokeWidth:"1",opacity:".5"}),' +
  'twFutM.show&&(0,F.jsx)("text",{x:twFutM.x+4,y:ye+12,fill:"var(--chart-muted)",fontSize:"11",children:twFutM.label})' +
  ']},twFutM.key))]}),';

const JSX_ANCHOR = 'nt&&Mo>=0&&(0,F.jsxs)("g",{children:[(0,F.jsx)("line",{x1:ke(Mo+.5)';

const HOOK_FIND = '[be,St]=(0,rt.useState)({width:1e3,height:490});';

const RULES = [
  { id: 'future-hooks', find: HOOK_FIND, replace: HOOK_FIND + HOOKS },
  { id: 'future-bars', find: BARS_FIND, replace: BARS_REPLACE },
  { id: 'future-width', find: WIDTH_FIND, replace: WIDTH_REPLACE },
  { id: 'future-compute', find: COMPUTE_FIND, replace: COMPUTE + COMPUTE_FIND },
  { id: 'future-render', find: JSX_ANCHOR, replace: JSX + JSX_ANCHOR },
];

const raw = readFileSync(TARGET, 'utf8');

// --revert：把五條規則反向套回去，讓 app.js 回到「未套用未來區段」的狀態（改邏輯後重套用）。
if (ARGV.includes('--revert')) {
  if (!raw.includes(E(GUARD))) { console.log('尚未套用（找不到 ' + GUARD + '），無需還原。'); process.exit(0); }
  let back = raw;
  for (const r of [...RULES].reverse()) {
    const from = E(r.replace);
    const to = E(r.find);
    const n = back.split(from).length - 1;
    console.log(String(r.id).padEnd(22) + ' revert match=' + n);
    if (n !== 1) { console.error('還原時規則未唯一命中，未寫入檔案。'); process.exit(1); }
    back = back.replace(from, to);
  }
  if (back.includes(E(GUARD))) { console.error('還原後仍找到守衛 ' + GUARD + '，未寫入檔案。'); process.exit(1); }
  if (DRY) { console.log('\nDRY RUN：未寫入。'); process.exit(0); }
  writeFileSync(TARGET, back, 'utf8');
  console.log('\n已還原 ' + TARGET + '（' + back.length + ' bytes）');
  process.exit(0);
}

if (raw.includes(E(GUARD))) {
  console.log('已套用（找到 ' + GUARD + '），不做任何變更。');
  process.exit(0);
}
if (!raw.includes(E(PREREQ))) {
  console.error('前置條件未滿足：找不到 ' + PREREQ + '，請先套用 tools/patch_day_marks.mjs。未寫入檔案。');
  process.exit(1);
}
for (const id of IDENTS) {
  if (raw.includes(id)) {
    console.error('識別字 ' + id + ' 在 bundle 內已存在，未寫入檔案。');
    process.exit(1);
  }
}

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
for (const [id, n, st] of report) console.log(String(id).padEnd(22) + ' match=' + n + '  ' + st);

if (report.some(x => x[2].startsWith('NOT UNIQUE'))) { console.error('\n有規則未唯一命中，未寫入檔案。'); process.exit(1); }
if (report.some(x => x[2] === 'NOT FOUND')) { console.error('\n有規則找不到錨點，未寫入檔案。'); process.exit(1); }
if (DRY) { console.log('\nDRY RUN：未寫入。'); process.exit(0); }

// 語法驗證：把「修補後」的內容寫成 .mjs 再 --check（檢查的是修補後，不是原檔）。
const dir = mkdtempSync(join(tmpdir(), 'tw-patch-future-space-'));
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
  console.log('\n已寫入 ' + TARGET + '（' + out.length + ' bytes，套用 ' + applied + ' 條規則）');
} finally {
  try { rmSync(dir, { recursive: true, force: true }); } catch {}
}
