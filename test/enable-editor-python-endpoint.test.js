import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {verifyLifecycleEndpoint} from '../src/enable-editor-python.js';

const processIdentity={pid:88,startTimeUtcTicks:'639306297050000000',exe:'C:\\UEFN.exe',sessionId:4,commandLine:'UEFN.exe City.uefnproject'};
const proof={process:processIdentity},url='http://127.0.0.1:8010/mcp';
const secret='PRIVATE credential=C:\\private\\source token=do-not-emit';
const prefix='Could not revalidate exact Epic listener owner: ';
const stageOutput=stage=>JSON.stringify({schema:'uefn-epic-listener/v1',ok:false,stage});
function adapter(read,{timeoutMs=15000,throws=false}={}) {
 const calls=[];
 const run=()=>verifyLifecycleEndpoint(proof,url,timeoutMs,{platform:'win32',spawnSyncFn:(...args)=>{
  calls.push(args);if(throws)throw read;return read;
 }});
 return {run,calls};
}
function diagnostic(read,options) {
 const {run,calls}=adapter(read,options);let value;
 assert.throws(run,error=>{
  assert.ok(error.message.startsWith(prefix));
  assert.ok(error.message.length<256);
  assert.ok(!error.message.includes(secret));
  value=JSON.parse(error.message.slice(prefix.length));
  assert.deepEqual(Object.keys(value),['category','stage','exitCode','signal']);
  return true;
 });
 assert.equal(calls.length,1,'no subprocess retry');
 return value;
}

for(const [code,category] of [['ETIMEDOUT','timeout'],['ENOBUFS','output_limit'],['ENOENT','spawn'],['EACCES','spawn'],[secret,'spawn']]){
 test(`subprocess ${code===secret?'unknown error':code} preserves safe category before nonzero status`,()=>{
  assert.deepEqual(diagnostic({error:{code,message:secret,path:secret,spawnargs:[secret]},status:1,signal:'SIGTERM',stdout:stageOutput('cim'),stderr:secret}),
   {category,stage:'cim',exitCode:1,signal:'SIGTERM'});
 });
 test(`thrown spawn ${code===secret?'unknown error':code} is bounded and redacted`,()=>{
  assert.deepEqual(diagnostic(Object.assign(Error(secret),{code}),{throws:true}),
   {category,stage:'unknown',exitCode:null,signal:null});
 });
}
test('error code takes precedence over output overflow and nonzero status',()=>{
 for(const [code,category] of [['ETIMEDOUT','timeout'],['ENOBUFS','output_limit'],['ENOENT','spawn']]){
  assert.equal(diagnostic({error:{code},status:1,stdout:secret.repeat(5000),stderr:secret}).category,category);
 }
});
for(const error of [null,undefined,secret])test('non-Error spawn exception stays redacted '+typeof error,()=>{
 assert.deepEqual(diagnostic(error,{throws:true}),{category:'spawn',stage:'unknown',exitCode:null,signal:null});
});
for(const stage of ['unknown','process','cim','listener','refresh','ownership','serialize'])test(`nonzero preserves only fixed stage ${stage}`,()=>{
 assert.deepEqual(diagnostic({status:7,signal:null,stdout:stageOutput(stage),stderr:secret}),
  {category:'nonzero_exit',stage,exitCode:7,signal:null});
});
for(const stdout of ['',secret,'{',stageOutput(secret),stageOutput('cim')+'\n'+secret,
 JSON.stringify({schema:'uefn-epic-listener/v1',ok:false,stage:'cim',error:secret}),
 JSON.stringify({schema:'other',ok:false,stage:'cim'}),
 JSON.stringify({schema:'uefn-epic-listener/v1',ok:true,stage:'cim'}),
 ' '.repeat(513)+stageOutput('cim'),JSON.stringify(processIdentity)])test('nonzero rejects untrusted or oversized stage output '+JSON.stringify(stdout).slice(0,40),()=>{
 assert.deepEqual(diagnostic({status:1,signal:secret,stdout,stderr:secret}),
  {category:'nonzero_exit',stage:'unknown',exitCode:1,signal:null});
});
for(const status of [null,undefined,secret,NaN,Infinity,1.5,2**40])test(`invalid child exit ${String(status).slice(0,20)} is never echoed`,()=>{
 assert.deepEqual(diagnostic({status,signal:secret,stdout:'',stderr:secret}),
  {category:'nonzero_exit',stage:'unknown',exitCode:null,signal:null});
});
test('killed process preserves only an allowlisted signal',()=>{
 assert.deepEqual(diagnostic({status:null,signal:'SIGKILL',stdout:''}),
  {category:'nonzero_exit',stage:'unknown',exitCode:null,signal:'SIGKILL'});
});
for(const stdout of [secret,'{',null,undefined,'null','[]','{}','true',JSON.stringify({...processIdentity,exe:null})])test('malformed success output refuses without raw parse error '+String(stdout).slice(0,30),()=>{
 assert.deepEqual(diagnostic({status:0,stdout,stderr:secret}),
  {category:'invalid_output',stage:'unknown',exitCode:0,signal:null});
});
test('oversized successful output refuses within the original buffer bound',()=>{
 assert.equal(diagnostic({status:0,stdout:' '.repeat(65537)}).category,'output_limit');
});
test('matching identity and case-insensitive executable still pass',()=>{
 for(const exe of [processIdentity.exe,processIdentity.exe.toUpperCase()])assert.equal(adapter({status:0,stdout:JSON.stringify({...processIdentity,exe})}).run(),true);
});
for(const key of Object.keys(processIdentity))test('exact identity mismatch still refuses '+key,()=>{
 const changed={...processIdentity,[key]:typeof processIdentity[key]==='number'?processIdentity[key]+1:processIdentity[key]+'1'};
 assert.equal(adapter({status:0,stdout:JSON.stringify(changed)}).run(),false);
});
test('Windows and exact identity preconditions remain before spawn',()=>{
 let calls=0;const spawnSyncFn=()=>{calls++;};
 assert.throws(()=>verifyLifecycleEndpoint(proof,url,15000,{platform:'linux',spawnSyncFn}),/requires Windows/);
 assert.throws(()=>verifyLifecycleEndpoint({process:{...processIdentity,pid:0}},url,15000,{platform:'win32',spawnSyncFn}),/Missing exact/);
 assert.equal(calls,0);
});
for(const [timeoutMs,expected] of [[15000,10000],[125,125],[1,1]])test(`child deadline remains ${expected} ms`,()=>{
 const {run,calls}=adapter({status:0,stdout:JSON.stringify(processIdentity)},{timeoutMs});assert.equal(run(),true);
 const [exe,args,options]=calls[0];assert.equal(exe,'powershell.exe');
 assert.deepEqual(args.slice(0,3),['-NoProfile','-NonInteractive','-EncodedCommand']);
 assert.deepEqual(options,{encoding:'utf8',timeout:expected,maxBuffer:65536,windowsHide:true});
});

