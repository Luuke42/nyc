class_name SpiderController
extends Node3D
## Insomniac-Style Physics-Based Web-Swinging, Full Vertical/Horizontal Wall-Running,
## Web-Zip, Dive-Bomb Slingshot, Combat & Native OpenXR VR Player Controller
## for Super Hero New York v3.0.0 (Native Godot 4.8).

const HeroAnimatorScript := preload("res://godot/scripts/player/hero_animator.gd")

# Traversal & pendulum physics constants (tuned for 1:1 Manhattan scale)
const GRAVITY: float = 26.0
const DIVE_GRAVITY_MULT: float = 2.15
const DIVE_MAX_SPEED: float = 72.0
const PLAYER_RADIUS: float = 0.42
const PLAYER_HEIGHT: float = 1.78
const EYE_HEIGHT_1P: float = 1.62
const FIXED_SUBSTEP: float = 1.0 / 120.0
const MAX_SUBSTEPS: int = 6

const WALK_SPEED: float = 7.8
const RUN_SPEED: float = 11.4
const SPRINT_SPEED: float = 15.2
const JUMP_VELOCITY: float = 15.8

const WALL_VERT_SPEED: float = 20.5
const WALL_HORIZ_SPEED: float = 19.0
const WALL_STRIDE_STEP_M: float = 1.75

const WEB_ZIP_SPEED: float = 42.0
const WEB_ZIP_BURST_SPEED: float = 35.0
const MAX_ZIP_CHARGES: int = 2
const SWING_MIN_ROPE: float = 6.0
const SWING_MAX_ROPE: float = 124.0
const STREET_SKIM_CLEARANCE: float = 2.8

const CAM_3P_BASE_FOV: float = 72.0
const CAM_3P_MAX_FOV: float = 96.0
const CAM_1P_BASE_FOV: float = 78.0
const CAM_1P_MAX_FOV: float = 96.0
const MOUSE_SENSITIVITY: float = 0.0024

# Public references (also compatible with main_manhattan.gd reflective wiring)
var world: Node = null:
	set(value):
		world = value
		_world = value
var enemy_manager: Node = null:
	set(value):
		enemy_manager = value
		_enemy_manager = value

var velocity: Vector3 = Vector3.ZERO
var anchor_ready: bool = false

# Internal references
var _world: Node = null
var _enemy_manager: Node = null
var _hero_animator: HeroAnimatorScript = null

# Cameras & OpenXR VR Rig
var _camera_3p: Camera3D = null
var _camera_1p: Camera3D = null
var _xr_origin: XROrigin3D = null
var _xr_camera: XRCamera3D = null
var _xr_left_ctrl: XRController3D = null
var _xr_right_ctrl: XRController3D = null

# Core kinematics & orientation
var _pos: Vector3 = Vector3(28.0, 215.0, 42.0)
var _yaw: float = PI + 0.12
var _pitch: float = -0.14
var _is_grounded: bool = false
var _is_wall_running: bool = false
var _is_diving: bool = false
var _is_web_zipping: bool = false
var _coyote_timer: float = 0.0
var _last_landing_impact: float = 0.0
var _ground_y: float = 2.0

# Wall-running state
var _wall_normal: Vector3 = Vector3.BACK
var _wall_top_y: float = 0.0
var _wall_vertical: bool = true
var _wall_detach_cooldown: float = 0.0
var _wall_step_accum: float = 0.0

# Dual-slot web-swinging state (0 = left, 1 = right)
var _webs: Array[Dictionary] = []
var _last_swing_side: int = -1
var _dive_energy: float = 0.0
var _pending_slingshot: float = 0.0
var _zip_charges: int = MAX_ZIP_CHARGES
var _zip_target: Vector3 = Vector3.ZERO
var _zip_is_perch: bool = false
var _zip_timer: float = 0.0
var _web_shot_tracer_timer: float = 0.0
var _web_shot_tracer_end: Vector3 = Vector3.ZERO
var _web_shot_tracer_side: int = 1

# Camera smoothing state
var _cam_pos_smooth: Vector3 = Vector3.ZERO
var _cam_look_smooth: Vector3 = Vector3.ZERO
var _cam_roll_smooth: float = 0.0
var _cam_fov_smooth: float = CAM_3P_BASE_FOV
var _cam_initialized: bool = false

# Input latches (PC)
var _lmb_held: bool = false
var _lmb_just_pressed: bool = false
var _lmb_just_released: bool = false
var _rmb_just_pressed: bool = false
var _jump_just_pressed: bool = false
var _zip_just_pressed: bool = false
var _punch_just_pressed: bool = false
var _web_shot_just_pressed: bool = false
var _combat_side_toggle: int = 1
var _combat_cooldown: float = 0.0
var _lateral_steer_smooth: float = 0.0
var _swing_intensity_smooth: float = 0.0
var _anchor_probe_timer: float = 0.0

# OpenXR VR tracking & haptics state
var _vr_trig_prev: Array[bool] = [false, false]
var _vr_grip_prev: Array[bool] = [false, false]
var _vr_a_prev: bool = false
var _vr_b_prev: bool = false
var _vr_snap_latched: bool = false
var _vr_hand_prev_local: Array[Vector3] = [Vector3.ZERO, Vector3.ZERO]
var _vr_hand_local_vel: Array[Vector3] = [Vector3.ZERO, Vector3.ZERO]
var _vr_hand_valid: Array[bool] = [false, false]
var _vr_punch_cd: Array[float] = [0.0, 0.0]

# Automated QA verification showcase lock
var _showcase_pose: String = ""
var _showcase_anchor: Vector3 = Vector3.ZERO


func _ready() -> void:
	_webs = [
		_make_web_slot(-1),
		_make_web_slot(1),
	]

	# 1. Procedural 50-Bone Hero Animator (child at feet local origin)
	_hero_animator = HeroAnimatorScript.new()
	_hero_animator.name = "HeroAnimator"
	add_child(_hero_animator)

	# 2. Third-Person Insomniac Chase Camera (top_level for silky world-space smoothing & wall spring)
	_camera_3p = Camera3D.new()
	_camera_3p.name = "ThirdPersonCamera"
	_camera_3p.top_level = true
	_camera_3p.fov = CAM_3P_BASE_FOV
	_camera_3p.near = 0.10
	_camera_3p.far = 22000.0
	add_child(_camera_3p)

	# 3. First-Person True Eye-Height Camera
	_camera_1p = Camera3D.new()
	_camera_1p.name = "FirstPersonCamera"
	_camera_1p.top_level = true
	_camera_1p.fov = CAM_1P_BASE_FOV
	_camera_1p.near = 0.06
	_camera_1p.far = 22000.0
	add_child(_camera_1p)

	# 4. Native OpenXR VR Rig (XROrigin3D + XRCamera3D + Left & Right XRController3D)
	_xr_origin = XROrigin3D.new()
	_xr_origin.name = "XROrigin3D"
	_xr_origin.top_level = true
	add_child(_xr_origin)

	_xr_camera = XRCamera3D.new()
	_xr_camera.name = "XRCamera3D"
	_xr_camera.near = 0.06
	_xr_camera.far = 22000.0
	_xr_origin.add_child(_xr_camera)

	_xr_left_ctrl = XRController3D.new()
	_xr_left_ctrl.name = "LeftHandController"
	_xr_left_ctrl.tracker = &"left_hand"
	_xr_left_ctrl.pose = &"aim"
	_xr_origin.add_child(_xr_left_ctrl)

	_xr_right_ctrl = XRController3D.new()
	_xr_right_ctrl.name = "RightHandController"
	_xr_right_ctrl.tracker = &"right_hand"
	_xr_right_ctrl.pose = &"aim"
	_xr_origin.add_child(_xr_right_ctrl)

	if XRManager != null:
		XRManager.register_controllers(_xr_left_ctrl, _xr_right_ctrl)
		if not XRManager.vr_state_changed.is_connected(_on_vr_state_changed):
			XRManager.vr_state_changed.connect(_on_vr_state_changed)

	if GameState != null:
		if not GameState.camera_mode_changed.is_connected(_on_camera_mode_changed):
			GameState.camera_mode_changed.connect(_on_camera_mode_changed)
		if not GameState.teleport_requested.is_connected(_on_teleport_requested):
			GameState.teleport_requested.connect(_on_teleport_requested)
		_pos = GameState.player_position
		_yaw = GameState.player_yaw

	global_position = _pos
	_apply_camera_mode(GameState.camera_mode if GameState != null else GameState.CameraMode.THIRD_PERSON)


# =============================================================================
# PUBLIC API
# =============================================================================

func setup(world_ref: Node, enemy_mgr_ref: Node = null) -> void:
	world = world_ref
	_world = world_ref
	if enemy_mgr_ref != null:
		enemy_manager = enemy_mgr_ref
		_enemy_manager = enemy_mgr_ref
	_ground_y = _world_get_ground_height(_pos.x, _pos.z)


