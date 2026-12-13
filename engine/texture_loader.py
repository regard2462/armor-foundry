"""
Dagor Engine DxP2 / DDSx Real Game Asset Texture Loader & Shader Compositor.
Resolves exact texture assets named in dynModelDesc.bin (tracks with real
alpha-test cutouts, nets, MGs, camo paints, hull/turret/gun diffuse + AO)
across HQ packs, gm.dxp.bin, phys_tracks.dxp.bin, nation BQ packs, and zzz-tq_pack.
"""

from __future__ import annotations

import io
import os
import re
import struct
import zlib
from typing import Dict, List, Optional, Tuple

import numpy as np
from PIL import Image

from .grp_parser import DaKernel

# Optional manual paint overrides (when user selects a custom swatch instead of "auto" game camo)
PAINT_PRESETS: Dict[str, Tuple[int, int, int]] = {
    "dunkelgelb": (196, 178, 128),
    "panzergrau": (106, 114, 120),
    "olive_drab": (118, 128, 88),
    "soviet_4bo": (102, 124, 78),
    "nato_green": (94, 114, 84),
    "desert_tan": (214, 192, 148),
    "winter_white": (228, 232, 230),
    "primer_red": (148, 76, 62),
}

NATION_DEFAULT_PAINT: Dict[str, str] = {
    "DE": "auto",
    "US": "auto",
    "USSR": "auto",
    "UK": "auto",
    "JP": "auto",
    "CN": "auto",
    "FR": "auto",
    "IT": "auto",
    "SE": "auto",
    "SW": "auto",
    "IL": "auto",
}


