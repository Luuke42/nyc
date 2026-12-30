extends Node3D
## Main 1:1 Manhattan Scene Orchestrator & Automated GPU Verification/FPS Benchmark Harness
## for Super Hero New York v3.0.0 (Native Godot 4.8 Vulkan Forward+ / Mobile, Jolt, OpenXR).

const PATH_ATMOSPHERE := "res://godot/scripts/rendering/atmosphere_weather.gd"
const PATH_WORLD := "res://godot/scripts/world/manhattan_world.gd"
const PATH_LANDMARKS := "res://godot/scripts/world/landmark_manager.gd"
const PATH_TRAFFIC := "res://godot/scripts/simulation/traffic_and_air.gd"
const PATH_CROWD := "res://godot/scripts/simulation/modular_crowd.gd"
const PATH_ENEMIES := "res://godot/scripts/simulation/enemy_manager.gd"
const PATH_PLAYER := "res://godot/scripts/player/spider_controller.gd"
const PATH_HUD := "res://godot/scripts/ui/hud_and_menu.gd"
const PATH_SPATIAL_FMT := "res://godot/scripts/world/spatial_format.gd"

# Default iconic Midtown South / 5th Ave spawn overlooking Empire State Building
const DEFAULT_SPAWN_POS := Vector3(28.0, 215.0, 42.0)
const DEFAULT_SPAWN_YAW := PI + 0.12
const DEFAULT_SPAWN_DISTRICT := "Midtown South"

var atmosphere: Node = null
var world: Node = null
var landmarks: Node = null
var traffic: Node = null
var crowd: Node = null
var enemies: Node = null
var spider: Node = null
var hud: CanvasLayer = null

var _fallback_camera: Camera3D = null
var _verify_camera: Camera3D = null
var _initialized: bool = false
var _gameplay_started: bool = false
var _verify_running: bool = false
var _prop_cache: Dictionary = {}


func _ready() -> void:
	# Allow standalone launching of main_manhattan.tscn without loading_screen.tscn
	call_deferred("_check_standalone_start")


func _check_standalone_start() -> void:
	if _initialized:
		return
	if get_tree().current_scene == self:
		await initialize_staged(Callable())
		visible = true
		on_loading_complete()


