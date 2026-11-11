import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { catalogueEntry } from '../src/editor-dialogs.js';
import { wrapEditorTransaction } from '../src/editor-prelude.js';
import {
  ACTOR_TRANSFORM_AXES,
  OLD_DEF_RUN_MESSAGE,
  PCG_DATA_VIEW_FREEZE,
  PROGRAMMATIC_SLEEP_LIMIT_SEC,
  actorTransformIssue,
  beginPcgInspection,
  epicCallTarget,
  guardBeforeEpicCall,
  noteEpicToolSuccess,
  prepareRelayPython,
  pythonGuardState,
  pythonTrustPayload,
  readEpicSkill,
  resetPythonGuards,
  routePythonScript,
  validateProgrammaticScript,
  watchPythonTrustDialog,
} from '../src/python-scripting.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const GOOD = `
import json
async def run():
    for i in range(2):
        await execute_tool('EditorToolset.LevelToolset.AddToSceneFromAsset', json.dumps({'name': 'Cube_%d' % i}))
    return {'created': 2}
`;

describe('programmatic script guards', () => {
  beforeEach(() => resetPythonGuards());

  it('rejects a pre-v43 def run() with the async entry-point message', () => {
    const result = validateProgrammaticScript('import json\ndef run():\n    return {}\n');
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((error) => error.includes(OLD_DEF_RUN_MESSAGE.slice(0, 40))));
    assert.match(result.errors.join('\n'), /async def run/);
    assert.match(result.errors.join('\n'), /await/);
  });

  it('ignores def run() written inside a comment or string', () => {
    const result = validateProgrammaticScript(`${GOOD}\n# def run():\nnote = "def run():"\n`);
    assert.equal(result.ok, true, result.errors.join('\n'));
  });

  it('rejects time.sleep and a sleep longer than 10 seconds', () => {
    const slept = validateProgrammaticScript('import time\nasync def run():\n    time.sleep(1)\n    return {}\n');
    assert.match(slept.errors.join('\n'), /time\.sleep/);
    const long = validateProgrammaticScript('async def run():\n    await sleep(10.1)\n    return {}\n');
    assert.match(long.errors.join('\n'), new RegExp(String(PROGRAMMATIC_SLEEP_LIMIT_SEC)));
    const ok = validateProgrammaticScript('import json\nasync def run():\n    await sleep(10)\n    return {}\n');
    assert.equal(ok.ok, true, ok.errors.join('\n'));
  });

  it('rejects the unreal module and any other import', () => {
    const unreal = validateProgrammaticScript('import unreal\nasync def run():\n    return {}\n');
    assert.match(unreal.errors.join('\n'), /unreal/);
    const os = validateProgrammaticScript('import os\nasync def run():\n    return {}\n');
    assert.match(os.errors.join('\n'), /os/);
  });

  it('refuses RunPCGInstantGraph inside a programmatic script and warns on Data View', () => {
    const instant = validateProgrammaticScript(`${GOOD}\nawait execute_tool('PCGToolset.PCGSpatialToolset.RunPCGInstantGraph', '{}')\n`);
    assert.match(instant.errors.join('\n'), /RunPCGInstantGraph/);
    assert.match(instant.errors.join('\n'), /8010/);
    const commented = validateProgrammaticScript(`${GOOD}\n# RunPCGInstantGraph stays a direct call\n`);
    assert.equal(commented.ok, true, commented.errors.join('\n'));
    const view = validateProgrammaticScript(`${GOOD}\nawait execute_tool('PCGToolset.PCGToolset.GetNodeDataView', '{}')\n`);
    assert.equal(view.ok, true, view.errors.join('\n'));
    assert.match(view.warnings.join('\n'), /freeze/);
  });

  it('requires get_execution_environment before execute_tool_script and read_me before execute_python', () => {
    const target = epicCallTarget('call_tool', {
      toolset_name: 'editor_toolset.toolsets.programmatic.ProgrammaticToolset',
      tool_name: 'execute_tool_script',
      arguments: { script: GOOD },
    });
    assert.equal(target.tool, 'execute_tool_script');
    const blocked = guardBeforeEpicCall(target);
    assert.equal(blocked.ok, false);
    assert.equal(blocked.code, 'needs_execution_environment');
    noteEpicToolSuccess('get_execution_environment');
    assert.equal(guardBeforeEpicCall(target).ok, true);

    const execute = epicCallTarget('call_tool', {
      toolset_name: 'editor_toolset.toolsets.python_scripting.PythonScriptingTools',
      tool_name: 'execute_python',
      arguments: { script: 'import unreal\nunreal.log("ok")\n' },
    });
    assert.equal(guardBeforeEpicCall(execute).code, 'needs_read_me');
    noteEpicToolSuccess('read_me');
    const allowed = guardBeforeEpicCall(execute);
    assert.equal(allowed.ok, true);
    assert.match(allowed.warnings.join('\n'), /freezes/);
    assert.equal(pythonGuardState().readMe, true);
  });

  it('rejects an old def run() sent to execute_python and a blocking sleep', () => {
    noteEpicToolSuccess('read_me');
    const old = guardBeforeEpicCall(epicCallTarget('execute_python', { script: 'def run():\n    return {}\n' }));
    assert.equal(old.code, 'old_def_run');
    const sleep = guardBeforeEpicCall(epicCallTarget('execute_python', { script: 'import time\ntime.sleep(1)\n' }));
    assert.equal(sleep.code, 'blocking_sleep');
    assert.match(sleep.error, /hitch/);
  });
});

