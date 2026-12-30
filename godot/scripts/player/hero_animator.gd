class_name HeroAnimator
extends Node3D
## Procedural 50-Bone Hero Animator, Suit Manager, Catenary Silk Web Renderer,
## and Sculpted 1st-Person / OpenXR VR Spider-Man Gloved Hands for Super Hero New York v3.0.0.
## Drives Skeleton3D via pure bind-pose-relative procedural pose offsets (never destroys rest pose).

const TARGET_HERO_HEIGHT: float = 1.78
const HIPS_PIVOT_HEIGHT: float = 0.95
const WEB_SEGMENTS: int = 20

const SUIT_PATH_PS5_ADVANCED: String = "res://public/assets/hero/hero_spider_ps5.glb"
const SUIT_PATH_PS5_SYMBIOTE: String = "res://public/assets/hero/hero_spider_symbiote.glb"
const SUIT_PATH_CLASSIC: String = "res://public/assets/hero/hero_spider.glb"

# Core pivot hierarchy:
#   HeroAnimator (at player feet world position, identity rotation)
#     ├── _body_pivot (at y = 0.95 — pivots hero cleanly around center of mass!)
#     │     └── _model_pivot (at y = -0.95, rot_y = PI so GLB +Z faces Godot -Z forward!)
#     │           └── Suit instances (cached per SuitId)
#     ├── _fp_left_glove / _fp_right_glove (sculpted forearms + web-shooters for 1P & VR)
#     └── _web_meshes[0..1] (top_level world-space pearlescent 3D silk ribbons)

var _body_pivot: Node3D
var _model_pivot: Node3D

var _suit_cache: Dictionary = {} # SuitId -> Dictionary
var _active_suit_id: int = -1
var _active_suit: Dictionary = {}
var _is_first_person: bool = false

# Dynamic 3D catenary silk web lines (2 slots: 0 = left/primary, 1 = right/secondary)
var _web_instances: Array[MeshInstance3D] = []
var _web_meshes: Array[ImmediateMesh] = []
var _web_material: StandardMaterial3D

# Detailed sculpted 1st-Person / VR Spider-Man gloved forearms + wrist web-shooters
var _fp_hands_anchor: Node3D
var _fp_left_rig: Dictionary = {}
var _fp_right_rig: Dictionary = {}
var _vr_left_mount: Node3D = null
var _vr_right_mount: Node3D = null
var _fp_glove_mats: Dictionary = {}
var _fp_web_tex: ImageTexture
var _fp_web_normal_tex: ImageTexture

# Smoothed kinematic animation state (zero jitter / zero pop)
var _anim_time: float = 0.0
var _stride_phase: float = 0.0
var _body_quat: Quaternion = Quaternion.IDENTITY
var _hips_offset: Vector3 = Vector3.ZERO
var _spine_pitch: float = 0.0
var _spine_yaw: float = 0.0
var _spine_roll: float = 0.0
var _smooth_yaw: float = 0.0
var _landing_crouch: float = 0.0
var _was_grounded: bool = false
var _initialized_pose: bool = false

# Combat & thwip procedural pulse timers
var _combat_timer: float = 0.0
var _combat_duration: float = 0.28
var _combat_is_web_shot: bool = false
var _combat_side: int = 1
var _thwip_timer_left: float = 0.0
var _thwip_timer_right: float = 0.0

# Cached world hand positions (accurate in 3P, 1P, and VR)
var _cached_left_hand_world: Vector3 = Vector3.ZERO
var _cached_right_hand_world: Vector3 = Vector3.ZERO


func _ready() -> void:
	_body_pivot = Node3D.new()
	_body_pivot.name = "HeroBodyPivot"
	_body_pivot.position = Vector3(0.0, HIPS_PIVOT_HEIGHT, 0.0)
	add_child(_body_pivot)

	_model_pivot = Node3D.new()
	_model_pivot.name = "HeroModelPivot"
	_model_pivot.position = Vector3(0.0, -HIPS_PIVOT_HEIGHT, 0.0)
	_model_pivot.rotation = Vector3(0.0, PI, 0.0)
	_body_pivot.add_child(_model_pivot)

	_init_web_lines()
	_init_fp_gloves()

	if GameState != null and not GameState.suit_changed.is_connected(_on_suit_changed):
		GameState.suit_changed.connect(_on_suit_changed)

	var initial_suit: int = GameState.suit_id if GameState != null else GameState.SuitId.PS5_ADVANCED
	load_suit(initial_suit)


func _on_suit_changed(new_suit: int) -> void:
	load_suit(new_suit)


# =============================================================================
# PUBLIC API
# =============================================================================

func load_suit(suit_id: int) -> void:
	suit_id = clampi(suit_id, GameState.SuitId.PS5_ADVANCED, GameState.SuitId.CLASSIC)
	if _active_suit_id == suit_id and not _active_suit.is_empty():
		_apply_suit_visibility()
		_update_fp_glove_colors(suit_id)
		_update_web_material_for_suit(suit_id)
		return

	# Hide previously active suit instance cleanly (kept cached for instant switching)
	if not _active_suit.is_empty():
		var prev_root: Node3D = _active_suit.get("root") as Node3D
		if prev_root != null:
			prev_root.visible = false

	var entry: Dictionary = {}
	if _suit_cache.has(suit_id):
		entry = _suit_cache[suit_id]
	else:
		entry = _load_and_prepare_suit(suit_id)
		if not entry.is_empty():
			_suit_cache[suit_id] = entry

	_active_suit_id = suit_id
	_active_suit = entry
	_apply_suit_visibility()
	_update_fp_glove_colors(suit_id)
	_update_web_material_for_suit(suit_id)


func set_first_person_mode(is_fp: bool) -> void:
	_is_first_person = is_fp
	_apply_suit_visibility()


func set_vr_hand_mounts(left_mount: Node3D, right_mount: Node3D) -> void:
	_vr_left_mount = left_mount
	_vr_right_mount = right_mount
	_reparent_fp_hands()


func attach_fp_hands_to_camera(cam: Node3D) -> void:
	if cam == null or _fp_hands_anchor == null:
		return
	if _fp_hands_anchor.get_parent() != cam:
		if _fp_hands_anchor.get_parent() != null:
			_fp_hands_anchor.get_parent().remove_child(_fp_hands_anchor)
		cam.add_child(_fp_hands_anchor)
		_fp_hands_anchor.transform = Transform3D.IDENTITY
	_reparent_fp_hands()


func trigger_combat_anim(is_web_shot: bool, side: int = 1) -> void:
	_combat_is_web_shot = is_web_shot
	_combat_side = -1 if side < 0 else 1
	_combat_duration = 0.24 if is_web_shot else 0.30
	_combat_timer = _combat_duration
	if is_web_shot:
		if _combat_side < 0:
			_thwip_timer_left = 0.30
		else:
			_thwip_timer_right = 0.30


func get_hand_world_pos(side: int) -> Vector3:
	var is_left: bool = side < 0
	if _is_first_person:
		var rig: Dictionary = _fp_left_rig if is_left else _fp_right_rig
		var nozzle: Node3D = rig.get("nozzle") as Node3D
		if nozzle != null and nozzle.is_inside_tree():
			return nozzle.global_position

	var skel: Skeleton3D = _active_suit.get("skeleton") as Skeleton3D
	if skel != null and skel.is_inside_tree():
		var hand_key: String = "left_hand" if is_left else "right_hand"
		var hand_idx: int = int(_active_suit.get("bones", {}).get(hand_key, -1))
		if hand_idx >= 0:
			var pose: Transform3D = skel.get_bone_global_pose(hand_idx)
			# Offset slightly along hand toward wrist web-shooter emitter
			var world_p: Vector3 = skel.global_transform * pose.origin
			if is_left:
				_cached_left_hand_world = world_p
			else:
				_cached_right_hand_world = world_p
			return world_p

	return _cached_left_hand_world if is_left else _cached_right_hand_world


func update_web_line(slot: int, active: bool, start_pos: Vector3, end_pos: Vector3, tension: float, age: float) -> void:
	if slot < 0 or slot >= _web_instances.size():
		return
	var inst: MeshInstance3D = _web_instances[slot]
	var imesh: ImmediateMesh = _web_meshes[slot]
	if not active:
		inst.visible = false
		return

	var span: Vector3 = end_pos - start_pos
	var dist: float = span.length()
	if dist < 0.08:
		inst.visible = false
		return

	inst.visible = true
	imesh.clear_surfaces()

	var dir: Vector3 = span / dist
	var ref_up: Vector3 = Vector3.UP if absf(dir.dot(Vector3.UP)) < 0.94 else Vector3.RIGHT
	var side_a: Vector3 = dir.cross(ref_up).normalized()
	var side_b: Vector3 = side_a.cross(dir).normalized()

	# Whip wave right after thwip that snaps razor-taut as tension builds!
	var tautness: float = clampf(tension, 0.0, 1.0)
	var whip_env: float = exp(-maxf(0.0, age) * 10.5) * (1.0 - tautness * 0.65)
	var whip_amp: float = minf(0.55, dist * 0.018) * whip_env
	var sag_amp: float = (1.0 - tautness) * minf(1.85, dist * 0.032)

	# Build a 4-sided 3D pearlescent silk strand tube (crisp from every angle + stereo VR!)
	var base_radius: float = clampf(0.015 + dist * 0.00018, 0.014, 0.032)
	var ring_dirs: Array[Vector3] = [
		side_a,
		side_b,
		-side_a,
		-side_b,
	]

	var centers: Array[Vector3] = []
	var radii: Array[float] = []
	centers.resize(WEB_SEGMENTS + 1)
	radii.resize(WEB_SEGMENTS + 1)

	for i in range(WEB_SEGMENTS + 1):
		var u: float = float(i) / float(WEB_SEGMENTS)
		var pt: Vector3 = start_pos.lerp(end_pos, u)
		var envelope: float = sin(u * PI)

		# Gravity catenary sag when slack
		pt.y -= sag_amp * envelope

		# Damped travelling silk whip wave on launch
		if whip_amp > 0.001:
			var wave_phase: float = u * 11.5 - age * 46.0
			var w1: float = sin(wave_phase) * whip_amp * envelope
			var w2: float = cos(wave_phase * 0.72 + 0.9) * whip_amp * 0.55 * envelope
			pt += side_a * w1 + side_b * w2

		centers[i] = pt
		# Slightly thicker near wrist nozzle & anchor flare, sleek along tensioned mid-strand
		radii[i] = base_radius * (0.88 + 0.35 * u + 0.25 * (1.0 - envelope))

	imesh.surface_begin(Mesh.PRIMITIVE_TRIANGLES)
	for i in range(WEB_SEGMENTS):
		var c0: Vector3 = centers[i]
		var c1: Vector3 = centers[i + 1]
		var r0: float = radii[i]
		var r1: float = radii[i + 1]
		var v0_uv: float = float(i) / float(WEB_SEGMENTS) * dist * 0.5
		var v1_uv: float = float(i + 1) / float(WEB_SEGMENTS) * dist * 0.5

		for s in range(4):
			var s_next: int = (s + 1) % 4
			var n0: Vector3 = ring_dirs[s]
			var n1: Vector3 = ring_dirs[s_next]
			var p00: Vector3 = c0 + n0 * r0
			var p01: Vector3 = c0 + n1 * r0
			var p10: Vector3 = c1 + n0 * r1
			var p11: Vector3 = c1 + n1 * r1

			var face_n: Vector3 = (n0 + n1).normalized()
			imesh.surface_set_normal(face_n)
			imesh.surface_set_uv(Vector2(float(s) * 0.25, v0_uv))
			imesh.surface_add_vertex(p00)
			imesh.surface_set_uv(Vector2(float(s + 1) * 0.25, v0_uv))
			imesh.surface_add_vertex(p01)
			imesh.surface_set_uv(Vector2(float(s + 1) * 0.25, v1_uv))
			imesh.surface_add_vertex(p11)

			imesh.surface_set_normal(face_n)
			imesh.surface_set_uv(Vector2(float(s) * 0.25, v0_uv))
			imesh.surface_add_vertex(p00)
			imesh.surface_set_uv(Vector2(float(s + 1) * 0.25, v1_uv))
			imesh.surface_add_vertex(p11)
			imesh.surface_set_uv(Vector2(float(s) * 0.25, v1_uv))
			imesh.surface_add_vertex(p10)

	imesh.surface_end()


