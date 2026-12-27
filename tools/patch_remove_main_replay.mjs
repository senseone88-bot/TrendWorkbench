// tools/patch_remove_main_replay.mjs
// 移除主介面（index.html / app.js）的「歷史回放」工具列。
// 回放游標狀態只會由這條工具列的按鈕／滑桿寫入，移除元素後 nt 永遠為 null，
// 其餘 replay 分支（狀態標籤、面板說明、匯出檔名）全部不會被觸發。
// 特性：每條規則唯一命中、寫入前先 node --check、重跑冪等。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';

const root = path.resolve(process.argv[2] ?? process.cwd());
const file = path.join(root, 'public', 'app.js');

const START = '(0,M.jsxs)("div",{className:"replay-toolbar",children:[';
const END = 'children:a("\\u56DE\\u5230\\u6700\\u65B0","Latest")})]})';

const raw = fs.readFileSync(file);
const hasBom = raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf;
const src = raw.toString('utf8');

const count = (hay, needle) => hay.split(needle).length - 1;
const startHits = count(src, START);
const endHits = count(src, END);

if (startHits === 0 && endHits === 0) {
  console.log(JSON.stringify({ status: 'already-patched', file, bytes: raw.length }, null, 2));
  process.exit(0);
}
if (startHits !== 1 || endHits !== 1) {
  console.error(JSON.stringify({ status: 'anchor-not-unique', startHits, endHits }, null, 2));
  process.exit(1);
}

const i = src.indexOf(START);
const j = src.indexOf(END);
if (j < i) {
  console.error(JSON.stringify({ status: 'anchor-order-broken', i, j }, null, 2));
  process.exit(1);
}

let cutStart = i;
let cutEnd = j + END.length;
// 移除後面的分隔逗號（若無則移除前面的），保持 children 陣列語法正確
if (src[cutEnd] === ',') {
  cutEnd += 1;
} else if (src[cutStart - 1] === ',') {
  cutStart -= 1;
} else {
  console.error(JSON.stringify({ status: 'separator-not-found' }, null, 2));
  process.exit(1);
}

const removed = src.slice(cutStart, cutEnd);
if (removed.includes('data-source')) {
  console.error(JSON.stringify({ status: 'cut-too-wide' }, null, 2));
  process.exit(1);
}

const out = src.slice(0, cutStart) + src.slice(cutEnd);

// 寫入前語法檢查（以 .mjs 暫存副本檢查，避免 CJS/ESM 判定差異）
const tmp = path.join(os.tmpdir(), `tw-app-check-${process.pid}.mjs`);
fs.writeFileSync(tmp, out, 'utf8');
try {
  execFileSync(process.execPath, ['--check', tmp], { stdio: 'pipe' });
} catch (err) {
  console.error(JSON.stringify({ status: 'syntax-check-failed', detail: String(err.stderr ?? err) }, null, 2));
  process.exit(1);
} finally {
  fs.rmSync(tmp, { force: true });
}

if (count(out, START) !== 0 || count(out, 'replay-toolbar') !== 0) {
  console.error(JSON.stringify({ status: 'residual-anchor' }, null, 2));
  process.exit(1);
}

const outBuf = hasBom ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(out, 'utf8')]) : Buffer.from(out, 'utf8');
fs.writeFileSync(file, outBuf);

console.log(JSON.stringify({
  status: 'patched',
  file,
  bytesBefore: raw.length,
  bytesAfter: outBuf.length,
  removedBytes: raw.length - outBuf.length,
  removedChars: removed.length,
  removedHead: removed.slice(0, 120),
  removedTail: removed.slice(-120),
  bomPreserved: hasBom,
}, null, 2));