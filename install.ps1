<#
.SYNOPSIS
  Bootstrap uefn-mcp onto a Windows UEFN workstation (clone + npm + CONNECT.md).

.DESCRIPTION
  One-command installer for testers. Fetches or updates this repo into a stable
  default path, runs npm install, then:

    * writes the full paste-to-agent brief to <checkout>\CONNECT.md
      (and <island>\UEFN-MCP-CONNECT.md when -ProjectPath is set)
    * prints a one-line paste-to-agent that points at that file
    * when -ProjectPath is set: merge-write <island>/.mcp.json and
      <island>/.cursor/mcp.json (uefn-mcp stdio + Epic HTTP). The brief
      says verify those files rather than hand-author. -VerbosePaste
      dumps the old full brief to the console.

  This file is the script the site should serve as https://uefnmcp.com/install.ps1

    irm https://uefnmcp.com/install.ps1 | iex

  With a project (arms the in-editor relay via client\setup.ps1):

    iex "& { $(irm https://uefnmcp.com/install.ps1) } -ProjectPath C:\GameDev\UEFN\MyIsland"

  When this file is run from an existing checkout, that checkout is used unless
  -InstallDir is passed. When invoked via irm | iex, the default install dir is
  %LOCALAPPDATA%\uefn-mcp.

  The public default repository does not require a GitHub login. The installer
  can use Git for a first checkout or an existing authenticated GitHub CLI.
  Updates prefer `git fetch origin` + `git merge --ff-only origin/main`. Do NOT run
  `gh repo sync .` or `gh repo sync <filesystem-path>` -- gh's destination
  is owner/repo, and BizaNator/uefn-mcp is not a fork (no parent to sync).
  When git cannot fetch a GitHub remote, retry over HTTPS with a `gh auth token`
  extra header. Fetch never syncs a branch. Refuse detached/non-target branches,
  tracked changes, local commits, and failed merges without discarding work.

  Update an existing box without re-arming a project:

    powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -UpdateOnly
    npm run update

  Daily scheduled update is OPT-IN only (-RegisterDailyUpdate). Never ONSTART.

  Does not add a second remote mcpServers entry. First hosted call signs in
  via the system browser (OAuth). HOSTED_MCP_KEY is CI/override only.

.PARAMETER ProjectPath
  Optional UEFN project root (folder that contains the .uefnproject). When set,
  client\setup.ps1 is invoked after npm install (existing project-arming path).

.PARAMETER InstallDir
  Where to clone / update the repo. Default when bootstrapping via irm | iex:
  %LOCALAPPDATA%\uefn-mcp. Ignored in favor of this script's checkout unless
  you pass this switch explicitly from a checkout.

.PARAMETER Repo
  GitHub owner/name for `gh repo clone`. Default: BizaNator/uefn-mcp

.PARAMETER RepoUrl
  Git remote used for the direct Git clone.
  Default: https://github.com/BizaNator/uefn-mcp.git

.PARAMETER Branch
  Branch to check out. Default: main

.PARAMETER HostedMcpUrl
  Written into the printed mcpServers env. Default: https://uefnmcp.com/mcp

.PARAMETER EpicMcpUrl
  Loopback Epic HTTP MCP URL written as uefn-epic. Valkyrie is the internal
  name for Epic's UEFN MCP toolsets (Toolset Registry). Setup default:
  http://127.0.0.1:8010/mcp (Epic's documented default is http://127.0.0.1:8000/mcp).
  Forwarded to setup.ps1.

.PARAMETER SkipNpm
  Skip npm install.

.PARAMETER SkipFetch
  Use the resolved checkout as-is without checking GitHub.

.PARAMETER UseGit
  Use Git instead of the checksum-verified public release archive for a new checkout.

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
  Forwarded to client\setup.ps1 when -ProjectPath is set. Redundant after VISL-440:
  setup.ps1 no longer registers UEFN-Watchdog unless you opt in.

.PARAMETER RegisterWatchdog
  Forwarded to client\setup.ps1. Opt-in crash-recovery scheduled task (every 3 min).
  Desktop installs should leave this off.

.PARAMETER RegisterStartupTask
  Same as -RegisterWatchdog (VISL-440 name). Forwarded to client\setup.ps1.

.PARAMETER HeadlessWorker
  Forwarded to client\setup.ps1 as the watchdog opt-in. Does NOT stamp
  provision_worker.cmd ONSTART tasks -- those stay /registerstartup on that script.

.PARAMETER UpdateOnly
  Update the installed public release or fast-forward to origin/<Branch>, then run npm install only if the lockfile
  changed, report the active version, then exit. Does not arm a project and does not
  write CONNECT.md / print the paste-to-agent one-liner unless -ProjectPath
  is also given.

.PARAMETER RegisterDailyUpdate
  OPT-IN (VISL-444): create the UEFN-MCP-Update scheduled task (/SC DAILY)
  that runs this script -UpdateOnly. Desktop default is off. Same bar as
  VISL-440 -- never created by irm | iex. Never uses the ONSTART trigger.

.PARAMETER NoBackgroundPresence
  Skip the background presence start. By default (owner decision, 10 Dec 2026) the
  installer adds a per-user sign-in entry (HKCU Run, value UEFN-MCP-Presence; no
  administrator rights) that runs scripts\presence.mjs hidden, and starts it now.
  It keeps this PC on every Studio's Machines page and the editor connector up with
  no agent app open. It does nothing until a hosted sign-in exists and never opens
  the browser. Sends no IP address, user name or file path. Remove later with
  -NoBackgroundPresence (deletes the entry and keeps it off on future updates)
  or set UEFN_MACHINE_PRESENCE=0. The PC owner's saved setting also survives updates.

.PARAMETER VerbosePaste
  Dump the full mcpServers JSON + paste-to-agent brief to the console
  (old default). Without this switch, the brief is written to CONNECT.md
  and stdout is the one-liner that points at that file.

.PARAMETER Agents
  Which desktop agents to register. Default: claude and cursor, plus codex
  when codex is on PATH. Pass an explicit list to override, for example
  -Agents claude,cursor,codex. Codex registration runs
  codex mcp add uefn-mcp --env UEFN_MCP_TOOLSETS=all --env HOSTED_MCP_URL=... --env UEFN_PROJECT_PATH=... -- node index.js
  and, if that command is missing or fails, merge-writes [mcp_servers.uefn-mcp]
  into ~/.codex/config.toml without removing other entries.