func initialize_staged(progress_cb: Callable) -> void:
	if _initialized:
		return

	var spawn := _resolve_default_spawn()
	var spawn_pos: Vector3 = spawn["pos"]
	var spawn_yaw: float = spawn["yaw"]
	var spawn_district: String = spawn["district"]
	GameState.player_position = spawn_pos
	GameState.player_yaw = spawn_yaw
	GameState.player_altitude_m = maxf(0.0, spawn_pos.y)
	GameState.current_district = spawn_district

	# ------------------------------------------------------------------
	# STAGE 1/7: 1:1 Manhattan Geodaten (Manifest, Terrain, Coast, Skyline)
	# ------------------------------------------------------------------
	_report_stage(progress_cb, 0.12, "1/7 Lade 1:1 Manhattan Geodaten...", "Manifest, LiDAR Höhenmodell, Küstenlinie & 20km Skyline-LOD...")
	await get_tree().process_frame

	world = _spawn_dynamic_script(PATH_WORLD, "ManhattanWorld")
	if world != null:
		if world.has_method("initialize_core"):
			world.call("initialize_core")
		elif world.has_method("initialize_world"):
			world.call("initialize_world")
	_report_stage(progress_cb, 0.20, "1/7 Lade 1:1 Manhattan Geodaten...", "1:1 Manhattan Projektion, Terrain & 6.255-Turm Skyline-LOD bereit.")
	await get_tree().process_frame

	# ------------------------------------------------------------------
	# STAGE 2/7: Wolkenkratzer & Straßen (Midtown South Initial Tiles)
	# ------------------------------------------------------------------
	_report_stage(progress_cb, 0.30, "2/7 Baue Wolkenkratzer & Straßen...", "Lade Midtown-South & 5th Avenue Streaming-Kacheln...")
	await get_tree().process_frame

	if world != null:
		if world.has_method("load_initial_tiles"):
			world.call("load_initial_tiles", spawn_pos)
		for _step in 4:
			if world.has_method("update_streaming"):
				world.call("update_streaming", spawn_pos, 0.016)
			await get_tree().process_frame
	_report_stage(progress_cb, 0.40, "2/7 Baue Wolkenkratzer & Straßen...", "Manhattan Wolkenkratzer, Straßen & Parks aufgebaut.")
	await get_tree().process_frame

	# ------------------------------------------------------------------
	# STAGE 3/7: 16 Manhattan Wahrzeichen (Empire State, One WTC, Chrysler...)
	# ------------------------------------------------------------------
	_report_stage(progress_cb, 0.48, "3/7 Lade 16 Wahrzeichen...", "Empire State Building, One WTC, Chrysler, Flatiron, Brücken...")
	await get_tree().process_frame

	landmarks = _spawn_dynamic_script(PATH_LANDMARKS, "LandmarkManager")
	if landmarks != null:
		if landmarks.has_method("initialize_landmarks"):
			landmarks.call("initialize_landmarks", world)
		if landmarks.has_method("update_landmarks"):
			landmarks.call("update_landmarks", spawn_pos, _get_night_factor())
	_report_stage(progress_cb, 0.56, "3/7 Lade 16 Wahrzeichen...", "16 Manhattan Wahrzeichen & GPU-instanziierte Stadtprops aktiv.")
	await get_tree().process_frame

	# ------------------------------------------------------------------
	# STAGE 4/7: Spider-Man PS5 Rig & Web-Swinging Controller
	# ------------------------------------------------------------------
	_report_stage(progress_cb, 0.62, "4/7 Initialisiere Spider-Man PS5 Rig...", "PS5 Advanced Anzug, Pendel-Webphysik, Wall-Run & OpenXR...")
	await get_tree().process_frame

	spider = _spawn_dynamic_script(PATH_PLAYER, "SpiderController")
	if spider != null:
		if spider.has_method("setup"):
			spider.call("setup", world, null)
		_teleport_player_internal(spawn_pos, spawn_yaw, spawn_district)
	else:
		_fallback_camera = Camera3D.new()
		_fallback_camera.name = "FallbackManhattanCamera"
		_fallback_camera.far = 22000.0
		_fallback_camera.fov = 68.0
		add_child(_fallback_camera)
		_fallback_camera.global_position = spawn_pos
		_fallback_camera.rotation = Vector3(-0.18, spawn_yaw, 0.0)
		_fallback_camera.current = true
	await get_tree().process_frame

	# ------------------------------------------------------------------
	# STAGE 5/7: NYC Verkehr, Luftverkehr, Modulare Passanten & Gegner
	# ------------------------------------------------------------------
	_report_stage(progress_cb, 0.72, "5/7 Lade NYC Verkehr & Modulare Passanten...", "Yellow Cabs, NYPD, MTA Busse & 41-Teile modulare CC-BY Passanten...")
	# Allow LoadingScreen to cleanly render & capture 01_loading_screen.png at ~72% in --verify-shots mode
	var pause_frames := 4 if not GameState.verify_shots_dir.is_empty() else 1
	for _f in pause_frames:
		await get_tree().process_frame

	traffic = _spawn_dynamic_script(PATH_TRAFFIC, "TrafficAndAir")
	if traffic != null and traffic.has_method("initialize_traffic"):
		traffic.call("initialize_traffic", world)
	await get_tree().process_frame

	crowd = _spawn_dynamic_script(PATH_CROWD, "ModularCrowd")
	if crowd != null and crowd.has_method("initialize_crowd"):
		crowd.call("initialize_crowd", world)
	await get_tree().process_frame

	enemies = _spawn_dynamic_script(PATH_ENEMIES, "EnemyManager")
	if enemies != null and enemies.has_method("initialize_enemies"):
		enemies.call("initialize_enemies", world)

	# Wire late EnemyManager reference onto SpiderController for combat targeting
	if spider != null and spider.has_method("setup"):
		spider.call("setup", world, enemies)
	await get_tree().process_frame

	# ------------------------------------------------------------------
	# STAGE 6/7: Adaptiver Soundtrack, Dynamisches Wetter & Minimal HUD
	# ------------------------------------------------------------------
	_report_stage(progress_cb, 0.86, "6/7 Starte adaptiven Soundtrack & Wetter...", "Volumetrischer Himmel, Golden-Hour-Licht & Blood Cultures Audio...")
	await get_tree().process_frame

	atmosphere = _spawn_dynamic_script(PATH_ATMOSPHERE, "AtmosphereWeather")
	if atmosphere != null and atmosphere.has_method("setup"):
		atmosphere.call("setup", world)

	SoundtrackManager.initialize_audio()

	hud = _spawn_dynamic_script(PATH_HUD, "HudAndMenu") as CanvasLayer
	if hud != null and hud.has_method("set_gameplay_active"):
		hud.call("set_gameplay_active", false)

	if not GameState.teleport_requested.is_connected(_on_teleport_requested):
		GameState.teleport_requested.connect(_on_teleport_requested)
	await get_tree().process_frame

	# ------------------------------------------------------------------
	# STAGE 7/7: Vulkan Shader-Warmup hinter dem Ladebildschirm
	# ------------------------------------------------------------------
	_report_stage(progress_cb, 0.96, "7/7 Shader-Warmup abgeschlossen!", "Kompiliere Vulkan-Pipelines & Schattenkarten...")
	visible = true
	GameState.set_quality(GameState.quality_preset)

	for _w in 6:
		_step_all_systems(0.016, true)
		await get_tree().process_frame

	_initialized = true
	_report_stage(progress_cb, 1.0, "7/7 Shader-Warmup abgeschlossen!", "Manhattan bereit!")
	await get_tree().process_frame


