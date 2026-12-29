"""
Film-Reference 1:1 AAA Architectural Builder: Flatiron Building (Fuller Building, 1902)
Location: 175 Fifth Avenue, New York City (Daniel Burnham, Beaux-Arts / Renaissance Revival)

Dimensions & Orientation (Blender Z-up; GLB exporter auto-converts to Three.js Y-up):
- Base Z = 0.0 m, Exact Height = 86.90 m
- Iconic acute triangular Renaissance Revival footprint:
    * 5th Ave West face (-X): ~58.0 m
    * Broadway East face (+X): ~62.6 m
    * 22nd St South base (+Y): 27.0 m
    * Famous 2.0 m diameter rounded semicircular prow pointing North (-Y)
- Vertical classical column composition:
    * Zone A (Z=0..15.0m): Granite plinth + rusticated 3-story limestone base with
      deep arched storefront portals, curved soffits, archivolts/keystones, 2nd/3rd
      floor Beaux-Arts windows, curved prow vitrine, and deep horizontal belt cornice.
    * Zone B (Z=15.0..73.0m): 15-story sculpted cream terracotta mid-shaft with
      repeating vertical undulating 3-facet bay-window projections (+0.78m), deeply
      recessed reflective Beaux-Arts sash windows with warm amber interior glow,
      intermediate stringcourses, corner rusticated piers, and the curved prow bay.
    * Zone C (Z=73.0..83.0m): Grand attic entablature & balustrade, deeply recessed
      arched loggia, 30 classical 24-segment fluted/tapered columns (including 4
      curving around the semicircular prow), attic arches, and oculus frieze.
    * Zone D (Z=83.0..86.9m): Colossal +2.15m cantilevered classical cornice with 3D
      dentil ring & ~70 sculpted curved-profile modillion brackets radiating around
      the prow, rooftop parapet, and recessed triangular Beaux-Arts rooftop penthouse
      with patinated verdigris copper hipped roof & skylight (exact height 86.90m).

Outputs:
- C:\\Users\\roese\\Documents\\Modding\\super-hero-new-york\\public\\assets\\landmarks\\flatiron_building.glb
- C:\\Users\\roese\\Documents\\Modding\\super-hero-new-york\\blender_assets\\renders\\flatiron_building.png
"""
import math
import os
import sys
import bpy
import bmesh
from mathutils import Vector

sys.path.insert(0, r"C:\Users\roese\Documents\Modding\super-hero-new-york\blender_assets")
from _common import clear_scene, make_pbr_material, join_by_material_or_export


# =============================================================================
# 1. EXACT TRIANGULAR FOOTPRINT WITH 2.0M SEMICIRCULAR PROW (POINTING NORTH -Y)
# =============================================================================

PROW_RADIUS = 1.00          # 2.0m diameter semicircular prow at shaft
PROW_ARC_SEGS = 24          # >= 24 segments for smooth curved prow normals
TOTAL_HEIGHT = 86.90        # Exact 86.9m real-world height


def compute_footprint_params():
    """
    Compute exact mathematically tangent triangular + semicircular prow footprint.
    CCW winding in XY (viewed from +Z) so outward normal is (ty, -tx):
      A (SW) -> T_W (West prow tangent) -> Prow Arc (North -Y) -> T_E (East prow tangent) -> B (SE) -> A (SW)
    """
    r = PROW_RADIUS
    a_raw = Vector((0.0, 58.0))
    b_raw = Vector((27.0, 58.0))
    c_raw = Vector((r, r))

    diff = b_raw - c_raw  # (26.0, 57.0)
    d = diff.length       # 62.64982m
    phi = math.atan2(diff.y, diff.x)
    alpha = math.acos(r / d)
    theta_w = math.pi
    theta_e = phi - alpha + 2.0 * math.pi

    n_w = Vector((-1.0, 0.0))
    n_e = Vector((math.cos(theta_e), math.sin(theta_e)))
    n_s = Vector((0.0, 1.0))

    poly_raw = [a_raw]
    for i in range(PROW_ARC_SEGS + 1):
        ang = theta_w + (theta_e - theta_w) * (i / PROW_ARC_SEGS)
        poly_raw.append(c_raw + Vector((math.cos(ang), math.sin(ang))) * r)
    poly_raw.append(b_raw)

    area2 = 0.0
    cx = 0.0
    cy = 0.0
    n_pts = len(poly_raw)
    for i in range(n_pts):
        p0 = poly_raw[i]
        p1 = poly_raw[(i + 1) % n_pts]
        cross = p0.x * p1.y - p1.x * p0.y
        area2 += cross
        cx += (p0.x + p1.x) * cross
        cy += (p0.y + p1.y) * cross
    centroid = Vector((cx / (3.0 * area2), cy / (3.0 * area2)))

    return {
        "A": a_raw - centroid,
        "B": b_raw - centroid,
        "C": c_raw - centroid,
        "r": r,
        "theta_w": theta_w,
        "theta_e": theta_e,
        "n_w": n_w,
        "n_e": n_e,
        "n_s": n_s,
    }


FP = compute_footprint_params()


def line_intersect_2d(p1: Vector, n1: Vector, p2: Vector, n2: Vector) -> Vector:
    det = n1.x * n2.y - n1.y * n2.x
    c1 = p1.dot(n1)
    c2 = p2.dot(n2)
    return Vector(((c1 * n2.y - c2 * n1.y) / det, (n1.x * c2 - n2.x * c1) / det))


def get_offset_geometry(offset: float):
    """Exact parallel mitered offset of the Flatiron footprint by `offset` meters (+ outward)."""
    r_eff = max(0.15, FP["r"] + offset)
    c = FP["C"]
    n_w, n_e, n_s = FP["n_w"], FP["n_e"], FP["n_s"]
    th_w, th_e = FP["theta_w"], FP["theta_e"]

    t_w = c + n_w * r_eff
    t_e = c + n_e * r_eff
    p_s = FP["A"] + n_s * offset
    a_off = line_intersect_2d(t_w, n_w, p_s, n_s)
    b_off = line_intersect_2d(t_e, n_e, p_s, n_s)

    pts = [a_off]
    seg_is_curved = [False]
    for i in range(PROW_ARC_SEGS + 1):
        ang = th_w + (th_e - th_w) * (i / PROW_ARC_SEGS)
        pts.append(c + Vector((math.cos(ang), math.sin(ang))) * r_eff)
        if i < PROW_ARC_SEGS:
            seg_is_curved.append(True)
    seg_is_curved.append(False)
    pts.append(b_off)
    seg_is_curved.append(False)

    s_vals = [0.0]
    for i in range(len(pts)):
        p0 = pts[i]
        p1 = pts[(i + 1) % len(pts)]
        s_vals.append(s_vals[-1] + (p1 - p0).length)

    return pts, seg_is_curved, s_vals, {
        "A": a_off,
        "T_W": t_w,
        "T_E": t_e,
        "B": b_off,
        "C": c,
        "r": r_eff,
    }


# =============================================================================
# 2. CLEAN PER-MATERIAL BMESH BUILDER (ULTRA-LEAN, CRISP NORMALS, ARCHITECTURAL UVs)
# =============================================================================

