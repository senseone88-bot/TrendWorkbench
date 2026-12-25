// tests/test_updater.mjs：一鍵更新機制的離線驗收
// 驗收重點：版本比較用數字、網址白名單、檔名與路徑的安全、下載後一定要通過
// SHA-256 與大小驗證、不合格就刪檔中止、開發／停用模式零對外請求。
import { createUpdater, compareVersions, versionParts, isAllowedDownloadUrl, safeFileName, sha256FromDigest } from '../updater.mjs';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const ROOT = process.env.TW_ROOT || process.cwd();
const out = [];
const check = (name, ok, info = '') => {
  out.push([ok ? 'PASS' : 'FAIL', name, info]);
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (info ? ' | ' + info : ''));
};

const MSI = Buffer.from('fake-msi-payload-for-update-test');
const MSI_SHA = createHash('sha256').update(MSI).digest('hex');
const MSI_URL = 'https://github.com/senseone88-bot/TrendWorkbench/releases/download/v3.11.24/TrendWorkbench-3.11.24-Setup-x64.msi';

function releaseList(withDigest = true) {
  return [
    { tag_name: 'v3.11.9', draft: false, prerelease: false, html_url: 'u9', assets: [] },
    {
      tag_name: 'v3.11.24', draft: false, prerelease: false, html_url: 'u24',
      assets: [{
        name: 'TrendWorkbench-3.11.24-Setup-x64.msi',
        size: MSI.length,
        digest: withDigest ? 'sha256:' + MSI_SHA : '',
        browser_download_url: MSI_URL
      }]
    },
    { tag_name: 'v3.11.25', draft: false, prerelease: true, assets: [] },
    { tag_name: 'v3.12.0', draft: true, assets: [] }
  ];
}

// mock fetch：依網址片段回應，並記錄所有請求（用來證明「零對外請求」）
function makeFetch(map) {
  const calls = [];
  const impl = async (url) => {
    calls.push(String(url));
    const key = Object.keys(map).find((k) => String(url).indexOf(k) >= 0);
    if (!key) throw new Error('未預期的請求：' + url);
    return map[key]();
  };
  impl.calls = calls;
  return impl;
}

const work = mkdtempSync(join(tmpdir(), 'tw-updater-'));
const appRoot = join(work, 'app');
const dataDir = join(work, 'data');
mkdirSync(appRoot, { recursive: true });
mkdirSync(dataDir, { recursive: true });

function writeBuildInfo(version) {
  writeFileSync(join(appRoot, 'build-info.json'), JSON.stringify({ version }));
}

