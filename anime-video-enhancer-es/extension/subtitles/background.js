// Service worker: orquesta el modo híbrido, la captura de audio y la traducción.
import { getSettings } from './settings.js';
import { translateBatch, lastTranslationInfo } from './translate.js';
import { matchGlossaries, parseTerms, guessAnimeName } from './glossary.js';

const OFFSCREEN_URL = 'subtitles/offscreen.html';
const pendingNative = new Map(); // tabId -> resolve(bool)
let lastShownSeq = 0;
let recentSource = []; // últimas frases del modo audio, como contexto para traducir

// ---------- estado (sobrevive a reinicios del service worker) ----------
async function getState() {
  return (await chrome.storage.session.get('state')).state || null;
}
async function setState(state) {
  await chrome.storage.session.set({ state });
}

// ---------- mensajes ----------
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.target === 'offscreen') return; // no son para nosotros

  switch (msg.type) {
    case 'popup:start':
      start(msg.tabId).then(sendResponse, (e) => sendResponse({ ok: false, error: e.message }));
      return true;

    case 'popup:stop':
      stop().then(() => sendResponse({ ok: true }));
      return true;

    case 'popup:status':
      getState().then(sendResponse);
      return true;

    case 'content:translateBatch':
      getSettings()
        .then((s) => translateBatch(msg.lines, msg.context, s, {
          title: sender.tab?.title || '',
          url: sender.tab?.url || '',
          next: msg.next || [],
          sourceLang: msg.lang || ''
        }))
        .then(
          (lines) => {
            const info = lastTranslationInfo();
            if (sender.tab) chrome.storage.session.set({ ['subsInfo_' + sender.tab.id]: { ...info, at: Date.now() } });
            sendResponse({ ok: true, lines, warning: info.warning });
          },
          (e) => sendResponse({ ok: false, error: e.message })
        );
      return true;

    case 'popup:glossaryInfo':
      // Qué glosario aplica al anime de la pestaña indicada (para mostrarlo en el popup)
      Promise.all([chrome.tabs.get(msg.tabId).catch(() => null), getSettings()]).then(([tab, s]) => {
        const title = tab?.title || '';
        const matched = matchGlossaries(title, s.glossaries, tab?.url).map((g) => ({ name: g.name, count: parseTerms(g.terms).length }));
        chrome.storage.session.get('subsInfo_' + msg.tabId).then((d) => {
          sendResponse({
            title,
            suggested: guessAnimeName(title),
            matched,
            llm: s.translator === 'groq' && !!s.groqKey,
            last: d['subsInfo_' + msg.tabId] || null // glosario/avisos de la última traducción real
          });
        });
      });
      return true;

    case 'content:fetchText':
      // Descarga un archivo de subtítulos de otro dominio (el content script no puede por CORS).
      fetch(msg.url)
        .then((r) => {
          if (!r.ok) throw new Error(`Subtítulos: ${r.status}`);
          return r.text();
        })
        .then(
          (text) => sendResponse({ ok: true, text: text.slice(0, 5_000_000) }),
          (e) => sendResponse({ ok: false, error: e.message })
        );
      return true;

    case 'content:nativeStarted': {
      const resolve = pendingNative.get(sender.tab?.id);
      if (resolve) resolve(true);
      return;
    }

    case 'content:nativeFailed':
      // La pestaña dijo tener subtítulos pero no pudo leerlos: en modo automático, pasamos al audio.
      (async () => {
        const state = await getState();
        const s = await getSettings();
        if (state?.method !== 'native' || state.tabId !== sender.tab?.id) return;
        if (s.mode !== 'auto') {
          sendToTab(state.tabId, { type: 'subs:error', text: 'No pude leer los subtítulos de este video.' }, 0);
          return;
        }
        const r = await startAudio(state.tabId, s).catch((e) => ({ ok: false, error: e.message }));
        if (!r.ok) sendToTab(state.tabId, { type: 'subs:error', text: r.error }, 0);
      })();
      return;

    case 'offscreen:transcript':
      handleTranscript(msg);
      return;

    case 'offscreen:error':
      reportError(msg.error, msg.fatal);
      return;
  }
});

// ---------- inicio / fin ----------
async function start(tabId) {
  const s = await getSettings();
  await stop();
  lastShownSeq = 0;
  recentSource = [];

  await ensureContentScript(tabId);

  if (s.mode !== 'audio') {
    const found = await tryNative(tabId, 3000);
    if (found) {
      await setState({ tabId, method: 'native' });
      setBadge(tabId, 'CC');
      return { ok: true, method: 'native' };
    }
    if (s.mode === 'native') {
      return { ok: false, error: 'Este video no tiene subtítulos que pueda leer.' };
    }
  }

  return startAudio(tabId, s);
}

