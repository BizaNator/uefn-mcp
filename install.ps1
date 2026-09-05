<#
.SYNOPSIS
  Bootstrap uefn-mcp onto a Windows UEFN workstation (clone + npm + printed MCP config).

.DESCRIPTION
  One-command installer for testers. Fetches or updates this repo into a stable
  default path, runs npm install, then prints:

    * the exact Cursor / Claude mcpServers JSON with the real absolute path to
      index.js (HOSTED_MCP_URL included; HOSTED_MCP_KEY is not required)
    * a short paste-to-agent prompt so Cursor/Claude can finish wiring

  This file is the script the site should serve as https://uefnmcp.com/install.ps1

    irm https://uefnmcp.com/install.ps1 | iex

  With a project (arms the in-editor relay via client\setup.ps1):

    iex "& { $(irm https://uefnmcp.com/install.ps1) } -ProjectPath C:\GameDev\UEFN\MyIsland"

  When this file is run from an existing checkout, that checkout is used unless
  -InstallDir is passed. When invoked via irm | iex, the default install dir is
  %LOCALAPPDATA%\uefn-mcp.

  Does not add a second remote mcpServers entry. First hosted call signs in
  via the system browser (OAuth). HOSTED_MCP_KEY is CI/override only.

.PARAMETER ProjectPath
  Optional UEFN project root (folder that contains the .uefnproject). When set,
  client\setup.ps1 is invoked after npm install (existing project-arming path).

.PARAMETER InstallDir
  Where to clone / update the repo. Default when bootstrapping via irm | iex:
  %LOCALAPPDATA%\uefn-mcp. Ignored in favor of this script's checkout unless
  you pass this switch explicitly from a checkout.

.PARAMETER RepoUrl
  Git remote to clone. Default: https://github.com/BizaNator/uefn-mcp.git

.PARAMETER Branch
  Branch to check out. Default: main

.PARAMETER HostedMcpUrl
  Written into the printed mcpServers env. Default: https://uefnmcp.com/mcp

.PARAMETER SkipNpm
  Skip npm install.

.PARAMETER SkipFetch
  Do not git clone / pull. Use the resolved checkout as-is.

.PARAMETER SkipSetup
  Do not run client\setup.ps1 even when -ProjectPath is set.

.PARAMETER PipelineRoot
  Forwarded to client\setup.ps1 when -ProjectPath is set.

.PARAMETER SharedScripts
  Forwarded to client\setup.ps1 when -ProjectPath is set.

.PARAMETER SharedScriptsRoot
  Forwarded to client\setup.ps1 when -ProjectPath is set.

.PARAMETER EditorExe
  Forwarded to client\setup.ps1 when -ProjectPath is set.

.PARAMETER RelayPort
  Forwarded to client\setup.ps1 when -ProjectPath is set.

.PARAMETER CuPort
  Forwarded to client\setup.ps1 when -ProjectPath is set.

.PARAMETER SkipTask
  Forwarded to client\setup.ps1 when -ProjectPath is set.

.EXAMPLE
  irm https://uefnmcp.com/install.ps1 | iex

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -ProjectPath C:\GameDev\UEFN\MyIsland
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
  [string]$ProjectPath,
  [string]$InstallDir,
  [string]$RepoUrl = 'https://github.com/BizaNator/uefn-mcp.git',
  [string]$Branch = 'main',
  [string]$HostedMcpUrl = 'https://uefnmcp.com/mcp',
  [switch]$SkipNpm,
  [switch]$SkipFetch,
  [switch]$SkipSetup,
  [string]$PipelineRoot,
  [switch]$SharedScripts,
  [string]$SharedScriptsRoot,
  [string]$EditorExe,
  [int]$RelayPort,
  [int]$CuPort,
  [switch]$SkipTask
)

$ErrorActionPreference = 'Stop'

