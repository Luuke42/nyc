extends Node
## Global runtime state & quality/camera/weather coordinator for Super Hero New York v3.0.0.

const VERSION := "3.0.0"

enum CameraMode { THIRD_PERSON = 0, FIRST_PERSON = 1, VR = 2 }
enum QualityPreset { QUEST_MOBILE = 0, MEDIUM = 1, HIGH_GTX1650 = 2, ULTRA = 3 }
enum TimeOfDay { MORNING = 0, MIDDAY = 1, GOLDEN_HOUR = 2, DUSK = 3, MIDNIGHT = 4 }
enum WeatherMode { CLEAR = 0, PARTLY_CLOUDY = 1, OVERCAST = 2, RAIN_STORM = 3 }
enum SuitId { PS5_ADVANCED = 0, PS5_SYMBIOTE = 1, CLASSIC = 2 }

signal camera_mode_changed(mode: int)
signal quality_changed(preset: int)
signal time_of_day_changed(tod: int)
signal weather_changed(weather: int)
signal suit_changed(suit: int)
signal teleport_requested(pos: Vector3, yaw: float, district: String)
signal menu_toggled(is_open: bool)
signal loading_progress(pct: float, stage: String, detail: String)

var camera_mode: int = CameraMode.THIRD_PERSON
var quality_preset: int = QualityPreset.HIGH_GTX1650
var time_of_day: int = TimeOfDay.GOLDEN_HOUR
var weather_mode: int = WeatherMode.PARTLY_CLOUDY
var suit_id: int = SuitId.PS5_ADVANCED
var menu_open: bool = false
var music_volume: float = 0.72
var sfx_volume: float = 0.85

# Live telemetry updated by player controller (read by HUD & adaptive soundtrack)
var player_position: Vector3 = Vector3(28.0, 215.0, 42.0)
var player_velocity: Vector3 = Vector3.ZERO
var player_yaw: float = PI + 0.12
var player_speed_kmh: float = 0.0
var player_altitude_m: float = 215.0
var is_swinging: bool = false
var is_wall_running: bool = false
var is_diving: bool = false
var is_grounded: bool = false
var swing_intensity: float = 0.0 # 0.0 = calm walking, 1.0 = exhilarating swing/dive
var current_district: String = "Midtown South"
var player_hp: float = 100.0
var player_max_hp: float = 100.0
var enemies_nearby: int = 0
var enemies_defeated: int = 0

# Verification / Benchmark CLI flags
var verify_shots_dir: String = ""
var benchmark_mode: bool = false


func _ready() -> void:
	_parse_cli()
	if OS.has_feature("android") or OS.has_feature("quest3"):
		quality_preset = QualityPreset.QUEST_MOBILE
		camera_mode = CameraMode.VR
	else:
		quality_preset = QualityPreset.HIGH_GTX1650


func _parse_cli() -> void:
	var all_args: Array[String] = []
	for a in OS.get_cmdline_args():
		all_args.append(str(a))
	for a in OS.get_cmdline_user_args():
		all_args.append(str(a))
	for i in all_args.size():
		var arg := all_args[i]
		if arg == "--benchmark":
			benchmark_mode = true
		elif arg.begins_with("--verify-shots="):
			verify_shots_dir = arg.substr("--verify-shots=".length())
		elif arg == "--verify-shots" and i + 1 < all_args.size():
			verify_shots_dir = all_args[i + 1]


func set_camera_mode(mode: int) -> void:
	if mode == CameraMode.VR:
		if not XRManager.is_vr_active():
			if not XRManager.try_enter_vr():
				# Graceful fallback to 1st person if no HMD connected
				mode = CameraMode.FIRST_PERSON
	else:
		if XRManager.is_vr_active():
			XRManager.exit_vr()
	if camera_mode != mode:
		camera_mode = mode
		camera_mode_changed.emit(mode)


func set_quality(preset: int) -> void:
	preset = clampi(preset, QualityPreset.QUEST_MOBILE, QualityPreset.ULTRA)
	quality_preset = preset
	_apply_viewport_quality(preset)
	quality_changed.emit(preset)


