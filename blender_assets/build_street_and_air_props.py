"""
Film-Reference 1:1 NYC Street, Air & Marine Props Builder
Super Hero New York — Blender 5.3 AAA Asset Pipeline

Builds three separate, clean-scene 1:1 meter Film-Reference GLB assets:
  1. public/assets/props/streetlamp.glb
     Iconic NYC dark-green cast-iron fluted tapered Cobra-head davit streetlamp
     (Height: 8.50 m, Z=0 ground, arm cantilevering along -Y -> Three.js +Z).
  2. public/assets/props/nyc_helicopter.glb
     Sleek Bell 429 / Sikorsky Manhattan tour helicopter
     (Length: 11.50 m along Y, Z=0 at landing skids, named MainRotor & TailRotor).
  3. public/assets/props/nyc_ferry.glb
     Iconic double-ended NYC Safety Orange Staten Island Ferry
     (Length: 48.00 m along Y, Width: 14.00 m along X, Height: 15.00 m, Z=0 waterline).

All curved hero forms use >=24 segments, beveled/multi-layered architecture,
clean normals, tri-planar UVs, and baked PBR materials (Albedo/Normal/Roughness/Emissive).
"""

import json
import math
import os
import struct
import subprocess
import sys

sys.path.insert(0, r"C:\Users\roese\Documents\Modding\super-hero-new-york\blender_assets")

import bpy
import bmesh
import numpy as np
from mathutils import Vector, Matrix, Euler
from _common import (
    clear_scene,
    make_pbr_material,
    finalize_mesh,
    join_by_material_or_export,
    _array_to_blender_image,
    _height_to_normal_rgba,
)

OUT_PROPS_DIR = r"C:\Users\roese\Documents\Modding\super-hero-new-york\public\assets\props"
RENDERS_DIR = r"C:\Users\roese\Documents\Modding\super-hero-new-york\blender_assets\renders"
GLTFPACK_CANDIDATES = [
    r"C:\Users\roese\Tools\gltfpack\gltfpack.exe",
    r"C:\Users\roese\Tools\gltfpack\bin\gltfpack.exe",
]


# =============================================================================
# Shared Parametric BMesh Helpers (Film-Reference Lofts, Sweeps & Profiles)
# =============================================================================

def cubic_bezier(p0: Vector, p1: Vector, p2: Vector, p3: Vector, t: float) -> Vector:
    it = 1.0 - t
    return (
        p0 * (it * it * it)
        + p1 * (3.0 * it * it * t)
        + p2 * (3.0 * it * t * t)
        + p3 * (t * t * t)
    )


def create_mesh_object(
    name: str,
    bm: bmesh.types.BMesh,
    mat,
    smooth: bool = True,
    uv_scale: float = 0.25,
    location=(0.0, 0.0, 0.0),
    extra_mats=None,
):
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    obj = bpy.data.objects.new(name, me)
    obj.location = Vector(location)
    bpy.context.collection.objects.link(obj)
    finalize_mesh(obj, mat, 0.0, 0, smooth=smooth, uv_scale=uv_scale)
    if extra_mats:
        for em in extra_mats:
            obj.data.materials.append(em)
    return obj


def add_lathe_profile(
    bm: bmesh.types.BMesh,
    profile_rz,
    segments: int = 32,
    center=(0.0, 0.0, 0.0),
    flutes: int = 0,
    flute_depth: float = 0.0,
    flute_z_range=None,
    cap_bottom: bool = True,
    cap_top: bool = True,
    angle_offset: float = 0.0,
    mat_idx: int = 0,
):
    """Build a revolved profile [(r, z), ...] with optional vertical architectural fluting."""
    cx, cy, cz = center
    rings = []
    for r, z in profile_rz:
        ring = []
        apply_flute = (
            flutes > 0
            and flute_depth > 0.0
            and (flute_z_range is None or (flute_z_range[0] <= z <= flute_z_range[1]))
        )
        flute_w = 0.0
        if apply_flute and flute_z_range is not None:
            z0, z1 = flute_z_range
            edge = min(z - z0, z1 - z)
            fade = min(1.0, max(0.0, edge / 0.12))
            flute_w = flute_depth * fade
        elif apply_flute:
            flute_w = flute_depth

        for s in range(segments):
            th = angle_offset + (2.0 * math.pi * s) / segments
            rr = r
            if flute_w > 0.0:
                wave = math.cos(flutes * th)
                concave = max(0.0, -wave) ** 0.85
                rr = max(0.002, r - flute_w * concave)
            ring.append(bm.verts.new((cx + rr * math.cos(th), cy + rr * math.sin(th), cz + z)))
        rings.append(ring)

    for i in range(len(rings) - 1):
        r0 = rings[i]
        r1 = rings[i + 1]
        for s in range(segments):
            sn = (s + 1) % segments
            f = bm.faces.new([r0[s], r0[sn], r1[sn], r1[s]])
            f.material_index = mat_idx

    if cap_bottom and len(rings) > 0:
        f = bm.faces.new(list(reversed(rings[0])))
        f.material_index = mat_idx
    if cap_top and len(rings) > 0:
        f = bm.faces.new(rings[-1])
        f.material_index = mat_idx


def add_swept_tube(
    bm: bmesh.types.BMesh,
    pts,
    radii,
    radial_segs: int = 24,
    cap_start: bool = True,
    cap_end: bool = True,
    scale_x: float = 1.0,
    scale_z: float = 1.0,
    mat_idx: int = 0,
):
    """Sweep a circular or elliptical cross-section smoothly along 3D spine points."""
    rings = []
    prev_side = None
    for i, p in enumerate(pts):
        if i == 0:
            tan = (pts[1] - pts[0]).normalized()
        elif i == len(pts) - 1:
            tan = (pts[-1] - pts[-2]).normalized()
        else:
            tan = (pts[i + 1] - pts[i - 1]).normalized()

        if prev_side is None:
            ref = Vector((1.0, 0.0, 0.0))
            if abs(tan.dot(ref)) > 0.9:
                ref = Vector((0.0, 0.0, 1.0))
            side = (ref - tan * ref.dot(tan)).normalized()
        else:
            side = prev_side - tan * prev_side.dot(tan)
            if side.length < 1e-5:
                side = Vector((1.0, 0.0, 0.0))
            else:
                side.normalize()
        prev_side = side
        binorm = tan.cross(side).normalized()
        rad = radii[i] if isinstance(radii, (list, tuple)) else radii
        ring = []
        for s in range(radial_segs):
            ang = (2.0 * math.pi * s) / radial_segs
            off = side * (math.cos(ang) * rad * scale_x) + binorm * (math.sin(ang) * rad * scale_z)
            ring.append(bm.verts.new(p + off))
        rings.append(ring)

    for i in range(len(rings) - 1):
        r0 = rings[i]
        r1 = rings[i + 1]
        for s in range(radial_segs):
            sn = (s + 1) % radial_segs
            f = bm.faces.new([r0[s], r0[sn], r1[sn], r1[s]])
            f.material_index = mat_idx

    if cap_start:
        f = bm.faces.new(list(reversed(rings[0])))
        f.material_index = mat_idx
    if cap_end:
        f = bm.faces.new(rings[-1])
        f.material_index = mat_idx


def add_lofted_rings(
    bm: bmesh.types.BMesh,
    rings,
    cap_start: bool = True,
    cap_end: bool = True,
    mat_idx: int = 0,
    band_mat_indices=None,
):
    """Connect a list of equal-length 3D point rings into a closed manifold lofted surface."""
    bm_rings = [[bm.verts.new(p) for p in ring] for ring in rings]
    n_seg = len(bm_rings[0])
    for i in range(len(bm_rings) - 1):
        r0 = bm_rings[i]
        r1 = bm_rings[i + 1]
        mi = band_mat_indices[i] if band_mat_indices is not None else mat_idx
        for s in range(n_seg):
            sn = (s + 1) % n_seg
            f = bm.faces.new([r0[s], r0[sn], r1[sn], r1[s]])
            f.material_index = mi
    if cap_start:
        mi0 = band_mat_indices[0] if band_mat_indices is not None else mat_idx
        c_start = sum((v.co for v in bm_rings[0]), Vector((0, 0, 0))) / n_seg
        vc = bm.verts.new(c_start)
        for s in range(n_seg):
            sn = (s + 1) % n_seg
            f = bm.faces.new([vc, bm_rings[0][sn], bm_rings[0][s]])
            f.material_index = mi0
    if cap_end:
        mi1 = band_mat_indices[-1] if band_mat_indices is not None else mat_idx
        c_end = sum((v.co for v in bm_rings[-1]), Vector((0, 0, 0))) / n_seg
        vc = bm.verts.new(c_end)
        for s in range(n_seg):
            sn = (s + 1) % n_seg
            f = bm.faces.new([vc, bm_rings[-1][s], bm_rings[-1][sn]])
            f.material_index = mi1


def add_bm_box(
    bm: bmesh.types.BMesh,
    size,
    center,
    rot_euler=(0.0, 0.0, 0.0),
    bevel: float = 0.0,
    segs: int = 2,
    mat_idx: int = 0,
):
    """Append a beveled box directly into an existing BMesh."""
    sub = bmesh.new()
    bmesh.ops.create_cube(sub, size=1.0)
    bmesh.ops.scale(sub, vec=Vector(size), verts=sub.verts)
    if bevel > 0.0:
        bmesh.ops.bevel(
            sub,
            geom=list(sub.edges),
            offset=min(bevel, min(size) * 0.28),
            segments=segs,
            profile=0.5,
            affect="EDGES",
            clamp_overlap=True,
        )
    xf = Matrix.Translation(Vector(center)) @ Euler(rot_euler, "XYZ").to_matrix().to_4x4()
    bmesh.ops.transform(sub, matrix=xf, verts=sub.verts)

    vert_map = [bm.verts.new(v.co) for v in sub.verts]
    for f in sub.faces:
        nf = bm.faces.new([vert_map[v.index] for v in f.verts])
        nf.material_index = mat_idx
    sub.free()


def add_bm_cyl(
    bm: bmesh.types.BMesh,
    r1,
    r2,
    depth,
    center,
    rot_euler=(0.0, 0.0, 0.0),
    segments: int = 24,
    bevel: float = 0.0,
    mat_idx: int = 0,
):
    """Append a cylinder/frustum directly into an existing BMesh."""
    sub = bmesh.new()
    bmesh.ops.create_cone(
        sub,
        cap_ends=True,
        cap_tris=False,
        segments=max(24, segments),
        radius1=r1,
        radius2=r2,
        depth=depth,
    )
    if bevel > 0.0:
        rim_edges = [e for e in sub.edges if abs(e.verts[0].co.z - e.verts[1].co.z) < 1e-4]
        if rim_edges:
            bmesh.ops.bevel(
                sub,
                geom=rim_edges,
                offset=min(bevel, min(r1, r2) * 0.25, depth * 0.25),
                segments=2,
                profile=0.5,
                affect="EDGES",
                clamp_overlap=True,
            )
    xf = Matrix.Translation(Vector(center)) @ Euler(rot_euler, "XYZ").to_matrix().to_4x4()
    bmesh.ops.transform(sub, matrix=xf, verts=sub.verts)

    vert_map = [bm.verts.new(v.co) for v in sub.verts]
    for f in sub.faces:
        nf = bm.faces.new([vert_map[v.index] for v in f.verts])
        nf.material_index = mat_idx
    sub.free()


def add_bm_beam(bm: bmesh.types.BMesh, p0, p1, radius: float, segments: int = 16, mat_idx: int = 0):
    """Append a cylindrical strut/railing between two 3D points directly into an existing BMesh."""
    v0 = Vector(p0)
    v1 = Vector(p1)
    diff = v1 - v0
    length = diff.length
    if length < 1e-4:
        return
    mid = (v0 + v1) * 0.5
    quat = Vector((0.0, 0.0, 1.0)).rotation_difference(diff.normalized())
    sub = bmesh.new()
    bmesh.ops.create_cone(
        sub,
        cap_ends=True,
        cap_tris=False,
        segments=max(8, segments),
        radius1=radius,
        radius2=radius,
        depth=length,
    )
    xf = Matrix.Translation(mid) @ quat.to_matrix().to_4x4()
    bmesh.ops.transform(sub, matrix=xf, verts=sub.verts)
    vert_map = [bm.verts.new(v.co) for v in sub.verts]
    for f in sub.faces:
        nf = bm.faces.new([vert_map[v.index] for v in f.verts])
        nf.material_index = mat_idx
    sub.free()


def add_bm_prism(bm: bmesh.types.BMesh, pts_2d, z0: float, z1: float, bevel: float = 0.0, mat_idx: int = 0):
    """Extrude a 2D polygon from z0 to z1 with optional bevel and append into bm."""
    sub = bmesh.new()
    v_bot = [sub.verts.new((p[0], p[1], z0)) for p in pts_2d]
    sub.verts.ensure_lookup_table()
    f_bot = sub.faces.new(v_bot)
    ret = bmesh.ops.extrude_face_region(sub, geom=[f_bot])
    top_verts = [g for g in ret["geom"] if isinstance(g, bmesh.types.BMVert)]
    bmesh.ops.translate(sub, verts=top_verts, vec=Vector((0.0, 0.0, z1 - z0)))
    bmesh.ops.recalc_face_normals(sub, faces=sub.faces)
    if bevel > 0.0:
        bmesh.ops.bevel(
            sub,
            geom=list(sub.edges),
            offset=bevel,
            segments=2,
            profile=0.5,
            affect="EDGES",
            clamp_overlap=True,
        )
    vert_map = [bm.verts.new(v.co) for v in sub.verts]
    for f in sub.faces:
        nf = bm.faces.new([vert_map[v.index] for v in f.verts])
        nf.material_index = mat_idx
    sub.free()


