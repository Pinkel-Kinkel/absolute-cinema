@echo off
rem Double-click to build Marquee.apk onto the Desktop (first run downloads the Android tools, ~3 GB).
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0build-android.ps1"
