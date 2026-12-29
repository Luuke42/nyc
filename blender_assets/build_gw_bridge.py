"""
Film-Reference 1:1 George Washington Bridge (Othmar Ammann & Cass Gilbert, 1931 / Lower Deck 1962)
Super Hero New York — Blender 5.3 AAA Asset Builder

Dimensions (Blender Z-up, 1 unit = 1.000 meter):
  - Total Span (X, NJ West to Manhattan East): 1,300.0 m  (-650.0 to +650.0)
  - Twin Exposed Structural-Steel Towers:      X = -440.0 m & X = +440.0 m (Main Span = 880.0 m)
  - Side Suspended Backstay Spans:             210.0 m each (authentic ~29 deg backstay sweep)
  - Highway Double-Deck Width (Y):             36.0 m  (-18.0 to +18.0)
  - Tower Footprint Base Width (Y):            50.0 m  (-25.0 to +25.0), tapering to 42.6 m at crown
  - Double-Deck Elevations (Z):
      * Lower Deck ("Martha Washington" 6-lane): Z = 55.6 m (truss soffit Z = 54.4 m)
      * Upper Deck (8-lane + twin walkways):     Z = 64.0 m (parapets Z = 66.0 m)
  - Tower Height (Z):                          184.00 m exact (pinnacle FAA aviation beacons)

Architectural Highlights:
  - TWO colossal 184.0m exposed structural-steel twin towers (authentic 16-column steel skeleton
    per tower with battered stepped Art Deco leg silhouettes, 9 stacked tiers of criss-cross
    X-braced steel lattice bays, riveted dark-steel diamond gusset hubs, 24-segment beveled arched
    roadway portals + lower deck support arches + crown gallery arches, 3 tiers of twin-X filigree
    transverse upper portal bracing, cantilevered service catwalks, 4 cast-steel grooved cable
    saddle housings per tower, and twin FAA red aviation obstruction beacon masts at Z = 184.00m).
  - FOUR massive 0.92m-diameter galvanized steel catenary suspension cables arranged in two iconic
    GWB close pairs (Y = +/-15.4m and +/-17.8m) built via `_common.add_catenary_cable` (24-segment
    smooth cross-section + helical wire-strand PBR normal maps), complete with bolted cast-steel
    cable clamp bands, maintenance hand-rope catwalk stanchions, and the iconic luminous GWB
    "Necklace of Lights" tracing all four sweeping catenaries.
  - Dense vertical steel suspender cables dropping cleanly from every cast-steel cable band to the
    double-deck stiffening truss top chords.
  - Full 1,300m double-deck grey steel Warren stiffening truss highway (upper 8-lane & lower 6-lane
    weathered NYC asphalt decks with crisp baked lane stripes, concrete Jersey medians, twin-arm
    cobra-head LED highway lamps, lower-deck soffit tunnel lighting, outer pedestrian walkways with
    structural steel parapet railings, floorbeams, and underside lateral wind-bracing X-truss).
  - Monumental stepped ashlar granite waterline tower piers with 24-segment rounded cutwater prows
    and colossal Art Deco / Beaux-Arts granite-concrete shore cable anchorage monoliths at X = +/-650m.
"""

import math
import os
import sys

sys.path.insert(0, r"C:\Users\roese\Documents\Modding\super-hero-new-york\blender_assets")

import bpy
import bmesh
import numpy as np
from mathutils import Vector, Matrix
from _common import (
    clear_scene,
    make_pbr_material,
    finalize_mesh,
    add_catenary_cable,
    join_by_material_or_export,
    _array_to_blender_image,
    _height_to_normal_rgba,
)


# ---------------------------------------------------------------------------
# Exact 1:1 Architectural Constants (meters, Blender Z-up)
# ---------------------------------------------------------------------------
HALF_SPAN_X = 650.0          # Bridge spans X in [-650.0, +650.0] (1,300.0 m)
TOWER_X = 440.0              # Twin 184m steel towers at X = -440m & +440m (880m main span)
ANCHOR_FACE_X = 626.0        # Inner face of shore anchorage monoliths (X = +/-626m .. +/-650m)
ANCHOR_CABLE_X = 638.0       # Where 4 main cables anchor inside granite splay houses

DECK_WIDTH = 36.0            # Y in [-18.0, +18.0]
TRUSS_OUTER_Y = 17.8         # Outer Warren stiffening truss plane (directly under outer cables)
TRUSS_INNER_Y = 15.4         # Inner longitudinal stringer / inner cable plane
UPPER_ROAD_HALF_W = 14.5     # 8-lane upper roadway (29.0m curb-to-curb)
LOWER_ROAD_HALF_W = 13.0     # 6-lane lower express roadway (26.0m curb-to-curb)

Z_TRUSS_BOT = 54.4           # Bottom chord soffit of double-deck stiffening truss
Z_LOWER_DECK = 55.6          # Lower deck ("Martha Washington") asphalt surface
Z_UPPER_DECK = 64.0          # Upper deck main highway asphalt surface
Z_TRUSS_TOP = 64.3           # Top chord crown of Warren stiffening truss
Z_PARAPET_TOP = 66.0         # Outer pedestrian parapet handrail top

TOWER_HEIGHT = 184.0         # Exact pinnacle height (FAA red beacons at Z = 184.00m)
Z_PIER_TOP = 13.5            # Granite waterline pier capstone / steel base plate elevation
Z_CROWN_DECK = 178.8         # Top observation / cable-saddle bolster deck
Z_CABLE_CREST = 180.6        # Main cable centerline apex over tower saddles
Z_CABLE_MID = 74.0           # Main span mid-point catenary low point (10m above upper deck)
Z_CABLE_ANCHOR = 68.5        # Cable anchor elevation inside shore granite splay monolith
SAG_MAIN = Z_CABLE_CREST - Z_CABLE_MID   # 106.6 m graceful main-span sag
SAG_SIDE = 9.5               # Natural taut catenary gravity sag on 210m backstays

CABLE_RADIUS = 0.46          # 0.92m diameter (real GWB = 36 inches = 0.914m!)
CABLE_YS = (-17.8, -15.4, 15.4, 17.8)  # Four iconic GWB cables in two close pairs

SUSPENDER_STEP = 32.0        # Suspender station spacing (aligned with floorbeams!)
TRUSS_BAY = 16.0             # Crisp Warren truss module length (~78 bays along river span)


# ---------------------------------------------------------------------------
# Parametric Catenary Evaluation (Matches `_common.add_catenary_cable` exactly!)
# ---------------------------------------------------------------------------
def eval_main_cable_z(x: float) -> float:
    """Exact centerline Z of the 4 main suspension cables at world X."""
    ax = abs(x)
    if ax <= TOWER_X:
        t = (x + TOWER_X) / (2.0 * TOWER_X)
        return Z_CABLE_CREST - 4.0 * SAG_MAIN * t * (1.0 - t)
    else:
        span = ANCHOR_CABLE_X - TOWER_X
        t = max(0.0, min(1.0, (ax - TOWER_X) / span))
        z_lin = Z_CABLE_CREST * (1.0 - t) + Z_CABLE_ANCHOR * t
        return z_lin - 4.0 * SAG_SIDE * t * (1.0 - t)


def eval_main_cable_tangent(x: float) -> Vector:
    """Unit tangent vector along the main suspension cable in +X direction at X."""
    eps = 0.5
    x0 = max(-ANCHOR_CABLE_X + 0.1, x - eps)
    x1 = min(ANCHOR_CABLE_X - 0.1, x + eps)
    z0 = eval_main_cable_z(x0)
    z1 = eval_main_cable_z(x1)
    return Vector((x1 - x0, 0.0, z1 - z0)).normalized()


# ---------------------------------------------------------------------------
# Clean Procedural PBR Texture Synthesis (Crisp, Compact, PNG-Friendly!)
# ---------------------------------------------------------------------------
def _smooth_noise_2d(S: int, grid: int, seed: int) -> np.ndarray:
    """Bilinear low-frequency value noise without uncompressible high-freq static."""
    rng = np.random.default_rng(seed)
    coarse = rng.random((grid, grid), dtype=np.float32)
    yy, xx = np.mgrid[0:S, 0:S].astype(np.float32)
    gy = (yy / S * grid) % grid
    gx = (xx / S * grid) % grid
    y0 = np.floor(gy).astype(np.int32) % grid
    x0 = np.floor(gx).astype(np.int32) % grid
    y1 = (y0 + 1) % grid
    x1 = (x0 + 1) % grid
    fy = gy - np.floor(gy)
    fx = gx - np.floor(gx)
    return (
        coarse[y0, x0] * (1.0 - fx) * (1.0 - fy)
        + coarse[y0, x1] * fx * (1.0 - fy)
        + coarse[y1, x0] * (1.0 - fx) * fy
        + coarse[y1, x1] * fx * fy
    )


