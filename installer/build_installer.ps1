param(
    [string]$ProjectRoot = '',
    [string]$OutputPath = '',
    [string]$WixPath = ''
)
$ErrorActionPreference = 'Stop'
$appTitle = '趨勢交易分析工具'
$wixVersion = '6.0.2'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
if (!$ProjectRoot) { $ProjectRoot = [IO.Path]::GetFullPath((Split-Path -Parent $here)) }
$ProjectRoot = [IO.Path]::GetFullPath($ProjectRoot).TrimEnd('\')
if (!(Test-Path -LiteralPath (Join-Path $ProjectRoot 'build-info.json') -PathType Leaf)) { throw ('找不到專案根目錄：' + $ProjectRoot) }
$manifest = Get-Content -LiteralPath (Join-Path $ProjectRoot 'build-info.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$version = [string]$manifest.version
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw ('build-info.json 版本格式無效：' + $version) }

# ------------------------------------------------------------------
# 安裝檔格式：Windows Installer（MSI）。
#
# 為什麼不用自撰安裝程式：未簽章的自撰安裝執行檔（.NET 組件或原生 PE）會被
# 端點防毒軟體的機器學習啟發式掃描（Symantec Endpoint Protection 的 Heur.AdvML）
# 判為 Heuristic Virus 並刪除，實測連只顯示訊息方塊的空殼也會被刪。
# MSI 不是可執行檔，安裝由 Windows Installer（msiexec.exe，微軟簽章）執行，
# 因此不會被 PE 啟發式規則命中；套件內容只有已簽章的 node.exe 與純腳本檔。
# ------------------------------------------------------------------
# 確認某個 wix.exe 真的可以執行（只存在檔案不代表可執行，例如缺少 .NET runtime）
function Test-WixUsable([string]$path) {
    if (!$path -or !(Test-Path -LiteralPath $path -PathType Leaf)) { return $false }
    try {
        $out = (& $path --version 2>&1 | Out-String)
        if ($LASTEXITCODE -ne 0) { return $false }
        return ($out -match '\d+\.\d+')
    } catch { return $false }
}

function Resolve-Wix([string]$explicit) {
    $cache = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) ('TrendWorkbenchTools\wix\' + $wixVersion)
    $candidates = New-Object Collections.Generic.List[string]
    if ($explicit) {
        if (Test-Path -LiteralPath $explicit -PathType Container) { $candidates.Add((Join-Path $explicit 'wix.exe')) }
        else { $candidates.Add($explicit) }
    }
    if ($env:WIX_PATH) {
        if (Test-Path -LiteralPath $env:WIX_PATH -PathType Container) { $candidates.Add((Join-Path $env:WIX_PATH 'wix.exe')) }
        else { $candidates.Add($env:WIX_PATH) }
    }
    foreach ($p in @('C:\Program Files (x86)\WiX Toolset v6.0\bin\wix.exe', 'C:\Program Files\WiX Toolset v6.0\bin\wix.exe')) { $candidates.Add($p) }
    $candidates.Add((Join-Path $cache 'bin\wix.exe'))
    foreach ($c in $candidates) {
        if (Test-WixUsable $c) { return [IO.Path]::GetFullPath($c) }
        if ($c) { Write-Host ('WIX_CANDIDATE_UNUSABLE ' + $c) }
    }
    # 本機快取：NuGet 版工具優先，其次是行政安裝解壓出來的 CLI
    foreach ($c in @((Join-Path $cache 'nupkg\expanded\tools\net6.0\any\wix.exe'), (Join-Path $cache 'cli\PFiles64\WiX Toolset v6.0\bin\wix.exe'))) {
        if (Test-WixUsable $c) { return [IO.Path]::GetFullPath($c) }
    }
    if (Test-Path -LiteralPath $cache) {
        $hit = Get-ChildItem -LiteralPath $cache -Recurse -Filter 'wix.exe' -ErrorAction SilentlyContinue |
            Where-Object { $_.FullName -notlike '*\nupkg\expanded\*' } | Select-Object -First 1
        if ($hit -and (Test-WixUsable $hit.FullName)) { return $hit.FullName }
    }
    # 取得方式一：NuGet 官方的 dotnet tool 套件（純檔案下載，不需要 msiexec，失敗率最低）
    $nupkgRoot = Join-Path $cache 'nupkg'
    $nupkgFile = Join-Path $nupkgRoot ('wix.' + $wixVersion + '.nupkg')
    $nupkgTool = Join-Path $nupkgRoot 'expanded\tools\net6.0\any\wix.exe'
    try {
        Write-Host ('WIX_DOWNLOAD_NUPKG ' + $wixVersion)
        [void][IO.Directory]::CreateDirectory($nupkgRoot)
        if (!(Test-Path -LiteralPath $nupkgFile)) {
            $url = 'https://api.nuget.org/v3-flatcontainer/wix/' + $wixVersion + '/wix.' + $wixVersion + '.nupkg'
            Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $nupkgFile -TimeoutSec 300
        }
        if (!(Test-Path -LiteralPath $nupkgTool -PathType Leaf)) {
            $expanded = Join-Path $nupkgRoot 'expanded'
            if (Test-Path -LiteralPath $expanded) { Remove-Item -LiteralPath $expanded -Recurse -Force }
            Add-Type -AssemblyName System.IO.Compression.FileSystem -ErrorAction SilentlyContinue
            [IO.Compression.ZipFile]::ExtractToDirectory($nupkgFile, $expanded)
        }
        if (Test-WixUsable $nupkgTool) { return [IO.Path]::GetFullPath($nupkgTool) }
        Write-Host 'WIX_NUPKG_NOT_RUNNABLE（可能缺少 .NET runtime）'
    } catch {
        Write-Host ('WIX_NUPKG_FAILED ' + $_.Exception.Message)
    }
    # 取得方式二：官方 MSI 行政解壓（自帶原生 wix.exe，不需要 .NET runtime）
    Write-Host ('WIX_DOWNLOAD_MSI ' + $wixVersion)
    $dl = Join-Path $cache 'wix-cli-x64.msi'
    [void][IO.Directory]::CreateDirectory($cache)
    if (!(Test-Path -LiteralPath $dl)) {
        $url = 'https://github.com/wixtoolset/wix/releases/download/v' + $wixVersion + '/wix-cli-x64.msi'
        Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $dl -TimeoutSec 300
    }
    $proc = Start-Process -FilePath 'msiexec.exe' -ArgumentList @('/a', ('"' + $dl + '"'), '/qn', ('TARGETDIR="' + $cache + '"')) -PassThru -Wait
    if ($proc.ExitCode -ne 0) { throw ('WiX 可攜版解壓失敗，msiexec 結束碼 ' + $proc.ExitCode) }
    $found = (Get-ChildItem $cache -Recurse -Filter 'wix.exe' -ErrorAction SilentlyContinue | Select-Object -First 1)
    if (!$found) { throw ('在 ' + $cache + ' 找不到 wix.exe') }
    return $found.FullName
}
$wix = Resolve-Wix $WixPath
Write-Output ('WIX ' + $wix)

# 不載入任何 WiX 擴充套件：安裝介面改用 Windows Installer 內建介面。
# 不需要 WixUI（v6 的授權頁無法自訂 RTF，會顯示 Lorem ipsum 佔位文字），
# 少帶擴充套件也代表安裝包內多一份未簽章的 PE 檔會增加被啟發式掃描命中的機率。
$extensionArgs = @()

# ProductCode：每次建置唯一（種子含隨機 Guid）。
#   Windows Installer 以 ProductCode 判斷產品身分；若 ProductCode 固定，重新建置的
#   同一版本 MSI 會被視為「另一個版本的產品」而以 1638 擋下。改為每次建置唯一後，
#   跨版本與同版本重建都會由 MajorUpgrade（含 AllowSameVersionUpgrades）覆蓋安裝，
#   不會在「新增或移除程式」裡並存兩個項目；UpgradeCode 固定則維持升級鏈。
function Get-Sha1Guid([string]$seed) {
    $sha = [Security.Cryptography.SHA1]::Create()
    $bytes = $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($seed))
    $b = New-Object byte[] 16
    [Array]::Copy($bytes, $b, 16)
    $b[7] = ($b[7] -band 0x0F) -bor 0x50
    $b[8] = ($b[8] -band 0x3F) -bor 0x80
    $hex = -join ($b | ForEach-Object { $_.ToString('x2') })
    return $hex.Substring(0, 8) + '-' + $hex.Substring(8, 4) + '-' + $hex.Substring(12, 4) + '-' + $hex.Substring(16, 4) + '-' + $hex.Substring(20, 12)
}
#   每次建置都帶入 builtAt，讓「同一份 MSI 重灌」是維護模式、「重新建置的 MSI」則走
#   MajorUpgrade 覆蓋安裝（若 ProductCode 固定但套件內容不同，Windows Installer 會以
#   1638「另一個版本的產品已被安裝」擋下）。
$productCode = Get-Sha1Guid ('TrendWorkbench|' + $version + '|' + [Guid]::NewGuid().ToString('N'))
Write-Output ('PRODUCTCODE ' + $productCode)

