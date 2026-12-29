"""
Film-Reference 1:1 30 Rockefeller Plaza / Comcast Building Builder (Blender 5.3)
Output GLB:  C:/Users/roese/Documents/Modding/super-hero-new-york/public/assets/landmarks/rockefeller_30.glb
Preview PNG: C:/Users/roese/Documents/Modding/super-hero-new-york/blender_assets/renders/rockefeller_30.png

Architectural Specifications (Real 1:1 meters, Blender Z-up, base Z=0.0, peak Z=259.10m):
- Orientation:
    +X = East (Rockefeller Plaza / Channel Gardens — True Recessed Grand Entrance Marquee)
    -X = West (Avenue of the Americas / 6th Ave — Secondary Bronze Entrance)
    +Y = North (50th Street — 92m Long Stepped Slab Facade)
    -Y = South (49th Street — 92m Long Stepped Slab Facade)
    +Z = Up (0.0m street plinth to 259.10m exact Top of the Rock crown peak)
- Massing:
    Symmetrical knife-edge Art Deco stepped slab (92.0m x 34.0m base tapering gracefully
    through 7 crisp setbacks to the 67th/69th/70th-floor Top of the Rock observation decks
    at Z=238..259.10m).
- Details:
    * Polished charcoal Deer-Island granite ground plinth & 19.6m grand street colonnade
    * True 2.6m-deep recessed East grand triple-portal entrance with 3-step limestone reveals,
      Lee Lawrie inspired gilded Art Deco "Wisdom" sunburst relief, 24-seg bronze revolving
      doors, pier-anchored suspension tie-rods, & stepped illuminated bronze marquee
    * Pale Indiana limestone vertical ribbed piers (via add_facade_mullion_fins) + corner
      pylons + proud central vertical spine & knife-edge prow projections
    * Recessed dark cast-aluminum spandrel bands & warm-glowing Manhattan office windows
    * 65th-floor Rainbow Room tall panoramic gallery bays
    * Iconic illuminated blue/white vertical Art Deco roof signage fin accents on all 4 crown faces
    * Multi-tier Top of the Rock open viewing decks (67th, 69th, 70th floors) with clear
      glass safety balustrades, brushed stainless stanchions/rails, staircases, & ocean-liner crown
"""

import math
import os
import sys
import bpy
import bmesh
import numpy as np
from mathutils import Vector, Matrix, Euler

sys.path.insert(0, r"C:\Users\roese\Documents\Modding\super-hero-new-york\blender_assets")
from _common import *  # noqa: F401,F403
from _common import _height_to_normal_rgba, _array_to_blender_image, _ensure_box_uv

OUT_GLB = r"C:\Users\roese\Documents\Modding\super-hero-new-york\public\assets\landmarks\rockefeller_30.glb"
RENDER_PNG = r"C:\Users\roese\Documents\Modding\super-hero-new-york\blender_assets\renders\rockefeller_30.png"

EXACT_HEIGHT = 259.10


class BmeshBatch:
    """Accumulates cleanly beveled & curved architectural geometry into a single world-space bmesh."""

    def __init__(self, name: str, mat, uv_scale: float = 0.065, smooth: bool = False):
        self.name = name
        self.mat = mat
        self.uv_scale = uv_scale
        self.smooth = smooth
        self.bm = bmesh.new()

    def add_box(self, size, center, bevel: float = 0.0, segs: int = 1, rot_euler=(0.0, 0.0, 0.0)):
        sx, sy, sz = float(size[0]), float(size[1]), float(size[2])
        if sx <= 1e-4 or sy <= 1e-4 or sz <= 1e-4:
            return
        tmp = bmesh.new()
        bmesh.ops.create_cube(tmp, size=1.0)
        bmesh.ops.scale(tmp, vec=Vector((sx, sy, sz)), verts=tmp.verts)
        if bevel > 0.0:
            b_off = min(bevel, min(sx, sy, sz) * 0.28)
            if b_off > 1e-4:
                bmesh.ops.bevel(
                    tmp,
                    geom=list(tmp.edges),
                    offset=b_off,
                    segments=max(1, segs),
                    profile=0.5,
                    affect="EDGES",
                    clamp_overlap=True,
                )
        rot_m = Euler(rot_euler, "XYZ").to_matrix().to_4x4()
        xf = Matrix.Translation(Vector(center)) @ rot_m
        self._merge_tmp(tmp, xf)

    def add_chamfered_slab(self, size, center, chamfer: float = 0.45):
        """Octagonal-cornered Art Deco slab (vertical corners cleanly chamfered at 45 deg)."""
        sx, sy, sz = float(size[0]), float(size[1]), float(size[2])
        cx, cy, cz = float(center[0]), float(center[1]), float(center[2])
        hx, hy, hz = sx * 0.5, sy * 0.5, sz * 0.5
        c = min(chamfer, hx * 0.45, hy * 0.45)
        pts = [
            (cx - hx + c, cy - hy),
            (cx + hx - c, cy - hy),
            (cx + hx, cy - hy + c),
            (cx + hx, cy + hy - c),
            (cx + hx - c, cy + hy),
            (cx - hx + c, cy + hy),
            (cx - hx, cy + hy - c),
            (cx - hx, cy - hy + c),
        ]
        tmp = bmesh.new()
        v_bot = [tmp.verts.new((px, py, cz - hz)) for px, py in pts]
        tmp.verts.ensure_lookup_table()
        f_bot = tmp.faces.new(v_bot)
        ret = bmesh.ops.extrude_face_region(tmp, geom=[f_bot])
        v_top = [g for g in ret["geom"] if isinstance(g, bmesh.types.BMVert)]
        bmesh.ops.translate(tmp, verts=v_top, vec=Vector((0.0, 0.0, sz)))
        bmesh.ops.recalc_face_normals(tmp, faces=tmp.faces)
        self._merge_tmp(tmp, Matrix.Identity(4))

    def add_cylinder(self, r1: float, r2: float, depth: float, center, segments: int = 24, rot_euler=(0.0, 0.0, 0.0)):
        if depth <= 1e-4 or (r1 <= 1e-4 and r2 <= 1e-4):
            return
        tmp = bmesh.new()
        bmesh.ops.create_cone(
            tmp,
            cap_ends=True,
            cap_tris=False,
            segments=max(24, segments),
            radius1=max(1e-4, r1),
            radius2=max(1e-4, r2),
            depth=depth,
        )
        rot_m = Euler(rot_euler, "XYZ").to_matrix().to_4x4()
        xf = Matrix.Translation(Vector(center)) @ rot_m
        self._merge_tmp(tmp, xf)

    def add_beam(self, p0, p1, radius: float, segments: int = 24):
        v0 = Vector(p0)
        v1 = Vector(p1)
        diff = v1 - v0
        length = diff.length
        if length < 1e-4:
            return
        mid = (v0 + v1) * 0.5
        quat = Vector((0, 0, 1)).rotation_difference(diff.normalized())
        tmp = bmesh.new()
        bmesh.ops.create_cone(
            tmp,
            cap_ends=True,
            cap_tris=False,
            segments=max(24, segments),
            radius1=radius,
            radius2=radius,
            depth=length,
        )
        xf = Matrix.Translation(mid) @ quat.to_matrix().to_4x4()
        self._merge_tmp(tmp, xf)

    def _merge_tmp(self, tmp, xf: Matrix):
        v_map = {}
        for v in tmp.verts:
            v_map[v.index] = self.bm.verts.new(xf @ v.co)
        self.bm.verts.ensure_lookup_table()
        for f in tmp.faces:
            try:
                self.bm.faces.new([v_map[v.index] for v in f.verts])
            except ValueError:
                pass
        tmp.free()

    def build(self):
        if len(self.bm.verts) == 0:
            self.bm.free()
            return None
        bmesh.ops.recalc_face_normals(self.bm, faces=self.bm.faces)
        me = bpy.data.meshes.new(self.name)
        self.bm.to_mesh(me)
        self.bm.free()
        obj = bpy.data.objects.new(self.name, me)
        bpy.context.collection.objects.link(obj)
        finalize_mesh(obj, self.mat, 0.0, 0, smooth=self.smooth, uv_scale=self.uv_scale)
        return obj


