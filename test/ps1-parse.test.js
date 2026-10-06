import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import {
  DEFAULT_PS1_FILES,
  checkPs1Files,
  findExpandableHereStrings,
  findPwsh,
  lintPs1Source,
  parseFileWithPwsh,
} from '../scripts/check-ps1-parse.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

describe('PowerShell 5.1 parse gate', () => {
  it('scanner flags expandable here-strings with embedded ASCII quotes', () => {
    const bad = [
      'Write-Host @"',
      'Do not invent parallel "seat onboard" flows',
      '"@',
      'Write-Host "Default checkout: $(Get-DefaultInstallDir)"',
    ].join('\n');
    const hits = findExpandableHereStrings(bad);
    assert.equal(hits.length, 1);
    assert.equal(hits[0].hasEmbeddedQuote, true);
    const errors = lintPs1Source(bad, 'broken.ps1');
    assert.ok(errors.some((e) => /embedded ASCII/.test(e)));
  });

  it('scanner flags em dashes that 5.1 misreads as quote bytes', () => {
    const bad = "Write-Host 'HOSTED_MCP_KEY is a CI/override only — do not paste'\n";
    const errors = lintPs1Source(bad, 'dash.ps1');
    assert.ok(errors.some((e) => /U\+2014/.test(e)));
  });

  it('allows single-quoted / concatenated JSON and seat onboard wording', () => {
    const ok = [
      "$json = @(",
      "  '{',",
      "  '  \"mcpServers\": {',",
      "  '}'",
      ") -join \"`n\"",
      "Write-Host 'Do not invent parallel seat onboard flows'",
    ].join('\n');
    assert.deepEqual(lintPs1Source(ok, 'ok.ps1'), []);
  });

  for (const rel of DEFAULT_PS1_FILES) {
    it(`${rel} has no 5.1 here-string / Unicode footguns`, () => {
      const src = readFileSync(join(ROOT, rel), 'utf8');
      assert.deepEqual(lintPs1Source(src, rel), []);
    });
  }

  it('Parser::ParseFile reports zero errors on install.ps1, setup.ps1, and Get-EpicUpdateState.ps1', (t) => {
    const pwsh = findPwsh();
    if (!pwsh) {
      t.skip('pwsh not on PATH -- static 5.1 lint still ran');
      return;
    }
    const report = checkPs1Files();
    assert.equal(report.errors.length, 0, report.errors.join('\n'));
    for (const f of report.files) {
      assert.equal(f.parsed.skipped, false, `${f.rel} Parser was skipped`);
      assert.deepEqual(f.parsed.errors, [], `${f.rel}: ${f.parsed.output}`);
    }
    const good = parseFileWithPwsh(join(ROOT, 'install.ps1'), pwsh);
    assert.equal(good.skipped, false);
    assert.deepEqual(good.errors, [], good.output);
  });
});
