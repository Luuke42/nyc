class_name AtmosphereWeather
extends Node3D
## Dynamic Manhattan Time-of-Day Lighting, Volumetric Sky/Clouds, Weather Storm Rain,
## Lightning Flashes & Unified PBR Shader Uniform Synchronization.
## Super Hero New York v3.0.0 (Native Godot 4.8 Vulkan Forward+ / Mobile Quest 3S).

const WorldClass = preload("res://godot/scripts/world/manhattan_world.gd")

var _world: WorldClass
var _world_env: WorldEnvironment
var _env: Environment
var _sky_material: ShaderMaterial
var _sun_light: DirectionalLight3D
var _rain_particles: GPUParticles3D
var _rain_process_mat: ParticleProcessMaterial

# Live interpolated atmospheric state
var _cur_night_factor: float = 0.22
var _cur_wetness: float = 0.0
var _cur_cloud_coverage: float = 0.44
var _cur_storm_darkness: float = 0.0
var _cur_sun_dir: Vector3 = Vector3(0.45, 0.22, -0.86).normalized()
var _cur_sun_color: Color = Color(1.0, 0.72, 0.40)
var _cur_zenith_color: Color = Color(0.11, 0.24, 0.48)
var _cur_horizon_color: Color = Color(0.95, 0.57, 0.33)
var _cur_fog_color: Color = Color(0.68, 0.52, 0.44)
var _cur_sun_energy: float = 2.45
var _cur_ambient_energy: float = 0.72
var _cur_fog_density: float = 0.00038

# Target atmospheric state (driven by TimeOfDay + WeatherMode)
var _tgt_night_factor: float = 0.22
var _tgt_wetness: float = 0.0
var _tgt_cloud_coverage: float = 0.44
var _tgt_storm_darkness: float = 0.0
var _tgt_sun_dir: Vector3 = Vector3(0.45, 0.22, -0.86).normalized()
var _tgt_sun_color: Color = Color(1.0, 0.72, 0.40)
var _tgt_zenith_color: Color = Color(0.11, 0.24, 0.48)
var _tgt_horizon_color: Color = Color(0.95, 0.57, 0.33)
var _tgt_fog_color: Color = Color(0.68, 0.52, 0.44)
var _tgt_sun_energy: float = 2.45
var _tgt_ambient_energy: float = 0.72
var _tgt_fog_density: float = 0.00038

# Lightning flash state during RAIN_STORM
var _lightning_flash: float = 0.0
var _lightning_timer: float = 4.5
var _rng := RandomNumberGenerator.new()
var _is_setup: bool = false


func setup(world: WorldClass) -> void:
	if _is_setup:
		_world = world
		_push_shader_uniforms()
		return
	_is_setup = true
	_world = world
	_rng.randomize()

	_create_sky_and_environment()
	_create_directional_sun()
	_create_rain_particles()

	if not GameState.time_of_day_changed.is_connected(_on_time_of_day_changed):
		GameState.time_of_day_changed.connect(_on_time_of_day_changed)
	if not GameState.weather_changed.is_connected(_on_weather_changed):
		GameState.weather_changed.connect(_on_weather_changed)
	if not GameState.quality_changed.is_connected(_on_quality_changed):
		GameState.quality_changed.connect(_on_quality_changed)

	_recompute_targets(true)
	_apply_quality_settings(GameState.quality_preset)
	_apply_lighting_and_env()
	_push_shader_uniforms()


