class_name ManhattanWorld
extends Node3D
## 1:1 Manhattan World Streamer, Spatial Collision/Web-Anchor Index,
## 6,255-Tower Single-Draw Skyline Horizon LOD, Terrain, Coastline, Water & Urban Foliage.
## Super Hero New York v3.0.0 (Native Godot 4.8 Vulkan Forward+ / Mobile Quest 3S).

const SpatialFormat = preload("res://godot/scripts/world/spatial_format.gd")

const CELL_SIZE := 64.0
const INV_CELL_SIZE := 1.0 / 64.0
const MAX_WORKER_TASKS := 4
const MAX_COMMITS_PER_FRAME := 1
const FOUNDATION_SINK_M := 2.8
const MANHATTAN_MIN_LAND_Y := 1.8

# Shared AAA Vulkan materials (uniforms updated live by AtmosphereWeather)
var building_material: ShaderMaterial
var skyline_material: ShaderMaterial
var road_material: ShaderMaterial
var water_material: ShaderMaterial
var park_material: StandardMaterial3D
var terrain_material: StandardMaterial3D
var tree_trunk_material: StandardMaterial3D
var tree_foliage_material: StandardMaterial3D

# Core spatial datasets
var _manifest: Dictionary = {}
var _valid_tile_keys: Dictionary = {}
var _terrain_data: Dictionary = {}
var _coast_polys: Array[Dictionary] = []
var _landmark_exclusions: Array[Dictionary] = []

# Scene sub-roots
var _core_root: Node3D
var _tiles_root: Node3D
var _skyline_mmi: MultiMeshInstance3D
var _tree_mesh: ArrayMesh

# Async streaming state (WorkerThreadPool builds PackedArrays; main thread commits Nodes/ArrayMesh)
var _loaded_tiles: Dictionary = {} # key -> Dictionary
var _in_flight_tasks: Dictionary = {} # key -> int (task_id)
var _completed_queue: Array[Dictionary] = []
var _queue_mutex := Mutex.new()
var _last_center_tile := Vector2i(999999, 999999)
var _tile_revision: int = 0
var _initialized: bool = false

# 64m uniform spatial hash grid for O(1) collision, rooftops & web-swinging queries
var _cell_grid: Dictionary = {} # Vector2i -> Array[Dictionary]
var _external_colliders: Array[Dictionary] = []
var _query_stamp: int = 0


func initialize_world() -> void:
	initialize_core()


func initialize_core() -> void:
	if _initialized:
		return
	_initialized = true

	_core_root = Node3D.new()
	_core_root.name = "CoreManhattan"
	add_child(_core_root)

	_tiles_root = Node3D.new()
	_tiles_root.name = "StreamingTiles"
	add_child(_tiles_root)

	_init_materials()
	_init_landmark_exclusions()

	GameState.loading_progress.emit(0.10, "Loading Manhattan GIS Manifest", "393 spatial tiles, 45,153 buildings")
	_manifest = SpatialFormat.load_manifest()
	_valid_tile_keys.clear()
	if _manifest.has("tiles"):
		for tk in _manifest["tiles"]:
			_valid_tile_keys[str(tk)] = true

	GameState.loading_progress.emit(0.22, "Decoding NYC LiDAR Elevation", "Terrain heightmap & borough coastlines")
	_terrain_data = SpatialFormat.decode_terrain_file()
	_coast_polys = SpatialFormat.decode_coast_file()

	_build_terrain_and_coast_mesh()
	_build_harbor_water_mesh()

	GameState.loading_progress.emit(0.38, "Building 14km Manhattan Skyline LOD", "6,255 towers in 1 GPU draw call")
	_build_skyline_lod_multimesh()
	_tree_mesh = _build_urban_tree_mesh()

	if not GameState.quality_changed.is_connected(_on_quality_changed):
		GameState.quality_changed.connect(_on_quality_changed)


func load_initial_tiles(center_pos: Vector3) -> void:
	if not _initialized:
		initialize_core()

	var center_tile := SpatialFormat.world_to_tile(center_pos.x, center_pos.z)
	_last_center_tile = center_tile

	# Load the immediate 3x3 neighborhood synchronously so the player spawns on solid Manhattan
	var keys_to_load: Array[Vector2i] = []
	for dz in range(-1, 2):
		for dx in range(-1, 2):
			var tx := center_tile.x + dx
			var tz := center_tile.y + dz
			var k := SpatialFormat.tile_key(tx, tz)
			if _valid_tile_keys.has(k) and not _loaded_tiles.has(k):
				keys_to_load.append(Vector2i(tx, tz))

	# Sort nearest first
	keys_to_load.sort_custom(func(a: Vector2i, b: Vector2i) -> bool:
		var da := (a - center_tile).length_squared()
		var db := (b - center_tile).length_squared()
		return da < db
	)

	var is_mobile := GameState.quality_preset == GameState.QualityPreset.QUEST_MOBILE
	var total := maxi(keys_to_load.size(), 1)
	for i in keys_to_load.size():
		var tv := keys_to_load[i]
		var k := SpatialFormat.tile_key(tv.x, tv.y)
		var pct := 0.48 + 0.34 * (float(i + 1) / float(total))
		GameState.loading_progress.emit(pct, "Building Midtown Tile %d/%d" % [i + 1, total], "Tile %s" % k)
		var payload := _build_tile_payload_threadsafe(k, tv.x, tv.y, is_mobile)
		if not payload.is_empty():
			_commit_tile_payload_main_thread(payload)

	_update_skyline_cull_uniform(center_pos)


func update_streaming(player_pos: Vector3, _delta: float) -> void:
	if not _initialized:
		return

	_update_skyline_cull_uniform(player_pos)

	# 1. Drain finished worker tasks (strictly capped per frame for locked 60/72+ FPS)
	var committed := 0
	while committed < MAX_COMMITS_PER_FRAME:
		var payload: Dictionary = {}
		_queue_mutex.lock()
		if not _completed_queue.is_empty():
			payload = _completed_queue.pop_front()
		_queue_mutex.unlock()
		if payload.is_empty():
			break

		var k: String = payload["key"]
		if _in_flight_tasks.has(k):
			var tid: int = _in_flight_tasks[k]
			if WorkerThreadPool.is_task_completed(tid):
				WorkerThreadPool.wait_for_task_completion(tid)
			_in_flight_tasks.erase(k)

		if not _loaded_tiles.has(k):
			_commit_tile_payload_main_thread(payload)
			committed += 1

	# 2. Check streaming ring around current player tile
	var radius := GameState.get_tile_stream_radius()
	var unload_radius := radius + 1
	var center_tile := SpatialFormat.world_to_tile(player_pos.x, player_pos.z)

	# Unload distant tiles cleanly with hysteresis
	if center_tile != _last_center_tile or _loaded_tiles.size() > (radius * 2 + 1) * (radius * 2 + 1) + 4:
		_last_center_tile = center_tile
		var to_unload: Array[String] = []
		for k in _loaded_tiles.keys():
			var entry: Dictionary = _loaded_tiles[k]
			var dx := absi(int(entry["tx"]) - center_tile.x)
			var dz := absi(int(entry["tz"]) - center_tile.y)
			if maxi(dx, dz) > unload_radius:
				to_unload.append(k)
		for k in to_unload:
			_unload_tile(k)

	# 3. Queue missing tiles inside active stream radius onto WorkerThreadPool
	if _in_flight_tasks.size() < MAX_WORKER_TASKS:
		var candidates: Array[Dictionary] = []
		for dz in range(-radius, radius + 1):
			for dx in range(-radius, radius + 1):
				var tx := center_tile.x + dx
				var tz := center_tile.y + dz
				var k := SpatialFormat.tile_key(tx, tz)
				if not _valid_tile_keys.has(k):
					continue
				if _loaded_tiles.has(k) or _in_flight_tasks.has(k):
					continue
				var dist_sq := dx * dx + dz * dz
				candidates.append({"key": k, "tx": tx, "tz": tz, "d2": dist_sq})

		if not candidates.is_empty():
			candidates.sort_custom(func(a: Dictionary, b: Dictionary) -> bool:
				return int(a["d2"]) < int(b["d2"])
			)
			var is_mobile := GameState.quality_preset == GameState.QualityPreset.QUEST_MOBILE
			for cand in candidates:
				if _in_flight_tasks.size() >= MAX_WORKER_TASKS:
					break
				var ck: String = cand["key"]
				var ctx: int = cand["tx"]
				var ctz: int = cand["tz"]
				var tid := WorkerThreadPool.add_task(_worker_build_tile.bind(ck, ctx, ctz, is_mobile), false, "TileBuild_" + ck)
				_in_flight_tasks[ck] = tid


func get_ground_height(x: float, z: float) -> float:
	if _terrain_data.is_empty():
		return 2.0
	var h := SpatialFormat.sample_terrain_height(_terrain_data, x, z)
	var land := SpatialFormat.sample_land_mask(_terrain_data, x, z)
	if land > 0.35:
		return maxf(h, MANHATTAN_MIN_LAND_Y)
	return h


func get_surface_height_at(x: float, z: float, feet_y: float) -> Dictionary:
	var ground_h := get_ground_height(x, z)
	var best_h := ground_h
	var is_roof := false
	var best_id := -1

	var cell := _world_to_cell(x, z)
	if _cell_grid.has(cell):
		var bucket: Array = _cell_grid[cell]
		for c in bucket:
			if x < float(c["min_x"]) or x > float(c["max_x"]) or z < float(c["min_z"]) or z > float(c["max_z"]):
				continue
			var top_y: float = c["top_y"]
			if top_y <= best_h or top_y > feet_y + 2.4:
				continue
			if _point_in_ring(x, z, c["ring"]):
				best_h = top_y
				is_roof = true
				best_id = int(c["id"])

	return {
		"height": best_h,
		"is_roof": is_roof,
		"building_id": best_id,
	}


