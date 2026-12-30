import { decodeModel } from './lib/meshy.js';
import { extractGeometry } from './lib/geometry.js';
import { buildStl, buildObj, buildPly } from './lib/exporters.js';

const $ = (id) => document.getElementById(id);
const statusEl = $('status');
const fileEl = $('file');
const logEl = $('log');
const manualEl = $('manual');
const manualLink = $('manual-link');
const closeBtn = $('close');
const params = new URLSearchParams(location.search);
const jobKey = params.get('job');
const SCALE_TO_MM = 1000;

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

function setStatus(text, kind) {
  statusEl.textContent = text;
  statusEl.dataset.kind = kind || '';
}

function log(text) {
  logEl.textContent += text + '\n';
}

function fmtSize(n) {
  if (!n) return '0 Б';
  const units = ['Б', 'КБ', 'МБ', 'ГБ'];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return (i === 0 ? v : v.toFixed(1)) + ' ' + units[i];
}

function baseName(name) {
  return String(name || 'model').replace(/\.(meshy|glb|gltf|obj|fbx|stl|usdz|ply|3mf|dae|blend)$/i, '') || 'model';
}

async function fetchBytes(job) {
  const res = await fetch(job.url, { credentials: 'include' });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const buf = await res.arrayBuffer();
  if (!buf.byteLength) throw new Error('Пустой ответ');
  return buf;
}

async function fetchFromPage(job) {
  if (!job.tabId || !job.itemId || String(job.itemId).startsWith('u:')) {
    throw new Error('Данных на странице нет');
  }
  const resp = await chrome.tabs.sendMessage(job.tabId, { type: 'WGL_GET_DATA', id: job.itemId });
  if (!resp || !resp.ok || !resp.base64) throw new Error((resp && resp.error) || 'Страница не отдала данные');
  const bin = atob(resp.base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

async function main() {
  if (!jobKey) throw new Error('Не указан идентификатор задания');
  const stored = await chrome.storage.session.get(jobKey);
  const job = stored && stored[jobKey];
  if (!job) throw new Error('Задание не найдено или устарело. Откройте попап расширения и повторите.');
  await chrome.storage.session.remove(jobKey);

  document.title = 'Конвертация: ' + job.name;
  fileEl.textContent = `${job.name} → ${String(job.format).toUpperCase()}`;

  setStatus('Загружаю исходный файл…');
  await tick();

  let source = null;
  try {
    source = await fetchBytes(job);
    log('Файл получен по ссылке: ' + fmtSize(source.byteLength));
  } catch (e) {
    log('Загрузка по ссылке не удалась: ' + e.message);
  }
  if (!source) {
    source = await fetchFromPage(job);
    log('Файл получен из перехваченного буфера страницы: ' + fmtSize(source.byteLength));
  }

  setStatus('Расшифровка .meshy и распаковка meshopt…');
  await tick();
  const glb = await decodeModel(source);
  log('GLB после распаковки: ' + fmtSize(glb.byteLength));

  let output;
  let mime = 'application/octet-stream';
  const format = String(job.format).toLowerCase();

  if (format === 'glb') {
    output = glb;
    mime = 'model/gltf-binary';
  } else {
    setStatus('Извлечение геометрии…');
    await tick();
    const { meshes, triangles } = extractGeometry(glb);
    if (!meshes.length) throw new Error('В модели нет треугольной геометрии');
    log('Треугольников: ' + triangles.toLocaleString('ru-RU'));

    // glTF uses meters; STL/OBJ/PLY have no units, so write millimeters.
    for (const mesh of meshes) {
      const p = mesh.positions;
      for (let i = 0; i < p.length; i++) p[i] *= SCALE_TO_MM;
    }
    log('Масштаб: метры → миллиметры (×1000).');

    if (format === 'stl') {
      setStatus('Сборка бинарного STL…');
      await tick();
      output = buildStl(meshes);
      mime = 'model/stl';
    } else if (format === 'obj') {
      setStatus('Сборка OBJ…');
      await tick();
      output = buildObj(meshes);
      mime = 'text/plain';
    } else if (format === 'ply') {
      setStatus('Сборка PLY…');
      await tick();
      output = buildPly(meshes);
      mime = 'application/octet-stream';
    } else {
      throw new Error('Неизвестный формат: ' + format);
    }
  }

  const blob = output instanceof Blob ? output : new Blob([output], { type: mime });
  const name = baseName(job.name) + '.' + format;
  const url = URL.createObjectURL(blob);
  manualLink.href = url;
  manualLink.download = name;
  manualEl.hidden = false;

  setStatus('Сохраняю файл…');
  await tick();
  let saved = false;
  try {
    await chrome.downloads.download({ url, filename: name, saveAs: false, conflictAction: 'uniquify' });
    saved = true;
  } catch (e) {
    log('Автосохранение не сработало: ' + e.message);
  }

  setStatus(
    saved
      ? `Готово: ${name} (${fmtSize(blob.size)}) — файл в папке «Загрузки».`
      : `Файл готов: ${name} (${fmtSize(blob.size)}). Нажмите «Сохранить файл вручную».`
  );
  log('Размер файла: ' + fmtSize(blob.size));
  document.body.dataset.done = '1';
  closeBtn.hidden = false;
  closeBtn.addEventListener('click', () => window.close());
}

main().catch((e) => {
  setStatus('Ошибка: ' + (e && e.message ? e.message : e), 'error');
  log(String((e && e.stack) || e));
  document.body.dataset.done = '1';
  closeBtn.hidden = false;
  closeBtn.addEventListener('click', () => window.close());
});
