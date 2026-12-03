# Creates a desktop shortcut "Marquee" that launches the Electron desktop app from the project folder.
# It starts electron.exe itself (no npx, no console window); the app runs its own server inside.
$desktop = [Environment]::GetFolderPath('Desktop')
$ws = New-Object -ComObject WScript.Shell
$lnk = $ws.CreateShortcut((Join-Path $desktop 'Marquee.lnk'))
$app = Split-Path -Parent $PSScriptRoot
$lnk.TargetPath = Join-Path $app 'node_modules\electron\dist\electron.exe'
$lnk.Arguments = "`"$app`""
$lnk.WorkingDirectory = $app
$lnk.IconLocation = "$app\tools\marquee.ico"
$lnk.Description = 'Marquee - desktop app'
$lnk.Save()
