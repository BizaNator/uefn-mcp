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
$cases = @(
    @{Label='standard installed sign-in'; Initial=$stock; Expected=$expectedApp},
    @{Label='verified custom legacy install'; Initial=$custom; Expected=$expectedApp},
    @{Label='explicit opt-out with legacy value'; Initial=$stock; Expected=$stock; Off=1},
    @{Label='disabled in Windows Startup Apps'; Initial=$stock; Expected=$stock; Approval=$disabledApproval},
    @{Label='no existing value'; Initial=$null; Expected=$null},
    @{Label='same-shaped unrelated script'; Initial=$foreign; Expected=$foreign},
    @{Label='modified startup value'; Initial=$modified; Expected=$modified}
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
        $app = Start-Process -FilePath $appPath -WorkingDirectory $installDir -PassThru
        $deadline = [DateTime]::UtcNow.AddSeconds(25)
        $residentReady = $false
        try {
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
        } finally { Stop-FixtureApp }
    }
} finally {
    Set-FixtureRegistryValue $runRegistry $startupValue $null 'String'
    Set-FixtureRegistryValue $policyKey 'AutostartOff' $null 'DWord'
    Set-FixtureRegistryValue $approvedKey $startupValue $null 'Binary'
}

if ($failures.Count) { throw "Installed HKCU migration failed for $($failures.Count) scenarios." }