func update_animation(delta: float, state: Dictionary) -> void:
	var dt: float = clampf(delta, 0.0005, 0.05)
	_anim_time += dt

	# Extract typed state fields cleanly (avoid Variant inference issues)
	var vel: Vector3 = state.get("velocity", Vector3.ZERO) as Vector3
	var yaw: float = float(state.get("yaw", 0.0))
	var is_grounded: bool = bool(state.get("is_grounded", false))
	var is_swinging: bool = bool(state.get("is_swinging", false))
	var is_wall_running: bool = bool(state.get("is_wall_running", false))
	var is_diving: bool = bool(state.get("is_diving", false))
	var is_web_zipping: bool = bool(state.get("is_web_zipping", false))
	var wall_normal: Vector3 = state.get("wall_normal", Vector3.BACK) as Vector3
	var wall_vertical: bool = bool(state.get("wall_vertical", true))
	var left_web_active: bool = bool(state.get("left_web_active", false))
	var right_web_active: bool = bool(state.get("right_web_active", false))
	var left_web_anchor: Vector3 = state.get("left_web_anchor", Vector3.ZERO) as Vector3
	var right_web_anchor: Vector3 = state.get("right_web_anchor", Vector3.ZERO) as Vector3
	var active_swing_side: int = int(state.get("active_swing_side", 1))
	var lateral_steer: float = float(state.get("lateral_steer", 0.0))
	var landing_impact: float = float(state.get("landing_impact", 0.0))
	var snap: bool = bool(state.get("snap", false))
	var is_vr: bool = bool(state.get("is_vr", false))

	# Tick combat & thwip timers
	if _combat_timer > 0.0:
		_combat_timer = maxf(0.0, _combat_timer - dt)
	if _thwip_timer_left > 0.0:
		_thwip_timer_left = maxf(0.0, _thwip_timer_left - dt)
	if _thwip_timer_right > 0.0:
		_thwip_timer_right = maxf(0.0, _thwip_timer_right - dt)

	# Trigger subtle landing crouch compression on touchdown
	if is_grounded and not _was_grounded and landing_impact > 3.5:
		_landing_crouch = clampf(landing_impact / 24.0, 0.25, 1.0)
	_was_grounded = is_grounded
	_landing_crouch = maxf(0.0, _landing_crouch - dt * 3.4)

	var horiz_vel: Vector3 = Vector3(vel.x, 0.0, vel.z)
	var horiz_speed: float = horiz_vel.length()
	var total_speed: float = vel.length()

	# Smooth facing yaw
	var target_yaw: float = yaw
	if (is_grounded or is_swinging or is_diving) and horiz_speed > 1.8:
		target_yaw = atan2(-vel.x, -vel.z)
	if not _initialized_pose or snap:
		_smooth_yaw = target_yaw
	else:
		var ydiff: float = wrapf(target_yaw - _smooth_yaw, -PI, PI)
		_smooth_yaw += ydiff * (1.0 - exp(-12.0 * dt))

	# Advance stride cycle cleanly based on actual travel speed (zero foot skating!)
	if is_wall_running:
		var wall_spd: float = maxf(total_speed, 5.5)
		_stride_phase += (wall_spd / 1.85) * TAU * dt
	elif is_grounded and horiz_speed > 0.25:
		var stride_len: float = lerpf(1.45, 2.95, clampf(horiz_speed / 15.0, 0.0, 1.0))
		_stride_phase += (horiz_speed / stride_len) * TAU * dt
	else:
		var nearest_pi: float = roundf(_stride_phase / PI) * PI
		_stride_phase = lerpf(_stride_phase, nearest_pi, 1.0 - exp(-7.0 * dt))

	# Compute whole-body orientation, hips offset, and spine bend targets
	var target_body_quat: Quaternion = Quaternion(Vector3.UP, _smooth_yaw)
	var target_hips_offset: Vector3 = Vector3.ZERO
	var t_spine_pitch: float = 0.0
	var t_spine_yaw: float = 0.0
	var t_spine_roll: float = 0.0
	var orient_rate: float = 11.0

	if is_wall_running:
		var wn: Vector3 = wall_normal.normalized() if wall_normal.length_squared() > 0.001 else Vector3.BACK
		var run_dir: Vector3 = vel - wn * vel.dot(wn)
		if run_dir.length_squared() < 0.25:
			run_dir = Vector3.UP if wall_vertical else Vector3.UP.cross(wn)
		run_dir = run_dir.normalized()

		# Local +Y = outward wall normal (feet pressed flush to skyscraper glass!), Local -Z = run_dir!
		var wall_basis: Basis = _basis_from_forward_up(run_dir, wn)
		var lean_pitch: float = -0.34 if wall_vertical else -0.28
		var hip_yaw: float = -sin(_stride_phase) * 0.14
		var hip_roll: float = cos(_stride_phase) * 0.05
		var lean_q: Quaternion = _euler_hero(lean_pitch, hip_yaw, hip_roll)
		target_body_quat = (wall_basis.get_rotation_quaternion() * lean_q).normalized()

		# Offset hips cleanly away from facade along wall normal so boots sit flush on glass
		var surge: float = absf(sin(_stride_phase)) * 0.055
		target_hips_offset = wn * (0.28 + surge)
		t_spine_pitch = -0.28
		t_spine_yaw = sin(_stride_phase) * 0.26
		t_spine_roll = cos(_stride_phase) * 0.08
		orient_rate = 16.0

	elif is_swinging:
		# Align Spider-Man along net centripetal tension + forward momentum (Insomniac dynamic arc!)
		var anchor_dir: Vector3 = Vector3.UP
		if left_web_active and right_web_active:
			anchor_dir = ((left_web_anchor - global_position).normalized() + (right_web_anchor - global_position).normalized()).normalized()
		elif left_web_active:
			anchor_dir = (left_web_anchor - global_position).normalized()
		elif right_web_active:
			anchor_dir = (right_web_anchor - global_position).normalized()

		var apparent_up: Vector3 = (anchor_dir * 0.68 + Vector3.UP * 0.32).normalized()
		var fwd_vel: Vector3 = vel.normalized() if total_speed > 2.5 else Vector3(-sin(_smooth_yaw), 0.0, -cos(_smooth_yaw))
		var proj_fwd: Vector3 = fwd_vel - apparent_up * fwd_vel.dot(apparent_up)
		if proj_fwd.length_squared() < 0.01:
			proj_fwd = Vector3(-sin(_smooth_yaw), 0.0, -cos(_smooth_yaw))
		proj_fwd = proj_fwd.normalized()

		var swing_basis: Basis = _basis_from_forward_up(proj_fwd, apparent_up)
		var upswing: float = smoothstep(-3.0, 14.0, vel.y)
		var downswing: float = smoothstep(3.0, -14.0, vel.y)
		var dyn_pitch: float = -0.34 * downswing + 0.24 * upswing
		var bank_roll: float = clampf(-lateral_steer * 0.42 - float(active_swing_side) * 0.14, -0.58, 0.58)
		var chest_twist: float = -float(active_swing_side) * (0.24 + 0.14 * upswing)
		target_body_quat = (swing_basis.get_rotation_quaternion() * _euler_hero(dyn_pitch, chest_twist * 0.45, bank_roll)).normalized()

		t_spine_pitch = -0.26 * downswing + 0.18 * upswing
		t_spine_yaw = -float(active_swing_side) * 0.28
		t_spine_roll = float(active_swing_side) * 0.12
		orient_rate = 10.5

	elif is_diving:
		# Streamlined head-first aerodynamic peregrine falcon plunge!
		var dive_bank: float = clampf(-lateral_steer * 0.48, -0.55, 0.55)
		var flutter: float = sin(_anim_time * 22.0) * 0.02 * clampf(total_speed / 45.0, 0.0, 1.0)
		var headfirst_pitch: float = -2.18 + flutter
		target_body_quat = (Quaternion(Vector3.UP, _smooth_yaw) * _euler_hero(headfirst_pitch, 0.0, dive_bank)).normalized()
		t_spine_pitch = 0.24 # Proud heroic arch peering down toward Manhattan streets
		t_spine_yaw = clampf(-lateral_steer * 0.18, -0.22, 0.22)
		orient_rate = 9.5

	elif is_web_zipping:
		# Sleek rocket-pull forward dive along twin web lines!
		var zip_pitch: float = clampf(atan2(vel.y, maxf(horiz_speed, 6.0)) - 1.05, -1.28, -0.25)
		target_body_quat = (Quaternion(Vector3.UP, _smooth_yaw) * _euler_hero(zip_pitch, 0.0, clampf(-lateral_steer * 0.25, -0.3, 0.3))).normalized()
		t_spine_pitch = -0.22
		orient_rate = 15.0

	elif is_grounded:
		var move_blend: float = smoothstep(0.25, 2.2, horiz_speed)
		var run_ratio: float = clampf(horiz_speed / 13.5, 0.0, 1.15)
		var fwd_lean: float = -(0.06 + 0.22 * run_ratio) * move_blend
		var turn_bank: float = clampf(-lateral_steer * 0.22, -0.28, 0.28) * move_blend
		var hip_yaw_g: float = -sin(_stride_phase) * 0.12 * move_blend
		target_body_quat = (Quaternion(Vector3.UP, _smooth_yaw) * _euler_hero(fwd_lean, hip_yaw_g, turn_bank)).normalized()

		var stride_bob: float = (-0.04 + absf(sin(_stride_phase)) * 0.065) * move_blend
		var idle_breathe: float = sin(_anim_time * 2.2) * 0.012 * (1.0 - move_blend)
		var crouch_drop: float = -0.36 * _landing_crouch
		target_hips_offset = Vector3(0.0, stride_bob + idle_breathe + crouch_drop, 0.0)

		t_spine_pitch = -(0.12 + 0.18 * run_ratio) * move_blend - 0.45 * _landing_crouch
		t_spine_yaw = sin(_stride_phase) * 0.24 * move_blend
		t_spine_roll = cos(_stride_phase) * 0.05 * move_blend
		orient_rate = 14.0

	else:
		# Airborne freefall / heroic apex arc!
		var fall_blend: float = smoothstep(-2.0, -18.0, vel.y)
		var apex_blend: float = smoothstep(2.0, 15.0, vel.y)
		var air_pitch: float = lerpf(-0.14, -0.78, fall_blend) + 0.20 * apex_blend
		var air_bank: float = clampf(-lateral_steer * 0.34, -0.40, 0.40)
		target_body_quat = (Quaternion(Vector3.UP, _smooth_yaw) * _euler_hero(air_pitch, 0.0, air_bank)).normalized()
		t_spine_pitch = lerpf(-0.14, 0.22, fall_blend) - 0.18 * apex_blend
		t_spine_yaw = sin(_anim_time * 2.4) * 0.07
		orient_rate = 9.0

	# Combat punch / web-shot torso snap overlay
	var combat_env: float = _get_combat_envelope()
	if combat_env > 0.001:
		var c_side: float = float(_combat_side)
		if _combat_is_web_shot:
			t_spine_yaw += -c_side * 0.32 * combat_env
			t_spine_pitch += -0.10 * combat_env
		else:
			t_spine_yaw += -c_side * 0.62 * combat_env
			t_spine_pitch += -0.22 * combat_env
			t_spine_roll += c_side * 0.12 * combat_env

	# Exponentially smooth whole-body orientation & spine state (or snap immediately for QA poses)
	if not _initialized_pose or snap:
		_initialized_pose = true
		_body_quat = target_body_quat
		_hips_offset = target_hips_offset
		_spine_pitch = t_spine_pitch
		_spine_yaw = t_spine_yaw
		_spine_roll = t_spine_roll
	else:
		var k_body: float = 1.0 - exp(-orient_rate * dt)
		var k_spine: float = 1.0 - exp(-15.0 * dt)
		_body_quat = _body_quat.normalized().slerp(target_body_quat.normalized(), k_body).normalized()
		_hips_offset = _hips_offset.lerp(target_hips_offset, k_spine)
		_spine_pitch = lerpf(_spine_pitch, t_spine_pitch, k_spine)
		_spine_yaw = lerpf(_spine_yaw, t_spine_yaw, k_spine)
		_spine_roll = lerpf(_spine_roll, t_spine_roll, k_spine)

	_body_pivot.quaternion = _body_quat
	_body_pivot.position = Vector3(_hips_offset.x, HIPS_PIVOT_HEIGHT + _hips_offset.y, _hips_offset.z)

	# Drive full 50-bone Skeleton3D procedural pose (even when hidden briefly so hand world queries remain valid)
	if not _active_suit.is_empty():
		_pose_skeleton(
			_active_suit,
			vel,
			horiz_speed,
			is_grounded,
			is_swinging,
			is_wall_running,
			is_diving,
			is_web_zipping,
			wall_vertical,
			left_web_active,
			right_web_active,
			left_web_anchor,
			right_web_anchor,
			combat_env
		)

	# Animate 1st-Person / VR gloved forearms + wrist web-shooters
	if _is_first_person:
		_update_fp_hands_animation(
			dt,
			horiz_speed,
			is_grounded,
			is_swinging,
			is_diving,
			is_web_zipping,
			left_web_active,
			right_web_active,
			combat_env,
			is_vr
		)


