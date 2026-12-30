class_name LandmarkManager
extends Node3D
## Film-Reference 16-Landmark GLB Loader, Architectural Collider Registrar,
## Night Crown & FAA Beacon Animator, and GPU-Instanced NYC Street/Rooftop Props.
## Super Hero New York v3.0.0 (Native Godot 4.8 Vulkan Forward+ / Mobile Quest 3S).

const SpatialFormat = preload("res://godot/scripts/world/spatial_format.gd")
const WorldClass = preload("res://godot/scripts/world/manhattan_world.gd")

const SHADOW_CAST_DIST_M := 260.0
const PROP_RESCATTER_DIST_M := 190.0
const PROP_SCATTER_RADIUS_M := 520.0

const PROP_DEFS := [
	{
		"id": "streetlamp",
		"path": "res://public/assets/props/streetlamp.glb",
		"target_h": 8.2,
		"max_pc": 360,
		"max_mobile": 140,
		"vis_end": 420.0,
		"placement": "street_edge",
	},
	{
		"id": "water_tower",
		"path": "res://public/assets/props/water_tower.glb",
		"target_h": 7.6,
		"max_pc": 180,
		"max_mobile": 70,
		"vis_end": 650.0,
		"placement": "rooftop",
	},
	{
		"id": "fire_hydrant",
		"path": "res://public/assets/sketchfab/nyc_fire_hydrant.glb",
		"target_h": 0.92,
		"max_pc": 220,
		"max_mobile": 80,
		"vis_end": 180.0,
		"placement": "curb",
	},
	{
		"id": "traffic_light",
		"path": "res://public/assets/sketchfab/nyc_traffic_light.glb",
		"target_h": 6.8,
		"max_pc": 160,
		"max_mobile": 65,
		"vis_end": 340.0,
		"placement": "intersection",
	},
	{
		"id": "subway_entrance",
		"path": "res://public/assets/sketchfab/nyc_subway_entrance.glb",
		"target_h": 3.2,
		"max_pc": 48,
		"max_mobile": 20,
		"vis_end": 260.0,
		"placement": "sidewalk_major",
	},
]

var _world: WorldClass
var _landmarks_root: Node3D
var _props_root: Node3D

var _loaded_landmarks: Array[Dictionary] = []
var _emissive_materials: Array[Dictionary] = []
var _beacon_materials: Array[Dictionary] = []
var _prop_batches: Dictionary = {} # prop_id -> {"mmi": MultiMeshInstance3D, "def": Dictionary}

var _last_prop_pos := Vector3(1e9, 0.0, 1e9)
var _last_tile_rev: int = -1
var _last_night_factor: float = -1.0
var _anim_time: float = 0.0
var _initialized: bool = false


func initialize_landmarks(world: WorldClass) -> void:
	if _initialized:
		return
	_initialized = true
	_world = world

	_landmarks_root = Node3D.new()
	_landmarks_root.name = "ManhattanLandmarks"
	add_child(_landmarks_root)

	_props_root = Node3D.new()
	_props_root.name = "ManhattanInstancedProps"
	add_child(_props_root)

	var landmarks := SpatialFormat.get_landmarks()
	var total := landmarks.size()

	for i in total:
		var lm: Dictionary = landmarks[i]
		var pct := 0.82 + 0.14 * (float(i + 1) / float(maxi(total, 1)))
		GameState.loading_progress.emit(pct, "Placing NYC Landmarks (%d/%d)" % [i + 1, total], str(lm["name"]))
		_mount_single_landmark(lm, i)

	_init_instanced_prop_batches()

	if not GameState.quality_changed.is_connected(_on_quality_changed):
		GameState.quality_changed.connect(_on_quality_changed)