func teleport_to(pos: Vector3, yaw: float) -> void:
	if not pos.is_finite():
		return
	_pos = pos
	_yaw = wrapf(yaw, -PI, PI) if is_finite(yaw) else 0.0
	_pitch = -0.14
	velocity = Vector3.ZERO
	_is_wall_running = false
	_is_diving = false
	_is_web_zipping = false
	_dive_energy = 0.0
	_pending_slingshot = 0.0
	_zip_charges = MAX_ZIP_CHARGES
	_wall_detach_cooldown = 0.0
	_release_all_webs(false)

	# Snap cleanly onto roof or ground if spawned within 2.5m of surface
	_ground_y = _world_get_ground_height(_pos.x, _pos.z)
	var surf: Dictionary = _world_get_surface_height(_pos.x, _pos.z, _pos.y)
	var surf_h: float = float(surf.get("height", _ground_y))
	if _pos.y <= surf_h + 2.2:
		_pos.y = surf_h
		_is_grounded = true
	else:
		_is_grounded = false

	global_position = _pos
	_cam_initialized = false
	_sync_cameras_immediate()
	_sync_game_state(0.016)


func get_active_camera() -> Camera3D:
	var mode: int = GameState.camera_mode if GameState != null else GameState.CameraMode.THIRD_PERSON
	if mode == GameState.CameraMode.VR and _xr_camera != null:
		return _xr_camera
	if mode == GameState.CameraMode.FIRST_PERSON and _camera_1p != null:
		return _camera_1p
	return _camera_3p


func is_anchor_ready() -> bool:
	return anchor_ready


func start_demo_swing() -> void:
	_last_swing_side = 1
	var fwd: Vector3 = _get_horizontal_forward()
	if velocity.length() < 16.0:
		velocity = fwd * 28.0 + Vector3(0.0, -3.5, 0.0)
	_is_grounded = false
	_start_web_swing(1, _pos + Vector3(0.0, 1.35, 0.0), fwd)


func stop_swing() -> void:
	_release_all_webs(false)


func set_verify_showcase(pose: String) -> void:
	var p: String = pose.strip_edges().to_lower()
	if p == "" or p == "clear":
		_showcase_pose = ""
		_release_all_webs(false)
		return

	_showcase_pose = p
	_release_all_webs(false)
	_is_wall_running = false
	_is_diving = false
	_is_web_zipping = false

	var fwd: Vector3 = _get_horizontal_forward()
	var right: Vector3 = _get_horizontal_right()

	match p:
		"midtown_swing":
			_is_grounded = false
			velocity = fwd * 29.0 + Vector3(0.0, 5.5, 0.0)
			# Query a real Manhattan skyscraper anchor ahead-right, or place crisp canyon anchor
			var q: Dictionary = _world_find_web_anchor(_pos + Vector3(0.0, 1.4, 0.0), fwd, 1.0, 115.0)
			if bool(q.get("found", false)):
				_showcase_anchor = q.get("point", Vector3.ZERO) as Vector3
			else:
				_showcase_anchor = _pos + fwd * 18.0 + right * 10.0 + Vector3(0.0, 32.0, 0.0)
			var w: Dictionary = _webs[1]
			w["active"] = true
			w["anchor"] = _showcase_anchor
			w["rope_length"] = (_showcase_anchor - _pos).length()
			w["target_rope_length"] = w["rope_length"]
			w["tension"] = 0.96
			w["age"] = 0.45
			_last_swing_side = 1
			_update_showcase_frame(true)

		"street_walk":
			var surf: Dictionary = _world_get_surface_height(_pos.x, _pos.z, _pos.y + 4.0)
			_pos.y = float(surf.get("height", _world_get_ground_height(_pos.x, _pos.z)))
			global_position = _pos
			_is_grounded = true
			velocity = fwd * 4.4
			_update_showcase_frame(true)

		"wall_run":
			# Probe nearby skyscraper facade so Spider-Man hugs a real Midtown tower!
			var wall_n: Vector3 = -fwd
			var found_wall: bool = false
			if _world != null and _world.has_method("resolve_horizontal_building_collision"):
				for dir_probe in [fwd, right, -right, -fwd]:
					for dist_m in [1.5, 4.0, 8.0, 14.0]:
						var test_p: Vector3 = _pos + (dir_probe as Vector3) * float(dist_m)
						var col: Dictionary = _world_resolve_collision(test_p, PLAYER_RADIUS, PLAYER_HEIGHT)
						if bool(col.get("hit_wall", false)):
							_pos = col.get("pos", test_p) as Vector3
							var wn: Vector3 = col.get("wall_normal", wall_n) as Vector3
							if wn.length_squared() > 0.01:
								wall_n = wn.normalized()
							_wall_top_y = float(col.get("wall_top_y", _pos.y + 60.0))
							found_wall = true
							break
					if found_wall:
						break
			global_position = _pos
			_is_grounded = false
			_is_wall_running = true
			_wall_normal = wall_n
			_wall_vertical = true
			velocity = Vector3(0.0, 19.5, 0.0)
			_update_showcase_frame(true)


# =============================================================================
# INPUT & CAMERA MODE HOOKS
# =============================================================================

func _on_camera_mode_changed(mode: int) -> void:
	_apply_camera_mode(mode)


func _on_vr_state_changed(active: bool) -> void:
	if active:
		_apply_camera_mode(GameState.CameraMode.VR)
	else:
		var mode: int = GameState.camera_mode if GameState != null else GameState.CameraMode.THIRD_PERSON
		if mode == GameState.CameraMode.VR:
			mode = GameState.CameraMode.THIRD_PERSON
		_apply_camera_mode(mode)


func _on_teleport_requested(pos: Vector3, yaw: float, _district: String) -> void:
	teleport_to(pos, yaw)


func _apply_camera_mode(mode: int) -> void:
	if _camera_3p == null or _camera_1p == null or _xr_camera == null:
		return

	var is_vr: bool = (mode == GameState.CameraMode.VR) and (XRManager != null and XRManager.is_vr_active())
	if is_vr:
		_camera_3p.current = false
		_camera_1p.current = false
		_xr_camera.current = true
		if _hero_animator != null:
			_hero_animator.set_first_person_mode(true)
			_hero_animator.set_vr_hand_mounts(_xr_left_ctrl, _xr_right_ctrl)
	elif mode == GameState.CameraMode.FIRST_PERSON:
		_camera_3p.current = false
		_xr_camera.current = false
		_camera_1p.current = true
		if _hero_animator != null:
			_hero_animator.set_vr_hand_mounts(null, null)
			_hero_animator.attach_fp_hands_to_camera(_camera_1p)
			_hero_animator.set_first_person_mode(true)
	else:
		_camera_1p.current = false
		_xr_camera.current = false
		_camera_3p.current = true
		if _hero_animator != null:
			_hero_animator.set_vr_hand_mounts(null, null)
			_hero_animator.set_first_person_mode(false)

	_cam_initialized = false
	_sync_cameras_immediate()


func _unhandled_input(event: InputEvent) -> void:
	if GameState != null and GameState.menu_open:
		return
	if XRManager != null and XRManager.is_vr_active():
		return

	if event is InputEventMouseMotion:
		if Input.mouse_mode == Input.MOUSE_MODE_CAPTURED:
			var mm: InputEventMouseMotion = event as InputEventMouseMotion
			_yaw = wrapf(_yaw - mm.relative.x * MOUSE_SENSITIVITY, -PI, PI)
			_pitch = clampf(_pitch - mm.relative.y * MOUSE_SENSITIVITY, -1.24, 1.32)

	elif event is InputEventMouseButton:
		var mb: InputEventMouseButton = event as InputEventMouseButton
		if mb.button_index == MOUSE_BUTTON_LEFT:
			if mb.pressed:
				var in_auto: bool = GameState != null and (not GameState.verify_shots_dir.is_empty() or GameState.benchmark_mode)
				if not in_auto and Input.mouse_mode != Input.MOUSE_MODE_CAPTURED:
					Input.mouse_mode = Input.MOUSE_MODE_CAPTURED
				if not _lmb_held:
					_lmb_just_pressed = true
				_lmb_held = true
			else:
				if _lmb_held:
					_lmb_just_released = true
				_lmb_held = false
		elif mb.button_index == MOUSE_BUTTON_RIGHT and mb.pressed:
			_rmb_just_pressed = true

	elif event is InputEventKey:
		var ke: InputEventKey = event as InputEventKey
		if ke.pressed and not ke.echo:
			if ke.is_action_pressed("jump") or ke.keycode == KEY_SPACE:
				_jump_just_pressed = true
			elif ke.is_action_pressed("web_zip") or ke.keycode == KEY_E:
				_zip_just_pressed = true
			elif ke.is_action_pressed("combat_attack") or ke.keycode == KEY_F:
				_punch_just_pressed = true
			elif ke.is_action_pressed("web_shot") or ke.keycode == KEY_Q:
				_web_shot_just_pressed = true


# =============================================================================
# CORE SIMULATION & FRAME LOOP
# =============================================================================

