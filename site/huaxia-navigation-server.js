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
  if(!bucket)return new Response("Huaxia dataset is unavailable",{status:404,headers:{"Cache-Control":"public, max-age=60"}});
  try{
    const object=await bucket.get(name);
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
