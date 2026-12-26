# 程式碼審查後的全面修補（3.11.13）

## 背景
v3.11.9～v3.11.12 三版的累積變更經過品質／安全／靜默失敗三個角度的獨立審查，
再配合本機實測驗證，確認 6 項 High、8 項 Medium 與多項 Low 缺陷，本版一次修完。

## High 修正
- **與台股盤中綁定的回歸測試**（`tests/browser_live_quote_status.mjs`）
  舊版把「伺服器回 `status:'quote'`」當成必要條件，但台股時段只有 09:00–13:30 台北，
  一天有 19.5 小時是休市 → 休市時必然失敗（實測 `pass=6 fail=9`），CI 一天紅 19.5 小時，
  而且重試無效（是時間相依，不是行情偶發）。現在把休市視為合法終態，
  驗的是「畫面有沒有說清楚為何沒有即時報價」，休市與盤中都可通過（休市實測 `17/17`）。
- **使用者主動中止被誤判為服務中斷**（`public/tw-enhance.js`）
  app.js 的 live-quote 輪詢在切換標的／分頁隱藏／斷網重連時會主動 abort，
  app.js 自己用 `b===P` 守衛排除 abort，overlay 原本沒有 → 每次切標的都閃紅字
  「本機服務未回應」。現在 abort／timeout／離線都不算服務中斷。
- **HTTP 層失敗會清空狀態**（`public/tw-enhance.js`）
  攔截層原本不檢查 `res.ok`，伺服器 4xx／5xx 的 `{error:…}` 沒有 `status` 欄位，
  `String(j.status||'')` 會把狀態清成空字串並抹掉先前正確的狀態。
  現在改為記錄失敗時間與 HTTP 碼，保留既有狀態。
- **結論遮罩中英文不對稱**（`public/tw-enhance.js`）
  原本 10 條規則只有 2 條是英文，`CONCLUSION_EXACT` 只認「整個文字節點剛好等於 bullish／bearish」，
  但 app.js 實際產出的是組合句與標題 → 英文版幾乎沒遮到。
  現在英文與中文對稱（Daily bullish／Bull case／Buy after breakout／Long setup…），
  中文版也補上結構信號名稱與方案方向標籤（類三買／三買觀察／三賣觀察／做多方案／多方觀察…）。
- **遮罩可無聲失效**（`public/tw-enhance.js`）
  兩處 `try { mo.observe(...) } catch (e) {}` 空 catch：observer 起不來時遮罩退化成「開機掃一次」，
  React 重繪後結論復現且沒有任何提示。現在會降級成 2 秒輪詢補掃並留下 console 警語；
  遮罩佇列改為逐筆 try/catch（一筆例外不再丟掉整批待處理節點）。
- **週K／月K 的「當期」用年齡視窗判定**（`public/lw-lab.js`）
  原本以「距今幾天」（1w 7 天／1M 32 天）猜當期，會在每月 1～2 日跨期時
  把上一個已完成的月 K 當成當期而覆寫（實測 2027-01-01／01-02 仍判定為當期）。
  現在改以伺服器實際回傳的最後一根 bar 為對齊基準推算當期起點
  （週＝市場當地時間的週一 00:00；月＝當月 1 號 00:00），只有最後一根正好是當期起點才合成。
- **合成失敗仍顯示綠色「即時報價」**（`public/lw-lab.js`）
  合成失敗時原本 fallback 把狀態設成 `quote`，畫面顯示綠色「即時報價」但圖上 K 線停在舊值。
  現在改為 `quote-no-bar`，狀態列明說「本期間 K 線未更新（最後更新 …）」並改用警告色。

## Medium／Low 修正
- 報價狀態列改用 overlay 自己的 15 秒心跳，不再受 app.js 休市時 60 秒輪詢節奏支配，
  「本機服務未回應」最長約 30 秒可偵測（原為最長 60 秒）。
- `.source-quote-line` 在 app.js 對應兩種語意（本機快取提示 vs 真報價列），
  原先用 `querySelector` 取第一個會抓到提示；現在只認帶 `<strong>` 且非 `role=status` 的報價列。
- app.js 已有 `.futures-access-line` 說明時不再重複一行狀態。
- 攔截層改用具名路徑比對（`new URL(...).pathname`），並改在模組層安裝，
  才涵蓋 app.js 的第一次 live-quote 回應。
- `initLiveStatus()` 補冪等守衛、interval 可清除；狀態列的 observer 失敗時降級為 5 秒輪詢。
- `pollLive()` 末端改用 `finally` 復位 `liveBusy`（原本前段拋例外會讓即時輪詢永久停擺）。
- 合成 bar 標示「成交量沿用上一期間值」。
- `tests/browser_conclusion_mask.mjs`：修掉兩處假陽性守門
  （`Array.isArray(scopeText) || typeof scopeText === 'string'` 恆為真；
  資料沒載入時 `[].every()` 真空通過），改成真正斷言 `hit.length === 0` 並加上前置守門。
- 新增英文語系對稱測試與全頁禁用詞掃描。
- `tests/browser_live_quote_status.mjs`：finally 補 `taskkill /T /F` 與 `rmSync`
  （原本會在 %TEMP% 累積暫存目錄）。
- CI 的 MSI 圖示守門改用具名欄位（`SELECT Shortcut, Icon_ FROM Shortcut`），
  並新增 LegacyStartMenuCleanup 元件與 RemoveFile `.lnk` 紀錄的驗證
  （3.11.12 只驗 Icon 綁定，沒驗死捷徑清除是否真的在建出來的 MSI 裡）。
- `installer/build_installer.ps1`：圖示複製後比對 SHA256（關閉複製到 WiX 讀取之間的置換時間窗），
  並明示斷言暫存路徑為純 ASCII。

## 已知限制（文件揭露）
- 結論遮罩是**顯示層**控制：多方／空方百分比與比例條以 CSS 隱藏，數值仍存在 DOM 與 API 回應中，
  可用瀏覽器主控台還原。若要資料層根除，需向外部 bundle 的作者取得原始碼重新建置（Tier 2 甲案）。
- 「本機服務未回應」的偵測上限約 30 秒（overlay 心跳 15 秒 × 連續 2 次失敗）。
- 週K／月K 的即時報價僅在台股盤中（09:00–13:30 台北）有值；休市時顯示「即時更新：休市中」。

---

# 桌面與開始功能表捷徑加入程式圖示（3.11.12）

## 問題
- MSI 建立的桌面與開始功能表捷徑沒有設定 Icon，IconLocation 是空的（`,0`），
  Windows 只能顯示預設的 .cmd 圖示，完全看不出是哪個程式。
- 舊版 .NET 安裝器留在「開始功能表」根目錄的捷徑（指向已不存在的 `啟動.exe`）也還在，點了沒有反應。

## 修正
- `installer/app.ico`：v3.11.4 起納入版控卻從未被任何檔案引用，內容是與網頁 favicon 同一個 logo
  （含 16／24／32／48／64／128／256 七種尺寸）；本次比對 256px 圖層確認三個主色
  （底色 `101d24`、綠線 `65dbb4`、金 `c6aa72`）與 `public/favicon.svg` 完全一致。
- `installer/TrendWorkbench.wxs`：新增 `<Icon Id="AppIcon" SourceFile="$(AppIconSource)" />`，
  桌面與開始功能表兩個捷徑掛上 `Icon="AppIcon"`；圖示只進 MSI 的 Icon 表，不安裝到程式目錄。
- `installer/build_installer.ps1`：圖示先複製到 ASCII 暫存路徑再以預處理器變數傳入
  （WiX 預處理器對中文路徑敏感），並在缺少圖示檔時直接中止建置。
- 同時在升級時清除舊版 .NET 安裝器留在開始功能表根目錄的死捷徑。

## 驗證
- 升級後桌面捷徑 IconLocation 不再為空、開始功能表捷徑同步有圖示，舊死捷徑已移除
- 新增 `tests/test_installer_icon.mjs`（16 項）守住圖示素材與 MSI 綁定；
  CI 的 installer job 另會直接查建出來的 MSI 資料庫，確認 Icon 表有 `AppIcon`、
  兩個捷徑的 `Icon_` 都指向它（靜態測試只驗得定義檔，資料庫層才驗得到最終結果）
- 其餘驗收同前版：`/health` 版本、使用者資料 9/9 檔 SHA256 一致、防毒零判定

---
# 台股即時報價：週K／月K 補齊 ＋ 主介面報價狀態明示（3.11.11）

## 問題
1. **獨立圖表在週K／月K 完全沒有即時報價**：lw-lab 的 `LIVE_INTERVALS` 只列到 `1d`，
   切到週K／月K 時前端完全不送 `/api/live-quote`，狀態列顯示「此市場或週期不提供即時 bar（僅顯示歷史 K 線）」。
   但伺服器對台股 1w／1M 是回得出即時報價的（provider `twse-mis`／`tpex-mis`），差距只在前端。
2. **主介面在沒有報價時不說明原因**：休市、來源失效或本機服務未回應時，
   `app.js` 只留下最後收盤價與「較前一根」，使用者會誤以為台股沒有報價。
3. **主介面的「盤中報價」標籤在台股永遠不出現**：bundle 內條件是
   `au = 有報價 && (沒有當前 K 線 || 當前 K 線收盤價 !== 報價)`，
   而台股報價就是當前 K 線的收盤價 → 恆為 false（`app.js` 為外部預先建置 bundle，repo 內無原始碼可改）。

## 修正
- `public/lw-lab.js`
  - `LIVE_INTERVALS` 補上 `1w`、`1M`，週K／月K 開始輪詢即時報價
  - 新增 `synthPeriodBar()`：伺服器對週K／月K 刻意不提供即時 bar（避免月線套用未核驗的月首 OHLC），
    改以最後一根「當期」K 線合成，只帶入即時價格與高低點、成交量維持歷史值；
    當期判定原本為 1w 以 7 天、1M 以 32 天為界（3.11.13 已改為日曆推算當期起點，詳見 3.11.13）
  - 狀態列改為「即時報價 2,120 · 週 K 線 · 10:01」
- `public/tw-enhance.js`（overlay，不動 `app.js`）
  - 攔截 `app.js` 自己的 `/api/live-quote` 回應：app 有顯示報價時不重複顯示；
    沒有報價時補一行狀態說明——休市／來源不可用／來源不提供實時報價／延遲資料／本機服務未回應
- `public/tw-enhance.css`：`.twe-live-status` 樣式（一般／注意／錯誤三種色）

## 測試
- 新增 `tests/browser_live_quote_status.mjs`（3.11.13 重寫後休市 17/17、盤中同樣全綠；3.11.11～3.11.12 的舊斷言只在盤中成立）
  - 獨立圖表週K／月K：確實送出 live-quote 請求、狀態列顯示即時報價、最後一根 K 線收盤價＝即時報價
  - 主介面：有報價時不重複顯示狀態列；服務中斷時顯示「本機服務未回應」；服務恢復後狀態列自動消失且報價回來
  - 全流程無執行期例外
- `tests/run-regression.mjs` 測試清單 26→27 檔

---
# 主介面結論遮罩（Tier 2 乙案：前端遮罩）（3.11.10）

## 背景
3.11.9 已把圖表訊號的價位標示為「（模擬參考）」並補上完整警語，但主介面仍直接顯示
「結構偏多／結構偏空／結構均衡」、多空百分比（多方 62%／空方 38%）與「回踩後做多 · 106.30」
這類方向結論。本版採方案乙（前端遮罩）：`public/app.js` 是外部預先建置的 bundle、repo 內無原始碼，
因此在 overlay 層（`public/tw-enhance.js`／`public/tw-enhance.css`）把結論遮掉，**不改 app.js 本體**。

## 遮罩範圍（只作用於 `.bias-card`／`.market-battle`／`.forecast-panel`／`.trade-setups-panel`）
- 結構方向結論：結構偏多／結構偏空／結構均衡／結構無明顯偏向 → 「結構方向不評級」
- 週期方向結論：偏多／偏空／方向待明 → 「方向不評級」
- 主動成交方向：主動買入佔優／主動賣出佔優 → 「方向不評級」
- 行動指示：突破後做多／跌破後做空／回踩後做多／反彈後做空 → 「…入場參考」（價位保留）
- 多空百分比：`.bias-numbers`（數字與儀表）與 `.bias-bar`（比例條）以 CSS 隱藏
- 英文版一併處理（Bullish／Bearish structure、bullish／bearish／unclear／undecided／Mixed）
- 實作：MutationObserver ＋ requestAnimationFrame 批次處理；主程式重新渲染時自動再套用
- 保留：結構因子明細（各因子分數＝事實）、入場／止損／止盈價位（3.11.9 已標「（模擬參考）」）、
  模擬交易與回測面板（使用者自訂參數，Tier 3）

## 已知限制（乙案的先天弱點）
- 資料仍存在 DOM 與 API 回應中；遮罩只改畫面呈現
- 結構信號名稱（「類三買／類三賣／三買觀察／三賣觀察」）與方案方向標籤（「做多方案／空方觀察」）未遮
- 要真正移除結論，仍需取得原始碼重新 bundle（Tier 2 甲案）

## 測試
- 新增 `tests/browser_conclusion_mask.mjs`（8/8）：遮罩規則轉換、結論面板內無結論文字、
  多空百分比與比例條不顯示、多空之戰對話框結論已遮罩、後續插入的結論文字同樣被遮罩、無執行期例外
- `tests/run-regression.mjs` 測試清單 25→26 檔
- 另修正兩處**與本版無關的既有測試脆弱點**（皆可在 HEAD 乾淨副本重現，根因是上游行情的時序差異）：
  - `browser_lw_lab_drawers.mjs`：原本把分析樣本根數寫死 800，但獨立圖表的即時 bar 會再 push 一根（變 801），
    改為以實際 `sample.bars` 比對，樣本量仍要求 ≥ 700 根
  - `browser_quant.mjs`：原本送出委託後固定等 2.5 秒就斷言，上游報價較慢時訊息還停在「送出中…」，
    改為等待訊息離開「送出中…」再斷言（逾時 30 秒）

---

# 主介面圖表訊號附「（模擬參考）」警語與完整使用聲明（3.11.9）

## 背景
主介面的圖表訊號（入場區間／止損／第一止盈／第二止盈／回踩入場區間／參考支撐／參考阻力）
與「多空交易計劃」面板、「前後走勢預判」面板，先前只呈現價位與觸發狀態，沒有標示這些價位的性質，
容易被誤讀成建議買賣點。本版把「僅供學習使用與模擬參考，非投資建議、非建議買賣點」直接寫進主介面輸出。

## 做法
- `public/app.js` 為外部預先建置的 minified bundle（repo 內無原始碼），因此以
  `tools/patch_app_compliance.mjs` 做「字串層」修補：每條規則必須唯一命中，套用前先以
  `node --check` 驗證仍是合法 ES module，可重跑且冪等（已套用時不會重複套用）
- 圖表訊號標籤附加「（模擬參考）」：第一止盈／第二止盈／入場後止損／止損價／入場區間／
  回踩・突破・跌破・反彈入場區間／參考支撐／參考阻力（英文版一併加上 "(simulated)"）
- 多空交易計劃面板（`setups-intro`）與前後走勢預判面板（`forecast-foot`）補上完整警語：
  「僅供學習使用與模擬參考，非投資建議、非建議買賣點。」

## 測試
- 新增 `tests/test_app_compliance.mjs`（6/6）：標籤標記、完整警語、bundle 語法合法性、修補腳本冪等
- `tests/run-regression.mjs` 測試清單 24→25 檔

## 尚未處理
- 判讀結論本身（結構偏多／偏空、多空百分比、三買三賣入場提示）仍在主程式 bundle 內，
  本版只加警語、未改結論；要真正對齊仍需取得原始碼重新 bundle（見 `收費版合規調整方案.md` Tier 2）

---

# 圖表智能體改為「只講盤面事實」＋買賣訊號型指標改為公開範例腳本（3.11.8）

## 背景
收費版評估（2026-12-23）指出：軟體若對「個別有價證券」提供買賣價位、支撐壓力、停損停利、
買賣轉折價位，可能涉及非法經營投顧；判例中「內建訊號＋叫人跟著做＋高收費」是主要風險組合。
因此本版把輸出層由「結論」改為「盤面事實」，並把內建買賣訊號型指標移出內建清單。
（法遵：軟體只提供技術指標計算結果，不對個別證券提供買賣指示；完整評估見 `收費版合規調整方案.md`。）

## 判讀引擎（public/lw-lab-agent.js）
- 移除多空結論：不再輸出強多／偏多／中性／偏空／強空、−100~+100 分數、訊號一致度與信心度，
  改為「訊號分布：多頭方向 X 項、中性 Y 項、空頭方向 Z 項」的機械化計數
- 摘要與報告改為事實句式：均線位置、RSI／MACD 數值、量能倍數、ATR 波動幅度
- 報告章節「關鍵價位」改為「近期高低點區」：只標示歷史價位與近 60 根 K 線的觸及次數
- 風險提醒不再給停損價：改為「ATR(14) 約 X（Y%）；近 14 根 K 線平均每根波動約 X」
- 問到「該不該買／買賣點／停損價／目標價／多空方向」時一律不回答，改說明本工具可提供的盤面事實
- 免責聲明改為「僅呈現盤面事實，不構成投資建議，也不提供任何買賣指示。」
- 快速提問改名：目前趨勢→均線結構、支撐壓力→高低點區、指標訊號→指標數值、風險提醒→波動與風險

## 雲端 AI（agent.mjs）
- 系統提示改為事實型：只描述盤面事實、不判斷多空、不建議買賣、不提供停損價與目標價
- 新增輸出檢查（`containsAdvice`）：模型回覆若含買賣建議或方向結論，後端改以本機事實摘要回覆
  （系統提示擋不住模型自由發言，這一層是整個方案的必要防線）

## 指標（public/lw-lab.js）
- 內建清單移除 6 組買賣訊號型指標：買賣轉折訊號（SuperTrend 7,0.5）、SuperTrend + 平均成本(7,0.5)、
  Buy Sell Signal(5/13, ATR14, RR3)、MA+EMA+維加斯+布林+訊號、交易計畫（近似）、TW 底部擠壓策略；
  計算邏輯保留在 `lw-lab-ind.js`，改以公開範例腳本提供
- EMA Scalper 中性化：只保留 EMA(20) 線與「上穿／下穿」標記，移除原本的買賣箭頭
- 疊圖 34→28 組、指標總數 56→50 組；舊偏好不會復活已移除的指標（偏好只保留清單內 id）

## 文件
- README／FEATURES／使用說明／教學頁／輸入框 placeholder 同步改為事實型用語
- 新增使用範圍聲明：只呈現技術面資料與指標計算結果，不提供投資建議、買賣指示、停損停利價位或目標價

## 測試
- `browser_lw_lab_drawers.mjs`：改為斷言 `signalMix`、近期高低點區、訊號分布，並新增「輸出不含多空結論／停損價」斷言
- `browser_lw_lab_draw.mjs`／`browser_main_ctx_menu.mjs`：改斷言提問範本與報告文字
- `browser_lw_lab.mjs`：指標面板改為 28 組疊圖＋22 組副圖（50 組）
- `test_lw_assets.mjs`：新增合規守門斷言（內建清單不含買賣訊號型指標、引擎無結論欄位、agent.mjs 有輸出攔截）

## 尚未處理（不在本次範圍）
- 主工作台 `public/app.js` 為外部預先建置的 minified bundle（repo 內無原始碼），仍含「結構偏多／結構偏空／
  入場區／止損／目標已到」等文案與數值，需取得原始碼重新 bundle 才能真正對齊，詳見 `收費版合規調整方案.md` 第二節 Tier 2

---

