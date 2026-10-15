@echo off
REM HYDRA digest publish / outbound refresh poll. Loads client\worker.env when present.
REM Nothing listens inbound. Pass publish, poll, poll-once, or collect.
setlocal EnableExtensions
set "HERE=%~dp0"
if exist "%HERE%worker.env" (
  for /f "usebackq eol=# tokens=1,* delims==" %%A in ("%HERE%worker.env") do (
    if not "%%A"=="" set "%%A=%%B"
  )
)
if /I not "%~1"=="collect" if "%DIGEST_PUBLISH_TOKEN%"=="" (
  echo DIGEST_PUBLISH_TOKEN is not set. Fail-closed.
  exit /b 2
)
if "%MCP_ROOT%"=="" set "MCP_ROOT=%HERE%.."
where python >nul 2>&1 && (
  python "%HERE%digest_publish.py" %*
  exit /b %ERRORLEVEL%
)
where py >nul 2>&1 && (
  py -3 "%HERE%digest_publish.py" %*
  exit /b %ERRORLEVEL%
)
echo python not on PATH
exit /b 1
