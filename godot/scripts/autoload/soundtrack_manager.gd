extends Node
## Adaptive Blood Cultures / Oh Uncertainty Instrumental Soundtrack + Synthesized Physics SFX
## Crossfades smoothly between calm street exploration (E-piano & drums)
## and exhilarating Manhattan web-swinging (full band + layered drums).

var _calm_player: AudioStreamPlayer
var _swing_player: AudioStreamPlayer
var _wind_player: AudioStreamPlayer
var _sfx_pool: Array[AudioStreamPlayer] = []
var _sfx_idx: int = 0

var _wav_thwip: AudioStreamWAV
var _wav_zip: AudioStreamWAV
var _wav_land: AudioStreamWAV
var _wav_punch: AudioStreamWAV
var _wav_wallstep: AudioStreamWAV
var _wav_wind: AudioStreamWAV

var _blend: float = 0.0
var _started: bool = false
var _wind_vol_smooth: float = 0.0


func _ready() -> void:
	_calm_player = AudioStreamPlayer.new()
	_calm_player.name = "CalmTrack"
	add_child(_calm_player)

	_swing_player = AudioStreamPlayer.new()
	_swing_player.name = "SwingTrack"
	add_child(_swing_player)

	_wind_player = AudioStreamPlayer.new()
	_wind_player.name = "WindLoop"
	add_child(_wind_player)

	for i in 8:
		var p := AudioStreamPlayer.new()
		p.name = "SfxPool_%d" % i
		add_child(p)
		_sfx_pool.append(p)


func initialize_audio() -> void:
	if _started:
		return
	_started = true
	_synth_all_sfx()
	_load_soundtrack()


func _load_soundtrack() -> void:
	var calm_stream := _load_mp3("res://public/audio/blood_cultures_calm.mp3")
	var swing_stream := _load_mp3("res://public/audio/blood_cultures_swing.mp3")
	if calm_stream != null:
		calm_stream.loop = true
		_calm_player.stream = calm_stream
		_calm_player.volume_db = linear_to_db(maxf(0.001, GameState.music_volume))
		_calm_player.play()
	if swing_stream != null:
		swing_stream.loop = true
		_swing_player.stream = swing_stream
		_swing_player.volume_db = -60.0
		_swing_player.play()
	if _wav_wind != null:
		_wind_player.stream = _wav_wind
		_wind_player.volume_db = -60.0
		_wind_player.play()


func _load_mp3(path: String) -> AudioStreamMP3:
	if ResourceLoader.exists(path):
		var res := load(path)
		if res is AudioStreamMP3:
			return res
	if FileAccess.file_exists(path):
		var f := FileAccess.open(path, FileAccess.READ)
		if f != null:
			var mp3 := AudioStreamMP3.new()
			mp3.data = f.get_buffer(f.get_length())
			mp3.loop = true
			return mp3
	return null


func _process(delta: float) -> void:
	if not _started:
		return
	var target_blend := clampf(GameState.swing_intensity, 0.0, 1.0)
	var rate := 1.6 if target_blend > _blend else 0.75
	_blend = move_toward(_blend, target_blend, delta * rate)

	var master_music := clampf(GameState.music_volume, 0.0, 1.0)
	if GameState.menu_open:
		master_music *= 0.45
	# Equal-power crossfade between calm & full-band swing version
	var calm_lin := cos(_blend * PI * 0.5) * master_music
	var swing_lin := sin(_blend * PI * 0.5) * master_music
	_calm_player.volume_db = linear_to_db(maxf(0.0005, calm_lin))
	_swing_player.volume_db = linear_to_db(maxf(0.0005, swing_lin))

	# Keep the two stems tightly phase-locked
	if _calm_player.playing and _swing_player.playing:
		var drift := absf(_calm_player.get_playback_position() - _swing_player.get_playback_position())
		if drift > 0.08:
			_swing_player.seek(_calm_player.get_playback_position())

	# Speed-reactive skyscraper wind rush
	var speed_norm := clampf((GameState.player_speed_kmh - 24.0) / 135.0, 0.0, 1.0)
	var alt_boost := clampf(GameState.player_altitude_m / 240.0, 0.0, 0.35)
	var target_wind := clampf(speed_norm * 0.55 + alt_boost * 0.25, 0.0, 0.7) * GameState.sfx_volume
	if GameState.menu_open:
		target_wind *= 0.15
	_wind_vol_smooth = lerpf(_wind_vol_smooth, target_wind, minf(1.0, delta * 6.0))
	_wind_player.volume_db = linear_to_db(maxf(0.0005, _wind_vol_smooth))
	_wind_player.pitch_scale = 0.85 + speed_norm * 0.55


func _play_sfx(wav: AudioStreamWAV, vol_lin: float = 0.8, pitch: float = 1.0) -> void:
	if wav == null or GameState.sfx_volume <= 0.01:
		return
	var p := _sfx_pool[_sfx_idx]
	_sfx_idx = (_sfx_idx + 1) % _sfx_pool.size()
	p.stream = wav
	p.volume_db = linear_to_db(maxf(0.001, vol_lin * GameState.sfx_volume))
	p.pitch_scale = pitch
	p.play()


func play_web_thwip() -> void:
	_play_sfx(_wav_thwip, 0.72, randf_range(0.94, 1.10))


func play_web_zip() -> void:
	_play_sfx(_wav_zip, 0.78, randf_range(0.96, 1.08))


func play_landing(impact_speed: float) -> void:
	var amp := clampf(impact_speed / 28.0, 0.25, 0.95)
	_play_sfx(_wav_land, amp, randf_range(0.85, 1.05))


