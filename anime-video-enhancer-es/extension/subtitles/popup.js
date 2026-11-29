import { getSettings } from './settings.js';

const $ = (id) => document.getElementById(id);
const METHOD_LABEL = { native: 'Traduciendo subtítulos del video', audio: 'Transcribiendo el audio' };

let tab = null;
let state = null;

async function init() {
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const s = await getSettings();
  $('mode').value = s.mode;
  if (!s.groqKey) {
    $('error').innerHTML = 'Sin API key de Groq solo funcionará con videos que ya traen subtítulos. ' +
      '<a href="#" id="setKey">Configurarla</a>';
    $('setKey').onclick = openOptions;
  }
  state = await chrome.runtime.sendMessage({ type: 'popup:status' });
  render();
  showGlossary();
}

// Muestra qué glosario aplica al anime de esta pestaña, o permite crear uno
async function showGlossary() {
  if (!tab?.id) return;
  const info = await chrome.runtime.sendMessage({ type: 'popup:glossaryInfo', tabId: tab.id }).catch(() => null);
  if (!info) return;
  const el = $('glossary');
  const link = (text, name) => {
    const a = document.createElement('a');
    a.href = '#';
    a.textContent = text;
    a.onclick = (e) => {
      e.preventDefault();
      chrome.tabs.create({ url: chrome.runtime.getURL('subtitles/options.html') + '#glosario=' + encodeURIComponent(name) });
    };
    return a;
  };
  el.replaceChildren();
  if (info.matched.length) {
    const g = info.matched[0];
    const b = document.createElement('b');
    b.textContent = info.matched.map((m) => m.name).join(', ');
    el.append('📖 Glosario: ', b, ` (${info.matched.reduce((n, m) => n + m.count, 0)} términos) · `, link('Editar', g.name));
  } else if (info.suggested) {
    el.append('📖 Sin glosario para este anime · ', link(`Crear para "${info.suggested}"`, info.suggested));
  } else {
    return;
  }
  if (!info.llm) el.append(document.createElement('br'), 'Actívalo eligiendo el motor LLM en Groq en Opciones.');
  el.hidden = false;
}

function render() {
  const activeHere = state && state.tabId === tab?.id;
  $('dot').classList.toggle('on', !!activeHere);
  $('status').textContent = activeHere
    ? METHOD_LABEL[state.method]
    : state ? 'Activo en otra pestaña' : 'Inactivo';
  $('toggle').textContent = state ? 'Desactivar' : 'Activar en esta pestaña';
}

$('mode').onchange = () => chrome.storage.local.set({ mode: $('mode').value });

$('toggle').onclick = async () => {
  $('toggle').disabled = true;
  $('error').textContent = '';
  try {
    if (state) {
      await chrome.runtime.sendMessage({ type: 'popup:stop' });
      state = null;
    } else {
      $('status').textContent = 'Buscando subtítulos…';
      const r = await chrome.runtime.sendMessage({ type: 'popup:start', tabId: tab.id });
      if (r?.ok) {
        state = { tabId: tab.id, method: r.method };
      } else {
        $('error').textContent = r?.error || 'No se pudo activar.';
        if (r?.needsKey) {
          $('error').innerHTML += ' <a href="#" id="setKey2">Configurar key</a>';
          $('setKey2').onclick = openOptions;
        }
      }
    }
  } catch (e) {
    $('error').textContent = e.message;
  }
  $('toggle').disabled = false;
  render();
};

function openOptions(e) {
  e?.preventDefault();
  chrome.runtime.openOptionsPage();
}
$('options').onclick = openOptions;

init();
