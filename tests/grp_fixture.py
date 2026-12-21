"""
Builds small synthetic Dagor .grp archives for the tests (no game files needed).
The byte layout follows the exporter in the public DagorEngine sources
(meshDataSave.cpp, dynSceneResSrc.cpp, grpData.h, geomTree.cpp).
"""

import lzma
import struct
import zlib

import numpy as np
import zstandard

DYN_MODEL, GEOM_TREE = 0xB4B7D9C4, 0x56F81B6D
FLOAT3, E3DCOLOR, SHORT2, SHORT4N = 2 << 16, 4 << 16, 6 << 16, 10 << 16
SIZES = {FLOAT3: 12, E3DCOLOR: 4, SHORT2: 4, SHORT4N: 8}
POS, NORM, TC = 0, 1, 3
PACKED_IB = 0x200

BOX_FACES = np.array(
    [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4],
     [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]]
)
BP_OFS, BP_MUL = np.array([0.5, 1.0, 0.0]), np.array([4.0, 2.0, 2.0])


def box(lo, hi):
    (a, b, c), (d, e, f) = lo, hi
    return np.array([[a, b, c], [d, b, c], [d, e, c], [a, e, c], [a, b, f], [d, b, f], [d, e, f], [a, e, f]], float)


def zstd_block(raw):
    data = zstandard.ZstdCompressor().compress(raw)
    return struct.pack("<I", len(data) | 1 << 30) + data


def oodle_block(raw):
    """Oodle stream with stored (not compressed) 256 KB blocks, as nearly all game files use this container."""
    data = b"".join(b"\xCC\x0C" + raw[i : i + 0x40000] for i in range(0, len(raw), 0x40000))
    return struct.pack("<II", len(data) + 4 | 2 << 30, len(raw)) + data


def lzma_stream(raw):
    """Old exports: 5 property bytes and the data, with neither a length nor an end marker that counts."""
    filt = {"id": lzma.FILTER_LZMA1, "lc": 3, "lp": 0, "pb": 2, "dict_size": 1 << 20}
    return b"\x5d" + struct.pack("<I", 1 << 20) + lzma.compress(raw, lzma.FORMAT_RAW, filters=[filt])


def encode_indices(idx):
    out, last = bytearray([0xD1]), [0, 0]
    for n, i in enumerate(int(v) for v in idx):
        cur = n & 1  # both baselines are used
        d = i - last[cur]
        last[cur] = i
        v = ((d << 1) ^ (d >> 31)) << 1 | cur
        while v > 127:
            out.append(v & 127 | 128)
            v >>= 7
        out.append(v)
    return bytes(out) + b"\0" * 4


def mat_vdata(boxes, decl, compress, pad_verts=0):
    """
    One vertex buffer with all boxes. Returns (header field, stored bytes).
    compress: False, True (zstd), "oodle", "lzma" or "zlib". The Oodle variant also stores data behind the buffer table.
    """
    verts = np.vstack(boxes + [np.zeros((pad_verts, 3))])
    vb = bytearray()
    for v in verts:
        for kind, usage in decl:
            if usage == POS and kind == SHORT4N:
                q = np.clip(np.round((v - BP_OFS) / BP_MUL * 32767), -32767, 32767).astype(int)
                vb += struct.pack("<4h", *q, 32767)
            elif usage == POS:
                vb += struct.pack("<3f", *((v - BP_OFS) / BP_MUL))
            else:
                vb += b"\x11" * SIZES[kind]
    idx = np.concatenate([(BOX_FACES + 8 * i).ravel() for i in range(len(boxes))])
    ib = encode_indices(idx)
    stride = sum(SIZES[k] for k, _ in decl)
    chans = b"".join(struct.pack("<iihH", k, u, 0, 0) for k, u in decl)
    chans += b"\0" * (-len(chans) % 8)
    vd_ofs = 0x20 + len(chans)
    hdr = struct.pack("<IIQIIQ", 0x20, 0, 0, vd_ofs, 1, 0) + chans
    hdr += struct.pack("<IIIIIIQ", len(verts), stride | len(ib) << 8, len(idx) * 2, PACKED_IB, 0x20, len(decl), 0)
    if compress == "oodle":
        hdr += b"\0" * 16
    raw = hdr + bytes(vb) + ib
    if not compress:
        return len(hdr), raw
    if compress == "lzma":
        return len(hdr) | 0x40000000, lzma_stream(raw)
    if compress == "zlib":
        return 0x100000000 - len(hdr), zlib.compress(raw, 9)
    return len(hdr) | 0xC0000000, oodle_block(raw) if compress == "oodle" else zstd_block(raw)