class MaterialMeshPool:
    def __init__(self, materials_dict):
        self.materials = materials_dict
        self.bms = {}
        self.uvs = {}
        for key in materials_dict:
            bm = bmesh.new()
            self.bms[key] = bm
            self.uvs[key] = bm.loops.layers.uv.verify()

    def add_quad(self, mat_key, p0, p1, p2, p3, uvs, smooth=False):
        bm = self.bms[mat_key]
        uv_layer = self.uvs[mat_key]
        vs = [bm.verts.new(p) for p in (p0, p1, p2, p3)]
        f = bm.faces.new(vs)
        f.smooth = smooth
        for lp, uv in zip(f.loops, uvs):
            lp[uv_layer].uv = uv
        return f

    def add_poly(self, mat_key, pts, uvs, smooth=False):
        bm = self.bms[mat_key]
        uv_layer = self.uvs[mat_key]
        vs = [bm.verts.new(p) for p in pts]
        f = bm.faces.new(vs)
        f.smooth = smooth
        for lp, uv in zip(f.loops, uvs):
            lp[uv_layer].uv = uv
        return f

    def add_wall_box(self, mat_key, P0, T, N, u0, u1, d0, d1, z0, z1,
                     uv_scale=0.14, faces="FBLRTD", smooth=False):
        """
        Add a 3D box in local wall coordinates where T x Z = +N (i.e. N = (T.y, -T.x)).
        Omitting hidden interior faces keeps exported glTF vertices ultra-compact.
        """
        def pt(u, d, z):
            return Vector((P0.x + T.x * u + N.x * d, P0.y + T.y * u + N.y * d, z))

        p000 = pt(u0, d0, z0)
        p100 = pt(u1, d0, z0)
        p110 = pt(u1, d1, z0)
        p010 = pt(u0, d1, z0)
        p001 = pt(u0, d0, z1)
        p101 = pt(u1, d0, z1)
        p111 = pt(u1, d1, z1)
        p011 = pt(u0, d1, z1)

        s = uv_scale
        if "F" in faces:
            self.add_quad(mat_key, p010, p110, p111, p011,
                          [(u0 * s, z0 * s), (u1 * s, z0 * s), (u1 * s, z1 * s), (u0 * s, z1 * s)], smooth)
        if "B" in faces:
            self.add_quad(mat_key, p100, p000, p001, p101,
                          [(u1 * s, z0 * s), (u0 * s, z0 * s), (u0 * s, z1 * s), (u1 * s, z1 * s)], smooth)
        if "R" in faces:
            self.add_quad(mat_key, p110, p100, p101, p111,
                          [(d1 * s, z0 * s), (d0 * s, z0 * s), (d0 * s, z1 * s), (d1 * s, z1 * s)], smooth)
        if "L" in faces:
            self.add_quad(mat_key, p000, p010, p011, p001,
                          [(d0 * s, z0 * s), (d1 * s, z0 * s), (d1 * s, z1 * s), (d0 * s, z1 * s)], smooth)
        if "T" in faces:
            self.add_quad(mat_key, p011, p111, p101, p001,
                          [(u0 * s, d1 * s), (u1 * s, d1 * s), (u1 * s, d0 * s), (u0 * s, d0 * s)], smooth)
        if "D" in faces:
            self.add_quad(mat_key, p000, p100, p110, p010,
                          [(u0 * s, d0 * s), (u1 * s, d0 * s), (u1 * s, d1 * s), (u0 * s, d1 * s)], smooth)

    def add_perimeter_loft(self, mat_key, profile_oz, uv_scale=0.14, cap_bottom=False, cap_top=False):
        """
        Loft a 2D classical molding profile [(offset, z), ...] around the entire Flatiron
        perimeter. Shares vertices along curved prow arcs (silky smooth) and splits crisp
        creases between consecutive profile bands (razor-sharp classical shadows!).
        """
        bm = self.bms[mat_key]
        uv_layer = self.uvs[mat_key]

        rings = []
        v_coord = 0.0
        v_coords = [0.0]
        for idx, (off, z) in enumerate(profile_oz):
            pts, seg_curved, s_vals, _ = get_offset_geometry(off)
            rings.append((pts, seg_curved, s_vals, z))
            if idx > 0:
                po, pz = profile_oz[idx - 1]
                v_coord += math.hypot(off - po, z - pz)
                v_coords.append(v_coord)

        n_pts = len(rings[0][0])
        seg_curved = rings[0][1]
        s_ref = rings[0][2]

        for k in range(len(profile_oz) - 1):
            pts0, _, _, z0 = rings[k]
            pts1, _, _, z1 = rings[k + 1]
            vk0 = v_coords[k] * uv_scale
            vk1 = v_coords[k + 1] * uv_scale
            b_verts = [bm.verts.new((p.x, p.y, z0)) for p in pts0]
            t_verts = [bm.verts.new((p.x, p.y, z1)) for p in pts1]
            for i in range(n_pts):
                inext = (i + 1) % n_pts
                u0 = s_ref[i] * uv_scale
                u1 = s_ref[i + 1] * uv_scale
                f = bm.faces.new([b_verts[i], b_verts[inext], t_verts[inext], t_verts[i]])
                f.smooth = seg_curved[i]
                for lp, uv in zip(f.loops, [(u0, vk0), (u1, vk0), (u1, vk1), (u0, vk1)]):
                    lp[uv_layer].uv = uv

        if cap_bottom:
            pts0, _, _, z0 = rings[0]
            vs = [bm.verts.new((p.x, p.y, z0)) for p in reversed(pts0)]
            f = bm.faces.new(vs)
            f.smooth = False
            for lp in f.loops:
                co = lp.vert.co
                lp[uv_layer].uv = (co.x * uv_scale, co.y * uv_scale)

        if cap_top:
            pts1, _, _, z1 = rings[-1]
            vs = [bm.verts.new((p.x, p.y, z1)) for p in pts1]
            f = bm.faces.new(vs)
            f.smooth = False
            for lp in f.loops:
                co = lp.vert.co
                lp[uv_layer].uv = (co.x * uv_scale, co.y * uv_scale)

    def add_prow_arc_loft(self, mat_key, theta0, theta1, segs, profile_rz, uv_scale=0.14, smooth=True):
        """Loft a 2D profile [(radius, z), ...] along a circular arc around prow center FP['C']."""
        bm = self.bms[mat_key]
        uv_layer = self.uvs[mat_key]
        c = FP["C"]
        r_ref = max(0.5, sum(r for r, _ in profile_rz) / len(profile_rz))

        v_coords = [0.0]
        for k in range(1, len(profile_rz)):
            r0, z0 = profile_rz[k - 1]
            r1, z1 = profile_rz[k]
            v_coords.append(v_coords[-1] + math.hypot(r1 - r0, z1 - z0))

        for k in range(len(profile_rz) - 1):
            r0, z0 = profile_rz[k]
            r1, z1 = profile_rz[k + 1]
            vk0 = v_coords[k] * uv_scale
            vk1 = v_coords[k + 1] * uv_scale
            v_bot = []
            v_top = []
            u_vals = []
            for i in range(segs + 1):
                ang = theta0 + (theta1 - theta0) * (i / segs)
                ca, sa = math.cos(ang), math.sin(ang)
                v_bot.append(bm.verts.new((c.x + ca * r0, c.y + sa * r0, z0)))
                v_top.append(bm.verts.new((c.x + ca * r1, c.y + sa * r1, z1)))
                u_vals.append((ang - theta0) * r_ref * uv_scale)
            for i in range(segs):
                f = bm.faces.new([v_bot[i], v_bot[i + 1], v_top[i + 1], v_top[i]])
                f.smooth = smooth
                for lp, uv in zip(f.loops, [(u_vals[i], vk0), (u_vals[i + 1], vk0),
                                            (u_vals[i + 1], vk1), (u_vals[i], vk1)]):
                    lp[uv_layer].uv = uv

    def add_classical_column(self, mat_key, cx, cy, z0, z1, radius=0.32, segs=24, uv_scale=0.24):
        """
        24-segment smooth classical Beaux-Arts column:
        square plinth -> Attic torus base -> subtly tapered shaft -> flared bell capital -> abacus.
        """
        bm = self.bms[mat_key]
        uv_layer = self.uvs[mat_key]
        h = z1 - z0
        plinth_h = min(0.36, h * 0.06)
        abacus_h = min(0.24, h * 0.045)
        plinth_w = radius * 2.60
        abacus_w = radius * 2.85

        T = Vector((1.0, 0.0))
        N = Vector((0.0, -1.0))  # T x Z = +N
        P = Vector((cx, cy))
        self.add_wall_box(mat_key, P, T, N, -plinth_w * 0.5, plinth_w * 0.5,
                          -plinth_w * 0.5, plinth_w * 0.5, z0, z0 + plinth_h,
                          uv_scale=uv_scale, faces="FBLR")
        self.add_wall_box(mat_key, P, T, N, -abacus_w * 0.5, abacus_w * 0.5,
                          -abacus_w * 0.5, abacus_w * 0.5, z1 - abacus_h, z1,
                          uv_scale=uv_scale, faces="FBLR")

        zb = z0 + plinth_h
        zt = z1 - abacus_h
        r = radius
        prof = [
            (r * 1.26, zb),
            (r * 0.99, zb + 0.36),
            (r * 0.88, zt - 0.44),
            (r * 1.36, zt),
        ]

        rings_v = []
        v_acc = 0.0
        v_list = [0.0]
        for k, (rk, zk) in enumerate(prof):
            ring = []
            for i in range(segs):
                ang = (2.0 * math.pi * i) / segs
                ring.append(bm.verts.new((cx + math.cos(ang) * rk, cy + math.sin(ang) * rk, zk)))
            rings_v.append(ring)
            if k > 0:
                v_acc += math.hypot(rk - prof[k - 1][0], zk - prof[k - 1][1])
                v_list.append(v_acc)

        circ = 2.0 * math.pi * r
        for k in range(len(prof) - 1):
            r0 = rings_v[k]
            r1 = rings_v[k + 1]
            vk0 = v_list[k] * uv_scale
            vk1 = v_list[k + 1] * uv_scale
            for i in range(segs):
                inext = (i + 1) % segs
                u0 = (i / segs) * circ * uv_scale
                u1 = ((i + 1) / segs) * circ * uv_scale
                f = bm.faces.new([r0[i], r0[inext], r1[inext], r1[i]])
                f.smooth = True
                for lp, uv in zip(f.loops, [(u0, vk0), (u1, vk0), (u1, vk1), (u0, vk1)]):
                    lp[uv_layer].uv = uv

    def finalize_objects(self):
        objs = []
        for key, bm in self.bms.items():
            if len(bm.faces) == 0:
                bm.free()
                continue
            me = bpy.data.meshes.new(f"Flatiron_{key}")
            bm.to_mesh(me)
            bm.free()
            me.materials.append(self.materials[key])
            me.update()
            obj = bpy.data.objects.new(f"Flatiron_{key}", me)
            bpy.context.collection.objects.link(obj)
            objs.append(obj)
        return objs


# =============================================================================
# 3. WINDOW CELL UV HELPERS (ALIGNED TO _common.py curtain_glass 8x8 GRID)
# =============================================================================

def _classify_glass_cells():
    lit_cells = []
    dark_cells = []
    for row in range(8):
        for col in range(8):
            cell_id = col * 17 + row * 31
            cell_rand = ((cell_id * 1103515245 + 12345) & 0xFFFF) / 65535.0
            if cell_rand > 0.63:
                lit_cells.append((col, row))
            else:
                dark_cells.append((col, row))
    return lit_cells, dark_cells


LIT_CELLS, DARK_CELLS = _classify_glass_cells()


def window_uv_rect(seed_int: int, force_lit: bool = False, lit_prob: float = 0.28, cols_span: int = 1):
    """
    Map a single window opening onto `cols_span` cell(s) of curtain_glass INCLUDING the
    crisp dark frame mullions around the glass perimeter for photorealistic Beaux-Arts depth.
    """
    h = ((seed_int * 2654435761) ^ (seed_int >> 7)) & 0xFFFFFFFF
    frac = (h & 0xFFFF) / 65535.0
    if force_lit or frac < lit_prob:
        col, row = LIT_CELLS[(h >> 16) % len(LIT_CELLS)]
    else:
        col, row = DARK_CELLS[(h >> 16) % len(DARK_CELLS)]
    u0 = (col + 0.02) / 8.0
    u1 = (col + cols_span - 0.02) / 8.0
    v0 = (row + 0.23) / 8.0
    v1 = (row + 0.96) / 8.0
    return [(u0, v0), (u1, v0), (u1, v1), (u0, v1)]


def shaft_strip_uv(u_col: int, v_row_offset: int, n_floors: int, cols_span: float = 1.0):
    """
    UV coordinates for a SINGLE continuous vertical glass ribbon spanning `n_floors` stories!
    Because curtain_glass has an 8x8 grid where each cell has 24% spandrel + 68% glass + 8% lintel,
    mapping exactly 1 story = 1/8 UV aligns every story's glass pane & warm lighting variation
    to the millimeter behind our 3D sculpted terracotta spandrel bands — cutting glass vertices 15x!
    """
    u0 = (u_col + 0.02) / 8.0
    u1 = (u_col + cols_span - 0.02) / 8.0
    v0 = v_row_offset / 8.0
    v1 = (v_row_offset + n_floors) / 8.0
    return [(u0, v0), (u1, v0), (u1, v1), (u0, v1)]


# =============================================================================
# 4. ARCHITECTURAL ZONE BUILDERS (BASE, MID-SHAFT, ATTIC, CORNICE & PENTHOUSE)
# =============================================================================

