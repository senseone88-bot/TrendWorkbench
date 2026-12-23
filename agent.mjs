// agent.mjs：圖表智能體的 AI 模型設定與代理呼叫（OpenAI 相容／Anthropic）
// 未設定金鑰時由前端改用本機規則分析；金鑰只存在本機 data/agent.json，回應一律遮罩。
import { mkdirSync, readFileSync, writeFileSync, renameSync, existsSync, unlinkSync, chmodSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { MarketError } from './market-data.mjs';

const PROVIDERS = {
  openai: { label: 'OpenAI（GPT）', protocol: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4.1-mini' },
  gemini: { label: 'Google Gemini（免費額度）', protocol: 'openai', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-2.5-flash-lite' },
  groq: { label: 'Groq（免費額度）', protocol: 'openai', baseUrl: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile' },
  openrouter: { label: 'OpenRouter（免費模型 :free）', protocol: 'openai', baseUrl: 'https://openrouter.ai/api/v1', model: 'meta-llama/llama-3.3-70b-instruct:free' },
  ollama: { label: 'Ollama（本機免費）', protocol: 'openai', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen3:8b' },
  anthropic: { label: 'Anthropic（Claude）', protocol: 'anthropic', baseUrl: 'https://api.anthropic.com', model: 'claude-sonnet-4-5' },
  custom: { label: '自訂（OpenAI 相容）', protocol: 'openai', baseUrl: '', model: '' }
};
const SYSTEM_PROMPT = [
  '你是「趨勢交易分析工具」內建圖表智能體，請一律使用繁體中文（台灣用語）。',
  '你會收到目前圖表的代碼、週期與即時技術分析摘要（均線位置、動能、量能、波動、近期高低點區）。',
  '摘要已註明實際的 K 線樣本數與日期範圍（獨立圖表預設載入 800 根 K 線），並附上最近 40 根 K 線；除非摘要明確標示樣本不足，不要自行假設只取得少量 K 線，也不要捏造樣本數。',
  '請只描述盤面事實：價格與均線的位置、指標數值、量能倍數、近期高低點區與觸及次數、波動幅度。列 2-5 點即可，語氣冷靜、不要誇大。',
  '不要判斷多空方向，不要輸出方向結論、總分或評等；不要建議買進、賣出、進場、出場、加碼、減碼；不要提供停損價、止損價、目標價或部位建議。',
  '使用者若問「該不該買賣」或要求方向結論時，同樣只回答盤面事實，並說明本工具不提供買賣建議。',
  '內容僅供技術面參考，不構成投資建議；不要編造摘要中沒有的數據或新聞。'
].join('\n');

// 輸出檢查：模型可能無視提示自行給出買賣建議或方向結論，命中即改用本機事實回覆。
// 軟體不對個別有價證券提供買賣價位、停損停利或方向結論（法遵）。
const ADVICE_PATTERNS = [
  /建議(?:買進|賣出|進場|出場|加碼|減碼|加倉|減倉|持有|停損|止損)/,
  /(?:可以|值得|應該|最好)(?:考慮)?(?:買進|賣出|進場|出場|持有)/,
  /(?:該不該|要不要|能不能)(?:買|賣|加碼|減碼)/,
  /(?:買進|賣出|進場|出場|加碼|減碼)(?:點|時機|位置)/,
  /(?:停損|止損|目標)價(?:設定|設定在|設定於|放在|為|在)/,
  /(?:部位|倉位)(?:建議|控制|宜)/,
  /(?:跟|照)(?:著|應)訊號做|依訊號(?:買|賣)/,
  /(?:偏多|偏空|強多|強空|看多|看空)(?:方向|格局|訊號|結構|結論)?/,
  /多空(?:偏向|結論|方向)/,
  /(?:訊號)?信心(?:度)?(?:為|是)?(?:高|中|低)/,
  /風險報酬比(?:為|是)\s*\d/
];

export function containsAdvice(text) {
  var t = String(text || '');
  for (var i = 0; i < ADVICE_PATTERNS.length; i++) {
    if (ADVICE_PATTERNS[i].test(t)) return true;
  }
  return false;
}

function maskKey(key) {
  if (!key) return '';
  if (key.length < 16) return '••••';
  return key.slice(0, 4) + '…' + key.slice(-4);
}
function normalize(saved) {
  var provider = saved && Object.prototype.hasOwnProperty.call(PROVIDERS, saved.provider) ? saved.provider : 'openai';
  var def = PROVIDERS[provider];
  return {
    provider: provider,
    baseUrl: String((saved && saved.baseUrl) || def.baseUrl || '').trim().replace(/\/+$/, ''),
    model: String((saved && saved.model) || def.model || '').trim(),
    apiKey: String((saved && saved.apiKey) || '')
  };
}
function baseUrlError(value) {
  var u;
  try { u = new URL(value); } catch (error) { return 'API 端點必須是有效的 http(s) 網址。'; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'API 端點必須是有效的 http(s) 網址。';
  var host = u.hostname.toLowerCase();
  var loopback = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  if (!loopback && u.protocol !== 'https:') return 'API 端點除了本機（localhost／127.0.0.1）以外必須使用 https。';
  var blocked = /^169\.254\./.test(host) || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host) || /^fe80:/i.test(host) ||
    host === '0.0.0.0' || host === '[::]' || host === 'metadata.google.internal' || host === 'instance-data' || /^metadata[.-]/i.test(host);
  if (!loopback && blocked) return 'API 端點不可指向 link-local 或中繼資料位址。';
  return '';
}

export function createAgentService({ dataDir }) {
  var file = join(dataDir, 'agent.json');
  var loadWarning = '';
  var config = load();
  function load() {
    try {
      if (existsSync(file)) {
        var raw = JSON.parse(readFileSync(file, 'utf8'));
        if (raw && typeof raw === 'object') return normalize(raw);
        loadWarning = 'agent.json 內容無效，已改用預設值（尚未覆寫原檔）';
      }
    } catch (error) {
      if (!(error && error.code === 'ENOENT')) {
        loadWarning = '無法讀取 agent.json' + (error && error.code ? '（' + error.code + '）' : '') + '，已改用預設值（尚未覆寫原檔）';
      }
    }
    return normalize({});
  }
  function persist(next) {
    var tmp = file + '.tmp';
    try {
      mkdirSync(dataDir, { recursive: true, mode: 0o700 });
      try { unlinkSync(tmp); } catch (error) {}
      writeFileSync(tmp, JSON.stringify(next), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      renameSync(tmp, file);
      if (process.platform !== 'win32') {
        try { chmodSync(dataDir, 0o700); } catch (error) {}
        try { chmodSync(file, 0o600); } catch (error) {}
      }
    } catch (error) {
      try { unlinkSync(tmp); } catch (e2) {}
      var code = error && error.code ? '（' + error.code + '）' : '';
      throw new MarketError('無法儲存智能體設定' + code + '，請檢查 data 目錄權限。', 500);
    }
  }
  function view() {
    return {
      provider: config.provider,
      baseUrl: config.baseUrl,
      model: config.model,
      hasKey: !!config.apiKey,
      keyMasked: maskKey(config.apiKey),
      configWarning: loadWarning || '',
      providers: Object.keys(PROVIDERS).map(function (id) {
        return { id: id, label: PROVIDERS[id].label, defaultBaseUrl: PROVIDERS[id].baseUrl, defaultModel: PROVIDERS[id].model };
      })
    };
  }
  function save(body) {
    body = body && typeof body === 'object' ? body : {};
    var provider;
    if (body.provider !== undefined && body.provider !== null && body.provider !== '') {
      if (typeof body.provider !== 'string' || !Object.prototype.hasOwnProperty.call(PROVIDERS, body.provider)) throw new MarketError('不支援的 AI 供應商。', 400);
      provider = body.provider;
    } else provider = config.provider;
    var def = PROVIDERS[provider];
    var switched = provider !== config.provider;
    var baseUrl = body.baseUrl !== undefined ? String(body.baseUrl || '').trim() : (switched ? def.baseUrl : config.baseUrl);
    var model = body.model !== undefined ? String(body.model || '').trim() : (switched ? def.model : config.model);
    baseUrl = baseUrl.replace(/\/+$/, '');
    if (baseUrl) { var urlError = baseUrlError(baseUrl); if (urlError) throw new MarketError(urlError, 400); }
    if (baseUrl.length > 300) throw new MarketError('API 端點過長。', 400);
    if (model.length > 120) throw new MarketError('模型名稱過長。', 400);
    if (!baseUrl) baseUrl = def.baseUrl;
    if (!model) model = def.model;
    if (!baseUrl || !model) throw new MarketError('請填寫 API 端點與模型名稱。', 400);
    var apiKey = config.apiKey;
    if (body.clearKey === true) apiKey = '';
    else if (typeof body.apiKey === 'string' && body.apiKey.trim()) {
      apiKey = body.apiKey.trim();
      if (apiKey.length > 400) throw new MarketError('API 金鑰過長。', 400);
      if (/\s/.test(apiKey)) throw new MarketError('API 金鑰格式無效。', 400);
    }
    var next = { provider: provider, baseUrl: baseUrl, model: model, apiKey: apiKey };
    if (loadWarning && existsSync(file)) { try { copyFileSync(file, file + '.bak'); } catch (error) {} }
    persist(next);
    config = next;
    loadWarning = '';
    return view();
  }
  function cleanMessages(list) {
    if (!Array.isArray(list)) return [];
    var out = list.slice(-12).map(function (item) {
      if (!item || (item.role !== 'user' && item.role !== 'assistant')) return null;
      var content = String(item.content || '').trim().slice(0, 4000);
      return content ? { role: item.role, content: content } : null;
    }).filter(Boolean);
    while (out.length && out[0].role !== 'user') out.shift();
    return out;
  }
  function buildContextText(ctx) {
    ctx = ctx && typeof ctx === 'object' ? ctx : {};
    var lines = [];
    lines.push('代碼：' + String(ctx.symbol || '—').slice(0, 30) + '（' + String(ctx.name || '').slice(0, 40) + '）');
    lines.push('市場：' + String(ctx.market || '—').slice(0, 20) + ' · 週期：' + String(ctx.interval || '—').slice(0, 12));
    var bars = Number(ctx.bars);
    if (Number.isFinite(bars) && bars > 0) {
      var range = ctx.rangeFrom ? '（' + String(ctx.rangeFrom).slice(0, 19).replace('T', ' ') + ' ~ ' + String(ctx.rangeTo || '').slice(0, 19).replace('T', ' ') + ' UTC）' : '';
      lines.push('K 線樣本：' + bars + ' 根' + range);
    }
    var summary = String(ctx.summary || '').trim().slice(0, 6000);
    if (summary) lines.push('技術分析摘要：\n' + summary);
    var recent = String(ctx.recentBars || '').trim().slice(0, 3500);
    if (recent) lines.push('最近 K 線（由舊到新，格式：日期 時間 O H L C V）：\n' + recent);
    return lines.join('\n');
  }
  async function readLimitedText(res, maxBytes) {
    if (!res || !res.body) return '';
    var reader = res.body.getReader(), chunks = [], size = 0;
    try {
      while (true) {
        var part = await reader.read();
        if (part.done) break;
        chunks.push(part.value); size += part.value.length;
        if (size > maxBytes) { try { await reader.cancel(); } catch (error) {} break; }
      }
    } finally { try { reader.releaseLock(); } catch (error) {} }
    return Buffer.concat(chunks.map(function (c) { return Buffer.from(c); })).toString('utf8').slice(0, maxBytes);
  }
  async function parseJsonResponse(res) {
    var raw = await readLimitedText(res, 1024 * 1024);
    try { return JSON.parse(raw); } catch (error) {
      throw new MarketError('AI 模型回應格式無效（非 JSON），請確認端點路徑與模型是否正確。', 502);
    }
  }
  async function callOpenAI(system, messages) {
    var url = config.baseUrl + '/chat/completions';
    var res = await fetch(url, {
      method: 'POST', redirect: 'error',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + config.apiKey },
      body: JSON.stringify({ model: config.model, messages: [{ role: 'system', content: system }].concat(messages), max_tokens: 900, temperature: 0.3 }),
      signal: AbortSignal.timeout(45000)
    });
    if (!res.ok) throw await httpError(res);
    var data = await parseJsonResponse(res);
    var text = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
    if (Array.isArray(text)) text = text.map(function (p) { return p && p.text ? p.text : ''; }).join('');
    return String(text || '');
  }
  async function callAnthropic(system, messages) {
    var url = config.baseUrl + '/v1/messages';
    var res = await fetch(url, {
      method: 'POST', redirect: 'error',
      headers: { 'Content-Type': 'application/json', 'x-api-key': config.apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: config.model, max_tokens: 900, system: system, messages: messages }),
      signal: AbortSignal.timeout(45000)
    });
    if (!res.ok) throw await httpError(res);
    var data = await parseJsonResponse(res);
    var parts = data && Array.isArray(data.content) ? data.content : [];
    return parts.map(function (p) { return p && p.type === 'text' ? p.text : ''; }).join('');
  }
  async function upstreamDetail(res) {
    var raw = '';
    try { raw = await readLimitedText(res, 8192); } catch (error) { return ''; }
    var detail = '';
    try {
      var j = JSON.parse(raw);
      if (Array.isArray(j)) j = j[0];
      var e = j && j.error !== undefined ? j.error : j;
      if (typeof e === 'string') detail = e;
      else if (e && typeof e === 'object') detail = String(e.message || e.msg || e.detail || '');
      if (!detail && j && typeof j.message === 'string') detail = j.message;
    } catch (error) { detail = raw; }
    detail = String(detail || '').replace(/\s+/g, ' ').trim().slice(0, 180);
    if (detail && config.apiKey && detail.indexOf(config.apiKey) >= 0) detail = detail.split(config.apiKey).join('***');
    return detail ? '（上游訊息：' + detail + '）' : '';
  }
  async function httpError(res) {
    var status = res.status;
    var tail = '';
    try { tail = await upstreamDetail(res); } catch (error) {}
    if (status === 402) return new MarketError('AI 模型額度或餘額不足（HTTP 402）：此站點要求加值或付費方案，請改用免費模型（例如 OpenRouter 的 :free、Google Gemini、Groq 或本機 Ollama），或到該站點加值後再試。' + tail, 502);
    if (status === 401 || status === 403) return new MarketError('AI 模型金鑰無效或權限不足（HTTP ' + status + '）。' + tail, 502);
    if (status === 429) return new MarketError('AI 模型請求過於頻繁或額度不足（HTTP 429），請稍後再試。' + tail, 502);
    if (status === 404) return new MarketError('AI 模型端點或模型名稱不存在（HTTP 404），請檢查設定。' + tail, 502);
    return new MarketError('AI 模型回應失敗（HTTP ' + status + '）；請檢查模型名稱、端點與帳號方案。' + tail, 502);
  }
  async function chat(body) {
    if (!config.apiKey) throw new MarketError('尚未設定 AI 模型金鑰；可使用本機分析模式，或先在智能體設定填入金鑰。', 400);
    body = body && typeof body === 'object' ? body : {};
    var messages = cleanMessages(body.messages);
    if (!messages.length || messages[messages.length - 1].role !== 'user') throw new MarketError('請輸入要詢問智能體的問題。', 400);
    var system = SYSTEM_PROMPT + (body.context ? '\n\n=== 目前圖表摘要 ===\n' + buildContextText(body.context) : '');
    var text;
    try {
      var def = Object.prototype.hasOwnProperty.call(PROVIDERS, config.provider) ? PROVIDERS[config.provider] : PROVIDERS.custom;
      text = def.protocol === 'anthropic' ? await callAnthropic(system, messages) : await callOpenAI(system, messages);
    } catch (error) {
      if (error instanceof MarketError) throw error;
      if (error && (error.name === 'TimeoutError' || error.name === 'AbortError')) throw new MarketError('AI 模型回應逾時，請稍後再試或改用本機分析。', 504);
      var why = error && error.cause && (error.cause.code || error.cause.message) ? String(error.cause.code || error.cause.message) : (error && error.message ? String(error.message) : '');
      throw new MarketError('無法連線 AI 模型端點，請檢查網路或設定。' + (why ? '（' + why.slice(0, 100) + '）' : ''), 502);
    }
    text = String(text || '').trim().slice(0, 6000);
    if (!text) throw new MarketError('AI 模型沒有回覆內容，請再試一次。', 502);
    if (containsAdvice(text)) {
      // 模型自行給出買賣建議或方向結論：改回本機事實內容
      var factual = buildContextText(body.context || {});
      text = '（依本工具的規則，僅提供盤面事實，不提供買賣建議、停損價或目標價。）\n' +
        (factual ? factual + '\n' : '') +
        '若要一次看完盤面事實整理，請使用「快速分析」。';
      return { ok: true, reply: text, provider: config.provider, model: config.model, filtered: true };
    }
    return { ok: true, reply: text, provider: config.provider, model: config.model };
  }
  return { view: view, save: save, chat: chat };
}
