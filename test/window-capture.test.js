import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync, crc32 } from 'node:zlib';
let server, cu, editor, bridge, seen=[], reply, fixtureRoot;
// Bridge-shaped PNG (8-bit RGB, filter 0) with a painted gradient.
function makePng(w,h){
 const raw=Buffer.alloc((w*3+1)*h);for(let y=0;y<h;y++)for(let x=0;x<w;x++){const i=y*(w*3+1)+1+x*3;raw[i]=x&255;raw[i+1]=y&255;raw[i+2]=(x^y)&255;}
 const chunk=(t,d)=>{const len=Buffer.alloc(4);len.writeUInt32BE(d.length);const td=Buffer.concat([Buffer.from(t),d]);const c=Buffer.alloc(4);c.writeUInt32BE(crc32(td)>>>0);return Buffer.concat([len,td,c]);};
 const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(w,0);ihdr.writeUInt32BE(h,4);ihdr[8]=8;ihdr[9]=2;
 return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',ihdr),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]);
}
const png=makePng(560,280);
// The literal editor image name (not the module constant): a wrong constant must fail here.
const UEFN_EXE='UnrealEditorFortnite-Win64-Shipping.exe';
const identity={hwnd:'101',pid:42,process_started:'123',executable:UEFN_EXE,rect:[-100,50,560,280],owner_chain:[]};
function good(){return {ok:true,capture_version:1,target:'uefn',window:identity,roi:[0,0,560,280],backend:'printwindow',print_mode:'full_content',captured_at:new Date().toISOString(),sha256:createHash('sha256').update(png).digest('hex'),width:560,height:280,bytes:png.length,base64:png.toString('base64'),scale:1,origin:[-100,50],shot:'w-test',dialogs:[]};}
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
 seen=[];reply=()=>good();for(const args of [{monitor:'all'},{region:[0,0,2,2]},{maxEdge:0},{maxEdge:-5},{maxEdge:1.5},{maxEdge:999999},{target:'active'},{roi:[0,0,1,1]},{format:'webp'},{quality:0},{captureTimeout:0.5},{window:{pid:42}},{window:{hwnd:'0'}}]){const out=await cu.cuScreenshot(args);assert.equal(out.isError,true,JSON.stringify(args));}assert.equal(seen.length,0);
});
test('wrong identity, target, digest, dimensions or surplus image size cannot be returned',async()=>{
 for(const edit of [o=>o.target='fortnite',o=>o.window={...identity,pid:43},o=>o.sha256='0'.repeat(64),o=>o.width=10000,o=>o.bytes=999,o=>o.backend='screen-fallback',
  o=>delete o.print_mode,o=>o.print_mode='desktop',o=>o.dialogs=[{hwnd:'x'}],o=>o.window={...identity,executable:'UnrealEditorFortnite.exe'}]){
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
  const tools=(await client.listTools()).tools;
  const screenshot = tools.find(tool => tool.name === 'cu_screenshot');
  assert.ok(screenshot);
  assert.deepEqual(screenshot.inputSchema.properties.target.enum, [
    'uefn', 'fortnite', 'obs', 'p4v', 'lore', 'vscode', 'epic_launcher', 'explorer',
    'xbox',
  ]);
  const out=await client.callTool({name:'cu_screenshot',arguments:{target:'uefn',window:{hwnd:'101',pid:42,process_started:'123'}}});
  assert.equal(out.isError,false);assert.equal(seen[0].cmd,'window_screenshot');assert.deepEqual(seen[0].window,{hwnd:'101',pid:42,process_started:'123'});
  seen=[];const byDialog=await client.callTool({name:'cu_screenshot',arguments:{window:{hwnd:101},format:'jpeg',max_edge:2000}});
  assert.equal(byDialog.isError,false,JSON.stringify(byDialog));assert.deepEqual(seen[0].window,{hwnd:'101'});assert.equal(seen[0].max_edge,1568);assert.equal(byDialog.content[1].mimeType,'image/jpeg');
  seen=[];const bad=await client.callTool({name:'cu_screenshot',arguments:{monitor:'all'}});assert.equal(bad.isError,true);assert.equal(seen.length,0);
  for (const target of ['ps_remote_play', 'chiaki']) {
    seen = [];
    const disabled = await client.callTool({ name: 'cu_screenshot', arguments: { target } });
    assert.equal(disabled.isError, true);
    assert.equal(seen.length, 0);
  }
  const target = 'xbox';
  for (const executable of ['XboxPcApp.exe', 'XboxPcAppCE.exe']) {
    seen = [];
    const consoleIdentity = { ...identity, executable, window_class: 'FixtureApp', cloaked: false,
      package_family: 'Microsoft.GamingApp_8wekyb3d8bbwe' };
    reply = () => ({ ...good(), target, window: consoleIdentity });
    const olderBridge = await client.callTool({ name: 'cu_screenshot', arguments: { target } });
    assert.equal(olderBridge.isError, false, JSON.stringify(olderBridge));
    assert.equal(olderBridge.content.some(part => part.type === 'image'), true);
    seen = [];
    reply = () => ({ ...good(), target, window: consoleIdentity, capture_only: true });
    const captured = await client.callTool({ name: 'cu_screenshot', arguments: { target } });
    assert.equal(captured.isError, false, JSON.stringify(captured));
    assert.deepEqual(seen, [{ cmd: 'window_screenshot', target, max_edge: 1280 }]);
    const capture = JSON.parse(captured.content[0].text);
    assert.equal(capture.window.executable, executable);
    assert.equal(capture.capture_only, undefined);
    reply = () => ({ ...good(), target, window: { ...consoleIdentity, cloaked: true }, capture_only: true });
    const hidden = await client.callTool({ name: 'cu_screenshot', arguments: { target } });
    assert.equal(hidden.isError, true);
    assert.equal(hidden.content.some(part => part.type === 'image'), false);
  }
 }finally{await client.close();await server.close();}
});

