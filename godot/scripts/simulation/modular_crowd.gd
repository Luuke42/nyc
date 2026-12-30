class_name ModularCrowd
extends Node3D
## GPU-Instanced Deconstructed CC-BY Sketchfab Modular NYC Crowd System (Super Hero New York v3.0.0).
## Loads 41 modular body parts & accessories (13 Heads, 9 Tops, 10 Bottoms, 9 Accessories/Hairstyles)
## into shared MultiMeshInstance3D pools with lockstep GPU 2-bone walk-cycle shaders,
## luminance-preserving wardrobe/hair tinting, automatic head-to-body skin harmonization,
## empty-bucket draw-call culling, and strictly separated directional Manhattan sidewalk lanes.

const MANIFEST_PATH := "res://public/assets/pedestrians/modular/manifest.json"
const MODULAR_DIR := "res://public/assets/pedestrians/modular/"
const SHADER_OPAQUE_PATH := "res://godot/shaders/modular_pedestrian.gdshader"
const SHADER_HAIR_PATH := "res://godot/shaders/modular_pedestrian_hair.gdshader"

const MAX_CITIZENS := 240
const POOL_CAPACITY := 160
const STREET_QUERY_RADIUS := 190.0
const ACTIVE_RADIUS_M := 142.0
const RECYCLE_RADIUS_M := 152.0
const SPAWN_MIN_DIST_M := 12.0
const SPAWN_MAX_DIST_M := 130.0
const SIDEWALK_CURB_EXTRA_M := 1.85
const LANE_HALF_SEPARATION_M := 0.60 # 1.20m separation between opposing sidewalk lanes!
const JUNCTION_CELL_M := 18.0
const REQUERY_MOVE_DIST_SQ := 34.0 * 34.0

# Part roles matching modular_pedestrian.gdshader
const ROLE_HEAD := 0
const ROLE_TOP := 1
const ROLE_BOT := 2
const ROLE_ACC_HAT := 3
const ROLE_ACC_HAIR := 4
const ROLE_ACC_EYEWEAR := 5
const ROLE_ACC_BACKPACK := 6

# Manhattan Central Park interior box (rotated 29 deg) — keeps vehicles/sidewalk offsets clean
const MANHATTAN_ANGLE_RAD := 29.0 * PI / 180.0
const CP_CENTER_X := 1692.1
const CP_CENTER_Z := -3779.5

# Curated Manhattan fashion & natural hair sRGB palettes (converted to linear once at init)
const NYC_TOP_PALETTE: PackedInt32Array = [
	0x1d2330, 0x2c2f36, 0x4a535e, 0x6b2630, 0x364a38, 0x8b6c4c, 0x264463,
	0x9a4636, 0x3d2f45, 0xd4cec4, 0x57483d, 0x214842, 0x707780, 0x1c1e22
]
const NYC_BOTTOM_PALETTE: PackedInt32Array = [
	0x1b2029, 0x25354c, 0x3c526e, 0x181a1f, 0x4e463d,
	0x7a6c5a, 0x3e424a, 0x2f3b35, 0x262e3d, 0x605b54
]
const NYC_ACC_PALETTE: PackedInt32Array = [
	0x1f2228, 0x263850, 0x69262c, 0x3d4e3c, 0x8a6d48, 0x495360, 0x934c33, 0xc8c2b8
]
const NYC_HAIR_PALETTE: PackedInt32Array = [
	0x141212, 0x281c16, 0x472f21, 0x63442e, 0x7c3e26, 0x9e7d50, 0xb99d70, 0x8c8a88
]

const HUGE_MANHATTAN_AABB := AABB(Vector3(-12000.0, -200.0, -20000.0), Vector3(24000.0, 1200.0, 32000.0))


class PartPool:
	var id: String = ""
	var role: int = ROLE_HEAD
	var is_hair: bool = false
	var is_eyewear: bool = false
	var mmi: MultiMeshInstance3D = null
	var mm: MultiMesh = null
	var material: ShaderMaterial = null
	var capacity: int = POOL_CAPACITY
	var frame_count: int = 0


class CitizenRecipe:
	var head_idx: int = 0
	var top_idx: int = 0
	var bot_idx: int = 0
	var head_acc_idx: int = -1
	var head_acc_is_hair: bool = false
	var eyewear_idx: int = -1
	var backpack_idx: int = -1
	# Compact Quest 3S VR indices (reduces active draw calls while keeping visual diversity)
	var q_head_idx: int = 0
	var q_top_idx: int = 0
	var q_bot_idx: int = 0
	var q_head_acc_idx: int = -1
	var q_backpack_idx: int = -1
	# Linear RGB tints (rgb) + blend strength (a)
	var top_tint: Color = Color(1.0, 1.0, 1.0, 0.0)
	var bot_tint: Color = Color(1.0, 1.0, 1.0, 0.0)
	var acc_tint: Color = Color(1.0, 1.0, 1.0, 0.0)
	var hair_tint: Color = Color(1.0, 1.0, 1.0, 0.0)
	var head_hair_tint: Color = Color(1.0, 1.0, 1.0, 0.0)
	# Precomputed head-matched skin tone harmonization: x = warmth shift, y = luma shift
	var top_skin_shift: Vector2 = Vector2.ZERO
	var bot_skin_shift: Vector2 = Vector2.ZERO
	var height_scale: float = 1.0


class SidewalkSegment:
	var x0: float = 0.0
	var z0: float = 0.0
	var x1: float = 0.0
	var z1: float = 0.0
	var dir_x: float = 0.0
	var dir_z: float = 1.0
	var right_x: float = -1.0
	var right_z: float = 0.0
	var length: float = 1.0
	var mid_x: float = 0.0
	var mid_z: float = 0.0
	var base_offset: float = 6.0
	var is_ped_path: bool = false


class WalkerAgent:
	var active: bool = false
	var seg_idx: int = -1
	var dist: float = 0.0
	var dir_sign: float = 1.0 # +1 forward along segment, -1 reverse along segment
	var side_sign: float = 1.0 # +1 right sidewalk, -1 left sidewalk
	var lane_jitter: float = 0.0
	var speed: float = 1.42
	var cur_speed: float = 1.42
	var phase: float = 0.0
	var yaw: float = 0.0
	var pos_x: float = 0.0
	var pos_y: float = 0.0
	var pos_z: float = 0.0
	var terrain_timer: float = 0.0