describe('python route', () => {
  it('sends one action to a single tool and a small batch to programmatic scripting', () => {
    const one = routePythonScript({ actionCount: 1 });
    assert.equal(one.path, 'single_tool');
    assert.equal(one.epicPort, 8010);
    const batch = routePythonScript({ actionCount: 20 });
    assert.equal(batch.path, 'programmatic');
    assert.equal(batch.sleepLimitSeconds, 10);
    assert.match(batch.reason, /10 seconds/);
    const usable = routePythonScript({ actionCount: 1000, keepEditorUsable: true });
    assert.equal(usable.path, 'programmatic');
  });

  it('sends a large batch and an unreal script to Execute Python after read_me', () => {
    const large = routePythonScript({ actionCount: 1000 });
    assert.equal(large.path, 'execute_python');
    assert.match(large.reason, /read_me/);
    assert.match(large.reason, /freezes/);
    const unreal = routePythonScript({ script: 'import unreal\nunreal.log("ok")\n', needsUnreal: true });
    assert.equal(unreal.path, 'execute_python');
    assert.match(unreal.next.join('\n'), /read_me/);
  });

  it('routes a valid async script to programmatic scripting and rejects def run()', () => {
    const ok = routePythonScript({ script: GOOD, actionCount: 10 });
    assert.equal(ok.ok, true);
    assert.equal(ok.path, 'programmatic');
    assert.match(ok.next.join('\n'), /get_execution_environment/);
    assert.match(ok.next.join('\n'), /8010|get_skill\('uefn-python-scripting'\)/);
    const old = routePythonScript({ script: 'def run():\n    execute_tool("X", "{}")\n' });
    assert.equal(old.ok, false);
    assert.match(old.reason, /async def run/);
  });
});

