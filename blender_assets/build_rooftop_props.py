"""
Film-Reference 1:1 NYC Rooftop Greebles Artist for Super Hero New York.
Builds TWO iconic Manhattan rooftop props in separate clean scenes:

1) C:/Users/roese/Documents/Modding/super-hero-new-york/public/assets/props/water_tower.glb
   Preview: C:/Users/roese/Documents/Modding/super-hero-new-york/blender_assets/renders/water_tower.png
   Exact Metric Spec (Blender Z-up, Z=0.00m at steel base pads, apex at Z=9.50m):
   - 4 bolted steel base bearing pads with anchor bolts & gusset shoes (Z=0.00..0.22m)
   - 4 angled true-profile steel I-beam trestle legs (Z=0.06..3.34m) with mid-tier perimeter
     channel tie-beams, gusset plates, rivets, and full 2-bay X-bracing struts (`add_beam`)
   - Top structural steel girder grillage, 9 cedar/steel dunnage chime joists & grated
     service landing platform with handrails (Z=3.26..3.68m)
   - Iconic Manhattan cedar-stave cylindrical water tank (radius 2.20m, height 4.20m,
     Z=3.68..7.88m, 32 stave segments with physical stave relief grooves & seamless cylindrical UVs)
   - 8 hydrostatically spaced dark-iron circular tension hoops (32 segs) with staggered
     cast-iron clamping lugs, threaded rods & hexagonal turnbuckles
   - Conical dark-shingled roof cap (32 segs, 6 stepped overlapping shingle courses, radial
     eave rafter tails, drip fascia, hinged roof access dormer hatch & galvanized louver
     ventilator finial reaching exact Z=9.50m)
   - Central insulated frost-box riser pipe with galvanized jacketing bands, auxiliary drain
     standpipe with red spoked gate-valve handwheel & exterior gooseneck overflow pipe
   - Full-height OSHA-style steel caged access ladder anchored at Z=0.00m rising over the
     tank eave to the roof hatch with standoff brackets and curved safety cage hoops

2) C:/Users/roese/Documents/Modding/super-hero-new-york/public/assets/props/hvac_chiller.glb
   Preview: C:/Users/roese/Documents/Modding/super-hero-new-york/blender_assets/renders/hvac_chiller.png
   Exact Metric Spec (Length 4.40m X, Width 2.40m Y, Height 2.30m Z, Z=0.00m at base mounts):
   - 6 anti-vibration rubber/spring isolator mounts + twin heavy galvanized steel C-channel
     skid rails with cross-bolsters & corner lifting lugs (Z=0.00..0.22m)
   - Multi-layered beveled galvanized & charcoal-slate industrial steel cabinet frame with
     recessed dark finned condenser coils behind true 3D angled intake louver grilles (both
     long faces + intake end) and beveled double service access doors with hinges & T-latches
   - Dual top hollow venturi circular fan shrouds (28 segs) with bolted base flange rings,
     recessed dark fan plenums, finned electric motor hubs on 4 spider struts, 5 pitched
     airfoil axial fan blades inside each shroud, and domed concentric wire safety grilles
     reaching exact Z=2.30m
   - Exposed +X mechanical header bay with insulated lagged steel chilled-water supply/return
     manifolds, horizontal evaporator barrel, bolted pipe flanges, red valve handwheels,
     swept oxidized copper refrigerant lines with brass unions & filter-drier cylinder
   - Weatherproof NEMA-4X electrical control cabinet & lower splice junction box on the -Y
     face with sloped rain hood, hinges, latches, safety disconnect throw lever, status
     panel & swept galvanized EMT conduits
"""

import math
import os
import sys

sys.path.insert(0, r"C:\Users\roese\Documents\Modding\super-hero-new-york\blender_assets")

import bpy
import bmesh
from mathutils import Vector, Matrix, Euler

from _common import *  # noqa: F401, F403

WATER_TOWER_GLB = r"C:\Users\roese\Documents\Modding\super-hero-new-york\public\assets\props\water_tower.glb"
WATER_TOWER_PNG = r"C:\Users\roese\Documents\Modding\super-hero-new-york\blender_assets\renders\water_tower.png"

HVAC_CHILLER_GLB = r"C:\Users\roese\Documents\Modding\super-hero-new-york\public\assets\props\hvac_chiller.glb"
HVAC_CHILLER_PNG = r"C:\Users\roese\Documents\Modding\super-hero-new-york\blender_assets\renders\hvac_chiller.png"


# ---------------------------------------------------------------------------
# Precision BMesh Geometry & UV Builders
# ---------------------------------------------------------------------------

def _apply_uvs(bm, uv_mode="box", uv_scale=0.35, uv_origin=(0.0, 0.0, 0.0), uv_cyl_repeat=2.0):
    uv_layer = bm.loops.layers.uv.verify()
    ox, oy, oz = uv_origin

    if uv_mode in ("cylindrical", "conical"):
        for f in bm.faces:
            angs = []
            for loop in f.loops:
                co = loop.vert.co
                angs.append(math.atan2(co.y - oy, co.x - ox))
            # Prevent 360-degree UV seam wrap across -pi / +pi boundary
            if max(angs) - min(angs) > math.pi:
                angs = [a + 2.0 * math.pi if a < 0.0 else a for a in angs]
            for loop, ang in zip(f.loops, angs):
                co = loop.vert.co
                u = (ang / (2.0 * math.pi) + 0.5) * uv_cyl_repeat
                if uv_mode == "conical":
                    r = math.hypot(co.x - ox, co.y - oy)
                    v = math.hypot(r, co.z - oz) * uv_scale
                else:
                    v = (co.z - oz) * uv_scale
                loop[uv_layer].uv = (u, v)
        return

    for f in bm.faces:
        n = f.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        for loop in f.loops:
            co = loop.vert.co
            if az >= ax and az >= ay:
                loop[uv_layer].uv = ((co.x - ox) * uv_scale, (co.y - oy) * uv_scale)
            elif ax >= ay:
                loop[uv_layer].uv = ((co.y - oy) * uv_scale, (co.z - oz) * uv_scale)
            else:
                loop[uv_layer].uv = ((co.x - ox) * uv_scale, (co.z - oz) * uv_scale)


def bm_to_object(
    name: str,
    bm,
    mat,
    smooth_mode: str = "auto",
    uv_mode: str = "box",
    uv_scale: float = 0.35,
    uv_origin=(0.0, 0.0, 0.0),
    uv_cyl_repeat: float = 2.0,
):
    """Convert bmesh to a linked Blender mesh object with clean normals and UVs."""
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    if smooth_mode == "all":
        for f in bm.faces:
            f.smooth = True
    elif smooth_mode == "flat":
        for f in bm.faces:
            f.smooth = False
    elif smooth_mode == "curved_sides":
        for f in bm.faces:
            f.smooth = abs(f.normal.z) < 0.88
    else:  # "auto": smooth faces that share at least one shallow-angle edge (< 42 deg)
        thresh = math.radians(42.0)
        for f in bm.faces:
            is_curved = False
            for e in f.edges:
                if len(e.link_faces) == 2 and e.calc_face_angle(math.pi) < thresh:
                    is_curved = True
                    break
            f.smooth = is_curved

    _apply_uvs(bm, uv_mode=uv_mode, uv_scale=uv_scale, uv_origin=uv_origin, uv_cyl_repeat=uv_cyl_repeat)

    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    obj = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(obj)
    obj.data.materials.append(mat)
    me.update()
    return obj


def bm_add_box(bm, sx, sy, sz, cx, cy, cz, bevel=0.0, bevel_segs=2, rot_euler=(0.0, 0.0, 0.0)):
    """Add a beveled box oriented by rot_euler and centered at (cx, cy, cz)."""
    m_scale = Matrix.Diagonal((sx, sy, sz, 1.0))
    ret = bmesh.ops.create_cube(bm, size=1.0, matrix=m_scale)
    verts = ret["verts"]
    if bevel > 0.0:
        vset = set(verts)
        edges = [e for e in bm.edges if e.verts[0] in vset and e.verts[1] in vset]
        if edges:
            res = bmesh.ops.bevel(
                bm,
                geom=edges,
                offset=min(bevel, min(sx, sy, sz) * 0.28),
                segments=bevel_segs,
                profile=0.5,
                affect="EDGES",
                clamp_overlap=True,
            )
            verts = [v for v in (set(verts) | set(res.get("verts", []))) if v.is_valid]
    rot_m = Euler(rot_euler, "XYZ").to_matrix().to_4x4()
    xf = Matrix.Translation((cx, cy, cz)) @ rot_m
    bmesh.ops.transform(bm, matrix=xf, verts=verts)


def bm_add_cylinder(
    bm,
    r1,
    r2,
    depth,
    cx,
    cy,
    cz,
    segs=28,
    bevel_rim=0.0,
    rot_euler=(0.0, 0.0, 0.0),
    cap_ends=True,
):
    """Add a cylinder or frustum with optional beveled cap rims."""
    ret = bmesh.ops.create_cone(
        bm,
        cap_ends=cap_ends,
        cap_tris=False,
        segments=segs,
        radius1=r1,
        radius2=r2,
        depth=depth,
    )
    verts = ret["verts"]
    if bevel_rim > 0.0 and cap_ends:
        vset = set(verts)
        rim_edges = [
            e
            for e in bm.edges
            if e.verts[0] in vset
            and e.verts[1] in vset
            and abs(e.verts[0].co.z - e.verts[1].co.z) < 1e-4
        ]
        if rim_edges:
            max_r = min(r1, r2) if min(r1, r2) > 1e-4 else max(r1, r2)
            res = bmesh.ops.bevel(
                bm,
                geom=rim_edges,
                offset=min(bevel_rim, max_r * 0.25, depth * 0.28),
                segments=2,
                profile=0.5,
                affect="EDGES",
                clamp_overlap=True,
            )
            verts = [v for v in (set(verts) | set(res.get("verts", []))) if v.is_valid]
    rot_m = Euler(rot_euler, "XYZ").to_matrix().to_4x4()
    xf = Matrix.Translation((cx, cy, cz)) @ rot_m
    bmesh.ops.transform(bm, matrix=xf, verts=verts)


def bm_add_revolved_profile(bm, profile_rz, cx=0.0, cy=0.0, segs=32, close_profile=True):
    """Revolve a closed 2D (radius, z) profile around vertical axis (cx, cy)."""
    n_p = len(profile_rz)
    rings = []
    for p_idx, (r, z) in enumerate(profile_rz):
        ring = []
        for s in range(segs):
            ang = (2.0 * math.pi * s) / segs
            v = bm.verts.new((cx + r * math.cos(ang), cy + r * math.sin(ang), z))
            ring.append(v)
        rings.append(ring)

    new_faces = []
    limit = n_p if close_profile else n_p - 1
    for p in range(limit):
        pn = (p + 1) % n_p
        r0 = rings[p]
        r1 = rings[pn]
        for s in range(segs):
            sn = (s + 1) % segs
            try:
                f = bm.faces.new([r0[s], r0[sn], r1[sn], r1[s]])
                new_faces.append(f)
            except ValueError:
                pass
    bmesh.ops.recalc_face_normals(bm, faces=new_faces)


def bm_add_ring_annulus(bm, r_in, r_out, z0, z1, cx=0.0, cy=0.0, segs=32, bevel=0.008, outer_bevel_only=False):
    """Add a solid hollow ring/flange with beveled outer & inner lips."""
    b = min(bevel, (r_out - r_in) * 0.25, (z1 - z0) * 0.25)
    if b > 1e-4 and outer_bevel_only:
        prof = [
            (r_in, z0),
            (r_out - b, z0),
            (r_out, z0 + b),
            (r_out, z1 - b),
            (r_out - b, z1),
            (r_in, z1),
        ]
    elif b > 1e-4:
        prof = [
            (r_in + b, z0),
            (r_out - b, z0),
            (r_out, z0 + b),
            (r_out, z1 - b),
            (r_out - b, z1),
            (r_in + b, z1),
            (r_in, z1 - b),
            (r_in, z0 + b),
        ]
    else:
        prof = [(r_in, z0), (r_out, z0), (r_out, z1), (r_in, z1)]
    bm_add_revolved_profile(bm, prof, cx=cx, cy=cy, segs=segs, close_profile=True)


