class_name HudAndMenu
extends CanvasLayer
## Minimal AAA HUD & Translucent Pause/Settings Overlay for Super Hero New York v3.0.0.
## STRICT WORKSPACE RULE: ZERO trick banners, ZERO trick-name overlays, ZERO combo-lines!

const SPATIAL_FORMAT_PATH := "res://godot/scripts/world/spatial_format.gd"

var _hud_root: Control
var _reticle: _ReticleView
var _radar: _ManhattanRadar
var _district_label: Label
var _speed_label: Label
var _alt_label: Label
var _hp_container: VBoxContainer
var _hp_fill: ColorRect
var _hp_text: Label
var _fps_label: Label
var _fps_panel_sb: StyleBoxFlat

var _cam_hud_btns: Dictionary = {}
var _menu_overlay: ColorRect
var _quality_btns: Dictionary = {}
var _cam_menu_btns: Dictionary = {}
var _suit_btns: Dictionary = {}
var _tod_btns: Dictionary = {}
var _weather_btns: Dictionary = {}
var _music_slider: HSlider
var _music_val_lbl: Label
var _sfx_slider: HSlider
var _sfx_val_lbl: Label
var _teleport_list: VBoxContainer

var _fps_accum: float = 0.0
var _fps_frames: int = 0
var _fps_timer: float = 0.0
var _anchor_ready: bool = false
var _enemy_positions: Array[Vector3] = []
var _landmarks_2d: Array[Dictionary] = []
var _spawn_points: Array[Dictionary] = []
var _gameplay_active: bool = false


func _ready() -> void:
	layer = 10
	process_mode = Node.PROCESS_MODE_ALWAYS
	_load_spawn_and_landmark_data()
	_build_hud()
	_build_pause_menu()
	_connect_signals()
	_sync_all_button_states()
	_menu_overlay.visible = GameState.menu_open


func set_gameplay_active(active: bool) -> void:
	_gameplay_active = active
	if _hud_root != null:
		_hud_root.visible = active


func set_anchor_ready(ready: bool) -> void:
	_anchor_ready = ready


func update_radar_enemies(positions: Array) -> void:
	_enemy_positions.clear()
	for p in positions:
		if p is Vector3:
			_enemy_positions.append(p)


func refresh_spawn_points() -> void:
	_load_spawn_and_landmark_data()
	_rebuild_teleport_buttons()


func _connect_signals() -> void:
	GameState.camera_mode_changed.connect(_on_camera_mode_changed)
	GameState.quality_changed.connect(_on_quality_changed)
	GameState.time_of_day_changed.connect(_on_tod_changed)
	GameState.weather_changed.connect(_on_weather_changed)
	GameState.suit_changed.connect(_on_suit_changed)
	GameState.menu_toggled.connect(_on_menu_toggled)


func _input(event: InputEvent) -> void:
	if not _gameplay_active:
		return
	if event is InputEventKey and event.pressed and not event.echo:
		var kc: Key = event.keycode
		if kc == KEY_TAB or kc == KEY_ESCAPE or event.is_action_pressed("toggle_menu"):
			GameState.set_menu_open(not GameState.menu_open)
			get_viewport().set_input_as_handled()
			return
		if kc == KEY_1:
			GameState.set_camera_mode(GameState.CameraMode.THIRD_PERSON)
			get_viewport().set_input_as_handled()
		elif kc == KEY_2:
			GameState.set_camera_mode(GameState.CameraMode.FIRST_PERSON)
			get_viewport().set_input_as_handled()
		elif kc == KEY_3:
			GameState.set_camera_mode(GameState.CameraMode.VR)
			get_viewport().set_input_as_handled()


func _process(delta: float) -> void:
	if not _gameplay_active:
		return

	# Smooth FPS / frametime telemetry pill (4 updates/sec)
	_fps_accum += delta
	_fps_frames += 1
	_fps_timer += delta
	if _fps_timer >= 0.25 and _fps_frames > 0:
		var avg_dt := _fps_accum / float(_fps_frames)
		var fps := 1.0 / maxf(0.0001, avg_dt)
		var ms := avg_dt * 1000.0
		_fps_label.text = "%d FPS  •  %.1f ms" % [int(round(fps)), ms]
		var col: Color
		if fps >= 55.0:
			col = Color(0.24, 0.94, 0.56, 1.0)
			_fps_panel_sb.border_color = Color(0.22, 0.85, 0.52, 0.50)
		elif fps >= 35.0:
			col = Color(0.98, 0.78, 0.24, 1.0)
			_fps_panel_sb.border_color = Color(0.95, 0.72, 0.20, 0.55)
		else:
			col = Color(0.98, 0.30, 0.34, 1.0)
			_fps_panel_sb.border_color = Color(0.96, 0.26, 0.32, 0.65)
		_fps_label.add_theme_color_override("font_color", col)
		_fps_accum = 0.0
		_fps_frames = 0
		_fps_timer = 0.0

	# Speed & altitude telemetry (bottom-right)
	_speed_label.text = "%d" % int(round(maxf(0.0, GameState.player_speed_kmh)))
	_alt_label.text = "%d m" % int(round(maxf(0.0, GameState.player_altitude_m)))

	# Subtle health bar (shown only when damaged or enemies nearby)
	var hp_ratio := clampf(GameState.player_hp / maxf(1.0, GameState.player_max_hp), 0.0, 1.0)
	var show_hp := (hp_ratio < 0.995) or (GameState.enemies_nearby > 0)
	_hp_container.visible = show_hp
	if show_hp:
		_hp_fill.anchor_right = hp_ratio
		_hp_fill.color = Color(0.95, 0.22, 0.28, 0.95) if hp_ratio < 0.35 else Color(0.24, 0.86, 0.98, 0.92)
		_hp_text.text = "HP %d%%" % int(round(hp_ratio * 100.0))

	# District & circular Manhattan radar minimap (bottom-left)
	_district_label.text = GameState.current_district
	if _radar != null:
		_radar.player_pos = GameState.player_position
		_radar.player_yaw = GameState.player_yaw
		_radar.landmarks = _landmarks_2d
		_radar.enemies = _enemy_positions
		_radar.queue_redraw()

	# Minimal 4px center reticle (subtle cyan when swinging / anchor ready)
	if _reticle != null:
		_reticle.visible = (not GameState.menu_open) and (not XRManager.is_vr_active())
		_reticle.active_cyan = GameState.is_swinging or _anchor_ready
		_reticle.queue_redraw()


