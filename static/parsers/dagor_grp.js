/**
 * Pure Browser (WebAssembly + JS) Dagor Engine GRP2 / DynModel / GeomNodeTree Parser.
 * Works 100% client-side on GitHub Pages with zero backend required!
 * Uses ooz-wasm (Oodle), fzstd (ZSTD), and fflate (Zlib).
 */

import * as fflate from 'fflate';

let _oozMod = null;
async function getOoz() {
  if (!_oozMod) _oozMod = await import('ooz-wasm');
  return _oozMod;
}

let _fzstdMod = null;
async function getFzstd() {
  if (!_fzstdMod) _fzstdMod = await import('fzstd');
  return _fzstdMod;
}

const CLASS_GEOM_NODE_TREE = 0x56f81b6d;
const CLASS_DYN_MODEL = 0xb4b7d9c4;

const MVD_NORMAL = 0;
const MVD_SKINNED = 1;
const MVD_SKINNED_FLAG = 2;

const textDecoder = new TextDecoder('utf-8');

class BinReader {
  constructor(bytes, byteOffset = 0, byteLength = undefined) {
    if (bytes instanceof Uint8Array) {
      this.u8arr = bytes.subarray(byteOffset, byteLength === undefined ? bytes.byteLength : byteOffset + byteLength);
    } else {
      this.u8arr = new Uint8Array(bytes, byteOffset, byteLength);
    }
    this.dv = new DataView(this.u8arr.buffer, this.u8arr.byteOffset, this.u8arr.byteLength);
    this.pos = 0;
    this.size = this.u8arr.byteLength;
  }
  tell() { return this.pos; }
  seek(offset, whence = 0) {
    if (whence === 0) this.pos = offset;
    else if (whence === 1) this.pos += offset;
    else this.pos = this.size + offset;
  }
  read(n = -1) {
    if (n < 0) {
      const out = this.u8arr.subarray(this.pos);
      this.pos = this.size;
      return out;
    }
    const out = this.u8arr.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }
  readBlock(n = undefined) {
    const sz = n === undefined ? this.u32() : n;
    const sub = this.read(sz);
    return new BinReader(sub);
  }
  u8() { return this.u8arr[this.pos++]; }
  u16() { const v = this.dv.getUint16(this.pos, true); this.pos += 2; return v; }
  i16() { const v = this.dv.getInt16(this.pos, true); this.pos += 2; return v; }
  u24() {
    const b0 = this.u8arr[this.pos], b1 = this.u8arr[this.pos + 1], b2 = this.u8arr[this.pos + 2];
    this.pos += 3;
    return b0 | (b1 << 8) | (b2 << 16);
  }
  u32() { const v = this.dv.getUint32(this.pos, true); this.pos += 4; return v; }
  i32() { const v = this.dv.getInt32(this.pos, true); this.pos += 4; return v; }
  u64() {
    const lo = this.dv.getUint32(this.pos, true);
    const hi = this.dv.getUint32(this.pos + 4, true);
    this.pos += 8;
    return lo + hi * 4294967296;
  }
  f32() { const v = this.dv.getFloat32(this.pos, true); this.pos += 4; return v; }
  readCStrAt(ofs) {
    let end = ofs;
    while (end < this.size && this.u8arr[end] !== 0) end++;
    return textDecoder.decode(this.u8arr.subarray(ofs, end));
  }
}

async function decompressDagorBlock(r) {
  const cSz = r.u24();
  const cMethod = r.u8();
  const cData = r.read(cSz);

  if (cMethod === 0x80) {
    const ooz = await getOoz();
    const dv = new DataView(cData.buffer, cData.byteOffset, 4);
    const maxOrig = dv.getUint32(0, true);
    const raw = ooz.decompress(cData.subarray(4), maxOrig);
    return new BinReader(raw);
  } else if (cMethod === 0x40) {
    const fzstd = await getFzstd();
    // Check ZSTD magic 0xFD2FB528
    const dv = new DataView(cData.buffer, cData.byteOffset, 4);
    const payload = dv.getUint32(0, true) === 0xfd2fb528 ? cData : cData.subarray(4);
    return new BinReader(fzstd.decompress(payload));
  } else if (cMethod === 0x60) {
    return new BinReader(fflate.unzlibSync(cData));
  }
  throw new Error(`Nicht unterstützte Dagor-Kompression: 0x${cMethod.toString(16)}`);
}

// =============================================================================
// GeomNodeTree
// =============================================================================