class DxpArchive:
    """Header-only indexed reader for Dagor DxP2 (.dxp.bin) texture archives."""

    def __init__(self, filepath: str):
        self.filepath = filepath
        self.entries: Dict[str, dict] = {}
        self.by_stem: Dict[str, str] = {}  # normalized base name (before * or $) -> key
        self._parse_header()

    def _parse_header(self):
        with open(self.filepath, "rb") as f:
            head = f.read(64)
            if len(head) < 64 or head[:4] != b"DxP2":
                return
            _magic, _ver, cnt, rest_sz = struct.unpack_from("<4sIII", head, 0)
            names_ofs = struct.unpack_from("<I", head, 0x10)[0] + 0x10
            ddsx_ofs = struct.unpack_from("<I", head, 0x20)[0] + 0x10
            rec_ofs = struct.unpack_from("<I", head, 0x30)[0] + 0x10

            tbl_end = max(names_ofs + cnt * 8, ddsx_ofs + cnt * 32, rec_ofs + cnt * 24, rest_sz + 64)
            f.seek(0)
            hdr_data = f.read(tbl_end)

        for i in range(cnt):
            if names_ofs + i * 8 + 8 > len(hdr_data):
                break
            nofs = struct.unpack_from("<Q", hdr_data, names_ofs + i * 8)[0] + 0x10
            end = hdr_data.find(b"\x00", nofs)
            if end < 0:
                continue
            name = hdr_data[nofs:end].decode("utf-8", errors="replace")

            d_pos = ddsx_ofs + i * 32
            if d_pos + 32 > len(hdr_data):
                break
            _d_magic, d3d_fmt, flags, w, h = struct.unpack_from("<4s4sIHH", hdr_data, d_pos)
            mem_sz, _packed_sz = struct.unpack_from("<II", hdr_data, d_pos + 24)

            r_pos = rec_ofs + i * 24
            if r_pos + 24 > len(hdr_data):
                break
            _u64, _u32a, data_ofs, data_sz, _u32b = struct.unpack_from("<QIIII", hdr_data, r_pos)

            if w == 0 or h == 0 or data_sz == 0:
                continue

            low = name.lower()
            self.entries[low] = {
                "name": name,
                "fmt": d3d_fmt,
                "flags": flags,
                "w": w,
                "h": h,
                "mem_sz": mem_sz,
                "data_ofs": data_ofs,
                "data_sz": data_sz,
            }
            stem = low.split("*")[0].split("$")[0]
            if stem not in self.by_stem:
                self.by_stem[stem] = low

    def lookup_stem(self, tex_name: str) -> Optional[str]:
        if not tex_name:
            return None
        stem = tex_name.lower().split("*")[0].split("$")[0]
        return self.by_stem.get(stem)

    def decode_image(self, entry_key: str, max_size: int = 1024) -> Optional[Image.Image]:
        info = self.entries.get(entry_key)
        if not info:
            return None
        d3d_fmt = info["fmt"]
        if d3d_fmt not in (b"DXT1", b"DXT3", b"DXT5"):
            return None

        w, h = info["w"], info["h"]
        if w <= 0 or h <= 0 or info["data_sz"] <= 0:
            return None

        with open(self.filepath, "rb") as f:
            f.seek(info["data_ofs"])
            comp = f.read(info["data_sz"])

        flags = info["flags"]
        comp_bits = flags & 0xE0000000
        mem_sz = info["mem_sz"]

        try:
            if comp_bits == 0x60000000:
                raw = DaKernel.oodle_decompress(comp, mem_sz)
            elif comp_bits == 0x40000000:
                raw = DaKernel.zstd_decompress(comp, mem_sz)
            elif comp_bits == 0x20000000:
                raw = zlib.decompress(comp)
            elif comp_bits == 0:
                raw = comp
            else:
                try:
                    raw = DaKernel.oodle_decompress(comp, mem_sz)
                except Exception:
                    raw = DaKernel.zstd_decompress(comp, mem_sz)
        except Exception:
            return None

        bpp = 8 if d3d_fmt == b"DXT1" else 16
        mip0_sz = max(1, (w + 3) // 4) * max(1, (h + 3) // 4) * bpp
        if len(raw) < mip0_sz:
            return None

        hdr = bytearray(128)
        struct.pack_into("<4sIIIIIII", hdr, 0, b"DDS ", 124, 0x00081007, h, w, mip0_sz, 0, 1)
        struct.pack_into("<II4sIIIII", hdr, 76, 32, 0x4, d3d_fmt, 0, 0, 0, 0, 0)
        struct.pack_into("<II", hdr, 108, 0x1000, 0)

        try:
            img = Image.open(io.BytesIO(bytes(hdr) + raw[:mip0_sz])).convert("RGBA")
        except Exception:
            return None

        if max(img.width, img.height) > max_size:
            scale = max_size / float(max(img.width, img.height))
            new_w = max(1, int(round(img.width * scale)))
            new_h = max(1, int(round(img.height * scale)))
            # IMPORTANT: Resize RGB and Alpha separately!
            # Pillow's RGBA resize premultiplies by alpha and divides back out,
            # which turns dark near-zero-alpha pixels into neon red/yellow/magenta dots!
            rgb_resized = img.convert("RGB").resize((new_w, new_h), Image.Resampling.BILINEAR)
            a_resized = img.getchannel("A").resize((new_w, new_h), Image.Resampling.BILINEAR)
            img = Image.merge("RGBA", (*rgb_resized.split(), a_resized))
        return img


_DXP_CACHE: Dict[str, DxpArchive] = {}
_DIR_DXP_LIST_CACHE: Dict[str, List[str]] = {}

_TEX_SUFFIX_RE = re.compile(
    r"(_body|_turret|_gun|_cannon|_hull|_track|_wheel|_glass|_add|_net|_extra|_decor|_mg|_armor|_interior|_inside|_aux|_pylons|_pylon\d*|_gunpod|_dark|_camo|_a|_c|_ao|_n|_s)+$",
    re.I,
)
_NATION_PREFIX_RE = re.compile(r"^(germ|ger|usa|us|ussr|uk|jp|jap|cn|chn|fr|it|se|sw|il|cz)_", re.I)


def _get_dxp(path: str) -> DxpArchive:
    norm = os.path.normpath(path)
    if norm not in _DXP_CACHE:
        _DXP_CACHE[norm] = DxpArchive(norm)
    return _DXP_CACHE[norm]


def _list_dxps_in_dir(dirpath: str) -> List[str]:
    norm = os.path.normpath(dirpath)
    if norm not in _DIR_DXP_LIST_CACHE:
        if os.path.isdir(norm):
            _DIR_DXP_LIST_CACHE[norm] = sorted(
                f for f in os.listdir(norm) if f.lower().endswith(".dxp.bin")
            )
        else:
            _DIR_DXP_LIST_CACHE[norm] = []
    return _DIR_DXP_LIST_CACHE[norm]


def _smart_cross_vehicle_dxps(game_root: str, category: str, tex_name: str) -> List[str]:
    """
    Resolve shared cross-vehicle / cross-nation HQ textures (e.g. fr_amx_13_chaffee
    reusing m24_chaffee_turret_c from usa_m24_chaffee.dxp.bin or amx_13_75_ss11_body_c
    from fr_amx_13_75_ss11.dxp.bin) in ~1 ms by matching filename stems before falling
    back to all nation BQ packs.
    """
    if not tex_name:
        return []
    hq_sub = {
        "tanks": "hq_tex_tanks",
        "aircrafts": "hq_tex_aircrafts",
        "helicopters": "hq_tex_aircrafts",
        "ships": "hq_tex_ships",
    }.get(category, "hq_tex_tanks")
    hq_dir = os.path.join(game_root, "content.hq", "hq_tex", "res", hq_sub)
    hq_files = _list_dxps_in_dir(hq_dir)

    stem = tex_name.lower().split("*")[0].split("$")[0]
    core = _TEX_SUFFIX_RE.sub("", stem)
    parts = [p for p in core.split("_") if p]

    out: List[str] = []
    seen = set()

    # 1. Exact & prefix-matched HQ packs (e.g. m24_chaffee -> usa_m24_chaffee.dxp.bin,
    #    alpha_jet_a_c -> alpha_jet_a.dxp.bin, ah_64a_c -> ah_64.dxp.bin)
    if hq_files and parts:
        # Try exact match on core first (e.g. me_264.dxp.bin, f3h_2.dxp.bin, su_27.dxp.bin)
        exact_fn = f"{core}.dxp.bin"
        if exact_fn in hq_files:
            full = os.path.join(hq_dir, exact_fn)
            seen.add(full)
            out.append(full)
        for n in range(len(parts), 0, -1):
            needle = "_".join(parts[:n])
            if len(needle) < 3:
                continue
            hits = [f for f in hq_files if needle in f.lower()]
            if hits:
                # Prefer shorter/closer filenames first (e.g. ah_64.dxp.bin before ah_64d_lightweight_japan.dxp.bin)
                hits.sort(key=len)
                for f in hits[:12]:
                    full = os.path.join(hq_dir, f)
                    if full not in seen:
                        seen.add(full)
                        out.append(full)
                if len(hits) <= 8:
                    break

    # 2. All nation BQ packs for the category
    if category == "tanks":
        tanks_dir = os.path.join(game_root, "content", "base", "res", "tanks")
        for f in _list_dxps_in_dir(tanks_dir):
            if f.lower().endswith("_gm_bq.dxp.bin"):
                full = os.path.join(tanks_dir, f)
                if full not in seen:
                    seen.add(full)
                    out.append(full)
    elif category in ("aircrafts", "helicopters"):
        air_dir = os.path.join(game_root, "content", "base", "res", "aircrafts")
        for f in hq_files:
            low = f.lower()
            if (low.endswith("_aircrafts.dxp.bin") or low == "weaponry.dxp.bin") and os.path.join(hq_dir, f) not in seen:
                full = os.path.join(hq_dir, f)
                seen.add(full)
                out.append(full)
        for f in _list_dxps_in_dir(air_dir):
            low = f.lower()
            if low.endswith("_air_bq.dxp.bin") or low.endswith("_aircrafts.dxp.bin") or low in ("aircrafts-hq.dxp.bin", "aircrafts.dxp.bin", "weaponry.dxp.bin"):
                full = os.path.join(air_dir, f)
                if full not in seen:
                    seen.add(full)
                    out.append(full)
    elif category == "ships":
        ships_dir = os.path.join(game_root, "content", "base", "res", "ships")
        for f in _list_dxps_in_dir(ships_dir):
            low = f.lower()
            if low.endswith("_ship_bq.dxp.bin") or "weaponry" in low:
                full = os.path.join(ships_dir, f)
                if full not in seen:
                    seen.add(full)
                    out.append(full)

    return out


def _primary_hq_dxps_for_vehicle(game_root: str, asset_dir: str, grp_stem: str, category: str) -> List[str]:
    """Tier-1 HQ packs: the vehicle's own HQ pack (with or without nation prefix) + shared HQ packs."""
    out = []
    hq_sub = {
        "tanks": "hq_tex_tanks",
        "aircrafts": "hq_tex_aircrafts",
        "helicopters": "hq_tex_aircrafts",
        "ships": "hq_tex_ships",
    }.get(category, "hq_tex_tanks")
    no_prefix = _NATION_PREFIX_RE.sub("", grp_stem)
    paths = [
        os.path.join(game_root, "content.hq", "hq_tex", "res", hq_sub, f"{grp_stem}.dxp.bin"),
        os.path.join(game_root, "content.hq", "hq_tex", "res", hq_sub, f"{no_prefix}.dxp.bin"),
        os.path.join(asset_dir, f"{grp_stem}-hq.dxp.bin"),
        os.path.join(asset_dir, f"{no_prefix}-hq.dxp.bin"),
        os.path.join(asset_dir, f"{grp_stem}.dxp.bin"),
    ]
    if category in ("aircrafts", "helicopters"):
        paths.extend([
            os.path.join(game_root, "content.hq", "hq_tex", "res", "hq_tex_aircrafts", "weaponry.dxp.bin"),
            os.path.join(game_root, "content", "base", "res", "aircrafts", "weaponry.dxp.bin"),
            os.path.join(game_root, "content", "base", "res", "aircrafts", "aircrafts-hq.dxp.bin"),
            os.path.join(game_root, "content.hq", "hq_tex", "res", "hq_tex_tanks", "gm.dxp.bin"),
        ])
    else:
        paths.extend([
            os.path.join(game_root, "content.hq", "hq_tex", "res", "hq_tex_tanks", "gm.dxp.bin"),
            os.path.join(game_root, "content.hq", "hq_tex", "res", "hq_tex_tanks", "phys_tracks.dxp.bin"),
        ])
    for p in paths:
        if os.path.isfile(p) and p not in out:
            out.append(p)
    return out


def _fallback_bq_tq_dxps_for_vehicle(game_root: str, grp_stem: str) -> List[str]:
    """Tier-3 fallback packs: base gm/phys_tracks, nation BQ, and finally zzz-tq_pack (32x32)."""
    out = []
    paths = [
        os.path.join(game_root, "content", "base", "res", "tanks", "gm.dxp.bin"),
        os.path.join(game_root, "content", "base", "res", "tanks", "phys_tracks.dxp.bin"),
    ]
    prefix = grp_stem.split("_")[0].lower()
    bq_map = {
        "germ": "germ_gm_bq.dxp.bin", "ger": "germ_gm_bq.dxp.bin",
        "us": "usa_gm_bq.dxp.bin", "usa": "usa_gm_bq.dxp.bin",
        "ussr": "ussr_gm_bq.dxp.bin", "uk": "uk_gm_bq.dxp.bin",
        "jp": "jp_gm_bq.dxp.bin", "cn": "cn_gm_bq.dxp.bin",
        "fr": "fr_gm_bq.dxp.bin", "it": "it_gm_bq.dxp.bin",
        "sw": "se_gm_bq.dxp.bin", "se": "se_gm_bq.dxp.bin",
        "il": "il_gm_bq.dxp.bin",
    }
    if prefix in bq_map:
        paths.append(os.path.join(game_root, "content", "base", "res", "tanks", bq_map[prefix]))
    paths.append(os.path.join(game_root, "content", "base", "res", "zzz-tq_pack.dxp.bin"))
    for p in paths:
        if os.path.isfile(p) and p not in out:
            out.append(p)
    return out


def _find_and_decode(
    primary_dxps: List[str],
    fallback_dxps: List[str],
    game_root: str,
    category: str,
    tex_name: str,
    max_size: int = 1536,
) -> Optional[Image.Image]:
    if not tex_name:
        return None
    # 1. Vehicle's own HQ pack + shared HQ gm/tracks
    for p in primary_dxps:
        arc = _get_dxp(p)
        key = arc.lookup_stem(tex_name)
        if key:
            img = arc.decode_image(key, max_size=max_size)
            if img is not None:
                return img
    # 2. Cross-vehicle HQ packs (e.g. AMX-13 Chaffee using usa_m24_chaffee.dxp.bin!) + all nation BQ packs
    seen = set(primary_dxps)
    for p in _smart_cross_vehicle_dxps(game_root, category, tex_name):
        if p in seen:
            continue
        seen.add(p)
        arc = _get_dxp(p)
        key = arc.lookup_stem(tex_name)
        if key:
            img = arc.decode_image(key, max_size=max_size)
            if img is not None:
                return img
    # 3. Last-resort fallbacks (base gm, zzz-tq_pack)
    for p in fallback_dxps:
        if p in seen:
            continue
        seen.add(p)
        arc = _get_dxp(p)
        key = arc.lookup_stem(tex_name)
        if key:
            img = arc.decode_image(key, max_size=max_size)
            if img is not None:
                return img
    return None


def build_material_texture_png(
    game_root: str,
    asset_dir: str,
    grp_filename: str,
    category: str,
    t0: str,
    t1: str,
    t3: str,
    cls_name: str,
    atest: bool,
    paint_id: str = "auto",
) -> Optional[bytes]:
    """
    Build the exact shader-accurate PNG for a Dagor material:
      - Alpha-tested assets (tracks, nets, MGs): RGBA PNG preserving real alpha cutouts + AO!
      - Camo-masked tank armor (dynamic_masked_tank with t1 != t0): real game camo (t1) or user paint
        blended cleanly via t0's alpha mask + real unpainted details + baked AO (t3)!
      - Direct diffuse assets (bags, spare tracks, tools, decals where t1 == t0 or no t1): real t0 RGB + AO!
    """
    grp_stem = os.path.splitext(grp_filename)[0]
    primary_dxps = _primary_hq_dxps_for_vehicle(game_root, asset_dir, grp_stem, category)
    fallback_dxps = _fallback_bq_tq_dxps_for_vehicle(game_root, grp_stem)

    c_img = _find_and_decode(primary_dxps, fallback_dxps, game_root, category, t0, max_size=4096)
    ao_img = _find_and_decode(primary_dxps, fallback_dxps, game_root, category, t3, max_size=1024) if t3 else None

    if c_img is None and ao_img is None:
        return None

    # CASE 1: Alpha-tested or alpha-blended material (TRACKS, nets, MGs, ship rigging ropes like rope_c*)
    if atest or ("alpha_blend" in cls_name.lower()):
        if c_img is None:
            return None
        arr = np.asarray(c_img, dtype=np.float32)
        rgb = np.clip(arr[:, :, :3] * 1.35, 0.0, 255.0)
        alpha = arr[:, :, 3:4]

        if ao_img is not None:
            ao_r = ao_img.resize(c_img.size, Image.Resampling.BILINEAR) if ao_img.size != c_img.size else ao_img
            ao_arr = np.asarray(ao_r, dtype=np.float32)[:, :, :1] / 255.0
            rgb = rgb * (0.48 + 0.52 * ao_arr)

        rgba = np.concatenate([np.clip(rgb, 0, 255), alpha], axis=2).astype(np.uint8)
        buf = io.BytesIO()
        Image.fromarray(rgba, mode="RGBA").save(buf, format="PNG", optimize=False)
        return buf.getvalue()

    # CASE 2: Camo-masked vehicle armor (dynamic_masked_tank where t1 is a real camo texture,
    # NOT aircraft dynamic_masked_chrome_bump where t0 is already the full painted skin and t1 is a sky cubemap!)
    t0_stem = t0.lower().split("*")[0] if t0 else ""
    t1_stem = t1.lower().split("*")[0] if t1 else ""
    cls_low = cls_name.lower()
    is_camo_masked = (
        ("masked" in cls_low)
        and ("chrome" not in cls_low)
        and ("cubemap" not in t1_stem)
        and bool(t1_stem)
        and (t1_stem != t0_stem)
    )

    if is_camo_masked:
        # Determine base paint: either real game camo texture (paint_id == 'auto') or user swatch
        camo_tile = None
        if paint_id == "auto" and t1:
            camo_img = _find_and_decode(primary_dxps, fallback_dxps, game_root, category, t1, max_size=512)
            if camo_img is not None:
                c_arr = np.asarray(camo_img, dtype=np.float32)[:, :, :3]
                # Gentle exposure calibration for standard sRGB viewer (Dagor stores linear-ish dark camo)
                camo_tile = np.clip(c_arr * 1.28, 0.0, 255.0)

        if camo_tile is not None:
            # Tile real seamless game camo (2x2) across the UV sheet to preserve crisp paint grain!
            target_sz = c_img.size if c_img is not None else ao_img.size
            if camo_tile.shape[0] <= 64:
                mean_col = camo_tile.mean(axis=(0, 1), keepdims=True)
                base_layer = np.broadcast_to(mean_col, (target_sz[1], target_sz[0], 3)).copy()
            else:
                tiled = np.tile(camo_tile, (2, 2, 1))
                camo_pil = Image.fromarray(tiled.astype(np.uint8), mode="RGB").resize(target_sz, Image.Resampling.BILINEAR)
                base_layer = np.asarray(camo_pil, dtype=np.float32)
        else:
            rgb_tuple = PAINT_PRESETS.get(paint_id, PAINT_PRESETS["dunkelgelb"])
            target_sz = c_img.size if c_img is not None else ao_img.size
            base_layer = np.broadcast_to(np.array(rgb_tuple, dtype=np.float32).reshape(1, 1, 3), (target_sz[1], target_sz[0], 3)).copy()

        if c_img is not None:
            arr = np.asarray(c_img, dtype=np.float32)
            c_rgb = arr[:, :, :3]
            camo_mask = arr[:, :, 3:4] / 255.0
            unpainted = np.clip(c_rgb * 1.25, 0.0, 255.0)
            out = base_layer * camo_mask + unpainted * (1.0 - camo_mask)
            target_sz = c_img.size
        else:
            out = base_layer
            target_sz = ao_img.size
    else:
        # CASE 3: Direct diffuse texture (bags, stowage, ammo boxes, MGs, spare tracks, non-masked parts)
        if c_img is not None:
            out = np.clip(np.asarray(c_img, dtype=np.float32)[:, :, :3] * 1.32, 0.0, 255.0)
            target_sz = c_img.size
        else:
            out = np.full((ao_img.height, ao_img.width, 3), 150.0, dtype=np.float32)
            target_sz = ao_img.size

    if ao_img is not None:
        ao_r = ao_img.resize(target_sz, Image.Resampling.BILINEAR) if ao_img.size != target_sz else ao_img
        ao_arr = np.asarray(ao_r, dtype=np.float32)[:, :, :1] / 255.0
        out = out * (0.44 + 0.56 * ao_arr)

    buf = io.BytesIO()
    Image.fromarray(np.clip(out, 0, 255).astype(np.uint8), mode="RGB").save(buf, format="PNG", optimize=False)
    return buf.getvalue()
