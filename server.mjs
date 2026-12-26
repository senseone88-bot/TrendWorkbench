import http from 'node:http';
import { createHash } from 'node:crypto';
import zlib from 'node:zlib';
import { fork } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { dirname, resolve, relative, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MarketError, getCandles, getOlderHistory, getWorkbenchLiveQuote, getBtcDfv, getJournalMinutes, getSpotFlow, getBattleTape, searchInstruments, parseMarket, parseSearchMarket, parseInterval, normalizeSymbol, latestHistoryGap, resetMarketNetworkFailures } from './market-data.mjs';
import { createNetworkRouteMonitor } from './network-bootstrap.mjs';
import { createHistoryCache } from './history-cache.mjs';
import { createAlertEngine } from './alert-engine.mjs';
import { createTickSource } from './tick-source.mjs';
import { createPaperEngine } from './paper-engine.mjs';
import { createQuantService } from './quant.mjs';
import { createSymbolDirectory } from './symbols.mjs';
import { getNews } from './news.mjs';
import { createAgentService } from './agent.mjs';
import { createCloudClient } from './cloud-client.mjs';
import { createUpdater } from './updater.mjs';

// Market adapters perform no requests at module load. Configure the existing
// user network route before starting the listener or making any market request.
const checkNetworkRoute=createNetworkRouteMonitor({onRouteChange:resetMarketNetworkFailures});
await checkNetworkRoute();

async function marketRequest(load){
  const route=await checkNetworkRoute();
  try{return await load();}catch(error){
    if(error instanceof MarketError&&error.status<500)throw error;
    // Retry once if the OS route changed during the failed request.
    if((await checkNetworkRoute(true)).revision===route.revision)throw error;
    return load();
  }
}