def get_straight_walls():
    _, _, _, c = get_offset_geometry(0.0)
    walls = []
    specs = [
        ("West_5thAve",  c["A"],   c["T_W"], 2.40, 1.60, 11, {1, 3, 5, 7, 9}),
        ("East_Bway",    c["T_E"], c["B"],   1.60, 2.40, 13, {1, 3, 5, 7, 9, 11}),
        ("South_22ndSt", c["B"],   c["A"],   2.40, 2.40,  5, {1, 3}),
    ]
    for name, p0, p1, m_start, m_end, n_bays, proj_set in specs:
        diff = p1 - p0
        length = diff.length
        T = diff / length
        N = Vector((T.y, -T.x))
        active = length - m_start - m_end
        bay_w = active / n_bays
        walls.append({
            "name": name,
            "P0": p0,
            "P1": p1,
            "T": T,
            "N": N,
            "length": length,
            "m_start": m_start,
            "m_end": m_end,
            "n_bays": n_bays,
            "bay_w": bay_w,
            "proj_set": proj_set,
        })
    return walls


def build_base_zone(pool: MaterialMeshPool, walls):
    """
    ZONE A (Z = 0.0..15.0m):
    - Granite plinth & beveled water table (Z = 0.0..1.15m)
    - Rusticated 3-story Indiana limestone base with arched storefront portals,
      curved stone soffits, bold archivolts, keystones, impost capitals & bronze vitrines
    - 2nd & 3rd floor Beaux-Arts twin windows with continuous piers & molded sills
    - Curved semicircular prow arched glass vitrine & triple curved upper base bays
    - Deep horizontal Beaux-Arts belt cornice (Z = 13.45..15.55m) with sculpted corbel blocks
    """
    # 1. Granite Plinth & Water Table
    pool.add_perimeter_loft("granite", [
        (0.38, 0.00),
        (0.38, 0.78),
        (0.24, 1.05),
        (0.18, 1.15),
    ], uv_scale=0.16, cap_bottom=True)

    # 2. Recessed Structural Backing Wall behind ground/2nd/3rd floors
    pool.add_perimeter_loft("limestone", [
        (-0.56, 0.00),
        (-0.56, 13.50),
    ], uv_scale=0.12)

    # 3. Horizontal Base Entablatures & Deep Grand 3rd-Floor Belt Cornice
    # 2nd-floor stringcourse (Z = 6.05..6.62m)
    pool.add_perimeter_loft("limestone", [
        (0.12, 6.05),
        (0.34, 6.26),
        (0.34, 6.50),
        (0.12, 6.62),
    ], uv_scale=0.14)

    # 3rd-floor sill belt (Z = 9.76..10.12m)
    pool.add_perimeter_loft("limestone", [
        (0.12, 9.76),
        (0.28, 9.88),
        (0.28, 10.04),
        (0.12, 10.12),
    ], uv_scale=0.14)

    # Deep Horizontal Belt Cornice (Z = 13.45..15.55m)
    pool.add_perimeter_loft("limestone", [
        (0.12, 13.45),
        (0.30, 13.65),
        (0.36, 14.12),
        (0.98, 14.34),   # Deeply projecting belt cornice soffit
        (1.06, 14.74),   # Bold corona fascia
        (1.12, 14.96),   # Cyma crown
        (0.38, 15.05),   # Balustrade ledge
        (0.38, 15.50),   # Parapet base
        (0.12, 15.58),
    ], uv_scale=0.14)

    # Bold sculpted belt-cornice brackets spaced cleanly around base entablature
    _add_belt_brackets(pool, "limestone", walls, z0=13.78, z1=14.34,
                       d_in=0.34, d_out=0.86, spacing=2.60, width=0.30)

    # 4. Arched Storefront Portals + Rusticated Piers + 2nd/3rd Floor Windows on all 3 walls
    arch_segs = 6
    for w_idx, w in enumerate(walls):
        P0, T, N = w["P0"], w["T"], w["N"]
        length = w["length"]
        m_start, m_end = w["m_start"], w["m_end"]
        n_bays, bay_w = w["n_bays"], w["bay_w"]

        def wp(u, d, z):
            return Vector((P0.x + T.x * u + N.x * d, P0.y + T.y * u + N.y * d, z))

        # Solid corner anchor piers (SW, SE, and prow flanks) with bold rusticated quoin blocks
        for u_a, u_b in [(0.0, m_start), (length - m_end, length)]:
            pool.add_wall_box("limestone", P0, T, N, u_a, u_b, -0.56, 0.14, 1.12, 13.48,
                              uv_scale=0.13, faces="FLR")
            for zr0 in (1.70, 3.30, 7.60, 11.20):
                pool.add_wall_box("limestone", P0, T, N, u_a + 0.04, u_b - 0.04, 0.14, 0.25,
                                  zr0, zr0 + 0.78, uv_scale=0.14, faces="FTD")

        # Continuous vertical piers between bays spanning both 2nd & 3rd floors (Z = 6.62..13.48m)
        pier_half = max(0.55, bay_w * 0.145)
        for b in range(n_bays + 1):
            pu_c = m_start + b * bay_w
            pu0 = max(m_start, pu_c - pier_half)
            pu1 = min(length - m_end, pu_c + pier_half)
            if pu1 - pu0 > 0.1:
                # Ground-floor rusticated arch pier (Z = 1.12..6.06m) + 2nd/3rd floor pier
                pool.add_wall_box("limestone", P0, T, N, pu0, pu1, -0.54, 0.14, 1.12, 6.06,
                                  uv_scale=0.13, faces="FLR")
                # Bold rustication channel band + springline impost capital on each ground pier
                pool.add_wall_box("limestone", P0, T, N, pu0 + 0.04, pu1 - 0.04, 0.14, 0.24,
                                  2.15, 2.95, uv_scale=0.14, faces="FTD")
                pool.add_wall_box("limestone", P0, T, N, pu0 - 0.03, pu1 + 0.03, -0.48, 0.28,
                                  3.84, 4.08, uv_scale=0.15, faces="FTD")
                # 2nd & 3rd floor continuous structural pier
                pool.add_wall_box("limestone", P0, T, N, pu0, pu1, -0.36, 0.14, 6.62, 13.48,
                                  uv_scale=0.13, faces="FLR")

        # Per-bay ground arched storefronts + 2nd & 3rd floor Beaux-Arts windows
        bm_lim = pool.bms["limestone"]
        uv_lim = pool.uvs["limestone"]
        for b in range(n_bays):
            bu0 = m_start + b * bay_w
            bu1 = bu0 + bay_w
            buc = (bu0 + bu1) * 0.5
            open_u0 = bu0 + pier_half
            open_u1 = bu1 - pier_half
            open_w = open_u1 - open_u0
            r_arch = open_w * 0.5
            z_spring = 4.05
            d_front = 0.14
            d_back = -0.50
            z_top = 6.06

            # Shared smooth curved arch soffit + crisp front spandrel
            v_soff_b = []
            v_soff_f = []
            for s_i in range(arch_segs + 1):
                a = math.pi * (1.0 - s_i / arch_segs)
                iu = buc + math.cos(a) * r_arch
                iz = z_spring + math.sin(a) * r_arch
                v_soff_b.append(bm_lim.verts.new(wp(iu, d_back, iz)))
                v_soff_f.append(bm_lim.verts.new(wp(iu, d_front, iz)))

            for s_i in range(arch_segs):
                f_sof = bm_lim.faces.new([v_soff_b[s_i], v_soff_b[s_i + 1], v_soff_f[s_i + 1], v_soff_f[s_i]])
                f_sof.smooth = True
                for lp, uv in zip(f_sof.loops, [(0, 0), (0.2, 0), (0.2, 0.12), (0, 0.12)]):
                    lp[uv_lim].uv = uv

                a0 = math.pi * (1.0 - s_i / arch_segs)
                a1 = math.pi * (1.0 - (s_i + 1) / arch_segs)
                iu0 = buc + math.cos(a0) * r_arch
                iz0 = z_spring + math.sin(a0) * r_arch
                iu1 = buc + math.cos(a1) * r_arch
                iz1 = z_spring + math.sin(a1) * r_arch
                ou0 = open_u0 + open_w * (s_i / arch_segs)
                ou1 = open_u0 + open_w * ((s_i + 1) / arch_segs)
                pool.add_quad("limestone",
                              wp(iu0, d_front, iz0), wp(iu1, d_front, iz1),
                              wp(ou1, d_front, z_top), wp(ou0, d_front, z_top),
                              [(iu0 * 0.14, iz0 * 0.14), (iu1 * 0.14, iz1 * 0.14),
                               (ou1 * 0.14, z_top * 0.14), (ou0 * 0.14, z_top * 0.14)],
                              smooth=False)

            # Prominent sculpted trapezoidal Keystone at arch crown
            pool.add_wall_box("limestone", P0, T, N, buc - 0.24, buc + 0.24, d_front, d_front + 0.24,
                              z_spring + r_arch - 0.10, min(6.06, z_spring + r_arch + 0.44),
                              uv_scale=0.16, faces="FLRD")

            # Ground-floor granite kickplate + deeply recessed warm-lit storefront glass + dark bronze transom
            pool.add_wall_box("granite", P0, T, N, open_u0, open_u1, -0.52, -0.34, 0.0, 0.52,
                              uv_scale=0.16, faces="FT")
            seed = w_idx * 100 + b * 7 + 11
            pool.add_quad("glass",
                          wp(open_u0, -0.44, 0.52), wp(open_u1, -0.44, 0.52),
                          wp(open_u1, -0.44, z_spring + r_arch), wp(open_u0, -0.44, z_spring + r_arch),
                          window_uv_rect(seed, force_lit=(b % 2 == 0), lit_prob=0.55, cols_span=2), smooth=False)
            pool.add_wall_box("bronze", P0, T, N, open_u0, open_u1, -0.44, -0.30,
                              z_spring - 0.14, z_spring + 0.04, uv_scale=0.25, faces="FTD")
            pool.add_wall_box("bronze", P0, T, N, buc - 0.055, buc + 0.055, -0.44, -0.32,
                              0.52, z_spring + r_arch, uv_scale=0.25, faces="FLR")

            # --- 2nd & 3rd Floor Base Windows (continuous stone mullion + ultra-lean sills & lintels) ---
            pool.add_wall_box("limestone", P0, T, N, buc - 0.16, buc + 0.16, -0.32, 0.12,
                              6.62, 13.48, uv_scale=0.14, faces="FLR")
            for fl_idx, (fz0, fz1, win_z0, win_z1) in enumerate([
                (6.62, 9.76, 7.05, 9.25),
                (10.12, 13.48, 10.55, 12.95),
            ]):
                pool.add_wall_box("limestone", P0, T, N, open_u0, open_u1, -0.34, 0.24,
                                  fz0, win_z0, uv_scale=0.13, faces="FT")
                pool.add_wall_box("limestone", P0, T, N, open_u0, open_u1, -0.34, 0.14,
                                  win_z1, fz1, uv_scale=0.13, faces="FD")
                wseed = w_idx * 1000 + fl_idx * 100 + b * 5
                pool.add_quad("glass",
                              wp(open_u0, -0.28, win_z0), wp(open_u1, -0.28, win_z0),
                              wp(open_u1, -0.28, win_z1), wp(open_u0, -0.28, win_z1),
                              window_uv_rect(wseed, lit_prob=0.30, cols_span=2), smooth=False)

    # 5. Curved Semicircular Prow Base (Z = 0.0..13.5m)
    _build_prow_base(pool)


