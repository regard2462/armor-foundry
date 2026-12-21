"""
Dagor Engine GRP2 / DynModel / GeomNodeTree 3D Asset Parser.
Extracts full rigid & skinned meshes (including tracks), UV coordinates,
and exact hierarchical node skeletons for articulation and 3D-print export.
"""

from __future__ import annotations

import ctypes
import lzma
import math
import os
import re
import struct
import zlib
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Set, Tuple, Union

import numpy as np

# RealRes class IDs
CLASS_GEOM_NODE_TREE = 0x56F81B6D
CLASS_DYN_MODEL = 0xB4B7D9C4
CLASS_REND_INST = 0x77F8232F
CLASS_COLLISION = 0xACE50000

# MVD storage flags
MVD_NORMAL = 0
MVD_SKINNED = 1
MVD_SKINNED_FLAG = 2


try:
    import ooz as _ooz  # pyooz (GPL-3.0-or-later)
except ImportError:
    _ooz = None
try:
    import zstandard as _zstd
except ImportError:
    _zstd = None


class DaKernel:
    """Oodle & ZSTD decompression via pyooz/zstandard, with daKernel-dev.dll as optional fallback."""

    _loaded = False
    _oodle_decompress = None
    _zstd_decompress = None

    @classmethod
    def _ensure_loaded(cls):
        if cls._loaded:
            return
        import sys
        if getattr(sys, "frozen", False):
            base = os.path.dirname(os.path.abspath(sys.executable))
        else:
            base = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
        candidates = [os.path.join(base, "lib", "daKernel-dev.dll"), os.path.join(base, "daKernel-dev.dll")]
        try:
            import json
            with open(os.path.join(base, "config.json"), encoding="utf-8") as fh:
                game = json.load(fh).get("game_path") or ""
            if game:
                candidates.append(os.path.join(game, "daKernel-dev.dll"))
                candidates.append(os.path.join(game, "win64", "daKernel-dev.dll"))
        except (OSError, ValueError):
            pass
        dll_path = next((c for c in candidates if os.path.exists(c)), None)
        if dll_path is None:
            raise FileNotFoundError(
                "daKernel-dev.dll not found (only needed for HQ textures)."
            )
        dll = ctypes.CDLL(dll_path)

        cls._oodle_decompress = dll[574]
        cls._oodle_decompress.argtypes = (
            ctypes.c_void_p,
            ctypes.c_int64,
            ctypes.c_void_p,
            ctypes.c_int64,
        )
        cls._oodle_decompress.restype = ctypes.c_int64

        cls._zstd_decompress = dll[962]
        cls._zstd_decompress.argtypes = (
            ctypes.c_void_p,
            ctypes.c_int64,
            ctypes.c_void_p,
            ctypes.c_int64,
        )
        cls._zstd_decompress.restype = ctypes.c_int64

        cls._loaded = True

    @classmethod
    def dll_available(cls) -> bool:
        try:
            cls._ensure_loaded()
            return True
        except (OSError, FileNotFoundError):
            return False

    @classmethod
    def oodle_decompress(cls, src: bytes, max_orig_size: Optional[int] = None) -> bytes:
        # Geometry blocks carry their exact size, which pyooz needs. DDSx textures only
        # give an upper bound, so they are decoded through the DLL alone.
        exact = max_orig_size is None
        if max_orig_size is None:
            max_orig_size = struct.unpack_from("<I", src, 0)[0]
            src = src[4:]
        if exact and _ooz is not None:
            return bytes(_ooz.decompress(bytes(src), int(max_orig_size)))
        cls._ensure_loaded()
        dst = ctypes.create_string_buffer(max_orig_size)
        res = cls._oodle_decompress(dst, max_orig_size, src, len(src))
        if res <= 0:
            raise RuntimeError(f"Oodle decompression failed (res={res}, expected={max_orig_size})")
        return dst.raw[:res]

    @classmethod
    def zstd_decompress(cls, src: bytes, max_orig_size: Optional[int] = None) -> bytes:
        if max_orig_size is None:
            if len(src) >= 4 and struct.unpack_from("<I", src, 0)[0] == 0xFD2FB528:
                fhd = src[4]
                fcs_flag = (fhd >> 6) & 3
                single_seg = (fhd >> 5) & 1
                did_flag = fhd & 3
                pos = 5 + (0 if single_seg else 1) + (0, 1, 2, 4)[did_flag]
                if fcs_flag == 0 and single_seg:
                    max_orig_size = src[pos]
                elif fcs_flag == 1:
                    max_orig_size = struct.unpack_from("<H", src, pos)[0] + 256
                elif fcs_flag == 2:
                    max_orig_size = struct.unpack_from("<I", src, pos)[0]
                elif fcs_flag == 3:
                    max_orig_size = struct.unpack_from("<Q", src, pos)[0]
                else:
                    max_orig_size = len(src) * 8
            else:
                max_orig_size = struct.unpack_from("<I", src, 0)[0]
                src = src[4:]
        if _zstd is not None:
            # Streaming API: frames without a stored content size decode correctly too
            return _zstd.ZstdDecompressor().decompressobj().decompress(bytes(src))
        cls._ensure_loaded()
        dst = ctypes.create_string_buffer(max_orig_size)
        res = cls._zstd_decompress(dst, max_orig_size, src, len(src))
        if res <= 0:
            raise RuntimeError(f"ZSTD decompression failed (res={res})")
        return dst.raw[:res]


class BinReader:
    """Fast binary reader backed by bytes."""

    __slots__ = ("data", "pos", "size")

    def __init__(self, data: bytes | bytearray | memoryview):
        self.data = data if isinstance(data, (bytes, bytearray)) else bytes(data)
        self.pos = 0
        self.size = len(self.data)

    def tell(self) -> int:
        return self.pos

    def seek(self, offset: int, whence: int = 0) -> None:
        if whence == 0:
            self.pos = offset
        elif whence == 1:
            self.pos += offset
        elif whence == 2:
            self.pos = self.size + offset

    def read(self, n: int = -1) -> bytes:
        if n < 0:
            out = self.data[self.pos :]
            self.pos = self.size
            return out
        out = self.data[self.pos : self.pos + n]
        self.pos += n
        return out

    def read_block(self, n: Optional[int] = None) -> "BinReader":
        if n is None:
            n = self.u32()
        return BinReader(self.read(n))

    def u8(self) -> int:
        v = self.data[self.pos]
        self.pos += 1
        return v

    def u16(self) -> int:
        v = struct.unpack_from("<H", self.data, self.pos)[0]
        self.pos += 2
        return v

    def i16(self) -> int:
        v = struct.unpack_from("<h", self.data, self.pos)[0]
        self.pos += 2
        return v

    def u24(self) -> int:
        b0, b1, b2 = self.data[self.pos], self.data[self.pos + 1], self.data[self.pos + 2]
        self.pos += 3
        return b0 | (b1 << 8) | (b2 << 16)

    def u32(self) -> int:
        v = struct.unpack_from("<I", self.data, self.pos)[0]
        self.pos += 4
        return v

    def i32(self) -> int:
        v = struct.unpack_from("<i", self.data, self.pos)[0]
        self.pos += 4
        return v

    def u64(self) -> int:
        v = struct.unpack_from("<Q", self.data, self.pos)[0]
        self.pos += 8
        return v

    def unpack(self, fmt: str) -> tuple:
        sz = struct.calcsize(fmt)
        res = struct.unpack_from(fmt, self.data, self.pos)
        self.pos += sz
        return res

    def read_cstr_at(self, offset: int) -> str:
        end = self.data.find(b"\x00", offset)
        if end < 0:
            end = self.size
        return self.data[offset:end].decode("utf-8", errors="replace")