// Python's existing scaler rounds ties to even; verify the transport agrees.
test('valid half-pixel downscale matches the bridge rounding contract',async()=>{
 const data=makePng(1500,500);
 reply=()=>({...good(),window:{...identity,rect:[-100,50,3000,1001]},roi:[0,0,3000,1001],width:1500,height:500,scale:0.5,bytes:data.length,base64:data.toString('base64'),sha256:createHash('sha256').update(data).digest('hex')});
 const out=await cu.cuScreenshot({maxEdge:1500});assert.equal(out.isError,false,JSON.stringify(out));
});

test('uefn target asks for and accepts only the real editor image name',async()=>{
 const wc=await import('../src/window-capture.js');
 assert.equal(wc.CAPTURE_EXECUTABLES.uefn,UEFN_EXE);
 seen=[];reply=()=>({...good(),window:{...identity,executable:'UnrealEditorFortnite.exe'}});
 const out=await cu.cuScreenshot();assert.equal(out.isError,true);assert.match(out.content[0].text,/unverified_window_capture/);
});

test('free max_edge is clamped so both sides stay within 280-1568',async()=>{
 const {windowCaptureSize,clampMaxEdge}=await import('../src/window-capture.js');
 assert.equal(clampMaxEdge(999999-900000),1568);assert.equal(clampMaxEdge(100),280);assert.equal(clampMaxEdge(1000),1000);
 assert.deepEqual(windowCaptureSize(3840,2160,1568),{scale:1568/3840,width:1568,height:882});
 assert.deepEqual(windowCaptureSize(3840,2160,280),{scale:280/2160,width:498,height:280});
 assert.equal(windowCaptureSize(300,120,1280).height,280); // a small dialog is scaled up
 for(const [w,h] of [[100,50],[3840,2160],[300,120],[1,1],[5000,4000],[654,141]]) for(const e of [280,700,1280,1568]){
  const r=windowCaptureSize(w,h,e);assert.ok(Math.max(r.width,r.height)<=1568);assert.ok(Math.min(r.width,r.height)>=280,`${w}x${h}@${e}`);
 }
 seen=[];reply=()=>good();for(const [edge,sent] of [[50000,1568],[100,280],[undefined,1280]]){seen=[];await cu.cuScreenshot({maxEdge:edge});assert.equal(seen[0].max_edge,sent);}
});

