// Triangulated geometry exporters: binary STL, ASCII OBJ, binary PLY.
// Geometry only (no textures / materials / animation).

function fmt(v) {
  return Number.isFinite(v) ? v.toFixed(6) : '0';
}

export function buildStl(meshes) {
  let triangles = 0;
  for (const m of meshes) triangles += m.indices.length / 3;
  const out = new Uint8Array(84 + triangles * 50);
  const dv = new DataView(out.buffer);
  const header = 'WebGL Model Downloader binary STL';
  for (let i = 0; i < header.length && i < 80; i++) out[i] = header.charCodeAt(i);
  dv.setUint32(80, triangles, true);
  let off = 84;
  for (const { positions: p, indices: ix } of meshes) {
    for (let t = 0; t < ix.length; t += 3) {
      const a = ix[t] * 3;
      const b = ix[t + 1] * 3;
      const c = ix[t + 2] * 3;
      const ax = p[a], ay = p[a + 1], az = p[a + 2];
      const bx = p[b], by = p[b + 1], bz = p[b + 2];
      const cx = p[c], cy = p[c + 1], cz = p[c + 2];
      let nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
      let ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
      let nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len;
      ny /= len;
      nz /= len;
      dv.setFloat32(off, nx, true);
      dv.setFloat32(off + 4, ny, true);
      dv.setFloat32(off + 8, nz, true);
      dv.setFloat32(off + 12, ax, true);
      dv.setFloat32(off + 16, ay, true);
      dv.setFloat32(off + 20, az, true);
      dv.setFloat32(off + 24, bx, true);
      dv.setFloat32(off + 28, by, true);
      dv.setFloat32(off + 32, bz, true);
      dv.setFloat32(off + 36, cx, true);
      dv.setFloat32(off + 40, cy, true);
      dv.setFloat32(off + 44, cz, true);
      dv.setUint16(off + 48, 0, true);
      off += 50;
    }
  }
  return out;
}

// Builds the OBJ text in ~1 MB chunks to keep memory bounded.
export function buildObj(meshes) {
  const encoder = new TextEncoder();
  const parts = [];
  let lines = [];
  let bytes = 0;
  const flush = () => {
    if (!lines.length) return;
    parts.push(encoder.encode(lines.join('')));
    lines = [];
    bytes = 0;
  };
  const push = (s) => {
    lines.push(s);
    bytes += s.length;
    if (bytes >= 1 << 20) flush();
  };
  let base = 0;
  let triangles = 0;
  for (const { positions: p, indices: ix } of meshes) {
    const count = p.length / 3;
    for (let i = 0; i < count; i++) {
      const o = i * 3;
      push('v ' + fmt(p[o]) + ' ' + fmt(p[o + 1]) + ' ' + fmt(p[o + 2]) + '\n');
    }
    for (let t = 0; t < ix.length; t += 3) {
      push('f ' + (base + ix[t] + 1) + ' ' + (base + ix[t + 1] + 1) + ' ' + (base + ix[t + 2] + 1) + '\n');
    }
    base += count;
    triangles += ix.length / 3;
  }
  flush();
  parts.unshift(encoder.encode('# WebGL Model Downloader OBJ\n# triangles: ' + triangles + '\n'));
  return new Blob(parts, { type: 'text/plain' });
}

export function buildPly(meshes) {
  let vertices = 0;
  let triangles = 0;
  for (const m of meshes) {
    vertices += m.positions.length / 3;
    triangles += m.indices.length / 3;
  }
  const header = [
    'ply',
    'format binary_little_endian 1.0',
    'comment WebGL Model Downloader',
    `element vertex ${vertices}`,
    'property float x',
    'property float y',
    'property float z',
    `element face ${triangles}`,
    'property list uchar int vertex_indices',
    'end_header',
    '',
  ].join('\n');
  const headBytes = new TextEncoder().encode(header);
  const out = new Uint8Array(headBytes.length + vertices * 12 + triangles * 13);
  out.set(headBytes, 0);
  const dv = new DataView(out.buffer);
  let off = headBytes.length;
  for (const m of meshes) {
    for (let i = 0; i < m.positions.length; i++) {
      dv.setFloat32(off, m.positions[i], true);
      off += 4;
    }
  }
  let base = 0;
  for (const m of meshes) {
    const ix = m.indices;
    for (let t = 0; t < ix.length; t += 3) {
      out[off++] = 3;
      dv.setInt32(off, base + ix[t], true);
      dv.setInt32(off + 4, base + ix[t + 1], true);
      dv.setInt32(off + 8, base + ix[t + 2], true);
      off += 12;
    }
    base += m.positions.length / 3;
  }
  return new Blob([out], { type: 'application/octet-stream' });
}