def _make_custom_pbr(
    name: str,
    alb: np.ndarray,
    rgh: np.ndarray,
    height: np.ndarray,
    metallic: float = 0.5,
    normal_strength: float = 0.85,
    emi: np.ndarray = None,
    emi_strength: float = 0.0,
    coat_weight: float = 0.0,
    coat_roughness: float = 0.25,
    uv_scale: float = 1.0,
):
    """Build a packed Principled BSDF PBR material from clean NumPy texture maps."""
    mat = bpy.data.materials.new(name)
    nt = mat.node_tree
    nodes = nt.nodes
    links = nt.links
    nodes.clear()

    out = nodes.new("ShaderNodeOutputMaterial")
    out.location = (600, 0)
    bsdf = nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (240, 0)
    links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    bsdf.inputs["Metallic"].default_value = metallic
    if coat_weight > 0.0 and "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = coat_weight
        bsdf.inputs["Coat Roughness"].default_value = coat_roughness

    tc = nodes.new("ShaderNodeTexCoord")
    tc.location = (-680, 0)
    mp = nodes.new("ShaderNodeMapping")
    mp.location = (-480, 0)
    mp.inputs["Scale"].default_value = (uv_scale, uv_scale, uv_scale)
    links.new(tc.outputs["UV"], mp.inputs["Vector"])

    alb_img = _array_to_blender_image(f"{name}_alb", alb, "sRGB")
    alb_tex = nodes.new("ShaderNodeTexImage")
    alb_tex.image = alb_img
    alb_tex.location = (-220, 260)
    links.new(mp.outputs["Vector"], alb_tex.inputs["Vector"])
    links.new(alb_tex.outputs["Color"], bsdf.inputs["Base Color"])

    rgh_img = _array_to_blender_image(f"{name}_rgh", rgh, "Non-Color")
    rgh_tex = nodes.new("ShaderNodeTexImage")
    rgh_tex.image = rgh_img
    rgh_tex.location = (-220, 0)
    links.new(mp.outputs["Vector"], rgh_tex.inputs["Vector"])
    links.new(rgh_tex.outputs["Color"], bsdf.inputs["Roughness"])

    nrm_rgba = _height_to_normal_rgba(height, strength=2.4)
    nrm_img = _array_to_blender_image(f"{name}_nrm", nrm_rgba, "Non-Color")
    nrm_tex = nodes.new("ShaderNodeTexImage")
    nrm_tex.image = nrm_img
    nrm_tex.location = (-220, -260)
    links.new(mp.outputs["Vector"], nrm_tex.inputs["Vector"])
    nrm_node = nodes.new("ShaderNodeNormalMap")
    nrm_node.location = (30, -240)
    nrm_node.inputs["Strength"].default_value = normal_strength
    links.new(nrm_tex.outputs["Color"], nrm_node.inputs["Color"])
    links.new(nrm_node.outputs["Normal"], bsdf.inputs["Normal"])

    if emi is not None and emi_strength > 0.001:
        emi_img = _array_to_blender_image(f"{name}_emi", emi, "sRGB")
        emi_tex = nodes.new("ShaderNodeTexImage")
        emi_tex.image = emi_img
        emi_tex.location = (-220, -520)
        links.new(mp.outputs["Vector"], emi_tex.inputs["Vector"])
        if "Emission Color" in bsdf.inputs:
            links.new(emi_tex.outputs["Color"], bsdf.inputs["Emission Color"])
            bsdf.inputs["Emission Strength"].default_value = emi_strength
        elif "Emission" in bsdf.inputs:
            links.new(emi_tex.outputs["Color"], bsdf.inputs["Emission"])

    return mat


def build_materials():
    """
    Create 7 crisp Film-Reference PBR materials (ultra-clean PNG-friendly maps)
    combining `_common.make_pbr_material` and custom bridge-engineered riveted steel,
    helical steel cable, and multi-lane NYC highway asphalt textures.
    """
    S = 256
    yy, xx = np.mgrid[0:S, 0:S].astype(np.float32)
    u = xx / S
    v = yy / S

    # 1. Iconic GWB Silver-Grey Painted Silicon Structural Steel (riveted girder plates + patina)
    n1 = _smooth_noise_2d(S, 10, 401)
    plate_u = (u * 4.0) % 1.0
    plate_v = (v * 8.0) % 1.0
    seam = ((plate_u < 0.038) | (plate_v < 0.042)).astype(np.float32)
    rivet_band = (
        ((plate_u > 0.06) & (plate_u < 0.11)) | ((plate_u > 0.89) & (plate_u < 0.94))
    ) & (np.sin(v * 48.0 * math.pi) > 0.5)
    rivet = rivet_band.astype(np.float32) * (1.0 - seam)
    shade_st = 0.88 + 0.12 * n1 - 0.18 * seam + 0.06 * rivet
    alb_st = np.ones((S, S, 4), dtype=np.float32)
    alb_st[..., 0] = np.clip(0.58 * shade_st, 0.0, 1.0)
    alb_st[..., 1] = np.clip(0.61 * shade_st, 0.0, 1.0)
    alb_st[..., 2] = np.clip(0.66 * shade_st, 0.0, 1.0)
    rgh_st = np.ones((S, S, 4), dtype=np.float32)
    rgh_st[..., :3] = np.clip(0.36 + 0.16 * seam + 0.08 * (1.0 - n1) - 0.05 * rivet, 0.18, 0.72)[..., None]
    h_st = (1.0 - seam) * 0.58 + rivet * 0.34 + n1 * 0.08
    mat_tower_steel = _make_custom_pbr(
        "GWB_Tower_Structural_Steel",
        alb_st, rgh_st, h_st,
        metallic=0.66,
        normal_strength=0.80,
        coat_weight=0.14,
        coat_roughness=0.28,
    )

    # 2. Darker Charcoal-Slate Structural Steel (gusset hubs, saddles, cable bands, floorbeams)
    S_dk = 128
    yd, xd = np.mgrid[0:S_dk, 0:S_dk].astype(np.float32)
    ud, vd = xd / S_dk, yd / S_dk
    n_dk = _smooth_noise_2d(S_dk, 8, 503)
    seam_dk = (((ud * 4.0) % 1.0 < 0.045) | ((vd * 4.0) % 1.0 < 0.045)).astype(np.float32)
    shade_dk = 0.88 + 0.13 * n_dk - 0.18 * seam_dk
    alb_dk = np.ones((S_dk, S_dk, 4), dtype=np.float32)
    alb_dk[..., 0] = np.clip(0.35 * shade_dk, 0.0, 1.0)
    alb_dk[..., 1] = np.clip(0.38 * shade_dk, 0.0, 1.0)
    alb_dk[..., 2] = np.clip(0.42 * shade_dk, 0.0, 1.0)
    rgh_dk = np.ones((S_dk, S_dk, 4), dtype=np.float32)
    rgh_dk[..., :3] = np.clip(0.42 + 0.14 * seam_dk + 0.07 * (1.0 - n_dk), 0.22, 0.78)[..., None]
    h_dk = (1.0 - seam_dk) * 0.65 + n_dk * 0.15
    mat_dark_steel = _make_custom_pbr(
        "GWB_Dark_Truss_Steel",
        alb_dk, rgh_dk, h_dk,
        metallic=0.72,
        normal_strength=0.75,
    )

    # 3. Galvanized Helical Wire-Strand Suspension Cable Steel
    n_cb = _smooth_noise_2d(S_dk, 8, 607)
    strand = 0.5 + 0.5 * np.sin((ud * 12.0 + vd * 2.0) * 2.0 * math.pi)
    wrap_band = ((vd * 12.0) % 1.0 < 0.07).astype(np.float32)
    shade_cb = 0.86 + 0.14 * strand + 0.06 * n_cb - 0.12 * wrap_band
    alb_cb = np.ones((S_dk, S_dk, 4), dtype=np.float32)
    alb_cb[..., 0] = np.clip(0.68 * shade_cb, 0.0, 1.0)
    alb_cb[..., 1] = np.clip(0.71 * shade_cb, 0.0, 1.0)
    alb_cb[..., 2] = np.clip(0.75 * shade_cb, 0.0, 1.0)
    rgh_cb = np.ones((S_dk, S_dk, 4), dtype=np.float32)
    rgh_cb[..., :3] = np.clip(0.28 + 0.13 * (1.0 - strand) + 0.12 * wrap_band, 0.15, 0.65)[..., None]
    h_cb = strand * 0.60 + (1.0 - wrap_band) * 0.28 + n_cb * 0.08
    mat_cable_steel = _make_custom_pbr(
        "GWB_Galvanized_Cable_Steel",
        alb_cb, rgh_cb, h_cb,
        metallic=0.82,
        normal_strength=0.85,
        coat_weight=0.20,
        coat_roughness=0.22,
    )

    # 4. Weathered Hudson Granite & Architectural Concrete Masonry (uses shared `_common.make_pbr_material`!)
    mat_granite = make_pbr_material(
        "GWB_Granite_Anchorage_Masonry",
        pattern="granite",
        base_rgb=(0.56, 0.54, 0.50),
        accent_rgb=(0.34, 0.33, 0.31),
        roughness=0.78,
        metallic=0.04,
        tex_size=256,
        uv_scale=1.0,
    )

    # 5. Multi-Lane NYC Highway Asphalt Deck (v in [0..1] across roadway width, u along X!)
    n_as = _smooth_noise_2d(S, 12, 709)
    lane_phase = np.sin(v * 8.0 * 2.0 * math.pi)
    tire_wear = 0.055 * np.maximum(0.0, lane_phase)
    exp_joint = ((u * 2.0) % 1.0 < 0.022).astype(np.float32)
    solid_white = (((v > 0.036) & (v < 0.048)) | ((v > 0.952) & (v < 0.964))).astype(np.float32)
    yellow_line = (((v > 0.460) & (v < 0.471)) | ((v > 0.529) & (v < 0.540))).astype(np.float32)
    dash_mask = (((u * 3.0) % 1.0) < 0.32).astype(np.float32)
    dashed_centers = (0.148, 0.252, 0.356, 0.644, 0.748, 0.852)
    dashed_white = np.zeros_like(u)
    for vc in dashed_centers:
        dashed_white = np.maximum(dashed_white, (np.abs(v - vc) < 0.0052).astype(np.float32))
    dashed_white *= dash_mask
    white_paint = np.maximum(solid_white, dashed_white)

    base_as = 0.18 + 0.05 * n_as - tire_wear - 0.045 * exp_joint
    alb_as = np.ones((S, S, 4), dtype=np.float32)
    alb_as[..., 0] = np.clip(base_as * (1.0 - white_paint) * (1.0 - yellow_line) + 0.80 * white_paint + 0.84 * yellow_line, 0.0, 1.0)
    alb_as[..., 1] = np.clip((base_as + 0.005) * (1.0 - white_paint) * (1.0 - yellow_line) + 0.80 * white_paint + 0.65 * yellow_line, 0.0, 1.0)
    alb_as[..., 2] = np.clip((base_as + 0.013) * (1.0 - white_paint) * (1.0 - yellow_line) + 0.78 * white_paint + 0.14 * yellow_line, 0.0, 1.0)
    rgh_as = np.ones((S, S, 4), dtype=np.float32)
    rgh_as[..., :3] = np.clip(0.84 - 0.09 * tire_wear - 0.16 * white_paint + 0.05 * n_as, 0.48, 0.96)[..., None]
    h_as = 0.58 + 0.16 * n_as - 0.32 * exp_joint
    mat_asphalt = _make_custom_pbr(
        "GWB_Asphalt_Highway_Deck",
        alb_as, rgh_as, h_as,
        metallic=0.02,
        normal_strength=0.60,
    )

    # 6. Iconic GWB Warm-White "Necklace of Lights" & Highway Luminaires (named crown/glow for LandmarkManager!)
    S_em = 32
    alb_nl = np.ones((S_em, S_em, 4), dtype=np.float32)
    alb_nl[..., 0] = 1.00
    alb_nl[..., 1] = 0.95
    alb_nl[..., 2] = 0.84
    rgh_nl = np.full((S_em, S_em, 4), 0.18, dtype=np.float32)
    rgh_nl[..., 3] = 1.0
    h_nl = np.full((S_em, S_em), 0.5, dtype=np.float32)
    emi_nl = np.ones((S_em, S_em, 4), dtype=np.float32)
    emi_nl[..., 0] = 1.00
    emi_nl[..., 1] = 0.90
    emi_nl[..., 2] = 0.70
    mat_necklace_glow = _make_custom_pbr(
        "GWB_Necklace_Crown_Glow",
        alb_nl, rgh_nl, h_nl,
        metallic=0.10,
        normal_strength=0.10,
        emi=emi_nl,
        emi_strength=4.2,
    )

    # 7. FAA Red Aviation Obstruction Beacons (named aviation/beacon_red for auto-pulsing in LandmarkManager!)
    alb_faa = np.ones((S_em, S_em, 4), dtype=np.float32)
    alb_faa[..., 0] = 0.96
    alb_faa[..., 1] = 0.08
    alb_faa[..., 2] = 0.05
    rgh_faa = np.full((S_em, S_em, 4), 0.14, dtype=np.float32)
    rgh_faa[..., 3] = 1.0
    h_faa = np.full((S_em, S_em), 0.5, dtype=np.float32)
    emi_faa = np.ones((S_em, S_em, 4), dtype=np.float32)
    emi_faa[..., 0] = 1.00
    emi_faa[..., 1] = 0.09
    emi_faa[..., 2] = 0.04
    mat_aviation_red = _make_custom_pbr(
        "GWB_Aviation_Beacon_Red",
        alb_faa, rgh_faa, h_faa,
        metallic=0.05,
        normal_strength=0.10,
        emi=emi_faa,
        emi_strength=6.0,
    )

    return {
        "tower_steel": mat_tower_steel,
        "dark_steel": mat_dark_steel,
        "cable_steel": mat_cable_steel,
        "granite": mat_granite,
        "asphalt": mat_asphalt,
        "necklace_glow": mat_necklace_glow,
        "aviation_red": mat_aviation_red,
    }


