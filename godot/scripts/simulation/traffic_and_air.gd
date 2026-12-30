class_name TrafficAndAir
extends Node3D
## GPU-Instanced NYC Vehicle Fleet, Skyline Tour Helicopters & Hudson/East River Ferries
## for Super Hero New York v3.0.0 (Native Godot 4.8).
## - 8 Sketchfab NYC Vehicle classes in 8 MultiMeshInstance3D pools (only 8 draw calls for 110-160 cars!)
## - Connected Manhattan one-way & two-way right-hand lane graph with safe bumper-to-bumper spacing,
##   synchronized avenue green-wave traffic signals, terrain slope pitching, and ahead-of-player recycling.
## - 4 circling Manhattan skyline helicopters (220-320m altitude) with spinning MainRotor & TailRotor.
## - 4 Hudson River, East River & NY Harbor ferries gliding on water with buoyant swell & wake trails.

const VEHICLES_DIR := "res://public/assets/vehicles/"
const HELI_GLB_PATH := "res://public/assets/props/nyc_helicopter.glb"
const FERRY_GLB_PATH := "res://public/assets/props/nyc_ferry.glb"

const MAX_VEHICLES := 180
const CLASS_POOL_CAPACITY := 80
const STREET_QUERY_RADIUS := 420.0
const RECYCLE_RADIUS_M := 360.0
const SPAWN_MIN_DIST_M := 55.0
const SPAWN_MAX_DIST_M := 325.0
const REQUERY_MOVE_DIST_SQ := 75.0 * 75.0
const JUNCTION_CELL_M := 10.0

# Exact 1:1 Manhattan tangent-plane projection (Origin = Empire State Building, -Z = North, +X = East)
const ORIGIN_LAT := 40.7484405
const ORIGIN_LON := -73.9856644
const METERS_PER_DEG_LAT := 111048.0
const METERS_PER_DEG_LON := 84340.66 # 111319.49 * cos(40.7484405 deg)
const MANHATTAN_ANGLE_RAD := 29.0 * PI / 180.0
const CP_CENTER_X := 1692.1
const CP_CENTER_Z := -3779.5

const SIGNAL_CYCLE_SEC := 26.0
const SIGNAL_GREEN_SEC := 11.0
const SIGNAL_HALF_CYCLE := 13.0

const HUGE_MANHATTAN_AABB := AABB(Vector3(-14000.0, -200.0, -22000.0), Vector3(28000.0, 1400.0, 36000.0))

# Realistic Manhattan civilian car paint palette (sRGB; applied via MultiMesh instance colors)
const CIVILIAN_PAINTS: Array[Color] = [
	Color(0.95, 0.96, 0.98), # Pearl White
	Color(0.80, 0.83, 0.87), # Metallic Silver
	Color(0.56, 0.59, 0.64), # Titanium Grey
	Color(0.32, 0.35, 0.41), # Graphite Charcoal
	Color(0.18, 0.20, 0.25), # Obsidian Black Metallic
	Color(0.16, 0.18, 0.22), # NYC Black Car
	Color(0.19, 0.31, 0.49), # Deep Manhattan Navy
	Color(0.65, 0.18, 0.19), # Crimson Red
	Color(0.21, 0.38, 0.29), # Forest Green
	Color(0.69, 0.63, 0.53), # Champagne Bronze
	Color(0.30, 0.43, 0.56), # Slate Steel Blue
	Color(0.85, 0.87, 0.91), # Glacier Silver
]

# 8 NYC vehicle class definitions (cumulative spawn weights total 100%)
const VEHICLE_SPECS: Array[Dictionary] = [
	{"id": "taxi", "file": "nyc_crownvic_taxi.glb", "weight": 30, "length": 4.95, "min_spd": 10.5, "max_spd": 15.8, "accel": 4.0, "decel": 7.6, "heavy_only": false, "civilian": false},
	{"id": "nypd", "file": "nyc_charger_nypd.glb", "weight": 10, "length": 5.02, "min_spd": 11.4, "max_spd": 17.4, "accel": 4.5, "decel": 8.2, "heavy_only": false, "civilian": false},
	{"id": "bus", "file": "nyc_mta_bus.glb", "weight": 8, "length": 11.80, "min_spd": 7.5, "max_spd": 11.4, "accel": 2.2, "decel": 5.5, "heavy_only": true, "civilian": false},
	{"id": "ambulance", "file": "nyc_shvan_ambulance.glb", "weight": 5, "length": 5.60, "min_spd": 10.6, "max_spd": 16.2, "accel": 3.7, "decel": 7.2, "heavy_only": false, "civilian": false},
	{"id": "delivery", "file": "nyc_shvan_delivery.glb", "weight": 10, "length": 5.40, "min_spd": 8.8, "max_spd": 13.2, "accel": 3.0, "decel": 6.4, "heavy_only": false, "civilian": false},
	{"id": "sedan", "file": "nyc_civilian_sedan.glb", "weight": 15, "length": 4.65, "min_spd": 10.0, "max_spd": 15.4, "accel": 3.9, "decel": 7.5, "heavy_only": false, "civilian": true},
	{"id": "suv", "file": "nyc_civilian_suv.glb", "weight": 12, "length": 4.85, "min_spd": 9.8, "max_spd": 15.0, "accel": 3.7, "decel": 7.2, "heavy_only": false, "civilian": true},
	{"id": "hatch", "file": "nyc_civilian_hatch.glb", "weight": 10, "length": 4.35, "min_spd": 10.0, "max_spd": 15.2, "accel": 4.0, "decel": 7.6, "heavy_only": false, "civilian": true},
]


class VehiclePool:
	var class_idx: int = 0
	var id: String = ""
	var spec: Dictionary = {}
	var mmi: MultiMeshInstance3D = null
	var mm: MultiMesh = null
	var emissive_mats: Array[StandardMaterial3D] = []
	var frame_count: int = 0


class TrafficLane:
	var id: int = 0
	var x0: float = 0.0
	var z0: float = 0.0
	var x1: float = 0.0
	var z1: float = 0.0
	var dir_x: float = 0.0
	var dir_z: float = -1.0
	var length: float = 10.0
	var mid_x: float = 0.0
	var mid_z: float = 0.0
	var road_class: int = 0
	var width: float = 11.0
	var is_avenue_axis: bool = true
	var signal_phase: float = 0.0
	var outgoing: PackedInt32Array = PackedInt32Array()
	var occupant_indices: PackedInt32Array = PackedInt32Array()


class VehicleAgent:
	var active: bool = false
	var class_idx: int = 0
	var half_len: float = 2.45
	var paint_color: Color = Color.WHITE
	var lane_idx: int = -1
	var dist: float = 0.0
	var speed: float = 11.0
	var cruise_speed: float = 12.5
	var pos_x: float = 0.0
	var pos_y: float = 0.0
	var pos_z: float = 0.0
	var yaw: float = 0.0
	var pitch: float = 0.0
	var roll: float = 0.0
	var terrain_timer: float = 0.0


