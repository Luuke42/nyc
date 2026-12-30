class_name EnemyManager
extends Node3D
## Dynamic Street & Rooftop Tactical Combat Enemies for Super Hero New York v3.0.0.
## - Zero trick banners, zero combo counters, zero HUD text clutter (100% diegetic 3D cues).
## - Film-reference procedural articulated tactical rigs built from >=24-segment SurfaceTool
##   sculpted lathes & beveled ballistic armor plates + procedural Carbon-Kevlar & Gunmetal PBR
##   textures (Albedo, Sobel Normal, Roughness/Metallic) and glowing red visor optics.
## - Spawns 3-4 enemy tactical squads (up to 12 active) on Manhattan sidewalks & skyscraper rooftops.
## - States: PATROL, ALERT, MELEE_CHARGE, RANGED_AIM (visible red laser sight telegraph!),
##   STUNNED_WEBBED (pearlescent 3D braided silk cocoon!), KNOCKED_OUT (articulated collapse + 6s despawn).
## - Unified Desktop & Native OpenXR VR combat via handle_player_attack() with SFX, haptics & sparks.

enum EnemyState {
	PATROL = 0,
	ALERT = 1,
	MELEE_CHARGE = 2,
	RANGED_AIM = 3,
	STUNNED_WEBBED = 4,
	KNOCKED_OUT = 5,
}

enum EnemyArchetype {
	BRAWLER = 0,
	MARKSMAN = 1,
	HEAVY = 2,
}

const MAX_ENEMIES := 12
const MAX_SQUADS := 3
const MAX_SPARKS := 64
const MAX_BOLTS := 16
const RECYCLE_SQUAD_DIST_M := 320.0
const SPAWN_MIN_DIST_M := 48.0
const SPAWN_MAX_DIST_M := 168.0
const BEACON_VISIBLE_MAX_M := 140.0
const BEACON_VISIBLE_MIN_M := 14.0
const ENEMY_GRAVITY := 24.0
const HUGE_AABB := AABB(Vector3(-14000.0, -200.0, -22000.0), Vector3(28000.0, 1400.0, 36000.0))


class SquadInfo:
	var active: bool = false
	var is_rooftop: bool = false
	var center: Vector3 = Vector3.ZERO
	var roof_half_x: float = 12.0
	var roof_half_z: float = 12.0
	var roof_y: float = 0.0
	var alerted: bool = false
	var beacon_node: Node3D = null
	var beacon_mat: StandardMaterial3D = null


class EnemyRig:
	var root: Node3D = null
	var hips: Node3D = null
	var torso: Node3D = null
	var head: Node3D = null
	var l_arm: Node3D = null
	var l_forearm: Node3D = null
	var r_arm: Node3D = null
	var r_forearm: Node3D = null
	var l_thigh: Node3D = null
	var l_shin: Node3D = null
	var r_thigh: Node3D = null
	var r_shin: Node3D = null
	var weapon_rifle: Node3D = null
	var weapon_baton: Node3D = null
	var muzzle_node: Node3D = null
	var laser_pivot: Node3D = null
	var laser_mesh: MeshInstance3D = null
	var laser_mat: StandardMaterial3D = null
	var visor_mat: StandardMaterial3D = null
	var cocoon_mesh: MeshInstance3D = null


class EnemyUnit:
	var id: int = 0
	var active: bool = false
	var squad_idx: int = -1
	var archetype: int = EnemyArchetype.BRAWLER
	var state: int = EnemyState.PATROL
	var state_timer: float = 0.0
	var hp: float = 100.0
	var max_hp: float = 100.0
	var web_level: float = 0.0 # 0..1; >= 1.0 = fully cocooned & neutralized
	var defeated_counted: bool = false
	var scale_mult: float = 1.0

	var pos: Vector3 = Vector3.ZERO
	var vel: Vector3 = Vector3.ZERO
	var home_pos: Vector3 = Vector3.ZERO
	var base_y: float = 0.0
	var yaw: float = 0.0
	var anim_phase: float = 0.0
	var patrol_angle: float = 0.0
	var attack_cooldown: float = 0.0
	var aim_target: Vector3 = Vector3.ZERO
	var fired_this_aim: bool = false
	var melee_struck: bool = false
	var fall_sign: float = 1.0
	var hit_flinch: float = 0.0
	var rig: EnemyRig = null


class SparkParticle:
	var active: bool = false
	var age: float = 0.0
	var max_age: float = 0.45
	var pos: Vector3 = Vector3.ZERO
	var vel: Vector3 = Vector3.ZERO
	var size: float = 0.08
	var color: Color = Color(1.0, 0.72, 0.25)


class PlasmaBolt:
	var active: bool = false
	var age: float = 0.0
	var pos: Vector3 = Vector3.ZERO
	var vel: Vector3 = Vector3.ZERO
	var damage: float = 12.0


var _world: Node = null
var _ready_flag: bool = false
var _sim_time: float = 0.0
var _spawn_timer: float = 1.2
var _spawn_toggle_roof: bool = true
var _time_since_player_hit: float = 10.0
var _player_invuln_timer: float = 0.0
var _rng := RandomNumberGenerator.new()

# Shared film-reference procedural meshes & PBR materials (created once!)
var _mat_kevlar: StandardMaterial3D = null
var _mat_armor_dark: StandardMaterial3D = null
var _mat_armor_heavy: StandardMaterial3D = null
var _mat_weapon: StandardMaterial3D = null
var _mat_silk_cocoon: StandardMaterial3D = null

var _mesh_torso_armor: ArrayMesh = null
var _mesh_pelvis: ArrayMesh = null
var _mesh_helmet: ArrayMesh = null
var _mesh_visor: ArrayMesh = null
var _mesh_pauldron: ArrayMesh = null
var _mesh_upper_arm: ArrayMesh = null
var _mesh_forearm: ArrayMesh = null
var _mesh_thigh: ArrayMesh = null
var _mesh_shin_boot: ArrayMesh = null
var _mesh_rifle: ArrayMesh = null
var _mesh_baton: ArrayMesh = null
var _mesh_cocoon: ArrayMesh = null
var _mesh_laser: ArrayMesh = null
var _mesh_beacon_diamond: ArrayMesh = null

var _squads: Array[SquadInfo] = []
var _enemies: Array[EnemyUnit] = []

# Pooled GPU-instanced combat VFX (sparks/web bursts + plasma bolts = only 2 draw calls!)
var _sparks: Array[SparkParticle] = []
var _spark_mmi: MultiMeshInstance3D = null
var _spark_mm: MultiMesh = null
var _spark_cursor: int = 0

var _bolts: Array[PlasmaBolt] = []
var _bolt_mmi: MultiMeshInstance3D = null
var _bolt_mm: MultiMesh = null
var _bolt_cursor: int = 0


func initialize_enemies(world: Node) -> void:
	_world = world
	if _ready_flag:
		return

	_rng.seed = 2026042
	_build_shared_pbr_materials()
	_build_shared_sculpted_meshes()
	_init_squads_and_enemy_pool()
	_init_vfx_pools()
	_ready_flag = true


func update_enemies(player_pos: Vector3, delta: float) -> void:
	if not _ready_flag:
		return

	var dt := clampf(delta, 0.001, 0.08)
	_sim_time += dt
	_time_since_player_hit += dt
	if _player_invuln_timer > 0.0:
		_player_invuln_timer -= dt

	# Gentle out-of-combat hero health recovery
	if _time_since_player_hit > 5.0 and GameState.player_hp < GameState.player_max_hp:
		GameState.player_hp = minf(GameState.player_max_hp, GameState.player_hp + 8.5 * dt)

	_manage_squad_lifecycle(player_pos, dt)
	_update_enemy_ai_and_rigs(player_pos, dt)
	_update_plasma_bolts(player_pos, dt)
	_update_spark_particles(dt)