func play_punch(heavy: bool = false) -> void:
	_play_sfx(_wav_punch, 0.90 if heavy else 0.68, randf_range(0.84, 1.02) if heavy else randf_range(0.98, 1.18))


func play_wall_step() -> void:
	_play_sfx(_wav_wallstep, 0.36, randf_range(0.90, 1.15))


func _make_wav(samples: PackedFloat32Array, sample_rate: int = 22050, loop: bool = false) -> AudioStreamWAV:
	var wav := AudioStreamWAV.new()
	wav.format = AudioStreamWAV.FORMAT_16_BITS
	wav.mix_rate = sample_rate
	wav.stereo = false
	var bytes := PackedByteArray()
	bytes.resize(samples.size() * 2)
	for i in samples.size():
		var v := clampi(int(round(samples[i] * 32760.0)), -32767, 32767)
		bytes.encode_s16(i * 2, v)
	wav.data = bytes
	if loop:
		wav.loop_mode = AudioStreamWAV.LOOP_FORWARD
		wav.loop_begin = 0
		wav.loop_end = samples.size()
	return wav


func _synth_all_sfx() -> void:
	var sr := 22050
	var rng := RandomNumberGenerator.new()
	rng.seed = 42019

	# 1. Iconic compressed-air + silk snap Web-Thwip (0.24s)
	var n := int(sr * 0.24)
	var buf := PackedFloat32Array()
	buf.resize(n)
	var lp := 0.0
	for i in n:
		var t := float(i) / float(sr)
		var env_snap := exp(-t * 28.0)
		var env_silk := exp(-pow((t - 0.045) / 0.045, 2.0))
		var noise := rng.randf_range(-1.0, 1.0)
		lp = lp * 0.65 + noise * 0.35
		var hp := noise - lp
		var chirp := sin(TAU * (1850.0 * exp(-t * 14.0) + 320.0) * t)
		buf[i] = clampf((hp * 0.72 * env_snap + chirp * 0.38 * env_snap + lp * 0.55 * env_silk) * 0.9, -1.0, 1.0)
	_wav_thwip = _make_wav(buf, sr)

	# 2. High-tension Web-Zip elastic pull (0.34s)
	n = int(sr * 0.34)
	buf = PackedFloat32Array()
	buf.resize(n)
	lp = 0.0
	for i in n:
		var t := float(i) / float(sr)
		var env := sin(minf(1.0, t / 0.05) * PI * 0.5) * exp(-t * 6.5)
		var noise := rng.randf_range(-1.0, 1.0)
		lp = lp * 0.78 + noise * 0.22
		var tone := sin(TAU * (240.0 + t * 920.0) * t) * 0.35
		buf[i] = clampf((lp * 0.75 + tone) * env * 0.9, -1.0, 1.0)
	_wav_zip = _make_wav(buf, sr)

	# 3. Rooftop / Asphalt Landing Thud (0.28s)
	n = int(sr * 0.28)
	buf = PackedFloat32Array()
	buf.resize(n)
	lp = 0.0
	for i in n:
		var t := float(i) / float(sr)
		var body := sin(TAU * (98.0 * exp(-t * 12.0) + 34.0) * t) * exp(-t * 15.0)
		var grit := rng.randf_range(-1.0, 1.0) * exp(-t * 32.0) * 0.35
		lp = lp * 0.8 + grit * 0.2
		buf[i] = clampf((body * 0.88 + lp) * 0.95, -1.0, 1.0)
	_wav_land = _make_wav(buf, sr)

	# 4. Crisp Superhero Punch Impact (0.20s)
	n = int(sr * 0.20)
	buf = PackedFloat32Array()
	buf.resize(n)
	for i in n:
		var t := float(i) / float(sr)
		var sub := sin(TAU * (145.0 * exp(-t * 18.0) + 42.0) * t) * exp(-t * 18.0)
		var crack := rng.randf_range(-1.0, 1.0) * exp(-t * 44.0)
		buf[i] = clampf((sub * 0.85 + crack * 0.65) * 0.95, -1.0, 1.0)
	_wav_punch = _make_wav(buf, sr)

	# 5. Subtle Glass/Stone Wall-Run Footstep (0.09s)
	n = int(sr * 0.09)
	buf = PackedFloat32Array()
	buf.resize(n)
	for i in n:
		var t := float(i) / float(sr)
		var tap := sin(TAU * 210.0 * t) * exp(-t * 55.0)
		var scrape := rng.randf_range(-1.0, 1.0) * exp(-t * 45.0) * 0.3
		buf[i] = clampf((tap * 0.65 + scrape) * 0.8, -1.0, 1.0)
	_wav_wallstep = _make_wav(buf, sr)

	# 6. Seamless Looping Manhattan Wind Rush (2.0s pink-ish filtered noise)
	n = sr * 2
	buf = PackedFloat32Array()
	buf.resize(n)
	var b0 := 0.0
	var b1 := 0.0
	var b2 := 0.0
	for i in n:
		var w := rng.randf_range(-1.0, 1.0)
		b0 = 0.992 * b0 + w * 0.06
		b1 = 0.965 * b1 + w * 0.09
		b2 = 0.880 * b2 + w * 0.05
		buf[i] = clampf((b0 + b1 + b2) * 0.55, -1.0, 1.0)
	# Crossfade loop seam (last 0.15s blended with first 0.15s)
	var fade_n := int(sr * 0.15)
	for i in fade_n:
		var k := float(i) / float(fade_n)
		buf[n - fade_n + i] = lerpf(buf[n - fade_n + i], buf[i], k)
	_wav_wind = _make_wav(buf, sr, true)
