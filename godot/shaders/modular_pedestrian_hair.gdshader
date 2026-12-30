shader_type spatial;
render_mode cull_disabled, depth_draw_opaque, diffuse_burley, specular_schlick_ggx;

// Photorealistic Modular NYC Crowd Swappable Hair Shader
// - Double-sided alpha-scissored hair cards (ALPHA_SCISSOR_THRESHOLD = 0.40) for crisp strands
//   with zero transparent depth-sorting artifacts on Forward+ PC and Quest 3S Mobile Vulkan.
// - Lockstep head-crown synchronization matching modular_pedestrian.gdshader (`y_ref = 1.61m`).
// - COLOR (from MultiMesh set_instance_color): rgb = linear natural hair dye, a = blend strength (0..1).
// - INSTANCE_CUSTOM: x = walk phase (rad), y = stride amplitude (0..1), zw = unused on hair.

uniform sampler2D albedo_tex : source_color, filter_linear_mipmap_anisotropic, repeat_enable;
uniform vec3 base_tint : source_color = vec3(1.0, 1.0, 1.0);
uniform float roughness_val : hint_range(0.0, 1.0) = 0.56;
uniform float metallic_val : hint_range(0.0, 1.0) = 0.04;
uniform int part_role = 4;
uniform float rain_hunch : hint_range(0.0, 1.0) = 0.0;

varying vec3 v_zone_mask;
varying vec4 v_inst_tint;

void vertex() {
	v_inst_tint = COLOR;
	v_zone_mask = vec3(UV2.x, 0.0, max(UV2.y, 0.95));

	float phase = INSTANCE_CUSTOM.x;
	float stride = clamp(INSTANCE_CUSTOM.y, 0.0, 1.25);
	float s_phase = sin(phase);
	float c_phase = cos(phase);

	vec3 pos = VERTEX;
	vec3 nrm = NORMAL;
	float orig_y = pos.y;

	// Locked identically to head crown (y_ref = 1.61m = 0.92 * 1.75m) so hair never drifts off scalp
	const float CANONICAL_H = 1.75;
	const float HEAD_LOCK_Y = 1.61;
	float y_norm = clamp(HEAD_LOCK_Y / CANONICAL_H, 0.0, 1.0);
	float torso_ramp = smoothstep(0.47, 0.78, y_norm);
	float head_ease = 1.0 - smoothstep(0.84, 0.94, y_norm) * 0.62;
	float twist_w = torso_ramp * head_ease * 0.85;

	if (twist_w > 0.005) {
		float twist = s_phase * stride * 0.068 * twist_w;
		float ct = cos(twist);
		float st = sin(twist);
		float tx = pos.x * ct - pos.z * st;
		float tz = pos.x * st + pos.z * ct;
		pos.x = tx;
		pos.z = tz;
		float nx = nrm.x * ct - nrm.z * st;
		float nz = nrm.x * st + nrm.z * ct;
		nrm.x = nx;
		nrm.z = nz;
	}

	if (rain_hunch > 0.001) {
		float hunch_w = smoothstep(1.12, 1.56, HEAD_LOCK_Y);
		float shrug_w = smoothstep(1.20, 1.42, HEAD_LOCK_Y) * (1.0 - smoothstep(1.48, 1.62, HEAD_LOCK_Y));
		pos.z += rain_hunch * hunch_w * 0.040;
		pos.y += rain_hunch * (shrug_w * 0.020 - hunch_w * 0.016);
	}

	// Exact same stride bounce as modular_pedestrian.gdshader
	float bounce_mask = smoothstep(0.06, 0.82, orig_y);
	pos.y += abs(c_phase) * 0.020 * stride * bounce_mask;

	// Subtle live hair-tip secondary sway below crown (adds organic life without detaching scalp!)
	float tip_sway = (1.0 - smoothstep(1.45, 1.68, orig_y)) * stride;
	pos.x += c_phase * 0.006 * tip_sway;

	VERTEX = pos;
	NORMAL = normalize(nrm);
}

void fragment() {
	vec4 tex = texture(albedo_tex, UV);
	vec3 albedo = tex.rgb * base_tint;

	float hair_w = clamp(v_zone_mask.b, 0.0, 1.0);
	if (hair_w > 0.05 && v_inst_tint.a > 0.01) {
		float h_lum = dot(albedo, vec3(0.299, 0.587, 0.114));
		float strand_val = clamp(pow(max(h_lum, 0.004), 0.65) * 1.35 + 0.04, 0.05, 1.20);
		vec3 dyed_hair = v_inst_tint.rgb * strand_val;
		albedo = mix(albedo, dyed_hair, hair_w * clamp(v_inst_tint.a, 0.0, 1.0));
	}

	ALBEDO = albedo;
	ALPHA = tex.a;
	ALPHA_SCISSOR_THRESHOLD = 0.40;
	ROUGHNESS = roughness_val;
	METALLIC = metallic_val;
	SPECULAR = 0.48;
}