def _build_prow_base(pool: MaterialMeshPool):
    """Iconic curved semicircular prow arched glass vitrine + 2nd/3rd floor curved bays."""
    th_w, th_e = FP["theta_w"], FP["theta_e"]
    span = th_e - th_w
    th_a = th_w + span * 0.14
    th_b = th_e - span * 0.14
    r_base = PROW_RADIUS + 0.14

    # Flanking rusticated curved prow piers
    for t0, t1 in [(th_w, th_a), (th_b, th_e)]:
        pool.add_prow_arc_loft("limestone", t0, t1, 4, [
            (r_base, 1.15), (r_base, 13.48),
        ], uv_scale=0.14, smooth=True)
        for rz0 in (1.60, 2.90, 4.20, 7.40, 10.90):
            pool.add_prow_arc_loft("limestone", t0, t1, 4, [
                (r_base, rz0), (r_base + 0.08, rz0 + 0.04),
                (r_base + 0.08, rz0 + 0.65), (r_base, rz0 + 0.69),
            ], uv_scale=0.14, smooth=True)

    # Curved ground storefront vitrine + bronze transom & vertical mullions
    pool.add_prow_arc_loft("granite", th_a, th_b, 12, [
        (PROW_RADIUS - 0.08, 0.0), (PROW_RADIUS - 0.08, 0.62),
    ], uv_scale=0.16, smooth=True)
    _add_prow_glass_strip(pool, th_a, th_b, 10, PROW_RADIUS - 0.14, 0.62, 5.20, seed=777, force_lit=True, cols_span=3)
    pool.add_prow_arc_loft("bronze", th_a, th_b, 10, [
        (PROW_RADIUS - 0.14, 3.85), (PROW_RADIUS - 0.02, 3.85),
        (PROW_RADIUS - 0.02, 4.02), (PROW_RADIUS - 0.14, 4.02),
    ], uv_scale=0.25, smooth=True)
    for frac in (0.33, 0.67):
        ang = th_a + (th_b - th_a) * frac
        pool.add_prow_arc_loft("bronze", ang - 0.03, ang + 0.03, 2, [
            (PROW_RADIUS - 0.02, 0.62), (PROW_RADIUS - 0.02, 5.20),
        ], uv_scale=0.25, smooth=False)
    pool.add_prow_arc_loft("limestone", th_a, th_b, 12, [
        (PROW_RADIUS - 0.14, 5.20), (r_base, 5.20), (r_base, 6.05),
    ], uv_scale=0.14, smooth=True)
    # North Apex Keystone at 270 deg (-Y)
    ang_n = 1.5 * math.pi
    pool.add_prow_arc_loft("limestone", ang_n - 0.12, ang_n + 0.12, 2, [
        (r_base, 5.15), (r_base + 0.22, 5.20), (r_base + 0.24, 6.02), (r_base, 6.05),
    ], uv_scale=0.16, smooth=False)

    # 2nd & 3rd floor curved prow bays (continuous mullions + curved spandrels)
    for frac in (1.0 / 3.0, 2.0 / 3.0):
        ang = th_a + (th_b - th_a) * frac
        pool.add_prow_arc_loft("limestone", ang - 0.055, ang + 0.055, 2, [
            (r_base + 0.02, 6.62), (r_base + 0.02, 13.48),
        ], uv_scale=0.14, smooth=False)
    for fl_idx, (fz0, fz1, wz0, wz1) in enumerate([(6.62, 9.76, 7.05, 9.25), (10.12, 13.48, 10.55, 12.95)]):
        pool.add_prow_arc_loft("limestone", th_a, th_b, 10, [
            (r_base, fz0), (r_base + 0.12, wz0 - 0.06),
            (r_base + 0.12, wz0 + 0.03), (PROW_RADIUS - 0.12, wz0 + 0.03),
        ], uv_scale=0.14, smooth=True)
        pool.add_prow_arc_loft("limestone", th_a, th_b, 10, [
            (PROW_RADIUS - 0.12, wz1), (r_base, wz1), (r_base, fz1),
        ], uv_scale=0.14, smooth=True)
        _add_prow_glass_strip(pool, th_a, th_b, 10, PROW_RADIUS - 0.12, wz0, wz1,
                              seed=880 + fl_idx * 10, lit_prob=0.45, cols_span=3)


def _add_prow_glass_strip(pool: MaterialMeshPool, th0, th1, segs, radius, z0, z1, seed,
                          force_lit=False, lit_prob=0.32, cols_span=1):
    bm = pool.bms["glass"]
    uv_layer = pool.uvs["glass"]
    c = FP["C"]
    rect = window_uv_rect(seed, force_lit=force_lit, lit_prob=lit_prob, cols_span=cols_span)
    u_a, v_a = rect[0]
    u_b, v_b = rect[2]
    v_bot = []
    v_top = []
    for i in range(segs + 1):
        ang = th0 + (th1 - th0) * (i / segs)
        x = c.x + math.cos(ang) * radius
        y = c.y + math.sin(ang) * radius
        v_bot.append(bm.verts.new((x, y, z0)))
        v_top.append(bm.verts.new((x, y, z1)))
    for i in range(segs):
        t0 = i / segs
        t1 = (i + 1) / segs
        ua0 = u_a + (u_b - u_a) * t0
        ua1 = u_a + (u_b - u_a) * t1
        f = bm.faces.new([v_bot[i], v_bot[i + 1], v_top[i + 1], v_top[i]])
        f.smooth = True
        for lp, uv in zip(f.loops, [(ua0, v_a), (ua1, v_a), (ua1, v_b), (ua0, v_b)]):
            lp[uv_layer].uv = uv