# ---------------------------------------------------------------------------
# logging
# ---------------------------------------------------------------------------
$script:step = 0
function Step([string]$msg) { $script:step++; Write-Host ("`n[{0}] {1}" -f $script:step, $msg) -ForegroundColor Cyan }
function Ok([string]$msg)    { Write-Host ("    OK   {0}" -f $msg) -ForegroundColor Green }
function Info([string]$msg)  { Write-Host ("    ..   {0}" -f $msg) -ForegroundColor Gray }
function Warn([string]$msg)  { Write-Host ("    WARN {0}" -f $msg) -ForegroundColor Yellow }
function Fail([string]$msg)  { Write-Host ("    FAIL {0}" -f $msg) -ForegroundColor Red }

function Get-DefaultInstallDir {
  if ($env:LOCALAPPDATA) { return (Join-Path $env:LOCALAPPDATA 'uefn-mcp') }
  if ($env:USERPROFILE) {
    return (Join-Path (Join-Path $env:USERPROFILE 'AppData\Local') 'uefn-mcp')
  }
  return (Join-Path (Get-Location) 'uefn-mcp')
}

# $PSCommandPath is empty under `irm | iex`. Do not read MyInvocation inside a
# function — that would be the function, not the script file.
$script:ScriptPath = $PSCommandPath
if (-not $script:ScriptPath) { $script:ScriptPath = $MyInvocation.MyCommand.Path }

function Get-RunningCheckout {
  if (-not $script:ScriptPath) { return $null }
  $here = Split-Path -Parent $script:ScriptPath
  $index = Join-Path $here 'index.js'
  $pkg = Join-Path $here 'package.json'
  if ((Test-Path -LiteralPath $index) -and (Test-Path -LiteralPath $pkg)) { return $here }
  return $null
}

function Test-Node18 {
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if (-not $cmd) { return $false }
  $raw = & node -p "process.versions.node" 2>$null
  if (-not $raw) { return $false }
  $major = 0
  if ($raw -match '^(\d+)') { $major = [int]$Matches[1] }
  return ($major -ge 18)
}

function ConvertTo-JsonPath([string]$p) {
  return ([System.IO.Path]::GetFullPath($p) -replace '\\', '/')
}

function Write-FallbackMcpConfig {
  param(
    [string]$IndexJs,
    [string]$RepoRoot,
    [string]$Project,
    [string]$HostedUrl
  )
  $indexJson = ConvertTo-JsonPath $IndexJs
  $repoJson = ConvertTo-JsonPath $RepoRoot
  $envLines = @(
    '        "HOSTED_MCP_URL": "' + $HostedUrl + '"'
  )
  $projectLine = 'UEFN project path is not set yet — ask me for the folder that contains the .uefnproject.'
  $setupCmd = 'powershell -NoProfile -ExecutionPolicy Bypass -File "' + $repoJson + '/client/setup.ps1" -ProjectPath <UEFN project root>'
  if ($Project) {
    $projJson = ConvertTo-JsonPath $Project
    $verseJson = ConvertTo-JsonPath (Join-Path $Project 'Content\Verse')
    $envLines += '        "UEFN_PROJECT_PATH": "' + $projJson + '"'
    $envLines += '        "UEFN_PROJECT_ROOT": "' + $verseJson + '"'
    $projectLine = 'UEFN project (from the installer): ' + $projJson
    $setupCmd = 'powershell -NoProfile -ExecutionPolicy Bypass -File "' + $repoJson + '/client/setup.ps1" -ProjectPath "' + $projJson + '"'
  }
  $json = @"
{
  "mcpServers": {
    "uefn-mcp": {
      "command": "node",
      "args": ["$indexJson"],
      "env": {
$($envLines -join ",`n")
      }
    }
  }
}
"@
  Write-Host '======== mcpServers JSON (one stdio server — paste into Cursor / Claude) ========' -ForegroundColor Magenta
  Write-Host $json
  Write-Host '======== paste-to-agent (copy into Cursor / Claude) ========' -ForegroundColor Magenta
  Write-Host @"
I just installed the uefn-mcp stdio server on this Windows UEFN workstation.

Checkout: $repoJson
Stdio entry: $indexJson
$projectLine

Please finish wiring:
1. Add the mcpServers JSON below to Cursor/Claude — ONE stdio server only.
   Do NOT add a second remote server for https://uefnmcp.com/mcp.
2. HOSTED_MCP_URL is $HostedUrl. First hosted call opens the system browser (OAuth). Do not set HOSTED_MCP_KEY unless this is CI.
3. If UEFN_PROJECT_PATH is missing, set it to my project root and UEFN_PROJECT_ROOT to Content/Verse (or Plugins/<Plugin>/Content/Verse).
4. To arm the in-editor relay + CU bridge, run:
   $setupCmd
5. Verify with the client_status tool (or npm run doctor -- -ProjectPath <project>).

$json
"@
  Write-Host '======== end ========' -ForegroundColor Magenta
}

