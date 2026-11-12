import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { matchKnownLogIssues } from '../src/error-parser.js';
import { MODIFIER_STACK_43_HINT, modifierStackSignals } from '../src/modifier-stack-43.js';

function signals(source) {
  return modifierStackSignals(source);
}

describe('43.10 modifier stack hints', () => {
  it('flags a position argument, removed positions, and removed camera modifiers', () => {
    assert.deepEqual(signals('Stack.AddModifier(Shake)'), []);
    assert.ok(signals('Stack.AddModifier(FirstPosition, Shake)').includes('position_constant'));
    assert.ok(signals('Stack.AddModifier(FirstPosition, Shake)').includes('add_modifier_position'));
    assert.ok(signals('Stack.AddModifier(LastPosition, Shake)').includes('position_constant'));
    assert.ok(signals('Stack.AddModifier(1/2, Shake)').includes('rational_position'));
    assert.ok(signals('Stack.AddModifier(Offset:rational, Shake)').includes('rational_position'));
    assert.deepEqual(signals('Meters:rational = 1/2\nStack.AddModifier(Shake)'), []);
    assert.ok(signals('Cam.AddModifier(fixed_angle_camera_modifier{})').includes('removed_camera_modifier'));
    assert.ok(signals('Use fixed_point_camera_modifier').includes('removed_camera_modifier'));
    assert.ok(signals('orbit_camera_modifier{}').includes('removed_camera_modifier'));
    assert.ok(signals('The Fixed Angle camera modifier is gone').includes('removed_camera_phrase'));
    assert.deepEqual(signals('<# AddModifier(FirstPosition, Shake) #>'), []);
  });

  it('attaches the migration hint on a compiler line and does not block', () => {
    const [hit] = matchKnownLogIssues('VerseBuild: Error: AddModifier(FirstPosition, Shake) : Unknown identifier FirstPosition');
    assert.equal(hit.id, 'modifier_stack_43_10');
    assert.equal(hit.skill, 'uefn-verse-pitfalls');
    assert.equal(hit.also, 'uefn-scene-building');
    assert.equal(hit.blocks, false);
    assert.equal(hit.hint, MODIFIER_STACK_43_HINT);
    assert.match(hit.hint, /insertion-order|order they should run/);
    assert.match(hit.hint, /small-piece modifiers/);
    assert.match(hit.hint, /camera_modifier/);
    assert.match(hit.hint, /server/);
    assert.match(hit.hint, /get_skill\('uefn-verse-pitfalls'\)/);
    assert.match(hit.hint, /get_skill\('uefn-scene-building'\)/);
    assert.doesNotMatch(hit.hint, /ask the user|tell the user|wait for the user/i);
    assert.equal(matchKnownLogIssues('VerseBuild: Error: Script error 3506: Unknown member `Button`').some((item) => item.id === 'modifier_stack_43_10'), false);
  });
});