class SplinePath:
	var closed: bool = true
	var points: PackedVector3Array = PackedVector3Array()
	var cum_len: PackedFloat32Array = PackedFloat32Array()
	var total_length: float = 1.0

	func build_from_waypoints(waypoints: PackedVector3Array, is_closed: bool, samples_per_seg: int = 20) -> void:
		closed = is_closed
		points.clear()
		cum_len.clear()
		var n := waypoints.size()
		if n < 2:
			return
		var seg_count := n if is_closed else (n - 1)
		var total_samples := seg_count * samples_per_seg
		points.resize(total_samples + 1)
		cum_len.resize(total_samples + 1)

		var running := 0.0
		for si in total_samples + 1:
			var u := float(si) / float(total_samples)
			var scaled := u * float(seg_count)
			var seg := mini(seg_count - 1, int(floor(scaled)))
			var t := scaled - float(seg)
			var i0: int
			var i1: int
			var i2: int
			var i3: int
			if is_closed:
				i0 = (seg - 1 + n) % n
				i1 = seg % n
				i2 = (seg + 1) % n
				i3 = (seg + 2) % n
			else:
				i0 = maxi(0, seg - 1)
				i1 = seg
				i2 = mini(n - 1, seg + 1)
				i3 = mini(n - 1, seg + 2)

			var p := _catmull_rom(waypoints[i0], waypoints[i1], waypoints[i2], waypoints[i3], t)
			points[si] = p
			if si > 0:
				running += p.distance_to(points[si - 1])
			cum_len[si] = running
		total_length = maxf(1.0, running)

	func _catmull_rom(p0: Vector3, p1: Vector3, p2: Vector3, p3: Vector3, t: float) -> Vector3:
		var t2 := t * t
		var t3 := t2 * t
		return 0.5 * (
			(2.0 * p1)
			+ (-p0 + p2) * t
			+ (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * t2
			+ (-p0 + 3.0 * p1 - 3.0 * p2 + p3) * t3
		)

	func sample(dist_m: float) -> Dictionary:
		var n := points.size()
		if n < 2:
			return {"pos": Vector3.ZERO, "dir": Vector3.FORWARD}
		var s := fposmod(dist_m, total_length) if closed else clampf(dist_m, 0.0, total_length)
		# Binary search cumulative arc length table
		var lo := 0
		var hi := n - 2
		while lo < hi:
			var mid := (lo + hi) >> 1
			if cum_len[mid + 1] < s:
				lo = mid + 1
			else:
				hi = mid
		var s0 := cum_len[lo]
		var s1 := cum_len[lo + 1]
		var frac := clampf((s - s0) / maxf(0.0001, s1 - s0), 0.0, 1.0)
		var pos := points[lo].lerp(points[lo + 1], frac)
		var dir := (points[lo + 1] - points[lo])
		if dir.length_squared() < 1e-6:
			dir = Vector3.FORWARD
		else:
			dir = dir.normalized()
		return {"pos": pos, "dir": dir}


class HelicopterUnit:
	var root: Node3D = null
	var main_rotor: Node3D = null
	var tail_rotor: Node3D = null
	var spline: SplinePath = null
	var dist: float = 0.0
	var speed: float = 32.0
	var yaw: float = 0.0
	var bank_roll: float = 0.0
	var rotor_phase: float = 0.0


class FerryUnit:
	var root: Node3D = null
	var spline: SplinePath = null
	var dist: float = 0.0
	var dir_sign: float = 1.0
	var speed: float = 8.2
	var yaw: float = 0.0
	var swell_phase: float = 0.0


var _world: Node = null
var _pools: Array[VehiclePool] = []
var _agents: Array[VehicleAgent] = []
var _lanes: Array[TrafficLane] = []
var _ave_lanes: PackedInt32Array = PackedInt32Array()
var _junction_grid: Dictionary = {} # Vector2i -> Array[int]

var _helicopters: Array[HelicopterUnit] = []
var _ferries: Array[FerryUnit] = []

var _ready_flag: bool = false
var _sim_time: float = 0.0
var _last_query_pos: Vector3 = Vector3(1e9, 0.0, 1e9)
var _prev_player_pos: Vector3 = Vector3.ZERO
var _player_fwd_xz: Vector2 = Vector2(0.0, -1.0)
var _requery_cooldown: float = 0.0
var _spawn_cursor: int = 0
var _last_tod: int = -1
var _man_cos: float = cos(MANHATTAN_ANGLE_RAD)
var _man_sin: float = sin(MANHATTAN_ANGLE_RAD)
var _ave_axis_x: float = sin(MANHATTAN_ANGLE_RAD)
var _ave_axis_z: float = -cos(MANHATTAN_ANGLE_RAD)


func initialize_traffic(world: Node) -> void:
	_world = world
	if _ready_flag:
		return

	_init_vehicle_pools()
	_init_vehicle_agents()
	_init_helicopters()
	_init_ferries()
	_ready_flag = true


func update_traffic(player_pos: Vector3, delta: float) -> void:
	if not _ready_flag:
		return

	var dt := clampf(delta, 0.001, 0.08)
	_sim_time += dt

	# Track smooth horizontal player motion direction to bias spawns ahead of the swinging hero
	var move_dx := player_pos.x - _prev_player_pos.x
	var move_dz := player_pos.z - _prev_player_pos.z
	if move_dx * move_dx + move_dz * move_dz > 0.04:
		var m_dir := Vector2(move_dx, move_dz).normalized()
		_player_fwd_xz = _player_fwd_xz.lerp(m_dir, minf(1.0, dt * 3.0)).normalized()
	_prev_player_pos = player_pos

	_update_vehicle_lighting()
	_update_street_vehicles(player_pos, dt)
	_update_helicopters(player_pos, dt)
	_update_ferries(player_pos, dt)


# ---------------------------------------------------------------------------
# 1. Vehicle GLB Pool Setup & Auto-Normalization (8 Draw Calls Total!)
# ---------------------------------------------------------------------------

func _init_vehicle_pools() -> void:
	_pools.clear()
	for ci in VEHICLE_SPECS.size():
		var spec := VEHICLE_SPECS[ci]
		var res_path := VEHICLES_DIR + str(spec["file"])
		var mesh_res := _extract_normalized_vehicle_mesh(res_path, float(spec["length"]), bool(spec["civilian"]))
		if mesh_res == null:
			push_warning("[TrafficAndAir] Failed to load vehicle GLB: %s" % res_path)
			mesh_res = _build_fallback_vehicle_mesh(float(spec["length"]), ci)

		var pool := VehiclePool.new()
		pool.class_idx = ci
		pool.id = str(spec["id"])
		pool.spec = spec

		# Collect emissive StandardMaterial3Ds for dusk/midnight headlight & taillight boosting
		for si in mesh_res.get_surface_count():
			var mat := mesh_res.surface_get_material(si)
			if mat is StandardMaterial3D:
				var smat := mat as StandardMaterial3D
				if smat.emission_enabled or smat.emission_texture != null:
					pool.emissive_mats.append(smat)

		var mm := MultiMesh.new()
		mm.transform_format = MultiMesh.TRANSFORM_3D
		mm.use_colors = bool(spec["civilian"])
		mm.use_custom_data = false
		mm.instance_count = CLASS_POOL_CAPACITY
		mm.visible_instance_count = 0
		mm.mesh = mesh_res

		var mmi := MultiMeshInstance3D.new()
		mmi.name = "NYC_VehiclePool_%s" % pool.id
		mmi.multimesh = mm
		mmi.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
		mmi.custom_aabb = HUGE_MANHATTAN_AABB
		mmi.visible = false
		add_child(mmi)

		pool.mm = mm
		pool.mmi = mmi
		_pools.append(pool)


func _init_vehicle_agents() -> void:
	_agents.clear()
	for i in MAX_VEHICLES:
		var a := VehicleAgent.new()
		var ci := _pick_weighted_vehicle_class(i)
		var spec := VEHICLE_SPECS[ci]
		a.class_idx = ci
		a.half_len = float(spec["length"]) * 0.5
		a.cruise_speed = lerpf(float(spec["min_spd"]), float(spec["max_spd"]), _hash01(i * 211 + 17))
		a.speed = a.cruise_speed
		if bool(spec["civilian"]):
			a.paint_color = CIVILIAN_PAINTS[_hash_u32(i * 409 + 23) % CIVILIAN_PAINTS.size()]
		else:
			a.paint_color = Color.WHITE
		a.terrain_timer = _hash01(i * 89 + 3) * 0.16
		_agents.append(a)


func _pick_weighted_vehicle_class(seed_idx: int) -> int:
	var roll := _hash_u32(seed_idx * 173 + 31) % 100
	var acc := 0
	for ci in VEHICLE_SPECS.size():
		acc += int(VEHICLE_SPECS[ci]["weight"])
		if roll < acc:
			return ci
	return 0


func _extract_normalized_vehicle_mesh(res_path: String, target_length_m: float, enable_civilian_tint: bool) -> ArrayMesh:
	var root := _load_glb_scene(res_path)
	if root == null:
		return null

	var mesh_entries: Array[Dictionary] = []
	_collect_mesh_instances(root, Transform3D.IDENTITY, mesh_entries)
	if mesh_entries.is_empty():
		root.free()
		return null

	# 1. Compute combined bounding box across all child meshes in root space
	var has_bounds := false
	var combined_min := Vector3(1e9, 1e9, 1e9)
	var combined_max := Vector3(-1e9, -1e9, -1e9)

	for item in mesh_entries:
		var mi: MeshInstance3D = item["mi"]
		var xf: Transform3D = item["xform"]
		var m: Mesh = mi.mesh
		for si in m.get_surface_count():
			var arrays := m.surface_get_arrays(si)
			if arrays.is_empty() or not (arrays[Mesh.ARRAY_VERTEX] is PackedVector3Array):
				continue
			var verts: PackedVector3Array = arrays[Mesh.ARRAY_VERTEX]
			for v in verts:
				var p := xf * v
				combined_min = combined_min.min(p)
				combined_max = combined_max.max(p)
				has_bounds = true

	if not has_bounds:
		root.free()
		return null

	var size := combined_max - combined_min
	var rotate_90 := size.x > size.z * 1.15
	var raw_len := size.x if rotate_90 else size.z
	var scale_factor := 1.0
	if raw_len > 0.1 and absf(raw_len - target_length_m) / target_length_m > 0.06:
		scale_factor = target_length_m / raw_len

	var center_x := (combined_min.x + combined_max.x) * 0.5
	var center_z := (combined_min.z + combined_max.z) * 0.5
	var min_y := combined_min.y

	var norm_basis := Basis(Vector3.UP, PI * 0.5) if rotate_90 else Basis.IDENTITY
	norm_basis = norm_basis.scaled(Vector3.ONE * scale_factor)
	var recenter := Vector3(-center_x, -min_y, -center_z)

	# 2. Rebuild a clean multi-surface (usually 1-surface) ArrayMesh with tires dead flush at Y = 0
	var out_mesh := ArrayMesh.new()
	for item in mesh_entries:
		var mi: MeshInstance3D = item["mi"]
		var xf: Transform3D = item["xform"]
		var m: Mesh = mi.mesh
		var total_basis := norm_basis * xf.basis
		var nrm_basis := total_basis.inverse().transposed()

		for si in m.get_surface_count():
			var arrays := m.surface_get_arrays(si)
			if arrays.is_empty() or not (arrays[Mesh.ARRAY_VERTEX] is PackedVector3Array):
				continue
			var src_verts: PackedVector3Array = arrays[Mesh.ARRAY_VERTEX]
			var v_count := src_verts.size()
			if v_count == 0:
				continue

			var dst_verts := PackedVector3Array()
			dst_verts.resize(v_count)
			for vi in v_count:
				dst_verts[vi] = norm_basis * ((xf * src_verts[vi]) + recenter)
			var clean_arrays: Array = []
			clean_arrays.resize(Mesh.ARRAY_MAX)
			clean_arrays[Mesh.ARRAY_VERTEX] = dst_verts
			if arrays[Mesh.ARRAY_NORMAL] is PackedVector3Array:
				var src_nrms: PackedVector3Array = arrays[Mesh.ARRAY_NORMAL]
				var dst_nrms := PackedVector3Array()
				dst_nrms.resize(src_nrms.size())
				for vi in src_nrms.size():
					dst_nrms[vi] = (nrm_basis * src_nrms[vi]).normalized()
				clean_arrays[Mesh.ARRAY_NORMAL] = dst_nrms
			if arrays[Mesh.ARRAY_TANGENT] is PackedFloat32Array:
				clean_arrays[Mesh.ARRAY_TANGENT] = arrays[Mesh.ARRAY_TANGENT]
			if arrays[Mesh.ARRAY_TEX_UV] is PackedVector2Array:
				clean_arrays[Mesh.ARRAY_TEX_UV] = arrays[Mesh.ARRAY_TEX_UV]
			if arrays[Mesh.ARRAY_INDEX] is PackedInt32Array:
				clean_arrays[Mesh.ARRAY_INDEX] = arrays[Mesh.ARRAY_INDEX]

			var surf_idx := out_mesh.get_surface_count()
			out_mesh.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, clean_arrays)

			var src_mat: Material = mi.get_active_material(si)
			if src_mat == null:
				src_mat = m.surface_get_material(si)
			var mat_copy: StandardMaterial3D
			if src_mat is StandardMaterial3D:
				mat_copy = (src_mat as StandardMaterial3D).duplicate() as StandardMaterial3D
			else:
				mat_copy = StandardMaterial3D.new()
				mat_copy.albedo_color = Color(0.75, 0.78, 0.82)
				mat_copy.roughness = 0.28
				mat_copy.metallic = 0.25

			mat_copy.cull_mode = BaseMaterial3D.CULL_BACK
			if enable_civilian_tint:
				mat_copy.vertex_color_use_as_albedo = true
				mat_copy.vertex_color_is_srgb = true
			if mat_copy.emission_texture != null:
				mat_copy.emission_enabled = true
				mat_copy.emission = Color.WHITE
				mat_copy.emission_energy_multiplier = 1.6
			out_mesh.surface_set_material(surf_idx, mat_copy)

	root.free()
	return out_mesh if out_mesh.get_surface_count() > 0 else null


