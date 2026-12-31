(function(root){
  "use strict";
  const core=root.HuayuTransitTemplates;
  const phases={departure:"发车",running:"途中",approaching:"即将到站",arrived:"到站",closing:"关门"};
  const next=(r,i,rev)=>core.previewNeighbour(r,i,1,rev);
  const stop=(r,i,rev)=>i<0?null:r.stops[rev?r.stops.length-1-i:i];
  const cycle=r=>r.roundtrip&&!r.operatingPattern;

  // Indices use the displayed direction. Keep the current stop until arrival.
  function itinerary(route,current,reverse){
    const first=current<0?next(route,-1,reverse):current;
    if(first<0)return [];
    const repeated=cycle(route)&&route.stops[0].sourceId&&route.stops[0].sourceId===route.stops.at(-1).sourceId;
    const limit=Math.max(1,route.stops.length-(repeated?1:0));
    const list=[];
    let i=first;
    for(let n=0;n<limit;n++){
      const j=next(route,i,reverse);
      if(j<0||j===i){
        if(!n)list.push({index:i,phase:"arrived"});
        break;
      }
      list.push({index:i,phase:n?"closing":"departure"},{index:i,phase:"running"},{index:i,phase:"approaching"},{index:j,phase:"arrived"});
      i=j;
    }
    return list;
  }

  function interchanges(station,route){
    const labels=new Map();
    for(const t of station.transferBadges?.length?station.transferBadges:station.transfers||[]){
      const ref=String(t.ref||"").trim(),type=t.type||"";
      if(t.identity&&t.identity===route.sourceId||ref&&ref===route.ref&&type===route.type)continue;
      const short=core.diagramRef(ref,type||"subway",t.label);
      const plain=String(typeof t==="string"?t:t.label||short).trim();
      if(!plain)continue;
      const rail=["subway","monorail","light_rail","tram"].includes(type)||(!type&&ref);
      const numbered=rail&&/^[A-Za-z]*\d+$/u.test(short);
      const zh=numbered?short+"号线":type==="bus"&&/^\d+$/u.test(short)?short+"路":plain;
      const en=numbered?"Line "+short:type==="bus"&&short?"Bus "+short:({铁路:"rail",地铁:"metro",航空:"airport"})[plain]||plain;
      labels.set(zh,{zh,en});
    }
    return [...labels.values()];
  }

  function cue(route,index,reverse,phase){
    const j=next(route,index,reverse);
    if(j<0||j===index)phase="arrived";
    const target=phase==="running"||phase==="approaching"?j:index;
    const station=stop(route,target,reverse);
    if(!station)return null;
    const cn=station.name||"未命名站点",en=station.nameEn||cn;
    const bus=route.type==="bus",vehicle=bus?"本车":"本次列车";
    const end=core.diagramEndpoints(route,reverse).to;
    const terminal=!cycle(route)&&next(route,target,reverse)<0;
    const dest=route.stops.find(s=>s.name===end)?.nameEn||end;
    const useDest=end&&end!=="未提供"&&!(bus&&reverse);
    const transfers=interchanges(station,route);
    const interchange=transfers.length?" 可换乘"+transfers.map(v=>v.zh).join("、")+"。":"";
    const change=transfers.length?" Transfer to "+transfers.map(v=>v.en).join(", ")+".":"";
    const script={
      departure:[(useDest?vehicle+"开往"+end+"。":"")+vehicle+"即将发车，请站稳扶好。",(useDest?"This "+(bus?"bus":"train")+" is bound for "+dest+". ":"")+"We are departing. Please hold on."],
      running:["下一站，"+cn+"。","Next stop, "+en+"."],
      approaching:[(terminal?"即将到达终点站，":"即将到达，")+cn+"。"+interchange+" 请提前做好下车准备。","We are approaching "+en+(terminal?", the last stop.":".")+change+" Please prepare to alight."],
      arrived:[(terminal?"终点站，":"")+cn+"，到了。"+(terminal?"请所有乘客下车。":"请注意脚下安全。"),"Now at "+en+(terminal?". This is the last stop. Please leave the "+(bus?"bus.":"train."):". Please watch your step.")],
      closing:["车门即将关闭，请勿靠近车门。","Doors are closing. Please stand clear."]
    };
    const [zh,english]=script[phase];
    return {index,phase,target,name:cn,zh,en:english};
  }

  function mount({$,draw,release}){
    const el=id=>$("voice-"+id),panel=el("panel"),synth=root.speechSynthesis;
    const edits=new Map(),clips=new Map();
    let current=null,token=0,session=null,interrupt=null,context=null,voices=[],lastKey="";
    const status=text=>{el("status").textContent=text;el("large-status").textContent=text;};
    function refreshVoices(){
      voices=synth?.getVoices()||[];
      for(const lang of ["zh","en"]){
        const field=el(lang+"-voice"),saved=field.value;
        field.replaceChildren(new Option("跟随系统",""));
        for(const v of voices.filter(v=>v.lang.toLowerCase().startsWith(lang)))
          field.add(new Option(v.name+" · "+v.lang+(v.localService?"（本机）":"（联网）"),v.voiceURI));
        if([...field.options].some(o=>o.value===saved))field.value=saved;
      }
      el("support").textContent=synth&&root.SpeechSynthesisUtterance?
        "可选声音由设备提供。联网声音可能将播报词发送给语音服务。缺少英文站名时保留原名。":"此设备未提供语音合成，请为相应站点导入录音。";
    }
    refreshVoices();
    synth?.addEventListener?.("voiceschanged",refreshVoices);
    const key=c=>JSON.stringify([current.key,c.target,c.phase]);
    const textFor=c=>({...c,...edits.get(key(c))});
    function activeCue(){
      if(!current)return null;
      const {route,index,reverse}=current;
      return cue(route,index,reverse,el("phase").value);
    }
    function showCue(){
      const c=activeCue();if(!c)return;
      const t=textFor(c),file=clips.get(key(c)),mode=el("language").value;
      el("phase").value=c.phase;
      el("zh").value=t.zh;el("en").value=t.en;
      el("zh").parentElement.hidden=mode==="en";
      el("en").parentElement.hidden=mode==="zh";
      el("target").textContent=c.name+" · "+phases[c.phase];
      el("recording").textContent=file?"当前录音 · "+file.name:"未导入录音，使用系统语音。";
      el("reset").disabled=!file&&!edits.has(key(c));
      const terminal=next(current.route,current.index,current.reverse)<0;
      for(const option of el("phase").options)option.disabled=terminal&&option.value!=="arrived";
    }
    function controls(){
      const busy=!!session;
      for(const prefix of ["","large-"]){
        el(prefix+"pause").hidden=!busy;
        el(prefix+"stop").hidden=!busy;
        el(prefix+"pause").textContent=session?.paused?"继续播报":"暂停播报";
      }
      for(const id of ["test","start","phase","language","zh","en","file","zh-voice","en-voice","rate","volume","chime"])el(id).disabled=busy;
      if(busy)el("reset").disabled=true;
      else showCue();
    }
    function cancel(){
      token++;
      const fn=interrupt;interrupt=null;fn?.();
    }
    function finish(message){
      cancel();session=null;controls();status(message);release?.();
    }
    function stopPlayback(){if(session)finish("播报已停止");}
    function sync(route,index,reverse,template){
      if(!route?.stops?.length){
        current=null;stopPlayback();panel.hidden=true;return;
      }
      const signature=JSON.stringify([route.sourceId,route.ref,route.stops.map(v=>[v.sourceId,v.name]),reverse,route.operatingPattern]);
      const sourceIndex=reverse?route.stops.length-1-index:index;
      const position=index<0||core.stopState(route,sourceIndex)!=="stopping"?next(route,-1,reverse):index;
      const changed=!current||current.key!==signature||position!==current.index||current.template!==template;
      if(changed)stopPlayback();
      current={route,index:position,reverse,key:signature,template};
      panel.hidden=position<0;
      if(position<0)return;
      if(changed){
        el("phase").value=index<0?"departure":$("vehicle-phase").value;
        if(lastKey!==signature)status("从当前站开始，未选站时从首个停靠站开始。");
        lastKey=signature;
      }
      if(!session)showCue();
    }

    function chime(){
      if(!el("chime").checked||!root.AudioContext)return;
      try{
        context??=new root.AudioContext();
        context.resume().catch(()=>{});
        const sound=context.createOscillator(),gain=context.createGain(),t=context.currentTime;
        sound.frequency.value=880;gain.gain.setValueAtTime(0,t);
        gain.gain.linearRampToValueAtTime(.12*Number(el("volume").value),t+.012);
        gain.gain.exponentialRampToValueAtTime(.0001,t+.26);
        sound.connect(gain).connect(context.destination);sound.start(t);sound.stop(t+.28);
      }catch{}
    }

    function parts(t){
      const result=[];
      if(el("language").value!=="en")result.push(["zh",t.zh]);
      if(el("language").value!=="zh"){
        for(const piece of t.en.split(/([\p{Script=Han}·]+)/gu)){
          if(!/[\p{L}\p{N}]/u.test(piece))continue;
          result.push([/\p{Script=Han}/u.test(piece)?"zh":"en",piece]);
        }
      }
      return result.filter(([,s])=>s.trim());
    }
    function speak(lang,text,done,fail){
      if(!synth||!root.SpeechSynthesisUtterance){fail("设备不支持语音合成，请导入录音。");return;}
      const utterance=new root.SpeechSynthesisUtterance(text);
      const selected=el(lang+"-voice").value;
      const voice=voices.find(v=>v.voiceURI===selected&&v.lang.toLowerCase().startsWith(lang));
      utterance.lang=voice?.lang||(lang==="zh"?"zh-CN":"en-US");
      if(voice)utterance.voice=voice;
      utterance.volume=Number(el("volume").value);utterance.rate=Number(el("rate").value);
      const startTimer=setTimeout(()=>fail("语音未能启动，请检查系统语音包或改用本地录音。"),12000);
      utterance.onstart=()=>clearTimeout(startTimer);
      utterance.onend=()=>{clearTimeout(startTimer);done();};
      utterance.onerror=()=>fail("播报失败，请检查"+(lang==="zh"?"中文":"英文")+"语音包或更换声音。");
      interrupt=()=>{clearTimeout(startTimer);utterance.onend=utterance.onerror=null;synth.cancel();};
      synth.speak(utterance);
    }
    function playFile(file,done,fail){
      const audio=new Audio(),url=URL.createObjectURL(file);
      const clean=()=>{audio.onended=audio.onerror=null;audio.pause();URL.revokeObjectURL(url);};
      interrupt=clean;
      audio.volume=Number(el("volume").value);audio.playbackRate=Number(el("rate").value);
      audio.onended=()=>{clean();done();};
      const error=()=>fail("录音播放失败，请检查音频格式或浏览器播放权限。");
      audio.onerror=error;audio.src=url;audio.play().catch(error);
    }
    function play(){
      const id=++token;
      const fail=message=>{if(id===token)finish(message);};
      try{
        const {index,phase}=session.list[session.at],{route,reverse}=current;
        const c=cue(route,index,reverse,phase);
        current.index=index;
        el("phase").value=c.phase;
        draw(index,c.phase==="departure"?"running":c.phase);
        if(id!==token)return;
        showCue();controls();
        const t=textFor(c),file=clips.get(key(c)),queue=parts(t);
        status((session.list.length>1?(session.at+1)+" / "+session.list.length+" · ":"")+c.name+" · "+phases[c.phase]+(file?" · 录音":""));
        const advance=()=>{
          if(id!==token)return;
          interrupt=null;
          if(++session.at===session.list.length){finish("播报结束 · "+c.name);return;}
          const timer=setTimeout(play,850);
          interrupt=()=>clearTimeout(timer);
        };
        function more(){
          if(id!==token)return;
          interrupt=null;
          if(!queue.length){advance();return;}
          try{speak(...queue.shift(),more,fail);}catch{fail("系统语音不可用，请更换声音或导入录音。");}
        }
        if(!file&&!queue.length){fail("请填写播报词或导入录音。");return;}
        if(c.phase==="departure"||c.phase==="approaching"||session.list.length===1)chime();
        if(file)playFile(file,advance,fail);else more();
      }catch{fail("无法播放，请检查当前线路、声音和录音设置。");}
    }
    function start(auto){
      if(!current||session)return;
      const list=auto?itinerary(current.route,current.index,current.reverse):[activeCue()];
      if(!list.length)return;
      session={list,at:0,paused:false};play();
    }
    function pause(){
      if(!session)return;
      if(session.paused){session.paused=false;play();return;}
      cancel();session.paused=true;controls();status("已暂停，继续时从当前段开头播放。");
    }
    for(const prefix of ["","large-"]){
      el(prefix+"pause").onclick=pause;
      el(prefix+"stop").onclick=stopPlayback;
    }
    el("test").onclick=()=>start(false);
    el("start").onclick=()=>start(true);
    el("phase").onchange=el("language").onchange=showCue;
    for(const lang of ["zh","en"])el(lang).oninput=()=>{
      const k=key(activeCue());
      edits.set(k,{...edits.get(k),[lang]:el(lang).value});
      el("reset").disabled=false;
    };
    for(const id of ["rate","volume"])el(id).oninput=()=>{
      el(id+"-label").textContent=id==="rate"?el(id).value+"×":Math.round(100*el(id).value)+"%";
    };
    el("file").onchange=()=>{
      const file=el("file").files[0];el("file").value="";
      if(!file||!current)return;
      if(!file.type.startsWith("audio/")&&!/\.(mp3|ogg|m4a|wav|aac|flac|opus|webm)$/iu.test(file.name)){status("请选择音频文件。");return;}
      clips.set(key(activeCue()),file);showCue();
    };
    el("reset").onclick=()=>{const k=key(activeCue());edits.delete(k);clips.delete(k);showCue();};
    $("vehicle-phase").addEventListener("change",()=>{
      if(!current)return;
      stopPlayback();el("phase").value=$("vehicle-phase").value;showCue();
    });
    document.addEventListener("visibilitychange",()=>{if(document.hidden)stopPlayback();});
    root.addEventListener("pagehide",()=>{stopPlayback();context?.close().catch(()=>{});context=null;});
    panel.addEventListener("toggle",()=>{if(!panel.open)stopPlayback();});
    $("workspace").addEventListener("toggle",()=>{if(!$("workspace").open)stopPlayback();});
    const view=document.getElementById("transit-view");
    if(view)new MutationObserver(()=>{if(view.hidden)stopPlayback();}).observe(view,{attributes:true,attributeFilter:["hidden"]});
    return {sync,stop:stopPlayback,pause,get playing(){return !!session&&!session.paused;}};
  }
  root.HuayuAnnouncements=Object.freeze({mount,cue,itinerary,interchanges});
})(globalThis);