.EXAMPLE
  irm https://uefnmcp.com/install.ps1 | iex

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -ProjectPath C:\GameDev\UEFN\MyIsland
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
  [string]$ProjectPath,
  [string]$InstallDir,
  [string]$Repo = 'BizaNator/uefn-mcp',
  [string]$RepoUrl = 'https://github.com/BizaNator/uefn-mcp.git',
  [string]$Branch = 'main',
  [string]$HostedMcpUrl = 'https://uefnmcp.com/mcp',
  [string]$EpicMcpUrl = 'http://127.0.0.1:8010/mcp',
  [switch]$SkipNpm,
  [switch]$SkipFetch,
  [switch]$UseGit,
  [switch]$SkipSetup,
  [string]$PipelineRoot,
  [switch]$SharedScripts,
  [string]$SharedScriptsRoot,
  [string]$EditorExe,
  [int]$RelayPort,
  [int]$CuPort,
  [switch]$SkipTask,
  [switch]$RegisterWatchdog,
  [switch]$RegisterStartupTask,
  [switch]$HeadlessWorker,
  [switch]$UpdateOnly,
  [switch]$RegisterDailyUpdate,
  [switch]$VerbosePaste,
  [switch]$NoBackgroundPresence,
  [string]$PresenceUpdateExchange,
  [string[]]$Agents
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
# function -- that would be the function, not the script file.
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
    [string]$HostedUrl,
    [switch]$VerbosePaste
  )
  $indexJson = ConvertTo-JsonPath $IndexJs
  $repoJson = ConvertTo-JsonPath $RepoRoot
  $envLines = @(
    '        "HOSTED_MCP_URL": "' + $HostedUrl + '"'
  )
  $projectLine = @(
    'UEFN project path is not set yet.'
    'STOP. Ask the human once for the absolute path to the folder that contains the .uefnproject (UEFN island). That is NOT an Unreal .uproject. Do not guess. After they answer, continue the numbered steps.'
  ) -join "`n"
  $setupCmd = 'powershell -NoProfile -ExecutionPolicy Bypass -File "' + $repoJson + '/client/setup.ps1" -ProjectPath "<absolute path to the folder that contains the .uefnproject>"'
  $epicUrl = if ($EpicMcpUrl) { $EpicMcpUrl } else { 'http://127.0.0.1:8010/mcp' }
  if ($Project) {
    $projJson = ConvertTo-JsonPath $Project
    $contentJson = ConvertTo-JsonPath (Join-Path $Project 'Content')
    $verseJson = ConvertTo-JsonPath (Join-Path $Project 'Content\Verse')
    $projName = Split-Path -Leaf ($Project.TrimEnd('\', '/'))
    $envLines += '        "UEFN_PROJECT_PATH": "' + $projJson + '"'
    $envLines += '        "UEFN_CONTENT_ROOT": "' + $contentJson + '"'
    $envLines += '        "UEFN_PROJECT_ROOT": "' + $verseJson + '"'
    $envLines += '        "UEFN_PROJECT_NAME": "' + $projName + '"'
    $digestHint = '%LOCALAPPDATA%/UnrealEditorFortnite/Saved/VerseProject/' + $projName
    if ($env:LOCALAPPDATA) {
      $digestJson = ConvertTo-JsonPath (Join-Path $env:LOCALAPPDATA "UnrealEditorFortnite\Saved\VerseProject\$projName")
      $envLines += '        "UEFN_DIGEST_DIR": "' + $digestJson + '"'
      $digestHint = $digestJson
    }
    $projectLine = @(
      'Installer --project path: ' + $projJson
      'Use that path after the human confirms it is the folder that contains the .uefnproject (UEFN island, NOT an Unreal .uproject).'
      'Epic-enforced authored / import root is Content, not the island root: UEFN_CONTENT_ROOT=' + $contentJson + '. Imports outside Content can appear in the editor but fail validation.'
      'Content/Verse is this product''s Verse-source convention (UEFN_PROJECT_ROOT), not an Epic requirement. Do not treat Verse as the project root. Do not import assets into the Verse folder -- props/UMG/uassets belong elsewhere under Content.'
      'Pin local digest discovery to this island: UEFN_PROJECT_NAME=' + $projName + ' and UEFN_DIGEST_DIR=' + $digestHint + '. Override UEFN_DIGEST_DIR only if this editor''s Saved\VerseProject is not under this machine''s LocalAppData.'
    ) -join "`n"
    $setupCmd = 'powershell -NoProfile -ExecutionPolicy Bypass -File "' + $repoJson + '/client/setup.ps1" -ProjectPath "' + $projJson + '"'
  } else {
    $projectLine = @(
      $projectLine
      'After the island path is known, also set UEFN_CONTENT_ROOT to that folder''s Content (Epic-enforced authored / import root -- never the island root), UEFN_PROJECT_NAME to that folder''s basename, and UEFN_DIGEST_DIR to %LOCALAPPDATA%/UnrealEditorFortnite/Saved/VerseProject/<name>. Override UEFN_DIGEST_DIR only if the editor uses a custom LocalAppData. UEFN_PROJECT_ROOT defaults to Content/Verse -- a Biloxi/uefn-mcp Verse-source convention, not an Epic layout. Do not import assets into Verse.'
    ) -join "`n"
  }
  $codexAdd = 'codex mcp add uefn-mcp --env UEFN_MCP_TOOLSETS=all --env HOSTED_MCP_URL=' + $HostedUrl
  if ($Project) {
    $codexAdd += ' --env UEFN_PROJECT_PATH=' + (ConvertTo-JsonPath $Project)
  }
  $codexAdd += ' -- node ' + $indexJson
  $codexLine = '   - Codex: ' + $codexAdd + '. If that command is missing or fails, merge-write ~/.codex/config.toml [mcp_servers.uefn-mcp] and [mcp_servers.uefn-mcp.env]. Do not remove other entries. Do not add a second remote server for https://uefnmcp.com/mcp.'
  # Build JSON and the paste brief with single-quoted / concatenated lines.
  # Expandable here-strings (@") plus embedded ASCII quotes break Windows
  # PowerShell 5.1 parse (cascade: missing terminator at Default checkout).
  $json = @(
    '{',
    '  "mcpServers": {',
    '    "uefn-mcp": {',
    '      "command": "node",',
    '      "args": ["' + $indexJson + '"],',
    '      "env": {',
    ($envLines -join ",`n"),
    '      }',
    '    },',
    '    "uefn-epic": {',
    '      "type": "http",',
    '      "url": "' + $epicUrl + '"',
    '    }',
    '  }',
    '}'
  ) -join "`n"
  $wroteIsland = $false
  if ($Project) {
    $islandMcp = Join-Path $Project '.mcp.json'
    if (Test-Path -LiteralPath $islandMcp) { $wroteIsland = $true }
  }
  $configStep = if ($wroteIsland) {
    @(
      '2. Setup already wrote <island>/.mcp.json and <island>/.cursor/mcp.json. VERIFY those files (do not hand-author JSON from scratch):'
      '   - uefn-mcp stdio with UEFN_PROJECT_PATH, UEFN_CONTENT_ROOT, UEFN_PROJECT_ROOT, UEFN_PROJECT_NAME, UEFN_DIGEST_DIR, HOSTED_MCP_URL.'
      '   - uefn-epic type http -> ' + $epicUrl + ' (not hosted; not uefnmcp.com).'
      '   Claude Code: project-root .mcp.json. Cursor: .cursor/mcp.json (same JSON).'
      $codexLine
    ) -join "`n"
  } else {
    @(
      '2. Write the mcpServers JSON at the bottom of this brief (fill UEFN_PROJECT_PATH, UEFN_CONTENT_ROOT, UEFN_PROJECT_ROOT, UEFN_PROJECT_NAME, and UEFN_DIGEST_DIR once the island path is known), or re-run setup.ps1 so the installer writes it:'
      '   - Claude Code: project-root .mcp.json, or ``claude mcp add`` equivalent with the same env.'
      '   - Cursor: .cursor/mcp.json (same JSON). Setup writes both files when a project is selected.'
      $codexLine
    ) -join "`n"
  }
  $jsonHeading = if ($wroteIsland) {
    'already written -- verify; do not look for a separate installer printout'
  } else {
    'complete -- write this; do not look for a separate installer printout'
  }
  $brief = @(
    'Finish wiring uefn-mcp on this Windows UEFN workstation. This brief is self-contained -- follow it. Do not invent parallel seat onboard flows, do not load an onboard-uefn-seat skill, and do not guess paths. Stick to uefn-mcp setup / doctor.',
    '',
    ('Checkout: ' + $repoJson),
    ('Stdio entry: ' + $indexJson),
    $projectLine,
    '',
    'Rules:',
    '- ONE stdio server (uefn-mcp in the JSON below) plus the official Epic HTTP peer (uefn-epic). Do NOT add a second remote server for https://uefnmcp.com/mcp.',
    '- Codex uses that same stdio server (codex mcp add, or [mcp_servers.uefn-mcp] in ~/.codex/config.toml). Do NOT add a second remote server for https://uefnmcp.com/mcp.',
    ('- OAuth-first: HOSTED_MCP_URL is ' + $HostedUrl + '. First hosted call opens the system browser (OAuth). Do not set HOSTED_MCP_KEY unless this is CI.'),
    '- UEFN_PROJECT_PATH = the island folder (contains .uefnproject). UEFN_CONTENT_ROOT = that folder''s Content -- the Epic-enforced authored / import root. Never treat the island root as the place to drop imported assets.',
    '- UEFN_PROJECT_ROOT defaults to Content/Verse (or Plugins/<Plugin>/Content/Verse). That subfolder is a Biloxi/uefn-mcp Verse-source convention, not an Epic requirement. Do not treat Verse as the project root. Do not import assets into the Verse folder -- props/UMG/uassets belong elsewhere under Content.',
    '- UEFN_PROJECT_NAME = that folder''s basename. UEFN_DIGEST_DIR = %LOCALAPPDATA%/UnrealEditorFortnite/Saved/VerseProject/<name> so BuiltIn + Assets digests pin to this island, not the first folder under Saved\VerseProject. Override UEFN_DIGEST_DIR if the editor uses a custom LocalAppData.',
    ('- Setup configures Epic''s server to auto-start on ' + $epicUrl + ' (Epic''s documented default is http://127.0.0.1:8000/mcp). Setup merge-writes EditorPerProjectUserSettings.ini bAutoStartServer, ServerPortNumber, and ServerUrlPath to match. -ModelContextProtocolPort does not work. call_epic_mcp is loopback-only and runs as part of the authenticated LAN session (no unauthenticated path).'),
    '',
    'Do this, in order:',
    '1. Project path: if missing, STOP and ask once for the absolute path to the folder that contains the .uefnproject (UEFN, not Unreal .uproject). If a path is printed above, confirm it, then continue. Do not invent a path.',
    $configStep,
    '3. After the project path is known, arm the in-editor Python relay + CU bridge (and let setup merge-write .mcp.json if it has not already):',
    ('   ' + $setupCmd),
    '4. Call launch_editor to open that same project in UEFN so Python + relay arm on launch; do not wait for a human.',
    '5. Verify with the client_status tool, then a hosted search (search_hosted_kb). The first hosted call opens the browser for OAuth -- that is expected. Optional: npm run doctor -- -ProjectPath <project>.',
    '6. Toolsets: core (incl. run_editor_python and call_epic_mcp) plus verse, scene, session and ui are listed by default (UEFN_MCP_TOOLSETS=verse,scene,session,ui), locally and over LAN. For other groups (audio, materials, fab, performance, epic-update, ...) call list_toolsets then enable_toolset(...) before the task, in every new session. Codex is registered with UEFN_MCP_TOOLSETS=all. Setup configures Epic''s server to auto-start on 127.0.0.1:8010/mcp (Epic''s documented default is http://127.0.0.1:8000/mcp). Valkyrie is the internal name for Epic''s UEFN MCP toolsets (Toolset Registry). Epic''s server (uefn-epic) is separate (Scene Graph entities, UMG widget trees, @editable wiring): use it as the second uefn-epic server locally, or through call_epic_mcp, which is loopback-only and runs as part of the authenticated LAN session (no unauthenticated path). Prefer uefn-mcp for Python, compile, place/select, playtest and computer use.',
    '',
    ('----- mcpServers JSON (' + $jsonHeading + ') -----'),
    $json,
    '----- end mcpServers JSON -----'
  ) -join "`n"
  $connectPath = Join-Path $RepoRoot 'CONNECT.md'
  [System.IO.File]::WriteAllText($connectPath, ($brief + "`n"))
  if ($wroteIsland) {
    Write-Host ('Wrote ' + (Join-Path $Project '.mcp.json'))
    Write-Host ('Wrote ' + (Join-Path $Project '.cursor\mcp.json'))
  }
  Write-Host ('Wrote ' + $connectPath)
  if ($Project -and (Test-Path -LiteralPath $Project)) {
    $islandConnect = Join-Path $Project 'UEFN-MCP-CONNECT.md'
    [System.IO.File]::WriteAllText($islandConnect, ($brief + "`n"))
    Write-Host ('Wrote ' + $islandConnect)
  }
  $oneLiner = 'Read ' + $connectPath + ' and configure UEFN-MCP according to those instructions.'
  Write-Host ''
  Write-Host $oneLiner -ForegroundColor Magenta
  if ($VerbosePaste) {
    Write-Host '======== mcpServers JSON (stdio uefn-mcp + Epic HTTP peer -- paste into Cursor / Claude / Codex) ========' -ForegroundColor Magenta
    Write-Host $json
    Write-Host '======== paste-to-agent (copy into Cursor / Claude / Codex) ========' -ForegroundColor Magenta
    Write-Host $brief
    Write-Host '======== end ========' -ForegroundColor Magenta
  }
}

function Get-DefaultAgentList {
  # Comma-separated so a one-name result is not unwrapped by the pipeline.
  $list = 'claude,cursor'
  if (Get-Command codex -ErrorAction SilentlyContinue) { $list += ',codex' }
  return $list
}

function Expand-AgentTokens {
  param([string[]]$Requested)
  $known = @('claude', 'cursor', 'codex')
  $seen = @{}
  $out = New-Object System.Collections.Generic.List[string]
  foreach ($raw in $Requested) {
    foreach ($part in ($raw -split ',')) {
      $name = $part.Trim().ToLowerInvariant()
      if (-not $name) { continue }
      if ($known -notcontains $name) {
        Warn ('unknown -Agents value ignored: ' + $name)
        continue
      }
      if (-not $seen.ContainsKey($name)) {
        $seen[$name] = $true
        $out.Add($name)
      }
    }
  }
  return ($out -join ',')
}

function Register-CodexStdioServer {
  param(
    [string]$IndexJs,
    [string]$HostedUrl,
    [string]$Project,
    [string]$RepoRoot
  )
  if ($WhatIfPreference) {
    Info '(WhatIf) would register Codex stdio server uefn-mcp'
    return
  }
  $added = $false
  if (Get-Command codex -ErrorAction SilentlyContinue) {
    $codexArgs = @('mcp', 'add', 'uefn-mcp', '--env', 'UEFN_MCP_TOOLSETS=all', '--env', ('HOSTED_MCP_URL=' + $HostedUrl))
    if ($Project) {
      $codexArgs += @('--env', ('UEFN_PROJECT_PATH=' + (ConvertTo-JsonPath $Project)))
    }
    $codexArgs += @('--', 'node', (ConvertTo-JsonPath $IndexJs))
    Info ('codex ' + ($codexArgs -join ' '))
    $prev = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
      & codex @codexArgs
      if ($LASTEXITCODE -eq 0) {
        $added = $true
        Ok 'registered uefn-mcp with codex mcp add'
      } else {
        Warn ('codex mcp add exited ' + $LASTEXITCODE + ' -- merge-writing config.toml')
      }
    } finally {
      $ErrorActionPreference = $prev
    }
  } else {
    Info 'codex not on PATH -- merge-writing ~/.codex/config.toml'
  }
  if ($added) { return }
  $merger = Join-Path $RepoRoot 'scripts\merge-codex-mcp.mjs'
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Warn 'node not on PATH -- could not merge-write Codex config.toml'
    return
  }
  if (-not (Test-Path -LiteralPath $merger)) {
    Warn ('missing ' + $merger)
    return
  }
  $mergeArgs = @($merger, '--index', $IndexJs, '--hosted-url', $HostedUrl)
  if ($Project) { $mergeArgs += @('--project', $Project) }
  $prev = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    & node @mergeArgs
    if ($LASTEXITCODE -eq 0) { Ok 'merge-wrote [mcp_servers.uefn-mcp] in Codex config.toml' }
    else { Warn ('merge-codex-mcp.mjs exited ' + $LASTEXITCODE) }
  } finally {
    $ErrorActionPreference = $prev
  }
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

