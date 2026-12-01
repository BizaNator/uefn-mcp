import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { matchKnownLogIssues } from '../src/error-parser.js';
import { warningsInVerse } from '../src/experimental-release-warnings.js';
import {
  COMPONENT_OWNERSHIP_HINT,
  componentOwnershipFindings,
  planSceneGraphComponentAdd,
} from '../src/component-ownership-43.js';
import {
  VERSE_AWAITABLE_EVENT_HINT,
  awaitableEventFindings,
} from '../src/awaitable-event-43.js';
import { epicCallTarget, guardBeforeEpicCall } from '../src/python-scripting.js';
import { authorSceneGraphEntities } from '../src/scene-graph-author.js';

const MOVE = `
Comp := Source.GetComponent[mesh_component]
Target.AddComponents(array{Comp})
`;
const MOVED_AFTER_REMOVE = `
Comp := Source.GetComponent[mesh_component]
Source.RemoveComponent(Comp)
Target.AddComponents(array{Comp})
`;
const FRESH = `
Target.AddComponents(array{
    mesh_component{}
    transform_component{}
})
NewMesh := mesh_component{}
Target.AddComponents(array{NewMesh})
`;
const SAME_ENTITY = `
Comp := Source.GetComponent[mesh_component]
Source.AddComponents(array{Comp})
Source.AddComponents(Source.GetComponents())
`;
const DIRECT = `
Target.AddComponents(Source.GetComponents())
`;
const REASSIGNED = `
Comp := Source.GetComponent[mesh_component]
Comp := mesh_component{}
Target.AddComponents(array{Comp})
`;
const COMMENTED = `
# Comp := Source.GetComponent[mesh_component]
# Target.AddComponents(array{Comp})
<#
Comp := Source.GetComponent[mesh_component]
Target.AddComponents(array{Comp})
#>
Print("Target.AddComponents(Source.GetComponents())")
`;

const AWAIT_EVENT = `
Done: awaitable() = Item.AddedEvent
Other: awaitable(true) = event(?quickbar_item){}
Watch<public>(Signal: awaitable(true)):void = {}
Watch(Item.AddedEvent)
Take(ItemEvent: event(?quickbar_item)):void =
    Watch(ItemEvent)
`;
const AWAIT_OK = `
Done: awaitable(any) = Item.AddedEvent
Kept: awaitable(?quickbar_item) = Item.AddedEvent
Watch<public>(Signal: awaitable(any)):void = {}
Watch(Item.AddedEvent)
Plain(Signal: awaitable(true)):void = {}
Plain(MakeSignal())
# Done: awaitable(true) = Item.AddedEvent
`;

function ids(source) {
  return warningsInVerse(source, 'Content/Verse/placeholder.verse').map((warning) => warning.id);
}

describe('43.10 component ownership lint', () => {
  it('flags a component taken from one entity and added to another', () => {
    const findings = componentOwnershipFindings(MOVE);
    assert.equal(findings.length, 1);
    assert.equal(findings[0].name, 'Comp');
    assert.equal(findings[0].source, 'Source');
    assert.equal(findings[0].target, 'Target');
    const warnings = warningsInVerse(MOVE, 'Content/Verse/placeholder.verse');
    const hit = warnings.find((warning) => warning.id === 'component_ownership_43_10');
    assert.equal(hit.severity, 'warning');
    assert.equal(hit.blocks, false);
    assert.equal(hit.skill, 'uefn-scene-building');
    assert.equal(hit.message, COMPONENT_OWNERSHIP_HINT);
    assert.match(hit.message, /RemoveComponent/);
    assert.match(hit.message, /new component/);
    assert.match(hit.message, /get_skill\('uefn-scene-building'\)/);
    assert.match(hit.message, /get_skill\('uefn-verse-pitfalls'\)/);
  });

  it('does not flag a remove-first move, a fresh component, the same entity, a reassignment, or a comment', () => {
    assert.deepEqual(componentOwnershipFindings(MOVED_AFTER_REMOVE), []);
    assert.deepEqual(componentOwnershipFindings(FRESH), []);
    assert.deepEqual(componentOwnershipFindings(SAME_ENTITY), []);
    assert.deepEqual(componentOwnershipFindings(REASSIGNED), []);
    assert.deepEqual(componentOwnershipFindings(COMMENTED), []);
    assert.equal(ids(FRESH).includes('component_ownership_43_10'), false);
    assert.equal(ids('Hear := hearing_emitter{}\n').includes('component_ownership_43_10'), false);
  });

  it('flags a direct GetComponents() add onto a different entity', () => {
    const findings = componentOwnershipFindings(DIRECT);
    assert.equal(findings.length, 1);
    assert.equal(findings[0].source, 'Source');
    assert.equal(findings[0].target, 'Target');
  });
});