test('jpeg output is re-encoded from the verified png and reports its own digest',async()=>{
 seen=[];reply=()=>good();
 const out=await cu.cuScreenshot({format:'jpeg',quality:80});assert.equal(out.isError,false,JSON.stringify(out));
 const img=out.content[1];assert.equal(img.mimeType,'image/jpeg');
 const jpg=Buffer.from(img.data,'base64');assert.equal(jpg[0],0xff);assert.equal(jpg[1],0xd8);assert.equal(jpg.at(-2),0xff);assert.equal(jpg.at(-1),0xd9);
 const meta=JSON.parse(out.content[0].text);assert.equal(meta.format,'jpeg');assert.equal(meta.bytes,jpg.length);
 assert.equal(meta.sha256,createHash('sha256').update(jpg).digest('hex'));assert.equal(meta.png_sha256,good().sha256);
 // SOF0 carries the verified dimensions.
 const sof=jpg.indexOf(Buffer.from([0xff,0xc0]));assert.equal(jpg.readUInt16BE(sof+5),280);assert.equal(jpg.readUInt16BE(sof+7),560);
 assert.equal(seen[0].cmd,'window_screenshot');assert.equal('format' in seen[0],false);
});

test('dialog hwnd from get_editor_dialogs is an exact selector; dialogs are reported',async()=>{
 const dialog={hwnd:'203',pid:42,process_started:'123',executable:UEFN_EXE,rect:[400,400,654,300],owner_chain:['101']};
 const data=makePng(654,300);
 seen=[];reply=()=>({...good(),window:dialog,roi:[0,0,654,300],origin:[400,400],width:654,height:300,bytes:data.length,base64:data.toString('base64'),sha256:createHash('sha256').update(data).digest('hex')});
 let out=await cu.cuScreenshot({window:{hwnd:203},captureTimeout:12});assert.equal(out.isError,false,JSON.stringify(out));
 assert.deepEqual(seen[0].window,{hwnd:'203'});assert.equal(seen[0].capture_timeout,12);
 assert.deepEqual(JSON.parse(out.content[0].text).window.owner_chain,['101']);
 out=await cu.cuScreenshot({window:{hwnd:203,pid:43}});assert.equal(out.isError,true);
 seen=[];reply=()=>({...good(),dialogs:[{hwnd:'203',rect:[400,400,654,300],owned:true,title:'Save Content'}]});
 out=await cu.cuScreenshot();assert.equal(out.isError,false);
 assert.deepEqual(JSON.parse(out.content[0].text).dialogs,[{hwnd:'203',rect:[400,400,654,300],owned:true,title:'Save Content'}]);
});

test('MCP discovery, popup capture and click use exact pins, then reacquire the editor', async () => {
 const {Client} = await import('@modelcontextprotocol/sdk/client/index.js');
 const {InMemoryTransport} = await import('@modelcontextprotocol/sdk/inMemory.js');
 const {createUeFnMcpServer} = await import('../src/server.js');
 const mcp = createUeFnMcpServer({toolsets:'core,ui'});
 const [ct,st] = InMemoryTransport.createLinkedPair();
 const client = new Client({name:'popup-fixture',version:'1'},{capabilities:{}});
 await Promise.all([mcp.connect(st),client.connect(ct)]);
 const popup = {...identity, hwnd:'203', owner_chain:['101']};
 const selector = {hwnd:'203',pid:42,process_started:'123'};
 const target = {hwnd:'203',rect:popup.rect,owned:true,title:'Session Options',selector};
 let editor = identity;
 seen = [];
 reply = req => req.cmd === 'window_click'
   ? {ok:true,outcome:'input_sent'} : req.window
     ? {...good(),window:popup,shot:'w-popup'}
     : {...good(),window:editor,shot:'w-editor',dialogs:[target]};
 try {
   const call = (name, args = {}) => client.callTool({name,arguments:args});
   const first = JSON.parse((await call('cu_screenshot')).content[0].text);
   assert.deepEqual(first.dialogs[0].selector, selector);
   const shot = JSON.parse((await call('cu_screenshot', {window:first.dialogs[0].selector})).content[0].text);
   assert.equal(shot.window.hwnd, '203');
   assert.equal((await call('cu_click', {x:12,y:14,shot:shot.shot,window:selector})).isError, false);
   assert.deepEqual(seen.at(-1), {cmd:'window_click',x:12,y:14,shot:'w-popup',window:selector,button:'left',clicks:1});
   reply = () => ({...good(),shot:'w-after-popup'});
   assert.equal(JSON.parse((await call('cu_screenshot')).content[0].text).shot, 'w-after-popup');
   assert.equal(seen.at(-1).window, undefined);
   // Returning from an external Launcher uses current editor discovery and a fresh shot.
   editor = {...identity,hwnd:'301',pid:43,process_started:'124'};
   reply = () => ({...good(),window:editor,shot:'w-return'});
   const returned = JSON.parse((await call('cu_screenshot')).content[0].text);
   assert.equal(returned.shot, 'w-return');
   assert.equal(returned.window.hwnd, '301');
   assert.equal(seen.at(-1).window, undefined);
 } finally { await client.close(); await mcp.close(); }
});