var _world: Node = null
var _shader_opaque: Shader = null
var _shader_hair: Shader = null

var _head_pools: Array[PartPool] = []
var _top_pools: Array[PartPool] = []
var _bot_pools: Array[PartPool] = []
var _acc_pools: Array[PartPool] = []
var _all_pools: Array[PartPool] = []

var _recipes: Array[CitizenRecipe] = []
var _walkers: Array[WalkerAgent] = []
var _segments: Array[SidewalkSegment] = []
var _junction_grid: Dictionary = {} # Vector2i -> Array[int]

var _ready_flag: bool = false
var _last_query_pos: Vector3 = Vector3(1e9, 0.0, 1e9)
var _requery_cooldown: float = 0.0
var _active_citizens: int = 0
var _active_draw_calls: int = 0
var _last_rain_hunch: float = -1.0
var _spawn_cursor: int = 0
var _man_cos: float = cos(MANHATTAN_ANGLE_RAD)
var _man_sin: float = sin(MANHATTAN_ANGLE_RAD)


func initialize_crowd(world: Node) -> void:
	_world = world
	if _ready_flag:
		return

	_shader_opaque = ResourceLoader.load(SHADER_OPAQUE_PATH) as Shader
	_shader_hair = ResourceLoader.load(SHADER_HAIR_PATH) as Shader
	if _shader_opaque == null or _shader_hair == null:
		push_warning("[ModularCrowd] Failed to load modular pedestrian shaders.")
		return

	var manifest := _load_manifest()
	if manifest.is_empty():
		push_warning("[ModularCrowd] Could not load modular crowd manifest: %s" % MANIFEST_PATH)
		return

	var head_entries: Array[Dictionary] = []
	var top_entries: Array[Dictionary] = []
	var bot_entries: Array[Dictionary] = []
	var acc_entries: Array[Dictionary] = []

	var raw_heads: Variant = manifest.get("heads", [])
	if raw_heads is Array:
		for entry in raw_heads:
			if entry is Dictionary:
				var pool := _build_part_pool(entry, ROLE_HEAD)
				if pool != null:
					_head_pools.append(pool)
					head_entries.append(entry)

	var raw_tops: Variant = manifest.get("tops", [])
	if raw_tops is Array:
		for entry in raw_tops:
			if entry is Dictionary:
				var pool := _build_part_pool(entry, ROLE_TOP)
				if pool != null:
					_top_pools.append(pool)
					top_entries.append(entry)

	var raw_bots: Variant = manifest.get("bottoms", [])
	if raw_bots is Array:
		for entry in raw_bots:
			if entry is Dictionary:
				var pool := _build_part_pool(entry, ROLE_BOT)
				if pool != null:
					_bot_pools.append(pool)
					bot_entries.append(entry)

	var raw_accs: Variant = manifest.get("accessories", [])
	if raw_accs is Array:
		for entry in raw_accs:
			if entry is Dictionary:
				var kind := str(entry.get("accKind", "headwear"))
				var role := ROLE_ACC_HAT
				if kind == "hair":
					role = ROLE_ACC_HAIR
				elif kind == "eyewear":
					role = ROLE_ACC_EYEWEAR
				elif kind == "backpack":
					role = ROLE_ACC_BACKPACK
				var pool := _build_part_pool(entry, role)
				if pool != null:
					_acc_pools.append(pool)
					acc_entries.append(entry)

	if _head_pools.is_empty() or _top_pools.is_empty() or _bot_pools.is_empty():
		push_warning("[ModularCrowd] Insufficient modular parts loaded (heads=%d, tops=%d, bottoms=%d)." % [
			_head_pools.size(), _top_pools.size(), _bot_pools.size()
		])
		return

	_build_citizen_recipes(head_entries, top_entries, bot_entries, acc_entries)
	_walkers.clear()
	for i in MAX_CITIZENS:
		var w := WalkerAgent.new()
		w.speed = 1.24 + _hash01(i * 193 + 7) * 0.48
		w.cur_speed = w.speed
		w.phase = _hash01(i * 311 + 19) * TAU
		w.lane_jitter = (_hash01(i * 467 + 29) - 0.5) * 0.24
		w.terrain_timer = _hash01(i * 73 + 5) * 0.25
		_walkers.append(w)

	_ready_flag = true