func _physics_process(delta: float) -> void:
	var dt: float = clampf(delta, 0.0005, 0.05)

	if not _showcase_pose.is_empty():
		_update_showcase_frame(false)
		_sync_game_state(dt)
		return

	if GameState != null and GameState.menu_open:
		_clear_input_latches()
		return

	var is_vr: bool = (XRManager != null and XRManager.is_vr_active())
	if _combat_cooldown > 0.0:
		_combat_cooldown = maxf(0.0, _combat_cooldown - dt)
	if _web_shot_tracer_timer > 0.0:
		_web_shot_tracer_timer = maxf(0.0, _web_shot_tracer_timer - dt)

	# 1. Gather movement & ability inputs (Desktop or Native OpenXR VR)
	var move_in: Vector2 = Vector2.ZERO
	var sprint_dive_held: bool = false
	if is_vr:
		var vr_in: Dictionary = _poll_vr_inputs(dt)
		move_in = vr_in.get("move", Vector2.ZERO) as Vector2
		sprint_dive_held = bool(vr_in.get("sprint", false))
	else:
		move_in = _poll_pc_movement()
		sprint_dive_held = _is_action_down("sprint_dive", KEY_SHIFT)
		_handle_pc_actions()

	_lateral_steer_smooth = lerpf(_lateral_steer_smooth, move_in.x, 1.0 - exp(-10.0 * dt))

	# 2. Substepped 120Hz Insomniac Traversal & Pendulum Simulation
	var steps: int = clampi(int(ceil(dt / FIXED_SUBSTEP)), 1, MAX_SUBSTEPS)
	var sub_dt: float = dt / float(steps)
	for _s in range(steps):
		_step_physics(sub_dt, move_in, sprint_dive_held, is_vr)

	_clear_input_latches()

	# 3. Sync world transform, cameras, hero skeleton & 3D catenary silk lines
	global_position = _pos
	_update_cameras(dt, is_vr)
	_update_hero_and_webs(dt, is_vr, false)

	# 4. Periodic O(1) anchor readiness probe for HUD indicator
	_anchor_probe_timer -= dt
	if _anchor_probe_timer <= 0.0:
		_anchor_probe_timer = 0.14
		var fwd_aim: Vector3 = _get_aim_forward(is_vr)
		var q: Dictionary = _world_find_web_anchor(_pos + Vector3(0.0, 1.4, 0.0), fwd_aim, float(-_last_swing_side), 115.0)
		anchor_ready = bool(q.get("found", false)) or _pos.y > _ground_y + 12.0

	# 5. Publish telemetry to GameState every frame
	_sync_game_state(dt)


# =============================================================================
# PC & OPENXR VR INPUT PROCESSING
# =============================================================================

func _poll_pc_movement() -> Vector2:
	var mx: float = 0.0
	var mz: float = 0.0
	if _is_action_down("move_right", KEY_D):
		mx += 1.0
	if _is_action_down("move_left", KEY_A):
		mx -= 1.0
	if _is_action_down("move_forward", KEY_W):
		mz += 1.0
	if _is_action_down("move_backward", KEY_S):
		mz -= 1.0
	var v: Vector2 = Vector2(mx, mz)
	if v.length_squared() > 1.0:
		v = v.normalized()
	return v


func _handle_pc_actions() -> void:
	var aim_dir: Vector3 = _get_aim_forward(false)
	var chest: Vector3 = _pos + Vector3(0.0, 1.35, 0.0)

	# LMB Hold -> Insomniac Web-Swinging (alternating left/right arm!)
	if _lmb_just_pressed:
		_last_swing_side = -_last_swing_side
		var slot: int = 0 if _last_swing_side < 0 else 1
		_release_all_webs(false)
		_start_web_swing(slot, chest, aim_dir)
	elif _lmb_just_released:
		if _has_any_active_web():
			_release_all_webs(true)

	# E or RMB -> Web-Zip toward rooftop/ledge or mid-air directional zip!
	if _zip_just_pressed or _rmb_just_pressed:
		_trigger_web_zip(chest, aim_dir)

	# Space -> Jump / Apex Swing Release Launch / Wall-Kick!
	if _jump_just_pressed:
		_trigger_jump_or_launch()

	# F -> Superhero Combat Punch / Web-Strike Lunge
	if _punch_just_pressed and _combat_cooldown <= 0.0:
		_combat_side_toggle = -_combat_side_toggle
		_trigger_punch(chest, aim_dir, _combat_side_toggle)

	# Q -> Quick Web-Shot
	if _web_shot_just_pressed and _combat_cooldown <= 0.0:
		_combat_side_toggle = -_combat_side_toggle
		_trigger_web_shot(chest, aim_dir, _combat_side_toggle)


func _poll_vr_inputs(dt: float) -> Dictionary:
	var move_vec: Vector2 = Vector2.ZERO
	var sprint_flag: bool = false

	if _xr_left_ctrl == null or _xr_right_ctrl == null:
		return {"move": move_vec, "sprint": sprint_flag}

	# Left Thumbstick -> walk / air-steer / wall-run
	var l_stick: Vector2 = _xr_left_ctrl.get_vector2("primary")
	if l_stick.length() > 0.14:
		move_vec = Vector2(clampf(l_stick.x, -1.0, 1.0), clampf(l_stick.y, -1.0, 1.0))
		if move_vec.length() > 0.85:
			sprint_flag = true

	# Right Thumbstick -> crisp 35-deg snap turn with deadzone latch
	var r_stick: Vector2 = _xr_right_ctrl.get_vector2("primary")
	if absf(r_stick.x) > 0.62:
		if not _vr_snap_latched:
			_vr_snap_latched = true
			_yaw = wrapf(_yaw - signf(r_stick.x) * deg_to_rad(35.0), -PI, PI)
			if XRManager != null:
				XRManager.pulse_haptic("right", 0.18, 0.03)
	elif absf(r_stick.x) < 0.28:
		_vr_snap_latched = false

	# Track rig-relative hand velocities for physical pull-pumping AND VR melee punching!
	var ctrls: Array[XRController3D] = [_xr_left_ctrl, _xr_right_ctrl]
	var side_names: Array[String] = ["left", "right"]

	for i in range(2):
		if _vr_punch_cd[i] > 0.0:
			_vr_punch_cd[i] = maxf(0.0, _vr_punch_cd[i] - dt)
		var c: XRController3D = ctrls[i]
		var s_name: String = side_names[i]
		var side_sign: int = -1 if i == 0 else 1

		if not c.get_is_active():
			_vr_hand_valid[i] = false
			_vr_hand_local_vel[i] = Vector3.ZERO
			continue

		# Rig-local controller position (immune to player world speed!)
		var local_p: Vector3 = c.position
		if _vr_hand_valid[i]:
			var raw_v: Vector3 = (local_p - _vr_hand_prev_local[i]) / maxf(dt, 0.004)
			if raw_v.length() > 14.0:
				raw_v = raw_v.normalized() * 14.0
			_vr_hand_local_vel[i] = _vr_hand_local_vel[i].lerp(raw_v, 1.0 - exp(-22.0 * dt))
		else:
			_vr_hand_valid[i] = true
			_vr_hand_local_vel[i] = Vector3.ZERO
		_vr_hand_prev_local[i] = local_p

		var hand_origin: Vector3 = c.global_position
		var hand_aim: Vector3 = (-c.global_transform.basis.z).normalized()

		# Dual-Hand Independent Trigger Web-Swinging!
		var trig_val: float = c.get_float("trigger")
		var trig_down: bool = trig_val > 0.45 or c.is_button_pressed("trigger_click")
		if trig_down and not _vr_trig_prev[i]:
			_last_swing_side = side_sign
			_start_web_swing(i, hand_origin, hand_aim)
			if XRManager != null:
				XRManager.pulse_haptic(s_name, 0.55, 0.08)
		elif not trig_down and _vr_trig_prev[i]:
			if bool(_webs[i]["active"]):
				_release_web_slot(i, true)
				if XRManager != null:
					XRManager.pulse_haptic(s_name, 0.35, 0.05)
		_vr_trig_prev[i] = trig_down

		# Physical VR Pull-Back Swing Boost!
		if bool(_webs[i]["active"]):
			var anchor: Vector3 = _webs[i]["anchor"] as Vector3
			var to_anchor_world: Vector3 = (anchor - hand_origin).normalized()
			var hand_vel_world: Vector3 = _xr_origin.global_transform.basis * _vr_hand_local_vel[i]
			var pull_spd: float = -hand_vel_world.dot(to_anchor_world)
			if pull_spd > 0.65:
				var boost_dir: Vector3 = _get_horizontal_forward()
				velocity += boost_dir * minf(pull_spd * 13.5 * dt, 12.0 * dt)
				velocity.y += minf(pull_spd * 4.5 * dt, 4.0 * dt)
				if XRManager != null:
					XRManager.pulse_haptic(s_name, clampf(pull_spd * 0.14, 0.1, 0.45), 0.03)

		# Grip -> Web-Zip along controller aim!
		var grip_val: float = c.get_float("grip")
		var grip_down: bool = grip_val > 0.55 or c.is_button_pressed("grip_click")
		if grip_down and not _vr_grip_prev[i]:
			_trigger_web_zip(hand_origin, hand_aim)
			if XRManager != null:
				XRManager.pulse_haptic(s_name, 0.72, 0.10)
		_vr_grip_prev[i] = grip_down

		# Fast Physical VR Hand Movement -> Melee Superhero Punch!
		var hand_spd: float = _vr_hand_local_vel[i].length()
		if hand_spd > 2.35 and _vr_punch_cd[i] <= 0.0 and not bool(_webs[i]["active"]):
			var punch_dir: Vector3 = (_xr_origin.global_transform.basis * _vr_hand_local_vel[i]).normalized()
			if punch_dir.dot(hand_aim) > 0.20:
				_vr_punch_cd[i] = 0.34
				_trigger_punch(hand_origin, punch_dir, side_sign)
				if XRManager != null:
					XRManager.pulse_haptic(s_name, 0.88, 0.11, 185.0)

	# Right A button -> Jump / Apex Release Launch / Wall-Kick
	var a_down: bool = _xr_right_ctrl.is_button_pressed("ax_button")
	if a_down and not _vr_a_prev:
		_trigger_jump_or_launch()
		if XRManager != null:
			XRManager.pulse_haptic("right", 0.40, 0.06)
	_vr_a_prev = a_down

	# Right B button -> Quick Web-Shot
	var b_down: bool = _xr_right_ctrl.is_button_pressed("by_button")
	if b_down and not _vr_b_prev and _combat_cooldown <= 0.0:
		var r_orig: Vector3 = _xr_right_ctrl.global_position
		var r_aim: Vector3 = (-_xr_right_ctrl.global_transform.basis.z).normalized()
		_trigger_web_shot(r_orig, r_aim, 1)
		if XRManager != null:
			XRManager.pulse_haptic("right", 0.62, 0.07)
	_vr_b_prev = b_down

	return {"move": move_vec, "sprint": sprint_flag}