test('scoped clicks refuse on an older bridge without retrying through legacy click', async () => {
 seen = [];
 reply = () => ({ok:false,error:'unknown cmd'});
 const result = await cu.cuClick({x:2,y:4,shot:'w-popup'});
 assert.equal(result.isError, true);
 assert.deepEqual(seen.map(req => req.cmd), ['window_click']);
});

test('the window title and its uniqueness pass through for a title-bound recorder; an older bridge gives none',async()=>{
 const meta=async r=>{reply=()=>r;const out=await cu.cuScreenshot({window:{hwnd:'101',pid:42,process_started:'123'}});assert.equal(out.isError,false);return JSON.parse(out.content[0].text);};
 let m=await meta({...good(),title:'Island - Unreal Editor for Fortnite',title_unique:true});assert.equal(m.title,'Island - Unreal Editor for Fortnite');assert.equal(m.title_unique,true);
 m=await meta({...good(),title:'Island - Unreal Editor for Fortnite',title_unique:false});assert.equal(m.title_unique,false);
 m=await meta(good());assert.equal(m.title,null);assert.equal(m.title_unique,false);
 m=await meta({...good(),title:'x'.repeat(300),title_unique:true});assert.equal(m.title,null);assert.equal(m.title_unique,false);
 m=await meta({...good(),title:null,title_unique:true});assert.equal(m.title_unique,false);
});

test('Xbox frame host has a distinct packaged child', async () => {
 const hostedApp = {hwnd:'201',pid:49,process_started:'321',executable:'XboxPcApp.exe',package_family:'Microsoft.GamingApp_8wekyb3d8bbwe'};
 const frame = {...identity, executable:'ApplicationFrameHost.exe',window_class:'ApplicationFrameWindow',cloaked:false,hosted_app:hostedApp};
 reply=()=>({...good(), target:'xbox', capture_only:true,window:frame});
 let result=await cu.cuScreenshot({target:'xbox'});
 assert.equal(result.isError,false);
 assert.deepEqual(JSON.parse(result.content[0].text).window.hosted_app,hostedApp);
 for (const window of [{...frame,hosted_app:undefined},{...frame,hosted_app:{...hostedApp,pid:42}},{...frame,hosted_app:{...hostedApp,package_family:'Other.App'}},{...frame,executable:'AnotherHost.exe'}]) {
  reply=()=>({...good(),target:'xbox',capture_only:true,window});
  result=await cu.cuScreenshot({target:'xbox'});
  assert.equal(result.isError,true);
 }
});

test('Xbox pointer shots route the existing UI tools through one scoped request', async () => {
 const window = {...identity, executable:'XboxPcApp.exe',window_class:'FixtureXbox',cloaked:false,package_family:'Microsoft.GamingApp_8wekyb3d8bbwe'};
 reply=()=>({...good(),target:'xbox',window,xbox_input_scoped:true,xbox_pointer_scoped:true});
 const shot=JSON.parse((await cu.cuScreenshot({target:'xbox'})).content[0].text).shot;
 assert.equal(shot,'xbox-pointer:w-test');
 await cu.cuScreenshot({target:'xbox',shot,roi:[0,0,560,280]});
 assert.equal(seen.at(-1).shot,'w-test');
 seen=[];
 reply=()=>({ok:true});
 await cu.cuMove({x:2,y:3,shot});
 await cu.cuScroll({amount:-2,x:2,y:3,shot});
 await cu.cuDrag({x1:2,y1:3,x2:4,y2:5,shot});
 await cu.cuClick({x:2,y:3,shot});
 assert.deepEqual(seen.map(r=>r.cmd), ['xbox_pointer','xbox_pointer','xbox_pointer','window_click']);
 assert.deepEqual(seen.slice(0,3).map(r=>r.gesture), ['move','scroll','drag']);
 assert.equal(seen[1].amount,-240);
 assert.ok(seen.every(r=>r.shot==='w-test'));
 const controller=new AbortController();
 controller.abort();
 assert.equal((await cu.cuDrag({x1:2,y1:3,x2:4,y2:5,shot,signal:controller.signal})).isError,true);
 assert.equal(seen.length,4);
 reply=()=>({ok:false,error:'unknown cmd: xbox_pointer'});
 assert.equal((await cu.cuMove({x:2,y:3,shot})).isError,true);
 assert.deepEqual(seen.slice(4).map(r=>r.cmd),['xbox_pointer']);
});