function Invoke-Gh {
  param([string[]]$GhArgs)
  $prev = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    & gh @GhArgs
    return $LASTEXITCODE
  } finally {
    $ErrorActionPreference = $prev
  }
}

function Get-RepoSlug {
  if ($Repo -and ($Repo -match '^[^/]+/[^/]+$')) { return $Repo }
  if ($RepoUrl -match 'github\.com[:/]([^/]+)/([^/]+?)(?:\.git)?/?$') {
    return ($Matches[1] + '/' + ($Matches[2] -replace '\.git$', ''))
  }
  return 'BizaNator/uefn-mcp'
}

function Test-ValidCheckout([string]$Dir) {
  if (-not $Dir) { return $false }
  return (Test-Path -LiteralPath (Join-Path $Dir 'index.js')) -and (Test-Path -LiteralPath (Join-Path $Dir 'package.json'))
}

function Assert-ReleasePath([string]$Root, [string]$RelativePath) {
  $path = $Root
  foreach ($part in @('') + $RelativePath.Split('/')) {
    if ($part) { $path = Join-Path $path $part }
    $item = Get-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
    if ($item -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
      throw "Release install cannot write through a link: $path"
    }
  }
}

function Expand-VerifiedRelease([string]$Archive, [string]$Destination, [string]$Tag) {
  Add-Type -AssemblyName System.IO.Compression
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $zip = [IO.Compression.ZipFile]::OpenRead($Archive)
  $paths = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
  try {
    foreach ($entry in $zip.Entries) {
      $name = $entry.FullName
      $external = $entry.ExternalAttributes
      if (($external -band 1024) -or (($external -shr 16) -band 61440) -eq 40960) {
        throw "Release archive contains a link: $name"
      }
      $relative = $name.TrimEnd('/')
      foreach ($part in $relative.Split('/')) {
        if (!$part -or $part -match '[\x00-\x1f<>:"\\|?*]' -or $part -match '[. ~]$|~[0-9]' -or
            $part -match '^(CON|PRN|AUX|NUL|COM[1-9\u00b9\u00b2\u00b3]|LPT[1-9\u00b9\u00b2\u00b3])($|\.)' -or
            $part -match '^(\.git|\.env(\..*)?|\.dev\.vars|\.uefn-mcp-release(-lock)?|node_modules|hosted-mcp-oauth\.json|CONNECT\.md)$') {
          throw "Invalid or protected release archive path: $name"
        }
      }
      if ($relative -match '^(\.mcp\.json|\.cursor/|\.claude/|\.codex/)') {
        throw "Protected local configuration path: $name"
      }
      if (!$paths.Add($relative)) { throw "Duplicate release archive path: $name" }
      $target = Join-Path $Destination ($relative.Replace('/', [IO.Path]::DirectorySeparatorChar))
      if ($name.EndsWith('/')) {
        [IO.Directory]::CreateDirectory($target) | Out-Null
        continue
      }
      [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target)) | Out-Null
      $inputStream = $entry.Open()
      try {
        $outputStream = [IO.File]::Open($target, [IO.FileMode]::CreateNew)
        try { $inputStream.CopyTo($outputStream) } finally { $outputStream.Dispose() }
      } finally { $inputStream.Dispose() }
    }
  } finally { $zip.Dispose() }

  foreach ($required in @('VERSION', 'install.ps1', 'index.js', 'package.json', 'package-lock.json', 'client/setup.ps1')) {
    if (!(Test-Path -LiteralPath (Join-Path $Destination $required) -PathType Leaf)) {
      throw "Release archive is missing $required at its root"
    }
  }
  if ((Get-Content -LiteralPath (Join-Path $Destination 'VERSION') -Raw).Trim() -cne $Tag) {
    throw "Release archive VERSION does not match $Tag"
  }
  $manifest = Get-Content -LiteralPath (Join-Path $Destination 'package.json') -Raw | ConvertFrom-Json
  if (("v" + $manifest.version) -cne $Tag) { throw "Release package.json version does not match $Tag" }
}

