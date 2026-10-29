// Écho's renderer, WebGL2. There is no geometry to draw: only the points the
// sounds leave on the walls, half a million of them in a ring the engine
// fills. Each point is born when the wave reaches it (a flash), then fades;
// its colour says what it is (stone, water, a creature, a seal, the way
// out) and whose sound found it. Then bloom, a cold tone curve, vignette,
// the red of danger, and grain.

const PF = 6; // floats per point: x y z birth life packed

const VERT_POINTS = `#version 300 es
layout(location = 0) in vec3 a_pos;
layout(location = 1) in vec3 a_info; // birth, life, packed (kind + 16 * tint + intensity)
uniform mat4 u_vp;
uniform vec3 u_eye;
uniform float u_time, u_px, u_far;
out vec3 v_col;
out float v_a;
vec3 base(float k) {
  if (k < 0.5) return vec3(0.62, 0.82, 1.0);   // wall
  if (k < 1.5) return vec3(0.40, 0.62, 0.80);  // floor
  if (k < 2.5) return vec3(0.46, 0.58, 0.78);  // ceiling
  if (k < 3.5) return vec3(0.80, 0.90, 1.0);   // things in the rooms
  if (k < 4.5) return vec3(0.35, 0.75, 1.0);   // water
  if (k < 5.5) return vec3(1.0, 0.16, 0.10);   // a creature
  if (k < 6.5) return vec3(1.0, 0.78, 0.35);   // a seal
  if (k < 7.5) return vec3(0.35, 1.0, 0.55);   // the way out
  if (k < 8.5) return vec3(1.0, 0.62, 0.30);   // a pebble
  return vec3(0.85, 0.75, 1.0);                // a page
}
void main() {
  float age = u_time - a_info.x;
  float life = a_info.y;
  if (life <= 0.0 || age < 0.0 || age > life) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; return; }
  float k = floor(a_info.z);
  float intensity = (a_info.z - k) * 2.0;
  float line = floor(k / 64.0);
  k -= line * 64.0;
  float tint = floor(k / 16.0);
  float kind = k - tint * 16.0;
  vec3 c = base(kind);
  // Whose sound found it.
  if (kind < 4.5) {
    if (tint > 0.5 && tint < 1.5) c = mix(c, vec3(1.0, 0.22, 0.12), 0.85);
    else if (tint > 1.5 && tint < 2.5) c = mix(c, vec3(0.3, 1.0, 0.55), 0.8);
    else if (tint > 2.5) c = mix(c, vec3(1.0, 0.8, 0.4), 0.8);
  }
  float d = length(a_pos - u_eye);
  float fade = pow(1.0 - age / life, 1.6);
  float flash = 1.0 + 3.5 * exp(-age * 9.0);
  float dist = smoothstep(u_far, u_far * 0.35, d);
  // Water shimmers.
  if (kind > 3.5 && kind < 4.5) fade *= 0.7 + 0.3 * sin(u_time * 6.0 + a_pos.x * 3.0 + a_pos.z * 2.0);
  // Lines (the edges) are drawn bigger and brighter than the dust on the surfaces.
  float body = kind > 4.5 && kind < 5.5 ? 1.0 : 0.0;
  float size = u_px * 0.036 / max(d, 0.1) * (1.0 + 0.9 * exp(-age * 6.0)) * (line > 0.5 ? 1.15 : 0.8 + 0.35 * body);
  size = clamp(size, 1.2, line > 0.5 ? 9.0 : 6.5);
  // Nothing blinds you up close; big sprites are dimmer so they do not turn into blobs.
  float close = smoothstep(0.15, 0.9, d);
  v_col = c * intensity * fade * flash * dist * close * clamp(3.2 / size, 0.4, 1.0) * (line > 0.5 ? 1.45 : 1.0 + 1.1 * body);
  v_a = 1.0;
  gl_Position = u_vp * vec4(a_pos, 1.0);
  gl_PointSize = size;
}`;
const FRAG_POINTS = `#version 300 es
precision highp float;
in vec3 v_col;
in float v_a;
out vec4 o;
void main() {
  vec2 p = gl_PointCoord - 0.5;
  float a = smoothstep(0.5, 0.05, length(p));
  o = vec4(v_col * a, 0.0);
}`;

