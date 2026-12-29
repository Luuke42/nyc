r"""
Film-Reference 1:1 Architectural 3D Asset Builder: One World Trade Center (Freedom Tower)
Height: Exact 541.3m (Z = 0.0m ground base -> Z = 541.3m FAA beacon pinnacle)
Footprint: 61.0m x 61.0m cubic podium -> 8-isosceles-triangle chamfered antiprism shaft
           -> mid-height octagon (Z=238m) -> 45-deg rotated ~45m crown parapet (Z=417m)
           -> 32-seg brushed-steel communication ring (Z=417..425m)
           -> tapered cable-stay broadcast spire + beacon + red FAA warning light (Z=541.3m).

Output:
  - C:\Users\roese\Documents\Modding\super-hero-new-york\public\assets\landmarks\one_wtc.glb
  - C:\Users\roese\Documents\Modding\super-hero-new-york\blender_assets\renders\one_wtc.png
"""
import math
import os
import sys

sys.path.insert(0, r"C:\Users\roese\Documents\Modding\super-hero-new-york\blender_assets")
from _common import *  # noqa: E402, F401, F403

# ---------------------------------------------------------------------------
# Exact Architectural Constants (meters, Blender Z-up)
# ---------------------------------------------------------------------------
Z_GROUND = 0.0
Z_PLAZA_STEP1 = 0.45
Z_PLAZA_STEP2 = 0.90
Z_LOBBY_TOP = 15.50
Z_PODIUM_TOP = 58.00

Z_SKY_LOBBY_BOT = 250.00
Z_SKY_LOBBY_TOP = 255.00
Z_MECH1_BOT = 348.00
Z_MECH1_TOP = 356.00
Z_OBS_BOT = 382.00
Z_OBS_TOP = 400.00
Z_MECH2_BOT = 400.00
Z_MECH2_TOP = 408.00
Z_PARAPET_TOP = 417.00

Z_RING_BOT = 417.80
Z_RING_TOP = 425.00
Z_SPIRE_TOP = 541.30

A_BOT = 30.50       # 61.0m x 61.0m exact base square half-width
R_TOP = 30.35       # 45-deg rotated top square corner radius (subtle 0.15m inward taper)
C_BOT_DIAG = 0.68   # Crisp miter truncation at base corners (eliminates 0-area pinch)
C_TOP_FLAT = 0.62   # Crisp corner flat at top apexes (keeps all 8 facets 100% planar)

SQRT2 = math.sqrt(2.0)
INV_SQRT2 = 1.0 / SQRT2

# Outward XY unit normals for the 8 facets (CCW order starting East)
FACET_NORMALS_2D = [
    (1.0, 0.0),               # 0: East upward triangle
    (INV_SQRT2, INV_SQRT2),   # 1: NE downward chamfer triangle
    (0.0, 1.0),               # 2: North upward triangle
    (-INV_SQRT2, INV_SQRT2),  # 3: NW downward chamfer triangle
    (-1.0, 0.0),              # 4: West upward triangle
    (-INV_SQRT2, -INV_SQRT2), # 5: SW downward chamfer triangle
    (0.0, -1.0),              # 6: South upward triangle
    (INV_SQRT2, -INV_SQRT2),  # 7: SE downward chamfer triangle
]


def antiprism_ring(z: float, inset: float = 0.0):
    """
    Compute the exact 8-vertex CCW horizontal ring of One WTC's chamfered antiprism
    at elevation z (Z_PODIUM_TOP..Z_PARAPET_TOP) with uniform perpendicular face inset.
    """
    t = max(0.0, min(1.0, (z - Z_PODIUM_TOP) / (Z_PARAPET_TOP - Z_PODIUM_TOP)))
    d_card = (1.0 - t) * A_BOT + t * R_TOP - inset

    d_diag_bot = A_BOT * SQRT2 - C_BOT_DIAG
    d_diag_top = (R_TOP + C_TOP_FLAT) * INV_SQRT2
    d_diag = (1.0 - t) * d_diag_bot + t * d_diag_top - inset

    s_diag = d_diag * SQRT2
    c = max(0.06, s_diag - d_card)
    d = max(c + 0.06, d_card)

    return [
        Vector((d, -c, z)),   # v0 (SE side of East face)
        Vector((d, c, z)),    # v1 (NE side of East face)
        Vector((c, d, z)),    # v2 (NE side of North face)
        Vector((-c, d, z)),   # v3 (NW side of North face)
        Vector((-d, c, z)),   # v4 (NW side of West face)
        Vector((-d, -c, z)),  # v5 (SW side of West face)
        Vector((-c, -d, z)),  # v6 (SW side of South face)
        Vector((c, -d, z)),   # v7 (SE side of South face)
    ]


# ---------------------------------------------------------------------------
# Lean High-Quality Mesh & UV Builders
# ---------------------------------------------------------------------------
def assign_facade_uv(me, u_scale: float = 0.095, v_scale: float = 0.036):
    """
    Assign crisp architectural planar UVs aligned to each polygon's horizontal tangent
    and world Z height so mullions/spandrels align horizontally across both cardinal
    AND 45-degree chamfer facets with zero diagonal distortion.
    """
    if not me.uv_layers:
        me.uv_layers.new(name="UVMap")
    uv_data = me.uv_layers.active.data
    verts = me.vertices
    for poly in me.polygons:
        n = poly.normal
        if abs(n.z) > 0.85:
            for li in poly.loop_indices:
                v = verts[me.loops[li].vertex_index].co
                uv_data[li].uv = (v.x * u_scale, v.y * u_scale)
        else:
            tx = -n.y
            ty = n.x
            t_len = math.hypot(tx, ty)
            if t_len < 1e-6:
                tx, ty = 1.0, 0.0
            else:
                tx /= t_len
                ty /= t_len
            for li in poly.loop_indices:
                v = verts[me.loops[li].vertex_index].co
                u = (v.x * tx + v.y * ty) * u_scale
                vv = v.z * v_scale
                uv_data[li].uv = (u, vv)


def assign_cylindrical_uv(me, u_tiles: float = 4.0, v_scale: float = 0.08):
    """
    Assign continuous cylindrical UVs around Z-axis for smooth rotational meshes
    (comm ring, spire mast, beacon rings, spheres) so vertices stay welded across
    all 24-32 smooth radial segments instead of splitting at every face!
    """
    if not me.uv_layers:
        me.uv_layers.new(name="UVMap")
    uv_data = me.uv_layers.active.data
    verts = me.vertices
    for poly in me.polygons:
        loop_indices = list(poly.loop_indices)
        us = []
        vs = []
        for li in loop_indices:
            v = verts[me.loops[li].vertex_index].co
            ang = math.atan2(v.y, v.x)  # [-pi, pi]
            u = (ang / (2.0 * math.pi) + 0.5) * u_tiles
            us.append(u)
            vs.append(v.z * v_scale)
        # Fix wrap seam if polygon straddles the -pi/+pi discontinuity
        if max(us) - min(us) > u_tiles * 0.5:
            us = [u + u_tiles if u < u_tiles * 0.5 else u for u in us]
        for li, u, vv in zip(loop_indices, us, vs):
            uv_data[li].uv = (u, vv)


def finalize_bmesh_object(
    name: str,
    bm,
    mat,
    smooth: bool = False,
    u_scale: float = 0.08,
    v_scale: float = 0.08,
    cylindrical_uv: bool = False,
):
    """Convert bmesh to linked Blender object with clean outward normals and architectural UVs."""
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    obj = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(obj)
    obj.data.materials.append(mat)
    if smooth:
        for p in me.polygons:
            p.use_smooth = True
    if cylindrical_uv:
        assign_cylindrical_uv(me, u_tiles=4.0, v_scale=v_scale)
    else:
        assign_facade_uv(me, u_scale=u_scale, v_scale=v_scale)
    me.update()
    return obj


def _merge_bm(dst, src):
    """Copy all vertices and faces from src bmesh into dst bmesh cleanly (no orphan verts)."""
    src.verts.index_update()
    vmap = [dst.verts.new(v.co) for v in src.verts]
    for f in src.faces:
        try:
            dst.faces.new([vmap[v.index] for v in f.verts])
        except ValueError:
            pass