func resolve_horizontal_building_collision(pos: Vector3, radius: float, height: float) -> Dictionary:
	var cur_x := pos.x
	var cur_z := pos.z
	var min_y := pos.y + 0.18
	var max_y := pos.y + height
	var hit_wall := false
	var best_normal := Vector3.ZERO
	var best_top_y := 0.0
	var max_pen := 0.0

	var gx0 := int(floor((cur_x - radius - 2.0) * INV_CELL_SIZE))
	var gx1 := int(floor((cur_x + radius + 2.0) * INV_CELL_SIZE))
	var gz0 := int(floor((cur_z - radius - 2.0) * INV_CELL_SIZE))
	var gz1 := int(floor((cur_z + radius + 2.0) * INV_CELL_SIZE))

	_query_stamp += 1
	var stamp := _query_stamp

	for gz in range(gz0, gz1 + 1):
		for gx in range(gx0, gx1 + 1):
			var key := Vector2i(gx, gz)
			if not _cell_grid.has(key):
				continue
			var bucket: Array = _cell_grid[key]
			for c in bucket:
				if int(c["stamp"]) == stamp:
					continue
				c["stamp"] = stamp

				if max_y <= float(c["ground_y"]) - 1.5 or min_y >= float(c["top_y"]) - 0.15:
					continue
				if cur_x + radius < float(c["min_x"]) or cur_x - radius > float(c["max_x"]):
					continue
				if cur_z + radius < float(c["min_z"]) or cur_z - radius > float(c["max_z"]):
					continue

				var ring: PackedVector2Array = c["ring"]
				var n := ring.size()
				if n < 3:
					continue

				var inside := _point_in_ring(cur_x, cur_z, ring)
				var closest_d2 := 1e20
				var closest_pt := Vector2.ZERO
				var closest_out_n := Vector2(1.0, 0.0)

				for i in n:
					var a := ring[i]
					var b := ring[(i + 1) % n]
					var ab := b - a
					var len_sq := ab.length_squared()
					if len_sq < 1e-6:
						continue
					var t := clampf((Vector2(cur_x, cur_z) - a).dot(ab) / len_sq, 0.0, 1.0)
					var pt := a + ab * t
					var d2 := (Vector2(cur_x, cur_z) - pt).length_squared()
					if d2 < closest_d2:
						closest_d2 = d2
						closest_pt = pt
						closest_out_n = Vector2(ab.y, -ab.x).normalized()

				var dist := sqrt(closest_d2)
				if inside:
					# Deep inside polygon: push outward cleanly past nearest wall edge
					var push_n := closest_out_n
					var pen := dist + radius
					cur_x = closest_pt.x + push_n.x * (radius + 0.03)
					cur_z = closest_pt.y + push_n.y * (radius + 0.03)
					hit_wall = true
					if pen >= max_pen:
						max_pen = pen
						best_normal = Vector3(push_n.x, 0.0, push_n.y)
						best_top_y = float(c["top_y"])
				elif dist < radius:
					var diff := Vector2(cur_x, cur_z) - closest_pt
					var push_n := diff.normalized() if dist > 1e-4 else closest_out_n
					var pen := radius - dist
					cur_x += push_n.x * (pen + 0.02)
					cur_z += push_n.y * (pen + 0.02)
					hit_wall = true
					if pen >= max_pen:
						max_pen = pen
						best_normal = Vector3(push_n.x, 0.0, push_n.y)
						best_top_y = float(c["top_y"])

	return {
		"pos": Vector3(cur_x, pos.y, cur_z),
		"hit_wall": hit_wall,
		"wall_normal": best_normal,
		"wall_top_y": best_top_y,
	}


func find_web_anchor(origin: Vector3, forward: Vector3, side_sign: float, max_dist: float = 115.0) -> Dictionary:
	var fwd_flat := Vector3(forward.x, 0.0, forward.z)
	if fwd_flat.length_squared() < 1e-4:
		fwd_flat = Vector3(0.0, 0.0, -1.0)
	else:
		fwd_flat = fwd_flat.normalized()
	var right_flat := Vector3(-fwd_flat.z, 0.0, fwd_flat.x)

	var cell_r := int(ceil(max_dist * INV_CELL_SIZE))
	var cgx := int(floor(origin.x * INV_CELL_SIZE))
	var cgz := int(floor(origin.z * INV_CELL_SIZE))

	_query_stamp += 1
	var stamp := _query_stamp

	var best_score := -1e20
	var best_pt := Vector3.ZERO
	var best_n := Vector3.UP
	var best_dist := max_dist
	var found := false

	var ideal_dist := max_dist * 0.44
	var desired_y := origin.y + 30.0

	for gz in range(cgz - cell_r, cgz + cell_r + 1):
		for gx in range(cgx - cell_r, cgx + cell_r + 1):
			var key := Vector2i(gx, gz)
			if not _cell_grid.has(key):
				continue
			var bucket: Array = _cell_grid[key]
			for c in bucket:
				if int(c["stamp"]) == stamp:
					continue
				c["stamp"] = stamp

				var top_y: float = c["top_y"]
				if top_y < origin.y + 4.5:
					continue

				# Fast horizontal distance check to building AABB
				var cx: float = clampf(origin.x, float(c["min_x"]), float(c["max_x"]))
				var cz: float = clampf(origin.z, float(c["min_z"]), float(c["max_z"]))
				var h_dist_sq := (cx - origin.x) * (cx - origin.x) + (cz - origin.z) * (cz - origin.z)
				if h_dist_sq > max_dist * max_dist or h_dist_sq < 25.0:
					continue

				# Sample best facade point facing the player along polygon ring
				var ring: PackedVector2Array = c["ring"]
				var rn := ring.size()
				if rn < 3:
					continue

				var best_edge_pt := Vector2(cx, cz)
				var best_edge_n := Vector2(origin.x - float(c["cx"]), origin.z - float(c["cz"])).normalized()
				var best_edge_d2 := 1e20

				for i in rn:
					var a := ring[i]
					var b := ring[(i + 1) % rn]
					var ab := b - a
					var l2 := ab.length_squared()
					if l2 < 1e-4:
						continue
					var t := clampf((Vector2(origin.x, origin.z) - a).dot(ab) / l2, 0.0, 1.0)
					var pt := a + ab * t
					var d2 := (pt - Vector2(origin.x, origin.z)).length_squared()
					if d2 < best_edge_d2:
						best_edge_d2 = d2
						best_edge_pt = pt
						best_edge_n = Vector2(ab.y, -ab.x).normalized()

				var anchor_y := clampf(desired_y, maxf(float(c["ground_y"]) + 8.0, origin.y + 5.0), top_y - 1.2)
				var anchor := Vector3(best_edge_pt.x, anchor_y, best_edge_pt.y)
				var to_anchor := anchor - origin
				var dist := to_anchor.length()
				if dist < 10.0 or dist > max_dist:
					continue

				var dir_h := Vector3(to_anchor.x, 0.0, to_anchor.z).normalized()
				var fwd_dot := dir_h.dot(fwd_flat)
				if fwd_dot < 0.14:
					continue

				var side_dot := dir_h.dot(right_flat)
				var elev_gain := anchor_y - origin.y

				var score := fwd_dot * 52.0
				score += side_dot * side_sign * 16.0
				score -= absf(dist - ideal_dist) * 0.42
				score += clampf(elev_gain, 0.0, 48.0) * 0.85
				# Slight preference for cleaner pendulum side-offset rather than straight dead-ahead collision
				score -= maxf(0.0, 8.0 - absf(side_dot * dist)) * 1.4

				if score > best_score:
					best_score = score
					best_pt = anchor
					best_n = Vector3(best_edge_n.x, 0.0, best_edge_n.y).normalized()
					best_dist = dist
					found = true

	# Fallback for Central Park / Waterfront: anchor on tall nearby tree canopy if no skyscraper in cone
	if not found:
		var tree_anchor := _find_nearby_tree_anchor(origin, fwd_flat, max_dist * 0.72)
		if bool(tree_anchor["found"]):
			return tree_anchor

	return {
		"found": found,
		"point": best_pt,
		"normal": best_n,
		"distance": best_dist,
	}


func find_web_zip_target(origin: Vector3, forward: Vector3, max_dist: float = 95.0) -> Dictionary:
	var fwd_dir := forward.normalized()
	if fwd_dir.length_squared() < 1e-4:
		fwd_dir = Vector3(0.0, 0.0, -1.0)

	var cell_r := int(ceil(max_dist * INV_CELL_SIZE))
	var cgx := int(floor(origin.x * INV_CELL_SIZE))
	var cgz := int(floor(origin.z * INV_CELL_SIZE))

	_query_stamp += 1
	var stamp := _query_stamp

	var best_score := -1e20
	var best_pt := Vector3.ZERO
	var best_is_roof := false
	var found := false

	for gz in range(cgz - cell_r, cgz + cell_r + 1):
		for gx in range(cgx - cell_r, cgx + cell_r + 1):
			var key := Vector2i(gx, gz)
			if not _cell_grid.has(key):
				continue
			var bucket: Array = _cell_grid[key]
			for c in bucket:
				if int(c["stamp"]) == stamp:
					continue
				c["stamp"] = stamp

				var top_y: float = c["top_y"]
				var ground_y: float = c["ground_y"]
				if top_y < origin.y - 35.0 or ground_y > origin.y + max_dist:
					continue

				var ring: PackedVector2Array = c["ring"]
				var rn := ring.size()
				if rn < 3:
					continue

				# Evaluate rooftop ledge corner closest to player's gaze ray
				for i in rn:
					var vx := ring[i].x
					var vz := ring[i].y
					var ledge_pt := Vector3(vx, top_y, vz)
					var delta_v := ledge_pt - origin
					var d := delta_v.length()
					if d < 12.0 or d > max_dist:
						continue
					var aim_dot := (delta_v / d).dot(fwd_dir)
					if aim_dot < 0.52:
						continue
					var score := aim_dot * 90.0 - d * 0.25 + 14.0 # rooftop ledge bonus
					if score > best_score:
						best_score = score
						best_pt = ledge_pt
						best_is_roof = true
						found = true

				# Also evaluate mid-facade zip point if building towers above gaze
				if top_y > origin.y + 18.0:
					var cx: float = clampf(origin.x, float(c["min_x"]), float(c["max_x"]))
					var cz: float = clampf(origin.z, float(c["min_z"]), float(c["max_z"]))
					var wall_y := clampf(origin.y + fwd_dir.y * 32.0 + 6.0, ground_y + 4.0, top_y - 2.0)
					var wall_pt := Vector3(cx, wall_y, cz)
					var dv := wall_pt - origin
					var d := dv.length()
					if d >= 14.0 and d <= max_dist:
						var aim_dot := (dv / d).dot(fwd_dir)
						if aim_dot >= 0.62:
							var score := aim_dot * 82.0 - d * 0.28
							if score > best_score:
								best_score = score
								best_pt = wall_pt
								best_is_roof = false
								found = true

	return {
		"found": found,
		"point": best_pt,
		"is_roof": best_is_roof,
	}