def make_ferry_cabin_glass_material(name: str, tex_size: int = 256):
    """
    Custom baked PBR material for Staten Island Ferry promenade & bridge glass:
    glossy marine-tinted windowpanes with consistent warm amber interior cabin illumination,
    subtle interior ceiling-light banding, and dark architectural window frames (no checkerboard!).
    """
    if name in bpy.data.materials:
        return bpy.data.materials[name]

    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    nodes = nt.nodes
    links = nt.links
    nodes.clear()

    out = nodes.new("ShaderNodeOutputMaterial")
    bsdf = nodes.new("ShaderNodeBsdfPrincipled")
    links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    bsdf.inputs["Metallic"].default_value = 0.18

    S = tex_size
    yy, xx = np.mgrid[0:S, 0:S].astype(np.float32)
    u = xx / S
    v = yy / S

    rng = np.random.default_rng(4207)
    n_soft = rng.random((S, S), dtype=np.float32) * 0.04

    # Window bay sub-mullions & warm interior ceiling/bench gradient
    cu = (u * 4.0) % 1.0
    cv = (v * 2.0) % 1.0
    frame = ((cu < 0.055) | (cu > 0.945) | (cv < 0.07) | (cv > 0.93)).astype(np.float32)
    # Warm cabin ceiling illumination stronger near upper/middle pane, cool reflection near bottom
    glow_band = np.clip(0.38 + 0.62 * np.sin(cv * math.pi) * (0.78 + 0.22 * np.sin(u * 8.0 * math.pi)), 0.0, 1.0)
    glow_mask = (1.0 - frame) * glow_band

    alb = np.ones((S, S, 4), dtype=np.float32)
    # Deep marine teal-navy tinted exterior glass with warm backlit interior depth
    alb[..., 0] = (0.09 + 0.24 * glow_mask + n_soft) * (1.0 - frame) + 0.08 * frame
    alb[..., 1] = (0.14 + 0.19 * glow_mask + n_soft) * (1.0 - frame) + 0.09 * frame
    alb[..., 2] = (0.20 + 0.06 * glow_mask + n_soft) * (1.0 - frame) + 0.11 * frame

    rough = np.ones((S, S, 4), dtype=np.float32)
    rough[..., :3] = np.clip(0.08 + frame * 0.42 + n_soft, 0.05, 0.85)[..., None]

    height = frame * 0.85 + 0.15 + n_soft * 0.5
    emis = np.zeros((S, S, 4), dtype=np.float32)
    emis[..., 0] = 1.00 * glow_mask
    emis[..., 1] = 0.78 * glow_mask
    emis[..., 2] = 0.40 * glow_mask
    emis[..., 3] = 1.0

    tex_coord = nodes.new("ShaderNodeTexCoord")
    mapping = nodes.new("ShaderNodeMapping")
    mapping.inputs["Scale"].default_value = (0.45, 0.45, 0.45)
    links.new(tex_coord.outputs["UV"], mapping.inputs["Vector"])

    alb_tex = nodes.new("ShaderNodeTexImage")
    alb_tex.image = _array_to_blender_image(f"{name}_alb", alb, "sRGB")
    links.new(mapping.outputs["Vector"], alb_tex.inputs["Vector"])
    links.new(alb_tex.outputs["Color"], bsdf.inputs["Base Color"])

    rgh_tex = nodes.new("ShaderNodeTexImage")
    rgh_tex.image = _array_to_blender_image(f"{name}_rgh", rough, "Non-Color")
    links.new(mapping.outputs["Vector"], rgh_tex.inputs["Vector"])
    links.new(rgh_tex.outputs["Color"], bsdf.inputs["Roughness"])

    nrm_tex = nodes.new("ShaderNodeTexImage")
    nrm_tex.image = _array_to_blender_image(f"{name}_nrm", _height_to_normal_rgba(height, 2.0), "Non-Color")
    links.new(mapping.outputs["Vector"], nrm_tex.inputs["Vector"])
    nrm_node = nodes.new("ShaderNodeNormalMap")
    nrm_node.inputs["Strength"].default_value = 0.75
    links.new(nrm_tex.outputs["Color"], nrm_node.inputs["Color"])
    links.new(nrm_node.outputs["Normal"], bsdf.inputs["Normal"])

    emi_tex = nodes.new("ShaderNodeTexImage")
    emi_tex.image = _array_to_blender_image(f"{name}_emi", emis, "sRGB")
    links.new(mapping.outputs["Vector"], emi_tex.inputs["Vector"])
    if "Emission Color" in bsdf.inputs:
        links.new(emi_tex.outputs["Color"], bsdf.inputs["Emission Color"])
        bsdf.inputs["Emission Strength"].default_value = 1.45
    elif "Emission" in bsdf.inputs:
        links.new(emi_tex.outputs["Color"], bsdf.inputs["Emission"])

    return mat


def print_scene_stats(label: str):
    bpy.context.view_layer.update()
    min_v = Vector((1e9, 1e9, 1e9))
    max_v = Vector((-1e9, -1e9, -1e9))
    total_tris = 0
    mesh_names = []
    for obj in bpy.context.scene.objects:
        if obj.type != "MESH":
            continue
        mesh_names.append(obj.name)
        for p in obj.data.polygons:
            total_tris += max(1, len(p.vertices) - 2)
        for corner in obj.bound_box:
            wc = obj.matrix_world @ Vector(corner)
            min_v.x = min(min_v.x, wc.x)
            min_v.y = min(min_v.y, wc.y)
            min_v.z = min(min_v.z, wc.z)
            max_v.x = max(max_v.x, wc.x)
            max_v.y = max(max_v.y, wc.y)
            max_v.z = max(max_v.z, wc.z)
    ext = max_v - min_v
    print(
        f"[{label}] Meshes={len(mesh_names)} {mesh_names} | Tris~={total_tris:,} | "
        f"X:[{min_v.x:.2f},{max_v.x:.2f}]({ext.x:.2f}m) "
        f"Y:[{min_v.y:.2f},{max_v.y:.2f}]({ext.y:.2f}m) "
        f"Z:[{min_v.z:.2f},{max_v.z:.2f}]({ext.z:.2f}m)"
    )


def render_tall_prop_preview(render_png: str):
    """Full-height 3/4 golden-hour preview framed cleanly for slender tall props like the 8.5m streetlamp."""
    bpy.context.view_layer.update()
    scene = bpy.context.scene
    min_v = Vector((1e9, 1e9, 1e9))
    max_v = Vector((-1e9, -1e9, -1e9))
    for obj in scene.objects:
        if obj.type != "MESH":
            continue
        for corner in obj.bound_box:
            wc = obj.matrix_world @ Vector(corner)
            min_v.x = min(min_v.x, wc.x)
            min_v.y = min(min_v.y, wc.y)
            min_v.z = min(min_v.z, wc.z)
            max_v.x = max(max_v.x, wc.x)
            max_v.y = max(max_v.y, wc.y)
            max_v.z = max(max_v.z, wc.z)

    center = (min_v + max_v) * 0.5
    height = max(1.0, max_v.z - min_v.z)

    sun_data = bpy.data.lights.new("LampSun", type="SUN")
    sun_data.energy = 4.4
    sun_data.color = (1.0, 0.89, 0.74)
    sun_obj = bpy.data.objects.new("LampSun", sun_data)
    sun_obj.rotation_euler = (math.radians(52), math.radians(15), math.radians(42))
    scene.collection.objects.link(sun_obj)

    fill_data = bpy.data.lights.new("LampFill", type="SUN")
    fill_data.energy = 1.6
    fill_data.color = (0.68, 0.82, 1.0)
    fill_obj = bpy.data.objects.new("LampFill", fill_data)
    fill_obj.rotation_euler = (math.radians(65), math.radians(-10), math.radians(-135))
    scene.collection.objects.link(fill_obj)

    cam_data = bpy.data.cameras.new("LampCam")
    cam_data.lens = 35
    cam_obj = bpy.data.objects.new("LampCam", cam_data)
    scene.collection.objects.link(cam_obj)
    scene.camera = cam_obj

    # Frame side-3/4 view showing full pole height AND full sweeping cantilever davit + cobra head
    cam_obj.location = Vector((height * 1.15, center.y - height * 0.65, center.z + 0.55))
    direction = Vector((0.0, center.y - 0.15, center.z + 0.10)) - cam_obj.location
    cam_obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()

    for eng in ("BLENDER_EEVEE_NEXT", "BLENDER_EEVEE", "CYCLES"):
        try:
            scene.render.engine = eng
            break
        except Exception:
            pass
    if scene.render.engine == "CYCLES":
        scene.cycles.samples = 16
        scene.cycles.use_denoising = False
    scene.render.resolution_x = 512
    scene.render.resolution_y = 512
    scene.render.filepath = render_png
    scene.render.image_settings.file_format = "PNG"
    bpy.ops.render.render(write_still=True)


def inspect_glb_nodes(glb_path: str):
    """Parse GLB JSON chunk to report nodes, translations, and material names."""
    with open(glb_path, "rb") as f:
        header = f.read(12)
        magic, version, total_len = struct.unpack("<4sII", header)
        assert magic == b"glTF", f"Invalid GLB header in {glb_path}"
        chunk_len, chunk_type = struct.unpack("<I4s", f.read(8))
        assert chunk_type == b"JSON"
        gltf = json.loads(f.read(chunk_len).decode("utf-8"))
    nodes = [(n.get("name"), n.get("translation")) for n in gltf.get("nodes", [])]
    mats = [m.get("name") for m in gltf.get("materials", [])]
    print(f"  -> GLB nodes ({len(nodes)}): {nodes}")
    print(f"  -> GLB mats  ({len(mats)}): {mats}")
    return gltf


def optimize_glb_keep_named_nodes(glb_path: str):
    """Run gltfpack with -kn -km so animated named nodes (MainRotor/TailRotor) keep exact pivots."""
    gltfpack = next((p for p in GLTFPACK_CANDIDATES if os.path.isfile(p)), None)
    if not gltfpack:
        return
    tmp_out = glb_path + ".opt.glb"
    res = subprocess.run(
        [gltfpack, "-i", glb_path, "-o", tmp_out, "-kn", "-km", "-vp", "14", "-vt", "12", "-vn", "8", "-noq"],
        capture_output=True,
        text=True,
    )
    if res.returncode == 0 and os.path.isfile(tmp_out) and os.path.getsize(tmp_out) > 1000:
        os.replace(tmp_out, glb_path)
    elif os.path.isfile(tmp_out):
        os.remove(tmp_out)


# =============================================================================
# ASSET 1: ICONIC NYC FLUTED CAST-IRON COBRA-HEAD STREETLAMP (8.50 m, Z=0)
# =============================================================================

