// updater.mjs：一鍵更新機制（比照 KCODE 智圖的 updater，來源改為 GitHub Releases）
//
// 為什麼需要：程式裝好之後就停在那一版，使用者不會自己去看發布頁。
// 這裡提供「檢查 → 下載 → SHA-256 驗證 → 靜默安裝 → 自動重啟」一條龍。
//
// 安全設計（與智圖一致，且每一條都對應一個可測的失敗模式）：
//  1. 下載網址限 https 且主機須在白名單內（github.com 與 githubusercontent.com 網域），
//     避免被導向任意網址執行。
//  2. 下載後一定要比對檔案大小與 SHA-256；不符就刪檔中止，絕不執行。
//  3. 檔名去掉開頭的點，並斷言路徑仍在更新資料夾內（路徑穿越的最後一道防線）。
//  4. 安裝前再驗一次 SHA-256，避免檔案在等待期間被替換。
//  5. 只接受帶 x-mcode-update 標頭的本機 UI 請求（跨站頁面過不了 CORS 預檢）。
//  6. 開發模式（沒有 build-info.json）或明確停用時不提供更新。
//
// 版本比較用「數字」而非字串：字串比較會把 3.11.9 誤判為大於 3.11.24。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const DEFAULT_REPO = process.env.TREND_UPDATE_REPO || 'senseone88-bot/TrendWorkbench';
const ALLOWED_HOSTS = ['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com'];
const ALLOWED_SUFFIXES = ['.githubusercontent.com'];
const DEFAULT_TIMEOUT_MS = 15000;

/** 版本字串 → 數字陣列；不合法回 null。 */
export function versionParts(value) {
  const m = /^v?(\d+(?:\.\d+)*)$/.exec(String(value || '').trim());
  if (!m) return null;
  return m[1].split('.').map((n) => Number(n));
}

/** 數字版比較：回 1（a 較新）、-1（b 較新）、0（相同）。 */
export function compareVersions(a, b) {
  const pa = versionParts(a);
  const pb = versionParts(b);
  if (!pa || !pb) return 0;
  const n = Math.max(pa.length, pb.length);
  for (let i = 0; i < n; i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

/** 下載網址是否在允許清單內（只允許 https）。 */
export function isAllowedDownloadUrl(raw) {
  let u;
  try {
    u = new URL(String(raw || ''));
  } catch (e) {
    return false;
  }
  if (u.protocol !== 'https:') return false;
  const host = u.hostname.toLowerCase();
  return ALLOWED_HOSTS.indexOf(host) >= 0 || ALLOWED_SUFFIXES.some((s) => host.endsWith(s));
}

/** 把上游回報的檔名轉成安全檔名（去開頭的點，避免跳出路徑）。 */
export function safeFileName(name) {
  const base = String(name || 'TrendWorkbench-Setup-x64.msi').replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '');
  return base.slice(0, 120) || 'TrendWorkbench-Setup-x64.msi';
}

/** 由 GitHub 的 asset digest 欄位取出 SHA-256（格式 sha256:<64 hex>）。 */
export function sha256FromDigest(digest) {
  const m = /^sha256:([0-9a-f]{64})$/.exec(String(digest || '').trim().toLowerCase());
  return m ? m[1] : '';
}

export function sha256File(file) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(file));
  return hash.digest('hex');
}

/**
 * 建立更新引擎。
 * fetchImpl / now / timeoutMs 可注入，讓測試完全離線。
 */
