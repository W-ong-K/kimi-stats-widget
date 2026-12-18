# Hook fallback for Windows when Node.js is not on PATH.
# Mirrors hooks/sync-desktop.mjs: keeps the desktop renderer patch in sync.
$ErrorActionPreference = 'SilentlyContinue'

$Here = $PSScriptRoot
$PluginRoot = if ($env:KIMI_PLUGIN_ROOT) { $env:KIMI_PLUGIN_ROOT } else { Split-Path -Parent $Here }
$ScriptName = 'kimi-stats-widget.js'
$IconName = 'kimi-stats-widget-icon.svg'
$Tag = '<script src="/' + $ScriptName + '"></script>'
$CacheFile = Join-Path $PluginRoot '.resources-path'
$SourceScript = Join-Path $PluginRoot 'assets\kimi-stats-widget.js'
$SourceIcon = Join-Path $PluginRoot 'assets\icon.svg'

function Test-Resources([string]$dir) {
  if (-not $dir) { return $false }
  if ($dir -match 'desktop-dist[\\/]?$') { return (Test-Path -LiteralPath (Join-Path $dir 'index.html')) }
  return (Test-Path -LiteralPath (Join-Path $dir 'desktop-dist\index.html'))
}

$found = $null

if (Test-Path -LiteralPath $CacheFile) {
  $cached = (Get-Content -LiteralPath $CacheFile -Raw -ErrorAction SilentlyContinue)
  if ($cached) {
    $cached = $cached.Trim()
    if (Test-Resources $cached) { $found = $cached }
  }
}

if (-not $found -and (Test-Resources $env:KIMI_CODE_RESOURCES)) { $found = $env:KIMI_CODE_RESOURCES }

if (-not $found) {
  $proc = Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -like 'Kimi Code*' } | Select-Object -First 1
  if ($proc -and $proc.Path) {
    $cand = Join-Path (Split-Path -Parent $proc.Path) 'resources'
    if (Test-Resources $cand) { $found = $cand }
  }
}

if (-not $found) {
  $cands = @()
  if ($env:LOCALAPPDATA) { $cands += (Join-Path $env:LOCALAPPDATA 'Programs\Kimi Code\resources') }
  if ($env:APPDATA) { $cands += (Join-Path $env:APPDATA 'Kimi Code\resources') }
  $cands += 'C:\Program Files\Kimi Code\resources'
  $cands += 'C:\Program Files (x86)\Kimi Code\resources'
  foreach ($c in $cands) {
    if (Test-Resources $c) { $found = $c; break }
  }
}

if (-not $found) { exit 0 }

if ($found -match 'desktop-dist[\\/]?$') { $distDir = $found.TrimEnd('\', '/') } else { $distDir = Join-Path $found 'desktop-dist' }

try {
  [System.IO.File]::WriteAllText($CacheFile, $found, (New-Object System.Text.UTF8Encoding($false)))
} catch {}

if (-not (Test-Path -LiteralPath $SourceScript)) { exit 0 }

try {
  $targetScript = Join-Path $distDir $ScriptName
  $needScript = $true
  if (Test-Path -LiteralPath $targetScript) {
    $needScript = ((Get-FileHash -LiteralPath $targetScript -Algorithm SHA256).Hash -ne (Get-FileHash -LiteralPath $SourceScript -Algorithm SHA256).Hash)
  }
  if ($needScript) { Copy-Item -LiteralPath $SourceScript -Destination $targetScript -Force }

  if (Test-Path -LiteralPath $SourceIcon) {
    $targetIcon = Join-Path $distDir $IconName
    $needIcon = $true
    if (Test-Path -LiteralPath $targetIcon) {
      $needIcon = ((Get-FileHash -LiteralPath $targetIcon -Algorithm SHA256).Hash -ne (Get-FileHash -LiteralPath $SourceIcon -Algorithm SHA256).Hash)
    }
    if ($needIcon) { Copy-Item -LiteralPath $SourceIcon -Destination $targetIcon -Force }
  }

  $indexFile = Join-Path $distDir 'index.html'
  $html = [System.IO.File]::ReadAllText($indexFile)
  if (($html.IndexOf($Tag) -lt 0) -and ($html.IndexOf('</head>') -ge 0)) {
    $backupFile = Join-Path $distDir 'index.html.kmc-backup'
    if (-not (Test-Path -LiteralPath $backupFile)) {
      [System.IO.File]::WriteAllText($backupFile, $html, (New-Object System.Text.UTF8Encoding($false)))
    }
    $opts = [System.Text.RegularExpressions.RegexOptions]::IgnoreCase
    $cleaned = [regex]::Replace($html, '\s*<script[^>]*kimi-stats-widget\.js[^>]*></script>', "`n", $opts)
    $patched = [regex]::Replace($cleaned, '<head(\s[^>]*)?>', { param($m) $m.Value + "`n    " + $Tag }, $opts)
    [System.IO.File]::WriteAllText($indexFile, $patched, (New-Object System.Text.UTF8Encoding($false)))
  }
} catch {}

exit 0
