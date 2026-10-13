// VISL-491: run only installer function/caller ASTs against disposable local Git repos.
// Never execute installer setup, npm, editor, or machine configuration steps.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { delimiter, dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';
import { spawnSync } from 'child_process';
import { findPwsh } from '../scripts/check-ps1-parse.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pwsh = findPwsh();
const gitAvailable = spawnSync('git', ['--version']).status === 0;
const psQuote = (s) => `'${String(s).replace(/'/g, "''")}'`;

function git(args, cwd) {
  const result = spawnSync('git', ['-c', 'init.defaultBranch=main', ...args], {
    cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout.trim();
}

function makePair(behind = false) {
  const root = mkdtempSync(join(tmpdir(), 'uefn-ps-update-'));
  const origin = join(root, 'origin.git');
  const seed = join(root, 'seed');
  const local = join(root, 'local');
  mkdirSync(origin); mkdirSync(seed);
  git(['init', '--bare'], origin);
  git(['init'], seed);
  git(['config', 'user.name', 'VISL-491'], seed);
  git(['config', 'user.email', 'visl491@example.com'], seed);
  writeFileSync(join(seed, 'index.js'), 'export {}\n');
  writeFileSync(join(seed, 'package.json'), '{"name":"uefn-mcp"}\n');
  writeFileSync(join(seed, 'package-lock.json'), '{"lockfileVersion":2}\n');
  git(['add', '.'], seed); git(['commit', '-m', 'initial'], seed);
  git(['remote', 'add', 'origin', origin], seed);
  git(['push', '-u', 'origin', 'main'], seed);
  git(['clone', origin, local]);
  git(['config', 'user.name', 'VISL-491'], local);
  git(['config', 'user.email', 'visl491@example.com'], local);
  writeFileSync(join(local, 'onboarding.json'), '{"preserve":true}\n');
  if (behind) {
    writeFileSync(join(seed, 'later.txt'), 'remote addition\n');
    git(['add', '.'], seed); git(['commit', '-m', 'remote addition'], seed);
    git(['push', 'origin', 'main'], seed);
  }
  return { root, origin, seed, local };
}

function snapshot(pair) {
  const bytes = (name) => existsSync(join(pair.local, name))
    ? readFileSync(join(pair.local, name)).toString('base64') : null;
  return {
    head: git(['rev-parse', 'HEAD'], pair.local),
    branch: git(['rev-parse', '--abbrev-ref', 'HEAD'], pair.local),
    status: git(['status', '--porcelain=v1'], pair.local),
    index: bytes('index.js'), onboarding: bytes('onboarding.json'), later: bytes('later.txt'),
    remote: git(['remote', 'get-url', 'origin'], pair.local),
  };
}

function cleanup(root) {
  assert.equal(dirname(root), resolve(tmpdir()));
  assert.ok(root.includes('uefn-ps-update-'));
  rmSync(root, { recursive: true, force: true });
}

function runHarness(pair, body) {
  const harness = join(pair.root, 'updater-harness.ps1');
  writeFileSync(harness, `
[CmdletBinding(SupportsShouldProcess)] param()
$ErrorActionPreference = 'Stop'
if (Get-Variable PSNativeCommandUseErrorActionPreference -ErrorAction SilentlyContinue) {
  $PSNativeCommandUseErrorActionPreference = $false
}
$errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile(${psQuote(join(ROOT, 'install.ps1'))}, [ref]$null, [ref]$errors)
if ($errors.Count) { throw 'installer parse failed' }
$names = @('Get-HeadSha', 'Get-LockHash', 'Test-GhAuthenticated', 'Invoke-UpdateGit', 'Invoke-GitFetchOrigin', 'Invoke-UpdatePrivateRepo')
$functions = $ast.FindAll({ param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $true)
foreach ($name in $names) {
  $function = @($functions | Where-Object { $_.Name -eq $name })
  if ($function.Count -ne 1) { throw "missing updater function $name" }
  Invoke-Expression $function[0].Extent.Text
}
function Info([string]$Message) { Write-Host $Message }
function Ok([string]$Message) { Write-Host $Message }
function Warn([string]$Message) { Write-Host $Message }
$Branch = 'main'
$RepoRoot = ${psQuote(pair.local)}
$script:RepoSlug = 'BizaNator/uefn-mcp'
${body}
`, 'utf8');
  const env = { ...process.env };
  // A pwsh parent can pass its PowerShell 7 module path to Windows PowerShell
  // 5.1. Restore the latter's built-in modules in this test process only.
  if (process.platform === 'win32' && /(?:^|[\\/])powershell\.exe$/i.test(pwsh)) {
    env.PSModulePath = [join(env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'Modules'), env.PSModulePath]
      .filter(Boolean).join(delimiter);
  }
  return spawnSync(pwsh, ['-NoProfile', '-File', harness], { encoding: 'utf8', timeout: 30_000, env });
}

const actualCaller = (bootstrap = false) => `
$SkipFetch = $false
$bootstrapping = $${bootstrap}
$caller = @($ast.FindAll({ param($node)
  $node -is [System.Management.Automation.Language.IfStatementAst] -and
  $node.Extent.Text -match '^if \\(\\$SkipFetch\\)' -and
  $node.Extent.Text -match 'Invoke-UpdatePrivateRepo'
}, $true))
if ($caller.Count -ne 1) { throw 'missing installer update caller' }
Invoke-Expression $caller[0].Extent.Text
Write-Output 'UPDATER_CONTINUED'
`;

describe('VISL-491 PowerShell update preservation', { skip: !pwsh || !gitAvailable }, () => {
  for (const bootstrap of [false, true]) {
    it(`clean main already current succeeds without stdout/exit confusion (bootstrap=${bootstrap})`, () => {
      const pair = makePair();
      try {
        const before = snapshot(pair);
        const result = runHarness(pair, actualCaller(bootstrap));
        assert.equal(result.status, 0, result.stderr || result.stdout);
        assert.match(result.stdout, /UPDATER_CONTINUED/);
        assert.doesNotMatch(result.stdout, /leaving.*as-is|returned Already up to date/);
        assert.deepEqual(snapshot(pair), before);
      } finally { cleanup(pair.root); }
    });
  }

  const cases = [
    ['feature with deleted upstream', false, (p) => {
      git(['checkout', '-b', 'feature/deleted'], p.local);
      git(['push', '-u', 'origin', 'feature/deleted'], p.local);
      git(['push', 'origin', '--delete', 'feature/deleted'], p.local);
    }, /Checkout is on feature\/deleted; update requires main/],
    ['detached HEAD', false, (p) => git(['checkout', '--detach'], p.local), /detached/],
    ['dirty tracked files', false, (p) => writeFileSync(join(p.local, 'index.js'), 'preserve edits\n'), /tracked changes/],
    ['ahead main', false, (p) => {
      writeFileSync(join(p.local, 'index.js'), 'local commit\n');
      git(['add', 'index.js'], p.local); git(['commit', '-m', 'local'], p.local);
    }, /local commit\(s\).*0 behind/],
    ['diverged main', true, (p) => {
      writeFileSync(join(p.local, 'index.js'), 'local commit\n');
      git(['add', 'index.js'], p.local); git(['commit', '-m', 'local'], p.local);
    }, /local commit\(s\).*1 behind/],
    ['untracked collision refuses fast-forward', true, (p) => writeFileSync(join(p.local, 'later.txt'), 'preserve untracked\n'), /merge --ff-only.*failed \(exit/],
    ['missing target branch is a fetch failure', false, (p) => git(['update-ref', '-d', 'refs/heads/main'], p.origin), /fetch origin\/main failed.*couldn't find remote ref/],
  ];
  for (const [name, behind, setup, diagnosis] of cases) {
    it(`${name}: actual callers fail and preserve HEAD/files`, () => {
      const pair = makePair(behind);
      try {
        setup(pair);
        const before = snapshot(pair);
        for (const bootstrap of [false, true]) {
          const result = runHarness(pair, actualCaller(bootstrap));
          const output = `${result.stdout}${result.stderr}`;
          assert.notEqual(result.status, 0, output);
          assert.match(output.replace(/\r?\n/g, ' '), diagnosis);
          assert.doesNotMatch(output, /UPDATER_CONTINUED|gh auth login|could not reach the private repo/);
          assert.deepEqual(snapshot(pair), before);
        }
      } finally { cleanup(pair.root); }
    });
  }

  it('behind clean main fast-forwards and preserves onboarding', () => {
    const pair = makePair(true);
    try {
      const result = runHarness(pair, actualCaller());
      assert.equal(result.status, 0, result.stderr || result.stdout);
      assert.equal(git(['rev-parse', 'HEAD'], pair.local), git(['rev-parse', 'HEAD'], pair.seed));
      assert.equal(readFileSync(join(pair.local, 'onboarding.json'), 'utf8'), '{"preserve":true}\n');
    } finally { cleanup(pair.root); }
  });

  for (const failure of [false, true]) {
    it(`GitHub SSH fallback only fetches over HTTPS, redacts and restores env (failure=${failure})`, () => {
      const pair = makePair();
      const token = 'fake-visl491-token';
      try {
        const result = runHarness(pair, `
$script:fetchCount = 0
$script:testToken = ${psQuote(token)}
function gh {
  if (($args -join ' ') -eq 'auth status') { $global:LASTEXITCODE = 0; return }
  if (($args -join ' ') -eq 'auth token') { $global:LASTEXITCODE = 0; Write-Output $script:testToken; return }
  throw 'unexpected gh command (sync must never run)'
}
function git {
  if ($args -contains 'get-url') { $global:LASTEXITCODE = 0; Write-Output 'ssh://git@github.com/BizaNator/uefn-mcp.git'; return }
  if ($args -notcontains 'fetch') { throw 'unexpected Git mutation' }
  $script:fetchCount++
  if ($args -notcontains 'refs/heads/main:refs/remotes/origin/main') { throw 'not an explicit target fetch' }
  if ($script:fetchCount -eq 1) { $global:LASTEXITCODE = 128; Write-Output 'SSH access failed'; return }
  if ($args -notcontains 'https://github.com/BizaNator/uefn-mcp.git') { throw 'HTTPS retry missing' }
  if (($args -join ' ').Contains($script:testToken)) { throw 'credential in argv' }
  if ($env:GIT_CONFIG_VALUE_0 -ne ('AUTHORIZATION: bearer ' + $script:testToken)) { throw 'credential env missing' }
  $global:LASTEXITCODE = ${failure ? 128 : 0}
  if ($global:LASTEXITCODE) { Write-Output ('denied ' + $script:testToken) }
}
$env:GIT_CONFIG_COUNT = '1'
$env:GIT_CONFIG_KEY_0 = 'original.key'
$env:GIT_CONFIG_VALUE_0 = 'original-value'
$env:GIT_TERMINAL_PROMPT = 'original-prompt'
try { Invoke-GitFetchOrigin -Dir $RepoRoot | Out-Null }
catch { $failureMessage = $_.Exception.Message }
if ($script:fetchCount -ne 2) { throw 'wrong fetch count' }
if ($env:GIT_CONFIG_COUNT -ne '1' -or $env:GIT_CONFIG_KEY_0 -ne 'original.key' -or $env:GIT_CONFIG_VALUE_0 -ne 'original-value' -or $env:GIT_TERMINAL_PROMPT -ne 'original-prompt') { throw 'environment not restored' }
if ($failureMessage) { Write-Output $failureMessage; exit 1 }
Write-Output 'FETCH_ONLY_OK'
`);
        const output = `${result.stdout}${result.stderr}`;
        assert.equal(result.status, failure ? 1 : 0, output);
        assert.doesNotMatch(output, new RegExp(token));
        assert.match(output, failure ? /fetch origin\/main failed.*\[redacted\]/ : /FETCH_ONLY_OK/);
      } finally { cleanup(pair.root); }
    });
  }
});