def build_nyc_streetlamp():
    """
    Film-Reference 1:1 NYC DOT Cast-Iron Fluted Davit Cobra-Head Streetlamp.
    NOTE: Non-emissive mesh & material names intentionally avoid luminaire keywords
    ('lamp', 'light', 'glass', 'lens', 'glow', 'led') so the runtime luminaire detector
    lights up ONLY the WarmLED_LuminaireLens emitter mesh!
    """
    clear_scene()

    # Materials (4 real baked PBR materials)
    mat_iron = make_pbr_material(
        "NYC_CastIronGreen",
        pattern="dark_steel",
        base_rgb=(0.11, 0.23, 0.16),
        accent_rgb=(0.05, 0.11, 0.08),
        roughness=0.35,
        metallic=0.68,
        tex_size=256,
        uv_scale=2.0,
    )
    mat_hood = make_pbr_material(
        "NYC_CastAluminumHood",
        pattern="art_deco_steel",
        base_rgb=(0.66, 0.69, 0.73),
        accent_rgb=(0.36, 0.40, 0.44),
        roughness=0.30,
        metallic=0.84,
        tex_size=256,
        uv_scale=2.5,
    )
    mat_trim = make_pbr_material(
        "NYC_IronHardwareTrim",
        pattern="dark_steel",
        base_rgb=(0.15, 0.17, 0.19),
        accent_rgb=(0.07, 0.08, 0.09),
        roughness=0.34,
        metallic=0.80,
        tex_size=128,
        uv_scale=3.0,
    )
    mat_lens = make_pbr_material(
        "NYC_WarmLED_LuminaireLens",
        pattern="gold_flame",
        base_rgb=(1.00, 0.92, 0.72),
        accent_rgb=(1.00, 0.80, 0.46),
        roughness=0.14,
        metallic=0.05,
        emissive_rgb=(1.00, 0.83, 0.48),
        emissive_strength=3.6,
        tex_size=128,
        uv_scale=2.0,
    )

    # -------------------------------------------------------------------------
    # 1. Ornamental Cast-Iron Octagonal Plinth Base + 24-Flute Shaft + Davit Arm
    # -------------------------------------------------------------------------
    bm_iron = bmesh.new()

    # Heavy beveled octagonal ground anchor plate (Z = 0.00 .. 0.08 m)
    oct_base_pts = [
        (0.295 * math.cos(math.pi / 8.0 + k * math.pi / 4.0), 0.295 * math.sin(math.pi / 8.0 + k * math.pi / 4.0))
        for k in range(8)
    ]
    add_bm_prism(bm_iron, oct_base_pts, 0.00, 0.075, bevel=0.015)

    # Stepped ornamental octagonal pedestal plinth (Z = 0.07 .. 1.06 m)
    oct_profile = [
        (0.270, 0.070),
        (0.270, 0.125),
        (0.244, 0.155),
        (0.250, 0.185),
        (0.226, 0.220),
        (0.224, 0.255),
        (0.208, 0.280),
        (0.180, 0.915),  # tapered main octagonal plinth body
        (0.208, 0.945),
        (0.218, 0.985),
        (0.196, 1.020),
        (0.170, 1.060),
    ]
    add_lathe_profile(
        bm_iron,
        oct_profile,
        segments=8,
        angle_offset=math.pi / 8.0,
        cap_bottom=True,
        cap_top=True,
    )

    # Raised decorative beveled panels on all 8 plinth facets + corner chamfer ribs
    for k in range(8):
        ang = (k + 0.5) * math.pi / 4.0
        nx, ny = math.cos(ang), math.sin(ang)
        r_mid = 0.180
        px, py = nx * r_mid, ny * r_mid
        panel_thick = 0.024 if k == 1 else 0.015
        panel_w = 0.106 if k == 1 else 0.090
        panel_h = 0.52 if k == 1 else 0.46
        add_bm_box(
            bm_iron,
            (panel_thick, panel_w, panel_h),
            (px, py, 0.60),
            rot_euler=(0.0, 0.0, ang),
            bevel=0.005,
            segs=2,
        )
        # Classical beaded corner edge molding on octagonal plinth
        c_ang = k * math.pi / 4.0 + math.pi / 8.0
        add_bm_beam(
            bm_iron,
            (0.206 * math.cos(c_ang), 0.206 * math.sin(c_ang), 0.28),
            (0.180 * math.cos(c_ang), 0.180 * math.sin(c_ang), 0.915),
            0.012,
            segments=12,
        )

    # Sculpted circular transition capital + 24-flute tapered NYC pole shaft (Z = 1.04 .. 7.12 m)
    shaft_profile = [
        (0.178, 1.040),
        (0.190, 1.075),  # lower torus bead
        (0.174, 1.110),
        (0.152, 1.145),
        (0.165, 1.185),  # upper astragal collar
        (0.146, 1.225),
        (0.130, 1.270),  # start of 24-flute tapered shaft
        (0.120, 2.000),
        (0.112, 2.600),
        (0.128, 2.640),  # lower decorative astragal ring
        (0.128, 2.690),
        (0.110, 2.730),
        (0.099, 3.800),
        (0.089, 5.150),
        (0.104, 5.190),  # upper decorative astragal ring
        (0.104, 5.235),
        (0.087, 5.275),
        (0.077, 6.450),
        (0.073, 6.800),
        (0.096, 6.835),  # pole-top cast-iron crown collar
        (0.098, 6.915),
        (0.080, 6.965),
        (0.064, 7.025),
        (0.045, 7.080),
        (0.020, 7.130),  # finial acorn peak
    ]
    add_lathe_profile(
        bm_iron,
        shaft_profile,
        segments=48,
        flutes=24,
        flute_depth=0.0085,
        flute_z_range=(1.30, 6.76),
        cap_bottom=True,
        cap_top=True,
    )

    # Graceful sweeping curved Davit cantilever arm along -Y (Three.js +Z overhang!)
    davit_p0 = Vector((0.0, -0.02, 6.72))
    davit_p1 = Vector((0.0, -0.35, 8.28))
    davit_p2 = Vector((0.0, -1.32, 8.54))
    davit_p3 = Vector((0.0, -2.28, 8.33))
    n_davit = 28
    davit_pts = [cubic_bezier(davit_p0, davit_p1, davit_p2, davit_p3, i / n_davit) for i in range(n_davit + 1)]
    davit_radii = [0.058 * (1.0 - t) + 0.034 * t for t in (i / n_davit for i in range(n_davit + 1))]
    add_swept_tube(bm_iron, davit_pts, davit_radii, radial_segs=24, cap_start=True, cap_end=True)

    # Classic NYC ornamental S-curved under-brace scroll strut welded cleanly into davit underside
    brace_p0 = Vector((0.0, -0.05, 6.08))
    brace_p1 = Vector((0.0, -0.44, 6.64))
    brace_p2 = Vector((0.0, -0.50, 7.54))
    brace_p3 = Vector((0.0, -0.88, 8.18))
    n_brace = 20
    brace_pts = [cubic_bezier(brace_p0, brace_p1, brace_p2, brace_p3, i / n_brace) for i in range(n_brace + 1)]
    add_swept_tube(bm_iron, brace_pts, 0.022, radial_segs=24, cap_start=True, cap_end=True)

    # Cast-iron decorative filigree ring tucked between pole, davit, and scroll brace
    ring_c = Vector((0.0, -0.31, 7.22))
    n_ring = 24
    scroll_ring_pts = [
        ring_c + Vector((0.0, 0.148 * math.cos(2.0 * math.pi * i / n_ring), 0.148 * math.sin(2.0 * math.pi * i / n_ring)))
        for i in range(n_ring + 1)
    ]
    add_swept_tube(bm_iron, scroll_ring_pts, 0.016, radial_segs=16, cap_start=False, cap_end=False)

    # Cast-iron mounting collars for brace (Z=6.08m) and utility sign band (Z=3.65m)
    add_bm_cyl(bm_iron, 0.098, 0.098, 0.11, (0.0, 0.0, 6.08), segments=28, bevel=0.012)
    add_bm_cyl(bm_iron, 0.114, 0.114, 0.088, (0.0, 0.0, 3.65), segments=28, bevel=0.010)

    create_mesh_object("CastIronPedestalAndShaft", bm_iron, mat_iron, smooth=True, uv_scale=0.35)

    # -------------------------------------------------------------------------
    # 2. Hardware Trim: Anchor Bolts, Access Door Latch, Davit Clamps & Photocell
    # -------------------------------------------------------------------------
    bm_trim = bmesh.new()

    for k in range(4):
        ang = math.pi / 4.0 + k * math.pi / 2.0
        bx = 0.248 * math.cos(ang)
        by = 0.248 * math.sin(ang)
        add_bm_cyl(bm_trim, 0.028, 0.028, 0.022, (bx, by, 0.086), segments=24, bevel=0.004)
        add_bm_cyl(bm_trim, 0.017, 0.017, 0.036, (bx, by, 0.106), segments=24, bevel=0.003)

    # Access door key-boss lock + riveted cast medallion
    ang_door = 1.5 * math.pi / 4.0
    add_bm_cyl(
        bm_trim,
        0.016,
        0.016,
        0.024,
        (0.196 * math.cos(ang_door), 0.196 * math.sin(ang_door), 0.78),
        rot_euler=(0.0, math.pi / 2.0, ang_door),
        segments=24,
        bevel=0.003,
    )

    # Davit collar flange & slip-fitter gasket collar with dual leveling bolts
    add_bm_cyl(bm_trim, 0.070, 0.070, 0.080, (0.0, -2.18, 8.34), rot_euler=(math.radians(82), 0.0, 0.0), segments=24, bevel=0.008)
    for sx in (-0.058, 0.058):
        add_bm_cyl(bm_trim, 0.012, 0.012, 0.045, (sx, -2.18, 8.34), rot_euler=(0.0, math.pi / 2.0, 0.0), segments=24, bevel=0.002)

    # Twist-lock photocell sensor perched on top of the Cobra-head crown (reaches Z = 8.50 m!)
    add_bm_cyl(bm_trim, 0.045, 0.040, 0.056, (0.0, -2.56, 8.472), segments=24, bevel=0.008)

    # Lower bezel rim latch clips on cobra head
    for sx in (-0.198, 0.198):
        add_bm_box(bm_trim, (0.024, 0.058, 0.025), (sx, -2.74, 8.21), bevel=0.004)

    create_mesh_object("IronHardwareTrim", bm_trim, mat_trim, smooth=True, uv_scale=0.6)

    # -------------------------------------------------------------------------
    # 3. Sculpted Die-Cast Aluminum Cobra-Head Housing (Z = 8.19 .. 8.46 m)
    # -------------------------------------------------------------------------
    bm_hood = bmesh.new()

    cobra_stations = [
        (-2.16, 0.056, 8.295, 8.385),
        (-2.24, 0.090, 8.270, 8.400),
        (-2.36, 0.148, 8.235, 8.425),
        (-2.50, 0.200, 8.215, 8.448),
        (-2.66, 0.224, 8.210, 8.455),
        (-2.82, 0.216, 8.212, 8.442),
        (-2.95, 0.170, 8.222, 8.412),
        (-3.03, 0.096, 8.248, 8.368),
        (-3.07, 0.032, 8.280, 8.328),
    ]
    n_cseg = 28
    cobra_rings = []
    for y_pos, hw, zb, zt in cobra_stations:
        zc = (zb + zt) * 0.5
        hz = (zt - zb) * 0.5
        ring = []
        for s in range(n_cseg):
            ang = (2.0 * math.pi * s) / n_cseg
            ca, sa = math.cos(ang), math.sin(ang)
            x = hw * ca
            z = zc + (hz * (sa ** 0.82) if sa >= 0.0 else -hz * (abs(sa) ** 1.25))
            ring.append(Vector((x, y_pos, z)))
        cobra_rings.append(ring)
    add_lofted_rings(bm_hood, cobra_rings, cap_start=True, cap_end=True)

    # Cast-aluminum longitudinal LED cooling heatsink fins along top dorsal crown
    for ix in range(-3, 4):
        fx = ix * 0.036
        fin_len = 0.52 - abs(ix) * 0.045
        add_bm_box(
            bm_hood,
            (0.012, fin_len, 0.026),
            (fx, -2.66, 8.452 - abs(ix) * 0.005),
            rot_euler=(math.radians(-2.5), 0.0, 0.0),
            bevel=0.003,
            segs=2,
        )

    # Raised beveled drip-rim bezel framing the recessed optical lens cavity
    bezel_pts = [
        Vector((0.178 * math.cos(2.0 * math.pi * s / 28), -2.72 + 0.258 * math.sin(2.0 * math.pi * s / 28), 8.212))
        for s in range(29)
    ]
    add_swept_tube(bm_hood, bezel_pts, 0.016, radial_segs=16, cap_start=False, cap_end=False)

    create_mesh_object("CastAluminumCobraHood", bm_hood, mat_hood, smooth=True, uv_scale=0.5)

    # -------------------------------------------------------------------------
    # 4. Glowing Prismatic LED Emitter Lens (ONLY emissive luminaire mesh!)
    # -------------------------------------------------------------------------
    bm_lens = bmesh.new()
    lens_stations = [
        (-2.48, 0.086, 8.200, 8.222),
        (-2.56, 0.142, 8.172, 8.222),
        (-2.68, 0.162, 8.158, 8.222),
        (-2.80, 0.154, 8.162, 8.222),
        (-2.90, 0.116, 8.180, 8.222),
        (-2.96, 0.056, 8.202, 8.222),
    ]
    lens_rings = []
    for y_pos, hw, zb, zt in lens_stations:
        zc = (zb + zt) * 0.5
        hz = (zt - zb) * 0.5
        ring = [
            Vector((hw * math.cos(2.0 * math.pi * s / 24), y_pos, zc + hz * math.sin(2.0 * math.pi * s / 24)))
            for s in range(24)
        ]
        lens_rings.append(ring)
    add_lofted_rings(bm_lens, lens_rings, cap_start=True, cap_end=True)

    create_mesh_object("LuminaireLens", bm_lens, mat_lens, smooth=True, uv_scale=1.0)

    print_scene_stats("STREETLAMP")
    out_glb = os.path.join(OUT_PROPS_DIR, "streetlamp.glb")
    render_png = os.path.join(RENDERS_DIR, "streetlamp.png")
    join_by_material_or_export(out_glb, render_png=None)
    render_tall_prop_preview(render_png)
    inspect_glb_nodes(out_glb)
    return out_glb


# =============================================================================
# ASSET 2: BELL 429 / SIKORSKY MANHATTAN TOUR HELICOPTER (11.50 m, Z=0 skids)
# =============================================================================

def _airfoil_section(chord: float, thickness: float, n_pts: int = 16):
    """Symmetric NACA-00xx style closed 2D airfoil loop [(x_along_chord, z_thick), ...]."""
    pts = []
    half = n_pts // 2
    for i in range(half):
        beta = (math.pi * i) / half
        xc = 0.5 * (1.0 + math.cos(beta))
        yt = 5.0 * thickness * (
            0.2969 * math.sqrt(max(0.0, xc))
            - 0.1260 * xc
            - 0.3516 * xc * xc
            + 0.2843 * xc ** 3
            - 0.1015 * xc ** 4
        )
        pts.append(((xc - 0.32) * chord, yt))
    for i in range(half):
        beta = (math.pi * i) / half
        xc = 0.5 * (1.0 - math.cos(beta))
        yt = 5.0 * thickness * (
            0.2969 * math.sqrt(max(0.0, xc))
            - 0.1260 * xc
            - 0.3516 * xc * xc
            + 0.2843 * xc ** 3
            - 0.1015 * xc ** 4
        )
        pts.append(((xc - 0.32) * chord, -yt))
    return pts


def _interp_station(stations, y_query: float):
    """Linearly interpolate fuselage superellipse station parameters (hw, zb, zt, exp_n) at y_query."""
    if y_query <= stations[0][0]:
        return stations[0][1:]
    if y_query >= stations[-1][0]:
        return stations[-1][1:]
    for i in range(len(stations) - 1):
        y0 = stations[i][0]
        y1 = stations[i + 1][0]
        if y0 <= y_query <= y1:
            t = (y_query - y0) / max(1e-6, y1 - y0)
            return tuple(stations[i][k] * (1.0 - t) + stations[i + 1][k] * t for k in range(1, 5))
    return stations[-1][1:]


def _sample_fuselage_point(stations, y_pos: float, angle_rad: float, offset_out: float = 0.0) -> Vector:
    """Evaluate a point directly on (or offset normal-like from) the exact lofted fuselage surface."""
    hw, zb, zt, exp_n = _interp_station(stations, y_pos)
    zc = (zb + zt) * 0.5
    hz = (zt - zb) * 0.5
    p = 2.0 / exp_n
    ca = math.cos(angle_rad)
    sa = math.sin(angle_rad)
    z_pow = p * (1.12 if sa < 0.0 else 0.95)
    x = (hw + offset_out) * math.copysign(abs(ca) ** p, ca)
    z = zc + (hz + offset_out) * math.copysign(abs(sa) ** z_pow, sa)
    return Vector((x, y_pos, z))