def bm_add_beveled_box(bm, size, center, bevel=0.06, segs=1, rot_euler=(0.0, 0.0, 0.0)):
    """Add a crisp architectural chamfered/beveled box directly into bm."""
    tmp = bmesh.new()
    bmesh.ops.create_cube(tmp, size=1.0)
    bmesh.ops.scale(tmp, vec=Vector(size), verts=tmp.verts)
    if bevel > 0.0:
        b = min(bevel, min(size) * 0.28)
        bmesh.ops.bevel(
            tmp,
            geom=list(tmp.edges),
            offset=b,
            segments=segs,
            profile=0.5,
            affect="EDGES",
            clamp_overlap=True,
        )
    rot_m = Euler(rot_euler, "XYZ").to_matrix().to_4x4()
    xform = Matrix.Translation(Vector(center)) @ rot_m
    bmesh.ops.transform(tmp, matrix=xform, verts=tmp.verts)
    _merge_bm(bm, tmp)
    tmp.free()


def bm_add_box_beam(bm, p0, p1, width, thickness=None):
    """Add a structural steel rectangular box-section beam (HSS girder) between p0 and p1."""
    if thickness is None:
        thickness = width
    v0 = Vector(p0)
    v1 = Vector(p1)
    diff = v1 - v0
    length = diff.length
    if length < 1e-4:
        return
    mid = (v0 + v1) * 0.5
    quat = Vector((0.0, 0.0, 1.0)).rotation_difference(diff.normalized())
    tmp = bmesh.new()
    bmesh.ops.create_cube(tmp, size=1.0)
    bmesh.ops.scale(tmp, vec=Vector((width, thickness, length)), verts=tmp.verts)
    xform = Matrix.Translation(mid) @ quat.to_matrix().to_4x4()
    bmesh.ops.transform(tmp, matrix=xform, verts=tmp.verts)
    _merge_bm(bm, tmp)
    tmp.free()


def bm_add_cylinder(bm, r1, r2, depth, center, segments=32, bevel=0.0, rot_euler=(0.0, 0.0, 0.0), cap_ends=True):
    """Add a smooth cylinder/frustum (>=24 segments on curved forms) directly into bm."""
    tmp = bmesh.new()
    bmesh.ops.create_cone(
        tmp,
        cap_ends=cap_ends,
        cap_tris=False,
        segments=max(24, segments),
        radius1=r1,
        radius2=r2,
        depth=depth,
    )
    if bevel > 0.0 and cap_ends:
        rim_edges = [e for e in tmp.edges if abs(e.verts[0].co.z - e.verts[1].co.z) < 1e-4]
        if rim_edges:
            bmesh.ops.bevel(
                tmp,
                geom=rim_edges,
                offset=min(bevel, min(r1, r2) * 0.25, depth * 0.25),
                segments=1,
                profile=0.5,
                affect="EDGES",
                clamp_overlap=True,
            )
    rot_m = Euler(rot_euler, "XYZ").to_matrix().to_4x4()
    xform = Matrix.Translation(Vector(center)) @ rot_m
    bmesh.ops.transform(tmp, matrix=xform, verts=tmp.verts)
    _merge_bm(bm, tmp)
    tmp.free()


def bm_add_tube_between(bm, p0, p1, radius, segments=24, cap_ends=False):
    """Add a smooth cylindrical cable/pipe (>=24 segments) between 3D points p0 and p1."""
    v0 = Vector(p0)
    v1 = Vector(p1)
    diff = v1 - v0
    length = diff.length
    if length < 1e-4:
        return
    mid = (v0 + v1) * 0.5
    quat = Vector((0.0, 0.0, 1.0)).rotation_difference(diff.normalized())
    tmp = bmesh.new()
    bmesh.ops.create_cone(
        tmp,
        cap_ends=cap_ends,
        cap_tris=False,
        segments=max(24, segments),
        radius1=radius,
        radius2=radius,
        depth=length,
    )
    xform = Matrix.Translation(mid) @ quat.to_matrix().to_4x4()
    bmesh.ops.transform(tmp, matrix=xform, verts=tmp.verts)
    _merge_bm(bm, tmp)
    tmp.free()


def bm_add_ring_annulus(bm, r_inner, r_outer, z0, z1, segments=32, bevel=0.06):
    """Add a hollow circular structural ring (annulus, >=24 segs) with crisp beveled rims."""
    segs = max(24, segments)
    tmp = bmesh.new()
    bi, bo, ti, to = [], [], [], []
    for i in range(segs):
        ang = (2.0 * math.pi * i) / segs
        ca, sa = math.cos(ang), math.sin(ang)
        bi.append(tmp.verts.new((ca * r_inner, sa * r_inner, z0)))
        bo.append(tmp.verts.new((ca * r_outer, sa * r_outer, z0)))
        ti.append(tmp.verts.new((ca * r_inner, sa * r_inner, z1)))
        to.append(tmp.verts.new((ca * r_outer, sa * r_outer, z1)))
    for i in range(segs):
        j = (i + 1) % segs
        tmp.faces.new([bo[i], bo[j], to[j], to[i]])
        tmp.faces.new([ti[i], ti[j], bi[j], bi[i]])
        tmp.faces.new([to[i], to[j], ti[j], ti[i]])
        tmp.faces.new([bi[i], bi[j], bo[j], bo[i]])
    bmesh.ops.recalc_face_normals(tmp, faces=tmp.faces)
    if bevel > 0.0:
        rim_edges = [e for e in tmp.edges if abs(e.verts[0].co.z - e.verts[1].co.z) < 1e-4]
        if rim_edges:
            b = min(bevel, (r_outer - r_inner) * 0.24, (z1 - z0) * 0.24)
            bmesh.ops.bevel(
                tmp,
                geom=rim_edges,
                offset=b,
                segments=1,
                profile=0.5,
                affect="EDGES",
                clamp_overlap=True,
            )
    _merge_bm(bm, tmp)
    tmp.free()


def bm_add_torus(bm, major_r, minor_r, z_center, major_segs=32, minor_segs=10):
    """Add a smooth circular torus ring (32 major segs) centered at (0, 0, z_center)."""
    mj = max(24, major_segs)
    mn = max(6, minor_segs)
    rings = []
    for i in range(mj):
        phi = (2.0 * math.pi * i) / mj
        cp, sp = math.cos(phi), math.sin(phi)
        ring = []
        for j in range(mn):
            th = (2.0 * math.pi * j) / mn
            r = major_r + minor_r * math.cos(th)
            z = z_center + minor_r * math.sin(th)
            ring.append(bm.verts.new((r * cp, r * sp, z)))
        rings.append(ring)
    for i in range(mj):
        inext = (i + 1) % mj
        for j in range(mn):
            jnext = (j + 1) % mn
            bm.faces.new([rings[i][j], rings[inext][j], rings[inext][jnext], rings[i][jnext]])


def bm_add_uv_sphere(bm, radius, center, u_segs=24, v_segs=12):
    """Add a smooth UV sphere (>=24 u_segs) directly into bm."""
    tmp = bmesh.new()
    bmesh.ops.create_uvsphere(
        tmp,
        u_segments=max(24, u_segs),
        v_segments=max(10, v_segs),
        radius=radius,
    )
    bmesh.ops.transform(tmp, matrix=Matrix.Translation(Vector(center)), verts=tmp.verts)
    _merge_bm(bm, tmp)
    tmp.free()


def bm_add_loft_ring_band(bm, ring0, ring1, cap_bottom=False, cap_top=False):
    """Loft a quad band between two 8-vertex CCW rings ring0 (lower) and ring1 (upper)."""
    n = len(ring0)
    v0 = [bm.verts.new(p) for p in ring0]
    v1 = [bm.verts.new(p) for p in ring1]
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new([v0[i], v0[j], v1[j], v1[i]])
    if cap_bottom:
        bm.faces.new(list(reversed(v0)))
    if cap_top:
        bm.faces.new(v1)


def bm_add_hollow_ring_slice(bm, outer0, outer1, inner0, inner1, include_inner=True):
    """Create a solid polygonal ring ledge/band between outer0..outer1 and inner0..inner1."""
    n = len(outer0)
    vo0 = [bm.verts.new(p) for p in outer0]
    vo1 = [bm.verts.new(p) for p in outer1]
    vi0 = [bm.verts.new(p) for p in inner0]
    vi1 = [bm.verts.new(p) for p in inner1]
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new([vo0[i], vo0[j], vo1[j], vo1[i]])  # outer
        if include_inner:
            bm.faces.new([vi1[i], vi1[j], vi0[j], vi0[i]])  # inner
        bm.faces.new([vo1[i], vo1[j], vi1[j], vi1[i]])  # top
        bm.faces.new([vi0[i], vi0[j], vo0[j], vo0[i]])  # bottom