# 主介面右鍵選單「以獨立圖表開啟」＋舊版巢狀殘留清除擴大（3.11.7）

## 主介面圖表右鍵選單新增「以獨立圖表開啟（Alt+O）」
- 位置：`public/tw-enhance.js` 的 `ctxRows()`，排在選單最上方（與「AI 智能體」區塊之間以分隔線區隔）
- 行為：開啟 `/lw-lab.html?market=<市場>&symbol=<代碼>&interval=<週期>`（沿用 `lw-lab.js` 的 `readQuery()` 參數格式），帶入主介面目前圖表的市場、標的與週期
- 快捷鍵：`Alt+O`（與既有畫線快捷鍵 `Alt+T`／`Alt+H`／`Alt+J`／`Alt+V`／`Alt+C` 同風格；主程式本身未使用 `Alt+O`）
- 保護：市場不在獨立圖表支援清單（`tw`／`us`／`hk`／`commodity`／`usf`／`cnf`／`hkf`／`perp`／`fx`／`index`／`crypto`）時直接以 toast 提示，不開新視窗
- 修正：`window.open` 不再使用 `noopener` 特性字串（帶 `noopener` 時依規範一律回傳 `null`，會被誤判成「瀏覽器擋下新視窗」）；改為開啟後手動設 `opened.opener = null`，只有在真的被擋下時才提示
- 測試：`tests/browser_main_ctx_menu.mjs` 新增 5 項斷言（選單項目存在／網址帶正確市場標的週期／未誤報彈出視窗被擋／`Alt+O` 快捷鍵／獨立圖表頁實際載入同一標的），共 17/17 通過

## 舊版巢狀殘留清除範圍擴大
- 背景：舊 .NET 安裝器會把 `public`、`meme-radar`、`Licenses`、`runtime` 多包一層目錄，實際殘留為 `public\public\*`（14 檔）、`meme-radar\meme-radar\*`（30 檔）、`Licenses\Licenses\*`（6 檔）
- 做法：`launcher.ps1` 新增 `Remove-LegacyNestedDirectories`，啟動時清除 `public\public`、`meme-radar\meme-radar`、`Licenses\Licenses`、`runtime\runtime` 四個巢狀重複目錄，並把結果寫入 `logs\launcher.log`
- 界線：**使用者資料（`data`、`logs`）一律不動**；`Licenses\` 本身由 MSI 提供、不是舊版殘留，因此只清其巢狀副本
- 為何不用 MSI 清除：WiX v6 的 `RemoveFile/@Name` 不接受路徑分隔符（含反斜線即非法字元），且 `Files` 收割產生的目錄 ID 無法引用，多層路徑只能改以腳本清除（維持套件內容無自撰 PE 的防毒安全前提）
- 測試：`tests/test_installer_av.mjs` 新增 2 項斷言（涵蓋四個目錄、清單不含 `data`／`logs`）

## CI：GitHub Actions 升級（消除 Node.js 20 棄用註解）
- 合併 Dependabot 的 4 張 Actions 更新 PR：`actions/checkout@v4 → v7`、`actions/setup-node@v4 → v7`、`actions/upload-artifact@v4 → v7`、`actions/download-artifact@v4 → v8`；第 5 張 `setup-python` 因工作流程未使用而維持關閉
- 驗證：四個新 major 的 `action.yml` 皆為 `using: node24`，可消除 GitHub Actions 的 Node.js 20 棄用註解
- 合併後工作流程：`checkout@v7`×3、`setup-node@v7`×2、`upload-artifact@v7`×2、`download-artifact@v8`×1

---

# 安裝檔架構：改用 Windows Installer（MSI）套件（3.11.6）

## 問題
端點防毒軟體（如 Symantec Endpoint Protection）以機器學習啟發式掃描（Heur.AdvML）把
`TrendWorkbench-<版本>-Setup-x64.exe` 判為 Heuristic Virus，動作為「Cleaned by deletion」，
使用者在安裝過程中檔案就被刪除。

## 實測結果（本機 Symantec Endpoint Protection 事件記錄）
以 9 支探針逐項驗證後得到明確規則：

| 產物 | 判定 |
|---|---|
| 未簽章 .NET 組件（即使只是顯示訊息方塊的 6KB 空殼） | **Heur.AdvML.B → 刪除** |
| 由編譯器直接產出的原生 Win32 執行檔 | 未被判定（但被複製／解壓出來後即被刪） |
| 7-Zip SFX 外殼（`7z.sfx`／`7zCon.sfx`，含 22MB 載荷） | 未被判定 |
| 已簽章的 node.exe（OpenJS Foundation）及其副本 | 未被判定 |
| 官方 7-Zip 與微軟簽章的 msiexec.exe | 未被判定 |

關鍵推論：**只要安裝流程由第三方或微微軟官方的可執行檔執行，安裝包就不需要內含任何自撰的
未簽章執行檔**，端點防毒軟體的 PE 啟發式規則也就無從命中。

## 修正（最終定案）
- **安裝檔格式**：改為 Windows Installer 套件（`.msi`），安裝由微軟簽章的 `msiexec.exe` 執行；
  MSI 本身不是可執行檔，不會被 PE 啟發式規則命中。
- **安裝定義**：`installer/TrendWorkbench.wxs`（WiX v6）。每使用者安裝（`Scope="perUser"`，
  安裝到 `%LOCALAPPDATA%\Programs\趨勢交易分析工具`，不需系統管理員權限）、繁體中文字碼頁 950、
  Windows Installer 內建介面（不引入 WixUI 等第三方 UI 擴充套件）、桌面與開始功能表捷徑、解除安裝（Windows Installer 標準流程）。
- **不內含自撰執行檔**：移除自撰 .NET 安裝器（`Installer.cs`／`Launcher.cs`／`RuntimeProvisioner.cs`）、
  XOR 混淆載荷、`powershell.exe -ExecutionPolicy Bypass` 子行程，以及後續試作的原生 Win32 啟動器
  （`installer/native/trend_setup.cpp`）與腳本式安裝器（`setup.ps1`）。套件內容只剩已簽章的
  `runtime/node.exe` 與純腳本／資源檔。
- **啟動**：桌面與開始功能表捷徑指向 `啟動.cmd` → `launcher.ps1`（啟動本機服務並開 Edge 視窗）。
- **升級相容**：ProductCode 每次建置唯一（避免重新建置的同版本 MSI 被視為另一版本而觸發 1638）、
  UpgradeCode 固定，並啟用 `AllowSameVersionUpgrades`，因此跨版本與同版本重建都會由 MajorUpgrade
  覆蓋安裝，不會在「新增或移除程式」裡並存兩個項目；安裝時會移除舊版 .NET 安裝器留下的
  `啟動.exe`／`卸載.exe`（這兩個未簽章 PE 會被防毒軟體刪除）。
- **舊版殘留清除**：MSI 在安裝時會移除舊 .NET 安裝器留下的 `啟動.exe`／`卸載.exe`、
  `README.md`／`FEATURES.md`／`.gitignore`、失效的解除安裝登錄項，以及多一層的
  `runtime\runtime\node.exe`（約 91MB 的重複執行環境）與其空目錄。
  要指向多層路徑必須明確宣告 `runtime` 目錄（WiX v6 的 `Files` 收割會自動產生目錄 ID、無法引用），
  因此載荷改用 `Files` + `Exclude` 子元素分組收割，把 `runtime` 單獨收進 RuntimeFolder。
- **建置工具鏈**：WiX v6 改以 NuGet 官方的 dotnet tool 套件取得（純檔案下載，不需 msiexec 行政解壓），
  避免 CI runner 上 `msiexec /a` 以 1603 失敗；建置腳本仍保留 MSI 解壓作為後備路線。
- **node.exe 隨附**：安裝包內含 runtime/node.exe，離線也能安裝，不需連線下載。
- **防護測試**：`tests/test_installer_av.mjs` 守住上述約束（MSI 定義、無自撰執行檔、不啟動 powershell）。

## 實機驗證（2026-12-24）
- 建置：`installer/out/TrendWorkbench-3.11.6-Setup-x64.msi`，26,910,720 bytes（小於 35MB 守門）
- 靜默安裝（`msiexec /i ... /qn`）→ 結束碼 0；`/health` 回應正常（服務由安裝目錄的
  `runtime/node.exe` 啟動）；桌面與開始功能表捷徑指向 `啟動.cmd`
- 同版本重灌（應用程式執行中）→ 結束碼 0，且不會產生第二個產品項目
- 解除安裝（`msiexec /x {ProductCode} /qn`）→ 結束碼 0，解除安裝登錄項與安裝目錄皆清除
- 防毒驗收：安裝檔複製到下載資料夾並實際安裝期間，Symantec 事件記錄**無任何 Heur.AdvML 判定**

# 新增功能：技術指標／警示通知／模擬交易／台股紅漲綠跌

## 檔案
- 後端引擎：`alert-engine.mjs`、`paper-engine.mjs`（專案根目錄）
- 後端路由：`server.mjs`（放行 alerts/notify/paper 的 POST/PATCH/DELETE）
- 前端外掛：`public/tw-enhance.js`、`public/tw-enhance.css`；`public/index.html` 載入
- 本機資料：預設寫到專案 `data/`（`alerts.json`、`notify.json`、`paper.json`），可用環境變數 `TREND_WORKBENCH_DATA` 覆寫（測試用）

## 功能
- **C 台股紅漲綠跌**：目前圖表為台股（`.TW`/`.TWO`）時自動切換 K 棒／成交量／漲跌色為紅漲綠跌；其他市場維持綠漲紅跌；可在技術指標面板勾選開關（localStorage `tw-enhance:red-up`）
- **D 技術指標**：右下角「技術指標」面板；以目前圖表週期最近 300 根 K 線計算 EMA20、EMA60、SMA60、BOLL(20,2)、RSI(14)、KDJ(9,3,3)、ATR(14)；附主圖 mini K 線＋均線／布林通道與 RSI／KDJ 副圖
- **A 警示與通知**：右下角「警示」面板；運算元支援 價格／RSI／EMA／SMA 與數值，條件 上穿／下穿／大於／小於；伺服器背景每 15 秒檢查一次；桌面通知（需按「啟用桌面通知」授權）＋選填 Telegram（Bot Token/Chat ID 只存本機、回傳遮罩）；事件保存最近 200 筆
- **B 模擬交易**：右下角「模擬交易」面板；全額現金無槓桿、初始本金 100,000（可重設）；做多／做空、市價／限價、停損／停利；背景每 10 秒檢查限價成交與停損停利；顯示權益、現金、已實現／未實現損益、報酬率、持倉、委託、近期成交與權益曲線。不會送出任何真實訂單

## 新增 API
- `GET /api/alerts`、`POST /api/alerts`、`PATCH /api/alerts`、`DELETE /api/alerts?id=`
- `GET /api/alerts/events?after=`、`GET/POST /api/notify/settings`、`POST /api/notify/test`
- `GET /api/paper`、`POST /api/paper/order`、`POST /api/paper/close`、`POST /api/paper/cancel`、`POST /api/paper/position`、`POST /api/paper/reset`

## 測試（可重跑，均使用暫存資料夾不污染 data/）
- `test_features_backend.mjs`：指標數學＋警示引擎（17 項）
- `test_paper_engine.mjs`：模擬交易引擎（12 項）
- `test_features_api.mjs`：實際伺服器 API（20 項）
- `browser_features.mjs`：無頭 Chrome 實測四功能（13 項）

---

# 附加模式：獨立圖表（lightweight-charts · lw-lab）

## 檔案
- 獨立圖表頁：`public/lw-lab.html`（頁面、主介面同款配色與指標面板樣式）、`public/lw-lab.js`（資料轉換、指標引擎、動態多窗格、即時更新）
- 套件（vendored，離線可用、不走 CDN）：`public/vendor/lightweight-charts.standalone.production.js`（TradingView Lightweight Charts 5.4.0）、`lightweight-charts.LICENSE.txt`（Apache-2.0）、`lightweight-charts.NOTICE.txt`
- 主頁入口：`public/tw-enhance.js` 的右下 dock「獨立圖表」按鈕（開新視窗，青色主色與主介面一致；修掉連結誤套用 active 樣式的問題）；樣式在 `public/tw-enhance.css`
- 配色：沿用主介面 aurora 主題變數（背景 `#050a13`、卡片 `#0d1626`、主色 `#52e5ff`、啟用 `#153649`／`#76efff`、邊框 `#2c4360`）

## 功能
- **簡潔看盤模式**：主圖 K 線＋主圖疊加指標；市場支援台股／美股／港股／大宗商品／美股期貨／亞洲期貨／港股期貨／永續合約／外匯與美元指數／加密貨幣；標的清單取自 `/api/search`（常用標的，離線可用），可手動輸入代碼；週期沿用回應的 `availableIntervals`
- **指標面板**（「指標」按鈕展開，可捲動、選擇存 localStorage，50 組全數匯入）：
  - 主圖疊加（28 組）：EMA 20/60（預設開）、SMA 20/60、WMA(20)、HMA(20)、VWMA(20)、ALMA(20,0.85,6)、布林帶 BOLL(20,2)、布林通道（TV 20,2）、VWAP、Supertrend(10,3)、EMA(20) 穿越標記、多均線組合(7/30/60/90/138+EMA20)、均線 7/21、即時平均成本、Keltner 通道(20,2)、Donchian 通道(20)、Parabolic SAR(0.02,0.2)、動態線性回歸通道、趨勢通道（線性回歸）、自動偵測交易動能區間（近似）、自動斐波回測、自動斐波擴展、自動箱型標定（亞洲時段 18–02）、智能資金突破通道（近似）、馬丁格爾平均成本（DCA）、錨定成交量分佈（120 根）、區間高低點（可見範圍）、Coil Reclaim（日線天花板／地板）
  - 副圖窗格（22 組，可同時多選、動態增減窗格）：成交量（預設開）、RSI(14)（預設開）、MACD(12,26,9)（預設開）、MACD（TV 12,26,9）、KDJ(9,3,3)、KDJ（TV：RMA 9,3,3）、Stochastic(14,3)、DMI / ADX(14,14)、ATR(14)、OBV + EMA20、MFI(14)、CCI(20)、Williams %R(14)、ROC(14)、Momentum(10)、TSI(13,25)、均線偏離度(50, +20／−30)、時段成交量累計、24小時成交量、實際累積成交量 CVD、未平倉合約（成交量代理）、RSI 背離指標(14)
  - 型態標記（只畫客觀型態）：EMA(20) 上穿／下穿、均線 7/21 交叉、突破通道 ▲／▼（集中於 K 線標記層，關閉指標即同步清除；不畫買賣訊號、停損或目標價位）
  - 參考輔助線：RSI／KDJ／Stochastic／MFI 80／20、CCI ±100、Williams %R −20／−80、ROC／Momentum／TSI 0 軸、均線偏離度 ±門檻
  - 另有「重設預設」按鈕；面板可點外面或 Esc 關閉
- **指標邏輯（全數匯入）**：先前只做 21 組，缺口原因是智圖另有 29 項（16 項核心目錄未做＋TradingView 匯入腳本 22 項扣除重複），其中 4 類需要近似或替代資料：① 未平倉合約（無 OI 資料源 → 以成交量代理，標籤註明）② 交易計畫（未公開纏論完整原始碼 → 以 MACD／EMA20／ATR／擺動高低推估入場區、確認價、止損、兩檔目標）③ 自動動能區間／突破通道（缺成交量柱與儀表 → 以回歸通道＋POC、通道線＋突破標記近似）④ ZigZag 斐波回測／擴展（無 TradingView ZigZag 函式庫 → 以 ATR(10)×3 反轉門檻自製 ZigZag）。其餘（WMA、HMA、VWMA、ALMA、TSI、均線偏離度、多均線組合、7/21 均線、TV MACD／KDJ／布林、24h 成交量、CVD、時段成交量累計、RSI 背離、馬丁格爾 DCA、成交量分佈、區間高低點、Coil 日線天花板/地板）皆依腳本邏輯或描述以純前端 OHLCV 重寫；另 6 組買賣訊號型指標（買賣轉折訊號、SuperTrend+平均成本、Buy Sell Signal、維加斯通道、交易計畫、TW 底部擠壓）的計算邏輯仍保留在 `lw-lab-ind.js`，但不列入內建清單，改以公開範例腳本提供。
  - 資料視窗限制：預設 400 根；Vegas 576/676 等長週期在資料不足時以首值起算；亞洲時段箱型（18:00–02:00 台北）在台股日盤資料不會出現屬正常
- **資料格式**：直接映射 `/api/candles` 的 `time`（UTC 秒）、`open/high/low/close/volume`，不改後端；前端會過濾非有限數值、確保時間嚴格遞增與 OHLC 一致性
- **即時更新**：輪詢 `/api/live-quote`（僅提供即時 bar 的市場），以 `quote.bar` 更新最後一根或接續新 bar，並同步更新所有已建立的疊加與副圖指標（含 Supertrend 斷線處理）
- **台股紅漲綠跌**：沿用主工作台 `localStorage` 的 `tw-enhance:red-up` 設定
- **不影響主圖**：主工作台的畫線、指標、警示、模擬交易與 MIS 即時 K 線均未改動

## 安裝檔體積
- 安裝檔必須小於 35,000,000 bytes（避免安全軟體清除）；vendor 套件約增加 67 KB 壓縮後體積
- 為騰出空間，`public/battle-audio` 的 rifle／cannon／impact 由 44.1 kHz WAV 重新編碼為 160 kbps 單聲道 MP3（時長不變：0.4s／0.92s／1.2s），`app.js` 音效路徑與 `credits.txt` 同步更新；原 WAV 備份在 `backup_lw_lab/battle-audio`
- 最新安裝檔：`installer/out/TrendWorkbench-3.11.6-Setup-x64.msi`（26,910,720 bytes；ProductCode 每次建置唯一，因此 SHA256 每次建置皆不同，以建置腳本輸出與 Release 附件為準）；3.3.3 起的舊版 `.exe` 安裝檔在 `installer/releases15`；改名／配色改版前的備份在 `backup_independent_chart`

## Git 版本控制與安裝檔版本標記
- 專案根目錄（`C:\Users\user01\Downloads\趨勢交易分析工具`）已初始化 Git：分支 `main`、baseline commit `95c7107`、標籤 `v3.0.0`；`.gitignore` 排除 `data/`、`logs/`、`圖/`（使用者內容）、`runtime/`（大型執行檔）、`安裝檔/`
- `pack_payload.py` 與 `build_installer.ps1` 改為：打包時排除 `.git` 與使用者資料；即時讀取 Git（commit／short／branch／tag／dirty）與建置時間，寫成暫存的 `build-info.json` 覆寫進安裝包（不弄髒專案工作區），並印出 `GIT 95c7107 (main @ v3.0.0)` 與 `BUILT_AT`
- 安裝程式顯示與 metadata：視窗標題與主標題為「趨勢交易分析工具 3.0.0 · Git 95c7107」、下方小字顯示 Git 與建置時間；檔案資源 `FileVersion=3.0.0.0`、`ProductVersion=3.0.0+git.95c7107`；解除安裝登錄新增 `BuildGit`、`BuildTime`
- 安裝後的 `build-info.json` 含 `version/buildId/port/gitCommit/gitShort/gitBranch/gitTag/gitDirty/builtAt`（`buildId` 保持不變，啟動器的健康檢查不受影響）
- 之後出包流程：遞增版本（見下節）→ `git commit` → `git tag vX.Y.Z` → 執行 `build_installer.ps1`；未指定輸出路徑時檔名自動為 `趨勢交易分析工具-Setup-<version>-git<short>.exe`（工作區有未提交變更時 short 會帶 `-dirty`）

