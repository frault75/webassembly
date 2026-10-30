// Nébula's renderer, WebGL2. Each frame:
//   1. the sky of the sector (nebulae, dust, a planet, distant structures),
//      drawn at half resolution;
//   2. the gas simulated by the engine, with fine detail added;
//   3. stars in parallax;
//   4. ships and rocks, lit by the explosions and shots around them
//      (normal maps from the art's relief);
//   5. light: bullets, sparks, flames, lasers, added in high dynamic range;
//   6. post: bloom, shockwaves, chromatic aberration, black-hole lensing,
//      tone mapping, vignette, grain.
// The engine writes the instances straight into its memory; they are sent
// to the GPU as they are.

import { t } from "./i18n.js";

const QUAD = new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]);
const FLOATS = 12; // per instance: x y angle w h frame flash glow r g b a
const MAX_LIGHTS = 16;
const MAX_WAVES = 8;

// The look of each sector's sky.
export const SKIES = [
  { deep: [0.010, 0.013, 0.028], a: [1.0, 0.55, 0.25], b: [0.15, 0.55, 0.62], c: [1.0, 0.7, 0.4], amount: 0.8, planet: [0.86, 0.3, 120.0, 1.0], planetCol: [0.95, 0.55, 0.3], rings: 1, station: 0, veins: 0, sun: 0, dust: 1.0 },
  // La Nébuleuse: violet and blue, darker than it was (players lost the bullets in a bright pink mist).
  { deep: [0.010, 0.008, 0.026], a: [0.42, 0.2, 0.78], b: [0.14, 0.32, 0.9], c: [0.45, 0.45, 0.95], amount: 0.6, planet: [0.0, 0.0, 1.0, 0.0], planetCol: [0.4, 0.3, 0.9], rings: 0, station: 0, veins: 0, sun: 0, dust: 0.9 },
  { deep: [0.009, 0.011, 0.018], a: [1.0, 0.38, 0.18], b: [0.3, 0.38, 0.55], c: [1.0, 0.6, 0.35], amount: 0.6, planet: [0.12, 0.62, 170.0, 1.0], planetCol: [0.35, 0.42, 0.6], rings: 0, station: 1, veins: 0, sun: 0, dust: 0.5 },
  { deep: [0.008, 0.018, 0.014], a: [0.35, 0.95, 0.45], b: [0.55, 0.3, 0.95], c: [0.3, 1.0, 0.8], amount: 0.95, planet: [0.9, 0.15, 70.0, 1.0], planetCol: [0.45, 0.85, 0.4], rings: 0, station: 0, veins: 1, sun: 0, dust: 0.8 },
  { deep: [0.02, 0.012, 0.026], a: [1.0, 0.75, 0.4], b: [0.65, 0.45, 1.0], c: [1.0, 0.55, 0.75], amount: 0.9, planet: [0.0, 0.0, 1.0, 0.0], planetCol: [1.0, 0.85, 0.5], rings: 0, station: 0, veins: 0, sun: 1, dust: 0.85 },
  // Les Glaces: the comet's head shines at the top, an ice giant with rings below.
  { deep: [0.006, 0.012, 0.03], a: [0.45, 0.75, 1.0], b: [0.2, 0.35, 0.8], c: [0.85, 0.95, 1.0], amount: 0.5, planet: [0.18, 0.7, 130.0, 1.0], planetCol: [0.55, 0.8, 1.0], rings: 1, station: 0, veins: 0, sun: 1, dust: 1.2 },
  // La Forge: a lava world, foundry girders crossing the sky.
  { deep: [0.018, 0.007, 0.004], a: [1.0, 0.32, 0.08], b: [0.45, 0.12, 0.06], c: [1.0, 0.62, 0.2], amount: 0.55, planet: [0.88, 0.45, 150.0, 1.0], planetCol: [1.0, 0.38, 0.12], rings: 0, station: 1, veins: 0, sun: 0, dust: 0.7 },
  // Le Cimetière: green mist, wrecks far away, nothing alive.
  { deep: [0.005, 0.012, 0.010], a: [0.2, 0.65, 0.45], b: [0.3, 0.36, 0.42], c: [0.45, 1.0, 0.7], amount: 0.42, planet: [0.0, 0.0, 1.0, 0.0], planetCol: [0.3, 0.5, 0.4], rings: 0, station: 1, veins: 1, sun: 0, dust: 0.5 },
  // La Tempête: inside a gas giant, lightning in the clouds.
  { deep: [0.012, 0.008, 0.03], a: [0.5, 0.3, 1.0], b: [0.22, 0.32, 0.85], c: [1.0, 0.88, 0.45], amount: 0.65, planet: [0.5, 1.05, 300.0, 1.0], planetCol: [0.5, 0.38, 0.85], rings: 0, station: 0, veins: 0, sun: 0, dust: 0.9, storm: 1 },
  // Le Néant: almost nothing; faint gold dust in the black.
  { deep: [0.003, 0.003, 0.005], a: [0.55, 0.48, 0.4], b: [0.2, 0.2, 0.3], c: [0.9, 0.76, 0.5], amount: 0.28, planet: [0.0, 0.0, 1.0, 0.0], planetCol: [1.0, 1.0, 1.0], rings: 0, station: 0, veins: 0, sun: 0, dust: 0.5 },
];

const VERT_FULL = `#version 300 es
layout(location = 0) in vec2 a_pos;
out vec2 v_uv;
void main() { v_uv = a_pos; gl_Position = vec4(a_pos * 2.0 - 1.0, 0.0, 1.0); }`;

