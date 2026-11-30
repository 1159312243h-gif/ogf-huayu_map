import assert from "node:assert/strict";
import {gzipSync} from "node:zlib";
import {systemPublicRead} from "./lib/system-public-read.mjs";
const payload=gzipSync('{"sourceTime":"2026-11-30T01:00:00Z"}');
function frame(meta,bytes=payload){const header=Buffer.from(JSON.stringify({status:200,headers:{"content-encoding":"gzip"},bytes:bytes.length,...meta})),length=Buffer.alloc(4);length.writeUInt32LE(header.length);return Buffer.concat([length,header,bytes]);}
let calls=0;
const execute=async(binary,args,options)=>{calls++;assert.equal(binary,"pwsh");assert.equal(options.windowsHide,true);assert.equal(options.env.HUAYU_PUBLIC_URL,"https://ogf-atlas.pages.dev/test");assert.ok(!args.includes("--insecure"));return {stdout:frame({})};};
const result=await systemPublicRead("https://ogf-atlas.pages.dev/test",{timeoutMs:1000,idleMs:100,maxBytes:1024},execute);assert.deepEqual(result.bytes,payload);assert.equal(result.headers.get("content-encoding"),"gzip");assert.equal(calls,1);
await assert.rejects(systemPublicRead("https://name:secret@example.org/",{timeoutMs:1000,idleMs:100,maxBytes:1024},execute),e=>e.code==="INVALID_PUBLIC_URL");assert.equal(calls,1);
await assert.rejects(systemPublicRead("https://ogf-atlas.pages.dev/test",{timeoutMs:1000,idleMs:100,maxBytes:1024},async()=>({stdout:frame({status:302})})),e=>e.code==="REDIRECT_REJECTED");
await assert.rejects(systemPublicRead("https://ogf-atlas.pages.dev/test",{timeoutMs:1000,idleMs:100,maxBytes:1024},async()=>({stdout:frame({bytes:1})})),e=>e.code==="SYSTEM_READ_ENVELOPE");
console.log("System public read passed: unchanged raw gzip bytes/headers, bounded framing, hidden process, trusted TLS, redirect rejection and no URL credentials.");


await assert.rejects(systemPublicRead("https://ogf-atlas.pages.dev/test",{timeoutMs:1000,idleMs:100,maxBytes:1024},async()=>({stdout:frame({error:"READ_IDLE",phase:"body",bytes:12,headerMs:10,http:200},Buffer.alloc(0))})),e=>e.code==="READ_IDLE"&&e.metrics.bytes===12&&e.metrics.http===200);