def decompress_dagor_block(reader: BinReader) -> BinReader:
    # Dagor tagged block: 30-bit size, compression tag in the top two bits
    head = reader.u32()
    c_sz = head & 0x3FFFFFFF
    c_tag = head >> 30
    # Older archives keep a 24-bit size and use the whole top byte as the method
    legacy = head >> 24
    if legacy in (0x20, 0x60) and c_sz > reader.size - reader.pos:
        c_data = reader.read(head & 0xFFFFFF)
        return BinReader(zlib.decompress(c_data) if legacy == 0x60 else lzma.decompress(c_data))

    if c_sz > reader.size - reader.pos:
        raise ValueError(f"Damaged archive: block of {c_sz} bytes exceeds the resource")
    c_data = reader.read(c_sz)
    if c_tag == 2:
        raw = DaKernel.oodle_decompress(c_data)
    elif c_tag == 1:
        raw = DaKernel.zstd_decompress(c_data)
    else:
        raise ValueError(f"Unsupported compression tag: {c_tag}")
    return BinReader(raw)


# =============================================================================
# GeomNodeTree (Hierarchical Skeleton)
# =============================================================================

@dataclass
class SkeletonNode:
    idx: int
    name: str
    parent_idx: int       # -1 for root, otherwise exact node index [0..N-1]
    tm: np.ndarray        # (4, 4) float32 local transform relative to parent
    wtm: np.ndarray       # (4, 4) float32 bind-pose world transform


class GeomNodeTree:
    def __init__(self, data: bytes):
        self.nodes: List[SkeletonNode] = []
        self.by_name: Dict[str, SkeletonNode] = {}
        self._parse(BinReader(data))

    def _parse(self, bfile: BinReader):
        _sz_flags = bfile.u32()
        node_cnt = struct.unpack_from("<I", bfile.data, bfile.pos)[0]
        if node_cnt & 0x80000000:
            # Newer archives compress the node table: restore the plain layout
            bfile.seek(4, 1)
            node_cnt &= 0x7FFFFFFF
            block = BinReader(struct.pack("<I", node_cnt) + bytes(decompress_dagor_block(bfile).data))
        else:
            block = BinReader(bfile.read())
        block.seek(4, 0)

        for i in range(node_cnt):
            nb = block.read_block(160)
            tm = np.frombuffer(nb.read(64), dtype="<f4").reshape(4, 4).T.copy()
            wtm = np.frombuffer(nb.read(64), dtype="<f4").reshape(4, 4).T.copy()
            # Convert Dagor Left-Handed (Z=left) matrices to Right-Handed (Z=right) via S @ M @ S (Z -> -Z)
            for _m in (tm, wtm):
                _m[0, 2] = -_m[0, 2]
                _m[1, 2] = -_m[1, 2]
                _m[2, 0] = -_m[2, 0]
                _m[2, 1] = -_m[2, 1]
                _m[2, 3] = -_m[2, 3]
            _ref_ofs = nb.u32()
            _ref_cnt = nb.u32()
            nb.seek(8, 1)
            raw_pnt = nb.i32()
            nb.seek(4, 1)
            name_ofs = nb.u32()
            name = block.read_cstr_at(name_ofs + 4)

            # In Dagor GeomNodeTree, raw_pnt is a byte offset (multiples of 160)
            if i == 0:
                parent_idx = -1
            elif raw_pnt >= 0:
                parent_idx = raw_pnt // 160
                if parent_idx >= node_cnt or parent_idx == i:
                    parent_idx = 0
            else:
                parent_idx = 0

            node = SkeletonNode(idx=i, name=name, parent_idx=parent_idx, tm=tm, wtm=wtm)
            self.nodes.append(node)
            if name and name not in self.by_name:
                self.by_name[name] = node

    def is_descendant_of(self, node_idx: int, ancestor_names: Set[str]) -> bool:
        cur = node_idx
        visited = 0
        while 0 <= cur < len(self.nodes) and visited < 64:
            n = self.nodes[cur]
            if n.name in ancestor_names:
                return True
            if n.parent_idx < 0 or n.parent_idx == cur:
                break
            cur = n.parent_idx
            visited += 1
        return False


def _rot_y(deg: float) -> np.ndarray:
    rad = math.radians(deg)
    c, s = math.cos(rad), math.sin(rad)
    return np.array(
        [[c, 0, s, 0], [0, 1, 0, 0], [-s, 0, c, 0], [0, 0, 0, 1]], dtype=np.float32
    )


def _rot_z(deg: float) -> np.ndarray:
    rad = math.radians(deg)
    c, s = math.cos(rad), math.sin(rad)
    return np.array(
        [[c, -s, 0, 0], [s, c, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]], dtype=np.float32
    )


TURRET_NODE_RE = re.compile(r"^bone_turret(_\d+)?$", re.I)
TURRET_FALLBACK_RE = re.compile(r"^turret(_\d+)?$", re.I)
GUN_NODE_RE = re.compile(r"^bone_gun(_\d+)?$", re.I)
WHEEL_NODE_RE = re.compile(r"^(bone_)?wheel_[lr]_(\d+|front|back|drive|idler|top_\d+)$", re.I)


def classify_rig_nodes(skeleton: Optional[GeomNodeTree]) -> Dict[str, List[int]]:
    """Find skeleton node indices for turrets, guns, and wheels (excluding nested duplicates)."""
    # turret_sub: turrets on top of another turret; they turn along with it and can be turned on their own
    res = {"turret": [], "turret_sub": [], "gun": [], "wheel": []}
    if skeleton is None:
        return res

    def _has_ancestor_match(node_idx: int, pattern: re.Pattern) -> bool:
        cur = skeleton.nodes[node_idx].parent_idx
        steps = 0
        while 0 <= cur < len(skeleton.nodes) and steps < 64:
            if pattern.match(skeleton.nodes[cur].name.lower()):
                return True
            nxt = skeleton.nodes[cur].parent_idx
            if nxt == cur:
                break
            cur = nxt
            steps += 1
        return False

    for n in skeleton.nodes:
        low = n.name.lower()
        if TURRET_NODE_RE.match(low):
            res["turret_sub" if _has_ancestor_match(n.idx, TURRET_NODE_RE) else "turret"].append(n.idx)
        elif GUN_NODE_RE.match(low):
            if not _has_ancestor_match(n.idx, GUN_NODE_RE):
                res["gun"].append(n.idx)
        elif WHEEL_NODE_RE.match(low):
            # Prefer bone_wheel_* if present; avoid double-rotating child wheel_* when parent bone_wheel_* rotates
            parent_name = skeleton.nodes[n.parent_idx].name.lower() if 0 <= n.parent_idx < len(skeleton.nodes) else ""
            if not WHEEL_NODE_RE.match(parent_name):
                res["wheel"].append(n.idx)
    no_bone_turret = not res["turret"]
    gun_parents: Set[int] = set()
    for g in res["gun"]:
        cur, steps = skeleton.nodes[g].parent_idx, 0
        while cur >= 0 and steps < 64:
            gun_parents.add(cur)
            cur, steps = skeleton.nodes[cur].parent_idx, steps + 1
    for n in skeleton.nodes:
        # Some models call the main turret "turret_01" and only the small ones "bone_turret_02"
        if not TURRET_FALLBACK_RE.match(n.name.lower()) or not (no_bone_turret or n.idx in gun_parents):
            continue
        if not _has_ancestor_match(n.idx, TURRET_FALLBACK_RE) and not _has_ancestor_match(n.idx, TURRET_NODE_RE):
            res["turret"].append(n.idx)
    return res


Angle = Union[float, Dict[int, float]]


def _angle_of(angle: Angle, idx: int, group: List[int]) -> float:
    if isinstance(angle, dict):
        return float(angle.get(idx, 0.0))
    return float(angle) if idx in group else 0.0