def make_clear_balustrade_glass(name: str, tex_size: int = 128):
    """
    Create a crystal-clear sky-tinted architectural laminated safety glass PBR material
    for the Top of the Rock viewing decks with baked alpha, subtle normal ripple, & crisp specular.
    """
    if name in bpy.data.materials:
        return bpy.data.materials[name]

    mat = bpy.data.materials.new(name)
    if mat.node_tree is None:
        mat.use_nodes = True
    if hasattr(mat, "surface_render_method"):
        mat.surface_render_method = "BLENDED"
    elif hasattr(mat, "blend_method"):
        mat.blend_method = "BLEND"

    nt = mat.node_tree
    nodes = nt.nodes
    links = nt.links
    nodes.clear()

    out = nodes.new("ShaderNodeOutputMaterial")
    out.location = (550, 0)
    bsdf = nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (220, 0)
    links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    bsdf.inputs["Metallic"].default_value = 0.14
    bsdf.inputs["Roughness"].default_value = 0.05
    if "IOR" in bsdf.inputs:
        bsdf.inputs["IOR"].default_value = 1.52

    S = tex_size
    yy, xx = np.mgrid[0:S, 0:S].astype(np.float32)
    u = xx / S
    v = yy / S

    seam = ((u < 0.04) | (u > 0.96) | (v > 0.94) | (v < 0.04)).astype(np.float32)
    grad = 0.84 + 0.16 * v
    alb = np.empty((S, S, 4), dtype=np.float32)
    alb[..., 0] = np.clip(0.62 * grad + 0.25 * seam, 0.0, 1.0)
    alb[..., 1] = np.clip(0.85 * grad + 0.14 * seam, 0.0, 1.0)
    alb[..., 2] = np.clip(0.98 * grad + 0.04 * seam, 0.0, 1.0)
    alb[..., 3] = np.clip(0.34 + 0.44 * seam, 0.0, 1.0)

    rgh = np.full((S, S, 4), 0.06, dtype=np.float32)
    rgh[..., :3] = np.clip(0.05 + 0.18 * seam, 0.02, 0.6)[..., None]
    rgh[..., 3] = 1.0

    height = 0.5 + 0.30 * seam + 0.03 * np.sin(u * 4.0 * math.pi)
    norm = _height_to_normal_rgba(height, strength=1.1)

    tex_coord = nodes.new("ShaderNodeTexCoord")
    tex_coord.location = (-560, 0)
    mapping = nodes.new("ShaderNodeMapping")
    mapping.location = (-380, 0)
    links.new(tex_coord.outputs["UV"], mapping.inputs["Vector"])

    alb_img = _array_to_blender_image(f"{name}_alb", alb, "sRGB")
    alb_tex = nodes.new("ShaderNodeTexImage")
    alb_tex.image = alb_img
    alb_tex.location = (-160, 220)
    links.new(mapping.outputs["Vector"], alb_tex.inputs["Vector"])
    links.new(alb_tex.outputs["Color"], bsdf.inputs["Base Color"])
    links.new(alb_tex.outputs["Alpha"], bsdf.inputs["Alpha"])

    rgh_img = _array_to_blender_image(f"{name}_rgh", rgh, "Non-Color")
    rgh_tex = nodes.new("ShaderNodeTexImage")
    rgh_tex.image = rgh_img
    rgh_tex.location = (-160, -20)
    links.new(mapping.outputs["Vector"], rgh_tex.inputs["Vector"])
    links.new(rgh_tex.outputs["Color"], bsdf.inputs["Roughness"])

    nrm_img = _array_to_blender_image(f"{name}_nrm", norm, "Non-Color")
    nrm_tex = nodes.new("ShaderNodeTexImage")
    nrm_tex.image = nrm_img
    nrm_tex.location = (-160, -260)
    links.new(mapping.outputs["Vector"], nrm_tex.inputs["Vector"])
    nrm_node = nodes.new("ShaderNodeNormalMap")
    nrm_node.location = (40, -240)
    nrm_node.inputs["Strength"].default_value = 0.45
    links.new(nrm_tex.outputs["Color"], nrm_node.inputs["Color"])
    links.new(nrm_node.outputs["Normal"], bsdf.inputs["Normal"])

    return mat


def create_materials():
    """Bake crisp PBR textures (tex_size=256 on all primary masonry/glass/deck surfaces, compact 128 on accents)."""
    mats = {}
    # 1. Pale Indiana Limestone (warm buff ashlar limestone with Art Deco fluting)
    mats["limestone"] = make_pbr_material(
        "rock_indiana_limestone",
        pattern="limestone",
        base_rgb=(0.82, 0.78, 0.71),
        accent_rgb=(0.56, 0.53, 0.47),
        roughness=0.60,
        metallic=0.02,
        tex_size=256,
        uv_scale=1.0,
    )
    # 2. Honed / Carved Bright Limestone Trim (cornices, copings, Art Deco reliefs)
    mats["limestone_trim"] = make_pbr_material(
        "rock_limestone_trim",
        pattern="limestone",
        base_rgb=(0.90, 0.87, 0.80),
        accent_rgb=(0.66, 0.62, 0.55),
        roughness=0.46,
        metallic=0.04,
        tex_size=128,
        uv_scale=1.5,
    )
    # 3. Polished Charcoal Deer-Island Granite (ground plinth & lobby piers)
    mats["granite"] = make_pbr_material(
        "rock_charcoal_granite",
        pattern="granite",
        base_rgb=(0.12, 0.13, 0.15),
        accent_rgb=(0.06, 0.06, 0.08),
        roughness=0.24,
        metallic=0.14,
        tex_size=256,
        uv_scale=1.2,
    )
    # 4. Recessed Office Curtain Glass with Warm Lit Manhattan Interiors
    mats["glass"] = make_pbr_material(
        "rock_office_glass",
        pattern="curtain_glass",
        base_rgb=(0.12, 0.18, 0.26),
        accent_rgb=(0.14, 0.16, 0.19),
        roughness=0.09,
        metallic=0.26,
        emissive_rgb=(1.00, 0.84, 0.52),
        emissive_strength=1.75,
        tex_size=256,
        uv_scale=1.0,
    )
    # 5. Dark Recessed Cast-Aluminum Spandrels & Structural Mullions
    mats["spandrel"] = make_pbr_material(
        "rock_cast_aluminum",
        pattern="dark_steel",
        base_rgb=(0.15, 0.17, 0.21),
        accent_rgb=(0.08, 0.10, 0.13),
        roughness=0.34,
        metallic=0.78,
        tex_size=128,
        uv_scale=1.4,
    )
    # 6. Art Deco Brushed Bronze & Gilded Entrance Accents
    mats["bronze"] = make_pbr_material(
        "rock_art_deco_bronze",
        pattern="gold_flame",
        base_rgb=(0.78, 0.60, 0.28),
        accent_rgb=(0.48, 0.34, 0.14),
        roughness=0.22,
        metallic=0.88,
        emissive_rgb=(1.0, 0.82, 0.44),
        emissive_strength=0.24,
        tex_size=128,
        uv_scale=1.4,
    )
    # 7. Setback & Top of the Rock Concrete/Limestone Terrace Deck
    mats["deck"] = make_pbr_material(
        "rock_terrace_deck",
        pattern="concrete_deck",
        base_rgb=(0.50, 0.49, 0.46),
        accent_rgb=(0.35, 0.34, 0.32),
        roughness=0.76,
        metallic=0.02,
        tex_size=128,
        uv_scale=1.2,
    )
    # 8. Clear Sky-Tinted Safety Glass Balustrades (Top of the Rock)
    mats["balustrade_glass"] = make_clear_balustrade_glass("rock_top_balustrade_glass", tex_size=128)
    # 9. Iconic Illuminated Royal Electric-Blue Art Deco Roof Signage Fins
    mats["sign_blue"] = make_pbr_material(
        "rock_sign_blue_glow",
        pattern="dark_steel",
        base_rgb=(0.06, 0.44, 1.00),
        accent_rgb=(0.03, 0.22, 0.72),
        roughness=0.16,
        metallic=0.18,
        emissive_rgb=(0.10, 0.56, 1.00),
        emissive_strength=5.4,
        tex_size=128,
        uv_scale=1.0,
    )
    # 10. Iconic Illuminated Crisp-White Art Deco Roof Fins & Marquee Soffit Lights
    mats["sign_white"] = make_pbr_material(
        "rock_sign_white_glow",
        pattern="gold_flame",
        base_rgb=(0.97, 0.99, 1.00),
        accent_rgb=(0.88, 0.92, 0.98),
        roughness=0.12,
        metallic=0.08,
        emissive_rgb=(0.96, 0.98, 1.00),
        emissive_strength=4.8,
        tex_size=128,
        uv_scale=1.0,
    )
    return mats