func handle_player_attack(origin: Vector3, dir: Vector3, is_web_shot: bool) -> Dictionary:
	var result := {
		"hit": false,
		"target_pos": Vector3.ZERO,
		"defeated": false,
		"zip_target": Vector3.ZERO,
	}
	if not _ready_flag:
		return result

	var aim_dir := dir.normalized() if dir.length_squared() > 1e-6 else Vector3.FORWARD
	var max_range := 48.0 if is_web_shot else 14.5
	var min_cos := cos(deg_to_rad(18.0 if is_web_shot else 32.0))
	var direct_melee_dist := 3.4

	var best_enemy: EnemyUnit = null
	var best_score := 99999.0
	var best_chest := Vector3.ZERO

	for e in _enemies:
		if not e.active or e.state == EnemyState.KNOCKED_OUT:
			continue
		var chest_pos := e.pos + Vector3(0.0, 1.15 * e.scale_mult, 0.0)
		var to_e := chest_pos - origin
		var dist := to_e.length()
		if dist > max_range or dist < 0.05:
			continue
		var to_dir := to_e / dist
		var align := aim_dir.dot(to_dir)
		# Allow generous close-range melee punch/kick even at wider angles (great for VR fists!)
		if not is_web_shot and dist <= direct_melee_dist:
			if align < -0.15:
				continue
		elif align < min_cos:
			continue

		# Prefer enemies nearest to aim ray and closest to hero
		var perp_dist := (to_e - aim_dir * maxf(0.0, to_e.dot(aim_dir))).length()
		var score := perp_dist * 3.5 + dist * (0.18 if is_web_shot else 0.45)
		if score < best_score:
			best_score = score
			best_enemy = e
			best_chest = chest_pos

	if best_enemy == null:
		if is_web_shot:
			SoundtrackManager.play_web_thwip()
		return result

	# Alert entire squad immediately when any member is engaged
	if best_enemy.squad_idx >= 0 and best_enemy.squad_idx < _squads.size():
		_squads[best_enemy.squad_idx].alerted = true

	var hit_dir := (best_chest - origin)
	hit_dir.y = 0.0
	hit_dir = hit_dir.normalized() if hit_dir.length_squared() > 1e-4 else aim_dir

	var defeated_now := false

	if is_web_shot:
		SoundtrackManager.play_web_thwip()
		XRManager.pulse_haptic("right", 0.45, 0.07, 185.0)
		_spawn_burst(best_chest, 12, Color(0.95, 0.97, 1.0), 4.6)

		var web_gain := 0.36 if best_enemy.archetype == EnemyArchetype.HEAVY else 0.56
		best_enemy.web_level = minf(1.0, best_enemy.web_level + web_gain)
		best_enemy.hp = maxf(0.0, best_enemy.hp - 12.0)
		best_enemy.hit_flinch = 0.28
		best_enemy.state = EnemyState.STUNNED_WEBBED
		best_enemy.state_timer = 0.0
		best_enemy.vel = hit_dir * 3.2

		if best_enemy.web_level >= 1.0 or best_enemy.hp <= 0.0:
			best_enemy.web_level = 1.0
			defeated_now = _mark_enemy_defeated(best_enemy, false)
			XRManager.pulse_haptic("left", 0.55, 0.09, 140.0)
	else:
		var is_heavy_hit := (best_enemy.state == EnemyState.STUNNED_WEBBED) or (best_enemy.hp <= 42.0)
		SoundtrackManager.play_punch(is_heavy_hit)
		XRManager.pulse_haptic("right", 0.85 if is_heavy_hit else 0.62, 0.10, 145.0)
		if is_heavy_hit:
			XRManager.pulse_haptic("left", 0.50, 0.08, 120.0)

		var dmg := 65.0 if best_enemy.state == EnemyState.STUNNED_WEBBED else 42.0
		best_enemy.hp -= dmg
		best_enemy.hit_flinch = 0.36
		best_enemy.vel = hit_dir * (8.5 if is_heavy_hit else 5.2) + Vector3(0.0, 3.2 if is_heavy_hit else 1.4, 0.0)
		_spawn_burst(best_chest, 14 if is_heavy_hit else 9, Color(1.0, 0.78, 0.26), 6.2)

		if best_enemy.hp <= 0.0:
			defeated_now = _mark_enemy_defeated(best_enemy, true)
		else:
			if best_enemy.state != EnemyState.STUNNED_WEBBED:
				best_enemy.state = EnemyState.ALERT
				best_enemy.state_timer = 0.0
				best_enemy.attack_cooldown = maxf(best_enemy.attack_cooldown, 0.75)

	result["hit"] = true
	result["target_pos"] = best_chest
	result["defeated"] = defeated_now
	result["zip_target"] = best_chest
	return result


# ---------------------------------------------------------------------------
# Internal: Squad Lifecycle & Street/Rooftop Spawning
# ---------------------------------------------------------------------------

func _manage_squad_lifecycle(player_pos: Vector3, dt: float) -> void:
	var active_squads := 0
	var max_active_enemies := 8 if GameState.quality_preset == GameState.QualityPreset.QUEST_MOBILE else MAX_ENEMIES
	var max_squads_allowed := 2 if GameState.quality_preset == GameState.QualityPreset.QUEST_MOBILE else MAX_SQUADS

	for si in MAX_SQUADS:
		var sq := _squads[si]
		if not sq.active:
			if sq.beacon_node != null:
				sq.beacon_node.visible = false
			continue

		var alive_in_sq := 0
		var active_in_sq := 0
		for e in _enemies:
			if e.active and e.squad_idx == si:
				active_in_sq += 1
				if e.state != EnemyState.KNOCKED_OUT and not e.defeated_counted:
					alive_in_sq += 1

		var dist_to_player := player_pos.distance_to(sq.center)
		if active_in_sq == 0 or dist_to_player > RECYCLE_SQUAD_DIST_M:
			# Recycle squad cleanly
			for e in _enemies:
				if e.active and e.squad_idx == si:
					_deactivate_enemy(e)
			sq.active = false
			sq.alerted = false
			if sq.beacon_node != null:
				sq.beacon_node.visible = false
			continue

		active_squads += 1

		# Clean world-space glowing diamond waypoint beacon (NO text, visible 14m..140m only!)
		if sq.beacon_node != null:
			var show_beacon := alive_in_sq > 0 and dist_to_player <= BEACON_VISIBLE_MAX_M and dist_to_player >= BEACON_VISIBLE_MIN_M
			sq.beacon_node.visible = show_beacon
			if show_beacon:
				var bob := sin(_sim_time * 2.8 + float(si) * 1.9) * 0.55
				sq.beacon_node.position = sq.center + Vector3(0.0, 6.8 + bob, 0.0)
				sq.beacon_node.rotate_y(dt * 1.65)
				if sq.beacon_mat != null:
					var fade_near := clampf((dist_to_player - BEACON_VISIBLE_MIN_M) / 14.0, 0.0, 1.0)
					var fade_far := clampf((BEACON_VISIBLE_MAX_M - dist_to_player) / 22.0, 0.0, 1.0)
					var pulse := 0.80 + 0.25 * sin(_sim_time * 4.5 + float(si))
					var alpha := 0.78 * fade_near * fade_far * pulse
					sq.beacon_mat.albedo_color = Color(1.0, 0.28, 0.16, alpha)
					sq.beacon_mat.emission_energy_multiplier = (2.6 if sq.alerted else 1.8) * fade_near * fade_far * pulse

	_spawn_timer -= dt
	if active_squads < max_squads_allowed and _spawn_timer <= 0.0:
		var current_active := _count_active_enemies()
		if current_active + 3 <= max_active_enemies:
			var spawned := _try_spawn_squad(player_pos)
			_spawn_timer = 4.2 if spawned else 1.4
		else:
			_spawn_timer = 2.5


func _try_spawn_squad(player_pos: Vector3) -> bool:
	var free_sq_idx := -1
	for si in MAX_SQUADS:
		if not _squads[si].active:
			free_sq_idx = si
			break
	if free_sq_idx < 0:
		return false

	# Alternate between rooftop squads and street/sidewalk squads so Manhattan feels alive at every altitude
	var prefer_roof := _spawn_toggle_roof or (player_pos.y > 42.0 and _rng.randf() < 0.65)
	_spawn_toggle_roof = not _spawn_toggle_roof

	var spot := {}
	if prefer_roof:
		spot = _find_rooftop_spawn_spot(player_pos)
		if spot.is_empty():
			spot = _find_street_spawn_spot(player_pos)
	else:
		spot = _find_street_spawn_spot(player_pos)
		if spot.is_empty():
			spot = _find_rooftop_spawn_spot(player_pos)

	if spot.is_empty():
		return false

	var sq := _squads[free_sq_idx]
	sq.active = true
	sq.is_rooftop = bool(spot["is_rooftop"])
	sq.center = spot["center"]
	sq.roof_half_x = float(spot["half_x"])
	sq.roof_half_z = float(spot["half_z"])
	sq.roof_y = sq.center.y
	sq.alerted = false

	var want_count := 3 if GameState.quality_preset == GameState.QualityPreset.QUEST_MOBILE else _rng.randi_range(3, 4)
	var spawned := 0

	for ei in MAX_ENEMIES:
		if spawned >= want_count:
			break
		var e := _enemies[ei]
		if e.active:
			continue

		# Balanced squad composition: mix of Marksmen (laser telegraph), Brawlers & 1 Heavy on larger squads
		var arch := EnemyArchetype.BRAWLER
		if sq.is_rooftop:
			arch = EnemyArchetype.MARKSMAN if (spawned == 0 or spawned == 2) else (EnemyArchetype.HEAVY if spawned == 3 else EnemyArchetype.BRAWLER)
		else:
			arch = EnemyArchetype.MARKSMAN if spawned == 1 else (EnemyArchetype.HEAVY if spawned == 3 else EnemyArchetype.BRAWLER)

		var ang := (TAU * float(spawned) / float(want_count)) + _rng.randf_range(-0.35, 0.35)
		var spread := minf(3.6, minf(sq.roof_half_x, sq.roof_half_z) * 0.52) if sq.is_rooftop else 2.8
		var sx := sq.center.x + cos(ang) * spread
		var sz := sq.center.z + sin(ang) * spread
		var sy := sq.roof_y if sq.is_rooftop else (_sample_ground_y(sx, sz) + 0.24)

		_activate_enemy(e, free_sq_idx, arch, Vector3(sx, sy, sz), ang)
		spawned += 1

	if spawned == 0:
		sq.active = false
		return false
	return true


func _find_rooftop_spawn_spot(player_pos: Vector3) -> Dictionary:
	if _world == null or not _world.has_method("get_nearby_rooftops"):
		return {}
	var raw_roofs: Variant = _world.call("get_nearby_rooftops", player_pos, 32.0, 230.0)
	if not (raw_roofs is Array) or (raw_roofs as Array).is_empty():
		return {}

	var roofs: Array = raw_roofs
	var best_spot := {}
	var best_score := -9999.0

	for r_item in roofs:
		if not (r_item is Dictionary):
			continue
		var d: Dictionary = r_item
		var parsed := _parse_rooftop_dict(d)
		if parsed.is_empty():
			continue
		var c: Vector3 = parsed["center"]
		var hx: float = float(parsed["half_x"])
		var hz: float = float(parsed["half_z"])
		if c.y < 18.0 or c.y > 235.0 or hx < 5.2 or hz < 5.2:
			continue

		var dist_xz := Vector2(c.x - player_pos.x, c.z - player_pos.z).length()
		if dist_xz < SPAWN_MIN_DIST_M or dist_xz > SPAWN_MAX_DIST_M:
			continue
		if _is_too_close_to_existing_squad(c, 55.0):
			continue

		var score := -absf(dist_xz - 95.0) - absf(c.y - clampf(player_pos.y, 35.0, 125.0)) * 0.35 + _rng.randf() * 24.0
		if score > best_score:
			best_score = score
			best_spot = {
				"is_rooftop": true,
				"center": c,
				"half_x": maxf(4.0, hx - 1.6),
				"half_z": maxf(4.0, hz - 1.6),
			}
	return best_spot


