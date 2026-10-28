#!/usr/bin/env node
import {enableEditorPython} from '../src/enable-editor-python.js';
const args=process.argv.slice(2),values={};
const keys={'--approval-file':'approvalFile','--operation-id':'operationId','--url':'url','--timeout-ms':'timeoutMs'};
let invalid=false;
for(let i=0;i<args.length;i+=2){const k=keys[args[i]];if(!k||values[k]!==undefined||!args[i+1]){invalid=true;break;}values[k]=k==='timeoutMs'?Number(args[i+1]):args[i+1];}
const result=invalid?{ok:false,attempted:false,uncertain:false,error:'Invalid activation arguments',retryAllowed:false}:await enableEditorPython(values);
console.log(JSON.stringify(result));process.exitCode=result.ok?0:1;