# ---------------------------------------------------------------------------
# Ultra-Lean, Seam-Free BMesh Architectural Primitives
# (Continuous vertex UVs prevent glTF UV-seam vertex duplication -> ~2x smaller GLB!)
# ---------------------------------------------------------------------------
def _apply_seamless_vertex_uv(obj, scale: float = 0.08):
    """Assign continuous single-value UV per vertex so glTF preserves 1:1 shared vertices!"""
    me = obj.data
    if not me.uv_layers:
        me.uv_layers.new(name="UVMap")
    uv_layer = me.uv_layers.active.data
    verts = me.vertices
    for poly in me.polygons:
        for li in poly.loop_indices:
            v = verts[me.loops[li].vertex_index].co
            u = (0.7071 * v.x + 0.7071 * v.y) * scale
            w = (v.z + 0.28 * (v.x - v.y)) * scale
            uv_layer[li].uv = (u, w)
    me.update()


def _finish_bmesh(
    bm,
    name: str,
    mat,
    smooth: bool = True,
    split_sharp_angle_deg: float = 0.0,
    uv_scale: float = 0.08,
    uv_mode: str = "seamless",  # "seamless" | "box" | "custom"
):
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    if smooth and split_sharp_angle_deg > 0.0:
        thresh = math.radians(split_sharp_angle_deg)
        sharp_edges = [
            e for e in bm.edges
            if len(e.link_faces) == 2 and e.calc_face_angle(0.0) > thresh
        ]
        if sharp_edges:
            bmesh.ops.split_edges(bm, edges=sharp_edges)

    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()

    obj = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(obj)
    if uv_mode == "box":
        finalize_mesh(obj, mat, 0.0, 0, smooth=smooth, uv_scale=uv_scale)
    else:
        if len(obj.data.materials) == 0:
            obj.data.materials.append(mat)
        else:
            obj.data.materials[0] = mat
        if smooth:
            for p in obj.data.polygons:
                p.use_smooth = True
        if uv_mode == "seamless":
            _apply_seamless_vertex_uv(obj, uv_scale)
        obj.data.update()
    return obj


def _chamfered_rect_profile(hx: float, hy: float, c: float):
    """8-vertex chamfered structural steel profile."""
    cx = min(c, hx * 0.35)
    cy = min(c, hy * 0.35)
    return [
        (hx - cx, hy),
        (hx, hy - cy),
        (hx, -hy + cy),
        (hx - cx, -hy),
        (-hx + cx, -hy),
        (-hx, -hy + cy),
        (-hx, hy - cy),
        (-hx + cx, hy),
    ]


def _rect_profile(hx: float, hy: float):
    """4-vertex structural steel box-girder profile (8 shared verts per strut -> ultra-compact!)."""
    return [(hx, hy), (hx, -hy), (-hx, -hy), (-hx, hy)]


def _tri_profile(r: float):
    """3-vertex structural steel angle-iron/truss-web profile (6 shared verts, 6 tris!)."""
    return [
        (r, 0.0),
        (-0.5 * r, 0.8660254 * r),
        (-0.5 * r, -0.8660254 * r),
    ]


def _hex_arch_profile(hx: float, hy: float):
    """6-vertex beveled architectural arch rib profile (crisp chamfered extrados & soffit)."""
    return [
        (hx * 0.72, hy),
        (hx, 0.0),
        (hx * 0.72, -hy),
        (-hx * 0.72, -hy),
        (-hx, 0.0),
        (-hx * 0.72, hy),
    ]


def _add_prism_between(bm, p0: Vector, p1: Vector, profile_0, profile_1=None, ref_axis=None, cap: bool = False):
    """Extrude/loft a closed 2D profile from p0 to p1 with consistent tangent frame."""
    v0 = Vector(p0)
    v1 = Vector(p1)
    diff = v1 - v0
    if diff.length < 1e-4:
        return
    z_ax = diff.normalized()
    if ref_axis is None:
        ref = Vector((0.0, 0.0, 1.0)) if abs(z_ax.z) < 0.92 else Vector((1.0, 0.0, 0.0))
    else:
        ref = Vector(ref_axis)
        if abs(z_ax.dot(ref)) > 0.95:
            ref = Vector((0.0, 1.0, 0.0)) if abs(z_ax.y) < 0.92 else Vector((1.0, 0.0, 0.0))
    x_ax = ref.cross(z_ax).normalized()
    y_ax = z_ax.cross(x_ax).normalized()

    p_end = profile_1 if profile_1 is not None else profile_0
    n = len(profile_0)
    r0 = [bm.verts.new(v0 + x_ax * px + y_ax * py) for (px, py) in profile_0]
    r1 = [bm.verts.new(v1 + x_ax * px + y_ax * py) for (px, py) in p_end]

    for i in range(n):
        inext = (i + 1) % n
        bm.faces.new([r0[i], r0[inext], r1[inext], r1[i]])
    if cap:
        bm.faces.new(list(reversed(r0)))
        bm.faces.new(r1)


def _add_lofted_column(bm, pts, radii, chamfer: bool = True):
    """Loft a continuous multi-tier battered structural column along 3D polyline `pts`."""
    rings = []
    for pt, r in zip(pts, radii):
        prof = _chamfered_rect_profile(r, r, r * 0.25) if chamfer else _rect_profile(r, r)
        rings.append([bm.verts.new((pt.x + px, pt.y + py, pt.z)) for (px, py) in prof])
    n = len(rings[0])
    for k in range(len(rings) - 1):
        ra, rb = rings[k], rings[k + 1]
        for i in range(n):
            inext = (i + 1) % n
            bm.faces.new([ra[i], ra[inext], rb[inext], rb[i]])
    bm.faces.new(list(reversed(rings[0])))
    bm.faces.new(rings[-1])


def _add_box_strut(bm, p0, p1, half_w: float, half_h: float = None, cap: bool = False):
    """Shared-vertex 4-sided structural steel strut/girder (only 8 verts, 8 tris!)."""
    if half_h is None:
        half_h = half_w
    prof = _rect_profile(half_w, half_h)
    _add_prism_between(bm, p0, p1, prof, prof, cap=cap)


def _add_angle_strut(bm, p0, p1, radius: float):
    """Shared-vertex 3-sided structural steel angle-iron web brace (6 verts, 6 tris!)."""
    prof = _tri_profile(radius)
    _add_prism_between(bm, p0, p1, prof, prof, cap=False)


def _add_box(bm, center, size):
    """Compact 8-vertex structural steel slab/girder block."""
    m = Matrix.Translation(Vector(center)) @ Matrix.Diagonal((size[0], size[1], size[2], 1.0))
    bmesh.ops.create_cube(bm, size=1.0, matrix=m)


