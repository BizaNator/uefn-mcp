#!/usr/bin/env node
import {enableEditorPython} from '../src/enable-editor-python.js';
const args=process.argv.slice(2),values={};
const keys={'--approval-file':'approvalFile','--operation-id':'operationId','--url':'url','--timeout-ms':'timeoutMs','--readiness-only':'readinessOnly'};
let invalid=false;
for(let i=0;i<args.length;i+=2){
 const k=Object.hasOwn(keys,args[i])?keys[args[i]]:null,value=args[i+1];
 if(!k||Object.hasOwn(values,k)||!value||(k==='readinessOnly'&&!['true','false'].includes(value))){invalid=true;break;}
 values[k]=k==='readinessOnly'?value==='true':k==='timeoutMs'?Number(value):value;
}
const result=invalid?{ok:false,attempted:false,uncertain:false,error:'Invalid activation arguments',retryAllowed:false}:await enableEditorPython(values);
console.log(JSON.stringify(result));process.exitCode=result.ok?0:1;
