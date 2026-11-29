import { getSettings } from './settings.js';
import { parseTerms } from './glossary.js';

const $ = (id) => document.getElementById(id);
const FIELDS = ['groqKey', 'sourceLang', 'sttModel', 'silenceThreshold', 'translator', 'chatModel', 'fontSize', 'bottomOffset', 'showOriginal', 'subtitleStyle'];
const NUMERIC = new Set(['silenceThreshold', 'fontSize', 'bottomOffset']);
let savedTimer;

function readField(id) {
  const el = $(id);
  if (el.type === 'checkbox') return el.checked;
  if (NUMERIC.has(id)) return Number(el.value);
  return el.value.trim();
}

function updateLabels() {
  $('thrVal').textContent = Number($('silenceThreshold').value).toFixed(3);
  $('fsVal').textContent = $('fontSize').value;
  $('boVal').textContent = $('bottomOffset').value;
  $('preview').style.fontSize = `${$('fontSize').value}px`;
  $('preview').dataset.style = $('subtitleStyle').value;
}

async function init() {
  const s = await getSettings();
  for (const id of FIELDS) {
    const el = $(id);
    if (el.type === 'checkbox') el.checked = s[id];
    else el.value = s[id];
    el.addEventListener(el.tagName === 'SELECT' || el.type === 'checkbox' ? 'change' : 'input', save);
  }
  updateLabels();
  initGlossaries(s);
}

async function save() {
  const data = {};
  for (const id of FIELDS) data[id] = readField(id);
  await chrome.storage.local.set(data);
  updateLabels();
  $('saved').textContent = 'Guardado ✓';
  clearTimeout(savedTimer);
  savedTimer = setTimeout(() => ($('saved').textContent = ''), 1200);
}

$('test').onclick = async () => {
  const key = $('groqKey').value.trim();
  if (!key) return ($('testResult').textContent = 'Pega tu key primero.');
  $('testResult').textContent = 'Probando…';
  try {
    const res = await fetch('https://api.groq.com/openai/v1/models', {
      headers: { Authorization: `Bearer ${key}` }
    });
    if (!res.ok) throw new Error(res.status === 401 ? 'Key inválida' : `Error ${res.status}`);
    const ids = (await res.json()).data.map((m) => m.id);
    const hasWhisper = ids.some((id) => id.startsWith('whisper'));
    const chatOk = ids.includes($('chatModel').value.trim());
    $('testResult').textContent =
      `✅ Key válida. Whisper: ${hasWhisper ? 'disponible' : 'no encontrado'} · ` +
      `Modelo LLM: ${chatOk ? 'disponible' : 'no encontrado (cámbialo si usas Groq para traducir)'}`;
  } catch (e) {
    $('testResult').textContent = `❌ ${e.message}`;
  }
};

// ---------- glosarios por anime ----------
let glossaries = [];
let glTimer;

function saveGlossaries() {
  clearTimeout(glTimer);
  glTimer = setTimeout(async () => {
    await chrome.storage.local.set({ glossaries, globalGlossary: $('globalGlossary').value });
    $('saved').textContent = 'Guardado ✓';
    clearTimeout(savedTimer);
    savedTimer = setTimeout(() => ($('saved').textContent = ''), 1200);
  }, 300);
}

function field(labelText, el) {
  const wrap = document.createElement('div');
  const label = document.createElement('label');
  label.textContent = labelText;
  wrap.append(label, el);
  return wrap;
}

function renderGlossaries() {
  const list = $('glossaryList');
  list.replaceChildren();
  for (const g of glossaries) {
    const card = document.createElement('div');
    card.className = 'gl-card';
    card.dataset.id = g.id;

    const name = Object.assign(document.createElement('input'), { type: 'text', value: g.name, placeholder: 'One Piece' });
    const match = Object.assign(document.createElement('input'), { type: 'text', value: g.match, placeholder: 'Opcional: one piece, wan pisu' });
    const terms = Object.assign(document.createElement('textarea'), { value: g.terms, placeholder: 'Straw Hat Pirates = Piratas del Sombrero de Paja\nGum-Gum = Gomu Gomu\nnakama' });
    const count = document.createElement('div');
    count.className = 'muted';
    const del = Object.assign(document.createElement('button'), { className: 'secondary', textContent: 'Eliminar' });

    const updateCount = () => (count.textContent = `${parseTerms(terms.value).length} términos`);
    name.oninput = () => { g.name = name.value.trim(); saveGlossaries(); };
    match.oninput = () => { g.match = match.value.trim(); saveGlossaries(); };
    terms.oninput = () => { g.terms = terms.value; updateCount(); saveGlossaries(); };
    del.onclick = () => {
      if (!confirm(`¿Eliminar el glosario de "${g.name || 'sin nombre'}"?`)) return;
      glossaries = glossaries.filter((x) => x !== g);
      renderGlossaries();
      saveGlossaries();
    };

    const head = document.createElement('div');
    head.className = 'gl-head';
    head.append(field('Anime', name), field('Palabras para detectarlo en el título', match), del);
    card.append(head, field('Términos', terms), count);
    updateCount();
    list.append(card);
  }
}

function addGlossary(name = '') {
  const g = { id: crypto.randomUUID(), name, match: '', terms: '' };
  glossaries.push(g);
  renderGlossaries();
  saveGlossaries();
  return g;
}

function initGlossaries(s) {
  glossaries = Array.isArray(s.glossaries) ? s.glossaries.map((g) => ({ ...g })) : [];
  $('globalGlossary').value = s.globalGlossary || '';
  $('globalGlossary').oninput = saveGlossaries;
  $('addGlossary').onclick = () => addGlossary();
  const updateNote = () => ($('glossaryEngineNote').hidden = $('translator').value === 'groq');
  $('translator').addEventListener('change', updateNote);
  updateNote();
  renderGlossaries();

  // Desde el popup: options.html#glosario=<nombre> abre o crea el glosario de ese anime
  const m = location.hash.match(/^#glosario=(.*)$/);
  if (m) {
    const wanted = decodeURIComponent(m[1]).trim();
    let g = glossaries.find((x) => x.name.toLowerCase() === wanted.toLowerCase());
    if (!g) g = addGlossary(wanted);
    const card = document.querySelector(`.gl-card[data-id="${g.id}"]`);
    card?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    card?.classList.add('flash');
    card?.querySelector('textarea')?.focus();
    history.replaceState(null, '', location.pathname);
  }
}

init();
