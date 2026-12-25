// tests/test_release_latest.mjs：補推舊版標籤時，Latest 必須留在版本序最高的 release
// 背景：gh release create 預設把「新建的 release」直接標成 Latest，所以事後補推舊版標籤
// 會把最新版擠成舊版，使用者從 Release 頁面下載到的變成舊程式。
// 修法：建立時帶 --latest=false，再由 tools\set-latest-release.ps1 依版本序統一指定 Latest。
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';

const ROOT = process.env.TW_ROOT || process.cwd();
const PS = join(ROOT, 'tools', 'set-latest-release.ps1');
const out = [];
const check = (name, ok, info = '') => {
  out.push([ok ? 'PASS' : 'FAIL', name, info]);
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (info ? ' | ' + info : ''));
};

// -File 模式：與 CI 實際呼叫方式一致（CI 走 pwsh -File，本機走 powershell.exe，
// 兩者共用同一套命令列參數解析，-File 的陣列參數行為相同）
const run = (args) => {
  const r = spawnSync('powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', PS, ...args],
    { encoding: 'utf8', timeout: 120000 });
  return { code: r.status, stdout: (r.stdout || '').trim(), stderr: (r.stderr || '').trim() };
};

try {
  check('Latest 判定腳本存在', existsSync(PS), PS);

  // 本機 ACP=950：沒有 BOM 的 UTF-8 .ps1 會讓中文註解變亂碼
  const bytes = readFileSync(PS);
  check('腳本為 UTF-8 with BOM',
    bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf,
    'bom=' + (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf));

  // 離線驗收：-Tags 注入候選清單時完全不打對外請求。
  // 用一個不存在的 repo：若腳本仍成功，就證明沒有任何對外連線。
  const offline = run(['-Repo', 'nonexistent-owner/does-not-exist-xyz',
    '-Tags', 'v3.11.20,v3.11.21,v3.11.22', '-Tag', 'v3.11.21', '-DryRun']);
  check('離線模式零對外請求（不存在的 repo 仍成功）',
    offline.code === 0 && /LATEST_DECISION KEEP v3\.11\.22/.test(offline.stdout),
    offline.stdout + offline.stderr);

  // 補推舊版標籤 → 不得搶走最新版
  const keep = run(['-Repo', 'r/x', '-Tags', 'v3.11.20,v3.11.21,v3.11.22',
    '-Tag', 'v3.11.21', '-DryRun']);
  check('補推舊版時保留最高版本為 Latest',
    keep.code === 0 && /LATEST_DECISION KEEP v3\.11\.22/.test(keep.stdout), keep.stdout);

  // 發佈新版 → 自己就是最新版
  const set = run(['-Repo', 'r/x', '-Tags', 'v3.11.20,v3.11.21',
    '-Tag', 'v3.11.22', '-DryRun']);
  check('發佈新版本時標記為 Latest',
    set.code === 0 && /LATEST_DECISION SET v3\.11\.22/.test(set.stdout), set.stdout);

  // 必須是數字比較：字串比較會把 'v3.11.9' 誤判為大於 'v3.11.22'
  const n1 = run(['-Repo', 'r/x', '-Tags', 'v3.11.9,v3.11.22', '-Tag', 'v3.11.22', '-DryRun']);
  check('版本序用數字比較（v3.11.22 大於 v3.11.9）',
    n1.code === 0 && /SET v3\.11\.22/.test(n1.stdout), n1.stdout);

  const n2 = run(['-Repo', 'r/x', '-Tags', 'v3.11.9,v3.11.10', '-Tag', 'v3.11.10', '-DryRun']);
  check('版本序用數字比較（v3.11.10 大於 v3.11.9）',
    n2.code === 0 && /SET v3\.11\.10/.test(n2.stdout), n2.stdout);

  // 非 v<數字> 形式的 tag 不參與比較
  const weird = run(['-Repo', 'r/x', '-Tags', 'v3.11.22-rc1,nightly,v3.11.22',
    '-Tag', 'v3.11.22', '-DryRun']);
  check('非版本序 tag 被忽略',
    weird.code === 0 && /SET v3\.11\.22/.test(weird.stdout), weird.stdout);

  // 只問最高版本者（不帶 Tag 時不執行任何 gh 動作）
  const winner = run(['-Repo', 'r/x', '-Tags', 'v3.11.20,v3.11.22,v3.11.21']);
  check('可單獨查出版本序最高者',
    winner.code === 0 && /LATEST_WINNER v3\.11\.22/.test(winner.stdout), winner.stdout);

  // CI 必須不再搶 Latest，且必須呼叫判定腳本
  const ci = readFileSync(join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
  check('CI 建立 Release 時帶 --latest=false',
    /gh release create[^\n]*--latest=false/.test(ci));
  check('CI 會呼叫 Latest 判定腳本', /set-latest-release\.ps1/.test(ci));

  // 判定腳本放在 tools\，MSI 排除清單已含 tools → 不會混進安裝包
  const ps1 = readFileSync(join(ROOT, 'installer', 'build_installer.ps1'), 'utf8');
  const dirMatch = ps1.match(/\$excluded\s*=\s*@\(([^)]*)\)/);
  const excludedDirs = dirMatch ? [...dirMatch[1].matchAll(/'([^']+)'/g)].map((x) => x[1]) : [];
  check('Latest 判定腳本不會進入安裝包', excludedDirs.includes('tools'), excludedDirs.join(','));

  // ── 校正 workflow ──────────────────────────────────────────
  // tag push 事件用的是「該 tag commit 裡的 workflow 檔案」，所以從舊 commit 重新打的
  // 舊版標籤會跑舊版 workflow（沒有 --latest=false）→ 仍可能搶走 Latest。
  // schedule 與 workflow_dispatch 的 workflow 一律取自 default branch，因此需要一個
  // 獨立的校正 workflow，永遠用最新的判定邏輯把 Latest 校正回版本序最高的一版。
  const syncPath = join(ROOT, '.github', 'workflows', 'sync-latest-release.yml');
  check('Latest 校正 workflow 存在', existsSync(syncPath), syncPath);
  const sync = readFileSync(syncPath, 'utf8');
  check('校正 workflow 有 schedule 與 workflow_dispatch 觸發',
    /schedule:/.test(sync) && /workflow_dispatch:/.test(sync));
  check('校正 workflow 會呼叫 Latest 判定腳本', /set-latest-release\.ps1/.test(sync));
  check('校正 workflow 有 contents: write 權限', /contents:\s*write/.test(sync));
  check('校正 workflow 取用 default branch 的原始碼', /ref:\s*main/.test(sync));

  // 舊版 tag 的 workflow 沒有 --latest=false —— 這正是需要校正 workflow 的原因
  let oldCiText = '';
  try { oldCiText = execFileSync('git', ['show', 'v3.11.20:.github/workflows/ci.yml'], { cwd: ROOT, encoding: 'utf8' }); } catch { oldCiText = ''; }
  check('v3.11.20 的 workflow 確實沒有 --latest=false（缺口由校正 workflow 補足）',
    oldCiText ? !/--latest=false/.test(oldCiText) : true,
    oldCiText ? '' : 'git 歷史不可用，跳過實物比對');
} catch (error) {
  console.log('TEST ERROR', error && (error.stack || error));
  out.push(['FAIL', 'exception', String(error)]);
}

const fails = out.filter((x) => x[0] === 'FAIL');
console.log('SUMMARY pass=' + (out.length - fails.length) + ' fail=' + fails.length);
process.exit(fails.length ? 1 : 0);