function parseGeomNodeTree(bytes) {
  const bfile = new BinReader(bytes);
  bfile.u32(); // sz_flags
  const block = new BinReader(bfile.read());
  const nodeCnt = block.u32();

  const nodes = [];
  const byName = new Map();

  for (let i = 0; i < nodeCnt; i++) {
    const nb = block.readBlock(160);
    // Dagor stores 4x4 matrices column-major (which matches Three.js Matrix4.fromArray!)
    const tmCol = new Float32Array(16);
    const wtmCol = new Float32Array(16);
    for (let k = 0; k < 16; k++) tmCol[k] = nb.f32();
    for (let k = 0; k < 16; k++) wtmCol[k] = nb.f32();
    // Convert Dagor Left-Handed (Z=left) to Right-Handed (Z=right) via S @ M @ S (column-major indices 2,6,8,9,14)
    for (const m of [tmCol, wtmCol]) {
      m[2] = -m[2]; m[6] = -m[6]; m[8] = -m[8]; m[9] = -m[9]; m[14] = -m[14];
    }

    nb.u32(); // refOfs
    nb.u32(); // refCnt
    nb.seek(8, 1);
    const rawPnt = nb.i32();
    nb.seek(4, 1);
    const nameOfs = nb.u32();
    const name = block.readCStrAt(nameOfs + 4);

    let parentIdx = 0;
    if (i === 0) parentIdx = -1;
    else if (rawPnt >= 0) {
      parentIdx = Math.floor(rawPnt / 160);
      if (parentIdx >= nodeCnt || parentIdx === i) parentIdx = 0;
    }

    const node = { idx: i, name, parent: parentIdx, tm: Array.from(tmCol), wtm: Array.from(wtmCol) };
    nodes.push(node);
    if (name && !byName.has(name)) byName.set(name, node);
  }
  return { nodes, byName };
}

const TURRET_RE = /^bone_turret(_\d+)?$/i;
const TURRET_FALLBACK_RE = /^turret(_\d+)?$/i;
const GUN_RE = /^bone_gun(_\d+)?$/i;
const WHEEL_RE = /^(bone_)?wheel_[lr]_(\d+|front|back|drive|idler|top_\d+)$/i;

function classifyRigNodes(skel) {
  const res = { turret: [], gun: [], wheel: [] };
  if (!skel) return res;
  const hasAncestorMatch = (idx, re) => {
    let cur = skel.nodes[idx].parent;
    let steps = 0;
    while (cur >= 0 && cur < skel.nodes.length && steps < 64) {
      if (re.test(skel.nodes[cur].name.toLowerCase())) return true;
      const nxt = skel.nodes[cur].parent;
      if (nxt === cur) break;
      cur = nxt;
      steps++;
    }
    return false;
  };
  for (const n of skel.nodes) {
    const low = n.name.toLowerCase();
    if (TURRET_RE.test(low)) {
      if (!hasAncestorMatch(n.idx, TURRET_RE)) res.turret.push(n.idx);
    } else if (GUN_RE.test(low)) {
      if (!hasAncestorMatch(n.idx, GUN_RE)) res.gun.push(n.idx);
    } else if (WHEEL_RE.test(low)) {
      const pname = (n.parent >= 0 && n.parent < skel.nodes.length) ? skel.nodes[n.parent].name.toLowerCase() : '';
      if (!WHEEL_RE.test(pname)) res.wheel.push(n.idx);
    }
  }
  if (!res.turret.length) {
    for (const n of skel.nodes) {
      const low = n.name.toLowerCase();
      if (TURRET_FALLBACK_RE.test(low) && !hasAncestorMatch(n.idx, TURRET_FALLBACK_RE)) {
        res.turret.push(n.idx);
      }
    }
  }
  return res;
}

function isDescendantOf(skel, nodeIdx, nameSet) {
  if (!skel || nodeIdx < 0) return false;
  let cur = nodeIdx, steps = 0;
  while (cur >= 0 && cur < skel.nodes.length && steps < 64) {
    const n = skel.nodes[cur];
    if (nameSet.has(n.name)) return true;
    if (n.parent < 0 || n.parent === cur) break;
    cur = n.parent;
    steps++;
  }
  return false;
}

function classifyPartCategory(name, inTurret) {
  const low = name.toLowerCase();
  if (low.includes('track')) return 'track';
  if (low.includes('wheel') || low.includes('roller') || low.includes('tire')) return 'wheel';
  if (/pylon|lau_|bru_|ter_|mer_|aero_|launcher|gunpod|drop_tank|ptb|litening|lantirn|adater|adapter|bomb|missile|rocket|_pod\b/i.test(low)) return 'weapon';
  if (low.includes('gun') || low.includes('barrel') || low.includes('mg_') || low.includes('cannon') || low.includes('mantlet')) return 'gun';
  if (low.includes('optic') || low.includes('sight') || low.includes('lantern') || low.includes('lamp') || low.includes('glass')) return 'optic';
  if (low.includes('turret') || inTurret) return 'turret';
  if (low.includes('decor') || low.includes('antenna') || low.includes('cable') || low.includes('tool')) return 'decor';
  return 'hull';
}

