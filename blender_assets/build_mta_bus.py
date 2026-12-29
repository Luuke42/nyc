"""
Film-Reference 1:1 NYC MTA City Transit Bus (New Flyer Xcelsior XD40/XDE40)
for Super Hero New York (Blender 5.3 Headless).

Exact 1:1 Real-World Dimensions (Blender Z-up -> Three.js Y-up via glTF):
  - Length: 12.20 m along Y (Y = -6.10 rear bumper to Y = +6.10 front bumper)
  - Width:   2.58 m along X (X = -1.29 driver left to X = +1.29 curbside right; mirrors +-1.56m)
  - Height:  3.25 m along Z (Z = 0.000 tire contact patch to Z = 3.25 rooftop HVAC pods)
  - Facing:  +Y forward in Blender (-Z forward in Three.js), +X curbside (entry/exit doors), -X driver side.

Features:
  - Sculpted modern New Flyer Xcelsior curved front nose, raked panoramic windshield,
    aerodynamic canted roofline crown, and multi-layered rear engine cap (watertight corners)
  - Authentic modern NYC MTA livery: gloss white upper body & roof, bold MTA Blue lower
    skirt & sweeping racing stripe with sky-cyan highlight, dark charcoal wrap-around
    bumpers & continuous flush window belt, crisp MTA New York City Bus roundel & NYC plates
  - True recessed semicircular wheel-arch cutouts with inner wheel wells, rubber fender
    flares, mudflaps, and 4 heavy-duty 32-segment lathe-revolved tires with dedicated
    radial tread/sidewall UVs (convex front steer hubs + deep-dish rear drive hubs with 10 lug nuts)
  - Glowing amber dot-matrix LED front destination matrix ('M5 MIDTOWN'), plus curbside
    and rear 'M5' LED route signs
  - Flush dark-tinted automotive passenger windows with sky reflection gradient & upper
    transom bars, curbside twin front entry & mid exit folding doors, driver sliding window
  - Rooftop white aerodynamic HVAC pods with recessed condenser fan grilles, roof fairing
    shrouds, emergency escape hatches, GPS shark-fin antenna & LED clearance marker lights
  - Quad LED projector headlights, vertical stacked LED taillights, twin pantograph
    windshield wipers, and asymmetric heated transit side mirrors
"""

import json
import math
import os
import struct
import sys

sys.path.insert(0, r"C:\Users\roese\Documents\Modding\super-hero-new-york\blender_assets")

import bmesh
import bpy
import numpy as np
from mathutils import Euler, Matrix, Vector
from _common import (
    _ensure_box_uv,
    _height_to_normal_rgba,
    clear_scene,
    join_by_material_or_export,
    make_pbr_material,
)

OUT_GLB = r"C:\Users\roese\Documents\Modding\super-hero-new-york\public\assets\props\mta_bus.glb"
RENDER_PNG = r"C:\Users\roese\Documents\Modding\super-hero-new-york\blender_assets\renders\mta_bus.png"

# =============================================================================
# 1:1 METER GEOMETRY CONSTANTS (NEW FLYER XCELSIOR 40' NYC MTA)
# =============================================================================
HALF_L = 6.10          # Total length = 12.20 m (bumper to bumper)
BODY_HALF_L = 5.98     # Main sculpted body shell length = 11.96 m
HALF_W = 1.29          # Total body width = 2.58 m
ROOF_CROWN_Z = 2.94    # Main roof crown height
ROOF_SHOULDER_Z = 2.66 # Top of vertical side wall before curved roof cant-rail
ROOF_TOP_HW = 1.12     # Half-width at top of curved roof cant-rail

Y_FRONT_AXLE = 3.92    # Front steer axle
Y_REAR_AXLE = -3.28    # Rear drive axle (7.20 m wheelbase)
TIRE_RADIUS = 0.50     # 1.00 m OD transit tire (305/70R22.5), center at Z = 0.50 -> Z=0 ground!
ARCH_RADIUS = 0.585    # Semicircular wheel-arch opening radius

Z_SKIRT_FRONT = 0.34   # Low-floor kneeling skirt ground clearance
Z_SKIRT_REAR = 0.44    # Rear departure-angle skirt clearance
Z_BLUE_TOP = 0.84      # Top of bold MTA Blue lower skirt
Z_STRIPE_BOT = 0.90    # Bottom of MTA Blue racing stripe
Z_STRIPE_TOP = 1.02    # Top of MTA Blue racing stripe
Z_BELT_BOT = 1.14      # Bottom of dark charcoal flush window belt
Z_BELT_TOP = 2.40      # Top of dark charcoal flush window belt


# =============================================================================
# PARAMETRIC SURFACE HELPERS (CURVED FRONT / REAR / ROOF)
# =============================================================================

def skirt_bot_z(y: float) -> float:
    """Low-floor transit skirt bottom height with subtle rear departure slope."""
    if y >= -4.10:
        return Z_SKIRT_FRONT
    t = max(0.0, min(1.0, (-4.10 - y) / (BODY_HALF_L - 4.10)))
    return Z_SKIRT_FRONT + (Z_SKIRT_REAR - Z_SKIRT_FRONT) * (t * t * (3.0 - 2.0 * t))


def wheel_arch_z(y: float) -> float:
    """Height of semicircular wheel-arch cutout at longitudinal coordinate y (or -1 if outside)."""
    z_max = -1.0
    for ya in (Y_FRONT_AXLE, Y_REAR_AXLE):
        dy = abs(y - ya)
        if dy < ARCH_RADIUS - 1e-4:
            za = TIRE_RADIUS + math.sqrt(max(0.0, ARCH_RADIUS * ARCH_RADIUS - dy * dy))
            if za > z_max:
                z_max = za
    return z_max


def body_half_w_at_z(z: float) -> float:
    """Cross-sectional half-width of bus shell at height z (sleek curved roof shoulder)."""
    if z <= ROOF_SHOULDER_Z:
        if z < 0.52:
            t = max(0.0, min(1.0, (0.52 - z) / 0.18))
            return HALF_W - 0.022 * (t * t)
        return HALF_W
    t = max(0.0, min(1.0, (z - ROOF_SHOULDER_Z) / (ROOF_CROWN_Z - ROOF_SHOULDER_Z)))
    ang = t * (math.pi * 0.5)
    return ROOF_TOP_HW + (HALF_W - ROOF_TOP_HW) * math.cos(ang)


def front_y_at(x: float, z: float) -> float:
    """
    Smooth parametric New Flyer Xcelsior front fascia Y-surface:
    combines aerodynamic vertical rake (windshield + brow) with curved plan bow & rounded corners.
    """
    profile = [
        (0.34, 5.92),
        (0.56, 5.99),
        (0.74, 6.01),
        (1.12, 6.00),  # Windshield sill
        (1.75, 5.92),  # Mid windshield
        (2.38, 5.83),  # Top of windshield
        (2.74, 5.73),  # Top of LED destination brow
        (2.86, 5.61),  # Curved upper brow roll
        (2.94, 5.38),  # Blends cleanly into roof crown
    ]
    if z <= profile[0][0]:
        y_c = profile[0][1]
    elif z >= profile[-1][0]:
        y_c = profile[-1][1]
    else:
        y_c = profile[-1][1]
        for i in range(len(profile) - 1):
            z0, y0 = profile[i]
            z1, y1 = profile[i + 1]
            if z0 <= z <= z1:
                t = (z - z0) / max(z1 - z0, 1e-6)
                y_c = y0 + (y1 - y0) * t
                break

    hw = max(0.25, body_half_w_at_z(z))
    u = min(1.0, abs(x) / hw)
    bow = 0.065 * (u ** 2)
    corner = 0.24 * (max(0.0, (u - 0.72) / 0.28) ** 2.15)
    top_fade = 1.0 - 0.45 * max(0.0, (z - 2.74) / 0.20)
    return y_c - (bow + corner * top_fade)


def rear_y_at(x: float, z: float) -> float:
    """Smooth parametric rear engine cap Y-surface with rounded corner pillars & roof crown."""
    profile = [
        (0.44, -5.94),
        (0.74, -5.99),
        (1.50, -5.99),
        (2.40, -5.96),
        (2.76, -5.89),
        (2.88, -5.78),
        (2.94, -5.56),
    ]
    if z <= profile[0][0]:
        y_c = profile[0][1]
    elif z >= profile[-1][0]:
        y_c = profile[-1][1]
    else:
        y_c = profile[-1][1]
        for i in range(len(profile) - 1):
            z0, y0 = profile[i]
            z1, y1 = profile[i + 1]
            if z0 <= z <= z1:
                t = (z - z0) / max(z1 - z0, 1e-6)
                y_c = y0 + (y1 - y0) * t
                break

    hw = max(0.25, body_half_w_at_z(z))
    u = min(1.0, abs(x) / hw)
    bow = 0.035 * (u ** 2)
    corner = 0.20 * (max(0.0, (u - 0.76) / 0.24) ** 2.1)
    top_fade = 1.0 - 0.40 * max(0.0, (z - 2.76) / 0.18)
    return y_c + (bow + corner * top_fade)


# =============================================================================
# COMPACT HIGH-CONTRAST PROCEDURAL PBR MATERIAL & BITMAP TEXTURE SYSTEM
# =============================================================================

_FONT_5X7 = {
    "M": ["10001", "11011", "10101", "10101", "10001", "10001", "10001"],
    "I": ["111",   "010",   "010",   "010",   "010",   "010",   "111"],
    "D": ["11110", "10001", "10001", "10001", "10001", "10001", "11110"],
    "T": ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
    "O": ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
    "W": ["10001", "10001", "10001", "10101", "10101", "11011", "10001"],
    "N": ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
    "A": ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
    "B": ["11110", "10001", "10001", "11110", "10001", "10001", "11110"],
    "C": ["01110", "10001", "10000", "10000", "10000", "10001", "01110"],
    "E": ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
    "G": ["01110", "10001", "10000", "10111", "10001", "10001", "01110"],
    "K": ["10001", "10010", "10100", "11000", "10100", "10010", "10001"],
    "R": ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
    "S": ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
    "U": ["10001", "10001", "10001", "10001", "10001", "10001", "01110"],
    "Y": ["10001", "10001", "01010", "00100", "00100", "00100", "00100"],
    "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
    "2": ["01110", "10001", "00001", "00110", "01000", "10000", "11111"],
    "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
    "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
    "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
    " ": ["00",    "00",    "00",    "00",    "00",    "00",    "00"],
}


def _overwrite_packed_image(img_name: str, rgba: np.ndarray):
    img = bpy.data.images.get(img_name)
    if img is None:
        return
    h, w, _ = rgba.shape
    if img.size[0] != w or img.size[1] != h:
        img.scale(w, h)
    img.pixels.foreach_set(np.clip(rgba, 0.0, 1.0).ravel())
    img.pack()


def _share_albedo_as_emission(mat, emi_img_name: str):
    """Reuse albedo texture directly as emission source so glTF packs ONE PNG instead of duplicates."""
    nt = mat.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    if not bsdf:
        return
    alb_tex = None
    emi_tex = None
    for n in nt.nodes:
        if n.type == "TEX_IMAGE" and n.image:
            if n.image.name.endswith("_alb"):
                alb_tex = n
            elif n.image.name == emi_img_name:
                emi_tex = n
    if alb_tex and emi_tex:
        em_in = bsdf.inputs.get("Emission Color") or bsdf.inputs.get("Emission")
        if em_in:
            for lk in list(em_in.links):
                nt.links.remove(lk)
            nt.links.new(alb_tex.outputs["Color"], em_in)
        nt.nodes.remove(emi_tex)
        img = bpy.data.images.get(emi_img_name)
        if img and img.users == 0:
            bpy.data.images.remove(img)


def _rasterize_text_grid(text: str):
    cols = []
    for ch in text:
        glyph = _FONT_5X7.get(ch.upper(), _FONT_5X7[" "])
        w = len(glyph[0])
        for c in range(w):
            cols.append([1 if glyph[r][c] == "1" else 0 for r in range(7)])
        cols.append([0] * 7)
    if cols:
        cols.pop()
    return np.array(cols, dtype=np.float32).T  # shape (7, N)


def _bake_smooth_paint_maps(mat_name: str, rgb, roughness: float, panel_seam: bool = False, tex_size: int = 256):
    """Silky automotive clearcoat paint maps (subtle panel articulation, zero harsh creases)."""
    S = tex_size
    yy, xx = np.mgrid[0:S, 0:S].astype(np.float32)
    u = xx / S
    v = yy / S

    if panel_seam:
        su = (np.minimum(u, 1.0 - u) < 0.006).astype(np.float32)
        seam = su * 0.55
    else:
        seam = np.zeros((S, S), dtype=np.float32)

    sheen = np.round((0.985 + 0.015 * np.sin(u * 2.0 * math.pi) * np.cos(v * 2.0 * math.pi)) * 16.0) / 16.0
    alb = np.ones((S, S, 4), dtype=np.float32)
    for c in range(3):
        alb[..., c] = np.clip(rgb[c] * sheen * (1.0 - 0.07 * seam), 0.0, 1.0)

    rgh = np.full((S, S, 4), roughness, dtype=np.float32)
    rgh[..., :3] = np.clip(roughness + 0.14 * seam, 0.08, 0.85)[..., None]
    rgh[..., 3] = 1.0

    height = 0.70 - 0.25 * seam
    nrm = _height_to_normal_rgba(height, strength=0.8)

    _overwrite_packed_image(f"{mat_name}_alb", alb)
    _overwrite_packed_image(f"{mat_name}_rgh", rgh)
    _overwrite_packed_image(f"{mat_name}_nrm", nrm)


