(function (root) {
  "use strict";
  const key = "huayu-model-appearance-v1";
  let mode = "color";
  try { if (root.localStorage.getItem(key) === "white") mode = "white"; } catch {}
  const white = {value: mode === "white" ? 1 : 0};
  const walls = [222, 98].map(level => ({get value() { return white.value * level / 255; }}));
  const wall = night => walls[Number(Boolean(night))];
  const original = new WeakMap(), bound = new WeakSet();

  function setMode(next) {
    if (!["white", "color"].includes(next)) throw Error("未知的三维模型配色");
    mode = next;
    white.value = Number(mode === "white");
    let saved = true;
    try { root.localStorage.setItem(key, mode); } catch { saved = false; }
    root.dispatchEvent(new CustomEvent("huayu-model-appearance-change", {detail: {mode, saved}}));
    return {mode, saved};
  }

  const neutralColor = night => night ? "#626262" : "#dedede";
  const isNeutral = (map, id, night) => map.getPaintProperty(id, "fill-extrusion-color") === neutralColor(night);

  // Keep the exact source expression (including zoom stops and tag precedence)
  // with its layer. Reloads can replace a layer without changing the ID.
  function paint(map, id, night, satellite) {
    const layer = map.getLayer(id);
    if (!layer) return;
    const name = "fill-extrusion-color";
    if (mode === "white" && !satellite) {
      const value = neutralColor(night);
      const current = map.getPaintProperty(id, name);
      if (current === value) return;
      original.set(layer, current);
      map.setPaintProperty(id, name, value);
    } else if (original.has(layer)) {
      map.setPaintProperty(id, name, original.get(layer) ?? null);
      original.delete(layer);
    }
  }

  // Change albedo after textures, vertex colors and per-instance overrides.
  // Alpha masks, normals, lighting and the underlying assets are unchanged.
  function bind(material, night, bridge = false) {
    if (bound.has(material)) return;
    bound.add(material);
    const compile = material.onBeforeCompile;
    const key = material.customProgramCacheKey?.() || "";
    const neutral = bridge
      ? "vec3(dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722)))"
      : night ? "vec3(0.122)" : "vec3(0.73)";
    material.customProgramCacheKey = () => key + ":huayu-model-v1:" + neutral;
    material.onBeforeCompile = function(shader, renderer) {
      compile?.call(this, shader, renderer);
      shader.uniforms.huayuWhiteModel = white;
      shader.fragmentShader = "uniform float huayuWhiteModel;\n" + shader.fragmentShader
        .replace("#include <alphatest_fragment>",
          "#include <alphatest_fragment>\nif (huayuWhiteModel > 0.5) diffuseColor.rgb = " + neutral + ";")
        .replace("#include <emissivemap_fragment>",
          "#include <emissivemap_fragment>\nif (huayuWhiteModel > 0.5) totalEmissiveRadiance = vec3(0.0);");
    };
  }

  root.HuayuModelAppearance = Object.freeze({getMode: () => mode, setMode, paint, isNeutral, bind, wall});
})(globalThis);