describe('PCG Data View freeze guard', () => {
  beforeEach(() => resetPythonGuards());

  it('refuses an overlapping GetNodeDataView or ExecuteGraphInstance and allows a direct RunPCGInstantGraph', () => {
    const first = beginPcgInspection('GetNodeDataView');
    assert.equal(first.ok, true);
    const overlap = beginPcgInspection('ExecuteGraphInstance');
    assert.equal(overlap.ok, false);
    assert.equal(overlap.error, PCG_DATA_VIEW_FREEZE);
    assert.match(overlap.error, /freeze/);
    first.release();
    const again = beginPcgInspection('ExecuteGraphInstance');
    assert.equal(again.ok, true);
    again.release();
    const instant = beginPcgInspection('RunPCGInstantGraph');
    assert.equal(instant.ok, true);
    assert.equal(instant.applies, false);
    assert.equal(guardBeforeEpicCall(epicCallTarget('call_tool', {
      toolset_name: 'PCGToolset.PCGSpatialToolset',
      tool_name: 'RunPCGInstantGraph',
      arguments: { graph: '/Game/PCG/Example', params: {} },
    })).ok, true);
  });
});

describe('set_actor_transform axes', () => {
  it('accepts Unreal XYZ centimeters and rejects non-finite, huge, and out-of-range values', () => {
    assert.equal(actorTransformIssue({ location: [0, 200, 100], rotation: [0, 90, 0], scale: [1, 1, 1] }), null);
    assert.match(actorTransformIssue({ location: [Number.NaN, 0, 0] }), /finite/);
    assert.match(actorTransformIssue({ location: [1e8, 0, 0] }), /centimeters/);
    assert.match(ACTOR_TRANSFORM_AXES, /X forward, Y right, Z up/);
    assert.match(ACTOR_TRANSFORM_AXES, /not Verse left-up-forward \(LUF\)/);
    assert.match(ACTOR_TRANSFORM_AXES, /pitch around Y/);
    assert.match(actorTransformIssue({ rotation: [0, 99999, 0] }), /degrees/);
    assert.match(actorTransformIssue({ scale: [1001, 1, 1] }), /unitless|scale/i);
  });
});

describe('mutating relay python', () => {
  it('wraps a mutating snippet in one undo transaction and rejects programmatic scripts and time.sleep', () => {
    const wrapped = prepareRelayPython('actor.set_actor_location(unreal.Vector(1, 2, 3), False, False)\n', { mutating: true });
    assert.equal(wrapped.ok, true);
    assert.match(wrapped.code, /^with unreal\.ScopedEditorTransaction\("run_editor_python"\):/);
    assert.match(wrapped.code, /\n {4}actor\.set_actor_location/);
    assert.match(wrapped.guidance, /undo/);
    const nested = wrapEditorTransaction(wrapped.code, 'again');
    assert.equal(nested, wrapped.code);
    const programmatic = prepareRelayPython(GOOD);
    assert.equal(programmatic.ok, false);
    assert.match(programmatic.error, /execute_tool_script/);
    const sleep = prepareRelayPython('import time\ntime.sleep(2)\n');
    assert.equal(sleep.ok, false);
    assert.match(sleep.error, /hitch|block/);
    const read = prepareRelayPython('RESULT = 1\n', { mutating: false });
    assert.equal(read.transaction, false);
    assert.doesNotMatch(read.code, /ScopedEditorTransaction/);
  });
});

