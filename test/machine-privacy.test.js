import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMachinePrivacy, windowsAutostart, MAX_PAUSE_MS } from '../src/machine-privacy.js';
import { PlaytestHostedClient } from '../src/playtest-hosted.js';
import { presenceTick } from '../src/machine-presence.js';

const time = 1_800_000_000_000;
const a = 'org_aaaaaaaaaaaaaaaa', b = 'org_bbbbbbbbbbbbbbbb';
const scope = { endpoint:'https://fixture.invalid/mcp', machineId:'fixture-pc', credentialKey:'one' };
const identity = { account_uid:'discord:42', machine_id:scope.machineId };
const id = n => '1942bf3f-5ac1-49bd-b2a0-'+String(n).padStart(12,'0');
const row = (org_id,n,patch,requested_at=time+n) => ({
  org_id, ok:true, privacy_request:{request_id:id(n),requested_at,...patch},
});
const response = (...studios) => ({privacy_identity:identity,studios});
function fixture(t){
  const root=mkdtempSync(join(tmpdir(),'machine-privacy-test-'));
  t.after(()=>rmSync(root,{force:true,recursive:true}));
  let startup=true;
  let at=time;
  const registry=[];
  const dir=join(root,'policy');
  const autostart=async desired=>{
    if(desired!==undefined){ registry.push(desired); startup=desired; }
    return startup;
  };
  const open=options=>createMachinePrivacy({dir,platform:'win32',env:{},now:()=>at,autostart,...options});
  return {open,registry,dir,advance:ms=>at+=ms};
}

test('authenticated PC-wide latest policy has an exact acknowledgement and survives restarts',async t=>{
  const {open,registry,dir,advance}=fixture(t);
  const p=open();
  assert.deepEqual(await p.prepare(scope),{privacy:{autostart:true,remote_commands:true,stills:true,paused_until:null,revision:0},privacy_acks:[]});
  const earlier=row(a,1,{stills:false});
  const latest=row(b,2,{remote_commands:false,autostart:false,paused_until:time+3600_000});
  await p.accept(response(latest,earlier),scope);
  assert.deepEqual(registry,[false]);
  const observed=await p.prepare(scope);
  assert.deepEqual(observed,{privacy:{autostart:false,remote_commands:false,stills:true,paused_until:time+3600_000,revision:1},
    privacy_acks:[{org_id:a,request_id:id(1),outcome:'superseded'},{org_id:b,request_id:id(2),outcome:'applied'}]});
  assert.equal(p.allowed('remote_commands'),false);
  assert.equal(p.allowed('stills'),false);
  assert.doesNotMatch(readFileSync(join(dir,readdirSync(dir)[0]),'utf8'),/discord:42|fixture-pc|fixture.invalid/);
  const restart=open();
  const rotated={...scope,credentialKey:'two'};
  assert.equal((await restart.prepare(rotated)).privacy.remote_commands,false);
  assert.equal((await restart.prepare(rotated)).privacy_acks.length,0);
  assert.equal(restart.allowed('stills'),false);
  await restart.accept(response(earlier,latest),rotated);
  assert.deepEqual(await restart.prepare(rotated),observed);
  assert.deepEqual(registry,[false]);
  advance(3600_001);
  assert.equal(restart.allowed('stills'),true);
  assert.equal(restart.allowed('remote_commands'),false);
});

test('foreign identity, ineligible rows and bad pause cannot touch local preference or HKCU',async t=>{
  const {open,registry}=fixture(t);
  const p=open();
  await p.prepare(scope);
  const off=row(a,1,{autostart:false});
  await p.accept({...response(off),privacy_identity:{...identity,machine_id:'unrelated'}},scope);
  assert.deepEqual(registry,[]);
  assert.equal(p.allowed('remote_commands'),false);
  const other={...scope,credentialKey:'another'};
  await p.prepare(other);
  await p.accept(response({...off,ok:false},row(b,2,{paused_until:time+MAX_PAUSE_MS+1})),other);
  assert.deepEqual(registry,[]);
  assert.deepEqual((await p.prepare(other)).privacy_acks,[]);
});

