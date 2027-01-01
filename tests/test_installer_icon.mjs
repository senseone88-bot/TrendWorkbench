// 安裝檔捷徑圖示回歸測試
//
// 背景：v3.11.12 之前，MSI 建立的桌面與開始功能表捷徑沒有設定 Icon，
// IconLocation 是空的（`,0`），Windows 只能顯示預設的 .cmd 圖示，完全看不出是哪個程式。
//
// 這支測試守住四件事：
//   1. installer\app.ico 本身是有效的多尺寸 ICO（16／24／32／48／64／128／256）；
//   2. MSI 定義檔確實把圖示掛到桌面與開始功能表兩個捷徑上；
//   3. MSI 定義檔設定 ARPPRODUCTICON（解除安裝清單的項目圖示，v3.11.53 實測缺漏）；
//   4. 建置腳本確實把圖示傳進 WiX（缺檔就中止，不會靜默產出無圖示的安裝檔）。
//
// 端到端守門（建出來的 MSI 資料庫裡 Icon 表與 Shortcut.Icon_ 的實際綁定）放在
// .github/workflows/ci.yml 的 installer job，會在建置後直接查 MSI 資料庫確認。
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.env.TW_ROOT || process.cwd();
const out = [];
const check = (name, cond, info = '') => {
  out.push([cond ? 'PASS' : 'FAIL', name, info]);
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (info ? ' | ' + info : ''));
};

const read = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : '');
const iconPath = join(ROOT, 'installer', 'app.ico');
const wxs = read(join(ROOT, 'installer', 'TrendWorkbench.wxs'));
const buildScript = read(join(ROOT, 'installer', 'build_installer.ps1'));

// ---- 1. 圖示檔本身 --------------------------------------------------
// ICO 格式：0..1 保留（須為 0）、2..3 類型（1 = 圖示）、4..5 圖層數，
// 接著每 16 bytes 一筆圖層紀錄：寬、高、色彩數、保留、資料位元組數、資料起點。
// 寬或高為 0 表示 256。
function parseIco(buf) {
  if (buf.length < 6) return null;
  if (buf.readUInt16LE(0) !== 0) return null;
  if (buf.readUInt16LE(2) !== 1) return null;
  const count = buf.readUInt16LE(4);
  if (count === 0) return null;
  const layers = [];
  for (let i = 0; i < count; i++) {
    const off = 6 + i * 16;
    if (off + 16 > buf.length) return null;
    const w = buf[off] === 0 ? 256 : buf[off];
    const h = buf[off + 1] === 0 ? 256 : buf[off + 1];
    const bytes = buf.readUInt32LE(off + 8);
    const dataOff = buf.readUInt32LE(off + 12);
    layers.push({ w, h, bytes, dataOff, intact: dataOff + bytes <= buf.length });
  }
  return layers;
}

check('捷徑圖示檔存在', existsSync(iconPath), 'installer/app.ico');
if (existsSync(iconPath)) {
  const buf = readFileSync(iconPath);
  const layers = parseIco(buf);
  check('捷徑圖示檔為有效 ICO', !!layers, 'size=' + buf.length);
  if (layers) {
    const sizes = layers.map((l) => l.w + 'x' + l.h);
    const want = ['16x16', '24x24', '32x32', '48x48', '64x64', '128x128', '256x256'];
    check('捷徑圖示含 16～256 七種尺寸', want.every((s) => sizes.includes(s)), sizes.join(','));
    check('捷徑圖示每個圖層資料完整', layers.every((l) => l.intact),
      layers.map((l) => l.w + 'x' + l.h + ':' + l.bytes).join(' '));
  }
  check('捷徑圖示非空檔（不是佔位檔）', buf.length > 1024, 'bytes=' + buf.length);
}

// ---- 2. MSI 定義檔把圖示掛到兩個捷徑 --------------------------------
check('MSI 定義檔宣告 Icon 元素', /<Icon\b[^>]*Id="AppIcon"[^>]*\/>/.test(wxs));
check('MSI 定義檔的 Icon 來源為建置腳本傳入的變數',
  /<Icon\b[^>]*SourceFile="\$\(AppIconSource\)"/.test(wxs));