def _add_contoured_fuselage_patch(
    bm: bmesh.types.BMesh,
    stations,
    y_vals,
    ang_deg_range,
    n_ang: int = 12,
    offset_out: float = 0.018,
    thickness: float = 0.016,
    mat_idx: int = 0,
):
    """
    Build a watertight, beveled compound-curved panel (window, chin glass, livery band)
    that hugs the EXACT lofted fuselage curvature with zero floating edges!
    """
    a0, a1 = math.radians(ang_deg_range[0]), math.radians(ang_deg_range[1])
    outer_grid = []
    inner_grid = []
    for y_pos in y_vals:
        o_row = []
        i_row = []
        for s in range(n_ang):
            ang = a0 + (a1 - a0) * (s / (n_ang - 1))
            o_row.append(bm.verts.new(_sample_fuselage_point(stations, y_pos, ang, offset_out)))
            i_row.append(bm.verts.new(_sample_fuselage_point(stations, y_pos, ang, offset_out - thickness)))
        outer_grid.append(o_row)
        inner_grid.append(i_row)

    ny = len(y_vals)
    # Outer skin faces
    for iy in range(ny - 1):
        for s in range(n_ang - 1):
            f = bm.faces.new([outer_grid[iy][s], outer_grid[iy][s + 1], outer_grid[iy + 1][s + 1], outer_grid[iy + 1][s]])
            f.material_index = mat_idx
            fi = bm.faces.new([inner_grid[iy][s], inner_grid[iy + 1][s], inner_grid[iy + 1][s + 1], inner_grid[iy][s + 1]])
            fi.material_index = mat_idx

    # Perimeter beveled rim walls
    for iy in range(ny - 1):
        f1 = bm.faces.new([outer_grid[iy][0], outer_grid[iy + 1][0], inner_grid[iy + 1][0], inner_grid[iy][0]])
        f2 = bm.faces.new([outer_grid[iy][-1], inner_grid[iy][-1], inner_grid[iy + 1][-1], outer_grid[iy + 1][-1]])
        f1.material_index = mat_idx
        f2.material_index = mat_idx
    for s in range(n_ang - 1):
        f3 = bm.faces.new([outer_grid[0][s], inner_grid[0][s], inner_grid[0][s + 1], outer_grid[0][s + 1]])
        f4 = bm.faces.new([outer_grid[-1][s], outer_grid[-1][s + 1], inner_grid[-1][s + 1], inner_grid[-1][s]])
        f3.material_index = mat_idx
        f4.material_index = mat_idx


