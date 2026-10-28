import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
let server, cu, editor, bridge, seen=[], reply, fixtureRoot;
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEUlEQVR4nGNgZmJkY2VhgFAAASEAKyJ2ZssAAAAASUVORK5CYII=','base64');
const identity={hwnd:'101',pid:42,process_started:'123',executable:'UnrealEditorFortnite.exe',rect:[-100,50,2,2],owner_chain:[]};
function good(){return {ok:true,capture_version:1,target:'uefn',window:identity,roi:[0,0,2,2],backend:'printwindow',captured_at:new Date().toISOString(),sha256:createHash('sha256').update(png).digest('hex'),width:2,height:2,bytes:png.length,base64:png.toString('base64'),scale:1,origin:[-100,50],shot:'w-test'};}
before(async()=>{
 fixtureRoot=mkdtempSync(join(tmpdir(),'uefn-fixture-'));
 process.env.EXTRACT_ENV=join(fixtureRoot,'absent-extract.env');process.env.DEVICE_PANEL_STAGE=join(fixtureRoot,'panels');
 server=net.createServer(sock=>{let text='';sock.on('error',()=>{});sock.on('data',buf=>{text+=buf; if(!text.includes('\n'))return;const req=JSON.parse(text.split('\n')[0]);seen.push(req);const out=reply(req);sock.end(typeof out==='string'?out:JSON.stringify(out)+'\n');});});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 process.env.UEFN_RELAY_HOST='127.0.0.1';process.env.UEFN_RELAY_PORT=String(server.address().port);
 process.env.CU_BRIDGE_HOST='127.0.0.1';process.env.CU_BRIDGE_PORT=String(server.address().port);
 cu=await import('../src/computer-use.js');editor=await import('../src/editor-python-client.js');bridge=await import('../src/cu-bridge-client.js');
});
after(async()=>{await new Promise(r=>server.close(r));rmSync(fixtureRoot,{recursive:true,force:true});});
test('default uses a unique scoped command, never old screenshot on a legacy bridge',async()=>{
 seen=[];reply=()=>good();let out=await cu.cuScreenshot();assert.equal(out.isError,false);assert.equal(seen[0].cmd,'window_screenshot');assert.equal(seen[0].target,'uefn');assert.equal(seen[0].max_edge,1280);assert.equal(out.content[1].type,'image');
 reply=()=>({ok:true,width:2,height:2,base64:png.toString('base64')});out=await cu.cuScreenshot();assert.equal(out.isError,true);assert.equal(out.content.some(x=>x.type==='image'),false);
});
test('rejects old absolute region, monitor, native/unbounded size before bridge',async()=>{
 seen=[];reply=()=>good();for(const args of [{monitor:'all'},{region:[0,0,2,2]},{maxEdge:0},{maxEdge:999999},{target:'active'},{roi:[0,0,1,1]}]){const out=await cu.cuScreenshot(args);assert.equal(out.isError,true,JSON.stringify(args));}assert.equal(seen.length,0);
});
test('wrong identity, target, digest, dimensions or surplus image size cannot be returned',async()=>{
 for(const edit of [o=>o.target='fortnite',o=>o.window={...identity,pid:43},o=>o.sha256='0'.repeat(64),o=>o.width=10000,o=>o.bytes=999,o=>o.backend='screen-fallback']){
  reply=()=>{const o=good();edit(o);return o};const out=await cu.cuScreenshot({window:{hwnd:'101',pid:42,process_started:'123'}});assert.equal(out.isError,true);assert.equal(out.content.some(x=>x.type==='image'),false);
 }
});
test('bridge response limit is enforced without waiting for newline or timeout',async()=>{
 reply=()=> 'x'.repeat(1025);await assert.rejects(bridge.callBridge({cmd:'ping'},{maxResponseBytes:1024,timeoutMs:1000}),/response_too_large/);
});
test('actual independent timeout capture uses same scoped bridge and saves verified bytes only',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'uefn-scope-'));try {seen=[];reply=()=>good();const result=await editor.captureIndependentScreenshot({shotsDir:dir,timeoutMs:1000});assert.equal(result.ok,true);assert.equal(seen[0].cmd,'window_screenshot');assert.equal(readdirSync(dir).length,1);
 reply=()=>({ok:false,error:'window_missing'});const failed=await editor.captureIndependentScreenshot({shotsDir:dir,timeoutMs:1000});assert.equal(failed.ok,false);assert.equal(readdirSync(dir).length,1);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('legacy panel exporter refuses before bridge, editor mutation or enumeration',async()=>{
 seen=[];reply=()=>({ok:false,error:'fixture_denied'});
 const {captureDeviceDetailsPanels}=await import('../src/device-panels.js');
 const out=await captureDeviceDetailsPanels({devices:[{name:'Fixture',load_path:'fixture-only'}]});
 assert.equal(out.isError,true);assert.match(out.content[0].text,/scoped_panel_capture_required/);assert.equal(seen.length,0);
});

test('real MCP registration dispatches exact selector and refuses monitor capture',async()=>{
 const {Client}=await import('@modelcontextprotocol/sdk/client/index.js');
 const {InMemoryTransport}=await import('@modelcontextprotocol/sdk/inMemory.js');
 const {createUeFnMcpServer}=await import('../src/server.js');
 const server=createUeFnMcpServer({toolsets:'core,ui'});
 const [ct,st]=InMemoryTransport.createLinkedPair();const client=new Client({name:'scoped-fixture',version:'0'},{capabilities:{}});
 await Promise.all([server.connect(st),client.connect(ct)]);
 try{seen=[];reply=()=>good();
  const tools=(await client.listTools()).tools;assert.ok(tools.some(t=>t.name==='cu_screenshot'));
  const out=await client.callTool({name:'cu_screenshot',arguments:{target:'uefn',window:{hwnd:'101',pid:42,process_started:'123'}}});
  assert.equal(out.isError,false);assert.equal(seen[0].cmd,'window_screenshot');assert.deepEqual(seen[0].window,{hwnd:'101',pid:42,process_started:'123'});
  seen=[];const bad=await client.callTool({name:'cu_screenshot',arguments:{monitor:'all'}});assert.equal(bad.isError,true);assert.equal(seen.length,0);
 }finally{await client.close();await server.close();}
});

// Python's existing scaler rounds ties to even; verify the transport agrees.
test('valid half-pixel downscale matches the bridge rounding contract',async()=>{
 const data=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAoAAAAACCAIAAABHSPqOAAAAI0lEQVR4nO3OSQ0AAAgAII/+nW2hD9kIQHQlALAszgcA8NAARDEeARNtARsAAAAASUVORK5CYII=','base64');
 reply=()=>({...good(),window:{...identity,rect:[-100,50,1280,5]},roi:[0,0,1280,5],width:640,height:2,scale:0.5,bytes:data.length,base64:data.toString('base64'),sha256:createHash('sha256').update(data).digest('hex')});
 const out=await cu.cuScreenshot({maxEdge:640});assert.equal(out.isError,false,JSON.stringify(out));
});
