"""
Real 3D Physical Track-Link Assembler using War Thunder's phys_tracks.grp assets.
Extracts real 3D track-link meshes (grousers, guide horns, pins, rubber pads)
from content/base/res/phys_tracks.grp and wraps them around each tank's exact
track_l / track_r 3D loop curve for ultra-detailed viewing & 3D printing!
"""

from __future__ import annotations

import math
import os
import re
from typing import Dict, List, Optional, Tuple

import numpy as np

from .grp_parser import CLASS_DYN_MODEL, GrpArchive, MeshPart, ParsedModel, transform_vertices

# Known historical track-type mappings where the track asset has a technical designation
TRACK_ALIASES: Dict[str, str] = {
    "ger_e100": "ger_kgs_73_800_152_phys_track_line",
    "ger_maus": "ger_kgs_73_800_152_phys_track_line",
    "ger_tiger_ii": "ger_kgs_73_800_152_phys_track_line",
    "ger_panzerjager_tiger": "ger_kgs_73_800_152_phys_track_line",
    "ger_pzkpfw_vi_ausf_b": "ger_kgs_73_800_152_phys_track_line",
    "ger_pzkpfw_vi_ausf_h": "ger_pzkpfw_vi_tiger_early_phys_track_line",
    "ger_pzkpfw_vi_ausf_e": "ger_pzkpfw_vi_tiger_late_phys_track_line",
    "ger_pzkpfw_v": "ger_kgs64_660_150_phys_track_line",
    "ger_panther": "ger_kgs64_660_150_phys_track_line",
    "ger_leopard_2": "ger_leopard_2a5_phys_track_line",
    "ger_leopard_1": "ger_diehl_640a_phys_track_line",
    "fr_leopard_1": "ger_diehl_640a_phys_track_line",
    "us_m1a1": "us_m1_abrams_phys_track_line",
    "us_m1a2": "us_m1a2_abrams_phys_track_line",
    "usa_m1": "us_m1_abrams_phys_track_line",
    "ussr_t_34": "ussr_t_34_phys_track_line",
    "germ_t_34": "ussr_t_34_phys_track_line",
    "cn_ztz_99": "cn_ztz_99_phys_track_line",
}


