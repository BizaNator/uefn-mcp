# Runs the actual installer function against a fake per-user Registry and launcher.
$ErrorActionPreference='Stop'
$install = Join-Path $PSScriptRoot '..\install.ps1'
$tokens=$null
$errors=$null
$ast=[System.Management.Automation.Language.Parser]::ParseFile($install,[ref]$tokens,[ref]$errors)
if ($errors) { throw 'Installer parse failed.' }
$function=$ast.Find({param($x) $x -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $x.Name -eq 'Set-BackgroundPresence'},$true)
if (-not $function) { throw 'Missing installer registration function.' }
. ([scriptblock]::Create($function.Extent.Text))
$script:registry=@{}
$script:launches=0
$script:OS = $env:OS
$env:OS = 'Windows_NT'
$run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$policy = 'HKCU:\Software\UEFN-MCP\MachinePrivacy'
function Execute-InstallerSetup {
  [CmdletBinding(SupportsShouldProcess=$true)]
  param([switch]$Remove,[switch]$PreserveAbsent)
  function New-Item { param($Path, [switch]$Force) if (-not $script:registry.ContainsKey($Path)) { $script:registry[$Path]=@{} } }
  function Get-ItemPropertyValue {
    param($LiteralPath, $Name, $ErrorAction)
    if (-not $script:registry.ContainsKey($LiteralPath)) {
      throw [System.Management.Automation.ItemNotFoundException]::new('Missing key')
    }
    if (-not $script:registry[$LiteralPath].ContainsKey($Name)) {
      throw [System.Management.Automation.PSArgumentException]::new('Missing value within key')
    }
    $script:registry[$LiteralPath][$Name]
  }
  function Set-ItemProperty { param($Path,$Name,$Value) $script:registry[$Path][$Name]=$Value }
  function Remove-ItemProperty { param($Path,$Name,$ErrorAction) if ($script:registry.ContainsKey($Path)) { $script:registry[$Path].Remove($Name) } }
  function Start-Process { param($FilePath, $ArgumentList, $WindowStyle, $WorkingDirectory) $script:launches++ }
  function Test-Path { param($Path) $true }
  function Get-Command { param($Name,$ErrorAction) @{ Source='C:\Synthetic\node.exe' } }
  function Ok { param($Message) }
  function Info { param($Message) }
  function Warn { param($Message) throw $Message }
  Set-BackgroundPresence -Dir $PSScriptRoot -Remove:$Remove -PreserveAbsent:$PreserveAbsent
}
try {
  Execute-InstallerSetup
  if ($script:launches -ne 1 -or -not $script:registry[$run]['UEFN-MCP-Presence']) { throw 'Fresh setup failed to register and start the one resident.' }
  Execute-InstallerSetup -Remove
  if ($script:registry[$run]['UEFN-MCP-Presence'] -or $script:registry[$policy]['AutostartOff'] -ne 1) { throw 'Opt-out did not remove the Run entry and persist.' }
  Execute-InstallerSetup
  if ($script:launches -ne 1 -or $script:registry[$run]['UEFN-MCP-Presence']) { throw 'Ordinary update revived an opted-out resident.' }
  $script:registry.Clear()
  $script:registry[$run]=@{}
  $script:registry[$policy]=@{}
  Execute-InstallerSetup -PreserveAbsent
  if ($script:launches -ne 1 -or $script:registry[$run]['UEFN-MCP-Presence'] -or $script:registry[$policy]['AutostartOff'] -ne 1) { throw 'Upgrade revived the sign-in entry removed by an older client.' }
  'Machine privacy startup policy fixture passed.'
} finally { $env:OS = $script:OS }
