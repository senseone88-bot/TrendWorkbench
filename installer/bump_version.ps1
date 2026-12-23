param(
    [Parameter(Mandatory=$true)][ValidateSet('major','minor','patch')][string]$Part,
    [string]$ProjectRoot = '',
    [switch]$Commit,
    [switch]$Tag,
    [string]$Message = ''
)
$ErrorActionPreference = 'Stop'
if (!$ProjectRoot) { $ProjectRoot = [IO.Path]::GetFullPath((Split-Path -Parent $PSScriptRoot)) }
$ProjectRoot = [IO.Path]::GetFullPath($ProjectRoot).TrimEnd('\')
$infoPath = Join-Path $ProjectRoot 'build-info.json'
$serverPath = Join-Path $ProjectRoot 'server.mjs'
if (!(Test-Path -LiteralPath $infoPath)) { throw ('找不到 build-info.json：' + $infoPath) }
if (!(Test-Path -LiteralPath $serverPath)) { throw ('找不到 server.mjs：' + $serverPath) }

$manifest = [IO.File]::ReadAllText($infoPath, [Text.Encoding]::UTF8) | ConvertFrom-Json
$current = [string]$manifest.version
if ($current -notmatch '^(\d+)\.(\d+)\.(\d+)$') { throw ('build-info.json 版本格式無效：' + $current) }
$major = [int]$Matches[1]; $minor = [int]$Matches[2]; $patch = [int]$Matches[3]
switch ($Part) {
    'major' { $major++; $minor = 0; $patch = 0 }
    'minor' { $minor++; $patch = 0 }
    'patch' { $patch++ }
}
$next = "$major.$minor.$patch"

# 更新 build-info.json（version 保持第一個欄位，其餘欄位原樣保留）
$ordered = [ordered]@{ version = $next }
foreach ($prop in $manifest.PSObject.Properties) {
    if ($prop.Name -ne 'version') { $ordered[$prop.Name] = $prop.Value }
}
[IO.File]::WriteAllText($infoPath, ($ordered | ConvertTo-Json -Compress), (New-Object Text.UTF8Encoding($false)))

# 同步 server.mjs 的 /health version
$server = [IO.File]::ReadAllText($serverPath, [Text.Encoding]::UTF8)
$oldToken = "version:'" + $current + "'"
$newToken = "version:'" + $next + "'"
if ($server.IndexOf($oldToken) -lt 0) { throw ('server.mjs 找不到 /health ' + $oldToken + '，未更新。') }
$server = $server.Replace($oldToken, $newToken)
[IO.File]::WriteAllText($serverPath, $server, (New-Object Text.UTF8Encoding($false)))
Write-Output ('BUMP ' + $current + ' -> ' + $next + ' (' + $Part + ')')

if ($Commit -or $Tag) {
    & git -C $ProjectRoot add -- build-info.json server.mjs
    if ($LASTEXITCODE -ne 0) { throw 'git add 失敗' }
    if (!$Message) { $Message = 'v' + $next + ': 版本遞增（' + $Part + '）' }
    & git -C $ProjectRoot commit -m $Message
    if ($LASTEXITCODE -ne 0) { throw 'git commit 失敗（可能沒有變更）' }
    Write-Output ('COMMIT ' + (& git -C $ProjectRoot rev-parse --short=7 HEAD))
}
if ($Tag) {
    & git -C $ProjectRoot tag ('v' + $next)
    if ($LASTEXITCODE -ne 0) { throw ('git tag 失敗（標籤可能已存在）：v' + $next) }
    Write-Output ('TAG v' + $next)
}
