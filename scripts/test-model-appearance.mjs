import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";
import {ShaderLib, MeshLambertMaterial, MeshBasicMaterial} from "../site/three-0.160.1.module.min.js";

const source = name => readFile(new URL("../site/"+name, import.meta.url),"utf8");
const script = await source("model-appearance.js");
let stored = "unsupported", events = [];
const context = {
  CustomEvent: class { constructor(type, {detail}) { Object.assign(this,{type,detail}); } },
  dispatchEvent: event => events.push(event),
  localStorage: {getItem:()=>stored, setItem:(key,v)=>{stored=v;}},
};
function open() {return vm.runInNewContext(script+"\nHuayuModelAppearance", {...context});}
const appearance = open();
assert.equal(appearance.getMode(),"color");
const expression = ["get","building:colour"];
let layer = {}, color = expression;
const map = {getLayer:()=>layer, getPaintProperty:()=>color, setPaintProperty:(_,property,value)=>{
  assert.equal(property,"fill-extrusion-color"); color=value;
}};
const uniforms=[];
for (const bridge of [false,true]) {
  const material = bridge ? new MeshBasicMaterial() : new MeshLambertMaterial();
  const shader = {uniforms:{},fragmentShader:ShaderLib[bridge?"basic":"lambert"].fragmentShader};
  material.onBeforeCompile = s=>{ s.fragmentShader = "// existing material hook\n"+s.fragmentShader; };
  appearance.bind(material,false,bridge);
  appearance.bind(material,false,bridge);
  material.onBeforeCompile(shader);
  assert.ok(shader.fragmentShader.includes("// existing material hook"));
  assert.equal(shader.fragmentShader.match(/uniform float huayuWhiteModel/g).length,1);
  assert.ok(shader.fragmentShader.indexOf("if (huayuWhiteModel")>shader.fragmentShader.indexOf("#include <color_fragment>"));
  assert.equal(shader.uniforms.huayuWhiteModel.value,0);
  uniforms.push(shader.uniforms.huayuWhiteModel);
}
assert.equal(appearance.setMode("white").saved,true);
assert.equal(open().getMode(),"white");
assert.ok(uniforms.every(u=>u.value===1));
assert.equal(appearance.wall(false).value,222/255);
appearance.paint(map,"wall",false,true);
assert.equal(color,expression);
appearance.paint(map,"wall",false,false);
appearance.paint(map,"wall",false,false);
assert.equal(color,"#dedede");
appearance.setMode("color");
appearance.paint(map,"wall",false,false);
assert.equal(color,expression);
assert.ok(uniforms.every(u=>u.value===0));
context.localStorage.setItem=()=>{throw Error("blocked");};
assert.equal(appearance.setMode("white").saved,false);
assert.equal(events.at(-1).detail.saved,false);
layer={}; color="#ff00ff";
appearance.paint(map,"wall",true,false);
assert.equal(color,"#626262");
appearance.setMode("color");
appearance.paint(map,"wall",true,false);
assert.equal(color,"#ff00ff");

const app=await source("app.js");
const owned=vm.runInNewContext(app.match(/const HUAYU_LIVE_BASEMAP_PRIMARY_VECTOR_LAYERS = (\[[^]*?\]);/u)[1]);
for (const file of ["huayu-style.json","huayu-night-style.json"]) {
  const {layers}=JSON.parse(await source(file));
  const by=id=>layers.find(l=>l.id===id);
  for(const l of layers.filter(l=>l.id.startsWith("tunnel-") && l.id!=="tunnel-railway"))assert.ok(owned.includes(l.id));
  for(const kind of ["motorway","primary","trunk","secondary","tertiary","minor","service-track"]) {
    const inner=by("tunnel-"+kind),edge=by(inner.id+"-casing"),road=by("highway-"+(kind==="service-track"?"minor":kind));
    assert.deepEqual(inner.filter,edge.filter);
    assert.equal(inner.paint["line-color"],road.paint["line-color"]);
    assert.deepEqual(inner.paint["line-width"],road.paint["line-width"]);
    assert.deepEqual(edge.paint["line-gap-width"],inner.paint["line-width"]);
    assert.ok(edge.paint["line-dasharray"]&&!inner.paint["line-dasharray"]);
    assert.ok(layers.indexOf(inner)<layers.indexOf(road));
  }
}
const roadSource=app.slice(app.indexOf("const legacyStopValue ="),app.indexOf("const railwayWidthExpression ="));
for(const night of [false,true]) {
  const layers=[];
  vm.runInNewContext(roadSource,{
    HUAYU_LIVE_BASEMAP_LAYERS:{tunnelCasing:"edges",tunnel:"tunnel",roadCasing:"border",road:"road"},
    HUAYU_LIVE_BASEMAP_SOURCE:"test",huayuLiveBasemapMinimumZoom:()=>12,
    palette:{night,liveRoadCasingMinor:"#777",liveRoadMinor:"#ddd"},roadBeforeId:"rail",addLayer:l=>layers.push(l)
  });
  assert.deepEqual(layers.map(l=>l.id),["edges","tunnel","border","road"]);
  const [edges,tunnel,border,road]=layers.map(l=>l.paint);
  assert.deepEqual(edges["line-color"],border["line-color"]);
  assert.deepEqual(edges["line-gap-width"],road["line-width"]);
  assert.deepEqual(tunnel["line-color"],road["line-color"]);
  assert.deepEqual(tunnel["line-width"],road["line-width"]);
  assert.ok(edges["line-dasharray"]&&!tunnel["line-dasharray"]);
}
console.log("Model appearance, native and Three.js materials, storage and both tunnel styles passed.");
