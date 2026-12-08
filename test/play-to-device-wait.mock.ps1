# Dot-source the playback script and check wait outcomes without a device.
$ErrorActionPreference = 'Stop'
. (Join-Path (Split-Path -Parent $PSScriptRoot) 'client/play-to-device.ps1')

function Check($Condition, $Message) {
  if (-not $Condition) { throw $Message }
}

$cableName = 'CABLE Input (VB-Audio Virtual Cable)'
$render = [pscustomobject]@{ Name = $cableName; Id = 'render-a' }
$replacement = [pscustomobject]@{ Name = $cableName; Id = 'render-b' }
$duplicate = [pscustomobject]@{ Name = $cableName.ToLowerInvariant(); Id = 'render-c' }
Check ((Select-Device @($render) $cableName 'render-a').Id -ceq 'render-a') 'pinned render endpoint did not resolve'
Check ($null -eq (Select-Device @($replacement) $cableName 'render-a')) 'render endpoint changed at the final lookup'
Check ($null -eq (Select-Device @($render, $duplicate) $cableName 'render-a')) 'ambiguous render name passed final lookup'
Check ($null -eq (Select-Device @($duplicate) $cableName 'render-c')) 'case-folded render name passed final lookup'
Check ((Select-Device @($duplicate) $cableName).Id -ceq 'render-c') 'ordinary playback lost case-folded lookup'

$started = '2026-12-06T23:00:00.000Z'
$ended = '2026-12-06T23:00:01.960Z'

$done = Resolve-PlaybackWait -State 'None' -MediaEnded $true -StartedAt $started -ObservedAt $ended
Check (($done.kind -eq 'completed') -and ($done.ok -eq $true) -and ($done.played -eq $true) -and ($done.ended_at -eq $ended)) 'media ended was not completion'

$doneNone = Resolve-PlaybackWait -State 'None' -StartedAt $started -ObservedAt $ended
Check (($doneNone.played -eq $true) -and ($doneNone.ok -eq $true)) 'state None was not completion'

$race = Resolve-PlaybackWait -State 'None' -TimedOut $true -StartedAt $started -ObservedAt $ended
Check ($race.played -eq $true) 'a clip that reached None at the deadline was a timeout'

$failed = Resolve-PlaybackWait -State 'Playing' -FailureMessage 'device removed' -TimedOut $true -MediaEnded $true -StartedAt $started -ObservedAt $ended
Check (($failed.played -eq $false) -and ($failed.ok -eq $false) -and ($failed.code -eq 'playback_failed') -and ($null -eq $failed.ended_at)) 'a media failure was reported as played'

$stall = Resolve-PlaybackWait -State 'Buffering' -StallMs 8000 -StartedAt $started -ObservedAt $ended
Check (($stall.played -eq $false) -and ($stall.code -eq 'playback_stalled') -and ($null -eq $stall.ended_at)) 'a buffering stall was reported as played'

$stallDeadline = Resolve-PlaybackWait -State 'Buffering' -TimedOut $true -StallMs 0 -StartedAt $started -ObservedAt $ended
Check (($stallDeadline.played -eq $false) -and ($stallDeadline.code -eq 'playback_stalled')) 'a deadline while buffering was reported as played'

$opening = Resolve-PlaybackWait -State 'Opening' -TimedOut $true -StartedAt $started -ObservedAt $ended
Check (($opening.played -eq $false) -and ($opening.code -eq 'playback_stalled')) 'a deadline while opening was reported as played'

$openingStall = Resolve-PlaybackWait -State 'Opening' -StallMs 8000 -StartedAt $started -ObservedAt $ended
Check (($openingStall.played -eq $false) -and ($openingStall.code -eq 'playback_stalled')) 'an opening stall was reported as played'

$brief = Resolve-PlaybackWait -State 'Buffering' -StallMs 7999 -StartedAt $started -ObservedAt $ended
Check ($brief.kind -eq 'continue') 'a short buffer was treated as a stall'

$timeout = Resolve-PlaybackWait -State 'Playing' -TimedOut $true -StallMs 60000 -StartedAt $started -ObservedAt $ended
Check (($timeout.played -eq $false) -and ($timeout.ok -eq $false) -and ($timeout.code -eq 'playback_timeout') -and ($null -eq $timeout.ended_at)) 'a deadline while playing was reported as played'

$still = Resolve-PlaybackWait -State 'Playing' -StallMs 60000 -StartedAt $started -ObservedAt $ended
Check ($still.kind -eq 'continue') 'in-progress playback was treated as finished'

$tail = Resolve-PlaybackWait -State 'Playing' -DurationKnown $true -DurationTicks 10000000 -PositionTicks 10000000 -StartedAt $started -ObservedAt $ended
Check ($tail.kind -eq 'continue') 'playing at the last sample was treated as finished'

$paused = Resolve-PlaybackWait -State 'Paused' -DurationKnown $true -DurationTicks 10000000 -PositionTicks 9600000 -StartedAt $started -ObservedAt $ended
Check ($paused.played -eq $true) 'paused at the end of the clip was not completion'

$middle = Resolve-PlaybackWait -State 'Paused' -DurationKnown $true -DurationTicks 100000000 -PositionTicks 10000000 -StartedAt $started -ObservedAt $ended
Check ($middle.kind -eq 'continue') 'a pause in the middle of the clip was treated as finished'

foreach ($result in @($failed, $stall, $stallDeadline, $timeout)) {
  $json = Format-PlaybackJson $result
  Check (($json -match '"played":false') -and ($json -notmatch '"played":true') -and ($json -match '"ended_at":null')) "failure JSON claimed the clip played: $json"
}
Check ((Format-PlaybackJson $stall) -match 'playback_stalled') 'stall JSON lost playback_stalled'
Check ((Format-PlaybackJson $timeout) -match 'playback_timeout') 'timeout JSON lost playback_timeout'
Check ((Format-PlaybackJson $failed) -match 'playback_failed') 'failure JSON lost playback_failed'
$okJson = Format-PlaybackJson $done
Check (($okJson -match '"played":true') -and ($okJson -match [regex]::Escape($ended)) -and ($okJson -notmatch 'playback_timeout') -and ($okJson -notmatch 'playback_stalled')) 'completion JSON was not a finished clip'

Write-Output 'PASS: playback wait outcomes'