func get_nearby_streets(center: Vector3, radius: float) -> Array:
	var out: Array = []
	var min_x := center.x - radius
	var max_x := center.x + radius
	var min_z := center.z - radius
	var max_z := center.z + radius

	for entry in _loaded_tiles.values():
		var t_min_x: float = entry["min_x"]
		var t_max_x: float = entry["max_x"]
		var t_min_z: float = entry["min_z"]
		var t_max_z: float = entry["max_z"]
		if t_max_x < min_x or t_min_x > max_x or t_max_z < min_z or t_min_z > max_z:
			continue
		var streets: Array = entry["streets"]
		for st in streets:
			if float(st["max_x"]) < min_x or float(st["min_x"]) > max_x:
				continue
			if float(st["max_z"]) < min_z or float(st["min_z"]) > max_z:
				continue
			out.append(st)
	return out


func get_nearby_rooftops(center: Vector3, min_r: float, max_r: float) -> Array:
	var out: Array = []
	var min_r2 := min_r * min_r
	var max_r2 := max_r * max_r

	var cell_r := int(ceil(max_r * INV_CELL_SIZE))
	var cgx := int(floor(center.x * INV_CELL_SIZE))
	var cgz := int(floor(center.z * INV_CELL_SIZE))

	_query_stamp += 1
	var stamp := _query_stamp

	for gz in range(cgz - cell_r, cgz + cell_r + 1):
		for gx in range(cgx - cell_r, cgx + cell_r + 1):
			var key := Vector2i(gx, gz)
			if not _cell_grid.has(key):
				continue
			var bucket: Array = _cell_grid[key]
			for c in bucket:
				if int(c["stamp"]) == stamp:
					continue
				c["stamp"] = stamp
				var dx: float = float(c["cx"]) - center.x
				var dz: float = float(c["cz"]) - center.z
				var d2 := dx * dx + dz * dz
				if d2 < min_r2 or d2 > max_r2:
					continue
				var bw: float = float(c["max_x"]) - float(c["min_x"])
				var bd: float = float(c["max_z"]) - float(c["min_z"])
				var rad := minf(bw, bd) * 0.45
				if rad < 3.5:
					continue
				out.append({
					"pos": Vector3(float(c["cx"]), float(c["top_y"]), float(c["cz"])),
					"radius": rad,
					"height": float(c["top_y"]) - float(c["ground_y"]),
				})
	return out


func get_loaded_tile_count() -> int:
	return _loaded_tiles.size()


func get_active_tile_revision() -> int:
	return _tile_revision


func get_skyline_material() -> ShaderMaterial:
	return skyline_material


func register_external_collider(collider: Dictionary) -> void:
	if not collider.has("ring"):
		return
	var ring: PackedVector2Array = collider["ring"]
	if ring.size() < 3:
		return
	var norm_ring := _ensure_positive_area_ring(ring)
	var min_x := 1e20
	var max_x := -1e20
	var min_z := 1e20
	var max_z := -1e20
	var sx := 0.0
	var sz := 0.0
	for p in norm_ring:
		sx += p.x
		sz += p.y
		if p.x < min_x: min_x = p.x
		if p.x > max_x: max_x = p.x
		if p.y < min_z: min_z = p.y
		if p.y > max_z: max_z = p.y
	var inv := 1.0 / float(norm_ring.size())
	var entry := {
		"id": int(collider.get("id", 90000000 + _external_colliders.size())),
		"cx": sx * inv,
		"cz": sz * inv,
		"min_x": min_x,
		"max_x": max_x,
		"min_z": min_z,
		"max_z": max_z,
		"ground_y": float(collider.get("ground_y", 0.0)),
		"top_y": float(collider.get("top_y", 40.0)),
		"ring": norm_ring,
		"stamp": 0,
		"is_external": true,
	}
	_external_colliders.append(entry)
	_insert_collider_in_grid(entry)


func _exit_tree() -> void:
	for tid in _in_flight_tasks.values():
		WorkerThreadPool.wait_for_task_completion(int(tid))
	_in_flight_tasks.clear()


# ==============================================================================
# Material & Shader Setup
# ==============================================================================

func _init_materials() -> void:
	var bldg_shader := load("res://godot/shaders/nyc_building_pbr.gdshader") as Shader
	building_material = ShaderMaterial.new()
	building_material.shader = bldg_shader
	building_material.set_shader_parameter("is_skyline_lod", false)

	skyline_material = ShaderMaterial.new()
	skyline_material.shader = bldg_shader
	skyline_material.set_shader_parameter("is_skyline_lod", true)
	skyline_material.set_shader_parameter("skyline_cull_radius", float(GameState.get_tile_stream_radius()) * 512.0)

	var road_shader := load("res://godot/shaders/nyc_road_asphalt.gdshader") as Shader
	road_material = ShaderMaterial.new()
	road_material.shader = road_shader

	var water_shader := load("res://godot/shaders/nyc_water.gdshader") as Shader
	water_material = ShaderMaterial.new()
	water_material.shader = water_shader

	park_material = StandardMaterial3D.new()
	park_material.vertex_color_use_as_albedo = true
	park_material.roughness = 0.88
	park_material.metallic = 0.02

	terrain_material = StandardMaterial3D.new()
	terrain_material.vertex_color_use_as_albedo = true
	terrain_material.roughness = 0.90
	terrain_material.metallic = 0.02

	tree_trunk_material = StandardMaterial3D.new()
	tree_trunk_material.vertex_color_use_as_albedo = true
	tree_trunk_material.albedo_color = Color(0.28, 0.22, 0.17)
	tree_trunk_material.roughness = 0.92
	tree_trunk_material.metallic = 0.0

	tree_foliage_material = StandardMaterial3D.new()
	tree_foliage_material.vertex_color_use_as_albedo = true
	tree_foliage_material.albedo_color = Color(0.95, 0.98, 0.92)
	tree_foliage_material.roughness = 0.78
	tree_foliage_material.metallic = 0.0
	tree_foliage_material.subsurf_scatter_strength = 0.28


func _init_landmark_exclusions() -> void:
	_landmark_exclusions.clear()
	for lm in SpatialFormat.get_landmarks():
		var r: float = float(lm["exclude_radius_m"])
		_landmark_exclusions.append({
			"id": str(lm["id"]),
			"x": float(lm["x"]),
			"z": float(lm["z"]),
			"r2": r * r,
		})


func _is_excluded_by_landmark(cx: float, cz: float) -> bool:
	for ex in _landmark_exclusions:
		var dx := cx - float(ex["x"])
		var dz := cz - float(ex["z"])
		if dx * dx + dz * dz < float(ex["r2"]):
			return true
	return false


func _on_quality_changed(_preset: int) -> void:
	_update_skyline_cull_uniform(GameState.player_position)


func _update_skyline_cull_uniform(player_pos: Vector3) -> void:
	if skyline_material == null:
		return
	var cull_r := (float(GameState.get_tile_stream_radius()) + 0.55) * SpatialFormat.TILE_SIZE
	skyline_material.set_shader_parameter("player_pos", player_pos)
	skyline_material.set_shader_parameter("skyline_cull_radius", cull_r)


# ==============================================================================
# Core Terrain, Coastline Seawalls, Harbor Water & 1-Draw-Call Skyline LOD
# ==============================================================================

func _build_terrain_and_coast_mesh() -> void:
	if _terrain_data.is_empty():
		return

	var cols: int = _terrain_data["cols"]
	var rows: int = _terrain_data["rows"]
	var min_x: float = _terrain_data["min_x"]
	var max_x: float = _terrain_data["max_x"]
	var min_z: float = _terrain_data["min_z"]
	var max_z: float = _terrain_data["max_z"]
	var heights: PackedFloat32Array = _terrain_data["heights"]
	var land_mask: PackedByteArray = _terrain_data["land_mask"]

	var verts := PackedVector3Array()
	var norms := PackedVector3Array()
	var colors := PackedColorArray()
	var indices := PackedInt32Array()

	# Subsample terrain grid cleanly (step 2 -> fast watertight Manhattan + outer borough base)
	var step := 2
	var g_cols := int((cols - 1) / step) + 1
	var g_rows := int((rows - 1) / step) + 1
	verts.resize(g_cols * g_rows)
	norms.resize(g_cols * g_rows)
	colors.resize(g_cols * g_rows)

	var dx_step := (max_x - min_x) / float(cols - 1)
	var dz_step := (max_z - min_z) / float(rows - 1)

	for gr in g_rows:
		var r := mini(gr * step, rows - 1)
		var wz := min_z + float(r) * dz_step
		for gc in g_cols:
			var c := mini(gc * step, cols - 1)
			var wx := min_x + float(c) * dx_step
			var idx := r * cols + c
			var land := float(land_mask[idx]) / 255.0
			var h := heights[idx]
			var wy := maxf(h, MANHATTAN_MIN_LAND_Y) if land > 0.35 else minf(h, -2.6)

			var vi := gr * g_cols + gc
			verts[vi] = Vector3(wx, wy, wz)
			norms[vi] = Vector3.UP

			# Urban concrete gray on Manhattan, grassy olive near parks, deep seabed underwater
			if land > 0.35:
				var elev_t := clampf((wy - 2.0) / 55.0, 0.0, 1.0)
				colors[vi] = Color(0.24, 0.25, 0.26).lerp(Color(0.31, 0.33, 0.30), elev_t)
			else:
				colors[vi] = Color(0.03, 0.06, 0.09)

	for gr in g_rows - 1:
		for gc in g_cols - 1:
			var v00 := gr * g_cols + gc
			var v10 := v00 + 1
			var v01 := v00 + g_cols
			var v11 := v01 + 1
			# Skip pure underwater quads far below sea level
			if verts[v00].y < -1.5 and verts[v10].y < -1.5 and verts[v01].y < -1.5 and verts[v11].y < -1.5:
				continue
			# Godot CW winding facing +Y: (v00, v10, v11) and (v00, v11, v01)
			indices.append(v00)
			indices.append(v10)
			indices.append(v11)
			indices.append(v00)
			indices.append(v11)
			indices.append(v01)

	# Append crisp granite perimeter seawalls & borough silhouette platforms from coast.bin
	for poly in _coast_polys:
		var boro: int = int(poly["boro_code"])
		var ring: PackedVector2Array = poly["ring"]
		var rn := ring.size()
		if rn < 3:
			continue
		var norm_ring := _ensure_positive_area_ring(ring)
		var wall_col := Color(0.36, 0.35, 0.33) if boro == 1 else Color(0.26, 0.27, 0.28)
		var top_pad := 0.0 if boro == 1 else 2.2
		var stride := 1 if boro == 1 else 2

		for i in range(0, rn, stride):
			var p0 := norm_ring[i]
			var p1 := norm_ring[(i + stride) % rn]
			var d := p1 - p0
			if d.length_squared() < 1.0:
				continue
			var out_n := Vector3(d.y, 0.0, -d.x).normalized()
			var y0_top := maxf(get_ground_height(p0.x, p0.y), 2.0) + top_pad
			var y1_top := maxf(get_ground_height(p1.x, p1.y), 2.0) + top_pad
			var y_bot := -3.0

			var b := verts.size()
			verts.append(Vector3(p0.x, y_bot, p0.y))
			verts.append(Vector3(p1.x, y_bot, p1.y))
			verts.append(Vector3(p1.x, y1_top, p1.y))
			verts.append(Vector3(p0.x, y0_top, p0.y))
			for _k in 4:
				norms.append(out_n)
			colors.append(wall_col * 0.55)
			colors.append(wall_col * 0.55)
			colors.append(wall_col)
			colors.append(wall_col)
			# Godot CW outward wall quad
			indices.append(b)
			indices.append(b + 1)
			indices.append(b + 2)
			indices.append(b)
			indices.append(b + 2)
			indices.append(b + 3)

	var arrays := []
	arrays.resize(Mesh.ARRAY_MAX)
	arrays[Mesh.ARRAY_VERTEX] = verts
	arrays[Mesh.ARRAY_NORMAL] = norms
	arrays[Mesh.ARRAY_COLOR] = colors
	arrays[Mesh.ARRAY_INDEX] = indices

	var mesh := ArrayMesh.new()
	mesh.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, arrays)
	mesh.surface_set_material(0, terrain_material)

	var mi := MeshInstance3D.new()
	mi.name = "ManhattanTerrain"
	mi.mesh = mesh
	mi.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	_core_root.add_child(mi)


