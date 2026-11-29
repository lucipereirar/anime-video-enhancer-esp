// Popup principal: dos pestañas, cada una incrusta la interfaz original de su módulo.
const frames = { enhancer: document.getElementById('enhancer'), subtitles: document.getElementById('subtitles') };

function show(tab) {
  for (const [name, f] of Object.entries(frames)) f.hidden = name !== tab;
  document.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  chrome.storage.local.set({ popupTab: tab });
}

document.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => show(b.dataset.tab)));
chrome.storage.local.get({ popupTab: 'enhancer' }).then((s) => show(s.popupTab in frames ? s.popupTab : 'enhancer'));

// Cada página incrustada avisa su altura (embed.js) para ajustar el iframe sin barras de scroll
window.addEventListener('message', (e) => {
  if (typeof e.data?.aeHeight !== 'number') return;
  for (const f of Object.values(frames)) {
    if (f.contentWindow === e.source) f.style.height = Math.min(e.data.aeHeight, 560) + 'px';
  }
});
