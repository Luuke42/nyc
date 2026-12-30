extends Node
## Cinematic Async Loading Screen for Super Hero New York v3.0.0 (Native Godot 4.8 Vulkan).
## Renders on frame 1 (< 0.05s) with procedural Manhattan twilight skyline, sweeping web/radar
## geometry, live GPU hardware readout, glowing red-cyan progress bar, and non-blocking staged
## loading of main_manhattan.tscn with smooth 0.45s fade-out into live gameplay.

const MAIN_SCENE_PATH := "res://godot/scenes/main_manhattan.tscn"

var _overlay_layer: CanvasLayer
var _root_ctrl: Control
var _backdrop: _SkylineBackdrop
var _progress_bar_view: _GlowProgressBar
var _stage_label: Label
var _pct_label: Label
var _detail_label: Label
var _gpu_label: Label

var _target_progress: float = 0.02
var _display_progress: float = 0.02
var _elapsed: float = 0.0
var _fading_out: bool = false

var _verify_shot_armed: bool = false
var _verify_shot_wait_frames: int = 0
var _verify_shot_taken: bool = false


func _ready() -> void:
	_build_ui()
	if not GameState.loading_progress.is_connected(_on_sub_detail_progress):
		GameState.loading_progress.connect(_on_sub_detail_progress)
	call_deferred("_begin_async_load")


