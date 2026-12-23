param(
    [string]$ProjectRoot = '',
    [string]$OutputPath = ''
)
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
if (!$ProjectRoot) { $ProjectRoot = [IO.Path]::GetFullPath((Split-Path -Parent $here)) }
$ProjectRoot = [IO.Path]::GetFullPath($ProjectRoot).TrimEnd('\')
if (!(Test-Path -LiteralPath (Join-Path $ProjectRoot 'build-info.json') -PathType Leaf)) { throw ('找不到專案根目錄：' + $ProjectRoot) }
$manifest = Get-Content -LiteralPath (Join-Path $ProjectRoot 'build-info.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$version = [string]$manifest.version
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw ('build-info.json 版本格式無效：' + $version) }
# Git 版本資訊（專案根目錄為 Git 工作區時取得 commit／branch／tag／dirty）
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
    $OutputPath = Join-Path (Split-Path -Parent $ProjectRoot) ('趨勢交易分析工具-Setup-' + $version + '-git' + $gitLabel + '.exe')
}
$OutputPath = [IO.Path]::GetFullPath($OutputPath)
$outDir = Split-Path -Parent $OutputPath
if (!(Test-Path -LiteralPath $outDir)) { [void][IO.Directory]::CreateDirectory($outDir) }

# 暫存區放在系統 TEMP，避免落在專案內造成自我複製遞迴
$build = Join-Path ([IO.Path]::GetTempPath()) 'TrendWorkbench-build'
$staging = Join-Path $build 'staging'
$payload = Join-Path $build 'payload.zip'
$payloadDat = Join-Path $build 'payload.dat'
$gen = Join-Path $build 'Installer.gen.cs'
$stampedInfo = Join-Path $build 'build-info.json'
if (Test-Path -LiteralPath $build) { Remove-Item -LiteralPath $build -Recurse -Force }
[void][IO.Directory]::CreateDirectory($staging)

$excluded = @('data', 'logs', '安裝檔', '圖', '.git', '.github', 'tests', 'installer', '.gitattributes')
Get-ChildItem -LiteralPath $ProjectRoot -Force | ForEach-Object {
    if ($excluded -notcontains $_.Name.ToLowerInvariant()) {
        Copy-Item -LiteralPath $_.FullName -Destination $staging -Recurse -Force
    }
}

$python = 'F:\AI\MinimaxH3-Video studio\walkingwithai\python.exe'
if (!(Test-Path -LiteralPath $python)) { $python = 'python' }
$packScript = Join-Path $here 'pack_payload.py'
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
[IO.File]::WriteAllText($stampedInfo, ($stamped | ConvertTo-Json -Compress), (New-Object Text.UTF8Encoding($false)))
& $python $packScript $ProjectRoot $payload $stampedInfo | ForEach-Object { Write-Output ('PACK ' + $_) }
if ($LASTEXITCODE -ne 0) { throw ('打包載荷失敗，退出碼：' + $LASTEXITCODE) }
Remove-Item -LiteralPath $staging -Recurse -Force
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Text;
public static class TrendPayloadCodec {
    public static void Obfuscate(string input, string output) {
        byte[] key = Encoding.ASCII.GetBytes("TrendWorkbenchPayload2026");
        using (FileStream inp = File.OpenRead(input))
        using (FileStream outp = File.Create(output)) {
            byte[] buf = new byte[81920];
            int n, offset = 0;
            while ((n = inp.Read(buf, 0, buf.Length)) > 0) {
                for (int i = 0; i < n; i++) buf[i] ^= key[(offset + i) % key.Length];
                offset += n;
                outp.Write(buf, 0, n);
            }
        }
    }
}
'@
[TrendPayloadCodec]::Obfuscate($payload, $payloadDat)
Remove-Item -LiteralPath $payload -Force

$source = Join-Path $here 'Installer.cs'
$text = [IO.File]::ReadAllText($source, [Text.Encoding]::UTF8)
if ($text.IndexOf('__VERSION__') -lt 0) { throw 'Installer.cs 缺少版本佔位符。' }
$asmVersion = $version + '.0'
$infoVersion = $version + '+git.' + $gitLabel
$text = $text.Replace('__VERSION__', $version)
$text = $text.Replace('__ASSEMBLY_VERSION__', $asmVersion)
$text = $text.Replace('__INFORMATIONAL_VERSION__', $infoVersion)
$text = $text.Replace('__GIT_LABEL__', $gitLabel)
$text = $text.Replace('__BUILT_AT__', $builtAt)
[IO.File]::WriteAllText($gen, $text, (New-Object Text.UTF8Encoding($false)))

