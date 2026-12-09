// Post-launch readiness, then at most one activation under a consumed local intent.
// Not a general MCP tool and not an authentication boundary against OS file writers.
import {readFileSync,lstatSync,existsSync,openSync,writeFileSync,fsyncSync,closeSync} from 'node:fs';
import {dirname,join,isAbsolute} from 'node:path';
import {spawnSync} from 'node:child_process';
import {EpicMcpClient,assertLoopbackEpicMcpUrl} from './epic-mcp-client.js';

class LifecycleEpicClient extends EpicMcpClient {
 async _post(message) {
  const out=await super._post(message);
  if(!out.res.ok)throw Error(`Epic lifecycle HTTP ${out.res.status}`);
  if(message.id!==undefined){
   const candidates=[...(Array.isArray(out.parsed?.json)?out.parsed.json:[out.parsed?.json]),...(out.parsed?.messages||[])];
   const matches=candidates.filter(rpc=>rpc&&typeof rpc==='object'&&String(rpc.id)===String(message.id));
   const rpc=matches[0];
   if(matches.length!==1 || rpc.id!==message.id || rpc.jsonrpc!=='2.0' || Object.hasOwn(rpc,'result')===Object.hasOwn(rpc,'error'))throw Error('Unmatched, duplicate or malformed Epic JSON-RPC response');
  }
  return out;
 }
}
const LISTENER_STAGES=new Set(['unknown','process','cim','listener','refresh','ownership','serialize']);
const LISTENER_SIGNALS=new Set(['SIGTERM','SIGKILL','SIGINT','SIGBREAK','SIGABRT','SIGSEGV','SIGHUP','SIGQUIT']);
function listenerStage(stdout) {
 // Failure output is a tiny fixed-key receipt, never stderr or exception text.
 if(typeof stdout!=='string'||Buffer.byteLength(stdout,'utf8')>512)return 'unknown';
 try {
  const receipt=JSON.parse(stdout);
  if(receipt?.schema==='uefn-epic-listener/v1'&&receipt.ok===false&&Object.keys(receipt).length===3
   &&LISTENER_STAGES.has(receipt.stage))return receipt.stage;
 }catch{}
 return 'unknown';
}
function listenerFailure(category,read={}) {
 const exitCode=Number.isInteger(read.status)&&read.status>=-2147483648&&read.status<=4294967295?read.status:null;
 const diagnostic={category,stage:listenerStage(read.stdout),exitCode,signal:LISTENER_SIGNALS.has(read.signal)?read.signal:null};
 return Error('Could not revalidate exact Epic listener owner: '+JSON.stringify(diagnostic));
}
function spawnFailureCategory(error) {
 return error?.code==='ETIMEDOUT'?'timeout':error?.code==='ENOBUFS'?'output_limit':'spawn';
}
// Run only inside the approved Windows operation. Query identity/listener again
// AFTER network discovery and immediately BEFORE the single mutating MCP call.
export function verifyLifecycleEndpoint(proof,url,timeoutMs,{platform=process.platform,spawnSyncFn=spawnSync}={}) {
 if(platform!=='win32')throw Error('Endpoint custody requires Windows');
 const wanted=proof.process;
 if(!wanted || !Number.isInteger(wanted.pid)||wanted.pid<=0 || typeof wanted.startTimeUtcTicks!=='string'
  ||!/^\d+$/.test(wanted.startTimeUtcTicks)||!Number.isInteger(wanted.sessionId)||wanted.sessionId<=0
  ||typeof wanted.exe!=='string'||!wanted.exe||typeof wanted.commandLine!=='string'||!wanted.commandLine)throw Error('Missing exact launched process identity');
 const payload=Buffer.from(JSON.stringify({pid:wanted.pid,port:Number(new URL(url).port||80)})).toString('base64');
 const script=`$ErrorActionPreference='Stop'
$stage='unknown'
try {
$targetData=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${payload}'))|ConvertFrom-Json
$stage='process'
$observed=Get-Process -Id $targetData.pid -ErrorAction Stop
$stage='cim'
$cim=Get-CimInstance Win32_Process -Filter ('ProcessId = '+$targetData.pid) -OperationTimeoutSec 2 -ErrorAction Stop
$stage='listener'
$listeners=@(Get-NetTCPConnection -State Listen -LocalPort $targetData.port -ErrorAction Stop)
$stage='refresh'
$observed.Refresh()
$stage='ownership'
if($observed.HasExited -or -not $cim -or $listeners.Count -eq 0 -or @($listeners|Where-Object OwningProcess -ne $targetData.pid).Count -ne 0){throw 'Endpoint ownership unavailable'}
$stage='serialize'
@{pid=$observed.Id;startTimeUtcTicks=$observed.StartTime.ToUniversalTime().Ticks.ToString();exe=[string]$cim.ExecutablePath;sessionId=$observed.SessionId;commandLine=[string]$cim.CommandLine}|ConvertTo-Json -Compress
} catch {
 [Console]::Out.WriteLine('{"schema":"uefn-epic-listener/v1","ok":false,"stage":"'+$stage+'"}')
 exit 1
}`;
 let read;
 try {
  read=spawnSyncFn('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{encoding:'utf8',timeout:Math.max(1,Math.min(10000,timeoutMs)),maxBuffer:65536,windowsHide:true});
 }catch(error){throw listenerFailure(spawnFailureCategory(error));}
 if(read.error)throw listenerFailure(spawnFailureCategory(read.error),read);
 if(read.status!==0)throw listenerFailure('nonzero_exit',read);
 if(typeof read.stdout!=='string')throw listenerFailure('invalid_output',read);
 if(Buffer.byteLength(read.stdout,'utf8')>65536)throw listenerFailure('output_limit',read);
 let actual;
 try {actual=JSON.parse(read.stdout);}catch{throw listenerFailure('invalid_output',read);}
 if(!actual||!Number.isInteger(actual.pid)||typeof actual.startTimeUtcTicks!=='string'
  ||!/^\d+$/.test(actual.startTimeUtcTicks)||typeof actual.exe!=='string'||!Number.isInteger(actual.sessionId)
  ||typeof actual.commandLine!=='string')throw listenerFailure('invalid_output',read);
 return actual.pid===wanted.pid&&actual.startTimeUtcTicks===wanted.startTimeUtcTicks
  &&actual.exe.toLowerCase()===wanted.exe.toLowerCase()&&actual.sessionId===wanted.sessionId&&actual.commandLine===wanted.commandLine;
}

const TOOLSET='ValkyrieToolset.ValkyriePythonToolset';
// UEFN 43.10 renamed the tool (dev machine capture 2026-11-17); older builds keep EnablePythonInUEFN.
const TOOLS=['EnablePythonForMainProject','EnablePythonInUEFN'];
const READINESS='IsPythonReadyForMainProject';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function readSmall(path) {
 const stat=lstatSync(path);
 if(!stat.isFile()||stat.isSymbolicLink()||stat.size>32768)throw Error('Intent must be a small ordinary file');
 return JSON.parse(readFileSync(path,'utf8'));
}
function approvalAtBoundary(approvalFile,operationId) {
 if(typeof approvalFile==='string'&&/^[\\/]{2}/.test(approvalFile))throw Error('Intent must use an ordinary local path, not UNC or a device namespace');
 if(!isAbsolute(approvalFile||'')||!UUID.test(operationId||''))throw Error('Exact absolute intent file and operation UUID required');
 const a=readSmall(approvalFile),now=Date.now();
 if(a.schema!=='uefn-editor-lifecycle-approval/v1'||!UUID.test(a.approvalId||'')||!['owner','lead'].includes(a.authority)||typeof a.approvedBy!=='string'||!a.approvedBy.trim()||typeof a.reference!=='string'||!a.reference.trim()||!['launch','relaunch'].includes(a.action))throw Error('Invalid owner/lead launch intent');
 const issued=Date.parse(a.issuedAt),expires=Date.parse(a.expiresAt);
 if(!String(a.issuedAt).endsWith('Z')||!String(a.expiresAt).endsWith('Z')||!Number.isFinite(issued)||!Number.isFinite(expires)||issued>now||expires<=now||expires<=issued||expires-issued>600000)throw Error('Intent expired or invalid');
 const marker=join(dirname(approvalFile),a.approvalId),m=readSmall(marker);
 if(m.operationId!==operationId||m.approvalId!==a.approvalId||m.state!=='consumed_outcome_not_yet_known')throw Error('Lifecycle intent was not consumed by this operation');
 return {a,marker,enableMarker:marker+'.python-enable'};
}
function noArguments(tool) {
 const s=tool.inputSchema;
 if(Object.hasOwn(tool,'inputSchema')) {
  // Accept only a small understood schema subset in which {} is valid. Unknown
  // constraints must not turn discovery into speculative mutating calls.
  const allowed=new Set(['type','properties','required','additionalProperties','description','title','$schema','minProperties','maxProperties']);
  return s!==null && typeof s==='object' && !Array.isArray(s) && s.type==='object'
   && Object.keys(s).every(k=>allowed.has(k))
   && (s.required===undefined || Array.isArray(s.required)&&s.required.length===0)
   && (s.properties===undefined || s.properties&&typeof s.properties==='object'&&!Array.isArray(s.properties))
   && (s.minProperties===undefined || s.minProperties===0)
   && (s.maxProperties===undefined || Number.isInteger(s.maxProperties)&&s.maxProperties>=0);
 }
 return Array.isArray(tool.parameters) && tool.parameters.length===0;
}

function description(result) {
 if(result?.isError)throw Error('Epic toolset discovery failed');
 const texts=(result?.content||[]).filter(c=>c.type==='text').map(c=>c.text);
 if(texts.length!==1)throw Error('Ambiguous Epic toolset description');
 const data=JSON.parse(texts[0]);
 // 43.10 names the toolset under "name"; older builds used "toolset_name".
 const toolset=data.toolset_name??data.name;
 if(toolset!==TOOLSET||!Array.isArray(data.tools))throw Error(`Unexpected Epic toolset description (keys: ${Object.keys(data||{}).slice(0,8).join(',')})`);
 return data.tools;
}
function readinessTool(tools) {
 const matches=tools.filter(t=>t.name===READINESS||t.name===TOOLSET+'.'+READINESS);
 if(matches.length>1)throw Error('Ambiguous Python-readiness tool in Epic toolset description');
 if(!matches.length)return null;
 const tool=matches[0],s=tool.outputSchema,input=tool.inputSchema;
 const plain=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
 const allowed=new Set(['type','properties','required','additionalProperties','description','title','$schema']);
 // The captured 43.10 contract requires a boolean returnValue. Unknown schema
 // constraints or optional/coerced results cannot authorize a success or enable.
 if(!plain(input)||!noArguments(tool)||(input.additionalProperties!==undefined&&typeof input.additionalProperties!=='boolean')
  ||!plain(s)||s.type!=='object'||!Object.keys(s).every(k=>allowed.has(k))
  ||!Array.isArray(s.required)||s.required.length!==1||s.required[0]!=='returnValue'
  ||!plain(s.properties)||Object.keys(s.properties).length!==1||!plain(s.properties.returnValue)
  ||s.properties.returnValue.type!=='boolean'||!Object.keys(s.properties.returnValue).every(k=>['type','description','title'].includes(k))
  ||!(s.additionalProperties===undefined||s.additionalProperties===false))throw Error('Exact required-boolean Python-readiness schema is unavailable; operator inspection required');
 return {tool:READINESS,closedOutput:s.additionalProperties===false};
}
function enableTool(tools) {
 for(const tool of TOOLS){
  const matches=tools.filter(t=>t.name===tool||t.name===TOOLSET+'.'+tool);
  if(matches.length>1)throw Error('Ambiguous Python-enable tool in Epic toolset description');
  if(matches.length===1){
   if(!noArguments(matches[0]))throw Error('Exact no-argument Python-enable schema is unavailable; operator inspection required');
   return {tool,declaresReturn:Object.hasOwn(matches[0],'outputSchema')};
  }
 }
 throw Error(`No known Python-enable tool (${TOOLS.join(' / ')}) in Epic toolset description; operator inspection required`);
}
export async function enableEditorPython({approvalFile,operationId,url,timeoutMs=15000,readinessOnly=false,fetchImpl=globalThis.fetch,verifyEndpoint=verifyLifecycleEndpoint}={}) {
 let attempted=false;
 const result=(ok,error=null,uncertain=false)=>({ok,attempted,uncertain,error,operationId,relayVerified:false,retryAllowed:false});
 try {
  if(typeof readinessOnly!=='boolean')throw Error('readinessOnly must be a boolean');
  const initial=approvalAtBoundary(approvalFile,operationId);
  if(existsSync(initial.enableMarker))throw Error('Python activation already attempted; reconcile outcome, never replay');
  const endpoint=assertLoopbackEpicMcpUrl(url);
  if(!Number.isInteger(timeoutMs)||timeoutMs<100||timeoutMs>15000)throw Error('Activation deadline must be 100..15000 milliseconds');
  const deadline=Date.now()+timeoutMs;
  const boundedFetch=(address,opts)=>{
   const remaining=deadline-Date.now();if(remaining<=0)throw Error('Activation deadline elapsed');
   return fetchImpl(address,{...opts,signal:AbortSignal.any([opts.signal,AbortSignal.timeout(remaining)])});
  };
  const client=new LifecycleEpicClient({url:endpoint,timeoutMs,fetchImpl:boundedFetch});
  const listed=await client.request('tools/list');
  if(!Array.isArray(listed?.tools)||!['describe_toolset','call_tool'].every(n=>listed.tools.some(t=>t.name===n)))throw Error('Required Epic discovery tools are unavailable');
  const tools=description(await client.request('tools/call',{name:'describe_toolset',arguments:{toolset_name:TOOLSET}}));
  const readiness=readinessTool(tools);
  if(readinessOnly&&!readiness)throw Error('Python readiness-only requires IsPythonReadyForMainProject; no settings changed');
  const proof=readSmall(initial.marker+'.launched');
  if(proof.operationId!==operationId || proof.url!==endpoint)throw Error('Launched endpoint is not bound to this lifecycle operation');
  const boundary=async()=>{
   if(JSON.stringify(readSmall(initial.marker+'.launched'))!==JSON.stringify(proof))throw Error('Launched endpoint proof changed during discovery or readiness');
   if(Date.now()>=deadline)throw Error('Activation deadline elapsed before verification');
   if(!await verifyEndpoint(proof,endpoint,deadline-Date.now()))throw Error('Epic endpoint owner changed during discovery or readiness');
   if(JSON.stringify(readSmall(initial.marker+'.launched'))!==JSON.stringify(proof))throw Error('Launched endpoint proof changed during verification');
   const latest=approvalAtBoundary(approvalFile,operationId);
   if(JSON.stringify(latest.a)!==JSON.stringify(initial.a)||latest.enableMarker!==initial.enableMarker)throw Error('Approval changed during discovery or readiness');
   if(existsSync(latest.enableMarker))throw Error('Python activation already attempted; reconcile outcome, never replay');
   if(Date.now()>=deadline)throw Error('Activation deadline elapsed before success or dispatch');
   return latest;
  };
  let latest=await boundary();
  if(readiness){
   const reply=await client.callToolset(TOOLSET,readiness.tool,{},{raw:true});
   latest=await boundary();
   if(reply===null||typeof reply!=='object'||Array.isArray(reply)||typeof reply.returnValue!=='boolean')throw Error('Epic Python-readiness did not return a required boolean returnValue; no settings changed');
   if(readiness.closedOutput&&Object.keys(reply).some(k=>k!=='returnValue'))throw Error('Epic Python-readiness violated its closed output schema; no settings changed');
   // This is runtime readiness only. The parent must still prove relay/PID/project.
   if(reply.returnValue)return result(true);
   if(readinessOnly)throw Error('Python runtime is not ready; readiness-only made no settings changes');
  }
  const enable=enableTool(tools);
  const fd=openSync(latest.enableMarker,'wx',0o600);
  try {writeFileSync(fd,JSON.stringify({operationId,approvalId:latest.a.approvalId,toolset:TOOLSET,tool:enable.tool,state:'dispatch_intent_outcome_unknown',at:new Date().toISOString()}));fsyncSync(fd);} finally {closeSync(fd);}
  attempted=true;
  const reply=await client.callToolset(TOOLSET,enable.tool,{},{raw:true});
  const plain=reply!==null&&typeof reply==='object'&&!Array.isArray(reply);
  // EnablePythonInUEFN (and any tool declaring a return) must return explicit
  // true. 43.10's EnablePythonForMainProject declares no return: only an exact
  // empty object {} is dispatch evidence; any other shape (null, [], or keys
  // such as success/message) stays unknown. The parent then proves
  // relay/PID/project before claiming readiness.
  const noReturnContract=enable.tool==='EnablePythonForMainProject'&&!enable.declaresReturn;
  const ok=plain&&(reply.returnValue===true||(noReturnContract&&Object.keys(reply).length===0));
  if(!ok)throw Error('Epic Python-enable did not return explicit boolean true; outcome requires reconciliation');
  // Even success is only dispatch/return evidence. The parent must prove relay/PID/project.
  return result(true);
 }catch(error){return result(false,error.message,attempted);}
}