## 版本號規則（邏輯遞增 3.0.0 → 3.1.0）
- 採 `major.minor.patch`：新增功能／指標／介面改版 → **minor +1**（本次 3.0.0 → 3.1.0）；錯誤修正或小調整 → **patch +1**；不相容變更 → **major +1**（minor／patch 歸零）
- 使用 `installer/bump_version.ps1 -Part minor|patch|major [-Commit] [-Tag] [-Message "..."]`：一次同步更新 `build-info.json` 與 `server.mjs` 的 `/health` version，並可自動提交與打 `vX.Y.Z` 標籤（本次已用它升到 3.1.0）
- 版本顯示位置：安裝程式標題「趨勢交易分析工具 <version> · Git <short>」與下方建置時間、檔案 `ProductVersion <version>+git.<short>`／`FileVersion <version>.0`、安裝檔檔名 `<version>-git<short>`、登錄 `DisplayVersion`／`BuildGit`／`BuildTime`、`/health` 的 `version`、打包內 `build-info.json`
- 目前狀態：版本 `3.3.3`、commit `a212e91`、標籤 `v3.3.3`（前一版：`3.3.2`／`cda7d8f`／`v3.3.2`；`3.3.1`／`d8ebc8c`；`3.3.0`／`187a125`；baseline：`3.0.0`／`95c7107`）

## 測試（可重跑）
- `browser_lw_lab.mjs`：無頭 Chrome 實測獨立圖表（28 項：vendor 版本、改名與主介面配色、4 預設窗格、資料 1:1 映射、指標面板 8＋13 項、切換與動態窗格重建、全部指標啟用後數值範圍與不變量、重設、指標面板開關、期切換、即時 bar 更新含疊加指標、外匯市場、無例外）
- `test_lw_assets.mjs`：靜態資產與音效（13 項：獨立圖表頁面／JS、vendor 與授權檔、MP3／WAV、app.js 路徑、credits、dock 入口改名）
- `browser_ai_link.mjs`：主頁 dock「獨立圖表」入口文字、連結、主介面青色配色與其他 dock 按鈕樣式檢查
- `browser_lw_lab.mjs`：獨立圖表 50 組指標完整測試（31 項）
- `test_lw_assets.mjs`：靜態資產（16 項，含 `lw-lab-ind.js`／`lw-lab-agent.js`／`lw-lab-agent-guide.html`）

## 智能體結構化分析（可畫線）（3.11.13 → 3.11.14）

- 結構引擎（`public/lw-lab-agent.js`，頁面無關）：`buildStructure(candles, ind, meta, intervalKey)` 由 K 線幾何推出三類客觀事實——**顯著轉折點**（左右各 3 根內唯一的高／低點）、**連接斜線**（最近兩個同類轉折點連線：低點連線／高點連線，含跨幾根與每根變動百分比）、**水平參考位**（以 `max(ATR×0.6, 收盤×0.4%)` 為容差分群轉折價位，取近期被觸及 ≥2 次者，收盤上下各最多 2 個，含觸及次數）
- 報告與畫線共用同一份結構資料：快照新增「結構化分析」分區；`structureText()` 產出純事實文字並附免責聲明
- `structureMarks(structure)` 把結構轉成畫線 mark（`{id, tool, start:{time,price}, end?}`），格式同時符合獨立圖表與主程式 `app.js` 的 mark 檢查（id 為字串、tool 屬於既有 15 種工具、time 為安全整數秒、price 有限）
- 獨立圖表（`public/lw-lab.js`）：智能體面板與右鍵選單新增「結構分析（畫線）」晶片／項目，點選後把結構線套用到圖表 SVG；每次重畫先清掉舊的智能體線避免疊圖；畫線存進既有 `lw-lab:drawings-v1:` 儲存
- 主介面（`public/tw-enhance.js`）：右鍵選單「AI 快速分析」子選單新增「結構分析（畫線）」，把結構線寫進主程式自己的 `trend-chart-drawings-v1:` 儲存並 dispatch `workbench-drawings-changed` 讓主程式重畫；寫入前先用主程式已寫過的鍵（比對市場／代碼／週期）比對候選鍵，寫入後**驗證主程式確實畫出來**，沒有就換下一把候選鍵，全部失敗則回報並建議改用獨立圖表
- 結構線一律以 `agent-` 前綴標記，與使用者手動畫線分開管理；兩處右鍵選單皆新增「清除智能體畫線」，只移除智能體畫的線（主介面清除後可一鍵復原）
- 合規 stance：結構內容只呈現 K 線幾何與歷史觸及次數，**不輸出方向結論、評分、停損或目標價**；結構化分析不進雲端 AI 路徑，畫線由確定性的本機引擎計算
- 測試：`tests/browser_lw_lab_structure.mjs`（16 項）涵蓋引擎欄位與合規、分組水平位數量與觸及次數、mark 格式、獨立圖表畫線與渲染、儲存持久化、只清除智能體線、主介面右鍵接線、主介面實際畫出來與清除；並更新 `browser_lw_lab_drawers.mjs`（晶片 6→7、報告分區 6→7）與 `browser_lw_lab_draw.mjs`（右鍵選單項目）斷言
## 獨立圖表：新聞與圖表智能體（3.1.0 → 3.2.0）
### 後端
- `news.mjs`：`GET /api/news`（`symbol`／`name`／`market`／`q`／`limit` 1–50／`refresh=1`）；來源為 Google News RSS（zh-TW）→ Yahoo Finance RSS → Yahoo 搜尋新聞三段備援；記憶體快取 3 分鐘，來源失敗時回傳最後成功結果並標記 `stale`；回傳 `items[{title,link,source,publishedAt,summary?}],sources,fetchedAt,cached,stale`
- `agent.mjs`：`GET/POST /api/agent/config`（供應商 openai／gemini／anthropic／custom，端點、模型、金鑰；金鑰只寫入本機 `data/agent.json`，回應僅回遮罩 `keyMasked`，支援 `clearKey`）；`POST /api/agent/chat`（OpenAI 相容 `/chat/completions` 或 Anthropic `/v1/messages`，帶入目前圖表摘要作 system context，逾時 45 秒，錯誤訊息不洩漏金鑰）
- `server.mjs`：新增 `/api/news`（GET）與 `/api/agent/*`（寫入類端點套用同源 Origin 與 JSON Content-Type 檢查）
### 前端（`public/lw-lab-agent.js`、`public/lw-lab.js`、`public/lw-lab.html`）
- 標題列新增「新聞」「智能體」按鈕，右側抽屜（同時只開一個，Esc／× 可關閉，抽屜位置隨標題列高度調整）
- **新聞**：顯示目前標的的新聞清單（標題可點開新視窗、摘要、來源、相對時間、↗），支援關鍵字搜尋／清除、重新整理（`refresh=1`）、開啟時每 120 秒自動更新、頁尾顯示來源與更新時間／快取狀態
- **圖表智能體**：本機技術分析引擎（`LWLabAgent`）依目前 K 線與 50 組指標產生事實型報告（趨勢與均線、動能指標、量能、波動與區間、近期高低點區、風險提醒，含訊號分布計數、高低點區觸及次數與免責聲明；不輸出多空結論、總分、信心度與停損／目標價）；提供 7 個快速提問（快速分析／**結構分析（畫線）**／均線結構／高低點區／指標數值／波動與風險／量能）與規則式問答、新對話、聊天氣泡
- **可選 AI 模型**：智能體面板「AI 模型設定」可選供應商、端點、模型、金鑰（只存後端本機、畫面只顯示遮罩）；有金鑰時對話改送 `/api/agent/chat` 並附帶本機摘要，失敗時顯示錯誤氣泡並自動以本機分析回覆；未設定時完全使用本機模式
- 限制：本機分析為規則式技術面整理，不讀新聞內容做情緒評分；新聞與 AI 對話需網路（新聞來源不可用時可回 `stale` 快取或顯示失敗訊息）；「未平倉合約」等代理指標已於面板標註
### 測試
- `test_news_agent.mjs`（22 項，含 7 個供應商預設與 Groq／Ollama 端點模型自動帶入）：`/api/news` 三來源／快取／refresh／搜尋／驗證、`/api/agent/config` 同源與 Content-Type 檢查、金鑰遮罩與持久化、`clearKey`、無金鑰對話 400、405 等
- `browser_lw_lab_drawers.mjs`（35 項）：新聞抽屜開關／版面位置／載入清單／搜尋／清除／重新整理；智能體問候／快速分析報告六區塊／四種問答／未知問題回退／新對話／AI 設定儲存與遮罩／失敗回退本機／清除金鑰／Esc 與關閉鈕／無例外


## 獨立圖表：智能體設定引導與免費 API 站點（3.2.0 → 3.3.0）
- 新增教學頁 `public/lw-lab-agent-guide.html`（獨立靜態頁、主介面配色）：快速開始 3 步驟、免費 API 站點卡片、本機 Ollama 安裝流程、欄位怎麼填、常見錯誤排除（401／403／404／429／逾時／空白回覆／回退本機）、隱私與安全、免責與資料整理日期（2026-12-23）；頁首與頁尾可返回 `/lw-lab.html`
- 免費站點卡片（含 anchor id 供面板提示連結）：`#gemini` Google AI Studio（免綁卡免費額度；`aistudio.google.com/apikey`；端點 `https://generativelanguage.googleapis.com/v1beta/openai`）、`#groq` Groq（免綁卡限速免費；`console.groq.com/keys`；`https://api.groq.com/openai/v1`）、`#openrouter` OpenRouter（:free 模型；`openrouter.ai/keys`；`https://openrouter.ai/api/v1`）、`#ollama` 本機 Ollama（`ollama.com/download`；`http://127.0.0.1:11434/v1`）、`#cloudflare` Workers AI、`#pollinations` Pollinations、`#siliconflow` SiliconFlow（中國站）、`#cerebras` Cerebras（已改需綁付款方式）、`#directory` free-llm.com 第三方總覽
- 供應商預設（`agent.mjs`）由 4 個擴為 7 個：`openai`、`gemini`（預設模型更新為 `gemini-2.5-flash-lite`）、`groq`（`llama-3.3-70b-versatile`）、`openrouter`（`meta-llama/llama-3.3-70b-instruct:free`）、`ollama`（`qwen3:8b`）、`anthropic`、`custom`；切換供應商自動帶入端點與模型
- 智能體面板：「AI 模型設定」內新增「設定引導教學與免費 API 站點 ↗」（另開新視窗）連結與供應商提示文字（`#lab-agent-provider-hint`，切換供應商即更新）；歡迎訊息補上教學入口說明
- 測試更新：`test_news_agent.mjs` 22/22、`test_lw_assets.mjs` 16/16、`browser_lw_lab_drawers.mjs` 28/28（含 7 供應商選單、教學連結、Groq 端點／模型自動帶入、教學頁 9 張卡片／6 個目錄錨點／2 張表格／外部連結新分頁安全屬性）；已安裝版 11/11
- 提醒：免費額度、模型名稱、端點與地區限制依各站公告為準，站點資訊整理於 2026-12-23，最終以官方頁面為準

## 智能體設定介面改版（3.3.0 → 3.3.1）
- 智能體抽屜改為「聊天」與「AI 模型設定」兩個檢視：聊天檢視（`#lab-agent-chat`）包含訊息、快速提問、輸入框；設定檢視（`#lab-agent-settings-view`）有獨立標題列與明顯的「← 返回智能體」返回鍵（上方 `#lab-agent-settings-back` 與下方 `#lab-agent-settings-back2`，主色按鈕 30px 高）
- 設定入口更顯眼：抽屜標題列新增「AI 設定」按鈕（`#lab-agent-settings-btn`，青色強調、開啟時 aria-pressed）；聊天檢視最上方新增醒目設定橫幅 `#lab-agent-banner`（未設金鑰：提示「目前使用本機技術分析模式」＋主按鈕「立即設定 AI 模型」＋「免費 API 站點與教學 ↗」；已設金鑰：綠色「AI 模型已啟用：站點 · 模型（金鑰遮罩）」＋「變更設定」）
- 操作流程：Esc 在設定檢視時先返回聊天（不關閉抽屜），再按一次才關閉；「新對話」會自動回到聊天檢視；儲存／清除金鑰後橫幅與頁尾即時更新
- 教學頁 `lw-lab-agent-guide.html` 右上新增「← 返回上一頁」按鈕（`#guide-back`，history.back、無上一頁時回 `/lw-lab.html`），與原有「← 返回獨立圖表」連結並列
- 測試：`browser_lw_lab_drawers.mjs` 35/35、`test_lw_assets.mjs` 16/16、`browser_lw_lab.mjs` 31/31、已安裝版 8/8

## 樣本加倍與 Groq 端對端驗證（3.3.1 → 3.3.2）
- 獨立圖表預設載入由 400 根加倍為 **800 根 K 線**（實測台股／美股／港股／大宗商品／美股期貨／外匯／加密貨幣／永續／亞洲期貨在 limit=800 皆可取得 800 根；1M 月線受來源歷史限制可能較少）
- 本機智能體摘要（summary）開頭與「波動與區間」首行明示「分析樣本：N 根 K 線（起訖時間）」；樣本少於 200 根時才加註代表性提醒
- 送外部 AI 模型的 context 新增 `bars`、`rangeFrom/rangeTo`、`recentBars`（最近 40 根 K 線 O/H/L/C/V 表）與摘要；`agent.mjs` system prompt 要求依摘要實際樣本數回答、不得假設只取得少量 K 線或捏造樣本數
- Groq 端對端驗證：已依使用者指示取消（驗證腳本 verify_groq_e2e.mjs 與結果檔已移除，未執行任何 Groq 金鑰驗證）
- 測試更新：`browser_lw_lab.mjs` 31/31（800 根樣本、結構與映射、Vegas 長週期門檻調整）、`browser_lw_lab_drawers.mjs` 36/36（樣本標示、樣本範圍與最近 40 根 context）
- 3.3.2 安裝檔已部署到 Downloads；其後已升級安裝 3.3.3（使用者端已先自行升級至 3.3.2，隨後更新為 3.3.3）；Groq 端對端驗證已取消

## 儲存後自動返回（3.3.2 → 3.3.3）
- 智能體設定檢視按「儲存設定」成功後（含清除金鑰）：自動關閉設定檢視並返回聊天；已設定金鑰時保留綠色「AI 模型已啟用：站點 · 模型（遮罩）」橫幅，未設定或清除後為藍色本機模式橫幅；設定失敗時留在設定檢視並顯示錯誤訊息
- 測試：`browser_lw_lab_drawers.mjs` 37/37（新增「儲存後自動關閉設定、返回聊天、保留綠色啟用橫幅」檢查）
- 安裝狀態：已安裝版已更新為 3.3.3（commit a212e91／v3.3.3）；3.3.3 安裝檔在 Downloads（Setup-3.3.3-gita212e91.exe 與 Setup.exe）
## 已啟用提示收攏（3.3.3 → 3.3.4）
- AI 模型已啟用時，聊天檢視的綠色提示由整條橫幅改為左側小膠囊（`.lab-agent-banner.ai.compact`、`#lab-agent-banner-toggle`，實測 23px 高、寬度只佔內容約 308px，不佔滿 400px 抽屜）；文字為「● AI 已啟用 · 站點 · 模型 ▾」，金鑰遮罩與完整說明放在 tooltip（title）
- 點擊膠囊展開完整內容（「AI 模型已啟用：站點 · 模型」＋金鑰遮罩小字＋「變更設定」＋「免費 API 站點與教學 ↗」＋「收合 ▴」）；按「收合 ▴」、儲存設定成功或按 Esc 都會收回膠囊（Esc 在展開狀態先收合，再按一次才關閉抽屜）
- 未設定金鑰或清除金鑰後維持原本藍色完整橫幅（「立即設定 AI 模型」＋教學連結）；關閉／重開抽屜與重開設定頁會保留展開狀態，儲存設定成功一律回到收攏狀態
- 測試：`browser_lw_lab_drawers.mjs` 41/41（新增膠囊高度 ≤30px 且寬度不佔滿、點擊展開顯示遮罩／變更設定／教學／收合、按收合回到膠囊、Esc 先收合不關抽屜）、`browser_lw_lab.mjs` 31/31（800 根樣本斷言容忍交易時段自動接上的當日即時 K 棒 801）、`test_lw_assets.mjs` 16/16、`test_news_agent.mjs` 22/22、`test_remove_cn.mjs` 14/14
- 安裝狀態：3.3.4 安裝檔已建置並部署到 Downloads，已靜默安裝更新已安裝版（顯示版本 3.3.4）
## 上游 HTTP 錯誤訊息改進（3.3.4 → 3.3.5）
- `agent.mjs`：上游非 2xx 改為 `await httpError(res)`，新增 `upstreamDetail(res)` 讀取上游回應（JSON `error.message`／`message`／純文字），清洗換行、截斷 180 字、若含金鑰則替換為 `***`；錯誤訊息附「（上游訊息：…）」
- 新增 HTTP 402 對應：「AI 模型額度或餘額不足（HTTP 402）：此站點要求加值或付費方案，請改用免費模型（例如 OpenRouter 的 :free、Google Gemini、Groq 或本機 Ollama），或到該站點加值後再試。」；401／403、429、404 與其他狀態（含 5xx／400）也附上游訊息，其他狀態提示「請檢查模型名稱、端點與帳號方案」
- 教學頁 `lw-lab-agent-guide.html` 錯誤排除表新增「額度或餘額不足（HTTP 402）」一列
- 測試：新增 `test_agent_http_error.mjs` 9/9（fetch stub 模擬 402／401／429／404／500／400 純文字／金鑰回顯遮蔽／Anthropic 分支 402／200 正常回覆）；`test_news_agent.mjs` 22/22、`test_lw_assets.mjs` 16/16、`browser_lw_lab_drawers.mjs` 41/41
- 安裝狀態：3.3.5 安裝檔已建置並部署到 Downloads，已靜默安裝更新已安裝版
## 上游錯誤解析修正（3.3.5 → 3.3.6）
- 修正 `upstreamDetail` 未處理 JSON 陣列包裝的上游錯誤（Google AI Studio 回傳 `[{ "error": { "code": 402, "message": "..." } }]`），導致上游訊息為空；現可正確顯示（例如 402 附上「Your prepayment credits are depleted…」）
- 診斷紀錄：已安裝版使用者設定為 Gemini（`gemini-2.5-flash-lite`、金鑰 `AQ.A…YBIg`），實測上游回傳 HTTP 402「Your prepayment credits are depleted…」（Google 預付額度用盡，非網路或本機問題）；本機無 OpenRouter 金鑰
- 新增 `openrouter_free_test.mjs`：由環境變數 `OPENROUTER_API_KEY` 讀取金鑰，將已安裝版設定切換為 OpenRouter `meta-llama/llama-3.3-70b-instruct:free` 並送出測試問題一次，僅輸出遮罩與回覆結果
- 測試：`test_agent_http_error.mjs` 10/10（新增陣列包裝 402 案例）、`test_news_agent.mjs` 22/22
- 安裝狀態：3.3.6 安裝檔已建置並部署到 Downloads，已靜默安裝更新已安裝版
## 代碼審查修正（3.3.6 → 3.3.7）
審查範圍 v3.1.0→HEAD（0 Critical / 5 High / 9 Medium / 10 Low），全部修正：
- High：
  1. Anthropic 首則訊息須為 user：`cleanMessages` 移除開頭非 user 訊息；前端歡迎詞加 `welcome:true` 不再進 history
  2. 智能體送出中按「新對話」競態：`state.agent.reqSeq` 序號作廢舊回應、pending 改用物件參照、newAgentChat 遞增序號
  3. 設定寫檔失敗仍生效：先組 `next`，`persist(next)` 成功後才 `config = next`；失敗清 `.tmp` 並附錯誤碼
  4. 設定讀取失敗被當未設定金鑰：`configError` 狀態＋紅色錯誤橫幅（「重試讀取」）＋頁尾提示＋提問時錯誤氣泡
  5. `agent.json` 損壞被吞：區分 ENOENT、`loadWarning`／`configWarning` 顯示於設定頁、儲存前備份 `agent.json.bak`
