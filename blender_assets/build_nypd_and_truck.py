"""
Film-Reference 1:1 NYC Vehicle Asset Builder (Blender 5.3 Headless)
Builds two separate, ultra-lean (< 1.5 MB), AAA film-reference Manhattan street vehicles:
  1) nypd_cruiser.glb — 5.00m L x 1.95m W x 1.72m H (Z=0, facing +Y)
     Modern NYPD Police Interceptor Utility SUV in showroom gloss arctic white with
     authentic royal-blue side livery bands, NYPD door shield crests, heavy-duty Setina
     front push-bumper with rubber impact pads & red/blue strobes, 4 detailed 32-seg
     black-rimmed pursuit tires with chrome center dog-dish hubcaps & brake discs,
     dark-tinted glazed cabin, unity spotlight, glowing LED headlights/taillights,
     and iconic V-profile glowing RED-WHITE-BLUE LED roof lightbar.
  2) nyc_truck.glb    — 7.80m L x 2.45m W x 3.45m H (Z=0, facing +Y)
     Classic Manhattan urban cab-over box delivery truck with lofted beveled cab,
     aerodynamic roof wind fairing, flush panoramic windshield & drop-cut door glass,
     West-Coast chrome mirrors, slatted chrome grille, real 3D corrugated brushed
     aluminum cargo box with riveted radius corner extrusions & ICC clearance lights,
     heavy steel chassis rails with fuel tank & Vision Zero side guards, steel rear
     dock bumper & horizontal-slat roll-up door, 4 heavy 32-seg commercial tires,
     and glowing headlights/taillights.
"""

import math
import os
import sys

sys.path.insert(0, r"C:\Users\roese\Documents\Modding\super-hero-new-york\blender_assets")

import bpy
import bmesh
from mathutils import Vector, Matrix, Euler
from _common import (
    clear_scene,
    make_pbr_material,
    join_by_material_or_export,
    _ensure_box_uv,
)

NYPD_GLB = r"C:\Users\roese\Documents\Modding\super-hero-new-york\public\assets\props\nypd_cruiser.glb"
NYPD_PNG = r"C:\Users\roese\Documents\Modding\super-hero-new-york\blender_assets\renders\nypd_cruiser.png"

TRUCK_GLB = r"C:\Users\roese\Documents\Modding\super-hero-new-york\public\assets\props\nyc_truck.glb"
TRUCK_PNG = r"C:\Users\roese\Documents\Modding\super-hero-new-york\blender_assets\renders\nyc_truck.png"


# ==============================================================================
# SHARED MATH & ULTRA-LEAN BATCHED FILM-REFERENCE BMESH BUILDER
# ==============================================================================

def clamp(x: float, lo: float, hi: float) -> float:
    return lo if x < lo else (hi if x > hi else x)


