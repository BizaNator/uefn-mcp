# Disposable Windows-host check, using only UI Automation for the exact test app PID.
param(
    [Parameter(Mandatory)][int]$AppPid,
    [Parameter(Mandatory)][string]$ReceiptDir,
    [string]$ViewerLabel = 'Fixture Viewer'
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class LiveFixtureWindow {
    [DllImport("user32.dll", SetLastError = true)] 
    private static extern IntPtr SendMessageTimeout(IntPtr window, uint message,
        UIntPtr wParam, IntPtr lParam, uint flags, uint timeout, out UIntPtr result);
    public static bool Responds(IntPtr window) {
        UIntPtr ignored;
        return SendMessageTimeout(window, 0, UIntPtr.Zero, IntPtr.Zero, 3, 1500, out ignored) != IntPtr.Zero;
    }
}
'@
$condition = [System.Windows.Automation.AndCondition]::new(
    [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ProcessIdProperty, $AppPid),
    [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty, 'UEFNMCP live view'))
function Get-LiveBar {
    $bar = [System.Windows.Automation.AutomationElement]::RootElement.FindFirst([System.Windows.Automation.TreeScope]::Children,$condition)
    if ($bar -and $bar.Current.NativeWindowHandle -ne 0 -and !$bar.Current.IsOffscreen) { $bar }
}
function Wait-ForFixture([string]$Label, [scriptblock]$GetValue, [int]$Seconds = 25) {
    $deadline = [DateTime]::UtcNow.AddSeconds($Seconds)
    while ([DateTime]::UtcNow -lt $deadline) {
        try {
            $result = & $GetValue
            if ($result) { return $result }
        } catch [System.Windows.Automation.ElementNotAvailableException] { }
        catch [System.IO.IOException] { }
        Start-Sleep -Milliseconds 100
    }
    throw "Timed out waiting for $Label."
}
$ready = Wait-ForFixture 'synthetic session decision' {
    $file = Join-Path $ReceiptDir 'stop-ready.json'
    if (Test-Path -LiteralPath $file) { Get-Content -LiteralPath $file -Raw | ConvertFrom-Json }
}
if ($ready.capture_count -lt 1 -or $ready.input_count -ne 1) { throw 'Expected exactly one admitted fixture input and synthetic frame before Stop.' }
$bar = Wait-ForFixture 'fixture app-owned visible live bar' { Get-LiveBar }
if (![LiveFixtureWindow]::Responds([IntPtr]$bar.Current.NativeWindowHandle)) { throw 'Live bar did not respond to a bounded WM_NULL.' }
$viewer = [System.Windows.Automation.PropertyCondition]::new(
    [System.Windows.Automation.AutomationElement]::NameProperty, "$ViewerLabel is controlling this PC")
$null = Wait-ForFixture 'the synthetic active controller shown by the live bar' {
    $bar.FindFirst([System.Windows.Automation.TreeScope]::Descendants,$viewer)
}
$stopType = [System.Windows.Automation.AndCondition]::new(
    [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,'Stop'),
    [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::Button))
$button = Wait-ForFixture 'enabled, visible Stop control' {
    $candidate = $bar.FindFirst([System.Windows.Automation.TreeScope]::Descendants,$stopType)
    if ($candidate -and $candidate.Current.IsEnabled -and !$candidate.Current.IsOffscreen) { $candidate }
}
$pattern = $null
if (!$button.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern,[ref]$pattern)) {
    throw 'The live bar has no invokable Stop control.'
}
$elapsed = [System.Diagnostics.Stopwatch]::StartNew()
([System.Windows.Automation.InvokePattern]$pattern).Invoke()
$stopped = Wait-ForFixture 'native Stop receipt' {
    $file = Join-Path $ReceiptDir 'stop-result.json'
    if (Test-Path -LiteralPath $file) { Get-Content -LiteralPath $file -Raw | ConvertFrom-Json }
} 5
$elapsed.Stop()
if ($stopped.reason -ne 'stopped_at_pc' -or $stopped.input_count -ne $ready.input_count -or $stopped.released_count -lt 1) {
    throw 'Stop failed to end the session or prevent further fixture effects.'
}
$null = Wait-ForFixture 'hidden live bar after Stop' { if (!(Get-LiveBar)) { $true } } 5
[ordered]@{
    real_visible_bar = $true
    responsive_bar = $true
    viewer_label = $ViewerLabel
    stop_button_automation = $true
    stop_ms = $elapsed.ElapsedMilliseconds
    native_end = $stopped.reason
    synthetic_capture_count = $stopped.capture_count
    admitted_synthetic_input = $stopped.input_count
    released = $stopped.released_count
    real_input_or_capture = $false
} | ConvertTo-Json -Compress
