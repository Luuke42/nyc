extends Node
## OpenXR VR Session Manager for Super Hero New York v3.0.0.
## Supports Native Meta Quest 3S Standalone (Android Mobile Vulkan + OpenXR)
## and PCVR (Quest Link / Air Link / Virtual Desktop / SteamVR)
## with zero OpenXR runtime popups when running on Desktop flatscreen (--xr-mode off).

signal vr_state_changed(active: bool)

var xr_interface: OpenXRInterface = null
var _vr_active: bool = false
var _xr_forced_on: bool = false
var _xr_forced_off: bool = false
var left_controller: XRController3D = null
var right_controller: XRController3D = null


func _ready() -> void:
	_parse_args()
	if DisplayServer.get_name() == "headless":
		return
	if is_quest_standalone() or (_xr_forced_on and not _xr_forced_off):
		call_deferred("try_enter_vr")


func _parse_args() -> void:
	var all_args: Array[String] = []
	for a in OS.get_cmdline_args():
		all_args.append(str(a))
	for a in OS.get_cmdline_user_args():
		all_args.append(str(a))
	for i in all_args.size():
		var a := all_args[i].to_lower()
		if a == "--vr" or a == "--xr-mode=on":
			_xr_forced_on = true
		elif a == "--xr-mode=off":
			_xr_forced_off = true
		elif a == "--xr-mode" and i + 1 < all_args.size():
			var v := all_args[i + 1].to_lower()
			if v == "on":
				_xr_forced_on = true
			elif v == "off":
				_xr_forced_off = true


func is_vr_active() -> bool:
	return _vr_active


func is_quest_standalone() -> bool:
	return OS.has_feature("android") or OS.has_feature("quest3")


func try_enter_vr() -> bool:
	if _vr_active:
		return true
	if DisplayServer.get_name() == "headless":
		return false
	var iface := XRServer.find_interface("OpenXR")
	if iface == null:
		return false
	xr_interface = iface as OpenXRInterface
	if not iface.is_initialized():
		if not iface.initialize():
			return false
	var vp := get_viewport()
	if vp == null:
		return false
	vp.use_xr = true
	if not is_quest_standalone():
		DisplayServer.window_set_vsync_mode(DisplayServer.VSYNC_DISABLED)
	else:
		if xr_interface != null:
			xr_interface.set("foveation_level", 2)
			xr_interface.set("foveation_dynamic", true)
			if xr_interface.has_method("get_available_display_refresh_rates"):
				var rates: Array = xr_interface.get_available_display_refresh_rates()
				for target in [90.0, 80.0, 72.0]:
					for r in rates:
						if absf(float(r) - target) < 1.5:
							xr_interface.display_refresh_rate = float(r)
							break
					if xr_interface.display_refresh_rate >= 70.0:
						break
	var hz := 72.0 if is_quest_standalone() else 90.0
	if xr_interface != null and xr_interface.display_refresh_rate >= 59.0:
		hz = xr_interface.display_refresh_rate
	Engine.physics_ticks_per_second = clampi(int(round(hz)), 60, 120)
	_vr_active = true
	vr_state_changed.emit(true)
	return true


func exit_vr() -> void:
	if not _vr_active:
		return
	var vp := get_viewport()
	if vp != null:
		vp.use_xr = false
	_vr_active = false
	Engine.physics_ticks_per_second = 60
	vr_state_changed.emit(false)


func register_controllers(left_c: XRController3D, right_c: XRController3D) -> void:
	left_controller = left_c
	right_controller = right_c


func pulse_haptic(side: String, amplitude: float, duration: float = 0.08, freq: float = 160.0) -> void:
	if not _vr_active:
		return
	var ctrl := left_controller if side == "left" else right_controller
	if ctrl != null and ctrl.get_is_active():
		ctrl.trigger_haptic_pulse("haptic", freq, clampf(amplitude, 0.0, 1.0), duration, 0.0)