def build_midshaft_zone(pool: MaterialMeshPool, walls):
    """
    ZONE B (Z = 15.0..73.0m, 15 full stories of sculpted glazed cream terracotta):
    - Repeating vertical undulating 3-facet bay-window projections (+0.78m bold depth!)
    - Continuous floor-aligned reflective Beaux-Arts sash glass ribbons (zero wasted verts!)
    - Sculpted terracotta spandrels & beveled sills on every floor
    - Intermediate horizontal Beaux-Arts stringcourses & vertical corner pilasters
    - Iconic 15-story curved semicircular prow bay!
    """
    z_start = 15.00
    z_end = 73.00
    n_floors = 15
    fl_h = (z_end - z_start) / n_floors  # 3.8667m exact!

    # 1. Inner backing structural core behind recessed windows
    pool.add_perimeter_loft("terracotta", [
        (-0.28, z_start),
        (-0.28, z_end),
    ], uv_scale=0.12)

    # 2. Intermediate decorative Beaux-Arts terracotta stringcourses breaking up the 15-story shaft
    for z_band, proj in [(18.85, 0.36), (42.05, 0.44), (65.25, 0.40)]:
        pool.add_perimeter_loft("terracotta", [
            (0.08, z_band - 0.14),
            (proj, z_band - 0.04),
            (proj, z_band + 0.14),
            (0.08, z_band + 0.22),
        ], uv_scale=0.14)

    # 3. Straight facades (undulating 3-facet projecting bays + deeply recessed twin bays)
    for w_idx, w in enumerate(walls):
        P0, T, N = w["P0"], w["T"], w["N"]
        length = w["length"]
        m_start, m_end = w["m_start"], w["m_end"]
        n_bays, bay_w = w["n_bays"], w["bay_w"]
        proj_set = w["proj_set"]

        def wp(u, d, z):
            return Vector((P0.x + T.x * u + N.x * d, P0.y + T.y * u + N.y * d, z))

        # Strong vertical corner piers + fluted corner pilaster ribs
        for u_a, u_b in [(0.0, m_start), (length - m_end, length)]:
            pool.add_wall_box("terracotta", P0, T, N, u_a, u_b, -0.28, 0.12, z_start, z_end,
                              uv_scale=0.13, faces="FLR")
            um = (u_a + u_b) * 0.5
            pw = (u_b - u_a) * 0.34
            pool.add_wall_box("terracotta", P0, T, N, um - pw, um + pw, 0.12, 0.22,
                              z_start + 0.6, z_end - 0.4, uv_scale=0.14, faces="FLR")

        # Continuous vertical terracotta piers between all bays
        pier_half = max(0.42, bay_w * 0.11)
        for b in range(n_bays + 1):
            pu_c = m_start + b * bay_w
            pu0 = max(m_start, pu_c - pier_half)
            pu1 = min(length - m_end, pu_c + pier_half)
            if pu1 - pu0 > 0.1:
                pool.add_wall_box("terracotta", P0, T, N, pu0, pu1, -0.28, 0.12, z_start, z_end,
                                  uv_scale=0.13, faces="FLR")

        for b in range(n_bays):
            bu0 = m_start + b * bay_w + pier_half
            bu1 = m_start + (b + 1) * bay_w - pier_half
            buc = (bu0 + bu1) * 0.5
            bw = bu1 - bu0

            if b in proj_set:
                # === PROJECTING UNDULATING 3-FACET BEAUX-ARTS BAY WINDOW STACK ===
                d_bay = 0.78  # Bold sculptural undulating depth!
                u_l0 = bu0
                u_l1 = bu0 + bw * 0.24
                u_r1 = bu1 - bw * 0.24
                u_r0 = bu1
                bay_pts_out = [(u_l0, 0.08), (u_l1, d_bay), (u_r1, d_bay), (u_r0, 0.08)]
                bay_pts_in  = [(u_l0 + 0.14, 0.02), (u_l1 + 0.06, d_bay - 0.18),
                               (u_r1 - 0.06, d_bay - 0.18), (u_r0 - 0.14, 0.02)]

                # Corbel base & top capital tying bay stack cleanly into belt & attic cornices
                _add_bay_corbel(pool, "terracotta", P0, T, N, bay_pts_out, 15.00, 15.88, invert=False)
                _add_bay_corbel(pool, "terracotta", P0, T, N, bay_pts_out, 72.25, 73.00, invert=True)

                # 4 continuous vertical terracotta bay corner pilasters
                mull_r = 0.13
                for mu, md in bay_pts_out:
                    pool.add_wall_box("terracotta", P0, T, N, mu - mull_r, mu + mull_r,
                                      md - mull_r, md + mull_r * 0.65, 15.70, 72.40,
                                      uv_scale=0.14, faces="FLR")

                # 3 CONTINUOUS floor-aligned reflective glass ribbons (clamped strictly inside bay corbels!)
                zg0 = z_start + 0.88
                zg1 = z_end - 0.75
                v_shift0 = (zg0 - z_start) / (8.0 * fl_h)
                v_shift1 = (zg1 - z_start) / (8.0 * fl_h)
                for facet_i in range(3):
                    (ua0, da0) = bay_pts_in[facet_i]
                    (ua1, da1) = bay_pts_in[facet_i + 1]
                    u_col = (w_idx * 5 + b * 3 + facet_i * 2) % 8
                    v_off = (w_idx * 3 + b * 5 + facet_i * 3) % 8
                    u0_g = (u_col + 0.02) / 8.0
                    u1_g = (u_col + 0.98) / 8.0
                    v0_g = v_off / 8.0 + v_shift0
                    v1_g = v_off / 8.0 + v_shift1
                    pool.add_quad("glass",
                                  wp(ua0, da0, zg0), wp(ua1, da1, zg0),
                                  wp(ua1, da1, zg1), wp(ua0, da0, zg1),
                                  [(u0_g, v0_g), (u1_g, v0_g), (u1_g, v1_g), (u0_g, v1_g)],
                                  smooth=False)

                # 15 sculpted 3-facet terracotta spandrels & single-polygon beveled projecting sill caps
                for fl in range(n_floors):
                    fz0 = z_start + fl * fl_h
                    wz0 = fz0 + 1.04
                    sp0 = fz0 - 0.28 if fl > 0 else 15.80
                    _add_bay_spandrel_band(pool, "terracotta", P0, T, N, bay_pts_out,
                                           sp0, wz0, sill_extra=0.09)
            else:
                # === RECESSED TWIN BEAUX-ARTS SASH WINDOW BAY ===
                pool.add_wall_box("terracotta", P0, T, N, buc - 0.15, buc + 0.15,
                                  -0.26, 0.08, z_start, z_end, uv_scale=0.14, faces="FLR")
                u_col = (w_idx * 7 + b * 3 + 1) % 8
                v_off = (w_idx * 2 + b * 5 + 3) % 8
                pool.add_quad("glass",
                              wp(bu0, -0.20, z_start), wp(bu1, -0.20, z_start),
                              wp(bu1, -0.20, z_end), wp(bu0, -0.20, z_end),
                              shaft_strip_uv(u_col, v_off, n_floors, cols_span=2.0),
                              smooth=False)
                # 15 crisp sculpted terracotta flared spandrel-sill ledges (only 2 quads per floor!)
                for fl in range(n_floors):
                    fz0 = z_start + fl * fl_h
                    wz0 = fz0 + 1.04
                    sp0 = fz0 - 0.28 if fl > 0 else z_start
                    pool.add_quad("terracotta",
                                  wp(bu0, 0.10, sp0), wp(bu1, 0.10, sp0),
                                  wp(bu1, 0.20, wz0), wp(bu0, 0.20, wz0),
                                  [(bu0 * 0.14, sp0 * 0.14), (bu1 * 0.14, sp0 * 0.14),
                                   (bu1 * 0.14, wz0 * 0.14), (bu0 * 0.14, wz0 * 0.14)],
                                  smooth=False)
                    pool.add_quad("terracotta",
                                  wp(bu0, 0.20, wz0), wp(bu1, 0.20, wz0),
                                  wp(bu1, -0.20, wz0), wp(bu0, -0.20, wz0),
                                  [(0, 0), (0.3, 0), (0.3, 0.06), (0, 0.06)], smooth=False)
                    if fl == n_floors - 1:
                        pool.add_wall_box("terracotta", P0, T, N, bu0, bu1, -0.22, 0.14,
                                          z_end - 0.30, z_end, uv_scale=0.13, faces="FD")

    # 4. Iconic 15-Story Curved Semicircular Prow Bay (Z = 15.0..73.0m)
    _build_prow_midshaft(pool, z_start, z_end, n_floors, fl_h)


def _add_bay_spandrel_band(pool, mat_key, P0, T, N, pts_ud, z0, z1, sill_extra=0.09):
    """Crisp 3-facet terracotta spandrel wrap + single 4-vertex solid trapezoid sill cap (4 polys/floor!)."""
    def wp(u, d, z):
        return Vector((P0.x + T.x * u + N.x * d, P0.y + T.y * u + N.y * d, z))

    # Flared outer sill rim corners
    rim = [
        (pts_ud[0][0] - sill_extra * 0.4, pts_ud[0][1] + sill_extra * 0.5),
        (pts_ud[1][0] - sill_extra * 0.3, pts_ud[1][1] + sill_extra),
        (pts_ud[2][0] + sill_extra * 0.3, pts_ud[2][1] + sill_extra),
        (pts_ud[3][0] + sill_extra * 0.4, pts_ud[3][1] + sill_extra * 0.5),
    ]
    s_acc = 0.0
    for i in range(3):
        u0, d0 = pts_ud[i]
        u1, d1 = pts_ud[i + 1]
        su0, sd0 = rim[i]
        su1, sd1 = rim[i + 1]
        flen = math.hypot(u1 - u0, d1 - d0)
        pool.add_quad(mat_key,
                      wp(u0, d0, z0), wp(u1, d1, z0), wp(su1, sd1, z1), wp(su0, sd0, z1),
                      [(s_acc * 0.14, z0 * 0.14), ((s_acc + flen) * 0.14, z0 * 0.14),
                       ((s_acc + flen) * 0.14, z1 * 0.14), (s_acc * 0.14, z1 * 0.14)],
                      smooth=False)
        s_acc += flen
    # Single solid 4-vertex trapezoid top sill deck (+Z normal: CCW rim[0]->rim[1]->rim[2]->rim[3]
    # Wait: along T (left->right) and +N (outward), T x (-N) = +Z -> order rim[1]->rim[2]->rim[3]->rim[0]!)
    # Verify: (rim[2]-rim[1]) = +T, (rim[0]-rim[1]) has -N -> T x (-N) = +Z!
    pool.add_quad(mat_key,
                  wp(rim[1][0], rim[1][1], z1), wp(rim[2][0], rim[2][1], z1),
                  wp(rim[3][0], rim[3][1], z1), wp(rim[0][0], rim[0][1], z1),
                  [(0.0, 0.2), (0.5, 0.2), (0.6, 0.0), (-0.1, 0.0)], smooth=False)


def _add_bay_corbel(pool, mat_key, P0, T, N, pts_ud, z0, z1, invert=False):
    def wp(u, d, z):
        return Vector((P0.x + T.x * u + N.x * d, P0.y + T.y * u + N.y * d, z))

    pts_flat = [(u, 0.08) for (u, _) in pts_ud]
    bot_pts = pts_ud if invert else pts_flat
    top_pts = pts_flat if invert else pts_ud
    for i in range(3):
        b0, b1 = bot_pts[i], bot_pts[i + 1]
        t0, t1 = top_pts[i], top_pts[i + 1]
        pool.add_quad(mat_key,
                      wp(b0[0], b0[1], z0), wp(b1[0], b1[1], z0),
                      wp(t1[0], t1[1], z1), wp(t0[0], t0[1], z1),
                      [(0, 0), (0.3, 0), (0.3, 0.15), (0, 0.15)], smooth=False)


def _build_prow_midshaft(pool: MaterialMeshPool, z_start, z_end, n_floors, fl_h):
    """Iconic 15-story curved semicircular prow bay with 3 vertical window strips & curved spandrels."""
    th_w, th_e = FP["theta_w"], FP["theta_e"]
    span = th_e - th_w
    th_a = th_w + span * 0.13
    th_b = th_e - span * 0.13
    r_pier = PROW_RADIUS + 0.14
    r_bow = PROW_RADIUS + 0.22
    r_glass = PROW_RADIUS - 0.08

    # Flanking curved terracotta prow anchor piers
    for t0, t1 in [(th_w, th_a), (th_b, th_e)]:
        pool.add_prow_arc_loft("terracotta", t0, t1, 4, [
            (r_pier, z_start), (r_pier, z_end),
        ], uv_scale=0.14, smooth=True)

    # 2 continuous sculpted vertical terracotta mullions dividing curved prow into 3 curved panes
    for frac in (1.0 / 3.0, 2.0 / 3.0):
        ang = th_a + (th_b - th_a) * frac
        pool.add_prow_arc_loft("terracotta", ang - 0.055, ang + 0.055, 2, [
            (r_bow + 0.02, z_start + 0.4), (r_bow + 0.02, z_end - 0.2),
        ], uv_scale=0.14, smooth=False)

    # ONE continuous 15-story curved floor-aligned reflective glass sheet wrapping the semicircular prow!
    bm_g = pool.bms["glass"]
    uv_g = pool.uvs["glass"]
    c = FP["C"]
    segs = 12
    v_bot = []
    v_top = []
    for i in range(segs + 1):
        ang = th_a + (th_b - th_a) * (i / segs)
        x = c.x + math.cos(ang) * r_glass
        y = c.y + math.sin(ang) * r_glass
        v_bot.append(bm_g.verts.new((x, y, z_start)))
        v_top.append(bm_g.verts.new((x, y, z_end)))
    for i in range(segs):
        u0 = (2.0 + 3.0 * (i / segs)) / 8.0
        u1 = (2.0 + 3.0 * ((i + 1) / segs)) / 8.0
        v0 = 1.0 / 8.0
        v1 = (1.0 + n_floors) / 8.0
        f = bm_g.faces.new([v_bot[i], v_bot[i + 1], v_top[i + 1], v_top[i]])
        f.smooth = True
        for lp, uv in zip(f.loops, [(u0, v0), (u1, v0), (u1, v1), (u0, v1)]):
            lp[uv_g].uv = uv

    # 15 stories of sculpted curved terracotta prow spandrels & curved projecting sills
    for fl in range(n_floors):
        fz0 = z_start + fl * fl_h
        wz0 = fz0 + 1.04
        sp0 = fz0 - 0.28 if fl > 0 else z_start + 0.45
        pool.add_prow_arc_loft("terracotta", th_a, th_b, 8, [
            (r_bow, sp0),
            (r_bow + 0.10, wz0 + 0.02),
            (r_glass, wz0 + 0.02),
        ], uv_scale=0.14, smooth=True)
        if fl == n_floors - 1:
            pool.add_prow_arc_loft("terracotta", th_a, th_b, 8, [
                (r_glass, z_end - 0.30), (r_bow, z_end - 0.30), (r_bow, z_end),
            ], uv_scale=0.14, smooth=True)


