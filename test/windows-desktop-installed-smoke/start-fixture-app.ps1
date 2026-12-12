# Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
param(
    [Parameter(Mandatory)][string]$FixtureRoot,
    [Parameter(Mandatory)][ValidateRange(1024,65535)][int]$Port
)

$ErrorActionPreference = 'Stop'
$root = Get-Item -LiteralPath $FixtureRoot
if (!$root.PSIsContainer -or $root.Name -cnotmatch '^desktop-installed-smoke-[0-9a-f]{32}$') {
    throw 'Expected the disposable installer fixture directory.'
}
$receipt = Join-Path $root.FullName 'standard-launch.json'
$pending = $receipt + '.tmp'
function Publish-Launch([bool]$StandardUser, [int]$AppPid) {
    Set-Content -LiteralPath $pending -Encoding utf8NoBOM -Value (@{
        standard_user = $StandardUser
        pid = $AppPid
    } | ConvertTo-Json -Compress)
    Move-Item -LiteralPath $pending -Destination $receipt
}

# Recent Evergreen WebView2 ignores user-writable browser arguments for an elevated app.
# The real app runs with a normal desktop token. Only the parent needs firewall authority.
$current = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
if ($current.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Publish-Launch $false 0
    exit 1
}
$install = Join-Path $root.FullName 'installed'
$profile = Join-Path $root.FullName 'profile'
$env:LOCALAPPDATA = Join-Path $profile 'LocalAppData'
$env:APPDATA = Join-Path $profile 'AppData'
$env:USERPROFILE = $profile
$env:HOSTED_MCP_URL = ' '
Remove-Item Env:HOSTED_MCP_KEY, Env:VERSE_CORTEX_KEY, Env:UEFN_MACHINE_PRESENCE, Env:WEBVIEW2_BROWSER_EXECUTABLE_FOLDER -ErrorAction SilentlyContinue
$env:UEFN_HOSTED_EDITOR_RELAY = '0'
$env:WEBVIEW2_USER_DATA_FOLDER = Join-Path $profile 'WebView2'
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-address=127.0.0.1 --remote-debugging-port=$Port --disable-background-networking --no-proxy-server --host-resolver-rules=""MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE tauri.localhost, EXCLUDE ipc.localhost"""
$app = Start-Process -FilePath (Join-Path $install 'uefnmcp-desktop.exe') -WorkingDirectory $install -PassThru
Publish-Launch $true $app.Id
$app.WaitForExit()