def _bake_charcoal_trim_maps(mat_name: str, tex_size: int = 256):
    """Matte dark charcoal automotive polyurethane bumpers, window belt & molded louver texture."""
    S = tex_size
    yy, xx = np.mgrid[0:S, 0:S].astype(np.float32)
    v = yy / S

    rib = np.round((0.5 + 0.5 * np.sin(v * 24.0 * math.pi)) * 8.0) / 8.0
    base = np.array([0.075, 0.082, 0.095], dtype=np.float32)
    alb = np.ones((S, S, 4), dtype=np.float32)
    for c in range(3):
        alb[..., c] = np.clip(base[c] * (0.92 + 0.14 * rib), 0.0, 1.0)

    rgh = np.full((S, S, 4), 0.54, dtype=np.float32)
    rgh[..., :3] = np.clip(0.50 + 0.10 * (1.0 - rib), 0.30, 0.85)[..., None]
    rgh[..., 3] = 1.0

    height = 0.50 + 0.10 * rib
    nrm = _height_to_normal_rgba(height, strength=1.0)

    _overwrite_packed_image(f"{mat_name}_alb", alb)
    _overwrite_packed_image(f"{mat_name}_rgh", rgh)
    _overwrite_packed_image(f"{mat_name}_nrm", nrm)


def _bake_tinted_glass_maps(mat_name: str, tex_size: int = 256):
    """Sleek reflective dark-tinted automotive transit glass with crisp sky-horizon sheen."""
    S = tex_size
    yy, xx = np.mgrid[0:S, 0:S].astype(np.float32)
    u = xx / S
    v = yy / S

    # Automotive tinted blue-slate reflection gradient + subtle interior vertical stanchion hint
    sky_grad = np.round((0.60 + 0.65 * v) * 20.0) / 20.0
    horizon = np.exp(-((v - 0.58) / 0.15) ** 2) * 0.28
    upper_gleam = np.exp(-((v - 0.86) / 0.10) ** 2) * 0.22
    stanchion = np.exp(-((((u * 3.0) % 1.0) - 0.5) / 0.035) ** 2) * 0.12
    alb = np.ones((S, S, 4), dtype=np.float32)
    alb[..., 0] = np.clip(0.055 * sky_grad + horizon * 0.09 + upper_gleam * 0.14 + stanchion * 0.04, 0.0, 1.0)
    alb[..., 1] = np.clip(0.095 * sky_grad + horizon * 0.14 + upper_gleam * 0.20 + stanchion * 0.06, 0.0, 1.0)
    alb[..., 2] = np.clip(0.145 * sky_grad + horizon * 0.20 + upper_gleam * 0.26 + stanchion * 0.08, 0.0, 1.0)

    rgh = np.full((S, S, 4), 0.05, dtype=np.float32)
    rgh[..., 3] = 1.0
    nrm = _height_to_normal_rgba(np.full((S, S), 0.5, dtype=np.float32), strength=0.3)

    _overwrite_packed_image(f"{mat_name}_alb", alb)
    _overwrite_packed_image(f"{mat_name}_rgh", rgh)
    _overwrite_packed_image(f"{mat_name}_nrm", nrm)


def _bake_tire_rubber_maps(mat_name: str, tex_size: int = 256):
    """
    Split transit tire texture (paired with exact lathe tire UVs!):
      - Left half (u in [0.00, 0.50]): Clean vulcanized sidewall rubber with subtle concentric bead ring!
      - Right half (u in [0.50, 1.00]): Heavy-duty directional transit tread ribs & transverse sipes!
    """
    S = tex_size
    yy, xx = np.mgrid[0:S, 0:S].astype(np.float32)
    u = xx / S
    v = yy / S

    in_tread = (u >= 0.50).astype(np.float32)
    ut = np.clip((u - 0.50) * 2.0, 0.0, 1.0)
    us = np.clip(u * 2.0, 0.0, 1.0)

    # Sidewall: clean subtle molded concentric curb-guard rib (zero horizontal bars!)
    sw_rib = np.exp(-((us - 0.42) / 0.09) ** 2) * 0.35 + np.exp(-((us - 0.78) / 0.05) ** 2) * 0.20

    # Tread: circumferential rain channels + heavy transverse transit lugs
    groove = (np.abs(((ut * 4.0) % 1.0) - 0.5) < 0.09).astype(np.float32)
    lug = (np.sin(v * 40.0 * math.pi + np.floor(ut * 4.0) * 0.85) > -0.30).astype(np.float32)
    tread_h = (1.0 - groove) * (0.30 + 0.70 * lug)

    height = (1.0 - in_tread) * (0.45 + 0.20 * sw_rib) + in_tread * (0.20 + 0.72 * tread_h)

    alb = np.ones((S, S, 4), dtype=np.float32)
    base = np.array([0.052, 0.055, 0.060], dtype=np.float32)
    shade = (1.0 - in_tread) * (0.90 + 0.14 * sw_rib) + in_tread * (0.72 + 0.38 * tread_h)
    for c in range(3):
        alb[..., c] = np.clip(base[c] * shade, 0.0, 1.0)

    rgh = np.full((S, S, 4), 0.78, dtype=np.float32)
    rgh[..., :3] = np.clip(0.84 - 0.10 * height, 0.58, 0.94)[..., None]
    rgh[..., 3] = 1.0

    nrm = _height_to_normal_rgba(height, strength=2.4)

    _overwrite_packed_image(f"{mat_name}_alb", alb)
    _overwrite_packed_image(f"{mat_name}_rgh", rgh)
    _overwrite_packed_image(f"{mat_name}_nrm", nrm)


def _bake_brushed_steel_maps(mat_name: str, tex_size: int = 256):
    """Forged Alcoa aluminum / brushed stainless transit rims & trim."""
    S = tex_size
    yy, xx = np.mgrid[0:S, 0:S].astype(np.float32)
    u = xx / S

    streak = np.round((0.5 + 0.5 * np.sin(u * 36.0 * math.pi)) * 8.0) / 8.0
    alb = np.ones((S, S, 4), dtype=np.float32)
    alb[..., 0] = 0.78 + 0.07 * streak
    alb[..., 1] = 0.81 + 0.07 * streak
    alb[..., 2] = 0.85 + 0.07 * streak

    rgh = np.full((S, S, 4), 0.22, dtype=np.float32)
    rgh[..., :3] = np.clip(0.18 + 0.08 * (1.0 - streak), 0.12, 0.38)[..., None]
    rgh[..., 3] = 1.0

    nrm = _height_to_normal_rgba(0.45 + 0.12 * streak, strength=0.8)

    _overwrite_packed_image(f"{mat_name}_alb", alb)
    _overwrite_packed_image(f"{mat_name}_rgh", rgh)
    _overwrite_packed_image(f"{mat_name}_nrm", nrm)


def _bake_led_destination_maps(mat, mat_name: str, tex_size: int = 256):
    """
    Razor-sharp glowing amber Luminator dot-matrix LED destination display:
      - Upper half (v in [0.54, 0.96]): 'M5  MIDTOWN' (exact 1:1 circular LED dots with clean margins!)
      - Lower half (v in [0.06, 0.46]): 'M5' (bold curbside & rear route number display!)
    """
    S = tex_size
    yy, xx = np.mgrid[0:S, 0:S].astype(np.float32)

    rgb = np.zeros((S, S, 3), dtype=np.float32)
    rgb[..., 0] = 0.025
    rgb[..., 1] = 0.022
    rgb[..., 2] = 0.018

    amber_core = np.array([1.00, 0.74, 0.10], dtype=np.float32)
    amber_halo = np.array([1.00, 0.48, 0.01], dtype=np.float32)

    def _stamp_led_band(text: str, y_center: float, dx: float, dy: float, dot_rx: float, dot_ry: float):
        grid = _rasterize_text_grid(text)
        nrows, ncols = grid.shape
        total_w = ncols * dx
        total_h = nrows * dy
        x0 = (S - total_w) * 0.5
        y_top = y_center + total_h * 0.5

        for r in range(nrows):
            cy = y_top - (r + 0.5) * dy
            for c in range(ncols):
                cx = x0 + (c + 0.5) * dx
                dist2 = ((xx - cx) / dot_rx) ** 2 + ((yy - cy) / dot_ry) ** 2
                if grid[r, c] > 0.5:
                    core = np.exp(-dist2 * 1.45)
                    halo = np.exp(-dist2 * 0.36) * 0.52
                    rgb[..., 0] = np.maximum(rgb[..., 0], np.clip(amber_core[0] * core + amber_halo[0] * halo, 0, 1))
                    rgb[..., 1] = np.maximum(rgb[..., 1], np.clip(amber_core[1] * core + amber_halo[1] * halo, 0, 1))
                    rgb[..., 2] = np.maximum(rgb[..., 2], np.clip(amber_core[2] * core + amber_halo[2] * halo, 0, 1))
                else:
                    unlit = np.exp(-dist2 * 1.8) * 0.035
                    rgb[..., 0] = np.maximum(rgb[..., 0], 0.025 + unlit * 0.9)
                    rgb[..., 1] = np.maximum(rgb[..., 1], 0.022 + unlit * 0.65)
                    rgb[..., 2] = np.maximum(rgb[..., 2], 0.018 + unlit * 0.3)

    # Upper band: 'M5  MIDTOWN' nicely centered with comfortable margins inside black LED bezel
    _stamp_led_band("M5  MIDTOWN", y_center=S * 0.75, dx=4.05, dy=10.2, dot_rx=1.48, dot_ry=3.6)

    # Lower band: 'M5' for curbside & rear LED signs
    _stamp_led_band("M5", y_center=S * 0.25, dx=16.0, dy=11.2, dot_rx=5.3, dot_ry=3.9)

    rgb = np.round(np.clip(rgb, 0.0, 1.0) * 20.0) / 20.0

    alb = np.ones((S, S, 4), dtype=np.float32)
    alb[..., :3] = rgb
    rgh = np.full((S, S, 4), 0.14, dtype=np.float32)
    rgh[..., 3] = 1.0
    nrm = _height_to_normal_rgba(np.full((S, S), 0.5, dtype=np.float32), strength=0.4)

    _overwrite_packed_image(f"{mat_name}_alb", alb)
    _overwrite_packed_image(f"{mat_name}_rgh", rgh)
    _overwrite_packed_image(f"{mat_name}_nrm", nrm)
    _share_albedo_as_emission(mat, f"{mat_name}_emi")


def _bake_livery_graphics_atlas(mat_name: str, tex_size: int = 256):
    """
    Crisp NYC MTA Graphic Atlas (256x256):
      - Upper half (v in [0.50, 1.00]): MTA Blue roundel + 'NEW YORK CITY BUS' + racing bars
      - Lower-left (u<0.5, v<0.5): NYC Empire Gold license plate ('BG 4821')
      - Lower-right (u>=0.5, v<0.5): Blue Wheelchair Accessibility Emblem
    """
    S = tex_size
    yy, xx = np.mgrid[0:S, 0:S].astype(np.float32)
    u = xx / S
    v = yy / S

    alb = np.ones((S, S, 4), dtype=np.float32)
    alb[..., :3] = np.array([0.94, 0.95, 0.97], dtype=np.float32)

    mta_blue = np.array([0.015, 0.19, 0.68], dtype=np.float32)
    mta_cyan = np.array([0.05, 0.58, 0.95], dtype=np.float32)
    navy = np.array([0.03, 0.08, 0.24], dtype=np.float32)
    plate_gold = np.array([0.95, 0.72, 0.08], dtype=np.float32)
    white = np.array([0.96, 0.97, 0.99], dtype=np.float32)

    def _draw_pixel_text(text: str, x_start: float, y_top: float, sx: float, sy: float, color):
        grid = _rasterize_text_grid(text)
        nrows, ncols = grid.shape
        for r in range(nrows):
            y0 = max(0, min(S, int(round(y_top - (r + 1) * sy))))
            y1 = max(0, min(S, int(round(y_top - r * sy))))
            for c in range(ncols):
                if grid[r, c] > 0.5:
                    x0 = max(0, min(S, int(round(x_start + c * sx))))
                    x1 = max(0, min(S, int(round(x_start + (c + 1) * sx))))
                    alb[y0:y1, x0:x1, :3] = color

    cx_r, cy_r = 0.13, 0.75
    r_ell = np.sqrt(((u - cx_r) / 0.062) ** 2 + ((v - cy_r) / 0.185) ** 2)
    in_roundel = (v >= 0.50) & (r_ell <= 1.0)
    alb[in_roundel, :3] = mta_blue
    _draw_pixel_text("MTA", x_start=S * 0.083, y_top=S * 0.815, sx=1.45, sy=4.6, color=white)
    _draw_pixel_text("NEW YORK CITY BUS", x_start=S * 0.225, y_top=S * 0.875, sx=1.95, sy=5.2, color=navy)
    alb[(v >= 0.625) & (v <= 0.665) & (u >= 0.225) & (u <= 0.95), :3] = mta_blue
    alb[(v >= 0.575) & (v <= 0.605) & (u >= 0.225) & (u <= 0.95), :3] = mta_cyan

    in_plate = (u < 0.50) & (v < 0.50)
    alb[in_plate, :3] = plate_gold
    alb[(u >= 0.02) & (u <= 0.48) & (v >= 0.36) & (v <= 0.47), :3] = navy
    alb[in_plate & ((u < 0.025) | (u > 0.475) | (v < 0.03) | (v > 0.47)), :3] = navy
    _draw_pixel_text("NEW YORK", x_start=S * 0.08, y_top=S * 0.455, sx=1.95, sy=2.8, color=plate_gold)
    _draw_pixel_text("BG 4821", x_start=S * 0.055, y_top=S * 0.315, sx=2.65, sy=7.8, color=navy)

    in_wc = (u >= 0.50) & (v < 0.50)
    alb[in_wc, :3] = white
    alb[(u >= 0.54) & (u <= 0.96) & (v >= 0.04) & (v <= 0.46), :3] = mta_blue
    wx, wy = (u - 0.72) / 0.11, (v - 0.18) / 0.11
    wr = np.sqrt(wx * wx + wy * wy)
    wheel_ring = in_wc & (wr >= 0.68) & (wr <= 1.02) & (wy < 0.55)
    head = in_wc & (np.sqrt(((u - 0.71) / 0.035) ** 2 + ((v - 0.37) / 0.035) ** 2) <= 1.0)
    back = in_wc & (u >= 0.695) & (u <= 0.735) & (v >= 0.22) & (v <= 0.335)
    seat = in_wc & (u >= 0.695) & (u <= 0.825) & (v >= 0.21) & (v <= 0.25)
    leg = in_wc & (u >= 0.795) & (u <= 0.835) & (v >= 0.11) & (v <= 0.24)
    alb[wheel_ring | head | back | seat | leg, :3] = white

    rgh = np.full((S, S, 4), 0.19, dtype=np.float32)
    rgh[..., 3] = 1.0
    nrm = _height_to_normal_rgba(np.full((S, S), 0.5, dtype=np.float32), strength=0.4)

    _overwrite_packed_image(f"{mat_name}_alb", alb)
    _overwrite_packed_image(f"{mat_name}_rgh", rgh)
    _overwrite_packed_image(f"{mat_name}_nrm", nrm)


