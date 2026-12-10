@echo off
rem Launcher for the CUE4Parse AssetExtractor. See docs/PAK-EXTRACTOR.md.
rem Forwards arguments. Exits with obtain steps when the binary is missing.
setlocal
where node >nul 2>&1
if errorlevel 1 (
  echo Node.js 18+ is required to run client\extract_assets.cmd. See docs\PAK-EXTRACTOR.md. 1>&2
  exit /b 1
)
node "%~dp0extract_assets.mjs" %*
exit /b %ERRORLEVEL%
