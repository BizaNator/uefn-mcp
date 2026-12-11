# Run using pwsh -NoProfile -File test/release-installer.test.ps1.
# Stub downloads; no external network, GitHub account, or installed editor.
$ErrorActionPreference = 'Stop'
$installer = Join-Path (Split-Path -Parent $PSScriptRoot) 'install.ps1'
$temp = Join-Path ([IO.Path]::GetTempPath()) ('uefn-mcp-installer-test-' + [guid]::NewGuid().ToString('N'))
$destination = Join-Path $temp 'installed'
$archive = Join-Path $temp 'release.zip'
$oldPath = $env:PATH
$oldOs = $env:OS
$oldAutoUpdate = $env:UEFN_MCP_AUTO_UPDATE
$oldNpmReceipt = $env:UEFN_TEST_NPM_RECEIPT
$global:UefnReleaseFixture = @{ Requests = 0; BadChecksum = $false; Tag = $null; Archive = $archive }
[IO.Directory]::CreateDirectory($destination) | Out-Null
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

function Assert-Equal($Actual, $Expected) {
  if ($Actual -cne $Expected) { throw "Expected [$Expected], received [$Actual]" }
}

function New-ReleaseFixture([string]$Tag, [string]$Unexpected = '') {
  $global:UefnReleaseFixture.Tag = $Tag
  if (Test-Path -LiteralPath $archive) { Remove-Item -LiteralPath $archive }
  $zip = [IO.Compression.ZipFile]::Open($archive, [IO.Compression.ZipArchiveMode]::Create)
  try {
    $files = @{
      VERSION = $Tag
      'package.json' = (@{ version = $Tag.Substring(1) } | ConvertTo-Json -Compress)
      'package-lock.json' = '{}'
      'index.js' = $Tag
      'install.ps1' = '# fixture installer'
      'client/setup.ps1' = '# fixture setup'
    }
    if ($Unexpected) { $files[$Unexpected] = 'must not be written' }
    foreach ($item in $files.GetEnumerator()) {
      $entry = $zip.CreateEntry($item.Key)
      $writer = [IO.StreamWriter]::new($entry.Open())
      try { $writer.Write($item.Value) } finally { $writer.Dispose() }
    }
  } finally { $zip.Dispose() }
}

function Invoke-RestMethod($Headers, $Uri, $TimeoutSec) {
  Assert-Equal $Uri 'https://api.github.com/repos/BizaNator/uefn-mcp/releases/latest'
  $global:UefnReleaseFixture.Requests++
  @{
    tag_name = $global:UefnReleaseFixture.Tag
    assets = @(@{ name = 'SHA256SUMS' }, @{ name = "uefn-mcp-client-$($global:UefnReleaseFixture.Tag).zip" })
  }
}

function Invoke-WebRequest([switch]$UseBasicParsing, $Uri, $OutFile, $TimeoutSec) {
  $prefix = "https://github.com/BizaNator/uefn-mcp/releases/download/$($global:UefnReleaseFixture.Tag)"
  if ($Uri -eq "$prefix/SHA256SUMS") {
    $hash = if ($global:UefnReleaseFixture.BadChecksum) { '0' * 64 } else { (Get-FileHash -LiteralPath $global:UefnReleaseFixture.Archive).Hash }
    [IO.File]::WriteAllText($OutFile, "$hash  uefn-mcp-client-$($global:UefnReleaseFixture.Tag).zip")
  } else {
    Assert-Equal $Uri "$prefix/uefn-mcp-client-$($global:UefnReleaseFixture.Tag).zip"
    Copy-Item -LiteralPath $global:UefnReleaseFixture.Archive -Destination $OutFile
  }
}

function Install-Fixture {
  & $installer -InstallDir $destination -UpdateOnly -SkipSetup -SkipNpm -SkipTask @args | Out-Null
}

function Assert-Rejected($Message) {
  try { Install-Fixture } catch {
    if ($_.Exception.Message -notlike "*$Message*") { throw }
    return
  }
  throw "Expected failure: $Message"
}

# An updater must bypass a PowerShell npm wrapper and invoke the native launcher.
function npm { throw 'Unexpected PowerShell npm wrapper' }