# =============================================================================
# SKELETON PROCEDURAL SOLVER (50-BONE BIND-POSE-RELATIVE)
# =============================================================================

func _pose_skeleton(
	suit: Dictionary,
	vel: Vector3,
	horiz_speed: float,
	is_grounded: bool,
	is_swinging: bool,
	is_wall_running: bool,
	is_diving: bool,
	is_web_zipping: bool,
	wall_vertical: bool,
	left_web_active: bool,
	right_web_active: bool,
	left_web_anchor: Vector3,
	right_web_anchor: Vector3,
	combat_env: float
) -> void:
	var skel: Skeleton3D = suit.get("skeleton") as Skeleton3D
	if skel == null:
		return

	# 1. Spine, Neck & Head (distributed organically across Spine -> Spine1 -> Spine2)
	_set_bone_hero_delta(suit, "hips", Quaternion.IDENTITY)
	_set_bone_hero_delta(suit, "spine", _euler_hero(_spine_pitch * 0.28, _spine_yaw * 0.26, _spine_roll * 0.28))
	_set_bone_hero_delta(suit, "spine1", _euler_hero(_spine_pitch * 0.36, _spine_yaw * 0.38, _spine_roll * 0.36))
	_set_bone_hero_delta(suit, "spine2", _euler_hero(_spine_pitch * 0.36, _spine_yaw * 0.36, _spine_roll * 0.36))

	# Counter-pitch head slightly so Spider-Man looks cleanly toward his trajectory!
	var head_pitch: float = 0.0
	var head_yaw: float = -_spine_yaw * 0.35
	if is_diving:
		head_pitch = 0.58 # Look straight down Manhattan avenue canyon during dive bomb!
	elif is_swinging:
		head_pitch = clampf(-vel.y * 0.018, -0.25, 0.30)
	elif is_wall_running:
		head_pitch = 0.26
	elif is_grounded:
		head_pitch = 0.14 * _landing_crouch + sin(_anim_time * 1.4) * 0.03
	_set_bone_hero_delta(suit, "neck", _euler_hero(head_pitch * 0.45, head_yaw * 0.45, 0.0))
	_set_bone_hero_delta(suit, "head", _euler_hero(head_pitch * 0.55, head_yaw * 0.55, 0.0))

	# 2. Arms (Left = -1, Right = +1)
	_pose_arm(suit, -1, vel, horiz_speed, is_grounded, is_swinging, is_wall_running, is_diving, is_web_zipping, wall_vertical, left_web_active, left_web_anchor, combat_env)
	_pose_arm(suit, 1, vel, horiz_speed, is_grounded, is_swinging, is_wall_running, is_diving, is_web_zipping, wall_vertical, right_web_active, right_web_anchor, combat_env)

	# 3. Legs (Left = -1, Right = +1)
	_pose_legs(suit, vel, horiz_speed, is_grounded, is_swinging, is_wall_running, is_diving, is_web_zipping, left_web_active, right_web_active)


func _pose_arm(
	suit: Dictionary,
	side: int,
	vel: Vector3,
	horiz_speed: float,
	is_grounded: bool,
	is_swinging: bool,
	is_wall_running: bool,
	is_diving: bool,
	is_web_zipping: bool,
	wall_vertical: bool,
	web_active: bool,
	web_anchor: Vector3,
	combat_env: float
) -> void:
	var s: float = float(side)
	var target_dir: Vector3 = Vector3(s * 0.22, -0.94, -0.10).normalized()
	var elbow_bend: float = 0.34
	var elbow_roll: float = 0.0
	var wrist_cock: float = 0.0
	var finger_mode: String = "relaxed"

	# Check if combat punch / web-shot overrides this arm
	var is_combat_arm: bool = combat_env > 0.01 and _combat_side == side

	if is_combat_arm:
		if _combat_is_web_shot:
			target_dir = Vector3(s * 0.08, 0.06, -0.99).normalized()
			elbow_bend = lerpf(0.75, 0.14, combat_env)
			wrist_cock = 0.72 * combat_env
			finger_mode = "thwip"
		else:
			# Crisp superhero punch wind-up -> straight power jab!
			var u: float = 1.0 - (_combat_timer / maxf(0.01, _combat_duration))
			if u < 0.24:
				target_dir = Vector3(s * 0.55, -0.22, 0.45).normalized()
				elbow_bend = 1.65
			else:
				target_dir = Vector3(s * 0.04, 0.05, -0.99).normalized()
				elbow_bend = lerpf(0.18, 0.42, clampf((u - 0.55) / 0.45, 0.0, 1.0))
			finger_mode = "fist"

	elif web_active and (is_swinging or is_web_zipping):
		# Aim active shooting arm STRAIGHT UP toward the real 3D world web anchor!
		var skel: Skeleton3D = suit.get("skeleton") as Skeleton3D
		var arm_key: String = "left_arm" if side < 0 else "right_arm"
		var arm_idx: int = int(suit.get("bones", {}).get(arm_key, -1))
		var shoulder_world: Vector3 = global_position + _body_quat * Vector3(s * 0.20, 1.44, 0.0)
		if skel != null and arm_idx >= 0 and skel.is_inside_tree():
			shoulder_world = skel.global_transform * skel.get_bone_global_pose(arm_idx).origin
		var to_anchor_world: Vector3 = (web_anchor - shoulder_world)
		if to_anchor_world.length_squared() > 0.04:
			var body_world_q: Quaternion = (global_basis.get_rotation_quaternion() * _body_quat).normalized()
			var to_anchor_hero: Vector3 = (body_world_q.inverse() * to_anchor_world).normalized()
			# Compensate partially for spine bend so hand aligns tightly with silk line
			var spine_inv: Quaternion = _euler_hero(-_spine_pitch * 0.85, -_spine_yaw * 0.85, -_spine_roll * 0.85)
			target_dir = (spine_inv * to_anchor_hero).normalized()
		else:
			target_dir = Vector3(s * 0.18, 0.94, -0.28).normalized()
		elbow_bend = 0.12 if is_swinging else 0.18
		wrist_cock = 0.55 if is_web_zipping else 0.24
		finger_mode = "thwip" if is_web_zipping else "grip"

	elif is_swinging:
		# Off-arm swept dramatically for Insomniac balance & aerodynamic trail!
		var upswing: float = smoothstep(-3.0, 13.0, vel.y)
		target_dir = Vector3(s * 0.74, -0.18 + 0.42 * upswing, 0.36 - 0.52 * upswing).normalized()
		elbow_bend = 0.58 + 0.25 * (1.0 - upswing)
		finger_mode = "open"

	elif is_diving:
		# Aerodynamic swept-back peregrine falcon delta arms!
		var flutter: float = sin(_anim_time * 22.0 + s) * 0.04
		target_dir = Vector3(s * 0.36, -0.62 + flutter, 0.68).normalized()
		elbow_bend = 0.26
		finger_mode = "open"

	elif is_wall_running:
		# Contralateral athletic sprinter arm-pump against skyscraper facade!
		var arm_swing: float = -sin(_stride_phase) * s
		var amp: float = 0.62 if wall_vertical else 0.54
		target_dir = Vector3(s * 0.26, -0.58 + maxf(0.0, arm_swing) * 0.34, -0.16 - arm_swing * amp).normalized()
		elbow_bend = 1.38 + maxf(0.0, arm_swing) * 0.24
		finger_mode = "fist" if arm_swing > 0.0 else "open"

	elif is_grounded:
		var move_blend: float = smoothstep(0.25, 2.2, horiz_speed)
		var run_ratio: float = clampf(horiz_speed / 13.5, 0.0, 1.1)
		var arm_swing: float = -sin(_stride_phase) * s
		# Athletic idle breathing vs energetic sprint arm pump
		var idle_dir: Vector3 = Vector3(s * 0.22, -0.95, -0.10 + sin(_anim_time * 2.2) * 0.025).normalized()
		var run_dir: Vector3 = Vector3(s * 0.24, -0.68 + maxf(0.0, arm_swing) * 0.26, -0.10 - arm_swing * (0.48 + 0.28 * run_ratio)).normalized()
		target_dir = idle_dir.lerp(run_dir, move_blend).normalized()
		elbow_bend = lerpf(0.32 + 0.55 * _landing_crouch, 1.25 + 0.35 * run_ratio, move_blend)
		if _landing_crouch > 0.2:
			# Iconic 3-point crouch balance arms
			target_dir = target_dir.lerp(Vector3(s * 0.42, -0.65, -0.55).normalized(), _landing_crouch * 0.7)
		finger_mode = "fist" if move_blend > 0.55 else "relaxed"

	else:
		# Airborne acrobatic poise / skydiving spread
		var fall_blend: float = smoothstep(-2.0, -16.0, vel.y)
		var wave: float = sin(_anim_time * 8.0 + s) * 0.06
		target_dir = Vector3(s * lerpf(0.54, 0.82, fall_blend), lerpf(0.26, 0.38, fall_blend) + wave, lerpf(-0.42, 0.14, fall_blend)).normalized()
		elbow_bend = lerpf(0.75, 0.42, fall_blend)
		finger_mode = "open"

	_apply_arm_chain(suit, side, target_dir, elbow_bend, elbow_roll, wrist_cock, finger_mode)