test('HKCU failure and explicit environment override report failure without approving the preference',async t=>{
  const {open}=fixture(t);
  const p=open({env:{UEFN_MACHINE_STILLS:'0'},autostart:async desired=>{
    if(desired!==undefined) throw Error('mock without access');
    return true;
  }});
  await p.prepare(scope);
  await p.accept(response(row(a,1,{autostart:false})),scope);
  assert.deepEqual((await p.prepare(scope)).privacy_acks,[{org_id:a,request_id:id(1),outcome:'failed'}]);
  assert.equal((await p.prepare(scope)).privacy.autostart,true);
  await p.accept(response(row(b,2,{stills:true})),scope);
  assert.equal((await p.prepare(scope)).privacy_acks.at(-1).outcome,'failed');
  assert.equal(p.allowed('stills'),false);
});

test('Windows helper writes only the per-user Run entry, verifies the registered value and never restarts a process',async()=>{
  const scripts=[];
  const registry=windowsAutostart({env:{},entry:'fixture entry',run:async(exe,argv,options)=>{
    assert.match(exe,/System32.*WindowsPowerShell.*powershell\.exe$/);
    assert.equal(options.windowsHide,true);
    scripts.push(Buffer.from(argv.at(-1),'base64').toString('utf16le'));
    return {stdout:scripts.length===2?'on':'off'};
  }});
  assert.equal(await registry(),false);
  assert.equal(await registry(true),true);
  assert.equal(await registry(false),false);
  assert.doesNotMatch(scripts.join(' '), /LocalMachine|Start-Process|schtasks/i);
  assert.match(scripts[1],/GetValue\(\$runName\) -ceq \$cmd/);
  assert.match(scripts[2],/AutostartOff/);
});

function transport(handler, calls){
  return new PlaytestHostedClient({url:scope.endpoint,auth:async()=>({ok:true,token:'privacy-fixture-secret'}),
    fetchImpl:async(url,opts)=>{
      assert.equal(String(url),scope.endpoint);
      const rpc=JSON.parse(opts.body);
      if(rpc.method==='notifications/initialized') return new Response(null,{status:202});
      if(rpc.method==='initialize') return Response.json({jsonrpc:'2.0',id:rpc.id,result:{}});
      assert.equal(rpc.params.name,'studio_machine_checkin_all');
      calls.push(rpc.params.arguments);
      return Response.json({jsonrpc:'2.0',id:rpc.id,...handler(calls.length,rpc.params.arguments)});
    }});
}

test('an owner pause applies before normal command/still dispatch and only uses the signed heartbeat',async t=>{
  const {open}=fixture(t);
  const calls=[];
  const hosted=transport(n=>({result:{structuredContent:n===1?response(row(a,1,{paused_until:time+3600_000})):response()}}),calls);
  const relay={state:'running',org_id:a,project_id:'test_project'};
  let launched=0, still=0;
  const options={hosted,signedIn:async()=>true,env:{},machineId:scope.machineId,privacy:open(),lastRelay:relay,
    checkUefn:async()=>true,superviseRelay:async()=>relay,takeLaunches:()=>{launched++;},scheduleStill:()=>{still++;}};
  assert.equal((await presenceTick(options)).state,'ok');
  assert.equal((await presenceTick(options)).state,'ok');
  assert.equal(launched,0);
  assert.equal(still,0);
  assert.equal(calls.length,2);
  assert.equal(calls[1].privacy.paused_until,time+3600_000);
  assert.deepEqual(calls[1].privacy_acks,[{org_id:a,request_id:id(1),outcome:'applied'}]);
});

