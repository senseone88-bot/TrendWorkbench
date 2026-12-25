// tests/test_cloud_config.mjs：雲端可插拔地基的模組層驗收（階段 0）
// 驗收重點：離線零對外請求（mode=local 時完全不碰 fetch）、端點安全規則、
// 雲端失敗不改寫本機資料、token 不外洩、既有設定不被意外覆寫。
import { createCloudClient, CloudUnavailable, endpointError } from '../cloud-client.mjs';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const out = [];
const check = (name, ok, info = '') => {
  out.push([ok ? 'PASS' : 'FAIL', name, info]);
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (info ? ' | ' + info : ''));
};
const md5 = (p) => createHash('md5').update(readFileSync(p)).digest('hex');
const tmp = () => mkdtempSync(join(tmpdir(), 'cloud-cfg-'));
const dirs = [];
const keep = (d) => { dirs.push(d); return d; };
async function catchErr(fn) {
  try { await fn(); return null; } catch (error) { return error; }
}

try {
  // ① 預設設定
  const dir1 = keep(tmp());
  const client = createCloudClient({ dataDir: dir1 });
  const cfg = client.readConfig();
  check('預設 mode=local、endpoint 空、alertsOwner=local',
    cfg.mode === 'local' && cfg.endpoint === '' && cfg.alertsOwner === 'local',
    JSON.stringify(cfg));
  check('啟動時建立 cloud.json', existsSync(join(dir1, 'cloud.json')));

  // ② 離線零對外請求（INV-1／INV-2 的核心驗收）
  const dir2 = keep(tmp());
  let fetchCalls = 0;
  const offline = createCloudClient({
    dataDir: dir2,
    fetchImpl: async () => { fetchCalls += 1; throw new Error('不應被呼叫'); }
  });
  const offlineErr = await catchErr(() => offline.request('/v1/alerts'));
  check('mode=local 時 request() 對外請求次數為 0', fetchCalls === 0, 'fetchCalls=' + fetchCalls);
  check('mode=local 時 request() 丟出 CloudUnavailable', offlineErr instanceof CloudUnavailable, offlineErr && offlineErr.message);
  check('mode=local 時 isEnabled() 為 false', offline.isEnabled() === false);
  check('mode=local 時 status().enabled 為 false', offline.status().enabled === false);

  // ③ 端點安全規則（與 agent.mjs 的 baseUrlError 對齊）
  const bad = ['http://example.com/api', 'https://169.254.169.254/latest', 'https://100.64.0.1/x',
    'http://metadata.google.internal/', 'https://[::]/x', 'not a url', 'ftp://example.com/x'];
  const badMessages = bad.map((v) => endpointError(v));
  check('端點拒絕非 https／link-local／中繼資料位址／非法網址',
    badMessages.every((m) => !!m), badMessages.map((m, i) => bad[i] + '→' + m).join(' | ').slice(0, 200));
  check('端點允許 loopback http（供本機測試）', endpointError('http://127.0.0.1:8787/api') === '');
  check('端點允許 https 正式位址', endpointError('https://cloud.example.com/api') === '');

  // ④ 模式切換與持久化
  const dir3 = keep(tmp());
  const c3 = createCloudClient({ dataDir: dir3 });
  const noEndpoint = await catchErr(() => c3.setMode('cloud'));
  check('未設定端點時 setMode(cloud) 被拒', noEndpoint instanceof CloudUnavailable, noEndpoint && noEndpoint.message);
  check('被拒後 mode 維持 local', c3.readConfig().mode === 'local');
  c3.setEndpoint('https://cloud.example.com/api');
  c3.setMode('cloud');
  check('setMode(cloud) 持久化', c3.readConfig().mode === 'cloud');
  check('mode=cloud 且端點有效時 isEnabled() 為 true', c3.isEnabled() === true);
  const badMode = await catchErr(() => c3.setMode('bogus'));
  check('非法 mode 被拒且不覆寫既有設定',
    badMode instanceof CloudUnavailable && c3.readConfig().mode === 'cloud', badMode && badMode.message);

  // ⑤ 雲端失敗不得改寫本機既有資料
  const dir4 = keep(tmp());
  const sentinel = join(dir4, 'alerts.json');
  writeFileSync(sentinel, '{"alerts":[]}', 'utf8');
  const before = md5(sentinel);
  const failing = createCloudClient({
    dataDir: dir4,
    fetchImpl: async () => { throw new Error('ECONNREFUSED'); }
  });
  failing.setEndpoint('https://cloud.example.com/api');
  failing.setMode('cloud');
  const netErr = await catchErr(() => failing.request('/v1/alerts'));
  check('雲端連線失敗轉為 CloudUnavailable', netErr instanceof CloudUnavailable, netErr && netErr.message);
  check('雲端失敗不改寫本機既有資料（md5 相同）', md5(sentinel) === before);

  // ⑥ token 不外洩（INV-3）
  const dir5 = keep(tmp());
  const secret = 'tok_abcdefghijklmnop1234567890';
  const c5 = createCloudClient({ dataDir: dir5 });
  c5.writeConfig({ ...c5.readConfig(), deviceToken: secret, endpoint: 'https://cloud.example.com/api', mode: 'cloud' });
  const st = c5.status();
  check('status() 不回傳 deviceToken 原文，只回 deviceTokenSet',
    !JSON.stringify(st).includes(secret) && st.deviceTokenSet === true, JSON.stringify(st).slice(0, 140));
  const failing5 = createCloudClient({
    dataDir: dir5,
    fetchImpl: async () => { throw new Error('boom ' + secret); }
  });
  const secretErr = await catchErr(() => failing5.request('/v1/alerts'));
  check('錯誤訊息不含 token', !!secretErr && !String(secretErr.message).includes(secret), secretErr && secretErr.message);
  check('錯誤訊息不含 token（cause 也不外洩於 message）', !!secretErr && !JSON.stringify(secretErr.message).includes('tok_'));

  // ⑦ 設定檔損壞時不覆寫原檔
  const dir6 = keep(tmp());
  const brokenFile = join(dir6, 'cloud.json');
  writeFileSync(brokenFile, '{ not json', 'utf8');
  const c6 = createCloudClient({ dataDir: dir6 });
  check('設定檔損壞時改用預設值', c6.readConfig().mode === 'local');
  check('設定檔損壞時不覆寫原檔', readFileSync(brokenFile, 'utf8') === '{ not json');
  check('設定檔損壞時給出警告', !!c6.status().warning, c6.status().warning);

  // ⑧ 警示歸屬：雲端未啟用時不可交出
  const dir7 = keep(tmp());
  const c7 = createCloudClient({ dataDir: dir7 });
  const ownerErr = await catchErr(() => c7.setAlertsOwner('cloud'));
  check('雲端未啟用時不可把警示交給雲端', ownerErr instanceof CloudUnavailable, ownerErr && ownerErr.message);
  check('預設 alertsOwner=local（本機警示照常）', c7.readConfig().alertsOwner === 'local');
} catch (error) {
  console.log('TEST ERROR', error && (error.stack || error));
  out.push(['FAIL', 'exception', String(error)]);
} finally {
  for (const d of dirs) { try { rmSync(d, { recursive: true, force: true }); } catch (e) {} }
}

const fails = out.filter((x) => x[0] === 'FAIL');
console.log('SUMMARY pass=' + (out.length - fails.length) + ' fail=' + fails.length);
process.exit(fails.length ? 1 : 0);
