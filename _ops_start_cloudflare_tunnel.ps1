# Start a Cloudflare Quick Tunnel to the SIJIL Vite frontend only.
# /api is proxied by Vite to the local backend (Fabric ports stay private on WSL Docker).
#
# Prerequisites:
#   - Frontend: npm run dev on :8080
#   - Backend + Fabric worker: running in WSL on :5000
#   - cloudflared installed (winget install --id Cloudflare.cloudflared)
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File .\_ops_start_cloudflare_tunnel.ps1

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root

function Find-Cloudflared {
  $cmd = Get-Command cloudflared -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  $candidates = @(
    "$env:LOCALAPPDATA\Microsoft\WinGet\Links\cloudflared.exe",
    "$env:ProgramFiles\cloudflared\cloudflared.exe",
    "$env:LOCALAPPDATA\cloudflared\cloudflared.exe"
  )
  foreach ($path in $candidates) {
    if (Test-Path $path) { return $path }
  }
  return $null
}

$cloudflared = Find-Cloudflared
if (-not $cloudflared) {
  Write-Host "Installing Cloudflare cloudflared via winget..."
  winget install --id Cloudflare.cloudflared -e --accept-source-agreements --accept-package-agreements
  $env:Path = [System.Environment]::GetEnvironmentVariable("Path", "Machine") + ";" +
    [System.Environment]::GetEnvironmentVariable("Path", "User")
  $cloudflared = Find-Cloudflared
}
if (-not $cloudflared) {
  throw "cloudflared not found after install. Open a new terminal and re-run this script."
}

Write-Host "cloudflared: $cloudflared"
& $cloudflared --version

# Health checks (do not probe Fabric ports)
try {
  $front = Invoke-WebRequest -Uri "http://127.0.0.1:8080/" -UseBasicParsing -TimeoutSec 5
  Write-Host "frontend :8080 -> $($front.StatusCode)"
} catch {
  throw "Frontend is not reachable on http://127.0.0.1:8080. Start it with npm run dev first."
}
try {
  $api = Invoke-WebRequest -Uri "http://127.0.0.1:5000/api/health" -UseBasicParsing -TimeoutSec 5
  Write-Host "backend  :5000 -> $($api.StatusCode) $($api.Content)"
} catch {
  throw "Backend is not reachable on http://127.0.0.1:5000. Keep the WSL backend keeper running."
}

$log = Join-Path $env:TEMP "sijil-cloudflared.log"
if (Test-Path $log) { Remove-Item $log -Force }

Write-Host ""
Write-Host "Starting Cloudflare Quick Tunnel -> http://127.0.0.1:8080"
Write-Host "Only the web UI is published. API goes through Vite /api proxy."
Write-Host "NOT published: Fabric peers (7050/7051/...), CAs, DB URLs, service-role keys, MSP private keys."
Write-Host "Log: $log"
Write-Host ""

# Protocol vhttp2 helps some Windows/WSL setups; leave protocol default if unsupported.
& $cloudflared tunnel --url http://127.0.0.1:8080 --logfile $log --loglevel info