func update_crowd(player_pos: Vector3, delta: float) -> void:
	if not _ready_flag:
		return

	var dt := clampf(delta, 0.001, 0.08)
	_update_weather_uniforms()

	# Periodically refresh nearby Manhattan sidewalk segments as hero moves or tiles finish streaming
	_requery_cooldown -= dt
	var dx_q := player_pos.x - _last_query_pos.x
	var dz_q := player_pos.z - _last_query_pos.z
	var need_refresh := (dx_q * dx_q + dz_q * dz_q > REQUERY_MOVE_DIST_SQ) or (_segments.is_empty() and _requery_cooldown <= 0.0)
	if need_refresh and _requery_cooldown <= 0.0:
		_refresh_sidewalk_network(player_pos)
		_last_query_pos = player_pos
		_requery_cooldown = 0.65 if _segments.is_empty() else 0.90

	if _segments.is_empty():
		_hide_all_pools()
		_active_citizens = 0
		_active_draw_calls = 0
		return

	var budget := clampi(GameState.get_crowd_budget(), 0, MAX_CITIZENS)
	var compact_mode := GameState.quality_preset == GameState.QualityPreset.QUEST_MOBILE
	var seg_count := _segments.size()

	# Reset per-frame MultiMesh submission counters
	for pool in _all_pools:
		pool.frame_count = 0

	# Track per-(segment, side, dir) occupancy lightly so walkers in the same lane keep spacing
	var active_count := 0
	var rec_rad_sq := RECYCLE_RADIUS_M * RECYCLE_RADIUS_M

	for i in MAX_CITIZENS:
		var w := _walkers[i]
		if i >= budget:
			w.active = false
			continue

		if not w.active or w.seg_idx < 0 or w.seg_idx >= seg_count:
			_spawn_walker_near(w, i, player_pos)
			if not w.active:
				continue

		# Check recycle distance
		var dpx := w.pos_x - player_pos.x
		var dpz := w.pos_z - player_pos.z
		if dpx * dpx + dpz * dpz > rec_rad_sq:
			_spawn_walker_near(w, i, player_pos)
			if not w.active:
				continue

		# Advance walker along assigned directional sidewalk lane
		var seg := _segments[w.seg_idx]
		var target_spd := w.speed
		if GameState.weather_mode == GameState.WeatherMode.RAIN_STORM:
			target_spd *= 1.14 # New Yorkers walk briskly in rain!
		w.cur_speed = lerpf(w.cur_speed, target_spd, minf(1.0, dt * 4.0))
		w.dist += w.cur_speed * dt * w.dir_sign

		# Handle reaching segment ends via seamless street-corner transitions
		if w.dist >= seg.length or w.dist <= 0.0:
			_transition_walker_at_corner(w, i)
			seg = _segments[w.seg_idx]

		# Compute world XZ strictly on the walker's separated directional lane:
		# Base sidewalk offset + dir_sign * LANE_HALF_SEPARATION_M shifts EVERY walker
		# 0.60m to THEIR OWN RIGHT (1.20m separation between oncoming flows!).
		var along := clampf(w.dist, 0.0, seg.length)
		var lateral := (w.side_sign * seg.base_offset) + (w.dir_sign * LANE_HALF_SEPARATION_M) + w.lane_jitter
		w.pos_x = seg.x0 + seg.dir_x * along + seg.right_x * lateral
		w.pos_z = seg.z0 + seg.dir_z * along + seg.right_z * lateral

		# Smooth yaw alignment along travel direction (glTF modular meshes face +Z!)
		var move_dx := seg.dir_x * w.dir_sign
		var move_dz := seg.dir_z * w.dir_sign
		var target_yaw := atan2(move_dx, move_dz)
		var dyaw := _wrap_angle(target_yaw - w.yaw)
		w.yaw += dyaw * minf(1.0, dt * 9.0)

		# Amortized terrain height lookup (~4 Hz per walker, smooth vertical track)
		w.terrain_timer -= dt
		if w.terrain_timer <= 0.0:
			w.terrain_timer = 0.22
			var ground_y := _sample_ground_y(w.pos_x, w.pos_z)
			var target_y := ground_y + (0.18 if seg.is_ped_path else 0.26)
			if absf(target_y - w.pos_y) > 4.0:
				w.pos_y = target_y
			else:
				w.pos_y = lerpf(w.pos_y, target_y, 0.45)

		# Advance gait phase proportional to stride speed
		var stride_amp := clampf(w.cur_speed / 1.48, 0.0, 1.15)
		w.phase = fmod(w.phase + w.cur_speed * dt * 4.25, TAU)

		# Distance visibility cull (tighter than recycle radius so spawns don't pop)
		var vis_dx := w.pos_x - player_pos.x
		var vis_dz := w.pos_z - player_pos.z
		if vis_dx * vis_dx + vis_dz * vis_dz > ACTIVE_RADIUS_M * ACTIVE_RADIUS_M:
			continue

		# Submit citizen's Head + Top + Bottom + optional Accessories/Hair into MultiMesh pools
		_submit_citizen(i, w, stride_amp, compact_mode)
		active_count += 1

	# Commit MultiMesh visible counts and hide empty buckets for ZERO wasted draw calls!
	var draw_calls := 0
	for pool in _all_pools:
		var cnt := pool.frame_count
		pool.mm.visible_instance_count = cnt
		pool.mmi.visible = cnt > 0
		if cnt > 0:
			draw_calls += 1

	_active_citizens = active_count
	_active_draw_calls = draw_calls


func get_stats() -> Dictionary:
	return {
		"ready": _ready_flag,
		"heads": _head_pools.size(),
		"tops": _top_pools.size(),
		"bottoms": _bot_pools.size(),
		"accessories": _acc_pools.size(),
		"active_citizens": _active_citizens,
		"active_draw_calls": _active_draw_calls,
	}


# ---------------------------------------------------------------------------
# Internal: Citizen Submission to Lockstep MultiMesh Pools
# ---------------------------------------------------------------------------

func _submit_citizen(citizen_idx: int, w: WalkerAgent, stride_amp: float, compact: bool) -> void:
	var r := _recipes[citizen_idx]
	var basis := Basis(Vector3.UP, w.yaw).scaled(Vector3.ONE * r.height_scale)
	var xform := Transform3D(basis, Vector3(w.pos_x, w.pos_y, w.pos_z))

	var h_idx := r.q_head_idx if compact else r.head_idx
	var t_idx := r.q_top_idx if compact else r.top_idx
	var b_idx := r.q_bot_idx if compact else r.bot_idx

	var custom_neutral := Color(w.phase, stride_amp, 0.0, 0.0)
	var custom_top := Color(w.phase, stride_amp, r.top_skin_shift.x, r.top_skin_shift.y)
	var custom_bot := Color(w.phase, stride_amp, r.bot_skin_shift.x, r.bot_skin_shift.y)

	# 1. Head
	if h_idx >= 0 and h_idx < _head_pools.size():
		_push_instance(_head_pools[h_idx], xform, r.head_hair_tint, custom_neutral)

	# 2. Top
	if t_idx >= 0 and t_idx < _top_pools.size():
		_push_instance(_top_pools[t_idx], xform, r.top_tint, custom_top)

	# 3. Bottom
	if b_idx >= 0 and b_idx < _bot_pools.size():
		_push_instance(_bot_pools[b_idx], xform, r.bot_tint, custom_bot)

	# 4. Optional Headwear OR Swappable Hair
	var ha_idx := r.q_head_acc_idx if compact else r.head_acc_idx
	if ha_idx >= 0 and ha_idx < _acc_pools.size():
		var ha_pool := _acc_pools[ha_idx]
		var ha_tint := r.hair_tint if ha_pool.is_hair else r.acc_tint
		_push_instance(ha_pool, xform, ha_tint, custom_neutral)

	# 5. Optional Eyewear (Sunglasses — skipped in compact Quest VR subset to save a draw call)
	if not compact and r.eyewear_idx >= 0 and r.eyewear_idx < _acc_pools.size():
		_push_instance(_acc_pools[r.eyewear_idx], xform, Color(1.0, 1.0, 1.0, 0.0), custom_neutral)

	# 6. Optional Commuter Backpack
	var bp_idx := r.q_backpack_idx if compact else r.backpack_idx
	if bp_idx >= 0 and bp_idx < _acc_pools.size():
		_push_instance(_acc_pools[bp_idx], xform, r.acc_tint, custom_neutral)


