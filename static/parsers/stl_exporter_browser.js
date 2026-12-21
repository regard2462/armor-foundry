/**
 * 100% Client-Side Binary STL, OBJ, Split Turret+Hull ZIP, and 6-Part Bausatz ZIP Exporter.
 * Runs directly inside the browser (including GitHub Pages!) with zero backend required.
 */

import * as THREE from 'three';
import * as fflate from 'fflate';

const VERTEX_STEP = [0.8191725134, 0.6710436067, 0.5497004779];
const LEFT_RE = /(_l(_\d+|$)|_l_0|_l_drive|_l_back|_l_front|_l_idler|track_l)/i;
const RIGHT_RE = /(_r(_\d+|$)|_r_0|_r_drive|_r_back|_r_front|_r_idler|track_r)/i;
const ACCESSORY_RE = /(hatch|decor|mg_|antenna|lantern|lamp|optic|sight|smoke|grenade|cable|tool|box|bag|barrel_a|water|spare|flag)/i;
const MAIN_GUN_RE = /(bone_gun|gun_barrel|gun_mask|mantlet|cannon|barrel_\d|gun_\d)/i;

function classifyKitGroup(name, entry, verts) {
  const low = name.toLowerCase();
  if (entry.category === 'track' || entry.category === 'wheel' || low.includes('suspension') || low.includes('track') || low.includes('wheel')) {
    if (LEFT_RE.test(low)) return 'laufwerk_links';
    if (RIGHT_RE.test(low)) return 'laufwerk_rechts';
    let zSum = 0, cnt = 0;
    for (let i = 2; i < verts.length; i += 3) { zSum += verts[i]; cnt++; }
    // Right-handed scene with X forward: -Z is left, +Z is right
    return (!cnt || zSum / cnt <= 0) ? 'laufwerk_links' : 'laufwerk_rechts';
  }
  if ((ACCESSORY_RE.test(low) || entry.category === 'decor' || entry.category === 'optic') && !MAIN_GUN_RE.test(low)) {
    return 'zubehoer';
  }
  if (entry.category === 'gun' || MAIN_GUN_RE.test(low)) return 'kanone';
  if (entry.inTurret || entry.category === 'turret' || low.includes('turret')) return 'turm';
  return 'wanne';
}

function extractWorldTriangles(partEntries, hiddenParts, filterFn = null) {
  const groups = [];
  const vA = new THREE.Vector3();
  const vB = new THREE.Vector3();
  const vC = new THREE.Vector3();

  for (const [name, entry] of partEntries.entries()) {
    if (hiddenParts.has(name)) continue;
    if (filterFn && !filterFn(entry)) continue;

    const mesh = entry.mesh;
    const geom = mesh.geometry;
    const pos = geom.getAttribute('position');
    if (!pos || pos.count === 0) continue;

    mesh.updateWorldMatrix(true, false); // parents too: the pose may have changed since the last frame
    const mat = mesh.matrixWorld;
    const idx = geom.getIndex();
    const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
    if (triCount === 0) continue;

    const verts = new Float32Array(triCount * 9);
    let out = 0;
    for (let t = 0; t < triCount; t++) {
      const i0 = idx ? idx.getX(t * 3) : t * 3;
      const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;

      vA.fromBufferAttribute(pos, i0).applyMatrix4(mat);
      vB.fromBufferAttribute(pos, i1).applyMatrix4(mat);
      vC.fromBufferAttribute(pos, i2).applyMatrix4(mat);

      verts[out++] = vA.x; verts[out++] = vA.y; verts[out++] = vA.z;
      verts[out++] = vB.x; verts[out++] = vB.y; verts[out++] = vB.z;
      verts[out++] = vC.x; verts[out++] = vC.y; verts[out++] = vC.z;
    }
    groups.push({ name, entry, verts, triCount });
  }
  return groups;
}

