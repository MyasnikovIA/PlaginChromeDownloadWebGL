'use strict';

const $ = (sel) => document.querySelector(sel);
const forcedTabId = Number(new URLSearchParams(location.search).get('tabId')) || 0;

const EXT_RE = /\.(glb|gltf|obj|fbx|stl|usdz|ply|3mf|dae|blend|meshy)(?:[?#]|$)/i;
const CONVERT_FORMATS = ['glb', 'stl', 'obj', 'ply'];
const FORMAT_LABELS = { glb: 'GLB', stl: 'STL', obj: 'OBJ', ply: 'PLY', original: 'как есть' };

const S = {
  tab: null,
  items: [],
  busy: false,
  feedback: null, // { text, kind, until }
  formats: new Map(), // url -> выбранный формат
  defaultFormat: 'glb',
  listKey: '',
};

function guessKind(url) {
  const m = String(url || '').match(EXT_RE);
  return m ? m[1].toLowerCase() : 'file';
}

function nameFromUrl(url) {
  let pathname = '';
  try {
    pathname = new URL(url, location.href).pathname;
  } catch (e) {
    return 'model.bin';
  }
  let base = '';
  try {
    base = decodeURIComponent(pathname.split('/').pop() || '');
  } catch (e) {
    base = pathname.split('/').pop() || '';
  }
  base = base.replace(/[\\/:*?"<>|]/g, '_');
  if (!base) base = 'model';
  if (!/\.[A-Za-z0-9]{2,6}$/.test(base)) base += '.' + guessKind(url);
  const task = pathname.match(/tasks\/([0-9a-fA-F-]{8,})\//);
  if (task && /^model\./i.test(base)) base = 'meshy_' + task[1].slice(0, 8) + '_' + base;
  return base;
}

function fmtSize(bytes) {
  if (!bytes) return 'размер неизвестен';
  const units = ['Б', 'КБ', 'МБ', 'ГБ'];
  let value = bytes;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i += 1;
  }
  const shown = i === 0 ? value : value.toFixed(value >= 100 ? 0 : 1);
  return `${shown} ${units[i]}`;
}

function setStatus(text, kind) {
  const el = $('#status');
  el.textContent = text;
  el.dataset.kind = kind || '';
}

function setHint(text, kind) {
  const el = $('#hint');
  el.textContent = text || '';
  el.dataset.kind = kind || '';
}

function isConvertible(item) {
  return item.kind === 'meshy' || item.kind === 'glb';
}

function formatLabel(item, format) {
  if (format === 'original') return item.kind === 'meshy' ? 'как есть (.meshy)' : 'как есть';
  return FORMAT_LABELS[format] || format;
}

async function resolveTab() {
  if (forcedTabId) {
    try {
      return await chrome.tabs.get(forcedTabId);
    } catch (e) {
      return null;
    }
  }
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab || null;
}

async function pageList() {
  const resp = await chrome.tabs.sendMessage(S.tab.id, { type: 'WGL_LIST' });
  if (!resp || !resp.ok) throw new Error((resp && resp.error) || 'Нет ответа от страницы');
  return resp.list || [];
}

async function urlList() {
  const resp = await chrome.runtime.sendMessage({ type: 'WGL_URLS', tabId: S.tab.id });
  return resp && resp.ok ? resp.list || [] : [];
}

function pickBest() {
  // The freshest intercepted model is what the viewer is showing right now.
  return S.items.slice().sort((a, b) => (b.time - a.time) || (Number(b.hasData) - Number(a.hasData)))[0] || null;
}

function buildListKey() {
  return S.items
    .map((it) => [it.url, it.name, it.format, it.hasData ? 1 : 0].join('~'))
    .join('\n');
}

function rebuildList(listEl, items) {
  listEl.textContent = '';
  for (const it of items) {
    const li = document.createElement('li');
    li.className = 'item';

    const info = document.createElement('div');
    info.className = 'item-info';

    const name = document.createElement('div');
    name.className = 'item-name';
    name.textContent = it.name;
    name.title = it.url;

    const meta = document.createElement('div');
    meta.className = 'item-meta';
    meta.textContent = `${String(it.kind || 'file').toUpperCase()} · ${fmtSize(it.size)} · ${it.hasData ? 'перехвачено' : 'по ссылке'}`;

    info.append(name, meta);

    const select = document.createElement('select');
    select.className = 'fmt';
    select.title = 'Формат для скачивания';
    const options = isConvertible(it) ? [...CONVERT_FORMATS, 'original'] : ['original'];
    for (const value of options) {
      const opt = document.createElement('option');
      opt.value = value;
      opt.textContent = formatLabel(it, value);
      select.append(opt);
    }
    if (!options.includes(it.format)) {
      it.format = 'original';
      S.formats.set(it.url, 'original');
    }
    select.value = it.format;
    select.addEventListener('change', () => {
      it.format = select.value;
      S.formats.set(it.url, select.value);
      S.defaultFormat = select.value;
      const current = S.items.find((x) => x.url === it.url);
      if (current) current.format = select.value;
      chrome.storage.local.set({ lastFormat: select.value }).catch(() => {});
      S.listKey = buildListKey();
      render();
    });

    const btn = document.createElement('button');
    btn.className = 'small';
    btn.textContent = 'Скачать';
    btn.addEventListener('click', () => downloadItem(it, btn));

    li.append(info, select, btn);
    listEl.append(li);
  }
}

function render() {
  const listEl = $('#list');
  const mainBtn = $('#download-main');

  const items = S.items.slice().sort((a, b) => (b.time - a.time) || (b.size - a.size));
  const key = buildListKey();
  if (key !== S.listKey) {
    S.listKey = key;
    rebuildList(listEl, items);
  }

  const best = pickBest();
  mainBtn.disabled = !best || Boolean(S.busy);

  if (S.feedback && Date.now() < S.feedback.until) {
    setHint(S.feedback.text, S.feedback.kind);
  } else if (best) {
    const label = formatLabel(best, best.format);
    setHint(
      best.hasData
        ? `Модель для просмотра загружена: ${best.name} (${fmtSize(best.size)}). Формат: ${label}. Нажмите «Скачать модель».`
        : `Найдена свежая загрузка: ${best.name}. Формат: ${label}. Нажмите «Скачать модель».`
    );
  } else {
    setHint('Пока ничего не перехвачено. Откройте модель в 3D-просмотрщике и подождите, пока она загрузится.');
  }
}

async function startConversion(item) {
  const jobKey = 'job:' + Date.now() + '_' + Math.random().toString(36).slice(2);
  await chrome.storage.session.set({
    [jobKey]: {
      url: item.url,
      name: item.name,
      kind: item.kind,
      format: item.format,
      tabId: S.tab ? S.tab.id : 0,
      itemId: item.id,
      hasData: Boolean(item.hasData),
      createdAt: Date.now(),
    },
  });
  const url = chrome.runtime.getURL('converter.html?job=' + encodeURIComponent(jobKey));
  await chrome.tabs.create({ url, active: true });
  window.close();
}

async function downloadItem(item, btn) {
  if (S.busy) return;
  S.busy = true;

  const isConversion = isConvertible(item) && item.format && item.format !== 'original';

  let oldLabel = '';
  if (btn) {
    oldLabel = btn.textContent;
    btn.disabled = true;
    btn.textContent = '…';
  }

  try {
    if (isConversion) {
      setHint(`Конвертирую ${item.name} → ${FORMAT_LABELS[item.format] || item.format}…`);
      await startConversion(item);
      return;
    }

    setHint(`Скачиваю: ${item.name}…`);
    let result;
    if (!item.hasData) {
      await chrome.downloads.download({
        url: item.url,
        filename: item.name,
        conflictAction: 'uniquify',
        saveAs: false,
      });
      result = { name: item.name, size: 0 };
    } else {
      const resp = await chrome.tabs.sendMessage(S.tab.id, { type: 'WGL_DOWNLOAD', id: item.id });
      if (!resp || !resp.ok) throw new Error((resp && resp.error) || 'Нет ответа от страницы');
      result = resp.result || {};
    }
    const text = `Готово: ${result.name || item.name}${result.size ? ` (${fmtSize(result.size)})` : ''} — файл в папке «Загрузки».`;
    S.feedback = { text, kind: 'ok', until: Date.now() + 6000 };
    setHint(text, 'ok');
  } catch (e) {
    const text = 'Ошибка: ' + (e && e.message ? e.message : e);
    S.feedback = { text, kind: 'error', until: Date.now() + 6000 };
    setHint(text, 'error');
  } finally {
    S.busy = false;
    if (btn) {
      btn.disabled = false;
      btn.textContent = oldLabel;
    }
    render();
  }
}

async function refresh() {
  if (S.busy) return;

  const tab = await resolveTab();
  S.tab = tab;
  const url = (tab && tab.url) || '';

  if (!tab || !/^https?:/i.test(url)) {
    S.items = [];
    render();
    setStatus('Откройте страницу с 3D-просмотром и нажмите на иконку расширения ещё раз.');
    return;
  }

  let host = url;
  try {
    host = new URL(url).host;
  } catch (e) {}

  let pageItems = [];
  let pageError = null;
  try {
    pageItems = await pageList();
  } catch (e) {
    pageError = e;
  }

  let observed = [];
  try {
    observed = await urlList();
  } catch (e) {}

  // Merge page-captured items (with bodies) and webRequest-observed URLs
  // (worker fetches, bodies unavailable). Deduplicate by file name.
  const byName = new Map();
  const isSiteAsset = (u) => /\/_next\/static\/|\/webapp-build-assets\//i.test(u || '');
  const add = (item) => {
    if (isSiteAsset(item.url)) return;
    const prev = byName.get(item.name);
    if (!prev) {
      byName.set(item.name, item);
      return;
    }
    if (!prev.hasData && item.hasData) byName.set(item.name, item);
  };
  for (const it of pageItems) add(it);
  for (const obs of observed) {
    add({
      id: 'u:' + obs.url,
      url: obs.url,
      name: nameFromUrl(obs.url),
      kind: guessKind(obs.url),
      size: 0,
      mime: '',
      time: obs.time || Date.now(),
      hasData: false,
    });
  }
  S.items = Array.from(byName.values());

  // Apply remembered per-item format; new items get the last chosen format.
  for (const it of S.items) {
    if (!isConvertible(it)) {
      it.format = 'original';
      S.formats.set(it.url, 'original');
      continue;
    }
    let fmt = S.formats.get(it.url);
    if (!fmt) {
      fmt = S.defaultFormat;
      S.formats.set(it.url, fmt);
    }
    it.format = fmt;
  }

  if (S.items.length || !pageError) {
    setStatus(`Перехват активен: ${host}`);
  } else {
    setStatus(pageError.message, 'error');
  }
  render();
}

$('#download-main').addEventListener('click', () => {
  const best = pickBest();
  if (best) downloadItem(best, null);
});

$('#refresh').addEventListener('click', () => {
  refresh();
});

(async () => {
  try {
    const data = await chrome.storage.local.get('lastFormat');
    if (data.lastFormat === 'original' || CONVERT_FORMATS.includes(data.lastFormat)) {
      S.defaultFormat = data.lastFormat;
    }
  } catch (e) {}
  await refresh();
  setInterval(refresh, 1200);
})();
