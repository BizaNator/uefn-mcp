# Exercise the real setup and its config printer in a disposable checkout.
$ErrorActionPreference = 'Stop'
$source = Split-Path -Parent $PSScriptRoot
$temp = Join-Path ([IO.Path]::GetTempPath()) ('uefn-setup-readonly-' + [guid]::NewGuid().ToString('N'))
$fixtureRepo = Join-Path $temp 'client-checkout'
$island = Join-Path $temp 'Island'
$project = Join-Path $island 'Island.uefnproject'
$claude = Join-Path $island '.mcp.json'
$cursor = Join-Path (Join-Path $island '.cursor') 'mcp.json'
$pipeline = Join-Path $temp 'pipeline'
$oldPython = $env:UEFN_CU_PYTHON
$oldLocal = $env:LOCALAPPDATA
$oldUserProfile = $env:USERPROFILE
$utf8 = New-Object System.Text.UTF8Encoding $false

function Write-Project([string]$PythonFlag) {
  [IO.File]::WriteAllText($project, "{ `"dataSets`": { `"experimental`": { `"pythonExperimental`": { `"bEnablePythonForProject`": $PythonFlag }, `"toolsets`": { `"bEnableToolsetsForProject`": true } } } }`r`n", $utf8)
}

function Run-Setup {
  & (Join-Path $fixtureRepo 'client/setup.ps1') -ProjectPath $island -PipelineRoot $pipeline -SkipNpm -SkipTask -SkipLanFirewall 6>$null
}

function Assert-SetupFails([string]$Message) {
  try { Run-Setup } catch {
    if ($_.Exception.Message -notlike "*$Message*") { throw }
    return
  }
  throw "Expected setup to report a failed write for $Message"
}

try {
  New-Item -ItemType Directory -Path $fixtureRepo, (Join-Path $island 'Content/Verse'), $pipeline -Force | Out-Null
  foreach ($name in @('client', 'src', 'scripts', 'index.js', 'package.json')) {
    Copy-Item -LiteralPath (Join-Path $source $name) -Destination $fixtureRepo -Recurse
  }
  $env:LOCALAPPDATA = Join-Path $temp 'local-app-data'
  $env:USERPROFILE = Join-Path $temp 'profile'
  if ([Environment]::OSVersion.Platform -eq [PlatformID]::Win32NT) {
    $env:UEFN_CU_PYTHON = Join-Path $temp 'python.cmd'
    [IO.File]::WriteAllText($env:UEFN_CU_PYTHON, "@exit /b 0`r`n")
  } else {
    $env:UEFN_CU_PYTHON = '/usr/bin/true'
  }

  Write-Project 'true'
  Run-Setup
  if (-not (Test-Path -LiteralPath $claude) -or -not (Test-Path -LiteralPath $cursor)) { throw 'Missing seeded MCP files' }
  $watchdog = Join-Path $pipeline 'uefn-watchdog.cmd'
  Remove-Item -LiteralPath $watchdog
  $before = @{}
  foreach ($file in @($project, $claude, $cursor)) {
    $before[$file] = (Get-FileHash -LiteralPath $file).Hash
    (Get-Item -LiteralPath $file -Force).IsReadOnly = $true
  }
  Run-Setup
  if (-not (Test-Path -LiteralPath $watchdog)) { throw 'Setup did not reach the watchdog stage' }
  if (Test-Path -LiteralPath "$project.bak") { throw 'A no-op created a project backup' }
  foreach ($file in $before.Keys) {
    if ((Get-FileHash -LiteralPath $file).Hash -ne $before[$file] -or -not (Get-Item -LiteralPath $file -Force).IsReadOnly) {
      throw "Setup changed a correct read-only file: $file"
    }
  }

  (Get-Item -LiteralPath $project).IsReadOnly = $false
  Write-Project 'false'
  (Get-Item -LiteralPath $project).IsReadOnly = $true
  $hash = (Get-FileHash -LiteralPath $project).Hash
  Assert-SetupFails 'Island.uefnproject'
  if ((Get-FileHash -LiteralPath $project).Hash -ne $hash) { throw 'Failed project write changed bytes' }

  (Get-Item -LiteralPath $project).IsReadOnly = $false
  Write-Project 'true'
  (Get-Item -LiteralPath $project).IsReadOnly = $true
  (Get-Item -LiteralPath $claude -Force).IsReadOnly = $false
  [IO.File]::WriteAllText($claude, '{"mcpServers":{}}', $utf8)
  (Get-Item -LiteralPath $claude -Force).IsReadOnly = $true
  $hash = (Get-FileHash -LiteralPath $claude).Hash
  Assert-SetupFails 'print-mcp-config --write exited'
  if ((Get-FileHash -LiteralPath $claude).Hash -ne $hash) { throw 'Failed config write changed bytes' }
  Write-Host 'Read-only setup fixtures passed.'
} finally {
  $env:UEFN_CU_PYTHON = $oldPython
  $env:LOCALAPPDATA = $oldLocal
  $env:USERPROFILE = $oldUserProfile
  Remove-Item -LiteralPath $temp -Force -Recurse
}
# The expected failed Node subprocess leaves LASTEXITCODE nonzero in PowerShell 5.1.
exit 0