func _push_instance(pool: PartPool, xform: Transform3D, tint_col: Color, custom_data: Color) -> void:
	var slot := pool.frame_count
	if slot >= pool.capacity:
		return
	pool.frame_count = slot + 1
	pool.mm.set_instance_transform(slot, xform)
	pool.mm.set_instance_color(slot, tint_col)
	pool.mm.set_instance_custom_data(slot, custom_data)


func _hide_all_pools() -> void:
	for pool in _all_pools:
		pool.frame_count = 0
		pool.mm.visible_instance_count = 0
		pool.mmi.visible = false


# ---------------------------------------------------------------------------
# Internal: Manifest, GLB Loading & Semantic Mask UV2 Migration
# ---------------------------------------------------------------------------

func _load_manifest() -> Dictionary:
	if not FileAccess.file_exists(MANIFEST_PATH):
		return {}
	var f := FileAccess.open(MANIFEST_PATH, FileAccess.READ)
	if f == null:
		return {}
	var text := f.get_as_text()
	f.close()
	var parsed: Variant = JSON.parse_string(text)
	if parsed is Dictionary:
		return parsed
	return {}


func _load_glb_scene(res_path: String) -> Node:
	# 1. Pre-imported Godot resource (instant & works seamlessly inside Quest 3S Android APK!)
	if ResourceLoader.exists(res_path):
		var res := ResourceLoader.load(res_path)
		if res is PackedScene:
			var inst := (res as PackedScene).instantiate()
			if inst != null:
				return inst

	# 2. Runtime GLTFDocument buffer loader (works for unpacked files & Android PCK)
	if FileAccess.file_exists(res_path):
		var bytes := FileAccess.get_file_as_bytes(res_path)
		if not bytes.is_empty():
			var gltf_doc := GLTFDocument.new()
			var gltf_state := GLTFState.new()
			var err := gltf_doc.append_from_buffer(bytes, "", gltf_state)
			if err == OK:
				var scene_root := gltf_doc.generate_scene(gltf_state)
				if scene_root != null:
					return scene_root

		# 3. Direct filesystem fallback
		var gltf_doc2 := GLTFDocument.new()
		var gltf_state2 := GLTFState.new()
		var abs_path := ProjectSettings.globalize_path(res_path)
		var err2 := gltf_doc2.append_from_file(abs_path, gltf_state2)
		if err2 == OK:
			return gltf_doc2.generate_scene(gltf_state2)

	return null


func _find_first_mesh_instance(node: Node, accum_xform: Transform3D) -> Dictionary:
	var cur_xform := accum_xform
	if node is Node3D:
		cur_xform = accum_xform * (node as Node3D).transform
	if node is MeshInstance3D:
		var mi := node as MeshInstance3D
		if mi.mesh != null and mi.mesh.get_surface_count() > 0:
			return {"mi": mi, "xform": cur_xform}
	for child in node.get_children():
		var found := _find_first_mesh_instance(child, cur_xform)
		if not found.is_empty():
			return found
	return {}