// =============================================================================
// ShaderMesh & MatVData
// =============================================================================

function parseShaderMesh(r) {
  r.u32(); // ofs
  let cnt = r.u32();
  r.seek(8, 1);
  const stageEnd = [];
  for (let i = 0; i < 8; i++) stageEnd.push(r.u16());
  const maxMatPass = r.i32();
  r.u32(); // resv
  if (maxMatPass >= 0 && stageEnd[2] !== 0) cnt += stageEnd[2];

  const elems = [];
  for (let i = 0; i < cnt; i++) {
    r.u64(); // shPtr
    const mat = r.u64();
    const vdata = r.u64();
    const vdOrderIndex = r.u32();
    const startV = r.u32();
    const numV = r.u32();
    const startI = r.u32();
    const numFace = r.u32();
    const baseVertex = r.u32();
    elems.push({ mat, vdata, vdOrderIndex, startV, numV, startI, numFace, baseVertex });
  }
  return elems;
}

// "fmt:stride" -> [posOfs, isShortPos, uvOfs, uvKind]
const VERTEX_LAYOUT = {
  '1:12': [0, false, -1, 'none'],
  '2:12': [0, true, 8, 'short'],
  '2:16': [0, false, 12, 'short'],
  '3:16': [0, true, 12, 'short'],
  '3:20': [0, false, 16, 'short'],
  '3:24': [0, false, 16, 'float'],
  '4:20': [4, true, 16, 'short'],
  '4:28': [0, false, 16, 'float'],
  '5:24': [4, true, 16, 'short'],
  '5:28': [0, false, 24, 'short'],
  '5:36': [0, false, 16, 'float'],
  '6:32': [0, false, 16, 'short'],
  '13:16': [0, true, 12, 'short'],
  '15:24': [8, true, 20, 'short'],
  '15:28': [0, false, 20, 'short'],
  '15:32': [0, false, -1, 'none'],
  '16:28': [12, true, 24, 'short'],
  '16:32': [4, false, 20, 'short'],
  '16:36': [0, false, 26, 'short'],
  '17:32': [8, true, -1, 'none'],
  '17:36': [0, false, 20, 'short'],
  '25:24': [0, true, 12, 'short'],
  '25:28': [0, false, 16, 'short'],
  '25:32': [0, false, 16, 'float'],
  '26:32': [4, false, 20, 'short'],
  '27:36': [0, false, 16, 'short'],
};

function decodePackedIndices(bytes) {
  const size = bytes.byteLength;
  let offset = 0, buf0 = 0, buf1 = 0;
  const out = [];
  const tri = [0, 0, 0];

  while (offset < size) {
    let ok = true;
    for (let k = 0; k < 3; k++) {
      if (offset >= size) { ok = false; break; }
      let v = bytes[offset++];
      let decoded = v;
      if (v >= 0x80) {
        decoded = v & 0x7f;
        let shift = 7;
        for (let s = 0; s < 4; s++) {
          if (offset >= size) break;
          const b = bytes[offset++];
          decoded |= (b & 0x7f) << shift;
          shift += 7;
          if (b < 0x80) break;
        }
      }
      const cur = decoded & 1;
      const d = (decoded >>> 2) ^ ((decoded & 2) ? -1 : 0);
      if (cur === 0) { buf0 += d; tri[k] = buf0; }
      else { buf1 += d; tri[k] = buf1; }
    }
    if (!ok) break;
    out.push(tri[0], tri[1], tri[2]);
  }
  return new Uint32Array(out);
}

