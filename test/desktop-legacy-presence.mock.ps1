$ErrorActionPreference='Stop'
. "$PSScriptRoot/../client/desktop-legacy-presence.ps1" -DefinitionsOnly
function Check($Ok) { if (-not $Ok) { throw 'legacy takeover fixture failed' } }
$dir=Join-Path ([IO.Path]::GetTempPath()) ("legacy-presence-"+[guid]::NewGuid())
[IO.Directory]::CreateDirectory($dir) | Out-Null
try {
  $journal=Join-Path $dir 'receipts.json'
  $launcher=Join-Path $dir 'scripts/presence.mjs'
  $resident=@{ProcessId=77;ParentProcessId=11;SessionId=4;Name='node.exe'}
  $sync=@{ProcessId=78;ParentProcessId=77;SessionId=4;Name='powershell.exe';CommandLine='powershell -c sync'}
  $uefn=@{ProcessId=79;ParentProcessId=1;SessionId=4;Name='UnrealEditorFortnite-Win64-Shipping.exe'}
  Check (Test-LegacyIdle @($resident) 77 4 $launcher $journal)
  Check (-not (Test-LegacyIdle @($resident,$sync) 77 4 $launcher $journal))
  Check (-not (Test-LegacyIdle @($resident,$uefn) 77 4 $launcher $journal))
  $until=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()+10000
  [IO.File]::WriteAllText($journal,"[[""key"",{""until"":$until}]]")
  Check (-not (Test-LegacyIdle @($resident) 77 4 $launcher $journal))
  [IO.File]::WriteAllText($journal,"[[""key"",{""until"":$until,""terminal"":{},""delivery"":{}}]]")
  Check (-not (Test-LegacyIdle @($resident) 77 4 $launcher $journal))
  [IO.File]::WriteAllText($journal,"[[""key"",{""until"":$until,""terminal"":{}}]]")
  Check (Test-LegacyIdle @($resident) 77 4 $launcher $journal)
  Write-Output 'PASS inert legacy takeover fixtures'
} finally { Remove-Item -LiteralPath $dir -Recurse -Force }
