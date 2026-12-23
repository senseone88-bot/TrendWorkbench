// 安裝檔防毒誤報回歸測試
//
// 背景：端點防毒軟體（如 Symantec Endpoint Protection 的 Heur.AdvML 機器學習啟發式掃描）
// 會把「未簽章的自撰安裝執行檔」判為 Heuristic Virus 並刪除，實測連只顯示訊息方塊的
// 6KB .NET 空殼也會被刪除，被複製或解壓出來的未簽章原生執行檔同樣會被刪。
//
// 因此安裝檔改用 Windows Installer（MSI）：
//   1. MSI 本身不是可執行檔，安裝由微軟簽章的 msiexec.exe 執行，不會被 PE 啟發式規則命中；
//   2. 套件內容只有已簽章的 node.exe 與純腳本檔，不含任何自撰執行檔；
//   3. 安裝流程完全由 MSI 表格與 Windows Installer 內建介面完成，不以 powershell.exe 子行程執行安裝。
//
// 這支測試守住上述約束，避免日後改回自撰安裝程式或改回 7-Zip SFX 外殼。
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.env.TW_ROOT || process.cwd();
const out = [];
const check = (name, cond, info = '') => {
  out.push([cond ? 'PASS' : 'FAIL', name, info]);
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (info ? ' | ' + info : ''));
};

const read = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : '');
const wxsPath = join(ROOT, 'installer', 'TrendWorkbench.wxs');
const buildScriptPath = join(ROOT, 'installer', 'build_installer.ps1');
const wxs = read(wxsPath);
const buildScript = read(buildScriptPath);
const launcherPath = join(ROOT, 'launcher.ps1');
const launcher = read(launcherPath);
const legacyList = (launcher.match(/\$legacyPaths\s*=\s*@\(([^)]*)\)/) || [, ''])[1];

// PE 檔是否為 .NET 組件（COM Descriptor 資料目錄非空即為 .NET）
function isDotNetAssembly(path) {
  if (!existsSync(path)) return null;
  const buf = readFileSync(path);
  if (buf.length < 0x40 || buf.readUInt16LE(0) !== 0x5a4d) return null;
  const peOffset = buf.readInt32LE(0x3c);
  if (peOffset < 0 || peOffset + 0x78 > buf.length) return null;
  if (buf.readUInt32LE(peOffset) !== 0x00004550) return null;
  const optOffset = peOffset + 0x18;
  const magic = buf.readUInt16LE(optOffset);
  const dirOffset = optOffset + (magic === 0x20b ? 112 : 96);
  const comRva = buf.readUInt32LE(dirOffset + 14 * 8);
  const comSize = buf.readUInt32LE(dirOffset + 14 * 8 + 4);
  return comRva !== 0 || comSize !== 0;
}

check('MSI 定義檔存在', wxs.length > 0, 'installer/TrendWorkbench.wxs');
check('建置腳本存在', buildScript.length > 0, 'installer/build_installer.ps1');
check('安裝檔改用 Windows Installer 套件', /<Package[\s\S]*Scope="perUser"/.test(wxs) && /<MediaTemplate/.test(wxs));
check('未引入第三方 UI 擴充套件（WixUI），改用 Windows Installer 內建介面',
  !/ui:WixUI|WixUI_|wixext|xmlns:ui/i.test(wxs) && !/WixToolset\.UI/i.test(buildScript));
check('MSI 使用繁體中文字碼頁 950', /Codepage="950"/.test(wxs));
check('MSI 具固定 UpgradeCode 與 ProductCode', /UpgradeCode="\{[0-9A-Fa-f-]+\}"/.test(wxs) && /ProductCode="\$\(ProductCode\)"/.test(wxs));
check('MSI 為每使用者安裝（不需系統管理員權限）', /Scope="perUser"/.test(wxs));
check('MSI 建立桌面與開始功能表捷徑', /DesktopFolder/.test(wxs) && /ProgramMenuFolder/.test(wxs));
check('MSI 清除舊版未簽章安裝器殘留', /RemoveLegacyLauncherExe/.test(wxs) && /RemoveLegacyUninstallerExe/.test(wxs));
check('MSI 清除舊版解除安裝登錄項（避免「已安裝的應用程式」出現重複項目）',
  /RemoveLegacyUninstallEntry/.test(wxs) && /TrendTradingWorkbench/.test(wxs));
check('MSI 明確宣告 runtime 目錄，讓舊版多層殘留有可指向的目錄 ID',
  /Id="RuntimeFolder"/.test(wxs) && /Id="LegacyNestedRuntimeDir"/.test(wxs));
check('MSI 清除舊版留下的多層 runtime\\runtime\\node.exe（約 91MB 重複執行環境）',
  /RemoveLegacyNestedRuntime/.test(wxs) && /RemoveLegacyNestedRuntimeFolder/.test(wxs));
