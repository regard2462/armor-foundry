import os
import struct
import sys
import zipfile
from io import BytesIO

import numpy as np
import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from engine.grp_parser import GeomNodeTree, GrpArchive, classify_rig_nodes, compute_posed_world_matrices  # noqa: E402
from engine.stl_exporter import _flatten_base, _lay_out_pieces, export_model, prepare_print_mesh  # noqa: E402
from tests import grp_fixture as fx  # noqa: E402

VARIANTS = {
    "grp2": {},
    "grp3": {"magic": b"GRP3"},
    "small_uncompressed": {"compress": False},
    "compressed_skeleton": {"compress_skel": True},
    "unlisted_vertex_layout": {"decl": fx.DECL_FLOAT},
    "two_bone_limits": {"bone_limits": 2},
    "oodle": {"compress": "oodle"},
    "old_layout": {"old_layout": True},
    "zlib": {"compress": "zlib"},
    "old_layout_zlib": {"old_layout": True, "compress": "zlib"},
    "old_layout_lzma": {"old_layout": True, "compress": "lzma", "pad_verts": 60000},
    "oodle_several_blocks": {"compress": "oodle", "pad_verts": 60000},
}


def load(tmp_path, **kw):
    path = tmp_path / "germ_test_tank.grp"
    path.write_bytes(fx.tank(**kw))
    return GrpArchive(str(path)).load_dynmodel()


def stl_vertices(data):
    count = struct.unpack_from("<I", data, 80)[0]
    assert len(data) == 84 + 50 * count
    rec = np.frombuffer(data, dtype=np.dtype([("n", "<f4", 3), ("v", "<f4", (3, 3)), ("a", "<u2")]), offset=84)
    return rec["v"].reshape(-1, 3)


@pytest.mark.parametrize("kw", VARIANTS.values(), ids=VARIANTS.keys())
def test_all_archive_flavours_give_the_same_tank(tmp_path, kw):
    mdl = load(tmp_path, **kw)
    assert {p.name for p in mdl.parts} == set(fx.RIGID) | set(fx.SKINNED)
    assert sum(len(p.faces) for p in mdl.parts) == 12 * 7
    assert np.allclose(mdl.bbox_min, (-3, 0, -1.5), atol=2e-3)
    assert np.allclose(mdl.bbox_max, (4, 2.2, 1.5), atol=2e-3)
    assert mdl.rig_nodes == {"turret": [1], "turret_sub": [], "gun": [2], "wheel": [3, 4]}
    # Dagor Z = left becomes -Z in the right-handed scene
    left = next(p for p in mdl.parts if p.name == "track_l")
    assert left.vertices[:, 2].max() < 0


def test_stl_has_the_right_size_and_sits_on_the_plate(tmp_path):
    data, stats = export_model(load(tmp_path), fmt="stl", scale_ratio=100)
    v = stl_vertices(data)
    assert np.allclose(v.max(axis=0) - v.min(axis=0), (70, 30, 22), atol=0.05)
    assert abs(v[:, 2].min()) < 1e-4
    assert stats["triangles"] == 84


def test_broken_vertices_do_not_spoil_the_model(tmp_path):
    rigid = dict(fx.RIGID, junk=np.full((8, 3), np.nan))
    model = fx.dyn_model(rigid, fx.SKINNED, fx.DECL_FLOAT, True)
    path = tmp_path / "junk.grp"
    path.write_bytes(fx.grp([("junk", fx.DYN_MODEL, model), ("junk_skeleton", fx.GEOM_TREE, fx.skeleton(fx.NODES, False))]))
    mdl = GrpArchive(str(path)).load_dynmodel()
    assert "junk" not in {p.name for p in mdl.parts}
    assert np.allclose(mdl.bbox_max, (4, 2.2, 1.5), atol=2e-3)


@pytest.mark.parametrize("mirrored", [None, 0, 1, 2], ids=["plain", "root", "turret", "gun"])
def test_pose_does_not_depend_on_which_node_is_mirrored(mirrored):
    nodes = [("root", -1, (0, 0, 0)), ("bone_turret", 0, (0, 1.5, 0)), ("bone_gun", 1, (1, 0.3, 0))]
    if mirrored is not None:
        nodes[mirrored] += (2,)
    skel = GeomNodeTree(fx.skeleton(nodes, False))
    gun = compute_posed_world_matrices(skel, turret_yaw_deg=90, gun_pitch_deg=30)[2]
    # A quarter turn to the left (-Z), barrel raised by 30 degrees
    assert np.allclose(gun[:3, 0], (0, 0.5, -np.sqrt(0.75)), atol=1e-5)


