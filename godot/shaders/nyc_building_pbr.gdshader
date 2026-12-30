shader_type spatial;
render_mode blend_mix, depth_draw_opaque, cull_back, diffuse_burley, specular_schlick_ggx;

// Super Hero New York v3.0.0 — AAA Manhattan Architectural Facade & Roof PBR Shader
// Vertex data contract:
//   COLOR.rgb : Era-authentic facade base tint (or roof base tone)
//   COLOR.a   : Encoded architectural style (style_idx + 0.5) / 6.0  [0..5]
//   UV        : Metric facade coords (u = meters along wall, v = meters above ground)
//               or world roof coords (x * 0.1, z * 0.1) when NORMAL.y > 0.7
//   UV2.x     : Deterministic per-building seed [0..1]
//   UV2.y     : Total building height in meters (negative = skyline MultiMesh mode)

uniform float night_factor : hint_range(0.0, 1.0) = 0.22;
uniform float wetness : hint_range(0.0, 1.0) = 0.0;
uniform vec3 sun_dir = vec3(0.45, 0.24, -0.86);
uniform vec3 sky_tint = vec3(0.58, 0.74, 0.96);
uniform vec3 player_pos = vec3(0.0, 100.0, 0.0);
uniform float skyline_cull_radius : hint_range(0.0, 5000.0) = 0.0;
uniform bool is_skyline_lod = false;

varying vec3 v_world_pos;
varying vec3 v_world_normal;
varying vec2 v_arch_uv;
varying float v_seed;
varying float v_bldg_height;
varying float v_style_norm;
varying vec3 v_base_color;
varying float v_skyline_fade;

float hash12(vec2 p) {
	vec3 p3 = fract(vec3(p.xyx) * 0.1031);
	p3 += dot(p3, p3.yzx + 33.33);
	return fract((p3.x + p3.y) * p3.z);
}

vec2 hash22(vec2 p) {
	vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
	p3 += dot(p3, p3.yzx + 33.33);
	return fract((p3.xx + p3.yz) * p3.zy);
}