const appRoot=dirname(fileURLToPath(import.meta.url));
const publicRoot=resolve(appRoot,'public');
// The packager replaces this literal. An old process must never read a new
// release identity from files that were replaced while it was running.
const buildId='714b6c29b93cf826356484a06d320d2992a098127a940753ce7250b4ea307d5c';
const portIndex=process.argv.indexOf('--port');
const requestedPort=portIndex<0?43137:Number(process.argv[portIndex+1]);
if(!Number.isInteger(requestedPort)||(requestedPort!==0&&requestedPort<1024)||requestedPort>65535)throw new Error('Invalid local port');
let port,origin;
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.ico':'image/x-icon','.png':'image/png','.json':'application/json; charset=utf-8','.mp3':'audio/mpeg','.wav':'audio/wav','.txt':'text/plain; charset=utf-8'};
const json=(res,status,value)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(value));};
// 大型清單回應改用 gzip，避免長時間佔用瀏覽器連線
const jsonGz=(res,req,status,value)=>{const body=Buffer.from(JSON.stringify(value),'utf8');const enc=String((req&&req.headers&&req.headers['accept-encoding'])||'');if(/gzip/i.test(enc)){const packed=zlib.gzipSync(body);res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','Content-Encoding':'gzip','Content-Length':packed.length});res.end(packed);return;}res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','Content-Length':body.length});res.end(body);};
const windows=new Set();
const archive=createHistoryCache({getCandles,getOlderHistory,latestHistoryGap});
const featureDataDir=process.env.TREND_WORKBENCH_DATA?resolve(process.env.TREND_WORKBENCH_DATA):resolve(appRoot,'data');
const ticks=createTickSource();
const alerts=createAlertEngine({dataDir:featureDataDir,getCandles,getTick:ticks,getLiveQuote:getWorkbenchLiveQuote,normalizeSymbol,parseMarket});
const paper=createPaperEngine({dataDir:featureDataDir,getCandles,getWorkbenchLiveQuote,normalizeSymbol,parseMarket});
const quant=createQuantService({dataDir:featureDataDir,getCandles,normalizeSymbol,parseMarket});
const symbols=createSymbolDirectory({dataDir:featureDataDir});
const agent=createAgentService({dataDir:featureDataDir});
// 雲端可插拔地基（階段 0）：預設完全本機，mode=local 時不會對雲端發出任何請求。
const cloud=createCloudClient({dataDir:featureDataDir});
// 一鍵更新：查 GitHub Releases → 下載 → SHA-256 驗證 → 靜默安裝 → 自動重新啟動。
// TREND_UPDATE_DISABLED=1 可完全停用（開發與測試用）。
const updater=createUpdater({dataDir:featureDataDir,appRoot,disabled:process.env.TREND_UPDATE_DISABLED==='1'});
// 警示歸屬：交給雲端排程時本機不重複觸發，避免同一條件發兩次通知。
// 階段 0 的 alertsOwner 固定為 local，因此本機警示行為與未加入雲端時完全相同。
if(cloud.status().alertsOwner!=='cloud')alerts.start();
paper.start();
async function readJsonBody(req){
  const chunks=[];let size=0;
  for await(const chunk of req){size+=chunk.length;if(size>131072)throw new MarketError('請求內容過大。',413);chunks.push(chunk);}
  const text=Buffer.concat(chunks).toString('utf8').trim();
  if(!text)return {};
  try{const value=JSON.parse(text);if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('bad');return value;}
  catch{throw new MarketError('請求內容格式無效。',400);}
}
// Only the child knows the radar's data directory. The workbench receives a
// loopback port over IPC, never a secret, profile or provider response.
let radar;
function openRadar(){
  if(radar)return radar.ready;
  const env={TREND_RADAR_PARENT_ORIGIN:origin};
  for(const [key,value] of Object.entries(process.env)){
    if(/^(?:HOME|USERPROFILE|LOCALAPPDATA|SystemRoot|PATH|TEMP|TMP|TMPDIR|LANG|TZ|HTTPS?_PROXY|ALL_PROXY|NO_PROXY|NODE_USE_ENV_PROXY)$/i.test(key))env[key]=value;
  }
  const child=fork(resolve(appRoot,'meme-radar/src/main.mjs'),[],{
    cwd:appRoot,env,execArgv:[],windowsHide:true,stdio:['ignore','ignore','ignore','ipc']
  });
  const ready=new Promise((accept,reject)=>{
    const failed=()=>{
      clearTimeout(timer);
      if(radar?.child===child)radar=undefined;
      reject(new Error('Meme 雷達啟動失敗，請重試。'));
    };
    const timer=setTimeout(()=>{failed();child.kill();},15000);
    child.once('exit',failed);
    child.once('error',failed);
    child.once('message',message=>{
      if(!Number.isInteger(message?.port)||message.port<1024||message.port>65535){
        failed();child.kill();return;
      }
      clearTimeout(timer);
      accept({origin:'http://127.0.0.1:'+message.port});
    });
  });
  radar={child,ready};
  return ready;
}
let exitTimer, lastActivity = Date.now(), inflight = 0;
// 閒置結束：最後一次活動後 90 秒，且沒有工作台視窗、沒有進行中的請求才結束服務
// （與原本的 90 秒自動結束一致；重點是頁面切換的空檔不再立刻結束服務）
const IDLE_EXIT_MS = 90000;
function touchActivity(){ lastActivity = Date.now(); }
function scheduleIdleExit(){
  clearTimeout(exitTimer);
  const wait = Math.max(1000, IDLE_EXIT_MS - (Date.now() - lastActivity));
  exitTimer = setTimeout(function(){ if(windows.size||inflight){ scheduleIdleExit(); return; } shutdown(); }, wait);
}
async function shutdown(){
  // 仍有工作台視窗連線時不結束服務（例如由主介面切換到獨立圖表）
  if(windows.size)return;
  alerts.stop();paper.stop();
  try{await Promise.all([alerts.flush(),paper.flush()]);}catch{}
  if(radar?.child.connected)radar.child.disconnect();
  console.log('No workbench windows remain. Stopping local service.');
  for(const window of windows)window.end();
  server.closeAllConnections();
  server.close(()=>process.exit(0));
  setTimeout(()=>process.exit(0),1000).unref();
}

