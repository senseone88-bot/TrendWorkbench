<img width="1328" height="976" alt="Snipaste_2026-12-26_03-18-51" src="https://github.com/user-attachments/assets/044f2f1a-c811-438d-8843-ec983fe27eb1" />
# 趨勢交易分析工具 · Trend Workbench

> Windows 桌面端的**本地優先**看盤與交易研究工作台。多市場 K 線、51 組技術指標、15 種畫線工具、AI 圖表智能體、風控閘門模擬交易，以及一套「誠實回測 + 三關晉升」的策略驗證機制。
>
> 伺服器只綁定 `127.0.0.1`，資料與金鑰只留在本機磁碟，模擬單**不會**送出真實委託。
>
> 本工具只呈現技術面資料與指標計算結果，**不提供投資建議、買賣指示、停損停利價位或目標價**。主介面圖表的入場區間／止損／第一・第二止盈／參考支撐阻力等參考價位，一律標示為「（模擬參考）」。主介面的方向／結構結論（結構偏多偏空、多空百分比、做多做空指示）已改為中性說法，多空百分比與比例條直接隱藏，中英文語系對稱，不對個別證券輸出多空結論。**例外（3.11.39 起）**：「多空之戰」對話框的「K線依據」三列（本週期預判／MACD／更大週期）依使用者明確要求顯示方向與五級方向評級（強多／偏多／中性／偏空／強空），並附警語「僅供學習使用與模擬參考，非投資建議、非建議買賣點。」；其餘面板的遮罩維持不變。

**目前版本**：3.11.54　·　**授權**：Apache-2.0（`meme-radar/` 為 GNU AGPL v3）　·　**平台**：Windows 10 / 11 x64