def add_balustrade_ring(
    b_stone: BmeshBatch,
    b_alum: BmeshBatch,
    b_glass: BmeshBatch,
    w: float,
    d: float,
    z_deck: float,
    knee_h: float = 0.85,
    glass_h: float = 1.95,
    post_spacing: float = 3.2,
    inset: float = 0.22,
):
    """Build Top of the Rock perimeter limestone curb, clear glass safety panels, stainless stanchions & top rail."""
    bw = w - 2.0 * inset
    bd = d - 2.0 * inset
    hx = bw * 0.5
    hy = bd * 0.5
    wall_t = 0.34

    if knee_h > 0.05:
        kz = z_deck + knee_h * 0.5
        b_stone.add_box((bw + wall_t, wall_t, knee_h), (0.0, hy, kz), bevel=0.0)
        b_stone.add_box((bw + wall_t, wall_t, knee_h), (0.0, -hy, kz), bevel=0.0)
        b_stone.add_box((wall_t, bd - wall_t, knee_h), (hx, 0.0, kz), bevel=0.0)
        b_stone.add_box((wall_t, bd - wall_t, knee_h), (-hx, 0.0, kz), bevel=0.0)

    z_g0 = z_deck + knee_h
    z_g1 = z_g0 + glass_h
    gz = 0.5 * (z_g0 + z_g1)
    gt = 0.07

    # Clear safety glass panels (North, South, East, West)
    b_glass.add_box((bw, gt, glass_h), (0.0, hy, gz), bevel=0.0)
    b_glass.add_box((bw, gt, glass_h), (0.0, -hy, gz), bevel=0.0)
    b_glass.add_box((gt, bd, glass_h), (hx, 0.0, gz), bevel=0.0)
    b_glass.add_box((gt, bd, glass_h), (-hx, 0.0, gz), bevel=0.0)

    # Brushed stainless base shoe & continuous top handrail
    for rz, rh, rw in (
        (z_g0 + 0.05, 0.10, 0.14),
        (z_g1 + 0.05, 0.11, 0.16),
    ):
        b_alum.add_box((bw + 0.16, rw, rh), (0.0, hy, rz), bevel=0.0)
        b_alum.add_box((bw + 0.16, rw, rh), (0.0, -hy, rz), bevel=0.0)
        b_alum.add_box((rw, bd + 0.16, rh), (hx, 0.0, rz), bevel=0.0)
        b_alum.add_box((rw, bd + 0.16, rh), (-hx, 0.0, rz), bevel=0.0)

    # Vertical stainless stanchion mullions
    nx = max(4, int(round(bw / post_spacing)))
    for i in range(nx + 1):
        px = -hx + (i / nx) * bw
        b_alum.add_box((0.09, 0.13, glass_h + 0.12), (px, hy, gz), bevel=0.0)
        b_alum.add_box((0.09, 0.13, glass_h + 0.12), (px, -hy, gz), bevel=0.0)

    ny = max(3, int(round(bd / post_spacing)))
    for j in range(1, ny):
        py = -hy + (j / ny) * bd
        b_alum.add_box((0.13, 0.09, glass_h + 0.12), (hx, py, gz), bevel=0.0)
        b_alum.add_box((0.13, 0.09, glass_h + 0.12), (-hx, py, gz), bevel=0.0)


def cull_occluded_tier_fins(fin_obj, spine_w: float, prow_d: float, has_prow: bool):
    """Remove hidden vertical fin prisms buried completely inside the proud spine or knife-edge prow."""
    bm = bmesh.new()
    bm.from_mesh(fin_obj.data)
    spine_hx = spine_w * 0.5 - 0.55
    prow_hy = prow_d * 0.5 - 0.55
    to_del = []
    for f in bm.faces:
        c = f.calc_center_median()
        if abs(c.x) < spine_hx and abs(c.y) > prow_hy:
            to_del.append(f)
        elif has_prow and abs(c.y) < prow_hy and abs(c.x) > spine_hx:
            to_del.append(f)
    if to_del:
        bmesh.ops.delete(bm, geom=to_del, context="FACES")
        bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context="VERTS")
        bm.to_mesh(fin_obj.data)
        fin_obj.data.update()
    bm.free()
    _ensure_box_uv(fin_obj, scale=0.065)