def build_nyc_helicopter():
    """
    Film-Reference 1:1 Bell 429 / Sikorsky Manhattan Tour Helicopter.
    Length = 11.50 m along Y (Nose tip Y = -5.40 m, Tail fin tip Y = +6.10 m).
    Grounded at exact Z = 0.00 m on tubular landing skids.
    Preserves exact named animated nodes: 'MainRotor' and 'TailRotor'!
    """
    clear_scene()

    # Materials (compact Film-Reference aviation PBR set)
    mat_navy = make_pbr_material(
        "Heli_GlossNavy",
        pattern="car_paint",
        base_rgb=(0.05, 0.12, 0.27),
        accent_rgb=(0.02, 0.05, 0.12),
        roughness=0.15,
        metallic=0.40,
        tex_size=256,
        uv_scale=0.6,
    )
    mat_white = make_pbr_material(
        "Heli_AviationWhite",
        pattern="car_paint",
        base_rgb=(0.89, 0.91, 0.95),
        accent_rgb=(0.74, 0.77, 0.82),
        roughness=0.17,
        metallic=0.22,
        tex_size=256,
        uv_scale=0.6,
    )
    mat_crimson = make_pbr_material(
        "Heli_LiveryCrimson",
        pattern="car_paint",
        base_rgb=(0.80, 0.10, 0.12),
        accent_rgb=(0.48, 0.05, 0.06),
        roughness=0.19,
        metallic=0.34,
        tex_size=128,
        uv_scale=0.8,
    )
    mat_metal = make_pbr_material(
        "Heli_AerospaceTitanium",
        pattern="art_deco_steel",
        base_rgb=(0.54, 0.58, 0.64),
        accent_rgb=(0.25, 0.28, 0.33),
        roughness=0.24,
        metallic=0.88,
        tex_size=256,
        uv_scale=1.2,
    )
    mat_glass = make_pbr_material(
        "Heli_PanoramicCanopyGlass",
        pattern="dark_steel",
        base_rgb=(0.05, 0.13, 0.22),
        accent_rgb=(0.02, 0.05, 0.10),
        roughness=0.04,
        metallic=0.26,
        tex_size=256,
        uv_scale=0.8,
    )
    mat_carbon = make_pbr_material(
        "Heli_CarbonComposite",
        pattern="hero_navy_tech",
        base_rgb=(0.09, 0.10, 0.12),
        accent_rgb=(0.04, 0.04, 0.05),
        roughness=0.33,
        metallic=0.32,
        tex_size=256,
        uv_scale=1.5,
    )
    mat_nav_red = make_pbr_material(
        "Heli_NavLightRed",
        pattern="gold_flame",
        base_rgb=(1.00, 0.14, 0.08),
        roughness=0.10,
        metallic=0.05,
        emissive_rgb=(1.00, 0.10, 0.05),
        emissive_strength=5.5,
        tex_size=64,
    )
    mat_nav_green = make_pbr_material(
        "Heli_NavLightGreen",
        pattern="gold_flame",
        base_rgb=(0.10, 1.00, 0.32),
        roughness=0.10,
        metallic=0.05,
        emissive_rgb=(0.08, 1.00, 0.28),
        emissive_strength=5.5,
        tex_size=64,
    )
    mat_search = make_pbr_material(
        "Heli_NoseSearchlight",
        pattern="gold_flame",
        base_rgb=(0.98, 0.99, 1.00),
        roughness=0.08,
        metallic=0.05,
        emissive_rgb=(0.96, 0.98, 1.00),
        emissive_strength=7.2,
        tex_size=64,
    )

    # -------------------------------------------------------------------------
    # 1. Streamlined Multi-Station Lofted Fuselage & Tapered Tail Boom (Navy)
    # -------------------------------------------------------------------------
    fuse_stations = [
        (-5.40, 0.06, 1.10, 1.18, 2.0),  # streamlined nose apex
        (-5.28, 0.26, 0.95, 1.32, 2.0),  # nose radome cone
        (-5.02, 0.54, 0.82, 1.48, 2.1),  # forward nose
        (-4.62, 0.78, 0.72, 1.66, 2.2),  # chin & lower windshield sill
        (-4.10, 0.94, 0.66, 1.94, 2.3),  # cockpit forward bulkhead
        (-3.45, 1.04, 0.64, 2.20, 2.5),  # cockpit front seats
        (-2.65, 1.08, 0.64, 2.34, 2.6),  # main cabin front
        (-1.60, 1.10, 0.64, 2.38, 2.6),  # widest mid-cabin
        (-0.55, 1.08, 0.66, 2.38, 2.6),  # rear passenger cabin
        (+0.35, 0.96, 0.78, 2.34, 2.4),  # baggage bay taper
        (+1.05, 0.72, 1.08, 2.26, 2.2),  # aft fuselage clamshell taper
        (+1.65, 0.44, 1.44, 2.16, 2.0),  # tailboom root transition
    ]

    def sample_superellipse_ring(y_pos, hw, zb, zt, exp_n, n_seg=32):
        zc = (zb + zt) * 0.5
        hz = max(0.02, (zt - zb) * 0.5)
        p = 2.0 / exp_n
        ring = []
        for s in range(n_seg):
            th = (2.0 * math.pi * s) / n_seg
            ca, sa = math.cos(th), math.sin(th)
            x = hw * math.copysign(abs(ca) ** p, ca)
            z_pow = p * (1.12 if sa < 0.0 else 0.95)
            z = zc + hz * math.copysign(abs(sa) ** z_pow, sa)
            ring.append(Vector((x, y_pos, z)))
        return ring

    bm_navy = bmesh.new()
    fuse_rings = [sample_superellipse_ring(*st, n_seg=32) for st in fuse_stations]
    add_lofted_rings(bm_navy, fuse_rings, cap_start=True, cap_end=True)

    # Tapered circular-to-oval Tail Boom (Y = +1.55 .. +5.40 m)
    boom_stations = [
        (1.55, 0.41, 1.48, 2.16, 2.0),
        (2.30, 0.34, 1.62, 2.18, 2.0),
        (3.15, 0.27, 1.74, 2.20, 2.0),
        (4.00, 0.21, 1.84, 2.22, 2.0),
        (4.80, 0.16, 1.93, 2.24, 2.0),
        (5.40, 0.13, 2.00, 2.26, 2.0),
    ]
    boom_rings = [sample_superellipse_ring(*st, n_seg=24) for st in boom_stations]
    add_lofted_rings(bm_navy, boom_rings, cap_start=True, cap_end=True)

    # Aerodynamic lower cabin sponsons / stub wings (house port/starboard wingtip nav lights!)
    for side in (-1.0, 1.0):
        sponson_rings = []
        for t in (0.0, 0.35, 0.72, 1.0):
            sx = side * (0.94 + t * 0.56)
            chord = 1.45 * (1.0 - 0.52 * t)
            thick = 0.20 * (1.0 - 0.55 * t)
            y_mid = -1.35 + t * 0.22
            z_mid = 0.90 + t * 0.08
            af = _airfoil_section(chord, thick, n_pts=16)
            sponson_rings.append([Vector((sx, y_mid + ax, z_mid + az)) for ax, az in af])
        if side < 0:
            sponson_rings = list(reversed(sponson_rings))
        add_lofted_rings(bm_navy, sponson_rings, cap_start=True, cap_end=True)

    # Mid-boom Horizontal Stabilizer Airfoil Wings (span 2.52 m at Y = +3.82 m)
    hstab_rings = []
    for sx in (-1.26, -0.82, -0.22, 0.22, 0.82, 1.26):
        taper = 1.0 - 0.28 * (abs(sx) / 1.26)
        af = _airfoil_section(0.68 * taper, 0.11 * taper, n_pts=16)
        y_off = 3.80 + 0.14 * (abs(sx) / 1.26)
        hstab_rings.append([Vector((sx, y_off + ax, 2.00 + az)) for ax, az in af])
    add_lofted_rings(bm_navy, hstab_rings, cap_start=True, cap_end=True)

    # Swept airfoil Vertical Tail Fin (Upper + Ventral Fin, trailing edge hits Y = +5.90 m, TailRotor tip = +6.10 m!)
    vfin_stations = [
        (1.36, 5.20, 0.42, 0.055),
        (1.78, 4.90, 0.66, 0.085),
        (2.12, 4.72, 0.88, 0.125),
        (2.65, 4.98, 0.82, 0.105),
        (3.15, 5.24, 0.66, 0.080),
        (3.40, 5.38, 0.52, 0.055),
    ]
    vfin_rings = []
    for z_pos, y_lead, chord, thick in vfin_stations:
        af = _airfoil_section(chord, thick, n_pts=16)
        vfin_rings.append([Vector((az, y_lead + (ax + 0.32 * chord), z_pos)) for ax, az in af])
    add_lofted_rings(bm_navy, vfin_rings, cap_start=True, cap_end=True)

    # Tail-rotor gearbox fairing bulge on left side of tail fin
    add_bm_cyl(
        bm_navy,
        0.135,
        0.095,
        0.24,
        (-0.11, 5.40, 2.38),
        rot_euler=(0.0, math.pi / 2.0, 0.0),
        segments=24,
        bevel=0.025,
    )

    # Integrated sculpted nose chin-pod fairing behind the searchlight
    add_bm_cyl(
        bm_navy,
        0.155,
        0.130,
        0.34,
        (0.0, -4.96, 0.88),
        rot_euler=(math.radians(82), 0.0, 0.0),
        segments=24,
        bevel=0.025,
    )

    create_mesh_object("Heli_FuselageAndTail", bm_navy, mat_navy, smooth=True, uv_scale=0.30)

    # -------------------------------------------------------------------------
    # 2. Pearl-White Twin-Turbine Doghouse Cowling, Contoured Shoulder Band & Endplates
    # -------------------------------------------------------------------------
    bm_white = bmesh.new()

    # Sculpted Twin-Engine Upper Cowling / Doghouse blended seamlessly over roof
    dog_stations = [
        (-2.65, 0.36, 2.26, 2.38, 2.2),  # sleek flush roof brow blend
        (-2.15, 0.56, 2.22, 2.54, 2.3),  # forward cowl ramp
        (-1.62, 0.70, 2.18, 2.74, 2.4),  # twin air intake section
        (-1.05, 0.76, 2.16, 2.86, 2.5),  # transmission deck front
        (-0.45, 0.76, 2.16, 2.88, 2.5),  # main rotor mast housing
        (+0.35, 0.70, 2.14, 2.82, 2.4),  # turbine bay
        (+1.10, 0.52, 2.08, 2.66, 2.2),  # exhaust deck taper
        (+1.74, 0.25, 2.06, 2.38, 2.0),  # aft fairing blend
    ]
    dog_rings = [sample_superellipse_ring(*st, n_seg=28) for st in dog_stations]
    add_lofted_rings(bm_white, dog_rings, cap_start=True, cap_end=True)

    # Seamless compound-curved white upper cabin shoulder livery bands (hug exact fuselage math!)
    shoulder_ys = [-2.55, -2.05, -1.45, -0.80, -0.15, +0.45, +1.00]
    _add_contoured_fuselage_patch(bm_white, fuse_stations, shoulder_ys, (44.0, 68.0), n_ang=8, offset_out=0.012, thickness=0.014)
    _add_contoured_fuselage_patch(bm_white, fuse_stations, shoulder_ys, (112.0, 136.0), n_ang=8, offset_out=0.012, thickness=0.014)

    # Dorsal Tail-Rotor Driveshaft Fairing running along top of tail boom
    ds_stations = [
        (1.55, 0.14, 2.12, 2.34, 2.2),
        (3.20, 0.11, 2.14, 2.32, 2.2),
        (5.05, 0.08, 2.18, 2.32, 2.2),
    ]
    ds_rings = [sample_superellipse_ring(*st, n_seg=20) for st in ds_stations]
    add_lofted_rings(bm_white, ds_rings, cap_start=True, cap_end=True)

    # Swept White Vertical Endplate Winglets on Horizontal Stabilizer Tips (X = +/-1.26 m)
    for side in (-1.0, 1.0):
        ep_rings = []
        for z_pos, y_lead, ch in ((1.64, 3.76, 0.46), (2.00, 3.70, 0.56), (2.38, 3.80, 0.42)):
            af = _airfoil_section(ch, 0.048, n_pts=14)
            ep_rings.append([Vector((side * 1.26 + az, y_lead + (ax + 0.32 * ch), z_pos)) for ax, az in af])
        add_lofted_rings(bm_white, ep_rings, cap_start=True, cap_end=True)

    create_mesh_object("Heli_WhiteCowlingAndFins", bm_white, mat_white, smooth=True, uv_scale=0.35)

    # -------------------------------------------------------------------------
    # 3. Aviation Crimson Livery Accent Stripe & Fin Trim
    # -------------------------------------------------------------------------
    bm_red = bmesh.new()
    for side in (-1.0, 1.0):
        # Hull-hugging sweeping crimson pinstripe from nose cheek along cabin & tail boom
        stripe_pts = [
            _sample_fuselage_point(fuse_stations, -4.75, math.radians(-10 if side > 0 else 190), 0.014),
            _sample_fuselage_point(fuse_stations, -3.75, math.radians(-14 if side > 0 else 194), 0.016),
            _sample_fuselage_point(fuse_stations, -2.20, math.radians(-16 if side > 0 else 196), 0.018),
            _sample_fuselage_point(fuse_stations, -0.60, math.radians(-14 if side > 0 else 194), 0.018),
            _sample_fuselage_point(fuse_stations, +0.85, math.radians(-8 if side > 0 else 188), 0.016),
            Vector((side * 0.36, +2.30, 1.88)),
            Vector((side * 0.21, +4.00, 2.02)),
            Vector((side * 0.14, +5.00, 2.10)),
        ]
        stripe_r = [0.022, 0.036, 0.042, 0.040, 0.034, 0.028, 0.021, 0.016]
        add_swept_tube(bm_red, stripe_pts, stripe_r, radial_segs=16, cap_start=True, cap_end=True, scale_x=0.40, scale_z=1.35)

    # Crimson speed-band on vertical tail fin crown
    add_bm_box(bm_red, (0.095, 0.54, 0.18), (0.0, 5.54, 3.22), rot_euler=(math.radians(24), 0.0, 0.0), bevel=0.02)

    create_mesh_object("Heli_LiveryCrimsonAccent", bm_red, mat_crimson, smooth=True, uv_scale=0.5)

    # -------------------------------------------------------------------------
    # 4. Contoured Tinted Panoramic Wrap-Around Cockpit Canopy & Cabin Windows
    #    100% compound-curved on exact fuselage surface math (zero boxy stick-outs!)
    # -------------------------------------------------------------------------
    bm_glass = bmesh.new()

    # Main panoramic wrap-around front windshield & overhead skylight canopy
    windshield_ys = [-4.88, -4.64, -4.32, -3.96, -3.56, -3.15, -2.76]
    _add_contoured_fuselage_patch(bm_glass, fuse_stations, windshield_ys, (6.0, 174.0), n_ang=24, offset_out=0.016, thickness=0.016)

    # Flush contoured lower chin observation windows (port & starboard)
    chin_ys = [-4.68, -4.40, -4.12, -3.86]
    _add_contoured_fuselage_patch(bm_glass, fuse_stations, chin_ys, (-52.0, -14.0), n_ang=8, offset_out=0.014, thickness=0.014)
    _add_contoured_fuselage_patch(bm_glass, fuse_stations, chin_ys, (194.0, 232.0), n_ang=8, offset_out=0.014, thickness=0.014)

    # Contoured Pilot Side Door Windows, Main Panoramic Tour Cabin Windows & Aft Quarter Windows
    for ang_band in ((-2.0, 38.0), (142.0, 182.0)):
        # Pilot door window
        _add_contoured_fuselage_patch(bm_glass, fuse_stations, [-3.48, -3.10, -2.70], ang_band, n_ang=8, offset_out=0.015, thickness=0.015)
        # Main panoramic sliding-door tour window
        _add_contoured_fuselage_patch(bm_glass, fuse_stations, [-2.44, -1.96, -1.48, -1.06], ang_band, n_ang=8, offset_out=0.015, thickness=0.015)
        # Aft passenger quarter window
        _add_contoured_fuselage_patch(bm_glass, fuse_stations, [-0.84, -0.46, -0.08], ang_band, n_ang=8, offset_out=0.015, thickness=0.015)

    create_mesh_object("Heli_TintedCanopyAndWindows", bm_glass, mat_glass, smooth=True, uv_scale=0.5)

    # -------------------------------------------------------------------------
    # 5. Aerospace Titanium/Steel: Turbine Intakes/Exhausts, Rotor Mast, Swashplate,
    #    Skid Cross-Struts, Boarding Steps, Searchlight Gimbal & Antennas
    # -------------------------------------------------------------------------
    bm_metal = bmesh.new()

    for side in (-1.0, 1.0):
        # Forward turbine air intake shrouds with beveled lip rings
        add_bm_cyl(
            bm_metal,
            0.16,
            0.14,
            0.34,
            (side * 0.34, -1.78, 2.52),
            rot_euler=(math.radians(82), 0.0, math.radians(side * -6)),
            segments=24,
            bevel=0.02,
        )
        # Canted rear brushed-titanium jet exhaust nozzles
        add_bm_cyl(
            bm_metal,
            0.135,
            0.115,
            0.46,
            (side * 0.30, 1.62, 2.48),
            rot_euler=(math.radians(84), 0.0, math.radians(side * 16)),
            segments=24,
            bevel=0.018,
        )

    # Main Rotor Mast, Mast Boot & Mechanical Swashplate Assembly (Y = -0.70 m)
    mast_x, mast_y = 0.0, -0.70
    add_bm_cyl(bm_metal, 0.150, 0.095, 0.18, (mast_x, mast_y, 2.88), segments=28, bevel=0.015)
    add_bm_cyl(bm_metal, 0.068, 0.068, 0.56, (mast_x, mast_y, 3.14), segments=28, bevel=0.008)
    add_bm_cyl(bm_metal, 0.198, 0.198, 0.045, (mast_x, mast_y, 3.05), segments=28, bevel=0.010)
    add_bm_cyl(bm_metal, 0.180, 0.180, 0.040, (mast_x, mast_y, 3.12), segments=28, bevel=0.010)
    for k in range(4):
        ang = k * math.pi / 2.0 + math.pi / 4.0
        px0 = mast_x + 0.155 * math.cos(ang)
        py0 = mast_y + 0.155 * math.sin(ang)
        add_bm_beam(bm_metal, (px0, py0, 3.13), (px0 * 0.85, mast_y + 0.13 * math.sin(ang), 3.37), 0.016, segments=14)

    # Arched Tubular Landing Skid Cross-Struts + Saddle Clamps + Boarding Steps
    for y_strut in (-2.95, -0.45):
        strut_pts = [
            Vector((-1.14, y_strut, 0.055)),
            Vector((-1.04, y_strut, 0.42)),
            Vector((-0.78, y_strut, 0.72)),
            Vector((0.00, y_strut, 0.76)),
            Vector((+0.78, y_strut, 0.72)),
            Vector((+1.04, y_strut, 0.42)),
            Vector((+1.14, y_strut, 0.055)),
        ]
        add_swept_tube(bm_metal, strut_pts, 0.044, radial_segs=24, cap_start=True, cap_end=True)
        for side in (-1.0, 1.0):
            add_bm_cyl(bm_metal, 0.068, 0.068, 0.16, (side * 1.14, y_strut, 0.055), rot_euler=(math.pi / 2.0, 0.0, 0.0), segments=24, bevel=0.01)

    for side in (-1.0, 1.0):
        add_bm_beam(bm_metal, (side * 1.14, -3.55, 0.06), (side * 0.82, -2.95, 0.70), 0.024, segments=14)
        add_bm_box(bm_metal, (0.18, 1.62, 0.034), (side * 1.19, -1.70, 0.34), bevel=0.008)
        add_bm_beam(bm_metal, (side * 1.14, -2.35, 0.06), (side * 1.18, -2.35, 0.34), 0.018, segments=12)
        add_bm_beam(bm_metal, (side * 1.14, -1.05, 0.06), (side * 1.18, -1.05, 0.34), 0.018, segments=12)

    # Gimballed Nose Searchlight Aluminum Barrel (Y = -5.18 m, Z = 0.84 m)
    add_bm_cyl(
        bm_metal,
        0.118,
        0.128,
        0.24,
        (0.0, -5.20, 0.84),
        rot_euler=(math.radians(82), 0.0, 0.0),
        segments=24,
        bevel=0.014,
    )

    # Tail-skid stinger guard, door handles, dual pitot probes & wire-strike cutters/antennas
    add_bm_beam(bm_metal, (0.0, 5.25, 1.48), (0.0, 5.68, 1.24), 0.022, segments=12)
    for side in (-1.0, 1.0):
        add_bm_box(bm_metal, (0.04, 0.14, 0.035), (side * 1.10, -2.42, 1.32), bevel=0.008)
        add_bm_box(bm_metal, (0.04, 0.14, 0.035), (side * 1.10, -0.96, 1.32), bevel=0.008)
        add_bm_beam(bm_metal, (side * 0.32, -5.12, 1.24), (side * 0.34, -5.39, 1.26), 0.009, segments=12)
    add_bm_box(bm_metal, (0.025, 0.24, 0.22), (0.0, -2.76, 2.44), rot_euler=(math.radians(-26), 0.0, 0.0), bevel=0.005)
    add_bm_box(bm_metal, (0.022, 0.18, 0.28), (0.0, 2.65, 1.54), rot_euler=(math.radians(24), 0.0, 0.0), bevel=0.005)
    add_bm_box(bm_metal, (0.022, 0.16, 0.26), (0.0, 3.55, 2.40), rot_euler=(math.radians(-22), 0.0, 0.0), bevel=0.005)

    create_mesh_object("Heli_TitaniumHardwareAndStruts", bm_metal, mat_metal, smooth=True, uv_scale=0.6)

    # -------------------------------------------------------------------------
    # 6. Carbon Composite: Tubular Landing Skids (Z=0!), Flush Canopy Mullions & Intakes
    # -------------------------------------------------------------------------
    bm_carbon = bmesh.new()

    # Tubular Landing Skids resting at EXACT Z = 0.00 m (radius 0.055 m -> centerline Z = 0.056 m)
    skid_r = 0.055
    skid_z = skid_r + 0.001
    for side in (-1.0, 1.0):
        sx = side * 1.14
        skid_pts = [
            Vector((sx, -4.55, 0.36)),
            Vector((sx, -4.32, 0.16)),
            Vector((sx, -4.00, skid_z)),
            Vector((sx, -3.50, skid_z)),
            Vector((sx, -2.20, skid_z)),
            Vector((sx, -0.80, skid_z)),
            Vector((sx, +0.45, skid_z)),
            Vector((sx, +0.92, skid_z + 0.03)),
        ]
        add_swept_tube(bm_carbon, skid_pts, skid_r, radial_segs=24, cap_start=True, cap_end=True)

    # Flush contoured center windshield spine & A/B/C cabin window mullions hugging fuselage curve!
    center_post_pts = [_sample_fuselage_point(fuse_stations, yv, math.radians(90.0), 0.020) for yv in windshield_ys]
    add_swept_tube(bm_carbon, center_post_pts, 0.026, radial_segs=14, cap_start=True, cap_end=True)
    for side_ang in (38.0, 142.0):
        a_pillar_pts = [_sample_fuselage_point(fuse_stations, yv, math.radians(side_ang), 0.018) for yv in (-4.70, -4.25, -3.72, -3.20, -2.76)]
        add_swept_tube(bm_carbon, a_pillar_pts, 0.024, radial_segs=14, cap_start=True, cap_end=True)
    for y_pillar in (-2.57, -0.95):
        for ang0, ang1 in ((-4.0, 42.0), (138.0, 184.0)):
            p_pts = [_sample_fuselage_point(fuse_stations, y_pillar, math.radians(ang0 + (ang1 - ang0) * i / 4.0), 0.018) for i in range(5)]
            add_swept_tube(bm_carbon, p_pts, 0.026, radial_segs=12, cap_start=True, cap_end=True)

    # Recessed dark turbine intake bores, exhaust interiors & cooling louver grilles
    for side in (-1.0, 1.0):
        add_bm_cyl(
            bm_carbon,
            0.125,
            0.115,
            0.16,
            (side * 0.34, -1.86, 2.52),
            rot_euler=(math.radians(82), 0.0, math.radians(side * -6)),
            segments=24,
        )
        add_bm_cyl(
            bm_carbon,
            0.100,
            0.095,
            0.18,
            (side * 0.32, 1.76, 2.47),
            rot_euler=(math.radians(84), 0.0, math.radians(side * 16)),
            segments=24,
        )
        add_bm_box(bm_carbon, (0.04, 0.58, 0.24), (side * 0.72, 0.28, 2.56), bevel=0.012)

    create_mesh_object("Heli_SkidsAndCarbonTrim", bm_carbon, mat_carbon, smooth=True, uv_scale=0.6)

    # -------------------------------------------------------------------------
    # 7. Glowing Navigation Lights (Port Red, Starboard Green, Tail Strobe, Nose Searchlight)
    # -------------------------------------------------------------------------
    bm_red_lit = bmesh.new()
    add_bm_cyl(bm_red_lit, 0.052, 0.038, 0.11, (-1.52, -1.16, 0.98), rot_euler=(math.pi / 2.0, 0.0, 0.0), segments=24, bevel=0.014)
    add_bm_cyl(bm_red_lit, 0.046, 0.034, 0.09, (-1.30, 3.70, 2.02), rot_euler=(math.pi / 2.0, 0.0, 0.0), segments=24, bevel=0.012)
    add_bm_cyl(bm_red_lit, 0.052, 0.040, 0.11, (0.0, 5.52, 3.44), segments=24, bevel=0.016)
    create_mesh_object("Heli_NavLightsRed", bm_red_lit, mat_nav_red, smooth=True, uv_scale=2.0)

    bm_grn_lit = bmesh.new()
    add_bm_cyl(bm_grn_lit, 0.052, 0.038, 0.11, (+1.52, -1.16, 0.98), rot_euler=(math.pi / 2.0, 0.0, 0.0), segments=24, bevel=0.014)
    add_bm_cyl(bm_grn_lit, 0.046, 0.034, 0.09, (+1.30, 3.70, 2.02), rot_euler=(math.pi / 2.0, 0.0, 0.0), segments=24, bevel=0.012)
    create_mesh_object("Heli_NavLightsGreen", bm_grn_lit, mat_nav_green, smooth=True, uv_scale=2.0)

    bm_srch = bmesh.new()
    add_bm_cyl(bm_srch, 0.108, 0.095, 0.055, (0.0, -5.31, 0.83), rot_euler=(math.radians(82), 0.0, 0.0), segments=24, bevel=0.012)
    create_mesh_object("Heli_NoseSearchlightLens", bm_srch, mat_search, smooth=True, uv_scale=2.0)

    # -------------------------------------------------------------------------
    # 8. NAMED MESH: MainRotor (Centered at mast (0.0, -0.70, 3.42) for spin!)
    #    Multi-material single mesh: 0=Carbon blades, 1=Titanium hub/yokes, 2=Crimson tip stripes
    # -------------------------------------------------------------------------
    bm_mr = bmesh.new()

    # Sculpted Titanium Rotor Hub Dome / Beanie Fairing (mat_idx = 1)
    hub_prof = [
        (0.18, -0.10),
        (0.24, -0.04),
        (0.26, +0.04),
        (0.23, +0.10),
        (0.16, +0.15),
        (0.06, +0.18),
    ]
    add_lathe_profile(bm_mr, hub_prof, segments=28, cap_bottom=True, cap_top=True, mat_idx=1)

    blade_len = 4.95
    base_ang_deg = 32.0
    for k in range(4):
        ang = math.radians(base_ang_deg + k * 90.0)
        rot_m = Matrix.Rotation(ang, 4, "Z")

        # Machined Titanium Blade Grip Yoke (mat_idx = 1)
        yoke_sub = bmesh.new()
        bmesh.ops.create_cube(yoke_sub, size=1.0)
        bmesh.ops.scale(yoke_sub, vec=Vector((0.52, 0.16, 0.11)), verts=yoke_sub.verts)
        bmesh.ops.bevel(yoke_sub, geom=list(yoke_sub.edges), offset=0.022, segments=2, profile=0.5, affect="EDGES", clamp_overlap=True)
        bmesh.ops.transform(yoke_sub, matrix=rot_m @ Matrix.Translation((0.44, 0.0, 0.0)), verts=yoke_sub.verts)
        vm = [bm_mr.verts.new(v.co) for v in yoke_sub.verts]
        for f in yoke_sub.faces:
            nf = bm_mr.faces.new([vm[v.index] for v in f.verts])
            nf.material_index = 1
        yoke_sub.free()

        # Sculpted NACA-airfoil blade loft with carbon body (0) and high-vis crimson safety tip band (2)
        fracs = (0.0, 0.08, 0.40, 0.78, 0.88, 0.96, 1.0)
        band_mats = [0, 0, 0, 2, 0, 2]
        blade_rings = []
        pitch = math.radians(7.5)
        cp, sp = math.cos(pitch), math.sin(pitch)
        for frac in fracs:
            rr = 0.65 + frac * (blade_len - 0.65)
            chord = 0.35 * (0.68 if frac == 0.0 else (0.72 if frac == 1.0 else 1.0))
            thick = 0.056 * (1.0 - 0.38 * frac)
            droop_z = -0.11 * (frac ** 2.1)
            sweep_y = -0.08 * max(0.0, (frac - 0.85) / 0.15)
            af = _airfoil_section(chord, thick, n_pts=16)
            ring = []
            for ax, az in af:
                py = ax * cp - az * sp + sweep_y
                pz = ax * sp + az * cp + droop_z
                ring.append(rot_m @ Vector((rr, py, pz)))
            blade_rings.append(ring)
        add_lofted_rings(bm_mr, blade_rings, cap_start=True, cap_end=True, band_mat_indices=band_mats)

    create_mesh_object(
        "MainRotor",
        bm_mr,
        mat_carbon,
        smooth=True,
        uv_scale=0.5,
        location=(0.0, -0.70, 3.42),
        extra_mats=[mat_metal, mat_crimson],
    )

    # -------------------------------------------------------------------------
    # 9. NAMED MESH: TailRotor (Centered at tail gearbox (-0.22, +5.40, 2.38))
    #    Blade radius 0.70 m -> reaches exact Y = +6.10 m (Total Length = 11.50 m!)
    # -------------------------------------------------------------------------
    bm_tr = bmesh.new()
    add_bm_cyl(bm_tr, 0.085, 0.045, 0.16, (-0.04, 0.0, 0.0), rot_euler=(0.0, math.pi / 2.0, 0.0), segments=24, bevel=0.015, mat_idx=0)
    for k in range(4):
        ang = math.radians(20.0 + k * 90.0)
        rot_x = Matrix.Rotation(ang, 4, "X")
        tr_rings = []
        for frac in (0.0, 0.18, 0.82, 1.0):
            rr = 0.09 + frac * 0.61
            ch = 0.140 * (0.75 if frac in (0.0, 1.0) else 1.0)
            th = 0.025 * (1.0 - 0.35 * frac)
            af = _airfoil_section(ch, th, n_pts=14)
            pitch = math.radians(12.0)
            cp, sp = math.cos(pitch), math.sin(pitch)
            ring = [rot_x @ Vector((-0.05 + ax * sp + az * cp, ax * cp - az * sp, rr)) for ax, az in af]
            tr_rings.append(ring)
        add_lofted_rings(bm_tr, tr_rings, cap_start=True, cap_end=True, band_mat_indices=[0, 0, 1])

    create_mesh_object(
        "TailRotor",
        bm_tr,
        mat_metal,
        smooth=True,
        uv_scale=0.8,
        location=(-0.22, 5.40, 2.38),
        extra_mats=[mat_crimson],
    )

    print_scene_stats("NYC_HELICOPTER")
    out_glb = os.path.join(OUT_PROPS_DIR, "nyc_helicopter.glb")
    render_png = os.path.join(RENDERS_DIR, "nyc_helicopter.png")
    bpy.context.view_layer.update()
    join_by_material_or_export(out_glb, render_png=render_png, keep_armature=True)
    optimize_glb_keep_named_nodes(out_glb)
    size_kb = os.path.getsize(out_glb) / 1024.0
    print(f"[HELI OPT OK] {out_glb} ({size_kb:.1f} KB)")
    gltf = inspect_glb_nodes(out_glb)
    node_names = {n.get("name") for n in gltf.get("nodes", [])}
    assert "MainRotor" in node_names, f"MainRotor missing from {out_glb}! Found: {node_names}"
    return out_glb