func on_loading_complete() -> void:
	_gameplay_started = true
	if hud != null and hud.has_method("set_gameplay_active"):
		hud.call("set_gameplay_active", true)
	if not GameState.verify_shots_dir.is_empty():
		call_deferred("_run_automated_verification")
	elif GameState.benchmark_mode:
		call_deferred("_run_benchmark_only")


func _process(delta: float) -> void:
	if not _initialized:
		return
	var clamped_dt := minf(delta, 0.05)
	_step_all_systems(clamped_dt, false)


func _step_all_systems(delta: float, is_warmup: bool) -> void:
	var p_pos := GameState.player_position
	if spider != null and spider is Node3D:
		var sp_pos: Vector3 = (spider as Node3D).global_position
		if sp_pos.is_finite():
			p_pos = sp_pos
			GameState.player_position = sp_pos
			GameState.player_altitude_m = maxf(0.0, sp_pos.y)

	GameState.update_district_from_pos(p_pos)
	var night_factor := _get_night_factor()

	if atmosphere != null and atmosphere.has_method("update_atmosphere"):
		atmosphere.call("update_atmosphere", p_pos, delta)
	if world != null and world.has_method("update_streaming"):
		world.call("update_streaming", p_pos, delta)
	if landmarks != null and landmarks.has_method("update_landmarks"):
		landmarks.call("update_landmarks", p_pos, night_factor)

	var sim_active := is_warmup or (not GameState.menu_open)
	if sim_active:
		if traffic != null and traffic.has_method("update_traffic"):
			traffic.call("update_traffic", p_pos, delta)
		if crowd != null and crowd.has_method("update_crowd"):
			crowd.call("update_crowd", p_pos, delta)
		if enemies != null and enemies.has_method("update_enemies"):
			enemies.call("update_enemies", p_pos, delta)

	# Sync HUD radar enemy markers & web-anchor indicator
	if hud != null:
		if enemies != null and hud.has_method("update_radar_enemies"):
			hud.call("update_radar_enemies", _query_enemy_positions())
		if spider != null and hud.has_method("set_anchor_ready"):
			hud.call("set_anchor_ready", _query_anchor_ready())


func _on_teleport_requested(pos: Vector3, yaw: float, district: String) -> void:
	# SpiderController listens to teleport_requested too, so fallback-move only if needed
	if spider == null:
		_teleport_player_internal(pos, yaw, district)
	if world != null and world.has_method("update_streaming"):
		world.call("update_streaming", pos, 0.016)
	if landmarks != null and landmarks.has_method("update_landmarks"):
		landmarks.call("update_landmarks", pos, _get_night_factor())