try {
  [IO.File]::WriteAllText((Join-Path $destination 'hosted-mcp-oauth.json'), 'synthetic-session')
  New-ReleaseFixture 'v1.0.0'
  $launcherDir = Join-Path $temp 'bin'
  New-Item -ItemType Directory -Path $launcherDir | Out-Null
  $env:UEFN_TEST_NPM_RECEIPT = Join-Path $temp 'npm-argv.txt'
  if ([Environment]::OSVersion.Platform -eq [PlatformID]::Win32NT) {
    [IO.File]::WriteAllText((Join-Path $launcherDir 'npm.cmd'), ('@echo %*>"%UEFN_TEST_NPM_RECEIPT%"' + "`r`n"))
  } else {
    $launcher = Join-Path $launcherDir 'npm'
    [IO.File]::WriteAllText($launcher, ('#!/bin/sh' + "`n" + 'printf "%s
" "$*" >"$UEFN_TEST_NPM_RECEIPT"' + "`n"))
    & chmod +x $launcher
  }
  $env:PATH = "$launcherDir$([IO.Path]::PathSeparator)$oldPath"
  & $installer -InstallDir $destination -UpdateOnly -SkipSetup -SkipTask | Out-Null
  Assert-Equal ((Get-Content -LiteralPath $env:UEFN_TEST_NPM_RECEIPT -Raw).Trim()) 'install --no-save --package-lock=true'
  Assert-Equal (Get-Content -LiteralPath (Join-Path $destination 'VERSION')) 'v1.0.0'
  Assert-Equal (Get-Content -LiteralPath (Join-Path $destination 'hosted-mcp-oauth.json')) 'synthetic-session'
  [IO.Directory]::CreateDirectory((Join-Path $destination 'node_modules')) | Out-Null
  [IO.File]::WriteAllText((Join-Path $destination 'node_modules/sentinel'), 'deps')
  [IO.File]::WriteAllText((Join-Path $destination '.mcp.json'), 'local')
  [IO.File]::WriteAllText((Join-Path $destination 'CONNECT.md'), 'local instructions')
  New-ReleaseFixture 'v1.0.1'
  Install-Fixture
  Assert-Equal (Get-Content -LiteralPath (Join-Path $destination 'index.js')) 'v1.0.1'
  Assert-Equal (Get-Content -LiteralPath (Join-Path $destination 'hosted-mcp-oauth.json')) 'synthetic-session'
  Assert-Equal (Get-Content -LiteralPath (Join-Path $destination 'node_modules/sentinel')) 'deps'
  Assert-Equal (Get-Content -LiteralPath (Join-Path $destination '.mcp.json')) 'local'
  Assert-Equal (Get-Content -LiteralPath (Join-Path $destination 'CONNECT.md')) 'local instructions'
  $count = $global:UefnReleaseFixture.Requests
  Install-Fixture -SkipFetch
  Assert-Equal $global:UefnReleaseFixture.Requests $count
  Install-Fixture -UseGit
  Assert-Equal $global:UefnReleaseFixture.Requests $count

  New-ReleaseFixture 'v1.0.2' '../escape.txt'
  Assert-Rejected 'archive path'
  Assert-Equal (Test-Path -LiteralPath (Join-Path $temp 'escape.txt')) $false
  New-ReleaseFixture 'v1.0.2' 'hosted-mcp-oauth.json'
  Assert-Rejected 'archive path'
  New-ReleaseFixture 'v1.0.2'
  $global:UefnReleaseFixture.BadChecksum = $true
  Assert-Rejected 'SHA256 mismatch'
  Assert-Equal (Get-Content -LiteralPath (Join-Path $destination 'index.js')) 'v1.0.1'
  Assert-Equal (Get-Content -LiteralPath (Join-Path $destination 'VERSION')) 'v1.0.1'
  # Exercise the ordinary Git installer and a second update with native npm.
  $env:PATH = $oldPath
  $source = Join-Path $temp 'source'
  $checkout = Join-Path $temp 'checkout'
  git init -q -b main $source
  git -C $source config user.email 'installer-fixture@example.com'
  git -C $source config user.name 'Installer Fixture'
  [IO.File]::WriteAllText((Join-Path $source '.gitignore'), "node_modules/`nCONNECT.md`n")
  [IO.File]::WriteAllText((Join-Path $source 'index.js'), '// initial file')
  [IO.File]::WriteAllText((Join-Path $source 'package.json'), '{"name":"installer-fixture","version":"1.0.0"}')
  # Valid but deliberately noncanonical ordering, as can happen across npm versions.
  $lock = '{"packages":{"":{"version":"1.0.0","name":"installer-fixture"}},"requires":true,"lockfileVersion":3,"version":"1.0.0","name":"installer-fixture"}'
  [IO.File]::WriteAllText((Join-Path $source 'package-lock.json'), $lock)
  git -C $source add .
  git -C $source commit -qm 'Initial fixture'
  git clone -q $source $checkout
  & $installer -InstallDir $checkout -UseGit -SkipSetup -SkipTask | Out-Null
  Assert-Equal (Get-Content -LiteralPath (Join-Path $checkout 'package-lock.json') -Raw) $lock
  Assert-Equal ((git -C $checkout status --porcelain=v1 --untracked-files=no) -join '') ''
  [IO.File]::WriteAllText((Join-Path $source 'index.js'), '// updated file')
  git -C $source commit -qam 'Normal remote update'
  & $installer -InstallDir $checkout -UseGit -UpdateOnly -SkipSetup -SkipTask | Out-Null
  Assert-Equal (git -C $checkout rev-parse HEAD) (git -C $source rev-parse HEAD)
  # The Node path used at MCP boot must run native npm on Windows, too.
  $newLock = $lock.Replace('1.0.0', '1.0.1')
  [IO.File]::WriteAllText((Join-Path $source 'package-lock.json'), $newLock)
  [IO.File]::WriteAllText((Join-Path $source 'package.json'), '{"name":"installer-fixture","version":"1.0.1"}')
  git -C $source commit -qam 'Dependency metadata update'
  $updateScript = Join-Path (Split-Path -Parent $PSScriptRoot) 'scripts/update-client.mjs'
  $update = (& node $updateScript --dir $checkout --json | Out-String) | ConvertFrom-Json
  if (-not $update.npmInstalled) { throw $update.note }
  Assert-Equal (Get-Content -LiteralPath (Join-Path $checkout 'package-lock.json') -Raw) $newLock
  Assert-Equal ((git -C $checkout status --porcelain=v1 --untracked-files=no) -join '') ''
  [IO.File]::WriteAllText((Join-Path $checkout 'package-lock.json'), $newLock.Replace('1.0.1', '9.0.0'))
  try {
    & $installer -InstallDir $checkout -UseGit -UpdateOnly -SkipSetup -SkipTask | Out-Null
    throw 'Expected Git updater to refuse a user edit'
  } catch {
    if ($_.Exception.Message -notlike '*Working tree has tracked changes*') { throw }
  }
  Assert-Equal (Get-Content -LiteralPath (Join-Path $checkout 'package-lock.json') -Raw) ($newLock.Replace('1.0.1', '9.0.0'))
  # Internal resident mode shares the verified release publisher and never enters startup/setup.
  $env:OS = 'Windows_NT'
  $env:UEFN_MCP_AUTO_UPDATE = ''
  $installedScript = Join-Path $destination 'install.ps1'
  Copy-Item -LiteralPath $installer -Destination $installedScript -Force
  $global:UefnReleaseFixture.BadChecksum = $false
  New-ReleaseFixture 'v1.0.2'
  $exchange = Join-Path $temp 'activation'
  [IO.Directory]::CreateDirectory($exchange) | Out-Null
  [IO.File]::WriteAllText((Join-Path $exchange 'apply'), '')
  [IO.File]::WriteAllText((Join-Path $exchange 'commit'), '')
  & $installedScript -PresenceUpdateExchange $exchange | Out-Null
  Assert-Equal (Get-Content -LiteralPath (Join-Path $exchange 'activate')) 'v1.0.2'
  Assert-Equal (Get-Content -LiteralPath (Join-Path $destination 'VERSION')) 'v1.0.2'
  Assert-Equal (Get-Content -LiteralPath (Join-Path $destination 'hosted-mcp-oauth.json')) 'synthetic-session'
  Assert-Equal (Get-Content -LiteralPath (Join-Path $destination 'node_modules/sentinel')) 'deps'

  Copy-Item -LiteralPath $installer -Destination $installedScript -Force
  New-ReleaseFixture 'v1.0.3'
  $exchange = Join-Path $temp 'cancelled'
  [IO.Directory]::CreateDirectory($exchange) | Out-Null
  [IO.File]::WriteAllText((Join-Path $exchange 'apply'), '')
  $cancelJob = Start-Job -ScriptBlock {
    param($Path)
    $limit = [DateTime]::UtcNow.AddSeconds(25)
    while (!(Test-Path (Join-Path $Path 'published')) -and [DateTime]::UtcNow -lt $limit) { Start-Sleep -Milliseconds 100 }
    if (!(Test-Path (Join-Path $Path 'published'))) { throw 'Publication marker missing' }
    [IO.File]::WriteAllText((Join-Path $Path 'abort'), '')
  } -ArgumentList $exchange
  try {
    try {
      & $installedScript -PresenceUpdateExchange $exchange | Out-Null
      throw 'Expected the resident update to roll back'
    } catch {
      if ($_.Exception.Message -notlike '*Presence update cancelled*') { throw }
    }
    Receive-Job $cancelJob -Wait -ErrorAction Stop
  } finally { Remove-Job $cancelJob -Force }
  Assert-Equal (Get-Content -LiteralPath (Join-Path $destination 'VERSION')) 'v1.0.2'
  Assert-Equal (Get-Content -LiteralPath (Join-Path $destination 'index.js')) 'v1.0.2'
  Assert-Equal (Test-Path -LiteralPath (Join-Path $exchange 'activate')) $false
  Assert-Equal (Test-Path -LiteralPath (Join-Path $destination '.uefn-mcp-release-lock')) $false
  Assert-Equal (Get-FileHash -LiteralPath $installedScript).Hash (Get-FileHash -LiteralPath $installer).Hash
  $count = $global:UefnReleaseFixture.Requests
  $env:UEFN_MCP_AUTO_UPDATE = 'off'
  try {
    & $installedScript -PresenceUpdateExchange $exchange | Out-Null
    throw 'Expected the resident path to honor opt-out'
  } catch {
    if ($_.Exception.Message -notlike '*Presence update is disabled*') { throw }
  }
  Assert-Equal $global:UefnReleaseFixture.Requests $count
  Write-Host 'Release installer fixtures passed.'

} finally {
  $env:PATH = $oldPath
  $env:OS = $oldOs
  $env:UEFN_MCP_AUTO_UPDATE = $oldAutoUpdate
  $env:UEFN_TEST_NPM_RECEIPT = $oldNpmReceipt
  Remove-Variable -Name UefnReleaseFixture -Scope Global
  Remove-Item -LiteralPath $temp -Force -Recurse
}
