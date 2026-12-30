class_name ManhattanSpatialFormat
extends RefCounted
## Compact binary decoder, WGS84 <-> Manhattan tangent-plane coordinate projection,
## and single source of truth for all 16 Manhattan Landmarks (Super Hero New York v3.0.0).
## Matches src/world/spatialFormat.ts and src/world/worldCoords.ts byte-for-byte.

const TILE_MAGIC := 0x5443594E # 'NYCT'
const SKYLINE_MAGIC := 0x5343594E # 'NYCS'
const TERRAIN_MAGIC := 0x4843594E # 'NYCH'
const COAST_MAGIC := 0x4343594E # 'NYCC'

# Exact 1:1 Manhattan tangent-plane origin = Empire State Building (34th St & 5th Ave)
const ORIGIN_LAT := 40.7484405
const ORIGIN_LON := -73.9856644
const METERS_PER_DEG_LAT := 111048.0
const METERS_PER_DEG_LON := 84333.394816 # 111319.49 * cos(deg_to_rad(40.7484405))
const TILE_SIZE := 512.0
const MANHATTAN_GRID_ANGLE_RAD := 0.5061454830783556 # deg_to_rad(29.0)

enum BuildingStyle {
	PRE_WAR_BRICK = 0,
	ART_DECO_LIMESTONE = 1,
	MID_CENTURY_CURTAIN = 2,
	MODERN_GLASS = 3,
	CIVIC_GRANITE = 4,
	TIMES_SQUARE_NEON = 5,
}

enum RoadClass {
	LOCAL = 0,
	AVENUE = 1,
	HIGHWAY = 2,
	BRIDGE = 3,
}

enum TrafficDir {
	TWO_WAY = 0,
	WITH_GEOM = 1,
	AGAINST_GEOM = 2,
	PEDESTRIAN = 3,
}

const FLAG_SETBACK := 1
const FLAG_WATER_TOWER := 2
const FLAG_SPIRE := 4
const FLAG_NEON := 8

static var _cached_landmarks: Array[Dictionary] = []


static func lat_lon_to_xz(lat: float, lon: float) -> Vector2:
	var x := (lon - ORIGIN_LON) * METERS_PER_DEG_LON
	var z := -(lat - ORIGIN_LAT) * METERS_PER_DEG_LAT
	return Vector2(x, z)


static func xz_to_lat_lon(x: float, z: float) -> Vector2:
	var lat := ORIGIN_LAT - z / METERS_PER_DEG_LAT
	var lon := ORIGIN_LON + x / METERS_PER_DEG_LON
	return Vector2(lat, lon)


static func world_to_tile(x: float, z: float) -> Vector2i:
	return Vector2i(int(floor(x / TILE_SIZE)), int(floor(z / TILE_SIZE)))


static func tile_key(tx: int, tz: int) -> String:
	return "%d_%d" % [tx, tz]


static func hash_int_to_float(seed_val: int) -> float:
	var x := (seed_val ^ 0x9E3779B9) & 0xFFFFFFFF
	x = (((x ^ (x >> 16)) * 0x45D9F3B) & 0xFFFFFFFF)
	x = (((x ^ (x >> 16)) * 0x45D9F3B) & 0xFFFFFFFF)
	x = (x ^ (x >> 16)) & 0xFFFFFFFF
	return float(x) / 4294967296.0


