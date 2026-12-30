// Content script in the isolated world. Relays messages between the popup
// and the page-side capture API (window.postMessage).
(() => {
  'use strict';
  const pending = new Map();
  let seq = 0;

  window.addEventListener('message', (ev) => {
    if (ev.source !== window) return;
    const d = ev.data;
    if (!d || d.__wglDownloader !== true || d.dir !== 'to-ext') return;
    const p = pending.get(d.reqId);
    if (!p) return;
    pending.delete(d.reqId);
    if (d.ok) p.resolve(d.data);
    else p.reject(new Error(d.error || 'Ошибка страницы'));
  });

  function callPage(type, payload) {
    return new Promise((resolve, reject) => {
      const reqId = 'r' + (++seq) + '_' + Date.now();
      pending.set(reqId, { resolve, reject });
      window.postMessage({ __wglDownloader: true, dir: 'to-page', type, payload, reqId }, '*');
      setTimeout(() => {
        if (pending.has(reqId)) {
          pending.delete(reqId);
          reject(new Error('Страница не ответила. Перезагрузите страницу (F5) и откройте модель заново.'));
        }
      }, 15000);
    });
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || !msg.type) return;
    if (msg.type === 'WGL_LIST') {
      callPage('list')
        .then((list) => sendResponse({ ok: true, list }))
        .catch((e) => sendResponse({ ok: false, error: e.message }));
      return true;
    }
    if (msg.type === 'WGL_DOWNLOAD') {
      callPage('download', { id: msg.id })
        .then((result) => sendResponse({ ok: true, result }))
        .catch((e) => sendResponse({ ok: false, error: e.message }));
      return true;
    }
    if (msg.type === 'WGL_GET_DATA') {
      callPage('getData', { id: msg.id })
        .then((result) => sendResponse({ ok: true, ...result }))
        .catch((e) => sendResponse({ ok: false, error: e.message }));
      return true;
    }
  });
})();