def _bake_lens_maps(mat, mat_name: str, base_rgb, rings: bool = False, tex_size: int = 128):
    """Crisp faceted automotive LED headlight/taillight/turn-signal lens maps."""
    S = tex_size
    yy, xx = np.mgrid[0:S, 0:S].astype(np.float32)
    u = xx / S
    v = yy / S

    if rings:
        r = np.sqrt((u - 0.5) ** 2 + (v - 0.5) ** 2)
        pat = 0.80 + 0.20 * np.cos(r * 24.0 * math.pi)
    else:
        pat = 0.74 + 0.26 * (np.sin(u * 12.0 * math.pi) ** 2) * (np.sin(v * 12.0 * math.pi) ** 2)

    pat = np.round(pat * 10.0) / 10.0
    alb = np.ones((S, S, 4), dtype=np.float32)
    for c in range(3):
        alb[..., c] = np.clip(base_rgb[c] * pat, 0.0, 1.0)

    rgh = np.full((S, S, 4), 0.10, dtype=np.float32)
    rgh[..., 3] = 1.0
    nrm = _height_to_normal_rgba(pat * 0.65, strength=1.2)

    _overwrite_packed_image(f"{mat_name}_alb", alb)
    _overwrite_packed_image(f"{mat_name}_rgh", rgh)
    _overwrite_packed_image(f"{mat_name}_nrm", nrm)
    _share_albedo_as_emission(mat, f"{mat_name}_emi")


def build_materials():
    """Build compact, Film-Reference automotive PBR materials via _common.make_pbr_material."""
    mats = {}

    mats["white_body"] = make_pbr_material(
        "mta_white_body", pattern="car_paint",
        base_rgb=(0.94, 0.95, 0.97), roughness=0.17, metallic=0.06, tex_size=256,
    )
    _bake_smooth_paint_maps("mta_white_body", (0.94, 0.95, 0.97), 0.17, panel_seam=False, tex_size=256)

    mats["mta_blue"] = make_pbr_material(
        "mta_blue_livery", pattern="car_paint",
        base_rgb=(0.015, 0.21, 0.72), roughness=0.19, metallic=0.18, tex_size=256,
    )
    _bake_smooth_paint_maps("mta_blue_livery", (0.015, 0.21, 0.72), 0.19, panel_seam=True, tex_size=256)

    mats["mta_cyan"] = make_pbr_material(
        "mta_accent_cyan", pattern="car_paint",
        base_rgb=(0.04, 0.58, 0.96), roughness=0.19, metallic=0.12, tex_size=128,
    )
    _bake_smooth_paint_maps("mta_accent_cyan", (0.04, 0.58, 0.96), 0.19, panel_seam=False, tex_size=128)

    mats["charcoal"] = make_pbr_material(
        "mta_charcoal_trim", pattern="dark_steel",
        base_rgb=(0.075, 0.082, 0.095), roughness=0.54, metallic=0.08, tex_size=256,
    )
    _bake_charcoal_trim_maps("mta_charcoal_trim", tex_size=256)

    mats["glass"] = make_pbr_material(
        "mta_tinted_glass", pattern="car_paint",
        base_rgb=(0.07, 0.12, 0.18), roughness=0.05, metallic=0.22, tex_size=256,
    )
    _bake_tinted_glass_maps("mta_tinted_glass", tex_size=256)

    mats["rubber"] = make_pbr_material(
        "mta_tire_rubber", pattern="dark_steel",
        base_rgb=(0.055, 0.058, 0.064), roughness=0.78, metallic=0.0, tex_size=256,
    )
    _bake_tire_rubber_maps("mta_tire_rubber", tex_size=256)

    mats["steel"] = make_pbr_material(
        "mta_steel_hub", pattern="art_deco_steel",
        base_rgb=(0.79, 0.82, 0.86), roughness=0.20, metallic=0.88, tex_size=256,
    )
    _bake_brushed_steel_maps("mta_steel_hub", tex_size=256)

    mats["led_matrix"] = make_pbr_material(
        "mta_led_matrix", pattern="car_paint",
        base_rgb=(1.0, 0.68, 0.04), roughness=0.14, metallic=0.0,
        emissive_rgb=(1.0, 0.68, 0.04), emissive_strength=4.5, tex_size=256,
    )
    _bake_led_destination_maps(mats["led_matrix"], "mta_led_matrix", tex_size=256)

    mats["graphics"] = make_pbr_material(
        "mta_livery_graphics", pattern="car_paint",
        base_rgb=(0.94, 0.95, 0.97), roughness=0.19, metallic=0.04, tex_size=256,
    )
    _bake_livery_graphics_atlas("mta_livery_graphics", tex_size=256)

    mats["headlight"] = make_pbr_material(
        "mta_headlight_led", pattern="car_paint",
        base_rgb=(0.96, 0.98, 1.0), roughness=0.10, metallic=0.05,
        emissive_rgb=(0.96, 0.98, 1.0), emissive_strength=5.5, tex_size=128,
    )
    _bake_lens_maps(mats["headlight"], "mta_headlight_led", (0.96, 0.98, 1.0), rings=True, tex_size=128)

    mats["taillight"] = make_pbr_material(
        "mta_taillight_red", pattern="car_paint",
        base_rgb=(0.95, 0.05, 0.04), roughness=0.12, metallic=0.05,
        emissive_rgb=(1.0, 0.07, 0.04), emissive_strength=4.2, tex_size=128,
    )
    _bake_lens_maps(mats["taillight"], "mta_taillight_red", (0.95, 0.05, 0.04), rings=False, tex_size=128)

    mats["amber_light"] = make_pbr_material(
        "mta_marker_amber", pattern="car_paint",
        base_rgb=(0.98, 0.56, 0.02), roughness=0.12, metallic=0.05,
        emissive_rgb=(1.0, 0.58, 0.03), emissive_strength=3.6, tex_size=128,
    )
    _bake_lens_maps(mats["amber_light"], "mta_marker_amber", (0.98, 0.56, 0.02), rings=False, tex_size=128)

    return mats


# =============================================================================
# BMESH CREATION & LEAN-VERTEX GEOMETRY HELPERS
# =============================================================================

def _assign_seamfree_uv(obj, scale: float = 0.22):
    """Continuous seam-free UV mapping that prevents glTF vertex splitting across smooth meshes."""
    me = obj.data
    if not me.uv_layers:
        me.uv_layers.new(name="UVMap")
    uv_layer = me.uv_layers.active.data
    verts = me.vertices
    for poly in me.polygons:
        for li in poly.loop_indices:
            v = verts[me.loops[li].vertex_index].co
            uv_layer[li].uv = ((v.x + v.y) * scale, v.z * scale)


def create_mesh_obj(
    name: str,
    bm: bmesh.types.BMesh,
    mat,
    smooth: bool = False,
    uv_scale: float = 0.22,
    custom_uv: bool = False,
    seamfree_uv: bool = False,
):
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    obj = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(obj)
    if mat is not None:
        obj.data.materials.append(mat)
    if smooth:
        for p in obj.data.polygons:
            p.use_smooth = True
    if custom_uv:
        pass
    elif seamfree_uv:
        _assign_seamfree_uv(obj, uv_scale)
    else:
        _ensure_box_uv(obj, uv_scale)
    obj.data.update()
    return obj


def bm_add_beveled_box(bm: bmesh.types.BMesh, center, size, bevel: float = 0.015, segs: int = 1, rot_euler=(0.0, 0.0, 0.0)):
    """Add a crisp beveled (or chamfered) box directly into an existing bmesh."""
    sub = bmesh.new()
    bmesh.ops.create_cube(sub, size=1.0)
    bmesh.ops.scale(sub, vec=Vector(size), verts=sub.verts)
    if bevel > 1e-4 and segs > 0:
        bmesh.ops.bevel(
            sub,
            geom=list(sub.edges),
            offset=min(bevel, min(size) * 0.30),
            segments=segs,
            profile=0.5,
            affect="EDGES",
            clamp_overlap=True,
        )
    rot_m = Euler(rot_euler, "XYZ").to_matrix().to_4x4()
    xform = Matrix.Translation(Vector(center)) @ rot_m
    bmesh.ops.transform(sub, matrix=xform, verts=sub.verts)

    vert_map = {v.index: bm.verts.new(v.co) for v in sub.verts}
    for f in sub.faces:
        try:
            bm.faces.new([vert_map[v.index] for v in f.verts])
        except ValueError:
            pass
    sub.free()


def bm_add_cylinder(bm: bmesh.types.BMesh, center, radius: float, depth: float, segs: int = 24, axis: str = "Z", bevel: float = 0.0):
    sub = bmesh.new()
    bmesh.ops.create_cone(
        sub, cap_ends=True, cap_tris=False, segments=max(6, segs),
        radius1=radius, radius2=radius, depth=depth,
    )
    if bevel > 1e-4:
        rim_edges = [e for e in sub.edges if abs(e.verts[0].co.z - e.verts[1].co.z) < 1e-4]
        if rim_edges:
            bmesh.ops.bevel(
                sub, geom=rim_edges, offset=min(bevel, radius * 0.24, depth * 0.24),
                segments=1, profile=0.5, affect="EDGES", clamp_overlap=True,
            )
    if axis == "X":
        rot = Matrix.Rotation(math.pi * 0.5, 4, "Y")
    elif axis == "Y":
        rot = Matrix.Rotation(math.pi * 0.5, 4, "X")
    else:
        rot = Matrix.Identity(4)
    bmesh.ops.transform(sub, matrix=Matrix.Translation(Vector(center)) @ rot, verts=sub.verts)

    vmap = {v.index: bm.verts.new(v.co) for v in sub.verts}
    for f in sub.faces:
        try:
            bm.faces.new([vmap[v.index] for v in f.verts])
        except ValueError:
            pass
    sub.free()


def bm_add_tube(bm: bmesh.types.BMesh, pts, radius: float, radial_segs: int = 8, cap_ends: bool = True):
    """Sweep a smooth multi-segment circular tube along a 3D polyline."""
    n = len(pts)
    if n < 2:
        return
    pvecs = [Vector(p) for p in pts]
    rings = []
    for i, p in enumerate(pvecs):
        if i == 0:
            tan = (pvecs[1] - pvecs[0]).normalized()
        elif i == n - 1:
            tan = (pvecs[-1] - pvecs[-2]).normalized()
        else:
            tan = (pvecs[i + 1] - pvecs[i - 1]).normalized()
        up = Vector((0.0, 0.0, 1.0))
        if abs(tan.dot(up)) > 0.94:
            up = Vector((1.0, 0.0, 0.0))
        side = tan.cross(up).normalized()
        binorm = side.cross(tan).normalized()
        ring = []
        for s in range(radial_segs):
            ang = 2.0 * math.pi * s / radial_segs
            ring.append(bm.verts.new(p + (side * math.cos(ang) + binorm * math.sin(ang)) * radius))
        rings.append(ring)

    for i in range(n - 1):
        r0, r1 = rings[i], rings[i + 1]
        for s in range(radial_segs):
            sn = (s + 1) % radial_segs
            bm.faces.new([r0[s], r0[sn], r1[sn], r1[s]])
    if cap_ends:
        bm.faces.new(list(reversed(rings[0])))
        bm.faces.new(rings[-1])


def add_uv_quad_to_bm(bm: bmesh.types.BMesh, uv_layer, corners_3d, uvs):
    verts = [bm.verts.new(Vector(p)) for p in corners_3d]
    face = bm.faces.new(verts)
    for loop, uv in zip(face.loops, uvs):
        loop[uv_layer].uv = uv


# =============================================================================
# 1. SCULPTED BODY SHELL WITH TRUE WHEEL-ARCH CUTOUTS & MTA LIVERY BANDS
# =============================================================================