class PhysTrackLibrary:
    def __init__(self, game_root: str):
        self.game_root = game_root
        self.grp_path = os.path.join(game_root, "content", "base", "res", "phys_tracks.grp")
        self._arc: Optional[GrpArchive] = None
        self._dyn_names: List[str] = []
        self._link_cache: Dict[str, Tuple[np.ndarray, np.ndarray, np.ndarray, float, float, str]] = {}
        if os.path.isfile(self.grp_path):
            try:
                self._arc = GrpArchive(self.grp_path)
                self._dyn_names = [e.name for e in self._arc.entries if e.class_id == CLASS_DYN_MODEL]
            except Exception:
                self._arc = None

    @property
    def available(self) -> bool:
        return self._arc is not None and len(self._dyn_names) > 0

    def find_track_asset(self, track_tex_name: str, grp_stem: str, side: str = "l") -> Optional[str]:
        """Match a tank's track texture or filename to its real phys_tracks.grp DynModel."""
        if not self.available:
            return None

        # Normalize candidates
        tex_base = re.sub(r"_track_(c|n|ao).*$", "", (track_tex_name or "").lower())
        tex_base = re.sub(r"_phys_track.*$", "", tex_base)
        stem_low = grp_stem.lower()
        stem_ger = re.sub(r"^germ_", "ger_", stem_low)

        # 1. Exact direct match on track texture stem or filename
        for base in (tex_base, stem_low, stem_ger):
            if not base:
                continue
            for cand in (
                f"{base}_phys_track_line_{side}",
                f"{base}_phys_track_line",
                f"{base}_phys_track_{side}",
            ):
                if cand in self._dyn_names:
                    return cand

        # 2. Explicit known historical track aliases
        for key, target in TRACK_ALIASES.items():
            if key in tex_base or key in stem_low or key in stem_ger:
                for cand in (f"{target}_{side}", target):
                    if cand in self._dyn_names:
                        return cand

        # 3. Best token overlap match across all 188 phys_tracks.grp assets
        tokens = set(re.split(r"[_\-]+", (tex_base or stem_ger))) - {"", "ger", "germ", "us", "usa", "ussr", "uk", "cn", "fr", "it", "jp", "se", "sw", "il", "track", "phys", "line", "l", "r", "new", "mod", "ausf"}
        if not tokens:
            return None
        best_name = None
        best_score = 0
        for dn in self._dyn_names:
            if dn.endswith("_r") and side == "l":
                continue
            if dn.endswith("_l") and side == "r":
                continue
            dn_toks = set(re.split(r"[_\-]+", dn.lower()))
            overlap = len(tokens & dn_toks)
            if overlap >= 2 and overlap > best_score:
                best_score = overlap
                best_name = dn
        return best_name

    def _get_single_link(self, asset_name: str) -> Optional[Tuple[np.ndarray, np.ndarray, np.ndarray, float, float, str]]:
        """
        Extract one complete 3D track link (shoe + optional end connector) centered at origin.
        Returns (verts_Nx3, uvs_Nx2, faces_Mx3, pitch_m, width_m, tex_stem).
        """
        if asset_name in self._link_cache:
            return self._link_cache[asset_name]
        if not self._arc:
            return None

        mdl = self._arc.load_dynmodel(model_name=asset_name, lod_index=0)
        if not mdl.parts:
            return None

        # Measure real link pitch from node 0 vs node 1 translation along X
        p0_parts = [p for p in mdl.parts if p.name in ("0", "0_t")]
        if not p0_parts:
            p0_parts = [mdl.parts[0]]
        p1 = next((p for p in mdl.parts if p.name == "1"), None)

        v_list, uv_list, f_list = [], [], []
        v_ofs = 0
        for p in p0_parts:
            vw = transform_vertices(p.vertices, p.wtm)
            v_list.append(vw)
            uv_list.append(p.uvs)
            f_list.append(p.faces + np.uint32(v_ofs))
            v_ofs += len(vw)

        verts = np.vstack(v_list).astype(np.float32)
        uvs = np.vstack(uv_list).astype(np.float32)
        faces = np.vstack(f_list).astype(np.uint32)

        vmin = verts.min(axis=0)
        vmax = verts.max(axis=0)
        # Center X and Z at 0, and anchor Y=0 at the outer ground-tread surface (vmin[1])
        # so when placed on the outer perimeter of orig_track, treads sit flush on Y=0 ground
        # and guide horns (+Y) point cleanly inward between the road wheels!
        verts[:, 0] -= 0.5 * (vmin[0] + vmax[0])
        verts[:, 1] -= vmin[1]
        verts[:, 2] -= 0.5 * (vmin[2] + vmax[2])

        if p1 is not None:
            v1 = transform_vertices(p1.vertices, p1.wtm)
            c0 = (transform_vertices(p0_parts[0].vertices, p0_parts[0].wtm).min(axis=0) + transform_vertices(p0_parts[0].vertices, p0_parts[0].wtm).max(axis=0)) * 0.5
            c1 = (v1.min(axis=0) + v1.max(axis=0)) * 0.5
            pitch = float(abs(c1[0] - c0[0]))
        else:
            pitch = float(vmax[0] - vmin[0]) * 0.92

        pitch = max(0.08, min(pitch, 0.45))
        width = float(vmax[2] - vmin[2])
        tex_stem = re.sub(r"_line(_[lr])?$", "", asset_name.lower()) + "_c"
        res = (verts, uvs, faces, pitch, width, tex_stem)
        self._link_cache[asset_name] = res
        return res

    def build_wrapped_track_part(
        self,
        orig_track: MeshPart,
        asset_name: str,
        side: str,
    ) -> Optional[Tuple[MeshPart, str]]:
        """
        Wrap real 3D track-link meshes from phys_tracks.grp around the exact 3D closed
        loop perimeter of orig_track (track_l or track_r).
        Returns (new_MeshPart, phys_track_tex_stem).
        """
        link_data = self._get_single_link(asset_name)
        if link_data is None:
            return None
        l_verts, l_uvs, l_faces, pitch, l_width, tex_stem = link_data

        # Compute world-space vertices of the tank's original track ribbon to extract its exact loop!
        tw = transform_vertices(orig_track.vertices, orig_track.wtm)
        if len(tw) < 20:
            return None

        z_min, z_max = float(tw[:, 2].min()), float(tw[:, 2].max())
        z_center = 0.5 * (z_min + z_max)
        target_width = max(0.15, z_max - z_min)

        # Match real tank track width smoothly if alias differs slightly in width
        z_scale = np.clip(target_width / max(l_width, 0.1), 0.72, 1.35)
        scaled_link = l_verts.copy()
        scaled_link[:, 2] *= z_scale

        # 1. Densify the original track triangle mesh by sampling along every triangle edge
        #    (crucial on modern tanks whose track_l ribbon has 1m+ spans between road wheels!)
        tw_xy = tw[:, :2]
        faces = orig_track.faces
        sample_chunks = [tw_xy]
        if len(faces) > 0:
            e01 = faces[:, [0, 1]]
            e12 = faces[:, [1, 2]]
            e20 = faces[:, [2, 0]]
            edges = np.vstack((e01, e12, e20))
            p0 = tw_xy[edges[:, 0]]
            p1 = tw_xy[edges[:, 1]]
            elens = np.hypot(p1[:, 0] - p0[:, 0], p1[:, 1] - p0[:, 1])
            # Ignore degenerate or cross-loop edges (> 1.6m)
            long_mask = (elens > 0.04) & (elens < 1.6)
            if np.any(long_mask):
                lp0 = p0[long_mask]
                lp1 = p1[long_mask]
                llen = elens[long_mask]
                # Sample up to 32 intermediate points per long edge (~3 cm spacing)
                max_steps = min(32, max(2, int(math.ceil(float(llen.max()) / 0.035))))
                ts = np.linspace(0.0, 1.0, max_steps + 2, dtype=np.float32)[1:-1]
                # Broadcast (E, T, 2) -> (E*T, 2)
                interp = lp0[:, None, :] + ts[None, :, None] * (lp1 - lp0)[:, None, :]
                sample_chunks.append(interp.reshape(-1, 2))

        dense_xy = np.vstack(sample_chunks)

        # 2. Extract smooth closed outer perimeter loop using aspect-ratio-normalized
        #    elliptical angular bins (handles 6:1 flat tank track aspect ratios cleanly!)
        xmin, xmax = float(dense_xy[:, 0].min()), float(dense_xy[:, 0].max())
        ymin, ymax = float(dense_xy[:, 1].min()), float(dense_xy[:, 1].max())
        cx = 0.5 * (xmin + xmax)
        cy = 0.5 * (ymin + ymax)
        rx = max(0.5 * (xmax - xmin), 0.1)
        ry = max(0.5 * (ymax - ymin), 0.1)

        nx = (dense_xy[:, 0] - cx) / rx
        ny = (dense_xy[:, 1] - cy) / ry
        angles = np.arctan2(ny, nx)
        e_radii = np.hypot(nx, ny)

        n_bins = 240
        bin_edges = np.linspace(-math.pi, math.pi, n_bins + 1)
        bin_idx = np.clip(np.digitize(angles, bin_edges) - 1, 0, n_bins - 1)

        loop_pts = []
        for b in range(n_bins):
            mask = bin_idx == b
            if not np.any(mask):
                continue
            r_vals = e_radii[mask]
            # Average the outermost 4% of points in this angular slice -> hugs the true
            # outer tread surface cleanly without jumping to inner guide-horn vertices!
            thresh = float(np.percentile(r_vals, 96))
            outer = dense_xy[mask][r_vals >= thresh - 1e-5]
            loop_pts.append((float(outer[:, 0].mean()), float(outer[:, 1].mean())))

        if len(loop_pts) < 12:
            return None

        pts_arr = np.array(loop_pts, dtype=np.float32)
        # Gentle 2-pass circular smoothing for crisp tangents without rounding wheel corners
        pts_smooth = pts_arr
        for _ in range(2):
            pts_smooth = 0.25 * np.roll(pts_smooth, 1, axis=0) + 0.5 * pts_smooth + 0.25 * np.roll(pts_smooth, -1, axis=0)

        # Compute cumulative arc length around closed loop
        nxt = np.roll(pts_smooth, -1, axis=0)
        seg_lens = np.hypot(nxt[:, 0] - pts_smooth[:, 0], nxt[:, 1] - pts_smooth[:, 1])
        total_len = float(seg_lens.sum())
        if total_len < 1.0:
            return None

        n_links = max(16, min(140, int(round(total_len / pitch))))
        actual_step = total_len / n_links
        cum = np.concatenate(([0.0], np.cumsum(seg_lens)))

        def _sample_pos(s_val: float) -> Tuple[float, float]:
            s_mod = s_val % total_len
            i = int(np.searchsorted(cum, s_mod, side="right")) - 1
            i = max(0, min(i, len(pts_smooth) - 1))
            sl = max(float(seg_lens[i]), 1e-6)
            frac = (s_mod - float(cum[i])) / sl
            pa = pts_smooth[i]
            pb = nxt[i]
            return float(pa[0] + frac * (pb[0] - pa[0])), float(pa[1] + frac * (pb[1] - pa[1]))

        all_v, all_uv, all_f = [], [], []
        v_ofs = 0

        half_step = 0.5 * actual_step
        for k in range(n_links):
            s = k * actual_step
            # Align each rigid link directly between its front pin (s + half_step) and rear pin (s - half_step)
            # so adjacent links connect pin-to-pin with zero zig-zag!
            x0, y0 = _sample_pos(s - half_step)
            x1, y1 = _sample_pos(s + half_step)
            px = 0.5 * (x0 + x1)
            py = 0.5 * (y0 + y1)
            dl = max(math.hypot(x1 - x0, y1 - y0), 1e-6)
            tx = (x1 - x0) / dl
            ty = (y1 - y0) / dl

            # CCW around (cx, cy) -> bottom runs +X, local +Y points INWARD (-ty, tx)
            rot = np.array(
                [
                    [tx, -ty, 0.0],
                    [ty, tx, 0.0],
                    [0.0, 0.0, 1.0],
                ],
                dtype=np.float32,
            )
            v_placed = scaled_link @ rot.T + np.array([px, py, z_center], dtype=np.float32)
            all_v.append(v_placed)
            all_uv.append(l_uvs)
            all_f.append(l_faces + np.uint32(v_ofs))
            v_ofs += len(v_placed)

        part = MeshPart(
            name=f"{orig_track.name}_3d",
            vertices=np.vstack(all_v),
            uvs=np.vstack(all_uv),
            faces=np.vstack(all_f),
            wtm=np.eye(4, dtype=np.float32),
            node_idx=-1,
            skinned=True,
            category="track",
            in_turret=False,
        )
        return part, tex_stem


_PHYS_LIB_CACHE: Dict[str, PhysTrackLibrary] = {}


def get_phys_track_library(game_root: str) -> PhysTrackLibrary:
    norm = os.path.normpath(game_root)
    if norm not in _PHYS_LIB_CACHE:
        _PHYS_LIB_CACHE[norm] = PhysTrackLibrary(norm)
    return _PHYS_LIB_CACHE[norm]
