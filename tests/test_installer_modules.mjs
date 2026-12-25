// tests/test_installer_modules.mjs：安裝包必須包含 server.mjs 依賴的每一個本機模組
// 背景：安裝檔是「複製專案根目錄全部內容、排除一份清單」。若日後新增一個模組卻漏打包，
// 安裝版會在 import 時直接起不來——這是整型安裝才會暴露、從 repo 跑卻看不出來的缺陷。
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.env.TW_ROOT || process.cwd();
const out = [];
const check = (name, ok, info = '') => {
  out.push([ok ? 'PASS' : 'FAIL', name, info]);
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (info ? ' | ' + info : ''));
};

try {
  const serverSrc = readFileSync(join(ROOT, 'server.mjs'), 'utf8');
  // server.mjs 的所有本機靜態與動態 import
  const staticImports = [...serverSrc.matchAll(/from\s+'(\.\/[A-Za-z0-9._-]+\.mjs)'/g)].map((m) => m[1]);
  const dynamicImports = [...serverSrc.matchAll(/import\('(\.\/[A-Za-z0-9._-]+\.mjs)'\)/g)].map((m) => m[1]);
  const modules = [...new Set([...staticImports, ...dynamicImports])];
  check('server.mjs 有本機模組相依', modules.length >= 8, 'n=' + modules.length + ' ' + modules.join(','));

  // 這些檔案都必須真的存在
  const missing = modules.filter((name) => !existsSync(join(ROOT, name)));
  check('server.mjs 依賴的本機模組都存在', missing.length === 0, missing.join(','));

  // 解析安裝腳本的排除清單
  const ps1 = readFileSync(join(ROOT, 'installer', 'build_installer.ps1'), 'utf8');
  const fileMatch = ps1.match(/\$excludedFiles\s*=\s*@\(([^)]*)\)/);
  const dirMatch = ps1.match(/\$excluded\s*=\s*@\(([^)]*)\)/);
  const excludedFiles = fileMatch ? [...fileMatch[1].matchAll(/'([^']+)'/g)].map((x) => x[1]) : [];
  const excludedDirs = dirMatch ? [...dirMatch[1].matchAll(/'([^']+)'/g)].map((x) => x[1]) : [];
  check('能解析安裝腳本的排除清單', excludedFiles.length > 0 && excludedDirs.length > 0,
    'files=' + excludedFiles.length + ' dirs=' + excludedDirs.length);

  // 被排除的檔案／目錄不得剛好是 server.mjs 的相依
  const wronglyExcluded = modules.filter((name) => {
    const base = name.split('/').pop();
    return excludedFiles.includes(base) || excludedDirs.includes(name.split('/')[0]);
  });
  check('server.mjs 的相依未被排除清單誤傷', wronglyExcluded.length === 0, wronglyExcluded.join(','));

  // 模擬 staging 複製：確認相依模組都會進入安裝包
  const staged = [];
  for (const name of modules) {
    const base = name.split('/').pop();
    const dir = name.split('/')[0];
    if (excludedFiles.includes(base) || excludedDirs.includes(dir)) continue;
    staged.push(base);
  }
  check('所有相依模組都會進入安裝包', staged.length === modules.length,
    'staged=' + staged.length + '/' + modules.length);

  // 開發用文件不應被打包（README／FEATURES／規格文件）
  const devDocs = ['README.md', 'FEATURES.md', '收費版合規調整方案.md', '雲端功能實作規格.md'];
  const leaked = devDocs.filter((d) => !excludedFiles.includes(d));
  check('開發用文件已排除、不會進入安裝包', leaked.length === 0, leaked.join(','));

  // 新增的雲端模組必須在包內
  check('cloud-client.mjs 會進入安裝包', staged.includes('cloud-client.mjs'), staged.join(','));

  // 一鍵更新需要的檔案也要一起打包：少了任何一個，升級流程就會壞掉
  // （update-helper.ps1 沒有就裝不了、public/update.js 沒有就沒有更新按鈕）。
  const updateFiles = ['update-helper.ps1', 'updater.mjs', 'public/update.js', 'public/update.css'];
  const missingUpdate = updateFiles.filter((f) => {
    const base = f.split('/').pop();
    const dir = f.split('/')[0];
    if (excludedFiles.includes(base) || excludedDirs.includes(dir)) return true;
    return !existsSync(join(ROOT, f));
  });
  check('更新機制需要的檔案都會進入安裝包', missingUpdate.length === 0, missingUpdate.join(','));
} catch (error) {
  console.log('TEST ERROR', error && (error.stack || error));
  out.push(['FAIL', 'exception', String(error)]);
}

const fails = out.filter((x) => x[0] === 'FAIL');
console.log('SUMMARY pass=' + (out.length - fails.length) + ' fail=' + fails.length);
process.exit(fails.length ? 1 : 0);
