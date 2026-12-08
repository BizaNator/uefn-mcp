<#
.SYNOPSIS
  List Windows playback and capture device names, or play one wav to one named playback device.

.DESCRIPTION
  Uses the built-in Windows media player in shared mode. It selects the device
  the caller names. It does not change the default playback device, endpoint
  volume, microphone selection, or any application setting. It does not record
  and it does not send key input. With -Wait, the process reports playback
  only after the clip ends. A media failure, a buffering stall, or the wait
  deadline is not reported as played.
#>
param(
  [ValidateSet('List', 'Play')]
  [string]$Action,
  [string]$Device = '',
  [string]$ExpectedDeviceId = '',
  [string]$WavPath = '',
  [int]$MaxMs = 30000,
  [switch]$Wait
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

try {
  if ($PSVersionTable.PSVersion.Major -lt 6) {
    $utf8 = New-Object System.Text.UTF8Encoding $false
    [Console]::OutputEncoding = $utf8
    $OutputEncoding = $utf8
  }
} catch {}

function Json-Escape([string]$Text) {
  if ($null -eq $Text) { return '' }
  $sb = New-Object System.Text.StringBuilder
  foreach ($ch in $Text.ToCharArray()) {
    $code = [int]$ch
    if ($ch -eq '"') { [void]$sb.Append('\"') }
    elseif ($ch -eq '\') { [void]$sb.Append('\\') }
    elseif ($code -eq 10) { [void]$sb.Append('\n') }
    elseif ($code -eq 13) { [void]$sb.Append('\r') }
    elseif ($code -eq 9) { [void]$sb.Append('\t') }
    elseif ($code -lt 32) { [void]$sb.Append(('\u{0:x4}' -f $code)) }
    else { [void]$sb.Append($ch) }
  }
  return $sb.ToString()
}

function Write-Json([string]$Json) {
  [Console]::Out.WriteLine($Json)
  [Console]::Out.Flush()
}

function Clip-Text([string]$Text, [int]$Max) {
  if ($null -eq $Text) { return '' }
  $flat = $Text -replace '[\r\n]+', ' '
  if ($flat.Length -le $Max) { return $flat }
  return $flat.Substring(0, $Max)
}

function Format-Utc([DateTime]$Value) {
  return $Value.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fff') + 'Z'
}

function Await-WinRt($AsyncOperation, $ResultType) {
  $asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  }) | Select-Object -First 1
  if (-not $asTask) { throw 'Windows Runtime async bridge is unavailable' }
  $task = $asTask.MakeGenericMethod($ResultType).Invoke($null, @($AsyncOperation))
  $null = $task.Wait()
  if ($task.IsFaulted) { throw $task.Exception.GetBaseException() }
  return $task.Result
}

function Get-Devices($Selector) {
  $op = [Windows.Devices.Enumeration.DeviceInformation]::FindAllAsync($Selector)
  $collType = [Windows.Devices.Enumeration.DeviceInformationCollection, Windows.Devices.Enumeration, ContentType=WindowsRuntime]
  $found = Await-WinRt $op $collType
  $items = New-Object System.Collections.Generic.List[object]
  if ($found) {
    foreach ($item in $found) { $items.Add($item) }
  }
  return $items
}

function Json-DeviceObjects($Devices) {
  $parts = New-Object System.Collections.Generic.List[string]
  foreach ($item in @($Devices)) {
    if ($null -eq $item) { continue }
    $parts.Add(('{{"name":"{0}","id":"{1}"}}' -f (Json-Escape ([string]$item.Name)), (Json-Escape ([string]$item.Id))))
  }
  if ($parts.Count -eq 0) { return '[]' }
  return '[' + [string]::Join(',', $parts.ToArray()) + ']'
}

function Json-Names($Devices) {
  $parts = New-Object System.Collections.Generic.List[string]
  foreach ($item in @($Devices)) {
    if ($null -eq $item) { continue }
    $parts.Add('"' + (Json-Escape ([string]$item.Name)) + '"')
  }
  if ($parts.Count -eq 0) { return '[]' }
  return '[' + [string]::Join(',', $parts.ToArray()) + ']'
}

