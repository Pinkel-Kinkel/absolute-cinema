# Builds Absolute Cinema.apk (Android phones and Android TV) onto the Desktop.
# The first run downloads Java 17 (Adoptium) and the Android SDK (Google) into your user folder (android-tools)
# (about 3 GB, no admin needed) and accepts the Android SDK licences on your behalf.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$root = Join-Path $env:USERPROFILE 'android-tools'
$app = Split-Path -Parent $PSScriptRoot
New-Item -ItemType Directory -Force $root | Out-Null

if (-not (Test-Path "$root\jdk\bin\java.exe")) {
  Write-Host 'Downloading Java 17...'
  Invoke-WebRequest 'https://api.adoptium.net/v3/binary/latest/17/ga/windows/x64/jdk/hotspot/normal/eclipse' -OutFile "$root\jdk.zip"
  Expand-Archive "$root\jdk.zip" "$root\jdk-tmp" -Force
  Move-Item (Get-ChildItem "$root\jdk-tmp" | Select-Object -First 1).FullName "$root\jdk"
  Remove-Item -Recurse -Force "$root\jdk-tmp", "$root\jdk.zip"
}
$env:JAVA_HOME = "$root\jdk"
$env:Path = "$root\jdk\bin;C:\Program Files\nodejs;" + $env:Path

$sdk = "$root\sdk"
if (-not (Test-Path "$sdk\cmdline-tools\latest\bin\sdkmanager.bat")) {
  Write-Host 'Downloading Android command-line tools...'
  Invoke-WebRequest 'https://dl.google.com/android/repository/commandlinetools-win-11076708_latest.zip' -OutFile "$root\cmdline.zip"
  Expand-Archive "$root\cmdline.zip" "$root\cmdline-tmp" -Force
  New-Item -ItemType Directory -Force "$sdk\cmdline-tools" | Out-Null
  Move-Item "$root\cmdline-tmp\cmdline-tools" "$sdk\cmdline-tools\latest"
  Remove-Item -Recurse -Force "$root\cmdline-tmp", "$root\cmdline.zip"
}
$env:ANDROID_HOME = $sdk
$env:ANDROID_SDK_ROOT = $sdk
if (-not (Test-Path "$sdk\platforms\android-34")) {
  Write-Host 'Installing Android SDK packages (accepting the SDK licences)...'
  ('y' + [Environment]::NewLine) * 30 | & "$sdk\cmdline-tools\latest\bin\sdkmanager.bat" --sdk_root=$sdk --licenses | Out-Null
  & "$sdk\cmdline-tools\latest\bin\sdkmanager.bat" --sdk_root=$sdk 'platform-tools' 'platforms;android-34' 'build-tools;34.0.0'
}
Set-Content -Path "$app\android\local.properties" -Value ("sdk.dir=" + ($sdk -replace '\\', '\\\\')) -Encoding ascii

Write-Host 'Building the app...'
Set-Location $app
npx vite build
npx cap sync android
Set-Location "$app\android"
.\gradlew.bat assembleDebug
$apk = "$app\android\app\build\outputs\apk\debug\app-debug.apk"
Copy-Item $apk "$([Environment]::GetFolderPath('Desktop'))\Absolute Cinema.apk" -Force
Write-Host ''
Write-Host 'Done: Absolute Cinema.apk is on the Desktop.' -ForegroundColor Green
Read-Host 'Press Enter to close'
