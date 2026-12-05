# Alice Recap — Windows One-Click Local PC Worker Launcher
$ErrorActionPreference = "Stop"

Write-Host "=== Alice Recap Local PC Worker ===" -ForegroundColor Cyan

foreach ($cmd in @("node", "pnpm", "yt-dlp", "ffmpeg")) {
  if (Get-Command $cmd -ErrorAction SilentlyContinue) {
    Write-Host "[OK] $cmd found on PATH" -ForegroundColor Green
  } else {
    Write-Host "[WARN] $cmd not found on PATH" -ForegroundColor Yellow
  }
}

$lanIp = (Get-NetIPAddress -AddressFamily IPv4 -InterfaceAlias "Wi-Fi*","Ethernet*" -ErrorAction SilentlyContinue |
  Where-Object { $_.IPAddress -notlike "169.254.*" -and $_.IPAddress -ne "127.0.0.1" } |
  Select-Object -First 1 -ExpandProperty IPAddress)

if (-not $lanIp) { $lanIp = "localhost" }

Write-Host ""
Write-Host "Local URL : http://localhost:3000" -ForegroundColor White
Write-Host "LAN URL   : http://${lanIp}:3000" -ForegroundColor White
Write-Host "Cloudflare Tunnel (optional for mobile/cloud):" -ForegroundColor Gray
Write-Host "  cloudflared tunnel --url http://localhost:3000" -ForegroundColor DarkCyan
Write-Host ""

pnpm --filter @alice/web dev