def bm_add_tube_path(bm, pts, radius, segs=20, cap_ends=True):
    """Sweep a smooth cylindrical pipe along a 3D point list using parallel transport."""
    vecs = [Vector(p) for p in pts]
    if len(vecs) < 2:
        return

    tangents = []
    for i in range(len(vecs)):
        if i == 0:
            t = (vecs[1] - vecs[0]).normalized()
        elif i == len(vecs) - 1:
            t = (vecs[-1] - vecs[-2]).normalized()
        else:
            t1 = (vecs[i] - vecs[i - 1]).normalized()
            t2 = (vecs[i + 1] - vecs[i]).normalized()
            t = (t1 + t2)
            if t.length < 1e-5:
                t = t2
            else:
                t.normalize()
        tangents.append(t)

    # Initial frame
    up = Vector((0.0, 0.0, 1.0))
    if abs(tangents[0].dot(up)) > 0.92:
        up = Vector((1.0, 0.0, 0.0))
    n_vec = tangents[0].cross(up).normalized()
    b_vec = tangents[0].cross(n_vec).normalized()

    rings = []
    for i, (p, t) in enumerate(zip(vecs, tangents)):
        if i > 0:
            rot_q = tangents[i - 1].rotation_difference(t)
            n_vec = (rot_q @ n_vec).normalized()
            b_vec = t.cross(n_vec).normalized()
        # Slight miter compensation at sharp bends
        ring = []
        for s in range(segs):
            ang = (2.0 * math.pi * s) / segs
            off = (n_vec * math.cos(ang) + b_vec * math.sin(ang)) * radius
            ring.append(bm.verts.new(p + off))
        rings.append(ring)

    new_faces = []
    for i in range(len(rings) - 1):
        r0 = rings[i]
        r1 = rings[i + 1]
        for s in range(segs):
            sn = (s + 1) % segs
            new_faces.append(bm.faces.new([r0[s], r0[sn], r1[sn], r1[s]]))
    if cap_ends:
        new_faces.append(bm.faces.new(list(reversed(rings[0]))))
        new_faces.append(bm.faces.new(rings[-1]))
    bmesh.ops.recalc_face_normals(bm, faces=new_faces)


def bm_add_arc_points(p_center, axis_u, axis_v, radius, ang0, ang1, steps=8):
    """Return a list of 3D Vector points along a circular arc."""
    c = Vector(p_center)
    u = Vector(axis_u).normalized()
    v = Vector(axis_v).normalized()
    pts = []
    for i in range(steps + 1):
        a = ang0 + (ang1 - ang0) * (i / steps)
        pts.append(c + (u * math.cos(a) + v * math.sin(a)) * radius)
    return pts


def bm_add_ibeam_between(bm, p0, p1, width, depth, flange_t, web_t, align_vec=None):
    """Build a genuine 12-vertex extruded structural steel I-beam between 3D points p0 and p1."""
    v0 = Vector(p0)
    v1 = Vector(p1)
    diff = v1 - v0
    length = diff.length
    if length < 1e-4:
        return
    z_axis = diff.normalized()
    if align_vec is None:
        ref = Vector((0.0, 0.0, 1.0)) if abs(z_axis.z) < 0.9 else Vector((1.0, 0.0, 0.0))
    else:
        ref = Vector(align_vec).normalized()
        if abs(z_axis.dot(ref)) > 0.95:
            ref = Vector((0.0, 0.0, 1.0)) if abs(z_axis.z) < 0.9 else Vector((1.0, 0.0, 0.0))
    x_axis = ref.cross(z_axis).normalized()
    y_axis = z_axis.cross(x_axis).normalized()

    hw = width * 0.5
    hd = depth * 0.5
    hwt = web_t * 0.5
    inner_y = hd - flange_t

    # 12-point I-beam cross section in local (x, y)
    prof = [
        (-hw, -hd),
        (hw, -hd),
        (hw, -inner_y),
        (hwt, -inner_y),
        (hwt, inner_y),
        (hw, inner_y),
        (hw, hd),
        (-hw, hd),
        (-hw, inner_y),
        (-hwt, inner_y),
        (-hwt, -inner_y),
        (-hw, -inner_y),
    ]

    bot_v = [bm.verts.new(v0 + x_axis * px + y_axis * py) for px, py in prof]
    top_v = [bm.verts.new(v1 + x_axis * px + y_axis * py) for px, py in prof]
    n = len(prof)
    new_faces = []
    for i in range(n):
        j = (i + 1) % n
        new_faces.append(bm.faces.new([bot_v[i], bot_v[j], top_v[j], top_v[i]]))
    # End caps (triangulated into 3 clean quads for flange/web/flange)
    # Bottom flange, web, top flange quads
    def _cap_ibeam(vs, flip=False):
        quads = [
            [vs[0], vs[1], vs[2], vs[11]],
            [vs[10], vs[3], vs[4], vs[9]],
            [vs[8], vs[5], vs[6], vs[7]],
        ]
        for q in quads:
            new_faces.append(bm.faces.new(list(reversed(q)) if flip else q))

    _cap_ibeam(bot_v, flip=True)
    _cap_ibeam(top_v, flip=False)
    bmesh.ops.recalc_face_normals(bm, faces=new_faces)


def bm_add_c_channel(bm, p0, p1, width, depth, flange_t, web_t, open_dir):
    """Build a structural steel C-channel beam between p0 and p1 with open side facing open_dir."""
    v0 = Vector(p0)
    v1 = Vector(p1)
    diff = v1 - v0
    if diff.length < 1e-4:
        return
    z_axis = diff.normalized()
    x_axis = Vector(open_dir)
    # Orthogonalize x_axis against z_axis
    x_axis = (x_axis - z_axis * x_axis.dot(z_axis)).normalized()
    y_axis = z_axis.cross(x_axis).normalized()

    hw = width * 0.5
    hd = depth * 0.5
    prof = [
        (-hw, -hd),
        (hw, -hd),
        (hw, -hd + flange_t),
        (-hw + web_t, -hd + flange_t),
        (-hw + web_t, hd - flange_t),
        (hw, hd - flange_t),
        (hw, hd),
        (-hw, hd),
    ]
    bot_v = [bm.verts.new(v0 + x_axis * px + y_axis * py) for px, py in prof]
    top_v = [bm.verts.new(v1 + x_axis * px + y_axis * py) for px, py in prof]
    new_faces = []
    n = len(prof)
    for i in range(n):
        j = (i + 1) % n
        new_faces.append(bm.faces.new([bot_v[i], bot_v[j], top_v[j], top_v[i]]))
    for vs, flip in ((bot_v, True), (top_v, False)):
        for q in (
            [vs[0], vs[1], vs[2], vs[3]],
            [vs[0], vs[3], vs[4], vs[7]],
            [vs[4], vs[5], vs[6], vs[7]],
        ):
            new_faces.append(bm.faces.new(list(reversed(q)) if flip else q))
    bmesh.ops.recalc_face_normals(bm, faces=new_faces)


def bm_add_valve_handwheel(bm_wheel, bm_stem, center, normal_dir, wheel_r=0.16, stem_len=0.14):
    """Add an industrial spoked gate-valve handwheel + threaded stem & bonnet."""
    c = Vector(center)
    n = Vector(normal_dir).normalized()
    up = Vector((0.0, 0.0, 1.0)) if abs(n.z) < 0.92 else Vector((1.0, 0.0, 0.0))
    u = n.cross(up).normalized()
    v = n.cross(u).normalized()

    # Valve bonnet & stem
    stem_pts = [c - n * stem_len, c + n * 0.02]
    bm_add_tube_path(bm_stem, stem_pts, radius=wheel_r * 0.14, segs=10, cap_ends=True)
    # Hex packing nut near base
    bm_add_tube_path(bm_stem, [c - n * (stem_len * 0.72), c - n * (stem_len * 0.42)], radius=wheel_r * 0.28, segs=6, cap_ends=True)

    # Outer rim torus (24 segs around, 6 tube segs — crisp smooth circular wheel, compact tris)
    rim_r = wheel_r * 0.115
    segs_u = 24
    segs_v = 6
    rings = []
    for i in range(segs_u):
        a = (2.0 * math.pi * i) / segs_u
        rad_dir = u * math.cos(a) + v * math.sin(a)
        p_mid = c + rad_dir * wheel_r
        ring = []
        for j in range(segs_v):
            b = (2.0 * math.pi * j) / segs_v
            off = (rad_dir * math.cos(b) + n * math.sin(b)) * rim_r
            ring.append(bm_wheel.verts.new(p_mid + off))
        rings.append(ring)
    new_faces = []
    for i in range(segs_u):
        inext = (i + 1) % segs_u
        for j in range(segs_v):
            jnext = (j + 1) % segs_v
            new_faces.append(bm_wheel.faces.new([rings[i][j], rings[inext][j], rings[inext][jnext], rings[i][jnext]]))
    bmesh.ops.recalc_face_normals(bm_wheel, faces=new_faces)

    # Central hub + 5 spokes
    bm_add_tube_path(bm_wheel, [c - n * 0.022, c + n * 0.025], radius=wheel_r * 0.22, segs=12, cap_ends=True)
    for k in range(5):
        a = (2.0 * math.pi * k) / 5.0
        spoke_end = c + (u * math.cos(a) + v * math.sin(a)) * (wheel_r - rim_r * 0.3)
        bm_add_tube_path(bm_wheel, [c, spoke_end], radius=wheel_r * 0.075, segs=6, cap_ends=True)


def report_scene_stats(label: str):
    """Update depsgraph/transforms and print exact world bounding box & mesh counts for QA."""
    bpy.context.view_layer.update()
    min_v = Vector((1e9, 1e9, 1e9))
    max_v = Vector((-1e9, -1e9, -1e9))
    verts = 0
    tris = 0
    objs = 0
    for obj in bpy.context.scene.objects:
        if obj.type != "MESH":
            continue
        objs += 1
        me = obj.data
        verts += len(me.vertices)
        for p in me.polygons:
            tris += max(1, len(p.vertices) - 2)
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
        f"[STATS {label}] objs={objs} verts={verts} tris={tris} | "
        f"min=({min_v.x:.3f}, {min_v.y:.3f}, {min_v.z:.3f}) "
        f"max=({max_v.x:.3f}, {max_v.y:.3f}, {max_v.z:.3f}) "
        f"size=({ext.x:.3f}m x {ext.y:.3f}m x {ext.z:.3f}m)"
    )


# ===========================================================================
# ASSET 1: ICONIC MANHATTAN ROOFTOP WOODEN WATER TOWER (9.50m)
# ===========================================================================