func _build_ui() -> void:
	_overlay_layer = CanvasLayer.new()
	_overlay_layer.name = "LoadingOverlayLayer"
	_overlay_layer.layer = 100
	add_child(_overlay_layer)

	_root_ctrl = Control.new()
	_root_ctrl.name = "LoadingRoot"
	_root_ctrl.set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	_root_ctrl.mouse_filter = Control.MOUSE_FILTER_STOP
	_overlay_layer.add_child(_root_ctrl)

	# Full-screen procedural twilight Manhattan skyline + sweeping spider-web radar backdrop
	_backdrop = _SkylineBackdrop.new()
	_backdrop.name = "SkylineBackdrop"
	_backdrop.set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	_backdrop.mouse_filter = Control.MOUSE_FILTER_IGNORE
	_root_ctrl.add_child(_backdrop)

	# Main layout margin container
	var outer_margin := MarginContainer.new()
	outer_margin.set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	outer_margin.add_theme_constant_override("margin_left", 64)
	outer_margin.add_theme_constant_override("margin_right", 64)
	outer_margin.add_theme_constant_override("margin_top", 44)
	outer_margin.add_theme_constant_override("margin_bottom", 32)
	_root_ctrl.add_child(outer_margin)

	var main_vbox := VBoxContainer.new()
	main_vbox.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	main_vbox.size_flags_vertical = Control.SIZE_EXPAND_FILL
	main_vbox.add_theme_constant_override("separation", 18)
	outer_margin.add_child(main_vbox)

	# Top hardware & build telemetry bar
	var top_bar := HBoxContainer.new()
	top_bar.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	main_vbox.add_child(top_bar)

	var engine_badge := _make_pill_panel(Color(0.06, 0.10, 0.19, 0.78), Color(0.24, 0.76, 0.96, 0.45))
	top_bar.add_child(engine_badge)
	var badge_lbl := Label.new()
	badge_lbl.text = "NATIVE VULKAN ENGINE  •  v%s  •  1:1 MANHATTAN" % GameState.VERSION
	badge_lbl.add_theme_font_size_override("font_size", 13)
	badge_lbl.add_theme_color_override("font_color", Color(0.76, 0.93, 1.0, 0.96))
	engine_badge.add_child(badge_lbl)

	var top_spacer := Control.new()
	top_spacer.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	top_bar.add_child(top_spacer)

	var gpu_pill := _make_pill_panel(Color(0.07, 0.09, 0.16, 0.80), Color(0.92, 0.24, 0.34, 0.45))
	top_bar.add_child(gpu_pill)
	var gpu_row := HBoxContainer.new()
	gpu_row.add_theme_constant_override("separation", 8)
	gpu_pill.add_child(gpu_row)

	var gpu_dot := ColorRect.new()
	gpu_dot.custom_minimum_size = Vector2(8, 8)
	gpu_dot.size_flags_vertical = Control.SIZE_SHRINK_CENTER
	gpu_dot.color = Color(0.20, 0.95, 0.56, 1.0)
	gpu_row.add_child(gpu_dot)

	var adapter_name := RenderingServer.get_video_adapter_name()
	if adapter_name.is_empty():
		adapter_name = "Vulkan GPU"
	var vr_tag := "  •  OpenXR VR" if XRManager.is_vr_active() else "  •  Vulkan"
	_gpu_label = Label.new()
	_gpu_label.text = "GPU: %s%s" % [adapter_name, vr_tag]
	_gpu_label.add_theme_font_size_override("font_size", 13)
	_gpu_label.add_theme_color_override("font_color", Color(0.94, 0.96, 1.0, 0.95))
	gpu_row.add_child(_gpu_label)

	# Upper flexible spacer
	var upper_spacer := Control.new()
	upper_spacer.size_flags_vertical = Control.SIZE_EXPAND_FILL
	upper_spacer.size_flags_stretch_ratio = 0.85
	main_vbox.add_child(upper_spacer)

	# Center hero title + progress card
	var center_holder := CenterContainer.new()
	center_holder.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	main_vbox.add_child(center_holder)

	var hero_col := VBoxContainer.new()
	hero_col.custom_minimum_size = Vector2(760, 0)
	hero_col.add_theme_constant_override("separation", 12)
	center_holder.add_child(hero_col)

	var title_lbl := Label.new()
	title_lbl.text = "SUPER HERO NEW YORK"
	title_lbl.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	title_lbl.add_theme_font_size_override("font_size", 58)
	title_lbl.add_theme_color_override("font_color", Color(0.98, 0.99, 1.0, 1.0))
	title_lbl.add_theme_color_override("font_shadow_color", Color(0.02, 0.03, 0.08, 0.88))
	title_lbl.add_theme_constant_override("shadow_offset_x", 0)
	title_lbl.add_theme_constant_override("shadow_offset_y", 5)
	title_lbl.add_theme_constant_override("shadow_outline_size", 12)
	hero_col.add_child(title_lbl)

	var sub_lbl := Label.new()
	sub_lbl.text = "NATIVE VULKAN ENGINE • v%s • 1:1 MANHATTAN" % GameState.VERSION
	sub_lbl.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	sub_lbl.add_theme_font_size_override("font_size", 16)
	sub_lbl.add_theme_color_override("font_color", Color(0.98, 0.72, 0.52, 0.95))
	sub_lbl.add_theme_color_override("font_shadow_color", Color(0.0, 0.0, 0.0, 0.75))
	sub_lbl.add_theme_constant_override("shadow_offset_y", 2)
	hero_col.add_child(sub_lbl)

	# Crimson-cyan hairline divider
	var accent_line := _AccentDivider.new()
	accent_line.custom_minimum_size = Vector2(0, 6)
	hero_col.add_child(accent_line)

	# Translucent frosted progress card
	var card := PanelContainer.new()
	card.custom_minimum_size = Vector2(760, 0)
	var card_sb := StyleBoxFlat.new()
	card_sb.bg_color = Color(0.04, 0.06, 0.13, 0.78)
	card_sb.border_color = Color(0.32, 0.56, 0.86, 0.34)
	card_sb.set_border_width_all(1)
	card_sb.set_corner_radius_all(14)
	card_sb.shadow_color = Color(0.0, 0.0, 0.0, 0.48)
	card_sb.shadow_size = 18
	card_sb.shadow_offset = Vector2(0, 8)
	card_sb.content_margin_left = 26
	card_sb.content_margin_right = 26
	card_sb.content_margin_top = 20
	card_sb.content_margin_bottom = 20
	card.add_theme_stylebox_override("panel", card_sb)
	hero_col.add_child(card)

	var card_vbox := VBoxContainer.new()
	card_vbox.add_theme_constant_override("separation", 10)
	card.add_child(card_vbox)

	var stage_row := HBoxContainer.new()
	stage_row.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	card_vbox.add_child(stage_row)

	_stage_label = Label.new()
	_stage_label.text = "1/7 Lade 1:1 Manhattan Geodaten..."
	_stage_label.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_stage_label.add_theme_font_size_override("font_size", 18)
	_stage_label.add_theme_color_override("font_color", Color(0.95, 0.97, 1.0, 0.98))
	stage_row.add_child(_stage_label)

	_pct_label = Label.new()
	_pct_label.text = "2%"
	_pct_label.horizontal_alignment = HORIZONTAL_ALIGNMENT_RIGHT
	_pct_label.custom_minimum_size = Vector2(72, 0)
	_pct_label.add_theme_font_size_override("font_size", 20)
	_pct_label.add_theme_color_override("font_color", Color(0.32, 0.90, 1.0, 1.0))
	stage_row.add_child(_pct_label)

	_progress_bar_view = _GlowProgressBar.new()
	_progress_bar_view.custom_minimum_size = Vector2(0, 16)
	_progress_bar_view.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	card_vbox.add_child(_progress_bar_view)

	_detail_label = Label.new()
	_detail_label.text = "Initialisiere Vulkan-Pipeline & 1:1 NYC Geodaten-Streamer..."
	_detail_label.add_theme_font_size_override("font_size", 13)
	_detail_label.add_theme_color_override("font_color", Color(0.68, 0.78, 0.92, 0.88))
	card_vbox.add_child(_detail_label)

	# Lower flexible spacer pushing tips bar cleanly to the bottom
	var lower_spacer := Control.new()
	lower_spacer.size_flags_vertical = Control.SIZE_EXPAND_FILL
	lower_spacer.size_flags_stretch_ratio = 1.15
	main_vbox.add_child(lower_spacer)

	# Clean bottom controls & VR tips bar
	var tips_panel := PanelContainer.new()
	var tips_sb := StyleBoxFlat.new()
	tips_sb.bg_color = Color(0.03, 0.05, 0.11, 0.76)
	tips_sb.border_color = Color(0.88, 0.30, 0.36, 0.28)
	tips_sb.set_border_width_all(1)
	tips_sb.set_corner_radius_all(10)
	tips_sb.content_margin_left = 22
	tips_sb.content_margin_right = 22
	tips_sb.content_margin_top = 12
	tips_sb.content_margin_bottom = 12
	tips_panel.add_theme_stylebox_override("panel", tips_sb)
	main_vbox.add_child(tips_panel)

	var tips_vbox := VBoxContainer.new()
	tips_vbox.add_theme_constant_override("separation", 4)
	tips_panel.add_child(tips_vbox)

	var pc_tips := Label.new()
	pc_tips.text = "LMB: Schwingen  |  E/RMB: Web-Zip  |  Shift: Sturzflug & Wall-Run  |  F/Q: Kampf  |  1/2/3: Kamera  |  Tab: Menü"
	pc_tips.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	pc_tips.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	pc_tips.add_theme_font_size_override("font_size", 14)
	pc_tips.add_theme_color_override("font_color", Color(0.93, 0.96, 1.0, 0.94))
	tips_vbox.add_child(pc_tips)

	var vr_tips := Label.new()
	vr_tips.text = "Quest 3S / OpenXR: Trigger Schwingen, Grip Web-Zip"
	vr_tips.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	vr_tips.add_theme_font_size_override("font_size", 13)
	vr_tips.add_theme_color_override("font_color", Color(0.45, 0.88, 1.0, 0.90))
	tips_vbox.add_child(vr_tips)