func _build_harbor_water_mesh() -> void:
	# 34km x 34km subdivided water surface covering Hudson, East River, NY Harbor & Palisades shore
	var grid_n := 96
	var min_x := -15000.0
	var max_x := 17000.0
	var min_z := -20000.0
	var max_z := 14000.0

	var verts := PackedVector3Array()
	var norms := PackedVector3Array()
	var colors := PackedColorArray()
	var indices := PackedInt32Array()

	var total_v := (grid_n + 1) * (grid_n + 1)
	verts.resize(total_v)
	norms.resize(total_v)
	colors.resize(total_v)

	for r in range(grid_n + 1):
		var tz := float(r) / float(grid_n)
		var wz := lerpf(min_z, max_z, tz)
		for c in range(grid_n + 1):
			var tx := float(c) / float(grid_n)
			var wx := lerpf(min_x, max_x, tx)
			var vi := r * (grid_n + 1) + c
			verts[vi] = Vector3(wx, 0.0, wz)
			norms[vi] = Vector3.UP

			# Encode coast proximity into COLOR.r so shoreline foam wraps Manhattan & harbor islands
			var shore := 0.0
			if not _terrain_data.is_empty():
				var m0 := SpatialFormat.sample_land_mask(_terrain_data, wx, wz)
				var m1 := SpatialFormat.sample_land_mask(_terrain_data, wx + 90.0, wz)
				var m2 := SpatialFormat.sample_land_mask(_terrain_data, wx - 90.0, wz)
				var m3 := SpatialFormat.sample_land_mask(_terrain_data, wx, wz + 90.0)
				var m4 := SpatialFormat.sample_land_mask(_terrain_data, wx, wz - 90.0)
				shore = clampf(maxf(m0, maxf(maxf(m1, m2), maxf(m3, m4))), 0.0, 1.0)
			colors[vi] = Color(shore, 0.0, 0.0, 1.0)

	for r in range(grid_n):
		for c in range(grid_n):
			var v00 := r * (grid_n + 1) + c
			var v10 := v00 + 1
			var v01 := v00 + (grid_n + 1)
			var v11 := v01 + 1
			indices.append(v00)
			indices.append(v10)
			indices.append(v11)
			indices.append(v00)
			indices.append(v11)
			indices.append(v01)

	var arrays := []
	arrays.resize(Mesh.ARRAY_MAX)
	arrays[Mesh.ARRAY_VERTEX] = verts
	arrays[Mesh.ARRAY_NORMAL] = norms
	arrays[Mesh.ARRAY_COLOR] = colors
	arrays[Mesh.ARRAY_INDEX] = indices

	var mesh := ArrayMesh.new()
	mesh.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, arrays)
	mesh.surface_set_material(0, water_material)

	var mi := MeshInstance3D.new()
	mi.name = "HudsonEastRiverWater"
	mi.mesh = mesh
	mi.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	_core_root.add_child(mi)


func _build_skyline_lod_multimesh() -> void:
	var raw_towers := SpatialFormat.decode_skyline_file()
	if raw_towers.is_empty():
		return

	# Filter out towers inside Hero Landmark exclusion zones so GLBs never z-fight with skyline LOD
	var filtered: Array[Dictionary] = []
	for t in raw_towers:
		if not _is_excluded_by_landmark(float(t["cx"]), float(t["cz"])):
			filtered.append(t)

	var unit_mesh := _build_skyline_unit_tower_mesh()
	var mm := MultiMesh.new()
	mm.transform_format = MultiMesh.TRANSFORM_3D
	mm.use_colors = true
	mm.use_custom_data = true
	mm.mesh = unit_mesh
	mm.instance_count = filtered.size()

	for i in filtered.size():
		var t: Dictionary = filtered[i]
		var cx: float = t["cx"]
		var cz: float = t["cz"]
		var gy: float = float(t["ground_y"]) - FOUNDATION_SINK_M
		var h: float = maxf(float(t["height"]), 8.0) + FOUNDATION_SINK_M
		var w: float = maxf(float(t["half_w"]) * 2.0, 6.0)
		var d: float = maxf(float(t["half_d"]) * 2.0, 6.0)
		var ang: float = t["angle"]
		var style: int = int(t["style"])

		var basis := Basis(Vector3.UP, ang).scaled(Vector3(w, h, d))
		mm.set_instance_transform(i, Transform3D(basis, Vector3(cx, gy, cz)))

		var seed_val := SpatialFormat.hash_int_to_float(i * 2654435761 + style * 97)
		var col := SpatialFormat.get_style_facade_color(style, seed_val)
		mm.set_instance_color(i, col)
		# INSTANCE_CUSTOM: x = approx face width m, y = height m, z = seed, w = style_norm
		mm.set_instance_custom_data(i, Color(maxf(w, d), h, seed_val, col.a))

	_skyline_mmi = MultiMeshInstance3D.new()
	_skyline_mmi.name = "ManhattanSkylineLOD"
	_skyline_mmi.multimesh = mm
	_skyline_mmi.material_override = skyline_material
	_skyline_mmi.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	# Wide custom AABB covering the entire 14km Manhattan skyline so frustum culling never drops it
	_skyline_mmi.custom_aabb = AABB(Vector3(-8000.0, -50.0, -16500.0), Vector3(16000.0, 750.0, 26000.0))
	_core_root.add_child(_skyline_mmi)


func _build_skyline_unit_tower_mesh() -> ArrayMesh:
	# Multi-tiered chamfered architectural skyscraper silhouette (X,Z in [-0.5, 0.5], Y in [0, 1]):
	# chamfered shaft + beveled cornice setback + recessed crown + mechanical penthouse
	var verts := PackedVector3Array()
	var norms := PackedVector3Array()
	var uvs := PackedVector2Array()
	var colors := PackedColorArray()
	var indices := PackedInt32Array()

	# Crisp 2-tier Manhattan skyline setback silhouette (4-sided shaft + setback crown: 50% fewer far-horizon tris!)
	var shaft_ring := PackedVector2Array([
		Vector2(-0.50, -0.50), Vector2(0.50, -0.50),
		Vector2(0.50, 0.50), Vector2(-0.50, 0.50),
	])
	var crown_ring := PackedVector2Array([
		Vector2(-0.36, -0.36), Vector2(0.36, -0.36),
		Vector2(0.36, 0.36), Vector2(-0.36, 0.36),
	])

	# Shaft (0.0 -> 0.90), Setback ledge (0.90 -> 0.90), Crown/Penthouse (0.90 -> 1.0)
	_append_ring_loft_cw(verts, norms, uvs, colors, indices, shaft_ring, 0.0, shaft_ring, 0.90, false)
	_append_ring_loft_cw(verts, norms, uvs, colors, indices, shaft_ring, 0.90, crown_ring, 0.90, true)
	_append_ring_loft_cw(verts, norms, uvs, colors, indices, crown_ring, 0.90, crown_ring, 1.00, false)
	var pent_ring := crown_ring

	# Penthouse roof cap
	var cap_center := verts.size()
	verts.append(Vector3(0.0, 1.0, 0.0))
	norms.append(Vector3.UP)
	uvs.append(Vector2(0.5, 0.5))
	colors.append(Color.WHITE)
	var rim_start := verts.size()
	for p in pent_ring:
		verts.append(Vector3(p.x, 1.0, p.y))
		norms.append(Vector3.UP)
		uvs.append(Vector2(p.x + 0.5, p.y + 0.5))
		colors.append(Color.WHITE)
	for i in pent_ring.size():
		var nxt := (i + 1) % pent_ring.size()
		# pent_ring has positive area2 -> CW facing +Y is (center, i, nxt)
		indices.append(cap_center)
		indices.append(rim_start + i)
		indices.append(rim_start + nxt)

	var arrays := []
	arrays.resize(Mesh.ARRAY_MAX)
	arrays[Mesh.ARRAY_VERTEX] = verts
	arrays[Mesh.ARRAY_NORMAL] = norms
	arrays[Mesh.ARRAY_TEX_UV] = uvs
	arrays[Mesh.ARRAY_COLOR] = colors
	arrays[Mesh.ARRAY_INDEX] = indices

	var mesh := ArrayMesh.new()
	mesh.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, arrays)
	return mesh