func update_atmosphere(player_pos: Vector3, delta: float) -> void:
	if not _is_setup:
		return

	var lerp_t := clampf(delta * 2.4, 0.0, 1.0)
	_cur_night_factor = lerpf(_cur_night_factor, _tgt_night_factor, lerp_t)
	_cur_wetness = lerpf(_cur_wetness, _tgt_wetness, lerp_t * 0.75)
	_cur_cloud_coverage = lerpf(_cur_cloud_coverage, _tgt_cloud_coverage, lerp_t)
	_cur_storm_darkness = lerpf(_cur_storm_darkness, _tgt_storm_darkness, lerp_t)
	_cur_sun_dir = _cur_sun_dir.lerp(_tgt_sun_dir, lerp_t).normalized()
	_cur_sun_color = _cur_sun_color.lerp(_tgt_sun_color, lerp_t)
	_cur_zenith_color = _cur_zenith_color.lerp(_tgt_zenith_color, lerp_t)
	_cur_horizon_color = _cur_horizon_color.lerp(_tgt_horizon_color, lerp_t)
	_cur_fog_color = _cur_fog_color.lerp(_tgt_fog_color, lerp_t)
	_cur_sun_energy = lerpf(_cur_sun_energy, _tgt_sun_energy, lerp_t)
	_cur_ambient_energy = lerpf(_cur_ambient_energy, _tgt_ambient_energy, lerp_t)
	_cur_fog_density = lerpf(_cur_fog_density, _tgt_fog_density, lerp_t)

	# Rain storm particle positioning & dynamic lightning flashes
	var is_storm := GameState.weather_mode == GameState.WeatherMode.RAIN_STORM
	if _rain_particles != null:
		_rain_particles.emitting = is_storm
		if is_storm:
			var rain_target := player_pos + Vector3(0.0, 26.0, 0.0)
			if _rain_particles.is_inside_tree():
				_rain_particles.global_position = rain_target
			else:
				_rain_particles.position = rain_target

	if is_storm:
		_lightning_timer -= delta
		if _lightning_timer <= 0.0:
			_lightning_flash = _rng.randf_range(0.75, 1.0)
			_lightning_timer = _rng.randf_range(4.2, 11.5)
		_lightning_flash = maxf(0.0, _lightning_flash - delta * 3.8)
	else:
		_lightning_flash = maxf(0.0, _lightning_flash - delta * 6.0)

	_apply_lighting_and_env()
	_push_shader_uniforms()


func get_night_factor() -> float:
	return _cur_night_factor


func get_wetness() -> float:
	return _cur_wetness


# ==============================================================================
# Environment, Sky, Sun & Rain Setup
# ==============================================================================

func _create_sky_and_environment() -> void:
	var sky_shader := load("res://godot/shaders/nyc_sky_clouds.gdshader") as Shader
	_sky_material = ShaderMaterial.new()
	_sky_material.shader = sky_shader

	var sky := Sky.new()
	sky.sky_material = _sky_material
	sky.process_mode = Sky.PROCESS_MODE_REALTIME
	sky.radiance_size = Sky.RADIANCE_SIZE_256

	_env = Environment.new()
	_env.background_mode = Environment.BG_SKY
	_env.sky = sky
	_env.ambient_light_source = Environment.AMBIENT_SOURCE_SKY
	_env.ambient_light_sky_contribution = 0.85
	_env.reflected_light_source = Environment.REFLECTION_SOURCE_SKY

	# ACES Filmic cinematic tone mapping & subtle bloom for Times Square neon / sun glints
	_env.tonemap_mode = Environment.TONE_MAPPER_ACES
	_env.tonemap_exposure = 1.05
	_env.tonemap_white = 6.0
	_env.glow_enabled = true
	_env.glow_intensity = 0.45
	_env.glow_bloom = 0.14
	_env.glow_hdr_threshold = 1.05
	_env.glow_blend_mode = Environment.GLOW_BLEND_MODE_SOFTLIGHT

	# Subtle aerial perspective depth haze blending Manhattan skyline cleanly
	_env.fog_enabled = true
	_env.fog_mode = Environment.FOG_MODE_EXPONENTIAL
	_env.fog_aerial_perspective = 0.68
	_env.fog_sky_affect = 0.28

	# Balanced SSAO enabled only on Ultra (architectural shader AO handles High/Medium/Quest cleanly at 70+ FPS)
	_env.ssao_enabled = false
	_env.ssao_radius = 2.6
	_env.ssao_intensity = 1.35

	_world_env = WorldEnvironment.new()
	_world_env.name = "ManhattanEnvironment"
	_world_env.environment = _env
	add_child(_world_env)


func _create_directional_sun() -> void:
	_sun_light = DirectionalLight3D.new()
	_sun_light.name = "ManhattanSunLight"
	_sun_light.shadow_enabled = true
	_sun_light.directional_shadow_mode = DirectionalLight3D.SHADOW_PARALLEL_4_SPLITS
	_sun_light.directional_shadow_max_distance = 220.0
	_sun_light.directional_shadow_fade_start = 0.82
	_sun_light.directional_shadow_blend_splits = true
	_sun_light.shadow_bias = 0.06
	_sun_light.shadow_normal_bias = 1.4
	add_child(_sun_light)