def build_tower_tiers(mats, b_stone, b_trim, b_glass, b_alum, b_deck, b_bronze, b_white):
    """
    Build the iconic symmetrical 7-setback knife-edge Art Deco stepped slab (Z=4.5 .. 238.0m):
    - Exact 92.0m x 34.0m base stepping briskly in X and sleekly in Y into a soaring slender blade
    - Tier 1 lower zone (Z=4.5..19.6m) is cleanly pulled back on East (+X) to X=+43.2m so the
      East grand entrance vestibule has a TRUE 2.8m-deep architectural recess!
    - Pale Indiana limestone vertical ribbed piers (add_facade_mullion_fins) cleanly framing
      wide dark recessed cast-aluminum spandrel channels & warm interior office windows
    - Proud central Art Deco vertical spine & East/West knife-edge prow (cleanly offset ahead of
      main tier piers with zero overlap!)
    """
    tiers = [
        # (name, z0, z1, width_x, depth_y, prow_ext_x, spine_w_x, spine_ext_y)
        ("T1_Base", 4.5, 36.0, 92.0, 34.0, 0.0, 34.0, 1.25),
        ("T2_SB1", 36.0, 66.0, 79.6, 30.2, 1.35, 31.0, 1.25),
        ("T3_SB2", 66.0, 98.0, 68.0, 27.4, 1.35, 27.5, 1.25),
        ("T4_SB3", 98.0, 134.0, 57.0, 24.8, 1.30, 24.0, 1.20),
        ("T5_SB4", 134.0, 172.0, 46.8, 22.4, 1.25, 20.5, 1.15),
        ("T6_SB5", 172.0, 208.0, 37.8, 20.2, 1.20, 17.5, 1.10),
        ("T7_SB6", 208.0, 238.0, 30.0, 18.2, 1.15, 14.8, 1.05),
    ]

    floor_h = 5.20  # Crisp Midtown horizontal spandrel rhythm (harmonized with curtain_glass baked mullions)

    for idx, (tname, z0, z1, w, d, prow_x, spine_w, spine_y) in enumerate(tiers):
        h = z1 - z0
        cz = 0.5 * (z0 + z1)
        fin_z0 = 19.6 if idx == 0 else z0
        fin_h = z1 - fin_z0
        fin_cz = 0.5 * (fin_z0 + z1)

        # 1. Recessed glazed office curtain-wall core (inset 0.62m behind outer limestone pier face)
        core_w = w - 1.24
        core_d = d - 1.24
        if idx == 0:
            # Lower Tier 1 (Z=4.5..19.6m): recessed on East (+X) to X=+43.2m for TRUE East entrance portal recess!
            low_w = 45.38 + 43.20  # -45.38 .. +43.20
            low_cx = 0.5 * (-45.38 + 43.20)
            b_glass.add_box((low_w, core_d, 15.10), (low_cx, 0.0, 12.05), bevel=0.0)
            # Upper Tier 1 (Z=19.6..36.0m): full 92m slab above the grand East portal lintel!
            b_glass.add_box((core_w, core_d, 16.10), (0.0, 0.0, 27.65), bevel=0.0)
        else:
            b_glass.add_box((core_w, core_d, h - 0.30), (0.0, 0.0, cz - 0.15), bevel=0.0)

        # 2. Proud central vertical Art Deco spine on North & South facades
        sp_glass_d = d + 2.0 * (spine_y - 0.58)
        b_glass.add_box((spine_w - 0.90, sp_glass_d, h - 0.30), (0.0, 0.0, cz - 0.15), bevel=0.0)
        for sx_s in (-1.0, 1.0):
            b_stone.add_box(
                (1.10, d + 2.0 * spine_y, fin_h),
                (sx_s * (spine_w * 0.5 - 0.45), 0.0, fin_cz),
                bevel=0.0,
            )

        # 3. Proud East & West knife-edge prow bay (Tiers 2..7)
        prow_d = min(d - 5.4, 10.6)
        if prow_x > 0.01:
            pr_glass_w = w + 2.0 * (prow_x - 0.58)
            b_glass.add_box((pr_glass_w, prow_d - 0.90, h - 0.30), (0.0, 0.0, cz - 0.15), bevel=0.0)
            for sy_s in (-1.0, 1.0):
                b_stone.add_box(
                    (w + 2.0 * prow_x, 1.10, h),
                    (0.0, sy_s * (prow_d * 0.5 - 0.45), cz),
                    bevel=0.0,
                )

        # 4. Recessed dark cast-aluminum horizontal spandrel bands at every floor level!
        spandrel_w = w - 0.68
        spandrel_d = d - 0.68
        z_cur = (21.6 if idx == 0 else z0 + 3.5)
        while z_cur < z1 - 1.6:
            is_rainbow_band = (idx == 6 and 230.6 <= z_cur <= 236.4)
            if not is_rainbow_band:
                b_alum.add_box((spandrel_w, spandrel_d, 1.10), (0.0, 0.0, z_cur), bevel=0.0)
                b_alum.add_box(
                    (spine_w - 0.42, d + 2.0 * (spine_y - 0.32), 1.10),
                    (0.0, 0.0, z_cur),
                    bevel=0.0,
                )
                if prow_x > 0.01:
                    b_alum.add_box(
                        (w + 2.0 * (prow_x - 0.32), prow_d - 0.42, 1.10),
                        (0.0, 0.0, z_cur),
                        bevel=0.0,
                    )
            z_cur += floor_h

        # 5. Pale Indiana limestone vertical ribbed piers via _common.add_facade_mullion_fins!
        fin_obj = add_facade_mullion_fins(
            prefix=f"rock_{tname}",
            center=(0.0, 0.0),
            width=w - 0.80,
            depth=d - 0.80,
            z0=fin_z0,
            z1=z1,
            fin_spacing=4.45,
            fin_w=0.78,
            fin_proj=1.15,
            mat=mats["limestone"],
        )
        cull_occluded_tier_fins(fin_obj, spine_w=spine_w, prow_d=prow_d, has_prow=(prow_x > 0.01))

        # Clean vertical limestone ribs on the proud central North/South spine (interior ribs)
        n_sp = max(4, int(round(spine_w / 4.45)))
        for s_i in range(1, n_sp):
            px = -spine_w * 0.5 + (s_i / n_sp) * spine_w
            for sy_s in (-1.0, 1.0):
                b_stone.add_box(
                    (0.72, 0.94, fin_h),
                    (px, sy_s * (d * 0.5 + spine_y - 0.36), fin_cz),
                    bevel=0.0,
                )

        # Clean vertical limestone ribs on the proud East/West knife-edge prow (interior ribs)
        if prow_x > 0.01:
            n_pr = max(3, int(round(prow_d / 3.80)))
            for p_j in range(1, n_pr):
                py = -prow_d * 0.5 + (p_j / n_pr) * prow_d
                for sx_s in (-1.0, 1.0):
                    b_stone.add_box(
                        (0.94, 0.70, h),
                        (sx_s * (w * 0.5 + prow_x - 0.36), py, cz),
                        bevel=0.0,
                    )

        # 6. Monumental Art Deco Corner Pylons & Stepped Merlon Caps (all 4 corners of every tier!)
        for sx_s in (-1.0, 1.0):
            for sy_s in (-1.0, 1.0):
                cx_p = sx_s * (w * 0.5 - 0.65)
                cy_p = sy_s * (d * 0.5 - 0.65)
                b_stone.add_box((1.80, 1.80, h), (cx_p, cy_p, cz), bevel=0.0)
                b_trim.add_box((2.00, 2.00, 2.15), (cx_p, cy_p, z1 + 1.05), bevel=0.0)

        # 7. Special 65th-Floor Rainbow Room Panoramic Gallery Band on Tier 7 (Z=230.0..237.2m)
        if idx == 6:
            for rz in (230.6, 236.9):
                b_bronze.add_box((w - 0.20, d - 0.20, 0.34), (0.0, 0.0, rz), bevel=0.0)
            b_trim.add_box((w + 0.24, d + 0.24, 0.72), (0.0, 0.0, 230.0), bevel=0.07, segs=1)

        # 8. Two-Step Carved Limestone Belt Cornice at top of Tier (Beveled Hero Silhouette!)
        b_trim.add_box((w + 0.46, d + 0.46, 0.54), (0.0, 0.0, z1 - 0.35), bevel=0.0)
        b_trim.add_box((w + 0.78, d + 0.78, 0.40), (0.0, 0.0, z1 + 0.08), bevel=0.07, segs=1)
        b_trim.add_box(
            (spine_w + 0.52, d + 2.0 * spine_y + 0.52, 0.52),
            (0.0, 0.0, z1 - 0.10),
            bevel=0.0,
        )
        if prow_x > 0.01:
            b_trim.add_box(
                (w + 2.0 * prow_x + 0.52, prow_d + 0.52, 0.52),
                (0.0, 0.0, z1 - 0.10),
                bevel=0.0,
            )

        # 9. Setback Roof Terrace Paver Deck
        b_deck.add_box((w - 0.48, d - 0.48, 0.36), (0.0, 0.0, z1 - 0.02), bevel=0.0)

        # 10. Solid Setback Parapet Wall + Honed Coping Cap (Tiers 1..6)
        if idx < 6:
            p_h = 1.45
            p_t = 0.72
            pz = z1 + p_h * 0.5 + 0.15
            hx, hy = w * 0.5 - p_t * 0.5, d * 0.5 - p_t * 0.5
            b_stone.add_box((w, p_t, p_h), (0.0, hy, pz), bevel=0.0)
            b_stone.add_box((w, p_t, p_h), (0.0, -hy, pz), bevel=0.0)
            b_stone.add_box((p_t, d - 2.0 * p_t, p_h), (hx, 0.0, pz), bevel=0.0)
            b_stone.add_box((p_t, d - 2.0 * p_t, p_h), (-hx, 0.0, pz), bevel=0.0)
            cz_cap = z1 + p_h + 0.28
            b_trim.add_box((w + 0.24, p_t + 0.22, 0.28), (0.0, hy, cz_cap), bevel=0.0)
            b_trim.add_box((w + 0.24, p_t + 0.22, 0.28), (0.0, -hy, cz_cap), bevel=0.0)
            b_trim.add_box((p_t + 0.22, d - 2.0 * p_t, 0.28), (hx, 0.0, cz_cap), bevel=0.0)
            b_trim.add_box((p_t + 0.22, d - 2.0 * p_t, 0.28), (-hx, 0.0, cz_cap), bevel=0.0)

            # Warm architectural setback uplight coves on East & West setback terraces
            if idx >= 1:
                next_w = tiers[idx + 1][3]
                terrace_x = 0.5 * (w * 0.5 + next_w * 0.5)
                for sx_s in (-1.0, 1.0):
                    b_white.add_box(
                        (0.32, min(d - 5.0, 14.0), 0.24),
                        (sx_s * terrace_x, 0.0, z1 + 0.30),
                        bevel=0.0,
                    )
                if idx <= 3:
                    for sx_s in (-1.0, 1.0):
                        b_alum.add_box(
                            (2.2, 3.6, 1.15),
                            (sx_s * (next_w * 0.5 + 2.6), 0.0, z1 + 0.72),
                            bevel=0.0,
                        )