func _make_chamfer_ring(half_ext: float, chamfer: float) -> PackedVector2Array:
	var a := half_ext - chamfer
	var b := half_ext
	# Ordered with area2 > 0 in XZ so outward normal = (dz, 0, -dx)
	return PackedVector2Array([
		Vector2(-a, -b),
		Vector2(a, -b),
		Vector2(b, -a),
		Vector2(b, a),
		Vector2(a, b),
		Vector2(-a, b),
		Vector2(-b, a),
		Vector2(-b, -a),
	])


func _append_ring_loft_cw(
	verts: PackedVector3Array,
	norms: PackedVector3Array,
	uvs: PackedVector2Array,
	colors: PackedColorArray,
	indices: PackedInt32Array,
	ring_a: PackedVector2Array,
	y_a: float,
	ring_b: PackedVector2Array,
	y_b: float,
	force_up: bool
) -> void:
	var n := ring_a.size()
	var u_acc := 0.0
	for i in n:
		var nxt := (i + 1) % n
		var a0 := ring_a[i]
		var a1 := ring_a[nxt]
		var b0 := ring_b[i]
		var b1 := ring_b[nxt]
		var edge := a1 - a0
		var edge_len := edge.length()

		var normal := Vector3.UP
		if not force_up:
			var e3 := Vector3(edge.x, 0.0, edge.y)
			var up3 := Vector3(b0.x - a0.x, y_b - y_a, b0.y - a0.y)
			# For area2 > 0 ring, up3.cross(e3) points outward
			normal = up3.cross(e3).normalized()
			if normal.length_squared() < 0.1:
				normal = Vector3(edge.y, 0.0, -edge.x).normalized()

		var base := verts.size()
		verts.append(Vector3(a0.x, y_a, a0.y))
		verts.append(Vector3(a1.x, y_a, a1.y))
		verts.append(Vector3(b1.x, y_b, b1.y))
		verts.append(Vector3(b0.x, y_b, b0.y))
		for _k in 4:
			norms.append(normal)
			colors.append(Color.WHITE)
		uvs.append(Vector2(u_acc, y_a))
		uvs.append(Vector2(u_acc + edge_len, y_a))
		uvs.append(Vector2(u_acc + edge_len, y_b))
		uvs.append(Vector2(u_acc, y_b))
		u_acc += edge_len

		indices.append(base)
		indices.append(base + 1)
		indices.append(base + 2)
		indices.append(base)
		indices.append(base + 2)
		indices.append(base + 3)


# ==============================================================================
# High-Detail Urban Tree Mesh (Film-Reference Multi-Tier Trunk + Organic Canopy)
# ==============================================================================

func _build_urban_tree_mesh() -> ArrayMesh:
	var mesh := ArrayMesh.new()

	# Surface 0: 24-segment fluted ribbed bark trunk + 3 forked primary limbs
	var t_verts := PackedVector3Array()
	var t_norms := PackedVector3Array()
	var t_cols := PackedColorArray()
	var t_idx := PackedInt32Array()

	# Flared root collar -> tapered organic trunk (6 rings x 24 radial segments)
	var trunk_rings := [
		{"y": -0.25, "r": 0.36, "ox": 0.0, "oz": 0.0, "rib": 0.045, "ao": 0.62},
		{"y": 0.35, "r": 0.24, "ox": 0.02, "oz": -0.01, "rib": 0.025, "ao": 0.78},
		{"y": 1.15, "r": 0.20, "ox": 0.04, "oz": 0.02, "rib": 0.018, "ao": 0.88},
		{"y": 2.00, "r": 0.17, "ox": 0.02, "oz": 0.04, "rib": 0.014, "ao": 0.92},
		{"y": 2.85, "r": 0.13, "ox": -0.01, "oz": 0.03, "rib": 0.010, "ao": 0.84},
		{"y": 3.55, "r": 0.07, "ox": -0.02, "oz": 0.01, "rib": 0.006, "ao": 0.72},
	]
	_append_ribbed_tube(t_verts, t_norms, t_cols, t_idx, trunk_rings, 24)

	# Three diverging primary limbs angling up into the crown
	for b_i in 3:
		var ang := float(b_i) * (TAU / 3.0) + 0.45
		var dx := cos(ang)
		var dz := sin(ang)
		var branch_rings := [
			{"y": 2.15, "r": 0.11, "ox": dx * 0.08, "oz": dz * 0.08, "rib": 0.008, "ao": 0.76},
			{"y": 2.95, "r": 0.08, "ox": dx * 0.58, "oz": dz * 0.58, "rib": 0.006, "ao": 0.82},
			{"y": 3.75, "r": 0.045, "ox": dx * 1.05, "oz": dz * 1.05, "rib": 0.004, "ao": 0.78},
		]
		_append_ribbed_tube(t_verts, t_norms, t_cols, t_idx, branch_rings, 12)

	var t_arr := []
	t_arr.resize(Mesh.ARRAY_MAX)
	t_arr[Mesh.ARRAY_VERTEX] = t_verts
	t_arr[Mesh.ARRAY_NORMAL] = t_norms
	t_arr[Mesh.ARRAY_COLOR] = t_cols
	t_arr[Mesh.ARRAY_INDEX] = t_idx
	mesh.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, t_arr)
	mesh.surface_set_material(0, tree_trunk_material)

	# Surface 1: 7 overlapping organically-sculpted foliage bough clusters with baked canopy AO
	var f_verts := PackedVector3Array()
	var f_norms := PackedVector3Array()
	var f_cols := PackedColorArray()
	var f_idx := PackedInt32Array()

	var boughs := [
		{"c": Vector3(0.0, 4.75, 0.0), "rx": 1.65, "ry": 1.25, "rz": 1.58, "seed": 1.1},
		{"c": Vector3(1.15, 3.85, 0.55), "rx": 1.32, "ry": 0.98, "rz": 1.26, "seed": 2.7},
		{"c": Vector3(-1.12, 3.92, 0.68), "rx": 1.28, "ry": 1.02, "rz": 1.22, "seed": 4.3},
		{"c": Vector3(0.18, 3.78, -1.24), "rx": 1.34, "ry": 0.95, "rz": 1.25, "seed": 5.9},
		{"c": Vector3(-0.78, 4.55, -0.78), "rx": 1.18, "ry": 0.96, "rz": 1.15, "seed": 7.4},
		{"c": Vector3(0.84, 4.68, -0.58), "rx": 1.12, "ry": 0.92, "rz": 1.18, "seed": 9.1},
		{"c": Vector3(0.0, 5.55, 0.14), "rx": 1.10, "ry": 0.85, "rz": 1.08, "seed": 11.6},
	]
	for b in boughs:
		_append_organic_foliage_cluster(
			f_verts, f_norms, f_cols, f_idx,
			b["c"], float(b["rx"]), float(b["ry"]), float(b["rz"]), float(b["seed"])
		)

	var f_arr := []
	f_arr.resize(Mesh.ARRAY_MAX)
	f_arr[Mesh.ARRAY_VERTEX] = f_verts
	f_arr[Mesh.ARRAY_NORMAL] = f_norms
	f_arr[Mesh.ARRAY_COLOR] = f_cols
	f_arr[Mesh.ARRAY_INDEX] = f_idx
	mesh.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, f_arr)
	mesh.surface_set_material(1, tree_foliage_material)

	return mesh


func _append_ribbed_tube(
	verts: PackedVector3Array,
	norms: PackedVector3Array,
	cols: PackedColorArray,
	indices: PackedInt32Array,
	rings: Array,
	segs: int
) -> void:
	var base_v := verts.size()
	var ring_count := rings.size()
	for ri in ring_count:
		var rinfo: Dictionary = rings[ri]
		var y: float = rinfo["y"]
		var rad: float = rinfo["r"]
		var ox: float = rinfo["ox"]
		var oz: float = rinfo["oz"]
		var rib: float = rinfo["rib"]
		var ao: float = rinfo["ao"]
		for s in segs:
			var a := float(s) / float(segs) * TAU
			var flute := sin(a * 6.0 + y * 1.4) * rib + cos(a * 11.0 - y * 2.2) * rib * 0.4
			var rr := maxf(rad + flute, 0.02)
			var nx := cos(a)
			var nz := sin(a)
			verts.append(Vector3(ox + nx * rr, y, oz + nz * rr))
			norms.append(Vector3(nx, 0.12, nz).normalized())
			var bark_shade := ao * (0.9 + 0.1 * sin(a * 6.0))
			cols.append(Color(bark_shade, bark_shade * 0.96, bark_shade * 0.90))

	for ri in ring_count - 1:
		var row0 := base_v + ri * segs
		var row1 := base_v + (ri + 1) * segs
		for s in segs:
			var sn := (s + 1) % segs
			var a0 := row0 + s
			var a1 := row0 + sn
			var b0 := row1 + s
			var b1 := row1 + sn
			# Outward CW winding on ribbed bark tube
			indices.append(a0)
			indices.append(a1)
			indices.append(b1)
			indices.append(a0)
			indices.append(b1)
			indices.append(b0)