# Git 版本資訊
$gitCommit = ''
$gitShort = 'nogit'
$gitBranch = ''
$gitTag = ''
$gitDirty = $false
try {
    $gitCmd = Get-Command git -ErrorAction SilentlyContinue
    if ($gitCmd) {
        $topOut = (& git -C $ProjectRoot rev-parse --show-toplevel 2>$null)
        if ($LASTEXITCODE -eq 0 -and $topOut) {
            $topPath = [IO.Path]::GetFullPath([string]$topOut).TrimEnd('\')
            if ($topPath -ieq $ProjectRoot) {
                $gitCommit = [string](& git -C $ProjectRoot rev-parse HEAD 2>$null)
                $gitShort = [string](& git -C $ProjectRoot rev-parse --short=7 HEAD 2>$null)
                $gitBranch = [string](& git -C $ProjectRoot rev-parse --abbrev-ref HEAD 2>$null)
                $tagOut = (& git -C $ProjectRoot describe --tags --exact-match 2>$null)
                if ($LASTEXITCODE -eq 0 -and $tagOut) { $gitTag = [string]$tagOut }
                $dirtyOut = (& git -C $ProjectRoot status --porcelain 2>$null)
                if ($dirtyOut) { $gitDirty = $true }
            }
        }
    }
} catch { }
$gitCommit = $gitCommit.Trim()
$gitShort = $gitShort.Trim()
if (!$gitShort) { $gitShort = 'nogit' }
$gitBranch = $gitBranch.Trim()
$gitTag = $gitTag.Trim()
$gitLabel = $gitShort + $(if ($gitDirty) { '-dirty' } else { '' })
$builtAt = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
if (!$OutputPath) {
    $OutputPath = Join-Path (Split-Path -Parent $ProjectRoot) ('趨勢交易分析工具-Setup-' + $version + '-git' + $gitLabel + '.msi')
}
$OutputPath = [IO.Path]::GetFullPath($OutputPath)
$outDir = Split-Path -Parent $OutputPath
if (!(Test-Path -LiteralPath $outDir)) { [void][IO.Directory]::CreateDirectory($outDir) }

# 暫存區：放在使用者的「文件」資料夾下，使用純 ASCII 路徑（WiX 預處理器對中文路徑較敏感）
$buildParent = [Environment]::GetFolderPath('MyDocuments')
if (!$buildParent) { $buildParent = [IO.Path]::GetTempPath() }
$build = Join-Path $buildParent ('TrendWorkbench-build-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
$staging = Join-Path $build 'payload'
$utf8NoBom = New-Object Text.UTF8Encoding($false)
[void][IO.Directory]::CreateDirectory($staging)

# staging：只放要安裝的程式內容。runtime（node.exe）隨附，因此離線也能安裝；
# data／logs／圖 等使用者資料與開發用檔不進安裝包。
$excluded = @('data', 'logs', '安裝檔', '圖', '.git', '.github', 'tests', 'installer', '圖片', 'tools')
$excludedFiles = @('setup.ps1', '啟動.exe', '卸載.exe', '.gitattributes', '.gitignore', 'FEATURES.md', 'README.md', '收費版合規調整方案.md', '雲端功能實作規格.md')
Get-ChildItem -LiteralPath $ProjectRoot -Force | ForEach-Object {
    if ($_.PSIsContainer) {
        if ($excluded -contains $_.Name) { return }
        Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $staging $_.Name) -Recurse -Force
    } else {
        if ($excludedFiles -contains $_.Name) { return }
        Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $staging $_.Name) -Force
    }
}
Get-ChildItem -LiteralPath $staging -Force -File | Where-Object {
    ($_.Name.StartsWith('_')) -and ($_.Extension -in @('.log', '.mjs'))
} | ForEach-Object { Remove-Item -LiteralPath $_.FullName -Force }