def test_main_turret_is_found_next_to_differently_named_small_turrets():
    nodes = [("root", -1, (0, 0, 0)), ("turret_01", 0, (0, 1, 0)), ("bone_gun_01", 1, (1, 0, 0)),
             ("bone_turret_02", 0, (-3, 1, 0)), ("turret_02", 3, (0, 0, 0)), ("bone_gun_02", 4, (1, 0, 0))]
    rig = classify_rig_nodes(GeomNodeTree(fx.skeleton(nodes, False)))
    assert sorted(rig["turret"]) == [1, 3]


def test_kit_contains_every_assembly(tmp_path):
    data, _ = export_model(load(tmp_path), fmt="kit_zip", scale_ratio=35)
    names = set(zipfile.ZipFile(BytesIO(data)).namelist())
    assert {"01_wanne.stl", "02_turm.stl", "03_kanone.stl", "04_laufwerk_links.stl", "05_laufwerk_rechts.stl"} <= names


def test_header_scan_lists_models(tmp_path):
    path = tmp_path / "air.grp"
    path.write_bytes(fx.tank(magic=b"GRP3"))
    (name, _size, has_skeleton), = GrpArchive.list_dynmodel_entries_fast(str(path))
    assert (name, has_skeleton) == ("germ_test_tank", True)


def test_nothing_visible_is_a_clear_error(tmp_path):
    mdl = load(tmp_path)
    with pytest.raises(ValueError):
        export_model(mdl, hidden_parts={p.name for p in mdl.parts})


def _signed_volume(v, f):
    t = v[f].astype(float)
    return np.einsum("ij,ij->", t[:, 0], np.cross(t[:, 1], t[:, 2])) / 6


def test_bodies_touching_in_a_corner_are_oriented_separately():
    big, small = fx.box((0, 0, 0), (10, 10, 10)), fx.box((10, 10, 10), (12, 12, 12))
    verts = np.vstack((big, small)).astype(np.float32)
    outward = fx.BOX_FACES if _signed_volume(big, fx.BOX_FACES) > 0 else fx.BOX_FACES[:, ::-1]
    faces = np.vstack((outward, outward[:, ::-1] + 8)).astype(np.uint32)  # the small one is inside out
    v, f = prepare_print_mesh(verts, faces, 0.8)
    assert len(f) == 24
    assert _signed_volume(v, f) == pytest.approx(1000 + 8, rel=2e-3)


def test_open_sheet_becomes_a_closed_solid():
    v = np.array([[0, 0, 0], [20, 0, 0], [20, 10, 0], [0, 10, 0]], np.float32)
    v, f = prepare_print_mesh(v, np.array([[0, 1, 2], [0, 2, 3]], np.uint32), 0.8)
    assert _signed_volume(v, f) == pytest.approx(20 * 10 * 0.8, rel=2e-3)


def test_mixed_winding_within_one_body_is_repaired():
    faces = fx.BOX_FACES.copy()
    faces[[1, 4, 5, 9]] = faces[[1, 4, 5, 9]][:, ::-1]
    v, f = prepare_print_mesh(fx.box((0, 0, 0), (10, 10, 10)).astype(np.float32), faces.astype(np.uint32), 0.8)
    assert len(f) == 12
    assert _signed_volume(v, f) == pytest.approx(1000, rel=2e-3)


def _edge_balance(f):
    d = np.vstack((f[:, [0, 1]], f[:, [1, 2]], f[:, [2, 0]])).astype(np.int64)
    _u, inv = np.unique(np.sort(d, axis=1), axis=0, return_inverse=True)
    return np.bincount(inv.ravel(), weights=np.where(d[:, 0] < d[:, 1], 1, -1))


def _faces_per_edge(v, f):
    """As a slicer sees it: vertices are matched by position."""
    ids = np.unique(v, axis=0, return_inverse=True)[1].reshape(-1)[f]
    edges = np.sort(np.vstack((ids[:, [0, 1]], ids[:, [1, 2]], ids[:, [2, 0]])), axis=1)
    return set(np.unique(edges, axis=0, return_counts=True)[1].tolist())