export function createUpdater({
  dataDir,
  appRoot,
  fetchImpl,
  now = () => new Date().toISOString(),
  timeoutMs = DEFAULT_TIMEOUT_MS,
  repo = DEFAULT_REPO,
  disabled = false,
  spawnImpl = spawn,
} = {}) {
  const updateDir = path.resolve(dataDir || path.join(process.cwd(), 'data'), 'updates');
  const resultFile = path.join(updateDir, 'update-result.json');
  const state = {
    status: 'idle',
    receivedBytes: 0,
    totalBytes: 0,
    fileName: '',
    filePath: '',
    sha256: '',
    sizeBytes: 0,
    version: '',
    error: '',
    message: '',
    startedAt: '',
    finishedAt: '',
  };

  const doFetch = fetchImpl || ((...args) => fetch(...args));

  function currentVersion() {
    try {
      const raw = fs.readFileSync(path.join(appRoot, 'build-info.json'), 'utf8');
      return String((JSON.parse(raw) || {}).version || '');
    } catch (e) {
      return '';
    }
  }

  // 沒有 build-info.json 代表不是安裝版（開發者從 repo 跑）→ 不提供更新。
  function isPackaged() {
    try {
      return fs.existsSync(path.join(appRoot, 'build-info.json'));
    } catch (e) {
      return false;
    }
  }

  function assertInsideUpdateDir(target) {
    const root = path.resolve(updateDir);
    const resolved = path.resolve(target);
    if (resolved !== root && !resolved.startsWith(root + path.sep)) {
      throw new Error('更新檔名稱不合法，已中止。');
    }
    return resolved;
  }

  function pickMsiAsset(release, version) {
    const assets = Array.isArray(release.assets) ? release.assets : [];
    const exact = assets.find((a) => a && a.name === 'TrendWorkbench-' + version + '-Setup-x64.msi');
    if (exact) return exact;
    return assets.find((a) => a && /\.msi$/i.test(a.name)) || null;
  }

  /** 檢查更新：讀 GitHub Releases，取版本序最高的一版。 */
  async function check() {
    const current = currentVersion();
    if (disabled) {
      return { ok: true, available: false, reason: 'disabled', currentVersion: current, latestVersion: '', message: '本機已停用線上更新。' };
    }
    if (!isPackaged()) {
      return { ok: true, available: false, reason: 'development', currentVersion: current, latestVersion: '', message: '這是開發模式，不提供線上更新。' };
    }
    let res;
    try {
      res = await doFetch('https://api.github.com/repos/' + repo + '/releases?per_page=20', {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'trend-workbench-updater' },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      throw new Error('無法連線到 GitHub：' + ((e && e.message) || '網路錯誤'));
    }
    if (!res.ok) throw new Error('GitHub 回應 HTTP ' + res.status + '。');
    const list = await res.json().catch(() => null);
    const releases = (Array.isArray(list) ? list : []).filter((r) => r && !r.draft && !r.prerelease && versionParts(r.tag_name));
    let best = null;
    for (const r of releases) {
      if (!best || compareVersions(r.tag_name, best.tag_name) > 0) best = r;
    }
    if (!best) throw new Error('GitHub 上找不到可用的版本。');
    const latestVersion = String(best.tag_name).replace(/^v/, '');
    const available = compareVersions(latestVersion, current) > 0;
    const asset = pickMsiAsset(best, latestVersion);
    const sha256 = asset ? sha256FromDigest(asset.digest) : '';
    return {
      ok: true,
      available,
      currentVersion: current,
      latestVersion,
      tagName: best.tag_name,
      releaseUrl: best.html_url || '',
      downloadUrl: asset ? String(asset.browser_download_url || '') : '',
      fileName: asset ? String(asset.name || '') : '',
      fileSizeBytes: asset ? Number(asset.size || 0) : 0,
      sha256,
      hashAvailable: Boolean(sha256),
      checkedAt: now(),
      message: available
        ? (sha256 ? '發現新版本 v' + latestVersion + '，可一鍵升級。' : '發現新版本 v' + latestVersion + '，但缺少 SHA-256 驗證值，只能手動下載。')
        : '目前已是最新版本。',
    };
  }

  function statusPayload() {
    const percent = state.totalBytes > 0 ? Math.min(100, Math.round((state.receivedBytes / state.totalBytes) * 100)) : 0;
    return {
      status: state.status,
      receivedBytes: state.receivedBytes,
      totalBytes: state.totalBytes,
      percent,
      fileName: state.fileName,
      sha256: state.sha256,
      sizeBytes: state.sizeBytes,
      version: state.version,
      error: state.error,
      message: state.message,
      startedAt: state.startedAt,
      finishedAt: state.finishedAt,
    };
  }

  /** 開始下載安裝檔（背景執行，前端用 status 輪詢進度）。 */
  async function startDownload() {
    if (state.status === 'downloading') throw new Error('更新檔案正在下載中，請稍候。');
    const info = await check();
    if (!info.available) throw new Error('目前已是最新版本，不需要下載。');
    if (!info.downloadUrl) throw new Error('找不到對應的安裝檔。');
    if (!info.sha256) throw new Error('GitHub 沒有提供 SHA-256 驗證值，為了安全不安裝。');
    if (!isAllowedDownloadUrl(info.downloadUrl)) throw new Error('下載網址不在允許清單內，已中止。');
    fs.mkdirSync(updateDir, { recursive: true });
    const fileName = safeFileName(info.fileName);
    const target = assertInsideUpdateDir(path.join(updateDir, fileName));
    const tmp = target + '.part';

    // 清掉自己先前下載的其他版本安裝檔（只動本工具建立的更新資料夾）。
    try {
      for (const name of fs.readdirSync(updateDir)) {
        if (name === fileName) continue;
        if (/^TrendWorkbench-.*\.msi(\.part)?$/i.test(name)) fs.rmSync(path.join(updateDir, name), { force: true });
      }
    } catch (e) { /* 清理失敗不影響下載 */ }

    state.status = 'downloading';
    state.receivedBytes = 0;
    state.totalBytes = info.fileSizeBytes;
    state.fileName = fileName;
    state.sha256 = info.sha256;
    state.sizeBytes = 0;
    state.version = info.latestVersion;
    state.error = '';
    state.message = '正在下載 v' + info.latestVersion + '…';
    state.startedAt = now();
    state.finishedAt = '';

    runDownload(info, target, tmp).catch((e) => {
      state.status = 'error';
      state.error = (e && e.message) ? e.message : '下載失敗。';
      state.message = state.error;
    });
    return statusPayload();
  }

  async function runDownload(info, target, tmp) {
    let res;
    try {
      res = await doFetch(info.downloadUrl, { redirect: 'follow' });
    } catch (e) {
      throw new Error('下載失敗：' + ((e && e.message) || '網路錯誤'));
    }
    if (!res.ok) throw new Error('下載失敗：伺服器回應 HTTP ' + res.status + '。');
    if (res.url && !isAllowedDownloadUrl(res.url)) throw new Error('下載被導向未經允許的網址，已中止。');
    const contentLength = Number((res.headers && res.headers.get && res.headers.get('content-length')) || 0);
    if (contentLength > 0) state.totalBytes = contentLength;

    const hash = crypto.createHash('sha256');
    try {
      const reader = Readable.fromWeb(res.body);
      reader.on('data', (chunk) => {
        hash.update(chunk);
        state.receivedBytes += chunk.length;
      });
      await pipeline(reader, fs.createWriteStream(tmp));
    } catch (e) {
      fs.rmSync(tmp, { force: true });
      throw new Error('下載失敗：' + ((e && e.message) || '網路錯誤'));
    }

    const size = fs.statSync(tmp).size;
    const digest = hash.digest('hex').toLowerCase();
    if (info.fileSizeBytes && size !== info.fileSizeBytes) {
      fs.rmSync(tmp, { force: true });
      throw new Error('檔案大小不符（預期 ' + info.fileSizeBytes + ' bytes，實際 ' + size + ' bytes），已刪除並中止。');
    }
    if (digest !== info.sha256) {
      fs.rmSync(tmp, { force: true });
      throw new Error('SHA-256 驗證不符，已刪除檔案並中止安裝。');
    }
    fs.renameSync(tmp, target);
    state.status = 'ready';
    state.filePath = target;
    state.sizeBytes = size;
    state.finishedAt = now();
    state.message = '已下載並通過 SHA-256 驗證，可以安裝。';
  }

  /**
   * 啟動安裝：把 helper 複製到更新資料夾再執行。
   * 為什麼要複製：helper 必須在 MSI 覆蓋程式目錄時仍然存在，
   * 而 data\ 不在 MSI 的覆蓋範圍內（使用者的資料不會被動）。
   * 為什麼用 PowerShell 而不是 node：node.exe 正在執行時 MSI 無法覆蓋它，
   * 而 powershell.exe 是系統程式，不在安裝包裡，不受升級影響。
   */
  function install() {
    if (state.status !== 'ready' || !state.filePath || !fs.existsSync(state.filePath)) {
      throw new Error('尚未下載更新檔案，請先下載。');
    }
    const digest = sha256File(state.filePath);
    if (digest !== state.sha256) {
      state.status = 'error';
      state.error = '更新檔案的 SHA-256 與下載時不符（可能已被替換），已中止安裝。';
      state.message = state.error;
      throw new Error(state.error);
    }
    const helperSource = path.join(appRoot, 'update-helper.ps1');
    if (!fs.existsSync(helperSource)) throw new Error('找不到安裝輔助程式（update-helper.ps1）。');
    const helperTarget = assertInsideUpdateDir(path.join(updateDir, 'update-helper.ps1'));
    fs.copyFileSync(helperSource, helperTarget);
    const relaunch = path.join(appRoot, '啟動.cmd');
        // 為什麼不直接 spawn powershell.exe：
    // detached:true 會讓 Windows 以 DETACHED_PROCESS 建立子行程，那個行程沒有主控台；
    // powershell.exe 是主控台程式，沒有主控台時主控台主機初始化失敗，
    // 行程會「成功結束」（exit code 0）但腳本完全沒執行 —— 實測確認。
    // 改用 cmd.exe /c start：start 會另開一個主控台來跑 powershell，
    // 既讓它有主控台可初始化，也讓它脫離父行程的作業物件（父行程結束後仍存活）。
    // -WindowStyle Hidden：不要跳出可見的黑色視窗。
    const helperArgs = [
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
      '-File', helperTarget,
      '-Msi', state.filePath,
      '-ServicePid', String(process.pid),
      '-ResultFile', resultFile,
      '-Relaunch', relaunch,
    ];
    const child = spawnImpl('cmd.exe', ['/c', 'start', '', '/min', 'powershell.exe'].concat(helperArgs), {
      detached: true, stdio: 'ignore', windowsHide: true });
if (child && typeof child.unref === 'function') child.unref();
    state.status = 'installing';
    state.message = '已啟動安裝程序，程式將關閉並進行更新，完成後會自動重新開啟。';
    return { ok: true, launched: true, fileName: state.fileName, message: state.message };
  }

  /** 讀取上一次安裝的結果（安裝完成後由 helper 寫入）。 */
  function readResult() {
    try {
      const raw = fs.readFileSync(resultFile, 'utf8');
      const data = JSON.parse(raw);
      return {
        ok: true,
        available: true,
        result: data,
        currentVersion: currentVersion(),
        message: data && data.ok ? '已完成更新，目前版本 v' + currentVersion() + '。' : '上一次更新未完成（代碼 ' + ((data && data.exitCode) || '?') + '）。',
      };
    } catch (e) {
      return { ok: true, available: false, currentVersion: currentVersion(), message: '' };
    }
  }

  return { check, startDownload, status: statusPayload, install, readResult, currentVersion };
}
