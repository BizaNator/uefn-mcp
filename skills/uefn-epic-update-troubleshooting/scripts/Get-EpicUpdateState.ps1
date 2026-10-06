<#
.SYNOPSIS
  Read-only snapshot of why a Fortnite / UEFN update is not installing.

.DESCRIPTION
  Collects the evidence the uefn-epic-update-troubleshooting skill works from: Epic/Fortnite
  processes (matched by executable path, not command line), launcher self-update state,
  installed and pending install records, recent launcher alerts, and the newest install-helper
  build verification result. It changes nothing: no process is stopped, no file is written.

.PARAMETER UserProfile
  Profile whose launcher logs to read. Defaults to the current user. Use the desktop user's
  profile (e.g. C:\Users\someone) when running from an SSH / session-0 shell.

.PARAMETER Tail
  How many launcher-log lines to scan from the end. Default 20000.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File Get-EpicUpdateState.ps1
.EXAMPLE
  powershell -NoProfile -File Get-EpicUpdateState.ps1 -UserProfile C:\Users\builder
#>
param(
    [string]$UserProfile = $env:USERPROFILE,
    [int]$Tail = 20000
)
$ErrorActionPreference = 'SilentlyContinue'

# Windows PowerShell 5.1 writes UTF-16LE when stdout is a pipe. The MCP tool reads UTF-8.
try {
    if ($PSVersionTable.PSVersion.Major -lt 6) {
        $utf8 = New-Object System.Text.UTF8Encoding $false
        [Console]::OutputEncoding = $utf8
        $OutputEncoding = $utf8
    }
} catch {}

function Section($t) { ''; "=== $t ===" }
function Clip($s, $n = 240) { if ($s.Length -gt $n) { $s.Substring(0, $n) } else { $s } }

$local = Join-Path $UserProfile 'AppData\Local'
$launcherLog = Join-Path $local 'EpicGamesLauncher\Saved\Logs\EpicGamesLauncher.log'
$data = 'C:\ProgramData\Epic\EpicGamesLauncher\Data'
$helperLogDirs = @(
    (Join-Path $local 'Epic Games\Epic Online Services\InstallHelper\Logs'),
    'C:\ProgramData\Epic\EpicOnlineServices\InstallHelper\Logs'
)

Section 'Processes (by executable path)'
$procs = Get-CimInstance Win32_Process | Where-Object {
    $_.ExecutablePath -and ($_.ExecutablePath -match '\\Epic Games\\|\\Epic Online Services\\|Fortnite|UnrealEditor|\\Verse')
}
if ($procs) {
    $procs | Sort-Object Name | ForEach-Object {
        $start = try { $_.CreationDate.ToString('yyyy-MM-dd HH:mm') } catch { '' }
        '{0,-45} pid={1,-7} session={2} started={3}' -f $_.Name, $_.ProcessId, $_.SessionId, $start
    }
} else { 'none' }
$blocking = $procs | Where-Object { $_.Name -match 'UnrealEditorFortnite|FortniteClient|FortniteLauncher|CrashReportClient' }
if ($blocking) { '-> Fortnite/UEFN binaries are running: an update cannot apply until they exit.' }

Section 'Launcher self-update'
$lm = Get-Item (Join-Path $data 'Launcher.manifest')
$lu = Get-Item (Join-Path $data 'LauncherUpdate.manifest')
if ($lm) { 'Launcher.manifest        ' + $lm.LastWriteTime }
if ($lu) { 'LauncherUpdate.manifest  ' + $lu.LastWriteTime }
$launcher = $procs | Where-Object Name -eq 'EpicGamesLauncher.exe' | Select-Object -First 1
if ($launcher) { 'Launcher running since    ' + $launcher.CreationDate }
if ($lm -and $lu -and $lu.LastWriteTime -gt $lm.LastWriteTime) {
    '-> A launcher self-update is staged and not applied. Fully exit the launcher (tray icon > Exit) and start it again.'
}