def _add_chamfered_block(bm, center, size, bevel: float = 0.16):
    """Beveled architectural cornice/pedestal block (16 shared verts with 45-deg vertical chamfers!)."""
    cx, cy, cz = center
    sx, sy, sz = size
    hx, hy, hz = sx * 0.5, sy * 0.5, sz * 0.5
    b = min(bevel, hx * 0.28, hy * 0.28)
    if b < 1e-4:
        _add_box(bm, center, size)
        return
    p_out = _chamfered_rect_profile(hx, hy, b)
    r0 = [bm.verts.new((cx + px, cy + py, cz - hz)) for (px, py) in p_out]
    r1 = [bm.verts.new((cx + px, cy + py, cz + hz)) for (px, py) in p_out]
    n = len(p_out)
    for i in range(n):
        inext = (i + 1) % n
        bm.faces.new([r0[i], r0[inext], r1[inext], r1[i]])
    bm.faces.new(list(reversed(r0)))
    bm.faces.new(r1)


def _add_tapered_chamfer_tier(bm, cx, cy, z0, z1, hx0, hy0, hx1, hy1, bevel: float = 0.30):
    """Tapered battered granite pier / anchorage tier with chamfered corners."""
    b0 = min(bevel, hx0 * 0.25, hy0 * 0.25)
    b1 = min(bevel, hx1 * 0.25, hy1 * 0.25)
    p0 = _chamfered_rect_profile(hx0, hy0, b0)
    p1 = _chamfered_rect_profile(hx1, hy1, b1)
    r0 = [bm.verts.new((cx + px, cy + py, z0)) for (px, py) in p0]
    r1 = [bm.verts.new((cx + px, cy + py, z1)) for (px, py) in p1]
    n = len(p0)
    for i in range(n):
        inext = (i + 1) % n
        bm.faces.new([r0[i], r0[inext], r1[inext], r1[i]])
    bm.faces.new(list(reversed(r0)))
    bm.faces.new(r1)


def _add_smooth_tube(bm, p0, p1, r0: float, r1: float = None, segs: int = 24, cap: bool = True):
    """Smooth circular tube/cylinder/cone between 3D points p0 and p1."""
    if r1 is None:
        r1 = r0
    v0 = Vector(p0)
    v1 = Vector(p1)
    diff = v1 - v0
    if diff.length < 1e-4:
        return
    z_ax = diff.normalized()
    ref = Vector((0.0, 0.0, 1.0)) if abs(z_ax.z) < 0.92 else Vector((1.0, 0.0, 0.0))
    x_ax = ref.cross(z_ax).normalized()
    y_ax = z_ax.cross(x_ax).normalized()

    ring0 = []
    ring1 = []
    for k in range(segs):
        ang = (2.0 * math.pi * k) / segs
        ca, sa = math.cos(ang), math.sin(ang)
        d = x_ax * ca + y_ax * sa
        ring0.append(bm.verts.new(v0 + d * r0))
        ring1.append(bm.verts.new(v1 + d * r1))
    for k in range(segs):
        kn = (k + 1) % segs
        bm.faces.new([ring0[k], ring0[kn], ring1[kn], ring1[k]])
    if cap:
        bm.faces.new(list(reversed(ring0)))
        bm.faces.new(ring1)


def _add_uv_sphere(bm, center, radius: float, u_segs: int = 24, v_segs: int = 8):
    """Smooth 24-segment UV sphere for hero FAA red aviation beacon globes."""
    m = Matrix.Translation(Vector(center))
    bmesh.ops.create_uvsphere(bm, u_segments=u_segs, v_segments=v_segs, radius=radius, matrix=m)


def _add_octa_globe(bm, center, radius: float):
    """Ultra-lean 6-vertex smooth glowing pearl lantern globe for the luminous necklace of lights."""
    cx, cy, cz = center
    vx0 = bm.verts.new((cx + radius, cy, cz))
    vx1 = bm.verts.new((cx - radius, cy, cz))
    vy0 = bm.verts.new((cx, cy + radius, cz))
    vy1 = bm.verts.new((cx, cy - radius, cz))
    vz0 = bm.verts.new((cx, cy, cz + radius))
    vz1 = bm.verts.new((cx, cy, cz - radius))
    bm.faces.new([vx0, vy0, vz0])
    bm.faces.new([vy0, vx1, vz0])
    bm.faces.new([vx1, vy1, vz0])
    bm.faces.new([vy1, vx0, vz0])
    bm.faces.new([vy0, vx0, vz1])
    bm.faces.new([vx1, vy0, vz1])
    bm.faces.new([vy1, vx1, vz1])
    bm.faces.new([vx0, vy1, vz1])


def _add_x_brace_panel(bm_steel, bm_dark, p_bl, p_br, p_tr, p_tl, strut_r: float = 0.36, add_hub: bool = True, slim: bool = False):
    """Add iconic GWB criss-cross diagonal X-bracing + optional riveted diamond gusset hub."""
    v_bl, v_br, v_tr, v_tl = Vector(p_bl), Vector(p_br), Vector(p_tr), Vector(p_tl)
    if slim:
        _add_angle_strut(bm_steel, v_bl, v_tr, strut_r * 1.15)
        _add_angle_strut(bm_steel, v_br, v_tl, strut_r * 1.15)
    else:
        _add_box_strut(bm_steel, v_bl, v_tr, strut_r, strut_r * 0.85, cap=False)
        _add_box_strut(bm_steel, v_br, v_tl, strut_r, strut_r * 0.85, cap=False)
    if add_hub:
        mid = (v_bl + v_br + v_tr + v_tl) * 0.25
        e1 = (v_br - v_bl).normalized()
        e2 = (v_tl - v_bl).normalized()
        nrm = e1.cross(e2).normalized()
        hub_r = strut_r * 2.35
        thick = strut_r * 0.65
        pts_d = [e1 * hub_r, e2 * hub_r, -e1 * hub_r, -e2 * hub_r]
        f0 = [bm_dark.verts.new(mid + dp - nrm * thick) for dp in pts_d]
        f1 = [bm_dark.verts.new(mid + dp + nrm * thick) for dp in pts_d]
        for i in range(4):
            inext = (i + 1) % 4
            bm_dark.faces.new([f0[i], f0[inext], f1[inext], f1[i]])
        bm_dark.faces.new(list(reversed(f0)))
        bm_dark.faces.new(f1)


def _add_beveled_portal_arch(
    bm_steel,
    bm_dark,
    x_center: float,
    half_x: float,
    y_half_span: float,
    z_spring: float,
    z_crown: float,
    z_top_girder: float,
    ring_depth: float = 1.9,
    segs: int = 24,
):
    """
    Build the colossal GWB riveted steel arched roadway portal ring (>=24 smooth curve segments!)
    with beveled arch rib, contrasting dark-steel soffit trim, radiating vertical spandrel posts,
    and diagonal spandrel bracing up to the horizontal portal box-girder.
    """
    x_faces = (x_center - half_x + 0.55, x_center + half_x - 0.55)
    rise = z_crown - z_spring

    arch_ys = []
    arch_zs = []
    for k in range(segs + 1):
        th = math.pi * (1.0 - k / segs)
        arch_ys.append(y_half_span * math.cos(th))
        arch_zs.append(z_spring + rise * (math.sin(th) ** 0.92))

    def _loft_arch_strip(bm_target, xf, rad_off, prof):
        pts = [
            Vector((xf, arch_ys[k] + math.cos(math.pi * (1.0 - k / segs)) * rad_off * 0.35,
                    arch_zs[k] + math.sin(math.pi * (1.0 - k / segs)) * rad_off))
            for k in range(segs + 1)
        ]
        rings = []
        for k, pt in enumerate(pts):
            tan = (pts[min(segs, k + 1)] - pts[max(0, k - 1)]).normalized()
            x_ax = Vector((1.0, 0.0, 0.0))
            y_ax = tan.cross(x_ax).normalized()
            rings.append([bm_target.verts.new(pt + x_ax * px + y_ax * py) for (px, py) in prof])
        n_p = len(prof)
        for k in range(segs):
            ra, rb = rings[k], rings[k + 1]
            for i in range(n_p):
                inext = (i + 1) % n_p
                bm_target.faces.new([ra[i], ra[inext], rb[inext], rb[i]])

    for xf in x_faces:
        _loft_arch_strip(bm_steel, xf, 0.0, _hex_arch_profile(0.72, ring_depth * 0.54))
        _loft_arch_strip(bm_dark, xf, -ring_depth * 0.48, _rect_profile(0.84, 0.22))

        spandrel_fracs = (0.10, 0.24, 0.37, 0.50, 0.63, 0.76, 0.90)
        spandrel_idx = sorted(set(min(segs, max(0, int(round(f * segs)))) for f in spandrel_fracs))
        prev_bot = None
        prev_top = None
        for idx in spandrel_idx:
            ay = arch_ys[idx]
            az = arch_zs[idx] + ring_depth * 0.35
            if z_top_girder - az > 1.2:
                p_bot = Vector((xf, ay, az))
                p_top = Vector((xf, ay, z_top_girder))
                _add_angle_strut(bm_steel, p_bot, p_top, 0.42)
                if prev_bot is not None and abs(ay - prev_bot.y) < 9.0:
                    _add_x_brace_panel(bm_steel, bm_dark, prev_bot, p_bot, p_top, prev_top, strut_r=0.22, add_hub=False, slim=True)
                prev_bot, prev_top = p_bot, p_top
            else:
                _add_box_strut(bm_dark, (xf, ay, arch_zs[idx] + ring_depth * 0.2), (xf, ay, z_top_girder + 0.3), 0.48, 0.42, cap=False)
                prev_bot = None
                prev_top = None

    n_cross = 4
    cross_steps = [int(round(i * segs / n_cross)) for i in range(n_cross + 1)]
    for ci, idx in enumerate(cross_steps):
        p_w = Vector((x_faces[0], arch_ys[idx], arch_zs[idx]))
        p_e = Vector((x_faces[1], arch_ys[idx], arch_zs[idx]))
        _add_angle_strut(bm_dark, p_w, p_e, 0.36)


# ---------------------------------------------------------------------------
# 1. Twin 184m Exposed Structural-Steel Towers (Authentic 16-Column Skeleton!)
# ---------------------------------------------------------------------------
def _tower_half_x(z: float) -> float:
    t = max(0.0, min(1.0, (z - Z_PIER_TOP) / (Z_CROWN_DECK - Z_PIER_TOP)))
    return 10.0 * (1.0 - t) + 5.7 * t


