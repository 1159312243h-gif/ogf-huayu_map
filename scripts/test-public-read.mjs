import assert from "node:assert/strict";
import http from "node:http";
import {once} from "node:events";
import {gzipSync} from "node:zlib";
import {readPublicResource,jsonBody} from "./lib/public-read.mjs";

const read=(url,options={})=>readPublicResource(url,{...options,systemRead:null});
const hits=new Map(),sockets=new Set(),server=http.createServer((req,res)=>{
 const key=req.url;hits.set(key,(hits.get(key)||0)+1);const n=hits.get(key);
 if(key==="/stall"&&n===1){res.writeHead(200,{"Content-Length":100});res.write("{");return;}
 if(key==="/reset"&&n===1){res.writeHead(200,{"Content-Length":100});res.write("{");setTimeout(()=>res.destroy(),5);return;}
 if(key==="/busy"&&n===1){res.writeHead(503);res.end("busy");return;}
 if(key==="/retry-wait"){res.writeHead(429,{"Retry-After":"1"});res.end("busy");return;}
 if(key==="/denied"){res.writeHead(403);res.end("{}");return;}
 if(key==="/redirect"){res.writeHead(302,{Location:"/ok"});res.end();return;}
 if(key==="/large"){res.end("x".repeat(400));return;}
 if(key==="/slow-progress"){res.writeHead(200);res.write('{"value":');setTimeout(()=>res.end('4,"resumed":true}'),6500);return;}
 if(key==="/forever"){res.writeHead(200);res.write("{");return;}
 if(key==="/gzip"){res.setHeader("Content-Encoding","gzip");res.end(gzipSync('{"sourceTime":"2026-11-30T01:00:00Z","value":4}'));return;}
 res.end('{"sourceTime":"2026-11-30T01:00:00Z","value":4}');
});
server.on("connection",s=>{sockets.add(s);s.on("close",()=>sockets.delete(s));});
server.listen(0,"127.0.0.1");await once(server,"listening");const origin="http://127.0.0.1:"+server.address().port;
try{
 for(const route of ["/stall","/reset","/busy"]){const records=[],r=await read(origin+route,{idleMs:30,timeoutMs:1000,onAttempt:v=>records.push(v)});assert.equal(jsonBody(r).value,4);assert.equal(records.length,2);assert.equal(hits.get(route),2);assert.ok(records[0].error||records[0].http===503);}
 const slowStart=performance.now();const slow=await read(origin+"/slow-progress",{timeoutMs:18000});assert.equal(jsonBody(slow).resumed,true);assert.ok(performance.now()-slowStart>=6400,"the server actually paused for more than six seconds");assert.equal(hits.get("/slow-progress"),1,"a 6.5-second recoverable pause must not restart a progressing transfer");
 const zipped=await read(origin+"/gzip");assert.equal(jsonBody(zipped).sourceTime,"2026-11-30T01:00:00Z");assert.equal(zipped.bytes[0],31,"keep exact wire bytes for published hashes");
 const denied=await read(origin+"/denied");assert.equal(denied.status,403);assert.equal(hits.get("/denied"),1);
 await assert.rejects(readPublicResource(origin+"/redirect"),e=>e.code==="REDIRECT_REJECTED");assert.equal(hits.get("/redirect"),1);
 await assert.rejects(readPublicResource(origin+"/large",{maxBytes:20}),e=>e.code==="READ_LIMIT");assert.equal(hits.get("/large"),1);
 const at=Date.now();await assert.rejects(readPublicResource(origin+"/forever",{idleMs:200,timeoutMs:70}),e=>e.code==="READ_DEADLINE");assert.ok(Date.now()-at<250,"total deadline never restarts");
 const waitingController=new AbortController(),waitingStart=Date.now();
 const waiting=read(origin+"/retry-wait",{signal:waitingController.signal,timeoutMs:2000});setTimeout(()=>waitingController.abort(),30);
 await assert.rejects(waiting,e=>e.name==="AbortError");assert.ok(Date.now()-waitingStart<400,"cancellation interrupts Retry-After waiting");assert.equal(hits.get("/retry-wait"),1);
 const controller=new AbortController(),cancel=read(origin+"/forever",{signal:controller.signal,idleMs:500,timeoutMs:1000});setTimeout(()=>controller.abort(),10);await assert.rejects(cancel,e=>e.name==="AbortError");
 let h2Posts=0;const noReplay=await readPublicResource("https://ogf-atlas.pages.dev/api/auth/login",{method:"POST",body:"{}",http2Read:async(url,options)=>{h2Posts++;assert.equal(options.method,"POST");assert.equal(options.body,"{}");return {status:503,headers:new Headers(),bytes:Buffer.from("{}")};}});assert.equal(noReplay.status,503);assert.equal(h2Posts,1,"HTTP/2 POST is sent once even on a transient response");
 await read(origin+"/write",{method:"POST",body:"{}"});assert.equal(hits.get("/write"),1,"POST cannot repeat");
 await assert.rejects(readPublicResource(origin+"/ok",{headers:{Authorization:"secret"}}),e=>e.code==="PRIVATE_HEADER_NOT_ALLOWED");
 console.log("Public read passed: real partial/stalled streams, fresh connections, bounded retries/deadlines, gzip wire bytes, HTTP/redirect/size/cancellation guards and no write retries.");
}finally{for(const s of sockets)s.destroy();await new Promise(resolve=>server.close(resolve));}

