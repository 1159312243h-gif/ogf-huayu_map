(function(root) {
  "use strict";
  const key = "huayu-perspective-hide-text-v1";
  let hidden = false;
  try { hidden = root.localStorage.getItem(key) === "true"; } catch {}
  const states = new WeakMap();
  let active;
  function setHidden(value) {
    hidden = !!value;
    let saved = true;
    try { root.localStorage.setItem(key,String(hidden)); } catch { saved = false; }
    if (active) refresh(active);
    root.dispatchEvent(new CustomEvent("huayu-perspective-labels", {detail:{hidden,saved}}));
    return {hidden,saved};
  }

  // The stock distance rule uses the height above the target, which goes
  // to zero when looking horizontally. Use distance in projected tile widths
  // instead. Keep full building footprints around the camera, then reduce
  // detail by one level per doubling of distance, even at exactly 90 degrees.
  function buildingZoom(zoom, distance) {
    const level = Math.min(18, Math.max(0,Math.floor(zoom)));
    const radius = Math.max(0,distance) * 2 ** level;
    const near = Math.min(level,14);
    const detail = level - Math.max(0,Math.log2(Math.max(1,radius / 3)));
    const skyline = near - Math.max(0,Math.log2(Math.max(1,distance * 2 ** near / 7)));
    return Math.max(0, Math.ceil(Math.max(detail,skyline)));
  }

  function install(map, huayu) {
    if (states.has(map)) return;
    const state = {map, huayu, active:false, writing:false, text:new Map(), sources:new Map()};
    states.set(map,state);
    state.style = () => { if (state.active) refresh(state); };
    map.on("styledata",state.style);
    map.once("remove",()=>{
      if (active===state) active=null;
      map.off("styledata",state.style);
      states.delete(map);
    });
  }

  function refresh(state) {
    const {map, text, sources} = state;
    if (state.writing || !map.style || !map.getLayersOrder().length) return;
    state.writing=true;
    try {
      const mask = state.active && map.getPitch()>0 && hidden;
      if (mask || text.size) {
        for (const [id,record] of text) {
          if (map.getLayer(id)!==record.layer) text.delete(id);
          else if (!mask) {
            map.setPaintProperty(id,"text-opacity",record.opacity ?? null);
            map.setPaintProperty(id,"text-opacity-transition",record.transition ?? null);
            if (record.shield) {
              map.setPaintProperty(id,"icon-opacity",record.icon ?? null);
              map.setPaintProperty(id,"icon-opacity-transition",record.iconTransition ?? null);
            }
            text.delete(id);
          }
        }
        if (mask) for (const id of map.getLayersOrder()) {
          const layer=map.getLayer(id);
          if (layer?.type!=="symbol" || !map.getLayoutProperty(id,"text-field")) continue;
          const opacity=map.getPaintProperty(id,"text-opacity");
          if (opacity===0) continue;
          if (!text.has(id)) {
            const shield = id.startsWith("highway-shield");
            const record={layer,opacity,transition:map.getPaintProperty(id,"text-opacity-transition"),shield};
            text.set(id,record);
            if (shield) {
              record.icon=map.getPaintProperty(id,"icon-opacity");
              record.iconTransition=map.getPaintProperty(id,"icon-opacity-transition");
              map.setPaintProperty(id,"icon-opacity-transition",{duration:0,delay:0});
              map.setPaintProperty(id,"icon-opacity",0);
            }
            map.setPaintProperty(id,"text-opacity-transition",{duration:0,delay:0});
          }
          map.setPaintProperty(id,"text-opacity",0);
        }
      }
      if (!state.huayu) return;
      const tilted = state.active && map.getPitch()>0;
      for (const id of ["openmaptiles","ogf-atlas-huayu-live-buildings"]) {
        const source=map.getSource(id);
        if (!source) continue;
        const saved=sources.get(id);
        if (tilted && source!==saved?.source) {
          sources.set(id,{source,original:source.calculateTileZoom});
          source.calculateTileZoom=buildingZoom;
        } else if (!tilted && saved) {
          if (source===saved.source) source.calculateTileZoom=saved.original;
          sources.delete(id);
        }
      }
      const base=map.getLayer("building-3d");
      if (base && base!==state.base) {
        state.base=base;
        state.originalMin=base.minzoom;
      }
      if (base) {
        const minimum=tilted ? Math.min(13,state.originalMin ?? 0) : state.originalMin;
        if (base.minzoom!==minimum) map.setLayerZoomRange(base.id,minimum,base.maxzoom ?? 24);
      }
    } finally {state.writing=false;}
  }

  function sync(map) {
    const next=map && states.get(map);
    if (active && active!==next) {
      if (active.frame!=null) root.cancelAnimationFrame(active.frame);
      active.frame=null;
      active.active=false;
      refresh(active);
    }
    active=next;
    if (next) {
      const elevated=map.getPitch()>0;
      if (!next.active || next.elevated!==elevated) {
        next.active=true;
        next.elevated=elevated;
        refresh(next);
      }
    }
  }

  // A raised target should not also multiply the far clip distance by
  // 1/cos(pitch). Use the same bounded depth as the visible horizon at 80°.
  function stabilize(transform) {
    if (!transform.overrideNearFarZ || !transform.height) return;
    if (transform.pitch <= 75) {
      if (!transform.autoCalculateNearFarZ) transform.clearNearFarZOverride();
      return;
    }
    const depth = transform.height * 10.1;
    transform.overrideNearFarZ(transform.height / 50, depth);
  }
  // At exactly 90° the screen centre has no unique intersection with
  // the ground. Animate pitch directly, without easeTo's centre unprojection.
  function tilt(map, pitch, bearing) {
    const state=states.get(map);
    if (!state) return false;
    if (state.frame != null) root.cancelAnimationFrame(state.frame);
    state.frame=null;
    const start=map.getPitch();
    if (Math.min(start,pitch)<70 || Math.abs(start-pitch)<0.2 ||
        Math.abs(((map.getBearing()-bearing+540)%360)-180)>0.51 ||
        root.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return false;
    const initial=map.getCenter(), zoom=map.getZoom(), started=root.performance.now();
    let last=start;
    const step=now=>{
      state.frame=null;
      if (state!==active || !state.active || map.isMoving() ||
          Math.abs(map.getPitch()-last)>0.0001 || Math.abs(map.getZoom()-zoom)>0.0001) return;
      const center=map.getCenter();
      if (Math.abs(center.lng-initial.lng)>1e-7 || Math.abs(center.lat-initial.lat)>1e-7) return;
      const t=Math.max(0,Math.min(1,(now-started)/150));
      last=t===1 ? pitch : start+(pitch-start)*t*(2-t);
      map.jumpTo({pitch:last,bearing});
      if (t<1) state.frame=root.requestAnimationFrame(step);
    };
    state.frame=root.requestAnimationFrame(step);
    return true;
  }
  root.HuayuPerspective=Object.freeze({tilt,setHidden,getHidden:()=>hidden,install,sync,stabilize,buildingZoom});
})(globalThis);
