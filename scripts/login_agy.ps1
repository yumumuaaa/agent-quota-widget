# Log in one Antigravity CLI account into its own profile folder.
# Usage: powershell -ExecutionPolicy Bypass -File scripts\login_agy.ps1 1   (1/2/3 = account number)
param([int]$n = 1)
$root = if ($env:AGENT_PROFILES_DIR) { $env:AGENT_PROFILES_DIR } else { Join-Path $env:USERPROFILE ".agent_profiles" }
$dir = Join-Path $root "agy$n"
New-Item -ItemType Directory -Force $dir | Out-Null
$agy = Get-ChildItem (Join-Path $env:LOCALAPPDATA "Microsoft\WinGet\Packages") -Directory -Filter "Google.AntigravityCLI*" -ErrorAction SilentlyContinue |
  ForEach-Object { Join-Path $_.FullName "agy.exe" } | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $agy) { $agy = "agy" }
$env:USERPROFILE = $dir; $env:HOME = $dir; $env:AGY_CLI_FORCE_FILE_TOKEN_STORAGE = "1"
Write-Host "Profile $n ($dir): sign in with account $n in the browser, then type /quit or press Ctrl+C."
Set-Location $dir
& $agy
