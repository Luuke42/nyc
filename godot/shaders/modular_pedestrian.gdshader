shader_type spatial;
render_mode cull_back, depth_draw_opaque, diffuse_burley, specular_schlick_ggx;

// Photorealistic Modular NYC Crowd Shader (Opaque Parts: Heads, Tops, Bottoms, Hats, Glasses, Backpacks)
// - Canonical standing space: height = 1.75m, feet Y = 0.0, facing +Z.
// - Per-vertex semantic zone mask moved from GLB COLOR_0 into UV2 by modular_crowd.gd
//   so MultiMesh instance color arrives uncorrupted in COLOR:
//     * part_role 0 (Head) / 4 (Hair): UV2 = (cloth_mask, hair_mask)
//     * part_role 1 (Top)  / 2 (Bot):  UV2 = (cloth_mask, skin_mask)
//     * part_role 3 (Hat)  / 6 (Pack): UV2 = (cloth_mask, 0.0)
//     * part_role 5 (Sunglasses):      uses obsidian base_tint directly
// - COLOR (from MultiMesh set_instance_color): rgb = linear wardrobe/hair target tint, a = blend strength (0..1)
// - INSTANCE_CUSTOM (from MultiMesh set_instance_custom_data):
//     * x = walk cycle phase (radians)
//     * y = walk amplitude (0..1)
//     * z = head-matched skin warmth shift (-0.35..+0.35)
//     * w = head-matched skin luma shift (-0.55..+0.85)

uniform sampler2D albedo_tex : source_color, filter_linear_mipmap_anisotropic, repeat_enable;
uniform vec3 base_tint : source_color = vec3(1.0, 1.0, 1.0);
uniform float roughness_val : hint_range(0.0, 1.0) = 0.84;
uniform float metallic_val : hint_range(0.0, 1.0) = 0.02;
uniform int part_role = 0;
uniform float rain_hunch : hint_range(0.0, 1.0) = 0.0;

varying vec3 v_zone_mask;
varying vec4 v_inst_tint;
varying vec2 v_skin_shift;