# 帶入組建資訊（launcher.ps1 由此取得版本與連接埠）
$stamped = [ordered]@{
    version = $version
    buildId = [string]$manifest.buildId
    port = [int]$manifest.port
    gitCommit = $gitCommit
    gitShort = $gitShort
    gitBranch = $gitBranch
    gitTag = $gitTag
    gitDirty = $gitDirty
    builtAt = $builtAt
}
[IO.File]::WriteAllText((Join-Path $staging 'build-info.json'), ($stamped | ConvertTo-Json -Compress), $utf8NoBom)

# 建置 MSI
$wxs = Join-Path $here 'TrendWorkbench.wxs'
if (!(Test-Path -LiteralPath $wxs -PathType Leaf)) { throw ('找不到 MSI 定義檔：' + $wxs) }
if (Test-Path -LiteralPath $OutputPath) { Remove-Item -LiteralPath $OutputPath -Force }
# 捷徑圖示：installer\app.ico 只進 MSI 的 Icon 表，不隨程式安裝。
# 先複製到 ASCII 暫存路徑（WiX 預處理器對中文路徑敏感），再以預處理器變數傳入。
$iconSource = Join-Path $ProjectRoot 'installer\app.ico'
if (!(Test-Path -LiteralPath $iconSource)) { throw '找不到捷徑圖示 installer\app.ico。' }
$iconStaged = Join-Path $build 'app.ico'
Copy-Item -LiteralPath $iconSource -Destination $iconStaged -Force
$iconArg = $iconStaged.Replace('\', '/')
Write-Output ('WIX_ICON ' + $iconArg)
# 複製到 WiX 讀取之間有時間窗，同使用者的其他行程可能置換暫存圖示
# （只影響圖示外觀、不涉提權，但會讓使用者看到錯的圖示）→ 複製後比對 SHA256。
$iconHashSrc = (Get-FileHash -LiteralPath $iconSource -Algorithm SHA256).Hash
$iconHashStg = (Get-FileHash -LiteralPath $iconStaged -Algorithm SHA256).Hash
if ($iconHashSrc -ne $iconHashStg) { throw '捷徑圖示複製後 SHA256 不一致，中止建置。' }
Write-Output ('WIX_ICON_SHA256 ' + $iconHashStg)
# WiX 預處理器對非 ASCII 路徑敏感：明示斷言暫存路徑是純 ASCII，失敗時歸因明確
if ($iconArg -notmatch '^[\x00-\x7F]+$') { throw ('圖示暫存路徑含非 ASCII 字元，WiX 預處理器會失敗：' + $iconArg) }

$payloadArg = $staging.Replace('\', '/')
Write-Output ('WIX_BUILD payload=' + $payloadArg)
$previousPreference = $ErrorActionPreference
$wixExit = 1
try {
    $ErrorActionPreference = 'Continue'
    & $wix build -arch x64 $extensionArgs ('-d') ('PayloadDir=' + $payloadArg) ('-d') ('AppIconSource=' + $iconArg) ('-d') ('AppVersion=' + $version) ('-d') ('ProductCode=' + $productCode) '-o' $OutputPath $wxs 2>&1 | ForEach-Object { Write-Output ('WIX_LOG ' + $_) }
    $wixExit = $LASTEXITCODE
}
finally { $ErrorActionPreference = $previousPreference }
if ($wixExit -ne 0) { throw ('WiX 建置失敗，結束碼：' + $wixExit) }
if (!(Test-Path -LiteralPath $OutputPath -PathType Leaf)) { throw '建置後未產生 MSI 檔案。' }

$file = Get-Item -LiteralPath $OutputPath -Force
$head = [byte[]]::new(8)
$fs = [IO.File]::OpenRead($OutputPath)
try { [void]$fs.Read($head, 0, 8) } finally { $fs.Dispose() }
if ($head[0] -ne 0xD0 -or $head[1] -ne 0xCF -or $head[2] -ne 0x11 -or $head[3] -ne 0xE0) { throw '輸出檔不是有效的 MSI（OLE 複合檔標頭不符）。' }
Write-Output ('RAW_SIZE ' + $file.Length)
if ($file.Length -le 0) { throw '輸出檔案大小為 0。' }
if ($file.Length -ge 35000000) { throw ('安裝檔超過 35,000,000 bytes（' + $file.Length + '）。') }
Remove-Item -LiteralPath $build -Recurse -Force -ErrorAction SilentlyContinue
$pdb = [IO.Path]::ChangeExtension($OutputPath, '.wixpdb')
if (Test-Path -LiteralPath $pdb) { Remove-Item -LiteralPath $pdb -Force -ErrorAction SilentlyContinue }
$hash = (Get-FileHash -LiteralPath $OutputPath -Algorithm SHA256).Hash
Write-Output ('OK ' + $file.FullName)
Write-Output ('VERSION ' + $version)
if ($gitTag) { Write-Output ('GIT ' + $gitLabel + ' (' + $gitBranch + ' @ ' + $gitTag + ')') } else { Write-Output ('GIT ' + $gitLabel + ' (' + $gitBranch + ')') }
Write-Output ('BUILT_AT ' + $builtAt)
Write-Output ('SIZE ' + $file.Length)
Write-Output ('SHA256 ' + $hash)