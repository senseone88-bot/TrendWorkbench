#!/usr/bin/env node
/**
 * 把獨立圖表（lw-lab）既有的「BTC_DFV 動態底部估值」接進主工作台（public/app.js）。
 * ------------------------------------------------------------
 * 背景：public/app.js 是外部預先建置的 minified bundle（repo 內無原始碼），
 * 主工作台的 K 線圖（function mh）是 React 自畫 SVG：
 *   - 座標映射 ke(index)→x、Te(price)→y 是圖表元件內部閉包
 *   - 圖層開關物件是 g3（父元件 useState 初值），經 props.layers(u) 傳入 mh
 *   - 圖層工具列按鈕清單是字面陣列，onClick 直接切換 Ia/Ar 狀態
 *   - 同價軸折線的既有模板是「突破均價線」(anchoredVwap) 的 <polyline>
 * 這支腳本以字串層修補注入四段：
 *   1. 圖層狀態新增 btcDfv:!1（預設關閉）
 *   2. 圖層工具列新增一顆「BTC_DFV 動態底部估值」按鈕
 *   3. 資料層：在圖表元件 mh 內加 useState/useEffect/useMemo（插在價格軸宣告之前）
 *      - 只在 market==="crypto" 且 symbol 以 BTC 開頭、且圖層開啟時抓 /api/btc-dfv
 *      - 查詢參數與 public/lw-lab.js 的 loadBtcDfv 相同（穩健模型、sigma=0.15、…、from=最早K線time）
 *      - 對齊規則沿用 public/lw-lab-ind.js 的 btcDfvCalc：
 *        每根 K 線取「availableAt <= K 線時間」的最新一筆估值（無前視，第一根不會有估值）
 *      - 失敗、資料為空、非 BTC 標的一律靜默（線不畫，不影響其他圖層）
 *   3b. 價格軸：把估值值併進 pt/de 的 Math.min/Math.max，地板才會落在可見繪圖區
 *      （地板通常遠低於現價，不納進軸會被 SVG 裁掉，使用者看不到線）
 *   4. 繪製：比照 VWAP 的 <polyline> 把 floor 畫到主圖（同價軸、同裁切範圍）
 *
 * 每條規則都必須唯一命中，否則中止；守衛 ensure 冪等（重跑不重複套用）；
 * 寫入前用 node --check 驗證「修補後」內容（不是原檔）。
 * 用法：node tools/patch_btc_dfv.mjs [--dry-run]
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

// bundle 的中文以 \uXXXX 大寫跳脫儲存；本腳本所有 find/replace/guard 都經 E() 轉換，
// 確保比對與產出的字串格式與 bundle 一致。
const esc = (s) => Array.from(s).map(c => (c.charCodeAt(0) > 126 ? '\\u' + c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0') : c)).join('');
const E = esc;

// 資料層（插在圖表元件 mh 的 let 宣告鏈結束之後、JSX return 之前；此時 Ut/Rt/Qs/u/m/f 都在作用域內）。
// 變數一律用 bd 前綴，避免與 minified bundle 的短識別字碰撞（已確認 bd* 在 bundle 內皆為 0 命中）。
const HOOKS =
  'let bdOn=!!(u&&u.btcDfv),bdFrom=Qs&&Qs.length&&Number.isFinite(Number(Qs[0].time))?Math.floor(Number(Qs[0].time)):0;' +
  'let [bdRaw,bdSet]=(0,rt.useState)(null);' +
  '(0,rt.useEffect)(()=>{' +
  'if(!bdOn||m!=="crypto"||!/^BTC/i.test(String(f||""))||!(bdFrom>0)){bdSet(null);return}' +
  'let bdAc=new AbortController;' +
  'fetch("/api/btc-dfv?mode="+encodeURIComponent("穩健模型")+"&sigma=0.15&maxDeduction=10&transferPeriod="+encodeURIComponent("近365天")+"&smoothLength=5&zoneWidth=10&from="+bdFrom,{signal:bdAc.signal})' +
  '.then(bdR=>bdR.ok?bdR.json():null)' +
  '.then(bdJ=>{if(!bdAc.signal.aborted)bdSet(bdJ&&Array.isArray(bdJ.daily)?bdJ:null)})' +
  '.catch(()=>{if(!bdAc.signal.aborted)bdSet(null)});' +
  'return()=>bdAc.abort();' +
  '},[bdOn,m,f,bdFrom]);' +
  'let bdLine=(0,rt.useMemo)(()=>{' +
  'let bdDly=bdRaw&&Array.isArray(bdRaw.daily)?bdRaw.daily:[],bdOut=[],bdPtr=0,bdCur=null;' +
  'if(!bdDly.length||!Qs.length)return bdOut;' +
  'for(let bdI=0;bdI<Qs.length;bdI++){' +
  'let bdT=Qs[bdI]&&Qs[bdI].time;' +
  'while(bdPtr<bdDly.length&&Number(bdDly[bdPtr].availableAt)<=bdT){bdCur=bdDly[bdPtr];bdPtr++}' +
  'if(!bdCur)continue;' +
  'let bdF=Number(bdCur.floor);' +
  'if(!Number.isFinite(bdF)||bdF<=0)continue;' +
  'if(bdI>=Ut&&bdI<Rt)bdOut.push({index:bdI,value:bdF});' +
  '}' +
  'return bdOut;' +
  '},[bdRaw,Qs,Ut,Rt]);' +
  // 估值值陣列：接在下面價格軸的 Math.min/Math.max 裡，圖層關閉時是空陣列、軸完全不變。
  'let bdV=bdLine.map(A=>A.value);';

// 繪製（插在 VWAP <g> 之後、分型圖層之前；ke/Te 已在同一 JSX 內使用）。
// 顏色走 CSS 變數；--chart-btc-dfv 尚未定義時退回既有的 --chart-vwap，線仍可顯示。
const LINE =
  'u.btcDfv&&bdLine.length>0&&(0,F.jsx)("g",{"data-testid":"btc-dfv-line","aria-label":S("BTC_DFV 動態底部估值","BTC_DFV dynamic floor valuation"),stroke:"var(--chart-btc-dfv,var(--chart-vwap))",fill:"none",children:(0,F.jsx)("polyline",{points:bdLine.map(A=>`${ke(A.index)},${Te(A.value)}`).join(" "),strokeWidth:"2",strokeLinejoin:"round"})})';

const RULES = [
  // 1. 圖層狀態：新增 btcDfv（預設關閉）。
  {
    id: 'btc-dfv-layer-state',
    guard: 'setups:!0,btcDfv:!1',
    find: 'g3={anchoredVwap:!1,strokes:!0,segments:!0,centers:!0,signals:!0,scenarios:!1,fractals:!1,setups:!0}',
    replace: 'g3={anchoredVwap:!1,strokes:!0,segments:!0,centers:!0,signals:!0,scenarios:!1,fractals:!1,setups:!0,btcDfv:!1}',
  },
  // 2. 圖層工具列：新增 BTC_DFV 按鈕（沿用同一套 map，onClick 會自動切換 [T]）。
  {
    id: 'btc-dfv-layer-button',
    guard: '["btcDfv","BTC_DFV 動態底部估值"',
    find: '["anchoredVwap","突破均價線","Breakout VWAP"]].map(([T,te,Je])=>',
    replace: '["anchoredVwap","突破均價線","Breakout VWAP"],["btcDfv","BTC_DFV 動態底部估值","BTC_DFV dynamic floor"]].map(([T,te,Je])=>',
  },
  // 3. 資料層：抓取 + 對齊 + 衍生折線點。
  //    插入點在「價格軸宣告」之前（同一個 let 鏈的 Ta 之前）：此時 Qs/Ut/Rt 已宣告，
  //    但 pt/de 還沒算。理由是 pt/de 宣告之後有幾處在 render 早期就急切讀取它們
  //    （畫線幾何的 minPrice/maxPrice、十字線價格反算），晚一點才改軸會讓那些值不一致。
  {
    id: 'btc-dfv-data-layer',
    guard: 'bdRaw,bdSet',
    find: ',Ta=oA(!!u.anchoredVwap,Qs,',
    replace: ';' + HOOKS + 'let Ta=oA(!!u.anchoredVwap,Qs,',
  },
  // 3b. 價格軸納入估值：圖層開啟且有估值時，軸的下緣跟著往下延伸到地板價。
  //     與獨立圖表（lw-lab）的行為一致——那邊是 lightweight-charts 自動把同價軸的線一起納入刻度。
  {
    id: 'btc-dfv-price-axis',
    guard: '...Zs,...bdV)',
    find: 'pt=Math.min(...qt.map(A=>A.low),...Ai,...ia,...Zs),de=Math.max(...qt.map(A=>A.high),...Ai,...ia,...Zs)',
    replace: 'pt=Math.min(...qt.map(A=>A.low),...Ai,...ia,...Zs,...bdV),de=Math.max(...qt.map(A=>A.high),...Ai,...ia,...Zs,...bdV)',
  },
  // 4. 繪製：floor 實線（同價軸）。
  {
    id: 'btc-dfv-floor-line',
    guard: 'btc-dfv-line',
    find: 'fill:"var(--chart-vwap)"})]}),u.fractals&&c?.fractals.filter(A=>A.index>=Ut&&A.index<Rt)',
    replace: 'fill:"var(--chart-vwap)"})]}),' + LINE + ',u.fractals&&c?.fractals.filter(A=>A.index>=Ut&&A.index<Rt)',
  },
];

const raw = readFileSync(TARGET, 'utf8');
let out = raw;
const report = [];
let applied = 0;
for (const r of RULES) {
  // 冪等：守衛已存在（含轉義後字面）→ 視為已套用，不重複套用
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
for (const [id, n, st] of report) console.log(String(id).padEnd(24) + ' match=' + n + '  ' + st);

if (applied === 0 && report.every(x => x[2] === 'ALREADY APPLIED')) {
  console.log('\n已套用（所有規則的守衛都在場），不做任何變更。');
  process.exit(0);
}
const notUnique = report.filter(x => x[2].startsWith('NOT UNIQUE'));
if (notUnique.length) { console.error('\n有規則未唯一命中，未寫入檔案。'); process.exit(1); }
const notFound = report.filter(x => x[2] === 'NOT FOUND');
if (notFound.length) { console.error('\n有規則找不到錨點，未寫入檔案：' + notFound.map(x => x[0]).join(', ')); process.exit(1); }
if (DRY) { console.log('\nDRY RUN：未寫入。'); process.exit(0); }

// 語法驗證：把「修補後」的內容寫成 .mjs 再 --check（檢查的是修補結果，不是原檔）
const tmp = mkdtempSync(join(tmpdir(), 'appcheck-'));
const tmpFile = join(tmp, 'app.mjs');
writeFileSync(tmpFile, out, 'utf8');
const chk = spawnSync(process.execPath, ['--check', tmpFile], { encoding: 'utf8' });
try { rmSync(tmp, { recursive: true, force: true }); } catch {}
if (chk.status !== 0) { console.error('\n修補後語法檢查失敗，未寫入檔案：\n' + (chk.stderr || chk.stdout)); process.exit(1); }
writeFileSync(TARGET, out, 'utf8');
console.log('\n已寫入 public/app.js（' + applied + ' 條規則）。字節數：' + Buffer.byteLength(out, 'utf8'));