function Invoke-Git {
  param([string[]]$GitArgs)
  $prev = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    & git @GitArgs
    return $LASTEXITCODE
  } finally {
    $ErrorActionPreference = $prev
  }
}

# irm | iex cannot pass -ProjectPath; honor the same env setup.ps1 / MCP use.
if (-not $ProjectPath) { $ProjectPath = $env:UEFN_PROJECT_PATH }

$installDirExplicit = $PSBoundParameters.ContainsKey('InstallDir') -and [string]::IsNullOrWhiteSpace($InstallDir) -eq $false
$checkout = Get-RunningCheckout
if (-not $InstallDir) { $InstallDir = Get-DefaultInstallDir }

if ($checkout -and -not $installDirExplicit) {
  $RepoRoot = $checkout
  $bootstrapping = $false
} else {
  $RepoRoot = $InstallDir
  $bootstrapping = $true
}

Write-Host '=== uefn-mcp workstation bootstrap ===' -ForegroundColor Magenta
Info ("install dir : {0}" -f $RepoRoot)
Info ("repo url    : {0}" -f $RepoUrl)
Info ("branch      : {0}" -f $Branch)
Info ("hosted url  : {0}" -f $HostedMcpUrl)
if ($ProjectPath) { Info ("project     : {0}" -f $ProjectPath) }
if ($checkout -and -not $installDirExplicit) {
  Info 'mode        : existing checkout (pass -InstallDir to clone elsewhere)'
} else {
  Info 'mode        : fetch/update into the default install path'
}

# ---------------------------------------------------------------------------
# prereqs
# ---------------------------------------------------------------------------
Step 'Check Node 18+ and Git'

if (-not (Test-Node18)) {
  Fail 'Node.js 18+ is required (node not on PATH, or version < 18).'
  throw 'Install Node.js 18 or later, then re-run.'
}
Ok ("node {0}" -f (& node -p "process.versions.node"))

$needGit = $bootstrapping -and -not $SkipFetch
if ($needGit) {
  if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    Fail 'Git is required to fetch the repo (install Git for Windows).'
    throw 'Git not on PATH.'
  }
  Ok 'git on PATH'
} else {
  Info 'git not required for this run'
}

# ---------------------------------------------------------------------------
# fetch / update
# ---------------------------------------------------------------------------
Step 'Fetch or update the uefn-mcp checkout'

