// Conversor de shaders en formato "user shader" de mpv (como los de Anime4K) a WebGL2.
// Cada archivo .glsl trae varias pasadas separadas por //!DESC. El cuerpo GLSL se
// deja intacto: se le anteponen #define que traducen las macros de mpv (X_tex,
// X_texOff, X_pos, X_pt, X_size) a funciones de WebGL2.
/* exported AE_MPV */
var AE_MPV = (() => {
  const VERT = `#version 300 es
out vec2 uv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  uv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

  // ---------- Parser ----------
  function parse(src) {
    return src.split(/(?=^\/\/!DESC)/m)
      .filter((block) => /^\/\/!DESC/.test(block))
      .map((block) => {
        const dir = (k) => [...block.matchAll(new RegExp(`^//!${k}[ \\t]+(.+)$`, 'gm'))].map((m) => m[1].trim());
        return {
          desc: dir('DESC')[0],
          hook: dir('HOOK')[0] || 'MAIN',
          binds: dir('BIND'),
          save: dir('SAVE')[0] || dir('HOOK')[0] || 'MAIN',
          width: dir('WIDTH')[0] || null,
          height: dir('HEIGHT')[0] || null,
          body: block.replace(/^\/\/!.*$/gm, '')
        };
      });
  }

  // Evalúa expresiones en notación polaca inversa de mpv, p. ej. "conv2d_last_tf.w 2 *"
  function evalRPN(expr, sizes) {
    const st = [];
    for (const tok of expr.split(/\s+/)) {
      if (/^-?[\d.]+$/.test(tok)) { st.push(parseFloat(tok)); continue; }
      const m = tok.match(/^(\w+)\.(w|h|width|height)$/);
      if (m) {
        const s = sizes[m[1]];
        if (!s) throw new Error(`Textura desconocida en expresión: ${m[1]}`);
        st.push(m[2][0] === 'w' ? s.w : s.h); continue;
      }
      const b = st.pop(), a = st.pop();
      switch (tok) {
        case '+': st.push(a + b); break;
        case '-': st.push(a - b); break;
        case '*': st.push(a * b); break;
        case '/': st.push(a / b); break;
        case '>': st.push(a > b ? 1 : 0); break;
        case '<': st.push(a < b ? 1 : 0); break;
        default: throw new Error(`Operador no soportado: ${tok}`);
      }
    }
    return st.pop();
  }

  // ---------- Traducción a GLSL ES 3.0 ----------
  function toWebGL2(pass) {
    const names = [...new Set([...pass.binds, pass.hook])];
    const macros = names.map((n) => `
uniform sampler2D ${n}_raw;
#define ${n}_size vec2(textureSize(${n}_raw, 0))
#define ${n}_pt (1.0 / ${n}_size)
#define ${n}_pos uv
#define ${n}_tex(p) texture(${n}_raw, (p))
#define ${n}_texOff(o) texture(${n}_raw, uv + (o) * ${n}_pt)`).join('\n');
    // HOOKED es un alias de la textura enganchada
    const hooked = `
#define HOOKED_raw ${pass.hook}_raw
#define HOOKED_size ${pass.hook}_size
#define HOOKED_pt ${pass.hook}_pt
#define HOOKED_pos uv
#define HOOKED_tex(p) ${pass.hook}_tex(p)
#define HOOKED_texOff(o) ${pass.hook}_texOff(o)`;
    return `#version 300 es
precision highp float;
precision highp int;
in vec2 uv;
out vec4 ae_out;
${macros}
${hooked}
${pass.body}
void main() { ae_out = hook(); }`;
  }

  function compile(gl, type, src, desc) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(sh);
      gl.deleteShader(sh);
      throw new Error(`No compila "${desc}": ${log}`);
    }
    return sh;
  }

  // ---------- Programa mpv compilado para un contexto ----------
  class MpvShader {
    constructor(gl, src, name) {
      this.gl = gl;
      this.name = name;
      const vs = compile(gl, gl.VERTEX_SHADER, VERT, 'vertex');
      this.passes = parse(src).map((pass) => {
        const p = gl.createProgram();
        gl.attachShader(p, vs);
        gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, toWebGL2(pass), pass.desc));
        gl.linkProgram(p);
        if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`Link "${pass.desc}": ${gl.getProgramInfoLog(p)}`);
        const loc = {};
        for (const n of new Set([...pass.binds, pass.hook])) loc[n] = gl.getUniformLocation(p, n + '_raw');
        return { ...pass, program: p, loc, tex: gl.createTexture(), fb: gl.createFramebuffer(), w: 0, h: 0 };
      });
      if (!this.passes.length) throw new Error(`"${name}" no contiene pasadas`);
    }

    // Ejecuta todas las pasadas. `input` = { tex, w, h } usado como MAIN.
    // Devuelve el nuevo MAIN (textura RGBA16F).
    run(input) {
      const gl = this.gl;
      const tex = { MAIN: input };
      for (const pass of this.passes) {
        const sizes = {};
        for (const k in tex) sizes[k] = { w: tex[k].w, h: tex[k].h };
        const base = tex[pass.hook] || input;
        const w = Math.round(pass.width ? evalRPN(pass.width, sizes) : base.w);
        const h = Math.round(pass.height ? evalRPN(pass.height, sizes) : base.h);

        if (w !== pass.w || h !== pass.h) {
          gl.bindTexture(gl.TEXTURE_2D, pass.tex);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
          for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
            [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
          gl.bindFramebuffer(gl.FRAMEBUFFER, pass.fb);
          gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, pass.tex, 0);
          pass.w = w; pass.h = h;
        }

        gl.bindFramebuffer(gl.FRAMEBUFFER, pass.fb);
        gl.viewport(0, 0, w, h);
        gl.useProgram(pass.program);
        let unit = 0;
        for (const n in pass.loc) {
          const t = tex[n];
          if (!t) throw new Error(`"${pass.desc}" necesita la textura ${n}, que no existe aún`);
          gl.activeTexture(gl.TEXTURE0 + unit);
          gl.bindTexture(gl.TEXTURE_2D, t.tex);
          gl.uniform1i(pass.loc[n], unit++);
        }
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        tex[pass.save] = { tex: pass.tex, w, h };
      }
      return tex.MAIN;
    }

    dispose() {
      const gl = this.gl;
      for (const p of this.passes) { gl.deleteProgram(p.program); gl.deleteTexture(p.tex); gl.deleteFramebuffer(p.fb); }
    }
  }

  // Cache de textos de shader (se descargan una sola vez por frame/página)
  const textCache = new Map();
  function loadText(file) {
    if (!textCache.has(file)) {
      textCache.set(file, fetch(chrome.runtime.getURL('enhancer/anime4k/' + file)).then((r) => {
        if (!r.ok) throw new Error(`No se pudo cargar ${file}`);
        return r.text();
      }));
    }
    return textCache.get(file);
  }

  return { parse, evalRPN, toWebGL2, MpvShader, loadText };
})();