class MatVData {
  constructor(reader, flag = MVD_NORMAL) {
    this.reader = reader;
    this.flag = flag;
    this.gvHeaders = [];
    this.vdStartOfs = 0;
    this._cache = new Map();
    this._parseHeader();
  }
  _parseHeader() {
    const r = this.reader;
    r.seek(0, 0);
    r.u32(); r.u32(); r.seek(8, 1);
    const gvdOfs = r.u32();
    const gvdCnt = r.u32();
    r.seek(gvdOfs, 0);
    for (let i = 0; i < gvdCnt; i++) {
      const b = r.readBlock(0x20);
      const vCnt = b.u32();
      const vStride = b.u8();
      const iPackedSz = b.u24();
      const iSz = b.u32();
      const flags = b.u16();
      const bf14 = b.u16();
      const iCnt = b.u32();
      const storageFormat = b.u32() + this.flag * 10;
      const vertexBlockSz = vCnt * vStride;
      const fullSz = vertexBlockSz + (iPackedSz === 0 ? iSz : iPackedSz);
      this.gvHeaders.push({ idx: i, vCnt, vStride, iPackedSz, iSz, flags, bf14, iCnt, storageFormat, vertexBlockSz, fullSz });
    }
    this.vdStartOfs = gvdOfs + gvdCnt * 0x20;
  }
  getVertexData(idx) {
    if (this._cache.has(idx)) return this._cache.get(idx);
    const gv = this.gvHeaders[idx];
    let ofs = this.vdStartOfs;
    for (let i = 0; i < idx; i++) ofs += this.gvHeaders[i].fullSz;

    const vBytes = this.reader.u8arr.subarray(ofs, ofs + gv.vertexBlockSz);
    const iBytes = this.reader.u8arr.subarray(ofs + gv.vertexBlockSz, ofs + gv.fullSz);
    const vdv = new DataView(vBytes.buffer, vBytes.byteOffset, vBytes.byteLength);

    const keyStr = `${gv.storageFormat}:${gv.vStride}`;
    const layout = VERTEX_LAYOUT[keyStr] || [0, gv.vStride <= 16 && (gv.storageFormat === 2 || gv.storageFormat === 3 || gv.storageFormat === 13), -1, 'none'];
    const [posOfs, isShort, uvOfs, uvKind] = layout;

    const verts = new Float32Array(gv.vCnt * 3);
    const uvs = new Float32Array(gv.vCnt * 2);
    const stride = gv.vStride;

    for (let i = 0; i < gv.vCnt; i++) {
      const base = i * stride;
      if (isShort) {
        verts[i * 3] = vdv.getInt16(base + posOfs, true) / 32768.0;
        verts[i * 3 + 1] = vdv.getInt16(base + posOfs + 2, true) / 32768.0;
        verts[i * 3 + 2] = vdv.getInt16(base + posOfs + 4, true) / 32768.0;
      } else {
        verts[i * 3] = vdv.getFloat32(base + posOfs, true);
        verts[i * 3 + 1] = vdv.getFloat32(base + posOfs + 4, true);
        verts[i * 3 + 2] = vdv.getFloat32(base + posOfs + 8, true);
      }
      if (uvKind === 'short' && uvOfs >= 0 && uvOfs + 4 <= stride) {
        uvs[i * 2] = vdv.getInt16(base + uvOfs, true) / 4096.0;
        uvs[i * 2 + 1] = vdv.getInt16(base + uvOfs + 2, true) / 4096.0;
      } else if (uvKind === 'float' && uvOfs >= 0 && uvOfs + 8 <= stride) {
        uvs[i * 2] = vdv.getFloat32(base + uvOfs, true);
        uvs[i * 2 + 1] = vdv.getFloat32(base + uvOfs + 4, true);
      }
    }

    let faces;
    if (gv.iPackedSz === 0) {
      const faceCnt = Math.floor(gv.iSz / 6);
      const idv = new DataView(iBytes.buffer, iBytes.byteOffset, iBytes.byteLength);
      faces = new Uint32Array(faceCnt * 3);
      for (let f = 0; f < faceCnt; f++) {
        faces[f * 3] = idv.getUint16(f * 6, true);
        faces[f * 3 + 1] = idv.getUint16(f * 6 + 2, true);
        faces[f * 3 + 2] = idv.getUint16(f * 6 + 4, true);
      }
    } else {
      const encodedSz = Math.max(0, gv.iPackedSz - 5);
      faces = decodePackedIndices(iBytes.subarray(1, 1 + encodedSz));
    }

    const res = { verts, uvs, faces, vdv, stride, keyStr, posOfs, isShort, uvOfs, uvKind };
    this._cache.set(idx, res);
    return res;
  }
}

// =============================================================================
// GRP2 + DynModel Top-Level Parser
// =============================================================================