def build_water_tower():
    print("\n=== Building Asset 1: NYC Rooftop Wooden Water Tower (9.50m) ===")
    clear_scene()

    # Lean, Film-Reference PBR Materials (tex_size=256 for compact <1.5MB GLB)
    mat_cedar = make_pbr_material(
        "wt_cedar_stave",
        pattern="wood_stave",
        base_rgb=(0.44, 0.29, 0.19),
        accent_rgb=(0.20, 0.13, 0.08),
        roughness=0.84,
        metallic=0.0,
        tex_size=256,
        uv_scale=1.0,
    )
    mat_shingle = make_pbr_material(
        "wt_roof_shingle",
        pattern="brick",
        base_rgb=(0.14, 0.14, 0.16),
        accent_rgb=(0.05, 0.05, 0.06),
        roughness=0.88,
        metallic=0.04,
        tex_size=256,
        uv_scale=1.0,
    )
    mat_dark_iron = make_pbr_material(
        "wt_dark_iron",
        pattern="dark_steel",
        base_rgb=(0.19, 0.21, 0.23),
        accent_rgb=(0.09, 0.10, 0.11),
        roughness=0.45,
        metallic=0.82,
        tex_size=256,
        uv_scale=1.0,
    )
    mat_galv = make_pbr_material(
        "wt_galv_metal",
        pattern="dark_steel",
        base_rgb=(0.64, 0.67, 0.70),
        accent_rgb=(0.42, 0.45, 0.48),
        roughness=0.32,
        metallic=0.88,
        tex_size=256,
        uv_scale=1.0,
    )
    mat_valve_red = make_pbr_material(
        "wt_valve_red",
        pattern="car_paint",
        base_rgb=(0.62, 0.13, 0.10),
        accent_rgb=(0.35, 0.07, 0.05),
        roughness=0.42,
        metallic=0.30,
        tex_size=256,
        uv_scale=1.0,
    )

    # BMesh buckets by material & UV projection
    bm_iron = bmesh.new()
    bm_galv = bmesh.new()
    bm_valve = bmesh.new()
    bm_cedar_joists = bmesh.new()

    # Key elevation constants (exact Z=0.00m to Z=9.50m)
    Z_PAD_TOP = 0.06
    Z_MID = 1.72
    Z_DECK_BOT = 3.28
    Z_GIRDER_TOP = 3.52
    Z_TANK_BOT = 3.68
    TANK_H = 4.20
    Z_TANK_TOP = Z_TANK_BOT + TANK_H  # 7.88m
    TANK_R = 2.20
    EAVE_R = 2.50
    Z_APEX = 9.50

    LEG_BOT_XY = 1.78
    LEG_TOP_XY = 1.24

    def _leg_pt(sx, sy, z):
        t = (z - Z_PAD_TOP) / (Z_DECK_BOT - Z_PAD_TOP)
        xy = LEG_BOT_XY + (LEG_TOP_XY - LEG_BOT_XY) * t
        return Vector((sx * xy, sy * xy, z))

    corners = [(-1, -1), (1, -1), (1, 1), (-1, 1)]

    # ------------------------------------------------------------------
    # 1. Steel Base Pads, Anchor Bolts & Gusset Shoes (Z=0.00..0.24m)
    # ------------------------------------------------------------------
    for sx, sy in corners:
        bx = sx * LEG_BOT_XY
        by = sy * LEG_BOT_XY
        # Heavy beveled steel bearing baseplate resting exact at Z=0.00
        bm_add_box(bm_iron, 0.56, 0.56, Z_PAD_TOP, bx, by, Z_PAD_TOP * 0.5, bevel=0.012, bevel_segs=1)
        # Raised plinth collar
        bm_add_box(bm_iron, 0.36, 0.36, 0.08, bx, by, Z_PAD_TOP + 0.04, bevel=0.010, bevel_segs=1)
        # 4 corner anchor bolts + hex nuts
        for ox in (-0.21, 0.21):
            for oy in (-0.21, 0.21):
                bm_add_cylinder(bm_galv, 0.022, 0.022, 0.065, bx + ox, by + oy, Z_PAD_TOP + 0.032, segs=6)
                bm_add_cylinder(bm_galv, 0.032, 0.032, 0.026, bx + ox, by + oy, Z_PAD_TOP + 0.020, segs=6)
        # 4 side gusset stiffener ribs around leg shoe
        for dx, dy in ((0.17, 0), (-0.17, 0), (0, 0.17), (0, -0.17)):
            if abs(dx) > 0:
                bm_add_box(bm_iron, 0.11, 0.026, 0.16, bx + dx, by, Z_PAD_TOP + 0.08, bevel=0.004, bevel_segs=1)
            else:
                bm_add_box(bm_iron, 0.026, 0.11, 0.16, bx, by + dy, Z_PAD_TOP + 0.08, bevel=0.004, bevel_segs=1)

        # ------------------------------------------------------------------
        # 2. 4 Angled True-Profile Steel I-Beam Trestle Legs
        # ------------------------------------------------------------------
        p_bot = _leg_pt(sx, sy, Z_PAD_TOP)
        p_top = _leg_pt(sx, sy, Z_DECK_BOT + 0.04)
        radial_align = Vector((sx, sy, 0.0)).normalized()
        bm_add_ibeam_between(
            bm_iron,
            p_bot,
            p_top,
            width=0.22,
            depth=0.24,
            flange_t=0.028,
            web_t=0.024,
            align_vec=radial_align,
        )

        # Mid-height & top heavy riveted gusset collar plates around each leg
        p_mid = _leg_pt(sx, sy, Z_MID)
        bm_add_box(bm_iron, 0.34, 0.34, 0.26, p_mid.x, p_mid.y, p_mid.z, bevel=0.008, bevel_segs=1)
        bm_add_box(bm_iron, 0.34, 0.34, 0.22, p_top.x, p_top.y, Z_DECK_BOT - 0.06, bevel=0.008, bevel_segs=1)

    # ------------------------------------------------------------------
    # 3. Mid-Height Perimeter Tie-Beams & 2-Bay X-Bracing Struts (`add_beam`)
    # ------------------------------------------------------------------
    for i in range(4):
        c0 = corners[i]
        c1 = corners[(i + 1) % 4]
        # Horizontal mid-tier C-channel tie-beam
        m0 = _leg_pt(c0[0], c0[1], Z_MID)
        m1 = _leg_pt(c1[0], c1[1], Z_MID)
        outward = ((m0 + m1) * 0.5)
        outward.z = 0.0
        bm_add_c_channel(bm_iron, m0, m1, width=0.11, depth=0.18, flange_t=0.022, web_t=0.020, open_dir=-outward)

        # Lower bay X-bracing using _common.add_beam()
        lb0 = _leg_pt(c0[0], c0[1], Z_PAD_TOP + 0.16)
        lb1 = _leg_pt(c1[0], c1[1], Z_PAD_TOP + 0.16)
        lt0 = _leg_pt(c0[0], c0[1], Z_MID - 0.08)
        lt1 = _leg_pt(c1[0], c1[1], Z_MID - 0.08)
        add_beam(f"trestle_xbrace_low_a_{i}", lb0, lt1, radius=0.036, mat=mat_dark_iron, segments=10)
        add_beam(f"trestle_xbrace_low_b_{i}", lb1, lt0, radius=0.036, mat=mat_dark_iron, segments=10)

        # Central bolted crossing gusset plate + center bolt (lower bay)
        x_mid_low = (lb0 + lb1 + lt0 + lt1) * 0.25
        bm_add_box(bm_iron, 0.22, 0.22, 0.22, x_mid_low.x, x_mid_low.y, x_mid_low.z, bevel=0.014, bevel_segs=1)
        bm_add_cylinder(bm_galv, 0.032, 0.032, 0.25, x_mid_low.x, x_mid_low.y, x_mid_low.z, segs=6, rot_euler=(math.pi * 0.5, 0.0, math.atan2(outward.y, outward.x) + math.pi * 0.5))

        # Upper bay X-bracing using _common.add_beam()
        ub0 = _leg_pt(c0[0], c0[1], Z_MID + 0.08)
        ub1 = _leg_pt(c1[0], c1[1], Z_MID + 0.08)
        ut0 = _leg_pt(c0[0], c0[1], Z_DECK_BOT - 0.06)
        ut1 = _leg_pt(c1[0], c1[1], Z_DECK_BOT - 0.06)
        add_beam(f"trestle_xbrace_up_a_{i}", ub0, ut1, radius=0.036, mat=mat_dark_iron, segments=10)
        add_beam(f"trestle_xbrace_up_b_{i}", ub1, ut0, radius=0.036, mat=mat_dark_iron, segments=10)

        x_mid_up = (ub0 + ub1 + ut0 + ut1) * 0.25
        bm_add_box(bm_iron, 0.20, 0.20, 0.20, x_mid_up.x, x_mid_up.y, x_mid_up.z, bevel=0.014, bevel_segs=1)

    # Interior horizontal cross-bracing struts clamping the central riser pipe at Z_MID
    for sx, sy in corners:
        p_leg = _leg_pt(sx, sy, Z_MID)
        p_hub = Vector((sx * 0.26, sy * 0.26, Z_MID))
        add_beam(f"riser_tie_{sx}_{sy}", p_leg, p_hub, radius=0.026, mat=mat_dark_iron, segments=8)

    # ------------------------------------------------------------------
    # 4. Top Steel Girder Grillage & Cedar/Steel Dunnage Chime Joists
    # ------------------------------------------------------------------
    # 2 heavy cantilevered primary I-beam girders spanning along X at Y = +/-1.24
    for gy in (-LEG_TOP_XY, LEG_TOP_XY):
        bm_add_ibeam_between(
            bm_iron,
            (-2.02, gy, 3.40),
            (2.02, gy, 3.40),
            width=0.20,
            depth=0.24,
            flange_t=0.026,
            web_t=0.022,
            align_vec=(0.0, 1.0, 0.0),
        )
    # 2 secondary longitudinal I-beams at Y = +/-0.44
    for gy in (-0.44, 0.44):
        bm_add_ibeam_between(
            bm_iron,
            (-2.14, gy, 3.41),
            (2.14, gy, 3.41),
            width=0.16,
            depth=0.22,
            flange_t=0.022,
            web_t=0.018,
            align_vec=(0.0, 1.0, 0.0),
        )
    # 2 perimeter cross-girders along Y at X = +/-1.24
    for gx in (-LEG_TOP_XY, LEG_TOP_XY):
        bm_add_ibeam_between(
            bm_iron,
            (gx, -1.96, 3.39),
            (gx, 1.96, 3.39),
            width=0.18,
            depth=0.22,
            flange_t=0.024,
            web_t=0.020,
            align_vec=(1.0, 0.0, 0.0),
        )

    # 9 perpendicular cedar/timber chime joists supporting the circular tank floor (Z=3.52..3.68)
    for idx in range(-4, 5):
        jx = idx * 0.48
        half_span = math.sqrt(max(0.25, (TANK_R - 0.04) ** 2 - jx * jx))
        bm_add_box(
            bm_cedar_joists,
            0.13,
            half_span * 2.0,
            Z_TANK_BOT - Z_GIRDER_TOP,
            jx,
            0.0,
            (Z_TANK_BOT + Z_GIRDER_TOP) * 0.5,
            bevel=0.012,
            bevel_segs=1,
        )

    # ------------------------------------------------------------------
    # 5. Iconic Wooden Cedar-Stave Cylindrical Water Tank (R=2.20m, H=4.20m, 32 segs)
    # ------------------------------------------------------------------
    bm_staves = bmesh.new()
    stave_count = 32
    # 32-stave cylindrical barrel with subtle physical stave relief (64 perimeter verts, 3 z-rings)
    z_rings = [Z_TANK_BOT - 0.06, Z_TANK_BOT + 0.04, Z_TANK_TOP]
    barrel_rings = []
    for z in z_rings:
        ring = []
        for s in range(stave_count):
            a0 = (2.0 * math.pi * s) / stave_count
            a1 = (2.0 * math.pi * (s + 0.5)) / stave_count
            # Alternating stave seam crease (r=2.188) and crown (r=2.200) across 32 cedar staves
            ring.append(bm_staves.verts.new(((TANK_R - 0.012) * math.cos(a0), (TANK_R - 0.012) * math.sin(a0), z)))
            ring.append(bm_staves.verts.new((TANK_R * math.cos(a1), TANK_R * math.sin(a1), z)))
        barrel_rings.append(ring)

    n_perim = len(barrel_rings[0])
    barrel_faces = []
    for rz in range(len(barrel_rings) - 1):
        r0 = barrel_rings[rz]
        r1 = barrel_rings[rz + 1]
        for k in range(n_perim):
            kn = (k + 1) % n_perim
            barrel_faces.append(bm_staves.faces.new([r0[k], r0[kn], r1[kn], r1[k]]))
    # Bottom wooden floor disc (recessed slightly inside chime skirt) & top lid slab
    bot_center = bm_staves.verts.new((0.0, 0.0, Z_TANK_BOT))
    top_center = bm_staves.verts.new((0.0, 0.0, Z_TANK_TOP))
    for k in range(n_perim):
        kn = (k + 1) % n_perim
        barrel_faces.append(bm_staves.faces.new([barrel_rings[0][kn], barrel_rings[0][k], bot_center]))
        barrel_faces.append(bm_staves.faces.new([barrel_rings[-1][k], barrel_rings[-1][kn], top_center]))
    bmesh.ops.recalc_face_normals(bm_staves, faces=barrel_faces)

    # Top cedar chime trim molding collar
    bm_add_ring_annulus(
        bm_cedar_joists,
        TANK_R - 0.05,
        TANK_R + 0.045,
        Z_TANK_TOP - 0.08,
        Z_TANK_TOP + 0.01,
        segs=32,
        bevel=0.010,
    )

    # ------------------------------------------------------------------
    # 6. 8 Dark-Iron Circular Tension Hoops with Cast-Iron Lugs & Turnbuckles
    # ------------------------------------------------------------------
    # Authentic hydrostatic spacing (tighter at bottom where water pressure is highest!)
    hoop_offsets = [0.18, 0.46, 0.80, 1.20, 1.68, 2.24, 2.92, 3.74]
    for h_idx, dh in enumerate(hoop_offsets):
        hz = Z_TANK_BOT + dh
        # 32-segment beveled circular tension hoop band
        bm_add_ring_annulus(
            bm_iron,
            TANK_R - 0.012,
            TANK_R + 0.042,
            hz - 0.024,
            hz + 0.024,
            segs=32,
            bevel=0.012,
            outer_bevel_only=True,
        )
        # 2 opposing cast-iron turnbuckle lug assemblies (staggered around front-right & opposite side)
        stagger = math.radians(-48.0 + ((h_idx % 4) - 1.5) * 16.0)
        for side_shift in (0.0, math.pi):
            ang = stagger + side_shift
            rad_dir = Vector((math.cos(ang), math.sin(ang), 0.0))
            tan_dir = Vector((-math.sin(ang), math.cos(ang), 0.0))
            p_base = rad_dir * (TANK_R + 0.048) + Vector((0.0, 0.0, hz))
            # Twin cast-iron clamping lug shoes straddling the turnbuckle
            for sgn in (-1.0, 1.0):
                p_lug = p_base + tan_dir * (sgn * 0.11)
                bm_add_box(
                    bm_iron,
                    0.095,
                    0.085,
                    0.085,
                    p_lug.x,
                    p_lug.y,
                    p_lug.z,
                    bevel=0.0,
                    rot_euler=(0.0, 0.0, ang),
                )
            # Threaded steel tension rod + hex turnbuckle sleeve + twin nuts
            p_rod0 = p_base - tan_dir * 0.175
            p_rod1 = p_base + tan_dir * 0.175
            bm_add_tube_path(bm_galv, [p_rod0, p_rod1], radius=0.016, segs=6, cap_ends=True)
            bm_add_tube_path(
                bm_galv,
                [p_base - tan_dir * 0.055, p_base + tan_dir * 0.055],
                radius=0.030,
                segs=6,
                cap_ends=True,
            )
            for sgn in (-1.0, 1.0):
                bm_add_tube_path(
                    bm_galv,
                    [p_base + tan_dir * (sgn * 0.155), p_base + tan_dir * (sgn * 0.185)],
                    radius=0.026,
                    segs=6,
                    cap_ends=True,
                )

    # ------------------------------------------------------------------
    # 7. Conical Dark-Shingled Roof Cap (32 segs, stepped courses, rafter tails,
    #    roof access dormer & galvanized ventilator finial to exact Z=9.50m)
    # ------------------------------------------------------------------
    # Eave soffit overhang & 16 exposed radial rafter tails under eave
    bm_add_ring_annulus(bm_cedar_joists, TANK_R - 0.06, EAVE_R - 0.04, Z_TANK_TOP - 0.06, Z_TANK_TOP + 0.01, segs=32, bevel=0.0)
    for r_idx in range(16):
        ang = (2.0 * math.pi * r_idx) / 16.0
        rmid = (TANK_R + EAVE_R) * 0.5 - 0.02
        bm_add_box(
            bm_cedar_joists,
            EAVE_R - TANK_R + 0.06,
            0.055,
            0.075,
            rmid * math.cos(ang),
            rmid * math.sin(ang),
            Z_TANK_TOP - 0.05,
            bevel=0.0,
            rot_euler=(0.0, 0.0, ang),
        )
    # Dark-iron eave fascia drip-edge collar
    bm_add_ring_annulus(bm_iron, EAVE_R - 0.05, EAVE_R + 0.015, Z_TANK_TOP - 0.04, Z_TANK_TOP + 0.045, segs=32, bevel=0.008, outer_bevel_only=True)

    # Continuous 6-course stepped overlapping conical shingle roof shell (32 segments, watertight & lean!)
    bm_roof = bmesh.new()
    z_roof0 = Z_TANK_TOP + 0.02   # 7.90m
    z_roof1 = 9.22                # 9.22m (base of galvanized ventilator collar)
    r_roof0 = EAVE_R              # 2.50m
    r_roof1 = 0.28                # 0.28m
    n_courses = 6
    roof_prof = [(r_roof0 - 0.04, z_roof0 - 0.015)]
    for c_idx in range(n_courses):
        t0 = c_idx / n_courses
        t1 = (c_idx + 1) / n_courses
        zc0 = z_roof0 + (z_roof1 - z_roof0) * t0
        zc1 = z_roof0 + (z_roof1 - z_roof0) * t1
        rc0 = r_roof0 + (r_roof1 - r_roof0) * t0
        rc1 = r_roof0 + (r_roof1 - r_roof0) * t1
        roof_prof.append((rc0 + 0.022, zc0 - 0.012))
        roof_prof.append((rc0 + 0.022, zc0 + 0.012))
        roof_prof.append((rc1, zc1 + 0.008))
    roof_prof.append((0.12, z_roof1 + 0.008))
    roof_prof.append((0.12, z_roof0 - 0.015))
    bm_add_revolved_profile(bm_roof, roof_prof, cx=0.0, cy=0.0, segs=32, close_profile=True)

    # Hinged metal roof access hatch / dormer facing the access ladder (azimuth = -108 deg)
    ladder_ang = math.radians(-108.0)
    lad_rad = Vector((math.cos(ladder_ang), math.sin(ladder_ang), 0.0))
    lad_tan = Vector((-math.sin(ladder_ang), math.cos(ladder_ang), 0.0))
    hatch_r = 1.52
    hatch_z = z_roof0 + (z_roof1 - z_roof0) * ((r_roof0 - hatch_r) / (r_roof0 - r_roof1))
    slope_pitch = math.atan2(z_roof1 - z_roof0, r_roof0 - r_roof1)
    # Dormer flashing curb sitting cleanly into roof cone
    hx = hatch_r * math.cos(ladder_ang)
    hy = hatch_r * math.sin(ladder_ang)
    bm_add_box(bm_galv, 0.56, 0.62, 0.34, hx, hy, hatch_z + 0.04, bevel=0.014, bevel_segs=2, rot_euler=(0.0, 0.0, ladder_ang))
    # Sloped hinged steel hatch lid with overhang & handle
    lid_center = Vector((hx, hy, hatch_z + 0.22))
    bm_add_box(
        bm_iron,
        0.64,
        0.68,
        0.045,
        lid_center.x,
        lid_center.y,
        lid_center.z,
        bevel=0.010,
        bevel_segs=2,
        rot_euler=(0.0, slope_pitch * 0.45, ladder_ang),
    )
    # Roof hatch latch handle
    h_p = lid_center + lad_rad * 0.28 + Vector((0.0, 0.0, 0.02))
    bm_add_box(bm_galv, 0.04, 0.14, 0.04, h_p.x, h_p.y, h_p.z, bevel=0.005, bevel_segs=1, rot_euler=(0.0, 0.0, ladder_ang))

    # Galvanized conical ridge ventilator & finial tip at EXACT Z = 9.500m!
    vent_prof = [
        (0.02, 9.18),
        (0.36, 9.18),
        (0.36, 9.23),
        (0.24, 9.25),
        (0.24, 9.35),
        (0.38, 9.37),
        (0.38, 9.395),
        (0.06, 9.455),
        (0.045, 9.475),
        (0.025, 9.495),
        (0.005, Z_APEX),
    ]
    bm_add_revolved_profile(bm_galv, vent_prof, cx=0.0, cy=0.0, segs=32, close_profile=True)
    # 8 louver vent fins around ventilator neck
    for f_idx in range(8):
        fa = (2.0 * math.pi * f_idx) / 8.0
        bm_add_box(bm_iron, 0.08, 0.018, 0.11, 0.24 * math.cos(fa), 0.24 * math.sin(fa), 9.30, bevel=0.003, bevel_segs=1, rot_euler=(0.0, 0.0, fa))

    # ------------------------------------------------------------------
    # 8. Central Insulated Frost-Box Riser Pipe, Valves & Side Overflow Pipe
    # ------------------------------------------------------------------
    # Rooftop curb collar flange resting exact at Z = 0.00
    bm_add_cylinder(bm_iron, 0.48, 0.46, 0.10, 0.0, 0.0, 0.05, segs=28, bevel_rim=0.014)
    bm_add_cylinder(bm_galv, 0.36, 0.34, 0.12, 0.0, 0.0, 0.14, segs=28, bevel_rim=0.012)
    # Central insulated riser pipe clad in galvanized sheet metal (Z=0.14..3.70, 24 segs)
    bm_add_cylinder(bm_galv, 0.27, 0.27, 3.56, 0.0, 0.0, 1.92, segs=24, bevel_rim=0.010)
    # Flared top insulation boot meeting tank bottom
    bm_add_cylinder(bm_galv, 0.27, 0.38, 0.24, 0.0, 0.0, 3.56, segs=24, bevel_rim=0.010)
    # 6 galvanized clamping bands along frost-box insulation jacketing
    for bz in (0.55, 1.15, 1.72, 2.30, 2.88, 3.40):
        bm_add_ring_annulus(bm_iron, 0.265, 0.292, bz - 0.025, bz + 0.025, segs=24, bevel=0.0)

    # Parallel auxiliary steel drain / supply riser standpipe (clearly visible through front-right trestle bay!)
    px, py = 0.52, -0.06
    bm_add_cylinder(bm_iron, 0.15, 0.14, 0.08, px, py, 0.04, segs=24, bevel_rim=0.008)
    bm_add_cylinder(bm_iron, 0.075, 0.075, 3.60, px, py, 1.88, segs=24, bevel_rim=0.006)
    for fz in (0.50, 1.15, 1.72, 2.55, 3.30):
        bm_add_ring_annulus(bm_iron, 0.070, 0.125, fz - 0.022, fz + 0.022, cx=px, cy=py, segs=24, bevel=0.005, outer_bevel_only=True)
    # Pipe clamp ties connecting auxiliary pipe to main frost-box riser
    for cz in (1.15, 2.30, 3.15):
        bm_add_box(bm_iron, 0.44, 0.055, 0.065, px * 0.5, py * 0.5, cz, bevel=0.006, bevel_segs=1, rot_euler=(0.0, 0.0, math.atan2(py, px)))
    # Horizontal valve tee & prominent RED spoked gate-valve handwheel facing camera (-45 deg)!
    v_dir = Vector((0.62, -0.78, 0.0)).normalized()
    v_base = Vector((px, py, 1.24))
    bm_add_tube_path(bm_iron, [v_base, v_base + v_dir * 0.22], radius=0.068, segs=16, cap_ends=True)
    bm_add_valve_handwheel(bm_valve, bm_galv, v_base + v_dir * 0.36, v_dir, wheel_r=0.185, stem_len=0.15)
    # Second smaller valve near base
    v2_base = Vector((px, py, 0.62))
    bm_add_valve_handwheel(bm_valve, bm_galv, v2_base + v_dir * 0.24, v_dir, wheel_r=0.12, stem_len=0.12)

    # Exterior galvanized overflow pipe running down right silhouette edge (+22 deg)
    ov_ang = math.radians(22.0)
    ov_rad = Vector((math.cos(ov_ang), math.sin(ov_ang), 0.0))
    ov_r = TANK_R + 0.14
    ov_pts = [
        ov_rad * (TANK_R - 0.10) + Vector((0.0, 0.0, 7.58)),
        ov_rad * (ov_r - 0.05) + Vector((0.0, 0.0, 7.56)),
        ov_rad * ov_r + Vector((0.0, 0.0, 7.46)),
        ov_rad * ov_r + Vector((0.0, 0.0, 3.42)),
        ov_rad * 1.68 + Vector((0.0, 0.0, 3.15)),
        ov_rad * 1.68 + Vector((0.0, 0.0, 0.34)),
        ov_rad * 1.88 + Vector((0.0, 0.0, 0.18)),
    ]
    bm_add_tube_path(bm_galv, ov_pts, radius=0.058, segs=12, cap_ends=True)
    # Overflow pipe wall standoff brackets
    for bz in (7.10, 5.80, 4.45):
        bp = ov_rad * (TANK_R + 0.07) + Vector((0.0, 0.0, bz))
        bm_add_box(bm_iron, 0.18, 0.045, 0.05, bp.x, bp.y, bp.z, bevel=0.005, bevel_segs=1, rot_euler=(0.0, 0.0, ov_ang))

    # ------------------------------------------------------------------
    # 9. Steel Grated Service Landing Platform & Full Caged Access Ladder
    # ------------------------------------------------------------------
    # Ladder sits cleanly at azimuth -108 deg, radial offset r = 2.66m (clears 2.50m roof eave!)
    r_lad = 2.66
    lad_half_w = 0.24
    z_lad_top = 8.42
    # Service landing platform at Z = 3.50m bridging trestle girder out to ladder
    plat_r_in = 1.32
    plat_r_out = r_lad + 0.20
    plat_c = lad_rad * ((plat_r_in + plat_r_out) * 0.5) + Vector((0.0, 0.0, 3.52))
    bm_add_box(
        bm_iron,
        plat_r_out - plat_r_in,
        1.26,
        0.09,
        plat_c.x,
        plat_c.y,
        plat_c.z,
        bevel=0.010,
        bevel_segs=1,
        rot_euler=(0.0, 0.0, ladder_ang),
    )
    # Diagonal knee braces supporting service landing platform from trestle
    for side in (-0.48, 0.48):
        p_a = lad_rad * 1.48 + lad_tan * side + Vector((0.0, 0.0, 2.55))
        p_b = lad_rad * (plat_r_out - 0.12) + lad_tan * side + Vector((0.0, 0.0, 3.48))
        add_beam(f"landing_knee_{side:+.2f}", p_a, p_b, radius=0.028, mat=mat_dark_iron, segments=8)

    # Service platform safety guardrail posts & dual rails on the non-ladder side (+tan)
    for r_post in (plat_r_in + 0.12, plat_r_out - 0.10):
        p_base = lad_rad * r_post + lad_tan * 0.58 + Vector((0.0, 0.0, 3.56))
        bm_add_tube_path(bm_iron, [p_base, p_base + Vector((0.0, 0.0, 1.02))], radius=0.020, segs=8)
    for rz in (4.08, 4.56):
        p0 = lad_rad * (plat_r_in + 0.12) + lad_tan * 0.58 + Vector((0.0, 0.0, rz))
        p1 = lad_rad * (plat_r_out - 0.10) + lad_tan * 0.58 + Vector((0.0, 0.0, rz))
        bm_add_tube_path(bm_iron, [p0, p1], radius=0.018, segs=8)

    # Ladder base anchor pads resting exact at Z = 0.00m
    for side in (-lad_half_w, lad_half_w):
        p_foot = lad_rad * r_lad + lad_tan * side
        bm_add_box(bm_iron, 0.18, 0.18, 0.05, p_foot.x, p_foot.y, 0.025, bevel=0.006, bevel_segs=1, rot_euler=(0.0, 0.0, ladder_ang))
        # Vertical flat-bar steel ladder side stringer rising from Z=0.05m to Z=8.42m
        bm_add_box(
            bm_iron,
            0.068,
            0.024,
            z_lad_top - 0.05,
            p_foot.x,
            p_foot.y,
            (z_lad_top + 0.05) * 0.5,
            bevel=0.004,
            bevel_segs=1,
            rot_euler=(0.0, 0.0, ladder_ang),
        )
        # Curved swan-neck top grab rail looping over the roof eave toward the access dormer!
        p_neck_center = lad_rad * (r_lad - 0.28) + lad_tan * side + Vector((0.0, 0.0, z_lad_top))
        neck_arc = bm_add_arc_points(p_neck_center, lad_rad, Vector((0.0, 0.0, 1.0)), 0.28, 0.0, math.pi * 0.85, steps=6)
        neck_arc.append(lad_rad * (r_lad - 0.65) + lad_tan * side + Vector((0.0, 0.0, Z_TANK_TOP + 0.25)))
        bm_add_tube_path(bm_iron, neck_arc, radius=0.018, segs=6, cap_ends=True)

    # 27 horizontal steel rungs every 0.30m (Z = 0.30m .. 8.10m)
    for k in range(27):
        rz = 0.30 + k * 0.30
        p0 = lad_rad * r_lad - lad_tan * lad_half_w + Vector((0.0, 0.0, rz))
        p1 = lad_rad * r_lad + lad_tan * lad_half_w + Vector((0.0, 0.0, rz))
        bm_add_tube_path(bm_iron, [p0, p1], radius=0.015, segs=6, cap_ends=True)

    # Heavy standoff mounting brackets anchoring ladder to trestle and cedar tank
    for bz, r_anchor in ((1.72, 1.56), (3.52, 2.15), (5.05, TANK_R - 0.02), (6.60, TANK_R - 0.02), (7.75, TANK_R - 0.02)):
        for side in (-lad_half_w, lad_half_w):
            p0 = lad_rad * r_anchor + lad_tan * side + Vector((0.0, 0.0, bz))
            p1 = lad_rad * r_lad + lad_tan * side + Vector((0.0, 0.0, bz))
            bm_add_tube_path(bm_iron, [p0, p1], radius=0.020, segs=6, cap_ends=True)

    # Full OSHA Steel Safety Cage (Z = 2.40m to Z = 8.35m)
    cage_z_levels = [2.40, 3.25, 4.10, 4.95, 5.80, 6.65, 7.50, 8.35]
    cage_center_r = r_lad + 0.36
    cage_r = 0.38
    strap_angles = [-math.radians(65), -math.radians(32), 0.0, math.radians(32), math.radians(65)]
    strap_columns = [[] for _ in strap_angles]

    for idx_z, cz in enumerate(cage_z_levels):
        # Flared bottom entry hoop for authentic OSHA cage silhouette
        r_here = cage_r + (0.09 if idx_z == 0 else 0.0)
        c_pt = lad_rad * (cage_center_r + (0.04 if idx_z == 0 else 0.0)) + Vector((0.0, 0.0, cz))
        # Semicircular/U hoop connecting left rail -> outer arc -> right rail
        hoop_pts = [lad_rad * r_lad - lad_tan * lad_half_w + Vector((0.0, 0.0, cz))]
        arc = bm_add_arc_points(c_pt, lad_rad, lad_tan, r_here, -math.radians(108), math.radians(108), steps=10)
        hoop_pts.extend(arc)
        hoop_pts.append(lad_rad * r_lad + lad_tan * lad_half_w + Vector((0.0, 0.0, cz)))
        bm_add_tube_path(bm_iron, hoop_pts, radius=0.014, segs=6, cap_ends=True)

        for s_i, sa in enumerate(strap_angles):
            sp = c_pt + (lad_rad * math.cos(sa) + lad_tan * math.sin(sa)) * (r_here - 0.012)
            strap_columns[s_i].append(sp)

    # 5 continuous vertical steel cage straps running inside the hoops
    for col_pts in strap_columns:
        bm_add_tube_path(bm_iron, col_pts, radius=0.011, segs=6, cap_ends=True)

    # Convert all BMesh buckets to final scene meshes with ideal UV projections
    bm_to_object(
        "wt_cedar_barrel",
        bm_staves,
        mat_cedar,
        smooth_mode="curved_sides",
        uv_mode="cylindrical",
        uv_scale=0.35,
        uv_origin=(0.0, 0.0, Z_TANK_BOT),
        uv_cyl_repeat=2.0,
    )
    bm_to_object(
        "wt_cedar_joists_trim",
        bm_cedar_joists,
        mat_cedar,
        smooth_mode="flat",
        uv_mode="box",
        uv_scale=0.45,
    )
    bm_to_object(
        "wt_shingled_roof",
        bm_roof,
        mat_shingle,
        smooth_mode="curved_sides",
        uv_mode="conical",
        uv_scale=0.58,
        uv_origin=(0.0, 0.0, z_roof0),
        uv_cyl_repeat=3.0,
    )
    bm_to_object("wt_dark_iron_structure", bm_iron, mat_dark_iron, smooth_mode="auto", uv_mode="box", uv_scale=0.45)
    bm_to_object("wt_galv_fittings", bm_galv, mat_galv, smooth_mode="auto", uv_mode="box", uv_scale=0.50)
    bm_to_object("wt_valve_wheels", bm_valve, mat_valve_red, smooth_mode="all", uv_mode="box", uv_scale=0.80)

    report_scene_stats("water_tower")
    join_by_material_or_export(WATER_TOWER_GLB, render_png=WATER_TOWER_PNG)