func _append_organic_foliage_cluster(
	verts: PackedVector3Array,
	norms: PackedVector3Array,
	cols: PackedColorArray,
	indices: PackedInt32Array,
	center: Vector3,
	rx: float,
	ry: float,
	rz: float,
	seed_val: float
) -> void:
	# Multi-frequency ruffled leaf-bough lobe (organic crinkled leafy silhouette, GPU-lean for GTX 1650 & Quest 3S)
	var lat_segs := 5
	var lon_segs := 10
	var base_v := verts.size()
	var crown_center := Vector3(0.0, 4.3, 0.0)

	for la in range(lat_segs + 1):
		var v_t := float(la) / float(lat_segs)
		var phi := v_t * PI # 0 = top pole, PI = bottom pole
		var sin_p := sin(phi)
		var cos_p := cos(phi)
		for lo in range(lon_segs):
			var u_t := float(lo) / float(lon_segs)
			var theta := u_t * TAU
			var dir := Vector3(sin_p * cos(theta), cos_p, sin_p * sin(theta))
			# Multi-octave organic foliage lump displacement (breaks any primitive look!)
			var disp := 1.0
			disp += 0.16 * sin(theta * 3.0 + phi * 2.5 + seed_val)
			disp += 0.10 * cos(theta * 5.0 - phi * 4.0 + seed_val * 1.7)
			disp += 0.06 * sin(theta * 7.0 + phi * 6.0 - seed_val * 2.3)

			var p := center + Vector3(dir.x * rx * disp, dir.y * ry * disp, dir.z * rz * disp)
			var n := (p - crown_center).normalized()
			verts.append(p)
			norms.append(n)

			# Baked canopy ambient occlusion: rich shadowy undersides, luminous sunlit crown leaves
			var sun_lit := clampf((p.y - 2.6) / 3.4, 0.0, 1.0)
			var radial_ao := clampf((p - crown_center).length() / 2.2, 0.35, 1.0)
			var leaf_var := 0.90 + 0.14 * sin(theta * 4.0 + seed_val * 3.1)
			var c_dark := Color(0.06, 0.14, 0.05)
			var c_mid := Color(0.13, 0.28, 0.10)
			var c_tip := Color(0.24, 0.42, 0.15)
			var lc := c_dark.lerp(c_mid, radial_ao).lerp(c_tip, sun_lit * 0.72) * leaf_var
			cols.append(lc)

	for la in range(lat_segs):
		var r0 := base_v + la * lon_segs
		var r1 := base_v + (la + 1) * lon_segs
		for lo in range(lon_segs):
			var lon_n := (lo + 1) % lon_segs
			var a0 := r0 + lo
			var a1 := r0 + lon_n
			var b0 := r1 + lo
			var b1 := r1 + lon_n
			# Outward CW winding on foliage bough lobe
			indices.append(a0)
			indices.append(b0)
			indices.append(b1)
			indices.append(a0)
			indices.append(b1)
			indices.append(a1)


# ==============================================================================
# Async Tile Building (Worker Thread -> Main Thread Commit)
# ==============================================================================

func _worker_build_tile(key: String, tx: int, tz: int, is_mobile: bool) -> void:
	var payload := _build_tile_payload_threadsafe(key, tx, tz, is_mobile)
	if payload.is_empty():
		payload = {"key": key, "tx": tx, "tz": tz, "empty": true}
	_queue_mutex.lock()
	_completed_queue.append(payload)
	_queue_mutex.unlock()


func _build_tile_payload_threadsafe(key: String, tx: int, tz: int, is_mobile: bool) -> Dictionary:
	var tile_path := "res://public/world/tiles/t_%s.bin" % key
	var tile := SpatialFormat.decode_tile_file(tile_path)
	if tile.is_empty():
		return {}

	# --- Surface 1: Merged Buildings ArrayMesh buffers ---
	var b_verts := PackedVector3Array()
	var b_norms := PackedVector3Array()
	var b_uvs := PackedVector2Array()
	var b_uv2s := PackedVector2Array()
	var b_cols := PackedColorArray()
	var b_idx := PackedInt32Array()

	var colliders: Array[Dictionary] = []
	var buildings: Array = tile["buildings"]

	for b in buildings:
		var cx: float = b["cx"]
		var cz: float = b["cz"]
		# CRITICAL: Suppress raw extruded footprints inside any Landmark's excludeRadiusM
		if _is_excluded_by_landmark(cx, cz):
			continue

		var raw_ring: PackedVector2Array = b["ring"]
		var ring := _clean_and_orient_ring(raw_ring)
		if ring.size() < 3:
			continue

		var bid: int = int(b["id"])
		var ground_y := get_ground_height(cx, cz)
		var b_height := maxf(float(b["height"]), 4.0)
		var top_y := ground_y + b_height
		var base_y := ground_y - FOUNDATION_SINK_M
		var style: int = int(b["style"])
		var flags: int = int(b["flags"])
		var seed_val := SpatialFormat.hash_int_to_float(bid * 73856093 + style * 19349663)
		var col := SpatialFormat.get_style_facade_color(style, seed_val)
		var uv2 := Vector2(seed_val, b_height)

		# Save lightweight collider record
		var min_x := 1e20
		var max_x := -1e20
		var min_z := 1e20
		var max_z := -1e20
		for p in ring:
			if p.x < min_x: min_x = p.x
			if p.x > max_x: max_x = p.x
			if p.y < min_z: min_z = p.y
			if p.y > max_z: max_z = p.y
		colliders.append({
			"id": bid,
			"cx": cx,
			"cz": cz,
			"min_x": min_x,
			"max_x": max_x,
			"min_z": min_z,
			"max_z": max_z,
			"ground_y": ground_y,
			"top_y": top_y,
			"ring": ring,
			"stamp": 0,
			"is_external": false,
		})

		# Build stepped Art Deco / Supertall setback crown on tall flagged towers
		var has_setback := (flags & SpatialFormat.FLAG_SETBACK) != 0 and b_height > 42.0
		if has_setback:
			var lower_top := ground_y + b_height * 0.72
			_append_extruded_ring_cw(b_verts, b_norms, b_uvs, b_uv2s, b_cols, b_idx, ring, base_y, lower_top, ground_y, col, uv2, true)
			var upper_ring := _inset_ring_toward_center(ring, Vector2(cx, cz), 0.78)
			_append_extruded_ring_cw(b_verts, b_norms, b_uvs, b_uv2s, b_cols, b_idx, upper_ring, lower_top - 0.3, top_y, ground_y, col, uv2, true)
			# Mechanical rooftop penthouse box on tall buildings
			if b_height > 55.0:
				var pent_ring := _inset_ring_toward_center(upper_ring, Vector2(cx, cz), 0.45)
				_append_extruded_ring_cw(b_verts, b_norms, b_uvs, b_uv2s, b_cols, b_idx, pent_ring, top_y - 0.2, top_y + 4.2, ground_y, col * Color(0.82, 0.82, 0.82, 1.0), Vector2(seed_val, 4.2), true)
		else:
			_append_extruded_ring_cw(b_verts, b_norms, b_uvs, b_uv2s, b_cols, b_idx, ring, base_y, top_y, ground_y, col, uv2, true)

	# --- Surface 2: Merged Streets & Sidewalks ArrayMesh buffers ---
	var s_verts := PackedVector3Array()
	var s_norms := PackedVector3Array()
	var s_uvs := PackedVector2Array()
	var s_cols := PackedColorArray()
	var s_idx := PackedInt32Array()

	var enriched_streets: Array[Dictionary] = []
	var streets: Array = tile["streets"]
	for st in streets:
		var pts2: PackedVector2Array = st["points"]
		if pts2.size() < 2:
			continue
		var width := maxf(float(st["width"]), 6.0)
		var road_class: int = int(st["road_class"])
		var class_norm := clampf(float(road_class) / 3.0, 0.0, 1.0)
		var half_w := width * 0.5
		var sidewalk_w := 2.6 if road_class <= 1 else 1.2

		var pts3 := PackedVector3Array()
		pts3.resize(pts2.size())
		var sx := 0.0
		var sy := 0.0
		var sz := 0.0
		for i in pts2.size():
			var p := pts2[i]
			var gy := get_ground_height(p.x, p.y)
			pts3[i] = Vector3(p.x, gy + 0.09, p.y)
			sx += p.x
			sy += gy + 0.09
			sz += p.y
		var inv_p := 1.0 / float(pts2.size())
		enriched_streets.append({
			"width": width,
			"lanes": int(st["lanes"]),
			"road_class": road_class,
			"traf_dir": int(st["traf_dir"]),
			"points": pts3,
			"points_2d": pts2,
			"center": Vector3(sx * inv_p, sy * inv_p, sz * inv_p),
			"min_x": float(st["min_x"]),
			"max_x": float(st["max_x"]),
			"min_z": float(st["min_z"]),
			"max_z": float(st["max_z"]),
		})

		_append_street_ribbon_cw(s_verts, s_norms, s_uvs, s_cols, s_idx, pts3, half_w, sidewalk_w, class_norm)

	# --- Surface 3: Merged Parks, Grass & Plazas ArrayMesh buffers ---
	var p_verts := PackedVector3Array()
	var p_norms := PackedVector3Array()
	var p_cols := PackedColorArray()
	var p_idx := PackedInt32Array()

	var parks: Array = tile["parks"]
	for pk in parks:
		var kind: int = int(pk["kind"])
		var raw_ring: PackedVector2Array = pk["ring"]
		var ring := _clean_and_orient_ring(raw_ring)
		if ring.size() < 3:
			continue
		var p_col := Color(0.18, 0.36, 0.14) # Lush NYC park turf
		var y_off := 0.06
		if kind == 1:
			p_col = Color(0.05, 0.16, 0.22) # Central Park pond / reservoir
			y_off = 0.03
		elif kind == 2:
			p_col = Color(0.46, 0.45, 0.42) # Bluestone urban plaza
			y_off = 0.07
		_append_flat_polygon_cw(p_verts, p_norms, p_cols, p_idx, ring, y_off, p_col)

	# --- Instanced Trees transforms & tints ---
	var tree_transforms: Array[Transform3D] = []
	var tree_colors := PackedColorArray()
	var raw_trees: Array = tile["trees"]
	# Cap per-tile trees cleanly on mobile while staying lush on PC
	var max_trees := 320 if is_mobile else 850
	var tree_step := maxi(1, int(ceil(float(raw_trees.size()) / float(max_trees))))
	for i in range(0, raw_trees.size(), tree_step):
		var tr: Dictionary = raw_trees[i]
		var wx: float = tr["x"]
		var wz: float = tr["z"]
		if _is_excluded_by_landmark(wx, wz):
			continue
		var gy := get_ground_height(wx, wz)
		if gy < 0.5:
			continue
		var rad := clampf(float(tr["radius_m"]), 2.2, 6.2)
		var species: int = int(tr["species"])
		var h_seed := SpatialFormat.hash_int_to_float(i * 19937 + tx * 911 + tz * 3571)
		var scale_xz := rad * 0.48
		var scale_y := rad * (0.44 + h_seed * 0.24)
		var yaw := h_seed * TAU
		var basis := Basis(Vector3.UP, yaw).scaled(Vector3(scale_xz, scale_y, scale_xz))
		tree_transforms.append(Transform3D(basis, Vector3(wx, gy - 0.1, wz)))

		# Natural summer/golden-hour Central Park & street-tree canopy color variation
		var tint: Color
		match species % 6:
			0: tint = Color(0.84, 0.96, 0.78)
			1: tint = Color(0.74, 0.90, 0.70)
			2: tint = Color(0.92, 0.98, 0.74)
			3: tint = Color(0.68, 0.86, 0.66)
			4: tint = Color(0.98, 0.92, 0.68)
			_: tint = Color(0.80, 0.94, 0.76)
		tree_colors.append(tint)

	return {
		"key": key,
		"tx": tx,
		"tz": tz,
		"empty": false,
		"b_verts": b_verts,
		"b_norms": b_norms,
		"b_uvs": b_uvs,
		"b_uv2s": b_uv2s,
		"b_cols": b_cols,
		"b_idx": b_idx,
		"s_verts": s_verts,
		"s_norms": s_norms,
		"s_uvs": s_uvs,
		"s_cols": s_cols,
		"s_idx": s_idx,
		"p_verts": p_verts,
		"p_norms": p_norms,
		"p_cols": p_cols,
		"p_idx": p_idx,
		"colliders": colliders,
		"streets": enriched_streets,
		"tree_transforms": tree_transforms,
		"tree_colors": tree_colors,
	}