func _make_pill_panel(bg: Color, border: Color) -> PanelContainer:
	var panel := PanelContainer.new()
	var sb := StyleBoxFlat.new()
	sb.bg_color = bg
	sb.border_color = border
	sb.set_border_width_all(1)
	sb.set_corner_radius_all(18)
	sb.content_margin_left = 14
	sb.content_margin_right = 14
	sb.content_margin_top = 6
	sb.content_margin_bottom = 6
	panel.add_theme_stylebox_override("panel", sb)
	return panel


func _process(delta: float) -> void:
	_elapsed += delta
	var smooth_speed := 6.5 if GameState.verify_shots_dir.is_empty() else 20.0
	_display_progress = move_toward(_display_progress, _target_progress, maxf(0.015, absf(_target_progress - _display_progress) * smooth_speed) * delta)
	if absf(_target_progress - _display_progress) < 0.002:
		_display_progress = _target_progress

	if _backdrop != null:
		_backdrop.time_sec = _elapsed
		_backdrop.progress = _display_progress
		_backdrop.queue_redraw()
	if _progress_bar_view != null:
		_progress_bar_view.time_sec = _elapsed
		_progress_bar_view.progress = _display_progress
		_progress_bar_view.queue_redraw()
	if _pct_label != null:
		_pct_label.text = "%d%%" % clampi(int(round(_display_progress * 100.0)), 0, 100)

	# Automated loading screen verification shot at ~70% progress
	if _verify_shot_armed and not _verify_shot_taken:
		_display_progress = _target_progress
		if _progress_bar_view != null:
			_progress_bar_view.progress = _display_progress
			_progress_bar_view.queue_redraw()
		if _pct_label != null:
			_pct_label.text = "%d%%" % clampi(int(round(_display_progress * 100.0)), 0, 100)
		_verify_shot_wait_frames -= 1
		if _verify_shot_wait_frames <= 0:
			_capture_loading_screenshot()


func _on_sub_detail_progress(_pct: float, stage: String, detail: String = "") -> void:
	if _detail_label == null:
		return
	if not detail.is_empty() and not stage.is_empty():
		_detail_label.text = "%s — %s" % [stage, detail]
	elif not detail.is_empty():
		_detail_label.text = detail
	elif not stage.is_empty():
		_detail_label.text = stage


func _on_stage_progress(pct: float, stage: String, detail: String = "") -> void:
	_target_progress = maxf(_target_progress, clampf(pct, 0.0, 1.0))
	if _stage_label != null and not stage.is_empty():
		_stage_label.text = stage
	if _detail_label != null and not detail.is_empty():
		_detail_label.text = detail

	if not GameState.verify_shots_dir.is_empty() and not _verify_shot_taken and _target_progress >= 0.68:
		_display_progress = _target_progress
		_verify_shot_armed = true
		_verify_shot_wait_frames = 2