func _teleport_player_internal(pos: Vector3, yaw: float, district: String) -> void:
	GameState.player_position = pos
	GameState.player_yaw = yaw
	GameState.player_altitude_m = maxf(0.0, pos.y)
	GameState.current_district = district
	if spider != null:
		if spider.has_method("teleport_to"):
			spider.call("teleport_to", pos, yaw)
		elif spider is Node3D:
			(spider as Node3D).global_position = pos
			(spider as Node3D).rotation.y = yaw
			if _has_prop(spider, "velocity"):
				spider.set("velocity", Vector3.ZERO)
	elif _fallback_camera != null:
		_fallback_camera.global_position = pos
		_fallback_camera.rotation = Vector3(-0.18, yaw, 0.0)


# ==============================================================================
# AUTOMATED VERIFICATION & REAL GPU FPS BENCHMARK (--verify-shots <dir>)
# ==============================================================================

func _run_automated_verification() -> void:
	if _verify_running:
		return
	_verify_running = true
	var out_dir := GameState.verify_shots_dir
	DirAccess.make_dir_recursive_absolute(out_dir)
	print("[Verify] Starting 90-frame GPU benchmark & 3-shot automated verification -> %s" % out_dir)

	# Ensure crisp Golden Hour 3rd-person desktop view for warmup benchmark
	GameState.set_menu_open(false)
	GameState.set_camera_mode(GameState.CameraMode.THIRD_PERSON)
	GameState.set_time_of_day(GameState.TimeOfDay.GOLDEN_HOUR)
	GameState.set_weather(GameState.WeatherMode.PARTLY_CLOUDY)
	_teleport_player_internal(Vector3(16.0, 128.0, 72.0), 0.22, "Midtown South")
	if spider != null and spider.has_method("set_verify_showcase"):
		spider.call("set_verify_showcase", "midtown_swing")

	# Allow 16 settle frames after loading fade-out, then measure 90 real GPU warmup frames
	for _s in 16:
		await get_tree().process_frame

	var deltas := PackedFloat64Array()
	deltas.resize(90)
	var prev_usec := Time.get_ticks_usec()
	for i in 90:
		await get_tree().process_frame
		var now_usec := Time.get_ticks_usec()
		var dt_s := maxf(0.0001, float(now_usec - prev_usec) / 1_000_000.0)
		prev_usec = now_usec
		deltas[i] = dt_s

	var metrics := _compute_fps_metrics(deltas)
	metrics["draw_calls"] = int(Performance.get_monitor(Performance.RENDER_TOTAL_DRAW_CALLS_IN_FRAME))
	metrics["total_primitives"] = int(Performance.get_monitor(Performance.RENDER_TOTAL_PRIMITIVES_IN_FRAME))
	metrics["total_objects"] = int(Performance.get_monitor(Performance.RENDER_TOTAL_OBJECTS_IN_FRAME))
	metrics["video_mem_mb"] = snappedf(Performance.get_monitor(Performance.RENDER_VIDEO_MEM_USED) / (1024.0 * 1024.0), 0.1)

	# 2. Shot 02: 3rd Person Spider-Man mid-swing with live taut web line over 5th Ave / Midtown South
	await _capture_shot_02_midtown_swing(out_dir)

	# 3. Shot 03: Street-level close-up showing modular CC-BY Sketchfab pedestrians + NYC traffic + skyscrapers
	await _capture_shot_03_street_crowd_traffic(out_dir)

	# Collect street-level active crowd & traffic stats right when street crowd is fully populated!
	var crowd_stats := _collect_crowd_stats()
	var traffic_stats := _collect_traffic_stats()

	# 4. Shot 04: 1st Person Golden Hour wall-run & skyline vista
	await _capture_shot_04_golden_hour_1st(out_dir)

	var world_stats := _collect_world_stats()
	var landmark_stats := _collect_landmark_stats()

	var vp_size := get_viewport().get_visible_rect().size
	var shot_files := [
		"01_loading_screen.png",
		"02_midtown_swing_3rd.png",
		"03_street_modular_crowd_traffic.png",
		"04_golden_hour_wallrun_1st.png",
	]
	var shots_status: Dictionary = {}
	for fname in shot_files:
		shots_status[fname] = FileAccess.file_exists(out_dir.path_join(fname))

	var report := {
		"version": GameState.VERSION,
		"gpu_name": RenderingServer.get_video_adapter_name(),
		"gpu_vendor": RenderingServer.get_video_adapter_vendor(),
		"renderer": ProjectSettings.get_setting("rendering/renderer/rendering_method", "forward_plus"),
		"resolution": [int(vp_size.x), int(vp_size.y)],
		"quality_preset": GameState.quality_preset,
		"warmup_frames": 90,
		"avg_fps": metrics["avg_fps"],
		"min_fps": metrics["min_fps"],
		"max_fps": metrics["max_fps"],
		"one_percent_low_fps": metrics["one_percent_low_fps"],
		"avg_frame_ms": metrics["avg_frame_ms"],
		"max_frame_ms": metrics["max_frame_ms"],
		"draw_calls": metrics["draw_calls"],
		"total_primitives": metrics["total_primitives"],
		"total_objects": metrics["total_objects"],
		"video_mem_mb": metrics["video_mem_mb"],
		"modular_crowd": crowd_stats,
		"world_stats": world_stats,
		"landmark_stats": landmark_stats,
		"traffic_stats": traffic_stats,
		"screenshots": shots_status,
	}

	var report_path := out_dir.path_join("verify_report.json")
	var f := FileAccess.open(report_path, FileAccess.WRITE)
	if f != null:
		f.store_string(JSON.stringify(report, "\t"))
		f.close()
	print("[Verify] Report written to %s | Avg FPS=%.1f | 1%% Low=%.1f | DrawCalls=%d | GPU=%s" % [
		report_path,
		float(report["avg_fps"]),
		float(report["one_percent_low_fps"]),
		int(report["draw_calls"]),
		str(report["gpu_name"]),
	])
	await get_tree().process_frame
	get_tree().quit(0)


