(function(root) {
  "use strict";
  const doc=root.document, android=root.huayuNative, ios=root.webkit?.messageHandlers?.huayuNative;
  const desktop=root.huayuDesktop?.platform;
  const mobile=Boolean(android?.postMessage||ios?.postMessage);
  const platform=android?.postMessage?"android":ios?.postMessage?"ios":({win32:"windows",darwin:"macos",linux:"linux"}[desktop]||desktop||"web");
  const programVersion=doc.getElementById("software-update")?.dataset?.programVersion||"";
  let updateStatus={};
  let cacheStatus={ready:false,revision:null};
  const pending=new Map();let serial=0,installPrompt=null,saving=false;
  const installed=()=>Boolean(desktop||mobile||root.matchMedia?.("(display-mode: standalone)").matches||root.navigator?.standalone);
  const report=(message)=>{const el=doc.getElementById("app-install-status");if(el)el.textContent=message;root.HuayuAtlas?.showToast?.(message);};
  function status() {return {platform,programVersion,installedVersion:root.huayuDesktop?.version||null,...updateStatus,installed:installed(),native:mobile||Boolean(desktop),canPromptInstall:Boolean(installPrompt),
    nativeFileSave:mobile||Boolean(desktop),onlineRequired:true,accountService:"existing-same-origin",automaticInstall:false,localAssets:Boolean(root.huayuDesktop?.localAssets||root.huayuAndroid?.localAssets||cacheStatus.ready),
    assetRevision:root.huayuDesktop?.assetRevision||cacheStatus.revision||root.huayuAndroid?.assetRevision||null,bundledPublicData:Boolean(root.huayuDesktop?.bundledPublicData||root.huayuAndroid?.bundledPublicData),
    offlineProgramReady:Boolean(root.huayuDesktop?.localAssets||root.huayuAndroid?.localAssets||cacheStatus.ready),sharedData:"live-api",
    programUpdates:root.huayuDesktop?.localAssets?"verified-on-restart":cacheStatus.ready?"complete-cache-on-restart":"online-page"};}
  function receive(value) {
    let message;try{message=typeof value==="string"?JSON.parse(value):value;}catch{return;}
    const task=pending.get(message?.id);if(!task)return;pending.delete(message.id);root.clearTimeout(task.timer);
    if(message.ok)task.resolve(message.result);else task.reject(Error(message.error||"文件保存失败"));
  }
  if(android?.postMessage)android.onmessage=event=>receive(event.data);
  function callNative(action,fields={}) {
    const message={id:"export-"+(++serial),action,...fields};
    if(ios?.postMessage)return ios.postMessage(message).then(reply=>{
      if(!reply?.ok)throw Error(reply?.error||"文件保存失败");return reply.result;
    });
    return new Promise((resolve,reject)=>{
      const timer=root.setTimeout(()=>{pending.delete(message.id);reject(Error("保存窗口等待超时，请重试"));},action==="finish"?600000:30000);
      pending.set(message.id,{resolve,reject,timer});
      try{android.postMessage(JSON.stringify(message));}catch(error){root.clearTimeout(timer);pending.delete(message.id);reject(error);}
    });
  }
  const filename=value=>String(value||"华域地图数据").replace(/[\\/:*?"<>|\u0000-\u001f]/gu,"-").replace(/^\.+/u,"").slice(0,120)||"华域地图数据";
  async function saveBlob(blob,name) {
    if(!mobile)return false;
    if(saving)throw Error("请先完成当前文件的保存");
    if(!(blob instanceof Blob))throw Error("导出文件尚未生成");
    saving=true;let token;
    try{
      token=await callNative("begin",{name:filename(name),mime:blob.type||"application/octet-stream",size:blob.size});
      for(let offset=0;offset<blob.size;offset+=196608){
        const bytes=new Uint8Array(await blob.slice(offset,offset+196608).arrayBuffer());
        let binary="";for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
        await callNative("chunk",{token,data:root.btoa(binary)});
      }
      const result=await callNative("finish",{token});
      report(result?.cancelled?"已取消保存":"文件已保存");return true;
    }catch(error){if(token)try{await callNative("cancel",{token});}catch{}throw error;}
    finally{saving=false;}
  }
  async function saveAnchor(anchor) {
    try {
      const url=new URL(anchor.href,root.location.href);
      if(url.origin!==root.location.origin&&!["blob:","data:"].includes(url.protocol))throw Error("请在浏览器打开外部下载链接");
      if(url.protocol==="blob:"&&!url.href.startsWith("blob:"+root.location.origin+"/"))throw Error("下载来源无效");
      const response=await root.fetch(url.href,{credentials:"same-origin",cache:"no-store"});
      if(!response.ok)throw Error("下载失败（"+response.status+"）");
      await saveBlob(await response.blob(),anchor.download);
    }catch(error){report(error.message||"保存失败，请重试");}
  }
  if(mobile&&root.HTMLAnchorElement){
    const original=root.HTMLAnchorElement.prototype.click;
    root.HTMLAnchorElement.prototype.click=function(){
      if(this.download&&this.href){void saveAnchor(this);return;}
      return original.apply(this,arguments);
    };
    doc.addEventListener("click",event=>{
      const anchor=event.target.closest?.("a[download]");
      if(anchor?.href){event.preventDefault();void saveAnchor(anchor);}
    },true);
  }
  async function install() {
    if(installed()){report("已在应用窗口中运行");return {status:"installed"};}
    if(!installPrompt){report((/iPad|iPhone|iPod/u.test(root.navigator.userAgent)||(root.navigator.platform==="MacIntel"&&root.navigator.maxTouchPoints>1))?"在 Safari 的分享菜单选择“添加到主屏幕”":"在浏览器菜单选择“安装华域地图”或“安装此网站为应用”");return {status:"manual"};}
    const prompt=installPrompt;installPrompt=null;render();await prompt.prompt();
    const choice=await prompt.userChoice;report(choice.outcome==="accepted"?"已提交安装请求":"已取消安装");render();return {status:choice.outcome};
  }
  function render(){
    const button=doc.getElementById("app-install");if(button)button.textContent=installed()?"应用已安装":"安装到设备";
    const label=doc.getElementById("app-install-status");if(label&&!label.textContent)label.textContent=installed()?(root.huayuDesktop?.localAssets?"本机加载程序与内置公开快照；联网检查数据新版，账号与共享查询需要网络。":"当前在应用窗口运行；地图与共享数据需要联网。"):"Windows、Linux、macOS、Android 可从支持的浏览器安装；iOS 使用 Safari 添加到主屏幕。";
  }
  root.addEventListener("beforeinstallprompt",event=>{event.preventDefault();installPrompt=event;render();});
  root.addEventListener("appinstalled",()=>{installPrompt=null;report("华域地图已安装");render();});
  function setupUpdates(){
    const box=doc.getElementById("software-update");
    if(!box)return;
    const el=id=>doc.getElementById("update-"+id);
    const labels={idle:"等待检查",checking:"正在检查新版…",downloading:"正在下载安装包",ready:"安装包已核验",available:"有新版可下载",manual:"请从下载页安装新版",current:"安装包已是最新版本",failed:"更新未完成，当前版本仍可使用",incompatible:"安装包标识或签名不兼容，请保留原应用。"};
    const resources={"ready-on-restart":"地图程序已就绪，重启后启用",checking:"正在核验地图程序","kept-current":"更新未完成，已保留原程序",current:"地图程序已是最新版本"};
    let running=false,next="",last="",timer=0;
    const nativeDesktop=desktop&&root.huayuDesktop?.nativeUpdates;
    const nativeAndroid=android?.postMessage;
    function display(s){
      updateStatus={installedVersion:s.version,latestVersion:s.latest||null,packageState:s.phase,resourceState:s.resources||null};
      el("version").textContent="地图程序 "+programVersion+" · 安装包 "+s.version+(s.latest?" · 可用安装包 "+s.latest:"");
      el("state").textContent=labels[s.phase]||"等待检查";
      el("notes").textContent=s.notes||"地图程序校验通过后，重启应用即可启用。安装包升级需要确认。";
      el("resource").textContent=resources[s.resources]||"";
      const busy=s.phase==="downloading",checking=s.resources==="checking";
      const progress=el("progress");
      progress.hidden=!busy&&!checking;
      if(busy){progress.value=s.percent;el("state").textContent+=" "+s.percent+"%";}
      else if(checking&&s.total){progress.value=100*s.verified/s.total;el("resource").textContent+=" "+s.verified+"/"+s.total;}
      else progress.removeAttribute("value");
      next=s.phase==="ready"?"install":s.phase==="available"?"download":s.resources==="ready-on-restart"?"restart":"";
      el("apply").hidden=!next;
      el("apply").textContent=({install:"安装新版",download:"下载安装包",restart:"立即重启更新"})[next]||"";
      el("check").disabled=busy||s.phase==="checking"||checking;
      el("link").hidden=!["manual","incompatible","failed"].includes(s.phase);
      if(["available","ready","manual"].includes(s.phase)&&last!==s.phase){report("华域地图 "+s.latest+" · "+labels[s.phase]+"，请打开设置");last=s.phase;}
      if(s.resources==="ready-on-restart"&&last!=="restart"&&s.phase!=="ready"){
        report("地图程序已就绪，保存工作后重启应用即可更新。");last="restart";
      }
      if(busy||checking||s.phase==="checking")timer=root.setTimeout(()=>run("status"),800);
    }
    async function run(action){
      if(running)return;
      root.clearTimeout(timer);running=true;
      try{
        if(nativeDesktop){
          const r=await root.fetch("/api/desktop-update?action="+action,{method:"POST",headers:{"X-Huayu-Update":"1"},cache:"no-store"});
          if(!r.ok)throw Error();
          display(await r.json());return;
        }
        if(nativeAndroid){
          try{display(await callNative("update",{command:action}));return;}catch{}
        }
        if(action==="check"){
          el("state").textContent="正在检查更新…";
          if(desktop||nativeAndroid){
            const r=await root.fetch("/app-releases.json",{headers:{"X-Huayu-Cache-Network":"1"},cache:"no-store"});
            if(!r.ok)throw Error();
            const m=await r.json(),v=m.items.find(i=>i.platform===platform)?.version;
            const old=root.huayuDesktop?.version;
            display({version:old||"旧版 Android",latest:v,notes:m.notes,phase:"manual"});
            if(nativeAndroid)el("resource").textContent="测试版独立安装，请勿卸载旧版。本地数据不会迁移。";
          }else{
            const reg=await root.navigator.serviceWorker?.getRegistration();
            if(!reg){
              const r=await root.fetch("/desktop-assets.json",{cache:"no-store"});
              if(!r.ok)throw Error();
              const m=await r.json();
              if(m.schema!=="huayu-desktop-assets-v1")throw Error();
              el("state").textContent="线上地图程序 "+m.version+"，刷新网页可重新加载。";
              return;
            }
            if(reg.active&&!reg.installing&&!reg.waiting)await reg.update();
            const installing=reg.installing;
            if(installing)installing.addEventListener("statechange",()=>{
              if(installing.state==="installed")el("state").textContent=reg.active?"新版已就绪，请关闭所有华域窗口后重新打开。":"地图缓存已准备好。";
              if(installing.state==="activated")el("state").textContent="地图缓存已准备好。";
              if(installing.state==="redundant")el("state").textContent="缓存准备未完成，当前网页仍可使用。";
            });
            el("state").textContent=reg?.waiting?"新版已就绪，请关闭所有华域窗口后重新打开。":reg?.installing?"正在准备新版，完成后重新打开。":"已检查网页更新，重新打开可加载可用版本。";
          }
        }
      }catch{el("state").textContent="检查失败，请联网后重试。当前版本可以继续使用。";el("check").disabled=false;}
      finally{running=false;}
    }
    el("check").onclick=()=>run("check");
    el("apply").onclick=()=>{if(next)void run(next);};
    if(nativeDesktop||nativeAndroid){
      void run("status");
      if(nativeDesktop){
        const reconnect=()=>void run("check");
        const startup=root.setTimeout(reconnect,3500);
        root.addEventListener("online",reconnect);
        root.addEventListener("pagehide",()=>{root.clearTimeout(startup);root.removeEventListener("online",reconnect);},{once:true});
      }
      if(nativeAndroid)root.setTimeout(()=>run("check"),10000);
      const interval=root.setInterval(()=>{if(!doc.hidden&&(nativeAndroid||!box.closest("[hidden]")))void run(nativeAndroid?"check":"status");},nativeAndroid?300000:4000);
      root.addEventListener("pagehide",()=>{root.clearInterval(interval);root.clearTimeout(timer);},{once:true});
    }else if(desktop)void run("check");
    else el("version").textContent="网页版 · 地图程序 "+programVersion;
  }
  function init(){
    setupUpdates();
    doc.getElementById("app-install")?.addEventListener("click",()=>{void install().catch(()=>report("安装未完成，请使用浏览器安装菜单"));});
    render();
    if(!desktop&&root.isSecureContext&&"serviceWorker" in root.navigator){
      let registration;const configure=()=>{const worker=root.navigator.serviceWorker.controller;if(worker){worker.postMessage({type:"huayu:cache-config",nativeSeed:Boolean(android?.postMessage)});const channel=new MessageChannel();channel.port1.onmessage=e=>{cacheStatus=e.data||cacheStatus;channel.port1.close();render();};worker.postMessage({type:"huayu:cache-status"},[channel.port2]);}};
      root.navigator.serviceWorker.addEventListener("controllerchange",configure);
      root.navigator.serviceWorker.addEventListener("message",event=>{if(event.data?.type==="huayu:public-data-updated")root.dispatchEvent(new CustomEvent("huayu:public-data-updated",{detail:{name:event.data.name}}));});
      root.navigator.serviceWorker.register("/app-sw.js",{scope:"/",updateViaCache:"none"}).then(r=>{registration=r;configure();return root.navigator.serviceWorker.ready;}).then(configure).catch(()=>{});
      const check=()=>{if(!doc.hidden)void registration?.update().catch(()=>{});};root.addEventListener("online",check);doc.addEventListener("visibilitychange",check);
      const timer=root.setInterval(check,300000);root.addEventListener("pagehide",()=>root.clearInterval(timer),{once:true});
    }
  }
  root.HuayuApp=Object.freeze({status,install,saveBlob});
  if(doc.readyState==="loading")doc.addEventListener("DOMContentLoaded",init,{once:true});else init();
})(globalThis);
