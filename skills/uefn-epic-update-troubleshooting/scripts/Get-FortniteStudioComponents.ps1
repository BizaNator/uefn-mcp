<#
.SYNOPSIS
  Read-only doctor check fortnite-studio-components (FORT-1152398).

.DESCRIPTION
  Detects an Epic Games Launcher install of Fortnite_Studio with no components.
  It reads the launcher log and the Fortnite_Studio manifest .item file and
  prints one JSON object. The launch symptom is
  Failed to open descriptor file FortniteGame.uproject.

  This script changes nothing. It does not edit, move, or delete launcher,
  manifest, or install files. The repair playbook is hosted:
  get_skill('fortnite-studio-components').

.PARAMETER UserProfile
  Profile whose launcher log to read when -LauncherLog is omitted.
  When either path is omitted, the script uses this profile and -ProgramData.

.PARAMETER ProgramData
  ProgramData root used to find Manifests when -ManifestDir is omitted.

.PARAMETER ManifestDir
  Directory of launcher *.item manifests, or one .item file. Overrides the
  default C:\ProgramData\Epic\EpicGamesLauncher\Data\Manifests location.

.PARAMETER LauncherLog
  Launcher log file. Overrides the EpicGamesLauncher.log under -UserProfile.

.PARAMETER Tail
  How many launcher-log lines to scan from the end. Default 20000.

.PARAMETER NodeExe
  Node.js binary. Defaults to node on PATH.

.PARAMETER Json
  Accepted for callers. Output is always one JSON object.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File Get-FortniteStudioComponents.ps1 -Json
#>
param(
    [string]$UserProfile = '',
    [string]$ProgramData = '',
    [string]$ManifestDir = '',
    [string]$LauncherLog = '',
    [int]$Tail = 20000,
    [string]$NodeExe = '',
    [switch]$Json
)

$ErrorActionPreference = 'Continue'

# Windows PowerShell 5.1 writes UTF-16LE when stdout is a pipe. Callers read UTF-8.
try {
    if ($PSVersionTable.PSVersion.Major -lt 6) {
        $utf8 = New-Object System.Text.UTF8Encoding $false
        [Console]::OutputEncoding = $utf8
        $OutputEncoding = $utf8
    }
} catch {}

function Write-Skip([string]$detail) {
    $payload = @(
        '{',
        '"check":"fortnite-studio-components",',
        '"ticket":"FORT-1152398",',
        '"status":"skip",',
        '"readOnly":true,',
        '"writesFiles":false,',
        '"stopsProcesses":false,',
        ('"detail":' + ($detail | ConvertTo-Json -Compress) + ','),
        '"skill":"get_skill(''fortnite-studio-components'')"',
        '}'
    ) -join ''
    Write-Output $payload
}

$node = $NodeExe
if (-not $node) {
    $cmd = Get-Command node -ErrorAction SilentlyContinue
    if ($cmd) { $node = $cmd.Source }
}
if (-not $node) {
    Write-Skip 'node is not on PATH; fortnite-studio-components skipped.'
    exit 0
}

$repoRoot = Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $PSScriptRoot))
$js = Join-Path $repoRoot 'src\fortnite-studio-components.js'
if (-not (Test-Path -LiteralPath $js -PathType Leaf)) {
    Write-Skip 'fortnite-studio-components runtime was not found. Skipped.'
    exit 0
}

$nodeArgs = @($js, '--tail', [string]$Tail, '--json')
if ($ManifestDir) { $nodeArgs += @('--manifest-dir', $ManifestDir) }
if ($LauncherLog) { $nodeArgs += @('--launcher-log', $LauncherLog) }
if ($UserProfile) { $nodeArgs += @('--user-profile', $UserProfile) }
if ($ProgramData) { $nodeArgs += @('--program-data', $ProgramData) }
if (-not $ManifestDir -or -not $LauncherLog) { $nodeArgs += '--use-defaults' }

& $node @nodeArgs
exit $LASTEXITCODE
