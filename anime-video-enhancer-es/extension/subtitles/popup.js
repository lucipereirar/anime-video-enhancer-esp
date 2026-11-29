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