def _sample_side_y_coords():
    """Sorted Y sample array capturing exact semicircular wheel-arch curves & rear slope."""
    ys = set()
    y_min = rear_y_at(HALF_W, 1.50) + 0.02
    y_max = front_y_at(HALF_W, 2.66) - 0.02
    for i in range(25):
        ys.add(y_min + (y_max - y_min) * (i / 24.0))
    for ya in (Y_FRONT_AXLE, Y_REAR_AXLE):
        for k in range(21):
            ang = math.pi * (k / 20.0)
            y = ya + ARCH_RADIUS * math.cos(ang)
            if y_min <= y <= y_max:
                ys.add(y)
        for z_ref in (Z_SKIRT_FRONT, Z_BLUE_TOP, Z_STRIPE_BOT, Z_STRIPE_TOP):
            dz = z_ref - TIRE_RADIUS
            if abs(dz) < ARCH_RADIUS:
                dy = math.sqrt(ARCH_RADIUS * ARCH_RADIUS - dz * dz)
                for sgn in (-1.0, 1.0):
                    y = ya + sgn * dy
                    if y_min <= y <= y_max:
                        ys.add(y)
    for yk in (-4.10, -0.58, 0.48, 4.62, 5.56):
        if y_min <= yk <= y_max:
            ys.add(yk)
    sorted_ys = sorted(ys)
    clean = [sorted_ys[0]]
    for y in sorted_ys[1:]:
        if y - clean[-1] > 0.004:
            clean.append(y)
    return clean


def _add_side_band(bm: bmesh.types.BMesh, side: float, ys, z_lo_fn, z_hi_fn):
    """
    Build a watertight side panel band clipped around both semicircular wheel arches,
    snapping the exact front & rear corner vertical edges cleanly to front_y_at / rear_y_at!
    """
    n = len(ys)
    for i in range(n - 1):
        y0_raw, y1_raw = ys[i], ys[i + 1]
        is_rear_edge = (i == 0)
        is_front_edge = (i == n - 2)

        za0 = max(skirt_bot_z(y0_raw), wheel_arch_z(y0_raw))
        za1 = max(skirt_bot_z(y1_raw), wheel_arch_z(y1_raw))
        zb0 = max(z_lo_fn(y0_raw), za0)
        zb1 = max(z_lo_fn(y1_raw), za1)
        zt0 = z_hi_fn(y0_raw)
        zt1 = z_hi_fn(y1_raw)

        if (zt0 - zb0) < 0.003 and (zt1 - zb1) < 0.003:
            continue
        zb0 = min(zb0, zt0)
        zb1 = min(zb1, zt1)

        xb0 = side * body_half_w_at_z(zb0)
        xb1 = side * body_half_w_at_z(zb1)
        xt0 = side * body_half_w_at_z(zt0)
        xt1 = side * body_half_w_at_z(zt1)

        # Snap front/rear ends seamlessly to the exact parametric front/rear cap edge at that Z!
        yb0 = rear_y_at(xb0, zb0) if is_rear_edge else y0_raw
        yt0 = rear_y_at(xt0, zt0) if is_rear_edge else y0_raw
        yb1 = front_y_at(xb1, zb1) if is_front_edge else y1_raw
        yt1 = front_y_at(xt1, zt1) if is_front_edge else y1_raw

        p_b0 = Vector((xb0, yb0, zb0))
        p_b1 = Vector((xb1, yb1, zb1))
        p_t1 = Vector((xt1, yt1, zt1))
        p_t0 = Vector((xt0, yt0, zt0))

        pts = []
        raw = [p_b0, p_b1, p_t1, p_t0] if side > 0 else [p_b1, p_b0, p_t0, p_t1]
        for p in raw:
            if not pts or (p - pts[-1]).length > 1e-4:
                pts.append(p)
        if len(pts) >= 3 and (pts[0] - pts[-1]).length < 1e-4:
            pts.pop()
        if len(pts) >= 3:
            try:
                bm.faces.new([bm.verts.new(p) for p in pts])
            except ValueError:
                pass


def build_body_shell(mats):
    """Build main sculpted New Flyer Xcelsior body shell, roof crown, front/rear caps & wheel wells."""
    ys = _sample_side_y_coords()

    bm_blue = bmesh.new()
    bm_white = bmesh.new()
    bm_cyan = bmesh.new()
    bm_charcoal = bmesh.new()

    for side in (-1.0, 1.0):
        _add_side_band(bm_blue, side, ys, lambda y: skirt_bot_z(y), lambda y: Z_BLUE_TOP)
        _add_side_band(bm_white, side, ys, lambda y: Z_BLUE_TOP, lambda y: Z_STRIPE_BOT)
        _add_side_band(bm_blue, side, ys, lambda y: Z_STRIPE_BOT, lambda y: Z_STRIPE_TOP - 0.025)
        _add_side_band(bm_cyan, side, ys, lambda y: Z_STRIPE_TOP - 0.025, lambda y: Z_STRIPE_TOP + 0.008)
        _add_side_band(bm_white, side, ys, lambda y: Z_STRIPE_TOP + 0.008, lambda y: Z_BELT_BOT)
        _add_side_band(bm_charcoal, side, ys, lambda y: Z_BELT_BOT, lambda y: Z_BELT_TOP)
        _add_side_band(bm_white, side, ys, lambda y: Z_BELT_TOP, lambda y: 2.515)
        _add_side_band(bm_blue, side, ys, lambda y: 2.515, lambda y: 2.580)
        _add_side_band(bm_white, side, ys, lambda y: 2.580, lambda y: ROOF_SHOULDER_Z)

    create_mesh_obj("Bus_SideLowerBlue", bm_blue, mats["mta_blue"], smooth=False, uv_scale=0.18, seamfree_uv=True)
    create_mesh_obj("Bus_SideWhitePanels", bm_white, mats["white_body"], smooth=False, uv_scale=0.18, seamfree_uv=True)
    create_mesh_obj("Bus_SideCyanStripe", bm_cyan, mats["mta_cyan"], smooth=False, uv_scale=0.20, seamfree_uv=True)
    create_mesh_obj("Bus_SideWindowBelt", bm_charcoal, mats["charcoal"], smooth=False, uv_scale=0.25, seamfree_uv=True)

    # --- SMOOTH CURVED CANT-RAIL ROOF SHOULDER & CROWNED ROOF ---
    bm_roof = bmesh.new()
    y_roof_stations = [
        rear_y_at(0.0, ROOF_CROWN_Z),
        -5.10, -3.28, -1.20, 1.20, 3.20, 5.05,
        front_y_at(0.0, ROOF_CROWN_Z),
    ]
    n_arc = 7
    roof_prof = []
    for k in range(n_arc + 1):
        ang = (math.pi * 0.5) * (k / n_arc)
        x = -(ROOF_TOP_HW + (HALF_W - ROOF_TOP_HW) * math.cos(ang))
        z = ROOF_SHOULDER_Z + (ROOF_CROWN_Z - 0.03 - ROOF_SHOULDER_Z) * math.sin(ang)
        roof_prof.append((x, z))
    for k in range(1, 6):
        u = -1.0 + 2.0 * (k / 6.0)
        roof_prof.append((u * ROOF_TOP_HW, ROOF_CROWN_Z - 0.03 * (u * u)))
    for k in range(n_arc + 1):
        ang = (math.pi * 0.5) * (1.0 - k / n_arc)
        x = ROOF_TOP_HW + (HALF_W - ROOF_TOP_HW) * math.cos(ang)
        z = ROOF_SHOULDER_Z + (ROOF_CROWN_Z - 0.03 - ROOF_SHOULDER_Z) * math.sin(ang)
        roof_prof.append((x, z))

    rings = []
    for yi, y_nom in enumerate(y_roof_stations):
        ring = []
        for (px, pz) in roof_prof:
            if yi == 0:
                py = rear_y_at(px, pz)
            elif yi == len(y_roof_stations) - 1:
                py = front_y_at(px, pz)
            else:
                py = max(rear_y_at(px, pz) + 0.02, min(front_y_at(px, pz) - 0.02, y_nom))
            ring.append(bm_roof.verts.new((px, py, pz)))
        rings.append(ring)

    for i in range(len(rings) - 1):
        r0, r1 = rings[i], rings[i + 1]
        for j in range(len(r0) - 1):
            bm_roof.faces.new([r0[j], r1[j], r1[j + 1], r0[j + 1]])

    create_mesh_obj("Bus_CurvedRoofCrown", bm_roof, mats["white_body"], smooth=True, uv_scale=0.14, seamfree_uv=True)

    _build_sculpted_front_cap(mats)
    _build_sculpted_rear_cap(mats)
    _build_wheel_wells_and_chassis(mats)


def _build_sculpted_front_cap(mats):
    """Curved New Flyer Xcelsior front fascia, panoramic windshield, amber LED 'M5 MIDTOWN' & front grille."""
    us = [
        -1.00, -0.96, -0.91, -0.84, -0.75, -0.60, -0.40, -0.20,
         0.00,
         0.20,  0.40,  0.60,  0.75,  0.84,  0.91,  0.96,  1.00,
    ]

    def _loft_front_zone(bm, z_vals, u_subset=None, y_offset=0.0):
        u_arr = us if u_subset is None else u_subset
        grid = []
        for z in z_vals:
            hw = body_half_w_at_z(z)
            row = [bm.verts.new((u * hw, front_y_at(u * hw, z) + y_offset, z)) for u in u_arr]
            grid.append(row)
        for r in range(len(grid) - 1):
            for c in range(len(grid[r]) - 1):
                bm.faces.new([grid[r][c], grid[r][c + 1], grid[r + 1][c + 1], grid[r + 1][c]])

    bm_f_blue = bmesh.new()
    bm_f_white = bmesh.new()
    bm_f_cyan = bmesh.new()
    bm_f_char = bmesh.new()
    bm_f_glass = bmesh.new()

    _loft_front_zone(bm_f_blue, [0.34, 0.56, 0.74, Z_BLUE_TOP])
    _loft_front_zone(bm_f_white, [Z_BLUE_TOP, Z_STRIPE_BOT])
    _loft_front_zone(bm_f_blue, [Z_STRIPE_BOT, Z_STRIPE_TOP - 0.025])
    _loft_front_zone(bm_f_cyan, [Z_STRIPE_TOP - 0.025, Z_STRIPE_TOP + 0.008])
    _loft_front_zone(bm_f_white, [Z_STRIPE_TOP + 0.008, Z_BELT_BOT])
    _loft_front_zone(bm_f_char, [Z_BELT_BOT, 1.55, 2.00, Z_BELT_TOP])

    # Curved panoramic tinted windshield glass with clean vertical UV gradient
    ws_us = [-0.84, -0.74, -0.58, -0.38, -0.18, 0.0, 0.18, 0.38, 0.58, 0.74, 0.84]
    ws_zs = [1.19, 1.48, 1.78, 2.08, 2.34]
    uv_g = bm_f_glass.loops.layers.uv.new("UVMap")
    g_grid = []
    for zi, z in enumerate(ws_zs):
        hw = body_half_w_at_z(z)
        vz = zi / (len(ws_zs) - 1)
        row = [(bm_f_glass.verts.new((u * hw, front_y_at(u * hw, z) + 0.015, z)), (u + 0.84) / 1.68, vz) for u in ws_us]
        g_grid.append(row)
    for r in range(len(g_grid) - 1):
        for c in range(len(g_grid[r]) - 1):
            v0, u0, vz0 = g_grid[r][c]
            v1, u1, _ = g_grid[r][c + 1]
            v2, _, vz1 = g_grid[r + 1][c + 1]
            v3, _, _ = g_grid[r + 1][c]
            f = bm_f_glass.faces.new([v0, v1, v2, v3])
            for lp, uv in zip(f.loops, [(u0, vz0), (u1, vz0), (u1, vz1), (u0, vz1)]):
                lp[uv_g].uv = uv

    # Upper curved white brow & roof blend
    _loft_front_zone(bm_f_white, [Z_BELT_TOP, 2.515])
    _loft_front_zone(bm_f_blue, [2.515, 2.580])
    _loft_front_zone(bm_f_white, [2.580, 2.74, 2.84, 2.90, ROOF_CROWN_Z - 0.005])

    # Recessed dark charcoal LED sign bezel backing
    sign_us = [-0.74, -0.52, -0.26, 0.0, 0.26, 0.52, 0.74]
    _loft_front_zone(bm_f_char, [2.43, 2.60, 2.77], u_subset=sign_us, y_offset=0.018)

    # Gloss-white outer A-pillar cheek accents framing windshield
    for sgn in (-1.0, 1.0):
        pillar_us = [sgn * u for u in (0.91, 0.96, 1.00)]
        if sgn < 0:
            pillar_us.sort()
        _loft_front_zone(bm_f_white, [1.14, 1.65, 2.40], u_subset=pillar_us, y_offset=0.008)

    # Beveled LED sign frame bars & front lower intake grille
    bm_add_beveled_box(bm_f_char, (0.0, front_y_at(0.0, 2.76) + 0.025, 2.765), (1.76, 0.055, 0.036), bevel=0.007, segs=1)
    bm_add_beveled_box(bm_f_char, (0.0, front_y_at(0.0, 2.44) + 0.025, 2.440), (1.78, 0.055, 0.036), bevel=0.007, segs=1)
    for sx in (-1.0, 1.0):
        bx = sx * 0.88
        bm_add_beveled_box(bm_f_char, (bx, front_y_at(bx, 2.60) + 0.02, 2.60), (0.05, 0.06, 0.34), bevel=0.007, segs=1)
    bm_add_beveled_box(bm_f_char, (0.0, 6.015, 0.84), (0.76, 0.04, 0.16), bevel=0.010, segs=1)
    for gz in (0.79, 0.83, 0.87, 0.91):
        bm_add_beveled_box(bm_f_char, (0.0, 6.038, gz), (0.70, 0.018, 0.014), bevel=0.0, segs=0)

    create_mesh_obj("Bus_FrontBlue", bm_f_blue, mats["mta_blue"], smooth=True, uv_scale=0.18, seamfree_uv=True)
    create_mesh_obj("Bus_FrontWhite", bm_f_white, mats["white_body"], smooth=True, uv_scale=0.18, seamfree_uv=True)
    create_mesh_obj("Bus_FrontCyan", bm_f_cyan, mats["mta_cyan"], smooth=True, uv_scale=0.20, seamfree_uv=True)
    create_mesh_obj("Bus_FrontMaskCharcoal", bm_f_char, mats["charcoal"], smooth=True, uv_scale=0.25, seamfree_uv=True)
    create_mesh_obj("Bus_PanoramicWindshield", bm_f_glass, mats["glass"], smooth=True, custom_uv=True)


