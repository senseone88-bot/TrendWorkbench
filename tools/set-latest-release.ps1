param(
    [Parameter(Mandatory=$true)][string]$Repo,
    [string]$Tag = '',
    [string[]]$Tags = @(),
    [switch]$DryRun
)
$ErrorActionPreference = 'Stop'

# ── 用途 ─────────────────────────────────────────────────────
# 決定哪一個 GitHub Release 應該被標記成「Latest」。
#
# 背景：gh release create 預設會把「新建的 release」直接標成 Latest，
# 所以補推一個舊版標籤（例如事後補 v3.11.21）時會把最新版擠成舊版，
# 使用者下載到的變成舊程式。這個腳本把 Latest 固定給「版本序最高」的 release：
#   · 發新版 → SET（標記自己）
#   · 補推舊版 → KEEP（保留最高版本為 Latest，並明確把自己降為非 Latest）
#
# 輸出格式（CI 與測試都依這個格式解析）：
#   LATEST_WINNER <tag>
#   LATEST_DECISION SET <tag>
#   LATEST_DECISION KEEP <winner> (tag=<tag>)
#
# -Tags 參數可注入候選清單：此模式完全不連網，供離線測試使用。
# -DryRun 只算不執行 gh release edit。

# ── 版本比較 ─────────────────────────────────────────────────
# 必須用數字比較：字串比較會把 'v3.11.9' 誤判成大於 'v3.11.22'。
function ConvertTo-VersionParts {
    param([string]$Name)
    if (-not $Name) { return $null }
    if ($Name -notmatch '^v(\d+(?:\.\d+)*)$') { return $null }
    $parts = @()
    foreach ($seg in ($Name -replace '^v', '').Split('.')) { $parts += [int]$seg }
    return ,$parts
}

function Compare-VersionParts {
    param($A, $B)
    $n = [Math]::Max($A.Count, $B.Count)
    for ($i = 0; $i -lt $n; $i++) {
        $x = 0
        $y = 0
        if ($i -lt $A.Count) { $x = [int]$A[$i] }
        if ($i -lt $B.Count) { $y = [int]$B[$i] }
        if ($x -lt $y) { return -1 }
        if ($x -gt $y) { return 1 }
    }
    return 0
}

function Select-LatestTag {
    param([string[]]$Candidates)
    $best = ''
    $bestParts = $null
    foreach ($c in $Candidates) {
        $p = ConvertTo-VersionParts $c
        if ($null -eq $p) { continue }
        if ($null -eq $bestParts) { $best = $c; $bestParts = $p; continue }
        if ((Compare-VersionParts $p $bestParts) -gt 0) { $best = $c; $bestParts = $p }
    }
    return $best
}

# ── 取得候選版本 ─────────────────────────────────────────────
if ($Tags.Count -gt 0) {
    # -File 模式下 PowerShell 不會把 'a,b' 拆成陣列元素（整串會當成單一個 tag），
    # 所以這裡再依逗號切一次，讓命令列注入與腳本內部呼叫得到同樣結果。
    $flat = @()
    foreach ($t in $Tags) {
        foreach ($piece in ([string]$t).Split(',')) {
            $piece = $piece.Trim()
            if ($piece) { $flat += $piece }
        }
    }
    $candidates = @($flat)
} else {
    $raw = gh api "repos/$Repo/releases" --paginate --jq '.[] | select(.draft == false and .prerelease == false) | .tag_name' 2>$null
    if ($LASTEXITCODE -ne 0) { throw ('無法讀取 Releases 清單：' + $Repo) }
    $candidates = @($raw | Where-Object { $_ })
}

# ── 選出版本序最高者 ─────────────────────────────────────────
$all = @($candidates)
if ($Tag) {
    if ($null -eq (ConvertTo-VersionParts $Tag)) { throw ('標籤格式不合法：' + $Tag) }
    if ($all -notcontains $Tag) { $all += $Tag }
}
$winner = Select-LatestTag -Candidates $all
if (-not $winner) { throw '沒有可比較的版本標籤。' }

if (-not $Tag) {
    Write-Output ('LATEST_WINNER ' + $winner)
    exit 0
}

# ── 執行 ─────────────────────────────────────────────────────
if ($Tag -eq $winner) {
    if (-not $DryRun) {
        gh release edit $Tag --latest --repo $Repo
        if ($LASTEXITCODE -ne 0) { throw ('設定 Latest 失敗：' + $Tag) }
    }
    Write-Output ('LATEST_DECISION SET ' + $Tag)
    exit 0
}

if (-not $DryRun) {
    gh release edit $Tag --latest=false --repo $Repo
    if ($LASTEXITCODE -ne 0) { throw ('取消 Latest 失敗：' + $Tag) }
}
Write-Output ('LATEST_DECISION KEEP ' + $winner + ' (tag=' + $Tag + ')')
exit 0
