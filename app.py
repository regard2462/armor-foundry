"""
Armor Foundry — Universal 3D Vehicle Viewer, Articulation Studio & 3D-Print Exporter.
Supports Tanks, Aircraft, Ships (Dagor .grp/.dxp.bin) + Community 3D models
(.grp, .glb, .gltf, .obj, .stl, .3mf, WoT .primitives_processed/.pkg, DCS .edm).
"""

from __future__ import annotations

import json
import os
import re
import struct
import threading
import webbrowser
from collections import OrderedDict
from typing import Dict, List, Optional, Tuple

from flask import Flask, Response, jsonify, request, send_from_directory

from engine.desc_loader import get_desc_index
from engine.grp_parser import GrpArchive, ParsedModel
from engine.phys_tracks import get_phys_track_library
from engine.stl_exporter import export_model
from engine.texture_loader import (
    NATION_DEFAULT_PAINT,
    PAINT_PRESETS,
    build_material_texture_png,
)

import sys
APP_DIR = getattr(sys, "_MEIPASS", None) or os.path.dirname(os.path.abspath(__file__))
USER_DIR = os.path.dirname(os.path.abspath(sys.executable)) if getattr(sys, "frozen", False) else APP_DIR
CONFIG_PATH = os.path.join(USER_DIR, "config.json")
MODELS_DIR = os.path.join(USER_DIR, "models")
os.makedirs(MODELS_DIR, exist_ok=True)

# Serve static/ at root URL so relative paths work identically on Flask and GitHub Pages!
app = Flask(__name__, static_folder=os.path.join(APP_DIR, "static"), static_url_path="")

NATION_MAP = {
    "germ": ("DE", "Deutschland"),
    "ger": ("DE", "Deutschland"),
    "us": ("US", "USA"),
    "usa": ("US", "USA"),
    "ussr": ("USSR", "UdSSR"),
    "uk": ("UK", "Großbritannien"),
    "jp": ("JP", "Japan"),
    "cn": ("CN", "China"),
    "it": ("IT", "Italien"),
    "fr": ("FR", "Frankreich"),
    "sw": ("SE", "Schweden"),
    "se": ("SE", "Schweden"),
    "il": ("IL", "Israel"),
}

UTILITY_GRPS = {
    "tanks.grp",
    "air.grp",
    "aircrafts.grp",
    "aircraft_logic.grp",
    "aircraft_xray.grp",
    "ships.grp",
}

PACKED_POD_RE = re.compile(r"(launcher|pylon|_pod\b|adapter|rack|clip|holder|hurl|sul_|lpr_57|ro_57|xm_158|xm_26|martlet|starstreak|brimstone|spear_|sraam|alarm_|terma_|mer$|lau_|bru)", re.I)

def infer_packed_nation(name: str) -> Tuple[str, str]:
    """Infer nation code for models packed inside heliaircrafts.grp or air.grp without nation prefix."""
    low = name.lower()
    if any(k in low for k in ("_german", "_de_", "tiger_uht", "bo_105", "h145m", "ef_2000", "alpha_jet_a", "me_", "bf_", "fw_", "he_", "ju_", "do_", "ta_")):
        return "DE", "Deutschland"
    if any(k in low for k in ("_iaf", "saraph", "baz", "raam", "barak", "sufa", "netz", "kfir")):
        return "IL", "Israel"
    if any(k in low for k in ("_japan", "f_15j", "f_2", "f_16aj", "ah_1s", "oh_1", "ki_", "a6m")):
        return "JP", "Japan"
    if any(k in low for k in ("_china", "z_10", "z_11", "z_19", "z_9", "j_10", "j_11", "jf_17", "j_7", "j_8", "q_5", "quing")):
        return "CN", "China"
    if any(k in low for k in ("_france", "tiger_ha", "sa_31", "sa_34", "rafale", "mirage", "loire", "mystere", "etendard")):
        return "FR", "Frankreich"
    if any(k in low for k in ("_italy", "_hungary", "_hungaria", "a_109", "a_129", "aw_249", "t_129", "f_2000a", "ab_205", "g_91", "re_")):
        return "IT", "Italien"
    if any(k in low for k in ("saab_", "jas39", "hkp", "ahs", "se_", "draken", "viggen", "tunnan")):
        return "SE", "Schweden"
    if any(k in low for k in ("_uk", "lynx", "wessex", "ah_mk1", "scout_ah", "wasp_has", "aw_159", "rooivalk", "super_hind", "typhoon", "harrier", "tornado", "jaguar", "hunter", "hawk_", "spitfire")):
        return "UK", "Großbritannien"
    if any(k in low for k in ("ka_", "mi_", "su_", "mig_", "yak_", "il_", "tu_", "la_")):
        return "USSR", "UdSSR"
    if any(k in low for k in ("ah_1", "ah_6", "ah_56", "ah_60", "ah_64", "yah_64", "uh_1", "mh_60", "oh_58", "rah_66", "h_34", "md_500", "f_14", "f_15", "f_16", "fa_18", "f_117", "f_20", "f_4", "f_5", "a_10", "av_8", "b_52")):
        return "US", "USA"
    return "OTHER", "Other"

