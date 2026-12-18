export const HUAXIA_RELATION = 28652;
export const NAVIGATION_AREAS = [
  {id:HUAXIA_RELATION,name:"华夏"},
  {id:478412,name:"龙川市"},
  {id:426157,name:"汤海共和国"},
  {id:305055,name:"卡达赫"}
];
const opposite = role => role === "inner" ? "outer" : "inner";
const objectKey = (type,id) => type+":"+id;

export function huaxiaBoundaryMembers(root, find, expectedId=HUAXIA_RELATION) {
  if(root?.type!=="relation" || root.id!==expectedId || !NAVIGATION_AREAS.some(area=>area.id===expectedId) || root.tags?.boundary!=="administrative")
    throw Error("Expected official administrative boundary relation "+expectedId);
  const outer=[],inner=[];
  const visit=(relation, flip, seen)=>{
    if(seen.has(relation.id))throw Error("Cyclic Huaxia boundary relation");
    const next=new Set([...seen,relation.id]);
    for(const member of relation.members||[]) {
      if(!["outer","inner",""].includes(member.role||"") || member.type==="node")continue;
      let role=member.role==="inner"?"inner":"outer";
      if(flip)role=opposite(role);
      if(member.type==="way")(role==="outer"?outer:inner).push(member.ref);
      else if(member.type==="relation"){
        const nested=find("relation",member.ref);
        if(!nested)throw Error("Missing nested boundary relation "+member.ref);
        visit(nested,role==="inner",next);
      }
    }
  };
  visit(root,false,new Set());
  if(!outer.length)throw Error("No official boundary outer members");
  return {outer:[...new Set(outer)],inner:[...new Set(inner)]};
}

const boundsOf = ring => ring.reduce(([w,s,e,n],[lng,lat]) =>
  [Math.min(w,lng),Math.min(s,lat),Math.max(e,lng),Math.max(n,lat)], [Infinity,Infinity,-Infinity,-Infinity]);

function ringsFromWays(wayIds, find) {
  const ways=new Map(),byEndpoint=new Map();
  const add=(endpoint,id)=>{
    if(!byEndpoint.has(endpoint))byEndpoint.set(endpoint,[]);
    byEndpoint.get(endpoint).push(id);
  };
  for(const id of wayIds){
    const way=find("way",id);
    if(!Array.isArray(way?.nodes)||way.nodes.length<2)throw Error("Incomplete boundary way "+id);
    ways.set(id,way.nodes);
    add(way.nodes[0],id);
    if(way.nodes.at(-1)!==way.nodes[0])add(way.nodes.at(-1),id);
  }
  const remaining=new Set(ways.keys()),rings=[];
  while(remaining.size){
    const first=remaining.values().next().value;
    const ring=ways.get(first).slice();
    remaining.delete(first);
    while(ring.at(-1)!==ring[0]){
      const end=ring.at(-1);
      const possible=(byEndpoint.get(end)||[]).filter(id=>remaining.has(id));
      if(possible.length!==1)throw Error("Open or ambiguous Huaxia boundary at node "+end);
      const id=possible[0];
      const nodes=ways.get(id);
      ring.push(...(nodes[0]===end?nodes.slice(1):nodes.slice(0,-1).reverse()));
      remaining.delete(id);
    }
    if(ring.length<4)throw Error("Degenerate country boundary ring");
    rings.push(ring.map(id=>{
      const node=find("node",id);
      if(!Number.isFinite(node?.lon)||!Number.isFinite(node?.lat))throw Error("Missing country boundary node "+id);
      return [node.lon,node.lat];
    }));
  }
  return rings;
}