static func get_style_facade_color(style: int, seed_val: float) -> Color:
	var palette: Array[Color]
	match clampi(style, 0, 5):
		0:
			# Pre-War Brick & Brownstone
			palette = [
				Color(0.51, 0.32, 0.25),
				Color(0.58, 0.39, 0.29),
				Color(0.44, 0.33, 0.27),
				Color(0.65, 0.54, 0.43),
				Color(0.41, 0.36, 0.33),
				Color(0.54, 0.35, 0.28),
			]
		1:
			# Art Deco Indiana Limestone & Sandstone
			palette = [
				Color(0.73, 0.67, 0.58),
				Color(0.66, 0.59, 0.50),
				Color(0.76, 0.71, 0.64),
				Color(0.60, 0.56, 0.52),
				Color(0.68, 0.63, 0.56),
			]
		2:
			# Mid-Century Seagram Bronze & Gunmetal Curtain Wall
			palette = [
				Color(0.35, 0.32, 0.29),
				Color(0.32, 0.37, 0.42),
				Color(0.46, 0.51, 0.55),
				Color(0.38, 0.44, 0.49),
				Color(0.41, 0.43, 0.41),
			]
		3:
			# Modern Glass Supertall (Sky-Blue / Silver-Slate Glazing)
			palette = [
				Color(0.41, 0.54, 0.65),
				Color(0.48, 0.58, 0.66),
				Color(0.34, 0.47, 0.54),
				Color(0.52, 0.63, 0.73),
				Color(0.32, 0.42, 0.51),
			]
		4:
			# Civic Classical Granite
			palette = [
				Color(0.66, 0.64, 0.59),
				Color(0.71, 0.69, 0.65),
				Color(0.58, 0.56, 0.53),
				Color(0.64, 0.61, 0.56),
			]
		_:
			# Times Square Neon / Broadway Steel & Glass
			palette = [
				Color(0.30, 0.32, 0.37),
				Color(0.36, 0.39, 0.44),
				Color(0.26, 0.29, 0.35),
				Color(0.41, 0.44, 0.49),
			]

	var idx := clampi(int(floor(seed_val * float(palette.size()))), 0, palette.size() - 1)
	var base := palette[idx]
	var jitter := (fmod(seed_val * 17.31, 1.0) - 0.5) * 0.08
	var style_alpha := (float(clampi(style, 0, 5)) + 0.5) / 6.0
	return Color(
		clampf(base.r + jitter, 0.08, 0.96),
		clampf(base.g + jitter * 0.9, 0.08, 0.96),
		clampf(base.b + jitter * 0.8, 0.08, 0.96),
		style_alpha
	)