def _tower_outer_y(z: float) -> float:
    t = max(0.0, min(1.0, (z - Z_PIER_TOP) / (Z_CROWN_DECK - Z_PIER_TOP)))
    base_y = 24.8 * (1.0 - t) + 21.2 * t
    if z >= 148.0:
        base_y -= 0.70
    elif z >= 108.0:
        base_y -= 0.35
    return base_y


def build_twin_steel_towers(mats):
    bm_steel = bmesh.new()
    bm_dark = bmesh.new()
    bm_beacon = bmesh.new()
    bm_glow = bmesh.new()

    z_levels = [13.5, 34.0, 54.4, 65.5, 86.5, 108.5, 129.0, 148.0, 166.5, Z_CROWN_DECK]
    x_fracs = (-1.0, -0.34, 0.34, 1.0)
    y_inner = 15.0
    collar_zs = (54.4, 108.5, 148.0)

    for tx in (-TOWER_X, TOWER_X):
        # A. Two Colossal Exposed Lattice Legs (South side=-1, North side=+1)
        for side in (-1.0, 1.0):
            hx_b = _tower_half_x(Z_PIER_TOP)
            yo_b = _tower_outer_y(Z_PIER_TOP)

            def leg_pt(z_val, y_val, fx_val, is_outer_wing=False):
                scale_x = 0.84 if is_outer_wing else 1.0
                return Vector((tx + fx_val * _tower_half_x(z_val) * scale_x, side * y_val, z_val))

            # 1. Continuous Lofted Battered Columns (authentic 16 steel columns per tower!)
            col_zs = [13.5, 108.5, Z_CROWN_DECK]
            col_rs = [0.80, 0.72, 0.62]
            for fx in x_fracs:
                is_corner = abs(fx) > 0.9
                pts_in = [leg_pt(zv, y_inner, fx, False) for zv in col_zs]
                _add_lofted_column(bm_steel, pts_in, col_rs, chamfer=is_corner)
                pts_out = [leg_pt(zv, _tower_outer_y(zv), fx, True) for zv in col_zs]
                _add_lofted_column(bm_steel, pts_out, [r * 0.94 for r in col_rs], chamfer=is_corner)

                # Heavy dark-steel anchor shoe base plates seated squarely on granite piers
                if is_corner:
                    _add_box(bm_dark, (tx + fx * hx_b, side * y_inner, Z_PIER_TOP + 0.55), (2.5, 2.5, 1.25))
                    _add_box(bm_dark, (tx + fx * hx_b * 0.84, side * yo_b, Z_PIER_TOP + 0.55), (2.4, 2.4, 1.25))
                    for cz in collar_zs:
                        _add_box(bm_dark, leg_pt(cz, y_inner, fx, False), (2.05, 2.05, 0.82))
                        _add_box(bm_dark, leg_pt(cz, _tower_outer_y(cz), fx, True), (1.92, 1.92, 0.78))

            # 2. Stacked Criss-Cross Diagonal X-Braced Steel Lattice Bays (All 9 Tiers!)
            for ti in range(len(z_levels) - 1):
                z0, z1 = z_levels[ti], z_levels[ti + 1]
                yo0, yo1 = _tower_outer_y(z0), _tower_outer_y(z1)
                is_deck_tier = (z0 >= 54.0 and z1 <= 66.0)
                is_ped_portal = (z0 >= 65.0 and z1 <= 87.0)
                girder_r = 0.52 if z0 < 147.0 else 0.46
                brace_r = 0.36 if z0 < 129.0 else 0.31

                # SIDE FACES (along X: 3 bold X-braced bays on outer flank + clean inner portal face)
                for bi in range(3):
                    fx_a, fx_b = x_fracs[bi], x_fracs[bi + 1]
                    p_bl = leg_pt(z0, yo0, fx_a, True)
                    p_br = leg_pt(z0, yo0, fx_b, True)
                    p_tl = leg_pt(z1, yo1, fx_a, True)
                    p_tr = leg_pt(z1, yo1, fx_b, True)
                    _add_box_strut(bm_steel, p_tl, p_tr, girder_r, girder_r * 1.15, cap=False)
                    _add_x_brace_panel(bm_steel, bm_dark, p_bl, p_br, p_tr, p_tl, strut_r=brace_r, add_hub=(bi == 1 and ti % 2 == 0), slim=True)

                    q_bl = leg_pt(z0, y_inner, fx_a, False)
                    q_br = leg_pt(z0, y_inner, fx_b, False)
                    q_tl = leg_pt(z1, y_inner, fx_a, False)
                    q_tr = leg_pt(z1, y_inner, fx_b, False)
                    _add_angle_strut(bm_steel, q_tl, q_tr, girder_r * 1.15)
                    if not is_deck_tier and z0 < 108.0 and bi == 1:
                        _add_x_brace_panel(bm_steel, bm_dark, q_bl, q_br, q_tr, q_tl, strut_r=brace_r * 0.90, add_hub=False, slim=True)

                # FRONT & BACK TRANSVERSE LEG FACES (West & East hero elevations!)
                for fx_end in (-1.0, 1.0):
                    a_bl = leg_pt(z0, y_inner, fx_end, False)
                    a_br = leg_pt(z0, yo0, fx_end, True)
                    a_tl = leg_pt(z1, y_inner, fx_end, False)
                    a_tr = leg_pt(z1, yo1, fx_end, True)
                    _add_box_strut(bm_steel, a_tl, a_tr, girder_r, girder_r * 1.12, cap=False)
                    if not is_deck_tier and not is_ped_portal:
                        _add_x_brace_panel(bm_steel, bm_dark, a_bl, a_br, a_tr, a_tl, strut_r=brace_r, add_hub=(ti % 2 == 0), slim=True)
                    elif is_ped_portal:
                        _add_angle_strut(bm_dark, a_tl.lerp(a_bl, 0.35), a_tl.lerp(a_tr, 0.50), 0.36)
                        _add_angle_strut(bm_dark, a_tr.lerp(a_br, 0.35), a_tl.lerp(a_tr, 0.50), 0.36)

                if ti % 3 == 0:
                    for fx_int in (-0.34, 0.34):
                        _add_angle_strut(
                            bm_dark,
                            leg_pt(z1, y_inner, fx_int, False),
                            leg_pt(z1, yo1, fx_int, True),
                            0.38,
                        )

        # B. Lower Deck Support Cross-Portal Arch (Z = 40.5m .. 54.4m)
        hx_lo = _tower_half_x(47.0)
        for fx_end in (-1.0, 1.0):
            _add_box(bm_dark, (tx + fx_end * (hx_lo - 0.4), 0.0, 53.8), (1.45, 30.8, 1.65))
        _add_beveled_portal_arch(
            bm_steel, bm_dark,
            x_center=tx, half_x=hx_lo,
            y_half_span=y_inner - 0.3,
            z_spring=41.5, z_crown=51.8, z_top_girder=53.4,
            ring_depth=1.45, segs=24,
        )

        # C. COLOSSAL ARCHED ROADWAY PORTAL (Z = 64.0m .. 108.5m!)
        hx_arch = _tower_half_x(96.0)
        for fx_end in (-1.0, 1.0):
            xf = tx + fx_end * (hx_arch - 0.5)
            _add_chamfered_block(bm_steel, (xf, 0.0, 108.6), (1.65, 31.6, 2.35), bevel=0.18)
            _add_box(bm_dark, (xf, 0.0, 109.9), (1.95, 32.0, 0.55))
        _add_beveled_portal_arch(
            bm_steel, bm_dark,
            x_center=tx, half_x=hx_arch,
            y_half_span=y_inner - 0.25,
            z_spring=85.5, z_crown=104.2, z_top_girder=107.6,
            ring_depth=2.05, segs=24,
        )

        # D. THREE COLOSSAL STACKED CRISS-CROSS TWIN-X UPPER PORTAL BAYS
        for zb, zt in ((108.5, 129.0), (129.0, 148.0), (148.0, 166.5)):
            hx_b = _tower_half_x(zb)
            hx_t = _tower_half_x(zt)
            zm = (zb + zt) * 0.5
            hx_m = _tower_half_x(zm)

            for fx_end in (-1.0, 1.0):
                xb = tx + fx_end * (hx_b - 0.45)
                xt = tx + fx_end * (hx_t - 0.45)
                xm = tx + fx_end * (hx_m - 0.45)

                _add_box(bm_steel, (xt, 0.0, zt), (1.55, 31.0, 1.85))
                _add_box(bm_dark, (xt, 0.0, zt + 0.95), (1.82, 31.4, 0.45))
                _add_box_strut(bm_steel, (xb, 0.0, zb), (xt, 0.0, zt), 0.56, 0.52, cap=False)
                _add_box_strut(bm_dark, (xm, -y_inner, zm), (xm, y_inner, zm), 0.30, 0.36, cap=False)

                _add_x_brace_panel(
                    bm_steel, bm_dark,
                    (xb, -y_inner, zb), (xb, 0.0, zb),
                    (xt, 0.0, zt), (xt, -y_inner, zt),
                    strut_r=0.40, add_hub=True,
                )
                _add_x_brace_panel(
                    bm_steel, bm_dark,
                    (xb, 0.0, zb), (xb, y_inner, zb),
                    (xt, y_inner, zt), (xt, 0.0, zt),
                    strut_r=0.40, add_hub=True,
                )

            for y_tie in (-7.5, 0.0, 7.5):
                _add_angle_strut(bm_dark, (tx - hx_t + 0.5, y_tie, zt), (tx + hx_t - 0.5, y_tie, zt), 0.38)
            _add_angle_strut(bm_steel, (tx - hx_b + 0.5, 0.0, zb), (tx + hx_t - 0.5, 0.0, zt), 0.30)
            _add_angle_strut(bm_steel, (tx + hx_b - 0.5, 0.0, zb), (tx - hx_t + 0.5, 0.0, zt), 0.30)

        # E. CROWN ARCHED GALLERY, CANTILEVERED CORNICE, 4 CABLE SADDLES & FAA BEACONS
        hx_cr = _tower_half_x(Z_CROWN_DECK)
        _add_beveled_portal_arch(
            bm_steel, bm_dark,
            x_center=tx, half_x=hx_cr,
            y_half_span=y_inner - 0.3,
            z_spring=167.2, z_crown=173.8, z_top_girder=176.2,
            ring_depth=1.35, segs=24,
        )
        _add_chamfered_block(bm_steel, (tx, 0.0, 177.1), (hx_cr * 2.10, 44.0, 2.2), bevel=0.35)
        _add_chamfered_block(bm_dark, (tx, 0.0, 178.55), (hx_cr * 2.26, 45.4, 0.85), bevel=0.28)
        for side_x in (-1.0, 1.0):
            for yi in range(-3, 4):
                yc = yi * 6.4
                _add_box_strut(
                    bm_dark,
                    (tx + side_x * (hx_cr * 0.96), yc, 175.6),
                    (tx + side_x * (hx_cr * 1.12), yc, 178.3),
                    0.26, 0.30, cap=False,
                )

        # Perimeter crown safety guardrail around top service deck (Z = 179.0 .. 180.3m)
        deck_hx = hx_cr * 1.09
        deck_hy = 22.2
        rail_corners = [
            Vector((tx - deck_hx, -deck_hy, 180.3)),
            Vector((tx + deck_hx, -deck_hy, 180.3)),
            Vector((tx + deck_hx, deck_hy, 180.3)),
            Vector((tx - deck_hx, deck_hy, 180.3)),
        ]
        for k in range(4):
            p_a, p_b = rail_corners[k], rail_corners[(k + 1) % 4]
            _add_box_strut(bm_steel, p_a, p_b, 0.10, 0.10, cap=False)
            n_posts = max(2, int((p_b - p_a).length / 10.5))
            for pi in range(n_posts + 1):
                pt = p_a.lerp(p_b, pi / n_posts)
                _add_box_strut(bm_dark, pt - Vector((0, 0, 1.35)), pt, 0.09, 0.09, cap=False)

        # FOUR Massive Cast-Steel Parabolic Cable Saddle Housings per Tower (Y = +/-15.4m, +/-17.8m)!
        for cy in CABLE_YS:
            _add_chamfered_block(bm_dark, (tx, cy, 179.45), (9.6, 2.05, 1.35), bevel=0.18)
            for wall_off in (-0.72, 0.72):
                _add_box(bm_steel, (tx, cy + wall_off, 180.55), (8.8, 0.38, 1.45))
            _add_box(bm_dark, (tx, cy, 181.32), (6.4, 1.85, 0.36))
            _add_box(bm_dark, (tx, cy, 180.35), (0.45, 2.25, 1.75))

        # Central crown architectural penthouse & warm cornice uplights
        _add_chamfered_block(bm_steel, (tx, 0.0, 179.95), (6.8, 12.0, 2.1), bevel=0.22)
        _add_box(bm_dark, (tx, 0.0, 181.15), (7.2, 12.4, 0.42))
        for side_x in (-1.0, 1.0):
            _add_box(bm_glow, (tx + side_x * (hx_cr * 1.08), 0.0, 178.15), (0.22, 34.0, 0.24))

        # Twin FAA Red Aviation Obstruction Beacon Masts per Tower (peaking at EXACT Z = 184.00m!)
        for by in (-12.0, 12.0):
            _add_chamfered_block(bm_dark, (tx, by, 179.75), (2.4, 2.4, 1.65), bevel=0.28)
            _add_smooth_tube(bm_steel, (tx, by, 180.55), (tx, by, 183.15), 0.34, 0.16, segs=24, cap=True)
            _add_smooth_tube(bm_dark, (tx, by, 183.05), (tx, by, 183.28), 0.42, 0.42, segs=24, cap=True)
            _add_uv_sphere(bm_beacon, (tx, by, 183.58), radius=0.42, u_segs=24, v_segs=7)

    _finish_bmesh(bm_steel, "GWB_Towers_Main_Steel", mats["tower_steel"], smooth=True, uv_scale=0.06, uv_mode="seamless")
    _finish_bmesh(bm_dark, "GWB_Towers_Gussets_And_Saddles", mats["dark_steel"], smooth=True, uv_scale=0.08, uv_mode="seamless")
    _finish_bmesh(bm_beacon, "GWB_FAA_Aviation_Beacons", mats["aviation_red"], smooth=True, uv_scale=0.5, uv_mode="seamless")
    _finish_bmesh(bm_glow, "GWB_Tower_Crown_Uplights", mats["necklace_glow"], smooth=True, uv_scale=0.1, uv_mode="seamless")


