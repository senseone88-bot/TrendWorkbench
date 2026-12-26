// 警示音效測試（3.11.29）：音效檔可服務、前端有接線與開關、安裝包會帶進去。
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtempSync, rmSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const ROOT = process.env.TW_ROOT || process.cwd();
const NODE = process.env.TW_NODE || process.execPath;
const PORT = 43941, base = 'http://127.0.0.1:' + PORT;
const dataDir = mkdtempSync(join(tmpdir(), 'tw-alert-sound-'));
const out = [];
const check = (n, c, i = '') => { out.push([c ? 'PASS' : 'FAIL', n, i]); console.log((c ? 'PASS ' : 'FAIL ') + n + (i ? ' | ' + i : '')); };
let server;
try {
  server = spawn(NODE, ['server.mjs', '--port', String(PORT)], { cwd: ROOT, env: { ...process.env, TREND_WORKBENCH_DATA: dataDir }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let health;
  for (let i = 0; i < 50; i++) { try { const r = await fetch(base + '/health'); if (r.ok) { health = await r.json(); break; } } catch {} await delay(300); }
  check('isolated server up', !!health);
  const mp3 = await fetch(base + '/alert-audio/alert.mp3');
  const buf = Buffer.from(await mp3.arrayBuffer());
  const mpeg = buf.length > 3 && (buf.subarray(0, 3).toString('latin1') === 'ID3' || (buf[0] === 0xFF && (buf[1] & 0xE0) === 0xE0));
  check('GET /alert-audio/alert.mp3 200 audio/mpeg 且是有效 MP3', mp3.status === 200 && (mp3.headers.get('content-type') || '') === 'audio/mpeg' && mpeg && buf.length > 5000, 'bytes=' + buf.length + ' type=' + mp3.headers.get('content-type'));
  const credits = await fetch(base + '/alert-audio/credits.txt');
  const creditsText = await credits.text();
  check('音效來源說明存在且標示為自行合成（不需第三方授權）', credits.status === 200 && /自行合成/.test(creditsText) && /no third-party recording/i.test(creditsText));
  const enhance = await fetch(base + '/tw-enhance.js');
  const enhanceText = await enhance.text();
  check('警示觸發時會呼叫音效播放', /function playAlertSound\(/.test(enhanceText) && /playAlertSound\(\);/.test(enhanceText));
  check('音效檔路徑接對且有音量控制', enhanceText.includes('/alert-audio/alert.mp3') && /alertSoundEl\.volume/.test(enhanceText));
  check('音效可在通知設定開關並記在 localStorage', enhanceText.includes('twe-sound-toggle') && /LS\.alertSound/.test(enhanceText) && enhanceText.includes('tw-enhance:alert-sound'));
  check('瀏覽器自動播放政策有先無聲解鎖', /unlockAlertSound/.test(enhanceText) && /once: true/.test(enhanceText));
  check('音效檔與來源說明都在 public/（安裝包會整個複製 public/）', statSync(join(ROOT, 'public', 'alert-audio', 'alert.mp3')).size > 5000 && statSync(join(ROOT, 'public', 'alert-audio', 'credits.txt')).size > 100);
  const build = readFileSync(join(ROOT, 'installer', 'build_installer.ps1'), 'utf8');
  check('安裝腳本沒有把 alert-audio 排除掉', !/alert-audio/.test(build));
} catch (e) { console.log('TEST ERROR', e && e.stack || e); out.push(['FAIL', 'exception', String(e)]); }
finally {
  if (server?.pid) try { spawnSync('taskkill', ['/PID', String(server.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
  try { rmSync(dataDir, { recursive: true, force: true }); } catch {}
}
const fails = out.filter(x => x[0] === 'FAIL');
console.log('SUMMARY pass=' + (out.length - fails.length) + ' fail=' + fails.length);
process.exit(fails.length ? 1 : 0);