void vertex() {
	v_inst_tint = COLOR;
	v_skin_shift = INSTANCE_CUSTOM.zw;

	if (part_role == 0 || part_role == 4) {
		v_zone_mask = vec3(UV2.x, 0.0, UV2.y);
	} else if (part_role == 1 || part_role == 2) {
		v_zone_mask = vec3(UV2.x, UV2.y, 0.0);
	} else if (part_role == 3 || part_role == 6) {
		v_zone_mask = vec3(UV2.x, 0.0, 0.0);
	} else {
		v_zone_mask = vec3(0.0);
	}

	float phase = INSTANCE_CUSTOM.x;
	float stride = clamp(INSTANCE_CUSTOM.y, 0.0, 1.25);
	float s_phase = sin(phase);
	float c_phase = cos(phase);

	vec3 pos = VERTEX;
	vec3 nrm = NORMAL;
	float orig_x = pos.x;
	float orig_y = pos.y;
	float abs_x = abs(orig_x);

	// Canonical 1.75m human pivots (100% lockstep across Head, Top, Bottom, Hair & Accessories)
	const float CANONICAL_H = 1.75;
	const float PELVIS_PIVOT_Y = 0.94;
	const float KNEE_PIVOT_Y = 0.48;
	const float SHOULDER_PIVOT_Y = 1.43;
	const float ELBOW_PIVOT_Y = 1.12;

	if (part_role == 2 && orig_y < 0.78 && abs_x > 0.01) {
		// 2-bone hip + knee stride strictly below waist seam (0.78m) so Top/Bottom waist NEVER separates
		float leg_sign = orig_x >= 0.0 ? 1.0 : -1.0;
		float hip_blend = 1.0 - smoothstep(0.64, 0.78, orig_y);
		float crotch_blend = smoothstep(0.01, 0.036, abs_x);
		float flex_w = clamp(hip_blend * crotch_blend, 0.0, 1.0);
		float lower_leg_w = 1.0 - smoothstep(0.41, 0.54, orig_y);

		float knee_bend = (max(0.0, -s_phase * leg_sign) * 0.52 + max(0.0, c_phase * leg_sign) * 0.14) * stride + 0.05 * stride;
		float k_ang = knee_bend * lower_leg_w;
		if (k_ang > 0.0001) {
			float ck = cos(k_ang);
			float sk = sin(k_ang);
			float kdy = pos.y - KNEE_PIVOT_Y;
			float kdz = pos.z;
			pos.y = KNEE_PIVOT_Y + kdy * ck - kdz * sk;
			pos.z = kdy * sk + kdz * ck;
		}

		float foot_mask = (1.0 - smoothstep(0.08, 0.16, orig_y)) * lower_leg_w;
		if (foot_mask > 0.01) {
			float rear_foot = 1.0 - smoothstep(-0.05, 0.08, pos.z);
			float heel_lift = max(0.0, s_phase * leg_sign) * stride * 0.025 * foot_mask * rear_foot;
			float swing_clear = max(0.0, -s_phase * leg_sign) * stride * 0.028 * foot_mask;
			pos.y += heel_lift + swing_clear;
		}

		float hip_ang = s_phase * stride * leg_sign * 0.31 * flex_w;
		if (abs(hip_ang) > 0.0001) {
			float ch = cos(hip_ang);
			float sh = sin(hip_ang);
			float hdy = pos.y - PELVIS_PIVOT_Y;
			float hdz = pos.z;
			pos.y = PELVIS_PIVOT_Y + hdy * ch - hdz * sh;
			pos.z = hdy * sh + hdz * ch;
		}

		float tot_leg_ang = hip_ang + k_ang;
		if (abs(tot_leg_ang) > 0.0001) {
			float ca = cos(tot_leg_ang);
			float sa = sin(tot_leg_ang);
			float ny = nrm.y * ca - nrm.z * sa;
			float nz = nrm.y * sa + nrm.z * ca;
			nrm.y = ny;
			nrm.z = nz;
		}
	} else if (part_role == 1 && orig_y >= 0.665 && orig_y <= 1.46 && abs_x > 0.162) {
		// 2-bone shoulder + elbow counter-swing on Tops (sleeves & hanging hands)
		float arm_sign = orig_x >= 0.0 ? 1.0 : -1.0;
		float arm_x_blend = smoothstep(0.162, 0.194, abs_x);
		float arm_top_blend = 1.0 - smoothstep(1.38, 1.46, orig_y);
		float flex_w = clamp(arm_x_blend * arm_top_blend, 0.0, 1.0);
		float lower_arm_w = 1.0 - smoothstep(1.04, 1.18, orig_y);

		float elbow_flex = (0.14 + max(0.0, s_phase * arm_sign) * stride * 0.28) * flex_w;
		float e_ang = -elbow_flex * lower_arm_w;
		if (abs(e_ang) > 0.0001) {
			float ce = cos(e_ang);
			float se = sin(e_ang);
			float edy = pos.y - ELBOW_PIVOT_Y;
			float edz = pos.z;
			pos.y = ELBOW_PIVOT_Y + edy * ce - edz * se;
			pos.z = edy * se + edz * ce;
		}

		float shoulder_ang = -s_phase * stride * arm_sign * 0.34 * flex_w;
		if (abs(shoulder_ang) > 0.0001) {
			float cs = cos(shoulder_ang);
			float ss = sin(shoulder_ang);
			float sdy = pos.y - SHOULDER_PIVOT_Y;
			float sdz = pos.z;
			pos.y = SHOULDER_PIVOT_Y + sdy * cs - sdz * ss;
			pos.z = sdy * ss + sdz * cs;
		}

		if (rain_hunch > 0.001) {
			pos.x -= arm_sign * rain_hunch * 0.014 * (1.0 - smoothstep(0.86, 1.36, orig_y));
		}

		float tot_arm_ang = shoulder_ang + e_ang;
		if (abs(tot_arm_ang) > 0.0001) {
			float ca = cos(tot_arm_ang);
			float sa = sin(tot_arm_ang);
			float ny = nrm.y * ca - nrm.z * sa;
			float nz = nrm.y * sa + nrm.z * ca;
			nrm.y = ny;
			nrm.z = nz;
		}
	} else {
		// Torso, Pelvis, Head, Hats, Sunglasses, Hair & Backpacks share identical counter-twist
		float y_ref = orig_y;
		if (part_role == 3 || part_role == 4 || part_role == 5) {
			// Lock headwear, swappable hair & eyewear rigidly to head crown twist
			y_ref = 1.61;
		} else if (part_role == 6) {
			// Lock commuter backpack rigidly to upper-back shoulder twist
			y_ref = 1.24;
		}
		float y_norm = clamp(y_ref / CANONICAL_H, 0.0, 1.0);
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
	}

	// Shared weather rain hunch (locked identically for head-mounted accessories)
	if (rain_hunch > 0.001) {
		float hy = orig_y;
		if (part_role == 3 || part_role == 4 || part_role == 5) {
			hy = 1.61;
		} else if (part_role == 6) {
			hy = 1.24;
		}
		float hunch_w = smoothstep(1.12, 1.56, hy);
		float shrug_w = smoothstep(1.20, 1.42, hy) * (1.0 - smoothstep(1.48, 1.62, hy));
		pos.z += rain_hunch * hunch_w * 0.040;
		pos.y += rain_hunch * (shrug_w * 0.020 - hunch_w * 0.016);
	}

	// Shared vertical stride bounce (100% locked across all parts above 0.82m)
	float bounce_mask = smoothstep(0.06, 0.82, orig_y);
	pos.y += abs(c_phase) * 0.020 * stride * bounce_mask;

	VERTEX = pos;
	NORMAL = normalize(nrm);
}