function relationOfPoint([x,y],ring,edges=null){
  const test=edges||ring.map((_,i)=>i).slice(0,-1);
  let interior=false;
  for(const i of test){
    const [ax,ay]=ring[i],[bx,by]=ring[i+1];
    if(x>=Math.min(ax,bx)&&x<=Math.max(ax,bx)&&y>=Math.min(ay,by)&&y<=Math.max(ay,by)
      &&Math.abs((x-ax)*(by-ay)-(y-ay)*(bx-ax))<1e-12)return 2;
    if((ay>y)!==(by>y)&&x<(bx-ax)*(y-ay)/(by-ay)+ax)interior=!interior;
  }
  return interior?1:0;
}

const insideBounds = ([w,s,e,n],[x,y]) => x>=w&&x<=e&&y>=s&&y<=n;
const bboxArea = ([w,s,e,n])=>(e-w)*(n-s);
export function huaxiaBoundaryGeometry(members, objects) {
  const find=(type,id)=>objects.get(objectKey(type,id));
  const polygons=ringsFromWays(members.outer,find).map(ring=>({bounds:boundsOf(ring),rings:[ring]}));
  for(const hole of ringsFromWays(members.inner,find)){
    const owners=polygons.filter(p=>insideBounds(p.bounds,hole[0])&&relationOfPoint(hole[0],p.rings[0])>0)
      .sort((a,b)=>bboxArea(a.bounds)-bboxArea(b.bounds));
    if(!owners.length)throw Error("Huaxia inner ring outside any outer ring");
    owners[0].rings.push(hole);
  }
  return {type:"MultiPolygon",coordinates:polygons.map(p=>p.rings)};
}

export function prepareHuaxiaScope(geometry) {
  if(geometry?.type!=="MultiPolygon"||!geometry.coordinates?.length)throw Error("A verified Huaxia MultiPolygon is required");
  const band=y=>Math.floor(y*24);
  const readRing=ring=>{
    if(ring.length<4||ring[0].some((v,i)=>v!==ring.at(-1)[i]))throw Error("Unclosed Huaxia boundary");
    const indexes=new Map();
    for(let i=0;i+1<ring.length;i++){
      const a=band(ring[i][1]),b=band(ring[i+1][1]);
      for(let j=Math.min(a,b);j<=Math.max(a,b);j++){
        if(!indexes.has(j))indexes.set(j,[]);
        indexes.get(j).push(i);
      }
    }
    const bounds=boundsOf(ring);
    const hits=([w,s,e,n])=>{
      if(e<bounds[0]||w>bounds[2]||n<bounds[1]||s>bounds[3])return false;
      const seen=new Set();
      for(let row=band(s);row<=band(n);row++)for(const i of indexes.get(row)||[]){
        if(seen.has(i))continue;
        seen.add(i);
        const [x1,y1]=ring[i],[x2,y2]=ring[i+1];
        if(e>=Math.min(x1,x2)&&w<=Math.max(x1,x2)&&n>=Math.min(y1,y2)&&s<=Math.max(y1,y2))return true;
      }
      return false;
    };
    return {bounds,hits,at:point=>insideBounds(bounds,point)?relationOfPoint(point,ring,indexes.get(band(point[1]))||[]):0};
  };
  const parts=geometry.coordinates.map(([outer,...holes])=>({outer:readRing(outer),holes:holes.map(readRing)}));
  const boxes=parts.map(p=>p.outer.bounds);
  const bounds=[Math.min(...boxes.map(b=>b[0])),Math.min(...boxes.map(b=>b[1])),
    Math.max(...boxes.map(b=>b[2])),Math.max(...boxes.map(b=>b[3]))];
  const contains=(lat,lng)=>{
    const point=[lng,lat];
    return insideBounds(bounds,point)&&parts.some(({outer,holes})=>{
      const location=outer.at(point);
      return location>0&&!holes.some(hole=>hole.at(point)===1);
    });
  };
  const coversBox=([w,s,e,n])=>[[w,s],[e,s],[e,n],[w,n]].every(([x,y])=>contains(y,x))
    && !parts.some(part=>[part.outer,...part.holes].some(ring=>ring.hits([w,s,e,n])));
  return {bounds,contains,coversBox};
}
