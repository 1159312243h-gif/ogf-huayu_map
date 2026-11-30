import http from "node:http";
import https from "node:https";
import {gunzipSync} from "node:zlib";
import {systemPublicRead} from "./system-public-read.mjs";
import {readHttp2Resource} from "./http2-public-read.mjs";

const transient = new Set(["ECONNRESET","ECONNREFUSED","EPIPE","ETIMEDOUT","EAI_AGAIN","ENETUNREACH","EHOSTUNREACH","READ_IDLE","READ_CONNECT","ERR_HTTP2_ERROR","ERR_HTTP2_INVALID_SESSION","ERR_HTTP2_STREAM_ERROR","ERR_HTTP2_STREAM_CANCEL","ERR_HTTP2_SESSION_ERROR","ERR_HTTP2_GOAWAY_SESSION","ERR_SSL_NO_APPLICATION_PROTOCOL"]);
const retryStatus = new Set([408,429,500,502,503,504]);
const failure=(code,phase)=>Object.assign(new Error(code),{code,phase});
export function decodedBody(bytes,limit=128*1024*1024){
  return bytes[0]===31&&bytes[1]===139 ? gunzipSync(bytes,{maxOutputLength:limit}) : bytes;
}
export function jsonBody(result){return JSON.parse(decodedBody(result.bytes).toString("utf8"));}
export async function readPublicResource(input,{method="GET",headers={},body,timeoutMs=30000,idleMs=Math.min(15000,Math.max(20,timeoutMs/2)),
  connectMs=10000,maxBytes=32*1024*1024,signal,attempts=2,onAttempt=()=>{},http2Read=readHttp2Resource,systemRead=process.platform==="win32"?systemPublicRead:null}={}){
  const url=new URL(input),local=["127.0.0.1","localhost","[::1]"].includes(url.hostname);
  if(url.username||url.password||!(url.protocol==="https:"||url.protocol==="http:"&&local))throw failure("INVALID_PUBLIC_URL","configuration");
  const normalized=new Headers(headers);
  if(["authorization","cookie","proxy-authorization"].some(k=>normalized.has(k)))throw failure("PRIVATE_HEADER_NOT_ALLOWED","configuration");
  if(!["GET","POST"].includes(method)||!Number.isFinite(timeoutMs)||timeoutMs<=0||!Number.isSafeInteger(maxBytes)||maxBytes<=0)throw failure("INVALID_READ_OPTIONS","configuration");
  signal?.throwIfAborted();
  const deadline=Date.now()+timeoutMs,records=[];
  for(let number=1;number<=Math.min(method==="GET"?attempts:1,3);number++){
    signal?.throwIfAborted();
    const record={attempt:number,resource:url.origin+url.pathname,method,bytes:0,phase:"connect",engine:"node"},start=Date.now();
    let result,error;
    try{result=await (url.origin==="https://ogf-atlas.pages.dev"&&number===1
      ? http2Read(input,{method,body,timeoutMs:Math.max(1,deadline-Date.now()),idleMs,connectMs,maxBytes,signal,headers:Object.fromEntries(normalized)}).then(value=>{Object.assign(record,value.metrics);return value;})
      : systemRead&&number>1&&method==="GET"&&url.protocol==="https:"&&![...normalized].length
      ? systemRead(input,{timeoutMs:Math.max(1,deadline-Date.now()),idleMs,maxBytes,signal}).then(value=>{Object.assign(record,value.metrics);return value;})
      : new Promise((resolve,reject)=>{
      let settled=false,response,totalTimer,idleTimer,connectTimer;
      const finish=(cause,value)=>{
        if(settled)return;settled=true;
        clearTimeout(totalTimer);clearTimeout(idleTimer);clearTimeout(connectTimer);signal?.removeEventListener("abort",abort);
        if(cause){request.destroy();response?.destroy();reject(cause);}else resolve(value);
      };
      const abort=()=>finish(signal.reason||failure("CANCELLED",record.phase));
      const resetIdle=()=>{clearTimeout(idleTimer);idleTimer=setTimeout(()=>finish(failure("READ_IDLE","body")),idleMs);};
      const remaining=deadline-Date.now();if(remaining<=0){reject(failure("READ_DEADLINE",record.phase));return;}
      const request=(url.protocol==="https:"?https:http).request(url,{
        method,agent:false,headers:{"Accept":"application/json","Accept-Encoding":"gzip",...Object.fromEntries(normalized)},
      },r=>{
        response=r;record.phase="body";record.headerMs=Date.now()-start;record.http=r.statusCode;clearTimeout(connectTimer);resetIdle();
        if(r.statusCode>=300&&r.statusCode<400){finish(failure("REDIRECT_REJECTED","headers"));return;}
        const chunks=[];r.on("data",chunk=>{
          record.bytes+=chunk.length;
          if(record.bytes>maxBytes){finish(failure("READ_LIMIT","body"));return;}
          chunks.push(chunk);resetIdle();
        });
        r.on("aborted",()=>finish(failure("ECONNRESET","body")));
        r.on("error",e=>finish(Object.assign(e,{phase:"body"})));
        r.on("end",()=>{
          if(!r.complete){finish(failure("ECONNRESET","body"));return;}
          finish(null,{status:r.statusCode,headers:new Headers(r.headers),bytes:Buffer.concat(chunks,record.bytes)});
        });
      });
      request.on("socket",socket=>{
        const ready=()=>{clearTimeout(connectTimer);record.phase="headers";record.connectMs=Date.now()-start;};
        socket.once(url.protocol==="https:"?"secureConnect":"connect",ready);
      });
      request.on("error",e=>finish(Object.assign(e,{phase:record.phase})));
      signal?.addEventListener("abort",abort,{once:true});
      connectTimer=setTimeout(()=>finish(failure("READ_CONNECT","connect")),Math.min(connectMs,remaining));
      totalTimer=setTimeout(()=>finish(failure("READ_DEADLINE",record.phase)),remaining);
      if(signal?.aborted){abort();return;}
      request.end(body);
    }));}catch(e){error=e;if(e.metrics)Object.assign(record,e.metrics);}
    record.durationMs=Date.now()-start;record.error=error?.code||error?.name;if(error?.phase)record.phase=error.phase;records.push(record);onAttempt({...record});
    signal?.throwIfAborted();
    const retryable=error?transient.has(error.code):retryStatus.has(result.status);
    const left=deadline-Date.now();
    if(method==="GET"&&retryable&&number<Math.min(attempts,3)&&left>250){
      const hint=result?.headers.get("retry-after"),seconds=hint==null?NaN:Number(hint),delay=Number.isFinite(seconds)&&seconds>=0?seconds*1000:Number.isFinite(Date.parse(hint))?Math.max(0,Date.parse(hint)-Date.now()):150;
      if(delay+250<left){await new Promise((resolve,reject)=>{
        const cancelled=()=>{clearTimeout(timer);signal?.removeEventListener("abort",cancelled);reject(signal.reason);};
        const timer=setTimeout(()=>{signal?.removeEventListener("abort",cancelled);resolve();},delay);
        signal?.addEventListener("abort",cancelled,{once:true});if(signal?.aborted)cancelled();
      });continue;}
    }
    if(error)throw Object.assign(failure(error.code||"READ_FAILED",error.phase||record.phase),{attempts:records});
    return {...result,attempts:records};
  }
  throw failure("READ_DEADLINE","connect");
}