def build_attic_colonnade_zone(pool: MaterialMeshPool, walls):
    """
    ZONE C (Z = 73.0..83.0m):
    - Grand attic base entablature & projecting balcony balustrade (Z = 73.0..74.72m)
    - Deeply recessed colonnade loggia wall (offset -0.62m) with 2-tier Beaux-Arts attic windows
    - 30 monumental classical 24-segment fluted/tapered columns (including 4 curving radially
      around the semicircular prow!) framed by solid corner anchor pavilions
    - Sculpted curved colonnade arches & keystones spanning between columns (Z = 80.2..81.6m)
    - Attic upper architrave & sculpted oculus-medallion frieze (Z = 81.6..83.0m)
    """
    # 1. Grand Attic Base Cornice & Balustrade Pedestal
    pool.add_perimeter_loft("terracotta", [
        (0.12, 73.00),
        (0.32, 73.32),
        (0.88, 73.58),   # Deep cantilevered attic balcony soffit
        (0.94, 73.96),   # Bold balcony corona
        (0.56, 74.12),
        (0.56, 74.68),   # Colonnade balustrade parapet
        (0.16, 74.74),
    ], uv_scale=0.14)

    # 2. Deeply recessed Attic Loggia Back Wall
    pool.add_perimeter_loft("terracotta", [
        (-0.62, 74.68),
        (-0.62, 81.62),
    ], uv_scale=0.13)

    # 3. Attic Upper Architrave & Sculpted Frieze Band
    pool.add_perimeter_loft("terracotta", [
        (-0.62, 81.60),
        (0.38, 81.60),   # Colonnade beam resting on column abacuses
        (0.42, 82.02),   # Architrave fascia
        (0.24, 82.10),   # Recessed frieze bed
        (0.24, 82.86),   # Frieze wall carrying medallions
        (0.42, 83.00),   # Bed molding transitioning into colossal cornice
    ], uv_scale=0.14)

    # 4. Classical Columns, Colonnade Arches, Recessed Attic Windows & Frieze Medallions
    z_col0 = 74.72
    z_col1 = 81.60
    bm_tc = pool.bms["terracotta"]
    uv_tc = pool.uvs["terracotta"]

    for w_idx, w in enumerate(walls):
        P0, T, N = w["P0"], w["T"], w["N"]
        length = w["length"]
        m_start, m_end = w["m_start"], w["m_end"]
        n_bays, bay_w = w["n_bays"], w["bay_w"]

        def wp(u, d, z):
            return Vector((P0.x + T.x * u + N.x * d, P0.y + T.y * u + N.y * d, z))

        # Strong rusticated corner attic anchor pavilions at both wall ends
        for u_a, u_b in [(0.0, m_start + 0.25), (length - m_end - 0.25, length)]:
            pool.add_wall_box("terracotta", P0, T, N, u_a, u_b, -0.62, 0.26,
                              z_col0, z_col1, uv_scale=0.13, faces="FLR")
            pool.add_wall_box("terracotta", P0, T, N, u_a - 0.05, u_b + 0.05, 0.20, 0.36,
                              z_col1 - 0.32, z_col1, uv_scale=0.14, faces="FLRD")

        # Monumental freestanding 24-segment classical columns on all interior colonnade piers!
        for b in range(1, n_bays):
            pu = m_start + b * bay_w
            c_pos = P0 + T * pu + N * 0.04
            pool.add_classical_column("terracotta", c_pos.x, c_pos.y, z_col0, z_col1,
                                      radius=0.33, segs=24, uv_scale=0.22)

        for b in range(n_bays):
            bu0 = m_start + b * bay_w + 0.38
            bu1 = m_start + (b + 1) * bay_w - 0.38
            buc = (bu0 + bu1) * 0.5

            # Recessed 2-tier attic loggia windows (1 vertical 2-row glass strip behind spandrel beam!)
            u_col = (w_idx * 3 + b * 2 + 1) % 8
            v_off = (w_idx * 5 + b * 3) % 8
            pool.add_quad("glass",
                          wp(bu0 + 0.20, -0.55, 75.10), wp(bu1 - 0.20, -0.55, 75.10),
                          wp(bu1 - 0.20, -0.55, 81.15), wp(bu0 + 0.20, -0.55, 81.15),
                          shaft_strip_uv(u_col, v_off, 2, cols_span=2.0), smooth=False)
            # Central vertical dark-bronze attic mullion + intermediate spandrel beam
            pool.add_wall_box("bronze", P0, T, N, buc - 0.055, buc + 0.055, -0.55, -0.45,
                              75.10, 81.15, uv_scale=0.25, faces="FLR")
            pool.add_wall_box("terracotta", P0, T, N, bu0 - 0.08, bu1 + 0.08, -0.60, -0.22,
                              78.12, 78.66, uv_scale=0.14, faces="FTD")

            # Smooth 5-segment arched colonnade soffit & crisp front spandrel + keystone
            arch_r = (bu1 - bu0) * 0.5
            arch_h = min(1.05, arch_r * 0.62)
            z_sp = 81.36 - arch_h
            a_segs = 5
            v_sb = []
            v_sf = []
            for si in range(a_segs + 1):
                a = math.pi * (1.0 - si / a_segs)
                iu = buc + math.cos(a) * arch_r
                iz = z_sp + math.sin(a) * arch_h
                v_sb.append(bm_tc.verts.new(wp(iu, -0.18, iz)))
                v_sf.append(bm_tc.verts.new(wp(iu, 0.22, iz)))
            for si in range(a_segs):
                f_sof = bm_tc.faces.new([v_sb[si], v_sb[si + 1], v_sf[si + 1], v_sf[si]])
                f_sof.smooth = True
                for lp, uv in zip(f_sof.loops, [(0, 0), (0.2, 0), (0.2, 0.1), (0, 0.1)]):
                    lp[uv_tc].uv = uv
                a0 = math.pi * (1.0 - si / a_segs)
                a1 = math.pi * (1.0 - (si + 1) / a_segs)
                iu0 = buc + math.cos(a0) * arch_r
                iz0 = z_sp + math.sin(a0) * arch_h
                iu1 = buc + math.cos(a1) * arch_r
                iz1 = z_sp + math.sin(a1) * arch_h
                pool.add_quad("terracotta",
                              wp(iu0, 0.22, iz0), wp(iu1, 0.22, iz1),
                              wp(iu1, 0.22, 81.60), wp(iu0, 0.22, 81.60),
                              [(iu0 * 0.14, iz0 * 0.14), (iu1 * 0.14, iz1 * 0.14),
                               (iu1 * 0.14, 81.60 * 0.14), (iu0 * 0.14, 81.60 * 0.14)],
                              smooth=False)
            # Keystone + attic frieze oculus relief medallion
            pool.add_wall_box("terracotta", P0, T, N, buc - 0.18, buc + 0.18, 0.22, 0.36,
                              81.18, 81.65, uv_scale=0.16, faces="FLRD")
            pool.add_wall_box("bronze", P0, T, N, buc - 0.28, buc + 0.28, 0.24, 0.34,
                              82.26, 82.70, uv_scale=0.25, faces="FLR")

    # 5. Iconic Semicircular Prow Colonnade Temple Loggia (4 Radial 24-seg Classical Columns!)
    th_w, th_e = FP["theta_w"], FP["theta_e"]
    span = th_e - th_w
    c = FP["C"]
    for frac in (0.08, 0.36, 0.64, 0.92):
        ang = th_w + span * frac
        r_col = PROW_RADIUS + 0.10
        pool.add_classical_column("terracotta", c.x + math.cos(ang) * r_col,
                                  c.y + math.sin(ang) * r_col, z_col0, z_col1,
                                  radius=0.27, segs=24, uv_scale=0.24)
    # Recessed curved prow attic windows + intermediate balcony beam
    for tier_i, (wz0, wz1) in enumerate([(75.15, 78.15), (78.65, 81.15)]):
        _add_prow_glass_strip(pool, th_w + 0.12, th_e - 0.12, 10, PROW_RADIUS - 0.54,
                              wz0, wz1, seed=9950 + tier_i, force_lit=(tier_i == 0), cols_span=3)
    pool.add_prow_arc_loft("terracotta", th_w, th_e, 10, [
        (PROW_RADIUS - 0.56, 78.15), (PROW_RADIUS - 0.24, 78.15),
        (PROW_RADIUS - 0.24, 78.65), (PROW_RADIUS - 0.56, 78.65),
    ], uv_scale=0.14, smooth=True)