# =============================================================================
# ASSET 3: STATEN ISLAND FERRY (48 m x 14 m x 15 m, Z=0 waterline)
# =============================================================================

def _ferry_hull_ring_2d(half_len: float, half_beam: float, straight_half: float, end_half_w: float, n_end: int = 12):
    """Symmetric double-ended Staten Island Ferry planform polygon in XY."""
    pts = []
    bow_len = half_len - straight_half
    for i in range(n_end + 1):
        t = i / n_end
        ang = t * (math.pi * 0.5)
        x = half_beam * (math.cos(ang) ** 0.82)
        y = straight_half + bow_len * (math.sin(ang) ** 0.78)
        if t > 0.75:
            x = max(x, end_half_w * (1.0 - (t - 0.75) / 0.25) * 0.45)
        pts.append((x, y))
    for i in range(1, n_end + 1):
        t = i / n_end
        ang = (1.0 - t) * (math.pi * 0.5)
        x = -half_beam * (math.cos(ang) ** 0.82)
        y = straight_half + bow_len * (math.sin(ang) ** 0.78)
        if (1.0 - t) > 0.75:
            x = min(x, -end_half_w * (1.0 - ((1.0 - t) - 0.75) / 0.25) * 0.45)
        pts.append((x, y))
    for i in range(n_end + 1):
        t = i / n_end
        ang = t * (math.pi * 0.5)
        x = -half_beam * (math.cos(ang) ** 0.82)
        y = -(straight_half + bow_len * (math.sin(ang) ** 0.78))
        pts.append((x, y))
    for i in range(1, n_end):
        t = i / n_end
        ang = (1.0 - t) * (math.pi * 0.5)
        x = half_beam * (math.cos(ang) ** 0.82)
        y = -(straight_half + bow_len * (math.sin(ang) ** 0.78))
        pts.append((x, y))
    return pts


def _rounded_rect_2d(half_w: float, half_l: float, corner_r: float, segs_per_corner: int = 6):
    r = min(corner_r, half_w * 0.9, half_l * 0.9)
    cx = half_w - r
    cy = half_l - r
    corners = [
        (cx, cy, 0.0, math.pi * 0.5),
        (-cx, cy, math.pi * 0.5, math.pi),
        (-cx, -cy, math.pi, math.pi * 1.5),
        (cx, -cy, math.pi * 1.5, math.pi * 2.0),
    ]
    pts = []
    for ox, oy, a0, a1 in corners:
        for i in range(segs_per_corner):
            ang = a0 + (a1 - a0) * (i / segs_per_corner)
            pts.append((ox + r * math.cos(ang), oy + r * math.sin(ang)))
    return pts


def _add_continuous_rail_ribbon(bm: bmesh.types.BMesh, pts_2d, z_mid: float, half_w: float, half_h: float, closed: bool = True):
    """Build a seamless continuous mitered rectangular marine rail around pts_2d (ultra-lean vertex count!)."""
    n = len(pts_2d)
    if n < 2:
        return
    rings = []
    for i in range(n):
        p = Vector((pts_2d[i][0], pts_2d[i][1], 0.0))
        if closed:
            p_prev = Vector((pts_2d[(i - 1) % n][0], pts_2d[(i - 1) % n][1], 0.0))
            p_next = Vector((pts_2d[(i + 1) % n][0], pts_2d[(i + 1) % n][1], 0.0))
            t0 = (p - p_prev).normalized() if (p - p_prev).length > 1e-5 else Vector((1, 0, 0))
            t1 = (p_next - p).normalized() if (p_next - p).length > 1e-5 else t0
            tan = (t0 + t1)
            tan = tan.normalized() if tan.length > 1e-5 else t0
        else:
            if i == 0:
                tan = (Vector((pts_2d[1][0], pts_2d[1][1], 0.0)) - p).normalized()
            elif i == n - 1:
                tan = (p - Vector((pts_2d[n - 2][0], pts_2d[n - 2][1], 0.0))).normalized()
            else:
                tan = (Vector((pts_2d[i + 1][0], pts_2d[i + 1][1], 0.0)) - Vector((pts_2d[i - 1][0], pts_2d[i - 1][1], 0.0))).normalized()
        out_n = Vector((tan.y, -tan.x, 0.0))
        ring = [
            bm.verts.new(Vector((p.x + out_n.x * half_w, p.y + out_n.y * half_w, z_mid - half_h))),
            bm.verts.new(Vector((p.x + out_n.x * half_w, p.y + out_n.y * half_w, z_mid + half_h))),
            bm.verts.new(Vector((p.x - out_n.x * half_w, p.y - out_n.y * half_w, z_mid + half_h))),
            bm.verts.new(Vector((p.x - out_n.x * half_w, p.y - out_n.y * half_w, z_mid - half_h))),
        ]
        rings.append(ring)

    seg_count = n if closed else n - 1
    for i in range(seg_count):
        r0 = rings[i]
        r1 = rings[(i + 1) % n]
        for s in range(4):
            sn = (s + 1) % 4
            bm.faces.new([r0[s], r0[sn], r1[sn], r1[s]])
    if not closed:
        bm.faces.new(list(reversed(rings[0])))
        bm.faces.new(rings[-1])


def _add_railing_along_loop(bm: bmesh.types.BMesh, pts_2d, z_base: float, height: float = 1.08, post_step: float = 2.6):
    """Seamless mitered multi-bar marine safety railing with crisp square posts (10x leaner & smoother!)."""
    n = len(pts_2d)
    for frac, hw, hh in ((1.0, 0.036, 0.032), (0.64, 0.022, 0.020), (0.32, 0.022, 0.020)):
        _add_continuous_rail_ribbon(bm, pts_2d, z_base + height * frac, hw, hh, closed=True)

    acc = 0.0
    for i in range(n):
        p0 = Vector((pts_2d[i][0], pts_2d[i][1], 0.0))
        p1 = Vector((pts_2d[(i + 1) % n][0], pts_2d[(i + 1) % n][1], 0.0))
        seg_len = (p1 - p0).length
        if seg_len < 1e-3:
            continue
        if i == 0:
            add_bm_box(bm, (0.052, 0.052, height), (p0.x, p0.y, z_base + height * 0.5))
        d = post_step - acc
        while d <= seg_len:
            pt = p0.lerp(p1, d / seg_len)
            add_bm_box(bm, (0.048, 0.048, height), (pt.x, pt.y, z_base + height * 0.5))
            d += post_step
        acc = seg_len - (d - post_step)


