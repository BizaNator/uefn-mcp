param([Parameter(Mandatory)][string]$Recovery)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or !$env:RUNNER_TEMP) { throw 'Disposable runner required.' }
if ((Get-Process -Id $PID).SessionId -eq 0 -or ![Environment]::UserInteractive) { throw 'Interactive runner required.' }
if (Get-Process -Name UnrealEditorFortnite,UnrealEditor,FortniteClient-Win64-Shipping -ErrorAction SilentlyContinue) {
    throw 'Editor census is not idle.'
}
$pin = 'f92311c70f9519bed5d5c8106b9dbf1d3effc2ca'
if ((git rev-parse HEAD^^) -ne $pin) { throw 'QA source differs from the release parent.' }
$v2 = '0.1.1-alpha.2'
$v3 = '0.1.1-alpha.3'
$installer = Join-Path $Recovery "UEFNMCP_${v2}_x64-setup.exe"
$receipt = Get-Content -Raw (Join-Path $Recovery 'receipt.json') | ConvertFrom-Json
if (!$receipt.verified -or $receipt.version -ne $v2 -or $receipt.head_sha -ne 'f9239ab08b42a0038cad91fa4fc70fe804f1e77b' -or
    (Get-FileHash $installer).Hash -ne 'e5a58a2f4843c93ebe3f7cb08fa29252b048f255bed86a883a217ee18386b66c') {
    throw 'Unexpected signed recovery artifact.'
}
$feedRoot = 'https://uefnmcp.com/download/desktop'
$feed = Invoke-RestMethod "$feedRoot/alpha/latest.json" -MaximumRedirection 0 -TimeoutSec 20
$platform = $feed.platforms.'windows-x86_64'
$release = Invoke-RestMethod "https://github.com/BizaNator/uefn-mcp/releases/download/desktop-v$v3/release-receipt.json" -TimeoutSec 20
$alphaInstaller = "UEFNMCP_${v3}_x64-setup.exe"
$signatureHash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::ASCII.GetBytes($platform.signature)))
if ($feed.version -ne $v3 -or $platform.url -cne "$feedRoot/alpha/$alphaInstaller" -or $release.source -ne $pin -or
    $release.updater_public_key_sha256 -ne 'c136f17764fa542e7d769a1426df2859e612124a2ab04214c2f2e6681e7c24ee' -or
    $release.sha256.$alphaInstaller -ne '169b233849a8e05043ccd464f15efc0dd9796ec65ec8e290cf824a9c4be09649' -or
    $release.sha256."$alphaInstaller.sig" -ne $signatureHash) { throw 'Unexpected official Alpha feed or release receipt.' }
