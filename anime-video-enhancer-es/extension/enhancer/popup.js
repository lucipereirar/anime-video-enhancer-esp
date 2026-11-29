const DEFAULTS = {
  enabled: true, preset: 'equilibrado', sharpness: 0.35, edge: 0.15, thin: 0.2, darken: 0.25,
  maxScale: 4, compare: false, mode: 'cnn', cnnSize: 'M', restore: 'off'
};
// En modo CNN la red ya define las líneas, así que el refinado clásico se usa más suave
const PRESETS = {
  cnn: {
    suave:       { sharpness: 0.2,  edge: 0.0,  thin: 0.1,  darken: 0.1 },
    equilibrado: { sharpness: 0.35, edge: 0.15, thin: 0.2,  darken: 0.25 },
    fuerte:      { sharpness: 0.6,  edge: 0.35, thin: 0.35, darken: 0.45 }
  },
  clasico: {
    suave:       { sharpness: 0.3, edge: 0.3,  thin: 0.15, darken: 0.2 },
    equilibrado: { sharpness: 0.5, edge: 0.5,  thin: 0.3,  darken: 0.4 },
    fuerte:      { sharpness: 0.8, edge: 0.75, thin: 0.5,  darken: 0.65 }
  }
};
const SLIDERS = ['sharpness', 'edge', 'thin', 'darken', 'maxScale'];
const $ = (id) => document.getElementById(id);
let current = { ...DEFAULTS };

function fmt(id, v) { return id === 'maxScale' ? `${v}×` : `${Math.round(v * 100)}%`; }

function render(s) {
  current = s;
  $('enabled').checked = s.enabled;
  $('compare').checked = s.compare;
  $('cnnSize').value = s.cnnSize;
  $('restore').value = s.restore;
  document.body.classList.toggle('off', !s.enabled);
  document.body.classList.toggle('clasico', s.mode === 'clasico');
  for (const id of SLIDERS) {
    $(id).value = s[id];
    document.querySelector(`output[for="${id}"]`).textContent = fmt(id, s[id]);
  }
  document.querySelectorAll('[data-preset]').forEach((b) => b.classList.toggle('active', b.dataset.preset === s.preset));
  document.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('active', b.dataset.mode === s.mode));
}

chrome.storage.sync.get(DEFAULTS, render);
chrome.storage.onChanged.addListener((_, area) => { if (area === 'sync') chrome.storage.sync.get(DEFAULTS, render); });

$('enabled').addEventListener('change', (e) => chrome.storage.sync.set({ enabled: e.target.checked }));
$('compare').addEventListener('change', (e) => chrome.storage.sync.set({ compare: e.target.checked }));
$('cnnSize').addEventListener('change', (e) => chrome.storage.sync.set({ cnnSize: e.target.value }));
$('restore').addEventListener('change', (e) => chrome.storage.sync.set({ restore: e.target.value }));
for (const id of SLIDERS) {
  $(id).addEventListener('input', (e) => {
    const v = parseFloat(e.target.value);
    document.querySelector(`output[for="${id}"]`).textContent = fmt(id, v);
    chrome.storage.sync.set(id === 'maxScale' ? { maxScale: v } : { [id]: v, preset: 'personalizado' });
  });
}
document.querySelectorAll('[data-preset]').forEach((b) =>
  b.addEventListener('click', () => chrome.storage.sync.set({ preset: b.dataset.preset, ...PRESETS[current.mode][b.dataset.preset] })));
document.querySelectorAll('[data-mode]').forEach((b) =>
  b.addEventListener('click', () => {
    const mode = b.dataset.mode;
    const extra = PRESETS[mode][current.preset] || {}; // al cambiar de modo, reaplica el preset activo
    chrome.storage.sync.set({ mode, ...extra });
  }));

// Estado de los videos en la pestaña actual
const LABEL = { running: 'Mejorando', blocked: 'No compatible', error: 'Error', idle: 'En espera' };
async function showStatus() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;
  const key = 'tab_' + tab.id;
  const data = (await chrome.storage.session.get(key))[key] || {};
  const videos = Object.values(data).flat();
  const el = $('status');
  if (!videos.length) { el.textContent = 'No se detectan videos en esta pestaña. Dale play al video.'; return; }
  el.replaceChildren(...videos.map((v) => {
    const d = document.createElement('div');
    const tag = document.createElement('span');
    tag.className = v.state === 'running' ? 'ok' : (v.state === 'idle' ? '' : 'bad');
    tag.textContent = LABEL[v.state] || v.state;
    d.append(tag);
    if (v.mode) { const m = document.createElement('span'); m.className = 'mode-tag'; m.textContent = ` · ${v.mode}`; d.append(m); }
    d.append(document.createTextNode(
      (v.src ? ` · ${v.src}` : '') + (v.out && v.state === 'running' ? ` → ${v.out}` : '') + (v.reason ? ` — ${v.reason}` : '')));
    return d;
  }));
}
showStatus();
chrome.storage.onChanged.addListener((_, area) => { if (area === 'session') showStatus(); });