function Publish-ReleaseTree([string]$Staging, [string]$Destination, [string]$Backup, [scriptblock]$Confirm) {
  Assert-ReleasePath $Destination ''
  [IO.Directory]::CreateDirectory($Destination) | Out-Null
  $lockPath = Join-Path $Destination '.uefn-mcp-release-lock'
  $lock = [IO.File]::Open($lockPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
  $completed = [System.Collections.Generic.List[object]]::new()
  try {
    if (Test-Path -LiteralPath (Join-Path $Destination '.git')) {
      throw 'Release archives cannot update a Git checkout'
    }
    $version = Join-Path $Destination 'VERSION'
    if (Test-Path -LiteralPath $version -PathType Leaf) {
      $installed = (Get-Content -LiteralPath $version -Raw).Trim()
      $incoming = (Get-Content -LiteralPath (Join-Path $Staging 'VERSION') -Raw).Trim()
      if ($installed -match '^v[0-9]+\.[0-9]+\.[0-9]+$' -and
          [version]$installed.Substring(1) -ge [version]$incoming.Substring(1)) { return }
    }
    $files = @(Get-ChildItem -LiteralPath $Staging -Recurse -Force -File |
      Where-Object { $_.FullName -ne (Join-Path $Staging 'VERSION') })
    $files += Get-Item -LiteralPath (Join-Path $Staging 'VERSION')
    foreach ($file in $files) {
      $relative = $file.FullName.Substring($Staging.Length + 1).Replace('\', '/')
      Assert-ReleasePath $Destination $relative
      $target = Join-Path $Destination $relative
      $existing = Get-Item -LiteralPath $target -Force -ErrorAction SilentlyContinue
      if ($existing -and ($existing.PSIsContainer -or ($existing.Attributes -band [IO.FileAttributes]::ReadOnly))) {
        throw "Release file would replace a directory or read-only file: $target"
      }
    }
    foreach ($file in $files) {
      $relative = $file.FullName.Substring($Staging.Length + 1)
      $target = Join-Path $Destination $relative
      $saved = $null
      if (Test-Path -LiteralPath $target) {
        $saved = Join-Path $Backup $relative
        [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($saved)) | Out-Null
        [IO.File]::Copy($target, $saved)
      }
      [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target)) | Out-Null
      $completed.Add(@{ Target = $target; Saved = $saved })
      [IO.File]::Copy($file.FullName, $target, $true)
    }
    if ($Confirm) { & $Confirm }
  } catch {
    $failure = $_
    $rollbackFailures = foreach ($file in $completed) {
      try {
        if ($file.Saved) {
          [IO.File]::Copy($file.Saved, $file.Target, $true)
        } elseif (Test-Path -LiteralPath $file.Target) {
          [IO.File]::Delete($file.Target)
        }
      } catch { $_ }
    }
    if ($rollbackFailures) {
      New-Item -ItemType File -Path (Join-Path (Split-Path -Parent $Backup) 'recovery-required') | Out-Null
      throw "Release update failed: $failure. Recovery files preserved in $Backup."
    }
    throw $failure
  } finally {
    $lock.Dispose()
    Remove-Item -LiteralPath $lockPath -Force
  }
}

function Install-PublicRelease([string]$Destination, [string]$Exchange) {
  $headers = @{ Accept = 'application/vnd.github+json'; 'User-Agent' = 'uefn-mcp-installer' }
  try {
    $release = Invoke-RestMethod -TimeoutSec 20 -Headers $headers -Uri 'https://api.github.com/repos/BizaNator/uefn-mcp/releases/latest'
  } catch {
    if ($_.Exception.Response -and [int]$_.Exception.Response.StatusCode -eq 404) { return $false }
    throw
  }
  $tag = [string]$release.tag_name
  if ($release.draft -or $release.prerelease -or $tag -cnotmatch '^v[0-9]+\.[0-9]+\.[0-9]+$') {
    throw "Unexpected stable release tag: $tag"
  }
  $zipName = "uefn-mcp-client-$tag.zip"
  foreach ($name in @($zipName, 'SHA256SUMS')) {
    if (@($release.assets | Where-Object { $_.name -ceq $name }).Count -ne 1) {
      throw "Release $tag must contain exactly one $name"
    }
  }
  $versionPath = Join-Path $Destination 'VERSION'
  if ((Test-ValidCheckout $Destination) -and (Test-Path -LiteralPath $versionPath -PathType Leaf)) {
    $installed = (Get-Content -LiteralPath $versionPath -Raw).Trim()
    if ($installed -match '^v[0-9]+\.[0-9]+\.[0-9]+$' -and [version]$installed.Substring(1) -ge [version]$tag.Substring(1)) {
      Info "release $installed is already current"
      return $true
    }
  }

  $temp = Join-Path ([IO.Path]::GetTempPath()) ('uefn-mcp-release-' + [guid]::NewGuid().ToString('N'))
  $staging = Join-Path $temp 'staging'
  [IO.Directory]::CreateDirectory($staging) | Out-Null
  try {
    $assetBase = "https://github.com/BizaNator/uefn-mcp/releases/download/$tag"
    $sums = Join-Path $temp 'SHA256SUMS'
    Invoke-WebRequest -TimeoutSec 20 -UseBasicParsing -Uri "$assetBase/SHA256SUMS" -OutFile $sums
    $pattern = '^([0-9a-fA-F]{64}) [ *]' + [regex]::Escape($zipName) + '$'
    $matches = @(Get-Content -LiteralPath $sums | Select-String -Pattern $pattern)
    if ($matches.Count -ne 1) { throw "SHA256SUMS must identify $zipName exactly once" }
    $archive = Join-Path $temp $zipName
    Invoke-WebRequest -TimeoutSec 120 -UseBasicParsing -Uri "$assetBase/$zipName" -OutFile $archive
    if ((Get-FileHash -Algorithm SHA256 -LiteralPath $archive).Hash -ne $matches[0].Matches[0].Groups[1].Value) {
      throw "SHA256 mismatch for $zipName"
    }
    Expand-VerifiedRelease $archive $staging $tag
    if ($Exchange) {
      $lock = Join-Path $Destination 'package-lock.json'
      $newLock = Join-Path $staging 'package-lock.json'
      $modules = Join-Path $Destination 'node_modules'
      # A changed dependency graph needs the normal installer and its npm path.
      if (!(Test-Path -LiteralPath $modules -PathType Container)) { throw 'Manual dependency update required' }
      $compare = "const fs=require('fs');try{const read=p=>{const a=JSON.parse(fs.readFileSync(p));delete a.version;if(a.packages?.[''])delete a.packages[''].version;return JSON.stringify(a)};process.exit(read(process.argv[1])===read(process.argv[2])?0:1)}catch{process.exit(1)}"
      & node -e $compare $lock $newLock
      if ($LASTEXITCODE -ne 0) { throw 'Manual dependency update required' }
      Write-PresenceUpdateMarker $Exchange 'candidate' $tag
      Wait-PresenceUpdateMarker $Exchange 'apply'
      try {
        Publish-ReleaseTree $staging $Destination (Join-Path $temp 'backup') {
          Write-PresenceUpdateMarker $Exchange 'published' $tag
          Wait-PresenceUpdateMarker $Exchange 'commit'
          Write-PresenceUpdateMarker $Exchange 'activate' $tag
        }
      } catch {
        if (Test-Path -LiteralPath (Join-Path $temp 'recovery-required')) {
          Write-PresenceUpdateMarker $Exchange 'recovery-required' 'true'
        }
        throw
      }
    } else {
      Publish-ReleaseTree $staging $Destination (Join-Path $temp 'backup')
    }
    Ok "verified release install in $Destination"
    return $true
  } finally {
    if (!(Test-Path -LiteralPath (Join-Path $temp 'recovery-required'))) {
      Remove-Item -LiteralPath $temp -Recurse -Force
    }
  }
}

function Test-GhAuthenticated {
  if (-not (Get-Command gh -ErrorAction SilentlyContinue)) { return $false }
  $prev = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    & gh auth status 2>&1 | Out-Null
    return ($LASTEXITCODE -eq 0)
  } finally {
    $ErrorActionPreference = $prev
  }
}