def bm_add_swept_profile(bm, p0: Vector, p1: Vector, normal_out: Vector, profile_2d, closed=True):
    """Sweep a 2D profile [(right_off, out_off), ...] linearly from p0 to p1."""
    axis = (p1 - p0).normalized()
    n_out = normal_out.normalized()
    n_perp = (n_out - axis * n_out.dot(axis)).normalized()
    right = axis.cross(n_perp).normalized()
    v0 = [bm.verts.new(p0 + right * px + n_perp * py) for px, py in profile_2d]
    v1 = [bm.verts.new(p1 + right * px + n_perp * py) for px, py in profile_2d]
    m = len(profile_2d)
    edge_count = m if closed else (m - 1)
    for i in range(edge_count):
        j = (i + 1) % m
        bm.faces.new([v0[i], v0[j], v1[j], v1[i]])
    if closed:
        bm.faces.new(list(reversed(v0)))
        bm.faces.new(v1)


# ---------------------------------------------------------------------------
# Materials (Film-Reference PBR, crisp tiling, compact packed PNGs)
# ---------------------------------------------------------------------------
def build_materials():
    mats = {}
    # 1. Dark Manhattan charcoal granite (plinth, plaza steps, monumental lobby piers)
    mats["granite"] = make_pbr_material(
        "OneWTC_Granite",
        pattern="granite",
        base_rgb=(0.14, 0.15, 0.18),
        accent_rgb=(0.07, 0.08, 0.10),
        roughness=0.50,
        metallic=0.06,
        tex_size=256,
        uv_scale=1.0,
    )
    # 2. Bright brushed architectural stainless steel (chamfer ribs, parapet, comm ring, spire)
    mats["stainless"] = make_pbr_material(
        "OneWTC_BrushedStainless",
        pattern="art_deco_steel",
        base_rgb=(0.80, 0.84, 0.89),
        accent_rgb=(0.58, 0.63, 0.70),
        roughness=0.20,
        metallic=0.92,
        tex_size=128,
        uv_scale=1.0,
    )
    # 3. Iconic High-Reflectance Blue-Silver Low-Iron Sky Glass with sleek blue-slate mullions
    #    & subtle architectural office floor glow!
    mats["curtain_glass"] = make_pbr_material(
        "OneWTC_CurtainGlass",
        pattern="curtain_glass",
        base_rgb=(0.44, 0.68, 0.90),
        accent_rgb=(0.24, 0.38, 0.54),
        roughness=0.07,
        metallic=0.78,
        emissive_rgb=(0.88, 0.93, 1.0),
        emissive_strength=0.20,
        tex_size=256,
        uv_scale=1.0,
    )
    # 4. Podium crystalline prismatic laminated glass fins (high-spec silver-ice sheen)
    mats["prism_glass"] = make_pbr_material(
        "OneWTC_PrismGlass",
        pattern="car_paint",
        base_rgb=(0.64, 0.78, 0.92),
        accent_rgb=(0.86, 0.92, 0.98),
        roughness=0.08,
        metallic=0.72,
        tex_size=128,
        uv_scale=1.0,
    )
    # 5. Recessed grand lobbies & One World Observatory panoramic lit glazing
    mats["lobby_glass"] = make_pbr_material(
        "OneWTC_LobbyObservatoryGlass",
        pattern="curtain_glass",
        base_rgb=(0.34, 0.56, 0.76),
        accent_rgb=(0.20, 0.30, 0.42),
        roughness=0.09,
        metallic=0.58,
        emissive_rgb=(1.0, 0.88, 0.66),
        emissive_strength=1.05,
        tex_size=256,
        uv_scale=1.0,
    )
    # 6. Anodized slate-blue architectural steel (mechanical louvers, plenum backing, roof deck, cables)
    mats["dark_steel"] = make_pbr_material(
        "OneWTC_DarkSteel",
        pattern="dark_steel",
        base_rgb=(0.22, 0.28, 0.36),
        accent_rgb=(0.12, 0.16, 0.22),
        roughness=0.30,
        metallic=0.80,
        tex_size=128,
        uv_scale=1.0,
    )
    # 7. Glowing architectural white-ice-blue beacon LED (comm ring crown + spire lantern)
    mats["beacon_cyan"] = make_pbr_material(
        "OneWTC_BeaconCyan",
        pattern="gold_flame",
        base_rgb=(0.84, 0.96, 1.0),
        accent_rgb=(0.66, 0.90, 1.0),
        roughness=0.14,
        metallic=0.10,
        emissive_rgb=(0.76, 0.95, 1.0),
        emissive_strength=5.5,
        tex_size=64,
        uv_scale=1.0,
    )
    # 8. FAA Red Aircraft Warning Beacon at exact 541.3m pinnacle
    mats["faa_red"] = make_pbr_material(
        "OneWTC_FAA_Red",
        pattern="gold_flame",
        base_rgb=(1.0, 0.12, 0.08),
        accent_rgb=(0.90, 0.05, 0.04),
        roughness=0.16,
        metallic=0.10,
        emissive_rgb=(1.0, 0.08, 0.04),
        emissive_strength=9.5,
        tex_size=64,
        uv_scale=1.0,
    )
    return mats