COMMUNITY_EXTS = (".grp", ".glb", ".gltf", ".obj", ".stl", ".3mf", ".primitives_processed", ".primitives", ".pkg", ".edm")


def resolve_asset_dirs(base_path: str) -> Tuple[Optional[str], Dict[str, str]]:
    """Return (game_root, {'tanks': dir, 'aircrafts': dir, 'ships': dir})."""
    if not base_path:
        return None, {}
    p = os.path.normpath(base_path.strip().strip('"'))
    if not os.path.isdir(p):
        return None, {}

    dirs: Dict[str, str] = {}
    res_roots = [
        os.path.join(p, "content", "base", "res"),
        os.path.join(p, "base", "res"),
        os.path.join(p, "res"),
    ]
    for rr in res_roots:
        if os.path.isdir(rr):
            for cat in ("tanks", "aircrafts", "ships"):
                cand = os.path.join(rr, cat)
                if os.path.isdir(cand) and any(f.endswith(".grp") for f in os.listdir(cand)):
                    dirs[cat] = cand
            if os.path.isfile(os.path.join(rr, "heliaircrafts.grp")):
                dirs["helicopters"] = rr
            if dirs:
                return p, dirs

    # If user picked a specific folder containing .grp directly
    if any(f.endswith(".grp") for f in os.listdir(p)):
        base_name = os.path.basename(p).lower()
        cat = base_name if base_name in ("tanks", "aircrafts", "ships") else "tanks"
        dirs[cat] = p
        root = p
        for _ in range(4):
            parent = os.path.dirname(root)
            if os.path.isdir(os.path.join(parent, "content")):
                return parent, dirs
            root = parent
        return p, dirs

    return None, {}


def auto_detect_game_dir() -> str:
    candidates = [
        r"D:\Games\WarThunder",
        r"C:\WarThunder",
        r"D:\WarThunder",
        r"C:\Program Files (x86)\Steam\steamapps\common\War Thunder",
        r"D:\SteamLibrary\steamapps\common\War Thunder",
        r"E:\SteamLibrary\steamapps\common\War Thunder",
        os.path.join(os.environ.get("LOCALAPPDATA", ""), "WarThunder"),
    ]
    for c in candidates:
        _root, dirs = resolve_asset_dirs(c)
        if dirs:
            return c
    return ""


def load_config() -> dict:
    if os.path.exists(CONFIG_PATH):
        try:
            with open(CONFIG_PATH, "r", encoding="utf-8") as f:
                cfg = json.load(f)
            if cfg.get("game_path"):
                return cfg
        except Exception:
            pass
    detected = auto_detect_game_dir()
    cfg = {"game_path": detected}
    save_config(cfg)
    return cfg


def save_config(cfg: dict) -> None:
    with open(CONFIG_PATH, "w", encoding="utf-8") as f:
        json.dump(cfg, f, indent=2, ensure_ascii=False)


STATE = {"game_path": load_config().get("game_path", "")}

_ARCHIVE_CACHE: OrderedDict[str, GrpArchive] = OrderedDict()
_MODEL_CACHE: OrderedDict[Tuple[str, str, int], ParsedModel] = OrderedDict()
_TEX_CACHE: OrderedDict[Tuple[str, str, str, str], Optional[bytes]] = OrderedDict()
_LOCK = threading.Lock()