# ---------------------------------------------------------------------------
# 2. Stepped Granite Waterline Piers & Monumental Shore Anchorages (+/-650m)
# ---------------------------------------------------------------------------
def build_piers_and_anchorages(mats):
    bm_granite = bmesh.new()
    bm_dark = bmesh.new()

    # A. Monumental Stepped Granite Waterline Tower Piers (Z = 0.0 .. 13.5m)
    for tx in (-TOWER_X, TOWER_X):
        _add_tapered_chamfer_tier(bm_granite, tx, 0.0, 0.0, 2.4, 13.4, 27.6, 12.8, 27.0, bevel=0.55)
        for side in (-1.0, 1.0):
            yc = side * 20.0
            _add_tapered_chamfer_tier(bm_granite, tx, yc, 2.2, 8.8, 12.4, 7.6, 11.6, 7.0, bevel=0.45)
            _add_chamfered_block(bm_granite, (tx, yc, 9.2), (24.0, 14.8, 1.05), bevel=0.25)
            _add_tapered_chamfer_tier(bm_granite, tx, yc, 9.6, 12.6, 11.4, 6.8, 11.0, 6.5, bevel=0.35)
            _add_chamfered_block(bm_granite, (tx, yc, 13.05), (23.0, 13.8, 0.92), bevel=0.22)

            # Rounded 24-segment granite cutwater nose facing upstream/downstream Hudson River!
            nose_y = side * 26.8
            _add_smooth_tube(bm_granite, (tx, nose_y, 0.0), (tx, nose_y, 8.6), 3.6, 3.1, segs=24, cap=True)
            _add_smooth_tube(bm_granite, (tx, nose_y, 8.6), (tx, nose_y, 9.5), 3.3, 2.7, segs=24, cap=True)

            for fx_f in (-11.4, 11.4):
                _add_box(bm_dark, (tx + fx_f, yc, 1.8), (0.65, 12.2, 2.6))

    # B. Colossal Shore Cable Anchorage Monoliths (X = -650..-626m & +626..+650m)
    z_entry_face = eval_main_cable_z(ANCHOR_FACE_X)
    for sx in (-1.0, 1.0):
        x_outer = sx * HALF_SPAN_X
        x_inner = sx * ANCHOR_FACE_X
        xc = (x_outer + x_inner) * 0.5
        len_x = abs(x_outer - x_inner)

        _add_tapered_chamfer_tier(bm_granite, xc, 0.0, 0.0, 12.0, len_x * 0.5, 23.4, len_x * 0.5, 22.6, bevel=0.55)
        _add_chamfered_block(bm_granite, (xc, 0.0, 12.6), (len_x, 45.8, 1.4), bevel=0.30)
        _add_tapered_chamfer_tier(bm_granite, xc, 0.0, 13.2, 52.8, len_x * 0.5, 22.3, len_x * 0.5, 21.2, bevel=0.45)
        _add_chamfered_block(bm_granite, (xc, 0.0, 53.6), (len_x, 43.4, 1.7), bevel=0.28)

        # Architectural vertical Art Deco fluted pilasters on river-facing wall
        for yp in (-18.5, -13.0, -7.5, -2.5, 2.5, 7.5, 13.0, 18.5):
            _add_box(bm_granite, (x_inner - sx * 0.65, yp, 33.0), (1.5, 1.7, 39.5))

        pylon_top_z = z_entry_face + 4.8
        pylon_h = pylon_top_z - 54.4
        pylon_cz = 54.4 + pylon_h * 0.5

        for side in (-1.0, 1.0):
            yc_pyl = side * 18.2
            _add_chamfered_block(bm_granite, (xc, yc_pyl, pylon_cz), (len_x, 7.6, pylon_h), bevel=0.32)
            _add_chamfered_block(bm_granite, (xc, yc_pyl, pylon_top_z + 0.65), (len_x * 0.98, 8.2, 1.35), bevel=0.26)
            _add_chamfered_block(bm_granite, (xc + sx * 1.4, yc_pyl, pylon_top_z + 1.95), (len_x * 0.72, 6.4, 1.35), bevel=0.24)

            # Heavy 24-segment cast-steel cable splay portal collars aligned EXACTLY to backstay tangent!
            inward_dir = eval_main_cable_tangent(x_inner) * sx
            for cy_pair in (side * 15.4, side * 17.8):
                p_face = Vector((x_inner, cy_pair, z_entry_face))
                _add_smooth_tube(bm_dark, p_face - inward_dir * 1.15, p_face + inward_dir * 3.80, 1.06, 1.24, segs=24, cap=True)

        _add_chamfered_block(bm_granite, (xc, 0.0, 62.5), (len_x, 30.2, 1.65), bevel=0.20)

    _finish_bmesh(bm_granite, "GWB_Waterline_Piers_And_Anchorages", mats["granite"], smooth=True, split_sharp_angle_deg=55.0, uv_scale=0.05, uv_mode="box")
    _finish_bmesh(bm_dark, "GWB_Anchorage_Steel_Collars", mats["dark_steel"], smooth=True, uv_scale=0.10, uv_mode="seamless")


