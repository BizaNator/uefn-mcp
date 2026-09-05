@echo off
REM Thin wrapper for the uefn-mcp workstation bootstrap (install.ps1).
REM
REM One-liner (no clone-by-hand). Script is public; checkout is private:
REM   gh auth login
REM   irm https://uefnmcp.com/install.ps1 | iex
REM
REM From a checkout:
REM   install.cmd
REM   install.cmd -ProjectPath C:\GameDev\UEFN\MyIsland
REM
REM Project arming only (already cloned) is still client\install.cmd / client\setup.ps1.

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" %*
exit /b %errorlevel%
