"""
Film-Reference AAA Rigged Hero Character Builder (`hero_spider.glb`)
Super Hero New York — 1.78m Heroic Athletic Spider-Suit Sculpt + Full Articulated Rig

Specs:
- Total height: 1.78 m, soles flat at Z = 0.000, crown at Z = 1.780
- Facing -Y in Blender (+Z in Three.js after glTF export_yup=True)
- T-Pose arms along -X (Left*) and +X (Right*) matching procedural IK bone coords
- Multi-material PBR suit via `_common.make_pbr_material`:
  1. hero_red_web      (crimson ballistic micro-hex weave + fine raised webbing lattice)
  2. hero_navy_tech    (deep matte tactical navy carbon armor weave)
  3. hero_carbon_trim  (satin dark carbon seam piping, boot soles, palm pads, glossy eye rims)
  4. hero_white_emblem (crisp beveled metallic pearl-white chest & back spider emblems)
  5. hero_eye_glow     (shuttered glowing white expressive eye lenses)
  6. hero_gunmetal     (metallic gunmetal wrist web-shooters & shutter aperture rings)
  7. hero_shooter_led  (micro-LED nozzle accent)
- LeftEyeLens & RightEyeLens are dedicated multi-layered mechanical shuttered meshes
  parented directly to the `Head` bone for procedural eye-squint animation.
"""

import json
import math
import os
import struct
import sys

import bmesh
import bpy
from mathutils import Euler, Matrix, Quaternion, Vector

sys.path.insert(0, r"C:\Users\roese\Documents\Modding\super-hero-new-york\blender_assets")
from _common import clear_scene, join_by_material_or_export, make_pbr_material


OUT_GLB = r"C:\Users\roese\Documents\Modding\super-hero-new-york\public\assets\hero\hero_spider.glb"
OUT_PNG = r"C:\Users\roese\Documents\Modding\super-hero-new-york\blender_assets\renders\hero_spider.png"


# =============================================================================
# MATH HELPERS
# =============================================================================

def clamp(x: float, lo: float, hi: float) -> float:
    return lo if x < lo else (hi if x > hi else x)