function invertMat4ColMajor(m) {
  const out = new Float32Array(16);
  const a00 = m[0], a01 = m[1], a02 = m[2], a03 = m[3];
  const a10 = m[4], a11 = m[5], a12 = m[6], a13 = m[7];
  const a20 = m[8], a21 = m[9], a22 = m[10], a23 = m[11];
  const a30 = m[12], a31 = m[13], a32 = m[14], a33 = m[15];
  const b00 = a00 * a11 - a01 * a10, b01 = a00 * a12 - a02 * a10, b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11, b04 = a01 * a13 - a03 * a11, b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30, b07 = a20 * a32 - a22 * a30, b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31, b10 = a21 * a33 - a23 * a31, b11 = a22 * a33 - a23 * a32;
  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (Math.abs(det) < 1e-8) return null;
  det = 1.0 / det;
  out[0] = (a11 * b11 - a12 * b10 + a13 * b09) * det;
  out[1] = (a02 * b10 - a01 * b11 - a03 * b09) * det;
  out[2] = (a31 * b05 - a32 * b04 + a33 * b03) * det;
  out[3] = (a22 * b04 - a21 * b05 - a23 * b03) * det;
  out[4] = (a12 * b08 - a10 * b11 - a13 * b07) * det;
  out[5] = (a00 * b11 - a02 * b08 + a03 * b07) * det;
  out[6] = (a32 * b02 - a30 * b05 - a33 * b01) * det;
  out[7] = (a20 * b05 - a22 * b02 + a23 * b01) * det;
  out[8] = (a10 * b10 - a11 * b08 + a13 * b06) * det;
  out[9] = (a01 * b08 - a00 * b10 - a03 * b06) * det;
  out[10] = (a30 * b04 - a31 * b02 + a33 * b00) * det;
  out[11] = (a21 * b02 - a20 * b04 - a23 * b00) * det;
  out[12] = (a11 * b07 - a10 * b09 - a12 * b06) * det;
  out[13] = (a00 * b09 - a01 * b07 + a02 * b06) * det;
  out[14] = (a31 * b01 - a30 * b03 - a32 * b00) * det;
  out[15] = (a20 * b03 - a21 * b01 + a22 * b00) * det;
  return out;
}

function transformPointColMajor(m, x, y, z) {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}