async function startAudio(tabId, s) {
  if (!s.groqKey) {
    return { ok: false, needsKey: true, error: 'Falta tu API key de Groq para transcribir el audio.' };
  }

  // Requiere que el usuario haya invocado la extensión en esta pestaña (popup o atajo).
  const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
  await ensureOffscreen();
  await chrome.runtime.sendMessage({
    target: 'offscreen',
    type: 'start',
    streamId,
    settings: {
      groqKey: s.groqKey,
      sttModel: s.sttModel,
      sourceLang: s.sourceLang,
      silenceThreshold: Number(s.silenceThreshold)
    }
  });

  await setState({ tabId, method: 'audio' });
  setBadge(tabId, 'ON');
  sendToTab(tabId, { type: 'subs:status', text: '🎧 Escuchando…' }, 0);
  return { ok: true, method: 'audio' };
}

async function stop() {
  const state = await getState();
  if (state) {
    sendToTab(state.tabId, { type: 'subs:stop' });
    setBadge(state.tabId, '');
  }
  if (await hasOffscreen()) {
    try {
      await chrome.runtime.sendMessage({ target: 'offscreen', type: 'stop' });
    } catch {}
    try {
      await chrome.offscreen.closeDocument();
    } catch {}
  }
  await setState(null);
}

// ---------- modo nativo ----------
async function tryNative(tabId, timeoutMs) {
  return new Promise((resolve) => {
    const done = (value) => {
      pendingNative.delete(tabId);
      resolve(value);
    };
    pendingNative.set(tabId, done);
    // Se envía a todos los frames: cualquiera con subtítulos responde con content:nativeStarted.
    chrome.tabs.sendMessage(tabId, { type: 'subs:tryNative' }).catch(() => {});
    setTimeout(() => done(false), timeoutMs);
  });
}

// ---------- modo audio ----------
async function handleTranscript({ text, language, seq }) {
  const state = await getState();
  if (!state || state.method !== 'audio') return;
  try {
    const s = await getSettings();
    const tab = await chrome.tabs.get(state.tabId).catch(() => null);
    const translated = isSpanish(language)
      ? text
      : (await translateBatch([text], recentSource, s, { title: tab?.title || '', url: tab?.url || '', sourceLang: language || s.sourceLang }))[0];
    recentSource = [...recentSource, text].slice(-3);
    if (seq < lastShownSeq) return; // llegó tarde, ya mostramos algo más nuevo
    lastShownSeq = seq;
    sendToTab(state.tabId, { type: 'subs:show', text: translated, original: text }, 0);
  } catch (e) {
    reportError(e.message, false);
  }
}

function isSpanish(lang) {
  const l = (lang || '').toLowerCase();
  return l === 'es' || l.startsWith('spanish') || l.startsWith('español');
}

async function reportError(error, fatal) {
  const state = await getState();
  if (state) sendToTab(state.tabId, { type: 'subs:error', text: error }, 0);
  if (fatal) await stop();
}

// ---------- utilidades ----------
async function ensureContentScript(tabId) {
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'subs:ping' });
  } catch {
    // La pestaña estaba abierta antes de instalar la extensión: inyectamos a mano.
    await chrome.scripting.insertCSS({ target: { tabId, allFrames: true }, files: ['content.css'] });
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['subtitles/cues.js', 'subtitles/content.js'] });
  }
}

async function hasOffscreen() {
  if (chrome.runtime.getContexts) {
    const ctx = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
    return ctx.length > 0;
  }
  return chrome.offscreen.hasDocument ? chrome.offscreen.hasDocument() : false;
}

async function ensureOffscreen() {
  if (await hasOffscreen()) return;
  await chrome.offscreen.createDocument({
    url: OFFSCREEN_URL,
    reasons: ['USER_MEDIA'],
    justification: 'Capturar el audio de la pestaña para generar subtítulos.'
  });
}

function sendToTab(tabId, msg, frameId) {
  const opts = frameId === undefined ? undefined : { frameId };
  chrome.tabs.sendMessage(tabId, msg, opts).catch(() => {});
}

function setBadge(tabId, text) {
  chrome.action.setBadgeText({ tabId, text }).catch(() => {});
  chrome.action.setBadgeBackgroundColor({ color: '#fa1e4e' }).catch(() => {});
}

// ---------- eventos del navegador ----------
chrome.tabs.onRemoved.addListener(async (tabId) => {
  const state = await getState();
  if (state?.tabId === tabId) stop();
});

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== 'toggle-subtitles' || !tab?.id) return;
  const state = await getState();
  if (state) {
    await stop();
  } else {
    const r = await start(tab.id).catch((e) => ({ ok: false, error: e.message }));
    if (!r.ok) sendToTab(tab.id, { type: 'subs:error', text: r.error }, 0);
  }
});