func _build_part_pool(entry: Dictionary, role: int) -> PartPool:
	var file_name := str(entry.get("file", ""))
	var part_id := str(entry.get("id", file_name))
	if file_name.is_empty():
		return null

	var res_path := MODULAR_DIR + file_name
	var scene_root := _load_glb_scene(res_path)
	if scene_root == null:
		push_warning("[ModularCrowd] Failed to load modular GLB: %s" % res_path)
		return null

	var found := _find_first_mesh_instance(scene_root, Transform3D.IDENTITY)
	if found.is_empty():
		scene_root.free()
		return null

	var mi: MeshInstance3D = found["mi"]
	var baked_xform: Transform3D = found["xform"]
	var src_mesh: Mesh = mi.mesh
	var arrays := src_mesh.surface_get_arrays(0)
	if arrays.is_empty():
		scene_root.free()
		return null

	# Extract diffuse albedo Texture2D before freeing the GLB scene
	var albedo_tex: Texture2D = null
	var src_mat: Material = mi.get_active_material(0)
	if src_mat == null:
		src_mat = src_mesh.surface_get_material(0)
	if src_mat is BaseMaterial3D:
		albedo_tex = (src_mat as BaseMaterial3D).albedo_texture

	# Bake any non-identity node transform into vertex positions & normals
	var verts: PackedVector3Array = arrays[Mesh.ARRAY_VERTEX]
	var v_count := verts.size()
	if v_count == 0:
		scene_root.free()
		return null

	if not baked_xform.is_equal_approx(Transform3D.IDENTITY):
		var new_verts := PackedVector3Array()
		new_verts.resize(v_count)
		for vi in v_count:
			new_verts[vi] = baked_xform * verts[vi]
		arrays[Mesh.ARRAY_VERTEX] = new_verts
		if arrays[Mesh.ARRAY_NORMAL] is PackedVector3Array:
			var nrms: PackedVector3Array = arrays[Mesh.ARRAY_NORMAL]
			var nrm_basis := baked_xform.basis.inverse().transposed()
			var new_nrms := PackedVector3Array()
			new_nrms.resize(nrms.size())
			for vi in nrms.size():
				new_nrms[vi] = (nrm_basis * nrms[vi]).normalized()
			arrays[Mesh.ARRAY_NORMAL] = new_nrms

	# Migrate GLB COLOR_0 semantic mask (r=cloth, g=skin, b=hair) -> UV2
	# and replace ARRAY_COLOR with pure WHITE so MultiMesh.set_instance_color arrives uncorrupted!
	var uv2 := PackedVector2Array()
	uv2.resize(v_count)
	var has_src_col: bool = (arrays[Mesh.ARRAY_COLOR] is PackedColorArray) and (arrays[Mesh.ARRAY_COLOR] as PackedColorArray).size() == v_count
	if has_src_col:
		var src_cols: PackedColorArray = arrays[Mesh.ARRAY_COLOR]
		for vi in v_count:
			var c := src_cols[vi]
			if role == ROLE_HEAD or role == ROLE_ACC_HAIR:
				uv2[vi] = Vector2(c.r, c.b)
			elif role == ROLE_TOP or role == ROLE_BOT:
				uv2[vi] = Vector2(c.r, c.g)
			elif role == ROLE_ACC_HAT or role == ROLE_ACC_BACKPACK:
				uv2[vi] = Vector2(c.r, 0.0)
			else:
				uv2[vi] = Vector2.ZERO
	else:
		var default_mask := Vector2(1.0, 0.0)
		if role == ROLE_HEAD:
			default_mask = Vector2(0.0, 0.0)
		elif role == ROLE_ACC_HAIR:
			default_mask = Vector2(0.0, 1.0)
		elif role == ROLE_ACC_EYEWEAR:
			default_mask = Vector2.ZERO
		for vi in v_count:
			uv2[vi] = default_mask

	var white_cols := PackedColorArray()
	white_cols.resize(v_count)
	white_cols.fill(Color(1.0, 1.0, 1.0, 1.0))

	# Build a clean ArrayMesh surface array (strips any glTF custom/skin arrays that require special format flags)
	var clean_arrays: Array = []
	clean_arrays.resize(Mesh.ARRAY_MAX)
	clean_arrays[Mesh.ARRAY_VERTEX] = arrays[Mesh.ARRAY_VERTEX]
	if arrays[Mesh.ARRAY_NORMAL] is PackedVector3Array:
		clean_arrays[Mesh.ARRAY_NORMAL] = arrays[Mesh.ARRAY_NORMAL]
	if arrays[Mesh.ARRAY_TANGENT] is PackedFloat32Array:
		clean_arrays[Mesh.ARRAY_TANGENT] = arrays[Mesh.ARRAY_TANGENT]
	if arrays[Mesh.ARRAY_TEX_UV] is PackedVector2Array:
		clean_arrays[Mesh.ARRAY_TEX_UV] = arrays[Mesh.ARRAY_TEX_UV]
	clean_arrays[Mesh.ARRAY_TEX_UV2] = uv2
	clean_arrays[Mesh.ARRAY_COLOR] = white_cols
	if arrays[Mesh.ARRAY_INDEX] is PackedInt32Array:
		clean_arrays[Mesh.ARRAY_INDEX] = arrays[Mesh.ARRAY_INDEX]

	var clean_mesh := ArrayMesh.new()
	clean_mesh.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, clean_arrays)
	scene_root.free()

	var is_hair := (role == ROLE_ACC_HAIR)
	var is_eyewear := (role == ROLE_ACC_EYEWEAR) or (part_id == "sunglasses")

	var smat := ShaderMaterial.new()
	smat.shader = _shader_hair if is_hair else _shader_opaque
	if albedo_tex != null:
		smat.set_shader_parameter("albedo_tex", albedo_tex)
	smat.set_shader_parameter("part_role", role)

	if is_eyewear:
		smat.set_shader_parameter("base_tint", Color(0.07, 0.08, 0.10))
		smat.set_shader_parameter("roughness_val", 0.14)
		smat.set_shader_parameter("metallic_val", 0.35)
	elif is_hair:
		smat.set_shader_parameter("base_tint", Color(1.0, 1.0, 1.0))
		smat.set_shader_parameter("roughness_val", 0.56)
		smat.set_shader_parameter("metallic_val", 0.04)
	else:
		smat.set_shader_parameter("base_tint", Color(1.0, 1.0, 1.0))
		smat.set_shader_parameter("roughness_val", 0.84)
		smat.set_shader_parameter("metallic_val", 0.02)

	clean_mesh.surface_set_material(0, smat)

	var mm := MultiMesh.new()
	mm.transform_format = MultiMesh.TRANSFORM_3D
	mm.use_colors = true
	mm.use_custom_data = true
	mm.instance_count = POOL_CAPACITY
	mm.visible_instance_count = 0
	mm.mesh = clean_mesh

	var mmi := MultiMeshInstance3D.new()
	mmi.name = "ModPart_%d_%s" % [role, part_id]
	mmi.multimesh = mm
	mmi.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	mmi.custom_aabb = HUGE_MANHATTAN_AABB
	mmi.visible = false
	add_child(mmi)

	var pool := PartPool.new()
	pool.id = part_id
	pool.role = role
	pool.is_hair = is_hair
	pool.is_eyewear = is_eyewear
	pool.mmi = mmi
	pool.mm = mm
	pool.material = smat
	pool.capacity = POOL_CAPACITY
	_all_pools.append(pool)
	return pool


# ---------------------------------------------------------------------------
# Internal: Deterministic 240-Citizen Recipe Combinator & Skin Harmonizer
# ---------------------------------------------------------------------------

