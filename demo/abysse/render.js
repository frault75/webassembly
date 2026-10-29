// Abysse's renderer, WebGL2. Each frame:
//   1. the world, one full-screen pass: the rock shaped from the engine's
//      distance field (with relief, strata, crystal veins), the water whose
//      colour and light follow the depth, sun shafts near the surface, the
//      lamp's beam with soft shadows cast by the rock, marine snow that
//      glitters in the beam, silt, sonar echoes on the walls, distant walls in
//      parallax, the surface and the sky above it;
//   2. creatures, the sub and what lies on the rock, lit by the lamp (the
//      engine tells each sprite how much of the beam reaches it), the lights
//      of the deep and the sun, with the colours the water absorbs;
//   3. glows and particles, added in high dynamic range;
//   4. bloom, tone mapping, vignette, damage and pressure effects, grain.

const QUAD = new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]);
const FLOATS = 16; // per instance: x y angle w h frame flash glow r g b a shade depth - -
const MAX_LIGHTS = 24;
const MAX_WAVES = 4;
export const VIEW_W = 360; // world units across a phone held upright
export const VIEW_H = 600;

const VERT_FULL = `#version 300 es
layout(location = 0) in vec2 a_pos;
out vec2 v_uv;
void main() { v_uv = a_pos; gl_Position = vec4(a_pos * 2.0 - 1.0, 0.0, 1.0); }`;

// Shared: the colour of the water and the light of the sun with depth (metres).
const DEPTH = `
vec3 waterColor(float m) {
  vec3 c0 = vec3(0.06, 0.34, 0.42);
  vec3 c1 = vec3(0.018, 0.13, 0.24);
  vec3 c2 = vec3(0.006, 0.04, 0.10);
  vec3 c3 = vec3(0.0025, 0.012, 0.034);
  vec3 c4 = vec3(0.0016, 0.0035, 0.012);
  vec3 c5 = vec3(0.0035, 0.0018, 0.009);
  if (m < 120.0) return mix(c0, c1, smoothstep(0.0, 120.0, m));
  if (m < 450.0) return mix(c1, c2, smoothstep(120.0, 450.0, m));
  if (m < 1200.0) return mix(c2, c3, smoothstep(450.0, 1200.0, m));
  if (m < 2500.0) return mix(c3, c4, smoothstep(1200.0, 2500.0, m));
  return mix(c4, c5, smoothstep(2500.0, 4000.0, m));
}
float sunAt(float m) { return exp(-max(m, 0.0) / 55.0); }
vec3 absorb(float m) { return mix(vec3(1.0), vec3(0.35, 0.7, 0.95), smoothstep(0.0, 60.0, m)); }
`;

// ---------- the world ----------
const FRAG_WORLD = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o;
uniform sampler2D u_cave, u_silt, u_noise;
uniform vec2 u_caveSize, u_siltOrigin, u_siltSize, u_canvas;
uniform vec4 u_view; // k (pixels per unit), camera x, camera y, -
uniform vec4 u_lamp, u_lamp2; // x y angle half ; range power on -
uniform vec4 u_lights[${MAX_LIGHTS * 2}];
uniform int u_nlights;
uniform vec4 u_waves[${MAX_WAVES}];
uniform int u_nwaves;
uniform float u_time;
uniform vec2 u_shake;
${DEPTH}
float n1(vec2 p) { return texture(u_noise, p).r; }
float n2(vec2 p) { return texture(u_noise, p).g; }
float n3(vec2 p) { return texture(u_noise, p).b; }
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }

// The rock's signed distance (units, positive in the water) with fine relief.
float caveRaw(vec2 w) {
  if (w.x < 0.0 || w.x > u_caveSize.x) return -60.0;
  if (w.y < 0.0) return 200.0 - w.y;
  vec4 t = texture(u_cave, vec2(w.x / u_caveSize.x, max(w.y, 2.0) / u_caveSize.y));
  float fine = (t.r * 2.0 - 1.0) * 16.0;
  float coarse = (t.g * 2.0 - 1.0) * 128.0;
  return abs(coarse) < 14.0 ? fine : coarse;
}
float cave(vec2 w) {
  float d = caveRaw(w);
  if (abs(d) > 20.0) return d;
  return d + (n2(w / 260.0) - 0.5) * 7.0 + (n3(w / 70.0) - 0.5) * 2.5;
}
float caveCoarse(vec2 w) {
  if (w.x < 0.0 || w.x > u_caveSize.x) return -60.0;
  if (w.y < 0.0) return 200.0;
  return (texture(u_cave, vec2(w.x / u_caveSize.x, max(w.y, 2.0) / u_caveSize.y)).g * 2.0 - 1.0) * 128.0;
}