def clear_caches():
    with _LOCK:
        _ARCHIVE_CACHE.clear()
        _MODEL_CACHE.clear()
        _TEX_CACHE.clear()


def get_archive(filepath: str) -> GrpArchive:
    with _LOCK:
        if filepath in _ARCHIVE_CACHE:
            _ARCHIVE_CACHE.move_to_end(filepath)
            return _ARCHIVE_CACHE[filepath]
    arc = GrpArchive(filepath)
    with _LOCK:
        _ARCHIVE_CACHE[filepath] = arc
        while len(_ARCHIVE_CACHE) > 8:
            _ARCHIVE_CACHE.popitem(last=False)
    return arc


def get_parsed_model(filepath: str, variant: Optional[str], lod: int) -> Tuple[ParsedModel, List[str]]:
    arc = get_archive(filepath)
    variants = arc.list_dynmodels()
    resolved_variant = (
        variant
        if (variant and variant in variants)
        else next(
            (v for v in variants if not v.endswith("_dmg") and not v.endswith("_xray")),
            variants[0] if variants else "",
        )
    )
    key = (filepath, resolved_variant, lod)
    with _LOCK:
        if key in _MODEL_CACHE:
            _MODEL_CACHE.move_to_end(key)
            return _MODEL_CACHE[key], variants
    mdl = arc.load_dynmodel(model_name=resolved_variant, lod_index=lod)
    with _LOCK:
        _MODEL_CACHE[key] = mdl
        while len(_MODEL_CACHE) > 12:
            _MODEL_CACHE.popitem(last=False)
    return mdl, variants


def format_vehicle_name(filename: str) -> Tuple[str, str, str]:
    stem = os.path.splitext(filename)[0]
    parts = re.split(r"[_\-\s]+", stem)
    nation_code = "OTHER"
    nation_label = "Sonstige"
    if parts and parts[0].lower() in NATION_MAP:
        nation_code, nation_label = NATION_MAP[parts[0].lower()]
        name_parts = parts[1:]
    else:
        name_parts = parts

    formatted = []
    for p in name_parts:
        low = p.lower()
        if not low:
            continue
        if low in ("pzkpfw", "pz"):
            formatted.append("Pz.Kpfw." if low == "pzkpfw" else "Pz.")
        elif low == "ausf":
            formatted.append("Ausf.")
        elif low == "sdkfz":
            formatted.append("Sd.Kfz.")
        elif len(low) <= 4 and set(low) <= set("ivx"):
            formatted.append(p.upper())
        elif re.match(r"^[a-z]?\d+[a-z\d]*$", low):
            formatted.append(p.upper())
        else:
            formatted.append(p.capitalize())

    return (" ".join(formatted) if formatted else stem), nation_code, nation_label


_PACKED_LIST_CACHE: Dict[str, List[Tuple[str, int]]] = {}


def _list_packed_vehicles(grp_path: str) -> List[Tuple[str, int]]:
    """Fast cached list of real vehicle models (excluding weapon pods/pylons) inside air.grp / heliaircrafts.grp."""
    if not os.path.isfile(grp_path):
        return []
    if grp_path not in _PACKED_LIST_CACHE:
        entries = GrpArchive.list_dynmodel_entries_fast(grp_path)
        valid = []
        for name, sz, has_skel in entries:
            if name.endswith(("_dmg", "_xray")):
                continue
            if not has_skel or sz < 400_000:
                continue
            if PACKED_POD_RE.search(name):
                continue
            valid.append((name, sz))
        valid.sort(key=lambda x: x[0])
        _PACKED_LIST_CACHE[grp_path] = valid
    return _PACKED_LIST_CACHE[grp_path]


def safe_asset_path(category: str, filename: str) -> Tuple[Optional[str], Optional[str], Optional[str]]:
    clean = os.path.basename(filename)
    if category == "community":
        full = os.path.join(MODELS_DIR, clean)
        return (MODELS_DIR, MODELS_DIR, full) if os.path.isfile(full) else (None, None, None)

    game_root, dirs = resolve_asset_dirs(STATE["game_path"])
    cat_dir = dirs.get(category)
    if not cat_dir or not clean.endswith(".grp"):
        return None, None, None
    full = os.path.join(cat_dir, clean)
    return (game_root, cat_dir, full) if os.path.isfile(full) else (None, None, None)


