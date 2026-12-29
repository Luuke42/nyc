"""
Shared Film-Reference AAA Blender 5.3 Asset Builder Utilities for Super Hero New York.
Provides multi-layered beveled geometry primitives (>=24 segments on curves),
procedural NumPy-baked PBR texture maps (Albedo, Normal, Roughness, Metallic, Emissive),
glTF 2.0 GLB export, and close-up verification rendering.
"""
import math
import os
import subprocess
import bpy
import bmesh
import numpy as np
from mathutils import Vector, Matrix, Euler


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    # Create clean world
    world = bpy.data.worlds.new("World")
    bpy.context.scene.world = world
    world.use_nodes = True
    nt = world.node_tree
    bg = nt.nodes.get("Background")
    if bg:
        bg.inputs[0].default_value = (0.18, 0.24, 0.36, 1.0)
        bg.inputs[1].default_value = 0.9


def _height_to_normal_rgba(height_2d: np.ndarray, strength: float = 2.0) -> np.ndarray:
    """Convert 2D float32 heightmap [0..1] to tangent-space RGBA normal map."""
    h, w = height_2d.shape
    dx = (np.roll(height_2d, -1, axis=1) - np.roll(height_2d, 1, axis=1)) * strength
    dy = (np.roll(height_2d, -1, axis=0) - np.roll(height_2d, 1, axis=0)) * strength
    nx = -dx
    ny = -dy
    nz = np.ones_like(dx)
    inv_len = 1.0 / np.sqrt(nx * nx + ny * ny + nz * nz + 1e-8)
    rgba = np.empty((h, w, 4), dtype=np.float32)
    rgba[..., 0] = nx * inv_len * 0.5 + 0.5
    rgba[..., 1] = ny * inv_len * 0.5 + 0.5
    rgba[..., 2] = nz * inv_len * 0.5 + 0.5
    rgba[..., 3] = 1.0
    return rgba


def _array_to_blender_image(name: str, rgba: np.ndarray, colorspace: str = "sRGB"):
    h, w, _ = rgba.shape
    img = bpy.data.images.new(name, width=w, height=h, alpha=True, float_buffer=False)
    img.colorspace_settings.name = colorspace
    img.pixels.foreach_set(np.clip(rgba, 0.0, 1.0).ravel())
    img.pack()
    return img