func _build_fallback_vehicle_mesh(length_m: float, class_idx: int) -> ArrayMesh:
	# Beveled aerodynamic fallback hull (never used when GLBs load, preserves clean silhouette)
	var st := SurfaceTool.new()
	st.begin(Mesh.PRIMITIVE_TRIANGLES)
	var hw := 0.96 if class_idx != 2 else 1.28
	var hl := length_m * 0.5
	var h := 1.48 if class_idx != 2 else 2.85
	var bm := BoxMesh.new()
	bm.size = Vector3(hw * 2.0, h, hl * 2.0)
	st.append_from(bm, 0, Transform3D(Basis.IDENTITY, Vector3(0.0, h * 0.5 + 0.15, 0.0)))
	var mesh := st.commit()
	var mat := StandardMaterial3D.new()
	mat.albedo_color = Color(0.95, 0.76, 0.08) if class_idx == 0 else Color(0.65, 0.68, 0.74)
	mat.roughness = 0.28
	mat.metallic = 0.3
	mesh.surface_set_material(0, mat)
	return mesh


# ---------------------------------------------------------------------------
# 2. Manhattan Street Lane Graph & Collision-Free Traffic Simulation
# ---------------------------------------------------------------------------

func _update_street_vehicles(player_pos: Vector3, dt: float) -> void:
	_requery_cooldown -= dt
	var dx_q := player_pos.x - _last_query_pos.x
	var dz_q := player_pos.z - _last_query_pos.z
	var need_refresh := (dx_q * dx_q + dz_q * dz_q > REQUERY_MOVE_DIST_SQ) or (_lanes.is_empty() and _requery_cooldown <= 0.0)
	if need_refresh and _requery_cooldown <= 0.0:
		_refresh_lane_graph(player_pos)
		_last_query_pos = player_pos
		_requery_cooldown = 0.75 if _lanes.is_empty() else 1.25

	if _lanes.is_empty():
		for pool in _pools:
			pool.mm.visible_instance_count = 0
			pool.mmi.visible = false
		return

	var budget := clampi(GameState.get_vehicle_budget(), 0, MAX_VEHICLES)
	var lane_count := _lanes.size()

	# Clear per-lane occupancy lists before simulation pass
	for lane in _lanes:
		lane.occupant_indices.clear()

	# First pass: retire excess/far vehicles, spawn fresh ahead-of-player vehicles, register lane occupancy
	var rec_sq := RECYCLE_RADIUS_M * RECYCLE_RADIUS_M
	for i in MAX_VEHICLES:
		var a := _agents[i]
		if i >= budget:
			a.active = false
			continue
		if not a.active or a.lane_idx < 0 or a.lane_idx >= lane_count:
			_spawn_vehicle_ahead(a, i, player_pos)
		else:
			var dpx := a.pos_x - player_pos.x
			var dpz := a.pos_z - player_pos.z
			if dpx * dpx + dpz * dpz > rec_sq:
				_spawn_vehicle_ahead(a, i, player_pos)
		if a.active and a.lane_idx >= 0 and a.lane_idx < lane_count:
			_lanes[a.lane_idx].occupant_indices.append(i)

	# Reset MultiMesh submission counts
	for pool in _pools:
		pool.frame_count = 0

	# Second pass: IDM safe following spacing + green-wave traffic signals + smooth movement & grounding
	for i in budget:
		var a := _agents[i]
		if not a.active or a.lane_idx < 0 or a.lane_idx >= lane_count:
			continue
		var lane := _lanes[a.lane_idx]
		var spec := VEHICLE_SPECS[a.class_idx]
		var max_accel := float(spec["accel"])
		var max_decel := float(spec["decel"])

		var desired_speed := a.cruise_speed
		if lane.road_class == 0:
			desired_speed *= 0.80 # Calmer speed on crosstown local streets
		elif lane.road_class == 2:
			desired_speed *= 1.25 # Faster on West Side Hwy / FDR Drive

		# 1. Bumper-to-bumper collision spacing against the nearest lead vehicle on the same lane
		var min_gap := 9999.0
		var lead_speed := desired_speed
		for other_idx in lane.occupant_indices:
			if other_idx == i:
				continue
			var other := _agents[other_idx]
			if other.dist > a.dist:
				var gap := (other.dist - a.dist) - (a.half_len + other.half_len)
				if gap < min_gap:
					min_gap = gap
					lead_speed = other.speed

		var safe_gap := 3.4 + a.speed * 0.65
		if min_gap < 2.2:
			desired_speed = 0.0
		elif min_gap < safe_gap:
			var frac := clampf((min_gap - 2.2) / maxf(0.5, safe_gap - 2.2), 0.0, 1.0)
			desired_speed = minf(desired_speed, lead_speed * (0.45 + 0.55 * frac))

		# 2. Synchronized Manhattan avenue green-wave traffic lights near lane stop bar
		var dist_to_end := lane.length - a.dist - a.half_len
		if dist_to_end > 1.0 and dist_to_end < 18.0 and not lane.outgoing.is_empty():
			if not _is_lane_signal_green(lane):
				var stop_frac := clampf((dist_to_end - 2.5) / 14.0, 0.0, 1.0)
				desired_speed = minf(desired_speed, desired_speed * stop_frac * stop_frac)
				if dist_to_end < 3.4:
					desired_speed = 0.0

		# Smooth longitudinal acceleration / braking
		if desired_speed > a.speed:
			a.speed = minf(desired_speed, a.speed + max_accel * dt)
		else:
			a.speed = maxf(desired_speed, a.speed - max_decel * dt)

		a.dist += a.speed * dt

		# Transition seamlessly to connected outgoing lane at intersection
		if a.dist >= lane.length:
			var overflow := a.dist - lane.length
			var next_idx := _pick_outgoing_lane(lane, a, i)
			if next_idx >= 0:
				a.lane_idx = next_idx
				lane = _lanes[next_idx]
				a.dist = minf(overflow, lane.length * 0.45)
			else:
				_spawn_vehicle_ahead(a, i, player_pos)
				if not a.active:
					continue
				lane = _lanes[a.lane_idx]

		# Update world XZ & smooth heading (vehicles face -Z -> yaw = atan2(-dir_x, -dir_z))
		var t_along := clampf(a.dist, 0.0, lane.length)
		a.pos_x = lane.x0 + lane.dir_x * t_along
		a.pos_z = lane.z0 + lane.dir_z * t_along

		var target_yaw := atan2(-lane.dir_x, -lane.dir_z)
		var dyaw := wrapf(target_yaw - a.yaw, -PI, PI)
		var turn_rate := dyaw * minf(1.0, dt * 6.8)
		a.yaw += turn_rate
		var target_roll := clampf(-dyaw * clampf(a.speed / 12.0, 0.0, 1.2) * 0.14, -0.07, 0.07)
		a.roll = lerpf(a.roll, target_roll, minf(1.0, dt * 6.0))

		# Amortized terrain height & road slope pitch (~6 Hz per vehicle)
		a.terrain_timer -= dt
		if a.terrain_timer <= 0.0:
			a.terrain_timer = 0.16
			var h_mid := _sample_ground_y(a.pos_x, a.pos_z)
			var h_front := _sample_ground_y(a.pos_x + lane.dir_x * a.half_len, a.pos_z + lane.dir_z * a.half_len)
			var h_rear := _sample_ground_y(a.pos_x - lane.dir_x * a.half_len, a.pos_z - lane.dir_z * a.half_len)
			var road_y_off := 0.187 if lane.road_class >= 2 else (0.177 if lane.road_class == 1 else 0.164)
			var target_y := h_mid + road_y_off
			if absf(target_y - a.pos_y) > 4.0:
				a.pos_y = target_y
			else:
				a.pos_y = lerpf(a.pos_y, target_y, 0.55)
			var target_pitch := clampf(atan2(h_front - h_rear, maxf(1.0, a.half_len * 2.0)), -0.20, 0.20)
			a.pitch = lerpf(a.pitch, target_pitch, 0.45)

		# Push transform (and paint color for civilian classes) into vehicle MultiMesh pool
		var pool := _pools[a.class_idx]
		var slot := pool.frame_count
		if slot < CLASS_POOL_CAPACITY:
			pool.frame_count = slot + 1
			var basis := Basis(Vector3.UP, a.yaw) * Basis(Vector3.RIGHT, a.pitch) * Basis(Vector3.BACK, a.roll)
			pool.mm.set_instance_transform(slot, Transform3D(basis, Vector3(a.pos_x, a.pos_y, a.pos_z)))
			if bool(spec["civilian"]):
				pool.mm.set_instance_color(slot, a.paint_color)

	# Commit MultiMesh visible counts & hide empty buckets for zero wasted draw calls
	for pool in _pools:
		var cnt := pool.frame_count
		pool.mm.visible_instance_count = cnt
		pool.mmi.visible = cnt > 0


