/**
 * Pure Browser World of Tanks (BigWorld Engine) Parser.
 * Supports .primitives_processed, .primitives, and .pkg (ZIP) archives!
 */

import * as fflate from 'fflate';

const td = new TextDecoder('utf-8');

const WOT_STRIDES = {
  'xyznuv': 24,
  'set3/xyznuvpc': 24,
  'xyznuvtb': 32,
  'set3/xyznuvtbpc': 32,
  'xyznuviiiwwtb': 37,
  'set3/xyznuviiiwwtbpc': 40,
  'xyznuviiiww': 29,
};

function readNullStr(u8, ofs, maxLen) {
  let end = ofs;
  const lim = Math.min(ofs + maxLen, u8.byteLength);
  while (end < lim && u8[end] !== 0) end++;
  return td.decode(u8.subarray(ofs, end)).trim();
}

export function parseWotPrimitivesBuffer(arrayBuffer, partBaseName = 'wot_part') {
  const u8 = new Uint8Array(arrayBuffer);
  if (u8.byteLength < 16) throw new Error('WoT primitives-Datei ist zu klein.');
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);

  // BigWorld section directory sits at the end of the file
  const tableLen = dv.getUint32(u8.byteLength - 4, true);
  if (tableLen <= 0 || tableLen + 4 > u8.byteLength) {
    throw new Error('Ungültige BigWorld Section-Table in .primitives_processed.');
  }

  let pos = u8.byteLength - 4 - tableLen;
  let dataPos = 4; // section data begins right after 4-byte magic (0x42A14E65)
  const sections = new Map();

  while (pos + 24 <= u8.byteLength - 4) {
    const secSize = dv.getUint32(pos, true);
    pos += 4 + 16; // skip 16 reserved bytes
    const nameLen = dv.getUint32(pos, true);
    pos += 4;
    if (pos + nameLen > u8.byteLength - 4) break;
    const name = td.decode(u8.subarray(pos, pos + nameLen));
    pos += nameLen;
    if (nameLen % 4 !== 0) pos += 4 - (nameLen % 4);

    if (dataPos + secSize <= u8.byteLength) {
      sections.set(name, u8.subarray(dataPos, dataPos + secSize));
    }
    dataPos += secSize;
    if (secSize % 4 !== 0) dataPos += 4 - (secSize % 4);
  }

  // Pair every *.vertices (or 'vertices') section with its matching *.indices (or 'indices')
  const parts = [];
  for (const [secName, vBuf] of sections.entries()) {
    if (!secName.endsWith('vertices')) continue;
    const prefix = secName.slice(0, -'vertices'.length);
    const iBuf = sections.get(prefix + 'indices') || sections.get('indices');
    if (!iBuf || vBuf.byteLength < 68 || iBuf.byteLength < 72) continue;

    // Parse vertices (supports standard and BPVT wrapper)
    const vdv = new DataView(vBuf.buffer, vBuf.byteOffset, vBuf.byteLength);
    let vOfs = 0;
    let fmtName = readNullStr(vBuf, 0, 64).toLowerCase();
    if (fmtName.startsWith('bpvt')) {
      // Newer BPVT header: 68 bytes wrapper, followed by 64-byte inner format + u32 count
      vOfs = 68;
      if (vOfs + 68 > vBuf.byteLength) continue;
      fmtName = readNullStr(vBuf, vOfs, 64).toLowerCase();
    }
    const vCnt = vdv.getUint32(vOfs + 64, true);
    const dataStart = vOfs + 68;
    let stride = WOT_STRIDES[fmtName];
    if (!stride && vCnt > 0) {
      stride = Math.floor((vBuf.byteLength - dataStart) / vCnt);
    }
    if (!stride || stride < 12 || dataStart + vCnt * stride > vBuf.byteLength) continue;

    const verts = new Float32Array(vCnt * 3);
    const uvs = new Float32Array(vCnt * 2);
    for (let i = 0; i < vCnt; i++) {
      const b = dataStart + i * stride;
      verts[i * 3] = vdv.getFloat32(b, true);
      verts[i * 3 + 1] = vdv.getFloat32(b + 4, true);
      verts[i * 3 + 2] = vdv.getFloat32(b + 8, true);
      if (stride >= 24) {
        uvs[i * 2] = vdv.getFloat32(b + 16, true);
        uvs[i * 2 + 1] = vdv.getFloat32(b + 20, true);
      }
    }

    // Parse indices
    const idv = new DataView(iBuf.buffer, iBuf.byteOffset, iBuf.byteLength);
    const idxFmt = readNullStr(iBuf, 0, 64).toLowerCase();
    const is32 = idxFmt.includes('32');
    const idxCnt = idv.getUint32(64, true);
    const idxStart = 72;
    const bytesPerIdx = is32 ? 4 : 2;
    if (idxStart + idxCnt * bytesPerIdx > iBuf.byteLength) continue;

    const triCnt = Math.floor(idxCnt / 3);
    const faces = new Uint32Array(triCnt * 3);
    for (let t = 0; t < triCnt; t++) {
      const o = idxStart + t * 3 * bytesPerIdx;
      const a = is32 ? idv.getUint32(o, true) : idv.getUint16(o, true);
      const b = is32 ? idv.getUint32(o + bytesPerIdx, true) : idv.getUint16(o + bytesPerIdx, true);
      const c = is32 ? idv.getUint32(o + bytesPerIdx * 2, true) : idv.getUint16(o + bytesPerIdx * 2, true);
      faces[t * 3] = a;
      faces[t * 3 + 1] = c;
      faces[t * 3 + 2] = b;
    }

    const cleanName = (prefix ? `${partBaseName}_${prefix.replace(/\.$/, '')}` : partBaseName).replace(/[^a-zA-Z0-9_.-]/g, '_');
    const low = cleanName.toLowerCase();
    let category = 'hull';
    if (low.includes('track') || low.includes('chassis')) category = 'track';
    else if (low.includes('turret')) category = 'turret';
    else if (low.includes('gun')) category = 'gun';

    parts.push({
      name: cleanName,
      verts,
      uvs,
      faces,
      vertCount: vCnt,
      triCount: triCnt,
      node_idx: -1,
      skinned: true,
      category,
      in_turret: category === 'turret' || category === 'gun',
      wtm: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    });
  }

  return parts;
}

