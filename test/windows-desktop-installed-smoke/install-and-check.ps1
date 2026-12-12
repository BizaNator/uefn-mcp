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
# An existing override could select an executable or profile outside the guarded paths.
foreach ($hive in @('HKLM:', 'HKCU:')) {
    foreach ($setting in @('BrowserExecutableFolder', 'ReleaseChannels', 'ChannelSearchKind', 'AdditionalBrowserArguments', 'UserDataFolder')) {
        $key = "$hive\SOFTWARE\Policies\Microsoft\Edge\WebView2\$setting"
        if (Test-Path -LiteralPath $key) {
            $policy = Get-Item -LiteralPath $key
            try {
                if ($policy.ValueCount) { throw 'The runner already has a WebView2 launch policy override.' }
            } finally { $policy.Dispose() }
        }
    }
}
$runtimeRoots = @([Environment]::GetEnvironmentVariable('ProgramFiles(x86)'), $env:ProgramFiles, $env:LOCALAPPDATA) |
    Where-Object { $_ } | ForEach-Object { Join-Path $_ 'Microsoft\EdgeWebView\Application' } | Sort-Object -Unique
$runtimeExecutables = @(foreach ($root in $runtimeRoots) {
    if (!(Test-Path -LiteralPath $root -PathType Container)) { continue }
    foreach ($folder in (Get-ChildItem -LiteralPath $root -Directory | Where-Object { $_.Name -match '^\d+\.\d+\.\d+\.\d+$' })) {
        $image = Join-Path $folder.FullName 'msedgewebview2.exe'
        if (Test-Path -LiteralPath $image -PathType Leaf) { $image }
    }
})
$registeredRuntime = @($runtimeExecutables | Where-Object { (Split-Path (Split-Path $_ -Parent) -Leaf) -in $versions })
if (!$registeredRuntime.Count) {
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


function Assert-ProtectedWebviewRuntime {
    $ownedRuntimes = @(Get-CimInstance Win32_Process -Filter "Name = 'msedgewebview2.exe'" | Where-Object {
        ([string]$_.CommandLine).Contains($webviewUserData, [StringComparison]::OrdinalIgnoreCase)
    })
    if (!$ownedRuntimes.Count) { throw 'The fixture WebView2 runtime did not start.' }
    if ($ownedRuntimes | Where-Object { $_.ExecutablePath -notin $runtimeExecutables }) {
        throw 'The fixture WebView2 runtime is outside the guarded runtime images.'
    }
}

try {
    New-Item -ItemType Directory -Path $dataDir, $webviewUserData, (Join-Path $profileDir 'AppData') -Force | Out-Null
    Set-Content -LiteralPath (Join-Path $dataDir 'desktop-app.json') -Encoding utf8NoBOM -Value '{"auto_update":false,"channel":"release"}'
    Block-NonLoopback $installerPath
    # This disposable variant renders only publicly accessible, signed-out Portal content.
    # Keep the installer, updater, and bundled client blocked.

    # NSIS requires /D last and unquoted. In silent mode the app only auto-launches with /R.
    Invoke-OwnedInstaller $installerPath ("/S /NS /D=" + $installDir) 'Silent installation'
    foreach ($file in @($appPath, $nodePath, $residentScript)) {
        if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw "The installed app is missing $([IO.Path]::GetFileName($file))." }
    }
    Write-Host 'Unsigned bundle installed in the fixture directory.'
    Block-NonLoopback $appPath
    Block-NonLoopback $nodePath

    $env:LOCALAPPDATA = Join-Path $profileDir 'LocalAppData'
    $env:APPDATA = Join-Path $profileDir 'AppData'
    $env:USERPROFILE = $profileDir
    $env:HOSTED_MCP_URL = ' '
    Remove-Item Env:HOSTED_MCP_KEY, Env:VERSE_CORTEX_KEY, Env:UEFN_MACHINE_PRESENCE -ErrorAction SilentlyContinue
    # Use WebView2's normal preference for its installed Evergreen Runtime.
    Remove-Item Env:WEBVIEW2_BROWSER_EXECUTABLE_FOLDER, Env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS, Env:WEBVIEW2_CHANNEL_SEARCH_KIND, Env:WEBVIEW2_RELEASE_CHANNELS, Env:WEBVIEW2_RELEASE_CHANNEL_PREFERENCE, Env:WEBVIEW2_WAIT_FOR_SCRIPT_DEBUGGER, Env:WEBVIEW2_PIPE_FOR_SCRIPT_DEBUGGER -ErrorAction SilentlyContinue
    $env:UEFN_HOSTED_EDITOR_RELAY = '0'
    $env:WEBVIEW2_USER_DATA_FOLDER = $webviewUserData
    $app = Start-Process -FilePath $appPath -WorkingDirectory $installDir -PassThru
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

    Assert-ProtectedWebviewRuntime
    Write-Host 'The fixture WebView2 runtime uses a firewall-guarded executable.'
    $automation = Join-Path $PSScriptRoot 'check-owned-windows.ps1'
    $windowsPowerShell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $arguments = "-NoProfile -NonInteractive -File `"$automation`" -AppPid $($app.Id) -ExpectedApp $sourceAppVersion -ExpectedClient $sourceClientVersion -SettingsPath `"$(Join-Path $dataDir 'desktop-app.json')`""
    $checker = Start-Process -FilePath $windowsPowerShell -ArgumentList $arguments -NoNewWindow -PassThru
    if (!$checker.WaitForExit(60000)) {
        $checker.Kill()
        throw 'The installed UI did not respond within the smoke timeout.'
    }
    if ($checker.ExitCode -ne 0) { throw 'The installed Settings or Chat smoke check failed.' }
    Assert-ProtectedWebviewRuntime
    if (!$residentOk -or !(Get-OwnedResident)) { throw 'The installed resident did not hold a live fixture lock.' }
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