- Medium：新聞來源部分失敗／0 筆回 `partial／empty／warnings` 且 0 筆不快取、`parseRss` 驗根標籤；上游非 JSON 改「回應格式無效」、網路錯誤附原因；新聞載入失敗清空舊清單與頁尾；stale 30 分鐘上限＋`staleReason`＋刷新失敗提示＋頁尾含日期；設定未載入時儲存／清除／切換供應商明確提示；本機分析例外訊息（「本機分析失敗：…」）；樣本 <200 提醒移入「風險提醒」章節；`maskKey` 少於 16 字元全遮罩
- Low：`PROVIDERS` 改用 `hasOwnProperty`、無效供應商回 400；關閉新聞抽屜重置 loading／按鈕；RSS 實體改用 `String.fromCodePoint`；baseUrl 限非 loopback 必須 https 並拒 link-local／metadata；上游 fetch 關閉重導（`redirect:'error'`）；上游與新聞回應大小上限（AI 1MB／錯誤 8KB／RSS 1MB）＋`/api/news` 檢 `Sec-Fetch-Site`；`data/agent.json` 寫入用 `wx`＋非 Windows chmod 0700／0600＋設定頁與教學頁加分享前清除金鑰提醒；HTML 回應加 CSP（inline script 以 sha256 hash 放行）；前端 `getJson／postJson` 加逾時（預設 60s、新聞 90s、設定 15s）；本機引擎訊號 <5 或樣本 <60 標「資料不足」，樣本 <200 問答開頭加提醒
- 測試：`test_agent_http_error.mjs` 20/20、`test_news_agent.mjs` 30/30、`browser_lw_lab_drawers.mjs` 47/47、`test_lw_assets.mjs` 16/16、`test_remove_cn.mjs` 14/14、`browser_features.mjs` 16/16、`test_tw_backend.mjs` 26/26、`smoke_tw.mjs` 15/15
- 安裝狀態：3.3.7 安裝檔已建置並部署到 Downloads，已靜默安裝更新已安裝版
## 獨立圖表：完整畫線工具列（3.3.7 → 3.4.0）
- 新增畫線工具列（`#lab-draw-bar`）：畫線選單 `#lab-draw-picker`／`#lab-draw-menu`（分「線條／通道／矩形與測量」三組）＋「撤銷」`#lab-draw-undo`＋「退出」`#lab-draw-exit`＋「刪除選中」`#lab-draw-delete`＋「清除全部」`#lab-draw-clear`（兩段確認）＋提示 `#lab-draw-hint`
- 15 種工具對齊主介面（`DRAW_TOOLS`）：趨勢線（Alt+T）、射線、資訊線、延長線、趨勢角度、水平線（Alt+H）、水平射線（Alt+J）、垂直線（Alt+V）、橫線（Alt+C）、平行通道、回歸趨勢、平頂/平底、不相交通道、矩形區間、區間測量；快捷鍵與主介面相同
- 互動：選工具後點圖設定錨點（1／2／3 點），滑鼠移動顯示虛線預覽，右鍵取消當前錨點、Esc 先取消錨點再退出工具；完成自動存入 `localStorage`（`lw-lab:drawings-v1:<market>:<symbol>:<interval>`，上限 200 筆）；非畫線模式下點選畫線→顯示拖曳端點（調整時間與價格）、可拖曳本體平移、Delete／Backspace 或按鈕刪除、撤銷上一筆
- 繪圖以 SVG 圖層覆蓋主圖窗格（`.lab-draw-layer`，pointer-events:none，事件由 `#lab-chart` 捕獲監聽），依 `chart.timeScale().width()` 與 `chart.panes()[0].getHeight()` 裁切、座標以 `timeToCoordinate`／`priceToCoordinate` 換算；視窗縮放、可見範圍變更、副圖重建、即時棒更新、載入新標的都會自動重繪
- 各工具內容：水平線／水平射線／橫線顯示價格標籤；資訊線與區間測量顯示價差與漲跌百分比（測量另畫矩形）；趨勢角度顯示角度（度）；回歸趨勢以錨點間收盤價線性回歸畫中心線與上下 ±最大偏差通道線；平行通道畫兩條延伸線＋連接線；平頂/平底為水平線段；不相交通道為兩條等距線段；矩形區間為半透明矩形
- 除錯 API：`__lwLab.draw`、`drawTool(id)`、`drawState()`、`drawUndo()`、`drawDeleteSelected()`、`drawClear()`、`renderDrawings()`
- 測試：新增 `browser_lw_lab_draw.mjs` 19/19（工具列 3 組 15 工具與快捷鍵、選工具提示、虛線預覽、兩點完成＋localStorage、14 種工具建立與圖形檢查、Esc 退出、清除全部兩段確認、選取／端點拖曳／Delete／撤銷、右鍵取消錨點、Alt+H、重載後持久化、無執行期例外）；`browser_lw_lab.mjs` 31/31、`browser_lw_lab_drawers.mjs` 47/47、`test_lw_assets.mjs` 16/16、`test_remove_cn.mjs` 14/14
- 安裝狀態：3.4.0 安裝檔已建置並部署到 Downloads，已靜默安裝更新已安裝版
## 獨立圖表：圖表右鍵選單（3.4.0 → 3.5.0）
- 圖表上按右鍵開啟選單 `#lab-ctx-menu`（`role=menu`，`z-index 70`）；結構對齊主介面截圖：「AI 智能體」群組 →「✦ 問 AI 智能體...」「✦ AI 快速分析 ›」「✦ 自訂提問 ›」＋分隔線＋「✎ 新增畫線 ›」「＋ 新增指標...」；子選單 `#lab-ctx-sub` 懸停／點擊展開、靠右或靠左自動翻轉並限制在視窗內
- 「問 AI 智能體...」：開啟智能體抽屜（聊天檢視）並聚焦輸入框 `#lab-agent-input`
- 「AI 快速分析 ›」：列出快速分析與 5 個快速提問（快速分析／目前趨勢／支撐壓力／指標訊號／風險提醒／量能）；點「快速分析」執行完整報告，其餘直接送出該問題
- 「自訂提問 ›」：「輸入自訂問題…」開啟並聚焦輸入框；另附 4 個範本（用三句話總結目前走勢／風險與停損參考／多空情境與關鍵價位／量價與動能是否配合），點擊直接送出
- 「新增畫線 ›」：分線條／通道／矩形與測量三組列出 15 種工具（含快捷鍵文字，例如「趨勢線（Alt+T）」），點擊直接進入該工具畫線模式
- 「新增指標...」：開啟既有指標面板 `#lab-ind-panel`
- 右鍵在畫線工具模式仍為取消當前錨點／退出工具；Esc 優先關閉右鍵選單（不影響已開啟的抽屜）；點擊選單外、視窗縮放／捲動、失焦都會關閉選單
- 測試：`browser_lw_lab_draw.mjs` 29/29（新增 10 項：右鍵選單結構與 5 個項目／分隔線、AI 快速分析子選單、點擊快速分析開啟抽屜並產生報告、自訂提問子選單與送出、新增畫線 3 組 15 工具與啟用畫線模式、新增指標開啟面板、問 AI 智能體聚焦輸入框、Esc 優先關閉選單）；`browser_lw_lab.mjs` 31/31、`browser_lw_lab_drawers.mjs` 47/47、`test_lw_assets.mjs` 16/16、`test_remove_cn.mjs` 14/14
- 安裝狀態：3.5.0 安裝檔已建置並部署到 Downloads，已靜默安裝更新已安裝版
## 智能體視窗：橫向拉伸與一鍵放大（3.5.0 → 3.6.0）
- 智能體抽屜（`#lab-agent-panel`）左緣新增拖曳把手 `#lab-agent-resize`（role=separator、cursor ew-resize、pointer capture 實作；hover／拖曳時顯示把手亮條），拖曳可橫向調整寬度（最小 320px、最大 視窗寬 − 28px）；拖曳中鎖定正文選取（body.lab-drawer-resizing）
- 抽屜標題列新增「放大」按鈕 `#lab-agent-expand`（aria-pressed）：一鍵放大至 視窗寬 − 28px（右側維持 14px 邊距、放大時隱藏把手、按鈕改「還原」）；再按一下還原先前寬度；雙擊左緣把手也可切換放大／還原
- 寬度與放大狀態存 `localStorage`（`lw-lab:agent-panel` = `{width, maximized}`），重新整理後保留；視窗縮放時自動重新夾限寬度（最大化同步跟隨）
- 除錯 API：`__lwLab.agentPanel`、`applyAgentPanelWidth()`、`toggleAgentMaximize()`
- 測試：`browser_lw_lab_drawers.mjs` 52/52（新增 5 項：把手 ew-resize 與放大按鈕初始狀態、一鍵放大至 vw−28 且按鈕變「還原」/把手隱藏、還原回 400px、拖曳把手 +90px 加寬並寫入 localStorage、重載後保留寬度）；`browser_lw_lab_draw.mjs` 29/29、`browser_lw_lab.mjs` 31/31、`test_lw_assets.mjs` 16/16、`test_remove_cn.mjs` 14/14
- 安裝狀態：3.6.0 安裝檔已建置並部署到 Downloads，已靜默安裝更新已安裝版
## 未來日期延伸與模擬交易推薦交易所（3.6.0 → 3.7.0）
- 獨立圖表時間軸延伸未來日期：新增 `buildFutureTimes`／`futureSeriesData`，依週期在最後一根 K 線後延伸未來日期（1m/5m 60 根、15m/30m/1h 48 根、4h 40 根、1d 45 根、1w 26 根、1M 24 根；1M 以 UTC 月份遞增）；以隱藏、不影響自動縮放的輔助線系列 `S.future`（`lineVisible:false`、`autoscaleInfoProvider→null`）承載未來時間點，使時間軸出現未來日期刻度並預設可見（可見範圍 `n−120 ~ 總點數+1`）；即時棒新增時重算未來日期並保留原可見範圍；`snapshot()` 新增 `futureBars`、`mainBars` 只計實際 K 線
- 畫線可錨定未來日期：`drawPanePoint` 改用合併索引（實際 K 線＋未來日期），新增 `drawTimeAt`／`drawIndexTime`；拖曳本體可跨實際／未來日期移動；回歸趨勢仍只以實際 K 線計算
- 主介面模擬交易面板（`tw-enhance.js`）比照智圖新增「推薦交易所（真實交易開戶）」區塊 `#twe-paper-exchanges`：幣安 Binance（`ref=RA1H0KB2`）、Pionex 派網（`r=0y6ySFSJUJe`）、Mitrade（`inviteCode=VX3SU` 落地頁，註記「CFD 差價合約」），皆 `target="_blank" rel="noopener noreferrer"`、含 hover 樣式（`tw-enhance.css` `.twe-live-link` 等）；不影響本機模擬交易
- 測試：`browser_lw_lab.mjs` 32/32（新增未來日期檢查：主序列 800 根、未來輔助點 45 點、順序遞增、`coordinateToTime(timeToCoordinate(最後未來日))===`最後未來日、右側可見範圍已延伸）；`browser_lw_lab_draw.mjs` 31/31（新增未來空白日期存在、可在未來區域畫線並錨定未來時間）；`browser_features.mjs` 17/17（新增推薦交易所區塊與三個連結／推薦碼／新分頁安全屬性）；`browser_lw_lab_drawers.mjs` 52/52、`test_lw_assets.mjs` 16/16、`test_remove_cn.mjs` 14/14、`test_paper_engine.mjs` 12/12
- 安裝狀態：3.7.0 安裝檔已建置並部署到 Downloads，已靜默安裝更新已安裝版
## Mitrade 推薦連結修正（3.7.0 → 3.7.1）
- 修正 `tw-enhance.js` Mitrade 推薦連結追蹤參數為 `t=1797802004785`（與智圖原始連結完全一致）；`browser_features.mjs` 改為比對完整 Mitrade 網址（含全部推薦歸因參數）
- 測試：`browser_features.mjs` 17/17；安裝狀態：3.7.1 安裝檔已建置並部署到 Downloads，已靜默安裝更新已安裝版
## 右鍵選單新增清除選項（3.7.1 → 3.7.2）
- 圖表右鍵選單（`#lab-ctx-menu`）在「新增指標...」後新增分隔線與三項：`#lab-ctx-clear-ind`「清除指標」、`#lab-ctx-clear-draw`「清除繪圖」、`#lab-ctx-clear-all`「全部清除」
- 「清除指標」：關閉全部主圖疊加與副圖窗格指標（`state.show` 全部設 false、儲存偏好、`rebuildSubPanes()` 回到單一主窗格、隱藏主圖疊加序列、清除買賣標記、同步指標面板勾選與計數 `(0)`），保留 K 線與即時更新
- 「清除繪圖」：呼叫 `drawClearAll()` 清除目前圖表全部畫線（含未完成錨點、選取狀態與 localStorage）
- 「全部清除」：同時執行清除指標與清除繪圖
- 三項在無可清除內容時自動停用（`disabled`／`aria-disabled`），停用樣式（opacity .45、not-allowed）；右鍵選單結構現為 8 個項目、2 條分隔線
- 測試：`browser_lw_lab_draw.mjs` 36/36（新增 5 項：選單含三項清除且啟用、清除繪圖只刪畫線、清除指標關閉全部疊加與副圖並保留 K 線/即時、無內容時三項停用、全部清除同時移除指標與畫線）；`browser_lw_lab.mjs` 32/32、`browser_lw_lab_drawers.mjs` 52/52、`test_lw_assets.mjs` 16/16、`test_remove_cn.mjs` 14/14
- 安裝狀態：3.7.2 安裝檔已建置並部署到 Downloads，已靜默安裝更新已安裝版
## 市場／標的選擇後自動載入（3.7.2 → 3.8.0）
- 標的輸入框（`#lab-symbol`）：輸入代碼後變更／失焦（change）或從清單選取（datalist 觸發 input，完全符合選項時自動轉 change）即自動正規化大寫並載入對應 K 線，不需再按「載入 K 線」；同一標的且已有資料時不重複載入；清空不動作；按 Enter 送出表單仍可載入
- 市場切換（`#lab-market`）：改為立即以該市場記住的標的（或預設標的 `DEFAULT_SYMBOLS`）自動載入，同時在背景更新常用清單；若該市場沒有任何可用標的才在清單回來後補選並載入
- 頁尾操作說明補上「選擇市場、標的（輸入代碼或清單選取）或週期後會自動載入對應 K 線」
- 測試：新增 `browser_lw_lab_autoload.mjs` 9/9（初始 2330.TW；清單選取 2317.TW 自動載入；輸入 `2454.tw` 失焦自動載入並正規化為 2454.TW；切換市場到美股自動載入 AAPL；切回台股自動載入記住的 2454.TW；Enter 送出載入 2317.TW；清空不動作；無執行期例外）；`browser_lw_lab.mjs` 32/32、`browser_lw_lab_draw.mjs` 36/36、`browser_lw_lab_drawers.mjs` 52/52、`test_lw_assets.mjs` 16/16、`test_remove_cn.mjs` 14/14
- 安裝狀態：3.8.0 安裝檔已建置並部署到 Downloads，已靜默安裝更新已安裝版
## 市場導航加入各國主要指數（3.8.0 → 3.9.0）
- 新增 `index`（各國指數）市場：後端 `market-data.mjs` 加入 `INDEX_ROWS` 22 個各國主要指數（Yahoo Finance 指數行情）：^TWII 台灣加權指數、^N225 日經225、^KS11 韓國 KOSPI、000001.SS 上證綜合、399001.SZ 深證成份、^HSI 香港恆生、^HSCE 國企指數、^DJI 道瓊工業、^GSPC 標普 500、^IXIC 納斯達克綜合、^NDX 納斯達克 100、^SOX 費城半導體、^RUT 羅素 2000、^GDAXI 德國 DAX、^FCHI 法國 CAC 40、^FTSE 英國 FTSE 100、^STOXX50E 歐洲 STOXX 50、^AXJO 澳洲 ASX 200、^BSESN 印度 SENSEX、^NSEI 印度 NIFTY 50、^STI 新加坡海峽時報、^BVSP 巴西 Bovespa；新增 `normalizeIndexSymbol`（支援代碼、無 ^ 代碼、中英文別名）、`searchIndex`、`indexCandles`（Yahoo chart v8，驗證 instrumentType=INDEX 與週期；1m–1M 全週期）、`popular/searchSingleMarket/SEARCH_MARKETS`、`normalizeSymbol`、`getWorkbenchLiveQuote`（回 unconfigured）、`getOlderHistory`（unsupported）、`getCandles` 分派
- 主介面（`app.js`）：`yr` 與市場導航 `e0` 新增「◎ 各國指數 GLOBAL INDICES」按鈕；`er` 預設清單加入 22 個指數標的（點市場即自動選第一個 ^TWII 並以日線載入、側欄常用標的列出全部指數）；搜尋可用；`qe` 將 index 視為連續時間市場、時區表 xI 加入 index（UTC）、日曆函式 `at()` 對未知市場回傳 unknown；市場切換預設週期特判為 1d；v2 顯示 ◎ 圖示
- 獨立圖表（`lw-lab.js`）：`MARKETS` 新增「各國指數」、`DEFAULT_SYMBOLS.index='^TWII'`；切換到該市場自動載入 ^TWII、清單列出全部 22 個指數、可輸入代碼或名稱自動載入
- 測試：新增 `browser_index_market.mjs` 12/12（搜尋 API 22 筆與中文關鍵字、^TWII 800 根與中文名稱、主介面市場導航含「各國指數」、點擊自動載入 ^TWII 並列 22 檔常用清單、切換 ^GSPC、獨立圖表市場選單與自動載入 ^TWII／^GSPC、無執行期例外）；`test_more_markets.mjs` 36/36、`test_features_api.mjs` 24/24、`test_tw_backend.mjs` 26/26、`browser_fx_market.mjs` 9/9、`browser_features.mjs` 17/17、`browser_lw_lab_autoload.mjs` 9/9、`browser_lw_lab.mjs` 32/32、`browser_lw_lab_draw.mjs` 36/36、`test_remove_cn.mjs` 14/14
- 安裝狀態：3.9.0 安裝檔已建置並部署到 Downloads，已靜默安裝更新已安裝版
## Opus Quant 移植（誠實回測＋風控閘門＋復盤／晉升）（3.9.0 → 3.10.0）
- 新增 `quant.mjs`（零依賴 JS，移植 maxdeg0/opus-5.6（MIT）核心公式）：`normPpf`（Acklam 逆常態）、`luckBar(trials)`（Bailey–Borwein–Lopez de Prado–Zhu 2014 多次嘗試門檻）、`backtest`（訊號 shift(1) 不偷看未來、換倉扣 feeBps）、`tstat`、`maxDrawdown`、`verdict`（t > max(3, luck bar) 且交易數達門檻才算 PASS）。
- 策略庫 `RULES`：`trend50`（收盤 > 50 期均線）、`trend20`、`snapback24`（低於 24 期均線 1.5 個標準差）、`breakout20`（創前 20 期新高）。
- 誠實回測流程：全段計算訊號、僅最後 10–50%（預設 30%）作為考試段計分；每次執行都寫入 `data/trials.csv`（append-only，欄位 trial／timestamp_utc／idea／area／by／verdict／notes），試驗次數會抬高下一次 luck bar。
- 晉升檢查（champion vs challenger）三關：① t 值通過 luck bar 且交易數達門檻 ② 逐期打敗冠軍（差額 t > 2）③ 最大回撤不超過冠軍 1.2 倍。
- 當日復盤（autopsy）：讀 `data/paper.json` 的平倉交易，輸出 markdown（成交預期／實際／滑價、最差與最佳 R、成本、資金費率百分位、進場波動、規則遵守與否、課題）。
- API：`GET /api/quant/rules`、`GET /api/quant/trials`、`POST /api/quant/backtest`、`POST /api/quant/promote`、`GET /api/quant/autopsy?date=`；`featurePath` 已納入 `quant`（寫入端點仍需同源 Origin 與 application/json）。
- 模擬交易風控閘門（移植 opus risk/gate.py）：每筆風險上限 0.5%（僅在有停損時計算，允許名目 = 權益 × 0.5% × 回撤煞車）、回撤煞車（5% → 1x／10% → 0.5x／15% → 0.25x／≥15% → 0 並熔斷）、單日虧損熔斷 -2%、胖手指（單筆名目 > 近期平均開倉 3 倍，需至少 3 筆歷史）；觸發時以 400「風控拒絕：…」擋單，風控狀態於 `/api/paper` 的 `risk` 欄位顯示。
- 模擬交易紀錄欄位補齊：開倉與平倉交易新增 `expectedFill`／`actualFill`／`slippagePct`／`costs`／`worstPointR`／`bestPointR`／`pnlR`／`volAtEntry`／`fundingPctRank`／`ruleFollowed`／`closedAt`／`entryPrice`／`exitPrice`；持倉新增 `riskPerUnit` 與即時最差／最佳 R；停損被放寬時標記 `stopWidened`（平倉後 `ruleFollowed=false`）；未量測欄位為 null（未量測就是未量測）。
- 介面：模擬交易面板新增「策略回測」與「復盤與晉升」兩區（`#twe-q-rule`／`#twe-q-fee`／`#twe-q-min`／`#twe-q-exam`／`#twe-q-run`／`#twe-q-result`／`#twe-q-trials`／`#twe-q-date`／`#twe-q-autopsy`／`#twe-q-champ`／`#twe-q-chall`／`#twe-q-promote`／`#twe-q-report`），帳戶摘要新增風控狀態列，近期成交顯示 R 值與最差／最佳 R。
- 測試：`test_quant.mjs` 32/32、`test_paper_risk.mjs` 20/20、`test_quant_api.mjs` 14/14、`browser_quant.mjs` 12/12；迴歸 `test_paper_engine.mjs` 12/12、`test_paper_fixes.mjs` 10/10、`test_features_api.mjs` 24/24、`test_tw_backend.mjs` 26/26、`test_more_markets.mjs` 36/36、`test_lw_assets.mjs` 16/16、`test_remove_cn.mjs` 14/14、`browser_features.mjs` 17/17。
## 完整標的清單（交易所全量清單 API ＋ 下拉清單整合）（3.10.0 → 3.11.0）
- 新增 `symbols.mjs`：依交易所公開來源建立完整標的目錄，並落地快取 `data/symbols-<market>.json`（24 小時 TTL，來源失效時改用快取）。
  - 台股：證交所上市（`STOCK_DAY_ALL`，1,406 筆）＋ 櫃買中心上櫃（`tpex_mainboard_peratio_analysis` ＋ `tpex_mainboard_daily_close_quotes`），上市標 `xxxx.TW`、上櫃標 `xxxx.TWO`，合計 15,176 檔。
  - 美股：NasdaqTrader `nasdaqlisted.txt` ＋ `otherlisted.txt`（NASDAQ／NYSE／AMEX，去除測試標、權證、優先股、單位），12,166 檔。
  - 加密貨幣：Binance `exchangeInfo`（USDT 計價、TRADING），536 檔。