# =============================================================================
# Routes
# =============================================================================

@app.route("/")
def index():
    return send_from_directory(app.static_folder, "index.html")


@app.route("/api/config", methods=["GET", "POST"])
def api_config():
    if request.method == "POST":
        body = request.get_json(silent=True) or {}
        new_path = (body.get("game_path") or "").strip()
        _root, dirs = resolve_asset_dirs(new_path)
        if not dirs:
            return jsonify({
                "ok": False,
                "error": "Kein gültiger Spieldaten-Ordner mit .grp-Archiven gefunden.",
            }), 400
        STATE["game_path"] = new_path
        save_config({"game_path": new_path})
        clear_caches()

    game_root, dirs = resolve_asset_dirs(STATE["game_path"])
    counts = {}
    for cat in ("tanks", "aircrafts", "ships"):
        d = dirs.get(cat)
        if not d:
            continue
        counts[cat] = sum(
            1 for f in os.listdir(d)
            if f.endswith(".grp") and f.lower() not in UTILITY_GRPS and not f.lower().endswith(("_xray.grp", "_logic.grp"))
        )
    if dirs.get("aircrafts"):
        counts["aircrafts"] = counts.get("aircrafts", 0) + len(_list_packed_vehicles(os.path.join(dirs["aircrafts"], "air.grp")))
    if dirs.get("helicopters"):
        counts["helicopters"] = len(_list_packed_vehicles(os.path.join(dirs["helicopters"], "heliaircrafts.grp")))
    counts["community"] = sum(
        1 for f in os.listdir(MODELS_DIR) if f.lower().endswith(COMMUNITY_EXTS)
    )
    total = sum(counts.values())
    has_hq = bool(game_root and os.path.isdir(os.path.join(game_root, "content.hq", "hq_tex")))

    return jsonify({
        "ok": bool(dirs) or counts["community"] > 0,
        "mode": "local_server",
        "game_path": STATE["game_path"],
        "vehicle_count": total,
        "counts": counts,
        "has_hq_textures": has_hq,
        "paint_presets": list(PAINT_PRESETS.keys()),
    })


@app.route("/api/browse-folder", methods=["POST"])
def api_browse_folder():
    try:
        import tkinter as tk
        from tkinter import filedialog

        root = tk.Tk()
        root.withdraw()
        root.attributes("-topmost", True)
        initial = STATE["game_path"] if os.path.isdir(STATE["game_path"]) else "C:\\"
        selected = filedialog.askdirectory(
            title="Spieldaten-Ordner (.grp Archive) auswählen",
            initialdir=initial,
        )
        root.destroy()
        if not selected:
            return jsonify({"ok": False, "cancelled": True})
        _gr, dirs = resolve_asset_dirs(selected)
        if not dirs:
            return jsonify({
                "ok": False,
                "error": "In diesem Ordner wurden keine .grp-Modelle gefunden.",
            }), 400
        STATE["game_path"] = selected
        save_config({"game_path": selected})
        clear_caches()
        total = sum(
            sum(1 for f in os.listdir(d) if f.endswith(".grp") and f.lower() not in UTILITY_GRPS)
            for d in dirs.values()
        )
        return jsonify({"ok": True, "game_path": selected, "vehicle_count": total})
    except Exception as e:
        return jsonify({"ok": False, "error": str(e)}), 500


