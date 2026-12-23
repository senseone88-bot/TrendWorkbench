param(
    [switch]$NoWindow,
    [switch]$CheckOnly
)

$ErrorActionPreference = 'Stop'
$appDirectory = [IO.Path]::GetFullPath($PSScriptRoot)
$nodePath = Join-Path $appDirectory 'runtime\node.exe'
$serverPath = Join-Path $appDirectory 'server.mjs'
$entryPath = Join-Path $appDirectory 'public\index.html'
$manifestPath = Join-Path $appDirectory 'build-info.json'
$logDirectory = Join-Path $appDirectory 'logs'
$launchMutex = $null
$ownsMutex = $false
$startedProcess = $null

function Get-LocalHealth {
    $response = $null
    $reader = $null
    try {
        $request = [Net.HttpWebRequest]::Create($appUrl + 'health')
        $request.Proxy = $null
        $request.AllowAutoRedirect = $false
        $request.Timeout = 1500
        $request.ReadWriteTimeout = 1500
        $response = $request.GetResponse()
        if ([int]$response.StatusCode -ne 200) { return $null }
        $reader = New-Object IO.StreamReader($response.GetResponseStream())
        $buffer = New-Object char[] 4096
        $length = $reader.ReadBlock($buffer, 0, $buffer.Length)
        if ($length -eq $buffer.Length) { return $null }
        $body = New-Object string($buffer, 0, $length)
        return ($body | ConvertFrom-Json)
    }
    catch { return $null }
    finally {
        if ($null -ne $reader) { $reader.Dispose() }
        if ($null -ne $response) { $response.Dispose() }
    }
}

