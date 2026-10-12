param([string]$CandidatePath = (Join-Path (Split-Path -Parent $PSScriptRoot) 'client/relaunch_editor.ps1'))
$ErrorActionPreference = 'Stop'
$tokens = $null; $parseErrors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($CandidatePath, [ref]$tokens, [ref]$parseErrors)
if ($parseErrors.Count) { throw ($parseErrors | Out-String) }
$helperNames = @('Get-RelaunchProcess', 'Stop-RelaunchProcess', 'Assert-RelaunchTargetsStopped')
$helpers = @($ast.FindAll({ param($node)
  $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $helperNames -contains $node.Name
}, $true))
if ($helpers.Count -ne 3) { throw 'Expected exactly three isolated helper definitions' }
# Extract definitions only. NEVER dot-source or execute the relaunch script.
foreach ($helper in $helpers) { Invoke-Expression $helper.Extent.Text }

function Info($Message) { }
function Get-Process {
  [CmdletBinding()] param([int]$Id)
  if ($script:QueryFailure) { throw 'mock access denied' }
  if ($PSBoundParameters.ContainsKey('Id')) {
    if ($script:Processes.ContainsKey($Id)) { return $script:Processes[$Id] }
    Write-Error -Message 'mock process not found' -ErrorId NoProcessFoundForGivenId -Category ObjectNotFound -ErrorAction Stop
  } else { return @($script:Processes.Values) }
}
function taskkill.exe {
  param([Parameter(ValueFromRemainingArguments=$true)][object[]]$Arguments)
  $script:KillCalls++
  $targetId = [int]$Arguments[([Array]::IndexOf($Arguments, '/PID') + 1)]
  $global:LASTEXITCODE = 0
  switch ($script:Mode) {
    'tree' { $script:Processes.Remove(1); $script:Processes.Remove(2) }
    'staleRace' {
      $script:Processes.Remove($targetId)
      $global:LASTEXITCODE = 128
      Write-Error 'mock stale PID after tree kill' -ErrorAction Stop
    }
    'blocked' { $global:LASTEXITCODE = 5; 'mock access denied' }
    'falseSuccess' { }
    default { $script:Processes.Remove($targetId) }
  }
}
if ((Get-Command taskkill.exe).CommandType -ne 'Function' -or (Get-Command Get-Process).CommandType -ne 'Function') {
  throw 'Process command mocks are not installed; refuse to run'
}
function Reset-Mock {
  $script:Processes = @{}
  $script:KillCalls = 0
  $script:QueryFailure = $false
  $script:Mode = 'normal'
}
function Target([int]$Value, [string]$Name) { [pscustomobject]@{Id=$Value;ProcessName=$Name} }
function Check($Condition, $Message) { if (-not $Condition) { throw $Message } }
function Expect-Failure([scriptblock]$Action, [string]$Pattern) {
  $failed = $false
  try { & $Action } catch { $failed = $true; Check ($_.Exception.Message -match $Pattern) "Wrong failure: $_" }
  Check $failed 'Expected failure was suppressed'
}

Reset-Mock
$script:Mode = 'tree'
$client = Target 1 'FortniteClient-Win64-Shipping'
$launcher = Target 2 'FortniteLauncher'
$editor = Target 3 'UnrealEditorFortnite-Win64-Shipping'
$script:Processes[1]=$client; $script:Processes[2]=$launcher; $script:Processes[3]=$editor
Stop-RelaunchProcess $client
Stop-RelaunchProcess $launcher
$script:Mode = 'normal'
Stop-RelaunchProcess $editor
Assert-RelaunchTargetsStopped @($client.ProcessName,$launcher.ProcessName,$editor.ProcessName)
Check ($script:KillCalls -eq 2) 'Tree-removed launcher should skip stale kill and still reach editor'

Reset-Mock
$script:Mode='staleRace'; $script:Processes[3]=$editor
Stop-RelaunchProcess $editor
Check (-not $script:Processes.ContainsKey(3)) 'Race removal was not recognized'
Check ($ErrorActionPreference -eq 'Stop') 'Native error handling leaked preference'

Reset-Mock
$script:Mode='blocked'; $script:Processes[3]=$editor
Expect-Failure { Stop-RelaunchProcess $editor } 'taskkill failed'
Check ($script:Processes.ContainsKey(3)) 'Mock surviving editor disappeared'

Reset-Mock
$script:Mode='falseSuccess'; $script:Processes[3]=$editor
Stop-RelaunchProcess $editor
Expect-Failure { Assert-RelaunchTargetsStopped @($editor.ProcessName) } 'still running'

Reset-Mock
$script:Processes[3]=(Target 3 'PeerEditor')
Expect-Failure { Stop-RelaunchProcess $editor } 'refusing stale inventory kill'
Check ($script:KillCalls -eq 0) 'Reused PID must not receive a kill'

Reset-Mock
$script:QueryFailure=$true
Expect-Failure { Stop-RelaunchProcess $editor } 'access denied'
Check ($script:KillCalls -eq 0) 'A failed process query must not look absent'

Reset-Mock
Stop-RelaunchProcess $editor
Assert-RelaunchTargetsStopped @($editor.ProcessName)
Check ($script:KillCalls -eq 0) 'Already absent process must not be killed'

Write-Output 'PASS: 7 mocked process scenarios; candidate parsed; no real process commands executed'