func _build_hud() -> void:
	_hud_root = Control.new()
	_hud_root.name = "MinimalHudRoot"
	_hud_root.set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	_hud_root.mouse_filter = Control.MOUSE_FILTER_IGNORE
	_hud_root.visible = false
	add_child(_hud_root)

	# 1. Center minimal 4px reticle dot
	_reticle = _ReticleView.new()
	_reticle.name = "CenterReticle"
	_reticle.set_anchors_and_offsets_preset(Control.PRESET_CENTER)
	_reticle.custom_minimum_size = Vector2(28, 28)
	_reticle.offset_left = -14
	_reticle.offset_top = -14
	_reticle.offset_right = 14
	_reticle.offset_bottom = 14
	_reticle.mouse_filter = Control.MOUSE_FILTER_IGNORE
	_hud_root.add_child(_reticle)

	# 2. Top-right minimal cluster: [3RD | 1ST | VR] + [Menü (Tab)] + [FPS / ms]
	var top_right := HBoxContainer.new()
	top_right.name = "TopRightBar"
	top_right.anchor_left = 1.0
	top_right.anchor_right = 1.0
	top_right.anchor_top = 0.0
	top_right.anchor_bottom = 0.0
	top_right.offset_left = -520
	top_right.offset_right = -20
	top_right.offset_top = 18
	top_right.offset_bottom = 54
	top_right.alignment = BoxContainer.ALIGNMENT_END
	top_right.add_theme_constant_override("separation", 8)
	top_right.mouse_filter = Control.MOUSE_FILTER_IGNORE
	_hud_root.add_child(top_right)

	# Camera mode segmented pill
	var cam_pill := _make_glass_panel(Color(0.04, 0.06, 0.12, 0.72), Color(0.32, 0.50, 0.76, 0.34), 10, 4, 4)
	top_right.add_child(cam_pill)
	var cam_row := HBoxContainer.new()
	cam_row.add_theme_constant_override("separation", 4)
	cam_pill.add_child(cam_row)

	var cam_defs := [
		[GameState.CameraMode.THIRD_PERSON, "3RD"],
		[GameState.CameraMode.FIRST_PERSON, "1ST"],
		[GameState.CameraMode.VR, "VR"],
	]
	for cd in cam_defs:
		var mode_id: int = cd[0]
		var lbl: String = cd[1]
		var b := _make_chip_button(lbl, 46, 26, 12)
		b.pressed.connect(func() -> void: GameState.set_camera_mode(mode_id))
		cam_row.add_child(b)
		_cam_hud_btns[mode_id] = b

	# Pause/Settings Menu trigger button
	var menu_btn := _make_chip_button("Menü (Tab)", 104, 34, 13)
	menu_btn.pressed.connect(func() -> void: GameState.set_menu_open(not GameState.menu_open))
	top_right.add_child(menu_btn)

	# Live color-coded FPS / ms pill
	var fps_pill := PanelContainer.new()
	_fps_panel_sb = StyleBoxFlat.new()
	_fps_panel_sb.bg_color = Color(0.04, 0.06, 0.12, 0.76)
	_fps_panel_sb.border_color = Color(0.22, 0.85, 0.52, 0.50)
	_fps_panel_sb.set_border_width_all(1)
	_fps_panel_sb.set_corner_radius_all(10)
	_fps_panel_sb.content_margin_left = 12
	_fps_panel_sb.content_margin_right = 12
	_fps_panel_sb.content_margin_top = 6
	_fps_panel_sb.content_margin_bottom = 6
	fps_pill.add_theme_stylebox_override("panel", _fps_panel_sb)
	top_right.add_child(fps_pill)

	_fps_label = Label.new()
	_fps_label.text = "60 FPS  •  16.7 ms"
	_fps_label.add_theme_font_size_override("font_size", 12)
	_fps_label.add_theme_color_override("font_color", Color(0.24, 0.94, 0.56, 1.0))
	fps_pill.add_child(_fps_label)

	# 3. Bottom-left: Circular Manhattan Radar Minimap + District label below
	var bl_vbox := VBoxContainer.new()
	bl_vbox.name = "BottomLeftRadar"
	bl_vbox.anchor_left = 0.0
	bl_vbox.anchor_right = 0.0
	bl_vbox.anchor_top = 1.0
	bl_vbox.anchor_bottom = 1.0
	bl_vbox.offset_left = 22
	bl_vbox.offset_right = 186
	bl_vbox.offset_top = -194
	bl_vbox.offset_bottom = -18
	bl_vbox.add_theme_constant_override("separation", 6)
	bl_vbox.mouse_filter = Control.MOUSE_FILTER_IGNORE
	_hud_root.add_child(bl_vbox)

	var radar_center := CenterContainer.new()
	radar_center.mouse_filter = Control.MOUSE_FILTER_IGNORE
	bl_vbox.add_child(radar_center)

	_radar = _ManhattanRadar.new()
	_radar.name = "ManhattanRadar"
	_radar.custom_minimum_size = Vector2(142, 142)
	_radar.mouse_filter = Control.MOUSE_FILTER_IGNORE
	radar_center.add_child(_radar)

	var dist_pill := _make_glass_panel(Color(0.04, 0.06, 0.12, 0.72), Color(0.32, 0.56, 0.86, 0.30), 8, 10, 4)
	dist_pill.mouse_filter = Control.MOUSE_FILTER_IGNORE
	bl_vbox.add_child(dist_pill)

	_district_label = Label.new()
	_district_label.text = GameState.current_district
	_district_label.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	_district_label.add_theme_font_size_override("font_size", 12)
	_district_label.add_theme_color_override("font_color", Color(0.92, 0.96, 1.0, 0.95))
	dist_pill.add_child(_district_label)

	# 4. Bottom-right: Compact km/h, m altitude, and subtle conditional health bar
	var br_vbox := VBoxContainer.new()
	br_vbox.name = "BottomRightTelemetry"
	br_vbox.anchor_left = 1.0
	br_vbox.anchor_right = 1.0
	br_vbox.anchor_top = 1.0
	br_vbox.anchor_bottom = 1.0
	br_vbox.offset_left = -212
	br_vbox.offset_right = -22
	br_vbox.offset_top = -112
	br_vbox.offset_bottom = -20
	br_vbox.alignment = BoxContainer.ALIGNMENT_END
	br_vbox.add_theme_constant_override("separation", 8)
	br_vbox.mouse_filter = Control.MOUSE_FILTER_IGNORE
	_hud_root.add_child(br_vbox)

	# Conditional subtle HP bar
	_hp_container = VBoxContainer.new()
	_hp_container.visible = false
	_hp_container.add_theme_constant_override("separation", 3)
	_hp_container.mouse_filter = Control.MOUSE_FILTER_IGNORE
	br_vbox.add_child(_hp_container)

	_hp_text = Label.new()
	_hp_text.text = "HP 100%"
	_hp_text.horizontal_alignment = HORIZONTAL_ALIGNMENT_RIGHT
	_hp_text.add_theme_font_size_override("font_size", 11)
	_hp_text.add_theme_color_override("font_color", Color(0.88, 0.94, 1.0, 0.90))
	_hp_container.add_child(_hp_text)

	var hp_track := Control.new()
	hp_track.custom_minimum_size = Vector2(180, 7)
	hp_track.mouse_filter = Control.MOUSE_FILTER_IGNORE
	_hp_container.add_child(hp_track)

	var hp_bg := ColorRect.new()
	hp_bg.set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	hp_bg.color = Color(0.05, 0.08, 0.14, 0.80)
	hp_track.add_child(hp_bg)

	_hp_fill = ColorRect.new()
	_hp_fill.anchor_left = 0.0
	_hp_fill.anchor_top = 0.0
	_hp_fill.anchor_bottom = 1.0
	_hp_fill.anchor_right = 1.0
	_hp_fill.color = Color(0.24, 0.86, 0.98, 0.92)
	hp_track.add_child(_hp_fill)

	# Speed & Altitude compact pill
	var telem_pill := _make_glass_panel(Color(0.04, 0.06, 0.12, 0.72), Color(0.32, 0.54, 0.82, 0.32), 12, 14, 8)
	telem_pill.mouse_filter = Control.MOUSE_FILTER_IGNORE
	br_vbox.add_child(telem_pill)

	var telem_row := HBoxContainer.new()
	telem_row.add_theme_constant_override("separation", 14)
	telem_row.alignment = BoxContainer.ALIGNMENT_END
	telem_row.mouse_filter = Control.MOUSE_FILTER_IGNORE
	telem_pill.add_child(telem_row)

	var spd_box := HBoxContainer.new()
	spd_box.add_theme_constant_override("separation", 4)
	telem_row.add_child(spd_box)

	_speed_label = Label.new()
	_speed_label.text = "0"
	_speed_label.add_theme_font_size_override("font_size", 24)
	_speed_label.add_theme_color_override("font_color", Color(0.98, 0.99, 1.0, 0.98))
	spd_box.add_child(_speed_label)

	var spd_unit := Label.new()
	spd_unit.text = "km/h"
	spd_unit.vertical_alignment = VERTICAL_ALIGNMENT_BOTTOM
	spd_unit.add_theme_font_size_override("font_size", 11)
	spd_unit.add_theme_color_override("font_color", Color(0.54, 0.82, 0.98, 0.88))
	spd_box.add_child(spd_unit)

	var vsep := ColorRect.new()
	vsep.custom_minimum_size = Vector2(1, 22)
	vsep.size_flags_vertical = Control.SIZE_SHRINK_CENTER
	vsep.color = Color(0.45, 0.62, 0.84, 0.30)
	telem_row.add_child(vsep)

	_alt_label = Label.new()
	_alt_label.text = "215 m"
	_alt_label.vertical_alignment = VERTICAL_ALIGNMENT_CENTER
	_alt_label.add_theme_font_size_override("font_size", 16)
	_alt_label.add_theme_color_override("font_color", Color(0.96, 0.78, 0.56, 0.95))
	telem_row.add_child(_alt_label)