func _parse_rooftop_dict(d: Dictionary) -> Dictionary:
	var cx := 0.0
	var cz := 0.0
	var top_y := 0.0
	var hx := 8.0
	var hz := 8.0

	if d.has("center") and d["center"] is Vector3:
		var cv: Vector3 = d["center"]
		cx = cv.x
		top_y = cv.y
		cz = cv.z
	elif d.has("pos") and d["pos"] is Vector3:
		var pv: Vector3 = d["pos"]
		cx = pv.x
		top_y = pv.y
		cz = pv.z
	elif d.has("cx") and d.has("cz"):
		cx = float(d["cx"])
		cz = float(d["cz"])
		if d.has("top_y"):
			top_y = float(d["top_y"])
		elif d.has("roof_y"):
			top_y = float(d["roof_y"])
		elif d.has("height"):
			top_y = float(d.get("ground_y", d.get("groundY", 10.0))) + float(d["height"])
		else:
			return {}
	else:
		return {}

	if d.has("top_y"):
		top_y = float(d["top_y"])
	elif d.has("roof_y"):
		top_y = float(d["roof_y"])

	if d.has("half_w") and d.has("half_d"):
		hx = float(d["half_w"])
		hz = float(d["half_d"])
	elif d.has("size"):
		var sv: Variant = d["size"]
		if sv is Vector2:
			hx = (sv as Vector2).x * 0.5
			hz = (sv as Vector2).y * 0.5
		elif sv is Vector3:
			hx = (sv as Vector3).x * 0.5
			hz = (sv as Vector3).z * 0.5
	elif d.has("radius"):
		hx = float(d["radius"]) * 0.72
		hz = hx
	elif d.has("min_x") and d.has("max_x") and d.has("min_z") and d.has("max_z"):
		hx = absf(float(d["max_x"]) - float(d["min_x"])) * 0.5
		hz = absf(float(d["max_z"]) - float(d["min_z"])) * 0.5

	return {"center": Vector3(cx, top_y, cz), "half_x": hx, "half_z": hz}


func _find_street_spawn_spot(player_pos: Vector3) -> Dictionary:
	if _world == null or not _world.has_method("get_nearby_streets"):
		return {}
	var raw_streets: Variant = _world.call("get_nearby_streets", player_pos, 220.0)
	if not (raw_streets is Array) or (raw_streets as Array).is_empty():
		return {}

	var streets: Array = raw_streets
	var best_spot := {}
	var best_score := -9999.0

	for s_item in streets:
		if not (s_item is Dictionary):
			continue
		var d: Dictionary = s_item
		var road_class := int(d.get("road_class", d.get("roadClass", 0)))
		if road_class >= 2:
			continue # Keep thugs off highways & bridges
		var pts := _extract_polyline_xz(d)
		if pts.size() < 2:
			continue

		var p0 := pts[0]
		var p1 := pts[1]
		var seg := p1 - p0
		var seg_len := seg.length()
		if seg_len < 10.0:
			continue
		var dir := seg / seg_len
		var right := Vector2(-dir.y, dir.x)
		var width := float(d.get("width", 11.0))
		var side := 1.0 if _rng.randf() < 0.5 else -1.0
		var mid := (p0 + p1) * 0.5 + right * (side * (width * 0.5 + 2.2))

		var dist_xz := Vector2(mid.x - player_pos.x, mid.y - player_pos.z).length()
		if dist_xz < SPAWN_MIN_DIST_M or dist_xz > SPAWN_MAX_DIST_M:
			continue
		var gy := _sample_ground_y(mid.x, mid.y) + 0.24
		var c := Vector3(mid.x, gy, mid.y)
		if _is_too_close_to_existing_squad(c, 55.0):
			continue

		var score := -absf(dist_xz - 88.0) + _rng.randf() * 25.0
		if score > best_score:
			best_score = score
			best_spot = {
				"is_rooftop": false,
				"center": c,
				"half_x": 14.0,
				"half_z": 14.0,
			}
	return best_spot


func _is_too_close_to_existing_squad(pos: Vector3, min_dist: float) -> bool:
	var min_sq := min_dist * min_dist
	for sq in _squads:
		if sq.active and sq.center.distance_squared_to(pos) < min_sq:
			return true
	return false


# ---------------------------------------------------------------------------
# Internal: Enemy AI State Machine & Articulated Animation
# ---------------------------------------------------------------------------

func _update_enemy_ai_and_rigs(player_pos: Vector3, dt: float) -> void:
	var nearby_count := 0
	var player_chest := player_pos + Vector3(0.0, 1.1, 0.0)

	for e in _enemies:
		if not e.active:
			continue
		e.state_timer += dt
		if e.attack_cooldown > 0.0:
			e.attack_cooldown -= dt
		if e.hit_flinch > 0.0:
			e.hit_flinch = maxf(0.0, e.hit_flinch - dt)

		var sq := _squads[e.squad_idx]
		var to_player := player_pos - e.pos
		var dist_3d := to_player.length()
		var dist_xz := Vector2(to_player.x, to_player.z).length()
		var is_alive := (e.state != EnemyState.KNOCKED_OUT and not e.defeated_counted)
		if is_alive and dist_3d < 95.0:
			nearby_count += 1

		# Gravity & knockback velocity integration
		if e.state == EnemyState.KNOCKED_OUT or e.vel.length_squared() > 0.01:
			e.vel.y -= ENEMY_GRAVITY * dt
			e.pos += e.vel * dt
			var floor_y := sq.roof_y if sq.is_rooftop else (_sample_ground_y(e.pos.x, e.pos.z) + 0.24)
			if e.pos.y <= floor_y:
				e.pos.y = floor_y
				e.vel.y = 0.0
				e.vel.x = move_toward(e.vel.x, 0.0, 18.0 * dt)
				e.vel.z = move_toward(e.vel.z, 0.0, 18.0 * dt)
		else:
			e.pos.y = sq.roof_y if sq.is_rooftop else (_sample_ground_y(e.pos.x, e.pos.z) + 0.24)

		# State machine transitions & movement
		match e.state:
			EnemyState.PATROL:
				e.patrol_angle += dt * 0.55
				var target_p := e.home_pos + Vector3(cos(e.patrol_angle) * 2.2, 0.0, sin(e.patrol_angle) * 2.2)
				_move_enemy_toward(e, sq, target_p, 1.75, dt)
				if dist_3d < 64.0 or sq.alerted:
					sq.alerted = true
					e.state = EnemyState.ALERT
					e.state_timer = 0.0

			EnemyState.ALERT:
				_face_target(e, player_pos, dt, 7.5)
				if e.state_timer > 0.45:
					if e.archetype == EnemyArchetype.MARKSMAN:
						if dist_3d < 58.0 and e.attack_cooldown <= 0.0:
							e.state = EnemyState.RANGED_AIM
							e.state_timer = 0.0
							e.fired_this_aim = false
							e.aim_target = player_chest
						else:
							# Strafe / keep distance
							var strafe := Vector3(-to_player.z, 0.0, to_player.x).normalized() * (1.0 if (e.id & 1) == 0 else -1.0)
							_move_enemy_toward(e, sq, e.pos + strafe * 3.0, 3.6, dt)
					else:
						e.state = EnemyState.MELEE_CHARGE
						e.state_timer = 0.0
						e.melee_struck = false

			EnemyState.MELEE_CHARGE:
				_face_target(e, player_pos, dt, 9.0)
				var move_spd := 4.4 if e.archetype == EnemyArchetype.HEAVY else 6.1
				if dist_xz > 2.1:
					_move_enemy_toward(e, sq, player_pos, move_spd, dt)
					e.melee_struck = false
				else:
					# Telegraphed melee strike window
					if e.attack_cooldown <= 0.0 and not e.melee_struck:
						if e.state_timer > 0.35:
							e.melee_struck = true
							e.attack_cooldown = 1.55 if e.archetype == EnemyArchetype.HEAVY else 1.25
							if dist_3d < 2.9:
								_damage_player(18.0 if e.archetype == EnemyArchetype.HEAVY else 11.0)
					elif e.attack_cooldown <= 0.0:
						e.state_timer = 0.0
						e.melee_struck = false
				if dist_3d > 78.0:
					e.state = EnemyState.PATROL
					e.state_timer = 0.0

			EnemyState.RANGED_AIM:
				_face_target(e, player_pos, dt, 8.0)
				# Track player smoothly during telegraph, lock slightly before shot so player can dodge!
				var aim_duration := 1.10
				if e.state_timer < aim_duration - 0.22:
					e.aim_target = e.aim_target.lerp(player_chest, minf(1.0, dt * 8.5))
				if e.state_timer >= aim_duration and not e.fired_this_aim:
					e.fired_this_aim = true
					_fire_plasma_bolt(e)
					e.attack_cooldown = 2.05
				if e.state_timer >= aim_duration + 0.32:
					e.state = EnemyState.ALERT
					e.state_timer = 0.0

			EnemyState.STUNNED_WEBBED:
				if e.web_level >= 1.0:
					# Fully cocooned & neutralized — cleanly despawn after 6 seconds!
					if e.state_timer >= 6.0:
						_deactivate_enemy(e)
						continue
				else:
					# Partially webbed stun breaks free after 3.6 seconds if hero doesn't follow up!
					if e.state_timer >= 3.6:
						e.web_level = maxf(0.0, e.web_level - 0.35)
						e.state = EnemyState.ALERT
						e.state_timer = 0.0

			EnemyState.KNOCKED_OUT:
				if e.state_timer >= 6.0:
					_deactivate_enemy(e)
					continue

		_animate_enemy_rig(e, dt)

	GameState.enemies_nearby = nearby_count


