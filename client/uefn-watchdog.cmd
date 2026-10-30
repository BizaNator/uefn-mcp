@echo off
REM UEFN self-heal watchdog (UEFN-258). Deployed by client\setup.ps1.
REM Recovers if the editor is GONE or the Verse Workflow Server (:1962) is NOT listening.
REM
REM NOTE: :1962 stays LISTENING during compiles (server up, just busy) and even when a modal
REM blocks the game thread (socket stays OS-bound), so this does NOT false-kill a busy editor.
REM
REM AUTH: relaunch relies on cached Epic Launcher creds (dev account signed in). If it lands
REM on a login screen the relaunch is a no-op until the launcher is signed in.
REM
REM PARAMETERIZED BY THE INSTALLER: setup.ps1 rewrites the three @@...@@ tokens below with the
REM real project / exe / log paths for THIS box, so nothing is hardcoded to PipelineBuild.
REM
REM GUARDS (RYUJIN 2026-10-30: ~150 runs/minute after each logon, every one killing and
REM relaunching the editor, wedged the desktop into a hard-reset loop):
REM   * single instance  -- a lock dir (mkdir is atomic); a lock older than LOCK_STALE_S is
REM                         treated as left behind by a reset and taken over.
REM   * boot grace       -- an editor that is running but not yet listening on :1962 is only
REM                         killed after GRACE_STRIKES consecutive unhealthy checks.
REM   * countdown        -- every relaunch waits COUNTDOWN_S with a visible prompt; pressing N
REM                         cancels and snoozes the watchdog for SNOOZE_S.
REM   * relaunch cap     -- at most MAX_RELAUNCHES per CAP_WINDOW_S; past that it logs and
REM                         stands down until the window rolls over.
REM System tools are called by full path, and there is no `find` at all (fleet rule: never
REM find; and a PATH with Git's usr\bin ahead of System32 resolves it to GNU find, which
REM makes a healthy editor read as GONE on every run). Text filtering is findstr only.

set "LOG=@@WATCHDOG_LOG@@"
set "PROC=UnrealEditorFortnite-Win64-Shipping.exe"
set "PROJ=@@PROJECT_FILE@@"
set "EXE=@@EDITOR_EXE@@"
set "SYS=%SystemRoot%\System32"
set "LOCK=%LOG%.lock"
set "STRIKES_FILE=%LOG%.strikes"
set "SNOOZE_FILE=%LOG%.snooze"
set "CAP_FILE=%LOG%.cap"
set GRACE_STRIKES=3
set LOCK_STALE_S=300
set COUNTDOWN_S=20
set SNOOZE_S=1800
set MAX_RELAUNCHES=3
set CAP_WINDOW_S=3600

call :now_s
mkdir "%LOCK%" 2>nul && goto :locked
set LOCK_T=
if exist "%LOCK%\t" set /p LOCK_T=<"%LOCK%\t"
if not defined LOCK_T exit /b 0
call :age %LOCK_T%
if %AGE% LSS %LOCK_STALE_S% exit /b 0
echo [%date% %time%] stale lock (age %AGE%s) -- taking over >> "%LOG%"
:locked
>"%LOCK%\t" echo %NOW_S%

if exist "%SNOOZE_FILE%" (
  set /p SNOOZE_T=<"%SNOOZE_FILE%"
  call :age %%SNOOZE_T%%
  call :snooze_check
  if defined SNOOZED goto :done
)

"%SYS%\tasklist.exe" /fi "imagename eq %PROC%" /nh 2>nul | "%SYS%\findstr.exe" /i /c:"%PROC%" >nul
set PROC_UP=%errorlevel%
"%SYS%\netstat.exe" -an | "%SYS%\findstr.exe" "127.0.0.1:1962" | "%SYS%\findstr.exe" LISTENING >nul
set PORT_UP=%errorlevel%

if "%PROC_UP%"=="0" if "%PORT_UP%"=="0" (
  if exist "%STRIKES_FILE%" del "%STRIKES_FILE%" >nul 2>&1
  goto :done
)

if not "%PROC_UP%"=="0" goto :recover
set STRIKES=0
if exist "%STRIKES_FILE%" set /p STRIKES=<"%STRIKES_FILE%"
set /a STRIKES+=1
if %STRIKES% LSS %GRACE_STRIKES% (
  >"%STRIKES_FILE%" echo %STRIKES%
  echo [%date% %time%] editor up, :1962 not listening -- strike %STRIKES%/%GRACE_STRIKES%, waiting >> "%LOG%"
  goto :done
)

:recover
if exist "%STRIKES_FILE%" del "%STRIKES_FILE%" >nul 2>&1
set CAP_T=%NOW_S%
set CAP_N=0
if exist "%CAP_FILE%" for /f "usebackq tokens=1,2" %%a in ("%CAP_FILE%") do (set CAP_T=%%a& set CAP_N=%%b)
call :age %CAP_T%
if %AGE% GEQ %CAP_WINDOW_S% (set CAP_T=%NOW_S%& set CAP_N=0)
if %CAP_N% GEQ %MAX_RELAUNCHES% (
  echo [%date% %time%] UNHEALTHY proc=%PROC_UP% port=%PORT_UP% -- relaunch cap %MAX_RELAUNCHES%/%CAP_WINDOW_S%s reached, standing down >> "%LOG%"
  goto :done
)

echo [%date% %time%] UNHEALTHY proc=%PROC_UP% port=%PORT_UP% -- %COUNTDOWN_S%s countdown >> "%LOG%"
title UEFN watchdog
echo UEFN is not healthy (editor running: %PROC_UP%==0, Verse server :1962: %PORT_UP%==0).
"%SYS%\choice.exe" /c YN /t %COUNTDOWN_S% /d Y /m "Relaunching UEFN in %COUNTDOWN_S%s. Press N to cancel (snoozes %SNOOZE_S%s), Y to go now"
if errorlevel 2 if not errorlevel 3 (
  >"%SNOOZE_FILE%" echo %NOW_S%
  echo [%date% %time%] relaunch cancelled at the countdown -- snoozed %SNOOZE_S%s >> "%LOG%"
  goto :done
)

set /a CAP_N+=1
>"%CAP_FILE%" echo %CAP_T% %CAP_N%
"%SYS%\taskkill.exe" /F /IM %PROC% >nul 2>&1
"%SYS%\ping.exe" -n 8 127.0.0.1 >nul
start "" "%EXE%" "%PROJ%"
echo [%date% %time%] relaunched %CAP_N%/%MAX_RELAUNCHES% this window (auto-arm via init_unreal if Python-at-startup) >> "%LOG%"

:done
rmdir /s /q "%LOCK%" >nul 2>&1
exit /b 0

:snooze_check
set SNOOZED=
if %AGE% LSS %SNOOZE_S% set SNOOZED=1
if not defined SNOOZED del "%SNOOZE_FILE%" >nul 2>&1
exit /b 0

:now_s
REM seconds since midnight from %time% (H:MM:SS.cc or HH:MM:SS,cc); the 1xx-100 form avoids octal on 08/09
set "T=%time: =0%"
for /f "tokens=1-3 delims=:.," %%a in ("%T%") do set /a NOW_S=(1%%a-100)*3600+(1%%b-100)*60+(1%%c-100)
exit /b 0

:age
REM AGE = seconds since stamp %1 (seconds since midnight); a stamp from before midnight wraps
set /a AGE=NOW_S-%1
if %AGE% LSS 0 set /a AGE+=86400
exit /b 0