func _apply_arm_chain(
	suit: Dictionary,
	side: int,
	target_dir: Vector3,
	elbow_bend: float,
	elbow_roll: float,
	wrist_cock: float,
	finger_mode: String
) -> void:
	var prefix: String = "left_" if side < 0 else "right_"
	var s: float = float(side)

	# Measure rest upper-arm vector in hero space (works for T-pose, A-pose, Mixamo, Blender!)
	var rest_dir: Vector3 = suit.get(prefix + "arm_rest_dir", Vector3(s, 0.0, 0.0)) as Vector3
	var dir_norm: Vector3 = target_dir.normalized()

	# Clavicle / shoulder elevation (athletic trapezius lift when reaching up for a web!)
	var lift_up: float = clampf(dir_norm.y + 0.15, -0.35, 1.0)
	var fwd_reach: float = clampf(-dir_norm.z, -0.5, 1.0)
	var shoulder_q: Quaternion = _euler_hero(0.0, s * fwd_reach * 0.18, s * lift_up * 0.24)
	_set_bone_hero_delta(suit, prefix + "shoulder", shoulder_q)

	# Compensate shoulder rotation before aiming upper arm
	var local_target: Vector3 = (shoulder_q.inverse() * dir_norm).normalized()
	var q_aim: Quaternion = _shortest_arc_quat(rest_dir, local_target)
	if absf(elbow_roll) > 0.001:
		q_aim = (Quaternion(local_target, elbow_roll) * q_aim).normalized()
	_set_bone_hero_delta(suit, prefix + "arm", q_aim)

	# Anatomical elbow hinge flexion (bends forearm smoothly forward/inward along hero +Y * side!)
	var bend_clamped: float = clampf(elbow_bend, 0.02, 2.25)
	var q_elbow: Quaternion = Quaternion(Vector3.UP, s * bend_clamped)
	_set_bone_hero_delta(suit, prefix + "forearm", q_elbow)

	# Wrist cock for Spider-Man THWIP flick
	var q_wrist: Quaternion = Quaternion(Vector3.FORWARD, -s * wrist_cock)
	_set_bone_hero_delta(suit, prefix + "hand", q_wrist)

	# Expressive 5-finger curl (iconic 2-finger THWIP vs fist vs relaxed!)
	var finger_curls: Dictionary = _get_finger_curls(finger_mode)
	for fname in ["index", "middle", "ring", "pinky", "thumb"]:
		var curl: float = float(finger_curls.get(fname, 0.25))
		for seg in range(1, 4):
			var bkey: String = "%s%s%d" % [prefix, fname, seg]
			if suit.get("bones", {}).has(bkey):
				var seg_mult: float = 0.65 if seg == 1 else (1.0 if seg == 2 else 0.85)
				var q_f: Quaternion = Quaternion(Vector3.FORWARD, s * curl * seg_mult * 0.72)
				_set_bone_hero_delta(suit, bkey, q_f)


func _pose_legs(
	suit: Dictionary,
	vel: Vector3,
	horiz_speed: float,
	is_grounded: bool,
	is_swinging: bool,
	is_wall_running: bool,
	is_diving: bool,
	is_web_zipping: bool,
	left_web_active: bool,
	right_web_active: bool
) -> void:
	# Per-leg anatomical angles in hero space:
	#   hip_pitch > 0 lifts thigh forward (-Z); hip_pitch < 0 extends thigh backward (+Z)
	#   hip_abduct > 0 swings leg outward away from centerline
	#   knee_bend > 0 bends shin backward (+Z) (applied as -knee_bend around hero +X)
	#   ankle_pitch > 0 points toes up, < 0 points toes down (sleek spider-point!)
	var l_hp: float = 0.04
	var r_hp: float = 0.04
	var l_hab: float = 0.05
	var r_hab: float = 0.05
	var l_kb: float = 0.10
	var r_kb: float = 0.10
	var l_ap: float = 0.0
	var r_ap: float = 0.0

	if is_swinging:
		# Iconic Insomniac Spider-Man staggered asymmetric pendulum tuck!
		var upswing: float = smoothstep(-4.0, 14.0, vel.y)
		var lead_left: bool = right_web_active and not left_web_active
		var lead_hp: float = lerpf(0.95, 1.38, upswing)
		var lead_kb: float = lerpf(1.42, 1.75, upswing)
		var trail_hp: float = lerpf(-0.18, 0.55, upswing)
		var trail_kb: float = lerpf(0.75, 1.18, upswing)
		if lead_left:
			l_hp = lead_hp
			l_kb = lead_kb
			r_hp = trail_hp
			r_kb = trail_kb
		else:
			r_hp = lead_hp
			r_kb = lead_kb
			l_hp = trail_hp
			l_kb = trail_kb
		l_hab = 0.16
		r_hab = 0.16
		l_ap = -0.45
		r_ap = -0.45

	elif is_diving:
		# Aerodynamic streamlined tucked dive knees with sleek pointed toes!
		l_hp = 0.22
		r_hp = 0.36
		l_kb = 0.85
		r_kb = 1.12
		l_hab = 0.10
		r_hab = 0.10
		l_ap = -0.58
		r_ap = -0.58

	elif is_web_zipping:
		# Compact torpedo zip posture
		l_hp = 0.72
		r_hp = 0.42
		l_kb = 1.32
		r_kb = 0.96
		l_hab = 0.14
		r_hab = 0.14
		l_ap = -0.48
		r_ap = -0.48

	elif is_wall_running:
		# High-knee explosive skyscraper wall-sprint!
		var sl: float = sin(_stride_phase)
		var sr: float = -sl
		var cl: float = cos(_stride_phase)
		var cr: float = -cl
		l_hp = sl * 0.88 + 0.28
		r_hp = sr * 0.88 + 0.28
		l_kb = clampf(0.28 + maxf(0.0, cl) * 1.35 + maxf(0.0, sl) * 0.38, 0.12, 1.85)
		r_kb = clampf(0.28 + maxf(0.0, cr) * 1.35 + maxf(0.0, sr) * 0.38, 0.12, 1.85)
		l_hab = 0.08
		r_hab = 0.08
		l_ap = -0.25 * maxf(0.0, -sl)
		r_ap = -0.25 * maxf(0.0, -sr)

	elif is_grounded:
		var move_blend: float = smoothstep(0.25, 2.2, horiz_speed)
		var run_ratio: float = clampf(horiz_speed / 13.5, 0.0, 1.15)
		var sl: float = sin(_stride_phase)
		var sr: float = -sl
		var cl: float = cos(_stride_phase)
		var cr: float = -cl

		var amp_hp: float = (0.44 + 0.44 * run_ratio) * move_blend
		l_hp = sl * amp_hp + 0.08 * move_blend + 0.82 * _landing_crouch
		r_hp = sr * amp_hp + 0.08 * move_blend + 0.65 * _landing_crouch
		l_kb = lerpf(0.08, clampf(0.18 + maxf(0.0, cl) * (0.92 + 0.42 * run_ratio), 0.08, 1.75), move_blend) + 1.15 * _landing_crouch
		r_kb = lerpf(0.08, clampf(0.18 + maxf(0.0, cr) * (0.92 + 0.42 * run_ratio), 0.08, 1.75), move_blend) + 0.98 * _landing_crouch
		l_hab = 0.06 + 0.18 * _landing_crouch
		r_hab = 0.06 + 0.18 * _landing_crouch
		l_ap = -0.22 * maxf(0.0, -sl) * move_blend + 0.25 * _landing_crouch
		r_ap = -0.22 * maxf(0.0, -sr) * move_blend + 0.25 * _landing_crouch

	else:
		# Heroic mid-air leap / freefall stance (one knee raised, one leg extended!)
		var fall_blend: float = smoothstep(-2.0, -16.0, vel.y)
		l_hp = lerpf(0.88, 0.42, fall_blend)
		r_hp = lerpf(0.16, 0.24, fall_blend)
		l_kb = lerpf(1.32, 0.72, fall_blend)
		r_kb = lerpf(0.54, 0.58, fall_blend)
		l_hab = lerpf(0.14, 0.24, fall_blend)
		r_hab = lerpf(0.14, 0.24, fall_blend)
		l_ap = -0.42
		r_ap = -0.36

	# Apply to Left (-1) and Right (+1) leg chains
	_set_bone_hero_delta(suit, "left_upleg", _euler_hero(l_hp, 0.0, -l_hab))
	_set_bone_hero_delta(suit, "left_leg", _euler_hero(-l_kb, 0.0, 0.0))
	_set_bone_hero_delta(suit, "left_foot", _euler_hero(l_ap, 0.0, 0.0))

	_set_bone_hero_delta(suit, "right_upleg", _euler_hero(r_hp, 0.0, r_hab))
	_set_bone_hero_delta(suit, "right_leg", _euler_hero(-r_kb, 0.0, 0.0))
	_set_bone_hero_delta(suit, "right_foot", _euler_hero(r_ap, 0.0, 0.0))


