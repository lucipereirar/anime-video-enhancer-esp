// Traducción al español. Se ejecuta en el service worker, que tiene host_permissions
// (los content scripts no pueden hacer fetch cross-origin).
//
// translateBatch traduce varias frases juntas para mantener coherencia entre ellas
// (pronombres, tono, frases que continúan en la siguiente línea).

const cache = new Map();
const CACHE_MAX = 3000;

function remember(src, dst) {
  cache.set(src, dst);
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
}

export async function translateBatch(lines, context, settings) {
  const clean = lines.map((l) => (l || '').trim());
  const result = clean.map((l) => (l ? cache.get(l) ?? null : ''));
  const missing = clean.map((l, i) => (result[i] === null ? i : -1)).filter((i) => i >= 0);
  if (!missing.length) return result;

  const todo = missing.map((i) => clean[i]);
  let out;
  if (settings.translator === 'groq' && settings.groqKey) {
    try {
      out = await groqBatch(todo, context, settings);
    } catch (err) {
      console.warn('[Subtítulos ES] Groq falló, uso Google', err);
      out = await googleBatch(todo);
    }
  } else {
    try {
      out = await googleBatch(todo);
    } catch (err) {
      if (!settings.groqKey) throw err;
      out = await groqBatch(todo, context, settings);
    }
  }

  missing.forEach((idx, k) => {
    result[idx] = out[k] || clean[idx];
    remember(clean[idx], result[idx]);
  });
  return result;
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
const SYSTEM_PROMPT =
  'Eres un traductor profesional de subtítulos de películas, series y anime al español latinoamericano neutro. ' +
  'Recibirás un JSON con "contexto" (líneas anteriores, solo de referencia, NO las traduzcas) y "lineas" (las que debes traducir). ' +
  'Traduce cada línea con sentido completo y coherente con las demás: mantén el mismo tono, quién habla y los tiempos verbales. ' +
  'Usa español natural y hablado, conciso como un subtítulo profesional. Conserva nombres propios, ataques y honoríficos (-san, -kun, -senpai). ' +
  'No unas ni dividas líneas. Responde SOLO con JSON: {"t": ["...", "..."]}, con exactamente la misma cantidad de elementos y en el mismo orden.';

async function groqBatch(lines, context, settings) {
  const body = {
    model: settings.chatModel,
    temperature: 0.2,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: JSON.stringify({ contexto: context || [], lineas: lines }) }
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
