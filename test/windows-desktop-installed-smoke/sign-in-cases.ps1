# Dot-source inside the guarded installed Desktop smoke's try block, after NSIS,
# firewall and fixture-environment setup, and in place of the Settings/Chat checks.
$policyKey = 'HKCU:\Software\UEFN-MCP\MachinePrivacy'
$approvedKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run'
function Set-FixtureRegistryValue($key,$name,$value,$kind) {
    if ($null -eq $value) {
        if (Test-Path -LiteralPath $key) {
            $existing = Read-RegistryValue $key $name
            if ($null -ne $existing) { Remove-ItemProperty -LiteralPath $key -Name $name }
        }
        return
    }
    if (!(Test-Path -LiteralPath $key)) { New-Item -Path $key -Force | Out-Null }
    New-ItemProperty -LiteralPath $key -Name $name -Value $value -PropertyType $kind -Force | Out-Null
}
function Stop-FixtureApp {
    if ($app -and !$app.HasExited) {
        $ownedChild = Get-OwnedResident
        $app.Kill()
        if (!$app.WaitForExit(5000)) { throw 'Fixture Desktop did not exit.' }
        if ($ownedChild -and !$ownedChild.WaitForExit(12000)) {
            $ownedChild.Kill()
            if (!$ownedChild.WaitForExit(5000)) { throw 'Fixture resident did not exit.' }
        }
    }
}
if ((Read-RegistryValue $runRegistry $startupValue) -or
    ($null -ne (Read-RegistryValue $policyKey 'AutostartOff')) -or
    ($null -ne (Read-RegistryValue $approvedKey $startupValue))) {
    throw 'Migration fixture expects a disposable HKCU with no existing UEFN-MCP startup settings.'
}
$customLegacy = Join-Path $profileDir 'Custom install UEFN MCP'
$legacyScript = Join-Path $dataDir 'scripts\presence.mjs'
$customScript = Join-Path $customLegacy 'scripts\presence.mjs'
$foreignScript = Join-Path $profileDir 'Department\unrelated-app\scripts\presence.mjs'
# Source the exact ordinary installer command grammar, with only sandboxed paths.
$stockFormat = 'powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -Command "& ''{0}'' ''{1}''"'
$stock = $stockFormat -f $nodePath,$legacyScript
$custom = $stockFormat -f $nodePath,$customScript
$foreign = $stockFormat -f $nodePath,$foreignScript
$modified = $stock + ' '
$expectedApp = '"{0}" --hidden' -f $appPath
$disabledApproval = [byte[]](3,0,0,0,1,0,0,0,0,0,0,0)
$winPowerShell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$currentUserPolicy = (& $winPowerShell -NoProfile -NonInteractive -Command 'Get-ExecutionPolicy -Scope CurrentUser').Trim()
if ($currentUserPolicy -notin @('Undefined','Restricted','AllSigned','RemoteSigned','Unrestricted','Bypass','Default')) {
    throw 'The fixture could not read the current-user Windows PowerShell policy.'
}
$processPolicy = $env:PSExecutionPolicyPreference
function Set-FixturePowerShellPolicy([string]$policy) {
    & $winPowerShell -NoProfile -NonInteractive -Command "`$ErrorActionPreference = 'Stop'; Set-ExecutionPolicy $policy -Scope CurrentUser -Force"
    if ($LASTEXITCODE -ne 0) { throw 'The fixture could not set its disposable PowerShell policy.' }
}
$cases = @(
    @{Label='standard installed sign-in'; Initial=$stock; Expected=$expectedApp},
    @{Label='verified custom legacy install'; Initial=$custom; Expected=$expectedApp},
    @{Label='explicit opt-out with legacy value'; Initial=$stock; Expected=$stock; Off=1},
    @{Label='disabled in Windows Startup Apps'; Initial=$stock; Expected=$stock; Approval=$disabledApproval},
    @{Label='no existing value'; Initial=$null; Expected=$null},
    @{Label='same-shaped unrelated script'; Initial=$foreign; Expected=$foreign},
    @{Label='modified startup value'; Initial=$modified; Expected=$modified},
    @{Label='explicit restrictive PowerShell policy'; Initial=$stock; Expected=$stock; Restricted=$true}
)
$failures = @()
try {
    # Stage authentic shipped provenance without running a legacy instance.
    $clientDir = Join-Path $installDir 'client'
    foreach ($root in @($dataDir,$customLegacy)) {
        foreach ($file in @('package.json','VERSION','scripts\presence.mjs','src\machine-presence.js')) {
            $target = Join-Path $root $file
            New-Item -ItemType Directory -Path (Split-Path $target) -Force | Out-Null
            Copy-Item -LiteralPath (Join-Path $clientDir $file) -Destination $target
        }
    }
    New-Item -ItemType Directory -Path (Split-Path $foreignScript) -Force | Out-Null
    Set-Content -LiteralPath $foreignScript -Encoding utf8NoBOM -Value 'process.exit(0);'
    foreach ($case in $cases) {
        Set-FixtureRegistryValue $policyKey 'AutostartOff' $case.Off 'DWord'
        Set-FixtureRegistryValue $approvedKey $startupValue $case.Approval 'Binary'
        Set-FixtureRegistryValue $runRegistry $startupValue $case.Initial 'String'
        $app = $null
        $residentReady = $false
        try {
            if ($case.Restricted) {
                Remove-Item Env:PSExecutionPolicyPreference -ErrorAction SilentlyContinue
                Set-FixturePowerShellPolicy 'Restricted'
                $effective = (& $winPowerShell -NoProfile -NonInteractive -Command 'Get-ExecutionPolicy').Trim()
                if ($effective -cne 'Restricted') { throw 'The installed test child did not inherit a restrictive policy.' }
            }
            $app = Start-Process -FilePath $appPath -WorkingDirectory $installDir -PassThru
            $deadline = [DateTime]::UtcNow.AddSeconds(25)
            do {
                if ($app.HasExited) { throw 'Installed Desktop exited during migration.' }
                if (Get-OwnedResident) {
                    $residentReady = $true
                    $actual = Read-RegistryValue $runRegistry $startupValue
                    if ($case.Initial -cne $case.Expected -and $actual -ceq $case.Expected) { break }
                    if ($case.Initial -ceq $case.Expected -and $actual -cne $case.Expected) {
                        throw "Unexpected startup change: $($case.Label)"
                    }
                }
                Start-Sleep -Milliseconds 500
            } while ([DateTime]::UtcNow -lt $deadline)
            if (!$residentReady -or (Read-RegistryValue $runRegistry $startupValue) -cne $case.Expected) {
                throw "Installed HKCU migration failed: $($case.Label)"
            }
            if ((Read-RegistryValue $policyKey 'AutostartOff') -ne $case.Off -or
                [Convert]::ToBase64String([byte[]]@(Read-RegistryValue $approvedKey $startupValue | Where-Object { $null -ne $_ })) -cne
                [Convert]::ToBase64String([byte[]]@($case.Approval | Where-Object { $null -ne $_ }))) {
                throw "Startup privacy policy changed: $($case.Label)"
            }
            Write-Host "Installed HKCU PASS: $($case.Label)"
        } catch {
            $failures += $case.Label
            Write-Host "Installed HKCU FAIL: $($case.Label): $($_.Exception.Message)"
        } finally {
            try { Stop-FixtureApp } finally {
                if ($case.Restricted) {
                    Set-FixturePowerShellPolicy $currentUserPolicy
                    $env:PSExecutionPolicyPreference = $processPolicy
                }
            }
        }
    }

    # The first try sees an absent entry. A later stock entry must be adopted by the same
    # owned child at the first scheduled retry, without exiting Desktop or invoking the entry.
    $label = 'delayed eligible startup entry adopts in the same Desktop child'
    Set-FixtureRegistryValue $runRegistry $startupValue $null 'String'
    $app = $null
    try {
        $started = [Diagnostics.Stopwatch]::StartNew()
        $app = Start-Process -FilePath $appPath -WorkingDirectory $installDir -PassThru
        $initialResident = $null
        while (!$initialResident -and !$app.HasExited -and $started.Elapsed.TotalSeconds -lt 25) {
            $initialResident = Get-OwnedResident
            if (!$initialResident) { Start-Sleep -Milliseconds 250 }
        }
        if (!$initialResident) { throw 'The installed resident did not take custody before the first retry.' }
        Start-Sleep -Seconds 30
        if ($null -ne (Read-RegistryValue $runRegistry $startupValue)) { throw 'Adoption created an absent startup entry.' }
        Set-FixtureRegistryValue $runRegistry $startupValue $stock 'String'
        do {
            if ($app.HasExited -or $initialResident.HasExited) { throw 'Registration changed only after a fixture process restarted.' }
            $actual = Read-RegistryValue $runRegistry $startupValue
            if ($actual -ceq $expectedApp) { break }
            if ($actual -cne $stock) { throw 'Adoption wrote an unexpected registration.' }
            Start-Sleep -Milliseconds 500
        } while ($started.Elapsed.TotalSeconds -lt 155)
        if ($actual -cne $expectedApp -or $started.Elapsed.TotalSeconds -lt 115) {
            throw 'Expected the installed two-minute retry to adopt the exact stock value.'
        }
        Write-Host "$([int]$started.Elapsed.TotalSeconds)s Installed HKCU PASS: $label"
    } catch {
        $failures += $label
        Write-Host "Installed HKCU FAIL: ${label}: $($_.Exception.Message)"
    } finally { Stop-FixtureApp }
} finally {
    Set-FixtureRegistryValue $runRegistry $startupValue $null 'String'
    Set-FixtureRegistryValue $policyKey 'AutostartOff' $null 'DWord'
    Set-FixtureRegistryValue $approvedKey $startupValue $null 'Binary'
}

if ($failures.Count) { throw "Installed HKCU migration failed for $($failures.Count) scenarios." }
