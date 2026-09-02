@echo off
REM Thin wrapper for the uefn-mcp client installer. Forwards all args to setup.ps1.
REM
REM Usage (from the repo root or anywhere):
REM   client\install.cmd -ProjectPath A:\BrainDeadPipeline\Projects\PipelineBuild
REM   client\install.cmd -ProjectPath ... -RelayPort 8765 -CuPort 8766 -WhatIf
REM
REM Runs PowerShell with ExecutionPolicy Bypass so no machine policy change is needed.

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup.ps1" %*
exit /b %errorlevel%