func _refresh_lane_graph(player_pos: Vector3) -> void:
	_lanes.clear()
	_ave_lanes.clear()
	_junction_grid.clear()

	if _world == null or not _world.has_method("get_nearby_streets"):
		return

	var raw_streets: Variant = _world.call("get_nearby_streets", player_pos, STREET_QUERY_RADIUS)
	if not (raw_streets is Array):
		return

	for st in raw_streets:
		if not (st is Dictionary):
			continue
		var d: Dictionary = st
		var traf_dir := int(d.get("traf_dir", d.get("trafDir", 0)))
		var road_class := int(d.get("road_class", d.get("roadClass", 0)))
		# Strictly skip pedestrian paths (3) and bridges (3)
		if traf_dir == 3 or road_class == 3:
			continue

		var width := clampf(float(d.get("width", 11.0)), 6.0, 28.0)
		var lanes_total := clampi(int(d.get("lanes", 2)), 1, 6)
		var pts := _extract_polyline_xz(d)
		if pts.size() < 2:
			continue

		for pi in pts.size() - 1:
			var p0 := pts[pi]
			var p1 := pts[pi + 1]
			var dx := p1.x - p0.x
			var dz := p1.y - p0.y
			var seg_len := sqrt(dx * dx + dz * dz)
			if seg_len < 10.0:
				continue
			var mid_x := (p0.x + p1.x) * 0.5
			var mid_z := (p0.y + p1.y) * 0.5
			if _is_inside_central_park(mid_x, mid_z):
				continue

			var inv_len := 1.0 / seg_len
			var dir_x := dx * inv_len
			var dir_z := dz * inv_len
			var right_x := -dir_z
			var right_z := dir_x

			if traf_dir == 1:
				# One-way WITH geometry (1 or 2 parallel lanes)
				var n_lanes := 2 if (lanes_total >= 3 or width >= 13.0) else 1
				for li in n_lanes:
					var off := (float(li) - float(n_lanes - 1) * 0.5) * 3.25
					_add_lane(p0.x + right_x * off, p0.y + right_z * off, p1.x + right_x * off, p1.y + right_z * off, dir_x, dir_z, seg_len, road_class, width)
			elif traf_dir == 2:
				# One-way AGAINST geometry
				var rev_dx := -dir_x
				var rev_dz := -dir_z
				var rev_rx := -rev_dz
				var rev_rz := rev_dx
				var n_lanes := 2 if (lanes_total >= 3 or width >= 13.0) else 1
				for li in n_lanes:
					var off := (float(li) - float(n_lanes - 1) * 0.5) * 3.25
					_add_lane(p1.x + rev_rx * off, p1.y + rev_rz * off, p0.x + rev_rx * off, p0.y + rev_rz * off, rev_dx, rev_dz, seg_len, road_class, width)
			else:
				# Two-way right-hand driving lanes on opposite sides of street centerline!
				var half_off := clampf(width * 0.24, 1.85, 3.35)
				_add_lane(p0.x + right_x * half_off, p0.y + right_z * half_off, p1.x + right_x * half_off, p1.y + right_z * half_off, dir_x, dir_z, seg_len, road_class, width)
				_add_lane(p1.x - right_x * half_off, p1.y - right_z * half_off, p0.x - right_x * half_off, p0.y - right_z * half_off, -dir_x, -dir_z, seg_len, road_class, width)

			if _lanes.size() >= 2200:
				break
		if _lanes.size() >= 2200:
			break

	# Link lane endpoints to nearby outgoing lanes at intersections (rejecting U-turns)
	for lane in _lanes:
		var cx := int(floor(lane.x1 / JUNCTION_CELL_M))
		var cz := int(floor(lane.z1 / JUNCTION_CELL_M))
		for ox in range(-1, 2):
			for oz in range(-1, 2):
				var key := Vector2i(cx + ox, cz + oz)
				if not _junction_grid.has(key):
					continue
				var bucket: Array = _junction_grid[key]
				for cand_idx in bucket:
					if cand_idx == lane.id:
						continue
					var cand := _lanes[cand_idx]
					var ddx := cand.x0 - lane.x1
					var ddz := cand.z0 - lane.z1
					if ddx * ddx + ddz * ddz > 196.0: # <= 14m across intersection box
						continue
					var dot_dir := lane.dir_x * cand.dir_x + lane.dir_z * cand.dir_z
					if dot_dir < -0.25:
						continue # Never make illegal U-turn across intersection
					if lane.outgoing.size() < 4:
						lane.outgoing.append(cand_idx)

	# Re-bind live vehicles gracefully so streaming rebuilds never cause popping!
	for a in _agents:
		if not a.active:
			continue
		var best_lane := _find_closest_aligned_lane(a.pos_x, a.pos_z, -sin(a.yaw), -cos(a.yaw))
		if best_lane >= 0:
			var l := _lanes[best_lane]
			a.lane_idx = best_lane
			a.dist = clampf((a.pos_x - l.x0) * l.dir_x + (a.pos_z - l.z0) * l.dir_z, 0.5, maxf(0.5, l.length - 0.5))
		else:
			a.active = false


