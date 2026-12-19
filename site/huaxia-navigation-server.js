const BASE="/api/huaxia-navigation/";
const GENERATION="hx-[0-9]{14}-[a-f0-9]{16}";
const PACK=new RegExp("^("+GENERATION+")/(index|road|transit)/([0-9]{1,5})/([0-9]{1,5})\\.json$","u");
const MAX_BYTES=16*1024*1024;
export async function serveHuaxiaNavigation(request,environment) {
  const pathname=new URL(request.url).pathname;
  if(!pathname.startsWith(BASE))return null;
  if(!["GET","HEAD"].includes(request.method))return new Response("Method not allowed",{status:405,headers:{Allow:"GET, HEAD"}});
  const name=pathname.slice(BASE.length);
  const current=name==="current.json";
  const match=current?null:PACK.exec(name);
  if(!current&&!match)return new Response("Navigation asset not found",{status:404});
  if(match){
    const z={index:8,road:14,transit:10}[match[2]],limit=2**z;
    if(Number(match[3])>=limit||Number(match[4])>=limit)return new Response("Navigation tile not found",{status:404});
  }
  const bucket=environment.HUAXIA_NAVIGATION;
  if(!bucket&&!environment.ASSETS)return new Response('Navigation storage unavailable',{status:404});

  try{
    const object=bucket ? await bucket.get(name) : await readPagesObject(name,match,request,environment.ASSETS);
    if(!object||object.size>MAX_BYTES)return new Response("Navigation asset not found",{status:404});
    const headers=new Headers({
      "Content-Type":"application/json; charset=utf-8",
      "Cache-Control":current?"public, max-age=120":"public, max-age=31536000, immutable",
      "X-Content-Type-Options":"nosniff",
    });
    if(object.httpEtag)headers.set("ETag",object.httpEtag);
    if(object.httpEtag&&request.headers.get("If-None-Match")===object.httpEtag)
      return new Response(null,{status:304,headers});
    if(request.method==="HEAD"){await object.body?.cancel?.();return new Response(null,{headers});}
    return new Response(object.body,{headers});
  }catch(error){
    console.warn("Huaxia navigation data read failed",error?.name||"Error");
    return new Response("Navigation source unavailable",{status:503});
  }
}

const pagesGeneration="hx-20261217000011-07eb7277cdf10b4a";
const directoryCache=new Map();

async function readPagesObject(name,match,request,assets){
  const pagesOrigin=new URL(request.url).origin+"/navigation-data";
  const get=(url,options)=>assets.fetch(new Request(url,options));
  const base=pagesOrigin+"/"+pagesGeneration+"/";
  if(name==="current.json"){
    const response=await get(pagesOrigin+"/current.json",{redirect:"manual"});
    if(!response.ok)throw Error("Missing navigation metadata");
    const current=await response.json();
    if(current.generation!==pagesGeneration)throw Error("Unexpected navigation generation");
    const body=JSON.stringify(current);
    return {size:new TextEncoder().encode(body).length,body};
  }
  const [,generation,kind,x,y]=match;
  if(generation!==pagesGeneration)return null;
  const shift={road:6,transit:2,index:0}[kind];
  const key=(Number(x)>>shift)+"-"+(Number(y)>>shift);
  let directory=directoryCache.get(key);
  if(!directory){
    const response=await get(base+key+".json",{redirect:"manual"});
    if(response.status===404)return null;
    if(!response.ok)throw Error("Directory read failed");
    directory=await response.json();
    if(directoryCache.size>=24)directoryCache.delete(directoryCache.keys().next().value);
    directoryCache.set(key,directory);
  }
  if(!Object.hasOwn(directory,name))return null;
  const [file,start,length,hash]=directory[name];
  if(![file,start,length].every(n=>Number.isSafeInteger(n)&&n>=0)||!length||length>24*1024*1024)
    throw Error("Invalid packed tile");
  const response=await get(base+file+".bin",{redirect:"manual",headers:{Range:"bytes="+start+"-"+(start+length-1)}});
  if(!response.ok)throw Error("Pack read failed");
  const bytes=new Uint8Array(await response.arrayBuffer());
  const compressed=response.status===206?bytes:bytes.subarray(start,start+length);
  if(compressed.length!==length)throw Error("Short range response");
  const checksum=await crypto.subtle.digest("SHA-256",compressed);
  const actual=Array.from(new Uint8Array(checksum),n=>n.toString(16).padStart(2,"0")).join("");
  if(actual!==hash)throw Error("Navigation checksum mismatch");
  const size=new DataView(compressed.buffer,compressed.byteOffset+length-4,4).getUint32(0,true);
  if(size>MAX_BYTES)throw Error("Oversized tile");
  const body=new Response(compressed).body.pipeThrough(new DecompressionStream("gzip"));
  return {size,body,httpEtag:'"'+hash+'"'};
}
