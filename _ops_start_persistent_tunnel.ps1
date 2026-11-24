# Start Cloudflare Quick Tunnel detached from Cursor terminals.
# Survives IDE terminal closure for the current Windows login session.
# Does NOT expose Fabric ports — only Vite :8080 (/api proxied locally).

$ErrorActionPreference = "Stop"
$root = "C:\Users\hp\Desktop\SIJIL-merge-clean"
$cloudflared = "C:\Program Files (x86)\cloudflared\cloudflared.exe"
if (-not (Test-Path $cloudflared)) {
  $cmd = Get-Command cloudflared -ErrorAction SilentlyContinue
  if ($cmd) { $cloudflared = $cmd.Source } else { throw "cloudflared not installed" }
}

$stateDir = Join-Path $env:LOCALAPPDATA "sijil-tunnel"
New-Item -ItemType Directory -Force -Path $stateDir | Out-Null
$log = Join-Path $stateDir "cloudflared.log"
$urlFile = Join-Path $stateDir "public-url.txt"
$pidFile = Join-Path $stateDir "cloudflared.pid"

# Local prerequisites
foreach ($check in @(
  @{ Name = "frontend"; Uri = "http://127.0.0.1:8080/" },
  @{ Name = "backend"; Uri = "http://127.0.0.1:5000/api/health" }
)) {
  try {
    $null = Invoke-WebRequest -Uri $check.Uri -UseBasicParsing -TimeoutSec 5
    Write-Host "OK $($check.Name)"
  } catch {
    throw "$($check.Name) not reachable at $($check.Uri). Keep Vite and WSL backend running."
  }
}

# Stop previous cloudflared instances we own for this demo
Get-Process cloudflared -ErrorAction SilentlyContinue | ForEach-Object {
  Write-Host "Stopping cloudflared pid=$($_.Id)"
  Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue
}
Start-Sleep -Seconds 2
if (Test-Path $log) { Remove-Item $log -Force }
if (Test-Path $urlFile) { Remove-Item $urlFile -Force }

$args = @(
  "tunnel",
  "--url", "http://127.0.0.1:8080",
  "--logfile", $log,
  "--loglevel", "info"
)

# Detached: new process group, hidden window — not a child of this PowerShell/Cursor shell.
$proc = Start-Process -FilePath $cloudflared -ArgumentList $args -WindowStyle Hidden -PassThru
$proc.Id | Set-Content -Path $pidFile -Encoding ascii
Write-Host "started detached cloudflared pid=$($proc.Id)"
Write-Host "log=$log"

$publicUrl = $null
for ($i = 0; $i -lt 60; $i++) {
  Start-Sleep -Seconds 1
  if (-not (Get-Process -Id $proc.Id -ErrorAction SilentlyContinue)) {
    throw "cloudflared exited early; see $log"
  }
  if (Test-Path $log) {
    $text = Get-Content -Path $log -Raw -ErrorAction SilentlyContinue
    if ($text -match "https://[a-zA-Z0-9-]+\.trycloudflare\.com") {
      $publicUrl = $Matches[0]
      break
    }
  }
}
if (-not $publicUrl) { throw "Timed out waiting for trycloudflare URL. See $log" }

$publicUrl | Set-Content -Path $urlFile -Encoding ascii
Write-Host "PUBLIC_URL=$publicUrl"

# Update backend FRONTEND_URL + CORS via WSL helper (LF-safe)
$wslUrl = $publicUrl
wsl -d Ubuntu -- bash /mnt/c/Users/hp/Desktop/SIJIL-merge-clean/_ops_set_public_frontend_url.sh $wslUrl

Write-Host "Restarting backend keeper so FRONTEND_URL applies..."
Start-Process -FilePath "wsl.exe" -ArgumentList @("-d","Ubuntu","--","bash","/mnt/c/Users/hp/Desktop/SIJIL-merge-clean/_ops_restart_backend_keeper.sh") -WindowStyle Hidden

# Wait for backend health again
for ($i = 0; $i -lt 90; $i++) {
  Start-Sleep -Seconds 2
  try {
    $h = Invoke-WebRequest -Uri "http://127.0.0.1:5000/api/health" -UseBasicParsing -TimeoutSec 3
    if ($h.StatusCode -eq 200) { Write-Host "backend_up"; break }
  } catch { }
}
if ($i -ge 89) { Write-Host "WARN backend still starting; tunnel URL is ready" }

# Verify public endpoints
$front = Invoke-WebRequest -Uri "$publicUrl/" -UseBasicParsing -TimeoutSec 30
$api = Invoke-WebRequest -Uri "$publicUrl/api/health" -UseBasicParsing -TimeoutSec 30
Write-Host "public_front=$($front.StatusCode)"
Write-Host "public_api=$($api.StatusCode) $($api.Content)"
Write-Host "SUPABASE_REDIRECT=$publicUrl/**"
Write-Host "DONE"