static func get_landmarks() -> Array[Dictionary]:
	if not _cached_landmarks.is_empty():
		return _cached_landmarks

	var raw: Array[Dictionary] = [
		{
			"id": "empire_state",
			"name": "Empire State Building",
			"district": "Midtown South",
			"lat": 40.7484405,
			"lon": -73.9856644,
			"height_m": 443.2,
			"exclude_radius_m": 64.0,
			"rotation_y": -MANHATTAN_GRID_ANGLE_RAD,
			"glb_path": "res://public/assets/landmarks/empire_state.glb",
			"spawn_offset": Vector3(28.0, 215.0, 42.0),
			"spawn_yaw": PI + 0.12,
		},
		{
			"id": "one_wtc",
			"name": "One World Trade Center",
			"district": "Financial District",
			"lat": 40.712742,
			"lon": -74.013382,
			"height_m": 541.3,
			"exclude_radius_m": 58.0,
			"rotation_y": -0.29,
			"glb_path": "res://public/assets/landmarks/one_wtc.glb",
			"spawn_offset": Vector3(36.0, 390.0, 38.0),
			"spawn_yaw": 0.95,
		},
		{
			"id": "chrysler_building",
			"name": "Chrysler Building",
			"district": "Midtown East",
			"lat": 40.75165,
			"lon": -73.97532,
			"height_m": 318.9,
			"exclude_radius_m": 44.0,
			"rotation_y": -MANHATTAN_GRID_ANGLE_RAD,
			"glb_path": "res://public/assets/landmarks/chrysler_building.glb",
			"spawn_offset": Vector3(-26.0, 262.0, 28.0),
			"spawn_yaw": 2.35,
		},
		{
			"id": "flatiron_building",
			"name": "Flatiron Building",
			"district": "Flatiron District",
			"lat": 40.7410605,
			"lon": -73.9896986,
			"height_m": 86.9,
			"exclude_radius_m": 38.0,
			"rotation_y": -MANHATTAN_GRID_ANGLE_RAD + PI,
			"glb_path": "res://public/assets/landmarks/flatiron_building.glb",
			"spawn_offset": Vector3(4.0, 92.0, -36.0),
			"spawn_yaw": 0.25,
		},
		{
			"id": "one_vanderbilt",
			"name": "One Vanderbilt",
			"district": "Midtown East",
			"lat": 40.75294,
			"lon": -73.97852,
			"height_m": 427.0,
			"exclude_radius_m": 46.0,
			"rotation_y": -MANHATTAN_GRID_ANGLE_RAD,
			"glb_path": "res://public/assets/landmarks/one_vanderbilt.glb",
			"spawn_offset": Vector3(0.0, 398.0, 14.0),
			"spawn_yaw": 2.5,
		},
		{
			"id": "times_square",
			"name": "Times Square",
			"district": "Theater District",
			"lat": 40.75645,
			"lon": -73.98643,
			"height_m": 120.0,
			"exclude_radius_m": 28.0,
			"rotation_y": -MANHATTAN_GRID_ANGLE_RAD + PI,
			"glb_path": "res://public/assets/landmarks/times_square_one.glb",
			"spawn_offset": Vector3(0.0, 96.0, -26.0),
			"spawn_yaw": 0.15,
		},
		{
			"id": "hudson_yards",
			"name": "30 Hudson Yards & Vessel",
			"district": "Hudson Yards",
			"lat": 40.75382,
			"lon": -74.00145,
			"height_m": 387.1,
			"exclude_radius_m": 58.0,
			"rotation_y": -MANHATTAN_GRID_ANGLE_RAD,
			"glb_path": "res://public/assets/landmarks/hudson_yards.glb",
			"spawn_offset": Vector3(56.0, 342.0, 22.0),
			"spawn_yaw": -1.1,
		},
		{
			"id": "rockefeller_center",
			"name": "30 Rockefeller Plaza",
			"district": "Midtown",
			"lat": 40.75913,
			"lon": -73.97959,
			"height_m": 259.1,
			"exclude_radius_m": 52.0,
			"rotation_y": -MANHATTAN_GRID_ANGLE_RAD,
			"glb_path": "res://public/assets/landmarks/rockefeller_30.glb",
			"spawn_offset": Vector3(0.0, 261.0, 10.0),
			"spawn_yaw": 3.1,
		},
		{
			"id": "wtc_oculus",
			"name": "WTC Oculus",
			"district": "Financial District",
			"lat": 40.71158,
			"lon": -74.01143,
			"height_m": 49.0,
			"exclude_radius_m": 48.0,
			"rotation_y": -0.35,
			"glb_path": "res://public/assets/landmarks/wtc_oculus.glb",
			"spawn_offset": Vector3(0.0, 50.5, 0.0),
			"spawn_yaw": 0.4,
		},
		{
			"id": "statue_of_liberty",
			"name": "Statue of Liberty",
			"district": "New York Harbor",
			"lat": 40.689249,
			"lon": -74.0445,
			"height_m": 93.0,
			"exclude_radius_m": 60.0,
			"rotation_y": -0.65,
			"glb_path": "res://public/assets/landmarks/statue_of_liberty.glb",
			"spawn_offset": Vector3(24.0, 98.0, 24.0),
			"spawn_yaw": 0.65,
		},
		{
			"id": "brooklyn_bridge",
			"name": "Brooklyn Bridge",
			"district": "Lower East Side",
			"lat": 40.706086,
			"lon": -73.996864,
			"height_m": 84.3,
			"exclude_radius_m": 36.0,
			"rotation_y": -0.807,
			"glb_path": "res://public/assets/landmarks/brooklyn_bridge.glb",
			"spawn_offset": Vector3(-96.0, 66.0, -90.0),
			"spawn_yaw": -0.807,
		},
		{
			"id": "manhattan_bridge",
			"name": "Manhattan Bridge",
			"district": "Chinatown / DUMBO",
			"lat": 40.707496,
			"lon": -73.990774,
			"height_m": 102.4,
			"exclude_radius_m": 36.0,
			"rotation_y": -1.168,
			"glb_path": "res://public/assets/landmarks/manhattan_bridge.glb",
			"spawn_offset": Vector3(-60.0, 104.0, -180.0),
			"spawn_yaw": -1.168,
		},
		{
			"id": "queensboro_bridge",
			"name": "Queensboro Bridge",
			"district": "Midtown East / 59th St",
			"lat": 40.75699,
			"lon": -73.9546,
			"height_m": 107.0,
			"exclude_radius_m": 20.0,
			"rotation_y": -0.49,
			"glb_path": "res://public/assets/landmarks/queensboro_bridge.glb",
			"spawn_offset": Vector3(-260.0, 108.0, -140.0),
			"spawn_yaw": -0.49,
		},
		{
			"id": "gw_bridge",
			"name": "George Washington Bridge",
			"district": "Washington Heights",
			"lat": 40.8517,
			"lon": -73.9542,
			"height_m": 184.0,
			"exclude_radius_m": 20.0,
			"rotation_y": -0.25,
			"glb_path": "res://public/assets/landmarks/gw_bridge.glb",
			"spawn_offset": Vector3(220.0, 186.0, 50.0),
			"spawn_yaw": 1.5,
		},
		{
			"id": "central_park_bow",
			"name": "Central Park — Bethesda & Bow Bridge",
			"district": "Central Park",
			"lat": 40.774,
			"lon": -73.9708,
			"height_m": 12.0,
			"exclude_radius_m": 32.0,
			"rotation_y": -MANHATTAN_GRID_ANGLE_RAD + PI,
			"glb_path": "res://public/assets/landmarks/central_park_bethesda.glb",
			"spawn_offset": Vector3(0.0, 26.0, 20.0),
			"spawn_yaw": 2.8,
		},
		{
			"id": "woolworth_building",
			"name": "Woolworth Building",
			"district": "Tribeca / Civic Center",
			"lat": 40.71244,
			"lon": -74.00831,
			"height_m": 241.4,
			"exclude_radius_m": 42.0,
			"rotation_y": -0.44 + PI * 0.5,
			"glb_path": "res://public/assets/landmarks/woolworth_building.glb",
			"spawn_offset": Vector3(0.0, 243.0, 12.0),
			"spawn_yaw": 0.3,
		},
	]

	for lm in raw:
		var xz := lat_lon_to_xz(float(lm["lat"]), float(lm["lon"]))
		lm["x"] = xz.x
		lm["z"] = xz.y
		_cached_landmarks.append(lm)
	return _cached_landmarks