def _build_sculpted_rear_cap(mats):
    """Smoothly curved rear engine bulkhead & louvered diesel/hybrid access door."""
    us = [
        -1.00, -0.95, -0.88, -0.78, -0.60, -0.35, 0.00, 0.35, 0.60, 0.78, 0.88, 0.95, 1.00,
    ]

    def _loft_rear_zone(bm, z_vals, u_subset=None, y_offset=0.0):
        u_arr = us if u_subset is None else u_subset
        grid = []
        for z in z_vals:
            hw = body_half_w_at_z(z)
            row = [bm.verts.new((u * hw, rear_y_at(u * hw, z) + y_offset, z)) for u in u_arr]
            grid.append(row)
        for r in range(len(grid) - 1):
            for c in range(len(grid[r]) - 1):
                bm.faces.new([grid[r][c + 1], grid[r][c], grid[r + 1][c], grid[r + 1][c + 1]])

    bm_r_blue = bmesh.new()
    bm_r_white = bmesh.new()
    bm_r_cyan = bmesh.new()
    bm_r_char = bmesh.new()

    _loft_rear_zone(bm_r_blue, [0.44, 0.65, Z_BLUE_TOP])
    _loft_rear_zone(bm_r_white, [Z_BLUE_TOP, Z_STRIPE_BOT])
    _loft_rear_zone(bm_r_blue, [Z_STRIPE_BOT, Z_STRIPE_TOP - 0.025])
    _loft_rear_zone(bm_r_cyan, [Z_STRIPE_TOP - 0.025, Z_STRIPE_TOP + 0.008])
    _loft_rear_zone(bm_r_white, [Z_STRIPE_TOP + 0.008, 1.65, 2.40, 2.515])
    _loft_rear_zone(bm_r_blue, [2.515, 2.580])
    _loft_rear_zone(bm_r_white, [2.580, 2.76, 2.86, ROOF_CROWN_Z - 0.005])

    grille_us = [-0.66, -0.35, 0.0, 0.35, 0.66]
    _loft_rear_zone(bm_r_char, [1.22, 1.94], u_subset=grille_us, y_offset=-0.012)
    sign_us = [-0.30, 0.0, 0.30]
    _loft_rear_zone(bm_r_char, [2.20, 2.56], u_subset=sign_us, y_offset=-0.015)

    for iz in range(11):
        zl = 1.27 + iz * 0.062
        bm_add_beveled_box(bm_r_char, (0.0, -6.012, zl), (1.58, 0.030, 0.022), bevel=0.0, segs=0, rot_euler=(math.radians(-14), 0, 0))
    for sx in (-1.0, 1.0):
        bm_add_beveled_box(bm_r_char, (sx * 0.82, -6.005, 1.58), (0.045, 0.035, 0.74), bevel=0.005, segs=1)
    bm_add_beveled_box(bm_r_char, (0.0, -5.995, 2.66), (0.28, 0.04, 0.06), bevel=0.006, segs=1)

    create_mesh_obj("Bus_RearBlue", bm_r_blue, mats["mta_blue"], smooth=True, uv_scale=0.18, seamfree_uv=True)
    create_mesh_obj("Bus_RearWhite", bm_r_white, mats["white_body"], smooth=True, uv_scale=0.18, seamfree_uv=True)
    create_mesh_obj("Bus_RearCyan", bm_r_cyan, mats["mta_cyan"], smooth=True, uv_scale=0.20, seamfree_uv=True)
    create_mesh_obj("Bus_RearEngineLouvers", bm_r_char, mats["charcoal"], smooth=False, uv_scale=0.30, seamfree_uv=True)


def _build_wheel_wells_and_chassis(mats):
    """Recessed dark inner wheel wells, 3D rubber fender arch flares, mudflaps & chassis belly pan."""
    bm_well = bmesh.new()

    bm_add_beveled_box(bm_well, (0.0, 0.30, 0.40), (1.76, 11.40, 0.14), bevel=0.0, segs=0)
    bm_add_cylinder(bm_well, (0.0, Y_FRONT_AXLE, TIRE_RADIUS), 0.075, 2.05, segs=12, axis="X")
    bm_add_cylinder(bm_well, (0.0, Y_REAR_AXLE, TIRE_RADIUS), 0.095, 2.05, segs=12, axis="X")
    bm_add_cylinder(bm_well, (0.0, Y_REAR_AXLE, TIRE_RADIUS), 0.19, 0.36, segs=14, axis="Y")

    n_arc = 24
    well_depth = 0.52
    for side in (-1.0, 1.0):
        x_out = side * HALF_W
        x_in = side * (HALF_W - well_depth)
        for ya in (Y_FRONT_AXLE, Y_REAR_AXLE):
            arc_pts = []
            for k in range(n_arc + 1):
                ang = math.radians(-18.0) + math.radians(216.0) * (k / n_arc)
                y = ya + ARCH_RADIUS * math.cos(ang)
                z = max(skirt_bot_z(y) - 0.02, TIRE_RADIUS + ARCH_RADIUS * math.sin(ang))
                arc_pts.append((y, z))

            for k in range(n_arc):
                y0, z0 = arc_pts[k]
                y1, z1 = arc_pts[k + 1]
                v0 = bm_well.verts.new((x_out, y0, z0))
                v1 = bm_well.verts.new((x_out, y1, z1))
                v2 = bm_well.verts.new((x_in, y1, z1))
                v3 = bm_well.verts.new((x_in, y0, z0))
                if side > 0:
                    bm_well.faces.new([v0, v3, v2, v1])
                else:
                    bm_well.faces.new([v0, v1, v2, v3])

            back_vs = [bm_well.verts.new((x_in, y, z)) for (y, z) in arc_pts]
            bm_well.faces.new(back_vs if side > 0 else list(reversed(back_vs)))

            # Molded black rubber wheel-arch flare lip (smooth 24-seg arc)
            flare_r_in = ARCH_RADIUS - 0.008
            flare_r_out = ARCH_RADIUS + 0.048
            x_lip = side * (HALF_W + 0.026)
            x_base = side * (HALF_W - 0.004)
            prev_ring = None
            for k in range(n_arc + 1):
                ang = math.radians(-14.0) + math.radians(208.0) * (k / n_arc)
                ca, sa = math.cos(ang), math.sin(ang)
                y_i = ya + flare_r_in * ca
                z_i = max(Z_SKIRT_FRONT - 0.01, TIRE_RADIUS + flare_r_in * sa)
                y_o = ya + flare_r_out * ca
                z_o = max(Z_SKIRT_FRONT - 0.01, TIRE_RADIUS + flare_r_out * sa)
                ring = [
                    bm_well.verts.new((x_base, y_i, z_i)),
                    bm_well.verts.new((x_lip, y_i + (y_o - y_i) * 0.25, z_i + (z_o - z_i) * 0.25)),
                    bm_well.verts.new((x_lip, y_i + (y_o - y_i) * 0.75, z_i + (z_o - z_i) * 0.75)),
                    bm_well.verts.new((x_base, y_o, z_o)),
                ]
                if prev_ring is not None:
                    for j in range(3):
                        if side > 0:
                            bm_well.faces.new([prev_ring[j], prev_ring[j + 1], ring[j + 1], ring[j]])
                        else:
                            bm_well.faces.new([prev_ring[j + 1], prev_ring[j], ring[j], ring[j + 1]])
                prev_ring = ring

            # Heavy-duty rubber mudflap behind each wheel
            bm_add_beveled_box(bm_well, (side * 1.08, ya - ARCH_RADIUS - 0.03, 0.26), (0.36, 0.022, 0.26), bevel=0.0, segs=0)

    create_mesh_obj("Bus_WheelWellsAndChassis", bm_well, mats["charcoal"], smooth=False, uv_scale=0.30, seamfree_uv=True)


# =============================================================================
# 2. FLUSH TINTED WINDOWS, MULLIONS, CURBSIDE FOLDING DOORS, LED SIGNS & GRAPHICS
# =============================================================================