describe('component ownership log parser', () => {
  const UPGRADE = 'LogVerse: Warning: Adding a component that already belongs to another entity. A future release will make it an error.';

  it('matches the upgrade warning and a belongs-clause', () => {
    const [hit] = matchKnownLogIssues(UPGRADE);
    assert.equal(hit.id, 'component_ownership_43_10');
    assert.equal(hit.skill, 'uefn-scene-building');
    assert.equal(hit.also, 'uefn-verse-pitfalls');
    assert.equal(hit.blocks, false);
    assert.equal(hit.severity, 'warning');
    assert.equal(hit.liveTested, false);
    assert.equal(hit.hint, COMPONENT_OWNERSHIP_HINT);
    const swapped = matchKnownLogIssues('component mesh_component already belongs to another entity');
    assert.equal(swapped[0].id, 'component_ownership_43_10');
  });

  it('does not match an entity that already has a component', () => {
    for (const line of [
      'This entity already has a mesh component',
      'another component is already on the entity',
      'already',
      'component entity',
      'VerseBuild: Error: Script error 3506: Unknown member `Button`',
    ]) {
      assert.equal(
        matchKnownLogIssues(line).some((item) => item.id === 'component_ownership_43_10'),
        false,
        line,
      );
    }
  });
});

describe('Scene Graph component add guard', () => {
  const CLASS = '/EntityFramework/_Verse/VNI/mesh_component.mesh_component';

  it('allows a new component class and rejects an already-owned instance', () => {
    const fresh = guardBeforeEpicCall(epicCallTarget('call_tool', {
      toolset_name: 'ValkyrieToolset.EntityToolset',
      tool_name: 'AddComponent',
      arguments: { entity: { refPath: '/Placeholder/New' }, componentClass: { refPath: CLASS } },
    }));
    assert.equal(fresh.ok, true);
    const owned = guardBeforeEpicCall(epicCallTarget('call_tool', {
      toolset_name: 'ValkyrieToolset.EntityToolset',
      tool_name: 'AddComponent',
      arguments: {
        entity: { refPath: '/Placeholder/New' },
        component: { refPath: '/L.L:PersistentLevel.LevelEntity.LevelEntity.Mesh_1' },
      },
    }));
    assert.equal(owned.ok, false);
    assert.equal(owned.code, 'component_already_owned');
    assert.match(owned.error, /RemoveComponent/);
    assert.match(owned.error, /new component/);
    assert.match(owned.error, /get_skill\('uefn-scene-building'\)/);
    const actor = guardBeforeEpicCall(epicCallTarget('call_tool', {
      toolset_name: 'EditorToolset.ActorToolset',
      tool_name: 'AddComponent',
      arguments: { owner: { refPath: '/Placeholder/Actor' }, componentType: 'StaticMeshComponent', name: 'Mesh' },
    }));
    assert.equal(actor.ok, true);
  });

  it('removes from the named owner before adding, and errors when the owner is unknown', async () => {
    assert.equal(planSceneGraphComponentAdd({ class: CLASS }, '/Placeholder/New').action, 'add');
    const calls = [];
    const epic = {
      async callToolset(_toolset, tool, args) {
        calls.push([tool, args]);
        if (tool === 'FindEntities') return [];
        if (tool === 'CreateEntity') return { entity: { refPath: '/Placeholder/Level.New_1' } };
        if (tool === 'AddComponent') return { component: { refPath: `${args.entity.refPath}.Mesh` } };
        return null;
      },
    };
    const moved = await authorSceneGraphEntities({
      entities: [{
        name: 'New',
        components: [{ class: CLASS, sourceEntity: '/Placeholder/OldEntity' }],
      }],
    }, { epic, relay: async () => ({}) });
    assert.equal(moved.ok, true, JSON.stringify(moved.errors));
    const names = calls.map(([tool]) => tool);
    assert.ok(names.indexOf('RemoveComponent') >= 0);
    assert.ok(names.indexOf('RemoveComponent') < names.indexOf('AddComponent'));
    const removed = calls.find(([tool]) => tool === 'RemoveComponent')[1];
    assert.deepEqual(removed, {
      entity: { refPath: '/Placeholder/OldEntity' },
      componentClass: { refPath: CLASS },
    });
    assert.equal(moved.entities[0].components[0].removed_from, '/Placeholder/OldEntity');

    const blockedCalls = [];
    const blockedEpic = {
      async callToolset(_toolset, tool, args) {
        blockedCalls.push(tool);
        if (tool === 'FindEntities') return [];
        if (tool === 'CreateEntity') return { entity: { refPath: '/Placeholder/Level.Blocked_1' } };
        if (tool === 'AddComponent') return { component: { refPath: `${args.entity.refPath}.Mesh` } };
        return null;
      },
    };
    const blocked = await authorSceneGraphEntities({
      entities: [{
        name: 'Blocked',
        components: [{ class: '/L.L:PersistentLevel.LevelEntity.LevelEntity.Mesh_1' }],
      }],
    }, { epic: blockedEpic, relay: async () => ({}) });
    assert.equal(blocked.ok, false);
    assert.match(blocked.errors[0], /RemoveComponent/);
    assert.match(blocked.errors[0], /new component/);
    assert.equal(blockedCalls.includes('AddComponent'), false);
    assert.equal(blockedCalls.includes('CreateEntity'), false);
  });
});

