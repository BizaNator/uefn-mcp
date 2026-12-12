param([Parameter(Mandatory)][string]$Recovery)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or !$env:RUNNER_TEMP) { throw 'Disposable runner required.' }
if ((Get-Process -Id $PID).SessionId -eq 0 -or ![Environment]::UserInteractive) { throw 'Interactive runner required.' }
if (Get-Process -Name 'UnrealEditorFortnite*','UnrealEditor','FortniteClient-Win64-Shipping','FortniteLauncher' -ErrorAction SilentlyContinue) {
    throw 'Editor census is not idle.'
}
$approved = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'alpha-upgrade-pin.json') -Raw | ConvertFrom-Json
$v2 = '0.1.1-alpha.2'
$oldClient = '1.0.25'
$target = [string]$approved.version
$newClient = [string]$approved.client_version
$source = [string]$approved.source
$keyHash = 'c136f17764fa542e7d769a1426df2859e612124a2ab04214c2f2e6681e7c24ee'
if ($target -cnotmatch '^0\.1\.1-alpha\.(?:[6-9]|[1-9][0-9]+)$' -or $source -cnotmatch '^[a-f0-9]{40}$' -or
    $newClient -cnotmatch '^[0-9]+\.[0-9]+\.[0-9]+$' -or $approved.installer_sha256 -cnotmatch '^[a-f0-9]{64}$' -or
    $approved.signature_sha256 -cnotmatch '^[a-f0-9]{64}$' -or $approved.updater_public_key_sha256 -cne $keyHash) {
    throw 'Official target verification is required before this fixture can run.'
}
$installer = Join-Path $Recovery "UEFNMCP_${v2}_x64-setup.exe"
$receipt = Get-Content -Raw (Join-Path $Recovery 'receipt.json') | ConvertFrom-Json
if ($receipt.verified -ne $true -or $receipt.version -cne $v2 -or
    $receipt.head_sha -cne 'f9239ab08b42a0038cad91fa4fc70fe804f1e77b' -or
    (Get-Item -LiteralPath $installer).Length -ne 27696408 -or
    (Get-FileHash -LiteralPath $installer).Hash.ToLowerInvariant() -cne 'e5a58a2f4843c93ebe3f7cb08fa29252b048f255bed86a883a217ee18386b66c') {
    throw 'Unexpected signed Alpha.2 recovery artifact.'
}
$feedRoot = 'https://uefnmcp.com/download/desktop'
$feed = Invoke-RestMethod "$feedRoot/alpha/latest.json" -MaximumRedirection 0 -TimeoutSec 20
$platform = $feed.platforms.'windows-x86_64'
$release = Invoke-RestMethod "https://github.com/BizaNator/uefn-mcp/releases/download/desktop-v$target/release-receipt.json" -TimeoutSec 20
$alphaInstaller = "UEFNMCP_${target}_x64-setup.exe"
$signatureHash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::ASCII.GetBytes([string]$platform.signature))).ToLowerInvariant()
if ($feed.version -cne $target -or $platform.url -cne "$feedRoot/alpha/$alphaInstaller" -or $release.source -cne $source -or
    $release.updater_public_key_sha256 -cne $keyHash -or $release.sha256.$alphaInstaller -cne $approved.installer_sha256 -or
    $release.sha256."$alphaInstaller.sig" -cne $approved.signature_sha256 -or $signatureHash -cne $approved.signature_sha256) {
    throw 'Official Alpha manifest or protected receipt differs from the approved public readback.'
}
foreach ($other in @("$feedRoot/beta/latest.json","$feedRoot/latest.json")) {
    if ((Invoke-WebRequest $other -MaximumRedirection 0 -TimeoutSec 20).StatusCode -ne 204) {
        throw 'The competing channels differ from the qualified empty state.'
    }
}
# Check the actual public bytes without executing the preflight download.
$verifyPath = Join-Path $env:RUNNER_TEMP ('verify-' + [Guid]::NewGuid().ToString('N') + '.exe')
try {
    Invoke-WebRequest $platform.url -MaximumRedirection 0 -TimeoutSec 40 -OutFile $verifyPath
    if ((Get-FileHash -LiteralPath $verifyPath).Hash.ToLowerInvariant() -cne $approved.installer_sha256) {
        throw 'Public Alpha installer bytes differ from the protected release.'
    }
    Write-Host "Pinned public $target and exact signed Alpha.2 recovery verified."
} finally {
    if (Test-Path -LiteralPath $verifyPath) { Remove-Item -LiteralPath $verifyPath }
}
$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
function Get-Startup {
    if (Test-Path $runKey) {
        $key = Get-Item $runKey
        try { $key.GetValue('UEFN-MCP-Presence') } finally { $key.Dispose() }
    }
}
if ((Test-Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\UEFNMCP') -or (Get-Startup)) { throw 'Runner profile is not clean.' }
# The runner's WebView must use its known, firewall-guarded Evergreen executable.
foreach ($hive in @('HKLM:', 'HKCU:')) {
    foreach ($setting in @('BrowserExecutableFolder','ReleaseChannels','ChannelSearchKind','AdditionalBrowserArguments','UserDataFolder')) {
        $path = "$hive\SOFTWARE\Policies\Microsoft\Edge\WebView2\$setting"
        if (Test-Path -LiteralPath $path) {
            $policy = Get-Item -LiteralPath $path
            try { if ($policy.ValueCount) { throw 'Runner has a WebView2 launch policy override.' } }
            finally { $policy.Dispose() }
        }
    }
}
$activeProfiles = @(Get-NetConnectionProfile | ForEach-Object {
    if ($_.NetworkCategory -eq 'DomainAuthenticated') { 'Domain' } else { [string]$_.NetworkCategory }
} | Sort-Object -Unique)
if (!$activeProfiles.Count) { throw 'Runner active firewall profiles could not be established.' }
foreach ($profile in $activeProfiles) {
    if ((Get-NetFirewallProfile -Name $profile -PolicyStore ActiveStore).Enabled -ne 'True') {
        throw 'Runner firewall is inactive.'
    }
}
$runtimes = @(foreach ($folder in @([Environment]::GetEnvironmentVariable('ProgramFiles(x86)'),$env:ProgramFiles,$env:LOCALAPPDATA)) {
    if ($folder) { Get-ChildItem -Path (Join-Path $folder 'Microsoft\EdgeWebView\Application\*\msedgewebview2.exe') -File -ErrorAction SilentlyContinue }
})
if (!$runtimes.Count) { throw 'The existing WebView2 runtime is missing.' }
$root = Join-Path $env:RUNNER_TEMP ("uefn-alpha-" + [Guid]::NewGuid().ToString('n'))
$installed = Join-Path $root 'install'
$appPath = Join-Path $installed 'uefnmcp-desktop.exe'
$nodePath = Join-Path $installed 'node\node.exe'
$residentPath = Join-Path $installed 'client\scripts\desktop-presence.mjs'
$clientManifest = Join-Path $installed 'client/package.json'
$clientVersionFile = Join-Path $installed 'client/VERSION'
$local = $env:LOCALAPPDATA
$data = Join-Path $local 'uefn-mcp'
$settings = Join-Path $data 'desktop-app.json'
$group = "UEFNMCP synthetic " + [Guid]::NewGuid().ToString('n')
function Block-External([string]$Program) {
    $opts = @{ DisplayName="$group $([IO.Path]::GetFileName($Program))"; Group=$group; Direction='Outbound'; Action='Block'; Enabled='True'; Profile='Any'; Program=$Program
        RemoteAddress=@('0.0.0.0-126.255.255.255','128.0.0.0-255.255.255.255','::2-ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff') }
    $rule = New-NetFirewallRule @opts
    if (!(Get-NetFirewallRule -PolicyStore ActiveStore -Name $rule.Name)) { throw 'Runner firewall rule inactive.' }
}
function Wait-For([string]$Name,[int]$Seconds,[scriptblock]$Check) {
    $deadline = [DateTime]::UtcNow.AddSeconds($Seconds)
    while ([DateTime]::UtcNow -lt $deadline) {
        $answer = & $Check
        if ($answer) { return $answer }
        Start-Sleep -Milliseconds 300
    }
    throw "Timed out awaiting $Name."
}
function Get-Resident([int]$AppId) {
    $lock = Join-Path $data 'presence.lock'
    if (!(Test-Path $lock)) { return }
    $id = 0
    if (![int]::TryParse(([string](Get-Content -Raw $lock -ErrorAction SilentlyContinue)).Trim(),[ref]$id) -or $id -le 0) { return }
    $child = Get-CimInstance Win32_Process -Filter "ProcessId=$id"
    if ($child -and $child.ParentProcessId -eq $AppId -and
        ([string]$child.ExecutablePath).Replace('\\?\','') -eq $nodePath -and
        ([string]$child.CommandLine).Contains($residentPath,[StringComparison]::OrdinalIgnoreCase)) { $child }
}
function Test-PackagedClient([string]$Version) {
    if (!(Test-Path -LiteralPath $clientManifest) -or !(Test-Path -LiteralPath $clientVersionFile)) { return $false }
    $manifest = Get-Content -Raw -LiteralPath $clientManifest | ConvertFrom-Json
    return $manifest.version -ceq $Version -and (Get-Content -Raw -LiteralPath $clientVersionFile).Trim() -ceq "v$Version"
}
function Write-Timing([string]$Phase) {
    Write-Host ([ordered]@{ phase = $Phase; at = [DateTime]::UtcNow.ToString('o'); elapsed_ms = [long]$clock.ElapsedMilliseconds } | ConvertTo-Json -Compress)
}
function Inspect-Ui([int]$AppId,[string]$Version,[string]$ClientVersion) {
    $powershell = Join-Path $env:SystemRoot 'System32/WindowsPowerShell/v1.0/powershell.exe'
    $checker = Join-Path $PSScriptRoot 'alpha-version.ps1'
    $child = Start-Process -FilePath $powershell -ArgumentList ('-NoProfile -NonInteractive -File "' + $checker + '" -AppId ' + $AppId + ' -Version ' + $Version + ' -ClientVersion ' + $ClientVersion) -PassThru -NoNewWindow
    if (!$child.WaitForExit(5000)) { $child.Kill(); return }
    return $child.ExitCode -eq 0
}

$clock = [Diagnostics.Stopwatch]::StartNew()
$before = $null
try {
    if (Test-Path -LiteralPath $data) { throw 'Ordinary runner profile already holds app data.' }
    New-Item -ItemType Directory -Path $data | Out-Null
    Set-Content -LiteralPath $settings -Encoding utf8NoBOM -Value '{"auto_update":true,"channel":"alpha"}'
    $settingsHash = (Get-FileHash $settings).Hash
    Write-Timing 'setup_alpha2_start'
    Block-External $installer
    foreach ($exe in $runtimes) { Block-External $exe.FullName }
    $setup = Start-Process -FilePath $installer -ArgumentList ("/S /NS /D=" + $installed) -PassThru
    if (!$setup.WaitForExit(60000)) { $setup.Kill(); throw 'Initial installation timed out.' }
    if ($setup.ExitCode -ne 0 -or !(Test-Path $residentPath) -or !(Test-PackagedClient $oldClient)) { throw 'Alpha.2 did not install with the expected resident version.' }
    $appHash = (Get-FileHash $appPath).Hash
    Block-External $nodePath
    $env:UEFN_HOSTED_EDITOR_RELAY = '0'
    $env:HOSTED_MCP_URL = ' '
    Remove-Item Env:HOSTED_MCP_KEY,Env:VERSE_CORTEX_KEY,Env:UEFN_MACHINE_PRESENCE -ErrorAction SilentlyContinue
    Remove-Item Env:WEBVIEW2_BROWSER_EXECUTABLE_FOLDER,Env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS,Env:WEBVIEW2_CHANNEL_SEARCH_KIND,Env:WEBVIEW2_RELEASE_CHANNELS,Env:WEBVIEW2_RELEASE_CHANNEL_PREFERENCE,Env:WEBVIEW2_USER_DATA_FOLDER,Env:WEBVIEW2_WAIT_FOR_SCRIPT_DEBUGGER,Env:WEBVIEW2_PIPE_FOR_SCRIPT_DEBUGGER -ErrorAction SilentlyContinue
    Write-Timing 'alpha2_app_launch'
    $before = Start-Process -FilePath $appPath -WorkingDirectory $installed -PassThru
    $old = Wait-For 'Alpha.2 resident lock' 25 { Get-Resident $before.Id }
    $null = Wait-For 'Alpha.2 Settings with auto-update on' 25 { Inspect-Ui $before.Id $v2 $oldClient }
    Write-Timing 'alpha2_settings_and_owned_resident'
    if (Get-Startup) { throw 'Start at sign-in changed during initial install.' }
    Write-Host 'Alpha.2 PASS: visible Settings, automatic updates enabled, bundled resident live, startup unset and editor closed.'
    function Get-ReplacementApp {
        Get-CimInstance Win32_Process -Filter "Name='uefnmcp-desktop.exe'" |
            Where-Object { $_.ExecutablePath -eq $appPath -and $_.ProcessId -ne $before.Id }
    }
    $replaced = Wait-For 'automatic installer replacing Desktop bytes and starting a new process' 180 {
        $currentHash = (Get-FileHash $appPath -ErrorAction SilentlyContinue).Hash
        if ($currentHash -and $currentHash -ne $appHash) { Get-ReplacementApp | Select-Object -First 1 }
    }
    Write-Timing 'automatic_install_replaced_executable'
    $completion = Wait-For "$target running resident and visible Settings in the normal runner profile" 60 {
        foreach ($candidate in @(Get-ReplacementApp)) {
            $owned = Get-Resident $candidate.ProcessId
            if ($owned -and (Test-PackagedClient $newClient) -and (Inspect-Ui $candidate.ProcessId $target $newClient)) {
                return [pscustomobject]@{ App=$candidate; Resident=$owned }
            }
        }
    }
    $new = $completion.Resident
    if (!$before.HasExited -or $old.ProcessId -eq $new.ProcessId -or (Get-Process -Id $old.ProcessId -ErrorAction SilentlyContinue)) {
        throw 'Old app or resident was not retired.'
    }
    Start-Sleep -Seconds 2
    $live = Get-Resident $completion.App.ProcessId
    $installedNodes = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object {
        ([string]$_.ExecutablePath).Replace('\\?\','') -eq $nodePath
    })
    if (!$live -or $live.ProcessId -ne $new.ProcessId -or $installedNodes.Count -ne 1) {
        throw 'New app did not keep a single, stable owned resident.'
    }
    if ((Get-Startup) -or (Get-FileHash $settings).Hash -ne $settingsHash) { throw 'Startup or app settings changed.' }
    Write-Timing 'new_settings_and_owned_resident'
    Write-Host "PASS: automatic installed $v2 to $target via the official Alpha channel. New Settings and packaged client $newClient are live. The old app and resident exited, one resident owns the lock, and startup, channel and automatic-update preferences survived."
} catch {
    if ($before) {
        $apps = @(Get-CimInstance Win32_Process -Filter "Name='uefnmcp-desktop.exe'" | Where-Object { $_.ExecutablePath -eq $appPath })
        $nodes = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object {
            ([string]$_.ExecutablePath).Replace('\\?\','') -eq $nodePath
        })
        $kids = @($nodes | Where-Object { $_.ParentProcessId -in $apps.ProcessId })
        $lockExists = Test-Path -LiteralPath (Join-Path $data 'presence.lock')
        $noteExists = Test-Path -LiteralPath (Join-Path $data 'desktop-client.log')
        $targetSettings = $false
        foreach ($app in $apps) { if (Inspect-Ui $app.ProcessId $target $newClient) { $targetSettings = $true; break } }
        Write-Host "Fixture diagnostic: appProcesses=$($apps.Count) bundledNodes=$($nodes.Count) appOwnedNodes=$($kids.Count) normalLock=$lockExists clientDiagnostic=$noteExists targetSettingsAutoOn=$targetSettings"
    }
    throw
} finally {
    Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq $appPath -or $_.ExecutablePath -eq $nodePath } |
        ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    Remove-NetFirewallRule -Group $group -ErrorAction SilentlyContinue
}
