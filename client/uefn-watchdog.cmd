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

set "LOG=@@WATCHDOG_LOG@@"
set "PROC=UnrealEditorFortnite-Win64-Shipping.exe"
set "PROJ=@@PROJECT_FILE@@"
set "EXE=@@EDITOR_EXE@@"

tasklist /fi "imagename eq %PROC%" 2>nul | find /i "UnrealEditorFortnite" >nul
set PROC_UP=%errorlevel%
netstat -an | findstr "127.0.0.1:1962" | findstr LISTENING >nul
set PORT_UP=%errorlevel%

if "%PROC_UP%"=="0" if "%PORT_UP%"=="0" exit /b 0

echo [%date% %time%] UNHEALTHY proc=%PROC_UP% port=%PORT_UP% — recovering >> "%LOG%"
taskkill /F /IM %PROC% >nul 2>&1
ping -n 8 127.0.0.1 >nul
start "" "%EXE%" "%PROJ%"
echo [%date% %time%] relaunched (auto-arm via init_unreal if Python-at-startup) >> "%LOG%"
exit /b 0
