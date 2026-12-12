# Migrate the former stock registration only while the installed Desktop child owns presence.
param([Parameter(Mandatory)][string]$Application, [Parameter(Mandatory)][int]$ChildId)
$ErrorActionPreference = 'Stop'
if (-not $env:LOCALAPPDATA -or $ChildId -le 0 -or $Application -notmatch '^[A-Za-z]:\\[^"]+\.exe$' -or
    -not (Test-Path -LiteralPath $Application -PathType Leaf)) { exit 0 }

function Test-LegacyInstallation($Launcher) {
  if ([IO.Path]::GetFullPath($Launcher) -ine $Launcher -or
      -not (Test-Path -LiteralPath $Launcher -PathType Leaf)) { return $false }
  $root = Split-Path -Parent (Split-Path -Parent $Launcher)
  $core = Join-Path $root 'src\machine-presence.js'
  $manifest = Join-Path $root 'package.json'
  if (-not (Test-Path -LiteralPath $core -PathType Leaf) -or
      -not (Test-Path -LiteralPath $manifest -PathType Leaf) -or
      (Get-Item -LiteralPath $manifest).Length -gt 65536) { return $false }
  $package = Get-Content -Raw -LiteralPath $manifest | ConvertFrom-Json
  if ($package.name -cne 'uefn-mcp' -or $package.main -cne 'index.js' -or
      $package.repository.url -cne 'git+https://github.com/BizaNator/uefn-mcp.git') { return $false }
  if ($root -ieq (Join-Path $env:LOCALAPPDATA 'uefn-mcp')) { return $true }

  # Public install.ps1 writes VERSION for a verified release in a custom directory.
  # A source checkout without that receipt can be recognized when its two entrypoints
  # match the trusted files bundled with this Desktop build.
  $version = Join-Path $root 'VERSION'
  if ((Test-Path -LiteralPath $version -PathType Leaf) -and (Get-Item -LiteralPath $version).Length -le 64) {
    $tag = (Get-Content -Raw -LiteralPath $version).Trim()
    if ($tag -cmatch '^v\d+\.\d+\.\d+$' -and $tag -ceq ('v' + $package.version)) { return $true }
  }
  $bundledRoot = Split-Path -Parent $PSScriptRoot
  return ((Get-FileHash -LiteralPath $Launcher).Hash -ceq (Get-FileHash -LiteralPath (Join-Path $bundledRoot 'scripts\presence.mjs')).Hash -and
    (Get-FileHash -LiteralPath $core).Hash -ceq (Get-FileHash -LiteralPath (Join-Path $bundledRoot 'src\machine-presence.js')).Hash)
}

$currentUser = [Microsoft.Win32.Registry]::CurrentUser
$runPath = 'Software\Microsoft\Windows\CurrentVersion\Run'
$approvalPath = 'Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run'
$name = 'UEFN-MCP-Presence'
$lock = Join-Path $env:LOCALAPPDATA 'uefn-mcp\presence.lock'
$raw = [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames
function Test-StartupAllowed {
  $policy = $currentUser.OpenSubKey('Software\UEFN-MCP\MachinePrivacy')
  if ($policy -and $policy.GetValue('AutostartOff') -eq 1) { return $false }
  $approval = $currentUser.OpenSubKey($approvalPath)
  $state = $null
  if ($approval) { $state = $approval.GetValue($name) }
  return ($null -eq $state -or ($state -is [byte[]] -and $state.Length -eq 12 -and $state[0] -eq 2))
}

if (-not (Test-Path -LiteralPath $lock -PathType Leaf) -or
    (Get-Content -Raw -LiteralPath $lock).Trim() -cne "$ChildId" -or -not (Test-StartupAllowed)) { exit 0 }
$run = $currentUser.OpenSubKey($runPath, $true)
if (-not $run) { exit 0 }
$before = $run.GetValue($name, $null, $raw)
if ($before -isnot [string] -or $before.Length -gt 2048 -or
    $run.GetValueKind($name) -ne [Microsoft.Win32.RegistryValueKind]::String) { exit 0 }
$stock = '^powershell\.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -Command "& ''([A-Za-z]:\\[^'']+\\node(?:\.exe)?)'' ''([A-Za-z]:\\[^'']+\\scripts\\presence\.mjs)''"\z'
if ($before -cnotmatch $stock -or -not (Test-Path -LiteralPath $Matches[1] -PathType Leaf) -or
    -not (Test-LegacyInstallation $Matches[2])) { exit 0 }

# An edit to the value, local opt-out, or loss of custody during verification cancels adoption.
if ($run.GetValue($name, $null, $raw) -cne $before -or
    $run.GetValueKind($name) -ne [Microsoft.Win32.RegistryValueKind]::String -or
    (Get-Content -Raw -LiteralPath $lock).Trim() -cne "$ChildId" -or -not (Test-StartupAllowed)) { exit 0 }
$after = '"' + $Application + '" --hidden'
$run.SetValue($name, $after, [Microsoft.Win32.RegistryValueKind]::String)
if ($run.GetValue($name) -ceq $after) { 'adopted' }