[![CI](https://github.com/senseone88-bot/TrendWorkbench/actions/workflows/ci.yml/badge.svg)](https://github.com/senseone88-bot/TrendWorkbench/actions/workflows/ci.yml)

---

## 目錄

- [功能總覽](#功能總覽)
- [系統架構](#系統架構)
- [安裝方式](#安裝方式)
- [開發指令](#開發指令)
- [API 一覽](#api-一覽)
- [測試套件](#測試套件)
- [目錄結構](#目錄結構)
- [資料與隱私](#資料與隱私)
- [授權與致謝](#授權與致謝)
- [近期版本重點](#近期版本重點)

---

## 功能總覽

### 行情與圖表

- **主工作台**（`public/index.html`）：即時報價、跨市場導航（22 檔全球指數：加權、日經、KOSPI、上證、恆生、道瓊、標普 500、納斯達克、DAX…）、K 線圖與盤中資訊
- **獨立圖表**（`public/lw-lab.html`）：附加模式的第二視窗，可與主圖並行比較標的
- 週期支援 `1m / 5m / 30m / 1h / 4h / 1d / 1w / 1M`；圖表時間軸會**延伸至未來日期**（空白 bar），方便先標記進場點
- 台股預設紅漲綠跌，可在技術指標面板切換

### 完整標的清單（已排除權證）

`GET /api/symbols?market=tw|us|crypto` 依交易所公開來源建立**全量**標的目錄，快取 24 小時（`schema` 版本變更時立即失效重抓）。

| 市場 | 來源 | 筆數 |
|---|---|---|
| 台股 | 證交所 `STOCK_DAY_ALL` ＋ 櫃買中心 `tpex_mainboard_peratio_analysis` / `daily_close_quotes` | **2,829** |
| 美股 | NasdaqTrader `nasdaqlisted.txt` ＋ `otherlisted.txt` | **11,877** |
| 加密貨幣 | Binance `exchangeInfo`（USDT 計價、TRADING） | **539**（隨交易所浮動） |

主介面左側「常用標的」與搜尋視窗的「常用標的」區塊，在加密貨幣市場直接使用這份完整清單（自 3.11.19 起）：熱門幣依市值名次排在最前面方便選取，其餘依代碼排序；其他市場維持原本的內建清單。熱門順序自 3.11.20 起改由市值排名檔決定，會隨 CI 定期更新。

**權證排除規則**（以代碼為主、名稱為輔，避免誤刪正股）：

- 台股上櫃權證代碼 `7xxxxx`（`/^7\d{5}$/`）一律排除
- 名稱以「購NN／賣NN／牛／熊」結尾者排除，但**僅套用於 6 碼代碼**（實測於公開資料命中 0 筆，不會誤刪「3687 歐買尬」這類正股）
- 台股上市原即全為正股與 ETF（`006xxx` 是 ETF 而非權證），保留
- 美股名稱含 `Warrant` / `Preferred` / `Units?` / `Rights?` 者排除

### 技術指標（52 組）

- **30 組疊圖（overlay）** ＋ **22 組副圖（sub）**；另有 6 組買賣訊號型指標（買賣轉折訊號／SuperTrend+平均成本／Buy Sell Signal／維加斯訊號／交易計畫／TW 底部擠壓）改為**公開範例腳本**，不再列入內建清單——軟體不對個別有價證券內建提供買賣訊號。唯一例外是「艾略特波浪五浪」：它的第 2 浪參考訊號與 ABC 回撤價位一律標示「（模擬參考）」，開啟時指標面板會顯示警語「僅供學習使用與模擬參考，非投資建議、非建議買賣點。」，仍不提供停損價位
- 副圖：成交量、RSI（含背離）、MACD／TV-MACD、KDJ／TV-KDJ、Stochastic、威廉指標、CCI、ADX／DMI、ATR、OBV、MFI、ROC、MOM、TSI、MA Deviation、成交量累計、24H 成交量、累計差、Open Interest…
- 疊圖（28 組）：EMA 20/60、SMA 20/60、WMA(20)、HMA(20)、VWMA(20)、ALMA(20,0.85,6)、BOLL(20,2)、布林通道（TV 20,2）、VWAP、Supertrend(10,3)、EMA(20) 穿越標記、多均線組合(7/30/60/90/138+EMA20)、均線 7/21、即時平均成本、Keltner 通道(20,2)、Donchian 通道(20)、Parabolic SAR(0.02,0.2)、動態線性回歸通道、趨勢通道（線性回歸）、自動動能區間（近似）、自動斐波回測／擴展、自動箱型標定（亞洲時段 18–02）、智能資金突破通道（近似）、馬丁格爾平均成本（DCA）、錨定成交量分佈（120 根）、區間高低點（可見範圍）、Coil Reclaim（日線天花板／地板）、艾略特波浪五浪（QuantEdge；訊號為模擬參考）
- 每組指標皆可獨立開關，開關後即時重繪並重建窗格；副圖可逐一堆疊

### 畫線工具（15 種）

趨勢線／射線／資訊線／延長線／趨勢角度／水平線／水平射線／垂直線／橫線／平行通道／回歸趨勢／平頂平底／不相交通道／矩形區間／區間測量。選中畫線後可拖曳端點、按 `Delete` 刪除、`Ctrl+Z` 復原；畫線以 `localStorage` 依「市場＋標的＋週期」保存。

### K 線回放與畫線轉警示

- **K 線回放**：獨立圖表上方新增「K 線回放」工具列，可進入回放模式、逐根前進／後退、播放或暫停（速度 1×／2×／5×／10×），也可一鍵回到最新一根。回放只裁切「顯示視窗」，原始 K 線資料完全保留；回放期間未來 K 線區清空、游標之後的畫線暫時不顯示，回到最新後全部還原
- **畫線轉價格警示**：獨立圖表選取一條水平線／趨勢線／射線後，右鍵選單選「🔔 畫線轉價格警示」→「上穿」或「下穿」即可建立警示（送出 `kind` ＋ `geometry{p1,t1,p2,t2}` 給本機 `/api/alerts`）。水平線／水平射線對應 `horizontal`、趨勢線／延長線對應 `trendline`、射線對應 `ray`；通道、矩形與測量類工具不提供警示
- **主介面同樣可轉**：主圖表右鍵選單也有「🔔 畫線轉價格警示」，會列出目前圖表可轉換的線（游標壓在某條線上時只列那一條）；建立後在主介面的「警示」面板管理
- **觸發源**：加密貨幣（USDT 計價）改用**逐筆成交價**判定（`tick-source.mjs` → Binance `data-api.binance.vision`，OKX 備援）；其餘市場退回已收盤 K 線的收盤價。同一條線 30 秒內不重複觸發

**主介面圖表右鍵選單**：在主圖表空白處按右鍵即開啟選單，顯示目前畫線筆數，並提供 **一鍵清除全部畫線** 與 **只清除〈目前標的〉的畫線** 兩個選項；清除後會跳出提示，可按「復原」還原剛才清掉的畫線。選單第一項是 **「以獨立圖表開啟（Alt+O）」**，會另開一個獨立圖表視窗並帶入主介面目前的市場、標的與週期（獨立圖表不支援的市場會直接提示，不開新視窗）。

### 物件樹與數據視窗（獨立圖表）

- **物件樹**：獨立圖表工具列新增「物件樹」按鈕，點開右側抽屜（預設收合），列出**標的＋畫線＋指標**三組。畫線每列有 👁 顯示／隱藏與 🗑 刪除兩個按鈕，點列可直接選取該線；指標每列有 👁 可關閉，關掉的會留在清單裡（反灰）可再按開回來；抽屜標題列另有「全部顯示」「全部隱藏」；畫線組上方另有**圖層列**（線條／通道／矩形與測量，只列出有畫線的圖層），按一次眼睛就能整層隱藏／顯示手動畫線（智能體結構線不納入，維持逐條控制）。**隱藏不等於刪除**：隱藏只是不畫、不能點選，資料與存檔都還在（存 `lw-lab:draw-hidden-v1:<市場:標的:週期>`），垃圾桶才是真的刪除
- **數據視窗**：工具列「數據視窗」按鈕開啟同一個抽屜的下半部，**跟著十字游標**顯示游標所在 K 線的日期時間、開／高／低／收／量、漲跌與漲跌幅，以及各指標當根數值並帶線名（EMA 20、EMA 60、MACD 柱、DIF、DEA…）。游標還沒進圖表時顯示最後一根，離開圖表時保留最後一根不跳動。內容只有事實數字，不含任何評級、停損或目標價
- **依圖層刪除畫線**：獨立圖表右鍵選單新增「依圖層刪除畫線」，可刪整個圖層（線條／通道／矩形與測量）或只刪某一種工具的線；智能體結構線（`agent-` 前綴）不納入，仍由既有的「清除智能體畫線」處理
- 抽屜與新聞、智能體互斥：開其中一個會關掉另一個

### AI 智能體

- **圖表智能體**：在獨立圖表視窗內問「現在盤面怎麼樣」，會帶入當前 K 線、指標與畫線快照作答；**只描述盤面事實**（均線位置、指標數值、量能倍數、近期高低點區與觸及次數、波動幅度），不給多空結論、買賣建議、停損價或目標價（雲端 AI 回覆亦會經後端檢查，帶有買賣建議時改以事實內容回覆）
- **結構化分析（可畫線）**：智能體新增「結構分析（畫線）」快速提問，由 K 線幾何推算出**顯著轉折點**（左右各 3 根內唯一的高／低點）、**連接斜線**（低點連線／高點連線）與**水平參考位**（近期被反覆觸及的價位，含觸及次數），並可一鍵畫到圖上：獨立圖表直接畫進圖表 SVG，主介面則寫入主程式自己的畫線儲存並由主程式重畫。結構線一律以 `agent-` 前綴標記，可與手動畫線分開管理，右鍵選單的「清除智能體畫線」只移除智能體畫的線、不動你自己的線。**畫的是 K 線幾何事實，不是建議價位**
- **供應商可切換**：OpenAI、Gemini、Google AI Studio、Groq、OpenRouter、Ollama、Anthropic、自訂 OpenAI 相容端點
- 設定引導頁列出免費 API 站點與取得金鑰的位置；上游 HTTP 錯誤（402／401／429／5xx）會轉成可讀訊息
- 金鑰以明文儲存在本機 `data/agent.json`（不進版控、不上傳）

### 模擬交易與風控閘門

- 模擬帳戶完整記錄：預期成交價／實際成交價／滑價／成本／最差與最佳 R／pnlR／進場波動／資金費率百分位／是否遵守規則／開平倉時間
- **風控閘門**：單筆風險上限 0.5%（僅在有停損時計算，允許名目＝權益 × 0.5% × 回撤煞車）、回撤煞車（5% → 1x／10% → 0.5x／15% → 0.25x／≥15% → 0 並熔斷）、單日虧損熔斷 −2%、胖手指（單筆名目 > 近期平均開倉 3 倍）
- 觸發風控時以 HTTP 400「風控拒絕：…」擋單，風控狀態顯示於 `/api/paper` 的 `risk` 欄位與介面狀態列
- 模擬單**永遠不會**送出真實委託

### 策略回測與晉升（誠實回測）

- 內建 4 條規則：`trend50`（收盤 > 50 期均線）、`trend20`、`snapback24`（偏離 24 期均線 1.5 倍）、`breakout20`（突破 20 期高點）
- 回測**採上一根訊號（不偷看未來）**、每次換倉扣手續費（可調 bps）；考試段為最後 30% 資料
- **Luck bar**：每次執行都寫入 `data/trials.csv`（append-only）並抬高下次門檻，避免反覆試同一條規則直到過關
- 通過條件：`t` 值 > `max(3, luck bar)` 且交易數達標
- **晉升三關**：① t 值通過 luck bar 且交易數達標 ② 逐期打敗冠軍（差額 t > 2）③ 最大回撤不超過冠軍 1.2 倍
- **復盤（autopsy）**：依日期產出當日復盤 markdown，含每筆平倉交易、成交細節與 R 值

### 警示與通知

條件式警示引擎（均線交叉、突破、指標條件等）＋ 事件推送；設定儲存在本機 `data/`。

自 3.11.16 起新增**畫線警示型別**（水平線／趨勢線／射線，條件為上穿或下穿），可由獨立圖表的畫線直接建立，之後在主介面的「警示」面板管理、停用或刪除。

### Meme 雷達（獨立子程式）

`meme-radar/` 為**獨立**的本地程式（含完整 JavaScript 原始碼），掃描鏈上 Meme 代幣並以雷達介面呈現。需自行設定 AVE 只讀行情 Key（驗證後明文儲存在本機，可在設定中移除）。該子程式採 **GNU AGPL v3**。

---

## 系統架構

單一 Node.js 程序提供 HTTP 服務，前端為原生 JavaScript（**無建置步驟**），改完檔案重新整理即可。

```
瀏覽器（Microsoft Edge / 任何瀏覽器）
    │  http://127.0.0.1:43137（僅 loopback）
    ▼
server.mjs ──── 路由 / 安全閘門 / gzip / 靜態檔案 / Session 管理
    ├── market-data.mjs      行情適配器（K 線、即時報價、標的搜尋、指數、盤口）
    ├── symbols.mjs          交易所全量標的目錄（TWSE / TPEx / NasdaqTrader / Binance）
    ├── history-cache.mjs    歷史 K 線磁碟快取
    ├── alert-engine.mjs     警示規則引擎
    ├── paper-engine.mjs     模擬交易帳戶 + 風控閘門
    ├── quant.mjs            策略回測 / luck bar / 晉升三關 / 復盤
    ├── agent.mjs            AI 智能體（多供應商轉接與錯誤處理）
    ├── news.mjs             新聞 / RSS 解析
    ├── network-bootstrap.mjs 網路路由監看（代理失效自動復原）
    ├── cloud-client.mjs     雲端功能可插拔客戶端（階段 0 地基；預設純本機，不對外連線）
    └── meme-radar/          獨立子程式（AGPL v3）
```

### 安全設計

- 伺服器只綁定 `127.0.0.1`，並檢查 `Host` / `Origin` 標頭，外部網頁無法呼叫本機服務
- 非 `alerts / notify / paper / agent / quant / symbols` 的端點**唯讀**，寫入端點另需同源 `Origin` 與 `application/json`
- 回應含 `X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY` 與 CSP（inline script 以 sha256 雜湊列入）
- 完整標的清單走**獨立直連通道**，不與行情共用代理連線佇列（避免行情塞車拖死清單請求）
- 標的清單回應支援 gzip（台股由約 700KB 降到約 90KB）

---

## 安裝方式

### 一般使用者

1. 取得安裝檔 `TrendWorkbench-<版本>-Setup-x64.msi`（由 `installer/build_installer.ps1` 產出）
2. 雙擊安裝檔，Windows Installer 會直接開始安裝（畫面顯示安裝進度，**不需按任何按鈕**）。安裝位置為 `%LOCALAPPDATA%\Programs\趨勢交易分析工具`（每使用者安裝，**不需系統管理員權限**）。命令列靜默安裝：
   ```
   msiexec /i TrendWorkbench-3.11.7-Setup-x64.msi /qn
   ```
3. 從桌面或開始功能表的「趨勢交易分析工具」捷徑啟動（捷徑指向安裝資料夾內的 `啟動.cmd`）：自動啟動本機服務並以 Microsoft Edge 開啟獨立視窗
4. 需要留意
   - 程式資料夾必須**可寫入**（模擬帳戶、警示設定、試驗紀錄都存在 `data/`）
   - 線上行情需要網路；**關閉工作台視窗後本機行情服務會自動退出**
   - `停止本機服務.ps1` 可手動停止服務；解除安裝請用「設定 → 應用程式 → 已安裝的應用程式 → 趨勢交易分析工具 → 解除安裝」

### 開發者（從原始碼執行）

```
git clone https://github.com/senseone88-bot/TrendWorkbench.git
cd TrendWorkbench
node server.mjs --port 43137
```

需要 **Node.js 18 以上**（建議 20 / 24）。本機服務啟動後以瀏覽器開啟 `http://127.0.0.1:43137/` 即可。

> `runtime/`（隨附的 Node 執行環境）**不進版控**，但會被打包進 Windows 安裝檔，因此一般使用者不需要自行安裝 Node。

---

## 開發指令

### 啟動本機服務

```powershell
# 用隨附的執行環境（開發者請改用系統 node）
.\runtime\node.exe server.mjs --port 43137

# 系統 Node
node server.mjs --port 43137
```

> 開發時可加上 `--announce-ready`，服務就緒後會在 stdout 印出 `TREND_WORKBENCH_READY <port>`，方便腳本或 CI 等待。

### 執行測試

```powershell
# 完整回歸（24 個測試檔，逐一執行並彙整結果）
node tests/run-regression.mjs

# 只跑檔名含關鍵字者
node tests/run-regression.mjs quant

# 單一測試檔
node tests/test_quant.mjs
node tests/browser_lw_lab.mjs
```

所有測試都使用**系統暫存目錄**作為資料目錄（`TREND_WORKBENCH_DATA`），**不會污染** `data/`；瀏覽器測試需要本機有 Google Chrome。

### 持續整合（GitHub Actions）

`.github/workflows/ci.yml` 會在每次 push 與 PR 自動執行下列工作：

| 工作 | 觸發 | 內容 |
|---|---|---|
| 回歸測試 | push / PR / 手動 | Windows + Node 24 執行 `node tests/run-regression.mjs`（24 個測試檔）。失敗時最多重試 3 輪，**第 2／3 輪只重跑失敗的測試檔**（外部行情來源可能暫時性失敗），**任一輪全部通過即視為通過**，並上傳 `regression.log` 為 artifact（失敗時會列出所有失敗斷言） |
| 安裝檔建置 | push / PR / 手動 | 下載與隨附版本一致的 Node 執行環境（僅取 `node.exe`）與官方 WiX 工具鏈（NuGet dotnet tool 套件優先，不需 msiexec）後，以 Windows Installer（MSI）建置安裝檔，並驗證 **小於 35,000,000 bytes**，產物以 artifact 上傳 |
| 建立 Release 並附上安裝檔 | 僅 `v*` 標籤 | 與測試工作並行，**安裝檔建置成功且通過大小守門後**立即執行：把產物改名為 `TrendWorkbench-<版本>-Setup-x64.msi` 並自動建立 GitHub Release（Release 已存在則改為覆蓋附件） |

手動觸發：

```powershell
gh workflow run ci.yml --repo senseone88-bot/TrendWorkbench
```

### 自動發佈（tag 觸發）

推送 `v*` 標籤即會自動跑完「測試 → 建置 → 建 Release → 附上安裝檔」：

```powershell
# 遞增版本並建立標籤（會 commit build-info.json 與 server.mjs）
.\installer\bump_version.ps1 -Part patch -Commit -Tag -Message 'v3.11.7: 說明'

# 推送分支與標籤（標籤推送才會觸發自動發佈）
git push origin main
git push origin v3.11.7
```

> Release 附件檔名為 `TrendWorkbench-<版本>-Setup-x64.msi`，同樣受 **35,000,000 bytes** 守門保護。
>
> 自動發佈的**硬性關卡是「安裝檔建置成功且通過大小守門」**，發佈工作只依賴建置工作、不等待回歸測試（否則會被外部行情來源的網路失敗卡住約 30 分鐘）。回歸測試在 GitHub runner 上常因外部行情來源（Yahoo／證交所／Nasdaq）可用性不足而失敗（與本機執行結果不同），其結果仍會呈現於同一個 CI 頁面；本機回歸仍應跑過後再打標籤。
>
> 為降低跨國連線的失誤率，程式端已加入：服務在仍有視窗或 API 使用者時不會自行結束、Yahoo 取價序列化（最小間隔 220ms）、限流或逾時自動重試一次、上游逾時放寬至 20 秒；測試端則在載入失敗時自動重試並延長等待。

> **發布一律走 CI（2026-12-27 起）**：推送 `v*` 標籤後，由 GitHub Actions 建置 MSI 並建立 Release。
>
> 不要在本機 `gh release create` 或手動上傳 MSI——發佈工作會用 `gh release upload --clobber` 覆蓋附件，
> 手動上傳的檔案會被換成 CI 建的那份，導致 Release 說明裡的檔案大小／SHA-256 與實際附件不符。
>
> 要補人話說明時，等 CI 跑完再用 `gh release edit <tag> --notes-file <檔案>`（只改文字、不動附件）；
> 說明中的大小與 SHA-256 一律取自 `gh release view <tag> --json assets` 的實際資產，不要用本機建出來的那份。
>
### 近期安裝檔 SHA-256 對照

取自 `gh release view <tag> --json assets` 的實際附件（不是本機建的那份），可用 `Get-FileHash -Algorithm SHA256` 自行比對：

| 版本 | 附件 | 大小（bytes） | SHA-256 |
|---|---|---|---|
| v3.11.53 | `TrendWorkbench-3.11.53-Setup-x64.msi` | 27,017,216 | `8d710ae9daf40a9f70e222e6b3bb7c1f9936e4f7f3e5baf0078ccb2b0206b7da` |
| v3.11.52 | `TrendWorkbench-3.11.52-Setup-x64.msi` | 27,013,120 | `e894fdd7a7e4f1679bcbc77b1c10a726e79223d8d848e1f44e7777fcc8ba185d` |
| v3.11.51 | `TrendWorkbench-3.11.51-Setup-x64.msi` | 27,021,312 | `e5c14fec5a39e65bdcc888154ab2c216acfccdf0e0fdcf72bde2a9a836700dc1` |
| v3.11.50 | `TrendWorkbench-3.11.50-Setup-x64.msi` | 27,013,120 | `8fdb386582da0cf392090b203a58d853a8094fc86fe5b073df4a72bd6606e485` |
| v3.11.49 | `TrendWorkbench-3.11.49-Setup-x64.msi` | 27,009,024 | `d58c7aca481a200eb64975900746942752c2861334e5773dec45066b9fcb5f10` |
| v3.11.48 | `TrendWorkbench-3.11.48-Setup-x64.msi` | 27,009,024 | `caf7edb5094a0dcf75bdc1632324b904c8dc18dd7f55d793ff4b0adaaf9c20d9` |
| v3.11.47 | `TrendWorkbench-3.11.47-Setup-x64.msi` | 27,009,024 | `3dd376eda76a053330746d286746f2c5526016e3ee13fb16cb032f156f0a9c27` |

### 依賴自動更新（Dependabot）

`.github/dependabot.yml` 已設定 `github-actions` 生態系，每週一 09:00（Asia/Taipei）檢查 `actions/*` 版本並自動開啟更新 PR，最多同時開啟 5 張。

```yaml
version: 2
updates:
  - package-ecosystem: 'github-actions'
    directory: '/'
    schedule:
      interval: 'weekly'
      day: 'monday'
      time: '09:00'
      timezone: 'Asia/Taipei'
```

> `meme-radar/package.json` 沒有第三方相依，因此未列入 npm 生態系，避免產生無意義的掃描。

### 環境變數

| 變數 | 用途 | 預設值 |
|---|---|---|
| `TW_ROOT` | 測試時的專案根目錄 | 專案根目錄 |
| `TW_NODE` | 測試啟動伺服器所用的 Node | 執行測試的 Node（`process.execPath`） |
| `CHROME_PATH` | 無頭瀏覽器測試的 Chrome 路徑 | `C:\Program Files\Google\Chrome\Application\chrome.exe` |
| `TREND_WORKBENCH_DATA` | 伺服器資料目錄 | 專案內 `data/` |

### 版本遞增

```powershell
# major / minor / patch；-Commit 會 commit，-Tag 會建立 v<版本> 標籤
.\installer\bump_version.ps1 -Part patch -Commit -Tag -Message 'v3.11.7: 說明'
```

同步更新 `build-info.json` 與 `server.mjs` 的 `/health` 版本號。

### 建置 Windows 安裝檔（MSI）

```powershell
.\installer\build_installer.ps1 -OutputPath '.\installer\out\TrendWorkbench-3.11.7-Setup-x64.msi'
```

前置條件：

- **WiX Toolset v6**（用於打包 Windows Installer 套件）。本機沒裝時，建置腳本會自動取得官方工具鏈到 `%LOCALAPPDATA%\TrendWorkbenchTools\wix`：**先下載 NuGet 官方的 dotnet tool 套件 `wix`（純檔案下載、不需 msiexec，CI 上最穩定），失敗才退回官方 `wix-cli-x64.msi` 行政解壓**；全程不修改系統。也可用 `-WixPath <wix.exe 路徑>` 指定既有版本。

安裝檔以 **MSI（Windows Installer）** 形式產出：安裝由微軟簽章的 `msiexec.exe` 執行，套件內容只有已簽章的 `node.exe` 與純腳本檔，**不含任何自撰執行檔**（端點防毒軟體的機器學習啟發式掃描會把未簽章的自撰安裝程式判為 Heuristic Virus 並刪除）。

打包流程會自動排除 `.git`、使用者資料（`data/`、`logs/`、`圖/`）、安裝產物（`安裝檔/`）與開發用檔（`tests/`、`installer/`），並把建置資訊寫入載荷內的 `build-info.json`。

> ⚠️ 安裝檔必須 **小於 35,000,000 bytes**，部分安全軟體會清除超過 35MB 的檔案。

### 完整出包流程

```powershell
# 1. 提交變更並遞增版本
git add -A
.\installer\bump_version.ps1 -Part patch -Commit -Tag -Message 'v3.11.7: 說明'

# 2. 建置
.\installer\build_installer.ps1 -OutputPath '.\installer\out\TrendWorkbench-3.11.7-Setup-x64.msi'

# 3. 部署到 Downloads（先寫暫存檔再置換，避免半檔）
Copy-Item .\installer\out\TrendWorkbench-3.11.7-Setup-x64.msi "$env:USERPROFILE\Downloads\TrendWorkbench-3.11.7-Setup-x64.msi" -Force

# 4. 靜默安裝
Start-Process -FilePath 'msiexec.exe' -ArgumentList '/i', "$env:USERPROFILE\Downloads\TrendWorkbench-3.11.7-Setup-x64.msi", '/qn' -Wait

# 5. 驗證
Get-FileHash -Algorithm SHA256 "$env:USERPROFILE\Downloads\TrendWorkbench-3.11.7-Setup-x64.msi"
```

---

## API 一覽

全部端點位於 `127.0.0.1:43137`。下表中「寫入」欄為 `POST/PATCH/PUT/DELETE`，需同源 `Origin` 與 `application/json`。

| 方法 | 路徑 | 說明 | 寫入 |
|---|---|---|---|
| GET | `/health` | 版本、buildId、pid、工作階段數 | |
| GET | `/session` | 工作階段資訊 | |
| GET | `/api/search` | 標的／名稱搜尋 | |
| GET | `/api/symbols?market=tw\|us\|crypto` | 交易所全量標的清單 | |
| GET | `/api/cloud/status` | 雲端功能狀態（模式、是否啟用、端點、警示歸屬、最近錯誤） | |
| GET | `/api/candles`、`/api/cached-candles` | K 線（含快取版本） | |
| GET | `/api/history` | 更早的歷史資料 | |
| GET | `/api/live-quote` | 即時報價 | |
| GET | `/api/news` | 新聞 / RSS | |
| GET | `/api/spot-flow`、`/api/journal-minutes` | 資金流 / 期刊分鐘資料 | |
| GET | `/api/battle` | 交戰／對戰資料 | |
| GET | `/api/meme-radar` | Meme 雷達狀態 | |
| GET／POST | `/api/agent/config` | AI 智能體設定 | ✓ |
| POST | `/api/agent/chat` | AI 對話 | ✓ |
| GET／POST | `/api/alerts` | 警示規則 | ✓ |
| GET | `/api/alerts/events` | 警示事件 | |
| GET／POST | `/api/notify/settings` | 通知設定 | ✓ |
| POST | `/api/notify/test` | 通知測試 | ✓ |
| GET | `/api/paper` | 模擬帳戶（含 `risk` 風控狀態） | |
| POST | `/api/paper/order`、`/close`、`/cancel`、`/reset` | 下單／平倉／撤單／重設 | ✓ |
| GET | `/api/quant/rules` | 內建回測規則 | |
| GET | `/api/quant/trials` | 試驗紀錄（luck bar 來源） | |
| POST | `/api/quant/backtest` | 執行回測 | ✓ |
| POST | `/api/quant/promote` | 晉升三關檢查 | ✓ |
| GET | `/api/quant/autopsy?date=` | 當日復盤 | |

---

## 測試套件

`tests/run-regression.mjs` 會逐一執行下列測試並彙整結果（目前 **33 個檔案全綠**）。

| 測試檔 | 覆蓋內容 |
|---|---|
| `test_paper_engine.mjs` | 模擬交易引擎核心 |
| `test_paper_fixes.mjs` | 模擬交易缺陷回歸 |
| `test_paper_risk.mjs` | 風控閘門 |
| `test_alert_engine.mjs` | 警示引擎 |
| `test_alert_drawing.mjs` | 畫線警示（幾何判定、逐筆觸發、冷卻、輸入驗證） |
| `test_paper_fixed_point.mjs` | 模擬交易固定點金額算術 |
| `test_quant.mjs` | 回測 / luck bar / 晉升 / 復盤 |
| `test_quant_api.mjs` | 量化 API |
| `test_features_api.mjs` | 功能 API |
| `test_tw_backend.mjs` | 台股後端 |
| `test_more_markets.mjs` | 多市場（含外匯） |
| `test_lw_assets.mjs` | 靜態資產與前端檔案 |
| `test_remove_cn.mjs` | 簡體字串移除 |
| `test_symbols_api.mjs` | 完整標的清單（含權證排除） |
| `test_installer_av.mjs` | 安裝檔防毒誤報防護（改用 Windows Installer 套件、不內嵌自撰執行檔、不以 powershell 啟動腳本） |
| `browser_lw_lab.mjs` | 獨立圖表頁（無頭 Chrome） |
| `browser_lw_lab_draw.mjs` | 畫線工具 |
| `browser_lw_lab_drawers.mjs` | 指標面板 |
| `browser_lw_lab_autoload.mjs` | 標的自動載入 |
| `browser_lw_lab_symbols.mjs` | 下拉清單與搜尋 |
| `browser_features.mjs` | 主介面面板 |
| `browser_index_market.mjs` | 市場導航與指數 |
| `browser_fx_market.mjs` | 外匯市場 |
| `browser_quant.mjs` | 量化面板 UI |
| `browser_lw_lab_replay.mjs` | 獨立圖表 K 線回放與畫線轉警示 |
| `browser_main_draw_alert.mjs` | 主介面畫線轉價格警示（選單、游標判線、幾何正確性、警示面板） |

---

## 目錄結構

```
趨勢交易分析工具/
├── server.mjs              HTTP 伺服器：路由、安全閘門、gzip、靜態檔案
├── market-data.mjs         行情適配器
├── symbols.mjs             交易所全量標的目錄
├── history-cache.mjs       歷史 K 線快取
├── alert-engine.mjs        警示引擎（含畫線警示型別）
├── tick-source.mjs         加密逐筆報價來源（Binance／OKX）
├── paper-engine.mjs        模擬交易 + 風控閘門
├── quant.mjs               策略回測 / luck bar / 晉升 / 復盤
├── agent.mjs               AI 智能體
├── news.mjs                新聞 / RSS
├── network-bootstrap.mjs   網路路由監看
├── cloud-client.mjs        雲端功能可插拔客戶端（階段 0 地基，預設純本機）
├── updater.mjs             一鍵更新引擎（查 GitHub Releases → 下載 → SHA-256 驗證 → 靜默安裝）
├── update-helper.ps1       升級輔助程式（等服務結束 → 執行 msiexec → 自動重新開動）
├── launcher.ps1            本機服務啟動器（PowerShell 版本）
├── 啟動.cmd                啟動捷徑目標（啟動本機服務並開啟 Edge 視窗）
├── 停止本機服務.ps1        手動停止本機服務
├── public/                 前端（無建置步驟）
│   ├── index.html, app.js, style.css          主工作台
│   ├── lw-lab.html, lw-lab.js, lw-lab-ind.js  獨立圖表與 50 組指標
│   ├── lw-lab-agent.js, lw-lab-agent-guide.html  圖表智能體與設定引導
│   ├── update.js, update.css                 一鍵更新的浮動按鈕與面板
│   └── vendor/lightweight-charts.*            TradingView Lightweight Charts 5.4.0
├── meme-radar/             獨立子程式（GNU AGPL v3）
├── installer/              建置腳本（版號遞增／Windows 安裝檔）
│   ├── build_installer.ps1   安裝檔建置（WiX → Windows Installer 套件 MSI）
│   └── TrendWorkbench.wxs    MSI 定義（每使用者安裝、捷徑、解除安裝、清除舊版殘留）
├── .github/workflows/      CI 工作流（回歸測試／安裝檔建置／發布／Latest 校正）
├── tools/                  開發用工具（不進安裝包）
│   └── set-latest-release.ps1  Release 的 Latest 標記判定（CI 呼叫；補推舊版不搶走最新版）
├── tests/                  測試套件（42 個檔案 + 回歸執行器）
├── runtime/                隨附的 Node.js 執行環境（不進版控，會打包進安裝檔）
├── data/                   本機狀態（模擬帳戶、警示設定、trials.csv、AI 設定、cloud.json 雲端設定）
├── logs/                   執行日誌
├── build-info.json         版本與建置識別碼
├── LICENSE, NOTICE, Licenses/
└── 使用說明.txt
```

---

## 資料與隱私

- `data/` 與 `logs/` **不進版控**（見 `.gitignore`），內容只留在本機磁碟
- `data/agent.json` 內含 AI 供應商金鑰（**明文**），請勿分享整個資料夾
- `data/cloud.json` 是雲端功能的本機設定（模式、端點、裝置 token）；**預設為純本機模式**，不會連到任何雲端服務，也不會上傳任何資料
- 警示與模擬交易紀錄只寫入本機 `data/`
- 模擬交易功能**不會**送出真實委託，也不會連線任何券商下單介面
- 完整標的清單與行情來自交易所與公開資料源，僅對外發出讀取請求

---

## 授權與致謝

- **主程式**：Apache License 2.0（見 `LICENSE`）
- **`meme-radar/`**：GNU AGPL v3，獨立子程式並保留完整原始碼（見 `meme-radar/LICENSE`）
- **TradingView Lightweight Charts 5.4.0**：Apache-2.0，隨附原始碼（`public/vendor/lightweight-charts.standalone.production.js`）、授權與 NOTICE 一併收錄
- 其他第三方元件授權見 `Licenses/` 與 `NOTICE`；音效素材出處見 `public/battle-audio/credits.txt`

---

## 近期版本重點

| 版本 | 重點 |
|---|---|
| 3.11.54 | **修正「解除安裝或變更程式」裡的項目沒有圖示**：MSI 定義檔只把 `installer\app.ico` 掛在桌面與開始功能表兩個捷徑上（Icon 表＋`Shortcut.Icon_`），沒有設定 `ARPPRODUCTICON`，Windows Installer 因此不會在解除安裝登錄項寫入 `DisplayIcon`，該項目只顯示 Windows 的預設圖示（實測已安裝 3.11.53 的登錄項 `DisplayIcon` 為空字串；桌面與開始功能表捷徑的圖示一直正常）。已在 `installer/TrendWorkbench.wxs` 加上 `<Property Id="ARPPRODUCTICON" Value="AppIcon" />`；`tests/test_installer_icon.mjs` 由 19 項擴充為 21 項（21/21），並在 `.github/workflows/ci.yml` 的 MSI 資料庫驗證新增 Property 表守門（`ARPPRODUCTICON` 不存在或沒指向 `AppIcon` 就讓 CI 失敗）。以本機實際建出的 MSI 查資料庫確認 `ARPPRODUCTICON=AppIcon`、Icon 表有 `AppIcon`、兩個捷徑都指向它。`DisplayIcon` 是安裝時寫入的，必須重裝 v3.11.54 以上的安裝檔才會生效，已安裝的舊版不會自己出現圖示。全套回歸 63 檔全綠（`REGRESSION_FILES=63 FAILED_FILES=0`）。 |
| 3.11.53 | **獨立圖表新增「艾略特波浪五浪」指標（QuantEdge Elliott Wave Pro 繁中量化版）**：以轉折週期 10 的 ZigZag 偵測轉折，驗證五浪推動結構（規則 1：2 浪不破 1 浪起點；規則 2：3 浪非最短；規則 3：4 浪不與 1 浪重疊），**多空都做**（空頭為多頭規則的鏡像），畫出 0～5 浪折線與浪級標籤，並從第 5 浪往未來 15 根畫出斐波 0.382／0.618 的 ABC 回撤虛線與價位。第 2 浪參考訊號（回撤 0.45～0.786＋RSI 濾網）與 ABC 回撤價位**一律標示「（模擬參考）」**，開啟時指標面板顯示警語「僅供學習使用與模擬參考，非投資建議、非建議買賣點。」——這是內建清單中唯一保留訊號的指標，其餘買賣訊號型指標仍為公開範例腳本，且仍不提供停損價位。參數固定（轉折週期 10、RSI 14、門檻 65／40），不新增參數介面；波浪線不參與畫線命中，不會被選取、拖曳或轉成價格警示。另修正「價格刻度在可視範圍變更後才重新自動縮放、當下重畫的疊加層會停在舊座標」的時序問題：改為範圍變更後補兩次只重繪艾略特圖層，不影響手動畫線。新增 `tests/browser_lw_lab_elliott.mjs`（27/27）；`tests/browser_lw_lab.mjs` 的指標數量斷言由 51 組更新為 52 組（33/33）；`tests/test_lw_assets.mjs` 的合規守門改為「買賣訊號標籤一律帶（模擬參考）、不得出現停損／目標價、面板必須有警語」（25/25）；全套回歸 63 檔實質全綠（`REGRESSION_FILES=63 FAILED_FILES=1`，唯一失敗為 `tests/browser_lw_lab_symbols.mjs` 的 `TypeError: fetch failed`——外部標的清單來源的暫時性 flaky，單獨重跑 14/14 通過，與程式無關）。 |
| 3.11.52 | **斐波回測／斐波擴展畫線可轉成價格警示**：把游標壓在斐波的某一條比例線上按右鍵，「畫線轉價格警示」就會列出可用的「上穿此線／下穿此線」，選單會標明是哪一條（例如「斐波回測 50% 2,400.13」、「斐波擴展 161.8% 2,126.5」）；參考價就是該條比例線的價位，沿用既有水平線警示的幾何（`kind: horizontal`），伺服器端不需調整。只認游標壓到的那一條比例線——只選取整組斐波、或游標不在任何比例線上時，警示選項為停用，避免系統替你猜比例；隱藏中的斐波畫線不列入。`tests/browser_lw_lab_fib.mjs` 由 26 項擴充為 31 項（31/31）；全套回歸 62 檔實質全綠（`REGRESSION_FILES=62 FAILED_FILES=1`，唯一失敗為 `tests/browser_index_market.mjs` 的 `TypeError: Failed to fetch`——主介面剛載入時的時序敏感 flaky，單獨重跑 12/12 通過，與程式無關）。 |
| 3.11.51 | **獨立圖表新增手動「斐波回測」與「斐波擴展」畫線工具**：畫線選單新增兩個工具（Alt+F／Alt+E），點兩點定波段（起點＝0%、終點＝100%），畫出七條比例線並在每條線旁標出比例與價位；回測級距為 0／23.6／38.2／50／61.8／78.6／100%，擴展級距為 0／61.8／100／127.2／161.8／261.8／423.6%（超過 100% 即往波段外延伸）。放置第二點前就即時預覽數值，標籤彼此擠在一起時往旁邊錯開、不省略任何一條；可拖曳兩端調整波段、可在物件樹隱藏或刪除、存檔後重新整理自動還原。兩個工具都放在既有「線條」圖層，不新增圖層，既有「依圖層刪除畫線」與圖層批次隱藏的邏輯不變，右鍵選單會多出「只刪『斐波回測』／『斐波擴展』」細項。標籤只呈現比例與價位等事實數字，不含停損、目標價或評級。新增 `tests/browser_lw_lab_fib.mjs`（26/26）；`tests/browser_lw_lab_draw.mjs` 的工具數量斷言由 15 更新為 17（36/36）；全套回歸 61 檔實質全綠（`REGRESSION_FILES=61 FAILED_FILES=2`，兩檔失敗皆為外部行情來源的暫時性 `TypeError: Failed to fetch`——`tests/browser_lw_lab_draw_layers.mjs` 與 `tests/browser_index_market.mjs`，單獨重跑分別為 15/15 與 12/12，與程式無關）。 |
| 3.11.50 | **獨立圖表物件樹新增「依圖層批次隱藏」**：畫線組上方會列出有畫線的圖層（線條／通道／矩形與測量），按圖層列的眼睛即可一次隱藏／顯示整層的手動畫線，右側即時顯示「已隱藏／總數」；範圍與「依圖層刪除畫線」一致，只動手動畫的線，智能體結構線不納入、維持逐條控制。批次隱藏與單條隱藏共用同一份 `lw-lab:draw-hidden-v1:<市場:標的:週期>` 存檔，隱藏只是不畫也不能點選，資料與存檔都不動。`tests/browser_lw_lab_tree.mjs` 由 21 項擴充為 24 項（24/24）；`tests/browser_lw_lab_draw.mjs` 36/36、`tests/browser_lw_lab_draw_layers.mjs` 15/15、`tests/browser_lw_lab_drawers.mjs` 57/57、`tests/browser_lw_lab_structure.mjs` 16/16；全套回歸 61 檔實質全綠（`REGRESSION_FILES=61 FAILED_FILES=1`，唯一失敗為 `tests/browser_index_market.mjs` 的外部行情來源暫時性 `TypeError: Failed to fetch`，單獨重跑 12/12 通過，與程式無關）。 |
| 3.11.49 | **獨立圖表物件樹＋數據視窗、畫線可依圖層刪除；主圖表預設載入 BTC、換日分隔線與未來區段**：① **物件樹**（`public/lw-lab.js`／`public/lw-lab.html`）——工具列新增「物件樹」「數據視窗」兩顆按鈕，點開右側抽屜（預設收合），列出標的＋畫線＋指標三組；畫線每列有 👁 顯示／隱藏與 🗑 刪除、點列可選取該線，指標每列有 👁 可關閉並可再按開回來，標題列另有「全部顯示／全部隱藏」。隱藏不等於刪除：隱藏只是不畫也不能點選，資料與存檔都還在（`lw-lab:draw-hidden-v1:<key>`），垃圾桶才是真的移除。② **數據視窗**——跟著十字游標顯示該根 K 線的日期時間、OHLCV、漲跌與漲跌幅，以及各指標當根數值並帶線名（50 組指標的每一條線都建了名稱對照）；游標未進圖表時顯示最後一根、離開圖表時保留不跳動；只呈現事實數字，不含評級、停損或目標價。③ **畫線可依圖層刪除**——獨立圖表右鍵選單新增「依圖層刪除畫線」，可刪整個圖層（線條／通道／矩形與測量）或只刪單一工具的線；智能體結構線（`agent-` 前綴）不納入。④ **主圖表預設載入 BTC**——主工作台啟動時預設標的改為 `crypto:BTCUSDT`（清單裡找不到時退回第一檔）。⑤ **主圖表分時換日分隔線＋日期標籤**——分時週期在每個換日處畫垂直線並標日期（跨年度用 `YYYY/MM/DD`，標籤太密時只畫線不放字）；日線以上不畫。⑥ **主圖表未來區段可調長度**——工具列新增「未來 [15] %」輸入框（0–80，預設 15，設定記在本機），未來區段同樣延伸換日分隔線、日期標籤與底部時間刻度。⑦ **結構畫線驗證修正**——`public/tw-enhance.js` 原本單次 240ms 檢查會因主程式其中一筆畫線型別不同而誤判失敗並還原，改為輪詢最多約 1.5 秒，並以「總數增加且智能體線數達標」為成功判準。新增 `tests/browser_lw_lab_tree.mjs`（21/21）、`tests/browser_lw_lab_draw_layers.mjs`（15/15）、`tests/browser_main_default_symbol.mjs`（10/10）、`tests/browser_main_day_marks.mjs`（12/12）、`tests/browser_main_future_space.mjs`（19/19）；`tests/browser_lw_lab_draw.mjs` 36/36、`tests/browser_lw_lab_drawers.mjs` 57/57、`tests/browser_lw_lab_structure.mjs` 16/16；全套回歸 56 檔全綠（`REGRESSION_FILES=56 FAILED_FILES=0`；本輪新增的 5 支測試另以單檔方式驗收，未列入該次回歸清單）。 |
| 3.11.48 | **戰情室幣種搜尋改為直接顯示可點選結果清單**：原本輸入關鍵字只會把結果寫進原生下拉的選項，畫面上看不到、必須另外點開才看得到。現在有輸入關鍵字時，結果會直接列在搜尋框下方（最多 50 筆，超過提示「還有 N 筆，請輸入更多關鍵字」；找不到時顯示「找不到符合的幣種」），點一下就切換標的並自動收合；支援 ↑／↓ 移動反白、Enter 選取、Esc 清除，輸入框失焦自動收合、重新聚焦自動展開，目前標的以粗體標示。另外幣種欄寬度固定 240px——原本下拉寬度會隨選項清單伸縮（539 檔約 247px、篩選後約 183px），導致標題與控制項重新換行、搜尋框在打字時移位；修正後輸入前後搜尋框位置不變（實測 x:33、y:157、w:240 不變）。`tests/browser_crypto_office.mjs` 63/63；全套回歸 56 檔全綠。 |
| 3.11.47 | **戰情室「當前持倉」標的可點選切換即時 K 線圖**：加密貨幣模擬交易戰情室（`crypto-office.html`）的「當前持倉」表格，標的欄改為可點選——點一下就把上方即時 K 線圖切換到該持倉標的，並同步幣種下拉；目前圖表標的以粗體與 `aria-current` 標示為選取狀態，切換後選取狀態跟著移到新標的。只有加密貨幣持倉可點選（`p.market === MARKET`），非加密持倉顯示純文字並提示「非加密貨幣持倉，請到主工作台查看」，避免圖表載入失敗。持倉點選與幣種下拉共用單一入口 `selectSymbol()`，下拉若無該選項會自動補一個「代號（目前標的）」。`tests/browser_crypto_office.mjs` 55/55；全套回歸 56 檔全綠。 |
| 3.11.46 | **獨立圖表畫線工具列貼齊圖表上緣＋棉花期貨上游核驗修正**：頁首（`.lab-top`）底部內距由 `padding: 10px 14px 9px` 改為 `10px 14px 0`，頁首底邊只保留 1px 分隔線，畫線工具列與圖表之間不再有空白（實測畫線列底 183px、頁首底 184px）；抽屜上緣由頁首下緣推算，頁首變矮後自動上移。另外上游（Yahoo Finance）把棉花期貨 `CT=F` 的 `instrumentType` 由 `FUTURE` 改為 `ALTSYMBOL`、`exchangeName` 由 `NYB` 改為 `NYM`，導致期貨核驗失敗（`tests/test_more_markets.mjs` 35/36）——`readBars2()` 的 `instrumentType` 改為接受 `FUTURE` 或 `ALTSYMBOL`，商品目錄 `CT=F` 的 `metaExchange` 跟隨上游改為 `NYM`；代號、計價幣種、交易所、週期與 K 線完整性的核驗完全不變。`tests/test_more_markets.mjs` 36/36、`tests/browser_lw_lab_replay.mjs` 52/52、`tests/browser_lw_lab_drawers.mjs` 57/57、`tests/browser_lw_lab_draw.mjs` 36/36、`tests/browser_lw_lab_structure.mjs` 16/16；全套回歸 56 檔全綠。 |
| 3.11.45 | **獨立圖表回放列移入頁首、畫線列緊貼圖表上緣**：回放工具列從圖表下方搬進頁首、放在「市場／標的／週期」表單列正下方；畫線工具列搬到頁首末端，成為頁首最後一個元素、緊接圖表上緣。頁首順序：品牌列 → 表單列 → 回放列（只在回放中顯示）→ 標的資訊列 → 指標面板 → 畫線列 → 圖表。兩個區塊純搬移，按鈕、選單、樣式與 15 種畫線工具、快捷鍵皆不變。`syncDrawerGeometry()` 不再避開回放工具列（已移至頁首上方），抽屜上緣改由頁首下緣推算，回放列出現時抽屜自動下移。`tests/browser_lw_lab_replay.mjs` 52/52、`tests/browser_lw_lab_drawers.mjs` 57/57、`tests/browser_lw_lab_draw.mjs` 36/36、`tests/browser_lw_lab_structure.mjs` 16/16；全套回歸 56 檔全綠。 |
| 3.11.44 | **獨立圖表畫線工具列移到表單列下方**：畫線工具列（✎ 畫線／撤銷／刪除選中／清除全部）從「市場／標的／週期」表單列上方移到表單列下方，頁首順序改為品牌列 → 表單列 → 畫線工具列 → 標的資訊列 → 圖表；畫線選單仍在工具列下方展開，15 種工具與快捷鍵不變。回放工具列位置與「只在回放中顯示」的規則不變，抽屜幾何不受影響。`tests/browser_lw_lab_replay.mjs` 51/51、`tests/browser_lw_lab_draw.mjs` 36/36、`tests/browser_lw_lab_structure.mjs` 16/16、`tests/browser_lw_lab_drawers.mjs` 57/57；全套回歸 56 檔全綠。 |
| 3.11.43 | **獨立圖表工具列版面調整**：畫線工具列（✎ 畫線／撤銷／刪除選中／清除全部）移到表單列上方；K 線回放功能組從頁首移到圖表下方、頁面底部。回放工具列改為**只在進入回放時才顯示**（入口為圖表右鍵選單「K 線回放 → 進入／離開回放」），不再常駐。頁腳（`.lab-foot`）元素與樣式一併移除；抽屜（新聞／智能體）下緣改為自動避開顯示中的回放工具列。`tests/browser_lw_lab_replay.mjs` 51/51、`tests/browser_lw_lab_drawers.mjs` 57/57；全套回歸 56 檔全綠。 |
| 3.11.42 | **獨立圖表頁腳移除操作說明文字**：`lw-lab.html` 的頁腳（`.lab-foot`）原本顯示一整段操作說明（滾輪縮放／拖曳平移／雙擊時間軸重設、15 種畫線工具與 Delete 刪除、右鍵選單、資料映射說明），依使用者要求整段移除。頁腳元素與樣式刻意保留——`public/lw-lab.js` 的抽屜幾何計算（`syncDrawerGeometry`）與 `tests/browser_lw_lab_drawers.mjs` 都依賴它；移除後頁面底部只留一條約 11px 的空白細條。`tests/browser_lw_lab_drawers.mjs` 56/56、`tests/browser_lw_lab.mjs` 33/33；全套回歸 56 檔全綠。 |
| 3.11.41 | **加密貨幣下拉／瀏覽清單改依市值排名排序**：獨立圖表（`lw-lab.html`）的代碼下拉與「瀏覽清單」面板、加密辦公室（`crypto-office.html`）的幣種下拉，原本都直接吃 `/api/symbols?market=crypto` 的字母序。現在伺服器端依 `config/crypto-popular.json` 的市值名次重排：有排名的幣照排名在最前面（實測 47 檔：BTC、ETH、BNB、XRP、SOL…），沒有排名的維持字母序排在後面（實測 492 檔）。排序只改回應順序、不動快取內容，排名檔由每週 CI 更新後重整即生效；主介面「常用標的」原本就已是市值排名，台股／美股清單不受影響。`tests/test_crypto_popular_refresh.mjs` 17/17、`tests/browser_lw_lab_browse.mjs` 21/21、`tests/browser_crypto_office.mjs` 50/50；全套回歸 56 檔全綠。 |
| 3.11.40 | **獨立圖表 K 線回放可選手動選區間**：`lw-lab.html` 的回放工具列新增「手動選區間」勾選框（預設關閉，維持整段回放）。勾選後可用「設為起點／設為終點」把目前回放位置設為區間邊界，或直接在起點／終點輸入框輸入第幾根 K 線（1-based，自動夾在合法範圍內）；「清除區間」回到整段回放。區間只限制播放與游標範圍：游標不會離開［起點, 終點］、按播放從起點開始、播到終點自動暫停；**起點之前的 K 線照常顯示**（保留歷史背景）。換標的或換週期時區間自動清除，避免舊索引對應到新資料。`tests/browser_lw_lab_replay.mjs` 46/46；全套回歸 56 檔全綠。 |
| 3.11.39 | **「K線依據」三列加入五級方向評級**：「多空之戰」對話框的「{週期} · K線依據」三列（本週期預判／MACD／更大週期）各新增一組「方向評級」，取值為強多／偏多／中性／偏空／強空（該列無資料時顯示「暫無資料」）。規則：以本列方向比對其餘兩列——三列同向記為「強」、僅部分同向記為「偏」、方向相反記為「中性」；MACD 列在動能 `strengthening` 且至少一列同向、無反向時亦升為「強」。更大週期本身沒有強度欄位，只有在其餘兩列同向時才會升為「強」，不捏造訊號。這三列的方向用語與評級依使用者要求**解除合規遮罩**（其餘面板維持遮罩），並在區塊內附警語。**持倉與模擬帳戶修正**：估值價一律改用日線最後一根已收盤 K 線、快照新增 `asOf`、風控峰值不得低於初始本金、報價逾時以最後已知價估算並標註、小額未實現保留 6 位小數、戰情室「一鍵平倉」只平加密貨幣部位。新增 `tools/patch_battle_grade.mjs` 與 `tests/browser_battle_grade.mjs`（11/11）；`browser_conclusion_mask.mjs` 15/15；全套回歸 56 檔全綠。 |
| 3.11.38 | **主介面移除「歷史回放」功能**：主工作台圖表下方的回放工具列（上一根／下一根、播放歷史、進度滑桿、回到最新）已整條移除。回放游標狀態原本只由這條工具列寫入，移除後所有回放相關標記（狀態列「歷史回放」、面板「歷史回放 · 不發提醒」、資料來源「· 歷史回放」）都不再出現。獨立圖表（lw-lab.html）的 K 線回放維持不變。新增可重跑的修補腳本 `tools/patch_remove_main_replay.mjs` 與守門測試 `tests/browser_main_no_replay.mjs`（11/11）；全套回歸 56 檔全綠。 |
| 3.11.37 | **市場導航改為緊湊單行**：側邊欄的市場導航原本 8 顆按鈕各 52px、合計 440px，佔掉側欄（892px）一半，下方自選清單被往下擠。現在隱藏英文小字、圖示與中文名同列，每顆約 33px、合計約 285px（省約 155px）。純 `public/style.css` 變更（未動 `app.js`），6 套主題實測皆生效；窄視窗（≤1030px）保留原本放大的觸控尺寸（38px）。`browser_index_market.mjs` 12/12、全套回歸 56/56。 |
| 3.11.36 | **戰情室幣種選單加入搜尋**：539 檔加密標的原本只能捲動下拉選單，現在「幣種」欄位多了搜尋框——輸入代碼或名稱即時過濾（不分大小寫），下方顯示「符合 N / 總數 檔」；按 Enter 直接選取第一個符合的標的並載入、按 Esc 清除關鍵字。找不到時顯示「找不到符合的幣種」且不會誤觸發載入；過濾後仍保留目前標的，選取值與狀態一致。瀏覽器測試 49/49、全套回歸全數通過。 |
| 3.11.35 | **獨立圖表加上「加密貨幣戰情室」入口**：3.11.34 的戰情室頁面原本只能靠改網址路徑進入，現在獨立圖表（lw-lab.html）頂端工具列在「← 返回工作台」旁多一個「加密貨幣戰情室 →」連結，點了就直接開啟；主工作台維持不動。瀏覽器測試補上「入口存在」與「點連結會真的進入戰情室」兩項（40/40），全套回歸 54/54。 |
| 3.11.34 | **新增「加密貨幣模擬交易戰情室」獨立頁面**：把模擬交易做成一個專門的下單畫面（`public/crypto-office.html`）——K 線終端（實測 539 檔加密標的、8 個週期、MA／BOLL／RSI／MACD 開關）、模擬帳戶六項數字、做多／做空＋市價／限價＋停損停利下單、持倉／委託／歷史成交三分頁，一鍵全部平倉與重設帳戶都是兩段式確認。**刻意不做**槓桿與保證金（模擬引擎明文禁止槓桿）、市場情境觸發器（等於造假行情）、交易台監控與團隊頻道（智能體不得給買賣建議）。頁面無 CDN、無外部請求，資料全走本機 `/api`，CSP 未放寬；頁面附警語「僅供學習使用與模擬參考，非投資建議、非建議買賣點。」瀏覽器測試 38/38、全套回歸 54/54。 |
| 3.11.33 | **BTC_DFV 從獨立圖表走進主工作台、參數可調，轉移價值不再單點故障**：① **主工作台也畫得出來**——圖表工具列的「圖層」選單新增「BTC_DFV 動態底部估值」（預設收合、預設關閉，只在加密貨幣的 BTC 標的生效，勾選才向伺服器索取資料）。主工作台的圖表是 `public/app.js` 這個外部預建 bundle 裡的 React 自畫 SVG（repo 內沒有原始碼、也沒有可用的圖表 API），所以圖層是用 `tools/patch_btc_dfv.mjs` 做字串層修補注入（比照既有 `tools/patch_*.mjs` 的做法：每條規則必須唯一命中、寫入前 `node --check`、重跑冪等）。**價格軸會把地板納進刻度**——地板價通常遠低於現價，不納進軸會被 SVG 的裁切區整條裁掉、使用者實際看不到；代價是勾選時 K 線會被壓縮在畫面上半部（實測約剩四分之一高度），關掉圖層就回到原範圍。② **參數可調**——獨立圖表勾選後多出「BTC_DFV 參數」面板：模型（穩健／成本）、轉移區間（近365天／全歷史）、收縮係數 σ、扣減上限 %、平滑長度、區間寬度 %，按「套用參數」才重抓重畫、「還原預設」回出廠值，參數記在本機、超出範圍自動夾回合法值。③ **轉移價值改走備援鏈**——原本只打 blockchain.com 的單一端點（實測常回 502／503），現在依序嘗試 `api.blockchain.info` 美元計價 → `api.blockchain.com` 美元計價 → 兩者的比特幣計價（用 CoinMetrics 社群層 `PriceUSD` 換算美元，避免同一個網域全掛），任一成功即採用；全部失敗也不會讓指標消失，轉移價值留空、成本模型照常運作。④ **金鑰優先但不依賴金鑰**——有 `BTC_DFV_COINMETRICS_KEY` 先試付費層級的精確 `CapRealUSD`／`TxVolUSD`，失敗或回不出資料就自動退回社群層（金鑰過期不該讓整個指標消失）；順帶修掉付費層級的 host：社群層 `community-api.coinmetrics.io` 對付費指標一律 403，必須改打 `api.coinmetrics.io`。⑤ **修掉 3.11.32 就存在的缺陷**——`/api/btc-dfv` 的 `historyDays` 夾值漏了 fallback，圖表視窗短於 200 天時算出 `undefined`、再進 `new Date(NaN).toISOString()` 拋 `RangeError` 讓端點回 502；下限提高到 500 天（365 日轉移視窗 + 最長 90 日平滑 + 緩衝）。新增測試 `tests/test_btc_dfv_sources.mjs`（15 項）、`tests/browser_lw_lab_btc_dfv_params.mjs`（12 項）、`tests/browser_main_btc_dfv.mjs`（16 項），全部用真實服務與真實上游驗收。 |
| 3.11.32 | **獨立圖表新增「BTC_DFV 動態底部估值」：第一個需要鏈上基本面、而不是 K 線推算出來的指標**：移植自 TradingView 的 Pine Script「BTC_DFV」（V3.1）。原腳本用 `COINMETRICS:BTC_MARKETCAPREAL`（已實現市值）與 `COINMETRICS:BTC_TXVOLUMEUSD`（每日轉移價值），兩者都是 CoinMetrics **付費層級**指標——免金鑰的社群 API 一個回 403、一個根本不支援。**已實現市值改用精確還原**：社群層同時提供 `CapMrktCurUSD` 與 `CapMVRVCur`，而 MVRV 的定義就是「市值 ÷ 已實現市值」，兩者相除即得，與原腳本 **同源同定義、不是近似**（實測 2026-12-25：市值 1,004,307,915,820 ÷ MVRV 1.00909 ＝ 已實現市值 995,258,056,527）。**轉移價值只有免費近似**：改用 blockchain.com 的每日估算交易價值，定義與 TxVolUSD 不同、可能落後數日、偶爾回 503——落後天數與近似性質都一併回報並寫在圖表訊息列；**轉移價值取不到時不會讓整個指標失效**，已實現市值推導的成本模型照樣輸出，狀態會寫「轉移數據不足」。模型公式、5 日平滑、365 天滾動窗口、日期缺口守門都照 Pine 原腳本；估值**隔天才可用**（對齊 K 線時只取「可用時間 ≤ K 線時間」的最新一筆），不會用到未確認的資料。圖上畫出底部估值線、成本基準線與上下區間，並算得出底部距離。預設關閉（需要外部資料，不預設索取），只在加密貨幣的 BTC 標的上有意義，其他標的會直接提示不適用。環境變數 `BTC_DFV_COINMETRICS_KEY` 有值時自動改用付費層級的精確 `CapRealUSD`／`TxVolUSD`。 |
| 3.11.31 | **警示面板的「最近觸發」紀錄現在可以清掉了**：主介面右下角「警示」面板底部的「最近觸發」區塊原本**只能看、不能清**——觸發紀錄存在本機 `alerts.json`，引擎最多保留 200 筆，累積起來就會永遠留在畫面上。現在區塊標題右側新增「清除紀錄」按鈕，**兩段式確認**（按第一下只變成「確認清除全部」、按第二下才真的清除，與「刪除警示」「重設模擬帳戶」同一套防誤按模式），清除完成會提示「已清除 N 筆觸發紀錄」。**只清事件紀錄，不動警示規則本身**（你的警示清單與每條警示的「上次觸發」都不會不見）；序號 `lastSeq` 保持單調遞增、不重置，否則已清除的事件會被輪詢端重新取回並再次通知。沒有紀錄時按鈕自動變成不可按。 |
| 3.11.30 | **獨立圖表的加密貨幣也會顯示即時價格**：獨立圖表（lw-lab.html）的「即時更新」原本只對台股／美股／港股／期貨／商品開放，加密貨幣被擋在兩道閘門外——前端 `LIVE_MARKETS` 白名單沒有加密、伺服器 `GET /api/live-quote` 對 `market=crypto` 直接回 400「加密貨幣使用獨立推送通道。」，所以在獨立圖表選「加密貨幣」只會看到「此市場或週期不提供即時 bar（僅顯示歷史 K 線）」，K 線永遠停在最後一根已收盤的 bar。**修法**：加密即時 bar 直接沿用「加密 K 線同一個交易所」的**當期形成中 K 線**，價格與圖上 K 線同源，不會出現跨交易所的價格跳動；只取 35 根即可拿到當期 bar（交易對目錄有 30 分鐘快取、伺服器另有 3 秒快取），8 秒一次的輪詢不會打爆上游。**誠實顯示**：交易所還沒開出當期 K 線時只回價格、不回 bar，畫面會寫「即時報價 X · 但本期間 K 線未更新」，不會拿已收盤的 bar 冒充即時 bar。永續合約維持原本的 400 不變。 |
| 3.11.29 | **畫線警示終於會在盤中跳出來，另外加了警示音效**：3.11.16 的畫線警示在非加密市場只會拿「已收盤 K 線的最後兩根收盤價」判定——台股日線就是**一天只判定一次**，所以你畫的線盤中被價格穿過，程式完全看不到，警示永遠不跳出。現在改用專案既有的盤中即時報價判定（加密貨幣仍走逐筆成交價；休市或報價失敗才退回已收盤 K 線），**盤中穿線就立刻跳**；另加上「基準價格超過 2 分鐘就重新佈防」，休市再開或程式重啟都不會拿舊價格比新價格而誤判。**音效**：新增 `public/alert-audio/alert.mp3`——本專案自行合成的三音提示音（A5 → C#6 → E6 上行琶音，44.1 kHz／單聲道／MP3 128 kbps，不含任何第三方錄音、不需額外授權）；警示觸發時除了 toast 與桌面通知會再響一聲；通知設定新增「警示音效：開／關」按鈕（記在 `localStorage`），並處理瀏覽器的自動播放政策（第一次點擊先無聲解鎖）。已知限制：即時報價是未調整的現價，若圖表用還權價，穿越判定的價位會與畫面略有落差。 |
| 3.11.28 | **獨立圖表的 K 線回放修好了（按了沒反應／畫面不動）**：獨立圖表（lw-lab.html）的 K 線回放工具列自 3.11.16 上線後其實一直是**失效**狀態——按「K 線回放」再按「播放」，畫面紋絲不動；就算讓它動起來，回放到最前面只剩 1～2 根 K 線時，整頁指標計算會拋出 `TypeError: Cannot read properties of undefined (reading 'price')`，圖表資料就不再更新（畫面停在原地）。這兩個缺陷之所以沒被當初的測試抓到，是因為測試全程走 `window.__lwLab` API、而且固定從第 50 根起播。**修法**：① 進入回放改為回到第一根 K 線；播放若停在尾端一律從第一根重播（不再是按了沒反應）；② Fibonacci 位階在 ZigZag 轉折點不足 2 個時改回空位階而不是拋例外，ZigZag 在 K 線少於 3 根時改用最低／最高點當參考點；③ 回放的每個繪製階段都加上例外防護，單一指標出錯不會讓整段回放停住。順帶補上回放工具列漏掉的 `hidden` 樣式規則（其他面板都有，唯獨它漏了）。測試 `tests/browser_lw_lab_replay.mjs` 26 → 35 項，新增的 9 項全部改用**真實點擊按鈕**驗收（進入回放、播放前進、暫停、上一根／下一根、回到最新、指標不拋例外、畫面跟著更新），並已驗證新測試在未修補的程式碼上會失敗——兩個缺陷都被獨立守住。 |
| 3.11.27 | **修正「一鍵更新」按了沒反應**：3.11.25 首次釋出一鍵更新後，真機端到端實測發現——按「下載並升級」會看到程式關閉，卻**沒有安裝、也沒有自動重新開啟**。根因在啟動安裝輔助程式的方式：`updater.mjs` 原本用 `detached: true` 直接啟動 `powershell.exe`，而 Node 的 detached 在 Windows 上是以 `DETACHED_PROCESS` 建立子行程，該行程**沒有主控台**；`powershell.exe` 是主控台程式，沒有主控台時主控台主機初始化失敗，行程會「以 exit code 0 結束」但**腳本完全沒有執行**，連 `msiexec` 都沒被啟動。現在改以 `cmd.exe /c start` 轉交（`start` 會另開主控台執行 PowerShell，並讓它脫離父行程的作業物件，服務結束後仍能完成安裝），另加 `-WindowStyle Hidden` 不跳出可見視窗。新增 `tests/test_update_helper_launch.mjs` 在真實 Windows 上實測驗證，並以「真實桌面拓撲」驗收（服務結束後輔助程式仍跑完 msiexec 並寫出結果）。**已在 v3.11.26 → v3.11.27 完成真機全自動升級實測**：頁面點擊 → 下載 → SHA-256 驗證 → 服務關閉 → 靜默安裝 → 自動重新開啟，版本正確變更且使用者資料完整保留。**若你目前是 v3.11.25 或 v3.11.26，請先從發布頁手動下載一次 v3.11.27 安裝檔**（那兩版的升級按鈕本身有上述缺陷、必定失敗）；升級到 v3.11.27 之後，往後就能正常使用一鍵更新。 |
| 3.11.25 | **一鍵更新**：像 KCODE 智圖那樣，程式會自己去抓 GitHub 最新版 Releases 並套用升級。工具列右下角新增「⟳ 更新」按鈕，點開可看到目前版本與最新版本，按「下載並升級」會依序做：下載 MSI → **比對 GitHub 提供的 SHA-256 與檔案大小**（不符就刪檔中止，絕不執行）→ 靜默安裝 → **自動重新開啟程式**。下載網址限 https 且主機須在 github.com／githubusercontent.com 白名單內；檔名去掉開頭的點並斷言路徑仍在更新資料夾內；安裝前再驗一次 SHA-256。升級採 MSI 覆蓋安裝，**本機資料（警示、模擬交易、帳戶）完全保留**。GitHub 沒有提供 SHA-256 時不自動安裝，只提示手動下載。 |
| 3.11.24 | **舊版標籤也不會再搶走「Latest」**：3.11.23 的修正只保護「從最新 main 打的標籤」，因為 GitHub 的 tag push 事件用的是**該 tag commit 裡的 workflow 檔案**——若從舊 commit 重新打一個舊版標籤，跑的仍是舊版 workflow（沒有 `--latest=false`），仍會搶走 Latest。現在新增 `.github/workflows/sync-latest-release.yml`：**schedule 與 workflow_dispatch 事件的 workflow 一律取自 default branch**，所以這個校正流程永遠使用最新的判定邏輯，不論誰推了什麼標籤，Latest 都會被校正回版本序最高的一版；也可在 Actions 頁手動觸發並指定要校正的標籤。 |
| 3.11.23 | **補推舊版標籤不會再搶走「Latest」**：GitHub Actions 建立 Release 時，`gh release create` 預設會把**新建的** release 直接標成 `Latest`，所以事後補推一個舊版標籤（例如補 `v3.11.21`）就會把最新版擠成舊版——從發布頁下載到的變成舊程式。現在建立 Release 時帶 `--latest=false`，再由新增的 `tools/set-latest-release.ps1` 依**版本序**統一指定：只有版本序最高的那一版是 `Latest`，補推的舊版會被明確設為非 Latest。版本序用**數字**比較（`v3.11.22` 大於 `v3.11.9`，字串比較會判反）。本次實測：補 `v3.11.21` 後 Latest 仍留在 `v3.11.22`。 |
| 3.11.22 | **雲端功能的可插拔地基（階段 0）**：為後續的雲端警示排程、資料同步與 AI 閘道鋪路，但**目前完全沒有開啟任何雲端功能**——預設仍是純本機。新增 `cloud-client.mjs`（雲端設定與連線的唯一入口，連線以 `fetchImpl` 注入以便測試）與 `data/cloud.json`（模式、端點、裝置 token、警示歸屬）；新增唯讀端點 `GET /api/cloud/status` 回報雲端是否啟用與最近錯誤。**離線零對外請求**：`mode=local` 時 `request()` 直接拒絕且完全不碰網路；雲端不可用時降級為純本機，且**不改寫本機既有資料**。端點安全規則與 `agent.mjs` 一致（非本機一律 https、拒絕 link-local 與雲端中繼資料位址）；裝置 token 只回報「有沒有設定」、不外洩原文。警示歸屬預設為本機，雲端排程要上線（階段 1）才會接手，本機警示行為與本版之前完全相同。 |
| 3.11.21 | **獨立圖表可以完整瀏覽全部標的了（修掉「所有類別只顯示一檔標的」）**：獨立圖表（lw-lab.html）的標的下拉原本只能看到少數幾檔、其餘全部載不進來，兩個原因同時存在——① 熱門清單與完整清單是並行載入的，熱門回應較慢時會把已載好的完整清單覆蓋回 12／60 筆，現在完整清單已就緒時只補進缺少的熱門項目、不再覆寫；② 原生 datalist 只顯示「相符項」，輸入框一旦有值就永遠看不到其他標的。現在輸入框旁新增「瀏覽清單」按鈕，點開是可過濾、可捲動的完整清單面板，直接以完整清單為資料來源（不受 datalist 縮窄影響），分段渲染並可「顯示更多」載入後段標的；點一列即選中並自動載入 K 線。離開輸入框時 datalist 會自動還原完整清單，切換市場時面板的過濾字串一併重置，完整清單載入失敗時可直接按「重新載入」重試。**沒有完整清單來源的市場**（港股、期貨、外匯、各國指數、永續合約）改在面板上方輸入關鍵字，由伺服器逐筆搜尋並列出結果，同樣找得到標的。 |
| 3.11.20 | **「常用標的」的熱門順序改由市值排名決定，並可定期自動更新**：加密清單的長度本來就會跟著交易所掛牌自動更新，但前段的熱門順序原本是寫死的靜態名單（50 筆），市值一變就失真。現在排名改由伺服器提供——`GET /api/symbols?market=crypto` 多回一個 `popular` 欄位，前端依此排序，沒有排名時自動退回內建名單。排名檔 `config/crypto-popular.json` 由 `tools/refresh_crypto_popular.mjs` 產生（CoinGecko 市值排名 × Binance 可交易清單取交集，只列真的買得到的幣，排除穩定幣與錨定資產），並新增 CI 工作流每週一自動重跑、更新後跑守門測試、有變更才提交；來源失敗時不覆寫既有檔案。 |
| 3.11.19 | **加密清單接進「常用標的」**：主介面左側「常用標的」與搜尋視窗的「常用標的」區塊，在加密貨幣市場改用 `/api/symbols?market=crypto` 的完整清單（Binance USDT 計價現貨，實測 539 檔，數量隨交易所浮動），常見熱門幣依市值名次排在最前面、其餘依代碼排序；抓取失敗時自動退回原本的 6 檔內建清單。**一併修掉「常用標的」清單的重複 id**（`tw:6488.TWO` 環球晶、`tw:8069.TWO` 元太各重複一次）：重複 id 會讓 React 在切換市場分類時留下舊節點，殘留列疊在新清單上（切到加密貨幣時多出 2 列台股、每切一次再累積），移除後加密清單不再混進台股列。 |
| 3.11.18 | **不必右鍵也能把畫線轉成警示**：主介面右下角「警示」面板新增「把畫線轉成警示」區塊——下拉選單挑線、按「上穿／下穿」即可建立警示（主程式新增或刪除畫線時，下拉清單會自動刷新，不必關掉面板重開）。**獨立圖表也採用同樣的「游標下的線自動判斷」**，不必先點選線：游標壓在某條線上時右鍵只列那一條。**通道／平行線等多點線改以「中心線」當參考價**（兩條邊界線中間那條），平行通道、不相交通道與平頂平底都因此可以轉成警示；「迴歸趨勢」的中心線由 K 線回歸計算、語意不同，仍不提供警示。 |
| 3.11.17 | **主介面的畫線也能直接轉成價格警示**：主圖表右鍵選單新增「🔔 畫線轉價格警示」，子選單會列出目前圖表（市場＋代碼＋週期）可轉換的線（水平線／水平射線→水平線警示、趨勢線／延長線→趨勢線警示、射線→射線警示；通道、矩形、測量沒有單一參考價故不提供），**游標壓在某條線上時只列那一條**（主程式的畫線是 `pointer-events:none` 的 SVG，改以各線段的螢幕座標與游標做幾何判斷）。建立後沿用目前圖表的市場／標的／週期，警示可在主介面的「警示」面板直接看到與停用。 |
| 3.11.16 | 整合 [opentick](https://github.com/RitOnchain/opentick) 的三項概念（原生 Rust／Rattle 部分不併入，僅取概念後自行實作）：① **K 線回放控制器**（`public/lw-lab.js` 自行重寫，接既有 candles 陣列做索引裁切；獨立圖表新增回放工具列：進入／離開、上一根／下一根、播放／暫停、1×／2×／5×／10× 速度、回到最新。回放只裁切「顯示視窗」，原始資料不動；回放期間清空未來 K 線區、暫時隱藏游標之後的畫線，回到最新後全部還原）② **畫線警示型別**（`alert-engine.mjs` 新增水平線／趨勢線／射線，只支援上穿／下穿；觸發源改用逐筆——加密貨幣走新增的 `tick-source.mjs`（Binance `data-api.binance.vision`，OKX 備援），其餘市場退回已收盤 K 線收盤價；同一條線 30 秒冷卻。獨立圖表可把畫好的線直接轉成警示，主介面「警示」面板可管理）③ **固定點金額算術**（`paper-engine.mjs` 內新增整數定點模組，以 1e-8 美元為單位的 BigInt 運算取代浮點累加；部位損益、權益、現金與曝險上限改以整數計算，既有 `data/paper.json` 的部位／委託／交易紀錄格式完全不變） |
| 3.11.15 | 修掉**英文語系結論遮罩的缺口**：原本只認大寫的 `Long setup`／`Short setup`，但 app.js 實際產出的是「View long/short setup」（方案切換按鈕的提示與摘要文字）與「unclear／undecided」（＝中文「方向待明」），這些會直接漏出多空結論；且遮罩原本只走文字節點，`title`／`aria-label` 屬性（滑鼠提示與螢幕閱讀器）完全不遮。三處一併補上：英文 setup 句改為「View setup reference」、方向待明改為「direction not rated」、並新增屬性遮罩（初始全頁補掃一次＋動態插入時逐節點補遮）。中文行為不變。 |
| 3.11.14 | 智能體新增**結構化分析（可畫線）**：由 K 線幾何推算顯著轉折點、低點／高點連線與被反覆觸及的水平參考位（含觸及次數），可一鍵畫到圖上；獨立圖表直接畫進圖表 SVG，主介面寫入主程式自己的畫線儲存並由主程式重畫（寫入後驗證主程式確實畫出來，鍵不一致會自動換候選鍵並回報）。結構線以 `agent-` 前綴標記，右鍵選單新增「清除智能體畫線」只移除智能體畫的線、不動手動畫線；結構內容只呈現幾何事實，不輸出方向結論、評分、停損或目標價 |
| 3.11.13 | 程式碼審查（v3.11.9～v3.11.12 三版）的全面修補：① 修掉與台股盤中綁定的回歸測試（原本一天有 19.5 小時必然失敗，CI 整天呈紅），休市現在是合法終態（休市實測 17/17）；② 修正切換標的時誤判「本機服務未回應」；③ 結論遮罩改為中英文對稱，並涵蓋結構信號名稱（類三買／三買觀察）與方案方向標籤（做多方案／多方觀察）；④ 週K／月K 的「當期」改以日曆推算，跨期不再誤覆寫已完成的月 K；⑤ 合成失敗不再顯示綠色「即時報價」而改為可見警告；⑥ 「本機服務未回應」的偵測上限由 60 秒縮短為約 30 秒。 |
| 3.11.12 | 桌面與開始功能表的捷徑加入**程式圖示**（與網頁 favicon 同一個 logo，內含 16～256 七種尺寸）；圖示只進 MSI 的 Icon 表，不安裝到程式目錄。同時清除舊版 .NET 安裝器留在開始功能表根目錄、指向已不存在程式的死捷徑。 |
| 3.11.11 | 台股即時報價修正：獨立圖表在**週K／月K** 也會顯示台股即時報價（**限台股盤中 09:00–13:30 台北**；休市時顯示「即時更新：休市中（僅顯示已收盤 K 線）」，原先完全不送報價請求並顯示「此市場或週期不提供即時 bar」，但伺服器對台股 1w／1M 明明回得出報價）；週K／月K 的最後一根當期 K 線會以即時價格合成更新（成交量維持歷史值；不覆寫已完成 K 線——3.11.13 起「當期」改以日曆推算，跨期不再誤覆寫）。主介面新增**報價狀態明示**：休市、來源不可用、行情源不提供實時報價或本機服務未回應時，直接在標題列下方的報價區塊說明原因，不再只留一個靜態收盤價。 |
| 3.11.10 | 主介面「方向／結構結論」遮罩（收費版合規 Tier 2 乙案）：結構偏多偏空、多空百分比與做多做空指示改為中性說法（「結構方向不評級」「方向不評級」「…入場參考」），多空百分比與比例條直接隱藏；入場／止損／止盈價位與結構因子明細保留；`public/app.js` 本體未動，資料仍在 DOM 與 API 回應中。附帶修正兩處與本版無關的既有測試脆弱點（分析樣本根數寫死 800、下單後固定等待 2.5 秒） |
| 3.11.9 | 主介面圖表的入場區間／止損／第一・第二止盈／參考支撐阻力等訊號標籤一律加註「（模擬參考）」，多空交易計劃與前後走勢預判面板補上完整警語「僅供學習使用與模擬參考，非投資建議、非建議買賣點。」；以 `tools/patch_app_compliance.mjs` 對預先建置的 `app.js` 做「唯一命中 + 語法驗證 + 冪等」的字串層修補，並新增合規守門測試 |
| 3.11.8 | 收費版合規調整 Tier 1：圖表智能體改為只輸出盤面事實（訊號分布、近期高低點區、波動因子），移除多空結論、評分、停損與目標價；雲端 AI 回覆若命中買賣建議樣式即改以本機事實摘要回覆；lw-lab 內建清單移除 6 組買賣訊號型指標（計算邏輯保留為公開範例腳本），維持 28 組疊圖／50 組指標 |
| 3.11.7 | 主介面圖表右鍵選單新增「**以獨立圖表開啟（Alt+O）**」：另開獨立圖表視窗並帶入目前市場／標的／週期（不支援的市場直接提示）；**舊版殘留清除範圍擴大**：`launcher.ps1` 啟動時清除舊 .NET 安裝器留下的巢狀重複目錄（`public\public`、`meme-radar\meme-radar`、`Licenses\Licenses`、`runtime\runtime`），使用者資料（`data`、`logs`）一律不動；**CI 的 GitHub Actions 升級**（`checkout@v7`／`setup-node@v7`／`upload-artifact@v7`／`download-artifact@v8`，全部改以 Node 24 執行），消除 Node.js 20 棄用註解；Dependabot 的 4 張 Actions 更新 PR 已合併 |
| 3.11.6 | 主介面圖表右鍵選單：新增「一鍵清除全部畫線」與「只清除〈標的〉的畫線」，清除後可一鍵復原。CI 韌性：Yahoo 取價序列化與限流重試、上游逾時放寬、獨立圖表切換市場不再重複載入、教學頁返回改為確定性導覽、切換市場時舊回應不再覆蓋新選擇、服務改以最後活動時間判斷閒置結束、美股完整清單改用 Nasdaq screener API（上游文字檔已改回 HTML 阻擋頁）、CI 失敗時最多重試 3 輪且後續輪次只重跑失敗檔；**主介面右鍵選單擴充為與獨立圖表相同**（問 AI 智能體／AI 快速分析／自訂提問／新增畫線／新增指標）；**安裝檔改用 Windows Installer（MSI）套件**：端點防毒軟體的機器學習啟發式掃描會把未簽章的自撰安裝執行檔判為 Heuristic Virus 並刪除，因此移除 XOR 混淆載荷、內嵌 .NET 安裝器、原生 Win32 啟動器與 `powershell.exe -ExecutionPolicy Bypass` 子行程，安裝改由微軟簽章的 `msiexec.exe` 執行（每使用者安裝、桌面與開始功能表捷徑、標準解除安裝流程） |
| 3.11.5 | 新增 Dependabot 依賴更新；`v*` 標籤推送時由 CI 自動建置安裝檔並建立 Release（附 `TrendWorkbench-<版本>-Setup-x64.exe`）；加密清單改用 `data-api.binance.vision` 公開行情端點並加多端點後備（`api.binance.com` 會被地區封鎖） |
| 3.11.3 | 移除獨立圖表標題列的 lightweight-charts 徽章 |
| 3.11.2 | 移除獨立圖表頁的 lightweight-charts 版本字號 |
| 3.11.1 | 完整標的清單移除權證（台股 15,176 → 2,829；快取 schema 升版使舊清單立即失效） |
| 3.11.0 | 交易所全量標的清單 API ＋ 獨立圖表下拉清單整合與搜尋過濾 |
| 3.10.0 | 誠實回測（luck bar／試驗紀錄）、模擬交易風控閘門、復盤與晉升報表 |
| 3.9.0 | 市場導航加入 22 檔全球主要指數 |

完整變更紀錄見各版本 tag 的 commit 訊息與 `FEATURES.md`。
