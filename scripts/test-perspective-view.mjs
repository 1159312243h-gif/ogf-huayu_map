import assert from "node:assert/strict";
import vm from "node:vm";
import {readFile} from "node:fs/promises";

const script=await readFile(new URL("../site/perspective-view.js",import.meta.url),"utf8");
let preference;
let nextFrame;
const env={performance:{now:()=>0},requestAnimationFrame:f=>{nextFrame=f;return 1;},
  cancelAnimationFrame:()=>{nextFrame=null;},localStorage:{getItem:()=>preference,setItem:(_,v)=>{preference=v;}},
  CustomEvent:class {},dispatchEvent:()=>{}};
const open=()=>vm.runInNewContext(script+"\nHuayuPerspective",{...env});
const view=open();
assert.equal(view.getHidden(),false);
const opacity=["interpolate",["linear"],["zoom"],10,0,13,1];
const layers=new Map(),handlers={};
const label=(id,original)=>layers.set(id,{id,type:"symbol",layout:{"text-field":"name"},
  paint:{"text-opacity":original,"icon-opacity":0.8}});
label("street",opacity);label("highway-shield-wide",1);
layers.set("building-3d",{id:"building-3d",type:"fill-extrusion",minzoom:14.25});
const source={},live={};
let pitch=80;
const map={style:{},getPitch:()=>pitch,getLayersOrder:()=>[...layers.keys()],
  getLayer:id=>layers.get(id),getLayoutProperty:(id,k)=>layers.get(id).layout[k],
  getPaintProperty:(id,k)=>layers.get(id).paint[k],setPaintProperty:(id,k,v)=>{layers.get(id).paint[k]=v;},
  getSource:id=>id==="openmaptiles"?source:live,setLayerZoomRange:(id,min)=>layers.get(id).minzoom=min,
  on:(id,f)=>handlers[id]=f,once:(id,f)=>handlers[id]=f,off:id=>delete handlers[id]};
view.install(map,true);
view.sync(map);
view.setHidden(true);
assert.equal(open().getHidden(),true);
assert.equal(map.getPaintProperty("street","text-opacity"),0);
assert.equal(map.getPaintProperty("street","icon-opacity"),0.8);
assert.equal(map.getPaintProperty("highway-shield-wide","icon-opacity"),0);
label("late",0.5);handlers.styledata();
assert.equal(map.getPaintProperty("late","text-opacity"),0);
assert.equal(map.getLayer("building-3d").minzoom,13);
for(const angle of [75.1,80,84,85,88,89,89.9,90,89,80]){
  const camera={pitch:angle,height:800,overrideNearFarZ(a,b){this.near=a;this.far=b;}};
  view.stabilize(camera);
  assert.equal(camera.pitch,angle);
  assert.equal(camera.far,8080);
  for (const s of [source,live]){
    assert.ok(s.calculateTileZoom(15,5/16384,Math.cos(angle*Math.PI/180))>=14);
    assert.ok(s.calculateTileZoom(15,0.1)<10);
  }
}
pitch=0;view.sync(map);
assert.equal(map.getPaintProperty("street","text-opacity"),opacity);
assert.equal(map.getPaintProperty("late","text-opacity"),0.5);
assert.equal(map.getPaintProperty("highway-shield-wide","icon-opacity"),0.8);
assert.equal(source.calculateTileZoom,undefined);
assert.equal(map.getLayer("building-3d").minzoom,14.25);
pitch=90;view.sync(map);
const position={lng:142.024,lat:24.071},samples=[];
Object.assign(map,{getCenter:()=>position,getBearing:()=>0,getZoom:()=>15,isMoving:()=>false,
  jumpTo:options=>{assert.deepEqual(Object.keys(options),["pitch","bearing"]);pitch=options.pitch;samples.push(pitch);}});
for(const target of [82,90,80]){
  const start=pitch;
  assert.equal(view.tilt(map,target,0),true);
  nextFrame(50);
  assert.ok(pitch>Math.min(start,target)&&pitch<Math.max(start,target));
  nextFrame(150);
  assert.equal(pitch,target);
}
assert.equal(samples.length,6);
assert.equal(view.tilt(map,90,0),true);
view.sync(null);
assert.equal(nextFrame,null);
view.sync(map);
assert.equal(map.getPaintProperty("street","text-opacity"),0);
view.sync(null);
assert.equal(map.getPaintProperty("street","text-opacity"),opacity);
handlers.remove();
assert.equal(handlers.styledata,undefined);
console.log("Perspective view passed: labels, shields, late sources, restoration, horizon depth and distance-based building detail.");
