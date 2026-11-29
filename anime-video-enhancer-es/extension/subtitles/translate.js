// Traducción al español. Se ejecuta en el service worker, que tiene host_permissions
// (los content scripts no pueden hacer fetch cross-origin).
//
// translateBatch traduce varias frases juntas para mantener coherencia entre ellas
// (pronombres, tono, frases que continúan en la siguiente línea).
//
// meta (opcional): { title, url, next, sourceLang }
//   title      = título de la pestaña, para que el LLM reconozca el anime y el episodio
//   url        = URL de la pestaña (también sirve para detectar el anime del glosario)
//   next       = líneas que vienen después (contexto, no se traducen)
//   sourceLang = idioma de origen si se conoce ('en', 'ja'...)
// El glosario del anime se elige según el título (ver glossary.js).

import { termsFor, formatTerms, cacheTag } from './glossary.js';

const cache = new Map();
const CACHE_MAX = 3000;

function remember(src, dst) {
  cache.set(src, dst);
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
}

export async function translateBatch(lines, context, settings, meta = {}) {
  const clean = lines.map((l) => (l || '').trim());
  const useLLM = settings.translator === 'groq' && settings.groqKey;
  const glossary = useLLM ? termsFor(meta.title, settings, [...clean, ...(context || [])], meta.url) : { terms: [], matched: [] };
  lastInfo = { glossaries: glossary.matched.map((g) => g.name), terms: glossary.terms.length, warning: '' };
  const terms = formatTerms(glossary.terms);
  // La misma línea puede traducirse distinto según el anime y su glosario
  const tag = useLLM ? cacheTag(settings.chatModel, meta.title || '', terms.join('\n')) : 'g';
  const key = (l) => `${tag}\u0001${l}`;
  const result = clean.map((l) => (l ? cache.get(key(l)) ?? null : ''));
  const missing = clean.map((l, i) => (result[i] === null ? i : -1)).filter((i) => i >= 0);
  if (!missing.length) return result;

  const todo = missing.map((i) => clean[i]);
  let out;
  if (useLLM) {
    try {
      out = await groqWithRetry(todo, context, settings, { ...meta, terms });
    } catch (err) {
      // Último recurso: Google. No conoce el glosario ni el contexto, así que se avisa.
      console.warn('[Subtítulos ES] Groq falló, uso Google', err);
      lastInfo.warning = `Groq falló (${String(err.message || err).slice(0, 120)}); este tramo se tradujo con Google, sin glosario.`;
      out = await googleBatch(todo);
    }
  } else {
    try {
      out = await googleBatch(todo);
    } catch (err) {
      if (!settings.groqKey) throw err;
      out = await groqBatch(todo, context, settings, { ...meta, terms });
    }
  }

  missing.forEach((idx, k) => {
    result[idx] = out[k] || clean[idx];
    remember(key(clean[idx]), result[idx]);
  });
  return result;
}

// Información de la última traducción (glosarios aplicados y avisos), para mostrarla al usuario
let lastInfo = { glossaries: [], terms: 0, warning: '' };
export function lastTranslationInfo() {
  return lastInfo;
}

// Si el LLM devuelve una cantidad distinta de líneas o JSON inválido, reintenta
// partiendo el lote en dos (hasta llegar a líneas sueltas) antes de rendirse.
async function groqWithRetry(lines, context, settings, meta) {
  try {
    return await groqBatch(lines, context, settings, meta);
  } catch (err) {
    const recoverable = /cantidad distinta|JSON|Unexpected|token/i.test(String(err.message || err));
    if (!recoverable || lines.length === 1) throw err;
    const mid = Math.ceil(lines.length / 2);
    const a = await groqWithRetry(lines.slice(0, mid), context, settings, { ...meta, next: lines.slice(mid, mid + 3) });
    const b = await groqWithRetry(lines.slice(mid), [...(context || []), ...lines.slice(0, mid)].slice(-5), settings, meta);
    return [...a, ...b];
  }
}