// ---------- the sky ----------
const FRAG_SKY = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o;
uniform sampler2D u_noise;
uniform vec2 u_res;        // pixels of this target
uniform vec4 u_view;       // scale, ox, oy (canvas pixels), canvas height
uniform float u_scroll, u_time, u_amount, u_dust;
uniform vec3 u_deep, u_a, u_b, u_c, u_planetCol;
uniform vec4 u_planet;     // x, y (playfield 0..1), radius (world units), on
uniform float u_rings, u_station, u_veins, u_sun, u_storm, u_decor;
uniform float u_look;      // player x offset for parallax
uniform vec2 u_seed;       // where in the noise this sector's sky is
const mat2 ROT = mat2(1.6, 1.2, -1.2, 1.6);
float fbm(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 6; i++) { s += a * texture(u_noise, p * 0.125).g; p = ROT * p + 0.37; a *= 0.5; }
  return s * 1.016;
}
float fbm3(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 3; i++) { s += a * texture(u_noise, p * 0.125).g; p = ROT * p + 0.37; a *= 0.5; }
  return s * 1.14;
}
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
void main() {
  // The world position of this pixel (the sky goes on past the playfield's edges).
  vec2 world = (vec2(v_uv.x * u_res.x, (1.0 - v_uv.y) * u_res.y) * (u_view.w / u_res.y) - u_view.yz) / u_view.x;
  vec2 far = vec2(world.x - u_look * 6.0, world.y - u_scroll * 0.1);
  vec2 P = far / 300.0 + u_seed;
  // A faint gradient of light across the deep.
  vec3 col = u_deep * (0.7 + 0.6 * smoothstep(900.0, -300.0, world.y));
  // The nebula: domain-warped clouds, mostly dark, a few luminous masses.
  vec2 w1 = vec2(fbm3(P + vec2(1.7, 9.2)), fbm3(P + vec2(8.3, 2.8)));
  float d = fbm(P + 1.8 * w1);
  float d2 = fbm(P * 2.1 + 2.5 * w1 + 5.1);
  float cloud = smoothstep(0.36, 0.8, d);
  float fil = smoothstep(0.45, 0.9, d2);
  vec3 tint = mix(u_a, u_b, smoothstep(0.35, 0.65, w1.x + 0.2 * (d2 - 0.5)));
  col += tint * cloud * cloud * 0.42 * u_amount;
  col += mix(tint, u_c, 0.4) * cloud * fil * 0.5 * u_amount;
  col += mix(u_c, vec3(1.0), 0.3) * pow(cloud * fil, 3.0) * 0.8 * u_amount;
  // Lightning inside the clouds: whole masses flash for an instant.
  if (u_storm > 0.5) {
    float beat = floor(u_time * 1.7);
    float strike = step(0.82, hash(vec2(beat, 3.1))) * exp(-fract(u_time * 1.7) * 9.0);
    vec2 at = vec2(hash(vec2(beat, 7.7)), hash(vec2(beat, 1.3))) * vec2(360.0, 640.0);
    float near = exp(-length(world - at) / 260.0);
    col += u_c * cloud * strike * near * 0.9;
  }
  // Dark dust lanes in front of the glow.
  float dust = smoothstep(0.5, 0.78, fbm(P * 1.7 + w1 * 1.6 + 11.0));
  col *= 1.0 - dust * 0.75 * u_dust * (0.4 + 0.6 * cloud);
  // Organic veins (the swarm's nest): thin glowing threads.
  if (u_veins > 0.5) {
    float r = 1.0 - abs(2.0 * fbm(P * 1.3 + w1 * 0.8 + vec2(0.0, u_time * 0.004)) - 1.0);
    col += mix(u_a, u_c, 0.5) * pow(r, 40.0) * 0.12 * cloud;
  }
  // A distant star (the heart): soft core, long faint rays.
  if (u_sun > 0.5) {
    vec2 c = vec2(84.0, 40.0);
    vec2 dd = (world - c) / 640.0;
    float r = length(dd);
    float ang = atan(dd.y, dd.x);
    float rays = texture(u_noise, vec2(ang * 0.35, u_time * 0.003)).g * texture(u_noise, vec2(ang * 0.8 + 0.5, 0.3)).g;
    col += mix(u_a, vec3(1.0), 0.6) * (0.0025 / (r * r + 0.0015));
    col += u_a * pow(rays, 3.0) * smoothstep(1.1, 0.05, r) * 0.12;
    col += mix(u_b, u_a, 0.5) * 0.08 * smoothstep(1.0, 0.0, r);
  }
  // A planet, far away, lit from the side, with an atmosphere.
  if (u_planet.w > 0.5) {
    vec2 c = vec2(u_planet.x * 360.0, mod(u_planet.y * 640.0 + 400.0 + u_scroll * 0.035, 1500.0) - 400.0);
    vec2 d = (world - c) / u_planet.z;
    float dd = length(d);
    vec3 L = normalize(vec3(-0.75, -0.55, 0.35));
    if (dd < 1.0) {
      vec3 n = vec3(d, sqrt(1.0 - dd * dd));
      float lit = max(dot(n, L), 0.0);
      vec2 sp = vec2(d.x / (n.z + 0.6), d.y * 1.4);
      float bands = fbm3(vec2(sp.x * 0.6, sp.y * 5.0) + 3.0) * 0.7 + fbm3(sp * 2.5) * 0.3;
      vec3 surf = u_planetCol * (0.45 + 0.8 * bands);
      vec3 p = surf * (0.015 + lit * 0.32) + u_planetCol * pow(1.0 - n.z, 3.0) * lit * 0.25;
      col = mix(col, p, smoothstep(1.0, 0.985, dd));
    }
    // Atmosphere: a thin lit rim and a soft halo.
    float rim = exp(-pow((dd - 1.0) * 28.0, 2.0)) + exp(-max(dd - 1.0, 0.0) * 9.0) * step(1.0, dd) * 0.35;
    float side = clamp(dot(normalize(d), normalize(L.xy)) * 0.9 + 0.2, 0.0, 1.0);
    col += u_planetCol * rim * side * 0.35;
    if (u_rings > 0.5) {
      vec2 rd = vec2(d.x * 0.96 + d.y * 0.28, (d.y * 0.96 - d.x * 0.28) * 4.0);
      float rl = length(rd);
      float ring = smoothstep(1.3, 1.36, rl) * smoothstep(2.3, 2.2, rl) * (0.55 + 0.45 * texture(u_noise, vec2(rl * 0.35, 0.5)).r);
      bool hidden = dd < 1.0 && rd.y < 0.0;
      if (!hidden) col = mix(col, u_planetCol * 0.22 * (0.6 + 0.4 * side), ring * 0.8);
    }
  }
  // The shipyard: a long broken girder crossing the sky far away, lights on its joints.
  if (u_station > 0.5) {
    vec2 o2 = vec2(world.x - u_look * 10.0, world.y - u_scroll * 0.16);
    float an = -0.42;
    vec2 r = vec2(cos(an) * o2.x - sin(an) * o2.y, sin(an) * o2.x + cos(an) * o2.y);
    r.y = mod(r.y + 500.0, 1300.0) - 500.0;
    float y = r.y - 120.0;
    float wdt = 22.0;
    float inside = step(abs(y), wdt);
    float rails = step(abs(abs(y) - wdt), 2.2);
    float brace = step(abs(fract((r.x + y * (fract(r.x / 88.0) < 0.5 ? 1.0 : -1.0)) / 44.0) - 0.5), 0.045) * inside;
    float posts = step(abs(fract(r.x / 44.0) - 0.5), 0.03) * inside;
    float gap = step(0.3, texture(u_noise, vec2(r.x / 1400.0, 0.71)).r);
    float m = clamp(rails + brace + posts, 0.0, 1.0) * gap;
    vec3 steel = vec3(0.014, 0.016, 0.022) + u_a * 0.05 * step(y, -wdt + 2.2) * rails;
    col = mix(col, steel, m * 0.92);
    float joint = step(length(vec2(fract(r.x / 176.0) - 0.5, y / 176.0 + 0.125) * vec2(176.0, 176.0)), 2.2) * gap;
    col += vec3(1.0, 0.18, 0.1) * joint * (0.6 + 0.6 * sin(u_time * 2.0 + floor(r.x / 176.0)));
  }
  // The player's setting: a calmer sky keeps the bullets readable.
  o = vec4(mix(u_deep, col, u_decor), 1.0);
}`;

// ---------- stars ----------
const VERT_STARS = `#version 300 es
in vec4 a_star; // x (0..1), y (0..1), layer (0..2), seed
uniform vec4 u_view; // scale, ox, oy, canvas height
uniform vec2 u_canvas;
uniform float u_scroll, u_time, u_look, u_shakeX, u_shakeY, u_pxScale;
out float v_b;
out vec3 v_col;
void main() {
  float layer = a_star.z;
  float speed = layer == 0.0 ? 0.08 : layer == 1.0 ? 0.25 : 0.6;
  float h = 900.0;
  float y = mod(a_star.y * h + u_scroll * speed, h) - 130.0;
  float x = a_star.x * 600.0 - 120.0 - u_look * (layer + 1.0) * 8.0;
  vec2 px = u_view.yz + vec2(x, y) * u_view.x + vec2(u_shakeX, u_shakeY) * (layer * 0.3);
  gl_Position = vec4(px / u_canvas * 2.0 - 1.0, 0.0, 1.0);
  gl_Position.y = -gl_Position.y;
  float tw = 0.65 + 0.35 * sin(u_time * (1.0 + a_star.w * 3.0) + a_star.w * 40.0);
  v_b = (0.25 + layer * 0.35) * tw;
  gl_PointSize = (1.0 + layer * 0.9 + step(0.97, a_star.w) * 1.5) * u_pxScale;
  v_col = mix(vec3(0.75, 0.85, 1.0), vec3(1.0, 0.85, 0.7), fract(a_star.w * 7.0));
}`;
const FRAG_STARS = `#version 300 es
precision highp float;
in float v_b;
in vec3 v_col;
out vec4 o;
void main() {
  vec2 d = gl_PointCoord - 0.5;
  float a = smoothstep(0.5, 0.0, length(d));
  o = vec4(v_col * v_b * a * 1.6, 0.0);
}`;

// ---------- the gas ----------
const FRAG_GAS = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o;
uniform sampler2D u_gas, u_noise;
uniform vec4 u_view;
uniform vec2 u_canvas, u_res;
uniform float u_time, u_scroll, u_shakeX, u_shakeY, u_decor;
void main() {
  vec2 cpx = vec2(v_uv.x, 1.0 - v_uv.y) * u_canvas - vec2(u_shakeX, u_shakeY);
  vec2 world = (cpx - u_view.yz) / u_view.x;
  vec2 uv = world / vec2(360.0, 642.0);
  if (uv.x < -0.05 || uv.x > 1.05 || uv.y < -0.05 || uv.y > 1.05) { o = vec4(0.0); return; }
  vec4 g = texture(u_gas, uv);
  // Fine wisps the coarse grid cannot carry.
  vec2 nuv = world / 260.0 + vec2(0.0, -u_scroll / 260.0);
  float d1 = texture(u_noise, nuv + vec2(u_time * 0.01, 0.0)).g;
  float d2 = texture(u_noise, nuv * 2.7 - vec2(0.0, u_time * 0.02)).b;
  float detail = 0.45 + 0.9 * d1 * d2 * 2.0;
  vec3 c = g.rgb * g.rgb * 1.0 * detail;
  // A soft ceiling: thick gas glows but never turns into a white sheet the bullets vanish in.
  c = c / (1.0 + 1.6 * max(c.r, max(c.g, c.b))) * u_decor;
  float edge = smoothstep(0.0, 0.04, uv.x) * smoothstep(1.0, 0.96, uv.x);
  o = vec4(c * edge, 0.0);
}`;