def build_base_and_east_marquee(
    mats, b_granite, b_stone, b_trim, b_glass, b_alum, b_bronze, b_bronze_smooth, b_white, b_white_smooth
):
    """
    Build the Charcoal Granite Street Plinth (Z=0..4.5m) with a TRUE HOLLOW RECESSED EAST ENTRANCE
    CAVITY, Grand Street Arcade Colonnade (Z=0..19.6m), West Secondary Entrance (-X), and the
    Iconic Recessed Grand Entrance Marquee + Lee Lawrie "Wisdom" Sunburst Relief on the East Facade (+X)!
    """
    # 1. Dark Polished Charcoal Granite Base Plinth (Z=0.0 .. 4.5m, exact base Z=0.0!)
    main_plinth_w = 46.2 + 43.2  # X = -46.2 .. +43.2
    main_plinth_cx = 0.5 * (-46.2 + 43.2)
    b_granite.add_box((main_plinth_w, 34.4, 4.20), (main_plinth_cx, 0.0, 2.10), bevel=0.08, segs=1)
    b_granite.add_box((main_plinth_w + 0.4, 34.9, 0.42), (main_plinth_cx - 0.1, 0.0, 4.35), bevel=0.0)
    for sy_s in (-1.0, 1.0):
        b_granite.add_box((3.00, 6.80, 4.20), (44.70, sy_s * 13.80, 2.10), bevel=0.0)
        b_granite.add_box((3.25, 7.05, 0.42), (44.80, sy_s * 13.90, 4.35), bevel=0.0)

    b_trim.add_box((92.6, 34.6, 0.62), (0.0, 0.0, 19.60), bevel=0.07, segs=1)
    b_trim.add_box((34.6, 37.0, 0.62), (0.0, 0.0, 19.60), bevel=0.0)

    # 2. Street-Level Recessed Storefront & Lobby Colonnade on North (+Y) & South (-Y) Facades (Z=0..19.6m)
    bay_count_x = 16
    for i in range(bay_count_x + 1):
        px = -44.2 + (i / bay_count_x) * 88.4
        is_major = (i % 4 == 0)
        pw = 1.45 if is_major else 0.96
        for sy_s in (-1.0, 1.0):
            in_spine = abs(px) <= 17.5
            py_off = 18.05 if in_spine else 16.85
            b_granite.add_box((pw + 0.16, 1.35, 4.50), (px, sy_s * py_off, 2.25), bevel=0.0)
            b_stone.add_box((pw, 1.22, 15.10), (px, sy_s * (py_off - 0.05), 12.05), bevel=0.0)

    for sy_s in (-1.0, 1.0):
        b_glass.add_box((88.0, 0.35, 18.4), (-0.6, sy_s * 16.25, 9.60), bevel=0.0)
        b_glass.add_box((34.2, 0.35, 18.4), (0.0, sy_s * 17.45, 9.60), bevel=0.0)
        for tz in (0.65, 5.60, 11.20, 16.40):
            b_bronze.add_box((88.6, 0.48, 0.28), (-0.6, sy_s * 16.45, tz), bevel=0.0)
            b_bronze.add_box((34.8, 0.48, 0.28), (0.0, sy_s * 17.65, tz), bevel=0.0)

    # 3. West Facade (-X, Avenue of the Americas) Secondary Recessed Bronze Entrance & Colonnade
    b_glass.add_box((0.40, 29.6, 18.4), (-45.20, 0.0, 9.60), bevel=0.0)
    for j in range(9):
        py = -14.4 + j * 3.60
        b_granite.add_box((1.35, 1.00, 4.50), (-45.75, py, 2.25), bevel=0.0)
        b_stone.add_box((1.20, 0.92, 15.10), (-45.70, py, 12.05), bevel=0.0)
    b_bronze.add_box((2.80, 10.4, 0.90), (-47.30, 0.0, 5.65), bevel=0.0)
    b_white.add_box((2.30, 9.60, 0.14), (-47.30, 0.0, 5.16), bevel=0.0)

    # =========================================================================
    # 4. ICONIC RECESSED GRAND ENTRANCE MARQUEE ON THE EAST FACADE (+X)
    #    True 2.8m-deep recessed triple-portal vestibule facing Rockefeller Plaza!
    # =========================================================================
    x_face = 46.0
    x_rec = 43.35

    # 4a. Monumental 3-stepped recessed limestone entrance portal surround (Z=0..19.6m, Y=-12.2..+12.2m)
    for sy_s in (-1.0, 1.0):
        b_stone.add_box((2.80, 4.40, 15.20), (x_face - 1.00, sy_s * 14.5, 12.10), bevel=0.0)
        for dx, dy, dz in ((0.45, 11.4, 19.1), (1.15, 10.5, 18.2), (1.85, 9.7, 17.3)):
            b_granite.add_box((0.85, 0.96, 4.55), (x_face - dx, sy_s * dy, 2.275), bevel=0.0)
            b_trim.add_box((0.80, 0.90, dz - 4.55), (x_face - dx, sy_s * dy, 4.55 + (dz - 4.55) * 0.5), bevel=0.0)
            b_trim.add_box((0.86, dy * 2.0 + 0.95, 0.90), (x_face - dx, 0.0, dz), bevel=0.0)

    b_glass.add_box((0.35, 19.6, 17.0), (x_rec, 0.0, 8.80), bevel=0.0)
    for door_y in (-6.3, 0.0, 6.3):
        bay_w = 4.9 if abs(door_y) < 0.1 else 4.1
        b_white.add_box((0.18, bay_w, 4.05), (x_rec + 0.16, door_y, 2.75), bevel=0.0)

    # Polished granite entrance threshold & 3 grand steps (Z=0.0 .. 0.60m)
    b_granite.add_box((3.20, 19.6, 0.60), (x_face - 1.40, 0.0, 0.30), bevel=0.0)
    for st in range(3):
        b_granite.add_box(
            (4.8 - st * 0.55, 19.0 - st * 0.6, 0.20),
            (x_face + 1.5 - st * 0.25, 0.0, 0.10 + st * 0.20),
            bevel=0.0,
        )

    # 4b. Four monumental polished granite & fluted limestone piers separating the TRIPLE portals
    pier_ys = (-9.2, -3.4, 3.4, 9.2)
    for py in pier_ys:
        is_inner = abs(py) < 5.0
        pw_y = 1.45 if is_inner else 1.65
        b_granite.add_box((2.20, pw_y, 5.40), (x_face - 1.15, py, 2.70), bevel=0.0)
        b_trim.add_box((2.05, pw_y - 0.10, 12.2), (x_face - 1.20, py, 11.50), bevel=0.0)
        b_bronze.add_box((2.18, pw_y + 0.12, 0.45), (x_face - 1.15, py, 5.55), bevel=0.0)
        b_bronze.add_box((2.18, pw_y + 0.12, 0.55), (x_face - 1.15, py, 17.45), bevel=0.0)

    # 4c. Triple Recessed Bronze Revolving-Door Portals (silk-smooth 24-segment circular drums!)
    for door_y in (-6.3, 0.0, 6.3):
        is_center = abs(door_y) < 0.1
        drum_r = 1.42 if is_center else 1.18
        b_bronze_smooth.add_cylinder(drum_r, drum_r, 0.36, (x_rec + 1.15, door_y, 3.95), segments=24)
        b_bronze_smooth.add_cylinder(0.15, 0.15, 3.30, (x_rec + 1.15, door_y, 2.28), segments=24)
        for ang_deg in (28, 118):
            b_bronze.add_box(
                (drum_r * 1.90, 0.11, 3.05),
                (x_rec + 1.15, door_y, 2.25),
                bevel=0.0,
                rot_euler=(0.0, 0.0, math.radians(ang_deg)),
            )
        bay_w = 5.2 if is_center else 4.4
        b_bronze.add_box((0.46, bay_w, 0.44), (x_rec + 0.85, door_y, 4.85), bevel=0.0)
        b_bronze.add_box((0.36, bay_w, 0.28), (x_rec + 0.70, door_y, 8.15), bevel=0.0)

    # 4d. Lee Lawrie "Wisdom" Inspired Sculpted Art Deco Gilded Sunburst Relief & Glass Screen (Z=8.4..16.8m)
    b_trim.add_box((0.95, 5.40, 7.60), (x_rec + 0.65, 0.0, 12.60), bevel=0.07, segs=1)
    b_bronze.add_box((1.05, 4.65, 6.60), (x_rec + 0.75, 0.0, 12.60), bevel=0.0)
    b_bronze_smooth.add_cylinder(
        1.42,
        1.24,
        0.62,
        (x_rec + 1.32, 0.0, 12.25),
        segments=24,
        rot_euler=(0.0, math.radians(90.0), 0.0),
    )
    b_white_smooth.add_cylinder(
        0.74,
        0.74,
        0.70,
        (x_rec + 1.38, 0.0, 12.25),
        segments=24,
        rot_euler=(0.0, math.radians(90.0), 0.0),
    )
    # 7 crisp gilded Art Deco sunburst beams cleanly framed inside the sculpted bronze tablet!
    for ray_i in range(-3, 4):
        ang = math.radians(ray_i * 15.0)
        ray_len = 2.15 if (ray_i % 2 == 0) else 1.75
        ry = math.sin(ang) * (1.25 + ray_len * 0.40)
        rz = 12.25 + math.cos(ang) * (1.25 + ray_len * 0.40)
        b_bronze.add_box(
            (0.46, 0.20, ray_len),
            (x_rec + 1.44, ry, rz),
            bevel=0.0,
            rot_euler=(ang, 0.0, 0.0),
        )
    # Flanking side-portal Art Deco gilded medallions ("Sound" & "Light")
    for side_y in (-6.3, 6.3):
        b_trim.add_box((0.88, 3.80, 5.40), (x_rec + 0.62, side_y, 12.20), bevel=0.0)
        b_bronze_smooth.add_cylinder(
            1.15,
            0.98,
            0.55,
            (x_rec + 1.18, side_y, 12.20),
            segments=24,
            rot_euler=(0.0, math.radians(90.0), 0.0),
        )

    # 4e. Grand Projecting Stepped Art Deco Bronze & Illuminated Entrance Marquee Canopy (Hero Bevels!)
    mx_center = x_face + 2.05
    b_bronze.add_box((4.40, 19.60, 0.88), (mx_center, 0.0, 6.05), bevel=0.08, segs=1)
    b_bronze.add_box((4.65, 19.90, 0.24), (mx_center + 0.08, 0.0, 5.60), bevel=0.0)
    b_bronze.add_box((4.65, 19.90, 0.24), (mx_center + 0.08, 0.0, 6.50), bevel=0.0)
    b_bronze.add_box((3.70, 15.80, 0.54), (mx_center - 0.30, 0.0, 6.84), bevel=0.06, segs=1)
    b_bronze.add_box((2.90, 10.80, 0.42), (mx_center - 0.65, 0.0, 7.26), bevel=0.06, segs=1)
    for fz in (5.88, 6.05, 6.22):
        b_alum.add_box((4.52, 19.72, 0.06), (mx_center + 0.02, 0.0, fz), bevel=0.0)
    b_bronze.add_box((0.46, 5.60, 1.65), (x_face + 4.35, 0.0, 6.40), bevel=0.06, segs=1)
    b_white.add_box((0.28, 4.60, 1.08), (x_face + 4.50, 0.0, 6.40), bevel=0.0)
    for coff_y in (-6.3, 0.0, 6.3):
        b_white.add_box((3.30, 4.40, 0.16), (mx_center, coff_y, 5.56), bevel=0.0)
    # Four smooth 24-seg brushed-bronze suspension tie-rods anchored squarely into the 4 limestone piers!
    for rod_y in pier_ys:
        b_bronze_smooth.add_beam(
            (x_face + 3.65, rod_y, 6.55),
            (x_face - 0.18, rod_y, 10.60),
            radius=0.095,
            segments=24,
        )
        b_bronze.add_box((0.36, 0.72, 0.96), (x_face - 0.12, rod_y, 10.60), bevel=0.0)