func _run_benchmark_only() -> void:
	var deltas := PackedFloat64Array()
	deltas.resize(90)
	var prev_usec := Time.get_ticks_usec()
	for i in 90:
		await get_tree().process_frame
		var now_usec := Time.get_ticks_usec()
		deltas[i] = maxf(0.0001, float(now_usec - prev_usec) / 1_000_000.0)
		prev_usec = now_usec
	var metrics := _compute_fps_metrics(deltas)
	metrics["gpu_name"] = RenderingServer.get_video_adapter_name()
	metrics["draw_calls"] = int(Performance.get_monitor(Performance.RENDER_TOTAL_DRAW_CALLS_IN_FRAME))
	metrics["total_primitives"] = int(Performance.get_monitor(Performance.RENDER_TOTAL_PRIMITIVES_IN_FRAME))
	print("[Benchmark] %s" % JSON.stringify(metrics))
	get_tree().quit(0)


func _capture_shot_02_midtown_swing(out_dir: String) -> void:
	GameState.set_camera_mode(GameState.CameraMode.THIRD_PERSON)
	GameState.set_time_of_day(GameState.TimeOfDay.GOLDEN_HOUR)
	GameState.set_weather(GameState.WeatherMode.PARTLY_CLOUDY)
	# Iconic 5th Ave Midtown skyscraper canyon beside Empire State Building
	var swing_pos := Vector3(14.0, 96.0, 86.0)
	_teleport_player_internal(swing_pos, 0.26, "Midtown South")
	for _i in 6:
		await get_tree().process_frame

	if spider != null and spider.has_method("set_verify_showcase"):
		spider.call("set_verify_showcase", "midtown_swing")
	elif spider != null and spider.has_method("start_demo_swing"):
		spider.call("start_demo_swing")

	for _f in 14:
		await get_tree().process_frame

	await _save_viewport_png(out_dir.path_join("02_midtown_swing_3rd.png"))