float value_noise(vec2 p) {
	vec2 i = floor(p);
	vec2 f = fract(p);
	vec2 u = f * f * (3.0 - 2.0 * f);
	float a = hash12(i);
	float b = hash12(i + vec2(1.0, 0.0));
	float c = hash12(i + vec2(0.0, 1.0));
	float d = hash12(i + vec2(1.0, 1.0));
	return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float fbm3(vec2 p) {
	float v = 0.0;
	float a = 0.5;
	for (int i = 0; i < 3; i++) {
		v += a * value_noise(p);
		p = p * 2.07 + vec2(17.3, 9.1);
		a *= 0.5;
	}
	return v;
}

void vertex() {
	vec4 wp = MODEL_MATRIX * vec4(VERTEX, 1.0);
	v_world_pos = wp.xyz;
	v_world_normal = normalize((MODEL_MATRIX * vec4(NORMAL, 0.0)).xyz);
	v_base_color = COLOR.rgb;
	v_style_norm = COLOR.a;
	v_skyline_fade = 1.0;

	if (is_skyline_lod) {
		// INSTANCE_CUSTOM: x = perimeter_width_m, y = tower_height_m, z = seed, w = style_norm
		float w_m = max(INSTANCE_CUSTOM.x, 8.0);
		float h_m = max(INSTANCE_CUSTOM.y, 12.0);
		v_seed = INSTANCE_CUSTOM.z;
		v_style_norm = INSTANCE_CUSTOM.w;
		v_bldg_height = h_m;
		v_arch_uv = vec2(UV.x * w_m, UV.y * h_m);

		// Smoothly collapse horizon LOD towers inside active detail-tile radius to prevent z-fighting
		if (skyline_cull_radius > 1.0) {
			vec3 inst_origin = (MODEL_MATRIX * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
			float d = length(inst_origin.xz - player_pos.xz);
			float fade = smoothstep(skyline_cull_radius - 130.0, skyline_cull_radius - 20.0, d);
			v_skyline_fade = fade;
			if (fade <= 0.001) {
				VERTEX = vec3(0.0, -500.0, 0.0);
			}
		}
	} else {
		v_arch_uv = UV;
		v_seed = UV2.x;
		v_bldg_height = max(UV2.y, 4.0);
	}
}

vec3 get_interior_color(float room_hash, int style) {
	if (style == 0) {
		// Residential warm tungsten / cozy amber apartments
		vec3 c0 = vec3(1.0, 0.76, 0.44);
		vec3 c1 = vec3(0.98, 0.65, 0.34);
		vec3 c2 = vec3(0.95, 0.88, 0.72);
		vec3 c3 = vec3(0.62, 0.78, 0.96); // TV screen tint
		if (room_hash < 0.45) return c0;
		if (room_hash < 0.75) return c1;
		if (room_hash < 0.92) return c2;
		return c3;
	} else if (style == 3 || style == 2) {
		// Corporate offices: crisp daylight fluorescent + warm executive suites
		vec3 c0 = vec3(0.94, 0.96, 1.0);
		vec3 c1 = vec3(1.0, 0.84, 0.58);
		vec3 c2 = vec3(0.76, 0.88, 1.0);
		if (room_hash < 0.48) return c0;
		if (room_hash < 0.80) return c1;
		return c2;
	} else {
		vec3 c0 = vec3(1.0, 0.82, 0.52);
		vec3 c1 = vec3(0.95, 0.91, 0.82);
		vec3 c2 = vec3(1.0, 0.72, 0.38);
		if (room_hash < 0.5) return c0;
		if (room_hash < 0.82) return c1;
		return c2;
	}
}

vec3 times_square_billboard(vec2 uv_m, float seed, float t) {
	// Tile vibrant Times Square LED ad screens across lower/mid Broadway facade
	vec2 panel_size = vec2(11.5, 8.2);
	vec2 panel_id = floor(uv_m / panel_size);
	vec2 local = fract(uv_m / panel_size);

	float h = hash12(panel_id + vec2(seed * 37.0, 11.3));
	float h2 = hash12(panel_id * 1.7 + vec2(4.1, seed * 19.0));

	// Dark metallic LED bezel frame between jumbo screens
	float bezel_x = step(0.035, local.x) * step(local.x, 0.965);
	float bezel_y = step(0.045, local.y) * step(local.y, 0.955);
	float inside_screen = bezel_x * bezel_y;

	// Vibrant cinematic NYC billboard palettes (cyan/magenta/crimson/gold/electric-blue)
	vec3 pal_a;
	vec3 pal_b;
	if (h < 0.2) {
		pal_a = vec3(0.06, 0.85, 1.0);
		pal_b = vec3(0.98, 0.16, 0.62);
	} else if (h < 0.4) {
		pal_a = vec3(1.0, 0.14, 0.18);
		pal_b = vec3(1.0, 0.88, 0.22);
	} else if (h < 0.6) {
		pal_a = vec3(0.18, 0.42, 1.0);
		pal_b = vec3(0.22, 1.0, 0.72);
	} else if (h < 0.8) {
		pal_a = vec3(1.0, 0.48, 0.06);
		pal_b = vec3(0.75, 0.14, 1.0);
	} else {
		pal_a = vec3(0.98, 0.95, 0.90);
		pal_b = vec3(0.95, 0.10, 0.30);
	}

	// Dynamic kinetic graphic patterns: sweeping waves, bold typography blocks, ticker bars
	float phase = t * (0.45 + h2 * 0.75) + h * 12.0;
	float diag = sin((local.x * 3.8 + local.y * 2.2) * PI + phase) * 0.5 + 0.5;
	float bands = smoothstep(0.35, 0.65, sin(local.y * 14.0 - phase * 1.4) * 0.5 + 0.5);
	vec3 col = mix(pal_a, pal_b, diag * 0.72 + bands * 0.28);

	// Bright bold graphic headline bar & animated ticker strip at bottom of billboard
	float headline = smoothstep(0.42, 0.46, local.y) * (1.0 - smoothstep(0.68, 0.72, local.y));
	float glyphs = step(0.36, hash12(vec2(floor(local.x * 16.0 + floor(phase * 0.5)), floor(local.y * 6.0) + panel_id.y)));
	col = mix(col, vec3(1.0, 0.99, 0.96), headline * glyphs * 0.58);

	float ticker = (1.0 - smoothstep(0.14, 0.17, local.y)) * step(0.05, local.y);
	float scroll_px = step(0.45, fract(local.x * 18.0 + t * (1.2 + h * 0.8)));
	col = mix(col, pal_b * 1.35 + vec3(0.25), ticker * (0.4 + 0.6 * scroll_px));

	// Subtle real LED diode micro-matrix scanline
	float scan = 0.86 + 0.14 * sin(uv_m.y * 28.0) * sin(uv_m.x * 28.0);
	return col * scan * inside_screen;
}

void fragment() {
	if (is_skyline_lod && v_skyline_fade < 0.05) {
		discard;
	}

	vec3 wn = normalize(v_world_normal);
	int style = clamp(int(floor(v_style_norm * 6.0)), 0, 5);
	bool is_roof = wn.y > 0.7;

	// Build stable orthonormal world tangent basis (zero dependency on vertex tangents)
	vec3 wt = is_roof
		? vec3(1.0, 0.0, 0.0)
		: normalize(cross(vec3(0.0, 1.0, 0.0), wn));
	vec3 wb = normalize(cross(wn, wt));

	vec3 albedo = v_base_color;
	float roughness = 0.78;
	float metallic = 0.06;
	float specular_val = 0.45;
	vec3 emission = vec3(0.0);
	float bump_u = 0.0;
	float bump_v = 0.0;

	if (is_roof) {
		// ---- ROOFTOP: Tar-and-gravel membrane, HVAC vents, concrete parapet coping & puddles ----
		vec2 ruv = v_world_pos.xz * 0.14;
		float grit = fbm3(ruv * 3.8);
		float macro = fbm3(ruv * 0.55 + vec2(v_seed * 13.0));
		vec2 seam = abs(fract(v_world_pos.xz * 0.125) - 0.5);
		float tar_seam = smoothstep(0.47, 0.5, max(seam.x, seam.y));

		vec3 gravel_col = mix(vec3(0.14, 0.145, 0.155), vec3(0.24, 0.24, 0.235), grit);
		gravel_col = mix(gravel_col, vec3(0.08, 0.085, 0.095), tar_seam * 0.65);
		gravel_col *= (0.82 + 0.32 * macro);

		// Subtle rooftop skylight / vent hatch grid hints
		vec2 hatch_uv = fract(v_world_pos.xz * 0.075 + vec2(v_seed * 5.0));
		float hatch = step(0.84, hatch_uv.x) * step(0.84, hatch_uv.y) * step(0.55, hash12(floor(v_world_pos.xz * 0.075)));
		gravel_col = mix(gravel_col, vec3(0.32, 0.34, 0.37), hatch * 0.7);

		albedo = gravel_col;
		roughness = mix(0.92, 0.62, hatch);
		metallic = mix(0.02, 0.42, hatch);
		specular_val = mix(0.18, 0.55, hatch);

		// Rain puddles pooling on flat Manhattan tar roofs
		if (wetness > 0.02) {
			float puddle = smoothstep(0.52 - wetness * 0.26, 0.66 - wetness * 0.22, macro);
			float damp = clamp(wetness * 0.75 + puddle * 0.5, 0.0, 1.0);
			albedo *= mix(1.0, 0.52, damp);
			roughness = mix(roughness, 0.06, puddle * wetness);
			metallic = mix(metallic, 0.22, puddle * wetness);
			specular_val = mix(specular_val, 0.95, puddle * wetness);
		}
		bump_u = (grit - 0.5) * 0.22;
		bump_v = (macro - 0.5) * 0.18;
	} else {
		// ---- ARCHITECTURAL FACADE ----
		float bay_w = 3.6;
		float floor_h = 3.7;
		float win_w_ratio = 0.62;
		float win_h_ratio = 0.58;
		float base_rough = 0.76;
		float base_metal = 0.08;
		float glass_reflect = 0.55;

		if (style == 0) {
			// Pre-War Brick / Brownstone
			bay_w = 3.35; floor_h = 3.45;
			win_w_ratio = 0.52; win_h_ratio = 0.56;
			base_rough = 0.86; base_metal = 0.04; glass_reflect = 0.35;
		} else if (style == 1) {
			// Art Deco Limestone
			bay_w = 2.65; floor_h = 3.65;
			win_w_ratio = 0.58; win_h_ratio = 0.62;
			base_rough = 0.74; base_metal = 0.12; glass_reflect = 0.45;
		} else if (style == 2) {
			// Mid-Century Bronze/Steel Curtain Wall
			bay_w = 3.85; floor_h = 3.85;
			win_w_ratio = 0.76; win_h_ratio = 0.68;
			base_rough = 0.34; base_metal = 0.58; glass_reflect = 0.78;
		} else if (style == 3) {
			// Modern Glass Supertall
			bay_w = 4.35; floor_h = 4.10;
			win_w_ratio = 0.86; win_h_ratio = 0.82;
			base_rough = 0.22; base_metal = 0.74; glass_reflect = 0.96;
		} else if (style == 4) {
			// Civic Granite
			bay_w = 4.20; floor_h = 4.75;
			win_w_ratio = 0.54; win_h_ratio = 0.64;
			base_rough = 0.78; base_metal = 0.06; glass_reflect = 0.40;
		} else {
			// Times Square Neon / Broadway
			bay_w = 4.05; floor_h = 3.95;
			win_w_ratio = 0.74; win_h_ratio = 0.70;
			base_rough = 0.38; base_metal = 0.52; glass_reflect = 0.75;
		}

		float u_m = v_arch_uv.x;
		float y_m = max(v_arch_uv.y, 0.0);

		// Ground-floor commercial podium vs upper tower floors
		bool is_podium = (y_m < 4.4) && (v_bldg_height > 9.0) && !is_skyline_lod;
		bool is_mech_floor = (v_bldg_height > 75.0) && (mod(y_m, 64.0) > 60.2) && (y_m > 18.0);
		bool is_parapet_band = (y_m > v_bldg_height - 1.35);

		float cur_bay = is_podium ? 4.2 : bay_w;
		float cur_flr = is_podium ? 4.4 : floor_h;

		vec2 cell_id = vec2(floor(u_m / cur_bay), floor(y_m / cur_flr));
		vec2 cell_uv = vec2(fract(u_m / cur_bay), fract(y_m / cur_flr));

		float w_half = (is_podium ? 0.80 : win_w_ratio) * 0.5;
		float h_lo = is_podium ? 0.08 : (1.0 - win_h_ratio) * 0.46;
		float h_hi = is_podium ? 0.88 : h_lo + win_h_ratio;

		float in_win_x = step(0.5 - w_half, cell_uv.x) * step(cell_uv.x, 0.5 + w_half);
		float in_win_y = step(h_lo, cell_uv.y) * step(cell_uv.y, h_hi);
		float is_window = in_win_x * in_win_y * (is_parapet_band ? 0.0 : 1.0) * (is_mech_floor ? 0.0 : 1.0);

		// Subtle horizontal sash bar & vertical mullion inside window opening
		vec2 win_uv = clamp((cell_uv - vec2(0.5 - w_half, h_lo)) / vec2(max(w_half * 2.0, 0.01), max(h_hi - h_lo, 0.01)), 0.0, 1.0);
		float mullion_v = (style == 0 || style == 1 || style == 4)
			? (1.0 - smoothstep(0.02, 0.045, abs(win_uv.x - 0.5)))
			: (1.0 - smoothstep(0.015, 0.032, abs(win_uv.x - 0.5))) * 0.55;
		float mullion_h = (style == 0 || style == 4)
			? (1.0 - smoothstep(0.025, 0.055, abs(win_uv.y - 0.52)))
			: 0.0;
		float frame_edge = max(
			1.0 - smoothstep(0.02, 0.055, min(win_uv.x, 1.0 - win_uv.x)),
			1.0 - smoothstep(0.02, 0.055, min(win_uv.y, 1.0 - win_uv.y))
		);
		float mullion_mask = clamp(max(max(mullion_v, mullion_h), frame_edge * 0.85), 0.0, 1.0);
		float glass_mask = is_window * (1.0 - mullion_mask);

		// ---- Facade Masonry / Cladding Surface ----
		vec3 cladding = v_base_color;
		float macro_weather = fbm3(vec2(u_m * 0.09, y_m * 0.09) + vec2(v_seed * 23.0));
		cladding *= (0.86 + 0.24 * macro_weather);

		if (style == 0) {
			// Running-bond brick mortar lines + stone window sills/lintels
			float row = floor(y_m * 11.0);
			float brick_x = fract(u_m * 4.2 + mod(row, 2.0) * 0.5);
			float brick_y = fract(y_m * 11.0);
			float mortar = 1.0 - smoothstep(0.05, 0.11, min(brick_x, brick_y));
			float brick_var = hash12(vec2(floor(u_m * 4.2 + mod(row, 2.0) * 0.5), row));
			cladding *= (0.88 + 0.24 * brick_var);
			cladding = mix(cladding, vec3(0.46, 0.43, 0.40), mortar * 0.45);
			// Stone lintel & sill above/below window
			float sill = in_win_x * (1.0 - smoothstep(0.0, 0.055, abs(cell_uv.y - h_lo + 0.025)));
			float lintel = in_win_x * (1.0 - smoothstep(0.0, 0.065, abs(cell_uv.y - h_hi - 0.03)));
			cladding = mix(cladding, vec3(0.68, 0.63, 0.56), clamp(sill + lintel, 0.0, 1.0) * 0.72);
			bump_u = (brick_var - 0.5) * 0.3;
			bump_v = mortar * 0.35;
		} else if (style == 1) {
			// Art Deco vertical fluted limestone pilasters & bronze spandrel panels
			float flute = sin(cell_uv.x * PI * 6.0) * 0.5 + 0.5;
			float pier = (1.0 - in_win_x);
			cladding *= mix(1.0, 0.92 + 0.14 * flute, pier);
			float spandrel = in_win_x * (1.0 - in_win_y);
			cladding = mix(cladding, vec3(0.24, 0.21, 0.18), spandrel * 0.78);
			bump_u = pier * (flute - 0.5) * 0.4;
			bump_v = spandrel * 0.2;
		} else if (style == 2 || style == 3) {
			// Sleek vertical curtain wall mullions + tinted metallic spandrel glass
			float panel_seam = 1.0 - smoothstep(0.015, 0.035, abs(cell_uv.x - 0.5));
			cladding = mix(cladding * 0.65, cladding * 1.15, in_win_x);
			cladding *= (1.0 - panel_seam * 0.2);
			bump_u = (1.0 - in_win_x) * 0.35;
		} else if (style == 4) {
			// Ashlar granite rustication joints
			float g_row = floor(y_m * 1.6);
			float g_seam_x = 1.0 - smoothstep(0.018, 0.04, fract(u_m * 0.8 + mod(g_row, 2.0) * 0.5));
			float g_seam_y = 1.0 - smoothstep(0.02, 0.045, fract(y_m * 1.6));
			float ashlar = clamp(g_seam_x + g_seam_y, 0.0, 1.0);
			cladding *= (1.0 - ashlar * 0.22);
			bump_v = ashlar * 0.38;
		}

		// Mechanical louver floor dark horizontal metal slats
		if (is_mech_floor) {
			float louver = 0.5 + 0.5 * sin(y_m * 26.0);
			cladding = mix(vec3(0.11, 0.13, 0.15), vec3(0.24, 0.27, 0.31), louver);
			base_rough = 0.45;
			base_metal = 0.65;
		}

		// Ground-floor storefront podium frame (dark cast iron / granite base)
		if (is_podium) {
			cladding *= 0.68;
		}

		// Rooftop cornice band highlight
		if (is_parapet_band) {
			cladding = mix(cladding, cladding * 1.18 + vec3(0.06), 0.65);
		}

		// Street-canyon lower ambient occlusion gradient
		float canyon_ao = mix(0.66, 1.0, smoothstep(0.0, 16.0, y_m));
		cladding *= canyon_ao;

		// ---- Window Glass + Interior Parallax Depth Simulation ----
		vec3 view_world = normalize((INV_VIEW_MATRIX * vec4(VIEW, 0.0)).xyz);
		vec2 room_seed = cell_id + vec2(floor(v_seed * 256.0) * 13.0, float(style) * 7.0);
		vec2 rh = hash22(room_seed);

		// Compute subtle view-dependent interior parallax offset (ceiling / back wall depth)
		float v_dot_t = dot(view_world, wt);
		float v_dot_b = dot(view_world, wb);
		float v_dot_n = max(dot(view_world, wn), 0.22);
		vec2 parallax_uv = win_uv - vec2(v_dot_t, v_dot_b) * (0.28 / v_dot_n);

		// Simulated recessed room box: bright ceiling strip, darker floor, soft blinds
		float back_wall_grad = clamp(0.45 + parallax_uv.y * 0.55, 0.2, 1.0);
		float ceiling_strip = smoothstep(0.72, 0.94, parallax_uv.y);
		float blind_cutoff = 0.32 + rh.y * 0.58;
		float has_blind = step(0.55, rh.x) * step(blind_cutoff, win_uv.y);
		float blind_slats = 0.72 + 0.28 * sin(win_uv.y * 42.0);

		vec3 interior_tint = get_interior_color(rh.y, style);
		vec3 interior_lit = interior_tint * (0.65 * back_wall_grad + 0.65 * ceiling_strip);
		interior_lit = mix(interior_lit, interior_tint * 0.38 * blind_slats, has_blind * 0.72);

		// Determine if this room is illuminated (smooth transition from dusk -> midnight + lit retail podium)
		float lit_prob = is_podium
			? mix(0.25, 0.88, clamp(night_factor * 1.4, 0.0, 1.0))
			: mix(0.06, (style == 2 || style == 3) ? 0.58 : 0.44, smoothstep(0.12, 0.88, night_factor));
		float room_on = step(1.0 - lit_prob, rh.x);

		// Fresnel reflection of Manhattan sky & golden sun glint on curtain wall glazing
		float ndotv = clamp(dot(wn, view_world), 0.0, 1.0);
		float fresnel = pow(1.0 - ndotv, 4.0);
		vec3 reflect_dir = reflect(-view_world, wn);
		float sky_grad = clamp(reflect_dir.y * 0.5 + 0.5, 0.0, 1.0);
		vec3 refl_sky = mix(sky_tint * 0.55 + vec3(0.16, 0.14, 0.12) * (1.0 - night_factor), sky_tint, sky_grad);
		refl_sky *= mix(1.0, 0.22, night_factor);
		float sun_glint = pow(max(dot(reflect_dir, normalize(sun_dir)), 0.0), 48.0) * (1.0 - night_factor) * (1.0 - wetness * 0.5);

		vec3 dark_glass = mix(vec3(0.035, 0.055, 0.085), v_base_color * 0.26, 0.35);
		vec3 glass_albedo = mix(dark_glass, refl_sky, (0.28 + 0.62 * fresnel) * glass_reflect);
		glass_albedo += vec3(1.0, 0.84, 0.58) * sun_glint * 0.55 * glass_reflect;

		// Blend masonry cladding, dark metallic mullions, and reflective glass
		vec3 mullion_col = mix(vec3(0.09, 0.10, 0.12), cladding * 0.45, 0.35);
		albedo = mix(cladding, mullion_col, is_window * mullion_mask);
		albedo = mix(albedo, glass_albedo, glass_mask);

		roughness = mix(base_rough, 0.32, is_window * mullion_mask);
		roughness = mix(roughness, mix(0.14, 0.06, glass_reflect), glass_mask);
		metallic = mix(base_metal, 0.65, is_window * mullion_mask);
		metallic = mix(metallic, mix(0.28, 0.78, glass_reflect), glass_mask);
		specular_val = mix(0.42, 0.92, glass_mask);

		// Interior window emission (bright warm/cool city glow at dusk & midnight!)
		float emissive_gain = is_podium
			? mix(0.35, 2.2, night_factor)
			: mix(0.10, 2.05, smoothstep(0.08, 0.82, night_factor));
		emission = interior_lit * room_on * glass_mask * emissive_gain;

		// Art Deco architectural crown floodlight wash on tall buildings at night
		if ((style == 1 || style == 4) && v_bldg_height > 55.0 && y_m > v_bldg_height - 14.0) {
			float crown_glow = smoothstep(v_bldg_height - 14.0, v_bldg_height - 1.0, y_m);
			emission += vec3(1.0, 0.82, 0.52) * crown_glow * (1.0 - glass_mask) * night_factor * 0.65;
		}

		// ---- Times Square Glowing LED Jumbo Billboards (Style 5) ----
		if (style == 5 && !is_skyline_lod && y_m > 4.2 && y_m < min(v_bldg_height * 0.78, 62.0)) {
			vec3 led_col = times_square_billboard(vec2(u_m, y_m), v_seed, TIME);
			float led_mask = step(0.02, dot(led_col, vec3(1.0)));
			float led_boost = mix(0.85, 3.1, night_factor);
			albedo = mix(albedo, led_col * 0.35, led_mask);
			roughness = mix(roughness, 0.14, led_mask);
			emission = mix(emission, led_col * led_boost, led_mask);
		}

		// ---- Wet Weather Response (rain-slick facades & rain streaks) ----
		if (wetness > 0.02) {
			float rain_streak = fbm3(vec2(u_m * 1.4, y_m * 0.18 + TIME * 0.45));
			float wet_fac = wetness * (0.65 + 0.35 * rain_streak);
			albedo *= mix(1.0, 0.68, wet_fac * (1.0 - glass_mask));
			roughness = mix(roughness, 0.12, wet_fac * 0.78);
			specular_val = mix(specular_val, 0.88, wet_fac * 0.7);
		}

		// Subtle recessed window depth bump on edges
		bump_u += (frame_edge * (win_uv.x - 0.5)) * is_window * 0.65;
		bump_v += (frame_edge * (win_uv.y - 0.5)) * is_window * 0.65;
	}

	// Perturb view-space normal analytically without requiring vertex tangents
	vec3 perturbed_world_n = normalize(wn + wt * (bump_u * 0.35) + wb * (bump_v * 0.35));
	NORMAL = normalize((VIEW_MATRIX * vec4(perturbed_world_n, 0.0)).xyz);

	ALBEDO = albedo;
	ROUGHNESS = clamp(roughness, 0.04, 0.96);
	METALLIC = clamp(metallic, 0.0, 0.95);
	SPECULAR = clamp(specular_val, 0.0, 1.0);
	EMISSION = emission;
}
