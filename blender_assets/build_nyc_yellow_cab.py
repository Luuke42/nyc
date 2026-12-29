"""
Film-Reference AAA 1:1 NYC Yellow Cab Vehicle Builder (`nyc_yellow_cab.glb`)
Super Hero New York — Manhattan Medallion Yellow Cab (Modern Iconic Sedan)

Exact 1:1 Meter Specifications (Blender Z-up, facing +Y):
- Length : 4.750 m along Y  (Y = -2.375 rear bumper tip to +2.375 front bumper tip)
- Width  : 1.880 m along X  (body max 1.820 m, sculpted side mirrors to +/-0.940 m)
- Height : 1.580 m along Z  (4 tires flat at Z = 0.000, roof 1.430 m, taxi light top 1.580 m)
- Wheelbase: 2.780 m (Front axle Y = +1.420, Rear axle Y = -1.360, Tire R = 0.340 m)

Film-Reference Multi-Layered Construction:
1. Continuously lofted Class-A parametric sedan body shell in iconic vibrant NYC Taxi
   Yellow (`car_paint`, metallic=0.35, roughness=0.22) with smooth tumblehome, unbroken
   shoulder character crease, athletic lower rocker undercut, twin-crease power-dome
   hood, seamless wrap-around stepped front & rear bumpers, and mathematically circular
   wheel-arch cutouts with feathered fender flares & recessed dark wheelhouse liners.
2. True multi-layered cabin greenhouse: wrap-around curved dark-tinted automotive glass
   (`curtain_glass` UV-mapped cleanly to pane interior), pinch-free quad-grid compound
   dome roof with drip channels & low-profile shark-fin antenna, seamless swept A-pillar
   to cant-rail arches, flush gloss-black B-pillars, sculpted C-pillars, chrome DLO
   window-surround trim, cowl grille & twin articulated windshield wipers.
3. Stepped Front Fascia (+Y): seamlessly integrated sculpted front bumper with chrome
   trim strip, lower air dam, fog-lamp pods, chin splitter & NYC license plate; recessed
   trapezoidal chrome multi-louver grille with center badge; dual-projector white LED
   headlights with continuous chrome brow, C-shaped white LED DRLs & flush amber markers.
4. Stepped Rear Fascia (-Y): flush wrap-around deep ruby-red LED taillights with white
   reverse & amber turn strips, chrome trunk garnish bar, recessed license plate cove
   with NYC plate, high-mounted 3rd brake light; seamlessly integrated rear bumper with
   loading pad, chrome strip, red reflectors, finned matte-black diffuser & dual hollow
   polished chrome exhaust tailpipes.
5. Iconic NYC Cab Details: smooth staggered 2-row black-and-white checkered accent stripe
   on both flanks, NYC medallion door badges, recessed door/hood/trunk shut-line seams,
   4 sculpted chrome-accented pull door handles, lower chrome rocker molding, and
   aerodynamic two-tone side wing mirrors with amber repeater LEDs.
6. Iconic Glowing NYC Taxi Roof Medallion Light Box: contoured rubber mounting skirt,
   aerodynamic tapered shell, glowing warm-white backlit center panel with crisp 3D
   beveled black "TAXI" lettering on BOTH front & rear faces, flanked by rich glowing
   amber off-duty/medallion side lenses.
7. Four 32-segment radial rubber tires with tread channels, deep-dish stepped silver
   alloy rims, 5 concave sculpted tapered spokes, center caps, 5 lug nuts, ventilated
   steel brake rotors, and sculpted brake calipers — all resting cleanly at Z = 0.000.
"""

import math
import os
import sys

import bmesh
import bpy
from mathutils import Euler, Matrix, Vector

sys.path.insert(0, r"C:\Users\roese\Documents\Modding\super-hero-new-york\blender_assets")
from _common import clear_scene, join_by_material_or_export, make_pbr_material


OUT_GLB = r"C:\Users\roese\Documents\Modding\super-hero-new-york\public\assets\props\nyc_yellow_cab.glb"
OUT_PNG = r"C:\Users\roese\Documents\Modding\super-hero-new-york\blender_assets\renders\nyc_yellow_cab.png"

# Exact vehicle dimensional constants (meters)
LEN_HALF = 2.375          # Total length = 4.750 m (Y in [-2.375, +2.375])
WIDTH_HALF_TOTAL = 0.940  # Total width  = 1.880 m (mirror tips at +/-0.940)
HEIGHT_TOTAL = 1.580      # Total height = 1.580 m (Z in [0.000, 1.580])

Y_FRONT_AXLE = 1.420
Y_REAR_AXLE = -1.360
X_WHEEL_CENTER = 0.782
Z_AXLE = 0.340
R_TIRE = 0.340
W_TIRE = 0.228
R_ARCH = 0.386


# =============================================================================
# MATH & INTERPOLATION HELPERS
# =============================================================================

def clamp(x: float, lo: float, hi: float) -> float:
    return lo if x < lo else (hi if x > hi else x)


