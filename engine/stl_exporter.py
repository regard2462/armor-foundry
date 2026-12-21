"""
3D-Print Exporter for Armor Foundry.
Supports:
- Binary STL (universal slicer format: Cura, PrusaSlicer, Bambu Studio, OrcaSlicer)
- Wavefront OBJ (with per-part groups)
- Split Turret & Hull ZIP (2 grounded STLs for physically rotatable turret)
- 6-Part Bausatz / Model Kit ZIP (Hull, Turret, Gun @ 45°, Left Running Gear flat,
  Right Running Gear flat, Accessories — optimal print quality & minimal supports!)
- Optional Vectorized Solidify (adds real wall thickness to zero-thickness game sheets)
"""

from __future__ import annotations

import io
import math
import re
import struct
import zipfile
from typing import Dict, List, Optional, Set, Tuple

import numpy as np

from .grp_parser import (
    MeshPart,
    ParsedModel,
    Angle,
    compute_posed_world_matrices,
    transform_vertices,
)


# =============================================================================
# Part Classification for 6-Part Model Kit ("Bausatz")
# =============================================================================

LEFT_RE = re.compile(r"(_l(_\d+|$)|_l_0|_l_drive|_l_back|_l_front|_l_idler|track_l)", re.I)
RIGHT_RE = re.compile(r"(_r(_\d+|$)|_r_0|_r_drive|_r_back|_r_front|_r_idler|track_r)", re.I)
ACCESSORY_RE = re.compile(r"(hatch|decor|mg_|antenna|lantern|lamp|optic|sight|smoke|grenade|cable|tool|box|bag|barrel_a|water|spare|flag)", re.I)
MAIN_GUN_RE = re.compile(r"(bone_gun|gun_barrel|gun_mask|mantlet|cannon|barrel_\d|gun_\d)", re.I)


def classify_kit_group(part: MeshPart, world_verts: np.ndarray) -> str:
    """Assign each part to one of the 6 optimal 3D-print kit sub-assemblies."""
    name = part.name
    low = name.lower()

    # 1. Left / Right Running Gear (tracks, road wheels, sprockets, suspension)
    if part.category in ("track", "wheel") or "suspension" in low or "track" in low or "wheel" in low:
        if LEFT_RE.search(low):
            return "laufwerk_links"
        if RIGHT_RE.search(low):
            return "laufwerk_rechts"
        # Fallback to world Z centroid (Right-Handed: -Z is left, +Z is right)
        z_mean = float(world_verts[:, 2].mean()) if len(world_verts) else 0.0
        return "laufwerk_links" if z_mean <= 0.0 else "laufwerk_rechts"

    # 2. Small Accessories / Fragile Details (printed separately at fine layer height)
    if ACCESSORY_RE.search(low) or part.category in ("decor", "optic"):
        # Keep main turret gun barrel out of accessories!
        if not MAIN_GUN_RE.search(low):
            return "zubehoer"

    # 3. Main Gun Barrel & Mantlet (printed at 45° for clean round barrel!)
    if part.category == "gun" or MAIN_GUN_RE.search(low):
        return "kanone"

    # 4. Turret (printed flat on turret ring, stays rotatable!)
    if part.in_turret or part.category == "turret" or "turret" in low:
        return "turm"

    # 5. Hull / Chassis
    return "wanne"


# =============================================================================
# Vectorized Solidify (Thickens zero-thickness single-sided game armor sheets)
# =============================================================================

def _weld_spatial_vertices(verts: np.ndarray, faces: np.ndarray, tol: float = 1e-4) -> Tuple[np.ndarray, np.ndarray]:
    """Merge duplicate vertices at UV/normal seams (STL has no UVs) and drop degenerate triangles."""
    if len(verts) == 0 or len(faces) == 0:
        return verts, faces
    q = np.round(verts / tol).astype(np.int64)
    q_view = np.ascontiguousarray(q).view(np.dtype((np.void, q.dtype.itemsize * 3))).ravel()
    _, first_idx, inverse = np.unique(q_view, return_index=True, return_inverse=True)
    w_verts = verts[first_idx].astype(np.float32)
    w_faces = inverse[faces].astype(np.uint32)
    # Remove degenerate triangles where two corners collapsed to the same welded vertex
    valid = (w_faces[:, 0] != w_faces[:, 1]) & (w_faces[:, 1] != w_faces[:, 2]) & (w_faces[:, 2] != w_faces[:, 0])
    return w_verts, w_faces[valid]