func _build_citizen_recipes(
	heads: Array[Dictionary],
	tops: Array[Dictionary],
	bottoms: Array[Dictionary],
	accs: Array[Dictionary]
) -> void:
	_recipes.clear()

	var male_tops: Array[int] = []
	var female_tops: Array[int] = []
	for i in tops.size():
		var g := str(tops[i].get("gender", "unisex"))
		if g == "male" or g == "unisex":
			male_tops.append(i)
		if g == "female" or g == "unisex":
			female_tops.append(i)

	var male_bots: Array[int] = []
	var female_bots: Array[int] = []
	for i in bottoms.size():
		var g := str(bottoms[i].get("gender", "unisex"))
		if g == "male" or g == "unisex":
			male_bots.append(i)
		if g == "female" or g == "unisex":
			female_bots.append(i)

	var headwear_accs: Array[int] = []
	var eyewear_accs: Array[int] = []
	var backpack_accs: Array[int] = []
	var female_hair_accs: Array[int] = []
	var male_hair_accs: Array[int] = []
	for i in accs.size():
		var kind := str(accs[i].get("accKind", ""))
		var g := str(accs[i].get("gender", "unisex"))
		if kind == "headwear":
			headwear_accs.append(i)
		elif kind == "eyewear":
			eyewear_accs.append(i)
		elif kind == "backpack":
			backpack_accs.append(i)
		elif kind == "hair":
			if g == "female" or g == "unisex":
				female_hair_accs.append(i)
			if g == "unisex":
				male_hair_accs.append(i)

	var q_head_cap := mini(heads.size(), 8)
	var q_male_tops: Array[int] = []
	var q_female_tops: Array[int] = []
	for idx in male_tops:
		if idx < mini(tops.size(), 7):
			q_male_tops.append(idx)
	for idx in female_tops:
		if idx < mini(tops.size(), 7):
			q_female_tops.append(idx)

	var q_male_bots: Array[int] = []
	var q_female_bots: Array[int] = []
	for idx in male_bots:
		if idx < mini(bottoms.size(), 7):
			q_male_bots.append(idx)
	for idx in female_bots:
		if idx < mini(bottoms.size(), 7):
			q_female_bots.append(idx)

	for i in MAX_CITIZENS:
		var r := CitizenRecipe.new()
		r.head_idx = (i * 5 + _hash_u32(i * 131 + 11)) % heads.size()
		var head := heads[r.head_idx]
		var is_female := str(head.get("gender", "male")) == "female"

		var valid_tops := female_tops if (is_female and not female_tops.is_empty()) else (male_tops if not male_tops.is_empty() else [0])
		var valid_bots := female_bots if (is_female and not female_bots.is_empty()) else (male_bots if not male_bots.is_empty() else [0])

		r.top_idx = valid_tops[_hash_u32(i * 257 + 41) % valid_tops.size()]
		r.bot_idx = valid_bots[_hash_u32(i * 389 + 73) % valid_bots.size()]

		# Compact Quest 3S VR indices (caps active draw calls on Quest Mobile while keeping variety)
		r.q_head_idx = r.head_idx % q_head_cap
		var q_is_female := str(heads[r.q_head_idx].get("gender", "male")) == "female"
		var q_tops := q_female_tops if (q_is_female and not q_female_tops.is_empty()) else (q_male_tops if not q_male_tops.is_empty() else valid_tops)
		var q_bots := q_female_bots if (q_is_female and not q_female_bots.is_empty()) else (q_male_bots if not q_male_bots.is_empty() else valid_bots)
		r.q_top_idx = q_tops[_hash_u32(i * 257 + 41) % q_tops.size()]
		r.q_bot_idx = q_bots[_hash_u32(i * 389 + 73) % q_bots.size()]

		# Optional Headwear OR Swappable Hairstyle
		var can_hat := bool(head.get("canWearHat", true))
		var can_swap_hair := bool(head.get("canSwapHair", true))
		var r_head_acc := _hash01(i * 521 + 97)
		if can_hat and not headwear_accs.is_empty() and r_head_acc < 0.34:
			r.head_acc_idx = headwear_accs[_hash_u32(i * 613 + 13) % headwear_accs.size()]
		elif can_swap_hair and r_head_acc >= 0.34 and r_head_acc < 0.64:
			var hair_pool := female_hair_accs if is_female else male_hair_accs
			if not hair_pool.is_empty():
				r.head_acc_idx = hair_pool[_hash_u32(i * 719 + 29) % hair_pool.size()]
				r.head_acc_is_hair = true

		# Optional Sunglasses (~24%)
		if not eyewear_accs.is_empty() and _hash01(i * 827 + 59) < 0.24:
			r.eyewear_idx = eyewear_accs[_hash_u32(i * 853 + 7) % eyewear_accs.size()]

		# Optional Commuter Backpack (~26%)
		if not backpack_accs.is_empty() and _hash01(i * 941 + 83) < 0.26:
			r.backpack_idx = backpack_accs[_hash_u32(i * 997 + 17) % backpack_accs.size()]

		r.q_head_acc_idx = r.head_acc_idx if (r.head_acc_idx >= 0 and r.head_acc_idx < 3) else -1
		r.q_backpack_idx = r.backpack_idx if (r.backpack_idx >= 0 and r.backpack_idx < 5) else -1

		# Wardrobe & natural hair colors (converted to linear space for accurate PBR lighting!)
		var top_str := 0.0 if _hash01(i * 1069 + 19) < 0.28 else (0.78 + _hash01(i * 1103 + 7) * 0.16)
		r.top_tint = _pick_linear_palette_color(NYC_TOP_PALETTE, i * 1031 + 3, 0.025, 0.05, top_str)

		var bot_str := 0.0 if _hash01(i * 1187 + 23) < 0.32 else (0.74 + _hash01(i * 1217 + 5) * 0.18)
		r.bot_tint = _pick_linear_palette_color(NYC_BOTTOM_PALETTE, i * 1151 + 11, 0.022, 0.045, bot_str)

		var acc_str := 0.0 if _hash01(i * 1301 + 43) < 0.30 else 0.82
		r.acc_tint = _pick_linear_palette_color(NYC_ACC_PALETTE, i * 1277 + 31, 0.025, 0.05, acc_str)

		var hair_str := 0.92 if r.head_acc_is_hair else (0.0 if _hash01(i * 1409 + 71) < 0.45 else 0.65)
		r.hair_tint = _pick_linear_palette_color(NYC_HAIR_PALETTE, i * 1361 + 61, 0.014, 0.04, 0.94)
		r.head_hair_tint = Color(r.hair_tint.r, r.hair_tint.g, r.hair_tint.b, 0.85 if r.head_acc_is_hair else hair_str)

		# Automatic head-to-body skin harmonization shifts for Tops & Bottoms with exposed skin
		var head_skin := _parse_skin_rgb(head)
		var top_entry := tops[r.top_idx]
		var bot_entry := bottoms[r.bot_idx]
		if bool(top_entry.get("hasExposedSkin", true)):
			r.top_skin_shift = _compute_skin_shift(head_skin, _parse_skin_rgb(top_entry))
		if bool(bot_entry.get("hasExposedSkin", false)):
			r.bot_skin_shift = _compute_skin_shift(head_skin, _parse_skin_rgb(bot_entry))

		# Subtle organic NYC height diversity (1.65m .. 1.85m around canonical 1.75m)
		var base_h := 0.965 if is_female else 1.005
		r.height_scale = clampf(base_h + (_hash01(i * 1559 + 3) - 0.5) * 0.09, 0.92, 1.07)

		_recipes.append(r)


