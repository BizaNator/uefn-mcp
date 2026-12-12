# Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
param(
    [Parameter(Mandatory)][int]$AppPid,
    [Parameter(Mandatory)][string]$ExpectedApp,
    [Parameter(Mandatory)][string]$ExpectedClient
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
    public static bool Responds(IntPtr window) {
        UIntPtr ignored;
        // An ordinary WM_NULL checks the message loop without changing window state.
        return SendMessageTimeout(window, 0, UIntPtr.Zero, IntPtr.Zero, 3, 2000, out ignored) != IntPtr.Zero;
    }
}
'@

$processCondition = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ProcessIdProperty, $AppPid)
function Find-OwnedWindow([string]$Title) {
    $name = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty, $Title)
    $condition = [Windows.Automation.AndCondition]::new($processCondition, $name)
    $window = [Windows.Automation.AutomationElement]::RootElement.FindFirst([Windows.Automation.TreeScope]::Children, $condition)
    if ($window -and $window.Current.NativeWindowHandle -ne 0 -and !$window.Current.IsOffscreen) { $window }
}

function Find-Control([Windows.Automation.AutomationElement]$Window, [string]$Name, $Type) {
    $nameCondition = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty, $Name)
    $typeCondition = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty, $Type)
    $condition = [Windows.Automation.AndCondition]::new($nameCondition, $typeCondition)
    $Window.FindFirst([Windows.Automation.TreeScope]::Descendants, $condition)
}

function Wait-ForOwnedUI([string]$Label, [scriptblock]$Find) {
    $deadline = [DateTime]::UtcNow.AddSeconds(17)
    while ([DateTime]::UtcNow -lt $deadline) {
        try {
            $match = & $Find
            if ($match) { return $match }
        } catch [Windows.Automation.ElementNotAvailableException] { }
        Start-Sleep -Milliseconds 200
    }
    throw "Timed out waiting for $Label."
}

$settings = Wait-ForOwnedUI 'visible installed Settings' { Find-OwnedWindow 'UEFNMCP' }
$settingsHandle = $settings.Current.NativeWindowHandle
$chatButton = Wait-ForOwnedUI 'Settings version, client state, and Chat control' {
    $version = Find-Control $settings "Version $ExpectedApp" ([Windows.Automation.ControlType]::Text)
    $client = Find-Control $settings "Client $ExpectedClient is running" ([Windows.Automation.ControlType]::Text)
    $button = Find-Control $settings 'Chat' ([Windows.Automation.ControlType]::Button)
    if ($version -and $client -and $button -and $button.Current.IsEnabled -and !$button.Current.IsOffscreen) { $button }
}
if (![OwnedWindowResponse]::Responds([IntPtr]$settingsHandle)) { throw 'Installed Settings did not respond.' }
Write-Host 'Installed Settings displayed the expected app and running client versions.'

$invoke = $null
if (!$chatButton.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern, [ref]$invoke)) {
    throw 'The installed Settings Chat control cannot be invoked.'
}
([Windows.Automation.InvokePattern]$invoke).Invoke()
$chat = Wait-ForOwnedUI 'a distinct visible app-owned Chat window' { Find-OwnedWindow 'UEFNMCP chat' }
$chatHandle = $chat.Current.NativeWindowHandle
if ($chatHandle -eq $settingsHandle -or ![OwnedWindowResponse]::Responds([IntPtr]$chatHandle) -or
    ![OwnedWindowResponse]::Responds([IntPtr]$settingsHandle)) {
    throw 'The app did not keep separate responsive Settings and Chat windows.'
}
Write-Host 'The actual Settings Chat control opened a separate visible window. Both app-owned windows responded.'