// ---------- Google (gratuito, no oficial) ----------
async function googleOne(text) {
  const url =
    'https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=es&dt=t&q=' +
    encodeURIComponent(text);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Traductor gratuito respondió ${res.status}`);
  const data = await res.json();
  return (data[0] || []).map((part) => part[0]).join('');
}

// Une las frases con saltos de línea para que se traduzcan con contexto mutuo.
async function googleBatch(lines) {
  const groups = [];
  let cur = [];
  let len = 0;
  for (const l of lines) {
    if (cur.length && len + l.length > 1500) {
      groups.push(cur);
      cur = [];
      len = 0;
    }
    cur.push(l);
    len += l.length + 1;
  }
  if (cur.length) groups.push(cur);

  const out = [];
  for (const g of groups) {
    const joined = await googleOne(g.join('\n'));
    let parts = joined.split('\n').map((s) => s.trim());
    if (parts.length !== g.length) {
      // No respetó los saltos de línea: traducimos una por una.
      parts = await Promise.all(g.map((l) => googleOne(l).then((s) => s.trim())));
    }
    out.push(...parts);
  }
  return out;
}

// ---------- LLM en Groq ----------
const SYSTEM_PROMPT = `Eres un traductor profesional de subtítulos de anime, series y películas al español latinoamericano neutro.

Recibirás un JSON con:
- "obra": título de la pestaña del navegador. Puede incluir el nombre del sitio, el episodio o texto de relleno. Úsalo para reconocer la serie, sus personajes y su tono.
- "idioma_origen": idioma de las líneas, si se conoce.
- "glosario": traducciones obligatorias de nombres y términos ("original → traducción"). Respétalas siempre, aunque creas que hay otra mejor. "(sin traducir)" significa dejar el término tal cual.
- "contexto_anterior" y "contexto_siguiente": líneas de alrededor, solo como referencia. NO las traduzcas.
- "lineas": las líneas que debes traducir.

En anime, las líneas casi siempre son subtítulos en inglés que ya son una traducción del japonés (oficial o fansub). Traduce lo que el personaje quiso decir en el original, no las palabras del inglés:
- No calques modismos, juegos de palabras ni estructuras del inglés: busca el equivalente natural en español.
- Si reconoces la serie, usa los nombres de personajes, técnicas, lugares y términos como los conoce el fandom hispanohablante, salvo que el glosario diga otra cosa.
- Adapta el registro a quién habla: el habla formal o respetuosa (keigo) va con usted o un tono cortés; el habla ruda o casual va con tuteo y expresiones coloquiales neutras. Mantén las muletillas y la personalidad de cada personaje.
- Conserva los honoríficos (-san, -kun, -chan, -sama, -senpai, -sensei) y el orden japonés de los nombres si aparecen así.
- Si el inglés es ambiguo, elige el sentido correcto según el contexto y lo que sabes de la obra.
- Si una frase sigue en la línea siguiente, tradúcela para que el corte suene natural en las dos.
- Si una línea tiene un intercambio entre personajes marcado con guiones ("- Hi, Zoro. - Hi, Luffy."), conserva un guion al inicio de cada intervención, en el mismo orden: "-Hola, Zoro. -Hola, Luffy.".
Si "idioma_origen" es japonés u otro idioma, traduce directamente desde ese idioma con los mismos criterios.

Estilo: español hablado, natural y conciso, como un subtítulo profesional. Sin notas del traductor ni explicaciones.
No unas ni dividas líneas. Responde SOLO con JSON: {"t": ["...", "..."]}, con exactamente la misma cantidad de elementos y en el mismo orden que "lineas".`;

async function groqBatch(lines, context, settings, meta = {}) {
  const payload = {};
  if (meta.title) payload.obra = meta.title;
  if (meta.sourceLang) payload.idioma_origen = meta.sourceLang;
  if (meta.terms?.length) payload.glosario = meta.terms;
  payload.contexto_anterior = context || [];
  payload.lineas = lines;
  if (meta.next?.length) payload.contexto_siguiente = meta.next;

  const body = {
    model: settings.chatModel,
    temperature: 0.2,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: JSON.stringify(payload) }
    ]
  };
  if (settings.chatModel.startsWith('openai/gpt-oss')) body.reasoning_effort = 'low';

  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${settings.groqKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  if (!res.ok) throw new Error(await groqErrorMessage(res));
  const data = await res.json();
  const parsed = JSON.parse(data.choices?.[0]?.message?.content || '{}');
  const t = Array.isArray(parsed.t) ? parsed.t : Array.isArray(parsed) ? parsed : null;
  if (!t || t.length !== lines.length) throw new Error('El LLM devolvió una cantidad distinta de líneas');
  return t.map((s) => String(s).trim());
}

export async function groqErrorMessage(res) {
  if (res.status === 401) return 'API key de Groq inválida.';
  if (res.status === 429) return 'Llegaste al límite de Groq; espera un momento.';
  let detail = '';
  try {
    detail = (await res.json()).error?.message || '';
  } catch {}
  return `Groq respondió ${res.status}${detail ? ': ' + detail : ''}`;
}