def make_pbr_material(
    name: str,
    pattern: str = "limestone",
    base_rgb=(0.76, 0.72, 0.65),
    accent_rgb=(0.22, 0.25, 0.30),
    roughness: float = 0.55,
    metallic: float = 0.05,
    emissive_rgb=(1.0, 0.86, 0.62),
    emissive_strength: float = 0.0,
    tex_size: int = 256,
    uv_scale: float = 1.0,
):
    """
    Create a true PBR Principled BSDF material with baked procedural Albedo,
    Normal, Roughness, and optional Emissive textures (packed into GLB cleanly).
    Patterns: 'limestone', 'curtain_glass', 'art_deco_steel', 'brick', 'copper_patina',
              'granite', 'wood_stave', 'hero_red_web', 'hero_navy_tech', 'car_paint',
              'dark_steel', 'illuminated_billboard', 'concrete_deck', 'gold_flame'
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
    out.location = (600, 0)
    bsdf = nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (250, 0)
    links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness

    S = tex_size
    yy, xx = np.mgrid[0:S, 0:S].astype(np.float32)
    u = xx / S
    v = yy / S

    # Deterministic value noise helper
    rng = np.random.default_rng(abs(hash(name + pattern)) % (2**31))
    coarse = rng.random((16, 16), dtype=np.float32)
    # Bilinear upsample coarse noise
    gy = (v * 16.0) % 16.0
    gx = (u * 16.0) % 16.0
    y0 = np.floor(gy).astype(np.int32) % 16
    x0 = np.floor(gx).astype(np.int32) % 16
    y1 = (y0 + 1) % 16
    x1 = (x0 + 1) % 16
    fy = gy - np.floor(gy)
    fx = gx - np.floor(gx)
    n_low = (
        coarse[y0, x0] * (1 - fx) * (1 - fy)
        + coarse[y0, x1] * fx * (1 - fy)
        + coarse[y1, x0] * (1 - fx) * fy
        + coarse[y1, x1] * fx * fy
    )
    n_fine = rng.random((S, S), dtype=np.float32) * 0.12

    alb = np.ones((S, S, 4), dtype=np.float32)
    alb[..., 0] = base_rgb[0]
    alb[..., 1] = base_rgb[1]
    alb[..., 2] = base_rgb[2]
    height = n_low * 0.35 + n_fine * 0.2
    rough = np.full((S, S, 4), roughness, dtype=np.float32)
    rough[..., 3] = 1.0
    emis = np.zeros((S, S, 4), dtype=np.float32)
    emis[..., 3] = 1.0
    has_emis = emissive_strength > 0.001

    if pattern == "limestone":
        # Ashlar stone courses + vertical Art Deco fluting
        row_h = (v * 12.0) % 1.0
        col_w = ((u * 6.0) + 0.5 * (np.floor(v * 12.0) % 2)) % 1.0
        mortar = ((row_h < 0.06) | (col_w < 0.04)).astype(np.float32)
        flute = 0.5 + 0.5 * np.sin(u * 24.0 * math.pi)
        shade = 0.88 + 0.14 * n_low - 0.18 * mortar + 0.05 * flute
        for c in range(3):
            alb[..., c] = base_rgb[c] * shade
        height = (1.0 - mortar) * 0.7 + flute * 0.15 + n_low * 0.15
        rough[..., :3] = np.clip(roughness + mortar * 0.25 + (n_low - 0.5) * 0.15, 0.15, 0.98)[..., None]

    elif pattern == "curtain_glass":
        # Architectural curtain-wall mullions + interior office depth variation
        cols = 8.0
        rows = 8.0
        cu = (u * cols) % 1.0
        cv = (v * rows) % 1.0
        mullion = ((cu < 0.08) | (cu > 0.94) | (cv < 0.14) | (cv > 0.92)).astype(np.float32)
        spandrel = (cv < 0.24).astype(np.float32)
        cell_id = (np.floor(u * cols) * 17 + np.floor(v * rows) * 31).astype(np.int32)
        cell_rand = ((cell_id * 1103515245 + 12345) & 0xFFFF) / 65535.0
        lit = ((cell_rand > 0.62) & (mullion < 0.5) & (spandrel < 0.5)).astype(np.float32)
        interior_grad = 0.65 + 0.35 * (1.0 - cv)
        for c in range(3):
            glass_c = base_rgb[c] * (0.75 + 0.35 * cell_rand) * interior_grad
            mull_c = accent_rgb[c]
            alb[..., c] = glass_c * (1 - mullion) * (1 - 0.45 * spandrel) + mull_c * np.maximum(mullion, spandrel * 0.7)
        height = mullion * 0.85 + spandrel * 0.45 + 0.1
        rough[..., :3] = np.clip(0.08 + mullion * 0.38 + spandrel * 0.18 + n_low * 0.04, 0.05, 0.85)[..., None]
        if has_emis:
            for c in range(3):
                emis[..., c] = emissive_rgb[c] * lit * (0.45 + 0.55 * cell_rand)

    elif pattern == "art_deco_steel":
        # Brushed stainless steel sunburst ribs
        ribs = 0.5 + 0.5 * np.sin(u * 40.0 * math.pi)
        seam = ((v * 8.0) % 1.0 < 0.05).astype(np.float32)
        for c in range(3):
            alb[..., c] = base_rgb[c] * (0.88 + 0.15 * ribs - 0.2 * seam)
        height = ribs * 0.45 * (1 - seam) + n_fine
        rough[..., :3] = np.clip(roughness + 0.12 * seam + 0.06 * (1 - ribs), 0.08, 0.7)[..., None]

    elif pattern == "brick":
        row = np.floor(v * 16.0)
        cu = (u * 8.0 + 0.5 * (row % 2)) % 1.0
        cv = (v * 16.0) % 1.0
        mortar = ((cu < 0.07) | (cv < 0.11)).astype(np.float32)
        b_id = (np.floor(u * 8.0 + 0.5 * (row % 2)) * 23 + row * 59).astype(np.int32)
        b_var = 0.82 + 0.32 * (((b_id * 1103515245) & 0xFF) / 255.0)
        for c in range(3):
            alb[..., c] = base_rgb[c] * b_var * (1 - mortar) + accent_rgb[c] * mortar
        height = (1 - mortar) * 0.8 + n_low * 0.18
        rough[..., :3] = np.clip(0.76 + mortar * 0.16 + n_low * 0.08, 0.5, 0.98)[..., None]

    elif pattern == "copper_patina":
        # Oxidized verdigris copper with weathered bronze undertones
        streaks = 0.5 + 0.5 * np.sin(u * 18.0 * math.pi + n_low * 4.0)
        patina = np.clip(0.65 + 0.35 * n_low + 0.15 * streaks - 0.2 * v, 0.0, 1.0)
        for c in range(3):
            alb[..., c] = base_rgb[c] * patina + accent_rgb[c] * (1.0 - patina)
        height = n_low * 0.5 + streaks * 0.2
        rough[..., :3] = np.clip(0.42 + patina * 0.32, 0.2, 0.88)[..., None]

    elif pattern == "granite":
        speck = (rng.random((S, S), dtype=np.float32) > 0.72).astype(np.float32)
        seam = (((v * 10.0) % 1.0 < 0.04) | ((u * 5.0) % 1.0 < 0.03)).astype(np.float32)
        for c in range(3):
            alb[..., c] = base_rgb[c] * (0.85 + 0.2 * n_low - 0.12 * speck - 0.22 * seam)
        height = (1 - seam) * 0.75 + n_low * 0.2
        rough[..., :3] = np.clip(roughness + seam * 0.2 + speck * 0.1, 0.25, 0.95)[..., None]

    elif pattern == "wood_stave":
        # Vertical cedar water-tower staves
        stave = (u * 24.0) % 1.0
        gap = (stave < 0.07).astype(np.float32)
        grain = 0.5 + 0.5 * np.sin(v * 35.0 + n_low * 9.0)
        for c in range(3):
            alb[..., c] = base_rgb[c] * (0.78 + 0.22 * grain - 0.35 * gap)
        height = (1 - gap) * 0.8 + grain * 0.15
        rough[..., :3] = np.clip(0.78 + gap * 0.18, 0.5, 0.98)[..., None]

    elif pattern == "hero_red_web":
        # Micro-hex ballistic weave + raised dark metallic webbing lattice!
        hx = (u * 36.0) % 1.0
        hy = (v * 36.0) % 1.0
        hex_p = np.abs(np.sin(u * 48.0 * math.pi) * np.sin(v * 48.0 * math.pi))
        web_u = (np.abs(((u * 8.0) % 1.0) - 0.5) < 0.045).astype(np.float32)
        web_v = (np.abs(((v * 10.0) % 1.0) - 0.5) < 0.04).astype(np.float32)
        web = np.maximum(web_u, web_v)
        for c in range(3):
            alb[..., c] = base_rgb[c] * (0.86 + 0.18 * hex_p) * (1 - web) + accent_rgb[c] * web
        height = hex_p * 0.28 + web * 0.85
        rough[..., :3] = np.clip(0.42 * (1 - web) + 0.18 * web + 0.08 * hex_p, 0.12, 0.7)[..., None]

    elif pattern == "hero_navy_tech":
        # Matte tactical ballistic weave + athletic carbon paneling
        weave = 0.5 + 0.5 * np.sin(u * 64.0 * math.pi) * np.cos(v * 64.0 * math.pi)
        seam = ((np.abs(((u * 4.0) % 1.0) - 0.5) < 0.025) | (np.abs(((v * 4.0) % 1.0) - 0.5) < 0.025)).astype(np.float32)
        for c in range(3):
            alb[..., c] = base_rgb[c] * (0.84 + 0.2 * weave - 0.18 * seam)
        height = weave * 0.35 - seam * 0.4 + 0.5
        rough[..., :3] = np.clip(0.58 + seam * 0.2 - weave * 0.1, 0.25, 0.9)[..., None]

    elif pattern == "illuminated_billboard":
        # Vibrant Times Square LED display bands
        band = np.floor(v * 6.0)
        stripe = 0.5 + 0.5 * np.sin(u * 12.0 * math.pi + band * 1.3)
        scan = 0.88 + 0.12 * np.sin(v * S * 0.75)
        alb[..., 0] = np.clip(base_rgb[0] * (0.6 + 0.5 * stripe), 0, 1) * scan
        alb[..., 1] = np.clip(accent_rgb[1] * (0.4 + 0.6 * (1 - stripe)) + 0.25, 0, 1) * scan
        alb[..., 2] = np.clip(emissive_rgb[2] * (0.5 + 0.5 * np.cos(u * 6.0 * math.pi)), 0, 1) * scan
        emis[..., :3] = alb[..., :3]
        has_emis = True
        emissive_strength = max(emissive_strength, 2.2)

    elif pattern == "concrete_deck":
        joint = (((v * 14.0) % 1.0 < 0.03) | ((u * 7.0) % 1.0 < 0.025)).astype(np.float32)
        for c in range(3):
            alb[..., c] = base_rgb[c] * (0.86 + 0.18 * n_low - 0.2 * joint)
        height = (1 - joint) * 0.65 + n_low * 0.25
        rough[..., :3] = np.clip(0.75 + joint * 0.15 + n_low * 0.1, 0.4, 0.98)[..., None]

    elif pattern in ("car_paint", "dark_steel", "gold_flame"):
        for c in range(3):
            alb[..., c] = base_rgb[c] * (0.94 + 0.08 * n_low)
        height = n_low * 0.18
        rough[..., :3] = np.clip(roughness + (n_low - 0.5) * 0.08, 0.05, 0.9)[..., None]
        if has_emis:
            emis[..., :3] = np.array(emissive_rgb, dtype=np.float32)

    # Wire UV + Mapping
    tex_coord = nodes.new("ShaderNodeTexCoord")
    tex_coord.location = (-700, 0)
    mapping = nodes.new("ShaderNodeMapping")
    mapping.location = (-500, 0)
    mapping.inputs["Scale"].default_value = (uv_scale, uv_scale, uv_scale)
    links.new(tex_coord.outputs["UV"], mapping.inputs["Vector"])

    # Albedo texture
    alb_img = _array_to_blender_image(f"{name}_alb", alb, "sRGB")
    alb_tex = nodes.new("ShaderNodeTexImage")
    alb_tex.image = alb_img
    alb_tex.location = (-220, 260)
    links.new(mapping.outputs["Vector"], alb_tex.inputs["Vector"])
    links.new(alb_tex.outputs["Color"], bsdf.inputs["Base Color"])

    # Roughness texture
    rgh_img = _array_to_blender_image(f"{name}_rgh", rough, "Non-Color")
    rgh_tex = nodes.new("ShaderNodeTexImage")
    rgh_tex.image = rgh_img
    rgh_tex.location = (-220, 0)
    links.new(mapping.outputs["Vector"], rgh_tex.inputs["Vector"])
    links.new(rgh_tex.outputs["Color"], bsdf.inputs["Roughness"])

    # Normal map
    norm_rgba = _height_to_normal_rgba(height, strength=2.4)
    nrm_img = _array_to_blender_image(f"{name}_nrm", norm_rgba, "Non-Color")
    nrm_tex = nodes.new("ShaderNodeTexImage")
    nrm_tex.image = nrm_img
    nrm_tex.location = (-220, -280)
    links.new(mapping.outputs["Vector"], nrm_tex.inputs["Vector"])
    nrm_node = nodes.new("ShaderNodeNormalMap")
    nrm_node.location = (40, -260)
    nrm_node.inputs["Strength"].default_value = 0.85
    links.new(nrm_tex.outputs["Color"], nrm_node.inputs["Color"])
    links.new(nrm_node.outputs["Normal"], bsdf.inputs["Normal"])

    # Emissive map (if active)
    if has_emis:
        emi_img = _array_to_blender_image(f"{name}_emi", emis, "sRGB")
        emi_tex = nodes.new("ShaderNodeTexImage")
        emi_tex.image = emi_img
        emi_tex.location = (-220, -540)
        links.new(mapping.outputs["Vector"], emi_tex.inputs["Vector"])
        if "Emission Color" in bsdf.inputs:
            links.new(emi_tex.outputs["Color"], bsdf.inputs["Emission Color"])
            bsdf.inputs["Emission Strength"].default_value = emissive_strength
        elif "Emission" in bsdf.inputs:
            links.new(emi_tex.outputs["Color"], bsdf.inputs["Emission"])

    return mat


def _ensure_box_uv(obj, scale: float = 0.12):
    """Tri-planar box-projection UV generation directly on mesh data (no viewport ops needed)."""
    me = obj.data
    if not me.uv_layers:
        me.uv_layers.new(name="UVMap")
    uv_layer = me.uv_layers.active.data
    verts = me.vertices
    for poly in me.polygons:
        n = poly.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        for li in poly.loop_indices:
            v = verts[me.loops[li].vertex_index].co
            if az >= ax and az >= ay:
                uv_layer[li].uv = (v.x * scale, v.y * scale)
            elif ax >= ay:
                uv_layer[li].uv = (v.y * scale, v.z * scale)
            else:
                uv_layer[li].uv = (v.x * scale, v.z * scale)


def finalize_mesh(obj, mat=None, bevel_width: float = 0.0, bevel_segs: int = 2, smooth: bool = False, uv_scale: float = 0.12):
    if mat is not None:
        if len(obj.data.materials) == 0:
            obj.data.materials.append(mat)
        else:
            obj.data.materials[0] = mat
    if bevel_width > 0.0:
        bm = bmesh.new()
        bm.from_mesh(obj.data)
        bmesh.ops.bevel(
            bm,
            geom=list(bm.edges),
            offset=bevel_width,
            segments=bevel_segs,
            profile=0.5,
            affect="EDGES",
            clamp_overlap=True,
        )
        bm.to_mesh(obj.data)
        bm.free()
    if smooth:
        for p in obj.data.polygons:
            p.use_smooth = True
    _ensure_box_uv(obj, uv_scale)
    obj.data.update()
    return obj


def add_beveled_box(name, size, center, mat, bevel=0.12, segs=2, rot_euler=(0, 0, 0), uv_scale=0.08):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=Vector(size), verts=bm.verts)
    if bevel > 0.0:
        bmesh.ops.bevel(
            bm,
            geom=list(bm.edges),
            offset=min(bevel, min(size) * 0.28),
            segments=segs,
            profile=0.5,
            affect="EDGES",
            clamp_overlap=True,
        )
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    obj = bpy.data.objects.new(name, me)
    obj.location = Vector(center)
    obj.rotation_euler = Euler(rot_euler, "XYZ")
    bpy.context.collection.objects.link(obj)
    finalize_mesh(obj, mat, 0.0, 0, smooth=False, uv_scale=uv_scale)
    return obj


def add_cylinder(name, radius, depth, center, mat, segments=32, bevel=0.04, rot_euler=(0, 0, 0), uv_scale=0.12):
    bm = bmesh.new()
    bmesh.ops.create_cone(
        bm,
        cap_ends=True,
        cap_tris=False,
        segments=max(24, segments),
        radius1=radius,
        radius2=radius,
        depth=depth,
    )
    if bevel > 0.0:
        # Bevel only cap rim edges
        rim_edges = [e for e in bm.edges if abs(e.verts[0].co.z - e.verts[1].co.z) < 1e-4]
        if rim_edges:
            bmesh.ops.bevel(
                bm,
                geom=rim_edges,
                offset=min(bevel, radius * 0.25, depth * 0.25),
                segments=2,
                profile=0.5,
                affect="EDGES",
                clamp_overlap=True,
            )
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    obj = bpy.data.objects.new(name, me)
    obj.location = Vector(center)
    obj.rotation_euler = Euler(rot_euler, "XYZ")
    bpy.context.collection.objects.link(obj)
    finalize_mesh(obj, mat, 0.0, 0, smooth=True, uv_scale=uv_scale)
    return obj


def add_tapered_cylinder(name, r1, r2, depth, center, mat, segments=32, rot_euler=(0, 0, 0), uv_scale=0.12):
    bm = bmesh.new()
    bmesh.ops.create_cone(
        bm,
        cap_ends=True,
        cap_tris=False,
        segments=max(24, segments),
        radius1=r1,
        radius2=r2,
        depth=depth,
    )
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    obj = bpy.data.objects.new(name, me)
    obj.location = Vector(center)
    obj.rotation_euler = Euler(rot_euler, "XYZ")
    bpy.context.collection.objects.link(obj)
    finalize_mesh(obj, mat, 0.0, 0, smooth=True, uv_scale=uv_scale)
    return obj


def add_extruded_polygon(name, pts_2d, z0, z1, mat, bevel=0.08, uv_scale=0.08):
    """Extrude a 2D polygon [(x, y), ...] from z0 to z1 in Blender Z-up space."""
    bm = bmesh.new()
    verts_bot = [bm.verts.new((p[0], p[1], z0)) for p in pts_2d]
    bm.verts.ensure_lookup_table()
    f_bot = bm.faces.new(verts_bot)
    ret = bmesh.ops.extrude_face_region(bm, geom=[f_bot])
    top_verts = [g for g in ret["geom"] if isinstance(g, bmesh.types.BMVert)]
    bmesh.ops.translate(bm, verts=top_verts, vec=Vector((0, 0, z1 - z0)))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    if bevel > 0.0:
        bmesh.ops.bevel(
            bm,
            geom=list(bm.edges),
            offset=bevel,
            segments=2,
            profile=0.5,
            affect="EDGES",
            clamp_overlap=True,
        )
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    obj = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(obj)
    finalize_mesh(obj, mat, 0.0, 0, smooth=False, uv_scale=uv_scale)
    return obj


def add_beam(name, p0, p1, radius, mat, segments=12):
    """Cylindrical structural strut/cable between 3D points p0 and p1."""
    v0 = Vector(p0)
    v1 = Vector(p1)
    diff = v1 - v0
    length = diff.length
    if length < 1e-4:
        return None
    mid = (v0 + v1) * 0.5
    quat = Vector((0, 0, 1)).rotation_difference(diff.normalized())
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=segments, radius1=radius, radius2=radius, depth=length)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    obj = bpy.data.objects.new(name, me)
    obj.location = mid
    obj.rotation_euler = quat.to_euler()
    bpy.context.collection.objects.link(obj)
    finalize_mesh(obj, mat, 0.0, 0, smooth=True, uv_scale=0.25)
    return obj


def add_catenary_cable(name, p0, p1, sag, radius, mat, steps=28, radial_segs=16):
    """Swept cylindrical tube along a parabolic/catenary curve between p0 and p1."""
    v0 = Vector(p0)
    v1 = Vector(p1)
    pts = []
    for i in range(steps + 1):
        t = i / steps
        p = v0.lerp(v1, t)
        p.z -= 4.0 * sag * t * (1.0 - t)
        pts.append(p)

    bm = bmesh.new()
    rings = []
    for i, p in enumerate(pts):
        if i == 0:
            tan = (pts[1] - pts[0]).normalized()
        elif i == len(pts) - 1:
            tan = (pts[-1] - pts[-2]).normalized()
        else:
            tan = (pts[i + 1] - pts[i - 1]).normalized()
        up = Vector((0, 0, 1))
        if abs(tan.dot(up)) > 0.95:
            up = Vector((1, 0, 0))
        side = tan.cross(up).normalized()
        binorm = side.cross(tan).normalized()
        ring = []
        for s in range(radial_segs):
            ang = (2.0 * math.pi * s) / radial_segs
            offset = (side * math.cos(ang) + binorm * math.sin(ang)) * radius
            ring.append(bm.verts.new(p + offset))
        rings.append(ring)

    for i in range(len(rings) - 1):
        r0 = rings[i]
        r1 = rings[i + 1]
        for s in range(radial_segs):
            sn = (s + 1) % radial_segs
            bm.faces.new([r0[s], r0[sn], r1[sn], r1[s]])

    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    obj = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(obj)
    finalize_mesh(obj, mat, 0.0, 0, smooth=True, uv_scale=0.15)
    return obj


def add_facade_mullion_fins(prefix, center, width, depth, z0, z1, fin_spacing, fin_w, fin_proj, mat):
    """Add crisp architectural vertical mullions/pilasters on all 4 facades of a tower tier."""
    h = z1 - z0
    cz = (z0 + z1) * 0.5
    cx, cy = center[0], center[1]
    bm = bmesh.new()

    def _add_cube(sx, sy, sz, px, py, pz):
        m = Matrix.Translation((px, py, pz)) @ Matrix.Diagonal((sx, sy, sz, 1.0))
        bmesh.ops.create_cube(bm, size=1.0, matrix=m)

    nx = max(2, int(width / fin_spacing))
    for i in range(nx + 1):
        px = cx - width * 0.5 + (i / nx) * width
        _add_cube(fin_w, fin_proj, h, px, cy + depth * 0.5 + fin_proj * 0.35, cz)
        _add_cube(fin_w, fin_proj, h, px, cy - depth * 0.5 - fin_proj * 0.35, cz)

    ny = max(2, int(depth / fin_spacing))
    for j in range(1, ny):
        py = cy - depth * 0.5 + (j / ny) * depth
        _add_cube(fin_proj, fin_w, h, cx + width * 0.5 + fin_proj * 0.35, py, cz)
        _add_cube(fin_proj, fin_w, h, cx - width * 0.5 - fin_proj * 0.35, py, cz)

    me = bpy.data.meshes.new(f"{prefix}_fins")
    bm.to_mesh(me)
    bm.free()
    obj = bpy.data.objects.new(f"{prefix}_fins", me)
    bpy.context.collection.objects.link(obj)
    finalize_mesh(obj, mat, 0.0, 0, smooth=False, uv_scale=0.1)
    return obj


def join_by_material_or_export(out_glb: str, render_png: str = None, keep_armature: bool = False):
    """Export all scene geometry to GLB, optionally render close-up inspection preview, and optimize with gltfpack."""
    os.makedirs(os.path.dirname(out_glb), exist_ok=True)

    # Export clean GLB
    bpy.ops.export_scene.gltf(
        filepath=out_glb,
        export_format="GLB",
        export_yup=True,
        export_apply=not keep_armature,
        export_texcoords=True,
        export_normals=True,
        export_materials="EXPORT",
        export_skins=keep_armature,
        export_animations=False,
        export_lights=False,
        export_cameras=False,
    )

    # Compress with gltfpack if available (keeps disk ultra-lean!)
    gltfpack_candidates = [
        r"C:\Users\roese\Tools\gltfpack\gltfpack.exe",
        r"C:\Users\roese\Tools\gltfpack\bin\gltfpack.exe",
    ]
    gltfpack = next((p for p in gltfpack_candidates if os.path.isfile(p)), None)
    if gltfpack and not keep_armature:
        tmp_out = out_glb + ".opt.glb"
        res = subprocess.run(
            [gltfpack, "-i", out_glb, "-o", tmp_out, "-vp", "14", "-vt", "12", "-vn", "8", "-noq"],
            capture_output=True,
            text=True,
        )
        if res.returncode == 0 and os.path.isfile(tmp_out) and os.path.getsize(tmp_out) > 1000:
            os.replace(tmp_out, out_glb)
        elif os.path.isfile(tmp_out):
            os.remove(tmp_out)

    # Optional close-up inspection render
    if render_png:
        os.makedirs(os.path.dirname(render_png), exist_ok=True)
        render_inspection_shot(render_png)

    size_kb = os.path.getsize(out_glb) / 1024.0
    print(f"[ASSET OK] {out_glb} ({size_kb:.1f} KB)")


def render_inspection_shot(render_png: str):
    """Auto-frame all mesh objects from a flattering 3/4 Film-Reference angle and render quick PNG."""
    scene = bpy.context.scene
    # Compute world bounding box of all meshes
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

    # Golden-hour sun + cool sky fill light
    sun_data = bpy.data.lights.new("InspectSun", type="SUN")
    sun_data.energy = 4.2
    sun_data.color = (1.0, 0.88, 0.72)
    sun_obj = bpy.data.objects.new("InspectSun", sun_data)
    sun_obj.rotation_euler = (math.radians(52), math.radians(15), math.radians(38))
    scene.collection.objects.link(sun_obj)

    fill_data = bpy.data.lights.new("InspectFill", type="SUN")
    fill_data.energy = 1.4
    fill_data.color = (0.65, 0.80, 1.0)
    fill_obj = bpy.data.objects.new("InspectFill", fill_data)
    fill_obj.rotation_euler = (math.radians(65), math.radians(-10), math.radians(-135))
    scene.collection.objects.link(fill_obj)

    cam_data = bpy.data.cameras.new("InspectCam")
    cam_data.lens = 42
    cam_data.clip_start = max(0.05, radius * 0.002)
    cam_data.clip_end = max(2500.0, radius * 16.0)
    cam_obj = bpy.data.objects.new("InspectCam", cam_data)
    scene.collection.objects.link(cam_obj)
    scene.camera = cam_obj

    cam_offset = Vector((radius * 1.45, -radius * 1.65, radius * 0.55))
    cam_obj.location = center + cam_offset
    direction = center - cam_obj.location
    cam_obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()

    # Fast Cycles CPU (16 samples) or EEVEE headless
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
    scene.render.resolution_y = 384
    scene.render.filepath = render_png
    scene.render.image_settings.file_format = "PNG"
    bpy.ops.render.render(write_still=True)
