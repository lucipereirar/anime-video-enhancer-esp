// Utilidades de audio puras (sin APIs del navegador) para poder testearlas en Node.

export function rms(buf) {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
  return Math.sqrt(sum / (buf.length || 1));
}

// Reduce la frecuencia de muestreo promediando bloques (filtro caja simple).
export function downsample(input, fromRate, toRate = 16000) {
  if (fromRate === toRate) return input;
  const ratio = fromRate / toRate;
  const outLen = Math.floor(input.length / ratio);
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = start; j < end; j++) sum += input[j];
    out[i] = sum / Math.max(1, end - start);
  }
  return out;
}

// Codifica Float32 mono como WAV PCM de 16 bits.
export function encodeWav(samples, sampleRate) {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // tamaño del bloque fmt
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits por muestra
  writeStr(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  let offset = 44;
  for (let i = 0; i < samples.length; i++, offset += 2) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return buffer;
}

// Corta el audio continuo en frases: cierra un segmento cuando hay una pausa
// tras hablar (o al llegar al máximo), y descarta los tramos de puro silencio.
export class Segmenter {
  constructor({
    sampleRate,
    onSegment,
    threshold = 0.01,
    minSec = 1.2,
    maxSec = 7,
    silenceSec = 0.35,
    minSpeechSec = 0.3,
    leadSec = 0.25
  }) {
    Object.assign(this, { sampleRate, onSegment, threshold, minSec, maxSec, silenceSec, minSpeechSec, leadSec });
    this.reset();
  }

  reset() {
    this.chunks = [];
    this.total = 0;
    this.speech = 0;
    this.silence = 0;
  }

  push(chunk) {
    const level = rms(chunk);
    this.chunks.push(chunk);
    this.total += chunk.length;
    if (level >= this.threshold) {
      this.speech += chunk.length;
      this.silence = 0;
    } else {
      this.silence += chunk.length;
    }

    const sr = this.sampleRate;
    if (this.speech === 0) {
      // Aún no se habla: guardamos solo un poco de "colchón" previo.
      const keep = this.leadSec * sr;
      while (this.chunks.length > 1 && this.total - this.chunks[0].length >= keep) {
        this.total -= this.chunks.shift().length;
      }
      return;
    }

    const segSec = this.total / sr;
    const silSec = this.silence / sr;
    if ((segSec >= this.minSec && silSec >= this.silenceSec) || segSec >= this.maxSec) {
      this.flush();
    }
  }

  flush() {
    if (this.speech / this.sampleRate >= this.minSpeechSec) {
      const merged = new Float32Array(this.total);
      let offset = 0;
      for (const c of this.chunks) {
        merged.set(c, offset);
        offset += c.length;
      }
      this.onSegment(merged);
    }
    this.reset();
  }
}

// Frases que Whisper suele "alucinar" con música o silencio.
const HALLUCINATIONS_EXACT = new Set([
  'gracias', 'gracias por ver', 'gracias por ver el video', 'thank you', 'thanks for watching',
  'thank you for watching', 'suscribete', 'subscribe', 'you', 'bye', 'music', 'musica'
]);
const HALLUCINATIONS_CONTAINS = ['amara.org', 'subtitulos realizados por', 'subtitles by'];

export function isHallucination(text) {
  const norm = text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .trim();
  if (HALLUCINATIONS_CONTAINS.some((h) => norm.includes(h))) return true;
  const bare = norm.replace(/[^\p{L}\p{N}\s.]/gu, '').replace(/\.+$/, '').trim();
  return bare === '' || HALLUCINATIONS_EXACT.has(bare);
}
