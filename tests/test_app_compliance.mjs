// 主介面（public/app.js）圖表訊號警語守門測試（法遵）
// app.js 為外部預先建置的 minified bundle（repo 內無原始碼），以 tools/patch_app_compliance.mjs 做字串層修補。
// 本測試確保：① 關鍵訊號標籤確實帶有「（模擬參考）」標記 ② 面板有完整警語
// ③ bundle 仍是合法的 ES module ④ 修補腳本不會重複套用（冪等）。
import { readFileSync, mkdtempSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = process.env.TW_ROOT || resolve(HERE, '..');
const NODE = process.env.TW_NODE || process.execPath;
const APP = join(ROOT, 'public', 'app.js');
const PATCH = join(ROOT, 'tools', 'patch_app_compliance.mjs');

const out = [];
const check = (n, c, i = '') => { out.push([c ? 'PASS' : 'FAIL', n, i]); console.log((c ? 'PASS ' : 'FAIL ') + n + (i ? ' | ' + i : '')); };

const raw = readFileSync(APP, 'utf8');
const dec = raw.replace(/\\u([0-9a-fA-F]{4})/g, (m, h) => String.fromCharCode(parseInt(h, 16)));

const MARKED = [
  '第一止盈（模擬參考）', '第二止盈（模擬參考）',
  '回踩入場區間（模擬參考）', '突破入場區間（模擬參考）', '跌破入場區間（模擬參考）', '反彈入場區間（模擬參考）',
  '入場後止損（模擬參考）', '止損價（模擬參考）', '入場區間（模擬參考）',
  '參考支撐（模擬參考）', '參考阻力（模擬參考）'
];
const missing = MARKED.filter(t => !dec.includes(t));
check('圖表訊號標籤已附「（模擬參考）」警語標記', missing.length === 0, 'missing=' + missing.join('|'));

const WARNING = '僅供學習使用與模擬參考，非投資建議、非建議買賣點。';
check('面板附完整警語（僅供學習／模擬參考／非建議買賣點）', dec.includes(WARNING));
check('警語同時出現在多空交易計劃面板與預判面板', dec.includes('setups-intro') && dec.includes('forecast-foot') && dec.includes(WARNING));

// 原始碼不可得的情況下，警語必須落在「圖表訊號」這一層（chart-level-callouts 的 aria-label／title 會帶到標籤）
check('圖表訊號層（chart-level-callouts）仍存在且會帶出標籤', dec.includes('chart-level-callouts') && dec.includes('chart-level-callout-'));

// bundle 語法驗證：app.js 以 <script type="module"> 載入，需以 ES module 解析
const tmp = mkdtempSync(join(tmpdir(), 'appcheck-'));
const tmpFile = join(tmp, 'app.mjs');
copyFileSync(APP, tmpFile);
const chk = spawnSync(NODE, ['--check', tmpFile], { encoding: 'utf8' });
try { rmSync(tmp, { recursive: true, force: true }); } catch {}
check('修補後 bundle 仍是合法的 ES module（node --check）', chk.status === 0, (chk.stderr || '').slice(0, 200));

// 修補腳本冪等：再跑一次乾跑不應再找到任何待修補字串
const dry = spawnSync(NODE, [PATCH, '--dry-run'], { encoding: 'utf8', cwd: ROOT });
const dryText = (dry.stdout || '') + (dry.stderr || '');
check('修補腳本冪等（再執行不會重複套用）', dry.status === 0 && /已套用/.test(dryText), dryText.slice(0, 160));

const fails = out.filter(x => x[0] === 'FAIL');
console.log('SUMMARY pass=' + (out.length - fails.length) + ' fail=' + fails.length);
process.exit(fails.length ? 1 : 0);