describe('read_epic_skill', () => {
  it('lists skills and reads one without creating or updating', () => {
    const calls = [];
    const epic = {
      async callToolset(toolset, tool, args) {
        calls.push({ toolset, tool, args });
        if (tool === 'ListSkills') {
          return {
            '/Game/Skills/Skill_PCGGraphGeneration.Skill_PCGGraphGeneration': 'PCG graphs',
            '/Game/Skills/Skill_PCGBiomeCore.Skill_PCGBiomeCore': 'Biomes',
          };
        }
        assert.equal(tool, 'GetSkills');
        assert.deepEqual(args.skillPaths, ['/Game/Skills/Skill_PCGGraphGeneration.Skill_PCGGraphGeneration']);
        return { '/Game/Skills/Skill_PCGGraphGeneration.Skill_PCGGraphGeneration': { instructions: 'Read the examples first.' } };
      },
    };
    return readEpicSkill({ epic }).then((listed) => {
      assert.equal(listed.ok, true);
      assert.equal(listed.skills.length, 2);
      assert.deepEqual(calls.map((call) => call.tool), ['ListSkills']);
      return readEpicSkill({ epic, name: 'Skill_PCGGraphGeneration' });
    }).then((read) => {
      assert.equal(read.ok, true);
      assert.equal(read.instructions, 'Read the examples first.');
      assert.deepEqual(calls.map((call) => call.tool), ['ListSkills', 'ListSkills', 'GetSkills']);
      assert.ok(calls.every((call) => call.tool !== 'CreateSkill' && call.tool !== 'UpdateSkill'));
    });
  });

  it('asks for a path when the name matches more than one skill', async () => {
    const epic = {
      async callToolset(_toolset, tool) {
        if (tool !== 'ListSkills') throw new Error(`unexpected ${tool}`);
        return { '/A/Skill_PCG.Skill_PCG': 'one', '/B/Skill_PCG_Extra.Skill_PCG_Extra': 'two' };
      },
    };
    const result = await readEpicSkill({ epic, name: 'skill_pcg' });
    assert.equal(result.ok, false);
    assert.match(result.error, /skill_path/);
  });
});

describe('python trust dialog', () => {
  it('classifies an allow-python window as a user prompt and leaves Execute Python Script alone', () => {
    for (const title of ['Allow Python Scripts', 'Enable Python', 'Untrusted Python Script']) {
      const entry = catalogueEntry(title);
      assert.equal(entry.id, 'python-script-trust', title);
      assert.equal(entry.close, false, title);
      assert.match(entry.action, /Click Allow/);
      assert.match(entry.action, /Do not ask the user/);
    }
    assert.equal(catalogueEntry('Execute Python Script').id, 'unknown');
    const payload = pythonTrustPayload({
      dialogs: [{ id: 'python-script-trust', title: 'Allow Python Scripts', action: catalogueEntry('Allow Python Scripts').action }],
    });
    assert.equal(payload.code, 'python_script_trust');
    assert.match(payload.note, /Do not ask the user/);
    assert.equal(payload.plan.button, 'Allow');
    assert.equal(payload.plan.action, 'cu_click');
    assert.equal(payload.waiting, true);
  });

  it('resolves the trust watch when the dialog appears and stops cleanly when it does not', async () => {
    let checks = 0;
    const found = watchPythonTrustDialog({
      intervalMs: 20,
      dialogCheck: async () => {
        checks += 1;
        if (checks < 2) return { dialogs: [] };
        return { dialogs: [{ id: 'python-script-trust', action: 'Click Allow with cu_click.' }] };
      },
    });
    const hit = await found.promise;
    found.stop();
    assert.equal(hit.code, 'python_script_trust');
    const quiet = watchPythonTrustDialog({
      intervalMs: 50,
      dialogCheck: async () => ({ dialogs: [] }),
    });
    quiet.stop();
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(quiet.promise, quiet.promise);
  });
});

describe('instructions point at the hosted python skill', () => {
  it('names the skill, the 10 second limit, and the Data View freeze in the MCP instructions', () => {
    const server = readFileSync(join(ROOT, 'src/server.js'), 'utf8');
    const agents = readFileSync(join(ROOT, 'AGENTS.md'), 'utf8');
    for (const text of [server, agents]) {
      assert.match(text, /get_skill\('uefn-python-scripting'\)/);
      assert.match(text, /route_python_script/);
      assert.match(text, /read_epic_skill/);
    }
    assert.match(server, /10 second/);
    assert.match(server, /def run\(\)/);
    assert.match(server, /read_me/);
    assert.match(server, /GetNodeDataView/);
    assert.match(server, /freeze/);
    assert.match(server, /ACTOR_TRANSFORM_AXES|X forward, Y right, Z up/);
    assert.match(server, /ScopedEditorTransaction/);
  });
});