const VERT_FULL = `#version 300 es
layout(location = 0) in vec2 a_pos;
out vec2 v_uv;
void main() { v_uv = a_pos; gl_Position = vec4(a_pos * 2.0 - 1.0, 0.0, 1.0); }`;
const FRAG_BRIGHT = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o;
uniform sampler2D u_src;
uniform vec2 u_texel;
void main() {
  vec3 c = vec3(0.0);
  // Clamped, so a thick knot of points glows like the rest instead of flaring.
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) c += min(texture(u_src, v_uv + vec2(x, y) * u_texel).rgb, vec3(1.1));
  c /= 9.0;
  float l = max(c.r, max(c.g, c.b));
  o = vec4(c * smoothstep(0.22, 1.0, l), 1.0);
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
uniform sampler2D u_scene, u_bloom;
uniform vec2 u_canvas;
uniform float u_time, u_danger, u_grab, u_fade, u_bloomK, u_beat;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
void main() {
  vec2 uv = v_uv;
  // Caught: the picture tears.
  if (u_grab > 0.0) {
    float band = floor(uv.y * 40.0 + u_time * 30.0);
    uv.x += (hash(vec2(band, floor(u_time * 24.0))) - 0.5) * 0.08 * u_grab;
  }
  vec2 cdir = (uv - 0.5) * (0.003 + u_danger * 0.006 + u_grab * 0.03);
  vec3 col;
  col.r = texture(u_scene, uv + cdir).r;
  col.g = texture(u_scene, uv).g;
  col.b = texture(u_scene, uv - cdir).b;
  col += texture(u_bloom, uv).rgb * u_bloomK;
  col = 1.0 - exp(-col * 1.3);
  vec2 vv = v_uv - 0.5;
  col *= 1.0 - dot(vv, vv) * 1.4;
  // The heartbeat of danger at the edges.
  float edge = smoothstep(0.38, 0.8, length(vv * vec2(1.0, 0.8)));
  col += vec3(0.11, 0.0, 0.004) * edge * u_danger * (0.3 + 0.7 * u_beat);
  col = mix(col, vec3(0.9, 0.05, 0.03), u_grab * 0.5 * edge);
  col *= u_fade;
  col = pow(max(col, 0.0), vec3(1.0 / 2.2));
  // Film grain, after the curve, so the black stays black.
  float g = hash(v_uv * u_canvas + fract(u_time * 13.1)) - 0.5;
  col += g * (0.012 + 0.05 * max(col.r, max(col.g, col.b)));
  o = vec4(col, 1.0);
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

// Column-major 4×4 matrices.
function perspective(fovy, aspect, near, far) {
  const f = 1 / Math.tan(fovy / 2);
  const nf = 1 / (near - far);
  return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0]);
}
function multiply(a, b) {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    let s = 0;
    for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
    o[c * 4 + r] = s;
  }
  return o;
}
// The view of an eye at (x, y, z) looking along yaw (0 = +z, growing toward +x) and pitch (+ = down).
// The engine's right is +x when it looks along +z: the basis is mirrored, which points do not mind.
function view(x, y, z, yaw, pitch) {
  const cp = Math.cos(pitch);
  const f = [Math.sin(yaw) * cp, -Math.sin(pitch), Math.cos(yaw) * cp];
  const r = [Math.cos(yaw), 0, -Math.sin(yaw)];
  const u = [f[1] * r[2] - f[2] * r[1], f[2] * r[0] - f[0] * r[2], f[0] * r[1] - f[1] * r[0]];
  return new Float32Array([
    r[0], u[0], -f[0], 0,
    r[1], u[1], -f[1], 0,
    r[2], u[2], -f[2], 0,
    -(r[0] * x + r[1] * y + r[2] * z), -(u[0] * x + u[1] * y + u[2] * z), f[0] * x + f[1] * y + f[2] * z, 1,
  ]);
}

