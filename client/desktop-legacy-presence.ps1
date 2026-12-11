# A v1.0.21 archive resident has no cooperative IPC. Use its process handle and local work evidence.
param([int]$Holder,[switch]$DefinitionsOnly)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'editor-lifecycle.ps1')

function Test-LegacyIdle($Rows,[int]$Target,[int]$Session,[string]$Launcher,[string]$Journal) {
  if (-not $Rows -or @($Rows | Where-Object ProcessId -eq $Target).Count -ne 1) { return $false }
  if (@($Rows | Where-Object { $_.SessionId -eq $Session -and $_.Name -match '^(UnrealEditorFortnite.*|p4|lore)\.exe$' }).Count) { return $false }
  $ids=@($Target)
  do {
    $kids=@($Rows | Where-Object { $ids -contains $_.ParentProcessId -and $ids -notcontains $_.ProcessId })
    foreach ($kid in $kids) {
      $tray=Join-Path (Split-Path -Parent $Launcher) 'tray.ps1'
      if ($kid.SessionId -ne $Session -or (
          $kid.Name -ine 'conhost.exe' -and ($kid.Name -ine 'powershell.exe' -or
            $kid.CommandLine -notmatch ('(?:^|\s)-File\s+(?:"'+[regex]::Escape($tray)+'"|'+[regex]::Escape($tray)+')(?=\s|$)')))) { return $false }
      $ids += $kid.ProcessId
    }
  } while ($kids.Count)
  if (Test-Path -LiteralPath $Journal) {
    if ((Get-Item -LiteralPath $Journal).Length -gt 2097152) { return $false }
    $json=Get-Content -Raw -LiteralPath $Journal
    if ($json -notmatch '^\s*\[') { return $false }
    # Windows PowerShell unwraps a singleton array on conversion, so count the outer wrapper explicitly.
    $parsed=('{"rows":'+$json+'}') | ConvertFrom-Json
    $now=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    foreach ($pair in $parsed.rows) {
      if ($pair.Count -ne 2 -or -not $pair[1] -or $pair[1].until -isnot [long]) { return $false }
      $receipt=$pair[1]
      if ($receipt.until -gt $now -and (-not $receipt.terminal -or $receipt.delivery)) { return $false }
    }
  }
  return $true
}

function Get-LegacyPinnedProcess([int]$Id,[string]$Launcher,[int]$Session) {
  $entry=Get-CimInstance Win32_Process -Filter "ProcessId=$Id" -OperationTimeoutSec 2
  if (-not $entry -or $entry.Name -ine 'node.exe' -or $entry.SessionId -ne $Session -or
      -not $entry.ExecutablePath -or $entry.ExecutablePath -notmatch '^[A-Za-z]:[\\/]') { return $null }
  $exe=[regex]::Escape($entry.ExecutablePath)
  $script=[regex]::Escape($Launcher)
  if ($entry.CommandLine -inotmatch ('^\s*(?:"'+$exe+'"|'+$exe+')\s+(?:"'+$script+'"|'+$script+')\s*$')) { return $null }
  return $entry
}

if ($DefinitionsOnly) { return }
if ($Holder -le 0 -or -not $env:LOCALAPPDATA) { exit 1 }
$root=Join-Path $env:LOCALAPPDATA 'uefn-mcp'
$launcher=Join-Path $root 'scripts\presence.mjs'
$lock=Join-Path $root 'presence.lock'
$journal=Join-Path $root 'machine-command-receipts.json'
$capability=Join-Path $root 'desktop-presence-capability.json'
$release=(Get-Content -Raw -LiteralPath (Join-Path $root 'VERSION')).Trim()
if ($release -cnotin @('v1.0.21','1.0.21')) { exit 1 }
if ((Get-Content -Raw -LiteralPath (Join-Path $root 'package.json') | ConvertFrom-Json).version -cne '1.0.21' -or
    -not (Test-Path -LiteralPath $launcher -PathType Leaf) -or (Test-Path -LiteralPath $capability) -or
    (Test-Path -LiteralPath (Join-Path $root '.uefn-mcp-release-lock')) -or
    (Get-FileHash -LiteralPath $launcher).Hash -ine '25273e440bfcee3ec8741a0172f2c17fffbd2db74fc8de8e1f833f36b09c601d' -or
    (Get-FileHash -LiteralPath (Join-Path $root 'src\machine-presence.js')).Hash -ine 'a9ea899546eff7a80f6d1e34ecb456e11410eba83aeea3b6833c608a590b1e81') { exit 1 }

$principal=Get-LifecycleProcessToken $PID
if ($principal.SessionId -le 0) { exit 1 }
$first=Get-LegacyPinnedProcess $Holder $launcher $principal.SessionId
if (-not $first) { exit 1 }
$p=Get-Process -Id $Holder
try {
  $handle=$p.Handle
  $started=$p.StartTime.ToUniversalTime().Ticks
  $owner=Get-LifecycleProcessToken $Holder
  if ($owner.UserSid -cne $principal.UserSid -or $owner.SessionId -ne $principal.SessionId -or
      $owner.IntegrityLevel -gt $principal.IntegrityLevel) { exit 1 }
  foreach ($check in 1,2) {
    if ((Get-Content -Raw -LiteralPath $lock).Trim() -cne "$Holder" -or (Test-Path -LiteralPath $capability) -or
        (Test-Path -LiteralPath (Join-Path $root '.uefn-mcp-release-lock')) -or
        -not (Test-LegacyIdle @(Get-CimInstance Win32_Process -OperationTimeoutSec 2) $Holder $principal.SessionId $launcher $journal)) { exit 1 }
    if ($check -eq 1) { Start-Sleep -Milliseconds 250 }
  }
  $last=Get-LegacyPinnedProcess $Holder $launcher $principal.SessionId
  $p.Refresh()
  if (-not $last -or $p.HasExited -or $p.StartTime.ToUniversalTime().Ticks -ne $started -or
      $last.CreationDate -ne $first.CreationDate -or $last.ExecutablePath -ine $first.ExecutablePath -or
      (Get-Content -Raw -LiteralPath $lock).Trim() -cne "$Holder" -or (Test-Path -LiteralPath $capability)) { exit 1 }
  Initialize-LifecycleInput
  $current=Get-LifecycleProcessToken $Holder
  if ($current.UserSid -cne $owner.UserSid -or $current.SessionId -ne $owner.SessionId -or
      -not (Test-LegacyIdle @(Get-CimInstance Win32_Process -OperationTimeoutSec 2) $Holder $principal.SessionId $launcher $journal) -or
      (Get-Content -Raw -LiteralPath $lock).Trim() -cne "$Holder" -or (Test-Path -LiteralPath $capability) -or
      (Test-Path -LiteralPath (Join-Path $root '.uefn-mcp-release-lock'))) { exit 1 }
  if (-not [UefnLifecycleInput]::TerminateProcess($handle,0) -or -not $p.WaitForExit(4500)) { exit 1 }
  @{pid=$Holder;node=$last.ExecutablePath;launcher=$launcher} | ConvertTo-Json -Compress
} finally { $p.Dispose() }
