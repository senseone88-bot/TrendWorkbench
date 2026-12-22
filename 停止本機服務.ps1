param([switch]$Quiet)
$ErrorActionPreference = 'Stop'
$appDirectory = [IO.Path]::GetFullPath($PSScriptRoot)
$nodePath = Join-Path $appDirectory 'runtime\node.exe'
$serverPath = Join-Path $appDirectory 'server.mjs'
$response = $null
$reader = $null
try {
    $request = [Net.HttpWebRequest]::Create('http://127.0.0.1:43137/health')
    $request.Proxy = $null
    $request.AllowAutoRedirect = $false
    $request.Timeout = 2000
    $request.ReadWriteTimeout = 2000
    $response = $request.GetResponse()
    $reader = New-Object IO.StreamReader($response.GetResponseStream())
    $buffer = New-Object char[] 4096
    $length = $reader.ReadBlock($buffer, 0, $buffer.Length)
    if ($length -eq $buffer.Length) { throw '服務身份回應異常，未停止任何程式。' }
    $body = New-Object string($buffer, 0, $length)
    $health = $body | ConvertFrom-Json
    if ($health.app -ne 'trend-workbench' -or [string]::IsNullOrWhiteSpace($health.version)) { throw '埠由其他服務使用，未停止任何程式。' }
    $serverPid = 0
    if (![int]::TryParse([string]$health.pid, [ref]$serverPid) -or $serverPid -le 0) { throw '服務程式資訊無效。' }
    $process = Get-CimInstance Win32_Process -Filter ('ProcessId = ' + $serverPid)
    if ($null -eq $process -or [string]::IsNullOrWhiteSpace($process.ExecutablePath) -or [string]::IsNullOrWhiteSpace($process.CommandLine)) { throw '無法核實服務程式，未停止任何程式。' }
    if (![string]::Equals([IO.Path]::GetFullPath($process.ExecutablePath), $nodePath, [StringComparison]::OrdinalIgnoreCase)) { throw '程式不屬於此工作台，未停止任何程式。' }
    if (!('TrendWorkbenchStopArgs' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class TrendWorkbenchStopArgs {
    [DllImport("shell32.dll", CharSet=CharSet.Unicode, SetLastError=true)] private static extern IntPtr CommandLineToArgvW(string text, out int count);
    [DllImport("kernel32.dll")] private static extern IntPtr LocalFree(IntPtr value);
    public static string[] Split(string text) {
        int count; IntPtr values=CommandLineToArgvW(text,out count);
        if(values==IntPtr.Zero) throw new InvalidOperationException("Cannot parse process arguments.");
        try { string[] args=new string[count]; for(int i=0;i<count;i++) args[i]=Marshal.PtrToStringUni(Marshal.ReadIntPtr(values,i*IntPtr.Size)); return args; }
        finally { LocalFree(values); }
    }
}
'@
    }
    $arguments = [TrendWorkbenchStopArgs]::Split($process.CommandLine)
    if ($arguments.Length -ne 4 -or $arguments[2] -ne '--port' -or $arguments[3] -ne '43137' -or ![IO.Path]::IsPathRooted($arguments[1])) { throw '程式啟動引數不匹配，未停止任何程式。' }
    if (![string]::Equals([IO.Path]::GetFullPath($arguments[1]), $serverPath, [StringComparison]::OrdinalIgnoreCase)) { throw '程式執行的不是此工作台服務，未停止任何程式。' }
    Stop-Process -Id $serverPid -ErrorAction Stop
    Write-Output '趨勢交易分析工具的本機服務已停止。下次雙擊桌面圖示會自動啟動。'
    if (!$Quiet) { Read-Host '按回車關閉' | Out-Null }
}
catch [Net.WebException] {
    Write-Output '本機服務未執行或暫時無法連線，沒有停止任何程式。'
    if (!$Quiet) { Read-Host '按回車關閉' | Out-Null }
}
catch {
    Write-Error $_.Exception.Message -ErrorAction Continue
    if (!$Quiet) { Read-Host '按回車關閉' | Out-Null }
    exit 1
}
finally {
    if ($null -ne $reader) { $reader.Dispose() }
    if ($null -ne $response) { $response.Dispose() }
}