@app.route("/api/vehicles")
def api_vehicles():
    _root, dirs = resolve_asset_dirs(STATE["game_path"])
    items = []

    for cat in ("tanks", "aircrafts", "ships"):
        d = dirs.get(cat)
        if not d:
            continue
        for fname in sorted(os.listdir(d)):
            low = fname.lower()
            if not low.endswith(".grp") or low in UTILITY_GRPS or low.endswith(("_xray.grp", "_logic.grp")):
                continue
            full = os.path.join(d, fname)
            try:
                sz = os.path.getsize(full)
            except OSError:
                continue
            display, nation_code, nation_label = format_vehicle_name(fname)
            items.append({
                "file": fname,
                "name": display,
                "category": cat,
                "nation": nation_code,
                "nation_label": nation_label,
                "default_paint": NATION_DEFAULT_PAINT.get(nation_code, "auto"),
                "size_kb": round(sz / 1024),
                "format": "grp",
            })

    # Packed modern aircraft inside aircrafts/air.grp (Eurofighter EF-2000, F-15E/EX, F-117, Gripen, Su-27/30/34, J-10...)
    if dirs.get("aircrafts"):
        air_packed = os.path.join(dirs["aircrafts"], "air.grp")
        for mname, sz in _list_packed_vehicles(air_packed):
            display, nc, nl = format_vehicle_name(mname)
            if nc == "OTHER":
                nc, nl = infer_packed_nation(mname)
            items.append({
                "file": "air.grp",
                "default_variant": mname,
                "name": display,
                "category": "aircrafts",
                "nation": nc,
                "nation_label": nl,
                "default_paint": "auto",
                "size_kb": round(sz / 1024),
                "format": "grp",
            })

    # Packed helicopters inside content/base/res/heliaircrafts.grp (Apache, Ka-52, Mi-24/28, Tiger, UH-1, Comanche...)
    if dirs.get("helicopters"):
        heli_packed = os.path.join(dirs["helicopters"], "heliaircrafts.grp")
        for mname, sz in _list_packed_vehicles(heli_packed):
            display, nc, nl = format_vehicle_name(mname)
            if nc == "OTHER":
                nc, nl = infer_packed_nation(mname)
            items.append({
                "file": "heliaircrafts.grp",
                "default_variant": mname,
                "name": display,
                "category": "helicopters",
                "nation": nc,
                "nation_label": nl,
                "default_paint": "auto",
                "size_kb": round(sz / 1024),
                "format": "grp",
            })

    # Local community models folder (models/)
    for fname in sorted(os.listdir(MODELS_DIR)):
        low = fname.lower()
        if not low.endswith(COMMUNITY_EXTS):
            continue
        full = os.path.join(MODELS_DIR, fname)
        try:
            sz = os.path.getsize(full)
        except OSError:
            continue
        display, nation_code, nation_label = format_vehicle_name(fname)
        ext = "primitives_processed" if low.endswith(".primitives_processed") else os.path.splitext(low)[1].lstrip(".")
        items.append({
            "file": fname,
            "name": display,
            "category": "community",
            "nation": nation_code if nation_code != "OTHER" else "MOD",
            "nation_label": "Community",
            "default_paint": "dunkelgelb",
            "size_kb": round(sz / 1024),
            "format": ext,
        })

    return jsonify({"ok": True, "count": len(items), "vehicles": items})


@app.route("/api/community/<path:filename>")
def api_community_raw(filename: str):
    clean = os.path.basename(filename)
    full = os.path.join(MODELS_DIR, clean)
    if not os.path.isfile(full):
        return Response(status=404)
    return send_from_directory(MODELS_DIR, clean)


@app.route("/api/community/upload", methods=["POST"])
def api_community_upload():
    f = request.files.get("file")
    if not f or not f.filename:
        return jsonify({"ok": False, "error": "Keine Datei erhalten."}), 400
    clean = re.sub(r"[^a-zA-Z0-9._\- ]+", "_", os.path.basename(f.filename))
    if not clean.lower().endswith(COMMUNITY_EXTS):
        return jsonify({"ok": False, "error": f"Nicht unterstütztes Dateiformat: {clean}"}), 400
    dst = os.path.join(MODELS_DIR, clean)
    f.save(dst)
    return jsonify({"ok": True, "file": clean})