# ===========================================================================
# ASSET 2: INDUSTRIAL ROOFTOP HVAC CHILLER UNIT (4.40m x 2.40m x 2.30m)
# ===========================================================================

def _bm_add_louver_bay(bm_frame, bm_coil, center_xy, normal_axis, bay_w, z0, z1, n_blades=11):
    """
    Add a deep recessed condenser intake bay with dark finned coil core,
    beveled perimeter surround bezel, vertical stiffener bars & true 3D angled louver blades.
    normal_axis: ('Y', -1), ('Y', +1), or ('X', -1)
    """
    axis, sgn = normal_axis
    bay_h = z1 - z0
    cz = (z0 + z1) * 0.5
    depth_recess = 0.11

    if axis == "Y":
        cx, face_y = center_xy
        # Recessed dark finned condenser coil backing + horizontal micro-ribs
        coil_y = face_y - sgn * depth_recess
        bm_add_box(bm_coil, bay_w - 0.04, 0.05, bay_h - 0.04, cx, coil_y, cz, bevel=0.004, bevel_segs=1)
        for r_i in range(6):
            rz = z0 + 0.10 + (bay_h - 0.20) * (r_i / 5.0)
            bm_add_box(bm_coil, bay_w - 0.08, 0.025, 0.018, cx, coil_y + sgn * 0.025, rz, bevel=0.0)
        # Beveled perimeter surround frame (4 bars)
        ft = 0.045
        fd = 0.075
        fy = face_y - sgn * (fd * 0.35)
        bm_add_box(bm_frame, bay_w, fd, ft, cx, fy, z1 - ft * 0.5, bevel=0.007, bevel_segs=1)
        bm_add_box(bm_frame, bay_w, fd, ft, cx, fy, z0 + ft * 0.5, bevel=0.007, bevel_segs=1)
        bm_add_box(bm_frame, ft, fd, bay_h, cx - bay_w * 0.5 + ft * 0.5, fy, cz, bevel=0.007, bevel_segs=1)
        bm_add_box(bm_frame, ft, fd, bay_h, cx + bay_w * 0.5 - ft * 0.5, fy, cz, bevel=0.007, bevel_segs=1)
        # 2 vertical internal tie bars
        for tx in (-bay_w * 0.18, bay_w * 0.18):
            bm_add_box(bm_frame, 0.022, 0.032, bay_h - 2 * ft, cx + tx, face_y - sgn * 0.045, cz, bevel=0.003, bevel_segs=1)
        # Angled downward-shedding louver blades (35 deg tilt, lean chamfer)
        inner_w = bay_w - 2 * ft - 0.01
        blade_pitch = (bay_h - 2 * ft - 0.04) / n_blades
        tilt = sgn * math.radians(-35.0)
        for i in range(n_blades):
            bz = z0 + ft + 0.02 + (i + 0.5) * blade_pitch
            bm_add_box(
                bm_frame,
                inner_w,
                0.085,
                0.015,
                cx,
                face_y - sgn * 0.028,
                bz,
                bevel=0.0,
                rot_euler=(tilt, 0.0, 0.0),
            )
    else:  # axis == "X"
        face_x, cy = center_xy
        coil_x = face_x - sgn * depth_recess
        bm_add_box(bm_coil, 0.05, bay_w - 0.04, bay_h - 0.04, coil_x, cy, cz, bevel=0.0)
        for r_i in range(6):
            rz = z0 + 0.10 + (bay_h - 0.20) * (r_i / 5.0)
            bm_add_box(bm_coil, 0.025, bay_w - 0.08, 0.018, coil_x + sgn * 0.025, cy, rz, bevel=0.0)
        ft = 0.045
        fd = 0.075
        fx = face_x - sgn * (fd * 0.35)
        bm_add_box(bm_frame, fd, bay_w, ft, fx, cy, z1 - ft * 0.5, bevel=0.007, bevel_segs=1)
        bm_add_box(bm_frame, fd, bay_w, ft, fx, cy, z0 + ft * 0.5, bevel=0.007, bevel_segs=1)
        bm_add_box(bm_frame, fd, ft, bay_h, fx, cy - bay_w * 0.5 + ft * 0.5, cz, bevel=0.007, bevel_segs=1)
        bm_add_box(bm_frame, fd, ft, bay_h, fx, cy + bay_w * 0.5 - ft * 0.5, cz, bevel=0.007, bevel_segs=1)
        for ty in (-bay_w * 0.22, bay_w * 0.22):
            bm_add_box(bm_frame, 0.032, 0.022, bay_h - 2 * ft, face_x - sgn * 0.045, cy + ty, cz, bevel=0.0)
        inner_w = bay_w - 2 * ft - 0.01
        blade_pitch = (bay_h - 2 * ft - 0.04) / n_blades
        tilt = sgn * math.radians(35.0)
        for i in range(n_blades):
            bz = z0 + ft + 0.02 + (i + 0.5) * blade_pitch
            bm_add_box(
                bm_frame,
                0.085,
                inner_w,
                0.015,
                face_x - sgn * 0.028,
                cy,
                bz,
                bevel=0.0,
                rot_euler=(0.0, tilt, 0.0),
            )