function Test-LocalPortInUse {
    return @([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() | Where-Object { $_.Port -eq $serverPort }).Count -gt 0
}

function Initialize-ArgumentParser {
    if ('TrendWorkbenchNativeArgs' -as [type]) { return }
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class TrendWorkbenchNativeArgs {
    [DllImport("shell32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    private static extern IntPtr CommandLineToArgvW(string commandLine, out int count);
    [DllImport("kernel32.dll")]
    private static extern IntPtr LocalFree(IntPtr pointer);
    public static string[] Split(string commandLine) {
        int count;
        IntPtr result = CommandLineToArgvW(commandLine, out count);
        if (result == IntPtr.Zero) throw new InvalidOperationException("Cannot parse process command line.");
        try {
            string[] args = new string[count];
            for (int i=0; i<count; i++) args[i] = Marshal.PtrToStringUni(Marshal.ReadIntPtr(result, i*IntPtr.Size));
            return args;
        } finally { LocalFree(result); }
    }
}
'@
}

function Get-VerifiedServerProcess([int]$serverPid) {
    if ($serverPid -le 0) { return $null }
    $process = Get-CimInstance Win32_Process -Filter ('ProcessId = ' + $serverPid) -ErrorAction SilentlyContinue
    if ($null -eq $process -or [string]::IsNullOrWhiteSpace($process.ExecutablePath) -or [string]::IsNullOrWhiteSpace($process.CommandLine)) { return $null }
    if (![string]::Equals([IO.Path]::GetFullPath($process.ExecutablePath), $nodePath, [StringComparison]::OrdinalIgnoreCase)) { return $null }
    $arguments = [TrendWorkbenchNativeArgs]::Split($process.CommandLine)
    if ($arguments.Length -ne 4 -or $arguments[2] -ne '--port' -or $arguments[3] -ne [string]$serverPort) { return $null }
    if (![IO.Path]::IsPathRooted($arguments[1])) { return $null }
    if (![string]::Equals([IO.Path]::GetFullPath($arguments[1]), $serverPath, [StringComparison]::OrdinalIgnoreCase)) { return $null }
    return $process
}

function Test-WorkbenchIdentity($health) {
    if ($null -eq $health -or $health.app -ne 'trend-workbench' -or [string]::IsNullOrWhiteSpace($health.version)) { return $false }
    $healthPid = 0
    if (![int]::TryParse([string]$health.pid, [ref]$healthPid)) { return $false }
    if ($null -eq (Get-VerifiedServerProcess $healthPid)) { return $false }
    $listener = Get-NetTCPConnection -State Listen -LocalAddress '127.0.0.1' -LocalPort $serverPort -OwningProcess $healthPid -ErrorAction SilentlyContinue
    return $null -ne $listener
}

function Test-WorkbenchHealth($health) {
    return $null -ne $health -and $health.buildId -ceq $expectedBuild -and (Test-WorkbenchIdentity $health)
}

function Restart-PreviousBackend($health) {
    # Browser windows own the UI state. Their EventSource reconnects to this
    # origin after the read-only market service is replaced.
    $previous = Get-Process -Id $health.pid -ErrorAction SilentlyContinue
    if ($null -eq $previous) { return }
    try {
        # Keep the handle to this specific process during the identity checks.
        $null = $previous.Handle
        if ($previous.HasExited) { return }
        if (!(Test-WorkbenchIdentity $health)) {
            if ($previous.HasExited) { return }
            throw '無法核對舊版後台的身份，請稍後重試。'
        }
        Write-LauncherLog ('Replacing verified previous backend PID ' + $previous.Id + ' (' + $health.activeWindows + ' sessions)')
        try { $previous.Kill() } catch {
            if (!$previous.HasExited) { throw }
        }
        if (!$previous.WaitForExit(8000)) { throw '舊版工作台後台未能及時退出，請重試。' }
    }
    finally { $previous.Dispose() }
}

function Write-LauncherLog([string]$message) {
    try {
        [void][IO.Directory]::CreateDirectory($logDirectory)
        $line = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss') + ' ' + $message + [Environment]::NewLine
        [IO.File]::AppendAllText((Join-Path $logDirectory 'launcher.log'), $line, [Text.UTF8Encoding]::new($true))
    } catch { }
}

# 清除舊版 .NET 安裝器留下的巢狀重複目錄（public\public、meme-radar\meme-radar、
# Licenses\Licenses、runtime\runtime）。使用者資料（data、logs）與正式程式檔案一律不動。
function Remove-LegacyNestedDirectories {
    $legacyPaths = @('public\public', 'meme-radar\meme-radar', 'Licenses\Licenses', 'runtime\runtime')
    $removed = 0
    foreach ($legacy in $legacyPaths) {
        $target = Join-Path $appDirectory $legacy
        if (!(Test-Path -LiteralPath $target)) { continue }
        try {
            Remove-Item -LiteralPath $target -Recurse -Force -ErrorAction Stop
            $removed++
            Write-LauncherLog ('Removed legacy nested directory ' + $legacy)
        } catch {
            Write-LauncherLog ('ERROR failed to remove legacy directory ' + $legacy + ': ' + $_.Exception.Message)
        }
    }
    return $removed
}

try {
    $removedLegacy = Remove-LegacyNestedDirectories
    if ($removedLegacy -gt 0) { Write-LauncherLog ('Removed ' + $removedLegacy + ' legacy nested directories') }
    foreach ($requiredPath in @($nodePath, $serverPath, $entryPath, $manifestPath)) {
        if (!(Test-Path -LiteralPath $requiredPath -PathType Leaf)) { throw ('程式檔案缺失：' + $requiredPath + [Environment]::NewLine + '請保留完整的“趨勢交易分析工具”資料夾。') }
    }
    $manifest = Get-Content -LiteralPath $manifestPath -Encoding UTF8 -Raw | ConvertFrom-Json
    $expectedBuild = [string]$manifest.buildId
    $serverPort = [int]$manifest.port
    if ($expectedBuild -cnotmatch '^[0-9a-f]{64}$' -or $serverPort -lt 1024 -or $serverPort -gt 65535) { throw '工作台構建資訊不完整，請重新生成或解壓程式。' }
    $appUrl = 'http://127.0.0.1:' + $serverPort + '/'
    $edgeCandidates = @()
    if (${env:ProgramFiles(x86)}) { $edgeCandidates += Join-Path ${env:ProgramFiles(x86)} 'Microsoft\Edge\Application\msedge.exe' }
    if ($env:ProgramFiles) { $edgeCandidates += Join-Path $env:ProgramFiles 'Microsoft\Edge\Application\msedge.exe' }
    if ($env:LOCALAPPDATA) { $edgeCandidates += Join-Path $env:LOCALAPPDATA 'Microsoft\Edge\Application\msedge.exe' }
    $edgePath = $edgeCandidates | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
    if (!$NoWindow -and !$edgePath) { throw '沒有找到 Microsoft Edge，無法開啟獨立視窗。請先安裝或修復 Windows 自帶的 Edge。' }
    if ($CheckOnly) {
        [pscustomobject]@{ AppDirectory=$appDirectory; Runtime=$nodePath; Server=$serverPath; Browser=$edgePath; URL=$appUrl; BuildId=$expectedBuild }
        exit 0
    }
    Initialize-ArgumentParser
    $launchMutex = New-Object Threading.Mutex($false, ('Local\TrendWorkbenchLocal' + $serverPort))
    try { $ownsMutex = $launchMutex.WaitOne(45000) }
    catch [Threading.AbandonedMutexException] { $ownsMutex = $true }
    if (!$ownsMutex) {
        throw '上一次啟動仍在處理中，請檢視工作台啟動日誌。'
    }
    $health = Get-LocalHealth
    if (!(Test-WorkbenchHealth $health)) {
        if (Test-WorkbenchIdentity $health) {
            Restart-PreviousBackend $health
        }
        if (Test-LocalPortInUse) { throw ('本機埠 ' + $serverPort + ' 已由其他服務使用。請關閉佔用埠的程式後重試。') }
        [void][IO.Directory]::CreateDirectory($logDirectory)
        $serverArguments = '"' + $serverPath + '" --port ' + $serverPort
        $startedProcess = Start-Process -FilePath $nodePath -ArgumentList $serverArguments -WorkingDirectory $appDirectory -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $logDirectory 'server.stdout.log') -RedirectStandardError (Join-Path $logDirectory 'server.stderr.log')
        Write-LauncherLog ('Starting local server PID ' + $startedProcess.Id)
        $deadline = [DateTime]::UtcNow.AddSeconds(40)
        $ready = $false
        do {
            if ($startedProcess.HasExited) { throw ('本機服務已退出，退出碼：' + $startedProcess.ExitCode + '。請檢視 logs\server.stderr.log。') }
            $health = Get-LocalHealth
            if (Test-WorkbenchHealth $health) { $ready = $true; break }
            if ($null -ne $health) { throw '埠返回的服務身份不匹配，未開啟該頁面。' }
            Start-Sleep -Milliseconds 250
        } while ([DateTime]::UtcNow -lt $deadline)
        if (!$ready) { throw '本機服務啟動超過40秒。請檢視 logs 資料夾內的日誌後重試。' }
    }
    Write-LauncherLog ('Local server ready PID ' + $health.pid)
    if ($NoWindow) {
        [pscustomobject]@{ App='trend-workbench'; URL=$appUrl; ServerPid=$health.pid; Reused=($null -eq $startedProcess) }
    } else {
        Start-Process -FilePath $edgePath -ArgumentList ('--app="' + $appUrl + '"') -WindowStyle Normal
    }
}
catch {
    $failureMessage = $_.Exception.Message
    Write-LauncherLog ('ERROR ' + $failureMessage)
    if ($null -ne $startedProcess) {
        try {
            if (!$startedProcess.HasExited) {
                Stop-Process -Id $startedProcess.Id -Force -ErrorAction Stop
                Write-LauncherLog ('Stopped failed-start local server PID ' + $startedProcess.Id)
            }
        } catch {
            Write-LauncherLog ('ERROR cleanup failed for PID ' + $startedProcess.Id + ': ' + $_.Exception.Message)
        }
    }
    if (!$NoWindow -and !$CheckOnly) {
        $displayMessage = $failureMessage + [Environment]::NewLine + [Environment]::NewLine + '日誌位置：' + $logDirectory
        try {
            Add-Type -AssemblyName System.Windows.Forms
            [void][Windows.Forms.MessageBox]::Show($displayMessage, '趨勢交易分析工具啟動失敗', [Windows.Forms.MessageBoxButtons]::OK, [Windows.Forms.MessageBoxIcon]::Error)
        } catch {
            $popupShell = New-Object -ComObject WScript.Shell
            [void]$popupShell.Popup($displayMessage, 0, '趨勢交易分析工具啟動失敗', 16)
        }
    }
    Write-Error $failureMessage -ErrorAction Continue
    exit 1
}
finally {
    if ($ownsMutex -and $null -ne $launchMutex) { $launchMutex.ReleaseMutex() }
    if ($null -ne $launchMutex) { $launchMutex.Dispose() }
}
