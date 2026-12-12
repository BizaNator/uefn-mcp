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
$installerPath = (Resolve-Path -LiteralPath $Installer).Path
$uninstallerPath = Join-Path $installDir 'uninstall.exe'
$ruleGroup = 'UEFNMCP smoke ' + [Guid]::NewGuid().ToString('N')
$app = $null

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

function Get-OwnedResident([switch]$RequirePublishedState) {
    $lockPath = Join-Path $dataDir 'presence.lock'
    if (!$app -or !(Test-Path -LiteralPath $lockPath -PathType Leaf)) { return }
    $nodePid = 0
    $lockValue = [string](Get-Content -LiteralPath $lockPath -Raw -ErrorAction SilentlyContinue)
    if (![int]::TryParse($lockValue.Trim(), [ref]$nodePid) -or $nodePid -le 0) { return }
    $published = Join-Path $dataDir "machine-privacy-tray\tray-$nodePid.json"
    if ($RequirePublishedState -and !(Test-Path -LiteralPath $published -PathType Leaf)) { return }
    $nodeProcess = Get-CimInstance Win32_Process -Filter "ProcessId = $nodePid"
    $reportedImage = [string]$nodeProcess.ExecutablePath
    if ($reportedImage.StartsWith('\\?\') -and $reportedImage.Substring(4) -match '^[A-Za-z]:\\') {
        $reportedImage = $reportedImage.Substring(4)
    }
    if ($nodeProcess.ParentProcessId -eq $app.Id -and $reportedImage -eq $nodePath) {
        Get-Process -Id $nodePid -ErrorAction SilentlyContinue
    }
}

try {
    New-Item -ItemType Directory -Path $dataDir, $webviewUserData, (Join-Path $profileDir 'AppData') -Force | Out-Null
    Set-Content -LiteralPath (Join-Path $dataDir 'desktop-app.json') -Encoding utf8NoBOM -Value '{"auto_update":false,"channel":"release"}'
    Block-NonLoopback $installerPath
    foreach ($runtime in $runtimeExecutables) { Block-NonLoopback $runtime }
    # NSIS requires /D last and unquoted. In silent mode the app only auto-launches with /R.
    Invoke-OwnedInstaller $installerPath ("/S /NS /D=" + $installDir) 'Silent installation'
    foreach ($file in @($appPath, $nodePath, (Join-Path $installDir 'client\scripts\desktop-presence.mjs'))) {
        if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw "The installed app is missing $([IO.Path]::GetFileName($file))." }
    }
    Write-Host 'Unsigned bundle installed in the fixture directory.'
    Block-NonLoopback $appPath
    Block-NonLoopback $nodePath

    $portReservation = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
    $portReservation.Start()
    $port = $portReservation.LocalEndpoint.Port
    $portReservation.Stop()
    $env:LOCALAPPDATA = Join-Path $profileDir 'LocalAppData'
    $env:APPDATA = Join-Path $profileDir 'AppData'
    $env:USERPROFILE = $profileDir
    $env:HOSTED_MCP_URL = ' '
    Remove-Item Env:HOSTED_MCP_KEY, Env:VERSE_CORTEX_KEY, Env:UEFN_MACHINE_PRESENCE, Env:WEBVIEW2_BROWSER_EXECUTABLE_FOLDER -ErrorAction SilentlyContinue
    $env:UEFN_HOSTED_EDITOR_RELAY = '0'
    $env:WEBVIEW2_USER_DATA_FOLDER = $webviewUserData
    $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-address=127.0.0.1 --remote-debugging-port=$port --disable-background-networking --no-proxy-server --host-resolver-rules=""MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE tauri.localhost, EXCLUDE ipc.localhost"""
    $app = Start-Process -FilePath $appPath -WorkingDirectory $installDir -PassThru
    $listener = @()
    $deadline = [DateTime]::UtcNow.AddSeconds(35)
    while ([DateTime]::UtcNow -lt $deadline -and !$app.HasExited) {
        $listener = @(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)
        if ($listener.Count) { break }
        Start-Sleep -Milliseconds 200
    }
    if (!$listener.Count -or ($listener | Where-Object LocalAddress -NotIn @('127.0.0.1', '::1'))) {
        throw 'The fixture WebView2 did not open a loopback-only DevTools endpoint.'
    }
    foreach ($binding in $listener) {
        $browser = Get-CimInstance Win32_Process -Filter "ProcessId = $($binding.OwningProcess)"
        if ($browser.ExecutablePath -notin $runtimeExecutables -or !$browser.CommandLine.Contains($webviewUserData)) {
            throw 'The DevTools endpoint is not owned by the isolated fixture WebView2.'
        }
    }
    Write-Host 'Isolated WebView2 DevTools verified on loopback.'

    node (Join-Path $PSScriptRoot 'check-webviews.mjs') $port $sourceAppVersion $sourceClientVersion
    if ($LASTEXITCODE -ne 0) { throw 'The installed Settings or Chat smoke check failed.' }
    $resident = Get-OwnedResident -RequirePublishedState
    if (!$resident) { throw 'The bundled Node child did not publish its own fixture presence state.' }
    $startupAfter = Read-RegistryValue $runRegistry $startupValue
    if ($startupAfter -ne $existingStartup) { throw 'The fixture changed the Start at sign-in setting.' }
    Write-Host 'The installed Node resident owns its lock and signed-out tray state.'
} finally {
    try {
        if ($app -and !$app.HasExited) {
            $ownedChild = Get-OwnedResident
            $app.Kill()
            $null = $app.WaitForExit(5000)
            if ($ownedChild -and !$ownedChild.WaitForExit(18000)) { $ownedChild.Kill() }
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