describe('awaitable() / awaitable(true) versus event(t)', () => {
  it('flags awaitable() and awaitable(true) parameters that receive an event', () => {
    const findings = awaitableEventFindings(AWAIT_EVENT);
    assert.ok(findings.some((finding) => finding.kind === 'initializer' && finding.name === 'Done'));
    assert.ok(findings.some((finding) => finding.kind === 'initializer' && finding.name === 'Other'));
    assert.ok(findings.some((finding) => finding.kind === 'argument' && finding.value === 'Item.AddedEvent'));
    assert.ok(findings.some((finding) => finding.kind === 'argument' && finding.value === 'ItemEvent'));
    const hit = warningsInVerse(AWAIT_EVENT, 'Content/Verse/placeholder.verse')
      .find((warning) => warning.id === 'verse_awaitable_event_43');
    assert.equal(hit.severity, 'warning');
    assert.equal(hit.blocks, false);
    assert.equal(hit.message, VERSE_AWAITABLE_EVENT_HINT);
    assert.match(hit.message, /awaitable\(any\)/);
    assert.match(hit.message, /matching/);
    assert.match(hit.message, /FORT-1194342/);
    assert.match(hit.message, /get_skill\('uefn-verse-pitfalls'\)/);
    assert.match(hit.message, /get_skill\('uefn-creator-publishing'\)/);
  });

  it('does not flag awaitable(any), a matching payload, or a non-event argument', () => {
    assert.deepEqual(awaitableEventFindings(AWAIT_OK), []);
    assert.equal(ids(AWAIT_OK).includes('verse_awaitable_event_43'), false);
    assert.equal(ids('OnBegin(Agent: agent):void =\n    Sleep(0.0)\n').includes('verse_awaitable_event_43'), false);
  });

  it('parses the Creator Portal argument error and ignores the function-body false error', () => {
    const portal = 'Module 00000000-0000-0000-0000-000000000000 has error: \u201cThis parameter expects a value of type awaitable(true), but this argument is an incompatible value of type event(?quickbar_item).\u201d in file: \u201cC:/build/FortniteGame/Plugins/GameFeatures/x/sys/published/Content/Placeholder/item_device.verse\u201d at line: 10';
    const [hit] = matchKnownLogIssues(portal);
    assert.equal(hit.id, 'verse_awaitable_event_43');
    assert.equal(hit.skill, 'uefn-verse-pitfalls');
    assert.equal(hit.also, 'uefn-creator-publishing');
    assert.equal(hit.ticket, 'FORT-1194342');
    assert.equal(hit.liveTested, false);
    assert.equal(hit.liveRelease, true);
    assert.equal(hit.sourceType, 'event(?quickbar_item)');
    assert.ok(hit.signals.includes('event_argument'));
    assert.ok(hit.signals.includes('sys_published'));
    assert.equal(hit.hint, VERSE_AWAITABLE_EVENT_HINT);
    const editor = 'VerseBuild: Error: C:/Projects/Placeholder/Content/item_device.verse(4,1, 4,40): This parameter expects a value of type awaitable(), but this argument is an incompatible value of type event(?quickbar_item).';
    const [local] = matchKnownLogIssues(editor);
    assert.equal(local.id, 'verse_awaitable_event_43');
    assert.equal(local.liveRelease, false);
    assert.deepEqual(
      matchKnownLogIssues("This function returns a value of type awaitable(true), but the function body's result is an incompatible value of type event(tuple())."),
      [],
    );
    assert.deepEqual(matchKnownLogIssues('expects a value of type awaitable(true)'), []);
    assert.deepEqual(matchKnownLogIssues('this argument is an incompatible value of type event(?quickbar_item)'), []);
  });
});