// ---------- sprites ----------
const VERT_SPRITE = `#version 300 es
in vec2 a_corner;
in vec4 a_i0; // x y angle w
in vec4 a_i1; // h frame flash glow
in vec4 a_i2; // r g b a
uniform highp sampler2D u_frames;
uniform vec4 u_view;
uniform vec2 u_canvas;
uniform vec2 u_shake;
out vec2 v_uv;
out vec2 v_world;
out vec4 v_tint;
out vec2 v_fx;
out vec3 v_rot; // cos, sin, mirror: to turn normals back into the world
void main() {
  int f = int(a_i1.y + 0.5);
  vec4 rect = texelFetch(u_frames, ivec2(f, 0), 0);
  vec4 piv = texelFetch(u_frames, ivec2(f, 1), 0);
  if (rect.z <= rect.x) { gl_Position = vec4(-2.0, -2.0, 0.0, 1.0); return; } // a sprite the art does not have
  vec2 size = vec2(a_i0.w, a_i1.x);
  vec2 local = (a_corner - piv.xy) * size;
  float c = cos(a_i0.z), s = sin(a_i0.z);
  vec2 world = a_i0.xy + vec2(local.x * c - local.y * s, local.x * s + local.y * c);
  vec2 px = u_view.yz + world * u_view.x + u_shake;
  gl_Position = vec4(px / u_canvas * 2.0 - 1.0, 0.0, 1.0);
  gl_Position.y = -gl_Position.y;
  v_uv = mix(rect.xy, rect.zw, a_corner);
  v_world = world;
  v_tint = a_i2;
  v_fx = a_i1.zw;
  v_rot = vec3(c, s, a_i0.w < 0.0 ? -1.0 : 1.0);
}`;