def build_top_of_the_rock_and_crown(
    mats, b_stone, b_trim, b_glass, b_alum, b_alum_smooth, b_deck, b_bronze, b_bal_glass, b_blue, b_white
):
    """
    Build the iconic Multi-Tier Top of the Rock Observation Decks (67th, 69th, 70th Floors,
    Z = 238.0 .. 259.10 m) with clear glass safety balustrades, stainless rails, ocean-liner
    crown decks, clean sloped staircases, & sleek illuminated blue/white Art Deco roof signage fins!
    """
    # =========================================================================
    # 1. 67th-FLOOR OUTER VIEWING TERRACE (Z=238.0m on top of Tier 7 30.0m x 18.2m)
    # =========================================================================
    add_balustrade_ring(
        b_stone=b_stone,
        b_alum=b_alum,
        b_glass=b_bal_glass,
        w=30.0,
        d=18.2,
        z_deck=238.0,
        knee_h=0.90,
        glass_h=2.25,
        post_spacing=3.80,
        inset=0.25,
    )
    for sx_s in (-1.0, 1.0):
        b_trim.add_box((0.70, 9.0, 0.55), (sx_s * 13.0, 0.0, 238.30), bevel=0.0)

    # =========================================================================
    # 2. SETBACK 7 -> 67th–68th FLOOR CROWN OBSERVATION PAVILION (Z=238.0..250.0m)
    #    Footprint: 22.6m (X) x 15.6m (Y)
    # =========================================================================
    cw, cd = 22.6, 15.6
    z_c0, z_c1 = 238.0, 250.0

    b_glass.add_box((cw - 0.90, cd - 0.90, 6.00), (0.0, 0.0, 241.00), bevel=0.0)
    b_stone.add_box((cw - 0.60, cd - 0.60, 6.00), (0.0, 0.0, 247.00), bevel=0.0)
    for lx_s in (-1.0, 1.0):
        b_alum.add_box((0.28, cd - 4.2, 3.40), (lx_s * (cw * 0.5 - 0.24), 0.0, 247.00), bevel=0.0)
    for ly_s in (-1.0, 1.0):
        b_alum.add_box((cw - 4.8, 0.28, 3.40), (0.0, ly_s * (cd * 0.5 - 0.24), 247.00), bevel=0.0)

    crown_fins = add_facade_mullion_fins(
        prefix="rock_T8_Crown",
        center=(0.0, 0.0),
        width=cw - 0.64,
        depth=cd - 0.64,
        z0=z_c0,
        z1=z_c1,
        fin_spacing=2.85,
        fin_w=0.60,
        fin_proj=0.95,
        mat=mats["limestone"],
    )
    _ensure_box_uv(crown_fins, scale=0.065)

    for sx_s in (-1.0, 1.0):
        for sy_s in (-1.0, 1.0):
            b_stone.add_box(
                (1.60, 1.60, 12.0),
                (sx_s * (cw * 0.5 - 0.55), sy_s * (cd * 0.5 - 0.55), 244.0),
                bevel=0.0,
            )
            b_trim.add_box(
                (1.75, 1.75, 1.85),
                (sx_s * (cw * 0.5 - 0.55), sy_s * (cd * 0.5 - 0.55), 250.90),
                bevel=0.0,
            )
    b_trim.add_box((cw + 0.48, cd + 0.48, 0.52), (0.0, 0.0, 249.68), bevel=0.0)
    b_trim.add_box((cw + 0.78, cd + 0.78, 0.38), (0.0, 0.0, 250.08), bevel=0.07, segs=1)

    # =========================================================================
    # 3. 69th-FLOOR OPEN-AIR VIEWING DECK (Z=250.0 .. 254.6 m)
    # =========================================================================
    b_deck.add_box((cw - 0.40, cd - 0.40, 0.34), (0.0, 0.0, 249.98), bevel=0.0)
    add_balustrade_ring(
        b_stone=b_stone,
        b_alum=b_alum,
        b_glass=b_bal_glass,
        w=cw,
        d=cd,
        z_deck=250.0,
        knee_h=0.85,
        glass_h=2.10,
        post_spacing=3.60,
        inset=0.22,
    )

    # 69th-Floor Ocean-Liner Chamfered Limestone Stair/Atrium Core (16.6m x 10.6m, Z=250.0..254.6m)
    b_stone.add_chamfered_slab((16.6, 10.6, 4.60), (0.0, 0.0, 252.30), chamfer=1.05)
    for sx_s in (-1.0, 1.0):
        b_glass.add_box((0.40, 5.8, 3.40), (sx_s * 8.25, 0.0, 251.90), bevel=0.0)
        b_bronze.add_box((0.52, 6.2, 0.24), (sx_s * 8.30, 0.0, 253.65), bevel=0.0)
    b_trim.add_chamfered_slab((17.1, 11.1, 0.42), (0.0, 0.0, 254.62), chamfer=1.10)

    # Clean sloped architectural limestone staircases with bronze handrails tucked snugly along 69th core!
    for sy_s in (-1.0, 1.0):
        # Solid sloped limestone stringer ramp (no floating sawtooth overhang!)
        b_trim.add_box(
            (6.4, 1.35, 0.55),
            (0.0, sy_s * 5.75, 252.20),
            bevel=0.0,
            rot_euler=(0.0, math.radians(-35.5), 0.0),
        )
        # Sleek brushed-bronze outer handrail parallel to stair slope
        b_bronze.add_box(
            (6.5, 0.10, 0.10),
            (0.0, sy_s * 6.38, 253.25),
            bevel=0.0,
            rot_euler=(0.0, math.radians(-35.5), 0.0),
        )
        # Landing block at base of stairs
        b_trim.add_box((1.3, 1.35, 0.35), (-3.1, sy_s * 5.75, 250.20), bevel=0.0)

    # =========================================================================
    # 4. 70th-FLOOR TOP-MOST OPEN-AIR "SKY DECK" (Z=254.6 .. 259.10 m EXACT!)
    # =========================================================================
    b_deck.add_chamfered_slab((16.4, 10.4, 0.30), (0.0, 0.0, 254.65), chamfer=1.02)
    b_trim.add_chamfered_slab((13.8, 8.2, 0.42), (0.0, 0.0, 255.02), chamfer=0.90)
    b_deck.add_chamfered_slab((13.2, 7.6, 0.16), (0.0, 0.0, 255.26), chamfer=0.86)

    # Clear frameless safety glass balustrade ringing the iconic 70th-floor Sky Deck!
    add_balustrade_ring(
        b_stone=b_trim,
        b_alum=b_alum,
        b_glass=b_bal_glass,
        w=13.6,
        d=7.8,
        z_deck=255.25,
        knee_h=0.22,
        glass_h=1.55,
        post_spacing=3.40,
        inset=0.22,
    )
    add_balustrade_ring(
        b_stone=b_stone,
        b_alum=b_alum,
        b_glass=b_bal_glass,
        w=16.4,
        d=10.4,
        z_deck=254.75,
        knee_h=0.45,
        glass_h=1.30,
        post_spacing=3.60,
        inset=0.20,
    )

    # Central Art Deco 70th-Floor Crown Penthouse Lantern & Elevator Core (Z=255.2..258.55m)
    b_stone.add_chamfered_slab((6.2, 3.6, 2.75), (0.0, 0.0, 256.60), chamfer=0.48)
    for px in (-2.0, 0.0, 2.0):
        for sy_s in (-1.0, 1.0):
            b_trim.add_box((0.36, 0.24, 2.75), (px, sy_s * 1.82, 256.60), bevel=0.0)
    b_white.add_box((5.4, 3.0, 0.65), (0.0, 0.0, 257.95), bevel=0.0)
    b_trim.add_chamfered_slab((6.6, 4.0, 0.36), (0.0, 0.0, 258.38), chamfer=0.50)
    b_trim.add_chamfered_slab((5.2, 2.8, 0.34), (0.0, 0.0, 258.68), chamfer=0.40)
    b_bronze.add_box((3.50, 1.35, 0.25), (0.0, 0.0, EXACT_HEIGHT - 0.125), bevel=0.05, segs=1)
    for sx_s in (-1.0, 1.0):
        b_alum_smooth.add_cylinder(0.14, 0.06, 0.55, (sx_s * 2.15, 0.0, EXACT_HEIGHT - 0.275), segments=24)

    # =========================================================================
    # 5. ICONIC ILLUMINATED BLUE & WHITE VERTICAL ART DECO ROOF SIGNAGE FIN ACCENTS
    #    Sleek sculpted luminous Art Deco organ-pipe fins on all 4 crown faces!
    # =========================================================================

    # 5a. NORTH (+Y) & SOUTH (-Y) CROWN SIGNAGE FIN ARRAYS (Z=240.0..253.6m)
    num_ns_fins = 11
    fin_span_x = 16.4
    for sy_s in (-1.0, 1.0):
        y_mount = sy_s * (cd * 0.5 + 0.52)
        # Recessed dark cast-aluminum mounting rails tucked cleanly BEHIND the fins
        b_alum.add_box((fin_span_x + 1.0, 0.44, 0.38), (0.0, sy_s * (cd * 0.5 + 0.16), 243.0), bevel=0.0)
        b_alum.add_box((fin_span_x + 1.0, 0.44, 0.38), (0.0, sy_s * (cd * 0.5 + 0.16), 248.5), bevel=0.0)

        for fi in range(num_ns_fins):
            u = fi - (num_ns_fins - 1) * 0.5
            px = (u / ((num_ns_fins - 1) * 0.5)) * (fin_span_x * 0.5)
            dist_norm = abs(u) / ((num_ns_fins - 1) * 0.5)
            fin_z0 = 240.2 + dist_norm * 1.4
            fin_z1 = 253.6 - dist_norm * 4.2
            fh = fin_z1 - fin_z0
            fcz = 0.5 * (fin_z0 + fin_z1)

            # Dark architectural fin spine backing
            b_alum.add_box((0.42, 0.58, fh + 0.30), (px, y_mount - sy_s * 0.16, fcz), bevel=0.0)
            # Crisp alternating illuminated royal-blue & luminous-white Art Deco fin blade
            is_blue = (int(round(abs(u))) % 2 == 0)
            target_glow = b_blue if is_blue else b_white
            target_glow.add_box((0.28, 0.42, fh), (px, y_mount + sy_s * 0.16, fcz), bevel=0.0)

        # Subtle luminous blue horizon light-cove tucked cleanly behind the upper fin rail
        b_blue.add_box((fin_span_x + 0.2, 0.18, 0.28), (0.0, y_mount - sy_s * 0.22, 249.60), bevel=0.0)

    # 5b. EAST (+X) & WEST (-X) KNIFE-EDGE CROWN VERTICAL SIGNAGE FIN CLUSTER (Z=239.2..254.2m)
    ew_fin_specs = [
        (0.0, 239.4, 254.2, 0.36, False),   # Tall central crisp-white knife-edge blade
        (-1.60, 240.2, 252.8, 0.32, True),  # Inner luminous royal-blue blade
        (1.60, 240.2, 252.8, 0.32, True),
        (-3.15, 241.0, 251.2, 0.28, False), # Outer crisp-white Art Deco accent blade
        (3.15, 241.0, 251.2, 0.28, False),
        (-4.60, 241.8, 249.5, 0.26, True),  # Outermost royal-blue shoulder blade
        (4.60, 241.8, 249.5, 0.26, True),
    ]
    for sx_s in (-1.0, 1.0):
        x_mount = sx_s * (cw * 0.5 + 0.54)
        b_alum.add_box((0.46, 10.2, 0.38), (sx_s * (cw * 0.5 + 0.16), 0.0, 243.4), bevel=0.0)
        b_alum.add_box((0.46, 10.2, 0.38), (sx_s * (cw * 0.5 + 0.16), 0.0, 248.6), bevel=0.0)
        for fy, fz0, fz1, fw, is_blue in ew_fin_specs:
            fh = fz1 - fz0
            fcz = 0.5 * (fz0 + fz1)
            b_alum.add_box((0.60, fw + 0.16, fh + 0.30), (x_mount - sx_s * 0.16, fy, fcz), bevel=0.0)
            target_glow = b_blue if is_blue else b_white
            target_glow.add_box((0.44, fw, fh), (x_mount + sx_s * 0.20, fy, fcz), bevel=0.0)

    # 5c. Upper-Crown Vertical Corner Skyline Accent Blades (Tier 7 & Crown Corners, Z=209.5..249.6m)
    for sx_s in (-1.0, 1.0):
        for sy_s in (-1.0, 1.0):
            b_blue.add_box(
                (0.28, 0.28, 27.2),
                (sx_s * 15.02, sy_s * 9.12, 223.8),
                bevel=0.0,
            )
            b_white.add_box(
                (0.26, 0.26, 11.4),
                (sx_s * (cw * 0.5 + 0.20), sy_s * (cd * 0.5 + 0.20), 243.8),
                bevel=0.0,
            )