func _move_enemy_toward(e: EnemyUnit, sq: SquadInfo, target: Vector3, speed: float, dt: float) -> void:
	var dx := target.x - e.pos.x
	var dz := target.z - e.pos.z
	var d2 := dx * dx + dz * dz
	if d2 < 0.09:
		return
	var d := sqrt(d2)
	var step := minf(d, speed * dt)
	var nx := e.pos.x + (dx / d) * step
	var nz := e.pos.z + (dz / d) * step

	# Keep rooftop enemies strictly inside their skyscraper roof bounds!
	if sq.is_rooftop:
		nx = clampf(nx, sq.center.x - sq.roof_half_x, sq.center.x + sq.roof_half_x)
		nz = clampf(nz, sq.center.z - sq.roof_half_z, sq.center.z + sq.roof_half_z)

	e.pos.x = nx
	e.pos.z = nz
	var target_yaw := atan2(dx, dz)
	e.yaw += wrapf(target_yaw - e.yaw, -PI, PI) * minf(1.0, dt * 8.0)
	e.anim_phase = fmod(e.anim_phase + speed * dt * 2.4, TAU)


func _face_target(e: EnemyUnit, target: Vector3, dt: float, rate: float) -> void:
	var dx := target.x - e.pos.x
	var dz := target.z - e.pos.z
	if dx * dx + dz * dz > 0.01:
		var target_yaw := atan2(dx, dz)
		e.yaw += wrapf(target_yaw - e.yaw, -PI, PI) * minf(1.0, dt * rate)


func _animate_enemy_rig(e: EnemyUnit, _dt: float) -> void:
	var rig := e.rig
	var flinch_pitch := -e.hit_flinch * 1.15
	var root_basis := Basis(Vector3.UP, e.yaw).scaled(Vector3.ONE * e.scale_mult)
	rig.root.transform = Transform3D(root_basis, e.pos)

	# Reset defaults
	rig.hips.position = Vector3(0.0, 0.94, 0.0)
	rig.hips.rotation = Vector3.ZERO
	rig.torso.rotation = Vector3(flinch_pitch, 0.0, 0.0)
	rig.head.rotation = Vector3.ZERO
	rig.l_arm.rotation = Vector3.ZERO
	rig.l_forearm.rotation = Vector3(0.28, 0.0, 0.0)
	rig.r_arm.rotation = Vector3.ZERO
	rig.r_forearm.rotation = Vector3(0.32, 0.0, 0.0)
	rig.l_thigh.rotation = Vector3.ZERO
	rig.l_shin.rotation = Vector3.ZERO
	rig.r_thigh.rotation = Vector3.ZERO
	rig.r_shin.rotation = Vector3.ZERO
	rig.laser_pivot.visible = false

	# Web cocoon visibility & snug tightening scale
	if e.web_level > 0.15 and e.state == EnemyState.STUNNED_WEBBED:
		rig.cocoon_mesh.visible = true
		var s := 0.84 + e.web_level * 0.20
		rig.cocoon_mesh.scale = Vector3(s, 0.65 + e.web_level * 0.40, s)
	else:
		rig.cocoon_mesh.visible = false

	# Visor optic glow intensity by combat alertness
	if rig.visor_mat != null:
		if e.state == EnemyState.KNOCKED_OUT:
			rig.visor_mat.emission_energy_multiplier = 0.08
		elif e.state == EnemyState.RANGED_AIM:
			rig.visor_mat.emission_energy_multiplier = 4.5 + 2.0 * sin(_sim_time * 22.0)
		elif e.state == EnemyState.STUNNED_WEBBED:
			rig.visor_mat.emission_energy_multiplier = 0.6
		else:
			rig.visor_mat.emission_energy_multiplier = 2.4

	var s_ph := sin(e.anim_phase)
	var c_ph := cos(e.anim_phase)

	match e.state:
		EnemyState.PATROL:
			rig.hips.position.y = 0.94 + absf(c_ph) * 0.025
			rig.l_thigh.rotation.x = s_ph * 0.36
			rig.r_thigh.rotation.x = -s_ph * 0.36
			rig.l_shin.rotation.x = -maxf(0.0, -s_ph) * 0.55
			rig.r_shin.rotation.x = -maxf(0.0, s_ph) * 0.55
			rig.l_arm.rotation.x = -s_ph * 0.28
			rig.r_arm.rotation.x = 0.35 if e.archetype == EnemyArchetype.MARKSMAN else (s_ph * 0.28)
			rig.head.rotation.y = sin(_sim_time * 1.3 + float(e.id)) * 0.32

		EnemyState.ALERT:
			rig.hips.position.y = 0.89 + sin(_sim_time * 3.8 + float(e.id)) * 0.02
			rig.torso.rotation.x = 0.14 + flinch_pitch
			rig.l_thigh.rotation.x = -0.22
			rig.r_thigh.rotation.x = 0.18
			rig.l_shin.rotation.x = -0.35
			rig.r_shin.rotation.x = -0.25
			if e.archetype == EnemyArchetype.MARKSMAN:
				rig.r_arm.rotation = Vector3(-1.05, -0.15, 0.0)
				rig.r_forearm.rotation = Vector3(-0.35, 0.0, 0.0)
				rig.l_arm.rotation = Vector3(-0.95, 0.42, 0.0)
				rig.l_forearm.rotation = Vector3(-0.65, 0.0, 0.0)
			else:
				rig.l_arm.rotation = Vector3(-0.75, 0.18, 0.15)
				rig.l_forearm.rotation = Vector3(-1.10, 0.0, 0.0)
				rig.r_arm.rotation = Vector3(-0.85, -0.15, -0.15)
				rig.r_forearm.rotation = Vector3(-0.95, 0.0, 0.0)

		EnemyState.MELEE_CHARGE:
			rig.hips.position.y = 0.90 + absf(c_ph) * 0.04
			rig.torso.rotation.x = 0.24 + flinch_pitch
			rig.l_thigh.rotation.x = s_ph * 0.65
			rig.r_thigh.rotation.x = -s_ph * 0.65
			rig.l_shin.rotation.x = -maxf(0.0, -s_ph) * 0.85 - 0.15
			rig.r_shin.rotation.x = -maxf(0.0, s_ph) * 0.85 - 0.15
			if e.melee_struck:
				rig.r_arm.rotation = Vector3(-1.55, -0.15, 0.0)
				rig.r_forearm.rotation = Vector3(-0.20, 0.0, 0.0)
				rig.torso.rotation.y = 0.35
			else:
				rig.l_arm.rotation.x = -s_ph * 0.55 - 0.25
				rig.r_arm.rotation.x = s_ph * 0.55 - 0.45
				rig.l_forearm.rotation.x = -0.85
				rig.r_forearm.rotation.x = -0.85

		EnemyState.RANGED_AIM:
			rig.hips.position.y = 0.90
			rig.torso.rotation = Vector3(0.08 + flinch_pitch, -0.18, 0.0)
			rig.head.rotation = Vector3(-0.04, 0.16, 0.0)
			rig.r_arm.rotation = Vector3(-1.42, -0.06, 0.0)
			rig.r_forearm.rotation = Vector3(-0.18, 0.0, 0.0)
			rig.l_arm.rotation = Vector3(-1.25, 0.46, 0.0)
			rig.l_forearm.rotation = Vector3(-0.55, 0.0, 0.0)
			rig.l_thigh.rotation.x = -0.18
			rig.r_thigh.rotation.x = 0.22
			rig.l_shin.rotation.x = -0.25
			rig.r_shin.rotation.x = -0.22

			# Visible thin red laser sight telegraph beam from rifle muzzle to locked aim point!
			var muzzle_world := rig.muzzle_node.global_position
			var to_aim := e.aim_target - muzzle_world
			var beam_len := clampf(to_aim.length(), 1.0, 62.0)
			rig.laser_pivot.visible = not e.fired_this_aim
			if rig.laser_pivot.visible and to_aim.length_squared() > 0.04:
				rig.laser_pivot.global_position = muzzle_world
				rig.laser_pivot.look_at(e.aim_target, Vector3.UP)
				rig.laser_mesh.scale = Vector3(1.0, 1.0, beam_len)
				if rig.laser_mat != null:
					var urgency := clampf(e.state_timer / 1.05, 0.0, 1.0)
					var blink := 0.72 + 0.28 * sin(_sim_time * (14.0 + urgency * 28.0))
					rig.laser_mat.albedo_color = Color(1.0, 0.12 + urgency * 0.25, 0.08, (0.55 + urgency * 0.40) * blink)
					rig.laser_mat.emission_energy_multiplier = (3.2 + urgency * 4.5) * blink

		EnemyState.STUNNED_WEBBED:
			var wiggle := sin(_sim_time * 16.0 + float(e.id) * 2.1) * (0.04 if e.web_level >= 1.0 else 0.09)
			rig.torso.rotation = Vector3(0.06, wiggle, wiggle * 0.6)
			rig.l_arm.rotation = Vector3(-0.22, 0.15, -0.18)
			rig.r_arm.rotation = Vector3(-0.22, -0.15, 0.18)
			rig.l_forearm.rotation = Vector3(-0.65, 0.0, 0.0)
			rig.r_forearm.rotation = Vector3(-0.65, 0.0, 0.0)
			if e.web_level >= 1.0:
				# Cocooned enemy tips smoothly onto side after neutralization
				var tip := clampf((e.state_timer - 0.15) * 3.2, 0.0, 1.0)
				var ease_t := tip * tip * (3.0 - 2.0 * tip)
				rig.hips.position.y = lerpf(0.94, 0.34, ease_t)
				rig.hips.rotation.z = ease_t * 1.48 * e.fall_sign

		EnemyState.KNOCKED_OUT:
			# Full articulated ragdoll-style collapse onto ground/rooftop + sink fade in final 1.2s
			var fall_t := clampf(e.state_timer * 2.9, 0.0, 1.0)
			var ease_f := 1.0 - pow(1.0 - fall_t, 3.0)
			var sink := clampf((e.state_timer - 4.8) / 1.2, 0.0, 1.0)
			rig.hips.position.y = lerpf(0.94, 0.24, ease_f) - sink * 0.45
			rig.hips.rotation = Vector3(-1.48 * ease_f, 0.25 * e.fall_sign * ease_f, 0.28 * e.fall_sign * ease_f)
			rig.l_arm.rotation = Vector3(-0.35 * ease_f, 0.0, 0.95 * ease_f)
			rig.r_arm.rotation = Vector3(0.45 * ease_f, 0.0, -0.82 * ease_f)
			rig.l_thigh.rotation = Vector3(0.24 * ease_f, 0.0, 0.18 * ease_f)
			rig.r_thigh.rotation = Vector3(-0.18 * ease_f, 0.0, -0.22 * ease_f)
			rig.l_shin.rotation.x = -0.35 * ease_f
			rig.r_shin.rotation.x = -0.50 * ease_f