def build_windows_doors_and_graphics(mats):
    """
    Build flush tinted passenger windows with smooth sky reflection UVs, curbside twin
    folding entry/exit doors, driver sliding window, glowing LED destination displays
    (front 'M5 MIDTOWN', side 'M5', rear 'M5'), and MTA livery graphics / NYC plates.
    """
    bm_glass = bmesh.new()
    uv_g = bm_glass.loops.layers.uv.new("UVMap")
    bm_frame = bmesh.new()
    bm_steel = bmesh.new()

    def _add_side_glass_quad(side: float, y0: float, y1: float, z0: float, z1: float, x_proj: float = 0.013):
        """Crisp flush glass pane mapped cleanly to vertical sky-reflection gradient UV [0..1]."""
        xg = side * (HALF_W + x_proj)
        if side > 0:
            pts = [(xg, y0, z0), (xg, y1, z0), (xg, y1, z1), (xg, y0, z1)]
        else:
            pts = [(xg, y1, z0), (xg, y0, z0), (xg, y0, z1), (xg, y1, z1)]
        add_uv_quad_to_bm(bm_glass, uv_g, pts, [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)])

    curb_windows = [
        (3.32, 4.48, 1.20, 2.35),
        (1.98, 3.22, 1.20, 2.35),
        (0.62, 1.88, 1.20, 2.35),
        (-1.94, -0.70, 1.20, 2.35),
        (-3.30, -2.04, 1.20, 2.35),
        (-4.64, -3.40, 1.26, 2.35),
    ]
    driver_windows = [
        (4.46, 5.56, 1.18, 2.35),
        (3.18, 4.34, 1.20, 2.35),
        (1.82, 3.08, 1.20, 2.35),
        (0.46, 1.72, 1.20, 2.35),
        (-0.90, 0.36, 1.20, 2.35),
        (-2.26, -1.00, 1.20, 2.35),
        (-3.62, -2.36, 1.20, 2.35),
        (-4.68, -3.72, 1.26, 2.35),
    ]

    def _add_side_windows(side: float, win_list, is_driver_side: bool):
        x_m = side * (HALF_W + 0.016)
        for idx, (y0, y1, z0, z1) in enumerate(win_list):
            yc = (y0 + y1) * 0.5
            zc = (z0 + z1) * 0.5
            w = y1 - y0
            h = z1 - z0
            _add_side_glass_quad(side, y0, y1, z0, z1, x_proj=0.012)
            # Crisp dark rubber mullions
            bm_add_beveled_box(bm_frame, (x_m, y0 - 0.028, zc), (0.018, 0.052, h + 0.06), bevel=0.0, segs=0)
            bm_add_beveled_box(bm_frame, (x_m, y1 + 0.028, zc), (0.018, 0.052, h + 0.06), bevel=0.0, segs=0)
            if is_driver_side and idx == 0:
                bm_add_beveled_box(bm_frame, (x_m, yc + 0.05, zc), (0.020, 0.036, h), bevel=0.0, segs=0)
                bm_add_beveled_box(bm_frame, (x_m, yc, z0 + 0.03), (0.022, w, 0.032), bevel=0.0, segs=0)
            else:
                bm_add_beveled_box(bm_frame, (x_m, yc, 2.03), (0.018, w, 0.028), bevel=0.0, segs=0)
                if idx in (1, 3, 5):
                    bm_add_beveled_box(bm_steel, (side * (HALF_W + 0.018), yc - 0.25, z1 - 0.03), (0.014, 0.06, 0.020), bevel=0.0, segs=0)
                    bm_add_beveled_box(bm_steel, (side * (HALF_W + 0.018), yc + 0.25, z1 - 0.03), (0.014, 0.06, 0.020), bevel=0.0, segs=0)

        # Continuous window-belt rubber weatherstrip rails
        bm_add_beveled_box(bm_frame, (side * (HALF_W + 0.015), -0.10, Z_BELT_BOT + 0.015), (0.020, 11.20, 0.036), bevel=0.0, segs=0)
        bm_add_beveled_box(bm_frame, (side * (HALF_W + 0.015), -0.10, Z_BELT_TOP - 0.015), (0.020, 11.20, 0.036), bevel=0.0, segs=0)

        # Rear engine side air-intake louvers
        bm_add_beveled_box(bm_frame, (side * (HALF_W + 0.008), -5.20, 1.78), (0.020, 0.76, 1.08), bevel=0.0, segs=0)
        for il in range(13):
            zl = 1.30 + il * 0.080
            bm_add_beveled_box(
                bm_frame, (side * (HALF_W + 0.019), -5.20, zl),
                (0.022, 0.68, 0.022), bevel=0.0, segs=0,
                rot_euler=(0.0, side * math.radians(16), 0.0),
            )

        # Brushed aluminum belt rub-rail molding along lower skirt transition
        for (ry0, ry1) in ((-5.75, -3.92), (-2.64, 3.28), (4.56, 5.72)):
            if side > 0 and ry0 > 4.4:
                continue
            if side > 0 and ry0 < -0.5 and ry1 > 0.5:
                for (sy0, sy1) in ((-2.64, -0.62), (0.52, 3.28)):
                    bm_add_beveled_box(bm_steel, (side * (HALF_W + 0.012), (sy0 + sy1) * 0.5, 0.87), (0.014, sy1 - sy0, 0.022), bevel=0.0, segs=0)
            else:
                bm_add_beveled_box(bm_steel, (side * (HALF_W + 0.012), (ry0 + ry1) * 0.5, 0.87), (0.014, ry1 - ry0, 0.022), bevel=0.0, segs=0)

    _add_side_windows(1.0, curb_windows, is_driver_side=False)
    _add_side_windows(-1.0, driver_windows, is_driver_side=True)

    # --- CURBSIDE (+X) TWIN FOLDING / SLIDE-GLIDE ENTRY & EXIT TRANSIT DOORS ---
    for dy0, dy1 in ((4.62, 5.56), (-0.58, 0.48)):
        yc = (dy0 + dy1) * 0.5
        dw = dy1 - dy0
        leaf_w = dw * 0.465

        bm_add_beveled_box(bm_frame, (HALF_W + 0.006, yc, 1.37), (0.024, dw + 0.06, 2.04), bevel=0.0, segs=0)
        bm_add_beveled_box(bm_frame, (HALF_W + 0.020, yc, 2.415), (0.038, dw + 0.08, 0.070), bevel=0.008, segs=1)

        for s_leaf in (-1.0, 1.0):
            ly = yc + s_leaf * (dw * 0.245)
            bm_add_beveled_box(bm_frame, (HALF_W + 0.013, ly, 1.37), (0.020, leaf_w, 1.98), bevel=0.0, segs=0)
            # Sleek upper & lower flush tinted door glass panes
            gw_half = (leaf_w - 0.075) * 0.5
            _add_side_glass_quad(1.0, ly - gw_half, ly + gw_half, 1.15, 2.29, x_proj=0.025)
            _add_side_glass_quad(1.0, ly - gw_half, ly + gw_half, 0.50, 1.02, x_proj=0.025)
            # Crisp thin brushed aluminum kickplate & subtle horizontal door stile accent
            bm_add_beveled_box(bm_steel, (HALF_W + 0.022, ly, 0.415), (0.010, leaf_w - 0.04, 0.085), bevel=0.0, segs=0)
            bm_add_beveled_box(bm_steel, (HALF_W + 0.025, ly, 1.085), (0.008, leaf_w - 0.07, 0.018), bevel=0.0, segs=0)

        # Prominent center rubber finger-guard vertical gasket seal between twin leaves
        bm_add_beveled_box(bm_frame, (HALF_W + 0.024, yc, 1.37), (0.024, 0.052, 1.99), bevel=0.006, segs=1)
        bm_add_beveled_box(bm_steel, (HALF_W + 0.012, yc, 0.355), (0.032, dw, 0.024), bevel=0.0, segs=0)

    create_mesh_obj("Bus_SideGlassPanes", bm_glass, mats["glass"], smooth=False, custom_uv=True)
    create_mesh_obj("Bus_WindowAndDoorFrames", bm_frame, mats["charcoal"], smooth=False, uv_scale=0.30, seamfree_uv=True)
    create_mesh_obj("Bus_StainlessDoorAndTrim", bm_steel, mats["steel"], smooth=False, uv_scale=0.30, seamfree_uv=True)

    # --- COMBINED GLOWING AMBER LED DESTINATION SIGNS (FRONT 'M5 MIDTOWN' + SIDE 'M5' + REAR 'M5') ---
    bm_led = bmesh.new()
    uv_led = bm_led.loops.layers.uv.new("UVMap")

    # 1. Curved Front Destination Matrix ('M5 MIDTOWN')
    led_hw = 0.84
    led_z0, led_z1 = 2.465, 2.735
    n_seg = 10
    row_bot, row_top = [], []
    for i in range(n_seg + 1):
        t = i / n_seg  # 0 = viewer left (+X), 1 = viewer right (-X)
        x = led_hw * (1.0 - 2.0 * t)
        row_bot.append((bm_led.verts.new((x, front_y_at(x, led_z0) + 0.028, led_z0)), t))
        row_top.append((bm_led.verts.new((x, front_y_at(x, led_z1) + 0.028, led_z1)), t))
    for i in range(n_seg):
        v_bl, u0 = row_bot[i]
        v_br, u1 = row_bot[i + 1]
        v_tr, _ = row_top[i + 1]
        v_tl, _ = row_top[i]
        f = bm_led.faces.new([v_bl, v_br, v_tr, v_tl])
        for lp, uv in zip(f.loops, [(u0, 0.54), (u1, 0.54), (u1, 0.96), (u0, 0.96)]):
            lp[uv_led].uv = uv

    # 2. Curbside (+X) Side LED Route Sign ('M5')
    x_led = HALF_W + 0.019
    add_uv_quad_to_bm(
        bm_led, uv_led,
        [(x_led, 3.84, 2.07), (x_led, 4.40, 2.07), (x_led, 4.40, 2.31), (x_led, 3.84, 2.31)],
        [(0.05, 0.06), (0.95, 0.06), (0.95, 0.45), (0.05, 0.45)],
    )
    # 3. Rear (-Y) Route Number LED Sign ('M5')
    add_uv_quad_to_bm(
        bm_led, uv_led,
        [(-0.26, -5.992, 2.26), (0.26, -5.992, 2.26), (0.26, -5.992, 2.50), (-0.26, -5.992, 2.50)],
        [(0.05, 0.06), (0.95, 0.06), (0.95, 0.45), (0.05, 0.45)],
    )
    create_mesh_obj("Bus_LED_DestinationSigns", bm_led, mats["led_matrix"], smooth=True, custom_uv=True)

    # --- COMBINED MTA GRAPHICS, WHEELCHAIR EMBLEM & NYC LICENSE PLATES ---
    bm_gfx = bmesh.new()
    uv_gfx = bm_gfx.loops.layers.uv.new("UVMap")

    # Curbside MTA New York City Bus plaque + wheelchair decal
    x_gr = HALF_W + 0.010
    add_uv_quad_to_bm(
        bm_gfx, uv_gfx,
        [(x_gr, 0.72, 2.415), (x_gr, 2.68, 2.415), (x_gr, 2.68, 2.655), (x_gr, 0.72, 2.655)],
        [(0.02, 0.52), (0.98, 0.52), (0.98, 0.98), (0.02, 0.98)],
    )
    add_uv_quad_to_bm(
        bm_gfx, uv_gfx,
        [(x_gr, 4.38, 0.92), (x_gr, 4.58, 0.92), (x_gr, 4.58, 1.12), (x_gr, 4.38, 1.12)],
        [(0.52, 0.02), (0.98, 0.02), (0.98, 0.48), (0.52, 0.48)],
    )
    # Driver side MTA plaque
    x_gl = -(HALF_W + 0.010)
    add_uv_quad_to_bm(
        bm_gfx, uv_gfx,
        [(x_gl, 2.68, 2.415), (x_gl, 0.72, 2.415), (x_gl, 0.72, 2.655), (x_gl, 2.68, 2.655)],
        [(0.02, 0.52), (0.98, 0.52), (0.98, 0.98), (0.02, 0.98)],
    )
    # Front MTA roundel badge & Front NYC Empire Gold license plate
    y_b0 = front_y_at(0.0, 0.95) + 0.022
    y_b1 = front_y_at(0.0, 1.11) + 0.022
    add_uv_quad_to_bm(
        bm_gfx, uv_gfx,
        [(0.11, y_b0, 0.96), (-0.11, y_b0, 0.96), (-0.11, y_b1, 1.11), (0.11, y_b1, 1.11)],
        [(0.06, 0.56), (0.20, 0.56), (0.20, 0.94), (0.06, 0.94)],
    )
    add_uv_quad_to_bm(
        bm_gfx, uv_gfx,
        [(0.17, 6.128, 0.465), (-0.17, 6.128, 0.465), (-0.17, 6.128, 0.635), (0.17, 6.128, 0.635)],
        [(0.01, 0.01), (0.49, 0.01), (0.49, 0.49), (0.01, 0.49)],
    )
    # Rear MTA plaque & Rear NYC license plate
    add_uv_quad_to_bm(
        bm_gfx, uv_gfx,
        [(-0.62, -6.005, 1.98), (0.62, -6.005, 1.98), (0.62, -6.005, 2.18), (-0.62, -6.005, 2.18)],
        [(0.02, 0.52), (0.98, 0.52), (0.98, 0.98), (0.02, 0.98)],
    )
    add_uv_quad_to_bm(
        bm_gfx, uv_gfx,
        [(-0.17, -6.018, 0.90), (0.17, -6.018, 0.90), (0.17, -6.018, 1.07), (-0.17, -6.018, 1.07)],
        [(0.01, 0.01), (0.49, 0.01), (0.49, 0.49), (0.01, 0.49)],
    )
    create_mesh_obj("Bus_LiveryGraphicsAndPlates", bm_gfx, mats["graphics"], smooth=False, custom_uv=True)


# =============================================================================
# 3. ROOFTOP WHITE AERODYNAMIC HVAC PODS, FAIRINGS & ANTENNAS (Z = 2.90 .. 3.25)
# =============================================================================

def build_rooftop_hvac_and_equipment(mats):
    """Modern New Flyer Xcelsior rooftop assembly (exact 3.25 m peak height)."""
    bm_white = bmesh.new()
    bm_char = bmesh.new()
    bm_steel = bmesh.new()

    # 1. Twin Sleek Longitudinal Aerodynamic Roof Shroud Fairings
    for sx in (-1.0, 1.0):
        f_ys = [-5.10, -4.55, -1.50, 1.50, 3.65, 4.35]
        f_zs = [2.93, 3.15, 3.17, 3.17, 3.15, 2.93]
        rings = []
        for y, zt in zip(f_ys, f_zs):
            pts = [(sx * 1.11, y, 2.86), (sx * 1.01, y, zt), (sx * 0.89, y, zt), (sx * 0.87, y, 2.86)]
            if sx < 0:
                pts = list(reversed(pts))
            rings.append([bm_white.verts.new(p) for p in pts])
        for i in range(len(rings) - 1):
            r0, r1 = rings[i], rings[i + 1]
            for j in range(4):
                jn = (j + 1) % 4
                bm_white.faces.new([r0[j], r0[jn], r1[jn], r1[j]])
        bm_white.faces.new(list(reversed(rings[0])))
        bm_white.faces.new(rings[-1])

    # 2. Main Rear-Center White Aerodynamic HVAC Pod (top Z = 3.25 m!)
    hvac_prof_y = [-4.30, -3.95, -1.15, -0.80]
    hvac_prof_w = [0.74, 0.86, 0.86, 0.74]
    hvac_prof_z = [3.08, 3.25, 3.25, 3.08]
    rings = []
    for y, hw, zt in zip(hvac_prof_y, hvac_prof_w, hvac_prof_z):
        rings.append([
            bm_white.verts.new((-hw, y, 2.90)),
            bm_white.verts.new((-hw * 0.90, y, zt)),
            bm_white.verts.new((hw * 0.90, y, zt)),
            bm_white.verts.new((hw, y, 2.90)),
        ])
    for i in range(len(rings) - 1):
        r0, r1 = rings[i], rings[i + 1]
        for j in range(4):
            jn = (j + 1) % 4
            bm_white.faces.new([r0[j], r1[j], r1[jn], r0[jn]])
    bm_white.faces.new(rings[0])
    bm_white.faces.new(list(reversed(rings[-1])))

    # 4 Circular Condenser Fan Shrouds & Grille Bars on Main HVAC Pod (24 segments!)
    for fy in (-3.25, -1.85):
        for fx in (-0.38, 0.38):
            bm_add_cylinder(bm_char, (fx, fy, 3.245), 0.27, 0.028, segs=24, axis="Z", bevel=0.006)
            bm_add_cylinder(bm_steel, (fx, fy, 3.252), 0.065, 0.022, segs=12, axis="Z")
            bm_add_beveled_box(bm_char, (fx, fy, 3.258), (0.50, 0.018, 0.010), bevel=0.0, segs=0)
            bm_add_beveled_box(bm_char, (fx, fy, 3.258), (0.018, 0.50, 0.010), bevel=0.0, segs=0)

    for sx in (-1.0, 1.0):
        for k in range(6):
            bm_add_beveled_box(bm_char, (sx * 0.85, -3.65 + k * 0.44, 3.07), (0.035, 0.34, 0.14), bevel=0.0, segs=0)

    # 3. Forward Hybrid Energy / Auxiliary Climate White Pod (Z = 2.90 .. 3.22 m)
    bm_add_beveled_box(bm_white, (0.0, 1.70, 3.06), (1.64, 3.10, 0.32), bevel=0.08, segs=2)
    for sx in (-1.0, 1.0):
        bm_add_beveled_box(bm_char, (sx * 0.80, 1.70, 3.06), (0.04, 2.40, 0.12), bevel=0.0, segs=0)
        for yc in (0.65, 1.70, 2.75):
            bm_add_beveled_box(bm_steel, (sx * 0.84, yc, 2.94), (0.06, 0.09, 0.05), bevel=0.0, segs=0)
    for fy in (1.05, 2.35):
        bm_add_beveled_box(bm_char, (0.0, fy, 3.218), (1.12, 0.42, 0.024), bevel=0.0, segs=0)

    # 4. Twin Emergency Roof Escape Hatches & GPS Telemetry Antennas
    for hy in (-4.82, 3.85):
        bm_add_beveled_box(bm_char, (0.0, hy, 2.955), (0.68, 0.66, 0.042), bevel=0.008, segs=1)
        bm_add_beveled_box(bm_white, (0.0, hy, 2.988), (0.62, 0.60, 0.048), bevel=0.014, segs=1)

    bm_add_beveled_box(bm_char, (0.0, 4.68, 3.02), (0.055, 0.24, 0.14), bevel=0.012, segs=1, rot_euler=(math.radians(-18), 0, 0))
    bm_add_cylinder(bm_white, (0.48, 4.55, 2.97), 0.11, 0.08, segs=24, axis="Z", bevel=0.018)

    create_mesh_obj("Bus_RooftopHVACPodsWhite", bm_white, mats["white_body"], smooth=True, uv_scale=0.18, seamfree_uv=True)
    create_mesh_obj("Bus_RooftopGrillesAndFans", bm_char, mats["charcoal"], smooth=True, uv_scale=0.30, seamfree_uv=True)
    create_mesh_obj("Bus_RooftopHardwareSteel", bm_steel, mats["steel"], smooth=True, uv_scale=0.30, seamfree_uv=True)