def render_hero_inspection_views(full_png: str):
    """
    Render a crisp full-height architectural 3/4 twilight/golden-hour inspection portrait into
    full_png (showing 100% of 30 Rock from the East Grand Entrance Marquee at Z=0 up through
    all 7 knife-edge setbacks to the Top of the Rock glass balustrades & glowing blue/white roof fins!).
    """
    scene = bpy.context.scene

    world = scene.world
    if world and world.node_tree:
        bg = world.node_tree.nodes.get("Background")
        if bg:
            bg.inputs[0].default_value = (0.09, 0.14, 0.24, 1.0)
            bg.inputs[1].default_value = 0.85

    for obj in list(scene.objects):
        if obj.type in ("LIGHT", "CAMERA"):
            bpy.data.objects.remove(obj, do_unlink=True)

    sun_data = bpy.data.lights.new("HeroSun", type="SUN")
    sun_data.energy = 3.8
    sun_data.color = (1.0, 0.86, 0.68)
    sun_obj = bpy.data.objects.new("HeroSun", sun_data)
    sun_obj.rotation_euler = (math.radians(54), math.radians(14), math.radians(34))
    scene.collection.objects.link(sun_obj)

    fill_data = bpy.data.lights.new("HeroFill", type="SUN")
    fill_data.energy = 1.25
    fill_data.color = (0.55, 0.74, 1.0)
    fill_obj = bpy.data.objects.new("HeroFill", fill_data)
    fill_obj.rotation_euler = (math.radians(62), math.radians(-12), math.radians(-140))
    scene.collection.objects.link(fill_obj)

    cam_data = bpy.data.cameras.new("HeroCam")
    cam_data.lens = 36
    cam_data.clip_start = 0.2
    cam_data.clip_end = 4000.0
    cam_obj = bpy.data.objects.new("HeroCam", cam_data)
    scene.collection.objects.link(cam_obj)
    scene.camera = cam_obj

    for eng in ("BLENDER_EEVEE_NEXT", "BLENDER_EEVEE", "CYCLES"):
        try:
            scene.render.engine = eng
            break
        except Exception:
            pass
    if scene.render.engine == "CYCLES":
        scene.cycles.samples = 16
        scene.cycles.use_denoising = False

    def _shoot(cam_loc, target_loc, out_path, res_x, res_y, lens=36):
        cam_data.lens = lens
        cam_obj.location = Vector(cam_loc)
        direction = Vector(target_loc) - cam_obj.location
        cam_obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
        scene.render.resolution_x = res_x
        scene.render.resolution_y = res_y
        scene.render.filepath = out_path
        scene.render.image_settings.file_format = "PNG"
        os.makedirs(os.path.dirname(out_path), exist_ok=True)
        bpy.ops.render.render(write_still=True)

    # Full-tower architectural 3/4 hero portrait (uncropped from East marquee to 259.1m crown!)
    _shoot(
        cam_loc=(225.0, -250.0, 140.0),
        target_loc=(0.0, 0.0, 128.0),
        out_path=full_png,
        res_x=640,
        res_y=860,
        lens=36,
    )

    # Optional diagnostic close-ups ONLY when ROCK_DIAG_DIR env var is set (never pollutes repo!)
    diag_dir = os.environ.get("ROCK_DIAG_DIR", "").strip()
    if diag_dir:
        _shoot(
            cam_loc=(44.0, -48.0, 266.0),
            target_loc=(0.0, 0.0, 248.5),
            out_path=os.path.join(diag_dir, "closeup_crown.png"),
            res_x=640,
            res_y=480,
            lens=42,
        )
        _shoot(
            cam_loc=(76.0, -20.0, 11.5),
            target_loc=(45.0, 0.0, 8.8),
            out_path=os.path.join(diag_dir, "closeup_entrance.png"),
            res_x=640,
            res_y=480,
            lens=38,
        )