function computeBounds(groups) {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const g of groups) {
    const v = g.verts;
    for (let i = 0; i < v.length; i += 3) {
      const x = v[i], y = v[i + 1], z = v[i + 2];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

/**
 * The kit layout (flat running gear, tilted barrel) expects X forward, as in .grp files.
 * Other formats often drive along Z: turn those, using the gun to tell front from back.
 */
function turnToXForward(groups) {
  const b = computeBounds(groups);
  if (b.maxZ - b.minZ <= (b.maxX - b.minX) * 1.05) return;
  const guns = groups.filter((g) => g.entry.category === 'gun' || MAIN_GUN_RE.test(g.name));
  let dir = 1;
  if (guns.length) {
    const gb = computeBounds(guns);
    if (gb.minZ + gb.maxZ < b.minZ + b.maxZ) dir = -1;
  }
  for (const g of groups) {
    const v = g.verts;
    for (let i = 0; i < v.length; i += 3) {
      const x = v[i], z = v[i + 2];
      v[i] = z * dir; v[i + 2] = -x * dir;
    }
  }
}

/**
 * Weld seams, orient every connected shell outward and, when thicknessMm > 0,
 * give open single-sided shells a real wall thickness (closed shells stay as they are).
 * Input and output are triangle soups (9 floats per triangle).
 */
export function preparePrintMesh(soup, thicknessMm = 0, seed = 0) {
  const triCount = Math.floor(soup.length / 9);
  if (!triCount) return soup;

  // 1. Weld vertices on a 0.001 mm grid
  const keyOf = new Map();
  const vx = [];
  const tri = new Int32Array(triCount * 3);
  for (let i = 0; i < triCount * 3; i++) {
    const x = soup[i * 3], y = soup[i * 3 + 1], z = soup[i * 3 + 2];
    const k = `${Math.round(x * 1000)},${Math.round(y * 1000)},${Math.round(z * 1000)}`;
    let id = keyOf.get(k);
    if (id === undefined) { id = vx.length / 3; keyOf.set(k, id); vx.push(x, y, z); }
    tri[i] = id;
  }
  const nW = vx.length / 3;
  const faces = [];
  const seen = new Set();
  for (let t = 0; t < triCount; t++) {
    const a = tri[t * 3], b = tri[t * 3 + 1], c = tri[t * 3 + 2];
    if (a === b || b === c || a === c) continue;
    // Double-sided sheets come as the same triangle twice: keep one copy
    const s = [a, b, c].sort((p, q) => p - q).join(',');
    if (seen.has(s)) continue;
    seen.add(s);
    faces.push(a, b, c);
  }
  const nF = faces.length / 3;
  if (!nF) return new Float32Array(0);

  // 2. Shells: faces joined by a shared edge (exactly two faces). Bodies that merely touch in a
  // corner or along an edge stay separate, otherwise one of them could end up inside out.
  // `turned` tells whether a face has the opposite winding of its parent: some models mix both
  // within one body, which slicers show as holes.
  const parent = new Int32Array(nF);
  const turned = new Uint8Array(nF);
  for (let i = 0; i < nF; i++) parent[i] = i;
  const find = (i) => {
    let root = i, flip = 0;
    while (parent[root] !== root) { flip ^= turned[root]; root = parent[root]; }
    while (parent[i] !== root && i !== root) {
      const next = parent[i], own = turned[i];
      parent[i] = root; turned[i] = flip;
      flip ^= own; i = next;
    }
    return root;
  };
  const edgeFaces = new Map(); // edge -> [first face, last face, count, both in the same direction, all but the first]
  for (let f = 0; f < nF; f++) {
    for (let k = 0; k < 3; k++) {
      const a = faces[f * 3 + k], b = faces[f * 3 + (k + 1) % 3];
      const key = a < b ? a * nW + b : b * nW + a;
      const e = edgeFaces.get(key);
      if (!e) edgeFaces.set(key, [f, -1, 1, a < b, []]);
      else { e[2]++; e[1] = f; e[4].push(f); e[3] = e[3] === a < b; }
    }
  }
  for (const [f0, f1, n, sameDir] of edgeFaces.values()) {
    if (n !== 2) continue;
    const r0 = find(f0), r1 = find(f1);
    if (r0 === r1) continue;
    const flip0 = r0 === f0 ? 0 : turned[f0], flip1 = r1 === f1 ? 0 : turned[f1];
    parent[r1] = r0;
    turned[r1] = flip0 ^ flip1 ^ (sameDir ? 1 : 0); // neighbours must run along the edge in opposite directions
  }
  for (let f = 0; f < nF; f++) {
    if (find(f) !== f && turned[f]) { const t = faces[f * 3 + 1]; faces[f * 3 + 1] = faces[f * 3 + 2]; faces[f * 3 + 2] = t; }
  }
  // Join the corners of neighbouring faces to vertices again, but only within a shell and only
  // between two faces with matching direction. Every edge then has at most two faces.
  const corner = new Int32Array(nF * 3);
  for (let i = 0; i < corner.length; i++) corner[i] = i;
  const root = (i) => { while (corner[i] !== i) { corner[i] = corner[corner[i]]; i = corner[i]; } return i; };
  const joinCorners = (a, b) => { const x = root(a), y = root(b); if (x !== y) corner[y] = x; };
  const edgeStart = (f, a, b) => { // corner of f where its edge a-b starts
    for (let k = 0; k < 3; k++) {
      const p = faces[f * 3 + k], q = faces[f * 3 + (k + 1) % 3];
      if ((p === a && q === b) || (p === b && q === a)) return k;
    }
    return -1;
  };
  const joinFaces = (f0, f1, a, b) => {
    const k0 = edgeStart(f0, a, b), k1 = edgeStart(f1, a, b);
    if (faces[f0 * 3 + k0] === faces[f1 * 3 + k1]) return false; // same direction: a twisted sheet
    joinCorners(f0 * 3 + k0, f1 * 3 + (k1 + 1) % 3);
    joinCorners(f0 * 3 + (k0 + 1) % 3, f1 * 3 + k1);
    return true;
  };
  for (const [key, [f0, f1, n, , more]] of edgeFaces) {
    if (n < 2) continue;
    const a = Math.floor(key / nW), b = key % nW;
    if (n === 2) { joinFaces(f0, f1, a, b); continue; }
    const open = [];
    for (const f of [f0, ...more]) {
      const m = open.findIndex((o) => find(o) === find(f) && joinFaces(o, f, a, b));
      if (m >= 0) open.splice(m, 1); else open.push(f);
    }
  }
  const cornerVert = new Map();
  const labels = [];
  const weldedV = vx.slice();
  vx.length = 0;
  for (let i = 0; i < faces.length; i++) {
    const r = root(i), w = faces[i];
    let id = cornerVert.get(r);
    if (id === undefined) {
      id = labels.length;
      cornerVert.set(r, id);
      labels.push(find(Math.floor(i / 3)));
      vx.push(weldedV[w * 3], weldedV[w * 3 + 1], weldedV[w * 3 + 2]);
    }
    faces[i] = id;
  }
  const nV = labels.length;
  const shellIds = new Map();
  const lab = Int32Array.from(labels, (l) => { if (!shellIds.has(l)) shellIds.set(l, shellIds.size); return shellIds.get(l); });

  // 3. Orient each shell outward (signed volume around the shell centroid)
  const cen = new Float64Array(nV * 3), cnt = new Float64Array(nV);
  for (let i = 0; i < nV; i++) { const l = lab[i]; cen[l * 3] += vx[i * 3]; cen[l * 3 + 1] += vx[i * 3 + 1]; cen[l * 3 + 2] += vx[i * 3 + 2]; cnt[l]++; }
  for (let l = 0; l < nV; l++) if (cnt[l]) { cen[l * 3] /= cnt[l]; cen[l * 3 + 1] /= cnt[l]; cen[l * 3 + 2] /= cnt[l]; }
  const vol = new Float64Array(nV);
  for (let f = 0; f < nF; f++) {
    const l = lab[faces[f * 3]];
    const cx = cen[l * 3], cy = cen[l * 3 + 1], cz = cen[l * 3 + 2];
    const a = faces[f * 3] * 3, b = faces[f * 3 + 1] * 3, c = faces[f * 3 + 2] * 3;
    const ax = vx[a] - cx, ay = vx[a + 1] - cy, az = vx[a + 2] - cz;
    const bx = vx[b] - cx, by = vx[b + 1] - cy, bz = vx[b + 2] - cz;
    const qx = vx[c] - cx, qy = vx[c + 1] - cy, qz = vx[c + 2] - cz;
    vol[l] += ax * (by * qz - bz * qy) - ay * (bx * qz - bz * qx) + az * (bx * qy - by * qx);
  }
  for (let f = 0; f < nF; f++) {
    if (vol[lab[faces[f * 3]]] < 0) { const t = faces[f * 3 + 1]; faces[f * 3 + 1] = faces[f * 3 + 2]; faces[f * 3 + 2] = t; }
  }

  const outF = faces.slice();
  const outV = vx.slice();
  if (thicknessMm > 0.05) {
    // 4. Border edges: more faces run along them in one direction than in the other. Besides open
    // borders these are twisted sheets and three faces meeting in one edge.
    const balance = new Map();
    for (let f = 0; f < nF; f++) {
      for (let k = 0; k < 3; k++) {
        const a = faces[f * 3 + k], b = faces[f * 3 + (k + 1) % 3];
        const key = a < b ? a * nV + b : b * nV + a;
        balance.set(key, (balance.get(key) || 0) + (a < b ? 1 : -1));
      }
    }
    const border = [];
    const openShell = new Uint8Array(nV);
    for (const [key, n] of balance) {
      if (!n) continue;
      const lowV = Math.floor(key / nV), highV = key % nV;
      openShell[lab[lowV]] = 1;
      for (let i = Math.abs(n); i > 0; i--) border.push(n > 0 ? lowV : highV, n > 0 ? highV : lowV);
    }
    if (border.length) {
      const vn = new Float64Array(nV * 3);
      const openFaces = [];
      for (let f = 0; f < nF; f++) {
        if (!openShell[lab[faces[f * 3]]]) continue;
        const a = faces[f * 3], b = faces[f * 3 + 1], c = faces[f * 3 + 2];
        openFaces.push(a, b, c);
        const e1x = vx[b * 3] - vx[a * 3], e1y = vx[b * 3 + 1] - vx[a * 3 + 1], e1z = vx[b * 3 + 2] - vx[a * 3 + 2];
        const e2x = vx[c * 3] - vx[a * 3], e2y = vx[c * 3 + 1] - vx[a * 3 + 1], e2z = vx[c * 3 + 2] - vx[a * 3 + 2];
        const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
        for (const v of [a, b, c]) { vn[v * 3] += nx; vn[v * 3 + 1] += ny; vn[v * 3 + 2] += nz; }
      }
      // Tiny shells get at most a fifth of their own size, so they are not turned inside out
      const lo = new Float64Array(nV * 3).fill(Infinity), hi = new Float64Array(nV * 3).fill(-Infinity);
      for (let i = 0; i < nV; i++) {
        const l = lab[i];
        for (let k = 0; k < 3; k++) {
          const v = vx[i * 3 + k];
          if (v < lo[l * 3 + k]) lo[l * 3 + k] = v;
          if (v > hi[l * 3 + k]) hi[l * 3 + k] = v;
        }
      }
      for (let i = 0; i < nV; i++) {
        const l = lab[i];
        const size = Math.hypot(hi[l * 3] - lo[l * 3], hi[l * 3 + 1] - lo[l * 3 + 1], hi[l * 3 + 2] - lo[l * 3 + 2]);
        const t = Math.min(thicknessMm, 0.2 * size);
        const len = Math.hypot(vn[i * 3], vn[i * 3 + 1], vn[i * 3 + 2]) || 1;
        outV.push(vx[i * 3] - (vn[i * 3] / len) * t, vx[i * 3 + 1] - (vn[i * 3 + 1] / len) * t, vx[i * 3 + 2] - (vn[i * 3 + 2] / len) * t);
      }
      for (let f = 0; f < openFaces.length; f += 3) outF.push(openFaces[f] + nV, openFaces[f + 2] + nV, openFaces[f + 1] + nV);
      for (let e = 0; e < border.length; e += 2) {
        const a = border[e], b = border[e + 1];
        outF.push(a, a + nV, b, b, a + nV, b + nV);
      }
    }
  }

  // Slicers match edges by position and mix up faces that share an edge exactly without
  // belonging together, so every vertex is moved by its own few thousandths of a millimetre.
  for (let i = 0; i < outV.length / 3; i++) {
    const n = seed * 1000003 + (i % nV) + 1;
    for (let k = 0; k < 3; k++) outV[i * 3 + k] += (((n * VERTEX_STEP[k]) % 1) - 0.5) * 0.01;
  }

  const res = new Float32Array(outF.length * 3);
  for (let i = 0; i < outF.length; i++) {
    const v = outF[i] * 3;
    res[i * 3] = outV[v]; res[i * 3 + 1] = outV[v + 1]; res[i * 3 + 2] = outV[v + 2];
  }
  return res;
}

/**
 * Accessories sit all over the vehicle, so most of them would hang in the air. Put every loose
 * piece on the plate and lay the pieces out next to each other. A piece is what touches each other
 * or, with byUnit, all groups with the same unit (such as everything on one turret).
 */
export function layOutPieces(groups, byUnit = false, gapMm = 3) {
  const total = groups.reduce((a, g) => a + g.verts.length, 0);
  const soup = new Float32Array(total);
  let ofs = 0;
  const unitOf = []; // per triangle
  for (const g of groups) {
    soup.set(g.verts, ofs); ofs += g.verts.length;
    if (byUnit) for (let t = 0; t < g.verts.length / 9; t++) unitOf.push(g.unit ?? -1);
  }
  const nT = total / 9;
  if (!nT) return groups;

  const union = (n) => {
    const p = Int32Array.from({ length: n }, (_, i) => i);
    const find = (i) => { while (p[i] !== i) { p[i] = p[p[i]]; i = p[i]; } return i; };
    return { find, join: (a, b) => { const x = find(a), y = find(b); if (x !== y) p[y] = x; } };
  };
  // Bodies: triangles that share a vertex
  const tris = union(nT);
  const firstTri = new Map();
  for (let i = 0; i < nT * 3; i++) {
    const k = `${soup[i * 3]},${soup[i * 3 + 1]},${soup[i * 3 + 2]}`;
    const t = Math.floor(i / 3), o = firstTri.get(k);
    if (o === undefined) firstTri.set(k, t); else tris.join(o, t);
  }
  const boxes = new Map();
  for (let t = 0; t < nT; t++) {
    const r = tris.find(t);
    let b = boxes.get(r);
    if (!b) { b = { lo: [Infinity, Infinity, Infinity], hi: [-Infinity, -Infinity, -Infinity], tris: [] }; boxes.set(r, b); }
    b.tris.push(t);
    for (let i = 0; i < 9; i++) {
      const v = soup[t * 9 + i], k = i % 3;
      if (v < b.lo[k]) b.lo[k] = v;
      if (v > b.hi[k]) b.hi[k] = v;
    }
  }
  // Pieces: bodies whose boxes touch
  const bodies = [...boxes.values()].sort((a, b) => a.lo[0] - b.lo[0]);
  const near = 0.05;
  const joined = union(bodies.length);
  const firstOfUnit = new Map();
  for (let i = 0; i < bodies.length; i++) {
    const a = bodies[i];
    if (byUnit) {
      const u = unitOf[a.tris[0]];
      if (firstOfUnit.has(u)) joined.join(firstOfUnit.get(u), i); else firstOfUnit.set(u, i);
      continue;
    }
    for (let j = i + 1; j < bodies.length && bodies[j].lo[0] <= a.hi[0] + near; j++) {
      const b = bodies[j];
      if (a.lo[1] <= b.hi[1] + near && b.lo[1] <= a.hi[1] + near && a.lo[2] <= b.hi[2] + near && b.lo[2] <= a.hi[2] + near) joined.join(i, j);
    }
  }
  const pieces = new Map();
  bodies.forEach((b, i) => {
    const r = joined.find(i);
    const p = pieces.get(r);
    if (!p) { pieces.set(r, { lo: b.lo.slice(), hi: b.hi.slice(), tris: b.tris.slice() }); return; }
    for (let k = 0; k < 3; k++) { p.lo[k] = Math.min(p.lo[k], b.lo[k]); p.hi[k] = Math.max(p.hi[k], b.hi[k]); }
    for (const t of b.tris) p.tris.push(t);
  });

  // Rows of roughly equal length, deepest pieces first
  const list = [...pieces.values()].map((p) => ({ ...p, w: p.hi[0] - p.lo[0], d: p.hi[1] - p.lo[1] })).sort((a, b) => b.d - a.d);
  const area = list.reduce((a, p) => a + (p.w + gapMm) * (p.d + gapMm), 0);
  const rowLen = Math.max(Math.sqrt(area) * 1.2, ...list.map((p) => p.w));
  let x = 0, y = 0, rowDepth = 0;
  return list.map((p, i) => {
    if (x > 0 && x + p.w > rowLen) { x = 0; y += rowDepth + gapMm; rowDepth = 0; }
    const shift = [x - p.lo[0], y - p.lo[1], -p.lo[2]];
    x += p.w + gapMm;
    rowDepth = Math.max(rowDepth, p.d);
    const verts = new Float32Array(p.tris.length * 9);
    p.tris.forEach((t, n) => { for (let k = 0; k < 9; k++) verts[n * 9 + k] = soup[t * 9 + k] + shift[k % 3]; });
    return { name: `piece_${i + 1}`, verts, triCount: p.tris.length };
  });
}

/** Area and outline length of the cross-section of a triangle soup at height z. */
function section(soup, tris, z) {
  let area = 0, length = 0;
  for (const t of tris) {
    let sx = 0, sy = 0, ex = 0, ey = 0, hit = false;
    for (let k = 0; k < 3; k++) {
      const a = t * 9 + k * 3, b = t * 9 + ((k + 1) % 3) * 3;
      const da = soup[a + 2] - z, db = soup[b + 2] - z;
      if ((da < 0) === (db < 0)) continue;
      hit = true;
      const q = da / (da - db), x = soup[a] + (soup[b] - soup[a]) * q, y = soup[a + 1] + (soup[b + 1] - soup[a + 1]) * q;
      if (da < 0) { sx = x; sy = y; } else { ex = x; ey = y; }
    }
    if (hit) { area += sx * ey - ex * sy; length += Math.hypot(ex - sx, ey - sy); }
  }
  return { area: Math.abs(area) / 2, length: Math.max(length, 1e-9) };
}

/**
 * Pieces that stand on a thin edge or a tiny knob do not stick to the plate, and slicers refuse
 * them. Press the lowest fraction of a millimetre flat until there is something to stand on.
 */
function flattenBase(groups) {
  const b = computeBounds(groups);
  if (!Number.isFinite(b.minZ)) return;
  const limit = Math.min(0.6, 0.15 * (b.maxZ - b.minZ));
  const low = groups.map((g) => {
    const tris = [];
    for (let i = 0; i < g.verts.length; i += 9) {
      if (Math.min(g.verts[i + 2], g.verts[i + 5], g.verts[i + 8]) < b.minZ + limit + 0.11) tris.push(i / 9);
    }
    return tris;
  });
  const foot = (b.maxX - b.minX) * (b.maxY - b.minY);
  let cut = limit, printable = false;
  for (const d of [0, 0.1, 0.2, 0.3, 0.45, 0.6]) {
    if (d > limit) break;
    let area = 0, length = 0;
    groups.forEach((g, i) => { const s = section(g.verts, low[i], b.minZ + d + 0.1); area += s.area; length += s.length; });
    if (area < 0.5 || (2 * area) / length < 0.4) continue;
    if (!printable) { cut = d; printable = true; }
    if (area >= 0.02 * foot) { cut = d; break; }
  }
  if (cut <= 0) return;
  for (const g of groups) for (let i = 2; i < g.verts.length; i += 3) g.verts[i] = Math.max(g.verts[i], b.minZ + cut) - b.minZ - cut;
}

function transformForPrint(groups, scaleMmPerM, zUp, groundOnPlate, extraRotEuler = null, solidifyMm = 0, { separate = false, byUnit = false, flatBase = false } = {}) {
  if (!groups.length) return { groups: [], stats: { length_mm: 0, width_mm: 0, height_mm: 0, triangles: 0 } };

  const rotMat = extraRotEuler ? new THREE.Matrix4().makeRotationFromEuler(extraRotEuler) : null;
  const tmp = new THREE.Vector3();

  let outGroups = groups.map((g, gi) => {
    const src = g.verts;
    const dst = new Float32Array(src.length);
    for (let i = 0; i < src.length; i += 3) {
      const x = src[i] * scaleMmPerM;
      const y = src[i + 1] * scaleMmPerM;
      const z = src[i + 2] * scaleMmPerM;
      if (zUp) tmp.set(x, -z, y);
      else tmp.set(x, y, z);
      if (rotMat) tmp.applyMatrix4(rotMat);
      dst[i] = tmp.x; dst[i + 1] = tmp.y; dst[i + 2] = tmp.z;
    }
    const prepared = preparePrintMesh(dst, solidifyMm, gi);
    return { name: g.name, unit: g.entry?.turretIdx, verts: prepared, triCount: prepared.length / 9 };
  });

  if (zUp && groundOnPlate) {
    if (separate) outGroups = layOutPieces(outGroups, byUnit);
    // Laid out pieces stand on their own, everything else has one common base
    if (flatBase) { if (separate) outGroups.forEach((g) => flattenBase([g])); else flattenBase(outGroups); }
  }

  const b = computeBounds(outGroups);
  if (groundOnPlate && Number.isFinite(b.minX)) {
    const sx = -(b.minX + b.maxX) * 0.5;
    const sy = zUp ? -(b.minY + b.maxY) * 0.5 : -b.minY;
    const sz = zUp ? -b.minZ : -(b.minZ + b.maxZ) * 0.5;
    for (const g of outGroups) {
      const v = g.verts;
      for (let i = 0; i < v.length; i += 3) {
        v[i] += sx; v[i + 1] += sy; v[i + 2] += sz;
      }
    }
  }

  const fb = computeBounds(outGroups);
  const triangles = outGroups.reduce((a, g) => a + g.triCount, 0);
  return {
    groups: outGroups,
    stats: {
      length_mm: Number((fb.maxX - fb.minX).toFixed(1)),
      width_mm: Number((zUp ? fb.maxY - fb.minY : fb.maxZ - fb.minZ).toFixed(1)),
      height_mm: Number((zUp ? fb.maxZ - fb.minZ : fb.maxY - fb.minY).toFixed(1)),
      triangles,
    },
  };
}

function packBinaryStl(label, groups, stats) {
  const totalTris = groups.reduce((a, g) => a + g.triCount, 0);
  const buf = new ArrayBuffer(84 + totalTris * 50);
  const u8 = new Uint8Array(buf);
  const dv = new DataView(buf);

  const hdrStr = `Armor Foundry Export: ${label} (${stats.length_mm}x${stats.width_mm}x${stats.height_mm}mm)`.slice(0, 80);
  for (let i = 0; i < 80; i++) u8[i] = i < hdrStr.length ? hdrStr.charCodeAt(i) & 0x7f : 32;
  dv.setUint32(80, totalTris, true);

  let ofs = 84;
  for (const g of groups) {
    const v = g.verts;
    for (let i = 0; i < v.length; i += 9) {
      const x0 = v[i], y0 = v[i + 1], z0 = v[i + 2];
      const x1 = v[i + 3], y1 = v[i + 4], z1 = v[i + 5];
      const x2 = v[i + 6], y2 = v[i + 7], z2 = v[i + 8];
      const e1x = x1 - x0, e1y = y1 - y0, e1z = z1 - z0;
      const e2x = x2 - x0, e2y = y2 - y0, e2z = z2 - z0;
      let nx = e1y * e2z - e1z * e2y;
      let ny = e1z * e2x - e1x * e2z;
      let nz = e1x * e2y - e1y * e2x;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len; ny /= len; nz /= len;

      dv.setFloat32(ofs, nx, true); dv.setFloat32(ofs + 4, ny, true); dv.setFloat32(ofs + 8, nz, true);
      dv.setFloat32(ofs + 12, x0, true); dv.setFloat32(ofs + 16, y0, true); dv.setFloat32(ofs + 20, z0, true);
      dv.setFloat32(ofs + 24, x1, true); dv.setFloat32(ofs + 28, y1, true); dv.setFloat32(ofs + 32, z1, true);
      dv.setFloat32(ofs + 36, x2, true); dv.setFloat32(ofs + 40, y2, true); dv.setFloat32(ofs + 44, z2, true);
      dv.setUint16(ofs + 48, 0, true);
      ofs += 50;
    }
  }
  return u8;
}

function packObj(label, groups, stats) {
  const lines = [
    `# Armor Foundry Export: ${label}`,
    `# Dimensions (mm): ${stats.length_mm} x ${stats.width_mm} x ${stats.height_mm}`,
    '',
  ];
  let vOfs = 1;
  for (const g of groups) {
    lines.push(`o ${g.name}`);
    const v = g.verts;
    for (let i = 0; i < v.length; i += 9) {
      lines.push(`v ${v[i].toFixed(4)} ${v[i + 1].toFixed(4)} ${v[i + 2].toFixed(4)}`);
      lines.push(`v ${v[i + 3].toFixed(4)} ${v[i + 4].toFixed(4)} ${v[i + 5].toFixed(4)}`);
      lines.push(`v ${v[i + 6].toFixed(4)} ${v[i + 7].toFixed(4)} ${v[i + 8].toFixed(4)}`);
      lines.push(`f ${vOfs} ${vOfs + 1} ${vOfs + 2}`);
      vOfs += 3;
    }
  }
  return new TextEncoder().encode(lines.join('\n') + '\n');
}

const severalTurrets = (groups) => new Set(groups.map((g) => g.entry.turretIdx ?? -1)).size > 1;

export function exportSceneClientSide({
  modelName,
  partEntries,
  hiddenParts,
  format = 'stl',
  scaleMode = 'ratio',
  scaleRatio = 72,
  targetLengthMm = 160,
  zUp = true,
  groundOnPlate = true,
  flatTracks = true,
  tiltBarrel45 = true,
  solidifyMm = 0.8,
}) {
  const allRaw = extractWorldTriangles(partEntries, hiddenParts);
  if (!allRaw.length) throw new Error('Keine sichtbaren Bauteile zum Exportieren.');

  const b = computeBounds(allRaw);
  const maxHoriz = Math.max(b.maxX - b.minX, b.maxZ - b.minZ, 0.001);
  const scaleMmPerM = scaleMode === 'length' ? targetLengthMm / maxHoriz : 1000.0 / scaleRatio;
  const scaleTag = scaleMode === 'length' ? `${Math.round(targetLengthMm)}mm` : `1-${Math.round(scaleRatio)}`;

  if (format === 'kit_zip') {
    turnToXForward(allRaw);
    const buckets = { wanne: [], turm: [], kanone: [], laufwerk_links: [], laufwerk_rechts: [], zubehoer: [] };
    for (const g of allRaw) {
      const k = classifyKitGroup(g.name, g.entry, g.verts);
      buckets[k].push(g);
    }
    // Pieces too small to print on their own go with the accessories
    for (const key of ['wanne', 'turm', 'kanone', 'laufwerk_links', 'laufwerk_rechts']) {
      if (!buckets[key].length) continue;
      const kb = computeBounds(buckets[key]);
      const ext = Math.max(kb.maxX - kb.minX, kb.maxY - kb.minY, kb.maxZ - kb.minZ) * scaleMmPerM;
      if (ext < 2.0) { buckets.zubehoer.push(...buckets[key]); buckets[key] = []; }
    }
    const spec = [
      ['wanne', '01_wanne.stl', null],
      ['turm', '02_turm.stl', null],
      ['kanone', '03_kanone.stl', zUp && tiltBarrel45 ? new THREE.Euler(0, -Math.PI / 4, 0) : null],
      ['laufwerk_links', '04_laufwerk_links.stl', zUp && flatTracks ? new THREE.Euler(Math.PI / 2, 0, 0) : null],
      ['laufwerk_rechts', '05_laufwerk_rechts.stl', zUp && flatTracks ? new THREE.Euler(-Math.PI / 2, 0, 0) : null],
      ['zubehoer', '06_zubehoer.stl', null],
    ];
    const files = {};
    const lines = [`Armor Foundry — 6-Teile 3D-Druck-Bausatz (${modelName})`, ''];
    for (const [key, fname, rot] of spec) {
      if (!buckets[key].length) continue;
      const p = transformForPrint(buckets[key], scaleMmPerM, zUp, groundOnPlate, rot, solidifyMm, {
        separate: key === 'zubehoer' || key === 'kanone' || (key === 'turm' && severalTurrets(buckets.turm)),
        byUnit: key === 'turm',
        flatBase: true,
      });
      files[fname] = packBinaryStl(`${modelName}_${key}`, p.groups, p.stats);
      lines.push(`- ${fname}: ${p.stats.length_mm} x ${p.stats.width_mm} x ${p.stats.height_mm} mm (${p.stats.triangles} Dreiecke)`);
    }
    lines.push('', 'Slicer: Stützstrukturen einschalten (Baum/Organisch). Bei feinen Teilen hilft zusätzlich ein Rand (Brim).');
    if (!buckets.turm.length) lines.push('(Kein 02_turm.stl: dieses Modell hat keinen drehbaren Turm.)');
    files['DRUCK_ANLEITUNG.txt'] = new TextEncoder().encode(lines.join('\n') + '\n');
    const zipBytes = fflate.zipSync(files, { level: 1 });
    return {
      blob: new Blob([zipBytes], { type: 'application/zip' }),
      filename: `${modelName}_${scaleTag}_bausatz.zip`,
    };
  }

  if (format === 'split_zip') {
    const hullRaw = extractWorldTriangles(partEntries, hiddenParts, (e) => !e.inTurret);
    const turretRaw = extractWorldTriangles(partEntries, hiddenParts, (e) => !!e.inTurret);
    const hullP = transformForPrint(hullRaw, scaleMmPerM, zUp, groundOnPlate, null, solidifyMm);
    const turretP = transformForPrint(turretRaw, scaleMmPerM, zUp, groundOnPlate, null, solidifyMm, {
      separate: severalTurrets(turretRaw), byUnit: true, flatBase: true,
    });

    const files = {};
    if (hullP.groups.length) files[`${modelName}_wanne.stl`] = packBinaryStl(`${modelName}_wanne`, hullP.groups, hullP.stats);
    if (turretP.groups.length) files[`${modelName}_turm.stl`] = packBinaryStl(`${modelName}_turm`, turretP.groups, turretP.stats);
    files['DRUCK_ANLEITUNG.txt'] = new TextEncoder().encode(
      `Armor Foundry — Turm & Wanne (${modelName})\nWanne: ${hullP.stats.length_mm}x${hullP.stats.width_mm}x${hullP.stats.height_mm} mm\nTurm: ${turretP.stats.length_mm}x${turretP.stats.width_mm}x${turretP.stats.height_mm} mm\n`
    );
    const zipBytes = fflate.zipSync(files, { level: 1 });
    return {
      blob: new Blob([zipBytes], { type: 'application/zip' }),
      filename: `${modelName}_${scaleTag}_turm_wanne.zip`,
    };
  }

  const prepared = transformForPrint(allRaw, scaleMmPerM, zUp, groundOnPlate, null, solidifyMm);
  if (format === 'obj') {
    return { blob: new Blob([packObj(modelName, prepared.groups, prepared.stats)], { type: 'text/plain' }), filename: `${modelName}_${scaleTag}.obj` };
  }
  return { blob: new Blob([packBinaryStl(modelName, prepared.groups, prepared.stats)], { type: 'application/sla' }), filename: `${modelName}_${scaleTag}.stl` };
}