func update_landmarks(player_pos: Vector3, night_factor: float) -> void:
	if not _initialized:
		return

	_anim_time += get_process_delta_time()
	var shadow_dist_sq := SHADOW_CAST_DIST_M * SHADOW_CAST_DIST_M
	var is_mobile := GameState.quality_preset == GameState.QualityPreset.QUEST_MOBILE
	var max_draw := 7800.0 if is_mobile else 17000.0

	# 1. Dynamic landmark visibility & shadow distance culling
	for rec in _loaded_landmarks:
		var root: Node3D = rec["node"]
		if not is_instance_valid(root):
			continue
		var dx: float = float(rec["x"]) - player_pos.x
		var dz: float = float(rec["z"]) - player_pos.z
		var d2 := dx * dx + dz * dz
		root.visible = d2 <= max_draw * max_draw

		var want_shadow := (not is_mobile) and (d2 <= shadow_dist_sq)
		if bool(rec["shadows_on"]) != want_shadow:
			rec["shadows_on"] = want_shadow
			var mode := GeometryInstance3D.SHADOW_CASTING_SETTING_ON if want_shadow else GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
			for mi in rec["meshes"]:
				if is_instance_valid(mi):
					(mi as MeshInstance3D).cast_shadow = mode

	# 2. Scale landmark crown lighting, interior windows & Times Square signage with night_factor
	if absf(night_factor - _last_night_factor) > 0.01:
		_last_night_factor = night_factor
		for entry in _emissive_materials:
			var mat: StandardMaterial3D = entry["mat"]
			if mat == null:
				continue
			var base_e: float = float(entry["base_energy"])
			var kind: String = str(entry["kind"])
			if kind == "billboard":
				mat.emission_energy_multiplier = base_e * lerpf(0.85, 2.6, night_factor)
			elif kind == "crown":
				mat.emission_energy_multiplier = base_e * lerpf(0.15, 2.4, night_factor)
			else:
				mat.emission_energy_multiplier = base_e * lerpf(0.12, 1.85, night_factor)

	# 3. Pulse red FAA aviation obstruction beacons atop supertall spires & bridge towers
	for b_entry in _beacon_materials:
		var mat: StandardMaterial3D = b_entry["mat"]
		if mat == null:
			continue
		var phase: float = float(b_entry["phase"])
		var pulse := pow(maxf(sin(_anim_time * 2.4 + phase), 0.0), 4.0)
		mat.emission_energy_multiplier = lerpf(0.4, 5.5, pulse) * lerpf(0.65, 1.45, night_factor)

	# 4. Refresh GPU-instanced street & rooftop props when player moves or tiles finish loading
	var cur_rev := _world.get_active_tile_revision() if _world != null else 0
	var moved_sq := (player_pos - _last_prop_pos).length_squared()
	if cur_rev != _last_tile_rev or moved_sq > PROP_RESCATTER_DIST_M * PROP_RESCATTER_DIST_M:
		_last_prop_pos = player_pos
		_last_tile_rev = cur_rev
		_scatter_props_around(player_pos)


# ==============================================================================
# Landmark GLB Loading, Auto-Scaling, Colliders & Aviation Beacons
# ==============================================================================