function Test-GitCanFetch {
  param(
    [string]$Url,
    [string]$RepoDir
  )
  if (-not (Get-Command git -ErrorAction SilentlyContinue)) { return $false }
  $prev = $ErrorActionPreference
  $prevPrompt = $env:GIT_TERMINAL_PROMPT
  $ErrorActionPreference = 'Continue'
  $env:GIT_TERMINAL_PROMPT = '0'
  try {
    if ($RepoDir) {
      & git -C $RepoDir ls-remote --heads origin 2>&1 | Out-Null
    } else {
      & git ls-remote --heads $Url 2>&1 | Out-Null
    }
    return ($LASTEXITCODE -eq 0)
  } finally {
    $ErrorActionPreference = $prev
    if ($null -eq $prevPrompt) {
      Remove-Item Env:GIT_TERMINAL_PROMPT -ErrorAction SilentlyContinue
    } else {
      $env:GIT_TERMINAL_PROMPT = $prevPrompt
    }
  }
}

function Get-RepoAccessError {
  $slug = Get-RepoSlug
  return @(
    "Could not clone $slug. Check Git and access to the configured repository:",
    '  git ls-remote <repo-url>',
    '',
    'The public default repository does not require a GitHub login.',
    'For a private mirror, configure Git credentials or run gh auth login with an account that has access.',
    'Then rerun the installer.'
  ) -join "`n"
}

function Remove-PartialCheckout {
  param(
    [string]$Dir,
    [string]$OAuthBackup
  )
  if ($Dir -and (Test-Path -LiteralPath $Dir) -and -not (Test-ValidCheckout $Dir)) {
    Remove-Item -LiteralPath $Dir -Recurse -Force -ErrorAction SilentlyContinue
    Info "removed incomplete checkout $Dir"
  }
  if ($OAuthBackup -and (Test-Path -LiteralPath $OAuthBackup)) {
    $oauthDestDir = $Dir
    if (-not $oauthDestDir) { return }
    if (-not (Test-Path -LiteralPath $oauthDestDir)) {
      New-Item -ItemType Directory -Force -Path $oauthDestDir | Out-Null
    }
    Copy-Item -LiteralPath $OAuthBackup -Destination (Join-Path $oauthDestDir 'hosted-mcp-oauth.json') -Force
    Info 'restored hosted-mcp-oauth.json'
  }
}

function Move-CloneIntoPlace {
  param(
    [string]$TempDir,
    [string]$DestDir,
    [string]$OAuthBackup
  )
  $destParent = Split-Path -Parent $DestDir
  if ($destParent -and -not (Test-Path -LiteralPath $destParent)) {
    New-Item -ItemType Directory -Force -Path $destParent | Out-Null
  }
  if (Test-Path -LiteralPath $DestDir) {
    $leftover = @(Get-ChildItem -LiteralPath $DestDir -Force)
    if ($leftover.Count -eq 0) {
      Remove-Item -LiteralPath $DestDir -Force
    } else {
      throw "Refusing to overwrite non-empty $DestDir after clone"
    }
  }
  Move-Item -LiteralPath $TempDir -Destination $DestDir
  if ($OAuthBackup -and (Test-Path -LiteralPath $OAuthBackup)) {
    Copy-Item -LiteralPath $OAuthBackup -Destination (Join-Path $DestDir 'hosted-mcp-oauth.json') -Force
    Ok 'restored hosted-mcp-oauth.json'
  }
}

function Invoke-CloneRepo {
  param(
    [string]$DestDir,
    [string]$OAuthBackup
  )
  $slug = Get-RepoSlug
  $tmp = Join-Path $env:TEMP ('uefn-mcp-clone-' + [guid]::NewGuid().ToString())
  $cloned = $false
  try {
    if (Test-GhAuthenticated) {
      Info "gh repo clone $slug (gh is authenticated)"
      $code = Invoke-Gh @('repo', 'clone', $slug, $tmp, '--', '--branch', $Branch, '--single-branch')
      if ($code -eq 0 -and (Test-ValidCheckout $tmp)) {
        $cloned = $true
      } else {
        Warn "gh repo clone exited $code"
        if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue }
      }
    } else {
      Info 'no authenticated GitHub CLI session -- trying Git'
    }

    if (-not $cloned) {
      if (Test-GitCanFetch -Url $RepoUrl) {
        Info "git clone $RepoUrl"
        $code = Invoke-Git @('clone', '--branch', $Branch, '--single-branch', $RepoUrl, $tmp)
        if ($code -eq 0 -and (Test-ValidCheckout $tmp)) {
          $cloned = $true
        } else {
          Warn "git clone exited $code"
        }
      } else {
        Info 'git cannot reach the configured repository'
      }
    }

    if (-not $cloned) {
      if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue }
      Remove-PartialCheckout -Dir $DestDir -OAuthBackup $OAuthBackup
      throw (Get-RepoAccessError)
    }

    Move-CloneIntoPlace -TempDir $tmp -DestDir $DestDir -OAuthBackup $OAuthBackup
    Ok "cloned $slug -> $DestDir"
  } catch {
    if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue }
    if (-not (Test-ValidCheckout $DestDir)) {
      Remove-PartialCheckout -Dir $DestDir -OAuthBackup $OAuthBackup
    }
    throw
  }
}

function Get-HeadSha([string]$Dir) {
  if (!(Test-Path -LiteralPath (Join-Path $Dir '.git'))) { return $null }
  $prev = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $sha = & git -C $Dir rev-parse --short HEAD 2>$null
    if ($LASTEXITCODE -eq 0 -and $sha) { return ([string]$sha).Trim() }
    return $null
  } finally {
    $ErrorActionPreference = $prev
  }
}

function Get-LockHash([string]$Dir) {
  $lock = Join-Path $Dir 'package-lock.json'
  if (-not (Test-Path -LiteralPath $lock)) { return $null }
  return (Get-FileHash -LiteralPath $lock -Algorithm SHA256).Hash
}

