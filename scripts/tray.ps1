<#
.SYNOPSIS
  The UEFNMCP icon in the Windows tray: this PC's status and its owner's privacy switches.

.DESCRIPTION
  Started hidden by the background presence process (src/machine-presence.js) and ended with it.
  It shows whether this PC is checked in, and lets its owner switch, for this PC across every Studio:
    - Start at sign-in
    - Allow remote open, close and sync
    - Take timed pictures
    - Pause everything for 1 hour, 8 hours or 1 day, and Resume
  Each switch is on by default. While signed in, the icon sends a locally scoped request to presence,
  which commits settings on the next check-in. Changes requested on Machines show here after the PC applies them.
  The tray does not call the network.
  Opt out: UEFN_MACHINE_TRAY=0.
#>
param(
  [Parameter(Mandatory = $true)][int]$ParentPid,
  [Parameter(Mandatory = $true)][string]$StateFile,
  [Parameter(Mandatory = $true)][string]$RequestFile
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$MachinesUrl = 'https://uefnmcp.com/portal/machines'
$parentStarted = (Get-Process -Id $ParentPid -ErrorAction Stop).StartTime
$script:state = $null
$script:pending = $null

function Now-Ms { [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() }

function Read-Json([string]$path) {
  try { if ([IO.File]::Exists($path)) { return [IO.File]::ReadAllText($path) | ConvertFrom-Json } } catch {}
  return $null
}

function Request-Privacy([string]$field, $value) {
  if (-not $script:state) { return }
  $patch = @{}
  $previous = Read-Json $RequestFile
  if ($previous -and $previous.scope -eq $script:state.scope -and $previous.request_id -ne $script:state.trayRequest) {
    foreach ($entry in $previous.patch.PSObject.Properties) { $patch[$entry.Name] = $entry.Value }
  }
  $patch[$field] = $value
  $command = @{scope=$script:state.scope; request_id=[guid]::NewGuid().ToString(); patch=$patch}
  $tmp = "$RequestFile.tmp"
  try {
    [IO.File]::WriteAllText($tmp, (ConvertTo-Json -InputObject $command -Compress), (New-Object Text.UTF8Encoding($false)))
    if ([IO.File]::Exists($RequestFile)) { [IO.File]::Replace($tmp, $RequestFile, $null) }
    else { [IO.File]::Move($tmp, $RequestFile) }
    $script:pending = @{ field=$field; value=$value; id=$command.request_id; expires=(Now-Ms) + 90000 }
  } catch {
    $statusItem.Text = 'Could not save the local change'
  } finally {
    if ([IO.File]::Exists($tmp)) { [IO.File]::Delete($tmp) }
  }
}

# A plain round badge: green checked in, orange paused or a switch off, grey signed out or not checked in.
function New-TrayIcon([string]$hex) {
  $bmp = New-Object System.Drawing.Bitmap 32, 32
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.Clear([System.Drawing.Color]::Transparent)
  $fill = New-Object System.Drawing.SolidBrush ([System.Drawing.ColorTranslator]::FromHtml($hex))
  $g.FillEllipse($fill, 1, 1, 30, 30)
  $font = New-Object System.Drawing.Font 'Segoe UI', 15, ([System.Drawing.FontStyle]::Bold), ([System.Drawing.GraphicsUnit]::Pixel)
  $fmt = New-Object System.Drawing.StringFormat
  $fmt.Alignment = 'Center'; $fmt.LineAlignment = 'Center'
  $g.DrawString('U', $font, [System.Drawing.Brushes]::Black, (New-Object System.Drawing.RectangleF 0, 1, 32, 32), $fmt)
  $g.Dispose()
  return [System.Drawing.Icon]::FromHandle($bmp.GetHicon())
}
$icons = @{
  ok = New-TrayIcon '#58E08A'; limited = New-TrayIcon '#FFA64D'; paused = New-TrayIcon '#FFA64D'
  trouble = New-TrayIcon '#FF8F6B'; signed_out = New-TrayIcon '#8B95A7'
}

function Pause-Words([int64]$until) {
  $left = [math]::Max(1, [math]::Round(($until - (Now-Ms)) / 60000))
  if ($left -lt 90) { return "$left min" }
  $h = [math]::Round($left / 60)
  if ($h -lt 36) { return "$h hours" }
  return "$([math]::Round($h / 24)) days"
}

$tray = New-Object System.Windows.Forms.NotifyIcon
$tray.Icon = $icons.signed_out
$tray.Text = 'UEFNMCP'
$tray.Visible = $true

$menu = New-Object System.Windows.Forms.ContextMenuStrip
$statusItem = $menu.Items.Add('UEFNMCP')
$statusItem.Enabled = $false
$open = $menu.Items.Add('Open Machines')
$open.add_Click({ Start-Process $MachinesUrl })
[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))

function Add-Switch([string]$label, [string]$key) {
  $item = New-Object System.Windows.Forms.ToolStripMenuItem $label
  $item.CheckOnClick = $false
  $item.Tag = $key
  $item.add_Click({
    param($sender)
    if ($script:state) {
      $previous = Read-Json $RequestFile
      $shown = $script:state.privacy.($sender.Tag)
      if ($previous -and $previous.scope -eq $script:state.scope -and $previous.request_id -ne $script:state.trayRequest -and
          $previous.patch.PSObject.Properties.Name -contains $sender.Tag) { $shown = $previous.patch.($sender.Tag) }
      Request-Privacy $sender.Tag (-not $shown)
    }
    Update-Tray
  })
  [void]$menu.Items.Add($item)
  return $item
}
$autoItem = Add-Switch 'Start at sign-in' 'autostart'
$remoteItem = Add-Switch 'Allow remote open, close and sync' 'remote_commands'
$stillsItem = Add-Switch 'Take timed pictures' 'stills'
[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))