static func get_spawn_points() -> Array[Dictionary]:
	var specs := [
		["midtown_avenue_dive", "5th Ave — Empire State Spire", "Midtown South", 40.7484405, -73.9856644, Vector3(28.0, 215.0, 42.0), PI + 0.12],
		["times_square_swing", "Times Square — Broadway Canyon", "Theater District", 40.7579, -73.9855, Vector3(0.0, 68.0, 0.0), PI - 0.12],
		["one_wtc_summit", "One World Trade Center Roof", "Financial District", 40.712742, -74.013382, Vector3(36.0, 390.0, 38.0), 0.95],
		["chrysler_gargoyle", "Chrysler Building Crown", "Midtown East", 40.75165, -73.97532, Vector3(-26.0, 262.0, 28.0), 2.35],
		["flatiron_rooftop", "Flatiron Building Prow", "Flatiron District", 40.7410605, -73.9896986, Vector3(4.0, 92.0, -36.0), 0.25],
		["central_park_south", "Central Park South — Billionaires' Row", "Central Park", 40.7668, -73.9755, Vector3(0.0, 115.0, 0.0), 0.25],
		["hudson_yards_edge", "30 Hudson Yards — The Edge", "Hudson Yards", 40.75382, -74.00145, Vector3(56.0, 342.0, 22.0), -1.1],
		["brooklyn_bridge_tower", "Brooklyn Bridge — Manhattan Tower", "East River", 40.7069, -73.998, Vector3(0.0, 66.0, 0.0), -0.807],
		["washington_heights", "George Washington Bridge Tower", "Washington Heights", 40.8515, -73.9442, Vector3(0.0, 175.0, 0.0), 2.85],
		["statue_of_liberty_torch", "Statue of Liberty — NY Harbor", "New York Harbor", 40.689249, -74.0445, Vector3(24.0, 98.0, 24.0), 0.65],
	]
	var out: Array[Dictionary] = []
	for s in specs:
		var xz := lat_lon_to_xz(float(s[3]), float(s[4]))
		var off: Vector3 = s[5]
		out.append({
			"id": str(s[0]),
			"label": str(s[1]),
			"district": str(s[2]),
			"pos": Vector3(xz.x + off.x, off.y, xz.y + off.z),
			"yaw": float(s[6]),
		})
	return out