$csc = ''
$cscCandidates = @(
    'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe',
    'C:\Windows\Microsoft.NET\Framework\v4.0.30319\csc.exe'
)
foreach ($c in $cscCandidates) {
    if (Test-Path -LiteralPath $c) { $csc = $c; break }
}
if (!$csc) {
    # Visual Studio Build Tools 內建的 Roslyn 編譯器（CI runner 備援）
    $roslynPaths = @(
        'C:\Program Files\Microsoft Visual Studio\2022\*\MSBuild\Current\Bin\Roslyn\csc.exe',
        'C:\Program Files (x86)\Microsoft Visual Studio\2022\*\MSBuild\Current\Bin\Roslyn\csc.exe'
    )
    foreach ($rp in $roslynPaths) {
        $hit = Get-ChildItem -Path $rp -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($hit) { $csc = $hit.FullName; break }
    }
}
if (!$csc) { throw '找不到 .NET Framework C# 編譯器。' }
$icon = Join-Path $here 'app.ico'
if (!(Test-Path -LiteralPath $icon)) { $icon = Join-Path (Split-Path -Parent $here) 'launcher\app.ico' }
if (!(Test-Path -LiteralPath $icon)) { throw ('找不到圖示：' + $icon) }

$cscArgs = @(
    '/nologo', '/target:winexe', '/codepage:65001', '/optimize+', '/platform:anycpu',
    ('/win32icon:' + $icon),
    '/r:System.dll', '/r:System.Core.dll', '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', '/r:System.IO.Compression.dll', '/r:Microsoft.CSharp.dll',
    ('/out:' + $OutputPath),
    ('/resource:' + $payloadDat + ',payload.dat'),
    $gen
)
Write-Output ('PAYLOAD_MB ' + [math]::Round((Get-Item -LiteralPath $payloadDat).Length / 1MB, 2))
if (Test-Path -LiteralPath $OutputPath) { Remove-Item -LiteralPath $OutputPath -Force }
$cscOut = & $csc @cscArgs 2>&1
$cscExit = $LASTEXITCODE
if ($cscOut) { $cscOut | ForEach-Object { Write-Output ('CSC ' + $_) } }
Write-Output ('CSC_EXIT ' + $cscExit)
if ($cscExit -ne 0) { throw ('C# 編譯失敗，退出碼：' + $cscExit) }
if (!(Test-Path -LiteralPath $OutputPath)) { throw '編譯器未產生輸出檔案。' }
$file = Get-Item -LiteralPath $OutputPath -Force
Write-Output ('RAW_SIZE ' + $file.Length + ' ATTR ' + $file.Attributes)
if ($file.Length -le 0) { throw '輸出檔案大小為 0，已保留 build 檔案供診斷。' }
if ($file.Length -ge 35000000) { throw ('安裝檔超過 35,000,000 bytes（' + $file.Length + '），可能被系統安全軟體清除。') }
Remove-Item -LiteralPath $payloadDat -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath $gen -Force -ErrorAction SilentlyContinue
# 成功後清除系統 TEMP 內的暫存區（每輪建置約 94MB）；失敗時保留供診斷
Remove-Item -LiteralPath $build -Recurse -Force -ErrorAction SilentlyContinue
$hash = (Get-FileHash -LiteralPath $OutputPath -Algorithm SHA256).Hash
Write-Output ('OK ' + $file.FullName)
Write-Output ('VERSION ' + $version)
if ($gitTag) { Write-Output ('GIT ' + $gitLabel + ' (' + $gitBranch + ' @ ' + $gitTag + ')') } else { Write-Output ('GIT ' + $gitLabel + ' (' + $gitBranch + ')') }
Write-Output ('BUILT_AT ' + $builtAt)
Write-Output ('SIZE ' + $file.Length)
Write-Output ('SHA256 ' + $hash)