function Select-Device($Devices, [string]$Wanted, [string]$EndpointId = '') {
  $exact = @()
  $folded = @()
  $needle = $Wanted.ToLowerInvariant()
  foreach ($item in @($Devices)) {
    if ($null -eq $item) { continue }
    $name = [string]$item.Name
    if ($name -eq $Wanted) { $exact += $item }
    if ($name.ToLowerInvariant() -eq $needle) { $folded += $item }
  }
  if ($EndpointId) {
    if ($folded.Count -eq 1 -and ([string]$folded[0].Name -ceq $Wanted) -and
        ([string]$folded[0].Id -ceq $EndpointId)) { return $folded[0] }
    return $null
  }
  if ($exact.Count -eq 1) { return $exact[0] }
  if ($exact.Count -eq 0 -and $folded.Count -eq 1) { return $folded[0] }
  return $null
}

function Write-Failure([string]$Code, [string]$Message) {
  Write-Json ('{"ok":false,"played":false,"code":"' + $Code + '","error":"' + (Json-Escape (Clip-Text $Message 400)) + '"}')
}

function Test-PlaybackActive([string]$State) {
  return $State -eq 'Playing' -or $State -eq 'Opening' -or $State -eq 'Buffering'
}

# Wait outcome for -Wait. Completion is MediaEnded or a state that has left
# Opening/Buffering/Playing at the natural end. Failure wins over the clock.
# Opening or Buffering that stops advancing, or is still in that state at the
# deadline, is a stall. Any other deadline is a timeout. played is true only
# for completion.
function Resolve-PlaybackWait {
  param(
    [string]$State = '',
    [bool]$TimedOut = $false,
    [bool]$MediaEnded = $false,
    [string]$FailureMessage = '',
    [long]$PositionTicks = 0,
    [long]$DurationTicks = 0,
    [bool]$DurationKnown = $false,
    [double]$StallMs = 0,
    [int]$StallLimitMs = 8000,
    [string]$StartedAt = '',
    [string]$ObservedAt = ''
  )
  $reachedEnd = $false
  if ($DurationKnown -and $DurationTicks -gt 0) {
    $slop = [long]5000000
    $target = $DurationTicks - $slop
    if ($target -lt 0) { $target = [long]0 }
    if ($PositionTicks -ge $target) { $reachedEnd = $true }
  }
  $buffering = $State -eq 'Buffering' -or $State -eq 'Opening'
  $stalled = $buffering -and $StallMs -ge $StallLimitMs
  if ($FailureMessage) {
    return @{
      kind = 'failed'
      ok = $false
      played = $false
      code = 'playback_failed'
      error = $FailureMessage
      started_at = $StartedAt
      ended_at = $null
      state = $State
    }
  }
  if ($MediaEnded -or ((-not (Test-PlaybackActive $State)) -and ($State -eq 'None' -or $reachedEnd))) {
    return @{
      kind = 'completed'
      ok = $true
      played = $true
      code = $null
      error = $null
      started_at = $StartedAt
      ended_at = $ObservedAt
      state = $State
    }
  }
  if ($stalled -or ($TimedOut -and $buffering)) {
    return @{
      kind = 'stalled'
      ok = $false
      played = $false
      code = 'playback_stalled'
      error = 'Playback stalled before the clip ended.'
      started_at = $StartedAt
      ended_at = $null
      state = $State
    }
  }
  if ($TimedOut) {
    return @{
      kind = 'timeout'
      ok = $false
      played = $false
      code = 'playback_timeout'
      error = 'Playback did not finish before the wait deadline.'
      started_at = $StartedAt
      ended_at = $null
      state = $State
    }
  }
  return @{
    kind = 'continue'
    ok = $false
    played = $false
    code = $null
    error = $null
    started_at = $StartedAt
    ended_at = $null
    state = $State
  }
}

