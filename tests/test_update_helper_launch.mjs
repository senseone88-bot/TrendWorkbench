// test_update_helper_launch.mjs：驗證 update-helper.ps1 的啟動方式在真實 Windows 上可行。
//
// 為什麼需要這個測試：
// 先前 updater.mjs 用 detached:true 直接啟動 powershell.exe，
// Windows 會以 DETACHED_PROCESS 建立該行程 → 沒有主控台 →
// powershell.exe 的主控台主機初始化失敗，行程以 exit code 0 結束但腳本完全沒執行。
// 結果是使用者按「下載並升級」會遇到「程式關了卻沒安裝、也沒自動重開」。
// 這個測試在真實 Windows 上實測各種啟動方式，確保現行採用的方式真的會執行 payload。
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = process.env.TW_ROOT || join(HERE, '..');
const out = [];
function check(name, ok, detail) {
  out.push([ok ? 'PASS' : 'FAIL', name, detail == null ? '' : String(detail)]);
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + (detail == null ? '' : '  [' + detail + ']'));
}
function info(name, detail) {
  console.log('INFO  ' + name + '  [' + detail + ']');
}

const work = mkdtempSync(join(tmpdir(), 'tw-helper-launch-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 探針腳本：立刻寫 marker-start，3 秒後寫 marker-done
// （done 才代表整支腳本真的跑完，不只是啟動而已）
function makeProbe(name) {
  const marker = join(work, name + '.marker');
  const script = join(work, name + '.ps1');
  writeFileSync(script, [
    "[IO.File]::WriteAllText('" + marker + "', 'start')",
    'Start-Sleep -Seconds 3',
    "[IO.File]::WriteAllText('" + marker + "', 'done')",
  ].join('\n'));
  return { marker, script };
}

function readMarker(marker) {
  try { return existsSync(marker) ? readFileSync(marker, 'utf8').trim() : ''; } catch (e) { return ''; }
}

async function probe(exe, args, opts, probeSpec) {
  try { rmSync(probeSpec.marker, { force: true }); } catch (e) {}
  const child = spawn(exe, args, opts);
  let code = null;
  child.on('exit', (c) => { code = c; });
  if (opts.detached && typeof child.unref === 'function') child.unref();
  await sleep(6000);
  return { marker: readMarker(probeSpec.marker), code };
}

try {
  // ① 現行修法：cmd /c start /min powershell（start 會另開主控台）
  const p1 = makeProbe('cmdstart');
  const r1 = await probe('cmd.exe',
    ['/c', 'start', '', '/min', 'powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', p1.script],
    { detached: true, stdio: 'ignore', windowsHide: true }, p1);
  check('cmd /c start 啟動的 PowerShell 會完整執行腳本', r1.marker === 'done', 'exitCode=' + r1.code + ' marker=' + (r1.marker || '(none)'));

  // ② 對照組：非 detached 的 powershell 一定會執行
  // （證明差異來自 detached 造成「沒有主控台」，而不是腳本本身有問題）
  const p2 = makeProbe('plain');
  const r2 = await probe('powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', p2.script],
    { stdio: 'ignore', windowsHide: true }, p2);
  check('非 detached 的 PowerShell 會完整執行腳本（對照組）', r2.marker === 'done', 'exitCode=' + r2.code + ' marker=' + (r2.marker || '(none)'));

  // ③ 舊寫法的已知限制：detached powershell 不會執行 payload。
  // 只記錄不判定失敗 —— 若哪天 Windows 行為改變，log 會顯示出來讓人重新評估。
  const p3 = makeProbe('detached');
  const r3 = await probe('powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', p3.script],
    { detached: true, stdio: 'ignore', windowsHide: true }, p3);
  info('detached powershell 的實際行為（已知限制：腳本不會執行）', 'exitCode=' + r3.code + ' marker=' + (r3.marker || '(none)'));
  check('detached powershell 確實無法執行腳本（解釋為何必須繞道 cmd /c start）',
    r3.marker !== 'done', 'marker=' + (r3.marker || '(none)'));

  // ⑤ 真實桌面拓撲驗收：用 launcher.ps1 相同的方式（Start-Process，視窗隱藏）
  //    啟動一個「server 角色」的行程，讓它照 updater.mjs 的現行寫法啟動輔助程式，
  //    然後自己結束（server.mjs 的行為）。輔助程式必須在父行程結束後仍存活，
  //    真的把 msiexec 跑完並寫出結果檔。
  //    這正是先前壞掉的那一段：舊寫法下這裡拿不到任何結果檔。
  const rtResult = join(work, 'rt.result.json');
  const rtMsi = join(work, 'rt-not-exist.msi');
  const serverScript = join(work, 'fake-server.mjs');
  writeFileSync(serverScript, [
    "import { spawn } from 'node:child_process';",
    "import { join } from 'node:path';",
    "import { existsSync, readdirSync } from 'node:fs';",
    "const programs = join(process.env.LOCALAPPDATA, 'Programs');",
    "const base = readdirSync(programs).map((n) => join(programs, n)).filter((x) => existsSync(join(x, 'updater.mjs')))[0];",
    "const helper = join(base, 'data', 'updates', 'update-helper.ps1');",
    "const msi = process.argv[2];",
    "const result = process.argv[3];",
    "const args = ['/c', 'start', '', '/min', 'powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', helper, '-Msi', msi, '-ServicePid', String(process.pid), '-ResultFile', result];",
    "const c = spawn('cmd.exe', args, { detached: true, stdio: 'ignore', windowsHide: true });",
    "if (c.unref) c.unref();",
    "setTimeout(() => process.exit(0), 1500);",
  ].join('\n'));
  // 啟動它：模擬 launcher.ps1 的 Start-Process（隱藏視窗），父行程是本測試行程
  const launched = spawn(process.execPath, [serverScript, rtMsi, rtResult], {
    stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: true });
  if (typeof launched.unref === 'function') launched.unref();
  let rtMarker = '';
  for (let i = 0; i < 40; i++) {
    await sleep(1000);
    if (existsSync(rtResult)) { rtMarker = readFileSync(rtResult, 'utf8').trim(); break; }
  }
  check('真實拓撲下輔助程式能在服務結束後存活並跑完 msiexec', rtMarker.length > 0 && /\"exitCode\"/.test(rtMarker),
    'result=' + (rtMarker || '(none)'));
  check('輔助程式的結果檔記錄了 msiexec 的結束碼（不是沒執行）',
    /\"exitCode\"\s*:\s*-?\d+/.test(rtMarker), 'result=' + (rtMarker || '(none)'));
  // ④ 現行 updater.mjs 確實採用 cmd /c start
  const updaterSrc = readFileSync(join(ROOT, 'updater.mjs'), 'utf8');
  check('updater.mjs 以 cmd.exe 搭配 start 啟動安裝輔助程式',
    /spawnImpl\('cmd\.exe'/.test(updaterSrc) && /'start'/.test(updaterSrc), '');
  check('updater.mjs 沒有再以 detached 直接啟動 powershell.exe',
    !/spawnImpl\('powershell\.exe'/.test(updaterSrc), '');
  check('updater.mjs 帶 -WindowStyle Hidden（不跳出可見視窗）',
    updaterSrc.indexOf('-WindowStyle') >= 0 && updaterSrc.indexOf('Hidden') >= 0, '');
} catch (error) {
  console.log('TEST ERROR', error && (error.stack || error));
  out.push(['FAIL', 'exception', String(error)]);
} finally {
  try { rmSync(work, { recursive: true, force: true }); } catch (e) {}
}

const fails = out.filter((x) => x[0] === 'FAIL');
console.log('SUMMARY pass=' + (out.length - fails.length) + ' fail=' + fails.length);
process.exit(fails.length ? 1 : 0);