export class Renderer {
  constructor(canvas, { capacity }) {
    this.canvas = canvas;
    const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, premultipliedAlpha: false, powerPreference: "high-performance", preserveDrawingBuffer: false });
    if (!gl) throw new Error("WebGL2 indisponible");
    this.gl = gl;
    this.hdr = !!(gl.getExtension("EXT_color_buffer_float") || gl.getExtension("EXT_color_buffer_half_float"));
    this.progs = {
      points: compile(gl, VERT_POINTS, FRAG_POINTS),
      bright: compile(gl, VERT_FULL, FRAG_BRIGHT),
      down: compile(gl, VERT_FULL, FRAG_DOWN),
      up: compile(gl, VERT_FULL, FRAG_UP),
      final: compile(gl, VERT_FULL, FRAG_FINAL),
    };
    this.capacity = capacity;
    this.buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
    gl.bufferData(gl.ARRAY_BUFFER, capacity * PF * 4, gl.DYNAMIC_DRAW);
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, PF * 4, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, PF * 4, 12);
    gl.bindVertexArray(null);
    this.quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    this.vaoFull = gl.createVertexArray();
    gl.bindVertexArray(this.vaoFull);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
    this.scale = Math.min(window.devicePixelRatio || 1, 2);
    this.targets = null;
    this.fade = 1;
    this.grab = 0;
    this.fov = 1.25;
  }

  target(w, h) {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, this.hdr ? gl.RGBA16F : gl.RGBA8, w, h, 0, gl.RGBA, this.hdr ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE && this.hdr) {
      this.hdr = false;
      return this.target(w, h);
    }
    return { tex, fb, w, h };
  }

  resize(cssW, cssH, scale = this.scale) {
    this.scale = scale;
    const w = Math.max(2, Math.round(cssW * scale));
    const h = Math.max(2, Math.round(cssH * scale));
    if (this.targets && this.targets.w === w && this.targets.h === h) return;
    const gl = this.gl;
    if (this.targets) for (const t of [this.targets.scene, ...this.targets.bloom]) {
      gl.deleteTexture(t.tex);
      gl.deleteFramebuffer(t.fb);
    }
    this.canvas.width = w;
    this.canvas.height = h;
    const bloom = [];
    let bw = Math.max(2, w >> 1);
    let bh = Math.max(2, h >> 1);
    for (let i = 0; i < 5; i++) {
      bloom.push(this.target(bw, bh));
      bw = Math.max(2, bw >> 1);
      bh = Math.max(2, bh >> 1);
    }
    this.targets = { w, h, scene: this.target(w, h), bloom };
  }

  // New points from the engine's ring.
  upload(points, spans) {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
    for (let i = 0; i < spans.length; i += 2) {
      const start = spans[i];
      const n = spans[i + 1];
      gl.bufferSubData(gl.ARRAY_BUFFER, start * PF * 4, points, start * PF, n * PF);
    }
  }

  // Forget every point (a new level).
  clear() {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
    gl.bufferData(gl.ARRAY_BUFFER, this.capacity * PF * 4, gl.DYNAMIC_DRAW);
  }

  draw({ x, y, z, yaw, pitch, time, danger = 0, beat = 0, live = null }) {
    const gl = this.gl;
    const T = this.targets;
    const proj = perspective(this.fov, T.w / T.h, 0.05, 90);
    const vp = multiply(proj, view(x, y, z, yaw, pitch));
    gl.bindFramebuffer(gl.FRAMEBUFFER, T.scene.fb);
    gl.viewport(0, 0, T.w, T.h);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    let p = this.progs.points;
    gl.useProgram(p.p);
    gl.uniformMatrix4fv(p.u.u_vp, false, vp);
    gl.uniform3f(p.u.u_eye, x, y, z);
    gl.uniform1f(p.u.u_time, time);
    gl.uniform1f(p.u.u_px, T.h / (2 * Math.tan(this.fov / 2)));
    gl.uniform1f(p.u.u_far, 46);
    gl.bindVertexArray(this.vao);
    // Only the part of the ring that can still be alive (it may wrap around the end).
    const cap = this.capacity;
    const { start, count } = live || { start: 0, count: cap };
    if (start + count <= cap) gl.drawArrays(gl.POINTS, start, count);
    else {
      gl.drawArrays(gl.POINTS, start, cap - start);
      gl.drawArrays(gl.POINTS, 0, count - (cap - start));
    }
    gl.disable(gl.BLEND);
    // Bloom.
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
    gl.uniform2f(p.u.u_canvas, T.w, T.h);
    gl.uniform1f(p.u.u_time, time);
    gl.uniform1f(p.u.u_danger, danger);
    gl.uniform1f(p.u.u_grab, this.grab);
    gl.uniform1f(p.u.u_fade, this.fade);
    gl.uniform1f(p.u.u_bloomK, this.hdr ? 0.9 : 1.2);
    gl.uniform1f(p.u.u_beat, beat);
    gl.bindVertexArray(this.vaoFull);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
  }
}
