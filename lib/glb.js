// GLB container helpers (parse / write / aligned sizes).
// Adapted from S0Vishnu/meshy2glb (MIT) — see THIRD_PARTY_NOTICES.txt.
export const MAX_BYTES = 512 * 1024 * 1024;
const enc = new TextEncoder();

export const align4 = (n) => Math.ceil(n / 4) * 4;

export function asBuffer(value) {
  if (value instanceof ArrayBuffer) return value;
  if (ArrayBuffer.isView(value)) {
    return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
  }
  throw new TypeError('Expected binary model data');
}

export function parseGlb(input) {
  const buffer = asBuffer(input);
  const bytes = new Uint8Array(buffer);
  const d = new DataView(buffer);
  if (buffer.byteLength < 20 || buffer.byteLength > MAX_BYTES) {
    throw new Error('GLB size is invalid or exceeds the limit');
  }
  if (d.getUint32(0, true) !== 0x46546c67 || d.getUint32(4, true) !== 2) {
    throw new Error('Expected GLB version 2');
  }
  if (d.getUint32(8, true) !== buffer.byteLength) {
    throw new Error('GLB declared length does not match its bytes');
  }
  let json = null;
  let bin = new Uint8Array();
  let at = 12;
  let chunks = 0;
  let hasBin = false;
  while (at < bytes.length) {
    if (at + 8 > bytes.length) throw new Error('Truncated GLB chunk');
    const length = d.getUint32(at, true);
    const type = d.getUint32(at + 4, true);
    if (length % 4 || at + 8 + length > bytes.length) {
      throw new Error('Invalid GLB chunk length or alignment');
    }
    const data = bytes.subarray(at + 8, at + 8 + length);
    if (chunks === 0 && type !== 0x4e4f534a) throw new Error('First GLB chunk must be JSON');
    if (type === 0x4e4f534a) {
      if (json) throw new Error('Duplicate GLB JSON chunk');
      json = JSON.parse(new TextDecoder().decode(data));
    } else if (type === 0x004e4942) {
      if (hasBin) throw new Error('Duplicate GLB BIN chunk');
      bin = data;
      hasBin = true;
    }
    chunks += 1;
    at += 8 + length;
  }
  if (!json || json.asset?.version !== '2.0') throw new Error('Expected glTF 2.0 metadata');
  if (json.buffers?.[0] && !json.buffers[0].uri && json.buffers[0].byteLength > bin.length) {
    throw new Error('GLB binary buffer is truncated');
  }
  return { json, bin };
}

export function writeGlb(json, binary = new Uint8Array()) {
  const jb = enc.encode(JSON.stringify(json));
  const jlen = align4(jb.length);
  const blen = align4(binary.length);
  const length = 12 + 8 + jlen + (binary.length ? 8 + blen : 0);
  if (length > MAX_BYTES) throw new Error('Output exceeds the size limit');
  const out = new Uint8Array(length);
  const d = new DataView(out.buffer);
  d.setUint32(0, 0x46546c67, true);
  d.setUint32(4, 2, true);
  d.setUint32(8, length, true);
  d.setUint32(12, jlen, true);
  d.setUint32(16, 0x4e4f534a, true);
  out.fill(32, 20, 20 + jlen);
  out.set(jb, 20);
  if (binary.length) {
    const b = 20 + jlen;
    d.setUint32(b, blen, true);
    d.setUint32(b + 4, 0x004e4942, true);
    out.set(binary, b + 8);
  }
  return out.buffer;
}
