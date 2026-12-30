shader_type spatial;
render_mode blend_mix, depth_draw_opaque, cull_back, diffuse_burley, specular_schlick_ggx;

// Super Hero New York v3.0.0 — AAA Hudson River, East River & NY Harbor Water Shader
// Vertex COLOR.r encodes shoreline proximity [0.0 = open harbor, 1.0 = seawall edge] for foam

uniform float night_factor : hint_range(0.0, 1.0) = 0.22;
uniform float wetness : hint_range(0.0, 1.0) = 0.0;
uniform vec3 sun_dir = vec3(0.45, 0.22, -0.86);
uniform vec3 sun_color = vec3(1.0, 0.76, 0.46);
uniform vec3 sky_horizon_color = vec3(0.92, 0.58, 0.36);
uniform vec3 sky_zenith_color = vec3(0.12, 0.26, 0.50);
uniform float wave_chop : hint_range(0.3, 2.5) = 1.0;

varying vec3 v_world_pos;
varying float v_shore_factor;

float hash12(vec2 p) {
	vec3 p3 = fract(vec3(p.xyx) * 0.1031);
	p3 += dot(p3, p3.yzx + 33.33);
	return fract((p3.x + p3.y) * p3.z);
}

float noise2d(vec2 p) {
	vec2 i = floor(p);
	vec2 f = fract(p);
	vec2 u = f * f * (3.0 - 2.0 * f);
	return mix(
		mix(hash12(i), hash12(i + vec2(1.0, 0.0)), u.x),
		mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), u.x),
		u.y
	);
}

float wave_height(vec2 xz, float t) {
	float w1 = sin(dot(xz, vec2(0.085, 0.052)) + t * 1.35) * 0.12;
	float w2 = sin(dot(xz, vec2(-0.064, 0.095)) + t * 1.65) * 0.09;
	float w3 = (noise2d(xz * 0.16 + vec2(t * 0.42, -t * 0.28)) - 0.5) * 0.14;
	return (w1 + w2 + w3) * wave_chop;
}

vec3 compute_wave_normal(vec2 xz, float t) {
	// 4-layer analytical multi-frequency harbor ripple & wind capillary normal
	float a1 = dot(xz, vec2(0.11, 0.06)) + t * 1.45;
	float a2 = dot(xz, vec2(-0.08, 0.13)) + t * 1.85;
	float a3 = dot(xz, vec2(0.31, -0.24)) + t * 2.50;
	float a4 = dot(xz, vec2(-0.47, -0.35)) + t * 3.10;

	vec2 grad = vec2(0.0);
	grad += vec2(0.11, 0.06) * cos(a1) * 0.42;
	grad += vec2(-0.08, 0.13) * cos(a2) * 0.34;
	grad += vec2(0.31, -0.24) * cos(a3) * 0.18;
	grad += vec2(-0.47, -0.35) * cos(a4) * 0.11;

	// Fine turbulent wind-driven capillary sparkle via finite difference on noise
	float eps = 0.35;
	vec2 p_fine = xz * 0.48 + vec2(t * 0.55, -t * 0.38);
	float n0 = noise2d(p_fine);
	float nx = noise2d(p_fine + vec2(eps, 0.0));
	float nz = noise2d(p_fine + vec2(0.0, eps));
	grad += vec2(nx - n0, nz - n0) * (0.55 + wetness * 0.45);

	grad *= wave_chop;
	return normalize(vec3(-grad.x, 1.0, -grad.y));
}

void vertex() {
	vec3 wp = (MODEL_MATRIX * vec4(VERTEX, 1.0)).xyz;
	v_shore_factor = COLOR.r;
	// Dampen vertex displacement right against seawalls so water never clips walkways
	float disp = wave_height(wp.xz, TIME) * (1.0 - v_shore_factor * 0.8);
	VERTEX.y += disp;
	wp.y += disp;
	v_world_pos = wp;
}