func _fire_plasma_bolt(e: EnemyUnit) -> void:
	var muzzle := e.rig.muzzle_node.global_position
	var to_t := (e.aim_target - muzzle)
	if to_t.length_squared() < 0.01:
		return
	var bolt := _bolts[_bolt_cursor]
	_bolt_cursor = (_bolt_cursor + 1) % MAX_BOLTS
	bolt.active = true
	bolt.age = 0.0
	bolt.pos = muzzle
	bolt.vel = to_t.normalized() * 36.0
	bolt.damage = 14.0
	_spawn_burst(muzzle, 5, Color(1.0, 0.25, 0.14), 3.2)


func _update_plasma_bolts(player_pos: Vector3, dt: float) -> void:
	var player_chest := player_pos + Vector3(0.0, 1.05, 0.0)
	var count := 0
	for b in _bolts:
		if not b.active:
			continue
		b.age += dt
		if b.age > 2.2:
			b.active = false
			continue
		b.pos += b.vel * dt
		if b.pos.distance_squared_to(player_chest) < (1.15 * 1.15):
			_damage_player(b.damage)
			_spawn_burst(b.pos, 10, Color(1.0, 0.30, 0.15), 5.0)
			b.active = false
			continue
		var dir := b.vel.normalized()
		var basis := Basis.looking_at(dir, Vector3.UP)
		_bolt_mm.set_instance_transform(count, Transform3D(basis, b.pos))
		count += 1

	_bolt_mm.visible_instance_count = count
	_bolt_mmi.visible = count > 0


func _damage_player(amount: float) -> void:
	if _player_invuln_timer > 0.0:
		return
	_player_invuln_timer = 0.55
	_time_since_player_hit = 0.0
	GameState.player_hp = maxf(10.0, GameState.player_hp - amount)
	XRManager.pulse_haptic("left", 0.55, 0.11, 110.0)
	XRManager.pulse_haptic("right", 0.55, 0.11, 110.0)


func _mark_enemy_defeated(e: EnemyUnit, ragdoll_ko: bool) -> bool:
	var first_time := not e.defeated_counted
	if first_time:
		e.defeated_counted = true
		GameState.enemies_defeated += 1
	if ragdoll_ko:
		e.state = EnemyState.KNOCKED_OUT
		e.state_timer = 0.0
	else:
		e.state = EnemyState.STUNNED_WEBBED
		e.state_timer = 0.0
	return first_time


func _activate_enemy(e: EnemyUnit, squad_idx: int, archetype: int, world_pos: Vector3, start_yaw: float) -> void:
	e.active = true
	e.squad_idx = squad_idx
	e.archetype = archetype
	e.state = EnemyState.PATROL
	e.state_timer = 0.0
	e.defeated_counted = false
	e.web_level = 0.0
	e.pos = world_pos
	e.home_pos = world_pos
	e.base_y = world_pos.y
	e.vel = Vector3.ZERO
	e.yaw = start_yaw
	e.patrol_angle = start_yaw
	e.attack_cooldown = _rng.randf_range(0.4, 1.1)
	e.hit_flinch = 0.0
	e.fall_sign = 1.0 if _rng.randf() < 0.5 else -1.0

	match archetype:
		EnemyArchetype.MARKSMAN:
			e.max_hp = 78.0
			e.scale_mult = 0.98
		EnemyArchetype.HEAVY:
			e.max_hp = 155.0
			e.scale_mult = 1.14
		_:
			e.max_hp = 100.0
			e.scale_mult = 1.02
	e.hp = e.max_hp

	e.rig.weapon_rifle.visible = (archetype == EnemyArchetype.MARKSMAN)
	e.rig.weapon_baton.visible = (archetype == EnemyArchetype.BRAWLER)
	e.rig.cocoon_mesh.visible = false
	e.rig.laser_pivot.visible = false
	e.rig.root.visible = true


func _deactivate_enemy(e: EnemyUnit) -> void:
	e.active = false
	e.squad_idx = -1
	e.rig.laser_pivot.visible = false
	e.rig.cocoon_mesh.visible = false
	e.rig.root.visible = false


func _count_active_enemies() -> int:
	var c := 0
	for e in _enemies:
		if e.active:
			c += 1
	return c


# ---------------------------------------------------------------------------
# Internal: Impact Sparks & Web-Burst MultiMesh VFX Pool
# ---------------------------------------------------------------------------

func _init_vfx_pools() -> void:
	# 1. Shared sculpted spark/web droplet pool (1 draw call!)
	_sparks.clear()
	for i in MAX_SPARKS:
		_sparks.append(SparkParticle.new())

	var spark_mesh := _build_lathe_mesh([
		Vector2(0.0, -0.14), Vector2(0.055, -0.04), Vector2(0.075, 0.02), Vector2(0.04, 0.10), Vector2(0.0, 0.16)
	], 12)
	var spark_mat := StandardMaterial3D.new()
	spark_mat.vertex_color_use_as_albedo = true
	spark_mat.shading_mode = BaseMaterial3D.SHADING_MODE_UNSHADED
	spark_mat.albedo_color = Color.WHITE
	spark_mesh.surface_set_material(0, spark_mat)

	_spark_mm = MultiMesh.new()
	_spark_mm.transform_format = MultiMesh.TRANSFORM_3D
	_spark_mm.use_colors = true
	_spark_mm.instance_count = MAX_SPARKS
	_spark_mm.visible_instance_count = 0
	_spark_mm.mesh = spark_mesh

	_spark_mmi = MultiMeshInstance3D.new()
	_spark_mmi.name = "CombatSparksMultiMesh"
	_spark_mmi.multimesh = _spark_mm
	_spark_mmi.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	_spark_mmi.custom_aabb = HUGE_AABB
	_spark_mmi.visible = false
	add_child(_spark_mmi)

	# 2. Shared sculpted glowing crimson plasma bolt pool (1 draw call!)
	_bolts.clear()
	for i in MAX_BOLTS:
		_bolts.append(PlasmaBolt.new())

	var bolt_mesh := _build_lathe_mesh([
		Vector2(0.0, -0.45), Vector2(0.055, -0.18), Vector2(0.068, 0.08), Vector2(0.038, 0.34), Vector2(0.0, 0.48)
	], 16)
	# Orient lathe along -Z for Basis.looking_at alignment
	var bolt_st := SurfaceTool.new()
	bolt_st.begin(Mesh.PRIMITIVE_TRIANGLES)
	bolt_st.append_from(bolt_mesh, 0, Transform3D(Basis(Vector3.RIGHT, PI * 0.5), Vector3.ZERO))
	var aligned_bolt := bolt_st.commit()
	var bolt_mat := StandardMaterial3D.new()
	bolt_mat.albedo_color = Color(1.0, 0.25, 0.12)
	bolt_mat.emission_enabled = true
	bolt_mat.emission = Color(1.0, 0.20, 0.10)
	bolt_mat.emission_energy_multiplier = 5.0
	aligned_bolt.surface_set_material(0, bolt_mat)

	_bolt_mm = MultiMesh.new()
	_bolt_mm.transform_format = MultiMesh.TRANSFORM_3D
	_bolt_mm.use_colors = false
	_bolt_mm.instance_count = MAX_BOLTS
	_bolt_mm.visible_instance_count = 0
	_bolt_mm.mesh = aligned_bolt

	_bolt_mmi = MultiMeshInstance3D.new()
	_bolt_mmi.name = "CombatBoltsMultiMesh"
	_bolt_mmi.multimesh = _bolt_mm
	_bolt_mmi.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	_bolt_mmi.custom_aabb = HUGE_AABB
	_bolt_mmi.visible = false
	add_child(_bolt_mmi)


func _spawn_burst(origin: Vector3, count: int, col: Color, speed: float) -> void:
	for k in count:
		var sp := _sparks[_spark_cursor]
		_spark_cursor = (_spark_cursor + 1) % MAX_SPARKS
		sp.active = true
		sp.age = 0.0
		sp.max_age = _rng.randf_range(0.26, 0.52)
		sp.pos = origin
		var rand_dir := Vector3(_rng.randf_range(-1.0, 1.0), _rng.randf_range(0.1, 1.1), _rng.randf_range(-1.0, 1.0)).normalized()
		sp.vel = rand_dir * _rng.randf_range(speed * 0.45, speed)
		sp.size = _rng.randf_range(0.65, 1.35)
		sp.color = col


func _update_spark_particles(dt: float) -> void:
	var vis_cnt := 0
	for sp in _sparks:
		if not sp.active:
			continue
		sp.age += dt
		if sp.age >= sp.max_age:
			sp.active = false
			continue
		sp.vel.y -= 14.0 * dt
		sp.pos += sp.vel * dt
		var life_frac := 1.0 - (sp.age / sp.max_age)
		var sc := sp.size * life_frac
		var basis := Basis.IDENTITY.scaled(Vector3.ONE * maxf(0.05, sc))
		_spark_mm.set_instance_transform(vis_cnt, Transform3D(basis, sp.pos))
		_spark_mm.set_instance_color(vis_cnt, sp.color)
		vis_cnt += 1

	_spark_mm.visible_instance_count = vis_cnt
	_spark_mmi.visible = vis_cnt > 0