# =============================================================================
# INSOMNIAC TRAVERSAL PHYSICS (120HZ SUBSTEPPED)
# =============================================================================

func _step_physics(dt: float, move_in: Vector2, sprint_dive_held: bool, is_vr: bool) -> void:
	if _wall_detach_cooldown > 0.0:
		_wall_detach_cooldown = maxf(0.0, _wall_detach_cooldown - dt)
	if _is_grounded:
		_coyote_timer = 0.12
	elif _coyote_timer > 0.0:
		_coyote_timer = maxf(0.0, _coyote_timer - dt)

	_ground_y = _world_get_ground_height(_pos.x, _pos.z)

	# Update age on active web lines
	for w in _webs:
		if bool(w["active"]):
			w["age"] = float(w["age"]) + dt

	# -------------------------------------------------------------------------
	# MODE A: WEB-ZIP ROCKET PULL
	# -------------------------------------------------------------------------
	if _is_web_zipping:
		_zip_timer -= dt
		if _zip_is_perch:
			var to_t: Vector3 = _zip_target - _pos
			var d: float = to_t.length()
			if d < 2.2 or _zip_timer <= 0.0:
				_is_web_zipping = false
				_release_all_webs(false)
				# Graceful perch arrival / vault onto rooftop
				velocity = _get_horizontal_forward() * 9.5 + Vector3(0.0, 6.2, 0.0)
			else:
				velocity = (to_t / d) * WEB_ZIP_SPEED
				_pos += velocity * dt
				_resolve_buildings_and_ground(dt, move_in, sprint_dive_held, false)
				return
		else:
			# Mid-air forward burst
			velocity.y -= GRAVITY * 0.35 * dt
			_pos += velocity * dt
			if _zip_timer <= 0.0:
				_is_web_zipping = false
				_release_all_webs(false)
			_resolve_buildings_and_ground(dt, move_in, sprint_dive_held, true)
			return

	# -------------------------------------------------------------------------
	# MODE B: FULL VERTICAL & HORIZONTAL SKYSCRAPER WALL-RUNNING
	# -------------------------------------------------------------------------
	if _is_wall_running:
		_step_wall_run(dt, move_in, sprint_dive_held, is_vr)
		return

	# -------------------------------------------------------------------------
	# MODE C: INSOMNIAC PENDULUM WEB-SWINGING
	# -------------------------------------------------------------------------
	if _has_any_active_web():
		_is_diving = false
		_is_grounded = false
		_step_web_swing(dt, move_in, is_vr)
		_resolve_buildings_and_ground(dt, move_in, sprint_dive_held, true)
		return

	# -------------------------------------------------------------------------
	# MODE D: GROUNDED LOCOMOTION vs AIRBORNE / DIVE BOMB
	# -------------------------------------------------------------------------
	var fwd: Vector3 = _get_horizontal_forward(is_vr)
	var right: Vector3 = _get_horizontal_right(is_vr)
	var wish_dir: Vector3 = fwd * move_in.y + right * move_in.x
	var wish_mag: float = minf(1.0, wish_dir.length())
	if wish_dir.length_squared() > 0.0001:
		wish_dir = wish_dir.normalized()

	if _is_grounded:
		_is_diving = false
		_dive_energy = maxf(0.0, _dive_energy - dt * 2.5)
		_zip_charges = MAX_ZIP_CHARGES
		var target_spd: float = (SPRINT_SPEED if sprint_dive_held else RUN_SPEED) * wish_mag
		var target_hv: Vector3 = wish_dir * target_spd
		var cur_hv: Vector3 = Vector3(velocity.x, 0.0, velocity.z)
		var accel_rate: float = 16.0 if wish_mag > 0.05 else 14.0
		var next_hv: Vector3 = cur_hv.lerp(target_hv, 1.0 - exp(-accel_rate * dt))
		velocity.x = next_hv.x
		velocity.z = next_hv.z
		velocity.y = 0.0
	else:
		# Dive Bomb when holding Shift while falling/airborne!
		var wants_dive: bool = sprint_dive_held and not is_vr and (_pos.y > _ground_y + 7.0)
		_is_diving = wants_dive
		if _is_diving:
			velocity.y = maxf(velocity.y - GRAVITY * DIVE_GRAVITY_MULT * dt, -DIVE_MAX_SPEED)
			_dive_energy = minf(1.0, _dive_energy + dt * 0.78)
			# Responsive aerodynamic dive steering
			if wish_mag > 0.05:
				velocity.x += wish_dir.x * 20.0 * dt
				velocity.z += wish_dir.z * 20.0 * dt
		else:
			velocity.y = maxf(velocity.y - GRAVITY * dt, -56.0)
			_dive_energy = maxf(0.0, _dive_energy - dt * 0.35)
			if wish_mag > 0.05:
				velocity.x += wish_dir.x * 16.0 * dt
				velocity.z += wish_dir.z * 16.0 * dt

		# Subtle quadratic air drag so top speed stays exhilarating yet controllable
		var h_spd: float = Vector2(velocity.x, velocity.z).length()
		if h_spd > 44.0:
			var drag: float = 1.0 - clampf((h_spd - 44.0) * 0.014 * dt, 0.0, 0.2)
			velocity.x *= drag
			velocity.z *= drag

	_pos += velocity * dt
	_resolve_buildings_and_ground(dt, move_in, sprint_dive_held, true)