func _mount_single_landmark(lm: Dictionary, idx: int) -> void:
	var lm_id: String = str(lm["id"])
	var wx: float = float(lm["x"])
	var wz: float = float(lm["z"])
	var height_m: float = float(lm["height_m"])
	var rot_y: float = float(lm["rotation_y"])
	var glb_path: String = str(lm["glb_path"])

	var wy := 0.0
	if lm_id.contains("bridge"):
		wy = 0.0
	elif lm_id == "statue_of_liberty":
		wy = maxf(_world.get_ground_height(wx, wz), 1.5) - 0.3
	else:
		wy = _world.get_ground_height(wx, wz) - 0.5

	# Register multi-tier walkable/swingable architectural colliders immediately
	_register_landmark_colliders(lm_id, wx, wy, wz, rot_y, height_m, float(lm["exclude_radius_m"]), idx)

	var model_root := _load_glb_scene(glb_path)
	if model_root == null:
		push_warning("LandmarkManager: Could not load landmark GLB: %s" % glb_path)
		return

	var container := Node3D.new()
	container.name = "Landmark_" + lm_id
	container.position = Vector3(wx, wy, wz)
	container.rotation.y = rot_y
	_landmarks_root.add_child(container)
	container.add_child(model_root)

	# Measure local AABB and rescale cleanly ONLY if the GLB deviates markedly from target heightM
	var bounds := _compute_hierarchy_aabb(model_root, Transform3D.IDENTITY)
	if bounds.size.y > 0.2:
		var actual_h := bounds.size.y
		var ratio := height_m / actual_h
		var is_special := lm_id.contains("bridge") or lm_id == "central_park_bow" or lm_id == "times_square"
		if (not is_special and absf(ratio - 1.0) > 0.16) or (is_special and (ratio < 0.45 or ratio > 2.2)):
			model_root.scale = Vector3.ONE * ratio
			bounds = _compute_hierarchy_aabb(model_root, Transform3D.IDENTITY)

	# Tune visibility culling distance by silhouette class so distant street-level GLBs don't waste triangles
	var vis_dist := 6200.0 if height_m >= 180.0 else (4000.0 if lm_id.contains("bridge") else 2200.0)
	var meshes: Array[MeshInstance3D] = []
	_collect_and_tune_landmark_meshes(model_root, lm_id, vis_dist, meshes)

	# Add subtle red FAA aviation obstruction beacon atop tall supertalls & bridge towers
	if height_m >= 180.0:
		_attach_aviation_beacon(container, Vector3(0.0, height_m + 0.5, 0.0), float(idx) * 1.17)

	_loaded_landmarks.append({
		"id": lm_id,
		"node": container,
		"x": wx,
		"z": wz,
		"meshes": meshes,
		"shadows_on": true,
	})


func _load_glb_scene(res_path: String) -> Node3D:
	# 1. Prefer Godot's fast native imported PackedScene resource when available
	if ResourceLoader.exists(res_path):
		var res := ResourceLoader.load(res_path)
		if res is PackedScene:
			var inst := (res as PackedScene).instantiate()
			if inst is Node3D:
				return inst as Node3D

	# 2. Runtime GLTFDocument fallback (works seamlessly even before editor import!)
	var abs_path := ProjectSettings.globalize_path(res_path)
	if not FileAccess.file_exists(res_path) and not FileAccess.file_exists(abs_path):
		return null

	var doc := GLTFDocument.new()
	var state := GLTFState.new()
	var err := doc.append_from_file(abs_path, state)
	if err != OK:
		err = doc.append_from_file(res_path, state)
	if err != OK:
		return null
	var gen := doc.generate_scene(state)
	if gen is Node3D:
		return gen as Node3D
	if gen != null:
		gen.queue_free()
	return null


func _compute_hierarchy_aabb(node: Node, parent_xform: Transform3D) -> AABB:
	var local_xform := parent_xform
	if node is Node3D:
		local_xform = parent_xform * (node as Node3D).transform

	var combined := AABB()
	var has_any := false

	if node is MeshInstance3D:
		var mi := node as MeshInstance3D
		if mi.mesh != null:
			var maabb := local_xform * mi.mesh.get_aabb()
			combined = maabb
			has_any = true

	for child in node.get_children():
		var child_aabb := _compute_hierarchy_aabb(child, local_xform)
		if child_aabb.size.length_squared() > 1e-6:
			if has_any:
				combined = combined.merge(child_aabb)
			else:
				combined = child_aabb
				has_any = true

	return combined