test('strict legacy privacy rejection preserves existing notice check-in and stops probing for five minutes',async t=>{
  const {open}=fixture(t);
  const calls=[];
  const hosted=transport((_,args)=>args.privacy?{error:{code:-32602,message:'Unexpected property privacy'}}:
    {result:{structuredContent:{studios:[]}}},calls);
  const notifications={prepare:()=>[],accept:()=>{}};
  const privacy=open();
  const args={machine_id:scope.machineId};
  await hosted.checkInMachine(args,{privacy,notifications});
  await hosted.checkInMachine(args,{privacy,notifications});
  assert.equal(calls.length,3);
  assert.deepEqual(calls.map(value=>Boolean(value.privacy)),[true,false,false]);
  assert.ok(calls.every(value=>Array.isArray(value.notice_acks)));
  assert.equal(await open({platform:'linux'}).prepare(scope),undefined);
});

test('tray owner action is scoped, blocks a pending restriction, and commits on the current check-in',async t=>{
  const {open}=fixture(t);
  let current, incoming;
  const tray={clear(){current=undefined;},publish(value){current=value;},request(scope){if(incoming?.scope===scope) return incoming;}};
  const p=open({tray});
  await p.prepare(scope);
  await p.accept(response(),scope);
  assert.match(current.scope,/^[a-f0-9]{64}$/);
  incoming={scope:'foreign',request_id:id(3),patch:{stills:false}};
  assert.equal(p.allowed('stills'),true);
  incoming.scope=current.scope;
  assert.equal(p.allowed('stills'),false);
  assert.equal((await p.prepare(scope)).privacy.stills,false);
  assert.equal(current.trayOutcome,'applied');
});

test('failed tray startup write reports failure even when the previous read was on',async t=>{
  const {open}=fixture(t);
  let current, incoming;
  const tray={clear(){current=undefined;},publish(value){current=value;},request(){return incoming;}};
  const p=open({tray,autostart:async desired=>{
    if (desired!==undefined) throw Error('registry unavailable');
    return true;
  }});
  await p.prepare(scope);
  await p.accept(response(),scope);
  incoming={scope:current.scope, request_id:id(4), patch:{autostart:true}};
  await p.prepare(scope);
  assert.equal(current.trayRequest,id(4));
  assert.equal(current.trayOutcome,'failed');
  assert.equal(current.privacy.autostart,true);
});

test('Desktop startup status uses the app command and never enables without a target',async()=>{
  const scripts=[];
  const run=async(_exe,args)=>{
    scripts.push(Buffer.from(args.at(-1),'base64').toString('utf16le'));
    return {stdout:'off'};
  };
  const missing=windowsAutostart({env:{UEFN_MACHINE_TRAY:'app'},run});
  assert.equal(await missing(),false);
  await assert.rejects(missing(true),/desktop_autostart_target_unavailable/);
  assert.deepEqual(scripts,[]);
  const desktop=windowsAutostart({env:{UEFN_DESKTOP_APP_EXE:'C:\\Apps\\UEFNMCP.exe'},run});
  assert.equal(await desktop(),false);
  assert.match(scripts[0], /GetValue\(\$runName\) -ceq \$cmd/);
  assert.match(scripts[0], /StartupApproved/);
  assert.doesNotMatch(scripts[0], /SetValue/);
  await assert.rejects(desktop(true),/autostart_unverified/);
  assert.ok(scripts[1].indexOf('StartupApproved') < scripts[1].indexOf('SetValue'));
});

test('known corrupt persisted settings fail closed instead of resetting commands and stills to on',async t=>{
  const {open,dir}=fixture(t);
  const p=open();
  await p.prepare(scope);
  await p.accept(response(row(a,1,{stills:false})),scope);
  const path=join(dir,readdirSync(dir)[0]);
  writeFileSync(path,'{broken');
  const restart=open();
  assert.equal((await restart.prepare(scope)).privacy.remote_commands,false);
  await restart.accept(response(),scope);
  assert.equal(restart.allowed('remote_commands'),false);
  assert.equal(restart.allowed('stills'),false);
  assert.deepEqual((await restart.prepare(scope)).privacy_acks,[]);
});