def compute_posed_world_matrices(
    skeleton: Optional[GeomNodeTree],
    turret_yaw_deg: Angle = 0.0,
    gun_pitch_deg: Angle = 0.0,
    wheel_spin_deg: float = 0.0,
) -> List[np.ndarray]:
    """
    Compute world 4x4 matrix for every skeleton node given pose angles. Turret and gun angles are
    either one number for all of them or a dictionary {node index: angle}.
    """
    if skeleton is None:
        return []
    rig = classify_rig_nodes(skeleton)
    yaws = {i: _angle_of(turret_yaw_deg, i, rig["turret"]) for i in rig["turret"] + rig["turret_sub"]}
    pitches = {i: _angle_of(gun_pitch_deg, i, rig["gun"]) for i in rig["gun"]}
    wheel_set = set(rig["wheel"])

    world: List[Optional[np.ndarray]] = [None] * len(skeleton.nodes)

    def get_world(idx: int) -> np.ndarray:
        if world[idx] is not None:
            return world[idx]
        node = skeleton.nodes[idx]
        local = node.tm
        # Skeletons are mirrored, sometimes in the root and sometimes in the turret itself,
        # so the direction follows from the bind pose in model space, not from the local matrix
        sign = -1.0 if np.linalg.det(node.wtm[:3, :3]) < 0 else 1.0
        if abs(yaws.get(idx, 0.0)) > 1e-5:
            local = local @ _rot_y(yaws[idx] * sign)
        if abs(pitches.get(idx, 0.0)) > 1e-5:
            local = local @ _rot_z(pitches[idx])  # from X (forward) to Y (up), mirrored or not
        if idx in wheel_set and abs(wheel_spin_deg) > 1e-5:
            local = local @ _rot_z(-wheel_spin_deg * sign * (-1.0 if node.wtm[2, 2] < 0 else 1.0))

        if node.parent_idx < 0:
            w = local
        else:
            w = get_world(node.parent_idx) @ local
        world[idx] = w
        return w

    for i in range(len(skeleton.nodes)):
        get_world(i)
    return world  # type: ignore


# =============================================================================
# ShaderMesh & MatVData (Vertices + UVs + Indices)
# =============================================================================

@dataclass
class ShaderMeshElem:
    mat: int
    vdata: int
    vd_order_index: int
    start_v: int
    num_v: int
    start_i: int
    num_face: int
    base_vertex: int


def parse_shader_mesh(r: BinReader) -> List[ShaderMeshElem]:
    _ofs = r.u32()
    cnt = r.u32()
    r.seek(8, 1)
    stage_end = [r.u16() for _ in range(8)]
    max_mat_pass = r.i32()
    _resv = r.u32()

    if max_mat_pass < 0:
        pass
    elif stage_end[2] != 0:
        cnt += stage_end[2]

    elems = []
    for _ in range(cnt):
        _sh_ptr = r.u64()
        mat = r.u64()
        vdata = r.u64()
        vd_order_index = r.u32()
        start_v = r.u32()
        num_v = r.u32()
        start_i = r.u32()
        num_face = r.u32()
        base_vertex = r.u32()
        elems.append(
            ShaderMeshElem(
                mat=mat,
                vdata=vdata,
                vd_order_index=vd_order_index,
                start_v=start_v,
                num_v=num_v,
                start_i=start_i,
                num_face=num_face,
                base_vertex=base_vertex,
            )
        )
    return elems


# (storage_format, v_stride) -> (pos_ofs, is_short_pos, uv_ofs, uv_kind)
# uv_kind: 'none' | 'short' | 'float'
VERTEX_LAYOUT: Dict[Tuple[int, int], Tuple[int, bool, int, str]] = {
    (1, 12): (0, False, -1, "none"),
    (2, 12): (0, True, 8, "short"),
    (2, 16): (0, False, 12, "short"),
    (3, 16): (0, True, 12, "short"),
    (3, 20): (0, False, 16, "short"),
    (3, 24): (0, False, 16, "float"),
    (4, 20): (4, True, 16, "short"),
    (4, 28): (0, False, 16, "float"),
    (5, 24): (4, True, 16, "short"),
    (5, 28): (0, False, 24, "short"),
    (5, 36): (0, False, 16, "float"),
    (6, 32): (0, False, 16, "short"),
    (13, 16): (0, True, 12, "short"),
    (15, 24): (8, True, 20, "short"),
    (15, 28): (0, False, 20, "short"),
    (15, 32): (0, False, -1, "none"),
    (16, 28): (12, True, 24, "short"),
    (16, 32): (4, False, 20, "short"),
    (16, 36): (0, False, 26, "short"),
    (17, 32): (8, True, -1, "none"),
    (17, 36): (0, False, 20, "short"),
    (25, 24): (0, True, 12, "short"),
    (25, 28): (0, False, 16, "short"),
    (25, 32): (0, False, 16, "float"),
    (26, 32): (4, False, 20, "short"),
    (27, 36): (0, False, 16, "short"),
}


VDATA_I16 = 0x20
VDATA_I32 = 0x40
VDATA_PACKED_IB = 0x200

# Vertex channel types (VSDT_* >> 16) -> byte size
CHANNEL_SIZE = {
    0: 4, 1: 8, 2: 12, 3: 16, 4: 4, 5: 4, 6: 4, 7: 8, 9: 4, 10: 8, 11: 4, 12: 8,
    13: 4, 14: 4, 15: 4, 16: 8, 21: 4, 22: 8, 23: 12, 24: 16,
}
# Channel types usable as position / texture coordinate -> (numpy type, divisor)
POS_TYPES = {
    2: ("<f4", 1.0), 3: ("<f4", 1.0), 7: ("<i2", 1.0), 10: ("<i2", 32767.0),
    12: ("<u2", 65535.0), 16: ("<f2", 1.0),
}
UV_TYPES = {1: ("<f4", 1.0), 2: ("<f4", 1.0), 6: ("<i2", 4096.0), 9: ("<i2", 4096.0), 15: ("<f2", 1.0)}
MAX_COORD = 1e5
USAGE_POS = 0
USAGE_TC = 3


def parse_vertex_decl(data: bytes, ofs: int, cnt: int, stride: int) -> Optional[Tuple[int, int, int, int]]:
    """
    Read the vertex declaration stored next to the vertex data.
    Returns (pos_ofs, pos_type, uv_ofs, uv_type), uv_ofs = -1 without UVs,
    or None when the declaration is absent or does not describe this stride.
    """
    if not 0 < cnt <= 32 or ofs + cnt * 12 > len(data):
        return None
    pos = None
    uv = (-1, 0)
    cur = 0
    for i in range(cnt):
        ch_type, usage, usage_idx, stream = struct.unpack_from("<iihH", data, ofs + i * 12)
        if stream != 0:
            continue
        kind = ch_type >> 16
        if (ch_type & 0xFFFF) or kind not in CHANNEL_SIZE:
            return None
        if usage == USAGE_POS and usage_idx == 0 and pos is None:
            pos = (cur, kind)
        elif usage == USAGE_TC and usage_idx == 0 and uv[0] < 0 and kind in UV_TYPES:
            uv = (cur, kind)
        cur += CHANNEL_SIZE[kind]
    if cur != stride or pos is None or pos[1] not in POS_TYPES:
        return None
    return pos[0], pos[1], uv[0], uv[1]


def read_channel(v_bytes: bytes, cnt: int, stride: int, ofs: int, comps: int, spec: Tuple[str, float]) -> np.ndarray:
    fmt, div = spec
    dt = np.dtype({"names": ["c"], "formats": [(fmt, (comps,))], "offsets": [ofs], "itemsize": stride})
    return np.frombuffer(v_bytes, dtype=dt, count=cnt)["c"].astype(np.float32) / np.float32(div)