# ---------------------------------------------------------------------------
# Section 1: Podium (Z = 0.0 .. 58.0m, 61m x 61m)
# ---------------------------------------------------------------------------
def build_podium(mats):
    bm_granite = bmesh.new()
    bm_stainless = bmesh.new()
    bm_dark = bmesh.new()
    bm_prism = bmesh.new()
    bm_lobby = bmesh.new()

    # 1A. Stepped Dark Granite Plaza Plinth (Z = 0.0 .. 0.90m)
    bm_add_beveled_box(bm_granite, (64.4, 64.4, Z_PLAZA_STEP1), (0, 0, Z_PLAZA_STEP1 * 0.5), bevel=0.07, segs=1)
    bm_add_beveled_box(
        bm_granite,
        (63.0, 63.0, Z_PLAZA_STEP2 - Z_PLAZA_STEP1),
        (0, 0, (Z_PLAZA_STEP1 + Z_PLAZA_STEP2) * 0.5),
        bevel=0.07,
        segs=1,
    )

    # Architectural WTC chamfered granite anti-ram security bollards along plaza perimeter
    bollard_pos = [-25.0, -17.0, -9.0, 9.0, 17.0, 25.0]
    for bp in bollard_pos:
        for sx, sy in ((bp, -31.65), (bp, 31.65), (31.65, bp), (-31.65, bp)):
            bm_add_beveled_box(bm_granite, (0.52, 0.52, 0.92), (sx, sy, Z_PLAZA_STEP1 + 0.46), bevel=0.05, segs=1)
            bm_add_beveled_box(bm_stainless, (0.54, 0.54, 0.10), (sx, sy, Z_PLAZA_STEP1 + 0.95), bevel=0.0, segs=0)

    # 1B. Monumental Granite Corner Piers & Recessed Lobby Surrounds (Z = 0.90 .. 15.50m)
    lobby_h = Z_LOBBY_TOP - Z_PLAZA_STEP2
    lobby_cz = (Z_PLAZA_STEP2 + Z_LOBBY_TOP) * 0.5
    bm_add_beveled_box(bm_dark, (54.4, 54.4, lobby_h), (0, 0, lobby_cz), bevel=0.0, segs=0)

    # 4 corner granite bastions (13.4m x 13.4m) framing the 34.2m wide recessed lobbies
    pier_w = 13.4
    pier_off = A_BOT - pier_w * 0.5
    for sx in (-1, 1):
        for sy in (-1, 1):
            cx, cy = sx * pier_off, sy * pier_off
            bm_add_beveled_box(bm_granite, (pier_w, pier_w, lobby_h), (cx, cy, lobby_cz), bevel=0.14, segs=1)
            # Horizontal brushed-stainless architectural reveal bands on corner piers
            for rz in (4.5, 8.2, 11.9):
                bm_add_beveled_box(
                    bm_stainless,
                    (pier_w + 0.18, pier_w + 0.18, 0.18),
                    (cx, cy, rz),
                    bevel=0.0,
                    segs=0,
                )

    # Recessed lobby granite header lintels + stainless soffit fascia (Z = 13.8 .. 15.6m)
    bm_add_beveled_box(bm_granite, (61.0, 61.0, 1.85), (0, 0, 14.68), bevel=0.10, segs=1)
    bm_add_beveled_box(bm_stainless, (61.36, 61.36, 0.36), (0, 0, 15.62), bevel=0.05, segs=1)

    # 1C. Grand Recessed Cable-Net Entry Lobbies & Cantilevered Glass Canopies (all 4 facades)
    lobby_span = 34.0
    lobby_recess = 2.6
    lobby_glass_h = 13.0
    lobby_glass_cz = Z_PLAZA_STEP2 + lobby_glass_h * 0.5

    for side_idx in range(4):
        ang = side_idx * math.pi * 0.5
        rot_e = (0.0, 0.0, ang)
        rot_m = Euler(rot_e, "XYZ").to_matrix()

        def _loc(lx, ly, lz):
            return rot_m @ Vector((lx, ly, lz))

        y_glass = -(A_BOT - lobby_recess)
        bm_add_beveled_box(bm_lobby, (lobby_span, 0.28, lobby_glass_h), _loc(0.0, y_glass, lobby_glass_cz), bevel=0.0, rot_euler=rot_e)

        # Cable-net vertical brushed-stainless mullions (13 sleek vertical fins)
        n_mull = 12
        for mi in range(n_mull + 1):
            mx = -lobby_span * 0.5 + (mi / n_mull) * lobby_span
            bm_add_beveled_box(
                bm_stainless,
                (0.16, 0.42, lobby_glass_h),
                _loc(mx, y_glass - 0.14, lobby_glass_cz),
                bevel=0.0,
                rot_euler=rot_e,
            )
        # Horizontal stainless transoms
        for tz in (4.8, 9.2, 12.8):
            bm_add_beveled_box(
                bm_stainless,
                (lobby_span, 0.36, 0.20),
                _loc(0.0, y_glass - 0.12, tz),
                bevel=0.0,
                rot_euler=rot_e,
            )

        # Grand central curved revolving glass entry vestibule (24-seg smooth drum)
        bm_add_cylinder(bm_stainless, 1.85, 1.85, 0.24, _loc(0.0, y_glass - 0.72, 3.92), segments=24, bevel=0.0)
        bm_add_cylinder(bm_prism, 1.72, 1.72, 2.90, _loc(0.0, y_glass - 0.72, Z_PLAZA_STEP2 + 1.45), segments=24, bevel=0.0, cap_ends=False)
        # Flanking double glass entry portals
        for rx in (-6.5, 6.5):
            bm_add_beveled_box(bm_stainless, (3.2, 0.9, 0.24), _loc(rx, y_glass - 0.45, 3.92), bevel=0.04, segs=1, rot_euler=rot_e)

        # Cantilevered Brushed-Stainless & Glass Entry Canopy (Z = 5.20m)
        canopy_w = 24.4
        canopy_d = 4.6
        y_canopy = y_glass - canopy_d * 0.5
        bm_add_beveled_box(
            bm_stainless,
            (canopy_w, canopy_d, 0.36),
            _loc(0.0, y_canopy, 5.20),
            bevel=0.06,
            segs=1,
            rot_euler=rot_e,
        )
        bm_add_beveled_box(
            bm_prism,
            (canopy_w - 0.9, canopy_d - 0.8, 0.42),
            _loc(0.0, y_canopy, 5.22),
            bevel=0.0,
            rot_euler=rot_e,
        )
        # 5 Diagonal stainless structural steel tie-rod hangers
        for hx in (-10.0, -5.0, 0.0, 5.0, 10.0):
            p_anchor = _loc(hx, y_glass - 0.10, 10.6)
            p_tip = _loc(hx, y_glass - canopy_d + 0.45, 5.36)
            bm_add_box_beam(bm_stainless, p_anchor, p_tip, width=0.11)

    # 1D. Podium Cubic Cladding Core + Horizontal Louver Backing (Z = 15.6 .. 56.2m)
    pod_core_h = 56.2 - 15.6
    pod_core_cz = (15.6 + 56.2) * 0.5
    bm_add_beveled_box(bm_dark, (59.5, 59.5, pod_core_h), (0, 0, pod_core_cz), bevel=0.0, segs=0)

    # Crisp horizontal architectural shadow louver slats behind prismatic glass fins
    z_slat = 17.0
    while z_slat < 55.5:
        bm_add_beveled_box(bm_dark, (60.20, 60.20, 0.28), (0, 0, z_slat), bevel=0.0, segs=0)
        z_slat += 2.15

    # Horizontal Brushed-Stainless Tier Belt Rails wrapping the 61m podium cube
    tier_breaks = [15.8, 25.8, 35.8, 45.8, 56.0]
    for tb in tier_breaks:
        bm_add_beveled_box(bm_stainless, (61.36, 61.36, 0.36), (0, 0, tb), bevel=0.06, segs=1)

    # 4 Mitered Brushed-Stainless Vertical Corner Chamfer Channels (Z = 15.5 .. 58.0m)
    corner_profile = [
        (-0.78, 0.0),
        (-0.52, 0.56),
        (0.52, 0.56),
        (0.78, 0.0),
    ]
    for sx, sy in ((1, -1), (1, 1), (-1, 1), (-1, -1)):
        p0 = Vector((sx * (A_BOT - 0.34), sy * (A_BOT - 0.34), Z_LOBBY_TOP))
        p1 = Vector((sx * (A_BOT - 0.34), sy * (A_BOT - 0.34), Z_PODIUM_TOP))
        bm_add_swept_profile(bm_stainless, p0, p1, Vector((sx, sy, 0.0)), corner_profile, closed=False)

    # 1E. Hundreds of Crisp Vertical Prismatic Glass Fin Louvers (ALL 4 FACADES!)
    # 44 full-height crystalline triangular-prism fins/side x 4 sides = 176 continuous faceted fins
    # cleanly framed by the 5 brushed-stainless horizontal tier belt rails!
    n_fins = 44
    span = 58.4
    fin_half_w = 0.44
    fin_depth = 0.64

    for side_idx in range(4):
        ang = side_idx * math.pi * 0.5
        rot_m = Euler((0.0, 0.0, ang), "XYZ").to_matrix()
        out_dir = rot_m @ Vector((0.0, -1.0, 0.0))
        tan_dir = rot_m @ Vector((1.0, 0.0, 0.0))

        for fi in range(n_fins):
            u_pos = -span * 0.5 + ((fi + 0.5) / n_fins) * span
            # Alternating subtle prismatic ridge angle creates real 1 WTC crystalline shimmer!
            ridge_skew = 0.12 if (fi % 2 == 0) else -0.12
            base_c = out_dir * (A_BOT - 0.32) + tan_dir * u_pos

            # Crisp 3-point chevron prism (2 front-facing angled crystal facets -> zero hidden back bloat!)
            pts_2d = [
                (-fin_half_w, 0.0),
                (ridge_skew, fin_depth),
                (fin_half_w, 0.0),
            ]
            v_bot = [
                bm_prism.verts.new(base_c + tan_dir * px + out_dir * py + Vector((0, 0, 15.85)))
                for px, py in pts_2d
            ]
            v_top = [
                bm_prism.verts.new(base_c + tan_dir * px + out_dir * py + Vector((0, 0, 55.95)))
                for px, py in pts_2d
            ]
            bm_prism.faces.new([v_bot[0], v_bot[1], v_top[1], v_top[0]])
            bm_prism.faces.new([v_bot[1], v_bot[2], v_top[2], v_top[1]])
            bm_prism.faces.new([v_top[0], v_top[1], v_top[2]])
            bm_prism.faces.new([v_bot[2], v_bot[1], v_bot[0]])

    # 1F. Podium Crown Mechanical Shadow Reveal & Stainless Datum Belt (Z = 56.0 .. 58.2m)
    bm_add_beveled_box(bm_dark, (59.2, 59.2, 1.35), (0, 0, 56.68), bevel=0.0, segs=0)
    bm_add_beveled_box(bm_stainless, (61.58, 61.58, 0.85), (0, 0, 57.78), bevel=0.14, segs=1)

    finalize_bmesh_object("OneWTC_Podium_Granite", bm_granite, mats["granite"], smooth=False, u_scale=0.12, v_scale=0.12)
    finalize_bmesh_object("OneWTC_Podium_Stainless", bm_stainless, mats["stainless"], smooth=False, u_scale=0.14, v_scale=0.14)
    finalize_bmesh_object("OneWTC_Podium_DarkCore", bm_dark, mats["dark_steel"], smooth=False, u_scale=0.12, v_scale=0.12)
    finalize_bmesh_object("OneWTC_Podium_PrismFins", bm_prism, mats["prism_glass"], smooth=False, u_scale=0.16, v_scale=0.08)
    finalize_bmesh_object("OneWTC_Podium_Lobbies", bm_lobby, mats["lobby_glass"], smooth=False, u_scale=0.08, v_scale=0.05)