func _parse_skin_rgb(entry: Dictionary) -> Vector3:
	var raw: Variant = entry.get("skinRgb", [0.64, 0.42, 0.36])
	if raw is Array and raw.size() >= 3:
		return Vector3(float(raw[0]), float(raw[1]), float(raw[2]))
	return Vector3(0.64, 0.42, 0.36)


func _compute_skin_shift(head_rgb: Vector3, part_rgb: Vector3) -> Vector2:
	var h_luma := maxf(0.08, 0.299 * head_rgb.x + 0.587 * head_rgb.y + 0.114 * head_rgb.z)
	var p_luma := maxf(0.08, 0.299 * part_rgb.x + 0.587 * part_rgb.y + 0.114 * part_rgb.z)
	var luma_ratio := clampf(h_luma / p_luma, 0.45, 1.85)
	var luma_shift := clampf(luma_ratio - 1.0, -0.55, 0.85)
	var h_warm := (head_rgb.x - head_rgb.z) / h_luma
	var p_warm := (part_rgb.x - part_rgb.z) / p_luma
	var warmth_shift := clampf((h_warm - p_warm) * 0.65, -0.35, 0.35)
	return Vector2(warmth_shift, luma_shift)


func _pick_linear_palette_color(palette: PackedInt32Array, seed_val: int, jitter_h: float, jitter_v: float, alpha_str: float) -> Color:
	var hex_val := palette[_hash_u32(seed_val) % palette.size()]
	var c := Color.hex((hex_val << 8) | 0xff)
	var h := fposmod(c.h + (_hash01(seed_val + 19) - 0.5) * jitter_h, 1.0)
	var s := clampf(c.s + (_hash01(seed_val + 37) - 0.5) * 0.08, 0.02, 0.85)
	var v := clampf(c.v + (_hash01(seed_val + 53) - 0.5) * jitter_v, 0.08, 0.88)
	var jittered := Color.from_hsv(h, s, v, 1.0)
	var lin := jittered.srgb_to_linear()
	return Color(lin.r, lin.g, lin.b, alpha_str)


# ---------------------------------------------------------------------------
# Internal: Manhattan Sidewalk Network & Separated Lane Navigation
# ---------------------------------------------------------------------------

func _refresh_sidewalk_network(player_pos: Vector3) -> void:
	_segments.clear()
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
		var road_class := int(d.get("road_class", d.get("roadClass", 0)))
		var traf_dir := int(d.get("traf_dir", d.get("trafDir", 0)))
		# Skip highways (2) & bridges (3) — keep avenues (1), local streets (0), and walkways (traf_dir == 3)
		if road_class == 2 or road_class == 3:
			continue

		var width := maxf(4.0, float(d.get("width", 11.0)))
		var is_ped := (traf_dir == 3)
		var base_off := 0.0 if is_ped else (width * 0.5 + SIDEWALK_CURB_EXTRA_M)
		var pts := _extract_polyline_xz(d)
		if pts.size() < 2:
			continue

		for pi in pts.size() - 1:
			var p0 := pts[pi]
			var p1 := pts[pi + 1]
			var dx := p1.x - p0.x
			var dz := p1.y - p0.y
			var seg_len := sqrt(dx * dx + dz * dz)
			if seg_len < 6.5:
				continue
			var mid_x := (p0.x + p1.x) * 0.5
			var mid_z := (p0.y + p1.y) * 0.5
			if not is_ped and _is_inside_central_park(mid_x, mid_z):
				continue

			var inv_len := 1.0 / seg_len
			var seg := SidewalkSegment.new()
			seg.x0 = p0.x
			seg.z0 = p0.y
			seg.x1 = p1.x
			seg.z1 = p1.y
			seg.dir_x = dx * inv_len
			seg.dir_z = dz * inv_len
			# Right-hand perpendicular in Godot XZ (+X East, -Z North): (-dz, dx)
			seg.right_x = -seg.dir_z
			seg.right_z = seg.dir_x
			seg.length = seg_len
			seg.mid_x = mid_x
			seg.mid_z = mid_z
			seg.base_offset = base_off
			seg.is_ped_path = is_ped

			var idx := _segments.size()
			_segments.append(seg)
			_register_junction(p0.x, p0.y, idx)
			_register_junction(p1.x, p1.y, idx)

	# Re-bind active walkers cleanly to closest segment in rebuilt array if needed
	for w in _walkers:
		if w.active:
			var best_idx := _find_closest_segment(w.pos_x, w.pos_z, 26.0)
			if best_idx >= 0:
				var s := _segments[best_idx]
				var t := clampf((w.pos_x - s.x0) * s.dir_x + (w.pos_z - s.z0) * s.dir_z, 0.5, maxf(0.5, s.length - 0.5))
				w.seg_idx = best_idx
				w.dist = t
			else:
				w.active = false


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


func _register_junction(wx: float, wz: float, seg_idx: int) -> void:
	var cell := Vector2i(int(floor(wx / JUNCTION_CELL_M)), int(floor(wz / JUNCTION_CELL_M)))
	if not _junction_grid.has(cell):
		_junction_grid[cell] = [seg_idx]
	else:
		var bucket: Array = _junction_grid[cell]
		if bucket.size() < 24 and not bucket.has(seg_idx):
			bucket.append(seg_idx)