check('MSI 定義檔未出現 powershell.exe', !/powershell\.exe|powershell\s+-/i.test(wxs));
check('MSI 定義檔未引用自撰執行檔（無 Binary／File SourceFile 指向 .exe）', !/SourceFile="[^"]*\.exe"/i.test(wxs));
check('建置腳本改用 WiX 打包', /wix build/.test(buildScript));
check('建置腳本未使用 powershell.exe', !/powershell\.exe|powershell\s+-/i.test(buildScript));
check('建置腳本未使用 7-Zip SFX 外殼', !/-sfx|7z\.sfx|7zCon\.sfx/i.test(buildScript));
check('建置腳本未使用 XOR 混淆載荷', !/TrendWorkbenchPayload2026|^=/m.test(buildScript));
check('建置腳本保留 runtime（node.exe 隨附，離線可裝）', /runtime/.test(buildScript));
check('建置腳本含 35,000,000 bytes 守門', /35000000/.test(buildScript));
check('建置腳本以 SHA1 規則推導 ProductCode（每次建置唯一，避免 1638）',
  /Get-Sha1Guid/.test(buildScript) && /NewGuid\(\)/.test(buildScript));
check('MSI 支援同版本覆蓋安裝（UpgradeCode 固定 + AllowSameVersionUpgrades）',
  /UpgradeCode="\{[0-9A-Fa-f-]+\}"/.test(wxs) && /AllowSameVersionUpgrades="yes"/.test(wxs));
check('建置腳本可不用 msiexec 取得 WiX（NuGet 官方套件優先，避免 msiexec 1603）',
  /api\.nuget\.org\/v3-flatcontainer\/wix/.test(buildScript));
check('舊的 .NET 安裝器原始碼已移除',
  !existsSync(join(ROOT, 'installer', 'Installer.cs')) &&
  !existsSync(join(ROOT, 'installer', 'Launcher.cs')) &&
  !existsSync(join(ROOT, 'installer', 'RuntimeProvisioner.cs')) &&
  !existsSync(join(ROOT, 'installer', 'pack_payload.py')));
check('舊的腳本式安裝器 setup.ps1 已移除', !existsSync(join(ROOT, 'setup.ps1')));
check('啟動腳本存在（捷徑目標）', existsSync(join(ROOT, '啟動.cmd')), '啟動.cmd');
check('啟動腳本清除舊版留下的巢狀重複目錄（public／meme-radar／Licenses／runtime）',
  /Remove-LegacyNestedDirectories/.test(launcher) && /public\\public/.test(legacyList) &&
  /meme-radar\\meme-radar/.test(legacyList) && /Licenses\\Licenses/.test(legacyList) &&
  /runtime\\runtime/.test(legacyList), legacyList.trim());
check('巢狀清除清單不含使用者資料（data／logs 一律不動）', !/data|logs/i.test(legacyList), legacyList.trim());

// 專案根目錄不得殘留未簽章的自撰執行檔（舊 .NET 啟動器／解除安裝器）
const legacyExes = ['啟動.exe', '卸載.exe', 'launcher.exe'];
for (const name of legacyExes) {
  const p = join(ROOT, name);
  check('專案根目錄無未簽章執行檔：' + name, !existsSync(p));
}

// 專案內（排除 runtime／installer/out）不得出現任何 .exe，避免把自撰 PE 帶進安裝包
function collectExes(dir, depth = 0, acc = []) {
  if (depth > 3) return acc;
  let entries = [];
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return acc; }
  for (const e of entries) {
    if (e.name === '.git' || e.name === 'node_modules' || e.name === 'runtime') continue;
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === 'out' || e.name === 'installer') {
        collectExes(full, depth + 1, acc);
        continue;
      }
      collectExes(full, depth + 1, acc);
    } else if (e.name.toLowerCase().endsWith('.exe')) {
      acc.push(full);
    }
  }
  return acc;
}
const strayExes = collectExes(ROOT).filter((p) => !p.includes(join('installer', 'out')));
check('專案內沒有其他 .exe（僅隨附的 runtime/node.exe）', strayExes.length === 0, strayExes.join(', '));

// 已建置的安裝檔（若有）須為有效 MSI（OLE 複合檔）且小於 35MB 守門
const outDir = join(ROOT, 'installer', 'out');
const setups = existsSync(outDir)
  ? readdirSync(outDir).filter((f) => f.toLowerCase().endsWith('.msi')).map((f) => join(outDir, f))
  : [];
for (const setup of setups) {
  const size = statSync(setup).size;
  const head = readFileSync(setup).subarray(0, 4);
  const ole = head[0] === 0xd0 && head[1] === 0xcf && head[2] === 0x11 && head[3] === 0xe0;
  const name = setup.split(/[\\/]/).pop();
  check('安裝檔為 Windows Installer 套件（OLE 複合檔）：' + name, ole);
  check('安裝檔低於 35,000,000 bytes：' + name, size < 35000000, 'size=' + size);
}

const failed = out.filter((r) => r[0] === 'FAIL');
console.log('RESULT ' + (out.length - failed.length) + '/' + out.length + ' passed');
process.exit(failed.length ? 1 : 0);