func _build_pause_menu() -> void:
	_menu_overlay = ColorRect.new()
	_menu_overlay.name = "PauseSettingsOverlay"
	_menu_overlay.set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	_menu_overlay.color = Color(0.02, 0.035, 0.08, 0.76)
	_menu_overlay.mouse_filter = Control.MOUSE_FILTER_STOP
	_menu_overlay.visible = false
	add_child(_menu_overlay)

	var center := CenterContainer.new()
	center.set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	_menu_overlay.add_child(center)

	var modal := PanelContainer.new()
	modal.custom_minimum_size = Vector2(960, 620)
	var modal_sb := StyleBoxFlat.new()
	modal_sb.bg_color = Color(0.045, 0.068, 0.135, 0.94)
	modal_sb.border_color = Color(0.32, 0.60, 0.92, 0.42)
	modal_sb.set_border_width_all(1)
	modal_sb.set_corner_radius_all(16)
	modal_sb.shadow_color = Color(0.0, 0.0, 0.0, 0.62)
	modal_sb.shadow_size = 28
	modal_sb.shadow_offset = Vector2(0, 10)
	modal_sb.content_margin_left = 28
	modal_sb.content_margin_right = 28
	modal_sb.content_margin_top = 22
	modal_sb.content_margin_bottom = 22
	modal.add_theme_stylebox_override("panel", modal_sb)
	center.add_child(modal)

	var root_vbox := VBoxContainer.new()
	root_vbox.add_theme_constant_override("separation", 16)
	modal.add_child(root_vbox)

	# Header bar with version v3.0.0 & GPU info
	var header := HBoxContainer.new()
	header.add_theme_constant_override("separation", 12)
	root_vbox.add_child(header)

	var title := Label.new()
	title.text = "SUPER HERO NEW YORK"
	title.add_theme_font_size_override("font_size", 24)
	title.add_theme_color_override("font_color", Color(0.98, 0.99, 1.0, 1.0))
	header.add_child(title)

	var ver_pill := _make_glass_panel(Color(0.86, 0.16, 0.28, 0.28), Color(0.96, 0.30, 0.40, 0.65), 8, 10, 3)
	header.add_child(ver_pill)
	var ver_lbl := Label.new()
	ver_lbl.text = "v%s" % GameState.VERSION
	ver_lbl.add_theme_font_size_override("font_size", 13)
	ver_lbl.add_theme_color_override("font_color", Color(1.0, 0.86, 0.88, 1.0))
	ver_pill.add_child(ver_lbl)

	var hdr_spacer := Control.new()
	hdr_spacer.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	header.add_child(hdr_spacer)

	var adapter := RenderingServer.get_video_adapter_name()
	if adapter.is_empty():
		adapter = "Vulkan GPU"
	var gpu_lbl := Label.new()
	gpu_lbl.text = "GPU: %s" % adapter
	gpu_lbl.add_theme_font_size_override("font_size", 12)
	gpu_lbl.add_theme_color_override("font_color", Color(0.56, 0.84, 0.98, 0.90))
	header.add_child(gpu_lbl)

	var sep := ColorRect.new()
	sep.custom_minimum_size = Vector2(0, 1)
	sep.color = Color(0.36, 0.56, 0.84, 0.28)
	root_vbox.add_child(sep)

	# Main 2-column content area
	var cols := HBoxContainer.new()
	cols.size_flags_vertical = Control.SIZE_EXPAND_FILL
	cols.add_theme_constant_override("separation", 24)
	root_vbox.add_child(cols)

	# LEFT COLUMN: Settings
	var left_col := VBoxContainer.new()
	left_col.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	left_col.size_flags_stretch_ratio = 1.25
	left_col.add_theme_constant_override("separation", 12)
	cols.add_child(left_col)

	_add_setting_group(left_col, "GRAFIK-QUALITÄT", [
		[GameState.QualityPreset.ULTRA, "Ultra"],
		[GameState.QualityPreset.HIGH_GTX1650, "Hoch (GTX 1650)"],
		[GameState.QualityPreset.MEDIUM, "Mittel"],
		[GameState.QualityPreset.QUEST_MOBILE, "Quest 3S VR"],
	], _quality_btns, func(v: int) -> void: GameState.set_quality(v))

	_add_setting_group(left_col, "PERSPEKTIVE", [
		[GameState.CameraMode.THIRD_PERSON, "3rd Person (1)"],
		[GameState.CameraMode.FIRST_PERSON, "1st Person (2)"],
		[GameState.CameraMode.VR, "VR OpenXR (3)"],
	], _cam_menu_btns, func(v: int) -> void: GameState.set_camera_mode(v))

	_add_setting_group(left_col, "ANZUG", [
		[GameState.SuitId.PS5_ADVANCED, "PS5 Advanced"],
		[GameState.SuitId.PS5_SYMBIOTE, "PS5 Symbiote"],
		[GameState.SuitId.CLASSIC, "Classic"],
	], _suit_btns, func(v: int) -> void: GameState.set_suit(v))

	_add_setting_group(left_col, "TAGESZEIT", [
		[GameState.TimeOfDay.MORNING, "Morgen"],
		[GameState.TimeOfDay.MIDDAY, "Mittag"],
		[GameState.TimeOfDay.GOLDEN_HOUR, "Golden Hour"],
		[GameState.TimeOfDay.DUSK, "Dämmerung"],
		[GameState.TimeOfDay.MIDNIGHT, "Mitternacht"],
	], _tod_btns, func(v: int) -> void: GameState.set_time_of_day(v))

	_add_setting_group(left_col, "WETTER", [
		[GameState.WeatherMode.CLEAR, "Klar"],
		[GameState.WeatherMode.PARTLY_CLOUDY, "Leicht Bewölkt"],
		[GameState.WeatherMode.OVERCAST, "Bewölkt"],
		[GameState.WeatherMode.RAIN_STORM, "Regensturm"],
	], _weather_btns, func(v: int) -> void: GameState.set_weather(v))

	# Audio sliders
	var audio_hdr := _make_section_label("AUDIO")
	left_col.add_child(audio_hdr)

	var music_row := HBoxContainer.new()
	music_row.add_theme_constant_override("separation", 10)
	left_col.add_child(music_row)
	var m_lbl := Label.new()
	m_lbl.text = "Musik"
	m_lbl.custom_minimum_size = Vector2(60, 0)
	m_lbl.add_theme_font_size_override("font_size", 13)
	m_lbl.add_theme_color_override("font_color", Color(0.86, 0.92, 1.0, 0.92))
	music_row.add_child(m_lbl)

	_music_slider = HSlider.new()
	_music_slider.min_value = 0.0
	_music_slider.max_value = 1.0
	_music_slider.step = 0.01
	_music_slider.value = GameState.music_volume
	_music_slider.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_music_slider.value_changed.connect(func(v: float) -> void:
		GameState.music_volume = v
		_music_val_lbl.text = "%d%%" % int(round(v * 100.0))
	)
	music_row.add_child(_music_slider)

	_music_val_lbl = Label.new()
	_music_val_lbl.text = "%d%%" % int(round(GameState.music_volume * 100.0))
	_music_val_lbl.custom_minimum_size = Vector2(44, 0)
	_music_val_lbl.horizontal_alignment = HORIZONTAL_ALIGNMENT_RIGHT
	_music_val_lbl.add_theme_font_size_override("font_size", 12)
	_music_val_lbl.add_theme_color_override("font_color", Color(0.56, 0.88, 1.0, 0.95))
	music_row.add_child(_music_val_lbl)

	var sfx_row := HBoxContainer.new()
	sfx_row.add_theme_constant_override("separation", 10)
	left_col.add_child(sfx_row)
	var s_lbl := Label.new()
	s_lbl.text = "SFX"
	s_lbl.custom_minimum_size = Vector2(60, 0)
	s_lbl.add_theme_font_size_override("font_size", 13)
	s_lbl.add_theme_color_override("font_color", Color(0.86, 0.92, 1.0, 0.92))
	sfx_row.add_child(s_lbl)

	_sfx_slider = HSlider.new()
	_sfx_slider.min_value = 0.0
	_sfx_slider.max_value = 1.0
	_sfx_slider.step = 0.01
	_sfx_slider.value = GameState.sfx_volume
	_sfx_slider.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_sfx_slider.value_changed.connect(func(v: float) -> void:
		GameState.sfx_volume = v
		_sfx_val_lbl.text = "%d%%" % int(round(v * 100.0))
	)
	sfx_row.add_child(_sfx_slider)

	_sfx_val_lbl = Label.new()
	_sfx_val_lbl.text = "%d%%" % int(round(GameState.sfx_volume * 100.0))
	_sfx_val_lbl.custom_minimum_size = Vector2(44, 0)
	_sfx_val_lbl.horizontal_alignment = HORIZONTAL_ALIGNMENT_RIGHT
	_sfx_val_lbl.add_theme_font_size_override("font_size", 12)
	_sfx_val_lbl.add_theme_color_override("font_color", Color(0.56, 0.88, 1.0, 0.95))
	sfx_row.add_child(_sfx_val_lbl)

	# Vertical divider between settings & fast travel
	var col_div := ColorRect.new()
	col_div.custom_minimum_size = Vector2(1, 0)
	col_div.color = Color(0.36, 0.56, 0.84, 0.24)
	cols.add_child(col_div)

	# RIGHT COLUMN: Schnellreise (10 Wahrzeichen)
	var right_col := VBoxContainer.new()
	right_col.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	right_col.size_flags_stretch_ratio = 1.0
	right_col.add_theme_constant_override("separation", 8)
	cols.add_child(right_col)

	right_col.add_child(_make_section_label("SCHNELLREISE (10 WAHRZEICHEN)"))

	var scroll := ScrollContainer.new()
	scroll.size_flags_vertical = Control.SIZE_EXPAND_FILL
	scroll.horizontal_scroll_mode = ScrollContainer.SCROLL_MODE_DISABLED
	right_col.add_child(scroll)

	_teleport_list = VBoxContainer.new()
	_teleport_list.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_teleport_list.add_theme_constant_override("separation", 6)
	scroll.add_child(_teleport_list)
	_rebuild_teleport_buttons()

	# Footer action buttons: Weiterspielen & Beenden
	var sep2 := ColorRect.new()
	sep2.custom_minimum_size = Vector2(0, 1)
	sep2.color = Color(0.36, 0.56, 0.84, 0.26)
	root_vbox.add_child(sep2)

	var footer := HBoxContainer.new()
	footer.add_theme_constant_override("separation", 12)
	root_vbox.add_child(footer)

	var hint_lbl := Label.new()
	hint_lbl.text = "Hotkeys: 1/2/3 Kamera  •  Tab/Esc Menü  •  LMB Schwingen  •  E/RMB Web-Zip"
	hint_lbl.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	hint_lbl.vertical_alignment = VERTICAL_ALIGNMENT_CENTER
	hint_lbl.add_theme_font_size_override("font_size", 12)
	hint_lbl.add_theme_color_override("font_color", Color(0.66, 0.78, 0.92, 0.82))
	footer.add_child(hint_lbl)

	var resume_btn := _make_action_button("Weiterspielen", Color(0.88, 0.16, 0.28, 0.92), Color(1.0, 0.36, 0.44, 0.95))
	resume_btn.custom_minimum_size = Vector2(168, 40)
	resume_btn.pressed.connect(func() -> void: GameState.set_menu_open(false))
	footer.add_child(resume_btn)

	var quit_btn := _make_action_button("Beenden", Color(0.14, 0.16, 0.24, 0.92), Color(0.55, 0.35, 0.42, 0.75))
	quit_btn.custom_minimum_size = Vector2(126, 40)
	quit_btn.pressed.connect(func() -> void: get_tree().quit(0))
	footer.add_child(quit_btn)