func _collect_and_tune_landmark_meshes(
	node: Node,
	lm_id: String,
	vis_dist: float,
	out_meshes: Array[MeshInstance3D]
) -> void:
	if node is MeshInstance3D:
		var mi := node as MeshInstance3D
		mi.visibility_range_end = vis_dist
		mi.visibility_range_end_margin = 180.0
		mi.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_ON
		out_meshes.append(mi)

		if mi.mesh != null:
			for s in mi.mesh.get_surface_count():
				var mat := mi.get_active_material(s)
				if mat is StandardMaterial3D:
					var sm := (mat as StandardMaterial3D)
					if sm.emission_enabled or sm.emission.get_luminance() > 0.05:
						var dup := sm.duplicate() as StandardMaterial3D
						mi.set_surface_override_material(s, dup)
						var mname := dup.resource_name.to_lower()
						var kind := "window"
						if lm_id == "times_square" or mname.contains("neon") or mname.contains("led") or mname.contains("sign"):
							kind = "billboard"
						elif mname.contains("crown") or mname.contains("spire") or mname.contains("torch"):
							kind = "crown"
						_emissive_materials.append({
							"mat": dup,
							"base_energy": maxf(dup.emission_energy_multiplier, 0.8),
							"kind": kind,
						})

	for child in node.get_children():
		_collect_and_tune_landmark_meshes(child, lm_id, vis_dist, out_meshes)


func _attach_aviation_beacon(parent: Node3D, local_pos: Vector3, phase: float) -> void:
	var sphere := SphereMesh.new()
	sphere.radius = 0.85
	sphere.height = 1.7
	sphere.radial_segments = 24
	sphere.rings = 12

	var mat := StandardMaterial3D.new()
	mat.albedo_color = Color(1.0, 0.12, 0.08)
	mat.emission_enabled = true
	mat.emission = Color(1.0, 0.10, 0.05)
	mat.emission_energy_multiplier = 3.5
	mat.roughness = 0.15

	var mi := MeshInstance3D.new()
	mi.name = "FAABeacon"
	mi.mesh = sphere
	mi.material_override = mat
	mi.position = local_pos
	mi.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	mi.visibility_range_end = 15000.0
	parent.add_child(mi)

	_beacon_materials.append({"mat": mat, "phase": phase})