func _apply_viewport_quality(preset: int) -> void:
	var vp := get_viewport()
	if vp == null:
		return
	match preset:
		QualityPreset.QUEST_MOBILE:
			vp.msaa_3d = Viewport.MSAA_2X
			vp.screen_space_aa = Viewport.SCREEN_SPACE_AA_DISABLED
			vp.scaling_3d_scale = 0.85
		QualityPreset.MEDIUM:
			vp.msaa_3d = Viewport.MSAA_DISABLED
			vp.screen_space_aa = Viewport.SCREEN_SPACE_AA_FXAA
			vp.scaling_3d_scale = 0.85
		QualityPreset.HIGH_GTX1650:
			vp.msaa_3d = Viewport.MSAA_DISABLED
			vp.screen_space_aa = Viewport.SCREEN_SPACE_AA_FXAA
			vp.scaling_3d_scale = 1.0
		QualityPreset.ULTRA:
			vp.msaa_3d = Viewport.MSAA_2X
			vp.screen_space_aa = Viewport.SCREEN_SPACE_AA_FXAA
			vp.scaling_3d_scale = 1.0


func set_time_of_day(tod: int) -> void:
	tod = clampi(tod, TimeOfDay.MORNING, TimeOfDay.MIDNIGHT)
	if time_of_day != tod:
		time_of_day = tod
		time_of_day_changed.emit(tod)


func set_weather(weather: int) -> void:
	weather = clampi(weather, WeatherMode.CLEAR, WeatherMode.RAIN_STORM)
	if weather_mode != weather:
		weather_mode = weather
		weather_changed.emit(weather)


func set_suit(suit: int) -> void:
	suit = clampi(suit, SuitId.PS5_ADVANCED, SuitId.CLASSIC)
	if suit_id != suit:
		suit_id = suit
		suit_changed.emit(suit)


func request_teleport(pos: Vector3, yaw: float, district: String) -> void:
	current_district = district
	teleport_requested.emit(pos, yaw, district)


func set_menu_open(open: bool) -> void:
	if menu_open == open:
		return
	menu_open = open
	if not XRManager.is_vr_active():
		Input.mouse_mode = Input.MOUSE_MODE_VISIBLE if open else Input.MOUSE_MODE_CAPTURED
	menu_toggled.emit(open)


func get_tile_stream_radius() -> int:
	match quality_preset:
		QualityPreset.QUEST_MOBILE:
			return 1 # 3x3 tiles (1.5km) + full 14km skyline LOD = locked 72-90 FPS on Quest 3S!
		QualityPreset.MEDIUM:
			return 1 # 3x3 tiles (1.5km) + 14km skyline LOD
		QualityPreset.HIGH_GTX1650:
			return 1 # 3x3 high-detail tiles (1.53km) + 6,255-tower 14km skyline LOD + 16 GLB landmarks = locked 60-100+ FPS on GTX 1650!
		QualityPreset.ULTRA:
			return 2 # 5x5 high-detail tiles (2.56km)
	return 1


func get_crowd_budget() -> int:
	match quality_preset:
		QualityPreset.QUEST_MOBILE:
			return 44
		QualityPreset.MEDIUM:
			return 96
		QualityPreset.HIGH_GTX1650:
			return 150
		QualityPreset.ULTRA:
			return 240
	return 140


func get_vehicle_budget() -> int:
	match quality_preset:
		QualityPreset.QUEST_MOBILE:
			return 36
		QualityPreset.MEDIUM:
			return 72
		QualityPreset.HIGH_GTX1650:
			return 110
		QualityPreset.ULTRA:
			return 160
	return 100


func update_district_from_pos(pos: Vector3) -> void:
	# Manhattan coords: Origin (0,0) = Empire State Building (34th St & 5th Ave), -Z = North, +X = East
	var z := pos.z
	var x := pos.x
	if z > 3500.0:
		current_district = "Financial District"
	elif z > 2500.0:
		current_district = "Tribeca / SoHo" if x < 0.0 else "Lower East Side"
	elif z > 1200.0:
		current_district = "Greenwich Village" if x < 200.0 else "East Village"
	elif z > 450.0:
		current_district = "Chelsea" if x < -450.0 else "Flatiron District"
	elif z > -400.0:
		current_district = "Hudson Yards" if x < -950.0 else ("Midtown East" if x > 550.0 else "Midtown South")
	elif z > -1400.0:
		current_district = "Hell's Kitchen" if x < -450.0 else ("Theater District / Times Sq" if x < 220.0 else "Midtown East")
	elif z > -4200.0:
		if absf(x - 1050.0) < 550.0:
			current_district = "Central Park"
		else:
			current_district = "Upper West Side" if x < 1050.0 else "Upper East Side"
	elif z > -7500.0:
		current_district = "Harlem"
	else:
		current_district = "Washington Heights"