# ---------------------------------------------------------------------------
# Section 2: Iconic 8-Triangle Chamfered Antiprism Shaft & Crown (Z = 58 .. 417m)
# ---------------------------------------------------------------------------
def _add_clipped_facet_mullions(bm_ribs, z_bot, z_top, step_m=7.6, fin_w=0.16, fin_proj=0.18):
    """
    Add crisp 3D vertical brushed-stainless structural mullions across all 8 antiprism facets
    between z_bot and z_top, clipped cleanly to each facet's exact triangular/trapezoidal edges.
    """
    r_bot = antiprism_ring(z_bot, inset=0.0)
    r_top = antiprism_ring(z_top, inset=0.0)

    for f_idx in range(8):
        nx, ny = FACET_NORMALS_2D[f_idx]
        n_out = Vector((nx, ny, 0.0))
        tan = Vector((-ny, nx, 0.0))

        a0, b0 = r_bot[f_idx], r_bot[(f_idx + 1) % 8]
        a1, b1 = r_top[f_idx], r_top[(f_idx + 1) % 8]

        u_a0, u_b0 = a0.dot(tan), b0.dot(tan)
        u_a1, u_b1 = a1.dot(tan), b1.dot(tan)

        u_min = min(u_a0, u_a1)
        u_max = max(u_b0, u_b1)
        k_max = int(max(abs(u_min), abs(u_max)) / step_m)
        for k in range(-k_max, k_max + 1):
            u = k * step_m
            margin = 1.05
            t_lo = 0.0
            t_hi = 1.0

            da = u_a1 - u_a0
            rhs_a = u - u_a0 - margin
            if abs(da) < 1e-6:
                if rhs_a < 0.0:
                    continue
            elif da > 0.0:
                t_hi = min(t_hi, rhs_a / da)
            else:
                t_lo = max(t_lo, rhs_a / da)

            db = u_b1 - u_b0
            rhs_b = u - u_b0 + margin
            if abs(db) < 1e-6:
                if rhs_b > 0.0:
                    continue
            elif db > 0.0:
                t_lo = max(t_lo, rhs_b / db)
            else:
                t_hi = min(t_hi, rhs_b / db)

            if t_hi - t_lo < 0.025:
                continue

            def _pt_on_facet(t_val):
                pa = a0.lerp(a1, t_val)
                pb = b0.lerp(b1, t_val)
                ua = pa.dot(tan)
                ub = pb.dot(tan)
                if abs(ub - ua) < 1e-6:
                    return pa
                s_val = (u - ua) / (ub - ua)
                return pa.lerp(pb, s_val)

            p0 = _pt_on_facet(t_lo)
            p1 = _pt_on_facet(t_hi)
            # Open 3-face extruded fin (zero hidden back face!)
            prof = [
                (-fin_w * 0.5, -0.02),
                (-fin_w * 0.32, fin_proj),
                (fin_w * 0.32, fin_proj),
                (fin_w * 0.5, -0.02),
            ]
            bm_add_swept_profile(bm_ribs, p0, p1, n_out, prof, closed=False)


def _add_mechanical_louver_band(bm_dark, bm_stainless, z_bot, z_top, inset=0.72, n_louvers=6):
    """Build a recessed 8-gon mechanical louver floor band with crisp brushed-stainless louver blades."""
    # Recessed dark-steel plenum backing wall
    bm_add_loft_ring_band(
        bm_dark,
        antiprism_ring(z_bot, inset=inset),
        antiprism_ring(z_top, inset=inset),
    )
    # Top and bottom stainless shadow soffit / drip-edge ledges
    bm_add_hollow_ring_slice(
        bm_stainless,
        antiprism_ring(z_bot, inset=-0.14),
        antiprism_ring(z_bot + 0.38, inset=-0.14),
        antiprism_ring(z_bot, inset=inset + 0.12),
        antiprism_ring(z_bot + 0.38, inset=inset + 0.12),
        include_inner=False,
    )
    bm_add_hollow_ring_slice(
        bm_stainless,
        antiprism_ring(z_top - 0.38, inset=-0.14),
        antiprism_ring(z_top, inset=-0.14),
        antiprism_ring(z_top - 0.38, inset=inset + 0.12),
        antiprism_ring(z_top, inset=inset + 0.12),
        include_inner=False,
    )
    # Stacked 3D sloped anodized blue-slate steel architectural louver blades (framed by stainless drip ledges!)
    h_span = (z_top - 0.58) - (z_bot + 0.58)
    for i in range(n_louvers):
        zf = z_bot + 0.68 + (i / max(1, n_louvers - 1)) * (h_span - 0.18)
        bm_add_hollow_ring_slice(
            bm_dark,
            antiprism_ring(zf - 0.14, inset=0.14),
            antiprism_ring(zf + 0.14, inset=0.26),
            antiprism_ring(zf - 0.02, inset=inset + 0.04),
            antiprism_ring(zf + 0.24, inset=inset + 0.04),
            include_inner=False,
        )