// Soft shadow of the rock between a point and the lamp.
float shadow(vec2 p, vec2 lp) {
  vec2 dir = lp - p;
  float L = length(dir);
  dir /= max(L, 0.001);
  float res = 1.0;
  float t = 3.0;
  for (int i = 0; i < 16; i++) {
    if (t >= L - 6.0) break;
    float h = caveCoarse(p + dir * t);
    if (h < 0.5) return 0.0;
    res = min(res, 5.0 * h / t);
    t += clamp(h, 3.0, 48.0);
  }
  return clamp(res, 0.0, 1.0);
}

// How much of the lamp's light reaches a point of the water (cone, falloff).
float beam(vec2 w, out float dist) {
  vec2 d = w - u_lamp.xy;
  dist = length(d);
  if (u_lamp2.z < 0.5 || dist > u_lamp2.x) return 0.0;
  vec2 dir = vec2(cos(u_lamp.z), sin(u_lamp.z));
  float c = dot(d / max(dist, 0.001), dir);
  float cone = smoothstep(cos(u_lamp.w + 0.1), cos(u_lamp.w * 0.5), c);
  float att = pow(clamp(1.0 - dist / u_lamp2.x, 0.0, 1.0), 1.5);
  return cone * att;
}

vec3 rockAlbedo(float mat, float v, vec2 w, vec2 nrm, float depthIn) {
  vec3 a0 = vec3(0.62, 0.52, 0.40), b0 = vec3(0.70, 0.42, 0.45); // reef limestone, coralline
  vec3 a1 = vec3(0.36, 0.40, 0.36), b1 = vec3(0.28, 0.42, 0.30); // slope rock, algae
  vec3 a2 = vec3(0.28, 0.31, 0.38), b2 = vec3(0.34, 0.33, 0.40); // twilight basalt
  vec3 a3 = vec3(0.17, 0.16, 0.18), b3 = vec3(0.30, 0.20, 0.15); // abyssal basalt, rust
  vec3 a4 = vec3(0.09, 0.085, 0.11), b4 = vec3(0.16, 0.12, 0.22); // trench glass
  float m = clamp(mat, 0.0, 4.0);
  vec3 A = m < 1.0 ? mix(a0, a1, m) : m < 2.0 ? mix(a1, a2, m - 1.0) : m < 3.0 ? mix(a2, a3, m - 2.0) : mix(a3, a4, m - 3.0);
  vec3 B = m < 1.0 ? mix(b0, b1, m) : m < 2.0 ? mix(b1, b2, m - 1.0) : m < 3.0 ? mix(b2, b3, m - 2.0) : mix(b3, b4, m - 3.0);
  float strata = n1(vec2(w.x / 900.0, w.y / 140.0));
  float grain = n1(w / 22.0) * 0.5 + n3(w / 9.0) * 0.5;
  vec3 c = mix(A, B, smoothstep(0.35, 0.75, v + (strata - 0.5) * 0.6));
  c *= 0.72 + 0.4 * grain;
  c *= 0.85 + 0.3 * smoothstep(0.3, 0.7, strata);
  // Cracks.
  float cr = abs(n2(w / 160.0) - 0.5);
  c *= 0.75 + 0.25 * smoothstep(0.0, 0.03, cr);
  // Sand on the floors near the surface.
  float up = smoothstep(0.35, 0.8, -nrm.y) * smoothstep(9.0, 0.0, depthIn) * (1.0 - smoothstep(0.8, 1.6, m));
  c = mix(c, vec3(0.78, 0.7, 0.55) * (0.85 + 0.3 * n3(w / 5.0)), up * 0.85);
  return c;
}

