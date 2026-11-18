import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {enableEditorPython} from '../src/enable-editor-python.js';
const id='49c583e7-3de3-493d-96d4-28f4bdc6c56b',op='4a3ca69e-7c4b-45d2-9c54-c2d9ed53d0f3';
function fixture(t, changes={}) {
 const dir=mkdtempSync(join(tmpdir(),'enable-python-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const now=Date.now(), approval={schema:'uefn-editor-lifecycle-approval/v1',approvalId:id,authority:'owner',approvedBy:'operator',reference:'owner-request',action:'launch',issuedAt:new Date(now-1000).toISOString(),expiresAt:new Date(now+300000).toISOString(),...changes};
 const approvalFile=join(dir,'intent.json');writeFileSync(approvalFile,JSON.stringify(approval));writeFileSync(join(dir,id),JSON.stringify({approvalId:id,operationId:op,state:'consumed_outcome_not_yet_known'}));
 writeFileSync(join(dir,id+'.launched'),JSON.stringify({operationId:op,url:'http://127.0.0.1:8010/mcp',process:{pid:88,startTimeUtcTicks:'888',exe:'C:\\UEFN.exe',sessionId:4,commandLine:'UEFN.exe City.uefnproject'}}));
 return {approvalFile,operationId:op,url:'http://127.0.0.1:8010/mcp',timeoutMs:1500,verifyEndpoint:()=>true,dir};
}
function transport(calls,{tools,describe,reply,missingMeta=false,enableError=false,throwEnable=false,malformed=null,returnValue=true}={}) {
 return async (url,opts)=>{
  const body=JSON.parse(opts.body);calls.push(body);
  let result={};
  if(body.method==='initialize')result={protocolVersion:'2025-03-26',capabilities:{},serverInfo:{name:'test',version:'0'}};
  if(body.method==='tools/list')result={tools:missingMeta?[]:[{name:'describe_toolset'},{name:'call_tool'}]};
  if(body.method==='tools/call' && body.params.name==='describe_toolset')result={content:[{type:'text',text:JSON.stringify(describe??{toolset_name:'ValkyrieToolset.ValkyriePythonToolset',tools:tools??[{name:'EnablePythonInUEFN',inputSchema:{type:'object',properties:{},required:[]}}]})}]};
  if(body.method==='tools/call' && body.params.name==='call_tool'){
   if(throwEnable)throw Error('lost after dispatch');
   result={isError:enableError,content:[{type:'text',text:JSON.stringify(reply!==undefined?reply:malformed==='missingReturn'?{}:{returnValue:enableError?false:returnValue})}]};
  }
  const rpc={jsonrpc:'2.0',id:(malformed==='wrongId' && body.params?.name==='call_tool')?999:body.id,result};
  const payload=malformed==='duplicateId' && body.params?.name==='call_tool'?[rpc,{...rpc,error:{code:-32000,message:'conflicting response'}}]:rpc;
  return new Response(JSON.stringify(payload),{status:(malformed==='httpFailure' && body.params?.name==='call_tool')?503:200,headers:{'content-type':'application/json'}});
 };
}
const mutations=calls=>calls.filter(x=>x.method==='tools/call'&&x.params.name==='call_tool');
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

// UEFN 43.10 describe_toolset, verbatim shape captured read-only on EROS 2026-11-17 (BMON-1293).
const UEFN_4310={name:'ValkyrieToolset.ValkyriePythonToolset',version:'1.0',description:'Enables Python for the main UEFN project.',tools:[
 {name:'ValkyrieToolset.ValkyriePythonToolset.IsPythonReadyForMainProject',inputSchema:{type:'object'},outputSchema:{type:'object',properties:{returnValue:{type:'boolean'}},required:['returnValue']},annotations:{accessMode:'execute'}},
 {description:'Enables the main UEFN project Python setting.',name:'ValkyrieToolset.ValkyriePythonToolset.EnablePythonForMainProject',inputSchema:{type:'object'},annotations:{accessMode:'execute'}}]};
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
