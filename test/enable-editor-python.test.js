import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {enableEditorPython,verifyLifecycleEndpoint} from '../src/enable-editor-python.js';
const id='49c583e7-3de3-493d-96d4-28f4bdc6c56b',op='4a3ca69e-7c4b-45d2-9c54-c2d9ed53d0f3';
function fixture(t, changes={}) {
 const dir=mkdtempSync(join(tmpdir(),'enable-python-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const now=Date.now(), approval={schema:'uefn-editor-lifecycle-approval/v1',approvalId:id,authority:'owner',approvedBy:'operator',reference:'owner-request',action:'launch',issuedAt:new Date(now-1000).toISOString(),expiresAt:new Date(now+300000).toISOString(),...changes};
 const approvalFile=join(dir,'intent.json');writeFileSync(approvalFile,JSON.stringify(approval));writeFileSync(join(dir,id),JSON.stringify({approvalId:id,operationId:op,state:'consumed_outcome_not_yet_known'}));
 writeFileSync(join(dir,id+'.launched'),JSON.stringify({operationId:op,url:'http://127.0.0.1:8010/mcp',process:{pid:88,startTimeUtcTicks:'888',exe:'C:\\UEFN.exe',sessionId:4,commandLine:'UEFN.exe City.uefnproject'}}));
 return {approvalFile,operationId:op,url:'http://127.0.0.1:8010/mcp',timeoutMs:1500,verifyEndpoint:()=>true,dir};
}
function transport(calls,{tools,describe,reply,missingMeta=false,enableError=false,throwEnable=false,malformed=null,returnValue=true,readinessReply={returnValue:false},readinessError=false,throwReadiness=false,readinessMalformed=null,onReadiness=()=>{}}={}) {
 return async (url,opts)=>{
  const body=JSON.parse(opts.body);calls.push(body);
  let result={};
  const readiness=body.params?.arguments?.tool_name==='IsPythonReadyForMainProject';
  if(body.method==='initialize')result={protocolVersion:'2025-03-26',capabilities:{},serverInfo:{name:'test',version:'0'}};
  if(body.method==='tools/list')result={tools:missingMeta?[]:[{name:'describe_toolset'},{name:'call_tool'}]};
  if(body.method==='tools/call' && body.params.name==='describe_toolset')result={content:[{type:'text',text:JSON.stringify(describe??{toolset_name:'ValkyrieToolset.ValkyriePythonToolset',tools:tools??[{name:'EnablePythonInUEFN',inputSchema:{type:'object',properties:{},required:[]}}]})}]};
  if(body.method==='tools/call' && body.params.name==='call_tool'){
   if(readiness){
    await onReadiness();
    if(throwReadiness)throw Error('readiness unavailable');
    result={isError:readinessError,content:[{type:'text',text:JSON.stringify(readinessReply)}]};
   }else{
    if(throwEnable)throw Error('lost after dispatch');
    result={isError:enableError,content:[{type:'text',text:JSON.stringify(reply!==undefined?reply:malformed==='missingReturn'?{}:{returnValue:enableError?false:returnValue})}]};
   }
  }
  const fault=readiness?readinessMalformed:malformed;
  const rpc={jsonrpc:'2.0',id:(fault==='wrongId' && body.params?.name==='call_tool')?999:body.id,result};
  const payload=fault==='duplicateId' && body.params?.name==='call_tool'?[rpc,{...rpc,error:{code:-32000,message:'conflicting response'}}]:rpc;
  return new Response(JSON.stringify(payload),{status:(fault==='httpFailure' && body.params?.name==='call_tool')?503:200,headers:{'content-type':'application/json'}});
 };
}
const toolCalls=calls=>calls.filter(x=>x.method==='tools/call'&&x.params.name==='call_tool');
const mutations=calls=>toolCalls(calls).filter(x=>['EnablePythonForMainProject','EnablePythonInUEFN'].includes(x.params.arguments.tool_name));
const readinessCalls=calls=>toolCalls(calls).filter(x=>x.params.arguments.tool_name==='IsPythonReadyForMainProject');
test('one discovered exact no-argument enable under consumed intent; no readiness claim',async t=>{
 const o=fixture(t),calls=[];const r=await enableEditorPython({...o,fetchImpl:transport(calls)});
 assert.equal(r.ok,true);assert.equal(r.attempted,true);assert.equal(r.relayVerified,false);assert.equal(mutations(calls).length,1);
 assert.deepEqual(mutations(calls)[0].params.arguments,{toolset_name:'ValkyrieToolset.ValkyriePythonToolset',tool_name:'EnablePythonInUEFN',arguments:{}});
 assert.equal(existsSync(join(o.dir,id+'.python-enable')),true);
});
test('consumed enable attempt cannot execute twice',async t=>{
 const o=fixture(t),calls=[];await enableEditorPython({...o,fetchImpl:transport(calls)});const r=await enableEditorPython({...o,fetchImpl:transport(calls)});
 assert.equal(r.ok,false);assert.equal(mutations(calls).length,1);
});
for(const changes of [{expiresAt:'2000-01-01T00:00:00Z'},{action:'close'},{authority:'worker'},{approvalId:'../escape'}])test('invalid approval rejects before network '+JSON.stringify(changes),async t=>{
 const o=fixture(t,changes),calls=[];const r=await enableEditorPython({...o,fetchImpl:transport(calls)});assert.equal(r.ok,false);assert.equal(calls.length,0);
});
for(const config of [{missingMeta:true},{tools:[]},{tools:[{name:'EnablePythonInUEFN',inputSchema:{type:'object',required:['unknown']}}]},{tools:[{name:'EnablePythonInUEFN'}]}])test('unqualified discovery cannot activate Python '+JSON.stringify(config),async t=>{
 const o=fixture(t),calls=[];const r=await enableEditorPython({...o,fetchImpl:transport(calls,config)});assert.equal(r.ok,false);assert.equal(r.attempted,false);assert.equal(mutations(calls).length,0);
});
test('wrong operation and nonloopback endpoint reject before network',async t=>{
 for(const change of [{operationId:'wrong'},{url:'https://example.com/mcp'}]){const o=fixture(t),calls=[];const r=await enableEditorPython({...o,...change,fetchImpl:transport(calls)});assert.equal(r.ok,false);assert.equal(calls.length,0);}
});
test('lost enable response is unknown and never retried',async t=>{
 const o=fixture(t),calls=[];const r=await enableEditorPython({...o,fetchImpl:transport(calls,{throwEnable:true})});assert.equal(r.ok,false);assert.equal(r.uncertain,true);assert.equal(mutations(calls).length,1);assert.equal(existsSync(join(o.dir,id+'.python-enable')),true);
});
test('Epic isError is not activation success',async t=>{
 const o=fixture(t),calls=[];const r=await enableEditorPython({...o,fetchImpl:transport(calls,{enableError:true})});assert.equal(r.ok,false);assert.equal(r.attempted,true);assert.equal(mutations(calls).length,1);
});

test('endpoint ownership drift during discovery refuses before activation',async t=>{
 const o=fixture(t),calls=[];const r=await enableEditorPython({...o,verifyEndpoint:()=>false,fetchImpl:transport(calls)});assert.equal(r.ok,false);assert.equal(r.attempted,false);assert.equal(mutations(calls).length,0);
});
for(const malformed of ['wrongId','missingReturn','httpFailure','duplicateId'])test('malformed Epic response stays unknown '+malformed,async t=>{
 const o=fixture(t),calls=[];const r=await enableEditorPython({...o,fetchImpl:transport(calls,{malformed})});assert.equal(r.ok,false);assert.equal(r.uncertain,true);assert.equal(mutations(calls).length,1);
});
for(const returnValue of [null,'true',{},[],1,false])test('non-true activation result stays unknown '+JSON.stringify(returnValue),async t=>{
 const o=fixture(t),calls=[];const r=await enableEditorPython({...o,fetchImpl:transport(calls,{returnValue})});assert.equal(r.ok,false);assert.equal(r.attempted,true);assert.equal(r.uncertain,true);assert.equal(mutations(calls).length,1);
});
for(const approvalFile of ['//server/share/intent.json','\\\\server\\share\\intent.json','\\\\?\\C:\\intent.json','\\\\.\\pipe\\intent'])test('network or device intent refused before filesystem discovery '+approvalFile,async()=>{
 const calls=[];const r=await enableEditorPython({approvalFile,operationId:op,fetchImpl:transport(calls)});assert.equal(r.ok,false);assert.match(r.error,/ordinary local path/);assert.equal(calls.length,0);
});
for(const inputSchema of [{type:'object',minProperties:1},{type:'object',required:[],not:{}},{type:'object',required:[],dependentRequired:{x:['y']}},{type:'object',required:[],allOf:[]}])test('schema that does not qualify empty arguments never dispatches '+JSON.stringify(inputSchema),async t=>{
 const o=fixture(t),calls=[];const r=await enableEditorPython({...o,fetchImpl:transport(calls,{tools:[{name:'EnablePythonInUEFN',inputSchema}]})});assert.equal(r.ok,false);assert.equal(r.attempted,false);assert.equal(mutations(calls).length,0);
});
for(const inputSchema of [false,null,0,''])test('explicit invalid schema cannot fall back to empty parameters '+JSON.stringify(inputSchema),async t=>{
 const o=fixture(t),calls=[];const r=await enableEditorPython({...o,fetchImpl:transport(calls,{tools:[{name:'EnablePythonInUEFN',inputSchema,parameters:[]}]})});assert.equal(r.ok,false);assert.equal(r.attempted,false);assert.equal(mutations(calls).length,0);
});

// UEFN 43.10 describe_toolset, verbatim shape captured read-only on a dev machine 2026-11-17 (BMON-1293).
const UEFN_4310={name:'ValkyrieToolset.ValkyriePythonToolset',version:'1.0',description:'Enables Python for the main UEFN project.',tools:[
 {name:'ValkyrieToolset.ValkyriePythonToolset.IsPythonReadyForMainProject',inputSchema:{type:'object'},outputSchema:{type:'object',properties:{returnValue:{type:'boolean'}},required:['returnValue']},annotations:{accessMode:'execute'}},
 {description:'Enables the main UEFN project Python setting.',name:'ValkyrieToolset.ValkyriePythonToolset.EnablePythonForMainProject',inputSchema:{type:'object'},annotations:{accessMode:'execute'}}]};
for(const [category,child] of [
 ['timeout',{error:{code:'ETIMEDOUT'},status:null,signal:'SIGTERM'}],
 ['output_limit',{error:{code:'ENOBUFS'},status:1}],
 ['spawn',{error:{code:'ENOENT'},status:null}],
 ['nonzero_exit',{status:1,stdout:JSON.stringify({schema:'uefn-epic-listener/v1',ok:false,stage:'cim'})}],
 ['nonzero_exit',{status:1,stdout:'PRIVATE invalid child output'}],
 ['invalid_output',{status:0,stdout:'PRIVATE invalid child output'}],
])for(const phase of ['before-readiness','after-ready','after-not-ready'])test(`endpoint diagnostic ${category} at ${phase} blocks success and activation`,async t=>{
 const o=fixture(t),calls=[];let queries=0;
 const verifyEndpoint=(proof,url,timeoutMs)=>verifyLifecycleEndpoint(proof,url,timeoutMs,{platform:'win32',spawnSyncFn:()=>{
  queries++;
  if(phase!=='before-readiness'&&queries===1)return {status:0,stdout:JSON.stringify(proof.process)};
  return {stderr:'PRIVATE stderr command/path/credential',...child};
 }});
 const r=await enableEditorPython({...o,verifyEndpoint,fetchImpl:transport(calls,{describe:UEFN_4310,readinessReply:{returnValue:phase==='after-ready'}})});
 assert.equal(r.ok,false);assert.equal(r.attempted,false);assert.equal(r.uncertain,false);assert.equal(r.retryAllowed,false);assert.equal(r.relayVerified,false);
 assert.equal(mutations(calls).length,0);assert.equal(readinessCalls(calls).length,phase==='before-readiness'?0:1);
 assert.equal(queries,phase==='before-readiness'?1:2,'failed child is not retried');
 assert.equal(existsSync(join(o.dir,id+'.python-enable')),false);
 assert.equal(JSON.parse(r.error.slice('Could not revalidate exact Epic listener owner: '.length)).category,category);
 assert.ok(!JSON.stringify(r).includes('PRIVATE'));
});
test('43.10 shape: name key, renamed tool, no declared return; a non-error reply is dispatch evidence',async t=>{
 const o=fixture(t),calls=[];const r=await enableEditorPython({...o,fetchImpl:transport(calls,{describe:UEFN_4310,malformed:'missingReturn'})});
 assert.equal(r.ok,true,r.error);assert.equal(r.relayVerified,false);assert.equal(mutations(calls).length,1);
 assert.deepEqual(mutations(calls)[0].params.arguments,{toolset_name:'ValkyrieToolset.ValkyriePythonToolset',tool_name:'EnablePythonForMainProject',arguments:{}});
});
test('43.10 shape: explicit false is still a refusal',async t=>{
 const o=fixture(t),calls=[];const r=await enableEditorPython({...o,fetchImpl:transport(calls,{describe:UEFN_4310,returnValue:false})});
 assert.equal(r.ok,false);assert.equal(r.uncertain,true);
});
test('a tool that declares a return must still return explicit true',async t=>{
 const declared={...UEFN_4310,tools:[{...UEFN_4310.tools[1],outputSchema:{type:'object'}}]};
 const o=fixture(t),calls=[];const r=await enableEditorPython({...o,fetchImpl:transport(calls,{describe:declared,malformed:'missingReturn'})});
 assert.equal(r.ok,false);assert.equal(r.uncertain,true);
});
test('a wrong toolset name or no known enable tool never dispatches',async t=>{
 for(const describe of [{...UEFN_4310,name:'Other.Toolset'},{...UEFN_4310,tools:[UEFN_4310.tools[0]]}]){
  const o=fixture(t),calls=[];const r=await enableEditorPython({...o,fetchImpl:transport(calls,{describe})});
  assert.equal(r.ok,false);assert.equal(r.attempted,false);assert.equal(mutations(calls).length,0);
 }
});

test('43.10: only an exact {} counts as dispatch evidence without a return contract',async t=>{
 for(const reply of [null,[],{success:false,message:'refused'},{returnValue:null}]){
  const o=fixture(t),calls=[];const r=await enableEditorPython({...o,fetchImpl:transport(calls,{describe:UEFN_4310,reply})});
  assert.equal(r.ok,false,JSON.stringify(reply));assert.equal(r.uncertain,true);
 }
});
test('with both enable tools listed, EnablePythonForMainProject is chosen',async t=>{
 const both={...UEFN_4310,tools:[...UEFN_4310.tools,{name:'ValkyrieToolset.ValkyriePythonToolset.EnablePythonInUEFN',inputSchema:{type:'object'}}]};
 const o=fixture(t),calls=[];const r=await enableEditorPython({...o,fetchImpl:transport(calls,{describe:both,malformed:'missingReturn'})});
 assert.equal(r.ok,true,r.error);assert.equal(mutations(calls)[0].params.arguments.tool_name,'EnablePythonForMainProject');
});

for(const readinessOnly of [false,true])test(`ready Python skips enable and its marker (readinessOnly=${readinessOnly})`,async t=>{
 const o=fixture(t),calls=[];let checks=0;
 const r=await enableEditorPython({...o,readinessOnly,verifyEndpoint:()=>{checks++;return true;},fetchImpl:transport(calls,{describe:UEFN_4310,readinessReply:{returnValue:true}})});
 assert.equal(r.ok,true,r.error);assert.equal(r.attempted,false);assert.equal(r.uncertain,false);assert.equal(r.relayVerified,false);
 assert.equal(checks,2);assert.equal(mutations(calls).length,0);assert.equal(readinessCalls(calls).length,1);
 assert.deepEqual(readinessCalls(calls)[0].params.arguments,{toolset_name:'ValkyrieToolset.ValkyriePythonToolset',tool_name:'IsPythonReadyForMainProject',arguments:{}});
 assert.equal(existsSync(join(o.dir,id+'.python-enable')),false);
});
test('readiness true succeeds without an enable tool in the description',async t=>{
 const o=fixture(t),calls=[];
 const r=await enableEditorPython({...o,readinessOnly:true,fetchImpl:transport(calls,{describe:{...UEFN_4310,tools:[UEFN_4310.tools[0]]},readinessReply:{returnValue:true}})});
 assert.equal(r.ok,true,r.error);assert.equal(r.attempted,false);assert.equal(mutations(calls).length,0);
});
test('normal false readiness dispatches the discovered enable once, after the read',async t=>{
 const o=fixture(t),calls=[];
 const r=await enableEditorPython({...o,fetchImpl:transport(calls,{describe:UEFN_4310,reply:{}})});
 assert.equal(r.ok,true,r.error);assert.equal(r.attempted,true);assert.equal(r.relayVerified,false);
 assert.deepEqual(toolCalls(calls).map(c=>c.params.arguments.tool_name),['IsPythonReadyForMainProject','EnablePythonForMainProject']);
});
for(const ready of [true,false])for(const readinessOnly of [true,false])test(`closed readiness output rejects extra keys before success or enable: ready=${ready}, readinessOnly=${readinessOnly}`,async t=>{
 const o=fixture(t),calls=[];
 const describedReadiness={...UEFN_4310.tools[0],outputSchema:{...UEFN_4310.tools[0].outputSchema,additionalProperties:false}};
 const describe={...UEFN_4310,tools:[describedReadiness,UEFN_4310.tools[1]]};
 const r=await enableEditorPython({...o,readinessOnly,fetchImpl:transport(calls,{describe,readinessReply:{returnValue:ready,unexpected:'schema-drift'}})});
 assert.equal(r.ok,false);assert.equal(r.attempted,false);assert.equal(r.uncertain,false);assert.equal(r.relayVerified,false);
 assert.match(r.error,/readiness.*schema/);assert.equal(readinessCalls(calls).length,1);assert.equal(mutations(calls).length,0);
 assert.equal(existsSync(join(o.dir,id+'.python-enable')),false);
});
for(const closed of [true,false])for(const ready of [true,false])test(`readiness output controls preserve declared contract: closed=${closed}, ready=${ready}`,async t=>{
 const o=fixture(t),calls=[];
 const describedReadiness=closed?{...UEFN_4310.tools[0],outputSchema:{...UEFN_4310.tools[0].outputSchema,additionalProperties:false}}:UEFN_4310.tools[0];
 const describe={...UEFN_4310,tools:[describedReadiness,UEFN_4310.tools[1]]};
 const readinessReply=closed?{returnValue:ready}:{returnValue:ready,extra:'allowed by open schema'};
 const r=await enableEditorPython({...o,fetchImpl:transport(calls,{describe,readinessReply,reply:{}})});
 assert.equal(r.ok,true,r.error);assert.equal(r.attempted,!ready);assert.equal(r.uncertain,false);assert.equal(r.relayVerified,false);
 assert.equal(readinessCalls(calls).length,1);assert.equal(mutations(calls).length,ready?0:1);
 assert.equal(existsSync(join(o.dir,id+'.python-enable')),!ready);
});
for(const readinessReply of [{returnValue:false},{},null,[],{returnValue:null},{returnValue:'true'},{returnValue:1}])test('readiness-only never enables on false or malformed result '+JSON.stringify(readinessReply),async t=>{
 const o=fixture(t),calls=[];
 const r=await enableEditorPython({...o,readinessOnly:true,fetchImpl:transport(calls,{describe:UEFN_4310,readinessReply})});
 assert.equal(r.ok,false);assert.equal(r.attempted,false);assert.equal(r.uncertain,false);assert.equal(readinessCalls(calls).length,1);assert.equal(mutations(calls).length,0);
 assert.equal(existsSync(join(o.dir,id+'.python-enable')),false);
});
for(const config of [{readinessError:true},{throwReadiness:true},...['wrongId','duplicateId','httpFailure'].map(readinessMalformed=>({readinessMalformed}))])test('readiness failure never falls back to enable '+JSON.stringify(config),async t=>{
 for(const readinessOnly of [true,false]){
  const o=fixture(t),calls=[];
  const r=await enableEditorPython({...o,readinessOnly,fetchImpl:transport(calls,{describe:UEFN_4310,...config})});
  assert.equal(r.ok,false);assert.equal(r.attempted,false);assert.equal(r.uncertain,false);assert.equal(mutations(calls).length,0);assert.equal(readinessCalls(calls).length,1);
  assert.equal(existsSync(join(o.dir,id+'.python-enable')),false);
 }
});
for(const readiness of [null,
 {name:UEFN_4310.tools[0].name,parameters:[],outputSchema:UEFN_4310.tools[0].outputSchema},
 {...UEFN_4310.tools[0],inputSchema:{type:'object',additionalProperties:'invalid'}},
 {...UEFN_4310.tools[0],inputSchema:{type:'object',required:['unknown']}},
 {...UEFN_4310.tools[0],inputSchema:{type:'object',allOf:[]}},
 {...UEFN_4310.tools[0],outputSchema:undefined},
 {...UEFN_4310.tools[0],outputSchema:{type:'object',properties:{returnValue:{type:'string'}},required:['returnValue']}},
 {...UEFN_4310.tools[0],outputSchema:{type:'object',properties:{returnValue:{type:'boolean'}}}},
 {...UEFN_4310.tools[0],outputSchema:{...UEFN_4310.tools[0].outputSchema,oneOf:[]}},
 {...UEFN_4310.tools[0],outputSchema:{type:'object',properties:{returnValue:{type:'boolean',enum:[true]}},required:['returnValue']}},
])test('readiness-only missing or changed schema never falls back '+JSON.stringify(readiness),async t=>{
 const o=fixture(t),calls=[];const tools=readiness?[readiness,UEFN_4310.tools[1]]:[UEFN_4310.tools[1]];
 const r=await enableEditorPython({...o,readinessOnly:true,fetchImpl:transport(calls,{describe:{...UEFN_4310,tools}})});
 assert.equal(r.ok,false);assert.equal(r.attempted,false);assert.equal(toolCalls(calls).length,0);assert.equal(existsSync(join(o.dir,id+'.python-enable')),false);
});
test('ambiguous readiness tools refuse before any call',async t=>{
 const o=fixture(t),calls=[];
 const r=await enableEditorPython({...o,readinessOnly:true,fetchImpl:transport(calls,{describe:{...UEFN_4310,tools:[...UEFN_4310.tools,UEFN_4310.tools[0]]}})});
 assert.equal(r.ok,false);assert.equal(toolCalls(calls).length,0);
});
for(const ready of [true,false])for(const drift of ['endpoint','proof','intent','consumed','deadline'])test(`drift during readiness blocks success and enable: ${drift}, ready=${ready}`,async t=>{
 const o=fixture(t),calls=[];let queried=false;
 const onReadiness=async()=>{
  queried=true;
  if(drift==='proof'){const path=join(o.dir,id+'.launched');const proof=JSON.parse(readFileSync(path));proof.process.pid=99;writeFileSync(path,JSON.stringify(proof));}
  if(drift==='intent'){const a=JSON.parse(readFileSync(o.approvalFile));a.reference='changed';writeFileSync(o.approvalFile,JSON.stringify(a));}
  if(drift==='consumed')writeFileSync(join(o.dir,id),JSON.stringify({approvalId:id,operationId:op,state:'changed'}));
  if(drift==='deadline')await new Promise(resolve=>setTimeout(resolve,110));
 };
 const r=await enableEditorPython({...o,timeoutMs:drift==='deadline'?100:1500,verifyEndpoint:()=>!(queried&&drift==='endpoint'),fetchImpl:transport(calls,{describe:UEFN_4310,readinessReply:{returnValue:ready},onReadiness})});
 assert.equal(readinessCalls(calls).length,1);assert.equal(r.ok,false);assert.equal(r.attempted,false);assert.equal(mutations(calls).length,0);assert.equal(existsSync(join(o.dir,id+'.python-enable')),false);
});
for(const readinessOnly of [null,0,1,'true','false',{},[]])test('helper rejects nonboolean readinessOnly before discovery '+JSON.stringify(readinessOnly),async t=>{
 const o=fixture(t),calls=[];const r=await enableEditorPython({...o,readinessOnly,fetchImpl:transport(calls)});
 assert.equal(r.ok,false);assert.equal(calls.length,0);assert.match(r.error,/readinessOnly.*boolean/);
});
test('CLI readiness-only accepts only one explicit lowercase boolean',t=>{
 const o=fixture(t,{expiresAt:'2000-01-01T00:00:00Z'});
 const base=['scripts/enable-editor-python.mjs','--approval-file',o.approvalFile,'--operation-id',op,'--url',o.url];
 for(const value of ['true','false']){
  const run=spawnSync(process.execPath,[...base,'--readiness-only',value],{encoding:'utf8'});
  assert.equal(run.status,1);assert.match(JSON.parse(run.stdout).error,/expired/);
 }
 for(const args of [['--readiness-only'],['--readiness-only','TRUE'],['--readiness-only','0'],['--readiness-only','yes'],['--readiness-only','true','--readiness-only','false'],['--unknown','true'],['__proto__','true']]){
  const run=spawnSync(process.execPath,[...base,...args],{encoding:'utf8'});
  assert.equal(run.status,1);assert.equal(JSON.parse(run.stdout).error,'Invalid activation arguments');
 }
});