export function parseWotPackageOrPrimitive(arrayBuffer, filename) {
  const low = filename.toLowerCase();
  let allParts = [];

  if (low.endsWith('.pkg') || low.endsWith('.zip')) {
    const entries = fflate.unzipSync(new Uint8Array(arrayBuffer));
    const primKeys = Object.keys(entries).filter((k) =>
      (k.endsWith('.primitives_processed') || k.endsWith('.primitives')) &&
      (k.includes('lod0') || !k.includes('lod')) &&
      !k.includes('crash') &&
      !k.includes('collision')
    );
    const useKeys = primKeys.length ? primKeys.slice(0, 16) : Object.keys(entries).filter((k) => k.endsWith('.primitives_processed') || k.endsWith('.primitives')).slice(0, 16);
    for (const k of useKeys) {
      try {
        const sub = entries[k];
        const base = k.split('/').pop().replace(/\.primitives(_processed)?$/, '');
        allParts.push(...parseWotPrimitivesBuffer(sub.buffer.slice(sub.byteOffset, sub.byteOffset + sub.byteLength), base));
      } catch (_) { /* skip unreadable */ }
    }
  } else {
    const base = filename.replace(/\.primitives(_processed)?$/i, '');
    allParts = parseWotPrimitivesBuffer(arrayBuffer, base);
  }

  if (!allParts.length) {
    throw new Error('Keine gültigen World of Tanks Geometrie-Daten gefunden.');
  }

  const bmin = [Infinity, Infinity, Infinity], bmax = [-Infinity, -Infinity, -Infinity];
  let totalVerts = 0, totalTris = 0;
  for (const p of allParts) {
    totalVerts += p.vertCount;
    totalTris += p.triCount;
    for (let i = 0; i < p.verts.length; i += 3) {
      const x = p.verts[i], y = p.verts[i + 1], z = p.verts[i + 2];
      if (x < bmin[0]) bmin[0] = x; if (x > bmax[0]) bmax[0] = x;
      if (y < bmin[1]) bmin[1] = y; if (y > bmax[1]) bmax[1] = y;
      if (z < bmin[2]) bmin[2] = z; if (z > bmax[2]) bmax[2] = z;
    }
  }

  return {
    name: filename.replace(/\.(primitives_processed|primitives|pkg)$/i, ''),
    file: filename,
    variants: ['default'],
    active_variant: 'default',
    lod_count: 1,
    lod_index: 0,
    bbox_min: bmin,
    bbox_max: bmax,
    total_verts: totalVerts,
    total_tris: totalTris,
    skeleton: [],
    rig_nodes: { turret: [], gun: [], wheel: [] },
    parts: allParts,
  };
}