func _set_bone_hero_delta(suit: Dictionary, key: String, q_hero_delta: Quaternion) -> void:
	var bones: Dictionary = suit.get("bones", {})
	if not bones.has(key):
		return
	var idx: int = int(bones[key])
	if idx < 0:
		return
	var skel: Skeleton3D = suit.get("skeleton") as Skeleton3D
	if skel == null:
		return
	var rest_local: Array = suit.get("rest_local", [])
	var rest_hero: Array = suit.get("rest_hero", [])
	if idx >= rest_local.size() or idx >= rest_hero.size():
		return
	var r_loc: Quaternion = rest_local[idx] as Quaternion
	var r_hero: Quaternion = rest_hero[idx] as Quaternion
	var q_local_delta: Quaternion = (r_hero.inverse() * q_hero_delta * r_hero).normalized()
	skel.set_bone_pose_rotation(idx, (r_loc * q_local_delta).normalized())


# =============================================================================
# SUIT GLB LOADING, NORMALIZATION & DYNAMIC SKELETON DISCOVERY
# =============================================================================

func _get_suit_path(suit_id: int) -> String:
	match suit_id:
		GameState.SuitId.PS5_SYMBIOTE:
			return SUIT_PATH_PS5_SYMBIOTE
		GameState.SuitId.CLASSIC:
			return SUIT_PATH_CLASSIC
		_:
			return SUIT_PATH_PS5_ADVANCED


func _load_and_prepare_suit(suit_id: int) -> Dictionary:
	var path: String = _get_suit_path(suit_id)
	var suit_root: Node3D = _load_glb_scene(path)
	if suit_root == null:
		# Fallback to classic suit if requested suit fails
		if suit_id != GameState.SuitId.CLASSIC:
			suit_root = _load_glb_scene(SUIT_PATH_CLASSIC)
	if suit_root == null:
		return {}

	suit_root.name = "HeroSuit_%d" % suit_id
	_model_pivot.add_child(suit_root)

	# Normalize height to ~1.78m with feet cleanly at y = 0.0
	_normalize_suit_bounds(suit_root)

	# Upgrade materials subtly for crisp PBR reflections & zero frustum-cull pop
	_polish_suit_materials(suit_root, suit_id)

	var skel: Skeleton3D = _find_skeleton_recursive(suit_root)
	var bones: Dictionary = {}
	var rest_local: Array[Quaternion] = []
	var rest_hero: Array[Quaternion] = []
	var left_arm_rest_dir: Vector3 = Vector3(-1.0, 0.0, 0.0)
	var right_arm_rest_dir: Vector3 = Vector3(1.0, 0.0, 0.0)

	if skel != null:
		bones = _discover_canonical_bones(skel)
		var count: int = skel.get_bone_count()
		rest_local.resize(count)
		rest_hero.resize(count)

		# Net rotation from Skeleton3D local space into HeroBodyPivot (-Z forward, +Y up, +X right)
		var skel_to_hero: Basis = _compute_relative_basis(skel, _body_pivot)
		var q_skel_to_hero: Quaternion = skel_to_hero.get_rotation_quaternion().normalized()

		for i in range(count):
			rest_local[i] = skel.get_bone_rest(i).basis.get_rotation_quaternion().normalized()
			var g_rest: Quaternion = skel.get_bone_global_rest(i).basis.get_rotation_quaternion().normalized()
			rest_hero[i] = (q_skel_to_hero * g_rest).normalized()

		# Automatic anatomical Left/Right verification in normalized -Z facing hero space!
		# Guarantees side = -1 ALWAYS drives physical LEFT (-X) and side = +1 physical RIGHT (+X)
		# even when a GLB names mirrored bones relative to its pre-rotated +Z bind space!
		var l_arm_i: int = int(bones.get("left_arm", -1))
		var r_arm_i: int = int(bones.get("right_arm", -1))
		if l_arm_i >= 0 and r_arm_i >= 0:
			var l_pos_h: Vector3 = skel_to_hero * skel.get_bone_global_rest(l_arm_i).origin
			var r_pos_h: Vector3 = skel_to_hero * skel.get_bone_global_rest(r_arm_i).origin
			if l_pos_h.x > r_pos_h.x:
				_swap_left_right_bones(bones)

		# Measure exact rest upper-arm directions in hero space (T-pose & A-pose agnostic!)
		var la: int = int(bones.get("left_arm", -1))
		var lfa: int = int(bones.get("left_forearm", -1))
		if la >= 0 and lfa >= 0:
			var d: Vector3 = skel_to_hero * (skel.get_bone_global_rest(lfa).origin - skel.get_bone_global_rest(la).origin)
			if d.length_squared() > 0.0004:
				left_arm_rest_dir = d.normalized()

		var ra: int = int(bones.get("right_arm", -1))
		var rfa: int = int(bones.get("right_forearm", -1))
		if ra >= 0 and rfa >= 0:
			var d2: Vector3 = skel_to_hero * (skel.get_bone_global_rest(rfa).origin - skel.get_bone_global_rest(ra).origin)
			if d2.length_squared() > 0.0004:
				right_arm_rest_dir = d2.normalized()

	return {
		"root": suit_root,
		"skeleton": skel,
		"bones": bones,
		"rest_local": rest_local,
		"rest_hero": rest_hero,
		"left_arm_rest_dir": left_arm_rest_dir,
		"right_arm_rest_dir": right_arm_rest_dir,
	}


func _load_glb_scene(res_path: String) -> Node3D:
	# 1. Preferred Godot imported PackedScene path
	if ResourceLoader.exists(res_path):
		var res: Resource = ResourceLoader.load(res_path)
		if res is PackedScene:
			var inst: Node = (res as PackedScene).instantiate()
			if inst is Node3D:
				return inst as Node3D

	# 2. Runtime GLTFDocument fallback (works seamlessly even before .godot import cache!)
	var doc: GLTFDocument = GLTFDocument.new()
	var gltf_state: GLTFState = GLTFState.new()
	var abs_path: String = ProjectSettings.globalize_path(res_path)
	var err: Error = ERR_FILE_NOT_FOUND
	if FileAccess.file_exists(abs_path):
		err = doc.append_from_file(abs_path, gltf_state)
	elif FileAccess.file_exists(res_path):
		err = doc.append_from_file(res_path, gltf_state)

	if err == OK:
		var generated: Node = doc.generate_scene(gltf_state)
		if generated is Node3D:
			return generated as Node3D
	return null


func _normalize_suit_bounds(suit_root: Node3D) -> void:
	var min_y: float = INF
	var max_y: float = -INF
	var meshes: Array[MeshInstance3D] = []
	_collect_meshes(suit_root, meshes)

	for mi in meshes:
		mi.extra_cull_margin = 2.2
		mi.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_ON
		if mi.mesh == null:
			continue
		var aabb: AABB = mi.mesh.get_aabb()
		if aabb.size.length_squared() < 1e-6:
			continue
		var rel_xform: Transform3D = _compute_relative_transform(mi, suit_root)
		for cx in range(2):
			for cy in range(2):
				for cz in range(2):
					var corner: Vector3 = aabb.position + Vector3(
						aabb.size.x * float(cx),
						aabb.size.y * float(cy),
						aabb.size.z * float(cz)
					)
					var p: Vector3 = rel_xform * corner
					min_y = minf(min_y, p.y)
					max_y = maxf(max_y, p.y)

	if min_y < max_y and (max_y - min_y) > 0.15:
		var raw_height: float = max_y - min_y
		var sf: float = clampf(TARGET_HERO_HEIGHT / raw_height, 0.005, 50.0)
		suit_root.scale = Vector3.ONE * sf
		suit_root.position = Vector3(0.0, -min_y * sf, 0.0)
	else:
		suit_root.scale = Vector3.ONE
		suit_root.position = Vector3.ZERO


func _polish_suit_materials(suit_root: Node3D, suit_id: int) -> void:
	var meshes: Array[MeshInstance3D] = []
	_collect_meshes(suit_root, meshes)
	for mi in meshes:
		if mi.mesh == null:
			continue
		var surf_count: int = mi.mesh.get_surface_count()
		for s_idx in range(surf_count):
			var mat: Material = mi.get_active_material(s_idx)
			if mat is StandardMaterial3D:
				var smat: StandardMaterial3D = (mat as StandardMaterial3D).duplicate() as StandardMaterial3D
				if suit_id == GameState.SuitId.PS5_SYMBIOTE:
					smat.clearcoat_enabled = true
					smat.clearcoat = 0.88
					smat.clearcoat_roughness = 0.12
					smat.rim_enabled = true
					smat.rim = 0.28
					smat.rim_tint = 0.45
				elif suit_id == GameState.SuitId.PS5_ADVANCED:
					smat.clearcoat_enabled = true
					smat.clearcoat = 0.18
					smat.clearcoat_roughness = 0.38
					smat.rim_enabled = true
					smat.rim = 0.18
				else:
					smat.clearcoat_enabled = true
					smat.clearcoat = 0.14
					smat.clearcoat_roughness = 0.44
				mi.set_surface_override_material(s_idx, smat)