- API：`GET /api/symbols?market=tw|us|crypto`（回傳 `market`／`label`／`source`／`updatedAt`／`cached`／`symbols[]`）；無完整清單來源的市場回 400 並提示改用搜尋。
- 傳輸最佳化：清單回應支援 gzip（台股由約 700KB 降到約 90KB）；下載走獨立直連通道（不與行情共用代理連線佇列），失敗才回退全域 fetch，逾時 20 秒並重試一次。
- 介面（`/lw-lab.html`）：標的輸入框的 datalist 改載完整清單（不再只取 80 筆熱門標的）；輸入時以完整目錄過濾（代碼開頭優先，其後為代碼／名稱關鍵字，上限 400 筆），清空後還原完整清單；新增 `#lab-symbol-count` 專用筆數提示（如「已載入 15,176 檔台股（上市＋上櫃）標的」）。
- 流程修正：切換市場時完整清單與 K 線載入並行且互不牽連（先前清單載入排在 K 線之後，行情失敗會連帶讓清單不更新）。
- 測試：`test_symbols_api.mjs` 13/13、`browser_lw_lab_symbols.mjs` 12/12（台股 15,176／美股 12,166／加密 536 全量載入、代碼與中文名稱搜尋、由清單選取上櫃標的 6488.TWO 並自動載入 800 根 K 線）；迴歸 `test_paper_engine.mjs` 12/12、`test_paper_fixes.mjs` 10/10、`test_quant.mjs` 32/32、`test_features_api.mjs` 24/24、`test_tw_backend.mjs` 26/26、`test_more_markets.mjs` 36/36、`test_lw_assets.mjs` 16/16、`test_remove_cn.mjs` 14/14。
## 完整標的清單移除權證（3.11.0 → 3.11.1）
- 目標：完整標的清單中的權證（warrant）全部排除。權證不是正股（行使價、到期日、價內外、槓桿型態都與正股不同），混在標的下拉清單與搜尋結果裡容易誤選。
- 辨識規則（以代碼為主、名稱為輔，避免誤刪正股）：
  - 台股：上櫃權證代碼為 `7xxxxx`（`/^7\d{5}$/`）一律排除；名稱規則僅套用於 6 碼代碼、且以「購NN／賣NN／牛／熊」結尾者（`/[購賣]\d{1,2}$|[牛熊]$/`）。實測於公開資料命中 0 筆，因此不會誤刪正股（例如「3687 歐買尬」含「買」字但不是權證）。
  - 台股上市（TWSE `STOCK_DAY_ALL`）原即全為正股與 ETF（`006xxx` 為 ETF 而非權證），維持保留；台股清單不因移除權證而少掉任何上市正股或 ETF。
  - 美股：名稱含 `Warrant`／`Preferred`／`Units?`／`Rights?` 者排除（NasdaqTrader 清單原本僅排除 Warrant 與 Unit，本次補上 Preferred 與 Rights 複數形）。
- 筆數變化：台股 15,176 → 2,829（移除 12,347 筆上櫃權證）；美股 12,166 → 11,877（移除 289 筆權證／單位／優先股／權利）；加密貨幣維持不變（Binance USDT 交易對與權證無關，筆數隨交易所浮動）。
- 快取失效：清單快取檔加入 `schema` 版本欄（目前為 2）。內容規則變更時舊快取（含權證）立即失效並重新抓取，使用者不必等滿 24 小時 TTL 才看到新清單。
- 測試：`test_symbols_api.mjs` 19/19（新增「舊快取（無 schema、含權證）立即失效重抓」、「清單不含任何 7xxxxx 代碼」、「清單不含購NN／賣NN／牛／熊名稱」、「保留 ETF 0050.TW」斷言）、`browser_lw_lab_symbols.mjs` 14/14（新增「下拉清單不含任何 7xxxxx 權證」、「美股清單不含權證／單位／優先股／權利」）；迴歸 `test_paper_engine.mjs` 12/12、`test_paper_fixes.mjs` 10/10、`test_quant.mjs` 32/32、`test_paper_risk.mjs` 20/20、`test_quant_api.mjs` 14/14、`test_features_api.mjs` 24/24、`test_tw_backend.mjs` 26/26、`test_more_markets.mjs` 36/36、`test_lw_assets.mjs` 16/16、`test_remove_cn.mjs` 14/14、`browser_lw_lab.mjs` 32/32、`browser_lw_lab_draw.mjs` 36/36、`browser_lw_lab_autoload.mjs` 9/9、`browser_lw_lab_drawers.mjs` 52/52、`browser_features.mjs` 17/17、`browser_index_market.mjs` 12/12、`browser_fx_market.mjs` 9/9、`browser_quant.mjs` 12/12。
## 移除獨立圖表版本字號（3.11.1 → 3.11.2）
- 問題：獨立圖表頁（`/lw-lab.html`）標題列的徽章會在載入時被注入「lightweight-charts 5.4.0」，把函式庫版本字號直接擺在使用者介面上。
- 修改：
  - `public/lw-lab.html`：徽章改為靜態文字 `lightweight-charts`（移除 `id="lab-version"`），介面上不再出現任何版本字號。
  - `public/lw-lab.js`：移除 `boot()` 中寫入版本字號的那一行（原本為 `'lightweight-charts ' + (LW.version ? LW.version() : '5.x')`）。
- 保留不動：`public/vendor/lightweight-charts.standalone.production.js` 仍為 v5.4.0（函式庫本體與 Apache-2.0 授權／NOTICE 聲明不變），頁面 `<title>` 與頁尾的技術說明文字也不變；本次僅移除使用者介面上的版本字號。
- 測試：`test_lw_assets.mjs` 17/17（新增「獨立圖表頁面不再顯示 lightweight-charts 版本字號」靜態斷言，確認 HTML 與 JS 皆無 `lab-version`／`LW.version`）；`browser_lw_lab.mjs` 33/33（新增瀏覽器層斷言：`.lab-brand` 不含任何數字版本字串、頁面無 `#lab-version` 元素）；迴歸 20 個測試檔全綠。
## 移除獨立圖表 lightweight-charts 徽章（3.11.2 → 3.11.3）
- 承續 3.11.2：3.11.2 只拿掉版本數字（徽章仍顯示 `lightweight-charts`），本版連整個徽章一併移除，標題列回到最乾淨的樣貌。
- 修改（`public/lw-lab.html`）：
  - 移除 `<span class="lab-badge">lightweight-charts</span>` 徽章元素，品牌列改為「獨立圖表 附加模式 · 不影響主圖」。
  - 一併移除因此成為死碼的 `.lab-badge` CSS 樣式（該類別全專案僅此一處使用，移除後無殘留引用）。
- 保留不動：頁面 `<title>`（獨立圖表 · lightweight-charts — 趨勢交易分析工具）、頁尾技術說明、`public/vendor/lightweight-charts.standalone.production.js`（函式庫本體仍為 v5.4.0）、Apache-2.0 授權／NOTICE 聲明與主介面 dock 按鈕的 tooltip。本次僅移除標題列上的可見徽章。
- 測試：`test_lw_assets.mjs` 17/17（斷言升級為「頁面無 `lab-badge`／`lab-version`、無 `lightweight-charts 5.x` 字樣、JS 無 `LW.version` 注入」）、`browser_lw_lab.mjs` 33/33（瀏覽器層斷言升級為「無 `.lab-badge` 元素、品牌列文字不含 `lightweight-charts`、不含任何數字版本字串」）；迴歸 20 個測試檔全綠。

---

# 主介面圖表右鍵選單：一鍵清除畫線（3.11.6）

## 檔案
- 前端外掛：`public/tw-enhance.js`（右鍵選單、畫線清除與復原）、`public/tw-enhance.css`（`.twe-ctx-menu`／`.twe-ctx-item` 樣式與提示上的動作按鈕）
- 測試：`tests/browser_main_draw_clear.mjs`（無頭 Chrome 實測）

## 功能
- **右鍵選單**：在主介面主圖表（`.chart-shell.trading-chart`）按右鍵即開啟選單，標題為「圖表畫線」、副標顯示目前畫線筆數；圖表以外按右鍵不開選單
- **一鍵清除全部畫線**：清除所有市場／標的／週期的畫線。主程式把畫線存於 `localStorage`（鍵前綴 `trend-chart-drawings-v1:`），清除後派發 `workbench-drawings-changed` 事件，主程式會即時重繪
- **只清除〈標的〉的畫線**：只清除目前圖表標的的畫線（畫線按「市場＋標的＋週期」分組存放）
- **可復原**：清除後跳出提示並附「復原」按鈕，點擊即還原剛才清掉的畫線；沒有畫線時清除項目呈停用狀態

## 測試（可重跑）
- `browser_main_draw_clear.mjs`：用主程式自己的畫線工具畫一條趨勢線 → 右鍵開選單 → 一鍵清除 → 復原 → 只清除目前標的（16 項）

---

---

# 主介面圖表右鍵選單：與獨立圖表對齊（3.11.6）

## 檔案
- 前端外掛：`public/tw-enhance.js`（子選單、智能體面板、畫線工具委派）、`public/tw-enhance.css`（選單圖示／箭頭／子選單狀態與智能體面板樣式）
- 主頁面：`public/index.html`（載入頁面無關的本機分析模組 `lw-lab-ind.js`／`lw-lab-agent.js`）
- 教學頁：`public/lw-lab-agent-guide.html`（「返回上一頁」改為原生連結）
- 測試：`tests/browser_main_ctx_menu.mjs`（無頭 Chrome 實測）、`tests/run-regression.mjs`（23 個測試檔）

## 功能
- **選單結構**：主介面主圖表右鍵選單與獨立圖表一致，分為「AI 智能體」「圖表畫線」兩組，支援二層子選單（圖示、箭頭、停用樣態）
- **問 AI 智能體...**：開啟擴充面板的圖表智能體，可直接輸入問題
- **AI 快速分析**：以本機技術分析引擎產出完整報告（訊號分布、趨勢與均線、動能指標、量能、波動與區間、近期高低點區、風險提醒）
- **自訂提問**：四個常見問題（走勢總結、風險與停損、多空情境與關鍵價位、量價與動能）＋「輸入自訂問題…」
- **新增畫線**：列出主程式自帶的 15 種畫線工具（線條／通道／矩形與測量三組，含快捷鍵），點選後直接委派給主程式自己的畫線工具選單執行，不重複實作畫線邏輯
- **新增指標...**：開啟擴充面板的技術指標（EMA20／EMA60／BOLL／RSI／KDJ／ATR）
- **一鍵清除畫線**：沿用既有功能（全部清除／只清除目前標的／可復原）
- **智能體回覆**：有設定外部 AI 模型時走 `/api/agent/chat`；未設定金鑰或連線失敗時自動改用本機規則分析（沿用獨立圖表的技術分析引擎）

## 測試（可重跑）
- `browser_main_ctx_menu.mjs`：右鍵開選單 → 選單項目與分組 → 新增畫線子選單 15 項 → 點趨勢線委派主程式（data-active 生效）→ 新增指標開啟指標面板 → AI 快速分析產出本機報告 → 提問以本機規則回覆（12 項）

---

# CI 上游行情回歸失敗修正：跨國連線韌性（3.11.6）

## 症狀
`v3.11.6` 標籤的 CI（GitHub Actions runner 在美國）回歸測試連續失敗，本機 22 檔卻全過：
- `browser_index_market.mjs`：獨立圖表切到「各國指數」後 `candles:0 / 尚未載入`（同一個測試裡主介面可正常載入 ^TWII）
- `browser_lw_lab.mjs`：獨立圖表 TW 資料為 null，連帶指標與 meta 斷言失敗
- `browser_lw_lab_symbols.mjs`：加密清單 539 檔已到達，但等待逾時
- `browser_lw_lab_drawers.mjs`：「返回上一頁」仍停留在教學頁
- `test_more_markets.mjs`：41 次上游取價中只有 1 次失敗（35/36）

## 根因
1. **本機服務會自行結束（最關鍵）**：只有主介面 (`app.js`) 會建立 `/session` EventSource；由主介面切換到獨立圖表 (`lw-lab.html`) 時視窗數歸零，服務便在 5 秒後結束 → 獨立圖表的 K 線與標的清單請求全部變成 `Failed to fetch`（畫面停在「尚未載入」、清單是空的）。測試若超過啟動後 90 秒仍未建立 EventSource，也會被啟動計時器結束。
2. **跨國連線下上游回應超過 12 秒逾時**；失敗還會觸發 5 分鐘的 Yahoo 全域熔斷，讓後續市場連鎖不可用。
3. **Yahoo 對單一 IP 有速率限制**，連續大量取價會收到 HTTP 429。
4. **獨立圖表切換市場時會重複送出 `/api/candles`**：第一次回應被 token 判定過期而丟棄，第二個請求又被慢速上游排在後面 → 畫面停在「尚未載入」。
5. **教學頁「返回上一頁」使用 `history.back()`**：上一頁非本工具或連線忙碌時不會導覽，畫面卡在教學頁。
6. **切換市場時舊市場的回應覆蓋新選擇**：`applyPayload` 會把 `state.market` 改寫成回應中的市場；美股的慢速回應晚到，就把已切到加密貨幣的選擇改回 `us`，K 線與標的清單因此對不上（熱門／完整清單的載入本身也沒有市場守衛）。
7. **頁面切換的空檔會讓服務被結束**：教學頁沒有 EventSource，切到教學頁時視窗數歸零，原本 5 秒後服務就結束 → 按「返回上一頁」時服務已死，導覽永遠不會完成。
8. **美股完整清單上游改回 HTML 阻擋頁**：`nasdaqtrader.com` 的 SymDir 文字檔現在回傳 Akamai 的 HTML 阻擋頁（HTTP 200 但內容不是清單），解析後得到 0 檔 → 美股清單整份是空的，只剩下 60 檔熱門清單。
10. **`node:https` 直連 api.nasdaq.com 會卡住**：直連通道對該主機必定逾時（20 秒），改走全域 fetch 只需數百毫秒；直連失敗再回退全域 fetch 等於每次白等 20 秒，4 個清單合計要 40 秒以上，會逼近客戶端 50 秒的逾時上限。
9. **本機服務的自動結束計時在啟動後 1 秒就到期**：改成「最後活動時間」判斷時若把起始時間往前推，換算出的等待時間會落到下限，服務在第一個請求抵達前就被結束（慢速 runner 上的「Failed to fetch」）。

## 修正
- `server.mjs`：仍有工作台視窗連線時不結束服務；改以「最後活動時間」判斷閒置結束（45 秒），頁面切換的空檔不會被誤結束；`/health` 輪詢不計入活動；上游逾時重試等進行中的請求尚未完成時也不結束服務
- `public/lw-lab.js`：獨立圖表頁與主介面相同建立 `/session` EventSource，頁面開著時服務不會自動結束
- `market-data.mjs`：Yahoo 取價序列化（最小間隔 220ms）、限流（429）或逾時（504）自動重試一次、上游逾時放寬至 20 秒
- `public/lw-lab.js`：以「市場＋標的＋週期＋筆數」標記載入意圖，同一意圖的重複請求不再互相丟棄；切換市場時先載入 K 線、延後 700ms 再補完整清單（避免佔滿瀏覽器同源連線）；搜尋失敗不再清空既有標的清單
- `public/lw-lab.js`：切換市場時使先前的載入意圖失效（舊市場的 K 線回應不再改寫 `state.market`）；熱門／完整標的清單也檢查市場，舊市場的回應不套用到新市場
- `public/lw-lab-agent-guide.html`：返回上一頁改為直接導覽 `/lw-lab.html`
- `symbols.mjs`：清單來源逾時統一 20 秒；完整清單的客戶端逾時放寬至 50 秒（涵蓋伺服器端最壞情況）；**美股清單改以 Nasdaq screener API 為主**（NASDAQ＋NYSE＋AMEX＋ETF，約 11,600 檔）、NasdaqTrader SymDir 文字檔為後備，任一來源不足 3,000 檔就明確報錯而不再回傳空清單；`/` 轉 `-`（如 BRK/A → BRK-A）、ETF 名稱去掉「Trust Unit」尾綴；快取格式版本遞增；screener 端點改走全域 fetch（`node:https` 直連該主機會卡住逾時）、4 份清單以 allSettled 平行取得（單一清單失敗不影響其餘）、逾時放寬至 30 秒
- 測試：載入失敗自動按「重新載入」重試並延長等待；取價失敗重試 3 次；失敗時列出所有失敗斷言
- `.github/workflows/ci.yml`：回歸測試最多嘗試 3 輪，**第 2／3 輪只重跑失敗的測試檔**（`TW_ONLY_FAILED`），任一輪全部通過即視為通過；測試工作逾時放寬至 90 分鐘

