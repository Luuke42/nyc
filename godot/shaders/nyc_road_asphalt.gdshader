shader_type spatial;
render_mode blend_mix, depth_draw_opaque, cull_back, diffuse_burley, specular_schlick_ggx;

// Super Hero New York v3.0.0 — AAA Manhattan Asphalt, Lane Markings, Sidewalk & Rain Puddle Shader
// Vertex data contract:
//   COLOR.r : Surface type (< 0.45 = Asphalt roadway, >= 0.45 = Concrete sidewalk & granite curb)
//   COLOR.g : Road class (0.0 = Local, 0.33 = Avenue, 0.66 = Highway, 1.0 = Pedestrian/Plaza)
//   COLOR.b : Edge AO / Traffic direction factor (0.0 at curb gutter -> 1.0 at road center)
//   UV.x    : Normalized cross-road coordinate [0..1] for roads (0.5 = centerline), world meters for sidewalk
//   UV.y    : Meters along road length

uniform float wetness : hint_range(0.0, 1.0) = 0.0;
uniform float night_factor : hint_range(0.0, 1.0) = 0.22;
uniform vec3 sun_dir = vec3(0.45, 0.24, -0.86);
uniform vec3 sky_tint = vec3(0.55, 0.72, 0.95);

varying vec3 v_world_pos;
varying vec3 v_world_normal;
varying vec2 v_road_uv;
varying vec4 v_vcol;

float hash12(vec2 p) {
	vec3 p3 = fract(vec3(p.xyx) * 0.1031);
	p3 += dot(p3, p3.yzx + 33.33);
	return fract((p3.x + p3.y) * p3.z);
}

float value_noise(vec2 p) {
	vec2 i = floor(p);
	vec2 f = fract(p);
	vec2 u = f * f * (3.0 - 2.0 * f);
	return mix(
		mix(hash12(i), hash12(i + vec2(1.0, 0.0)), u.x),
		mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), u.x),
		u.y
	);
}

float fbm3(vec2 p) {
	float v = 0.0;
	float a = 0.5;
	for (int i = 0; i < 3; i++) {
		v += a * value_noise(p);
		p = p * 2.03 + vec2(13.7, 5.9);
		a *= 0.5;
	}
	return v;
}

// Animated expanding raindrop ripple circles inside wet asphalt puddles
vec2 rain_ripples(vec2 wp, float t) {
	vec2 cell = floor(wp * 2.4);
	vec2 local = fract(wp * 2.4) - 0.5;
	float h = hash12(cell);
	float phase = fract(t * 1.45 + h * 7.13);
	vec2 center = (vec2(hash12(cell + 1.3), hash12(cell + 5.7)) - 0.5) * 0.45;
	vec2 d = local - center;
	float dist = length(d);
	float ring = sin((dist - phase * 0.45) * 42.0) * exp(-dist * 7.5) * (1.0 - phase) * step(dist, phase * 0.48);
	return normalize(d + vec2(0.0001)) * ring;
}

void vertex() {
	v_world_pos = (MODEL_MATRIX * vec4(VERTEX, 1.0)).xyz;
	v_world_normal = normalize((MODEL_MATRIX * vec4(NORMAL, 0.0)).xyz);
	v_road_uv = UV;
	v_vcol = COLOR;
}

