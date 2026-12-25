// cloud-client.mjs：雲端功能的可插拔客戶端（階段 0：可插拔地基）
//
// 設計原則（與「雲端功能實作規格.md」§0 的不變量對應）：
//   INV-1／INV-2：mode=local 時本機行為與未啟用雲端時完全相同，不發出任何雲端請求。
//   INV-2：雲端不可用時降級為純本機，且不得改寫本機既有資料（同步是「合併」不是「覆蓋」）。
//   INV-3：金鑰與裝置 token 永不由這個模組上傳；token 不進網址、不進錯誤訊息、不進日誌。
//
// 本模組只處理「設定與連線」，不含任何同步邏輯（同步屬於階段 2）。
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const SCHEMA = 1;
const MODES = ['local', 'cloud'];
const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const DEFAULT_TIMEOUT_MS = 15000;

// 雲端不可用一律用這個錯誤型別，讓呼叫端能明確降級為純本機而不是誤判成程式錯誤。
export class CloudUnavailable extends Error {
  constructor(message, cause) {
    super(message);
    this.name = 'CloudUnavailable';
    this.code = 'CLOUD_UNAVAILABLE';
    if (cause) this.cause = cause;
  }
}

// 端點規則與 agent.mjs 的 baseUrlError() 對齊：非本機一律 https；
// 拒絕 link-local、保留位址與雲端中繼資料位址（避免把雲端端點設成 SSRF 跳板）。
export function endpointError(value) {
  const raw = String(value == null ? '' : value).trim();
  if (!raw) return '尚未設定雲端端點。';
  let u;
  try { u = new URL(raw); }
  catch (error) { return '雲端端點必須是有效的 http(s) 網址。'; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return '雲端端點必須是有效的 http(s) 網址。';
  const host = u.hostname.toLowerCase();
  const loopback = LOOPBACK.has(host);
  if (!loopback && u.protocol !== 'https:') return '雲端端點除了本機（localhost／127.0.0.1）以外必須使用 https。';
  const blocked = /^169\.254\./.test(host) || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host) || /^fe80:/i.test(host) ||
    host === '0.0.0.0' || host === '[::]' || host === 'metadata.google.internal' || host === 'instance-data' || /^metadata[.-]/i.test(host);
  if (!loopback && blocked) return '雲端端點不可指向 link-local 或中繼資料位址。';
  return '';
}