func _rebuild_teleport_buttons() -> void:
	if _teleport_list == null:
		return
	for c in _teleport_list.get_children():
		c.queue_free()

	for sp in _spawn_points:
		var lbl_text: String = str(sp.get("label", "Manhattan"))
		var dist_text: String = str(sp.get("district", "Midtown"))
		var pos: Vector3 = sp.get("pos", Vector3(28.0, 215.0, 42.0))
		var yaw: float = float(sp.get("yaw", PI + 0.12))

		var btn := Button.new()
		btn.text = "%s  —  %s" % [lbl_text, dist_text]
		btn.alignment = HORIZONTAL_ALIGNMENT_LEFT
		btn.custom_minimum_size = Vector2(0, 34)
		btn.size_flags_horizontal = Control.SIZE_EXPAND_FILL
		btn.add_theme_font_size_override("font_size", 12)
		_style_chip_button(btn, false)
		btn.pressed.connect(func() -> void:
			GameState.request_teleport(pos, yaw, dist_text)
			GameState.set_menu_open(false)
		)
		_teleport_list.add_child(btn)


func _add_setting_group(parent: Control, title_text: String, items: Array, btn_map: Dictionary, on_pick: Callable) -> void:
	parent.add_child(_make_section_label(title_text))
	var row := HFlowContainer.new()
	row.add_theme_constant_override("h_separation", 6)
	row.add_theme_constant_override("v_separation", 6)
	parent.add_child(row)
	for item in items:
		var val_id: int = item[0]
		var label_str: String = item[1]
		var b := _make_chip_button(label_str, 0, 30, 12)
		b.pressed.connect(func() -> void: on_pick.call(val_id))
		row.add_child(b)
		btn_map[val_id] = b