def build_antiprism_shaft_and_crown(mats):
    bm_glass = bmesh.new()
    bm_obs = bmesh.new()
    bm_stainless = bmesh.new()
    bm_dark = bmesh.new()
    bm_beacon = bmesh.new()

    # 2A. Main High-Reflectance Blue-Silver Curtain-Wall Glass Antiprism Shaft Tiers
    glass_tiers = [
        (Z_PODIUM_TOP, Z_SKY_LOBBY_BOT),  # Lower-mid office floors (Z = 58..250m)
        (Z_SKY_LOBBY_TOP, Z_MECH1_BOT),   # Upper-mid office floors (Z = 255..348m)
        (Z_MECH1_TOP, Z_OBS_BOT),         # High-zone executive floors (Z = 356..382m)
    ]
    for z0, z1 in glass_tiers:
        bm_add_loft_ring_band(bm_glass, antiprism_ring(z0, 0.0), antiprism_ring(z1, 0.0))
        _add_clipped_facet_mullions(bm_stainless, z0 + 0.4, z1 - 0.4, step_m=7.6, fin_w=0.14, fin_proj=0.16)

    # Subtle 3D Horizontal Brushed-Stainless Spandrel Accent Ribbons articulating architectural scale
    spandrel_zs = [96.0, 134.0, 172.0, 210.0, 286.0, 318.0, 369.0]
    for sz in spandrel_zs:
        bm_add_hollow_ring_slice(
            bm_stainless,
            antiprism_ring(sz - 0.14, inset=-0.08),
            antiprism_ring(sz + 0.14, inset=-0.08),
            antiprism_ring(sz - 0.14, inset=0.14),
            antiprism_ring(sz + 0.14, inset=0.14),
            include_inner=False,
        )

    # 2B. Mid-Tower Sky Lobby Architectural Band (Z = 250 .. 255m, Octagon Mid-Height Datum!)
    bm_add_loft_ring_band(
        bm_obs,
        antiprism_ring(Z_SKY_LOBBY_BOT, inset=0.28),
        antiprism_ring(Z_SKY_LOBBY_TOP, inset=0.28),
    )
    for lz in (Z_SKY_LOBBY_BOT, Z_SKY_LOBBY_TOP):
        bm_add_hollow_ring_slice(
            bm_stainless,
            antiprism_ring(lz - 0.22, inset=-0.16),
            antiprism_ring(lz + 0.22, inset=-0.16),
            antiprism_ring(lz - 0.22, inset=0.40),
            antiprism_ring(lz + 0.22, inset=0.40),
            include_inner=False,
        )
    _add_clipped_facet_mullions(bm_stainless, Z_SKY_LOBBY_BOT + 0.22, Z_SKY_LOBBY_TOP - 0.22, step_m=3.8, fin_w=0.14, fin_proj=0.28)

    # 2C. Upper Mechanical Louver Band (Floors 90-92, Z = 348 .. 356m)
    _add_mechanical_louver_band(bm_dark, bm_stainless, Z_MECH1_BOT, Z_MECH1_TOP, inset=0.72, n_louvers=6)

    # 2D. One World Observatory Panoramic Deck (Floors 100-102, Z = 382 .. 400m)
    bm_add_loft_ring_band(bm_obs, antiprism_ring(Z_OBS_BOT, 0.05), antiprism_ring(Z_OBS_TOP, 0.05))
    for oz in (Z_OBS_BOT, 388.0, 394.0, Z_OBS_TOP):
        bm_add_hollow_ring_slice(
            bm_stainless,
            antiprism_ring(oz - 0.22, inset=-0.16),
            antiprism_ring(oz + 0.22, inset=-0.16),
            antiprism_ring(oz - 0.22, inset=0.28),
            antiprism_ring(oz + 0.22, inset=0.28),
            include_inner=False,
        )
    _add_clipped_facet_mullions(bm_stainless, Z_OBS_BOT + 0.22, Z_OBS_TOP - 0.22, step_m=3.6, fin_w=0.14, fin_proj=0.20)

    # 2E. Upper Crown Mechanical Louver Band (Floors 103-104, Z = 400 .. 408m)
    _add_mechanical_louver_band(bm_dark, bm_stainless, Z_MECH2_BOT, Z_MECH2_TOP, inset=0.76, n_louvers=6)

    # 2F. Iconic 45-deg Rotated Top Parapet Cornice & Acoustic Crown (Z = 408 .. 417.0m)
    bm_add_hollow_ring_slice(
        bm_stainless,
        antiprism_ring(408.0, inset=-0.42),
        antiprism_ring(408.85, inset=-0.42),
        antiprism_ring(408.0, inset=1.35),
        antiprism_ring(408.85, inset=1.35),
    )
    bm_add_hollow_ring_slice(
        bm_glass,
        antiprism_ring(408.85, inset=-0.05),
        antiprism_ring(416.10, inset=-0.05),
        antiprism_ring(408.85, inset=0.95),
        antiprism_ring(416.10, inset=0.95),
    )
    _add_clipped_facet_mullions(bm_stainless, 408.85, 416.15, step_m=2.2, fin_w=0.18, fin_proj=0.36)
    bm_add_hollow_ring_slice(
        bm_stainless,
        antiprism_ring(412.2, inset=-0.32),
        antiprism_ring(412.65, inset=-0.32),
        antiprism_ring(412.2, inset=0.15),
        antiprism_ring(412.65, inset=0.15),
        include_inner=False,
    )
    # Heavy Stepped Beveled Stainless Top Parapet Coping (Z = 416.10 .. 417.00m EXACT)
    bm_add_hollow_ring_slice(
        bm_stainless,
        antiprism_ring(416.10, inset=-0.55),
        antiprism_ring(416.72, inset=-0.55),
        antiprism_ring(416.10, inset=1.45),
        antiprism_ring(416.72, inset=1.45),
    )
    bm_add_hollow_ring_slice(
        bm_stainless,
        antiprism_ring(416.72, inset=-0.32),
        antiprism_ring(Z_PARAPET_TOP, inset=-0.32),
        antiprism_ring(416.72, inset=1.35),
        antiprism_ring(Z_PARAPET_TOP, inset=1.35),
    )
    # Architectural crown wash LED strip recessed cleanly beneath top parapet cornice lip
    bm_add_loft_ring_band(
        bm_beacon,
        antiprism_ring(415.72, inset=-0.22),
        antiprism_ring(416.08, inset=-0.22),
    )

    # 2G. Recessed Roof Deck & Mechanical Penthouse Infrastructure inside Parapet
    roof_side = 40.6
    bm_add_beveled_box(
        bm_dark,
        (roof_side, roof_side, 3.6),
        (0.0, 0.0, 410.6),
        bevel=0.0,
        rot_euler=(0.0, 0.0, math.pi * 0.25),
    )
    for ang_deg in (0, 90, 180, 270):
        ang = math.radians(ang_deg)
        rx, ry = math.cos(ang) * 20.0, math.sin(ang) * 20.0
        bm_add_beveled_box(
            bm_dark,
            (5.2, 5.2, 2.8),
            (rx, ry, 413.8),
            bevel=0.10,
            segs=1,
            rot_euler=(0.0, 0.0, math.pi * 0.25),
        )
        bm_add_beveled_box(
            bm_stainless,
            (5.5, 5.5, 0.26),
            (rx, ry, 415.3),
            bevel=0.04,
            segs=1,
            rot_euler=(0.0, 0.0, math.pi * 0.25),
        )

    # 2H. THE 8 ICONIC FULL-HEIGHT BEVELED STAINLESS-STEEL CHAMFER EDGE RIBS (Z = 58 .. 417m)
    r_base = antiprism_ring(Z_PODIUM_TOP, inset=0.0)
    r_crown = antiprism_ring(Z_PARAPET_TOP, inset=0.0)
    chamfer_rib_profile = [
        (-0.56, -0.14),
        (-0.46, 0.30),
        (-0.20, 0.62),
        (0.20, 0.62),
        (0.46, 0.30),
        (0.56, -0.14),
    ]
    for k in range(8):
        p0 = r_base[k]
        p1 = r_crown[k]
        n_prev = Vector((FACET_NORMALS_2D[(k - 1) % 8][0], FACET_NORMALS_2D[(k - 1) % 8][1], 0.0))
        n_curr = Vector((FACET_NORMALS_2D[k][0], FACET_NORMALS_2D[k][1], 0.0))
        n_bisect = (n_prev + n_curr).normalized()
        bm_add_swept_profile(bm_stainless, p0, p1, n_bisect, chamfer_rib_profile, closed=True)

    # Crisp 1:1 architectural floor/module tiling across all 8 planar glass facets
    finalize_bmesh_object(
        "OneWTC_Shaft_Glass",
        bm_glass,
        mats["curtain_glass"],
        smooth=False,
        u_scale=1.0 / 10.6,   # 8 glass panels/tile * ~1.32m sleek module
        v_scale=1.0 / 28.8,   # 8 office floors/tile * ~3.6m high-rise rhythm
    )
    finalize_bmesh_object(
        "OneWTC_Shaft_Observatory",
        bm_obs,
        mats["lobby_glass"],
        smooth=False,
        u_scale=1.0 / 11.2,
        v_scale=1.0 / 22.0,
    )
    finalize_bmesh_object("OneWTC_Shaft_Stainless", bm_stainless, mats["stainless"], smooth=False, u_scale=0.14, v_scale=0.14)
    finalize_bmesh_object("OneWTC_Shaft_Louvers", bm_dark, mats["dark_steel"], smooth=False, u_scale=0.16, v_scale=0.16)
    finalize_bmesh_object("OneWTC_Crown_Wash", bm_beacon, mats["beacon_cyan"], smooth=False, u_scale=0.2, v_scale=0.2)


