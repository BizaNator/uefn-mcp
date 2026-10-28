<#
.SYNOPSIS
  Inspect, launch, or gracefully close the exact UEFN editor with local operator intent.
.DESCRIPTION
  No project files, Verse, or editor settings are changed. Default Action is skip.
  Effects require a fresh operator-provisioned approval file protected by local OS ACLs;
  it is a local intent record, not independent authentication. Approval consumption is
  permanent, including uncertain outcomes. No automatic repeat or desktop-task fallback.
  Run effects from an owner-opened PowerShell window in the active Windows desktop.
  Python project setup must already exist; missing startup/readiness remains a refusal
  or unknown outcome, never a reason to edit the project or close another process.
.PARAMETER NoClearVerse
  Legacy compatibility switch. Verse is always preserved, including when false.
.PARAMETER KillOnly
  Legacy alias for the approval-gated graceful close action.
#>
[CmdletBinding(SupportsShouldProcess=$true)]
param(
  [Parameter(Mandatory=$true)][string]$ProjectPath,
  [string]$EditorExe='C:\Program Files\Epic Games\Fortnite\FortniteGame\Binaries\Win64\UnrealEditorFortnite-Win64-Shipping.exe',
  [string]$Action='skip',
  [string]$ApprovalFile,
  [string]$OperationId=([guid]::NewGuid().ToString('D')),
  [int]$TimeoutSec=300,[int]$RelayPort=8765,[int]$VersePort=1962,
  [switch]$NoClearVerse,[switch]$KillOnly,[switch]$UseScheduledTask,[string]$TaskUser,[string]$EpicMcpUrl
)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'editor-lifecycle.ps1')
if ($KillOnly) { $Action='close' }
$result=Invoke-EditorLifecycle -ProjectPath $ProjectPath -EditorExe $EditorExe -Action $Action -ApprovalFile $ApprovalFile -OperationId $OperationId -TimeoutSec $TimeoutSec -RelayPort $RelayPort -VersePort $VersePort -WhatIfOnly:$WhatIfPreference -UseScheduledTask:$UseScheduledTask -EpicMcpUrl $EpicMcpUrl
Write-Output ('UEFN_LIFECYCLE_RESULT='+($result|ConvertTo-Json -Depth 6 -Compress))
if ($result.ok -or $result.status -eq 'read_only_no_effects') { exit 0 }
exit 1
