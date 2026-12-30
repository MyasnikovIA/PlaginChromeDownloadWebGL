// Extract world-space triangle geometry from a (decompressed) GLB.
// Supports plain, interleaved and KHR_mesh_quantization accessors, node
// transforms, indexed and non-indexed primitives, TRIANGLES / STRIP / FAN.
import { parseGlb } from './glb.js';

const COMPONENTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };
const COMP_TYPES = {
  5120: { read: 'getInt8', size: 1, norm: 127 },
  5121: { read: 'getUint8', size: 1, norm: 255 },
  5122: { read: 'getInt16', size: 2, norm: 32767 },
  5123: { read: 'getUint16', size: 2, norm: 65535 },
  5125: { read: 'getUint32', size: 4, norm: 4294967295 },
  5126: { read: 'getFloat32', size: 4, norm: 0 },
};

function readFloats(json, bin, accessorIndex) {
  const acc = json.accessors?.[accessorIndex];
  if (!acc) throw new Error('Не найден accessor ' + accessorIndex);
  if (acc.sparse) throw new Error('Разреженные accessor-ы не поддерживаются');
  const comps = COMPONENTS[acc.type];
  const ct = COMP_TYPES[acc.componentType];
  if (!comps || !ct) throw new Error('Неизвестный тип accessor');
  const out = new Float32Array(acc.count * comps);
  if (acc.bufferView == null) return out;
  const view = json.bufferViews[acc.bufferView];
  const stride = view.byteStride || ct.size * comps;
  const start = (view.byteOffset || 0) + (acc.byteOffset || 0);
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  const normalized = Boolean(acc.normalized) && ct.norm;
  const signed = acc.componentType === 5120 || acc.componentType === 5122;
  for (let i = 0; i < acc.count; i++) {
    let p = start + i * stride;
    for (let c = 0; c < comps; c++, p += ct.size) {
      let v = dv[ct.read](p, true);
      if (normalized) v = signed ? Math.max(v / ct.norm, -1) : v / ct.norm;
      out[i * comps + c] = v;
    }
  }
  return out;
}

function readIndices(json, bin, accessorIndex) {
  const acc = json.accessors?.[accessorIndex];
  if (!acc) throw new Error('Не найден accessor индексов');
  if (acc.sparse) throw new Error('Разреженные accessor-ы не поддерживаются');
  if (COMPONENTS[acc.type] !== 1) throw new Error('Индексы должны быть SCALAR');
  const ct = COMP_TYPES[acc.componentType];
  if (!ct || acc.componentType === 5126) throw new Error('Неизвестный тип индексов');
  const out = new Uint32Array(acc.count);
  if (acc.bufferView == null) return out;
  const view = json.bufferViews[acc.bufferView];
  const stride = view.byteStride || ct.size;
  const start = (view.byteOffset || 0) + (acc.byteOffset || 0);
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  for (let i = 0; i < acc.count; i++) out[i] = dv[ct.read](start + i * stride, true);
  return out;
}

function identity() {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}

// Column-major 4x4 matrices (as in glTF).
function multiply(a, b) {
  const o = new Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
  }
  return o;
}

function nodeMatrix(node) {
  if (node.matrix) return node.matrix.slice();
  const t = node.translation || [0, 0, 0];
  const q = node.rotation || [0, 0, 0, 1];
  const s = node.scale || [1, 1, 1];
  const [x, y, z, w] = q;
  const xx = x * x, yy = y * y, zz = z * z;
  const xy = x * y, xz = x * z, yz = y * z;
  const wx = w * x, wy = w * y, wz = w * z;
  return [
    (1 - 2 * (yy + zz)) * s[0], 2 * (xy + wz) * s[0], 2 * (xz - wy) * s[0], 0,
    2 * (xy - wz) * s[1], (1 - 2 * (xx + zz)) * s[1], 2 * (yz + wx) * s[1], 0,
    2 * (xz + wy) * s[2], 2 * (yz - wx) * s[2], (1 - 2 * (xx + yy)) * s[2], 0,
    t[0], t[1], t[2], 1,
  ];
}

function sequence(n) {
  const a = new Uint32Array(n);
  for (let i = 0; i < n; i++) a[i] = i;
  return a;
}

export function extractGeometry(glbBuffer) {
  const { json, bin } = parseGlb(glbBuffer);
  const nodes = json.nodes || [];
  const meshes = json.meshes || [];
  const result = [];
  let triangles = 0;

  const addPrimitive = (prim, world) => {
    const posIndex = prim.attributes?.POSITION;
    if (posIndex == null) return;
    const mode = prim.mode ?? 4;
    if (mode !== 4 && mode !== 5 && mode !== 6) return;

    const local = readFloats(json, bin, posIndex);
    const count = local.length / 3;
    if (!count) return;
    const pos = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const x = local[i * 3];
      const y = local[i * 3 + 1];
      const z = local[i * 3 + 2];
      pos[i * 3] = world[0] * x + world[4] * y + world[8] * z + world[12];
      pos[i * 3 + 1] = world[1] * x + world[5] * y + world[9] * z + world[13];
      pos[i * 3 + 2] = world[2] * x + world[6] * y + world[10] * z + world[14];
    }

    const src = prim.indices != null ? readIndices(json, bin, prim.indices) : sequence(count);
    let tris;
    if (mode === 4) {
      tris = src;
    } else if (mode === 5) {
      const n = src.length;
      tris = new Uint32Array(Math.max(0, n - 2) * 3);
      let o = 0;
      for (let i = 0; i + 2 < n; i++) {
        if (i % 2 === 0) {
          tris[o++] = src[i];
          tris[o++] = src[i + 1];
          tris[o++] = src[i + 2];
        } else {
          tris[o++] = src[i + 1];
          tris[o++] = src[i];
          tris[o++] = src[i + 2];
        }
      }
    } else {
      const n = src.length;
      tris = new Uint32Array(Math.max(0, n - 2) * 3);
      let o = 0;
      for (let i = 1; i + 1 < n; i++) {
        tris[o++] = src[0];
        tris[o++] = src[i];
        tris[o++] = src[i + 1];
      }
    }
    if (!tris.length) return;
    result.push({ positions: pos, indices: tris });
    triangles += tris.length / 3;
  };

  const visit = (nodeIndex, parentWorld) => {
    const node = nodes[nodeIndex];
    if (!node) return;
    const world = multiply(parentWorld, nodeMatrix(node));
    if (node.mesh != null) {
      for (const prim of meshes[node.mesh]?.primitives || []) addPrimitive(prim, world);
    }
    for (const child of node.children || []) visit(child, world);
  };

  const scene = json.scenes?.[json.scene ?? 0];
  const roots = scene?.nodes ?? nodes.map((_, i) => i);
  for (const r of roots) visit(r, identity());
  return { meshes: result, triangles };
}