# ---------------------------------------------------------------------------
# Section 3: Circular Brushed-Steel Communication Ring (Z = 417.0 .. 425.0m)
# ---------------------------------------------------------------------------
def build_communication_ring(mats):
    bm_stainless = bmesh.new()
    bm_dark = bmesh.new()
    bm_beacon = bmesh.new()

    SEGS = 32
    R_CORE = 5.7
    R_INNER = 11.4
    R_OUTER = 14.8

    # 3A. Central Armored Broadcast Core Drum (Z = 412.4 .. 425.6m, 32 segs)
    bm_add_cylinder(bm_stainless, R_CORE, R_CORE, 13.2, (0, 0, 419.0), segments=SEGS, bevel=0.12)
    bm_add_cylinder(bm_dark, R_CORE + 0.14, R_CORE + 0.14, 3.2, (0, 0, 420.5), segments=SEGS, bevel=0.0, cap_ends=False)
    for fz in (418.2, 422.5, 425.3):
        bm_add_cylinder(bm_stainless, R_CORE + 0.48, R_CORE + 0.48, 0.45, (0, 0, fz), segments=SEGS, bevel=0.06)

    # 3B. Outer Brushed-Steel Communication Ring Girders (Z = 417.8 .. 425.0m, 32 segs)
    bm_add_ring_annulus(bm_stainless, R_INNER, R_OUTER, Z_RING_BOT, Z_RING_BOT + 1.30, segments=SEGS, bevel=0.10)
    bm_add_ring_annulus(bm_stainless, R_INNER, R_OUTER, Z_RING_TOP - 1.30, Z_RING_TOP, segments=SEGS, bevel=0.10)
    bm_add_ring_annulus(bm_dark, R_INNER + 0.35, R_OUTER - 0.55, Z_RING_BOT + 1.25, Z_RING_TOP - 1.25, segments=SEGS, bevel=0.0)
    for mz in (420.4, 422.4):
        bm_add_ring_annulus(bm_stainless, R_OUTER - 0.55, R_OUTER + 0.10, mz - 0.18, mz + 0.18, segments=SEGS, bevel=0.0)

    # 32 Crisp Vertical Brushed-Stainless Structural Fins around outer communication ring
    for i in range(SEGS):
        ang = (2.0 * math.pi * i) / SEGS
        fx = math.cos(ang) * (R_OUTER - 0.10)
        fy = math.sin(ang) * (R_OUTER - 0.10)
        bm_add_beveled_box(
            bm_stainless,
            (0.68, 0.30, Z_RING_TOP - Z_RING_BOT + 0.15),
            (fx, fy, (Z_RING_BOT + Z_RING_TOP) * 0.5),
            bevel=0.0,
            rot_euler=(0.0, 0.0, ang),
        )

    # 3C. 16 Radial Open-Web Structural Steel Box-Girder Trusses connecting Core to Comm Ring
    n_truss = 16
    for i in range(n_truss):
        ang = (2.0 * math.pi * i) / n_truss
        ux, uy = math.cos(ang), math.sin(ang)
        r_a = R_CORE - 0.1
        r_b = R_INNER + 0.2
        r_mid = (r_a + r_b) * 0.5

        p_top_in = Vector((ux * r_a, uy * r_a, 424.3))
        p_top_out = Vector((ux * r_b, uy * r_b, 424.3))
        p_bot_in = Vector((ux * r_a, uy * r_a, 417.6))
        p_bot_out = Vector((ux * r_b, uy * r_b, 418.5))
        p_mid_top = Vector((ux * r_mid, uy * r_mid, 424.3))
        p_mid_bot = Vector((ux * r_mid, uy * r_mid, 418.05))
        p_roof_foot = Vector((ux * (R_INNER - 0.4), uy * (R_INNER - 0.4), 412.2))

        # Architectural structural HSS box-section truss girders & Warren diagonals
        bm_add_box_beam(bm_stainless, p_top_in, p_top_out, width=0.40, thickness=0.34)
        bm_add_box_beam(bm_stainless, p_bot_in, p_bot_out, width=0.44, thickness=0.36)
        bm_add_box_beam(bm_stainless, p_bot_in, p_mid_top, width=0.24, thickness=0.24)
        bm_add_box_beam(bm_stainless, p_mid_top, p_bot_out, width=0.24, thickness=0.24)
        bm_add_box_beam(bm_stainless, p_mid_bot, p_mid_top, width=0.22, thickness=0.22)
        if i % 2 == 0:
            bm_add_box_beam(bm_dark, p_roof_foot, p_bot_out, width=0.58, thickness=0.58)

    # 3D. Iconic Glowing Beacon Ring crowning the Communication Ring (Z = 425.0 .. 425.8m, 32 segs)
    bm_add_torus(bm_beacon, major_r=R_OUTER - 0.35, minor_r=0.36, z_center=425.35, major_segs=32, minor_segs=10)
    bm_add_ring_annulus(bm_stainless, R_OUTER - 1.15, R_OUTER - 0.78, 424.95, 425.55, segments=32, bevel=0.0)

    finalize_bmesh_object("OneWTC_CommRing_Stainless", bm_stainless, mats["stainless"], smooth=True, v_scale=0.10, cylindrical_uv=True)
    finalize_bmesh_object("OneWTC_CommRing_Dark", bm_dark, mats["dark_steel"], smooth=True, v_scale=0.10, cylindrical_uv=True)
    finalize_bmesh_object("OneWTC_CommRing_Beacon", bm_beacon, mats["beacon_cyan"], smooth=True, v_scale=0.12, cylindrical_uv=True)


