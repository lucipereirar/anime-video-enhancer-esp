const DEFAULTS = {
  enabled: true,
  preset: 'equilibrado',
  sharpness: 0.35,
  edge: 0.15,
  thin: 0.2,
  darken: 0.25,
  maxScale: 4,
  compare: false,
  mode: 'cnn',
  cnnSize: 'M',
  restore: 'off'
};

chrome.runtime.onInstalled.addListener(async () => {
  const current = await chrome.storage.sync.get(DEFAULTS);
  await chrome.storage.sync.set({ ...DEFAULTS, ...current });
});

chrome.commands.onCommand.addListener(async (cmd) => {
  const key = cmd === 'toggle-enhance' ? 'enabled' : cmd === 'toggle-compare' ? 'compare' : null;
  if (!key) return;
  const s = await chrome.storage.sync.get(DEFAULTS);
  await chrome.storage.sync.set({ [key]: !s[key] });
});

// Estado por pestaña y frame (los reproductores suelen estar dentro de iframes)
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg?.type !== 'ae-status' || !sender.tab) return;
  const key = 'tab_' + sender.tab.id;
  chrome.storage.session.get(key).then((data) => {
    const frames = data[key] || {};
    if (msg.videos.length) frames[sender.frameId] = msg.videos;
    else delete frames[sender.frameId];
    return chrome.storage.session.set({ [key]: frames });
  });
});

chrome.tabs.onRemoved.addListener((tabId) => chrome.storage.session.remove('tab_' + tabId));
chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.status === 'loading' && info.url) chrome.storage.session.remove('tab_' + tabId);
});
