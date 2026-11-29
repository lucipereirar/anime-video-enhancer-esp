import { getSettings } from './settings.js';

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

init();