# ---------------------------------------------------------------------------
# 3. FOUR Massive 0.92m Steel Catenary Suspension Cables (via `_common.add_catenary_cable`)
#    + Cast-Steel Cable Bands, Maintenance Hand-Ropes, Suspender Ropes & Necklace Lights!
# ---------------------------------------------------------------------------
def _apply_helical_cable_uvs(obj, u_tiles: float = 1.0, v_scale: float = 0.20):
    """Wrap clean cylindrical UVs along swept catenary cable mesh for helical wire-strand shading."""
    me = obj.data
    if not me.uv_layers:
        me.uv_layers.new(name="UVMap")
    uv_layer = me.uv_layers.active.data
    verts = me.vertices
    for poly in me.polygons:
        for li in poly.loop_indices:
            v = verts[me.loops[li].vertex_index].co
            zc = eval_main_cable_z(v.x)
            yc = min(CABLE_YS, key=lambda c: abs(v.y - c))
            ang = math.atan2(v.z - zc, v.y - yc)
            uv_layer[li].uv = ((ang / (2.0 * math.pi) + 0.5) * u_tiles, v.x * v_scale)
    me.update()


def build_cables_suspenders_and_necklace(mats):
    cable_objs = []

    # 3A. Build all FOUR massive 0.92m main catenary suspension cables using `_common.add_catenary_cable`!
    for idx, cy in enumerate(CABLE_YS):
        c_main = add_catenary_cable(
            f"GWB_Cable_Main_{idx}",
            (-TOWER_X, cy, Z_CABLE_CREST),
            (TOWER_X, cy, Z_CABLE_CREST),
            sag=SAG_MAIN,
            radius=CABLE_RADIUS,
            mat=mats["cable_steel"],
            steps=18,
            radial_segs=24,
        )
        c_west = add_catenary_cable(
            f"GWB_Cable_West_{idx}",
            (-ANCHOR_CABLE_X, cy, Z_CABLE_ANCHOR),
            (-TOWER_X, cy, Z_CABLE_CREST),
            sag=SAG_SIDE,
            radius=CABLE_RADIUS,
            mat=mats["cable_steel"],
            steps=6,
            radial_segs=24,
        )
        c_east = add_catenary_cable(
            f"GWB_Cable_East_{idx}",
            (TOWER_X, cy, Z_CABLE_CREST),
            (ANCHOR_CABLE_X, cy, Z_CABLE_ANCHOR),
            sag=SAG_SIDE,
            radius=CABLE_RADIUS,
            mat=mats["cable_steel"],
            steps=6,
            radial_segs=24,
        )
        for co in (c_main, c_west, c_east):
            _apply_helical_cable_uvs(co)
            cable_objs.append(co)

    bm_merged_cables = bmesh.new()
    for co in cable_objs:
        bm_merged_cables.from_mesh(co.data)
        mesh_data = co.data
        bpy.data.objects.remove(co, do_unlink=True)
        bpy.data.meshes.remove(mesh_data)
    _finish_bmesh(
        bm_merged_cables,
        "GWB_Main_Catenary_Cables",
        mats["cable_steel"],
        smooth=True,
        uv_mode="custom",
    )

    # 3B. Dense Vertical Suspender Cables, Cast-Steel Cable Bands, Hand-Ropes & Iconic Necklace Lights!
    bm_susp = bmesh.new()
    bm_bands = bmesh.new()
    bm_necklace = bmesh.new()

    susp_xs = []
    # Main span stations: -408m .. +408m every 32m (27 stations)
    x_val = -TOWER_X + SUSPENDER_STEP
    while x_val <= TOWER_X - SUSPENDER_STEP + 0.1:
        susp_xs.append(x_val)
        x_val += SUSPENDER_STEP
    # Side backstay stations: +/-472m .. +/-600m every 32m (5 stations each side)
    for sx in (-1.0, 1.0):
        dist = TOWER_X + SUSPENDER_STEP
        while dist <= ANCHOR_FACE_X - 6.0:
            susp_xs.append(sx * dist)
            dist += SUSPENDER_STEP
    susp_xs.sort()

    # Maintenance safety hand-rope rails sweeping 1.25m above the outer main cables
    for cy_outer in (-17.8, 17.8):
        for span_pts in (
            [Vector((x, cy_outer, eval_main_cable_z(x) + 1.28)) for x in np.linspace(-ANCHOR_FACE_X + 2.0, -TOWER_X - 5.5, 5)],
            [Vector((x, cy_outer, eval_main_cable_z(x) + 1.28)) for x in np.linspace(-TOWER_X + 5.5, TOWER_X - 5.5, 13)],
            [Vector((x, cy_outer, eval_main_cable_z(x) + 1.28)) for x in np.linspace(TOWER_X + 5.5, ANCHOR_FACE_X - 2.0, 5)],
        ):
            for k in range(len(span_pts) - 1):
                _add_angle_strut(bm_susp, span_pts[k], span_pts[k + 1], 0.065)

    for xs in susp_xs:
        zc = eval_main_cable_z(xs)
        tan = eval_main_cable_tangent(xs)

        for cy in CABLE_YS:
            p_c = Vector((xs, cy, zc))
            # Bolted cast-steel cable clamp band wrapping cleanly around the 0.92m main cable!
            _add_smooth_tube(
                bm_bands,
                p_c - tan * 0.56,
                p_c + tan * 0.56,
                CABLE_RADIUS + 0.14,
                CABLE_RADIUS + 0.14,
                segs=6,
                cap=False,
            )

            # Vertical bundled steel suspender cable dropping straight to stiffening truss chord
            if zc > Z_TRUSS_TOP + 1.0:
                _add_smooth_tube(
                    bm_susp,
                    (xs, cy, Z_TRUSS_TOP - 0.15),
                    (xs, cy, zc - 0.45),
                    0.115, 0.115,
                    segs=4,
                    cap=False,
                )

            # Handrail stanchion + ICONIC GWB "NECKLACE OF LIGHTS" pearl-white globe on outer cables!
            if abs(cy) > 17.0:
                _add_angle_strut(bm_bands, (xs, cy, zc + 0.45), (xs, cy, zc + 1.32), 0.07)
                _add_octa_globe(bm_necklace, (xs, cy, zc + 1.56), radius=0.38)

    # Intermediate necklace lantern globes midway between suspender stations for a lush luminous arc!
    for i in range(len(susp_xs) - 1):
        x0, x1 = susp_xs[i], susp_xs[i + 1]
        if abs(x1 - x0) > 36.0:
            continue
        xm = (x0 + x1) * 0.5
        zm = eval_main_cable_z(xm)
        for cy_outer in (-17.8, 17.8):
            _add_octa_globe(bm_necklace, (xm, cy_outer, zm + 1.52), radius=0.35)

    _finish_bmesh(bm_susp, "GWB_Vertical_Suspender_Ropes", mats["cable_steel"], smooth=True, uv_scale=0.30, uv_mode="seamless")
    _finish_bmesh(bm_bands, "GWB_Cable_Bands_And_Sockets", mats["dark_steel"], smooth=True, uv_scale=0.20, uv_mode="seamless")
    _finish_bmesh(bm_necklace, "GWB_Necklace_Of_Lights", mats["necklace_glow"], smooth=True, uv_scale=0.5, uv_mode="seamless")