def _add_exterior_stairway(
    bm_steel: bmesh.types.BMesh,
    bm_rail: bmesh.types.BMesh,
    x_center: float,
    y_bot: float,
    z_bot: float,
    y_top: float,
    z_top: float,
    width: float = 0.92,
):
    """Authentic inclined marine steel exterior stairway with stringers, crisp treads & handrails."""
    dy = y_top - y_bot
    dz = z_top - z_bot
    run_len = math.hypot(dy, dz)
    pitch_x = math.atan2(dz, dy)
    ym = (y_bot + y_top) * 0.5
    zm = (z_bot + z_top) * 0.5
    for sx in (-width * 0.48, +width * 0.48):
        # Clean inclined channel stringer & twin rails (ultra-lean boxes!)
        add_bm_box(bm_steel, (0.08, run_len, 0.16), (x_center + sx, ym, zm), rot_euler=(pitch_x, 0.0, 0.0))
        add_bm_box(bm_rail, (0.05, run_len, 0.05), (x_center + sx, ym, zm + 1.02), rot_euler=(pitch_x, 0.0, 0.0))
        add_bm_box(bm_rail, (0.036, run_len, 0.036), (x_center + sx, ym, zm + 0.54), rot_euler=(pitch_x, 0.0, 0.0))
        for frac in (0.0, 0.5, 1.0):
            yy = y_bot + dy * frac
            zz = z_bot + dz * frac
            add_bm_box(bm_rail, (0.048, 0.048, 1.02), (x_center + sx, yy, zz + 0.51))

    n_steps = 7
    for i in range(1, n_steps):
        f = i / n_steps
        add_bm_box(bm_steel, (width * 0.92, 0.32, 0.055), (x_center, y_bot + dy * f, z_bot + dz * f))


