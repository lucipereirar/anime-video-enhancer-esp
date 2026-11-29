// Configuración compartida (service worker, popup y opciones).
// Todo se guarda en chrome.storage.local (la API key no se sincroniza).

export const DEFAULTS = {
  groqKey: '',
  // 'auto' = híbrido (subtítulos del sitio si hay, si no audio)
  // 'native' = solo subtítulos del sitio, 'audio' = solo transcripción de audio
  mode: 'auto',
  // 'google' = endpoint gratuito no oficial, 'groq' = LLM vía Groq (usa tu key)
  translator: 'google',
  sttModel: 'whisper-large-v3-turbo',
  chatModel: 'openai/gpt-oss-20b',
  sourceLang: '', // vacío = detección automática (código ISO-639-1: en, ja, ko...)
  silenceThreshold: 0.01,
  fontSize: 28,
  bottomOffset: 10,
  showOriginal: false,
  subtitleStyle: 'movie', // 'movie' = texto con contorno (película/anime), 'box' = caja oscura
  // Glosarios (solo motor LLM): ver glossary.js
  globalGlossary: '',
  glossaries: []
};

export async function getSettings() {
  return chrome.storage.local.get(DEFAULTS);
}
