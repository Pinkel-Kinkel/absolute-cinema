# Creates a desktop shortcut "Absolute Cinema" that runs the app from the code with Node (no exe):
# starts the server hidden if needed and opens it in its own Chrome window (Edge if no Chrome). For PCs where Smart App Control
# blocks the unsigned installer / desktop exe. Needs `npm run build` first (serves dist/).
$desktop = [Environment]::GetFolderPath('Desktop')
$app = Split-Path -Parent $PSScriptRoot
$node = (Get-Command node -ErrorAction Stop).Source
$ws = New-Object -ComObject WScript.Shell
$lnk = $ws.CreateShortcut((Join-Path $desktop 'Absolute Cinema.lnk'))
# conhost --headless runs node with no console window at all
$lnk.TargetPath = "$env:SystemRoot\System32\conhost.exe"
$lnk.Arguments = "--headless `"$node`" `"$app\tools\start-server.mjs`" --app"
$lnk.WorkingDirectory = $app
$lnk.WindowStyle = 7
$lnk.IconLocation = "$app\tools\absolute-cinema.ico"
$lnk.Description = 'Absolute Cinema (runs from the code)'
$lnk.Save()