func _commit_tile_payload_main_thread(payload: Dictionary) -> void:
	var key: String = payload["key"]
	if bool(payload.get("empty", false)):
		return

	var tx: int = int(payload["tx"])
	var tz: int = int(payload["tz"])
	var tile_node := Node3D.new()
	tile_node.name = "Tile_%s" % key
	_tiles_root.add_child(tile_node)

	# 1. Merged Buildings MeshInstance3D (1 surface, 1 draw call per 512m tile!)
	var b_idx: PackedInt32Array = payload["b_idx"]
	if not b_idx.is_empty():
		var b_arr := []
		b_arr.resize(Mesh.ARRAY_MAX)
		b_arr[Mesh.ARRAY_VERTEX] = payload["b_verts"]
		b_arr[Mesh.ARRAY_NORMAL] = payload["b_norms"]
		b_arr[Mesh.ARRAY_TEX_UV] = payload["b_uvs"]
		b_arr[Mesh.ARRAY_TEX_UV2] = payload["b_uv2s"]
		b_arr[Mesh.ARRAY_COLOR] = payload["b_cols"]
		b_arr[Mesh.ARRAY_INDEX] = b_idx

		var b_mesh := ArrayMesh.new()
		b_mesh.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, b_arr)
		b_mesh.surface_set_material(0, building_material)

		var b_mi := MeshInstance3D.new()
		b_mi.name = "Buildings"
		b_mi.mesh = b_mesh
		b_mi.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_ON
		tile_node.add_child(b_mi)

	# 2. Merged Streets & Sidewalks MeshInstance3D (1 surface, 1 draw call!)
	var s_idx: PackedInt32Array = payload["s_idx"]
	if not s_idx.is_empty():
		var s_arr := []
		s_arr.resize(Mesh.ARRAY_MAX)
		s_arr[Mesh.ARRAY_VERTEX] = payload["s_verts"]
		s_arr[Mesh.ARRAY_NORMAL] = payload["s_norms"]
		s_arr[Mesh.ARRAY_TEX_UV] = payload["s_uvs"]
		s_arr[Mesh.ARRAY_COLOR] = payload["s_cols"]
		s_arr[Mesh.ARRAY_INDEX] = s_idx

		var s_mesh := ArrayMesh.new()
		s_mesh.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, s_arr)
		s_mesh.surface_set_material(0, road_material)

		var s_mi := MeshInstance3D.new()
		s_mi.name = "Streets"
		s_mi.mesh = s_mesh
		s_mi.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
		tile_node.add_child(s_mi)

	# 3. Merged Parks & Plazas MeshInstance3D (1 surface, 1 draw call!)
	var p_idx: PackedInt32Array = payload["p_idx"]
	if not p_idx.is_empty():
		var p_arr := []
		p_arr.resize(Mesh.ARRAY_MAX)
		p_arr[Mesh.ARRAY_VERTEX] = payload["p_verts"]
		p_arr[Mesh.ARRAY_NORMAL] = payload["p_norms"]
		p_arr[Mesh.ARRAY_COLOR] = payload["p_cols"]
		p_arr[Mesh.ARRAY_INDEX] = p_idx

		var p_mesh := ArrayMesh.new()
		p_mesh.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, p_arr)
		p_mesh.surface_set_material(0, park_material)

		var p_mi := MeshInstance3D.new()
		p_mi.name = "Parks"
		p_mi.mesh = p_mesh
		p_mi.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
		tile_node.add_child(p_mi)

	# 4. Instanced Tile Urban Trees MultiMeshInstance3D (1 batched draw call!)
	var tree_xforms: Array = payload["tree_transforms"]
	var tree_cols: PackedColorArray = payload["tree_colors"]
	if not tree_xforms.is_empty() and _tree_mesh != null:
		var mm := MultiMesh.new()
		mm.transform_format = MultiMesh.TRANSFORM_3D
		mm.use_colors = true
		mm.mesh = _tree_mesh
		mm.instance_count = tree_xforms.size()
		for i in tree_xforms.size():
			mm.set_instance_transform(i, tree_xforms[i])
			mm.set_instance_color(i, tree_cols[i])
		var t_mmi := MultiMeshInstance3D.new()
		t_mmi.name = "Trees"
		t_mmi.multimesh = mm
		t_mmi.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
		t_mmi.visibility_range_end = 420.0
		t_mmi.visibility_range_end_margin = 50.0
		tile_node.add_child(t_mmi)

	# Index building colliders into 64m spatial hash
	var colliders: Array = payload["colliders"]
	for c in colliders:
		_insert_collider_in_grid(c)

	var ts := SpatialFormat.TILE_SIZE
	var min_x := float(tx) * ts
	var min_z := float(tz) * ts
	_loaded_tiles[key] = {
		"key": key,
		"tx": tx,
		"tz": tz,
		"min_x": min_x,
		"max_x": min_x + ts,
		"min_z": min_z,
		"max_z": min_z + ts,
		"node": tile_node,
		"colliders": colliders,
		"streets": payload["streets"],
		"tree_transforms": tree_xforms,
	}
	_tile_revision += 1


func _unload_tile(key: String) -> void:
	if not _loaded_tiles.has(key):
		return
	var entry: Dictionary = _loaded_tiles[key]
	_loaded_tiles.erase(key)

	for c in entry["colliders"]:
		_remove_collider_from_grid(c)

	var node: Node3D = entry["node"]
	if is_instance_valid(node):
		node.queue_free()
	_tile_revision += 1


# ==============================================================================
# Procedural Geometry Helpers (Strict Godot 4 CW Front-Face Winding!)
# ==============================================================================