foreach ($other in @("$feedRoot/beta/latest.json","$feedRoot/latest.json")) {
    if ((Invoke-WebRequest $other -MaximumRedirection 0 -TimeoutSec 20).StatusCode -ne 204) {
        throw 'Another public channel could supersede this exact upgrade.'
    }
}
Write-Host 'Pinned public Alpha.3 feed and signed Alpha.2 recovery verified.'
$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
function Get-Startup {
    if (Test-Path $runKey) {
        $key = Get-Item $runKey
        try { $key.GetValue('UEFN-MCP-Presence') } finally { $key.Dispose() }
    }
}
if ((Test-Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\UEFNMCP') -or (Get-Startup)) { throw 'Runner profile is not clean.' }
$runtimes = @(foreach ($folder in @([Environment]::GetEnvironmentVariable('ProgramFiles(x86)'),$env:ProgramFiles,$env:LOCALAPPDATA)) {
    if ($folder) { Get-ChildItem -Path (Join-Path $folder 'Microsoft\EdgeWebView\Application\*\msedgewebview2.exe') -File -ErrorAction SilentlyContinue }
})
if (!$runtimes.Count) { throw 'The existing WebView2 runtime is missing.' }
$root = Join-Path $env:RUNNER_TEMP ("uefn-alpha-" + [Guid]::NewGuid().ToString('n'))
$installed = Join-Path $root 'install'
$appPath = Join-Path $installed 'uefnmcp-desktop.exe'
$nodePath = Join-Path $installed 'node\node.exe'
$residentPath = Join-Path $installed 'client\scripts\desktop-presence.mjs'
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
function Inspect-Ui([int]$AppId,[string]$Version) {
    $powershell = Join-Path $env:SystemRoot 'System32/WindowsPowerShell/v1.0/powershell.exe'
    $checker = Join-Path $PSScriptRoot 'alpha-version.ps1'
    $child = Start-Process -FilePath $powershell -ArgumentList ('-NoProfile -NonInteractive -File "' + $checker + '" -AppId ' + $AppId + ' -Version ' + $Version) -PassThru -NoNewWindow
    if (!$child.WaitForExit(5000)) { $child.Kill(); return }
    return $child.ExitCode -eq 0
}

try {
    if (Test-Path -LiteralPath $data) { throw 'Ordinary runner profile already holds app data.' }
    New-Item -ItemType Directory -Path $data | Out-Null
    Set-Content -LiteralPath $settings -Encoding utf8NoBOM -Value '{"auto_update":true,"channel":"alpha"}'
    $settingsHash = (Get-FileHash $settings).Hash
    Block-External $installer
    foreach ($exe in $runtimes) { Block-External $exe.FullName }
    $setup = Start-Process -FilePath $installer -ArgumentList ("/S /NS /D=" + $installed) -PassThru
    if (!$setup.WaitForExit(60000)) { $setup.Kill(); throw 'Initial installation timed out.' }
    if ($setup.ExitCode -ne 0 -or !(Test-Path $residentPath)) { throw 'Alpha.2 did not install.' }
    $appHash = (Get-FileHash $appPath).Hash
    Block-External $nodePath
    $env:UEFN_HOSTED_EDITOR_RELAY = '0'
    $env:HOSTED_MCP_URL = ' '
    Remove-Item Env:HOSTED_MCP_KEY,Env:VERSE_CORTEX_KEY,Env:UEFN_MACHINE_PRESENCE,Env:WEBVIEW2_BROWSER_EXECUTABLE_FOLDER -ErrorAction SilentlyContinue
    $before = Start-Process -FilePath $appPath -WorkingDirectory $installed -PassThru
    $old = Wait-For 'Alpha.2 resident lock' 25 { Get-Resident $before.Id }
    $null = Wait-For 'Alpha.2 Settings with auto-update on' 25 { Inspect-Ui $before.Id $v2 }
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
    Write-Host "Installer PASS: changed executable hash and new app; old PID exited=$($before.HasExited)."
    $completion = Wait-For 'Alpha.3 running resident and visible Settings in the normal runner profile' 60 {
        foreach ($candidate in @(Get-ReplacementApp)) {
            $owned = Get-Resident $candidate.ProcessId
            if ($owned -and (Inspect-Ui $candidate.ProcessId $v3)) {
                return [pscustomobject]@{ App=$candidate; Resident=$owned }
            }
        }
    }
    $new = $completion.Resident
    if ($old.ProcessId -eq $new.ProcessId -or (Get-Process -Id $old.ProcessId -ErrorAction SilentlyContinue)) { throw 'Old resident not retired.' }
    if ((Get-Startup) -or (Get-FileHash $settings).Hash -ne $settingsHash) { throw 'Startup or app settings changed.' }
    Write-Host 'PASS: automatic installed Alpha.2 to Alpha.3 via the official channel. New app and resident are live, old resident exited, and startup and auto-update preferences survived.'
} catch {
    if ($before) {
        $apps = @(Get-CimInstance Win32_Process -Filter "Name='uefnmcp-desktop.exe'" | Where-Object { $_.ExecutablePath -eq $appPath })
        $nodes = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object {
            ([string]$_.ExecutablePath).Replace('\\?\','') -eq $nodePath
        })
        $kids = @($nodes | Where-Object { $_.ParentProcessId -in $apps.ProcessId })
        $lockExists = Test-Path -LiteralPath (Join-Path $data 'presence.lock')
        $noteExists = Test-Path -LiteralPath (Join-Path $data 'desktop-client.log')
        $versionIs3 = $false
        foreach ($app in $apps) { if (Inspect-Ui $app.ProcessId $v3) { $versionIs3 = $true; break } }
        Write-Host "Fixture diagnostic: appProcesses=$($apps.Count) bundledNodes=$($nodes.Count) appOwnedNodes=$($kids.Count) normalLock=$lockExists clientDiagnostic=$noteExists alpha3SettingsAutoOn=$versionIs3"
    }
    throw
} finally {
    Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq $appPath -or $_.ExecutablePath -eq $nodePath } |
        ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    Remove-NetFirewallRule -Group $group -ErrorAction SilentlyContinue
}