def _apply_phys_tracks_if_requested(
    game_root: Optional[str],
    grp_filename: str,
    mdl: ParsedModel,
    desc_mats: Optional[dict],
    use_phys_tracks: bool,
) -> Tuple[ParsedModel, bool, Dict[str, str]]:
    """
    Detect if a real 3D phys_tracks.grp asset matches this vehicle;
    when use_phys_tracks=True, replace track_l/track_r ribbons with real 3D physical track links!
    Returns (model_or_augmented, has_phys_tracks, phys_track_tex_by_part_name).
    """
    if not game_root:
        return mdl, False, {}
    plib = get_phys_track_library(game_root)
    if not plib.available:
        return mdl, False, {}

    # Find track texture hint from dynModelDesc
    track_tex_hint = ""
    if desc_mats:
        for t in desc_mats.get("tex", []):
            if "track_c" in t.lower() and not t.lower().startswith("attch_"):
                track_tex_hint = t
                break

    grp_stem = os.path.splitext(grp_filename)[0]
    track_parts = [p for p in mdl.parts if p.name.lower() in ("track_l", "track_r")]
    if not track_parts:
        return mdl, False, {}

    asset_l = plib.find_track_asset(track_tex_hint, grp_stem, side="l")
    asset_r = plib.find_track_asset(track_tex_hint, grp_stem, side="r") or asset_l
    has_phys = bool(asset_l or asset_r)
    if not use_phys_tracks or not has_phys:
        return mdl, has_phys, {}

    new_parts = []
    phys_tex_map: Dict[str, str] = {}
    for p in mdl.parts:
        low = p.name.lower()
        if low == "track_l" and asset_l:
            built = plib.build_wrapped_track_part(p, asset_l, "l")
            if built:
                new_p, tex_stem = built
                new_parts.append(new_p)
                phys_tex_map[new_p.name] = tex_stem
                continue
        elif low == "track_r" and asset_r:
            built = plib.build_wrapped_track_part(p, asset_r, "r")
            if built:
                new_p, tex_stem = built
                new_parts.append(new_p)
                phys_tex_map[new_p.name] = tex_stem
                continue
        new_parts.append(p)

    augmented = ParsedModel(
        name=mdl.name,
        lod_count=mdl.lod_count,
        lod_index=mdl.lod_index,
        parts=new_parts,
        skeleton=mdl.skeleton,
        rig_nodes=mdl.rig_nodes,
        bbox_min=mdl.bbox_min,
        bbox_max=mdl.bbox_max,
    )
    return augmented, has_phys, phys_tex_map