export async function parseDagorGrpBuffer(arrayBuffer, filename, desiredVariant = '', lodIndex = 0) {
  const bytes = new Uint8Array(arrayBuffer);
  const r = new BinReader(bytes);
  const magic = textDecoder.decode(r.read(4));
  if (magic !== 'GRP2') throw new Error(`Keine gültige GRP2-Datei (Header: ${magic})`);

  r.u32(); r.u32(); r.u32();
  const nameTblOfs = r.u32();
  const nameCnt = r.u32();
  r.seek(8, 1);
  const resTblOfs = r.u32();
  const resCnt = r.u32();

  const names = [];
  r.seek(nameTblOfs, 0);
  const nameOffsets = [];
  for (let i = 0; i < nameCnt; i++) nameOffsets.push(r.u32());
  for (const nofs of nameOffsets) names.push(r.readCStrAt(nofs));

  const rawEntries = [];
  r.seek(resTblOfs, 0);
  for (let i = 0; i < resCnt; i++) {
    const classId = r.u32();
    const offset = r.u32();
    const resId = r.u32();
    rawEntries.push({ name: resId < names.length ? names[resId] : `res_${resId}`, classId, offset, resId });
  }

  const sortedOfs = Array.from(new Set([...rawEntries.map((e) => e.offset), bytes.byteLength])).sort((a, b) => a - b);
  const nextOfs = new Map();
  for (let i = 0; i < sortedOfs.length - 1; i++) nextOfs.set(sortedOfs[i], sortedOfs[i + 1]);

  const byName = new Map();
  const dynEntries = [];
  for (const e of rawEntries) {
    e.size = (nextOfs.get(e.offset) ?? bytes.byteLength) - e.offset;
    byName.set(e.name, e);
    if (e.classId === CLASS_DYN_MODEL) dynEntries.push(e);
  }

  if (!dynEntries.length) throw new Error('Kein 3D-DynModel in diesem GRP-Archiv gefunden.');

  let target = dynEntries.find((e) => e.name === desiredVariant);
  if (!target) {
    target = dynEntries.find((e) => !e.name.endsWith('_dmg') && !e.name.endsWith('_xray')) || dynEntries[0];
  }

  let skel = null;
  const skelEntry = byName.get(`${target.name}_skeleton`);
  if (skelEntry && skelEntry.classId === CLASS_GEOM_NODE_TREE) {
    skel = parseGeomNodeTree(bytes.subarray(skelEntry.offset, skelEntry.offset + skelEntry.size));
  }

  // Parse DynModel
  const mr = new BinReader(bytes.subarray(target.offset, target.offset + target.size));
  mr.u32(); // lodHdrInfo
  const texCnt = mr.u32();
  const matCnt = mr.u32();
  const vdataNum = mr.u32();
  const num = mr.u32();
  const mvdHdrSz = num & 0x3fffffff;
  const mvdHdrFlag = num !== mvdHdrSz;

  if (!(texCnt === 0xffffffff && matCnt === 0xffffffff)) {
    const texMapSz = mr.u32();
    mr.seek(texMapSz, 1);
  }

  let mvd = null;
  if (vdataNum === 0) mr.seek(0x20, 1);
  else if (!mvdHdrFlag) mr.seek(0x10, 1);
  else mvd = new MatVData(await decompressDagorBlock(mr), MVD_NORMAL);

  const blockSz = mr.u32();
  const md = mr.readBlock(blockSz - 4);
  const lodCount = md.u32();
  md.seek(8 + 24, 1);
  let bpC254 = [0, 0, 0, 0];
  let bpC255 = [1, 1, 1, 1];
  if (blockSz > 0x28) {
    bpC254 = [md.f32(), md.f32(), md.f32(), md.f32()];
    bpC255 = [md.f32(), md.f32(), md.f32(), md.f32()];
  }

  const occ = [];
  for (let i = 0; i < lodCount; i++) {
    const occSz = mr.u64();
    const occDist = mr.f32();
    mr.seek(4, 1);
    occ.push([occSz, occDist]);
  }

  // Scene nodes
  const snBlock = mr.readBlock(mr.u32());
  const indicesOfs = snBlock.u32();
  const nameCntSn = snBlock.u32();
  snBlock.seek(8, 1);
  snBlock.u32(); // skinNodesOfs
  const skinNodeCnt = snBlock.u32();
  snBlock.seek(8, 1);

  const nameMapData = snBlock.read(indicesOfs - 0x20);
  const nodeNames = [];
  if (nameCntSn > 0) {
    let prev = snBlock.u64() - 0x20;
    for (let i = 0; i < nameCntSn; i++) {
      const nxt = i + 1 === nameCntSn ? nameMapData.byteLength : snBlock.u64() - 0x20;
      let end = prev;
      while (end < nxt && nameMapData[end] !== 0) end++;
      nodeNames.push(textDecoder.decode(nameMapData.subarray(prev, end)));
      prev = nxt;
    }
  }
  const skinNodes = new Map();
  for (let i = 0; i < skinNodeCnt; i++) skinNodes.set(snBlock.u16(), i);

  // LODs
  const lods = [];
  for (let l = 0; l < lodCount; l++) {
    const ofs = mr.tell();
    mr.u32(); // hdrSz
    const rigidCnt = mr.u32();
    mr.seek(8, 1);
    mr.u32(); // skinOfs
    const skinCnt = mr.u32();
    mr.seek(8, 1);

    const rigids = [];
    for (let j = 0; j < rigidCnt; j++) {
      const rb = mr.readBlock(0x20);
      rb.u64(); rb.seek(16, 1);
      rigids.push(rb.u32());
      rb.u32();
    }
    mr.seek(occ[l][0] - (mr.tell() - ofs), 1);
    const shaderMeshes = [];
    for (let j = 0; j < rigidCnt; j++) shaderMeshes.push(parseShaderMesh(mr));
    lods.push({ rigids, skinCnt, shaderMeshes });
  }

  // SkinnedMeshResource (tracks, antennas)
  let skinnedMvd = null;
  const skinnedLods = [];
  if (mr.tell() + 4 < mr.size) {
    const smCnt = mr.u32();
    if (smCnt === 1) {
      const smBlock = mr.readBlock(mr.u32());
      smBlock.u64(); smBlock.u32(); smBlock.u32(); smBlock.u32(); smBlock.u32();
      skinnedMvd = new MatVData(await decompressDagorBlock(smBlock), mvdHdrFlag ? MVD_SKINNED : MVD_SKINNED_FLAG);
      const rest = smBlock.read();
      if (rest.byteLength > 0) {
        try {
          const skins = new BinReader(fflate.unzlibSync(rest));
          for (const lod of lods) {
            const sNodes = [];
            for (let i = 0; i < lod.skinCnt; i++) sNodes.push(skins.u32());
            const sizes = [];
            for (let i = 0; i < lod.skinCnt; i++) sizes.push(skins.u64() & 0xbfffffff);
            const meshes = [];
            for (const sz of sizes) {
              const mb = skins.readBlock(sz);
              mb.seek(56, 0);
              meshes.push(parseShaderMesh(mb));
            }
            skinnedLods.push({ skinNodes: sNodes, meshes });
          }
        } catch (_) { /* ignore */ }
      }
    }
  }

  const useLod = lodIndex >= 0 && lodIndex < lodCount ? lodIndex : 0;
  const rigNodes = classifyRigNodes(skel);
  const turretNameSet = new Set(skel ? rigNodes.turret.map((id) => skel.nodes[id].name) : []);
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

  function extractElems(targetMvd, elems) {
    const vertChunks = [], uvChunks = [], faceChunks = [];
    let vertOffset = 0;
    for (const elem of elems) {
      if (elem.numFace === 0 || elem.vdata >= targetMvd.gvHeaders.length) continue;
      const vd = targetMvd.getVertexData(elem.vdata);
      const { verts, uvs, faces, vdv, stride, keyStr, posOfs, isShort, uvOfs, uvKind } = vd;
      const totalFaces = Math.floor(faces.length / 3);
      const startF = Math.floor(elem.startI / 3);
      const endF = Math.min(startF + elem.numFace, totalFaces);
      if (startF >= endF) continue;

      const maxV = Math.floor(verts.length / 3);

      // Per-elem SHORT4N consensus check (eliminates tangent spikes on ships & fixes camo nets/ammo)
      let altPos = posOfs;
      let altUv = uvOfs;
      if (isShort && stride >= 8) {
        const sampleVs = [];
        const stepF = Math.max(1, Math.floor((endF - startF) / 64));
        for (let f = startF; f < endF && sampleVs.length < 64; f += stepF) {
          const vi = faces[f * 3] + elem.baseVertex;
          if (vi < maxV) sampleVs.push(vi);
        }
        if (sampleVs.length > 0) {
          const ratioAt = (cand) => {
            if (cand + 8 > stride) return 0;
            let hits = 0;
            for (const vi of sampleVs) {
              if (vdv.getInt16(vi * stride + cand + 6, true) === 32767) hits++;
            }
            return hits / sampleVs.length;
          };
          let bestR = ratioAt(posOfs);
          if (bestR < 0.95) {
            for (const cand of [0, 4, 8, 12, 16]) {
              if (cand === posOfs) continue;
              const r = ratioAt(cand);
              if (r > bestR + 0.15 && r >= 0.85) { bestR = r; altPos = cand; }
            }
            if (altPos !== posOfs) {
              if (keyStr === '5:24' && altPos === 8) altUv = 4;
              else if (keyStr === '5:24' && altPos === 4) altUv = 16;
              else if (keyStr === '15:24' && altPos === 0) altUv = 12;
              else if (keyStr === '15:24' && altPos === 8) altUv = 20;
            }
          }
        }
      }
      const useAlt = altPos !== posOfs;

      const remap = new Map();
      const localVerts = [];
      const localUvs = [];
      const localFaces = [];
      let nextIdx = 0;

      for (let f = startF; f < endF; f++) {
        const i0 = faces[f * 3] + elem.baseVertex;
        const i1 = faces[f * 3 + 1] + elem.baseVertex;
        const i2 = faces[f * 3 + 2] + elem.baseVertex;
        if (i0 >= maxV || i1 >= maxV || i2 >= maxV) continue;

        for (const vi of [i0, i1, i2]) {
          let ni = remap.get(vi);
          if (ni === undefined) {
            ni = nextIdx++;
            remap.set(vi, ni);
            if (useAlt) {
              const base = vi * stride;
              const vx = vdv.getInt16(base + altPos, true) / 32768.0;
              const vy = vdv.getInt16(base + altPos + 2, true) / 32768.0;
              const vz = vdv.getInt16(base + altPos + 4, true) / 32768.0;
              localVerts.push(vx * bpC255[0] + bpC254[0], vy * bpC255[1] + bpC254[1], -(vz * bpC255[2] + bpC254[2]));
              if (uvKind === 'short' && altUv >= 0 && altUv + 4 <= stride) {
                localUvs.push(vdv.getInt16(base + altUv, true) / 4096.0, vdv.getInt16(base + altUv + 2, true) / 4096.0);
              } else {
                localUvs.push(uvs[vi * 2], uvs[vi * 2 + 1]);
              }
            } else {
              localVerts.push(
                verts[vi * 3] * bpC255[0] + bpC254[0],
                verts[vi * 3 + 1] * bpC255[1] + bpC254[1],
                -(verts[vi * 3 + 2] * bpC255[2] + bpC254[2])
              );
              localUvs.push(uvs[vi * 2], uvs[vi * 2 + 1]);
            }
          }
          localFaces.push(ni + vertOffset);
        }
      }
      if (localFaces.length > 0) {
        vertChunks.push(new Float32Array(localVerts));
        uvChunks.push(new Float32Array(localUvs));
        faceChunks.push(new Uint32Array(localFaces));
        vertOffset += nextIdx;
      }
    }
    if (!vertChunks.length) return { verts: new Float32Array(0), uvs: new Float32Array(0), faces: new Uint32Array(0) };
    const totalV = vertChunks.reduce((a, c) => a + c.length, 0);
    const totalU = uvChunks.reduce((a, c) => a + c.length, 0);
    const totalF = faceChunks.reduce((a, c) => a + c.length, 0);
    const outV = new Float32Array(totalV), outU = new Float32Array(totalU), outF = new Uint32Array(totalF);
    let pv = 0, pu = 0, pf = 0;
    for (const c of vertChunks) { outV.set(c, pv); pv += c.length; }
    for (const c of uvChunks) { outU.set(c, pu); pu += c.length; }
    for (const c of faceChunks) { outF.set(c, pf); pf += c.length; }
    return { verts: outV, uvs: outU, faces: outF };
  }

  const parts = [];
  let totalVerts = 0, totalTris = 0;
  const bmin = [Infinity, Infinity, Infinity], bmax = [-Infinity, -Infinity, -Infinity];

  function accumBbox(verts, wtm) {
    for (let i = 0; i < verts.length; i += 3) {
      const [wx, wy, wz] = transformPointColMajor(wtm, verts[i], verts[i + 1], verts[i + 2]);
      if (wx < bmin[0]) bmin[0] = wx; if (wx > bmax[0]) bmax[0] = wx;
      if (wy < bmin[1]) bmin[1] = wy; if (wy > bmax[1]) bmax[1] = wy;
      if (wz < bmin[2]) bmin[2] = wz; if (wz > bmax[2]) bmax[2] = wz;
    }
  }

  if (mvd && useLod < lods.length) {
    const lod = lods[useLod];
    for (let i = 0; i < lod.rigids.length; i++) {
      const nid = lod.rigids[i];
      const nameIdx = skinNodes.get(nid);
      const name = nameIdx !== undefined && nameIdx < nodeNames.length ? nodeNames[nameIdx] : `node_${nid}`;
      const { verts, uvs, faces } = extractElems(mvd, lod.shaderMeshes[i]);
      if (!faces.length) continue;

      let nodeIdx = -1, wtm = identity, inTurret = false;
      if (skel && skel.byName.has(name)) {
        const sn = skel.byName.get(name);
        nodeIdx = sn.idx;
        wtm = sn.wtm;
        inTurret = isDescendantOf(skel, nodeIdx, turretNameSet);
      }
      accumBbox(verts, wtm);
      const vc = verts.length / 3, tc = faces.length / 3;
      totalVerts += vc; totalTris += tc;
      parts.push({ name, verts, uvs, faces, vertCount: vc, triCount: tc, node_idx: nodeIdx, skinned: false, category: classifyPartCategory(name, inTurret), in_turret: inTurret, wtm });
    }
  }

  if (skinnedMvd && useLod < skinnedLods.length) {
    const slod = skinnedLods[useLod];
    for (let i = 0; i < slod.skinNodes.length; i++) {
      const nid = slod.skinNodes[i];
      const nameIdx = skinNodes.get(nid);
      const name = nameIdx !== undefined && nameIdx < nodeNames.length ? nodeNames[nameIdx] : `skin_${nid}`;
      const { verts, uvs, faces } = extractElems(skinnedMvd, slod.meshes[i]);
      if (!faces.length) continue;
      let inTurret = false;
      let attachNode = null;
      if (skel && skel.byName.has(name)) {
        const sn = skel.byName.get(name);
        inTurret = isDescendantOf(skel, sn.idx, turretNameSet);
        if (inTurret || /gun|turret/i.test(name)) attachNode = sn;
      }
      const cat = classifyPartCategory(name, inTurret);
      let partWtm = identity, partNodeIdx = -1, isSkinned = true;
      if (attachNode && cat !== 'track') {
        const inv = invertMat4ColMajor(attachNode.wtm);
        if (inv) {
          for (let k = 0; k < verts.length; k += 3) {
            const [lx, ly, lz] = transformPointColMajor(inv, verts[k], verts[k + 1], verts[k + 2]);
            verts[k] = lx; verts[k + 1] = ly; verts[k + 2] = lz;
          }
          partWtm = attachNode.wtm;
          partNodeIdx = attachNode.idx;
          isSkinned = false;
        }
      }
      accumBbox(verts, partWtm);
      const vc = verts.length / 3, tc = faces.length / 3;
      totalVerts += vc; totalTris += tc;
      parts.push({ name, verts, uvs, faces, vertCount: vc, triCount: tc, node_idx: partNodeIdx, skinned: isSkinned, category: cat, in_turret: inTurret, wtm: partWtm });
    }
  }

  if (!Number.isFinite(bmin[0])) { bmin.fill(0); bmax.fill(0); }

  return {
    name: target.name,
    file: filename,
    variants: dynEntries.map((e) => e.name),
    active_variant: target.name,
    lod_count: lodCount,
    lod_index: useLod,
    bbox_min: bmin,
    bbox_max: bmax,
    total_verts: totalVerts,
    total_tris: totalTris,
    skeleton: skel ? skel.nodes.map((n) => ({ idx: n.idx, name: n.name, parent: n.parent, tm: n.tm })) : [],
    rig_nodes: rigNodes,
    parts,
  };
}
