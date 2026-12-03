# Creates a desktop shortcut "Absolute Cinema" that launches the native WebView2 desktop app.
# Marquee.exe finds the project root automatically and starts the Node server hidden if needed.
$desktop = [Environment]::GetFolderPath('Desktop')
$old = Join-Path $desktop 'Marquee.lnk'
if (Test-Path $old) { Remove-Item -LiteralPath $old -Force }
$ws = New-Object -ComObject WScript.Shell
$lnk = $ws.CreateShortcut((Join-Path $desktop 'Absolute Cinema.lnk'))
$app = Split-Path -Parent $PSScriptRoot
$lnk.TargetPath = Join-Path $app 'desktop\bin\Marquee.exe'
$lnk.Arguments = ''
$lnk.WorkingDirectory = $app
$lnk.IconLocation = "$app\tools\marquee.ico"
$lnk.Description = 'Absolute Cinema - desktop app'
$lnk.Save()
