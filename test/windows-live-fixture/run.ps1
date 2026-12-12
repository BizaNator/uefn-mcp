$ErrorActionPreference = 'Stop'
$fixture = Join-Path $env:RUNNER_TEMP 'desktop-live-fixture'
$receipts = New-Item -ItemType Directory -Force -Path (Join-Path $fixture 'receipts')
$env:LOCALAPPDATA = (New-Item -ItemType Directory -Force (Join-Path $fixture 'local')).FullName
$env:APPDATA = (New-Item -ItemType Directory -Force (Join-Path $fixture 'roaming')).FullName
$env:UEFNMCP_TEST_LIVE_RECEIPTS = $receipts.FullName
$exe = Resolve-Path 'desktop/src-tauri/target/debug/uefnmcp-desktop.exe'
$fixtureApp = Start-Process -PassThru -FilePath $exe -RedirectStandardOutput (Join-Path $receipts 'application.stdout.txt') -RedirectStandardError (Join-Path $receipts 'application.stderr.txt')
try {
    & "$PSScriptRoot/check-live-stop.ps1" -AppPid $fixtureApp.Id -ReceiptDir $receipts.FullName |
        Tee-Object -FilePath (Join-Path $receipts 'windows-stop.json')
    if (!$fixtureApp.WaitForExit(15000)) { throw 'Disposable fixture did not exit after verification.' }
    if ($fixtureApp.ExitCode -ne 0) { throw 'Disposable fixture ended unsuccessfully.' }
} finally {
    if (!$fixtureApp.HasExited) { $fixtureApp.Kill(); $fixtureApp.WaitForExit() }
}