func _discover_canonical_bones(skel: Skeleton3D) -> Dictionary:
	var bones: Dictionary = {}
	for i in range(skel.get_bone_count()):
		var raw: String = skel.get_bone_name(i)
		var norm: String = raw.to_lower().strip_edges()

		# Strip common Mixamo / Blender / Bip01 / UE prefixes
		for pref in ["mixamorig:", "mixamorig_", "mixamorig", "valvebiped_bip01_", "bip01_", "bip01 ", "armature_", "def-", "def_", "org-", "mch-", "j_bip_"]:
			if norm.begins_with(pref):
				norm = norm.substr(pref.length())

		# Detect side cleanly across Left/Right camelCase, .L/.R, _L/_R, L_/R_, -L/-R
		var side_tag: String = ""
		var core: String = norm
		if core.begins_with("left"):
			side_tag = "left_"
			core = core.substr(4)
		elif core.begins_with("right"):
			side_tag = "right_"
			core = core.substr(5)
		elif core.begins_with("l_") or core.begins_with("l.") or core.begins_with("l-"):
			side_tag = "left_"
			core = core.substr(2)
		elif core.begins_with("r_") or core.begins_with("r.") or core.begins_with("r-"):
			side_tag = "right_"
			core = core.substr(2)
		elif core.ends_with(".l") or core.ends_with("_l") or core.ends_with("-l"):
			side_tag = "left_"
			core = core.substr(0, core.length() - 2)
		elif core.ends_with(".r") or core.ends_with("_r") or core.ends_with("-r"):
			side_tag = "right_"
			core = core.substr(0, core.length() - 2)
		elif core.ends_with("left"):
			side_tag = "left_"
			core = core.substr(0, core.length() - 4)
		elif core.ends_with("right"):
			side_tag = "right_"
			core = core.substr(0, core.length() - 5)

		# Strip remaining punctuation separators
		core = core.replace("_", "").replace("-", "").replace(".", "").replace(" ", "").replace(":", "")

		# Map center torso & head bones
		if side_tag == "":
			if core == "hips" or core == "pelvis" or core == "root":
				if not bones.has("hips") or core == "hips":
					bones["hips"] = i
			elif core == "spine" or core == "spine0" or core == "spine00":
				bones["spine"] = i
			elif core == "spine1" or core == "spine01" or core == "chest":
				bones["spine1"] = i
			elif core == "spine2" or core == "spine02" or core == "upperchest":
				bones["spine2"] = i
			elif core == "neck" or core == "neck01":
				bones["neck"] = i
			elif core == "head":
				bones["head"] = i
			continue

		# Map sided limb & finger bones
		if core == "shoulder" or core == "clavicle" or core == "collar":
			bones[side_tag + "shoulder"] = i
		elif core == "arm" or core == "upperarm" or core == "uparm":
			bones[side_tag + "arm"] = i
		elif core == "forearm" or core == "lowerarm" or core == "elbow":
			bones[side_tag + "forearm"] = i
		elif core == "hand" or core == "wrist":
			bones[side_tag + "hand"] = i
		elif core == "upleg" or core == "thigh" or core == "upperleg":
			bones[side_tag + "upleg"] = i
		elif core == "leg" or core == "shin" or core == "calf" or core == "lowerleg" or core == "knee":
			bones[side_tag + "leg"] = i
		elif core == "foot" or core == "ankle":
			bones[side_tag + "foot"] = i
		elif core == "toebase" or core == "toe" or core == "toes":
			bones[side_tag + "toe"] = i
		else:
			for fname in ["index", "middle", "ring", "pinky", "thumb"]:
				for seg in range(1, 4):
					if core == "%s%d" % [fname, seg] or core == "hand%s%d" % [fname, seg]:
						bones["%s%s%d" % [side_tag, fname, seg]] = i

	return bones


func _swap_left_right_bones(bones: Dictionary) -> void:
	var suffixes: Array[String] = [
		"shoulder", "arm", "forearm", "hand",
		"upleg", "leg", "foot", "toe",
		"index1", "index2", "index3",
		"middle1", "middle2", "middle3",
		"ring1", "ring2", "ring3",
		"pinky1", "pinky2", "pinky3",
		"thumb1", "thumb2", "thumb3",
	]
	for suf in suffixes:
		var lk: String = "left_" + suf
		var rk: String = "right_" + suf
		var has_l: bool = bones.has(lk)
		var has_r: bool = bones.has(rk)
		if has_l and has_r:
			var tmp: int = int(bones[lk])
			bones[lk] = bones[rk]
			bones[rk] = tmp
		elif has_l:
			bones[rk] = bones[lk]
			bones.erase(lk)
		elif has_r:
			bones[lk] = bones[rk]
			bones.erase(rk)


# =============================================================================
# DYNAMIC 3D SILK WEB LINES INITIALIZATION
# =============================================================================

func _init_web_lines() -> void:
	_web_material = StandardMaterial3D.new()
	_web_material.albedo_color = Color(0.96, 0.98, 1.0, 1.0)
	_web_material.emission_enabled = true
	_web_material.emission = Color(0.84, 0.92, 1.0, 1.0)
	_web_material.emission_energy_multiplier = 0.65
	_web_material.roughness = 0.20
	_web_material.metallic = 0.08
	_web_material.cull_mode = BaseMaterial3D.CULL_DISABLED

	for i in range(2):
		var imesh: ImmediateMesh = ImmediateMesh.new()
		var inst: MeshInstance3D = MeshInstance3D.new()
		inst.name = "WebSilkLine_%d" % i
		inst.top_level = true
		inst.mesh = imesh
		inst.material_override = _web_material
		inst.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
		inst.extra_cull_margin = 250.0
		inst.visible = false
		add_child(inst)
		_web_instances.append(inst)
		_web_meshes.append(imesh)


func _update_web_material_for_suit(suit_id: int) -> void:
	if _web_material == null:
		return
	if suit_id == GameState.SuitId.PS5_SYMBIOTE:
		# Sleek glossy silver-obsidian organic symbiote silk (high contrast against NYC skyline!)
		_web_material.albedo_color = Color(0.14, 0.15, 0.20, 1.0)
		_web_material.emission = Color(0.32, 0.36, 0.48, 1.0)
		_web_material.emission_energy_multiplier = 0.45
		_web_material.roughness = 0.12
		_web_material.metallic = 0.25
	else:
		_web_material.albedo_color = Color(0.96, 0.98, 1.0, 1.0)
		_web_material.emission = Color(0.86, 0.93, 1.0, 1.0)
		_web_material.emission_energy_multiplier = 0.68
		_web_material.roughness = 0.20
		_web_material.metallic = 0.08


# =============================================================================
# SCULPTED 1ST-PERSON & VR GLOVED FOREARMS + WRIST WEB-SHOOTERS
# =============================================================================

func _init_fp_gloves() -> void:
	_generate_glove_pbr_textures()

	_fp_hands_anchor = Node3D.new()
	_fp_hands_anchor.name = "FirstPersonHandsAnchor"
	add_child(_fp_hands_anchor)

	var mat_primary: StandardMaterial3D = StandardMaterial3D.new()
	mat_primary.albedo_texture = _fp_web_tex
	mat_primary.normal_enabled = true
	mat_primary.normal_texture = _fp_web_normal_tex
	mat_primary.normal_scale = 0.9
	mat_primary.roughness = 0.42
	mat_primary.metallic = 0.06
	mat_primary.clearcoat_enabled = true
	mat_primary.clearcoat = 0.20
	mat_primary.clearcoat_roughness = 0.35

	var mat_accent: StandardMaterial3D = StandardMaterial3D.new()
	mat_accent.roughness = 0.24
	mat_accent.metallic = 0.12
	mat_accent.clearcoat_enabled = true
	mat_accent.clearcoat = 0.72
	mat_accent.clearcoat_roughness = 0.16

	var mat_cuff: StandardMaterial3D = StandardMaterial3D.new()
	mat_cuff.roughness = 0.48
	mat_cuff.metallic = 0.10

	var mat_metal: StandardMaterial3D = StandardMaterial3D.new()
	mat_metal.albedo_color = Color(0.18, 0.20, 0.24, 1.0)
	mat_metal.roughness = 0.26
	mat_metal.metallic = 0.88
	mat_metal.clearcoat_enabled = true
	mat_metal.clearcoat = 0.35

	var mat_chrome: StandardMaterial3D = StandardMaterial3D.new()
	mat_chrome.albedo_color = Color(0.76, 0.80, 0.85, 1.0)
	mat_chrome.roughness = 0.16
	mat_chrome.metallic = 0.95

	var mat_led: StandardMaterial3D = StandardMaterial3D.new()
	mat_led.albedo_color = Color(0.35, 0.92, 1.0, 1.0)
	mat_led.emission_enabled = true
	mat_led.emission = Color(0.20, 0.85, 1.0, 1.0)
	mat_led.emission_energy_multiplier = 2.6

	_fp_glove_mats = {
		"primary": mat_primary,
		"accent": mat_accent,
		"cuff": mat_cuff,
		"metal": mat_metal,
		"chrome": mat_chrome,
		"led": mat_led,
	}

	_fp_left_rig = _build_detailed_glove_hand(-1)
	_fp_right_rig = _build_detailed_glove_hand(1)
	_fp_hands_anchor.add_child(_fp_left_rig["root"] as Node3D)
	_fp_hands_anchor.add_child(_fp_right_rig["root"] as Node3D)
	_apply_suit_visibility()


func _generate_glove_pbr_textures() -> void:
	# High-res woven micro-hex fabric + Spider-Man raised web-line seam pattern (albedo + normal)
	var sz: int = 256
	var img_alb: Image = Image.create_empty(sz, sz, false, Image.FORMAT_RGBA8)
	var img_nrm: Image = Image.create_empty(sz, sz, false, Image.FORMAT_RGBA8)
	var heights: PackedFloat32Array = PackedFloat32Array()
	heights.resize(sz * sz)

	for y in range(sz):
		for x in range(sz):
			var u: float = float(x) / float(sz)
			var v: float = float(y) / float(sz)
			# Micro-weave athletic spandex grain
			var weave: float = (sin(u * TAU * 32.0) * sin(v * TAU * 32.0)) * 0.06
			# Crisp Spider-Man web grid lines (radial + curved cross-strands)
			var grid_x: float = absf(fmod(u * 6.0 + 0.5, 1.0) - 0.5)
			var arc: float = sin(u * TAU * 6.0) * 0.08
			var grid_y: float = absf(fmod(v * 6.0 + arc + 0.5, 1.0) - 0.5)
			var on_seam: float = maxf(smoothstep(0.055, 0.015, grid_x), smoothstep(0.055, 0.015, grid_y))
			var shade: float = clampf(1.0 - on_seam * 0.72 + weave, 0.16, 1.0)
			img_alb.set_pixel(x, y, Color(shade, shade, shade, 1.0))
			heights[y * sz + x] = 0.5 + weave * 0.5 + on_seam * 0.45

	# Convert heightfield into crisp tangent-space normal map
	for y in range(sz):
		for x in range(sz):
			var xl: int = (x - 1 + sz) % sz
			var xr: int = (x + 1) % sz
			var yd: int = (y - 1 + sz) % sz
			var yu: int = (y + 1) % sz
			var dx: float = (heights[y * sz + xr] - heights[y * sz + xl]) * 2.4
			var dy: float = (heights[yu * sz + x] - heights[yd * sz + x]) * 2.4
			var n: Vector3 = Vector3(-dx, -dy, 1.0).normalized()
			img_nrm.set_pixel(x, y, Color(n.x * 0.5 + 0.5, n.y * 0.5 + 0.5, n.z * 0.5 + 0.5, 1.0))

	_fp_web_tex = ImageTexture.create_from_image(img_alb)
	_fp_web_normal_tex = ImageTexture.create_from_image(img_nrm)