func _add_lane(x0: float, z0: float, x1: float, z1: float, dir_x: float, dir_z: float, seg_len: float, road_class: int, width: float) -> void:
	var lane := TrafficLane.new()
	lane.id = _lanes.size()
	lane.x0 = x0
	lane.z0 = z0
	lane.x1 = x1
	lane.z1 = z1
	lane.dir_x = dir_x
	lane.dir_z = dir_z
	lane.length = seg_len
	lane.mid_x = (x0 + x1) * 0.5
	lane.mid_z = (z0 + z1) * 0.5
	lane.road_class = road_class
	lane.width = width
	var ave_dot := absf(dir_x * _ave_axis_x + dir_z * _ave_axis_z)
	lane.is_avenue_axis = ave_dot >= 0.65
	# Manhattan green-wave progression phase offset along avenue axis
	var grid_v := lane.x1 * _ave_axis_x + lane.z1 * _ave_axis_z
	lane.signal_phase = fposmod(grid_v * 0.018, SIGNAL_CYCLE_SEC)

	_lanes.append(lane)
	if road_class >= 1 or width >= 12.0:
		_ave_lanes.append(lane.id)

	var cell := Vector2i(int(floor(x0 / JUNCTION_CELL_M)), int(floor(z0 / JUNCTION_CELL_M)))
	if not _junction_grid.has(cell):
		_junction_grid[cell] = [lane.id]
	else:
		var bucket: Array = _junction_grid[cell]
		if bucket.size() < 20:
			bucket.append(lane.id)


func _find_closest_aligned_lane(wx: float, wz: float, fwd_x: float, fwd_z: float) -> int:
	var cx := int(floor(wx / JUNCTION_CELL_M))
	var cz := int(floor(wz / JUNCTION_CELL_M))
	var best_idx := -1
	var best_score := 99999.0
	for ox in range(-2, 3):
		for oz in range(-2, 3):
			var key := Vector2i(cx + ox, cz + oz)
			if not _junction_grid.has(key):
				continue
			var bucket: Array = _junction_grid[key]
			for li in bucket:
				var l := _lanes[li]
				var dot_a := fwd_x * l.dir_x + fwd_z * l.dir_z
				if dot_a < 0.35:
					continue
				var dx := wx - l.mid_x
				var dz := wz - l.mid_z
				var d := sqrt(dx * dx + dz * dz) - dot_a * 4.0
				if d < best_score and d < 35.0:
					best_score = d
					best_idx = li
	return best_idx


