'use strict';

// Records URLs of 3D-model requests (including ones made inside Web Workers,
// which are invisible to the page-world fetch hook) via chrome.webRequest.
// The bodies are not available here, only URLs; the popup can download them
// through chrome.downloads, which bypasses CORS.

const MODEL_EXT_RE = /\.(glb|gltf|obj|fbx|stl|usdz|ply|3mf|dae|blend|meshy)(?:[?#]|$)/i;
const MAX_PER_TAB = 200;

const keyFor = (tabId) => 'urls:' + tabId;

async function remember(tabId, url, type) {
  const key = keyFor(tabId);
  const data = await chrome.storage.session.get(key);
  const list = data[key] || [];
  if (list.some((item) => item.url === url)) return;
  list.unshift({ url, time: Date.now(), type: type || '' });
  if (list.length > MAX_PER_TAB) list.length = MAX_PER_TAB;
  await chrome.storage.session.set({ [key]: list });
}

chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    if (details.tabId < 0) return;
    if (!MODEL_EXT_RE.test(details.url)) return;
    remember(details.tabId, details.url, details.type).catch(() => {});
  },
  { urls: ['<all_urls>'] }
);

chrome.tabs.onRemoved.addListener((tabId) => {
  chrome.storage.session.remove(keyFor(tabId)).catch(() => {});
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.type !== 'WGL_URLS') return;
  const key = keyFor(msg.tabId);
  chrome.storage.session.get(key)
    .then((data) => sendResponse({ ok: true, list: data[key] || [] }))
    .catch((e) => sendResponse({ ok: false, error: String(e && e.message ? e.message : e) }));
  return true;
});