Section 'Install records'
function Read-Item($f) {
    $raw = [IO.File]::ReadAllBytes($f.FullName)
    if (-not ($raw | Where-Object { $_ -ne 0 } | Select-Object -First 1)) { return [pscustomobject]@{ File = $f.Name; Note = 'NULL-FILLED (corrupt, ignored by launcher)' } }
    try {
        $j = [Text.Encoding]::UTF8.GetString($raw) | ConvertFrom-Json
        [pscustomobject]@{ File = $f.Name; App = $j.AppName; Main = $j.MainGameAppName; Version = ($j.AppVersionString -replace '^\+\+Fortnite\+Release-', ''); Incomplete = $j.bIsIncompleteInstall; Location = $j.InstallLocation; Modified = $f.LastWriteTime }
    } catch { [pscustomobject]@{ File = $f.Name; Note = 'unparseable' } }
}
'Installed (Data\Manifests):'
$installed = Get-ChildItem (Join-Path $data 'Manifests\*.item') | ForEach-Object { Read-Item $_ }
$installed | Where-Object { $_.App -match 'Fortnite' -or $_.Main -match 'Fortnite' -or $_.Note } | Format-Table -AutoSize | Out-String -Width 250
'Pending (Data\Manifests\Pending):'
$pending = Get-ChildItem (Join-Path $data 'Manifests\Pending\*.item') | ForEach-Object { Read-Item $_ }
if ($pending) { $pending | Format-Table -AutoSize | Out-String -Width 250 } else { 'none' }
$mainInstalled = $installed | Where-Object { $_.App -eq 'Fortnite' }
$studio = $installed | Where-Object { $_.App -eq 'Fortnite_Studio' }
if ($studio -and -not $mainInstalled) {
    '-> UEFN (Fortnite_Studio) is installed but the main Fortnite app has no completed install record.'
    '   UEFN updates as a follower of Fortnite, so it cannot update until the Fortnite install is resumed.'
    if ($pending | Where-Object { $_.App -eq 'Fortnite' }) { '   The Fortnite record is parked in Pending (an interrupted install).' }
}
foreach ($loc in @($installed + $pending | Where-Object Location | Select-Object -ExpandProperty Location -Unique)) {
    $m = Join-Path $loc '$movedMarker'
    if (Test-Path -LiteralPath $m) { "-> $m exists (modified $((Get-Item -LiteralPath $m -Force).LastWriteTime)): a previous install was interrupted mid-move." }
}

Section 'Launcher log (recent update events)'
if (Test-Path $launcherLog) {
    'log: ' + $launcherLog + '  (modified ' + (Get-Item $launcherLog).LastWriteTime + ')'
    $pat = 'Already staged and ready|User actions are currently blocked|AlertCode|Reporting Alert code|HandlePatchComplete|Cannot continue|unable to create Install Task|BuildVerifyFail|Queued install for'
    Get-Content $launcherLog -Tail $Tail | Select-String -Pattern $pat | Select-Object -Last 15 | ForEach-Object { Clip $_.Line }
} else { "not found: $launcherLog" }

Section 'Install helper (newest build verification)'
$ue = $helperLogDirs | ForEach-Object { Get-ChildItem (Join-Path $_ 'UE-*.log') } | Sort-Object LastWriteTime -Descending
$withBuild = $ue | Where-Object { Select-String -Path $_.FullName -Pattern 'InstallMode:' -Quiet } | Select-Object -First 3
if (-not $withBuild) { 'no install-helper build logs found' }
foreach ($f in $withBuild) {
    "--- $($f.FullName)  ($($f.LastWriteTime))"
    Select-String -Path $f.FullName -Pattern 'InstallMode:|VerifyMode:|EBuildPatchInstallError|Build verification failed|Relocation complete|Detected previous staging' | ForEach-Object { Clip $_.Line }
    $fails = Select-String -Path $f.FullName -Pattern 'File verification failed on: (\S+) \(cause = (\d)\)' | ForEach-Object { [pscustomobject]@{ Path = $_.Matches[0].Groups[1].Value; Cause = $_.Matches[0].Groups[2].Value } }
    if ($fails) {
        'failed files by folder, cause code (check whether the files exist before guessing what the code means):'
        $fails | Group-Object { ($_.Path -split '/')[0..4] -join '/' }, Cause | Sort-Object Count -Descending | Select-Object -First 8 | ForEach-Object { '  {0,5}  {1}' -f $_.Count, $_.Name }
        $installRoot = (Select-String -Path $f.FullName -Pattern 'InstallDirectory: (.+)$' | Select-Object -First 1).Matches.Groups[1].Value
        if ($installRoot) {
            $missing = @($fails | Where-Object { -not (Test-Path -LiteralPath (Join-Path $installRoot.Trim() $_.Path)) }).Count
            "  of $($fails.Count) failed files, $missing are missing from $($installRoot.Trim()) right now"
        }
    }
}

Section 'Disk'
Get-PSDrive -PSProvider FileSystem | Where-Object Used | ForEach-Object { '{0}: free {1} GB' -f $_.Name, [int]($_.Free / 1GB) }
