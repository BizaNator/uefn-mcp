# Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
param([Parameter(Mandatory)][string]$Installer)

$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or !$env:RUNNER_TEMP) {
    throw 'This smoke test requires a disposable GitHub-hosted Windows runner.'
}
if ((Get-Process -Id $PID).SessionId -eq 0 -or ![Environment]::UserInteractive) {
    throw 'The hosted runner has no interactive Windows session for WebView2.'
}
$runRegistry = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$uninstallKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\UEFNMCP'
$startupValue = 'UEFN-MCP-Presence'

function Read-RegistryValue([string]$Key, [string]$Name) {
    if (Test-Path -LiteralPath $Key) {
        $registry = Get-Item -LiteralPath $Key
        try { $registry.GetValue($Name) } finally { $registry.Dispose() }
    }
}

$existingStartup = Read-RegistryValue $runRegistry $startupValue
if ((Test-Path -LiteralPath $uninstallKey) -or $existingStartup) {
    throw 'The disposable runner already has UEFNMCP registered.'
}

$runtimeGuid = '{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
$runtimeKeys = @(
    "HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\$runtimeGuid",
    "HKCU:\SOFTWARE\Microsoft\EdgeUpdate\Clients\$runtimeGuid"
)
$versions = @($runtimeKeys | ForEach-Object { Read-RegistryValue $_ 'pv' } |
    Where-Object { $_ -match '^\d+\.\d+\.\d+\.\d+$' -and $_ -ne '0.0.0.0' })
$runtimeParent = Join-Path ([Environment]::GetEnvironmentVariable('ProgramFiles(x86)')) 'Microsoft\EdgeWebView\Application'
$runtimeExecutables = @($versions | ForEach-Object { Join-Path (Join-Path $runtimeParent $_) 'msedgewebview2.exe' } |
    Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Sort-Object -Unique)
if (!$runtimeExecutables.Count) {
    throw 'An existing Evergreen WebView2 Runtime is required. The smoke does not download it.'
}
$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
$sourceAppVersion = (Get-Content -Raw -LiteralPath (Join-Path $repo 'desktop/src-tauri/tauri.conf.json') | ConvertFrom-Json).version
$sourceClientVersion = (Get-Content -Raw -LiteralPath (Join-Path $repo 'package.json') | ConvertFrom-Json).version

# Keep the runner online while restricting the fixture's executables to loopback.
$activeProfiles = @(Get-NetConnectionProfile | ForEach-Object {
    if ($_.NetworkCategory -eq 'DomainAuthenticated') { 'Domain' } else { [string]$_.NetworkCategory }
} | Sort-Object -Unique)
foreach ($profileName in $activeProfiles) {
    if ((Get-NetFirewallProfile -Name $profileName -PolicyStore ActiveStore).Enabled -ne 'True') {
        throw 'The active runner firewall profile does not enforce program rules.'
    }
}

$fixtureRoot = Join-Path $env:RUNNER_TEMP ('desktop-installed-smoke-' + [Guid]::NewGuid().ToString('N'))
$installDir = Join-Path $fixtureRoot 'installed'
$profileDir = Join-Path $fixtureRoot 'profile'
$dataDir = Join-Path $profileDir 'LocalAppData\uefn-mcp'
$webviewUserData = Join-Path $profileDir 'WebView2'
$appPath = Join-Path $installDir 'uefnmcp-desktop.exe'
$nodePath = Join-Path $installDir 'node\node.exe'
$residentScript = Join-Path $installDir 'client\scripts\desktop-presence.mjs'
$installerPath = (Resolve-Path -LiteralPath $Installer).Path
$uninstallerPath = Join-Path $installDir 'uninstall.exe'
$ruleGroup = 'UEFNMCP smoke ' + [Guid]::NewGuid().ToString('N')
$app = $null
$launchTask = $null

