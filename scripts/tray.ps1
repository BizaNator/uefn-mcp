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
  Each switch is on by default. A change is written to privacy.json in -StateDir; presence reads it
  within a few seconds and sends it to the Studios, where the PC's card on Machines shows it. A change
  made on Machines comes back the same way and shows here.
  It reads and writes only privacy.json and reads presence-status.json. It sends nothing itself.
  Opt out: UEFN_MACHINE_TRAY=0.
#>
param(
  [Parameter(Mandatory = $true)][int]$ParentPid,
  [Parameter(Mandatory = $true)][string]$StateDir,
  [string]$MachinesUrl = 'https://uefnmcp.com/portal/machines'
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$privacyFile = Join-Path $StateDir 'privacy.json'
$statusFile = Join-Path $StateDir 'presence-status.json'
$maxPauseMs = 7 * 24 * 60 * 60 * 1000

function Now-Ms { [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() }

function Read-Json([string]$path) {
  try { if (Test-Path -LiteralPath $path) { return Get-Content -LiteralPath $path -Raw -Encoding UTF8 | ConvertFrom-Json } } catch { }
  return $null
}

# Every switch reads on unless the file says otherwise; a pause that has passed reads as none.
function Read-Privacy {
  $raw = Read-Json $privacyFile
  $p = [ordered]@{ autostart = $true; remote_commands = $true; stills = $true; paused_until = $null; updated_at = 0 }
  if ($raw) {
    foreach ($k in 'autostart', 'remote_commands', 'stills') {
      if ($raw.PSObject.Properties.Name -contains $k -and $raw.$k -is [bool]) { $p[$k] = $raw.$k }
    }
    if ($raw.paused_until -and [double]$raw.paused_until -gt (Now-Ms)) { $p.paused_until = [int64]$raw.paused_until }
    if ($raw.updated_at) { $p.updated_at = [int64]$raw.updated_at }
  }
  return $p
}

function Write-Privacy($p) {
  $p.updated_at = Now-Ms
  if (-not (Test-Path -LiteralPath $StateDir)) { New-Item -ItemType Directory -Path $StateDir -Force | Out-Null }
  $tmp = "$privacyFile.tray.tmp"
  ($p | ConvertTo-Json -Compress) | Set-Content -LiteralPath $tmp -Encoding UTF8
  Move-Item -LiteralPath $tmp -Destination $privacyFile -Force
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
    $p = Read-Privacy
    $p[$sender.Tag] = -not $p[$sender.Tag]
    Write-Privacy $p
    Update-Tray
  })
  [void]$menu.Items.Add($item)
  return $item
}
$autoItem = Add-Switch 'Start at sign-in' 'autostart'
$remoteItem = Add-Switch 'Allow remote open, close and sync' 'remote_commands'
$stillsItem = Add-Switch 'Take timed pictures' 'stills'
[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))

$pauseItem = New-Object System.Windows.Forms.ToolStripMenuItem 'Pause everything'
foreach ($choice in @(@('For 1 hour', 60), @('For 8 hours', 480), @('For 1 day', 1440))) {
  $sub = New-Object System.Windows.Forms.ToolStripMenuItem $choice[0]
  $sub.Tag = [int64]$choice[1]
  $sub.add_Click({
    param($sender)
    $p = Read-Privacy
    $p.paused_until = [math]::Min((Now-Ms) + $sender.Tag * 60000, (Now-Ms) + $maxPauseMs)
    Write-Privacy $p
    Update-Tray
  })
  [void]$pauseItem.DropDownItems.Add($sub)
}
[void]$menu.Items.Add($pauseItem)
$resumeItem = $menu.Items.Add('Resume now')
$resumeItem.add_Click({ $p = Read-Privacy; $p.paused_until = $null; Write-Privacy $p; Update-Tray })
$tray.ContextMenuStrip = $menu
$tray.add_MouseClick({ param($s, $e) if ($e.Button -eq [System.Windows.Forms.MouseButtons]::Left) { Start-Process $MachinesUrl } })

function Update-Tray {
  $p = Read-Privacy
  $s = Read-Json $statusFile
  $paused = $null -ne $p.paused_until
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
  $statusItem.Text = "UEFNMCP: $words"
  $tray.Icon = $icons[$state]
  $text = "UEFNMCP: $words"
  $tray.Text = if ($text.Length -gt 63) { $text.Substring(0, 63) } else { $text }
}

# Follow presence: refresh every 2 seconds, and leave when it ends.
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 2000
$timer.add_Tick({
  if (-not (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue)) {
    $timer.Stop(); $tray.Visible = $false; $tray.Dispose(); [System.Windows.Forms.Application]::Exit(); return
  }
  try { Update-Tray } catch { }
})
Update-Tray
$timer.Start()
[System.Windows.Forms.Application]::Run()