## 英文語系結論遮罩缺口修正（3.11.15）

### 症狀
`browser_conclusion_mask.mjs` 偶發失敗：
`英文語系：結論面板內不再出現方向／結構結論文字 | hit=view short setup (alternative)`。
同一份程式碼有時全過、有時失敗 → 與「當下載入到哪一組行情」有關（面板會渲染不同側的方案）。

### 根因
1. `public/tw-enhance.js` 的規則只認大寫的 `Long setup|Short setup`，但 app.js 的英文原文還有
   `View long setup`／`View short setup`（方案切換按鈕的 `title`）與
   `View long/short setup (alternative)`（摘要文字）→ 大小寫不符就不會被替換。
2. 英文的「方向待明」是 `unclear`（`QI.neutral`）與 `undecided`，規則裡只有中文的「方向待明」；
   英文的 `unclear` 原本只在「整個文字節點剛好等於 unclear」時才會被換掉，
   出現在「4 hours unclear」這種句型裡就會漏。
3. `scrubConclusion()` 只用 `TreeWalker(SHOW_TEXT)` 走文字節點，沒有處理屬性 →
   `title`／`aria-label` 裡的方向用語（滑鼠提示與螢幕閱讀器）完全不遮。

### 修正
- `public/tw-enhance.js`
  - 新增 `[/View (long|short) setup/gi, 'View setup reference']`、`[/Direction is unclear/gi, 'Direction is not rated']`、
    `[/Long setup|Short setup/gi, 'Setup reference']`、`[/\bunclear\b|\bundecided\b/gi, 'direction not rated']`
  - `scrubConclusion()` 改為同時遮 `title`／`aria-label` 屬性；`scanAll()` 初始掃描時再全頁補掃一次屬性
- `tests/browser_conclusion_mask.mjs`：新增 7 筆英文規則案例、`unclear`／`undecided` 列入禁用詞，
  並新增「方向用語不出現在 title／aria-label 屬性」檢查（實測 14/14 通過）

## 整合 opentick 的三項概念：K 線回放、畫線警示、固定點金額（3.11.16）

### 來源評估（為什麼不併入原生部分）
`RitOnchain/opentick` 是 Rust／Rattle 寫的 TradingView 替代品。評估後**不併入原生程式碼**：

- 只產 `x86-64 Linux` 執行檔，Windows 無法直接使用；原生建置需 4～6 小時、32GB bootstrap
- issue #28 連原生建置都還沒有公開可重現的流程；CI 只跑 web engine 測試，沒有 Windows 測試
- 專案 2026-12-19 才建立、11 個 commit、1 位作者；未結案的 issue #25／#26／#27 正是金額數學缺陷
- issue #24：Docker 預設綁 `0.0.0.0` 且無 token

因此本版只取「值得拿的概念」，邏輯全部自行實作（純 JS，不引入 Rust 工具鏈、也不碰預先建置的外部 bundle）。

### 1) K 線回放控制器（public/lw-lab.js、public/lw-lab.html）
- `state.replay = { active, index, playing, speed, timer }`；新增 `#lab-replay-bar` 工具列
  （進入／離開、上一根、播放／暫停、下一根、速度 1×／2×／5×／10×、回到最新、狀態文字）
- **只裁切「顯示視窗」**：`state.candles` 保持完整，圖表、指標、畫線改用 `visibleCandles()`（`slice(0, index+1)`）
- 回放期間：未來 K 線區清空（`state.futureTimes = []`）、即時 bar 不再推進、游標之後的畫線暫時不顯示
  （`replayLimitTime()` + `drawMark()` 提前返回）；回到最新後全部還原
- `window.__lwLab` 匯出 `replaySetIndex / replayStep / replayPlay / replayPause / replayToggle / replayReset /
  replayState / visibleCandles`，供自動化驗證使用
- 修正：K 線載入後回放工具列原本仍維持 `hidden`（`applyPayload` 沒有觸發 `replayUpdateUI`），
  現在 `renderAll()` 結尾會同步工具列狀態

### 2) 畫線警示型別（alert-engine.mjs、tick-source.mjs、server.mjs）
- 新增 `kind`：`horizontal`／`trendline`／`ray`（只支援 `cross_above`／`cross_below`）
- 幾何：`geometry = { p1, t1, p2, t2 }`（價格與 UTC 秒）。水平線固定定價；趨勢線兩點連線並可外推；
  射線只往 `t1` 之後延伸
- 判定：`evaluateDrawingAlert(alert, samples)` 取左／右兩個價格點判斷穿越，
  觸發訊息為「觸發價 X（線上參考價 Y）」
- **觸發源改用逐筆**：新增 `tick-source.mjs`（Binance `data-api.binance.vision/api/v3/ticker/price`，
  OKX `api/v5/market/ticker` 備援，1.5 秒快取）；僅加密貨幣且 USDT 計價可用，
  其餘市場退回「已收盤 K 線收盤價」判定並在警示記錄留 `lastError`
- 冷卻：同一條線 30 秒（`DRAW_COOLDOWN_MS`）內不重複觸發；tick 模式首輪只記基準、不誤觸發
- 前端：獨立圖表選取水平線／趨勢線／射線後，右鍵選單「🔔 畫線轉價格警示」→「上穿」或「下穿」
  → `POST /api/alerts`；主介面「警示」面板顯示「水平線 105 上穿」這類描述（並修掉舊版讀不到
  `drawingKind` 時會 crash 的問題）
- `market-data.mjs` 與 `public/app.js` 都是外部預先建置 bundle，**未修改**

### 3) 固定點金額算術（paper-engine.mjs）
- 新增整數定點模組：`UNIT_SCALE = 100000000n`（1e-8 美元）、`QTY_SCALE = 100000000n`，
  以 BigInt 做 `splitUnits / toUnits / fromUnits / qtyUnits / notionalUnits / pnlUnits`
- 已取代：`positionPnl`、`equityFrom`（Long／Short／未實現損益）、`checkExposure`（整數比較取代 1e-6 容差）、
  `fillOpenInternal`（現金增減）、`closePositionInternal`（現金與已實現損益）
- **對外格式與持久化完全不變**：仍輸出美元數字，`data/paper.json` 的部位／委託／交易紀錄格式不動

### 測試（新增 3 檔，回歸 29 → 32 檔）
| 測試檔 | 覆蓋內容 | 實測 |
|---|---|---|
| `tests/test_paper_fixed_point.mjs` | 固定點算術：拆解／捨入、名目、未實現損益、曝險比較、極端數值 | 15/15 通過 |
| `tests/test_alert_drawing.mjs` | 畫線警示：幾何判定（水平／趨勢／射線）、逐筆觸發、30 秒冷卻、K 線退路、輸入驗證 | 19/19 通過 |
| `tests/browser_lw_lab_replay.mjs` | 回放裁切、未來 K 線清空、步進／播放／暫停／速度、回到最新、游標後畫線隱藏、右鍵選單與警示子選單、畫線轉警示幾何正確 | 21/21 通過 |

另修正 `tests/browser_lw_lab_draw.mjs` 的右鍵選單清單斷言（新增兩個子選單後，原本寫死的選單字串需要同步）。

### 出貨前再修兩處
- **`public/lw-lab.js`**：`renderAll()` 補上「沒有 K 線就不算指標」的保護。
  指標計算需要至少 1 根 K 線，原本若在資料載入完成前從右鍵選單按「回到最新一根」，
  `fibArrays` 會取到 `undefined` 的價格而拋例外（選單層雖有 try/catch，但畫面狀態會停在半途）。
  現在無 K 線時直接清空圖表並返回，不會中斷。
- **`tests/browser_lw_lab_replay.mjs`**：上游行情偶爾逾時或限流時，K 線可能載不進來，
  原本的等待上限一到就直接往下跑，導致整串回放斷言全數失敗（實測於本機同時安裝 MSI、
  跑 CI 與本機服務時發生一次：`pass=4 fail=5`，K 線數為 0）。
  現在最多重試 3 次載入；仍拿不到 K 線時明確回報「上游行情未回應」並中止，而不是留下一堆無意義的失敗。

## 主介面的畫線也能直接轉成價格警示（3.11.17）

### 背景
3.11.16 先在獨立圖表（lw-lab.js）接上「畫線 → 價格警示」；主介面的 `app.js` 是外部預先建置的 bundle（不可手改），
主圖表當時只能用條件式警示（價格／指標交叉）。但主介面的畫線和獨立圖表一樣是水平線／趨勢線／射線這類參考線，
把它們變成可執行條件是自然延伸，因此本版把主介面也接上。

### 主程式的畫線資料格式（實測確認）
- 儲存：`localStorage` 鍵前綴 `trend-chart-drawings-v1:`，內容為 `{ marks: [...] }`
- 複合鍵：`JSON.stringify(['market'|'csv', 市場, 代碼, 週期, 調整, 合約])`
- 每筆標記：`{ id, tool, start:{ time, barOffset, price }, end:{ time, barOffset, price } }`（`time` 為 UTC 秒）
- 畫在 `[data-testid="manual-chart-drawings"]`，每筆為
  `<g class="manual-chart-mark" data-drawing="<tool>" data-drawing-id="<id>">`

### 實作（public/tw-enhance.js）
- `MAIN_ALERTABLE_TOOLS`：水平線／水平射線 → `horizontal`、趨勢線／延長線 → `trendline`、射線 → `ray`；
  通道、矩形、測量沒有單一參考價，不提供警示
- `mainAlertableMarks()`：依目前圖表的複合鍵（市場＋代碼＋週期）挑出可轉換的線
- `mainMarkUnderCursor(x, y)`：主程式的畫線是 `pointer-events:none` 的 SVG，事件目標抓不到線本身，
  改以 `<line>` 的 `getScreenCTM()` 換算螢幕座標，與游標做線段距離判斷（6px 內視為選中）
- 右鍵選單新增「🔔 畫線轉價格警示」：**游標壓在某條線上時只列那一條**，否則列出目前圖表最多 8 條可轉的線
- `createMainDrawingAlert()`：`POST /api/alerts`（`kind` ＋ `geometry{p1,t1,p2,t2}`），
  沿用目前圖表的市場／代碼／週期；成功後以 toast 提示並刷新警示面板

### 測試（新增 tests/browser_main_draw_alert.mjs，12/12 通過）
- 主程式自己的畫線工具畫出趨勢線與水平線 → 確認有寫入 localStorage 與畫在圖表上
- 右鍵選單出現「🔔 畫線轉價格警示」，子選單列出兩條線的上穿／下穿
- 點「上穿 · 水平線」→ 伺服器端警示的 `kind`／`op`／`geometry.p1` 與畫線一致，市場／代碼／週期沿用目前圖表
- 直接在水平線上右鍵 → 子選單標題為「游標下的水平線 …」且只剩該線的上下穿
- 主介面「警示」面板可看到「水平線 … 上穿／下穿」並可停用、刪除

## 警示面板直接轉畫線、游標自動判線、通道以中心線為參考（3.11.18）

### 背景
3.11.17 讓主介面的畫線能直接轉成價格警示，但只有「右鍵選單」一條路：想設個提醒，得先在圖表上找到那條線、
壓住游標、右鍵、再從子選單裡挑線型。3.11.18 補上三個實際會卡住的地方：

1. **不必右鍵也能轉**——警示面板裡直接就有畫線下拉選單與上穿／下穿按鈕；
2. **獨立圖表也要游標自動判斷**——3.11.17 只做在主介面，lw-lab 的畫線還得先點一下選取才能轉；
3. **通道沒有單一參考價**——平行通道這類多點線原本整組被排除在警示之外，改以中心線當參考。

### ① 警示面板的「把畫線轉成警示」（public/tw-enhance.js）
- 警示面板新增一個區塊：`twe-a-draw-info`（說明文字）、`twe-a-draw-sel`（畫線下拉選單）、
  `twe-a-draw-above`（上穿）、`twe-a-draw-below`（下穿）
- `renderDrawAlertPicker()`：列出目前圖表（市場＋代碼＋週期）可轉換的線；
  沒有可轉的線時下拉選單顯示提示文字並停用兩個按鈕
- `drawAlertFromPicker(op)`：依下拉選單選到的線建立警示（走既有的 `createMainDrawingAlert()`）
- `renderAlertsBody()` 與 `setContext()` 會刷新下拉清單
- 主程式的畫線新增／刪除時（`workbench-drawings-changed` 事件），
  面板開著就自動刷新下拉清單——不必關掉面板重開

### ② 獨立圖表的游標自動判線（public/lw-lab.js）
- `ALERTABLE_TOOLS` 擴充到通道類工具（平行通道／不相交通道／平頂平底 → 趨勢線型警示）
- `markUnderCursor()`：游標 6px 內的線；`drawOnContext` 會記下 `draw.ctxPoint`，
  選單開啟時把游標命中的目標快取成 `draw.alertTarget`
  （避免使用者移到子選單時游標離開線而改用別的線）
- `alertGeometryOf()`／`alertPriceText()`／`alertMarkLabel()`／`markSegmentsPx()`／`alertPointSegDist()`
- 選單項目改帶線名，例如「上穿此線（水平線 544）」

### ③ 通道以中心線為參考（主介面與獨立圖表同一套公式）
幾何規則與主程式 app.js 的通道渲染（`QL()`）一致：
- 平行通道／不相交通道：第二條邊界 = 通過第三點、與基底線平行的線
- 平頂平底：第二條邊界 = 第三點價格的水平線
- **中心線 = 兩條邊界線中間那條**

```text
parallel / disjoint : sl = (p2-p1)/(t2-t1)
                     m1 = (p1 + pc + sl*(t1-tc)) / 2
                     m2 = (p2 + pc + sl*(t2-tc)) / 2
flat               : f1 = (p1 + pf) / 2
                     f2 = (p2 + pf) / 2
```

主程式的三點工具在 localStorage 的欄位是 `third:{time,price}`（實測確認；`p3`／`points` 不被接受）。

### 已知限制（文件揭露）
- **「迴歸趨勢（regress）」不提供警示**：它的中心線是由 K 線資料回歸算出的線（連同寬度），
  與其他通道「兩條邊界線中間那條」的語意不同，複製主程式的回歸演算法有出錯風險，因此排除。

### 測試
- `tests/browser_main_draw_alert.mjs`：12 → 14 項，全過
  （面板下拉選單列出通道、按面板按鈕建立的警示幾何與預期中心線完全一致）
- `tests/browser_lw_lab_replay.mjs`：21 → 26 項，全過
  （游標壓在線上時子選單可用且帶線名；游標不在線上且未選取時該項停用；通道中心線幾何 = 預期值）
- 完整回歸：`REGRESSION_FILES=33 FAILED_FILES=0`

## 加密清單接進「常用標的」＋常用標的清單去重（3.11.19）

### 背景
主介面左側「常用標的」與搜尋視窗的「常用標的」區塊，讀的都是前端 bundle 內建的靜態陣列，
加密貨幣只有 6 檔（BTC／ETH／SOL／BNB／XRP／DOGE），想找冷門幣只能改用搜尋框打字。
但後端早就有完整清單：`/api/symbols?market=crypto` 會回 Binance USDT 計價且狀態為 TRADING 的全部現貨交易對
（實測 539 檔；24 小時檔案快取＋記憶體快取，來源端點為 `data-api.binance.vision` 並有多端點後備），
只是主介面一直沒接上去。

### ① 加密清單接進「常用標的」（tools/patch_crypto_popular.mjs）
`public/app.js` 是外部預先建置的 minified bundle（repo 內無原始碼），只能做字串層修補，
做法沿用既有的 `tools/patch_app_compliance.mjs`：每條規則必須唯一命中否則中止、支援 `--dry-run`、
寫入前用 `node --check` 驗語法（檢查的是「修補後」的內容，不是原檔）；已套用過的規則由守衛擋下，重跑不會重複套用。四條規則：

1. `crypto-popular-state`：新增 `cpx`／`cpxSet` 兩個 useState
2. `crypto-popular-fetch`：進入頁面後一次性抓 `/api/symbols?market=crypto`，映射成 watch item
   （`id` 為 `crypto:<symbol>`、`market` 為 `crypto`、`exchange` 為 `Binance`、`currency` 為 `USDT`），
   名稱取內建常用英文名（BTC→Bitcoin、ETH→Ethereum…），未對應者用底幣代碼；
   依 `POPULAR_ORDER`（依市值常見名次）排序後寫入 `cpx`；
   **抓取失敗或清單為空時不動作**，自動退回原本的靜態 6 檔
3. `crypto-popular-sidebar`：側欄「常用標的」在加密市場改用 `cpx`，其他市場不變
4. `crypto-popular-search`：搜尋視窗空查詢且市場＝加密貨幣時改用 `cpx`

不動 `market-data.mjs`／`symbols.mjs`／`CACHE_SCHEMA`：既有端點已有快取與測試覆蓋，
`/api/search` 空查詢的舊語意（回 12 檔）也保持不變。

### ② 常用標的清單去重（tools/patch_popular_dedup.mjs）
靜態陣列 `er` 內有 165 個 id，其中 2 個重複：`tw:6488.TWO`（環球晶）與 `tw:8069.TWO`（元太）各出現兩次。
重複 id 會觸發 React duplicate key：切換市場分類時 React 留下舊節點，殘留列疊在新清單上
（切到加密貨幣時多出 2 列台股，每切一次再累積 2 列）。
這是**既有 bug**（以 git HEAD 的原始 bundle 實測同樣重現：8 列 → 10 列），不是本版改動造成，
但它直接汙染本版的「常用標的」（加密清單裡混進台股列）且會持續累積，因此一併修掉：
移除重複的那一筆（位置在 `er[0..11]` 之後，不影響預設自選清單引用前 12 筆）。

### 測試（新增 tests/browser_crypto_popular.mjs，10/10 通過）
- `/api/symbols?market=crypto` 回完整清單：n=539、無重複、全部 USDT 計價、含 BTC／ETH／SOL
- 側欄「常用標的」列出 539 列，且熱門幣排在最前（BTC、ETH、BNB、SOL、XRP、DOGE、ADA、AVAX…）
- 點清單中的冷門幣（實測 ADA）可切換主圖表
- 搜尋視窗開啟後，市場篩選切到「加密貨幣」，「常用標的」列出 539 列且**沒有一列不是 USDT 計價**
  （台股殘留列已消失）
- 在搜尋視窗輸入關鍵字仍可篩選（實測 pepe → 9 筆）
- 全程無執行期例外

已加入 `tests/run-regression.mjs` 的測試清單。

## 加密清單的熱門順序可由 CI 定期更新（3.11.20）

### 背景
3.11.19 把完整加密清單接進「常用標的」後，清單的**長度**會跟著交易所掛牌自動更新，
但「哪些幣排在前面」是寫死在 bundle 裡的靜態名單（POPULAR_ORDER，50 筆），市值一變就失真。
這版把排名移到伺服器端：排名檔由更新器產生、CI 定期重跑後自動提交，不需要重裝程式。

