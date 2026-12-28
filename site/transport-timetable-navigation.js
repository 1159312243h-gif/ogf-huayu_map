(function(root){
 "use strict";
 const core=root.HuayuTimetableCore;
 function create({read=fetch,describe,now=()=>Date.now()}){
  let generation=0,controller=null;
  function cancel(){generation++;controller?.abort();controller=null;}
  function matchStop(stop,keys){const required=stop.ref?"id:"+stop.ref:stop.code?"code:"+core.name(stop.code):"name:"+core.name(stop.name);return keys.includes(required);}
  function fitTrip(trip,leg){
   if(trip.routeId&&!(leg.routeIds||[]).includes(trip.routeId))return null;
   const start=trip.stops.findIndex(s=>matchStop(s,leg.fromKeys));
   if(start<0)return null;
   let end=-1;for(let i=start+1;i<trip.stops.length;i++)if(matchStop(trip.stops[i],leg.toKeys)){end=i;break;}
   if(end<0)return null;
   const subset=trip.stops.slice(start,end+1),positions=[];let cursor=0;
   for(const s of subset){let at=-1;for(let i=cursor;i<leg.stops.length;i++)if(matchStop(s,leg.stops[i].keys)){at=i;break;}
    if(at<0)return null;positions.push(at);cursor=at+1;}
   // Never imply a user service confirms an inferred physical connection.
   if(leg.unconfirmed&&trip.mode!=="flight")return null;
   const paths=positions.slice(1).map((at,i)=>leg.sections.slice(positions[i],at).flat());
   return {trip:{...trip,calendarOffset:trip.stops[0].offsetMinutes,stops:subset},paths};
  }
  async function enrich(plans,{departureAt=now(),signal}={}){
   cancel();const token=generation;controller=new AbortController();
   const current=()=>token===generation&&!signal?.aborted&&!controller?.signal.aborted;
   const descriptors=plans.map(describe),pairs=[],keys=new Map();
   for(const d of descriptors)for(const leg of d.legs)if(leg.mode&&leg.fromKeys.length&&leg.toKeys.length){
    const p={mode:leg.mode,from:leg.fromKeys,to:leg.toKeys},key=JSON.stringify(p);
    if(!keys.has(key)){keys.set(key,pairs.length);pairs.push(p);}leg.queryIndex=keys.get(key);
   }
   const resultPairs=[];
   let offline=false;
   try{
    for(let offset=0;offset<pairs.length;offset+=100){
     if(!current())throw new DOMException("班次查询已改变","AbortError");
     const r=await read("/api/timetables/match",{method:"POST",credentials:"same-origin",cache:"no-store",
      signal:AbortSignal.any([controller.signal,AbortSignal.timeout(5000),...(signal?[signal]:[])]),
      headers:{"Content-Type":"application/json"},body:JSON.stringify({pairs:pairs.slice(offset,offset+100)})});
     if(!r.ok)throw Error("共享班次服务暂不可用");const data=await r.json();
     if(!Array.isArray(data.pairs)||data.pairs.length!==Math.min(100,pairs.length-offset)||new Set(data.pairs.map(p=>p.index)).size!==data.pairs.length)throw Error("共享班次响应不完整");
     for(const p of data.pairs){if(!Number.isSafeInteger(p.index)||p.index<0||p.index>=Math.min(100,pairs.length-offset)||!Array.isArray(p.items))throw Error("共享班次响应无效");resultPairs[offset+p.index]=p;}
    }
   }catch(e){if(!current())throw new DOMException("班次查询已被新规划取代","AbortError");
    offline=true;}
   if(!current())throw new DOMException("班次查询已被新规划取代","AbortError");
   return plans.map((plan,index)=>{
    const d=descriptors[index];
    if(!d.legs.length)return plan;
    let elapsed=d.prefix,delta=0;const selected=[],edgeChanges=new Map();
    let mainDeparture,mainScheduled=false;
    const simulated=[];
    for(const leg of d.legs){
     const main=mainDeparture==null && (plan.airport ? leg.mode==="flight"
      : plan.railPlanning && (leg.mode==="rail" || leg.vehicleType==="train"));
     let best=null;const response=resultPairs[leg.queryIndex];
     if(leg.mode&&response?.complete===true){
      for(const record of response.items){
       try{const fit=fitTrip(record.trip,leg);if(!fit)continue;
        const service=core.nextService(fit.trip,0,fit.trip.stops.length-1,departureAt+elapsed*1000,fit.paths);
        if(service&&(!best||service.arrival<best.arrival))best={...service,source:record.source,datasetId:record.datasetId,tripIndex:record.tripIndex};
       }catch{} // Missing geometry or infeasible partial times cannot become a timetable match.
      }
     }
     if(best){
      if(main){mainDeparture=best.departure;mainScheduled=true;}
      const duration=best.waitSeconds+best.rideSeconds,weights=leg.edgeIndexes.map(i=>Math.max(0,plan.path.edges[i].distance||0)),total=weights.reduce((a,b)=>a+b,0);
      leg.edgeIndexes.forEach((edgeIndex,i)=>edgeChanges.set(edgeIndex,{duration:best.rideSeconds*(total?weights[i]/total:1/weights.length)+(i?0:best.waitSeconds),
       serviceWait:i?0:best.waitSeconds,sharedTimetable:best}));
      delta+=duration-leg.seconds;elapsed+=duration;selected.push(best);
     }else if(leg.simulate){
      // Use arrival after all prior legs, including verified walking and transfers.
      const ready=departureAt+elapsed*1000,wait=leg.simulate(ready);
      if(!Number.isFinite(wait))return null;
      const departure=ready+wait*1000;
      if(main)mainDeparture=departure;
      const service={mode:leg.mode||leg.vehicleType,departure,waitSeconds:wait};
      simulated.push(service);
      leg.edgeIndexes.forEach((index,i)=>edgeChanges.set(index,{
       duration:leg.rideSeconds[i]+(i?0:wait),serviceWait:i?0:wait,estimatedService:service
      }));
      delta+=wait-leg.serviceWait;elapsed+=leg.seconds-leg.serviceWait+wait;
     }else elapsed+=leg.seconds;
    }
    const messages=[];
    if(offline)messages.push("共享班次读取暂不可用");
    else if(d.legs.some(l=>resultPairs[l.queryIndex]?.complete===false))messages.push("部分共享班次未读全");
    if(selected.length)messages.push("已匹配 "+selected.length+" 段共享班次");
    if(simulated.length)messages.push(simulated.length+" 段按预计发车间隔估算");
    if(!messages.length && pairs.length)messages.push("未匹配到可接续的共享班次，保留默认方案");
    const edges=plan.path.edges.map((e,i)=>{
     const change=edgeChanges.get(i);
     if(!change)return e;
     if(!change.sharedTimetable)return {...e,...change};
     return {...e,...change,
      route:{...e.route,sharedTripNo:change.sharedTimetable.tripId}};
    });
    return {...plan,path:{...plan.path,edges},duration:plan.duration+delta,
     sharedTimetables:selected.length?selected:undefined,estimatedServices:simulated,mainDeparture,mainScheduled,
     ...(plan.airport?{estimatedFlight:!mainScheduled}:{}),
     hasUnconfirmedTrack:d.legs.some(l=>l.unconfirmed&&l.mode!=="flight"),
     departureAt,arrivalAt:departureAt+(plan.duration+delta)*1000,timetableStatus:messages.join("，")};
   }).filter(Boolean);
  }
  return Object.freeze({enrich,cancel,fitTrip});
 }
 root.HuayuTimetableNavigation=Object.freeze({create});
})(globalThis);
