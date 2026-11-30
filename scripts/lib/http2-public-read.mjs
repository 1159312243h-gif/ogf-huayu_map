import http2 from "node:http2";
const failure=(code,phase)=>Object.assign(new Error(code),{code,phase});
function publicUrl(input){
 const url=new URL(input),local=["localhost","127.0.0.1","[::1]"].includes(url.hostname);
 if(url.username||url.password||!(url.protocol==="https:"||url.protocol==="http:"&&local))throw failure("INVALID_HTTP2_URL","configuration");
 return url;
}
function sessionAt(origin){
 const session=http2.connect(origin,{settings:{initialWindowSize:1024*1024}});session.on("error",()=>{});
 session.once("connect",()=>{if(session.destroyed||session.closed)return;try{session.setLocalWindowSize(2*1024*1024);}catch(error){session.destroy(error);}});
 return session;
}
function readSession(input,{method="GET",body,timeoutMs,idleMs=6000,connectMs=10000,maxBytes=32*1024*1024,signal,headers:requestHeaders={}},session,{owned,reused}){
 const url=publicUrl(input);if(!["GET","POST"].includes(method))throw failure("INVALID_HTTP2_METHOD","configuration");signal?.throwIfAborted();
 return new Promise((resolve,reject)=>{
  const start=Date.now(),metrics={engine:"http2",phase:reused?"headers":"connect",bytes:0,reusedConnection:reused};
  let stream,done=false,idle,total,connect;
  const finish=(cause,value)=>{
   if(done)return;done=true;clearTimeout(total);clearTimeout(connect);clearTimeout(idle);
   signal?.removeEventListener("abort",abort);session.removeListener("connect",ready);session.removeListener("error",sessionError);session.removeListener("close",closed);
   if(cause){stream?.close(http2.constants.NGHTTP2_CANCEL);session.destroy();reject(Object.assign(cause,{metrics:{...metrics}}));}
   else{if(owned)session.close();resolve(value);}
  };
  const abort=()=>finish(signal.reason||failure("CANCELLED",metrics.phase));
  const sessionError=error=>finish(Object.assign(error,{phase:metrics.phase}));
  const closed=()=>finish(failure("ECONNRESET",metrics.phase));
  const reset=()=>{clearTimeout(idle);idle=setTimeout(()=>finish(failure("READ_IDLE","body")),idleMs);};
  const ready=()=>{
   if(done)return;clearTimeout(connect);metrics.phase="headers";metrics.connectMs=reused?0:Date.now()-start;
   try{stream=session.request({":method":method,":path":url.pathname+url.search,accept:"application/json","accept-encoding":"gzip",...requestHeaders});}catch(error){finish(error);return;}
   let status,headers;const chunks=[];
   stream.on("response",values=>{
    if(done)return;status=Number(values[":status"]);headers=new Headers(Object.entries(values).filter(([key])=>!key.startsWith(":")));
    metrics.http=status;metrics.headerMs=Date.now()-start;metrics.phase="body";reset();
    if(status>=300&&status<400)finish(failure("REDIRECT_REJECTED","headers"));
   });
   stream.on("data",chunk=>{if(done)return;metrics.bytes+=chunk.length;if(metrics.bytes>maxBytes){finish(failure("READ_LIMIT","body"));return;}chunks.push(chunk);reset();});
   stream.on("aborted",()=>finish(failure("ECONNRESET","body")));
   stream.on("error",error=>finish(Object.assign(error,{phase:metrics.phase})));
   stream.on("end",()=>{
    if(done)return;if(stream.rstCode||!status){finish(failure("ECONNRESET","body"));return;}
    const length=headers.get("content-length");if(length!==null&&Number(length)!==metrics.bytes){finish(failure("ECONNRESET","body"));return;}
    finish(null,{status,headers,bytes:Buffer.concat(chunks,metrics.bytes),metrics});
   });
   try{stream.end(body);}catch(error){finish(error);}
  };
  total=setTimeout(()=>finish(failure("READ_DEADLINE",metrics.phase)),timeoutMs);
  connect=setTimeout(()=>finish(failure("READ_CONNECT","connect")),Math.min(connectMs,timeoutMs));
  signal?.addEventListener("abort",abort,{once:true});session.on("error",sessionError);session.once("close",closed);
  if(signal?.aborted){abort();return;}
  if(session.destroyed||session.closed){finish(failure("ECONNRESET","connect"));return;}
  if(session.connecting)session.once("connect",ready);else ready();
 });
}
export function readHttp2Resource(input,options={}){
 const url=publicUrl(input);if(!["GET","POST"].includes(options.method||"GET"))throw failure("INVALID_HTTP2_METHOD","configuration");options.signal?.throwIfAborted();return readSession(input,options,sessionAt(url.origin),{owned:true,reused:false});
}
// Reuse only an idle, healthy connection to one fixed public origin. Parallel
// reads use separate connections; failed, closed and GOAWAY sessions retire.
export function createHttp2PublicReader({origin="https://ogf-atlas.pages.dev",keepAliveMs=30000}={}){
 origin=publicUrl(origin).origin;let current=null;
 const retire=value=>{value.unusable=true;clearTimeout(value.timer);if(current===value)current=null;if(!value.active)value.session.destroy();};
 const read=async(input,options={})=>{
  const url=publicUrl(input);if(!["GET","POST"].includes(options.method||"GET"))throw failure("INVALID_HTTP2_METHOD","configuration");if(url.origin!==origin)throw failure("HTTP2_ORIGIN_MISMATCH","configuration");options.signal?.throwIfAborted();
  let value=current;
  if(value?.active)return readHttp2Resource(input,options);
  if(!value||value.unusable||value.session.closed||value.session.destroyed){
   if(value)retire(value);value={session:sessionAt(origin),active:false,unusable:false,used:false,timer:null};current=value;
   const captured=value;value.session.once("goaway",()=>retire(captured));value.session.once("error",()=>retire(captured));value.session.once("close",()=>retire(captured));
  }
  clearTimeout(value.timer);const reused=value.used&&!value.session.connecting;value.used=true;value.active=true;value.session.ref();
  try{return await readSession(input,options,value.session,{owned:false,reused});}
  finally{
   value.active=false;
   if(value.unusable||value.session.closed||value.session.destroyed)retire(value);
   else{value.session.unref();value.timer=setTimeout(()=>retire(value),keepAliveMs);value.timer.unref();}
  }
 };
 return {read,close(){if(current){const value=current;retire(value);value.session.destroy();}}};
}