func _step_web_swing(dt: float, move_in: Vector2, is_vr: bool) -> void:
	# 1. Gravity integration
	velocity.y -= GRAVITY * dt

	var fwd_h: Vector3 = _get_horizontal_forward(is_vr)
	var right_h: Vector3 = _get_horizontal_right(is_vr)

	# 2. Convert stored Dive-Bomb energy into thrilling Manhattan slingshot surge!
	if _pending_slingshot > 0.01:
		var release_chunk: float = minf(_pending_slingshot, dt * 1.4)
		_pending_slingshot -= release_chunk
		velocity += fwd_h * (release_chunk * 28.0)

	# 3. Solve taut pendulum radial constraint + tangential pump for each active web
	var chest_offset: Vector3 = Vector3(0.0, 1.15, 0.0)
	for w in _webs:
		if not bool(w["active"]):
			continue

		var anchor: Vector3 = w["anchor"] as Vector3
		var rope_len: float = float(w["rope_length"])
		var target_len: float = float(w["target_rope_length"])

		# Street-Skim Safety Auto-Reel: smoothly shortens rope so lowest arc grazes ~2.8m above street!
		var min_arc_y: float = anchor.y - rope_len - chest_offset.y
		var desired_floor_y: float = _ground_y + STREET_SKIM_CLEARANCE
		if min_arc_y < desired_floor_y:
			var needed_len: float = maxf(SWING_MIN_ROPE, anchor.y - chest_offset.y - desired_floor_y)
			rope_len = move_toward(rope_len, needed_len, 24.0 * dt)
		else:
			rope_len = move_toward(rope_len, target_len, 11.5 * dt)
		rope_len = clampf(rope_len, SWING_MIN_ROPE, SWING_MAX_ROPE)
		w["rope_length"] = rope_len

		var to_p: Vector3 = (_pos + chest_offset) - anchor
		var dist: float = to_p.length()
		if dist < 0.05:
			continue

		if dist >= rope_len:
			var radial: Vector3 = to_p / dist
			# Smooth bounded radial position clamp (zero jitter at 120Hz!)
			var excess: float = minf(dist - rope_len, 90.0 * dt)
			_pos -= radial * excess

			# Cancel outward radial velocity -> energy-preserving pendulum arc conversion!
			var v_rad: float = velocity.dot(radial)
			if v_rad > 0.0:
				velocity -= radial * v_rad

			# Tangential forward pump (Insomniac-feel heroic momentum through bottom of arc!)
			var tang_fwd: Vector3 = fwd_h - radial * fwd_h.dot(radial)
			if tang_fwd.length_squared() > 0.001:
				tang_fwd = tang_fwd.normalized()
				var spd: float = velocity.length()
				var bottom_factor: float = clampf(-radial.y, 0.25, 1.0)
				var pump_input: float = 0.72 + maxf(0.0, move_in.y) * 0.55
				var max_cruise: float = 44.0 + (_dive_energy * 20.0)
				if spd < max_cruise:
					var pump_accel: float = (18.5 * bottom_factor * pump_input) * (1.0 - clampf(spd / (max_cruise + 8.0), 0.0, 0.78))
					velocity += tang_fwd * (pump_accel * dt)

			# Smooth A/D lateral carving around Manhattan avenues!
			if absf(move_in.x) > 0.05:
				var tang_r: Vector3 = right_h - radial * right_h.dot(radial)
				if tang_r.length_squared() > 0.001:
					velocity += tang_r.normalized() * (move_in.x * 21.0 * dt)

			# Realistic silk tension (0.3 .. 1.0) drives taut web rendering
			var tang_spd_sq: float = velocity.length_squared()
			var centrip: float = tang_spd_sq / maxf(rope_len, 4.0)
			var grav_load: float = maxf(0.0, -radial.y * GRAVITY)
			w["tension"] = clampf((centrip + grav_load) / 36.0, 0.35, 1.0)
		else:
			w["tension"] = lerpf(float(w["tension"]), 0.22, 1.0 - exp(-8.0 * dt))

	# Cap extreme swing speed smoothly while keeping slingshots electrifying
	var total_spd: float = velocity.length()
	if total_spd > 68.0:
		velocity = velocity * (68.0 / total_spd)

	_pos += velocity * dt


func _step_wall_run(dt: float, move_in: Vector2, sprint_dive_held: bool, is_vr: bool) -> void:
	var wn: Vector3 = _wall_normal.normalized() if _wall_normal.length_squared() > 0.001 else Vector3.BACK
	var wall_right: Vector3 = Vector3.UP.cross(wn)
	if wall_right.length_squared() < 0.001:
		wall_right = Vector3.RIGHT
	else:
		wall_right = wall_right.normalized()

	var cam_fwd: Vector3 = _get_aim_forward(is_vr)
	var look_into_wall: float = -cam_fwd.dot(wn)
	var look_on_wall: Vector3 = cam_fwd - wn * cam_fwd.dot(wn)
	if look_on_wall.length_squared() > 0.001:
		look_on_wall = look_on_wall.normalized()
	else:
		look_on_wall = Vector3.UP

	var run_vel: Vector3 = Vector3.ZERO
	var speed_mult: float = 1.18 if sprint_dive_held else 1.0

	if move_in.y > 0.15:
		if look_into_wall > 0.45 or _pitch > 0.18:
			# Vertical Skyscraper Sprint Straight UP!
			_wall_vertical = true
			run_vel = Vector3.UP * (WALL_VERT_SPEED * speed_mult) + wall_right * (move_in.x * 8.5)
		else:
			# Horizontal / Diagonal Glass Canyon Wall-Run!
			var side_dir: Vector3 = Vector3(look_on_wall.x, 0.0, look_on_wall.z)
			if side_dir.length_squared() > 0.001:
				side_dir = side_dir.normalized()
			else:
				side_dir = wall_right
			var climb_y: float = clampf(look_on_wall.y * WALL_VERT_SPEED + 2.2, 0.5, WALL_VERT_SPEED)
			run_vel = side_dir * (WALL_HORIZ_SPEED * speed_mult) + Vector3.UP * climb_y
			_wall_vertical = absf(run_vel.normalized().y) > 0.65
	elif absf(move_in.x) > 0.15:
		# Pure lateral horizontal facade wall-run (A/D)
		_wall_vertical = false
		run_vel = wall_right * (signf(move_in.x) * WALL_HORIZ_SPEED * speed_mult) + Vector3.UP * 1.4
	else:
		# Player released directional keys -> smoothly detach from building wall
		_is_wall_running = false
		_wall_detach_cooldown = 0.22
		velocity = wn * 4.5 + Vector3.UP * 3.0
		return

	velocity = velocity.lerp(run_vel, 1.0 - exp(-18.0 * dt))
	_pos += velocity * dt

	# Rhythmic glass/stone wall-run footsteps!
	_wall_step_accum += velocity.length() * dt
	if _wall_step_accum >= WALL_STRIDE_STEP_M:
		_wall_step_accum = fmod(_wall_step_accum, WALL_STRIDE_STEP_M)
		if SoundtrackManager != null:
			SoundtrackManager.play_wall_step()

	# Auto-vault cleanly onto skyscraper rooftop upon reaching wall_top_y!
	if _wall_top_y > 1.0 and (_pos.y + 1.15) >= _wall_top_y:
		_is_wall_running = false
		_wall_detach_cooldown = 0.28
		_pos.y = maxf(_pos.y, _wall_top_y + 0.15)
		velocity = (-wn * 9.5) + Vector3(0.0, 10.8, 0.0)
		_zip_charges = MAX_ZIP_CHARGES
		return

	# Keep glued smoothly to skyscraper facade (probing slightly inward along -wall_normal)
	var probe_pos: Vector3 = _pos - wn * 0.36
	var col: Dictionary = _world_resolve_collision(probe_pos, PLAYER_RADIUS, PLAYER_HEIGHT)
	if bool(col.get("hit_wall", false)):
		var resolved_p: Vector3 = col.get("pos", _pos) as Vector3
		_pos.x = resolved_p.x
		_pos.z = resolved_p.z
		var new_n: Vector3 = col.get("wall_normal", wn) as Vector3
		if new_n.length_squared() > 0.01:
			_wall_normal = new_n.normalized()
		var new_top: float = float(col.get("wall_top_y", _wall_top_y))
		if new_top > 1.0:
			_wall_top_y = new_top
	else:
		# Ran off the side corner or above parapet
		_is_wall_running = false
		_wall_detach_cooldown = 0.22
		if _wall_top_y > 1.0 and (_pos.y + 2.2) >= _wall_top_y:
			velocity = (-wn * 8.5) + Vector3(0.0, 9.8, 0.0)

	# Safety floor guard if wall-running downward near street
	if _pos.y <= _ground_y:
		_pos.y = _ground_y
		_is_wall_running = false
		_is_grounded = true
		velocity.y = 0.0


func _resolve_buildings_and_ground(dt: float, move_in: Vector2, sprint_dive_held: bool, allow_wall_latch: bool) -> void:
	# 1. Horizontal skyscraper collision & automatic smooth Wall-Run latch!
	var col: Dictionary = _world_resolve_collision(_pos, PLAYER_RADIUS, PLAYER_HEIGHT)
	var hit_wall: bool = bool(col.get("hit_wall", false))
	if hit_wall:
		var resolved: Vector3 = col.get("pos", _pos) as Vector3
		_pos.x = resolved.x
		_pos.z = resolved.z
		var wn: Vector3 = col.get("wall_normal", Vector3.BACK) as Vector3
		if wn.length_squared() > 0.01:
			wn = wn.normalized()
		var top_y: float = float(col.get("wall_top_y", 0.0))

		# Check if Spider-Man should latch cleanly into Full Wall-Running!
		var wants_run: bool = (move_in.y > 0.20) or (absf(move_in.x) > 0.35 and not _is_grounded) or sprint_dive_held
		var horiz_spd: float = Vector2(velocity.x, velocity.z).length()
		var moving_into_wall: bool = (-velocity.dot(wn) > 1.0) or (not _is_grounded and horiz_spd > 4.0)
		var enough_facade: bool = (top_y <= 0.5) or (top_y > _pos.y + 2.0)

		if allow_wall_latch and _wall_detach_cooldown <= 0.0 and wants_run and (moving_into_wall or move_in.y > 0.25) and enough_facade:
			# Smooth seamless transition onto building facade (zero clumsy sliding!)
			_release_all_webs(false)
			_is_grounded = false
			_is_diving = false
			_is_wall_running = true
			_wall_normal = wn
			_wall_top_y = top_y
			_wall_step_accum = 0.0
			_zip_charges = MAX_ZIP_CHARGES
			if SoundtrackManager != null:
				SoundtrackManager.play_wall_step()
			return
		else:
			# Slide cleanly off wall normal without sticking
			var into_v: float = velocity.dot(wn)
			if into_v < 0.0:
				velocity -= wn * into_v

	# 2. Vertical rooftop & street surface contact
	var surf: Dictionary = _world_get_surface_height(_pos.x, _pos.z, _pos.y)
	var surf_h: float = float(surf.get("height", _ground_y))

	if _pos.y <= surf_h + 0.04 and velocity.y <= 0.5:
		var impact: float = maxf(0.0, -velocity.y)
		var was_air: bool = not _is_grounded
		_pos.y = surf_h
		velocity.y = 0.0
		_is_grounded = true
		_is_diving = false
		_zip_charges = MAX_ZIP_CHARGES
		if was_air and impact > 5.0:
			_last_landing_impact = impact
			if SoundtrackManager != null:
				SoundtrackManager.play_landing(impact)
	else:
		# Keep lightly snapped to gentle Manhattan street slope while walking
		if _is_grounded and _pos.y <= surf_h + 0.55 and velocity.y <= 0.5:
			_pos.y = lerpf(_pos.y, surf_h, 1.0 - exp(-28.0 * dt))
		else:
			_is_grounded = false