def verify_bounds_and_stats():
    """Verify exact Z=0.0 ground base, exact 259.10m peak height, and print mesh stats."""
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
        f"[BOUNDS] X=[{min_v.x:.2f}, {max_v.x:.2f}] ({max_v.x - min_v.x:.2f}m), "
        f"Y=[{min_v.y:.2f}, {max_v.y:.2f}] ({max_v.y - min_v.y:.2f}m), "
        f"Z=[{min_v.z:.3f}, {max_v.z:.3f}] (Height={max_v.z - min_v.z:.3f}m)"
    )
    print(f"[STATS] Meshes={mesh_count}, Vertices={total_verts}, Triangles={total_tris}")

    if abs(min_v.z) > 0.02:
        raise RuntimeError(f"Base Z mismatch: expected 0.0m, got {min_v.z:.4f}m")
    if abs(max_v.z - EXACT_HEIGHT) > 0.05:
        raise RuntimeError(f"Height mismatch: expected {EXACT_HEIGHT:.2f}m, got {max_v.z:.4f}m")


def main():
    clear_scene()
    mats = create_materials()

    b_stone = BmeshBatch("rock_limestone_body", mats["limestone"], uv_scale=0.065, smooth=False)
    b_trim = BmeshBatch("rock_limestone_trim", mats["limestone_trim"], uv_scale=0.085, smooth=False)
    b_granite = BmeshBatch("rock_granite_plinth", mats["granite"], uv_scale=0.10, smooth=False)
    b_glass = BmeshBatch("rock_curtain_windows", mats["glass"], uv_scale=0.036, smooth=False)
    b_alum = BmeshBatch("rock_spandrel_aluminum", mats["spandrel"], uv_scale=0.12, smooth=False)
    b_alum_smooth = BmeshBatch("rock_alum_curved", mats["spandrel"], uv_scale=0.12, smooth=True)
    b_bronze = BmeshBatch("rock_bronze_accents", mats["bronze"], uv_scale=0.18, smooth=False)
    b_bronze_smooth = BmeshBatch("rock_bronze_curved", mats["bronze"], uv_scale=0.18, smooth=True)
    b_deck = BmeshBatch("rock_terrace_decks", mats["deck"], uv_scale=0.08, smooth=False)
    b_bal_glass = BmeshBatch("rock_balustrade_glass", mats["balustrade_glass"], uv_scale=0.42, smooth=False)
    b_blue = BmeshBatch("rock_crown_fins_blue", mats["sign_blue"], uv_scale=0.14, smooth=False)
    b_white = BmeshBatch("rock_crown_fins_white", mats["sign_white"], uv_scale=0.14, smooth=False)
    b_white_smooth = BmeshBatch("rock_white_curved", mats["sign_white"], uv_scale=0.14, smooth=True)

    # 1. Build 7-setback knife-edge stepped slab (Z=4.5 .. 238.0m)
    build_tower_tiers(mats, b_stone, b_trim, b_glass, b_alum, b_deck, b_bronze, b_white)

    # 2. Build charcoal granite street plinth, street colonnades, & recessed East grand entrance marquee (Z=0.0 .. 19.6m)
    build_base_and_east_marquee(
        mats, b_granite, b_stone, b_trim, b_glass, b_alum, b_bronze, b_bronze_smooth, b_white, b_white_smooth
    )

    # 3. Build Top of the Rock multi-tier open viewing decks & illuminated blue/white roof fins (Z=238.0 .. 259.10m)
    build_top_of_the_rock_and_crown(
        mats, b_stone, b_trim, b_glass, b_alum, b_alum_smooth, b_deck, b_bronze, b_bal_glass, b_blue, b_white
    )

    for batch in (
        b_stone,
        b_trim,
        b_granite,
        b_glass,
        b_alum,
        b_alum_smooth,
        b_bronze,
        b_bronze_smooth,
        b_deck,
        b_bal_glass,
        b_blue,
        b_white,
        b_white_smooth,
    ):
        batch.build()

    verify_bounds_and_stats()
    join_by_material_or_export(OUT_GLB, render_png=RENDER_PNG)
    # Upgrade RENDER_PNG to full-tower architectural 3/4 portrait (uncropped marquee-to-crown!)
    render_hero_inspection_views(RENDER_PNG)


if __name__ == "__main__":
    main()