def smoothstep(e0: float, e1: float, x: float) -> float:
    if abs(e1 - e0) < 1e-8:
        return 1.0 if x >= e1 else 0.0
    t = clamp((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def interp_table(val: float, table):
    """Smooth piecewise-Hermite interpolation over sorted (key, v0, v1, ...) table."""
    if val <= table[0][0]:
        return table[0][1:]
    if val >= table[-1][0]:
        return table[-1][1:]
    for i in range(len(table) - 1):
        r0 = table[i]
        r1 = table[i + 1]
        k0, k1 = r0[0], r1[0]
        if k0 <= val <= k1:
            t = (val - k0) / max(k1 - k0, 1e-8)
            s = t * t * (3.0 - 2.0 * t)
            return tuple(a + (b - a) * s for a, b in zip(r0[1:], r1[1:]))
    return table[-1][1:]


def tune_normal_strength(mat, strength: float):
    """Tune baked PBR normal-map strength so automotive clearcoat looks silky-smooth."""
    if mat and mat.node_tree:
        for node in mat.node_tree.nodes:
            if node.type == "NORMAL_MAP":
                node.inputs["Strength"].default_value = strength


def _merge_bmesh(dst: bmesh.types.BMesh, src: bmesh.types.BMesh):
    src.verts.ensure_lookup_table()
    vmap = [dst.verts.new(v.co) for v in src.verts]
    for f in src.faces:
        try:
            nf = dst.faces.new([vmap[v.index] for v in f.verts])
            nf.smooth = f.smooth
        except ValueError:
            pass


class VehicleMeshBuilder:
    """Collects geometry per material key into ultra-clean batched BMeshes."""

    def __init__(self, materials: dict):
        self.materials = materials
        self.bms = {k: bmesh.new() for k in materials}

    def add_box(
        self,
        key: str,
        size,
        center,
        rot_euler=(0.0, 0.0, 0.0),
        bevel=0.0,
        bevel_segs=1,
        smooth=False,
    ):
        sx, sy, sz = size
        if sx <= 1e-5 or sy <= 1e-5 or sz <= 1e-5:
            return
        sub = bmesh.new()
        bmesh.ops.create_cube(sub, size=1.0)
        bmesh.ops.scale(sub, vec=Vector((sx, sy, sz)), verts=sub.verts)
        if bevel > 1e-5:
            off = min(bevel, min(sx, sy, sz) * 0.34)
            bmesh.ops.bevel(
                sub,
                geom=list(sub.edges),
                offset=off,
                segments=bevel_segs,
                profile=0.5,
                affect="EDGES",
                clamp_overlap=True,
            )
        for f in sub.faces:
            f.smooth = smooth
        xform = Matrix.Translation(Vector(center)) @ Euler(rot_euler, "XYZ").to_matrix().to_4x4()
        bmesh.ops.transform(sub, matrix=xform, verts=sub.verts)
        _merge_bmesh(self.bms[key], sub)
        sub.free()

    def add_cylinder(
        self,
        key: str,
        r1: float,
        r2: float,
        depth: float,
        center,
        segments: int = 24,
        rot_euler=(0.0, 0.0, 0.0),
        bevel_rim: float = 0.0,
        smooth: bool = True,
        cap_ends: bool = True,
    ):
        sub = bmesh.new()
        bmesh.ops.create_cone(
            sub,
            cap_ends=cap_ends,
            cap_tris=False,
            segments=max(6, segments),
            radius1=r1,
            radius2=r2,
            depth=depth,
        )
        if bevel_rim > 1e-5 and cap_ends:
            rim_edges = [e for e in sub.edges if abs(e.verts[0].co.z - e.verts[1].co.z) < 1e-4]
            if rim_edges:
                bmesh.ops.bevel(
                    sub,
                    geom=rim_edges,
                    offset=min(bevel_rim, min(r1, r2) * 0.28, depth * 0.28),
                    segments=1,
                    profile=0.5,
                    affect="EDGES",
                    clamp_overlap=True,
                )
        for f in sub.faces:
            f.smooth = smooth
        xform = Matrix.Translation(Vector(center)) @ Euler(rot_euler, "XYZ").to_matrix().to_4x4()
        bmesh.ops.transform(sub, matrix=xform, verts=sub.verts)
        _merge_bmesh(self.bms[key], sub)
        sub.free()

    def add_lathe_x(self, key: str, profile_rz, center, segments: int = 32, smooth: bool = True):
        """Revolve 2D profile [(x_offset, radius), ...] around X-axis (32-seg tires & rims!)."""
        sub = bmesh.new()
        cx, cy, cz = center
        n_ring = max(24, segments)
        rings = []
        for x_off, rad in profile_rz:
            if rad <= 1e-5:
                rings.append([sub.verts.new((cx + x_off, cy, cz))])
            else:
                ring = []
                for s in range(n_ring):
                    ang = (2.0 * math.pi * s) / n_ring
                    ring.append(sub.verts.new((cx + x_off, cy + rad * math.cos(ang), cz + rad * math.sin(ang))))
                rings.append(ring)

        for i in range(len(rings) - 1):
            r0 = rings[i]
            r1 = rings[i + 1]
            if len(r0) == 1 and len(r1) == n_ring:
                for s in range(n_ring):
                    sn = (s + 1) % n_ring
                    f = sub.faces.new([r0[0], r1[sn], r1[s]])
                    f.smooth = smooth
            elif len(r0) == n_ring and len(r1) == 1:
                for s in range(n_ring):
                    sn = (s + 1) % n_ring
                    f = sub.faces.new([r0[s], r0[sn], r1[0]])
                    f.smooth = smooth
            elif len(r0) == n_ring and len(r1) == n_ring:
                for s in range(n_ring):
                    sn = (s + 1) % n_ring
                    f = sub.faces.new([r0[s], r0[sn], r1[sn], r1[s]])
                    f.smooth = smooth

        bmesh.ops.recalc_face_normals(sub, faces=sub.faces)
        _merge_bmesh(self.bms[key], sub)
        sub.free()

    def add_loft(self, key: str, rings, closed_ring=True, cap_start=True, cap_end=True, smooth=True):
        """Loft a sequence of 3D vertex rings `[[Vector, ...], ...]`."""
        if len(rings) < 2:
            return
        n_pts = len(rings[0])
        sub = bmesh.new()
        bm_rings = [[sub.verts.new(Vector(p)) for p in ring] for ring in rings]
        end_idx = n_pts if closed_ring else n_pts - 1
        for i in range(len(bm_rings) - 1):
            r0 = bm_rings[i]
            r1 = bm_rings[i + 1]
            for j in range(end_idx):
                jn = (j + 1) % n_pts
                try:
                    f = sub.faces.new([r0[j], r0[jn], r1[jn], r1[j]])
                    f.smooth = smooth
                except ValueError:
                    pass
        if cap_start and closed_ring and n_pts >= 3:
            try:
                f = sub.faces.new(list(reversed(bm_rings[0])))
                f.smooth = False
            except ValueError:
                pass
        if cap_end and closed_ring and n_pts >= 3:
            try:
                f = sub.faces.new(bm_rings[-1])
                f.smooth = False
            except ValueError:
                pass
        bmesh.ops.recalc_face_normals(sub, faces=sub.faces)
        _merge_bmesh(self.bms[key], sub)
        sub.free()

    def add_tube(self, key: str, points, radius: float, segments: int = 12, cap_ends: bool = True, smooth: bool = True):
        """Sweep a circular cross-section along a 3D polyline."""
        pts = [Vector(p) for p in points]
        if len(pts) < 2:
            return
        segs = max(8, segments)
        rings = []
        prev_side = None
        for i, p in enumerate(pts):
            if i == 0:
                tan = (pts[1] - pts[0]).normalized()
            elif i == len(pts) - 1:
                tan = (pts[-1] - pts[-2]).normalized()
            else:
                t0 = (pts[i] - pts[i - 1]).normalized()
                t1 = (pts[i + 1] - pts[i]).normalized()
                tan = t0 + t1
                tan = tan.normalized() if tan.length > 1e-5 else t1
            if prev_side is None:
                ref = Vector((0, 0, 1)) if abs(tan.z) < 0.92 else Vector((1, 0, 0))
                side = tan.cross(ref).normalized()
            else:
                side = prev_side - tan * prev_side.dot(tan)
                if side.length < 1e-5:
                    ref = Vector((0, 0, 1)) if abs(tan.z) < 0.92 else Vector((1, 0, 0))
                    side = tan.cross(ref).normalized()
                else:
                    side.normalize()
            prev_side = side
            binorm = tan.cross(side).normalized()
            ring = []
            for s in range(segs):
                ang = (2.0 * math.pi * s) / segs
                ring.append(p + (side * math.cos(ang) + binorm * math.sin(ang)) * radius)
            rings.append(ring)
        self.add_loft(key, rings, closed_ring=True, cap_start=cap_ends, cap_end=cap_ends, smooth=smooth)

    def add_extruded_poly_x(self, key: str, pts_yz, x0: float, x1: float, bevel: float = 0.0, smooth: bool = False):
        """Extrude a 2D polygon [(y, z), ...] along X from x0 to x1."""
        sub = bmesh.new()
        vb = [sub.verts.new((x0, p[0], p[1])) for p in pts_yz]
        f0 = sub.faces.new(vb)
        ret = bmesh.ops.extrude_face_region(sub, geom=[f0])
        top_v = [g for g in ret["geom"] if isinstance(g, bmesh.types.BMVert)]
        bmesh.ops.translate(sub, verts=top_v, vec=Vector((x1 - x0, 0.0, 0.0)))
        bmesh.ops.recalc_face_normals(sub, faces=sub.faces)
        if bevel > 1e-5:
            bmesh.ops.bevel(
                sub,
                geom=list(sub.edges),
                offset=min(bevel, abs(x1 - x0) * 0.35),
                segments=1,
                profile=0.5,
                affect="EDGES",
                clamp_overlap=True,
            )
        for f in sub.faces:
            f.smooth = smooth
        _merge_bmesh(self.bms[key], sub)
        sub.free()

    def add_trapezoid_rib_x(self, key: str, side: float, x_base: float, proj: float, y_center: float, w_base: float, w_top: float, z0: float, z1: float):
        """Ultra-lean 3-face vertical trapezoidal corrugation rib (8 verts vs 100 verts for a beveled cube!)."""
        bm = self.bms[key]
        x_out = side * (x_base + proj)
        x_in = side * x_base
        hb = w_base * 0.5
        ht = w_top * 0.5
        # Ordered so face normals point outward on both +X and -X sides
        pts = [
            (x_in,  y_center - hb),
            (x_out, y_center - ht),
            (x_out, y_center + ht),
            (x_in,  y_center + hb),
        ]
        if side < 0:
            pts = list(reversed(pts))
        vb = [bm.verts.new((px, py, z0)) for px, py in pts]
        vt = [bm.verts.new((px, py, z1)) for px, py in pts]
        for i in range(3):
            f = bm.faces.new([vb[i], vb[i + 1], vt[i + 1], vt[i]])
            f.smooth = False

    def finalize_all(self, prefix: str, uv_scale: float = 0.85, split_angle_deg: float = 42.0):
        """Clean normals, split sharp edges on smooth surfaces for crisp automotive highlights, build Blender objects."""
        objs = []
        split_rad = math.radians(split_angle_deg)
        for key, bm in self.bms.items():
            if len(bm.verts) == 0:
                bm.free()
                continue
            bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
            sharp_edges = []
            for e in bm.edges:
                if len(e.link_faces) == 2:
                    f0, f1 = e.link_faces[0], e.link_faces[1]
                    if (f0.smooth and f1.smooth) and e.calc_face_angle(0.0) > split_rad:
                        sharp_edges.append(e)
                    elif f0.smooth != f1.smooth:
                        sharp_edges.append(e)
            if sharp_edges:
                bmesh.ops.split_edges(bm, edges=sharp_edges)

            me = bpy.data.meshes.new(f"{prefix}_{key}")
            bm.to_mesh(me)
            bm.free()
            me.materials.append(self.materials[key])
            obj = bpy.data.objects.new(f"{prefix}_{key}", me)
            bpy.context.collection.objects.link(obj)
            _ensure_box_uv(obj, uv_scale)
            me.update()
            objs.append(obj)
        return objs


# ==============================================================================
# SCENE BOUNDS DIAGNOSTICS & STUDIO HERO RENDERER
# ==============================================================================

def print_scene_bounds(label: str):
    scene = bpy.context.scene
    min_v = Vector((1e9, 1e9, 1e9))
    max_v = Vector((-1e9, -1e9, -1e9))
    total_verts = 0
    total_polys = 0
    for obj in scene.objects:
        if obj.type != "MESH":
            continue
        total_verts += len(obj.data.vertices)
        total_polys += len(obj.data.polygons)
        for v in obj.data.vertices:
            wc = obj.matrix_world @ v.co
            min_v.x = min(min_v.x, wc.x)
            min_v.y = min(min_v.y, wc.y)
            min_v.z = min(min_v.z, wc.z)
            max_v.x = max(max_v.x, wc.x)
            max_v.y = max(max_v.y, wc.y)
            max_v.z = max(max_v.z, wc.z)
    ext = max_v - min_v
    print(
        f"[BOUNDS] {label}: X=[{min_v.x:.3f}, {max_v.x:.3f}] (W={ext.x:.3f}m), "
        f"Y=[{min_v.y:.3f}, {max_v.y:.3f}] (L={ext.y:.3f}m), "
        f"Z=[{min_v.z:.3f}, {max_v.z:.3f}] (H={ext.z:.3f}m) | "
        f"verts={total_verts}, polys={total_polys}"
    )
    return min_v, max_v


def render_studio_view(out_png: str, cam_dir_unit: Vector, dist_mult: float = 2.45, res=(800, 560)):
    """Render a crisp Film-Reference studio inspection shot (called AFTER GLB export)."""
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
    ext = max_v - min_v
    radius = max(1.0, ext.length * 0.5)

    for obj in list(scene.objects):
        if obj.type in ("LIGHT", "CAMERA"):
            bpy.data.objects.remove(obj, do_unlink=True)

    if scene.world and scene.world.node_tree:
        bg = scene.world.node_tree.nodes.get("Background")
        if bg:
            bg.inputs[0].default_value = (0.11, 0.16, 0.25, 1.0)
            bg.inputs[1].default_value = 0.88

    # Warm golden-hour key light from front-quarter to sculpt gloss bodywork
    sun1_d = bpy.data.lights.new("HeroKeySun", type="SUN")
    sun1_d.energy = 3.8
    sun1_d.color = (1.0, 0.94, 0.85)
    sun1 = bpy.data.objects.new("HeroKeySun", sun1_d)
    sun1.rotation_euler = (math.radians(48), math.radians(-18), math.radians(-140))
    scene.collection.objects.link(sun1)

    # Cool blue-sky rim fill light from opposite rear quarter
    sun2_d = bpy.data.lights.new("HeroRimSun", type="SUN")
    sun2_d.energy = 1.7
    sun2_d.color = (0.68, 0.84, 1.0)
    sun2 = bpy.data.objects.new("HeroRimSun", sun2_d)
    sun2.rotation_euler = (math.radians(60), math.radians(12), math.radians(42))
    scene.collection.objects.link(sun2)

    cam_d = bpy.data.cameras.new("HeroCam")
    cam_d.lens = 48
    cam_d.clip_start = 0.05
    cam_d.clip_end = 500.0
    cam = bpy.data.objects.new("HeroCam", cam_d)
    scene.collection.objects.link(cam)
    scene.camera = cam

    d_vec = cam_dir_unit.normalized()
    cam.location = center + d_vec * (radius * dist_mult)
    cam.rotation_euler = (center - cam.location).to_track_quat("-Z", "Y").to_euler()

    for eng in ("BLENDER_EEVEE_NEXT", "BLENDER_EEVEE", "CYCLES"):
        try:
            scene.render.engine = eng
            break
        except Exception:
            pass
    if scene.render.engine == "CYCLES":
        scene.cycles.samples = 24
        scene.cycles.use_denoising = False

    os.makedirs(os.path.dirname(out_png), exist_ok=True)
    scene.render.resolution_x = res[0]
    scene.render.resolution_y = res[1]
    scene.render.filepath = out_png
    scene.render.image_settings.file_format = "PNG"
    bpy.ops.render.render(write_still=True)


# ==============================================================================
# ASSET 1: NYPD POLICE INTERCEPTOR UTILITY (5.00m L x 1.95m W x 1.72m H)
# ==============================================================================

# Body loft station tables (facing +Y; sleek Ford Explorer PIU silhouette)
# (y, half_w_rocker, half_w_mid, half_w_belt, z_rocker, z_belt, z_crown)
_NYPD_BODY_TABLE = [
    (-2.45, 0.72, 0.78, 0.76, 0.34, 0.96, 0.99),   # rear bumper wrap
    (-2.36, 0.85, 0.90, 0.86, 0.27, 1.03, 1.05),   # rear liftgate base
    (-2.12, 0.895, 0.93, 0.885, 0.25, 1.05, 1.06), # rear quarter rear
    (-1.48, 0.90, 0.935, 0.89, 0.24, 1.05, 1.06),  # rear axle
    (-0.72, 0.90, 0.93, 0.89, 0.24, 1.045, 1.055), # rear door
    (0.08,  0.90, 0.93, 0.89, 0.24, 1.04, 1.05),   # front door mid
    (0.92,  0.90, 0.93, 0.885, 0.24, 1.04, 1.06),  # cowl / A-pillar base
    (1.48,  0.89, 0.93, 0.875, 0.25, 0.995, 1.045),# front axle / fender crown
    (1.98,  0.84, 0.89, 0.825, 0.26, 0.945, 0.995),# front fender taper
    (2.22,  0.76, 0.81, 0.74, 0.28, 0.895, 0.940), # front corner curve
    (2.34,  0.60, 0.65, 0.59, 0.31, 0.835, 0.870), # sleek rounded nose chin
]

NYPD_WHEEL_R = 0.375
NYPD_ARCH_R = 0.422
NYPD_AXLES_Y = (-1.48, 1.48)
NYPD_TRACK_X = 0.805


def nypd_wheel_arch_z(y: float) -> float:
    z_cut = 0.0
    for ya in NYPD_AXLES_Y:
        dy = abs(y - ya)
        if dy < NYPD_ARCH_R:
            z_a = NYPD_WHEEL_R + math.sqrt(max(0.0, NYPD_ARCH_R * NYPD_ARCH_R - dy * dy))
            z_cut = max(z_cut, z_a)
    return z_cut


def nypd_body_half_width(y: float, z: float) -> float:
    hw_r, hw_m, hw_b, z_r, z_b, _ = interp_table(y, _NYPD_BODY_TABLE)
    t = clamp((z - z_r) / max(z_b - z_r, 1e-4), 0.0, 1.0)
    if t < 0.5:
        u = t / 0.5
        hw = lerp(hw_r, hw_m, u * u * (3.0 - 2.0 * u))
    else:
        u = (t - 0.5) / 0.5
        hw = lerp(hw_m, hw_b, u * u * (3.0 - 2.0 * u))
    # Subtle sculpted lower door scallop between wheel wells
    if -1.00 < y < 0.96:
        door_env = smoothstep(-1.00, -0.80, y) * (1.0 - smoothstep(0.76, 0.96, y))
        scallop = math.exp(-((t - 0.28) / 0.16) ** 2)
        hw -= 0.015 * door_env * scallop
    return hw


def _build_nypd_materials():
    mats = {
        "white_paint": make_pbr_material(
            "nypd_white_paint",
            pattern="car_paint",
            base_rgb=(0.95, 0.96, 0.98),
            roughness=0.13,
            metallic=0.10,
            tex_size=256,
        ),
        "royal_blue": make_pbr_material(
            "nypd_royal_blue",
            pattern="car_paint",
            base_rgb=(0.035, 0.21, 0.65),
            roughness=0.14,
            metallic=0.14,
            tex_size=256,
        ),
        "matte_black": make_pbr_material(
            "nypd_matte_black",
            pattern="dark_steel",
            base_rgb=(0.052, 0.058, 0.068),
            roughness=0.40,
            metallic=0.38,
            tex_size=256,
        ),
        "tire_rubber": make_pbr_material(
            "nypd_tire_rubber",
            pattern="dark_steel",
            base_rgb=(0.042, 0.045, 0.050),
            roughness=0.82,
            metallic=0.02,
            tex_size=256,
        ),
        "chrome": make_pbr_material(
            "nypd_chrome",
            pattern="car_paint",
            base_rgb=(0.88, 0.90, 0.94),
            roughness=0.11,
            metallic=0.92,
            tex_size=256,
        ),
        "tinted_glass": make_pbr_material(
            "nypd_tinted_glass",
            pattern="car_paint",
            base_rgb=(0.024, 0.038, 0.058),
            roughness=0.04,
            metallic=0.28,
            tex_size=256,
        ),
        "led_white": make_pbr_material(
            "nypd_led_white",
            pattern="car_paint",
            base_rgb=(0.98, 0.99, 1.0),
            roughness=0.08,
            metallic=0.04,
            emissive_rgb=(0.98, 0.99, 1.0),
            emissive_strength=5.8,
            tex_size=256,
        ),
        "led_red": make_pbr_material(
            "nypd_led_red",
            pattern="car_paint",
            base_rgb=(0.90, 0.05, 0.05),
            roughness=0.08,
            metallic=0.04,
            emissive_rgb=(1.0, 0.07, 0.05),
            emissive_strength=6.2,
            tex_size=256,
        ),
        "led_blue": make_pbr_material(
            "nypd_led_blue",
            pattern="car_paint",
            base_rgb=(0.04, 0.24, 0.98),
            roughness=0.08,
            metallic=0.04,
            emissive_rgb=(0.06, 0.36, 1.0),
            emissive_strength=6.4,
            tex_size=256,
        ),
        "led_amber": make_pbr_material(
            "nypd_led_amber",
            pattern="car_paint",
            base_rgb=(0.98, 0.52, 0.04),
            roughness=0.10,
            metallic=0.04,
            emissive_rgb=(1.0, 0.56, 0.06),
            emissive_strength=4.4,
            tex_size=256,
        ),
        "gold_badge": make_pbr_material(
            "nypd_gold_badge",
            pattern="gold_flame",
            base_rgb=(0.90, 0.70, 0.18),
            roughness=0.18,
            metallic=0.88,
            tex_size=256,
        ),
    }
    # Dial glossy automotive clearcoat micro-normal cleanly so lacquer looks showroom-smooth!
    for k in ("white_paint", "royal_blue", "chrome", "tinted_glass", "led_white", "led_red", "led_blue", "led_amber", "gold_badge"):
        tune_normal_strength(mats[k], 0.08)
    for k in ("matte_black", "tire_rubber"):
        tune_normal_strength(mats[k], 0.32)
    return mats


def _build_nypd_lower_hull(vb: VehicleMeshBuilder):
    """Build sleek compound-curved SUV lower hull with true semicircular wheel wells & sculpted fender flares."""
    ys = [-2.45, -2.37, -2.24, -2.08, -1.94]
    for k in range(13):
        ang = math.pi * (1.0 - k / 12.0)
        ys.append(-1.48 + NYPD_ARCH_R * math.cos(ang))
    ys += [-0.90, -0.45, 0.05, 0.55, 0.94]
    for k in range(13):
        ang = math.pi * (1.0 - k / 12.0)
        ys.append(1.48 + NYPD_ARCH_R * math.cos(ang))
    ys += [1.96, 2.12, 2.24, 2.31, 2.35]
    ys = sorted(set(round(y, 4) for y in ys))

    rings = []
    for y in ys:
        hw_r, hw_m, hw_b, z_r, z_b, z_c = interp_table(y, _NYPD_BODY_TABLE)
        z_arch = nypd_wheel_arch_z(y)
        z_outer_bot = max(z_r, z_arch)
        x_under = 0.54 if z_arch > z_r + 0.01 else hw_r * 0.78

        # Smooth hood power-dome forward of cowl
        hood_env = smoothstep(0.92, 1.18, y) * (1.0 - smoothstep(2.08, 2.32, y))
        dome_h = 0.032 * hood_env

        # Extra smooth shoulder rounding near beltline so hood/fenders look sleek & automotive!
        z_m1 = lerp(z_outer_bot, z_b, 0.28)
        z_m2 = lerp(z_outer_bot, z_b, 0.62)
        z_sh = lerp(z_outer_bot, z_b, 0.90)

        w0 = nypd_body_half_width(y, z_outer_bot)
        w1 = nypd_body_half_width(y, z_m1)
        w2 = nypd_body_half_width(y, z_m2)
        w_sh = nypd_body_half_width(y, z_sh)
        wb = nypd_body_half_width(y, z_b) * 0.965
        w_in = wb * 0.78
        w_dome = wb * 0.42

        ring = [
            Vector((0.0, y, z_r)),
            Vector((x_under, y, z_r)),
            Vector((w0, y, z_outer_bot)),
            Vector((w1, y, z_m1)),
            Vector((w2, y, z_m2)),
            Vector((w_sh, y, z_sh)),
            Vector((wb, y, z_b)),
            Vector((w_in, y, z_c - 0.004)),
            Vector((w_dome, y, z_c + dome_h)),
            Vector((0.0, y, z_c + dome_h + 0.008)),
            Vector((-w_dome, y, z_c + dome_h)),
            Vector((-w_in, y, z_c - 0.004)),
            Vector((-wb, y, z_b)),
            Vector((-w_sh, y, z_sh)),
            Vector((-w2, y, z_m2)),
            Vector((-w1, y, z_m1)),
            Vector((-w0, y, z_outer_bot)),
            Vector((-x_under, y, z_r)),
        ]
        rings.append(ring)

    vb.add_loft("white_paint", rings, closed_ring=True, cap_start=True, cap_end=True, smooth=True)

    # Dark matte-black underbody chassis pan + inner wheelhouse liners + sculpted fender flare arches
    vb.add_box("matte_black", (1.16, 4.28, 0.14), (0.0, -0.05, 0.29), bevel=0.015)
    for ya in NYPD_AXLES_Y:
        for side in (-1.0, 1.0):
            liner_rings = []
            for x_in in (side * 0.56, side * 0.89):
                r = []
                for k in range(13):
                    ang = math.pi * (k / 12.0)
                    wy = ya + NYPD_ARCH_R * 0.99 * math.cos(ang)
                    wz = NYPD_WHEEL_R + NYPD_ARCH_R * 0.99 * math.sin(ang)
                    r.append(Vector((x_in, wy, max(0.24, wz))))
                liner_rings.append(r)
            vb.add_loft("matte_black", liner_rings, closed_ring=False, cap_start=False, cap_end=False, smooth=True)

            flare_rings = []
            n_arch = 16
            for k in range(n_arch + 1):
                ang = math.pi * (k / n_arch)
                ca, sa = math.cos(ang), math.sin(ang)
                y_in = ya + (NYPD_ARCH_R - 0.004) * ca
                z_in = max(0.245, NYPD_WHEEL_R + (NYPD_ARCH_R - 0.004) * sa)
                y_out = ya + (NYPD_ARCH_R + 0.056) * ca
                z_out = max(0.245, NYPD_WHEEL_R + (NYPD_ARCH_R + 0.056) * sa)
                bx_in = nypd_body_half_width(y_in, max(0.25, z_in))
                bx_out = nypd_body_half_width(y_out, max(0.25, z_out))
                x_lip = side * (max(bx_in, bx_out) + 0.020)
                flare_rings.append([
                    Vector((side * (bx_in - 0.032), y_in, z_in)),
                    Vector((x_lip, y_in, z_in)),
                    Vector((x_lip, lerp(y_in, y_out, 0.55), lerp(z_in, z_out, 0.55))),
                    Vector((side * (bx_out - 0.012), y_out, z_out)),
                ])
            vb.add_loft("matte_black", flare_rings, closed_ring=True, cap_start=True, cap_end=True, smooth=True)

    # Lower matte-black SUV rocker skirts, rear diffuser & front chin spoiler
    for side in (-1.0, 1.0):
        vb.add_box("matte_black", (0.072, 2.04, 0.092), (side * 0.895, 0.0, 0.265), bevel=0.018, smooth=True)
    vb.add_box("matte_black", (1.50, 0.22, 0.16), (0.0, -2.38, 0.34), bevel=0.035, smooth=True)
    vb.add_box("matte_black", (1.32, 0.12, 0.026), (0.0, -2.432, 0.562), bevel=0.008)
    # Full-width gloss white rear bumper reaching exact Y = -2.500m
    vb.add_box("white_paint", (1.56, 0.16, 0.22), (0.0, -2.42, 0.48), bevel=0.048, bevel_segs=2, smooth=True)
    vb.add_box("matte_black", (1.40, 0.24, 0.13), (0.0, 2.26, 0.315), bevel=0.03, smooth=True)


def _build_nypd_greenhouse_and_roof(vb: VehicleMeshBuilder):
    """Build sleek raked SUV greenhouse, flush A/D pillars, gloss-black B/C pillars, crowned roof & rear spoiler."""
    # Rear glass slopes forward cleanly from beltline Y=-2.28 (Z=1.03) up to Y=-1.96 (Z=1.52)
    # Windshield slopes smoothly back from cowl Y=+0.95 (Z=1.04) up to header Y=+0.36 (Z=1.545)
    gh_table = [
        (-2.28, 0.815, 0.77, 1.03, 1.06),    # rear liftgate glass base (slopes smoothly forward!)
        (-1.98, 0.840, 0.680, 1.04, 1.530),  # rear liftgate glass top under spoiler
        (-1.20, 0.858, 0.698, 1.04, 1.568),  # rear quarter glass
        (-0.20, 0.862, 0.702, 1.035, 1.576), # mid roof peak
        (0.36,  0.858, 0.692, 1.035, 1.548), # windshield header
        (0.95,  0.845, 0.775, 1.035, 1.068), # windshield cowl base
    ]

    # 1) Recessed continuous dark-tinted cabin glazing core (properly raked both front AND rear!)
    glass_rings = []
    for y, hwb, hwt, zb, zt in gh_table:
        hw_mid = lerp(hwb, hwt, 0.52) + 0.012
        zm = lerp(zb, zt, 0.52)
        ring = [
            Vector((hwb - 0.016, y, zb)),
            Vector((hw_mid - 0.016, y, zm)),
            Vector((hwt - 0.016, y, zt - 0.012)),
            Vector((0.0, y, zt + 0.004)),
            Vector((-(hwt - 0.016), y, zt - 0.012)),
            Vector((-(hw_mid - 0.016), y, zm)),
            Vector((-(hwb - 0.016), y, zb)),
        ]
        glass_rings.append(ring)
    vb.add_loft("tinted_glass", glass_rings, closed_ring=True, cap_start=True, cap_end=True, smooth=True)

    # 2) Sculpted Gloss White Crowned Roof Cap + Cantilevered Rear Roof Spoiler
    roof_ys = [-2.12, -1.96, -1.50, -0.85, -0.20, 0.34, 0.42]
    roof_rings = []
    for y in roof_ys:
        _, hwt, _, zt = interp_table(max(-1.98, min(0.36, y)), gh_table)
        if y < -1.98:
            hwt *= 0.96
            zt -= 0.012
        elif y > 0.36:
            hwt *= 0.97
            zt -= 0.022
        z_bot_r = zt - 0.048
        ring = [
            Vector((hwt + 0.020, y, z_bot_r)),
            Vector((hwt + 0.005, y, zt - 0.004)),
            Vector((hwt * 0.56, y, zt + 0.018)),
            Vector((0.0, y, zt + 0.024)),
            Vector((-hwt * 0.56, y, zt + 0.018)),
            Vector((-(hwt + 0.005), y, zt - 0.004)),
            Vector((-(hwt + 0.020), y, z_bot_r)),
        ]
        roof_rings.append(ring)
    vb.add_loft("white_paint", roof_rings, closed_ring=True, cap_start=True, cap_end=True, smooth=True)

    # High-mount Center Rear Brake Light (CHMSL) embedded flush in rear roof spoiler
    vb.add_box("led_red", (0.44, 0.030, 0.024), (0.0, -2.118, 1.515), bevel=0.005)

    # 3) Seamless Flush Gloss-White A-Pillars & Swept Explorer D-Pillars + Black B/C Pillars!
    for side in (-1.0, 1.0):
        # A-pillar (terminates flush inside roof edge at Z=1.535 — zero protruding horns!)
        a_rings = []
        for t in (0.0, 0.33, 0.66, 1.0):
            py = lerp(0.95, 0.35, t)
            pz = lerp(1.03, 1.528, t)
            px = side * lerp(0.845, 0.692, t)
            a_rings.append([
                Vector((px - side * 0.044, py - 0.042, pz - 0.012)),
                Vector((px + side * 0.012, py - 0.032, pz - 0.012)),
                Vector((px + side * 0.012, py + 0.038, pz + 0.006)),
                Vector((px - side * 0.044, py + 0.032, pz + 0.006)),
            ])
        vb.add_loft("white_paint", a_rings, closed_ring=True, cap_start=True, cap_end=True, smooth=True)

        # Swept white D-pillar framing the sloped rear liftgate cleanly!
        d_rings = []
        for t in (0.0, 0.35, 0.70, 1.0):
            py = lerp(-2.22, -1.98, t)
            pz = lerp(1.03, 1.518, t)
            px = side * lerp(0.842, 0.692, t)
            d_rings.append([
                Vector((px - side * 0.085, py - 0.085, pz)),
                Vector((px + side * 0.012, py - 0.075, pz)),
                Vector((px + side * 0.012, py + 0.115, pz)),
                Vector((px - side * 0.055, py + 0.105, pz)),
            ])
        vb.add_loft("white_paint", d_rings, closed_ring=True, cap_start=True, cap_end=True, smooth=True)

        # Gloss-black B-pillar & C-pillar blackout posts
        for y0, y1, hw_p in ((-0.18, -0.22, 0.052), (-1.14, -1.16, 0.046)):
            p_rings = []
            for t in (0.0, 0.5, 1.0):
                py = lerp(y0, y1, t)
                pz = lerp(1.03, 1.535, t)
                px = side * lerp(0.858, 0.702, t)
                p_rings.append([
                    Vector((px - side * 0.022, py - hw_p, pz)),
                    Vector((px + side * 0.006, py - hw_p, pz)),
                    Vector((px + side * 0.006, py + hw_p, pz)),
                    Vector((px - side * 0.022, py + hw_p, pz)),
                ])
            vb.add_loft("matte_black", p_rings, closed_ring=True, cap_start=True, cap_end=True, smooth=True)

        # Lower beltline rubber window sill molding & low-profile roof rack side rails
        vb.add_tube(
            "matte_black",
            [
                Vector((side * 0.852, 0.90, 1.038)),
                Vector((side * 0.870, 0.20, 1.042)),
                Vector((side * 0.870, -0.85, 1.046)),
                Vector((side * 0.852, -2.02, 1.046)),
            ],
            radius=0.014,
            segments=10,
        )
        vb.add_tube(
            "matte_black",
            [
                Vector((side * 0.620, 0.24, 1.564)),
                Vector((side * 0.630, -0.25, 1.590)),
                Vector((side * 0.625, -1.10, 1.588)),
                Vector((side * 0.605, -1.86, 1.558)),
            ],
            radius=0.015,
            segments=10,
        )
        for ry, rz in ((0.20, 1.552), (-0.75, 1.574), (-1.80, 1.548)):
            vb.add_box("matte_black", (0.030, 0.070, 0.034), (side * 0.620, ry, rz), bevel=0.005)

    # Rear roof shark-fin antenna + dual short tactical VHF police antennas (all <= 1.720m!)
    vb.add_extruded_poly_x(
        "matte_black",
        [(-1.72, 1.555), (-1.48, 1.555), (-1.62, 1.640), (-1.71, 1.632)],
        -0.020,
        0.020,
        bevel=0.006,
        smooth=True,
    )
    for ax, ay in ((-0.26, -1.25), (0.26, -1.25)):
        vb.add_cylinder("matte_black", 0.016, 0.012, 0.024, (ax, ay, 1.588), segments=12)
        vb.add_cylinder("matte_black", 0.005, 0.003, 0.112, (ax, ay, 1.658), segments=10)


def _build_nypd_livery_and_panel_details(vb: VehicleMeshBuilder):
    """Build flush conformal NYPD royal-blue side livery bands, NYPD door shields, mirrors, spotlight & handles."""

    def add_conformal_side_stripe(z0: float, z1: float, y_start: float, y_end: float, mat_key: str, thick=0.006):
        steps = 24
        y_pts = [lerp(y_start, y_end, i / steps) for i in range(steps + 1)]
        segs = []
        cur = []
        for y in y_pts:
            if nypd_wheel_arch_z(y) > z0 - 0.036:
                if len(cur) >= 2:
                    segs.append(cur)
                cur = []
            else:
                cur.append(y)
        if len(cur) >= 2:
            segs.append(cur)

        for seg in segs:
            for side in (-1.0, 1.0):
                rings = []
                for y in seg:
                    hw0 = nypd_body_half_width(y, z0)
                    hwm = nypd_body_half_width(y, 0.5 * (z0 + z1))
                    hw1 = nypd_body_half_width(y, z1)
                    rings.append([
                        Vector((side * (hw0 - 0.010), y, z0)),
                        Vector((side * (hw0 + thick), y, z0 + 0.002)),
                        Vector((side * (hwm + thick), y, 0.5 * (z0 + z1))),
                        Vector((side * (hw1 + thick), y, z1 - 0.002)),
                        Vector((side * (hw1 - 0.010), y, z1)),
                    ])
                vb.add_loft(mat_key, rings, closed_ring=True, cap_start=True, cap_end=True, smooth=True)

    # Iconic authentic NYPD Royal Blue side livery bands
    add_conformal_side_stripe(0.56, 0.715, -2.35, 2.20, "royal_blue", thick=0.006)
    add_conformal_side_stripe(0.815, 0.868, -2.36, 2.18, "royal_blue", thick=0.006)
    add_conformal_side_stripe(0.495, 0.525, -2.34, 2.16, "royal_blue", thick=0.005)

    # Matching Royal Blue rear liftgate bands flush on outer rear tailgate face (Y=-2.452)
    vb.add_box("royal_blue", (1.46, 0.024, 0.145), (0.0, -2.452, 0.638))
    vb.add_box("royal_blue", (1.42, 0.024, 0.050), (0.0, -2.452, 0.842))

    # Sculpted NYPD Door Shield Crest on both front doors (royal-blue shield + gold inner star shield)
    shield_o = [
        (0.0, 0.082), (0.064, 0.068), (0.068, 0.004), (0.045, -0.055),
        (0.0, -0.084), (-0.045, -0.055), (-0.068, 0.004), (-0.064, 0.068),
    ]
    shield_g = [(p[0] * 0.58, p[1] * 0.58) for p in shield_o]
    cy_c, cz_c = 0.36, 0.928
    for side in (-1.0, 1.0):
        hw = nypd_body_half_width(cy_c, cz_c)
        pts_o = [(cy_c + p[0], cz_c + p[1]) for p in shield_o]
        pts_g = [(cy_c + p[0], cz_c + p[1]) for p in shield_g]
        vb.add_extruded_poly_x("royal_blue", pts_o, min(side * (hw - 0.008), side * (hw + 0.009)), max(side * (hw - 0.008), side * (hw + 0.009)), bevel=0.002)
        vb.add_extruded_poly_x("gold_badge", pts_g, min(side * (hw + 0.008), side * (hw + 0.014)), max(side * (hw + 0.008), side * (hw + 0.014)), bevel=0.001)

    # Flush matte-black exterior door handles + aero wing mirrors (outer width exact +-0.975m => 1.950m!)
    for side in (-1.0, 1.0):
        for hy in (-0.04, -0.94):
            hz = 0.945
            hw = nypd_body_half_width(hy, hz)
            vb.add_box("matte_black", (0.038, 0.160, 0.034), (side * (hw + 0.008), hy, hz), bevel=0.009, smooth=True)
        # Sculpted wing mirror stalk + aero cap (exact outer span X = +-0.975m)
        vb.add_box(
            "matte_black",
            (0.082, 0.060, 0.038),
            (side * 0.872, 0.72, 1.075),
            rot_euler=(0.0, side * 0.20, -side * 0.16),
            bevel=0.008,
            smooth=True,
        )
        vb.add_box(
            "matte_black",
            (0.112, 0.090, 0.100),
            (side * 0.914, 0.695, 1.114),
            rot_euler=(0.0, 0.0, -side * 0.12),
            bevel=0.024,
            bevel_segs=2,
            smooth=True,
        )
        vb.add_box(
            "white_paint",
            (0.100, 0.078, 0.038),
            (side * 0.914, 0.702, 1.148),
            rot_euler=(0.0, 0.0, -side * 0.12),
            bevel=0.012,
            smooth=True,
        )

    # Classic NYPD Driver-Side (-X) A-Pillar Unity Police Spotlight (tucked neatly inside X=-0.970!)
    vb.add_tube(
        "chrome",
        [(-0.82, 0.84, 1.08), (-0.885, 0.87, 1.15), (-0.895, 0.89, 1.19)],
        radius=0.010,
        segments=10,
    )
    vb.add_cylinder(
        "matte_black",
        0.064,
        0.044,
        0.090,
        (-0.890, 0.88, 1.215),
        segments=24,
        rot_euler=(math.radians(82), 0.0, math.radians(-8)),
        bevel_rim=0.008,
    )
    vb.add_cylinder(
        "chrome",
        0.066,
        0.066,
        0.016,
        (-0.896, 0.925, 1.221),
        segments=24,
        rot_euler=(math.radians(82), 0.0, math.radians(-8)),
    )
    vb.add_cylinder(
        "led_white",
        0.054,
        0.054,
        0.012,
        (-0.898, 0.931, 1.222),
        segments=24,
        rot_euler=(math.radians(82), 0.0, math.radians(-8)),
    )

    # Front windshield wipers + rear wiper
    for wx in (-0.30, 0.24):
        vb.add_box("matte_black", (0.46, 0.018, 0.014), (wx, 0.89, 1.072), rot_euler=(-0.60, 0.0, 0.07))
    vb.add_box("matte_black", (0.32, 0.016, 0.014), (-0.08, -2.27, 1.062), rot_euler=(0.0, 0.0, 0.05))


def _build_nypd_fascia_lights_and_pushbumper(vb: VehicleMeshBuilder):
    """Build Ford PIU hexagonal grille, flush glowing LED headlights, wrap-around red taillights & Setina push-bumper."""
    # --- FRONT HEXAGONAL GRILLE (flush proud of nose cap Y=2.35, right behind push-bumper!) ---
    vb.add_box("matte_black", (0.88, 0.045, 0.25), (0.0, 2.345, 0.725), bevel=0.014, smooth=True)
    for i in range(4):
        gz = 0.638 + i * 0.056
        gw = 0.80 + 0.04 * (1.0 - abs(i - 1.5) / 2.0)
        vb.add_box("matte_black", (gw, 0.034, 0.020), (0.0, 2.368, gz))
    vb.add_box("chrome", (0.92, 0.026, 0.022), (0.0, 2.368, 0.855))
    vb.add_cylinder("chrome", 0.058, 0.058, 0.014, (0.0, 2.374, 0.735), segments=18, rot_euler=(math.radians(90), 0.0, 0.0))
    vb.add_cylinder("royal_blue", 0.048, 0.048, 0.016, (0.0, 2.380, 0.735), segments=18, rot_euler=(math.radians(90), 0.0, 0.0))

    # Lower bumper air intake + vertical ribs
    vb.add_box("matte_black", (0.94, 0.050, 0.145), (0.0, 2.348, 0.455))
    for k in range(-3, 4):
        vb.add_box("matte_black", (0.016, 0.036, 0.130), (k * 0.13, 2.368, 0.455))

    # --- FLUSH WRAP-AROUND GLOWING LED HEADLIGHT ASSEMBLIES ---
    for side in (-1.0, 1.0):
        # Sleek dark reflector housing cleanly seated on front nose corners
        vb.add_box(
            "matte_black",
            (0.35, 0.11, 0.132),
            (side * 0.60, 2.280, 0.778),
            rot_euler=(0.0, 0.0, -side * 0.34),
            bevel=0.018,
            smooth=True,
        )
        # Dual glowing bright-white LED projector lamps + chrome reflector bezels
        for ox, oy in ((-0.075, 0.036), (0.065, -0.012)):
            px = side * (0.60 + ox)
            py = 2.280 + oy + 0.038
            vb.add_cylinder(
                "chrome",
                0.044,
                0.044,
                0.014,
                (px, py - 0.005, 0.775),
                segments=16,
                rot_euler=(math.radians(90), 0.0, -side * 0.34),
            )
            vb.add_cylinder(
                "led_white",
                0.036,
                0.034,
                0.020,
                (px, py + 0.002, 0.775),
                segments=16,
                rot_euler=(math.radians(90), 0.0, -side * 0.34),
            )
        # Crisp bright-white glowing LED DRL brow strip
        vb.add_box(
            "led_white",
            (0.32, 0.026, 0.022),
            (side * 0.61, 2.318, 0.832),
            rot_euler=(0.0, 0.0, -side * 0.34),
        )
        # Sleek glowing amber side marker neatly recessed into corner
        vb.add_box(
            "led_amber",
            (0.052, 0.088, 0.085),
            (side * 0.745, 2.210, 0.775),
            rot_euler=(0.0, 0.0, -side * 0.60),
        )
        # Lower fog lamp
        vb.add_cylinder(
            "led_white",
            0.034,
            0.032,
            0.020,
            (side * 0.63, 2.325, 0.465),
            segments=16,
            rot_euler=(math.radians(90), 0.0, -side * 0.24),
        )

    # --- HEAVY-DUTY SETINA PB400 FRONT PUSH-BUMPER (exact front tip Y = +2.500m!) ---
    upright_poly = [
        (2.29, 0.30),
        (2.435, 0.32),
        (2.482, 0.48),
        (2.482, 0.78),
        (2.435, 0.92),
        (2.34, 0.94),
        (2.28, 0.82),
        (2.28, 0.42),
    ]
    rubber_pad_poly = [
        (2.465, 0.35),
        (2.498, 0.38),
        (2.500, 0.49),
        (2.500, 0.77),
        (2.478, 0.89),
        (2.445, 0.90),
        (2.455, 0.48),
    ]
    for side in (-1.0, 1.0):
        ux = side * 0.380
        vb.add_extruded_poly_x("matte_black", upright_poly, ux - 0.033, ux + 0.033, bevel=0.008)
        vb.add_extruded_poly_x("tire_rubber", rubber_pad_poly, ux - 0.026, ux + 0.026, bevel=0.006)
        # Curved wrap-around steel headlight-guard wings hugging front fascia
        wing = [
            Vector((side * 0.38, 2.43, 0.835)),
            Vector((side * 0.63, 2.405, 0.835)),
            Vector((side * 0.80, 2.30, 0.825)),
            Vector((side * 0.855, 2.13, 0.805)),
            Vector((side * 0.845, 2.11, 0.650)),
            Vector((side * 0.79, 2.28, 0.625)),
            Vector((side * 0.61, 2.395, 0.605)),
            Vector((side * 0.38, 2.43, 0.605)),
        ]
        vb.add_tube("matte_black", wing, radius=0.019, segments=12)

    vb.add_box("matte_black", (0.76, 0.064, 0.060), (0.0, 2.434, 0.832), bevel=0.014, smooth=True)
    vb.add_box("matte_black", (0.76, 0.064, 0.060), (0.0, 2.446, 0.565), bevel=0.014, smooth=True)
    vb.add_box("matte_black", (0.74, 0.048, 0.044), (0.0, 2.422, 0.385), bevel=0.010, smooth=True)
    vb.add_box("chrome", (0.70, 0.085, 0.135), (0.0, 2.382, 0.335), rot_euler=(-0.38, 0.0, 0.0), bevel=0.010)

    # Integrated Red & Blue Push-Bumper LED Strobe Pods
    vb.add_box("led_red", (0.14, 0.028, 0.032), (-0.17, 2.460, 0.832), bevel=0.005)
    vb.add_box("led_blue", (0.14, 0.028, 0.032), (0.17, 2.460, 0.832), bevel=0.005)

    # --- REAR LIFTGATE, BOLD WRAP-AROUND GLOWING TAILLIGHTS & DUAL CHROME EXHAUSTS ---
    for side in (-1.0, 1.0):
        # Prominent wrap-around smoked taillight housing sitting cleanly on rear corners (Y=-2.45!)
        vb.add_box(
            "matte_black",
            (0.30, 0.14, 0.21),
            (side * 0.66, -2.41, 0.905),
            rot_euler=(0.0, 0.0, side * 0.22),
            bevel=0.016,
            smooth=True,
        )
        # Bold glowing crimson LED taillight face (rear-facing) + wrap-around side wing!
        vb.add_box(
            "led_red",
            (0.26, 0.032, 0.165),
            (side * 0.66, -2.468, 0.905),
            rot_euler=(0.0, 0.0, side * 0.18),
        )
        vb.add_box(
            "led_red",
            (0.048, 0.18, 0.160),
            (side * 0.855, -2.30, 0.915),
            rot_euler=(0.0, 0.0, side * 0.18),
        )
        # Crisp white LED reverse strip tucked inside rear lamp
        vb.add_box(
            "led_white",
            (0.13, 0.022, 0.034),
            (side * 0.61, -2.482, 0.870),
            rot_euler=(0.0, 0.0, side * 0.18),
        )
        # Lower rear bumper red reflector & stainless exhaust tip
        vb.add_box("led_red", (0.20, 0.020, 0.026), (side * 0.58, -2.494, 0.455))
        vb.add_cylinder("chrome", 0.042, 0.042, 0.14, (side * 0.52, -2.42, 0.305), segments=24, rot_euler=(math.radians(90), 0.0, 0.0))
        vb.add_cylinder("matte_black", 0.033, 0.033, 0.04, (side * 0.52, -2.480, 0.305), segments=24, rot_euler=(math.radians(90), 0.0, 0.0))

    # Rear chrome tailgate handle bar + official NYC gold/blue license plate (flush proud of Y=-2.45!)
    vb.add_box("chrome", (0.58, 0.026, 0.032), (0.0, -2.456, 0.900))
    vb.add_box("matte_black", (0.34, 0.022, 0.175), (0.0, -2.456, 0.750))
    vb.add_box("gold_badge", (0.30, 0.014, 0.140), (0.0, -2.466, 0.750))
    vb.add_box("royal_blue", (0.28, 0.010, 0.028), (0.0, -2.472, 0.796))

    # Rear window LED traffic advisor bar
    for k in range(-3, 4):
        mk = "led_amber" if abs(k) <= 1 else ("led_red" if k < 0 else "led_blue")
        vb.add_box(mk, (0.088, 0.020, 0.028), (k * 0.110, -2.01, 1.438))


def _build_nypd_lightbar(vb: VehicleMeshBuilder):
    """Build iconic Federal Signal Valor V-profile glowing RED-WHITE-BLUE LED roof lightbar (exact top Z=1.720m!)."""
    for side in (-1.0, 1.0):
        vb.add_box("matte_black", (0.092, 0.175, 0.056), (side * 0.52, -0.06, 1.590), bevel=0.008)
        vb.add_box("chrome", (0.038, 0.135, 0.020), (side * 0.57, -0.06, 1.570), bevel=0.003)

    pods = [
        (-0.50, -0.085,  0.18, 0.155, "led_red"),
        (-0.34, -0.048,  0.14, 0.155, "led_red"),
        (-0.18, -0.018,  0.10, 0.155, "led_red"),
        (0.00,  -0.005,  0.00, 0.185, "led_white"),
        (0.18,  -0.018, -0.10, 0.155, "led_blue"),
        (0.34,  -0.048, -0.14, 0.155, "led_blue"),
        (0.50,  -0.085, -0.18, 0.155, "led_blue"),
    ]
    for px, py, yaw, pw, mkey in pods:
        vb.add_box("matte_black", (pw + 0.015, 0.245, 0.022), (px, py, 1.620), rot_euler=(0.0, 0.0, yaw))
        vb.add_box(mkey, (pw - 0.014, 0.224, 0.068), (px, py, 1.666), rot_euler=(0.0, 0.0, yaw), bevel=0.010, smooth=True)
        vb.add_box("matte_black", (pw + 0.012, 0.212, 0.022), (px, py, 1.709), rot_euler=(0.0, 0.0, yaw))

    for dx, dy in ((-0.42, -0.066), (-0.26, -0.032), (-0.095, -0.010), (0.095, -0.010), (0.26, -0.032), (0.42, -0.066)):
        vb.add_box("matte_black", (0.018, 0.238, 0.092), (dx, dy, 1.666))

    for side in (-1.0, 1.0):
        vb.add_box("matte_black", (0.046, 0.240, 0.096), (side * 0.592, -0.102, 1.666), rot_euler=(0.0, 0.0, -side * 0.18), bevel=0.012, smooth=True)
        vb.add_box("led_white", (0.018, 0.112, 0.044), (side * 0.614, -0.105, 1.666), rot_euler=(0.0, 0.0, -side * 0.18))


def _build_nypd_pursuit_wheels(vb: VehicleMeshBuilder):
    """Build 4 detailed 32-segment black-rimmed NYPD pursuit tires with authentic chrome dog-dish center caps & brake discs."""
    R = NYPD_WHEEL_R  # 0.375m -> Z bottom exact 0.000m
    R_rim = 0.238
    hw = 0.128

    # Ultra-clean 32-segment athletic tire profile (smooth shoulders -> silky shading & lean verts!)
    tire_profile = [
        (-hw,          R_rim - 0.006),
        (-hw - 0.005,  R - 0.060),
        (-hw + 0.018,  R - 0.012),
        (-hw + 0.042,  R),
        (0.0,          R - 0.005),
        (hw - 0.042,   R),
        (hw - 0.018,   R - 0.012),
        (hw + 0.005,   R - 0.060),
        (hw,           R_rim - 0.006),
    ]

    # Sculpted satin-black heavy-duty steel pursuit wheel dish (32-seg)
    rim_profile = [
        (-hw + 0.020, 0.001),
        (-hw + 0.020, R_rim - 0.006),
        (hw - 0.005,  R_rim + 0.003),
        (hw - 0.010,  R_rim - 0.022),
        (hw - 0.042,  R_rim - 0.048),
        (hw - 0.024,  0.115),
        (hw - 0.014,  0.001),
    ]

    # Iconic bright chrome NYPD pursuit center dog-dish hubcap (32-seg)
    cap_profile = [
        (hw - 0.018, 0.098),
        (hw + 0.006, 0.090),
        (hw + 0.016, 0.064),
        (hw + 0.018, 0.001),
    ]

    for ya in NYPD_AXLES_Y:
        vb.add_cylinder("matte_black", 0.034, 0.034, NYPD_TRACK_X * 1.9, (0.0, ya, R), segments=12, rot_euler=(0.0, math.radians(90), 0.0))
        for side in (-1.0, 1.0):
            cx = side * NYPD_TRACK_X
            tp = [(side * x, r) for x, r in tire_profile]
            rp = [(side * x, r) for x, r in rim_profile]
            cp = [(side * x, r) for x, r in cap_profile]
            if side < 0:
                tp = list(reversed(tp))
                rp = list(reversed(rp))
                cp = list(reversed(cp))

            vb.add_lathe_x("tire_rubber", tp, (cx, ya, R), segments=32, smooth=True)
            vb.add_lathe_x("matte_black", rp, (cx, ya, R), segments=32, smooth=True)
            vb.add_lathe_x("chrome", cp, (cx, ya, R), segments=32, smooth=True)

            # 8 recessed steel rim vent dimples + 5 lug bolts (clean lean octagons!)
            for k in range(8):
                ang = (2.0 * math.pi * k) / 8.0
                vy = ya + 0.162 * math.cos(ang)
                vz = R + 0.162 * math.sin(ang)
                vb.add_cylinder("tire_rubber", 0.018, 0.018, 0.010, (cx + side * (hw - 0.036), vy, vz), segments=8, rot_euler=(0.0, math.radians(90), 0.0))
            for k in range(5):
                ang = (2.0 * math.pi * k) / 5.0
                vy = ya + 0.066 * math.cos(ang)
                vz = R + 0.066 * math.sin(ang)
                vb.add_cylinder("matte_black", 0.008, 0.008, 0.010, (cx + side * (hw + 0.015), vy, vz), segments=6, rot_euler=(0.0, math.radians(90), 0.0))
            # Metallic brake rotor disc tucked behind rim
            vb.add_cylinder("chrome", 0.168, 0.168, 0.016, (cx + side * (hw - 0.075), ya, R), segments=20, rot_euler=(0.0, math.radians(90), 0.0))


def build_nypd_cruiser():
    clear_scene()
    mats = _build_nypd_materials()
    vb = VehicleMeshBuilder(mats)

    _build_nypd_lower_hull(vb)
    _build_nypd_greenhouse_and_roof(vb)
    _build_nypd_livery_and_panel_details(vb)
    _build_nypd_fascia_lights_and_pushbumper(vb)
    _build_nypd_lightbar(vb)
    _build_nypd_pursuit_wheels(vb)

    vb.finalize_all("NYPD_Cruiser", uv_scale=0.85, split_angle_deg=42.0)
    print_scene_bounds("NYPD Cruiser")

    join_by_material_or_export(NYPD_GLB, render_png=NYPD_PNG)

    # Full-frame Film-Reference FRONT 3/4 hero render (entire push-bumper to rear spoiler visible!)
    render_studio_view(NYPD_PNG, Vector((1.22, 1.56, 0.44)), dist_mult=2.45, res=(800, 560))

    scratch_dir = os.environ.get("VEHICLE_SCRATCH_DIR", "")
    if scratch_dir:
        render_studio_view(os.path.join(scratch_dir, "nypd_rear34.png"), Vector((-1.25, -1.55, 0.46)), dist_mult=2.45, res=(640, 448))
        render_studio_view(os.path.join(scratch_dir, "nypd_side.png"), Vector((1.0, 0.02, 0.12)), dist_mult=2.35, res=(640, 400))


# ==============================================================================
# ASSET 2: MANHATTAN URBAN BOX DELIVERY TRUCK (7.80m L x 2.45m W x 3.45m H)
# ==============================================================================

TRUCK_WHEEL_R = 0.460
TRUCK_FRONT_AXLE_Y = 2.66
TRUCK_REAR_AXLE_Y = -1.72
TRUCK_FRONT_ARCH_R = 0.515


def _build_truck_materials():
    mats = {
        "cab_white": make_pbr_material(
            "truck_cab_white",
            pattern="car_paint",
            base_rgb=(0.93, 0.94, 0.96),
            roughness=0.16,
            metallic=0.08,
            tex_size=256,
        ),
        # Smooth brushed satin aluminum (clean metallic catches on our REAL 3D corrugation ribs — ZERO moire!)
        "alu_box": make_pbr_material(
            "truck_corrugated_alu",
            pattern="car_paint",
            base_rgb=(0.79, 0.82, 0.85),
            roughness=0.25,
            metallic=0.76,
            tex_size=256,
        ),
        "navy_trim": make_pbr_material(
            "truck_navy_trim",
            pattern="car_paint",
            base_rgb=(0.06, 0.16, 0.38),
            roughness=0.20,
            metallic=0.14,
            tex_size=256,
        ),
        "rollup_slat": make_pbr_material(
            "truck_rollup_slat",
            pattern="car_paint",
            base_rgb=(0.84, 0.86, 0.88),
            roughness=0.30,
            metallic=0.20,
            tex_size=256,
        ),
        "dark_steel": make_pbr_material(
            "truck_dark_steel",
            pattern="dark_steel",
            base_rgb=(0.075, 0.082, 0.092),
            roughness=0.44,
            metallic=0.48,
            tex_size=256,
        ),
        "tire_rubber": make_pbr_material(
            "truck_tire_rubber",
            pattern="dark_steel",
            base_rgb=(0.042, 0.045, 0.050),
            roughness=0.82,
            metallic=0.02,
            tex_size=256,
        ),
        "chrome": make_pbr_material(
            "truck_chrome",
            pattern="car_paint",
            base_rgb=(0.88, 0.90, 0.94),
            roughness=0.12,
            metallic=0.92,
            tex_size=256,
        ),
        "cab_glass": make_pbr_material(
            "truck_cab_glass",
            pattern="car_paint",
            base_rgb=(0.026, 0.042, 0.062),
            roughness=0.04,
            metallic=0.26,
            tex_size=256,
        ),
        "led_white": make_pbr_material(
            "truck_led_white",
            pattern="car_paint",
            base_rgb=(0.98, 0.97, 0.92),
            roughness=0.08,
            metallic=0.04,
            emissive_rgb=(1.0, 0.97, 0.88),
            emissive_strength=5.2,
            tex_size=256,
        ),
        "led_amber": make_pbr_material(
            "truck_led_amber",
            pattern="car_paint",
            base_rgb=(0.98, 0.56, 0.04),
            roughness=0.10,
            metallic=0.04,
            emissive_rgb=(1.0, 0.58, 0.05),
            emissive_strength=4.5,
            tex_size=256,
        ),
        "led_red": make_pbr_material(
            "truck_led_red",
            pattern="car_paint",
            base_rgb=(0.90, 0.05, 0.05),
            roughness=0.10,
            metallic=0.04,
            emissive_rgb=(1.0, 0.07, 0.05),
            emissive_strength=4.8,
            tex_size=256,
        ),
    }
    for k in ("cab_white", "alu_box", "navy_trim", "rollup_slat", "chrome", "cab_glass", "led_white", "led_amber", "led_red"):
        tune_normal_strength(mats[k], 0.10)
    for k in ("dark_steel", "tire_rubber"):
        tune_normal_strength(mats[k], 0.34)
    return mats


def _build_truck_cab_over(vb: VehicleMeshBuilder):
    """Build sculpted beveled cab-over chassis with flush windshield, drop-down door glass, West-Coast chrome mirrors & slatted chrome grille."""
    def cab_profile_at_z(z: float):
        y_back = 1.84 + 0.04 * smoothstep(2.45, 2.66, z)
        if z < 1.52:
            t = smoothstep(0.66, 1.52, z)
            y_front = lerp(3.81, 3.845, math.sin(t * math.pi * 0.65))
            hw = lerp(1.060, 1.075, t)
        else:
            t = (z - 1.52) / max(2.66 - 1.52, 1e-4)
            # Clean linear raked windshield plane from Z=1.52..2.48 then rounded roof brow
            y_front = 3.845 - 0.28 * t - 0.06 * smoothstep(2.42, 2.66, z)
            hw = 1.075 - 0.055 * t - 0.040 * smoothstep(2.42, 2.66, z)
        return y_front, y_back, hw

    # Upper cab loft (Z = 1.00..2.67) with crisp rounded vertical A-pillar corners
    upper_zs = [1.00, 1.24, 1.50, 1.75, 2.12, 2.46, 2.58, 2.65, 2.67]
    upper_rings = []
    for z in upper_zs:
        yf, yb, hw = cab_profile_at_z(z)
        rc = 0.15 if z < 2.55 else 0.18
        rb = 0.06
        if z >= 2.66:
            hw *= 0.88
            yf -= 0.07
            yb += 0.05
        ring = []
        for k in range(5):
            ang = k * (math.pi * 0.5 / 4.0)
            ring.append(Vector((hw - rc + rc * math.cos(ang), yf - rc + rc * math.sin(ang), z)))
        for k in range(5):
            ang = math.pi * 0.5 + k * (math.pi * 0.5 / 4.0)
            ring.append(Vector((-hw + rc + rc * math.cos(ang), yf - rc + rc * math.sin(ang), z)))
        for k in range(3):
            ang = math.pi + k * (math.pi * 0.5 / 2.0)
            ring.append(Vector((-hw + rb + rb * math.cos(ang), yb + rb + rb * math.sin(ang), z)))
        for k in range(3):
            ang = 1.5 * math.pi + k * (math.pi * 0.5 / 2.0)
            ring.append(Vector((hw - rb + rb * math.cos(ang), yb + rb + rb * math.sin(ang), z)))
        upper_rings.append(ring)

    vb.add_loft("cab_white", upper_rings, closed_ring=True, cap_start=True, cap_end=True, smooth=True)

    # Lower cab front skirt, rear cab skirt & recessed wheelhouse backing
    vb.add_box("cab_white", (2.10, 0.65, 0.39), (0.0, 3.50, 0.855), bevel=0.07, bevel_segs=2, smooth=True)
    vb.add_box("cab_white", (2.11, 0.34, 0.39), (0.0, 2.01, 0.855), bevel=0.035, smooth=True)
    vb.add_box("dark_steel", (1.42, 1.88, 0.36), (0.0, 2.80, 0.84), bevel=0.02)

    # Front semicircular fender flare moldings + recessed aluminum boarding steps
    for side in (-1.0, 1.0):
        flare_rings = []
        n_a = 16
        for k in range(n_a + 1):
            ang = math.pi * (k / n_a)
            ca, sa = math.cos(ang), math.sin(ang)
            y_in = TRUCK_FRONT_AXLE_Y + (TRUCK_FRONT_ARCH_R - 0.005) * ca
            z_in = max(0.66, TRUCK_WHEEL_R + (TRUCK_FRONT_ARCH_R - 0.005) * sa)
            y_out = TRUCK_FRONT_AXLE_Y + (TRUCK_FRONT_ARCH_R + 0.072) * ca
            z_out = max(0.66, TRUCK_WHEEL_R + (TRUCK_FRONT_ARCH_R + 0.072) * sa)
            flare_rings.append([
                Vector((side * 1.00, y_in, z_in)),
                Vector((side * 1.105, y_in, z_in)),
                Vector((side * 1.105, lerp(y_in, y_out, 0.55), lerp(z_in, z_out, 0.55))),
                Vector((side * 1.055, y_out, z_out)),
            ])
        vb.add_loft("dark_steel", flare_rings, closed_ring=True, cap_start=True, cap_end=True, smooth=True)
        vb.add_box("dark_steel", (0.14, 0.38, 0.08), (side * 1.01, 2.04, 0.64), bevel=0.010)
        vb.add_box("chrome", (0.12, 0.34, 0.024), (side * 1.04, 2.04, 0.675), bevel=0.004)

    # --- AERODYNAMIC ROOF WIND FAIRING + FLUSH CONFORMAL NAVY ACCENT BAND ---
    fair_rings = []
    stripe_rings = []
    for k in range(10):
        t = k / 9.0
        y = lerp(3.26, 1.70, t)
        z_top = 2.66 + 0.74 * (math.sin(t * math.pi * 0.5) ** 0.85)
        hw_b = lerp(0.92, 1.07, smoothstep(0.0, 0.8, t))
        hw_t = lerp(0.84, 1.01, smoothstep(0.0, 0.85, t))
        z_b = 2.65
        fair_rings.append([
            Vector((hw_b, y, z_b)),
            Vector((hw_t, y, lerp(z_b, z_top, 0.72))),
            Vector((hw_t * 0.72, y, z_top - 0.014)),
            Vector((0.0, y, z_top)),
            Vector((-hw_t * 0.72, y, z_top - 0.014)),
            Vector((-hw_t, y, lerp(z_b, z_top, 0.72))),
            Vector((-hw_b, y, z_b)),
        ])
        # Conformal navy accent stripe strictly tucked inside fairing crown (0.28 <= t <= 0.56, zero ears!)
        if 0.25 <= t <= 0.58:
            sw = hw_t * 0.70
            stripe_rings.append([
                Vector((sw, y, z_top - 0.022)),
                Vector((sw, y + 0.008, z_top + 0.006)),
                Vector((0.0, y + 0.010, z_top + 0.014)),
                Vector((-sw, y + 0.008, z_top + 0.006)),
                Vector((-sw, y, z_top - 0.022)),
            ])
    vb.add_loft("cab_white", fair_rings, closed_ring=True, cap_start=True, cap_end=True, smooth=True)
    vb.add_loft("navy_trim", stripe_rings, closed_ring=True, cap_start=True, cap_end=True, smooth=True)

    # --- RAZOR-CRISP FLUSH PANORAMIC WINDSHIELD (exact cab front plane!) ---
    # Front slope from Z=1.56..2.46 is linear: yf(z) = 3.845 - 0.28 * (z - 1.52) / 1.14
    def build_flush_front_panel(mat_k: str, z0: float, z1: float, x_inset: float, y_out: float, y_depth: float):
        rings = []
        for t in (0.0, 0.5, 1.0):
            z = lerp(z0, z1, t)
            yf, _, hw = cab_profile_at_z(z)
            wx = hw - x_inset
            # Gentle rounded corner profile along top/bottom edge
            front_pts = [
                Vector((-wx, yf + y_out - 0.012, z)),
                Vector((-wx * 0.78, yf + y_out, z)),
                Vector((0.0, yf + y_out + 0.006, z)),
                Vector((wx * 0.78, yf + y_out, z)),
                Vector((wx, yf + y_out - 0.012, z)),
            ]
            back_pts = [Vector((p.x, p.y - y_depth, p.z)) for p in reversed(front_pts)]
            rings.append(front_pts + back_pts)
        vb.add_loft(mat_k, rings, closed_ring=True, cap_start=True, cap_end=True, smooth=False)

    # Black rubber panoramic windshield molding + glossy dark laminated windshield glass
    build_flush_front_panel("tire_rubber", 1.56, 2.44, x_inset=0.165, y_out=0.014, y_depth=0.065)
    build_flush_front_panel("cab_glass",   1.60, 2.40, x_inset=0.205, y_out=0.022, y_depth=0.040)

    # Twin heavy pantograph commercial windshield wipers
    for wx in (-0.38, 0.38):
        vb.add_box("dark_steel", (0.52, 0.022, 0.020), (wx, 3.845, 1.63), rot_euler=(-0.24, 0.0, 0.07))
        vb.add_cylinder("dark_steel", 0.016, 0.016, 0.028, (wx - 0.22, 3.855, 1.57), segments=12, rot_euler=(math.radians(90), 0.0, 0.0))

    # --- FLUSH SIDE CAB DOOR WINDOWS + DROP-DOWN PEDESTRIAN VISIBILITY QUARTER-GLASS ---
    for side in (-1.0, 1.0):
        # Rubber surround & glass seated flush on cab flank (only 12mm proud — crisp & realistic!)
        win_outer = [(2.16, 1.58), (2.88, 1.58), (3.04, 1.36), (3.36, 1.36), (3.28, 2.34), (2.16, 2.34)]
        win_glass = [(2.20, 1.62), (2.86, 1.62), (3.03, 1.40), (3.32, 1.40), (3.25, 2.30), (2.20, 2.30)]
        x_in = side * 0.98
        x_gask = side * 1.058
        x_gl = side * 1.066
        vb.add_extruded_poly_x("tire_rubber", win_outer, min(x_in, x_gask), max(x_in, x_gask), bevel=0.005)
        vb.add_extruded_poly_x("cab_glass",   win_glass, min(x_in, x_gl),   max(x_in, x_gl),   bevel=0.003)
        # Vertical mullion divider bar strictly inside glass height (Z=1.59..2.31 — zero poking!)
        vb.add_box("dark_steel", (0.022, 0.028, 0.72), (side * 1.062, 2.94, 1.95))

        # Door pull handle + vertical chrome boarding grab handle + commercial navy door stripe
        vb.add_box("dark_steel", (0.036, 0.042, 0.160), (side * 1.080, 2.24, 1.44))
        vb.add_tube(
            "chrome",
            [(side * 1.05, 1.94, 1.24), (side * 1.11, 1.94, 1.27), (side * 1.11, 1.94, 1.84), (side * 1.05, 1.94, 1.87)],
            radius=0.014,
            segments=8,
        )
        vb.add_box("navy_trim", (0.018, 1.26, 0.115), (side * 1.074, 2.66, 1.22))

        # --- WEST-COAST CHROME COMMERCIAL SIDE MIRRORS (outer face exact X = +-1.225m!) ---
        vb.add_tube(
            "chrome",
            [Vector((side * 1.02, 3.34, 2.24)), Vector((side * 1.150, 3.38, 2.24)), Vector((side * 1.150, 3.38, 1.58)), Vector((side * 1.05, 3.34, 1.58))],
            radius=0.013,
            segments=8,
        )
        vb.add_tube("chrome", [Vector((side * 1.03, 3.52, 1.62)), Vector((side * 1.150, 3.38, 1.82))], radius=0.010, segments=8)
        vb.add_box("chrome", (0.062, 0.145, 0.42), (side * 1.152, 3.37, 1.97), rot_euler=(0.0, 0.0, side * 0.06), bevel=0.010, smooth=True)
        vb.add_box("cab_glass", (0.050, 0.020, 0.38), (side * 1.152, 3.30, 1.97), rot_euler=(0.0, 0.0, side * 0.06))
        vb.add_cylinder("dark_steel", 0.082, 0.078, 0.036, (side * 1.148, 3.37, 1.63), segments=24, rot_euler=(math.radians(90), 0.0, side * 0.08))
        vb.add_cylinder("cab_glass", 0.070, 0.070, 0.012, (side * 1.148, 3.35, 1.63), segments=24, rot_euler=(math.radians(90), 0.0, side * 0.08))

    # --- BOLD 4-BAR CHROME SLATTED GRILLE, STACKED HEADLIGHTS & HEAVY FRONT STEEL BUMPER ---
    vb.add_box("dark_steel", (1.44, 0.075, 0.42), (0.0, 3.820, 1.24))
    vb.add_box("chrome", (1.50, 0.038, 0.034), (0.0, 3.850, 1.445))
    vb.add_box("chrome", (1.50, 0.038, 0.034), (0.0, 3.850, 1.035))
    for side in (-1.0, 1.0):
        vb.add_box("chrome", (0.036, 0.038, 0.43), (side * 0.735, 3.850, 1.24))
    for i in range(4):
        vb.add_box("chrome", (1.42, 0.044, 0.034), (0.0, 3.856, 1.11 + i * 0.086))
    vb.add_box("chrome", (0.28, 0.032, 0.092), (0.0, 3.870, 1.28))
    vb.add_box("navy_trim", (0.22, 0.020, 0.060), (0.0, 3.880, 1.28))

    # Prominent Commercial Stacked Glowing Headlights + Corner Amber Turn Signals (flush proud on cab corners!)
    for side in (-1.0, 1.0):
        vb.add_box("dark_steel", (0.27, 0.11, 0.34), (side * 0.875, 3.800, 1.15), rot_euler=(0.0, 0.0, -side * 0.20), bevel=0.016, smooth=True)
        vb.add_box("led_white",  (0.21, 0.038, 0.145), (side * 0.880, 3.848, 1.08), rot_euler=(0.0, 0.0, -side * 0.20))
        vb.add_box("led_amber",  (0.21, 0.044, 0.105), (side * 0.880, 3.844, 1.245), rot_euler=(0.0, 0.0, -side * 0.20))
        vb.add_box("led_amber",  (0.028, 0.105, 0.050), (side * 1.072, 3.55, 1.06))

    # Heavy Wrap-Around Dark Steel Front Bumper (exact tip Y = +3.900m!)
    vb.add_box("dark_steel", (2.12, 0.16, 0.28), (0.0, 3.82, 0.68), bevel=0.030, bevel_segs=2, smooth=True)
    vb.add_box("chrome", (1.66, 0.040, 0.060), (0.0, 3.880, 0.72))
    vb.add_box("dark_steel", (1.94, 0.12, 0.105), (0.0, 3.76, 0.52))
    vb.add_box("cab_white", (0.32, 0.020, 0.155), (0.0, 3.890, 0.65))
    for side in (-1.0, 1.0):
        vb.add_box("led_white", (0.14, 0.026, 0.066), (side * 0.77, 3.884, 0.66))
        vb.add_cylinder("dark_steel", 0.030, 0.030, 0.075, (side * 0.44, 3.86, 0.56), segments=12, rot_euler=(math.radians(90), 0.0, 0.0))

    # Vertical engine air-intake snorkel stack in cab-to-box mechanical gap
    vb.add_box("dark_steel", (0.24, 0.12, 1.48), (-0.75, 1.77, 1.72), bevel=0.022, smooth=True)
    vb.add_box("dark_steel", (0.34, 0.14, 0.20), (-0.71, 1.77, 2.48), bevel=0.020, smooth=True)


def _build_truck_corrugated_cargo_box(vb: VehicleMeshBuilder):
    """Build brushed corrugated aluminum cargo box (5.44m L x 2.45m W, Z=1.02..3.45m) with lean 3D ribs, riveted corner extrusions & roll-up door."""
    y_rear = -3.76
    y_front = 1.68
    y_mid = 0.5 * (y_rear + y_front)
    box_len = y_front - y_rear
    hw = 1.225  # exact 2.450m width
    z_bot = 1.02
    z_top = 3.45  # exact 3.450m height
    box_h = z_top - z_bot

    # 1) Brushed aluminum cargo box core + crowned roof & transverse aluminum roof bows
    vb.add_box("alu_box", (2.404, box_len - 0.04, box_h - 0.04), (0.0, y_mid, z_bot + (box_h - 0.04) * 0.5 + 0.01), bevel=0.020)
    vb.add_box("alu_box", (2.28, box_len - 0.12, 0.032), (0.0, y_mid, 3.428), bevel=0.010)
    for i in range(7):
        by = lerp(y_rear + 0.35, y_front - 0.35, i / 6.0)
        vb.add_box("alu_box", (2.34, 0.052, 0.022), (0.0, by, 3.438))

    # 2) REAL 3D CORRUGATED ALUMINUM VERTICAL TRAPEZOIDAL RIBS (30 per side — ultra-lean 8 verts each!)
    n_ribs = 30
    rib_y0 = y_rear + 0.24
    rib_y1 = y_front - 0.24
    for side in (-1.0, 1.0):
        for i in range(n_ribs):
            ry = lerp(rib_y0, rib_y1, i / (n_ribs - 1))
            vb.add_trapezoid_rib_x(
                "alu_box",
                side=side,
                x_base=1.200,
                proj=0.022,
                y_center=ry,
                w_base=0.088,
                w_top=0.048,
                z0=z_bot + 0.17,
                z1=z_top - 0.16,
            )

    # 3) Heavy Extruded Radius Corner Posts, Rivets, Rub Rails & Manhattan Logistics Navy Trim Band!
    for sx in (-1.0, 1.0):
        for sy_pos in (y_rear + 0.045, y_front - 0.045):
            vb.add_cylinder(
                "chrome",
                0.088,
                0.088,
                box_h - 0.14,
                (sx * (hw - 0.088), sy_pos, z_bot + box_h * 0.5),
                segments=24,
                bevel_rim=0.010,
            )
            # Crisp extruded corner rivet rows
            for rz in (1.28, 1.65, 2.02, 2.39, 2.76, 3.13):
                vb.add_box("dark_steel", (0.014, 0.020, 0.020), (sx * (hw - 0.006), sy_pos + (0.055 if sy_pos < 0 else -0.055), rz))

    for side in (-1.0, 1.0):
        vb.add_box("chrome", (0.068, box_len - 0.04, 0.155), (side * (hw - 0.034), y_mid, z_bot + 0.082))
        vb.add_box("chrome", (0.064, box_len - 0.04, 0.135), (side * (hw - 0.032), y_mid, z_top - 0.072))
        # Commercial dark-navy side logistics band framed by twin chrome rub rails
        vb.add_box("navy_trim", (0.036, box_len - 0.24, 0.23), (side * (hw - 0.014), y_mid, 1.94))
        vb.add_box("chrome", (0.042, box_len - 0.22, 0.038), (side * (hw - 0.013), y_mid, 1.805))
        vb.add_box("chrome", (0.042, box_len - 0.22, 0.038), (side * (hw - 0.013), y_mid, 2.075))

        vb.add_box("led_amber", (0.022, 0.095, 0.040), (side * (hw - 0.002), y_front - 0.24, z_bot + 0.082))
        vb.add_box("led_amber", (0.022, 0.095, 0.040), (side * (hw - 0.002), y_mid, z_bot + 0.082))
        vb.add_box("led_red",   (0.022, 0.095, 0.040), (side * (hw - 0.002), y_rear + 0.24, z_bot + 0.082))

    # Front header cap + 5 glowing amber ICC clearance lights (exact top 3.450m!)
    vb.add_box("chrome", (2.38, 0.10, 0.13), (0.0, y_front - 0.03, z_top - 0.070))
    for lx in (-0.98, -0.24, 0.0, 0.24, 0.98):
        vb.add_box("led_amber", (0.084, 0.034, 0.036), (lx, y_front + 0.016, z_top - 0.048))
    vb.add_box("chrome", (2.22, 0.06, 0.018), (0.0, y_front - 0.06, 3.441))

    # --- REAR STEEL FRAME, 11-SLAT TODCO ROLL-UP DOOR & REAR LIGHTS ---
    vb.add_box("dark_steel", (2.42, 0.08, 0.16), (0.0, y_rear, z_top - 0.08))
    vb.add_box("dark_steel", (2.42, 0.09, 0.15), (0.0, y_rear, z_bot + 0.075))
    for side in (-1.0, 1.0):
        vb.add_box("dark_steel", (0.16, 0.085, box_h - 0.12), (side * (hw - 0.085), y_rear, z_bot + box_h * 0.5))
        vb.add_tube(
            "chrome",
            [(side * 1.15, y_rear - 0.01, 1.24), (side * 1.15, y_rear - 0.065, 1.28), (side * 1.15, y_rear - 0.065, 1.78), (side * 1.15, y_rear - 0.01, 1.82)],
            radius=0.014,
            segments=8,
        )

    n_slats = 11
    door_z0 = z_bot + 0.15
    door_z1 = z_top - 0.16
    slat_h = (door_z1 - door_z0) / n_slats
    for i in range(n_slats):
        sz = door_z0 + (i + 0.5) * slat_h
        vb.add_box("rollup_slat", (2.06, 0.034, slat_h - 0.012), (0.0, y_rear + 0.020, sz))
        if i < n_slats - 1:
            hz = door_z0 + (i + 1) * slat_h
            for hx in (-0.82, 0.0, 0.82):
                vb.add_box("dark_steel", (0.062, 0.020, 0.044), (hx, y_rear - 0.002, hz))
    vb.add_box("chrome", (0.48, 0.030, 0.052), (0.0, y_rear - 0.008, door_z0 + 0.11))
    vb.add_box("dark_steel", (0.14, 0.040, 0.155), (0.0, y_rear - 0.012, door_z0 + 0.08))
    vb.add_box("chrome", (0.28, 0.026, 0.030), (-0.56, y_rear - 0.012, door_z0 + 0.07))

    for lx in (-0.98, -0.22, 0.0, 0.22, 0.98):
        vb.add_box("led_red", (0.084, 0.030, 0.034), (lx, y_rear - 0.032, z_top - 0.065))

    for side in (-1.0, 1.0):
        for ox, mk in ((0.96, "led_red"), (0.76, "led_red"), (0.56, "led_amber")):
            vb.add_cylinder("dark_steel", 0.060, 0.060, 0.024, (side * ox, y_rear - 0.036, z_bot + 0.072), segments=24, rot_euler=(math.radians(90), 0.0, 0.0))
            vb.add_cylinder(mk, 0.046, 0.044, 0.022, (side * ox, y_rear - 0.046, z_bot + 0.072), segments=24, rot_euler=(math.radians(90), 0.0, 0.0))
        vb.add_cylinder("led_white", 0.036, 0.034, 0.020, (side * 0.36, y_rear - 0.044, z_bot + 0.072), segments=24, rot_euler=(math.radians(90), 0.0, 0.0))

    vb.add_box("cab_white", (0.30, 0.018, 0.15), (0.0, y_rear - 0.042, z_bot + 0.072))


def _build_truck_chassis_and_rear_bumper(vb: VehicleMeshBuilder):
    """Build steel I-beam frame rails, cross-members, fuel tank, Vision Zero side guards & rear dock bumper."""
    for side in (-1.0, 1.0):
        vb.add_box("dark_steel", (0.11, 7.36, 0.24), (side * 0.44, 0.02, 0.80))
        vb.add_box("dark_steel", (0.16, 7.30, 0.034), (side * 0.44, 0.02, 0.69))
        vb.add_box("dark_steel", (0.16, 7.30, 0.034), (side * 0.44, 0.02, 0.91))

    for i in range(10):
        cy = lerp(-3.55, 1.50, i / 9.0)
        vb.add_box("dark_steel", (2.18, 0.072, 0.11), (0.0, cy, 0.965))

    # Heavy steel rear step platform + dock rubber blocks (exact rear tip Y = -3.900m!) + ICC bar
    vb.add_box("dark_steel", (2.34, 0.24, 0.11), (0.0, -3.77, 0.72), bevel=0.014)
    vb.add_box("chrome", (2.16, 0.18, 0.020), (0.0, -3.78, 0.778))
    for side in (-1.0, 1.0):
        vb.add_box("dark_steel", (0.08, 0.20, 0.46), (side * 0.44, -3.72, 0.56))
        vb.add_box("tire_rubber", (0.14, 0.13, 0.24), (side * 1.06, -3.835, 0.88), bevel=0.015)
    vb.add_box("dark_steel", (2.26, 0.095, 0.115), (0.0, -3.83, 0.40), bevel=0.012)
    for k in range(-4, 5):
        mk = "led_red" if (k % 2 == 0) else "cab_white"
        vb.add_box(mk, (0.21, 0.014, 0.054), (k * 0.235, -3.882, 0.40))

    # Underbody: cylindrical aluminum fuel tank (-X), battery box + exhaust (+X), Vision Zero side guards & mudflaps
    vb.add_cylinder("chrome", 0.24, 0.24, 1.16, (-0.82, 0.76, 0.68), segments=24, rot_euler=(math.radians(90), 0.0, 0.0), bevel_rim=0.025)
    for sy in (0.42, 1.10):
        vb.add_cylinder("dark_steel", 0.252, 0.252, 0.052, (-0.82, sy, 0.68), segments=24, rot_euler=(math.radians(90), 0.0, 0.0))
    vb.add_cylinder("chrome", 0.042, 0.042, 0.072, (-0.92, 1.18, 0.90), segments=14)

    vb.add_box("dark_steel", (0.42, 0.68, 0.36), (0.82, 1.06, 0.70), bevel=0.018)
    vb.add_cylinder("chrome", 0.14, 0.14, 0.82, (0.76, 0.14, 0.68), segments=24, rot_euler=(math.radians(90), 0.0, 0.0), bevel_rim=0.018)
    vb.add_cylinder("dark_steel", 0.11, 0.11, 0.62, (0.66, -0.58, 0.66), segments=24, rot_euler=(math.radians(90), 0.0, 0.0))

    for side in (-1.0, 1.0):
        for gz in (0.44, 0.64):
            vb.add_box("chrome", (0.042, 2.26, 0.092), (side * 1.12, 0.24, gz), bevel=0.008)
        for py in (-0.64, 0.24, 1.14):
            vb.add_box("dark_steel", (0.36, 0.058, 0.42), (side * 0.94, py, 0.62))
        vb.add_box("dark_steel", (0.58, 0.042, 0.042), (side * 0.88, -2.38, 0.88))
        vb.add_box("tire_rubber", (0.56, 0.022, 0.62), (side * 0.88, -2.38, 0.54), rot_euler=(0.06, 0.0, 0.0))

    vb.add_cylinder("dark_steel", 0.185, 0.185, 0.34, (0.0, TRUCK_REAR_AXLE_Y, TRUCK_WHEEL_R), segments=18, rot_euler=(math.radians(90), 0.0, 0.0))
    for side in (-1.0, 1.0):
        vb.add_box("dark_steel", (0.095, 1.16, 0.12), (side * 0.48, TRUCK_REAR_AXLE_Y, 0.58))


def _build_truck_heavy_wheels(vb: VehicleMeshBuilder):
    """Build 4 heavy 32-segment commercial truck tires & deep-dish chrome/steel wheels (exact Z=0.000m!)."""
    R = TRUCK_WHEEL_R
    R_rim = 0.275
    hw_f = 0.135

    front_tire = [
        (-hw_f,          R_rim - 0.006),
        (-hw_f - 0.006,  R - 0.065),
        (-hw_f + 0.020,  R - 0.012),
        (-hw_f + 0.044,  R),
        (0.0,            R - 0.006),
        (hw_f - 0.044,   R),
        (hw_f - 0.020,   R - 0.012),
        (hw_f + 0.006,   R - 0.065),
        (hw_f,           R_rim - 0.006),
    ]
    front_rim = [
        (-hw_f + 0.02, 0.001),
        (-hw_f + 0.02, R_rim - 0.006),
        (hw_f - 0.008, R_rim + 0.004),
        (hw_f - 0.012, R_rim - 0.030),
        (hw_f + 0.018, 0.160),
        (hw_f + 0.024, 0.001),
    ]

    vb.add_box("dark_steel", (1.68, 0.095, 0.115), (0.0, TRUCK_FRONT_AXLE_Y, R - 0.02))

    for side in (-1.0, 1.0):
        cx = side * 0.905
        tp = [(side * x, r) for x, r in front_tire]
        rp = [(side * x, r) for x, r in front_rim]
        if side < 0:
            tp = list(reversed(tp))
            rp = list(reversed(rp))
        vb.add_lathe_x("tire_rubber", tp, (cx, TRUCK_FRONT_AXLE_Y, R), segments=32, smooth=True)
        vb.add_lathe_x("chrome", rp, (cx, TRUCK_FRONT_AXLE_Y, R), segments=32, smooth=True)
        vb.add_cylinder("dark_steel", 0.070, 0.062, 0.044, (cx + side * (hw_f + 0.032), TRUCK_FRONT_AXLE_Y, R), segments=16, rot_euler=(0.0, math.radians(90), 0.0))
        for k in range(6):
            ang = (2.0 * math.pi * k) / 6.0
            vb.add_cylinder("dark_steel", 0.025, 0.025, 0.014, (cx + side * (hw_f + 0.006), TRUCK_FRONT_AXLE_Y + 0.195 * math.cos(ang), R + 0.195 * math.sin(ang)), segments=8, rot_euler=(0.0, math.radians(90), 0.0))
        for k in range(6):
            ang = (2.0 * math.pi * k) / 6.0
            vb.add_cylinder("chrome", 0.011, 0.011, 0.018, (cx + side * (hw_f + 0.028), TRUCK_FRONT_AXLE_Y + 0.115 * math.cos(ang), R + 0.115 * math.sin(ang)), segments=6, rot_euler=(0.0, math.radians(90), 0.0))

    hw_r = 0.215
    rear_tire = [
        (-hw_r,          R_rim - 0.006),
        (-hw_r - 0.006,  R - 0.065),
        (-hw_r + 0.022,  R - 0.012),
        (-hw_r + 0.044,  R),
        (-0.040,         R),
        (0.0,            R - 0.048),
        (0.040,          R),
        (hw_r - 0.044,   R),
        (hw_r - 0.022,   R - 0.012),
        (hw_r + 0.006,   R - 0.065),
        (hw_r,           R_rim - 0.006),
    ]
    rear_rim = [
        (-hw_r + 0.02,  0.001),
        (-hw_r + 0.02,  R_rim - 0.006),
        (hw_r - 0.008,  R_rim + 0.004),
        (hw_r - 0.014,  R_rim - 0.026),
        (hw_r - 0.145,  R_rim - 0.060),
        (hw_r - 0.145,  0.001),
    ]

    vb.add_cylinder("dark_steel", 0.075, 0.075, 1.95, (0.0, TRUCK_REAR_AXLE_Y, R), segments=14, rot_euler=(0.0, math.radians(90), 0.0))
    for side in (-1.0, 1.0):
        cx = side * 0.905
        tp = [(side * x, r) for x, r in rear_tire]
        rp = [(side * x, r) for x, r in rear_rim]
        if side < 0:
            tp = list(reversed(tp))
            rp = list(reversed(rp))
        vb.add_lathe_x("tire_rubber", tp, (cx, TRUCK_REAR_AXLE_Y, R), segments=32, smooth=True)
        vb.add_lathe_x("chrome", rp, (cx, TRUCK_REAR_AXLE_Y, R), segments=32, smooth=True)
        vb.add_cylinder("dark_steel", 0.088, 0.074, 0.135, (cx + side * (hw_r - 0.085), TRUCK_REAR_AXLE_Y, R), segments=16, rot_euler=(0.0, math.radians(90), 0.0))
        for k in range(6):
            ang = (2.0 * math.pi * k) / 6.0
            vb.add_cylinder("dark_steel", 0.013, 0.013, 0.028, (cx + side * (hw_r - 0.130), TRUCK_REAR_AXLE_Y + 0.135 * math.cos(ang), R + 0.135 * math.sin(ang)), segments=6, rot_euler=(0.0, math.radians(90), 0.0))


def build_nyc_truck():
    clear_scene()
    mats = _build_truck_materials()
    vb = VehicleMeshBuilder(mats)

    _build_truck_cab_over(vb)
    _build_truck_corrugated_cargo_box(vb)
    _build_truck_chassis_and_rear_bumper(vb)
    _build_truck_heavy_wheels(vb)

    vb.finalize_all("NYC_BoxTruck", uv_scale=0.65, split_angle_deg=42.0)
    print_scene_bounds("NYC Delivery Truck")

    join_by_material_or_export(TRUCK_GLB, render_png=TRUCK_PNG)

    # Full-frame Film-Reference FRONT 3/4 hero render (entire 7.8m truck cleanly framed!)
    render_studio_view(TRUCK_PNG, Vector((1.24, 1.54, 0.42)), dist_mult=2.50, res=(800, 560))

    scratch_dir = os.environ.get("VEHICLE_SCRATCH_DIR", "")
    if scratch_dir:
        render_studio_view(os.path.join(scratch_dir, "truck_rear34.png"), Vector((-1.25, -1.55, 0.44)), dist_mult=2.50, res=(640, 448))
        render_studio_view(os.path.join(scratch_dir, "truck_side.png"), Vector((1.0, 0.02, 0.10)), dist_mult=2.35, res=(640, 380))


def main():
    build_nypd_cruiser()
    build_nyc_truck()
    print("[ALL VEHICLES COMPLETE]")


if __name__ == "__main__":
    main()