const FRAG_LIT = `#version 300 es
precision highp float;
in vec2 v_uv;
in vec2 v_world;
in vec4 v_tint;
in vec2 v_fx;
in vec3 v_rot;
out vec4 o;
uniform sampler2D u_albedo, u_emissive, u_normal;
uniform vec4 u_lights[${MAX_LIGHTS * 2}];
uniform int u_nlights;
uniform vec3 u_ambient, u_key;
void main() {
  vec4 a = texture(u_albedo, v_uv);
  if (a.a < 0.02) discard;
  vec3 albedo = pow(a.rgb, vec3(2.2)) * v_tint.rgb;
  vec3 nt = texture(u_normal, v_uv).xyz * 2.0 - 1.0;
  nt.x *= v_rot.z; // a mirrored sprite (negative width) mirrors its relief too
  // The normal map is in the sprite's frame: turn it with the sprite.
  vec3 n = normalize(vec3(nt.x * v_rot.x - nt.y * v_rot.y, nt.x * v_rot.y + nt.y * v_rot.x, nt.z));
  vec3 light = u_ambient + u_key * max(dot(n, normalize(vec3(-0.45, -0.6, 0.65))), 0.0);
  // Rim light from below, the colour of the sector.
  light += u_ambient * 2.5 * pow(1.0 - max(n.z, 0.0), 2.0) * max(n.y, 0.0);
  for (int i = 0; i < ${MAX_LIGHTS}; i++) {
    if (i >= u_nlights) break;
    vec4 p = u_lights[i * 2];
    vec4 c = u_lights[i * 2 + 1];
    vec3 d = vec3(p.xy - v_world, p.z * 0.25);
    float dist = length(d);
    float att = max(0.0, 1.0 - dist / p.z);
    att *= att;
    light += c.rgb * c.a * att * (0.25 + 0.75 * max(dot(n, d / dist), 0.0));
  }
  vec3 e = pow(texture(u_emissive, v_uv).rgb, vec3(2.2));
  vec3 col = albedo * light + e * v_fx.y * 2.2;
  col = mix(col, col * 0.4 + vec3(1.8, 1.7, 1.55), v_fx.x * 0.65);
  o = vec4(col * a.a * v_tint.a, a.a * v_tint.a);
}`;

const FRAG_ADD = `#version 300 es
precision highp float;
in vec2 v_uv;
in vec2 v_world;
in vec4 v_tint;
in vec2 v_fx;
in vec3 v_rot;
out vec4 o;
uniform sampler2D u_albedo, u_emissive;
void main() {
  vec4 a = texture(u_albedo, v_uv);
  vec3 e = texture(u_emissive, v_uv).rgb;
  vec3 base = pow(a.rgb, vec3(2.2)) * a.a + pow(e, vec3(2.2)) * v_fx.y;
  o = vec4(base * v_tint.rgb * v_tint.a * 1.6, 0.0);
}`;

