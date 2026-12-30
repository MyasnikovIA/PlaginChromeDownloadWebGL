// .meshy v1 container: decrypt the encrypted prefix and decompress meshopt
// buffer views to obtain a plain GLB.  Format knowledge adapted from
// S0Vishnu/meshy2glb and arnab-mazumder/meshymax (MIT) — see THIRD_PARTY_NOTICES.txt.
import { asBuffer, parseGlb, writeGlb, align4, MAX_BYTES } from './glb.js';
import { MeshoptDecoder } from './meshopt_decoder.module.js';

const KEY = 'JSON{"accessors":[{"bufferView":';
let keyPromise;

function getKey() {
  keyPromise ??= crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(KEY),
    'AES-CTR',
    false,
    ['decrypt']
  );
  return keyPromise;
}

export function isMeshyFile(value) {
  if (!value || value.byteLength < 32) return false;
  return new TextDecoder().decode(new Uint8Array(asBuffer(value), 0, 8)) === 'MESHY.AI';
}

export function isGlbFile(value) {
  if (!value || value.byteLength < 4) return false;
  return new DataView(asBuffer(value)).getUint32(0, true) === 0x46546c67;
}

// .meshy -> GLB (encrypted prefix replaced by plaintext, rest copied as is).
export async function meshyToGlb(value) {
  const buffer = asBuffer(value);
  if (isGlbFile(buffer)) return buffer;
  if (!isMeshyFile(buffer)) throw new Error('Файл не является .meshy или .glb');
  if (buffer.byteLength < 8240) throw new Error('Файл .meshy слишком мал');
  if (buffer.byteLength > MAX_BYTES) throw new Error('Модель превышает допустимый размер');
  if (new DataView(buffer).getUint16(8, true) !== 1) {
    throw new Error('Неподдерживаемая версия .meshy (проверена только v1)');
  }
  const bytes = new Uint8Array(buffer);
  const counter = new Uint8Array(16);
  counter.set(bytes.subarray(10, 22));
  counter[15] = 2;
  const prefix = await crypto.subtle.decrypt(
    { name: 'AES-CTR', counter, length: 32 },
    await getKey(),
    bytes.subarray(32, 8224)
  );
  if (!isGlbFile(prefix) || new DataView(prefix).getUint32(4, true) !== 2) {
    throw new Error('Расшифрованный префикс не является GLB v2');
  }
  const out = new Uint8Array(buffer.byteLength - 48);
  out.set(new Uint8Array(prefix));
  out.set(bytes.subarray(8240), 8192);
  new DataView(out.buffer).setUint32(8, out.length, true);
  return out.buffer;
}

// Decompress EXT_meshopt_compression buffer views into raw vertex/index data.
export async function decompressGlb(buffer, decoder = MeshoptDecoder) {
  const { json, bin } = parseGlb(buffer);
  const views = json.bufferViews ?? [];
  if (!views.some((v) => v.extensions?.EXT_meshopt_compression)) return buffer;
  if ((json.buffers ?? []).some((b) => b.uri)) {
    throw new Error('GLB с внешними буферами не поддерживается');
  }
  await decoder.ready;
  let total = 0;
  const chunks = [];
  const outViews = [];
  for (const view of views) {
    const ext = view.extensions?.EXT_meshopt_compression;
    const size = ext ? ext.count * ext.byteStride : view.byteLength;
    const off = (ext ? ext.byteOffset : view.byteOffset) ?? 0;
    const len = ext ? ext.byteLength : view.byteLength;
    const sourceBuffer = (ext ? ext.buffer : view.buffer) ?? 0;
    if (sourceBuffer !== 0) throw new Error('Поддерживается только встроенный буфер');
    if (![size, off, len].every((n) => Number.isSafeInteger(n) && n >= 0) || size === 0 || off + len > bin.length) {
      throw new Error('Некорректный диапазон meshopt');
    }
    if (ext && (!Number.isSafeInteger(ext.count) || ext.count <= 0 || !Number.isSafeInteger(ext.byteStride) || ext.byteStride <= 0 || view.byteLength !== size)) {
      throw new Error('Размер meshopt-буфера не совпадает с bufferView');
    }
    const offset = align4(total);
    if (offset + size > MAX_BYTES) throw new Error('Распакованная модель превышает лимит');
    const bytes = ext ? new Uint8Array(size) : bin.subarray(off, off + len);
    if (ext) {
      decoder.decodeGltfBuffer(bytes, ext.count, ext.byteStride, bin.subarray(off, off + len), ext.mode, ext.filter || '');
    }
    const next = { ...view, buffer: 0, byteOffset: offset, byteLength: size };
    if (next.extensions) {
      next.extensions = { ...next.extensions };
      delete next.extensions.EXT_meshopt_compression;
      if (!Object.keys(next.extensions).length) delete next.extensions;
    }
    chunks.push({ offset, bytes });
    outViews.push(next);
    total = offset + size;
  }
  const output = { ...json, buffers: [{ byteLength: total }], bufferViews: outViews };
  for (const key of ['extensionsUsed', 'extensionsRequired']) {
    const exts = (json[key] ?? []).filter((e) => e !== 'EXT_meshopt_compression');
    if (exts.length) output[key] = exts;
    else delete output[key];
  }
  const binary = new Uint8Array(total);
  for (const { offset, bytes } of chunks) binary.set(bytes, offset);
  return writeGlb(output, binary);
}

// .meshy or .glb -> decompressed GLB ArrayBuffer.
export async function decodeModel(input) {
  let buffer = asBuffer(input);
  if (isMeshyFile(buffer)) {
    buffer = await meshyToGlb(buffer);
  } else if (!isGlbFile(buffer)) {
    throw new Error('Поддерживаются только .meshy и .glb');
  }
  return decompressGlb(buffer);
}
