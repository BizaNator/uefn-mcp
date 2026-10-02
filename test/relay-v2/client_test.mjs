import { readFile } from 'node:fs/promises';
import net from 'node:net';
import assert from 'node:assert/strict';
const code = await readFile(new URL('../../client/relay-v2/editor-request-client.js', import.meta.url), 'utf8');
const {runEditorRequest, runEditorPython} = await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));
await assert.rejects(runEditorPython('save_all()'), /untyped exec disabled/);
await assert.rejects(runEditorRequest('save_all'), /typed operation/);
const seen=[];
const server=net.createServer(socket=>{
  socket.on('data',d=>{
    const request=JSON.parse(d.toString()); seen.push(request);
    if(request.command==='cancel') socket.end(JSON.stringify({request_id:request.request_id,state:'cancelled'})+'\n');
  });
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const port=server.address().port;
await assert.rejects(runEditorRequest('save_assets',['/Owned'],{timeoutMs:40,port,requestId:'timeout-test'}), /timed out/);
await new Promise(resolve=>setTimeout(resolve,40));
assert.equal(seen[0].protocol,2); assert.equal(seen[1].command,'cancel'); assert.equal(seen[1].request_id,'timeout-test');
await new Promise(resolve=>server.close(resolve));
console.log('client controls PASS: untyped/unsupported denied; timeout sends matching cancellation ID');