func _capture_loading_screenshot() -> void:
	if _verify_shot_taken or GameState.verify_shots_dir.is_empty():
		return
	_verify_shot_taken = true
	_verify_shot_armed = false
	var dir_path := GameState.verify_shots_dir
	DirAccess.make_dir_recursive_absolute(dir_path)
	var vp := get_viewport()
	if vp == null:
		return
	var tex := vp.get_texture()
	if tex == null:
		return
	var img := tex.get_image()
	if img != null:
		var out_path := dir_path.path_join("01_loading_screen.png")
		var err := img.save_png(out_path)
		print("[LoadingScreen] Saved verification shot (%s): err=%d" % [out_path, err])


func _begin_async_load() -> void:
	# Guarantee frame 1 & 2 render immediately so user sees sleek loading screen in < 0.05s
	await get_tree().process_frame
	await get_tree().process_frame

	_on_stage_progress(0.05, "1/7 Lade 1:1 Manhattan Geodaten...", "Lade Hauptszene & Streaming-Infrastruktur...")
	await get_tree().process_frame

	var packed: PackedScene = null
	var req_err := ResourceLoader.load_threaded_request(MAIN_SCENE_PATH)
	if req_err == OK:
		while true:
			var prog_arr: Array = []
			var st := ResourceLoader.load_threaded_get_status(MAIN_SCENE_PATH, prog_arr)
			if st == ResourceLoader.THREAD_LOAD_LOADED:
				packed = ResourceLoader.load_threaded_get(MAIN_SCENE_PATH) as PackedScene
				break
			elif st == ResourceLoader.THREAD_LOAD_FAILED or st == ResourceLoader.THREAD_LOAD_INVALID_RESOURCE:
				break
			await get_tree().process_frame
	if packed == null:
		packed = load(MAIN_SCENE_PATH) as PackedScene

	if packed == null:
		_on_stage_progress(0.0, "Fehler beim Laden von main_manhattan.tscn", "Bitte Projektdateien prüfen.")
		push_error("[LoadingScreen] Failed to load %s" % MAIN_SCENE_PATH)
		return

	var main_scene := packed.instantiate()
	if main_scene is Node3D:
		main_scene.visible = false
	get_tree().root.add_child(main_scene)
	await get_tree().process_frame

	var progress_cb := Callable(self, "_on_stage_progress")
	if main_scene.has_method("initialize_staged"):
		await main_scene.initialize_staged(progress_cb)
	else:
		_on_stage_progress(1.0, "7/7 Shader-Warmup abgeschlossen!", "Manhattan bereit.")

	# Safety fallback: guarantee loading screenshot exists if --verify-shots was passed
	if not GameState.verify_shots_dir.is_empty() and not _verify_shot_taken:
		_display_progress = maxf(_display_progress, 0.72)
		await get_tree().process_frame
		await get_tree().process_frame
		_capture_loading_screenshot()

	# Reveal live Manhattan scene behind opaque overlay right before smooth alpha fade
	if main_scene is Node3D:
		main_scene.visible = true
	_on_stage_progress(1.0, "7/7 Shader-Warmup abgeschlossen!", "Willkommen in Manhattan — viel Spaß beim Schwingen!")
	_display_progress = 1.0
	await get_tree().process_frame
	await get_tree().process_frame

	if GameState.verify_shots_dir.is_empty():
		await get_tree().create_timer(0.16).timeout

	# Smooth 0.45s alpha fade out directly into live Manhattan gameplay
	_fading_out = true
	var fade_dur := 0.45 if GameState.verify_shots_dir.is_empty() else 0.15
	var tw := create_tween()
	tw.set_trans(Tween.TRANS_CUBIC)
	tw.set_ease(Tween.EASE_OUT)
	tw.tween_property(_root_ctrl, "modulate:a", 0.0, fade_dur)
	await tw.finished

	get_tree().current_scene = main_scene
	if not XRManager.is_vr_active() and not GameState.menu_open and GameState.verify_shots_dir.is_empty():
		Input.mouse_mode = Input.MOUSE_MODE_CAPTURED
	if main_scene.has_method("on_loading_complete"):
		main_scene.on_loading_complete()
	queue_free()


