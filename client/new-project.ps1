<#
.SYNOPSIS
  Create a new per-island UEFN project by cloning the PipelineBuild template, then
  arm it with the uefn-mcp automation stack via client\setup.ps1.

.DESCRIPTION
  Idempotent + parameterized. Clones a template UEFN project directory to a new
  project directory, rewrites the identifiers that MUST be unique per project
  (so Epic treats it as a distinct island on "Upload to Private Version"), then
  optionally calls client\setup.ps1 to wire init_unreal.py + relay + CU bridge +
  bEnablePythonForProject into the new project.

  WHAT MUST BE UNIQUE PER PROJECT (rewritten by this script in the .uefnproject):
    * title                         -> -Name              (the island display name)
    * bindings.projectId            -> a fresh GUID       (Epic's per-project id)
    * bindings.modules.<Module>     -> a fresh GUID        (per-module binding id)
    * bindings.projectVersePath     -> /<account>/<Name>  (the project's Verse root)
    * plugins[].name / .uplugin     -> kept as the mount name (see PLUGIN MOUNT below)
  The .code-workspace folder names + paths are also rewritten to the new project.

  PLUGIN MOUNT (why the internal plugin/module name is NOT renamed by default):
    The plugin name is the content MOUNT POINT (e.g. /PipelineBuild/). It is baked
    as a string into the binary .umap / *.uasset files (verified: the project name
    appears inside PipelineBuild.umap, GameFeatureData.uasset,
    PipelineBuild_DefaultHLODLayer.uasset, and the __ExternalActors__\<Plugin> dir).
    Those binary references CANNOT be safely rewritten on disk - only UEFN can
    re-cook them. Two separate islands each mounting "/PipelineBuild/" do NOT
    collide because each is uploaded as its own project (distinguished by projectId
    + projectVersePath). So by default we KEEP the plugin/module name + umap as-is
    and only rewrite the per-project identity. Pass -RenamePlugin to also rename the
    mount (file + dir renames only) - UNSAFE for a template with existing binary
    content, intended only for an empty/near-empty template; it WILL break a map
    that embeds the old mount string until UEFN re-saves it.

.PARAMETER Name
  New project / island name (also the new project dir name + .uefnproject title).
  e.g. -Name MyIsland01

.PARAMETER Template
  Path to the template project ROOT (folder containing the .uefnproject).
  Default: <UEFN_PIPELINE_ROOT>\Projects\PipelineBuild (required if UEFN_PIPELINE_ROOT is unset)

.PARAMETER ProjectsRoot
  Folder new projects are created under. Default: parent of -Template
  (i.e. <UEFN_PIPELINE_ROOT>\Projects).

.PARAMETER Account
  Verse account segment for projectVersePath/VersePath. Default: parsed from the
  template's projectVersePath (e.g. bizanator@fortnite.com).

.PARAMETER RenamePlugin
  Also rename the plugin/module/umap mount from the template's name to -Name.
  UNSAFE with existing binary content (see PLUGIN MOUNT above). Off by default.

.PARAMETER NoSetup
  Skip calling client\setup.ps1 after the clone (clone + rewrite only).

.PARAMETER Force
  Overwrite an existing destination project dir if it already exists.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File client\new-project.ps1 -Name MyIsland01

.EXAMPLE
  # Clone only (no arming), into a custom location, overwriting any prior test:
  client\new-project.ps1 -Name _TemplateTest -NoSetup -Force
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
  [Parameter(Mandatory = $true)]
  [string]$Name,

  [string]$Template = $(if ($env:UEFN_PIPELINE_ROOT) { Join-Path $env:UEFN_PIPELINE_ROOT 'Projects\PipelineBuild' } else { '' }),

  [string]$ProjectsRoot,

  [string]$Account,

  [switch]$RenamePlugin,
  [switch]$NoSetup,
  [switch]$Force
)

$ErrorActionPreference = 'Stop'

# ---------------------------------------------------------------------------
# logging helpers (match setup.ps1 style)
# ---------------------------------------------------------------------------
$script:step = 0
function Step([string]$msg) { $script:step++; Write-Host ("`n[{0}] {1}" -f $script:step, $msg) -ForegroundColor Cyan }
function Ok([string]$msg)    { Write-Host ("    OK   {0}" -f $msg) -ForegroundColor Green }
function Info([string]$msg)  { Write-Host ("    ..   {0}" -f $msg) -ForegroundColor Gray }
function Warn([string]$msg)  { Write-Host ("    WARN {0}" -f $msg) -ForegroundColor Yellow }
function Fail([string]$msg)  { Write-Host ("    FAIL {0}" -f $msg) -ForegroundColor Red }

# Write JSON as BOM-less UTF-8 (the template .uefnproject/.uplugin are BOM-less;
# Windows PowerShell 5.1 `Set-Content -Encoding UTF8` would prepend a BOM).
function Write-JsonNoBom([object]$obj, [string]$path) {
  $text = $obj | ConvertTo-Json -Depth 64
  [IO.File]::WriteAllText($path, $text, (New-Object Text.UTF8Encoding($false)))
}

$ClientDir = Split-Path -Parent $MyInvocation.MyCommand.Path

Write-Host "=== uefn-mcp new-project (clone template island) ===" -ForegroundColor Magenta

# ---------------------------------------------------------------------------
# validate template + resolve destination
# ---------------------------------------------------------------------------
Step "Resolve template + destination paths"

if ($Name -notmatch '^[A-Za-z_][A-Za-z0-9_]*$') {
  throw "Name must start with a letter or underscore and contain only letters/digits/underscore (got: '$Name')."
}

$Template = $Template.TrimEnd('\','/')
if (-not (Test-Path -LiteralPath $Template -PathType Container)) {
  throw "Template project not found: $Template"
}
$tplFile = Get-ChildItem -LiteralPath $Template -Filter '*.uefnproject' -File -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $tplFile) { throw "No .uefnproject in template: $Template" }
$TemplateName = [IO.Path]::GetFileNameWithoutExtension($tplFile.Name)
Ok "template     : $Template"
Ok "template name: $TemplateName"

if (-not $ProjectsRoot) { $ProjectsRoot = Split-Path -Parent $Template }
$Dest = Join-Path $ProjectsRoot $Name
Info "projects root: $ProjectsRoot"
Info "destination  : $Dest"

if (Test-Path -LiteralPath $Dest) {
  if ($Force) {
    if ($PSCmdlet.ShouldProcess($Dest, "remove existing destination (-Force)")) {
      Remove-Item -LiteralPath $Dest -Recurse -Force
      Ok "removed existing destination"
    }
  } else {
    throw "Destination already exists: $Dest  (use -Force to overwrite)"
  }
}

# ---------------------------------------------------------------------------
# parse template identifiers
# ---------------------------------------------------------------------------
Step "Read template .uefnproject identifiers"

$tplJson = Get-Content -LiteralPath $tplFile.FullName -Raw | ConvertFrom-Json
$tplVersePath = $tplJson.bindings.projectVersePath   # /account/Name
if (-not $Account) {
  if ($tplVersePath -match '^/([^/]+)/') { $Account = $Matches[1] }
  else { throw "Could not parse account from template projectVersePath ('$tplVersePath'); pass -Account." }
}
Ok "account      : $Account"
Info "tpl projectId: $($tplJson.bindings.projectId)"
Info "tpl verse    : $tplVersePath"

# ---------------------------------------------------------------------------
# copy the template tree -> destination
# ---------------------------------------------------------------------------
Step "Copy template tree -> destination"
if ($PSCmdlet.ShouldProcess($Dest, "copy from $Template")) {
  Copy-Item -LiteralPath $Template -Destination $Dest -Recurse -Force
  # drop python bytecode cache so a stale .pyc never shadows a re-armed init
  $pyc = Join-Path $Dest 'Content\Python\__pycache__'
  if (Test-Path -LiteralPath $pyc) { Remove-Item -LiteralPath $pyc -Recurse -Force }
  Ok "copied tree"
}

# ---------------------------------------------------------------------------
# rename project-level files: .uefnproject / .uplugin / .code-workspace
# ---------------------------------------------------------------------------
Step "Rename project-level files to '$Name'"

function Rename-IfPresent([string]$oldPath, [string]$newPath) {
  if (Test-Path -LiteralPath $oldPath) {
    if ($PSCmdlet.ShouldProcess($newPath, "rename $(Split-Path -Leaf $oldPath)")) {
      Move-Item -LiteralPath $oldPath -Destination $newPath -Force
      Ok "$(Split-Path -Leaf $oldPath) -> $(Split-Path -Leaf $newPath)"
    }
  }
}

$destProjFile = Join-Path $Dest "$Name.uefnproject"
Rename-IfPresent (Join-Path $Dest "$TemplateName.uefnproject") $destProjFile
Rename-IfPresent (Join-Path $Dest "$TemplateName.code-workspace") (Join-Path $Dest "$Name.code-workspace")

# The plugin/module mount name is renamed ONLY with -RenamePlugin (see header).
$PluginName = $TemplateName
if ($RenamePlugin) {
  Warn "-RenamePlugin: renaming content mount '$TemplateName' -> '$Name' (binary .umap/.uasset still embed the old mount until UEFN re-saves)."
  $PluginName = $Name
  Rename-IfPresent (Join-Path $Dest "$TemplateName.uplugin")               (Join-Path $Dest "$Name.uplugin")
  Rename-IfPresent (Join-Path $Dest "Content\$TemplateName.umap")          (Join-Path $Dest "Content\$Name.umap")
  Rename-IfPresent (Join-Path $Dest "Content\${TemplateName}_DefaultHLODLayer.uasset") (Join-Path $Dest "Content\${Name}_DefaultHLODLayer.uasset")
  Rename-IfPresent (Join-Path $Dest "Content\__ExternalActors__\$TemplateName") (Join-Path $Dest "Content\__ExternalActors__\$Name")
  Rename-IfPresent (Join-Path $Dest "Content\__ExternalObjects__\$TemplateName") (Join-Path $Dest "Content\__ExternalObjects__\$Name")
} else {
  Info "plugin mount kept as '$TemplateName' (default; safe for binary content)."
}

# ---------------------------------------------------------------------------
# rewrite .uefnproject identifiers
# ---------------------------------------------------------------------------
Step "Rewrite .uefnproject identifiers (title, projectId, module GUID, VersePath)"

$newProjectId = [Guid]::NewGuid().ToString()
$newVersePath = "/$Account/$Name"

if ($PSCmdlet.ShouldProcess($destProjFile, "rewrite identifiers")) {
  $json = Get-Content -LiteralPath $destProjFile -Raw | ConvertFrom-Json

  $json.title = $Name
  $json.bindings.projectId = $newProjectId
  $json.bindings.projectVersePath = $newVersePath

  # modules: fresh GUID per module; rekey to the new plugin name if -RenamePlugin.
  $oldModules = $json.bindings.modules
  $newModules = [pscustomobject]@{}
  foreach ($p in $oldModules.PSObject.Properties) {
    $modKey = if ($RenamePlugin -and $p.Name -eq $TemplateName) { $Name } else { $p.Name }
    $newModules | Add-Member -NotePropertyName $modKey -NotePropertyValue ([Guid]::NewGuid().ToString()) -Force
  }
  $json.bindings.modules = $newModules

  # plugins[].name -> new plugin name when renaming the mount
  if ($json.plugins) {
    foreach ($pl in $json.plugins) {
      if ($pl.name -eq $TemplateName) { $pl.name = $PluginName }
    }
  }

  Write-JsonNoBom $json $destProjFile
  Ok "title=$Name"
  Ok "projectId=$newProjectId  (was $($tplJson.bindings.projectId))"
  Ok "projectVersePath=$newVersePath"
  foreach ($p in $newModules.PSObject.Properties) { Ok "module[$($p.Name)]=$($p.Value)" }
}

# ---------------------------------------------------------------------------
# rewrite .uplugin (VersePath / FriendlyName / UGCLocalizationTargetName)
# ---------------------------------------------------------------------------
Step "Rewrite .uplugin"
$destUplugin = Join-Path $Dest "$PluginName.uplugin"
if (Test-Path -LiteralPath $destUplugin) {
  if ($PSCmdlet.ShouldProcess($destUplugin, "rewrite VersePath / names")) {
    $up = Get-Content -LiteralPath $destUplugin -Raw | ConvertFrom-Json
    # VersePath is the project Verse root and MUST match projectVersePath.
    if ($up.PSObject.Properties.Name -contains 'VersePath') { $up.VersePath = $newVersePath }
    if ($RenamePlugin) {
      if ($up.PSObject.Properties.Name -contains 'FriendlyName')              { $up.FriendlyName = $Name }
      if ($up.PSObject.Properties.Name -contains 'UGCLocalizationTargetName') { $up.UGCLocalizationTargetName = $Name }
    }
    Write-JsonNoBom $up $destUplugin
    Ok "VersePath=$newVersePath"
  }
} else {
  Warn "no .uplugin found at $destUplugin"
}

# ---------------------------------------------------------------------------
# rewrite .code-workspace (folder names + paths reference the project name)
# ---------------------------------------------------------------------------
Step "Rewrite .code-workspace paths"
$destWs = Join-Path $Dest "$Name.code-workspace"
if (Test-Path -LiteralPath $destWs) {
  if ($PSCmdlet.ShouldProcess($destWs, "rewrite folder names/paths")) {
    # string-level rewrite: the workspace references the template name in folder
    # display names, the Content path, and the per-project Saved\VerseProject dir.
    $wsRaw = Get-Content -LiteralPath $destWs -Raw
    # rewrite the verse path segment (account/Template -> account/Name)
    $wsRaw = $wsRaw.Replace("$Account/$TemplateName", "$Account/$Name")
    # rewrite the on-disk project dir (.../Projects/Template/... -> .../Projects/Name/...)
    $wsRaw = $wsRaw.Replace("/projects/$TemplateName/", "/projects/$Name/")
    $wsRaw = $wsRaw.Replace("/Projects/$TemplateName/", "/Projects/$Name/")
    # rewrite the Saved\VerseProject\<Template> per-project workspace dir
    $wsRaw = $wsRaw.Replace("VerseProject/$TemplateName/", "VerseProject/$Name/")
    $wsRaw = $wsRaw.Replace("$TemplateName-Assets", "$Name-Assets")
    [IO.File]::WriteAllText($destWs, $wsRaw, (New-Object Text.UTF8Encoding($false)))
    Ok "workspace paths rewritten"
  }
} else {
  Info "no .code-workspace (skipping)"
}

# ---------------------------------------------------------------------------
# arm via client\setup.ps1 (unless -NoSetup)
# ---------------------------------------------------------------------------
Step "Arm the new project with client\setup.ps1"
if ($NoSetup) {
  Info "skipped (-NoSetup)"
} else {
  $setup = Join-Path $ClientDir 'setup.ps1'
  if (-not (Test-Path -LiteralPath $setup)) {
    Warn "setup.ps1 not found beside this script ($setup) - arm manually."
  } elseif ($PSCmdlet.ShouldProcess($Dest, "setup.ps1 -ProjectPath")) {
    & powershell -ExecutionPolicy Bypass -File $setup -ProjectPath $Dest
    if ($LASTEXITCODE -ne 0) { Warn "setup.ps1 returned $LASTEXITCODE" } else { Ok "armed via setup.ps1" }
  }
}

# ---------------------------------------------------------------------------
# summary
# ---------------------------------------------------------------------------
$mountNote = if (-not $RenamePlugin) { "  (inherited from template; binary content stays valid)" } else { "" }
Write-Host "`n=== NEW PROJECT READY ===" -ForegroundColor Magenta
Write-Host @"
  project dir : $Dest
  .uefnproject: $destProjFile
  projectId   : $newProjectId
  versePath   : $newVersePath
  plugin mount: $PluginName$mountNote

  TO OPEN (requires an editor restart - opening a project closes the current one):
    1. Close the currently-open UEFN editor.
    2. Open '$destProjFile' in UEFN.  On Python startup, Content\Python\init_unreal.py
       auto-arms :8765 (relay) + :8766 (CU bridge); the editor hosts :1962 (Verse build).
    3. 'Upload to Private Version' publishes THIS island independently (its own
       projectId + projectVersePath keep it distinct from the template).
"@ -ForegroundColor Gray
Write-Host "Done." -ForegroundColor Green