@app.route("/api/vehicle/<category>/<path:filename>/mesh")
def api_vehicle_mesh(category: str, filename: str):
    game_root, _cdir, full = safe_asset_path(category, filename)
    if not full:
        return jsonify({"ok": False, "error": "Fahrzeug-Datei nicht gefunden."}), 404

    variant = request.args.get("variant") or None
    use_phys_tracks = request.args.get("phys_tracks") == "1"
    try:
        lod = int(request.args.get("lod", "0"))
    except ValueError:
        lod = 0

    try:
        mdl, variants = get_parsed_model(full, variant, lod)
    except Exception as e:
        return jsonify({"ok": False, "error": f"Parser-Fehler: {e}"}), 500

    # For mega-packed archives (air.grp / heliaircrafts.grp with 100-375 unrelated models),
    # only expose variants belonging to the active model so the Variant dropdown stays clean.
    if os.path.basename(full).lower() in ("air.grp", "heliaircrafts.grp"):
        base_m = re.sub(r"(_dmg|_xray)$", "", mdl.name)
        variants = [v for v in variants if v == base_m or v.startswith(base_m + "_dmg") or v.startswith(base_m + "_xray")] or [mdl.name]

    desc_mats = None
    if game_root and category != "community":
        try:
            desc_mats = get_desc_index(game_root).get_model_materials(mdl.name)
        except Exception:
            desc_mats = None

    mdl, has_phys_tracks, phys_tex_map = _apply_phys_tracks_if_requested(
        game_root, os.path.basename(full), mdl, desc_mats, use_phys_tracks
    )

    skeleton_nodes = []
    if mdl.skeleton is not None:
        for n in mdl.skeleton.nodes:
            tm_col = n.tm.T.reshape(-1).astype(float).tolist()
            skeleton_nodes.append({
                "idx": n.idx,
                "name": n.name,
                "parent": n.parent_idx,
                "tm": [round(x, 6) for x in tm_col],
            })

    materials_table: Dict[str, dict] = {}
    parts_meta = []
    bin_chunks = []
    total_verts = 0
    total_tris = 0

    mat_r = desc_mats.get("matR", []) if desc_mats else []
    mat_s = desc_mats.get("matS", []) if desc_mats else []

    for p in mdl.parts:
        if len(p.vertices) == 0 or len(p.faces) == 0:
            continue
        v_buf = p.vertices.astype("<f4")
        uv_buf = p.uvs.astype("<f4")
        f_buf = p.faces.astype("<u4")
        wtm_col = p.wtm.T.reshape(-1).astype(float).tolist()

        # Resolve exact real game material from dynModelDesc.bin (or phys_tracks texture!)
        mat_key = ""
        if p.name in phys_tex_map:
            t_stem = phys_tex_map[p.name]
            mat_key = f"phys:{t_stem}"
            if mat_key not in materials_table:
                materials_table[mat_key] = {
                    "cls": "dynamic_simple",
                    "atest": False,
                    "t0": t_stem,
                    "t1": "",
                    "t3": t_stem.replace("_c", "_ao"),
                }
        elif p.mat_idx >= 0:
            src_list = mat_s if p.skinned else mat_r
            if p.mat_idx < len(src_list):
                m_info = src_list[p.mat_idx]
                mat_key = f"{'S' if p.skinned else 'R'}{p.mat_idx}"
                if mat_key not in materials_table:
                    materials_table[mat_key] = {
                        "cls": m_info["cls"],
                        "atest": bool(m_info["atest"]),
                        "t0": m_info["t0"],
                        "t1": m_info["t1"],
                        "t3": m_info["t3"],
                    }

        parts_meta.append({
            "name": p.name,
            "verts": int(len(v_buf)),
            "tris": int(len(f_buf)),
            "node_idx": int(p.node_idx),
            "skinned": bool(p.skinned),
            "category": p.category,
            "in_turret": bool(p.in_turret),
            "mat_key": mat_key,
            "wtm": [round(x, 6) for x in wtm_col],
        })
        bin_chunks.append(v_buf.tobytes())
        bin_chunks.append(uv_buf.tobytes())
        bin_chunks.append(f_buf.tobytes())
        total_verts += len(v_buf)
        total_tris += len(f_buf)

    header = {
        "name": mdl.name,
        "file": os.path.basename(full),
        "variants": variants,
        "active_variant": mdl.name,
        "lod_count": mdl.lod_count,
        "lod_index": mdl.lod_index,
        "has_phys_tracks": has_phys_tracks,
        "phys_tracks_active": use_phys_tracks and has_phys_tracks,
        "bbox_min": list(mdl.bbox_min),
        "bbox_max": list(mdl.bbox_max),
        "total_verts": total_verts,
        "total_tris": total_tris,
        "skeleton": skeleton_nodes,
        "rig_nodes": mdl.rig_nodes,
        "materials": materials_table,
        "parts": parts_meta,
    }
    header_bytes = json.dumps(header, separators=(",", ":")).encode("utf-8")
    pad_len = (4 - (len(header_bytes) % 4)) % 4
    payload = struct.pack("<I", len(header_bytes)) + header_bytes + (b"\x00" * pad_len) + b"".join(bin_chunks)
    return Response(payload, mimetype="application/octet-stream")


@app.route("/api/vehicle/<category>/<path:filename>/mat-texture")
def api_vehicle_mat_texture(category: str, filename: str):
    """Serve exact real game texture (RGBA alpha-test for tracks/nets, real camo + AO for armor)."""
    game_root, cat_dir, full = safe_asset_path(category, filename)
    if not full or not game_root or not cat_dir or category == "community":
        return Response(status=404)

    t0 = request.args.get("t0", "")
    t1 = request.args.get("t1", "")
    t3 = request.args.get("t3", "")
    cls_name = request.args.get("cls", "")
    atest = request.args.get("atest", "0") == "1"
    paint = request.args.get("paint", "auto")

    key = (full, t0, t1, t3, cls_name, str(atest), paint)
    with _LOCK:
        if key in _TEX_CACHE:
            _TEX_CACHE.move_to_end(key)
            png = _TEX_CACHE[key]
            return Response(status=404) if png is None else Response(png, mimetype="image/png", headers={"Cache-Control": "no-cache"})

    png = build_material_texture_png(
        game_root=game_root,
        asset_dir=cat_dir,
        grp_filename=os.path.basename(full),
        category=category,
        t0=t0,
        t1=t1,
        t3=t3,
        cls_name=cls_name,
        atest=atest,
        paint_id=paint,
    )
    with _LOCK:
        _TEX_CACHE[key] = png
        while len(_TEX_CACHE) > 96:
            _TEX_CACHE.popitem(last=False)

    if png is None:
        return Response(status=404)
    return Response(png, mimetype="image/png", headers={"Cache-Control": "no-cache"})