# VISL-491: capture stdout separately so native output cannot become an exit-code array.
function Invoke-UpdateGit {
  param([string[]]$GitArgs, [string]$Secret)
  $prev = $ErrorActionPreference
  $prevPrompt = $env:GIT_TERMINAL_PROMPT
  $ErrorActionPreference = 'Continue'
  $env:GIT_TERMINAL_PROMPT = '0'
  try {
    $lines = @(& git @GitArgs 2>&1)
    $code = $LASTEXITCODE
  } finally {
    $ErrorActionPreference = $prev
    if ($null -eq $prevPrompt) {
      Remove-Item Env:GIT_TERMINAL_PROMPT -ErrorAction SilentlyContinue
    } else {
      $env:GIT_TERMINAL_PROMPT = $prevPrompt
    }
  }
  $output = ($lines | ForEach-Object { $_.ToString() }) -join "`n"
  if ($Secret) { $output = $output.Replace($Secret, '[redacted]') }
  return @{ Ok = ($code -eq 0); ExitCode = $code; Output = $output.Trim() }
}

function Invoke-GitFetchOrigin {
  param([string]$Dir)
  $refspec = "refs/heads/${Branch}:refs/remotes/origin/${Branch}"
  Info "git fetch origin $Branch"
  $fetched = Invoke-UpdateGit -GitArgs @('-C', $Dir, 'fetch', 'origin', $refspec)
  if ($fetched.Ok) { return $true }

  $remote = Invoke-UpdateGit -GitArgs @('-C', $Dir, 'remote', 'get-url', 'origin')
  $githubSlug = $null
  if ($remote.Ok -and $remote.Output -match '^(?:https://github\.com/|ssh://git@github\.com/|git@github\.com:)([^/]+/[^/]+?)(?:\.git)?/?$') {
    $githubSlug = $Matches[1]
  }
  if ($githubSlug -and (Test-GhAuthenticated)) {
    Info 'git fetch failed -- retrying over HTTPS with gh credentials'
    $prev = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    $token = $null
    try { $token = (& gh auth token 2>$null) } finally { $ErrorActionPreference = $prev }
    $token = if ($token) { ([string]$token).Trim() } else { $null }
    if ($token) {
      # Keep credentials out of argv and restore every process env value.
      $keys = @('GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0')
      $saved = @{}
      foreach ($key in $keys) { $saved[$key] = [Environment]::GetEnvironmentVariable($key, 'Process') }
      try {
        $env:GIT_CONFIG_COUNT = '1'
        $env:GIT_CONFIG_KEY_0 = 'http.extraHeader'
        $env:GIT_CONFIG_VALUE_0 = 'AUTHORIZATION: bearer ' + $token
        $fetched = Invoke-UpdateGit -GitArgs @('-C', $Dir, 'fetch', "https://github.com/$githubSlug.git", $refspec) -Secret $token
      } finally {
        foreach ($key in $keys) { [Environment]::SetEnvironmentVariable($key, $saved[$key], 'Process') }
      }
      if ($fetched.Ok) { return $true }
    }
  }
  throw ("git fetch origin/$Branch failed (exit {0}); checkout was not updated. {1}" -f $fetched.ExitCode, $fetched.Output)
}

function Invoke-UpdatePrivateRepo {
  param([string]$Dir)
  $oldSha = Get-HeadSha $Dir
  $oldLock = Get-LockHash $Dir
  $script:UpdatedFromSha = $oldSha
  $current = Invoke-UpdateGit -GitArgs @('-C', $Dir, 'symbolic-ref', '--short', '-q', 'HEAD')
  if (-not $current.Ok) { throw 'Checkout is detached or HEAD is unavailable; leaving HEAD and files unchanged.' }
  if ($current.Output -ne $Branch) {
    throw "Checkout is on $($current.Output); update requires $Branch. Leaving HEAD and files unchanged."
  }
  $dirty = Invoke-UpdateGit -GitArgs @('-C', $Dir, 'status', '--porcelain=v1', '--untracked-files=no')
  if (-not $dirty.Ok) { throw "Could not inspect tracked changes; checkout was not updated. $($dirty.Output)" }
  if ($dirty.Output) { throw 'Working tree has tracked changes; leaving HEAD and files unchanged.' }
  Invoke-GitFetchOrigin -Dir $Dir | Out-Null
  $counts = Invoke-UpdateGit -GitArgs @('-C', $Dir, 'rev-list', '--left-right', '--count', "HEAD...origin/$Branch")
  if (-not $counts.Ok -or $counts.Output -notmatch '^\s*(\d+)\s+(\d+)\s*$') {
    throw "Could not compare HEAD to origin/$Branch; checkout was not updated. $($counts.Output)"
  }
  if ([int]$Matches[1] -gt 0) {
    throw "Checkout has $($Matches[1]) local commit(s) and is $($Matches[2]) behind origin/$Branch; refusing a non-ff update. HEAD and files unchanged."
  }
  Info "git merge --ff-only origin/$Branch"
  $merged = Invoke-UpdateGit -GitArgs @('-C', $Dir, 'merge', '--ff-only', "origin/$Branch")
  if (-not $merged.Ok) {
    throw ("git merge --ff-only origin/$Branch failed (exit {0}); checkout was not updated. {1}" -f $merged.ExitCode, $merged.Output)
  }
  $newSha = Get-HeadSha $Dir
  $script:UpdatedToSha = $newSha
  Ok ("updated {0} {1} -> {2} ({3})" -f $Dir, $oldSha, $newSha, $Branch)
  $newLock = Get-LockHash $Dir
  $script:LockfileChanged = ($oldLock -and $newLock -and ($oldLock -ne $newLock))
  return $true
}

function Register-DailyUpdateTask {
  param([string]$Dir)
  $ps1 = Join-Path $Dir 'install.ps1'
  if (-not (Test-Path -LiteralPath $ps1)) {
    Warn "cannot register UEFN-MCP-Update -- missing $ps1"
    return
  }
  $tr = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "' + $ps1 + '" -UpdateOnly'
  if ($PSCmdlet.ShouldProcess('UEFN-MCP-Update', 'schtasks create /DAILY')) {
    & schtasks /Create /TN "UEFN-MCP-Update" /TR $tr /SC DAILY /ST 03:00 /RL LIMITED /F
    if ($LASTEXITCODE -eq 0) { Ok 'scheduled task UEFN-MCP-Update (daily 03:00, -UpdateOnly)' }
    else { Warn "schtasks returned $LASTEXITCODE -- daily update task not created" }
  } else {
    Info '(WhatIf) would create the daily update task (VISL-444 opt-in; never the ONSTART trigger)'
  }
}