def build_nyc_ferry():
    """
    Film-Reference 1:1 Staten Island Ferry.
    Exact dimensions: Length = 48.00 m (Y in [-24, +24]), Width = 14.00 m (X in [-7, +7]),
    Height = 15.00 m (Z = 0.00 waterline -> Z = 15.00 m top of central radar mast).
    """
    clear_scene()

    # Compact, crisp Film-Reference PBR material palette (keeps GLB comfortably < 1.5 MB!)
    mat_orange = make_pbr_material(
        "Ferry_SafetyOrange",
        pattern="car_paint",
        base_rgb=(0.93, 0.30, 0.04),
        accent_rgb=(0.68, 0.18, 0.02),
        roughness=0.29,
        metallic=0.14,
        tex_size=256,
        uv_scale=0.18,
    )
    mat_white = make_pbr_material(
        "Ferry_MarineWhite",
        pattern="car_paint",
        base_rgb=(0.91, 0.92, 0.94),
        accent_rgb=(0.74, 0.77, 0.80),
        roughness=0.27,
        metallic=0.10,
        tex_size=256,
        uv_scale=0.22,
    )
    mat_dark = make_pbr_material(
        "Ferry_HullDarkSteel",
        pattern="dark_steel",
        base_rgb=(0.08, 0.10, 0.13),
        accent_rgb=(0.03, 0.04, 0.06),
        roughness=0.45,
        metallic=0.50,
        tex_size=256,
        uv_scale=0.30,
    )
    mat_deck = make_pbr_material(
        "Ferry_AntiSlipDeck",
        pattern="concrete_deck",
        base_rgb=(0.32, 0.36, 0.40),
        accent_rgb=(0.20, 0.23, 0.26),
        roughness=0.72,
        metallic=0.16,
        tex_size=256,
        uv_scale=0.25,
    )
    mat_glass = make_ferry_cabin_glass_material("Ferry_WarmCabinWindows", tex_size=256)
    mat_beacon = make_pbr_material(
        "Ferry_WarmMastLights",
        pattern="gold_flame",
        base_rgb=(1.00, 0.93, 0.72),
        roughness=0.12,
        metallic=0.05,
        emissive_rgb=(1.00, 0.86, 0.52),
        emissive_strength=4.5,
        tex_size=64,
    )
    mat_port_red = make_pbr_material(
        "Ferry_PortNavRed",
        pattern="gold_flame",
        base_rgb=(1.0, 0.12, 0.08),
        roughness=0.12,
        metallic=0.05,
        emissive_rgb=(1.0, 0.10, 0.05),
        emissive_strength=4.8,
        tex_size=64,
    )
    mat_stbd_grn = make_pbr_material(
        "Ferry_StbdNavGreen",
        pattern="gold_flame",
        base_rgb=(0.08, 1.0, 0.30),
        roughness=0.12,
        metallic=0.05,
        emissive_rgb=(0.06, 1.0, 0.26),
        emissive_strength=4.8,
        tex_size=64,
    )

    # -------------------------------------------------------------------------
    # 1. Dark Marine Boot-Top Waterline Band, Heavy Rub-Rails, Funnel Caps & Stairs
    # -------------------------------------------------------------------------
    bm_dark = bmesh.new()

    # Flared double-ended waterline boot-top hull band (Z = 0.00 .. 0.68 m)
    boot_rings = []
    for z, hl, hb, sh in (
        (0.00, 22.85, 6.05, 13.80),
        (0.34, 23.08, 6.24, 13.95),
        (0.68, 23.32, 6.44, 14.10),
    ):
        pts2 = _ferry_hull_ring_2d(hl, hb, sh, 3.2, n_end=10)
        boot_rings.append([Vector((x, y, z)) for x, y in pts2])
    add_lofted_rings(bm_dark, boot_rings, cap_start=True, cap_end=True)

    # Heavy wrap-around black rubber marine sponson rub-rail guard (exact +/-7.00m X & +/-24.00m Y!)
    fender_rings = []
    for z, hl, hb, sh in (
        (2.88, 23.92, 6.92, 14.50),
        (3.04, 24.00, 7.00, 14.55),
        (3.38, 24.00, 7.00, 14.55),
        (3.52, 23.90, 6.90, 14.50),
    ):
        pts2 = _ferry_hull_ring_2d(hl, hb, sh, 3.8, n_end=10)
        fender_rings.append([Vector((x, y, z)) for x, y in pts2])
    add_lofted_rings(bm_dark, fender_rings, cap_start=True, cap_end=True)

    # Secondary sleek horizontal lower rub-strake along hull flanks (authentic marine rubbing strake)
    strake_rings = []
    for z, hl, hb, sh in (
        (1.66, 23.58, 6.68, 14.32),
        (1.74, 23.68, 6.79, 14.38),
        (1.88, 23.68, 6.79, 14.38),
        (1.96, 23.62, 6.72, 14.35),
    ):
        pts2 = _ferry_hull_ring_2d(hl, hb, sh, 3.5, n_end=10)
        strake_rings.append([Vector((x, y, z)) for x, y in pts2])
    add_lofted_rings(bm_dark, strake_rings, cap_start=True, cap_end=True)

    # Authentic round marine portholes along Safety Orange hull sides
    for side in (-1.0, 1.0):
        for y_port in (-12.0, -6.0, 0.0, 6.0, 12.0):
            add_bm_cyl(
                bm_dark,
                0.28,
                0.24,
                0.14,
                (side * 6.80, y_port, 2.38),
                rot_euler=(0.0, math.pi / 2.0, 0.0),
                segments=24,
            )

    # Heavy marine mooring bollards at both rounded boarding ends
    for sy in (-1.0, 1.0):
        for bx in (-3.2, 3.2):
            by = sy * 20.6
            add_bm_cyl(bm_dark, 0.16, 0.14, 0.58, (bx, by, 3.84), segments=24)
            add_bm_cyl(bm_dark, 0.21, 0.20, 0.09, (bx, by, 4.10), segments=24)

    # Twin black exhaust soot-caps & exhaust pipe clusters atop the dual smokestacks
    for sy in (-1.0, 1.0):
        fy = sy * 2.85
        cap_pts = _rounded_rect_2d(1.18, 1.72, 0.85, segs_per_corner=4)
        add_bm_prism(bm_dark, [(x, y + fy) for x, y in cap_pts], 12.15, 12.68)
        for ex_x in (-0.42, 0.42):
            add_bm_cyl(bm_dark, 0.24, 0.22, 0.48, (ex_x, fy, 12.82), segments=24)

    # Slotted marine radar scanner dark-steel radiator bars atop radar mast
    add_bm_box(bm_dark, (2.35, 0.16, 0.12), (0.0, 0.0, 14.34), rot_euler=(0.0, 0.0, math.radians(18)))
    add_bm_box(bm_dark, (1.72, 0.14, 0.11), (0.0, 0.0, 13.40), rot_euler=(0.0, 0.0, math.radians(-28)))

    # Structural promenade overhang stanchions + crisp wide-bay cabin window mullions
    for side in (-1.0, 1.0):
        for y_col in (-16.0, -10.0, -4.0, 4.0, 10.0, 16.0):
            add_bm_cyl(bm_dark, 0.095, 0.095, 3.12, (side * 6.42, y_col, 5.10), segments=24)
        for y_m in range(-15, 16, 3):
            add_bm_box(bm_dark, (0.14, 0.16, 1.48), (side * 5.78, float(y_m), 5.38))
            add_bm_box(bm_dark, (0.14, 0.16, 1.54), (side * 5.28, float(y_m), 8.42))

    # -------------------------------------------------------------------------
    # 2. Bold NYC Safety Orange Double-Ended Flared Hull & Multi-Tier Cabins
    # -------------------------------------------------------------------------
    bm_orange = bmesh.new()

    hull_rings = []
    for z, hl, hb, sh in (
        (0.64, 23.30, 6.42, 14.10),
        (1.45, 23.56, 6.66, 14.30),
        (2.35, 23.78, 6.84, 14.45),
        (3.05, 23.86, 6.90, 14.50),
        (3.56, 23.82, 6.88, 14.50),
    ):
        pts2 = _ferry_hull_ring_2d(hl, hb, sh, 3.6, n_end=10)
        hull_rings.append([Vector((x, y, z)) for x, y in pts2])
    add_lofted_rings(bm_orange, hull_rings, cap_start=True, cap_end=True)

    # Fore & Aft rounded bulwark coaming shields & boarding portal arches
    for sy in (-1.0, 1.0):
        for sx in (-1.0, 1.0):
            add_bm_box(
                bm_orange,
                (1.55, 0.45, 1.18),
                (sx * 4.45, sy * 20.65, 4.15),
                rot_euler=(0.0, 0.0, math.radians(sx * sy * -26)),
                bevel=0.05,
                segs=1,
            )
            add_bm_box(bm_orange, (0.48, 0.55, 2.95), (sx * 2.55, sy * 18.65, 5.04), bevel=0.05, segs=1)
        add_bm_box(bm_orange, (5.65, 0.62, 0.58), (0.0, sy * 18.65, 6.32), bevel=0.05, segs=1)

    # Main Deck Passenger Cabin Superstructure (Z = 3.55 .. 6.68 m)
    main_cab_pts = _rounded_rect_2d(5.76, 17.60, 2.35, segs_per_corner=6)
    add_bm_prism(bm_orange, main_cab_pts, 3.55, 4.70, bevel=0.05)
    add_bm_prism(bm_orange, main_cab_pts, 6.08, 6.68, bevel=0.05)
    for sx in (-1.0, 1.0):
        for sy in (-1.0, 1.0):
            add_bm_box(bm_orange, (0.52, 0.85, 1.55), (sx * 5.56, sy * 15.85, 5.39), bevel=0.04, segs=1)

    # Upper (Saloon) Deck Passenger Cabin Superstructure (Z = 6.65 .. 9.78 m)
    saloon_cab_pts = _rounded_rect_2d(5.26, 16.65, 2.40, segs_per_corner=6)
    add_bm_prism(bm_orange, saloon_cab_pts, 6.65, 7.68, bevel=0.05)
    add_bm_prism(bm_orange, saloon_cab_pts, 9.16, 9.78, bevel=0.05)
    for sx in (-1.0, 1.0):
        for sy in (-1.0, 1.0):
            add_bm_box(bm_orange, (0.48, 0.80, 1.58), (sx * 5.06, sy * 14.85, 8.42), bevel=0.04, segs=1)

    # Twin Streamlined NYC Safety-Orange Smokestacks / Funnel Casings
    for sy in (-1.0, 1.0):
        fy = sy * 2.85
        funnel_rings = []
        for z, rx, ry in (
            (9.75, 1.48, 2.15),
            (10.65, 1.38, 2.02),
            (11.55, 1.28, 1.88),
            (12.18, 1.20, 1.75),
        ):
            fp = _rounded_rect_2d(rx, ry, 0.88, segs_per_corner=6)
            funnel_rings.append([Vector((x, y + fy, z)) for x, y in fp])
        add_lofted_rings(bm_orange, funnel_rings, cap_start=True, cap_end=True)

    # Iconic orange safety life-rings mounted along Saloon promenade bulkheads
    for side in (-1.0, 1.0):
        for y_lr in (-10.0, 0.0, 10.0):
            add_bm_cyl(
                bm_orange,
                0.34,
                0.34,
                0.12,
                (side * 5.34, y_lr, 7.18),
                rot_euler=(0.0, math.pi / 2.0, 0.0),
                segments=24,
            )

    create_mesh_object("Ferry_SafetyOrangeHullAndCabins", bm_orange, mat_orange, smooth=True, uv_scale=0.14)

    # -------------------------------------------------------------------------
    # 3. Anti-Slip Marine Steel Promenade Decks (Main, Saloon & Hurricane Roof)
    # -------------------------------------------------------------------------
    bm_deck = bmesh.new()

    main_deck_pts = _ferry_hull_ring_2d(23.55, 6.72, 14.40, 3.6, n_end=10)
    add_bm_prism(bm_deck, main_deck_pts, 3.50, 3.64)

    saloon_deck_pts = _ferry_hull_ring_2d(21.25, 6.78, 13.80, 3.2, n_end=10)
    add_bm_prism(bm_deck, saloon_deck_pts, 6.56, 6.76)

    bridge_deck_pts = _ferry_hull_ring_2d(18.60, 6.46, 12.60, 2.8, n_end=10)
    add_bm_prism(bm_deck, bridge_deck_pts, 9.70, 9.90)

    for sy in (-1.0, 1.0):
        for bx in (-2.2, 2.2):
            add_bm_box(bm_deck, (2.25, 0.62, 0.46), (bx, sy * 18.45, 6.98))
            add_bm_box(bm_deck, (2.25, 0.14, 0.48), (bx, sy * 18.18, 7.36))

    create_mesh_object("Ferry_AntiSlipPromenadeDecks", bm_deck, mat_deck, smooth=False, uv_scale=0.18)

    # -------------------------------------------------------------------------
    # 4. Crisp Marine White Superstructure: Twin Pilothouses, Bridge Wings,
    #    Deck Fascia Trim, Railings, Liferafts & Central Radar Mast (Z -> 15.00 m!)
    # -------------------------------------------------------------------------
    bm_white = bmesh.new()

    saloon_trim_pts = _ferry_hull_ring_2d(21.38, 6.86, 13.80, 3.2, n_end=10)
    add_bm_prism(bm_white, saloon_trim_pts, 6.46, 6.72)
    bridge_trim_pts = _ferry_hull_ring_2d(18.75, 6.56, 12.60, 2.8, n_end=10)
    add_bm_prism(bm_white, bridge_trim_pts, 9.60, 9.88)

    # Central White Machinery / Funnel Deckhouse Casing between twin pilothouses
    casing_pts = _rounded_rect_2d(3.45, 8.60, 1.25, segs_per_corner=5)
    add_bm_prism(bm_white, casing_pts, 9.86, 11.42, bevel=0.06)
    for sy in (-1.0, 1.0):
        add_bm_box(bm_white, (2.6, 1.8, 0.42), (0.0, sy * 6.4, 11.60))

    # ICONIC TWIN WHITE PILOTHOUSES (Fore & Aft, forward-raked glare-reducing bridge windshields!)
    for sy in (-1.0, 1.0):
        yc = sy * 12.55
        ph_bot = _rounded_rect_2d(3.85, 2.85, 1.25, segs_per_corner=5)
        ph_mid = _rounded_rect_2d(3.98, 3.05, 1.28, segs_per_corner=5)
        ph_rings = [
            [Vector((x, yc + y, 9.86)) for x, y in ph_bot],
            [Vector((x, yc + y + sy * 0.16, 11.12)) for x, y in ph_mid],
        ]
        add_lofted_rings(bm_white, ph_rings, cap_start=True, cap_end=True)

        roof_bot = _rounded_rect_2d(4.15, 3.32, 1.35, segs_per_corner=5)
        roof_top = _rounded_rect_2d(3.75, 2.95, 1.20, segs_per_corner=5)
        roof_rings = [
            [Vector((x, yc + y + sy * 0.42, 12.24)) for x, y in roof_bot],
            [Vector((x, yc + y + sy * 0.36, 12.56)) for x, y in roof_bot],
            [Vector((x, yc + y + sy * 0.25, 12.76)) for x, y in roof_top],
        ]
        add_lofted_rings(bm_white, roof_rings, cap_start=True, cap_end=True)

        # Forward-raked bridge window mullions
        for ang_deg in (-110, -55, 0, 55, 110):
            ang = math.radians(ang_deg)
            p_bot = Vector((3.82 * math.sin(ang), yc + sy * (0.16 + 2.90 * math.cos(ang)), 11.10))
            p_top = Vector((4.02 * math.sin(ang), yc + sy * (0.42 + 3.16 * math.cos(ang)), 12.28))
            add_bm_beam(bm_white, p_bot, p_top, 0.085, segments=8)

        # Port & Starboard Open Docking Bridge Wings
        for sx in (-1.0, 1.0):
            add_bm_box(bm_white, (2.45, 2.15, 0.22), (sx * 4.95, yc, 10.02))
            add_bm_box(bm_white, (2.35, 0.20, 1.12), (sx * 4.95, yc + sy * 1.00, 10.64))
            add_bm_box(bm_white, (0.20, 2.05, 1.12), (sx * 6.08, yc, 10.64))
            add_bm_box(bm_white, (0.58, 0.52, 0.92), (sx * 5.42, yc + sy * 0.22, 10.58))

        # Pilothouse rooftop radome & dual marine air horns
        add_bm_cyl(bm_white, 0.28, 0.28, 0.34, (0.0, yc + sy * 0.85, 12.92), segments=24)
        for sx in (-1.0, 1.0):
            add_bm_cyl(
                bm_white,
                0.08,
                0.15,
                0.56,
                (sx * 1.35, yc + sy * 1.45, 12.92),
                rot_euler=(math.radians(sy * -88), 0.0, 0.0),
                segments=24,
            )

    # White inflatable liferaft canisters along Hurricane Deck flanks
    for side in (-1.0, 1.0):
        for y_raft in (-6.5, -2.5, 2.5, 6.5):
            add_bm_cyl(
                bm_white,
                0.38,
                0.38,
                1.32,
                (side * 5.65, y_raft, 10.35),
                rot_euler=(math.pi / 2.0, 0.0, 0.0),
                segments=24,
            )

    # Wrap-Around Multi-Bar Marine Safety Railings (seamless continuous mitered rails!)
    main_rail_pts = _ferry_hull_ring_2d(23.25, 6.52, 14.30, 3.5, n_end=6)
    for sy in (-1.0, 1.0):
        for sx_side in (-1.0, 1.0):
            wing_arc = [p for p in main_rail_pts if p[1] * sy > 17.4 and p[0] * sx_side >= 2.0]
            if len(wing_arc) >= 2:
                wing_arc.sort(key=lambda pt: math.atan2(pt[1], pt[0]))
                for frac, hw, hh in ((1.0, 0.036, 0.032), (0.62, 0.022, 0.020), (0.30, 0.022, 0.020)):
                    _add_continuous_rail_ribbon(bm_white, wing_arc, 3.64 + 1.06 * frac, hw, hh, closed=False)
                for p in wing_arc:
                    add_bm_box(bm_white, (0.050, 0.050, 1.06), (p[0], p[1], 3.64 + 0.53))

    saloon_rail_pts = _ferry_hull_ring_2d(21.02, 6.60, 13.75, 3.1, n_end=6)
    _add_railing_along_loop(bm_white, saloon_rail_pts, z_base=6.74, height=1.08, post_step=3.8)

    bridge_rail_pts = _ferry_hull_ring_2d(18.38, 6.26, 12.55, 2.7, n_end=6)
    _add_railing_along_loop(bm_white, bridge_rail_pts, z_base=9.88, height=1.06, post_step=3.8)

    # 4 Signature Exterior Marine Stairways (Main -> Saloon & Saloon -> Bridge on all 4 quarters!)
    for side in (-1.0, 1.0):
        for sy in (-1.0, 1.0):
            _add_exterior_stairway(
                bm_dark,
                bm_white,
                x_center=side * 6.08,
                y_bot=sy * 17.80,
                z_bot=3.64,
                y_top=sy * 14.30,
                z_top=6.74,
                width=0.92,
            )
            _add_exterior_stairway(
                bm_dark,
                bm_white,
                x_center=side * 5.72,
                y_bot=sy * 14.10,
                z_bot=6.74,
                y_top=sy * 10.75,
                z_top=9.88,
                width=0.88,
            )

    # CENTRAL TAPERED MARINE RADAR & SIGNAL MAST (Z = 11.40 .. 15.00 m!)
    add_bm_cyl(bm_white, 0.36, 0.14, 3.35, (0.0, 0.0, 13.075), segments=24, bevel=0.02)
    add_bm_cyl(bm_white, 0.11, 0.04, 0.25, (0.0, 0.0, 14.875), segments=24)  # hits exact Z = 15.00 m!
    add_bm_beam(bm_white, (-0.95, 0.0, 11.40), (-0.18, 0.0, 13.45), 0.070, segments=12)
    add_bm_beam(bm_white, (+0.95, 0.0, 11.40), (+0.18, 0.0, 13.45), 0.070, segments=12)
    add_bm_cyl(bm_white, 0.068, 0.068, 5.40, (0.0, 0.0, 13.68), rot_euler=(0.0, math.pi / 2.0, 0.0), segments=24, bevel=0.015)
    add_bm_box(bm_white, (1.05, 1.05, 0.14), (0.0, 0.0, 13.15), bevel=0.02, segs=1)
    add_bm_cyl(bm_white, 0.18, 0.16, 0.24, (0.0, 0.0, 14.16), segments=24, bevel=0.02)
    for sx in (-2.55, 2.55):
        add_bm_cyl(bm_white, 0.025, 0.012, 1.20, (sx, 0.0, 14.28), segments=12)

    create_mesh_object("Ferry_HullDarkSteelAndStairs", bm_dark, mat_dark, smooth=True, uv_scale=0.20)
    create_mesh_object("Ferry_WhitePilothousesAndMast", bm_white, mat_white, smooth=True, uv_scale=0.18)

    # -------------------------------------------------------------------------
    # 5. Wrap-Around Tinted Promenade Windows & Forward-Raked Pilothouse Glass
    # -------------------------------------------------------------------------
    bm_glass = bmesh.new()

    main_win_pts = _rounded_rect_2d(5.68, 17.50, 2.30, segs_per_corner=6)
    add_bm_prism(bm_glass, main_win_pts, 4.66, 6.12, bevel=0.02)

    saloon_win_pts = _rounded_rect_2d(5.18, 16.55, 2.35, segs_per_corner=6)
    add_bm_prism(bm_glass, saloon_win_pts, 7.64, 9.20, bevel=0.02)

    for sy in (-1.0, 1.0):
        yc = sy * 12.55
        wg_bot = _rounded_rect_2d(3.84, 2.92, 1.24, segs_per_corner=6)
        wg_top = _rounded_rect_2d(4.04, 3.18, 1.30, segs_per_corner=6)
        wg_rings = [
            [Vector((x, yc + y + sy * 0.14, 11.08)) for x, y in wg_bot],
            [Vector((x, yc + y + sy * 0.40, 12.28)) for x, y in wg_top],
        ]
        add_lofted_rings(bm_glass, wg_rings, cap_start=True, cap_end=True)

    create_mesh_object("Ferry_PromenadeAndBridgeWindows", bm_glass, mat_glass, smooth=True, uv_scale=0.22)

    # -------------------------------------------------------------------------
    # 6. Glowing Marine Masthead Beacons, Deck Soffit Strips & Bridge-Wing Nav Lights
    # -------------------------------------------------------------------------
    bm_bcn = bmesh.new()
    add_bm_cyl(bm_bcn, 0.14, 0.14, 0.22, (0.0, 0.0, 14.64), segments=24)
    for sx in (-2.62, 2.62):
        add_bm_cyl(bm_bcn, 0.10, 0.10, 0.16, (sx, 0.0, 13.80), segments=24)
    for sy in (-1.0, 1.0):
        for lx in (-1.6, 0.0, 1.6):
            add_bm_box(bm_bcn, (0.72, 0.22, 0.10), (lx, sy * 18.65, 6.00))
        add_bm_cyl(bm_bcn, 0.13, 0.13, 0.10, (0.0, sy * 14.35, 12.84), rot_euler=(math.pi / 2.0, 0.0, 0.0), segments=24)
    create_mesh_object("Ferry_WarmMastheadLights", bm_bcn, mat_beacon, smooth=True, uv_scale=1.5)

    bm_pr = bmesh.new()
    bm_sg = bmesh.new()
    for sy in (-1.0, 1.0):
        yc = sy * 12.55
        add_bm_box(bm_pr, (0.20, 0.28, 0.24), (-6.18, yc + sy * 0.65, 11.15), bevel=0.03, segs=1)
        add_bm_box(bm_sg, (0.20, 0.28, 0.24), (+6.18, yc + sy * 0.65, 11.15), bevel=0.03, segs=1)
    create_mesh_object("Ferry_PortNavLights", bm_pr, mat_port_red, smooth=True, uv_scale=2.0)
    create_mesh_object("Ferry_StbdNavLights", bm_sg, mat_stbd_grn, smooth=True, uv_scale=2.0)

    print_scene_stats("NYC_FERRY")
    out_glb = os.path.join(OUT_PROPS_DIR, "nyc_ferry.glb")
    render_png = os.path.join(RENDERS_DIR, "nyc_ferry.png")
    bpy.context.view_layer.update()
    join_by_material_or_export(out_glb, render_png=render_png)
    inspect_glb_nodes(out_glb)
    return out_glb


# =============================================================================
# MAIN ENTRYPOINT
# =============================================================================

def main():
    os.makedirs(OUT_PROPS_DIR, exist_ok=True)
    os.makedirs(RENDERS_DIR, exist_ok=True)

    outputs = [
        build_nyc_streetlamp(),
        build_nyc_helicopter(),
        build_nyc_ferry(),
    ]

    print("\n================ BUILD SUMMARY ================")
    for p in outputs:
        sz_kb = os.path.getsize(p) / 1024.0
        print(f"  OK  {p}  ({sz_kb:.1f} KB)")
        assert sz_kb > 10.0, f"Output too small: {p}"
        assert sz_kb < 1536.0, f"Output exceeds 1.5 MB budget: {p} ({sz_kb:.1f} KB)"
    print("===============================================")


if __name__ == "__main__":
    main()