func _create_rain_particles() -> void:
	_rain_process_mat = ParticleProcessMaterial.new()
	_rain_process_mat.emission_shape = ParticleProcessMaterial.EMISSION_SHAPE_BOX
	_rain_process_mat.emission_box_extents = Vector3(52.0, 20.0, 52.0)
	_rain_process_mat.direction = Vector3(0.14, -1.0, 0.08).normalized()
	_rain_process_mat.spread = 3.5
	_rain_process_mat.initial_velocity_min = 38.0
	_rain_process_mat.initial_velocity_max = 52.0
	_rain_process_mat.gravity = Vector3(0.0, -24.0, 0.0)
	_rain_process_mat.color = Color(0.76, 0.84, 0.94, 0.36)

	var streak_mesh := QuadMesh.new()
	streak_mesh.size = Vector2(0.045, 1.45)

	var streak_mat := StandardMaterial3D.new()
	streak_mat.transparency = BaseMaterial3D.TRANSPARENCY_ALPHA
	streak_mat.shading_mode = BaseMaterial3D.SHADING_MODE_UNSHADED
	streak_mat.cull_mode = BaseMaterial3D.CULL_DISABLED
	streak_mat.billboard_mode = BaseMaterial3D.BILLBOARD_FIXED_Y
	streak_mat.albedo_color = Color(0.78, 0.86, 0.96, 0.38)
	streak_mesh.material = streak_mat

	_rain_particles = GPUParticles3D.new()
	_rain_particles.name = "StormRainParticles"
	_rain_particles.amount = 2200
	_rain_particles.lifetime = 1.35
	_rain_particles.preprocess = 0.5
	_rain_particles.visibility_aabb = AABB(Vector3(-75.0, -65.0, -75.0), Vector3(150.0, 100.0, 150.0))
	_rain_particles.process_material = _rain_process_mat
	_rain_particles.draw_pass_1 = streak_mesh
	_rain_particles.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	_rain_particles.emitting = false
	add_child(_rain_particles)


# ==============================================================================
# Presets, Quality Tuning & Shader Uniform Push
# ==============================================================================

func _on_time_of_day_changed(_tod: int) -> void:
	_recompute_targets(false)


func _on_weather_changed(_weather: int) -> void:
	_recompute_targets(false)


func _on_quality_changed(preset: int) -> void:
	_apply_quality_settings(preset)


func _apply_quality_settings(preset: int) -> void:
	if _sun_light == null or _env == null:
		return

	match preset:
		GameState.QualityPreset.QUEST_MOBILE:
			RenderingServer.directional_shadow_atlas_set_size(1024, false)
			_sun_light.directional_shadow_mode = DirectionalLight3D.SHADOW_PARALLEL_2_SPLITS
			_sun_light.directional_shadow_max_distance = 175.0
			_sun_light.directional_shadow_blend_splits = false
			_env.ssao_enabled = false
			_env.glow_enabled = true
			if _rain_particles != null:
				_rain_particles.amount = 850
		GameState.QualityPreset.MEDIUM:
			RenderingServer.directional_shadow_atlas_set_size(1024, true)
			_sun_light.directional_shadow_mode = DirectionalLight3D.SHADOW_PARALLEL_2_SPLITS
			_sun_light.directional_shadow_max_distance = 200.0
			_sun_light.directional_shadow_blend_splits = true
			_env.ssao_enabled = false
			_env.glow_enabled = true
			if _rain_particles != null:
				_rain_particles.amount = 1400
		GameState.QualityPreset.HIGH_GTX1650:
			RenderingServer.directional_shadow_atlas_set_size(2048, true)
			_sun_light.directional_shadow_mode = DirectionalLight3D.SHADOW_PARALLEL_2_SPLITS
			_sun_light.directional_shadow_max_distance = 185.0
			_sun_light.directional_shadow_blend_splits = false
			_env.ssao_enabled = false
			_env.glow_enabled = true
			if _rain_particles != null:
				_rain_particles.amount = 1800
		GameState.QualityPreset.ULTRA:
			RenderingServer.directional_shadow_atlas_set_size(2048, true)
			_sun_light.directional_shadow_mode = DirectionalLight3D.SHADOW_PARALLEL_4_SPLITS
			_sun_light.directional_shadow_max_distance = 240.0
			_sun_light.directional_shadow_blend_splits = true
			_env.ssao_enabled = true
			_env.glow_enabled = true
			if _rain_particles != null:
				_rain_particles.amount = 3200