func _make_section_label(text: String) -> Label:
	var l := Label.new()
	l.text = text
	l.add_theme_font_size_override("font_size", 11)
	l.add_theme_color_override("font_color", Color(0.54, 0.84, 0.98, 0.92))
	return l


func _make_glass_panel(bg: Color, border: Color, radius: int, pad_x: int, pad_y: int) -> PanelContainer:
	var p := PanelContainer.new()
	var sb := StyleBoxFlat.new()
	sb.bg_color = bg
	sb.border_color = border
	sb.set_border_width_all(1)
	sb.set_corner_radius_all(radius)
	sb.content_margin_left = pad_x
	sb.content_margin_right = pad_x
	sb.content_margin_top = pad_y
	sb.content_margin_bottom = pad_y
	p.add_theme_stylebox_override("panel", sb)
	return p


func _make_chip_button(text: String, min_w: int, min_h: int, font_sz: int) -> Button:
	var b := Button.new()
	b.text = text
	b.focus_mode = Control.FOCUS_NONE
	b.custom_minimum_size = Vector2(min_w, min_h)
	b.add_theme_font_size_override("font_size", font_sz)
	_style_chip_button(b, false)
	return b


func _make_action_button(text: String, bg: Color, border: Color) -> Button:
	var b := Button.new()
	b.text = text
	b.focus_mode = Control.FOCUS_NONE
	b.add_theme_font_size_override("font_size", 14)
	var norm := StyleBoxFlat.new()
	norm.bg_color = bg
	norm.border_color = border
	norm.set_border_width_all(1)
	norm.set_corner_radius_all(10)
	var hov := norm.duplicate() as StyleBoxFlat
	hov.bg_color = bg.lightened(0.14)
	var prs := norm.duplicate() as StyleBoxFlat
	prs.bg_color = bg.darkened(0.12)
	b.add_theme_stylebox_override("normal", norm)
	b.add_theme_stylebox_override("hover", hov)
	b.add_theme_stylebox_override("pressed", prs)
	b.add_theme_color_override("font_color", Color(0.98, 0.99, 1.0, 1.0))
	return b