def _bm_add_fan_unit(bm_shroud, bm_dark, bm_bright, cx, cy, z_deck, z_top_guard, phase_deg=0.0):
    """
    Build a high-detail circular industrial rooftop chiller fan assembly:
    - Bolted flange ring + hollow venturi bellmouth shroud (28 segs)
    - Deep recessed dark fan plenum well
    - Finned electric motor hub on 4 spider struts
    - 5 pitched/twisted airfoil axial fan blades
    - Domed concentric steel wire safety guard reaching exact z_top_guard
    """
    segs = 28
    # 1. Bolted mounting flange base ring
    bm_add_ring_annulus(bm_shroud, 0.78, 0.90, z_deck - 0.01, z_deck + 0.035, cx=cx, cy=cy, segs=segs, bevel=0.008, outer_bevel_only=True)
    for b_i in range(12):
        ba = (2.0 * math.pi * b_i) / 12.0
        bm_add_cylinder(bm_bright, 0.016, 0.016, 0.024, cx + 0.85 * math.cos(ba), cy + 0.85 * math.sin(ba), z_deck + 0.042, segs=6)

    # 2. Hollow venturi bellmouth circular shroud (28 segments!)
    z_s0 = z_deck + 0.02
    z_s1 = z_top_guard - 0.065  # 2.235m
    shroud_prof = [
        (0.75, z_s0 - 0.14),   # recessed throat wall inside fan plenum
        (0.83, z_s0 - 0.14),
        (0.84, z_s0 + 0.02),
        (0.855, z_s1 - 0.05),
        (0.880, z_s1 - 0.015),  # flared rolled outer bellmouth rim
        (0.872, z_s1 + 0.006),
        (0.825, z_s1 + 0.008),
        (0.785, z_s1 - 0.018),
        (0.750, z_s0 + 0.04),
    ]
    bm_add_revolved_profile(bm_shroud, shroud_prof, cx=cx, cy=cy, segs=segs, close_profile=True)

    # Dark recessed circular fan well floor (sits cleanly inside recessed plenum at z_deck - 0.15)
    bm_add_cylinder(bm_dark, 0.755, 0.755, 0.03, cx, cy, z_deck - 0.14, segs=segs)

    # 3. Central finned electric motor hub + 4 radial tubular spider mount struts
    z_hub = z_deck + 0.09
    bm_add_cylinder(bm_shroud, 0.165, 0.155, 0.19, cx, cy, z_hub - 0.02, segs=24, bevel_rim=0.016)
    # Motor cooling fins & top shaft cap
    for k in range(3):
        fz = z_hub - 0.07 + k * 0.055
        bm_add_ring_annulus(bm_dark, 0.155, 0.180, fz - 0.008, fz + 0.008, cx=cx, cy=cy, segs=24, bevel=0.0)
    bm_add_cylinder(bm_bright, 0.045, 0.040, 0.04, cx, cy, z_hub + 0.09, segs=12, bevel_rim=0.006)

    for s_i in range(4):
        sa = math.radians(45.0 + s_i * 90.0)
        p0 = Vector((cx + 0.15 * math.cos(sa), cy + 0.15 * math.sin(sa), z_hub - 0.06))
        p1 = Vector((cx + 0.76 * math.cos(sa), cy + 0.76 * math.sin(sa), z_hub - 0.06))
        bm_add_tube_path(bm_shroud, [p0, p1], radius=0.018, segs=6, cap_ends=True)

    # 4. 5 Sculpted Pitched Airfoil Axial Fan Blades
    phase = math.radians(phase_deg)
    for b_i in range(5):
        ba = phase + (2.0 * math.pi * b_i) / 5.0
        rad_v = Vector((math.cos(ba), math.sin(ba), 0.0))
        tan_v = Vector((-math.sin(ba), math.cos(ba), 0.0))
        up_v = Vector((0.0, 0.0, 1.0))

        # Build swept/twisted 3-station blade (root collar -> mid paddle -> rounded tip)
        stations = [
            (0.155, 0.065, 0.016, math.radians(34.0)),
            (0.380, 0.155, 0.014, math.radians(27.0)),
            (0.620, 0.195, 0.011, math.radians(21.0)),
            (0.722, 0.145, 0.009, math.radians(18.0)),
        ]
        st_rings = []
        for r_st, chord, thick, pitch in stations:
            hc = chord * 0.5
            ht = thick * 0.5
            # Airfoil-like beveled 6-point cross-section in (tan, up) plane tilted by pitch
            c_p = math.cos(pitch)
            s_p = math.sin(pitch)
            local_pts = [
                (-hc, 0.0),
                (-hc * 0.45, ht),
                (hc * 0.45, ht),
                (hc, 0.0),
                (hc * 0.45, -ht),
                (-hc * 0.45, -ht),
            ]
            ring = []
            base_pt = Vector((cx, cy, z_hub + 0.02)) + rad_v * r_st
            for lx, lz in local_pts:
                tx = lx * c_p - lz * s_p
                tz = lx * s_p + lz * c_p
                ring.append(bm_bright.verts.new(base_pt + tan_v * tx + up_v * tz))
            st_rings.append(ring)

        b_faces = []
        for si in range(len(st_rings) - 1):
            r0 = st_rings[si]
            r1 = st_rings[si + 1]
            for j in range(6):
                jn = (j + 1) % 6
                b_faces.append(bm_bright.faces.new([r0[j], r0[jn], r1[jn], r1[j]]))
        b_faces.append(bm_bright.faces.new(list(reversed(st_rings[0]))))
        b_faces.append(bm_bright.faces.new(st_rings[-1]))
        bmesh.ops.recalc_face_normals(bm_bright, faces=b_faces)

    # 5. Domed Concentric Wire Fan Safety Grille reaching EXACT z_top_guard (2.300m)
    wire_r = 0.0075
    # 4 concentric dome rings
    dome_rings = [
        (0.77, z_s1 + 0.008),
        (0.58, z_s1 + 0.032),
        (0.39, z_s1 + 0.049),
        (0.20, z_s1 + 0.058),
    ]
    for dr, dz in dome_rings:
        ring_prof = [
            (dr - wire_r, dz),
            (dr, dz - wire_r),
            (dr + wire_r, dz),
            (dr, dz + wire_r),
        ]
        bm_add_revolved_profile(bm_bright, ring_prof, cx=cx, cy=cy, segs=segs, close_profile=True)

    # Central domed guard cap reaching exact z_top_guard
    bm_add_cylinder(bm_bright, 0.068, 0.052, 0.016, cx, cy, z_top_guard - 0.008, segs=18, bevel_rim=0.004)

    # 8 radial arched wire spider ribs (lean 4-pt arch, 6 tube segs on 7.5mm wire)
    for r_i in range(8):
        ra = (2.0 * math.pi * r_i) / 8.0
        ca, sa = math.cos(ra), math.sin(ra)
        pts = [
            (cx + 0.85 * ca, cy + 0.85 * sa, z_s1),
            (cx + 0.58 * ca, cy + 0.58 * sa, z_s1 + 0.034),
            (cx + 0.28 * ca, cy + 0.28 * sa, z_s1 + 0.055),
            (cx + 0.05 * ca, cy + 0.05 * sa, z_top_guard - 0.006),
        ]
        bm_add_tube_path(bm_bright, pts, radius=wire_r, segs=6, cap_ends=True)