# ---------------------------------------------------------------------------
# Section 4: Tapered Broadcast Spire, Cable-Stay Mast Fins & FAA Light (Z = 425 .. 541.3m)
# ---------------------------------------------------------------------------
def build_broadcast_spire(mats):
    bm_stainless = bmesh.new()
    bm_dark = bmesh.new()
    bm_beacon = bmesh.new()
    bm_red = bmesh.new()

    SEGS = 32

    # 4A. Spire Base Pedestal Cone & 8 Structural Gusset Buttresses (Z = 425.0 .. 433.0m)
    bm_add_cylinder(bm_stainless, 5.4, 3.05, 8.0, (0, 0, 429.0), segments=SEGS, bevel=0.08)
    for i in range(8):
        ang = (2.0 * math.pi * i) / 8.0
        ux, uy = math.cos(ang), math.sin(ang)
        tx, ty = -uy, ux
        half_t = 0.24
        rz_pts = [(3.1, 432.5), (5.3, 425.2), (6.5, 425.2), (3.6, 432.5)]
        v_left = [bm_stainless.verts.new((ux * r - tx * half_t, uy * r - ty * half_t, z)) for r, z in rz_pts]
        v_right = [bm_stainless.verts.new((ux * r + tx * half_t, uy * r + ty * half_t, z)) for r, z in rz_pts]
        for k in range(4):
            kn = (k + 1) % 4
            bm_stainless.faces.new([v_left[k], v_left[kn], v_right[kn], v_right[k]])
        bm_stainless.faces.new(list(reversed(v_left)))
        bm_stainless.faces.new(v_right)

    # Maintenance catwalk collar & crisp flat-bar guardrail ring at Z = 432.8m (32 segs)
    bm_add_ring_annulus(bm_stainless, 2.9, 4.7, 432.4, 433.1, segments=SEGS, bevel=0.05)
    bm_add_ring_annulus(bm_dark, 4.46, 4.62, 434.12, 434.28, segments=SEGS, bevel=0.0)

    # 4B. Lower Armored Tapered Steel Mast (Z = 433.0 .. 476.0m, 32 segs)
    bm_add_cylinder(bm_stainless, 2.90, 1.88, 43.0, (0, 0, 454.5), segments=SEGS, bevel=0.0, cap_ends=False)
    for fz, fr in ((443.0, 2.88), (454.5, 2.62), (465.5, 2.38), (476.0, 2.22)):
        bm_add_cylinder(bm_stainless, fr, fr, 0.52, (0, 0, fz), segments=SEGS, bevel=0.05)

    # 4C. 4 Sculptural Aerodynamic Cable-Stay Mast Fins + 12 High-Tension Stay Cables!
    for i in range(4):
        ang = math.radians(45.0 + 90.0 * i)
        ux, uy = math.cos(ang), math.sin(ang)
        tx, ty = -uy, ux

        fin_slices = [
            (433.5, 2.65, 3.30, 0.24),
            (445.0, 2.35, 4.55, 0.28),
            (456.0, 2.15, 5.65, 0.32),
            (467.0, 1.95, 4.10, 0.26),
            (477.5, 1.75, 2.35, 0.20),
        ]
        rings = []
        for fz, r_in, r_out, hw in fin_slices:
            pts = [
                (r_in, -hw),
                (r_out - 0.35, -hw * 0.65),
                (r_out, 0.0),
                (r_out - 0.35, hw * 0.65),
                (r_in, hw),
            ]
            rings.append([bm_stainless.verts.new((ux * r + tx * w, uy * r + ty * w, fz)) for r, w in pts])
        for si in range(len(rings) - 1):
            r0, r1 = rings[si], rings[si + 1]
            m = len(r0)
            for k in range(m):
                kn = (k + 1) % m
                bm_stainless.faces.new([r0[k], r0[kn], r1[kn], r1[k]])
        bm_stainless.faces.new(list(reversed(rings[0])))
        bm_stainless.faces.new(rings[-1])

        # Spreader clevis hub at (R=5.55, Z=456.0)
        p_spreader = Vector((ux * 5.55, uy * 5.55, 456.0))
        bm_add_cylinder(bm_dark, 0.36, 0.36, 0.90, p_spreader, segments=24, bevel=0.0)

        # Primary 24-seg smooth high-tension stay cables (Comm Ring -> Spreader -> Upper Hub)
        p_ring_anchor = Vector((ux * 13.4, uy * 13.4, 424.6))
        bm_add_tube_between(bm_dark, p_ring_anchor, p_spreader, radius=0.115, segments=24, cap_ends=False)

        p_upper_anchor = Vector((ux * 1.65, uy * 1.65, 490.0))
        bm_add_tube_between(bm_dark, p_spreader, p_upper_anchor, radius=0.10, segments=24, cap_ends=False)

        # Secondary diagonal tension stays (+45 deg offset -> Z=476m platform hub)
        ang2 = ang + math.radians(45.0)
        p_ring2 = Vector((math.cos(ang2) * 13.4, math.sin(ang2) * 13.4, 424.6))
        p_hub76 = Vector((math.cos(ang2) * 2.15, math.sin(ang2) * 2.15, 476.0))
        bm_add_tube_between(bm_dark, p_ring2, p_hub76, radius=0.09, segments=24, cap_ends=False)

    # Twin exterior structural cable-chase conduits running along the mast (Z = 433 .. 504m)
    for c_ang in (0.0, math.pi):
        cx0, cy0 = math.cos(c_ang) * 3.05, math.sin(c_ang) * 3.05
        cx1, cy1 = math.cos(c_ang) * 1.48, math.sin(c_ang) * 1.48
        bm_add_box_beam(bm_dark, (cx0, cy0, 433.0), (cx1, cy1, 504.0), width=0.34, thickness=0.28)

    # 4D. Mid-Spire Tapered Broadcast Shaft & 3 Circular Equipment Platforms (Z = 476 .. 506m)
    bm_add_cylinder(bm_stainless, 1.88, 1.22, 30.0, (0, 0, 491.0), segments=SEGS, bevel=0.0, cap_ends=False)

    platforms = [
        (476.0, 3.85, 1.92),
        (490.0, 3.25, 1.56),
        (504.0, 2.65, 1.28),
    ]
    for pz, pr, r_hub in platforms:
        # Beveled circular steel platform deck (32 segs)
        bm_add_ring_annulus(bm_stainless, r_hub - 0.15, pr, pz - 0.35, pz + 0.35, segments=SEGS, bevel=0.05)
        # Crisp circular flat-bar safety handrail ring (32 segs)
        bm_add_ring_annulus(bm_stainless, pr - 0.20, pr - 0.08, pz + 1.28, pz + 1.42, segments=SEGS, bevel=0.0)
        for k in range(8):
            ang = (2.0 * math.pi * k) / 8.0
            ux, uy = math.cos(ang), math.sin(ang)
            bm_add_box_beam(
                bm_stainless,
                (ux * (pr - 0.14), uy * (pr - 0.14), pz + 0.30),
                (ux * (pr - 0.14), uy * (pr - 0.14), pz + 1.35),
                width=0.10,
            )
            bm_add_box_beam(
                bm_dark,
                (ux * (r_hub - 0.05), uy * (r_hub - 0.05), pz - 2.6),
                (ux * (pr - 0.35), uy * (pr - 0.35), pz - 0.25),
                width=0.18,
            )
            # 4 Vertical cylindrical UHF/TV broadcast antenna radome pods (24 segs)
            if k % 2 == 0:
                bm_add_cylinder(
                    bm_stainless,
                    0.22,
                    0.20,
                    3.2,
                    (ux * (pr - 0.45), uy * (pr - 0.45), pz + 1.85),
                    segments=24,
                    bevel=0.0,
                )

    # Mid-spire FAA red aviation obstruction lights on upper equipment platform (Z=505.6m, 24 segs)
    for k in range(4):
        ang = math.radians(45.0 + 90.0 * k)
        bm_add_uv_sphere(bm_red, 0.26, (math.cos(ang) * 2.52, math.sin(ang) * 2.52, 505.6), u_segs=24, v_segs=10)

    # 4E. Iconic Glowing Spire Beacon Lantern (Z = 506.0 .. 514.5m, 32 segs)
    bm_add_cylinder(bm_stainless, 1.52, 1.52, 0.65, (0, 0, 506.2), segments=SEGS, bevel=0.06)
    bm_add_cylinder(bm_stainless, 1.48, 1.15, 0.75, (0, 0, 514.35), segments=SEGS, bevel=0.06)
    bm_add_cylinder(bm_beacon, 0.96, 0.96, 7.60, (0, 0, 510.25), segments=SEGS, bevel=0.0, cap_ends=False)
    for bz in (507.5, 508.9, 510.3, 511.7, 513.1):
        bm_add_ring_annulus(bm_stainless, 1.05, 1.38, bz - 0.14, bz + 0.14, segments=SEGS, bevel=0.0)
    for k in range(6):
        ang = (2.0 * math.pi * k) / 6.0
        bm_add_beveled_box(
            bm_stainless,
            (0.32, 0.16, 7.8),
            (math.cos(ang) * 1.24, math.sin(ang) * 1.24, 510.25),
            bevel=0.0,
            rot_euler=(0.0, 0.0, ang),
        )

    # 4F. Upper Tapered Broadcast Radome Mast (Z = 514.5 .. 536.5m, 32 segs)
    bm_add_cylinder(bm_stainless, 0.98, 0.42, 22.0, (0, 0, 525.5), segments=SEGS, bevel=0.0, cap_ends=False)
    for fz, fr in ((519.5, 1.05), (525.5, 0.88), (531.5, 0.72), (536.5, 0.56)):
        bm_add_cylinder(bm_stainless, fr, fr, 0.34, (0, 0, fz), segments=SEGS, bevel=0.0)
    for k in range(4):
        ang = math.radians(90.0 * k)
        ux, uy = math.cos(ang), math.sin(ang)
        bm_add_box_beam(bm_dark, (ux * 1.02, uy * 1.02, 515.0), (ux * 0.78, uy * 0.78, 528.5), width=0.14)

    # 4G. Lightning Finial Needle & Red FAA Aircraft Warning Light (EXACT Z = 541.30m!)
    bm_add_cylinder(bm_stainless, 0.38, 0.13, 3.85, (0, 0, 538.425), segments=24, bevel=0.0)
    bm_add_cylinder(bm_dark, 0.34, 0.28, 0.26, (0, 0, 540.35), segments=24, bevel=0.0)
    # Glowing Red FAA Aircraft Warning Beacon Sphere -> exact zenith at 541.300m!
    faa_radius = 0.475
    bm_add_uv_sphere(bm_red, faa_radius, (0.0, 0.0, Z_SPIRE_TOP - faa_radius), u_segs=24, v_segs=14)

    finalize_bmesh_object("OneWTC_Spire_Stainless", bm_stainless, mats["stainless"], smooth=True, v_scale=0.08, cylindrical_uv=True)
    finalize_bmesh_object("OneWTC_Spire_Dark", bm_dark, mats["dark_steel"], smooth=True, v_scale=0.08, cylindrical_uv=True)
    finalize_bmesh_object("OneWTC_Spire_Beacon", bm_beacon, mats["beacon_cyan"], smooth=True, v_scale=0.12, cylindrical_uv=True)
    finalize_bmesh_object("OneWTC_Spire_FAA_Red", bm_red, mats["faa_red"], smooth=True, v_scale=0.20, cylindrical_uv=True)


# ---------------------------------------------------------------------------
# Verification & Main Entrypoint
# ---------------------------------------------------------------------------
def verify_bounds():
    min_v = Vector((1e9, 1e9, 1e9))
    max_v = Vector((-1e9, -1e9, -1e9))
    total_verts = 0
    total_tris = 0
    mesh_count = 0
    for obj in bpy.context.scene.objects:
        if obj.type != "MESH":
            continue
        mesh_count += 1
        me = obj.data
        total_verts += len(me.vertices)
        for p in me.polygons:
            total_tris += max(1, len(p.vertices) - 2)
        for corner in obj.bound_box:
            wc = obj.matrix_world @ Vector(corner)
            min_v.x = min(min_v.x, wc.x)
            min_v.y = min(min_v.y, wc.y)
            min_v.z = min(min_v.z, wc.z)
            max_v.x = max(max_v.x, wc.x)
            max_v.y = max(max_v.y, wc.y)
            max_v.z = max(max_v.z, wc.z)

    print(
        f"[BOUNDS] Meshes={mesh_count} | Verts={total_verts} | Tris={total_tris} | "
        f"X=[{min_v.x:.2f}, {max_v.x:.2f}] Y=[{min_v.y:.2f}, {max_v.y:.2f}] "
        f"Z=[{min_v.z:.3f}, {max_v.z:.3f}] (Target Z=0.000..541.300)"
    )
    assert abs(min_v.z - 0.0) < 0.01, f"Expected base Z=0.0, got {min_v.z:.4f}"
    assert abs(max_v.z - 541.3) < 0.02, f"Expected exact height 541.3m, got {max_v.z:.4f}"


def main():
    clear_scene()
    mats = build_materials()

    build_podium(mats)
    build_antiprism_shaft_and_crown(mats)
    build_communication_ring(mats)
    build_broadcast_spire(mats)

    verify_bounds()

    out_glb = r"C:\Users\roese\Documents\Modding\super-hero-new-york\public\assets\landmarks\one_wtc.glb"
    render_png = r"C:\Users\roese\Documents\Modding\super-hero-new-york\blender_assets\renders\one_wtc.png"
    join_by_material_or_export(out_glb, render_png=render_png)


if __name__ == "__main__":
    main()