void fragment() {
	vec3 wn = compute_wave_normal(v_world_pos.xz, TIME);
	vec3 view_world = normalize((INV_VIEW_MATRIX * vec4(VIEW, 0.0)).xyz);

	// ---- Deep Hudson / Atlantic Harbor Volume Color ----
	vec3 deep_water = vec3(0.010, 0.036, 0.064);
	vec3 shallow_water = vec3(0.028, 0.095, 0.118);
	vec3 water_body = mix(deep_water, shallow_water, v_shore_factor * 0.72);
	water_body *= mix(1.0, 0.35, night_factor);

	// ---- Physically Motivated Schlick Fresnel Sky Reflection ----
	float ndotv = clamp(dot(wn, view_world), 0.0, 1.0);
	float fresnel = 0.02 + 0.98 * pow(1.0 - ndotv, 5.0);
	vec3 refl_dir = reflect(-view_world, wn);
	float refl_elev = clamp(refl_dir.y, 0.0, 1.0);
	vec3 sky_refl = mix(sky_horizon_color, sky_zenith_color, pow(refl_elev, 0.55));
	sky_refl *= mix(1.0, 0.28, night_factor);

	vec3 col = mix(water_body, sky_refl, clamp(fresnel * 0.92 + 0.06, 0.0, 0.95));

	// ---- Crisp Sun Specular Glitter Trail Across Ripples ----
	vec3 s_dir = normalize(sun_dir);
	vec3 half_v = normalize(s_dir + view_world);
	float spec_broad = pow(max(dot(wn, half_v), 0.0), 90.0) * 0.45;
	float spec_glint = pow(max(dot(wn, half_v), 0.0), 520.0) * 3.4;
	float day_mask = clamp(1.0 - night_factor * 1.1, 0.0, 1.0) * (1.0 - wetness * 0.65);
	vec3 emission = sun_color * (spec_broad + spec_glint) * day_mask;

	// ---- Nighttime Manhattan Skyline Warm/Cyan Shimmer Reflected on River ----
	if (night_factor > 0.1) {
		float shimmer = noise2d(vec2(v_world_pos.x * 0.015, v_world_pos.z * 0.015) + wn.xz * 2.4);
		float streak = pow(max(1.0 - ndotv, 0.0), 2.2) * (0.4 + 0.6 * smoothstep(0.45, 0.82, shimmer));
		vec3 city_refl = mix(vec3(1.0, 0.66, 0.28), vec3(0.32, 0.64, 1.0), noise2d(v_world_pos.xz * 0.008));
		emission += city_refl * streak * night_factor * (0.16 + 0.42 * v_shore_factor);
	}

	// ---- Shoreline Seawall Foam & Wind Whitecaps ----
	float foam_noise = noise2d(v_world_pos.xz * 0.42 + vec2(TIME * 0.35, -TIME * 0.22));
	float shore_wave = sin(v_shore_factor * 18.0 - TIME * 2.6) * 0.5 + 0.5;
	float shore_foam = smoothstep(0.62, 0.96, v_shore_factor + (foam_noise - 0.5) * 0.28) * (0.55 + 0.45 * shore_wave);
	float whitecap = smoothstep(0.84, 0.96, foam_noise * wave_chop * 0.85) * 0.35;
	float foam = clamp(shore_foam + whitecap, 0.0, 1.0);

	vec3 foam_col = mix(vec3(0.82, 0.88, 0.92), vec3(0.24, 0.28, 0.36), night_factor * 0.85);
	col = mix(col, foam_col, foam * 0.82);

	NORMAL = normalize((VIEW_MATRIX * vec4(wn, 0.0)).xyz);
	ALBEDO = col;
	ROUGHNESS = mix(0.06 + wetness * 0.05, 0.68, foam);
	METALLIC = mix(0.14, 0.0, foam);
	SPECULAR = mix(0.95, 0.35, foam);
	EMISSION = emission * (1.0 - foam * 0.85);
}