def build_cornice_and_penthouse_zone(pool: MaterialMeshPool, walls):
    """
    ZONE D (Z = 83.0..86.90m EXACT):
    - Iconic deeply cantilevered bracketed Beaux-Arts classical cornice (Z = 83.0..86.12m)
      flaring +2.15m outward around all 3 walls & sweeping boldly around the curved prow!
    - Crisp 3D classical dentil ring (Z = 83.34..83.62m)
    - ~70 sculpted curved-profile classical modillion console brackets (Z = 83.68..85.12m)
      including 9 radiating boldly around the semicircular prow!
    - Rooftop classical parapet, corner urn finials & verdigris copper cornice flashing
    - Recessed triangular Beaux-Arts rooftop penthouse with terracotta pilasters, warm-lit
      clerestory windows, oxidized verdigris copper hipped roof & skylight peaking at 86.90m!
    """
    # 1. Colossal Deeply Cantilevered Classical Cornice (+2.15m overhang!) & Rooftop Parapet
    pool.add_perimeter_loft("terracotta", [
        (0.42, 83.00),   # Bed molding base
        (0.58, 83.34),   # Dentil course backing
        (0.64, 83.64),
        (0.82, 83.76),   # Modillion coffer wall base
        (0.88, 84.96),   # Deep shadowed coffer soffit recess
        (1.88, 85.12),   # MASSIVE deeply cantilevered corona soffit!
        (1.96, 85.64),   # Tall classical corona fascia
        (2.15, 85.94),   # Sweeping cyma recta crown molding (+2.15m overhang!)
        (2.04, 86.12),   # Cornice top drip lip
        (0.66, 86.18),   # Cornice roof shelf stepping in to parapet
        (0.66, 86.58),   # Classical rooftop parapet wall
        (0.72, 86.64),   # Coping cap
        (0.28, 86.64),
        (0.24, 83.20),   # Inner parapet wall returning to roof deck
    ], uv_scale=0.14)

    # Oxidized green copper flashing strip on top of cantilevered cornice shelf
    pool.add_perimeter_loft("copper", [
        (2.02, 86.13),
        (0.68, 86.19),
    ], uv_scale=0.18)

    # 2. Bold 3D Classical Dentil Ring directly beneath the Modillion Brackets
    _add_belt_brackets(pool, "terracotta", walls, z0=83.35, z1=83.62,
                       d_in=0.58, d_out=0.84, spacing=1.42, width=0.44)

    # 3. ~70 Sculpted Curved-Profile Classical Modillion Console Brackets (including 9 on the Prow!)
    _add_sculpted_cornice_brackets(pool, "terracotta", walls)

    # 4. Corner Classical Pedestal Finials (Prow Apex, SW, SE corners)
    _, _, _, c_par = get_offset_geometry(0.48)
    ang_n = 1.5 * math.pi
    prow_fin = FP["C"] + Vector((math.cos(ang_n), math.sin(ang_n))) * (PROW_RADIUS + 0.48)
    for fx, fy in [(prow_fin.x, prow_fin.y), (c_par["A"].x, c_par["A"].y), (c_par["B"].x, c_par["B"].y)]:
        P = Vector((fx, fy))
        T, N = Vector((1.0, 0.0)), Vector((0.0, -1.0))
        pool.add_wall_box("terracotta", P, T, N, -0.44, 0.44, -0.44, 0.44,
                          86.58, 86.84, uv_scale=0.20, faces="FBLRT")
        pool.add_wall_box("copper", P, T, N, -0.26, 0.26, -0.26, 0.26,
                          86.84, 86.90, uv_scale=0.25, faces="FBLRT")

    # 5. Rooftop Deck Surface (Z = 83.20m)
    pts_roof, _, _, _ = get_offset_geometry(0.24)
    pool.add_poly("granite",
                  [Vector((p.x, p.y, 83.20)) for p in pts_roof],
                  [(p.x * 0.12, p.y * 0.12) for p in pts_roof], smooth=False)

    # 6. Historic Recessed Triangular Beaux-Arts Rooftop Penthouse (Z = 83.20..86.90m EXACT!)
    _build_rooftop_penthouse(pool)


def _add_belt_brackets(pool, mat_key, walls, z0, z1, d_in, d_out, spacing, width):
    """Array crisp 3-face classical dentil/corbel blocks along all 3 walls and curved prow."""
    for w in walls:
        P0, T, N, length = w["P0"], w["T"], w["N"], w["length"]
        n = max(6, int(length / spacing))
        step = length / n
        hw = width * 0.5
        for i in range(n):
            u = (i + 0.5) * step
            pool.add_wall_box(mat_key, P0, T, N, u - hw, u + hw, d_in, d_out, z0, z1,
                              uv_scale=0.22, faces="FLR")
    th_w, th_e = FP["theta_w"], FP["theta_e"]
    r_mid = PROW_RADIUS + (d_in + d_out) * 0.5
    n_p = max(7, int((th_e - th_w) * r_mid / spacing))
    c = FP["C"]
    hw = width * 0.45
    for i in range(n_p):
        ang = th_w + (th_e - th_w) * ((i + 0.5) / n_p)
        N_p = Vector((math.cos(ang), math.sin(ang)))
        T_p = Vector((-N_p.y, N_p.x))
        P_p = c + N_p * PROW_RADIUS
        pool.add_wall_box(mat_key, P_p, T_p, N_p, -hw, hw, d_in, d_out, z0, z1,
                          uv_scale=0.22, faces="FLR")


def _add_sculpted_cornice_brackets(pool, mat_key, walls):
    """
    Build sculpted single-extrusion curved S-scroll Beaux-Arts modillion brackets
    nestled cleanly UNDER the +1.88..2.15m sweeping cantilevered corona fascia!
    """
    # 5-point sculpted classical S-scroll underside strictly tucked under corona (d <= 1.82, z <= 85.10)
    prof_dz = [
        (0.76, 83.68),   # Back bottom (embedded in coffer wall)
        (1.06, 83.82),   # Lower scroll volute
        (1.52, 84.42),   # Sweeping curved console scroll
        (1.82, 84.80),   # Outer tip bottom (tucked cleanly inside 1.88m corona!)
        (1.82, 85.10),   # Outer tip top (meets corona soffit at 85.12m cleanly!)
        (0.76, 85.10),   # Back top
    ]
    hw = 0.21

    def place_sculpted_bracket(P_ref, T, N, u_c):
        def wp(u, d, z):
            return Vector((P_ref.x + T.x * u + N.x * d, P_ref.y + T.y * u + N.y * d, z))

        left_pts = [wp(u_c - hw, d, z) for d, z in prof_dz]
        left_uvs = [(d * 0.22, z * 0.22) for d, z in prof_dz]
        pool.add_poly(mat_key, left_pts, left_uvs, smooth=False)

        right_pts = [wp(u_c + hw, d, z) for d, z in reversed(prof_dz)]
        right_uvs = [(d * 0.22, z * 0.22) for d, z in reversed(prof_dz)]
        pool.add_poly(mat_key, right_pts, right_uvs, smooth=False)

        for k in range(4):
            d0, z0 = prof_dz[k]
            d1, z1 = prof_dz[k + 1]
            pool.add_quad(mat_key,
                          wp(u_c - hw, d0, z0), wp(u_c + hw, d0, z0),
                          wp(u_c + hw, d1, z1), wp(u_c - hw, d1, z1),
                          [(0, k * 0.1), (0.12, k * 0.1), (0.12, (k + 1) * 0.1), (0, (k + 1) * 0.1)],
                          smooth=False)

    # Straight walls (~2.45m classic rhythmic spacing)
    for w in walls:
        P0, T, N, length = w["P0"], w["T"], w["N"], w["length"]
        n = max(10, int(length / 2.45))
        step = (length - 0.8) / n
        for i in range(n + 1):
            place_sculpted_bracket(P0, T, N, 0.4 + i * step)

    # 9 bold radially-arranged sculpted brackets flaring smoothly beneath the curved prow corona!
    th_w, th_e = FP["theta_w"], FP["theta_e"]
    c = FP["C"]
    n_prow = 9
    for i in range(n_prow):
        ang = th_w + (th_e - th_w) * ((i + 0.5) / n_prow)
        N_p = Vector((math.cos(ang), math.sin(ang)))
        T_p = Vector((-N_p.y, N_p.x))
        P_p = c + N_p * PROW_RADIUS
        place_sculpted_bracket(P_p, T_p, N_p, 0.0)


