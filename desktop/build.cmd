@echo off
setlocal
pushd "%~dp0"

set "CSC=C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if not exist "%CSC%" (
  echo Error: .NET Framework 4 csc.exe not found at %CSC%
  popd
  exit /b 1
)
if not exist "bin\Microsoft.Web.WebView2.Core.dll" (
  echo Error: desktop\bin\Microsoft.Web.WebView2.Core.dll is missing.
  popd
  exit /b 1
)
if not exist "bin\Microsoft.Web.WebView2.WinForms.dll" (
  echo Error: desktop\bin\Microsoft.Web.WebView2.WinForms.dll is missing.
  popd
  exit /b 1
)

"%CSC%" /nologo /target:winexe /platform:x64 /win32icon:..\tools\absolute-cinema.ico /r:System.dll /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:bin\Microsoft.Web.WebView2.Core.dll /r:bin\Microsoft.Web.WebView2.WinForms.dll /out:bin\AbsoluteCinema.exe AbsoluteCinema.cs
set "ERR=%ERRORLEVEL%"

if "%ERR%"=="0" (
  echo Built desktop\bin\AbsoluteCinema.exe
)
popd
exit /b %ERR%