# =============================================================================
# WEB-SWINGING, WEB-ZIP, JUMP & COMBAT ACTIONS
# =============================================================================

func _start_web_swing(slot: int, origin: Vector3, aim_dir: Vector3) -> void:
	if slot < 0 or slot >= _webs.size():
		return
	var side_sign: int = -1 if slot == 0 else 1

	# Query ManhattanWorld's O(1) spatial web-anchor finder
	var q: Dictionary = _world_find_web_anchor(origin, aim_dir, float(side_sign), 118.0)
	var anchor: Vector3 = Vector3.ZERO
	if bool(q.get("found", false)):
		anchor = q.get("point", Vector3.ZERO) as Vector3
	else:
		# Smart sky-canyon fallback (e.g. swinging over Central Park Great Lawn or waterfront)
		var fwd_h: Vector3 = Vector3(aim_dir.x, 0.0, aim_dir.z)
		if fwd_h.length_squared() < 0.01:
			fwd_h = _get_horizontal_forward()
		else:
			fwd_h = fwd_h.normalized()
		var right_h: Vector3 = Vector3(-fwd_h.z, 0.0, fwd_h.x)
		anchor = origin + fwd_h * 34.0 + right_h * (float(side_sign) * 13.0) + Vector3(0.0, 28.0, 0.0)

	var chest: Vector3 = _pos + Vector3(0.0, 1.15, 0.0)
	var raw_len: float = clampf((anchor - chest).length(), SWING_MIN_ROPE, SWING_MAX_ROPE)

	# Keep rope agile and exhilarating (never sluggish 110m pendulums)
	var ideal_len: float = clampf(raw_len * 0.88, 12.0, 56.0)
	var max_safe_len: float = maxf(SWING_MIN_ROPE, anchor.y - chest.y - (_ground_y + STREET_SKIM_CLEARANCE))
	ideal_len = minf(ideal_len, max_safe_len)

	var w: Dictionary = _webs[slot]
	w["active"] = true
	w["anchor"] = anchor
	w["rope_length"] = raw_len
	w["target_rope_length"] = ideal_len
	w["tension"] = 0.45
	w["age"] = 0.0

	# Buoyant takeoff lift if shooting a web from street or rooftop!
	if _is_grounded:
		_is_grounded = false
		velocity.y = maxf(velocity.y, 8.2)
		var fwd_h2: Vector3 = _get_horizontal_forward()
		if Vector2(velocity.x, velocity.z).length() < 12.0:
			velocity.x = fwd_h2.x * 13.5
			velocity.z = fwd_h2.z * 13.5

	_is_wall_running = false
	_is_web_zipping = false
	_zip_charges = MAX_ZIP_CHARGES

	# Transfer dive energy cleanly into pendulum slingshot boost!
	if _dive_energy > 0.08:
		_pending_slingshot = minf(1.2, _pending_slingshot + _dive_energy)
		_dive_energy = 0.0

	if SoundtrackManager != null:
		SoundtrackManager.play_web_thwip()


func _release_web_slot(slot: int, apply_apex_boost: bool) -> void:
	if slot < 0 or slot >= _webs.size():
		return
	var w: Dictionary = _webs[slot]
	if not bool(w["active"]):
		return
	w["active"] = false
	w["tension"] = 0.0

	if apply_apex_boost and not _has_any_active_web():
		_apply_swing_apex_launch()


func _release_all_webs(apply_apex_boost: bool) -> void:
	var had_any: bool = _has_any_active_web()
	for w in _webs:
		w["active"] = false
		w["tension"] = 0.0
	if apply_apex_boost and had_any:
		_apply_swing_apex_launch()


func _apply_swing_apex_launch() -> void:
	var h_vel: Vector3 = Vector3(velocity.x, 0.0, velocity.z)
	var h_spd: float = h_vel.length()
	if h_spd > 7.5 and velocity.y > -9.0:
		var fwd_dir: Vector3 = h_vel / h_spd
		var up_boost: float = clampf(7.2 + h_spd * 0.20, 7.5, 16.5)
		velocity.y = maxf(velocity.y + up_boost * 0.65, up_boost)
		velocity += fwd_dir * clampf(4.0 + h_spd * 0.14, 4.0, 10.5)


func _trigger_web_zip(origin: Vector3, aim_dir: Vector3) -> void:
	var q: Dictionary = _world_find_web_zip_target(origin, aim_dir, 98.0)
	if bool(q.get("found", false)):
		var pt: Vector3 = q.get("point", Vector3.ZERO) as Vector3
		_release_all_webs(false)
		_is_grounded = false
		_is_wall_running = false
		_is_diving = false
		_is_web_zipping = true
		_zip_is_perch = true
		_zip_target = pt + Vector3(0.0, 0.75, 0.0)
		_zip_timer = clampf((pt - _pos).length() / WEB_ZIP_SPEED + 0.25, 0.25, 2.2)
		# Twin taut silk zip lines!
		for w in _webs:
			w["active"] = true
			w["anchor"] = pt
			w["tension"] = 1.0
			w["age"] = 0.0
		if SoundtrackManager != null:
			SoundtrackManager.play_web_zip()
		return

	# Mid-air forward Web-Zip burst (up to 2 charges!)
	if _zip_charges > 0:
		_zip_charges -= 1
		_release_all_webs(false)
		_is_grounded = false
		_is_wall_running = false
		_is_diving = false
		_is_web_zipping = true
		_zip_is_perch = false
		_zip_timer = 0.24
		var dir: Vector3 = aim_dir.normalized()
		velocity = dir * WEB_ZIP_BURST_SPEED + Vector3(0.0, 6.0, 0.0)
		var visual_pt: Vector3 = origin + dir * 28.0
		for w in _webs:
			w["active"] = true
			w["anchor"] = visual_pt
			w["tension"] = 0.95
			w["age"] = 0.0
		if SoundtrackManager != null:
			SoundtrackManager.play_web_zip()


func _trigger_jump_or_launch() -> void:
	if _has_any_active_web():
		# Releasing swing with Space gives huge Insomniac apex launch boost!
		_release_all_webs(true)
		velocity.y = maxf(velocity.y, 15.5)
		return

	if _is_wall_running:
		# Explosive athletic Wall-Kick off skyscraper facade!
		var wn: Vector3 = _wall_normal.normalized() if _wall_normal.length_squared() > 0.001 else Vector3.BACK
		_is_wall_running = false
		_wall_detach_cooldown = 0.26
		velocity = wn * 14.5 + Vector3(0.0, 15.5, 0.0) + _get_horizontal_forward() * 6.5
		if SoundtrackManager != null:
			SoundtrackManager.play_wall_step()
		return

	if _is_grounded or _coyote_timer > 0.0:
		_is_grounded = false
		_coyote_timer = 0.0
		velocity.y = JUMP_VELOCITY
		velocity += _get_horizontal_forward() * 3.5


func _trigger_punch(origin: Vector3, dir: Vector3, side: int) -> void:
	_combat_cooldown = 0.26
	var d: Vector3 = dir.normalized()
	if _hero_animator != null:
		_hero_animator.trigger_combat_anim(false, side)
	# Snappy forward web-strike punch lunge
	if not _is_wall_running and not _has_any_active_web():
		var horiz_d: Vector3 = Vector3(d.x, 0.0, d.z)
		if horiz_d.length_squared() > 0.01:
			velocity += horiz_d.normalized() * 7.5
	if SoundtrackManager != null:
		SoundtrackManager.play_punch(false)
	if _enemy_manager != null and _enemy_manager.has_method("handle_player_attack"):
		_enemy_manager.call("handle_player_attack", origin, d, false)


