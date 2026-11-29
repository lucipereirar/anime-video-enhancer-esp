/* global AE_SHADERS, AE_MPV */
(() => {
  if (window.__animeEnhancerLoaded) return;
  window.__animeEnhancerLoaded = true;

  const DEFAULTS = {
    enabled: true,
    preset: 'equilibrado',
    sharpness: 0.35,
    edge: 0.15,
    thin: 0.2,
    darken: 0.25,
    maxScale: 4,
    compare: false,
    mode: 'cnn',        // 'cnn' (Anime4K) | 'clasico'
    cnnSize: 'M',       // S | M | L
    restore: 'off'      // off | S | M
  };
  const UPSCALE_FILE = (sz) => `Anime4K_Upscale_CNN_x2_${sz}.glsl`;
  const RESTORE_FILE = (sz) => `Anime4K_Restore_CNN_${sz}.glsl`;
  const MAX_W = 3840, MAX_H = 2160;

  let settings = { ...DEFAULTS };
  let lastReport = '';
  const enhancers = new Map(); // <video> -> Enhancer

  // ---------- Utilidades WebGL ----------
  function compile(gl, type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(sh);
      gl.deleteShader(sh);
      throw new Error('Shader: ' + log);
    }
    return sh;
  }
  function program(gl, fragSrc) {
    const p = gl.createProgram();
    gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, AE_SHADERS.vert));
    gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fragSrc));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('Link: ' + gl.getProgramInfoLog(p));
    const uniforms = {};
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) {
      const name = gl.getActiveUniform(p, i).name;
      uniforms[name] = gl.getUniformLocation(p, name);
    }
    return { p, u: uniforms };
  }
  function makeTex(gl) {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  // ---------- Mejorador por cada <video> ----------
  class Enhancer {
    constructor(video) {
      this.v = video;
      this.state = 'idle';   // idle | running | blocked | error
      this.reason = '';
      this.canvas = null;
      this.gl = null;
      this.pending = false;
      this.outW = 0; this.outH = 0;
      this.onEvent = () => this.start();
      for (const ev of ['loadeddata', 'playing', 'play', 'seeked', 'resize']) video.addEventListener(ev, this.onEvent);
      this.ro = new ResizeObserver(() => this.state === 'running' && this.render());
      this.ro.observe(video);
      this.start();
    }

    start() {
      if (!settings.enabled || this.state === 'blocked' || this.state === 'error') return;
      if (!this.v.isConnected || this.v.readyState < 2 || !this.v.videoWidth) return;
      if (this.v.mediaKeys) return this.block('Video protegido con DRM: el navegador no permite leer sus fotogramas.');
      try {
        if (!this.gl) this.initGL();
      } catch (e) {
        this.state = 'error'; this.reason = String(e.message || e);
        this.teardownGL(); report(); return;
      }
      if (this.state !== 'running') { this.state = 'running'; report(); }
      this.render();
      this.schedule();
    }

    schedule() {
      if (this.pending || this.state !== 'running') return;
      this.pending = true;
      const next = () => { this.pending = false; if (this.state !== 'running') return; this.render(); if (!this.v.paused) this.schedule(); };
      if ('requestVideoFrameCallback' in this.v) this.v.requestVideoFrameCallback(next);
      else requestAnimationFrame(next);
    }

    initGL() {
      const c = document.createElement('canvas');
      c.className = 'anime-enhancer-canvas';
      Object.assign(c.style, { position: 'absolute', pointerEvents: 'none', margin: '0', padding: '0', border: '0' });
      const gl = c.getContext('webgl2', { alpha: false, antialias: false, depth: false, preserveDrawingBuffer: false, powerPreference: 'high-performance' });
      if (!gl) throw new Error('WebGL2 no disponible (revisa la aceleración por hardware).');
      this.canvas = c; this.gl = gl;
      this.progUp = program(gl, AE_SHADERS.upscale);
      this.progRefine = program(gl, AE_SHADERS.refine);
      this.progFinal = program(gl, AE_SHADERS.final);
      this.srcTex = makeTex(gl);
      this.texA = makeTex(gl); this.texB = makeTex(gl);
      this.fbA = gl.createFramebuffer(); this.fbB = gl.createFramebuffer();
      this.vao = gl.createVertexArray();
      this.floatOK = !!gl.getExtension('EXT_color_buffer_float');
      this.cnn = null; this.cnnKey = ''; this.cnnError = ''; this.cnnLoading = '';
      c.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.teardownGL(); this.state = 'idle'; });
      this.v.insertAdjacentElement('afterend', c);
    }

    // ---------- Anime4K (CNN) ----------
    cnnWanted() { return settings.mode === 'cnn' ? `${settings.cnnSize}|${settings.restore}` : ''; }

    ensureCnn() {
      const key = this.cnnWanted();
      if (key === this.cnnKey || key === this.cnnLoading) return;
      if (this.cnn) { this.disposeCnn(); }
      this.cnnKey = ''; this.cnnError = '';
      if (!key) { report(); return; }
      if (!this.floatOK) { this.cnnError = 'Tu GPU/navegador no soporta texturas flotantes (EXT_color_buffer_float); usando modo clásico.'; report(); return; }
      this.cnnLoading = key;
      const files = [UPSCALE_FILE(settings.cnnSize), UPSCALE_FILE('S')];
      if (settings.restore !== 'off') files.push(RESTORE_FILE(settings.restore));
      Promise.all(files.map(AE_MPV.loadText)).then((texts) => {
        if (this.cnnLoading !== key || !this.gl) return;
        this.cnnLoading = '';
        const t0 = performance.now();
        try {
          const gl = this.gl;
          this.cnn = {
            up1: new AE_MPV.MpvShader(gl, texts[0], files[0]),
            up2Text: texts[1],
            up2: null, // segunda pasada x2 (variante S), se compila sólo si hace falta
            restore: texts[2] ? new AE_MPV.MpvShader(gl, texts[2], files[2]) : null
          };
          this.cnnKey = key;
          console.debug(`[Anime Enhancer] CNN ${key} compilada en ${Math.round(performance.now() - t0)} ms`);
        } catch (e) {
          this.cnnError = String(e.message || e);
          this.disposeCnn();
          this.cnnKey = key; // no reintentar en bucle
          console.warn('[Anime Enhancer]', e);
        }
        report();
        this.render();
      }).catch((e) => { this.cnnLoading = ''; this.cnnKey = key; this.cnnError = String(e.message || e); report(); });
    }

    disposeCnn() {
      if (this.cnn && this.gl) {
        for (const k of ['up1', 'up2', 'restore']) if (this.cnn[k]) this.cnn[k].dispose();
      }
      this.cnn = null;
    }

    teardownGL() {
      this.cnn = null; this.cnnKey = ''; this.cnnLoading = '';
      if (this.gl) { const ext = this.gl.getExtension('WEBGL_lose_context'); if (ext) ext.loseContext(); }
      if (this.canvas) this.canvas.remove();
      this.gl = null; this.canvas = null; this.outW = this.outH = 0;
    }

    block(reason) {
      this.state = 'blocked'; this.reason = reason;
      this.teardownGL(); report();
    }

    stop() {
      this.state = 'idle'; this.teardownGL(); report();
    }

    destroy() {
      for (const ev of ['loadeddata', 'playing', 'play', 'seeked', 'resize']) this.v.removeEventListener(ev, this.onEvent);
      this.ro.disconnect();
      this.state = 'idle'; this.teardownGL();
    }

    // Calcula la zona visible del video (respetando object-fit: contain / fill)
    layout() {
      const v = this.v, cs = getComputedStyle(v);
      const ew = v.clientWidth, eh = v.clientHeight;
      const vw = v.videoWidth, vh = v.videoHeight;
      let w = ew, h = eh, x = 0, y = 0;
      if (cs.objectFit !== 'fill') {
        const s = Math.min(ew / vw, eh / vh);
        w = vw * s; h = vh * s; x = (ew - w) / 2; y = (eh - h) / 2;
      }
      const st = this.canvas.style;
      if (cs.position === 'fixed') {
        const r = v.getBoundingClientRect();
        st.position = 'fixed'; st.left = (r.left + v.clientLeft + x) + 'px'; st.top = (r.top + v.clientTop + y) + 'px';
      } else {
        st.position = 'absolute';
        st.left = (v.offsetLeft + v.clientLeft + x) + 'px'; st.top = (v.offsetTop + v.clientTop + y) + 'px';
      }
      st.width = w + 'px'; st.height = h + 'px';
      st.zIndex = cs.zIndex === 'auto' ? '' : cs.zIndex;
      st.display = (w < 2 || h < 2 || cs.display === 'none' || cs.visibility === 'hidden') ? 'none' : 'block';

      const dpr = window.devicePixelRatio || 1;
      let ow = Math.round(w * dpr), oh = Math.round(h * dpr);
      const maxS = Math.max(1, settings.maxScale);
      const lim = Math.min(1, (vw * maxS) / ow, (vh * maxS) / oh, MAX_W / ow, MAX_H / oh);
      ow = Math.max(1, Math.round(ow * lim)); oh = Math.max(1, Math.round(oh * lim));
      return { ow, oh, vw, vh };
    }

    resizeTargets(ow, oh) {
      const gl = this.gl;
      this.canvas.width = ow; this.canvas.height = oh;
      for (const [tex, fb] of [[this.texA, this.fbA], [this.texB, this.fbB]]) {
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, ow, oh, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      }
      this.outW = ow; this.outH = oh;
      report();
    }

    render() {
      const gl = this.gl;
      if (!gl || this.state !== 'running' || !this.v.videoWidth) return;
      this.ensureCnn();
      const { ow, oh, vw, vh } = this.layout();
      if (ow !== this.outW || oh !== this.outH) this.resizeTargets(ow, oh);

      // Subir el fotograma actual (sin voltear: fila superior en v = 0, igual que mpv)
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.srcTex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      try {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, this.v);
      } catch (e) {
        return this.block('Video de otro dominio sin permiso CORS: el navegador no deja procesarlo.');
      }
      gl.bindVertexArray(this.vao);

      // Etapa CNN (Anime4K): restauración opcional + reescalado x2 (x4 si hace falta)
      let cur = { tex: this.srcTex, w: vw, h: vh };
      let label = 'Clásico';
      if (this.cnn) {
        try {
          if (this.cnn.restore) cur = this.cnn.restore.run(cur);
          const ratio = Math.min(ow / cur.w, oh / cur.h);
          // Igual que la condición //!WHEN de Anime4K: sólo escalar si la ganancia es > 1.2
          if (ratio > 1.2) {
            cur = this.cnn.up1.run(cur);
            if (ratio > 2.4) {
              if (!this.cnn.up2) this.cnn.up2 = new AE_MPV.MpvShader(gl, this.cnn.up2Text, UPSCALE_FILE('S'));
              cur = this.cnn.up2.run(cur);
            }
          }
          label = `Anime4K ${settings.cnnSize}` + (this.cnn.restore ? ` + Restore ${settings.restore}` : '') +
            (ratio > 2.4 ? ' (x4)' : ratio > 1.2 ? ' (x2)' : ' (sin escalar)');
        } catch (e) {
          this.cnnError = String(e.message || e);
          this.disposeCnn();
          cur = { tex: this.srcTex, w: vw, h: vh };
          console.warn('[Anime Enhancer]', e);
        }
      }
      if (label !== this.label) { this.label = label; report(); }

      gl.viewport(0, 0, ow, oh);

      // Pasada 1: reescalado Catmull-Rom hasta la resolución de pantalla
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbA);
      gl.useProgram(this.progUp.p);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, cur.tex);
      gl.uniform1i(this.progUp.u.src, 1);
      gl.uniform2f(this.progUp.u.srcSize, cur.w, cur.h);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      // Pasada 2: refinado de líneas
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbB);
      gl.useProgram(this.progRefine.p);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.texA);
      const U = this.progRefine.u;
      gl.uniform1i(U.tex, 1);
      gl.uniform2f(U.px, 1 / ow, 1 / oh);
      gl.uniform1f(U.scale, ow / cur.w);
      gl.uniform1f(U.edgeK, settings.edge);
      gl.uniform1f(U.thin, settings.thin);
      gl.uniform1f(U.darken, settings.darken);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      // Pasada 3: nitidez + comparación -> pantalla
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.useProgram(this.progFinal.p);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.srcTex);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, this.texB);
      const F = this.progFinal.u;
      gl.uniform1i(F.tex, 2);
      gl.uniform1i(F.orig, 0);
      gl.uniform2f(F.px, 1 / ow, 1 / oh);
      gl.uniform1f(F.sharp, settings.sharpness);
      gl.uniform1f(F.split, settings.compare ? 0.5 : -1);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    info() {
      return { state: this.state, reason: this.reason || this.cnnError, mode: this.state === 'running' ? (this.cnnLoading ? 'Cargando Anime4K…' : this.label) : '', src: this.v.videoWidth ? `${this.v.videoWidth}x${this.v.videoHeight}` : '', out: this.outW ? `${this.outW}x${this.outH}` : '' };
    }
  }

  // ---------- Detección de videos ----------
  function scan() {
    for (const v of document.querySelectorAll('video')) {
      if (!enhancers.has(v)) enhancers.set(v, new Enhancer(v));
    }
    for (const [v, e] of enhancers) {
      if (!v.isConnected) { e.destroy(); enhancers.delete(v); }
    }
    report();
  }
  let scanTimer = 0;
  new MutationObserver(() => {
    if (scanTimer) return;
    scanTimer = setTimeout(() => { scanTimer = 0; scan(); }, 400);
  }).observe(document.documentElement, { childList: true, subtree: true });

  // ---------- Ajustes ----------
  function applySettings() {
    for (const e of enhancers.values()) {
      if (!settings.enabled) { if (e.state === 'running') e.stop(); }
      else { e.start(); if (e.state === 'running') e.render(); }
    }
  }
  chrome.storage.sync.get(DEFAULTS, (s) => { settings = { ...DEFAULTS, ...s }; scan(); });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') return;
    for (const k in changes) settings[k] = changes[k].newValue;
    applySettings();
  });

  // ---------- Estado para el popup ----------
  function report() {
    const videos = [...enhancers.values()].map((e) => e.info()).filter((i) => i.src || i.state !== 'idle');
    const json = JSON.stringify(videos);
    if (json === lastReport) return;
    lastReport = json;
    try { chrome.runtime.sendMessage({ type: 'ae-status', videos }); } catch (_) { /* extensión recargada */ }
  }
})();
