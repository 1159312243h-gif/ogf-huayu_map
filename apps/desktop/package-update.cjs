"use strict";
const fs=require("node:fs/promises"),path=require("node:path"),crypto=require("node:crypto");
const root="https://github.com/1159312243h-gif/ogf-huayu_map/releases/download/";
function newer(a,b){
  if(![a,b].every(x=>/^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(x)))throw Error("版本号无效");
  const d=a.split(".").map((x,i)=>Number(x)-Number(b.split(".")[i]));
  return (d.find(Boolean)||0)>0;
}
function select(m,platform,arch){
  if(m.schema!=="huayu-app-releases-v1"||!Array.isArray(m.items))throw Error("发布清单无效");
  const f=m.items.find(x=>x.platform===platform&&x.arch===arch);
  if(!f||!/^apps-v\d+\.\d+\.\d+-preview\.\d+$/.test(m.release)||!m.release.startsWith("apps-v"+f.version+"-")||
    !/^[a-f0-9]{64}$/.test(f.sha256)||!Number.isSafeInteger(f.bytes)||f.bytes<1||f.bytes>536870912||
    !/^[\w.-]+$/.test(f.filename)||f.url!==root+m.release+"/"+f.filename||
    (platform==="windows"&&f.filename!=="Huayu-Atlas-"+f.version+"-win-x64.exe"))throw Error("安装包信息无效");
  return f;
}
function checkedUrl(url){
  const u=new URL(url);
  if(u.protocol!=="https:"||u.username||u.password||u.port||!["ogf-atlas.pages.dev","github.com","release-assets.githubusercontent.com","objects.githubusercontent.com"].includes(u.hostname))throw Error("来源无效");
  return u;
}
// Use Chromium's system proxy and DNS without sharing the map's authenticated session.
function systemRead(net,url){
  return new Promise((resolve,reject)=>{
    const request=net.request({url:checkedUrl(url).href,method:"GET",redirect:"manual",credentials:"omit",useSessionCookies:false});
    let hops=0,body;
    const fail=error=>{clearTimeout(timer);reject(error);body?.destroy(error);request.abort();};
    const timer=setTimeout(()=>fail(Error("连接超时")),url.endsWith(".exe")?300000:30000);
    timer.unref();
    request.on("redirect",(_status,_method,target)=>{
      try{checkedUrl(target);if(++hops>2)throw Error("跳转过多");request.followRedirect();}
      catch(error){fail(error);}
    });
    request.on("error",error=>{clearTimeout(timer);reject(error);body?.destroy(error);});
    request.on("response",response=>{
      if(response.statusCode!==200){fail(Error("下载失败"));return;}
      body=response;
      for(const event of ["end","error","close"])response.once(event,()=>clearTimeout(timer));
      resolve({body});
    });
    request.setHeader("Cache-Control","no-cache");
    request.end();
  });
}
async function read(url,net){
  if(net){
    try{return await systemRead(net,url);}catch{/* Retry independently on the direct connection. */}
  }
  for(let n=0;n<3;n++){
    const u=checkedUrl(url);
    const r=await fetch(u,{redirect:"manual",credentials:"omit",cache:"no-store",signal:AbortSignal.timeout(n?300000:30000)});
    if(r.status===200)return r;
    await r.body?.cancel();
    if(![301,302,303,307,308].includes(r.status)||!r.headers.has("location"))break;
    url=r.headers.get("location");
  }
  throw Error("读取失败");
}
async function json(url,net){
  const parts=[];let size=0;
  for await(const b of (await read(url,net)).body){size+=b.length;if(size>131072)throw Error();parts.push(b);}
  return JSON.parse(Buffer.concat(parts).toString());
}
async function save(stream,file,item,progress){
  const hash=crypto.createHash("sha256");let bytes=0;
  const handle=await fs.open(file,"wx",0o600);
  try{
    for await(const b of stream){
      bytes+=b.length;if(bytes>item.bytes)throw Error("文件超长");
      hash.update(b);await handle.writeFile(b);progress(Math.floor(bytes*100/item.bytes));
    }
    await handle.sync();
    if(bytes!==item.bytes||hash.digest("hex")!==item.sha256)throw Error("安装包校验失败");
  }finally{await handle.close();}
}
function create({app,dialog,window,local,version,net}){
  const platform=({win32:"windows",darwin:"macos",linux:"linux"})[process.platform];
  const state={version,phase:"idle",latest:"",notes:"",percent:0};
  let busy,ready,asking=false,notified="";
  const status=()=>({...state,resources:local.updateState,verified:local.updateVerified||0,total:local.updateTotal||0});
  async function check(){
    if(busy)return busy;
    if(ready||asking)return;
    state.phase="checking";
    busy=(async()=>{
      const m=await json("https://ogf-atlas.pages.dev/app-releases.json",net);
      const item=select(m,platform,process.arch);
      state.latest=item.version;state.notes=String(m.notes||"").slice(0,500);
      if(!newer(item.version,version)){state.phase="current";return;}
      if(platform!=="windows"){state.phase="manual";return;}
      const remote=select(await json(root+m.release+"/app-releases.json",net),platform,process.arch);
      if(remote.url!==item.url||remote.sha256!==item.sha256||remote.bytes!==item.bytes)throw Error();
      state.phase="downloading";state.percent=0;
      const dir=path.join(app.getPath("userData"),"native-update");
      await fs.mkdir(dir,{recursive:true});
      const file=path.join(dir,item.sha256+".exe");
      const valid=async()=>{const stat=await fs.lstat(file);return stat.isFile()&&stat.size===item.bytes&&crypto.createHash("sha256").update(await fs.readFile(file)).digest("hex")===item.sha256;};
      if(!await valid().catch(()=>false)){
        const part=file+"."+crypto.randomUUID()+".part";
        try{
          await save((await read(item.url,net)).body,part,item,p=>{state.percent=p;if(!window.isDestroyed())window.setProgressBar(p/100);});
          await fs.rename(part,file);
        }finally{await fs.rm(part,{force:true});if(!window.isDestroyed())window.setProgressBar(-1);}
      }
      ready={file,valid};state.phase="ready";state.percent=100;
    })().catch(()=>{state.phase="failed";}).finally(()=>{busy=null;});
    return busy;
  }
  async function confirm(kind){
    if(asking||window.isDestroyed()||!window.isFocused())return;
    const install=kind==="install";
    if(install?!ready:local.updateState!=="ready-on-restart")return;
    asking=true;
    try{
      const answer=await dialog.showMessageBox(window,{type:"question",title:"华域地图更新",message:install?"安装华域地图 "+state.latest+"？":"地图程序已准备好，立即重启更新？",detail:(install?"已核对 GitHub 测试包，安装程序未签名。请按安装向导完成升级。\n":"")+"请先保存正在编辑的内容。",buttons:[install?"退出并安装":"立即重启更新","稍后"],defaultId:1,cancelId:1});
      if(answer.response!==0)return;
      if(install){
        if(!await ready.valid())throw Error();
        const child=require("node:child_process").spawn(ready.file,[],{detached:true,stdio:"ignore",shell:false});
        await new Promise((ok,fail)=>{child.once("error",fail);child.once("spawn",ok);});child.unref();
      }else app.relaunch();
      app.quit();
    }catch{ready=null;state.phase="failed";}finally{asking=false;}
  }
  function notify(){
    if(!asking&&!window.isDestroyed()&&window.isFocused()&&(ready||local.updateState==="ready-on-restart")){
      const key=ready?state.latest:local.readyRevision;
      if(key!==notified){notified=key;void confirm(ready?"install":"restart");}
    }
  }
  function start(){
    // A large installer or a blocked mirror must not delay map activation.
    void local.checkForUpdate().then(notify).catch(()=>{});
    void check().then(notify).catch(()=>{});
  }
  return {start,notify,handle(request){
    if(request.method!=="POST"||request.headers.get("Origin")!=="https://ogf-atlas.pages.dev"||request.headers.get("X-Huayu-Update")!=="1")return new Response(null,{status:403});
    const action=new URL(request.url).searchParams.get("action");
    if(action==="check")start();
    if(action==="install"||action==="restart")void confirm(action);
    return Response.json(status(),{headers:{"Cache-Control":"no-store"}});
  }};
}
module.exports={newer,select,save,create,systemRead};