test('aborting an in-flight Xbox drag cancels its exact bridge request', async () => {
 const controller = new AbortController();
 let confirm;
 const cancelled = new Promise(resolve => { confirm = resolve; });
 seen = [];
 reply = request => {
  if (request.cmd === 'xbox_pointer') {
   controller.abort();
   return {ok:false,error:'input_cancelled',outcome:'partial_or_unknown'};
  }
  confirm(request);
  return {ok:true,cancel_requested:true};
 };
 const result = await cu.cuDrag({x1:2,y1:3,x2:4,y2:5,shot:'xbox-pointer:w-test',signal:controller.signal});
 assert.equal(result.isError,true);
 assert.deepEqual(await cancelled,{cmd:'input_cancel',input_id:seen[0].input_id});
 assert.equal(seen.length,2);
});


test('a scoped Fortnite drag forwards the original shot and a cancellable input ID', async () => {
  const window = {...identity, executable:'FortniteClient-Win64-Shipping.exe'};
  seen=[];
  reply=()=>({...good(),target:'fortnite',window});
  const captured=await cu.cuScreenshot({target:'fortnite'});
  assert.equal(captured.isError,false);
  const shot=JSON.parse(captured.content[0].text).shot;
  reply=()=>({ok:true});
  await cu.cuDrag({shot,x1:2,y1:3,x2:4,y2:5});
  const request=seen.at(-1);
  assert.equal(request.cmd,'drag');
  assert.equal(request.shot,shot);
  assert.match(request.input_id,/^[a-f0-9-]{36}$/);
});


test('Fortnite gameplay intents require exact pins and never fall through to legacy input', async () => {
  seen=[];
  const exact = {hwnd:'101',pid:42,process_started:'123'};
  const click={shot:'w-test',window:exact,x:2,y:3,gameplayIntent:'preview_cell'};
  const drag={shot:'w-test',window:exact,x1:2,y1:3,x2:4,y2:5,button:'right',gameplayIntent:'pan_camera'};
  assert.equal((await cu.cuClick({...click,clicks:2})).isError,true);
  assert.equal((await cu.cuClick({...click,window:undefined})).isError,true);
  assert.equal((await cu.cuDrag({...drag,button:'left'})).isError,true);
  assert.deepEqual(seen,[]);
  reply=()=>({ok:false,error:'unknown cmd'});
  await cu.cuClick(click);
  await cu.cuDrag(drag);
  assert.deepEqual(seen.map(r=>r.cmd),['fortnite_gameplay','fortnite_gameplay']);
  assert.deepEqual(seen.map(r=>[r.intent,r.window]),[['preview_cell',exact],['pan_camera',exact]]);
  assert.match(seen[1].input_id,/^[a-f0-9-]{36}$/);
});

test('guarded Fortnite crop requires an explicit bridge acknowledgment', async () => {
  const window = {...identity, rect:[-100,50,800,600], executable:'FortniteClient-Win64-Shipping.exe'};
  const gameplayGuards={state:[30,20,10,10],targets:[[70,80,10,10]]};
  seen=[];
  reply=()=>({...good(),target:'fortnite',window});
  const options={target:'fortnite',shot:'w-prior',roi:[0,0,560,280],gameplayGuards};
  assert.equal((await cu.cuScreenshot(options)).isError,true);
  assert.deepEqual(seen[0].gameplay_guards,gameplayGuards);
  reply=()=>({...good(),target:'fortnite',window,gameplay_guards:true});
  const guarded=await cu.cuScreenshot(options);
  assert.equal(guarded.isError,false);
  assert.equal(JSON.parse(guarded.content[0].text).gameplay_guards,true);
});