# ---------------------------------------------------------------------------
# 4. Double-Deck Grey Steel Warren Truss Highway (1,300m Long, 36m Wide!)
# ---------------------------------------------------------------------------
def build_double_deck_truss_highway(mats):
    bm_truss = bmesh.new()
    bm_slabs = bmesh.new()  # Crisp flat-shaded continuous walkways & median barrier (tiny vertex count!)
    bm_dark = bmesh.new()
    bm_asphalt = bmesh.new()
    bm_lights = bmesh.new()

    x_start = -ANCHOR_FACE_X - 2.0
    x_end = ANCHOR_FACE_X + 2.0
    x_road_start = -HALF_SPAN_X
    x_road_end = HALF_SPAN_X
    truss_len = x_end - x_start
    road_len = x_road_end - x_road_start

    # A. Continuous Longitudinal Stiffening Truss Chords, Crisp Walkways & Barriers
    for sy in (-1.0, 1.0):
        yo = sy * TRUSS_OUTER_Y
        yi = sy * TRUSS_INNER_Y
        _add_box(bm_slabs, (0.0, yo, Z_TRUSS_TOP - 0.35), (truss_len, 0.88, 0.82))
        _add_box(bm_slabs, (0.0, yo, Z_TRUSS_BOT + 0.35), (truss_len, 0.88, 0.82))
        _add_box(bm_dark, (0.0, yi, Z_UPPER_DECK - 0.68), (truss_len, 0.72, 0.96))
        _add_box(bm_dark, (0.0, yi, Z_LOWER_DECK - 0.72), (truss_len, 0.72, 0.92))

        _add_box(bm_slabs, (0.0, sy * 16.5, Z_UPPER_DECK + 0.16), (road_len, 2.95, 0.36))
        _add_box(bm_dark, (0.0, sy * 14.85, Z_UPPER_DECK + 0.56), (road_len, 0.58, 1.12))
        _add_box(bm_slabs, (0.0, sy * 17.90, Z_PARAPET_TOP), (truss_len, 0.22, 0.20))
        _add_box(bm_slabs, (0.0, sy * 17.90, Z_PARAPET_TOP - 0.68), (truss_len, 0.16, 0.14))
        _add_box(bm_dark, (0.0, sy * 17.90, Z_UPPER_DECK + 0.55), (truss_len, 0.28, 0.42))
        _add_box(bm_dark, (0.0, sy * 13.35, Z_LOWER_DECK + 0.52), (road_len, 0.68, 1.04))

    _add_chamfered_block(bm_slabs, (0.0, 0.0, Z_UPPER_DECK + 0.52), (road_len, 0.92, 1.04), bevel=0.14)
    _add_box(bm_dark, (0.0, 0.0, Z_LOWER_DECK + 0.48), (road_len, 0.85, 0.96))
    _add_box(bm_dark, (0.0, 0.0, Z_UPPER_DECK - 0.48), (road_len, 29.8, 0.82))
    _add_box(bm_dark, (0.0, 0.0, Z_LOWER_DECK - 0.48), (road_len, 27.6, 0.82))

    # B. Modular Warren Steel Truss Web, Vertical Posts, Floorbeams & Wind-Bracing!
    n_bays = int(round(truss_len / TRUSS_BAY))  # 78 crisp 16.1m bays
    actual_bay = truss_len / n_bays
    z_bot = Z_TRUSS_BOT + 0.42
    z_top = Z_TRUSS_TOP - 0.42

    for bi in range(n_bays):
        xa = x_start + bi * actual_bay
        xb = xa + actual_bay

        for sy in (-1.0, 1.0):
            yo = sy * TRUSS_OUTER_Y
            _add_angle_strut(bm_truss, (xa, yo, z_bot), (xa, yo, z_top), 0.36)
            if bi % 2 == 0:
                _add_angle_strut(bm_truss, (xa, yo, z_bot), (xb, yo, z_top), 0.34)
            else:
                _add_angle_strut(bm_truss, (xa, yo, z_top), (xb, yo, z_bot), 0.34)

        # Transverse Plate-Girder Floorbeams, Parapet Stanchions & Underside Wind-Bracing every 32m!
        if bi % 2 == 0:
            for sy in (-1.0, 1.0):
                _add_angle_strut(bm_dark, (xa, sy * 17.90, Z_UPPER_DECK + 0.35), (xa, sy * 17.90, Z_PARAPET_TOP), 0.11)
            _add_box(bm_dark, (xa, 0.0, Z_UPPER_DECK - 1.05), (0.68, TRUSS_OUTER_Y * 2.0, 1.08))
            _add_box(bm_dark, (xa, 0.0, Z_TRUSS_BOT + 0.25), (0.68, TRUSS_OUTER_Y * 2.0, 0.96))

            if bi % 4 == 0:
                xb4 = min(x_end, xa + actual_bay * 4.0)
                if xb4 - xa > 8.0:
                    _add_angle_strut(bm_dark, (xa, -TRUSS_OUTER_Y, z_bot), (xb4, TRUSS_OUTER_Y, z_bot), 0.26)
                    _add_angle_strut(bm_dark, (xa, TRUSS_OUTER_Y, z_bot), (xb4, -TRUSS_OUTER_Y, z_bot), 0.26)

        # Twin-Arm Cobra-Head Highway Streetlights along Central Median (every 64m) + Lower-Deck Tunnel Lights!
        if bi % 4 == 2 and abs(xa) < ANCHOR_FACE_X - 8.0 and abs(abs(xa) - TOWER_X) > 16.0:
            _add_smooth_tube(bm_truss, (xa, 0.0, Z_UPPER_DECK + 1.0), (xa, 0.0, Z_UPPER_DECK + 9.4), 0.18, 0.10, segs=5, cap=False)
            for sy in (-1.0, 1.0):
                _add_angle_strut(bm_truss, (xa, 0.0, Z_UPPER_DECK + 9.15), (xa, sy * 2.4, Z_UPPER_DECK + 9.75), 0.08)
                _add_box(bm_dark, (xa, sy * 2.65, Z_UPPER_DECK + 9.78), (0.48, 0.92, 0.20))
                # Sleek glowing LED luminaire downward panel (4 verts!)
                z_l = Z_UPPER_DECK + 9.65
                v0 = bm_lights.verts.new((xa - 0.18, sy * 2.65 - 0.36, z_l))
                v1 = bm_lights.verts.new((xa + 0.18, sy * 2.65 - 0.36, z_l))
                v2 = bm_lights.verts.new((xa + 0.18, sy * 2.65 + 0.36, z_l))
                v3 = bm_lights.verts.new((xa - 0.18, sy * 2.65 + 0.36, z_l))
                bm_lights.faces.new([v0, v3, v2, v1])
                # Lower-deck expressway soffit tunnel light strip (4 verts!)
                z_t = Z_UPPER_DECK - 1.56
                t0 = bm_lights.verts.new((xa - 1.4, sy * 6.8 - 0.20, z_t))
                t1 = bm_lights.verts.new((xa + 1.4, sy * 6.8 - 0.20, z_t))
                t2 = bm_lights.verts.new((xa + 1.4, sy * 6.8 + 0.20, z_t))
                t3 = bm_lights.verts.new((xa - 1.4, sy * 6.8 + 0.20, z_t))
                bm_lights.faces.new([t0, t3, t2, t1])

    # C. Parametric UV-Mapped Asphalt Highway Surfaces (Upper 8-Lane & Lower 6-Lane!)
    uv_layer_bm = bm_asphalt.loops.layers.uv.new("UVMap")
    road_tiles = 40
    dx_r = road_len / road_tiles

    for z_surf, half_w in ((Z_UPPER_DECK + 0.01, UPPER_ROAD_HALF_W), (Z_LOWER_DECK + 0.01, LOWER_ROAD_HALF_W)):
        for i in range(road_tiles):
            x0 = x_road_start + i * dx_r
            x1 = x0 + dx_r
            v00 = bm_asphalt.verts.new((x0, -half_w, z_surf))
            v10 = bm_asphalt.verts.new((x1, -half_w, z_surf))
            v11 = bm_asphalt.verts.new((x1, half_w, z_surf))
            v01 = bm_asphalt.verts.new((x0, half_w, z_surf))
            f = bm_asphalt.faces.new([v00, v10, v11, v01])
            f.loops[0][uv_layer_bm].uv = (float(i), 0.0)
            f.loops[1][uv_layer_bm].uv = (float(i + 1), 0.0)
            f.loops[2][uv_layer_bm].uv = (float(i + 1), 1.0)
            f.loops[3][uv_layer_bm].uv = (float(i), 1.0)

    _finish_bmesh(bm_truss, "GWB_Double_Deck_Warren_Truss", mats["tower_steel"], smooth=True, uv_scale=0.07, uv_mode="seamless")
    _finish_bmesh(bm_slabs, "GWB_Deck_Walkways_And_Chords", mats["tower_steel"], smooth=False, uv_scale=0.07, uv_mode="box")
    _finish_bmesh(bm_dark, "GWB_Deck_Floorbeams_And_Barriers", mats["dark_steel"], smooth=True, uv_scale=0.08, uv_mode="seamless")
    _finish_bmesh(bm_asphalt, "GWB_Highway_Asphalt_Decks", mats["asphalt"], smooth=False, uv_mode="custom")
    _finish_bmesh(bm_lights, "GWB_Highway_Streetlights_Glow", mats["necklace_glow"], smooth=True, uv_scale=0.2, uv_mode="seamless")


# ---------------------------------------------------------------------------
# Close-Up Diagnostic Camera Render Helper (Optional via env var for inspection)
# ---------------------------------------------------------------------------
def render_closeup_diagnostic(out_png: str):
    """Render a dramatic full-height 3/4 close-up of the East 184m Steel Tower, Crown Beacons, Arched Portal & Truss."""
    scene = bpy.context.scene
    cam_data = bpy.data.cameras.new("CloseupCam")
    cam_data.lens = 35
    cam_data.clip_start = 0.5
    cam_data.clip_end = 5000.0
    cam_obj = bpy.data.objects.new("CloseupCam", cam_data)
    scene.collection.objects.link(cam_obj)
    scene.camera = cam_obj

    target = Vector((TOWER_X + 12.0, 0.0, 102.0))
    cam_obj.location = Vector((TOWER_X - 205.0, -215.0, 128.0))
    cam_obj.rotation_euler = (target - cam_obj.location).to_track_quat("-Z", "Y").to_euler()

    scene.render.resolution_x = 768
    scene.render.resolution_y = 576
    scene.render.filepath = out_png
    bpy.ops.render.render(write_still=True)


# ---------------------------------------------------------------------------
# Main Build & Verification Pipeline
# ---------------------------------------------------------------------------
def main():
    clear_scene()
    mats = build_materials()

    build_twin_steel_towers(mats)
    build_piers_and_anchorages(mats)
    build_cables_suspenders_and_necklace(mats)
    build_double_deck_truss_highway(mats)

    min_v = Vector((1e9, 1e9, 1e9))
    max_v = Vector((-1e9, -1e9, -1e9))
    total_tris = 0
    total_verts = 0
    mesh_count = 0
    for obj in sorted(bpy.context.scene.objects, key=lambda o: o.name):
        if obj.type != "MESH":
            continue
        mesh_count += 1
        for c in obj.bound_box:
            wc = obj.matrix_world @ Vector(c)
            min_v.x = min(min_v.x, wc.x)
            min_v.y = min(min_v.y, wc.y)
            min_v.z = min(min_v.z, wc.z)
            max_v.x = max(max_v.x, wc.x)
            max_v.y = max(max_v.y, wc.y)
            max_v.z = max(max_v.z, wc.z)
        tris = sum(max(1, len(p.vertices) - 2) for p in obj.data.polygons)
        verts = len(obj.data.vertices)
        total_tris += tris
        total_verts += verts
        print(f"  [MESH] {obj.name:38s} | Verts={verts:6d} | Tris={tris:6d}")

    ext = max_v - min_v
    print(
        f"[GW BRIDGE BBOX] X=[{min_v.x:.2f}, {max_v.x:.2f}] ({ext.x:.2f}m) | "
        f"Y=[{min_v.y:.2f}, {max_v.y:.2f}] ({ext.y:.2f}m) | "
        f"Z=[{min_v.z:.2f}, {max_v.z:.2f}] ({ext.z:.2f}m) | "
        f"Meshes={mesh_count} | Verts={total_verts} | Tris={total_tris}"
    )

    out_glb = r"C:\Users\roese\Documents\Modding\super-hero-new-york\public\assets\landmarks\gw_bridge.glb"
    render_png = r"C:\Users\roese\Documents\Modding\super-hero-new-york\blender_assets\renders\gw_bridge.png"

    join_by_material_or_export(out_glb, render_png=render_png)

    closeup_png = os.environ.get("GWB_CLOSEUP_PNG")
    if closeup_png:
        os.makedirs(os.path.dirname(closeup_png), exist_ok=True)
        render_closeup_diagnostic(closeup_png)
        print(f"[CLOSEUP OK] {closeup_png}")


if __name__ == "__main__":
    main()
