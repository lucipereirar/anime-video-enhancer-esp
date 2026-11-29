// Motor de subtítulos (script clásico, se comparte con content.js en el mismo mundo aislado).
// Convierte pistas de subtítulos en frases completas con tiempos, y da formato de 2 líneas.
(() => {
  const END_SENTENCE = /[.!?…。！？]["'”’»)\]]*$/;
  const END_CLAUSE = /[,;、，]["'”’»)\]]*$/;

  // Reparte una frase con inicio/fin en "palabras" con tiempos aproximados.
  function wordsFromCue(start, end, text) {
    const parts = text.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
    if (!parts.length) return [];
    const total = parts.reduce((n, p) => n + p.length + 1, 0);
    const dur = Math.max(end - start, 300);
    const out = [];
    let acc = 0;
    for (const p of parts) {
      const t = start + (acc / total) * dur;
      acc += p.length + 1;
      out.push({ t, end: start + (acc / total) * dur, text: p });
    }
    out[out.length - 1].end = end;
    out[out.length - 1].cueEnd = true; // fin de la línea original
    return out;
  }

  const cleanText = (s) =>
    s
      .replace(/<[^>]+>/g, '')
      .replace(/\{[^}]*\}/g, '')
      .replace(/&amp;/g, '&')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/^\s*>>\s*/g, '— ')
      .replace(/\s+/g, ' ')
      .trim();

  // "1:02:03" -> ms
  function parseTimestamp(s) {
    const parts = String(s).trim().split(':').map(Number);
    if (!parts.length || parts.some(isNaN)) return NaN;
    return parts.reduce((acc, n) => acc * 60 + n, 0) * 1000;
  }

  // ---- transcripción de YouTube: [{start(ms), text}] -> palabras ----
  function wordsFromSegments(segments) {
    const segs = segments.filter((s) => !isNaN(s.start) && s.text).sort((a, b) => a.start - b.start);
    const words = [];
    segs.forEach((s, i) => {
      const next = segs[i + 1];
      const end = next ? Math.min(next.start, s.start + 15000) : s.start + Math.max(2500, s.text.length * 70);
      words.push(...wordsFromCue(s.start, end, cleanText(s.text)));
    });
    return words;
  }

  // Heurística rápida: ¿el texto ya está en español?
  function looksSpanish(text) {
    const t = ` ${text.toLowerCase().slice(0, 4000)} `;
    const count = (re) => (t.match(re) || []).length;
    const es = count(/\s(el|la|los|las|que|de|del|y|es|en|un|una|por|con|para|no)\s/g);
    const en = count(/\s(the|and|is|you|to|of|it|that|in|this|for|with|was)\s/g);
    return es > en * 1.5 && es > 5;
  }

  // ---- archivos de subtítulos: WebVTT, SRT y ASS/SSA -> [{start, end, text}] (ms) ----
  function parseTime(str) {
    const m = String(str).trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?$/);
    if (!m) return NaN;
    const ms = m[4] ? Number(m[4].padEnd(3, '0')) : 0;
    return ((Number(m[1] || 0) * 60 + Number(m[2])) * 60 + Number(m[3])) * 1000 + ms;
  }

  function parseSubtitleFile(raw) {
    const text = String(raw || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    const cues = [];

    if (/^\s*\[Script Info\]/i.test(text) || /^Dialogue:/m.test(text)) {
      // ASS/SSA: usar la línea Format de [Events] para ubicar Start, End y Text.
      let fields = ['Layer', 'Start', 'End', 'Style', 'Name', 'MarginL', 'MarginR', 'MarginV', 'Effect', 'Text'];
      for (const line of text.split('\n')) {
        if (/^Format:/i.test(line) && /Text\s*$/i.test(line)) {
          fields = line.replace(/^Format:\s*/i, '').split(',').map((f) => f.trim());
        } else if (/^Dialogue:/i.test(line)) {
          const parts = line.replace(/^Dialogue:\s*/i, '').split(',');
          const textPart = parts.slice(fields.length - 1).join(',');
          const get = (name) => parts[fields.indexOf(name)];
          const t = cleanText(textPart.replace(/\\[Nn]/g, ' ').replace(/\\h/g, ' '));
          const start = parseTime(get('Start'));
          const end = parseTime(get('End'));
          if (t && !isNaN(start) && !isNaN(end)) cues.push({ start, end, text: t });
        }
      }
    } else {
      // WebVTT / SRT: bloques separados por líneas en blanco con "inicio --> fin".
      for (const block of text.split(/\n{2,}/)) {
        const lines = block.split('\n');
        const i = lines.findIndex((l) => l.includes('-->'));
        if (i < 0) continue;
        const [a, b] = lines[i].split('-->');
        const start = parseTime(a);
        const end = parseTime((b || '').trim().split(/\s+/)[0]);
        const t = cleanText(lines.slice(i + 1).join(' '));
        if (t && !isNaN(start) && !isNaN(end)) cues.push({ start, end, text: t });
      }
    }
    // Varias líneas de ASS pueden compartir tiempo (estilos/efectos): quitamos duplicados.
    const seen = new Set();
    return cues
      .sort((x, y) => x.start - y.start)
      .filter((c) => {
        const k = `${c.start}|${c.text}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
  }

  function wordsFromCues(cues) {
    const words = [];
    for (const c of cues) words.push(...wordsFromCue(c.start, c.end, c.text));
    return words.sort((a, b) => a.t - b.t);
  }

  // ¿Es un VTT de miniaturas (sprites) y no de subtítulos?
  const isThumbnailTrack = (cues) =>
    cues.length > 0 && cues.filter((c) => /\.(jpe?g|png|webp)(#|\?|$)/i.test(c.text)).length > cues.length / 2;

  // ---- <track> (TextTrackCue, segundos) -> palabras ----
  function wordsFromTrackCues(cues) {
    const words = [];
    for (const c of cues) {
      const t = cleanText((c.text || '').replace(/\n/g, ' '));
      if (t) words.push(...wordsFromCue(c.startTime * 1000, c.endTime * 1000, t));
    }
    return words.sort((a, b) => a.t - b.t);
  }

  // ---- palabras -> frases completas con tiempos ----
  // authored = subtítulos hechos a mano: no se parten por dentro, solo se unen
  // líneas consecutivas cuando la oración quedó a medias.
  function buildSentences(words, { maxChars = 95, authored = false } = {}) {
    const out = [];
    let cur = [];
    let chars = 0;
    const flush = (upto = cur.length) => {
      if (!cur.length) return;
      const part = cur.slice(0, upto);
      const rest = cur.slice(upto);
      const text = part
        .map((w) => w.text)
        .join(' ')
        .replace(/\s+([,.!?;:…])/g, '$1')
        .replace(/\s+/g, ' ')
        .trim();
      out.push({ start: part[0].t, end: part[part.length - 1].end, text });
      cur = rest;
      chars = rest.reduce((n, w) => n + w.text.length + 1, 0);
    };

    // Frase demasiado larga: elige el mejor punto de corte (coma, conjunción o pausa).
    const CONJ = /^(and|but|so|because|cuz|that|which|then|y|pero|porque|que|entonces|cuando)$/i;
    const bestSplit = () => {
      let best = cur.length;
      let bestScore = -Infinity;
      let acc = 0;
      for (let j = 0; j < cur.length - 1; j++) {
        acc += cur[j].text.length + 1;
        if (acc < 30 || chars - acc < 15) continue;
        let score = cur[j + 1].t - cur[j].end; // pausa en ms
        if (END_CLAUSE.test(cur[j].text)) score += 600;
        if (CONJ.test(cur[j + 1].text)) score += 400;
        score -= Math.abs(acc - chars / 2) * 3; // preferir el centro
        if (score > bestScore) {
          bestScore = score;
          best = j + 1;
        }
      }
      return best;
    };

    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      const next = words[i + 1];
      cur.push(w);
      chars += w.text.length + 1;
      const gap = next ? next.t - w.end : Infinity;
      // ¿La oración termina en 1-2 palabras más? Entonces no cortamos por largo (evita palabras huérfanas).
      const endsSoon =
        chars < maxChars + 25 &&
        [words[i + 1], words[i + 2]].some((x, k) => x && END_SENTENCE.test(x.text));
      if (authored) {
        if (!w.cueEnd) continue;
        let nextLen = 0;
        for (let j = i + 1; j < words.length; j++) {
          nextLen += words[j].text.length + 1;
          if (words[j].cueEnd) break;
        }
        if (!next || gap > 1200 || END_SENTENCE.test(w.text) || chars + nextLen > maxChars) flush();
        continue;
      }
      if (
        !next ||
        gap > 1200 || // pausa larga
        END_SENTENCE.test(w.text) || // fin de oración
        (END_CLAUSE.test(w.text) && chars >= 50) || // coma en frase ya larga
        (chars >= 60 && gap > 350) // pausa breve en frase larga (subtítulos sin puntuación)
      ) {
        flush();
      } else if (chars >= maxChars && !endsSoon) {
        flush(bestSplit()); // demasiado largo para 2 líneas
      }
    }
    flush();

    // Une frases muy cortas seguidas ("Going live. Going live.") en un solo subtítulo.
    for (let k = out.length - 2; k >= 0; k--) {
      const a = out[k];
      const b = out[k + 1];
      if (a.text.length + b.text.length + 1 <= 48 && b.start - a.end < 400 && b.end - a.start <= 5000) {
        out.splice(k, 2, { start: a.start, end: b.end, text: `${a.text} ${b.text}` });
      }
    }

    // Tiempos de lectura: mínimo según largo, sin pisar la siguiente frase.
    for (let k = 0; k < out.length; k++) {
      const c = out[k];
      const nextStart = out[k + 1] ? out[k + 1].start : Infinity;
      const minDur = Math.min(6000, Math.max(1200, c.text.length * 55));
      c.end = Math.min(Math.max(c.end + 400, c.start + minDur), nextStart - 40);
      if (c.end <= c.start) c.end = c.start + 300;
    }
    return out;
  }

  // ---- diálogos: "-Hola, Zoro -Hola, Luffy" → una intervención por línea ----
  // Un guion cuenta como cambio de personaje si va al inicio, o en medio precedido
  // de un espacio y seguido de texto ("Zoro. - Hola", "Zoro -Hola"). Los guiones dentro
  // de palabras ("Gomu-Gomu") o entre espacios tras una palabra sin puntuación
  // ("eso - creo") no se tocan, salvo que la línea empiece con guion.
  const DASH = '[-‐‑–—―]';
  function splitDialogue(text) {
    const t = text.replace(/\s*\n\s*/g, ' ').trim();
    const startsWithDash = new RegExp(`^${DASH}`).test(t);
    // Cortes: guion pegado al texto tras espacio (" -Hola"), o guion tras fin de frase (". - Hola")
    const midRe = startsWithDash
      ? new RegExp(`\\s+${DASH}\\s*(?=\\S)`, 'g')
      : new RegExp(`(?<=[.!?…"”»)]\\s*)\\s${DASH}\\s*(?=\\S)|\\s${DASH}(?=[^\\s-])`, 'g');
    const parts = t.split(midRe).map((p) => p.replace(new RegExp(`^${DASH}\\s*`), '').trim()).filter(Boolean);
    if (parts.length < 2) return null;
    return parts.map((p) => `-${p}`);
  }

  // ---- formato de 2 líneas equilibradas (estilo subtítulo profesional) ----
  function formatLines(text, max = 42) {
    const dialogue = splitDialogue(text);
    if (dialogue) return dialogue.join('\n');
    text = text.replace(/\s*\n\s*/g, ' ').trim();
    if (text.length <= max) return text;
    let best = -1;
    let bestScore = Infinity;
    for (let i = 1; i < text.length - 1; i++) {
      if (text[i] !== ' ') continue;
      const left = text.slice(0, i);
      const right = text.slice(i + 1);
      let score = Math.abs(left.length - right.length);
      if (END_SENTENCE.test(left) || END_CLAUSE.test(left)) score -= 10; // corta tras puntuación
      if (/^(y|o|que|de|a|en|el|la|los|las|un|una|and|the|to|of|a)$/i.test(left.split(' ').pop())) score += 8; // evita dejar artículos colgando
      if (score < bestScore) {
        bestScore = score;
        best = i;
      }
    }
    return best < 0 ? text : text.slice(0, best) + '\n' + text.slice(best + 1);
  }

  // ---- divide un texto largo en bloques mostrables (modo audio) ----
  function splitForDisplay(text, maxChars = 90) {
    text = text.replace(/\s+/g, ' ').trim();
    if (text.length <= maxChars) return [text];
    const sentences = text.match(/[^.!?…]+[.!?…]+["'”’»)\]]*\s*|[^.!?…]+$/g) || [text];
    const pieces = [];
    const pushPiece = (s) => {
      s = s.trim();
      if (!s) return;
      if (s.length <= maxChars) return pieces.push(s);
      // Oración muy larga: cortar en una coma cerca del medio, o en un espacio.
      const mid = s.length / 2;
      let cut = -1;
      let bestD = Infinity;
      for (let i = 0; i < s.length; i++) {
        if (s[i] === ' ' && (/[,;:]/.test(s[i - 1]) ? 0 : 12) + Math.abs(i - mid) < bestD) {
          bestD = (/[,;:]/.test(s[i - 1]) ? 0 : 12) + Math.abs(i - mid);
          cut = i;
        }
      }
      if (cut < 0) return pieces.push(s);
      pushPiece(s.slice(0, cut));
      pushPiece(s.slice(cut + 1));
    };
    sentences.forEach(pushPiece);
    // Juntar piezas cortas mientras quepan en un bloque.
    const chunks = [];
    for (const p of pieces) {
      const last = chunks[chunks.length - 1];
      if (last && last.length + 1 + p.length <= maxChars) chunks[chunks.length - 1] = last + ' ' + p;
      else chunks.push(p);
    }
    return chunks;
  }

  // Busca la frase activa en el tiempo t (ms). Las frases están ordenadas y no se pisan.
  function findCue(cues, t) {
    let lo = 0;
    let hi = cues.length - 1;
    let idx = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (cues[mid].start <= t) {
        idx = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return idx >= 0 && t < cues[idx].end ? idx : -1;
  }

  // Índice de la próxima frase en o después de t (para priorizar traducciones).
  function nextCueIndex(cues, t) {
    let lo = 0;
    let hi = cues.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cues[mid].end <= t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  globalThis.SubsCues = {
    parseTimestamp,
    parseSubtitleFile,
    wordsFromCues,
    isThumbnailTrack,
    wordsFromSegments,
    looksSpanish,
    wordsFromTrackCues,
    buildSentences,
    formatLines,
    splitForDisplay,
    splitDialogue,
    findCue,
    nextCueIndex
  };
})();