func _capture_shot_03_street_crowd_traffic(out_dir: String) -> void:
	if spider != null and spider.has_method("set_verify_showcase"):
		spider.call("set_verify_showcase", "clear")

	GameState.set_camera_mode(GameState.CameraMode.THIRD_PERSON)
	GameState.set_time_of_day(GameState.TimeOfDay.MIDDAY)
	GameState.set_weather(GameState.WeatherMode.CLEAR)

	# Street level along 5th Ave in Midtown South
	var street_x := 22.0
	var street_z := 62.0
	var ground_y := _sample_ground_y(street_x, street_z)
	var street_pos := Vector3(street_x, ground_y + 0.4, street_z)
	_teleport_player_internal(street_pos, 0.35, "Midtown South")
	if spider != null and spider.has_method("set_verify_showcase"):
		spider.call("set_verify_showcase", "street_walk")

	# Step 34 frames so modular CC-BY Sketchfab pedestrians & NYC yellow cabs/NYPD/buses populate tightly
	for _i in 34:
		await get_tree().process_frame

	var prev_cam := get_viewport().get_camera_3d()
	var street_frame := _find_best_street_crowd_and_traffic_frame(street_pos)
	if not street_frame.is_empty():
		_verify_camera = Camera3D.new()
		_verify_camera.name = "VerifyStreetCloseupCam"
		_verify_camera.fov = 56.0
		_verify_camera.far = 22000.0
		add_child(_verify_camera)
		var cam_p: Vector3 = street_frame["cam_pos"]
		var look_p: Vector3 = street_frame["look_at"]
		_verify_camera.global_position = cam_p
		_verify_camera.look_at(look_p, Vector3.UP)
		_verify_camera.current = true
		for _j in 4:
			await get_tree().process_frame

	await _save_viewport_png(out_dir.path_join("03_street_modular_crowd_traffic.png"))

	if _verify_camera != null:
		if prev_cam != null and is_instance_valid(prev_cam):
			prev_cam.current = true
		_verify_camera.queue_free()
		_verify_camera = null
		await get_tree().process_frame


func _capture_shot_04_golden_hour_1st(out_dir: String) -> void:
	if spider != null and spider.has_method("set_verify_showcase"):
		spider.call("set_verify_showcase", "clear")

	GameState.set_time_of_day(GameState.TimeOfDay.GOLDEN_HOUR)
	GameState.set_weather(GameState.WeatherMode.PARTLY_CLOUDY)
	GameState.set_camera_mode(GameState.CameraMode.FIRST_PERSON)

	# Position beside a real Midtown skyscraper wall along 5th Ave overlooking Empire State & Golden Hour skyline
	var vista_pos := Vector3(58.0, 128.0, 62.0)
	_teleport_player_internal(vista_pos, 0.55, "Midtown South")
	for _i in 6:
		await get_tree().process_frame

	if spider != null and spider.has_method("set_verify_showcase"):
		spider.call("set_verify_showcase", "midtown_swing")

	for _f in 14:
		await get_tree().process_frame

	await _save_viewport_png(out_dir.path_join("04_golden_hour_wallrun_1st.png"))

	if spider != null and spider.has_method("set_verify_showcase"):
		spider.call("set_verify_showcase", "clear")


func _save_viewport_png(out_path: String) -> void:
	await RenderingServer.frame_post_draw
	var vp := get_viewport()
	if vp == null:
		return
	var tex := vp.get_texture()
	if tex == null:
		return
	var img := tex.get_image()
	if img != null:
		var err := img.save_png(out_path)
		print("[Verify] Captured %s (err=%d, %dx%d)" % [out_path, err, img.get_width(), img.get_height()])


func _compute_fps_metrics(deltas: PackedFloat64Array) -> Dictionary:
	var n := deltas.size()
	if n == 0:
		return {"avg_fps": 0.0, "min_fps": 0.0, "max_fps": 0.0, "one_percent_low_fps": 0.0, "avg_frame_ms": 0.0, "max_frame_ms": 0.0}
	var sum_dt := 0.0
	var min_dt := 999.0
	var max_dt := 0.0
	var sorted: Array[float] = []
	sorted.resize(n)
	for i in n:
		var d := deltas[i]
		sum_dt += d
		if d < min_dt:
			min_dt = d
		if d > max_dt:
			max_dt = d
		sorted[i] = d
	sorted.sort()
	var low_count := maxi(1, int(ceil(float(n) * 0.01)))
	var worst_sum := 0.0
	for k in range(n - low_count, n):
		worst_sum += sorted[k]
	var worst_avg := worst_sum / float(low_count)
	var avg_dt := sum_dt / float(n)
	return {
		"avg_fps": snappedf(1.0 / maxf(0.0001, avg_dt), 0.1),
		"min_fps": snappedf(1.0 / maxf(0.0001, max_dt), 0.1),
		"max_fps": snappedf(1.0 / maxf(0.0001, min_dt), 0.1),
		"one_percent_low_fps": snappedf(1.0 / maxf(0.0001, worst_avg), 0.1),
		"avg_frame_ms": snappedf(avg_dt * 1000.0, 0.01),
		"max_frame_ms": snappedf(max_dt * 1000.0, 0.01),
	}