func _build_detailed_glove_hand(side: int) -> Dictionary:
	# Multi-layered sculpted Spider-Man forearm + armored gauntlet + mechanical wrist web-shooter
	# + articulated palm & 5 fingers (>= 24 segments on all curved forms, beveled details, PBR textures!)
	var s: float = float(side)
	var root: Node3D = Node3D.new()
	root.name = "SpideyGloveLeft" if side < 0 else "SpideyGloveRight"

	var m_pri: StandardMaterial3D = _fp_glove_mats["primary"] as StandardMaterial3D
	var m_acc: StandardMaterial3D = _fp_glove_mats["accent"] as StandardMaterial3D
	var m_cuff: StandardMaterial3D = _fp_glove_mats["cuff"] as StandardMaterial3D
	var m_met: StandardMaterial3D = _fp_glove_mats["metal"] as StandardMaterial3D
	var m_chr: StandardMaterial3D = _fp_glove_mats["chrome"] as StandardMaterial3D
	var m_led: StandardMaterial3D = _fp_glove_mats["led"] as StandardMaterial3D

	# 1. Contoured muscular forearm sleeve extending cleanly past camera edge (+Z behind wrist)
	var forearm_mesh: CylinderMesh = CylinderMesh.new()
	forearm_mesh.top_radius = 0.036
	forearm_mesh.bottom_radius = 0.056
	forearm_mesh.height = 0.34
	forearm_mesh.radial_segments = 24
	forearm_mesh.rings = 4
	var forearm_mi: MeshInstance3D = MeshInstance3D.new()
	forearm_mi.mesh = forearm_mesh
	forearm_mi.material_override = m_pri
	forearm_mi.rotation.x = PI * 0.5
	forearm_mi.position = Vector3(0.0, -0.004, 0.205)
	root.add_child(forearm_mi)

	# Upper suit sleeve extending seamlessly off bottom edges of 1P frustum (zero floating arm ends!)
	var cuff_mesh: CylinderMesh = CylinderMesh.new()
	cuff_mesh.top_radius = 0.048
	cuff_mesh.bottom_radius = 0.064
	cuff_mesh.height = 0.36
	cuff_mesh.radial_segments = 24
	var cuff_mi: MeshInstance3D = MeshInstance3D.new()
	cuff_mi.mesh = cuff_mesh
	cuff_mi.material_override = m_cuff
	cuff_mi.rotation.x = PI * 0.5
	cuff_mi.position = Vector3(0.0, -0.014, 0.42)
	root.add_child(cuff_mi)

	# Beveled wrist gauntlet collar ring (TorusMesh 28x16)
	var collar_mesh: TorusMesh = TorusMesh.new()
	collar_mesh.inner_radius = 0.033
	collar_mesh.outer_radius = 0.041
	collar_mesh.rings = 28
	collar_mesh.ring_segments = 16
	var collar_mi: MeshInstance3D = MeshInstance3D.new()
	collar_mi.mesh = collar_mesh
	collar_mi.material_override = m_met
	collar_mi.rotation.x = PI * 0.5
	collar_mi.position = Vector3(0.0, -0.003, 0.052)
	root.add_child(collar_mi)

	# 2. Mechanical Wrist Web-Shooter Assembly (under-wrist gunmetal chassis + dual fluid cartridges + nozzle + LED!)
	var shooter: Node3D = Node3D.new()
	shooter.name = "WebShooterAssembly"
	shooter.position = Vector3(0.0, -0.036, 0.044)
	root.add_child(shooter)

	var chassis_mesh: CapsuleMesh = CapsuleMesh.new()
	chassis_mesh.radius = 0.015
	chassis_mesh.height = 0.058
	chassis_mesh.radial_segments = 24
	chassis_mesh.rings = 8
	var chassis_mi: MeshInstance3D = MeshInstance3D.new()
	chassis_mi.mesh = chassis_mesh
	chassis_mi.material_override = m_met
	chassis_mi.rotation.x = PI * 0.5
	chassis_mi.scale = Vector3(1.45, 0.62, 1.0)
	shooter.add_child(chassis_mi)

	# Dual pressurized web-fluid micro-canisters flanking emitter
	for cx in [-0.019, 0.019]:
		var can_mesh: CylinderMesh = CylinderMesh.new()
		can_mesh.top_radius = 0.0065
		can_mesh.bottom_radius = 0.0065
		can_mesh.height = 0.040
		can_mesh.radial_segments = 24
		var can_mi: MeshInstance3D = MeshInstance3D.new()
		can_mi.mesh = can_mesh
		can_mi.material_override = m_chr
		can_mi.rotation.x = PI * 0.5
		can_mi.position = Vector3(cx, 0.003, 0.004)
		shooter.add_child(can_mi)

	# Emitter barrel & glowing LED status collar
	var barrel_mesh: CylinderMesh = CylinderMesh.new()
	barrel_mesh.top_radius = 0.0052
	barrel_mesh.bottom_radius = 0.0072
	barrel_mesh.height = 0.028
	barrel_mesh.radial_segments = 24
	var barrel_mi: MeshInstance3D = MeshInstance3D.new()
	barrel_mi.mesh = barrel_mesh
	barrel_mi.material_override = m_chr
	barrel_mi.rotation.x = PI * 0.5
	barrel_mi.position = Vector3(0.0, -0.002, -0.032)
	shooter.add_child(barrel_mi)

	var led_mesh: TorusMesh = TorusMesh.new()
	led_mesh.inner_radius = 0.0055
	led_mesh.outer_radius = 0.0085
	led_mesh.rings = 24
	led_mesh.ring_segments = 12
	var led_mi: MeshInstance3D = MeshInstance3D.new()
	led_mi.mesh = led_mesh
	led_mi.material_override = m_led
	led_mi.rotation.x = PI * 0.5
	led_mi.position = Vector3(0.0, -0.002, -0.022)
	shooter.add_child(led_mi)

	var nozzle: Node3D = Node3D.new()
	nozzle.name = "WebNozzle"
	nozzle.position = Vector3(0.0, -0.002, -0.052)
	shooter.add_child(nozzle)

	# 3. Sculpted Gloved Palm & Armored Knuckle Guard (white armor on PS5!)
	var palm_mesh: SphereMesh = SphereMesh.new()
	palm_mesh.radius = 0.048
	palm_mesh.height = 0.096
	palm_mesh.radial_segments = 28
	palm_mesh.rings = 16
	var palm_mi: MeshInstance3D = MeshInstance3D.new()
	palm_mi.mesh = palm_mesh
	palm_mi.material_override = m_pri
	palm_mi.scale = Vector3(0.92, 0.42, 1.05)
	palm_mi.position = Vector3(0.0, 0.0, -0.012)
	root.add_child(palm_mi)

	# Armored backhand & knuckle contour plate (iconic PS5 white spider-knuckle armor)
	var armor_mesh: SphereMesh = SphereMesh.new()
	armor_mesh.radius = 0.042
	armor_mesh.height = 0.084
	armor_mesh.radial_segments = 24
	armor_mesh.rings = 12
	var armor_mi: MeshInstance3D = MeshInstance3D.new()
	armor_mi.mesh = armor_mesh
	armor_mi.material_override = m_acc
	armor_mi.scale = Vector3(0.88, 0.24, 0.86)
	armor_mi.position = Vector3(0.0, 0.015, -0.016)
	root.add_child(armor_mi)

	# 4. Articulated 5 Fingers (2 phalanges each for real THWIP & fist curling in 1P/VR!)
	var fingers: Dictionary = {}
	var finger_specs: Array = [
		["index", -s * 0.029, 0.004, -0.055, 0.040, 0.032, 0.0085],
		["middle", -s * 0.010, 0.006, -0.060, 0.045, 0.035, 0.0088],
		["ring", s * 0.010, 0.004, -0.057, 0.041, 0.032, 0.0084],
		["pinky", s * 0.028, 0.001, -0.050, 0.033, 0.026, 0.0074],
	]
	for spec in finger_specs:
		var fname: String = str(spec[0])
		var p1: Node3D = Node3D.new()
		p1.position = Vector3(float(spec[1]), float(spec[2]), float(spec[3]))
		root.add_child(p1)

		var len1: float = float(spec[4])
		var len2: float = float(spec[5])
		var rad: float = float(spec[6])

		var seg1_mesh: CapsuleMesh = CapsuleMesh.new()
		seg1_mesh.radius = rad
		seg1_mesh.height = len1 + rad * 1.4
		seg1_mesh.radial_segments = 24
		seg1_mesh.rings = 6
		var seg1_mi: MeshInstance3D = MeshInstance3D.new()
		seg1_mi.mesh = seg1_mesh
		seg1_mi.material_override = m_pri
		seg1_mi.rotation.x = PI * 0.5
		seg1_mi.position = Vector3(0.0, 0.0, -len1 * 0.5)
		p1.add_child(seg1_mi)

		var p2: Node3D = Node3D.new()
		p2.position = Vector3(0.0, 0.0, -len1)
		p1.add_child(p2)

		var seg2_mesh: CapsuleMesh = CapsuleMesh.new()
		seg2_mesh.radius = rad * 0.88
		seg2_mesh.height = len2 + rad * 1.2
		seg2_mesh.radial_segments = 24
		seg2_mesh.rings = 6
		var seg2_mi: MeshInstance3D = MeshInstance3D.new()
		seg2_mi.mesh = seg2_mesh
		seg2_mi.material_override = m_pri
		seg2_mi.rotation.x = PI * 0.5
		seg2_mi.position = Vector3(0.0, 0.0, -len2 * 0.5)
		p2.add_child(seg2_mi)

		fingers[fname] = [p1, p2]

	# Articulated Opposable Thumb
	var thumb_p1: Node3D = Node3D.new()
	thumb_p1.position = Vector3(-s * 0.038, -0.008, -0.022)
	thumb_p1.rotation = Vector3(-0.22, s * 0.58, s * 0.35)
	root.add_child(thumb_p1)
	var thumb_mesh: CapsuleMesh = CapsuleMesh.new()
	thumb_mesh.radius = 0.010
	thumb_mesh.height = 0.056
	thumb_mesh.radial_segments = 24
	thumb_mesh.rings = 6
	var thumb_mi: MeshInstance3D = MeshInstance3D.new()
	thumb_mi.mesh = thumb_mesh
	thumb_mi.material_override = m_pri
	thumb_mi.rotation.x = PI * 0.5
	thumb_mi.position = Vector3(0.0, 0.0, -0.024)
	thumb_p1.add_child(thumb_mi)
	fingers["thumb"] = [thumb_p1]

	return {
		"root": root,
		"nozzle": nozzle,
		"fingers": fingers,
		"side": side,
	}