void main() {
  vec2 px = vec2(v_uv.x, 1.0 - v_uv.y) * u_canvas + u_shake;
  vec2 w = u_view.yz + (px - u_canvas * 0.5) / u_view.x;
  float m = w.y / 8.0;
  float t = u_time;
  vec3 water = waterColor(m);
  float sun = sunAt(m);
  vec3 col;
  // Above the surface: the sky, seen through the moving water line.
  float surf = sin(w.x / 61.0 + t * 1.1) * 2.2 + sin(w.x / 23.0 - t * 1.7) * 0.9;
  if (w.y < surf) {
    float hgt = clamp((surf - w.y) / 400.0, 0.0, 1.0);
    // Seen from below, the world above is a bright, rippling window.
    float rip = n2(vec2(w.x / 90.0 + t * 0.03, w.y / 40.0 - t * 0.05)) * n1(vec2(w.x / 33.0 - t * 0.04, w.y / 20.0));
    col = mix(vec3(0.42, 0.7, 0.78), vec3(0.16, 0.34, 0.55), hgt) * (0.55 + 0.6 * rip);
    col += vec3(1.0, 0.95, 0.8) * pow(max(0.0, 1.0 - length(vec2(w.x - u_view.y - 80.0, (w.y + 260.0) * 0.6)) / 240.0), 3.0) * 0.6;
    o = vec4(col, 1.0);
    return;
  }
  float d = cave(w);
  float lampDist;
  float lampK = beam(w, lampDist);
  vec2 lampDir = vec2(cos(u_lamp.z), sin(u_lamp.z));
  vec3 lampCol = vec3(1.0, 0.9, 0.75) * u_lamp2.y;
  if (d < 0.0) {
    // ---------- rock ----------
    float depthIn = -d;
    vec4 tx = texture(u_cave, vec2(w.x / u_caveSize.x, max(w.y, 2.0) / u_caveSize.y));
    float mat = tx.b * 5.0;
    float vary = tx.a;
    vec2 nrm = vec2(0.0, -1.0);
    vec3 N = vec3(0.0, 0.0, 1.0);
    if (depthIn < 26.0) {
      float e = 1.6;
      float dx = cave(w + vec2(e, 0.0)) - cave(w - vec2(e, 0.0));
      float dy = cave(w + vec2(0.0, e)) - cave(w - vec2(0.0, e));
      nrm = normalize(vec2(dx, dy) + 1e-4);
      float bevel = 2.2 * exp(-depthIn / 6.0);
      vec2 bump = (vec2(n3(w / 11.0), n3(w / 11.0 + 0.37)) - 0.5) * 1.4;
      N = normalize(vec3(nrm * bevel + bump * 0.6, 1.0));
    }
    vec3 alb = rockAlbedo(mat, vary, w, nrm, depthIn);
    vec3 light = water * 0.9 + 0.004;
    // The sun from above, and caustics near the surface.
    float sk = max(dot(N, normalize(vec3(0.25, -1.0, 0.55))), 0.0);
    light += vec3(0.9, 1.0, 1.0) * sun * sk * 1.3;
    float ca = pow(n2(w / 75.0 + vec2(t * 0.02, t * 0.013)) * n2(w / 52.0 - vec2(t * 0.017, 0.0)) * 2.6, 3.0);
    light += vec3(0.7, 1.0, 1.0) * ca * sun * 0.7 * max(-nrm.y, 0.25);
    // The lamp, with the shadows of the rock.
    if (u_lamp2.z > 0.5) {
      vec3 Lv = vec3(u_lamp.xy - w, 22.0);
      float Ld = length(Lv);
      float c = dot(-(Lv.xy) / max(length(Lv.xy), 0.001), lampDir);
      float cone = smoothstep(cos(u_lamp.w + 0.14), cos(u_lamp.w * 0.5), c);
      float att = pow(clamp(1.0 - Ld / (u_lamp2.x * 1.05), 0.0, 1.0), 1.4);
      float spill = smoothstep(70.0, 0.0, Ld) * 0.35;
      float k = max(cone * att, spill);
      if (k > 0.003) {
        float sh = shadow(w + nrm * (depthIn + 2.5), u_lamp.xy);
        light += lampCol * k * max(dot(N, Lv / Ld), 0.0) * sh * 2.6;
      }
    }
    // The lights of the deep.
    for (int i = 0; i < ${MAX_LIGHTS}; i++) {
      if (i >= u_nlights) break;
      vec4 p = u_lights[i * 2];
      vec4 c = u_lights[i * 2 + 1];
      vec3 Lv = vec3(p.xy - w, p.z * 0.18);
      float Ld = length(Lv);
      float att = max(0.0, 1.0 - Ld / p.z);
      light += c.rgb * c.a * att * att * max(dot(N, Lv / Ld), 0.0) * 1.8;
    }
    // Only the face of the rock takes light; inside, the mass of the cave.
    float face = exp(-depthIn / 9.0);
    // Inside, the mass of the cave keeps a dim texture.
    vec3 inner = alb * (water * 0.75 + 0.003 + vec3(0.2, 0.26, 0.28) * sun * 0.25) * absorb(m) * (0.55 + 0.45 * n1(w / 120.0));
    col = mix(inner, alb * light * absorb(m), face) * mix(1.0, 0.55, smoothstep(30.0, 120.0, depthIn));
    // A faint cold rim keeps the walls readable in the dark.
    col += vec3(0.05, 0.12, 0.18) * 0.1 * exp(-depthIn / 2.5) * (1.0 - sun);
    // Mineral veins glow faintly in the deep rock.
    float vein = smoothstep(0.965, 0.995, n1(w / 210.0 + 0.31)) * smoothstep(2.6, 3.4, mat);
    col += mix(vec3(0.3, 0.8, 1.0), vec3(0.8, 0.4, 1.0), smoothstep(3.4, 4.0, mat)) * vein * 0.12 * (0.7 + 0.3 * sin(t + w.x * 0.01));
    // Sonar echoes trace the walls.
    for (int i = 0; i < ${MAX_WAVES}; i++) {
      if (i >= u_nwaves) break;
      vec4 s = u_waves[i];
      float ring = exp(-pow((length(w - s.xy) - s.z) / 16.0, 2.0));
      col += vec3(0.25, 0.85, 1.0) * ring * s.w * exp(-depthIn / 4.0) * 1.6;
      col += vec3(0.25, 0.85, 1.0) * smoothstep(s.z, 0.0, length(w - s.xy)) * s.w * exp(-depthIn / 2.0) * 0.12;
    }
  } else {
    // ---------- water ----------
    col = water * (0.6 + 0.4 * sun);
    // A soft contact shadow where the water meets the rock.
    col *= mix(0.5, 1.0, smoothstep(0.0, 16.0, d));
    // Distant walls, in parallax: tall soft masses of rock fading into the water.
    for (int l = 0; l < 2; l++) {
      float par = l == 0 ? 0.45 : 0.7;
      vec2 P = u_view.yz + (w - u_view.yz) * par + float(l) * 913.0;
      float b = n2(vec2(P.x / 1500.0, P.y / 3600.0)) * 0.62 + n2(vec2(P.x / 520.0, P.y / 1100.0) + 0.4) * 0.28 + n2(P / 180.0 + 0.7) * 0.1;
      b += smoothstep(200.0, 0.0, d) * 0.1;
      float mask = smoothstep(0.5, 0.62, b);
      vec3 wallc = water * (l == 0 ? 0.32 : 0.5) + vec3(0.45, 0.8, 1.0) * sun * 0.035;
      col = mix(col, wallc, mask * (l == 0 ? 0.65 : 0.4));
    }
    // Sun shafts near the surface, cut by the rock above.
    if (sun > 0.01) {
      float u = (w.x + w.y * 0.3) / 60.0;
      float rays = pow(n1(vec2(u * 0.23, t * 0.01)) * n2(vec2(u * 0.07 + 0.3, t * 0.005)) * 1.9, 2.2);
      rays *= smoothstep(0.0, 90.0, w.y) * (0.6 + 0.4 * n3(vec2(u * 0.5, w.y / 300.0 - t * 0.02)));
      float occ = 1.0;
      vec2 up = normalize(vec2(-0.3, -1.0));
      for (int i = 1; i <= 6; i++) {
        float h = caveCoarse(w + up * float(i) * 45.0);
        occ *= smoothstep(-4.0, 10.0, h);
      }
      col += vec3(0.55, 0.9, 1.0) * rays * sun * occ * 0.4;
      col += vec3(0.5, 0.85, 1.0) * sun * 0.04;
    }
    // The beam, with the shadows the rock casts through the water.
    float sh = 1.0;
    if (lampK > 0.002) sh = shadow(w, u_lamp.xy);
    float silt = texture(u_silt, (w - u_siltOrigin) / u_siltSize).r;
    float lit = lampK * sh;
    // Streaks in the beam, from the particles in the water.
    float streak = 0.75 + 0.5 * n1(vec2(atan(w.y - u_lamp.y, w.x - u_lamp.x) * 6.0, lampDist / 400.0 - t * 0.05));
    col += lampCol * lit * (0.075 + silt * 0.9) * streak;
    col += lampCol * exp(-lampDist / 14.0) * 0.25 * u_lamp2.z;
    // The lights of the deep, as halos in the water.
    float glowSum = 0.0;
    for (int i = 0; i < ${MAX_LIGHTS}; i++) {
      if (i >= u_nlights) break;
      vec4 p = u_lights[i * 2];
      vec4 c = u_lights[i * 2 + 1];
      float dd = length(w - p.xy) / (p.z * 0.55);
      float g = exp(-dd * dd) * c.a;
      col += c.rgb * g * 0.16;
      glowSum += g;
    }
    // Marine snow: specks drifting down, glittering in the beam.
    for (int l = 0; l < 2; l++) {
      float s = l == 0 ? 11.0 : 17.0;
      vec2 P = w * (l == 0 ? 1.0 : 0.8) + vec2(sin(t * 0.1 + float(l)) * 6.0, -t * (l == 0 ? 3.0 : 2.0)) + float(l) * 37.0;
      vec2 cell = floor(P / s);
      float h = hash(cell);
      if (h > 0.8) {
        vec2 c = (cell + 0.5 + (vec2(hash(cell + 3.1), hash(cell + 7.7)) - 0.5) * 0.7) * s;
        float r = length(P - c);
        float speck = smoothstep(l == 0 ? 0.9 : 0.7, 0.0, r);
        col += vec3(0.85, 0.95, 1.0) * speck * (0.03 * (0.3 + sun) + lit * 2.2 + glowSum * 0.25);
      }
    }
    // Far below the sun, the deep has its own stars: specks of distant life in parallax.
    float deep = smoothstep(500.0, 1500.0, m);
    if (deep > 0.0) {
      vec2 P = u_view.yz + (w - u_view.yz) * 0.35;
      vec2 cell = floor(P / 9.0);
      float h = hash(cell + 11.0);
      if (h > 0.985) {
        vec2 c = (cell + 0.5 + (vec2(hash(cell + 1.3), hash(cell + 2.9)) - 0.5) * 0.6) * 9.0;
        float r = length(P - c);
        float tw = 0.5 + 0.5 * sin(t * (0.6 + h * 3.0) + h * 40.0);
        vec3 lc = mix(vec3(0.3, 0.8, 1.0), vec3(0.7, 0.45, 1.0), hash(cell + 5.0));
        col += lc * smoothstep(0.9, 0.0, r) * tw * deep * 0.22;
      }
    }
    // Silt clouds.
    vec3 siltc = mix(vec3(0.16, 0.15, 0.12), vec3(0.10, 0.11, 0.13), smoothstep(100.0, 900.0, m));
    col = mix(col, siltc * (0.2 + sun * 2.0 + lit * 4.0), clamp(silt * 0.85, 0.0, 0.85));
    // Sonar ring through the water.
    for (int i = 0; i < ${MAX_WAVES}; i++) {
      if (i >= u_nwaves) break;
      vec4 s = u_waves[i];
      float ring = exp(-pow((length(w - s.xy) - s.z) / 5.0, 2.0));
      col += vec3(0.25, 0.85, 1.0) * ring * s.w * 0.08;
    }
    // The underside of the surface: bright and rippled.
    float under = smoothstep(14.0, 0.0, w.y - surf);
    col += vec3(0.6, 0.95, 1.0) * under * (0.6 + 0.4 * n1(vec2(w.x / 40.0 + t * 0.05, t * 0.1)));
  }
  o = vec4(col, 1.0);
}`;

// ---------- sprites ----------
const VERT_SPRITE = `#version 300 es
in vec2 a_corner;
in vec4 a_i0; // x y angle w
in vec4 a_i1; // h frame flash glow
in vec4 a_i2; // r g b a
in vec4 a_i3; // shade depth - -
uniform highp sampler2D u_frames;
uniform vec4 u_view;
uniform vec2 u_canvas;
uniform vec2 u_shake;
out vec2 v_uv;
out vec2 v_world;
out vec4 v_tint;
out vec2 v_fx;
out vec3 v_rot;
out vec2 v_extra;
void main() {
  int f = int(a_i1.y + 0.5);
  vec4 rect = texelFetch(u_frames, ivec2(f, 0), 0);
  vec4 piv = texelFetch(u_frames, ivec2(f, 1), 0);
  if (rect.z <= rect.x) { gl_Position = vec4(-2.0, -2.0, 0.0, 1.0); return; }
  vec2 size = vec2(a_i0.w, a_i1.x);
  vec2 local = (a_corner - piv.xy) * size;
  float c = cos(a_i0.z), s = sin(a_i0.z);
  vec2 world = a_i0.xy + vec2(local.x * c - local.y * s, local.x * s + local.y * c);
  // Far things move less with the camera.
  float par = 1.0 / (1.0 + a_i3.y);
  vec2 screenW = u_view.yz + (world - u_view.yz) * par;
  vec2 px = (screenW - u_view.yz) * u_view.x + u_canvas * 0.5 - u_shake;
  gl_Position = vec4(px / u_canvas * 2.0 - 1.0, 0.0, 1.0);
  gl_Position.y = -gl_Position.y;
  v_uv = mix(rect.xy, rect.zw, a_corner);
  v_world = world;
  v_tint = a_i2;
  v_fx = a_i1.zw;
  v_rot = vec3(c, s, a_i0.w < 0.0 ? -1.0 : 1.0);
  v_extra = a_i3.xy;
}`;

const FRAG_LIT = `#version 300 es
precision highp float;
in vec2 v_uv;
in vec2 v_world;
in vec4 v_tint;
in vec2 v_fx;
in vec3 v_rot;
in vec2 v_extra;
out vec4 o;
uniform sampler2D u_albedo, u_emissive, u_normal;
uniform vec4 u_lamp, u_lamp2;
uniform vec4 u_lights[${MAX_LIGHTS * 2}];
uniform int u_nlights;
${DEPTH}
void main() {
  vec4 a = texture(u_albedo, v_uv);
  vec3 e = pow(texture(u_emissive, v_uv).rgb, vec3(2.2));
  // Glows may reach past the body (a lure, the eyes, a lamp): keep them as light.
  if (a.a < 0.02 && max(e.r, max(e.g, e.b)) < 0.02) discard;
  float m = v_world.y / 8.0;
  vec3 albedo = pow(a.rgb, vec3(2.2)) * v_tint.rgb;
  vec3 nt = texture(u_normal, v_uv).xyz * 2.0 - 1.0;
  nt.x *= v_rot.z;
  vec3 n = normalize(vec3(nt.x * v_rot.x - nt.y * v_rot.y, nt.x * v_rot.y + nt.y * v_rot.x, nt.z));
  vec3 water = waterColor(m);
  float sun = sunAt(m);
  // Ambient light and the sun: colours fade to blue with depth.
  vec3 amb = (water * 1.4 + 0.006 + vec3(0.9, 1.0, 1.0) * sun * (0.35 + 0.9 * max(dot(n, normalize(vec3(0.2, -1.0, 0.5))), 0.0))) * absorb(m);
  vec3 light = amb;
  // The lamp: its cone, its reach, the shade the engine measured.
  if (u_lamp2.z > 0.5) {
    vec3 Lv = vec3(u_lamp.xy - v_world, 20.0);
    float Ld = length(Lv);
    vec2 dir = vec2(cos(u_lamp.z), sin(u_lamp.z));
    float c = dot(-(Lv.xy) / max(length(Lv.xy), 0.001), dir);
    float cone = smoothstep(cos(u_lamp.w + 0.14), cos(u_lamp.w * 0.5), c);
    float att = pow(clamp(1.0 - Ld / (u_lamp2.x * 1.05), 0.0, 1.0), 1.4);
    float spill = smoothstep(60.0, 0.0, Ld) * 0.5;
    light += vec3(1.0, 0.9, 0.75) * u_lamp2.y * max(cone * att * v_extra.x, spill) * (0.3 + 0.7 * max(dot(n, Lv / Ld), 0.0)) * 2.8;
  }
  for (int i = 0; i < ${MAX_LIGHTS}; i++) {
    if (i >= u_nlights) break;
    vec4 p = u_lights[i * 2];
    vec4 c = u_lights[i * 2 + 1];
    vec3 Lv = vec3(p.xy - v_world, p.z * 0.2);
    float Ld = length(Lv);
    float att = max(0.0, 1.0 - Ld / p.z);
    light += c.rgb * c.a * att * att * (0.3 + 0.7 * max(dot(n, Lv / Ld), 0.0)) * 2.0;
  }
  vec3 col = albedo * light;
  col = mix(col, col * 0.4 + vec3(1.6, 1.7, 1.8), v_fx.x * 0.6);
  // Far layers sink into the water.
  col = mix(col, water * 0.6, clamp(v_extra.y * 0.6, 0.0, 0.9));
  o = vec4((col * a.a + e * v_fx.y * 2.4) * v_tint.a, a.a * v_tint.a);
}`;

const FRAG_ADD = `#version 300 es
precision highp float;
in vec2 v_uv;
in vec2 v_world;
in vec4 v_tint;
in vec2 v_fx;
in vec3 v_rot;
in vec2 v_extra;
out vec4 o;
uniform sampler2D u_albedo, u_emissive;
void main() {
  vec4 a = texture(u_albedo, v_uv);
  vec3 e = texture(u_emissive, v_uv).rgb;
  vec3 base = pow(a.rgb, vec3(2.2)) * a.a + pow(e, vec3(2.2)) * v_fx.y;
  o = vec4(base * v_tint.rgb * v_tint.a * 1.5, 0.0);
}`;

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
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) c += texture(u_src, v_uv + vec2(x, y) * u_texel).rgb;
  c /= 9.0;
  float l = max(c.r, max(c.g, c.b));
  o = vec4(c * smoothstep(0.45, 1.5, l), 1.0);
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
uniform sampler2D u_scene, u_bloom, u_noise;
uniform vec2 u_canvas;
uniform float u_time, u_flash, u_danger, u_vignette, u_stress, u_bloomK, u_fade;
vec3 aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
void main() {
  vec2 uv = v_uv;
  // Pressure on the hull: the view trembles and bends a little.
  if (u_stress > 0.0) {
    float s = min(u_stress, 1.5);
    uv += vec2(sin(uv.y * 40.0 + u_time * 13.0), cos(uv.x * 35.0 - u_time * 11.0)) * 0.0015 * s;
  }
  vec2 cdir = (uv - 0.5) * (0.002 + u_flash * 0.012);
  vec3 col;
  col.r = texture(u_scene, uv + cdir).r;
  col.g = texture(u_scene, uv).g;
  col.b = texture(u_scene, uv - cdir).b;
  col += texture(u_bloom, uv).rgb * u_bloomK;
  col = aces(col * 1.15);
  vec2 vv = v_uv - 0.5;
  col *= 1.0 - dot(vv, vv) * u_vignette;
  // Damage and danger: red at the edges.
  float edge = smoothstep(0.32, 0.8, length(vv * vec2(1.0, 0.75)));
  col = mix(col, vec3(0.5, 0.02, 0.03), edge * (u_flash * 0.6 + u_danger * (0.12 + 0.08 * sin(u_time * 5.0))));
  float grain = texture(u_noise, v_uv * u_canvas / 256.0 + fract(u_time * 7.3) * vec2(0.37, 0.71)).a - 0.5;
  col += grain * 0.014 * (0.25 + dot(col, vec3(0.33)));
  col *= u_fade;
  o = vec4(pow(max(col, 0.0), vec3(1.0 / 2.2)), 1.0);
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
  let seed = 7654321;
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
  constructor(canvas, { atlas, names, caveW, caveRing, caveCell, siltW, siltH, siltCell }) {
    this.canvas = canvas;
    const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, premultipliedAlpha: false, powerPreference: "high-performance", preserveDrawingBuffer: false });
    if (!gl) throw new Error("WebGL2 indisponible");
    this.gl = gl;
    this.hdr = !!(gl.getExtension("EXT_color_buffer_float") || gl.getExtension("EXT_color_buffer_half_float"));
    this.progs = {
      world: compile(gl, VERT_FULL, FRAG_WORLD),
      lit: compile(gl, VERT_SPRITE, FRAG_LIT),
      add: compile(gl, VERT_SPRITE, FRAG_ADD),
      bright: compile(gl, VERT_FULL, FRAG_BRIGHT),
      down: compile(gl, VERT_FULL, FRAG_DOWN),
      up: compile(gl, VERT_FULL, FRAG_UP),
      final: compile(gl, VERT_FULL, FRAG_FINAL),
      normals: compile(gl, VERT_FULL, FRAG_NORMALS),
    };
    this.noise = noiseTexture(gl);
    this.quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.bufferData(gl.ARRAY_BUFFER, QUAD, gl.STATIC_DRAW);
    this.instances = gl.createBuffer();
    this.vaoFull = this.makeFullVao();
    this.vaoSprites = { lit: this.makeSpriteVao(this.progs.lit.p), add: this.makeSpriteVao(this.progs.add.p) };
    // The art.
    this.atlasTex = { albedo: this.texFromCanvas(atlas.albedo, true), emissive: this.texFromCanvas(atlas.emissive, true) };
    this.atlasTex.normal = this.normalsFrom(this.texFromCanvas(atlas.relief, false), atlas.width, atlas.height);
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
    // The cave: a ring of rows that wraps vertically.
    this.cave = { w: caveW, ring: caveRing, cell: caveCell };
    this.caveTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.caveTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, caveW, caveRing, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    // The silt.
    this.silt = { w: siltW, h: siltH, cell: siltCell };
    this.siltTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.siltTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, siltW, siltH, 0, gl.RED, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.scale = Math.min(window.devicePixelRatio || 1, 2);
    this.targets = null;
    this.lightData = new Float32Array(MAX_LIGHTS * 8);
    this.waveData = new Float32Array(MAX_WAVES * 4);
    this.fade = 1;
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
    for (const [name, off] of [["a_i0", 0], ["a_i1", 16], ["a_i2", 32], ["a_i3", 48]]) {
      const l = gl.getAttribLocation(p, name);
      if (l < 0) continue;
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

  // The canvas follows the window at `scale` device pixels per CSS pixel.
  resize(cssW, cssH, scale = this.scale) {
    this.scale = scale;
    const w = Math.max(2, Math.round(cssW * scale));
    const h = Math.max(2, Math.round(cssH * scale));
    this.k = Math.min(cssW / VIEW_W, cssH / VIEW_H) * scale;
    this.css = { w: cssW, h: cssH };
    if (this.targets && this.targets.w === w && this.targets.h === h) return;
    const gl = this.gl;
    if (this.targets) {
      for (const t of [this.targets.scene, ...this.targets.bloom]) {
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
    this.targets = { w, h, scene: this.target(w, h, true), bloom };
  }

  // World → CSS pixels (for the page's overlays), given the last camera.
  toScreen(x, y) {
    const k = this.k / this.scale;
    return { x: (x - this.cam[0]) * k + this.css.w / 2, y: (y - this.cam[1]) * k + this.css.h / 2, k };
  }

  // The cave rows that changed, from the engine's memory.
  uploadCave(ring, spans) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.caveTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    const W = this.cave.w;
    for (let i = 0; i < spans.length; i += 2) {
      const start = spans[i];
      const n = spans[i + 1];
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, start, W, n, gl.RGBA, gl.UNSIGNED_BYTE, ring.subarray(start * W * 4, (start + n) * W * 4));
    }
  }

  draw(f) {
    const gl = this.gl;
    const T = this.targets;
    const k = this.k;
    const h = f.hud;
    this.cam = [h[20], h[21]];
    const shake = [(Math.random() - 0.5) * f.shake * k * 0.6, (Math.random() - 0.5) * f.shake * k * 0.6];
    gl.bindTexture(gl.TEXTURE_2D, this.siltTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, this.silt.w, this.silt.h, gl.RED, gl.UNSIGNED_BYTE, f.silt);
    const nl = Math.min(f.lights.length / 8, MAX_LIGHTS);
    for (let i = 0; i < nl; i++) {
      const o = i * 8;
      this.lightData.set([f.lights[o], f.lights[o + 1], f.lights[o + 2], 0, f.lights[o + 3], f.lights[o + 4], f.lights[o + 5], f.lights[o + 6]], i * 8);
    }
    const nw = Math.min(f.waves.length / 4, MAX_WAVES);
    this.waveData.fill(0);
    this.waveData.set(f.waves.subarray(0, nw * 4));
    const lamp = [h[14], h[15], h[16], h[17]];
    const lamp2 = [h[18], h[19], h[13], 0];

    // 1. The world.
    gl.bindFramebuffer(gl.FRAMEBUFFER, T.scene.fb);
    gl.viewport(0, 0, T.w, T.h);
    gl.disable(gl.BLEND);
    let p = this.progs.world;
    gl.useProgram(p.p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.caveTex);
    gl.uniform1i(p.u.u_cave, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.siltTex);
    gl.uniform1i(p.u.u_silt, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.noise);
    gl.uniform1i(p.u.u_noise, 2);
    gl.uniform2f(p.u.u_caveSize, this.cave.w * this.cave.cell, this.cave.ring * this.cave.cell);
    gl.uniform2f(p.u.u_siltOrigin, h[34], h[35]);
    gl.uniform2f(p.u.u_siltSize, this.silt.w * this.silt.cell, this.silt.h * this.silt.cell);
    gl.uniform2f(p.u.u_canvas, T.w, T.h);
    gl.uniform4f(p.u.u_view, k, h[20], h[21], 0);
    gl.uniform4fv(p.u.u_lamp, lamp);
    gl.uniform4fv(p.u.u_lamp2, lamp2);
    gl.uniform4fv(p.u.u_lights, this.lightData);
    gl.uniform1i(p.u.u_nlights, nl);
    gl.uniform4fv(p.u.u_waves, this.waveData);
    gl.uniform1i(p.u.u_nwaves, nw);
    gl.uniform1f(p.u.u_time, h[24]);
    gl.uniform2f(p.u.u_shake, shake[0], shake[1]);
    gl.bindVertexArray(this.vaoFull);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    // 2. Lit sprites.
    gl.enable(gl.BLEND);
    if (f.litCount) {
      p = this.progs.lit;
      gl.useProgram(p.p);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      this.spriteUniforms(p, shake, h);
      gl.uniform4fv(p.u.u_lamp, lamp);
      gl.uniform4fv(p.u.u_lamp2, lamp2);
      gl.uniform4fv(p.u.u_lights, this.lightData);
      gl.uniform1i(p.u.u_nlights, nl);
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, this.atlasTex.normal);
      gl.uniform1i(p.u.u_normal, 3);
      this.drawInstances(this.vaoSprites.lit, f.lit, f.litCount);
    }
    // 3. Light.
    if (f.addCount) {
      p = this.progs.add;
      gl.useProgram(p.p);
      gl.blendFunc(gl.ONE, gl.ONE);
      this.spriteUniforms(p, shake, h);
      this.drawInstances(this.vaoSprites.add, f.add, f.addCount);
    }
    gl.disable(gl.BLEND);

    // 4. Bloom.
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

    // 5. The final image.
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
    gl.uniform2f(p.u.u_canvas, T.w, T.h);
    gl.uniform1f(p.u.u_time, h[24]);
    gl.uniform1f(p.u.u_flash, h[40]);
    gl.uniform1f(p.u.u_danger, Math.max(h[25] * 0.6, h[2] < h[3] * 0.25 && h[23] === 0 ? 0.7 : 0));
    gl.uniform1f(p.u.u_vignette, 0.9 + Math.min(1.2, h[51] / 1500));
    gl.uniform1f(p.u.u_stress, h[31]);
    gl.uniform1f(p.u.u_bloomK, this.hdr ? 0.85 : 1.3);
    gl.uniform1f(p.u.u_fade, this.fade);
    gl.bindVertexArray(this.vaoFull);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
  }

  spriteUniforms(p, shake, h) {
    const gl = this.gl;
    gl.uniform4f(p.u.u_view, this.k, h[20], h[21], 0);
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