## Procedural Manhattan midnight-to-crimson twilight skyline + sweeping spider-web radar backdrop
class _SkylineBackdrop extends Control:
	var time_sec: float = 0.0
	var progress: float = 0.0

	func _draw() -> void:
		var sz := size
		if sz.x <= 2.0 or sz.y <= 2.0:
			return
		var w := sz.x
		var h := sz.y
		var horizon_y := h * 0.78

		# 1. Multi-stop Manhattan midnight-blue to crimson-amber twilight gradient
		var grad_stops := [
			[0.00, Color(0.020, 0.032, 0.082, 1.0)],
			[0.32, Color(0.048, 0.072, 0.165, 1.0)],
			[0.56, Color(0.145, 0.092, 0.215, 1.0)],
			[0.72, Color(0.360, 0.125, 0.205, 1.0)],
			[0.80, Color(0.680, 0.255, 0.195, 1.0)],
			[0.82, Color(0.075, 0.068, 0.125, 1.0)],
			[1.00, Color(0.020, 0.030, 0.065, 1.0)],
		]
		var bands := 44
		for i in bands:
			var t0 := float(i) / float(bands)
			var t1 := float(i + 1) / float(bands)
			var tm := (t0 + t1) * 0.5
			var col := _sample_gradient(grad_stops, tm)
			draw_rect(Rect2(0.0, t0 * h, w, (t1 - t0) * h + 1.5), col)

		# 2. Smooth multi-layered twilight horizon sun-bloom behind Midtown (zero banding)
		var glow_center := Vector2(w * 0.54, horizon_y - h * 0.02)
		var glow_steps := 18
		for gi in glow_steps:
			var f := 1.0 - float(gi) / float(glow_steps)
			var rad := w * (0.06 + f * f * 0.46)
			var col := Color(0.84, 0.22, 0.24, 0.016).lerp(Color(1.0, 0.72, 0.36, 0.024), 1.0 - f)
			draw_circle(glow_center, rad, col)

		# 3. Sweeping geometric spider-web & radar lattice (upper-right focal accent)
		_draw_spider_web_radar(Vector2(w * 0.78, h * 0.28), minf(w, h) * 0.46, 1.0)
		_draw_spider_web_radar(Vector2(w * 0.12, h * 0.18), minf(w, h) * 0.26, 0.42)

		# 4. Distant hazy Manhattan / Jersey silhouette layer
		var back_col := Color(0.095, 0.068, 0.140, 0.62)
		var back_count := 38
		var bw := w / float(back_count)
		for bi in back_count:
			var seed_v: float = sin(float(bi) * 12.9898 + 4.1414) * 43758.5453
			var rnd: float = seed_v - floorf(seed_v)
			var bh: float = h * (0.04 + rnd * 0.11)
			if bi > 13 and bi < 27:
				bh *= 1.45
			draw_rect(Rect2(bi * bw - 2.0, horizon_y - bh, bw + 4.0, bh + 4.0), back_col)

		# 5. Hero Manhattan skyline silhouette (One WTC, Hudson Yards, Empire State, Chrysler, One Vanderbilt)
		var fg_col := Color(0.030, 0.042, 0.088, 0.96)
		var rim_col := Color(0.95, 0.42, 0.28, 0.22)
		var beacons: Array[Vector2] = []

		# Midtown & Downtown filler blocks across horizon
		var fg_count := 54
		var fw := w / float(fg_count)
		for fi in fg_count:
			var h_seed: float = sin(float(fi) * 78.233 + 1.37) * 43758.5453
			var r: float = h_seed - floorf(h_seed)
			var dist_mid: float = absf(float(fi) / float(fg_count) - 0.56)
			var dist_dt: float = absf(float(fi) / float(fg_count) - 0.16)
			var cluster: float = maxf(exp(-dist_mid * dist_mid * 26.0), exp(-dist_dt * dist_dt * 38.0) * 0.85)
			var th: float = h * (0.025 + r * 0.065 + cluster * (0.07 + r * 0.095))
			var rx: float = float(fi) * fw
			var ry: float = horizon_y - th
			draw_rect(Rect2(rx - 1.0, ry, fw + 2.0, th + 2.0), fg_col)
			# Subtle illuminated skyscraper windows on taller towers
			if th > h * 0.08:
				var win_rows := clampi(int(th / 11.0), 2, 14)
				for wr in win_rows:
					var w_hash: float = sin(float(fi * 31 + wr * 17)) * 43758.5453
					var wf: float = w_hash - floorf(w_hash)
					if wf > 0.58:
						var shimmer := 0.72 + 0.28 * sin(time_sec * 1.4 + float(fi + wr))
						var wcol := Color(1.0, 0.82, 0.48, 0.26 * shimmer) if wf > 0.78 else Color(0.45, 0.86, 1.0, 0.20 * shimmer)
						draw_rect(Rect2(rx + 4.0, ry + 6.0 + float(wr) * 10.0, maxf(3.0, fw - 8.0), 2.0), wcol)

		# One World Trade Center (left-downtown hero silhouette)
		var wtc_x := w * 0.165
		var wtc_w := w * 0.024
		var wtc_h := h * 0.265
		var wtc_pts := PackedVector2Array([
			Vector2(wtc_x - wtc_w * 0.58, horizon_y),
			Vector2(wtc_x - wtc_w * 0.42, horizon_y - wtc_h),
			Vector2(wtc_x + wtc_w * 0.42, horizon_y - wtc_h),
			Vector2(wtc_x + wtc_w * 0.58, horizon_y),
		])
		draw_colored_polygon(wtc_pts, fg_col)
		draw_line(Vector2(wtc_x, horizon_y - wtc_h), Vector2(wtc_x, horizon_y - wtc_h - h * 0.075), fg_col, 2.2)
		draw_line(Vector2(wtc_x - wtc_w * 0.42, horizon_y - wtc_h), Vector2(wtc_x + wtc_w * 0.42, horizon_y - wtc_h), rim_col, 1.5)
		beacons.append(Vector2(wtc_x, horizon_y - wtc_h - h * 0.075))

		# 30 Hudson Yards angled silhouette
		var hy_x := w * 0.34
		var hy_w := w * 0.022
		var hy_h := h * 0.205
		var hy_pts := PackedVector2Array([
			Vector2(hy_x - hy_w * 0.5, horizon_y),
			Vector2(hy_x - hy_w * 0.5, horizon_y - hy_h),
			Vector2(hy_x + hy_w * 0.5, horizon_y - hy_h * 0.88),
			Vector2(hy_x + hy_w * 0.5, horizon_y),
		])
		draw_colored_polygon(hy_pts, fg_col)

		# Empire State Building (stepped Art Deco centerpiece)
		var esb_x := w * 0.555
		var esb_w := w * 0.036
		var esb_h := h * 0.255
		draw_rect(Rect2(esb_x - esb_w * 0.56, horizon_y - esb_h * 0.35, esb_w * 1.12, esb_h * 0.35), fg_col)
		draw_rect(Rect2(esb_x - esb_w * 0.40, horizon_y - esb_h * 0.78, esb_w * 0.80, esb_h * 0.78), fg_col)
		draw_rect(Rect2(esb_x - esb_w * 0.26, horizon_y - esb_h * 0.92, esb_w * 0.52, esb_h * 0.92), fg_col)
		draw_rect(Rect2(esb_x - esb_w * 0.14, horizon_y - esb_h, esb_w * 0.28, esb_h), fg_col)
		draw_line(Vector2(esb_x, horizon_y - esb_h), Vector2(esb_x, horizon_y - esb_h - h * 0.078), fg_col, 2.6)
		# ESB warm crown glow
		draw_rect(Rect2(esb_x - esb_w * 0.15, horizon_y - esb_h, esb_w * 0.30, 5.0), Color(0.98, 0.35, 0.35, 0.55))
		beacons.append(Vector2(esb_x, horizon_y - esb_h - h * 0.078))

		# One Vanderbilt
		var ov_x := w * 0.675
		var ov_w := w * 0.022
		var ov_h := h * 0.235
		draw_rect(Rect2(ov_x - ov_w * 0.5, horizon_y - ov_h * 0.78, ov_w, ov_h * 0.78), fg_col)
		draw_colored_polygon(PackedVector2Array([
			Vector2(ov_x - ov_w * 0.44, horizon_y - ov_h * 0.76),
			Vector2(ov_x - ov_w * 0.15, horizon_y - ov_h),
			Vector2(ov_x + ov_w * 0.15, horizon_y - ov_h),
			Vector2(ov_x + ov_w * 0.44, horizon_y - ov_h * 0.76),
		]), fg_col)
		draw_line(Vector2(ov_x, horizon_y - ov_h), Vector2(ov_x, horizon_y - ov_h - h * 0.052), fg_col, 2.0)
		beacons.append(Vector2(ov_x, horizon_y - ov_h - h * 0.052))

		# Chrysler Building terraced sunburst crown
		var chr_x := w * 0.755
		var chr_w := w * 0.023
		var chr_h := h * 0.210
		draw_rect(Rect2(chr_x - chr_w * 0.46, horizon_y - chr_h * 0.76, chr_w * 0.92, chr_h * 0.76), fg_col)
		draw_colored_polygon(PackedVector2Array([
			Vector2(chr_x - chr_w * 0.42, horizon_y - chr_h * 0.75),
			Vector2(chr_x - chr_w * 0.24, horizon_y - chr_h * 0.90),
			Vector2(chr_x, horizon_y - chr_h),
			Vector2(chr_x + chr_w * 0.24, horizon_y - chr_h * 0.90),
			Vector2(chr_x + chr_w * 0.42, horizon_y - chr_h * 0.75),
		]), fg_col)
		draw_line(Vector2(chr_x, horizon_y - chr_h), Vector2(chr_x, horizon_y - chr_h - h * 0.048), fg_col, 2.0)
		# Sunburst crescent highlights
		draw_arc(Vector2(chr_x, horizon_y - chr_h * 0.80), chr_w * 0.24, PI * 1.15, PI * 1.85, 12, Color(0.96, 0.86, 0.68, 0.45), 1.4)
		beacons.append(Vector2(chr_x, horizon_y - chr_h - h * 0.048))

		# 6. Pulsing red FAA aviation obstruction beacons
		for bi in beacons.size():
			var bpos := beacons[bi]
			var pulse := 0.35 + 0.65 * (0.5 + 0.5 * sin(time_sec * 2.8 + float(bi) * 1.7))
			draw_circle(bpos, 9.0, Color(1.0, 0.14, 0.18, 0.18 * pulse))
			draw_circle(bpos, 4.2, Color(1.0, 0.24, 0.26, 0.55 * pulse))
			draw_circle(bpos, 2.0, Color(1.0, 0.88, 0.88, 0.95 * pulse))

		# 7. Hudson / East River shimmering reflection strip
		var water_h := h - horizon_y
		draw_rect(Rect2(0.0, horizon_y, w, water_h), Color(0.020, 0.030, 0.068, 0.92))
		draw_line(Vector2(0.0, horizon_y), Vector2(w, horizon_y), Color(0.96, 0.44, 0.30, 0.38), 1.5)
		for ri in 26:
			var t := float(ri) / 26.0
			var ry := horizon_y + 5.0 + t * water_h * 0.88
			var wave := sin(time_sec * 1.6 + float(ri) * 0.9) * 14.0
			var rw := (0.08 + 0.16 * (1.0 - t)) * w
			var rx := w * (0.14 + fmod(float(ri) * 0.193, 0.72)) + wave
			var rcol := Color(0.98, 0.42, 0.28, 0.12 * (1.0 - t)) if ri % 2 == 0 else Color(0.28, 0.78, 0.96, 0.09 * (1.0 - t))
			draw_line(Vector2(rx - rw * 0.5, ry), Vector2(rx + rw * 0.5, ry), rcol, 1.5)

		# 8. Gentle drifting twilight atmosphere motes
		for mi in 28:
			var mx := fmod(float(mi) * 197.3 + time_sec * (10.0 + float(mi % 5) * 3.0), w)
			var my := fmod(float(mi) * 113.7 - time_sec * (6.0 + float(mi % 4) * 2.5) + h * 10.0, horizon_y)
			var ma := 0.12 + 0.14 * sin(time_sec * 1.9 + float(mi))
			var mcol := Color(1.0, 0.65, 0.42, ma) if mi % 3 != 0 else Color(0.35, 0.88, 1.0, ma)
			draw_circle(Vector2(mx, my), 1.6 + float(mi % 2) * 0.9, mcol)

	func _draw_spider_web_radar(center: Vector2, radius: float, intensity: float) -> void:
		var spokes := 14
		var rings := 7
		var sweep_angle := fmod(time_sec * 0.62, TAU)

		# Subtle rotating radar sweep arc
		var sweep_pts := PackedVector2Array([center])
		var sweep_span := 0.52
		for si in 14:
			var a := sweep_angle - sweep_span * (float(si) / 13.0)
			sweep_pts.append(center + Vector2(cos(a), sin(a)) * radius)
		draw_colored_polygon(sweep_pts, Color(0.22, 0.82, 0.98, 0.045 * intensity))

		# Radial silk spokes
		for s in spokes:
			var ang := float(s) / float(spokes) * TAU + 0.12
			var p_end := center + Vector2(cos(ang), sin(ang)) * radius
			var ang_diff := absf(wrapf(ang - sweep_angle, -PI, PI))
			var boost := clampf(1.0 - ang_diff / 0.65, 0.0, 1.0)
			var col := Color(0.60, 0.84, 1.0, (0.065 + boost * 0.16) * intensity)
			draw_line(center, p_end, col, 1.0 + boost * 0.6, true)

		# Concentric catenary spider-web silk rings
		for r_idx in range(1, rings + 1):
			var frac := float(r_idx) / float(rings)
			var rr := radius * (0.14 + 0.86 * frac * frac)
			var ring_pulse := 1.0 if frac <= progress + 0.15 else 0.45
			for s in spokes:
				var a0 := float(s) / float(spokes) * TAU + 0.12
				var a1 := float(s + 1) / float(spokes) * TAU + 0.12
				var am := (a0 + a1) * 0.5
				var p0 := center + Vector2(cos(a0), sin(a0)) * rr
				var p1 := center + Vector2(cos(a1), sin(a1)) * rr
				var pm := center + Vector2(cos(am), sin(am)) * (rr * 0.925)
				var ang_diff := absf(wrapf(am - sweep_angle, -PI, PI))
				var boost := clampf(1.0 - ang_diff / 0.65, 0.0, 1.0)
				var silk_col := Color(0.88, 0.36, 0.44, (0.055 + boost * 0.15) * intensity * ring_pulse) if r_idx % 2 == 0 else Color(0.42, 0.85, 1.0, (0.06 + boost * 0.16) * intensity * ring_pulse)
				draw_line(p0, pm, silk_col, 1.0, true)
				draw_line(pm, p1, silk_col, 1.0, true)
				if boost > 0.62 and r_idx >= 2:
					draw_circle(p0, 2.2, Color(0.45, 0.94, 1.0, boost * 0.55 * intensity))

	func _sample_gradient(stops: Array, t: float) -> Color:
		for i in range(stops.size() - 1):
			var t0: float = stops[i][0]
			var t1: float = stops[i + 1][0]
			if t >= t0 and t <= t1:
				var k := (t - t0) / maxf(0.0001, t1 - t0)
				return (stops[i][1] as Color).lerp(stops[i + 1][1] as Color, k)
		return stops[stops.size() - 1][1]