# ---------------------------------------------------------------------------
# Internal: Film-Reference Tactical Rig & Procedural PBR Material Builders
# ---------------------------------------------------------------------------

func _init_squads_and_enemy_pool() -> void:
	_squads.clear()
	for si in MAX_SQUADS:
		var sq := SquadInfo.new()
		var beacon_root := Node3D.new()
		beacon_root.name = "SquadWaypoint_%d" % si
		beacon_root.visible = false

		var b_mat := StandardMaterial3D.new()
		b_mat.albedo_color = Color(1.0, 0.28, 0.16, 0.78)
		b_mat.emission_enabled = true
		b_mat.emission = Color(1.0, 0.30, 0.12)
		b_mat.emission_energy_multiplier = 2.2
		b_mat.transparency = BaseMaterial3D.TRANSPARENCY_ALPHA
		b_mat.roughness = 0.25
		b_mat.cull_mode = BaseMaterial3D.CULL_DISABLED

		var b_mi := MeshInstance3D.new()
		b_mi.mesh = _mesh_beacon_diamond
		b_mi.material_override = b_mat
		b_mi.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
		beacon_root.add_child(b_mi)
		add_child(beacon_root)

		sq.beacon_node = beacon_root
		sq.beacon_mat = b_mat
		_squads.append(sq)

	_enemies.clear()
	for ei in MAX_ENEMIES:
		var e := EnemyUnit.new()
		e.id = ei
		e.rig = _build_articulated_enemy_rig(ei)
		e.rig.root.visible = false
		add_child(e.rig.root)
		_enemies.append(e)


func _build_articulated_enemy_rig(idx: int) -> EnemyRig:
	var rig := EnemyRig.new()
	rig.root = Node3D.new()
	rig.root.name = "TacticalEnemy_%d" % idx

	# Hips / Pelvis
	rig.hips = Node3D.new()
	rig.hips.position = Vector3(0.0, 0.94, 0.0)
	rig.root.add_child(rig.hips)
	_attach_mesh(rig.hips, _mesh_pelvis, _mat_kevlar, Vector3.ZERO)

	# Torso & Layered Ballistic Chest Armor
	rig.torso = Node3D.new()
	rig.torso.position = Vector3(0.0, 0.08, 0.0)
	rig.hips.add_child(rig.torso)
	_attach_mesh(rig.torso, _mesh_torso_armor, _mat_armor_dark, Vector3.ZERO)

	# Head + Sculpted Ballistic Helmet + Emissive Red Tactical Visor Optics
	rig.head = Node3D.new()
	rig.head.position = Vector3(0.0, 0.56, 0.0)
	rig.torso.add_child(rig.head)
	_attach_mesh(rig.head, _mesh_helmet, _mat_armor_dark, Vector3.ZERO)

	rig.visor_mat = StandardMaterial3D.new()
	rig.visor_mat.albedo_color = Color(0.95, 0.14, 0.12)
	rig.visor_mat.emission_enabled = true
	rig.visor_mat.emission = Color(1.0, 0.14, 0.10)
	rig.visor_mat.emission_energy_multiplier = 2.4
	rig.visor_mat.roughness = 0.14
	rig.visor_mat.metallic = 0.35
	_attach_mesh(rig.head, _mesh_visor, rig.visor_mat, Vector3(0.0, 0.03, 0.02))

	# Left Arm + Armored Shoulder Pauldron + Forearm Vambrace
	rig.l_arm = Node3D.new()
	rig.l_arm.position = Vector3(0.24, 0.44, 0.0)
	rig.torso.add_child(rig.l_arm)
	_attach_mesh(rig.l_arm, _mesh_pauldron, _mat_armor_heavy, Vector3(0.03, 0.02, 0.0))
	_attach_mesh(rig.l_arm, _mesh_upper_arm, _mat_kevlar, Vector3(0.0, -0.15, 0.0))

	rig.l_forearm = Node3D.new()
	rig.l_forearm.position = Vector3(0.0, -0.30, 0.0)
	rig.l_arm.add_child(rig.l_forearm)
	_attach_mesh(rig.l_forearm, _mesh_forearm, _mat_armor_dark, Vector3(0.0, -0.15, 0.0))

	# Right Arm + Armored Shoulder Pauldron + Forearm + Weapon Mount
	rig.r_arm = Node3D.new()
	rig.r_arm.position = Vector3(-0.24, 0.44, 0.0)
	rig.torso.add_child(rig.r_arm)
	_attach_mesh(rig.r_arm, _mesh_pauldron, _mat_armor_heavy, Vector3(-0.03, 0.02, 0.0))
	_attach_mesh(rig.r_arm, _mesh_upper_arm, _mat_kevlar, Vector3(0.0, -0.15, 0.0))

	rig.r_forearm = Node3D.new()
	rig.r_forearm.position = Vector3(0.0, -0.30, 0.0)
	rig.r_arm.add_child(rig.r_forearm)
	_attach_mesh(rig.r_forearm, _mesh_forearm, _mat_armor_dark, Vector3(0.0, -0.15, 0.0))

	# Tactical Pulse Carbine (Marksmen)
	rig.weapon_rifle = Node3D.new()
	rig.weapon_rifle.position = Vector3(0.0, -0.30, 0.14)
	rig.weapon_rifle.rotation_degrees = Vector3(88.0, 0.0, 0.0)
	rig.r_forearm.add_child(rig.weapon_rifle)
	_attach_mesh(rig.weapon_rifle, _mesh_rifle, _mat_weapon, Vector3.ZERO)

	rig.muzzle_node = Node3D.new()
	rig.muzzle_node.position = Vector3(0.0, 0.04, 0.56)
	rig.weapon_rifle.add_child(rig.muzzle_node)

	# Shock Baton (Brawlers)
	rig.weapon_baton = Node3D.new()
	rig.weapon_baton.position = Vector3(0.0, -0.30, 0.12)
	rig.weapon_baton.rotation_degrees = Vector3(82.0, 0.0, 0.0)
	rig.r_forearm.add_child(rig.weapon_baton)
	_attach_mesh(rig.weapon_baton, _mesh_baton, _mat_weapon, Vector3.ZERO)

	# Legs (Sculpted Thighs + Armored Shin Greaves & Combat Boots)
	rig.l_thigh = Node3D.new()
	rig.l_thigh.position = Vector3(0.115, -0.04, 0.0)
	rig.hips.add_child(rig.l_thigh)
	_attach_mesh(rig.l_thigh, _mesh_thigh, _mat_kevlar, Vector3(0.0, -0.22, 0.0))

	rig.l_shin = Node3D.new()
	rig.l_shin.position = Vector3(0.0, -0.44, 0.0)
	rig.l_thigh.add_child(rig.l_shin)
	_attach_mesh(rig.l_shin, _mesh_shin_boot, _mat_armor_dark, Vector3(0.0, -0.23, 0.0))

	rig.r_thigh = Node3D.new()
	rig.r_thigh.position = Vector3(-0.115, -0.04, 0.0)
	rig.hips.add_child(rig.r_thigh)
	_attach_mesh(rig.r_thigh, _mesh_thigh, _mat_kevlar, Vector3(0.0, -0.22, 0.0))

	rig.r_shin = Node3D.new()
	rig.r_shin.position = Vector3(0.0, -0.44, 0.0)
	rig.r_thigh.add_child(rig.r_shin)
	_attach_mesh(rig.r_shin, _mesh_shin_boot, _mat_armor_dark, Vector3(0.0, -0.23, 0.0))

	# Sculpted Pearlescent 3D Silk Web-Cocoon (wrapped snugly around enemy when STUNNED_WEBBED!)
	rig.cocoon_mesh = _attach_mesh(rig.hips, _mesh_cocoon, _mat_silk_cocoon, Vector3(0.0, 0.06, 0.0))
	rig.cocoon_mesh.visible = false

	# Visible Thin Red Laser Sight Telegraph Beam (parented to root world space so it aims cleanly!)
	rig.laser_pivot = Node3D.new()
	rig.laser_pivot.visible = false
	rig.root.add_child(rig.laser_pivot)

	rig.laser_mat = StandardMaterial3D.new()
	rig.laser_mat.albedo_color = Color(1.0, 0.14, 0.08, 0.72)
	rig.laser_mat.emission_enabled = true
	rig.laser_mat.emission = Color(1.0, 0.10, 0.06)
	rig.laser_mat.emission_energy_multiplier = 4.2
	rig.laser_mat.transparency = BaseMaterial3D.TRANSPARENCY_ALPHA
	rig.laser_mat.shading_mode = BaseMaterial3D.SHADING_MODE_UNSHADED
	rig.laser_mat.cull_mode = BaseMaterial3D.CULL_DISABLED

	rig.laser_mesh = MeshInstance3D.new()
	rig.laser_mesh.mesh = _mesh_laser
	rig.laser_mesh.material_override = rig.laser_mat
	rig.laser_mesh.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	rig.laser_pivot.add_child(rig.laser_mesh)

	return rig


func _attach_mesh(parent_node: Node3D, mesh_res: Mesh, mat: Material, local_pos: Vector3) -> MeshInstance3D:
	var mi := MeshInstance3D.new()
	mi.mesh = mesh_res
	mi.material_override = mat
	mi.position = local_pos
	mi.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	parent_node.add_child(mi)
	return mi