def _read_angle(value):
    """One angle for all turrets/guns or {node index: angle}."""
    if isinstance(value, dict):
        return {int(k): float(v) for k, v in value.items()}
    return float(value or 0.0)


@app.route("/api/vehicle/<category>/<path:filename>/export", methods=["POST"])
def api_vehicle_export(category: str, filename: str):
    game_root, _cdir, full = safe_asset_path(category, filename)
    if not full or not full.lower().endswith(".grp"):
        return jsonify({"ok": False, "error": "Server-Export nur für .grp-Dateien; andere Formate werden direkt im Browser exportiert."}), 400

    body = request.get_json(silent=True) or {}
    fmt = (body.get("format") or "stl").lower()
    variant = body.get("variant") or None
    lod = int(body.get("lod", 0))
    use_phys_tracks = bool(body.get("phys_tracks", False))
    scale_mode = body.get("scale_mode", "ratio")
    scale_ratio = float(body.get("scale_ratio", 72))
    target_length_mm = float(body.get("target_length_mm", 160))
    z_up = bool(body.get("z_up", True))
    ground = bool(body.get("ground_on_plate", True))
    hidden_parts = set(body.get("hidden_parts") or [])
    apply_pose = bool(body.get("apply_pose", True))
    turret_yaw = _read_angle(body.get("turret_yaw")) if apply_pose else 0.0
    gun_pitch = _read_angle(body.get("gun_pitch")) if apply_pose else 0.0
    wheel_spin = float(body.get("wheel_spin", 0.0)) if apply_pose else 0.0
    solidify_mm = float(body.get("solidify_mm", 0.8))
    flat_tracks = bool(body.get("flat_tracks", True))
    tilt_barrel_45 = bool(body.get("tilt_barrel_45", True))

    try:
        mdl, _ = get_parsed_model(full, variant, lod)
        if use_phys_tracks and game_root:
            try:
                desc_mats = get_desc_index(game_root).get_model_materials(mdl.name)
            except Exception:
                desc_mats = None
            mdl, _, _ = _apply_phys_tracks_if_requested(game_root, os.path.basename(full), mdl, desc_mats, True)
        data, stats = export_model(
            mdl,
            fmt=fmt,
            scale_ratio=scale_ratio if scale_mode == "ratio" else None,
            target_length_mm=target_length_mm if scale_mode == "length" else None,
            hidden_parts=hidden_parts,
            z_up=z_up,
            ground_on_plate=ground,
            turret_yaw_deg=turret_yaw,
            gun_pitch_deg=gun_pitch,
            wheel_spin_deg=wheel_spin,
            solidify_mm=solidify_mm,
            flat_tracks=flat_tracks,
            tilt_barrel_45=tilt_barrel_45,
        )
    except Exception as e:
        return jsonify({"ok": False, "error": f"Export-Fehler: {e}"}), 500

    scale_tag = f"1-{int(scale_ratio)}" if scale_mode == "ratio" else f"{int(target_length_mm)}mm"
    if fmt == "kit_zip":
        out_name = f"{mdl.name}_{scale_tag}_bausatz.zip"
        mime = "application/zip"
    elif fmt == "split_zip":
        out_name = f"{mdl.name}_{scale_tag}_turm_wanne.zip"
        mime = "application/zip"
    elif fmt == "obj":
        out_name = f"{mdl.name}_{scale_tag}.obj"
        mime = "text/plain"
    else:
        out_name = f"{mdl.name}_{scale_tag}.stl"
        mime = "application/sla"

    resp = Response(data, mimetype=mime)
    resp.headers["Content-Disposition"] = f'attachment; filename="{out_name}"'
    resp.headers["X-Print-Stats"] = json.dumps(stats)
    return resp


if __name__ == "__main__":
    port = int(os.environ.get("ARMOR_FOUNDRY_PORT", "5178"))
    url = f"http://127.0.0.1:{port}"
    print(f"\n  Armor Foundry läuft auf: {url}")
    print(f"  Verknüpfter Asset-Ordner: {STATE['game_path'] or '(noch nicht gesetzt)'}\n")
    if os.environ.get("NO_BROWSER") != "1":
        threading.Timer(1.0, lambda: webbrowser.open(url)).start()
    app.run(host="127.0.0.1", port=port, debug=False, threaded=True)