static func load_manifest(path: String = "res://public/world/manifest.json") -> Dictionary:
	var f := FileAccess.open(path, FileAccess.READ)
	if f == null:
		push_error("ManhattanSpatialFormat: Failed to open manifest: %s" % path)
		return {}
	var txt := f.get_as_text()
	f.close()
	var parsed: Variant = JSON.parse_string(txt)
	if typeof(parsed) != TYPE_DICTIONARY:
		push_error("ManhattanSpatialFormat: Invalid manifest JSON at %s" % path)
		return {}
	return parsed as Dictionary


static func decode_tile_file(path: String) -> Dictionary:
	var bytes := FileAccess.get_file_as_bytes(path)
	if bytes.size() < 20:
		return {}
	return decode_tile_bytes(bytes)


static func decode_tile_bytes(bytes: PackedByteArray) -> Dictionary:
	if bytes.size() < 20:
		return {}
	var off := 0
	var magic := bytes.decode_u32(off)
	off += 4
	if magic != TILE_MAGIC:
		push_error("ManhattanSpatialFormat: Invalid tile magic 0x%X" % magic)
		return {}

	var _version := bytes.decode_u16(off)
	off += 2
	var tx := bytes.decode_s16(off)
	off += 2
	var tz := bytes.decode_s16(off)
	off += 2
	var b_count := bytes.decode_u16(off)
	off += 2
	var s_count := bytes.decode_u16(off)
	off += 2
	var p_count := bytes.decode_u16(off)
	off += 2
	var t_count := bytes.decode_u16(off)
	off += 2
	off += 2 # 2 bytes header padding to 20 bytes

	var base_x := float(tx) * TILE_SIZE
	var base_z := float(tz) * TILE_SIZE

	var buildings: Array[Dictionary] = []
	buildings.resize(b_count)
	for i in b_count:
		var bid := bytes.decode_u32(off)
		off += 4
		var ground_y := float(bytes.decode_s16(off)) * 0.1
		off += 2
		var height := float(bytes.decode_u16(off)) * 0.1
		off += 2
		var year := bytes.decode_u16(off)
		off += 2
		var style := bytes.decode_u8(off)
		off += 1
		var flags := bytes.decode_u8(off)
		off += 1
		var v_count := bytes.decode_u16(off)
		off += 2

		var ring := PackedVector2Array()
		ring.resize(v_count)
		var min_x := 1e20
		var max_x := -1e20
		var min_z := 1e20
		var max_z := -1e20
		var sum_x := 0.0
		var sum_z := 0.0
		for v in v_count:
			var wx := base_x + float(bytes.decode_s16(off)) * 0.1
			off += 2
			var wz := base_z + float(bytes.decode_s16(off)) * 0.1
			off += 2
			ring[v] = Vector2(wx, wz)
			sum_x += wx
			sum_z += wz
			if wx < min_x: min_x = wx
			if wx > max_x: max_x = wx
			if wz < min_z: min_z = wz
			if wz > max_z: max_z = wz

		var inv := (1.0 / float(v_count)) if v_count > 0 else 0.0
		buildings[i] = {
			"id": bid,
			"cx": sum_x * inv,
			"cz": sum_z * inv,
			"ground_y": ground_y,
			"height": height,
			"style": style,
			"year": year,
			"flags": flags,
			"ring": ring,
			"min_x": min_x,
			"max_x": max_x,
			"min_z": min_z,
			"max_z": max_z,
		}

	var streets: Array[Dictionary] = []
	streets.resize(s_count)
	for i in s_count:
		var width := float(bytes.decode_u8(off)) * 0.25
		off += 1
		var packed := bytes.decode_u8(off)
		off += 1
		var lanes := packed & 0x0F
		var road_class := (packed >> 4) & 0x03
		var traf_dir := (packed >> 6) & 0x03
		var v_count := bytes.decode_u16(off)
		off += 2
		var points := PackedVector2Array()
		points.resize(v_count)
		var min_x := 1e20
		var max_x := -1e20
		var min_z := 1e20
		var max_z := -1e20
		for v in v_count:
			var wx := base_x + float(bytes.decode_s16(off)) * 0.1
			off += 2
			var wz := base_z + float(bytes.decode_s16(off)) * 0.1
			off += 2
			points[v] = Vector2(wx, wz)
			if wx < min_x: min_x = wx
			if wx > max_x: max_x = wx
			if wz < min_z: min_z = wz
			if wz > max_z: max_z = wz
		streets[i] = {
			"width": width,
			"lanes": lanes,
			"road_class": road_class,
			"traf_dir": traf_dir,
			"points": points,
			"min_x": min_x,
			"max_x": max_x,
			"min_z": min_z,
			"max_z": max_z,
		}

	var parks: Array[Dictionary] = []
	parks.resize(p_count)
	for i in p_count:
		var kind := bytes.decode_u8(off)
		off += 2 # kind + 1 byte pad
		var v_count := bytes.decode_u16(off)
		off += 2
		var ring := PackedVector2Array()
		ring.resize(v_count)
		for v in v_count:
			var wx := base_x + float(bytes.decode_s16(off)) * 0.2
			off += 2
			var wz := base_z + float(bytes.decode_s16(off)) * 0.2
			off += 2
			ring[v] = Vector2(wx, wz)
		parks[i] = {
			"kind": kind,
			"ring": ring,
		}

	var trees: Array[Dictionary] = []
	trees.resize(t_count)
	for i in t_count:
		var wx := base_x + float(bytes.decode_s16(off)) * 0.1
		off += 2
		var wz := base_z + float(bytes.decode_s16(off)) * 0.1
		off += 2
		var species := bytes.decode_u8(off)
		off += 1
		var radius_m := float(bytes.decode_u8(off)) * 0.05
		off += 1
		trees[i] = {
			"x": wx,
			"z": wz,
			"species": species,
			"radius_m": radius_m,
		}

	return {
		"tx": tx,
		"tz": tz,
		"buildings": buildings,
		"streets": streets,
		"parks": parks,
		"trees": trees,
	}