function cspFor(html){
  const hashes=[];
  const re=/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while((m=re.exec(html))){ if(m[1].trim()) hashes.push("'sha256-"+createHash('sha256').update(m[1],'utf8').digest('base64')+"'"); }
  return ["default-src 'self'","script-src 'self'"+(hashes.length?' '+hashes.join(' '):''),"style-src 'self' 'unsafe-inline'","img-src 'self' data: blob:","connect-src 'self'","font-src 'self' data:","base-uri 'none'","object-src 'none'","frame-ancestors 'none'","form-action 'self'"].join('; ');
}
const server=http.createServer(async(req,res)=>{
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('X-Frame-Options','DENY');
  // 追蹤進行中的請求：上游行情逾時重試可能長於閒置時限，請求進行中不可結束服務
  inflight++;
  res.on('close',()=>{ inflight--; touchActivity(); scheduleIdleExit(); });
  // Loopback binding and an exact Host/Origin prevent unrelated web pages from
  // using the desktop service and its locally configured data feeds.
  if(![`127.0.0.1:${port}`,`localhost:${port}`].includes(req.headers.host||''))return json(res,403,{error:'Local host only'});
  if(req.headers.origin&&![origin,`http://localhost:${port}`].includes(req.headers.origin))return json(res,403,{error:'Local origin only'});
  const featurePath=/^\/api\/(?:alerts|notify|paper|agent|quant|symbols|update)(?:\/|$)/.test((req.url||'').split('?')[0]);
  if(req.method!=='GET'&&req.method!=='HEAD'&&!featurePath)return json(res,405,{error:'Read-only endpoint'});
  if(featurePath&&['POST','PATCH','PUT','DELETE'].includes(req.method)){
    if(!req.headers.origin||![origin,'http://localhost:'+port].includes(req.headers.origin))return json(res,403,{error:'Local origin required'});
    if(req.method!=='DELETE'&&!(req.headers['content-type']||'').toLowerCase().startsWith('application/json'))return json(res,415,{error:'Content-Type must be application/json'});
  }
  try{
    const url=new URL(req.url||'/',origin);
    // 記錄活動時間：頁面切換的空檔不應讓服務結束（/health 由啟動器輪詢，不列入）
    if(url.pathname!=='/health'){ touchActivity(); scheduleIdleExit(); }
    if(url.pathname==='/health')return json(res,200,{app:'trend-workbench',version:'3.11.35',buildId,pid:process.pid,activeWindows:windows.size,autoExit:true});
    if(url.pathname==='/session'){
      if(req.method!=='GET')return json(res,405,{error:'GET required'});
      const fetchSite=req.headers['sec-fetch-site'];
      if(fetchSite&&!['same-origin','none'].includes(fetchSite))return json(res,403,{error:'Local origin only'});
      touchActivity();
      scheduleIdleExit();
      windows.add(res);
      res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store','Connection':'keep-alive','X-Accel-Buffering':'no'});
      res.write('event: connected\ndata: local-workbench\n\n');
      const heartbeat=setInterval(()=>res.write(': keepalive\n\n'),15000);
      res.on('close',()=>{clearInterval(heartbeat);windows.delete(res);touchActivity();scheduleIdleExit();});
      return;
    }
    if(url.pathname==='/api/meme-radar'){
      if(req.method!=='GET'||!windows.size||req.headers.host!=='127.0.0.1:'+port||
        (req.headers['sec-fetch-site']&&req.headers['sec-fetch-site']!=='same-origin')){
        return json(res,403,{error:'請在工作台內開啟 Meme 雷達。'});
      }
      return json(res,200,await openRadar());
    }
    if(url.pathname==='/api/search'){
      const q=url.searchParams.get('q')||'';
      if(q.length>60)throw new MarketError('搜尋內容最多60個字元。',400);
      const market=parseSearchMarket(url.searchParams.get('market'));
      return json(res,200,await marketRequest(()=>searchInstruments(market,q)));
    }
    if(url.pathname==='/api/btc-dfv'){
      return json(res,200,await marketRequest(()=>getBtcDfv(url.searchParams)));
    }
    if(url.pathname==='/api/live-quote')return json(res,200,await marketRequest(()=>getWorkbenchLiveQuote(url.searchParams)));
    if(url.pathname==='/api/news'){
      const fetchSite=req.headers['sec-fetch-site'];
      if(fetchSite&&!['same-origin','none'].includes(fetchSite))return json(res,403,{error:'Local origin only'});
      return json(res,200,await marketRequest(()=>getNews(url.searchParams)));
    }
    if(url.pathname==='/api/battle'){
      try{return json(res,200,await marketRequest(()=>getBattleTape(url.searchParams)));}
      catch(error){if(error instanceof RangeError)throw new MarketError(error.message,400);throw error;}
    }
    if(url.pathname==='/api/history')return json(res,200,await marketRequest(()=>archive.older(url.searchParams)));
    if(url.pathname==='/api/candles'||url.pathname==='/api/cached-candles'){
      const market=parseMarket(url.searchParams.get('market'));
      const interval=parseInterval(url.searchParams.get('interval')||'1d',market);
      const symbol=url.searchParams.get('symbol');
      if(!symbol)throw new MarketError('缺少標的代碼。',400);
      const limit=Number(url.searchParams.get('limit')||'800');
      if(!Number.isInteger(limit)||limit<1||limit>2000)throw new MarketError('K線數量須為1至2000。',400);
      const normalized=normalizeSymbol(market,symbol);
      if(url.pathname==='/api/cached-candles'){
        const snapshot=archive.preview(market,normalized,interval,Math.min(1000,limit));
        return json(res,snapshot?200:404,snapshot??{error:'沒有已儲存的歷史K線。'});
      }
      return json(res,200,await marketRequest(()=>archive.candles(market,normalized,interval,limit)));
    }
    if(url.pathname==='/api/spot-flow'||url.pathname==='/api/journal-minutes'){
      try{
        await checkNetworkRoute();
        const load=url.pathname==='/api/spot-flow'?getSpotFlow:getJournalMinutes;
        return json(res,200,await load(url.searchParams));
      }catch(error){
        if(error instanceof RangeError)throw new MarketError(error.message,400);
        throw error;
      }
    }
    if(url.pathname==='/api/cloud/status'){
      // 唯讀：雲端功能的狀態檢視。不在寫入白名單內，POST 一律 405。
      if(req.method!=='GET'&&req.method!=='HEAD')return json(res,405,{error:'Read-only endpoint'});
      return json(res,200,cloud.status());
    }
    if(url.pathname.startsWith('/api/update')){
      // 一鍵更新：只接受帶 x-mcode-update 標頭的本機 UI 請求（跨站頁面過不了 CORS 預檢）。
      const fetchSite=req.headers['sec-fetch-site'];
      if(fetchSite&&!['same-origin','none'].includes(fetchSite))return json(res,403,{error:'Local origin only'});
      if(req.headers['x-mcode-update']!=='1')return json(res,403,{error:'Update request requires the x-mcode-update header'});
      if(url.pathname==='/api/update/check'){
        if(req.method!=='GET'&&req.method!=='HEAD')return json(res,405,{error:'GET required'});
        try{return json(res,200,await updater.check());}catch(error){return json(res,502,{error:(error&&error.message)||'無法檢查更新'});}
      }
      if(url.pathname==='/api/update/status'){
        if(req.method!=='GET'&&req.method!=='HEAD')return json(res,405,{error:'GET required'});
        return json(res,200,updater.status());
      }
      if(url.pathname==='/api/update/result'){
        if(req.method!=='GET'&&req.method!=='HEAD')return json(res,405,{error:'GET required'});
        return json(res,200,updater.readResult());
      }
      if(url.pathname==='/api/update/download'){
        if(req.method!=='POST')return json(res,405,{error:'POST required'});
        try{return json(res,200,await updater.startDownload());}catch(error){return json(res,409,{error:(error&&error.message)||'無法開始下載'});}
      }
      if(url.pathname==='/api/update/install'){
        if(req.method!=='POST')return json(res,405,{error:'POST required'});
        let result;
        try{result=updater.install();}catch(error){return json(res,409,{error:(error&&error.message)||'無法開始安裝'});}
        // 先讓前端收到回應（顯示「即將關閉並更新」），再結束服務。
        // 安裝由 update-helper.ps1 接手：等本行程結束後執行 msiexec，再自動重新啟動程式。
        setTimeout(()=>{try{process.exit(0);}catch(e){}},1500);
        return json(res,200,result);
      }
      return json(res,404,{error:'Unknown update endpoint'});
    }
    if(/^\/api\/(?:alerts|notify|paper|agent|quant|symbols)(?:\/|$)/.test(url.pathname)){
      try {
        if(url.pathname==='/api/agent/config'){
          if(req.method==='GET')return json(res,200,agent.view());
          if(req.method==='POST'||req.method==='PUT')return json(res,200,{config:agent.save(await readJsonBody(req))});
          return json(res,405,{error:'Method not allowed'});
        }
        if(url.pathname==='/api/agent/chat'){
          if(req.method!=='POST')return json(res,405,{error:'Method not allowed'});
          return json(res,200,await agent.chat(await readJsonBody(req)));
        }
        if(url.pathname==='/api/alerts'){
          if(req.method==='GET')return json(res,200,await alerts.list());
          if(req.method==='POST')return json(res,200,{alert:await alerts.create(await readJsonBody(req))});
          if(req.method==='PATCH'){const body=await readJsonBody(req);return json(res,200,{alert:await alerts.update(String(body.id||''),body)});}
          if(req.method==='DELETE'){await alerts.remove(url.searchParams.get('id')||'');return json(res,200,{ok:true});}
          return json(res,405,{error:'Method not allowed'});
        }
        if(url.pathname==='/api/alerts/events'){
          if(req.method==='DELETE')return json(res,200,await alerts.clearEvents());
          if(req.method!=='GET')return json(res,405,{error:'Method not allowed'});
          return json(res,200,await alerts.eventsSince(url.searchParams.get('after')));
        }
        if(url.pathname==='/api/notify/settings'){
          if(req.method==='GET'){await alerts.load();return json(res,200,alerts.settingsView());}
          if(req.method==='POST'||req.method==='PUT')return json(res,200,await alerts.saveSettings(await readJsonBody(req)));
          return json(res,405,{error:'Method not allowed'});
        }
        if(url.pathname==='/api/notify/test'){
          if(req.method!=='POST')return json(res,405,{error:'Method not allowed'});
          return json(res,200,await alerts.testTelegram());
        }
        if(url.pathname==='/api/paper'){
          if(req.method!=='GET')return json(res,405,{error:'Method not allowed'});
          return json(res,200,await paper.snapshot());
        }
        if(url.pathname==='/api/paper/order'){
          if(req.method!=='POST')return json(res,405,{error:'Method not allowed'});
          const result=await paper.open(await readJsonBody(req));
          return json(res,200,{ok:true,result,snapshot:await paper.snapshot()});
        }
        if(url.pathname==='/api/paper/close'){
          if(req.method!=='POST')return json(res,405,{error:'Method not allowed'});
          const result=await paper.close(await readJsonBody(req));
          return json(res,200,{ok:true,result,snapshot:await paper.snapshot()});
        }
        if(url.pathname==='/api/paper/cancel'){
          if(req.method!=='POST')return json(res,405,{error:'Method not allowed'});
          const body=await readJsonBody(req);await paper.cancel(String(body.id||''));
          return json(res,200,{ok:true,snapshot:await paper.snapshot()});
        }
        if(url.pathname==='/api/paper/position'){
          if(req.method!=='POST'&&req.method!=='PATCH')return json(res,405,{error:'Method not allowed'});
          await paper.updatePosition(await readJsonBody(req));
          return json(res,200,{ok:true,snapshot:await paper.snapshot()});
        }
        if(url.pathname==='/api/paper/reset'){
          if(req.method!=='POST')return json(res,405,{error:'Method not allowed'});
          const result=await paper.reset(await readJsonBody(req));
          return json(res,200,{ok:true,result,snapshot:await paper.snapshot()});
        }
        if(url.pathname==='/api/quant/rules'){
          if(req.method!=='GET')return json(res,405,{error:'Method not allowed'});
          return json(res,200,quant.rules());
        }
        if(url.pathname==='/api/quant/trials'){
          if(req.method!=='GET')return json(res,405,{error:'Method not allowed'});
          return json(res,200,await quant.trials());
        }
        if(url.pathname==='/api/quant/backtest'){
          if(req.method!=='POST')return json(res,405,{error:'Method not allowed'});
          return json(res,200,{ok:true,result:await quant.backtest(await readJsonBody(req))});
        }
        if(url.pathname==='/api/quant/promote'){
          if(req.method!=='POST')return json(res,405,{error:'Method not allowed'});
          return json(res,200,{ok:true,result:await quant.promote(await readJsonBody(req))});
        }
        if(url.pathname==='/api/quant/autopsy'){
          if(req.method!=='GET')return json(res,405,{error:'Method not allowed'});
          return json(res,200,await quant.autopsy({date:url.searchParams.get('date')||''}));
        }
        if(url.pathname==='/api/symbols'){
          if(req.method!=='GET')return json(res,405,{error:'Method not allowed'});
          return jsonGz(res,req,200,await symbols.list(url.searchParams.get('market')||''));
        }
        return json(res,404,{error:'Unknown endpoint'});
      } catch(error){
        if(error instanceof MarketError)throw error;
        const status=Number.isInteger(error?.status)?error.status:400;
        if(status>=500)return json(res,status,{error:error?.status&&error instanceof Error?error.message:'本機服務操作失敗，請稍後再試。'});
        throw new MarketError(error instanceof Error?error.message:'操作失敗。',status);
      }
    }
    if(url.pathname.startsWith('/api/'))return json(res,404,{error:'Unknown endpoint'});
    let decoded;
    try{decoded=decodeURIComponent(url.pathname);}catch{return json(res,400,{error:'Invalid URL'});}
    if(decoded.includes('\\')||decoded.includes('\0'))return json(res,400,{error:'Invalid path'});
    const asset=resolve(publicRoot,'.'+(decoded==='/'?'/index.html':decoded));
    const rel=relative(publicRoot,asset);
    if(rel.startsWith('..')||!rel)return json(res,404,{error:'Not found'});
    const info=await stat(asset);
    if(!info.isFile())return json(res,404,{error:'Not found'});
    const type=mime[extname(asset)];
    if(!type)return json(res,404,{error:'Not found'});
    const body=await readFile(asset);
    const headers={'Content-Type':type,'Content-Length':info.size,'Cache-Control':'no-cache'};
    if(type.startsWith('text/html'))headers['Content-Security-Policy']=cspFor(body.toString('utf8'));
    res.writeHead(200,headers);
    res.end(req.method==='HEAD'?undefined:body);
  }catch(error){
    if(error?.code==='ENOENT')return json(res,404,{error:'Not found'});
    const status=error instanceof MarketError?error.status:502;
    json(res,status,{error:error instanceof Error?error.message:'本機服務暫時無法取得行情。'});
  }
});
server.requestTimeout=60000;
server.headersTimeout=15000;
server.on('error',error=>{console.error(error.code||error.message);process.exitCode=1;});
server.listen(requestedPort,'127.0.0.1',()=>{
  port=server.address().port;
  origin=`http://127.0.0.1:${port}`;
  if(process.argv.includes('--announce-ready'))console.log(`TREND_WORKBENCH_READY ${port}`);
  console.log(`Trend Trading Analysis Tool ${origin} · pid ${process.pid}`);
  // 啟動後 90 秒內沒有任何活動才結束服務
  lastActivity = Date.now();
  scheduleIdleExit();
});
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,shutdown);