def _build_rooftop_penthouse(pool: MaterialMeshPool):
    """
    Historic recessed triangular Beaux-Arts rooftop penthouse (Z = 83.20..86.90m EXACT):
    terracotta pilasters, glowing clerestory windows, oxidized verdigris copper hipped roof,
    central glass skylight monitor peaking at 86.90m, and northern rooftop cupola.
    """
    _, _, _, c_ph = get_offset_geometry(-3.60)
    y_north_ph = FP["C"].y + 12.5
    p_nw = line_intersect_2d(c_ph["T_W"], FP["n_w"], Vector((0.0, y_north_ph)), Vector((0.0, -1.0)))
    p_ne = line_intersect_2d(c_ph["T_E"], FP["n_e"], Vector((0.0, y_north_ph)), Vector((0.0, -1.0)))
    p_sw = c_ph["A"]
    p_se = c_ph["B"]

    ph_ring = [p_sw, p_nw, p_ne, p_se]
    z0 = 83.20
    z_eave = 86.05
    z_ridge = 86.68
    z_sky_top = TOTAL_HEIGHT  # 86.90m EXACT!

    for i in range(4):
        pa = ph_ring[i]
        pb = ph_ring[(i + 1) % 4]
        diff = pb - pa
        elen = diff.length
        T = diff / elen
        N = Vector((T.y, -T.x))

        pool.add_wall_box("terracotta", pa, T, N, 0.0, elen, -0.35, 0.0, z0, 84.35,
                          uv_scale=0.14, faces="FT")
        pool.add_wall_box("terracotta", pa, T, N, 0.0, elen, -0.35, 0.0, 85.55, z_eave,
                          uv_scale=0.14, faces="FD")
        pool.add_wall_box("copper", pa, T, N, -0.18, elen + 0.18, -0.10, 0.34,
                          z_eave - 0.08, z_eave + 0.08, uv_scale=0.20, faces="FLRTD")

        n_b = max(2, int(elen / 3.8))
        bw = elen / n_b
        for b in range(n_b + 1):
            u_p = b * bw
            pool.add_wall_box("terracotta", pa, T, N, max(0.0, u_p - 0.28), min(elen, u_p + 0.28),
                              -0.35, 0.08, 84.30, 85.60, uv_scale=0.16, faces="FLR")
        # Single clean clerestory glass strip behind penthouse pilasters
        p00 = Vector((pa.x - N.x * 0.16, pa.y - N.y * 0.16, 84.35))
        p10 = Vector((pb.x - N.x * 0.16, pb.y - N.y * 0.16, 84.35))
        p11 = Vector((pb.x - N.x * 0.16, pb.y - N.y * 0.16, 85.55))
        p01 = Vector((pa.x - N.x * 0.16, pa.y - N.y * 0.16, 85.55))
        pool.add_quad("glass", p00, p10, p11, p01,
                      window_uv_rect(4200 + i * 31, force_lit=True, cols_span=min(4, n_b)),
                      smooth=False)

    # Oxidized Verdigris Copper Hipped Roof Slopes + Upper Deck
    ph_center = (p_sw + p_nw + p_ne + p_se) * 0.25
    ph_top = [ph_center.lerp(p, 0.62) for p in ph_ring]
    for i in range(4):
        inext = (i + 1) % 4
        b0 = Vector((ph_ring[i].x, ph_ring[i].y, z_eave + 0.08))
        b1 = Vector((ph_ring[inext].x, ph_ring[inext].y, z_eave + 0.08))
        t1 = Vector((ph_top[inext].x, ph_top[inext].y, z_ridge))
        t0 = Vector((ph_top[i].x, ph_top[i].y, z_ridge))
        elen = (b1 - b0).length
        pool.add_quad("copper", b0, b1, t1, t0,
                      [(0, 0), (elen * 0.18, 0), (elen * 0.14, 0.45), (0.04, 0.45)], smooth=False)
    pool.add_poly("copper",
                  [Vector((p.x, p.y, z_ridge)) for p in ph_top],
                  [(p.x * 0.18, p.y * 0.18) for p in ph_top], smooth=False)

    # Raised Central Skylight Monitor peaking at EXACTLY Z = 86.90m!
    sky_base = [ph_center.lerp(p, 0.34) for p in ph_ring]
    sky_ridge_n = ph_center.lerp((p_nw + p_ne) * 0.5, 0.22)
    sky_ridge_s = ph_center.lerp((p_sw + p_se) * 0.5, 0.22)
    sky_top_pts = [
        Vector((sky_ridge_s.x, sky_ridge_s.y, z_sky_top)),
        Vector((sky_ridge_n.x, sky_ridge_n.y, z_sky_top)),
        Vector((sky_ridge_n.x, sky_ridge_n.y, z_sky_top)),
        Vector((sky_ridge_s.x, sky_ridge_s.y, z_sky_top)),
    ]
    for i in range(4):
        inext = (i + 1) % 4
        sb0 = Vector((sky_base[i].x, sky_base[i].y, z_ridge))
        sb1 = Vector((sky_base[inext].x, sky_base[inext].y, z_ridge))
        st1 = sky_top_pts[inext]
        st0 = sky_top_pts[i]
        if (st1 - st0).length > 0.05:
            pool.add_quad("glass", sb0, sb1, st1, st0,
                          window_uv_rect(7001 + i, force_lit=True), smooth=False)
        else:
            pool.add_poly("copper", [sb0, sb1, st0],
                          [(0, 0), (0.4, 0), (0.2, 0.2)], smooth=False)

    # Northern rooftop mechanical louver housing with copper cap tucked behind prow parapet
    north_deck_pt = FP["C"] + Vector((2.6, 8.2))
    T0, N0 = Vector((1.0, 0.0)), Vector((0.0, -1.0))
    pool.add_wall_box("bronze", north_deck_pt, T0, N0, -1.1, 1.1, -1.6, 1.6,
                      83.20, 85.15, uv_scale=0.22, faces="FBLRT")
    pool.add_wall_box("copper", north_deck_pt, T0, N0, -1.25, 1.25, -1.75, 1.75,
                      85.15, 85.45, uv_scale=0.22, faces="FBLRT")


# =============================================================================
# 5. HERO INSPECTION RENDER (SHOWS FULL 86.9M PROW + CORNICE + BOTH FACES!)
# =============================================================================

def render_hero_prow_shot(out_png: str, close_up_png: str = None):
    """
    Re-frame the inspection camera to the iconic Madison Square Park 3/4 prow hero angle
    so 100% of the Flatiron Building (Z=0 granite plinth through 2.0m semicircular prow
    and colossal +2.15m bracketed cornice & copper penthouse at Z=86.9m) is cleanly visible
    without top/bottom cropping!
    """
    scene = bpy.context.scene
    cam_obj = scene.camera
    if cam_obj is None:
        return

    # Compute exact bounding box center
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
    prow_c = FP["C"]

    # Iconic 23rd St & 5th Ave Madison Square Park prow hero view:
    # Fills ~86% of portrait frame cleanly from Z=0 granite plinth to Z=86.9m cornice & penthouse!
    cam_obj.data.lens = 38
    cam_obj.location = Vector((prow_c.x - 15.0, prow_c.y - 104.0, 39.0))
    target = Vector((prow_c.x + 5.2, prow_c.y + 18.0, 44.0))
    cam_obj.rotation_euler = (target - cam_obj.location).to_track_quat("-Z", "Y").to_euler()

    # Portrait 4:5 architectural hero framing so the 86.9m tower + colossal cornice fill the frame cleanly
    scene.render.resolution_x = 560
    scene.render.resolution_y = 700
    scene.render.filepath = out_png
    bpy.ops.render.render(write_still=True)

    # Optional close-up of the iconic prow colonnade + colossal bracketed cornice & copper penthouse
    if close_up_png:
        os.makedirs(os.path.dirname(close_up_png), exist_ok=True)
        cam_obj.data.lens = 42
        cam_obj.location = Vector((prow_c.x - 5.0, prow_c.y - 34.0, 73.5))
        target_top = Vector((prow_c.x + 2.0, prow_c.y + 5.0, 82.2))
        cam_obj.rotation_euler = (target_top - cam_obj.location).to_track_quat("-Z", "Y").to_euler()
        scene.render.resolution_x = 512
        scene.render.resolution_y = 512
        scene.render.filepath = close_up_png
        bpy.ops.render.render(write_still=True)


# =============================================================================
# 6. MAIN BUILD, EXPORT & VERIFICATION
# =============================================================================

def build_flatiron_building():
    clear_scene()

    # Film-Reference Baked PBR Materials (tex_size=256 for crisp tiling & ultra-lean GLB)
    materials = {
        "limestone": make_pbr_material(
            "Flatiron_Limestone_Base",
            pattern="limestone",
            base_rgb=(0.74, 0.68, 0.58),
            accent_rgb=(0.52, 0.47, 0.39),
            roughness=0.70,
            metallic=0.02,
            tex_size=256,
            uv_scale=1.0,
        ),
        "terracotta": make_pbr_material(
            "Flatiron_Terracotta_Shaft",
            pattern="limestone",
            base_rgb=(0.89, 0.83, 0.72),
            accent_rgb=(0.68, 0.61, 0.50),
            roughness=0.48,
            metallic=0.04,
            tex_size=256,
            uv_scale=1.0,
        ),
        "granite": make_pbr_material(
            "Flatiron_Granite_Plinth",
            pattern="concrete_deck",
            base_rgb=(0.35, 0.33, 0.31),
            accent_rgb=(0.22, 0.21, 0.20),
            roughness=0.64,
            metallic=0.05,
            tex_size=128,
            uv_scale=1.0,
        ),
        "glass": make_pbr_material(
            "Flatiron_BeauxArts_Glass",
            pattern="curtain_glass",
            base_rgb=(0.06, 0.11, 0.17),       # Rich deep dark reflective architectural glass!
            accent_rgb=(0.10, 0.12, 0.10),     # Crisp dark bronze mullions/frames
            roughness=0.09,
            metallic=0.32,
            emissive_rgb=(1.0, 0.74, 0.38),    # Subtle warm incandescent golden Manhattan interior glow
            emissive_strength=0.46,
            tex_size=256,
            uv_scale=1.0,
        ),
        "bronze": make_pbr_material(
            "Flatiron_Dark_Bronze",
            pattern="dark_steel",
            base_rgb=(0.12, 0.14, 0.11),
            accent_rgb=(0.20, 0.22, 0.18),
            roughness=0.36,
            metallic=0.78,
            tex_size=256,
            uv_scale=1.0,
        ),
        "copper": make_pbr_material(
            "Flatiron_Copper_Patina",
            pattern="copper_patina",
            base_rgb=(0.28, 0.56, 0.45),
            accent_rgb=(0.20, 0.32, 0.25),
            roughness=0.45,
            metallic=0.56,
            tex_size=128,
            uv_scale=1.0,
        ),
    }

    pool = MaterialMeshPool(materials)
    walls = get_straight_walls()

    build_base_zone(pool, walls)
    build_midshaft_zone(pool, walls)
    build_attic_colonnade_zone(pool, walls)
    build_cornice_and_penthouse_zone(pool, walls)

    objs = pool.finalize_objects()

    min_v = Vector((1e9, 1e9, 1e9))
    max_v = Vector((-1e9, -1e9, -1e9))
    total_verts = 0
    total_polys = 0
    for obj in objs:
        total_verts += len(obj.data.vertices)
        total_polys += len(obj.data.polygons)
        for corner in obj.bound_box:
            wc = obj.matrix_world @ Vector(corner)
            min_v.x = min(min_v.x, wc.x)
            min_v.y = min(min_v.y, wc.y)
            min_v.z = min(min_v.z, wc.z)
            max_v.x = max(max_v.x, wc.x)
            max_v.y = max(max_v.y, wc.y)
            max_v.z = max(max_v.z, wc.z)

    print(
        f"[FLATIRON STATS] Objects={len(objs)} Verts={total_verts} Polys={total_polys} "
        f"BBox X=[{min_v.x:.2f}, {max_v.x:.2f}] ({max_v.x - min_v.x:.2f}m) "
        f"Y=[{min_v.y:.2f}, {max_v.y:.2f}] ({max_v.y - min_v.y:.2f}m) "
        f"Z=[{min_v.z:.2f}, {max_v.z:.2f}] ({max_v.z - min_v.z:.2f}m)"
    )

    out_glb = r"C:\Users\roese\Documents\Modding\super-hero-new-york\public\assets\landmarks\flatiron_building.glb"
    out_png = r"C:\Users\roese\Documents\Modding\super-hero-new-york\blender_assets\renders\flatiron_building.png"
    scratch_closeup = r"C:\Users\roese\.t3\userdata\providers\antigravity\ac0a3dfd6dddb20962cecff6ee5fe65e19d3923be20e52c5ab52ff877f7e4c32\antigravity-acp\brain\919335c1-201a-49df-a03f-7a8263d885d3\scratch\flatiron_cornice_closeup.png"

    join_by_material_or_export(out_glb, render_png=out_png)
    # Re-render uncropped iconic Madison Square Park 3/4 prow hero shot + scratch cornice close-up
    render_hero_prow_shot(out_png, close_up_png=scratch_closeup)


if __name__ == "__main__":
    build_flatiron_building()