test('the desktop app hosts the tray files and owns the sign-in entry', async () => {
  const { startPrivacyTray } = await import('../src/machine-privacy.js');
  const { mkdtempSync, readFileSync: read, writeFileSync: write, existsSync: exists } = await import('node:fs');
  const { tmpdir: tmp } = await import('node:os');
  const { join: joinPath } = await import('node:path');
  const dir = mkdtempSync(joinPath(tmp(), 'tray-app-'));
  let launched = 0;
  const tray = startPrivacyTray({ dir, env: { UEFN_MACHINE_TRAY: 'app' }, platform: 'win32', launch: () => { launched++; return { on() {}, unref() {}, kill() {} }; } });
  assert.equal(launched, 0);
  tray.publish({ scope: 's', privacy: { autostart: true }, trayRequest: undefined });
  tray.status('ok', 2);
  const state = JSON.parse(read(joinPath(dir, `tray-${process.pid}.json`), 'utf8'));
  assert.equal(state.status, 'ok');
  assert.equal(state.studios, 2);
  write(joinPath(dir, `tray-${process.pid}.request.json`), JSON.stringify({ scope: 's', request_id: 'r', patch: { stills: false } }));
  assert.deepEqual(tray.request('s').patch, { stills: false });
  tray.stop();
  assert.equal(exists(joinPath(dir, `tray-${process.pid}.json`)), false);

  let entry = '';
  const registry = windowsAutostart({ env: { UEFN_DESKTOP_APP_EXE: 'C:\\Apps\\UEFNMCP\\uefnmcp.exe' }, run: async (exe, argv) => {
    const script = Buffer.from(argv.at(-1), 'base64').toString('utf16le');
    const encoded = /FromBase64String\('([^']+)'\)/.exec(script)?.[1];
    if (encoded) entry = Buffer.from(encoded, 'base64').toString('utf8');
    return { stdout: 'on' };
  } });
  await registry(true);
  assert.equal(entry, '"C:\\Apps\\UEFNMCP\\uefnmcp.exe" --hidden');
});

test('starting the desktop app preserves existing sign-in choices without touching the Registry', async t => {
  const on = fixture(t);
  await on.open({ env: { UEFN_DESKTOP_APP_EXE: 'C:\\Apps\\uefnmcp.exe' } }).prepare(scope);
  assert.deepEqual(on.registry, []);
  const plain = fixture(t);
  await plain.open().prepare(scope);
  assert.deepEqual(plain.registry, []);
  const off = fixture(t);
  let asked = 0;
  await off.open({ env: { UEFN_DESKTOP_APP_EXE: 'C:\\Apps\\uefnmcp.exe' }, autostart: async desired => { if (desired !== undefined) asked++; return false; } }).prepare(scope);
  assert.equal(asked, 0);
});

test('inventory withdrawal is explicit and an older signed endpoint retries once without the unknown field', async t => {
  const {open}=fixture(t);
  const calls=[];
  let probes=0;
  const args={machine_id:scope.machineId};
  const hosted=transport((_, fields)=>Object.hasOwn(fields,'capabilities')
    ? {error:{code:-32602,message:'Unexpected property capabilities'}}
    : {result:{structuredContent:response()}}, calls);
  const capabilityReport=()=>{ probes++; return ['uefn','lore']; };
  await hosted.checkInMachine(args,{privacy:open(),capabilityReport});
  await hosted.checkInMachine(args,{privacy:open(),capabilityReport});
  assert.equal(probes,1);
  assert.deepEqual(calls.map(call=>call.capabilities),[['uefn','lore'],undefined,undefined]);
  assert.ok(calls.every(call=>call.machine_id===scope.machineId));

  const sent=[];
  const supported=transport(()=>({result:{structuredContent:response()}}),sent);
  const privacy=open();
  await supported.checkInMachine(args,{privacy,capabilityReport:()=>[]});
  await supported.checkInMachine(args,{privacy,capabilityReport:()=>{ throw Error('probe unavailable'); }});
  assert.deepEqual(sent.map(call=>call.capabilities),[[],undefined]);

  const denied=[];
  const unavailable=transport(()=>({error:{code:-32000,message:'capabilities are temporarily unavailable'}}),denied);
  await assert.rejects(unavailable.checkInMachine(args,{privacy,capabilityReport}));
  assert.equal(denied.length,1);
});