func _spawn_vehicle_ahead(a: VehicleAgent, agent_idx: int, player_pos: Vector3) -> void:
	var lane_count := _lanes.size()
	if lane_count == 0:
		a.active = false
		return

	var spec := VEHICLE_SPECS[a.class_idx]
	var heavy_only := bool(spec["heavy_only"])
	var use_ave := heavy_only and not _ave_lanes.is_empty()
	var pool_len := _ave_lanes.size() if use_ave else lane_count
	var min_d2 := SPAWN_MIN_DIST_M * SPAWN_MIN_DIST_M
	var max_d2 := SPAWN_MAX_DIST_M * SPAWN_MAX_DIST_M

	var best_lane := -1
	var best_dist := 0.0
	var best_score := -9999.0

	for attempt in 16:
		_spawn_cursor = (_spawn_cursor + 23 + agent_idx) % pool_len
		var li := _ave_lanes[_spawn_cursor] if use_ave else _spawn_cursor
		var l := _lanes[li]
		var dx := l.mid_x - player_pos.x
		var dz := l.mid_z - player_pos.z
		var d2 := dx * dx + dz * dz
		if d2 < min_d2 or d2 > max_d2:
			continue

		var candidate_dist := clampf(_hash01(agent_idx * 97 + _spawn_cursor * 19) * l.length, a.half_len + 1.0, maxf(a.half_len + 1.0, l.length - a.half_len - 1.0))
		if not _is_lane_spot_clear(l, candidate_dist, a.half_len + 4.0):
			continue

		var dist_m := sqrt(d2)
		var ahead_dot := (dx * _player_fwd_xz.x + dz * _player_fwd_xz.y) / maxf(1.0, dist_m)
		var score := ahead_dot * 2.0 + (0.6 if l.road_class == 1 else 0.0) - absf(dist_m - 175.0) * 0.008
		if score > best_score:
			best_score = score
			best_lane = li
			best_dist = candidate_dist

	if best_lane < 0:
		# Fallback: pick any open lane within range
		var li := _ave_lanes[_hash_u32(agent_idx * 53 + _spawn_cursor) % pool_len] if use_ave else (_hash_u32(agent_idx * 53 + _spawn_cursor) % lane_count)
		var l := _lanes[li]
		var d_try := l.length * 0.5
		if not _is_lane_spot_clear(l, d_try, a.half_len + 3.0):
			a.active = false
			return
		best_lane = li
		best_dist = d_try

	var lane := _lanes[best_lane]
	a.lane_idx = best_lane
	a.dist = best_dist
	a.speed = a.cruise_speed * 0.75
	a.pos_x = lane.x0 + lane.dir_x * best_dist
	a.pos_z = lane.z0 + lane.dir_z * best_dist
	var road_y_off := 0.187 if lane.road_class >= 2 else (0.177 if lane.road_class == 1 else 0.164)
	a.pos_y = _sample_ground_y(a.pos_x, a.pos_z) + road_y_off
	a.yaw = atan2(-lane.dir_x, -lane.dir_z)
	a.pitch = 0.0
	a.roll = 0.0
	a.active = true


func _is_lane_spot_clear(lane: TrafficLane, dist_m: float, min_clearance: float) -> bool:
	for other_idx in lane.occupant_indices:
		var other := _agents[other_idx]
		if absf(other.dist - dist_m) < (min_clearance + other.half_len):
			return false
	return true


func _pick_outgoing_lane(lane: TrafficLane, a: VehicleAgent, agent_idx: int) -> int:
	if lane.outgoing.is_empty():
		return -1
	var heavy_only := bool(VEHICLE_SPECS[a.class_idx]["heavy_only"])
	var best_idx := -1
	var best_score := -999.0
	for cand_idx in lane.outgoing:
		var cand := _lanes[cand_idx]
		if heavy_only and cand.width < 10.5 and cand.road_class == 0:
			continue
		var straight_dot := lane.dir_x * cand.dir_x + lane.dir_z * cand.dir_z
		var rng_bias := _hash01(agent_idx * 43 + cand_idx * 19 + int(_sim_time)) * 0.42
		var score := straight_dot * 0.85 + rng_bias
		if score > best_score:
			best_score = score
			best_idx = cand_idx
	if best_idx < 0:
		best_idx = lane.outgoing[0]
	return best_idx


func _is_lane_signal_green(lane: TrafficLane) -> bool:
	var t := fposmod(_sim_time + lane.signal_phase, SIGNAL_CYCLE_SEC)
	if lane.is_avenue_axis:
		return t < SIGNAL_GREEN_SEC
	else:
		return t >= SIGNAL_HALF_CYCLE and t < (SIGNAL_HALF_CYCLE + SIGNAL_GREEN_SEC)


func _update_vehicle_lighting() -> void:
	if GameState.time_of_day == _last_tod:
		return
	_last_tod = GameState.time_of_day
	var emissive_mult := 1.0
	match GameState.time_of_day:
		GameState.TimeOfDay.MIDDAY:
			emissive_mult = 0.55
		GameState.TimeOfDay.MORNING:
			emissive_mult = 0.90
		GameState.TimeOfDay.GOLDEN_HOUR:
			emissive_mult = 1.65
		GameState.TimeOfDay.DUSK:
			emissive_mult = 2.85
		GameState.TimeOfDay.MIDNIGHT:
			emissive_mult = 3.80
	for pool in _pools:
		for mat in pool.emissive_mats:
			mat.emission_energy_multiplier = emissive_mult


# ---------------------------------------------------------------------------
# 3. 4 Circling Manhattan Skyline Helicopters (220-320m Altitude)
# ---------------------------------------------------------------------------

func _init_helicopters() -> void:
	_helicopters.clear()
	var routes: Array[Dictionary] = [
		{
			"name": "HudsonRiverPatrol",
			"speed": 33.5,
			"start_frac": 0.10,
			"pts": [
				Vector3(40.7020, 232.0, -74.0210),
				Vector3(40.7280, 248.0, -74.0170),
				Vector3(40.7550, 260.0, -74.0120),
				Vector3(40.7850, 272.0, -73.9920),
				Vector3(40.7900, 255.0, -73.9980),
				Vector3(40.7560, 242.0, -74.0190),
				Vector3(40.7200, 228.0, -74.0250),
			],
		},
		{
			"name": "EastRiverSkyline",
			"speed": 32.0,
			"start_frac": 0.38,
			"pts": [
				Vector3(40.6990, 242.0, -74.0030),
				Vector3(40.7100, 258.0, -73.9890),
				Vector3(40.7260, 272.0, -73.9690),
				Vector3(40.7540, 286.0, -73.9600),
				Vector3(40.7740, 276.0, -73.9440),
				Vector3(40.7420, 252.0, -73.9610),
				Vector3(40.7100, 245.0, -73.9780),
			],
		},
		{
			"name": "MidtownSkylineOrbit",
			"speed": 29.5,
			"start_frac": 0.65,
			"pts": [
				Vector3(40.7405, 292.0, -73.9960),
				Vector3(40.7585, 310.0, -73.9960),
				Vector3(40.7715, 318.0, -73.9790),
				Vector3(40.7640, 312.0, -73.9645),
				Vector3(40.7455, 298.0, -73.9665),
				Vector3(40.7345, 286.0, -73.9825),
			],
		},
		{
			"name": "CentralParkHarborTour",
			"speed": 31.0,
			"start_frac": 0.85,
			"pts": [
				Vector3(40.7840, 295.0, -73.9640),
				Vector3(40.7780, 282.0, -73.9860),
				Vector3(40.7540, 305.0, -74.0080),
				Vector3(40.7340, 288.0, -73.9940),
				Vector3(40.7430, 275.0, -73.9650),
				Vector3(40.7700, 308.0, -73.9550),
			],
		},
	]

	for ri in routes.size():
		var r := routes[ri]
		var wpts := PackedVector3Array()
		for lat_alt_lon in r["pts"]:
			var v: Vector3 = lat_alt_lon
			var xz := _lat_lon_to_xz(v.x, v.z)
			wpts.append(Vector3(xz.x, v.y, xz.y))

		var spline := SplinePath.new()
		spline.build_from_waypoints(wpts, true, 24)

		var heli_root := Node3D.new()
		heli_root.name = "NYC_Heli_%s" % str(r["name"])
		add_child(heli_root)

		var model := _load_glb_scene(HELI_GLB_PATH)
		if model != null:
			heli_root.add_child(model)
		else:
			heli_root.add_child(_build_fallback_helicopter())

		var unit := HelicopterUnit.new()
		unit.root = heli_root
		unit.spline = spline
		unit.speed = float(r["speed"])
		unit.dist = spline.total_length * float(r["start_frac"])
		unit.rotor_phase = float(ri) * 1.37
		unit.main_rotor = heli_root.find_child("MainRotor", true, false) as Node3D
		unit.tail_rotor = heli_root.find_child("TailRotor", true, false) as Node3D
		var s0 := spline.sample(unit.dist)
		var d0: Vector3 = s0["dir"]
		unit.yaw = atan2(d0.x, d0.z)
		_helicopters.append(unit)