def shader_mesh(i):
    elem = struct.pack("<QQQIiiiii", 0, 0, 0, 0, 8 * i, 8, 36 * i, 12, 0)
    return struct.pack("<IIQ8Hii", 40, 1, 0, *[1] * 8, -0x80000000, 0) + elem


def dyn_model(rigid, skinned, decl, compress, bone_limits=1, pad_verts=0, old_layout=False):
    """
    rigid / skinned: {node name: box vertices (Dagor space, relative to the node)}
    old_layout: material names inside the model and a separate mesh table, as exported until about 2019
    """
    field, blob = mat_vdata(list(rigid.values()), decl, compress, pad_verts)
    names = list(rigid) + list(skinned)
    res = struct.pack("<IIQ6f", 0x48, 1, 0, *[-9.0] * 3, *[9.0] * 3)
    res += struct.pack("<8f", *BP_OFS, 0, *BP_MUL, 1)
    rigid_ofs = 0x20 + 16 * len(rigid) if old_layout else 0x20
    lod = struct.pack("<IIQIIQ", rigid_ofs, len(rigid), 0, 0, len(skinned), 0)
    if old_layout:
        for n in range(len(rigid)):
            lod += struct.pack("<QQ", len(shader_mesh(n)) | 1 << 30, n)
    for n in range(len(rigid)):
        if old_layout:
            lod += struct.pack("<IIQ4fII", 0x20 + 16 * n, 1, 0, 0, 0, 0, 1, n, 0)
            continue
        lod += struct.pack("<Q4fII", len(shader_mesh(n)), 0, 0, 0, 1, n, 0)
    lod += b"\0" * 8 * len(skinned)
    res += struct.pack("<Qff", len(lod), 1000.0, 0)
    ids = (2, 1) if old_layout else (0xFFFFFFFF, 0xFFFFFFFF)
    out = struct.pack("<IIIII", len(res), *ids, 1, field)
    if old_layout:
        out += struct.pack("<I", 24) + b"\0" * 24  # texture names
    out += blob + res

    pool, ptrs = b"", []
    for n in names:
        ptrs.append(0x20 + len(pool))
        pool += n.encode() + b"\0"
    pool += b"\0" * (-len(pool) % 8)
    nm = struct.pack("<IIQIIQ", 0x20 + len(pool), len(names), 0, 0x20 + len(pool) + 8 * len(names), len(names), 0)
    nm += pool + struct.pack(f"<{len(names)}Q", *ptrs) + struct.pack(f"<{len(names)}H", *range(len(names)))
    out += struct.pack("<I", len(nm)) + nm + lod
    for i in range(len(rigid)):
        m = shader_mesh(i)
        out += m
    if skinned:
        s_field, s_blob = mat_vdata(list(skinned.values()), decl, compress, pad_verts)
        meshes = [b"\0" * 56 + shader_mesh(i) for i in range(len(skinned))]
        skins = struct.pack(f"<{len(skinned)}I", *range(len(rigid), len(names)))
        skins += b"".join(struct.pack("<Q", len(m) | 0x40000000) for m in meshes) + b"".join(meshes)
        body = struct.pack("<IIII", *ids, 1, s_field) + s_blob + zlib.compress(skins)
        table = b""
        for k in range(bone_limits):
            table += struct.pack("<II", 256, (bone_limits - 1 - k) * 8 + k * len(body))
        block = table + body * bone_limits
        out += struct.pack("<II", bone_limits, len(block)) + block
    return out


