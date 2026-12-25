#!/usr/bin/env node
/**
 * 把「完整加密清單」接進主介面的「常用標的」。
 * ------------------------------------------------------------
 * 背景：public/app.js 是外部預先建置的 minified bundle（repo 內無原始碼），
 * 主介面的「常用標的」有兩處，都吃同一份前端靜態陣列 er：
 *   1. 側欄「常用標的 / Popular」分頁：er.filter(T=>T.market===l)
 *   2. 搜尋視窗查詢字串為空時的「常用標的 / Popular」區塊：er.filter(un=>xt==="all"||un.market===xt)
 * 而 er 裡的加密貨幣只有 6 檔（BTCUSDT/ETHUSDT/SOLUSDT/BNBUSDT/XRPUSDT/DOGEUSDT）。
 *
 * 這支腳本在 bundle 裡加一個狀態與一次性的抓取，把伺服器既有的完整加密清單端點
 * （/api/symbols?market=crypto → Binance USDT 現貨掛牌清單，24 小時快取）接進來：
 *   - 熱門幣排前面（依市值常見名次），其餘依代碼排序
 *   - 名稱取常用英文名（沒有對應就用底幣代碼）
 *   - 抓不到或清單為空時自動退回原本的靜態 6 檔，不會變成空白清單
 *
 * 每條規則都必須唯一命中，否則中止；寫入前先做語法檢查（node --check）。
 * 用法：node tools/patch_crypto_popular.mjs [--dry-run]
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

// bundle 的中文以 \uXXXX 大寫跳脫儲存；本腳本的字串全為 ASCII，esc 僅保留一致性。
const esc = (s) => Array.from(s).map(c => (c.charCodeAt(0) > 126 ? '\\u' + c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0') : c)).join('');
const E = esc;

// 熱門幣排序（依市值常見名次）；清單其餘部分依代碼排序。
const POPULAR_ORDER = [
  'BTC', 'ETH', 'BNB', 'SOL', 'XRP', 'DOGE', 'ADA', 'AVAX', 'LINK', 'SUI', 'LTC', 'DOT',
  'TRX', 'TON', 'PEPE', 'SHIB', 'NEAR', 'APT', 'ARB', 'OP', 'INJ', 'FIL', 'ATOM', 'ETC',
  'HBAR', 'ICP', 'WIF', 'BONK', 'SEI', 'TIA', 'RENDER', 'STX', 'IMX', 'LDO', 'GRT',
  'AAVE', 'UNI', 'CRV', 'MKR', 'SNX', 'COMP', 'SAND', 'MANA', 'AXS', 'GALA', 'FTM', 'DYDX', 'ENS',
];
// 常用英文名（沒有對應就顯示底幣代碼）。
const POPULAR_NAMES = {
  BTC: 'Bitcoin', ETH: 'Ethereum', BNB: 'BNB', SOL: 'Solana', XRP: 'XRP', DOGE: 'Dogecoin',
  ADA: 'Cardano', AVAX: 'Avalanche', LINK: 'Chainlink', SUI: 'Sui', LTC: 'Litecoin', DOT: 'Polkadot',
  TRX: 'TRON', TON: 'Toncoin', PEPE: 'Pepe', SHIB: 'Shiba Inu', NEAR: 'NEAR Protocol', APT: 'Aptos',
  ARB: 'Arbitrum', OP: 'Optimism', INJ: 'Injective', FIL: 'Filecoin', ATOM: 'Cosmos',
  ETC: 'Ethereum Classic', HBAR: 'Hedera', ICP: 'Internet Computer', WIF: 'dogwifhat', BONK: 'Bonk',
  SEI: 'Sei', TIA: 'Celestia', RENDER: 'Render', STX: 'Stacks', IMX: 'Immutable', LDO: 'Lido DAO',
  GRT: 'The Graph', AAVE: 'Aave', UNI: 'Uniswap', CRV: 'Curve DAO', MKR: 'Maker', SNX: 'Synthetix',
  COMP: 'Compound', SAND: 'The Sandbox', MANA: 'Decentraland', AXS: 'Axie Infinity', GALA: 'Gala',
  FTM: 'Fantom', DYDX: 'dYdX', ENS: 'Ethereum Name Service',
};

const EFFECT =
  '(0,Q.useEffect)(()=>{let pxAc=new AbortController,pxOd=' + JSON.stringify(POPULAR_ORDER) +
  ',pxCn=' + JSON.stringify(POPULAR_NAMES) +
  ';fetch("/api/symbols?market=crypto",{signal:pxAc.signal}).then(pxR=>pxR.ok?pxR.json():null).then(pxJ=>{' +
  'if(!pxJ||!Array.isArray(pxJ.symbols)||!pxJ.symbols.length)return;' +
  'let pxRows=pxJ.symbols.map(pxX=>{let pxSy=String(pxX.symbol||"").toUpperCase(),pxBs=pxSy.replace(/USDT$/,"");' +
  'return{id:"crypto:"+pxSy,symbol:pxSy,name:pxCn[pxBs]||pxBs||pxSy,market:"crypto",exchange:pxX.exchange||"Binance",currency:"USDT"}});' +
  'pxRows.sort((pxA,pxB)=>{let pxI=pxOd.indexOf(pxA.symbol.replace(/USDT$/,"")),pxK=pxOd.indexOf(pxB.symbol.replace(/USDT$/,""));' +
  'return(pxI<0?999:pxI)-(pxK<0?999:pxK)||pxA.symbol.localeCompare(pxB.symbol)}),cpxSet(pxRows)}).catch(()=>{});' +
  'return()=>pxAc.abort()},[]);';

const RULES = [
  // 1. 元件狀態：完整加密清單（cpx）與其 setter。
  {
    id: 'crypto-popular-state',
    guard: 'cpx,cpxSet',
    find: '[Sa,Ma]=(0,Q.useState)([]),',
    replace: '[Sa,Ma]=(0,Q.useState)([]),[cpx,cpxSet]=(0,Q.useState)([]),',
  },
  // 2. 一次性抓取完整加密清單（熱門幣排前面）。
  {
    id: 'crypto-popular-fetch',
    guard: 'cpxSet(pxRows)',
    find: '(0,Q.useEffect)(()=>{let T=window.setInterval(()=>C(Date.now()),1e4);return()=>clearInterval(T)},[]);',
    replace: '(0,Q.useEffect)(()=>{let T=window.setInterval(()=>C(Date.now()),1e4);return()=>clearInterval(T)},[]);' + EFFECT,
  },
  // 3. 側欄「常用標的」：加密市場改用完整清單。
  {
    id: 'crypto-popular-sidebar',
    find: 'Cl=Re==="favorites"?Ie:er.filter(T=>T.market===l);',
    replace: 'Cl=Re==="favorites"?Ie:l==="crypto"&&cpx.length?cpx:er.filter(T=>T.market===l);',
  },
  // 4. 搜尋視窗空查詢時的「常用標的」：加密市場改用完整清單。
  {
    id: 'crypto-popular-search',
    find: 'if(!te){Ma(er.filter(un=>xt==="all"||un.market===xt)),js(!1);return}',
    replace: 'if(!te){Ma(xt==="crypto"&&cpx.length?cpx:er.filter(un=>xt==="all"||un.market===xt)),js(!1);return}',
  },
];

const raw = readFileSync(TARGET, 'utf8');
let out = raw;
const report = [];
let applied = 0;
for (const r of RULES) {
  // 冪等：已套用過的規則不重複套用（例如抓取邏輯只會附加一次）
  if (r.guard && out.includes(r.guard)) { report.push([r.id, 0, 'ALREADY APPLIED']); continue; }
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

if (applied === 0 && report.every(x => x[2] === 'NOT FOUND' || x[2] === 'ALREADY APPLIED')) {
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