func _recompute_targets(snap_immediately: bool) -> void:
	# 1. Base palette & sun elevation from TimeOfDay
	match GameState.time_of_day:
		GameState.TimeOfDay.MORNING:
			_tgt_night_factor = 0.08
			_tgt_sun_dir = Vector3(0.82, 0.36, -0.44).normalized()
			_tgt_sun_color = Color(1.0, 0.86, 0.68)
			_tgt_zenith_color = Color(0.16, 0.38, 0.72)
			_tgt_horizon_color = Color(0.95, 0.78, 0.64)
			_tgt_fog_color = Color(0.76, 0.74, 0.76)
			_tgt_sun_energy = 2.35
			_tgt_ambient_energy = 0.82
			_tgt_fog_density = 0.00032
		GameState.TimeOfDay.MIDDAY:
			_tgt_night_factor = 0.0
			_tgt_sun_dir = Vector3(0.32, 0.84, 0.44).normalized()
			_tgt_sun_color = Color(1.0, 0.97, 0.91)
			_tgt_zenith_color = Color(0.12, 0.36, 0.76)
			_tgt_horizon_color = Color(0.68, 0.83, 0.96)
			_tgt_fog_color = Color(0.66, 0.77, 0.88)
			_tgt_sun_energy = 2.85
			_tgt_ambient_energy = 0.95
			_tgt_fog_density = 0.00024
		GameState.TimeOfDay.GOLDEN_HOUR:
			# Iconic Manhattanhenge sunset slicing right down 34th/42nd St canyons!
			_tgt_night_factor = 0.22
			_tgt_sun_dir = Vector3(-0.84, 0.22, -0.49).normalized()
			_tgt_sun_color = Color(1.0, 0.68, 0.34)
			_tgt_zenith_color = Color(0.11, 0.23, 0.48)
			_tgt_horizon_color = Color(0.98, 0.56, 0.30)
			_tgt_fog_color = Color(0.74, 0.52, 0.40)
			_tgt_sun_energy = 2.55
			_tgt_ambient_energy = 0.74
			_tgt_fog_density = 0.00036
		GameState.TimeOfDay.DUSK:
			_tgt_night_factor = 0.72
			_tgt_sun_dir = Vector3(-0.88, 0.08, -0.46).normalized()
			_tgt_sun_color = Color(0.92, 0.44, 0.36)
			_tgt_zenith_color = Color(0.05, 0.09, 0.24)
			_tgt_horizon_color = Color(0.56, 0.28, 0.38)
			_tgt_fog_color = Color(0.24, 0.20, 0.32)
			_tgt_sun_energy = 0.85
			_tgt_ambient_energy = 0.48
			_tgt_fog_density = 0.00044
		GameState.TimeOfDay.MIDNIGHT:
			_tgt_night_factor = 1.0
			_tgt_sun_dir = Vector3(0.42, 0.52, -0.74).normalized()
			_tgt_sun_color = Color(0.52, 0.66, 0.92) # Cool silver moonlight
			_tgt_zenith_color = Color(0.015, 0.025, 0.065)
			_tgt_horizon_color = Color(0.08, 0.10, 0.18)
			_tgt_fog_color = Color(0.05, 0.07, 0.12)
			_tgt_sun_energy = 0.44
			_tgt_ambient_energy = 0.34
			_tgt_fog_density = 0.00048

	# 2. Apply WeatherMode modifiers
	match GameState.weather_mode:
		GameState.WeatherMode.CLEAR:
			_tgt_cloud_coverage = 0.14
			_tgt_wetness = 0.0
			_tgt_storm_darkness = 0.0
		GameState.WeatherMode.PARTLY_CLOUDY:
			_tgt_cloud_coverage = 0.44
			_tgt_wetness = 0.0
			_tgt_storm_darkness = 0.0
		GameState.WeatherMode.OVERCAST:
			_tgt_cloud_coverage = 0.84
			_tgt_wetness = 0.28
			_tgt_storm_darkness = 0.38
			_tgt_sun_energy *= 0.46
			_tgt_fog_density *= 1.45
			_tgt_fog_color = _tgt_fog_color.lerp(Color(0.32, 0.35, 0.40), 0.55)
		GameState.WeatherMode.RAIN_STORM:
			_tgt_cloud_coverage = 0.97
			_tgt_wetness = 0.96
			_tgt_storm_darkness = 0.78
			_tgt_sun_energy *= 0.24
			_tgt_ambient_energy *= 0.78
			_tgt_fog_density *= 2.15
			_tgt_fog_color = _tgt_fog_color.lerp(Color(0.14, 0.17, 0.22), 0.72)

	if snap_immediately:
		_cur_night_factor = _tgt_night_factor
		_cur_wetness = _tgt_wetness
		_cur_cloud_coverage = _tgt_cloud_coverage
		_cur_storm_darkness = _tgt_storm_darkness
		_cur_sun_dir = _tgt_sun_dir
		_cur_sun_color = _tgt_sun_color
		_cur_zenith_color = _tgt_zenith_color
		_cur_horizon_color = _tgt_horizon_color
		_cur_fog_color = _tgt_fog_color
		_cur_sun_energy = _tgt_sun_energy
		_cur_ambient_energy = _tgt_ambient_energy
		_cur_fog_density = _tgt_fog_density


