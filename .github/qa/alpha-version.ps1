param([Parameter(Mandatory)][int]$AppId,[Parameter(Mandatory)][string]$Version,[Parameter(Mandatory)][string]$ClientVersion)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
function Inspect-Ui([int]$AppId,[string]$Version) {
    $A = [System.Windows.Automation.AutomationElement]
    $P = [System.Windows.Automation.PropertyCondition]
    $T = [System.Windows.Automation.TreeScope]
    try {
        $window = $A::RootElement.FindFirst($T::Children,[System.Windows.Automation.AndCondition]::new(
            $P::new($A::ProcessIdProperty,$AppId),$P::new($A::NameProperty,'UEFNMCP')))
        if (!$window -or $window.Current.IsOffscreen) { return }
        $versionEl = $window.FindFirst($T::Descendants,$P::new($A::AutomationIdProperty,'update-words'))
        if (!$versionEl) {
            $text = $window.FindAll($T::Descendants,$P::new($A::ControlTypeProperty,[System.Windows.Automation.ControlType]::Text))
            $versionEl = $text | Where-Object { $_.Current.Name.StartsWith("Version $Version") } | Select-Object -First 1
        }
        $auto = $window.FindFirst($T::Descendants,$P::new($A::AutomationIdProperty,'auto-update'))
        if (!$auto) {
            $auto = $window.FindFirst($T::Descendants,$P::new($A::NameProperty,'Install updates automatically'))
        }
        if (!$versionEl -or !$auto -or !$versionEl.Current.Name.StartsWith("Version $Version")) { return }
        $client = $window.FindFirst($T::Descendants,$P::new($A::AutomationIdProperty,'client-words'))
        if (!$client) {
            $client = $window.FindFirst($T::Descendants,$P::new($A::NameProperty,"Client $ClientVersion is running"))
        }
        if (!$client -or $client.Current.Name -cne "Client $ClientVersion is running") { return }
        $pattern = $null
        if ($auto.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern,[ref]$pattern)) {
            return $pattern.Current.ToggleState -eq [System.Windows.Automation.ToggleState]::On
        }
    } catch [System.Windows.Automation.ElementNotAvailableException] {}
}
if (Inspect-Ui $AppId $Version) { exit 0 }
exit 1