def decode_packed_indices(data: bytes) -> np.ndarray:
    """Decode Dagor meshopt-style LEB128 delta-coded triangle index buffer."""
    size = len(data)
    offset = 0
    buf0 = 0
    buf1 = 0
    out = []

    while offset < size:
        tri = [0, 0, 0]
        for k in range(3):
            if offset >= size:
                return np.array(out, dtype=np.uint32).reshape(-1, 3) if out else np.zeros((0, 3), dtype=np.uint32)
            v = data[offset]
            offset += 1
            if v >= 0x80:
                decoded = v & 0x7F
                shift = 7
                for _ in range(4):
                    if offset >= size:
                        break
                    b = data[offset]
                    offset += 1
                    decoded |= (b & 0x7F) << shift
                    shift += 7
                    if b < 0x80:
                        break
            else:
                decoded = v

            cur = decoded & 1
            d = (decoded >> 2) ^ (-((decoded & 2) != 0))
            if cur == 0:
                buf0 += d
                tri[k] = buf0
            else:
                buf1 += d
                tri[k] = buf1
        out.append((tri[0], tri[1], tri[2]))

    if not out:
        return np.zeros((0, 3), dtype=np.uint32)
    return np.array(out, dtype=np.uint32)


@dataclass
class GlobalVertexDataHeader:
    idx: int
    v_cnt: int
    v_stride: int
    i_packed_sz: int
    i_sz: int
    flags: int
    storage_format: int    # number of vertex channels (+10 skinned, +20 skinned without rigid data)
    decl: Optional[Tuple[int, int, int, int]] = None

    @property
    def vertex_block_sz(self) -> int:
        return self.v_cnt * self.v_stride

    @property
    def packed(self) -> bool:
        return bool(self.flags & VDATA_PACKED_IB) and self.i_sz > 0

    @property
    def index_sz(self) -> int:
        """Bytes per index in an uncompressed index buffer."""
        if self.flags & VDATA_I32 or (self.v_cnt > 65536 and not self.flags & VDATA_I16):
            return 4
        return 2

    @property
    def full_sz(self) -> int:
        return self.vertex_block_sz + (self.i_packed_sz if self.packed else self.i_sz)


def _read_lzma_vdata(r: BinReader, hdr_size: int, flag: int) -> "MatVData":
    """
    Models exported up to about 2016: LZMA stream without a stored length.
    Its size follows from the header; the reader is left at the end of the stream.
    """
    src = r.data[r.pos :]
    prop = src[0]
    lzma_filter = {
        "id": lzma.FILTER_LZMA1, "lc": prop % 9, "lp": prop // 9 % 5, "pb": prop // 45,
        "dict_size": max(4096, struct.unpack_from("<I", src, 1)[0]),
    }

    def decoder():
        return lzma.LZMADecompressor(lzma.FORMAT_RAW, filters=[lzma_filter])

    try:
        head = MatVData(BinReader(decoder().decompress(src[5:], hdr_size)), flag=flag, hdr_size=hdr_size)
        size = head.vd_start_ofs + sum(gv.full_sz for gv in head.gv_headers)

        # Python does not report where the stream ended, so find the piece that completes the output ...
        step = 65536
        dec, done, last = decoder(), 0, 5
        while done < size:
            if last >= len(src):
                raise ValueError("Damaged archive: LZMA vertex data is too short")
            done += len(dec.decompress(src[last : last + step], size - done))
            while done < size and not dec.needs_input:
                done += len(dec.decompress(b"", size - done))
            last += step
        last -= step
        # ... and decode that piece byte by byte
        dec = decoder()
        raw = bytearray(dec.decompress(src[5:last])) if last > 5 else bytearray()
        end = last
        while len(raw) < size and end < len(src):
            raw += dec.decompress(src[end : end + 1])
            end += 1
    except lzma.LZMAError as e:
        raise ValueError(f"Damaged archive: {e}") from e
    r.seek(end, 1)
    return MatVData(BinReader(bytes(raw)), flag=flag, hdr_size=hdr_size)


def read_mat_vdata(r: BinReader, hdr_field: int, flag: int) -> "MatVData":
    """Read a MatVData block. Blocks below 2 KB are stored uncompressed by the exporter."""
    if hdr_field & 0xE0000000 == 0xC0000000:
        return MatVData(decompress_dagor_block(r), flag=flag, hdr_size=hdr_field & 0x1FFFFFFF)
    if hdr_field >> 30 == 1:
        return _read_lzma_vdata(r, hdr_field & 0x3FFFFFFF, flag)
    if hdr_field & 0x80000000:
        # Even older models: the header size is negative, a zlib stream without a stored length follows
        dec = zlib.decompressobj()
        try:
            raw = dec.decompress(r.data[r.pos :])
        except zlib.error as e:
            raise ValueError(f"Damaged archive: {e}") from e
        r.seek(r.size - len(dec.unused_data), 0)
        return MatVData(BinReader(raw), flag=flag, hdr_size=0x100000000 - hdr_field)
    start = r.tell()
    mvd = MatVData(BinReader(r.data[start:]), flag=flag, hdr_size=hdr_field)
    size = mvd.vd_start_ofs if mvd.gv_headers else hdr_field
    r.seek(start + size + sum(gv.full_sz for gv in mvd.gv_headers), 0)
    return mvd