func _append_extruded_ring_cw(
	verts: PackedVector3Array,
	norms: PackedVector3Array,
	uvs: PackedVector2Array,
	uv2s: PackedVector2Array,
	cols: PackedColorArray,
	indices: PackedInt32Array,
	ring: PackedVector2Array,
	y_bot: float,
	y_top: float,
	ground_y: float,
	col: Color,
	uv2: Vector2,
	add_roof: bool
) -> void:
	var n := ring.size()
	var v_bot := y_bot - ground_y
	var v_top := y_top - ground_y

	# Extruded vertical facade walls
	for i in n:
		var p0 := ring[i]
		var p1 := ring[(i + 1) % n]
		var edge := p1 - p0
		var edge_len := edge.length()
		if edge_len < 0.08:
			continue
		var out_n := Vector3(edge.y, 0.0, -edge.x) / edge_len

		var base := verts.size()
		verts.append(Vector3(p0.x, y_bot, p0.y))
		verts.append(Vector3(p1.x, y_bot, p1.y))
		verts.append(Vector3(p1.x, y_top, p1.y))
		verts.append(Vector3(p0.x, y_top, p0.y))

		for _k in 4:
			norms.append(out_n)
			uv2s.append(uv2)
			cols.append(col)

		uvs.append(Vector2(0.0, v_bot))
		uvs.append(Vector2(edge_len, v_bot))
		uvs.append(Vector2(edge_len, v_top))
		uvs.append(Vector2(0.0, v_top))

		# Godot CW outward wall triangles
		indices.append(base)
		indices.append(base + 1)
		indices.append(base + 2)
		indices.append(base)
		indices.append(base + 2)
		indices.append(base + 3)

	if not add_roof:
		return

	# Triangulated flat rooftop cap facing +Y (shader detects NORMAL.y > 0.7 -> gravel/tar/puddles)
	var tri_indices := _triangulate_ring_2d(ring)
	if tri_indices.is_empty():
		return

	var roof_base := verts.size()
	for p in ring:
		verts.append(Vector3(p.x, y_top, p.y))
		norms.append(Vector3.UP)
		uvs.append(Vector2(p.x * 0.1, p.y * 0.1))
		uv2s.append(uv2)
		cols.append(col)

	for ti in range(0, tri_indices.size(), 3):
		var i0 := tri_indices[ti]
		var i1 := tri_indices[ti + 1]
		var i2 := tri_indices[ti + 2]
		var a := ring[i0]
		var b := ring[i1]
		var c := ring[i2]
		# Ensure Godot CW facing +Y: 2D cross (b - a) x (c - a) > 0
		var cross2d := (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
		if cross2d >= 0.0:
			indices.append(roof_base + i0)
			indices.append(roof_base + i1)
			indices.append(roof_base + i2)
		else:
			indices.append(roof_base + i0)
			indices.append(roof_base + i2)
			indices.append(roof_base + i1)


func _append_street_ribbon_cw(
	verts: PackedVector3Array,
	norms: PackedVector3Array,
	uvs: PackedVector2Array,
	cols: PackedColorArray,
	indices: PackedInt32Array,
	pts3: PackedVector3Array,
	half_w: float,
	sidewalk_w: float,
	class_norm: float
) -> void:
	var n := pts3.size()
	if n < 2:
		return

	var v_dist := 0.0
	var road_col := Color(0.15, class_norm, 1.0, 1.0) # r < 0.45 -> asphalt
	var sw_col := Color(0.85, class_norm, 0.8, 1.0) # r > 0.45 -> concrete sidewalk

	for i in range(n - 1):
		var a := pts3[i]
		var b := pts3[i + 1]
		var seg := Vector2(b.x - a.x, b.z - a.z)
		var seg_len := seg.length()
		if seg_len < 0.2:
			continue
		var dir := seg / seg_len
		# Right perpendicular in XZ: (+dir.y, -dir.x)
		var right := Vector3(-dir.y, 0.0, dir.x)

		# 1. Asphalt roadway ribbon
		var a_l := a - right * half_w
		var a_r := a + right * half_w
		var b_l := b - right * half_w
		var b_r := b + right * half_w
		_push_up_quad_cw(verts, norms, uvs, cols, indices, a_l, a_r, b_r, b_l, Vector2(0.0, v_dist), Vector2(1.0, v_dist), Vector2(1.0, v_dist + seg_len), Vector2(0.0, v_dist + seg_len), road_col)

		# 2. Raised concrete sidewalks flanking both sides of street (+0.11m curb height)
		var curb_h := Vector3(0.0, 0.11, 0.0)
		var a_sw_lo := a - right * (half_w + sidewalk_w) + curb_h
		var a_sw_li := a - right * half_w + curb_h
		var b_sw_lo := b - right * (half_w + sidewalk_w) + curb_h
		var b_sw_li := b - right * half_w + curb_h
		_push_up_quad_cw(verts, norms, uvs, cols, indices, a_sw_lo, a_sw_li, b_sw_li, b_sw_lo, Vector2(1.0, v_dist), Vector2(0.0, v_dist), Vector2(0.0, v_dist + seg_len), Vector2(1.0, v_dist + seg_len), sw_col)

		var a_sw_ri := a + right * half_w + curb_h
		var a_sw_ro := a + right * (half_w + sidewalk_w) + curb_h
		var b_sw_ri := b + right * half_w + curb_h
		var b_sw_ro := b + right * (half_w + sidewalk_w) + curb_h
		_push_up_quad_cw(verts, norms, uvs, cols, indices, a_sw_ri, a_sw_ro, b_sw_ro, b_sw_ri, Vector2(0.0, v_dist), Vector2(1.0, v_dist), Vector2(1.0, v_dist + seg_len), Vector2(0.0, v_dist + seg_len), sw_col)

		v_dist += seg_len


func _push_up_quad_cw(
	verts: PackedVector3Array,
	norms: PackedVector3Array,
	uvs: PackedVector2Array,
	cols: PackedColorArray,
	indices: PackedInt32Array,
	p0: Vector3,
	p1: Vector3,
	p2: Vector3,
	p3: Vector3,
	uv0: Vector2,
	uv1: Vector2,
	uv2: Vector2,
	uv3: Vector2,
	col: Color
) -> void:
	var base := verts.size()
	verts.append(p0)
	verts.append(p1)
	verts.append(p2)
	verts.append(p3)
	for _k in 4:
		norms.append(Vector3.UP)
		cols.append(col)
	uvs.append(uv0)
	uvs.append(uv1)
	uvs.append(uv2)
	uvs.append(uv3)

	# Ensure +Y facing CW winding via (p2 - p0).cross(p1 - p0).y > 0
	var cross_y := (p2.z - p0.z) * (p1.x - p0.x) - (p2.x - p0.x) * (p1.z - p0.z)
	if cross_y >= 0.0:
		indices.append(base)
		indices.append(base + 1)
		indices.append(base + 2)
		indices.append(base)
		indices.append(base + 2)
		indices.append(base + 3)
	else:
		indices.append(base)
		indices.append(base + 2)
		indices.append(base + 1)
		indices.append(base)
		indices.append(base + 3)
		indices.append(base + 2)


func _append_flat_polygon_cw(
	verts: PackedVector3Array,
	norms: PackedVector3Array,
	cols: PackedColorArray,
	indices: PackedInt32Array,
	ring: PackedVector2Array,
	y_offset: float,
	col: Color
) -> void:
	var tri_indices := _triangulate_ring_2d(ring)
	if tri_indices.is_empty():
		return
	var base := verts.size()
	for p in ring:
		var gy := get_ground_height(p.x, p.y)
		verts.append(Vector3(p.x, gy + y_offset, p.y))
		norms.append(Vector3.UP)
		cols.append(col)

	for ti in range(0, tri_indices.size(), 3):
		var i0 := tri_indices[ti]
		var i1 := tri_indices[ti + 1]
		var i2 := tri_indices[ti + 2]
		var a := ring[i0]
		var b := ring[i1]
		var c := ring[i2]
		var cross2d := (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
		if cross2d >= 0.0:
			indices.append(base + i0)
			indices.append(base + i1)
			indices.append(base + i2)
		else:
			indices.append(base + i0)
			indices.append(base + i2)
			indices.append(base + i1)


func _triangulate_ring_2d(ring: PackedVector2Array) -> PackedInt32Array:
	var tris := Geometry2D.triangulate_polygon(ring)
	if not tris.is_empty():
		return tris
	# Convex fan fallback if polygon has tiny self-touching ear
	var fallback := PackedInt32Array()
	for i in range(1, ring.size() - 1):
		fallback.append(0)
		fallback.append(i)
		fallback.append(i + 1)
	return fallback


func _clean_and_orient_ring(raw: PackedVector2Array) -> PackedVector2Array:
	var tmp: Array[Vector2] = []
	for p in raw:
		if tmp.is_empty() or (p - tmp[tmp.size() - 1]).length_squared() > 0.02:
			tmp.append(p)
	while tmp.size() >= 3 and (tmp[tmp.size() - 1] - tmp[0]).length_squared() <= 0.02:
		tmp.pop_back()
	if tmp.size() < 3:
		return PackedVector2Array()
	var out := PackedVector2Array(tmp)
	return _ensure_positive_area_ring(out)


func _ensure_positive_area_ring(ring: PackedVector2Array) -> PackedVector2Array:
	var n := ring.size()
	var area2 := 0.0
	for i in n:
		var a := ring[i]
		var b := ring[(i + 1) % n]
		area2 += a.x * b.y - b.x * a.y
	if area2 >= 0.0:
		return ring
	var rev := PackedVector2Array()
	rev.resize(n)
	for i in n:
		rev[i] = ring[n - 1 - i]
	return rev


func _inset_ring_toward_center(ring: PackedVector2Array, center: Vector2, factor: float) -> PackedVector2Array:
	var out := PackedVector2Array()
	out.resize(ring.size())
	for i in ring.size():
		out[i] = center.lerp(ring[i], factor)
	return out


# ==============================================================================
# Spatial Hash & 2D Geometry Queries
# ==============================================================================

func _world_to_cell(x: float, z: float) -> Vector2i:
	return Vector2i(int(floor(x * INV_CELL_SIZE)), int(floor(z * INV_CELL_SIZE)))


func _insert_collider_in_grid(c: Dictionary) -> void:
	var gx0 := int(floor(float(c["min_x"]) * INV_CELL_SIZE))
	var gx1 := int(floor(float(c["max_x"]) * INV_CELL_SIZE))
	var gz0 := int(floor(float(c["min_z"]) * INV_CELL_SIZE))
	var gz1 := int(floor(float(c["max_z"]) * INV_CELL_SIZE))
	c["gx0"] = gx0
	c["gx1"] = gx1
	c["gz0"] = gz0
	c["gz1"] = gz1
	for gz in range(gz0, gz1 + 1):
		for gx in range(gx0, gx1 + 1):
			var k := Vector2i(gx, gz)
			if not _cell_grid.has(k):
				_cell_grid[k] = []
			(_cell_grid[k] as Array).append(c)


func _remove_collider_from_grid(c: Dictionary) -> void:
	var gx0: int = int(c.get("gx0", 0))
	var gx1: int = int(c.get("gx1", -1))
	var gz0: int = int(c.get("gz0", 0))
	var gz1: int = int(c.get("gz1", -1))
	for gz in range(gz0, gz1 + 1):
		for gx in range(gx0, gx1 + 1):
			var k := Vector2i(gx, gz)
			if not _cell_grid.has(k):
				continue
			var bucket: Array = _cell_grid[k]
			bucket.erase(c)
			if bucket.is_empty():
				_cell_grid.erase(k)


func _point_in_ring(px: float, pz: float, ring: PackedVector2Array) -> bool:
	var n := ring.size()
	var inside := false
	var j := n - 1
	for i in n:
		var xi := ring[i].x
		var zi := ring[i].y
		var xj := ring[j].x
		var zj := ring[j].y
		if ((zi > pz) != (zj > pz)) and (px < (xj - xi) * (pz - zi) / (zj - zi + 1e-12) + xi):
			inside = not inside
		j = i
	return inside


func _find_nearby_tree_anchor(origin: Vector3, fwd_flat: Vector3, max_dist: float) -> Dictionary:
	var best_score := -1e20
	var best_pt := Vector3.ZERO
	var best_dist := max_dist
	var found := false
	var max_d2 := max_dist * max_dist

	for entry in _loaded_tiles.values():
		if origin.x + max_dist < float(entry["min_x"]) or origin.x - max_dist > float(entry["max_x"]):
			continue
		if origin.z + max_dist < float(entry["min_z"]) or origin.z - max_dist > float(entry["max_z"]):
			continue
		var xforms: Array = entry["tree_transforms"]
		for xf in xforms:
			var t_origin: Vector3 = (xf as Transform3D).origin
			var canopy_pt := Vector3(t_origin.x, t_origin.y + 11.5, t_origin.z)
			if canopy_pt.y < origin.y + 3.0:
				continue
			var delta_v := canopy_pt - origin
			var d2 := delta_v.length_squared()
			if d2 < 36.0 or d2 > max_d2:
				continue
			var d := sqrt(d2)
			var dir_h := Vector3(delta_v.x, 0.0, delta_v.z).normalized()
			var dot_f := dir_h.dot(fwd_flat)
			if dot_f < 0.25:
				continue
			var score := dot_f * 45.0 - absf(d - 34.0) * 0.5
			if score > best_score:
				best_score = score
				best_pt = canopy_pt
				best_dist = d
				found = true

	return {
		"found": found,
		"point": best_pt,
		"normal": Vector3.UP,
		"distance": best_dist,
	}