def test_twisted_sheet_becomes_a_closed_body():
    # A Moebius strip cannot be oriented consistently
    n, verts, faces = 24, [], []
    for i in range(n):
        u = 2 * np.pi * i / n
        for w in (-2, 2):
            r = 10 + w * np.cos(u / 2)
            verts.append((r * np.cos(u), r * np.sin(u), w * np.sin(u / 2)))
    for i in range(n):
        a, b = 2 * i, 2 * i + 1
        c, d = (2 * i + 2, 2 * i + 3) if i < n - 1 else (1, 0)
        faces += [(a, c, b), (b, c, d)]
    _v, f = prepare_print_mesh(np.array(verts, np.float32), np.array(faces, np.uint32), 0.8)
    assert not _edge_balance(f).any()
    assert _faces_per_edge(_v, f) == {2}


def test_accessories_are_laid_out_on_the_plate():
    # Two touching boxes high up on the left and one in the air on the right
    boxes = [((0, 0, 20), (4, 4, 24)), ((4, 0, 20), (8, 4, 24)), ((50, 50, 9), (52, 51, 12))]
    meshes = [(f"b{i}", fx.box(*b).astype(np.float32), fx.BOX_FACES.astype(np.uint32)) for i, b in enumerate(boxes)]
    out = _lay_out_pieces(meshes)
    spans = []
    for _name, v, f in out:
        p = v[f].reshape(-1, 3)
        assert p[:, 2].min() == pytest.approx(0)
        spans.append((p.min(axis=0), p.max(axis=0)))
    assert sorted(tuple((hi - lo).round(3)) for lo, hi in spans) == [(2, 1, 3), (8, 4, 4)]
    (alo, ahi), (blo, bhi) = spans
    assert (alo[:2] >= bhi[:2]).any() or (blo[:2] >= ahi[:2]).any()  # side by side, no overlap


def test_bodies_that_share_an_edge_are_told_apart():
    v = np.vstack((fx.box((0, 0, 0), (5, 5, 5)), fx.box((5, 5, 0), (9, 9, 5)))).astype(np.float32)
    f = np.vstack((fx.BOX_FACES, fx.BOX_FACES + 8)).astype(np.uint32)
    v, f = prepare_print_mesh(v, f, 0.8)
    assert _faces_per_edge(v, f) == {2}
    assert len(f) == 24  # still two closed boxes, not hollow ones


TWO_TURRETS = [("root", -1, (0, 0, 0)), ("bone_turret_01", 0, (2, 1, 0)), ("bone_gun_01", 1, (1, 0, 0)),
               ("bone_turret_02", 0, (-3, 1, 0)), ("bone_gun_02", 3, (1, 0, 0)), ("bone_turret_03", 1, (0, 1, 0))]


def test_turrets_turn_one_by_one():
    skel = GeomNodeTree(fx.skeleton(TWO_TURRETS, False))
    rig = classify_rig_nodes(skel)
    assert (rig["turret"], rig["turret_sub"], rig["gun"]) == ([1, 3], [5], [2, 4])
    w = compute_posed_world_matrices(skel, turret_yaw_deg={3: 90, 5: 180}, gun_pitch_deg={4: 30})
    ahead = np.array([m[:3, 0] for m in w])
    assert np.allclose(ahead[[1, 2]], (1, 0, 0), atol=1e-5)  # the first turret keeps still
    assert np.allclose(ahead[3], (0, 0, -1), atol=1e-5)
    assert np.allclose(ahead[4], (0, 0.5, -np.sqrt(0.75)), atol=1e-5)
    assert np.allclose(ahead[5], (-1, 0, 0), atol=1e-5)
    # One number still means every turret, and what sits on top is not turned twice
    w = compute_posed_world_matrices(skel, turret_yaw_deg=90)
    assert np.allclose([w[i][:3, 0] for i in (1, 3, 5)], (0, 0, -1), atol=1e-5)


def test_piece_on_a_thin_edge_gets_a_flat_base():
    # A roof standing on its ridge
    v = np.array([(0, 0, 0), (40, 0, 0), (0, -5, 5), (40, -5, 5), (0, 5, 5), (40, 5, 5)], np.float32)
    f = np.array([(0, 1, 2), (1, 3, 2), (0, 4, 1), (1, 4, 5), (2, 3, 4), (3, 5, 4), (0, 2, 4), (1, 5, 3)], np.uint32)
    (_n, out, _f), = _flatten_base([("roof", v, f)])
    assert 0 < out[:, 2].min() <= 0.6
    box = fx.box((0, 0, 0), (9, 9, 9)).astype(np.float32)
    (_n, same, _f), = _flatten_base([("box", box, fx.BOX_FACES.astype(np.uint32))])
    assert np.array_equal(same, box)