$pauseItem = New-Object System.Windows.Forms.ToolStripMenuItem 'Pause commands and timed pictures'
foreach ($choice in @(@('For 1 hour', 60), @('For 8 hours', 480), @('For 1 day', 1440))) {
  $sub = New-Object System.Windows.Forms.ToolStripMenuItem $choice[0]
  $sub.Tag = [int64]$choice[1]
  $sub.add_Click({
    param($sender)
    Request-Privacy 'paused_until' ((Now-Ms) + $sender.Tag * 60000)
    Update-Tray
  })
  [void]$pauseItem.DropDownItems.Add($sub)
}
[void]$menu.Items.Add($pauseItem)
$resumeItem = $menu.Items.Add('Resume now')
$resumeItem.add_Click({ Request-Privacy 'paused_until' $null; Update-Tray })
$tray.ContextMenuStrip = $menu
$tray.add_MouseClick({ param($s, $e) if ($e.Button -eq [System.Windows.Forms.MouseButtons]::Left) { Start-Process $MachinesUrl } })

function Update-Tray {
  $script:state = Read-Json $StateFile
  $s = $script:state
  $p = $s.privacy
  $paused = $null -ne $p.paused_until -and $p.paused_until -gt (Now-Ms)
  foreach ($item in @($autoItem,$remoteItem,$stillsItem,$pauseItem,$resumeItem)) { $item.Enabled = [bool]$s }
  $autoItem.Checked = $p.autostart
  $remoteItem.Checked = $p.remote_commands
  $stillsItem.Checked = $p.stills
  $pauseItem.Visible = -not $paused
  $resumeItem.Visible = $paused
  $state = if ($s -and $s.state) { [string]$s.state } else { 'signed_out' }
  if ($state -eq 'ok' -and ($paused -or -not $p.remote_commands -or -not $p.stills)) { $state = if ($paused) { 'paused' } else { 'limited' } }
  $words = switch ($state) {
    'ok' { if ($s.studios) { "On Machines in $($s.studios) studio$(if ($s.studios -ne 1) { 's' })" } else { 'Checked in' } }
    'paused' { "Paused for $(Pause-Words $p.paused_until) more" }
    'limited' { 'Checked in, some switches off' }
    'trouble' { 'Cannot reach UEFNMCP just now' }
    default { 'Not signed in yet' }
  }
  if ($state -eq 'paused' -and -not $paused) { $state = 'ok' }
  if ($state -notin @('ok','paused','limited','trouble')) { $state = 'signed_out' }
  if ($script:pending -and $p) {
    if ($s.trayRequest -eq $script:pending.id -and $s.trayOutcome -ne 'failed' -and $p.($script:pending.field) -eq $script:pending.value) { $script:pending = $null }
    elseif ($s.trayRequest -eq $script:pending.id -or (Now-Ms) -ge $script:pending.expires) {
      $script:pending = $null
      $words = 'Local change could not be confirmed'
    } else { $words = 'Applying on the next signed check-in' }
  }
  $statusItem.Text = "UEFNMCP: $words"
  $tray.Icon = $icons[$state]
  $text = "UEFNMCP: $words"
  $tray.Text = if ($text.Length -gt 63) { $text.Substring(0, 63) } else { $text }
}

# Follow presence: refresh every 2 seconds, and leave when it ends.
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 2000
$timer.add_Tick({
  $live = Get-Process -Id $ParentPid -ErrorAction SilentlyContinue
  if (-not $live -or $live.StartTime -ne $parentStarted) {
    $timer.Stop(); $tray.Visible = $false; [System.Windows.Forms.Application]::Exit(); return
  }
  try { Update-Tray } catch { }
})
try { Update-Tray; $timer.Start(); [System.Windows.Forms.Application]::Run() }
finally { $timer.Dispose(); $tray.Dispose(); $menu.Dispose(); foreach ($icon in $icons.Values) { $icon.Dispose() } }