func _style_chip_button(btn: Button, active: bool) -> void:
	var norm := StyleBoxFlat.new()
	norm.set_border_width_all(1)
	norm.set_corner_radius_all(8)
	norm.content_margin_left = 10
	norm.content_margin_right = 10
	norm.content_margin_top = 4
	norm.content_margin_bottom = 4
	if active:
		norm.bg_color = Color(0.88, 0.16, 0.30, 0.88)
		norm.border_color = Color(0.32, 0.90, 1.0, 0.85)
		btn.add_theme_color_override("font_color", Color(1.0, 1.0, 1.0, 1.0))
	else:
		norm.bg_color = Color(0.08, 0.12, 0.22, 0.82)
		norm.border_color = Color(0.32, 0.48, 0.72, 0.38)
		btn.add_theme_color_override("font_color", Color(0.86, 0.92, 0.98, 0.92))
	var hov := norm.duplicate() as StyleBoxFlat
	hov.bg_color = norm.bg_color.lightened(0.12)
	hov.border_color = Color(0.45, 0.88, 1.0, 0.75)
	var prs := norm.duplicate() as StyleBoxFlat
	prs.bg_color = norm.bg_color.darkened(0.10)
	btn.add_theme_stylebox_override("normal", norm)
	btn.add_theme_stylebox_override("hover", hov)
	btn.add_theme_stylebox_override("pressed", prs)


