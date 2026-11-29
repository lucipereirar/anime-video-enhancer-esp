// Content script: dibuja los subtítulos sobre el video y, en modo nativo,
// toma la pista completa del sitio (YouTube o <track>), la arma en frases completas,
// la traduce por lotes con contexto y la muestra sincronizada con el video.
(() => {
  if (window.__subtitulosES) return;
  window.__subtitulosES = true;

  const C = globalThis.SubsCues;
  const isTop = window === window.top;
  let retranslateTimer = 0;
  let lastWarningAt = 0;
  const view = { fontSize: 28, bottomOffset: 10, showOriginal: false, subtitleStyle: 'movie' };
  chrome.storage.local.get(view).then((v) => Object.assign(view, v));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    for (const k of Object.keys(view)) if (changes[k]) view[k] = changes[k].newValue;
    // Cambió el glosario o el motor: volver a traducir lo que aún no se ha visto
    if (['glossaries', 'globalGlossary', 'translator', 'chatModel', 'groqKey'].some((k) => changes[k])) {
      clearTimeout(retranslateTimer);
      retranslateTimer = setTimeout(() => player?.retranslateAhead(), 1500);
    }
    if (box) {
      box.className = `subs-es-${view.subtitleStyle}`;
      positionBox();
    }
  });

  // ================= overlay =================
  let box = null;
  let textEl = null;
  let origEl = null;
  let hideTimer = null;
  let posTimer = null;

  function ensureBox() {
    if (!box) {
      box = document.createElement('div');
      box.id = 'subs-es-overlay';
      textEl = document.createElement('div');
      textEl.className = 'subs-es-text';
      origEl = document.createElement('div');
      origEl.className = 'subs-es-orig';
      box.append(textEl, origEl);
    }
    box.className = `subs-es-${view.subtitleStyle}`;
    // En pantalla completa hay que vivir dentro del elemento a pantalla completa.
    const fs = document.fullscreenElement;
    const host = fs && fs.tagName !== 'VIDEO' ? fs : document.documentElement;
    if (box.parentNode !== host) host.appendChild(box);
    if (!posTimer) posTimer = setInterval(positionBox, 300);
    return box;
  }

  function largestVideo() {
    let best = null;
    let bestArea = 0;
    for (const v of document.querySelectorAll('video')) {
      const r = v.getBoundingClientRect();
      if (r.width * r.height > bestArea) {
        best = v;
        bestArea = r.width * r.height;
      }
    }
    return best;
  }

  function findTargetRect() {
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      return r.width > 120 && r.height > 80 && r.bottom > 0 && r.top < innerHeight ? r : null;
    };
    let best = null;
    for (const v of document.querySelectorAll('video')) {
      const r = visible(v);
      if (r && (!best || r.width * r.height > best.width * best.height)) best = r;
    }
    if (!best && isTop) {
      for (const f of document.querySelectorAll('iframe')) {
        const r = visible(f);
        if (r && r.width > 300 && (!best || r.width * r.height > best.width * best.height)) best = r;
      }
    }
    return best;
  }

  function positionBox() {
    if (!box || box.style.display === 'none') return;
    ensureBox();
    const r = findTargetRect() || { left: 0, width: innerWidth, bottom: innerHeight, height: innerHeight };
    const scale = Math.min(1.6, Math.max(0.55, r.width / 1280));
    box.style.left = `${r.left + r.width / 2}px`;
    box.style.bottom = `${innerHeight - r.bottom + (r.height * view.bottomOffset) / 100}px`;
    box.style.maxWidth = `${r.width * 0.92}px`;
    textEl.style.fontSize = `${view.fontSize * scale}px`;
    origEl.style.fontSize = `${view.fontSize * scale * 0.6}px`;
  }

  // sticky = no se oculta solo (lo controla el reloj del video)
  function show(text, original, { sticky = false, ms } = {}) {
    if (!text) return hide();
    ensureBox();
    textEl.textContent = C.formatLines(text);
    const orig = view.showOriginal && original && original !== text ? C.formatLines(original, 60) : '';
    origEl.textContent = orig;
    origEl.style.display = orig ? 'block' : 'none';
    box.style.display = 'block';
    positionBox();
    clearTimeout(hideTimer);
    if (!sticky) hideTimer = setTimeout(hide, ms ?? readingMs(text));
  }

  const readingMs = (text) => Math.min(7000, Math.max(1800, 700 + text.length * 60));

  function hide() {
    clearTimeout(hideTimer);
    if (box) box.style.display = 'none';
  }

  function destroyBox() {
    hide();
    clearInterval(posTimer);
    posTimer = null;
    box?.remove();
    box = null;
  }

  document.addEventListener('fullscreenchange', () => box && ensureBox() && positionBox());

  // ================= reproductor de frases sincronizado =================
  // Recibe frases {start,end,text} en ms y las muestra según video.currentTime.
  class CuePlayer {
    constructor(video, cues, needsTranslation, lang = '') {
      this.video = video;
      this.lang = lang;
      this.cues = cues;
      this.tr = needsTranslation ? new Array(cues.length).fill(null) : cues.map((c) => c.text);
      this.busy = false;
      this.retryAt = 0;
      this.shown = null;
      this.timer = setInterval(() => this.tick(), 100);
      this.tick();
    }
    tick() {
      if (!this.video.isConnected) this.video = largestVideo() || this.video;
      const t = this.video.currentTime * 1000;
      const idx = C.findCue(this.cues, t);
      const text = idx >= 0 ? this.tr[idx] : null;
      const key = idx >= 0 ? `${idx}:${text ? 1 : 0}` : null;
      if (key !== this.shown) {
        this.shown = key;
        if (idx < 0) hide();
        else {
          if (activeAdapter === fileAdapter) siteSubs.check(this.cues[idx].text);
          if (text) show(text, this.cues[idx].text, { sticky: true });
        }
        // si aún no está traducida, esperamos (no mostramos fragmentos sin traducir)
      }
      this.pump(t);
    }
    // Traduce por lotes, priorizando lo que viene a continuación de la posición actual.
    pump(t) {
      if (this.busy || Date.now() < this.retryAt) return;
      const BATCH = 20;
      const from = Math.floor(C.nextCueIndex(this.cues, t) / BATCH) * BATCH;
      const limit = Math.min(this.cues.length, from + BATCH * 3);
      let b = -1;
      for (let i = from; i < limit; i += BATCH) {
        if (this.tr.slice(i, i + BATCH).some((x) => x === null)) {
          b = i;
          break;
        }
      }
      if (b < 0) return;
      this.busy = true;
      const lines = this.cues.slice(b, b + BATCH).map((c) => c.text);
      const context = this.cues.slice(Math.max(0, b - 5), b).map((c) => c.text);
      const next = this.cues.slice(b + BATCH, b + BATCH + 3).map((c) => c.text);
      chrome.runtime
        .sendMessage({ type: 'content:translateBatch', lines, context, next, lang: this.lang })
        .then((r) => {
          if (!r?.ok) throw new Error(r?.error || 'Error de traducción');
          r.lines.forEach((line, i) => (this.tr[b + i] = line || lines[i]));
          this.shown = null; // fuerza redibujar si la frase actual acaba de llegar
          if (r.warning && Date.now() - lastWarningAt > 60000) {
            lastWarningAt = Date.now();
            console.warn('[Subtítulos ES]', r.warning);
            show(`⚠️ ${r.warning}`, '', { ms: 5000 });
          }
        })
        .catch((e) => {
          this.retryAt = Date.now() + 5000;
          show(`⚠️ ${e.message}`, '', { ms: 4000 });
        })
        .finally(() => (this.busy = false));
    }
    // Olvida las traducciones de lo que viene (desde la frase siguiente) para pedirlas de nuevo
    retranslateAhead() {
      if (this.tr.every((x, i) => x === this.cues[i].text)) return; // no necesita traducción
      const t = this.video.currentTime * 1000;
      const from = Math.max(0, C.nextCueIndex(this.cues, t));
      for (let i = from; i < this.tr.length; i++) this.tr[i] = null;
      this.retryAt = 0;
    }
    stop() {
      clearInterval(this.timer);
      hide();
    }
  }

  let player = null;
  function startPlayer(video, words, lang, authored = false) {
    player?.stop();
    const cues = C.buildSentences(words, { authored });
    if (!cues.length) return false;
    player = new CuePlayer(video, cues, !/^es/.test(lang || ''), lang || '');
    return true;
  }

  // ================= adaptador: <track> genérico =================
  const trackAdapter = {
    track: null,
    prevMode: null,
    count: 0,
    watch: null,
    async start() {
      for (const video of document.querySelectorAll('video')) {
        const tracks = [...video.textTracks].filter((t) => t.kind === 'subtitles' || t.kind === 'captions');
        if (!tracks.length) continue;
        const track =
          tracks.find((t) => t.mode === 'showing') || tracks.find((t) => /^en/i.test(t.language)) || tracks[0];
        this.track = track;
        this.prevMode = track.mode;
        track.mode = 'hidden'; // carga las frases sin que el navegador las dibuje
        const load = () => {
          const n = track.cues ? track.cues.length : 0;
          if (n && n !== this.count) {
            this.count = n;
            startPlayer(video, C.wordsFromTrackCues([...track.cues]), track.language, true);
          }
        };
        // Las frases pueden tardar en cargar, y en directos siguen llegando.
        this.watch = setInterval(load, 1500);
        load();
        return true;
      }
      return false;
    },
    stop() {
      clearInterval(this.watch);
      if (this.track) this.track.mode = this.prevMode;
      this.track = null;
      this.count = 0;
    }
  };

  // ================= adaptador: archivos de subtítulos del reproductor =================
  // Muchos reproductores (anime, películas) descargan un .vtt/.srt/.ass y dibujan los
  // subtítulos ellos mismos. Detectamos el archivo descargado, lo leemos y lo reemplazamos.
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const SUB_FILE = /\.(vtt|srt|ass|ssa)(\?|&|#|$)/i;
  const NOT_SUBS = /thumb|sprite|storyboard|preview|seek/i;

  async function fetchText(url) {
    try {
      const r = await fetch(url);
      if (r.ok) return await r.text();
    } catch {}
    // Otro dominio sin CORS: lo pide el service worker.
    const r = await chrome.runtime.sendMessage({ type: 'content:fetchText', url });
    if (!r?.ok) throw new Error(r?.error || 'No pude descargar los subtítulos');
    return r.text;
  }

  // Registro propio de archivos de subtítulos descargados. Usamos PerformanceObserver porque
  // el registro del navegador se llena (~250 entradas) y deja de anotar archivos nuevos.
  const subLog = []; // {url, time}
  const isSubUrl = (u) => {
    let d = u;
    try {
      d = decodeURIComponent(u);
    } catch {}
    return SUB_FILE.test(d) && !NOT_SUBS.test(d);
  };
  const logEntries = (entries) => {
    for (const e of entries) if (isSubUrl(e.name)) subLog.push({ url: e.name, time: e.startTime });
    if (subLog.length > 50) subLog.splice(0, subLog.length - 50);
  };
  try {
    new PerformanceObserver((list) => logEntries(list.getEntries())).observe({ type: 'resource', buffered: true });
  } catch {
    logEntries(performance.getEntriesByType('resource'));
  }

  // Momento del último cambio de video: en sitios que cambian de episodio sin recargar,
  // solo valen los subtítulos descargados después de ese momento.
  let mediaEpoch = 0;
  let lastHref = location.href;
  const markMediaChange = () => {
    mediaEpoch = performance.now();
    if (activeAdapter === fileAdapter) fileAdapter.reset();
  };
  if (window.navigation) {
    navigation.addEventListener('navigate', (e) => {
      if (e.destination?.url && e.destination.url !== location.href) markMediaChange();
    });
  }
  setInterval(() => {
    if (location.href !== lastHref) {
      lastHref = location.href;
      // Si la Navigation API ya lo marcó hace poco, no movemos la marca hacia adelante.
      if (performance.now() - mediaEpoch > 3000) markMediaChange();
    }
  }, 500);

  const fileAdapter = {
    url: null,
    watch: null,
    findUrls() {
      return subLog.filter((x) => x.time >= mediaEpoch - 200).map((x) => x.url);
    },
    async start() {
      if (!largestVideo()) return false;
      // El reproductor puede tardar un poco en pedir el archivo.
      let urls = this.findUrls();
      for (let i = 0; i < 6 && !urls.length; i++) {
        await sleep(400);
        urls = this.findUrls();
      }
      for (let i = urls.length - 1; i >= 0; i--) {
        if (await this.load(urls[i])) {
          this.startWatch();
          return true;
        }
      }
      return false;
    },
    // Vigila si llega otro archivo (cambio de idioma o de episodio).
    startWatch() {
      clearInterval(this.watch);
      this.watch = setInterval(() => {
        const u = this.findUrls();
        const last = u[u.length - 1];
        if (last && last !== this.url) this.load(last);
      }, 1500);
    },
    // Cambió el video: soltamos los subtítulos anteriores y esperamos los nuevos.
    reset() {
      player?.stop();
      player = null;
      this.url = null;
      siteSubs.restore();
      show('⏳ Esperando los subtítulos del nuevo video…', '', { ms: 3000 });
    },
    async load(url) {
      try {
        const cues = C.parseSubtitleFile(await fetchText(url));
        if (!cues.length || C.isThumbnailTrack(cues)) return false;
        let decoded = url;
        try {
          decoded = decodeURIComponent(url);
        } catch {}
        const spanish =
          /(^|[\/_.-])(es|spa|spanish|esp|espanol|español)([\/_.-]|\d|$)/i.test(decoded.split('?')[0].split('/').pop()) ||
          C.looksSpanish(cues.map((c) => c.text).join(' '));
        this.url = url;
        siteSubs.restore();
        return startPlayer(largestVideo(), C.wordsFromCues(cues), spanish ? 'es' : '', true);
      } catch (e) {
        console.warn('[Subtítulos ES] No pude leer', url, e);
        return false;
      }
    },
    stop() {
      clearInterval(this.watch);
      this.url = null;
      siteSubs.restore();
    }
  };

  // Oculta los subtítulos que dibuja el propio sitio: busca, sobre el video, el elemento
  // cuyo texto coincide con la frase original que está sonando.
  const siteSubs = {
    els: new Set(),
    norm: (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''),
    check(sourceText) {
      for (const el of this.els) if (!el.isConnected) this.els.delete(el);
      if (this.els.size) return;
      const key = this.norm(sourceText).slice(0, 14);
      if (key.length < 4) return;
      const video = largestVideo();
      if (!video) return;
      let root = video;
      for (let i = 0; i < 4 && root.parentElement; i++) root = root.parentElement;
      const matches = [...root.querySelectorAll('*')].filter((el) => {
        if (el.contains(video) || (box && (el === box || box.contains(el)))) return false;
        if (/^(SCRIPT|STYLE|VIDEO|OPTION|SELECT|BUTTON)$/.test(el.tagName)) return false;
        const t = this.norm(el.textContent || '');
        return t.includes(key) && t.length <= this.norm(sourceText).length * 3 + 30;
      });
      // Nos quedamos con los contenedores más externos (la caja del subtítulo).
      for (const el of matches) {
        if (matches.some((o) => o !== el && o.contains(el))) continue;
        el.style.setProperty('visibility', 'hidden', 'important');
        el.dataset.subsEsHidden = '1';
        this.els.add(el);
      }
    },
    restore() {
      for (const el of this.els) {
        el.style.removeProperty('visibility');
        delete el.dataset.subsEsHidden;
      }
      this.els.clear();
    }
  };

  // ================= adaptador: YouTube =================
  // YouTube ya no expone la pista de subtítulos por red, pero su panel "Transcripción"
  // trae el texto completo con tiempos. Lo abrimos oculto, lo leemos y lo cerramos.
  const SEG_SEL = 'transcript-segment-view-model, ytd-transcript-segment-renderer';

  const youtubeAdapter = {
    loading: false,
    fallback: null,
    enabledCC: false,
    navTimer: null,
    matches: () => /(^|\.)youtube(-nocookie)?\.com$/.test(location.hostname),
    transcriptButton: () =>
      document.querySelector('ytd-video-description-transcript-section-renderer button') ||
      document.querySelector('button[aria-label="Mostrar transcripción"], button[aria-label="Show transcript"]'),
    ccButton: () => document.querySelector('.ytp-subtitles-button'),

    async start() {
      if (!document.querySelector('video')) return false;
      const hasTranscript = !!this.transcriptButton();
      const hasCC = this.ccButton() && this.ccButton().getAttribute('aria-pressed') !== null;
      if (!hasTranscript && !hasCC) return false;
      document.documentElement.classList.add('subs-es-hide-yt');
      this.load(); // asíncrono: puede tardar unos segundos
      return true;
    },

    async load() {
      if (this.loading) return;
      this.loading = true;
      try {
        const segments = await this.readTranscript();
        const words = C.wordsFromSegments(segments);
        const sample = segments.map((s) => s.text).join(' ');
        if (!words.length || !startPlayer(largestVideo(), words, C.looksSpanish(sample) ? 'es' : '')) {
          throw new Error('Transcripción vacía');
        }
        this.stopFallback();
      } catch (e) {
        console.warn('[Subtítulos ES] Sin transcripción, uso los subtítulos en pantalla:', e.message);
        if (!(await this.startFallback())) {
          // Ni transcripción ni CC: el service worker pasa a transcribir el audio.
          chrome.runtime.sendMessage({ type: 'content:nativeFailed' });
        }
      } finally {
        this.loading = false;
      }
    },

    async readTranscript() {
      let btn = this.transcriptButton();
      if (!btn) {
        // A veces aparece solo con la descripción expandida.
        document.querySelector('#description-inline-expander #expand, tp-yt-paper-button#expand')?.click();
        await sleep(600);
        btn = this.transcriptButton();
      }
      if (!btn) throw new Error('No hay botón de transcripción');

      const wasOpen = !!document.querySelector(SEG_SEL);
      document.documentElement.classList.add('subs-es-loading-transcript');
      try {
        if (!wasOpen) btn.click();
        // Esperar a que la lista deje de crecer.
        let last = -1;
        let stable = 0;
        for (let i = 0; i < 40 && stable < 3; i++) {
          await sleep(300);
          const n = document.querySelectorAll(SEG_SEL).length;
          stable = n > 0 && n === last ? stable + 1 : 0;
          last = n;
        }
        const segments = [...document.querySelectorAll(SEG_SEL)].map((el) => {
          const ts =
            el.querySelector('[class*="Timestamp"]:not([class*="A11y"]), .segment-timestamp')?.textContent ||
            el.innerText.split('\n')[0];
          const text = el.querySelector('span[role="text"], .segment-text, yt-formatted-string')?.textContent || '';
          return { start: C.parseTimestamp(ts), text: text.trim() };
        });
        if (!segments.length) throw new Error('La transcripción no cargó');
        if (!wasOpen) this.closePanel();
        return segments;
      } finally {
        setTimeout(() => document.documentElement.classList.remove('subs-es-loading-transcript'), 400);
      }
    },

    closePanel() {
      const panel = document.querySelector(SEG_SEL)?.closest('ytd-engagement-panel-section-list-renderer');
      const close =
        panel?.querySelector('#visibility-button button') ||
        [...(panel?.querySelectorAll('button') || [])].find((b) => /^(cerrar|close)$/i.test(b.getAttribute('aria-label') || ''));
      close?.click();
    },

    // Plan B: leer lo que se ve en pantalla y armar frases completas antes de mostrarlas.
    async startFallback() {
      if (this.fallback) return true;
      const cc = this.ccButton();
      if (!cc || cc.getAttribute('aria-pressed') === null) return false;
      if (cc.getAttribute('aria-pressed') !== 'true') {
        cc.click();
        await sleep(450);
        if (cc.getAttribute('aria-pressed') !== 'true') return false;
        this.enabledCC = true;
      }
      let seen = '';
      let pending = '';
      let flushTimer = null;
      const flush = () => {
        const text = pending.trim();
        pending = '';
        if (text) translateOne(text).then((t) => enqueueAudio(t, text), () => {});
      };
      const obs = new MutationObserver(() => {
        const now = [...document.querySelectorAll('.ytp-caption-segment')].map((e) => e.textContent.trim()).join(' ');
        if (!now || now === seen) return;
        // Agregar solo lo nuevo (los subtítulos automáticos repiten la línea anterior).
        const added = now.startsWith(seen) ? now.slice(seen.length) : now.includes(seen.slice(-30)) ? now.slice(now.indexOf(seen.slice(-30)) + 30) : now;
        seen = now;
        pending += ' ' + added;
        clearTimeout(flushTimer);
        if (/[.!?…]["'”’)\]]*\s*$/.test(pending.trim()) || pending.length > 110) flush();
        else flushTimer = setTimeout(flush, 1500);
      });
      obs.observe(document.querySelector('#movie_player') || document.body, {
        childList: true,
        subtree: true,
        characterData: true
      });
      this.fallback = obs;
      return true;
    },
    stopFallback() {
      this.fallback?.disconnect();
      this.fallback = null;
    },

    // Navegación interna de YouTube (otro video sin recargar la página).
    onNavigate() {
      if (activeAdapter !== this) return;
      player?.stop();
      player = null;
      this.stopFallback();
      clearTimeout(this.navTimer);
      this.navTimer = setTimeout(() => this.load(), 2500);
    },

    stop() {
      clearTimeout(this.navTimer);
      this.stopFallback();
      document.documentElement.classList.remove('subs-es-hide-yt', 'subs-es-loading-transcript');
      if (this.enabledCC && this.ccButton()?.getAttribute('aria-pressed') === 'true') this.ccButton().click();
      this.enabledCC = false;
    }
  };

  document.addEventListener('yt-navigate-finish', () => youtubeAdapter.onNavigate());

  async function translateOne(text) {
    const r = await chrome.runtime.sendMessage({ type: 'content:translateBatch', lines: [text], context: [] });
    if (!r?.ok) throw new Error(r?.error);
    return r.lines[0];
  }

  // ================= modo audio: cola de bloques =================
  const audioQueue = [];
  let audioTimer = null;
  function enqueueAudio(text, original) {
    const chunks = C.splitForDisplay(text);
    const origChunks = chunks.length === 1 ? [original] : chunks.map(() => '');
    chunks.forEach((c, i) => audioQueue.push({ text: c, original: origChunks[i] }));
    // Si nos atrasamos, descartamos lo más viejo para no ir a destiempo.
    while (audioQueue.length > 3) audioQueue.shift();
    if (!audioTimer) nextAudio();
  }
  function nextAudio() {
    const item = audioQueue.shift();
    if (!item) {
      audioTimer = null;
      return;
    }
    const ms = readingMs(item.text);
    show(item.text, item.original, { ms: ms + (audioQueue.length ? 0 : 1500) });
    audioTimer = setTimeout(nextAudio, audioQueue.length ? Math.max(1500, ms * 0.85) : ms);
  }

  // ================= control =================
  let activeAdapter = null;
  async function tryNative() {
    const adapters = youtubeAdapter.matches() ? [youtubeAdapter, trackAdapter] : [trackAdapter, fileAdapter];
    for (const a of adapters) {
      try {
        if (await a.start()) {
          activeAdapter = a;
          return true;
        }
      } catch (e) {
        console.warn('[Subtítulos ES]', e);
      }
    }
    return false;
  }

  function stopAll() {
    activeAdapter?.stop();
    activeAdapter = null;
    player?.stop();
    player = null;
    audioQueue.length = 0;
    clearTimeout(audioTimer);
    audioTimer = null;
    destroyBox();
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    switch (msg.type) {
      case 'subs:ping':
        sendResponse({ ok: true });
        break;
      case 'subs:tryNative':
        tryNative().then((found) => {
          if (found) {
            chrome.runtime.sendMessage({ type: 'content:nativeStarted' });
            show('✅ Usando los subtítulos del video', '', { ms: 2000 });
          }
        });
        break;
      case 'subs:show':
        enqueueAudio(msg.text, msg.original);
        break;
      case 'subs:status':
        show(msg.text, '', { ms: 2500 });
        break;
      case 'subs:error':
        show(`⚠️ ${msg.text}`, '', { ms: 5000 });
        break;
      case 'subs:stop':
        stopAll();
        break;
    }
  });
})();