function Format-PlaybackJson($Result) {
  if ($Result.played -eq $true -and $Result.ok -eq $true) {
    return '{"ok":true,"played":true,"started_at":"' + (Json-Escape ([string]$Result.started_at)) + '","ended_at":"' + (Json-Escape ([string]$Result.ended_at)) + '"}'
  }
  $code = [string]$Result.code
  if (-not $code) { $code = 'playback_failed' }
  $errorText = [string]$Result.error
  if (-not $errorText) { $errorText = 'Playback did not finish.' }
  return '{"ok":false,"played":false,"code":"' + (Json-Escape $code) + '","error":"' + (Json-Escape (Clip-Text $errorText 400)) + '","started_at":"' + (Json-Escape ([string]$Result.started_at)) + '","ended_at":null,"state":"' + (Json-Escape ([string]$Result.state)) + '"}'
}

function Get-PlaybackSample($Player) {
  $state = ''
  $position = [long]0
  $duration = [long]0
  $known = $false
  try { $state = [string]$Player.PlaybackSession.PlaybackState } catch {}
  try { $position = [long]$Player.PlaybackSession.Position.Ticks } catch {}
  try {
    $natural = $Player.PlaybackSession.NaturalDuration
    $ticks = [long]$natural.Ticks
    if ($ticks -gt 0) {
      $duration = $ticks
      $known = $true
    }
  } catch {}
  return @{ State = $state; PositionTicks = $position; DurationTicks = $duration; DurationKnown = $known }
}

function Wait-Playback($Player, [string]$StartedAt, [DateTime]$EndLimit) {
  $lastTicks = [long]-1
  $lastMove = [DateTime]::UtcNow
  $decision = $null
  while ($true) {
    $timedOut = [DateTime]::UtcNow -ge $EndLimit
    $sample = Get-PlaybackSample $Player
    $stallMs = ([DateTime]::UtcNow - $lastMove).TotalMilliseconds
    if ($sample.PositionTicks -gt $lastTicks) {
      $lastTicks = [long]$sample.PositionTicks
      $lastMove = [DateTime]::UtcNow
      $stallMs = 0
    }
    $failure = ''
    if ($script:PlaybackWatch.Failure) { $failure = [string]$script:PlaybackWatch.Failure }
    $decision = Resolve-PlaybackWait -State $sample.State -TimedOut $timedOut -MediaEnded ([bool]$script:PlaybackWatch.Ended) -FailureMessage $failure -PositionTicks $sample.PositionTicks -DurationTicks $sample.DurationTicks -DurationKnown ([bool]$sample.DurationKnown) -StallMs $stallMs -StartedAt $StartedAt -ObservedAt (Format-Utc ([DateTime]::UtcNow))
    if ($decision.kind -ne 'continue') { return $decision }
    if ($timedOut) {
      return (Resolve-PlaybackWait -State $sample.State -TimedOut $true -MediaEnded ([bool]$script:PlaybackWatch.Ended) -FailureMessage $failure -PositionTicks $sample.PositionTicks -DurationTicks $sample.DurationTicks -DurationKnown ([bool]$sample.DurationKnown) -StallMs $stallMs -StartedAt $StartedAt -ObservedAt (Format-Utc ([DateTime]::UtcNow)))
    }
    Start-Sleep -Milliseconds 20
  }
}

