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
function Resolve-Wix([string]$explicit) {
    $candidates = New-Object Collections.Generic.List[string]
    if ($explicit) { $candidates.Add($explicit) }
    if ($env:WIX_PATH) { $candidates.Add((Join-Path $env:WIX_PATH 'wix.exe')) }
    foreach ($p in @('C:\Program Files (x86)\WiX Toolset v6.0\bin\wix.exe', 'C:\Program Files\WiX Toolset v6.0\bin\wix.exe')) { $candidates.Add($p) }
    $cache = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) ('TrendWorkbenchTools\wix\' + $wixVersion)
    $candidates.Add((Join-Path $cache 'bin\wix.exe'))
    foreach ($c in $candidates) {
        if ($c -and (Test-Path -LiteralPath $c -PathType Leaf)) { return [IO.Path]::GetFullPath($c) }
    }
    # 本機快取（行政安裝解壓後的實際目錄結構可能多層）
    if (Test-Path -LiteralPath $cache) {
        $hit = Get-ChildItem -LiteralPath $cache -Recurse -Filter 'wix.exe' -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($hit) { return $hit.FullName }
    }
    # 本機快取沒有就下載官方可攜版 CLI（行政安裝解壓，不修改系統）
    Write-Output ('WIX_DOWNLOAD ' + $wixVersion)
    $dl = Join-Path $cache 'wix-cli-x64.msi'
    [void][IO.Directory]::CreateDirectory($cache)
    if (!(Test-Path -LiteralPath $dl)) {
        $url = 'https://github.com/wixtoolset/wix/releases/download/v' + $wixVersion + '/wix-cli-x64.msi'
        Invoke-WebRequest -Uri $url -OutFile $dl -UseBasicParsing -TimeoutSec 300
    }
    $proc = Start-Process -FilePath 'msiexec.exe' -ArgumentList @('/a', ('"' + $dl + '"'), '/qn', ('TARGETDIR="' + $cache + '"')) -PassThru -Wait
    if ($proc.ExitCode -ne 0) { throw ('WiX 可攜版解壓失敗，msiexec 結束碼 ' + $proc.ExitCode) }
    $found = (Get-ChildItem $cache -Recurse -Filter 'wix.exe' -ErrorAction SilentlyContinue | Select-Object -First 1)
    if (!$found) { throw ('在 ' + $cache + ' 找不到 wix.exe') }
    return $found.FullName
}
$wix = Resolve-Wix $WixPath
Write-Output ('WIX ' + $wix)

function Find-WixExtension([string]$wixExe, [string]$extensionName) {
    $dir = Split-Path -Parent $wixExe
    for ($level = 0; $level -lt 6; $level++) {
        if (!$dir -or !(Test-Path -LiteralPath $dir)) { break }
        $hit = Get-ChildItem -LiteralPath $dir -Recurse -Depth 6 -Filter ($extensionName + '.wixext.dll') -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($hit) { return $hit.FullName }
        $parent = Split-Path -Parent $dir
        if ($parent -eq $dir) { break }
        $dir = $parent
    }
    return $null
}

$uiExtension = Find-WixExtension $wix 'WixToolset.UI'
if (!$uiExtension) { throw ('在 WiX 工具鏈中找不到 WixToolset.UI 擴充套件（wix.exe = ' + $wix + '）') }
Write-Output ('WIX_EXT ' + $uiExtension)
$extensionArgs = @('-ext', $uiExtension)

# ProductCode：依「專案 + 版本」推導的固定 GUID。
#   Windows Installer 以 ProductCode 判斷產品身分；WiX 未指定時每個建置都會產生新的
#   隨機 ProductCode，導致同版本重灌時被視為另一個產品而並存。固定後同版本會覆蓋安裝、
#   跨版本則由 MajorUpgrade 正常升級。
function Get-DeterministicGuid([string]$seed) {
    $sha = [Security.Cryptography.SHA1]::Create()
    $bytes = $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($seed))
    $b = New-Object byte[] 16
    [Array]::Copy($bytes, $b, 16)
    $b[7] = ($b[7] -band 0x0F) -bor 0x50
    $b[8] = ($b[8] -band 0x3F) -bor 0x80
    $hex = -join ($b | ForEach-Object { $_.ToString('x2') })
    return $hex.Substring(0, 8) + '-' + $hex.Substring(8, 4) + '-' + $hex.Substring(12, 4) + '-' + $hex.Substring(16, 4) + '-' + $hex.Substring(20, 12)
}
$productCode = Get-DeterministicGuid ('TrendWorkbench|' + $version)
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
$excluded = @('data', 'logs', '安裝檔', '圖', '.git', '.github', 'tests', 'installer', '圖片')
$excludedFiles = @('setup.ps1', '啟動.exe', '卸載.exe', '.gitattributes', '.gitignore', 'FEATURES.md', 'README.md')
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
$payloadArg = $staging.Replace('\', '/')
Write-Output ('WIX_BUILD payload=' + $payloadArg)
$previousPreference = $ErrorActionPreference
$wixExit = 1
try {
    $ErrorActionPreference = 'Continue'
    & $wix build -arch x64 $extensionArgs ('-d') ('PayloadDir=' + $payloadArg) ('-d') ('AppVersion=' + $version) ('-d') ('ProductCode=' + $productCode) '-o' $OutputPath $wxs 2>&1 | ForEach-Object { Write-Output ('WIX_LOG ' + $_) }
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
$hash = (Get-FileHash -LiteralPath $OutputPath -Algorithm SHA256).Hash
Write-Output ('OK ' + $file.FullName)
Write-Output ('VERSION ' + $version)
if ($gitTag) { Write-Output ('GIT ' + $gitLabel + ' (' + $gitBranch + ' @ ' + $gitTag + ')') } else { Write-Output ('GIT ' + $gitLabel + ' (' + $gitBranch + ')') }
Write-Output ('BUILT_AT ' + $builtAt)
Write-Output ('SIZE ' + $file.Length)
Write-Output ('SHA256 ' + $hash)