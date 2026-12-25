param(
    [Parameter(Mandatory=$true)][string]$Msi,
    [Parameter(Mandatory=$true)][string]$ServicePid,
    [Parameter(Mandatory=$true)][string]$ResultFile,
    [string]$Relaunch = ''
)
$ErrorActionPreference = 'Stop'

# ── 為什麼需要這個輔助程式 ───────────────────────────────────
# 升級是「先關服務、再覆蓋程式檔案」。但 node.exe 還在執行時，
# Windows Installer 無法覆蓋 runtime\node.exe，會以「檔案正在使用」失敗。
# 所以由這個腳本（powershell.exe 是系統程式，不在安裝包內、不受升級影響）
# 等本機服務的行程結束後，再執行 msiexec。

# ── 一、等本機服務結束 ───────────────────────────────────────
$deadline = (Get-Date).AddSeconds(90)
while ((Get-Date) -lt $deadline) {
    $proc = Get-Process -Id ([int]$ServicePid) -ErrorAction SilentlyContinue
    if (-not $proc) { break }
    Start-Sleep -Milliseconds 500
}

# ── 二、靜默安裝 ─────────────────────────────────────────────
# 每使用者安裝（Scope=perUser），不需系統管理員權限；/qn 不跳任何畫面。
$logFile = [IO.Path]::ChangeExtension($ResultFile, '.install.log')
$exitCode = -1
try {
    $proc = Start-Process -FilePath 'msiexec.exe' -ArgumentList @(
        '/i', ('"' + $Msi + '"'),
        '/qn',
        '/norestart',
        '/l*v', ('"' + $logFile + '"')
    ) -Wait -PassThru -WindowStyle Hidden
    $exitCode = $proc.ExitCode
} catch {
    $exitCode = -1
}

# ── 三、記錄結果（下次程式啟動時由前端讀取） ─────────────────
$result = [ordered]@{
    ok         = ($exitCode -eq 0)
    exitCode   = $exitCode
    msi        = $Msi
    logFile    = $logFile
    finishedAt = (Get-Date).ToString('o')
}
[IO.File]::WriteAllText($ResultFile, ($result | ConvertTo-Json -Compress), (New-Object Text.UTF8Encoding($false)))

# ── 四、成功就自動重新啟動（使用者不必手動再開） ───────────────
if ($exitCode -eq 0 -and $Relaunch -and (Test-Path -LiteralPath $Relaunch)) {
    Start-Sleep -Seconds 2
    Start-Process -FilePath 'cmd.exe' -ArgumentList @('/c', ('"' + $Relaunch + '"')) -WindowStyle Hidden
}
