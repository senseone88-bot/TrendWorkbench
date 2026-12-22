import { mkdirSync, lstatSync, chmodSync, readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

// Only this documented Data GET is reachable. No quote, approval, signing,
// broadcasting, custom host or automatic scanner calls in this connector.
export const AVE_CHECKS = Object.freeze({
  data: { url: 'https://prod.ave-api.com/v2/tokens/0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c-bsc', header: 'X-API-KEY' },
});
export class AveError extends Error {
  constructor(code, message, status = 400, retryAt) {
    super(message); this.code = code; this.status = status;
    if (Number.isSafeInteger(retryAt) && retryAt > 0) this.retryAt = retryAt;
  }
}
const failure = (code, message, status) => { throw new AveError(code, message, status); };
const keyValue = value => {
  if (typeof value !== 'string' || !/^[\x21-\x7e]{8,1024}$/.test(value.trim()))
    failure('AVE_KEY', '請填寫 AVE API Key，不是錢包私鑰或助記詞');
  return value.trim();
};
const object = value => value && typeof value === 'object' && !Array.isArray(value);
export function validateAveCheck(kind, body) {
  if (kind === 'data') {
    const token = body?.data?.token, price = token?.current_price_usd;
    if (body?.status !== 1 || !object(token) || token.chain !== 'bsc'
      || !['number', 'string'].includes(typeof price) || !String(price).trim()
      || !Number.isFinite(Number(price)) || Number(price) <= 0
      || (token.token !== undefined && (typeof token.token !== 'string' || token.token.toLowerCase() !== '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c')))
      failure('AVE_SCHEMA', 'AVE 行情回應未通過校驗', 502);
  } else failure('AVE_KIND', '未知 AVE 介面型別');
}
export function createAveSettings({ directory, fetchImpl = fetch, now = Date.now, verifyData, onChange = () => {}, verificationTimeoutMs = 20000 }) {
  if (!Number.isSafeInteger(verificationTimeoutMs) || verificationTimeoutMs < 1 || verificationTimeoutMs > 20000) throw new Error('Invalid verification deadline');
  const file = join(directory, 'ave-credentials.json');
  let key = '', health = {}, busy = false, nextAt = 0;
  try {
    if (!lstatSync(directory).isDirectory()) throw new Error('Invalid AVE configuration directory');
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 4096) throw new Error('Invalid AVE configuration');
    chmodSync(file, 0o600);
    const value = JSON.parse(readFileSync(file, 'utf8'));
    if (value.schema === 2 && typeof value.key === 'string') {
      key = value.key ? keyValue(value.key) : '';
    } else throw new Error('Invalid AVE configuration');
  } catch (e) {
    if (e.code !== 'ENOENT') throw new Error('AVE 本機配置無法讀取；原檔案保留');
  }
  const save = updated => {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (lstatSync(directory).isSymbolicLink()) throw new Error('Invalid configuration directory');
    chmodSync(directory, 0o700);
    const temporary = join(directory, 'ave-credentials-' + randomUUID() + '.tmp');
    try {
      writeFileSync(temporary, JSON.stringify({ schema: 2, key: updated }), { mode: 0o600, flag: 'wx' });
      renameSync(temporary, file);
    } catch (error) {
      if (error.code !== 'EEXIST') try { unlinkSync(temporary); } catch {}
      throw error;
    }
    key = updated;
  };
  const snapshot = () => ({
    configured: Boolean(key), hasStoredKey: Boolean(key),
    data: { configured: Boolean(key), status: 'untested', ...health.data },
    trade: { configured: false, status: 'disabled' },
    executionReady: false,
    executionReason: '僅接入 AVE 行情；沒有連線錢包、簽名或下單能力',
  });
  const verificationResult = verified => {
    const estimatedCu = Number.isSafeInteger(verified?.estimatedCu) && verified.estimatedCu >= 0 && verified.estimatedCu <= 1000
      ? verified.estimatedCu : null;
    return { status: 'connected', checkedAt: now(), estimatedCu,
      message: estimatedCu === null ? '行情介面測試通過；不代表可下單'
        : '行情介面測試通過；本次請求估算 ' + estimatedCu + ' CU，不代表可下單' };
  };
  const safeError = e => {
    // The injected shared client may use a different error class. Never return
    // its raw message, request URL, body, headers or credential fingerprint.
    const codes = {
      AVE_AUTH: ['AVE_AUTH', 'AVE 行情 Key 或權限未通過', 400],
      AVE_RATE_LIMIT: ['AVE_RATE_LIMIT', 'AVE 已限流，請等待冷卻後再測試', 429],
      AVE_RATE_LIMITED: ['AVE_RATE_LIMIT', 'AVE 已限流，請等待冷卻後再測試', 429],
      AVE_WAIT: ['AVE_WAIT', '掃描佇列或請求間隔尚未空閒，暫未測試 Key', 429],
      AVE_QUOTA: ['AVE_QUOTA', 'AVE 配額不足；不會自動購買', 429],
      AVE_BUDGET: ['AVE_BUDGET', 'AVE 本機每日行情預算已用完', 429],
      AVE_HOURLY_BUDGET: ['AVE_HOURLY_BUDGET', 'AVE 本機小時預算已用完，等待下一小時', 429],
      AVE_TOTAL_BUDGET: ['AVE_TOTAL_BUDGET', 'AVE 本機累計預算已用完，請核對額度設定', 429],
      AVE_DISCOVERY_RESERVE: ['AVE_DISCOVERY_RESERVE', '當前額度或恢復視窗優先保留給掃描，暫未測試 Key', 429],
      AVE_BUDGET_STORE: ['AVE_STORAGE', 'AVE 本機行情預算無法安全儲存', 503],
      AVE_SCHEMA: ['AVE_SCHEMA', 'AVE 行情回應未通過校驗', 502],
      AVE_SIZE: ['AVE_SCHEMA', 'AVE 行情回應未通過校驗', 502],
      AVE_TIMEOUT: ['AVE_TIMEOUT', 'AVE 行情連線超時', 504],
      AVE_NETWORK: ['AVE_NETWORK', '無法訪問 AVE 行情服務，請檢查網路或代理', 502],
      AVE_UPSTREAM: ['AVE_UPSTREAM', 'AVE 行情服務暫不可用，請稍後重試', 502],
      AVE_CHANGED: ['AVE_CHANGED', 'AVE 配置已變化，本次測試未採用', 409],
      AVE_ABORTED: ['AVE_ABORTED', 'AVE 行情測試已取消', 409],
      AVE_DISABLED: ['AVE_DISABLED', 'AVE 行情訪問已暫停', 409],
      AVE_BUSY: ['AVE_BUSY', 'AVE 行情佇列已滿，請稍後再試', 429],
    };
    const value = codes[e?.code] || (e?.name === 'TimeoutError' ? codes.AVE_TIMEOUT
      : e?.name === 'AbortError' ? codes.AVE_ABORTED : ['AVE_CONNECT', 'AVE 測試未完成，請檢視連線診斷', 502]);
    const retryAt = Number.isSafeInteger(e?.retryAt) && e.retryAt > now() && e.retryAt <= now() + 366 * 86400000 ? e.retryAt : undefined;
    return new AveError(...value, retryAt);
  };
  const changed = reason => {
    try { onChange({ reason }); } catch { failure('AVE_RELOAD', 'AVE 配置已儲存，但掃描器重新整理未完成；請重啟程式', 503); }
  };
  async function check(kind, candidate, signal) {
    const endpoint = AVE_CHECKS[kind];
    const response = await fetchImpl(endpoint.url, { method: 'GET', headers: { [endpoint.header]: candidate, Accept: 'application/json' },
      redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]) });
    if ([401, 403].includes(response.status)) failure('AVE_AUTH', 'AVE Key 或該介面權限未通過', 400);
    if (response.status === 429) { nextAt = now() + 60000; throw new AveError('AVE_RATE_LIMIT', 'AVE 已限流，請等待冷卻後再測試', 429, nextAt); }
    if (!response.ok) failure('AVE_UPSTREAM', 'AVE 服務暫不可用', 502);
    if (Number(response.headers?.get('content-length')) > 1_000_000) failure('AVE_SCHEMA', 'AVE 回應過大，已停止讀取', 502);
    let content = '';
    for await (const chunk of response.body) {
      content += Buffer.from(chunk).toString('utf8');
      if (Buffer.byteLength(content) > 1_000_000) failure('AVE_SCHEMA', 'AVE 回應過大，已停止讀取', 502);
    }
    let data; try { data = JSON.parse(content); } catch { failure('AVE_SCHEMA', 'AVE 返回內容無法解析', 502); }
    validateAveCheck(kind, data);
    return { estimatedCu: 5 };
  }
  async function configure(body, checkAuthority = () => {}, { signal } = {}) {
    if (!object(body) || Object.keys(body).some(k => k !== 'key')) failure('AVE_INPUT', 'AVE 配置格式錯誤，請重新整理頁面');
    const candidate = body.key === '' || body.key === undefined ? key : keyValue(body.key);
    if (!candidate) failure('AVE_KEY', '請先填寫 AVE API Key');
    if (busy) failure('AVE_BUSY', 'AVE 測試正在進行，請稍候', 409);
    if (nextAt > now()) throw new AveError('AVE_COOLDOWN', 'AVE 請求冷卻中，請稍後再試', 429, nextAt);
    if (signal?.aborted) failure('AVE_ABORTED', 'AVE 行情測試已取消', 409);
    checkAuthority();
    busy = true; nextAt = now() + 2000;
    const deadline = AbortSignal.timeout(verificationTimeoutMs);
    const verificationSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
    const assertActive = () => {
      if (signal?.aborted) failure('AVE_ABORTED', 'AVE 行情測試已取消', 409);
      if (deadline.aborted) failure('AVE_TIMEOUT', 'AVE 行情連線超時', 504);
      checkAuthority();
    };
    let onAbort;
    try {
      let result;
      assertActive();
      try {
        const aborted = new Promise((_, reject) => {
          onAbort = () => reject(new AveError(signal?.aborted ? 'AVE_ABORTED' : 'AVE_TIMEOUT',
            signal?.aborted ? 'AVE 行情測試已取消' : 'AVE 行情連線超時', signal?.aborted ? 409 : 504));
          verificationSignal.addEventListener('abort', onAbort, { once: true });
          if (verificationSignal.aborted) onAbort();
        });
        const operation = typeof verifyData === 'function'
          ? Promise.resolve().then(() => { assertActive(); return verifyData(candidate, { signal: verificationSignal }); })
          : check('data', candidate, verificationSignal);
        const verified = await Promise.race([operation, aborted]);
        if (verified === false) failure('AVE_SCHEMA', 'AVE 行情回應未通過校驗', 502);
        result = verificationResult(verified);
      } catch (error) {
        const safe = safeError(error);
        if (safe.code === 'AVE_RATE_LIMIT') nextAt = Math.max(now() + 60_000, safe.retryAt || 0);
        else if (['AVE_WAIT', 'AVE_DISCOVERY_RESERVE', 'AVE_BUDGET', 'AVE_HOURLY_BUDGET', 'AVE_QUOTA'].includes(safe.code)
          && safe.retryAt) nextAt = Math.max(nextAt, safe.retryAt);
        checkAuthority();
        const deferred = ['AVE_WAIT', 'AVE_BUSY', 'AVE_RATE_LIMIT', 'AVE_QUOTA', 'AVE_BUDGET', 'AVE_HOURLY_BUDGET',
          'AVE_TOTAL_BUDGET', 'AVE_DISCOVERY_RESERVE'].includes(safe.code);
        if (candidate === key) health = { data: { status: deferred ? 'waiting' : 'error', checkedAt: now(),
          message: safe.message, code: safe.code, retryAt: safe.retryAt || null } };
        throw safe;
      }
      assertActive();
      // Data verification is mandatory. No trade capability can rescue a failure.
      try { save(candidate); } catch { failure('AVE_STORAGE', 'AVE 本機儲存失敗，原 Key 保留', 503); }
      health = { data: result };
      changed('configured');
      return snapshot();
    } finally { if (onAbort) verificationSignal.removeEventListener('abort', onAbort); busy = false; }
  }
  function remove(body) {
    if (!object(body) || Object.keys(body).length) failure('AVE_INPUT', 'AVE 配置格式錯誤，請重新整理頁面');
    if (busy) failure('AVE_BUSY', '請等待當前 AVE 測試結束再移除', 409);
    try { save(''); } catch { failure('AVE_STORAGE', 'AVE 本機儲存失敗，原 Key 保留', 503); }
    health = {}; changed('removed');
    return snapshot();
  }
  return { snapshot, configure, remove, getKey: () => key };
}