def _unify_winding(faces: np.ndarray, labels: np.ndarray, a: np.ndarray, b: np.ndarray, same_dir: np.ndarray) -> np.ndarray:
    """
    Neighbours (a[i], b[i]) must run along their edge in opposite directions. Some models mix
    both windings within one body, which slicers show as holes.
    """
    if not same_dir.any():
        return faces
    todo = np.isin(labels[a], np.unique(labels[a[same_dir]]))  # only shells with a conflict
    near: Dict[int, List[Tuple[int, bool]]] = {}
    for x, y, s in zip(a[todo].tolist(), b[todo].tolist(), same_dir[todo].tolist()):
        near.setdefault(x, []).append((y, s))
        near.setdefault(y, []).append((x, s))
    turned: Dict[int, bool] = {}
    for start in near:
        if start in turned:
            continue
        turned[start] = False
        stack = [start]
        while stack:
            cur = stack.pop()
            for other, s in near[cur]:
                if other not in turned:
                    turned[other] = turned[cur] != s
                    stack.append(other)
    flip = np.array([k for k, v in turned.items() if v], dtype=np.int64)
    out = faces.copy()
    out[flip] = out[flip][:, [0, 2, 1]]
    return out


def _face_shells(faces: np.ndarray, n_v: int) -> Tuple[np.ndarray, np.ndarray]:
    """
    Returns (faces, shell label of each face), with the same winding within each shell.
    Shell: faces joined by a shared edge (exactly two faces).
    Bodies that merely touch in a corner or along an edge stay separate, otherwise one
    of them could end up inside out.
    """
    n_f = len(faces)
    f = faces.astype(np.int64)
    edges = np.sort(np.vstack((f[:, [0, 1]], f[:, [1, 2]], f[:, [2, 0]])), axis=1)
    keys = edges[:, 0] * n_v + edges[:, 1]
    owner = np.tile(np.arange(n_f), 3)
    order = np.argsort(keys, kind="stable")
    keys, owner = keys[order], owner[order]
    _u, start, counts = np.unique(keys, return_index=True, return_counts=True)
    pairs = start[counts == 2]
    a, b = owner[pairs], owner[pairs + 1]
    forward = np.concatenate((f[:, 0] < f[:, 1], f[:, 1] < f[:, 2], f[:, 2] < f[:, 0]))[order]
    same_dir = forward[pairs] == forward[pairs + 1]

    labels = np.arange(n_f, dtype=np.int64)
    while True:
        la, lb = labels[a], labels[b]
        if np.array_equal(la, lb):
            return _unify_winding(faces, labels, a, b, same_dir), labels
        lo, hi = np.minimum(la, lb), np.maximum(la, lb)
        np.minimum.at(labels, hi, lo)  # hook the higher root below the lower one
        while True:  # pointer jumping, so long chains (track links) converge quickly
            jumped = labels[labels]
            if np.array_equal(jumped, labels):
                break
            labels = jumped


