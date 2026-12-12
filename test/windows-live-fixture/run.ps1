$ErrorActionPreference = 'Stop'
$fixture = Join-Path $env:RUNNER_TEMP 'desktop-live-fixture'
$receipts = New-Item -ItemType Directory -Force -Path (Join-Path $fixture 'receipts')
$env:LOCALAPPDATA = (New-Item -ItemType Directory -Force (Join-Path $fixture 'local')).FullName
$env:APPDATA = (New-Item -ItemType Directory -Force (Join-Path $fixture 'roaming')).FullName
$env:UEFNMCP_TEST_LIVE_RECEIPTS = $receipts.FullName
$exe = Resolve-Path 'desktop/src-tauri/target/debug/uefnmcp-desktop.exe'
$fixtureApp = Start-Process -PassThru -FilePath $exe -RedirectStandardOutput (Join-Path $receipts 'application.stdout.txt') -RedirectStandardError (Join-Path $receipts 'application.stderr.txt')
# Hold the process handle before a short-lived process can disappear. On
# Windows PowerShell this preserves ExitCode after redirected process exit.
$null = $fixtureApp.Handle
try {
    & "$PSScriptRoot/check-live-stop.ps1" -AppPid $fixtureApp.Id -ReceiptDir $receipts.FullName |
        ForEach-Object { $_ | Set-Content -LiteralPath (Join-Path $receipts 'windows-stop.json') -Encoding UTF8; $_ }
    if (!$fixtureApp.WaitForExit(15000)) { throw 'Disposable fixture did not exit after verification.' }
    $exitCode = $fixtureApp.ExitCode
    if ($null -eq $exitCode -or $exitCode -ne 0) { throw "Disposable fixture exit code was '$exitCode'." }
} finally {
    if (!$fixtureApp.HasExited) { $fixtureApp.Kill(); $fixtureApp.WaitForExit() }
}