static func decode_skyline_file(path: String = "res://public/world/skyline-lod.bin") -> Array[Dictionary]:
	var bytes := FileAccess.get_file_as_bytes(path)
	if bytes.size() < 8:
		push_error("ManhattanSpatialFormat: Failed to read skyline file: %s" % path)
		return []
	var off := 0
	var magic := bytes.decode_u32(off)
	off += 4
	if magic != SKYLINE_MAGIC:
		push_error("ManhattanSpatialFormat: Invalid skyline magic 0x%X" % magic)
		return []
	var count := bytes.decode_u32(off)
	off += 4

	var towers: Array[Dictionary] = []
	towers.resize(count)
	for i in count:
		var cx := bytes.decode_float(off)
		off += 4
		var cz := bytes.decode_float(off)
		off += 4
		var ground_y := float(bytes.decode_s16(off)) * 0.1
		off += 2
		var height := float(bytes.decode_u16(off)) * 0.1
		off += 2
		var half_w := float(bytes.decode_u16(off)) * 0.1
		off += 2
		var half_d := float(bytes.decode_u16(off)) * 0.1
		off += 2
		var angle := float(bytes.decode_s16(off)) * 0.0001
		off += 2
		var style := bytes.decode_u8(off)
		off += 2 # style + 1 byte pad
		towers[i] = {
			"cx": cx,
			"cz": cz,
			"ground_y": ground_y,
			"height": height,
			"half_w": half_w,
			"half_d": half_d,
			"angle": angle,
			"style": style,
		}
	return towers