class MatVData:
    def __init__(self, reader: BinReader, flag: int = MVD_NORMAL, hdr_size: int = 0):
        self.reader = reader
        self.hdr_size = hdr_size
        self.flag = flag
        self.gv_headers: List[GlobalVertexDataHeader] = []
        self.vd_start_ofs: int = 0
        self._cache: Dict[int, Tuple[np.ndarray, np.ndarray, np.ndarray]] = {}
        self._raw_i16_cache: Dict[int, Tuple[Optional[np.ndarray], Tuple[int, int], int, bool, int, str]] = {}
        self._parse_header()

    def _parse_header(self):
        r = self.reader
        r.seek(0, 0)
        _mat_ofs = r.u32()
        _mat_cnt = r.u32()
        r.seek(8, 1)
        gvd_ofs = r.u32()
        gvd_cnt = r.u32()

        r.seek(gvd_ofs, 0)
        for i in range(gvd_cnt):
            b = r.read_block(0x20)
            v_cnt = b.u32()
            v_stride = b.u8()
            i_packed_sz = b.u24()
            i_sz = b.u32()
            i_packed_sz |= (i_sz >> 28) << 24
            i_sz &= 0x0FFFFFFF
            flags = b.u32()
            decl_ofs = b.u32()
            decl_cnt = b.u32()
            self.gv_headers.append(
                GlobalVertexDataHeader(
                    idx=i,
                    v_cnt=v_cnt,
                    v_stride=v_stride,
                    i_packed_sz=i_packed_sz,
                    i_sz=i_sz,
                    flags=flags,
                    storage_format=decl_cnt + self.flag * 10,
                    decl=parse_vertex_decl(r.data, decl_ofs, decl_cnt, v_stride),
                )
            )
        # The buffers follow the header, which may hold more than the buffer table
        self.vd_start_ofs = max(self.hdr_size, gvd_ofs + gvd_cnt * 0x20)

    def get_vertex_data(self, idx: int) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
        """Returns (verts_Nx3_f32, uvs_Nx2_f32, faces_Mx3_u32)."""
        if idx in self._cache:
            return self._cache[idx]

        gv = self.gv_headers[idx]
        ofs = self.vd_start_ofs
        for i in range(idx):
            ofs += self.gv_headers[i].full_sz

        v_sz = gv.vertex_block_sz
        v_bytes = self.reader.data[ofs : ofs + v_sz]
        i_bytes = self.reader.data[ofs + v_sz : ofs + gv.full_sz]

        key = (gv.storage_format, gv.v_stride)
        if gv.decl is not None and gv.v_cnt > 0:
            # The file says exactly where everything is: no guessing needed
            p_ofs, p_type, u_ofs, u_type = gv.decl
            verts = read_channel(v_bytes, gv.v_cnt, gv.v_stride, p_ofs, 3, POS_TYPES[p_type])
            if u_ofs >= 0:
                uvs = read_channel(v_bytes, gv.v_cnt, gv.v_stride, u_ofs, 2, UV_TYPES[u_type])
            else:
                uvs = np.zeros((gv.v_cnt, 2), dtype=np.float32)
            res = (verts, uvs, self._decode_faces(gv, i_bytes))
            self._cache[idx] = res
            return res

        if key in VERTEX_LAYOUT:
            pos_ofs, is_short, uv_ofs, uv_kind = VERTEX_LAYOUT[key]
        else:
            pos_ofs = 0
            is_short = gv.v_stride <= 16 and gv.storage_format in (2, 3, 13)
            uv_ofs, uv_kind = -1, "none"

        if gv.v_cnt == 0:
            verts = np.zeros((0, 3), dtype=np.float32)
            uvs = np.zeros((0, 2), dtype=np.float32)
            raw_i16 = None
        else:
            if is_short:
                if gv.v_stride >= 8 and (gv.v_stride % 2 == 0):
                    raw_i16 = np.frombuffer(v_bytes, dtype="<i2", count=gv.v_cnt * (gv.v_stride // 2)).reshape(
                        gv.v_cnt, gv.v_stride // 2
                    )
                    c0 = pos_ofs // 2
                    verts = raw_i16[:, c0 : c0 + 3].astype(np.float32) / 32768.0
                else:
                    raw_i16 = None
                    dt = np.dtype(
                        {
                            "names": ["x", "y", "z"],
                            "formats": ["<i2", "<i2", "<i2"],
                            "offsets": [pos_ofs, pos_ofs + 2, pos_ofs + 4],
                            "itemsize": gv.v_stride,
                        }
                    )
                    arr = np.frombuffer(v_bytes, dtype=dt, count=gv.v_cnt)
                    verts = np.column_stack((arr["x"], arr["y"], arr["z"])).astype(np.float32) / 32768.0
            else:
                raw_i16 = None
                dt = np.dtype(
                    {
                        "names": ["x", "y", "z"],
                        "formats": ["<f4", "<f4", "<f4"],
                        "offsets": [pos_ofs, pos_ofs + 4, pos_ofs + 8],
                        "itemsize": gv.v_stride,
                    }
                )
                arr = np.frombuffer(v_bytes, dtype=dt, count=gv.v_cnt)
                verts = np.column_stack((arr["x"], arr["y"], arr["z"])).astype(np.float32)

            if uv_kind == "short" and uv_ofs >= 0 and uv_ofs + 4 <= gv.v_stride:
                udt = np.dtype(
                    {
                        "names": ["u", "v"],
                        "formats": ["<i2", "<i2"],
                        "offsets": [uv_ofs, uv_ofs + 2],
                        "itemsize": gv.v_stride,
                    }
                )
                uarr = np.frombuffer(v_bytes, dtype=udt, count=gv.v_cnt)
                u = uarr["u"].astype(np.float32) / 4096.0
                v = uarr["v"].astype(np.float32) / 4096.0
                uvs = np.column_stack((u, v)).astype(np.float32)
            elif uv_kind == "float" and uv_ofs >= 0 and uv_ofs + 8 <= gv.v_stride:
                udt = np.dtype(
                    {
                        "names": ["u", "v"],
                        "formats": ["<f4", "<f4"],
                        "offsets": [uv_ofs, uv_ofs + 4],
                        "itemsize": gv.v_stride,
                    }
                )
                uarr = np.frombuffer(v_bytes, dtype=udt, count=gv.v_cnt)
                uvs = np.column_stack((uarr["u"], uarr["v"])).astype(np.float32)
            else:
                uvs = np.zeros((gv.v_cnt, 2), dtype=np.float32)

        faces = self._decode_faces(gv, i_bytes)

        self._raw_i16_cache[idx] = (raw_i16, key, pos_ofs, is_short, uv_ofs, uv_kind)
        self._cache[idx] = (verts, uvs, faces)
        return verts, uvs, faces

    @staticmethod
    def _decode_faces(gv: GlobalVertexDataHeader, i_bytes: bytes) -> np.ndarray:
        if gv.packed:
            return decode_packed_indices(i_bytes[1 : max(1, gv.i_packed_sz - 4)])
        face_cnt = gv.i_sz // (gv.index_sz * 3)
        if face_cnt == 0:
            return np.zeros((0, 3), dtype=np.uint32)
        fmt = "<u4" if gv.index_sz == 4 else "<u2"
        return np.frombuffer(i_bytes, dtype=fmt, count=face_cnt * 3).reshape(-1, 3).astype(np.uint32)

    def extract_elem_verts_uvs(self, idx: int, used_v: np.ndarray) -> Tuple[np.ndarray, np.ndarray]:
        """
        Extract (verts, uvs) for a single ShaderMeshElem's vertex subset.
        Resolves SHORT4N pos_ofs/uv_ofs PER-ELEM via majority W==32767 consensus so:
          - Ships (5,24): pos_ofs=4, uv_ofs=16 with ZERO coincidental tangent spikes!
          - Tank camo nets (5,24): pos_ofs=8, uv_ofs=4!
          - Tracks vs ammo/mudflaps packed in the same (15,24): tracks pos_ofs=8/uv=20, ammo pos_ofs=0/uv=12!
        """
        verts, uvs, _faces = self.get_vertex_data(idx)
        meta = self._raw_i16_cache.get(idx)
        if not meta or meta[0] is None or len(used_v) == 0:
            return verts[used_v], uvs[used_v]

        raw_i16, key, def_pos, _is_short, def_uv, uv_kind = meta
        v_stride = self.gv_headers[idx].v_stride
        # Sample up to 64 vertices evenly across this elem
        step = max(1, len(used_v) // 64)
        sample = raw_i16[used_v[::step]]

        def_ratio = float(np.mean(sample[:, (def_pos // 2) + 3] == 32767))
        if def_ratio >= 0.95:
            return verts[used_v], uvs[used_v]

        best_pos = def_pos
        best_ratio = def_ratio
        for cand in (0, 4, 8, 12, 16):
            if cand == def_pos or cand + 8 > v_stride:
                continue
            r = float(np.mean(sample[:, (cand // 2) + 3] == 32767))
            if r > best_ratio + 0.15 and r >= 0.85:
                best_ratio = r
                best_pos = cand

        if best_pos == def_pos:
            return verts[used_v], uvs[used_v]

        sub = raw_i16[used_v]
        c0 = best_pos // 2
        out_v = sub[:, c0 : c0 + 3].astype(np.float32) / 32768.0

        # Resolve paired UV offset for alternate SHORT4N declarations
        alt_uv = def_uv
        if key == (5, 24) and best_pos == 8:
            alt_uv = 4
        elif key == (5, 24) and best_pos == 4:
            alt_uv = 16
        elif key == (15, 24) and best_pos == 0:
            alt_uv = 12
        elif key == (15, 24) and best_pos == 8:
            alt_uv = 20

        if uv_kind == "short" and alt_uv >= 0 and alt_uv + 4 <= v_stride:
            uc = alt_uv // 2
            out_u = sub[:, uc : uc + 2].astype(np.float32) / 4096.0
        else:
            out_u = uvs[used_v]
        return out_v, out_u


# =============================================================================
# DynModel
# =============================================================================

WEAPON_PART_RE = re.compile(
    r"(pylon|lau_|bru_|ter_|mer_|aero_|launcher|gunpod|drop_tank|ptb|litening|lantirn|adater|adapter|bomb|missile|rocket|_pod\b)",
    re.I,
)


def classify_part_category(name: str, is_turret_child: bool) -> str:
    low = name.lower()
    if "track" in low:
        return "track"
    if "wheel" in low or "roller" in low or "tire" in low:
        return "wheel"
    if WEAPON_PART_RE.search(low):
        return "weapon"
    if "gun" in low or "barrel" in low or "mg_" in low or "cannon" in low or "mantlet" in low:
        return "gun"
    if "optic" in low or "sight" in low or "lantern" in low or "lamp" in low or "glass" in low:
        return "optic"
    if "turret" in low or is_turret_child:
        return "turret"
    if "decor" in low or "antenna" in low or "cable" in low or "tool" in low:
        return "decor"
    return "hull"


@dataclass
class MeshPart:
    name: str
    vertices: np.ndarray   # (N, 3) float32 in local node space (or world space if skinned)
    uvs: np.ndarray        # (N, 2) float32
    faces: np.ndarray      # (M, 3) uint32
    wtm: np.ndarray        # (4, 4) float32 bind-pose world transform matrix
    node_idx: int = -1     # index into skeleton.nodes (-1 if skinned or unattached)
    skinned: bool = False
    category: str = "hull" # hull | turret | gun | track | wheel | optic | decor
    in_turret: bool = False
    mat_idx: int = -1      # exact index into dynModelDesc matR (rigid) or matS (skinned)


@dataclass
class ParsedModel:
    name: str
    lod_count: int
    lod_index: int
    parts: List[MeshPart]
    skeleton: Optional[GeomNodeTree]
    rig_nodes: Dict[str, List[int]]
    bbox_min: Tuple[float, float, float]
    bbox_max: Tuple[float, float, float]


class DynModelParser:
    def __init__(self, name: str, data: bytes, skeleton: Optional[GeomNodeTree] = None):
        self.name = name
        self.skeleton = skeleton
        self.mvd: Optional[MatVData] = None
        self.mvd_hdr_flag: bool = False
        self.lod_count: int = 0
        self.bpC254 = (0.0, 0.0, 0.0, 0.0)
        self.bpC255 = (1.0, 1.0, 1.0, 1.0)
        self.occ: List[Tuple[int, float]] = []
        self.node_names: List[str] = []
        self.skin_nodes: Dict[int, int] = {}
        self.lods: List[dict] = []
        self.skinned_mvd: Optional[MatVData] = None
        self.skinned_lods: List[dict] = []

        self._parse(BinReader(data))

    def _parse(self, r: BinReader):
        lod_hdr_sz = r.u32()
        tex_cnt = r.u32()
        mat_cnt = r.u32()
        vdata_num = r.u32()
        num = r.u32()
        self.mvd_hdr_flag = bool(num & 0xC0000000)

        if not (tex_cnt == 0xFFFFFFFF and mat_cnt == 0xFFFFFFFF):
            tex_map_sz = r.u32()
            r.seek(tex_map_sz, 1)

        mvd = read_mat_vdata(r, num, MVD_NORMAL)
        if vdata_num:
            self.mvd = mvd

        if num >> 30 == 1:
            # The LZMA encoder leaves a few flush bytes behind. The LOD table starts with its own
            # offset and count, so its position can be verified.
            for p in range(max(0, r.pos - 8), min(r.pos + 16, r.size - 8)):
                table_ofs, n = struct.unpack_from("<II", r.data, p)
                if 0 < n <= 32 and table_ofs + n * 16 == lod_hdr_sz:
                    r.seek(p)
                    break
        block_sz = r.u32()
        md = r.read_block(block_sz - 4)
        self.lod_count = md.u32()
        md.seek(8, 1)
        _bbox_min = md.unpack("<fff")
        _bbox_max = md.unpack("<fff")
        if block_sz > 0x28:
            self.bpC254 = md.unpack("<ffff")
            self.bpC255 = md.unpack("<ffff")
        else:
            self.bpC254 = (0.0, 0.0, 0.0, 0.0)
            self.bpC255 = (1.0, 1.0, 1.0, 1.0)

        for _ in range(self.lod_count):
            occ_sz, occ_dist = r.unpack("<Qf")
            r.seek(4, 1)
            self.occ.append((occ_sz, occ_dist))

        # Scene nodes
        sn_block = r.read_block(r.u32())
        indices_ofs = sn_block.u32()
        name_cnt = sn_block.u32()
        sn_block.seek(8, 1)
        _skin_nodes_ofs = sn_block.u32()
        skin_node_cnt = sn_block.u32()
        sn_block.seek(8, 1)

        name_map_data = sn_block.read(indices_ofs - 0x20)
        name_map = []
        if name_cnt > 0:
            prev = sn_block.u64() - 0x20
            for i in range(name_cnt):
                nxt = len(name_map_data) if (i + 1 == name_cnt) else (sn_block.u64() - 0x20)
                raw_name = name_map_data[prev:nxt]
                nul = raw_name.find(b"\x00")
                if nul >= 0:
                    raw_name = raw_name[:nul]
                name_map.append(raw_name.decode("utf-8", errors="replace"))
                prev = nxt
        self.node_names = name_map

        self.skin_nodes = {}
        for i in range(skin_node_cnt):
            nid = sn_block.u16()
            self.skin_nodes[nid] = i

        # LODs
        for lod_idx in range(self.lod_count):
            ofs = r.tell()
            rigid_ofs = r.u32()
            rigid_cnt = r.u32()
            r.seek(8, 1)
            _skin_ofs = r.u32()
            skin_cnt = r.u32()
            r.seek(8, 1)

            rigids = []
            mesh_sizes = []
            r.seek(ofs + rigid_ofs)
            for _ in range(rigid_cnt):
                if rigid_ofs == 0x20:
                    size, _x, _y, _z, _rad, node_id, _resv = r.unpack("<Q4fII")
                    sizes = [size]
                else:
                    # Older models (until about 2019) list the meshes in a table of their own
                    tab_ofs, tab_cnt, _p, _x, _y, _z, _rad, node_id, _resv = r.unpack("<IIQ4fII")
                    sizes = [struct.unpack_from("<Q", r.data, ofs + tab_ofs + 16 * k)[0] for k in range(tab_cnt)]
                for size in sizes:
                    rigids.append(node_id)
                    mesh_sizes.append(size & 0x3FFFFFFF)  # the top bits are flags

            r.seek(ofs + self.occ[lod_idx][0])
            shader_meshes = [parse_shader_mesh(r.read_block(sz)) for sz in mesh_sizes]
            self.lods.append({"rigids": rigids, "skin_cnt": skin_cnt, "shader_meshes": shader_meshes})

        # Optional SkinnedMeshResource (tracks, flexible cables, antennas, mudguards)
        if any(lod["skin_cnt"] for lod in self.lods) and r.tell() + 8 < r.size:
            cnt = r.u32()
            if cnt >= 1:
                sm_block = r.read_block(r.u32())
                self._parse_skinned_mesh(sm_block)

    def _parse_skinned_mesh(self, r: BinReader):
        # One entry per supported bone limit; the first one is what the game uses on PC
        _max_bones = r.u32()
        data_ofs = r.u32()
        r.seek(data_ofs, 1)
        _tex_cnt = r.u32()  # textures are shared with the rigid meshes, no name table here
        _mat_cnt = r.u32()
        _vd_cnt = r.u32()
        hdr_field = r.u32()

        flag = MVD_SKINNED if self.mvd_hdr_flag else MVD_SKINNED_FLAG
        self.skinned_mvd = read_mat_vdata(r, hdr_field, flag)

        rest = r.read()
        if not rest:
            return
        skins_raw = None
        # Up to a few flush bytes of an LZMA stream may come first
        for p in range(17 if hdr_field >> 30 == 1 else 1):
            if rest[p : p + 1] == b"\x78":
                try:
                    skins_raw = zlib.decompressobj().decompress(rest[p:])
                    break
                except zlib.error:
                    continue
        if skins_raw is None:
            return
        skins = BinReader(skins_raw)

        for lod in self.lods:
            skin_cnt = lod["skin_cnt"]
            skin_nodes = [skins.u32() for _ in range(skin_cnt)]
            sizes = [skins.u64() & 0xBFFFFFFF for _ in range(skin_cnt)]
            meshes = []
            for sz in sizes:
                mb = skins.read_block(sz)
                # Exact 56-byte SkinnedMesh header before embedded ShaderMesh:
                # boneOrgTm(16) + matTab(16) + boneNodeId(8) + shMat(8) + workData(8) = 56
                mb.seek(56, 0)
                meshes.append(parse_shader_mesh(mb))
            self.skinned_lods.append({"skin_nodes": skin_nodes, "meshes": meshes})

    def _extract_elems(
        self, mvd: MatVData, elems: List[ShaderMeshElem]
    ) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
        """Extract compact (verts_Nx3, uvs_Nx2, faces_Mx3) for a list of ShaderMeshElem."""
        all_verts = []
        all_uvs = []
        all_faces = []
        vert_offset = 0

        scale = np.array(self.bpC255[:3], dtype=np.float32)
        offset = np.array(self.bpC254[:3], dtype=np.float32)

        for elem in elems:
            if elem.num_face == 0 or elem.vdata >= len(mvd.gv_headers):
                continue
            verts, uvs, faces = mvd.get_vertex_data(elem.vdata)
            start_f = elem.start_i // 3
            end_f = start_f + elem.num_face
            if start_f >= len(faces):
                continue
            sub_faces = faces[start_f:end_f]
            if len(sub_faces) == 0:
                continue

            if elem.base_vertex != 0:
                sub_faces = sub_faces + np.uint32(elem.base_vertex)

            max_v = len(verts)
            valid_mask = (
                (sub_faces[:, 0] < max_v)
                & (sub_faces[:, 1] < max_v)
                & (sub_faces[:, 2] < max_v)
            )
            sub_faces = sub_faces[valid_mask]
            # Some community models contain broken vertices (NaN or astronomically far away)
            usable = (np.abs(verts) < MAX_COORD).all(axis=1)
            if not usable.all():
                sub_faces = sub_faces[usable[sub_faces].all(axis=1)]
            if len(sub_faces) == 0:
                continue

            used_v, inverse = np.unique(sub_faces.ravel(), return_inverse=True)
            ev, eu = mvd.extract_elem_verts_uvs(elem.vdata, used_v)
            compact_verts = ev * scale + offset
            # Reflect Z -> -Z to convert Dagor Left-Handed geometry to Right-Handed (fixes mirrored text/decals!)
            compact_verts[:, 2] = -compact_verts[:, 2]
            compact_uvs = eu
            compact_faces = inverse.reshape(-1, 3).astype(np.uint32) + np.uint32(vert_offset)

            all_verts.append(compact_verts)
            all_uvs.append(compact_uvs)
            all_faces.append(compact_faces)
            vert_offset += len(compact_verts)

        if not all_verts:
            return (
                np.zeros((0, 3), dtype=np.float32),
                np.zeros((0, 2), dtype=np.float32),
                np.zeros((0, 3), dtype=np.uint32),
            )
        return np.vstack(all_verts), np.vstack(all_uvs), np.vstack(all_faces)

    def build_lod(self, lod_index: int = 0) -> ParsedModel:
        if lod_index < 0 or lod_index >= self.lod_count:
            lod_index = 0

        rig_nodes = classify_rig_nodes(self.skeleton)
        turret_node_names: Set[str] = set()
        if self.skeleton:
            for tidx in rig_nodes["turret"]:
                turret_node_names.add(self.skeleton.nodes[tidx].name)

        parts: List[MeshPart] = []
        identity = np.eye(4, dtype=np.float32)

        # Rigid parts (grouped cleanly by exact ShaderMesh elem.mat so every sub-mesh gets its real game material!)
        if self.mvd is not None and lod_index < len(self.lods):
            lod = self.lods[lod_index]
            for rigid_node_id, elems in zip(lod["rigids"], lod["shader_meshes"]):
                name_idx = self.skin_nodes.get(rigid_node_id)
                if name_idx is not None and name_idx < len(self.node_names):
                    node_name = self.node_names[name_idx]
                else:
                    node_name = f"node_{rigid_node_id}"

                wtm = identity
                skel_idx = -1
                in_turret = False
                if self.skeleton is not None:
                    skel_node = self.skeleton.by_name.get(node_name)
                    if skel_node is not None:
                        wtm = skel_node.wtm
                        skel_idx = skel_node.idx
                        in_turret = self.skeleton.is_descendant_of(skel_idx, turret_node_names)

                cat = classify_part_category(node_name, in_turret)

                mat_groups: Dict[int, List[ShaderMeshElem]] = {}
                for el in elems:
                    if el.num_face > 0:
                        mat_groups.setdefault(int(el.mat), []).append(el)

                ordered_mats = sorted(mat_groups.keys(), key=lambda m: -sum(e.num_face for e in mat_groups[m]))
                for sub_i, m_id in enumerate(ordered_mats):
                    verts, uvs, faces = self._extract_elems(self.mvd, mat_groups[m_id])
                    if len(faces) == 0:
                        continue
                    part_name = node_name if sub_i == 0 else f"{node_name}#m{m_id}"
                    parts.append(
                        MeshPart(
                            name=part_name,
                            vertices=verts,
                            uvs=uvs,
                            faces=faces,
                            wtm=wtm,
                            node_idx=skel_idx,
                            skinned=False,
                            category=cat,
                            in_turret=in_turret,
                            mat_idx=m_id,
                        )
                    )

        # Skinned parts (tracks, antennas, flexible parts) grouped cleanly by elem.mat
        if self.skinned_mvd is not None and lod_index < len(self.skinned_lods):
            slod = self.skinned_lods[lod_index]
            for skin_node_id, elems in zip(slod["skin_nodes"], slod["meshes"]):
                name_idx = self.skin_nodes.get(skin_node_id)
                if name_idx is not None and name_idx < len(self.node_names):
                    node_name = self.node_names[name_idx]
                else:
                    node_name = f"skin_{skin_node_id}"

                in_turret = False
                attach_node = None
                if self.skeleton is not None:
                    skel_node = self.skeleton.by_name.get(node_name)
                    if skel_node is not None:
                        in_turret = self.skeleton.is_descendant_of(skel_node.idx, turret_node_names)
                        # Attach turret/gun skinned parts (e.g. gun_mask, ex_decor_01, ammo, antennas)
                        # to their skeleton node so they rotate cleanly with turret & gun!
                        if in_turret or any(k in node_name.lower() for k in ("gun", "turret")):
                            attach_node = skel_node

                cat = classify_part_category(node_name, in_turret)
                mat_groups: Dict[int, List[ShaderMeshElem]] = {}
                for el in elems:
                    if el.num_face > 0:
                        mat_groups.setdefault(int(el.mat), []).append(el)

                ordered_mats = sorted(mat_groups.keys(), key=lambda m: -sum(e.num_face for e in mat_groups[m]))
                for sub_i, m_id in enumerate(ordered_mats):
                    verts, uvs, faces = self._extract_elems(self.skinned_mvd, mat_groups[m_id])
                    if len(faces) == 0:
                        continue
                    part_name = node_name if sub_i == 0 else f"{node_name}#m{m_id}"
                    part_wtm = identity
                    part_node_idx = -1
                    is_skinned = True
                    if attach_node is not None and cat != "track":
                        try:
                            inv_wtm = np.linalg.inv(attach_node.wtm).astype(np.float32)
                            verts = transform_vertices(verts, inv_wtm)
                            part_wtm = attach_node.wtm
                            part_node_idx = attach_node.idx
                            is_skinned = False
                        except np.linalg.LinAlgError:
                            pass
                    parts.append(
                        MeshPart(
                            name=part_name,
                            vertices=verts,
                            uvs=uvs,
                            faces=faces,
                            wtm=part_wtm,
                            node_idx=part_node_idx,
                            skinned=is_skinned,
                            category=cat,
                            in_turret=in_turret,
                            mat_idx=m_id,
                        )
                    )

        # Part names are the key for hiding and exporting parts, so they must be unique
        seen_names: Set[str] = set()
        for p in parts:
            base, n = p.name, 2
            while p.name in seen_names:
                p.name = f"{base}~{n}"
                n += 1
            seen_names.add(p.name)

        # Compute bind-pose bounding box
        bmin = np.array([np.inf, np.inf, np.inf], dtype=np.float32)
        bmax = np.array([-np.inf, -np.inf, -np.inf], dtype=np.float32)
        for p in parts:
            if len(p.vertices) == 0:
                continue
            v_world = transform_vertices(p.vertices, p.wtm)
            bmin = np.minimum(bmin, v_world.min(axis=0))
            bmax = np.maximum(bmax, v_world.max(axis=0))

        if not np.all(np.isfinite(bmin)):
            bmin = np.zeros(3, dtype=np.float32)
            bmax = np.zeros(3, dtype=np.float32)

        return ParsedModel(
            name=self.name,
            lod_count=self.lod_count,
            lod_index=lod_index,
            parts=parts,
            skeleton=self.skeleton,
            rig_nodes=rig_nodes,
            bbox_min=(float(bmin[0]), float(bmin[1]), float(bmin[2])),
            bbox_max=(float(bmax[0]), float(bmax[1]), float(bmax[2])),
        )


def transform_vertices(verts: np.ndarray, wtm: np.ndarray) -> np.ndarray:
    """Apply 4x4 row-major transform matrix to (N, 3) vertices."""
    rot = wtm[:3, :3]
    trans = wtm[:3, 3]
    return verts @ rot.T + trans


# =============================================================================
# GRP2 Archive Reader
# =============================================================================

# GRP3 only stores the reference table differently, which is not needed here
GRP_MAGICS = (b"GRP2", b"GRP3")


@dataclass
class GrpEntry:
    name: str
    class_id: int
    offset: int
    size: int
    res_id: int


class GrpArchive:
    def __init__(self, filepath: str):
        self.filepath = filepath
        with open(filepath, "rb") as f:
            self.data = f.read()
        self.entries: List[GrpEntry] = []
        self.by_name: Dict[str, GrpEntry] = {}
        self._parse_header()

    def _parse_header(self):
        r = BinReader(self.data)
        magic = r.read(4)
        if magic not in GRP_MAGICS:
            raise ValueError(f"Not a GRP2 file: {magic!r}")
        _rest_sz = r.u32()
        _full_sz = r.u32()
        _data_sz = r.u32()

        name_tbl_ofs = r.u32()
        name_cnt = r.u32()
        r.seek(8, 1)

        res_tbl_ofs = r.u32()
        res_cnt = r.u32()

        names: List[str] = []
        r.seek(name_tbl_ofs, 0)
        name_offsets = [r.u32() for _ in range(name_cnt)]
        for nofs in name_offsets:
            names.append(r.read_cstr_at(nofs) if nofs < len(self.data) else "")

        raw_entries = []
        r.seek(res_tbl_ofs, 0)
        for _ in range(res_cnt):
            class_id = r.u32()
            offset = r.u32()
            res_id = r.u32() & 0xFFFF  # upper half is reserved
            if offset == 0:
                continue  # listed, but stored in another pack
            name = names[res_id] if res_id < len(names) else f"res_{res_id}"
            raw_entries.append((name, class_id, offset, res_id))

        sorted_offsets = sorted(set([e[2] for e in raw_entries] + [len(self.data)]))
        next_ofs_map = {sorted_offsets[i]: sorted_offsets[i + 1] for i in range(len(sorted_offsets) - 1)}

        for name, class_id, offset, res_id in raw_entries:
            end_ofs = next_ofs_map.get(offset, len(self.data))
            entry = GrpEntry(
                name=name,
                class_id=class_id,
                offset=offset,
                size=end_ofs - offset,
                res_id=res_id,
            )
            self.entries.append(entry)
            self.by_name[name] = entry

    def list_dynmodels(self) -> List[str]:
        return [e.name for e in self.entries if e.class_id == CLASS_DYN_MODEL]

    @staticmethod
    def list_dynmodel_entries_fast(filepath: str) -> List[Tuple[str, int, bool]]:
        """
        Header-only fast scanner for huge packed GRP2 archives (e.g. air.grp, heliaircrafts.grp).
        Reads only the header/name/resource tables (~200 KB) instead of the entire 200+ MB file.
        Returns list of (name, byte_size, has_skeleton).
        """
        file_sz = os.path.getsize(filepath)
        with open(filepath, "rb") as f:
            head = f.read(48)
            if len(head) < 40 or head[:4] not in GRP_MAGICS:
                return []
            name_tbl_ofs, name_cnt = struct.unpack_from("<II", head, 16)
            res_tbl_ofs, res_cnt = struct.unpack_from("<II", head, 32)
            # Determine byte span covering name table, string pool, and res table
            # Read up to the first resource offset (or min(file_sz, res_tbl_ofs + res_cnt * 12 + 65536))
            f.seek(res_tbl_ofs)
            res_raw = f.read(res_cnt * 12)
            raw_entries = []
            min_data_ofs = file_sz
            for i in range(res_cnt):
                cid, ofs, rid = struct.unpack_from("<III", res_raw, i * 12)
                rid &= 0xFFFF
                if ofs == 0:
                    continue
                raw_entries.append((cid, ofs, rid))
                if ofs < min_data_ofs:
                    min_data_ofs = ofs

            f.seek(name_tbl_ofs)
            name_ofs_raw = f.read(name_cnt * 4)
            name_offsets = struct.unpack(f"<{name_cnt}I", name_ofs_raw) if name_cnt else ()
            valid_ofs = [o for o in name_offsets if o < file_sz]
            str_start = min(valid_ofs) if valid_ofs else 0
            str_end = min(file_sz, max(min_data_ofs, (max(valid_ofs) + 256) if valid_ofs else 0))
            f.seek(str_start)
            str_buf = f.read(max(0, str_end - str_start))

        names: List[str] = []
        for nofs in name_offsets:
            rel = nofs - str_start
            if 0 <= rel < len(str_buf):
                end = str_buf.find(b"\x00", rel)
                if end < 0:
                    end = len(str_buf)
                names.append(str_buf[rel:end].decode("utf-8", errors="replace"))
            else:
                names.append("")

        sorted_offsets = sorted(set([e[1] for e in raw_entries] + [file_sz]))
        next_ofs_map = {sorted_offsets[i]: sorted_offsets[i + 1] for i in range(len(sorted_offsets) - 1)}

        all_names = set()
        dyn_list = []
        for cid, ofs, rid in raw_entries:
            name = names[rid] if rid < len(names) else f"res_{rid}"
            all_names.add(name)
            if cid == CLASS_DYN_MODEL:
                sz = next_ofs_map.get(ofs, file_sz) - ofs
                dyn_list.append((name, sz))

        return [(name, sz, f"{name}_skeleton" in all_names) for name, sz in dyn_list]

    def load_dynmodel(self, model_name: Optional[str] = None, lod_index: int = 0) -> ParsedModel:
        dyn_entries = [e for e in self.entries if e.class_id == CLASS_DYN_MODEL]
        if not dyn_entries:
            raise ValueError(f"No DynModel resources found in {self.filepath}")

        target = None
        if model_name:
            for e in dyn_entries:
                if e.name == model_name:
                    target = e
                    break
        if target is None:
            for e in dyn_entries:
                if not e.name.endswith("_dmg") and not e.name.endswith("_xray"):
                    target = e
                    break
            if target is None:
                target = dyn_entries[0]

        skeleton = None
        # Damaged/x-ray variants may share the skeleton of the intact model
        base_name = re.sub(r"_(dmg|xray)$", "", target.name)
        skel_entry = next(
            (
                e
                for e in (self.by_name.get(f"{target.name}_skeleton"), self.by_name.get(f"{base_name}_skeleton"))
                if e is not None and e.class_id == CLASS_GEOM_NODE_TREE
            ),
            None,
        )
        if skel_entry:
            skel_bytes = self.data[skel_entry.offset : skel_entry.offset + skel_entry.size]
            skeleton = GeomNodeTree(skel_bytes)

        model_bytes = self.data[target.offset : target.offset + target.size]
        parser = DynModelParser(target.name, model_bytes, skeleton=skeleton)
        return parser.build_lod(lod_index=lod_index)
