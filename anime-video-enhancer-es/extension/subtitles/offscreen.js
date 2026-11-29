// Documento offscreen: captura el audio de la pestaña, lo corta en frases
// y lo transcribe con Whisper (Groq). Solo tiene acceso a chrome.runtime.
import { Segmenter, downsample, encodeWav, isHallucination } from './audio-utils.js';

const STT_URL = 'https://api.groq.com/openai/v1/audio/transcriptions';
const MAX_PENDING = 4;

let stream = null;
let ctx = null;
let segmenter = null;
let settings = null;
let queue = Promise.resolve();
let pending = 0;
let seq = 0;
let lastText = '';
let held = '';      // frase incompleta esperando su continuación
let heldParts = 0;
let heldTimer = null;

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.target !== 'offscreen') return;
  if (msg.type === 'start') start(msg).catch((e) => report(`No pude capturar el audio: ${e.message}`, true));
  if (msg.type === 'stop') stop();
});

async function start({ streamId, settings: s }) {
  await stop();
  settings = s;

  stream = await navigator.mediaDevices.getUserMedia({
    audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } },
    video: false
  });
  stream.getAudioTracks()[0].addEventListener('ended', () => report('La captura de audio terminó.', true));

  ctx = new AudioContext();
  const source = ctx.createMediaStreamSource(stream);
  // Al capturar, la pestaña se silencia: reenviamos el audio a los parlantes.
  source.connect(ctx.destination);

  await ctx.audioWorklet.addModule('capture-worklet.js');
  const node = new AudioWorkletNode(ctx, 'capture-processor');
  const mute = ctx.createGain();
  mute.gain.value = 0; // mantiene vivo el worklet sin duplicar el sonido
  source.connect(node).connect(mute).connect(ctx.destination);

  const sampleRate = ctx.sampleRate;
  segmenter = new Segmenter({
    sampleRate,
    threshold: settings.silenceThreshold || 0.01,
    // Cortes más largos = frases más completas (un poco más de retraso).
    minSec: 1.5,
    maxSec: 12,
    silenceSec: 0.55,
    onSegment: (samples) => {
      const wav = encodeWav(downsample(samples, sampleRate, 16000), 16000);
      enqueue(new Blob([wav], { type: 'audio/wav' }));
    }
  });
  node.port.onmessage = (e) => segmenter?.push(e.data);
}

async function stop() {
  segmenter = null;
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  if (ctx) await ctx.close().catch(() => {});
  ctx = null;
  lastText = '';
  clearTimeout(heldTimer);
  held = '';
  heldParts = 0;
}

function enqueue(blob) {
  if (pending >= MAX_PENDING) return; // vamos atrasados: saltamos este trozo
  pending++;
  queue = queue
    .then(() => transcribe(blob))
    .catch((e) => report(e.message, false))
    .finally(() => pending--);
}

async function transcribe(blob) {
  if (!segmenter) return; // se detuvo mientras esperaba
  const form = new FormData();
  form.append('file', blob, 'audio.wav');
  form.append('model', settings.sttModel);
  form.append('response_format', 'verbose_json');
  form.append('temperature', '0');
  if (settings.sourceLang) form.append('language', settings.sourceLang);
  // Contexto previo: ayuda a Whisper con nombres y continuidad entre trozos.
  if (lastText) form.append('prompt', lastText.slice(-200));

  const res = await fetch(STT_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${settings.groqKey}` },
    body: form
  });
  if (!res.ok) {
    const fatal = res.status === 401;
    let detail = '';
    try {
      detail = (await res.json()).error?.message || '';
    } catch {}
    const msg =
      res.status === 401 ? 'API key de Groq inválida.'
      : res.status === 429 ? 'Llegaste al límite de Groq; espera un momento.'
      : `Groq respondió ${res.status}${detail ? ': ' + detail : ''}`;
    report(msg, fatal);
    return;
  }

  const data = await res.json();
  let text;
  if (Array.isArray(data.segments)) {
    text = data.segments
      .filter((sg) => (sg.no_speech_prob ?? 0) < 0.6 && (sg.avg_logprob ?? 0) > -1.0)
      .map((sg) => sg.text.trim())
      .join(' ');
  } else {
    text = data.text || '';
  }
  text = text.trim();
  if (!text || isHallucination(text)) return;

  lastText = text;
  holdOrEmit(text, data.language);
}

// Si el trozo no termina en punto (la persona sigue hablando), esperamos el siguiente
// para mostrar la frase completa. Máximo 3 trozos o 2,5 s de espera.
function holdOrEmit(text, language) {
  held = held ? `${held} ${text}` : text;
  heldParts++;
  clearTimeout(heldTimer);
  const complete = /[.!?…。！？]["'”’»)\]]*$/.test(text);
  if (complete || heldParts >= 3 || held.split(/\s+/).length >= 35) emit(language);
  else heldTimer = setTimeout(() => emit(language), 2500);
}

function emit(language) {
  clearTimeout(heldTimer);
  if (!held) return;
  const text = held;
  held = '';
  heldParts = 0;
  chrome.runtime.sendMessage({ type: 'offscreen:transcript', text, language, seq: ++seq });
}

function report(error, fatal) {
  chrome.runtime.sendMessage({ type: 'offscreen:error', error, fatal }).catch(() => {});
}
