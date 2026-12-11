# Run using pwsh -NoProfile -File test/release-installer.test.ps1.
# Stub downloads; no external network, GitHub account, or installed editor.
$ErrorActionPreference = 'Stop'
$installer = Join-Path (Split-Path -Parent $PSScriptRoot) 'install.ps1'
$temp = Join-Path ([IO.Path]::GetTempPath()) ('uefn-mcp-installer-test-' + [guid]::NewGuid().ToString('N'))
$destination = Join-Path $temp 'installed'
$archive = Join-Path $temp 'release.zip'
$oldPath = $env:PATH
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
  Assert-Equal ((Get-Content -LiteralPath $env:UEFN_TEST_NPM_RECEIPT -Raw).Trim()) 'install'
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
  Write-Host 'Release installer fixtures passed.'
} finally {
  $env:PATH = $oldPath
  $env:UEFN_TEST_NPM_RECEIPT = $oldNpmReceipt
  Remove-Variable -Name UefnReleaseFixture -Scope Global
  Remove-Item -LiteralPath $temp -Force -Recurse
}