func _update_fp_glove_colors(suit_id: int) -> void:
	if _fp_glove_mats.is_empty():
		return
	var m_pri: StandardMaterial3D = _fp_glove_mats["primary"] as StandardMaterial3D
	var m_acc: StandardMaterial3D = _fp_glove_mats["accent"] as StandardMaterial3D
	var m_cuff: StandardMaterial3D = _fp_glove_mats["cuff"] as StandardMaterial3D
	var m_led: StandardMaterial3D = _fp_glove_mats["led"] as StandardMaterial3D

	match suit_id:
		GameState.SuitId.PS5_ADVANCED:
			m_pri.albedo_color = Color(0.84, 0.11, 0.14, 1.0)
			m_pri.roughness = 0.40
			m_pri.clearcoat = 0.22
			m_acc.albedo_color = Color(0.95, 0.96, 0.98, 1.0) # Iconic PS5 white armored knuckles!
			m_cuff.albedo_color = Color(0.09, 0.16, 0.34, 1.0)
			m_led.albedo_color = Color(0.32, 0.92, 1.0, 1.0)
			m_led.emission = Color(0.20, 0.86, 1.0, 1.0)
		GameState.SuitId.PS5_SYMBIOTE:
			m_pri.albedo_color = Color(0.06, 0.06, 0.08, 1.0)
			m_pri.roughness = 0.16
			m_pri.clearcoat = 0.92
			m_acc.albedo_color = Color(0.88, 0.90, 0.95, 1.0) # Subtle white symbiote backhand crest
			m_cuff.albedo_color = Color(0.04, 0.04, 0.06, 1.0)
			m_led.albedo_color = Color(0.85, 0.88, 0.98, 1.0)
			m_led.emission = Color(0.60, 0.66, 0.85, 1.0)
		_:
			# Classic Red & Blue
			m_pri.albedo_color = Color(0.86, 0.10, 0.12, 1.0)
			m_pri.roughness = 0.46
			m_pri.clearcoat = 0.12
			m_acc.albedo_color = Color(0.82, 0.10, 0.12, 1.0)
			m_cuff.albedo_color = Color(0.10, 0.22, 0.62, 1.0)
			m_led.albedo_color = Color(0.92, 0.94, 0.98, 1.0)
			m_led.emission = Color(0.75, 0.82, 0.92, 1.0)


func _reparent_fp_hands() -> void:
	var l_root: Node3D = _fp_left_rig.get("root") as Node3D
	var r_root: Node3D = _fp_right_rig.get("root") as Node3D
	if l_root == null or r_root == null:
		return

	var target_l: Node3D = _vr_left_mount if _vr_left_mount != null else _fp_hands_anchor
	var target_r: Node3D = _vr_right_mount if _vr_right_mount != null else _fp_hands_anchor

	if l_root.get_parent() != target_l:
		if l_root.get_parent() != null:
			l_root.get_parent().remove_child(l_root)
		target_l.add_child(l_root)
		l_root.transform = Transform3D.IDENTITY

	if r_root.get_parent() != target_r:
		if r_root.get_parent() != null:
			r_root.get_parent().remove_child(r_root)
		target_r.add_child(r_root)
		r_root.transform = Transform3D.IDENTITY


func _apply_suit_visibility() -> void:
	if not _active_suit.is_empty():
		var suit_root: Node3D = _active_suit.get("root") as Node3D
		if suit_root != null:
			suit_root.visible = not _is_first_person

	var l_root: Node3D = _fp_left_rig.get("root") as Node3D
	var r_root: Node3D = _fp_right_rig.get("root") as Node3D
	if l_root != null:
		l_root.visible = _is_first_person
	if r_root != null:
		r_root.visible = _is_first_person


func _update_fp_hands_animation(
	dt: float,
	horiz_speed: float,
	is_grounded: bool,
	is_swinging: bool,
	is_diving: bool,
	is_web_zipping: bool,
	left_web_active: bool,
	right_web_active: bool,
	combat_env: float,
	is_vr: bool
) -> void:
	for side in [-1, 1]:
		var is_left: bool = side < 0
		var rig: Dictionary = _fp_left_rig if is_left else _fp_right_rig
		var root: Node3D = rig.get("root") as Node3D
		if root == null:
			continue

		var web_on: bool = left_web_active if is_left else right_web_active
		var thwip_t: float = _thwip_timer_left if is_left else _thwip_timer_right
		var is_combat_arm: bool = combat_env > 0.01 and _combat_side == side

		var gesture: String = "relaxed"
		if is_combat_arm:
			gesture = "thwip" if _combat_is_web_shot else "fist"
		elif web_on or thwip_t > 0.01 or is_web_zipping:
			gesture = "thwip"
		elif is_diving:
			gesture = "open"
		elif is_grounded and horiz_speed > 5.0:
			gesture = "fist"

		if is_vr:
			# In VR, controller tracks real 6DoF hand pose directly; apply slight natural wrist offset
			root.position = Vector3(0.0, -0.018, 0.032)
			root.rotation = Vector3(-0.22, 0.0, 0.0)
		else:
			# 1st-Person cinematic viewmodel hand positioning (lower peripheral view, raises on swing/punch!)
			var s: float = float(side)
			var bob_x: float = cos(_stride_phase) * 0.018 * (1.0 if is_grounded and horiz_speed > 0.8 else 0.0)
			var bob_y: float = absf(sin(_stride_phase)) * 0.022 * (1.0 if is_grounded and horiz_speed > 0.8 else 0.0) + sin(_anim_time * 2.1 + s) * 0.006

			var t_pos: Vector3 = Vector3(s * 0.26 + bob_x, -0.24 + bob_y, -0.32)
			var t_rot: Vector3 = Vector3(0.16, -s * 0.18, s * 0.12)

			if is_combat_arm:
				if _combat_is_web_shot:
					t_pos = Vector3(s * 0.18, -0.10, -0.40 - 0.08 * combat_env)
					t_rot = Vector3(0.38, -s * 0.12, s * 0.10)
				else:
					t_pos = Vector3(s * 0.14, -0.12, -0.34 - 0.22 * combat_env)
					t_rot = Vector3(0.05, -s * 0.22, -s * 0.35 * combat_env)
			elif web_on or is_web_zipping:
				t_pos = Vector3(s * 0.21, -0.08, -0.38)
				t_rot = Vector3(0.46, -s * 0.16, s * 0.14)
			elif is_swinging:
				t_pos = Vector3(s * 0.28, -0.22, -0.33)
				t_rot = Vector3(0.24, -s * 0.20, s * 0.20)
			elif is_diving:
				t_pos = Vector3(s * 0.30, -0.26, -0.28)
				t_rot = Vector3(-0.24, -s * 0.24, s * 0.26)

			var k: float = 1.0 - exp(-16.0 * dt)
			root.position = root.position.lerp(t_pos, k)
			root.rotation = root.rotation.lerp(t_rot, k)

		# Animate articulated 5 fingers into crisp THWIP / fist / open pose!
		var curls: Dictionary = _get_finger_curls(gesture)
		var fingers: Dictionary = rig.get("fingers", {})
		for fname in ["index", "middle", "ring", "pinky"]:
			if not fingers.has(fname):
				continue
			var joints: Array = fingers[fname]
			var c: float = float(curls.get(fname, 0.25))
			var k_f: float = 1.0 - exp(-22.0 * dt)
			if joints.size() >= 1:
				var j1: Node3D = joints[0] as Node3D
				j1.rotation.x = lerpf(j1.rotation.x, -c * 0.85, k_f)
			if joints.size() >= 2:
				var j2: Node3D = joints[1] as Node3D
				j2.rotation.x = lerpf(j2.rotation.x, -c * 0.95, k_f)


# =============================================================================
# MATH & UTILITY HELPERS
# =============================================================================

func _get_combat_envelope() -> float:
	if _combat_timer <= 0.0 or _combat_duration <= 0.001:
		return 0.0
	var u: float = clampf(1.0 - (_combat_timer / _combat_duration), 0.0, 1.0)
	return smoothstep(0.0, 0.18, u) * (1.0 - smoothstep(0.58, 1.0, u))


func _get_finger_curls(mode: String) -> Dictionary:
	match mode:
		"thwip":
			# Iconic 2-finger web-shooter THWIP: middle & ring folded to palm, index & pinky extended!
			return {"thumb": 0.24, "index": -0.08, "middle": 1.48, "ring": 1.52, "pinky": -0.08}
		"fist":
			return {"thumb": 0.85, "index": 1.42, "middle": 1.48, "ring": 1.50, "pinky": 1.45}
		"grip":
			return {"thumb": 0.72, "index": 1.24, "middle": 1.32, "ring": 1.35, "pinky": 1.28}
		"open":
			return {"thumb": 0.08, "index": 0.12, "middle": 0.14, "ring": 0.16, "pinky": 0.14}
		_:
			return {"thumb": 0.24, "index": 0.28, "middle": 0.36, "ring": 0.44, "pinky": 0.50}


func _euler_hero(pitch_x: float, yaw_y: float, roll_z: float) -> Quaternion:
	return Basis.from_euler(Vector3(pitch_x, yaw_y, roll_z), EULER_ORDER_YXZ).get_rotation_quaternion().normalized()


func _basis_from_forward_up(fwd: Vector3, up: Vector3) -> Basis:
	var f: Vector3 = fwd.normalized() if fwd.length_squared() > 1e-6 else Vector3.FORWARD
	var u: Vector3 = up.normalized() if up.length_squared() > 1e-6 else Vector3.UP
	if absf(f.dot(u)) > 0.992:
		u = Vector3.RIGHT if absf(f.dot(Vector3.RIGHT)) < 0.9 else Vector3.BACK
	var right: Vector3 = f.cross(u).normalized()
	var true_up: Vector3 = right.cross(f).normalized()
	return Basis(right, true_up, -f).orthonormalized()


func _shortest_arc_quat(from_dir: Vector3, to_dir: Vector3) -> Quaternion:
	var a: Vector3 = from_dir.normalized()
	var b: Vector3 = to_dir.normalized()
	var d: float = a.dot(b)
	if d > 0.9995:
		return Quaternion.IDENTITY
	if d < -0.9995:
		var perp: Vector3 = a.cross(Vector3.UP)
		if perp.length_squared() < 0.01:
			perp = a.cross(Vector3.FORWARD)
		return Quaternion(perp.normalized(), PI)
	return Quaternion(a, b).normalized()


func _find_skeleton_recursive(node: Node) -> Skeleton3D:
	if node is Skeleton3D:
		return node as Skeleton3D
	for child in node.get_children():
		var found: Skeleton3D = _find_skeleton_recursive(child)
		if found != null:
			return found
	return null


func _collect_meshes(node: Node, out: Array[MeshInstance3D]) -> void:
	if node is MeshInstance3D:
		out.append(node as MeshInstance3D)
	for child in node.get_children():
		_collect_meshes(child, out)


func _compute_relative_transform(node: Node3D, ancestor: Node3D) -> Transform3D:
	var xf: Transform3D = Transform3D.IDENTITY
	var cur: Node = node
	while cur != null and cur != ancestor:
		if cur is Node3D:
			xf = (cur as Node3D).transform * xf
		cur = cur.get_parent()
	return xf


func _compute_relative_basis(node: Node3D, ancestor: Node3D) -> Basis:
	var xf: Transform3D = _compute_relative_transform(node, ancestor)
	return xf.basis.orthonormalized()