func _build_shared_pbr_materials() -> void:
	# 1. Carbon-Kevlar Ballistic Hex-Weave PBR Set (256x256 procedural Albedo + Sobel Normal + Roughness)
	var kevlar_tex := _generate_carbon_kevlar_pbr(128)
	_mat_kevlar = StandardMaterial3D.new()
	_mat_kevlar.albedo_texture = kevlar_tex["albedo"]
	_mat_kevlar.normal_enabled = true
	_mat_kevlar.normal_texture = kevlar_tex["normal"]
	_mat_kevlar.normal_scale = 0.85
	_mat_kevlar.roughness = 0.72
	_mat_kevlar.metallic = 0.16
	_mat_kevlar.uv1_scale = Vector3(3.0, 3.0, 3.0)

	# 2. Gunmetal Ceramic Tactical Plate PBR Set
	var armor_tex := _generate_brushed_armor_pbr(128)
	_mat_armor_dark = StandardMaterial3D.new()
	_mat_armor_dark.albedo_texture = armor_tex["albedo"]
	_mat_armor_dark.normal_enabled = true
	_mat_armor_dark.normal_texture = armor_tex["normal"]
	_mat_armor_dark.normal_scale = 0.70
	_mat_armor_dark.roughness = 0.38
	_mat_armor_dark.metallic = 0.68
	_mat_armor_dark.uv1_scale = Vector3(2.0, 2.0, 2.0)

	_mat_armor_heavy = _mat_armor_dark.duplicate() as StandardMaterial3D
	_mat_armor_heavy.albedo_color = Color(0.86, 0.88, 0.94)
	_mat_armor_heavy.roughness = 0.32
	_mat_armor_heavy.metallic = 0.78

	# 3. Matte Tactical Weapon Polymer & Blued Steel
	_mat_weapon = StandardMaterial3D.new()
	_mat_weapon.albedo_color = Color(0.16, 0.18, 0.21)
	_mat_weapon.normal_enabled = true
	_mat_weapon.normal_texture = armor_tex["normal"]
	_mat_weapon.normal_scale = 0.45
	_mat_weapon.roughness = 0.34
	_mat_weapon.metallic = 0.82

	# 4. Pearlescent Braided 3D Silk Web-Cocoon PBR Material
	var silk_tex := _generate_silk_cocoon_pbr(128)
	_mat_silk_cocoon = StandardMaterial3D.new()
	_mat_silk_cocoon.albedo_texture = silk_tex["albedo"]
	_mat_silk_cocoon.albedo_color = Color(0.95, 0.97, 1.0)
	_mat_silk_cocoon.normal_enabled = true
	_mat_silk_cocoon.normal_texture = silk_tex["normal"]
	_mat_silk_cocoon.normal_scale = 1.15
	_mat_silk_cocoon.roughness = 0.28
	_mat_silk_cocoon.metallic = 0.06
	_mat_silk_cocoon.rim_enabled = true
	_mat_silk_cocoon.rim = 0.55
	_mat_silk_cocoon.rim_tint = 0.35
	_mat_silk_cocoon.uv1_scale = Vector3(3.0, 4.0, 1.0)


func _build_shared_sculpted_meshes() -> void:
	# Sculpted multi-layered tactical armored torso (28 radial segs, beveled pectoral & rib ridges)
	_mesh_torso_armor = _build_lathe_mesh([
		Vector2(0.0, -0.02),
		Vector2(0.16, 0.02),
		Vector2(0.185, 0.12),
		Vector2(0.205, 0.24),
		Vector2(0.245, 0.38),
		Vector2(0.235, 0.48),
		Vector2(0.165, 0.53),
		Vector2(0.095, 0.56),
		Vector2(0.0, 0.57),
	], 28, 1.08, 0.72, 0.012, 6.0)

	# Sculpted tactical pelvis & utility belt
	_mesh_pelvis = _build_lathe_mesh([
		Vector2(0.0, -0.11),
		Vector2(0.145, -0.08),
		Vector2(0.182, 0.00),
		Vector2(0.195, 0.06),
		Vector2(0.170, 0.10),
		Vector2(0.0, 0.11),
	], 24, 1.04, 0.74, 0.008, 8.0)

	# Sculpted aerodynamic ballistic helmet with chin-guard & occiput brow ridge (28 radial segs)
	_mesh_helmet = _build_lathe_mesh([
		Vector2(0.0, -0.04),
		Vector2(0.085, -0.02),
		Vector2(0.118, 0.04),
		Vector2(0.128, 0.11),
		Vector2(0.122, 0.18),
		Vector2(0.095, 0.23),
		Vector2(0.045, 0.255),
		Vector2(0.0, 0.262),
	], 28, 0.94, 1.06, 0.005, 4.0)

	# Wrap-around curved glowing red tactical visor optic band
	_mesh_visor = _build_visor_arc_mesh(0.126, 0.042, 24)

	# Layered beveled armored shoulder pauldron (24 radial segs)
	_mesh_pauldron = _build_lathe_mesh([
		Vector2(0.0, -0.09),
		Vector2(0.095, -0.06),
		Vector2(0.112, 0.00),
		Vector2(0.092, 0.06),
		Vector2(0.045, 0.09),
		Vector2(0.0, 0.10),
	], 24, 0.95, 1.08, 0.006, 4.0)

	# Sculpted anatomical upper arm (24 radial segs)
	_mesh_upper_arm = _build_lathe_mesh([
		Vector2(0.0, -0.16),
		Vector2(0.052, -0.14),
		Vector2(0.064, -0.02),
		Vector2(0.072, 0.10),
		Vector2(0.055, 0.15),
		Vector2(0.0, 0.16),
	], 24, 1.0, 1.0)

	# Armored tactical forearm vambrace + gloved fist (24 radial segs)
	_mesh_forearm = _build_lathe_mesh([
		Vector2(0.0, -0.17),
		Vector2(0.048, -0.15),
		Vector2(0.044, -0.09),
		Vector2(0.056, 0.02),
		Vector2(0.060, 0.11),
		Vector2(0.048, 0.15),
		Vector2(0.0, 0.16),
	], 24, 0.96, 1.08, 0.004, 6.0)

	# Sculpted tactical thigh with knee-guard flare (24 radial segs)
	_mesh_thigh = _build_lathe_mesh([
		Vector2(0.0, -0.23),
		Vector2(0.068, -0.20),
		Vector2(0.082, -0.04),
		Vector2(0.098, 0.14),
		Vector2(0.088, 0.21),
		Vector2(0.0, 0.23),
	], 24, 0.98, 1.05)

	# Armored shin greave + heavy tactical combat boot (24 radial segs)
	_mesh_shin_boot = _build_lathe_mesh([
		Vector2(0.0, -0.24),
		Vector2(0.072, -0.23),
		Vector2(0.076, -0.17),
		Vector2(0.058, -0.11),
		Vector2(0.068, 0.04),
		Vector2(0.074, 0.17),
		Vector2(0.058, 0.22),
		Vector2(0.0, 0.23),
	], 24, 0.92, 1.18, 0.004, 4.0)

	# Multi-part beveled tactical pulse carbine & shock baton
	_mesh_rifle = _build_tactical_rifle_mesh()
	_mesh_baton = _build_lathe_mesh([
		Vector2(0.0, -0.14), Vector2(0.024, -0.12), Vector2(0.028, 0.02),
		Vector2(0.036, 0.05), Vector2(0.026, 0.28), Vector2(0.032, 0.42), Vector2(0.0, 0.45)
	], 24)

	# Sculpted braided pearlescent 3D silk web-cocoon (28 radial segs with organic woven strand ribs!)
	_mesh_cocoon = _build_lathe_mesh([
		Vector2(0.0, -0.82),
		Vector2(0.22, -0.74),
		Vector2(0.32, -0.50),
		Vector2(0.39, -0.18),
		Vector2(0.43, 0.14),
		Vector2(0.40, 0.42),
		Vector2(0.31, 0.64),
		Vector2(0.18, 0.78),
		Vector2(0.0, 0.84),
	], 28, 1.06, 0.94, 0.024, 10.0)

	# Crisp thin red laser sight telegraph beam (unit length along -Z for look_at scaling)
	var laser_st := SurfaceTool.new()
	laser_st.begin(Mesh.PRIMITIVE_TRIANGLES)
	var segs := 12
	var r0 := 0.011
	var r1 := 0.007
	for i in segs:
		var a0 := TAU * float(i) / float(segs)
		var a1 := TAU * float(i + 1) / float(segs)
		var c0 := cos(a0)
		var s0 := sin(a0)
		var c1 := cos(a1)
		var s1 := sin(a1)
		var p00 := Vector3(c0 * r0, s0 * r0, 0.0)
		var p10 := Vector3(c1 * r0, s1 * r0, 0.0)
		var p01 := Vector3(c0 * r1, s0 * r1, -1.0)
		var p11 := Vector3(c1 * r1, s1 * r1, -1.0)
		laser_st.add_vertex(p00)
		laser_st.add_vertex(p11)
		laser_st.add_vertex(p10)
		laser_st.add_vertex(p00)
		laser_st.add_vertex(p01)
		laser_st.add_vertex(p11)
	laser_st.generate_normals()
	_mesh_laser = laser_st.commit()

	# Clean sculpted glowing diamond waypoint beacon (zero text clutter!)
	_mesh_beacon_diamond = _build_lathe_mesh([
		Vector2(0.0, -1.05),
		Vector2(0.58, -0.15),
		Vector2(0.64, 0.0),
		Vector2(0.58, 0.15),
		Vector2(0.0, 1.05),
	], 8, 1.0, 1.0)