func _apply_lighting_and_env() -> void:
	if _sun_light != null:
		# DirectionalLight3D shines along its local -Z axis, so look_at(-sun_dir) points light FROM sun_dir!
		var up_ref := Vector3.UP if absf(_cur_sun_dir.y) < 0.98 else Vector3.FORWARD
		_sun_light.basis = Basis.looking_at(-_cur_sun_dir, up_ref)
		_sun_light.light_color = _cur_sun_color.lerp(Color(0.76, 0.88, 1.0), _lightning_flash * 0.75)
		_sun_light.light_energy = _cur_sun_energy + _lightning_flash * 2.4

	if _env != null:
		_env.ambient_light_energy = _cur_ambient_energy + _lightning_flash * 0.55
		_env.fog_light_color = _cur_fog_color
		_env.fog_density = _cur_fog_density
		_env.fog_sun_scatter = lerpf(0.28, 0.05, _cur_storm_darkness) * (1.0 - _cur_night_factor * 0.85)


func _push_shader_uniforms() -> void:
	var sun_col_v := Vector3(_cur_sun_color.r, _cur_sun_color.g, _cur_sun_color.b)
	var zenith_v := Vector3(_cur_zenith_color.r, _cur_zenith_color.g, _cur_zenith_color.b)
	var horizon_v := Vector3(_cur_horizon_color.r, _cur_horizon_color.g, _cur_horizon_color.b)
	var sky_tint_v := zenith_v.lerp(horizon_v, 0.45)

	# 1. Sky & Volumetric Clouds Shader
	if _sky_material != null:
		_sky_material.set_shader_parameter("sun_dir", _cur_sun_dir)
		_sky_material.set_shader_parameter("sun_color", sun_col_v)
		_sky_material.set_shader_parameter("zenith_color", zenith_v)
		_sky_material.set_shader_parameter("horizon_color", horizon_v)
		_sky_material.set_shader_parameter("cloud_coverage", _cur_cloud_coverage)
		_sky_material.set_shader_parameter("storm_darkness", _cur_storm_darkness)
		_sky_material.set_shader_parameter("night_factor", _cur_night_factor)
		_sky_material.set_shader_parameter("lightning_flash", _lightning_flash)

	if _world == null:
		return

	# 2. Manhattan Buildings + 14km Skyline LOD Shaders
	for mat in [_world.building_material, _world.get_skyline_material()]:
		if mat != null:
			mat.set_shader_parameter("night_factor", _cur_night_factor)
			mat.set_shader_parameter("wetness", _cur_wetness)
			mat.set_shader_parameter("sun_dir", _cur_sun_dir)
			mat.set_shader_parameter("sky_tint", sky_tint_v)

	# 3. NYC Asphalt & Sidewalk Rain-Puddle Shader
	if _world.road_material != null:
		_world.road_material.set_shader_parameter("night_factor", _cur_night_factor)
		_world.road_material.set_shader_parameter("wetness", _cur_wetness)
		_world.road_material.set_shader_parameter("sun_dir", _cur_sun_dir)
		_world.road_material.set_shader_parameter("sky_tint", sky_tint_v)

	# 4. Hudson & East River Water Shader
	if _world.water_material != null:
		_world.water_material.set_shader_parameter("night_factor", _cur_night_factor)
		_world.water_material.set_shader_parameter("wetness", _cur_wetness)
		_world.water_material.set_shader_parameter("sun_dir", _cur_sun_dir)
		_world.water_material.set_shader_parameter("sun_color", sun_col_v)
		_world.water_material.set_shader_parameter("sky_horizon_color", horizon_v)
		_world.water_material.set_shader_parameter("sky_zenith_color", zenith_v)
		_world.water_material.set_shader_parameter("wave_chop", lerpf(0.85, 2.15, _cur_storm_darkness))