// Execute the actual generated query with every process/CIM/listener command
// shadowed by inert functions. This is not native Windows lifecycle evidence.
const pwsh=process.platform==='win32'?'powershell.exe':'pwsh';
const hasPowerShell=!spawnSync(pwsh,['-NoProfile','-NonInteractive','-Command','exit 0'],{timeout:10000}).error;
const mocks=`
function Get-Process { param($Id,$ErrorAction)
 if($Id -ne 88){throw 'binding mismatch'}
 if($env:FIXTURE_CASE -eq 'process'){throw 'PRIVATE process failure'}
 $p=[pscustomobject]@{Id=88;StartTime=[datetime]::new(639306297050000000,[DateTimeKind]::Utc);SessionId=4;HasExited=($env:FIXTURE_CASE -eq 'exited')}
 $p|Add-Member ScriptMethod Refresh {if($env:FIXTURE_CASE -eq 'refresh'){throw 'PRIVATE refresh failure'}}
 return $p
}
function Get-CimInstance { param($ClassName,$Filter,$OperationTimeoutSec,$ErrorAction)
 if($ClassName -ne 'Win32_Process' -or $Filter -ne 'ProcessId = 88' -or $OperationTimeoutSec -ne 2){throw 'binding mismatch'}
 if($env:FIXTURE_CASE -eq 'cim'){throw 'PRIVATE CIM failure'}
 if($env:FIXTURE_CASE -eq 'no-cim'){return}
 [pscustomobject]@{ExecutablePath='C:\\UEFN.exe';CommandLine='UEFN.exe City.uefnproject'}
}
function Get-NetTCPConnection { param($State,$LocalPort,$ErrorAction)
 if($State -ne 'Listen' -or $LocalPort -ne 8010){throw 'binding mismatch'}
 if($env:FIXTURE_CASE -eq 'listener'){throw 'PRIVATE listener failure'}
 if($env:FIXTURE_CASE -eq 'empty'){return}
 [pscustomobject]@{OwningProcess=88}
 if($env:FIXTURE_CASE -eq 'foreign'){[pscustomobject]@{OwningProcess=42}}
}
function ConvertTo-Json { param([Parameter(ValueFromPipeline)]$InputObject,[switch]$Compress)
 process {
  if($env:FIXTURE_CASE -eq 'serialize'){throw 'PRIVATE serialization failure'}
  Microsoft.PowerShell.Utility\\ConvertTo-Json -InputObject $InputObject -Compress:$Compress
 }
}
`;
for(const mode of ['match','process','cim','listener','refresh','serialize','empty','foreign','exited','no-cim'])test(`generated PowerShell emits bounded stage receipt: ${mode}`,{skip:!hasPowerShell},()=>{
 const capture=adapter({status:0,stdout:JSON.stringify(processIdentity)});capture.run();
 const script=Buffer.from(capture.calls[0][1].at(-1),'base64').toString('utf16le');
 const read=spawnSync(pwsh,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(mocks+'\n'+script,'utf16le').toString('base64')],
  {encoding:'utf8',timeout:10000,maxBuffer:65536,env:{...process.env,FIXTURE_CASE:mode}});
 assert.equal(read.error,undefined);assert.equal(read.stderr,'');
 if(mode==='match'){
  assert.equal(read.status,0);assert.deepEqual(JSON.parse(read.stdout),processIdentity);assert.equal(adapter(read).run(),true);
 }else{
  assert.equal(read.status,1);assert.ok(Buffer.byteLength(read.stdout)<=512);assert.ok(!read.stdout.includes('PRIVATE'));
  const stage=['empty','foreign','exited','no-cim'].includes(mode)?'ownership':mode;
  assert.deepEqual(JSON.parse(read.stdout),{schema:'uefn-epic-listener/v1',ok:false,stage});
  assert.deepEqual(diagnostic(read),{category:'nonzero_exit',stage,exitCode:1,signal:null});
 }
});