describe('pointer text stays on the hosted skills', () => {
  function read(rel) {
    return readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
  }

  it('points component ownership and the awaitable portal failure at get_skill', () => {
    for (const rel of [
      'AGENTS.md',
      'CLAUDE.md',
      'src/server.js',
      'scripts/print-mcp-config.mjs',
      'skills/uefn-verse-pitfalls/SKILL.md',
      'skills/uefn-scene-building/SKILL.md',
      'skills/uefn-tool-contracts/SKILL.md',
    ]) {
      const text = read(rel);
      assert.match(text, /already belongs to another entity/, rel);
      assert.match(text, /get_skill\('uefn-scene-building'\)/, rel);
      assert.match(text, /get_skill\('uefn-verse-pitfalls'\)/, rel);
      if (rel.startsWith('skills/')) assert.doesNotMatch(text, /CityOfBrains|Carnival|VehicleSystem/, rel);
    }
    for (const rel of [
      'AGENTS.md',
      'CLAUDE.md',
      'src/server.js',
      'scripts/print-mcp-config.mjs',
      'skills/uefn-verse-pitfalls/SKILL.md',
      'skills/uefn-creator-publishing/SKILL.md',
      'skills/uefn-tool-contracts/SKILL.md',
    ]) {
      const text = read(rel);
      assert.match(text, /FORT-1194342/, rel);
      assert.match(text, /awaitable\(\)/, rel);
      assert.match(text, /get_skill\('uefn-verse-pitfalls'\)/, rel);
      assert.match(text, /get_skill\('uefn-creator-publishing'\)/, rel);
    }
    assert.equal(
      readFileSync(new URL('../plugins/uefnmcp/skills/uefn-verse-pitfalls/SKILL.md', import.meta.url), 'utf8'),
      readFileSync(new URL('../skills/uefn-verse-pitfalls/SKILL.md', import.meta.url), 'utf8'),
    );
    assert.equal(
      readFileSync(new URL('../plugins/uefnmcp/skills/uefn-scene-building/SKILL.md', import.meta.url), 'utf8'),
      readFileSync(new URL('../skills/uefn-scene-building/SKILL.md', import.meta.url), 'utf8'),
    );
    assert.equal(
      readFileSync(new URL('../plugins/uefnmcp/skills/uefn-creator-publishing/SKILL.md', import.meta.url), 'utf8'),
      readFileSync(new URL('../skills/uefn-creator-publishing/SKILL.md', import.meta.url), 'utf8'),
    );
  });
});
