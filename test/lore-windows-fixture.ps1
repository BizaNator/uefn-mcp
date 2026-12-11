param([string]$ReceiptDir = (Join-Path $env:RUNNER_TEMP 'lore-windows-receipt'))
$ErrorActionPreference = 'Stop'
$release = 'https://github.com/EpicGames/lore/releases/download/v0.15.0/lore-v0.15.0-x86_64-pc-windows-msvc.zip'
$zipPin = 'c5cf10c6927a88aa39bb61c7cf280dc0daf30549d60bc46dc4e8305bc71a9442'
$exePin = '6ff60faec12edf92588dc895c249e3e4e5f9c82e0f2aedccb1cd521ad728b4c2'
if ($env:RUNNER_OS -ne 'Windows' -or !$env:RUNNER_TEMP) { throw 'Run on disposable GitHub Actions Windows' }

# Scope profile paths to this one Actions step. No existing Lore instance is used.
$sandbox = Join-Path $env:RUNNER_TEMP ('uefnmcp-lore-upstream-' + [guid]::NewGuid())
$zip = Join-Path $sandbox 'epic.zip'
$lore = Join-Path $sandbox 'lore.exe'
$repo = Join-Path $sandbox 'repo'
$prior = @{}
try {
  New-Item -ItemType Directory -Path $sandbox,$repo,$ReceiptDir -Force | Out-Null
  foreach ($item in (Get-ChildItem Env: | Where-Object Name -like 'LORE_*')) {
    $prior[$item.Name] = $item.Value
    Remove-Item "Env:$($item.Name)"
  }
  foreach ($name in 'LOCALAPPDATA','APPDATA','USERPROFILE','XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_CACHE_HOME','XDG_STATE_HOME') {
    $prior[$name] = [Environment]::GetEnvironmentVariable($name)
    $profileDir = Join-Path $sandbox $name
    New-Item -ItemType Directory -Path $profileDir | Out-Null
    [Environment]::SetEnvironmentVariable($name, $profileDir)
  }
  Invoke-WebRequest -Uri $release -UseBasicParsing -OutFile $zip -TimeoutSec 55
  if ((Get-FileHash -Path $zip -Algorithm SHA256).Hash -ine $zipPin) { throw 'Epic ZIP hash mismatch' }
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $archive = [IO.Compression.ZipFile]::OpenRead($zip)
  try {
    $entry = $archive.GetEntry('lore.exe')
    if (!$entry -or $entry.Length -ne 60369848) { throw 'Unexpected epic ZIP layout' }
    [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $lore)
  } finally { $archive.Dispose() }
  if ((Get-FileHash -Path $lore -Algorithm SHA256).Hash -ine $exePin) { throw 'Epic executable hash mismatch' }

  function Run-Lore {
    $stdout = & $lore @args
    if ($LASTEXITCODE -ne 0) { throw "Lore fixture exit code $LASTEXITCODE" }
    $stdout
  }
  $version = (Run-Lore --version) -join ' '
  if ($version -notmatch '^lore 0\.15\.0(?:\+\S+)?$') { throw 'Unexpected CLI version' }
  $help = (Run-Lore --offline sync --help) -join "`n"
  if ($help -notmatch 'Usage: lore sync ') { throw 'Ordinary sync subcommand absent' }
  Run-Lore --offline --repository $repo repository create fixture | Out-Null
  $clean = @(Run-Lore --offline --repository $repo --json --dry-run status --scan)
  [IO.File]::WriteAllText((Join-Path $repo 'check.txt'), 'synthetic local edit')
  $dirty = @(Run-Lore --offline --repository $repo --json --dry-run status --scan)

  foreach ($case in @(@{name='clean'; text=$clean; adds=0}, @{name='dirty'; text=$dirty; adds=1})) {
    $events = @($case.text | ForEach-Object { ConvertFrom-Json $_ })
    $summary = @($events | Where-Object tagName -ceq 'repositoryStatusSummary')
    $complete = @($events | Where-Object tagName -ceq 'complete')
    if ($summary.Count -ne 1 -or $complete.Count -ne 1 -or $complete[0].data.status -ne 0 -or
      $summary[0].data.adds -ne $case.adds) { throw "Unexpected $($case.name) protocol" }
    [IO.File]::WriteAllLines((Join-Path $ReceiptDir "$($case.name).ndjson"), [string[]]$case.text, [Text.UTF8Encoding]::new($false))
  }
  # Exercise the ordinary sync parser with the native dry-run option and no remote.
  $dry = @(& $lore --offline --dry-run --repository $repo --json sync)
  $dryExit = $LASTEXITCODE
  $dryEvents = @($dry | ForEach-Object { ConvertFrom-Json $_ })
  $dryComplete = @($dryEvents | Where-Object tagName -ceq 'complete')
  if ($dryExit -ne 111 -or $dryComplete.Count -ne 1 -or $dryComplete[0].data.status -ne 111 -or
    $dryComplete[0].data.error.message -cne 'No remote configured' -or
    [IO.File]::ReadAllText((Join-Path $repo 'check.txt')) -cne 'synthetic local edit') {
    throw 'Native dry-run did not refuse its missing remote while preserving the fixture file'
  }
  $dry | Set-Content -LiteralPath (Join-Path $ReceiptDir 'sync-dry-run.ndjson') -Encoding UTF8
  # Exercise the ordinary sync parser with the native dry-run option and no remote.
  $dry = @(& $lore --offline --dry-run --repository $repo --json sync)
  $dryExit = $LASTEXITCODE
  $dryEvents = @($dry | ForEach-Object { ConvertFrom-Json $_ })
  $dryComplete = @($dryEvents | Where-Object tagName -ceq 'complete')
  if ($dryExit -ne 111 -or $dryComplete.Count -ne 1 -or $dryComplete[0].data.status -ne 111 -or
    $dryComplete[0].data.error.message -cne 'No remote configured' -or
    [IO.File]::ReadAllText((Join-Path $repo 'check.txt')) -cne 'synthetic local edit') {
    throw 'Native dry-run did not refuse its missing remote while preserving the fixture file'
  }
  $dry | Set-Content -LiteralPath (Join-Path $ReceiptDir 'sync-dry-run.ndjson') -Encoding UTF8
  $prior['UEFN_MCP_LORE_FIXTURES'] = $env:UEFN_MCP_LORE_FIXTURES
  $env:UEFN_MCP_LORE_FIXTURES = $ReceiptDir
  & node --test test/lore-cli.test.js
  if ($LASTEXITCODE -ne 0) { throw 'Production Lore status parser did not match the Windows fixture' }
  [ordered]@{ release=$release; zip_sha256=$zipPin; exe_sha256=$exePin; version=$version;
    signature=(Get-AuthenticodeSignature -FilePath $lore).Status.ToString(); offline=$true; sync_dry_run_exit=$dryExit; remote_sync=$false } |
    ConvertTo-Json | Set-Content -LiteralPath (Join-Path $ReceiptDir 'provenance.json') -Encoding UTF8
} finally {
  foreach ($name in $prior.Keys) { [Environment]::SetEnvironmentVariable($name, $prior[$name]) }
  if (Test-Path $sandbox) { Remove-Item -LiteralPath $sandbox -Recurse -Force }
}