# =============================================================================
# 4. HEAVY-DUTY 32-SEGMENT TIRES & FORGED STEEL/ALCOA TRANSIT HUBS (Z = 0.000)
# =============================================================================

def _lathe_revolve_with_uv(bm: bmesh.types.BMesh, uv_layer, profile_rxu, center, segs: int = 32, side_flip: float = 1.0, v_repeat: float = 4.0):
    """
    Revolve a 2D profile [(x_axial, r_radial, u_tex), ...] around X-axis at `center` (32 segments!),
    writing exact continuous radial/cylindrical UVs so sidewalls & directional tread wrap cleanly!
    """
    cx, cy, cz = center
    rings = []
    for k in range(segs):
        ang = 2.0 * math.pi * k / segs
        ca, sa = math.cos(ang), math.sin(ang)
        ring = []
        for (xa, rr, ut) in profile_rxu:
            x = cx + side_flip * xa
            y = cy + rr * ca
            z = cz + rr * sa
            ring.append((bm.verts.new((x, y, z)), ut))
        rings.append(ring)

    n_p = len(profile_rxu)
    for k in range(segs):
        kn = (k + 1) % segs
        v0 = (k / segs) * v_repeat
        v1 = ((k + 1) / segs) * v_repeat
        r0, r1 = rings[k], rings[kn]
        for j in range(n_p - 1):
            va, ua = r0[j]
            vb, ub = r0[j + 1]
            vc, _ = r1[j + 1]
            vd, _ = r1[j]
            if side_flip > 0:
                f = bm.faces.new([va, vb, vc, vd])
                uvs = [(ua, v0), (ub, v0), (ub, v1), (ua, v1)]
            else:
                f = bm.faces.new([vb, va, vd, vc])
                uvs = [(ub, v0), (ua, v0), (ua, v1), (ub, v1)]
            for lp, uv in zip(f.loops, uvs):
                lp[uv_layer].uv = uv


def build_four_heavy_duty_wheels(mats):
    """
    Build 4 Film-Reference 32-segment heavy-duty NYC transit bus wheel assemblies (Z = 0.000):
      - Clean radial sidewall UVs (u in [0.02..0.46]) + 360-degree tread UVs (u in [0.54..0.98])
      - Front steer wheels (Y = +3.92): wide single 305/70R22.5 tires + convex Alcoa steel hubs + 10 lugs
      - Rear drive wheels (Y = -3.28): dual-tire profile + deep-dish inverted steel hubs + 10 lugs
    """
    bm_tire = bmesh.new()
    uv_tire = bm_tire.loops.layers.uv.new("UVMap")
    bm_hub = bmesh.new()
    uv_hub = bm_hub.loops.layers.uv.new("UVMap")
    bm_brake = bmesh.new()

    R = TIRE_RADIUS       # 0.500 m outer tire radius -> Z = 0.000 exact!
    R_rim = 0.295

    # (x_axial, radius, u_tex): sidewall u in [0.04..0.44], tread u in [0.54..0.96]
    front_tire_prof = [
        (-0.165, R_rim,        0.04),
        (-0.174, R_rim + 0.08, 0.22),
        (-0.168, R - 0.032,    0.42),
        (-0.145, R,            0.54),
        (-0.082, R,            0.64),
        (-0.072, R - 0.011,    0.66),
        (-0.062, R,            0.68),
        (-0.010, R,            0.74),
        ( 0.000, R - 0.011,    0.75),
        ( 0.010, R,            0.76),
        ( 0.062, R,            0.82),
        ( 0.072, R - 0.011,    0.84),
        ( 0.082, R,            0.86),
        ( 0.145, R,            0.96),
        ( 0.168, R - 0.032,    0.42),
        ( 0.174, R_rim + 0.08, 0.22),
        ( 0.165, R_rim,        0.04),
    ]

    front_hub_prof = [
        (-0.140, R_rim - 0.02, 0.10),
        ( 0.160, R_rim + 0.010, 0.25),
        ( 0.172, R_rim + 0.003, 0.32),
        ( 0.166, R_rim - 0.024, 0.40),
        ( 0.135, R_rim - 0.045, 0.55),
        ( 0.148, 0.185,         0.70),
        ( 0.155, 0.115,         0.80),
        ( 0.178, 0.082,         0.88),
        ( 0.186, 0.040,         0.94),
        ( 0.188, 0.001,         0.99),
    ]

    rear_tire_prof = [
        (-0.235, R_rim,        0.04),
        (-0.242, R_rim + 0.09, 0.22),
        (-0.232, R - 0.028,    0.42),
        (-0.210, R,            0.54),
        (-0.122, R,            0.64),
        (-0.110, R - 0.012,    0.66),
        (-0.098, R,            0.68),
        (-0.028, R,            0.73),
        ( 0.000, R - 0.026,    0.75),  # Dual-tire twin center split!
        ( 0.028, R,            0.77),
        ( 0.098, R,            0.82),
        ( 0.110, R - 0.012,    0.84),
        ( 0.122, R,            0.86),
        ( 0.210, R,            0.96),
        ( 0.232, R - 0.028,    0.42),
        ( 0.242, R_rim + 0.09, 0.22),
        ( 0.235, R_rim,        0.04),
    ]

    rear_hub_prof = [
        (-0.200, R_rim - 0.02, 0.10),
        ( 0.228, R_rim + 0.010, 0.25),
        ( 0.238, R_rim + 0.003, 0.32),
        ( 0.232, R_rim - 0.024, 0.40),
        ( 0.090, R_rim - 0.048, 0.58),
        ( 0.082, 0.180,         0.70),
        ( 0.095, 0.115,         0.80),
        ( 0.165, 0.088,         0.88),
        ( 0.175, 0.055,         0.94),
        ( 0.178, 0.001,         0.99),
    ]

    for side in (-1.0, 1.0):
        # Front Steer Wheel
        fc = (side * 1.055, Y_FRONT_AXLE, TIRE_RADIUS)
        _lathe_revolve_with_uv(bm_tire, uv_tire, front_tire_prof, fc, segs=32, side_flip=side, v_repeat=4.0)
        _lathe_revolve_with_uv(bm_hub, uv_hub, front_hub_prof, fc, segs=32, side_flip=side, v_repeat=2.0)
        bm_add_cylinder(bm_brake, (side * 0.92, Y_FRONT_AXLE, TIRE_RADIUS), 0.215, 0.12, segs=16, axis="X")
        for k in range(10):
            ang = 2.0 * math.pi * k / 10.0
            bm_add_cylinder(bm_hub, (side * (1.055 + 0.158), Y_FRONT_AXLE + 0.145 * math.cos(ang), TIRE_RADIUS + 0.145 * math.sin(ang)), 0.016, 0.026, segs=6, axis="X")
            bm_add_cylinder(bm_brake, (side * (1.055 + 0.142), Y_FRONT_AXLE + 0.222 * math.cos(ang + 0.31), TIRE_RADIUS + 0.222 * math.sin(ang + 0.31)), 0.024, 0.016, segs=10, axis="X")

        # Rear Drive Wheel
        rc = (side * 0.990, Y_REAR_AXLE, TIRE_RADIUS)
        _lathe_revolve_with_uv(bm_tire, uv_tire, rear_tire_prof, rc, segs=32, side_flip=side, v_repeat=4.0)
        _lathe_revolve_with_uv(bm_hub, uv_hub, rear_hub_prof, rc, segs=32, side_flip=side, v_repeat=2.0)
        bm_add_cylinder(bm_brake, (side * 0.80, Y_REAR_AXLE, TIRE_RADIUS), 0.225, 0.14, segs=16, axis="X")
        for k in range(10):
            ang = 2.0 * math.pi * k / 10.0
            bm_add_cylinder(bm_hub, (side * (0.990 + 0.095), Y_REAR_AXLE + 0.142 * math.cos(ang), TIRE_RADIUS + 0.142 * math.sin(ang)), 0.016, 0.032, segs=6, axis="X")
            bm_add_cylinder(bm_brake, (side * (0.990 + 0.105), Y_REAR_AXLE + 0.215 * math.cos(ang + 0.31), TIRE_RADIUS + 0.215 * math.sin(ang + 0.31)), 0.022, 0.016, segs=10, axis="X")

    create_mesh_obj("Bus_Tires32Seg", bm_tire, mats["rubber"], smooth=True, custom_uv=True)
    create_mesh_obj("Bus_SteelHubsAndLugs", bm_hub, mats["steel"], smooth=True, uv_scale=0.50, seamfree_uv=True)
    create_mesh_obj("Bus_BrakeDrumsAndVents", bm_brake, mats["charcoal"], smooth=True, uv_scale=0.40, seamfree_uv=True)


# =============================================================================
# 5. WRAP-AROUND BUMPERS, HEADLIGHTS, TAILLIGHTS, WIPERS & TRANSIT MIRRORS
# =============================================================================

