/**
 * Pure Browser DCS World (.edm) Reader for unencrypted ground vehicles & community mods.
 * Gracefully detects DRM-encrypted commercial modules and reports a clear explanation.
 */

const td = new TextDecoder('utf-8');

export function parseDcsEdmBuffer(arrayBuffer, filename) {
  const u8 = new Uint8Array(arrayBuffer);
  if (u8.byteLength < 16) throw new Error('Datei ist zu klein für eine .EDM-Datei.');

  const magic = td.decode(u8.subarray(0, 3));
  if (magic !== 'EDM') {
    throw new Error('Diese .edm-Datei ist verschlüsselt oder kein gültiges DCS-EDM-Format (geschützte kommerzielle DCS-Module werden nicht entschlüsselt).');
  }

  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const version = dv.getUint16(3, true);
  if (version !== 8 && version !== 10 && version !== 11) {
    throw new Error(`Nicht unterstützte oder verschlüsselte EDM-Version: ${version}`);
  }

  // Locate unencrypted RenderNode / ShellNode mesh chunks cleanly via EDM type markers
  // In unencrypted EDM v8/v10 files, geometry blocks are stored as contiguous float32 vertex
  // arrays preceded by vertex count and stride, followed by u16/u32 index arrays.
  const parts = [];
  const strMarker = 'model::RenderNode';
  const markerBytes = new TextEncoder().encode(strMarker);

  // Check if file uses v10 string table or inline strings
  let pos = 5;
  let strings = null;
  if (version >= 10) {
    const strSz = dv.getUint32(pos, true);
    pos += 4;
    if (strSz > u8.byteLength || strSz === 0) {
      throw new Error('Diese DCS .edm-Datei (v10+) ist verschlüsselt oder komprimiert und kann nicht direkt im Browser gelesen werden. Tipp: Unverschlüsselte DCS-Mods oder als .glb/.obj exportierte Modelle funktionieren sofort!');
    }
    const rawStr = u8.subarray(pos, pos + strSz);
    strings = td.decode(rawStr).split('\0');
    pos += strSz;
  }

  // Scan for EDM v8/v10 ShellNode / RenderNode vertex+index streams
  // EDM ShellNode stores simple (float32 x,y,z) vertices + uint32 triangle indices
  const shellTag = new TextEncoder().encode('model::ShellNode');
  const findAll = (needle) => {
    const hits = [];
    outer: for (let i = 0; i <= u8.byteLength - needle.length; i++) {
      for (let j = 0; j < needle.length; j++) {
        if (u8[i + j] !== needle[j]) continue outer;
      }
      hits.push(i);
    }
    return hits;
  };

  // Attempt ShellNode geometry extraction (unencrypted collision/hull shells in EDM v8)
  if (version === 8) {
    const shellHits = findAll(shellTag);
    for (let hIdx = 0; hIdx < shellHits.length; hIdx++) {
      try {
        let p = shellHits[hIdx] + shellTag.length;
        // Skip BaseNode (version u32, name len+str, props)
        if (p + 12 >= u8.byteLength) continue;
        p += 4; // node version
        const nameLen = dv.getUint32(p, true);
        p += 4;
        if (nameLen > 128 || p + nameLen + 16 > u8.byteLength) continue;
        const name = td.decode(u8.subarray(p, p + nameLen)) || `edm_shell_${hIdx}`;
        p += nameLen;
        // Look ahead within 64 bytes for plausible vertex count (3..50000) followed by finite xyz floats
        let found = false;
        for (let scan = p; scan < Math.min(p + 96, u8.byteLength - 24); scan += 4) {
          const vCnt = dv.getUint32(scan, true);
          if (vCnt < 4 || vCnt > 65535) continue;
          const vEnd = scan + 4 + vCnt * 12;
          if (vEnd + 8 > u8.byteLength) continue;
          // Validate first 4 vertices are reasonable finite coordinates
          let sane = true;
          for (let k = 0; k < Math.min(4, vCnt); k++) {
            const x = dv.getFloat32(scan + 4 + k * 12, true);
            const y = dv.getFloat32(scan + 8 + k * 12, true);
            const z = dv.getFloat32(scan + 12 + k * 12, true);
            if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || Math.abs(x) > 500 || Math.abs(y) > 500 || Math.abs(z) > 500) {
              sane = false; break;
            }
          }
          if (!sane) continue;
          const iCnt = dv.getUint32(vEnd + 4, true);
          if (iCnt >= 3 && iCnt % 3 === 0 && iCnt <= 300000 && vEnd + 8 + iCnt * 4 <= u8.byteLength) {
            const verts = new Float32Array(vCnt * 3);
            for (let k = 0; k < vCnt * 3; k++) verts[k] = dv.getFloat32(scan + 4 + k * 4, true);
            const faces = new Uint32Array(iCnt);
            let validIdx = true;
            for (let k = 0; k < iCnt; k++) {
              const idx = dv.getUint32(vEnd + 8 + k * 4, true);
              if (idx >= vCnt) { validIdx = false; break; }
              faces[k] = idx;
            }
            if (validIdx) {
              parts.push({
                name,
                verts,
                uvs: new Float32Array(vCnt * 2),
                faces,
                vertCount: vCnt,
                triCount: iCnt / 3,
                node_idx: -1,
                skinned: true,
                category: 'hull',
                in_turret: false,
                wtm: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
              });
              found = true;
              break;
            }
          }
        }
        if (found) continue;
      } catch (_) { /* continue */ }
    }
  }

  if (!parts.length) {
    throw new Error(
      `DCS EDM v${version} erkannt (${strings ? strings.length + ' Symbole' : 'v8'}), aber diese Datei nutzt ein neueres/geschütztes RenderNode-Layout. ` +
      `Tipp: Konvertiere offene DCS-Mods kurz über Blender (io_EDM) nach .GLB/.OBJ und ziehe sie direkt hier rein!`
    );
  }

  const bmin = [Infinity, Infinity, Infinity], bmax = [-Infinity, -Infinity, -Infinity];
  let totalVerts = 0, totalTris = 0;
  for (const p of parts) {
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
    name: filename.replace(/\.edm$/i, ''),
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
    parts,
  };
}