### ① 排名檔與更新器（tools/refresh_crypto_popular.mjs → config/crypto-popular.json）
- 來源：CoinGecko 公開端點（免金鑰）取市值前 100 名
- 與 Binance「USDT 計價且狀態為 TRADING」的可交易清單取交集 → 只列真的買得到的幣
- 排除穩定幣與錨定資產（USDT、USDC、USDTB、BFUSD…）：它們不是投機標的，只會擠掉真正的幣
- 輸出 `config/crypto-popular.json`：schema／updatedAt／source／order（實測 47 檔）
- **來源失敗時不覆寫既有檔案**；有效排名低於 20 檔視為來源異常，同樣不寫
- 參數：`--dry-run`（不寫檔）、`--check`（有差異時 exit 1，CI 用）、`--limit N`

### ② 伺服器提供排名（symbols.mjs）
- `GET /api/symbols?market=crypto` 的回應多一個 `popular` 欄位（base asset 陣列，市值順序）
- 每次回應都重讀 `config/crypto-popular.json`：排名更新後重整程式即可生效
- 檔案不存在或格式不符時不附 `popular` → 前端自動退回內建的 POPULAR_ORDER

### ③ 前端改讀伺服器排名（tools/patch_crypto_popular.mjs）
- bundle 的排序改為：伺服器有給 `popular` 就用伺服器的，沒有才用內建 POPULAR_ORDER
- 修補腳本改成兩條互斥規則：「已套用過的舊版 → 新版」與「原始 bundle → 直接附新版」，
  加上 `guard`（已套用就跳過）與 `guardAbsent`（舊版仍在就不重複附加）兩道守衛，重跑安全

### ④ CI 定期更新（.github/workflows/refresh-crypto-popular.yml）
- 每週一 04:23 UTC 排程（也可手動 workflow_dispatch 觸發）
- 流程：更新排名 → 跑守門測試 → 有變更才 commit 並 push（守門不過就不提交）
- 守門測試 `tests/test_crypto_popular_refresh.mjs`（14 項）驗：排名檔格式、伺服器有回傳排名、
  排名內的幣都真的有 USDT 交易對、`--dry-run` 不會動到檔案

### 測試
- `tests/test_crypto_popular_refresh.mjs`：14/14 通過
- `tests/browser_crypto_popular.mjs`：10 → 12 項（新增「API 有回傳排名」與「側欄順序跟著排名走」）
- 完整回歸：`REGRESSION_FILES=35 FAILED_FILES=0`

## 獨立圖表可完整瀏覽全部標的（3.11.21）

### 背景
獨立圖表（lw-lab.html）的標的下拉清單「所有類別只顯示一檔標的、無法全部載入」。
用 headless Chrome + CDP 追蹤三種網址情境（crypto+symbol／tw+symbol／無 symbol）的
datalist 與 `state.symbolDirectory` 變化，確認完整清單**其實有載滿**
（台股 2,825 檔、加密 539 檔），真正讓使用者看不到全部標的是兩個前端缺陷。

### ① 缺陷一：熱門清單覆蓋完整清單（並行載入的競態）
`loadPopular()`（`/api/search?market=X&q=`，12／60 筆）與 `loadFullList()`
（`/api/symbols?market=X`，全量）是 `Promise.all` **並行**載入的。熱門回應較慢時會
在完整清單之後才執行 `fillDatalist(results)`，把已經載好的全量清單覆蓋回 12／60 筆——
這正是「只顯示一檔標的」的直接成因，且完全取決於兩個請求的快慢，難以重現。

修法：完整清單已就緒時，熱門清單只**補進缺少的項目**（`mergeRows` 去重後長度有變才重繪），
不再覆寫；完整清單尚未回來時才用熱門清單填 datalist。

### ② 缺陷二：原生 datalist 只顯示「相符項」
輸入框的 `input` 處理器每次都會 `fillDatalist(filterDirectory(v))`，
把 datalist 永久縮成「相符項」，只有把輸入框清空才會還原。瀏覽器的原生下拉只顯示
datalist 中的相符項，於是輸入框有值時**永遠看不到完整清單**（截圖中輸入 `WBTUSDT`
只剩 2 筆）。另外 `loadFullList` 的 50 秒逾時一旦失敗，datalist 就停在 12／60 筆熱門清單。

修法（三管齊下）：
- **新增「瀏覽清單」面板**：輸入框旁多一顆按鈕，點開後是可過濾、可捲動的完整清單面板，
  資料來源直接是 `state.symbolDirectory`（不受 datalist 縮窄影響）。分段渲染（每段 300 檔）
  並提供「顯示更多」載入後段標的；點一列即選中該標的並自動載入 K 線，面板自動關閉。
- **離開輸入框時還原 datalist**：輸入過濾把 datalist 縮窄後，`blur` 時還原完整清單，
  下次開啟原生下拉仍看得到全部標的。
- **失敗可重試**：面板有「重新載入」按鈕；完整清單載入失敗時明確提示可重試，而不是靜默停在熱門清單。

### ③ 沒有完整清單來源的市場改用伺服器端搜尋
伺服器的完整清單端點（`/api/symbols`）目前只支援**台股／美股／加密貨幣**三個市場；
其餘 8 個市場（港股、美股期貨、亞洲期貨、港股期貨、永續合約、外匯與美元指數、各國指數、
大宗商品）本來就沒有完整清單，過往連熱門清單都只剩 12 筆。
面板在這種情況下改走 `/api/search?market=X&q=…`（支援全部 11 個市場，debounce 250ms），
把伺服器找到的結果直接列在面板裡——「所有類別」都找得到標的。
面板會依市場切換提示文字（「本市場沒有完整清單來源，請在上方輸入關鍵字搜尋」）與輸入框提示，
並隱藏對這些市場沒有意義的「重新載入」按鈕。

### ④ 細節
- 切換市場時一併清掉面板的過濾字串（舊市場的關鍵字在新清單多半沒命中，留著會讓面板看起來像沒載入）
- 完整清單載入失敗時，下方提示改為「完整清單尚未載入，可按『瀏覽清單 → 重新載入』重試」
- `window.__lwLab` 新增 `openBrowse`／`closeBrowse`／`browse()`／`loadPopular`／`loadFullList` 供自動化驗證

### 測試
- 新增 `tests/browser_lw_lab_browse.mjs`（20 項）：面板可見且總筆數＝完整清單總數、
  分段渲染與「顯示更多」、中文名稱過濾且代碼開頭優先、點選後自動載入 K 線、
  輸入縮窄與離開還原、**熱門清單晚到不覆蓋完整清單**（主動重跑 `loadPopular` 驗證競態）、
  切換加密市場後面板同步、**無完整清單來源的市場改走伺服器端搜尋**、無執行期例外
- 測試埠號改用未占用的 43919／9369：原本與 `browser_lw_lab_autoload.mjs` 的 CDP 埠號相同，
  兩者同時執行會搶同一個 Chrome 實例互相干擾（曾造成 3 項假失敗）
- 既有 `tests/browser_lw_lab_symbols.mjs`（14 項）契約不變、全數通過
- 完整回歸：`REGRESSION_FILES=36 FAILED_FILES=0`

## 雲端功能的可插拔地基（3.11.22）

### 背景
這是「雲端功能實作規格.md」的**階段 0**：為後續的雲端警示排程（A）、雲端資料同步（B）、
雲端 AI 閘道（D）鋪路。**本版完全沒有開啟任何雲端功能**——預設仍是純本機，行為與 3.11.21 逐位元相同。

### ① 為什麼先做地基
最大的功能缺口是「警示只在程式開著時有效」（`server.mjs` 的 `IDLE_EXIT_MS = 90000` 會在
閒置 90 秒後 `shutdown()` → `alerts.stop()`）。但雲端化不能一開始就動 `alert-engine.mjs`：
那會讓「判定邏輯」分裂成兩份。**先把「雲端」變成可插拔、且本機零改動**，後續三條路線才有安全的落點。

### ② cloud-client.mjs（新增，根目錄）
雲端設定與連線的**唯一入口**：
- `readConfig()` / `writeConfig()` / `status()` / `isEnabled()`
- `setMode()` / `setEndpoint()` / `setAlertsOwner()`：模式切換與持久化（原子寫入，0600）
- `request(path, options)`：唯一會對外連線的函式，**`fetchImpl` 可注入**（測試可控）
- `CloudUnavailable` 錯誤型別：雲端不可用時呼叫端能明確降級為純本機，而不是誤判成程式錯誤

### ③ 離線零對外請求（本階段的核心驗收）
`request()` 的三道關卡：
1. `mode` 不是 `cloud` → 直接丟出 `CloudUnavailable`，**完全不碰 fetch**
2. 端點不合法 → 同樣不連線
3. 連線失敗 → 一律轉成 `CloudUnavailable`，且**不改寫本機既有資料**（同步是「合併」不是「覆蓋」）

### ④ 資料安全基線
- **端點規則與 `agent.mjs` 的 `baseUrlError()` 對齊**：非本機一律 https；拒絕 link-local
  （169.254／100.64／fe80）、0.0.0.0、`[::]` 與雲端中繼資料位址（`metadata.google.internal` 等）
- **token 不外洩**：`status()` 只回報 `deviceTokenSet`（有沒有設定），不回傳原文；
  token 不進網址、不進錯誤訊息、不進日誌
- **設定檔損壞不覆寫原檔**：改用預設值並在 `status().warning` 回報

### ⑤ 狀態 API
`GET /api/cloud/status`（**唯讀**，刻意不納入寫入白名單）：
`{ mode, enabled, endpoint, endpointProblem, deviceTokenSet, deviceId, alertsOwner, lastSyncAt, lastError, updatedAt, warning }`

### ⑥ 警示歸屬
`alertsOwner`（`local`／`cloud`）取代原本「mode=cloud 就不啟動本機警示」的粗略規則：
只有雲端排程真的接手時才由雲端判定，避免**本機警示無聲消失**。
階段 0 的 `alertsOwner` 固定為 `local`，且 `setAlertsOwner('cloud')` 會先檢查雲端是否已啟用。
切到 cloud 的前提是雲端已啟用且端點可用。

### 測試
- `tests/test_cloud_config.mjs`（新增，24 項）：預設設定、**離線零對外請求（fetch 次數 = 0）**、
  端點拒絕規則、模式切換與持久化、雲端失敗不改寫本機資料（md5 比對）、token 不外洩、
  設定檔損壞不覆寫、警示歸屬前置條件
- `tests/test_cloud_api.mjs`（新增，16 項）：狀態端點契約、唯讀性（POST 一律 405）、
  **既有安全守門未被放寬**（跨源讀寫 `/api/alerts` 仍 403）、啟動後產生 `cloud.json`、
  既有 `/api/symbols` 端點不受影響、
  **端到端離線零對外請求**（起一個假的雲端監聽器：預設本機模式與切到雲端模式後，本機服務連線次數皆為 0）
- `tests/test_installer_modules.mjs`（新增，7 項）：**安裝包必須包含 server.mjs 依賴的每一個本機模組**——
  新增模組若漏打包，安裝版會在 import 時直接起不來（從 repo 跑卻看不出來）。
  測試解析 `build_installer.ps1` 的排除清單並模擬 staging 複製，逐一驗證相依模組都會進包、
  沒被排除清單誤傷，且開發用文件（README／FEATURES／規格文件）不會被打包
- 完整回歸：`REGRESSION_FILES=39 FAILED_FILES=0`


## 修正 Release 的 Latest 標記（3.11.23）

### 背景
GitHub Actions 建立 Release 時，`gh release create` 預設會把「新建的 release」直接標成 `Latest`。
所以事後補推一個舊版標籤（例如本輪補推 `v3.11.21`）時，最新版會被擠成舊版，
使用者從發布頁下載到的變成舊程式——這是實際發生過的狀況，不是假設。

### 修法
1. `ci.yml` 的 release job：建立 Release 時帶 `--latest=false`，不再由 gh 自動標記。
2. 新增 `tools/set-latest-release.ps1`：建立完成後由它依「版本序」統一指定 Latest。
   - 發佈新版 → `LATEST_DECISION SET v3.11.23`（自己就是最新版）
   - 補推舊版 → `LATEST_DECISION KEEP v3.11.23 (tag=v3.11.21)`（舊版明確設為非 Latest）
3. 版本序必須用**數字**比較：字串比較會把 `v3.11.9` 誤判為大於 `v3.11.22`。

### 實測
- 本機實跑 `set-latest-release.ps1 -Tag v3.11.21` → `LATEST_DECISION KEEP v3.11.22`，
  `gh release list` 確認 Latest 仍留在 v3.11.22；再以 `-Tag v3.11.22` 實跑 → `SET v3.11.22`。
- 腳本位於 `tools/`，MSI 排除清單已含 `tools`，不會混進安裝包。

### 測試
- `tests/test_release_latest.mjs`（新增，12 項）：補推舊版保留最高版本為 Latest、發佈新版標記為 Latest、
  **數字比較**（v3.11.22 > v3.11.9、v3.11.10 > v3.11.9）、非版本序 tag 被忽略、
  **離線零對外請求**（注入候選清單時完全不連網，用不存在的 repo 仍成功）、
  CI 設定帶 `--latest=false` 且會呼叫判定腳本、腳本為 UTF-8 with BOM
- 完整回歸：`REGRESSION_FILES=40 FAILED_FILES=0`
## 校正 workflow：舊版標籤也不再搶走 Latest（3.11.24）

### 為什麼 3.11.23 的修正還不夠
GitHub 的 `tag` push 事件用的是**該 tag commit 裡的 workflow 檔案**。所以：
- 從最新 main 打標籤 → 跑的是含修正的 workflow → 不搶 Latest ✓（v3.11.23 發布時已實測驗證）
- **從舊 commit 重新打一個舊版標籤** → 跑的是舊版 workflow（沒有 `--latest=false`）→ **仍會搶走 Latest** ✗

實測比對 `git show v3.11.20:.github/workflows/ci.yml` 確認：v3.11.20 的 workflow 完全沒有 latest 相關處理。

### 修法
新增 `.github/workflows/sync-latest-release.yml`：
- `on: schedule`（每日 03:17 UTC）＋ `on: workflow_dispatch`（可手動觸發、可指定要一併校正的標籤）
- **schedule 與 workflow_dispatch 事件的 workflow 檔案一律取自 default branch**
  → 這個校正流程永遠使用最新的 `tools/set-latest-release.ps1`，不論誰推了什麼標籤
- `permissions: contents: write`；`concurrency` 避免重疊執行
- checkout `ref: main` → 取到最新判定腳本

### 實測
- `tools/set-latest-release.ps1 -Tag v3.11.20` 對真實 repo 實跑 → `LATEST_DECISION KEEP v3.11.23 (tag=v3.11.20)`，
  `gh release list` 確認 Latest 仍為 v3.11.23
- `git push origin v3.11.20` → `Everything up-to-date`（該標籤與 Release 早在 v3.11.20 那一版就已在遠端）

### 測試
- `tests/test_release_latest.mjs`（18 項）：新增校正 workflow 的六項守門——
  檔案存在、有 schedule 與 workflow_dispatch 觸發、會呼叫判定腳本、有 contents: write 權限、
  取用 default branch 的原始碼、**v3.11.20 的 workflow 確實沒有 `--latest=false`（缺口存在）**
- 完整回歸：`REGRESSION_FILES=40 FAILED_FILES=0`
## 一鍵更新（3.11.25）

### 目標
比照 KCODE 智圖的「設定 → 更新」：程式自己去抓 GitHub 最新版 Releases 並套用升級，
使用者不必自己去發布頁下載安裝檔。

### 流程
1. **檢查**：`GET /api/update/check` → GitHub Releases API（`/releases?per_page=20`）→
   排除 draft 與 prerelease → 取**版本序最高**的一版 → 找到對應的 MSI 資產（名稱與版本相符者優先）。