# ==============================================================================
# HELPERS & TELEMETRY QUERIES
# ==============================================================================

func _spawn_dynamic_script(script_path: String, node_name: String) -> Node:
	if not ResourceLoader.exists(script_path):
		push_warning("[MainManhattan] Script not found: %s" % script_path)
		return null
	var scr := load(script_path)
	if scr == null or not (scr is Script):
		push_warning("[MainManhattan] Failed to load Script: %s" % script_path)
		return null
	var inst = (scr as Script).new()
	if inst == null or not (inst is Node):
		push_warning("[MainManhattan] Script %s did not instantiate a Node" % script_path)
		return null
	var node := inst as Node
	node.name = node_name
	add_child(node)
	return node


func _has_prop(obj: Object, prop_name: String) -> bool:
	var id := obj.get_instance_id()
	if not _prop_cache.has(id):
		var set_dict: Dictionary = {}
		for p in obj.get_property_list():
			set_dict[str(p.get("name", ""))] = true
		_prop_cache[id] = set_dict
	return (_prop_cache[id] as Dictionary).has(prop_name)


func _report_stage(cb: Callable, pct: float, stage: String, detail: String) -> void:
	if cb.is_valid():
		cb.call(pct, stage, detail)
	else:
		GameState.loading_progress.emit(pct, stage, detail)


func _get_night_factor() -> float:
	if atmosphere != null and atmosphere.has_method("get_night_factor"):
		return float(atmosphere.call("get_night_factor"))
	match GameState.time_of_day:
		GameState.TimeOfDay.MORNING:
			return 0.14
		GameState.TimeOfDay.MIDDAY:
			return 0.0
		GameState.TimeOfDay.GOLDEN_HOUR:
			return 0.28
		GameState.TimeOfDay.DUSK:
			return 0.78
		GameState.TimeOfDay.MIDNIGHT:
			return 1.0
	return 0.25


func _sample_ground_y(x: float, z: float) -> float:
	if world != null and world.has_method("get_ground_height"):
		var y := float(world.call("get_ground_height", x, z))
		if is_finite(y) and y > -2.0:
			return y
	return 11.5


func _find_best_street_crowd_and_traffic_frame(ref_pos: Vector3) -> Dictionary:
	var peds: Array[Vector3] = []
	if crowd != null and _has_prop(crowd, "_walkers"):
		var walkers_var: Variant = crowd.get("_walkers")
		if walkers_var is Array:
			for w in (walkers_var as Array):
				if w != null and bool(w.get("active")):
					var wp := Vector3(float(w.get("pos_x")), float(w.get("pos_y")), float(w.get("pos_z")))
					if wp.distance_squared_to(ref_pos) <= 110.0 * 110.0:
						peds.append(wp)

	var cars: Array[Vector3] = []
	if traffic != null and _has_prop(traffic, "_agents"):
		var agents_var: Variant = traffic.get("_agents")
		if agents_var is Array:
			for a in (agents_var as Array):
				if a != null and bool(a.get("active")):
					var cp := Vector3(float(a.get("pos_x")), float(a.get("pos_y")), float(a.get("pos_z")))
					if cp.distance_squared_to(ref_pos) <= 125.0 * 125.0:
						cars.append(cp)

	if peds.is_empty():
		return {}

	# Prefer a lively sidewalk cluster that ALSO has NYC yellow cabs / vehicles nearby!
	var best_ped := peds[0]
	var best_car := Vector3.ZERO
	var has_car := false
	var best_score := -1e9
	for p in peds:
		var ped_neighbors := 0
		for q in peds:
			if p.distance_squared_to(q) <= 16.0 * 16.0:
				ped_neighbors += 1
		var near_car := Vector3.ZERO
		var near_car_d := 999.0
		var car_neighbors := 0
		for c in cars:
			var d := p.distance_to(c)
			if d <= 26.0:
				car_neighbors += 1
				if d < near_car_d:
					near_car_d = d
					near_car = c
		var score := float(ped_neighbors) * 1.6 + float(car_neighbors) * 2.8 - p.distance_to(ref_pos) * 0.02
		if score > best_score:
			best_score = score
			best_ped = p
			best_car = near_car
			has_car = car_neighbors > 0

	var target := best_ped
	var view_dir := Vector3(-0.45, 0.0, -0.89).normalized()
	if has_car:
		# Place camera looking diagonally across modular pedestrians toward street traffic & skyscrapers
		target = best_ped.lerp(best_car, 0.42)
		var to_car := Vector3(best_car.x - best_ped.x, 0.0, best_car.z - best_ped.z)
		if to_car.length() > 1.0:
			view_dir = to_car.normalized()
	var side := Vector3(-view_dir.z, 0.0, view_dir.x)
	var cam_pos := best_ped - view_dir * 6.5 + side * 2.8
	cam_pos.y = _sample_ground_y(cam_pos.x, cam_pos.z) + 2.15
	var look_at := Vector3(target.x, target.y + 1.55, target.z) + view_dir * 4.5
	return {"cam_pos": cam_pos, "look_at": look_at}