def smoothstep(e0: float, e1: float, x: float) -> float:
    if abs(e1 - e0) < 1e-8:
        return 1.0 if x >= e1 else 0.0
    t = clamp((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def interp_table(val: float, table):
    """Smooth cubic-Hermite interpolation over sorted (key, v0, v1, ...) rows."""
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


# =============================================================================
# MATERIALS (TRUE BAKED PBR VIA _common.make_pbr_material, tex_size=256)
# =============================================================================

MAT_YELLOW = 0
MAT_GLASS = 1
MAT_CHROME = 2
MAT_ALLOY = 3
MAT_DARK_TRIM = 4
MAT_RUBBER = 5
MAT_WHITE = 6
MAT_HEADLIGHT = 7
MAT_TAILLIGHT = 8
MAT_SIGN_WHITE = 9
MAT_SIGN_AMBER = 10


def _apply_clearcoat(mat, weight: float = 0.78, roughness: float = 0.05):
    if not mat or not mat.node_tree:
        return
    for n in mat.node_tree.nodes:
        if n.type == "BSDF_PRINCIPLED":
            if "Coat Weight" in n.inputs:
                n.inputs["Coat Weight"].default_value = weight
            if "Coat Roughness" in n.inputs:
                n.inputs["Coat Roughness"].default_value = roughness


def create_cab_materials():
    # 1. Iconic vibrant NYC Taxi Yellow automotive clearcoat paint (exact brief metallic/roughness)
    m_yellow = make_pbr_material(
        "nyc_taxi_yellow",
        pattern="car_paint",
        base_rgb=(1.00, 0.77, 0.012),
        accent_rgb=(0.90, 0.62, 0.01),
        roughness=0.22,
        metallic=0.35,
        tex_size=256,
        uv_scale=1.0,
    )
    _apply_clearcoat(m_yellow, 0.80, 0.05)

    # 2. Dark-tinted curved automotive cabin glass (`curtain_glass` mapped cleanly inside pane)
    m_glass = make_pbr_material(
        "nyc_cab_glass",
        pattern="curtain_glass",
        base_rgb=(0.042, 0.068, 0.102),
        accent_rgb=(0.018, 0.024, 0.032),
        roughness=0.06,
        metallic=0.28,
        emissive_strength=0.0,
        tex_size=256,
        uv_scale=1.0,
    )
    _apply_clearcoat(m_glass, 0.92, 0.03)

    # 3. Mirror-polished automotive chrome (`dark_steel` smooth normal keeps GLB compact & mirror-sleek)
    m_chrome = make_pbr_material(
        "nyc_cab_chrome",
        pattern="dark_steel",
        base_rgb=(0.90, 0.93, 0.97),
        accent_rgb=(0.74, 0.78, 0.84),
        roughness=0.09,
        metallic=0.96,
        tex_size=256,
        uv_scale=1.0,
    )

    # 4. Machined satin silver alloy (5-spoke rims, wheel barrels, ventilated brake rotors)
    m_alloy = make_pbr_material(
        "nyc_cab_alloy",
        pattern="dark_steel",
        base_rgb=(0.78, 0.81, 0.86),
        accent_rgb=(0.58, 0.62, 0.68),
        roughness=0.20,
        metallic=0.89,
        tex_size=256,
        uv_scale=1.0,
    )

    # 5. Satin/gloss black automotive trim (B-pillars, gaskets, grilles, diffuser, checkers, "TAXI" text)
    m_dark = make_pbr_material(
        "nyc_cab_dark_trim",
        pattern="dark_steel",
        base_rgb=(0.045, 0.048, 0.055),
        accent_rgb=(0.022, 0.024, 0.028),
        roughness=0.38,
        metallic=0.18,
        tex_size=256,
        uv_scale=1.0,
    )

    # 6. Matte charcoal radial tire rubber
    m_rubber = make_pbr_material(
        "nyc_cab_tire_rubber",
        pattern="dark_steel",
        base_rgb=(0.072, 0.074, 0.078),
        accent_rgb=(0.045, 0.047, 0.050),
        roughness=0.84,
        metallic=0.02,
        tex_size=256,
        uv_scale=1.0,
    )

    # 7. Crisp glossy white enamel (checkered stripe, NYC side badge, license plates)
    m_white = make_pbr_material(
        "nyc_cab_white_enamel",
        pattern="car_paint",
        base_rgb=(0.96, 0.97, 0.98),
        accent_rgb=(0.88, 0.90, 0.92),
        roughness=0.22,
        metallic=0.08,
        tex_size=256,
        uv_scale=1.0,
    )

    # 8. Glowing bright white LED headlights, DRLs & reverse lamps
    m_head = make_pbr_material(
        "nyc_cab_headlight_led",
        pattern="car_paint",
        base_rgb=(0.98, 0.99, 1.00),
        roughness=0.08,
        metallic=0.10,
        emissive_rgb=(0.96, 0.98, 1.00),
        emissive_strength=5.2,
        tex_size=256,
        uv_scale=1.0,
    )

    # 9. Deep saturated glowing ruby-red sculpted LED taillights & 3rd brake light
    m_tail = make_pbr_material(
        "nyc_cab_taillight_red",
        pattern="car_paint",
        base_rgb=(0.62, 0.006, 0.008),
        roughness=0.12,
        metallic=0.16,
        emissive_rgb=(0.95, 0.008, 0.006),
        emissive_strength=2.3,
        tex_size=256,
        uv_scale=1.0,
    )

    # 10. Glowing warm-white backlit NYC Roof Medallion center panel
    m_sign_w = make_pbr_material(
        "nyc_cab_roof_sign_white",
        pattern="car_paint",
        base_rgb=(1.00, 0.96, 0.84),
        roughness=0.20,
        metallic=0.05,
        emissive_rgb=(1.00, 0.92, 0.72),
        emissive_strength=3.4,
        tex_size=256,
        uv_scale=1.0,
    )

    # 11. Rich glowing NYC amber Roof Medallion side lenses & turn signals
    m_sign_a = make_pbr_material(
        "nyc_cab_roof_sign_amber",
        pattern="car_paint",
        base_rgb=(0.98, 0.44, 0.01),
        roughness=0.16,
        metallic=0.08,
        emissive_rgb=(1.00, 0.36, 0.005),
        emissive_strength=2.5,
        tex_size=256,
        uv_scale=1.0,
    )

    return [
        m_yellow,
        m_glass,
        m_chrome,
        m_alloy,
        m_dark,
        m_rubber,
        m_white,
        m_head,
        m_tail,
        m_sign_w,
        m_sign_a,
    ]


# =============================================================================
# COMPACT MULTI-MATERIAL BMESH BUILDER
# =============================================================================

class CabMeshBuilder:
    def __init__(self):
        self.bm = bmesh.new()
        self.uv_layer = self.bm.loops.layers.uv.new("UVMap")

    def add_face(self, verts, mat_idx: int, smooth: bool = True, uvs=None):
        try:
            f = self.bm.faces.new(verts)
        except ValueError:
            return None
        f.material_index = mat_idx
        f.smooth = smooth
        if uvs is not None:
            for loop, uv in zip(f.loops, uvs):
                loop[self.uv_layer].uv = uv
        else:
            self._assign_auto_uv(f, mat_idx)
        return f

    def _assign_auto_uv(self, face, mat_idx: int):
        n = face.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        if mat_idx == MAT_GLASS:
            # Map strictly inside a single mullion-free pane of `curtain_glass`
            # (cu in [0.18, 0.82], cv in [0.34, 0.84]) for smooth dark automotive tint!
            for loop in face.loops:
                co = loop.vert.co
                t_u = clamp((co.x + co.y * 0.35 + 1.5) / 3.0, 0.0, 1.0)
                t_v = clamp((co.z - 0.88) / 0.58, 0.0, 1.0)
                loop[self.uv_layer].uv = (0.022 + 0.080 * t_u, 0.042 + 0.062 * t_v)
            return

        scale = 0.45
        for loop in face.loops:
            co = loop.vert.co
            if az >= ax and az >= ay:
                loop[self.uv_layer].uv = (co.x * scale, co.y * scale)
            elif ax >= ay:
                loop[self.uv_layer].uv = (co.y * scale, co.z * scale)
            else:
                loop[self.uv_layer].uv = (co.x * scale, co.z * scale)

    def add_loft(
        self,
        rings,
        mat_idx: int,
        closed_ring: bool = True,
        cap_start: bool = False,
        cap_end: bool = False,
        smooth: bool = True,
        flip: bool = False,
        mat_fn=None,
    ):
        v_rings = [[self.bm.verts.new(p) for p in r] for r in rings]
        n_rings = len(v_rings)
        n_pts = len(v_rings[0])
        seg_count = n_pts if closed_ring else n_pts - 1

        for ri in range(n_rings - 1):
            r0 = v_rings[ri]
            r1 = v_rings[ri + 1]
            for si in range(seg_count):
                sn = (si + 1) % n_pts
                quad = [r0[si], r0[sn], r1[sn], r1[si]]
                if flip:
                    quad.reverse()
                m = mat_fn(ri, si) if mat_fn else mat_idx
                self.add_face(quad, m, smooth=smooth)

        if cap_start and closed_ring and n_pts >= 3:
            pts = list(v_rings[0])
            if not flip:
                pts.reverse()
            self.add_face(pts, mat_idx, smooth=False)

        if cap_end and closed_ring and n_pts >= 3:
            pts = list(v_rings[-1])
            if flip:
                pts.reverse()
            self.add_face(pts, mat_idx, smooth=False)

        return v_rings

    def add_beveled_box(
        self,
        size,
        center,
        mat_idx: int,
        bevel: float = 0.004,
        segs: int = 1,
        rot_euler=(0.0, 0.0, 0.0),
        smooth: bool = True,
    ):
        sub = bmesh.new()
        bmesh.ops.create_cube(sub, size=1.0)
        bmesh.ops.scale(sub, vec=Vector(size), verts=sub.verts)
        if bevel > 0.0 and segs > 0:
            off = min(bevel, min(size) * 0.28)
            if off > 1e-5:
                bmesh.ops.bevel(
                    sub,
                    geom=list(sub.edges),
                    offset=off,
                    segments=segs,
                    profile=0.5,
                    affect="EDGES",
                    clamp_overlap=True,
                )
        mat_xform = Matrix.Translation(Vector(center)) @ Euler(rot_euler, "XYZ").to_matrix().to_4x4()
        bmesh.ops.transform(sub, matrix=mat_xform, verts=sub.verts)
        self._merge_sub_bmesh(sub, mat_idx, smooth=smooth)
        sub.free()

    def add_cylinder(
        self,
        radius: float,
        depth: float,
        center,
        mat_idx: int,
        segments: int = 24,
        bevel: float = 0.0,
        rot_euler=(0.0, 0.0, 0.0),
        smooth: bool = True,
        r2: float = None,
    ):
        sub = bmesh.new()
        bmesh.ops.create_cone(
            sub,
            cap_ends=True,
            cap_tris=False,
            segments=max(8, segments),
            radius1=radius,
            radius2=radius if r2 is None else r2,
            depth=depth,
        )
        if bevel > 0.0:
            rim_edges = [e for e in sub.edges if abs(e.verts[0].co.z - e.verts[1].co.z) < 1e-4]
            off = min(bevel, radius * 0.24, depth * 0.26)
            if rim_edges and off > 1e-5:
                bmesh.ops.bevel(
                    sub,
                    geom=rim_edges,
                    offset=off,
                    segments=1,
                    profile=0.5,
                    affect="EDGES",
                    clamp_overlap=True,
                )
        mat_xform = Matrix.Translation(Vector(center)) @ Euler(rot_euler, "XYZ").to_matrix().to_4x4()
        bmesh.ops.transform(sub, matrix=mat_xform, verts=sub.verts)
        self._merge_sub_bmesh(sub, mat_idx, smooth=smooth)
        sub.free()

    def add_tube_along_curve(
        self,
        pts,
        rx: float,
        rz: float,
        mat_idx: int,
        radial_segs: int = 8,
        closed_curve: bool = False,
        smooth: bool = True,
        cap_ends: bool = True,
    ):
        n = len(pts)
        if n < 2:
            return
        rings = []
        for i, p in enumerate(pts):
            pv = Vector(p)
            if closed_curve:
                tan = (Vector(pts[(i + 1) % n]) - Vector(pts[(i - 1) % n])).normalized()
            elif i == 0:
                tan = (Vector(pts[1]) - Vector(pts[0])).normalized()
            elif i == n - 1:
                tan = (Vector(pts[-1]) - Vector(pts[-2])).normalized()
            else:
                tan = (Vector(pts[i + 1]) - Vector(pts[i - 1])).normalized()
            up = Vector((0.0, 0.0, 1.0))
            if abs(tan.dot(up)) > 0.94:
                up = Vector((0.0, 1.0, 0.0))
            side = tan.cross(up).normalized()
            binorm = side.cross(tan).normalized()
            ring = []
            for s in range(radial_segs):
                a = 2.0 * math.pi * s / radial_segs
                off = side * (math.cos(a) * rx) + binorm * (math.sin(a) * rz)
                ring.append(pv + off)
            rings.append(ring)

        if closed_curve:
            self.add_loft(rings + [rings[0]], mat_idx, closed_ring=True, cap_start=False, cap_end=False, smooth=smooth)
        else:
            self.add_loft(rings, mat_idx, closed_ring=True, cap_start=cap_ends, cap_end=cap_ends, smooth=smooth)

    def add_quad_ribbon(self, p_curve, width_vec_fn, thick_vec_fn, mat_idx: int, smooth: bool = True):
        """Clean compact 4-sided beveled ribbon swept along a 3D curve."""
        rings = []
        for i, p in enumerate(p_curve):
            pv = Vector(p)
            wv = Vector(width_vec_fn(i, pv))
            tv = Vector(thick_vec_fn(i, pv))
            r = [
                pv - wv * 0.5,
                pv - wv * 0.38 + tv,
                pv + wv * 0.38 + tv,
                pv + wv * 0.5,
            ]
            rings.append(r)
        self.add_loft(rings, mat_idx, closed_ring=True, cap_start=True, cap_end=True, smooth=smooth)

    def _merge_sub_bmesh(self, sub: bmesh.types.BMesh, mat_idx: int, smooth: bool = True):
        sub.verts.ensure_lookup_table()
        vmap = [self.bm.verts.new(v.co) for v in sub.verts]
        for f in sub.faces:
            verts = [vmap[v.index] for v in f.verts]
            self.add_face(verts, mat_idx, smooth=smooth)


# =============================================================================
# UNIFIED ANALYTICAL FRONT/REAR FASCIA & LOWER BODY SHAPE MODEL
# =============================================================================

def front_wall_y(x: float, z: float = 0.62) -> float:
    """Exact Y coordinate of the front grille/headlight fascia plane at (x, z)."""
    y_c = 2.295 - 0.036 * smoothstep(0.47, 0.78, z)
    return y_c - 0.215 * ((abs(x) / 0.86) ** 2.15)


def front_bumper_y(x: float, z: float = 0.36) -> float:
    """Exact Y coordinate of the sculpted front bumper (with front trim/plate peaking at EXACT +2.375 m!)."""
    z_bulge = 0.020 * math.exp(-(((z - 0.38) / 0.14) ** 2))
    y_c = 2.345 + z_bulge  # Bumper nose at +2.365; plate/chrome lands cleanly at EXACT +2.375 m!
    return y_c - 0.232 * ((abs(x) / 0.87) ** 2.10)


def rear_wall_y(x: float, z: float = 0.80) -> float:
    """Exact Y coordinate of the rear trunk/taillight fascia plane at (x, z)."""
    y_c = -2.288 + 0.022 * smoothstep(0.55, 0.96, z)
    return y_c + 0.205 * ((abs(x) / 0.85) ** 2.20)


def rear_bumper_y(x: float, z: float = 0.42) -> float:
    """Exact Y coordinate of the sculpted rear bumper (with rear trim peaking at EXACT -2.375 m!)."""
    z_bulge = 0.020 * math.exp(-(((z - 0.43) / 0.13) ** 2))
    y_c = -2.346 - z_bulge  # Bumper nose at -2.366; chrome bar lands cleanly at EXACT -2.375 m!
    return y_c + 0.218 * ((abs(x) / 0.86) ** 2.10)


# (y, half_width, z_sill, z_belt, z_crown)
_BODY_TABLE = [
    (-2.288, 0.834, 0.240, 0.955, 0.974),
    (-2.230, 0.856, 0.220, 0.968, 0.988),
    (-2.060, 0.880, 0.195, 0.978, 0.998),
    (-1.760, 0.898, 0.175, 0.986, 1.005),
    (-1.540, 0.904, 0.168, 0.988, 1.006),
    (-1.360, 0.908, 0.165, 0.986, 1.004),
    (-0.960, 0.902, 0.165, 0.979, 0.996),
    (-0.450, 0.894, 0.165, 0.969, 0.985),
    (-0.100, 0.892, 0.165, 0.962, 0.978),
    ( 0.450, 0.894, 0.165, 0.951, 0.966),
    ( 0.950, 0.898, 0.165, 0.938, 0.954),
    ( 1.050, 0.900, 0.165, 0.935, 0.956),
    ( 1.420, 0.908, 0.165, 0.904, 0.936),
    ( 1.820, 0.898, 0.170, 0.864, 0.900),
    ( 2.060, 0.880, 0.180, 0.832, 0.866),
    ( 2.205, 0.852, 0.195, 0.794, 0.826),
    ( 2.288, 0.822, 0.215, 0.752, 0.778),
]


def wheel_arch_height(y: float) -> float:
    z_a = 0.0
    for yw in (Y_FRONT_AXLE, Y_REAR_AXLE):
        dy = abs(y - yw)
        if dy < R_ARCH:
            za = Z_AXLE + math.sqrt(max(0.0, R_ARCH * R_ARCH - dy * dy))
            if za > z_a:
                z_a = za
    return z_a


def body_surface_x(y: float, z: float) -> float:
    """Evaluate exact outer half-width X(y, z) on the sculpted lower body flank."""
    hw, z_sill, z_belt, _z_crown = interp_table(y, _BODY_TABLE)
    u = clamp((z - z_sill) / max(0.08, z_belt - z_sill), 0.0, 1.0)

    if u < 0.14:
        t = u / 0.14
        s = t * t * (3.0 - 2.0 * t)
        fac = 0.908 + (0.968 - 0.908) * s
    elif u < 0.30:
        t = (u - 0.14) / 0.16
        s = t * t * (3.0 - 2.0 * t)
        fac = 0.968 + (0.960 - 0.968) * s
    elif u < 0.56:
        t = (u - 0.30) / 0.26
        s = t * t * (3.0 - 2.0 * t)
        fac = 0.960 + (0.994 - 0.960) * s
    elif u < 0.80:
        t = (u - 0.56) / 0.24
        s = t * t * (3.0 - 2.0 * t)
        fac = 0.994 + (1.000 - 0.994) * s
    elif u < 0.92:
        t = (u - 0.80) / 0.12
        s = t * t * (3.0 - 2.0 * t)
        fac = 1.000 + (0.964 - 1.000) * s
    else:
        t = (u - 0.92) / 0.08
        s = t * t * (3.0 - 2.0 * t)
        fac = 0.964 + (0.916 - 0.964) * s

    flare = 0.0
    for yw in (Y_FRONT_AXLE, Y_REAR_AXLE):
        dist = math.hypot(y - yw, z - Z_AXLE)
        ring_d = abs(dist - (R_ARCH + 0.025))
        flare += 0.013 * math.exp(-(ring_d / 0.085) ** 2) * smoothstep(0.18, 0.30, z)

    return hw * fac + flare


def body_top_z(y: float, t_norm: float) -> float:
    _hw, _z_sill, z_belt, z_crown = interp_table(y, _BODY_TABLE)
    t = clamp(abs(t_norm), 0.0, 1.0)
    camber = (1.0 - t * t) ** 0.72
    z = z_belt + (z_crown - z_belt) * camber

    if 1.04 < y < 2.28:
        hood_env = smoothstep(1.04, 1.24, y) * (1.0 - smoothstep(2.14, 2.28, y))
        dome = 0.017 * math.exp(-((t / 0.44) ** 2))
        ridge = 0.005 * math.exp(-(((t - 0.48) / 0.08) ** 2))
        z += hood_env * (dome + ridge)

    if -2.29 <= y < -1.54:
        trunk_env = smoothstep(-1.54, -1.68, y)
        z += trunk_env * 0.008 * math.exp(-((t / 0.55) ** 2))

    return z


def _plan_y_adjust(y: float, x: float) -> float:
    if y > 2.00:
        w = smoothstep(2.00, 2.288, y)
        return y - w * 0.215 * ((abs(x) / 0.86) ** 2.15)
    if y < -2.00:
        w = smoothstep(-2.00, -2.288, y)
        return y + w * 0.205 * ((abs(x) / 0.85) ** 2.20)
    return y


def build_lower_body_shell(builder: CabMeshBuilder):
    """Build the sculpted yellow sedan body shell stopping cleanly at exact front & rear fascia walls."""
    z_sill_mid = 0.165
    dy_hit = math.sqrt(max(0.0, R_ARCH * R_ARCH - (z_sill_mid - Z_AXLE) ** 2))

    y_stations = [-2.288, -2.255, -2.210, -2.130, -2.030, -1.915, -1.800]
    n_arch = 16
    y_stations.append(Y_REAR_AXLE - dy_hit - 0.025)
    th_min = math.acos(clamp(dy_hit / R_ARCH, -1.0, 1.0))
    for k in range(n_arch + 1):
        th = math.pi - th_min - (math.pi - 2.0 * th_min) * (k / n_arch)
        y_stations.append(Y_REAR_AXLE + R_ARCH * math.cos(th))
    y_stations.append(Y_REAR_AXLE + dy_hit + 0.025)

    y_stations.extend([-0.860, -0.600, -0.340, -0.100, 0.180, 0.460, 0.720, 0.920, 1.010])

    y_stations.append(Y_FRONT_AXLE - dy_hit - 0.025)
    for k in range(n_arch + 1):
        th = math.pi - th_min - (math.pi - 2.0 * th_min) * (k / n_arch)
        y_stations.append(Y_FRONT_AXLE + R_ARCH * math.cos(th))
    y_stations.append(Y_FRONT_AXLE + dy_hit + 0.025)

    y_stations.extend([1.850, 1.970, 2.080, 2.175, 2.240, 2.288])

    y_clean = []
    for y in sorted(y_stations):
        if not y_clean or abs(y - y_clean[-1]) > 0.002:
            y_clean.append(y)

    n_side = 8
    n_top = 9

    rings = []
    for y in y_clean:
        hw, z_sill, z_belt, _zc = interp_table(y, _BODY_TABLE)
        za = wheel_arch_height(y)
        z_bot = max(z_sill, za)
        in_arch = za > z_sill + 0.004

        ring = []
        x_bot_r = body_surface_x(y, z_bot)
        lip_in = 0.042 if in_arch else 0.052
        z_lip_in = z_bot + (0.010 if in_arch else 0.004)
        ring.append(Vector((max(0.02, x_bot_r - lip_in), _plan_y_adjust(y, x_bot_r - lip_in), z_lip_in)))

        for k in range(n_side):
            f = k / (n_side - 1)
            f_eased = f * 0.88 + (f * f) * 0.12
            z = z_bot + (z_belt - z_bot) * f_eased
            x = body_surface_x(y, z)
            ring.append(Vector((x, _plan_y_adjust(y, x), z)))

        x_belt_r = body_surface_x(y, z_belt)
        for k in range(1, n_top - 1):
            t_norm = 1.0 - 2.0 * (k / (n_top - 1))
            x = x_belt_r * t_norm
            z = body_top_z(y, t_norm)
            ring.append(Vector((x, _plan_y_adjust(y, x), z)))

        for k in range(n_side - 1, -1, -1):
            f = k / (n_side - 1)
            f_eased = f * 0.88 + (f * f) * 0.12
            z = z_bot + (z_belt - z_bot) * f_eased
            x = -body_surface_x(y, z)
            ring.append(Vector((x, _plan_y_adjust(y, x), z)))

        ring.append(Vector((-max(0.02, x_bot_r - lip_in), _plan_y_adjust(y, x_bot_r - lip_in), z_lip_in)))
        rings.append(ring)

    builder.add_loft(rings, MAT_YELLOW, closed_ring=False, smooth=True, flip=True)

    # Clean Curved Quad-Grid Front & Rear Fascia Walls
    def _build_end_fascia_grid(is_front: bool):
        y_end = 2.288 if is_front else -2.288
        z_lo = 0.215 if is_front else 0.240
        n_x = 12
        n_z = 6
        grid = []
        for iz in range(n_z):
            fz = iz / (n_z - 1)
            row = []
            for ix in range(n_x + 1):
                t = -1.0 + 2.0 * (ix / n_x)
                z_top_col = body_top_z(y_end, t)
                z = z_lo + (z_top_col - z_lo) * fz
                x_max_z = body_surface_x(y_end, z)
                x = x_max_z * t
                y_w = front_wall_y(x, z) if is_front else rear_wall_y(x, z)
                if iz == n_z - 1:
                    y_w = _plan_y_adjust(y_end, x)
                row.append(Vector((x, y_w, z)))
            grid.append(row)
        builder.add_loft(grid, MAT_YELLOW, closed_ring=False, smooth=True, flip=(not is_front))

    _build_end_fascia_grid(is_front=True)
    _build_end_fascia_grid(is_front=False)


def build_fender_flares_and_wheelhouses(builder: CabMeshBuilder):
    """Build feathered circular fender arch flares & deep matte-black inner wheelhouse drums."""
    z_sill = 0.172
    th_start = math.asin(clamp((z_sill - Z_AXLE) / R_ARCH, -0.95, 0.95))
    th_end = math.pi - th_start
    n_seg = 24

    for side in (-1.0, 1.0):
        for yw in (Y_FRONT_AXLE, Y_REAR_AXLE):
            flare_rings = []
            for i in range(n_seg + 1):
                u = i / n_seg
                th = th_start + (th_end - th_start) * u
                cy, sz = math.cos(th), math.sin(th)
                y_in = yw + (R_ARCH - 0.002) * cy
                z_in = max(z_sill, Z_AXLE + (R_ARCH - 0.002) * sz)
                env = math.sin(math.pi * u) ** 0.70
                band = 0.012 + 0.032 * env
                y_out = yw + (R_ARCH + band) * cy
                z_out = max(z_sill, Z_AXLE + (R_ARCH + band) * sz)

                x_skin_in = body_surface_x(y_in, z_in)
                x_skin_out = body_surface_x(y_out, z_out)
                lip_crown = 0.011 * env

                sec = [
                    Vector((side * (x_skin_in - 0.032), y_in, z_in)),
                    Vector((side * (x_skin_in + 0.003 + lip_crown), y_in, z_in)),
                    Vector((side * (x_skin_in + 0.010 + lip_crown), yw + (R_ARCH + band * 0.42) * cy, max(z_sill, Z_AXLE + (R_ARCH + band * 0.42) * sz))),
                    Vector((side * (x_skin_out - 0.003), y_out, z_out)),
                    Vector((side * (x_skin_out - 0.022), y_out, z_out)),
                ]
                flare_rings.append(sec)

            builder.add_loft(
                flare_rings, MAT_YELLOW, closed_ring=True, cap_start=True, cap_end=True,
                smooth=True, flip=(side > 0),
            )

            # Matte-black recessed wheelhouse inner drum
            r_well = R_ARCH + 0.018
            x_outer_well = 0.842
            x_inner_well = 0.560
            well_rings = []
            for x_w in (x_inner_well, x_outer_well):
                pts = []
                for i in range(n_seg + 1):
                    th = (th_start - 0.05) + ((th_end + 0.05) - (th_start - 0.05)) * (i / n_seg)
                    py = yw + r_well * math.cos(th)
                    pz = max(0.168, Z_AXLE + r_well * math.sin(th))
                    pts.append(Vector((side * x_w, py, pz)))
                well_rings.append(pts)
            builder.add_loft(well_rings, MAT_DARK_TRIM, closed_ring=False, smooth=True, flip=(side < 0))
            vc = builder.bm.verts.new(Vector((side * x_inner_well, yw, 0.24)))
            ring_v = [builder.bm.verts.new(p) for p in well_rings[0]]
            for i in range(len(ring_v) - 1):
                tri = [vc, ring_v[i], ring_v[i + 1]] if side > 0 else [vc, ring_v[i + 1], ring_v[i]]
                builder.add_face(tri, MAT_DARK_TRIM, smooth=False)


def build_underbody_chassis(builder: CabMeshBuilder):
    """Compact matte-black aerodynamic underbody floorpan, rocker sills & rear mufflers."""
    builder.add_beveled_box((1.14, 4.26, 0.055), (0.0, 0.0, 0.195), MAT_DARK_TRIM, bevel=0.0, segs=0, smooth=False)
    for side in (-1.0, 1.0):
        builder.add_beveled_box((0.29, 1.96, 0.050), (side * 0.69, 0.03, 0.192), MAT_DARK_TRIM, bevel=0.0, segs=0, smooth=False)
        builder.add_cylinder(0.058, 0.42, (side * 0.50, -1.96, 0.245), MAT_DARK_TRIM, segments=12, bevel=0.0, rot_euler=(math.pi * 0.5, 0.0, 0.0))
    builder.add_beveled_box((1.30, 0.46, 0.055), (0.0, 1.98, 0.205), MAT_DARK_TRIM, bevel=0.0, segs=0, smooth=False)
    builder.add_beveled_box((1.32, 0.46, 0.060), (0.0, -1.98, 0.220), MAT_DARK_TRIM, bevel=0.0, segs=0, smooth=False)


# =============================================================================
# MULTI-LAYERED GREENHOUSE (DARK GLASS, QUAD-GRID ROOF, SEAMLESS A/B/C PILLARS)
# =============================================================================

def _greenhouse_ring(u_h: float):
    bulge_x = 0.025 * math.sin(math.pi * u_h)
    bulge_y = 0.018 * math.sin(math.pi * u_h)

    y_front_c = 1.045 + (0.340 - 1.045) * u_h + bulge_y * 0.65
    y_rear_c = -1.555 + (-0.820 - (-1.555)) * u_h - bulge_y * 0.65

    z_front_c = 0.930 + (1.404 - 0.930) * (u_h ** 0.94)
    z_rear_c = 0.980 + (1.394 - 0.980) * (u_h ** 0.94)

    y_front_side = 0.960 + (0.265 - 0.960) * u_h + bulge_y * 0.35
    y_rear_side = -1.475 + (-0.765 - (-1.475)) * u_h - bulge_y * 0.35

    hw_front = 0.785 + (0.598 - 0.785) * u_h + bulge_x
    hw_mid = 0.812 + (0.618 - 0.812) * u_h + bulge_x
    hw_rear = 0.782 + (0.594 - 0.782) * u_h + bulge_x

    pts = []
    n_f = 10
    for i in range(n_f):
        t = -1.0 + 2.0 * (i / n_f)
        x = hw_front * t
        curve = 1.0 - t * t
        y = y_front_side + (y_front_c - y_front_side) * (curve ** 0.85)
        z = z_front_c - 0.016 * (t * t)
        pts.append(Vector((x, y, z)))

    n_s = 12
    for i in range(n_s):
        t = i / n_s
        y = y_front_side + (y_rear_side - y_front_side) * t
        s_mid = math.sin(math.pi * t)
        hw = hw_front * (1.0 - t) + hw_rear * t + (hw_mid - 0.5 * (hw_front + hw_rear)) * s_mid
        z_lin = (z_front_c - 0.016) * (1.0 - t) + (z_rear_c - 0.016) * t
        z_arch = 0.022 * s_mid * (u_h ** 0.7)
        pts.append(Vector((hw, y, z_lin + z_arch)))

    n_r = 10
    for i in range(n_r):
        t = 1.0 - 2.0 * (i / n_r)
        x = hw_rear * t
        curve = 1.0 - t * t
        y = y_rear_side + (y_rear_c - y_rear_side) * (curve ** 0.85)
        z = z_rear_c - 0.016 * (t * t)
        pts.append(Vector((x, y, z)))

    for i in range(n_s):
        t = 1.0 - (i / n_s)
        y = y_front_side + (y_rear_side - y_front_side) * t
        s_mid = math.sin(math.pi * t)
        hw = hw_front * (1.0 - t) + hw_rear * t + (hw_mid - 0.5 * (hw_front + hw_rear)) * s_mid
        z_lin = (z_front_c - 0.016) * (1.0 - t) + (z_rear_c - 0.016) * t
        z_arch = 0.022 * s_mid * (u_h ** 0.7)
        pts.append(Vector((-hw, y, z_lin + z_arch)))

    return pts


def _sample_polyline_at_y(pts, y_target: float) -> Vector:
    for i in range(len(pts) - 1):
        p0, p1 = pts[i], pts[i + 1]
        if (p0.y >= y_target >= p1.y) or (p1.y >= y_target >= p0.y):
            dy = p1.y - p0.y
            t = 0.0 if abs(dy) < 1e-6 else (y_target - p0.y) / dy
            return p0.lerp(p1, clamp(t, 0.0, 1.0))
    return pts[0] if abs(pts[0].y - y_target) < abs(pts[-1].y - y_target) else pts[-1]


def build_greenhouse(builder: CabMeshBuilder):
    """Build curved dark-tinted glasshouse, pinch-free quad-grid dome roof, seamless A/B/C pillars & chrome DLO."""
    # 1. Curved Dark-Tinted Glasshouse Shell
    glass_rings = []
    for uh in (0.0, 0.18, 0.38, 0.58, 0.78, 0.92, 1.0):
        raw = _greenhouse_ring(uh)
        inset = []
        for p in raw:
            q = p.copy()
            q.x *= 0.986
            if uh == 0.0:
                q.z -= 0.018
            inset.append(q)
        glass_rings.append(inset)
    builder.add_loft(glass_rings, MAT_GLASS, closed_ring=True, smooth=True, flip=True)

    # 2. Pinch-Free Compound-Dome Quad-Grid Painted Yellow Roof (Z_max = 1.430 m!)
    n_ry, n_rx = 11, 11
    roof_grid = []
    for iy in range(n_ry):
        fy = iy / (n_ry - 1)
        y_side = -0.775 + (0.275 - (-0.775)) * fy
        y_center = -0.825 + (0.345 - (-0.825)) * fy
        s_mid = math.sin(math.pi * fy)
        hw = 0.614 + 0.022 * s_mid
        z_rail = 1.380 * (1.0 - fy) + 1.390 * fy + 0.022 * s_mid
        z_crown = 1.400 * (1.0 - fy) + 1.408 * fy + 0.024 * s_mid

        row = []
        for ix in range(n_rx):
            t = -1.0 + 2.0 * (ix / (n_rx - 1))
            x = hw * t
            curve = 1.0 - t * t
            y = y_side + (y_center - y_side) * (curve ** 0.85)
            z = z_rail + (z_crown - z_rail) * (curve ** 0.78)
            row.append(Vector((x, y, z)))
        roof_grid.append(row)
    builder.add_loft(roof_grid, MAT_YELLOW, closed_ring=False, smooth=True, flip=True)

    for iy_end, is_front in ((0, False), (-1, True)):
        top_edge = roof_grid[iy_end]
        bot_edge = [Vector((p.x * 0.99, p.y + (-0.012 if is_front else 0.012), p.z - 0.020)) for p in top_edge]
        builder.add_loft([bot_edge, top_edge], MAT_YELLOW, closed_ring=False, smooth=True, flip=(not is_front))

    # Twin subtle dark roof drip channels
    for side in (-1.0, 1.0):
        drip_pts = [Vector((side * (0.542 + 0.018 * math.sin(math.pi * k / 8.0)), 0.24 - 0.99 * k / 8.0, 1.396 + 0.020 * math.sin(math.pi * k / 8.0))) for k in range(9)]
        builder.add_quad_ribbon(drip_pts, lambda i, p: Vector((0.014, 0.0, 0.0)), lambda i, p: Vector((0.0, 0.0, 0.004)), MAT_DARK_TRIM, smooth=True)

    # Low-profile sleek rear roof shark-fin antenna (doesn't obstruct rear "TAXI" sign!)
    fin_rings = []
    for fy, fw, fh in ((-0.50, 0.005, 0.010), (-0.55, 0.014, 0.028), (-0.61, 0.017, 0.044), (-0.66, 0.014, 0.048), (-0.68, 0.005, 0.040)):
        zb = 1.402 + 0.010 * math.exp(-(((fy + 0.35) / 0.35) ** 2))
        fin_rings.append([
            Vector((-fw, fy, zb - 0.006)),
            Vector(( fw, fy, zb - 0.006)),
            Vector(( fw * 0.30, fy, zb + fh)),
            Vector((-fw * 0.30, fy, zb + fh)),
        ])
    builder.add_loft(fin_rings, MAT_YELLOW, closed_ring=True, cap_start=True, cap_end=True, smooth=True, flip=True)

    # 3. Seamless Flush A-Pillar -> Cant-Rail Arch + B-Pillar + Sculpted C-Pillar!
    r_top = _greenhouse_ring(1.0)
    for side in (-1.0, 1.0):
        # Smooth continuous arch tucked flush into the roof rail corner (ZERO protruding corner horns!)
        arch_pts = []
        for k in range(9):
            uh = k / 8.0
            r = _greenhouse_ring(uh)
            p = r[10] if side > 0 else r[0]
            # Smoothly ease z_off down to -0.005 near roof header so tube sits flush with roof surface!
            z_off = 0.004 - 0.009 * (uh ** 2)
            arch_pts.append(Vector((p.x + side * 0.004, p.y - 0.008, p.z + z_off)))

        side_idxs = list(range(11, 22)) if side > 0 else list(range(43, 32, -1))
        for idx in side_idxs:
            p = r_top[idx]
            arch_pts.append(Vector((p.x + side * 0.004, p.y, p.z - 0.006)))

        builder.add_tube_along_curve(arch_pts, rx=0.020, rz=0.020, mat_idx=MAT_YELLOW, radial_segs=8, smooth=True)

        a_gask = [Vector((p.x - side * 0.012, p.y + 0.010, p.z - 0.002)) for p in arch_pts[:9]]
        builder.add_tube_along_curve(a_gask, rx=0.009, rz=0.009, mat_idx=MAT_DARK_TRIM, radial_segs=6, smooth=True)

        # Flush Gloss-Black B-Pillar
        b_rings = []
        for k in range(7):
            uh = k / 6.0
            r = _greenhouse_ring(uh)
            side_pts = [r[i] for i in (range(10, 23) if side > 0 else ([0] + list(range(43, 31, -1))))]
            p_b = _sample_polyline_at_y(side_pts, -0.10)
            w_b = 0.056 - 0.008 * uh
            x_out = p_b.x + side * 0.005
            x_in = p_b.x - side * 0.016
            b_rings.append([
                Vector((x_out, p_b.y + w_b, p_b.z)),
                Vector((x_out, p_b.y - w_b, p_b.z)),
                Vector((x_in,  p_b.y - w_b, p_b.z)),
                Vector((x_in,  p_b.y + w_b, p_b.z)),
            ])
        builder.add_loft(b_rings, MAT_DARK_TRIM, closed_ring=True, cap_start=True, cap_end=True, smooth=True, flip=(side < 0))

        # Sculpted Painted C-Pillar Sail Panel (flush into roof rail at uh=1.0!)
        c_rings = []
        for k in range(9):
            uh = k / 8.0
            r = _greenhouse_ring(uh)
            p_rear_corner = r[22] if side > 0 else r[32]
            sail_fwd = 0.34 - 0.16 * (uh ** 0.85)
            side_pts = [r[i] for i in (range(10, 23) if side > 0 else ([0] + list(range(43, 31, -1))))]
            p_fwd = _sample_polyline_at_y(side_pts, p_rear_corner.y + sail_fwd)
            p_back = Vector((p_rear_corner.x - side * 0.045, p_rear_corner.y - 0.040, p_rear_corner.z - 0.006))
            z_top_tuck = -0.006 * (uh ** 2)
            sec = [
                Vector((p_fwd.x - side * 0.012, p_fwd.y, p_fwd.z + z_top_tuck)),
                Vector((p_fwd.x + side * 0.011, p_fwd.y - 0.012, p_fwd.z + z_top_tuck)),
                Vector((p_rear_corner.x + side * 0.014, p_rear_corner.y + 0.010, p_rear_corner.z + z_top_tuck)),
                Vector((p_back.x + side * 0.006, p_back.y, p_back.z + z_top_tuck)),
                Vector((p_back.x - side * 0.018, p_back.y + 0.020, p_back.z - 0.004)),
                Vector((p_rear_corner.x - side * 0.030, p_rear_corner.y + 0.060, p_rear_corner.z - 0.006)),
            ]
            c_rings.append(sec)
        builder.add_loft(c_rings, MAT_YELLOW, closed_ring=True, cap_start=True, cap_end=True, smooth=True, flip=(side > 0))

        # Bright Chrome Window Beltline & Upper DLO Surround Molding
        r_base = _greenhouse_ring(0.03)
        side_base = [r_base[i] for i in (range(10, 23) if side > 0 else ([0] + list(range(43, 31, -1))))]
        belt_pts = [Vector((_sample_polyline_at_y(side_base, 0.93 - 2.06 * k / 11.0).x + side * 0.010, 0.93 - 2.06 * k / 11.0, _sample_polyline_at_y(side_base, 0.93 - 2.06 * k / 11.0).z + 0.005)) for k in range(12)]
        builder.add_quad_ribbon(belt_pts, lambda i, p: Vector((0.0, 0.0, 0.020)), lambda i, p, s=side: Vector((s * 0.011, 0.0, 0.0)), MAT_CHROME, smooth=True)

        upper_dlo = [Vector((r_top[idx].x + side * 0.008, r_top[idx].y, r_top[idx].z - 0.018)) for idx in side_idxs]
        builder.add_quad_ribbon(upper_dlo, lambda i, p: Vector((0.0, 0.0, 0.014)), lambda i, p, s=side: Vector((s * 0.009, 0.0, 0.0)), MAT_CHROME, smooth=True)

    # 4. Windshield Cowl Vent Panel & Twin Articulated Wipers
    cowl_rings = []
    for t in (-1.0, -0.60, -0.25, 0.0, 0.25, 0.60, 1.0):
        x = 0.75 * t
        curve = 1.0 - t * t
        y_f = 1.015 + 0.060 * curve
        y_b = 0.945 + 0.060 * curve
        z_c = 0.932 + 0.022 * curve
        cowl_rings.append([
            Vector((x, y_f, z_c - 0.012)),
            Vector((x, y_f, z_c + 0.008)),
            Vector((x, y_b, z_c + 0.014)),
            Vector((x, y_b, z_c - 0.010)),
        ])
    builder.add_loft(cowl_rings, MAT_DARK_TRIM, closed_ring=True, cap_start=True, cap_end=True, smooth=True, flip=False)

    for x0, x1 in ((-0.62, -0.04), (0.04, 0.62)):
        w_pts = []
        for k in range(5):
            s = k / 4.0
            x = x0 + (x1 - x0) * s
            tn = x / 0.785
            curve = max(0.0, 1.0 - tn * tn)
            w_pts.append(Vector((x, 0.955 + 0.068 * curve - 0.025 * s, 0.954 + 0.022 * (1.0 - tn * tn) + 0.018 * s)))
        builder.add_tube_along_curve(w_pts, rx=0.007, rz=0.007, mat_idx=MAT_DARK_TRIM, radial_segs=6, smooth=True)


# =============================================================================
# STEPPED FRONT FASCIA (+Y): SEAMLESS WRAP BUMPER, CHROME GRILLE, DUAL LEDS
# =============================================================================

def build_front_fascia(builder: CabMeshBuilder):
    """Build seamless wrap-around stepped front bumper, chrome grille, dual-projector LEDs & fog pods."""
    # 1. Seamlessly Feathered Wrap-Around Sculpted Front Bumper (blends flush into fenders at +/-X!)
    b_rings = []
    n_bx = 16
    for k in range(n_bx + 1):
        t = -1.0 + 2.0 * (k / n_bx)
        # Smooth feather factor: 1.0 across front nose, smoothly 0.0 at fender blend corners!
        env = 1.0 - smoothstep(0.76, 1.00, abs(t))
        x_w = 0.865 * t
        y_wall_top = front_wall_y(x_w, 0.48) - 0.025
        y_wall_bot = front_wall_y(x_w, 0.21) - 0.040
        # Blend proud bumper smoothly flush back into front_wall_y at corners so ZERO side-cap step appears!
        y_bmp_top = y_wall_top + (front_bumper_y(x_w, 0.46) - 0.004 - y_wall_top) * (0.20 + 0.80 * env)
        y_bmp_mid = y_wall_top + (front_bumper_y(x_w, 0.38) - y_wall_top) * (0.18 + 0.82 * env)
        y_bmp_low = y_wall_bot + (front_bumper_y(x_w, 0.25) - 0.010 - y_wall_bot) * (0.20 + 0.80 * env)
        # Keep outer corner tucked flush inside fender surface
        x_cap = x_w if env > 0.05 else math.copysign(min(abs(x_w), body_surface_x(y_bmp_mid, 0.38) - 0.008), x_w)
        sec = [
            Vector((x_cap * 0.97, y_wall_top, 0.488)),
            Vector((x_cap,        y_bmp_top,  0.476)),
            Vector((x_cap,        y_bmp_mid,  0.388)),
            Vector((x_cap,        y_bmp_low,  0.248)),
            Vector((x_cap * 0.96, y_wall_bot, 0.202)),
        ]
        b_rings.append(sec)
    builder.add_loft(b_rings, MAT_YELLOW, closed_ring=True, cap_start=True, cap_end=True, smooth=True, flip=False)

    # Matte-black aerodynamic Front Chin Splitter Lip tucked cleanly under bumper corners
    chin_pts = [Vector((0.72 * (-1.0 + 2.0 * k / 12.0), front_bumper_y(0.72 * (-1.0 + 2.0 * k / 12.0), 0.22) - 0.018, 0.198)) for k in range(13)]
    builder.add_quad_ribbon(chin_pts, lambda i, p: Vector((0.0, 0.0, 0.028)), lambda i, p: Vector((0.0, 0.020, 0.0)), MAT_DARK_TRIM, smooth=True)

    # 2. Bold Trapezoidal Multi-Slatted Chrome Front Grille
    gz0, gz1 = 0.495, 0.735
    gw0, gw1 = 0.365, 0.440
    back_rings = []
    for z in (gz0, 0.615, gz1):
        f = (z - gz0) / (gz1 - gz0)
        gw = gw0 + (gw1 - gw0) * (f ** 0.75)
        back_rings.append([Vector((gw * (-1.0 + 2.0 * k / 10.0), front_wall_y(gw * (-1.0 + 2.0 * k / 10.0), z) + 0.008, z)) for k in range(11)])
    builder.add_loft(back_rings, MAT_DARK_TRIM, closed_ring=False, smooth=False, flip=False)

    frame_pts = []
    for k in range(7):
        t = -1.0 + 2.0 * (k / 6.0)
        x = gw1 * t
        z = gz1 - 0.008 * (t * t)
        frame_pts.append(Vector((x, front_wall_y(x, z) + 0.022, z)))
    for k in range(1, 4):
        f = k / 3.0
        z = gz1 - (gz1 - gz0) * f
        x = gw1 + (gw0 - gw1) * (f ** 1.1)
        frame_pts.append(Vector((x, front_wall_y(x, z) + 0.022, z)))
    for k in range(1, 7):
        t = 1.0 - 2.0 * (k / 6.0)
        x = gw0 * t
        z = gz0 + 0.006 * (t * t)
        frame_pts.append(Vector((x, front_wall_y(x, z) + 0.022, z)))
    for k in range(1, 3):
        f = 1.0 - (k / 3.0)
        z = gz1 - (gz1 - gz0) * f
        x = -(gw1 + (gw0 - gw1) * (f ** 1.1))
        frame_pts.append(Vector((x, front_wall_y(x, z) + 0.022, z)))
    builder.add_tube_along_curve(frame_pts, rx=0.015, rz=0.017, mat_idx=MAT_CHROME, radial_segs=8, closed_curve=True, smooth=True)

    for z_bar in (0.540, 0.588, 0.636, 0.684):
        f = (z_bar - gz0) / (gz1 - gz0)
        gw = (gw0 + (gw1 - gw0) * (f ** 0.75)) - 0.010
        bar_pts = [Vector((gw * (-1.0 + 2.0 * k / 8.0), front_wall_y(gw * (-1.0 + 2.0 * k / 8.0), z_bar) + 0.016, z_bar)) for k in range(9)]
        builder.add_quad_ribbon(bar_pts, lambda i, p: Vector((0.0, 0.0, 0.014)), lambda i, p: Vector((0.0, 0.015, 0.0)), MAT_CHROME, smooth=True)

    y_emb = front_wall_y(0.0, 0.618) + 0.028
    builder.add_cylinder(0.052, 0.016, (0.0, y_emb, 0.618), MAT_CHROME, segments=20, bevel=0.002, rot_euler=(math.pi * 0.5, 0.0, 0.0))
    builder.add_cylinder(0.038, 0.018, (0.0, y_emb + 0.002, 0.618), MAT_DARK_TRIM, segments=18, bevel=0.0, rot_euler=(math.pi * 0.5, 0.0, 0.0))
    builder.add_beveled_box((0.058, 0.010, 0.014), (0.0, y_emb + 0.008, 0.618), MAT_CHROME, bevel=0.0, segs=0, smooth=False)

    # 3. Dramatic Wrap-Around Dual-Projector LED Headlights + Chrome Brow + Flush Amber Markers
    for side in (-1.0, 1.0):
        hl_cols = []
        for k in range(9):
            s = k / 8.0
            if s <= 0.68:
                u = s / 0.68
                x = side * (0.450 + 0.378 * u)
                z_lo = 0.562 + 0.054 * (u ** 1.1)
                z_hi = 0.728 + 0.026 * math.sin(math.pi * u)
                y_face = front_wall_y(x, 0.5 * (z_lo + z_hi)) + 0.018
            else:
                u = (s - 0.68) / 0.32
                y_face = front_wall_y(0.828, 0.66) + 0.014 - 0.160 * u
                z_lo = 0.616 + 0.050 * u
                z_hi = 0.734 + 0.016 * u
                x = side * (body_surface_x(y_face, 0.5 * (z_lo + z_hi)) + 0.005)
            col = [
                Vector((x - side * 0.012, y_face - 0.028, z_lo)),
                Vector((x,                y_face + 0.007, z_lo + 0.008)),
                Vector((x,                y_face + 0.007, z_hi - 0.008)),
                Vector((x - side * 0.012, y_face - 0.028, z_hi)),
            ]
            hl_cols.append(col)
        builder.add_loft(hl_cols, MAT_DARK_TRIM, closed_ring=True, cap_start=True, cap_end=True, smooth=True, flip=(side < 0))

        brow_pts = []
        for k in range(9):
            s = k / 8.0
            if s <= 0.70:
                u = s / 0.70
                x = side * (0.445 + 0.382 * u)
                z = 0.730 + 0.022 * math.sin(math.pi * u)
                y = front_wall_y(x, z) + 0.024
            else:
                u = (s - 0.70) / 0.30
                y = front_wall_y(0.827, 0.73) + 0.016 - 0.145 * u
                z = 0.734 + 0.014 * u
                x = side * (body_surface_x(y, z) + 0.008)
            brow_pts.append(Vector((x, y, z)))
        builder.add_quad_ribbon(brow_pts, lambda i, p: Vector((0.0, 0.0, 0.013)), lambda i, p, sd=side: Vector((sd * 0.005, 0.009, 0.0)), MAT_CHROME, smooth=True)

        # Dual Chrome Projector Reflectors + Bright Glowing White LED Lenses
        for px_abs, pz, rad in ((0.545, 0.642, 0.045), (0.680, 0.658, 0.050)):
            px = side * px_abs
            py = front_wall_y(px, pz) + 0.018
            yaw = -side * math.radians(16 + (px_abs - 0.54) * 95)
            builder.add_cylinder(rad, 0.024, (px, py, pz), MAT_CHROME, segments=16, bevel=0.0, rot_euler=(math.pi * 0.5, 0.0, yaw))
            builder.add_cylinder(rad * 0.74, 0.022, (px + side * 0.004, py + 0.008, pz), MAT_HEADLIGHT, segments=16, bevel=0.003, rot_euler=(math.pi * 0.5, 0.0, yaw))

        # C-Shaped White LED DRL Strip
        drl_pts = [Vector((side * (0.460 + 0.360 * k / 7.0), front_wall_y(0.460 + 0.360 * k / 7.0, 0.578 + 0.054 * (k / 7.0) ** 1.25) + 0.026, 0.578 + 0.054 * (k / 7.0) ** 1.25)) for k in range(8)]
        builder.add_tube_along_curve(drl_pts, rx=0.0085, rz=0.0095, mat_idx=MAT_HEADLIGHT, radial_segs=6, smooth=True)

        # Flush Amber Side-Marker Accent (tucked cleanly inside headlamp side wrap — zero ear stickout!)
        amb_pts = []
        for k in range(5):
            s = k / 4.0
            y = 2.048 - 0.115 * s
            z = 0.668 + 0.030 * s
            x = side * (body_surface_x(y, z) + 0.005)
            amb_pts.append(Vector((x, y, z)))
        builder.add_quad_ribbon(amb_pts, lambda i, p: Vector((0.0, 0.0, 0.030)), lambda i, p, sd=side: Vector((sd * 0.005, 0.0, 0.0)), MAT_SIGN_AMBER, smooth=True)

    # 4. Lower Bumper Air Intake, Chrome Bar, Fog Pods & Flush Front NYC License Plate!
    low_rings = []
    for z in (0.245, 0.365):
        lw = 0.48 if z < 0.30 else 0.44
        low_rings.append([Vector((lw * (-1.0 + 2.0 * k / 8.0), front_bumper_y(lw * (-1.0 + 2.0 * k / 8.0), z) + 0.003, z)) for k in range(9)])
    builder.add_loft(low_rings, MAT_DARK_TRIM, closed_ring=False, smooth=False, flip=False)

    for z_s, m_s in ((0.270, MAT_CHROME), (0.310, MAT_DARK_TRIM), (0.348, MAT_DARK_TRIM)):
        s_pts = [Vector((0.45 * (-1.0 + 2.0 * k / 8.0), front_bumper_y(0.45 * (-1.0 + 2.0 * k / 8.0), z_s) + 0.006, z_s)) for k in range(9)]
        builder.add_quad_ribbon(s_pts, lambda i, p: Vector((0.0, 0.0, 0.011)), lambda i, p: Vector((0.0, 0.008, 0.0)), m_s, smooth=True)

    fb_chrome = [Vector((0.72 * (-1.0 + 2.0 * k / 10.0), front_bumper_y(0.72 * (-1.0 + 2.0 * k / 10.0), 0.445) + 0.002, 0.445)) for k in range(11)]
    builder.add_quad_ribbon(fb_chrome, lambda i, p: Vector((0.0, 0.0, 0.014)), lambda i, p: Vector((0.0, 0.007, 0.0)), MAT_CHROME, smooth=True)

    for side in (-1.0, 1.0):
        fx = side * 0.645
        fz = 0.315
        fy = front_bumper_y(fx, fz) + 0.001
        yaw = -side * math.radians(22)
        builder.add_beveled_box((0.160, 0.028, 0.092), (fx, fy - 0.005, fz), MAT_DARK_TRIM, bevel=0.006, segs=1, rot_euler=(0.0, 0.0, yaw), smooth=True)
        builder.add_cylinder(0.036, 0.016, (fx, fy + 0.004, fz), MAT_CHROME, segments=14, bevel=0.0, rot_euler=(math.pi * 0.5, 0.0, yaw))
        builder.add_cylinder(0.027, 0.014, (fx + side * 0.002, fy + 0.008, fz), MAT_HEADLIGHT, segments=14, bevel=0.0, rot_euler=(math.pi * 0.5, 0.0, yaw))

    # Front NYC License Plate (front surface lands cleanly at EXACT Y = +2.3750 m!)
    yp = 2.365
    builder.add_beveled_box((0.314, 0.010, 0.158), (0.0, yp, 0.390), MAT_DARK_TRIM, bevel=0.0, segs=0, smooth=False)
    builder.add_beveled_box((0.296, 0.006, 0.140), (0.0, yp + 0.005, 0.390), MAT_WHITE, bevel=0.0, segs=0, smooth=False)
    builder.add_beveled_box((0.274, 0.004, 0.020), (0.0, yp + 0.008, 0.444), MAT_YELLOW, bevel=0.0, segs=0, smooth=False)
    builder.add_beveled_box((0.220, 0.004, 0.042), (0.0, yp + 0.008, 0.388), MAT_DARK_TRIM, bevel=0.0, segs=0, smooth=False)


# =============================================================================
# STEPPED REAR FASCIA (-Y): FLUSH RUBY TAILLIGHTS, SEAMLESS BUMPER, DIFFUSER, EXHAUSTS
# =============================================================================

def build_rear_fascia(builder: CabMeshBuilder):
    """Build seamless wrap-around rear bumper, flush ruby-red LED taillights, chrome bar, diffuser & dual exhausts."""
    # 1. Seamlessly Feathered Wrap-Around Sculpted Rear Bumper (blends smoothly into rear fenders!)
    rb_rings = []
    n_bx = 16
    for k in range(n_bx + 1):
        t = -1.0 + 2.0 * (k / n_bx)
        env = 1.0 - smoothstep(0.76, 1.00, abs(t))
        x_w = 0.862 * t
        y_wall_top = rear_wall_y(x_w, 0.56) + 0.025
        y_wall_bot = rear_wall_y(x_w, 0.22) + 0.045
        y_bmp_top = y_wall_top + (rear_bumper_y(x_w, 0.54) + 0.005 - y_wall_top) * (0.20 + 0.80 * env)
        y_bmp_mid = y_wall_top + (rear_bumper_y(x_w, 0.43) - y_wall_top) * (0.18 + 0.82 * env)
        y_bmp_low = y_wall_bot + (rear_bumper_y(x_w, 0.29) + 0.012 - y_wall_bot) * (0.20 + 0.80 * env)
        x_cap = x_w if env > 0.05 else math.copysign(min(abs(x_w), body_surface_x(y_bmp_mid, 0.43) - 0.008), x_w)
        sec = [
            Vector((x_cap * 0.97, y_wall_top, 0.562)),
            Vector((x_cap,        y_bmp_top,  0.548)),
            Vector((x_cap,        y_bmp_mid,  0.435)),
            Vector((x_cap,        y_bmp_low,  0.295)),
            Vector((x_cap * 0.96, y_wall_bot, 0.215)),
        ]
        rb_rings.append(sec)
    builder.add_loft(rb_rings, MAT_YELLOW, closed_ring=True, cap_start=True, cap_end=True, smooth=True, flip=True)

    # 2. Flush Wrap-Around Saturated Ruby-Red LED Taillights (NO outer overhang!)
    for side in (-1.0, 1.0):
        tl_cols = []
        for k in range(9):
            s = k / 8.0
            if s <= 0.64:
                u = s / 0.64
                x_abs = 0.415 + 0.405 * u
                z_lo = 0.732 + 0.016 * (u ** 1.1)
                z_hi = 0.900 - 0.010 * (u ** 1.2)
                y_face = rear_wall_y(x_abs, 0.5 * (z_lo + z_hi)) - 0.015
                x_abs = min(x_abs, body_surface_x(y_face, 0.5 * (z_lo + z_hi)) + 0.002)
                x = side * x_abs
            else:
                u = (s - 0.64) / 0.36
                y_face = rear_wall_y(0.820, 0.82) - 0.010 + 0.195 * u
                z_lo = 0.748 + 0.022 * u
                z_hi = 0.890 - 0.012 * u
                x = side * (body_surface_x(y_face, 0.5 * (z_lo + z_hi)) + 0.005)
            col = [
                Vector((x - side * 0.012, y_face + 0.026, z_lo)),
                Vector((x,                y_face - 0.006, z_lo + 0.008)),
                Vector((x,                y_face - 0.006, z_hi - 0.008)),
                Vector((x - side * 0.012, y_face + 0.026, z_hi)),
            ]
            tl_cols.append(col)
        builder.add_loft(tl_cols, MAT_DARK_TRIM, closed_ring=True, cap_start=True, cap_end=True, smooth=True, flip=(side > 0))

        # Upper & Lower Glowing Deep Ruby-Red LED Light-Blades (flush along fender!)
        for z_off, thick in ((0.866, 0.038), (0.766, 0.034)):
            led_pts = []
            for k in range(9):
                s = k / 8.0
                if s <= 0.64:
                    u = s / 0.64
                    x_abs = 0.428 + 0.392 * u
                    z = z_off + (0.010 if z_off < 0.80 else -0.006) * u
                    y = rear_wall_y(x_abs, z) - 0.020
                    x_abs = min(x_abs, body_surface_x(y, z) + 0.005)
                    x = side * x_abs
                else:
                    u = (s - 0.64) / 0.36
                    y = rear_wall_y(0.820, z_off) - 0.012 + 0.185 * u
                    z = z_off + (0.018 if z_off < 0.80 else -0.010) * (0.5 + 0.5 * u)
                    x = side * (body_surface_x(y, z) + 0.009)
                led_pts.append(Vector((x, y, z)))
            builder.add_quad_ribbon(
                led_pts,
                lambda i, p, th=thick: Vector((0.0, 0.0, th)),
                lambda i, p, sd=side: Vector((sd * 0.004, -0.010, 0.0)),
                MAT_TAILLIGHT,
                smooth=True,
            )

        # Outer Vertical Ruby-Red C-Bar Connector flush on rear fender side
        c_pts = [Vector((side * (body_surface_x(-2.075, 0.770 + 0.098 * k / 3.0) + 0.009), -2.075, 0.770 + 0.098 * k / 3.0)) for k in range(4)]
        builder.add_quad_ribbon(c_pts, lambda i, p: Vector((0.0, 0.052, 0.0)), lambda i, p, sd=side: Vector((sd * 0.007, -0.003, 0.0)), MAT_TAILLIGHT, smooth=True)

        # Inset Clear White LED Reverse-Light Bar
        rev_pts = [Vector((side * (0.435 + 0.140 * k / 3.0), rear_wall_y(0.435 + 0.140 * k / 3.0, 0.816) - 0.020, 0.816)) for k in range(4)]
        builder.add_quad_ribbon(rev_pts, lambda i, p: Vector((0.0, 0.0, 0.028)), lambda i, p: Vector((0.0, -0.010, 0.0)), MAT_HEADLIGHT, smooth=True)

        # Inset Rich Glowing Amber Rear Turn-Signal Bar
        turn_pts = [Vector((side * (0.595 + 0.175 * k / 3.0), rear_wall_y(0.595 + 0.175 * k / 3.0, 0.818) - 0.020, 0.818 + 0.005 * k / 3.0)) for k in range(4)]
        builder.add_quad_ribbon(turn_pts, lambda i, p: Vector((0.0, 0.0, 0.028)), lambda i, p, sd=side: Vector((sd * 0.003, -0.010, 0.0)), MAT_SIGN_AMBER, smooth=True)

    # 3. Chrome Trunk Garnish Bar, Emblem, Rear NYC Plate & 3rd Brake Light
    bar_pts = [Vector((0.422 * (-1.0 + 2.0 * k / 8.0), rear_wall_y(0.422 * (-1.0 + 2.0 * k / 8.0), 0.822) - 0.017, 0.822)) for k in range(9)]
    builder.add_quad_ribbon(bar_pts, lambda i, p: Vector((0.0, 0.0, 0.024)), lambda i, p: Vector((0.0, -0.012, 0.0)), MAT_CHROME, smooth=True)

    y_re = rear_wall_y(0.0, 0.890) - 0.016
    builder.add_cylinder(0.038, 0.014, (0.0, y_re, 0.890), MAT_CHROME, segments=18, bevel=0.002, rot_euler=(math.pi * 0.5, 0.0, 0.0))
    builder.add_cylinder(0.026, 0.016, (0.0, y_re - 0.002, 0.890), MAT_DARK_TRIM, segments=16, bevel=0.0, rot_euler=(math.pi * 0.5, 0.0, 0.0))

    yrp = rear_wall_y(0.0, 0.700) - 0.012
    builder.add_beveled_box((0.386, 0.020, 0.182), (0.0, yrp + 0.004, 0.700), MAT_DARK_TRIM, bevel=0.005, segs=1, smooth=True)
    builder.add_beveled_box((0.304, 0.010, 0.148), (0.0, yrp - 0.005, 0.700), MAT_WHITE, bevel=0.0, segs=0, smooth=False)
    builder.add_beveled_box((0.284, 0.005, 0.022), (0.0, yrp - 0.009, 0.757), MAT_YELLOW, bevel=0.0, segs=0, smooth=False)
    builder.add_beveled_box((0.230, 0.005, 0.044), (0.0, yrp - 0.009, 0.700), MAT_DARK_TRIM, bevel=0.0, segs=0, smooth=False)
    builder.add_beveled_box((0.284, 0.005, 0.018), (0.0, yrp - 0.009, 0.643), MAT_YELLOW, bevel=0.0, segs=0, smooth=False)

    # High-mounted LED 3rd Brake Light
    builder.add_beveled_box((0.336, 0.024, 0.022), (0.0, -0.845, 1.368), MAT_DARK_TRIM, bevel=0.003, segs=1, rot_euler=(math.radians(-30), 0.0, 0.0), smooth=True)
    builder.add_beveled_box((0.310, 0.014, 0.014), (0.0, -0.854, 1.365), MAT_TAILLIGHT, bevel=0.0, segs=0, rot_euler=(math.radians(-30), 0.0, 0.0), smooth=False)

    # 4. Bumper Step Pad, Chrome Bar (lands at EXACT -2.375 m!), Red Reflectors, Diffuser & Dual Exhausts
    pad_pts = [Vector((0.55 * (-1.0 + 2.0 * k / 8.0), rear_bumper_y(0.55 * (-1.0 + 2.0 * k / 8.0), 0.54) + 0.018, 0.556)) for k in range(9)]
    builder.add_quad_ribbon(pad_pts, lambda i, p: Vector((0.0, 0.034, 0.0)), lambda i, p: Vector((0.0, 0.0, 0.007)), MAT_DARK_TRIM, smooth=True)

    rb_chrome = [Vector((0.72 * (-1.0 + 2.0 * k / 10.0), rear_bumper_y(0.72 * (-1.0 + 2.0 * k / 10.0), 0.455) - 0.001, 0.455)) for k in range(11)]
    builder.add_quad_ribbon(rb_chrome, lambda i, p: Vector((0.0, 0.0, 0.016)), lambda i, p: Vector((0.0, -0.008, 0.0)), MAT_CHROME, smooth=True)

    for side in (-1.0, 1.0):
        rx = side * 0.640
        rz = 0.375
        ry = rear_bumper_y(rx, rz) - 0.004
        builder.add_beveled_box((0.150, 0.012, 0.024), (rx, ry, rz), MAT_TAILLIGHT, bevel=0.003, segs=1, rot_euler=(0.0, 0.0, side * math.radians(18)), smooth=True)

    diff_pts = [Vector((0.70 * (-1.0 + 2.0 * k / 10.0), rear_bumper_y(0.70 * (-1.0 + 2.0 * k / 10.0), 0.275) + 0.016, 0.260)) for k in range(11)]
    builder.add_quad_ribbon(diff_pts, lambda i, p: Vector((0.0, 0.0, 0.116)), lambda i, p: Vector((0.0, -0.026, 0.0)), MAT_DARK_TRIM, smooth=True)
    for fx in (-0.30, -0.10, 0.10, 0.30):
        fy = rear_bumper_y(fx, 0.255) + 0.002
        builder.add_beveled_box((0.016, 0.042, 0.096), (fx, fy, 0.255), MAT_DARK_TRIM, bevel=0.0, segs=0, smooth=False)

    # Dual Polished Beveled Hollow-Tip Chrome Exhaust Tailpipes
    for side in (-1.0, 1.0):
        ex = side * 0.515
        ey = rear_bumper_y(ex, 0.242) - 0.005
        ez = 0.244
        builder.add_cylinder(0.044, 0.145, (ex, ey + 0.055, ez), MAT_CHROME, segments=24, bevel=0.004, rot_euler=(math.pi * 0.5, 0.0, 0.0))
        builder.add_cylinder(0.034, 0.026, (ex, ey - 0.014, ez), MAT_DARK_TRIM, segments=18, bevel=0.0, rot_euler=(math.pi * 0.5, 0.0, 0.0))


# =============================================================================
# SIDE DETAILS: SMOOTH CHECKERED STRIPE, NYC BADGES, DOOR SEAMS, HANDLES, MIRRORS
# =============================================================================

def build_side_livery_and_trim(builder: CabMeshBuilder):
    """Build smooth iconic NYC checkered stripe, door medallions, shut-line seams, handles & wing mirrors."""
    for side in (-1.0, 1.0):
        # 1. Iconic 2-Row Staggered Black-and-White NYC Checkered Side Accent Stripe
        y_start, y_end = 1.88, -1.96
        n_cols = 46
        dy_tile = (y_start - y_end) / n_cols
        z_bot_row, row_h = 0.778, 0.028

        grid_v = []
        for ir in range(3):
            z = z_bot_row + ir * row_h
            grid_v.append([builder.bm.verts.new(Vector((side * (body_surface_x(y_start - ic * dy_tile, z) + 0.0040), y_start - ic * dy_tile, z))) for ic in range(n_cols + 1)])

        for row in (0, 1):
            for col in range(n_cols):
                mat_c = MAT_DARK_TRIM if ((col + row) % 2) == 0 else MAT_WHITE
                quad = [grid_v[row][col], grid_v[row][col + 1], grid_v[row + 1][col + 1], grid_v[row + 1][col]]
                if side < 0:
                    quad.reverse()
                builder.add_face(quad, mat_c, smooth=True)

        for z_pin in (z_bot_row - 0.003, z_bot_row + 2.0 * row_h + 0.003):
            pin_pts = [Vector((side * (body_surface_x(y_start - (y_start - y_end) * k / 19.0, z_pin) + 0.0046), y_start - (y_start - y_end) * k / 19.0, z_pin)) for k in range(20)]
            builder.add_quad_ribbon(pin_pts, lambda i, p: Vector((0.0, 0.0, 0.0065)), lambda i, p, sd=side: Vector((sd * 0.003, 0.0, 0.0)), MAT_DARK_TRIM, smooth=True)

        # 2. Iconic NYC Taxi Side Medallion Badge & Fare Panel on Doors
        ym, zm = 0.42, 0.615
        xm = side * (body_surface_x(ym, zm) + 0.004)
        builder.add_cylinder(0.088, 0.006, (xm, ym, zm), MAT_DARK_TRIM, segments=24, bevel=0.0, rot_euler=(0.0, math.pi * 0.5, 0.0))
        builder.add_cylinder(0.068, 0.007, (xm + side * 0.001, ym, zm), MAT_YELLOW, segments=24, bevel=0.0, rot_euler=(0.0, math.pi * 0.5, 0.0))
        builder.add_beveled_box((0.005, 0.076, 0.022), (xm + side * 0.004, ym, zm + 0.022), MAT_DARK_TRIM, bevel=0.0, segs=0, smooth=False)
        builder.add_beveled_box((0.005, 0.022, 0.076), (xm + side * 0.004, ym, zm - 0.008), MAT_DARK_TRIM, bevel=0.0, segs=0, smooth=False)

        xb_num = side * (body_surface_x(0.18, 0.615) + 0.004)
        builder.add_beveled_box((0.005, 0.145, 0.036), (xb_num, 0.18, 0.615), MAT_DARK_TRIM, bevel=0.0, segs=0, smooth=False)
        builder.add_beveled_box((0.004, 0.125, 0.018), (xb_num + side * 0.002, 0.18, 0.615), MAT_WHITE, bevel=0.0, segs=0, smooth=False)

        xf = side * (body_surface_x(-0.46, 0.67) + 0.004)
        builder.add_beveled_box((0.005, 0.195, 0.065), (xf, -0.46, 0.67), MAT_DARK_TRIM, bevel=0.0, segs=0, smooth=False)
        builder.add_beveled_box((0.004, 0.172, 0.014), (xf + side * 0.002, -0.46, 0.686), MAT_WHITE, bevel=0.0, segs=0, smooth=False)
        builder.add_beveled_box((0.004, 0.148, 0.012), (xf + side * 0.002, -0.46, 0.656), MAT_WHITE, bevel=0.0, segs=0, smooth=False)

        # 3. Crisp Door, Hood & Trunk Shut-Line Seams (stopped cleanly before fascia drops!)
        for y_seam, z_lo, z_hi in ((0.920, 0.215, 0.935), (-0.100, 0.215, 0.958)):
            s_pts = [Vector((side * (body_surface_x(y_seam, z_lo + (z_hi - z_lo) * k / 7.0) + 0.003), y_seam, z_lo + (z_hi - z_lo) * k / 7.0)) for k in range(8)]
            builder.add_quad_ribbon(s_pts, lambda i, p: Vector((0.0, 0.006, 0.0)), lambda i, p, sd=side: Vector((sd * 0.0025, 0.0, 0.0)), MAT_DARK_TRIM, smooth=True)

        rd_pts = []
        for k in range(8):
            f = k / 7.0
            z = 0.520 + (0.978 - 0.520) * f
            y = -0.960 - 0.155 * (f ** 0.72)
            rd_pts.append(Vector((side * (body_surface_x(y, z) + 0.003), y, z)))
        builder.add_quad_ribbon(rd_pts, lambda i, p: Vector((0.0, 0.006, 0.0)), lambda i, p, sd=side: Vector((sd * 0.0025, 0.0, 0.0)), MAT_DARK_TRIM, smooth=True)

        hood_seam = []
        for k in range(8):
            y = 1.05 + (2.10 - 1.05) * (k / 7.0)
            x = side * (body_surface_x(y, interp_table(y, _BODY_TABLE)[2]) * 0.88)
            hood_seam.append(Vector((x, y, body_top_z(y, 0.88) + 0.003)))
        builder.add_quad_ribbon(hood_seam, lambda i, p: Vector((0.006, 0.0, 0.0)), lambda i, p: Vector((0.0, 0.0, 0.0025)), MAT_DARK_TRIM, smooth=True)

        trunk_seam = []
        for k in range(6):
            y = -1.55 - (2.16 - 1.55) * (k / 5.0)
            x = side * (body_surface_x(y, interp_table(y, _BODY_TABLE)[2]) * 0.82)
            trunk_seam.append(Vector((x, y, body_top_z(y, 0.82) + 0.003)))
        builder.add_quad_ribbon(trunk_seam, lambda i, p: Vector((0.006, 0.0, 0.0)), lambda i, p: Vector((0.0, 0.0, 0.0025)), MAT_DARK_TRIM, smooth=True)

        # 4. Lower Rocker Chrome & Satin-Black Protective Door Molding Strip
        m_pts = [Vector((side * (body_surface_x(0.96 - 1.88 * k / 9.0, 0.265) + 0.005), 0.96 - 1.88 * k / 9.0, 0.265)) for k in range(10)]
        builder.add_quad_ribbon(m_pts, lambda i, p: Vector((0.0, 0.0, 0.028)), lambda i, p, sd=side: Vector((sd * 0.009, 0.0, 0.0)), MAT_DARK_TRIM, smooth=True)
        c_pts = [Vector((p.x + side * 0.006, p.y, p.z + 0.002)) for p in m_pts]
        builder.add_quad_ribbon(c_pts, lambda i, p: Vector((0.0, 0.0, 0.011)), lambda i, p, sd=side: Vector((sd * 0.006, 0.0, 0.0)), MAT_CHROME, smooth=True)

        # 5. Four Sculpted Pull-Type Chrome-Accented Door Handles
        for yh, zh in ((0.08, 0.875), (-0.82, 0.892)):
            xh = side * body_surface_x(yh, zh)
            builder.add_beveled_box((0.008, 0.130, 0.040), (xh + side * 0.002, yh, zh), MAT_DARK_TRIM, bevel=0.0, segs=0, smooth=False)
            builder.add_beveled_box((0.022, 0.155, 0.024), (xh + side * 0.020, yh, zh + 0.002), MAT_CHROME, bevel=0.005, segs=1, smooth=True)
            builder.add_beveled_box((0.020, 0.026, 0.024), (xh + side * 0.010, yh + 0.064, zh + 0.002), MAT_YELLOW, bevel=0.003, segs=1, smooth=True)
            builder.add_beveled_box((0.020, 0.028, 0.024), (xh + side * 0.010, yh - 0.064, zh + 0.002), MAT_YELLOW, bevel=0.003, segs=1, smooth=True)

        # 6. Sculpted Aerodynamic Two-Tone Side Wing Mirrors (EXACT Outer Tip X = +/-0.9400 m!)
        builder.add_beveled_box((0.036, 0.140, 0.070), (side * 0.790, 0.775, 0.962), MAT_DARK_TRIM, bevel=0.006, segs=1, rot_euler=(0.0, side * math.radians(-12), 0.0), smooth=True)
        stalk_pts = [Vector((side * 0.795, 0.765, 0.968)), Vector((side * 0.832, 0.748, 0.985)), Vector((side * 0.860, 0.732, 1.005))]
        builder.add_tube_along_curve(stalk_pts, rx=0.014, rz=0.020, mat_idx=MAT_DARK_TRIM, radial_segs=8, smooth=True)

        mx, my, mz = side * 0.8752, 0.725, 1.028
        yaw_m = -side * math.radians(10)
        builder.add_beveled_box((0.116, 0.092, 0.060), (mx, my + 0.006, mz + 0.018), MAT_YELLOW, bevel=0.018, segs=2, rot_euler=(0.0, 0.0, yaw_m), smooth=True)
        builder.add_beveled_box((0.110, 0.086, 0.036), (mx - side * 0.002, my + 0.004, mz - 0.018), MAT_DARK_TRIM, bevel=0.008, segs=1, rot_euler=(0.0, 0.0, yaw_m), smooth=True)
        builder.add_beveled_box((0.094, 0.010, 0.066), (mx - side * 0.002, my - 0.037, mz + 0.004), MAT_GLASS, bevel=0.0, segs=0, rot_euler=(0.0, 0.0, yaw_m), smooth=False)
        builder.add_beveled_box((0.068, 0.010, 0.010), (mx + side * 0.014, my + 0.049, mz + 0.004), MAT_SIGN_AMBER, bevel=0.0, segs=0, rot_euler=(0.0, 0.0, yaw_m), smooth=False)

    # Fuel filler door on driver-side (-X) rear quarter panel
    yf, zf = -1.62, 0.855
    xf = -(body_surface_x(yf, zf) + 0.003)
    builder.add_beveled_box((0.004, 0.145, 0.115), (xf, yf, zf), MAT_DARK_TRIM, bevel=0.0, segs=0, smooth=False)
    builder.add_beveled_box((0.005, 0.132, 0.102), (xf - 0.001, yf, zf), MAT_YELLOW, bevel=0.0, segs=0, smooth=False)


# =============================================================================
# ICONIC GLOWING NYC TAXI ROOF MEDALLION LIGHT BOX (Z = 1.422 TO EXACT 1.580 M!)
# =============================================================================

def _add_block_letter(builder: CabMeshBuilder, ch: str, cx: float, y_face: float, cz: float, w: float, h: float, depth: float, face_sign: float):
    st = w * 0.24

    def bar(lx0, lz0, lx1, lz1, thick=st):
        p0 = Vector((cx - face_sign * lx0 * w, y_face + face_sign * depth * 0.45, cz + lz0 * h))
        p1 = Vector((cx - face_sign * lx1 * w, y_face + face_sign * depth * 0.45, cz + lz1 * h))
        mid = (p0 + p1) * 0.5
        diff = p1 - p0
        length = diff.length + thick * 0.35
        ang = math.atan2(diff.z, diff.x)
        builder.add_beveled_box((length, depth, thick), mid, MAT_DARK_TRIM, bevel=0.0, segs=0, rot_euler=(0.0, -ang, 0.0), smooth=False)

    if ch == "T":
        bar(-0.46, 0.42, 0.46, 0.42)
        bar(0.0, -0.46, 0.0, 0.42)
    elif ch == "A":
        bar(-0.44, -0.46, 0.0, 0.44)
        bar(0.44, -0.46, 0.0, 0.44)
        bar(-0.24, -0.08, 0.24, -0.08, thick=st * 0.85)
    elif ch == "X":
        bar(-0.42, -0.44, 0.42, 0.44)
        bar(-0.42, 0.44, 0.42, -0.44)
    elif ch == "I":
        bar(0.0, -0.44, 0.0, 0.44, thick=st * 1.08)
        bar(-0.26, 0.42, 0.26, 0.42, thick=st * 0.78)
        bar(-0.26, -0.42, 0.26, -0.42, thick=st * 0.78)


def build_roof_taxi_medallion_box(builder: CabMeshBuilder):
    """Build iconic glowing NYC Taxi Roof Medallion Light Box peaking at EXACT Z = 1.580 m!"""
    y0 = 0.045
    z_base = 1.422
    z_top = HEIGHT_TOTAL

    # 1. Contoured Dark Rubber Roof Mounting Skirt
    skirt_rings = []
    for dz, sx, sy in ((0.000, 0.295, 0.112), (0.016, 0.290, 0.106), (0.028, 0.278, 0.096)):
        r = []
        for i in range(24):
            a = 2.0 * math.pi * i / 24
            ca, sa = math.cos(a), math.sin(a)
            px = math.copysign(abs(ca) ** 0.45, ca) * sx
            py = y0 + math.copysign(abs(sa) ** 0.45, sa) * sy
            pz = z_base + dz - 0.010 * (px / 0.30) ** 2
            r.append(Vector((px, py, pz)))
        skirt_rings.append(r)
    builder.add_loft(skirt_rings, MAT_DARK_TRIM, closed_ring=True, cap_start=True, cap_end=True, smooth=True, flip=False)

    # 2. Aerodynamic Tapered Shell & Yellow Protective Top Crown (EXACT Z = 1.580 m!)
    z_box0, z_box1 = 1.446, 1.564
    w_box0, w_box1 = 0.556, 0.506
    d_box0, d_box1 = 0.186, 0.114

    cap_rings = []
    for dz, sc_x, sc_y in ((0.000, 0.258, 0.062), (0.008, 0.252, 0.056), (0.014, 0.232, 0.042), (0.016, 0.190, 0.024)):
        r = []
        for i in range(24):
            a = 2.0 * math.pi * i / 24
            ca, sa = math.cos(a), math.sin(a)
            px = math.copysign(abs(ca) ** 0.48, ca) * sc_x
            py = y0 + math.copysign(abs(sa) ** 0.48, sa) * sc_y
            r.append(Vector((px, py, min(z_top, z_box1 + dz))))
        cap_rings.append(r)
    builder.add_loft(cap_rings, MAT_YELLOW, closed_ring=True, cap_start=True, cap_end=True, smooth=True, flip=False)

    for side in (-1.0, 1.0):
        end_rings = []
        for f in (0.0, 1.0):
            z = z_box0 + (z_box1 - z_box0) * f
            hw = 0.5 * (w_box0 + (w_box1 - w_box0) * f)
            hd = 0.5 * (d_box0 + (d_box1 - d_box0) * f)
            end_rings.append([
                Vector((side * (hw - 0.024), y0 - hd, z)),
                Vector((side * (hw + 0.004), y0 - hd * 0.78, z)),
                Vector((side * (hw + 0.004), y0 + hd * 0.78, z)),
                Vector((side * (hw - 0.024), y0 + hd, z)),
            ])
        builder.add_loft(end_rings, MAT_DARK_TRIM, closed_ring=True, cap_start=True, cap_end=True, smooth=False, flip=(side < 0))

    # 3. Three-Compartment Glowing Translucent Display Panels (Warm-White Center + Rich Amber Sides)
    def _add_sloped_panel(x_lo: float, x_hi: float, mat_idx: int):
        sc = w_box1 / w_box0
        r_bot = [
            Vector((x_lo, y0 - d_box0 * 0.48, z_box0)),
            Vector((x_hi, y0 - d_box0 * 0.48, z_box0)),
            Vector((x_hi, y0 + d_box0 * 0.48, z_box0)),
            Vector((x_lo, y0 + d_box0 * 0.48, z_box0)),
        ]
        r_top = [
            Vector((x_lo * sc, y0 - d_box1 * 0.48, z_box1)),
            Vector((x_hi * sc, y0 - d_box1 * 0.48, z_box1)),
            Vector((x_hi * sc, y0 + d_box1 * 0.48, z_box1)),
            Vector((x_lo * sc, y0 + d_box1 * 0.48, z_box1)),
        ]
        builder.add_loft([r_bot, r_top], mat_idx, closed_ring=True, cap_start=True, cap_end=True, smooth=False, flip=False)

    _add_sloped_panel(-0.168,  0.168, MAT_SIGN_WHITE)
    _add_sloped_panel(-0.258, -0.180, MAT_SIGN_AMBER)
    _add_sloped_panel( 0.180,  0.258, MAT_SIGN_AMBER)
    _add_sloped_panel(-0.180, -0.168, MAT_DARK_TRIM)
    _add_sloped_panel( 0.168,  0.180, MAT_DARK_TRIM)

    # 4. Crisp 3D Black "TAXI" Lettering on BOTH Front (+Y) AND Rear (-Y) Faces!
    dy_half_mid = 0.25 * (d_box0 + d_box1) * 0.96
    z_mid = 0.5 * (z_box0 + z_box1)
    for face_sign in (+1.0, -1.0):
        y_face = y0 + face_sign * (dy_half_mid + 0.002)
        for idx, ch in enumerate("TAXI"):
            offset_lr = (-1.5 + idx) * 0.068
            cx = -face_sign * offset_lr
            _add_block_letter(builder, ch, cx, y_face, z_mid, 0.052, 0.068, depth=0.010, face_sign=face_sign)


# =============================================================================
# 4 DETAILED 32-SEGMENT WHEELS: TIRES, 5-SPOKE SILVER ALLOY RIMS, ROTORS, CALIPERS
# =============================================================================

def build_single_wheel(builder: CabMeshBuilder, cx: float, cy: float, cz: float, side: float, is_front: bool):
    """32-segment radial rubber tire with tread grooves, recessed 5-spoke silver alloy rim, rotor & caliper."""
    n_rad = 32
    angles = [-0.5 * math.pi + 2.0 * math.pi * s / n_rad for s in range(n_rad)]

    def revolve_profile(profile_xr, mat_idx: int, smooth: bool = True):
        rings = []
        for lx, rad in profile_xr:
            px = cx + side * lx
            rings.append([Vector((px, cy + rad * math.cos(a), cz + rad * math.sin(a))) for a in angles])
        builder.add_loft(rings, mat_idx, closed_ring=True, smooth=smooth, flip=(side > 0))

    # 1. Sculpted 32-Segment Radial Rubber Tire with Rounded Sidewalls & 3 Rain Channels (EXACT Z = 0.000!)
    r_rim_seat = 0.224
    r_tread = R_TIRE
    r_groove = R_TIRE - 0.007
    hw_wall = W_TIRE * 0.50
    hw_tread = W_TIRE * 0.43

    tire_profile = [
        ( 0.092, r_rim_seat),
        ( 0.107, 0.248),
        ( hw_wall, 0.286),
        ( 0.107, 0.322),
        ( hw_tread, 0.335),
        ( 0.062, r_tread),
        ( 0.048, r_groove),
        ( 0.036, r_tread),
        ( 0.006, r_tread),
        ( 0.000, r_groove),
        (-0.006, r_tread),
        (-0.036, r_tread),
        (-0.048, r_groove),
        (-0.062, r_tread),
        (-hw_tread, 0.335),
        (-0.107, 0.322),
        (-hw_wall, 0.286),
        (-0.107, 0.248),
        (-0.092, r_rim_seat),
        ( 0.092, r_rim_seat),
    ]
    revolve_profile(tire_profile, MAT_RUBBER, smooth=True)

    # 2. Stepped Deep-Dish Silver Alloy Rim Barrel & Bright Machined Outer Lip (32 segments)
    rim_profile = [
        (-0.092, 0.200),
        (-0.092, 0.228),
        ( 0.096, 0.228),
        ( 0.104, 0.222),
        ( 0.096, 0.210),
        ( 0.064, 0.198),
        (-0.076, 0.188),
        (-0.092, 0.200),
    ]
    revolve_profile(rim_profile, MAT_ALLOY, smooth=True)

    chrome_lip = [(0.099, 0.225), (0.106, 0.221), (0.103, 0.213), (0.096, 0.216), (0.099, 0.225)]
    revolve_profile(chrome_lip, MAT_CHROME, smooth=True)

    # 3. Recessed Alloy Hub Barrel, Center Badge Cap & 5 Chrome Lug Nuts
    hub_profile = [
        (-0.030, 0.072),
        ( 0.048, 0.072),
        ( 0.068, 0.064),
        ( 0.064, 0.038),
        ( 0.074, 0.035),
        ( 0.074, 0.004),
    ]
    revolve_profile(hub_profile, MAT_ALLOY, smooth=True)

    builder.add_cylinder(0.032, 0.010, (cx + side * 0.074, cy, cz), MAT_DARK_TRIM, segments=16, bevel=0.0, rot_euler=(0.0, math.pi * 0.5, 0.0))
    builder.add_cylinder(0.016, 0.012, (cx + side * 0.076, cy, cz), MAT_CHROME, segments=14, bevel=0.0, rot_euler=(0.0, math.pi * 0.5, 0.0))

    # 5 Sculpted Concave Tapered Silver Alloy Spokes + 5 Chrome Lug Nuts
    for k in range(5):
        ang = 2.0 * math.pi * k / 5.0 + math.radians(18)
        ca, sa = math.cos(ang), math.sin(ang)
        ty, tz = -sa, ca

        spoke_stations = [
            (0.062, 0.056, 0.024, 0.015),
            (0.120, 0.067, 0.020, 0.013),
            (0.172, 0.081, 0.017, 0.011),
            (0.210, 0.090, 0.025, 0.011),
        ]
        sp_rings = []
        for rad, lxc, hwy, htx in spoke_stations:
            pts_sec = [
                (lxc + htx,        -hwy * 0.55),
                (lxc + htx * 0.55, -hwy),
                (lxc - htx,        -hwy * 0.72),
                (lxc - htx,         hwy * 0.72),
                (lxc + htx * 0.55,  hwy),
                (lxc + htx,         hwy * 0.55),
            ]
            sp_rings.append([Vector((cx + side * lx, cy + rad * ca + off_t * ty, cz + rad * sa + off_t * tz)) for lx, off_t in pts_sec])
        builder.add_loft(sp_rings, MAT_ALLOY, closed_ring=True, cap_start=True, cap_end=True, smooth=True, flip=(side > 0))

        lug_ang = ang + math.pi / 5.0
        builder.add_cylinder(
            0.009, 0.018, (cx + side * 0.068, cy + 0.052 * math.cos(lug_ang), cz + 0.052 * math.sin(lug_ang)),
            MAT_CHROME, segments=8, bevel=0.0, rot_euler=(0.0, math.pi * 0.5, 0.0),
        )

    # 4. Ventilated Machined Steel Brake Rotor Disc (32 segs) & Sculpted Brake Caliper
    builder.add_cylinder(0.164, 0.020, (cx - side * 0.012, cy, cz), MAT_ALLOY, segments=32, bevel=0.0, rot_euler=(0.0, math.pi * 0.5, 0.0))
    builder.add_cylinder(0.095, 0.036, (cx - side * 0.008, cy, cz), MAT_DARK_TRIM, segments=16, bevel=0.0, rot_euler=(0.0, math.pi * 0.5, 0.0))
    builder.add_cylinder(0.172, 0.010, (cx - side * 0.035, cy, cz), MAT_DARK_TRIM, segments=16, bevel=0.0, rot_euler=(0.0, math.pi * 0.5, 0.0))

    cal_dir = -1.0 if is_front else 1.0
    cal_rings = []
    for k in range(5):
        ang_c = (math.pi if cal_dir < 0 else 0.0) + math.radians(-26 + 52 * (k / 4.0))
        ca, sa = math.cos(ang_c), math.sin(ang_c)
        cal_rings.append([
            Vector((cx - side * 0.036, cy + 0.122 * ca, cz + 0.122 * sa)),
            Vector((cx + side * 0.018, cy + 0.122 * ca, cz + 0.122 * sa)),
            Vector((cx + side * 0.018, cy + 0.178 * ca, cz + 0.178 * sa)),
            Vector((cx - side * 0.036, cy + 0.178 * ca, cz + 0.178 * sa)),
        ])
    builder.add_loft(cal_rings, MAT_DARK_TRIM, closed_ring=True, cap_start=True, cap_end=True, smooth=True, flip=(side * cal_dir < 0))


def build_all_wheels(builder: CabMeshBuilder):
    for side in (-1.0, 1.0):
        build_single_wheel(builder, side * X_WHEEL_CENTER, Y_FRONT_AXLE, Z_AXLE, side, is_front=True)
        build_single_wheel(builder, side * X_WHEEL_CENTER, Y_REAR_AXLE, Z_AXLE, side, is_front=False)


# =============================================================================
# EXTRA MULTI-ANGLE QA RENDERS (OPTIONAL VIA CAB_SCRATCH_RENDER_DIR)
# =============================================================================

def render_extra_qa_views(scratch_dir: str):
    if not scratch_dir:
        return
    os.makedirs(scratch_dir, exist_ok=True)
    scene = bpy.context.scene
    cam = scene.camera
    if not cam:
        return

    views = [
        ("cab_front_34.png", Vector((3.35,  4.10, 1.72)), Vector((0.0,  0.15, 0.68)), 44),
        ("cab_front.png",    Vector((0.00,  4.95, 1.05)), Vector((0.0,  1.20, 0.68)), 48),
        ("cab_rear.png",     Vector((0.00, -4.95, 1.05)), Vector((0.0, -1.20, 0.72)), 48),
        ("cab_side.png",     Vector((5.40,  0.00, 0.90)), Vector((0.0,  0.00, 0.74)), 48),
    ]
    for fname, loc, target, lens in views:
        cam.data.lens = lens
        cam.location = loc
        cam.rotation_euler = (target - loc).to_track_quat("-Z", "Y").to_euler()
        scene.render.filepath = os.path.join(scratch_dir, fname)
        bpy.ops.render.render(write_still=True)


# =============================================================================
# MAIN BUILD PIPELINE
# =============================================================================

def main():
    clear_scene()
    materials = create_cab_materials()

    builder = CabMeshBuilder()
    build_lower_body_shell(builder)
    build_fender_flares_and_wheelhouses(builder)
    build_underbody_chassis(builder)
    build_greenhouse(builder)
    build_front_fascia(builder)
    build_rear_fascia(builder)
    build_side_livery_and_trim(builder)
    build_roof_taxi_medallion_box(builder)
    build_all_wheels(builder)

    bmesh.ops.recalc_face_normals(builder.bm, faces=builder.bm.faces)

    me = bpy.data.meshes.new("NYC_Yellow_Cab")
    builder.bm.to_mesh(me)
    builder.bm.free()

    for m in materials:
        me.materials.append(m)
    me.update()

    obj = bpy.data.objects.new("NYC_Yellow_Cab", me)
    bpy.context.collection.objects.link(obj)

    xs = [v.co.x for v in me.vertices]
    ys = [v.co.y for v in me.vertices]
    zs = [v.co.z for v in me.vertices]
    x_min, x_max = min(xs), max(xs)
    y_min, y_max = min(ys), max(ys)
    z_min, z_max = min(zs), max(zs)

    if abs(z_min) > 1e-6:
        for v in me.vertices:
            v.co.z -= z_min
        me.update()
        z_max -= z_min
        z_min = 0.0

    print(f"[CAB STATS] verts={len(me.vertices)}, polys={len(me.polygons)}, mats={len(me.materials)}")
    print(
        f"[CAB BOUNDS] X=[{x_min:.4f}, {x_max:.4f}] (W={x_max - x_min:.4f}m), "
        f"Y=[{y_min:.4f}, {y_max:.4f}] (L={y_max - y_min:.4f}m), "
        f"Z=[{z_min:.4f}, {z_max:.4f}] (H={z_max - z_min:.4f}m)"
    )

    join_by_material_or_export(OUT_GLB, render_png=OUT_PNG, keep_armature=False)

    scratch_dir = os.environ.get("CAB_SCRATCH_RENDER_DIR", "")
    if scratch_dir:
        render_extra_qa_views(scratch_dir)


if __name__ == "__main__":
    main()