## Crisp red-to-cyan hairline accent divider under hero title
class _AccentDivider extends Control:
	func _draw() -> void:
		var w := size.x
		var cy := size.y * 0.5
		var segs := 28
		var seg_w := w / float(segs)
		for i in segs:
			var t := float(i) / float(segs - 1)
			var edge_fade := sin(t * PI)
			var col := Color(0.94, 0.18, 0.28, 0.85 * edge_fade).lerp(Color(0.22, 0.88, 1.0, 0.85 * edge_fade), t)
			draw_line(Vector2(i * seg_w, cy), Vector2((i + 1) * seg_w + 1.0, cy), col, 2.0)


## Glowing red -> magenta -> cyan gradient progress bar with specular sheen sweep
class _GlowProgressBar extends Control:
	var progress: float = 0.02
	var time_sec: float = 0.0
	var _track_sb: StyleBoxFlat

	func _init() -> void:
		_track_sb = StyleBoxFlat.new()
		_track_sb.bg_color = Color(0.07, 0.10, 0.18, 0.95)
		_track_sb.border_color = Color(0.32, 0.45, 0.68, 0.40)
		_track_sb.set_border_width_all(1)
		_track_sb.set_corner_radius_all(8)

	func _draw() -> void:
		var w := size.x
		var h := size.y
		if w <= 4.0 or h <= 2.0:
			return

		# Dark rounded track
		_track_sb.set_corner_radius_all(int(h * 0.5))
		draw_style_box(_track_sb, Rect2(Vector2.ZERO, size))

		var fill_w := clampf(progress, 0.0, 1.0) * (w - 4.0)
		if fill_w < 3.0:
			return

		var pad := 2.0
		var inner_h := h - pad * 2.0
		var segs := maxi(8, int(fill_w / 8.0))
		var seg_w := fill_w / float(segs)

		# Outer soft glow halo
		draw_rect(Rect2(pad, -2.0, fill_w, h + 4.0), Color(0.94, 0.22, 0.36, 0.14))
		draw_rect(Rect2(pad + fill_w * 0.45, -2.0, fill_w * 0.55, h + 4.0), Color(0.18, 0.86, 1.0, 0.15))

		# Multi-stop red -> crimson -> electric cyan gradient fill
		var sheen_x := fmod(time_sec * 260.0, w + 180.0) - 90.0
		for i in segs:
			var t := float(i) / float(maxi(1, segs - 1))
			var col: Color
			if t < 0.55:
				col = Color(0.92, 0.14, 0.24, 1.0).lerp(Color(0.96, 0.28, 0.52, 1.0), t / 0.55)
			else:
				col = Color(0.96, 0.28, 0.52, 1.0).lerp(Color(0.16, 0.88, 1.0, 1.0), (t - 0.55) / 0.45)

			var sx := pad + float(i) * seg_w
			var sheen_dist := absf(sx - sheen_x)
			if sheen_dist < 64.0:
				var sheen := pow(1.0 - sheen_dist / 64.0, 2.0) * 0.48
				col = col.lerp(Color(1.0, 1.0, 1.0, 1.0), sheen)

			draw_rect(Rect2(sx, pad, seg_w + 1.0, inner_h), col)

		# Crisp top glass specular highlight strip
		draw_rect(Rect2(pad + 2.0, pad + 1.0, maxf(0.0, fill_w - 4.0), maxf(2.0, inner_h * 0.28)), Color(1.0, 1.0, 1.0, 0.24))

		# Bright glowing tip spark
		var tip := Vector2(pad + fill_w, h * 0.5)
		draw_circle(tip, inner_h * 0.85, Color(0.32, 0.94, 1.0, 0.32))
		draw_circle(tip, inner_h * 0.38, Color(0.95, 0.99, 1.0, 0.92))