func _sync_button_group(btn_map: Dictionary, active_val: int) -> void:
	for k in btn_map:
		var b := btn_map[k] as Button
		if b != null:
			_style_chip_button(b, int(k) == active_val)


func _sync_all_button_states() -> void:
	_sync_button_group(_cam_hud_btns, GameState.camera_mode)
	_sync_button_group(_cam_menu_btns, GameState.camera_mode)
	_sync_button_group(_quality_btns, GameState.quality_preset)
	_sync_button_group(_suit_btns, GameState.suit_id)
	_sync_button_group(_tod_btns, GameState.time_of_day)
	_sync_button_group(_weather_btns, GameState.weather_mode)


func _on_camera_mode_changed(mode: int) -> void:
	_sync_button_group(_cam_hud_btns, mode)
	_sync_button_group(_cam_menu_btns, mode)


func _on_quality_changed(preset: int) -> void:
	_sync_button_group(_quality_btns, preset)


func _on_tod_changed(tod: int) -> void:
	_sync_button_group(_tod_btns, tod)


func _on_weather_changed(weather: int) -> void:
	_sync_button_group(_weather_btns, weather)


func _on_suit_changed(suit: int) -> void:
	_sync_button_group(_suit_btns, suit)


func _on_menu_toggled(is_open: bool) -> void:
	if _menu_overlay != null:
		_menu_overlay.visible = is_open


func _load_spawn_and_landmark_data() -> void:
	_spawn_points.clear()
	_landmarks_2d.clear()

	# Try loading dynamically from ManhattanSpatialFormat (spatial_format.gd)
	if ResourceLoader.exists(SPATIAL_FORMAT_PATH):
		var fmt_script := load(SPATIAL_FORMAT_PATH)
		if fmt_script != null:
			var raw_spawns: Variant = null
			if fmt_script.has_method("get_spawn_points"):
				raw_spawns = fmt_script.call("get_spawn_points")
			if raw_spawns is Array and raw_spawns.size() > 0:
				for item in raw_spawns:
					var parsed := _normalize_spawn_item(item)
					if not parsed.is_empty():
						_spawn_points.append(parsed)
			if fmt_script.has_method("get_landmarks"):
				var raw_lms: Variant = fmt_script.call("get_landmarks")
				if raw_lms is Array and raw_lms.size() > 0:
					for lm in raw_lms:
						if lm is Dictionary:
							_landmarks_2d.append({
								"x": float(lm.get("x", 0.0)),
								"z": float(lm.get("z", 0.0)),
								"label": str(lm.get("name", "")),
							})

	# Fallback iconic 10 Manhattan spawn points (exact 1:1 tangent-plane coords matching worldCoords.ts)
	if _spawn_points.is_empty():
		_spawn_points = [
			{"label": "5th Ave — Empire State Spire", "district": "Midtown South", "pos": Vector3(28.0, 215.0, 42.0), "yaw": PI + 0.12},
			{"label": "Times Square — Broadway Canyon", "district": "Theater District", "pos": Vector3(13.9, 68.0, -1050.5), "yaw": PI - 0.12},
			{"label": "One World Trade Center Roof", "district": "Financial District", "pos": Vector3(-2302.7, 390.0, 4002.3), "yaw": 0.95},
			{"label": "Chrysler Building Crown", "district": "Midtown East", "pos": Vector3(846.8, 262.0, -328.4), "yaw": 2.35},
			{"label": "Flatiron Building Prow", "district": "Flatiron District", "pos": Vector3(-336.4, 92.0, 783.5), "yaw": 0.25},
			{"label": "Central Park South — Billionaires' Row", "district": "Central Park", "pos": Vector3(857.6, 115.0, -2038.8), "yaw": 0.25},
			{"label": "30 Hudson Yards — The Edge", "district": "Hudson Yards", "pos": Vector3(-1276.4, 342.0, -575.3), "yaw": -1.1},
			{"label": "Brooklyn Bridge — Manhattan Tower", "district": "East River", "pos": Vector3(-1041.2, 66.0, 4613.0), "yaw": -0.807},
			{"label": "George Washington Bridge Tower", "district": "Washington Heights", "pos": Vector3(3498.8, 175.0, -11444.5), "yaw": 2.85},
			{"label": "Statue of Liberty — NY Harbor", "district": "New York Harbor", "pos": Vector3(-4941.3, 98.0, 6597.2), "yaw": 0.65},
		]

	if _landmarks_2d.is_empty():
		for sp in _spawn_points:
			var p: Vector3 = sp["pos"]
			_landmarks_2d.append({
				"x": p.x,
				"z": p.z,
				"label": str(sp.get("label", "")),
			})


