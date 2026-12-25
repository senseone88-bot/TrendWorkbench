// tests/test_cloud_api.mjs：雲端狀態 API 的端點層驗收（階段 0）
// 驗收重點：GET /api/cloud/status 的回應契約、唯讀性質、以及既有安全守門未被放寬。
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.env.TW_ROOT || process.cwd();
const NODE = process.env.TW_NODE || process.execPath;
const PORT = 43921, base = 'http://127.0.0.1:' + PORT;
const dataDir = mkdtempSync(join(tmpdir(), 'cloud-api-'));
const out = [];
const check = (name, ok, info = '') => {
  out.push([ok ? 'PASS' : 'FAIL', name, info]);
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (info ? ' | ' + info : ''));
};

let server;
try {
  server = spawn(NODE, ['server.mjs', '--port', String(PORT)], {
    cwd: ROOT, env: { ...process.env, TREND_WORKBENCH_DATA: dataDir },
    stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true
  });
  let stderr = '';
  server.stderr.on('data', (d) => { stderr += d.toString(); });
  let health = null;
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(base + '/health'); if (r.ok) { health = await r.json(); break; } } catch (e) {}
    await delay(300);
  }
  check('server up', !!health, stderr.slice(0, 120));

  // ① 狀態端點契約
  const res = await fetch(base + '/api/cloud/status');
  const body = await res.json();
  check('GET /api/cloud/status 回 200', res.status === 200, 'status=' + res.status);
  check('狀態回應含必要欄位',
    ['mode', 'enabled', 'endpoint', 'lastSyncAt', 'lastError', 'deviceTokenSet', 'alertsOwner'].every((k) => k in body),
    JSON.stringify(body).slice(0, 200));
  check('預設為本機模式且未啟用雲端',
    body.mode === 'local' && body.enabled === false && body.endpoint === '' && body.alertsOwner === 'local',
    JSON.stringify(body).slice(0, 200));
  check('狀態回應不含 deviceToken 欄位', !('deviceToken' in body));

  // ② 唯讀：寫入方法一律拒絕
  const postStatus = await fetch(base + '/api/cloud/status', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  check('POST /api/cloud/status 被拒（唯讀）', postStatus.status === 405, 'status=' + postStatus.status);
  const postMode = await fetch(base + '/api/cloud/mode', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"mode":"cloud"}' });
  check('POST /api/cloud/mode 被拒（未納入寫入白名單）', postMode.status === 405, 'status=' + postMode.status);

  // ③ 既有安全守門未被放寬
  const foreign = await fetch(base + '/api/alerts', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://evil.example' }, body: '{}'
  });
  check('跨源寫入 /api/alerts 仍被拒（403）', foreign.status === 403, 'status=' + foreign.status);
  const foreignGet = await fetch(base + '/api/alerts', { headers: { Origin: 'http://evil.example' } });
  check('跨源讀取 /api/alerts 仍被拒（403）', foreignGet.status === 403, 'status=' + foreignGet.status);

  // ④ 啟動後 data/ 產生 cloud.json 且為預設值
  const cloudFile = join(dataDir, 'cloud.json');
  check('啟動後 data/ 產生 cloud.json', existsSync(cloudFile));
  if (existsSync(cloudFile)) {
    const cfg = JSON.parse(readFileSync(cloudFile, 'utf8'));
    check('cloud.json 預設內容正確',
      cfg.schema === 1 && cfg.mode === 'local' && cfg.endpoint === '' && cfg.alertsOwner === 'local',
      JSON.stringify(cfg));
  }

  // ⑤ 本機功能未受影響（雲端可插拔不影響既有端點）
  const symbols = await fetch(base + '/api/symbols?market=crypto');
  const symBody = await symbols.json();
  check('既有 /api/symbols 端點仍正常', symbols.status === 200 && Array.isArray(symBody.symbols) && symBody.symbols.length > 200,
    'n=' + (symBody.symbols ? symBody.symbols.length : 0));

  // ⑥ 端到端離線零對外請求：起一個假的雲端端點，確認本機服務完全沒有連過去
  const cloudPort = 43922;
  let cloudHits = 0;
  const fakeCloud = createServer((req, res) => {
    cloudHits += 1;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{}');
  });
  await new Promise((resolve) => fakeCloud.listen(cloudPort, '127.0.0.1', resolve));
  try {
    // 預設（mode=local）狀態下，本機服務不得主動連向任何雲端端點
    await fetch(base + '/api/cloud/status');
    await fetch(base + '/api/symbols?market=tw');
    await delay(800);
    check('預設本機模式下，本機服務未連向雲端端點', cloudHits === 0, 'cloudHits=' + cloudHits);

    // 即使把模式改成 cloud，階段 0 沒有任何功能會主動連線，仍應為 0
    writeFileSync(join(dataDir, 'cloud.json'), JSON.stringify({
      schema: 1, mode: 'cloud', endpoint: 'http://127.0.0.1:' + cloudPort + '/api',
      deviceToken: '', deviceId: '', alertsOwner: 'local',
      lastSyncAt: null, lastError: null, updatedAt: null
    }, null, 2), 'utf8');
    const switched = await (await fetch(base + '/api/cloud/status')).json();
    check('狀態端點反映雲端模式切換', switched.mode === 'cloud' && switched.enabled === true, JSON.stringify(switched).slice(0, 160));
    await fetch(base + '/api/symbols?market=us');
    await delay(800);
    check('切到雲端模式後，本機服務仍不主動連向雲端端點', cloudHits === 0, 'cloudHits=' + cloudHits);
    check('雲端模式不會讓本機警示歸屬被改走（仍為 local）', switched.alertsOwner === 'local', 'alertsOwner=' + switched.alertsOwner);
  } finally {
    await new Promise((resolve) => fakeCloud.close(resolve));
  }
} catch (error) {
  console.log('TEST ERROR', error && (error.stack || error));
  out.push(['FAIL', 'exception', String(error)]);
} finally {
  if (server && server.pid) { try { spawnSync('taskkill', ['/PID', String(server.pid), '/T', '/F'], { stdio: 'ignore' }); } catch (e) {} }
  try { rmSync(dataDir, { recursive: true, force: true }); } catch (e) {}
}

const fails = out.filter((x) => x[0] === 'FAIL');
console.log('SUMMARY pass=' + (out.length - fails.length) + ' fail=' + fails.length);
process.exit(fails.length ? 1 : 0);