func _register_landmark_colliders(
	lm_id: String,
	wx: float,
	wy: float,
	wz: float,
	rot_y: float,
	height_m: float,
	exclude_r: float,
	idx: int
) -> void:
	if _world == null:
		return
	var cos_r := cos(rot_y)
	var sin_r := sin(rot_y)
	var base_id := 90000000 + idx * 100
	var seq := 0

	var push_rect := func(lx: float, lz: float, w: float, d: float, y0: float, y1: float) -> void:
		var hw := w * 0.5
		var hd := d * 0.5
		var local_pts := [
			Vector2(lx - hw, lz - hd),
			Vector2(lx + hw, lz - hd),
			Vector2(lx + hw, lz + hd),
			Vector2(lx - hw, lz + hd),
		]
		var world_ring := PackedVector2Array()
		world_ring.resize(4)
		for i in 4:
			var p: Vector2 = local_pts[i]
			world_ring[i] = Vector2(wx + p.x * cos_r + p.y * sin_r, wz - p.x * sin_r + p.y * cos_r)
		_world.register_external_collider({
			"id": base_id + seq,
			"ground_y": wy + y0,
			"top_y": wy + y1,
			"ring": world_ring,
		})
		seq += 1

	match lm_id:
		"empire_state":
			push_rect.call(0.0, 0.0, 124.0, 60.0, 0.0, 22.0)
			push_rect.call(0.0, 0.0, 78.0, 44.0, 22.0, 90.0)
			push_rect.call(0.0, 0.0, 56.0, 35.5, 90.0, 295.0)
			push_rect.call(0.0, 0.0, 38.0, 27.0, 295.0, 368.0)
			push_rect.call(0.0, 0.0, 24.0, 18.0, 368.0, 381.0)
			push_rect.call(0.0, 0.0, 10.0, 10.0, 381.0, 443.2)
		"one_wtc":
			push_rect.call(0.0, 0.0, 61.4, 61.4, 0.0, 58.0)
			push_rect.call(0.0, 0.0, 56.0, 56.0, 58.0, 295.0)
			push_rect.call(0.0, 0.0, 45.0, 45.0, 295.0, 417.0)
			push_rect.call(0.0, 0.0, 10.0, 10.0, 417.0, 541.3)
		"chrysler_building":
			push_rect.call(0.0, 0.0, 62.0, 52.0, 0.0, 72.0)
			push_rect.call(0.0, 0.0, 38.0, 36.0, 72.0, 110.0)
			push_rect.call(0.0, 0.0, 31.6, 31.6, 110.0, 249.0)
			push_rect.call(0.0, 0.0, 18.0, 18.0, 249.0, 318.9)
		"flatiron_building":
			push_rect.call(0.0, 8.0, 24.0, 56.0, 0.0, 86.9)
		"one_vanderbilt":
			push_rect.call(0.0, 0.0, 64.0, 64.0, 0.0, 175.0)
			push_rect.call(-4.0, -5.0, 48.0, 48.0, 175.0, 290.0)
			push_rect.call(2.0, -4.0, 30.0, 30.0, 290.0, 397.0)
			push_rect.call(0.0, 0.0, 6.0, 6.0, 397.0, 427.0)
		"times_square":
			push_rect.call(0.0, 0.0, 20.0, 39.0, 0.0, 111.0)
			push_rect.call(0.0, 62.0, 18.4, 16.8, 0.0, 6.2)
		"hudson_yards":
			push_rect.call(4.0, -2.0, 52.0, 40.0, 0.0, 180.0)
			push_rect.call(14.0, -9.0, 44.0, 34.0, 180.0, 387.1)
			push_rect.call(42.0, -6.0, 34.0, 28.0, 330.0, 338.0) # The Edge sky deck
			push_rect.call(-65.0, -18.0, 38.0, 38.0, 0.0, 46.0) # The Vessel
		"rockefeller_center":
			push_rect.call(0.0, 0.0, 92.0, 34.0, 0.0, 40.0)
			push_rect.call(0.0, 0.0, 74.0, 29.0, 40.0, 140.0)
			push_rect.call(0.0, 0.0, 46.0, 22.0, 140.0, 238.0)
			push_rect.call(0.0, 0.0, 28.0, 16.0, 238.0, 259.1)
		"wtc_oculus":
			push_rect.call(0.0, 0.0, 96.0, 34.0, 0.0, 31.0)
		"statue_of_liberty":
			push_rect.call(0.0, 0.0, 48.0, 48.0, 0.0, 12.0)
			push_rect.call(0.0, 0.0, 21.0, 21.0, 12.0, 47.0)
			push_rect.call(0.0, 0.0, 12.0, 12.0, 47.0, 93.0)
		"brooklyn_bridge":
			push_rect.call(0.0, 0.0, 1020.0, 26.0, 34.5, 38.0)
			push_rect.call(-243.0, 0.0, 15.0, 30.0, 0.0, 84.3)
			push_rect.call(243.0, 0.0, 15.0, 30.0, 0.0, 84.3)
		"manhattan_bridge":
			push_rect.call(0.0, 0.0, 900.0, 36.0, 35.5, 40.0)
			push_rect.call(-224.0, 0.0, 14.0, 36.0, 0.0, 102.4)
			push_rect.call(224.0, 0.0, 14.0, 36.0, 0.0, 102.4)
		"queensboro_bridge":
			push_rect.call(0.0, 0.0, 1100.0, 30.0, 36.0, 41.0)
			push_rect.call(-360.0, 0.0, 14.0, 30.0, 0.0, 107.0)
			push_rect.call(360.0, 0.0, 14.0, 30.0, 0.0, 107.0)
		"gw_bridge":
			push_rect.call(0.0, 0.0, 1280.0, 36.0, 55.0, 64.0)
			push_rect.call(-440.0, 0.0, 22.0, 38.0, 0.0, 184.0)
			push_rect.call(440.0, 0.0, 22.0, 38.0, 0.0, 184.0)
		"woolworth_building":
			push_rect.call(0.0, 10.0, 64.0, 26.0, 0.0, 115.0)
			push_rect.call(0.0, 10.0, 26.0, 26.0, 115.0, 205.0)
			push_rect.call(0.0, 10.0, 14.0, 14.0, 205.0, 241.4)
		_:
			var span := maxf(exclude_r * 1.1, 20.0)
			push_rect.call(0.0, 0.0, span, span, 0.0, height_m)