2. **下載**：背景下載到 `data\updates\`，前端輪詢 `/api/update/status` 看進度。
3. **驗證**：比對 GitHub 提供的 `digest`（`sha256:…`）與檔案大小；**不符就刪檔中止**。
4. **安裝**：`update-helper.ps1` 等本機服務的行程結束 → `msiexec /i … /qn /norestart` →
   成功後自動重新啟動程式。
5. **結果**：helper 把結果寫進 `data\updates\update-result.json`，下次開啟時前端顯示「已更新到 vX」。

### 安全設計
- 下載網址限 https，主機須在 github.com／objects.githubusercontent.com／release-assets.githubusercontent.com／*.githubusercontent.com 白名單內；下載後再檢查重新導向後的網址。
- 檔名去掉開頭的點（`..` 會跳出路徑），並斷言目標路徑仍在更新資料夾內。
- 安裝前再驗一次 SHA-256（等待期間檔案可能被替換）。
- API 必須帶 `x-mcode-update: 1` 標頭（跨站頁面過不了 CORS 預檢）；POST 另需同源 Origin 與 JSON content-type（沿用既有守門）。
- 狀態回應不外洩本機路徑。

### 為什麼升級輔助程式用 PowerShell 而不是 node
node.exe 還在執行時，Windows Installer 無法覆蓋 `runtime\node.exe`，會以「檔案正在使用」失敗。
powershell.exe 是系統程式，不在安裝包內、不受升級影響，所以由它等待服務結束後再執行 msiexec。
輔助程式本身會先複製到 `data\updates\`（MSI 不覆蓋 data，使用者的資料不受影響）。

### 使用者資料不會被動
升級是 MSI 覆蓋安裝（`MajorUpgrade`），`data\` 目錄沒有被宣告任何檔案、也沒有清除動作
→ 警示、模擬交易、帳戶、設定全部保留。

### 測試
- `tests/test_updater.mjs`（新增，40 項）：版本序用數字比較、網址白名單、檔名與路徑安全、
  **下載後 SHA-256 與大小不符就刪檔中止**、開發／停用模式零對外請求、缺少 SHA-256 不安裝、
  已是最新時不下載、安裝以 PowerShell 啟動且輔助程式複製到更新資料夾
- `tests/browser_update.mjs`（新增，12 項）：更新按鈕掛在既有工具列、面板開啟並顯示版本、
  停用時說明原因、**沒有 `x-mcode-update` 標頭的請求被拒（403）**、狀態端點不外洩本機路徑
- `tests/test_installer_modules.mjs` 新增：更新機制需要的檔案（`updater.mjs`、`update-helper.ps1`、
  `public/update.js`、`public/update.css`）都必須進安裝包
- 完整回歸：`REGRESSION_FILES=42 FAILED_FILES=0`

## 一鍵更新：安裝輔助程式啟動方式的修正（3.11.27）

### 問題
真機端到端升級實測時發現：點「下載並升級」後，程式確實會關閉，但**沒有安裝、也沒有自動重開**。
根因不在 MSI、也不在輔助程式腳本本身，而在**啟動輔助程式的方式**：
updater.mjs 原本用 spawn('powershell.exe', …, { detached: true }) 啟動輔助程式。
Node 的 detached: true 在 Windows 上會以 DETACHED_PROCESS 建立子行程，該行程**沒有主控台**；
而 powershell.exe 是主控台程式，沒有主控台時主控台主機初始化失敗，
行程會「以 exit code 0 結束」但**腳本完全沒有執行**——連 msiexec 都沒被啟動。

### 修正
改以 `cmd.exe /c start "" /min powershell.exe <參數>` 轉交：
`start` 會另開主控台執行 PowerShell（主控台主機才能正常初始化），
同時讓輔助程式脫離父行程的作業物件，服務結束後仍能跑完 msiexec；
另加 `-WindowStyle Hidden` 避免跳出可見視窗。

### 測試
- `tests/test_update_helper_launch.mjs`（新增，8 項）：真實 Windows 上驗證轉交方式；
  以 repo 內的 `update-helper.ps1` 為素材（**不依賴本機已安裝程式**，CI runner 上沒有安裝版也能跑）
- 完整回歸：`REGRESSION_FILES=43 FAILED_FILES=0`
## 獨立圖表 K 線回放失效的修復（3.11.28）

### 問題（兩個缺陷，都是「按了沒反應／畫面不動」）
獨立圖表（lw-lab.html）的 K 線回放工具列自 3.11.16 上線後就一直處於**失效**狀態，
但當時的測試（`tests/browser_lw_lab_replay.mjs`）是綠的——因為測試全程走
`window.__lwLab` API、而且固定從 `index 50` 起播，兩個缺陷都碰不到。

**缺陷一：按「播放」完全沒反應**
`replayToggle()` 進入回放時把游標設在**最後一根** K 線（index = 799）；
而 `replayPlay()` 只有在「尚未進入回放」時才會把游標歸零。
於是按「播放」時，定時器第一個 tick 就發現游標已經在尾端而立刻 `replayPause()`——
按下去畫面紋絲不動，看起來就是整個回放壞掉。

**缺陷二：回放到只剩 1～2 根 K 線時，整頁指標計算拋例外**
`computeIndicators()` 會用 ZigZag 的最後兩個轉折點算 Fibonacci 位階
（`fibArrays(n, lastTwo, levels)`）；但 `zigzagPivots()` 在 K 線少於 3 根時直接回傳空陣列，
`fibArrays` 卻照樣取 `pivots[1].price`，於是拋出
`TypeError: Cannot read properties of undefined (reading 'price')`。
回放正好會經過「只剩 1～2 根 K 線」的開頭，因此**每個播放 tick 都拋例外**，
圖表資料不再更新（畫面停在原地）、主控台塞滿錯誤。
（`renderAll()` 原本只防護「0 根 K 線」，漏了「少於 3 根」這個情況。）

### 修正
- `public/lw-lab-ind.js`
  - `fibArrays()`：轉折點不足 2 個時回傳全 `null` 的位階陣列，**寧可畫不出位階也不中斷整頁指標計算**
  - `zigzagPivots()`：K 線少於 3 根時改用「最低點／最高點」當兩個參考點，Fibonacci 仍畫得出位階
- `public/lw-lab.js`
  - `replayToggle()`：**進入回放改為回到第一根 K 線**（游標 0），準備從頭播放
  - `replayPlay()`：尚未進入回放、或游標已停在最後一根時，一律從第一根開始播
  - `replayRender()`：逐段 try/catch 包住 `renderAll`／`renderDrawings`／`drawUpdateUI`／`renderMeta`，
    **任何單一指標出錯都不會讓定時器迴圈中斷**（回放是迴圈，一個例外就整段停住）
- `public/lw-lab.html`：補上 `.lab-replay-bar[hidden] { display: none; }`
  （其他面板都有這條規則，唯獨回放工具列漏了，導致 `hidden` 屬性形同虛設、工具列永遠顯示）

### 測試（`tests/browser_lw_lab_replay.mjs`：26 → 35 項，全過）
新增 9 項**真實點擊按鈕**的驗收（不再只走 API）：
- 點「K 線回放」從第一根 K 線起點進入回放（顯示視窗 = 1 根）
- 點「播放」真的會前進（不再一按就停）
- 回放經過只剩 1～2 根 K 線的區段時**指標不拋例外**
- 回放中圖表資料跟著游標更新（畫面沒有停住）
- 再點一次「播放」按鈕會暫停並停在原地
- 點「下一根」會前進一根、點「上一根」會後退一根
- 點「回到最新」會離開回放並還原未來 K 線
- 回放工具列的 `hidden` 屬性真的會隱藏（CSS 規則存在）

**守門自我驗證**：把程式碼修補暫時還原後重跑，新測試會失敗 4 項；
只還原控制器修補（指標缺陷仍在）時，會精準抓到「指標不拋例外」（錯誤數 0→1）
與「圖表資料沒有更新」兩項——兩個缺陷都被獨立守住。

### 文件
本節一併修回 3.11.27 那節被以字面 `\n` 壓行、且在後半句被截斷的 FEATURES.md 損毀。

## 畫線警示盤中判定與警示音效（3.11.29）

### 畫線警示「沒跳出」的真正原因
畫線警示（3.11.16）上線時，判定來源只有兩種：
- 加密貨幣：逐筆成交價（`tick-source.mjs`）
- **其餘市場：已收盤 K 線的最後兩根收盤價**

台股／美股／港股⋯⋯都落在第二種。於是「上一根收盤 vs 最新一根收盤」要等**下一根 K 線收盤**才會重新判定——
台股日線就是**一天只判定一次**。盤中價格穿過你畫的線，程式完全看不到，警示自然永遠不跳出。

### 修法：改用盤中即時報價判定
`alert-engine.mjs` 的畫線警示取樣順序改為：

1. **加密貨幣** → 逐筆成交價（不變）
2. **其餘市場** → `getWorkbenchLiveQuote` 的**盤中現價**
3. 都拿不到（休市、報價失敗）→ 退回已收盤 K 線（不變）

盤中現價用「上一輪觀察到的價格」與「本輪價格」兩點判定穿越，兩點都帶真實時間，
趨勢線／射線的線價才會算得對。

**重新佈防**：基準價格超過 2 分鐘（`LIVE_STALE_MS`）就視為過期並重新佈防——
休市再開、程式重啟都不會拿舊價格比新價格而誤判成穿越。

`getWorkbenchLiveQuote` 是專案既有的即時報價入口（模擬交易引擎的 mark price 用的是同一支），
台股／美股／港股／陸股／期貨都有；加密貨幣會回 400，引擎已擋掉並照走逐筆路徑。

### 警示音效
- 新增 `public/alert-audio/alert.mp3`：**本專案自行合成**的三音提示音（A5 → C#6 → E6 上行琶音），
  44.1 kHz／單聲道／MP3 128 kbps，10,910 bytes。以正弦波與二次、三次諧波疊加，
  每音帶 4 ms 起音與指數衰減，峰值正規化到 0.86，再以 ffmpeg（libmp3lame）編碼。
  不含任何第三方錄音，因此不需要額外授權（來源說明見 `public/alert-audio/credits.txt`）
- `public/tw-enhance.js`：警示觸發時除了 toast 與桌面通知，**再響一聲音效**
- 通知設定新增「**警示音效：開／關**」按鈕，狀態記在 `localStorage` 的 `tw-enhance:alert-sound`
- 瀏覽器自動播放政策：第一次點擊／按鍵時先無聲解鎖一次，之後警示才會出聲

### 已知限制
即時報價是**未調整的現價**。若你的圖表用的是還權價，穿越判定的價位會與畫面略有落差
（已收盤 K 線路徑也有同樣的限制，兩者一致）。

### 測試
- `tests/test_alert_drawing.mjs`：19 → 27 項
  - 盤中即時報價第一輪只記基準、盤中穿越即觸發、觸發訊息含線的說明與觸發價、冷卻不重複觸發
  - 基準過期（休市再開）會重新佈防、不誤判成穿越；重新佈防後真正的穿越仍會觸發
  - 休市（無即時報價）時退回已收盤 K 線判定；即時報價拋例外時不影響引擎
- `tests/test_alert_sound.mjs`（新增，9 項）：音效檔以 audio/mpeg 提供且是有效 MP3、
  來源說明標示為自行合成、前端有播放接線與音量控制、通知設定可開關並記在 localStorage、
  自動播放政策有先無聲解鎖、音效檔在 `public/` 內且安裝腳本沒有排除它
- 完整回歸：`REGRESSION_FILES=44 FAILED_FILES=0`

## 獨立圖表的加密貨幣也有即時價格（3.11.30）

### 為什麼加密的獨立圖表看不到即時價格
獨立圖表（lw-lab.html）的「即時更新」有兩道閘門：
1. 前端 `LIVE_MARKETS` 白名單——原本只有台股／美股／港股／期貨／商品，**沒有加密貨幣**；
2. 伺服器 `GET /api/live-quote`——原本對 `market=crypto` 直接回 400「加密貨幣使用獨立推送通道。」。

所以在獨立圖表選「加密貨幣」，狀態列只會寫「此市場或週期不提供即時 bar（僅顯示歷史 K 線）」，
K 線永遠停在最後一根已收盤的 bar，看不到盤中價格。

（主介面不受影響：主介面的加密 K 線是前端直接連交易所公開端點拿的，另走一條通道。）

### 修法：即時 bar 直接沿用加密 K 線的同一個交易所
`market-data.mjs`：
- 加密 client 新增 `getCryptoLiveQuote()`：沿用「加密 K 線同一個交易所」的**當期形成中 K 線**，
  回傳 `{ price, time, source, bar }`。價格與圖上 K 線**同源**，不會出現跨交易所的價格跳動
  （若圖上 K 線來自 Binance、即時價卻來自 OKX，收盤價會在兩邊之間跳動）。
- 只取 35 根（加密 client 的數量下限）即可拿到當期 bar，請求量與一般 K 線相同量級；
  交易對目錄（exchangeInfo）有 30 分鐘快取，不會每次輪詢都重下全量清單。
- 伺服器端另有 3 秒快取（`cached`），8 秒一次的輪詢不會打爆上游。
- `GET /api/live-quote` 對 `market=crypto` 改為回 `{ status:'quote', quote:{...} }`；
  永續合約（`perp`）維持原本的 400 不變。

`public/lw-lab.js`：
- `LIVE_MARKETS` 加入 `crypto`；
- `MARKET_TZ` 加入 `crypto: 'UTC'`（加密的週／月 K 線以 UTC 對齊，合成當期 bar 時才不會算錯期間）。

### 邊界與誠實顯示
- 交易所還沒開出當期 K 線時（剛好跨過整點／日界），伺服器只回價格、不回 bar；
  獨立圖表會顯示「即時報價 X · 但本期間 K 線未更新」，**不會拿已收盤的 bar 冒充即時 bar**。
- 加密 K 線是「原始成交價格，不復權」，與其他市場的還權價不同源；本版只顯示即時價格，不做跨市場價位換算。

### 測試
- `tests/test_crypto_live_quote.mjs`（25 項）：注入假上游驗證資料形狀、代碼正規化、
  「沒有形成中 K 線時只回價格」、錯誤處理，並確認**只打 2 次上游**；
  另有真的本機服務整合檢查（真連交易所；連不上只記 SKIP，形狀錯誤才判失敗），
  並逐一驗證 1h／1d／1w／1M 的當期 bar 都**對齊 UTC 期間**（加密的週／月線以 UTC 對齊，不是台北時間）。
- `tests/browser_lw_lab_crypto_live.mjs`（12 項）：headless Chrome + CDP，
  **攔截所有 `/api/*` 回應假資料**（不依賴網路、不依賴本機已安裝程式，CI runner 可直接跑），
  走真實使用路徑：開加密獨立圖表 → 載入 K 線 → 等即時輪詢 →
  驗證圖上最後一根 K 線的收盤價與圖表序列都被即時價更新、狀態列顯示「即時報價」且為綠燈、
  關掉「即時更新」後不再送請求、全程無執行期例外。
- 完整回歸 45 → 47 檔。

## 警示面板的「最近觸發」紀錄可以清掉了（3.11.31）

### 原本的問題
主介面右下角「警示」面板底部的「最近觸發」區塊**只能看、不能清**。
觸發紀錄存在本機 `alerts.json` 的 `events`，引擎最多保留 200 筆，
一旦累積起來就會永遠留在畫面上，沒有任何清除的管道。

### 修法
後端 `alert-engine.mjs`：
- 新增 `clearEvents()`：清掉 `state.events` 並寫回本機檔案；
  寫入失敗會把記憶體內容還原（與其他寫入操作一致）。
- **`lastSeq` 不重置**：序號保持單調遞增，否則輪詢端會把已清除的事件重新取回並再次通知。
- 只清事件紀錄，**不動警示規則本身**（警示清單與每條警示的「上次觸發」都不變）。

`server.mjs`：新增 `DELETE /api/alerts/events`。同源寫入守門照舊（跨源仍 403、缺 Origin 仍 403），
其他 method 仍回 405。

`public/tw-enhance.js`：
- 「最近觸發」區塊標題右側新增「清除紀錄」按鈕，並顯示筆數
  （畫面只顯示最近 20 筆、儲存欄位可能更多，筆數會誠實寫成「最近 20 筆／共 N 筆」）。
- **兩段式確認**：按第一下只變成「確認清除全部」，按第二下才真的清除
  （與「刪除警示」「重設模擬帳戶」同一套防誤按模式）。
- 清除完成會 toast「已清除 N 筆觸發紀錄」；沒有紀錄時按鈕自動變成不可按。

### 測試
- `tests/test_alert_engine.mjs` 21 → 28 項：清除筆數、清除後沒有事件、**警示規則仍在**、
  **lastSeq 不被重置**、沒有紀錄時再清除不會出錯、清除結果已寫入本機檔案（重載後仍為空）。
- `tests/test_features_api.mjs` 24 → 27 項：`DELETE /api/alerts/events` 契約、
  清除後事件為空、**`POST /api/alerts/events` 仍為 405**（端點沒有被放寬成任意寫入）。
- `tests/browser_alert_events_clear.mjs`（新增，13 項）：headless Chrome + CDP；
  觸發紀錄直接寫進暫存資料夾的 `alerts.json`（不依賴行情上游、不依賴本機已安裝程式），
  走真實路徑：開主介面 → 點開警示面板 → 對按鈕真的點兩下 →
  驗證第一下只進確認狀態、資料沒被清掉，第二下才真的清空、按鈕變成不可按、
  伺服器端也清掉、toast 有提示已清除幾筆。
- 完整回歸 47 → 48 檔。
## BTC_DFV 動態底部估值：獨立圖表第一個「需要鏈上基本面」的指標（3.11.32）

### 動機
獨立圖表（lw-lab.html）原本內建 50 組指標，全部由「目前圖表的 OHLCV」推算；
需要外部資料或跨週期的指標只能改用 OHLCV 近似並在 UI 標註「近似」。
比特幣的動態底部估值（BTC_DFV）要的是**鏈上基本面**——已實現市值與每日轉移價值——
不是任何 K 線推得出來的東西，必須真的接外部資料。

移植來源是 TradingView 的 Pine Script「BTC_DFV」（技術版本 V3.1，`indicator(... overlay=true)`，
21 個章節：跨週期 lookahead 處理、`continuousDays()` 資料完整性檢查、
成本模型／穩健模型雙軌、有界扣減、主圖線與區間填色、數據視窗、數據面板、3 個 `alertcondition`）。

### 資料來源的關鍵發現
原腳本的兩個來源都是 CoinMetrics 的**付費層級**指標。實測免金鑰的 CoinMetrics 社群 API：

| 請求 | 結果 |
|---|---|
| `CapRealUSD` | HTTP 403 — `not available with supplied credentials` |
| `TxVolUSD` | HTTP 400 — `Value 'TxVolUSD' is not supported` |
| 社群層指標總表 | 31 項，兩者都不在裡面 |

**已實現市值可以精確還原**：社群層同時提供 `CapMrktCurUSD` 與 `CapMVRVCur`，
而 MVRV 的定義就是「市值 ÷ 已實現市值」，兩者相除即得——與原腳本的 `CapRealUSD` **同源同定義，不是近似**。
實測連續 11 天推導值都落在 9,953～10,199 億美元之間且平滑穩定，例如：

```
2026-12-21  市值 905,015,136,957.8 ÷ MVRV 0.90515  →  已實現市值 999,852,891,031
2026-12-25  市值 1,004,307,915,820 ÷ MVRV 1.00909  →  已實現市值 995,258,056,527
```

**轉移價值只有免費近似**：改用 blockchain.com 的 `estimated-transaction-volume-usd`
（每日估算交易價值）。它與 TxVolUSD（全網路交易輸出值總和）定義不同，屬近似；
而且該來源可能落後數日、偶爾回 503。落後天數與近似性質都一併回報，並顯示在圖表訊息列。
若環境變數 `BTC_DFV_COINMETRICS_KEY` 有值，改用付費層級的精確 `CapRealUSD`／`TxVolUSD`。

### 模型（移植自 Pine Script）
- `rcSmooth = ta.sma(已實現市值, smoothLength)`（預設 5 日），缺任何一天整段視為無效（對應 `continuousDays`）
- `costFloor = rcSmooth ÷ 21000000 × (1 − 收縮係數)`（預設收縮 0.15）
- `transferRatio = transferTV ÷ rcSmooth`，`transferTV` 為近 365 天的累計轉移價值（或全歷史累計）
- `deduction = 最大修正比例 × ratio ÷ (1 + ratio)`（預設上限 10%，有界）
- `robustFloor = costFloor × (1 − deduction)`；底部距離＝（價格 ÷ 估值 − 1）× 100

### 修法
`market-data.mjs`：新增 `createBtcDfvClient(fetcher, now)`（可注入假上游）與 `getBtcDfv(params)`。
- 分頁：CoinMetrics 社群 API 預設每頁 100 筆，會跟著 `next_page_url` 走完
- 快取：原始資料 30 分鐘、計算結果 10 分鐘
- **降級**：轉移價值來源掛掉時**不讓整個指標失效**——已實現市值推導的成本模型照樣輸出，
  狀態改寫「轉移數據不足」，圖上的估值線**退回成本模型**，並用 `floorModel` 標明目前畫的是哪一個模型
  （介面訊息列會寫「目前顯示：成本模型估值」），不會拿穩健模型的名義畫出成本模型的值
- 狀態機：確認正常／市值數據不足／市值數據過期／轉移數據不足／轉移數據過期／轉移數據落後 N 天／估值異常

`server.mjs`：新增 `GET /api/btc-dfv`（`mode`／`sigma`／`maxDeduction`／`transferPeriod`／`smoothLength`／`zoneWidth`／`from`）。

`public/lw-lab-ind.js`：新增 `btcDfvCalc(candles, payload)`。
對齊規則是「取**可用時間 ≤ K 線時間**的最新一筆」，而估值本身在資料日隔天才可用
（`availableAt = 資料日 + 1 天`），因此**不會用到未確認的資料**，與原腳本的 `[1]` 確認邏輯一致。

`public/lw-lab.js`：登記為第 29 組主圖疊圖指標（`btc_dfv`），畫出底部估值線、成本基準線與上下區間。
預設關閉（需要外部資料，不預設索取）；只在加密貨幣的 BTC 標的上有意義，其他標的會直接提示不適用。

### 測試
- `tests/test_btc_dfv.mjs`（新增，41 項）：假上游純邏輯層——已實現市值還原、成本模型公式、
  穩健模型有界扣減、**日期缺口守門**（已實現市值缺一天整段失效、轉移價值跨缺口失效、全歷史模式遇缺口後整段無效）、
  **無前視**（`availableAt` 隔天）、來源落後天數與狀態機、分頁、付費金鑰路徑、
  轉移價值來源掛掉時仍能輸出成本模型；前端對齊層在 vm 內載入 `lw-lab-ind.js` 驗證對齊規則；
  整合層真的打一次 CoinMetrics 確認還原量級合理。
- `tests/browser_lw_lab_btc_dfv.mjs`（新增，17 項）：headless Chrome + CDP；
  `/api/*` 全在 CDP 層攔截回假資料，因此不依賴網路也不依賴本機已安裝程式。
  走真實路徑：開獨立圖表（加密貨幣 BTCUSDT）→ 從指標面板真的勾選 BTC_DFV →
  驗證有向伺服器索取資料、估值線畫到圖上、數值正確、**第一根 K 線沒有估值**（隔天才可用）、訊息列顯示狀態與近似說明。
  另外在 CDP 攔截生效前先打一次真實 `/api/btc-dfv` 做整合層驗收。
- 完整回歸 48 → 50 檔。