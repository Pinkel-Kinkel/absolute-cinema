# Installs a JDK 17 and the Android SDK into the user's folder (no admin), for building the APK.
$ErrorActionPreference = 'Stop'
$root = Join-Path $env:USERPROFILE 'android-tools'
New-Item -ItemType Directory -Force $root | Out-Null
$ProgressPreference = 'SilentlyContinue'

if (-not (Test-Path "$root\jdk\bin\java.exe")) {
  Write-Output 'downloading JDK 17'
  Invoke-WebRequest 'https://api.adoptium.net/v3/binary/latest/17/ga/windows/x64/jdk/hotspot/normal/eclipse' -OutFile "$root\jdk.zip"
  Expand-Archive "$root\jdk.zip" "$root\jdk-tmp" -Force
  $inner = Get-ChildItem "$root\jdk-tmp" | Select-Object -First 1
  Move-Item $inner.FullName "$root\jdk"
  Remove-Item -Recurse -Force "$root\jdk-tmp", "$root\jdk.zip"
}
$env:JAVA_HOME = "$root\jdk"
$env:Path = "$root\jdk\bin;" + $env:Path

$sdk = "$root\sdk"
if (-not (Test-Path "$sdk\cmdline-tools\latest\bin\sdkmanager.bat")) {
  Write-Output 'downloading Android command-line tools'
  Invoke-WebRequest 'https://dl.google.com/android/repository/commandlinetools-win-11076708_latest.zip' -OutFile "$root\cmdline.zip"
  Expand-Archive "$root\cmdline.zip" "$root\cmdline-tmp" -Force
  New-Item -ItemType Directory -Force "$sdk\cmdline-tools" | Out-Null
  Move-Item "$root\cmdline-tmp\cmdline-tools" "$sdk\cmdline-tools\latest"
  Remove-Item -Recurse -Force "$root\cmdline-tmp", "$root\cmdline.zip"
}
$env:ANDROID_HOME = $sdk
Write-Output 'accepting licenses and installing SDK packages'
$yes = ('y' + [Environment]::NewLine) * 30
$yes | & "$sdk\cmdline-tools\latest\bin\sdkmanager.bat" --sdk_root=$sdk --licenses | Out-Null
& "$sdk\cmdline-tools\latest\bin\sdkmanager.bat" --sdk_root=$sdk 'platform-tools' 'platforms;android-34' 'build-tools;34.0.0' | Select-Object -Last 3
Write-Output 'DONE'