func _update_helicopters(player_pos: Vector3, dt: float) -> void:
	for h in _helicopters:
		h.dist = fposmod(h.dist + h.speed * dt, h.spline.total_length)
		var sample := h.spline.sample(h.dist)
		var pos: Vector3 = sample["pos"]
		var dir: Vector3 = sample["dir"]

		var dx := pos.x - player_pos.x
		var dz := pos.z - player_pos.z
		var is_visible := (dx * dx + dz * dz) < (3800.0 * 3800.0)
		h.root.visible = is_visible
		if not is_visible:
			continue

		# nyc_helicopter.glb faces +Z forward (TailRotor at Z=-5.40, MainRotor at Z=+0.70)
		var target_yaw := atan2(dir.x, dir.z)
		var dyaw := wrapf(target_yaw - h.yaw, -PI, PI)
		h.yaw += dyaw * minf(1.0, dt * 4.5)
		var target_bank := clampf(dyaw * 4.5, -0.34, 0.34)
		h.bank_roll = lerpf(h.bank_roll, target_bank, minf(1.0, dt * 3.5))
		var cruise_pitch := 0.085 # Nose-down forward cruise pitch for +Z forward hull

		var basis := Basis(Vector3.UP, h.yaw) * Basis(Vector3.RIGHT, cruise_pitch) * Basis(Vector3.BACK, h.bank_roll)
		h.root.transform = Transform3D(basis, pos)

		if h.main_rotor != null:
			h.main_rotor.rotate_y(28.0 * dt)
		if h.tail_rotor != null:
			h.tail_rotor.rotate_x(64.0 * dt)


func _build_fallback_helicopter() -> Node3D:
	var n := Node3D.new()
	var body := MeshInstance3D.new()
	var cap := CapsuleMesh.new()
	cap.radius = 1.15
	cap.height = 5.4
	cap.radial_segments = 24
	body.mesh = cap
	body.rotation_degrees = Vector3(90.0, 0.0, 0.0)
	var mat := StandardMaterial3D.new()
	mat.albedo_color = Color(0.10, 0.14, 0.24)
	mat.metallic = 0.45
	mat.roughness = 0.25
	body.material_override = mat
	n.add_child(body)
	return n


# ---------------------------------------------------------------------------
# 4. 4 Hudson River, East River & NY Harbor Ferries
# ---------------------------------------------------------------------------

func _init_ferries() -> void:
	_ferries.clear()
	var routes: Array[Dictionary] = [
		{
			"name": "HudsonRiver_MidtownCommuter",
			"closed": false,
			"speed": 8.4,
			"start_frac": 0.42,
			"dir": 1.0,
			"pts": [
				Vector2(40.7045, -74.0225),
				Vector2(40.7195, -74.0198),
				Vector2(40.7365, -74.0168),
				Vector2(40.7535, -74.0118),
				Vector2(40.7680, -74.0040),
			],
		},
		{
			"name": "HudsonRiver_UptownExpress",
			"closed": false,
			"speed": 7.9,
			"start_frac": 0.65,
			"dir": -1.0,
			"pts": [
				Vector2(40.7490, -74.0155),
				Vector2(40.7660, -74.0068),
				Vector2(40.7850, -73.9945),
				Vector2(40.8060, -73.9805),
				Vector2(40.8240, -73.9685),
			],
		},
		{
			"name": "EastRiver_BridgesLine",
			"closed": false,
			"speed": 7.6,
			"start_frac": 0.30,
			"dir": 1.0,
			"pts": [
				Vector2(40.6992, -74.0040),
				Vector2(40.7048, -73.9975),
				Vector2(40.7082, -73.9895),
				Vector2(40.7088, -73.9790),
				Vector2(40.7138, -73.9718),
				Vector2(40.7250, -73.9685),
				Vector2(40.7370, -73.9675),
				Vector2(40.7478, -73.9642),
				Vector2(40.7555, -73.9592),
			],
		},
		{
			"name": "StatenIsland_HarborLine",
			"closed": true,
			"speed": 8.8,
			"start_frac": 0.22,
			"dir": 1.0,
			"pts": [
				Vector2(40.6995, -74.0205),
				Vector2(40.6945, -74.0325),
				Vector2(40.6860, -74.0365),
				Vector2(40.6775, -74.0335),
				Vector2(40.6825, -74.0298),
				Vector2(40.6920, -74.0265),
			],
		},
	]

	for fi in routes.size():
		var r := routes[fi]
		var wpts := PackedVector3Array()
		for lat_lon in r["pts"]:
			var ll: Vector2 = lat_lon
			var xz := _lat_lon_to_xz(ll.x, ll.y)
			wpts.append(Vector3(xz.x, 0.0, xz.y))

		var spline := SplinePath.new()
		spline.build_from_waypoints(wpts, bool(r["closed"]), 18)

		var ferry_root := Node3D.new()
		ferry_root.name = "NYC_Ferry_%s" % str(r["name"])
		add_child(ferry_root)

		var model := _load_glb_scene(FERRY_GLB_PATH)
		if model != null:
			ferry_root.add_child(model)
		else:
			ferry_root.add_child(_build_fallback_ferry())

		# Subtle trailing harbor foam wake quad just above waterline
		var wake := _build_ferry_wake_mesh()
		ferry_root.add_child(wake)

		var unit := FerryUnit.new()
		unit.root = ferry_root
		unit.spline = spline
		unit.speed = float(r["speed"])
		unit.dir_sign = float(r["dir"])
		unit.dist = spline.total_length * float(r["start_frac"])
		unit.swell_phase = float(fi) * 1.6
		var s0 := spline.sample(unit.dist)
		var d0: Vector3 = s0["dir"] * unit.dir_sign
		unit.yaw = atan2(d0.x, d0.z)
		_ferries.append(unit)


func _update_ferries(player_pos: Vector3, dt: float) -> void:
	for f in _ferries:
		f.dist += f.speed * dt * f.dir_sign
		if f.spline.closed:
			f.dist = fposmod(f.dist, f.spline.total_length)
		else:
			if f.dist >= f.spline.total_length:
				f.dist = f.spline.total_length
				f.dir_sign = -1.0
			elif f.dist <= 0.0:
				f.dist = 0.0
				f.dir_sign = 1.0

		var sample := f.spline.sample(f.dist)
		var pos: Vector3 = sample["pos"]
		var dir: Vector3 = (sample["dir"] as Vector3) * f.dir_sign

		var dx := pos.x - player_pos.x
		var dz := pos.z - player_pos.z
		var is_visible := (dx * dx + dz * dz) < (4200.0 * 4200.0)
		f.root.visible = is_visible
		if not is_visible:
			continue

		var target_yaw := atan2(dir.x, dir.z)
		f.yaw += wrapf(target_yaw - f.yaw, -PI, PI) * minf(1.0, dt * 1.8)

		# Gentle harbor swell heave, pitch & roll at waterline y = 0.0
		var t := _sim_time + f.swell_phase
		var heave := sin(t * 0.95) * 0.16
		var pitch := sin(t * 0.72 + 0.5) * 0.014
		var roll := cos(t * 0.85) * 0.018

		var basis := Basis(Vector3.UP, f.yaw) * Basis(Vector3.RIGHT, pitch) * Basis(Vector3.BACK, roll)
		f.root.transform = Transform3D(basis, Vector3(pos.x, heave, pos.z))