func _query_enemy_positions() -> Array:
	var out: Array = []
	if enemies == null:
		return out
	if _has_prop(enemies, "_enemies"):
		var arr: Variant = enemies.get("_enemies")
		if arr is Array:
			for e in (arr as Array):
				if e != null and bool(e.get("active")) and int(e.get("state")) != 5:
					var p: Variant = e.get("pos")
					if p is Vector3:
						out.append(p)
	return out


func _query_anchor_ready() -> bool:
	if spider == null:
		return false
	if spider.has_method("is_anchor_ready"):
		return bool(spider.call("is_anchor_ready"))
	if _has_prop(spider, "anchor_ready"):
		return bool(spider.get("anchor_ready"))
	return false


func _collect_crowd_stats() -> Dictionary:
	if crowd != null and crowd.has_method("get_stats"):
		var st: Variant = crowd.call("get_stats")
		if st is Dictionary:
			return st as Dictionary
	return {"loaded": crowd != null}


func _collect_world_stats() -> Dictionary:
	var out := {"loaded": world != null}
	if world != null and world.has_method("get_loaded_tile_count"):
		out["loaded_tiles"] = int(world.call("get_loaded_tile_count"))
	return out


func _collect_landmark_stats() -> Dictionary:
	var out := {"loaded": landmarks != null}
	if landmarks != null and _has_prop(landmarks, "_loaded_landmarks"):
		var arr: Variant = landmarks.get("_loaded_landmarks")
		if arr is Array:
			out["loaded_count"] = (arr as Array).size()
	return out


func _collect_traffic_stats() -> Dictionary:
	var out := {"loaded": traffic != null}
	if traffic != null and _has_prop(traffic, "_agents"):
		var arr: Variant = traffic.get("_agents")
		if arr is Array:
			var cnt := 0
			for a in (arr as Array):
				if a != null and bool(a.get("active")):
					cnt += 1
			out["active_vehicles"] = cnt
	return out


func _resolve_default_spawn() -> Dictionary:
	if ResourceLoader.exists(PATH_SPATIAL_FMT):
		var fmt := load(PATH_SPATIAL_FMT)
		if fmt != null and fmt.has_method("get_spawn_points"):
			var raw: Variant = fmt.call("get_spawn_points")
			if raw is Array and raw.size() > 0 and raw[0] is Dictionary:
				var d: Dictionary = raw[0]
				var pos: Vector3 = d["pos"] if (d.has("pos") and d["pos"] is Vector3) else DEFAULT_SPAWN_POS
				return {
					"pos": pos,
					"yaw": float(d.get("yaw", DEFAULT_SPAWN_YAW)),
					"district": str(d.get("district", DEFAULT_SPAWN_DISTRICT)),
				}
	return {
		"pos": DEFAULT_SPAWN_POS,
		"yaw": DEFAULT_SPAWN_YAW,
		"district": DEFAULT_SPAWN_DISTRICT,
	}