if ($SkipFetch) {
  Info 'skipped (-SkipFetch)'
} elseif (-not $bootstrapping) {
  $gitDir = Join-Path $RepoRoot '.git'
  if (Test-Path -LiteralPath $gitDir) {
    if ($PSCmdlet.ShouldProcess($RepoRoot, "git pull --ff-only origin $Branch")) {
      Info "updating existing checkout $RepoRoot"
      $code = Invoke-Git @('-C', $RepoRoot, 'fetch', 'origin', $Branch)
      if ($code -ne 0) { Warn "git fetch returned $code — continuing with the files that are here" }
      else {
        $code = Invoke-Git @('-C', $RepoRoot, 'merge', '--ff-only', "origin/$Branch")
        if ($code -eq 0) { Ok "updated $RepoRoot ($Branch)" }
        else { Warn "git merge --ff-only returned $code — leaving the checkout as-is (local commits/changes)" }
      }
    } else {
      Info "(WhatIf) would git pull --ff-only in $RepoRoot"
    }
  } else {
    Info "checkout has no .git — using files in $RepoRoot as-is"
  }
} else {
  $gitDir = Join-Path $RepoRoot '.git'
  if (Test-Path -LiteralPath $gitDir) {
    if ($PSCmdlet.ShouldProcess($RepoRoot, "git pull --ff-only origin $Branch")) {
      Info "updating $RepoRoot"
      $code = Invoke-Git @('-C', $RepoRoot, 'fetch', 'origin', $Branch)
      if ($code -ne 0) { Warn "git fetch returned $code — continuing with the files that are here" }
      else {
        $code = Invoke-Git @('-C', $RepoRoot, 'merge', '--ff-only', "origin/$Branch")
        if ($code -eq 0) { Ok "updated $RepoRoot ($Branch)" }
        else { Warn "git merge --ff-only returned $code — leaving the checkout as-is" }
      }
    } else {
      Info "(WhatIf) would git pull --ff-only in $RepoRoot"
    }
  } else {
    $parent = Split-Path -Parent $RepoRoot
    if ($parent -and -not (Test-Path -LiteralPath $parent)) {
      if ($PSCmdlet.ShouldProcess($parent, 'create parent directory')) {
        New-Item -ItemType Directory -Force -Path $parent | Out-Null
      }
    }

    $oauthName = 'hosted-mcp-oauth.json'
    $oauthPath = Join-Path $RepoRoot $oauthName
    $oauthBackup = $null
    $dirExists = Test-Path -LiteralPath $RepoRoot
    $extraItems = @()
    if ($dirExists) {
      $extraItems = @(Get-ChildItem -LiteralPath $RepoRoot -Force | Where-Object { $_.Name -ne $oauthName })
    }

    if ($dirExists -and $extraItems.Count -gt 0) {
      $looksLikeRepo = (Test-Path -LiteralPath (Join-Path $RepoRoot 'index.js')) -and (Test-Path -LiteralPath (Join-Path $RepoRoot 'package.json'))
      if ($looksLikeRepo) {
        Info "using existing unpacked checkout at $RepoRoot (no .git — skip clone)"
      } else {
        Fail "$RepoRoot is not empty and is not a uefn-mcp checkout."
        throw "Pass -InstallDir to pick an empty folder, or remove leftover files in $RepoRoot"
      }
    } elseif ($PSCmdlet.ShouldProcess($RepoRoot, "git clone $RepoUrl")) {
      if ($dirExists -and (Test-Path -LiteralPath $oauthPath)) {
        $oauthBackup = Join-Path $env:TEMP ('uefn-mcp-oauth-' + [guid]::NewGuid().ToString() + '.json')
        Copy-Item -LiteralPath $oauthPath -Destination $oauthBackup -Force
        Remove-Item -LiteralPath $oauthPath -Force
        Info 'set aside existing hosted-mcp-oauth.json for the clone'
      }
      if ($dirExists) {
        $still = @(Get-ChildItem -LiteralPath $RepoRoot -Force)
        if ($still.Count -eq 0) {
          Remove-Item -LiteralPath $RepoRoot -Force
        }
      }
      $code = Invoke-Git @('clone', '--branch', $Branch, '--single-branch', $RepoUrl, $RepoRoot)
      if ($code -ne 0) {
        if ($oauthBackup -and -not (Test-Path -LiteralPath $oauthPath)) {
          New-Item -ItemType Directory -Force -Path $RepoRoot | Out-Null
          Copy-Item -LiteralPath $oauthBackup -Destination $oauthPath -Force
        }
        throw "git clone failed (exit $code). Check that Git can reach $RepoUrl"
      }
      if ($oauthBackup -and (Test-Path -LiteralPath $oauthBackup)) {
        Copy-Item -LiteralPath $oauthBackup -Destination (Join-Path $RepoRoot $oauthName) -Force
        Ok 'restored hosted-mcp-oauth.json'
      }
      Ok "cloned $RepoUrl -> $RepoRoot"
    } else {
      Info "(WhatIf) would git clone $RepoUrl $RepoRoot"
    }
  }
}

$indexJs = Join-Path $RepoRoot 'index.js'
if (-not $WhatIfPreference -and -not (Test-Path -LiteralPath $indexJs)) {
  throw "index.js missing after fetch: $indexJs"
}

# ---------------------------------------------------------------------------
# npm install
# ---------------------------------------------------------------------------
Step 'npm install'

