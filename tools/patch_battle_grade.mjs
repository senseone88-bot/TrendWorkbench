#!/usr/bin/env node
// tools/patch_battle_grade.mjs
// 在「多空之戰」對話框的「{週期} · K線依據」三列（本週期預判／MACD／更大週期）加入五級方向評級。
// public/app.js 是外部預先建置的 minified bundle，只能做字串層修補：
//   每條規則必須唯一命中、寫入前先 node --check、重跑需回報 already-patched（冪等）。
//
// 評級規則（twRate5）：以「本列方向」對上「其餘兩列方向」比對
//   ・自身為 long/short 且其餘兩列同向、無反向 → 強（strong-long / strong-short）
//   ・自身為 long/short 且 MACD 動能 strengthening、至少一列同向、無反向 → 強（僅 MACD 列）
//   ・自身為 long/short 但其餘皆反向 → 中性（分歧，不硬給方向）
//   ・其餘 → 偏（long / short）
//   ・自身為 neutral → 中性；自身無資料 → 暫無資料
// 不捏造訊號：更大週期沒有強度欄位，只有在與另兩列同向時才會升級為「強」。
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// 可選：node tools/patch_battle_grade.mjs <目標檔>（預設 public/app.js），方便對基準檔重放驗證。
const TARGET = process.argv[2] ? resolve(process.argv[2]) : join(ROOT, 'public', 'app.js');

// app.js 內的中文一律以 \uXXXX 跳脫存在 → 新插入的中文同樣轉成跳脫序列。
const esc = (s) => s.replace(/[^\x20-\x7E]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0'));

const E1 = 'n!=="unavailable"&&l?.status==="ready"?l.direction:void 0';
const E2 = 'N?.macd.status==="ready"?N.macd.direction:void 0';
const E3 = 'N?.higher.status==="ready"?N.higher.direction:void 0';

const RULES = [
  {
    name: 'row1-forecast',
    find: 'h("\\u672C\\u9031\\u671F\\u9810\\u5224","Timeframe outlook"),' + E1 + ']',
    repl: 'h("\\u672C\\u9031\\u671F\\u9810\\u5224","Timeframe outlook"),' + E1 + ',twRate5(' + E1 + ',[' + E2 + ',' + E3 + '])]',
  },
  {
    name: 'row2-macd',
    find: '["MACD",' + E2 + ']',
    repl: '["MACD",' + E2 + ',twRate5(' + E2 + ',[' + E1 + ',' + E3 + '],N?.macd?.momentum)]',
  },
  {
    name: 'row3-higher',
    find: 'h("\\u66F4\\u5927\\u9031\\u671F","Higher timeframe")+(N?.higher.interval?" \\xB7 "+N.higher.interval:""),' + E3 + ']',
    repl: 'h("\\u66F4\\u5927\\u9031\\u671F","Higher timeframe")+(N?.higher.interval?" \\xB7 "+N.higher.interval:""),' + E3 + ',twRate5(' + E3 + ',[' + E1 + ',' + E2 + '])]',
  },
  {
    name: 'render-grade',
    find: '.map(([V,be])=>(0,q.jsxs)("div",{children:[(0,q.jsx)("span",{children:V}),(0,q.jsx)("b",{className:be==="long"?"battle-buy":be==="short"?"battle-sell":"",children:Be(be)})]},V))',
    repl:
      '.map(([V,be,rt])=>(0,q.jsxs)("div",{children:[(0,q.jsx)("span",{children:V}),(0,q.jsx)("b",{className:be==="long"?"battle-buy":be==="short"?"battle-sell":"",children:Be(be)}),' +
      '(0,q.jsx)("span",{className:"battle-grade-label",children:h("' + esc('方向評級') + '","Direction rating")}),' +
      '(0,q.jsx)("b",{className:"battle-grade battle-grade-"+(rt||"none"),children:' +
      'rt==="strong-long"?h("' + esc('強多') + '","Strong bullish")' +
      ':rt==="long"?h("' + esc('偏多') + '","Bullish")' +
      ':rt==="strong-short"?h("' + esc('強空') + '","Strong bearish")' +
      ':rt==="short"?h("' + esc('偏空') + '","Bearish")' +
      ':rt==="neutral"?h("' + esc('中性') + '","Neutral")' +
      ':h("' + esc('暫無資料') + '","Unavailable")})]},V))',
  },
  {
    name: 'grade-note',
    // 警語註記放在 battle-structure 區塊內、緊接三列之下（不可變成 battle-body 的兄弟節點）。
    find: '},V))})]}),(0,q.jsx)(zh,{market:e,interval:a,forecast:l,mode:n,flowSide:j})',
    repl:
      '},V))}),(0,q.jsx)("p",{className:"battle-grade-note",children:h("' +
      esc('方向評級：比對本列方向與其餘兩列，三列同向記為「強」、僅部分同向記為「偏」、方向相反記為「中性」。僅供學習使用與模擬參考，非投資建議、非建議買賣點。') +
      '","Direction rating compares each row with the other two: all aligned is strong, partly aligned is mild, conflicting is neutral. For learning and simulation only; not investment advice and not a buy or sell recommendation.")})]}),' +
      '(0,q.jsx)(zh,{market:e,interval:a,forecast:l,mode:n,flowSide:j})',
  },
  {
    name: 'helper',
    find: 'function $A({market:e,symbol:t,interval:a,mode:n,',
    repl:
      'function twRate5(V,C,m){if(V!=="long"&&V!=="short")return V==="neutral"?"neutral":null;' +
      'var g=0,b=0;for(var i=0;i<C.length;i++){var x=C[i];if(x==="long"||x==="short"){if(x===V)g++;else b++;}}' +
      'if(b>0&&g===0)return"neutral";' +
      'var s=(g>=2&&b===0)||(m==="strengthening"&&g>=1&&b===0);' +
      'return s?(V==="long"?"strong-long":"strong-short"):(V==="long"?"long":"short")}' +
      'try{window.__twRate5=twRate5}catch(e){}' +
      'function $A({market:e,symbol:t,interval:a,mode:n,',
  },
];

const src = readFileSync(TARGET, 'utf8');
if (src.includes('twRate5')) {
  console.log('already-patched');
  process.exit(0);
}

let out = src;
for (const r of RULES) {
  const hits = out.split(r.find).length - 1;
  if (hits !== 1) {
    console.error('ABORT: 規則 ' + r.name + ' 命中 ' + hits + ' 次（必須剛好 1 次）');
    process.exit(1);
  }
  out = out.replace(r.find, () => r.repl);
}

// 寫入前語法檢查（app.js 是 ES module → 用 .mjs 暫存檔檢查）
const dir = mkdtempSync(join(tmpdir(), 'tw-grade-'));
const tmp = join(dir, 'check.mjs');
writeFileSync(tmp, out, 'utf8');
try {
  execFileSync(process.execPath, ['--check', tmp], { stdio: 'pipe' });
} catch (e) {
  console.error('ABORT: node --check 失敗\n' + (e.stderr ? e.stderr.toString() : String(e)));
  rmSync(dir, { recursive: true, force: true });
  process.exit(1);
}
rmSync(dir, { recursive: true, force: true });

writeFileSync(TARGET, out, 'utf8');
console.log('patched bytes ' + Buffer.byteLength(src) + ' -> ' + Buffer.byteLength(out));