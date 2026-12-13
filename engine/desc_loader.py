"""
Dagor Engine dynModelDesc.bin Parser.
Reads the game's resource descriptor DataBlock to resolve exact per-material
shader classes, alpha-test flags, and exact texture asset names (t0 diffuse,
t1 camo, t3 AO) for every rigid (matR) and skinned (matS) sub-mesh.
"""

from __future__ import annotations

import os
import struct
from typing import Dict, List, Optional

from .grp_parser import BinReader, DaKernel


def _decode_vlq(r: BinReader, max_shift: int = 35) -> int:
    val = 0
    shift = 0
    while shift < max_shift:
        b = r.u8()
        val |= (b & 0x7F) << shift
        if (b & 0x80) == 0:
            break
        shift += 7
    return val


def _read_cstr(buf: bytes, pos: int) -> str:
    end = buf.find(b"\x00", pos)
    if end < 0:
        end = len(buf)
    return buf[pos:end].decode("utf-8", errors="replace")


class DynModelDescIndex:
    """Fast lazy lookup for model material definitions from dynModelDesc.bin."""

    def __init__(self, game_root: str):
        self.game_root = game_root
        self._names: List[str] = []
        self._name_to_id: Dict[str, int] = {}
        self._blocks: List[tuple] = []
        self._params_data: bytes = b""
        self._params_bytes: bytes = b""
        self._root_map: Dict[int, int] = {}  # name_id (1-based) -> block_idx
        self._cache: Dict[str, dict] = {}
        self._loaded = False
        self._load()

    def _load(self):
        desc_path = os.path.join(self.game_root, "content", "base", "res", "dynModelDesc.bin")
        if not os.path.isfile(desc_path):
            return
        try:
            with open(desc_path, "rb") as f:
                raw = f.read()
            if len(raw) < 8 or raw[0] != 2:
                return
            comp_sz = raw[1] | (raw[2] << 8) | (raw[3] << 16)
            dec = DaKernel.zstd_decompress(raw[4 : 4 + comp_sz])
            r = BinReader(dec)
            _magic = r.u8()
            _names_cnt = _decode_vlq(r)
            names_sz = _decode_vlq(r)
            names_raw = r.read(names_sz)[2:]
            self._names = names_raw.decode("utf-8", errors="replace").split("\x00")[:-1]
            self._name_to_id = {n: i + 1 for i, n in enumerate(self._names)}

            blocks_cnt = _decode_vlq(r)
            params_cnt = _decode_vlq(r)
            data_sz = _decode_vlq(r)
            self._params_data = r.read(data_sz)
            self._params_bytes = r.read(params_cnt * 8)

            blocks = []
            ofs = 0
            for _ in range(blocks_cnt):
                nid = _decode_vlq(r) - 1
                pc = _decode_vlq(r)
                bc = _decode_vlq(r)
                fb = _decode_vlq(r) if bc != 0 else 0
                blocks.append((nid, pc, bc, fb, ofs))
                ofs += pc * 8
            self._blocks = blocks

            if blocks:
                _, _, root_bc, root_fb, _ = blocks[0]
                for idx in range(root_fb, root_fb + root_bc):
                    self._root_map[blocks[idx][0]] = idx
            self._loaded = True
        except Exception:
            self._loaded = False

    def get_model_materials(self, model_name: str) -> Optional[dict]:
        """Return {'tex': [...], 'matR': [...], 'matS': [...]} for a DynModel name."""
        if not self._loaded:
            return None
        if model_name in self._cache:
            return self._cache[model_name]

        nid = self._name_to_id.get(model_name)
        if nid is None:
            return None
        bidx = self._root_map.get(nid)
        if bidx is None:
            return None

        _, _, bc, fb, _ = self._blocks[bidx]
        tex_list: List[str] = []
        mat_r: List[dict] = []
        mat_s: List[dict] = []

        # First pass: read tex list
        for cidx in range(fb, fb + bc):
            cnid, cpc, _cbc, _cfb, cofs = self._blocks[cidx]
            if 0 < cnid <= len(self._names) and self._names[cnid - 1] == "tex":
                for p in range(cpc):
                    _fl, val = struct.unpack_from("<II", self._params_bytes, cofs + p * 8)
                    tex_list.append(_read_cstr(self._params_data, val))
                break

        # Second pass: read matR and matS
        for cidx in range(fb, fb + bc):
            cnid, _cpc, cbc, cfb, _cofs = self._blocks[cidx]
            if not (0 < cnid <= len(self._names)):
                continue
            cname = self._names[cnid - 1]
            if cname not in ("matR", "matS"):
                continue
            target_list = mat_r if cname == "matR" else mat_s
            for midx in range(cfb, cfb + cbc):
                _mnid, mpc, _mbc, _mfb, mofs = self._blocks[midx]
                cls_name = ""
                par_str = ""
                t0 = ""
                t1 = ""
                t2 = ""
                t3 = ""
                for p in range(mpc):
                    fl, val = struct.unpack_from("<II", self._params_bytes, mofs + p * 8)
                    pid = (fl & 0x0FFFFFF) - 1
                    if not (0 <= pid < len(self._names)):
                        continue
                    pname = self._names[pid]
                    ptype = fl & 0xF000000
                    if ptype == 0x1000000:
                        sval = _read_cstr(self._params_data, val)
                        if pname == "cls":
                            cls_name = sval
                        elif pname == "par":
                            par_str = sval
                    elif ptype == 0x2000000 and val < len(tex_list):
                        if pname == "t0":
                            t0 = tex_list[val]
                        elif pname == "t1":
                            t1 = tex_list[val]
                        elif pname == "t2":
                            t2 = tex_list[val]
                        elif pname == "t3":
                            t3 = tex_list[val]

                is_atest = ("atest" in cls_name.lower()) or ("atest=" in par_str.lower())
                target_list.append({
                    "cls": cls_name,
                    "atest": is_atest,
                    "t0": t0,
                    "t1": t1,
                    "t2": t2,
                    "t3": t3,
                })

        result = {"tex": tex_list, "matR": mat_r, "matS": mat_s}
        self._cache[model_name] = result
        return result


_DESC_CACHE: Dict[str, DynModelDescIndex] = {}


def get_desc_index(game_root: str) -> DynModelDescIndex:
    key = os.path.normpath(game_root)
    if key not in _DESC_CACHE:
        _DESC_CACHE[key] = DynModelDescIndex(key)
    return _DESC_CACHE[key]
