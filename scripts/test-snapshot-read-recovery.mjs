import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";
import {gzipSync} from "node:zlib";
const app=(await readFile(new URL("../site/app.js",import.meta.url),"utf8")).replace(/\r\n/gu,"\n");
const body=app.match(/  async function fetchJson\([^]*?\n  \}/u)?.[0];assert.ok(body);
const context=vm.createContext({AbortController,Headers,Response,Blob,ReadableStream,DecompressionStream,TextDecoder,Uint8Array,
 window:{setTimeout,clearTimeout}});
vm.runInContext(body,context);
let calls=0;
context.fetch=async()=>{calls++;return calls===1?new Response(new ReadableStream({start(c){c.enqueue(new TextEncoder().encode("{"));}})):Response.json({sourceTime:"2026-11-30T01:00:00Z",elements:[1]});};
const result=await context.fetchJson("./station-access.json",500);assert.equal(calls,2);assert.equal(result.elements[0],1);
assert.equal(result.sourceTime,"2026-11-30T01:00:00Z");
calls=0;context.fetch=async()=>{calls++;return new Response(new ReadableStream({start(c){c.enqueue(new TextEncoder().encode('{"elements":['));setTimeout(()=>{c.enqueue(new TextEncoder().encode('3]}'));c.close();},80);}}));};
assert.equal((await context.fetchJson("./station-access.json",210)).elements[0],3);assert.equal(calls,1,"a brief recoverable pause keeps the same response and original total deadline");
calls=0;context.fetch=async()=>{calls++;throw new TypeError("network");};
await assert.rejects(context.fetchJson("/api/datasets",500),/network/u);assert.equal(calls,1);
await assert.rejects(context.fetchJson("./station-access.json",500,{method:"POST"}),/network/u);assert.equal(calls,2,"writes do not repeat");
for(const headers of [{Authorization:"private"},new Headers({Authorization:"private"}),[["Authorization","private"]]]){
 calls=0;await assert.rejects(context.fetchJson("./station-access.json",500,{headers}),/network/u);assert.equal(calls,1,"credential headers never repeat");
}
calls=0;context.fetch=async()=>{calls++;return new Response("{}",{status:403});};
await assert.rejects(context.fetchJson("./station-access.json",500),/403/u);assert.equal(calls,1);
calls=0;context.fetch=async()=>{calls++;return new Response("invalid");};
await assert.rejects(context.fetchJson("./station-access.json",500));assert.equal(calls,1,"semantic JSON corruption is not treated as transient truncation");
context.fetch=async()=>new Response(gzipSync('{"elements":[2]}'));
assert.equal((await context.fetchJson("./terrain-preload.json.gz",500)).elements[0],2);
context.fetch=()=>new Promise(()=>{});
const start=Date.now();await assert.rejects(context.fetchJson("./station-access.json",50),e=>e.name==="TimeoutError");assert.ok(Date.now()-start<200,"total deadline survives noncooperative reads");
const controller=new AbortController(),pending=context.fetchJson("./station-access.json",500,{signal:controller.signal});controller.abort();await assert.rejects(pending,e=>e.name==="AbortError");
console.log("Snapshot reads passed: actual shared frontend handler recovers a stalled stream, retains source time/gzip, respects original deadline/cancellation and never repeats APIs, writes, forbidden or invalid data.");