function Block-NonLoopback([string]$Program) {
    $ruleOptions = @{
        DisplayName = $ruleGroup + ' ' + [IO.Path]::GetFileName($Program)
        Group = $ruleGroup
        Action = 'Block'
        Enabled = 'True'
        Profile = 'Any'
        Program = $Program
        RemoteAddress = @('0.0.0.0-126.255.255.255', '128.0.0.0-255.255.255.255', '::2-ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff')
    }
    foreach ($direction in @('Inbound', 'Outbound')) {
        $rule = New-NetFirewallRule @ruleOptions -Direction $direction
        if (!(Get-NetFirewallRule -PolicyStore ActiveStore -Name $rule.Name -ErrorAction Stop)) {
            throw 'The fixture firewall rule is not active.'
        }
    }
}

function Invoke-OwnedInstaller([string]$Executable, [string]$Arguments, [string]$Phase) {
    $child = Start-Process -FilePath $Executable -ArgumentList $Arguments -PassThru
    if (!$child.WaitForExit(60000)) {
        $child.Kill()
        throw "$Phase exceeded its time limit."
    }
    if ($child.ExitCode -ne 0) {
        throw "$Phase failed with exit code $($child.ExitCode)."
    }
}

function Get-OwnedResident {
    $lockPath = Join-Path $dataDir 'presence.lock'
    if (!$app -or !(Test-Path -LiteralPath $lockPath -PathType Leaf)) { return }
    $nodePid = 0
    $lockValue = [string](Get-Content -LiteralPath $lockPath -Raw -ErrorAction SilentlyContinue)
    if (![int]::TryParse($lockValue.Trim(), [ref]$nodePid) -or $nodePid -le 0) { return }
    $nodeProcess = Get-CimInstance Win32_Process -Filter "ProcessId = $nodePid"
    $reportedImage = [string]$nodeProcess.ExecutablePath
    if ($reportedImage.StartsWith('\\?\') -and $reportedImage.Substring(4) -match '^[A-Za-z]:\\') {
        $reportedImage = $reportedImage.Substring(4)
    }
    if ($nodeProcess.ParentProcessId -eq $app.Id -and $reportedImage -eq $nodePath -and
        ([string]$nodeProcess.CommandLine).Contains($residentScript, [StringComparison]::OrdinalIgnoreCase)) {
        Get-Process -Id $nodePid -ErrorAction SilentlyContinue
    }
}

function Start-OwnedStandardApp([string]$TaskName, [int]$Port) {
    $launcher = Join-Path $PSScriptRoot 'start-fixture-app.ps1'
    $arguments = '-NoProfile -NonInteractive -File "' + $launcher + '" -FixtureRoot "' + $fixtureRoot + '" -Port ' + $Port
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-ScheduledTaskPrincipal -UserId $identity.Name -LogonType Interactive -RunLevel Limited
    $action = New-ScheduledTaskAction -Execute (Get-Process -Id $PID).Path -Argument $arguments
    $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::FromMinutes(3))
    Register-ScheduledTask -TaskName $TaskName -Action $action -Principal $principal -Settings $settings | Out-Null
    Start-ScheduledTask -TaskName $TaskName
    $receipt = Join-Path $fixtureRoot 'standard-launch.json'
    $deadline = [DateTime]::UtcNow.AddSeconds(20)
    while ([DateTime]::UtcNow -lt $deadline) {
        if (Test-Path -LiteralPath $receipt -PathType Leaf) {
            $launch = Get-Content -Raw -LiteralPath $receipt | ConvertFrom-Json
            if ($launch.standard_user -ne $true) { throw 'The runner did not grant a standard Windows launch token.' }
            $appPid = [int]$launch.pid
            $process = Get-CimInstance Win32_Process -Filter "ProcessId = $appPid"
            if ($process.ExecutablePath -ne $appPath -or $process.SessionId -ne (Get-Process -Id $PID).SessionId) {
                throw 'The standard launch did not start the exact installed executable in this Windows session.'
            }
            return Get-Process -Id $appPid
        }
        Start-Sleep -Milliseconds 250
    }
    $result = (Get-ScheduledTaskInfo -TaskName $TaskName).LastTaskResult
    throw "The standard-user launch made no receipt (task result $result)."
}