func _trigger_web_shot(origin: Vector3, dir: Vector3, side: int) -> void:
	_combat_cooldown = 0.22
	var d: Vector3 = dir.normalized()
	if _hero_animator != null:
		_hero_animator.trigger_combat_anim(true, side)
	_web_shot_tracer_timer = 0.16
	_web_shot_tracer_end = origin + d * 28.0
	_web_shot_tracer_side = side
	if SoundtrackManager != null:
		SoundtrackManager.play_web_thwip()
	if _enemy_manager != null and _enemy_manager.has_method("handle_player_attack"):
		_enemy_manager.call("handle_player_attack", origin, d, true)


# =============================================================================
# 3-PERSPECTIVE CAMERA SYSTEM (3P SPRING-ARM, 1P EYE-HEIGHT, OPENXR VR)
# =============================================================================

func _sync_cameras_immediate() -> void:
	var is_vr: bool = (XRManager != null and XRManager.is_vr_active())
	_update_cameras(0.016, is_vr, true)


func _update_cameras(dt: float, is_vr: bool, snap: bool = false) -> void:
	var mode: int = GameState.camera_mode if GameState != null else GameState.CameraMode.THIRD_PERSON
	var spd: float = velocity.length()
	var spd_norm: float = clampf((spd - 8.0) / 38.0, 0.0, 1.0)

	# 1. Always keep OpenXR Origin synced with player position & yaw
	if _xr_origin != null:
		_xr_origin.global_position = _pos
		_xr_origin.rotation = Vector3(0.0, _yaw, 0.0)

	if is_vr and mode == GameState.CameraMode.VR:
		return

	# 2. First-Person True Eye-Height Camera (1.62m + subtle horizon stabilization)
	if mode == GameState.CameraMode.FIRST_PERSON and _camera_1p != null:
		var eye_pos: Vector3 = _pos + Vector3(0.0, EYE_HEIGHT_1P, 0.0)
		if _is_wall_running:
			eye_pos += _wall_normal * 0.25
		_camera_1p.global_position = eye_pos
		var target_roll_1p: float = clampf(-_lateral_steer_smooth * 0.06, -0.09, 0.09) if _has_any_active_web() else 0.0
		_cam_roll_smooth = target_roll_1p if snap else lerpf(_cam_roll_smooth, target_roll_1p, 1.0 - exp(-8.0 * dt))
		_camera_1p.rotation = Vector3(_pitch, _yaw, _cam_roll_smooth)
		var target_fov_1p: float = lerpf(CAM_1P_BASE_FOV, CAM_1P_MAX_FOV, spd_norm)
		_cam_fov_smooth = target_fov_1p if snap else lerpf(_cam_fov_smooth, target_fov_1p, 1.0 - exp(-6.0 * dt))
		_camera_1p.fov = _cam_fov_smooth
		return

	# 3. Third-Person Insomniac Chase Camera (dynamic FOV, swing roll, look-ahead, wall-collision spring!)
	if _camera_3p == null:
		return

	var cam_basis: Basis = Basis.from_euler(Vector3(_pitch, _yaw, 0.0), EULER_ORDER_YXZ)
	var cam_back: Vector3 = cam_basis.z
	var cam_right: Vector3 = cam_basis.x

	var arm_dist: float = lerpf(4.15, 5.45, spd_norm)
	if _is_diving:
		arm_dist = 5.65
	elif _is_wall_running:
		arm_dist = 4.65

	var pivot: Vector3 = _pos + Vector3(0.0, 1.58, 0.0)
	if _is_wall_running:
		pivot += _wall_normal * 0.35

	var shoulder_offset: Vector3 = cam_right * 0.38
	var desired_cam: Vector3 = pivot + cam_back * arm_dist + shoulder_offset + Vector3(0.0, 0.25, 0.0)

	# Smooth Wall-Collision Spring Arm: ray-march along pivot -> desired_cam so camera NEVER clips skyscrapers!
	desired_cam = _resolve_camera_spring_arm(pivot, desired_cam)

	# Velocity look-ahead for buttery Insomniac anticipation
	var vel_lead: Vector3 = velocity.clamp(Vector3(-18.0, -10.0, -18.0), Vector3(18.0, 10.0, 18.0)) * 0.08
	var desired_look: Vector3 = pivot + (-cam_basis.z) * 14.0 + vel_lead * (1.0 if not _is_grounded else 0.35)

	if not _cam_initialized or snap:
		_cam_initialized = true
		_cam_pos_smooth = desired_cam
		_cam_look_smooth = desired_look
	else:
		_cam_pos_smooth = _cam_pos_smooth.lerp(desired_cam, 1.0 - exp(-15.0 * dt))
		_cam_look_smooth = _cam_look_smooth.lerp(desired_look, 1.0 - exp(-18.0 * dt))

	var target_fov: float = lerpf(CAM_3P_BASE_FOV, CAM_3P_MAX_FOV, spd_norm)
	if _is_diving:
		target_fov = maxf(target_fov, 94.0)
	_cam_fov_smooth = target_fov if snap else lerpf(_cam_fov_smooth, target_fov, 1.0 - exp(-5.5 * dt))
	_camera_3p.fov = _cam_fov_smooth

	var target_roll: float = 0.0
	if _has_any_active_web():
		target_roll = clampf(-_lateral_steer_smooth * 0.11, -0.13, 0.13)
	elif _is_diving:
		target_roll = clampf(-_lateral_steer_smooth * 0.14, -0.16, 0.16)
	_cam_roll_smooth = target_roll if snap else lerpf(_cam_roll_smooth, target_roll, 1.0 - exp(-6.5 * dt))

	_camera_3p.global_position = _cam_pos_smooth
	var look_dir: Vector3 = _cam_look_smooth - _cam_pos_smooth
	if look_dir.length_squared() > 0.01:
		var b: Basis = _basis_from_forward_up(look_dir.normalized(), Vector3.UP)
		if absf(_cam_roll_smooth) > 0.0005:
			b = b * Basis(Vector3.FORWARD, _cam_roll_smooth)
		_camera_3p.global_basis = b


func _resolve_camera_spring_arm(pivot: Vector3, desired: Vector3) -> Vector3:
	if _world == null:
		return desired
	var safe_pos: Vector3 = desired
	# Step 5 samples from pivot to desired camera pos; push out cleanly if any building overlaps!
	var steps: int = 5
	for i in range(1, steps + 1):
		var t: float = float(i) / float(steps)
		var sample: Vector3 = pivot.lerp(desired, t)
		var col: Dictionary = _world_resolve_collision(sample, 0.52, 0.65)
		if bool(col.get("hit_wall", false)):
			# Pull camera gracefully in front of skyscraper wall
			var back_t: float = maxf(0.24, t - 0.18)
			safe_pos = pivot.lerp(desired, back_t)
			var wn: Vector3 = col.get("wall_normal", Vector3.ZERO) as Vector3
			if wn.length_squared() > 0.01:
				safe_pos += wn.normalized() * 0.35
			break

	# Keep camera cleanly above sidewalks and rooftops
	var surf: Dictionary = _world_get_surface_height(safe_pos.x, safe_pos.z, safe_pos.y + 1.5)
	var min_cam_y: float = float(surf.get("height", _ground_y)) + 0.55
	if safe_pos.y < min_cam_y:
		safe_pos.y = min_cam_y
	return safe_pos


# =============================================================================
# HERO ANIMATOR & 3D SILK WEB LINE SYNC
# =============================================================================

func _update_hero_and_webs(dt: float, is_vr: bool, snap: bool) -> void:
	if _hero_animator == null:
		return

	var l_active: bool = bool(_webs[0]["active"])
	var r_active: bool = bool(_webs[1]["active"])
	var l_anchor: Vector3 = _webs[0]["anchor"] as Vector3
	var r_anchor: Vector3 = _webs[1]["anchor"] as Vector3

	var anim_state: Dictionary = {
		"velocity": velocity,
		"yaw": _yaw,
		"is_grounded": _is_grounded,
		"is_swinging": _has_any_active_web() and not _is_web_zipping,
		"is_wall_running": _is_wall_running,
		"is_diving": _is_diving,
		"is_web_zipping": _is_web_zipping,
		"wall_normal": _wall_normal,
		"wall_vertical": _wall_vertical,
		"left_web_active": l_active,
		"right_web_active": r_active,
		"left_web_anchor": l_anchor,
		"right_web_anchor": r_anchor,
		"active_swing_side": _last_swing_side,
		"lateral_steer": _lateral_steer_smooth,
		"landing_impact": _last_landing_impact,
		"snap": snap,
		"is_vr": is_vr,
	}
	_last_landing_impact = 0.0
	_hero_animator.update_animation(dt, anim_state)

	# Update dynamic 3D catenary silk web strands from Spider-Man's true hand bone (or VR nozzle!)
	for slot in range(2):
		var side_sign: int = -1 if slot == 0 else 1
		var w: Dictionary = _webs[slot]
		var w_on: bool = bool(w["active"])
		var hand_pos: Vector3 = _hero_animator.get_hand_world_pos(side_sign)

		if w_on:
			_hero_animator.update_web_line(
				slot,
				true,
				hand_pos,
				w["anchor"] as Vector3,
				float(w["tension"]),
				float(w["age"])
			)
		elif _web_shot_tracer_timer > 0.0 and _web_shot_tracer_side == side_sign:
			_hero_animator.update_web_line(
				slot,
				true,
				hand_pos,
				_web_shot_tracer_end,
				0.92,
				0.16 - _web_shot_tracer_timer
			)
		else:
			_hero_animator.update_web_line(slot, false, Vector3.ZERO, Vector3.ZERO, 0.0, 0.0)