export function createCloudClient({ dataDir, fetchImpl = (...args) => fetch(...args), now = () => Date.now(), timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const file = join(dataDir, 'cloud.json');
  let loadWarning = '';

  function defaults() {
    return {
      schema: SCHEMA,
      mode: 'local',
      endpoint: '',
      deviceToken: '',
      deviceId: '',
      // 警示歸屬：local＝本機引擎判定；cloud＝交給雲端排程（本機不重複觸發）。
      // 階段 0 固定為 local；階段 1 起才允許切成 cloud，且必須先確認雲端可連線。
      alertsOwner: 'local',
      lastSyncAt: null,
      lastError: null,
      updatedAt: null
    };
  }

  function normalize(raw) {
    const base = defaults();
    if (!raw || typeof raw !== 'object') return base;
    return {
      schema: SCHEMA,
      mode: MODES.includes(raw.mode) ? raw.mode : base.mode,
      endpoint: typeof raw.endpoint === 'string' ? raw.endpoint.trim().replace(/\/+$/, '') : '',
      deviceToken: typeof raw.deviceToken === 'string' ? raw.deviceToken : '',
      deviceId: typeof raw.deviceId === 'string' ? raw.deviceId : '',
      alertsOwner: raw.alertsOwner === 'cloud' ? 'cloud' : 'local',
      lastSyncAt: typeof raw.lastSyncAt === 'string' ? raw.lastSyncAt : null,
      lastError: typeof raw.lastError === 'string' ? raw.lastError : null,
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null
    };
  }

  function readConfig() {
    loadWarning = '';
    try {
      if (existsSync(file)) {
        const raw = JSON.parse(readFileSync(file, 'utf8'));
        if (raw && typeof raw === 'object') return normalize(raw);
        loadWarning = 'cloud.json 內容無效，已改用預設值（尚未覆寫原檔）';
      }
    } catch (error) {
      if (!(error && error.code === 'ENOENT')) {
        loadWarning = '無法讀取 cloud.json' + (error && error.code ? '（' + error.code + '）' : '') + '，已改用預設值（尚未覆寫原檔）';
      }
    }
    return defaults();
  }

  function writeConfig(next) {
    const tmp = file + '.tmp';
    try {
      mkdirSync(dataDir, { recursive: true, mode: 0o700 });
      try { unlinkSync(tmp); } catch (error) {}
      writeFileSync(tmp, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      renameSync(tmp, file);
      if (process.platform !== 'win32') {
        try { chmodSync(dataDir, 0o700); } catch (error) {}
        try { chmodSync(file, 0o600); } catch (error) {}
      }
    } catch (error) {
      try { unlinkSync(tmp); } catch (e2) {}
      throw new CloudUnavailable('無法儲存雲端設定' + (error && error.code ? '（' + error.code + '）' : '') + '，請檢查 data 目錄權限。', error);
    }
  }

  // 啟動時確保設定檔存在；既有檔案（含損壞檔）一律不覆寫。
  function ensureConfig() {
    if (existsSync(file)) return readConfig();
    const base = defaults();
    try {
      writeConfig(base);
    } catch (error) {
      loadWarning = '無法建立 cloud.json：' + (error && error.message ? error.message : '未知錯誤');
    }
    return base;
  }

  function status() {
    const config = readConfig();
    const endpointProblem = config.endpoint ? endpointError(config.endpoint) : '';
    const enabled = config.mode === 'cloud' && !!config.endpoint && !endpointProblem;
    return {
      mode: config.mode,
      enabled,
      endpoint: config.endpoint,
      endpointProblem,
      // 只回報「有沒有設定」，不把 token 原文交出去（規格 §6.2）
      deviceTokenSet: !!config.deviceToken,
      deviceId: config.deviceId,
      alertsOwner: config.alertsOwner,
      lastSyncAt: config.lastSyncAt,
      lastError: config.lastError,
      updatedAt: config.updatedAt,
      warning: loadWarning
    };
  }

  function isEnabled() {
    return status().enabled;
  }

  function setMode(mode) {
    const next = String(mode == null ? '' : mode).trim().toLowerCase();
    if (!MODES.includes(next)) throw new CloudUnavailable('雲端模式只能是 local 或 cloud。');
    const config = readConfig();
    if (next === 'cloud') {
      const problem = endpointError(config.endpoint);
      if (problem) throw new CloudUnavailable(problem);
    }
    const updated = { ...config, mode: next, updatedAt: new Date(now()).toISOString() };
    writeConfig(updated);
    return normalize(updated);
  }

  // 警示歸屬切成 cloud 前必須確認雲端已啟用且端點可用，否則本機警示會無聲消失。
  function setAlertsOwner(owner) {
    const next = String(owner == null ? '' : owner).trim().toLowerCase();
    if (next !== 'local' && next !== 'cloud') throw new CloudUnavailable('警示歸屬只能是 local 或 cloud。');
    if (next === 'cloud' && !isEnabled()) throw new CloudUnavailable('雲端尚未啟用，不能把警示交給雲端排程。');
    const config = readConfig();
    const updated = { ...config, alertsOwner: next, updatedAt: new Date(now()).toISOString() };
    writeConfig(updated);
    return normalize(updated);
  }

  function setEndpoint(endpoint) {
    const value = String(endpoint == null ? '' : endpoint).trim().replace(/\/+$/, '');
    const problem = endpointError(value);
    if (problem) throw new CloudUnavailable(problem);
    const config = readConfig();
    const updated = { ...config, endpoint: value, updatedAt: new Date(now()).toISOString() };
    writeConfig(updated);
    return normalize(updated);
  }

  // 唯一會對外連線的入口。三道關卡：
  //   1. mode 不是 cloud → 直接丟出 CloudUnavailable，完全不碰 fetch（離線零對外請求）
  //   2. 端點不合法 → 同樣不連線
  //   3. 連線失敗 → 一律轉成 CloudUnavailable，且不寫任何本機資料
  async function request(path, options = {}) {
    const config = readConfig();
    if (config.mode !== 'cloud') throw new CloudUnavailable('雲端功能未啟用（mode=local）。');
    if (!config.endpoint) throw new CloudUnavailable('尚未設定雲端端點。');
    const problem = endpointError(config.endpoint);
    if (problem) throw new CloudUnavailable(problem);

    const suffix = String(path == null ? '' : path);
    const url = config.endpoint + (suffix.startsWith('/') ? suffix : '/' + suffix);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : timeoutMs);
    let response;
    try {
      response = await fetchImpl(url, {
        method: options.method || 'GET',
        headers: Object.assign({ Accept: 'application/json' }, options.headers || {}),
        body: options.body === undefined ? undefined : (typeof options.body === 'string' ? options.body : JSON.stringify(options.body)),
        signal: controller.signal
      });
    } catch (error) {
      // 連線失敗不得改寫本機既有資料；這裡只往上丟可辨識的錯誤。
      throw new CloudUnavailable('無法連線到雲端服務，請稍後再試。', error);
    } finally {
      clearTimeout(timer);
    }
    let text = '';
    try { text = await response.text(); } catch (error) { text = ''; }
    let data = {};
    if (text) {
      try { data = JSON.parse(text); }
      catch (error) { if (response.ok) throw new CloudUnavailable('雲端回應格式無效。', error); }
    }
    if (!response.ok) throw new CloudUnavailable((data && data.error) || ('雲端服務錯誤（HTTP ' + response.status + '）'));
    return data;
  }

  ensureConfig();

  return {
    file,
    readConfig,
    writeConfig,
    status,
    isEnabled,
    setMode,
    setEndpoint,
    setAlertsOwner,
    request
  };
}
