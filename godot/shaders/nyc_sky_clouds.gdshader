shader_type sky;

// Super Hero New York v3.0.0 — AAA Rayleigh/Mie Sky, Volumetric-Look Cumulus Clouds, Stars & NYC Horizon Glow

uniform vec3 sun_dir = vec3(0.45, 0.22, -0.86);
uniform vec3 sun_color = vec3(1.0, 0.72, 0.40);
uniform vec3 zenith_color = vec3(0.10, 0.23, 0.48);
uniform vec3 horizon_color = vec3(0.96, 0.56, 0.32);
uniform vec3 ground_color = vec3(0.06, 0.08, 0.12);
uniform float cloud_coverage : hint_range(0.0, 1.0) = 0.44;
uniform float storm_darkness : hint_range(0.0, 1.0) = 0.0;
uniform float night_factor : hint_range(0.0, 1.0) = 0.22;
uniform float lightning_flash : hint_range(0.0, 1.0) = 0.0;
uniform float wind_speed = 0.016;

float hash12(vec2 p) {
	vec3 p3 = fract(vec3(p.xyx) * 0.1031);
	p3 += dot(p3, p3.yzx + 33.33);
	return fract((p3.x + p3.y) * p3.z);
}

float hash13(vec3 p3) {
	p3 = fract(p3 * 0.1031);
	p3 += dot(p3, p3.zyx + 31.32);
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

float cloud_fbm(vec2 p) {
	float v = 0.0;
	float a = 0.5;
	mat2 rot = mat2(vec2(0.80, -0.60), vec2(0.60, 0.80));
	for (int i = 0; i < 5; i++) {
		v += a * noise2d(p);
		p = rot * p * 2.06 + vec2(7.3, 11.9);
		a *= 0.5;
	}
	return v;
}

float sample_cloud_density(vec2 p, float coverage) {
	float base = cloud_fbm(p);
	float detail = cloud_fbm(p * 2.65 + vec2(19.4, -8.2));
	float billow = cloud_fbm(p * 5.2 - vec2(4.7, 13.1));
	float shape = base * 0.68 + detail * 0.24 + billow * 0.08;
	// Contrast-stretch FBM around 0.5 so cumulus puffs read crisply against blue/golden sky
	float sculpted = clamp((shape - 0.5) * 1.95 + 0.5, 0.0, 1.0);
	float thresh = mix(0.76, 0.18, coverage);
	float d = smoothstep(thresh, thresh + 0.26, sculpted);
	return clamp(d, 0.0, 1.0);
}

void sky() {
	vec3 dir = normalize(EYEDIR);
	vec3 s_dir = normalize(sun_dir);
	float elev = clamp(dir.y, 0.0, 1.0);
	float sun_dot = dot(dir, s_dir);

	// ---- 1. Rayleigh Atmospheric Gradient ----
	float horiz_curve = pow(1.0 - elev, 3.2);
	vec3 sky_col = mix(zenith_color, horizon_color, horiz_curve);

	// Storm darkening desaturates & deepens sky dome
	vec3 storm_sky = mix(vec3(0.07, 0.085, 0.115), vec3(0.16, 0.18, 0.22), horiz_curve);
	sky_col = mix(sky_col, storm_sky, storm_darkness * 0.78);

	// ---- 2. Mie Forward-Scattering Halo & Solar Disk ----
	float day_vis = clamp(1.0 - night_factor * 1.15, 0.0, 1.0) * (1.0 - storm_darkness * 0.85);
	float mie_wide = pow(max(sun_dot, 0.0), 6.0) * 0.38;
	float mie_tight = pow(max(sun_dot, 0.0), 64.0) * 0.85;
	float sun_disk = smoothstep(0.99915, 0.99968, sun_dot) * 5.2;
	sky_col += sun_color * (mie_wide + mie_tight + sun_disk) * day_vis;

	// ---- 3. Night Moon & Crisp Twinkling Starfield (strictly Dusk/Midnight only) ----
	float cloud_alpha = 0.0;
	float star_vis = smoothstep(0.55, 0.92, night_factor) * (1.0 - storm_darkness * 0.92);
	if (star_vis > 0.01) {
		vec3 moon_dir = normalize(vec3(-s_dir.x, max(abs(s_dir.y), 0.34), -s_dir.z));
		float moon_dot = dot(dir, moon_dir);
		float moon_disk = smoothstep(0.9995, 0.99975, moon_dot) * 1.8;
		float moon_halo = pow(max(moon_dot, 0.0), 36.0) * 0.18;
		sky_col += vec3(0.76, 0.85, 1.0) * (moon_disk + moon_halo) * star_vis;

		if (dir.y > 0.05) {
			vec3 star_cell = floor(dir * 260.0);
			float st = hash13(star_cell);
			float star_bright = smoothstep(0.996, 0.9996, st);
			float twinkle = 0.72 + 0.28 * sin(TIME * (1.8 + st * 4.0) + st * 60.0);
			float star_elev = smoothstep(0.05, 0.38, dir.y);
			sky_col += vec3(0.84, 0.90, 1.0) * star_bright * twinkle * star_elev * star_vis * 1.45;
		}
	}

	// ---- 4. Volumetric-Look Multi-Octave Cumulus Cloud Layer ----
	if (dir.y > 0.012 && cloud_coverage > 0.02) {
		// Perspective-projected dome plane for authentic horizon depth
		float plane_t = 1.0 / (dir.y + 0.14);
		vec2 wind_off = vec2(TIME * wind_speed, TIME * wind_speed * 0.42);
		vec2 cloud_uv = dir.xz * plane_t * 0.34 + wind_off;

		float density = sample_cloud_density(cloud_uv, cloud_coverage);

		// Directional self-shadow offset toward the sun for sculpted 3D cumulus lighting
		vec2 sun_step = normalize(s_dir.xz + vec2(0.0001)) * 0.085;
		float shadow_density = sample_cloud_density(cloud_uv + sun_step, cloud_coverage);
		float light_trans = exp(-max(shadow_density - density * 0.35, 0.0) * 2.6);

		// Silver-lining Henyey-Greenstein forward scattering around sun
		float hg_silver = pow(max(sun_dot, 0.0), 10.0) * 0.95 + pow(max(sun_dot, 0.0), 40.0) * 1.4;

		vec3 cloud_lit = mix(vec3(0.98, 0.97, 0.95), sun_color * 1.15, 0.55);
		vec3 cloud_dark = mix(zenith_color * 0.75 + vec3(0.16, 0.18, 0.24), horizon_color * 0.42, 0.35);

		// Adapt clouds cleanly for storm & night
		cloud_lit = mix(cloud_lit, vec3(0.28, 0.31, 0.38), storm_darkness * 0.75);
		cloud_dark = mix(cloud_dark, vec3(0.06, 0.075, 0.105), storm_darkness * 0.85);
		cloud_lit = mix(cloud_lit, vec3(0.13, 0.16, 0.24), night_factor * 0.86);
		cloud_dark = mix(cloud_dark, vec3(0.03, 0.04, 0.07), night_factor * 0.90);

		vec3 cloud_col = mix(cloud_dark, cloud_lit, clamp(light_trans * 0.85 + 0.15, 0.0, 1.0));
		cloud_col += sun_color * hg_silver * (1.0 - density * 0.65) * day_vis * 0.55;

		// Dramatic storm cloud internal lightning flash illumination
		if (lightning_flash > 0.01) {
			float bolt_pocket = smoothstep(0.35, 0.85, noise2d(cloud_uv * 1.4 + vec2(3.2, 1.7)));
			cloud_col += vec3(0.74, 0.86, 1.0) * lightning_flash * (0.45 + 1.35 * bolt_pocket);
		}

		// Warm Manhattan city light-pollution bounce illuminating cloud undersides at night
		if (night_factor > 0.15) {
			float bounce = exp(-dir.y * 5.0) * night_factor;
			cloud_col += vec3(0.42, 0.26, 0.16) * bounce * 0.38;
		}

		// Smooth aerial perspective fade at horizon
		float horiz_fade = smoothstep(0.012, 0.16, dir.y);
		cloud_alpha = density * horiz_fade * mix(0.88, 0.97, storm_darkness);
		sky_col = mix(sky_col, cloud_col, cloud_alpha);
	}

	// ---- 5. NYC Urban Horizon Light-Pollution Glow (Night/Dusk) ----
	if (night_factor > 0.1) {
		float city_band = exp(-abs(dir.y) * 9.5) * smoothstep(-0.08, 0.02, dir.y);
		vec3 nyc_glow = mix(vec3(0.48, 0.26, 0.14), vec3(0.24, 0.30, 0.46), 0.35);
		sky_col += nyc_glow * city_band * night_factor * 0.55;
	}

	// ---- 6. Lower Hemisphere Ground / Harbor Horizon Blend ----
	if (dir.y < 0.0) {
		vec3 lower = mix(horizon_color * 0.48, ground_color, smoothstep(0.0, -0.25, dir.y));
		lower = mix(lower, vec3(0.02, 0.03, 0.05), night_factor * 0.85);
		sky_col = mix(sky_col, lower, smoothstep(0.0, -0.04, dir.y));
	}

	// Global sky sheet-lightning wash
	sky_col += vec3(0.65, 0.78, 1.0) * lightning_flash * 0.28 * (1.0 - cloud_alpha * 0.4);

	COLOR = max(sky_col, vec3(0.0));
}
