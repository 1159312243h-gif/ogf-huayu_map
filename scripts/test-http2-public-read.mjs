import assert from "node:assert/strict";
import http2 from "node:http2";
import {once} from "node:events";
import {gzipSync} from "node:zlib";
import {readHttp2Resource,createHttp2PublicReader} from "./lib/http2-public-read.mjs";
let sessionCount=0;const receiveWindows=[];
const payload=gzipSync('{"value":2}'),sessions=new Set(),server=http2.createServer();
server.on("session",s=>{sessionCount++;sessions.add(s);s.on("close",()=>sessions.delete(s));});
server.on("stream",(stream,headers)=>{receiveWindows.push({stream:stream.session.remoteSettings.initialWindowSize,connection:stream.session.state.remoteWindowSize});stream.on("error",()=>{});if(headers[":path"]==="/post"){let body="";stream.setEncoding("utf8");stream.on("data",chunk=>body+=chunk);stream.on("end",()=>{if(stream.destroyed)return;stream.respond({":status":200,"content-type":"application/json"});stream.end(JSON.stringify({method:headers[":method"],body}));});return;}if(headers[":path"]==="/stall"){stream.respond({":status":200});stream.write("{");return;}if(headers[":path"]==="/redirect"){stream.respond({":status":302,location:"/data"});stream.end();return;}stream.respond({":status":200,"content-encoding":"gzip","content-length":String(payload.length)});if(headers[":path"]==="/retire")stream.session.goaway();stream.end(payload);});
server.listen(0,"127.0.0.1");await once(server,"listening");const origin="http://127.0.0.1:"+server.address().port;
try{
 const r=await readHttp2Resource(origin+"/data",{timeoutMs:1000});assert.equal(r.status,200);assert.deepEqual(r.bytes,payload);assert.equal(r.metrics.engine,"http2");assert.equal(receiveWindows[0].stream,1024*1024);assert.ok(receiveWindows[0].connection>=1024*1024,"bounded receive window supports high-latency bulk transfer");
 await assert.rejects(readHttp2Resource(origin+"/stall",{timeoutMs:500,idleMs:30}),e=>e.code==="READ_IDLE");
 await assert.rejects(readHttp2Resource(origin+"/redirect",{timeoutMs:500}),e=>e.code==="REDIRECT_REJECTED");
 await assert.rejects(readHttp2Resource(origin+"/data",{timeoutMs:500,maxBytes:2}),e=>e.code==="READ_LIMIT");
 const controller=new AbortController(),p=readHttp2Resource(origin+"/stall",{timeoutMs:500,signal:controller.signal});setTimeout(()=>controller.abort(),10);await assert.rejects(p,e=>e.name==="AbortError");
 const pool=createHttp2PublicReader({origin});const before=sessionCount;
 await assert.rejects(pool.read(origin+"/post",{method:"DELETE",timeoutMs:1000}),e=>e.code==="INVALID_HTTP2_METHOD");assert.equal(sessionCount,before,"invalid methods must not open a session");
 try{
  const first=await pool.read(origin+"/data",{timeoutMs:1000});const second=await pool.read(origin+"/data",{timeoutMs:1000});
  assert.deepEqual(first.bytes,payload);assert.deepEqual(second.bytes,payload);assert.equal(first.metrics.reusedConnection,false);assert.equal(second.metrics.reusedConnection,true);assert.equal(second.metrics.connectMs,0);assert.equal(sessionCount-before,1,"healthy sequential reads share one TLS/session");
  const post=await pool.read(origin+"/post",{method:"POST",body:"single-fixture-body",timeoutMs:1000});assert.deepEqual(JSON.parse(post.bytes),{method:"POST",body:"single-fixture-body"});assert.equal(post.metrics.reusedConnection,true);assert.equal(sessionCount-before,1,"single POST keeps its exact body on the healthy fixed-origin connection");
  await assert.rejects(pool.read("https://other.test/data",{timeoutMs:1000}),e=>e.code==="HTTP2_ORIGIN_MISMATCH");
  await assert.rejects(pool.read(origin+"/stall",{timeoutMs:500,idleMs:30}),e=>e.code==="READ_IDLE");
  await assert.rejects(pool.read(origin+"/post",{method:"POST",body:{invalid:true},timeoutMs:1000}),e=>e.code==="ERR_INVALID_ARG_TYPE");
  const recovered=await pool.read(origin+"/data",{timeoutMs:1000});assert.equal(recovered.metrics.reusedConnection,false,"a failed connection cannot be reused");
  await pool.read(origin+"/retire",{timeoutMs:1000});const next=await pool.read(origin+"/data",{timeoutMs:1000});assert.equal(next.metrics.reusedConnection,false,"GOAWAY retires the session without accepting partial bytes");
  const paused=pool.read(origin+"/stall",{timeoutMs:500,idleMs:60});const independent=await pool.read(origin+"/data",{timeoutMs:1000});assert.deepEqual(independent.bytes,payload);await assert.rejects(paused,e=>e.code==="READ_IDLE");
 }finally{pool.close();}
 console.log("HTTP/2 public read passed: actual multiplexed protocol, raw gzip bytes, frame completion, stalled stream cancellation, limits, redirect refusal and total deadline.");
}finally{for(const s of sessions)s.destroy();await new Promise(resolve=>server.close(resolve));}