def _boundary_edges(faces: np.ndarray, n_v: int) -> np.ndarray:
    """
    Directed edges [E, 2] that more faces run along in one direction than in the other, once per
    surplus face. Besides open borders these are twisted sheets and three faces in one edge.
    """
    f = faces.astype(np.int64)
    d = np.vstack((f[:, [0, 1]], f[:, [1, 2]], f[:, [2, 0]]))
    keys = d.min(axis=1) * n_v + d.max(axis=1)
    uniq, inverse = np.unique(keys, return_inverse=True)
    n = np.bincount(inverse.ravel(), weights=np.where(d[:, 0] < d[:, 1], 1, -1)).astype(np.int64)
    edges = np.column_stack((uniq // n_v, uniq % n_v))
    edges[n < 0] = edges[n < 0][:, ::-1]
    return np.repeat(edges, np.abs(n), axis=0)


def _join_corners(faces: np.ndarray, shell: np.ndarray, n_v: int) -> np.ndarray:
    """
    Joins the corners of neighbouring faces to vertices, but only within a shell and only between
    two faces with matching direction. Every edge then has at most two faces. Returns a vertex
    label for each of the 3 * F corners.
    """
    n_f = len(faces)
    f = faces.astype(np.int64)
    start = np.arange(n_f * 3)
    end = start - start % 3 + (start % 3 + 1) % 3
    a, b = f.ravel(), f.ravel()[end]
    forward = a < b
    low, high = np.where(forward, start, end), np.where(forward, end, start)
    edge = np.unique(np.minimum(a, b) * n_v + np.maximum(a, b), return_inverse=True)[1].reshape(-1)
    group = np.unique(edge * n_f + np.repeat(shell, 3), return_inverse=True)[1].reshape(-1)
    # n-th forward face of an edge belongs to its n-th backward face
    order = np.lexsort((forward, group))
    key = (group * 2 + forward)[order]
    first = np.flatnonzero(np.r_[True, key[1:] != key[:-1]])
    rank = np.empty(len(key), dtype=np.int64)
    rank[order] = np.arange(len(key)) - np.repeat(first, np.diff(np.r_[first, len(key)]))
    pair = group * (int(rank.max()) + 1) + rank
    _p, fi, bi = np.intersect1d(pair[forward], pair[~forward], assume_unique=True, return_indices=True)
    fi, bi = np.flatnonzero(forward)[fi], np.flatnonzero(~forward)[bi]
    x = np.concatenate((low[fi], high[fi]))
    y = np.concatenate((low[bi], high[bi]))
    label = np.arange(n_f * 3)
    while True:
        m = np.minimum(label[x], label[y])
        if np.array_equal(label[x], label[y]):
            return label
        np.minimum.at(label, x, m)
        np.minimum.at(label, y, m)
        label = label[label]


_VERTEX_STEP = np.array([0.8191725134, 0.6710436067, 0.5497004779])


def prepare_print_mesh(verts: np.ndarray, faces: np.ndarray, thickness_mm: float = 0.0, seed: int = 0) -> Tuple[np.ndarray, np.ndarray]:
    """
    Weld seams, orient every connected shell outward and, when `thickness_mm` > 0,
    give open single-sided shells (skirts, hatches, shields) a real wall thickness.
    Closed shells stay untouched so volumes are not doubled.
    """
    if len(verts) == 0 or len(faces) == 0:
        return verts, faces
    verts, faces = _weld_spatial_vertices(verts, faces, tol=1e-3)
    n_v = len(verts)
    if n_v == 0 or len(faces) == 0:
        return verts, faces
    # Double-sided sheets come as the same triangle twice: keep one copy
    _u, keep = np.unique(np.sort(faces, axis=1), axis=0, return_index=True)
    faces = faces[np.sort(keep)]

    faces, shell = _face_shells(faces, n_v)
    corner = _join_corners(faces, shell, n_v)
    _c, first, inverse = np.unique(corner, return_index=True, return_inverse=True)
    _s, labels = np.unique(shell[first // 3], return_inverse=True)
    verts = verts[faces.ravel()[first]]
    faces = inverse.reshape(-1, 3).astype(np.uint32)
    n_v = len(verts)
    face_lab = labels[faces[:, 0]]

    # Outward orientation per shell: signed volume around the shell's centroid
    cnt = np.bincount(labels, minlength=n_v).astype(np.float64)
    cen = np.zeros((n_v, 3), dtype=np.float64)
    np.add.at(cen, labels, verts.astype(np.float64))
    cen /= np.maximum(cnt, 1.0)[:, None]
    tris = verts[faces].astype(np.float64) - cen[face_lab][:, None, :]
    vol = np.einsum("ij,ij->i", tris[:, 0], np.cross(tris[:, 1], tris[:, 2]))
    shell_vol = np.zeros(n_v, dtype=np.float64)
    np.add.at(shell_vol, face_lab, vol)
    flip = shell_vol[face_lab] < 0.0
    faces = faces.copy()
    faces[flip] = faces[flip][:, [0, 2, 1]]

    # Slicers match edges by position and mix up faces that share an edge exactly without belonging
    # together, so every vertex is moved by its own few thousandths of a millimetre.
    n = seed * 1000003 + np.arange(n_v) + 1
    nudge = (np.outer(n, _VERTEX_STEP) % 1.0 - 0.5) * 0.01
    verts = (verts + nudge).astype(np.float32)

    if thickness_mm <= 0.05:
        return verts, faces

    boundary = _boundary_edges(faces, n_v)
    if len(boundary) == 0:
        return verts, faces
    open_shell = np.zeros(n_v, dtype=bool)
    open_shell[labels[boundary[:, 0]]] = True
    open_faces = faces[open_shell[face_lab]]

    # Smooth per-vertex normals of the open shells
    t = verts[open_faces]
    fn = np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0])
    vn = np.zeros((n_v, 3), dtype=np.float32)
    for k in range(3):
        np.add.at(vn, open_faces[:, k], fn)
    vn = vn / np.maximum(np.linalg.norm(vn, axis=1, keepdims=True), 1e-8)

    # Tiny shells get at most a fifth of their own size, so they are not turned inside out
    lo = np.full((n_v, 3), np.inf, dtype=np.float64)
    hi = np.full((n_v, 3), -np.inf, dtype=np.float64)
    np.minimum.at(lo, labels, verts)
    np.maximum.at(hi, labels, verts)
    size = np.linalg.norm(np.where(np.isfinite(hi - lo), hi - lo, 0.0), axis=1)
    thick = np.minimum(float(thickness_mm), 0.2 * size[labels])[:, None]
    inner_verts = (verts - vn * thick).astype(np.float32)
    inner_faces = open_faces[:, [0, 2, 1]] + np.uint32(n_v)
    a = boundary[:, 0].astype(np.uint32)
    b = boundary[:, 1].astype(np.uint32)
    rim1 = np.column_stack((a, a + np.uint32(n_v), b))
    rim2 = np.column_stack((b, a + np.uint32(n_v), b + np.uint32(n_v)))
    return np.vstack((verts, inner_verts)), np.vstack((faces, inner_faces, rim1, rim2))


def solidify_mesh(verts: np.ndarray, faces: np.ndarray, thickness_mm: float) -> Tuple[np.ndarray, np.ndarray]:
    return prepare_print_mesh(verts, faces, thickness_mm)


# =============================================================================
# Coordinate & Orientation Helpers
# =============================================================================

def _collect_world_parts(
    model: ParsedModel,
    hidden_parts: Optional[Set[str]] = None,
    turret_yaw_deg: Angle = 0.0,
    gun_pitch_deg: Angle = 0.0,
    wheel_spin_deg: float = 0.0,
) -> List[Tuple[MeshPart, np.ndarray]]:
    hidden = hidden_parts or set()
    use_pose = (
        model.skeleton is not None
        and any(
            abs(a) > 1e-4
            for angle in (turret_yaw_deg, gun_pitch_deg, wheel_spin_deg)
            for a in (angle.values() if isinstance(angle, dict) else (angle,))
        )
    )
    posed_wtms = (
        compute_posed_world_matrices(
            model.skeleton,
            turret_yaw_deg=turret_yaw_deg,
            gun_pitch_deg=gun_pitch_deg,
            wheel_spin_deg=wheel_spin_deg,
        )
        if use_pose
        else None
    )

    result = []
    for part in model.parts:
        if part.name in hidden:
            continue
        if len(part.vertices) == 0 or len(part.faces) == 0:
            continue
        wtm = part.wtm
        if posed_wtms is not None and not part.skinned and 0 <= part.node_idx < len(posed_wtms):
            wtm = posed_wtms[part.node_idx]
        v_world = transform_vertices(part.vertices, wtm).astype(np.float32)
        result.append((part, v_world))
    return result


def _compute_scale_mm_per_m(
    all_parts: List[Tuple[MeshPart, np.ndarray]],
    scale_ratio: Optional[float],
    target_length_mm: Optional[float],
) -> float:
    if not all_parts:
        return 1000.0 / 72.0
    all_v = np.vstack([v for _p, v in all_parts])
    raw_size = all_v.max(axis=0) - all_v.min(axis=0)
    if target_length_mm is not None and target_length_mm > 0:
        max_horiz = float(max(raw_size[0], raw_size[2], 1e-4))
        return float(target_length_mm) / max_horiz
    ratio = float(scale_ratio) if (scale_ratio and scale_ratio > 0) else 72.0
    return 1000.0 / ratio


def _rotate_z_up_meshes(meshes: List[Tuple[str, np.ndarray, np.ndarray]], rot_3x3: np.ndarray) -> List[Tuple[str, np.ndarray, np.ndarray]]:
    return [(n, (v @ rot_3x3.T).astype(np.float32), f) for n, v, f in meshes]


def _rot_x(deg: float) -> np.ndarray:
    r = math.radians(deg)
    c, s = math.cos(r), math.sin(r)
    return np.array([[1, 0, 0], [0, c, -s], [0, s, c]], dtype=np.float32)


def _rot_y(deg: float) -> np.ndarray:
    r = math.radians(deg)
    c, s = math.cos(r), math.sin(r)
    return np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]], dtype=np.float32)