def smoothstep(e0: float, e1: float, x: float) -> float:
    if abs(e1 - e0) < 1e-8:
        return 1.0 if x >= e1 else 0.0
    t = clamp((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def gauss(x: float, mu: float, sigma: float) -> float:
    d = (x - mu) / max(sigma, 1e-6)
    return math.exp(-0.5 * d * d)


def angle_diff(a: float, b: float) -> float:
    """Signed shortest angular difference a - b in [-pi, pi]."""
    return (a - b + math.pi) % (2.0 * math.pi) - math.pi


def interp_table(val: float, table):
    """Smooth piecewise-cubic (Hermite-eased) interpolation over sorted (key, v0, v1, ...) table."""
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
# PARAMETRIC HERO ANATOMY FUNCTIONS (FILM-REFERENCE ATHLETIC PHYSIQUE!)
# =============================================================================

# (z, rx, ry_front, ry_back, y_center_shift)
# Heroic V-taper torso, broad muscular traps, compact athletic neck, seamless hips!
_TORSO_TABLE = [
    (0.835, 0.078, 0.068, 0.074,  0.002),  # pelvic floor / crotch arch
    (0.865, 0.158, 0.094, 0.112,  0.006),  # lower glute crease / hip junction
    (0.915, 0.175, 0.102, 0.128,  0.008),  # full athletic hip & glute peak
    (0.965, 0.168, 0.100, 0.116,  0.005),  # iliac crest / upper pelvis
    (1.020, 0.152, 0.098, 0.100,  0.001),  # belt line
    (1.095, 0.145, 0.099, 0.096, -0.002),  # lean athletic waist (natural lordosis)
    (1.180, 0.172, 0.112, 0.108, -0.002),  # lower ribs / obliques
    (1.270, 0.198, 0.125, 0.118,  0.000),  # lower chest / heroic lats flare
    (1.350, 0.214, 0.132, 0.122,  0.002),  # full heroic chest / pec peak
    (1.420, 0.218, 0.118, 0.118,  0.003),  # broad shoulder-pectoral girdle
    (1.465, 0.196, 0.102, 0.106,  0.003),  # broad athletic clavicles / traps
    (1.500, 0.142, 0.082, 0.090,  0.001),  # powerful trapezius slope!
    (1.530, 0.082, 0.070, 0.076, -0.002),  # thick athletic neck base
    (1.562, 0.064, 0.061, 0.064, -0.004),  # compact muscular neck
    (1.595, 0.054, 0.052, 0.054, -0.002),  # tucked seamlessly inside jaw/skull!
]


def torso_surface_point(z: float, theta: float, inflate: float = 0.0) -> Vector:
    """
    Evaluate 3D point on sculpted muscular torso/neck/pelvis surface.
    theta = 0 -> front (-Y), +pi/2 -> right (+X), pi -> back (+Y), -pi/2 -> left (-X).
    """
    rx, ry_f, ry_b, yc = interp_table(z, _TORSO_TABLE)

    ct = math.cos(theta)  # +1 front (-Y), -1 back (+Y)
    st = math.sin(theta)  # +1 +X, -1 -X
    ry = ry_f if ct >= 0.0 else ry_b

    # Slightly squared athletic chest/shoulder superellipse
    chest_sq = 0.058 * gauss(z, 1.35, 0.11) * (math.sin(2.0 * theta) ** 2)
    rx_eff = rx * (1.0 + chest_sq)
    ry_eff = ry * (1.0 + chest_sq * 0.65)

    x = rx_eff * st
    y = yc - ry_eff * ct

    nx = st / max(rx_eff, 1e-4)
    ny = -ct / max(ry_eff, 1e-4)
    nlen = math.hypot(nx, ny) + 1e-8
    nx /= nlen
    ny /= nlen

    relief = 0.0

    # 1. Pectoralis major (sculpted athletic chest plates + crisp sternum valley)
    pec_z = gauss(z, 1.350, 0.058) * (1.0 + 0.25 * smoothstep(1.275, 1.325, z))
    pec_lobe = gauss(angle_diff(theta, 0.48), 0.0, 0.36) + gauss(angle_diff(theta, -0.48), 0.0, 0.36)
    sternum_cleft = -0.0085 * gauss(angle_diff(theta, 0.0), 0.0, 0.13) * gauss(z, 1.345, 0.07)
    relief += 0.0175 * pec_z * pec_lobe + sternum_cleft

    # 2. Rectus abdominis (lean 6-pack + obliques + linea alba)
    ab_pair = gauss(angle_diff(theta, 0.23), 0.0, 0.14) + gauss(angle_diff(theta, -0.23), 0.0, 0.14)
    ab_tiers = (
        0.95 * gauss(z, 1.225, 0.025)
        + 1.00 * gauss(z, 1.155, 0.026)
        + 0.85 * gauss(z, 1.085, 0.026)
        + 0.55 * gauss(z, 1.020, 0.028)
    )
    linea_alba = -0.0038 * gauss(angle_diff(theta, 0.0), 0.0, 0.08) * smoothstep(0.98, 1.06, z) * (1.0 - smoothstep(1.25, 1.31, z))
    oblique = 0.0080 * (gauss(angle_diff(theta, 0.94), 0.0, 0.25) + gauss(angle_diff(theta, -0.94), 0.0, 0.25)) * gauss(z, 1.08, 0.078)
    relief += 0.0062 * ab_pair * ab_tiers + linea_alba + oblique

    # 3. Serratus / ribs
    serr = 0.0048 * (gauss(angle_diff(theta, 1.08), 0.0, 0.22) + gauss(angle_diff(theta, -1.08), 0.0, 0.22)) * gauss(z, 1.23, 0.052)
    relief += serr

    # 4. Latissimus dorsi + Scapulae + Spinal furrow
    lats = 0.015 * (gauss(angle_diff(theta, 2.00), 0.0, 0.35) + gauss(angle_diff(theta, -2.00), 0.0, 0.35)) * gauss(z, 1.31, 0.085)
    scaps = 0.011 * (gauss(angle_diff(theta, 2.60), 0.0, 0.27) + gauss(angle_diff(theta, -2.60), 0.0, 0.27)) * gauss(z, 1.39, 0.062)
    erectors = 0.0068 * (gauss(angle_diff(theta, 2.86), 0.0, 0.16) + gauss(angle_diff(theta, -2.86), 0.0, 0.16)) * gauss(z, 1.14, 0.10)
    spine_furrow = -0.0105 * gauss(angle_diff(theta, math.pi), 0.0, 0.14) * smoothstep(0.98, 1.06, z) * (1.0 - smoothstep(1.46, 1.52, z))
    relief += lats + scaps + erectors + spine_furrow

    # 5. Powerful Upper Trapezius, Clavicles & Sternocleidomastoid
    traps = 0.014 * (gauss(angle_diff(theta, 2.22), 0.0, 0.48) + gauss(angle_diff(theta, -2.22), 0.0, 0.48)) * gauss(z, 1.490, 0.040)
    clav = 0.0048 * (gauss(angle_diff(theta, 0.56), 0.0, 0.32) + gauss(angle_diff(theta, -0.56), 0.0, 0.32)) * gauss(z, 1.462, 0.020)
    scm = 0.0038 * (gauss(angle_diff(theta, 0.44), 0.0, 0.19) + gauss(angle_diff(theta, -0.44), 0.0, 0.19)) * gauss(z, 1.538, 0.036)
    relief += traps + clav + scm

    # 6. Gluteus maximus & athletic hip contour
    glute = 0.018 * (gauss(angle_diff(theta, 2.66), 0.0, 0.35) + gauss(angle_diff(theta, -2.66), 0.0, 0.35)) * gauss(z, 0.912, 0.046)
    glute_cleft = -0.013 * gauss(angle_diff(theta, math.pi), 0.0, 0.13) * gauss(z, 0.905, 0.056)
    pelvis_front = 0.0065 * gauss(angle_diff(theta, 0.0), 0.0, 0.45) * gauss(z, 0.90, 0.048)
    relief += glute + glute_cleft + pelvis_front

    total_disp = relief + inflate
    return Vector((x + nx * total_disp, y + ny * total_disp, z))


def torso_surface_normal(z: float, theta: float) -> Vector:
    eps_t = 0.015
    eps_z = 0.004
    p_t1 = torso_surface_point(z, theta + eps_t)
    p_t0 = torso_surface_point(z, theta - eps_t)
    p_z1 = torso_surface_point(min(1.594, z + eps_z), theta)
    p_z0 = torso_surface_point(max(0.838, z - eps_z), theta)
    n = (p_t1 - p_t0).cross(p_z1 - p_z0)
    if n.length < 1e-8:
        return Vector((math.sin(theta), -math.cos(theta), 0.0)).normalized()
    return n.normalized()


def head_surface_point(phi: float, theta: float, inflate: float = 0.0) -> Vector:
    """
    Evaluate 3D point on sculpted masked superhero head (Z = 1.548..1.780 -> 0.232m heroic head!).
    Compact athletic neck below, chiseled superhero jaw & cheekbones, strong brow & sleek nose.
    """
    cy = 0.001
    cz = 1.666

    cp = math.cos(phi)
    sp = math.sin(phi)
    ct = math.cos(theta)  # +1 front (-Y), -1 back (+Y)
    st = math.sin(theta)  # +1 +X, -1 -X

    # Heroic adult cranial proportions: crown exact Z = 1.666 + 0.114 = 1.780!
    rx = 0.0855
    ry_f = 0.105
    ry_b = 0.109
    rz_top = 0.114
    rz_bot = 0.114

    ry = ry_f if ct >= 0.0 else ry_b
    rz = rz_top if sp >= 0.0 else rz_bot

    # Chiseled heroic jaw taper (strong masculine mandible, not tiny pin-head!)
    lower_t = smoothstep(0.05, -0.82, phi)
    front_t = smoothstep(-0.2, 0.7, ct)
    jaw_x_scale = 1.0 - 0.25 * lower_t * (0.42 + 0.58 * front_t)
    cranium_w = 1.0 + 0.042 * gauss(phi, 0.36, 0.34)
    rx_eff = rx * jaw_x_scale * cranium_w

    occiput_in = 1.0 - 0.24 * smoothstep(-0.10, -0.85, phi) * smoothstep(0.0, -0.85, ct)
    chin_fwd = 1.0 + 0.072 * gauss(phi, -0.58, 0.22) * smoothstep(0.35, 0.95, ct)
    ry_eff = ry * occiput_in * chin_fwd

    x = rx_eff * cp * st
    y = cy - ry_eff * cp * ct
    z = cz + rz * sp

    # Lift back underside smoothly into trapezius/occiput
    back_lift = 0.026 * smoothstep(-0.18, -1.05, phi) * smoothstep(0.10, -0.85, ct)
    z += back_lift
    # Strong chiseled chin point at front bottom (Z ~ 1.546)
    chin_drop = -0.008 * gauss(phi, -0.85, 0.26) * gauss(angle_diff(theta, 0.0), 0.0, 0.38)
    z += chin_drop

    out_dir = Vector((cp * st, -cp * ct, sp)).normalized()

    brow = 0.0056 * gauss(phi, 0.17, 0.11) * smoothstep(0.25, 0.88, ct)
    orbit = -0.0058 * gauss(phi, -0.04, 0.13) * (
        gauss(angle_diff(theta, 0.37), 0.0, 0.21) + gauss(angle_diff(theta, -0.37), 0.0, 0.21)
    )
    cheeks = 0.0064 * gauss(phi, -0.22, 0.15) * (
        gauss(angle_diff(theta, 0.68), 0.0, 0.25) + gauss(angle_diff(theta, -0.68), 0.0, 0.25)
    )
    jaw_ang = 0.0058 * gauss(phi, -0.56, 0.18) * (
        gauss(angle_diff(theta, 0.86), 0.0, 0.25) + gauss(angle_diff(theta, -0.86), 0.0, 0.25)
    )
    nose_bridge = 0.0130 * gauss(angle_diff(theta, 0.0), 0.0, 0.145) * gauss(phi, -0.25, 0.18)
    nose_tip = 0.0056 * gauss(angle_diff(theta, 0.0), 0.0, 0.11) * gauss(phi, -0.34, 0.075)
    muzzle = 0.0044 * gauss(angle_diff(theta, 0.0), 0.0, 0.32) * gauss(phi, -0.54, 0.14)
    chin_pad = 0.0065 * gauss(angle_diff(theta, 0.0), 0.0, 0.24) * gauss(phi, -0.78, 0.14)
    ears = 0.0065 * gauss(phi, -0.14, 0.16) * (
        gauss(angle_diff(theta, 1.62), 0.0, 0.15) + gauss(angle_diff(theta, -1.62), 0.0, 0.15)
    )
    temples = -0.0034 * gauss(phi, 0.14, 0.18) * (
        gauss(angle_diff(theta, 1.12), 0.0, 0.22) + gauss(angle_diff(theta, -1.12), 0.0, 0.22)
    )

    relief = brow + orbit + cheeks + jaw_ang + nose_bridge + nose_tip + muzzle + chin_pad + ears + temples
    return Vector((x, y, z)) + out_dir * (relief + inflate)


def head_surface_normal(phi: float, theta: float) -> Vector:
    eps = 0.015
    p_t1 = head_surface_point(phi, theta + eps)
    p_t0 = head_surface_point(phi, theta - eps)
    p_p1 = head_surface_point(min(math.pi * 0.495, phi + eps), theta)
    p_p0 = head_surface_point(max(-math.pi * 0.495, phi - eps), theta)
    n = (p_t1 - p_t0).cross(p_p1 - p_p0)
    if n.length < 1e-8:
        return Vector((math.cos(phi) * math.sin(theta), -math.cos(phi) * math.cos(theta), math.sin(phi))).normalized()
    return n.normalized()


def head_point_at_xz(target_x: float, target_z: float, inflate: float = 0.0):
    """Find front (-Y) head surface point matching desired (x, z) via Newton refinement."""
    phi = clamp(math.asin(clamp((target_z - 1.666) / 0.114, -0.95, 0.95)), -1.35, 1.35)
    theta = clamp(math.asin(clamp(target_x / max(0.086 * math.cos(phi), 0.02), -0.95, 0.95)), -1.35, 1.35)
    for _ in range(14):
        p = head_surface_point(phi, theta, 0.0)
        ex = target_x - p.x
        ez = target_z - p.z
        if abs(ex) < 1e-5 and abs(ez) < 1e-5:
            break
        dp_phi = (head_surface_point(phi + 0.01, theta, 0.0) - p) / 0.01
        dp_th = (head_surface_point(phi, theta + 0.01, 0.0) - p) / 0.01
        det = dp_th.x * dp_phi.z - dp_phi.x * dp_th.z
        if abs(det) < 1e-8:
            break
        d_th = (ex * dp_phi.z - ez * dp_phi.x) / det
        d_phi = (dp_th.x * ez - dp_th.z * ex) / det
        theta = clamp(theta + d_th * 0.8, -1.45, 1.45)
        phi = clamp(phi + d_phi * 0.8, -1.40, 1.40)
    p_surf = head_surface_point(phi, theta, 0.0)
    n_surf = head_surface_normal(phi, theta)
    return p_surf + n_surf * inflate, n_surf


# =============================================================================
# SKINNING WEIGHT SYSTEM (ANATOMICAL PART-TAGGED -> ZERO CROSS-LIMB BLEED!)
# =============================================================================

def _normalize_weights(w: dict) -> dict:
    filtered = {k: v for k, v in w.items() if v > 1e-4}
    if not filtered:
        return {"Hips": 1.0}
    top = sorted(filtered.items(), key=lambda kv: kv[1], reverse=True)[:4]
    s = sum(v for _, v in top)
    return {k: v / s for k, v in top}


def compute_vertex_weights(part: str, pos: Vector) -> dict:
    """
    Compute smooth, artifact-free normalized bone weights based on anatomical part & position.
    Guaranteed <= 4 influences per vertex and zero left/right or finger-to-finger bleed!
    """
    x, y, z = pos.x, pos.y, pos.z
    w = {}

    if part == "torso":
        nodes = [
            ("Hips",   0.92),
            ("Spine",  1.06),
            ("Spine1", 1.20),
            ("Spine2", 1.36),
            ("Neck",   1.525),
            ("Head",   1.595),
        ]
        if z <= nodes[0][1]:
            w["Hips"] = 1.0
        elif z >= nodes[-1][1]:
            w["Head"] = 1.0
        else:
            for i in range(len(nodes) - 1):
                n0, z0 = nodes[i]
                n1, z1 = nodes[i + 1]
                if z0 <= z <= z1:
                    t = smoothstep(z0, z1, z)
                    w[n0] = 1.0 - t
                    w[n1] = t
                    break
        if 1.36 < z < 1.51 and abs(x) > 0.135:
            sh_side = "LeftShoulder" if x < 0 else "RightShoulder"
            sh_w = 0.55 * smoothstep(0.135, 0.215, abs(x)) * gauss(z, 1.445, 0.055)
            for k in list(w.keys()):
                w[k] *= (1.0 - sh_w)
            w[sh_side] = w.get(sh_side, 0.0) + sh_w
        if z < 0.92 and abs(x) > 0.065:
            leg_side = "LeftUpLeg" if x < 0 else "RightUpLeg"
            lw = 0.38 * smoothstep(0.92, 0.855, z) * smoothstep(0.065, 0.145, abs(x))
            for k in list(w.keys()):
                w[k] *= (1.0 - lw)
            w[leg_side] = w.get(leg_side, 0.0) + lw

    elif part == "head":
        t = smoothstep(1.535, 1.595, z)
        w["Head"] = t
        w["Neck"] = 1.0 - t

    elif part in ("arm_L", "arm_R"):
        side = "Left" if part == "arm_L" else "Right"
        ax = abs(x)
        if ax < 0.185:
            t = smoothstep(0.135, 0.200, ax)
            w["Spine2"] = (1.0 - t) * 0.48
            w[f"{side}Shoulder"] = (1.0 - t) * 0.52 + t * 0.55
            w[f"{side}Arm"] = t * 0.45
        elif ax < 0.248:
            t = smoothstep(0.180, 0.248, ax)
            w[f"{side}Shoulder"] = (1.0 - t) * 0.55
            w[f"{side}Arm"] = 0.45 + 0.55 * t
        elif ax < 0.425:
            w[f"{side}Arm"] = 1.0
        elif ax < 0.515:
            t = smoothstep(0.425, 0.515, ax)
            w[f"{side}Arm"] = 1.0 - t
            w[f"{side}ForeArm"] = t
        elif ax < 0.700:
            w[f"{side}ForeArm"] = 1.0
        elif ax < 0.750:
            t = smoothstep(0.700, 0.750, ax)
            w[f"{side}ForeArm"] = 1.0 - t
            w[f"{side}Hand"] = t
        else:
            w[f"{side}Hand"] = 1.0

    elif part in ("shooter_L", "shooter_R"):
        side = "Left" if part == "shooter_L" else "Right"
        w[f"{side}ForeArm"] = 1.0

    elif part in ("hand_L", "hand_R"):
        side = "Left" if part == "hand_L" else "Right"
        ax = abs(x)
        if ax < 0.745:
            t = smoothstep(0.715, 0.745, ax)
            w[f"{side}ForeArm"] = 1.0 - t
            w[f"{side}Hand"] = t
        else:
            w[f"{side}Hand"] = 1.0

    elif part.startswith("finger_"):
        _, side_tag, fname = part.split("_")
        side = "Left" if side_tag == "L" else "Right"
        chain = _FINGER_CHAINS[(side, fname)]
        root = chain[0][1]
        tip = chain[-1][2]
        axis = tip - root
        al = max(axis.length, 1e-5)
        u = clamp((pos - root).dot(axis) / (al * al), 0.0, 1.0)
        if len(chain) == 2:
            if u < 0.14:
                t = smoothstep(0.0, 0.14, u)
                w[f"{side}Hand"] = 1.0 - t
                w[f"{side}{fname}1"] = t
            elif u < 0.44:
                w[f"{side}{fname}1"] = 1.0
            elif u < 0.62:
                t = smoothstep(0.44, 0.62, u)
                w[f"{side}{fname}1"] = 1.0 - t
                w[f"{side}{fname}2"] = t
            else:
                w[f"{side}{fname}2"] = 1.0
        else:
            if u < 0.10:
                t = smoothstep(0.0, 0.10, u)
                w[f"{side}Hand"] = 1.0 - t
                w[f"{side}{fname}1"] = t
            elif u < 0.34:
                w[f"{side}{fname}1"] = 1.0
            elif u < 0.48:
                t = smoothstep(0.34, 0.48, u)
                w[f"{side}{fname}1"] = 1.0 - t
                w[f"{side}{fname}2"] = t
            elif u < 0.68:
                w[f"{side}{fname}2"] = 1.0
            elif u < 0.80:
                t = smoothstep(0.68, 0.80, u)
                w[f"{side}{fname}2"] = 1.0 - t
                w[f"{side}{fname}3"] = t
            else:
                w[f"{side}{fname}3"] = 1.0

    elif part in ("leg_L", "leg_R"):
        side = "Left" if part == "leg_L" else "Right"
        if z > 0.890:
            t = smoothstep(0.890, 0.968, z)
            w[f"{side}UpLeg"] = 1.0 - t * 0.68
            w["Hips"] = t * 0.68
        elif z > 0.545:
            w[f"{side}UpLeg"] = 1.0
        elif z > 0.455:
            t = smoothstep(0.545, 0.455, z)
            w[f"{side}UpLeg"] = 1.0 - t
            w[f"{side}Leg"] = t
        elif z > 0.115:
            w[f"{side}Leg"] = 1.0
        elif z > 0.060:
            t = smoothstep(0.115, 0.060, z)
            w[f"{side}Leg"] = 1.0 - t
            w[f"{side}Foot"] = t
        else:
            w[f"{side}Foot"] = 1.0

    elif part in ("foot_L", "foot_R"):
        side = "Left" if part == "foot_L" else "Right"
        if z > 0.072:
            t = smoothstep(0.072, 0.112, z)
            w[f"{side}Foot"] = 1.0 - t
            w[f"{side}Leg"] = t
        elif y < -0.095:
            t = smoothstep(-0.095, -0.140, y)
            w[f"{side}Foot"] = 1.0 - t
            w[f"{side}ToeBase"] = t
        else:
            w[f"{side}Foot"] = 1.0
    else:
        w["Hips"] = 1.0

    return _normalize_weights(w)


_FINGER_SPECS = [
    ("Thumb",  [Vector((-0.752, -0.026, 1.440)), Vector((-0.784, -0.052, 1.428)), Vector((-0.816, -0.070, 1.418))], 0.0104),
    ("Index",  [Vector((-0.810, -0.027, 1.454)), Vector((-0.846, -0.029, 1.452)), Vector((-0.874, -0.030, 1.448)), Vector((-0.896, -0.031, 1.444))], 0.0088),
    ("Middle", [Vector((-0.814, -0.008, 1.456)), Vector((-0.854, -0.008, 1.454)), Vector((-0.885, -0.008, 1.450)), Vector((-0.909, -0.008, 1.446))], 0.0092),
    ("Ring",   [Vector((-0.810,  0.012, 1.454)), Vector((-0.846,  0.013, 1.451)), Vector((-0.874,  0.014, 1.447)), Vector((-0.895,  0.015, 1.443))], 0.0086),
    ("Pinky",  [Vector((-0.804,  0.030, 1.450)), Vector((-0.832,  0.033, 1.447)), Vector((-0.854,  0.035, 1.444)), Vector((-0.872,  0.037, 1.441))], 0.0076),
]

_FINGER_CHAINS = {}
for _side_name, _sx in (("Left", 1.0), ("Right", -1.0)):
    for _fname, _pts, _rad in _FINGER_SPECS:
        segs = []
        for _i in range(len(_pts) - 1):
            p0 = Vector((_pts[_i].x * _sx, _pts[_i].y, _pts[_i].z))
            p1 = Vector((_pts[_i + 1].x * _sx, _pts[_i + 1].y, _pts[_i + 1].z))
            segs.append((f"{_side_name}{_fname}{_i + 1}", p0, p1))
        _FINGER_CHAINS[(_side_name, _fname)] = segs


# =============================================================================
# SUIT MATERIAL PALETTE & COLOR-BLOCKING RULES
# =============================================================================

MAT_RED = 0
MAT_NAVY = 1
MAT_CARBON = 2
MAT_WHITE = 3
MAT_EYE = 4
MAT_GUNMETAL = 5
MAT_LED = 6


def create_suit_materials():
    """Create all Film-Reference PBR suit materials via `_common.make_pbr_material` (compact & crisp!)."""
    m_red = make_pbr_material(
        "hero_red_web",
        pattern="hero_red_web",
        base_rgb=(0.72, 0.048, 0.068),
        accent_rgb=(0.055, 0.058, 0.072),
        roughness=0.38,
        metallic=0.08,
        tex_size=256,
        uv_scale=1.0,
    )
    m_navy = make_pbr_material(
        "hero_navy_tech",
        pattern="hero_navy_tech",
        base_rgb=(0.040, 0.098, 0.275),
        accent_rgb=(0.018, 0.042, 0.125),
        roughness=0.50,
        metallic=0.14,
        tex_size=256,
        uv_scale=1.0,
    )
    m_carbon = make_pbr_material(
        "hero_carbon_trim",
        pattern="dark_steel",
        base_rgb=(0.038, 0.042, 0.054),
        accent_rgb=(0.012, 0.015, 0.022),
        roughness=0.22,
        metallic=0.36,
        tex_size=64,
        uv_scale=1.0,
    )
    m_white = make_pbr_material(
        "hero_white_emblem",
        pattern="art_deco_steel",
        base_rgb=(0.93, 0.95, 0.99),
        accent_rgb=(0.72, 0.76, 0.82),
        roughness=0.20,
        metallic=0.48,
        tex_size=64,
        uv_scale=1.0,
    )
    m_eye = make_pbr_material(
        "hero_eye_glow",
        pattern="car_paint",
        base_rgb=(0.97, 0.99, 1.0),
        accent_rgb=(0.86, 0.94, 1.0),
        roughness=0.08,
        metallic=0.04,
        emissive_rgb=(0.94, 0.98, 1.0),
        emissive_strength=2.8,
        tex_size=64,
        uv_scale=1.0,
    )
    m_gunmetal = make_pbr_material(
        "hero_gunmetal",
        pattern="dark_steel",
        base_rgb=(0.28, 0.31, 0.38),
        accent_rgb=(0.12, 0.14, 0.19),
        roughness=0.22,
        metallic=0.90,
        tex_size=64,
        uv_scale=1.0,
    )
    m_led = make_pbr_material(
        "hero_shooter_led",
        pattern="gold_flame",
        base_rgb=(0.35, 0.85, 1.0),
        accent_rgb=(0.15, 0.55, 0.95),
        roughness=0.14,
        metallic=0.22,
        emissive_rgb=(0.30, 0.86, 1.0),
        emissive_strength=2.6,
        tex_size=64,
        uv_scale=1.0,
    )
    return [m_red, m_navy, m_carbon, m_white, m_eye, m_gunmetal, m_led]


def torso_material_index(z: float, theta: float) -> int:
    """
    Modern MCU / Insomniac Film-Reference Spider-Man suit color-blocking:
    - Neck, traps & upper shoulder mantle: Red web
    - Heroic sculpted chest & athletic V-taper center torso: Red web
    - Sleek modern V-belt dipping into an athletic front chevron (NO boxy diaper look!): Red web
    - Flanks, ribs, obliques & sleek outer hips sweeping cleanly into navy thighs: Matte Navy Tech!
    """
    if z >= 1.430:
        return MAT_RED

    abs_front = abs(angle_diff(theta, 0.0))
    abs_back = abs(angle_diff(theta, math.pi))

    # Front chest cape + athletic V-taper down abs
    if abs_front < 1.55:
        if z >= 1.245:
            max_ang = 1.15 + 0.45 * smoothstep(1.245, 1.405, z)
            if abs_front < max_ang:
                return MAT_RED
        t_v = smoothstep(0.995, 1.265, z)
        half_ang = 0.34 + 0.72 * t_v
        if abs_front < half_ang and z >= 0.975:
            return MAT_RED

    # Back red upper mantle + spinal V-taper
    if abs_back < 1.55:
        if z >= 1.225:
            max_ang = 1.10 + 0.48 * smoothstep(1.225, 1.405, z)
            if abs_back < max_ang:
                return MAT_RED
        t_vb = smoothstep(0.995, 1.245, z)
        half_ang_b = 0.32 + 0.70 * t_vb
        if abs_back < half_ang_b and z >= 0.980:
            return MAT_RED

    # Sleek heroic V-belt wrapping waist cleanly into athletic pelvis V-chevron
    belt_dip = -0.048 * gauss(abs_front, 0.0, 0.50) - 0.028 * gauss(abs_back, 0.0, 0.50)
    belt_lo = 0.976 + belt_dip
    belt_hi = 1.028 + belt_dip * 0.72
    if belt_lo <= z <= belt_hi:
        return MAT_RED

    # Sleek narrow athletic pelvic midline panel (blends cleanly between navy hips!)
    if z < 0.945 and (abs_front < 0.38 or abs_back < 0.36):
        return MAT_RED

    return MAT_NAVY


# =============================================================================
# PART-TAGGED BMESH BUILDER
# =============================================================================

class SuitMeshBuilder:
    """Collects multi-material anatomical meshes into a unified bmesh with part tags & clean UVs."""

    def __init__(self):
        self.bm = bmesh.new()
        self.uv_layer = self.bm.loops.layers.uv.new("UVMap")
        self.part_layer = self.bm.verts.layers.int.new("part_id")
        self.part_names = []
        self._part_map = {}

    def part_id(self, name: str) -> int:
        if name not in self._part_map:
            self._part_map[name] = len(self.part_names)
            self.part_names.append(name)
        return self._part_map[name]

    def add_vert(self, co: Vector, part: str):
        v = self.bm.verts.new(co)
        v[self.part_layer] = self.part_id(part)
        return v

    def add_face(self, verts, uvs, mat_idx: int, smooth: bool = True):
        try:
            f = self.bm.faces.new(verts)
        except ValueError:
            return None
        f.material_index = mat_idx
        f.smooth = smooth
        for loop, uv in zip(f.loops, uvs):
            loop[self.uv_layer].uv = uv
        return f

    def add_loft(self, rings_pts, rings_uvs, part: str, mat_fn, closed_ring: bool = True,
                 cap_start: bool = False, cap_end: bool = False, smooth: bool = True, flip: bool = False):
        n_rings = len(rings_pts)
        n_segs = len(rings_pts[0])
        v_rings = [[self.add_vert(p, part) for p in ring] for ring in rings_pts]

        seg_count = n_segs if closed_ring else (n_segs - 1)
        for i in range(n_rings - 1):
            r0 = v_rings[i]
            r1 = v_rings[i + 1]
            uv0 = rings_uvs[i]
            uv1 = rings_uvs[i + 1]
            for s in range(seg_count):
                sn = (s + 1) % n_segs
                s_uv_next = s + 1
                p_mid = (rings_pts[i][s] + rings_pts[i][sn] + rings_pts[i + 1][sn] + rings_pts[i + 1][s]) * 0.25
                m_idx = mat_fn(i, s, p_mid)
                quad = [r0[s], r0[sn], r1[sn], r1[s]]
                quvs = [uv0[s], uv0[s_uv_next], uv1[s_uv_next], uv1[s]]
                if flip:
                    quad.reverse()
                    quvs.reverse()
                self.add_face(quad, quvs, m_idx, smooth=smooth)

        if cap_start and closed_ring:
            c_pos = sum(rings_pts[0], Vector((0, 0, 0))) / n_segs
            vc = self.add_vert(c_pos, part)
            m_cap = mat_fn(0, 0, c_pos)
            u_mid = sum(u for u, _ in rings_uvs[0][:n_segs]) / n_segs
            v_mid = rings_uvs[0][0][1]
            for s in range(n_segs):
                sn = (s + 1) % n_segs
                tri = [vc, v_rings[0][sn], v_rings[0][s]]
                tuv = [(u_mid, v_mid), rings_uvs[0][s + 1], rings_uvs[0][s]]
                if flip:
                    tri.reverse()
                    tuv.reverse()
                self.add_face(tri, tuv, m_cap, smooth=smooth)

        if cap_end and closed_ring:
            c_pos = sum(rings_pts[-1], Vector((0, 0, 0))) / n_segs
            vc = self.add_vert(c_pos, part)
            m_cap = mat_fn(n_rings - 2, 0, c_pos)
            u_mid = sum(u for u, _ in rings_uvs[-1][:n_segs]) / n_segs
            v_mid = rings_uvs[-1][0][1]
            for s in range(n_segs):
                sn = (s + 1) % n_segs
                tri = [vc, v_rings[-1][s], v_rings[-1][sn]]
                tuv = [(u_mid, v_mid), rings_uvs[-1][s], rings_uvs[-1][s + 1]]
                if flip:
                    tri.reverse()
                    tuv.reverse()
                self.add_face(tri, tuv, m_cap, smooth=smooth)

    def add_tube_along_curve(self, pts, radius_fn, part: str, mat_idx: int,
                             radial_segs: int = 10, closed_curve: bool = False,
                             cap_ends: bool = True, smooth: bool = True):
        """Sweep a sleek beveled carbon piping tube along a 3D curve."""
        n = len(pts)
        if n < 2:
            return
        rings_pts = []
        rings_uvs = []
        cum_len = 0.0
        prev_side = None

        for i in range(n):
            p = pts[i]
            if i > 0:
                cum_len += (p - pts[i - 1]).length
            if closed_curve:
                tan = (pts[(i + 1) % n] - pts[(i - 1) % n]).normalized()
            elif i == 0:
                tan = (pts[1] - pts[0]).normalized()
            elif i == n - 1:
                tan = (pts[-1] - pts[-2]).normalized()
            else:
                tan = (pts[i + 1] - pts[i - 1]).normalized()
            if tan.length < 1e-6:
                tan = Vector((0, 0, 1))

            if prev_side is None:
                up = Vector((0, 0, 1)) if abs(tan.z) < 0.92 else Vector((1, 0, 0))
                side = tan.cross(up).normalized()
            else:
                side = prev_side - tan * prev_side.dot(tan)
                if side.length < 1e-5:
                    up = Vector((0, 0, 1)) if abs(tan.z) < 0.92 else Vector((1, 0, 0))
                    side = tan.cross(up).normalized()
                else:
                    side.normalize()
            binorm = tan.cross(side).normalized()
            prev_side = side

            t_norm = i / max(n - 1, 1)
            r = radius_fn(t_norm) if callable(radius_fn) else float(radius_fn)
            ring = []
            uvs = []
            for s in range(radial_segs):
                a = 2.0 * math.pi * s / radial_segs
                off = (side * math.cos(a) + binorm * math.sin(a)) * r
                ring.append(p + off)
                uvs.append((s / radial_segs, cum_len * 4.0))
            uvs.append((1.0, cum_len * 4.0))
            rings_pts.append(ring)
            rings_uvs.append(uvs)

        if closed_curve:
            rings_pts.append(rings_pts[0])
            rings_uvs.append([(u, (cum_len + (pts[0] - pts[-1]).length) * 4.0) for u, _ in rings_uvs[0]])
            cap_ends = False

        self.add_loft(
            rings_pts, rings_uvs, part=part, mat_fn=lambda i, s, pm: mat_idx,
            closed_ring=True, cap_start=cap_ends, cap_end=cap_ends, smooth=smooth,
        )

    def add_conformed_beveled_plate(self, poly_pts_surface, poly_normals, thickness: float,
                                    bevel_inset: float, part: str, mat_idx: int):
        """
        Extrude a convex polygon conformed onto a curved body surface into a razor-crisp
        flat-topped chamfered 3D armor/emblem plate (zero pinwheel shading artifacts!).
        """
        n = len(poly_pts_surface)
        if n < 3:
            return
        center = sum(poly_pts_surface, Vector((0, 0, 0))) / n
        center_n = sum(poly_normals, Vector((0, 0, 0))).normalized()

        pts = list(poly_pts_surface)
        nrms = [nr.normalized() for nr in poly_normals]

        # Enforce consistent outward winding
        v0 = pts[1] - pts[0]
        v1 = pts[2] - pts[0]
        if v0.cross(v1).dot(center_n) < 0:
            pts.reverse()
            nrms.reverse()

        base_verts = []
        mid_verts = []
        top_verts = []
        for p, nrm_u in zip(pts, nrms):
            inward = center - p
            inward = inward - nrm_u * inward.dot(nrm_u)
            dist_c = inward.length
            if dist_c > 1e-6:
                inward.normalize()
            inset_vec = inward * min(bevel_inset, dist_c * 0.36)
            base_verts.append(self.add_vert(p - nrm_u * 0.0022, part))
            mid_verts.append(self.add_vert(p + nrm_u * (thickness * 0.62), part))
            top_verts.append(self.add_vert(p + nrm_u * thickness + inset_vec, part))

        # Back closure (keeps shell 100% closed manifold for clean recalc_face_normals!)
        vc_bot = self.add_vert(center - center_n * 0.0025, part)
        for i in range(n):
            j = (i + 1) % n
            self.add_face([vc_bot, base_verts[j], base_verts[i]], [(0.5, 0.5), (0, 0), (0.1, 0)], mat_idx, smooth=False)
            self.add_face(
                [base_verts[i], base_verts[j], mid_verts[j], mid_verts[i]],
                [(0, 0), (0.2, 0), (0.2, 0.1), (0, 0.1)],
                mat_idx,
                smooth=False,
            )
            self.add_face(
                [mid_verts[i], mid_verts[j], top_verts[j], top_verts[i]],
                [(0, 0.1), (0.2, 0.1), (0.2, 0.2), (0, 0.2)],
                mat_idx,
                smooth=False,
            )

        # Clean flat/smooth-curved top face polygon (or quads/triangles without spiky center!)
        uv_top = [(0.5 + 0.35 * math.cos(2 * math.pi * i / n), 0.5 + 0.35 * math.sin(2 * math.pi * i / n)) for i in range(n)]
        self.add_face(top_verts, uv_top, mat_idx, smooth=False)


# =============================================================================
# 1. SCULPTED TORSO, NECK & HEAD BUILDERS
# =============================================================================

def build_torso(builder: SuitMeshBuilder):
    """
    Build 36-radial-segment muscular torso + pelvis + neck with fine film-grade webbing UVs:
    - Front chest red panel gets radial webbing radiating outward from the chest spider emblem!
    - Navy flanks get crisp fine tactical ripstop weave UVs!
    """
    n_segs = 36
    z_samples = [
        0.835, 0.855, 0.880, 0.908, 0.936, 0.962, 0.985, 1.010,
        1.038, 1.070, 1.105, 1.142, 1.180, 1.218, 1.255, 1.292,
        1.328, 1.362, 1.394, 1.424, 1.452, 1.478, 1.502, 1.525,
        1.552, 1.576, 1.595,
    ]
    v_rings = []
    p_rings = []
    for z in z_samples:
        vr = []
        pr = []
        for s in range(n_segs):
            theta = (2.0 * math.pi * s) / n_segs
            p = torso_surface_point(z, theta)
            pr.append(p)
            vr.append(builder.add_vert(p, "torso"))
        v_rings.append(vr)
        p_rings.append(pr)

    # Radial chest spider-web UV center at sternum spider!
    chest_hub = Vector((0.0, -0.145, 1.335))

    def chest_radial_uv(p: Vector):
        dx = p.x
        dz = p.z - chest_hub.z
        ang = math.atan2(dz, dx)
        dist = math.hypot(dx, dz)
        u = (ang / (2.0 * math.pi)) * 2.0   # 16 radiating web spokes from chest spider!
        v = dist * 2.45                      # crisp concentric web arcs across chest!
        return [u, v]

    for ri in range(len(z_samples) - 1):
        z_mid = 0.5 * (z_samples[ri] + z_samples[ri + 1])
        for si in range(n_segs):
            sn = (si + 1) % n_segs
            theta_mid = (2.0 * math.pi * (si + 0.5)) / n_segs
            mat_i = torso_material_index(z_mid, theta_mid)
            quad = [v_rings[ri][si], v_rings[ri][sn], v_rings[ri + 1][sn], v_rings[ri + 1][si]]
            pts4 = [p_rings[ri][si], p_rings[ri][sn], p_rings[ri + 1][sn], p_rings[ri + 1][si]]

            # Radial chest webbing for front red chest panel (Z=1.02..1.47, front hemisphere)!
            abs_front = abs(angle_diff(theta_mid, 0.0))
            if mat_i == MAT_RED and abs_front < 1.35 and 1.00 < z_mid < 1.48:
                uvs = [chest_radial_uv(p) for p in pts4]
                u0 = uvs[0][0]
                for k in range(1, 4):
                    du = uvs[k][0] - u0
                    if du > 1.0:
                        uvs[k][0] -= 2.0
                    elif du < -1.0:
                        uvs[k][0] += 2.0
                quvs = [(u, v) for u, v in uvs]
            elif mat_i == MAT_RED:
                # Fine crisp cylindrical webbing on neck, back, belt
                u_s0 = 2.6 * si / n_segs
                u_s1 = 2.6 * (si + 1) / n_segs
                v0 = (z_samples[ri] - 0.835) * 2.15
                v1 = (z_samples[ri + 1] - 0.835) * 2.15
                quvs = [(u_s0, v0), (u_s1, v0), (u_s1, v1), (u_s0, v1)]
            else:
                # Crisp fine tactical ripstop ballistic weave (no puffy oversized diamonds!)
                u_s0 = 2.4 * si / n_segs
                u_s1 = 2.4 * (si + 1) / n_segs
                v0 = (z_samples[ri] - 0.835) * 2.6
                v1 = (z_samples[ri + 1] - 0.835) * 2.6
                quvs = [(u_s0, v0), (u_s1, v0), (u_s1, v1), (u_s0, v1)]
            builder.add_face(quad, quvs, mat_i, smooth=True)

    # Bottom & top caps (manifold closed shell!)
    c_bot = sum(p_rings[0], Vector((0, 0, 0))) / n_segs
    vc_bot = builder.add_vert(c_bot, "torso")
    for s in range(n_segs):
        sn = (s + 1) % n_segs
        builder.add_face([vc_bot, v_rings[0][sn], v_rings[0][s]], [(0.5, 0.0), (0.6, 0.05), (0.4, 0.05)], MAT_RED, smooth=True)

    c_top = sum(p_rings[-1], Vector((0, 0, 0))) / n_segs
    vc_top = builder.add_vert(c_top, "torso")
    for s in range(n_segs):
        sn = (s + 1) % n_segs
        builder.add_face([vc_top, v_rings[-1][s], v_rings[-1][sn]], [(0.5, 1.0), (0.4, 0.95), (0.6, 0.95)], MAT_RED, smooth=True)


def build_head_mask(builder: SuitMeshBuilder):
    """
    Build high-res sculpted masked superhero head (36 radial x 24 lat rings)
    with AUTHENTIC RADIAL SPIDER-WEB UVs centered at the bridge of the nose!
    """
    n_segs = 36
    n_lat = 24
    phis = [(-0.465 + 0.935 * (i / (n_lat - 1))) * math.pi for i in range(n_lat)]

    v_rings = []
    pts_rings = []
    for phi in phis:
        vr = []
        pr = []
        for s in range(n_segs):
            theta = (2.0 * math.pi * s) / n_segs
            p = head_surface_point(phi, theta)
            pr.append(p)
            vr.append(builder.add_vert(p, "head"))
        v_rings.append(vr)
        pts_rings.append(pr)

    head_center = Vector((0.0, 0.001, 1.656))
    fwd_axis = Vector((0.0, -1.0, -0.04)).normalized()

    def nose_polar_uv(p: Vector):
        d = (p - head_center).normalized()
        cos_ang = clamp(d.dot(fwd_axis), -1.0, 1.0)
        radial_ang = math.acos(cos_ang)
        ang = math.atan2(d.z + 0.04, d.x)
        u = (ang / (2.0 * math.pi)) * 1.75  # 14 crisp fine radiating spider-web spokes!
        v = radial_ang * 0.56                # ~8-9 fine concentric web rings around mask!
        return (u, v)

    def unwrap_poly_uvs(pts):
        uvs = [list(nose_polar_uv(p)) for p in pts]
        u0 = uvs[0][0]
        half_p = 1.75 * 0.5
        for k in range(1, len(uvs)):
            du = uvs[k][0] - u0
            if du > half_p:
                uvs[k][0] -= 1.75
            elif du < -half_p:
                uvs[k][0] += 1.75
        return [(u, v) for u, v in uvs]

    for i in range(n_lat - 1):
        for s in range(n_segs):
            sn = (s + 1) % n_segs
            pts4 = [pts_rings[i][s], pts_rings[i][sn], pts_rings[i + 1][sn], pts_rings[i + 1][s]]
            verts4 = [v_rings[i][s], v_rings[i][sn], v_rings[i + 1][sn], v_rings[i + 1][s]]
            builder.add_face(verts4, unwrap_poly_uvs(pts4), MAT_RED, smooth=True)

    p_bot = head_surface_point(-0.5 * math.pi, 0.0)
    v_bot = builder.add_vert(p_bot, "head")
    for s in range(n_segs):
        sn = (s + 1) % n_segs
        pts3 = [p_bot, pts_rings[0][sn], pts_rings[0][s]]
        builder.add_face([v_bot, v_rings[0][sn], v_rings[0][s]], unwrap_poly_uvs(pts3), MAT_RED, smooth=True)

    p_top = head_surface_point(0.5 * math.pi, 0.0)
    v_top = builder.add_vert(p_top, "head")
    for s in range(n_segs):
        sn = (s + 1) % n_segs
        pts3 = [p_top, pts_rings[-1][s], pts_rings[-1][sn]]
        builder.add_face([v_top, v_rings[-1][s], v_rings[-1][sn]], unwrap_poly_uvs(pts3), MAT_RED, smooth=True)


# =============================================================================
# 2. RAZOR-SHARP 3D CHEST & BACK SPIDER EMBLEMS + SLEEK SUIT PIPING & BELT
# =============================================================================

def _build_spider_emblem(builder: SuitMeshBuilder, is_front: bool):
    """
    Sculpt razor-sharp Insomniac / MCU Film-Reference 3D Beveled Pearl-White Spider Emblems
    conformed cleanly onto the muscular chest and back surfaces!
    """
    def map_pt(x_off: float, z: float, inflate: float = 0.0):
        rx, _, _, _ = interp_table(z, _TORSO_TABLE)
        ang_off = clamp(x_off / max(rx, 0.08), -1.32, 1.32)
        theta = ang_off if is_front else (math.pi - ang_off)
        p = torso_surface_point(z, theta, inflate=inflate)
        n = torso_surface_normal(z, theta)
        return p, n

    def add_poly_2d(pts_xz, thickness: float, bevel: float):
        surf_pts, surf_nrms = [], []
        for x0, z0 in pts_xz:
            p, n = map_pt(x0, z0, inflate=0.0010)
            surf_pts.append(p)
            surf_nrms.append(n)
        builder.add_conformed_beveled_plate(surf_pts, surf_nrms, thickness, bevel, "torso", MAT_WHITE)

    def add_angular_leg(ctrl_pts, half_widths, thickness: float, mirror_sign: float):
        """
        Continuous curved beveled 3D spider leg conformed flush onto the chest/back surface!
        Samples intermediate curve points along each straight segment so the leg hugs body curvature
        with ZERO hovering tips and 80% fewer vertices than disconnected boxes.
        """
        # Build dense conformed polyline (2 subdivisions per segment -> crisp elbows + tight curve fit!)
        dense_pts = []
        dense_hw = []
        subdivs = 2
        n_ctrl = len(ctrl_pts)
        for i in range(n_ctrl - 1):
            x0, z0 = ctrl_pts[i][0] * mirror_sign, ctrl_pts[i][1]
            x1, z1 = ctrl_pts[i + 1][0] * mirror_sign, ctrl_pts[i + 1][1]
            w0, w1 = half_widths[i], half_widths[i + 1]
            for k in range(subdivs):
                t = k / subdivs
                dense_pts.append((x0 + (x1 - x0) * t, z0 + (z1 - z0) * t))
                dense_hw.append(w0 + (w1 - w0) * t)
        dense_pts.append((ctrl_pts[-1][0] * mirror_sign, ctrl_pts[-1][1]))
        dense_hw.append(half_widths[-1])

        # Build 4-vertex beveled trapezoidal cross-section at each station:
        # [base_L, top_L, top_R, base_R]
        rings_v = []
        m = len(dense_pts)
        for i in range(m):
            cx, cz = dense_pts[i]
            hw = dense_hw[i]
            if i == 0:
                dx, dz = dense_pts[1][0] - cx, dense_pts[1][1] - cz
            elif i == m - 1:
                dx, dz = cx - dense_pts[i - 1][0], cz - dense_pts[i - 1][1]
            else:
                dx, dz = dense_pts[i + 1][0] - dense_pts[i - 1][0], dense_pts[i + 1][1] - dense_pts[i - 1][1]
            dl = math.hypot(dx, dz) + 1e-8
            px, pz = -dz / dl, dx / dl  # perpendicular in 2D (x, z)

            pL, nL = map_pt(cx + px * hw, cz + pz * hw, inflate=0.0008)
            pR, nR = map_pt(cx - px * hw, cz - pz * hw, inflate=0.0008)
            hw_top = hw * 0.62
            pTL, nTL = map_pt(cx + px * hw_top, cz + pz * hw_top, inflate=0.0008)
            pTR, nTR = map_pt(cx - px * hw_top, cz - pz * hw_top, inflate=0.0008)

            v_bL = builder.add_vert(pL - nL * 0.0018, "torso")
            v_tL = builder.add_vert(pTL + nTL * thickness, "torso")
            v_tR = builder.add_vert(pTR + nTR * thickness, "torso")
            v_bR = builder.add_vert(pR - nR * 0.0018, "torso")
            rings_v.append([v_bL, v_tL, v_tR, v_bR])

        # Loft closed trapezoidal cross-section along entire leg
        for i in range(m - 1):
            r0, r1 = rings_v[i], rings_v[i + 1]
            for s in range(4):
                sn = (s + 1) % 4
                quad = [r0[s], r0[sn], r1[sn], r1[s]]
                # Flip winding on mirrored side / back so normals point outward
                if (mirror_sign < 0) ^ (not is_front):
                    quad.reverse()
                builder.add_face(quad, [(0, 0), (0.3, 0), (0.3, 0.3), (0, 0.3)], MAT_WHITE, smooth=False)

        # End caps (manifold!)
        for end_ring, is_start in ((rings_v[0], True), (rings_v[-1], False)):
            cap = list(end_ring)
            if is_start ^ (mirror_sign < 0) ^ (not is_front):
                cap.reverse()
            builder.add_face(cap, [(0, 0), (0.2, 0), (0.2, 0.2), (0, 0.2)], MAT_WHITE, smooth=False)

    if is_front:
        # ---- CHEST SPIDER (Sleek Angular Armored Emblem) ----
        ceph = [
            ( 0.000, 1.376),
            ( 0.015, 1.356),
            ( 0.011, 1.334),
            ( 0.000, 1.326),
            (-0.011, 1.334),
            (-0.015, 1.356),
        ]
        abdo = [
            ( 0.000, 1.330),
            ( 0.020, 1.302),
            ( 0.014, 1.268),
            ( 0.000, 1.230),
            (-0.014, 1.268),
            (-0.020, 1.302),
        ]
        add_poly_2d(ceph, thickness=0.0056, bevel=0.0022)
        add_poly_2d(abdo, thickness=0.0060, bevel=0.0024)

        # 4 razor-sharp angular leg pairs hugging pecs flush with ZERO hovering tip!
        legs = [
            ([(0.009, 1.356), (0.044, 1.388), (0.084, 1.430), (0.122, 1.442)], [0.0052, 0.0046, 0.0036, 0.0009]),
            ([(0.012, 1.345), (0.064, 1.372), (0.118, 1.400), (0.158, 1.396)], [0.0054, 0.0048, 0.0038, 0.0009]),
            ([(0.013, 1.331), (0.072, 1.324), (0.120, 1.292), (0.150, 1.246)], [0.0052, 0.0046, 0.0036, 0.0009]),
            ([(0.011, 1.316), (0.050, 1.282), (0.080, 1.224), (0.090, 1.160)], [0.0050, 0.0044, 0.0034, 0.0009]),
        ]
        for sgn in (1.0, -1.0):
            for pts, hws in legs:
                add_angular_leg(pts, hws, thickness=0.0046, mirror_sign=sgn)
    else:
        # ---- BACK SPIDER (Bold Larger Iconic Back Emblem) ----
        ceph = [
            ( 0.000, 1.412),
            ( 0.021, 1.384),
            ( 0.016, 1.350),
            ( 0.000, 1.338),
            (-0.016, 1.350),
            (-0.021, 1.384),
        ]
        abdo = [
            ( 0.000, 1.344),
            ( 0.029, 1.304),
            ( 0.022, 1.254),
            ( 0.000, 1.202),
            (-0.022, 1.254),
            (-0.029, 1.304),
        ]
        add_poly_2d(ceph, thickness=0.0062, bevel=0.0028)
        add_poly_2d(abdo, thickness=0.0066, bevel=0.0030)

        legs = [
            ([(0.014, 1.380), (0.062, 1.416), (0.110, 1.448), (0.144, 1.456)], [0.0066, 0.0058, 0.0046, 0.0011]),
            ([(0.017, 1.362), (0.080, 1.386), (0.136, 1.396), (0.172, 1.374)], [0.0068, 0.0060, 0.0046, 0.0011]),
            ([(0.017, 1.342), (0.078, 1.320), (0.128, 1.268), (0.146, 1.208)], [0.0066, 0.0058, 0.0044, 0.0011]),
            ([(0.014, 1.320), (0.058, 1.266), (0.088, 1.196), (0.090, 1.135)], [0.0062, 0.0054, 0.0042, 0.0011]),
        ]
        for sgn in (1.0, -1.0):
            for pts, hws in legs:
                add_angular_leg(pts, hws, thickness=0.0052, mirror_sign=sgn)


def build_suit_piping_and_belt(builder: SuitMeshBuilder):
    """Add sleek flush carbon seam piping, sculpted heroic V-belt & low-profile flank cartridges."""
    # 1. Flush tailored V-collar carbon piping (48 samples hugging neck base & clavicles with zero gap!)
    collar_pts = []
    for i in range(48):
        th = 2.0 * math.pi * i / 48
        z_c = 1.504 - 0.044 * gauss(angle_diff(th, 0.0), 0.0, 0.62) - 0.016 * gauss(angle_diff(th, math.pi), 0.0, 0.65)
        collar_pts.append(torso_surface_point(z_c, th, inflate=0.0005))
    builder.add_tube_along_curve(collar_pts, 0.0024, "torso", MAT_CARBON, radial_segs=6, closed_curve=True)

    # 2. Heroic V-belt sleek top & bottom seam piping
    for offset_z in (0.025, -0.025):
        belt_pts = []
        for i in range(40):
            th = 2.0 * math.pi * i / 40
            af = abs(angle_diff(th, 0.0))
            ab = abs(angle_diff(th, math.pi))
            dip = -0.048 * gauss(af, 0.0, 0.50) - 0.028 * gauss(ab, 0.0, 0.50)
            z_b = 1.002 + dip + offset_z
            belt_pts.append(torso_surface_point(z_b, th, inflate=0.0024))
        builder.add_tube_along_curve(belt_pts, 0.0028, "torso", MAT_CARBON, radial_segs=6, closed_curve=True)

    # 3. Sleek beveled diamond belt buckle clasp on front waist
    clasp_2d = [
        ( 0.000, 0.990),
        ( 0.028, 0.980),
        ( 0.020, 0.950),
        ( 0.000, 0.936),
        (-0.020, 0.950),
        (-0.028, 0.980),
    ]
    surf_p, surf_n = [], []
    for cx, cz in clasp_2d:
        rx, _, _, _ = interp_table(cz, _TORSO_TABLE)
        th = cx / max(rx, 0.08)
        surf_p.append(torso_surface_point(cz, th, inflate=0.0014))
        surf_n.append(torso_surface_normal(cz, th))
    builder.add_conformed_beveled_plate(surf_p, surf_n, 0.0052, 0.0024, "torso", MAT_CARBON)

    # 4. Low-profile tactical side web-cartridge micro-pods on belt flanks
    for side_sign in (-1.0, 1.0):
        for ang_deg in (76.0, 102.0):
            th0 = math.radians(ang_deg) * side_sign
            pod_2d = [
                (th0 - 0.08, 1.018),
                (th0 + 0.08, 1.018),
                (th0 + 0.08, 0.986),
                (th0 - 0.08, 0.986),
            ]
            sp = [torso_surface_point(pz, pth, inflate=0.0018) for pth, pz in pod_2d]
            sn = [torso_surface_normal(pz, pth) for pth, pz in pod_2d]
            builder.add_conformed_beveled_plate(sp, sn, 0.0072, 0.0020, "torso", MAT_GUNMETAL)

    # 5. Tailored chest-to-flank V-taper armor seam piping (front & back!)
    for side_sign in (-1.0, 1.0):
        front_seam = []
        for k in range(18):
            t = k / 17.0
            z_s = 0.992 + t * 0.415
            if z_s < 1.245:
                ang = 0.34 + 0.72 * smoothstep(0.995, 1.265, z_s)
            else:
                ang = 1.06 + 0.46 * smoothstep(1.245, 1.405, z_s)
            front_seam.append(torso_surface_point(z_s, ang * side_sign, inflate=0.0020))
        builder.add_tube_along_curve(front_seam, 0.0026, "torso", MAT_CARBON, radial_segs=8, closed_curve=False)

        back_seam = []
        for k in range(18):
            t = k / 17.0
            z_s = 1.000 + t * 0.405
            if z_s < 1.225:
                ang = 0.32 + 0.70 * smoothstep(0.995, 1.245, z_s)
            else:
                ang = 1.02 + 0.48 * smoothstep(1.225, 1.405, z_s)
            th = math.pi - ang * side_sign
            back_seam.append(torso_surface_point(z_s, th, inflate=0.0020))
        builder.add_tube_along_curve(back_seam, 0.0026, "torso", MAT_CARBON, radial_segs=8, closed_curve=False)


# =============================================================================
# 3. SCULPTED ATHLETIC ARMS, SEAMLESS DELTOIDS, HANDS & PRECISION WEB-SHOOTERS
# =============================================================================

# (abs_x, r_y_fb, r_z_ud, y_shift, z_shift)
# Seamless shoulder merge + athletic muscular biceps/triceps/brachioradialis!
_ARM_TABLE = [
    (0.132, 0.072, 0.070,  0.004, -0.012),  # blended deep & wide inside upper torso shoulder!
    (0.172, 0.076, 0.075,  0.003, -0.004),  # medial deltoid / clavicle transition
    (0.212, 0.074, 0.073,  0.002,  0.000),  # outer deltoid cap (sleek, flush, muscular!)
    (0.268, 0.061, 0.061,  0.000, -0.002),  # deltoid insertion
    (0.342, 0.062, 0.062, -0.001, -0.002),  # muscular bicep & horseshoe tricep peak!
    (0.415, 0.054, 0.053,  0.001, -0.002),  # lower upper-arm taper
    (0.470, 0.049, 0.047,  0.004, -0.002),  # athletic elbow joint
    (0.545, 0.055, 0.054, -0.002,  0.001),  # strong muscular brachioradialis forearm!
    (0.625, 0.044, 0.042, -0.002,  0.000),  # forearm taper
    (0.690, 0.035, 0.030, -0.001,  0.000),  # lean athletic wrist approach
    (0.730, 0.033, 0.025,  0.000,  0.000),  # wrist joint (X = +-0.73, Z = 1.45)
]


def _arm_ring_point(side_sign: float, ax: float, phi: float, inflate: float = 0.0) -> Vector:
    ry, rz, ys, zs = interp_table(ax, _ARM_TABLE)
    cp = math.cos(phi)
    sp = math.sin(phi)

    # Sculpted muscle definition
    delt = 0.0072 * gauss(ax, 0.210, 0.045) * (0.35 + 0.65 * smoothstep(-0.2, 0.85, sp))
    bicep = 0.0082 * gauss(ax, 0.340, 0.058) * gauss(angle_diff(phi, 0.22), 0.0, 0.65)
    tricep = 0.0088 * gauss(ax, 0.320, 0.062) * gauss(angle_diff(phi, math.pi - 0.15), 0.0, 0.65)
    elbow_pt = 0.0036 * gauss(ax, 0.470, 0.022) * gauss(angle_diff(phi, math.pi), 0.0, 0.50)
    forearm_m = 0.0068 * gauss(ax, 0.545, 0.052) * gauss(angle_diff(phi, 0.52), 0.0, 0.72)

    disp = delt + bicep + tricep + elbow_pt + forearm_m + inflate
    y = ys - (ry + disp) * cp
    z = 1.450 + zs + (rz + disp) * sp
    return Vector((ax * side_sign, y, z))


def build_arm_and_hand(builder: SuitMeshBuilder, side_sign: float):
    """Build sculpted muscular arm, sleek precision wrist web-shooter, sculpted palm & 5 articulated fingers."""
    side_tag = "L" if side_sign < 0 else "R"
    side_name = "Left" if side_sign < 0 else "Right"
    arm_part = f"arm_{side_tag}"
    hand_part = f"hand_{side_tag}"
    shooter_part = f"shooter_{side_tag}"

    n_segs = 24
    ax_samples = [
        0.134, 0.160, 0.188, 0.218, 0.252, 0.290, 0.332, 0.374, 0.415,
        0.448, 0.470, 0.498, 0.532, 0.566, 0.598, 0.632, 0.666, 0.698, 0.728,
    ]
    v_rings, p_rings = [], []
    for ax in ax_samples:
        vr, pr = [], []
        for s in range(n_segs):
            phi = 2.0 * math.pi * s / n_segs
            p = _arm_ring_point(side_sign, ax, phi)
            pr.append(p)
            vr.append(builder.add_vert(p, arm_part))
        v_rings.append(vr)
        p_rings.append(pr)

    def arm_mat_fn(ax, phi):
        # Heroic red glove gauntlet starting at sleek angled V-cuff
        cuff_x = 0.572 - 0.032 * math.sin(phi)
        if ax >= cuff_x:
            return MAT_RED
        # Smooth heroic red deltoid cap + sleek tapered dorsal racing stripe along outer arm!
        top_ang = abs(angle_diff(phi, math.pi * 0.5))
        if ax < 0.250 and top_ang < 1.55:
            return MAT_RED
        stripe_half = 0.68 - 0.12 * smoothstep(0.25, 0.55, ax)
        if top_ang < stripe_half:
            return MAT_RED
        return MAT_NAVY

    flip_arm = side_sign > 0
    for ri in range(len(ax_samples) - 1):
        ax_m = 0.5 * (ax_samples[ri] + ax_samples[ri + 1])
        for si in range(n_segs):
            sn = (si + 1) % n_segs
            phi_m = 2.0 * math.pi * (si + 0.5) / n_segs
            mat_i = arm_mat_fn(ax_m, phi_m)
            quad = [v_rings[ri][si], v_rings[ri][sn], v_rings[ri + 1][sn], v_rings[ri + 1][si]]
            if mat_i == MAT_RED:
                u0 = 1.05 * si / n_segs
                u1 = 1.05 * (si + 1) / n_segs
                v0 = ax_samples[ri] * 1.95
                v1 = ax_samples[ri + 1] * 1.95
            else:
                # Crisp fine tactical ripstop ballistic weave on inner arms!
                u0 = 1.35 * si / n_segs
                u1 = 1.35 * (si + 1) / n_segs
                v0 = ax_samples[ri] * 2.4
                v1 = ax_samples[ri + 1] * 2.4
            quvs = [(u0, v0), (u1, v0), (u1, v1), (u0, v1)]
            if flip_arm:
                quad.reverse()
                quvs.reverse()
            builder.add_face(quad, quvs, mat_i, smooth=True)

    # Cap both ends inside shoulder & inside wrist (100% manifold!)
    for end_idx, is_start in ((0, True), (-1, False)):
        c_p = sum(p_rings[end_idx], Vector((0, 0, 0))) / n_segs
        vc = builder.add_vert(c_p, arm_part)
        for s in range(n_segs):
            sn = (s + 1) % n_segs
            tri = [vc, v_rings[end_idx][sn], v_rings[end_idx][s]] if is_start else [vc, v_rings[end_idx][s], v_rings[end_idx][sn]]
            if flip_arm:
                tri.reverse()
            builder.add_face(tri, [(0.5, 0.5), (0.6, 0.5), (0.5, 0.6)], MAT_RED, smooth=True)

    # Sleek carbon piping ring on glove gauntlet cuff!
    cuff_pts = []
    for s in range(32):
        phi = 2.0 * math.pi * s / 32
        cx = 0.572 - 0.032 * math.sin(phi)
        cuff_pts.append(_arm_ring_point(side_sign, cx, phi, inflate=0.0022))
    builder.add_tube_along_curve(cuff_pts, 0.0026, arm_part, MAT_CARBON, radial_segs=8, closed_curve=True)

    # ---- 2. Sleek Precision Metallic Gunmetal Wrist Web-Shooter ----
    _build_wrist_web_shooter(builder, side_sign, shooter_part)

    # ---- 3. Sculpted Glove Palm / Hand (ax = 0.728..0.822) ----
    palm_table = [
        (0.726, 0.033, 0.033, 0.024, 0.024,  0.000,  0.000),
        (0.744, 0.038, 0.036, 0.022, 0.021, -0.002,  0.000),
        (0.768, 0.045, 0.040, 0.019, 0.020, -0.003, -0.001),
        (0.794, 0.044, 0.041, 0.018, 0.017, -0.001,  0.001),
        (0.814, 0.040, 0.039, 0.016, 0.015,  0.000,  0.002),
        (0.822, 0.026, 0.025, 0.008, 0.008,  0.000,  0.002),
    ]
    n_p = 24
    p_rings, p_uvs = [], []
    for ax, ryf, ryb, rzt, rzb, yo, zo in palm_table:
        ring, uvs = [], []
        for s in range(n_p):
            phi = 2.0 * math.pi * s / n_p
            cp, sp = math.cos(phi), math.sin(phi)
            ry = ryf if cp >= 0 else ryb
            rz = rzt if sp >= 0 else rzb
            palm_cup = -0.0032 * smoothstep(-0.3, -1.0, sp) * gauss(ax, 0.780, 0.018) * (1.0 - abs(cp) * 0.7)
            knuckles = 0.0026 * smoothstep(0.3, 1.0, sp) * gauss(ax, 0.808, 0.008)
            y = yo - ry * cp
            z = 1.450 + zo + (rz + palm_cup + knuckles) * sp
            ring.append(Vector((ax * side_sign, y, z)))
            uvs.append((0.8 * s / n_p, ax * 1.9))
        uvs.append((0.8, ax * 1.9))
        p_rings.append(ring)
        p_uvs.append(uvs)

    def palm_mat_fn(ri, si, pm):
        phi = 2.0 * math.pi * (si + 0.5) / n_p
        if math.sin(phi) < -0.35 and 1 <= ri <= 3:
            return MAT_CARBON
        return MAT_RED

    builder.add_loft(
        p_rings, p_uvs, part=hand_part, mat_fn=palm_mat_fn,
        closed_ring=True, cap_start=True, cap_end=True, smooth=True, flip=(side_sign > 0),
    )

    # Armored pearl-white dorsal knuckle plate on back of glove (+Z)
    k_pts = [Vector((kx * side_sign, ky, 1.4685)) for kx, ky in [
        (0.774, -0.023), (0.804, -0.025), (0.810, 0.000), (0.804, 0.025), (0.774, 0.021), (0.766, 0.000),
    ]]
    k_nrms = [Vector((0.0, 0.0, 1.0)) for _ in k_pts]
    builder.add_conformed_beveled_plate(k_pts, k_nrms, 0.0028, 0.0018, hand_part, MAT_WHITE)

    # ---- 4. Five Articulated Sculpted Fingers ----
    for fname, _pts, base_r in _FINGER_SPECS:
        chain = _FINGER_CHAINS[(side_name, fname)]
        f_part = f"finger_{side_tag}_{fname}"
        ctrl = [chain[0][1]] + [seg[2] for seg in chain]
        dir0 = (ctrl[1] - ctrl[0]).normalized()
        ctrl[0] = ctrl[0] - dir0 * 0.008

        samples = []
        joint_us = []
        total_len = sum((ctrl[i + 1] - ctrl[i]).length for i in range(len(ctrl) - 1))
        acc = 0.0
        for i in range(len(ctrl) - 1):
            p0, p1 = ctrl[i], ctrl[i + 1]
            sl = (p1 - p0).length
            if i > 0:
                joint_us.append(acc / max(total_len, 1e-6))
            steps = 4
            for k in range(steps):
                t = k / steps
                samples.append((p0.lerp(p1, t), (acc + sl * t) / max(total_len, 1e-6)))
            acc += sl
        samples.append((ctrl[-1], 1.0))

        end_dir = (ctrl[-1] - ctrl[-2]).normalized()
        tip_r = base_r * 0.72
        samples.append((ctrl[-1] + end_dir * (tip_r * 0.55), 1.04))
        samples.append((ctrl[-1] + end_dir * (tip_r * 0.92), 1.08))

        n_fseg = 14
        f_rings, f_uvs = [], []
        for idx, (pt, u) in enumerate(samples):
            if idx == 0:
                tan = (samples[1][0] - samples[0][0]).normalized()
            elif idx == len(samples) - 1:
                tan = (samples[-1][0] - samples[-2][0]).normalized()
            else:
                tan = (samples[idx + 1][0] - samples[idx - 1][0]).normalized()
            up = Vector((0, 0, 1)) if abs(tan.z) < 0.9 else Vector((0, -1, 0))
            side_v = tan.cross(up).normalized()
            up_v = side_v.cross(tan).normalized()

            if u <= 1.0:
                r = base_r * (1.02 - 0.28 * u)
                for ju in joint_us:
                    r += base_r * 0.08 * gauss(u, ju, 0.055)
            elif u <= 1.05:
                r = tip_r * 0.78
            else:
                r = tip_r * 0.34

            ring, uvs = [], []
            for s in range(n_fseg):
                a = 2.0 * math.pi * s / n_fseg
                off = side_v * (math.cos(a) * r * 1.05) + up_v * (math.sin(a) * r * 0.92)
                ring.append(pt + off)
                uvs.append((0.40 * s / n_fseg, u * 0.55))
            uvs.append((0.40, u * 0.55))
            f_rings.append(ring)
            f_uvs.append(uvs)

        builder.add_loft(
            f_rings, f_uvs, part=f_part,
            mat_fn=lambda ri, si, pm: MAT_RED if ri < len(f_rings) - 3 else MAT_CARBON,
            closed_ring=True, cap_start=True, cap_end=True, smooth=True, flip=False,
        )


def _build_wrist_web_shooter(builder: SuitMeshBuilder, side_sign: float, part: str):
    """
    Sleek, low-profile film-reference metallic gunmetal wrist web-shooter:
    - Form-fitting chamfered metallic wrist band (ax = 0.682..0.720)
    - Precision underside spinneret nozzle with stepped muzzle bezel & recessed bore
    - Miniature twin pressurized silver web-fluid cartridges + micro cyan LED status bar
    """
    n_s = 32
    band_profile = [
        (0.680, 0.0005),
        (0.684, 0.0042),
        (0.692, 0.0046),
        (0.695, 0.0030),
        (0.705, 0.0030),
        (0.708, 0.0046),
        (0.716, 0.0042),
        (0.720, 0.0005),
    ]
    rings_p, rings_u = [], []
    for ax, inf in band_profile:
        rp, ru = [], []
        for s in range(n_s):
            phi = 2.0 * math.pi * s / n_s
            extra = 0.0030 * smoothstep(-0.25, -0.95, math.sin(phi))
            rp.append(_arm_ring_point(side_sign, ax, phi, inflate=inf + extra))
            ru.append((s / n_s, (ax - 0.680) * 18.0))
        ru.append((1.0, (ax - 0.680) * 18.0))
        rings_p.append(rp)
        rings_u.append(ru)

    builder.add_loft(
        rings_p, rings_u, part=part, mat_fn=lambda ri, si, pm: MAT_CARBON if ri == 3 else MAT_GUNMETAL,
        closed_ring=True, cap_start=True, cap_end=True, smooth=False, flip=(side_sign > 0),
    )

    # Underside Spinneret Nozzle Barrel + Beveled Muzzle Bezel
    noz_y = -0.003
    noz_z = 1.416
    noz_profile = [
        (0.686, 0.0052, MAT_GUNMETAL),
        (0.690, 0.0092, MAT_GUNMETAL),
        (0.715, 0.0092, MAT_GUNMETAL),
        (0.719, 0.0070, MAT_CARBON),
        (0.728, 0.0072, MAT_GUNMETAL),
        (0.735, 0.0058, MAT_GUNMETAL),
        (0.737, 0.0038, MAT_CARBON),
        (0.729, 0.0032, MAT_CARBON),
    ]
    n_noz = 24
    np_rings, nu_rings = [], []
    for ax, rad, _ in noz_profile:
        rp, ru = [], []
        for s in range(n_noz):
            a = 2.0 * math.pi * s / n_noz
            rp.append(Vector((ax * side_sign, noz_y - math.cos(a) * rad, noz_z + math.sin(a) * rad)))
            ru.append((s / n_noz, (ax - 0.686) * 20.0))
        ru.append((1.0, (ax - 0.686) * 20.0))
        np_rings.append(rp)
        nu_rings.append(ru)

    builder.add_loft(
        np_rings, nu_rings, part=part, mat_fn=lambda ri, si, pm: noz_profile[ri][2],
        closed_ring=True, cap_start=True, cap_end=True, smooth=True, flip=(side_sign > 0),
    )

    # Miniature Twin Silver Pressurized Fluid Cartridges
    for y_off in (-0.0155, 0.0095):
        cy = noz_y + y_off
        cz = 1.421
        cart_prof = [(0.688, 0.0026), (0.691, 0.0044), (0.713, 0.0044), (0.717, 0.0026)]
        cr, cu = [], []
        for ax, rad in cart_prof:
            rp, ru = [], []
            for s in range(16):
                a = 2.0 * math.pi * s / 16
                rp.append(Vector((ax * side_sign, cy - math.cos(a) * rad, cz + math.sin(a) * rad)))
                ru.append((s / 16, ax * 15.0))
            ru.append((1.0, ax * 15.0))
            cr.append(rp)
            cu.append(ru)
        builder.add_loft(
            cr, cu, part=part, mat_fn=lambda ri, si, pm: MAT_WHITE if ri == 1 else MAT_GUNMETAL,
            closed_ring=True, cap_start=True, cap_end=True, smooth=True, flip=(side_sign > 0),
        )

    # Micro Cyan LED Status Indicator on Dorsal Wrist Housing
    led_pts = [
        _arm_ring_point(side_sign, 0.695, math.pi * 0.5 - 0.18, inflate=0.0044),
        _arm_ring_point(side_sign, 0.705, math.pi * 0.5 - 0.18, inflate=0.0044),
        _arm_ring_point(side_sign, 0.705, math.pi * 0.5 + 0.18, inflate=0.0044),
        _arm_ring_point(side_sign, 0.695, math.pi * 0.5 + 0.18, inflate=0.0044),
    ]
    led_nrms = [Vector((0.0, 0.0, 1.0)) for _ in led_pts]
    builder.add_conformed_beveled_plate(led_pts, led_nrms, 0.0020, 0.0008, part, MAT_LED)


# =============================================================================
# 4. SCULPTED ATHLETIC LEGS, SEAMLESS HIP MERGE & HEROIC ACROBAT BOOTS
# =============================================================================

# (z, rx_out, rx_in, ry_front, ry_back, x_shift_from_0.10, y_shift)
_LEG_TABLE = [
    (0.086, 0.040, 0.038, 0.046, 0.048,  0.000,  0.006),  # strong athletic ankle
    (0.145, 0.044, 0.042, 0.048, 0.052,  0.000,  0.006),  # Achilles & lower shin
    (0.225, 0.053, 0.050, 0.055, 0.062,  0.001,  0.008),  # lower calf swell
    (0.330, 0.063, 0.058, 0.060, 0.078,  0.002,  0.011),  # powerful twin-head calf peak!
    (0.420, 0.059, 0.056, 0.060, 0.066,  0.001,  0.005),  # upper calf / below knee
    (0.500, 0.061, 0.059, 0.064, 0.061,  0.000,  0.000),  # sculpted athletic knee (Z=0.50)
    (0.590, 0.072, 0.067, 0.073, 0.072,  0.002, -0.002),  # teardrop VMO & lower quad
    (0.715, 0.087, 0.078, 0.086, 0.086,  0.004, -0.002),  # athletic quad & hamstring sweep
    (0.835, 0.092, 0.082, 0.092, 0.096,  0.002,  0.002),  # upper thigh
    (0.915, 0.088, 0.078, 0.092, 0.104, -0.010,  0.007),  # seamless hip-glute blend!
    (0.972, 0.072, 0.064, 0.078, 0.086, -0.024,  0.006),  # rooted deep inside pelvis!
]


def _leg_ring_point(side_sign: float, z: float, theta: float, inflate: float = 0.0) -> Vector:
    rxo, rxi, ryf, ryb, xs, ys = interp_table(z, _LEG_TABLE)
    ct = math.cos(theta)
    st = math.sin(theta)
    rx = rxo if st >= 0.0 else rxi
    ry = ryf if ct >= 0.0 else ryb

    quad_front = 0.0085 * gauss(z, 0.72, 0.11) * gauss(angle_diff(theta, 0.05), 0.0, 0.65)
    vast_lat = 0.0068 * gauss(z, 0.74, 0.10) * gauss(angle_diff(theta, 1.15), 0.0, 0.55)
    vmo = 0.0056 * gauss(z, 0.56, 0.048) * gauss(angle_diff(theta, -0.78), 0.0, 0.45)
    ham = 0.0065 * gauss(z, 0.73, 0.11) * gauss(angle_diff(theta, math.pi), 0.0, 0.62)
    patella = 0.0058 * gauss(z, 0.502, 0.028) * gauss(angle_diff(theta, 0.0), 0.0, 0.42)
    knee_back = -0.0052 * gauss(z, 0.495, 0.032) * gauss(angle_diff(theta, math.pi), 0.0, 0.48)
    calf = 0.0092 * gauss(z, 0.335, 0.068) * (
        gauss(angle_diff(theta, math.pi - 0.32), 0.0, 0.45)
        + gauss(angle_diff(theta, math.pi + 0.32), 0.0, 0.45)
    )
    shin = 0.0040 * gauss(z, 0.28, 0.12) * gauss(angle_diff(theta, -0.15), 0.0, 0.32)
    malleoli = 0.0038 * gauss(z, 0.095, 0.018) * (
        gauss(angle_diff(theta, 1.55), 0.0, 0.30) + gauss(angle_diff(theta, -1.55), 0.0, 0.30)
    )

    disp = quad_front + vast_lat + vmo + ham + patella + knee_back + calf + shin + malleoli + inflate
    x_center = (0.100 + xs) * side_sign
    x = x_center + (rx + disp) * st * side_sign
    y = ys - (ry + disp) * ct
    return Vector((x, y, z))


def build_leg_and_boot(builder: SuitMeshBuilder, side_sign: float):
    """Build sculpted muscular leg, heroic red acrobat boot, carbon cuff piping & treaded sole."""
    side_tag = "L" if side_sign < 0 else "R"
    leg_part = f"leg_{side_tag}"
    foot_part = f"foot_{side_tag}"

    n_segs = 26
    z_samples = [
        0.086, 0.112, 0.145, 0.188, 0.235, 0.285, 0.332, 0.378, 0.418,
        0.452, 0.482, 0.510, 0.548, 0.592, 0.642, 0.698, 0.755, 0.812,
        0.865, 0.916, 0.968,
    ]
    v_rings, p_rings = [], []
    for z in z_samples:
        vr, pr = [], []
        for s in range(n_segs):
            th = 2.0 * math.pi * s / n_segs
            p = _leg_ring_point(side_sign, z, th)
            pr.append(p)
            vr.append(builder.add_vert(p, leg_part))
        v_rings.append(vr)
        p_rings.append(pr)

    flip_leg = side_sign < 0
    for ri in range(len(z_samples) - 1):
        z_m = 0.5 * (z_samples[ri] + z_samples[ri + 1])
        for si in range(n_segs):
            sn = (si + 1) % n_segs
            th_m = 2.0 * math.pi * (si + 0.5) / n_segs
            boot_top = 0.412 + 0.056 * gauss(angle_diff(th_m, 0.0), 0.0, 0.68)
            mat_i = MAT_RED if z_m <= boot_top else MAT_NAVY
            quad = [v_rings[ri][si], v_rings[ri][sn], v_rings[ri + 1][sn], v_rings[ri + 1][si]]
            if mat_i == MAT_RED:
                u0 = 1.20 * si / n_segs
                u1 = 1.20 * (si + 1) / n_segs
                v0 = z_samples[ri] * 2.10
                v1 = z_samples[ri + 1] * 2.10
            else:
                # Crisp fine tactical ripstop ballistic weave on legs (no oversized cushion diamonds!)
                u0 = 1.65 * si / n_segs
                u1 = 1.65 * (si + 1) / n_segs
                v0 = z_samples[ri] * 2.5
                v1 = z_samples[ri + 1] * 2.5
            quvs = [(u0, v0), (u1, v0), (u1, v1), (u0, v1)]
            if flip_leg:
                quad.reverse()
                quvs.reverse()
            builder.add_face(quad, quvs, mat_i, smooth=True)

    # Cap both ends inside ankle & hip (manifold!)
    for end_idx, is_start, m_cap in ((0, True, MAT_RED), (-1, False, MAT_NAVY)):
        c_p = sum(p_rings[end_idx], Vector((0, 0, 0))) / n_segs
        vc = builder.add_vert(c_p, leg_part)
        for s in range(n_segs):
            sn = (s + 1) % n_segs
            tri = [vc, v_rings[end_idx][sn], v_rings[end_idx][s]] if is_start else [vc, v_rings[end_idx][s], v_rings[end_idx][sn]]
            if flip_leg:
                tri.reverse()
            builder.add_face(tri, [(0.1, 0.1), (0.2, 0.1), (0.1, 0.2)], m_cap, smooth=True)

    # Sleek carbon boot-cuff piping ring tracing the heroic V-peak!
    cuff_pts = []
    for s in range(36):
        th = 2.0 * math.pi * s / 36
        zb = 0.412 + 0.056 * gauss(angle_diff(th, 0.0), 0.0, 0.68)
        cuff_pts.append(_leg_ring_point(side_sign, zb, th, inflate=0.0022))
    builder.add_tube_along_curve(cuff_pts, 0.0026, leg_part, MAT_CARBON, radial_segs=8, closed_curve=True)

    # Subtle flush tactical thigh-to-knee armor seam line down outer thigh (ZERO floating polygons!)
    thigh_seam = []
    for k in range(14):
        t = k / 13.0
        zs = 0.420 + t * 0.460
        th_s = 1.48 - 0.18 * math.sin(t * math.pi)
        thigh_seam.append(_leg_ring_point(side_sign, zs, th_s, inflate=0.0018))
    builder.add_tube_along_curve(thigh_seam, 0.0022, leg_part, MAT_CARBON, radial_segs=6, closed_curve=False)

    # ---- 2. Sculpted Athletic Acrobat Boot Upper (heel Y=+0.052 to toe Y=-0.192!) ----
    boot_slices = [
        ( 0.052, 0.022, 0.021, 0.020, 0.058,  0.000),  # rounded heel rear
        ( 0.042, 0.036, 0.034, 0.014, 0.092,  0.000),  # sculpted heel cup
        ( 0.010, 0.042, 0.039, 0.014, 0.108,  0.000),  # ankle / heel core
        (-0.026, 0.043, 0.039, 0.015, 0.102,  0.001),  # strong athletic instep
        (-0.066, 0.045, 0.041, 0.016, 0.075,  0.002),  # midfoot arch
        (-0.110, 0.049, 0.044, 0.014, 0.056,  0.003),  # ball of foot
        (-0.148, 0.044, 0.041, 0.015, 0.046,  0.002),  # toe box
        (-0.176, 0.032, 0.031, 0.017, 0.037,  0.000),  # sleek toe taper
        (-0.192, 0.017, 0.017, 0.021, 0.031, -0.002),  # aerodynamic toe tip
    ]
    n_b = 24
    b_rings, b_uvs = [], []
    cx_base = 0.100 * side_sign
    for y, wo, wi, zb, zt, xo in boot_slices:
        rp, ru = [], []
        rz = 0.5 * (zt - zb)
        for s in range(n_b):
            a = 2.0 * math.pi * s / n_b
            ca, sa = math.cos(a), math.sin(a)
            w = wo if ca >= 0 else wi
            if sa < 0:
                z = zb + (1.0 + sa) * (rz * 0.25)
                x_scale = 0.88 + 0.12 * (1.0 + sa)
            else:
                z = zb + rz * 0.25 + (zt - (zb + rz * 0.25)) * (sa ** 0.78)
                x_scale = 1.0 - 0.14 * (sa ** 2)
            x = cx_base + (xo + w * x_scale * ca) * side_sign
            rp.append(Vector((x, y, z)))
            ru.append((0.90 * s / n_b, (0.06 - y) * 2.5))
        ru.append((0.90, (0.06 - y) * 2.5))
        b_rings.append(rp)
        b_uvs.append(ru)

    def boot_mat_fn(ri, si, pm):
        a = 2.0 * math.pi * (si + 0.5) / n_b
        if ri <= 1 and math.sin(a) < 0.60:
            return MAT_CARBON
        if ri >= 6 and math.sin(a) < 0.22:
            return MAT_CARBON
        return MAT_RED

    builder.add_loft(
        b_rings, b_uvs, part=foot_part, mat_fn=boot_mat_fn,
        closed_ring=True, cap_start=True, cap_end=True, smooth=True, flip=(side_sign < 0),
    )

    # ---- 3. Beveled Dark Rubber Tactical Boot Sole (DEAD FLAT on Z = 0.000!) ----
    sole_contour_2d = [
        ( 0.000,  0.051),
        ( 0.033,  0.042),
        ( 0.042,  0.008),
        ( 0.040, -0.045),
        ( 0.050, -0.108),
        ( 0.045, -0.154),
        ( 0.028, -0.184),
        ( 0.000, -0.194),
        (-0.026, -0.184),
        (-0.041, -0.154),
        (-0.045, -0.108),
        (-0.037, -0.045),
        (-0.039,  0.008),
        (-0.031,  0.042),
    ]
    n_sc = len(sole_contour_2d)
    sole_tiers = [(0.000, 0.94), (0.004, 1.02), (0.017, 1.01)]
    s_rings, s_uvs = [], []
    for z_t, sc in sole_tiers:
        rp, ru = [], []
        for idx, (lx, ly) in enumerate(sole_contour_2d):
            z_eff = z_t
            if z_t < 0.002 and -0.072 < ly < -0.015:
                z_eff = 0.0035 * gauss(ly, -0.044, 0.020)
            if z_t < 0.002 and ly < -0.168:
                z_eff = 0.0048 * smoothstep(-0.168, -0.194, ly)
            x = cx_base + (lx * sc) * side_sign
            rp.append(Vector((x, ly, z_eff)))
            ru.append((idx / n_sc, z_t * 20.0))
        ru.append((1.0, z_t * 20.0))
        s_rings.append(rp)
        s_uvs.append(ru)

    builder.add_loft(
        s_rings, s_uvs, part=foot_part, mat_fn=lambda ri, si, pm: MAT_CARBON,
        closed_ring=True, cap_start=True, cap_end=True, smooth=False, flip=(side_sign < 0),
    )


# =============================================================================
# 5. EXPRESSIVE MECHANICAL SHUTTERED EYE LENSES (LeftEyeLens & RightEyeLens)
# =============================================================================

def build_eye_lens_object(name: str, side_sign: float, materials):
    """
    Iconic Film-Reference Expressive Mechanical Shuttered Spider-Man Eye Lens:
    - Bold swept teardrop-almond heroic expression, conformed cleanly to the face mask
    - Glossy black beveled outer rim (thicker at outer-upper brow wing, razor sharp at inner nose!)
    - Stepped metallic gunmetal mechanical aperture shutter ring
    - Domed softly glowing pearlescent white eye lens!
    """
    n_seg = 40
    outer_xz, inner_xz, shutter_xz = [], [], []

    # Bold iconic Spider-Man eye proportions matched to our sculpted head (Z=1.548..1.780)
    def eval_top(t):
        p0 = (0.0105, 1.6470)  # razor sharp inner nasal corner
        p1 = (0.0245, 1.6745)
        p2 = (0.0565, 1.6960)  # bold high heroic brow peak!
        p3 = (0.0755, 1.6865)  # swept outer temple wing!
        u = 1.0 - t
        x = u**3*p0[0] + 3*u**2*t*p1[0] + 3*u*t**2*p2[0] + t**3*p3[0]
        z = u**3*p0[1] + 3*u**2*t*p1[1] + 3*u*t**2*p2[1] + t**3*p3[1]
        return x, z

    def eval_bot(t):
        p0 = (0.0755, 1.6865)
        p1 = (0.0670, 1.6435)
        p2 = (0.0360, 1.6320)
        p3 = (0.0105, 1.6470)
        u = 1.0 - t
        x = u**3*p0[0] + 3*u**2*t*p1[0] + 3*u*t**2*p2[0] + t**3*p3[0]
        z = u**3*p0[1] + 3*u**2*t*p1[1] + 3*u*t**2*p2[1] + t**3*p3[1]
        return x, z

    half_n = n_seg // 2
    cx_eye = 0.0420
    cz_eye = 1.6625
    for i in range(n_seg):
        if i < half_n:
            t = i / half_n
            ax, az = eval_top(t)
            rim_frac = 0.25 + 0.15 * math.sin(t * math.pi) + 0.07 * t
        else:
            t = (i - half_n) / half_n
            ax, az = eval_bot(t)
            rim_frac = 0.21 + 0.10 * math.sin(t * math.pi) + 0.05 * (1.0 - t)

        outer_xz.append((ax * side_sign, az))
        ix = ax + (cx_eye - ax) * rim_frac
        iz = az + (cz_eye - az) * rim_frac
        inner_xz.append((ix * side_sign, iz))
        sx = ax + (cx_eye - ax) * (rim_frac + 0.10)
        sz = az + (cz_eye - az) * (rim_frac + 0.10)
        shutter_xz.append((sx * side_sign, sz))

    eye_center_w, eye_center_n = head_point_at_xz(cx_eye * side_sign, cz_eye, inflate=0.0040)

    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")

    def to_local(p_world: Vector) -> Vector:
        return p_world - eye_center_w

    def add_f(verts, uvs, mat_i, smooth=True):
        f = bm.faces.new(verts)
        f.material_index = mat_i
        f.smooth = smooth
        for l, uv in zip(f.loops, uvs):
            l[uv_layer].uv = uv
        return f

    ring_verts = [[] for _ in range(7)]
    for i in range(n_seg):
        ox, oz = outer_xz[i]
        ix, iz = inner_xz[i]
        sx, sz = shutter_xz[i]
        p_out, n_out = head_point_at_xz(ox, oz, 0.0)
        p_in, n_in = head_point_at_xz(ix, iz, 0.0)
        p_sh, n_sh = head_point_at_xz(sx, sz, 0.0)
        mx = ox * 0.72 + ix * 0.28
        mz = oz * 0.72 + iz * 0.28
        p_cr, n_cr = head_point_at_xz(mx, mz, 0.0)

        ring_verts[0].append(bm.verts.new(to_local(p_out - n_out * 0.0022)))
        ring_verts[1].append(bm.verts.new(to_local(p_out + n_out * 0.0052)))
        ring_verts[2].append(bm.verts.new(to_local(p_cr + n_cr * 0.0080)))
        ring_verts[3].append(bm.verts.new(to_local(p_in + n_in * 0.0070)))
        ring_verts[4].append(bm.verts.new(to_local(p_in + n_in * 0.0044)))
        ring_verts[5].append(bm.verts.new(to_local(p_sh + n_sh * 0.0046)))
        ring_verts[6].append(bm.verts.new(to_local(p_sh + n_sh * 0.0036)))

    test_v0 = ring_verts[1][1].co - ring_verts[1][0].co
    test_v1 = ring_verts[2][0].co - ring_verts[1][0].co
    need_flip = test_v0.cross(test_v1).dot(eye_center_n) < 0

    tier_mats = [MAT_CARBON, MAT_CARBON, MAT_CARBON, MAT_CARBON, MAT_GUNMETAL, MAT_GUNMETAL]
    tier_smooth = [False, True, True, False, False, False]
    for r in range(6):
        for i in range(n_seg):
            j = (i + 1) % n_seg
            q = [ring_verts[r][i], ring_verts[r][j], ring_verts[r + 1][j], ring_verts[r + 1][i]]
            quv = [(i / n_seg, r * 0.15), ((i + 1) / n_seg, r * 0.15), ((i + 1) / n_seg, (r + 1) * 0.15), (i / n_seg, (r + 1) * 0.15)]
            if need_flip:
                q.reverse()
                quv.reverse()
            add_f(q, quv, tier_mats[r], smooth=tier_smooth[r])

    lens_mid_verts = []
    for i in range(n_seg):
        sx, sz = shutter_xz[i]
        lx = sx * 0.50 + (cx_eye * side_sign) * 0.50
        lz = sz * 0.50 + cz_eye * 0.50
        p_l, n_l = head_point_at_xz(lx, lz, 0.0)
        lens_mid_verts.append(bm.verts.new(to_local(p_l + n_l * 0.0054)))

    v_lens_center = bm.verts.new(to_local(eye_center_w + eye_center_n * 0.0022))

    for i in range(n_seg):
        j = (i + 1) % n_seg
        q = [ring_verts[6][i], ring_verts[6][j], lens_mid_verts[j], lens_mid_verts[i]]
        quv = [(i / n_seg, 0.0), ((i + 1) / n_seg, 0.0), ((i + 1) / n_seg, 0.5), (i / n_seg, 0.5)]
        if need_flip:
            q.reverse()
            quv.reverse()
        add_f(q, quv, MAT_EYE, smooth=True)

        tri = [lens_mid_verts[i], lens_mid_verts[j], v_lens_center]
        tuv = [(i / n_seg, 0.5), ((i + 1) / n_seg, 0.5), (0.5, 1.0)]
        if need_flip:
            tri.reverse()
            tuv.reverse()
        add_f(tri, tuv, MAT_EYE, smooth=True)

    # Close back inside skull -> 100% closed manifold!
    v_back_center = bm.verts.new(to_local(eye_center_w - eye_center_n * 0.0080))
    for i in range(n_seg):
        j = (i + 1) % n_seg
        tri = [ring_verts[0][j], ring_verts[0][i], v_back_center]
        tuv = [(0.0, 0.0), (0.1, 0.0), (0.05, 0.1)]
        if need_flip:
            tri.reverse()
            tuv.reverse()
        add_f(tri, tuv, MAT_CARBON, smooth=False)

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for m in materials:
        me.materials.append(m)
    me.update()

    obj = bpy.data.objects.new(name, me)
    obj.location = eye_center_w
    bpy.context.collection.objects.link(obj)
    return obj, eye_center_w


# =============================================================================
# 6. 50-BONE ARTICULATED HUMANOID ARMATURE (EXACT IK BONE NAMES & COORDS)
# =============================================================================

def build_armature():
    arm_data = bpy.data.armatures.new("HeroSpider_Rig")
    arm_obj = bpy.data.objects.new("Armature", arm_data)
    bpy.context.collection.objects.link(arm_obj)
    bpy.context.view_layer.objects.active = arm_obj
    bpy.ops.object.mode_set(mode="EDIT")
    eb = arm_data.edit_bones

    def add_bone(name, head, tail, parent=None, connect=False, roll_axis=Vector((0, -1, 0))):
        b = eb.new(name)
        b.head = Vector(head)
        b.tail = Vector(tail)
        if parent is not None:
            b.parent = eb[parent]
            b.use_connect = connect
        b.align_roll(roll_axis)
        return b

    # Spine & Head Chain (exact coordinates!)
    add_bone("Hips",   (0.0, 0.0, 0.95), (0.0, 0.0, 1.06), None,     False, Vector((0, -1, 0)))
    add_bone("Spine",  (0.0, 0.0, 1.06), (0.0, 0.0, 1.20), "Hips",   True,  Vector((0, -1, 0)))
    add_bone("Spine1", (0.0, 0.0, 1.20), (0.0, 0.0, 1.35), "Spine",  True,  Vector((0, -1, 0)))
    add_bone("Spine2", (0.0, 0.0, 1.35), (0.0, 0.0, 1.51), "Spine1", True,  Vector((0, -1, 0)))
    add_bone("Neck",   (0.0, 0.0, 1.51), (0.0, 0.0, 1.60), "Spine2", True,  Vector((0, -1, 0)))
    add_bone("Head",   (0.0, 0.0, 1.60), (0.0, 0.0, 1.78), "Neck",   True,  Vector((0, -1, 0)))

    # Left & Right Arms + Hands + Articulated Fingers
    for side, sx in (("Left", -1.0), ("Right", 1.0)):
        add_bone(f"{side}Shoulder", (0.045 * sx, 0.0, 1.43), (0.19 * sx, 0.0, 1.45), "Spine2",          False, Vector((0, 0, 1)))
        add_bone(f"{side}Arm",      (0.19 * sx,  0.0, 1.45), (0.47 * sx, 0.0, 1.45), f"{side}Shoulder", True,  Vector((0, 0, 1)))
        add_bone(f"{side}ForeArm",  (0.47 * sx,  0.0, 1.45), (0.73 * sx, 0.0, 1.45), f"{side}Arm",      True,  Vector((0, 0, 1)))
        add_bone(f"{side}Hand",     (0.73 * sx,  0.0, 1.45), (0.815 * sx, 0.0, 1.45), f"{side}ForeArm", True,  Vector((0, 0, 1)))

        for fname, _, _ in _FINGER_SPECS:
            segs = _FINGER_CHAINS[(side, fname)]
            for idx, (bname, p0, p1) in enumerate(segs):
                par = f"{side}Hand" if idx == 0 else segs[idx - 1][0]
                add_bone(bname, p0, p1, par, connect=(idx > 0), roll_axis=Vector((0, 0, 1)))

    # Left & Right Legs + Feet + Toes (exact coordinates!)
    for side, sx in (("Left", -1.0), ("Right", 1.0)):
        add_bone(f"{side}UpLeg",   (0.10 * sx,  0.00, 0.93), (0.10 * sx,  0.00, 0.50), "Hips",          False, Vector((0, -1, 0)))
        add_bone(f"{side}Leg",     (0.10 * sx,  0.00, 0.50), (0.10 * sx,  0.00, 0.08), f"{side}UpLeg",  True,  Vector((0, -1, 0)))
        add_bone(f"{side}Foot",    (0.10 * sx,  0.00, 0.08), (0.10 * sx, -0.12, 0.02), f"{side}Leg",    True,  Vector((0, 0, 1)))
        add_bone(f"{side}ToeBase", (0.10 * sx, -0.12, 0.02), (0.10 * sx, -0.192, 0.018), f"{side}Foot", True,  Vector((0, 0, 1)))

    bpy.ops.object.mode_set(mode="OBJECT")
    return arm_obj


def parent_object_to_bone(obj, arm_obj, bone_name: str, world_pos: Vector):
    """Parent `obj` directly to `bone_name` on `arm_obj` preserving exact world_pos in Blender & glTF."""
    bpy.context.view_layer.update()
    pbone = arm_obj.pose.bones[bone_name]
    bone = arm_obj.data.bones[bone_name]
    obj.parent = arm_obj
    obj.parent_type = "BONE"
    obj.parent_bone = bone_name
    tail_offset = Matrix.Translation((0.0, bone.length, 0.0))
    bone_tail_world = arm_obj.matrix_world @ pbone.matrix @ tail_offset
    obj.matrix_parent_inverse = bone_tail_world.inverted()
    obj.location = world_pos
    obj.rotation_euler = (0.0, 0.0, 0.0)
    obj.scale = (1.0, 1.0, 1.0)
    bpy.context.view_layer.update()


# =============================================================================
# GLB SELF-VERIFICATION
# =============================================================================

REQUIRED_BONES = [
    "Hips", "Spine", "Spine1", "Spine2", "Neck", "Head",
    "LeftShoulder", "LeftArm", "LeftForeArm", "LeftHand",
    "LeftIndex1", "LeftMiddle1", "LeftRing1", "LeftPinky1", "LeftThumb1",
    "RightShoulder", "RightArm", "RightForeArm", "RightHand",
    "RightIndex1", "RightMiddle1", "RightRing1", "RightPinky1", "RightThumb1",
    "LeftUpLeg", "LeftLeg", "LeftFoot", "LeftToeBase",
    "RightUpLeg", "RightLeg", "RightFoot", "RightToeBase",
]


def verify_glb(glb_path: str):
    """Parse exported GLB JSON chunk to verify all required bones, skinning, eye hierarchy & lean size."""
    with open(glb_path, "rb") as f:
        magic, version, total_len = struct.unpack("<4sII", f.read(12))
        assert magic == b"glTF", f"Invalid GLB magic: {magic}"
        chunk_len, chunk_type = struct.unpack("<I4s", f.read(8))
        assert chunk_type == b"JSON"
        gltf = json.loads(f.read(chunk_len).decode("utf-8"))

    nodes = gltf.get("nodes", [])
    name_to_idx = {n.get("name"): i for i, n in enumerate(nodes) if "name" in n}

    missing = [b for b in REQUIRED_BONES if b not in name_to_idx]
    assert not missing, f"Missing required bones in exported GLB: {missing}"

    skins = gltf.get("skins", [])
    assert len(skins) >= 1, "No skins found in exported GLB!"
    joint_count = len(skins[0]["joints"])

    parent_map = {}
    for idx, nd in enumerate(nodes):
        for ch in nd.get("children", []):
            parent_map[ch] = idx

    def node_local_mat(nd):
        if "matrix" in nd:
            m = nd["matrix"]
            return Matrix([m[0:4], m[4:8], m[8:12], m[12:16]]).transposed()
        t = nd.get("translation", [0.0, 0.0, 0.0])
        r = nd.get("rotation", [0.0, 0.0, 0.0, 1.0])
        s = nd.get("scale", [1.0, 1.0, 1.0])
        q = Quaternion((r[3], r[0], r[1], r[2]))
        return Matrix.Translation(t) @ q.to_matrix().to_4x4() @ Matrix.Diagonal((s[0], s[1], s[2], 1.0))

    def node_world_pos(idx):
        chain = []
        cur = idx
        while cur is not None:
            chain.append(cur)
            cur = parent_map.get(cur)
        m = Matrix.Identity(4)
        for c in reversed(chain):
            m = m @ node_local_mat(nodes[c])
        return m.translation

    head_idx = name_to_idx["Head"]
    head_children = set(nodes[head_idx].get("children", []))
    for eye_name in ("LeftEyeLens", "RightEyeLens"):
        assert eye_name in name_to_idx, f"Missing {eye_name} node in GLB!"
        eidx = name_to_idx[eye_name]
        assert eidx in head_children, f"{eye_name} is NOT a direct child of Head in GLB! children={head_children}"
        epos = node_world_pos(eidx)
        print(f"[VERIFY OK] {eye_name} glTF Y-up world pos = ({epos.x:+.4f}, {epos.y:+.4f}, {epos.z:+.4f})")
        assert 1.60 < epos.y < 1.73, f"{eye_name} Y height looks wrong in glTF: {epos}"
        assert epos.z > 0.06, f"{eye_name} should face +Z in glTF Y-up: {epos}"

    mat_names = [m.get("name") for m in gltf.get("materials", [])]
    size_kb = os.path.getsize(glb_path) / 1024.0
    assert size_kb < 1536.0, f"GLB exceeds 1.5 MB limit: {size_kb:.1f} KB"
    print(f"[VERIFY OK] GLB={size_kb:.1f} KB | skins={len(skins)} ({joint_count} joints) | materials={mat_names}")
    print(f"[VERIFY OK] All {len(REQUIRED_BONES)} required IK bones present! LeftEyeLens & RightEyeLens parented to Head!")


def render_extra_views(scratch_dir: str):
    """Optional scratch close-up (bust/mask/chest) & back-3/4 renders for thorough visual QA."""
    if not scratch_dir or not os.path.isdir(scratch_dir):
        return
    scene = bpy.context.scene
    cam = scene.camera
    if not cam:
        return
    views = [
        ("hero_closeup_bust.png", Vector((0.36, -0.78, 1.56)), Vector((0.0, -0.02, 1.46)), 52),
        ("hero_back_34.png",      Vector((-1.45, 1.85, 1.38)), Vector((0.0, 0.0, 1.05)),  42),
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
    materials = create_suit_materials()

    builder = SuitMeshBuilder()
    build_torso(builder)
    build_head_mask(builder)
    _build_spider_emblem(builder, is_front=True)
    _build_spider_emblem(builder, is_front=False)
    build_suit_piping_and_belt(builder)

    for side_sign in (-1.0, 1.0):
        build_arm_and_hand(builder, side_sign)
        build_leg_and_boot(builder, side_sign)

    bmesh.ops.recalc_face_normals(builder.bm, faces=builder.bm.faces)

    builder.bm.verts.ensure_lookup_table()
    part_ids = [v[builder.part_layer] for v in builder.bm.verts]
    part_names = builder.part_names

    me = bpy.data.meshes.new("HeroSpider_Suit")
    builder.bm.to_mesh(me)
    builder.bm.free()
    for m in materials:
        me.materials.append(m)
    me.update()

    suit_obj = bpy.data.objects.new("HeroSpider_Suit", me)
    bpy.context.collection.objects.link(suit_obj)

    left_eye_obj, left_eye_pos = build_eye_lens_object("LeftEyeLens", -1.0, materials)
    right_eye_obj, right_eye_pos = build_eye_lens_object("RightEyeLens", 1.0, materials)

    arm_obj = build_armature()

    vg_map = {b.name: suit_obj.vertex_groups.new(name=b.name) for b in arm_obj.data.bones}
    for vi, vert in enumerate(me.vertices):
        p_name = part_names[part_ids[vi]]
        weights = compute_vertex_weights(p_name, vert.co)
        for bname, wval in weights.items():
            if bname in vg_map:
                vg_map[bname].add([vi], wval, "REPLACE")

    suit_obj.parent = arm_obj
    arm_mod = suit_obj.modifiers.new(name="Armature", type="ARMATURE")
    arm_mod.object = arm_obj

    parent_object_to_bone(left_eye_obj, arm_obj, "Head", left_eye_pos)
    parent_object_to_bone(right_eye_obj, arm_obj, "Head", right_eye_pos)

    bpy.context.view_layer.update()
    z_min = min((suit_obj.matrix_world @ v.co).z for v in me.vertices)
    z_max = max((suit_obj.matrix_world @ v.co).z for v in me.vertices)
    x_min = min((suit_obj.matrix_world @ v.co).x for v in me.vertices)
    x_max = max((suit_obj.matrix_world @ v.co).x for v in me.vertices)
    print(f"[STATS] Suit verts={len(me.vertices)}, polys={len(me.polygons)}, bones={len(arm_obj.data.bones)}")
    print(f"[STATS] Bounds Z=[{z_min:.4f}, {z_max:.4f}] (height={z_max - z_min:.4f}m), X=[{x_min:.4f}, {x_max:.4f}]")
    print(f"[STATS] LeftEyeLens world={left_eye_obj.matrix_world.translation}, RightEyeLens world={right_eye_obj.matrix_world.translation}")

    join_by_material_or_export(OUT_GLB, render_png=OUT_PNG, keep_armature=True)
    verify_glb(OUT_GLB)

    scratch_dir = os.environ.get("HERO_SCRATCH_RENDER_DIR", "")
    if scratch_dir:
        render_extra_views(scratch_dir)


if __name__ == "__main__":
    main()