func _normalize_spawn_item(item: Variant) -> Dictionary:
	if item is Dictionary:
		var d: Dictionary = item
		var pos: Vector3
		if d.has("pos") and d["pos"] is Vector3:
			pos = d["pos"]
		elif d.has("position") and d["position"] is Vector3:
			pos = d["position"]
		else:
			pos = Vector3(float(d.get("x", 28.0)), float(d.get("y", 215.0)), float(d.get("z", 42.0)))
		var lbl := str(d.get("label", d.get("name", "Manhattan")))
		var dist := str(d.get("district", "Midtown"))
		var yaw := float(d.get("yaw", PI + 0.12))
		return {"label": lbl, "district": dist, "pos": pos, "yaw": yaw}
	return {}


## Minimal 4px center reticle dot (shifts subtle cyan when swinging or anchor ready)
class _ReticleView extends Control:
	var active_cyan: bool = false

	func _draw() -> void:
		var c := size * 0.5
		if active_cyan:
			draw_arc(c, 7.0, 0.0, TAU, 24, Color(0.22, 0.92, 1.0, 0.58), 1.3, true)
			draw_circle(c, 3.2, Color(0.02, 0.05, 0.10, 0.65))
			draw_circle(c, 2.2, Color(0.26, 0.96, 1.0, 0.98))
		else:
			draw_circle(c, 3.0, Color(0.02, 0.04, 0.08, 0.55))
			draw_circle(c, 2.0, Color(0.98, 0.99, 1.0, 0.88))


## Circular Manhattan Radar Minimap (North indicator, player heading arrow, landmarks, enemies)
class _ManhattanRadar extends Control:
	var player_pos: Vector3 = Vector3.ZERO
	var player_yaw: float = 0.0
	var landmarks: Array[Dictionary] = []
	var enemies: Array[Vector3] = []
	const RADAR_RANGE_M := 900.0

	func _draw() -> void:
		var c := size * 0.5
		var r := minf(size.x, size.y) * 0.5 - 6.0
		if r <= 8.0:
			return

		# Dark glass circular disk
		draw_circle(c, r, Color(0.035, 0.055, 0.11, 0.80))
		draw_arc(c, r, 0.0, TAU, 56, Color(0.32, 0.66, 0.96, 0.52), 1.6, true)
		draw_arc(c, r * 0.64, 0.0, TAU, 44, Color(0.26, 0.54, 0.82, 0.22), 1.0, true)
		draw_arc(c, r * 0.32, 0.0, TAU, 36, Color(0.26, 0.54, 0.82, 0.20), 1.0, true)

		# Subtle Manhattan avenue grid lines (angled 29 deg east of north)
		var grid_col := Color(0.36, 0.60, 0.88, 0.14)
		draw_line(c + Vector2(-r * 0.86, 0.0), c + Vector2(r * 0.86, 0.0), grid_col, 1.0)
		draw_line(c + Vector2(0.0, -r * 0.86), c + Vector2(0.0, r * 0.86), grid_col, 1.0)

		# Landmark dots (clamped to radar rim if far, bright cyan/gold inside range)
		for lm in landmarks:
			var dx := float(lm.get("x", 0.0)) - player_pos.x
			var dz := float(lm.get("z", 0.0)) - player_pos.z
			var rel := Vector2(dx, dz) / RADAR_RANGE_M
			var dist := rel.length()
			if dist <= 0.92:
				var pt := c + rel * r
				draw_circle(pt, 4.2, Color(0.22, 0.88, 1.0, 0.28))
				draw_circle(pt, 2.4, Color(0.38, 0.94, 1.0, 0.96))
			elif dist < 3.5:
				var pt := c + rel.normalized() * (r - 4.0)
				draw_circle(pt, 1.9, Color(0.36, 0.82, 0.98, 0.45))

		# Nearby enemy orange dots
		for epos in enemies:
			var dx := epos.x - player_pos.x
			var dz := epos.z - player_pos.z
			var rel := Vector2(dx, dz) / RADAR_RANGE_M
			if rel.length() > 0.90:
				rel = rel.normalized() * 0.90
			var pt := c + rel * r
			draw_circle(pt, 4.5, Color(1.0, 0.52, 0.12, 0.30))
			draw_circle(pt, 2.6, Color(1.0, 0.58, 0.14, 0.98))

		# Player forward heading arrow (Godot forward = (-sin(yaw), -cos(yaw)) in XZ plane)
		var fwd := Vector2(-sin(player_yaw), -cos(player_yaw)).normalized()
		var right := Vector2(-fwd.y, fwd.x)
		var p_tip := c + fwd * 10.0
		var p_left := c - fwd * 5.5 - right * 6.0
		var p_notch := c - fwd * 2.5
		var p_right := c - fwd * 5.5 + right * 6.0
		draw_colored_polygon(PackedVector2Array([p_tip, p_left, p_notch, p_right]), Color(0.98, 0.24, 0.34, 0.98))
		draw_polyline(PackedVector2Array([p_tip, p_left, p_notch, p_right, p_tip]), Color(1.0, 0.96, 0.96, 0.95), 1.2, true)

		# North indicator pill at 12 o'clock (-Z = North)
		var n_pos := Vector2(c.x, c.y - r)
		draw_circle(n_pos, 8.5, Color(0.05, 0.08, 0.16, 0.95))
		draw_arc(n_pos, 8.5, 0.0, TAU, 20, Color(0.96, 0.28, 0.36, 0.90), 1.3, true)
		var font := ThemeDB.fallback_font
		if font != null:
			draw_string(font, n_pos + Vector2(-4.0, 4.0), "N", HORIZONTAL_ALIGNMENT_CENTER, -1, 10, Color(1.0, 0.92, 0.94, 1.0))