def build_bumpers_lights_mirrors_wipers(mats):
    """
    Heavy-duty energy-absorbing charcoal wrap-around bumpers, quad LED projector headlights,
    vertical stacked LED rear taillights, roof & side clearance markers, twin pantograph
    windshield wipers, and asymmetric heated NYC transit exterior side mirrors.
    """
    bm_bump = bmesh.new()
    bm_head = bmesh.new()
    bm_tail = bmesh.new()
    bm_amb = bmesh.new()
    bm_steel = bmesh.new()

    # --- A. HEAVY-DUTY CURVED WRAP-AROUND FRONT BUMPER (Y peak = +6.10 m) ---
    n_bu = 18
    b_prof = [(0.00, 0.38), (0.08, 0.40), (0.11, 0.46), (0.11, 0.64), (0.08, 0.70), (0.00, 0.72)]
    rings = []
    for i in range(n_bu + 1):
        u = -1.0 + 2.0 * (i / n_bu)
        x = u * (HALF_W + 0.015)
        y_base = front_y_at(min(HALF_W, max(-HALF_W, x)), 0.56)
        ring = []
        for (dy, z) in b_prof:
            if abs(u) > 0.85:
                t = (abs(u) - 0.85) / 0.15
                px = x + math.copysign(0.025 * t, x)
                py = y_base + dy * (1.0 - 0.55 * t)
            else:
                px, py = x, y_base + dy
            ring.append(bm_bump.verts.new((px, py, z)))
        rings.append(ring)
    for i in range(n_bu):
        r0, r1 = rings[i], rings[i + 1]
        for j in range(len(b_prof)):
            jn = (j + 1) % len(b_prof)
            bm_bump.faces.new([r0[j], r1[j], r1[jn], r0[jn]])
    bm_bump.faces.new(list(reversed(rings[0])))
    bm_bump.faces.new(rings[-1])

    bm_add_beveled_box(bm_bump, (0.0, 6.105, 0.55), (2.10, 0.036, 0.075), bevel=0.010, segs=1)
    for sx in (-1.0, 1.0):
        bm_add_beveled_box(bm_steel, (sx * 0.62, 6.085, 0.44), (0.12, 0.035, 0.065), bevel=0.0, segs=0)
        bm_add_beveled_box(bm_bump, (sx * (HALF_W + 0.018), 5.66, 0.55), (0.045, 0.34, 0.30), bevel=0.012, segs=1)

    # --- B. HEAVY-DUTY CURVED WRAP-AROUND REAR BUMPER (Y peak = -6.10 m) ---
    rings = []
    for i in range(n_bu + 1):
        u = -1.0 + 2.0 * (i / n_bu)
        x = u * (HALF_W + 0.015)
        y_base = rear_y_at(min(HALF_W, max(-HALF_W, x)), 0.60)
        ring = []
        for (dy, z) in [(0.0, 0.44), (-0.08, 0.46), (-0.11, 0.52), (-0.11, 0.69), (-0.08, 0.74), (0.0, 0.76)]:
            if abs(u) > 0.85:
                t = (abs(u) - 0.85) / 0.15
                px = x + math.copysign(0.025 * t, x)
                py = y_base + dy * (1.0 - 0.55 * t)
            else:
                px, py = x, y_base + dy
            ring.append(bm_bump.verts.new((px, py, z)))
        rings.append(ring)
    for i in range(n_bu):
        r0, r1 = rings[i], rings[i + 1]
        for j in range(6):
            jn = (j + 1) % 6
            bm_bump.faces.new([r0[jn], r1[jn], r1[j], r0[j]])
    bm_bump.faces.new(rings[0])
    bm_bump.faces.new(list(reversed(rings[-1])))

    bm_add_beveled_box(bm_bump, (0.0, -6.102, 0.60), (2.12, 0.036, 0.075), bevel=0.010, segs=1)
    for sx in (-1.0, 1.0):
        bm_add_beveled_box(bm_bump, (sx * (HALF_W + 0.018), -5.68, 0.60), (0.045, 0.34, 0.28), bevel=0.012, segs=1)

    # --- C. QUAD LED PROJECTOR HEADLIGHTS & FRONT TURN SIGNALS ---
    for sx in (-1.0, 1.0):
        hx = sx * 0.94
        hy = front_y_at(hx, 0.87)
        yaw = -sx * math.radians(10.0)
        bm_add_beveled_box(bm_bump, (hx, hy + 0.018, 0.865), (0.44, 0.065, 0.165), bevel=0.018, segs=1, rot_euler=(0, 0, yaw))
        for offset_x in (-0.10, 0.03):
            px = hx + sx * offset_x
            py = front_y_at(px, 0.865) + 0.048
            bm_add_cylinder(bm_steel, (px, py - 0.008, 0.865), 0.062, 0.025, segs=24, axis="Y")
            bm_add_cylinder(bm_head, (px, py + 0.004, 0.865), 0.052, 0.022, segs=24, axis="Y", bevel=0.005)
        tx = hx + sx * 0.155
        ty = front_y_at(tx, 0.865) + 0.045
        bm_add_beveled_box(bm_amb, (tx, ty, 0.865), (0.075, 0.032, 0.115), bevel=0.008, segs=1, rot_euler=(0, 0, yaw * 1.4))

    # --- D. VERTICAL STACKED REAR LED TAILLIGHTS & THIRD BRAKE BAR ---
    for sx in (-1.0, 1.0):
        rx = sx * 1.06
        ry = rear_y_at(rx, 1.25)
        yaw = sx * math.radians(9.0)
        bm_add_beveled_box(bm_bump, (rx, ry - 0.018, 1.26), (0.16, 0.055, 0.72), bevel=0.016, segs=1, rot_euler=(0, 0, yaw))
        bm_add_beveled_box(bm_tail, (rx, ry - 0.042, 1.48), (0.115, 0.030, 0.18), bevel=0.008, segs=1, rot_euler=(0, 0, yaw))
        bm_add_beveled_box(bm_amb, (rx, ry - 0.042, 1.27), (0.115, 0.030, 0.16), bevel=0.008, segs=1, rot_euler=(0, 0, yaw))
        bm_add_beveled_box(bm_tail, (rx, ry - 0.042, 1.07), (0.115, 0.030, 0.16), bevel=0.008, segs=1, rot_euler=(0, 0, yaw))
        bm_add_beveled_box(bm_head, (sx * 0.82, rear_y_at(sx * 0.82, 0.90) - 0.024, 0.90), (0.12, 0.024, 0.065), bevel=0.006, segs=1)

    bm_add_beveled_box(bm_tail, (0.0, rear_y_at(0.0, 2.74) - 0.025, 2.74), (0.48, 0.032, 0.045), bevel=0.006, segs=1)

    # --- E. 5 FRONT AMBER & 5 REAR RED ROOF CLEARANCE MARKERS + SIDE MARKERS ---
    for mx in (-0.98, -0.24, 0.0, 0.24, 0.98):
        bm_add_beveled_box(bm_amb, (mx, front_y_at(mx, 2.83) + 0.026, 2.83), (0.095, 0.034, 0.034), bevel=0.006, segs=1)
        bm_add_beveled_box(bm_tail, (mx, rear_y_at(mx, 2.83) - 0.026, 2.83), (0.095, 0.034, 0.034), bevel=0.006, segs=1)

    for side in (-1.0, 1.0):
        for my in (5.25, 1.40, -1.55):
            if side > 0 and my > 4.5:
                my = 5.65
            bm_add_beveled_box(bm_amb, (side * (HALF_W + 0.016), my, 0.62), (0.024, 0.11, 0.036), bevel=0.005, segs=1)
        bm_add_beveled_box(bm_tail, (side * (HALF_W + 0.016), -5.35, 0.65), (0.024, 0.11, 0.036), bevel=0.005, segs=1)

    # --- F. TWIN PANTOGRAPH WINDSHIELD WIPERS ---
    for sx in (-1.0, 1.0):
        px = sx * 0.52
        py = front_y_at(px, 1.15) + 0.025
        bm_add_cylinder(bm_bump, (px, py, 1.15), 0.024, 0.036, segs=10, axis="Y")
        p0 = (px, py + 0.018, 1.15)
        p1 = (px - sx * 0.30, front_y_at(px - sx * 0.30, 1.56) + 0.038, 1.56)
        bm_add_tube(bm_bump, [p0, p1], 0.009, radial_segs=8)
        bm_add_tube(bm_bump, [(px + sx * 0.03, py + 0.018, 1.15), (p1[0] + sx * 0.03, p1[1], p1[2])], 0.007, radial_segs=6)
        bm_add_tube(bm_bump, [(p1[0], front_y_at(p1[0], 1.24) + 0.030, 1.24), (p1[0], front_y_at(p1[0], 1.88) + 0.030, 1.88)], 0.011, radial_segs=8)

    # --- G. ASYMMETRIC HEATED NYC TRANSIT EXTERIOR SIDE MIRRORS ---
    bm_add_tube(bm_bump, [(1.24, 5.60, 2.30), (1.42, 5.88, 2.36), (1.50, 6.12, 2.26), (1.48, 6.15, 1.98)], 0.018, radial_segs=10)
    bm_add_tube(bm_bump, [(1.25, 5.72, 1.95), (1.46, 6.10, 1.98)], 0.012, radial_segs=8)
    bm_add_beveled_box(bm_bump, (1.48, 6.15, 1.92), (0.19, 0.09, 0.42), bevel=0.022, segs=2, rot_euler=(0, 0, math.radians(-14)))
    bm_add_beveled_box(bm_steel, (1.47, 6.105, 1.92), (0.155, 0.014, 0.36), bevel=0.0, segs=0, rot_euler=(0, 0, math.radians(-14)))

    bm_add_tube(bm_bump, [(-1.25, 5.56, 2.28), (-1.44, 5.68, 2.26), (-1.49, 5.66, 1.96)], 0.018, radial_segs=10)
    bm_add_tube(bm_bump, [(-1.26, 5.52, 1.72), (-1.47, 5.64, 1.78)], 0.012, radial_segs=8)
    bm_add_beveled_box(bm_bump, (-1.49, 5.66, 1.90), (0.19, 0.09, 0.42), bevel=0.022, segs=2, rot_euler=(0, 0, math.radians(12)))
    bm_add_beveled_box(bm_steel, (-1.48, 5.615, 1.90), (0.155, 0.014, 0.36), bevel=0.0, segs=0, rot_euler=(0, 0, math.radians(12)))

    create_mesh_obj("Bus_BumpersMirrorsWipers", bm_bump, mats["charcoal"], smooth=True, uv_scale=0.30, seamfree_uv=True)
    create_mesh_obj("Bus_HeadlightsLED", bm_head, mats["headlight"], smooth=True, uv_scale=1.0, seamfree_uv=True)
    create_mesh_obj("Bus_TaillightsRedLED", bm_tail, mats["taillight"], smooth=True, uv_scale=1.0, seamfree_uv=True)
    create_mesh_obj("Bus_AmberMarkersLED", bm_amb, mats["amber_light"], smooth=True, uv_scale=1.0, seamfree_uv=True)
    create_mesh_obj("Bus_HeadlightBezelsAndMirrors", bm_steel, mats["steel"], smooth=True, uv_scale=0.50, seamfree_uv=True)


# =============================================================================
# HERO INSPECTION RENDER & GLB DIAGNOSTIC REPORT
# =============================================================================

def render_hero_bus_inspection(render_png: str):
    """
    Re-shoot inspection PNG from a flattering 3/4 Front-Right (Curbside) Film-Reference angle
    showing the ENTIRE 12.2m bus cleanly from rear bumper to front bumper + full 'M5 MIDTOWN' LED!
    (Ground plane added strictly AFTER GLB export so GLB stays 100% pure bus geometry.)
    """
    scene = bpy.context.scene

    if scene.world and scene.world.node_tree:
        bg = scene.world.node_tree.nodes.get("Background")
        if bg:
            bg.inputs[0].default_value = (0.16, 0.24, 0.38, 1.0)
            bg.inputs[1].default_value = 0.90

    # Temporary asphalt ground plane for Z=0 wheel contact verification
    bm_g = bmesh.new()
    bmesh.ops.create_grid(bm_g, x_segments=1, y_segments=1, size=26.0)
    me_g = bpy.data.meshes.new("_InspectAsphalt")
    bm_g.to_mesh(me_g)
    bm_g.free()
    g_obj = bpy.data.objects.new("_InspectAsphalt", me_g)
    g_obj.location = Vector((0.0, 0.0, -0.002))
    scene.collection.objects.link(g_obj)
    g_mat = bpy.data.materials.new("_InspectAsphaltMat")
    g_bsdf = g_mat.node_tree.nodes.get("Principled BSDF") if g_mat.node_tree else None
    if g_bsdf:
        g_bsdf.inputs["Base Color"].default_value = (0.09, 0.095, 0.105, 1.0)
        g_bsdf.inputs["Roughness"].default_value = 0.82
    g_obj.data.materials.append(g_mat)

    for obj in list(scene.objects):
        if obj.type == "LIGHT":
            bpy.data.objects.remove(obj, do_unlink=True)

    sun_key = bpy.data.lights.new("BusKeySun", type="SUN")
    sun_key.energy = 4.0
    sun_key.color = (1.0, 0.94, 0.84)
    sun_key_obj = bpy.data.objects.new("BusKeySun", sun_key)
    sun_key_obj.rotation_euler = (math.radians(-46), math.radians(24), math.radians(-140))
    scene.collection.objects.link(sun_key_obj)

    sun_fill = bpy.data.lights.new("BusSkyFill", type="SUN")
    sun_fill.energy = 1.5
    sun_fill.color = (0.70, 0.84, 1.0)
    sun_fill_obj = bpy.data.objects.new("BusSkyFill", sun_fill)
    sun_fill_obj.rotation_euler = (math.radians(55), math.radians(-15), math.radians(35))
    scene.collection.objects.link(sun_fill_obj)

    # Full-frame Hero 3/4 Front-Right Curbside shot with generous margins around entire 12.2m bus!
    cam_obj = scene.camera
    if cam_obj and cam_obj.data:
        cam_obj.data.lens = 38.0
        cam_obj.location = Vector((8.8, 12.4, 2.95))
        target = Vector((-0.15, 0.55, 1.52))
        cam_obj.rotation_euler = (target - cam_obj.location).to_track_quat("-Z", "Y").to_euler()

    scene.render.resolution_x = 768
    scene.render.resolution_y = 512
    scene.render.filepath = render_png
    bpy.ops.render.render(write_still=True)


def report_glb_breakdown(glb_path: str):
    """Verify exact dimensions, ground clearance, vertex/tri budget, and GLB byte breakdown."""
    min_v = Vector((1e9, 1e9, 1e9))
    max_v = Vector((-1e9, -1e9, -1e9))
    total_verts = 0
    total_polys = 0
    for obj in bpy.context.scene.objects:
        if obj.type != "MESH" or obj.name.startswith("_Inspect"):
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
        f"[BBOX] X=[{min_v.x:.3f}, {max_v.x:.3f}] (W={ext.x:.3f}m) | "
        f"Y=[{min_v.y:.3f}, {max_v.y:.3f}] (L={ext.y:.3f}m) | "
        f"Z=[{min_v.z:.3f}, {max_v.z:.3f}] (H={ext.z:.3f}m) | "
        f"Verts={total_verts}, Polys={total_polys}"
    )

    with open(glb_path, "rb") as f:
        data = f.read()
    jlen = struct.unpack("<I", data[12:16])[0]
    g = json.loads(data[20 : 20 + jlen])
    bvs = g.get("bufferViews", [])
    imgs = g.get("images", [])
    img_bytes = sum(bvs[im["bufferView"]]["byteLength"] for im in imgs if "bufferView" in im)
    tot_kb = len(data) / 1024.0
    img_kb = img_bytes / 1024.0
    geo_kb = (len(data) - img_bytes) / 1024.0
    print(f"[GLB STATS] Total={tot_kb:.1f} KB | Images({len(imgs)})={img_kb:.1f} KB | Geo+JSON={geo_kb:.1f} KB")
    accs = g.get("accessors", [])
    mesh_verts = []
    for m in g.get("meshes", []):
        vcount = sum(accs[p["attributes"]["POSITION"]]["count"] for p in m.get("primitives", []) if "POSITION" in p.get("attributes", {}))
        mesh_verts.append((m.get("name", "?"), vcount))
    print("[TOP MESHES VERTS]", sorted(mesh_verts, key=lambda x: -x[1])[:8])


def build():
    clear_scene()
    mats = build_materials()

    build_body_shell(mats)
    build_windows_doors_and_graphics(mats)
    build_rooftop_hvac_and_equipment(mats)
    build_four_heavy_duty_wheels(mats)
    build_bumpers_lights_mirrors_wipers(mats)

    join_by_material_or_export(OUT_GLB, render_png=RENDER_PNG)
    render_hero_bus_inspection(RENDER_PNG)
    report_glb_breakdown(OUT_GLB)


if __name__ == "__main__":
    build()
