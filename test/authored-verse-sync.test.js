import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { scanAuthoredVerse, VERSE_CONTENT_AUDIT_MS } from '../src/authored-verse-files.js';
import { createAuthoredVerseSync } from '../src/authored-verse-sync.js';
import { AUTHORED_GRAPH_SNAPSHOT_BYTES, boundAuthoredGraphSnapshot } from '../src/authored-verse-graph.js';

const hash = text => createHash('sha256').update(text).digest('hex');

async function fixture(t) {
  const base = await fs.mkdtemp(join(tmpdir(), 'authored-verse-sync-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const root = join(base, 'Setup Island');
  const put = async (path, text) => {
    const file = join(root, path);
    await fs.mkdir(join(file, '..'), { recursive: true });
    await fs.writeFile(file, text);
  };
  await put('local.uefnproject', '{}');
  return { base, root, put, cacheDir: join(base, 'cache') };
}

test('scan only authored Content roots and never follow foreign, generated, raw, or private paths', async t => {
  const { base, root, put } = await fixture(t);
  await put('Content/Main.verse', 'main := 1\n');
  await put('Plugins/Island/Content/Device.verse', 'device := 2\n');
  await put('OutsideContent.verse', 'wrong_root := 5\n');
  await put('Content/.hidden/private.verse', 'hidden := 6\n');
  await put('Content/Saved/source.verse', 'generated := 6\n');
  await put('Content/UnrealEngine.DIGEST.verse', 'generated := 6\n');
  await put('Content/digest.verse', 'generated := 6\n');
  await put('Content/fixture_token.verse', 'secret := 7\n');
  await put('Content/asset.uasset', 'this is not Verse');
  await put('Content/binary.verse', Buffer.from([0xff, 0, 0xff]));
  await put('Content/absolute.verse', '# File: C:\\Users\\FixtureUser\\Other\\private.verse');
  await put('Content/over.verse', 'x'.repeat(25 * 1024));
  const foreign = join(base, 'foreign');
  await fs.mkdir(foreign);
  await fs.writeFile(join(foreign, 'outside.verse'), 'outside := 1\n');
  await fs.symlink(foreign, join(root, 'Content', 'outside'));
  await fs.symlink(join(foreign, 'outside.verse'), join(root, 'Content', 'symlink.verse'));
  const checked = await scanAuthoredVerse(join(root, 'local.uefnproject'));
  assert.deepEqual([...checked.files.keys()], ['content/main.verse', 'plugins/island/content/device.verse']);
  assert.deepEqual([...checked.skippedPaths], ['content/outside', 'content/symlink.verse']);
  assert.equal(checked.files.get('content/main.verse').sha256, hash('main := 1\n'));
  assert.equal(JSON.stringify([...checked.files.values()]).includes(root), false);
  assert.equal(await scanAuthoredVerse(foreign), null);
});

function hosting(maxFileBytes, withGraph = false) {
  let version = 0;
  let graphRevision = 0;
  let graphManifest = null;
  const files = new Map();
  const calls = [];
  const manifestDigest = () => hash(JSON.stringify([...files].sort()));
  const hosted = {
    url: 'https://synthetic.invalid/mcp',
    drop: false,
    dropGraph: false,
    rejectSource: false,
    async call(tool, input) {
      calls.push({ tool, input });
      assert.equal(input.org_id, 'org_fixture');
      assert.equal(input.project_id, 'project-current');
      assert.equal(input.machine_id, 'machine-fixture');
      if (tool === 'studio_project_verse_manifest') {
        return { schema_version: 1, revision: version, max_file_bytes:maxFileBytes,
          ...(withGraph ? {manifest_sha256:manifestDigest(),graph_revision:graphRevision,graph_authored_manifest:graphManifest} : {}),
          files: [...files].map(([path, sha256]) => ({ path, sha256 })) };
      }
      if (tool === 'studio_verse_graph_share' && withGraph) {
        assert.equal(input.expected_revision,graphRevision);
        assert.deepEqual(input.authored_manifest,{revision:version,sha256:manifestDigest()});
        assert.deepEqual(input.snapshot.source_revision,{kind:'sha256',value:manifestDigest()});
        graphRevision++;
        graphManifest=input.authored_manifest;
        if (hosted.dropGraph) { hosted.dropGraph=false; throw new Error('graph acknowledgment lost'); }
        return {revision:graphRevision};
      }
      assert.equal(tool, 'studio_project_verse_sync');
      if (hosted.rejectSource) throw Object.assign(new Error('quota'), { hosted: { code:'payload_too_large' } });
      assert.equal(input.expected_revision, version);
      for (const file of input.upserts) {
        assert.equal(file.sha256, hash(file.text));
        files.set(file.path, file.sha256);
      }
      for (const file of input.deletes) {
        assert.equal(files.get(file.path), file.sha256);
        files.delete(file.path);
      }
      version++;
      if (hosted.drop) { hosted.drop = false; throw new Error('lost response'); }
      return { schema_version: 1, revision: version, changed: true, ...(withGraph?{manifest_sha256:manifestDigest()}:{}) };
    },
  };
  return { hosted, files, calls };
}

const binding = (root, nonce = 'nonce-1') => ({
  projectPath: join(root, 'local.uefnproject'), org_id: 'org_fixture', project_id: 'project-current',
  machine_id: 'machine-fixture', session_nonce: nonce, actor_uid:'fixture-owner',
});

test('edits and renames are bounded digest deltas with no idle hosted requests', async t => {
  const { root, put, cacheDir } = await fixture(t);
  const { hosted, calls, files } = hosting();
  const tick = createAuthoredVerseSync({ binding: binding(root), hosted, cacheDir, verify: () => true });
  await put('Content/First.verse', 'first := 1');
  await tick();
  assert.equal(calls.length, 2);
  await tick();
  assert.equal(calls.length, 2);
  await put('Content/First.verse', 'first := 2');
  await tick();
  assert.equal(calls.at(-1).input.upserts[0].sha256, hash('first := 2'));
  await fs.rename(join(root, 'Content/First.verse'), join(root, 'Content/New.verse'));
  await tick();
  assert.deepEqual(calls.at(-1).input.deletes, [{ path:'content/first.verse', sha256:hash('first := 2') }]);
  assert.deepEqual([...files], [['content/new.verse',hash('first := 2')]]);
  assert.ok(!JSON.stringify(calls).includes(root));
  assert.ok(!JSON.stringify(calls).includes('local.uefnproject'));
  const records = await fs.readdir(cacheDir);
  assert.equal(records.length, 1);
  const cached = await fs.readFile(join(cacheDir, records[0]), 'utf8');
  assert.ok(!cached.includes('first :=') && !cached.includes(root));
});

test('negotiated whole-file upload keeps the large file tail and defers removal on overflow', async t => {
  const { root, put, cacheDir } = await fixture(t);
  const { hosted, calls, files } = hosting(64*1024);
  const status = [];
  const tick = createAuthoredVerseSync({ binding:binding(root), hosted, cacheDir, verify:() => true,
    onStatus: value => { status.push(value); } });
  const largeBody = '# é'.repeat(11_000) + '\nlarge_tail := 501';
  assert.ok(Buffer.byteLength(largeBody) > 24*1024);
  await put('Content/Large.verse', largeBody);
  await tick();
  assert.equal(calls.at(-1).input.upserts[0].text, largeBody);
  assert.equal(files.get('content/large.verse'),hash(largeBody));
  assert.equal(status.at(-1).max_file_bytes,64*1024);
  assert.equal(status.at(-1).oversized_files,0);
  await fs.rm(join(root,'Content/Large.verse'));
  await put('Content/AfterRename.verse',largeBody+'# foo'.repeat(30_000));
  await tick();
  assert.equal(files.get('content/large.verse'),hash(largeBody));
  assert.equal(calls.filter(c=>c.tool==='studio_project_verse_sync').length,1);
  assert.equal(status.at(-1).oversized_files,1);
  assert.equal(status.at(-1).complete,false);
});

test('a lost write acknowledgment across reconnect is reconciled before final removal', async t => {
  const { root, put, cacheDir } = await fixture(t);
  const { hosted, calls, files } = hosting();
  await put('Content/Main.verse', 'main := 8');
  hosted.drop = true;
  await createAuthoredVerseSync({ binding: binding(root), hosted, cacheDir, verify: () => true })();
  assert.equal(files.get('content/main.verse'), hash('main := 8'));
  await fs.rm(join(root, 'Content/Main.verse'));
  await createAuthoredVerseSync({ binding: binding(root, 'next-nonce'), hosted, cacheDir, verify: () => true })();
  assert.equal(files.has('content/main.verse'), false);
  assert.deepEqual(calls.at(-1).input.deletes, [{ path: 'content/main.verse', sha256: hash('main := 8') }]);
  assert.equal(calls.at(-1).input.session_nonce, 'next-nonce');
});

test('foreign versions and unreadable paths do not turn into deletes', async t => {
  const { root, put, base, cacheDir } = await fixture(t);
  const { hosted, files } = hosting();
  const tick = createAuthoredVerseSync({ binding: binding(root), hosted, cacheDir, verify: () => true });
  files.set('content/remote.verse', hash('unseen := 3'));
  await put('Content/Main.verse', 'main := 1');
  await put('Content/Other.verse', 'other := 1');
  await tick();
  files.set('content/main.verse', hash('different checkout'));
  await fs.rm(join(root, 'Content/Main.verse'));
  await fs.rm(join(root, 'Content/Other.verse'));
  const external = join(base, 'external.verse');
  await fs.writeFile(external, 'do_not_upload := 1');
  await fs.symlink(external, join(root, 'Content/Other.verse'));
  await tick();
  assert.deepEqual([...files.entries()].sort(), [
    ['content/main.verse',hash('different checkout')],
    ['content/other.verse',hash('other := 1')],
    ['content/remote.verse',hash('unseen := 3')],
  ]);
});

test('older or disabled hosted service and absent live identity cannot read source', async t => {
  const { root, cacheDir } = await fixture(t);
  let sourceReads = 0;
  let requests = 0;
  const scan = () => { sourceReads++; throw new Error('source should not be read'); };
  const hosted = { url:'https://synthetic.invalid/mcp', async call() {
    requests++;
    throw Object.assign(new Error('disabled'), { hosted: { code:'forbidden' } });
  }};
  const denied = createAuthoredVerseSync({ binding:binding(root), hosted, scan, cacheDir, verify:() => false });
  await denied();
  assert.equal(requests, 0);
  const disabled = createAuthoredVerseSync({ binding:binding(root), hosted, scan, cacheDir, verify:() => true });
  await disabled();
  await disabled();
  assert.equal(requests, 1);
  assert.equal(sourceReads, 0);
});

test('a project switch after local reading prevents the pending write', async t => {
  const { root, put, cacheDir } = await fixture(t);
  await put('Content/Main.verse', 'main := 1');
  const { hosted, calls, files } = hosting();
  let read = false;
  const tick = createAuthoredVerseSync({ binding:binding(root), hosted, cacheDir,
    scan: async path => { const result = await scanAuthoredVerse(path); read = true; return result; },
    verify:() => !read,
  });
  await tick();
  assert.equal(calls.length, 1);
  assert.equal(files.size, 0);
});

test('bounded batches publish one redacted graph only for the exact final authored manifest', async t => {
  const { root, put, cacheDir } = await fixture(t);
  const {hosted,calls}=hosting(64*1024,true);
  const tick=createAuthoredVerseSync({binding:binding(root),hosted,cacheDir,verify:()=>true});
  const graphCalls=()=>calls.filter(call=>call.tool==='studio_verse_graph_share');
  for (let i=0;i<9;i++) await put('Content/Private Local File '+i+'.verse',
    '# Body text should never be in the graph payload\nDevice'+i+' := class(creative_device):\n  Work():void = {}');
  await tick();
  assert.equal(graphCalls().length,0);
  await tick();
  const [{input}]=graphCalls();
  assert.equal(input.expected_revision,0);
  assert.equal(input.authored_manifest.revision,2);
  assert.equal(input.snapshot.stats.files,9);
  assert.ok(input.snapshot.graph.nodes.length>0);
  const wire=JSON.stringify(input);
  assert.doesNotMatch(wire,/Private Local File|Body text|Content\//);
  const after=calls.length;
  await tick();
  assert.equal(calls.length,after);
});

test('a committed graph survives lost response and a reconnect without repeating its write', async t => {
  const {root,put,cacheDir}=await fixture(t);
  const {hosted,calls}=hosting(64*1024,true);
  await put('Content/Main.verse','Device := class(creative_device):\n  Work():void = {}');
  const graphCalls=()=>calls.filter(call=>call.tool==='studio_verse_graph_share');
  hosted.dropGraph=true;
  await createAuthoredVerseSync({binding:binding(root),hosted,cacheDir,verify:()=>true})();
  assert.equal(graphCalls().length,1);
  const newTick=createAuthoredVerseSync({binding:binding(root,'nonce-after-drop'),hosted,cacheDir,verify:()=>true});
  await newTick();
  await newTick();
  assert.equal(graphCalls().length,1);
  await fs.rm(join(root,'Content/Main.verse'));
  await newTick();
  assert.equal(graphCalls().length,2);
  assert.equal(graphCalls().at(-1).input.snapshot.stats.files,0);
  assert.equal(graphCalls().at(-1).input.authored_manifest.revision,2);
  assert.equal(graphCalls().at(-1).input.expected_revision,1);
});

test('an unrelated remote source or incomplete local scan cannot get a matching graph marker', async t => {
  const {root,put,cacheDir}=await fixture(t);
  const {hosted,calls,files}=hosting(64*1024,true);
  files.set('content/unseen.verse',hash('other working copy'));
  await put('Content/Main.verse','Device := class(creative_device):\n  Work():void = {}');
  const tick=createAuthoredVerseSync({binding:binding(root),hosted,cacheDir,verify:()=>true});
  await tick();
  assert.equal(calls.filter(call=>call.tool==='studio_verse_graph_share').length,0);
  files.delete('content/unseen.verse');
  await put('Content/Oversize.verse','# a'.repeat(30_000));
  await tick();
  assert.equal(calls.filter(call=>call.tool==='studio_verse_graph_share').length,0);
});

test('stable metadata avoids opening idle content, with a bounded periodic content audit', async t => {
  const {root,put}=await fixture(t);
  const cache={};
  let now=1_000;
  const scan=()=>scanAuthoredVerse(join(root,'local.uefnproject'),{cache,now,maxFileBytes:64*1024});
  const original='a'.repeat(4_096);
  await Promise.all(Array.from({length:200},(_,i)=>put('Content/F'+i+'.verse',original)));
  const first=await scan();
  assert.equal(first.stattedFiles,200);
  assert.equal(first.bytesRead,819_200);
  now+=60_000;
  const idle=await scan();
  assert.equal(idle.stattedFiles,200);
  assert.equal(idle.cacheHits,200);
  assert.equal(idle.bytesRead,0);
  const edited=join(root,'Content/F1.verse');
  const mtime=(await fs.stat(edited)).mtime;
  await fs.writeFile(edited,'b'.repeat(4_096));
  await fs.utimes(edited,mtime,mtime);
  now+=60_000;
  const afterEdit=await scan();
  assert.equal(afterEdit.bytesRead,4_096);
  assert.equal(afterEdit.files.get('content/f1.verse').sha256,hash('b'.repeat(4_096)));
  await fs.rename(join(root,'Content/F2.verse'),join(root,'Content/New.verse'));
  now+=60_000;
  const afterRename=await scan();
  assert.equal(afterRename.bytesRead,4_096);
  assert.equal(afterRename.files.has('content/f2.verse'),false);
  assert.ok(afterRename.files.has('content/new.verse'));
  now+=VERSE_CONTENT_AUDIT_MS;
  const periodic=await scan();
  assert.equal(periodic.cacheHits,0);
  assert.equal(periodic.bytesRead,819_200);
});

test('scope receipt ownership cannot cross a replacement working directory or account', async t => {
  const {root,put,cacheDir}=await fixture(t);
  const {hosted,files,calls}=hosting();
  await put('Content/Main.verse','main := 1');
  await createAuthoredVerseSync({binding:binding(root),hosted,cacheDir,verify:()=>true})();
  await fs.rm(join(root,'Content/Main.verse'));
  await createAuthoredVerseSync({binding:{...binding(root),actor_uid:'someone-else'},hosted,cacheDir,verify:()=>true})();
  assert.equal(files.has('content/main.verse'),true);
  await fs.rename(root,root+'-old');
  await put('local.uefnproject','{}');
  await createAuthoredVerseSync({binding:binding(root),hosted,cacheDir,verify:()=>true})();
  assert.equal(files.has('content/main.verse'),true);
  assert.equal(calls.filter(call=>call.tool==='studio_project_verse_sync').length,1);
});

test('a known 8 MiB project overflow never publishes partial writes, then a shrink can sync', async t => {
  const {root,put,cacheDir}=await fixture(t);
  const {hosted,calls}=hosting(64*1024,true);
  const status=[];
  const tick=createAuthoredVerseSync({binding:binding(root),hosted,cacheDir,verify:()=>true,onStatus:v=>status.push(v)});
  await Promise.all(Array.from({length:129},(_,i)=>put('Content/F'+i+'.verse','x'.repeat(65_536))));
  await tick();
  await tick();
  assert.equal(calls.length,1); // Capability read only.
  assert.equal(status.at(-1).state,'quota_blocked');
  assert.equal(status.at(-1).max_project_bytes,8*1024*1024);
  assert.ok(status.at(-1).project_bytes>status.at(-1).max_project_bytes);
  await fs.rm(join(root,'Content/F0.verse'));
  await tick();
  assert.equal(calls.at(-1).tool,'studio_project_verse_sync');
});

test('an authoritative quota denial suppresses unchanged re-POSTs and allows a changed file', async t => {
  const {root,put,cacheDir}=await fixture(t);
  const {hosted,calls}=hosting();
  const status=[];
  const tick=createAuthoredVerseSync({binding:binding(root),hosted,cacheDir,verify:()=>true,onStatus:v=>status.push(v)});
  await put('Content/Main.verse','main := 1');
  hosted.rejectSource=true;
  await tick();
  await tick();
  assert.equal(calls.length,2);
  assert.equal(status.at(-1).state,'quota_blocked');
  hosted.rejectSource=false;
  await put('Content/Main.verse','main := 2');
  await tick();
  assert.equal(calls.length,4);
  assert.equal(calls.at(-1).input.upserts[0].text,'main := 2');
});

test('a known rejected upload cannot gain removal ownership from another checkout', async t => {
  const {root,put,cacheDir}=await fixture(t);
  const {hosted,files,calls}=hosting();
  const tick=createAuthoredVerseSync({binding:binding(root),hosted,cacheDir,verify:()=>true});
  await put('Content/Main.verse','main := 1');
  hosted.rejectSource=true;
  await tick();
  hosted.rejectSource=false;
  files.set('content/main.verse',hash('main := 1'));
  await fs.rm(join(root,'Content/Main.verse'));
  await tick();
  assert.equal(files.has('content/main.verse'),true);
  assert.equal(calls.filter(call=>call.tool==='studio_project_verse_sync').length,1);
});

test('serialized graph stays under the byte cap at maximum node, edge and finding counts', () => {
  for (const label of ['a'.repeat(80), 'α"\\'.repeat(25)]) {
    const index = count=>Array.from({length:count},(_,i)=>i);
    const nodes=index(300).map(id=>({id:id+1,kind:'class',label}));
    const edges=index(600).map(i=>({src:i%300+1,dst:(i+1)%300+1,relation:'uses_type',resolution:'resolved'}));
    const full = {source_revision:{kind:'sha256',value:hash('large')}, graph:{nodes,edges,truncated:false},
      audit:{truncated:false,cycle_count:100,rule_violation_count:100,unreachable_under_policy_count:100,
        ambiguous_count:100,unknown_frontier_count:100,
        cycles:index(100).map(()=>({level:'class',member_count:42,weakest_link:'guessed'})),
        rule_violations:index(100).map(()=>({from:label,to:label,relation:'uses_type',resolution:'resolved'})),
        unreachable_under_policy:index(100).map(()=>label),
        ambiguous:index(100).map(()=>({from:label,name:label,relation:'uses_type'})),
        unknown_frontier:index(100).map(()=>({name:label,count:42}))}};
    assert.ok(Buffer.byteLength(JSON.stringify(full))>AUTHORED_GRAPH_SNAPSHOT_BYTES);
    const bounded=boundAuthoredGraphSnapshot(full);
    assert.ok(Buffer.byteLength(JSON.stringify(bounded))<=AUTHORED_GRAPH_SNAPSHOT_BYTES);
    assert.ok(bounded.graph.truncated || bounded.audit.truncated);
    assert.equal(bounded.audit.unknown_frontier_count,100);
    assert.deepEqual(bounded.source_revision,{kind:'sha256',value:hash('large')});
    const ids=new Set(bounded.graph.nodes.map(node=>node.id));
    assert.ok(bounded.graph.edges.every(edge=>ids.has(edge.src) && ids.has(edge.dst)));
  }
});

test('the normal presence supervisor only sends authorship for its connected, proven island', async t => {
  const { root, put, base } = await fixture(t);
  await put('Content/Main.verse', 'main := 12');
  const { startEditorRelay, stopEditorRelay, superviseEditorRelay } = await import('../src/editor-hosted-relay.js');
  const { hosted, calls, files } = hosting();
  const record = hosted.call;
  const instance = { processId:42, projectName:'project-current', projectFile:join(root,'local.uefnproject') };
  const serverInfo = { name:'Epic' };
  const client = { url:'http://127.0.0.1:8010/mcp', instance, serverInfo, connect:async()=>{} };
  let registration;
  hosted.call = async function (tool,args) {
    if (tool === 'project_identify') return {found:true,org_id:'org_fixture',project:{canonical_id:'project-current'}};
    if (tool === 'editor_relay_register') { registration = args; return {catalog_sha256:'hash',actor_uid:'fixture-owner'}; }
    if (tool === 'editor_relay_poll') return {command:null};
    return record.call(hosted,tool,args);
  };
  const discovery = { ok:true, identity:{instance,serverInfo},
    catalog:{toolsets:[{name:'Fixture',described:true,tools:[{name:'Call',inputSchema:{type:'object'}}]}]} };
  const env={ LOCALAPPDATA:base, UEFN_HOSTED_PROJECT_ID:'project-current' };
  await startEditorRelay({ project_id:'project-current', machine_id:'machine-fixture' },
    { hosted, client, env, discover:async()=>discovery, runtimeProbe:{platform:'linux'} });
  t.after(()=>stopEditorRelay());
  assert.ok(registration && !JSON.stringify(registration).includes(root));
  await superviseEditorRelay({env:{...env,UEFN_MACHINE_PRESENCE:'0'}});
  await superviseEditorRelay({env:{...env,UEFN_HOSTED_EDITOR_RELAY:'0'}});
  assert.equal(calls.length,0);
  await superviseEditorRelay({env});
  for (let attempt=0;attempt<40 && !files.size;attempt++) await new Promise(resolve=>setTimeout(resolve,15));
  assert.equal(files.get('content/main.verse'),hash('main := 12'));
  assert.equal(calls.at(-1).input.session_nonce,registration.session_nonce);
  assert.equal((await superviseEditorRelay({env})).authored_verse_sync.eligible_files,1);
  assert.ok(!JSON.stringify(calls).includes(root));
  await superviseEditorRelay({env:{...env,UEFN_HOSTED_PROJECT_ID:'other-project'}});
  assert.equal(calls.filter(c=>c.tool==='studio_project_verse_sync').length,1);
});
