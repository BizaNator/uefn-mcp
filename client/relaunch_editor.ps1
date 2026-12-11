<#
.SYNOPSIS
  Inspect, launch, or gracefully close the exact UEFN editor with local operator intent.
.DESCRIPTION
  Launch and relaunch set the desktop user's startup project after confirming
  editor exit. Project files and Verse are preserved. Default Action is skip.
  BMON-1293 (owner order 2026-11-16): no operator approval file is required. Each
  operation journals its own single-use intent under %LOCALAPPDATA%\uefn-mcp\lifecycle
  (or UEFN_LIFECYCLE_JOURNAL_DIR); -ApprovalFile is still accepted for compatibility.
  Must run in the active interactive desktop session; SSH seats use launch_editor
  useScheduledTask (an /IT scheduled task into the logged-on session).
  -Force closes a dirty, hung or relay-less editor (graceful close, then kill) and
  skips the recent-human-input guard (-HumanIdleSec, default 60).
  Python project setup must already exist; missing startup/readiness remains a refusal
  or unknown outcome, never a reason to edit the project or close another process.
.PARAMETER NoClearVerse
  Legacy compatibility switch. Verse is always preserved, including when false.
.PARAMETER KillOnly
  Legacy alias for the graceful close action.
#>
[CmdletBinding(SupportsShouldProcess=$true)]
param(
  [Parameter(Mandatory=$true)][string]$ProjectPath,
  [string]$EditorExe='C:\Program Files\Epic Games\Fortnite\FortniteGame\Binaries\Win64\UnrealEditorFortnite-Win64-Shipping.exe',
  [string]$Action='skip',
  [string]$ApprovalFile,
  [string]$OperationId=([guid]::NewGuid().ToString('D')),
  [int]$TimeoutSec=300,[int]$RelayPort=8765,[int]$VersePort=1962,
  [switch]$NoClearVerse,[switch]$KillOnly,[switch]$UseScheduledTask,[string]$TaskUser,[string]$EpicMcpUrl,
  [switch]$Force,[int]$HumanIdleSec=-1,[switch]$SaveBeforeClose,[switch]$AllowSavedHungClose,[switch]$DesktopUpdateRecovery,[switch]$SecondDesktopSaveFailure,[string]$DesktopUpdateAttempt,[string]$DesktopUpdateVersion,[int]$ExpectedEditorPid,[string]$ExpectedStartFileTime
)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'editor-lifecycle.ps1')
if ($KillOnly) { $Action='close' }
$result=Invoke-EditorLifecycle -ProjectPath $ProjectPath -EditorExe $EditorExe -Action $Action -ApprovalFile $ApprovalFile -OperationId $OperationId -TimeoutSec $TimeoutSec -RelayPort $RelayPort -VersePort $VersePort -WhatIfOnly:$WhatIfPreference -UseScheduledTask:$UseScheduledTask -EpicMcpUrl $EpicMcpUrl -Force:$Force -HumanIdleSec $HumanIdleSec -SaveBeforeClose:$SaveBeforeClose -AllowSavedHungClose:$AllowSavedHungClose -DesktopUpdateRecovery:$DesktopUpdateRecovery -SecondDesktopSaveFailure:$SecondDesktopSaveFailure -DesktopUpdateAttempt $DesktopUpdateAttempt -DesktopUpdateVersion $DesktopUpdateVersion -ExpectedEditorPid $ExpectedEditorPid -ExpectedStartFileTime $ExpectedStartFileTime
Write-Output ('UEFN_LIFECYCLE_RESULT='+($result|ConvertTo-Json -Depth 6 -Compress))
if ($result.ok -or $result.status -eq 'read_only_no_effects') { exit 0 }
exit 1