// ---------- normals from the art's relief (Sobel), once at load ----------
const FRAG_NORMALS = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o;
uniform sampler2D u_relief;
uniform vec2 u_texel;
float H(vec2 d) { vec4 t = texture(u_relief, v_uv + d * u_texel); return t.r * t.a; }
void main() {
  // Sobel weights sum to 4: 0.75 matches the art's tuning (central differences × 3).
  float dx = (H(vec2(1, -1)) + 2.0 * H(vec2(1, 0)) + H(vec2(1, 1)) - H(vec2(-1, -1)) - 2.0 * H(vec2(-1, 0)) - H(vec2(-1, 1))) * 0.75;
  float dy = (H(vec2(-1, 1)) + 2.0 * H(vec2(0, 1)) + H(vec2(1, 1)) - H(vec2(-1, -1)) - 2.0 * H(vec2(0, -1)) - H(vec2(1, -1))) * 0.75;
  o = vec4(normalize(vec3(-dx, -dy, 1.0)) * 0.5 + 0.5, 1.0);
}`;

// ---------- bloom and final image ----------
const FRAG_BRIGHT = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o;
uniform sampler2D u_src;
uniform vec2 u_texel;
void main() {
  vec3 c = vec3(0.0);
  // Each tap clamped: a thick knot of light glows like the rest instead of flooding the screen.
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) c += min(texture(u_src, v_uv + vec2(x, y) * u_texel).rgb, vec3(3.0));
  c /= 9.0;
  float l = max(c.r, max(c.g, c.b));
  float k = smoothstep(0.75, 1.7, l);
  o = vec4(min(c * k, vec3(2.2)), 1.0);
}`;
const FRAG_DOWN = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o;
uniform sampler2D u_src;
uniform vec2 u_texel;
void main() {
  vec3 c = texture(u_src, v_uv).rgb * 4.0;
  c += texture(u_src, v_uv + vec2(-1, -1) * u_texel).rgb;
  c += texture(u_src, v_uv + vec2(1, -1) * u_texel).rgb;
  c += texture(u_src, v_uv + vec2(-1, 1) * u_texel).rgb;
  c += texture(u_src, v_uv + vec2(1, 1) * u_texel).rgb;
  o = vec4(c / 8.0, 1.0);
}`;
const FRAG_UP = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o;
uniform sampler2D u_src;
uniform vec2 u_texel;
void main() {
  vec3 c = vec3(0.0);
  c += texture(u_src, v_uv + vec2(-2, 0) * u_texel).rgb;
  c += texture(u_src, v_uv + vec2(2, 0) * u_texel).rgb;
  c += texture(u_src, v_uv + vec2(0, -2) * u_texel).rgb;
  c += texture(u_src, v_uv + vec2(0, 2) * u_texel).rgb;
  c += texture(u_src, v_uv + vec2(-1, -1) * u_texel).rgb * 2.0;
  c += texture(u_src, v_uv + vec2(1, -1) * u_texel).rgb * 2.0;
  c += texture(u_src, v_uv + vec2(-1, 1) * u_texel).rgb * 2.0;
  c += texture(u_src, v_uv + vec2(1, 1) * u_texel).rgb * 2.0;
  o = vec4(c / 12.0, 1.0);
}`;
const FRAG_FINAL = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o;
uniform sampler2D u_scene, u_bloom, u_sky, u_noise;
uniform vec4 u_waves[${MAX_WAVES}];
uniform int u_nwaves;
uniform vec4 u_view;
uniform vec2 u_canvas;
uniform float u_chroma, u_flash, u_time, u_bloomK, u_danger, u_vignette, u_pulse;
uniform vec3 u_hole; // x, y, radius in world units
vec2 toUv(vec2 world) { vec2 px = u_view.yz + world * u_view.x; return vec2(px.x / u_canvas.x, 1.0 - px.y / u_canvas.y); }
vec2 toWorld(vec2 uv) { vec2 px = vec2(uv.x, 1.0 - uv.y) * u_canvas; return (px - u_view.yz) / u_view.x; }
vec3 aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
void main() {
  vec2 uv = v_uv;
  vec2 w = toWorld(uv);
  // Shockwaves bend the picture.
  vec2 off = vec2(0.0);
  for (int i = 0; i < ${MAX_WAVES}; i++) {
    if (i >= u_nwaves) break;
    vec4 s = u_waves[i];
    vec2 d = w - s.xy;
    float r = length(d);
    float ring = exp(-pow((r - s.z) / 16.0, 2.0));
    off += normalize(d + 0.0001) * ring * s.w * 9.0;
  }
  // A black hole pulls the light around it.
  float holeDark = 0.0;
  if (u_hole.z > 1.0) {
    vec2 d = w - u_hole.xy;
    float r = length(d);
    float lens = u_hole.z * u_hole.z * 0.9 / max(r, 1.0);
    off -= normalize(d) * min(lens, r * 0.9);
    holeDark = smoothstep(u_hole.z * 0.55, u_hole.z * 0.25, r);
  }
  uv = toUv(w - off);
  vec2 cdir = (uv - 0.5) * u_chroma * 0.012;
  vec3 col;
  col.r = texture(u_scene, uv + cdir).r;
  col.g = texture(u_scene, uv).g;
  col.b = texture(u_scene, uv - cdir).b;
  col *= 1.0 - holeDark;
  col += texture(u_bloom, uv).rgb * u_bloomK;
  col += vec3(1.0, 0.95, 0.9) * u_flash;
  col = aces(col * 1.05);
  // Vignette, a red pulse when the hull is about to give, film grain.
  vec2 vv = v_uv - 0.5;
  float vig = 1.0 - dot(vv, vv) * u_vignette;
  col *= vig;
  col = mix(col, col * vec3(1.15, 0.55, 0.5), u_danger * (0.25 + 0.2 * u_pulse * sin(u_time * 6.0)) * smoothstep(0.15, 0.6, length(vv)));
  float grain = texture(u_noise, v_uv * u_canvas / 256.0 + fract(u_time * 7.3) * vec2(0.37, 0.71)).a - 0.5;
  col += grain * 0.025;
  o = vec4(pow(col, vec3(1.0 / 2.2)), 1.0);
}`;

function compile(gl, vs, fs) {
  const p = gl.createProgram();
  for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(`shader: ${gl.getShaderInfoLog(s)}`);
    gl.attachShader(p, s);
  }
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`program: ${gl.getProgramInfoLog(p)}`);
  const u = {};
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) {
    const info = gl.getActiveUniform(p, i);
    u[info.name.replace(/\[0\]$/, "")] = gl.getUniformLocation(p, info.name);
  }
  return { p, u };
}

// A tileable noise texture: R value noise, G and B fbm-ready noise, A white noise (grain).
function noiseTexture(gl) {
  const S = 256;
  const data = new Uint8Array(S * S * 4);
  let seed = 1234567;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const grid = (cells) => {
    const g = new Float32Array(cells * cells);
    for (let i = 0; i < g.length; i++) g[i] = rnd();
    return (x, y) => {
      const fx = (x / S) * cells;
      const fy = (y / S) * cells;
      const x0 = Math.floor(fx);
      const y0 = Math.floor(fy);
      const tx = fx - x0;
      const ty = fy - y0;
      const sx = tx * tx * (3 - 2 * tx);
      const sy = ty * ty * (3 - 2 * ty);
      const at = (i, j) => g[((j % cells) + cells) % cells * cells + (((i % cells) + cells) % cells)];
      const a = at(x0, y0) + (at(x0 + 1, y0) - at(x0, y0)) * sx;
      const b = at(x0, y0 + 1) + (at(x0 + 1, y0 + 1) - at(x0, y0 + 1)) * sx;
      return a + (b - a) * sy;
    };
  };
  const n1 = grid(16);
  const n2 = grid(8);
  const n3 = grid(32);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const i = (y * S + x) * 4;
      data[i] = n3(x, y) * 255;
      data[i + 1] = (n2(x, y) * 0.65 + n1(x, y) * 0.35) * 255;
      data[i + 2] = n1(x, y) * 255;
      data[i + 3] = rnd() * 255;
    }
  }
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, S, S, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  return t;
}

export class Renderer {
  constructor(canvas, { atlas, names }) {
    this.canvas = canvas;
    const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, premultipliedAlpha: false, powerPreference: "high-performance", preserveDrawingBuffer: false });
    if (!gl) throw new Error(t("load.nowebgl"));
    this.gl = gl;
    this.hdr = !!(gl.getExtension("EXT_color_buffer_float") || gl.getExtension("EXT_color_buffer_half_float"));
    gl.getExtension("OES_texture_float_linear");
    this.progs = {
      sky: compile(gl, VERT_FULL, FRAG_SKY),
      gas: compile(gl, VERT_FULL, FRAG_GAS),
      stars: compile(gl, VERT_STARS, FRAG_STARS),
      lit: compile(gl, VERT_SPRITE, FRAG_LIT),
      add: compile(gl, VERT_SPRITE, FRAG_ADD),
      bright: compile(gl, VERT_FULL, FRAG_BRIGHT),
      down: compile(gl, VERT_FULL, FRAG_DOWN),
      up: compile(gl, VERT_FULL, FRAG_UP),
      final: compile(gl, VERT_FULL, FRAG_FINAL),
      normals: compile(gl, VERT_FULL, FRAG_NORMALS),
    };
    this.noise = noiseTexture(gl);
    // Geometry: one quad, instanced.
    this.quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.bufferData(gl.ARRAY_BUFFER, QUAD, gl.STATIC_DRAW);
    this.instances = gl.createBuffer();
    this.vaoFull = this.makeFullVao();
    this.vaoSprites = { lit: this.makeSpriteVao(this.progs.lit.p), add: this.makeSpriteVao(this.progs.add.p) };
    // Stars.
    const stars = new Float32Array(900 * 4);
    let s = 99;
    const r = () => ((s = (s * 1103515245 + 12345) >>> 0) / 4294967296);
    for (let i = 0; i < 900; i++) stars.set([r(), r(), i < 520 ? 0 : i < 780 ? 1 : 2, r()], i * 4);
    this.starBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.starBuf);
    gl.bufferData(gl.ARRAY_BUFFER, stars, gl.STATIC_DRAW);
    this.vaoStars = gl.createVertexArray();
    gl.bindVertexArray(this.vaoStars);
    const loc = gl.getAttribLocation(this.progs.stars.p, "a_star");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 4, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
    this.starCount = 900;
    // Art.
    this.atlasTex = {
      albedo: this.texFromCanvas(atlas.albedo, true),
      emissive: this.texFromCanvas(atlas.emissive, true),
    };
    this.atlasTex.normal = this.normalsFrom(this.texFromCanvas(atlas.relief, false), atlas.width, atlas.height);
    // Frame table: rects and pivots, in the order the engine names them.
    const frames = new Float32Array(names.length * 4 * 2);
    names.forEach((name, i) => {
      const f = atlas.frames[name];
      if (!f) return;
      frames.set([f.x / atlas.width, f.y / atlas.height, (f.x + f.w) / atlas.width, (f.y + f.h) / atlas.height], i * 4);
      frames.set([f.px / f.w, f.py / f.h, 0, 0], (names.length + i) * 4);
    });
    this.framesTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.framesTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, names.length, 2, 0, gl.RGBA, gl.FLOAT, frames);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    // The gas.
    this.gasTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.gasTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.gasSize = [0, 0];
    this.scale = Math.min(window.devicePixelRatio || 1, 2);
    this.targets = null;
    this.lightData = new Float32Array(MAX_LIGHTS * 8);
    this.waveData = new Float32Array(MAX_WAVES * 4);
  }

  texFromCanvas(c, mips) {
    const gl = this.gl;
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    if (typeof HTMLCanvasElement !== "undefined" && c instanceof HTMLCanvasElement) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
    } else {
      // Not every Safari takes an OffscreenCanvas here: go through its pixels.
      const px = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, c.width, c.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(px.buffer, px.byteOffset, px.byteLength));
    }
    if (mips) gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mips ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  // Normals for the lighting, computed on the GPU from the relief map.
  normalsFrom(relief, w, h) {
    const gl = this.gl;
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    gl.viewport(0, 0, w, h);
    const p = this.progs.normals;
    gl.useProgram(p.p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, relief);
    gl.uniform1i(p.u.u_relief, 0);
    gl.uniform2f(p.u.u_texel, 1 / w, 1 / h);
    gl.bindVertexArray(this.vaoFull);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(fb);
    gl.deleteTexture(relief);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  makeFullVao() {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
    return vao;
  }

  makeSpriteVao(p) {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    const c = gl.getAttribLocation(p, "a_corner");
    gl.enableVertexAttribArray(c);
    gl.vertexAttribPointer(c, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instances);
    for (const [name, off] of [["a_i0", 0], ["a_i1", 16], ["a_i2", 32]]) {
      const l = gl.getAttribLocation(p, name);
      gl.enableVertexAttribArray(l);
      gl.vertexAttribPointer(l, 4, gl.FLOAT, false, FLOATS * 4, off);
      gl.vertexAttribDivisor(l, 1);
    }
    gl.bindVertexArray(null);
    return vao;
  }

  target(w, h, hdr) {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    const internal = hdr && this.hdr ? gl.RGBA16F : gl.RGBA8;
    const type = hdr && this.hdr ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE;
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, gl.RGBA, type, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE && hdr && this.hdr) {
      this.hdr = false;
      return this.target(w, h, false);
    }
    return { tex, fb, w, h };
  }

  // Sizes: the canvas follows the window at `scale` device pixels per CSS pixel.
  resize(cssW, cssH, scale = this.scale) {
    this.scale = scale;
    const w = Math.max(2, Math.round(cssW * scale));
    const h = Math.max(2, Math.round(cssH * scale));
    if (this.targets && this.targets.w === w && this.targets.h === h) return;
    const gl = this.gl;
    if (this.targets) {
      for (const t of [this.targets.scene, this.targets.sky, ...this.targets.bloom]) {
        gl.deleteTexture(t.tex);
        gl.deleteFramebuffer(t.fb);
      }
    }
    this.canvas.width = w;
    this.canvas.height = h;
    const bloom = [];
    let bw = Math.max(2, w >> 1);
    let bh = Math.max(2, h >> 1);
    for (let i = 0; i < 5; i++) {
      bloom.push(this.target(bw, bh, true));
      bw = Math.max(2, bw >> 1);
      bh = Math.max(2, bh >> 1);
    }
    this.targets = { w, h, scene: this.target(w, h, true), sky: this.target(Math.max(2, w >> 1), Math.max(2, h >> 1), true), bloom };
    // The playfield: the whole width in portrait, the whole height otherwise.
    const portrait = h / w > 640 / 360;
    const k = portrait ? w / 360 : h / 640;
    const ox = (w - 360 * k) / 2;
    const oy = portrait ? Math.max(0, (h - 640 * k) * 0.55) : 0;
    this.view = [k, ox, oy, h];
  }

  // The playfield's rectangle in CSS pixels (for the page's own overlays).
  get field() {
    const [k, ox, oy] = this.view;
    return { x: ox / this.scale, y: oy / this.scale, w: (360 * k) / this.scale, h: (640 * k) / this.scale, k: k / this.scale };
  }

  draw(f) {
    const gl = this.gl;
    const T = this.targets;
    const [k, ox, oy, ch] = this.view;
    const sky = SKIES[f.sector % SKIES.length];
    const shake = [(Math.random() - 0.5) * f.shake * k * 0.8, (Math.random() - 0.5) * f.shake * k * 0.8];
    const look = (f.playerX - 180) / 180;
    // A jump: the sky and the stars rush past for a moment.
    const now = performance.now();
    const dt = Math.min(0.1, (now - (this.lastDraw || now)) / 1000);
    this.lastDraw = now;
    this.warp = Math.max(0, (this.warp || 0) - dt * 0.8);
    this.warpScroll = (this.warpScroll || 0) + this.warp * this.warp * 2600 * dt;
    const scroll = f.scroll + this.warpScroll;

    // 1. The sky, half resolution.
    gl.bindFramebuffer(gl.FRAMEBUFFER, T.sky.fb);
    gl.viewport(0, 0, T.sky.w, T.sky.h);
    gl.disable(gl.BLEND);
    let p = this.progs.sky;
    gl.useProgram(p.p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.noise);
    gl.uniform1i(p.u.u_noise, 0);
    gl.uniform2f(p.u.u_res, T.sky.w, T.sky.h);
    gl.uniform4f(p.u.u_view, k, ox, oy, ch);
    gl.uniform1f(p.u.u_scroll, scroll);
    gl.uniform1f(p.u.u_time, f.time);
    gl.uniform1f(p.u.u_amount, sky.amount);
    gl.uniform1f(p.u.u_dust, sky.dust);
    gl.uniform3fv(p.u.u_deep, sky.deep);
    gl.uniform3fv(p.u.u_a, sky.a);
    gl.uniform3fv(p.u.u_b, sky.b);
    gl.uniform3fv(p.u.u_c, sky.c);
    gl.uniform3fv(p.u.u_planetCol, sky.planetCol);
    gl.uniform4fv(p.u.u_planet, sky.planet);
    gl.uniform1f(p.u.u_rings, sky.rings);
    gl.uniform1f(p.u.u_station, sky.station);
    gl.uniform1f(p.u.u_veins, sky.veins);
    gl.uniform1f(p.u.u_sun, sky.sun);
    // Photosensitive mode: no lightning in the storm's clouds.
    gl.uniform1f(p.u.u_storm, this.safe ? 0 : sky.storm || 0);
    gl.uniform1f(p.u.u_decor, this.decor ?? 1);
    gl.uniform1f(p.u.u_look, look);
    gl.uniform2f(p.u.u_seed, (f.sector * 3.17) % 8, (f.sector * 5.71 + f.loop * 2.3) % 8);
    gl.bindVertexArray(this.vaoFull);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    // 2. Scene: sky upscaled, gas, stars.
    gl.bindFramebuffer(gl.FRAMEBUFFER, T.scene.fb);
    gl.viewport(0, 0, T.w, T.h);
    this.blit(T.sky.tex, T.sky);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    if (f.gas && !this.noGas) {
      gl.bindTexture(gl.TEXTURE_2D, this.gasTex);
      if (this.gasSize[0] !== f.gasW) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, f.gasW, f.gasH, 0, gl.RGBA, gl.UNSIGNED_BYTE, f.gas);
        this.gasSize = [f.gasW, f.gasH];
      } else gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, f.gasW, f.gasH, gl.RGBA, gl.UNSIGNED_BYTE, f.gas);
      p = this.progs.gas;
      gl.useProgram(p.p);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.gasTex);
      gl.uniform1i(p.u.u_gas, 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.noise);
      gl.uniform1i(p.u.u_noise, 1);
      gl.uniform4f(p.u.u_view, k, ox, oy, ch);
      gl.uniform2f(p.u.u_canvas, T.w, T.h);
      gl.uniform1f(p.u.u_time, f.time);
      gl.uniform1f(p.u.u_scroll, f.scroll);
      gl.uniform1f(p.u.u_decor, 0.55 + 0.45 * (this.decor ?? 1));
      gl.uniform1f(p.u.u_shakeX, shake[0]);
      gl.uniform1f(p.u.u_shakeY, shake[1]);
      gl.bindVertexArray(this.vaoFull);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    p = this.progs.stars;
    gl.useProgram(p.p);
    gl.uniform4f(p.u.u_view, k, ox, oy, ch);
    gl.uniform2f(p.u.u_canvas, T.w, T.h);
    gl.uniform1f(p.u.u_scroll, scroll);
    gl.uniform1f(p.u.u_time, f.time);
    gl.uniform1f(p.u.u_look, look);
    gl.uniform1f(p.u.u_shakeX, shake[0]);
    gl.uniform1f(p.u.u_shakeY, shake[1]);
    gl.uniform1f(p.u.u_pxScale, Math.max(1, k * 0.9) * (1 + this.warp * 1.5));
    gl.bindVertexArray(this.vaoStars);
    gl.drawArrays(gl.POINTS, 0, this.starCount);

    // Dust in the gas.
    if (f.underCount) {
      p = this.progs.add;
      gl.useProgram(p.p);
      this.spriteUniforms(p, shake);
      this.drawInstances(this.vaoSprites.add, f.under, f.underCount);
    }
    // 3. Lit sprites (premultiplied alpha over).
    if (f.litCount) {
      p = this.progs.lit;
      gl.useProgram(p.p);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      this.spriteUniforms(p, shake);
      const n = Math.min(f.lights.length / 8, MAX_LIGHTS);
      for (let i = 0; i < n; i++) {
        const o = i * 8;
        this.lightData.set([f.lights[o], f.lights[o + 1], f.lights[o + 2], 0, f.lights[o + 3], f.lights[o + 4], f.lights[o + 5], f.lights[o + 6] * (this.safe ? 0.6 : 1)], i * 8);
      }
      gl.uniform4fv(p.u.u_lights, this.lightData);
      gl.uniform1i(p.u.u_nlights, n);
      gl.uniform3fv(p.u.u_ambient, sky.a.map((c, i) => 0.07 + c * 0.05 + sky.b[i] * 0.03));
      gl.uniform3f(p.u.u_key, 0.55, 0.55, 0.6);
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, this.atlasTex.normal);
      gl.uniform1i(p.u.u_normal, 3);
      this.drawInstances(this.vaoSprites.lit, f.lit, f.litCount);
    }
    // 4. Light.
    if (f.addCount) {
      p = this.progs.add;
      gl.useProgram(p.p);
      gl.blendFunc(gl.ONE, gl.ONE);
      this.spriteUniforms(p, shake);
      this.drawInstances(this.vaoSprites.add, f.add, f.addCount);
    }
    gl.disable(gl.BLEND);

    // 5. Bloom: bright parts, down, then up.
    const B = T.bloom;
    p = this.progs.bright;
    gl.useProgram(p.p);
    gl.bindFramebuffer(gl.FRAMEBUFFER, B[0].fb);
    gl.viewport(0, 0, B[0].w, B[0].h);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, T.scene.tex);
    gl.uniform1i(p.u.u_src, 0);
    gl.uniform2f(p.u.u_texel, 1 / T.w, 1 / T.h);
    gl.bindVertexArray(this.vaoFull);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    p = this.progs.down;
    gl.useProgram(p.p);
    for (let i = 1; i < B.length; i++) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, B[i].fb);
      gl.viewport(0, 0, B[i].w, B[i].h);
      gl.bindTexture(gl.TEXTURE_2D, B[i - 1].tex);
      gl.uniform1i(p.u.u_src, 0);
      gl.uniform2f(p.u.u_texel, 1 / B[i - 1].w, 1 / B[i - 1].h);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    p = this.progs.up;
    gl.useProgram(p.p);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    for (let i = B.length - 1; i > 0; i--) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, B[i - 1].fb);
      gl.viewport(0, 0, B[i - 1].w, B[i - 1].h);
      gl.bindTexture(gl.TEXTURE_2D, B[i].tex);
      gl.uniform1i(p.u.u_src, 0);
      gl.uniform2f(p.u.u_texel, 1 / B[i].w, 1 / B[i].h);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    gl.disable(gl.BLEND);

    // 6. The final image.
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, T.w, T.h);
    p = this.progs.final;
    gl.useProgram(p.p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, T.scene.tex);
    gl.uniform1i(p.u.u_scene, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, B[0].tex);
    gl.uniform1i(p.u.u_bloom, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.noise);
    gl.uniform1i(p.u.u_noise, 2);
    const nw = Math.min(f.waves.length / 4, MAX_WAVES);
    this.waveData.fill(0);
    this.waveData.set(f.waves.subarray(0, nw * 4));
    gl.uniform4fv(p.u.u_waves, this.waveData);
    gl.uniform1i(p.u.u_nwaves, nw);
    gl.uniform4f(p.u.u_view, k, ox, oy, ch);
    gl.uniform2f(p.u.u_canvas, T.w, T.h);
    gl.uniform1f(p.u.u_chroma, (f.chroma + this.warp * 1.5) * (this.safe ? 0.25 : 1));
    gl.uniform1f(p.u.u_flash, f.flash * 0.6);
    gl.uniform1f(p.u.u_time, f.time);
    gl.uniform1f(p.u.u_bloomK, (this.hdr ? 0.9 : 1.4) * (this.safe ? 0.75 : 1));
    gl.uniform1f(p.u.u_danger, f.danger);
    gl.uniform1f(p.u.u_pulse, this.safe ? 0 : 1);
    gl.uniform1f(p.u.u_vignette, 1.1);
    gl.uniform3f(p.u.u_hole, f.hole[0], f.hole[1], f.hole[2]);
    gl.bindVertexArray(this.vaoFull);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
  }

  // Starts the jump to hyperspace effect.
  jump() {
    this.warp = 1;
  }

  blit(tex) {
    const gl = this.gl;
    const p = this.progs.down;
    gl.useProgram(p.p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(p.u.u_src, 0);
    gl.uniform2f(p.u.u_texel, 0, 0);
    gl.bindVertexArray(this.vaoFull);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  spriteUniforms(p, shake) {
    const gl = this.gl;
    const [k, ox, oy, ch] = this.view;
    gl.uniform4f(p.u.u_view, k, ox, oy, ch);
    gl.uniform2f(p.u.u_canvas, this.targets.w, this.targets.h);
    gl.uniform2f(p.u.u_shake, shake[0], shake[1]);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.atlasTex.albedo);
    gl.uniform1i(p.u.u_albedo, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.atlasTex.emissive);
    gl.uniform1i(p.u.u_emissive, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.framesTex);
    gl.uniform1i(p.u.u_frames, 2);
  }

  drawInstances(vao, data, count) {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instances);
    gl.bufferData(gl.ARRAY_BUFFER, data.subarray(0, count * FLOATS), gl.STREAM_DRAW);
    gl.bindVertexArray(vao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    gl.bindVertexArray(null);
  }
}