function Set-BackgroundPresence {
  param([string]$Dir, [switch]$Remove, [switch]$PreserveAbsent)
  $runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
  $name = 'UEFN-MCP-Presence'
  $policyKey = 'HKCU:\Software\UEFN-MCP\MachinePrivacy'
  function Read-PresenceValue([string]$Path, [string]$Property) {
    try { Get-ItemPropertyValue -LiteralPath $Path -Name $Property -ErrorAction Stop }
    catch [System.Management.Automation.ItemNotFoundException], [System.Management.Automation.PSArgumentException] {
      # Windows PowerShell raises for a missing value in an existing Registry key.
      return $null
    }
  }
  if ($Remove) {
    if ($PSCmdlet.ShouldProcess($name, 'remove sign-in entry')) {
      if ($env:OS -eq 'Windows_NT') {
        New-Item -Path $policyKey -Force | Out-Null
        Set-ItemProperty -Path $policyKey -Name 'AutostartOff' -Value 1
      }
      Remove-ItemProperty -Path $runKey -Name $name -ErrorAction SilentlyContinue
      Ok 'background presence sign-in entry removed (-NoBackgroundPresence)'
    }
    return
  }
  if ($env:OS -eq 'Windows_NT' -and (Read-PresenceValue $policyKey 'AutostartOff') -eq 1) {
    Info 'background presence remains off in this Windows profile'
    return
  }
  if ($PreserveAbsent -and $env:OS -eq 'Windows_NT' -and
      -not (Read-PresenceValue $runKey $name)) {
    # Older releases only removed the Run value. Migrate that opt-out on update.
    if ($PSCmdlet.ShouldProcess($name, 'preserve absent sign-in registration')) {
      New-Item -Path $policyKey -Force | Out-Null
      Set-ItemProperty -Path $policyKey -Name 'AutostartOff' -Value 1
    }
    Info 'existing installation has no background presence sign-in entry'
    return
  }

  $script = Join-Path $Dir 'scripts\presence.mjs'
  $node = (Get-Command node -ErrorAction SilentlyContinue).Source
  if (-not (Test-Path -LiteralPath $script) -or -not $node) {
    Warn 'background presence not set up -- node or scripts\presence.mjs missing'
    return
  }
  $cmd = 'powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -Command "& ''' + $node + ''' ''' + $script + '''"'
  if ($PSCmdlet.ShouldProcess($name, 'add per-user sign-in entry and start now')) {
    New-Item -Path $runKey -Force | Out-Null
    Set-ItemProperty -Path $runKey -Name $name -Value $cmd
    # Start now so the PC shows on Machines without a sign-out; a second copy exits at once (one per user).
    Start-Process -FilePath $node -ArgumentList @("`"$script`"") -WindowStyle Hidden -WorkingDirectory $Dir | Out-Null
    Ok 'background presence: starts at sign-in (HKCU Run UEFN-MCP-Presence) and is running now'
  } else {
    Info '(WhatIf) would add the UEFN-MCP-Presence sign-in entry and start presence'
  }
}

function Write-PresenceUpdateMarker([string]$Dir, [string]$Name, [string]$Value) {
  $target = Join-Path $Dir $Name
  [IO.File]::WriteAllText("$target.part", $Value)
  [IO.File]::Move("$target.part", $target)
}

function Wait-PresenceUpdateMarker([string]$Dir, [string]$Name) {
  $clock = [Diagnostics.Stopwatch]::StartNew()
  while ($clock.Elapsed.TotalSeconds -lt 45) {
    if (Test-Path -LiteralPath (Join-Path $Dir 'abort')) { throw 'Presence update cancelled' }
    if (Test-Path -LiteralPath (Join-Path $Dir $Name)) { return }
    Start-Sleep -Milliseconds 100
  }
  throw 'Presence update handoff deadline elapsed'
}

# Internal presence updates operate on this installed release and skip all startup/setup paths.
if ($PresenceUpdateExchange) {
  if ($env:OS -ne 'Windows_NT' -or $env:UEFN_MACHINE_PRESENCE -eq '0' -or $env:UEFN_MACHINE_TRAY -eq 'app' -or
    $env:UEFN_MCP_AUTO_UPDATE -match '^\s*(0|false|off|no)\s*$' -or $PSBoundParameters.Count -ne 1) {
    throw 'Presence update is disabled or arguments are invalid'
  }
  $installed = Get-RunningCheckout
  if (!$installed -or (Test-Path -LiteralPath (Join-Path $installed '.git')) -or
    !(Test-Path -LiteralPath (Join-Path $installed 'VERSION') -PathType Leaf)) {
    throw 'Presence release update requires an installed archive'
  }
  Assert-ReleasePath $installed ''
  Assert-ReleasePath $PresenceUpdateExchange ''
  if (!(Install-PublicRelease $installed $PresenceUpdateExchange)) { throw 'Stable release unavailable' }
  return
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

$script:RepoSlug = Get-RepoSlug
$script:UpdatedFromSha = $null
$script:UpdatedToSha = $null
$script:LockfileChanged = $null

if ($UpdateOnly) {
  Write-Host '=== uefn-mcp client update ===' -ForegroundColor Magenta
} else {
  Write-Host '=== uefn-mcp workstation bootstrap ===' -ForegroundColor Magenta
}
Info ("install dir : {0}" -f $RepoRoot)
Info ("repo        : {0}" -f $script:RepoSlug)
Info ("branch      : {0}" -f $Branch)
Info ("hosted url  : {0}" -f $HostedMcpUrl)
Info ("epic url    : {0}" -f $EpicMcpUrl)
if ($ProjectPath) { Info ("project     : {0}" -f $ProjectPath) }
if ($UpdateOnly) { Info 'mode        : UpdateOnly (no project arm unless -ProjectPath)' }
elseif ($checkout -and -not $installDirExplicit) {
  Info 'mode        : existing checkout (pass -InstallDir to clone elsewhere)'
} else {
  Info 'mode        : fetch/update into the default install path'
}

# ---------------------------------------------------------------------------
# prereqs
# ---------------------------------------------------------------------------
Step 'Check Node 18+ and GitHub access'

if (-not (Test-Node18)) {
  Fail 'Node.js 18+ is required (node not on PATH, or version < 18).'
  throw 'Install Node.js 18 or later, then re-run.'
}
Ok ("node {0}" -f (& node -p "process.versions.node"))

$publicRelease = $false
$gitDir = Join-Path $RepoRoot '.git'
$releaseVersion = Join-Path $RepoRoot 'VERSION'
$existingBeforeUpdate = $UpdateOnly -and (Test-ValidCheckout $RepoRoot)
$releaseCandidate = -not $SkipFetch -and -not $UseGit -and
  $script:RepoSlug -eq 'BizaNator/uefn-mcp' -and $RepoUrl -eq 'https://github.com/BizaNator/uefn-mcp.git' -and
  $Branch -eq 'main' -and -not (Test-Path -LiteralPath $gitDir) -and
  ((Test-Path -LiteralPath $releaseVersion -PathType Leaf) -or -not (Test-ValidCheckout $RepoRoot))
if ($releaseCandidate) {
  $unexpected = @()
  if ((Test-Path -LiteralPath $RepoRoot) -and -not (Test-ValidCheckout $RepoRoot)) {
    $unexpected = @(Get-ChildItem -LiteralPath $RepoRoot -Force | Where-Object { $_.Name -ne 'hosted-mcp-oauth.json' })
  }
  if ($unexpected.Count) { throw "Install directory is not empty and is not a uefn-mcp checkout: $RepoRoot" }
  if ($PSCmdlet.ShouldProcess($RepoRoot, 'install or update from the verified public client release')) {
    $previousLock = Get-LockHash $RepoRoot
    $publicRelease = Install-PublicRelease $RepoRoot
    if ($publicRelease) { $script:LockfileChanged = $previousLock -ne (Get-LockHash $RepoRoot) }
  }
}
$needsGit = (Test-Path -LiteralPath $gitDir) -or -not (Test-ValidCheckout $RepoRoot)
if (-not $SkipFetch -and -not $publicRelease -and -not $WhatIfPreference -and $needsGit) {
  $ghOk = Test-GhAuthenticated
  $gitOk = [bool](Get-Command git -ErrorAction SilentlyContinue)
  if ($ghOk) {
    Ok 'gh authenticated (clone via gh; updates prefer git fetch + ff-only)'
  }
  if ($gitOk) { Ok 'git on PATH' }
  if (-not $ghOk -and -not $gitOk) {
    Fail 'Install Git for Windows or use an authenticated GitHub CLI.'
    throw (Get-RepoAccessError)
  }
} elseif ($SkipFetch) {
  Info 'fetch skipped -- GitHub access not required for this run'
}

# ---------------------------------------------------------------------------
# fetch / update
# ---------------------------------------------------------------------------
Step 'Fetch or update the uefn-mcp checkout'

if ($SkipFetch) {
  Info 'skipped (-SkipFetch)'
} elseif ($publicRelease) {
  Info 'using verified public release'
} elseif (-not $bootstrapping) {
  $gitDir = Join-Path $RepoRoot '.git'
  if (Test-Path -LiteralPath $gitDir) {
    if ($PSCmdlet.ShouldProcess($RepoRoot, "update $RepoRoot ($script:RepoSlug)")) {
      Invoke-UpdatePrivateRepo -Dir $RepoRoot | Out-Null
    } else {
      Info "(WhatIf) would git fetch origin + merge --ff-only in $RepoRoot"
    }
  } else {
    Info "checkout has no .git -- using files in $RepoRoot as-is"
  }
} else {
  $gitDir = Join-Path $RepoRoot '.git'
  if (Test-Path -LiteralPath $gitDir) {
    if ($PSCmdlet.ShouldProcess($RepoRoot, "update $RepoRoot ($script:RepoSlug)")) {
      Invoke-UpdatePrivateRepo -Dir $RepoRoot | Out-Null
    } else {
      Info "(WhatIf) would git fetch origin + merge --ff-only in $RepoRoot"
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
      if (Test-ValidCheckout $RepoRoot) {
        Info "using existing unpacked checkout at $RepoRoot (no .git -- skip clone)"
      } else {
        Fail "$RepoRoot is not empty and is not a uefn-mcp checkout."
        throw "Pass -InstallDir to pick an empty folder, or remove leftover files in $RepoRoot"
      }
    } elseif ($PSCmdlet.ShouldProcess($RepoRoot, "gh repo clone $script:RepoSlug (fallback: git)")) {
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
      Invoke-CloneRepo -DestDir $RepoRoot -OAuthBackup $oauthBackup
    } else {
      Info "(WhatIf) would clone $script:RepoSlug into $RepoRoot"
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

$nodeModules = Join-Path $RepoRoot 'node_modules'
$skipNpmBecauseLock = $UpdateOnly -and (Test-Path -LiteralPath $nodeModules) -and ($script:LockfileChanged -ne $true)
# Windows npm.ps1 rebuilds argv from the calling statement and can pass "pm" instead of "install".
$npmCommand = Get-Command npm.cmd -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $npmCommand) {
  $npmCommand = Get-Command npm -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
}

if ($SkipNpm) {
  Info 'skipped (-SkipNpm)'
} elseif ($skipNpmBecauseLock) {
  Info 'package-lock.json unchanged -- skipped npm install'
} elseif (-not $npmCommand) {
  Warn "npm not on PATH -- install Node 18+ then run 'npm install --no-save --package-lock=true' in $RepoRoot"
} elseif ($PSCmdlet.ShouldProcess($RepoRoot, 'npm install')) {
  Push-Location $RepoRoot
  try {
    $prev = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    # Read the shipped lockfile without rewriting it on a consumer machine.
    try { & $npmCommand.Source install --no-save --package-lock=true } finally { $ErrorActionPreference = $prev }
    if ($LASTEXITCODE -eq 0) { Ok "node deps installed in $RepoRoot" }
    else { Warn "npm install returned $LASTEXITCODE" }
  } finally { Pop-Location }
} else {
  Info "(WhatIf) would npm install in $RepoRoot"
}

# ---------------------------------------------------------------------------
# optional project arming (existing client\setup.ps1 path)
# ---------------------------------------------------------------------------
# UpdateOnly does not arm a project unless -ProjectPath is also given.
if ($ProjectPath -and -not $SkipSetup) {
  Step 'Arm the UEFN project (client\setup.ps1)'
  $setup = Join-Path $RepoRoot 'client\setup.ps1'
  if (-not (Test-Path -LiteralPath $setup)) {
    Warn "client\setup.ps1 not found at $setup -- skip project arming"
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
    if ($RegisterWatchdog) { $setupArgs.RegisterWatchdog = $true }
    if ($RegisterStartupTask) { $setupArgs.RegisterStartupTask = $true }
    if ($HeadlessWorker) { $setupArgs.HeadlessWorker = $true }
    if ($EpicMcpUrl) { $setupArgs.EpicMcpUrl = $EpicMcpUrl }
    if ($WhatIfPreference) { $setupArgs.WhatIf = $true }
    Info "client\setup.ps1 -ProjectPath $ProjectPath"
    & $setup @setupArgs
  }
} elseif ($ProjectPath -and $SkipSetup) {
  Step 'Arm the UEFN project (client\setup.ps1)'
  Info 'skipped (-SkipSetup)'
}

# ---------------------------------------------------------------------------
# CONNECT.md + paste-to-agent one-liner (skipped on UpdateOnly unless -ProjectPath)
# ---------------------------------------------------------------------------
if ($RegisterDailyUpdate) {
  Step 'Register daily update task (opt-in VISL-444)'
  Register-DailyUpdateTask -Dir $RepoRoot
}

# New installs start by default. Updates preserve this Windows profile's prior sign-in choice.
Step 'Background presence (this PC on the portal with no agent app open)'
if ($NoBackgroundPresence) { Set-BackgroundPresence -Dir $RepoRoot -Remove }
else { Set-BackgroundPresence -Dir $RepoRoot -PreserveAbsent:$existingBeforeUpdate }

$fromSha = $script:UpdatedFromSha
$toSha = $script:UpdatedToSha
if (-not $toSha) { $toSha = Get-HeadSha $RepoRoot }
if (-not $fromSha) { $fromSha = $toSha }
Write-Host ''
if (Test-Path -LiteralPath $gitDir) {
  Write-Host ("HEAD: {0} -> {1}" -f $fromSha, $toSha) -ForegroundColor Green
  Info 'Do not use: gh repo sync .   (needs owner/repo; this repo is not a fork)'
  Info 'Prefer:     git fetch origin && git merge --ff-only origin/main'
  Info 'Or:         npm run update   /   install.ps1 -UpdateOnly'
} elseif (Test-Path -LiteralPath $releaseVersion -PathType Leaf) {
  Write-Host ('Release: ' + (Get-Content -LiteralPath $releaseVersion -Raw).Trim()) -ForegroundColor Green
  Info 'To update:  install.ps1 -UpdateOnly'
}

if ($UpdateOnly -and -not $ProjectPath) {
  Write-Host 'UpdateOnly: skipped mcpServers printer and project arming.' -ForegroundColor Gray
  Write-Host "Restart your MCP client. Not connecting? Have your agent load get_skill('uefn-mcp-connectivity') first." -ForegroundColor Gray
  Write-Host 'Done.' -ForegroundColor Green
  return
}

Step 'Write CONNECT.md + paste-to-agent one-liner'

$agentList = ''
if ($PSBoundParameters.ContainsKey('Agents')) {
  $agentList = [string](Expand-AgentTokens $Agents)
  if (-not $agentList) { throw '-Agents resolved to an empty list. Use claude, cursor, and/or codex.' }
} else {
  $agentList = [string](Get-DefaultAgentList)
}
Info ('Agents: ' + $agentList)

$printer = Join-Path $RepoRoot 'scripts\print-mcp-config.mjs'
$printed = $false
if ((Test-Path -LiteralPath $printer) -and (Get-Command node -ErrorAction SilentlyContinue) -and -not $WhatIfPreference) {
  $printArgs = @($printer, '--index', $indexJs, '--hosted-url', $HostedMcpUrl, '--repo', $RepoRoot, '--epic-url', $EpicMcpUrl, '--agents', $agentList)
  if ($ProjectPath) { $printArgs += @('--project', $ProjectPath, '--write') }
  if ($VerbosePaste) { $printArgs += '--verbose' }
  $prev = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    & node @printArgs
    if ($LASTEXITCODE -eq 0) { $printed = $true; Ok 'wrote CONNECT.md from scripts/print-mcp-config.mjs' }
    else { Warn "print-mcp-config.mjs exited $LASTEXITCODE -- using built-in printer" }
  } finally {
    $ErrorActionPreference = $prev
  }
}

if (-not $printed) {
  if ($WhatIfPreference -and -not (Test-Path -LiteralPath $indexJs)) {
    Info "(WhatIf) would write CONNECT.md for $indexJs"
  } else {
    Write-FallbackMcpConfig -IndexJs $indexJs -RepoRoot $RepoRoot -Project $ProjectPath -HostedUrl $HostedMcpUrl -VerbosePaste:$VerbosePaste
  }
}

if (($agentList -split ',') -contains 'codex') {
  Step 'Register Codex stdio server'
  Register-CodexStdioServer -IndexJs $indexJs -HostedUrl $HostedMcpUrl -Project $ProjectPath -RepoRoot $RepoRoot
}

Write-Host ''
Write-Host 'ONE stdio server (uefn-mcp) plus Epic HTTP (uefn-epic). Do not add a second mcpServers remote entry for uefnmcp.com.' -ForegroundColor Gray
Write-Host 'Sign in once: the first hosted call opens the system browser (Discord/OpenAuth).' -ForegroundColor Gray
Write-Host 'HOSTED_MCP_KEY is a CI/override only -- do not paste it for normal setup.' -ForegroundColor Gray
Write-Host "Not connecting? Have your agent load get_skill('uefn-mcp-connectivity') first (install, Claude/Codex, LAN/Tailscale, Epic MCP, panels)." -ForegroundColor Gray
Write-Host "Default checkout: $(Get-DefaultInstallDir)" -ForegroundColor Gray
Write-Host 'Done.' -ForegroundColor Green