func _update_showcase_frame(snap: bool) -> void:
	global_position = _pos
	_update_hero_and_webs(0.016, false, snap)

	if _camera_3p == null:
		return
	if GameState != null and GameState.camera_mode == GameState.CameraMode.FIRST_PERSON and _camera_1p != null:
		_camera_3p.current = false
		_camera_1p.current = true
		return
	var fwd: Vector3 = _get_horizontal_forward()
	var right: Vector3 = _get_horizontal_right()

	if _showcase_pose == "midtown_swing":
		var cam_p: Vector3 = _pos - fwd * 4.4 + right * 2.2 + Vector3(0.0, 0.55, 0.0)
		cam_p = _resolve_camera_spring_arm(_pos + Vector3(0.0, 1.2, 0.0), cam_p)
		_camera_3p.global_position = cam_p
		_camera_3p.fov = 76.0
		_camera_3p.global_basis = _basis_from_forward_up((_pos + Vector3(0.0, 1.35, 0.0) + fwd * 2.2 - cam_p).normalized(), Vector3.UP)
		_camera_3p.current = true
	elif _showcase_pose == "wall_run":
		var wn: Vector3 = _wall_normal.normalized() if _wall_normal.length_squared() > 0.01 else Vector3.BACK
		var wr: Vector3 = Vector3.UP.cross(wn).normalized()
		var cam_p2: Vector3 = _pos + wn * 4.4 + wr * 1.8 - Vector3(0.0, 1.3, 0.0)
		_camera_3p.global_position = cam_p2
		_camera_3p.fov = 76.0
		_camera_3p.global_basis = _basis_from_forward_up((_pos + Vector3(0.0, 1.6, 0.0) - cam_p2).normalized(), Vector3.UP)
		_camera_3p.current = true
	elif _showcase_pose == "street_walk":
		var cam_p3: Vector3 = _pos - fwd * 3.8 + right * 0.9 + Vector3(0.0, 1.65, 0.0)
		cam_p3 = _resolve_camera_spring_arm(_pos + Vector3(0.0, 1.2, 0.0), cam_p3)
		_camera_3p.global_position = cam_p3
		_camera_3p.fov = 70.0
		_camera_3p.global_basis = _basis_from_forward_up((_pos + Vector3(0.0, 1.15, 0.0) + fwd * 3.0 - cam_p3).normalized(), Vector3.UP)
		_camera_3p.current = true


func _sync_game_state(dt: float) -> void:
	if GameState == null:
		return
	var spd_ms: float = velocity.length()
	var spd_kmh: float = spd_ms * 3.6
	var alt_m: float = maxf(0.0, _pos.y - _ground_y)
	var swinging_now: bool = _has_any_active_web()

	# Smooth adaptive soundtrack intensity (0.0 calm street walk -> 1.0 exhilarating Midtown swing/dive!)
	var target_intensity: float = clampf((spd_kmh - 18.0) / 88.0, 0.0, 1.0)
	if swinging_now:
		target_intensity = maxf(target_intensity, 0.72)
	if _is_diving:
		target_intensity = maxf(target_intensity, 0.88)
	if _is_wall_running:
		target_intensity = maxf(target_intensity, 0.58)
	_swing_intensity_smooth = lerpf(_swing_intensity_smooth, target_intensity, 1.0 - exp(-2.8 * dt))

	GameState.player_position = _pos
	GameState.player_velocity = velocity
	GameState.player_yaw = _yaw
	GameState.player_speed_kmh = spd_kmh
	GameState.player_altitude_m = alt_m
	GameState.is_swinging = swinging_now
	GameState.is_wall_running = _is_wall_running
	GameState.is_diving = _is_diving
	GameState.is_grounded = _is_grounded
	GameState.swing_intensity = _swing_intensity_smooth
	GameState.update_district_from_pos(_pos)


# =============================================================================
# MANHATTAN WORLD O(1) SPATIAL QUERY WRAPPERS
# =============================================================================

func _world_get_ground_height(x: float, z: float) -> float:
	if _world != null and _world.has_method("get_ground_height"):
		return float(_world.call("get_ground_height", x, z))
	return 2.0


func _world_get_surface_height(x: float, z: float, feet_y: float) -> Dictionary:
	if _world != null and _world.has_method("get_surface_height_at"):
		var raw: Variant = _world.call("get_surface_height_at", x, z, feet_y)
		if raw is Dictionary:
			return raw as Dictionary
		if raw is float or raw is int:
			return {"height": float(raw), "is_roof": false, "building_id": -1}
	return {"height": _world_get_ground_height(x, z), "is_roof": false, "building_id": -1}


func _world_resolve_collision(pos: Vector3, radius: float, height: float) -> Dictionary:
	if _world != null and _world.has_method("resolve_horizontal_building_collision"):
		var raw: Variant = _world.call("resolve_horizontal_building_collision", pos, radius, height)
		if raw is Dictionary:
			return raw as Dictionary
	return {"pos": pos, "hit_wall": false, "wall_normal": Vector3.ZERO, "wall_top_y": 0.0}


func _world_find_web_anchor(origin: Vector3, forward: Vector3, side_sign: float, max_dist: float) -> Dictionary:
	if _world != null and _world.has_method("find_web_anchor"):
		var raw: Variant = _world.call("find_web_anchor", origin, forward, side_sign, max_dist)
		if raw is Dictionary:
			return raw as Dictionary
	return {"found": false, "point": Vector3.ZERO, "normal": Vector3.UP, "distance": max_dist}


func _world_find_web_zip_target(origin: Vector3, forward: Vector3, max_dist: float) -> Dictionary:
	if _world != null and _world.has_method("find_web_zip_target"):
		var raw: Variant = _world.call("find_web_zip_target", origin, forward, max_dist)
		if raw is Dictionary:
			return raw as Dictionary
	return {"found": false, "point": Vector3.ZERO, "is_roof": false}


# =============================================================================
# UTILITY HELPERS
# =============================================================================

func _make_web_slot(side: int) -> Dictionary:
	return {
		"active": false,
		"side": side,
		"anchor": Vector3.ZERO,
		"rope_length": 24.0,
		"target_rope_length": 24.0,
		"tension": 0.0,
		"age": 0.0,
	}


func _has_any_active_web() -> bool:
	return bool(_webs[0]["active"]) or bool(_webs[1]["active"])


func _get_horizontal_forward(use_hmd: bool = false) -> Vector3:
	if use_hmd and _xr_camera != null:
		var f: Vector3 = -_xr_camera.global_transform.basis.z
		f.y = 0.0
		if f.length_squared() > 0.001:
			return f.normalized()
	return Vector3(-sin(_yaw), 0.0, -cos(_yaw))


func _get_horizontal_right(use_hmd: bool = false) -> Vector3:
	var f: Vector3 = _get_horizontal_forward(use_hmd)
	return Vector3(-f.z, 0.0, f.x)


func _get_aim_forward(is_vr: bool) -> Vector3:
	if is_vr and _xr_camera != null:
		return (-_xr_camera.global_transform.basis.z).normalized()
	var b: Basis = Basis.from_euler(Vector3(_pitch, _yaw, 0.0), EULER_ORDER_YXZ)
	return (-b.z).normalized()


func _is_action_down(action_name: String, fallback_key: Key) -> bool:
	if InputMap.has_action(action_name) and Input.is_action_pressed(action_name):
		return true
	return Input.is_physical_key_pressed(fallback_key)


func _clear_input_latches() -> void:
	_lmb_just_pressed = false
	_lmb_just_released = false
	_rmb_just_pressed = false
	_jump_just_pressed = false
	_zip_just_pressed = false
	_punch_just_pressed = false
	_web_shot_just_pressed = false


func _basis_from_forward_up(fwd: Vector3, up: Vector3) -> Basis:
	var f: Vector3 = fwd.normalized() if fwd.length_squared() > 1e-6 else Vector3.FORWARD
	var u: Vector3 = up.normalized() if up.length_squared() > 1e-6 else Vector3.UP
	if absf(f.dot(u)) > 0.992:
		u = Vector3.RIGHT if absf(f.dot(Vector3.RIGHT)) < 0.9 else Vector3.BACK
	var right: Vector3 = f.cross(u).normalized()
	var true_up: Vector3 = right.cross(f).normalized()
	return Basis(right, true_up, -f).orthonormalized()