func _build_lathe_mesh(
	profile: Array[Vector2],
	radial_segs: int = 24,
	x_scale: float = 1.0,
	z_scale: float = 1.0,
	ridge_amp: float = 0.0,
	ridge_freq: float = 0.0
) -> ArrayMesh:
	var st := SurfaceTool.new()
	st.begin(Mesh.PRIMITIVE_TRIANGLES)
	var rows := profile.size()
	for r in rows - 1:
		var p0 := profile[r]
		var p1 := profile[r + 1]
		var v0 := float(r) / float(rows - 1)
		var v1 := float(r + 1) / float(rows - 1)
		for s in radial_segs:
			var u0 := float(s) / float(radial_segs)
			var u1 := float(s + 1) / float(radial_segs)
			var a0 := u0 * TAU
			var a1 := u1 * TAU

			var rad00 := p0.x + (sin(a0 * ridge_freq + v0 * 9.0) * ridge_amp if p0.x > 0.005 else 0.0)
			var rad01 := p0.x + (sin(a1 * ridge_freq + v0 * 9.0) * ridge_amp if p0.x > 0.005 else 0.0)
			var rad10 := p1.x + (sin(a0 * ridge_freq + v1 * 9.0) * ridge_amp if p1.x > 0.005 else 0.0)
			var rad11 := p1.x + (sin(a1 * ridge_freq + v1 * 9.0) * ridge_amp if p1.x > 0.005 else 0.0)

			var v00 := Vector3(cos(a0) * rad00 * x_scale, p0.y, sin(a0) * rad00 * z_scale)
			var v01 := Vector3(cos(a1) * rad01 * x_scale, p0.y, sin(a1) * rad01 * z_scale)
			var v10 := Vector3(cos(a0) * rad10 * x_scale, p1.y, sin(a0) * rad10 * z_scale)
			var v11 := Vector3(cos(a1) * rad11 * x_scale, p1.y, sin(a1) * rad11 * z_scale)

			# Outward-facing Godot CW winding
			st.set_uv(Vector2(u0, v0))
			st.add_vertex(v00)
			st.set_uv(Vector2(u1, v1))
			st.add_vertex(v11)
			st.set_uv(Vector2(u0, v1))
			st.add_vertex(v10)

			st.set_uv(Vector2(u0, v0))
			st.add_vertex(v00)
			st.set_uv(Vector2(u1, v0))
			st.add_vertex(v01)
			st.set_uv(Vector2(u1, v1))
			st.add_vertex(v11)

	st.generate_normals()
	return st.commit()


func _build_visor_arc_mesh(radius: float, height: float, segs: int) -> ArrayMesh:
	var st := SurfaceTool.new()
	st.begin(Mesh.PRIMITIVE_TRIANGLES)
	var half_h := height * 0.5
	var start_ang := -0.92
	var end_ang := 0.92
	for i in segs:
		var t0 := float(i) / float(segs)
		var t1 := float(i + 1) / float(segs)
		var a0 := lerpf(start_ang, end_ang, t0)
		var a1 := lerpf(start_ang, end_ang, t1)
		var p00 := Vector3(sin(a0) * radius, 0.09 - half_h, cos(a0) * radius)
		var p10 := Vector3(sin(a1) * radius, 0.09 - half_h, cos(a1) * radius)
		var p01 := Vector3(sin(a0) * radius * 0.97, 0.09 + half_h, cos(a0) * radius * 0.97)
		var p11 := Vector3(sin(a1) * radius * 0.97, 0.09 + half_h, cos(a1) * radius * 0.97)
		st.set_uv(Vector2(t0, 0.0))
		st.add_vertex(p00)
		st.set_uv(Vector2(t1, 1.0))
		st.add_vertex(p11)
		st.set_uv(Vector2(t1, 0.0))
		st.add_vertex(p10)

		st.set_uv(Vector2(t0, 0.0))
		st.add_vertex(p00)
		st.set_uv(Vector2(t0, 1.0))
		st.add_vertex(p01)
		st.set_uv(Vector2(t1, 1.0))
		st.add_vertex(p11)
	st.generate_normals()
	return st.commit()


func _build_tactical_rifle_mesh() -> ArrayMesh:
	# Multi-layered sculpted tactical pulse carbine (receiver + fluted barrel shroud + optic + stock)
	var st := SurfaceTool.new()
	st.begin(Mesh.PRIMITIVE_TRIANGLES)

	var barrel := _build_lathe_mesh([
		Vector2(0.0, -0.22), Vector2(0.042, -0.20), Vector2(0.048, -0.02),
		Vector2(0.036, 0.14), Vector2(0.026, 0.34), Vector2(0.022, 0.52),
		Vector2(0.030, 0.55), Vector2(0.0, 0.56)
	], 24, 0.72, 1.22, 0.003, 6.0)
	st.append_from(barrel, 0, Transform3D(Basis(Vector3.RIGHT, PI * 0.5), Vector3(0.0, 0.04, 0.04)))

	var optic := _build_lathe_mesh([
		Vector2(0.0, -0.09), Vector2(0.024, -0.08), Vector2(0.026, 0.08), Vector2(0.0, 0.09)
	], 16)
	st.append_from(optic, 0, Transform3D(Basis(Vector3.RIGHT, PI * 0.5), Vector3(0.0, 0.105, 0.06)))

	var grip := _build_lathe_mesh([
		Vector2(0.0, -0.10), Vector2(0.022, -0.08), Vector2(0.026, 0.04), Vector2(0.0, 0.06)
	], 16, 0.75, 1.15)
	st.append_from(grip, 0, Transform3D(Basis(Vector3.RIGHT, 0.25), Vector3(0.0, -0.04, -0.04)))

	return st.commit()


# ---------------------------------------------------------------------------
# Procedural Seamless PBR Texture Generators (Albedo + Sobel Tangent Normals)
# ---------------------------------------------------------------------------

func _generate_carbon_kevlar_pbr(size: int) -> Dictionary:
	var alb_img := Image.create(size, size, false, Image.FORMAT_RGBA8)
	var heights := PackedFloat32Array()
	heights.resize(size * size)
	for y in size:
		var gy := float(y) / 8.0
		var r0 := int(floor(gy))
		var dy := absf((gy - float(r0)) - 0.5)
		var shift := 0.5 if (r0 & 1) == 1 else 0.0
		for x in size:
			var gx := float(x) / 8.0 + shift
			var dx := absf((gx - floor(gx)) - 0.5)
			var hex_d := maxf(dx * 1.1547 + dy * 0.57735, dy * 1.1547)
			var dome := clampf((0.50 - hex_d) / 0.14, 0.0, 1.0)
			var twill := 0.08 if ((x + y) & 3) < 2 else 0.0
			var h := dome * 0.78 + twill
			heights[y * size + x] = h
			var lum := 0.085 + h * 0.085
			alb_img.set_pixel(x, y, Color(lum * 0.94, lum * 0.98, lum * 1.08, 1.0))
	return {
		"albedo": ImageTexture.create_from_image(alb_img),
		"normal": _heights_to_normal_texture(heights, size, 2.2),
	}


func _generate_brushed_armor_pbr(size: int) -> Dictionary:
	var alb_img := Image.create(size, size, false, Image.FORMAT_RGBA8)
	var heights := PackedFloat32Array()
	heights.resize(size * size)
	for y in size:
		var panel_y := absf(float((y + 32) % 64) - 32.0)
		var seam_y := 1.0 if panel_y < 1.5 else 0.0
		for x in size:
			var panel_x := absf(float((x + 32) % 64) - 32.0)
			var seam_x := 1.0 if panel_x < 1.5 else 0.0
			var brush := sin(float(x) * 0.35 + sin(float(y) * 1.7) * 0.8) * 0.08
			var h := clampf(0.65 + brush - maxf(seam_x, seam_y) * 0.55, 0.0, 1.0)
			heights[y * size + x] = h
			var base := 0.12 + h * 0.10
			alb_img.set_pixel(x, y, Color(base * 0.92, base * 0.96, base * 1.05, 1.0))
	return {
		"albedo": ImageTexture.create_from_image(alb_img),
		"normal": _heights_to_normal_texture(heights, size, 1.8),
	}


func _generate_silk_cocoon_pbr(size: int) -> Dictionary:
	var alb_img := Image.create(size, size, false, Image.FORMAT_RGBA8)
	var heights := PackedFloat32Array()
	heights.resize(size * size)
	for y in size:
		var fy := float(y) / float(size)
		for x in size:
			var fx := float(x) / float(size)
			var strand_a := pow(0.5 + 0.5 * sin((fx * 12.0 + fy * 28.0) * TAU), 2.2)
			var strand_b := pow(0.5 + 0.5 * sin((fx * 9.0 - fy * 22.0) * TAU), 2.0)
			var strand_c := pow(0.5 + 0.5 * sin((fy * 38.0 + sin(fx * TAU * 4.0) * 1.8) * TAU), 1.8)
			var h := clampf(strand_a * 0.45 + strand_b * 0.35 + strand_c * 0.35, 0.0, 1.0)
			heights[y * size + x] = h
			var c := 0.82 + h * 0.18
			alb_img.set_pixel(x, y, Color(c * 0.97, c * 0.98, c, 1.0))
	return {
		"albedo": ImageTexture.create_from_image(alb_img),
		"normal": _heights_to_normal_texture(heights, size, 2.8),
	}


func _heights_to_normal_texture(heights: PackedFloat32Array, size: int, strength: float) -> ImageTexture:
	var nrm_img := Image.create(size, size, false, Image.FORMAT_RGBA8)
	var mask := size - 1
	for y in size:
		var ym := ((y - 1) & mask) * size
		var yc := y * size
		var yp := ((y + 1) & mask) * size
		for x in size:
			var xm := (x - 1) & mask
			var xp := (x + 1) & mask
			var tl := heights[ym + xm]
			var tm := heights[ym + x]
			var tr := heights[ym + xp]
			var ml := heights[yc + xm]
			var mr := heights[yc + xp]
			var bl := heights[yp + xm]
			var bm := heights[yp + x]
			var br := heights[yp + xp]
			var nx := (tl + 2.0 * ml + bl - (tr + 2.0 * mr + br)) * strength * 0.25
			var ny := (tl + 2.0 * tm + tr - (bl + 2.0 * bm + br)) * strength * 0.25
			var n := Vector3(nx, ny, 1.0).normalized()
			nrm_img.set_pixel(x, y, Color(n.x * 0.5 + 0.5, n.y * 0.5 + 0.5, n.z * 0.5 + 0.5, 1.0))
	return ImageTexture.create_from_image(nrm_img)


# ---------------------------------------------------------------------------
# Shared World Query Helpers
# ---------------------------------------------------------------------------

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


func _sample_ground_y(wx: float, wz: float) -> float:
	if _world != null:
		if _world.has_method("get_terrain_height"):
			return float(_world.call("get_terrain_height", wx, wz))
		if _world.has_method("get_ground_height"):
			return float(_world.call("get_ground_height", wx, wz))
	return 10.0
