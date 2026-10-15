@echo off
REM VISL-440: delete known uefn-mcp scheduled tasks if they exist.
REM Safe to re-run. Does not touch worker.env or run_worker.cmd.
REM
REM Known names:
REM   UEFN-Compile-Worker            (provision_worker.cmd ONSTART — opt-in)
REM   UEFN-Compile-Worker-Watchdog   (provision_worker.cmd every 5 min — opt-in)
REM   UEFN-Watchdog                  (setup.ps1 every 3 min — opt-in)
REM   UEFN-MCP-Update                (install.ps1 daily — opt-in VISL-444, never ONSTART)
REM   UEFN-Digest-Refresh            (register_digest_refresh_task.cmd weekly Thursday — opt-in, never ONSTART)
setlocal EnableExtensions
set "FAILED=0"

call :drop "UEFN-Compile-Worker"
call :drop "UEFN-Compile-Worker-Watchdog"
call :drop "UEFN-Watchdog"
call :drop "UEFN-MCP-Update"
call :drop "UEFN-Digest-Refresh"

if "%FAILED%"=="0" (
  echo done. no remaining known uefn-mcp scheduled tasks, or all deletes succeeded.
  exit /b 0
)
echo one or more deletes failed — see WARN lines above.
exit /b 1

:drop
schtasks /Query /TN "%~1" >nul 2>&1
if errorlevel 1 (
  echo skip  %~1  ^(not present^)
  goto :eof
)
schtasks /Delete /TN "%~1" /F
if errorlevel 1 (
  echo WARN  could not delete %~1
  set "FAILED=1"
) else (
  echo deleted %~1
)
goto :eof