// ---- 2b. 解除安裝清單的項目圖示（ARPPRODUCTICON） --------------------
// 沒有這個 Property，Windows Installer 不會寫 DisplayIcon，「解除安裝或變更程式」
// 裡的項目只會顯示預設圖示（v3.11.53 實測：捷徑有圖示、清單項目沒有）。
check('MSI 定義檔設定 ARPPRODUCTICON 指向 AppIcon',
  /<Property\s+Id="ARPPRODUCTICON"\s+Value="AppIcon"\s*\/>/.test(wxs));
check('ARPPRODUCTICON 指向的 Icon Id 確實存在於定義檔',
  /<Icon\b[^>]*Id="AppIcon"/.test(wxs) && /<Property\s+Id="ARPPRODUCTICON"\s+Value="AppIcon"/.test(wxs));

const shortcuts = [...wxs.matchAll(/<Shortcut\b[\s\S]*?\/>/g)].map((m) => m[0]);
check('MSI 定義檔有兩個捷徑（開始功能表＋桌面）', shortcuts.length >= 2, 'count=' + shortcuts.length);
check('MSI 定義檔的捷徑分別在開始功能表與桌面',
  /<Component\s+Id="StartMenuShortcut"[^>]*Directory="AppMenuFolder"/.test(wxs) &&
  /<Component\s+Id="DesktopShortcut"[^>]*Directory="DesktopFolder"/.test(wxs));
const withIcon = shortcuts.filter((s) => /Icon="AppIcon"/.test(s));
check('兩個捷徑都掛上 Icon="AppIcon"', withIcon.length === shortcuts.length && shortcuts.length > 0,
  'withIcon=' + withIcon.length + '/' + shortcuts.length);
check('兩個捷徑仍指向啟動.cmd（未改變啟動行為）',
  shortcuts.length > 0 && shortcuts.every((s) => /Target="\[INSTALLFOLDER\]啟動\.cmd"/.test(s)));
check('舊版 .NET 安裝器留在開始功能表根目錄的死捷徑有清除元件',
  /RemoveLegacyStartMenuShortcut/.test(wxs));

// ---- 3. 建置腳本確實把圖示傳進 WiX ----------------------------------
check('建置腳本以 installer/app.ico 為圖示來源', /installer\\app\.ico/.test(buildScript));
check('建置腳本在缺少圖示檔時中止建置（比對具體錯誤訊息，不只是關鍵字）',
  /找不到捷徑圖示/.test(buildScript) && /throw/.test(buildScript));
check('建置腳本複製圖示後比對 SHA256（避免暫存圖示被置換）',
  /Get-FileHash/.test(buildScript) && /iconHash/.test(buildScript) && /SHA256/.test(buildScript));
check('建置腳本明示斷言圖示暫存路徑是純 ASCII（WiX 預處理器對中文路徑敏感）',
  /notmatch/.test(buildScript) && /x00/.test(buildScript) && /x7F/.test(buildScript));
check('建置腳本把圖示複製到 ASCII 暫存路徑再傳入（WiX 預處理器對中文路徑敏感）',
  /iconStaged/.test(buildScript) && /iconArg/.test(buildScript) &&
  /AppIconSource=/.test(buildScript));
check('建置腳本以正斜線傳遞圖示路徑', /iconArg\s*=\s*\$iconStaged\.Replace\('\\', '\/'\)/.test(buildScript));
check('圖示只進 MSI 的 Icon 表，不隨程式安裝（installer 目錄排除於 payload 之外）',
  /\$excluded\s*=\s*@\([^)]*'installer'/.test(buildScript));

const failed = out.filter((r) => r[0] === 'FAIL');
console.log('RESULT ' + (out.length - failed.length) + '/' + out.length + ' passed');
process.exit(failed.length ? 1 : 0);