try {
  // ── ① 純函式 ──────────────────────────────────────────────
  check('版本序用數字比較（3.11.24 大於 3.11.9）', compareVersions('3.11.24', '3.11.9') === 1);
  check('版本序用數字比較（3.11.9 小於 3.11.10）', compareVersions('3.11.9', '3.11.10') === -1);
  check('版本序相同時回 0', compareVersions('3.11.24', '3.11.24') === 0);
  check('版本字串可解析成數字陣列', JSON.stringify(versionParts('v3.11.24')) === '[3,11,24]');
  check('非版本字串回 null', versionParts('nightly') === null);

  check('允許 github.com 的下載網址', isAllowedDownloadUrl('https://github.com/a/b.msi'));
  check('拒絕 http 的下載網址', !isAllowedDownloadUrl('http://github.com/a/b.msi'));
  check('拒絕白名單外的網址', !isAllowedDownloadUrl('https://evil.example/a/b.msi'));
  check('允許 release-assets.githubusercontent.com', isAllowedDownloadUrl('https://release-assets.githubusercontent.com/x'));
  check('允許 githubusercontent.com 子網域', isAllowedDownloadUrl('https://foo.githubusercontent.com/x'));
  check('拒絕無效網址', !isAllowedDownloadUrl('not a url'));

  const safe = safeFileName('../../evil.msi');
  check('檔名不會跳出路徑', safe.indexOf('/') < 0 && safe.indexOf('..') !== 0 && safe.length > 0, safe);
  check('SHA-256 可由 digest 取出', sha256FromDigest('sha256:' + MSI_SHA) === MSI_SHA);
  check('非 sha256 的 digest 不被採信', sha256FromDigest('sha1:abcdef') === '');

  // ── ② 開發／停用模式：零對外請求 ──────────────────────────
  rmSync(join(appRoot, 'build-info.json'), { force: true });
  const devFetch = makeFetch({});
  const dev = createUpdater({ dataDir, appRoot, fetchImpl: devFetch });
  const devInfo = await dev.check();
  check('開發模式不提供更新', devInfo.available === false && devInfo.reason === 'development', JSON.stringify(devInfo));
  check('開發模式零對外請求', devFetch.calls.length === 0, 'calls=' + devFetch.calls.length);

  writeBuildInfo('3.11.24');
  const offFetch = makeFetch({});
  const off = createUpdater({ dataDir, appRoot, fetchImpl: offFetch, disabled: true });
  const offInfo = await off.check();
  check('停用模式不提供更新', offInfo.available === false && offInfo.reason === 'disabled');
  check('停用模式零對外請求', offFetch.calls.length === 0, 'calls=' + offFetch.calls.length);

  // ── ③ 檢查更新 ────────────────────────────────────────────
  const apiFetch = makeFetch({ 'api.github.com': () => new Response(JSON.stringify(releaseList()), { status: 200 }) });
  const current = createUpdater({ dataDir, appRoot, fetchImpl: apiFetch });
  const same = await current.check();
  check('已是最新時不提供更新', same.available === false && same.currentVersion === '3.11.24', JSON.stringify(same));
  check('取版本序最高的發布（排除 draft 與 prerelease）', same.latestVersion === '3.11.24', same.latestVersion);
  check('SHA-256 由 digest 取得', same.sha256 === MSI_SHA && same.hashAvailable === true);
  check('下載網址來自對應的 MSI 資產', same.downloadUrl === MSI_URL && same.fileSizeBytes === MSI.length);

  writeBuildInfo('3.11.9');
  const older = createUpdater({ dataDir, appRoot, fetchImpl: apiFetch });
  const newer = await older.check();
  check('舊版本看得到新版本', newer.available === true && newer.latestVersion === '3.11.24', JSON.stringify(newer));

  const noDigestFetch = makeFetch({ 'api.github.com': () => new Response(JSON.stringify(releaseList(false)), { status: 200 }) });
  const noDigest = createUpdater({ dataDir, appRoot, fetchImpl: noDigestFetch });
  const nd = await noDigest.check();
  check('缺少 digest 時標示無法驗證', nd.hashAvailable === false && nd.sha256 === '', JSON.stringify(nd));

  const errFetch = makeFetch({ 'api.github.com': () => new Response('boom', { status: 503 }) });
  const errUpd = createUpdater({ dataDir, appRoot, fetchImpl: errFetch });
  let errMsg = '';
  try { await errUpd.check(); } catch (e) { errMsg = String(e.message || e); }
  check('GitHub 回應異常時回報錯誤', /HTTP 503/.test(errMsg), errMsg);

  // ── ④ 下載與驗證 ──────────────────────────────────────────
  writeBuildInfo('3.11.9');
  const dlFetch = makeFetch({
    'api.github.com': () => new Response(JSON.stringify(releaseList()), { status: 200 }),
    'releases/download': () => new Response(MSI, { status: 200, headers: { 'content-length': String(MSI.length) } })
  });
  const dl = createUpdater({ dataDir, appRoot, fetchImpl: dlFetch });
  await dl.startDownload();
  // 下載在背景執行，等它跑完
  for (let i = 0; i < 100; i++) {
    if (dl.status().status !== 'downloading') break;
    await new Promise((r) => setTimeout(r, 50));
  }
  const okStatus = dl.status();
  check('下載成功後狀態為 ready', okStatus.status === 'ready', JSON.stringify(okStatus));
  check('下載檔案大小正確', okStatus.sizeBytes === MSI.length);
  // 狀態刻意不外洩本機路徑（statusPayload 沒有 filePath），所以直接看更新資料夾的內容。
  const placed = readdirSync(join(dataDir, 'updates')).filter((n) => /\.msi$/i.test(n));
  check('更新檔案寫在更新資料夾內', placed.length === 1, placed.join(','));

  // SHA-256 不符 → 刪檔中止
  const badHash = createHash('sha256').update(Buffer.from('other')).digest('hex');
  const badFetch = makeFetch({
    'api.github.com': () => new Response(JSON.stringify([{
      tag_name: 'v3.11.24', draft: false, prerelease: false, html_url: 'u',
      assets: [{ name: 'TrendWorkbench-3.11.24-Setup-x64.msi', size: MSI.length, digest: 'sha256:' + badHash, browser_download_url: MSI_URL }]
    }]), { status: 200 }),
    'releases/download': () => new Response(MSI, { status: 200, headers: { 'content-length': String(MSI.length) } })
  });
  const bad = createUpdater({ dataDir: join(work, 'data2'), appRoot, fetchImpl: badFetch });
  await bad.startDownload();
  for (let i = 0; i < 100; i++) {
    if (bad.status().status !== 'downloading') break;
    await new Promise((r) => setTimeout(r, 50));
  }
  check('SHA-256 不符時中止並刪檔', bad.status().status === 'error' && /SHA-256 驗證不符/.test(bad.status().error), JSON.stringify(bad.status()));
  const leftovers = readdirSync(join(work, 'data2', 'updates')).filter((n) => n.endsWith('.part') || n.endsWith('.msi'));
  check('驗證失敗不留檔案', leftovers.length === 0, leftovers.join(','));

  // 大小不符 → 刪檔中止
  const badSize = createHash('sha256').update(MSI).digest('hex');
  const sizeFetch = makeFetch({
    'api.github.com': () => new Response(JSON.stringify([{
      tag_name: 'v3.11.24', draft: false, prerelease: false, html_url: 'u',
      assets: [{ name: 'TrendWorkbench-3.11.24-Setup-x64.msi', size: MSI.length + 10, digest: 'sha256:' + badSize, browser_download_url: MSI_URL }]
    }]), { status: 200 }),
    'releases/download': () => new Response(MSI, { status: 200, headers: { 'content-length': String(MSI.length) } })
  });
  const sizeUpd = createUpdater({ dataDir: join(work, 'data3'), appRoot, fetchImpl: sizeFetch });
  await sizeUpd.startDownload();
  for (let i = 0; i < 100; i++) {
    if (sizeUpd.status().status !== 'downloading') break;
    await new Promise((r) => setTimeout(r, 50));
  }
  check('大小不符時中止並刪檔', /檔案大小不符/.test(sizeUpd.status().error), sizeUpd.status().error);

  // 下載網址不在白名單 → 拒絕
  const evilFetch = makeFetch({
    'api.github.com': () => new Response(JSON.stringify([{
      tag_name: 'v3.11.24', draft: false, prerelease: false, html_url: 'u',
      assets: [{ name: 'TrendWorkbench-3.11.24-Setup-x64.msi', size: MSI.length, digest: 'sha256:' + MSI_SHA, browser_download_url: 'https://evil.example/x.msi' }]
    }]), { status: 200 })
  });
  const evil = createUpdater({ dataDir: join(work, 'data4'), appRoot, fetchImpl: evilFetch });
  let evilMsg = '';
  try { await evil.startDownload(); } catch (e) { evilMsg = String(e.message || e); }
  check('下載網址不在白名單時拒絕', /不在允許清單/.test(evilMsg), evilMsg);

  // 缺少 SHA-256 → 拒絕
  const noHashFetch = makeFetch({
    'api.github.com': () => new Response(JSON.stringify(releaseList(false)), { status: 200 })
  });
  const noHash = createUpdater({ dataDir: join(work, 'data5'), appRoot, fetchImpl: noHashFetch });
  let noHashMsg = '';
  try { await noHash.startDownload(); } catch (e) { noHashMsg = String(e.message || e); }
  check('沒有 SHA-256 時不安裝', /SHA-256/.test(noHashMsg), noHashMsg);

  // 已是最新 → 不下載
  writeBuildInfo('3.11.24');
  const upToDate = createUpdater({ dataDir: join(work, 'data6'), appRoot, fetchImpl: apiFetch });
  let upToDateMsg = '';
  try { await upToDate.startDownload(); } catch (e) { upToDateMsg = String(e.message || e); }
  check('已是最新時拒絕下載', /已是最新/.test(upToDateMsg), upToDateMsg);

  // ── ⑤ 安裝 ────────────────────────────────────────────────
  writeBuildInfo('3.11.9');
  const spawnCalls = [];
  const fakeSpawn = (cmd, args, opts) => { spawnCalls.push({ cmd, args, opts }); return { unref() {} }; };
  const installFetch = makeFetch({
    'api.github.com': () => new Response(JSON.stringify(releaseList()), { status: 200 }),
    'releases/download': () => new Response(MSI, { status: 200, headers: { 'content-length': String(MSI.length) } })
  });
  const inst = createUpdater({ dataDir: join(work, 'data7'), appRoot, fetchImpl: installFetch, spawnImpl: fakeSpawn });
  let installMsg = '';
  try { await inst.install(); } catch (e) { installMsg = String(e.message || e); }
  check('未下載時拒絕安裝', /尚未下載/.test(installMsg), installMsg);

  await inst.startDownload();
  for (let i = 0; i < 100; i++) {
    if (inst.status().status !== 'downloading') break;
    await new Promise((r) => setTimeout(r, 50));
  }
  let noHelperMsg = '';
  try { await inst.install(); } catch (e) { noHelperMsg = String(e.message || e); }
  check('缺少安裝輔助程式時明確拒絕', /找不到安裝輔助程式/.test(noHelperMsg), noHelperMsg);

  // 放上 update-helper.ps1 後應能啟動安裝（用假的 spawn，不會真的執行 msiexec）
  writeFileSync(join(appRoot, 'update-helper.ps1'), readFileSync(join(ROOT, 'update-helper.ps1')));
  const launched = await inst.install();
  check('安裝程序可被啟動', launched && launched.ok === true, JSON.stringify(launched));
  // 為什麼是 cmd.exe /c start 而不是直接 powershell.exe：
  // detached:true 會讓 Windows 以 DETACHED_PROCESS 建立子行程，那個行程沒有主控台；
  // powershell.exe 是主控台程式，沒有主控台時會「exit code 0 但腳本完全沒執行」。
  // start 會另開主控台來跑 powershell，既讓它能初始化主控台主機，也能活過父行程結束。
  check('安裝以 cmd /c start 轉交 PowerShell（detached powershell 沒有主控台會靜默不執行）',
    spawnCalls.length === 1 && spawnCalls[0].cmd === 'cmd.exe', JSON.stringify(spawnCalls.map((c) => c.cmd)));
  const launchArgs = spawnCalls.length ? spawnCalls[0].args.join(' ') : '';
  check('轉交命令包含 start 與 powershell.exe',
    launchArgs.indexOf('start') >= 0 && launchArgs.indexOf('powershell.exe') >= 0, launchArgs);
  check('轉交命令帶 -WindowStyle Hidden（不跳出可見視窗）',
    launchArgs.indexOf('-WindowStyle') >= 0 && launchArgs.indexOf('Hidden') >= 0, launchArgs);
  const helperArgs = launchArgs;
  check('安裝輔助程式收到 MSI 路徑與服務 PID', helperArgs.indexOf('-Msi') >= 0 && helperArgs.indexOf('-ServicePid') >= 0, helperArgs);
  check('安裝輔助程式複製到更新資料夾（MSI 不會覆蓋它）',
    existsSync(join(work, 'data7', 'updates', 'update-helper.ps1')));
} catch (error) {
  console.log('TEST ERROR', error && (error.stack || error));
  out.push(['FAIL', 'exception', String(error)]);
} finally {
  try { rmSync(work, { recursive: true, force: true }); } catch (e) {}
}

const fails = out.filter((x) => x[0] === 'FAIL');
console.log('SUMMARY pass=' + (out.length - fails.length) + ' fail=' + fails.length);
process.exit(fails.length ? 1 : 0);