void fragment() {
	vec3 wn = normalize(v_world_normal);
	bool is_sidewalk = v_vcol.r > 0.45;

	float fine_grain = value_noise(v_world_pos.xz * 7.5);
	float med_noise = fbm3(v_world_pos.xz * 0.65);
	float macro_wear = fbm3(v_world_pos.xz * 0.11);

	vec3 albedo;
	float roughness;
	float metallic = 0.04;
	float specular_val = 0.45;
	vec3 emission = vec3(0.0);
	vec2 normal_perturb = vec2((fine_grain - 0.5) * 0.14, (med_noise - 0.5) * 0.12);

	if (is_sidewalk) {
		// ---- NYC Brushed Concrete Sidewalk & Granite Curb ----
		vec2 slab_uv = v_world_pos.xz / 1.55;
		vec2 slab_f = fract(slab_uv);
		vec2 slab_id = floor(slab_uv);
		float joint = 1.0 - smoothstep(0.015, 0.042, min(min(slab_f.x, 1.0 - slab_f.x), min(slab_f.y, 1.0 - slab_f.y)));
		float slab_var = hash12(slab_id);

		// Granite curb stone strip along edge facing roadway
		float curb_strip = 1.0 - smoothstep(0.0, 0.14, v_road_uv.x);
		vec3 concrete_col = mix(vec3(0.41, 0.41, 0.40), vec3(0.50, 0.49, 0.47), slab_var * 0.55 + fine_grain * 0.45);
		concrete_col *= (0.86 + 0.24 * macro_wear);
		concrete_col = mix(concrete_col, vec3(0.22, 0.22, 0.21), joint * 0.65);
		concrete_col = mix(concrete_col, vec3(0.55, 0.54, 0.51) * (0.9 + 0.2 * fine_grain), curb_strip * 0.7);

		albedo = concrete_col;
		roughness = mix(0.84, 0.68, curb_strip);
		normal_perturb += vec2(joint * 0.22, curb_strip * 0.18);
	} else {
		// ---- NYC Mineral Aggregate Asphalt & Crisp Lane Markings ----
		float u = clamp(v_road_uv.x, 0.0, 1.0);
		float v_m = v_road_uv.y;
		float road_class = v_vcol.g;

		// Subtle dual tire-wear tracks along traffic lanes
		float track_l = exp(-pow((u - 0.30) * 11.0, 2.0));
		float track_r = exp(-pow((u - 0.70) * 11.0, 2.0));
		float tire_wear = clamp(track_l + track_r, 0.0, 1.0);

		vec3 asphalt = mix(vec3(0.095, 0.10, 0.108), vec3(0.165, 0.17, 0.18), fine_grain * 0.55 + med_noise * 0.45);
		asphalt *= (0.82 + 0.32 * macro_wear);
		asphalt = mix(asphalt, asphalt * 0.76, tire_wear * 0.48);

		// Gutter darkening near sidewalk curbs
		float gutter_ao = smoothstep(0.0, 0.09, min(u, 1.0 - u));
		asphalt *= mix(0.58, 1.0, gutter_ao);

		// Painted Manhattan road markings (slightly weathered by asphalt texture)
		float paint_wear = smoothstep(0.22, 0.58, med_noise * 0.65 + fine_grain * 0.35);
		vec3 yellow_paint = vec3(0.92, 0.70, 0.12);
		vec3 white_paint = vec3(0.88, 0.89, 0.90);

		float yellow_mask = 0.0;
		float white_mask = 0.0;

		if (road_class < 0.85) {
			// Double solid yellow centerline on Avenues & Highways; single dashed/solid on local two-way
			if (road_class >= 0.25) {
				float c1 = 1.0 - smoothstep(0.008, 0.015, abs(u - 0.486));
				float c2 = 1.0 - smoothstep(0.008, 0.015, abs(u - 0.514));
				yellow_mask = max(c1, c2);

				// Dashed white multi-lane dividers at 0.25 and 0.75
				float dash = step(0.58, fract(v_m * 0.125));
				float l1 = 1.0 - smoothstep(0.007, 0.013, abs(u - 0.25));
				float l2 = 1.0 - smoothstep(0.007, 0.013, abs(u - 0.75));
				white_mask = max(l1, l2) * dash;

				// Crisp solid shoulder lines on highways
				if (road_class >= 0.55) {
					float sh_l = 1.0 - smoothstep(0.008, 0.015, abs(u - 0.06));
					float sh_r = 1.0 - smoothstep(0.008, 0.015, abs(u - 0.94));
					white_mask = max(white_mask, max(sh_l, sh_r));
				}
			} else {
				// Local Manhattan cross-street: dashed centerline + curb lane lines
				float dash = step(0.55, fract(v_m * 0.14));
				float center_line = 1.0 - smoothstep(0.010, 0.018, abs(u - 0.50));
				yellow_mask = center_line * dash * 0.85;
				float edge_l = 1.0 - smoothstep(0.008, 0.016, abs(u - 0.08));
				float edge_r = 1.0 - smoothstep(0.008, 0.016, abs(u - 0.92));
				white_mask = max(edge_l, edge_r) * 0.75;
			}
		}

		float y_apply = yellow_mask * (0.68 + 0.32 * paint_wear);
		float w_apply = white_mask * (0.65 + 0.35 * paint_wear);

		albedo = mix(asphalt, yellow_paint, y_apply);
		albedo = mix(albedo, white_paint, w_apply);

		roughness = mix(0.82, 0.64, tire_wear * 0.6);
		roughness = mix(roughness, 0.52, max(y_apply, w_apply));
	}

	// ---- Wet Weather Puddles, Ripples & City Neon Sheen ----
	if (wetness > 0.02) {
		float puddle_field = fbm3(v_world_pos.xz * 0.085 + vec2(3.1, 7.4));
		float gutter_bias = is_sidewalk ? 0.0 : (1.0 - smoothstep(0.0, 0.18, min(v_road_uv.x, 1.0 - v_road_uv.x))) * 0.18;
		float puddle = smoothstep(0.54 - wetness * 0.25, 0.68 - wetness * 0.22, puddle_field + gutter_bias);
		float damp = clamp(wetness * 0.82 + puddle * 0.4, 0.0, 1.0);

		albedo *= mix(1.0, 0.44, damp);
		roughness = mix(roughness, 0.24, wetness * 0.72);
		roughness = mix(roughness, 0.04, puddle * wetness);
		metallic = mix(metallic, 0.24, puddle * wetness);
		specular_val = mix(0.45, 0.98, puddle * wetness);

		// Animated raindrop ripple rings on wet puddles
		if (puddle * wetness > 0.15) {
			vec2 rip = rain_ripples(v_world_pos.xz, TIME);
			normal_perturb = mix(normal_perturb, rip * 0.35, puddle * wetness);
		}

		// Subtle warm/cyan Manhattan streetlamp & neon reflection shimmer in wet puddles at night
		if (night_factor > 0.1) {
			vec3 view_w = normalize((INV_VIEW_MATRIX * vec4(VIEW, 0.0)).xyz);
			float fres = pow(1.0 - clamp(dot(wn, view_w), 0.0, 1.0), 3.0);
			float city_patch = fbm3(v_world_pos.xz * 0.035);
			vec3 neon_bounce = mix(vec3(1.0, 0.66, 0.28), vec3(0.28, 0.68, 1.0), smoothstep(0.42, 0.68, city_patch));
			emission += neon_bounce * puddle * wetness * night_factor * (0.08 + 0.34 * fres);
		}
	}

	vec3 perturbed_w = normalize(vec3(normal_perturb.x, 1.0, normal_perturb.y));
	NORMAL = normalize((VIEW_MATRIX * vec4(perturbed_w, 0.0)).xyz);

	ALBEDO = albedo;
	ROUGHNESS = clamp(roughness, 0.04, 0.95);
	METALLIC = clamp(metallic, 0.0, 0.45);
	SPECULAR = clamp(specular_val, 0.0, 1.0);
	EMISSION = emission;
}
