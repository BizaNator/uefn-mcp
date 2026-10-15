@echo off
REM Opt-in weekly digest publish for the HYDRA box. Not created by install.ps1.
REM Weekly Thursday only. Refuses to create a task unless /register is passed.
REM
REM   client\register_digest_refresh_task.cmd /register
REM
REM Remove with:
REM   schtasks /Delete /TN "UEFN-Digest-Refresh" /F
REM   client\remove_scheduled_tasks.cmd
setlocal EnableExtensions
if /I not "%~1"=="/register" (
  echo Refusing to create UEFN-Digest-Refresh without /register.
  echo This task is opt-in and is not part of a default desktop install.
  exit /b 2
)
set "HERE=%~dp0"
set "TR=cmd /c \"\"%HERE%digest_publish.cmd\" publish\""
schtasks /Create /TN "UEFN-Digest-Refresh" /TR %TR% /SC WEEKLY /D THU /ST 06:00 /RL LIMITED /F
if errorlevel 1 (
  echo schtasks returned %ERRORLEVEL% — UEFN-Digest-Refresh was not created
  exit /b 1
)
echo created UEFN-Digest-Refresh WEEKLY Thursday 06:00.
exit /b 0
