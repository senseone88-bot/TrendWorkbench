// news.mjs：個股／市場新聞（Google News RSS 優先，Yahoo Finance RSS／搜尋備援）
// 記憶體快取 3 分鐘，來源失敗時可回傳最後一次成功結果（stale）。
import { MarketError } from './market-data.mjs';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const RSS_HEADERS = { 'User-Agent': UA, 'Accept': 'application/rss+xml,application/xml,text/xml,*/*', 'Accept-Language': 'zh-TW,zh;q=0.9,en;q=0.6' };
const JSON_HEADERS = { 'User-Agent': UA, 'Accept': 'application/json,text/plain,*/*', 'Accept-Language': 'zh-TW,zh;q=0.9,en;q=0.6' };
const TTL = 3 * 60 * 1000;
const MAX_CACHE = 80;
const cache = new Map();

function decodeEntities(s) {
  return String(s == null ? '' : s)
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#0*39;|&apos;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/&#x([0-9a-fA-F]+);/g, function (m, h) { return String.fromCharCode(parseInt(h, 16)); })
    .replace(/&#(\d+);/g, function (m, d) { return String.fromCharCode(Number(d)); })
    .replace(/&amp;/g, '&');
}
function cleanText(value, max) {
  var t = String(value == null ? '' : value).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  t = decodeEntities(t);
  t = t.replace(/<[^>]*>/g, ' ');
  t = decodeEntities(t);
  t = t.replace(/\s+/g, ' ').trim();
  return max ? t.slice(0, max) : t;
}
function tagValue(block, name) {
  var m = block.match(new RegExp('<' + name + '(?:\\s[^>]*)?>([\\s\\S]*?)<\\/' + name + '>', 'i'));
  return m ? m[1] : '';
}
function parseRss(xml, limit) {
  var items = [], re = /<item>([\s\S]*?)<\/item>/gi, m;
  while ((m = re.exec(xml)) && items.length < limit) {
    var block = m[1];
    var title = cleanText(tagValue(block, 'title'), 200);
    var link = decodeEntities(tagValue(block, 'link')).trim();
    if (!title || !/^https?:\/\//i.test(link)) continue;
    var srcTag = block.match(/<source(?:\s[^>]*)?>([\s\S]*?)<\/source>/i);
    var source = srcTag ? cleanText(srcTag[1], 60) : '';
    if (!source) {
      var host = link.match(/^https?:\/\/([^\/?#]+)/i);
      source = host ? host[1].replace(/^www\./, '') : '新聞來源';
    }
    var pubRaw = tagValue(block, 'pubDate').trim();
    var pubDate = pubRaw ? new Date(pubRaw) : null;
    var publishedAt = pubDate && !isNaN(pubDate.getTime()) ? pubDate.toISOString() : '';
    var summary = cleanText(tagValue(block, 'description'), 240);
    if (summary && (summary === title || summary.indexOf(title) === 0 || title.indexOf(summary) === 0)) summary = '';
    var item = { title: title, link: link, source: source, publishedAt: publishedAt };
    if (summary) item.summary = summary;
    items.push(item);
  }
  return items;
}
function parseYahooNews(json, limit) {
  var arr = Array.isArray(json && json.news) ? json.news : [], out = [];
  for (var i = 0; i < arr.length && out.length < limit; i++) {
    var n = arr[i] || {};
    var title = cleanText(n.title, 200);
    var link = String(n.link || '').trim();
    if (!title || !/^https?:\/\//i.test(link)) continue;
    var t = Number(n.providerPublishTime);
    out.push({
      title: title, link: link,
      source: cleanText(n.publisher, 60) || 'Yahoo Finance',
      publishedAt: Number.isFinite(t) && t > 0 ? new Date(t * 1000).toISOString() : ''
    });
  }
  return out;
}
function pack(items) {
  var sources = [];
  items.forEach(function (it) { if (it.source && sources.indexOf(it.source) < 0) sources.push(it.source); });
  return { items: items, sources: sources.slice(0, 8) };
}
function yahooSymbol(market, symbol) {
  var s = String(symbol || '').toUpperCase();
  if (market === 'crypto' || market === 'perp') {
    var m = s.match(/^([A-Z0-9]{2,12})USDT$/);
    if (m) return m[1] + '-USD';
    if (/^[A-Z0-9]{2,12}USD$/.test(s) && s.length > 3) return s.slice(0, -3) + '-USD';
    return s;
  }
  return s;
}
function yahooRegion(market) {
  if (market === 'tw' || market === 'cnf') return { region: 'TW', lang: 'zh-Hant' };
  if (market === 'hk' || market === 'hkf') return { region: 'HK', lang: 'zh-Hant' };
  return { region: 'US', lang: 'en-US' };
}
function googleQuery(name, symbol) {
  var n = String(name || '').replace(/["\\]/g, '').trim();
  var s = String(symbol || '').replace(/["\\]/g, '').trim();
  if (n && s && n.toUpperCase() !== s.toUpperCase()) return '"' + n + '" OR "' + s + '"';
  return n || s;
}
function asyncFetch(url, headers) {
  return fetch(url, { headers: headers, redirect: 'follow', signal: AbortSignal.timeout(9000) }).then(function (res) {
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res;
  });
}
async function fetchText(url, headers) { return (await asyncFetch(url, headers)).text(); }
async function fetchJson(url, headers) { return (await asyncFetch(url, headers)).json(); }

async function byGoogleNews(q, limit) {
  var url = 'https://news.google.com/rss/search?q=' + encodeURIComponent(q) + '&hl=zh-TW&gl=TW&ceid=TW:zh-Hant';
  return pack(parseRss(await fetchText(url, RSS_HEADERS), limit));
}
async function byYahooRss(market, symbol, limit) {
  var rg = yahooRegion(market);
  var url = 'https://feeds.finance.yahoo.com/rss/2.0/headline?s=' + encodeURIComponent(yahooSymbol(market, symbol)) + '&region=' + rg.region + '&lang=' + rg.lang;
  return pack(parseRss(await fetchText(url, RSS_HEADERS), limit));
}
async function byYahooSearch(q, limit) {
  var url = 'https://query1.finance.yahoo.com/v1/finance/search?q=' + encodeURIComponent(q) + '&quotesCount=0&newsCount=' + limit + '&enableFuzzyQuery=false';
  return pack(parseYahooNews(await fetchJson(url, JSON_HEADERS), limit));
}

async function fetchByQuery(q, limit) {
  var failures = 0, first = null, result = { items: [], sources: [] };
  var sources = [
    function () { return byGoogleNews(q, limit); },
    function () { return byYahooSearch(q, limit); }
  ];
  for (var i = 0; i < sources.length; i++) {
    try {
      result = await sources[i]();
      if (result.items.length) return result;
    } catch (error) { failures++; if (!first) first = error; }
  }
  if (failures === sources.length) throw first || new Error('news unavailable');
  return result;
}
async function fetchBySymbol(market, symbol, name, limit) {
  var failures = 0, first = null, result = { items: [], sources: [] };
  var tasks = [
    function () { return byGoogleNews(googleQuery(name, symbol), limit); },
    function () { return byYahooRss(market, symbol, limit); },
    function () { return byYahooSearch(name || symbol, limit); }
  ];
  for (var i = 0; i < tasks.length; i++) {
    try {
      result = await tasks[i]();
      if (result.items.length) return result;
    } catch (error) { failures++; if (!first) first = error; }
  }
  if (failures === tasks.length) throw first || new Error('news unavailable');
  return result;
}
function remember(key, value) {
  cache.set(key, { expires: Date.now() + TTL, value: value });
  while (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
}

export async function getNews(params) {
  var q = String(params.get('q') || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  var rawSymbol = String(params.get('symbol') || '').trim().slice(0, 40);
  if (!q && !rawSymbol) throw new MarketError('缺少標的代碼或搜尋關鍵字。', 400);
  var market = String(params.get('market') || '').trim().slice(0, 20);
  var name = String(params.get('name') || '').trim().slice(0, 40);
  var limit = Number(params.get('limit') || 30);
  if (!Number.isFinite(limit) || !Number.isInteger(limit) || limit < 1) limit = 30;
  if (limit > 50) limit = 50;
  var refresh = params.get('refresh') === '1';
  var symbol = rawSymbol.toUpperCase();
  var key = q ? 'q:' + q.toLowerCase() + ':' + limit : 's:' + market + ':' + symbol + '_' + name + ':' + limit;
  var now = Date.now();
  var hit = cache.get(key);
  if (!refresh && hit && hit.expires > now) return Object.assign({}, hit.value, { cached: true, stale: false });
  try {
    var result = q ? await fetchByQuery(q, limit) : await fetchBySymbol(market, symbol, name, limit);
    if (!result.items.length && !q && name) {
      var alt = await fetchByQuery(name, limit);
      if (alt.items.length) result = alt;
    }
    var value = Object.assign(
      q ? { query: q } : { symbol: symbol, market: market, name: name },
      { items: result.items, sources: result.sources, fetchedAt: new Date().toISOString() }
    );
    remember(key, value);
    return Object.assign({}, value, { cached: false, stale: false });
  } catch (error) {
    if (hit && hit.value) return Object.assign({}, hit.value, { stale: true, cached: true });
    if (error instanceof MarketError) throw error;
    throw new MarketError('新聞來源暫時無法連線，請稍後再試。', 502);
  }
}
