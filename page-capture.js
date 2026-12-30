// Runs in the page's MAIN world at document_start.
// Intercepts fetch/XHR responses that look like 3D models and exposes
// a small API to list them, read their bytes and trigger a browser download.
(() => {
  'use strict';
  if (window.__WGL_CAPTURE__) return;

  const MAX_ITEM = 400 * 1024 * 1024;
  const MAX_TOTAL = 800 * 1024 * 1024;
  const MODEL_EXT_RE = /\.(glb|gltf|obj|fbx|stl|usdz|ply|3mf|dae|blend|meshy)(?:[?#]|$)/i;

  const state = { seq: 0, byId: new Map(), byUrl: new Map(), totalBytes: 0 };

  function guessKind(url, mime) {
    const ext = String(url || '').match(/\.(glb|gltf|obj|fbx|stl|usdz|ply|3mf|dae|blend|meshy)(?:[?#]|$)/i);
    if (ext) return ext[1].toLowerCase();
    const type = String(mime || '').match(/(gltf|fbx|stl|wavefront|obj|usdz|3mf|ply)/i);
    if (type) return type[1].toLowerCase();
    return 'bin';
  }

  function sniff(arrayBuffer) {
    try {
      const u8 = new Uint8Array(arrayBuffer);
      if (u8.length < 12) return null;
      const ascii = (a, b) => String.fromCharCode.apply(null, u8.subarray(a, b));
      if (ascii(0, 4) === 'glTF') return 'glb';
      if (ascii(0, 8) === 'MESHY.AI') return 'meshy';
      if (ascii(0, 5) === 'Kayda') return 'fbx';
      if (ascii(0, 5) === 'solid') return 'stl';
      if (u8[0] === 0x50 && u8[1] === 0x4b) return '3mf';
      if (u8[0] === 0x7b && ascii(0, 64).includes('"asset"')) return 'gltf';
      return null;
    } catch (e) {
      return null;
    }
  }

  function buildName(url, kind) {
    let pathname = '';
    try {
      pathname = new URL(url, location.href).pathname;
    } catch (e) {
      return 'model.' + (kind === 'bin' ? 'bin' : kind);
    }
    let base = '';
    try {
      base = decodeURIComponent(pathname.split('/').pop() || '');
    } catch (e) {
      base = pathname.split('/').pop() || '';
    }
    base = base.replace(/[\\/:*?"<>|]/g, '_');
    if (!base) base = 'model';
    if (!/\.[A-Za-z0-9]{2,6}$/.test(base)) base += '.' + (kind === 'bin' ? 'bin' : kind);
    const task = pathname.match(/tasks\/([0-9a-fA-F-]{8,})\//);
    if (task && /^model\./i.test(base)) base = 'meshy_' + task[1].slice(0, 8) + '_' + base;
    return base;
  }

  function addItem(url, data) {
    if (!url || typeof url !== 'string') return null;
    let item = state.byUrl.get(url);
    if (!item) {
      item = { id: 'm' + (++state.seq), url, buffer: null, blob: null, mime: '', time: Date.now() };
      state.byId.set(item.id, item);
      state.byUrl.set(url, item);
    }
    if (data) {
      if (data.mime && !item.mime) item.mime = data.mime;
      if (data.buffer && !item.buffer && data.buffer.byteLength > 0 && data.buffer.byteLength <= MAX_ITEM) {
        if (state.totalBytes + data.buffer.byteLength <= MAX_TOTAL) {
          item.buffer = data.buffer;
          state.totalBytes += data.buffer.byteLength;
        }
      }
      if (data.blob && !item.blob) item.blob = data.blob;
    }
    return item;
  }

  function toView(item) {
    const kind = guessKind(item.url, item.mime);
    const size = item.buffer ? item.buffer.byteLength : (item.blob ? item.blob.size : 0);
    return {
      id: item.id,
      url: item.url,
      name: buildName(item.url, kind),
      kind,
      size,
      mime: item.mime,
      time: item.time,
      hasData: !!(item.buffer || item.blob),
    };
  }

  function triggerDownload(blob, name) {
    const a = document.createElement('a');
    const href = URL.createObjectURL(blob);
    a.href = href;
    a.download = name;
    a.rel = 'noopener';
    a.style.display = 'none';
    (document.body || document.documentElement).appendChild(a);
    a.click();
    setTimeout(() => {
      try { a.remove(); } catch (e) {}
      setTimeout(() => { try { URL.revokeObjectURL(href); } catch (e) {} }, 5000);
    }, 5000);
  }

  async function download(id) {
    const item = state.byId.get(id);
    if (!item) throw new Error('Элемент не найден');
    let blob = item.blob;
    if (!blob && item.buffer) blob = new Blob([item.buffer], { type: item.mime || 'application/octet-stream' });
    if (!blob) {
      const res = await fetch(item.url, { credentials: 'include' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      blob = await res.blob();
    }
    const kind = guessKind(item.url, item.mime);
    const name = buildName(item.url, kind);
    triggerDownload(blob, name);
    return { name, size: blob.size };
  }

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const text = String(reader.result || '');
        resolve(text.slice(text.indexOf(',') + 1));
      };
      reader.onerror = () => reject(reader.error || new Error('read error'));
      reader.readAsDataURL(blob);
    });
  }

  async function getData(id) {
    const item = state.byId.get(id);
    if (!item) throw new Error('Элемент не найден');
    let blob = item.blob;
    if (!blob && item.buffer) blob = new Blob([item.buffer], { type: item.mime || 'application/octet-stream' });
    if (!blob) throw new Error('Содержимое не перехвачено');
    return { base64: await blobToBase64(blob), size: blob.size, mime: item.mime || '' };
  }

  // --- fetch hook -------------------------------------------------------
  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function (input, init) {
      let url = '';
      try {
        url = typeof input === 'string' ? input : (input && typeof input.url === 'string' ? input.url : String(input || ''));
      } catch (e) {}
      const candidate = MODEL_EXT_RE.test(url);
      const promise = origFetch.apply(this, arguments);
      if (candidate && promise && typeof promise.then === 'function') {
        promise.then((res) => {
          try {
            const mime = res.headers.get('content-type') || '';
            const len = Number(res.headers.get('content-length') || 0);
            if (len && len > MAX_ITEM) return;
            const clone = res.clone();
            clone.arrayBuffer().then((buf) => {
              const sniffed = sniff(buf);
              if (sniffed || MODEL_EXT_RE.test(url)) addItem(url, { buffer: buf, mime });
              else addItem(url, { mime });
            }).catch(() => addItem(url, { mime }));
          } catch (e) {}
        }).catch(() => {});
      }
      return promise;
    };
  }

  // --- XHR hook ---------------------------------------------------------
  const origOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    try { this.__wglUrl = typeof url === 'string' ? url : String(url); } catch (e) {}
    return origOpen.apply(this, arguments);
  };
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function () {
    const url = this.__wglUrl;
    if (url && MODEL_EXT_RE.test(url)) {
      this.addEventListener('load', () => {
        try {
          const mime = this.getResponseHeader('content-type') || '';
          const rt = this.responseType;
          if (rt === 'arraybuffer' && this.response && this.response.byteLength) {
            addItem(url, { buffer: this.response, mime });
          } else if (rt === 'blob' && this.response) {
            addItem(url, { blob: this.response, mime });
          } else if (rt === '' || rt === 'text') {
            const text = this.responseText || '';
            if (text.length > 64) addItem(url, { blob: new Blob([text], { type: mime || 'text/plain' }), mime });
          }
        } catch (e) {}
      });
    }
    return origSend.apply(this, arguments);
  };

  // --- resource-timing fallback ----------------------------------------
  function scanPerformance() {
    try {
      for (const entry of performance.getEntriesByType('resource')) {
        const url = entry.name;
        if (typeof url === 'string' && MODEL_EXT_RE.test(url) && !state.byUrl.has(url)) addItem(url, null);
      }
    } catch (e) {}
  }
  setInterval(scanPerformance, 1500);
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', scanPerformance, { once: true });
  } else {
    scanPerformance();
  }

  // --- API + bridge -----------------------------------------------------
  function list() {
    scanPerformance();
    return Array.from(state.byId.values()).map(toView).sort((a, b) => b.time - a.time);
  }

  window.__WGL_CAPTURE__ = { list, download, getData, rescan: list };

  window.addEventListener('message', (ev) => {
    if (ev.source !== window) return;
    const d = ev.data;
    if (!d || d.__wglDownloader !== true || d.dir !== 'to-page') return;
    const reply = (ok, data, error) => window.postMessage(
      { __wglDownloader: true, dir: 'to-ext', reqId: d.reqId, ok, data, error }, '*'
    );
    try {
      if (d.type === 'list') {
        reply(true, list());
      } else if (d.type === 'download') {
        download(d.payload && d.payload.id)
          .then((r) => reply(true, r))
          .catch((e) => reply(false, null, String(e && e.message || e)));
      } else if (d.type === 'getData') {
        getData(d.payload && d.payload.id)
          .then((r) => reply(true, r))
          .catch((e) => reply(false, null, String(e && e.message || e)));
      } else {
        reply(false, null, 'Неизвестный запрос: ' + d.type);
      }
    } catch (e) {
      reply(false, null, String(e && e.message || e));
    }
  });
})();