func _find_closest_segment(wx: float, wz: float, max_dist: float) -> int:
	var cx := int(floor(wx / JUNCTION_CELL_M))
	var cz := int(floor(wz / JUNCTION_CELL_M))
	var best_idx := -1
	var best_d2 := max_dist * max_dist
	for ox in range(-1, 2):
		for oz in range(-1, 2):
			var key := Vector2i(cx + ox, cz + oz)
			if not _junction_grid.has(key):
				continue
			var bucket: Array = _junction_grid[key]
			for s_idx in bucket:
				var s := _segments[s_idx]
				var dx := wx - s.mid_x
				var dz := wz - s.mid_z
				var d2 := dx * dx + dz * dz
				if d2 < best_d2:
					best_d2 = d2
					best_idx = s_idx
	return best_idx


func _spawn_walker_near(w: WalkerAgent, citizen_idx: int, player_pos: Vector3) -> void:
	var seg_count := _segments.size()
	if seg_count == 0:
		w.active = false
		return

	var min_d2 := SPAWN_MIN_DIST_M * SPAWN_MIN_DIST_M
	var max_d2 := SPAWN_MAX_DIST_M * SPAWN_MAX_DIST_M
	var chosen := -1

	for attempt in 14:
		_spawn_cursor = (_spawn_cursor + 17 + citizen_idx) % seg_count
		var s := _segments[_spawn_cursor]
		var dx := s.mid_x - player_pos.x
		var dz := s.mid_z - player_pos.z
		var d2 := dx * dx + dz * dz
		if d2 >= min_d2 and d2 <= max_d2:
			chosen = _spawn_cursor
			break

	if chosen < 0:
		chosen = _hash_u32(citizen_idx * 97 + _spawn_cursor) % seg_count

	var seg := _segments[chosen]
	w.seg_idx = chosen
	w.dir_sign = 1.0 if ((citizen_idx + _spawn_cursor) & 1) == 0 else -1.0
	w.side_sign = 1.0 if (((citizen_idx >> 1) + chosen) & 1) == 0 else -1.0
	w.dist = _hash01(citizen_idx * 277 + _spawn_cursor * 13) * seg.length

	var lateral := (w.side_sign * seg.base_offset) + (w.dir_sign * LANE_HALF_SEPARATION_M) + w.lane_jitter
	w.pos_x = seg.x0 + seg.dir_x * w.dist + seg.right_x * lateral
	w.pos_z = seg.z0 + seg.dir_z * w.dist + seg.right_z * lateral
	w.pos_y = _sample_ground_y(w.pos_x, w.pos_z) + (0.18 if seg.is_ped_path else 0.26)
	w.yaw = atan2(seg.dir_x * w.dir_sign, seg.dir_z * w.dir_sign)
	w.active = true


func _transition_walker_at_corner(w: WalkerAgent, citizen_idx: int) -> void:
	var old_seg := _segments[w.seg_idx]
	var end_x := old_seg.x1 if w.dir_sign > 0.0 else old_seg.x0
	var end_z := old_seg.z1 if w.dir_sign > 0.0 else old_seg.z0
	var cur_dx := old_seg.dir_x * w.dir_sign
	var cur_dz := old_seg.dir_z * w.dir_sign

	var cx := int(floor(end_x / JUNCTION_CELL_M))
	var cz := int(floor(end_z / JUNCTION_CELL_M))
	var best_idx := -1
	var best_dir := 1.0
	var best_score := -999.0

	for ox in range(-1, 2):
		for oz in range(-1, 2):
			var key := Vector2i(cx + ox, cz + oz)
			if not _junction_grid.has(key):
				continue
			var bucket: Array = _junction_grid[key]
			for cand_idx in bucket:
				if cand_idx == w.seg_idx:
					continue
				var c := _segments[cand_idx]
				var d0_sq := (c.x0 - end_x) * (c.x0 - end_x) + (c.z0 - end_z) * (c.z0 - end_z)
				var d1_sq := (c.x1 - end_x) * (c.x1 - end_x) + (c.z1 - end_z) * (c.z1 - end_z)
				var min_sq := minf(d0_sq, d1_sq)
				if min_sq > 225.0: # > 15m from corner
					continue
				var c_dir := 1.0 if d0_sq <= d1_sq else -1.0
				var align := cur_dx * (c.dir_x * c_dir) + cur_dz * (c.dir_z * c_dir)
				if align < -0.55:
					continue # Avoid immediate U-turn
				var noise := _hash01(citizen_idx * 41 + cand_idx * 17 + int(w.phase * 10.0)) * 0.45
				var score := align * 0.65 - sqrt(min_sq) * 0.04 + noise
				if score > best_score:
					best_score = score
					best_idx = cand_idx
					best_dir = c_dir

	if best_idx >= 0:
		var next_seg := _segments[best_idx]
		w.seg_idx = best_idx
		w.dir_sign = best_dir
		w.dist = 0.25 if best_dir > 0.0 else maxf(0.0, next_seg.length - 0.25)
	else:
		# Clean turnaround on dead-end sidewalk (automatically flips to opposite directional lane!)
		w.dir_sign = -w.dir_sign
		w.dist = clampf(w.dist, 0.2, maxf(0.2, old_seg.length - 0.2))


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


func _update_weather_uniforms() -> void:
	var target_hunch := 0.0
	var target_rough := 0.84
	match GameState.weather_mode:
		GameState.WeatherMode.RAIN_STORM:
			target_hunch = 0.85
			target_rough = 0.58
		GameState.WeatherMode.OVERCAST:
			target_hunch = 0.12
			target_rough = 0.80
		_:
			target_hunch = 0.0
			target_rough = 0.84

	if absf(target_hunch - _last_rain_hunch) > 0.01:
		_last_rain_hunch = target_hunch
		for pool in _all_pools:
			pool.material.set_shader_parameter("rain_hunch", target_hunch)
			if not pool.is_hair and not pool.is_eyewear:
				pool.material.set_shader_parameter("roughness_val", target_rough)


func _wrap_angle(ang: float) -> float:
	return wrapf(ang, -PI, PI)


func _hash_u32(n: int) -> int:
	var x := (n * 73856093) ^ 0x27d4eb2d
	x = ((x >> 16) ^ x) * 0x45d9f3b
	x = ((x >> 16) ^ x) & 0x7fffffff
	return x


func _hash01(seed_val: int) -> float:
	return float(_hash_u32(seed_val) & 0xfffff) / 1048576.0
