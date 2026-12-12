import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchEditor } from '../src/launch-editor.js';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'lifecycle-contract-'));
  t.after(() => rmSync(dir, {recursive:true,force:true}));
  const projectPath=join(dir,'City.uefnproject');
  const scriptPath=join(dir,'relaunch_editor.ps1');
  writeFileSync(projectPath,'{}'); writeFileSync(scriptPath,'# inert test child');
  return {projectPath,scriptPath,platform:'win32',sessionId:1,ping:async()=>false,env:{},dir};
}
function childResult(sink, exitCode=0, fields={}, raw) {
  return (exe,args) => {
    sink.push(args);
    const child=new EventEmitter(); child.stdout=new EventEmitter(); child.stderr=new EventEmitter(); child.kill=()=>{throw Error('must not kill')};
    queueMicrotask(()=>{
      const doc={ok:true,action:'launch',alreadyOpen:false,launched:true,closed:false,pid:42,sessionId:1,relay:true,verseWorkflow:true,uncertain:false,retryAllowed:false,
        operationId:args[args.indexOf('-OperationId')+1],projectFile:args[args.indexOf('-ProjectPath')+1],...fields};
      child.stdout.emit('data',raw ?? 'UEFN_LIFECYCLE_RESULT='+JSON.stringify(doc)+'\n'); child.emit('close',exitCode);
    });
    return child;
  };
}

test('legacy port text cannot turn a zero exit into verified editor readiness',async t=>{
  const opts=fixture(t), calls=[];
  const r=await launchEditor({...opts,spawn:childResult(calls,0,{},'OK launched PID 42 in session 1\nOK :1962 up\nOK :8765 up\n')});
  assert.equal(r.ok,false); assert.equal(r.uncertain,true); assert.equal(calls.length,1);
});
test('session-zero refusal cannot trigger a second scheduled launch',async t=>{
  const opts=fixture(t),calls=[];
  const r=await launchEditor({...opts,spawn:childResult(calls,7,{ok:false,launched:false,relay:false,error:'session 0 refused'})});
  assert.equal(r.ok,false); assert.equal(calls.length,1); assert.equal(r.retryAllowed,false);
});
test('approval comes from configured operator path, never the tool argument',async t=>{
  const opts=fixture(t),calls=[];
  const r=await launchEditor({...opts,approvalFile:'forged.json',env:{UEFN_EDITOR_LIFECYCLE_APPROVAL_FILE:'operator.json'},spawn:childResult(calls)});
  assert.equal(calls.length,1); const a=calls[0]; assert.equal(a[a.indexOf('-ApprovalFile')+1],'operator.json'); assert.equal(a.includes('forged.json'),false); assert.equal(r.ok,true);
});
test('wrapper never writes Epic preferences before gated child preflight',async t=>{
  const opts=fixture(t),calls=[],ini=join(opts.dir,'EditorPerProjectUserSettings.ini');
  const r=await launchEditor({...opts,epicIniPath:ini,spawn:childResult(calls,10,{ok:false,launched:false,error:'approval missing'})});
  assert.equal(r.ok,false);assert.equal(existsSync(ini),false);
});
test('healthy structured result and guarded default action preserve existing editor',async t=>{
  const opts=fixture(t),calls=[];
  const r=await launchEditor({...opts,spawn:childResult(calls,0,{alreadyOpen:true,launched:false})});
  assert.equal(r.ok,true);assert.equal(r.alreadyOpen,true);assert.equal(r.launched,false);
  assert.equal(calls[0][calls[0].indexOf('-Action')+1],'launch');
});
for (const [label,fields] of [
 ['different operation',{operationId:'wrong'}],['different project',{projectFile:'C:\\Elsewhere\\City.uefnproject'}],
 ['TCP without RPC',{relay:false}],['missing Verse',{verseWorkflow:false}],['session zero',{sessionId:0}],['unknown outcome',{uncertain:true}],
 ['project not opened',{projectOpenVerified:false}],['elevated replacement',{launchedElevated:true}],
 ['no process',{pid:null}],['reported failure',{ok:false}],
]) test(`rejects success with ${label}`,async t=>{
 const opts=fixture(t);const r=await launchEditor({...opts,spawn:childResult([],0,fields)});assert.equal(r.ok,false);
});
test('nonzero helper exit is not hidden by a success marker',async t=>{
 const opts=fixture(t);const r=await launchEditor({...opts,spawn:childResult([],1)});assert.equal(r.ok,false);
});
test('started evidence survives only on an exact non-ready launch receipt', async t => {
  const opts = fixture(t);
  const started = { ok: false, uncertain: true, status: 'outcome_unknown_do_not_retry',
    launchStartedVerified: true, launchedElevated: false, projectOpenVerified: false, relay: false, verseWorkflow: false };
  const good = await launchEditor({ ...opts, spawn: childResult([], 1, started) });
  assert.equal(good.launchStartedVerified, true);
  assert.equal(good.ok, false);
  assert.equal(good.retryAllowed, false);
  for (const fields of [
    { operationId: 'elsewhere' }, { pid: null }, { sessionId: 0 }, { alreadyOpen: true },
    { launched: false }, { closed: true }, { launchedElevated: true }, { projectOpenVerified: true },
    { launchStartedVerified: false },
  ]) {
    const bad = await launchEditor({ ...opts, spawn: childResult([], 1, { ...started, ...fields }) });
    assert.equal(bad.launchStartedVerified, false);
    assert.equal(bad.ok, false);
    assert.equal(bad.retryAllowed, false);
  }
});
test('unsupported skipRelay and invalid deadlines refuse before child launch',async t=>{
 for(const extra of [{skipRelay:true},{relayPort:0},{timeoutSec:Infinity},{timeoutSec:-1},{timeoutSec:0},{timeoutSec:36000}]){
 const opts=fixture(t);let calls=0;const r=await launchEditor({...opts,...extra,spawn:()=>{calls++;throw Error('unexpected')}});assert.equal(r.ok,false);assert.equal(calls,0);
 }
});
test('legacy killOnly becomes one approved normal-close action',async t=>{
 const opts=fixture(t),calls=[];const r=await launchEditor({...opts,killOnly:true,spawn:childResult(calls,0,{action:'close',launched:false,closed:true,pid:null,relay:false,verseWorkflow:false})});
 assert.equal(r.ok,true);assert.equal(r.closed,true);assert.equal(r.launched,false);assert.equal(calls[0][calls[0].indexOf('-Action')+1],'close');assert.equal(calls[0].includes('-KillOnly'),false);
});
test('duplicate markers cannot mask an uncertain earlier outcome',async t=>{
 const opts=fixture(t);const r=await launchEditor({...opts,spawn:childResult([],0,{},'UEFN_LIFECYCLE_RESULT={}\nUEFN_LIFECYCLE_RESULT={}\n')});assert.equal(r.ok,false);assert.equal(r.uncertain,true);
});
for(const fields of [
 {launched:false,closed:false,alreadyOpen:true},
 {launched:true,closed:false,alreadyOpen:false},
 {launched:true,closed:true,alreadyOpen:true},
])test('contradictory relaunch outcome is unknown '+JSON.stringify(fields),async t=>{
 const opts=fixture(t);const r=await launchEditor({...opts,action:'relaunch',spawn:childResult([],0,{action:'relaunch',...fields})});assert.equal(r.ok,false);assert.equal(r.uncertain,true);
});
test('launch cannot report a closed editor as success',async t=>{
 const opts=fixture(t);const r=await launchEditor({...opts,spawn:childResult([],0,{closed:true})});assert.equal(r.ok,false);assert.equal(r.uncertain,true);
});