func _build_ferry_wake_mesh() -> MeshInstance3D:
	var mi := MeshInstance3D.new()
	var pm := PlaneMesh.new()
	pm.size = Vector2(18.0, 56.0)
	mi.mesh = pm
	mi.position = Vector3(0.0, 0.12, -46.0) # Trails cleanly behind +Z-facing ferry stern
	mi.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF

	# Procedural V-wake foam gradient texture (64x64)
	var img := Image.create(64, 64, false, Image.FORMAT_RGBA8)
	for y in 64:
		var v := float(y) / 63.0 # 0 = stern, 1 = far wake tail
		var fade_v := sin(minf(1.0, v * 5.0) * PI * 0.5) * pow(1.0 - v, 1.35)
		for x in 64:
			var u := absf(float(x) / 63.0 - 0.5) * 2.0 # 0 = center, 1 = edge
			var v_arm := exp(-pow((u - (0.22 + v * 0.62)) / 0.14, 2.0))
			var prop_wash := exp(-pow(u / 0.24, 2.0)) * (1.0 - v * 0.6)
			var alpha := clampf((v_arm * 0.65 + prop_wash * 0.55) * fade_v * 0.58, 0.0, 0.68)
			img.set_pixel(x, y, Color(0.92, 0.96, 1.0, alpha))
	var tex := ImageTexture.create_from_image(img)
	var mat := StandardMaterial3D.new()
	mat.albedo_texture = tex
	mat.transparency = BaseMaterial3D.TRANSPARENCY_ALPHA
	mat.shading_mode = BaseMaterial3D.SHADING_MODE_UNSHADED
	mat.depth_draw_mode = BaseMaterial3D.DEPTH_DRAW_DISABLED
	mat.cull_mode = BaseMaterial3D.CULL_DISABLED
	mi.material_override = mat
	return mi


func _build_fallback_ferry() -> Node3D:
	var n := Node3D.new()
	var hull := MeshInstance3D.new()
	var bm := BoxMesh.new()
	bm.size = Vector3(13.5, 8.0, 46.0)
	hull.mesh = bm
	hull.position = Vector3(0.0, 4.0, 0.0)
	var mat := StandardMaterial3D.new()
	mat.albedo_color = Color(0.92, 0.34, 0.08) # NYC Safety Orange
	mat.roughness = 0.45
	hull.material_override = mat
	n.add_child(hull)
	return n


# ---------------------------------------------------------------------------
# Shared GLB, Street Parsing & Coordinate Helpers
# ---------------------------------------------------------------------------

func _load_glb_scene(res_path: String) -> Node:
	if ResourceLoader.exists(res_path):
		var res := ResourceLoader.load(res_path)
		if res is PackedScene:
			var inst := (res as PackedScene).instantiate()
			if inst != null:
				return inst
	if FileAccess.file_exists(res_path):
		var bytes := FileAccess.get_file_as_bytes(res_path)
		if not bytes.is_empty():
			var doc := GLTFDocument.new()
			var state := GLTFState.new()
			if doc.append_from_buffer(bytes, "", state) == OK:
				var root := doc.generate_scene(state)
				if root != null:
					return root
		var doc2 := GLTFDocument.new()
		var state2 := GLTFState.new()
		var abs_path := ProjectSettings.globalize_path(res_path)
		if doc2.append_from_file(abs_path, state2) == OK:
			return doc2.generate_scene(state2)
	return null


func _collect_mesh_instances(node: Node, accum_xform: Transform3D, out_list: Array[Dictionary]) -> void:
	var cur := accum_xform
	if node is Node3D:
		cur = accum_xform * (node as Node3D).transform
	if node is MeshInstance3D:
		var mi := node as MeshInstance3D
		if mi.mesh != null and mi.mesh.get_surface_count() > 0:
			out_list.append({"mi": mi, "xform": cur})
	for child in node.get_children():
		_collect_mesh_instances(child, cur, out_list)


func _extract_polyline_xz(street_dict: Dictionary) -> PackedVector2Array:
	var out := PackedVector2Array()
	if street_dict.has("points"):
		var raw_pts: Variant = street_dict["points"]
		if raw_pts is PackedVector2Array:
			return raw_pts
		elif raw_pts is PackedVector3Array:
			var pv3: PackedVector3Array = raw_pts
			out.resize(pv3.size())
			for i in pv3.size():
				out[i] = Vector2(pv3[i].x, pv3[i].z)
			return out
		elif raw_pts is PackedFloat32Array:
			var pf: PackedFloat32Array = raw_pts
			var n := pf.size() >> 1
			out.resize(n)
			for i in n:
				out[i] = Vector2(pf[i * 2], pf[i * 2 + 1])
			return out
		elif raw_pts is Array:
			var arr: Array = raw_pts
			if arr.size() >= 2 and (arr[0] is float or arr[0] is int):
				var n := arr.size() >> 1
				out.resize(n)
				for i in n:
					out[i] = Vector2(float(arr[i * 2]), float(arr[i * 2 + 1]))
				return out
			for item in arr:
				if item is Vector2:
					out.append(item)
				elif item is Vector3:
					out.append(Vector2(item.x, item.z))
			return out
	elif street_dict.has("start") and street_dict.has("end"):
		var s_pt: Variant = street_dict["start"]
		var e_pt: Variant = street_dict["end"]
		if s_pt is Vector3 and e_pt is Vector3:
			out.append(Vector2(s_pt.x, s_pt.z))
			out.append(Vector2(e_pt.x, e_pt.z))
		elif s_pt is Vector2 and e_pt is Vector2:
			out.append(s_pt)
			out.append(e_pt)
	return out


func _lat_lon_to_xz(lat: float, lon: float) -> Vector2:
	var wx := (lon - ORIGIN_LON) * METERS_PER_DEG_LON
	var wz := -(lat - ORIGIN_LAT) * METERS_PER_DEG_LAT
	return Vector2(wx, wz)


func _sample_ground_y(wx: float, wz: float) -> float:
	if _world != null:
		if _world.has_method("get_terrain_height"):
			return float(_world.call("get_terrain_height", wx, wz))
		if _world.has_method("get_ground_height"):
			return float(_world.call("get_ground_height", wx, wz))
	return 10.0


func _is_inside_central_park(wx: float, wz: float) -> bool:
	var rx := wx - CP_CENTER_X
	var rz := wz - CP_CENTER_Z
	var u := rx * _man_cos + rz * _man_sin
	var v := -rx * _man_sin + rz * _man_cos
	return u > -415.5 and u < 421.5 and v > -2055.0 and v < 2050.0


func _hash_u32(n: int) -> int:
	var x := (n * 73856093) ^ 0x27d4eb2d
	x = ((x >> 16) ^ x) * 0x45d9f3b
	x = ((x >> 16) ^ x) & 0x7fffffff
	return x


func _hash01(seed_val: int) -> float:
	return float(_hash_u32(seed_val) & 0xfffff) / 1048576.0
