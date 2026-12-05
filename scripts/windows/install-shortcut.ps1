# Makes Deck's Start menu shortcuts on Windows: "Deck" starts the gateway if it
# is not running and opens Deck; "Quit Deck" stops every tool, then the
# gateway. Run it again after moving the checkout.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$menu = [Environment]::GetFolderPath('Programs')
$powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$shell = New-Object -ComObject WScript.Shell
foreach ($s in @(@{ Name = 'Deck'; Script = 'deck.ps1' }, @{ Name = 'Quit Deck'; Script = 'quit-deck.ps1' })) {
  $lnk = $shell.CreateShortcut((Join-Path $menu "$($s.Name).lnk"))
  $lnk.TargetPath = $powershell
  $lnk.Arguments = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "{0}"' -f (Join-Path $PSScriptRoot $s.Script)
  $lnk.WorkingDirectory = $root
  $lnk.IconLocation = '{0},0' -f (Join-Path $root 'src-tauri\icons\icon.ico')
  $lnk.WindowStyle = 7  # minimized, so no window flashes before PowerShell hides it
  $lnk.Save()
  "Made $($lnk.FullName)"
}
