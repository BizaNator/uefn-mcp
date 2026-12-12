# Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
param(
    [Parameter(Mandatory)][int]$AppPid,
    [Parameter(Mandatory)][string]$ExpectedApp,
    [Parameter(Mandatory)][string]$ExpectedClient,
    [Parameter(Mandatory)][string]$SettingsPath
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class OwnedWindowResponse {
    [DllImport("user32.dll", SetLastError = true)]
    private static extern IntPtr SendMessageTimeout(IntPtr window, uint message,
        UIntPtr wParam, IntPtr lParam, uint flags, uint timeout, out UIntPtr result);
    [DllImport("user32.dll")]
    public static extern bool PostMessage(IntPtr window, uint message, UIntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")]
    private static extern int GetWindowRgn(IntPtr window, IntPtr region);
    [DllImport("gdi32.dll")]
    private static extern IntPtr CreateRectRgn(int x1, int y1, int x2, int y2);
    [DllImport("gdi32.dll")]
    private static extern bool PtInRegion(IntPtr region, int x, int y);
    [DllImport("gdi32.dll")]
    private static extern bool DeleteObject(IntPtr region);
    public static bool HasClickableCenterOnly(IntPtr window, int width, int height) {
        IntPtr region = CreateRectRgn(0, 0, 0, 0);
        try {
            return GetWindowRgn(window, region) > 1
                && !PtInRegion(region, 1, 1) && PtInRegion(region, width / 2, height / 2);
        } finally { DeleteObject(region); }
    }
    public static bool Responds(IntPtr window) {
        UIntPtr ignored;
        // An ordinary WM_NULL checks the message loop without changing window state.
        return SendMessageTimeout(window, 0, UIntPtr.Zero, IntPtr.Zero, 3, 2000, out ignored) != IntPtr.Zero;
    }
}
'@

$processCondition = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ProcessIdProperty, $AppPid)
function Find-OwnedWindow([string]$Title) {
    $name = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty, $Title)
    $condition = [System.Windows.Automation.AndCondition]::new($processCondition, $name)
    $window = [System.Windows.Automation.AutomationElement]::RootElement.FindFirst([System.Windows.Automation.TreeScope]::Children, $condition)
    if ($window -and $window.Current.NativeWindowHandle -ne 0 -and !$window.Current.IsOffscreen) { $window }
}

function Find-Control([System.Windows.Automation.AutomationElement]$Window, [string]$Name, $Type) {
    $nameCondition = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty, $Name)
    $typeCondition = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty, $Type)
    $condition = [System.Windows.Automation.AndCondition]::new($nameCondition, $typeCondition)
    $Window.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $condition)
}

function Wait-ForOwnedUI([string]$Label, [scriptblock]$Find) {
    $deadline = [DateTime]::UtcNow.AddSeconds(17)
    while ([DateTime]::UtcNow -lt $deadline) {
        try {
            $match = & $Find
            if ($match) { return $match }
        } catch [System.Windows.Automation.ElementNotAvailableException] { }
        Start-Sleep -Milliseconds 200
    }
    throw "Timed out waiting for $Label."
}

$settings = Wait-ForOwnedUI 'visible installed Settings' { Find-OwnedWindow 'UEFNMCP' }
$settingsHandle = $settings.Current.NativeWindowHandle
$chatButton = Wait-ForOwnedUI 'Settings version, client state, and Chat control' {
    $version = Find-Control $settings "Version $ExpectedApp" ([System.Windows.Automation.ControlType]::Text)
    $client = Find-Control $settings "Client $ExpectedClient is running" ([System.Windows.Automation.ControlType]::Text)
    $button = Find-Control $settings 'Chat' ([System.Windows.Automation.ControlType]::Button)
    if ($version -and $client -and $button -and $button.Current.IsEnabled -and !$button.Current.IsOffscreen) { $button }
}
if (![OwnedWindowResponse]::Responds([IntPtr]$settingsHandle)) { throw 'Installed Settings did not respond.' }
Write-Host 'Installed Settings displayed the expected app and running client versions.'

if (Find-OwnedWindow 'UEFNMCP chat') { throw 'Chat was already visible before invoking the Settings control.' }
$invoke = $null
if (!$chatButton.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$invoke)) {
    throw 'The installed Settings Chat control cannot be invoked.'
}
([System.Windows.Automation.InvokePattern]$invoke).Invoke()
$chat = Wait-ForOwnedUI 'a distinct visible app-owned Chat window' { Find-OwnedWindow 'UEFNMCP chat' }
$chatHandle = $chat.Current.NativeWindowHandle
if ($chatHandle -eq $settingsHandle -or ![OwnedWindowResponse]::Responds([IntPtr]$chatHandle) -or
    ![OwnedWindowResponse]::Responds([IntPtr]$settingsHandle)) {
    throw 'The app did not keep separate responsive Settings and Chat windows.'
}
Write-Host 'The actual Settings Chat control opened a separate visible window. Both app-owned windows responded.'

function Find-Ship {
    $all = [System.Windows.Automation.AutomationElement]::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, $processCondition)
    $all | Where-Object { $_.Current.Name -like 'UEFNMCP ship*' -and !$_.Current.IsOffscreen } | Select-Object -First 1
}
$ship = Wait-ForOwnedUI 'an installed signed-out ship' {
    $candidate = Find-Ship
    if ($candidate -and (Find-Control $candidate 'Sign in to UEFNMCP' ([System.Windows.Automation.ControlType]::Hyperlink))) { $candidate }
}
$shipHandle = [IntPtr]$ship.Current.NativeWindowHandle
$bounds = $ship.Current.BoundingRectangle
if (![OwnedWindowResponse]::HasClickableCenterOnly($shipHandle, [int]$bounds.Width, [int]$bounds.Height)) {
    throw 'The collapsed overlay does not let clicks through its transparent corner.'
}
Write-Host 'Installed signed-out Ship loaded its public login link and its transparent corner passes pointer hits.'
$link = Find-Control $ship 'Sign in to UEFNMCP' ([System.Windows.Automation.ControlType]::Hyperlink)
$action = $null
if (!$link.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$action)) { throw 'Ship sign-in link has no Invoke pattern.' }
([System.Windows.Automation.InvokePattern]$action).Invoke()
Wait-ForOwnedUI 'the expanded in-app sign-in page' {
    $current = Find-Ship
    if ($current -and [IntPtr]$current.Current.NativeWindowHandle -eq $shipHandle -and
        $current.Current.BoundingRectangle.Height -gt 3 * $bounds.Height -and
        (Find-Control $current 'Continue with Discord' ([System.Windows.Automation.ControlType]::Button))) { $current }
} | Out-Null
Write-Host 'Invoking the sign-in link expanded the same app-owned ship window. No provider was selected.'
if (![OwnedWindowResponse]::PostMessage($shipHandle, 16, [UIntPtr]::Zero, [IntPtr]::Zero)) { throw 'Could not request close.' }
Wait-ForOwnedUI 'closed Ship and saved preference' {
    if (!(Find-Ship) -and (Test-Path -LiteralPath $SettingsPath) -and
        (Get-Content -LiteralPath $SettingsPath -Raw | ConvertFrom-Json).ship -eq $false) { $true }
} | Out-Null
Write-Host 'Closing the ship removed its window and saved the off preference.'
