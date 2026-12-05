# Quits Deck on Windows: the gateway stops every tool within its grace, then
# exits. The Start menu's "Quit Deck", made by install-shortcut.ps1, runs this.
# Nothing happens when Deck is not running.
param([int]$Port = 8800)
try { $null = Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:$Port/api/shutdown" -TimeoutSec 10 } catch {}