# ==============================================================================
# GPU-Instanced Street & Rooftop Props (MultiMeshInstance3D from Real GLBs!)
# ==============================================================================

func _init_instanced_prop_batches() -> void:
	var is_mobile := GameState.quality_preset == GameState.QualityPreset.QUEST_MOBILE
	for def in PROP_DEFS:
		var prop_id: String = str(def["id"])
		var mesh := _extract_normalized_mesh_from_glb(str(def["path"]), float(def["target_h"]))
		if mesh == null:
			push_warning("LandmarkManager: Could not extract instanced prop mesh: %s" % str(def["path"]))
			continue

		var max_count := int(def["max_mobile"]) if is_mobile else int(def["max_pc"])
		var mm := MultiMesh.new()
		mm.transform_format = MultiMesh.TRANSFORM_3D
		mm.mesh = mesh
		mm.instance_count = max_count
		mm.visible_instance_count = 0

		var mmi := MultiMeshInstance3D.new()
		mmi.name = "Props_" + prop_id
		mmi.multimesh = mm
		mmi.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
		mmi.visibility_range_end = float(def["vis_end"]) * (0.72 if is_mobile else 1.0)
		mmi.visibility_range_end_margin = 35.0
		mmi.custom_aabb = AABB(Vector3(-12000.0, -50.0, -18000.0), Vector3(24000.0, 700.0, 28000.0))
		_props_root.add_child(mmi)

		_prop_batches[prop_id] = {
			"mmi": mmi,
			"def": def,
		}


func _extract_normalized_mesh_from_glb(res_path: String, target_height: float) -> ArrayMesh:
	var root := _load_glb_scene(res_path)
	if root == null:
		return null

	# Collect all descendant MeshInstance3Ds with their baked local transform relative to root
	var parts: Array[Dictionary] = []
	_collect_prop_mesh_parts(root, Transform3D.IDENTITY, parts)
	if parts.is_empty():
		root.queue_free()
		return null

	var bounds := _compute_hierarchy_aabb(root, Transform3D.IDENTITY)
	var scale_factor := 1.0
	if bounds.size.y > 1e-4:
		scale_factor = target_height / bounds.size.y
	var center_xz := Vector2(bounds.position.x + bounds.size.x * 0.5, bounds.position.z + bounds.size.z * 0.5)
	var base_y := bounds.position.y

	# Bake all sub-meshes into ONE clean normalized ArrayMesh (base resting at y = 0, centered XZ)
	var baked := ArrayMesh.new()
	var surf_idx := 0
	for part in parts:
		var src_mesh: Mesh = part["mesh"]
		var xform: Transform3D = part["xform"]
		var mi: MeshInstance3D = part["mi"]
		for s in src_mesh.get_surface_count():
			var arrays := src_mesh.surface_get_arrays(s)
			if arrays.is_empty():
				continue
			var verts: PackedVector3Array = arrays[Mesh.ARRAY_VERTEX]
			if verts.is_empty():
				continue
			var t_verts := PackedVector3Array()
			t_verts.resize(verts.size())
			for vi in verts.size():
				var p := xform * verts[vi]
				t_verts[vi] = Vector3(
					(p.x - center_xz.x) * scale_factor,
					(p.y - base_y) * scale_factor,
					(p.z - center_xz.y) * scale_factor
				)
			arrays[Mesh.ARRAY_VERTEX] = t_verts

			if arrays[Mesh.ARRAY_NORMAL] != null and (arrays[Mesh.ARRAY_NORMAL] as PackedVector3Array).size() == verts.size():
				var norms: PackedVector3Array = arrays[Mesh.ARRAY_NORMAL]
				var t_norms := PackedVector3Array()
				t_norms.resize(norms.size())
				var n_basis := xform.basis.inverse().transposed()
				for ni in norms.size():
					t_norms[ni] = (n_basis * norms[ni]).normalized()
				arrays[Mesh.ARRAY_NORMAL] = t_norms

			baked.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, arrays)
			var mat := mi.get_active_material(s)
			if mat != null:
				baked.surface_set_material(surf_idx, mat.duplicate())
			surf_idx += 1

	root.queue_free()
	return baked if baked.get_surface_count() > 0 else null


