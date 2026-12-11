# Validate the same-profile Desktop process and its exact bundled child; no host writes.
param([int]$DesktopChild,[int]$DesktopApp,[string]$DesktopExecutable)
$ErrorActionPreference='Stop'
if ($DesktopChild -le 0 -or $DesktopApp -le 0 -or $DesktopExecutable -notmatch '^[A-Za-z]:[\\/]' -or
    [IO.Path]::GetFileName($DesktopExecutable) -ine 'uefnmcp-desktop.exe') { exit 1 }
. (Join-Path $PSScriptRoot 'editor-lifecycle.ps1')
$profile=Get-LifecycleProcessToken $PID
if ($profile.SessionId -le 0) { exit 1 }
$app=Get-CimInstance Win32_Process -Filter "ProcessId=$DesktopApp" -OperationTimeoutSec 2
$child=Get-CimInstance Win32_Process -Filter "ProcessId=$DesktopChild" -OperationTimeoutSec 2
$root=[IO.Path]::GetDirectoryName($DesktopExecutable)
$expectedNode=Join-Path $root 'resources\node\node.exe'
$expectedLauncher=Join-Path $root 'resources\client\scripts\desktop-presence.mjs'
$nodePattern=[regex]::Escape($expectedNode)
$scriptPattern=[regex]::Escape($expectedLauncher)
$exactCommand='^\s*(?:"'+$nodePattern+'"|'+$nodePattern+')\s+(?:"'+$scriptPattern+'"|'+$scriptPattern+')\s*$'
if (-not $app -or -not $child -or $app.ExecutablePath -ine $DesktopExecutable -or
    $child.ParentProcessId -ne $DesktopApp -or $child.ExecutablePath -ine $expectedNode -or
    $child.CommandLine -inotmatch $exactCommand) { exit 1 }
foreach ($entry in @($app,$child)) {
  $credential=Get-LifecycleProcessToken $entry.ProcessId
  if ($credential.UserSid -cne $profile.UserSid -or $credential.SessionId -ne $profile.SessionId -or
      $credential.IntegrityLevel -gt $profile.IntegrityLevel) { exit 1 }
  $fresh=Get-CimInstance Win32_Process -Filter "ProcessId=$($entry.ProcessId)" -OperationTimeoutSec 2
  if (-not $fresh -or $fresh.CreationDate -ne $entry.CreationDate -or $fresh.ExecutablePath -ine $entry.ExecutablePath) { exit 1 }
}
Write-Output 'verified'