def skeleton(nodes, compress):
    """nodes: [(name, parent index, local offset, optional mirror axis of this node)]"""
    world, recs, pool = [], b"", b""
    pool_ofs = 160 * len(nodes)
    for name, parent, ofs, *mirror in nodes:
        local = np.eye(4)  # row vectors, as stored
        local[3, :3] = ofs
        if mirror:
            local[mirror[0], mirror[0]] = -1
        world.append(local @ world[parent] if parent >= 0 else local)
        for m in (local, world[-1]):
            recs += m.astype("<f4").tobytes()
        recs += struct.pack("<IIQqQ", 0, 0, 0, max(parent, 0) * 160 if parent >= 0 else -1, pool_ofs + len(pool))
        pool += name.encode() + b"\0"
    raw = recs + pool
    if compress:
        return struct.pack("<II", len(raw), len(nodes) | 0x80000000) + zstd_block(raw)
    return struct.pack("<II", len(raw), len(nodes)) + raw


def grp(resources, magic=b"GRP2"):
    """resources: [(name, class id, bytes)]"""
    n = len(resources)
    names_ofs, pool, name_ofs = 0x40, b"", []
    for name, _c, _d in resources:
        name_ofs.append(names_ofs + 4 * n + len(pool))
        pool += name.encode() + b"\0"
    pool += b"\0" * (-len(pool) % 16)
    res_ofs = names_ofs + 4 * n + len(pool)
    data_ofs = res_ofs + 12 * n
    table, data = b"", b""
    for i, (_n, cls, blob) in enumerate(resources):
        table += struct.pack("<IIHH", cls, data_ofs + len(data), i, 0xBEEF if magic == b"GRP3" else 0)
        data += blob + b"\0" * (-len(blob) % 16)
    head = struct.pack("<IIQIIQIIQ", names_ofs, n, 0, res_ofs, n, 0, data_ofs, 0, 0)
    body = head + struct.pack(f"<{n}I", *name_ofs) + pool + table + data
    return magic + struct.pack("<III", data_ofs - 16, data_ofs - 16, len(body)) + body


# A small tank: X forward, Y up, and in Dagor space Z = left
NODES = [("root", -1, (0, 0, 0)), ("bone_turret", 0, (0, 1.5, 0)), ("bone_gun", 1, (1, 0.3, 0)),
         ("wheel_l_01", 0, (1, 0.4, 1.2)), ("wheel_r_01", 0, (1, 0.4, -1.2))]
RIGID = {
    "root": box((-3, 0.5, -1), (3, 1.5, 1)),
    "bone_turret": box((-1, 0, -0.8), (1, 0.7, 0.8)),
    "bone_gun": box((0, -0.05, -0.05), (3, 0.05, 0.05)),
    "wheel_l_01": box((-0.4, -0.4, -0.1), (0.4, 0.4, 0.1)),
    "wheel_r_01": box((-0.4, -0.4, -0.1), (0.4, 0.4, 0.1)),
}
SKINNED = {"track_l": box((-3, 0, 1), (3, 0.1, 1.5)), "track_r": box((-3, 0, -1.5), (3, 0.1, -1))}
DECL_SHORT = [(E3DCOLOR, NORM), (SHORT4N, POS), (SHORT2, TC)]
DECL_FLOAT = [(E3DCOLOR, NORM), (SHORT2, TC), (FLOAT3, POS), (E3DCOLOR, 5)]


def tank(name="germ_test_tank", magic=b"GRP2", decl=DECL_SHORT, compress=True, compress_skel=False, bone_limits=1, pad_verts=0, old_layout=False):
    model = dyn_model(RIGID, SKINNED, decl, compress, bone_limits, pad_verts, old_layout)
    return grp([(name, DYN_MODEL, model), (f"{name}_skeleton", GEOM_TREE, skeleton(NODES, compress_skel))], magic)
