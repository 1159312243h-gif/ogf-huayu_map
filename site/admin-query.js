function createHuayuAdministrativeQueries() {
  const endpoint = "https://overpass.opengeofiction.net/api/interpreter";
  const maxRelations = 20000;
  function parameters(value) {
    const id = Number(value.id), mode = value.mode;
    const levels = value.levels || [];
    if (!Number.isSafeInteger(id) || id <= 0 || id > 2147483647
      || !["levels", "divisions"].includes(mode) || !Array.isArray(levels)
      || levels.length > 32 || new Set(levels).size !== levels.length
      || levels.some(level => !Number.isSafeInteger(level) || level < 1 || level > 99)
      || (mode === "divisions" ? !levels.length : levels.length > 0)) throw Error("ADMIN_INVALID_QUERY");
    return {id, mode, levels:[...levels].sort((a,b) => a-b)};
  }
  function parse(url) {
    const p = url.searchParams;
    if ([...p.keys()].some(key => !["id", "mode", "levels"].includes(key))
      || [...p.keys()].some(key => p.getAll(key).length !== 1)
      || !/^[1-9]\d{0,9}$/u.test(p.get("id") || "")
      || p.has("levels") && !/^[1-9]\d?(?:,[1-9]\d?)*$/u.test(p.get("levels"))) throw Error("ADMIN_INVALID_QUERY");
    return parameters({id:Number(p.get("id")), mode:p.get("mode"),
      levels:p.has("levels") ? p.get("levels").split(",").map(Number) : []});
  }
  function query(value) {
    const {id,mode,levels} = parameters(value);
    return `[out:json][timeout:${mode === "levels" ? 35 : 60}][maxsize:33554432];`
      + `rel(${id})["boundary"="administrative"]->.root;.root out ${mode === "divisions" ? "body geom" : "tags center"};.root map_to_area->.scope;.scope out count;`
      + `rel(area.scope)["boundary"="administrative"]["admin_level"${mode === "divisions" ? `~"^(${levels.join("|")})$"` : ""}]->.all;`
      + `(.all; - .root;)->.children;.children out ${mode === "levels" ? "tags center" : "body geom"} ${maxRelations+1};.children out count;`;
  }
  function validate(payload,value) {
    const {id,mode,levels} = parameters(value);
    if (!Array.isArray(payload?.elements) || payload.remark) throw Error("ADMIN_INCOMPLETE");
    const source = Date.parse(payload.osm3s?.timestamp_osm_base);
    if (!Number.isFinite(source) || source > Date.now()+60000) throw Error("ADMIN_INCOMPLETE");
    const counts = payload.elements.filter(e => e.type === "count"), items = payload.elements.filter(e => e.type !== "count");
    if (counts.length !== 2 || Number(counts[0].tags?.areas) !== 1 || Number(counts[0].tags?.total) !== 1) throw Error("ADMIN_AREA_UNAVAILABLE");
    const root = items.find(e => e.type === "relation" && e.id === id);
    if (!root || root.tags?.boundary !== "administrative") throw Error("ADMIN_INCOMPLETE");
    if (mode === "divisions") {
      if (!Array.isArray(root.members) || root.members.some(member => !member)) throw Error("ADMIN_INCOMPLETE");
      const boundaryMembers = root.members.filter(member => member.type !== "node"
        && (!member.role || member.role === "outer" || member.role === "inner"));
      const refs = new Set();
      if (!boundaryMembers.length || boundaryMembers.some(member => {
        if (member.type !== "way" || !Number.isSafeInteger(member.ref) || refs.has(member.ref)
          || !Array.isArray(member.geometry) || member.geometry.length < 2) return true;
        refs.add(member.ref);
        return member.geometry.some(point => !Number.isFinite(point?.lon) || !Number.isFinite(point?.lat)
          || Math.abs(point.lon) > 180 || Math.abs(point.lat) > 90);
      })) throw Error("ADMIN_INCOMPLETE");
    }
    if (items.length-1 > maxRelations) throw Error("ADMIN_TOO_LARGE");
    const count = counts[1].tags;
    if (!count || Number(count.relations) !== items.length-1 || Number(count.total) !== items.length-1
      || Number(count.nodes) !== 0 || Number(count.ways) !== 0 || Number(count.areas) !== 0) throw Error("ADMIN_INCOMPLETE");
    const ids = new Set();
    for (const item of items) {
      const level = Number(item.tags?.admin_level);
      if (item.type !== "relation" || !Number.isSafeInteger(item.id) || item.id <= 0 || ids.has(item.id)
        || item.tags?.boundary !== "administrative" || !Number.isSafeInteger(level) || level < 1 || level > 99
        || item.id !== id && mode === "divisions" && !levels.includes(level)) throw Error("ADMIN_INCOMPLETE");
      ids.add(item.id);
    }
    return payload;
  }
  function message(error) {
    return ({ADMIN_RATE_LIMIT:"行政区查询服务繁忙，请稍后重试。",ADMIN_TIMEOUT:"行政区查询超时，请稍后重试；已有边界仍保留。",
      ADMIN_AREA_UNAVAILABLE:"上游尚未生成该行政区的查询范围，请稍后重试。",ADMIN_INCOMPLETE:"上游行政区数据不完整，未替换已有结果，请重试。",
      ADMIN_TOO_LARGE:"行政区数据量过大，请减少所选层级后重试。",ADMIN_NETWORK:"行政区查询连接失败，请稍后重试。",
      ADMIN_INVALID_QUERY:"行政区关系编号或层级无效，请重新选择。",ADMIN_UNAVAILABLE:"行政区查询服务暂时不可用，请稍后重试。"})[error?.message]
      || (error?.name === "AbortError" || error?.name === "TimeoutError" ? "行政区查询超时，请稍后重试。" : "下级行政区读取失败，请稍后重试。");
  }
  async function boundedText(response,limit) {
    if (Number(response.headers.get("content-length")) > limit) {await response.body?.cancel();throw Error("ADMIN_TOO_LARGE");}
    if (!response.body) throw Error("ADMIN_INCOMPLETE");
    const reader = response.body.getReader(), parts = [];let size = 0;
    try {while (true) {const {done,value} = await reader.read();if (done) break;size += value.length;
      if (size > limit) throw Error("ADMIN_TOO_LARGE");parts.push(value);}
    } catch (error) {await reader.cancel().catch(()=>{});throw error;} finally {reader.releaseLock();}
    const bytes = new Uint8Array(size);let offset = 0;for (const part of parts) {bytes.set(part,offset);offset += part.length;}
    return new TextDecoder().decode(bytes);
  }
  async function handle(request,{fetcher=fetch,now=()=>Date.now(),sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))}={}) {
    const json = (body,status=200) => new Response(JSON.stringify(body),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});
    if (request.method !== "GET") return json({error:"ADMIN_INVALID_QUERY"},405);
    let value;try {value = parse(new URL(request.url));} catch {return json({error:"ADMIN_INVALID_QUERY"},400);}
    const encoded = new URLSearchParams({data:query(value)}).toString(), limit = value.mode === "levels" ? 8*1024*1024 : 32*1024*1024;
    const deadline = now() + (value.mode === "levels" ? 44000 : 74000);
    let last = "ADMIN_NETWORK";
    for (let attempt=0;attempt<2;attempt++) {
      if (request.signal.aborted) return json({error:"ADMIN_TIMEOUT"},408);
      const remaining = deadline-now();if (remaining <= 0) break;
      const controller = new AbortController(), abort = () => controller.abort();
      request.signal.addEventListener("abort",abort,{once:true});
      const timer = setTimeout(abort,Math.min(remaining,attempt === 0 ? (value.mode === "levels" ? 25000 : 40000) : remaining));
      let retryAfter = 0;
      try {
        const method = attempt === 0 ? "GET" : "POST";
        const response = await fetcher(endpoint+(method === "GET" ? "?"+encoded : ""),{method,credentials:"omit",redirect:"manual",signal:controller.signal,
          headers:{Accept:"application/json",...(method === "POST" ? {"Content-Type":"application/x-www-form-urlencoded;charset=UTF-8"} : {})},
          ...(method === "POST" ? {body:encoded} : {})});
        if (!response.ok) {
          const status = response.status;retryAfter = Math.max(0,Number(response.headers.get("retry-after"))||0)*1000;
          await response.body?.cancel();last = status === 429 ? "ADMIN_RATE_LIMIT" : "ADMIN_UNAVAILABLE";
          if (![408,429,500,502,503,504].includes(status)) return json({error:last},502);
        } else {
          const text = await boundedText(response,limit);let payload;
          try {payload = JSON.parse(text);} catch {last = "ADMIN_INCOMPLETE";if (attempt) return json({error:last},502);}
          if (payload) {try {validate(payload,value);} catch (error) {return json({error:error.message},error.message === "ADMIN_TOO_LARGE" ? 413 : 502);}
            return json(payload);}
        }
      } catch (error) {
        if (error.message === "ADMIN_TOO_LARGE" || error.message === "ADMIN_INCOMPLETE") return json({error:error.message},error.message === "ADMIN_TOO_LARGE" ? 413 : 502);
        last = controller.signal.aborted ? "ADMIN_TIMEOUT" : "ADMIN_NETWORK";
      } finally {clearTimeout(timer);request.signal.removeEventListener("abort",abort);}
      if (request.signal.aborted) return json({error:"ADMIN_TIMEOUT"},408);
      if (attempt === 0 && retryAfter < deadline-now()) await sleep(Math.max(250,retryAfter));else if (retryAfter) break;
    }
    return json({error:last},last === "ADMIN_RATE_LIMIT" ? 429 : last === "ADMIN_TIMEOUT" ? 504 : 502);
  }
  async function load(value,{fetcher=fetch,signal}={}) {
    const input = parameters(value), params = new URLSearchParams({id:String(input.id),mode:input.mode});
    if (input.levels.length) params.set("levels",input.levels.join(","));
    const response = await fetcher("/api/administrative?"+params,{cache:"no-store",credentials:"same-origin",
      signal:signal || AbortSignal.timeout(input.mode === "levels" ? 50000 : 80000),headers:{Accept:"application/json"}});
    const payload = await response.json();
    if (!response.ok) throw Error(/^ADMIN_[A-Z_]+$/u.test(payload?.error || "") ? payload.error : "ADMIN_UNAVAILABLE");
    return validate(payload,input);
  }
  return {parameters,parse,query,validate,message,handle,load};
}
globalThis.HuayuAdministrativeQueries = createHuayuAdministrativeQueries();
