# Deck on Windows: starts the gateway when it is not running, then opens Deck
# in an app window of Chrome or Edge (the default browser when neither is
# there). The Start menu's "Deck", made by install-shortcut.ps1, runs this.
#
# The gateway runs hidden, from this checkout, with Ctrl-C handling on: a
# process inherits "ignore Ctrl-C" from whatever started it, and Deck stops a
# tool with a Ctrl-C to the tool's console (lib/core/win.mjs). The jobs that
# run on their own on macOS (vault git, the review queue, CI recovery) stay
# off: DECK_NO_BACKGROUND.
param([int]$Port = 8800)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)

function Test-Deck {
  try { $null = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/version" -TimeoutSec 2; $true } catch { $false }
}

function Start-Gateway {
  $node = Get-Command node.exe -ErrorAction SilentlyContinue
  if (-not $node) { throw 'Deck needs Node.js 22.12 or newer on the PATH.' }
  $data = if ($env:DECK_DATA) { $env:DECK_DATA } else { Join-Path $env:APPDATA 'Deck' }
  $logs = Join-Path $data 'logs'
  New-Item -ItemType Directory -Force -Path $logs | Out-Null
  Add-Type -Namespace DeckLaunch -Name Console -MemberDefinition '[DllImport("kernel32.dll")] public static extern bool SetConsoleCtrlHandler(IntPtr handler, bool add);'
  [void][DeckLaunch.Console]::SetConsoleCtrlHandler([IntPtr]::Zero, $false)
  $env:PORT = "$Port"
  $env:DECK_NO_BACKGROUND = '1'
  $gateway = @{
    FilePath = $node.Source
    ArgumentList = 'server.js'
    WorkingDirectory = $root
    WindowStyle = 'Hidden'
    RedirectStandardOutput = Join-Path $logs 'gateway.log'
    RedirectStandardError = Join-Path $logs 'gateway.err.log'
  }
  Start-Process @gateway
  $deadline = (Get-Date).AddSeconds(20)
  while (-not (Test-Deck)) {
    if ((Get-Date) -gt $deadline) { throw "Deck did not answer on port $Port within 20 seconds. Its log is in $logs." }
    Start-Sleep -Milliseconds 250
  }
}

function Open-Deck {
  $url = "http://localhost:$Port/"
  $candidates = @()
  foreach ($base in @($env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:LOCALAPPDATA)) {
    if ($base) { $candidates += Join-Path $base 'Google\Chrome\Application\chrome.exe' }
  }
  foreach ($base in @(${env:ProgramFiles(x86)}, $env:ProgramFiles)) {
    if ($base) { $candidates += Join-Path $base 'Microsoft\Edge\Application\msedge.exe' }
  }
  $browser = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
  if ($browser) { Start-Process -FilePath $browser -ArgumentList "--app=$url" } else { Start-Process $url }
}

try {
  if (-not (Test-Deck)) { Start-Gateway }
  Open-Deck
} catch {
  # The shortcut runs this hidden, so a failure is shown in a box.
  $null = (New-Object -ComObject WScript.Shell).Popup($_.Exception.Message, 0, 'Deck', 16)
  exit 1
}
