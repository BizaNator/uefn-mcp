# Disposable paired qualification only. The normal workflow always builds its checkout.
$ErrorActionPreference = 'Stop'
$base = 'https://api.github.com/repos/BizaNator/uefn-mcp'
$runId = 48902781403
$artifactId = 16585700397
$source = 'f9239ab08b42a0038cad91fa4fc70fe804f1e77b'
$digest = '4d0ed6886bc6b64417f391b9701513371338bacda0f99fd7681dbdeb35e90866'
git fetch --no-tags origin $source
if ($LASTEXITCODE -ne 0 -or (git rev-parse FETCH_HEAD) -cne $source) {
    throw 'Could not fetch the pinned public package source.'
}
$changed = @(git diff --name-only $source HEAD)
if ($LASTEXITCODE -ne 0 -or ($changed | Where-Object {
    $_ -ne '.github/workflows/desktop-installed-smoke.yml' -and !$_.StartsWith('test/windows-desktop-installed-smoke/')
})) { throw 'The smoke checkout differs from the packaged artifact source.' }
$run = Invoke-RestMethod "$base/actions/runs/$runId"
$artifact = Invoke-RestMethod "$base/actions/artifacts/$artifactId"
if ($run.head_sha -cne $source -or $run.event -cne 'pull_request' -or
    $run.path -cne '.github/workflows/desktop.yml' -or $run.conclusion -cne 'success' -or
    $run.head_repository.id -ne $run.repository.id -or
    $artifact.name -cne 'uefnmcp-desktop-unsigned' -or $artifact.expired -or
    $artifact.workflow_run.id -ne $runId -or $artifact.workflow_run.head_sha -cne $source -or
    $artifact.workflow_run.head_repository_id -ne $run.repository.id -or
    $artifact.digest -cne "sha256:$digest" -or $artifact.size_in_bytes -gt 40000000) {
    throw 'The public unsigned build artifact provenance did not match.'
}
$stage = Join-Path $env:RUNNER_TEMP ('original-unsigned-build-' + [guid]::NewGuid().ToString('N'))
New-Item -Path $stage -ItemType Directory | Out-Null
try {
    $zip = Join-Path $stage 'unsigned.zip'
    Invoke-WebRequest "$base/actions/artifacts/$artifactId/zip" -OutFile $zip -TimeoutSec 45
    if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ine $digest) {
        throw 'The public unsigned archive bytes did not match the pinned GitHub digest.'
    }
    Expand-Archive -LiteralPath $zip -DestinationPath (Join-Path $stage 'unsigned')
    $installers = @(Get-ChildItem -File (Join-Path $stage 'unsigned/*-setup.exe'))
    if ($installers.Length -ne 1) { throw 'Expected exactly one unsigned Windows installer.' }
    Write-Host 'Reused the verified unsigned installer from the exact native source run.'
    ./test/windows-desktop-installed-smoke/install-and-check.ps1 -Installer $installers[0].FullName
} finally {
    Remove-Item -LiteralPath $stage -Recurse -Force
}