function Test-BundledNodeScript([string]$Path) {
    $start = [Diagnostics.ProcessStartInfo]::new($nodePath)
    $start.ArgumentList.Add($Path)
    $start.WorkingDirectory = $installDir
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $start.Environment.Remove('NODE_OPTIONS') | Out-Null
    $start.Environment.Remove('NODE_PATH') | Out-Null
    $probe = [Diagnostics.Process]::Start($start)
    try {
        if (!$probe.WaitForExit(8000)) {
            $probe.Kill()
            throw 'The installed Node path probe exceeded its time limit.'
        }
        $word = $probe.StandardOutput.ReadToEnd().Trim()
        $errorCode = $probe.StandardError.ReadToEnd()
        [pscustomobject]@{
            ExitCode = $probe.ExitCode
            Token = $word -ceq 'offline-node-script'
            EISDIR = $errorCode -cmatch '\bEISDIR\b'
        }
    } finally { $probe.Dispose() }
}

try {
    New-Item -ItemType Directory -Path $dataDir, $webviewUserData, (Join-Path $profileDir 'AppData') -Force | Out-Null
    Set-Content -LiteralPath (Join-Path $dataDir 'desktop-app.json') -Encoding utf8NoBOM -Value '{"auto_update":false,"channel":"release"}'
    Block-NonLoopback $installerPath
    foreach ($runtime in $runtimeExecutables) { Block-NonLoopback $runtime }
    # NSIS requires /D last and unquoted. In silent mode the app only auto-launches with /R.
    Invoke-OwnedInstaller $installerPath ("/S /NS /D=" + $installDir) 'Silent installation'
    foreach ($file in @($appPath, $nodePath, $residentScript)) {
        if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw "The installed app is missing $([IO.Path]::GetFileName($file))." }
    }
    Write-Host 'Unsigned bundle installed in the fixture directory.'
    Block-NonLoopback $appPath
    Block-NonLoopback $nodePath

    $portReservation = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
    $portReservation.Start()
    $port = $portReservation.LocalEndpoint.Port
    $portReservation.Stop()
    $probeScript = Join-Path $fixtureRoot 'node-path-probe.mjs'
    Set-Content -LiteralPath $probeScript -Encoding utf8NoBOM -Value 'console.log("offline-node-script");'
    $ordinary = Test-BundledNodeScript $probeScript
    $extended = Test-BundledNodeScript ('\\?\' + $probeScript)
    Write-Host "Bundled Node drive argv. Ordinary exit=$($ordinary.ExitCode), token=$($ordinary.Token); verbatim exit=$($extended.ExitCode), token=$($extended.Token), EISDIR=$($extended.EISDIR)."
    if ($ordinary.ExitCode -ne 0 -or !$ordinary.Token) { throw 'The bundled Node could not run the offline control script.' }

    $launchTask = 'UEFNMCP installed smoke ' + [Guid]::NewGuid().ToString('N')
    $app = Start-OwnedStandardApp -TaskName $launchTask -Port $port
    Write-Host 'The isolated installed app launched with the standard user token.'
    $residentOk = $false
    $deadline = [DateTime]::UtcNow.AddSeconds(22)
    while ([DateTime]::UtcNow -lt $deadline -and !$app.HasExited) {
        $resident = Get-OwnedResident
        if ($resident) {
            Start-Sleep -Milliseconds 1500
            $live = Get-OwnedResident
            if ($live -and $live.Id -eq $resident.Id -and !$resident.HasExited) {
                $residentOk = $true
                break
            }
        }
        Start-Sleep -Milliseconds 250
    }
    if ($residentOk) {
        Write-Host 'Resident PASS: the installed app owns a live bundled Node child running desktop-presence.mjs and holding the isolated presence lock.'
    } else {
        $lockExists = Test-Path -LiteralPath (Join-Path $dataDir 'presence.lock') -PathType Leaf
        Write-Host "Resident FAIL: no stable owned child/lock pair (lock present=$lockExists, app exited=$($app.HasExited))."
    }
    $startupAfter = Read-RegistryValue $runRegistry $startupValue
    if ($startupAfter -ne $existingStartup) { throw 'The fixture changed the Start at sign-in setting.' }
    Write-Host 'Start at sign-in remains unset.'

    $listener = @()
    $deadline = [DateTime]::UtcNow.AddSeconds(35)
    while ([DateTime]::UtcNow -lt $deadline -and !$app.HasExited) {
        $listener = @(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)
        if ($listener.Count) { break }
        Start-Sleep -Milliseconds 200
    }
    if (!$listener.Count -or ($listener | Where-Object LocalAddress -NotIn @('127.0.0.1', '::1'))) {
        $ownedBrowsers = @(Get-CimInstance Win32_Process -Filter "Name = 'msedgewebview2.exe'" | Where-Object {
            $_.ExecutablePath -in $runtimeExecutables -and
            ([string]$_.CommandLine).Contains($webviewUserData, [StringComparison]::OrdinalIgnoreCase)
        })
        $configured = @($ownedBrowsers | Where-Object { ([string]$_.CommandLine).Contains("--remote-debugging-port=$port") })
        $app.Refresh()
        Write-Host "WebView2 diagnostic: app exited=$($app.HasExited), visible window=$($app.MainWindowHandle -ne 0), owned runtime count=$($ownedBrowsers.Count), port argument count=$($configured.Count), listeners=$($listener.Count)."
        if ($app.HasExited) { Write-Host "The installed app exited with code $($app.ExitCode)." }
        throw 'Settings/Chat FAIL: the isolated WebView2 did not offer a loopback-only DevTools endpoint.'
    }
    foreach ($binding in $listener) {
        $browser = Get-CimInstance Win32_Process -Filter "ProcessId = $($binding.OwningProcess)"
        if ($browser.ExecutablePath -notin $runtimeExecutables -or
            !([string]$browser.CommandLine).Contains($webviewUserData, [StringComparison]::OrdinalIgnoreCase)) {
            throw 'The DevTools endpoint is not owned by the isolated fixture WebView2.'
        }
    }
    Write-Host 'Isolated WebView2 DevTools verified on loopback.'

    node (Join-Path $PSScriptRoot 'check-webviews.mjs') $port $sourceAppVersion $sourceClientVersion
    if ($LASTEXITCODE -ne 0) { throw 'The installed Settings or Chat smoke check failed.' }
    if (!$residentOk -or !(Get-OwnedResident)) { throw 'The installed resident did not hold a live fixture lock.' }
} finally {
    try {
        if ($app -and !$app.HasExited) {
            $ownedChild = Get-OwnedResident
            $app.Kill()
            $null = $app.WaitForExit(5000)
            if ($ownedChild -and !$ownedChild.WaitForExit(18000)) { $ownedChild.Kill() }
        }
        if ($launchTask -and (Get-ScheduledTask -TaskName $launchTask -ErrorAction SilentlyContinue)) {
            Unregister-ScheduledTask -TaskName $launchTask -Confirm:$false
        }
        if (Test-Path -LiteralPath $uninstallerPath -PathType Leaf) {
            Block-NonLoopback $uninstallerPath
            Invoke-OwnedInstaller $uninstallerPath ("/S _?=" + $installDir) 'Silent uninstallation'
        }
    } finally {
        Get-NetFirewallRule -Group $ruleGroup -ErrorAction SilentlyContinue | Remove-NetFirewallRule
        if (Test-Path -LiteralPath $fixtureRoot) { Remove-Item -LiteralPath $fixtureRoot -Recurse -Force }
    }
}