static func decode_terrain_file(path: String = "res://public/world/terrain.bin") -> Dictionary:
	var bytes := FileAccess.get_file_as_bytes(path)
	if bytes.size() < 24:
		push_error("ManhattanSpatialFormat: Failed to read terrain file: %s" % path)
		return {}
	var off := 0
	var magic := bytes.decode_u32(off)
	off += 4
	if magic != TERRAIN_MAGIC:
		push_error("ManhattanSpatialFormat: Invalid terrain magic 0x%X" % magic)
		return {}
	var min_x := bytes.decode_float(off)
	off += 4
	var max_x := bytes.decode_float(off)
	off += 4
	var min_z := bytes.decode_float(off)
	off += 4
	var max_z := bytes.decode_float(off)
	off += 4
	var cols := bytes.decode_u16(off)
	off += 2
	var rows := bytes.decode_u16(off)
	off += 2

	var n := cols * rows
	var heights := PackedFloat32Array()
	heights.resize(n)
	for i in n:
		heights[i] = float(bytes.decode_s16(off)) * 0.05
		off += 2
	var land_mask := bytes.slice(off, off + n)

	return {
		"min_x": min_x,
		"max_x": max_x,
		"min_z": min_z,
		"max_z": max_z,
		"cols": cols,
		"rows": rows,
		"inv_span_x": float(cols - 1) / maxf(max_x - min_x, 1.0),
		"inv_span_z": float(rows - 1) / maxf(max_z - min_z, 1.0),
		"heights": heights,
		"land_mask": land_mask,
	}


static func sample_terrain_height(terrain_map: Dictionary, x: float, z: float) -> float:
	if terrain_map.is_empty():
		return 2.0
	var cols: int = terrain_map["cols"]
	var rows: int = terrain_map["rows"]
	var u: float = (x - float(terrain_map["min_x"])) * float(terrain_map["inv_span_x"])
	var v: float = (z - float(terrain_map["min_z"])) * float(terrain_map["inv_span_z"])
	if u < 0.0 or u >= float(cols - 1) or v < 0.0 or v >= float(rows - 1):
		return -4.0
	var c0 := int(floor(u))
	var r0 := int(floor(v))
	var fx := u - float(c0)
	var fz := v - float(r0)
	var idx := r0 * cols + c0
	var heights: PackedFloat32Array = terrain_map["heights"]
	var h00 := heights[idx]
	var h10 := heights[idx + 1]
	var h01 := heights[idx + cols]
	var h11 := heights[idx + cols + 1]
	var hx0 := h00 + (h10 - h00) * fx
	var hx1 := h01 + (h11 - h01) * fx
	return hx0 + (hx1 - hx0) * fz


static func sample_land_mask(terrain_map: Dictionary, x: float, z: float) -> float:
	if terrain_map.is_empty():
		return 0.0
	var cols: int = terrain_map["cols"]
	var rows: int = terrain_map["rows"]
	var u: float = (x - float(terrain_map["min_x"])) * float(terrain_map["inv_span_x"])
	var v: float = (z - float(terrain_map["min_z"])) * float(terrain_map["inv_span_z"])
	if u < 0.0 or u >= float(cols - 1) or v < 0.0 or v >= float(rows - 1):
		return 0.0
	var c := clampi(int(round(u)), 0, cols - 1)
	var r := clampi(int(round(v)), 0, rows - 1)
	var mask: PackedByteArray = terrain_map["land_mask"]
	return float(mask[r * cols + c]) / 255.0


static func decode_coast_file(path: String = "res://public/world/coast.bin") -> Array[Dictionary]:
	var bytes := FileAccess.get_file_as_bytes(path)
	if bytes.size() < 8:
		push_error("ManhattanSpatialFormat: Failed to read coast file: %s" % path)
		return []
	var off := 0
	var magic := bytes.decode_u32(off)
	off += 4
	if magic != COAST_MAGIC:
		push_error("ManhattanSpatialFormat: Invalid coast magic 0x%X" % magic)
		return []
	var count := bytes.decode_u16(off)
	off += 4 # count + 2 bytes pad

	var polys: Array[Dictionary] = []
	polys.resize(count)
	for i in count:
		var boro_code := bytes.decode_u8(off)
		off += 2 # boro_code + 1 byte pad
		var v_count := bytes.decode_u16(off)
		off += 2
		var ring := PackedVector2Array()
		ring.resize(v_count)
		for v in v_count:
			var wx := bytes.decode_float(off)
			off += 4
			var wz := bytes.decode_float(off)
			off += 4
			ring[v] = Vector2(wx, wz)
		polys[i] = {
			"boro_code": boro_code,
			"ring": ring,
		}
	return polys