# Definitions above are safe to dot-source. The entry point runs only when executed.
if ($MyInvocation.InvocationName -ne '.') {
$player = $null
$reported = $false
$started = $null
$outcome = $null
try {
  if ($Action -ne 'List' -and $Action -ne 'Play') {
    Write-Failure 'invalid_action' 'Action must be List or Play.'
    $reported = $true
  } else {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime | Out-Null
  $null = [Windows.Devices.Enumeration.DeviceInformation, Windows.Devices.Enumeration, ContentType=WindowsRuntime]
  $null = [Windows.Media.Devices.MediaDevice, Windows.Media.Devices, ContentType=WindowsRuntime]
  $render = Get-Devices ([Windows.Media.Devices.MediaDevice]::GetAudioRenderSelector())
  $capture = Get-Devices ([Windows.Media.Devices.MediaDevice]::GetAudioCaptureSelector())

  if ($Action -eq 'List') {
    Write-Json ('{"ok":true,"playback":' + (Json-DeviceObjects $render) + ',"capture":' + (Json-DeviceObjects $capture) + '}')
    $reported = $true
  } else {
    $wanted = $Device.Trim()
    $chosen = $null
    if ($wanted) { $chosen = Select-Device $render $wanted $ExpectedDeviceId }
    if (-not $chosen) {
      Write-Json ('{"ok":false,"played":false,"code":"device_not_found","error":"No playback device matched the requested name.","devices":{"playback":' + (Json-Names $render) + ',"capture":' + (Json-Names $capture) + '}}')
      $reported = $true
    } elseif (-not (Test-Path -LiteralPath $WavPath -PathType Leaf)) {
      Write-Failure 'file_not_found' 'Wav path was not a file.'
      $reported = $true
    } else {
      $null = [Windows.Media.Playback.MediaPlayer, Windows.Media.Playback, ContentType=WindowsRuntime]
      $null = [Windows.Media.Core.MediaSource, Windows.Media.Core, ContentType=WindowsRuntime]
      $null = [Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime]
      $player = [Windows.Media.Playback.MediaPlayer]::new()
      try { $player.CommandManager.IsEnabled = $false } catch {}
      $player.AudioDevice = $chosen
      $fileType = [Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime]
      $file = Await-WinRt ([Windows.Storage.StorageFile]::GetFileFromPathAsync($WavPath)) $fileType
      $player.Source = [Windows.Media.Core.MediaSource]::CreateFromStorageFile($file)
      $script:PlaybackWatch = @{ Failure = $null; Ended = $false }
      try {
        $null = $player.add_MediaFailed({
          param($Sender, $EventArgs)
          $message = 'Playback failed.'
          try {
            if ($EventArgs.ErrorMessage) { $message = [string]$EventArgs.ErrorMessage }
          } catch {}
          $script:PlaybackWatch.Failure = $message
        })
      } catch {}
      try {
        $null = $player.add_MediaEnded({ $script:PlaybackWatch.Ended = $true })
      } catch {}
      $player.Play()

      $startLimit = [DateTime]::UtcNow.AddSeconds(10)
      $playing = $false
      while ([DateTime]::UtcNow -lt $startLimit) {
        if ($script:PlaybackWatch.Failure) { throw [string]$script:PlaybackWatch.Failure }
        $state = [string]$player.PlaybackSession.PlaybackState
        if ($state -eq 'Playing') { $playing = $true; break }
        Start-Sleep -Milliseconds 20
      }
      if ($script:PlaybackWatch.Failure) { throw [string]$script:PlaybackWatch.Failure }
      if (-not $playing) { throw 'Playback did not start on the named device.' }
      $started = Format-Utc ([DateTime]::UtcNow)

      if (-not $Wait) {
        Write-Json ('{"ok":true,"played":true,"started_at":"' + (Json-Escape $started) + '","ended_at":null}')
        $reported = $true
      }

      if ($MaxMs -lt 1000) { $MaxMs = 1000 }
      if ($MaxMs -gt 200000) { $MaxMs = 200000 }
      $endLimit = [DateTime]::UtcNow.AddMilliseconds($MaxMs)
      if ($Wait) {
        $outcome = Wait-Playback $player $started $endLimit
      } else {
        while ([DateTime]::UtcNow -lt $endLimit) {
          $state = [string]$player.PlaybackSession.PlaybackState
          if ($state -ne 'Playing' -and $state -ne 'Opening' -and $state -ne 'Buffering') { break }
          Start-Sleep -Milliseconds 20
        }
      }
    }
  }
  }
} catch {
  if (-not $reported) {
    $code = 'playback_failed'
    if ($Action -eq 'List') { $code = 'device_list_failed' }
    Write-Failure $code $_.Exception.Message
    $reported = $true
  }
} finally {
  if ($player) {
    try { $player.Pause() } catch {}
    try { $player.Dispose() } catch {}
  }
}

if (-not $reported -and $outcome) {
  Write-Json (Format-PlaybackJson $outcome)
}
exit 0
}