def build_hvac_chiller():
    print("\n=== Building Asset 2: Industrial Rooftop HVAC Chiller (4.40m x 2.40m x 2.30m) ===")
    clear_scene()

    # Lean, Film-Reference PBR Materials (tex_size=256, crisp galvanized & slate surfaces)
    mat_galv = make_pbr_material(
        "hvac_galv_body",
        pattern="concrete_deck",
        base_rgb=(0.56, 0.59, 0.62),
        accent_rgb=(0.35, 0.38, 0.41),
        roughness=0.38,
        metallic=0.78,
        tex_size=256,
        uv_scale=1.0,
    )
    mat_slate = make_pbr_material(
        "hvac_frame_slate",
        pattern="dark_steel",
        base_rgb=(0.22, 0.26, 0.30),
        accent_rgb=(0.12, 0.14, 0.16),
        roughness=0.46,
        metallic=0.68,
        tex_size=256,
        uv_scale=1.0,
    )
    mat_dark = make_pbr_material(
        "hvac_dark_coil",
        pattern="dark_steel",
        base_rgb=(0.09, 0.10, 0.12),
        accent_rgb=(0.04, 0.04, 0.05),
        roughness=0.72,
        metallic=0.35,
        tex_size=256,
        uv_scale=1.0,
    )
    mat_copper = make_pbr_material(
        "hvac_copper",
        pattern="copper_patina",
        base_rgb=(0.74, 0.39, 0.21),
        accent_rgb=(0.40, 0.27, 0.18),
        roughness=0.30,
        metallic=0.92,
        tex_size=256,
        uv_scale=1.0,
    )
    mat_bright = make_pbr_material(
        "hvac_steel_bright",
        pattern="dark_steel",
        base_rgb=(0.70, 0.73, 0.76),
        accent_rgb=(0.48, 0.50, 0.53),
        roughness=0.26,
        metallic=0.88,
        tex_size=256,
        uv_scale=1.0,
    )
    mat_safety = make_pbr_material(
        "hvac_safety_accent",
        pattern="car_paint",
        base_rgb=(0.78, 0.15, 0.11),
        accent_rgb=(0.42, 0.08, 0.06),
        roughness=0.34,
        metallic=0.22,
        tex_size=256,
        uv_scale=1.0,
    )

    bm_galv = bmesh.new()
    bm_slate = bmesh.new()
    bm_dark = bmesh.new()
    bm_copper = bmesh.new()
    bm_bright = bmesh.new()
    bm_safety = bmesh.new()

    # Exact target envelope: X in [-2.20, +2.20] (4.40m), Y in [-1.20, +1.20] (2.40m), Z in [0.00, 2.30] (2.30m)
    X_MIN = -2.20
    X_MAX = 2.20
    X_CAB_END = 1.66     # Main enclosed cabinet runs X = -2.18 .. +1.66; +1.66..+2.20 is open piping header bay!
    Y_CAB = 1.15         # Main cabinet half-width (bezel/junction box brings exact Y to +/-1.20)
    Z_SKID_TOP = 0.22
    Z_DECK = 1.92
    Z_MAX = 2.30

    # ------------------------------------------------------------------
    # 1. Anti-Vibration Isolators & Heavy Steel Base Skid Rails (Z=0.00..0.22m)
    # ------------------------------------------------------------------
    for ix in (-1.94, -0.24, 1.94):
        for iy in (-1.04, 1.04):
            # Thick neoprene vibration isolator pad resting exact at Z = 0.00
            bm_add_box(bm_dark, 0.28, 0.24, 0.045, ix, iy, 0.0225, bevel=0.008, bevel_segs=1)
            # Spring isolator steel housing + bolts
            bm_add_box(bm_slate, 0.22, 0.19, 0.055, ix, iy, 0.0725, bevel=0.008, bevel_segs=1)
            bm_add_cylinder(bm_bright, 0.018, 0.018, 0.024, ix - 0.08, iy, 0.052, segs=6)
            bm_add_cylinder(bm_bright, 0.018, 0.018, 0.024, ix + 0.08, iy, 0.052, segs=6)

    # Twin longitudinal heavy C-channel steel base skid rails (exact X = -2.20 .. +2.20!)
    for sy in (-1.06, 1.06):
        bm_add_c_channel(
            bm_slate,
            (X_MIN, sy, 0.15),
            (X_MAX, sy, 0.15),
            width=0.14,
            depth=0.14,
            flange_t=0.022,
            web_t=0.020,
            open_dir=(0.0, -1.0 if sy > 0 else 1.0, 0.0),
        )
        # Corner crane lifting lug eyes welded onto skid ends
        for lx in (X_MIN + 0.14, X_MAX - 0.14):
            bm_add_box(bm_bright, 0.12, 0.032, 0.09, lx, sy + (0.08 if sy > 0 else -0.08), 0.15, bevel=0.006, bevel_segs=1)

    # 5 transverse base cross-bolster beams + solid drip pan floor
    for bx in (-2.12, -1.08, -0.04, 1.02, 2.12):
        bm_add_box(bm_slate, 0.12, 2.02, 0.12, bx, 0.0, 0.15, bevel=0.010, bevel_segs=1)
    bm_add_box(bm_slate, 4.30, 2.16, 0.045, 0.0, 0.0, Z_SKID_TOP - 0.01, bevel=0.008, bevel_segs=1)

    # ------------------------------------------------------------------
    # 2. Multi-Layered Beveled Galvanized Steel Cabinet Frame (Z=0.22..1.92m)
    # ------------------------------------------------------------------
    cab_cx = (-2.18 + X_CAB_END) * 0.5
    cab_len = X_CAB_END - (-2.18)

    # Inner recessed sealed cabinet core (recessed behind outer louvers & frame, stops at Z=1.76 so fan wells are deep!)
    bm_add_box(bm_galv, cab_len - 0.24, (Y_CAB - 0.12) * 2.0, 1.54, cab_cx, 0.0, Z_SKID_TOP + 0.77, bevel=0.018, bevel_segs=2)
    # Solid mechanical bulkhead panel separating cabinet from +X piping bay
    bm_add_box(bm_galv, 0.08, Y_CAB * 2.0 - 0.06, Z_DECK - Z_SKID_TOP - 0.04, X_CAB_END - 0.04, 0.0, (Z_SKID_TOP + Z_DECK) * 0.5, bevel=0.014, bevel_segs=2)

    # Vertical heavy corner structural posts (cabinet 4 corners + 2 open stanchions framing +X manifold bay)
    for px in (-2.12, X_CAB_END - 0.04, X_MAX - 0.06):
        for py in (-Y_CAB + 0.04, Y_CAB - 0.04):
            bm_add_box(bm_slate, 0.12, 0.12, Z_DECK - Z_SKID_TOP, px, py, (Z_SKID_TOP + Z_DECK) * 0.5, bevel=0.014, bevel_segs=2)

    # Top & bottom perimeter cabinet structural cornice & sill rails (framing full 4.40m silhouette!)
    for sy in (-Y_CAB + 0.04, Y_CAB - 0.04):
        bm_add_box(bm_slate, 4.38, 0.12, 0.11, 0.0, sy, Z_DECK - 0.045, bevel=0.014, bevel_segs=2)
        bm_add_box(bm_slate, 4.38, 0.12, 0.09, 0.0, sy, Z_SKID_TOP + 0.045, bevel=0.012, bevel_segs=2)
    for sx in (-2.12, X_CAB_END - 0.04, X_MAX - 0.06):
        bm_add_box(bm_slate, 0.12, Y_CAB * 2.0, 0.11, sx, 0.0, Z_DECK - 0.045, bevel=0.014, bevel_segs=2)
    # Bottom end sill beams
    bm_add_box(bm_slate, 0.12, Y_CAB * 2.0, 0.09, -2.12, 0.0, Z_SKID_TOP + 0.045, bevel=0.012, bevel_segs=2)

    # Intermediate vertical structural mullions separating Bays A, B, C on both long sides (+/-Y)
    for mx in (-0.82, 0.48):
        for sy in (-Y_CAB + 0.03, Y_CAB - 0.03):
            bm_add_box(bm_slate, 0.10, 0.10, Z_DECK - Z_SKID_TOP - 0.14, mx, sy, (Z_SKID_TOP + Z_DECK) * 0.5, bevel=0.012, bevel_segs=2)

    # Upper beveled overhanging rainwater cornice deck around the two circular fan wells
    # Build perimeter top deck strips cleanly leaving the two recessed fan pits open!
    fan1_x = -1.18
    fan2_x = 0.68
    deck_z = Z_DECK - 0.02
    # Outer side strips along Y
    for sy in (-0.99, 0.99):
        bm_add_box(bm_galv, cab_len + 0.02, 0.34, 0.06, cab_cx, sy, deck_z, bevel=0.010, bevel_segs=1)
    # Left, middle, right deck bridges around the two circular fan openings
    bm_add_box(bm_galv, 0.24, 1.72, 0.06, -2.07, 0.0, deck_z, bevel=0.010, bevel_segs=1)
    bm_add_box(bm_galv, 0.30, 1.72, 0.06, -0.25, 0.0, deck_z, bevel=0.010, bevel_segs=1)
    bm_add_box(bm_galv, 0.22, 1.72, 0.06, 1.56, 0.0, deck_z, bevel=0.010, bevel_segs=1)
    # Corner diagonal gusset deck fillers so top looks 100% solid around both circular shrouds
    for fx in (fan1_x, fan2_x):
        for sx in (-1, 1):
            for sy in (-1, 1):
                bm_add_box(bm_galv, 0.26, 0.26, 0.05, fx + sx * 0.72, sy * 0.72, deck_z - 0.005, bevel=0.008, bevel_segs=1, rot_euler=(0.0, 0.0, math.radians(45)))

    # ------------------------------------------------------------------
    # 3. Recessed Angled Louvered Intake Grilles & Beveled Service Doors
    # ------------------------------------------------------------------
    z_bay0 = Z_SKID_TOP + 0.11
    z_bay1 = Z_DECK - 0.11
    # Both long sides (+/-Y): Bay A & Bay B are large angled-louver condenser intake grilles
    for sgn in (-1, 1):
        face_y = sgn * (Y_CAB + 0.02)
        _bm_add_louver_bay(bm_galv, bm_dark, (-1.47, face_y), ("Y", sgn), bay_w=1.18, z0=z_bay0, z1=z_bay1, n_blades=11)
        _bm_add_louver_bay(bm_galv, bm_dark, (-0.17, face_y), ("Y", sgn), bay_w=1.18, z0=z_bay0, z1=z_bay1, n_blades=11)

        # Bay C (X = +0.55..+1.58): Beveled double compressor service access doors with hinges & T-latches
        # Inset slightly on -Y face so the weatherproof NEMA control cabinet fits within exact Y=-1.20m!
        door_cx = 1.07
        door_w = 0.49
        door_h = z_bay1 - z_bay0 - 0.04
        door_cz = (z_bay0 + z_bay1) * 0.5
        door_y_off = (Y_CAB - 0.09) if sgn < 0 else (Y_CAB - 0.015)
        for side_d in (-1, 1):
            dcx = door_cx + side_d * (door_w * 0.5 + 0.012)
            bm_add_box(bm_galv, door_w, 0.055, door_h, dcx, sgn * door_y_off, door_cz, bevel=0.012, bevel_segs=1)
            # Stamped upper louver vent slots on service door
            for sv in range(4):
                bm_add_box(bm_dark, door_w - 0.14, 0.015, 0.022, dcx, sgn * (door_y_off + 0.029), z_bay1 - 0.16 - sv * 0.055)
            # Barrel hinges on outer vertical edges
            hx = dcx + side_d * (door_w * 0.5 - 0.01)
            for hz in (z_bay0 + 0.25, z_bay1 - 0.25):
                bm_add_cylinder(bm_bright, 0.014, 0.014, 0.085, hx, sgn * (door_y_off + 0.031), hz, segs=8)
            # Chrome T-handle cam latch near center seam
            lx = dcx - side_d * (door_w * 0.5 - 0.06)
            bm_add_box(bm_bright, 0.032, 0.035, 0.09, lx, sgn * (door_y_off + 0.037), door_cz, bevel=0.005, bevel_segs=1)
            bm_add_box(bm_bright, 0.075, 0.020, 0.022, lx, sgn * (door_y_off + 0.053), door_cz, bevel=0.004, bevel_segs=1)

    # -X end intake louvered grille (full width between corner posts!)
    _bm_add_louver_bay(bm_galv, bm_dark, (-2.18, 0.0), ("X", -1), bay_w=1.96, z0=z_bay0, z1=z_bay1, n_blades=11)

    # ------------------------------------------------------------------
    # 4. Dual Top Circular Fan Shrouds (28 segs) with 5-Blade Fans & Wire Guards
    # ------------------------------------------------------------------
    _bm_add_fan_unit(bm_slate, bm_dark, bm_bright, fan1_x, 0.0, Z_DECK, Z_MAX, phase_deg=14.0)
    _bm_add_fan_unit(bm_slate, bm_dark, bm_bright, fan2_x, 0.0, Z_DECK, Z_MAX, phase_deg=52.0)

    # ------------------------------------------------------------------
    # 5. Exposed +X Mechanical Header Bay: Insulated Steel Manifolds,
    #    Evaporator Barrel, Copper Refrigerant Piping & Valve Handwheels
    # ------------------------------------------------------------------
    # Horizontal cylindrical insulated evaporator / header drum nestled in lower +X bay
    evap_x = 1.88
    evap_z = 0.54
    bm_add_cylinder(bm_dark, 0.21, 0.21, 1.48, evap_x, -0.04, evap_z, segs=24, bevel_rim=0.035, rot_euler=(math.pi * 0.5, 0.0, 0.0))
    # Aluminum jacketing straps + steel cradle saddles supporting evaporator drum
    for sy in (-0.56, 0.0, 0.48):
        bm_add_cylinder(bm_bright, 0.222, 0.222, 0.04, evap_x, sy, evap_z, segs=24, rot_euler=(math.pi * 0.5, 0.0, 0.0))
    for sy in (-0.48, 0.40):
        bm_add_box(bm_slate, 0.26, 0.07, 0.24, evap_x, sy, 0.32, bevel=0.008, bevel_segs=1)

    # Twin heavy insulated chilled-water supply & return steel manifolds (r=0.092, 24 segs)
    for m_idx, (my, z_exit) in enumerate(((-0.56, 1.44), (0.36, 1.24))):
        # Swept elbow from cabinet bulkhead out into header bay and down to evaporator/base
        arc_elbow = bm_add_arc_points(
            (1.74, my, z_exit - 0.14),
            (0.0, 0.0, 1.0),
            (1.0, 0.0, 0.0),
            0.14,
            0.0,
            math.pi * 0.5,
            steps=5,
        )
        pipe_pts = [Vector((1.62, my, z_exit))] + arc_elbow + [Vector((evap_x, my, evap_z + 0.18))]
        bm_add_tube_path(bm_dark, pipe_pts, radius=0.092, segs=24, cap_ends=True)
        # Galvanized bolted circular pipe flanges + insulation rings
        for fz in (0.86, 1.18 if m_idx == 0 else 1.00):
            bm_add_ring_annulus(bm_bright, 0.088, 0.140, fz - 0.020, fz + 0.020, cx=evap_x, cy=my, segs=24, bevel=0.005, outer_bevel_only=True)
        # Horizontal stub connection with bolted end flange pointing toward +X cleanly BELOW the valve wheel
        z_stub = z_exit - 0.44
        bm_add_tube_path(bm_slate, [(evap_x, my, z_stub), (2.10, my, z_stub)], radius=0.068, segs=20, cap_ends=True)
        bm_add_cylinder(
            bm_bright,
            0.115,
            0.115,
            0.030,
            2.10,
            my,
            z_stub,
            segs=24,
            bevel_rim=0.005,
            rot_euler=(0.0, math.pi * 0.5, 0.0),
        )
        # Prominent RED spoked industrial gate-valve handwheel cleanly ABOVE the stub flange (zero overlap!)
        v_norm = Vector((1.0, -0.35 if m_idx == 0 else 0.12, 0.0)).normalized()
        z_valve = z_exit - 0.19
        bm_add_valve_handwheel(
            bm_safety,
            bm_bright,
            Vector((evap_x, my, z_valve)) + v_norm * 0.22,
            v_norm,
            wheel_r=0.130,
            stem_len=0.14,
        )

    # Multi-tube oxidized COPPER refrigerant suction/discharge manifold + vertical filter-drier receiver!
    # Vertical copper/brass receiver cylinder at (1.90, 0.78, Z=0.82..1.48)
    bm_add_cylinder(bm_copper, 0.115, 0.115, 0.62, 1.90, 0.78, 1.15, segs=24, bevel_rim=0.028)
    bm_add_ring_annulus(bm_slate, 0.112, 0.132, 0.96, 1.00, cx=1.90, cy=0.78, segs=24, bevel=0.004, outer_bevel_only=True)
    bm_add_ring_annulus(bm_slate, 0.112, 0.132, 1.30, 1.34, cx=1.90, cy=0.78, segs=24, bevel=0.004, outer_bevel_only=True)

    # Upper copper discharge header running across +X bulkhead with smooth curved drops
    cu_pts_1 = [
        (1.62, -0.82, 1.66),
        (1.86, -0.82, 1.66),
        (1.92, -0.78, 1.62),
        (1.92, 0.72, 1.62),
        (1.90, 0.78, 1.56),
        (1.90, 0.78, 1.44),
    ]
    bm_add_tube_path(bm_copper, cu_pts_1, radius=0.044, segs=16, cap_ends=True)

    # Secondary copper liquid return line looping from receiver bottom across to compressor bay
    cu_pts_2 = [
        (1.90, 0.78, 0.86),
        (1.90, 0.78, 0.72),
        (1.84, 0.70, 0.68),
        (1.84, -0.18, 0.68),
        (1.80, -0.24, 0.74),
        (1.80, -0.24, 1.10),
        (1.62, -0.24, 1.10),
    ]
    bm_add_tube_path(bm_copper, cu_pts_2, radius=0.032, segs=14, cap_ends=True)

    # Third thinner copper equalizer loop on front-right (-Y/+X) for high-detail silhouette
    cu_pts_3 = [
        (1.62, -0.86, 1.24),
        (1.82, -0.86, 1.24),
        (1.86, -0.82, 1.18),
        (1.86, -0.82, 0.56),
        (1.82, -0.76, 0.54),
        (1.62, -0.76, 0.54),
    ]
    bm_add_tube_path(bm_copper, cu_pts_3, radius=0.028, segs=12, cap_ends=True)

    # Brass/bright hex union nuts along copper runs
    for ux, uy, uz in ((1.86, -0.82, 0.90), (1.92, -0.12, 1.62), (1.92, 0.42, 1.62), (1.84, 0.25, 0.68)):
        bm_add_cylinder(bm_bright, 0.056, 0.056, 0.055, ux, uy, uz, segs=6)

    # ------------------------------------------------------------------
    # 6. Weatherproof Electrical Control Cabinet & Junction Box (-Y Hero Face)
    # ------------------------------------------------------------------
    # Main NEMA-4X control enclosure seated in Bay C recess (exact front at Y = -1.200m!)
    jb_x = 1.08
    jb_w = 0.68
    jb_d = 0.14
    jb_y = -1.075  # back=-1.005 inside recessed Bay C, front=-1.145, disconnect throw lever hits exact Y=-1.200m!
    jb_z0 = 0.66
    jb_z1 = 1.56
    jb_cz = (jb_z0 + jb_z1) * 0.5
    bm_add_box(bm_slate, jb_w, jb_d, jb_z1 - jb_z0, jb_x, jb_y, jb_cz, bevel=0.014, bevel_segs=2)
    # Recessed beveled hinged control door face
    bm_add_box(bm_galv, jb_w - 0.05, 0.026, (jb_z1 - jb_z0) - 0.05, jb_x, jb_y - jb_d * 0.5 - 0.005, jb_cz, bevel=0.008, bevel_segs=1)
    # Sloped overhanging rain drip hood reaching Y = -1.196m
    bm_add_box(bm_slate, jb_w + 0.04, jb_d + 0.045, 0.040, jb_x, jb_y - 0.020, jb_z1 + 0.018, bevel=0.008, bevel_segs=1, rot_euler=(math.radians(-10), 0.0, 0.0))
    # Hinges & quarter-turn chrome latches
    for hz in (jb_z0 + 0.16, jb_cz, jb_z1 - 0.16):
        bm_add_cylinder(bm_bright, 0.012, 0.012, 0.06, jb_x - jb_w * 0.5 + 0.015, jb_y - jb_d * 0.5 - 0.016, hz, segs=8)
    for lz in (jb_z0 + 0.24, jb_z1 - 0.24):
        bm_add_box(bm_bright, 0.028, 0.020, 0.06, jb_x + jb_w * 0.5 - 0.05, jb_y - jb_d * 0.5 - 0.020, lz, bevel=0.004, bevel_segs=1)
    # Recessed diagnostic LCD bezel & status pilot lights
    bm_add_box(bm_dark, 0.24, 0.022, 0.16, jb_x - 0.12, jb_y - jb_d * 0.5 - 0.018, jb_z1 - 0.22, bevel=0.005, bevel_segs=1)
    for k, px_led in enumerate((-0.20, -0.12, -0.04)):
        bm_add_cylinder(
            bm_safety if k == 0 else bm_bright,
            0.018,
            0.014,
            0.020,
            jb_x + px_led,
            jb_y - jb_d * 0.5 - 0.022,
            jb_z1 - 0.37,
            segs=10,
            rot_euler=(math.pi * 0.5, 0.0, 0.0),
        )
    # Industrial rotary safety disconnect switch box + bright red L-shaped throw lever (front exact Y = -1.200m!)
    bm_add_box(bm_dark, 0.13, 0.028, 0.18, jb_x + 0.17, jb_y - jb_d * 0.5 - 0.020, jb_cz + 0.06, bevel=0.005, bevel_segs=1)
    bm_add_box(bm_safety, 0.032, 0.038, 0.12, jb_x + 0.17, jb_y - jb_d * 0.5 - 0.036, jb_cz + 0.09, bevel=0.004, bevel_segs=1)
    # High-voltage warning nameplate
    bm_add_box(bm_safety, 0.18, 0.012, 0.09, jb_x - 0.12, jb_y - jb_d * 0.5 - 0.020, jb_z0 + 0.20, bevel=0.003, bevel_segs=1)

    # Lower secondary weatherproof electrical splice junction box
    sj_x = 0.68
    sj_y = -1.10
    bm_add_box(bm_slate, 0.24, 0.12, 0.30, sj_x, sj_y, 0.44, bevel=0.010, bevel_segs=1)
    bm_add_box(bm_galv, 0.21, 0.020, 0.27, sj_x, sj_y - 0.065, 0.44, bevel=0.005, bevel_segs=1)

    # Swept galvanized EMT electrical conduits routing cleanly between junction boxes, frame & top fans
    emt_1 = [
        (sj_x, sj_y, 0.58),
        (sj_x, sj_y, 0.92),
        (sj_x + 0.06, sj_y, 0.96),
        (jb_x - jb_w * 0.5, jb_y, 0.96),
    ]
    bm_add_tube_path(bm_bright, emt_1, radius=0.020, segs=8, cap_ends=True)

    emt_2 = [
        (jb_x + jb_w * 0.5, jb_y, 1.38),
        (1.62, jb_y, 1.38),
        (1.68, jb_y + 0.06, 1.38),
        (1.68, -0.96, 1.38),
        (1.68, -0.96, 1.78),
        (1.48, -0.96, 1.82),
    ]
    bm_add_tube_path(bm_bright, emt_2, radius=0.022, segs=8, cap_ends=True)

    emt_3 = [
        (jb_x + jb_w * 0.5, jb_y, 1.18),
        (1.62, jb_y, 1.18),
        (1.68, -0.96, 1.18),
        (1.68, -0.96, 0.30),
        (1.86, -0.96, 0.26),
    ]
    bm_add_tube_path(bm_bright, emt_3, radius=0.018, segs=8, cap_ends=True)

    # Convert all BMesh buckets to final scene objects
    bm_to_object("hvac_galv_panels", bm_galv, mat_galv, smooth_mode="auto", uv_mode="box", uv_scale=0.55)
    bm_to_object("hvac_slate_frame_shrouds", bm_slate, mat_slate, smooth_mode="auto", uv_mode="box", uv_scale=0.55)
    bm_to_object("hvac_dark_coils_lagging", bm_dark, mat_dark, smooth_mode="auto", uv_mode="box", uv_scale=0.70)
    bm_to_object("hvac_copper_manifolds", bm_copper, mat_copper, smooth_mode="all", uv_mode="box", uv_scale=0.90)
    bm_to_object("hvac_bright_fans_guards", bm_bright, mat_bright, smooth_mode="auto", uv_mode="box", uv_scale=0.80)
    bm_to_object("hvac_safety_valves_accents", bm_safety, mat_safety, smooth_mode="auto", uv_mode="box", uv_scale=0.90)

    report_scene_stats("hvac_chiller")
    join_by_material_or_export(HVAC_CHILLER_GLB, render_png=HVAC_CHILLER_PNG)


def main():
    build_water_tower()
    build_hvac_chiller()
    print("\n[ALL DONE] Both Film-Reference NYC Rooftop Props exported and rendered cleanly.")


if __name__ == "__main__":
    main()