void fragment() {
	vec4 tex = texture(albedo_tex, UV);
	vec3 albedo = tex.rgb * base_tint;

	if (part_role != 5) {
		float cloth_w = clamp(v_zone_mask.r, 0.0, 1.0);
		float skin_w = clamp(v_zone_mask.g, 0.0, 1.0);
		float hair_w = clamp(v_zone_mask.b, 0.0, 1.0);

		// 1. Luminance-preserving photographic clothing recoloring (preserves folds, wrinkles & shadows)
		if (part_role != 0 && part_role != 4 && cloth_w > 0.05 && v_inst_tint.a > 0.01) {
			float lum = dot(albedo, vec3(0.299, 0.587, 0.114));
			float shaped_lum = mix(lum, pow(max(lum, 0.002), 0.72), 0.42);
			vec3 recolored = v_inst_tint.rgb * clamp(shaped_lum * 1.48 + 0.025, 0.03, 1.25);
			albedo = mix(albedo, recolored, cloth_w * clamp(v_inst_tint.a, 0.0, 1.0));
		}

		// 2. Automatic head-matched skin-tone harmonization on exposed arms, neck & calves
		if (skin_w > 0.05 && (abs(v_skin_shift.x) > 0.005 || abs(v_skin_shift.y) > 0.005)) {
			float luma_mult = clamp(1.0 + v_skin_shift.y, 0.42, 1.90);
			float warm = clamp(v_skin_shift.x, -0.35, 0.35);
			vec3 skin_mult = vec3(
				luma_mult * (1.0 + warm * 0.55),
				luma_mult * (1.0 + warm * 0.10),
				luma_mult * (1.0 - warm * 0.65)
			);
			vec3 harmonized = clamp(albedo * skin_mult, vec3(0.015), vec3(1.0));
			albedo = mix(albedo, harmonized, skin_w * 0.88);
		}

		// 3. Natural strand-preserving hair recoloring on Heads & Swappable Hairstyles
		if ((part_role == 0 || part_role == 4) && hair_w > 0.05 && v_inst_tint.a > 0.01) {
			float h_lum = dot(albedo, vec3(0.299, 0.587, 0.114));
			float strand_val = clamp(pow(max(h_lum, 0.004), 0.65) * 1.35 + 0.04, 0.05, 1.20);
			vec3 dyed_hair = v_inst_tint.rgb * strand_val;
			albedo = mix(albedo, dyed_hair, hair_w * clamp(v_inst_tint.a, 0.0, 1.0));
		}
	}

	ALBEDO = albedo;
	ROUGHNESS = roughness_val;
	METALLIC = metallic_val;
	SPECULAR = part_role == 5 ? 0.65 : 0.42;
}