def _group(n: int, a: np.ndarray, b: np.ndarray) -> np.ndarray:
    """Label 0..n-1 by connected groups, given the links a[i]-b[i]."""
    parent = list(range(n))

    def find(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for x, y in zip(a.tolist(), b.tolist()):
        rx, ry = find(x), find(y)
        if rx != ry:
            parent[ry] = rx
    return np.unique([find(i) for i in range(n)], return_inverse=True)[1].reshape(-1)


def _lay_out_pieces(
    meshes: List[Tuple[str, np.ndarray, np.ndarray]], units: Optional[List[int]] = None, gap_mm: float = 3.0
) -> List[Tuple[str, np.ndarray, np.ndarray]]:
    """
    Accessories sit all over the vehicle, so most of them would hang in the air. Put every loose
    piece on the plate and lay the pieces out next to each other. A piece is what touches each
    other or, with `units`, all meshes with the same unit (such as everything on one turret).
    """
    ofs = np.cumsum([0] + [len(v) for _n, v, _f in meshes])
    verts = np.vstack([v for _n, v, _f in meshes])
    faces = np.vstack([f.astype(np.int64) + o for (_n, _v, f), o in zip(meshes, ofs)])
    if len(faces) == 0:
        return meshes
    used, inv = np.unique(faces, return_inverse=True)
    faces = inv.reshape(-1, 3)
    verts = verts[used]
    # Bodies: triangles that share a vertex position
    same = np.unique(verts, axis=0, return_inverse=True)[1].reshape(-1)
    fs = same[faces]
    body = _group(int(same.max()) + 1, np.concatenate((fs[:, 0], fs[:, 0])), np.concatenate((fs[:, 1], fs[:, 2])))[same]
    n_b = int(body.max()) + 1
    lo, hi = np.full((n_b, 3), np.inf), np.full((n_b, 3), -np.inf)
    np.minimum.at(lo, body, verts)
    np.maximum.at(hi, body, verts)
    # Pieces: bodies whose boxes touch
    if units is None:
        links = [np.nonzero(((lo <= hi[i] + 0.05) & (hi >= lo[i] - 0.05)).all(axis=1))[0] for i in range(n_b)]
        src = np.repeat(np.arange(n_b), [len(k) for k in links])
        piece = _group(n_b, src, np.concatenate(links))
    else:
        unit_of = np.zeros(n_b, dtype=np.int64)
        unit_of[body] = np.repeat(units, np.diff(ofs))[used]
        piece = np.unique(unit_of, return_inverse=True)[1].reshape(-1)
    n_p = int(piece.max()) + 1
    plo, phi = np.full((n_p, 3), np.inf), np.full((n_p, 3), -np.inf)
    np.minimum.at(plo, piece, lo)
    np.maximum.at(phi, piece, hi)

    # Rows of roughly equal length, deepest pieces first
    size = phi - plo
    row_len = max(math.sqrt(float(((size[:, 0] + gap_mm) * (size[:, 1] + gap_mm)).sum())) * 1.2, float(size[:, 0].max()))
    shift = np.zeros((n_p, 3))
    x = y = depth = 0.0
    for p in np.argsort(-size[:, 1], kind="stable"):
        if x > 0 and x + size[p, 0] > row_len:
            x, y, depth = 0.0, y + depth + gap_mm, 0.0
        shift[p] = (x - plo[p, 0], y - plo[p, 1], -plo[p, 2])
        x += size[p, 0] + gap_mm
        depth = max(depth, float(size[p, 1]))
    vert_piece = piece[body]
    verts = (verts + shift[vert_piece]).astype(np.float32)
    face_piece = vert_piece[faces[:, 0]]
    return [(f"piece_{p + 1}", verts, faces[face_piece == p].astype(np.uint32)) for p in range(n_p)]


def _flatten_base(meshes: List[Tuple[str, np.ndarray, np.ndarray]]) -> List[Tuple[str, np.ndarray, np.ndarray]]:
    """
    Pieces that stand on a thin edge or a tiny knob do not stick to the plate, and slicers refuse
    them. Press the lowest fraction of a millimetre flat until there is something to stand on.
    """
    tris = np.vstack([v[f] for _n, v, f in meshes if len(f)]).astype(np.float64)
    z0, z1 = tris[..., 2].min(), tris[..., 2].max()
    limit = min(0.6, 0.15 * (z1 - z0))
    tris = tris[tris[..., 2].min(axis=1) < z0 + limit + 0.11]
    p = tris.reshape(-1, 3)
    foot = np.prod(np.ptp(np.vstack([v for _n, v, _f in meshes])[:, :2], axis=0))
    cut, printable = limit, False
    for d in (0.0, 0.1, 0.2, 0.3, 0.45, 0.6):
        if d > limit or not len(p):
            break
        area, length = _section(tris, z0 + d + 0.1)
        if area < 0.5 or 2 * area / length < 0.4:
            continue
        if not printable:
            cut, printable = d, True
        if area >= 0.02 * foot:
            cut = d
            break
    if cut <= 0:
        return meshes
    out = []
    for name, v, f in meshes:
        v = v.copy()
        v[:, 2] = np.maximum(v[:, 2], np.float32(z0 + cut))
        out.append((name, v, f))
    return out


def _section(tris: np.ndarray, z: float) -> Tuple[float, float]:
    """Area and outline length of the cross-section at height z."""
    d = tris[..., 2] - z
    hit = (d.min(axis=1) < 0) & (d.max(axis=1) >= 0)
    t, d = tris[hit], d[hit]
    start, end = np.zeros((len(t), 2)), np.zeros((len(t), 2))
    for a, b in ((0, 1), (1, 2), (2, 0)):
        k = (d[:, a] < 0) != (d[:, b] < 0)
        p = t[k, a, :2] + (t[k, b, :2] - t[k, a, :2]) * (d[k, a] / (d[k, a] - d[k, b]))[:, None]
        up = d[k, a] < 0
        idx = np.nonzero(k)[0]
        start[idx[up]] = p[up]
        end[idx[~up]] = p[~up]
    area = abs(float((start[:, 0] * end[:, 1] - end[:, 0] * start[:, 1]).sum())) / 2
    return area, max(float(np.linalg.norm(end - start, axis=1).sum()), 1e-9)


def _transform_to_print_space(
    meshes: List[Tuple[str, np.ndarray, np.ndarray]],
    scale_mm_per_m: float,
    z_up: bool = True,
    ground_on_plate: bool = True,
    extra_rot: Optional[np.ndarray] = None,
    solidify_mm: float = 0.0,
    separate: bool = False,
    units: Optional[List[int]] = None,
    flat_base: bool = False,
) -> Tuple[List[Tuple[str, np.ndarray, np.ndarray]], dict]:
    if not meshes:
        return [], {"length_mm": 0, "width_mm": 0, "height_mm": 0, "triangles": 0, "scale_mm_per_m": scale_mm_per_m}

    transformed = []
    for i, (name, verts, faces) in enumerate(meshes):
        v = verts * scale_mm_per_m
        if z_up:
            # (x, y, z) -> (x, -z, y) so Z is up, X is forward, Y is right
            v = np.column_stack((v[:, 0], -v[:, 2], v[:, 1])).astype(np.float32)
        if extra_rot is not None:
            v = (v @ extra_rot.T).astype(np.float32)
        v, faces = prepare_print_mesh(v, faces, solidify_mm, seed=i)
        transformed.append((name, v, faces))
    if z_up and ground_on_plate:
        if separate:
            transformed = _lay_out_pieces(transformed, units)
        if flat_base:
            # Laid out pieces stand on their own, everything else has one common base
            transformed = [_flatten_base([m])[0] for m in transformed] if separate else _flatten_base(transformed)
            transformed = [(n, v - (0, 0, v[:, 2].min()), f) for n, v, f in transformed] if separate else transformed
            transformed = [(n, v.astype(np.float32), f) for n, v, f in transformed]

    all_t = np.vstack([m[1] for m in transformed])
    tmin = all_t.min(axis=0)
    tmax = all_t.max(axis=0)

    if ground_on_plate:
        if z_up:
            cx = (tmin[0] + tmax[0]) * 0.5
            cy = (tmin[1] + tmax[1]) * 0.5
            shift = np.array([-cx, -cy, -tmin[2]], dtype=np.float32)
        else:
            cx = (tmin[0] + tmax[0]) * 0.5
            cz = (tmin[2] + tmax[2]) * 0.5
            shift = np.array([-cx, -tmin[1], -cz], dtype=np.float32)
        transformed = [(name, v + shift, f) for name, v, f in transformed]
        tmin = tmin + shift
        tmax = tmax + shift

    size_mm = tmax - tmin
    tri_count = sum(len(m[2]) for m in transformed)
    stats = {
        "length_mm": round(float(size_mm[0]), 1),
        "width_mm": round(float(size_mm[1] if z_up else size_mm[2]), 1),
        "height_mm": round(float(size_mm[2] if z_up else size_mm[1]), 1),
        "triangles": int(tri_count),
        "scale_mm_per_m": round(scale_mm_per_m, 4),
    }
    return transformed, stats


def _pack_binary_stl(label: str, meshes: List[Tuple[str, np.ndarray, np.ndarray]], stats: dict) -> bytes:
    if not meshes:
        header = f"Armor Foundry: {label} (Empty)".encode("ascii", errors="ignore")[:80].ljust(80, b" ")
        return header + struct.pack("<I", 0)

    tris = np.vstack([verts[faces] for _n, verts, faces in meshes]).astype(np.float32)
    e1 = tris[:, 1] - tris[:, 0]
    e2 = tris[:, 2] - tris[:, 0]
    normals = np.cross(e1, e2)
    norms = np.linalg.norm(normals, axis=1, keepdims=True)
    valid = norms[:, 0] > 1e-10
    if not np.all(valid):
        tris = tris[valid]
        normals = normals[valid]
        norms = norms[valid]
    normals = normals / np.maximum(norms, 1e-12)
    tri_count = len(tris)

    stl_dtype = np.dtype(
        [
            ("normal", "<f4", (3,)),
            ("v0", "<f4", (3,)),
            ("v1", "<f4", (3,)),
            ("v2", "<f4", (3,)),
            ("attr", "<u2"),
        ]
    )
    records = np.empty(tri_count, dtype=stl_dtype)
    records["normal"] = normals
    records["v0"] = tris[:, 0]
    records["v1"] = tris[:, 1]
    records["v2"] = tris[:, 2]
    records["attr"] = 0

    header_text = f"Armor Foundry Export: {label} ({stats['length_mm']}x{stats['width_mm']}x{stats['height_mm']}mm)".encode(
        "ascii", errors="ignore"
    )
    header = header_text[:80].ljust(80, b" ")
    stats["triangles"] = int(tri_count)
    return header + struct.pack("<I", tri_count) + records.tobytes()


def _pack_obj(label: str, meshes: List[Tuple[str, np.ndarray, np.ndarray]], stats: dict) -> bytes:
    lines = [
        f"# Armor Foundry 3D Export: {label}",
        f"# Dimensions (mm): {stats['length_mm']} x {stats['width_mm']} x {stats['height_mm']}",
        "",
    ]
    v_offset = 1
    for name, verts, faces in meshes:
        lines.append(f"o {name}")
        for v in verts:
            lines.append(f"v {v[0]:.4f} {v[1]:.4f} {v[2]:.4f}")
        f_idx = faces + v_offset
        for f in f_idx:
            lines.append(f"f {f[0]} {f[1]} {f[2]}")
        v_offset += len(verts)
    return ("\n".join(lines) + "\n").encode("utf-8")


def export_model(
    model: ParsedModel,
    fmt: str = "stl",  # 'stl' | 'obj' | 'split_zip' | 'kit_zip'
    scale_ratio: Optional[float] = 72.0,
    target_length_mm: Optional[float] = None,
    hidden_parts: Optional[Set[str]] = None,
    z_up: bool = True,
    ground_on_plate: bool = True,
    turret_yaw_deg: Angle = 0.0,
    gun_pitch_deg: Angle = 0.0,
    wheel_spin_deg: float = 0.0,
    solidify_mm: float = 0.8,
    flat_tracks: bool = True,
    tilt_barrel_45: bool = True,
) -> Tuple[bytes, dict]:
    full_parts = _collect_world_parts(
        model,
        hidden_parts=hidden_parts,
        turret_yaw_deg=turret_yaw_deg,
        gun_pitch_deg=gun_pitch_deg,
        wheel_spin_deg=wheel_spin_deg,
    )
    if not full_parts:
        raise ValueError("Keine sichtbaren Bauteile zum Exportieren.")
    scale_mm = _compute_scale_mm_per_m(full_parts, scale_ratio, target_length_mm)
    turrets = set(model.rig_nodes.get("turret", [])) if model.rig_nodes else set()

    def turret_of(part: MeshPart) -> int:
        """Skeleton node of the turret that carries this part, or -1."""
        cur, steps = part.node_idx, 0
        while model.skeleton is not None and cur >= 0 and steps < 64:
            if cur in turrets:
                return cur
            cur, steps = model.skeleton.nodes[cur].parent_idx, steps + 1
        return -1


    # -------------------------------------------------------------------------
    # MODE A: 6-Part Bausatz (.ZIP) — Optimal 3D Print Quality!
    # -------------------------------------------------------------------------
    if fmt == "kit_zip":
        neutral_parts = _collect_world_parts(model, hidden_parts=hidden_parts)
        unit_of: Dict[str, int] = {}
        buckets: Dict[str, List[Tuple[str, np.ndarray, np.ndarray]]] = {
            "wanne": [],
            "turm": [],
            "kanone": [],
            "laufwerk_links": [],
            "laufwerk_rechts": [],
            "zubehoer": [],
        }
        for part, vw in neutral_parts:
            g = classify_kit_group(part, vw)
            buckets[g].append((part.name, vw, part.faces))
            unit_of[part.name] = turret_of(part)

        # Pieces too small to print on their own go with the accessories
        for key in ("wanne", "turm", "kanone", "laufwerk_links", "laufwerk_rechts"):
            if buckets[key]:
                allv = np.vstack([v for _n, v, _f in buckets[key]])
                if float((allv.max(axis=0) - allv.min(axis=0)).max()) * scale_mm < 2.0:
                    buckets["zubehoer"].extend(buckets[key])
                    buckets[key] = []

        kit_spec = [
            ("wanne", "01_wanne.stl", None, "Flach auf Bodenplatte drucken (minimaler Support)."),
            ("turm", "02_turm.stl", None, "Turmring nach unten flach auf Druckbett; bleibt drehbar!"),
            ("kanone", "03_kanone.stl", _rot_y(-45.0) if (z_up and tilt_barrel_45) else None, "45°-Ausrichtung mit Tree-Supports für perfekt rundes, stabiles Rohr."),
            ("laufwerk_links", "04_laufwerk_links.stl", _rot_x(90.0) if (z_up and flat_tracks) else None, "Flach auf Innenseite gelegt (Außenseite nach oben = scharfe Laufrollen!)."),
            ("laufwerk_rechts", "05_laufwerk_rechts.stl", _rot_x(-90.0) if (z_up and flat_tracks) else None, "Flach auf Innenseite gelegt (Außenseite nach oben = scharfe Laufrollen!)."),
            ("zubehoer", "06_zubehoer.stl", None, "Kleinteile (MGs, Luken, Details) liegen einzeln auf dem Druckbett, mit feinster Schichthöhe separat drucken."),
        ]

        zbuf = io.BytesIO()
        all_stats = {}
        readme_lines = [
            f"Armor Foundry — 6-Teile 3D-Druck-Bausatz ({model.name})",
            "=" * 60,
            f"Maßstab / Faktor: {scale_mm:.2f} mm pro Meter" + (f" | Solidify: {solidify_mm:.1f} mm" if solidify_mm > 0.05 else ""),
            "",
            "Enthaltene Bauteile (alle flach bei Z = 0 auf dem Druckbett):",
        ]

        with zipfile.ZipFile(zbuf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            for key, fname, rot, tip in kit_spec:
                raw_m = buckets[key]
                if not raw_m:
                    continue
                # Avoid thickening already-solid tiny tracks if not needed, apply solidify cleanly
                part_sol = solidify_mm if key in ("wanne", "turm", "kanone", "zubehoer") else min(solidify_mm, 0.5)
                prep_m, st = _transform_to_print_space(
                    raw_m,
                    scale_mm,
                    z_up=z_up,
                    ground_on_plate=ground_on_plate,
                    extra_rot=rot,
                    solidify_mm=part_sol,
                    separate=key in ("zubehoer", "kanone") or (key == "turm" and len({unit_of[n] for n, _v, _f in raw_m}) > 1),
                    units=[unit_of[n] for n, _v, _f in raw_m] if key == "turm" else None,
                    flat_base=True,
                )
                stl_bytes = _pack_binary_stl(f"{model.name}_{key}", prep_m, st)
                zf.writestr(fname, stl_bytes)
                all_stats[key] = st
                readme_lines.append(
                    f"  - {fname:24s}: {st['length_mm']:5.1f} x {st['width_mm']:5.1f} x {st['height_mm']:5.1f} mm "
                    f"({st['triangles']:,} Dreiecke)\n      Tipp: {tip}"
                )

            if not buckets["turm"]:
                readme_lines.append("  (Kein 02_turm.stl: dieses Modell hat keinen drehbaren Turm.)")
            readme_lines += [
                "",
                "Empfohlene Slicer-Einstellungen (Bambu Studio / OrcaSlicer / PrusaSlicer / Cura):",
                "  - Einmal 'Modell reparieren / Non-Manifold korrigieren' ausführen",
                "  - 'Dünne Wände erkennen' (Detect Thin Walls) aktivieren",
                "  - Stützstrukturen einschalten: Tree / Organic Supports (leicht entfernbar, kaum Narben)",
                "  - FDM: 0.12 mm Schichthöhe (oder 0.08 mm für 1:72) | Resin: 0.03-0.05 mm",
                "  - Einzelteile nach dem Druck mit Sekundenkleber (CA) zusammenkleben (Turm lose lassen zum Drehen!).",
            ]
            zf.writestr("DRUCK_ANLEITUNG.txt", "\n".join(readme_lines) + "\n")
        return zbuf.getvalue(), all_stats

    # -------------------------------------------------------------------------
    # MODE B: 2-Part Split (Turret & Hull ZIP)
    # -------------------------------------------------------------------------
    if fmt == "split_zip":
        neutral_parts = _collect_world_parts(model, hidden_parts=hidden_parts, wheel_spin_deg=wheel_spin_deg)
        hull_raw = [(p.name, vw, p.faces) for p, vw in neutral_parts if not p.in_turret]
        turret_parts = [
            (p, vw)
            for p, vw in _collect_world_parts(model, hidden_parts=hidden_parts, gun_pitch_deg=gun_pitch_deg)
            if p.in_turret
        ]
        turret_raw = [(p.name, vw, p.faces) for p, vw in turret_parts]
        units = [turret_of(p) for p, _vw in turret_parts]
        hull_m, hull_stats = _transform_to_print_space(hull_raw, scale_mm, z_up=z_up, ground_on_plate=ground_on_plate, solidify_mm=solidify_mm)
        turret_m, turret_stats = _transform_to_print_space(
            turret_raw, scale_mm, z_up=z_up, ground_on_plate=ground_on_plate, solidify_mm=solidify_mm,
            separate=len(set(units)) > 1, units=units, flat_base=True,
        )

        zbuf = io.BytesIO()
        with zipfile.ZipFile(zbuf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            if hull_m:
                zf.writestr(f"{model.name}_wanne.stl", _pack_binary_stl(f"{model.name}_wanne", hull_m, hull_stats))
            if turret_m:
                zf.writestr(f"{model.name}_turm.stl", _pack_binary_stl(f"{model.name}_turm", turret_m, turret_stats))
            readme = (
                f"Armor Foundry — Turm & Wanne Export ({model.name})\n"
                f"Wanne: {hull_stats['length_mm']} x {hull_stats['width_mm']} x {hull_stats['height_mm']} mm ({hull_stats['triangles']} Dreiecke)\n"
                f"Turm:  {turret_stats['length_mm']} x {turret_stats['width_mm']} x {turret_stats['height_mm']} mm ({turret_stats['triangles']} Dreiecke)\n"
            )
            zf.writestr("DRUCK_ANLEITUNG.txt", readme)
        return zbuf.getvalue(), {"hull": hull_stats, "turret": turret_stats}

    # -------------------------------------------------------------------------
    # MODE C: Single STL or OBJ
    # -------------------------------------------------------------------------
    raw_meshes = [(p.name, vw, p.faces) for p, vw in full_parts]
    meshes, stats = _transform_to_print_space(raw_meshes, scale_mm, z_up=z_up, ground_on_plate=ground_on_plate, solidify_mm=solidify_mm)
    if fmt == "obj":
        return _pack_obj(model.name, meshes, stats), stats
    return _pack_binary_stl(model.name, meshes, stats), stats