if ($SkipNpm) {
  Info 'skipped (-SkipNpm)'
} elseif (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
  Warn "npm not on PATH — install Node 18+ then run 'npm install' in $RepoRoot"
} elseif ($PSCmdlet.ShouldProcess($RepoRoot, 'npm install')) {
  Push-Location $RepoRoot
  try {
    $prev = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try { & npm install } finally { $ErrorActionPreference = $prev }
    if ($LASTEXITCODE -eq 0) { Ok "node deps installed in $RepoRoot" }
    else { Warn "npm install returned $LASTEXITCODE" }
  } finally { Pop-Location }
} else {
  Info "(WhatIf) would npm install in $RepoRoot"
}

# ---------------------------------------------------------------------------
# optional project arming (existing client\setup.ps1 path)
# ---------------------------------------------------------------------------
if ($ProjectPath -and -not $SkipSetup) {
  Step 'Arm the UEFN project (client\setup.ps1)'
  $setup = Join-Path $RepoRoot 'client\setup.ps1'
  if (-not (Test-Path -LiteralPath $setup)) {
    Warn "client\setup.ps1 not found at $setup — skip project arming"
  } else {
    $setupArgs = @{
      ProjectPath = $ProjectPath
      SkipNpm     = $true
    }
    if ($PipelineRoot) { $setupArgs.PipelineRoot = $PipelineRoot }
    if ($SharedScripts) { $setupArgs.SharedScripts = $true }
    if ($SharedScriptsRoot) { $setupArgs.SharedScriptsRoot = $SharedScriptsRoot }
    if ($EditorExe) { $setupArgs.EditorExe = $EditorExe }
    if ($PSBoundParameters.ContainsKey('RelayPort')) { $setupArgs.RelayPort = $RelayPort }
    if ($PSBoundParameters.ContainsKey('CuPort')) { $setupArgs.CuPort = $CuPort }
    if ($SkipTask) { $setupArgs.SkipTask = $true }
    if ($WhatIfPreference) { $setupArgs.WhatIf = $true }
    Info "client\setup.ps1 -ProjectPath $ProjectPath"
    & $setup @setupArgs
  }
} elseif ($ProjectPath -and $SkipSetup) {
  Step 'Arm the UEFN project (client\setup.ps1)'
  Info 'skipped (-SkipSetup)'
}

# ---------------------------------------------------------------------------
# printed mcp.json + paste-to-agent
# ---------------------------------------------------------------------------
Step 'Print mcpServers JSON + paste-to-agent prompt'

$printer = Join-Path $RepoRoot 'scripts\print-mcp-config.mjs'
$printed = $false
if ((Test-Path -LiteralPath $printer) -and (Get-Command node -ErrorAction SilentlyContinue) -and -not $WhatIfPreference) {
  $printArgs = @($printer, '--index', $indexJs, '--hosted-url', $HostedMcpUrl, '--repo', $RepoRoot)
  if ($ProjectPath) { $printArgs += @('--project', $ProjectPath) }
  $prev = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    & node @printArgs
    if ($LASTEXITCODE -eq 0) { $printed = $true; Ok 'printed from scripts/print-mcp-config.mjs' }
    else { Warn "print-mcp-config.mjs exited $LASTEXITCODE — using built-in printer" }
  } finally {
    $ErrorActionPreference = $prev
  }
}

if (-not $printed) {
  if ($WhatIfPreference -and -not (Test-Path -LiteralPath $indexJs)) {
    Info "(WhatIf) would print mcpServers JSON for $indexJs"
  } else {
    Write-FallbackMcpConfig -IndexJs $indexJs -RepoRoot $RepoRoot -Project $ProjectPath -HostedUrl $HostedMcpUrl
  }
}

Write-Host ''
Write-Host 'ONE stdio server only. Do not add a second mcpServers remote entry for uefnmcp.com.' -ForegroundColor Gray
Write-Host 'Sign in once: the first hosted call opens the system browser (Discord/OpenAuth).' -ForegroundColor Gray
Write-Host 'HOSTED_MCP_KEY is a CI/override only — do not paste it for normal setup.' -ForegroundColor Gray
Write-Host "Default checkout: $(Get-DefaultInstallDir)" -ForegroundColor Gray
Write-Host 'Done.' -ForegroundColor Green