func _collect_prop_mesh_parts(node: Node, parent_xform: Transform3D, out_parts: Array[Dictionary]) -> void:
	var cur_xform := parent_xform
	if node is Node3D:
		cur_xform = parent_xform * (node as Node3D).transform
	if node is MeshInstance3D:
		var mi := node as MeshInstance3D
		if mi.mesh != null:
			out_parts.append({"mesh": mi.mesh, "xform": cur_xform, "mi": mi})
	for child in node.get_children():
		_collect_prop_mesh_parts(child, cur_xform, out_parts)


func _scatter_props_around(player_pos: Vector3) -> void:
	if _world == null or _prop_batches.is_empty():
		return

	var streets := _world.get_nearby_streets(player_pos, PROP_SCATTER_RADIUS_M)
	var rooftops := _world.get_nearby_rooftops(player_pos, 18.0, PROP_SCATTER_RADIUS_M + 120.0)

	var lamp_xforms: Array[Transform3D] = []
	var hydrant_xforms: Array[Transform3D] = []
	var traffic_xforms: Array[Transform3D] = []
	var subway_xforms: Array[Transform3D] = []
	var tower_xforms: Array[Transform3D] = []

	var max_lamps := _get_batch_cap("streetlamp")
	var max_hydrants := _get_batch_cap("fire_hydrant")
	var max_traffic := _get_batch_cap("traffic_light")
	var max_subways := _get_batch_cap("subway_entrance")
	var max_towers := _get_batch_cap("water_tower")

	# 1. Place streetlamps, traffic lights, fire hydrants & subway entrances along active Manhattan streets
	for si in streets.size():
		var st: Dictionary = streets[si]
		var pts: PackedVector3Array = st["points"]
		if pts.size() < 2:
			continue
		var half_w := float(st["width"]) * 0.5
		var road_class: int = int(st["road_class"])
		if road_class >= 2:
			continue # Skip elevated highways/bridges

		var p0 := pts[0]
		var p1 := pts[1]
		var seg := Vector2(p1.x - p0.x, p1.z - p0.z)
		var seg_len := seg.length()
		if seg_len < 6.0:
			continue
		var dir := seg / seg_len
		var right := Vector3(-dir.y, 0.0, dir.x)
		var yaw := atan2(dir.x, dir.y)

		# Corner traffic signal & fire hydrant at street segment start
		if traffic_xforms.size() < max_traffic and (si % 2 == 0):
			var corner_pos := p0 + right * (half_w + 1.0)
			corner_pos.y = _world.get_ground_height(corner_pos.x, corner_pos.z) + 0.16
			traffic_xforms.append(Transform3D(Basis(Vector3.UP, yaw), corner_pos))

		if hydrant_xforms.size() < max_hydrants and (si % 3 == 0):
			var hyd_pos := p0 - right * (half_w + 0.85) + Vector3(dir.x, 0.0, dir.y) * minf(4.5, seg_len * 0.25)
			hyd_pos.y = _world.get_ground_height(hyd_pos.x, hyd_pos.z) + 0.16
			hydrant_xforms.append(Transform3D(Basis(Vector3.UP, yaw + PI * 0.5), hyd_pos))

		# Subway entrance kiosks along major Manhattan avenues
		if subway_xforms.size() < max_subways and road_class == 1 and (si % 7 == 0):
			var sub_pos := p0 + right * (half_w + 2.2) + Vector3(dir.x, 0.0, dir.y) * minf(9.0, seg_len * 0.4)
			sub_pos.y = _world.get_ground_height(sub_pos.x, sub_pos.z) + 0.15
			subway_xforms.append(Transform3D(Basis(Vector3.UP, yaw), sub_pos))

		# Alternating NYC streetlamps every ~32m along sidewalks
		if lamp_xforms.size() < max_lamps:
			var step_dist := 34.0
			var acc := 12.0
			for pi in range(pts.size() - 1):
				var a := pts[pi]
				var b := pts[pi + 1]
				var s2 := Vector2(b.x - a.x, b.z - a.z)
				var sl := s2.length()
				if sl < 1.0:
					continue
				var sdir := s2 / sl
				var sright := Vector3(-sdir.y, 0.0, sdir.x)
				var syaw := atan2(sdir.x, sdir.y)
				var t_d := acc
				while t_d < sl and lamp_xforms.size() < max_lamps:
					var frac := t_d / sl
					var side := 1.0 if ((lamp_xforms.size() + si) % 2 == 0) else -1.0
					var lp := a.lerp(b, frac) + sright * (side * (half_w + 1.15))
					lp.y = _world.get_ground_height(lp.x, lp.z) + 0.16
					var face_yaw := syaw + (PI * 0.5 if side > 0.0 else -PI * 0.5)
					lamp_xforms.append(Transform3D(Basis(Vector3.UP, face_yaw), lp))
					t_d += step_dist
				acc = maxf(0.0, t_d - sl)

	# 2. Iconic NYC wooden rooftop water towers on classic mid-rise Manhattan buildings
	for ri in rooftops.size():
		if tower_xforms.size() >= max_towers:
			break
		var rinfo: Dictionary = rooftops[ri]
		var h: float = float(rinfo["height"])
		var rad: float = float(rinfo["radius"])
		if h < 18.0 or h > 135.0 or rad < 6.5:
			continue
		var rpos: Vector3 = rinfo["pos"]
		var h_seed := SpatialFormat.hash_int_to_float(int(rpos.x * 3.0) * 73856093 + int(rpos.z * 3.0) * 19349663)
		if h_seed > 0.52:
			continue
		var off_ang := h_seed * TAU * 5.0
		var off_r := minf(rad * 0.35, 5.5)
		var wt_pos := Vector3(rpos.x + cos(off_ang) * off_r, rpos.y - 0.1, rpos.z + sin(off_ang) * off_r)
		tower_xforms.append(Transform3D(Basis(Vector3.UP, h_seed * TAU), wt_pos))

	_apply_batch_transforms("streetlamp", lamp_xforms)
	_apply_batch_transforms("fire_hydrant", hydrant_xforms)
	_apply_batch_transforms("traffic_light", traffic_xforms)
	_apply_batch_transforms("subway_entrance", subway_xforms)
	_apply_batch_transforms("water_tower", tower_xforms)


func _get_batch_cap(prop_id: String) -> int:
	if not _prop_batches.has(prop_id):
		return 0
	var mmi: MultiMeshInstance3D = _prop_batches[prop_id]["mmi"]
	return mmi.multimesh.instance_count


func _apply_batch_transforms(prop_id: String, xforms: Array[Transform3D]) -> void:
	if not _prop_batches.has(prop_id):
		return
	var mmi: MultiMeshInstance3D = _prop_batches[prop_id]["mmi"]
	var mm := mmi.multimesh
	var count := mini(xforms.size(), mm.instance_count)
	for i in count:
		mm.set_instance_transform(i, xforms[i])
	mm.visible_instance_count = count


func _on_quality_changed(_preset: int) -> void:
	var is_mobile := GameState.quality_preset == GameState.QualityPreset.QUEST_MOBILE
	for prop_id in _prop_batches.keys():
		var entry: Dictionary = _prop_batches[prop_id]
		var mmi: MultiMeshInstance3D = entry["mmi"]
		var def: Dictionary = entry["def"]
		mmi.visibility_range_end = float(def["vis_end"]) * (0.72 if is_mobile else 1.0)
	_last_tile_rev = -1
