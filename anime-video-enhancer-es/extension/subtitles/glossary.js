// Glosarios por anime: nombres y términos que el LLM debe traducir siempre igual.
// Se guardan en chrome.storage.local:
//   globalGlossary: texto que aplica a todos los videos
//   glossaries: [{ id, name, match, terms }]
//     name  = nombre del anime ("One Piece")
//     match = palabras para reconocerlo en el título de la pestaña, separadas por coma
//             (vacío = se usa el nombre)
//     terms = una entrada por línea: "original = traducción"  (o "→", "=>")
//             una línea sin "=" significa "dejar tal cual" (p. ej. "nakama")
//             lo que va después de "#" es una nota para el traductor

export function normalize(s) {
  return (s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export function parseTerms(text) {
  const out = [];
  for (const raw of (text || '').split('\n')) {
    let line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    let note = '';
    const hash = line.indexOf('#');
    if (hash > 0) {
      note = line.slice(hash + 1).trim();
      line = line.slice(0, hash).trim();
    }
    const m = line.match(/^(.+?)\s*(?:=>|→|=)\s*(.+)$/);
    const src = (m ? m[1] : line).trim();
    const dst = (m ? m[2] : line).trim();
    if (src) out.push({ src, dst, note });
  }
  return out;
}

// Glosarios cuyo nombre o palabras clave aparecen en el título de la pestaña.
export function matchGlossaries(title, glossaries) {
  const t = ` ${normalize(title)} `;
  if (!t.trim()) return [];
  return (glossaries || []).filter((g) => {
    const keys = (g.match || g.name || '').split(',').map(normalize).filter(Boolean);
    return keys.some((k) => t.includes(` ${k} `));
  });
}

// Términos que aplican a este lote. Con glosarios grandes, solo se envían los que
// aparecen en el texto (ahorra tokens); con pocos, se envían todos.
export function termsFor(title, settings, texts) {
  const matched = matchGlossaries(title, settings.glossaries);
  const all = [...parseTerms(settings.globalGlossary), ...matched.flatMap((g) => parseTerms(g.terms))];
  const seen = new Set();
  const unique = all.filter((x) => {
    const k = normalize(x.src);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  if (unique.length <= 40) return { terms: unique, matched };
  const hay = ` ${normalize(texts.join(' '))} `;
  return { terms: unique.filter((x) => hay.includes(` ${normalize(x.src)} `)), matched };
}

export function formatTerms(terms) {
  return terms.map((x) => (x.src === x.dst ? `${x.src} → (sin traducir)` : `${x.src} → ${x.dst}`) + (x.note ? ` (${x.note})` : ''));
}

// Propone un nombre de anime a partir del título de la pestaña,
// p. ej. "One Piece Episodio 1100 Sub Español - AnimeFLV" → "One Piece".
const NOISE = /\b(ver|online|gratis|hd|full|sub(titulado)?|espa(n|ñ)ol|latino|castellano|anime|episodio|cap(i|í)tulo|ep|temporada|season|episode|watch|english|dub(bed)?|free)\b/gi;
export function guessAnimeName(title) {
  const parts = (title || '').split(/\s[-|–—·:]\s|\s\|\s/).map((p) => p.trim()).filter(Boolean);
  for (const p of parts) {
    const cleaned = p.replace(/\b(episodio|cap(i|í)tulo|ep|episode|temporada|season)\s*\d+\b/gi, '')
      .replace(/\b\d{1,4}\b/g, '')
      .replace(NOISE, '')
      .replace(/\s{2,}/g, ' ')
      .trim();
    if (cleaned.length >= 2) return cleaned;
  }
  return '';
}

// Etiqueta corta para invalidar la caché de traducciones cuando cambia el contexto.
export function cacheTag(...parts) {
  const s = parts.join('\u0001');
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}
