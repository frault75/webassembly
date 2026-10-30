// Nébula — procedural sprite atlas.
//
// Every sprite is drawn at load time with Canvas 2D vector paths into three aligned atlases:
//   albedo   — the lit-looking colour, RGBA on a transparent background;
//   emissive — only what glows, in its glow colour, on OPAQUE BLACK (add .rgb in the shader;
//              alpha is always 1, so premultiplication does not matter);
//   relief   — a height map in R (white = high), alpha = albedo alpha.
// Sizes are world units (the playfield is 360 × 640); `scale` = atlas pixels per world unit.
// Deterministic: all variation comes from a PRNG seeded by the sprite name.

const TAU = Math.PI * 2;
const LX = -0.5, LY = -0.866;   // direction TOWARD the key light, device space (top-left, mostly top)
const OFF = 16384;              // offscreen offset used to draw a shadow without its caster
const PAD = 2;                  // extruded border around each frame (4 px between two frames)
const ATLAS_W = 2048;

// ---------------------------------------------------------------- utilities

function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function mulberry32(a) {
  return function () {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const WHITE = [255, 255, 255], BLACK = [0, 0, 0];
const mix = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
// k < 1 darkens (multiply), k > 1 lightens toward white
const shade = (c, k) => (k <= 1 ? [c[0] * k, c[1] * k, c[2] * k] : mix(c, WHITE, k - 1));
const css = (c, a = 1) => `rgba(${clamp(Math.round(c[0]), 0, 255)},${clamp(Math.round(c[1]), 0, 255)},${clamp(Math.round(c[2]), 0, 255)},${a})`;
const gray = (v, a = 1) => { const g = Math.round(clamp(v) * 255); return `rgba(${g},${g},${g},${a})`; };
const rad = (d) => (d * Math.PI) / 180;

function makeCanvas(w, h, dom = false) {
  if (!dom && typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}

// ---------------------------------------------------------------- noise (for rock, smoke)

function makeNoise(seed) {
  const rnd = mulberry32(seed);
  const perm = new Uint8Array(512), grad = new Float32Array(256);
  const p = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 255; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [p[i], p[j]] = [p[j], p[i]]; }
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255];
  for (let i = 0; i < 256; i++) grad[i] = rnd() * 2 - 1;
  const n2 = (x, y) => {               // value noise in [-1, 1]
    const xi = Math.floor(x), yi = Math.floor(y);
    const xf = x - xi, yf = y - yi;
    const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    const X = xi & 255, Y = yi & 255;
    const a = grad[perm[X + perm[Y]]], b = grad[perm[X + 1 + perm[Y]]];
    const c = grad[perm[X + perm[Y + 1]]], d = grad[perm[X + 1 + perm[Y + 1]]];
    return lerp(lerp(a, b, u), lerp(c, d, u), v);
  };
  const fbm = (x, y, oct = 4) => {
    let s = 0, a = 0.5, f = 1, n = 0;
    for (let i = 0; i < oct; i++) { s += a * n2(x * f + i * 17.3, y * f - i * 9.1); n += a; a *= 0.5; f *= 2.03; }
    return s / n;
  };
  return { n2, fbm };
}

// ---------------------------------------------------------------- shape builder

// A path recorded as operations (so it can be replayed into several Path2D), with a bounding box.
class Shape {
  constructor(rule = 'nonzero') { this.ops = []; this.b = [1e9, 1e9, -1e9, -1e9]; this.rule = rule; this._p = null; this._i = null; }
  _e(x, y) { const b = this.b; if (x < b[0]) b[0] = x; if (y < b[1]) b[1] = y; if (x > b[2]) b[2] = x; if (y > b[3]) b[3] = y; }
  M(x, y) { this.ops.push(0, x, y); this._e(x, y); return this; }
  L(x, y) { this.ops.push(1, x, y); this._e(x, y); return this; }
  Q(a, b, x, y) { this.ops.push(2, a, b, x, y); this._e(a, b); this._e(x, y); return this; }
  C(a, b, c, d, x, y) { this.ops.push(3, a, b, c, d, x, y); this._e(a, b); this._e(c, d); this._e(x, y); return this; }
  A(x1, y1, x2, y2, r) { this.ops.push(4, x1, y1, x2, y2, r); this._e(x1, y1); this._e(x2, y2); return this; }
  arc(x, y, r, a0 = 0, a1 = TAU, ccw = false) {
    this.ops.push(5, x, y, r, a0, a1, ccw ? 1 : 0); this._e(x - r, y - r); this._e(x + r, y + r); return this;
  }
  ell(x, y, rx, ry, rot = 0, a0 = 0, a1 = TAU, ccw = false) {
    this.ops.push(6, x, y, rx, ry, rot, a0, a1, ccw ? 1 : 0); const m = Math.max(rx, ry); this._e(x - m, y - m); this._e(x + m, y + m); return this;
  }
  Z() { this.ops.push(7); return this; }
  circle(x, y, r, ccw = false) { this.M(x + (ccw ? -r : r), y); return this.arc(x, y, r, ccw ? Math.PI : 0, ccw ? Math.PI - TAU : TAU, ccw).Z(); }
  oval(x, y, rx, ry, rot = 0) { this.M(x + rx * Math.cos(rot), y + rx * Math.sin(rot)); return this.ell(x, y, rx, ry, rot).Z(); }
  rect(x, y, w, h) { return this.M(x, y).L(x + w, y).L(x + w, y + h).L(x, y + h).Z(); }
  rrect(x, y, w, h, r) { return this.poly([[x, y], [x + w, y], [x + w, y + h], [x, y + h]], r); }
  // closed polygon, points [x, y, cornerRadius?]
  poly(pts, r = 0) {
    const n = pts.length;
    const a = pts[n - 1], b = pts[0];
    this.M((a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
    for (let i = 0; i < n; i++) {
      const p = pts[i], q = pts[(i + 1) % n], o = pts[(i + n - 1) % n];
      let rr = p[2] ?? r;
      if (rr > 0) {
        const l1 = Math.hypot(p[0] - o[0], p[1] - o[1]), l2 = Math.hypot(q[0] - p[0], q[1] - p[1]);
        rr = Math.min(rr, 0.45 * Math.min(l1, l2));
        this.A(p[0], p[1], q[0], q[1], rr);
      } else this.L(p[0], p[1]);
    }
    return this.Z();
  }
  // open polyline
  line(pts) { this.M(pts[0][0], pts[0][1]); for (let i = 1; i < pts.length; i++) this.L(pts[i][0], pts[i][1]); return this; }
  // bilateral polygon: right-half points from top centre to bottom centre, mirrored to the left
  sym(pts, r = 0) { return this.poly(symPts(pts), r); }
  // closed Catmull-Rom curve through points
  smooth(pts, closed = true, t = 1) {
    const n = pts.length, P = (i) => pts[closed ? (i + n) % n : clamp(i, 0, n - 1)];
    this.M(pts[0][0], pts[0][1]);
    const last = closed ? n : n - 1;
    for (let i = 0; i < last; i++) {
      const p0 = P(i - 1), p1 = P(i), p2 = P(i + 1), p3 = P(i + 2);
      this.C(p1[0] + ((p2[0] - p0[0]) / 6) * t, p1[1] + ((p2[1] - p0[1]) / 6) * t,
        p2[0] - ((p3[0] - p1[0]) / 6) * t, p2[1] - ((p3[1] - p1[1]) / 6) * t, p2[0], p2[1]);
    }
    if (closed) this.Z();
    return this;
  }
  add(o) { const s = this; s.ops.push(...o.ops); s._e(o.b[0], o.b[1]); s._e(o.b[2], o.b[3]); s._p = s._i = null; return s; }
  replay(t, dx = 0, dy = 0) {
    const o = this.ops;
    for (let i = 0; i < o.length;) {
      switch (o[i]) {
        case 0: t.moveTo(o[i + 1] + dx, o[i + 2] + dy); i += 3; break;
        case 1: t.lineTo(o[i + 1] + dx, o[i + 2] + dy); i += 3; break;
        case 2: t.quadraticCurveTo(o[i + 1] + dx, o[i + 2] + dy, o[i + 3] + dx, o[i + 4] + dy); i += 5; break;
        case 3: t.bezierCurveTo(o[i + 1] + dx, o[i + 2] + dy, o[i + 3] + dx, o[i + 4] + dy, o[i + 5] + dx, o[i + 6] + dy); i += 7; break;
        case 4: t.arcTo(o[i + 1] + dx, o[i + 2] + dy, o[i + 3] + dx, o[i + 4] + dy, o[i + 5]); i += 6; break;
        case 5: t.arc(o[i + 1] + dx, o[i + 2] + dy, o[i + 3], o[i + 4], o[i + 5], !!o[i + 6]); i += 7; break;
        case 6: t.ellipse(o[i + 1] + dx, o[i + 2] + dy, o[i + 3], o[i + 4], o[i + 5], o[i + 6], o[i + 7], !!o[i + 8]); i += 9; break;
        case 7: t.closePath(); i += 1; break;
        default: throw new Error('bad op');
      }
    }
  }
  get p() { if (!this._p) { this._p = new Path2D(); this.replay(this._p); } return this._p; }
  // the outside of the shape (within a margin), filled with evenodd: used for inner rims
  get inv() {
    if (!this._i) {
      const b = this.b, m = 3, p = new Path2D();
      p.rect(b[0] - m, b[1] - m, b[2] - b[0] + 2 * m, b[3] - b[1] + 2 * m);
      this.replay(p);
      this._i = p;
    }
    return this._i;
  }
  get cx() { return (this.b[0] + this.b[2]) / 2; }
  get cy() { return (this.b[1] + this.b[3]) / 2; }
}
function symPts(pts) {
  const out = pts.slice();
  for (let i = pts.length - 1; i >= 0; i--) { const p = pts[i]; if (Math.abs(p[0]) > 1e-6) out.push([-p[0], p[1], p[2]]); }
  return out;
}
const S = () => new Shape();
const poly = (pts, r) => new Shape().poly(pts, r);
const sym = (pts, r) => new Shape().sym(pts, r);
const circ = (x, y, r) => new Shape().circle(x, y, r);
const oval = (x, y, rx, ry, rot) => new Shape().oval(x, y, rx, ry, rot);
const ring = (x, y, r1, r2) => { const s = new Shape('evenodd'); s.circle(x, y, r2); s.circle(x, y, r1); return s; };
const rrect = (x, y, w, h, r) => new Shape().rrect(x, y, w, h, r);
const line = (pts) => new Shape().line(pts);
const smoothShape = (pts, t) => new Shape().smooth(pts, true, t);
// circular arc band between radii r1 < r2, angles a0..a1 (radians, canvas convention)
function arcBand(x, y, r1, r2, a0, a1, cap = 0) {
  const s = new Shape();
  if (cap > 0) {
    const pts = [];
    const n = Math.max(6, Math.ceil(Math.abs(a1 - a0) / 0.08));
    for (let i = 0; i <= n; i++) { const a = lerp(a0, a1, i / n); pts.push([x + Math.cos(a) * r2, y + Math.sin(a) * r2, i === 0 || i === n ? cap : 0]); }
    for (let i = n; i >= 0; i--) { const a = lerp(a0, a1, i / n); pts.push([x + Math.cos(a) * r1, y + Math.sin(a) * r1, i === 0 || i === n ? cap : 0]); }
    return s.poly(pts);
  }
  s.M(x + Math.cos(a0) * r2, y + Math.sin(a0) * r2).arc(x, y, r2, a0, a1).L(x + Math.cos(a1) * r1, y + Math.sin(a1) * r1).arc(x, y, r1, a1, a0, true).Z();
  s._e(x - r2, y - r2); s._e(x + r2, y + r2);
  return s;
}

// ---------------------------------------------------------------- materials

// gradient stops along the key light, [t, k]: k < 1 darker, k > 1 toward white
const MAT = {
  ceramic: [[0, 1.10], [0.45, 1.0], [1, 0.78]],
  white: [[0, 1.14], [0.5, 1.0], [1, 0.82]],
  steel: [[0, 1.28], [0.32, 1.06], [0.5, 0.88], [0.62, 0.97], [1, 0.72]],
  gun: [[0, 1.22], [0.35, 1.02], [0.55, 0.9], [1, 0.68]],
  matte: [[0, 1.06], [1, 0.86]],
  flat: [[0, 1], [1, 1]],
  gold: [[0, 1.42], [0.22, 1.12], [0.45, 0.82], [0.62, 1.06], [0.8, 0.86], [1, 0.62]],
  glass: [[0, 1.6], [0.3, 0.8], [1, 0.32]],
  chitin: [[0, 1.5], [0.4, 1.0], [1, 0.55]],
};

// Draws `fn` only as its shadow, displaced by (dx, dy) device pixels and blurred: a blurred copy.
function shadowOnly(ctx, m, color, blur, dx, dy, fn, op) {
  ctx.save();
  ctx.setTransform(m[0], m[1], m[2], m[3], m[4] + OFF, m[5]);
  ctx.shadowColor = color;
  ctx.shadowBlur = blur;
  ctx.shadowOffsetX = dx - OFF;
  ctx.shadowOffsetY = dy;
  if (op) ctx.globalCompositeOperation = op;
  ctx.fillStyle = '#000';
  ctx.strokeStyle = '#000';
  fn(ctx);
  ctx.restore();
}

// The painter draws every primitive into the three maps at once (A = albedo, E = emissive, R = relief),
// keeping one transform for the three. Units are world units, origin at the sprite centre.
class Painter {
  // the relief context is drawn at `rs` × the resolution of the two others (smoother normals, cheaper)
  constructor(A, E, R, m, rng, noise, rs = 1) {
    this.A = A; this._E = E; this.R = R; this.cs = [A, E, R];
    this.eUsed = false;   // emissive untouched so far: occluding it is pointless
    this.m = m.slice(); this.st = []; this.rs = rs;
    this.rng = rng; this._noise = noise;
    this._set();
  }
  get E() { this.eUsed = true; return this._E; }
  get noise() { if (typeof this._noise === 'function') this._noise = this._noise(); return this._noise; }
  mR() { const m = this.m, r = this.rs; return [m[0] * r, m[1] * r, m[2] * r, m[3] * r, m[4] * r, m[5] * r]; }
  // ---- transform (tracked, so shadows and gradients can follow it)
  _set() {
    const m = this.m, r = this.rs;
    this.A.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);
    this._E.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);
    this.R.setTransform(m[0] * r, m[1] * r, m[2] * r, m[3] * r, m[4] * r, m[5] * r);
  }
  save() { this.st.push(this.m.slice()); for (const c of this.cs) c.save(); return this; }
  restore() { this.m = this.st.pop(); for (const c of this.cs) c.restore(); this._set(); return this; }
  _mul(a, b, c, d, e, f) {
    const m = this.m;
    this.m = [m[0] * a + m[2] * b, m[1] * a + m[3] * b, m[0] * c + m[2] * d, m[1] * c + m[3] * d, m[0] * e + m[2] * f + m[4], m[1] * e + m[3] * f + m[5]];
    this._set(); return this;
  }
  translate(x, y) { return this._mul(1, 0, 0, 1, x, y); }
  scale(x, y = x) { return this._mul(x, 0, 0, y, 0, 0); }
  rotate(a) { const c = Math.cos(a), s = Math.sin(a); return this._mul(c, s, -s, c, 0, 0); }
  // transform-only scope (no context state save: cheaper; clips must use save/restore)
  tsave() { this.st.push(this.m.slice()); return this; }
  trestore() { this.m = this.st.pop(); this._set(); return this; }
  at(x, y, a, fn, sc) { this.tsave(); this.translate(x, y); if (a) this.rotate(a); if (sc) this.scale(sc); fn(); this.trestore(); return this; }
  // draw `fn` for the right half, then mirrored for the left half
  sym(fn) { fn(1); this.tsave(); this.scale(-1, 1); fn(-1); this.trestore(); return this; }
  // radial repetition
  radial(n, fn, a0 = 0) { for (let i = 0; i < n; i++) { this.tsave(); this.rotate(a0 + (i * TAU) / n); fn(i); this.trestore(); } return this; }
  clip(sh) { for (const c of this.cs) c.clip(sh.p, sh.rule); return this; }
  k() { const m = this.m; return Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])); }
  // key light direction expressed in the current local frame
  ll() {
    const m = this.m, det = m[0] * m[3] - m[1] * m[2];
    let x = (m[3] * LX - m[2] * LY) / det, y = (-m[1] * LX + m[0] * LY) / det;
    const l = Math.hypot(x, y) || 1;
    return [x / l, y / l];
  }
  // ---- gradients
  grad(ctx, sh, c, mat = 'ceramic', alpha = 1) {
    const b = sh.b, L = this.ll();
    const cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2;
    const ex = (Math.abs(L[0]) * (b[2] - b[0]) + Math.abs(L[1]) * (b[3] - b[1])) / 2 || 1;
    const g = ctx.createLinearGradient(cx + L[0] * ex, cy + L[1] * ex, cx - L[0] * ex, cy - L[1] * ex);
    for (const [t, k] of (typeof mat === 'string' ? MAT[mat] : mat)) g.addColorStop(t, css(shade(c, k), alpha));
    return g;
  }
  // device-pixel offset expressed in the current local frame
  dev(dx, dy) {
    const m = this.m, det = m[0] * m[3] - m[1] * m[2];
    return [(m[3] * dx - m[2] * dy) / det, (-m[1] * dx + m[0] * dy) / det];
  }
  // size of a shape on the atlas, in pixels
  spx(sh) { return Math.max(sh.b[2] - sh.b[0], sh.b[3] - sh.b[1]) * this.k(); }
  // ---- albedo helpers
  // soft occlusion cast by `sh` on what is already drawn
  ao(sh, a = 0.42, r = 1.3, d = 0.5) {
    const k = this.k(), A = this.A;
    if (this.spx(sh) > 48) {
      shadowOnly(A, this.m, `rgba(0,0,0,${a})`, Math.min(r * k, 6), -LX * d * k, -LY * d * k, (c) => c.fill(sh.p, sh.rule), 'source-atop');
      return;
    }
    // small shapes: one hard offset step reads as a contact shadow and costs far less than a blur
    const [ox, oy] = this.dev(-LX * d * k * 0.9, -LY * d * k * 0.9);
    A.globalCompositeOperation = 'source-atop'; A.translate(ox, oy);
    A.fillStyle = `rgba(0,0,0,${a * 0.8})`; A.fill(sh.p, sh.rule);
    A.globalCompositeOperation = 'source-over'; A.translate(-ox, -oy);
  }
  // crisp light rim on edges facing the light, darker rim on the others (translated fills of the outside)
  rim(sh, hi = 0.5, lo = 0.35, w = 0.45) {
    if (hi <= 0 && lo <= 0) return;
    const A = this.A, k = this.k(), inv = sh.inv;
    A.save(); A.clip(sh.p, sh.rule);
    const band = (f, color) => { const [ox, oy] = this.dev(f * LX * w * k, f * LY * w * k); A.translate(ox, oy); A.fillStyle = color; A.fill(inv, 'evenodd'); A.translate(-ox, -oy); };
    if (lo > 0) band(1.3, `rgba(0,0,0,${lo * 0.8})`);
    if (hi > 0) band(-1, `rgba(255,255,255,${hi})`);
    A.restore();
  }
  // soft darkening all along the inside of the edges (recess / fresnel)
  inner(sh, color, blur, ctx = this.A, dx = 0, dy = 0) {
    const k = this.k();
    ctx.save(); ctx.clip(sh.p, sh.rule);
    shadowOnly(ctx, this.m, color, blur * k, dx * k, dy * k, (c) => c.fill(sh.inv, 'evenodd'));
    ctx.restore();
  }
  gloss(sh, a = 0.3, size = 0.55, at = 0.3) {
    const A = this.A, b = sh.b, L = this.ll();
    const w = b[2] - b[0], h = b[3] - b[1];
    const cx = (b[0] + b[2]) / 2 + L[0] * w * at, cy = (b[1] + b[3]) / 2 + L[1] * h * at;
    const r = Math.max(w, h) * size;
    const g = A.createRadialGradient(cx, cy, 0, cx, cy, r);
    g.addColorStop(0, `rgba(255,255,255,${a})`); g.addColorStop(0.5, `rgba(255,255,255,${a * 0.35})`); g.addColorStop(1, 'rgba(255,255,255,0)');
    A.fillStyle = g; A.fill(sh.p, sh.rule);
  }
  // ---- relief: a raised area with a rounded bevel; `edge` = height at the border
  rel(sh, h, bev = 0.8, edge) {
    const R = this.R, k = this.k() * this.rs;
    const e = edge ?? h - 0.1;
    if (bev * k < 1.0 || this.spx(sh) * this.rs < 6) {
      // too small for a visible bevel: flat top, the step at the border still catches light
      R.fillStyle = gray((h + e) / 2); R.fill(sh.p, sh.rule);
      return;
    }
    R.save(); R.clip(sh.p, sh.rule);
    R.fillStyle = gray(2 * e - h); R.fill(sh.p, sh.rule);
    shadowOnly(R, this.mR(), gray(h), bev * k, 0, 0, (c) => c.fill(sh.p, sh.rule));
    R.restore();
  }
  occlude(sh) { if (!this.eUsed) return; const E = this._E; E.fillStyle = '#000'; E.fill(sh.p, sh.rule); }
  // ---- primitives
  // a hull plate: occlusion on what is below, shaded fill, rims, relief, hides emissive below
  plate(sh, c, o = {}) {
    if (this.spx(sh) < 5) {
      this.A.fillStyle = css(shade(c, 1.05)); this.A.fill(sh.p, sh.rule);
      if (o.occ !== false) this.occlude(sh);
      this.rel(sh, o.h ?? 0.6, 0, o.edge);
      return sh;
    }
    if (o.ao !== 0) this.ao(sh, o.ao ?? 0.42, o.aoR ?? 1.3, o.aoD ?? 0.5);
    this.A.fillStyle = this.spx(sh) < 12 ? css(shade(c, 1.02)) : this.grad(this.A, sh, c, o.m || 'ceramic'); this.A.fill(sh.p, sh.rule);
    if (o.tex) { this.A.save(); this.A.clip(sh.p, sh.rule); o.tex(this, sh); this.A.restore(); }
    if (o.gloss) this.gloss(sh, o.gloss, o.gs, o.ga);
    if (o.in) this.inner(sh, `rgba(0,0,0,${o.in})`, o.inB ?? 1.6);
    this.rim(sh, o.hi ?? 0.5, o.lo ?? 0.35, o.rw ?? 0.45);
    if (o.occ !== false) this.occlude(sh);
    this.rel(sh, o.h ?? 0.6, o.bev ?? 0.9, o.edge);
    return sh;
  }
  // a recessed panel (cavity): darker, shadowed on the lit side
  recess(sh, c, o = {}) {
    const A = this.A, R = this.R, k = this.k(), w = o.rw ?? 0.6, inv = sh.inv;
    A.fillStyle = this.spx(sh) < 12 ? css(c) : this.grad(A, sh, c, o.m || 'matte'); A.fill(sh.p, sh.rule);
    A.save(); A.clip(sh.p, sh.rule);
    const band = (f, color) => { const [ox, oy] = this.dev(f * LX * w * k, f * LY * w * k); A.translate(ox, oy); A.fillStyle = color; A.fill(inv, 'evenodd'); A.translate(-ox, -oy); };
    band(-1.8, `rgba(0,0,0,${(o.lo ?? 0.6) * 0.5})`); band(-0.9, `rgba(0,0,0,${(o.lo ?? 0.6) * 0.55})`);
    band(0.8, `rgba(255,255,255,${o.hi ?? 0.18})`);
    A.restore();
    if (o.occ !== false) this.occlude(sh);
    const hh = o.h ?? 0.3;
    if (this.spx(sh) * this.rs < 10) { R.fillStyle = gray(hh); R.fill(sh.p, sh.rule); return sh; }
    R.save(); R.clip(sh.p, sh.rule);
    R.fillStyle = gray(hh); R.fill(sh.p, sh.rule);
    shadowOnly(R, this.mR(), gray(hh + 0.12), Math.min(1.2 * k * this.rs, 3), 0, 0, (c2) => c2.fill(inv, 'evenodd'));
    R.restore();
    return sh;
  }
  // a panel line / seam: dark groove with a lit lip, only over what is already drawn
  seam(sh, o = {}) {
    const A = this.A, R = this.R, k = this.k(), w = o.w ?? 0.3;
    A.save();
    A.lineCap = 'round'; A.lineJoin = 'round';
    if (o.clip) A.clip(o.clip.p, o.clip.rule);
    const [ox, oy] = this.dev(-LX * w * 0.9 * k, -LY * w * 0.9 * k);
    A.save(); A.translate(ox, oy); A.strokeStyle = `rgba(255,255,255,${o.hi ?? 0.2})`; A.lineWidth = w * 0.7; A.stroke(sh.p); A.restore();
    A.strokeStyle = `rgba(0,0,0,${o.a ?? 0.5})`; A.lineWidth = w; A.stroke(sh.p);
    A.restore();
    R.save(); if (o.clip) R.clip(o.clip.p, o.clip.rule);
    R.lineCap = 'round'; R.lineJoin = 'round';
    R.strokeStyle = `rgba(0,0,0,${o.d ?? 0.3})`; R.lineWidth = w * 1.5; R.stroke(sh.p);
    R.restore();
  }
  // emissive area; `core` mixes the centre toward white
  glow(sh, col, o = {}) {
    const { A, E, R } = this, k = this.k();
    E.save();
    E.fillStyle = css(col); E.fill(sh.p, sh.rule);
    if (o.core !== 0) {
      if (this.spx(sh) < 14 && !o.cb) { E.globalAlpha = 0.6; E.fillStyle = css(mix(col, WHITE, (o.core ?? 0.6) * 0.75)); E.fill(sh.p, sh.rule); }
      else {
        E.clip(sh.p, sh.rule);
        shadowOnly(E, this.m, css(mix(col, WHITE, o.core ?? 0.6)), (o.cb ?? 0.8) * k, 0, 0, (c) => c.fill(sh.p, sh.rule));
      }
    }
    E.restore();
    if (o.a !== false) {
      A.save();
      if (o.atop) A.globalCompositeOperation = 'source-atop';
      A.fillStyle = css(mix(col, WHITE, o.aw ?? 0.6), o.aa ?? 1); A.fill(sh.p, sh.rule);
      A.restore();
    }
    if (o.h != null) { R.fillStyle = gray(o.h); R.fill(sh.p, sh.rule); }
    return sh;
  }
  // an energy line (stroked)
  eline(sh, col, w, o = {}) {
    const { A, E, R } = this;
    for (const c of this.cs) { c.save(); c.lineCap = o.cap || 'round'; c.lineJoin = 'round'; }
    E.strokeStyle = css(col); E.lineWidth = w; E.stroke(sh.p);
    if (o.core !== 0) { E.strokeStyle = css(mix(col, WHITE, o.core ?? 0.65)); E.lineWidth = w * (o.cw ?? 0.4); E.stroke(sh.p); }
    if (o.a !== false) {
      if (o.atop !== false) A.globalCompositeOperation = 'source-atop';
      A.strokeStyle = css(mix(col, WHITE, 0.55)); A.lineWidth = w; A.stroke(sh.p);
    }
    if (o.h != null) { if (o.atop !== false) R.globalCompositeOperation = 'source-atop'; R.strokeStyle = gray(o.h); R.lineWidth = w * 1.2; R.stroke(sh.p); }
    for (const c of this.cs) c.restore();
  }
  // a small light: socket + lens + emissive dot
  lamp(x, y, r, col, o = {}) {
    const { A, E, R } = this;
    if (o.socket !== false) {
      const s = circ(x, y, r * 1.45);
      A.fillStyle = css(o.sc || [26, 29, 36]); A.fill(s.p);
      this.rel(s, o.h ?? 0.6, r * 0.6, (o.h ?? 0.6) - 0.15);
    }
    const l = circ(x, y, r);
    A.fillStyle = css(mix(col, WHITE, 0.55)); A.fill(l.p);
    const g = E.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, css(mix(col, WHITE, 0.85))); g.addColorStop(0.45, css(mix(col, WHITE, 0.35))); g.addColorStop(1, css(col));
    E.fillStyle = g; E.fill(l.p);
    if (o.halo) {
      const g2 = E.createRadialGradient(x, y, r, x, y, r * o.halo);
      g2.addColorStop(0, css(col, 0.55)); g2.addColorStop(1, css(col, 0));
      E.fillStyle = g2; E.beginPath(); E.arc(x, y, r * o.halo, 0, TAU); E.fill();
    }
    // tiny specular glint on the lens
    A.fillStyle = 'rgba(255,255,255,0.9)';
    A.beginPath(); A.arc(x - r * 0.35, y - r * 0.4, r * 0.28, 0, TAU); A.fill();
  }
  // engine nozzle seen from behind/above: dark bell + hot core
  nozzle(sh, col, o = {}) {
    const { A, E } = this;
    this.plate(sh, o.c || [70, 76, 88], { m: 'gun', h: o.h ?? 0.45, bev: 0.5, hi: 0.35, lo: 0.4, ao: o.ao });
    const b = sh.b, cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2;
    const ix = (b[2] - b[0]) / 2 * (o.inset ?? 0.72), iy = (b[3] - b[1]) / 2 * (o.inset ?? 0.72);
    const inner = oval(cx, cy + (o.dy || 0), ix, iy);
    A.fillStyle = css(mix(col, WHITE, 0.35)); A.fill(inner.p);
    const r = Math.max(ix, iy);
    const g = E.createRadialGradient(cx, cy + (o.dy || 0), 0, cx, cy + (o.dy || 0), r);
    g.addColorStop(0, css(mix(col, WHITE, 0.85))); g.addColorStop(0.22, css(mix(col, WHITE, 0.35))); g.addColorStop(0.5, css(col)); g.addColorStop(0.78, css(shade(col, 0.42))); g.addColorStop(1, css(shade(col, 0.18)));
    E.save(); E.translate(cx, cy + (o.dy || 0)); E.scale(ix / r, iy / r); E.translate(-cx, -cy - (o.dy || 0));
    E.fillStyle = g; E.beginPath(); E.arc(cx, cy + (o.dy || 0), r, 0, TAU); E.fill(); E.restore();
    this.R.fillStyle = gray(o.hi ?? 0.25); this.R.fill(inner.p);
  }
  // dark glass canopy with reflections
  glass(sh, o = {}) {
    const { A, E } = this, k = this.k(), b = sh.b, L = this.ll();
    const c = o.c || [44, 66, 96];
    this.ao(sh, 0.55, 1.0, 0.35);
    A.fillStyle = this.grad(A, sh, c, 'glass'); A.fill(sh.p, sh.rule);
    A.save(); A.clip(sh.p, sh.rule);
    // dark fresnel around the frame
    shadowOnly(A, this.m, 'rgba(4,8,16,0.75)', 1.1 * k, 0, 0, (cc) => cc.fill(sh.inv, 'evenodd'));
    // inner reflection arc (scaled copy of the outline, lit side only)
    const w = b[2] - b[0], h = b[3] - b[1], cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2;
    const s = o.rs ?? 0.62;
    const sg = A.createLinearGradient(cx + L[0] * w * 0.5, cy + L[1] * h * 0.5, cx - L[0] * w * 0.1, cy - L[1] * h * 0.1);
    sg.addColorStop(0, 'rgba(255,255,255,0.85)'); sg.addColorStop(0.55, 'rgba(220,240,255,0.25)'); sg.addColorStop(1, 'rgba(255,255,255,0)');
    A.save();
    A.translate(cx + L[0] * w * 0.08, cy + L[1] * h * 0.08); A.scale(s, s); A.translate(-cx, -cy);
    A.strokeStyle = sg; A.lineWidth = (o.rw ?? 0.45) / s; A.lineJoin = 'round'; A.stroke(sh.p);
    A.restore();
    // soft sheen
    const g = A.createRadialGradient(cx + L[0] * w * 0.28, cy + L[1] * h * 0.3, 0, cx + L[0] * w * 0.28, cy + L[1] * h * 0.3, Math.max(w, h) * 0.45);
    g.addColorStop(0, 'rgba(190,225,255,0.35)'); g.addColorStop(1, 'rgba(190,225,255,0)');
    A.fillStyle = g; A.fillRect(b[0], b[1], w, h);
    // tint glow from the instruments (bottom of the canopy)
    if (o.tint) {
      const tg = A.createLinearGradient(cx - L[0] * w * 0.5, cy - L[1] * h * 0.5, cx, cy);
      tg.addColorStop(0, css(o.tint, 0.3)); tg.addColorStop(0.6, css(o.tint, 0.04)); tg.addColorStop(1, css(o.tint, 0));
      A.fillStyle = tg; A.fillRect(b[0], b[1], w, h);
    }
    A.restore();
    this.rim(sh, 0.55, 0.0, 0.35);
    this.occlude(sh);
    if (o.tint) {
      E.save(); E.clip(sh.p, sh.rule);
      const tg = E.createLinearGradient(cx - L[0] * w * 0.5, cy - L[1] * h * 0.5, cx, cy);
      tg.addColorStop(0, css(o.tint, 0.22)); tg.addColorStop(0.5, css(o.tint, 0.03)); tg.addColorStop(1, css(o.tint, 0));
      E.fillStyle = tg; E.fillRect(b[0], b[1], w, h);
      E.restore();
    }
    this.rel(sh, o.h ?? 0.85, o.bev ?? Math.min(w, h) * 0.6, (o.h ?? 0.85) - 0.3);
    return sh;
  }
  // yellow/black hazard stripes in a shape
  hazard(sh, o = {}) {
    const A = this.A, b = sh.b;
    this.plate(sh, o.c || [214, 160, 40], { m: 'gun', h: o.h ?? 0.55, bev: o.bev ?? 0.5, hi: 0.4, lo: 0.4, ao: o.ao, tex: (P) => {
      const sw = o.sw ?? 1.6, ang = o.ang ?? rad(45);
      A.save(); A.fillStyle = css(o.c2 || [28, 28, 30], 0.92);
      const cx = sh.cx, cy = sh.cy, R2 = Math.hypot(b[2] - b[0], b[3] - b[1]);
      A.translate(cx, cy); A.rotate(ang);
      for (let x = -R2; x < R2; x += sw * 2) A.fillRect(x, -R2, sw, 2 * R2);
      A.restore();
    } });
  }
  // slatted vent: n slots across a rectangle (local, axis aligned)
  vent(x, y, w, h, n, o = {}) {
    const box = rrect(x, y, w, h, o.r ?? 0.4);
    this.recess(box, o.c || [30, 33, 40], { h: o.h ?? 0.35, lo: 0.5 });
    const horiz = o.dir !== 'v';
    for (let i = 0; i < n; i++) {
      const t = (i + 0.5) / n;
      const sl = horiz ? rrect(x + w * 0.08, y + h * t - h / n * 0.22, w * 0.84, h / n * 0.44, 0.15) : rrect(x + w * t - w / n * 0.22, y + h * 0.08, w / n * 0.44, h * 0.84, 0.15);
      if (o.glow) this.glow(sl, o.glow, { core: 0.25, aw: 0.3, h: 0.25 });
      else { this.A.fillStyle = 'rgba(0,0,0,0.65)'; this.A.fill(sl.p); this.R.fillStyle = gray(0.22); this.R.fill(sl.p); }
    }
  }
  rivets(pts, r = 0.3, c = [200, 205, 212]) {
    const { A, R } = this;
    for (const [x, y] of pts) {
      A.fillStyle = 'rgba(0,0,0,0.45)'; A.beginPath(); A.arc(x + 0.12, y + 0.18, r * 1.1, 0, TAU); A.fill();
      A.fillStyle = css(c); A.beginPath(); A.arc(x, y, r, 0, TAU); A.fill();
      A.fillStyle = 'rgba(255,255,255,0.7)'; A.beginPath(); A.arc(x - r * 0.3, y - r * 0.35, r * 0.4, 0, TAU); A.fill();
      R.fillStyle = 'rgba(255,255,255,0.25)'; R.beginPath(); R.arc(x, y, r, 0, TAU); R.fill();
    }
  }
  // per-pixel layers. `fill(g)` writes straight into g.a / g.e / g.r (RGBA bytes, W × H), using
  // g.wx(i), g.wy(j) for world coordinates and g.px = world units per pixel. Emissive is added.
  rasterArrays(bounds, fill) {
    const m = this.m, b = bounds;
    const x0 = m[4] + b[0] * m[0], x1 = m[4] + b[2] * m[0], y0 = m[5] + b[1] * m[3], y1 = m[5] + b[3] * m[3];
    const X0 = Math.floor(Math.min(x0, x1)), Y0 = Math.floor(Math.min(y0, y1));
    const W = Math.max(1, Math.ceil(Math.max(x0, x1)) - X0), H = Math.max(1, Math.ceil(Math.max(y0, y1)) - Y0);
    const ia = makeImage(W, H), ie = makeImage(W, H), ir = makeImage(W, H);
    fill({
      W, H, a: ia.data, e: ie.data, r: ir.data, px: 1 / this.k(),
      wx: (i) => (X0 + i + 0.5 - m[4]) / m[0], wy: (j) => (Y0 + j + 0.5 - m[5]) / m[3],
    });
    const t = tempCanvas(W, H), tc = t.getContext('2d');
    const blit = (ctx, img, op, sc = 1) => {
      tc.putImageData(img, 0, 0);
      ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.imageSmoothingEnabled = true;
      if (op) ctx.globalCompositeOperation = op;
      ctx.drawImage(t, 0, 0, W, H, X0 * sc, Y0 * sc, W * sc, H * sc); ctx.restore();
    };
    blit(this.A, ia);
    let lit = false; const ed = ie.data; for (let i = 3; i < ed.length; i += 4) if (ed[i]) { lit = true; break; }
    if (lit) blit(this.E, ie, 'lighter');
    blit(this.R, ir, null, this.rs);
  }
}
// one reusable canvas for per-pixel layers
let TEMP = null;
function tempCanvas(w, h) {
  if (!TEMP || TEMP.width < w || TEMP.height < h) TEMP = makeCanvas(Math.max(w, TEMP ? TEMP.width : 0), Math.max(h, TEMP ? TEMP.height : 0));
  return TEMP;
}
function makeImage(w, h) {
  if (typeof ImageData !== 'undefined') return new ImageData(w, h);
  return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
}

// ---------------------------------------------------------------- palette

const C = {
  white: [236, 240, 245], ceramic: [220, 226, 233], ceramicW: [232, 235, 238],
  steelL: [196, 204, 215], steel: [160, 170, 184], steelD: [108, 117, 131], titan: [128, 134, 146],
  graphite: [40, 44, 52], ink: [20, 23, 29],
  gunL: [98, 104, 116], gun: [70, 76, 88], gunD: [48, 52, 61], gunK: [33, 36, 43],
  hazard: [226, 164, 36], warm: [120, 108, 98],
  gold: [212, 164, 80], goldL: [240, 210, 140], goldD: [150, 104, 44], pearl: [238, 234, 228],
};
const GLOW = {
  cyan: [30, 214, 255], blue: [50, 130, 255], amber: [255, 150, 24], violet: [160, 70, 255], magenta: [255, 40, 180],
  red: [255, 34, 40], orange: [255, 96, 16], teal: [16, 255, 196], green: [50, 255, 110], gold: [255, 196, 80],
  white: [255, 255, 255], pink: [255, 90, 200],
};

// ---------------------------------------------------------------- sprites

const DRAW = {};
export const SPRITES = {};
function def(name, w, h, draw, pivot = [0.5, 0.5]) { SPRITES[name] = { w, h, pivot }; DRAW[name] = draw; }

// ===== SPRITES BEGIN
// ----- shared drawing helpers

// mechanical eye / sensor lens: dark socket, glowing lens, iris blades, glint
function eye(P, x, y, r, col, o = {}) {
  const { A, E, R } = P;
  if (o.socket !== false) P.recess(circ(x, y, r * (o.sr ?? 1.38)), C.ink, { h: 0.42, lo: 0.7 });
  const lens = circ(x, y, r);
  const g = E.createRadialGradient(x, y + r * 0.08, 0, x, y, r);
  const cf = o.core ?? 1;
  g.addColorStop(0, css(mix(col, WHITE, 0.94))); g.addColorStop(0.25 * cf, css(mix(col, WHITE, 0.55)));
  g.addColorStop(Math.min(0.62, 0.62 * cf + 0.12), css(col)); g.addColorStop(1, css(shade(col, 0.4)));
  E.fillStyle = g; E.fill(lens.p);
  const ga = A.createRadialGradient(x, y, 0, x, y, r);
  ga.addColorStop(0, css(mix(col, WHITE, 0.85))); ga.addColorStop(0.6, css(mix(col, WHITE, 0.25))); ga.addColorStop(1, css(shade(col, 0.35)));
  A.fillStyle = ga; A.fill(lens.p);
  const n = o.blades ?? 6;
  if (n) {
    for (const c of [A, E]) {
      c.save(); c.strokeStyle = c === A ? 'rgba(10,6,8,0.55)' : 'rgba(0,0,0,0.6)'; c.lineWidth = r * 0.08; c.lineCap = 'round';
      c.beginPath();
      for (let i = 0; i < n; i++) {
        const a = (i / n) * TAU + 0.3;
        c.moveTo(x + Math.cos(a) * r * 0.46, y + Math.sin(a) * r * 0.46);
        c.lineTo(x + Math.cos(a + 0.5) * r * 0.97, y + Math.sin(a + 0.5) * r * 0.97);
      }
      c.stroke(); c.restore();
    }
    // dark aperture ring
    for (const c of [A, E]) { c.save(); c.strokeStyle = 'rgba(0,0,0,0.5)'; c.lineWidth = r * 0.07; c.beginPath(); c.arc(x, y, r * 0.46, 0, TAU); c.stroke(); c.restore(); }
  }
  // glass dome highlight
  A.save(); A.clip(lens.p);
  A.fillStyle = 'rgba(255,255,255,0.85)';
  A.beginPath(); A.ellipse(x - r * 0.36, y - r * 0.42, r * 0.28, r * 0.16, -0.6, 0, TAU); A.fill();
  A.strokeStyle = 'rgba(255,255,255,0.35)'; A.lineWidth = r * 0.08;
  A.beginPath(); A.arc(x, y, r * 0.8, rad(195), rad(255)); A.stroke();
  A.restore();
  P.rel(lens, o.h ?? 0.8, r * 0.8, (o.h ?? 0.8) - 0.25);
}

// a stack of horizontal armour bands (for segmented creatures/machines)
function bands(P, sh, ys, o = {}) {
  for (const y of ys) P.seam(line([[sh.b[0] - 1, y], [sh.b[2] + 1, y]]), { w: o.w ?? 0.3, a: o.a ?? 0.5, clip: sh });
}

// paints a flat decal (accent paint) on top of what is drawn, no relief
function decal(P, sh, col, a = 1) {
  const A = P.A; A.save(); A.globalCompositeOperation = 'source-atop'; A.fillStyle = css(col, a); A.fill(sh.p, sh.rule); A.restore();
}

// thin hairline highlight along an open path (sharp crease catching light)
function crease(P, sh, a = 0.35, w = 0.18) {
  const A = P.A; A.save(); A.globalCompositeOperation = 'source-atop'; A.strokeStyle = `rgba(255,255,255,${a})`; A.lineWidth = w; A.lineCap = 'round'; A.stroke(sh.p); A.restore();
}

// a round pipe along an open path: shadow, cylinder shading, highlight, rounded relief
function pipe(P, sh, w, col, o = {}) {
  const { A, E, R } = P, k = P.k(), L = P.ll();
  for (const c of P.cs) { c.save(); c.lineCap = o.cap || 'round'; c.lineJoin = 'round'; }
  shadowOnly(A, P.m, 'rgba(0,0,0,0.5)', w * 0.8 * k, -LX * w * 0.4 * k, -LY * w * 0.4 * k, (c) => { c.lineCap = 'round'; c.lineWidth = w; c.stroke(sh.p); }, 'source-atop');
  A.strokeStyle = css(shade(col, 0.55)); A.lineWidth = w; A.stroke(sh.p);
  A.strokeStyle = css(col); A.lineWidth = w * 0.68; A.stroke(sh.p);
  A.save(); A.translate(L[0] * w * 0.2, L[1] * w * 0.2);
  A.strokeStyle = css(shade(col, 1.45), 0.85); A.lineWidth = w * 0.22; A.stroke(sh.p);
  A.restore();
  E.strokeStyle = '#000'; E.lineWidth = w; E.stroke(sh.p);
  const h = o.h ?? 0.7;
  R.strokeStyle = gray(h - 0.25); R.lineWidth = w; R.stroke(sh.p);
  R.strokeStyle = gray(h - 0.1); R.lineWidth = w * 0.7; R.stroke(sh.p);
  R.strokeStyle = gray(h); R.lineWidth = w * 0.35; R.stroke(sh.p);
  for (const c of P.cs) c.restore();
}

// hydraulic piston from (x0, y0) (sleeve) to (x1, y1) (rod end)
function piston(P, x0, y0, x1, y1, w) {
  const mx = lerp(x0, x1, 0.55), my = lerp(y0, y1, 0.55);
  pipe(P, line([[x0, y0], [mx, my]]), w, C.gun, { cap: 'butt', h: 0.7 });
  pipe(P, line([[mx, my], [x1, y1]]), w * 0.55, C.steelL, { h: 0.75 });
  P.plate(circ(x0, y0, w * 0.62), C.gunL, { m: 'gun', h: 0.78, bev: w * 0.3 });
  P.plate(circ(x1, y1, w * 0.5), C.steel, { m: 'steel', h: 0.8, bev: w * 0.3 });
}

// crusher roller with its axis along x, teeth in staggered rows
function roller(P, x, y, w, h, o = {}) {
  const { A, R } = P;
  const sh = rrect(x, y, w, h, 1.2);
  P.ao(sh, 0.5, 1.5, 0.6);
  const g = A.createLinearGradient(0, y, 0, y + h);
  const c = o.c || C.steelD;
  g.addColorStop(0, css(shade(c, 0.45))); g.addColorStop(0.28, css(shade(c, 1.25))); g.addColorStop(0.55, css(c)); g.addColorStop(1, css(shade(c, 0.35)));
  A.fillStyle = g; A.fill(sh.p);
  P.occlude(sh);
  const gr = R.createLinearGradient(0, y, 0, y + h);
  gr.addColorStop(0, gray(0.3)); gr.addColorStop(0.4, gray(0.62)); gr.addColorStop(1, gray(0.28));
  R.fillStyle = gr; R.fill(sh.p);
  const rows = o.rows ?? 2, step = o.step ?? 6;
  for (let r = 0; r < rows; r++) {
    const ty = y + h * ((r + 0.5) / rows);
    for (let tx = x + step * (0.5 + (r % 2) * 0.5); tx < x + w - 1; tx += step) {
      const t = poly([[tx, ty - h / rows * 0.36], [tx + step * 0.28, ty], [tx, ty + h / rows * 0.36], [tx - step * 0.28, ty]], 0.2);
      P.plate(t, C.steel, { m: 'steel', h: 0.7, bev: 0.4, ao: 0.35, rw: 0.3 });
    }
  }
  // end caps
  P.plate(rrect(x - 1, y - 0.5, 3, h + 1, 0.8), C.gun, { m: 'gun', h: 0.66, bev: 0.6 });
  P.plate(rrect(x + w - 2, y - 0.5, 3, h + 1, 0.8), C.gun, { m: 'gun', h: 0.66, bev: 0.6 });
}

// ring of bolts
function boltRing(P, x, y, r, n, br = 0.4, a0 = 0) {
  const pts = [];
  for (let i = 0; i < n; i++) { const a = a0 + (i / n) * TAU; pts.push([x + Math.cos(a) * r, y + Math.sin(a) * r]); }
  P.rivets(pts, br);
}

// brighter molten spots inside an emissive area (furnaces, exhausts)
function hotspots(P, x, y, r, n) {
  const E = P.E, rng = P.rng;
  E.save(); E.globalCompositeOperation = 'lighter';
  for (let i = 0; i < n; i++) {
    const a = rng() * TAU, d = Math.sqrt(rng()) * r * 0.7, rr = r * lerp(0.25, 0.55, rng());
    const cx = x + Math.cos(a) * d, cy = y + Math.sin(a) * d;
    const g = E.createRadialGradient(cx, cy, 0, cx, cy, rr);
    g.addColorStop(0, 'rgba(255,190,90,0.55)'); g.addColorStop(1, 'rgba(255,120,30,0)');
    E.fillStyle = g; E.fillRect(cx - rr, cy - rr, rr * 2, rr * 2);
  }
  E.restore();
}
// ===== player ships (point up): white ceramic + light steel, dark glass, own accent

def('joueur_eclair', 34, 40, (P) => {
  const cy = GLOW.cyan;
  // dark chassis, seen in the gaps between panels
  P.plate(sym([[0, -10], [4.2, -7, 0.8], [6.8, 3, 1], [7.2, 15.5, 1], [5.6, 19.2, 0.6], [0, 19.4]]), C.gunD, { m: 'gun', h: 0.36, bev: 1.4, edge: 0.18, ao: 0, hi: 0.3 });
  P.sym(() => {
    const wing = poly([[4.6, -4.4, 0.4], [15.4, 8.8, 0.5], [16.5, 11.8, 0.6], [15.7, 13.7, 0.4], [10.8, 12.7, 0.3], [8.0, 14.9, 0.5], [5.0, 13.9, 0.4]]);
    P.plate(wing, C.titan, { m: 'steel', h: 0.44, bev: 1.0, edge: 0.22 });
    P.seam(line([[8.4, 12.9], [13.4, 9.6]]), { w: 0.2, a: 0.35 });
    const pnl = poly([[5.6, -1.4, 0.4], [12.4, 6.6, 0.5], [11.6, 9.6, 0.4], [5.8, 9.4, 0.4]]);
    P.plate(pnl, C.ceramicW, { h: 0.53, bev: 0.7, rw: 0.35 });
    decal(P, poly([[5.9, 0.6], [6.9, 0.4], [11.9, 6.5], [11.5, 7.5]]), [44, 52, 64], 0.85);
    P.seam(line([[6.6, 4.0], [10.4, 9.2]]), { w: 0.2, a: 0.28 });
    P.eline(line([[5.4, -3.6], [14.9, 8.0]]), cy, 0.5, { h: 0.5 });
    const tip = poly([[14.6, 6.6, 0.6], [16.7, 10.6, 0.5], [16.3, 14.6, 0.5], [14.5, 14.0, 0.4]]);
    P.plate(tip, C.gunL, { m: 'gun', h: 0.52, bev: 0.5 });
    P.lamp(15.6, 13.1, 0.55, cy, { h: 0.55 });
    const nac = poly([[3.4, 3.8, 1], [6.4, 5.8, 1.2], [7.0, 15.8, 0.8], [6.0, 18.8, 0.6], [3.5, 18.8, 0.6], [2.9, 12, 0.5]]);
    P.plate(nac, C.steelL, { m: 'steel', h: 0.62, bev: 1.2, edge: 0.38 });
    P.recess(poly([[3.8, 4.6, 0.6], [6.0, 6.2, 0.6], [6.1, 7.4, 0.3], [3.6, 6.5, 0.3]]), C.ink, { h: 0.4 });
    P.seam(line([[3.3, 11.4], [6.75, 11.4]]), { w: 0.22 });
    P.vent(4.0, 12.4, 2.1, 3.8, 3, { glow: shade(cy, 0.7) });
    P.nozzle(oval(4.75, 18.1, 1.8, 1.05), cy, { c: C.steelD });
  });
  const body = sym([[0, -19.6], [1.0, -17.4, 0.6], [2.4, -12.4, 1], [3.5, -5.4, 1.5], [4.2, 2.2, 2], [4.0, 10.5, 1.5], [3.1, 15.8, 1], [1.8, 17.6, 0.6], [0, 17.8]]);
  P.plate(body, C.white, { h: 0.66, bev: 2.6, edge: 0.3, gloss: 0.3, rw: 0.5 });
  P.sym(() => {
    const side = poly([[3.25, -3.4, 0.5], [4.05, 2.2, 0.8], [3.9, 10.4, 0.8], [3.0, 14.8, 0.4], [2.45, 13.4, 0.3], [2.85, 2.0, 0.4], [2.55, -2.4, 0.3]]);
    P.plate(side, C.steel, { m: 'steel', h: 0.66, bev: 0.5, ao: 0.3, rw: 0.3 });
    const can = poly([[2.2, -12.6, 0.3], [6.2, -8.0, 0.4], [6.5, -6.5, 0.4], [2.9, -7.2, 0.3]]);
    P.plate(can, C.ceramic, { h: 0.6, bev: 0.6, rw: 0.35 });
    P.eline(line([[3.2, -11.4], [6.0, -8.0]]), cy, 0.3, { core: 0.5 });
  });
  const nose = sym([[0, -19.6], [1.0, -17.4, 0.6], [1.7, -15.0, 0.4], [0, -15.7]]);
  P.plate(nose, C.gun, { m: 'gun', h: 0.66, bev: 0.6 });
  P.lamp(0, -17.0, 0.38, cy, { socket: false });
  const spine = sym([[0, -4.6], [1.5, -3.8, 0.6], [1.9, 7, 0.8], [1.2, 13.4, 0.6], [0, 14.2]]);
  P.plate(spine, C.steelL, { m: 'steel', h: 0.78, bev: 1.0, rw: 0.35 });
  P.seam(line([[-1.6, 3.2], [1.6, 3.2]]), { w: 0.22 });
  P.seam(line([[-1.4, 9.2], [1.4, 9.2]]), { w: 0.22 });
  P.eline(line([[0, 5], [0, 8]]), cy, 0.45);
  P.seam(line([[-2.8, -9.8], [0, -10.6], [2.8, -9.8]]), { w: 0.2, a: 0.25 });
  const cpt = sym([[0, -14.8], [1.2, -12.6, 1], [1.95, -8.5, 1.2], [1.6, -5.4, 1], [0, -4.2]]);
  P.glass(cpt, { tint: cy, h: 0.92 });
});

def('joueur_rempart', 40, 42, (P) => {
  const am = GLOW.amber;
  P.plate(sym([[0, -15], [7, -12, 1], [11, -6, 1], [11, 15, 1], [6, 20.4, 0.8], [0, 20.6]]), C.gunD, { m: 'gun', h: 0.36, bev: 1.4, edge: 0.18, ao: 0, hi: 0.3 });
  const wing = sym([[0, -6], [8, -7.2, 0.6], [17.6, -2.2, 0.8], [18.6, 6.8, 0.8], [16.8, 12.4, 0.8], [8, 14.6, 0.6], [0, 15]]);
  P.plate(wing, C.titan, { m: 'steel', h: 0.44, bev: 1.4, edge: 0.22 });
  P.sym(() => {
    const pod = poly([[12.6, -13.2, 0.8], [16.0, -14.0, 0.8], [17.2, -8, 0.8], [17.4, 9.6, 1], [15.6, 13.6, 1], [12.4, 12.6, 0.8], [11.6, -4, 0.8]]);
    P.plate(pod, C.steel, { m: 'steel', h: 0.64, bev: 1.4, edge: 0.4 });
    const cap = poly([[12.8, -13.0, 0.8], [16.0, -13.8, 0.8], [17.0, -8.4, 0.6], [16.9, -3.2, 0.5], [12.2, -2.8, 0.5], [11.9, -5, 0.6]]);
    P.plate(cap, C.white, { h: 0.72, bev: 0.9, gloss: 0.25 });
    decal(P, poly([[12.0, -6.2], [17.0, -6.6], [17.0, -5.4], [12.0, -5.0]]), am, 0.9);
    const brl = rrect(13.4, -19.6, 2.3, 7.2, 0.6);
    P.plate(brl, C.steelD, { m: 'steel', h: 0.6, bev: 0.5 });
    P.plate(rrect(13.1, -19.9, 2.9, 2.1, 0.4), C.gun, { m: 'gun', h: 0.64, bev: 0.3 });
    P.recess(rrect(14.0, -19.85, 1.1, 0.9, 0.3), C.ink, { h: 0.3 });
    P.plate(rrect(12.9, -14.6, 3.4, 2.0, 0.6), C.gun, { m: 'gun', h: 0.74, bev: 0.4 });
    P.vent(13.0, -1.0, 3.4, 6.0, 4, { glow: shade(am, 0.7) });
    P.seam(line([[12.3, 6.6], [17.2, 6.6]]), { w: 0.25 });
    P.lamp(16.0, 11.4, 0.55, am);
    const ap = poly([[5.6, -4.8, 0.6], [11.0, -5.8, 0.6], [11.2, 10.6, 0.6], [5.8, 12.0, 0.6]]);
    P.plate(ap, C.gunL, { m: 'gun', h: 0.55, bev: 0.8 });
    P.rivets([[6.6, -3.6], [10.2, -4.4], [6.8, 10.6], [10.4, 9.8]], 0.3);
    P.hazard(rrect(6.8, 4.6, 3.6, 1.8, 0.3), { sw: 0.8, h: 0.6 });
  });
  const blk = sym([[0, 10], [9.2, 10.4, 0.8], [9.4, 19.2, 0.8], [4.2, 20.4, 0.6], [0, 19.8]]);
  P.plate(blk, C.gun, { m: 'gun', h: 0.5, bev: 0.8 });
  P.sym(() => P.nozzle(oval(6.4, 18.9, 2.4, 1.3), am, { c: C.steelD }));
  P.nozzle(oval(0, 19.5, 2.2, 1.1), am, { c: C.steelD });
  const hull = sym([[0, -20.4], [3.4, -19.8, 0.6], [6.4, -16.6, 0.8], [8.8, -8.6, 1], [9.7, 3, 1], [8.6, 12.4, 1], [4.8, 15.4, 0.8], [0, 15.8]]);
  P.plate(hull, C.ceramic, { h: 0.68, bev: 2.4, edge: 0.3, gloss: 0.22, rw: 0.5 });
  const prow = sym([[0, -20.4], [3.6, -19.8, 1], [6.0, -16.4, 1], [4.4, -14.0, 0.6], [0, -13.2]]);
  P.plate(prow, C.steelL, { m: 'steel', h: 0.74, bev: 1.0 });
  P.recess(sym([[0, -18.2], [3.4, -17.6, 0.4], [3.8, -16.6, 0.4], [0, -16.9]]), C.ink, { h: 0.5 });
  P.glow(sym([[0, -17.9], [3.0, -17.4, 0.3], [3.3, -16.9, 0.3], [0, -17.2]]), am, { core: 0.5, h: 0.55 });
  P.sym(() => {
    const sp = poly([[4.9, -12.4, 0.4], [7.9, -8.4, 0.4], [9.0, 3.0, 0.6], [8.1, 11.6, 0.6], [5.6, 12.8, 0.4], [5.2, 3.2, 0.4], [4.4, -6, 0.4]]);
    P.plate(sp, C.gun, { m: 'gun', h: 0.76, bev: 0.8, hi: 0.6 });
    P.plate(poly([[5.5, -2.4, 0.3], [8.7, -1.6, 0.3], [8.9, 2.2, 0.3], [5.7, 1.6, 0.3]]), C.steelL, { m: 'steel', h: 0.8, bev: 0.4, ao: 0.3 });
    P.seam(line([[4.9, -2.2], [8.6, -1.4]]), { w: 0.22 });
    P.seam(line([[5.3, 6.0], [8.7, 6.4]]), { w: 0.22 });
    P.eline(line([[7.1, 0.6], [7.4, 4.4]]), am, 0.5);
    P.rivets([[5.6, -9.4], [8.0, 9.8]], 0.28);
  });
  const spine = sym([[0, -12.6], [2.6, -11.6, 0.8], [3.4, 2, 0.8], [2.8, 12.8, 0.8], [0, 13.6]]);
  P.plate(spine, C.steel, { m: 'steel', h: 0.82, bev: 1.0 });
  for (const y of [1.5, 5.5, 9.5]) P.seam(line([[-2.9, y], [2.9, y]]), { w: 0.22, a: 0.45 });
  P.eline(line([[0, 3.0], [0, 4.2]]), am, 0.5);
  P.eline(line([[0, 7.0], [0, 8.2]]), am, 0.5);
  const cpt = sym([[0, -11.8], [1.8, -10.6, 0.8], [2.3, -6.6, 0.8], [1.8, -2.6, 0.8], [0, -1.8]]);
  P.glass(cpt, { tint: am, h: 0.95 });
});

def('joueur_spectre', 32, 44, (P) => {
  const vi = GLOW.violet;
  const smoke = [84, 88, 104];
  P.plate(sym([[0, -9], [3.6, -6], [7, 10], [5, 19], [0, 19.6]]), C.gunK, { m: 'gun', h: 0.34, bev: 1.2, edge: 0.18, ao: 0, hi: 0.2 });
  const wing = sym([[0, -9], [5, -5.2], [15.4, 14.6, 0.3], [14.2, 16.4, 0.3], [9.4, 15.0], [6.4, 19.6, 0.3], [2.6, 17.6], [0, 18]]);
  P.plate(wing, smoke, { m: 'steel', h: 0.42, bev: 1.0, edge: 0.2, hi: 0.65 });
  P.sym(() => {
    // stealth facets, flat shaded by orientation
    P.A.save(); P.A.globalCompositeOperation = 'source-atop';
    P.A.fillStyle = 'rgba(255,255,255,0.16)'; P.A.fill(poly([[5, -5.2], [15.4, 14.6], [9.4, 15.0], [5.6, 6]]).p);
    P.A.fillStyle = 'rgba(0,0,0,0.32)'; P.A.fill(poly([[9.4, 15.0], [6.4, 19.6], [2.6, 17.6], [5.6, 6]]).p);
    P.A.restore();
    // white ceramic leading edge
    const le = poly([[5.0, -5.2, 0.2], [15.4, 14.6, 0.3], [14.4, 14.4, 0.2], [5.4, -2.6, 0.2]]);
    P.plate(le, C.ceramic, { h: 0.5, bev: 0.4, ao: 0.25, rw: 0.3 });
    P.seam(line([[5.4, -2.4], [5.6, 6], [9.4, 15.0]]), { w: 0.2, a: 0.35 });
    P.seam(line([[5.6, 6], [2.6, 17.6]]), { w: 0.2, a: 0.3 });
    P.eline(line([[6.6, 0.6], [12.6, 12.0]]), vi, 0.35, { h: 0.45 });
    const slot = poly([[3.4, 16.4, 0.2], [8.6, 14.4, 0.2], [8.2, 15.5, 0.2], [3.6, 17.5, 0.2]]);
    P.recess(poly([[3.1, 16.0, 0.2], [8.9, 13.9, 0.2], [8.5, 15.9, 0.2], [3.3, 17.9, 0.2]]), C.ink, { h: 0.3 });
    P.glow(slot, vi, { core: 0.6, h: 0.3 });
    P.lamp(14.6, 15.2, 0.4, vi, { socket: false });
  });
  const body = sym([[0, -21.6], [0.9, -17, 0.2], [2.6, -8, 0.6], [3.6, 2, 0.8], [3.2, 12, 0.8], [2.0, 17, 0.6], [0, 18.6]]);
  P.plate(body, C.steelL, { m: 'steel', h: 0.66, bev: 2.0, edge: 0.3, hi: 0.6 });
  P.sym(() => {
    P.A.save(); P.A.globalCompositeOperation = 'source-atop';
    P.A.fillStyle = 'rgba(255,255,255,0.14)'; P.A.fill(poly([[0, -21.6], [0.9, -17], [2.6, -8], [0, -10]]).p);
    P.A.fillStyle = 'rgba(20,22,34,0.45)'; P.A.fill(poly([[2.6, -8], [3.6, 2], [3.2, 12], [1.2, 10], [1.4, -2]]).p);
    P.A.restore();
    P.seam(line([[0.2, -10], [2.6, -8], [1.4, -2], [1.2, 10], [3.2, 12]]), { w: 0.2, a: 0.3 });
    P.eline(line([[3.0, 3.6], [2.7, 10.4]]), vi, 0.35);
  });
  const ridge = sym([[0, -9.4], [1.2, -8, 0.3], [1.3, 13, 0.4], [0, 15.4]]);
  P.plate(ridge, smoke, { m: 'gun', h: 0.78, bev: 0.6, hi: 0.55 });
  P.eline(line([[0, 1], [0, 11]]), vi, 0.3, { core: 0.7 });
  const cpt = sym([[0, -16.4], [0.9, -13.6, 0.4], [1.35, -9.6, 0.5], [0.8, -7.2, 0.4], [0, -6.6]]);
  P.glass(cpt, { tint: vi, h: 0.9, c: [52, 50, 80] });
});

def('joueur_nova', 36, 40, (P) => {
  const mg = GLOW.magenta;
  const cy0 = 2.5;
  P.sym(() => {
    const fin = poly([[8, -6, 0.5], [16.4, 6.8, 0.6], [16.2, 12.6, 0.6], [12.4, 9.6, 0.5], [8.6, 7.4, 0.5]]);
    P.plate(fin, C.titan, { m: 'steel', h: 0.42, bev: 1.0, ao: 0 });
    const fp = poly([[9.6, -2.2, 0.4], [14.6, 6.0, 0.5], [12.8, 7.6, 0.4], [9.4, 5.4, 0.4]]);
    P.plate(fp, C.ceramic, { h: 0.5, bev: 0.5 });
    P.eline(line([[9.0, -4.4], [15.8, 6.6]]), mg, 0.45, { h: 0.45 });
    P.lamp(15.6, 11.2, 0.5, mg);
  });
  // ring hull in eight segments separated by dark gaps
  P.plate(ring(0, cy0, 8.0, 13.6), C.gunD, { m: 'gun', h: 0.4, bev: 1.0, ao: 0, hi: 0.2 });
  for (let i = 0; i < 8; i++) {
    const a0 = rad(-90 + 22.5 + i * 45) + 0.045, a1 = a0 + rad(45) - 0.09;
    P.plate(arcBand(0, cy0, 9.9, 13.4, a0, a1, 0.4), i % 2 ? C.ceramic : C.white, { h: 0.64, bev: 0.8, edge: 0.4, gloss: 0.15, rw: 0.4 });
    const am = (a0 + a1) / 2;
    P.plate(arcBand(0, cy0, 10.3, 11.3, am - 0.16, am + 0.16, 0.2), C.gun, { m: 'gun', h: 0.66, bev: 0.3, ao: 0.3, rw: 0.25 });
    if (i % 2 === 0) P.lamp(Math.cos(am) * 12.5, cy0 + Math.sin(am) * 12.5, 0.35, mg, { socket: false });
  }
  P.recess(ring(0, cy0, 8.0, 9.9), C.ink, { h: 0.32 });
  P.glow(ring(0, cy0, 8.6, 9.3), mg, { core: 0.55, h: 0.38 });
  const front = sym([[0, -19.6], [1.4, -16.6, 0.8], [3.3, -9, 1.2], [3.7, -4.6, 0.8], [0, -4.0]]);
  P.plate(front, C.white, { h: 0.7, bev: 1.8, edge: 0.34, gloss: 0.3 });
  P.sym(() => P.plate(poly([[2.6, -9.8, 0.4], [3.5, -5.2, 0.4], [2.2, -4.6, 0.3], [1.9, -8.6, 0.3]]), C.steel, { m: 'steel', h: 0.7, bev: 0.4, ao: 0.25 }));
  const rear = sym([[0, 9.4], [3.6, 9.6, 0.8], [3.0, 15.4, 0.8], [1.6, 18.4, 0.6], [0, 18.8]]);
  P.plate(rear, C.ceramic, { h: 0.66, bev: 1.4 });
  P.seam(line([[-3.2, 13.2], [3.2, 13.2]]), { w: 0.22 });
  P.nozzle(oval(0, 17.6, 2.0, 1.0), mg, { c: C.steelD });
  // core in its cradle
  P.plate(circ(0, cy0, 6.6), C.gun, { m: 'gun', h: 0.6, bev: 1.2 });
  P.save(); P.translate(0, cy0);
  P.radial(4, () => P.plate(poly([[-1.1, -8.6], [1.1, -8.6], [0.75, -5.2], [-0.75, -5.2]], 0.3), C.steelL, { m: 'steel', h: 0.74, bev: 0.4 }), rad(45));
  P.restore();
  P.recess(circ(0, cy0, 4.6), C.ink, { h: 0.45, lo: 0.7 });
  eye(P, 0, cy0, 3.4, mg, { socket: false, blades: 6, h: 0.9, core: 0.5 });
  P.glow(ring(0, cy0, 4.3, 4.65), mg, { core: 0.3, h: 0.5 });
  const cpt = sym([[0, -15.6], [1.15, -13.4, 0.8], [1.8, -9.6, 0.9], [1.4, -6.4, 0.6], [0, -5.6]]);
  P.glass(cpt, { tint: mg, h: 0.95 });
});

def('drone_allie', 12, 12, (P) => {
  const cy = GLOW.cyan;
  P.sym(() => {
    const pod = poly([[2.6, -3.6, 0.6], [5.6, -1.6, 0.6], [5.6, 2.8, 0.6], [3.4, 4.8, 0.6], [2.4, 1.4, 0.4]]);
    P.plate(pod, C.titan, { m: 'steel', h: 0.5, bev: 0.7, ao: 0 });
    P.eline(line([[5.0, -1.2], [5.0, 2.0]]), cy, 0.35);
  });
  const body = sym([[0, -5.6], [2.0, -5.0, 1], [3.6, -2, 1], [3.6, 2.4, 1], [2.0, 5, 1], [0, 5.4]]);
  P.plate(body, C.white, { h: 0.7, bev: 1.6, edge: 0.3, gloss: 0.3, rw: 0.35 });
  P.seam(line([[-3.2, 1.9], [3.2, 1.9]]), { w: 0.2 });
  P.plate(circ(0, -1.0, 1.9), C.gunD, { m: 'gun', h: 0.7, bev: 0.5, rw: 0.3 });
  eye(P, 0, -1.0, 1.2, cy, { socket: false, blades: 0, h: 0.85 });
  P.nozzle(oval(0, 4.8, 1.2, 0.6), cy, { c: C.steelD });
});
// ===== enemies (point down): gunmetal and graphite, hazard details, red / orange / magenta light

// a hood cap over the rear half of a circle of radius r (y < 0 side)
function hood(r, cut = 1.2, bulge = 1.5) {
  const a = Math.asin(cut / r);
  const s = new Shape();
  s.M(-Math.cos(a) * r, -cut).arc(0, 0, r, Math.PI + a, TAU - a).Q(0, -cut + bulge, -Math.cos(a) * r, -cut).Z();
  s._e(-r, -r); s._e(r, 0);
  return s;
}

def('drone', 22, 22, (P) => {
  const red = GLOW.red;
  P.radial(4, () => {
    const bl = poly([[-1.9, -5.0, 0.3], [1.9, -5.0, 0.3], [2.8, -9.2, 0.5], [0.8, -10.6, 0.3], [-0.8, -10.6, 0.3], [-2.8, -9.2, 0.5]]);
    P.plate(bl, C.gun, { m: 'gun', h: 0.45, bev: 0.7, ao: 0, hi: 0.45 });
    P.plate(poly([[-1.3, -8.9, 0.2], [1.3, -8.9, 0.2], [0.7, -10.3, 0.2], [-0.7, -10.3, 0.2]]), C.hazard, { m: 'gun', h: 0.5, bev: 0.3, ao: 0.2 });
    P.eline(line([[0, -5.8], [0, -8.2]]), red, 0.32);
  }, rad(45));
  P.plate(circ(0, 0, 6.8), C.gunL, { m: 'gun', h: 0.72, bev: 3.2, edge: 0.3, gloss: 0.18 });
  P.plate(hood(6.8, 0.6, 1.8), C.gun, { m: 'gun', h: 0.78, bev: 1.2, ao: 0.3 });
  P.seam(line([[-4.6, -3.4], [-1.4, -5.6]]), { w: 0.2, a: 0.35 });
  P.seam(line([[4.6, -3.4], [1.4, -5.6]]), { w: 0.2, a: 0.35 });
  P.vent(-2.0, -5.6, 4.0, 1.8, 3, { dir: 'v', glow: shade(GLOW.orange, 0.6) });
  P.rivets([[-5.4, 1.8], [5.4, 1.8]], 0.3);
  eye(P, 0, 2.2, 2.9, red, { h: 0.85 });
});

def('chasseur', 30, 32, (P) => {
  const red = GLOW.red, or = GLOW.orange;
  P.plate(sym([[0, -15], [5.5, -14, 1], [7, -2, 1], [4, 10, 1], [0, 14]]), C.gunK, { m: 'gun', h: 0.35, bev: 1.0, edge: 0.18, ao: 0, hi: 0.25 });
  P.sym(() => {
    const wing = poly([[3.0, -8.4, 0.4], [12.8, 0.8, 0.4], [14.8, 9.8, 0.3], [13.4, 11.6, 0.3], [11.0, 6.4, 0.3], [3.4, 4.8, 0.4]]);
    P.plate(wing, C.gun, { m: 'gun', h: 0.42, bev: 1, hi: 0.45 });
    const ap = poly([[4.2, -5.4, 0.4], [10.8, 1.2, 0.4], [11.0, 4.4, 0.3], [4.4, 3.2, 0.4]]);
    P.plate(ap, C.gunL, { m: 'gun', h: 0.52, bev: 0.6 });
    P.seam(line([[5.0, -1.0], [10.6, 2.6]]), { w: 0.2, a: 0.4 });
    P.hazard(poly([[12.5, 3.4, 0.2], [14.8, 9.8, 0.2], [13.4, 11.6, 0.2], [12.0, 7.6, 0.2]]), { sw: 0.7, h: 0.5, ao: 0.25 });
    P.eline(line([[4.4, 4.4], [10.6, 5.8]]), red, 0.42);
    const nac = poly([[2.4, -15.4, 0.6], [6.4, -15.4, 0.6], [7.0, -6, 0.6], [5.6, -1.4, 0.5], [2.8, -2.2, 0.5]]);
    P.plate(nac, C.gunL, { m: 'gun', h: 0.6, bev: 1.0 });
    P.vent(3.5, -11.2, 2.5, 3.6, 3, { glow: shade(red, 0.65) });
    P.nozzle(oval(4.5, -14.8, 1.8, 1.0), or, { c: C.gunD });
  });
  const body = sym([[0, -14], [2.6, -13.2, 0.8], [3.6, -6, 1], [3.4, 4, 1], [2.2, 11, 0.8], [0.8, 14.8, 0.4], [0, 15.8]]);
  P.plate(body, C.gunL, { m: 'gun', h: 0.68, bev: 2.0, edge: 0.3, gloss: 0.12 });
  const crest = sym([[0, -12.4], [1.4, -11.6, 0.4], [1.8, 0, 0.5], [0.9, 6, 0.4], [0, 6.6]]);
  P.plate(crest, C.gun, { m: 'gun', h: 0.76, bev: 0.6 });
  bands(P, crest, [-8, -4.6]);
  P.recess(sym([[0, 7.4], [1.6, 8.4, 0.4], [1.3, 11.6, 0.4], [0, 12.6]]), C.ink, { h: 0.45 });
  P.glow(sym([[0, 8.2], [0.9, 8.9, 0.3], [0.7, 11.0, 0.3], [0, 11.7]]), red, { core: 0.7, h: 0.5 });
  P.sym(() => P.lamp(2.4, -3.0, 0.42, red, { socket: false }));
});

def('kamikaze', 20, 26, (P) => {
  const or = GLOW.orange;
  P.sym(() => {
    const fin = poly([[2.6, -4.6, 0.3], [8.4, -12.0, 0.4], [9.6, -10.8, 0.3], [8.4, -6.6, 0.3], [3.4, 0.6, 0.3]]);
    P.plate(fin, C.gun, { m: 'gun', h: 0.45, bev: 0.6, ao: 0, hi: 0.45 });
    P.hazard(poly([[7.0, -10.0, 0.1], [8.4, -12.0, 0.2], [9.6, -10.8, 0.2], [9.0, -8.6, 0.1]]), { sw: 0.55, h: 0.5, ao: 0 });
    const sp = poly([[3.0, 0.4, 0.1], [7.6, 3.0, 0.05], [3.1, 4.0, 0.1]]);
    P.plate(sp, C.steelD, { m: 'steel', h: 0.52, bev: 0.4 });
    const sp2 = poly([[3.2, -5.6, 0.1], [6.0, -4.6, 0.05], [3.4, -3.0, 0.1]]);
    P.plate(sp2, C.steelD, { m: 'steel', h: 0.52, bev: 0.3 });
  });
  const body = sym([[0, -12.6], [2.2, -11.6, 0.6], [3.6, -5, 1], [3.4, 3, 1], [2.6, 8.4, 0.6], [0, 12.9]]);
  P.plate(body, C.gunL, { m: 'gun', h: 0.7, bev: 2.2, edge: 0.3 });
  bands(P, body, [-7.4, -3.8]);
  P.vent(-1.4, -2.6, 2.8, 4.2, 3, { glow: shade(or, 0.75) });
  // heated nose cone
  const nose = sym([[0, 2.2], [3.35, 3.4, 0.6], [2.5, 8.4, 0.6], [0, 12.9]]);
  const { A, E } = P;
  P.ao(nose, 0.4, 1.0, 0.4);
  const ga = A.createLinearGradient(0, 2.2, 0, 12.9);
  ga.addColorStop(0, css([66, 60, 62])); ga.addColorStop(0.5, css([110, 62, 48])); ga.addColorStop(0.8, css([210, 120, 60])); ga.addColorStop(1, css([255, 230, 180]));
  A.fillStyle = ga; A.fill(nose.p);
  P.rim(nose, 0.4, 0.3, 0.4);
  const ge = E.createLinearGradient(0, 2.6, 0, 12.9);
  ge.addColorStop(0, 'rgba(0,0,0,1)'); ge.addColorStop(0.45, css([90, 8, 2])); ge.addColorStop(0.72, css([230, 50, 8])); ge.addColorStop(0.9, css([255, 150, 50])); ge.addColorStop(1, css([255, 245, 215]));
  E.fillStyle = ge; E.fill(nose.p);
  for (const y of [5.6, 8.2]) { E.strokeStyle = 'rgba(0,0,0,0.5)'; E.lineWidth = 0.3; E.beginPath(); E.moveTo(-3.4, y); E.lineTo(3.4, y); E.save(); E.clip(nose.p); E.stroke(); E.restore(); }
  P.seam(line([[-3.4, 5.6], [3.4, 5.6]]), { w: 0.25, clip: nose, a: 0.35 });
  P.seam(line([[-3.4, 8.2], [3.4, 8.2]]), { w: 0.25, clip: nose, a: 0.3 });
  P.rel(nose, 0.75, 1.6, 0.4);
  P.nozzle(oval(0, -12.1, 1.7, 0.9), or, { c: C.gunD });
});

def('intercepteur', 26, 28, (P) => {
  const mg = GLOW.magenta, red = GLOW.red;
  const wing = sym([[0, -6.4], [8, -7.4, 0.4], [8, 4, 0.4], [3, 6.6, 0.4], [0, 7.6]]);
  P.plate(wing, C.gunD, { m: 'gun', h: 0.42, bev: 0.8, ao: 0, hi: 0.4 });
  P.sym(() => {
    P.eline(line([[2.6, 5.6], [7.4, 2.6]]), mg, 0.35);
    const hull = poly([[5.0, -13.6, 0.8], [8.8, -13.6, 0.8], [10.6, -6, 1], [10.4, 6, 1], [9.0, 12.2, 0.6], [7.0, 13.8, 0.4], [5.4, 11.6, 0.6], [4.8, 0, 1]]);
    P.plate(hull, C.gunL, { m: 'gun', h: 0.66, bev: 1.6, edge: 0.3, gloss: 0.12 });
    P.plate(poly([[5.4, -2.4, 0.4], [10.1, -2.8, 0.6], [9.8, 7.4, 0.6], [5.9, 8.4, 0.4]]), C.gun, { m: 'gun', h: 0.72, bev: 0.6 });
    P.seam(line([[5.6, 2.8], [10.1, 2.6]]), { w: 0.22 });
    P.hazard(poly([[5.6, 9.2, 0.2], [9.6, 8.6, 0.2], [9.1, 10.6, 0.2], [5.9, 11.0, 0.2]]), { sw: 0.6, h: 0.6, ao: 0.2 });
    P.eline(line([[10.0, -9.4], [10.3, -4.0]]), mg, 0.42);
    P.vent(5.8, -10.4, 2.6, 3.4, 3, { glow: shade(mg, 0.6) });
    P.nozzle(oval(6.9, -13.1, 1.9, 1.0), mg, { c: C.gunD });
    P.lamp(7.0, 12.2, 0.48, red);
  });
  const pod = sym([[0, -9.4], [2.2, -8.4, 0.8], [2.9, 0, 1], [2.0, 6, 0.8], [0, 8.6]]);
  P.plate(pod, C.gun, { m: 'gun', h: 0.72, bev: 1.4 });
  bands(P, pod, [-5.6, -2.4]);
  P.recess(sym([[0, 1.4], [1.5, 2.2, 0.4], [1.2, 5.6, 0.4], [0, 6.6]]), C.ink, { h: 0.45 });
  P.glow(sym([[0, 2.2], [0.8, 2.8, 0.3], [0.6, 5.0, 0.3], [0, 5.7]]), red, { core: 0.7, h: 0.5 });
});

def('tourelle', 30, 30, (P) => {
  const red = GLOW.red;
  const oct = [];
  for (let i = 0; i < 8; i++) { const a = rad(22.5 + 45 * i); oct.push([Math.cos(a) * 14.6, Math.sin(a) * 14.6]); }
  P.plate(poly(oct, 1.2), C.gun, { m: 'gun', h: 0.5, bev: 1.8, edge: 0.22, hi: 0.45 });
  P.radial(4, () => {
    const pad = poly([[-4.2, -13.0, 0.3], [4.2, -13.0, 0.3], [3.0, -10.8, 0.3], [-3.0, -10.8, 0.3]]);
    P.hazard(pad, { sw: 0.8, h: 0.56, ang: rad(-45) });
  }, rad(45));
  P.radial(4, () => { P.vent(-2.6, -13.2, 5.2, 1.8, 4, { dir: 'v' }); P.lamp(0, -10.4, 0.55, red); });
  P.plate(circ(0, 0, 10.2), C.gunL, { m: 'gun', h: 0.62, bev: 1.4 });
  P.recess(ring(0, 0, 8.0, 8.9), C.ink, { h: 0.45 });
  P.plate(circ(0, 0, 7.9), C.gunD, { m: 'gun', h: 0.66, bev: 1.0 });
  const bolts = [];
  for (let i = 0; i < 10; i++) { const a = (i / 10) * TAU; bolts.push([Math.cos(a) * 6.7, Math.sin(a) * 6.7]); }
  P.rivets(bolts, 0.32);
  P.recess(circ(0, 0, 4.0), C.ink, { h: 0.4, lo: 0.7 });
  P.glow(ring(0, 0, 4.4, 4.9), red, { core: 0.4, h: 0.55 });
});

def('tourelle_canon', 10, 22, (P) => {
  const red = GLOW.red, py = -7.7;
  P.plate(rrect(-1.45, -4.6, 2.9, 14.4, 0.6), C.steelD, { m: 'steel', h: 0.6, bev: 0.9 });
  for (const y of [-0.6, 1.4, 3.4]) P.plate(rrect(-1.75, y, 3.5, 1.0, 0.3), C.gun, { m: 'gun', h: 0.64, bev: 0.3, ao: 0.3 });
  P.plate(rrect(-2.15, 7.4, 4.3, 3.3, 0.6), C.gun, { m: 'gun', h: 0.66, bev: 0.5 });
  for (const y of [8.2, 9.3]) { P.recess(rrect(-2.15, y, 1.0, 0.5, 0.2), C.ink, { h: 0.4 }); P.recess(rrect(1.15, y, 1.0, 0.5, 0.2), C.ink, { h: 0.4 }); }
  P.recess(oval(0, 10.6, 1.1, 0.5), C.ink, { h: 0.4 });
  P.glow(oval(0, 10.65, 0.8, 0.32), red, { core: 0.8, h: 0.4 });
  const hs = sym([[0, -10.8], [3.2, -10.4, 1.2], [4.6, -7.7, 1.6], [4.2, -4.6, 1.2], [2.4, -2.6, 0.8], [0, -2.4]]);
  P.plate(hs, C.gunL, { m: 'gun', h: 0.74, bev: 1.4, edge: 0.35 });
  P.sym(() => P.hazard(poly([[3.0, -6.2, 0.2], [4.3, -6.0, 0.3], [3.7, -4.0, 0.3], [2.4, -3.6, 0.2]]), { sw: 0.5, h: 0.75, ao: 0.2 }));
  P.plate(circ(0, py, 2.3), C.gunD, { m: 'gun', h: 0.82, bev: 0.7 });
  eye(P, 0, py, 1.0, red, { socket: false, blades: 0, h: 0.85 });
});

def('porteur', 70, 84, (P) => {
  const or = GLOW.orange, red = GLOW.red;
  const hullPts = [[0, -41], [10, -41, 1.5], [20, -37.5, 2], [25, -29, 2], [27, -16, 2], [27.6, 8, 2], [26.4, 26, 2], [22.6, 37, 2], [17, 41.4, 1.5], [10.6, 41.4, 1], [9.8, 38.4, 0.5], [0, 38.4]];
  P.plate(sym(hullPts), C.gunD, { m: 'gun', h: 0.42, bev: 3.0, edge: 0.18, hi: 0.4 });
  // hangar bay
  const bay = sym([[0, 3.2], [8.6, 3.6, 1.2], [9.6, 7, 0.8], [9.6, 38.6], [0, 38.6]]);
  P.recess(bay, [34, 37, 44], { h: 0.2, lo: 0.75, rw: 1.2 });
  for (let y = 9; y < 38; y += 4.2) P.seam(line([[-8.6, y], [8.6, y]]), { w: 0.25, a: 0.45, hi: 0.08 });
  for (let y = 10.6; y < 37; y += 4.2) P.plate(rrect(-0.35, y, 0.7, 1.9, 0.2), C.hazard, { m: 'flat', h: 0.25, bev: 0.2, ao: 0.2, hi: 0.2, lo: 0.2 });
  P.sym(() => { for (let y = 10.8; y < 37; y += 4.2) P.lamp(8.0, y, 0.42, or, { socket: false }); });
  const back = sym([[0, 3.4], [8.5, 3.8, 1], [9.0, 5.4, 0.4], [0, 5.4]]);
  P.glow(back, or, { core: 0.5, h: 0.3 });
  P.vent(-6.4, 6.0, 12.8, 2.0, 8, { dir: 'v', glow: shade(or, 0.5) });
  P.inner(bay, 'rgba(0,0,0,0.55)', 2.4);
  // flanks (the two prongs around the bay)
  P.sym(() => {
    const fl = poly([[10.2, -8, 0.8], [24.8, -10, 1.2], [26.4, 8, 1.4], [25.2, 26, 1.4], [21.6, 35.8, 1.4], [16.6, 39.6, 1.2], [10.6, 39.6, 0.8], [10.2, 6, 0.6]]);
    P.plate(fl, C.gun, { m: 'gun', h: 0.62, bev: 1.8, edge: 0.32, gloss: 0.1 });
    P.plate(poly([[12.0, -6.4, 0.6], [23.4, -8.0, 0.8], [24.4, 6.0, 0.8], [12.2, 6.6, 0.6]]), C.gunL, { m: 'gun', h: 0.68, bev: 0.8 });
    P.plate(poly([[12.2, 9.0, 0.6], [24.4, 8.6, 0.8], [23.4, 24.6, 0.8], [12.4, 25.4, 0.6]]), C.gunL, { m: 'gun', h: 0.68, bev: 0.8 });
    P.seam(line([[12.4, 16.8], [24.0, 16.4]]), { w: 0.25 });
    P.vent(14.0, -4.4, 3.0, 8.6, 5, { glow: shade(or, 0.6) });
    P.vent(18.8, 11.0, 3.0, 4.4, 3);
    P.rivets([[13.2, -5.2], [22.4, -6.6], [13.4, 5.2], [23.0, 4.8], [13.4, 10.2], [23.2, 9.8], [13.6, 24.0], [22.2, 23.4]], 0.3);
    P.hazard(poly([[11.4, 35.0, 0.3], [20.4, 34.4, 0.4], [16.4, 38.6, 0.4], [11.4, 38.6, 0.3]]), { sw: 1.0, h: 0.7 });
    P.lamp(21.4, 30.0, 0.7, red);
    P.lamp(25.0, 17.0, 0.5, red, { socket: false });
    // turret dome
    P.plate(circ(18.4, -17.0, 3.6), C.gunL, { m: 'gun', h: 0.72, bev: 1.4, gloss: 0.15 });
    P.plate(rrect(17.6, -12.4, 1.6, 5.0, 0.4), C.steelD, { m: 'steel', h: 0.75, bev: 0.3 });
    eye(P, 18.4, -17.0, 1.1, red, { socket: false, blades: 0 });
  });
  // engine section
  const eng = sym([[0, -41], [10, -41, 1.5], [20, -37.5, 2], [23.2, -31, 1.4], [16, -27.6, 1], [0, -27.2]]);
  P.plate(eng, C.gunL, { m: 'gun', h: 0.6, bev: 1.4 });
  P.sym(() => {
    P.nozzle(oval(5.2, -40.0, 3.0, 1.5), or, { c: C.gunD });
    P.nozzle(oval(13.4, -39.0, 3.0, 1.5), or, { c: C.gunD });
    P.vent(16.8, -35.2, 4.6, 2.4, 4, { dir: 'v' });
  });
  bands(P, eng, [-34.4]);
  // bridge superstructure
  const br = sym([[0, -25.4], [6.4, -24.6, 1.2], [7.6, -13, 1.2], [5.6, -2.8, 1.2], [0, -2]]);
  P.plate(br, C.gunL, { m: 'gun', h: 0.74, bev: 1.6, gloss: 0.12 });
  const br2 = sym([[0, -21.4], [4.0, -20.6, 1], [4.6, -12.4, 1], [3.4, -6.0, 0.8], [0, -5.4]]);
  P.plate(br2, C.gun, { m: 'gun', h: 0.84, bev: 1.0 });
  P.recess(sym([[0, -5.0], [4.4, -5.6, 0.3], [4.0, -4.2, 0.3], [0, -3.4]]), C.ink, { h: 0.6 });
  P.glow(sym([[0, -4.6], [3.9, -5.1, 0.2], [3.7, -4.5, 0.2], [0, -3.9]]), or, { core: 0.5, h: 0.6 });
  P.eline(line([[-2.6, -16.8], [2.6, -16.8]]), red, 0.32);
  P.sym(() => { P.plate(rrect(1.0, -27.6, 0.6, 6.2, 0.2), C.steel, { m: 'steel', h: 0.9, bev: 0.2 }); P.lamp(1.3, -27.6, 0.36, red, { socket: false }); });
});

def('mineur', 40, 40, (P) => {
  const or = GLOW.orange, red = GLOW.red;
  const hull = sym([[0, -19.2], [9, -18.4, 1.6], [16.4, -11, 1.6], [18.4, 0, 1.6], [15.6, 12, 1.6], [8.4, 18.4, 1.6], [0, 19.2]]);
  P.plate(hull, C.gun, { m: 'gun', h: 0.5, bev: 2.4, edge: 0.22, hi: 0.45 });
  P.sym(() => {
    const rack = poly([[9.6, -11.6, 1.2], [15.0, -9.2, 1.2], [16.4, 0, 1.2], [14.2, 10.6, 1.2], [9.6, 12.6, 1.2]]);
    P.recess(rack, [36, 39, 46], { h: 0.3, lo: 0.7 });
    for (const [x, y] of [[12.6, -6.4], [13.6, 0.4], [12.4, 7.2]]) P.at(x, y, 0.3, () => mineBody(P, 0.38), 1);
    P.plate(rrect(16.6, -4.0, 1.6, 8.0, 0.5), C.gunL, { m: 'gun', h: 0.6, bev: 0.5 });
    P.lamp(17.4, 6.6, 0.5, red, { socket: false });
    P.nozzle(oval(6.0, -18.0, 2.3, 1.1), or, { c: C.gunD });
  });
  const core = sym([[0, -17.6], [5.4, -17, 1.4], [8.4, -8, 1.4], [8.6, 6, 1.4], [5.2, 15.4, 1.4], [0, 16.4]]);
  P.plate(core, C.gunL, { m: 'gun', h: 0.68, bev: 1.8, gloss: 0.12 });
  // rear dispenser chute
  P.hazard(sym([[0, -17.4], [3.8, -17.0, 0.5], [4.2, -12.6, 0.5], [0, -12.2]]), { sw: 0.9, h: 0.72 });
  P.recess(sym([[0, -16.6], [2.4, -16.4, 0.5], [2.6, -13.4, 0.5], [0, -13.2]]), C.ink, { h: 0.45 });
  P.glow(oval(0, -15.0, 1.4, 0.8), red, { core: 0.6, h: 0.5 });
  P.plate(sym([[0, -9.6], [4.4, -9, 1], [5.2, 5, 1], [3.2, 10, 1], [0, 10.6]]), C.gun, { m: 'gun', h: 0.76, bev: 1.0 });
  bands(P, core, [-4.6, 1.4], { a: 0.4 });
  P.vent(-2.6, -7.8, 5.2, 2.6, 4, { dir: 'v', glow: shade(or, 0.6) });
  eye(P, 0, 11.6, 2.2, or, { h: 0.85 });
  P.sym(() => P.lamp(3.4, 14.4, 0.42, red, { socket: false }));
});

// the mine itself, reused (scaled) on the minelayer's racks
function mineBody(P, s = 1, core = true) {
  const red = GLOW.red;
  P.save(); P.scale(s);
  P.radial(8, (i) => {
    const sp = poly([[-1.0, -3.6], [1.0, -3.6], [0.18, -6.7, 0.1], [-0.18, -6.7, 0.1]]);
    P.plate(sp, i % 2 ? C.steelD : C.steel, { m: 'steel', h: 0.5, bev: 0.5, ao: 0, hi: 0.5 });
  }, rad(22.5));
  P.plate(circ(0, 0, 4.4), C.gun, { m: 'gun', h: 0.75, bev: 2.2, edge: 0.3, gloss: 0.2 });
  P.radial(4, () => P.plate(rrect(-0.7, -4.1, 1.4, 1.5, 0.3), C.hazard, { m: 'gun', h: 0.78, bev: 0.3, ao: 0.25 }), rad(45));
  P.recess(circ(0, 0, 2.2), C.ink, { h: 0.55, lo: 0.7 });
  if (core) eye(P, 0, 0, 1.55, red, { socket: false, blades: 0, h: 0.85 });
  P.restore();
}
def('mine', 14, 14, (P) => mineBody(P, 1));

def('serpent_tete', 26, 30, (P) => {
  const red = GLOW.red, or = GLOW.orange;
  // neck collar (joins the body segment above)
  P.plate(sym([[0, -15], [5.4, -14.6, 0.8], [6.2, -10.4, 0.8], [0, -9.6]]), C.gunD, { m: 'gun', h: 0.45, bev: 0.8, ao: 0 });
  bands(P, sym([[0, -15], [6.2, -15], [6.2, -9.6], [0, -9.6]]), [-13.2, -11.6], { a: 0.5 });
  // mandibles
  P.sym(() => {
    const md = new Shape().M(4.6, 4.0).C(10.6, 6.6, 9.6, 12.8, 3.4, 14.9).L(2.6, 13.8).C(6.0, 11.8, 6.2, 8.6, 3.0, 7.2).Z();
    P.plate(md, C.steel, { m: 'steel', h: 0.6, bev: 0.7, hi: 0.6 });
    P.eline(new Shape().M(3.8, 7.8).C(6.4, 9.4, 6.0, 12.0, 3.2, 13.8), or, 0.32);
  });
  const head = sym([[0, -11.6], [7.0, -10.8, 2], [11.2, -5, 2], [11.6, 2.4, 2], [9.4, 7.8, 1.5], [5.2, 10.4, 1], [0, 10.8]]);
  P.plate(head, C.gun, { m: 'gun', h: 0.62, bev: 2.6, edge: 0.25, hi: 0.45 });
  // overlapping carapace plates, rear to front
  const sc1 = sym([[0, -11.0], [6.6, -10.2, 1.6], [10.4, -5.6, 1.4], [6.4, -3.4, 1], [0, -2.8]]);
  P.plate(sc1, C.gunL, { m: 'gun', h: 0.7, bev: 0.8 });
  const sc2 = sym([[0, -3.8], [6.8, -4.4, 1.2], [10.8, -0.8, 1.4], [9.4, 4.6, 1.4], [5.4, 6.6, 1], [0, 6.2]]);
  P.plate(sc2, C.gunL, { m: 'gun', h: 0.74, bev: 1.0, gloss: 0.12 });
  // glowing maw between the mandibles
  P.recess(sym([[0, 5.4], [3.6, 6.2, 1], [3.0, 9.6, 1], [0, 10.8]]), C.ink, { h: 0.4, lo: 0.8 });
  P.glow(sym([[0, 6.6], [2.4, 7.2, 0.8], [1.9, 9.2, 0.8], [0, 10.0]]), or, { core: 0.5, h: 0.42 });
  hotspots(P, 0, 8.2, 1.8, 2);
  // sensor cluster: three small red lenses per side
  P.sym(() => {
    P.recess(poly([[4.2, -1.4, 0.8], [9.6, -2.6, 0.8], [9.8, 1.6, 0.8], [5.0, 2.4, 0.8]]), C.ink, { h: 0.5 });
    for (const [x, y, r] of [[5.8, 0.4, 0.75], [7.6, -0.4, 0.6], [8.9, 0.8, 0.45]]) eye(P, x, y, r, red, { socket: false, blades: 0, h: 0.8 });
    P.rivets([[8.8, -6.4], [4.6, -7.8]], 0.3);
  });
  const ridge = sym([[0, -10.6], [1.2, -10, 0.4], [1.4, 3.4, 0.4], [0, 4.6]]);
  P.plate(ridge, C.gunD, { m: 'gun', h: 0.82, bev: 0.5 });
  P.eline(line([[0, -8.6], [0, 2.0]]), or, 0.36);
  P.sym(() => P.hazard(poly([[1.6, -10.4, 0.2], [4.6, -10.0, 0.2], [4.0, -8.6, 0.2], [1.6, -8.9, 0.2]]), { sw: 0.5, h: 0.74, ao: 0.2 }));
});

def('serpent_corps', 22, 22, (P) => {
  const or = GLOW.orange, red = GLOW.red;
  P.plate(rrect(-4.6, -11.2, 9.2, 22.4, 1.6), C.gunD, { m: 'gun', h: 0.45, bev: 0.8, ao: 0 });
  bands(P, rrect(-4.6, -11.2, 9.2, 22.4, 1.6), [-9.6, 9.6]);
  P.sym(() => {
    const fl = poly([[6.4, -5.6, 0.6], [10.6, -3.2, 0.6], [10.6, 3.2, 0.6], [6.4, 5.6, 0.6]]);
    P.plate(fl, C.gun, { m: 'gun', h: 0.5, bev: 0.7, ao: 0 });
    P.hazard(poly([[9.2, -2.6, 0.2], [10.6, -2.0, 0.2], [10.6, 2.0, 0.2], [9.2, 2.6, 0.2]]), { sw: 0.55, h: 0.55, ao: 0.2 });
  });
  P.plate(circ(0, 0, 8.8), C.gun, { m: 'gun', h: 0.62, bev: 2.6, edge: 0.25, hi: 0.45 });
  P.recess(ring(0, 0, 6.6, 7.6), C.ink, { h: 0.45 });
  P.glow(ring(0, 0, 6.85, 7.35), or, { core: 0.45, h: 0.5 });
  P.plate(circ(0, 0, 6.5), C.gunL, { m: 'gun', h: 0.74, bev: 1.6, gloss: 0.15 });
  const dp = sym([[0, -5.6], [2.6, -5, 0.8], [3.4, 0, 0.8], [2.6, 5, 0.8], [0, 5.6]]);
  P.plate(dp, C.gun, { m: 'gun', h: 0.8, bev: 0.8 });
  bands(P, dp, [-1.8, 1.8], { a: 0.4 });
  P.lamp(0, 0, 0.5, red, { socket: false });
  P.radial(4, () => P.rivets([[0, -7.15]], 0.3), rad(45));
});

def('serpent_queue', 18, 22, (P) => {
  const or = GLOW.orange, red = GLOW.red;
  P.sym(() => {
    const fin = poly([[2.0, -5.6, 0.3], [6.6, -10.4, 0.3], [7.4, -9.0, 0.3], [3.8, -1.8, 0.3]]);
    P.plate(fin, C.gun, { m: 'gun', h: 0.45, bev: 0.5, ao: 0, hi: 0.45 });
    P.eline(line([[3.2, -4.4], [6.4, -9.0]]), or, 0.3);
  });
  const t = sym([[0, -10.8], [2.4, -8.4, 0.6], [5.6, -1.2, 1], [7.4, 5.6, 1.4], [6.4, 9.6, 1], [3.2, 10.8, 0.8], [0, 10.8]]);
  P.plate(t, C.gun, { m: 'gun', h: 0.62, bev: 2.0, edge: 0.25, hi: 0.45 });
  const sc = sym([[0, -2.0], [4.6, -0.8, 1], [6.4, 5.6, 1.2], [5.2, 9.0, 1], [0, 9.8]]);
  P.plate(sc, C.gunL, { m: 'gun', h: 0.72, bev: 1.0, gloss: 0.12 });
  bands(P, sc, [3.0, 6.4], { a: 0.45 });
  const sc2 = sym([[0, -9.0], [1.9, -7.0, 0.5], [3.6, -2.6, 0.6], [0, -1.6]]);
  P.plate(sc2, C.gunL, { m: 'gun', h: 0.7, bev: 0.6 });
  P.lamp(0, -9.4, 0.62, red, { halo: 0 });
  P.eline(line([[0, -6.4], [0, -3.4]]), or, 0.32);
  P.sym(() => P.rivets([[4.6, 7.4]], 0.3));
});

def('fregate', 64, 80, (P) => {
  const mg = GLOW.magenta, or = GLOW.orange, red = GLOW.red;
  P.sym(() => {
    const arm = poly([[14.0, -10.4, 0.6], [24.6, -8.8, 0.6], [24.6, -1.4, 0.6], [14.0, 1.6, 0.6]]);
    P.plate(arm, C.gunD, { m: 'gun', h: 0.45, bev: 0.8, ao: 0 });
    P.seam(line([[15, -4.6], [24, -5.0]]), { w: 0.3 });
    const py = poly([[23.4, -15.6, 2.2], [30.4, -15.6, 2.2], [31.2, 8.6, 2.2], [27.0, 12.6, 1.6], [22.8, 8.6, 2.2]]);
    P.plate(py, C.gun, { m: 'gun', h: 0.62, bev: 2.0, edge: 0.3, hi: 0.45 });
    P.plate(poly([[24.2, -2.0, 1], [30.4, -2.0, 1], [30.2, 7.8, 1.4], [27.0, 10.8, 1], [23.8, 7.8, 1.4]]), C.gunL, { m: 'gun', h: 0.7, bev: 0.8 });
    P.hazard(rrect(24.4, -14.2, 5.6, 1.6, 0.3), { sw: 0.8, h: 0.7 });
    // shield emitter
    P.recess(circ(27.0, -7.8, 3.4), C.ink, { h: 0.45, lo: 0.7 });
    eye(P, 27.0, -7.8, 2.6, mg, { socket: false, blades: 8, h: 0.9 });
    P.glow(ring(27.0, -7.8, 3.0, 3.4), mg, { core: 0.4, h: 0.6 });
    P.lamp(27.0, 9.4, 0.5, red, { socket: false });
    P.rivets([[24.6, 4.0], [29.4, 4.0]], 0.3);
  });
  const hull = sym([[0, -40], [8, -39.4, 1.5], [14, -34, 2], [16.2, -20, 2], [16.4, 14, 2], [13, 28, 2], [7.4, 36, 1.5], [2.4, 39.6, 0.8], [0, 40]]);
  P.plate(hull, C.gun, { m: 'gun', h: 0.55, bev: 3.0, edge: 0.22, hi: 0.45 });
  P.sym(() => {
    const p1 = poly([[8.6, -28.0, 1], [14.8, -26.0, 1], [15.4, -6.0, 1], [9.4, -6.0, 1]]);
    P.plate(p1, C.gunL, { m: 'gun', h: 0.64, bev: 0.9 });
    const p2 = poly([[9.4, -3.6, 1], [15.4, -3.6, 1], [15.2, 13.6, 1], [12.2, 25.4, 1], [8.6, 24.0, 1]]);
    P.plate(p2, C.gunL, { m: 'gun', h: 0.64, bev: 0.9 });
    P.seam(line([[9.2, 6.4], [15.2, 6.2]]), { w: 0.28 });
    P.seam(line([[9.0, -17.0], [15.2, -16.6]]), { w: 0.28 });
    P.vent(10.6, -14.6, 3.6, 6.4, 4, { glow: shade(or, 0.6) });
    P.vent(10.6, 9.2, 3.2, 4.6, 3);
    P.rivets([[9.6, -26.6], [14.0, -24.8], [10.4, -2.6], [14.4, -2.6], [10.0, 22.6], [12.0, 23.2]], 0.32);
    P.hazard(poly([[3.6, 31.8, 0.3], [9.8, 29.0, 0.3], [7.8, 33.6, 0.3], [3.2, 35.4, 0.3]]), { sw: 0.9, h: 0.7 });
    P.lamp(5.6, 36.0, 0.55, red);
  });
  const spine = sym([[0, -36], [5.4, -35, 1.4], [6.6, -20, 1.4], [6.8, 22, 1.4], [3.4, 34, 1.2], [0, 36.6]]);
  P.plate(spine, C.gunL, { m: 'gun', h: 0.7, bev: 1.6, gloss: 0.12 });
  bands(P, spine, [-28, 0, 14], { a: 0.45 });
  // turrets along the spine
  for (const y of [5.6, 20.4]) {
    P.plate(circ(0, y, 3.6), C.gun, { m: 'gun', h: 0.78, bev: 1.4, gloss: 0.15 });
    P.plate(rrect(-1.6, y, 1.0, 5.8, 0.3), C.steelD, { m: 'steel', h: 0.82, bev: 0.3 });
    P.plate(rrect(0.6, y, 1.0, 5.8, 0.3), C.steelD, { m: 'steel', h: 0.82, bev: 0.3 });
    eye(P, 0, y - 0.8, 1.0, red, { socket: false, blades: 0 });
  }
  // bridge
  const br = sym([[0, -27.4], [4.6, -26.6, 1.2], [5.4, -15, 1.2], [4.0, -8.4, 1], [0, -7.8]]);
  P.plate(br, C.gun, { m: 'gun', h: 0.82, bev: 1.2 });
  P.recess(sym([[0, -9.6], [3.8, -10.0, 0.3], [3.6, -8.8, 0.3], [0, -8.4]]), C.ink, { h: 0.6 });
  P.glow(sym([[0, -9.3], [3.4, -9.6, 0.2], [3.2, -9.1, 0.2], [0, -8.8]]), or, { core: 0.5, h: 0.62 });
  P.plate(sym([[0, -24.6], [2.6, -24, 0.8], [3.0, -16, 0.8], [0, -15.4]]), C.gunL, { m: 'gun', h: 0.9, bev: 0.6 });
  P.lamp(0, -20.0, 0.45, red, { socket: false });
  // engines
  P.plate(sym([[0, -40], [8, -39.4, 1.5], [12.6, -35.4, 1.4], [10.4, -32.6, 1], [0, -32.2]]), C.gunD, { m: 'gun', h: 0.6, bev: 1.0 });
  P.nozzle(oval(0, -38.6, 2.8, 1.3), or, { c: C.gunD });
  P.sym(() => P.nozzle(oval(7.6, -37.4, 2.6, 1.3), or, { c: C.gunD }));
});

def('sentinelle', 44, 44, (P) => {
  const mg = GLOW.magenta, red = GLOW.red;
  P.radial(4, () => {
    const vane = poly([[-2.6, -11, 0.6], [2.6, -11, 0.6], [3.4, -17.6, 0.8], [1.6, -21.4, 0.6], [-1.6, -21.4, 0.6], [-3.4, -17.6, 0.8]]);
    P.plate(vane, C.gun, { m: 'gun', h: 0.5, bev: 1.0, ao: 0, hi: 0.45 });
    P.plate(rrect(-1.6, -19.0, 3.2, 3.0, 0.6), C.gunL, { m: 'gun', h: 0.58, bev: 0.5 });
    for (const y of [-15.2, -13.6, -12.0]) P.seam(line([[-2.6, y], [2.6, y]]), { w: 0.25, a: 0.5 });
    P.lamp(0, -17.5, 0.75, mg, { h: 0.65 });
    P.hazard(rrect(-1.4, -21.0, 2.8, 1.0, 0.3), { sw: 0.5, h: 0.55, ao: 0.2 });
  }, rad(45));
  P.plate(circ(0, 0, 14.6), C.gun, { m: 'gun', h: 0.58, bev: 2.6, edge: 0.25, hi: 0.45 });
  for (let i = 0; i < 12; i++) {
    const a0 = (i / 12) * TAU + 0.05, a1 = ((i + 1) / 12) * TAU - 0.05;
    P.plate(arcBand(0, 0, 10.6, 14.0, a0, a1, 0.4), i % 3 === 0 ? C.gunD : C.gunL, { m: 'gun', h: 0.66, bev: 0.8, ao: 0.3 });
  }
  P.radial(4, () => P.vent(-2.2, -13.6, 4.4, 2.4, 3, { dir: 'v', glow: shade(mg, 0.55) }));
  P.recess(circ(0, 0, 10.6), C.ink, { h: 0.45, lo: 0.75 });
  P.glow(ring(0, 0, 9.6, 10.2), mg, { core: 0.45, h: 0.5 });
  P.plate(ring(0, 0, 8.8, 9.6), C.steelD, { m: 'steel', h: 0.7, bev: 0.4, ao: 0.3 });
  eye(P, 0, 0, 7.6, mg, { socket: false, blades: 8, h: 0.95, core: 0.45 });
  P.glow(ring(0, 0, 4.6, 5.0), [255, 120, 220], { core: 0.3, a: false });
});

def('essaim', 10, 10, (P) => {
  const teal = GLOW.teal, vi = GLOW.violet;
  const { A, E } = P;
  P.sym(() => {
    for (const [ang, len, wd, y] of [[-0.62, 3.1, 1.15, -0.5], [-0.12, 2.6, 0.95, 0.5]]) {
      P.at(0.9, y, ang, () => {
        const wg = oval(len * 0.95, 0, len, wd);
        const g = A.createLinearGradient(0, 0, len * 2, 0);
        g.addColorStop(0, 'rgba(120,230,240,0.6)'); g.addColorStop(0.5, 'rgba(170,140,255,0.42)'); g.addColorStop(1, 'rgba(255,160,230,0.3)');
        A.fillStyle = g; A.fill(wg.p);
        A.strokeStyle = 'rgba(220,255,255,0.65)'; A.lineWidth = 0.16; A.stroke(wg.p);
        A.beginPath(); A.moveTo(0.1, 0); A.lineTo(len * 1.8, 0); A.stroke();
        E.fillStyle = css(teal, 0.16); E.fill(wg.p);
        P.rel(wg, 0.35, 0.3, 0.3);
      });
    }
  });
  const ab = oval(0, -2.2, 1.6, 2.5);
  P.plate(ab, [40, 30, 62], { m: 'chitin', h: 0.7, bev: 1.0, hi: 0.6 });
  P.glow(oval(0, -2.8, 0.6, 1.0), teal, { core: 0.6 });
  P.plate(circ(0, 0.8, 1.25), [52, 38, 80], { m: 'chitin', h: 0.75, bev: 0.7, hi: 0.6 });
  P.plate(oval(0, 2.8, 1.05, 0.95), [36, 28, 56], { m: 'chitin', h: 0.7, bev: 0.5, hi: 0.5 });
  P.sym(() => {
    P.glow(circ(0.55, 3.25, 0.3), vi, { core: 0.7 });
    A.save(); A.strokeStyle = 'rgba(150,130,200,0.8)'; A.lineWidth = 0.18; A.lineCap = 'round';
    A.beginPath(); A.moveTo(0.5, 3.7); A.quadraticCurveTo(1.3, 4.4, 0.9, 4.85); A.stroke(); A.restore();
  });
});
// ===== asteroids: per-pixel height field (dome, craters, noise), lightly baked light, crystal veins

const ROCK_A = [126, 118, 111], ROCK_B = [80, 80, 90], ROCK_C = [156, 147, 134];
const CRYS_A = [40, 226, 255], CRYS_B = [150, 90, 255];
const L3 = (() => { const v = [-0.42, -0.72, 0.55]; const l = Math.hypot(...v); return v.map((x) => x / l); })();

// shades one pixel of rock from its normal and material terms; writes into g at index o (no allocation)
function rockPixel(g, o, alpha, H, nx, ny, nz, tone, cav, vein, crysMix, x, y, N) {
  const diff = Math.max(0, nx * L3[0] + ny * L3[1] + nz * L3[2]);
  const sh = (0.58 + 0.62 * diff) * (1 - cav * 0.42) + N.n2(x * 2.3, y * 2.3) * 0.06;
  const hi = clamp((H - 0.62) * 1.2) * 0.4;
  let r = ROCK_B[0] + (ROCK_A[0] - ROCK_B[0]) * tone, gg = ROCK_B[1] + (ROCK_A[1] - ROCK_B[1]) * tone, b = ROCK_B[2] + (ROCK_A[2] - ROCK_B[2]) * tone;
  r = (r + (ROCK_C[0] - r) * hi) * sh; gg = (gg + (ROCK_C[1] - gg) * hi) * sh; b = (b + (ROCK_C[2] - b) * hi) * sh;
  if (vein > 0) {
    const cr = CRYS_A[0] + (CRYS_B[0] - CRYS_A[0]) * crysMix, cg = CRYS_A[1] + (CRYS_B[1] - CRYS_A[1]) * crysMix, cb = CRYS_A[2] + (CRYS_B[2] - CRYS_A[2]) * crysMix;
    const t = vein * 1.2 > 1 ? 1 : vein * 1.2, wv = 255 * Math.max(0, vein - 0.7);
    r += (120 + cr * 0.5 - r) * t; gg += (120 + cg * 0.5 - gg) * t; b += (120 + cb * 0.5 - b) * t;
    g.e[o] = cr * vein + wv; g.e[o + 1] = cg * vein + wv; g.e[o + 2] = cb * vein + wv; g.e[o + 3] = 255;
  }
  g.a[o] = r; g.a[o + 1] = gg; g.a[o + 2] = b; g.a[o + 3] = alpha * 255;
  g.r[o] = g.r[o + 1] = g.r[o + 2] = (H < 0 ? 0 : H > 1 ? 1 : H) * 255; g.r[o + 3] = alpha * 255;
}

function rockField(P, w, h, o) {
  const rng = P.rng, N = P.noise;
  const ax = (w / 2) * 0.97, ay = (h / 2) * 0.97;
  const harm = [];
  for (let k = 2; k <= 7; k++) harm.push([k, ((rng() * 0.6 + 0.4) * (rng() < 0.5 ? -1 : 1) * (o.irr ?? 0.16)) / Math.pow(k, 0.9), rng() * TAU]);
  const cuts = [];
  for (let i = 0; i < (o.cuts ?? 3); i++) cuts.push([rng() * TAU, lerp(0.8, 0.92, rng())]);
  const raw = (th) => {
    let r = 1; for (const [k, a, ph] of harm) r += a * Math.cos(k * th + ph);
    r += N.fbm(Math.cos(th) * 1.7 + 7, Math.sin(th) * 1.7 + 3, 3) * 0.1;
    for (const [phi, c] of cuts) { const cc = Math.cos(th - phi); if (cc > 0.05) r = Math.min(r, (c * 1.08) / cc); }
    return r;
  };
  const LUT = new Float32Array(513);
  let mx = 0; for (let i = 0; i <= 512; i++) { LUT[i] = raw((i / 512) * TAU - Math.PI); mx = Math.max(mx, LUT[i]); }
  for (let i = 0; i <= 512; i++) LUT[i] /= mx;
  const radius = (th) => { const f = ((th + Math.PI) / TAU) * 512, i = Math.floor(f) & 511; return lerp(LUT[i], LUT[i + 1], f - Math.floor(f)); };
  const crs = [];
  for (let i = 0; i < (o.craters ?? 4); i++) {
    const a = rng() * TAU, d = Math.sqrt(rng()) * 0.62;
    const r = (i === 0 ? lerp(0.24, 0.32, rng()) : lerp(0.08, 0.2, rng())) * Math.min(ax, ay);
    crs.push({ x: Math.cos(a) * d * ax, y: Math.sin(a) * d * ay, r, d: lerp(0.12, 0.2, rng()), s: rng() * 100 });
  }
  const R0 = Math.min(ax, ay), S = R0 * 0.9;
  const veins = o.veins || 0;
  P.rasterArrays([-w / 2, -h / 2, w / 2, h / 2], (g) => {
    const W = g.W, H = g.H, px = g.px;
    const x0 = g.wx(0), y0 = g.wy(0);
    // height, tone and cavity on a half-resolution grid, sampled bilinearly below
    const gs = px * 2, GW = (W >> 1) + 4, GH = (H >> 1) + 4, gx0 = x0 - gs, gy0 = y0 - gs;
    const hh = new Float32Array(GW * GH), tone = new Float32Array(GW * GH), cav = new Float32Array(GW * GH);
    for (let j = 0; j < GH; j++) {
      const y = gy0 + j * gs;
      for (let i = 0; i < GW; i++) {
        const x = gx0 + i * gs, k = j * GW + i;
        const nx = x / ax, ny = y / ay, d = Math.sqrt(nx * nx + ny * ny);
        const r = radius(Math.atan2(ny, nx));
        const t = d / r < 1 ? d / r : 1;
        const lump = N.fbm(x * 0.055 + 13, y * 0.055, 3), mid = N.fbm(x * 0.16, y * 0.16, 3);
        let H0 = Math.sqrt(1 - t * t) * 0.5 + 0.2 + lump * 0.22 + mid * 0.12 + N.n2(x * 0.5 + 9, y * 0.5) * 0.025;
        let cv = 0;
        for (let c = 0; c < crs.length; c++) {
          const cr = crs[c], ddx = x - cr.x, ddy = y - cr.y, rr = cr.r * 1.9;
          if (ddx * ddx + ddy * ddy > rr * rr) continue;
          let dd = Math.sqrt(ddx * ddx + ddy * ddy) / cr.r;
          dd *= 1 + N.n2(Math.atan2(ddy, ddx) * 1.3 + cr.s, cr.s) * 0.12;
          if (dd < 1) { const f = 1 - dd * dd; H0 -= cr.d * f * (0.75 + 0.25 * f); if (f * 0.55 > cv) cv = f * 0.55; }
          const q = (dd - 1.02) / 0.32;
          H0 += cr.d * 0.32 * Math.exp(-q * q);
        }
        hh[k] = H0; cav[k] = cv;
        tone[k] = clamp(0.5 + N.n2(x * 0.07 + 31, y * 0.07 - 17) * 0.9 + mid * 0.8);
      }
    }
    // slopes on the grid (central differences), interpolated smoothly below
    const sx = new Float32Array(GW * GH), sy = new Float32Array(GW * GH);
    for (let j = 1; j < GH - 1; j++) for (let i = 1; i < GW - 1; i++) {
      const k = j * GW + i;
      sx[k] = ((hh[k + 1] - hh[k - 1]) / (2 * gs)) * S; sy[k] = ((hh[k + GW] - hh[k - GW]) / (2 * gs)) * S;
    }
    for (let j = 0; j < H; j++) {
      const y = y0 + j * px, fy = (y - gy0) / gs, jy = Math.floor(fy), ty = fy - jy;
      for (let i = 0; i < W; i++) {
        const x = x0 + i * px;
        const nx0 = x / ax, ny0 = y / ay, d = Math.sqrt(nx0 * nx0 + ny0 * ny0);
        const r = radius(Math.atan2(ny0, nx0));
        const al = clamp(((r - d) * R0) / px + 0.5);
        if (al <= 0) continue;
        const fx = (x - gx0) / gs, ix = Math.floor(fx), tx = fx - ix, k = jy * GW + ix;
        const h00 = hh[k], h10 = hh[k + 1], h01 = hh[k + GW], h11 = hh[k + GW + 1];
        const Hv = lerp(lerp(h00, h10, tx), lerp(h01, h11, tx), ty);
        let nx = -lerp(lerp(sx[k], sx[k + 1], tx), lerp(sx[k + GW], sx[k + GW + 1], tx), ty);
        let ny = -lerp(lerp(sy[k], sy[k + 1], tx), lerp(sy[k + GW], sy[k + GW + 1], tx), ty), nz = 1;
        const l = Math.sqrt(nx * nx + ny * ny + 1); nx /= l; ny /= l; nz /= l;
        const cv = lerp(lerp(cav[k], cav[k + 1], tx), lerp(cav[k + GW], cav[k + GW + 1], tx), ty);
        const tn = lerp(lerp(tone[k], tone[k + 1], tx), lerp(tone[k + GW], tone[k + GW + 1], tx), ty);
        let vein = 0;
        if (veins) {
          const mask = smooth(0.0, 0.3, N.fbm(x * 0.04 + 40, y * 0.04 + 40, 2) + (veins - 0.5) * 0.3) * smooth(0.2, 0.6, al);
          if (mask > 0) {
            const v1 = 1 - Math.abs(N.n2(x * 0.11 + 30, y * 0.11 - 12) + N.n2(x * 0.4, y * 0.4 + 5) * 0.08);
            let v = smooth(0.95, 0.993, v1);
            if (veins > 0.6) v += smooth(0.965, 0.995, 1 - Math.abs(N.n2(x * 0.3 + 3, y * 0.3 + 9))) * 0.55;
            vein = v * mask * (1 - cv * 0.7);
          }
        }
        const cm = vein > 0.01 ? clamp(0.5 + N.n2(x * 0.08 + 5, y * 0.08) * 1.2) : 0;
        rockPixel(g, (j * W + i) * 4, al, Hv + vein * 0.06, nx, ny, nz, tn, cv, clamp(vein), cm, x, y, N);
      }
    }
  });
  return { radius, ax, ay };
}

// one faceted crystal shard, pointing along -y in local space
function crystal(P, x, y, ang, len, wid, col) {
  // keep the tip inside the frame (P.W, P.H: sprite size)
  if (P.W) {
    const dx = Math.sin(ang), dy = -Math.cos(ang), mx = P.W / 2 - 1.2, my = P.H / 2 - 1.2;
    let t = len;
    if (dx > 1e-3) t = Math.min(t, (mx - x) / dx); else if (dx < -1e-3) t = Math.min(t, (-mx - x) / dx);
    if (dy > 1e-3) t = Math.min(t, (my - y) / dy); else if (dy < -1e-3) t = Math.min(t, (-my - y) / dy);
    if (t < len) { wid *= Math.max(0.5, t / len); len = Math.max(len * 0.35, t); }
  }
  P.at(x, y, ang, () => {
    const { A, E } = P;
    const tip = [0, -len], sh = poly([[0, -len], [wid, -len + wid * 1.3], [wid * 0.9, 0], [0, wid * 0.5], [-wid * 0.9, 0], [-wid, -len + wid * 1.3]]);
    P.ao(sh, 0.5, 0.8, 0.4);
    const L = P.ll();
    const left = poly([tip, [-wid, -len + wid * 1.3], [-wid * 0.9, 0], [0, wid * 0.5]]);
    const right = poly([tip, [wid, -len + wid * 1.3], [wid * 0.9, 0], [0, wid * 0.5]]);
    const litLeft = L[0] < 0;
    A.fillStyle = css(mix(col, WHITE, litLeft ? 0.62 : 0.2)); A.fill(left.p);
    A.fillStyle = css(mix(col, WHITE, litLeft ? 0.2 : 0.62)); A.fill(right.p);
    A.fillStyle = 'rgba(255,255,255,0.75)'; A.beginPath(); A.moveTo(0, -len); A.lineTo(-wid * 0.25, -len + wid * 1.6); A.lineTo(0, wid * 0.2); A.closePath(); A.fill();
    const ge = E.createLinearGradient(0, -len, 0, wid);
    ge.addColorStop(0, css(mix(col, WHITE, 0.8))); ge.addColorStop(0.5, css(col)); ge.addColorStop(1, css(shade(col, 0.5)));
    E.fillStyle = ge; E.fill(sh.p);
    E.fillStyle = css(shade(col, 0.45)); E.fill((litLeft ? right : left).p);
    E.strokeStyle = css(mix(col, WHITE, 0.85)); E.lineWidth = Math.max(0.2, wid * 0.18); E.beginPath(); E.moveTo(0, -len); E.lineTo(0, wid * 0.4); E.stroke();
    P.rel(sh, 0.85, wid * 0.9, 0.6);
    P.R.fillStyle = 'rgba(255,255,255,0.2)'; P.R.beginPath(); P.R.moveTo(0, -len); P.R.lineTo(wid * 0.2, 0); P.R.lineTo(-wid * 0.2, 0); P.R.fill();
  });
}

function crystalCluster(P, x, y, ang, s, rng) {
  const n = 3 + Math.floor(rng() * 3);
  for (let i = 0; i < n; i++) {
    const a = ang + (rng() - 0.5) * 1.3;
    const len = s * lerp(0.55, 1.0, rng()) * (i === 0 ? 1.15 : 1);
    const col = mix(CRYS_A, CRYS_B, rng() * 0.7);
    crystal(P, x + (rng() - 0.5) * s * 0.4, y + (rng() - 0.5) * s * 0.4, a, len, len * lerp(0.2, 0.28, rng()), col);
  }
}

// cluster positions near the rim, pointing outward
function rimClusters(P, f, n, s, rng, inset = 0.78) {
  for (let i = 0; i < n; i++) {
    const th = rng() * TAU;
    const r = f.radius(th) * inset;
    const x = Math.cos(th) * r * f.ax, y = Math.sin(th) * r * f.ay;
    crystalCluster(P, x, y, th + Math.PI / 2, s * lerp(0.75, 1.1, rng()), rng);
  }
}

def('asteroide_a', 60, 56, (P, w, h) => { const f = rockField(P, w, h, { craters: 5, veins: 0.45 }); rimClusters(P, f, 1, 8, P.rng); });
def('asteroide_b', 44, 44, (P, w, h) => { rockField(P, w, h, { craters: 4, veins: 0.3, irr: 0.14 }); });
def('asteroide_c', 30, 28, (P, w, h) => { rockField(P, w, h, { craters: 3, veins: 0.2, irr: 0.15 }); });
def('asteroide_d', 80, 76, (P, w, h) => {
  const f = rockField(P, w, h, { craters: 5, veins: 1.0, irr: 0.1 });
  rimClusters(P, f, 4, 11, P.rng, 0.7);
  crystalCluster(P, -4, 3, -0.4, 12, P.rng);
});

// rock shards: random polygon, faceted height from the distance to the edges
function shardField(P, w, h, o = {}) {
  const rng = P.rng, N = P.noise;
  const n = 5 + Math.floor(rng() * 3);
  const pts = [];
  const a0 = rng() * TAU;
  for (let i = 0; i < n; i++) {
    const a = a0 + ((i + (rng() - 0.5) * 0.6) / n) * TAU;
    const r = lerp(0.62, 1.0, rng());
    pts.push([Math.cos(a) * r, Math.sin(a) * r]);
  }
  let mxx = 0, mxy = 0; for (const p of pts) { mxx = Math.max(mxx, Math.abs(p[0])); mxy = Math.max(mxy, Math.abs(p[1])); }
  const V = pts.map(([x, y]) => [(x / mxx) * (w / 2) * 0.94, (y / mxy) * (h / 2) * 0.94]);
  const ridge = Math.min(w, h) * 0.32;
  const top = [lerp(-w, w, rng()) * 0.12, lerp(-h, h, rng()) * 0.12];
  P.rasterArrays([-w / 2, -h / 2, w / 2, h / 2], (g) => {
    const W = g.W, H = g.H, hh = new Float32Array(W * H), al = new Float32Array(W * H);
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const x = g.wx(i), y = g.wy(j), k = j * W + i;
      let inside = false, dmin = 1e9;
      for (let a = 0, b = V.length - 1; a < V.length; b = a++) {
        const [xa, ya] = V[a], [xb, yb] = V[b];
        if ((ya > y) !== (yb > y) && x < ((xb - xa) * (y - ya)) / (yb - ya) + xa) inside = !inside;
        const dx = xb - xa, dy = yb - ya, t = clamp(((x - xa) * dx + (y - ya) * dy) / (dx * dx + dy * dy));
        dmin = Math.min(dmin, Math.hypot(x - xa - dx * t, y - ya - dy * t));
      }
      const sd = inside ? dmin : -dmin;
      al[k] = clamp(sd / g.px + 0.5);
      if (al[k] <= 0) { hh[k] = -1; continue; }
      const off = Math.hypot(x - top[0], y - top[1]) / (Math.max(w, h) * 0.5);
      hh[k] = 0.18 + 0.55 * Math.min(1, sd / ridge) * (1 - off * 0.35) + N.fbm(x * 0.4, y * 0.4, 3) * 0.06;
    }
    const sc = (ridge * 1.4) / (2 * g.px);
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const k = j * W + i, h0 = hh[k];
      if (h0 < 0) continue;
      const kr = i < W - 1 ? k + 1 : k, kl = i > 0 ? k - 1 : k, kd = j < H - 1 ? k + W : k, ku = j > 0 ? k - W : k;
      const hr = hh[kr] >= 0 ? hh[kr] : h0, hl = hh[kl] >= 0 ? hh[kl] : h0, hd = hh[kd] >= 0 ? hh[kd] : h0, hu = hh[ku] >= 0 ? hh[ku] : h0;
      let nx = -(hr - hl) * sc, ny = -(hd - hu) * sc, nz = 1;
      const l = Math.hypot(nx, ny, nz); nx /= l; ny /= l; nz /= l;
      const x = g.wx(i), y = g.wy(j);
      rockPixel(g, k * 4, al[k], hh[k], nx, ny, nz, clamp(0.5 + N.fbm(x * 0.12 + 3, y * 0.12, 2) * 1.4), 0, 0, 0, x, y, N);
    }
  });
  if (o.crystal) crystal(P, V[0][0] * 0.4, V[0][1] * 0.4, Math.atan2(V[0][1], V[0][0]) + Math.PI / 2, Math.min(w, h) * 0.45, Math.min(w, h) * 0.12, mix(CRYS_A, CRYS_B, 0.3));
}
def('fragment_1', 8, 8, (P, w, h) => shardField(P, w, h));
def('fragment_2', 10, 9, (P, w, h) => shardField(P, w, h));
def('fragment_3', 12, 10, (P, w, h) => shardField(P, w, h));
def('fragment_4', 14, 12, (P, w, h) => shardField(P, w, h, { crystal: true }));
def('fragment_5', 16, 13, (P, w, h) => shardField(P, w, h));
def('fragment_6', 11, 15, (P, w, h) => shardField(P, w, h, { crystal: true }));
// ===== sector 1 boss "Le Concasseur": a mining machine (points down)
// The arm sockets are at (±72, −22) world units from the body centre.

def('boss1_corps', 180, 150, (P) => {
  const or = GLOW.orange, red = GLOW.red;
  const sil = sym([[0, -74], [30, -74, 4], [46, -68, 4], [56, -58, 4], [60, -47, 3], [83, -39, 5], [89, -23, 5], [87, -5, 5], [75, 7, 4], [62, 13, 3], [60, 30, 3], [62, 40, 3], [62, 70, 3], [52, 74.6, 3], [0, 74.6]]);
  P.plate(sil, C.gunK, { m: 'gun', h: 0.34, bev: 3, edge: 0.16, hi: 0.35 });
  // ---- rear engine block and exhaust stacks
  const eng = sym([[0, -73], [30, -73, 4], [45, -67, 4], [54, -57, 4], [44, -48, 3], [0, -47]]);
  P.plate(eng, C.gun, { m: 'gun', h: 0.55, bev: 2 });
  P.vent(-12, -70, 24, 7, 8, { dir: 'v', glow: shade(or, 0.55) });
  P.sym(() => {
    P.plate(circ(25, -60, 10), C.gunL, { m: 'gun', h: 0.72, bev: 2.5, gloss: 0.15 });
    P.plate(ring(25, -60, 6.6, 8.6), C.steelD, { m: 'steel', h: 0.8, bev: 0.8 });
    P.recess(circ(25, -60, 6.6), C.ink, { h: 0.3, lo: 0.8 });
    P.glow(circ(25, -60, 5.6), or, { core: 0.35, cb: 3.5, h: 0.3 });
    hotspots(P, 25, -60, 4.5, 3);
    P.save(); P.clip(circ(25, -60, 6.6));
    for (let i = -2; i <= 2; i++) P.plate(rrect(25 + i * 2.4 - 0.5, -67, 1.0, 14, 0.3), C.gunD, { m: 'gun', h: 0.5, bev: 0.3, ao: 0.5, hi: 0.3 });
    P.restore();
    boltRing(P, 25, -60, 9.3, 12, 0.38);
    P.hazard(poly([[36, -57, 1], [50, -62, 1], [53.5, -55.5, 1], [40, -50, 1]]), { sw: 1.7, h: 0.62 });
  });
  // ---- main hull
  const hull = sym([[0, -49], [40, -48, 4], [54, -40, 4], [58, -10, 4], [54, 18, 4], [44, 32, 3], [0, 33]]);
  P.plate(hull, C.gun, { m: 'gun', h: 0.58, bev: 3, edge: 0.28 });
  P.sym(() => {
    P.plate(poly([[22, -45, 2], [40, -44, 2], [50, -36, 2], [52, -14, 2], [23, -14, 2]]), C.gunL, { m: 'gun', h: 0.66, bev: 1.4 });
    P.plate(poly([[23, -10, 2], [52, -10, 2], [50, 14, 2], [42, 27, 2], [23, 27, 2]]), C.gunL, { m: 'gun', h: 0.66, bev: 1.4 });
    P.vent(27, -40, 9, 18, 7, { glow: shade(or, 0.6) });
    P.vent(40, -38, 6, 14, 5);
    P.vent(27, -5, 8, 12, 5);
    P.seam(line([[38, -5], [49, -5]]), { w: 0.4 });
    P.seam(line([[38, 4], [48, 4]]), { w: 0.4 });
    P.rivets([[24.5, -43.5], [38, -42.6], [24.5, -15.6], [50, -15.6], [24.5, -8.4], [50, -8.4], [24.5, 25.4], [40.5, 25.4]], 0.45);
    pipe(P, new Shape().M(55.5, -36).L(57.4, -10).L(53.4, 16).L(44, 29.5), 2.6, C.steelD);
    P.hazard(poly([[38, 12, 1], [48.5, 12, 1], [44, 22, 1], [38, 22, 1]]), { sw: 1.5, h: 0.72 });
    P.lamp(46, 8, 0.9, red);
  });
  // ---- furnace window
  const fw = rrect(-17, -42, 34, 30, 4);
  P.plate(rrect(-20, -45, 40, 36, 5), C.steelD, { m: 'steel', h: 0.72, bev: 1.4 });
  P.recess(fw, C.ink, { h: 0.3, lo: 0.85, rw: 1.2 });
  P.glow(rrect(-15, -40, 30, 26, 3.5), or, { core: 0.3, cb: 7, h: 0.32 });
  hotspots(P, 0, -27, 12, 6);
  P.save(); P.clip(fw);
  for (let i = -3; i <= 3; i++) P.plate(rrect(i * 4.6 - 0.75, -44, 1.5, 34, 0.4), C.gunD, { m: 'gun', h: 0.52, bev: 0.4, ao: 0.55, hi: 0.35 });
  P.plate(rrect(-18, -28.2, 36, 1.6, 0.4), C.gunD, { m: 'gun', h: 0.55, bev: 0.4, ao: 0.55, hi: 0.35 });
  P.restore();
  P.rivets([[-18, -43.4], [18, -43.4], [-18, -10.6], [18, -10.6]], 0.55);
  // ---- central spine
  const sp = sym([[0, -9], [13, -8, 2], [15, 20, 2], [10, 31, 2], [0, 32]]);
  P.plate(sp, C.gunL, { m: 'gun', h: 0.72, bev: 1.8, gloss: 0.1 });
  bands(P, sp, [0, 9, 18], { w: 0.4 });
  P.eline(line([[0, -6], [0, -1.5]]), or, 0.9);
  P.eline(line([[0, 3], [0, 7]]), or, 0.9);
  P.eline(line([[0, 11.5], [0, 15.5]]), or, 0.9);
  P.sym(() => P.rivets([[11, -6], [12.6, 18.4]], 0.45));
  // ---- shoulders and arm sockets
  P.sym(() => {
    const sh = poly([[53, -45, 3], [81, -38.5, 5], [88, -23, 5], [86, -6, 5], [74.5, 6, 4], [56, 4, 3], [54, -20, 3]]);
    P.plate(sh, C.gun, { m: 'gun', h: 0.6, bev: 2.4, hi: 0.45 });
    P.hazard(poly([[80, -36, 2], [87.4, -23, 2], [84.4, -21, 1], [77.6, -33, 1]]), { sw: 1.4, h: 0.66 });
    piston(P, 57, -40, 66, -31, 2.8);
    piston(P, 58.5, 1, 66, -9, 2.8);
    P.plate(circ(72, -22, 13.4), C.gunL, { m: 'gun', h: 0.7, bev: 2.6, gloss: 0.15 });
    P.plate(ring(72, -22, 8.2, 11.6), C.steelD, { m: 'steel', h: 0.8, bev: 1 });
    boltRing(P, 72, -22, 12.5, 14, 0.42);
    P.recess(circ(72, -22, 8.2), C.ink, { h: 0.38, lo: 0.8 });
    P.glow(ring(72, -22, 6.4, 7.4), or, { core: 0.5, h: 0.4 });
    P.plate(circ(72, -22, 5.6), C.gun, { m: 'gun', h: 0.7, bev: 1.2 });
    boltRing(P, 72, -22, 3.8, 6, 0.4, 0.3);
  });
  // ---- front crusher
  const fh = sym([[0, 30], [52, 30, 3], [61, 40, 3], [61, 70, 3], [51, 74.6, 3], [0, 74.6]]);
  P.plate(fh, C.gun, { m: 'gun', h: 0.55, bev: 2.4, hi: 0.45 });
  const bay = rrect(-50, 37, 100, 35.5, 3);
  P.recess(bay, C.ink, { h: 0.22, lo: 0.85, rw: 1.4 });
  P.glow(rrect(-48, 52.0, 96, 3.2, 1.4), or, { core: 0.45, cb: 2.0, h: 0.2 });
  roller(P, -47, 38.6, 94, 12.6, { step: 6.4 });
  roller(P, -47, 56.2, 94, 14.4, { step: 6.4 });
  P.inner(bay, 'rgba(0,0,0,0.6)', 2.6);
  P.sym(() => {
    P.hazard(poly([[53, 43, 1], [62, 48, 1.4], [63, 71, 1.4], [55, 74, 1]]), { sw: 2.2, h: 0.72 });
    P.plate(rrect(49.5, 34.5, 8, 4.5, 1), C.gunL, { m: 'gun', h: 0.7, bev: 0.8 });
    P.lamp(53.5, 36.8, 1.1, red);
  });
  P.plate(rrect(-20, 30.4, 40, 6.4, 2), C.gunL, { m: 'gun', h: 0.72, bev: 1.2 });
  for (const x of [-12, 0, 12]) eye(P, x, 33.6, 1.7, x ? red : or, { blades: 0, h: 0.85 });
});

def('boss1_bras', 60, 120, (P) => {
  const or = GLOW.orange, red = GLOW.red;
  const py = -48;
  const beam = sym([[0, -44], [15, -41, 3], [18.5, -24, 3], [17.5, -4, 3], [14.5, 4, 2], [0, 5]]);
  P.plate(beam, C.gun, { m: 'gun', h: 0.55, bev: 2.6, hi: 0.45 });
  P.sym(() => {
    piston(P, 21.5, -38, 22.5, 0, 3.6);
    P.plate(poly([[8.4, -36, 1.4], [15.6, -34, 1.4], [16.8, -12, 1.4], [8.8, -12, 1.4]]), C.gunL, { m: 'gun', h: 0.66, bev: 1.0 });
    P.vent(10.6, -32, 4.4, 16, 6, { glow: shade(or, 0.55) });
    P.plate(poly([[8.8, -9, 1.4], [16.8, -9, 1.4], [15.6, 1.6, 1.4], [8.8, 1.6, 1.4]]), C.gunL, { m: 'gun', h: 0.66, bev: 1.0 });
    P.rivets([[9.8, -34.6], [14.6, -33.2], [9.8, -13.4], [15.6, -13.4], [10, 0.2], [14.4, 0.2]], 0.4);
  });
  const ap = sym([[0, -38], [6.4, -37, 1.4], [7.2, -14, 1.4], [6.4, -2, 1.4], [0, -1]]);
  P.plate(ap, C.gunL, { m: 'gun', h: 0.7, bev: 1.2, gloss: 0.12 });
  bands(P, ap, [-26, -14], { w: 0.4 });
  P.eline(line([[0, -22.5], [0, -17.5]]), or, 0.8);
  P.eline(line([[0, -10], [0, -5]]), or, 0.8);
  const col = sym([[0, 2], [19.5, 2.6, 2], [21, 10, 2], [18.5, 14.5, 1.4], [0, 15]]);
  P.plate(col, C.gunL, { m: 'gun', h: 0.7, bev: 1.6 });
  P.hazard(rrect(-19.6, 5.2, 39.2, 4.6, 1), { sw: 1.5, h: 0.74 });
  P.sym(() => P.lamp(17.4, 12.0, 0.9, red));
  const cone = sym([[0, 59.5], [2.6, 53, 0.6], [19, 15.6, 1.4], [0, 14.6]]);
  const { A, E, R } = P;
  P.ao(cone, 0.55, 2, 0.8);
  const ga = A.createLinearGradient(-19, 0, 19, 0);
  ga.addColorStop(0, css(shade(C.steel, 0.5))); ga.addColorStop(0.3, css(shade(C.steelL, 1.25))); ga.addColorStop(0.55, css(C.steel)); ga.addColorStop(1, css(shade(C.steelD, 0.5)));
  A.fillStyle = ga; A.fill(cone.p);
  P.occlude(cone);
  const gr = R.createLinearGradient(-19, 0, 19, 0);
  gr.addColorStop(0, gray(0.35)); gr.addColorStop(0.45, gray(0.82)); gr.addColorStop(1, gray(0.35));
  R.fillStyle = gr; R.fill(cone.p);
  P.save(); P.clip(cone);
  for (let i = 0; i < 9; i++) {
    const y0 = 14 + i * 5.4;
    P.seam(new Shape().M(-20, y0 - 3.4).C(-8, y0 + 2.6, 8, y0 + 3.8, 20, y0 + 1.4), { w: 1.2, a: 0.6, hi: 0.35, d: 0.45 });
    crease(P, new Shape().M(-20, y0 - 2.0).C(-8, y0 + 4.0, 8, y0 + 5.2, 20, y0 + 2.8), 0.35, 0.4);
  }
  const ge = E.createLinearGradient(0, 30, 0, 59.5);
  ge.addColorStop(0, 'rgba(0,0,0,0)'); ge.addColorStop(0.5, css([170, 30, 4], 0.7)); ge.addColorStop(0.84, css(or)); ge.addColorStop(1, css([255, 220, 160]));
  E.fillStyle = ge; E.fillRect(-20, 30, 40, 30);
  const gh = A.createLinearGradient(0, 36, 0, 59.5);
  gh.addColorStop(0, 'rgba(255,120,40,0)'); gh.addColorStop(0.7, 'rgba(255,120,40,0.45)'); gh.addColorStop(1, 'rgba(255,220,170,0.9)');
  A.fillStyle = gh; A.fillRect(-20, 36, 40, 24);
  P.restore();
  P.rim(cone, 0.4, 0.3, 0.5);
  P.plate(rrect(-14, 13.6, 28, 3.4, 1.2), C.gunD, { m: 'gun', h: 0.72, bev: 0.6 });
  P.plate(circ(0, py, 11.6), C.gunL, { m: 'gun', h: 0.74, bev: 2.4, gloss: 0.15 });
  P.plate(ring(0, py, 7.0, 9.8), C.steelD, { m: 'steel', h: 0.82, bev: 0.8 });
  boltRing(P, 0, py, 10.7, 14, 0.42);
  P.recess(circ(0, py, 7.0), C.ink, { h: 0.45 });
  P.glow(ring(0, py, 5.0, 5.9), or, { core: 0.4, h: 0.5 });
  P.plate(circ(0, py, 4.4), C.gun, { m: 'gun', h: 0.76, bev: 1 });
  boltRing(P, 0, py, 2.8, 5, 0.38, 0.4);
});
// ===== bio-organic material: translucent iridescent membrane

const BIO = { teal: [40, 255, 214], violet: [150, 80, 255], pink: [255, 90, 210], deep: [44, 22, 78], mid: [86, 60, 150], pale: [180, 230, 255] };

function membrane(P, sh, o = {}) {
  const { A, E } = P;
  const b = sh.b, L = P.ll();
  const w = b[2] - b[0], h = b[3] - b[1];
  const cx = o.cx ?? sh.cx, cy = o.cy ?? sh.cy, r = o.r ?? Math.max(w, h) * 0.55;
  if (o.ao !== 0) P.ao(sh, o.ao ?? 0.3, 2, 0.6);
  const g = A.createRadialGradient(cx + L[0] * r * 0.25, cy + L[1] * r * 0.25, 0, cx, cy, r);
  g.addColorStop(0, css(o.c0 || BIO.mid, o.a0 ?? 0.5));
  g.addColorStop(0.65, css(mix(o.c0 || BIO.mid, o.c1 || BIO.deep, 0.55), lerp(o.a0 ?? 0.5, o.a1 ?? 0.92, 0.5)));
  g.addColorStop(1, css(o.c1 || BIO.deep, o.a1 ?? 0.92));
  A.fillStyle = g; A.fill(sh.p, sh.rule);
  A.save(); A.clip(sh.p, sh.rule);
  if (A.createConicGradient && o.irid !== 0) {
    const cg = A.createConicGradient(o.ia ?? -1.2, cx, cy - h * 0.1);
    const hues = [[60, 230, 255], [90, 120, 255], [190, 90, 255], [255, 110, 210], [255, 210, 150], [60, 230, 255]];
    hues.forEach((c, i) => cg.addColorStop(i / (hues.length - 1), css(c)));
    A.globalCompositeOperation = 'source-atop'; A.globalAlpha = o.irid ?? 0.22;
    A.fillStyle = cg; A.fillRect(b[0], b[1], w, h);
    A.globalAlpha = 1; A.globalCompositeOperation = 'source-over';
  }
  A.restore();
  P.inner(sh, css(o.rim || BIO.pale, o.ra ?? 0.7), o.rb ?? 2.2);
  if (o.gloss !== 0) P.gloss(sh, o.gloss ?? 0.35, o.gs ?? 0.42, 0.3);
  P.rim(sh, o.hi ?? 0.55, 0, o.rw ?? 0.45);
  if (o.glow) { E.save(); E.globalAlpha = o.ga ?? 0.25; E.fillStyle = css(o.glow); E.fill(sh.p, sh.rule); E.restore(); P.inner(sh, css(o.glow, 0.5), o.rb ?? 2.2, E); }
  P.rel(sh, o.h ?? 0.75, o.bev ?? r * 0.5, o.edge ?? 0.3);
}

// bioluminescent line: emissive with soft albedo trace
function bioline(P, sh, col, w, a = 1) {
  const { A, E } = P;
  for (const c of [A, E]) { c.save(); c.lineCap = 'round'; c.lineJoin = 'round'; }
  E.globalAlpha = a; E.strokeStyle = css(col); E.lineWidth = w; E.stroke(sh.p);
  E.strokeStyle = css(mix(col, WHITE, 0.6)); E.lineWidth = w * 0.35; E.stroke(sh.p);
  A.globalCompositeOperation = 'source-atop'; A.globalAlpha = 0.7 * a; A.strokeStyle = css(mix(col, WHITE, 0.55)); A.lineWidth = w; A.stroke(sh.p);
  for (const c of [A, E]) c.restore();
}

function dot(P, x, y, r, col, a = 1) {
  const { A, E } = P;
  const g = E.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, css(mix(col, WHITE, 0.8), a)); g.addColorStop(0.5, css(col, a)); g.addColorStop(1, css(col, 0));
  E.fillStyle = g; E.beginPath(); E.arc(x, y, r, 0, TAU); E.fill();
  A.save(); A.globalCompositeOperation = 'source-atop'; A.fillStyle = css(mix(col, WHITE, 0.6), 0.8 * a); A.beginPath(); A.arc(x, y, r * 0.45, 0, TAU); A.fill(); A.restore();
}

// ===== sector 2 boss "La Méduse"

function bellOutline() {
  const ys = (x) => 31 + 22 * (1 - (x / 82) ** 2);
  const right = [[0, -67], [30, -63], [54, -52], [71, -35], [80.5, -12], [83, 10], [80.6, 27]];
  const lobes = [];
  const lw = 160 / 9;
  for (let j = 4; j >= 0; j--) {
    const xc = j * lw, xn = xc + lw / 2;
    if (j < 4 || true) lobes.push([xn, ys(xn) - 1.5]);
    lobes.push([xc, ys(xc) + 4.5]);
  }
  const pts = right.concat(lobes);
  for (let i = lobes.length - 2; i >= 0; i--) pts.push([-lobes[i][0], lobes[i][1]]);
  for (let i = right.length - 1; i > 0; i--) pts.push([-right[i][0], right[i][1]]);
  return { pts, ys, lw };
}

def('boss2_cloche', 170, 140, (P) => {
  const { pts, ys, lw } = bellOutline();
  const bell = smoothShape(pts, 1);
  const { A, E } = P;
  membrane(P, bell, { c0: [120, 120, 200], c1: [48, 26, 92], a0: 0.62, a1: 0.94, r: 92, cy: -18, irid: 0.26, rb: 3.2, ra: 0.75, h: 0.8, bev: 34, edge: 0.22, gloss: 0.3, gs: 0.36 });
  // the subumbrella cavity seen through the bell
  const cav = new Shape().M(-70, 30).C(-50, 6, 50, 6, 70, 30).C(56, 46, -56, 46, -70, 30).Z();
  A.save(); A.clip(bell.p);
  const gc = A.createLinearGradient(0, 8, 0, 50);
  gc.addColorStop(0, 'rgba(20,10,40,0)'); gc.addColorStop(0.6, 'rgba(20,8,44,0.5)'); gc.addColorStop(1, 'rgba(10,4,26,0.65)');
  A.fillStyle = gc; A.fill(cav.p);
  A.restore();
  P.save(); P.clip(bell);
  // radial canals
  for (let i = 0; i <= 16; i++) {
    const t = i / 16, xr = lerp(-80, 80, t);
    const ex = xr, ey = ys(xr) + 1;
    const sh = new Shape().M(xr * 0.08, -52).C(xr * 0.55, -48, ex * 0.98, lerp(-12, 6, Math.abs(t - 0.5) * 2) + 0, ex, ey - 3);
    bioline(P, sh, i % 2 ? BIO.teal : [110, 200, 255], i % 2 ? 0.9 : 0.6, 0.85);
  }
  // ring canal along the margin
  const rc = new Shape();
  for (let x = -80; x <= 80; x += 4) { const y = ys(x) - 4.5; if (x === -80) rc.M(x, y); else rc.L(x, y); }
  bioline(P, rc, BIO.teal, 1.0, 0.9);
  P.restore();
  // four gonads in a clover around the centre
  for (let i = 0; i < 4; i++) {
    const a = rad(45 + i * 90), gx = Math.cos(a) * 17, gy = -24 + Math.sin(a) * 12;
    const gsh = new Shape('evenodd'); gsh.ell(gx, gy, 8.8, 6.2, a); gsh.ell(gx, gy, 5.2, 3.0, a, 0, TAU, true);
    const go = new Shape(); go.M(gx + Math.cos(a) * 8.8, gy + Math.sin(a) * 8.8); go.ell(gx, gy, 8.8, 6.2, a); go.Z();
    A.save(); A.globalCompositeOperation = 'source-atop'; A.fillStyle = 'rgba(255,170,240,0.35)'; A.fill(go.p); A.restore();
    bioline(P, (() => { const s = new Shape(); s.M(gx + Math.cos(a) * 7.0, gy + Math.sin(a) * 7.0); s.ell(gx, gy, 7.0, 4.6, a); return s; })(), BIO.violet, 2.2, 0.9);
    bioline(P, (() => { const s = new Shape(); s.M(gx + Math.cos(a) * 7.0, gy + Math.sin(a) * 7.0); s.ell(gx, gy, 7.0, 4.6, a); return s; })(), BIO.pink, 0.7, 0.9);
    P.R.fillStyle = 'rgba(255,255,255,0.12)'; P.R.fill(go.p);
  }
  // bioluminescent dots along the lobes
  for (let j = -4; j <= 4; j++) {
    const xc = j * lw, yc = ys(xc) + 1.2;
    for (const dx of [-4.5, 0, 4.5]) dot(P, xc + dx, yc + (dx ? -0.8 : 0.6), dx ? 0.9 : 1.3, dx ? BIO.teal : [200, 255, 250]);
  }
  // crown spots near the apex
  for (let i = 0; i < 7; i++) { const a = rad(-90 + (i - 3) * 22); dot(P, Math.cos(a) * 30, -44 + Math.sin(a) * 14 + 14, 1.1, BIO.violet, 0.9); }
  // wet crisp highlight
  A.save(); A.clip(bell.p);
  A.strokeStyle = 'rgba(255,255,255,0.55)'; A.lineWidth = 1.2; A.lineCap = 'round';
  A.beginPath(); A.ellipse(0, -8, 70, 54, 0, rad(200), rad(250)); A.stroke();
  A.strokeStyle = 'rgba(255,255,255,0.25)'; A.lineWidth = 3;
  A.beginPath(); A.ellipse(0, -8, 64, 49, 0, rad(205), rad(240)); A.stroke();
  A.restore();
});

def('boss2_tentacule', 20, 20, (P) => {
  const sh = circ(0, 0, 9.2);
  membrane(P, sh, { c0: [120, 140, 220], c1: [56, 30, 104], a0: 0.45, a1: 0.95, irid: 0.3, rb: 1.6, h: 0.75, bev: 4, gs: 0.38 });
  P.save(); P.clip(sh);
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * TAU + 0.3;
    bioline(P, new Shape().M(Math.cos(a) * 3.6, Math.sin(a) * 3.6).Q(Math.cos(a + 0.35) * 6.5, Math.sin(a + 0.35) * 6.5, Math.cos(a + 0.2) * 8.4, Math.sin(a + 0.2) * 8.4), BIO.teal, 0.45, 0.8);
  }
  P.restore();
  const nuc = circ(0, 0, 3.4);
  P.glow(nuc, BIO.violet, { core: 0.6, cb: 2.6, aw: 0.55, h: 0.85 });
  dot(P, 0, 0, 2.0, [220, 255, 250]);
  for (let i = 0; i < 6; i++) { const a = (i / 6) * TAU; dot(P, Math.cos(a) * 7.6, Math.sin(a) * 7.6, 0.75, BIO.teal); }
});

def('boss2_noyau', 40, 40, (P) => {
  const { A, E } = P;
  const outer = circ(0, 0, 18.8);
  membrane(P, outer, { c0: [170, 110, 230], c1: [70, 28, 110], a0: 0.4, a1: 0.95, irid: 0.3, rb: 2.4, h: 0.8, bev: 8, glow: BIO.violet, ga: 0.18 });
  // organic lobed layer
  const lp = [];
  for (let i = 0; i < 18; i++) { const a = (i / 18) * TAU, r = i % 2 ? 11.2 : 13.4; lp.push([Math.cos(a) * r, Math.sin(a) * r]); }
  const lobe = smoothShape(lp, 1);
  P.save(); P.clip(outer);
  bioline(P, lobe, BIO.teal, 1.1, 0.95);
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * TAU;
    bioline(P, new Shape().M(Math.cos(a) * 8, Math.sin(a) * 8).Q(Math.cos(a + 0.3) * 13, Math.sin(a + 0.3) * 13, Math.cos(a + 0.12) * 17.6, Math.sin(a + 0.12) * 17.6), BIO.violet, 0.8, 0.9);
  }
  P.restore();
  // luminous heart
  const g = E.createRadialGradient(0, 0, 0, 0, 0, 9.5);
  g.addColorStop(0, 'rgb(255,255,255)'); g.addColorStop(0.3, css(mix(BIO.teal, WHITE, 0.6))); g.addColorStop(0.65, css(BIO.teal)); g.addColorStop(0.85, css(BIO.violet)); g.addColorStop(1, 'rgba(60,20,120,0)');
  E.fillStyle = g; E.beginPath(); E.arc(0, 0, 9.5, 0, TAU); E.fill();
  const ga = A.createRadialGradient(0, 0, 0, 0, 0, 8.5);
  ga.addColorStop(0, 'rgba(240,255,255,0.95)'); ga.addColorStop(0.6, 'rgba(120,240,230,0.8)'); ga.addColorStop(1, 'rgba(120,80,220,0)');
  A.fillStyle = ga; A.beginPath(); A.arc(0, 0, 8.5, 0, TAU); A.fill();
  P.rel(circ(0, 0, 7), 0.9, 4, 0.7);
  A.fillStyle = 'rgba(255,255,255,0.85)'; A.beginPath(); A.ellipse(-6.5, -9.5, 3.2, 1.6, -0.7, 0, TAU); A.fill();
});
// ===== sector 3 boss "La Forteresse": station core, a rotating ring, ring turrets (machines, red/magenta)

def('boss3_noyau', 120, 120, (P) => {
  const mg = GLOW.magenta, red = GLOW.red, or = GLOW.orange;
  // diagonal buttresses
  P.radial(4, () => {
    const bt = poly([[-9, -40, 2], [9, -40, 2], [12, -58, 2.5], [6, -66, 2], [-6, -66, 2], [-12, -58, 2.5]]);
    P.plate(bt, C.gun, { m: 'gun', h: 0.5, bev: 2, ao: 0, hi: 0.45 });
    P.hazard(poly([[-7, -62, 1], [7, -62, 1], [9, -57, 1], [-9, -57, 1]]), { sw: 1.5, h: 0.6 });
    P.plate(rrect(-4.5, -55, 9, 9, 1.6), C.gunL, { m: 'gun', h: 0.62, bev: 1 });
    P.lamp(0, -50.5, 1.4, red);
    P.vent(-5.5, -46, 11, 3.6, 6, { dir: 'v' });
  }, rad(45));
  P.plate(circ(0, 0, 57.5), C.gunK, { m: 'gun', h: 0.48, bev: 4, edge: 0.2, hi: 0.4 });
  // armour ring, 12 plates
  for (let i = 0; i < 12; i++) {
    const a0 = (i / 12) * TAU - Math.PI / 2 + 0.04, a1 = ((i + 1) / 12) * TAU - Math.PI / 2 - 0.04;
    const pl = arcBand(0, 0, 40.5, 56, a0, a1, 1);
    P.plate(pl, i % 3 === 1 ? C.gunD : C.gunL, { m: 'gun', h: 0.62, bev: 1.4, ao: 0.35, gloss: 0.08 });
    const am = (a0 + a1) / 2;
    if (i % 3 !== 1) P.seam(line([[Math.cos(am - 0.12) * 49, Math.sin(am - 0.12) * 49], [Math.cos(am + 0.12) * 49, Math.sin(am + 0.12) * 49]]), { w: 0.45 });
    P.rivets([[Math.cos(a0 + 0.06) * 53.5, Math.sin(a0 + 0.06) * 53.5], [Math.cos(a1 - 0.06) * 53.5, Math.sin(a1 - 0.06) * 53.5], [Math.cos(a0 + 0.08) * 43, Math.sin(a0 + 0.08) * 43], [Math.cos(a1 - 0.08) * 43, Math.sin(a1 - 0.08) * 43]], 0.5);
  }
  // cardinal emitters on the armour ring
  P.radial(4, () => {
    P.plate(rrect(-6.5, -55, 13, 12, 3), C.gun, { m: 'gun', h: 0.72, bev: 1.4 });
    eye(P, 0, -49, 3.6, mg, { h: 0.85 });
  });
  // containment ring
  P.recess(ring(0, 0, 37.5, 40.5), C.ink, { h: 0.38 });
  P.glow(ring(0, 0, 38.4, 39.6), red, { core: 0.45, h: 0.42 });
  P.plate(ring(0, 0, 25, 37.5), C.gun, { m: 'gun', h: 0.7, bev: 1.6, gloss: 0.12 });
  boltRing(P, 0, 0, 35.6, 24, 0.55);
  P.radial(8, () => {
    P.recess(rrect(-2.2, -36, 4.4, 10, 1.2), C.ink, { h: 0.45 });
    P.glow(rrect(-1.1, -35, 2.2, 8, 0.8), mg, { core: 0.55, h: 0.5 });
  }, rad(22.5));
  // reactor core
  P.recess(circ(0, 0, 25), C.ink, { h: 0.4, lo: 0.8 });
  P.glow(ring(0, 0, 22.2, 23.4), mg, { core: 0.3, h: 0.5 });
  P.plate(ring(0, 0, 15.5, 22.2), C.gunD, { m: 'gun', h: 0.74, bev: 1.0, ao: 0.4 });
  P.radial(10, () => P.seam(line([[0, -16.2], [0, -21.6]]), { w: 0.5 }));
  eye(P, 0, 0, 15.5, mg, { socket: false, blades: 10, h: 0.95, core: 0.45 });
});

def('boss3_anneau', 260, 260, (P) => {
  const mg = GLOW.magenta, red = GLOW.red;
  const R1 = 100, R2 = 127;
  for (let s = 0; s < 4; s++) {
    const c = (s / 4) * TAU - Math.PI / 2;     // segment centre angle (top first)
    const half = rad(35);
    const a0 = c - half, a1 = c + half;
    const base = arcBand(0, 0, R1, R2, a0, a1, 3);
    P.plate(base, C.gunK, { m: 'gun', h: 0.46, bev: 3, edge: 0.2, hi: 0.4 });
    // outer armour, three plates per segment
    for (let i = 0; i < 3; i++) {
      const b0 = lerp(a0, a1, i / 3) + 0.012, b1 = lerp(a0, a1, (i + 1) / 3) - 0.012;
      P.plate(arcBand(0, 0, 108.5, 125.5, b0, b1, 1.6), i === 1 ? C.gun : C.gunL, { m: 'gun', h: 0.62, bev: 1.6, ao: 0.4, gloss: 0.08 });
      const bm = (b0 + b1) / 2;
      P.seam(new Shape().M(Math.cos(b0 + 0.02) * 117, Math.sin(b0 + 0.02) * 117).arc(0, 0, 117, b0 + 0.02, b1 - 0.02), { w: 0.5, a: 0.4 });
      if (i !== 1) { P.save(); P.rotate(bm + Math.PI / 2); P.vent(-5, -122.6, 10, 3.6, 6, { dir: 'v', glow: shade(GLOW.orange, 0.5) }); P.restore(); }
      P.rivets([[Math.cos(b0 + 0.015) * 110.5, Math.sin(b0 + 0.015) * 110.5], [Math.cos(b1 - 0.015) * 110.5, Math.sin(b1 - 0.015) * 110.5], [Math.cos(b0 + 0.015) * 123.5, Math.sin(b0 + 0.015) * 123.5], [Math.cos(b1 - 0.015) * 123.5, Math.sin(b1 - 0.015) * 123.5]], 0.6);
    }
    // inner energy rail
    P.recess(arcBand(0, 0, R1 + 1.5, R1 + 6.5, a0 + 0.03, a1 - 0.03, 1.5), C.ink, { h: 0.36 });
    P.glow(arcBand(0, 0, R1 + 3.2, R1 + 4.6, a0 + 0.04, a1 - 0.04, 0.6), red, { core: 0.5, h: 0.4 });
    P.save(); P.rotate(c + Math.PI / 2);
    // turret mount (boss3_tourelle sits here, at radius 116 on each segment centre)
    P.plate(circ(0, -116, 11.5), C.gun, { m: 'gun', h: 0.72, bev: 2, gloss: 0.12 });
    P.recess(circ(0, -116, 8.2), C.ink, { h: 0.45 });
    P.glow(ring(0, -116, 8.2, 9.0), red, { core: 0.4, h: 0.5 });
    boltRing(P, 0, -116, 10.2, 12, 0.5);
    // two emitters per segment
    for (const sgn of [-1, 1]) {
      P.save(); P.rotate(sgn * rad(19));
      P.plate(poly([[-7.5, -124, 2], [7.5, -124, 2], [8.5, -106.5, 2], [-8.5, -106.5, 2]]), C.gunL, { m: 'gun', h: 0.74, bev: 1.6 });
      eye(P, 0, -115.5, 4.6, mg, { blades: 8, h: 0.9 });
      P.restore();
    }
    // segment ends: hazard blocks and lamps
    for (const sgn of [-1, 1]) {
      P.save(); P.rotate(sgn * (half - rad(3.2)));
      P.hazard(poly([[-4.4, -126, 1], [4.4, -126, 1], [4.4, -101, 1], [-4.4, -101, 1]]), { sw: 2, h: 0.68, ang: rad(sgn * 45) });
      P.lamp(0, -113.5, 1.5, red);
      P.restore();
    }
    P.restore();
  }
});

def('boss3_tourelle', 28, 28, (P) => {
  const red = GLOW.red, mg = GLOW.magenta;
  P.plate(circ(0, 0, 12.6), C.gunK, { m: 'gun', h: 0.48, bev: 2, edge: 0.22, hi: 0.4 });
  boltRing(P, 0, 0, 11.3, 12, 0.42);
  // twin barrels toward the player
  P.sym(() => {
    P.plate(rrect(1.4, 2, 2.6, 11.6, 0.8), C.steelD, { m: 'steel', h: 0.66, bev: 0.6 });
    P.plate(rrect(1.0, 10.6, 3.4, 2.8, 0.8), C.gun, { m: 'gun', h: 0.7, bev: 0.4 });
    P.glow(oval(2.7, 13.3, 1.0, 0.4), red, { core: 0.6, h: 0.4 });
  });
  const hs = [];
  for (let i = 0; i < 6; i++) { const a = rad(30 + i * 60); hs.push([Math.cos(a) * 9, Math.sin(a) * 9 - 1]); }
  P.plate(poly(hs, 1.4), C.gunL, { m: 'gun', h: 0.72, bev: 1.6, gloss: 0.15 });
  P.hazard(poly([[-6.2, -6.6, 0.6], [6.2, -6.6, 0.6], [4.6, -4.4, 0.4], [-4.6, -4.4, 0.4]]), { sw: 0.8, h: 0.75 });
  P.seam(line([[-7.6, 1.6], [7.6, 1.6]]), { w: 0.3 });
  eye(P, 0, -0.4, 2.6, mg, { h: 0.88 });
  P.sym(() => P.lamp(6.0, 4.4, 0.55, red, { socket: false }));
});
// ===== sector 4 boss "La Reine": insect queen (bio-organic, chitin, bioluminescence; points down)
// Wing sockets are at (±27, −4) world units from the body centre.

const CHI = { base: [36, 26, 56], light: [54, 40, 84], dark: [22, 16, 36], sheen: [60, 230, 210] };

function chitin(P, sh, c, o = {}) {
  P.plate(sh, c, { m: 'chitin', hi: o.hi ?? 0.5, lo: o.lo ?? 0.4, gloss: o.gloss ?? 0.2, gs: 0.45, h: o.h ?? 0.65, bev: o.bev ?? 1.4, edge: o.edge, ao: o.ao, rw: o.rw ?? 0.5 });
  if (o.sheen !== 0 && P.spx(sh) > 20) P.inner(sh, css(CHI.sheen, o.sheen ?? 0.3), o.sb ?? 1.2);
  if (o.irid !== 0 && P.spx(sh) > 16) {
    const A = P.A, b = sh.b, L = P.ll();
    const cx = sh.cx, cy = sh.cy, w = b[2] - b[0], h = b[3] - b[1];
    const g = A.createLinearGradient(cx + L[0] * w * 0.5, cy + L[1] * h * 0.5, cx - L[0] * w * 0.3, cy - L[1] * h * 0.3);
    g.addColorStop(0, 'rgba(90,240,220,0.32)'); g.addColorStop(0.45, 'rgba(150,90,255,0.18)'); g.addColorStop(1, 'rgba(255,90,200,0)');
    A.save(); A.clip(sh.p, sh.rule); A.globalCompositeOperation = 'source-atop'; A.fillStyle = g; A.fillRect(b[0], b[1], w, h); A.restore();
  }
}

// tapered limb segment from (x0,y0) width w0 to (x1,y1) width w1
function limb(x0, y0, x1, y1, w0, w1, r = 0.6) {
  const dx = x1 - x0, dy = y1 - y0, l = Math.hypot(dx, dy), nx = -dy / l, ny = dx / l;
  return poly([[x0 + nx * w0 / 2, y0 + ny * w0 / 2, r], [x1 + nx * w1 / 2, y1 + ny * w1 / 2, r * 0.5], [x1 - nx * w1 / 2, y1 - ny * w1 / 2, r * 0.5], [x0 - nx * w0 / 2, y0 - ny * w0 / 2, r]]);
}

function leg(P, x0, y0, x1, y1, x2, y2, w = 5) {
  chitin(P, limb(x0, y0, x1, y1, w, w * 0.75), CHI.base, { h: 0.5, bev: 1, ao: 0.3, sheen: 0, irid: 0 });
  chitin(P, limb(x1, y1, x2, y2, w * 0.7, 0.4, 0.4), CHI.dark, { h: 0.48, bev: 0.8, ao: 0.3, sheen: 0, irid: 0 });
  const dx = x2 - x1, dy = y2 - y1;
  for (const t of [0.35, 0.6]) {
    const sx = x1 + dx * t, sy = y1 + dy * t, l = Math.hypot(dx, dy);
    const sp = poly([[sx - dy / l * w * 0.3, sy + dx / l * w * 0.3], [sx - dy / l * w * 0.9 + dx / l * 2.4, sy + dx / l * w * 0.9 + dy / l * 2.4], [sx + dx / l * 1.6, sy + dy / l * 1.6]]);
    chitin(P, sp, CHI.dark, { h: 0.5, bev: 0.3, ao: 0, sheen: 0, irid: 0 });
  }
  chitin(P, circ(x1, y1, w * 0.55), CHI.light, { h: 0.6, bev: 0.8, ao: 0.3, sheen: 0, irid: 0 });
  P.lamp(x1, y1, w * 0.18, BIO.teal, { socket: false });
}

def('boss4_corps', 160, 170, (P) => {
  const teal = BIO.teal, vi = BIO.violet, pink = BIO.pink;
  const { A, E } = P;
  P.sym(() => {
    leg(P, 20, 22, 44, 32, 60, 66, 5.4);
    leg(P, 25, 8, 54, 4, 76, 22, 5.6);
    leg(P, 23, -6, 52, -22, 74, -38, 5.4);
  });
  // abdomen: tapered, segmented, eggs glowing between the tergites
  const abd = new Shape().M(0, -84.5).C(17, -84.5, 32, -63, 32.5, -41).C(33, -23, 24, -9.5, 0, -8).C(-24, -9.5, -33, -23, -32.5, -41).C(-32, -63, -17, -84.5, 0, -84.5).Z();
  chitin(P, abd, CHI.base, { h: 0.6, bev: 14, edge: 0.25, gloss: 0.25, sheen: 0.35, sb: 2.4 });
  P.save(); P.clip(abd);
  const ys = [-80, -68, -56, -44, -32, -20];
  for (let i = 0; i < ys.length; i++) {
    const y0 = ys[i], y1 = y0 + 13.6;
    // membrane gap with eggs
    for (let j = -2; j <= 2; j++) {
      const ex = j * 8.6 + (i % 2 ? 4.3 : 0), ey = y0 + 1.6 + 0.012 * ex * ex;
      if (Math.abs(ex) < 26) dot(P, ex, ey, 1.6, (i + j) % 2 ? BIO.violet : BIO.pink, 0.7);
    }
    const tg = new Shape().M(-40, y0 + 2.2).Q(0, y0 + 11, 40, y0 + 2.2).L(40, y1).Q(0, y1 + 9, -40, y1).Z();
    chitin(P, tg, i % 2 ? CHI.base : CHI.light, { h: 0.66 + i * 0.01, bev: 2.2, ao: 0.55, gloss: 0.14, sheen: 0, irid: 0.8 });
    P.sym(() => dot(P, 21, y0 + 9.6, 1.0, teal, 0.85));
  }
  P.restore();
  bioline(P, new Shape().M(0, -79).L(0, -14), teal, 0.7, 0.8);
  P.inner(abd, 'rgba(10,4,20,0.55)', 3.5);
  P.rim(abd, 0.5, 0, 0.5);
  // the glowing ovipositor at the tip
  P.glow(oval(0, -82.2, 4.2, 2.2), pink, { core: 0.5, h: 0.5 });
  dot(P, 0, -82.2, 3.2, [255, 170, 230]);
  // thorax
  const th = sym([[0, -18], [19, -16.5, 4], [30, -5, 5], [29.5, 12, 5], [20, 27, 4], [0, 31]]);
  chitin(P, th, CHI.base, { h: 0.68, bev: 7, edge: 0.3, gloss: 0.28, sheen: 0.32, sb: 2 });
  P.sym(() => {
    P.recess(circ(27, -4, 4.4), C.ink, { h: 0.45 });
    P.glow(ring(27, -4, 3.0, 3.8), teal, { core: 0.4, h: 0.5 });
  });
  const meso = sym([[0, -15], [13, -13.5, 3], [19, -2, 3], [17, 10, 3], [0, 13]]);
  chitin(P, meso, CHI.light, { h: 0.76, bev: 3, gloss: 0.25 });
  for (const [y, s] of [[-8, 1], [-1, 0.85], [6, 0.7]]) bioline(P, line([[-11 * s, y - 3.5 * s], [0, y + 1.5], [11 * s, y - 3.5 * s]]), vi, 1.0, 0.95);
  const pron = sym([[0, 12], [17, 13.5, 3], [22, 21, 3], [14, 29, 3], [0, 31.5]]);
  chitin(P, pron, CHI.base, { h: 0.74, bev: 2.6, gloss: 0.2 });
  P.sym(() => dot(P, 9, 20, 1.2, teal));
  // head
  const head = sym([[0, 27], [13, 28, 4], [21.5, 36, 5], [21.5, 50, 5], [14, 62, 4], [0, 66]]);
  P.sym(() => {
    for (const [x0, y0, x1, y1] of [[9, 30, 17, 19], [15, 33, 26, 25], [19, 39, 30, 35]]) chitin(P, limb(x0, y0, x1, y1, 3.2, 0.3, 0.3), CHI.dark, { h: 0.6, bev: 0.5, ao: 0.3, sheen: 0, irid: 0 });
    // antennae
    const an = new Shape().M(9, 57).C(17, 60, 22, 66, 21, 76);
    pipe(P, an, 1.0, CHI.light, { h: 0.55 });
    P.lamp(21, 76, 0.5, teal, { socket: false });
    // mandible
    const md = new Shape().M(4.5, 61).C(13, 65, 12.5, 77, 3.0, 84.4).L(2.0, 83.4).C(7.4, 77, 6.6, 70, 2.0, 66).Z();
    chitin(P, md, CHI.dark, { h: 0.6, bev: 1, ao: 0.4, sheen: 0.4, irid: 0 });
    bioline(P, new Shape().M(3.6, 67).C(7.0, 70.5, 7.8, 76.5, 3.4, 82.6), pink, 0.55, 0.9);
  });
  chitin(P, head, CHI.base, { h: 0.7, bev: 5, gloss: 0.3, sheen: 0.35, sb: 1.6 });
  const crest = sym([[0, 29], [6, 29.6, 2], [7.5, 44, 2], [4, 56, 2], [0, 58]]);
  chitin(P, crest, CHI.light, { h: 0.8, bev: 1.6, gloss: 0.25 });
  bioline(P, line([[0, 33], [0, 52]]), teal, 0.8, 0.9);
  // compound eyes
  P.sym(() => {
    const ey = new Shape(); ey.M(14 + 6.6 * Math.cos(-0.35), 45 + 6.6 * Math.sin(-0.35)); ey.ell(14, 45, 6.6, 9.2, -0.35); ey.Z();
    P.ao(ey, 0.5, 1.2, 0.5);
    const g = E.createRadialGradient(13, 43, 0, 14, 45, 9.4);
    g.addColorStop(0, css(mix(teal, WHITE, 0.75))); g.addColorStop(0.45, css(teal)); g.addColorStop(1, css(shade(teal, 0.35)));
    E.fillStyle = g; E.fill(ey.p);
    const ga = A.createRadialGradient(12, 42, 0, 14, 45, 9.4);
    ga.addColorStop(0, 'rgb(190,255,245)'); ga.addColorStop(0.5, 'rgb(40,170,170)'); ga.addColorStop(1, 'rgb(10,40,60)');
    A.fillStyle = ga; A.fill(ey.p);
    // facets
    for (const c of [A, E]) {
      c.save(); c.clip(ey.p); c.strokeStyle = 'rgba(0,10,20,0.5)'; c.lineWidth = 0.28;
      c.beginPath();
      for (let yy = 34; yy < 56; yy += 1.7) for (let xx = 6, row = Math.round(yy / 1.7); xx < 22; xx += 1.96) {
        const ox = row % 2 ? 0.98 : 0;
        c.moveTo(xx + ox + 0.98, yy); c.arc(xx + ox, yy, 0.98, 0, TAU);
      }
      c.stroke(); c.restore();
    }
    A.save(); A.clip(ey.p); A.fillStyle = 'rgba(255,255,255,0.75)'; A.beginPath(); A.ellipse(11.8, 40.4, 2.4, 1.2, -0.8, 0, TAU); A.fill(); A.restore();
    P.rim(ey, 0.5, 0.3, 0.4);
    P.rel(ey, 0.85, 4, 0.55);
  });
});

def('boss4_aile', 90, 120, (P) => {
  const rx = -31.5, ry = -48, ang = Math.atan2(102, 69.5);
  const { A, E, R } = P;
  P.at(rx, ry, ang, () => {
    const pts = [[0, -3], [8, -8.5], [30, -16], [58, -20.5], [84, -20], [104, -14.5], [116, -6.5], [119, 1], [114, 8.5], [98, 15.5], [72, 19.5], [44, 17.5], [20, 11], [6, 5], [0, 3]];
    const wing = smoothShape(pts, 1);
    // membrane
    const g = A.createLinearGradient(0, 0, 120, 0);
    g.addColorStop(0, 'rgba(36,22,58,0.92)'); g.addColorStop(0.14, 'rgba(80,70,130,0.6)'); g.addColorStop(0.55, 'rgba(130,150,190,0.34)'); g.addColorStop(1, 'rgba(190,160,220,0.4)');
    A.fillStyle = g; A.fill(wing.p);
    A.save(); A.clip(wing.p);
    if (A.createConicGradient) {
      const cg = A.createConicGradient(0.3, 60, 30);
      [[60, 230, 255], [120, 120, 255], [210, 90, 255], [255, 120, 200], [255, 220, 150], [60, 230, 255]].forEach((c, i, arr) => cg.addColorStop(i / (arr.length - 1), css(c)));
      A.globalCompositeOperation = 'source-atop'; A.globalAlpha = 0.4; A.fillStyle = cg; A.fillRect(-2, -24, 124, 48); A.globalAlpha = 1;
    }
    A.restore();
    P.inner(wing, 'rgba(200,240,255,0.5)', 1.6);
    E.save(); E.globalAlpha = 0.1; E.fillStyle = css(BIO.teal); E.fill(wing.p); E.restore();
    P.rel(wing, 0.42, 3, 0.3);
    // veins
    const veins = [
      [[2, -2], [30, -13.5], [60, -17.5], [88, -17], [108, -11.5], [117, -3]],
      [[2, -1], [32, -9], [62, -11], [92, -9], [114, 0]],
      [[2, 0], [34, -3], [66, -2], [96, 2], [112, 6]],
      [[2, 1], [30, 4], [58, 8], [84, 12], [100, 13]],
      [[2, 2], [22, 8], [44, 13], [70, 16.5]],
    ];
    const vs = veins.map((v) => new Shape().smooth(v, false, 1));
    const crossPts = [];
    for (let i = 0; i < veins.length - 1; i++) {
      const a = veins[i], b = veins[i + 1];
      const n = 7 + i;
      for (let j = 1; j < n; j++) {
        const t = j / n;
        const pa = sampleLine(a, t + (P.rng() - 0.5) * 0.04), pb = sampleLine(b, t + (P.rng() - 0.5) * 0.06);
        crossPts.push([pa, pb]);
      }
    }
    for (const c of [A, R]) { c.save(); c.lineCap = 'round'; c.lineJoin = 'round'; }
    A.strokeStyle = 'rgba(40,24,64,0.75)'; R.strokeStyle = gray(0.6);
    for (const [pa, pb] of crossPts) for (const c of [A, R]) { c.lineWidth = 0.45; c.beginPath(); c.moveTo(pa[0], pa[1]); c.lineTo(pb[0], pb[1]); c.stroke(); }
    vs.forEach((v, i) => { for (const c of [A, R]) { c.lineWidth = i === 0 ? 1.6 : 1.0; c.stroke(v.p); } });
    A.strokeStyle = 'rgba(200,240,255,0.45)'; A.lineWidth = 0.35; A.save(); A.translate(-0.25, -0.35); vs.forEach((v) => A.stroke(v.p)); A.restore();
    for (const c of [A, R]) c.restore();
    vs.slice(0, 3).forEach((v, i) => bioline(P, v, i === 0 ? BIO.teal : BIO.violet, 0.5, 0.55));
    A.save(); A.lineWidth = 1.0; A.strokeStyle = 'rgba(30,18,50,0.9)'; A.stroke(wing.p); A.restore();
    // pterostigma
    const pt = poly([[90, -17.6], [101, -14.6], [100, -12.4], [89, -15.2]], 0.6);
    A.fillStyle = 'rgba(46,24,70,0.95)'; A.fill(pt.p);
    P.glow(poly([[91.5, -16.4], [99.4, -14.2], [99, -13.4], [91.2, -15.4]], 0.3), BIO.violet, { core: 0.5, a: false });
    // root joint
    chitin(P, oval(1.5, 0, 4.2, 5.4), CHI.light, { h: 0.7, bev: 1.4, sheen: 0.4 });
    P.lamp(1.5, 0, 1.2, BIO.teal, { socket: false });
  });
});

function sampleLine(pts, t) {
  t = clamp(t);
  let total = 0; const seg = [];
  for (let i = 1; i < pts.length; i++) { const l = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); seg.push(l); total += l; }
  let d = t * total;
  for (let i = 0; i < seg.length; i++) {
    if (d <= seg[i] || i === seg.length - 1) { const f = seg[i] ? d / seg[i] : 0; return [lerp(pts[i][0], pts[i + 1][0], f), lerp(pts[i][1], pts[i + 1][1], f)]; }
    d -= seg[i];
  }
  return pts[pts.length - 1];
}
// ===== sector 5 boss "Le Cœur": cosmic, gold and white with ethereal violet

const GOLD = { base: [212, 162, 76], light: [246, 216, 146], dark: [140, 94, 38], pearl: [236, 232, 240], violet: [168, 96, 255], ether: [200, 140, 255] };

function goldPlate(P, sh, o = {}) {
  P.plate(sh, o.c || GOLD.base, { m: 'gold', h: o.h ?? 0.7, bev: o.bev ?? 1.2, hi: o.hi ?? 0.7, lo: o.lo ?? 0.35, rw: o.rw ?? 0.45, gloss: o.gloss ?? 0.3, gs: 0.4, ao: o.ao, edge: o.edge });
}

def('boss5_oeil', 130, 130, (P) => {
  const { A, E, R } = P;
  const vi = GOLD.violet;
  // ethereal halo behind (emissive only)
  const hg = E.createRadialGradient(0, 0, 44, 0, 0, 65);
  hg.addColorStop(0, css(vi, 0.55)); hg.addColorStop(0.5, css(vi, 0.18)); hg.addColorStop(1, css(vi, 0));
  E.fillStyle = hg; E.fillRect(-65, -65, 130, 130);
  // golden rays
  P.radial(16, (i) => {
    const long = i % 2 === 0, r1 = long ? 64.4 : 59;
    const ray = poly([[0, -r1], [long ? 2.2 : 1.6, -50], [0, -46], [long ? -2.2 : -1.6, -50]]);
    goldPlate(P, ray, { h: 0.55, bev: 0.6, ao: 0, c: long ? GOLD.base : GOLD.dark, gloss: 0 });
    if (long) P.eline(line([[0, -52], [0, -61]]), GOLD.ether, 0.35, { a: false });
  });
  // outer gold ring with engraved notches
  const outer = ring(0, 0, 44, 56);
  goldPlate(P, outer, { h: 0.72, bev: 2.4, edge: 0.4, gloss: 0.32 });
  P.seam(new Shape().circle(0, 0, 50), { w: 0.5, a: 0.35, hi: 0.3 });
  P.radial(24, (i) => {
    P.seam(line([[0, -51.6], [0, -54.6]]), { w: 0.45, a: 0.45, hi: 0.35 });
    if (i % 3 === 0) { goldPlate(P, circ(0, -47.2, 1.5), { c: GOLD.light, h: 0.82, bev: 0.6, ao: 0.3 }); }
  }, rad(7.5));
  P.radial(4, () => {
    const gem = poly([[0, -57.5], [3.4, -53.4], [0, -49.2], [-3.4, -53.4]]);
    goldPlate(P, poly([[0, -59.6], [5.2, -53.4], [0, -47.4], [-5.2, -53.4]], 0.6), { c: GOLD.light, h: 0.8, bev: 0.8 });
    P.glow(gem, vi, { core: 0.6, h: 0.85 });
  });
  // white enamel band
  P.plate(ring(0, 0, 41, 44.2), GOLD.pearl, { m: 'white', h: 0.7, bev: 0.8, ao: 0.4, gloss: 0.3 });
  // sclera: pearl sphere
  const scl = circ(0, 0, 41);
  P.ao(scl, 0.4, 1.6, 0.5);
  const sg = A.createRadialGradient(-12, -14, 4, 0, 0, 41);
  sg.addColorStop(0, css([252, 250, 255])); sg.addColorStop(0.55, css([226, 220, 238])); sg.addColorStop(0.85, css([176, 164, 200])); sg.addColorStop(1, css([120, 104, 150]));
  A.fillStyle = sg; A.fill(scl.p);
  P.occlude(scl);
  P.rel(scl, 0.8, 20, 0.4);
  // fine violet filigree on the sclera
  P.save(); P.clip(scl);
  for (let i = 0; i < 14; i++) {
    const a = (i / 14) * TAU + 0.2, rng = P.rng;
    const s = new Shape().M(Math.cos(a) * 40, Math.sin(a) * 40).Q(Math.cos(a + 0.12) * 36, Math.sin(a + 0.12) * 36, Math.cos(a + (rng() - 0.5) * 0.2) * 32.5, Math.sin(a + (rng() - 0.5) * 0.2) * 32.5);
    A.save(); A.strokeStyle = 'rgba(150,90,220,0.35)'; A.lineWidth = 0.5; A.lineCap = 'round'; A.stroke(s.p); A.restore();
  }
  P.restore();
  // iris
  const iris = circ(0, 0, 30.5);
  P.ao(iris, 0.5, 1.4, 0.3);
  const ig = A.createRadialGradient(0, 0, 10, 0, 0, 30.5);
  ig.addColorStop(0, css([90, 40, 160])); ig.addColorStop(0.4, css([170, 110, 60])); ig.addColorStop(0.75, css([214, 160, 76])); ig.addColorStop(1, css([60, 30, 100]));
  A.fillStyle = ig; A.fill(iris.p);
  const ie = E.createRadialGradient(0, 0, 11, 0, 0, 30.5);
  ie.addColorStop(0, css(vi, 0.9)); ie.addColorStop(0.3, css([200, 110, 255], 0.55)); ie.addColorStop(0.6, css([255, 170, 70], 0.32)); ie.addColorStop(0.85, css([200, 120, 40], 0.18)); ie.addColorStop(1, css([90, 30, 160], 0.3));
  E.fillStyle = ie; E.fill(iris.p);
  P.save(); P.clip(iris);
  const rng = P.rng;
  for (const c of [A, E]) { c.save(); c.lineCap = 'round'; }
  for (let i = 0; i < 110; i++) {
    const a = (i / 110) * TAU + rng() * 0.03, r0 = 12 + rng() * 3, r1 = 27 + rng() * 3.5, bend = (rng() - 0.5) * 0.25;
    const col = rng() < 0.55 ? [255, 214, 130] : [200, 150, 255];
    const s = new Path2D(); s.moveTo(Math.cos(a) * r0, Math.sin(a) * r0); s.quadraticCurveTo(Math.cos(a + bend) * (r0 + r1) / 2, Math.sin(a + bend) * (r0 + r1) / 2, Math.cos(a + bend * 0.5) * r1, Math.sin(a + bend * 0.5) * r1);
    A.strokeStyle = css(col, 0.55); A.lineWidth = 0.42; A.stroke(s);
    E.strokeStyle = css(col, 0.32); E.lineWidth = 0.3; E.stroke(s);
  }
  for (const c of [A, E]) c.restore();
  P.inner(iris, 'rgba(30,10,60,0.75)', 2.6);
  P.inner(iris, 'rgba(20,0,40,0.6)', 2.6, E);
  P.restore();
  P.rel(iris, 0.86, 6, 0.75);
  // pupil: a violet void with a bright horizon
  const pup = circ(0, 0, 12);
  const pg = A.createRadialGradient(0, 0, 0, 0, 0, 12);
  pg.addColorStop(0, css([6, 2, 14])); pg.addColorStop(0.75, css([22, 8, 44])); pg.addColorStop(1, css([90, 50, 170]));
  A.fillStyle = pg; A.fill(pup.p);
  const pe = E.createRadialGradient(0, 0, 0, 0, 0, 12.8);
  pe.addColorStop(0, 'rgb(0,0,0)'); pe.addColorStop(0.78, 'rgb(10,0,24)'); pe.addColorStop(0.92, css(mix(vi, WHITE, 0.55))); pe.addColorStop(1, css(vi, 0.6));
  E.fillStyle = pe; E.beginPath(); E.arc(0, 0, 12.8, 0, TAU); E.fill();
  P.R.fillStyle = gray(0.62); P.R.fill(pup.p);
  for (let i = 0; i < 16; i++) {
    const a = rng() * TAU, d = Math.sqrt(rng()) * 8.5, s = rng() < 0.2 ? 0.45 : 0.22;
    dot(P, Math.cos(a) * d, Math.sin(a) * d, s, [230, 220, 255], 0.9);
  }
  // cornea highlights
  A.save(); A.clip(scl.p);
  const hl = A.createRadialGradient(-14, -16, 0, -14, -16, 22);
  hl.addColorStop(0, 'rgba(255,255,255,0.45)'); hl.addColorStop(1, 'rgba(255,255,255,0)');
  A.fillStyle = hl; A.fillRect(-41, -41, 82, 82);
  A.fillStyle = 'rgba(255,255,255,0.92)'; A.beginPath(); A.ellipse(-11, -15, 5, 2.6, -0.6, 0, TAU); A.fill();
  A.beginPath(); A.arc(8.5, 9.5, 1.2, 0, TAU); A.fill();
  A.strokeStyle = 'rgba(255,255,255,0.35)'; A.lineWidth = 1.1; A.beginPath(); A.arc(0, 0, 36.5, rad(200), rad(262)); A.stroke();
  A.restore();
});

def('boss5_petale', 60, 110, (P) => {
  const { A } = P;
  const vi = GOLD.violet;
  const blade = new Shape().M(0, -54.6).C(6, -42, 21, -22, 22.5, -2).C(23.5, 14, 14, 30, 6.5, 44).L(5.4, 50).L(-5.4, 50).L(-6.5, 44).C(-14, 30, -23.5, 14, -22.5, -2).C(-21, -22, -6, -42, 0, -54.6).Z();
  goldPlate(P, blade, { h: 0.66, bev: 5, edge: 0.25, gloss: 0.3, hi: 0.75 });
  // white enamel inlay
  const inlay = new Shape().M(0, -44).C(4.6, -34, 15.4, -18, 16.4, -2).C(17, 12, 10.4, 25, 4.4, 36).L(0, 39).L(-4.4, 36).C(-10.4, 25, -17, 12, -16.4, -2).C(-15.4, -18, -4.6, -34, 0, -44).Z();
  P.plate(inlay, GOLD.pearl, { m: 'white', h: 0.72, bev: 2.4, ao: 0.5, gloss: 0.35, rw: 0.4 });
  // gold veins on the enamel
  for (const sgn of [-1, 1]) {
    for (let i = 0; i < 5; i++) {
      const y = -30 + i * 12;
      const v = new Shape().M(sgn * 1.4, y + 2).Q(sgn * 8, y - 1, sgn * (12 - Math.abs(i - 2) * 1.6), y - 7);
      pipe(P, v, 0.9, GOLD.base, { h: 0.78 });
    }
  }
  // violet energy channel along the midrib
  const mid = sym([[0, -43], [1.6, -36, 0.6], [2.0, 20, 0.8], [1.2, 36, 0.6], [0, 40]]);
  P.recess(mid, [30, 16, 50], { h: 0.5 });
  P.glow(sym([[0, -40], [0.8, -34, 0.3], [1.0, 20, 0.4], [0.6, 35, 0.3], [0, 37]]), vi, { core: 0.65, h: 0.55 });
  // edge filigree
  P.seam(new Shape().M(0, -50).C(5.4, -39, 19, -21, 20.2, -2).C(21, 13, 12.6, 28, 5.6, 42), { w: 0.35, a: 0.4, hi: 0.4 });
  P.seam(new Shape().M(0, -50).C(-5.4, -39, -19, -21, -20.2, -2).C(-21, 13, -12.6, 28, -5.6, 42), { w: 0.35, a: 0.4, hi: 0.4 });
  // base collar with a gem
  const col = sym([[0, 39.5], [8, 40.2, 1.4], [9.4, 46, 1.4], [7, 53.4, 1.2], [0, 54.4]]);
  goldPlate(P, col, { c: GOLD.dark, h: 0.75, bev: 1.4 });
  goldPlate(P, rrect(-8.2, 45.6, 16.4, 2.2, 0.8), { c: GOLD.light, h: 0.8, bev: 0.5 });
  eye(P, 0, 50.2, 2.3, vi, { socket: false, blades: 0, h: 0.9 });
  A.save(); A.clip(blade.p); A.strokeStyle = 'rgba(255,250,230,0.7)'; A.lineWidth = 0.5;
  A.beginPath(); A.moveTo(-1, -52); A.bezierCurveTo(-6, -40, -19, -22, -20.6, -4); A.stroke(); A.restore();
});
// ===== shared helpers for sectors 6–10

// the normal of a flat facet through three [x, y, z] points (z toward the viewer, world units) and its key-light terms
function facetLight(a, b, c) {
  const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
  let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  if (nz < 0) { nx = -nx; ny = -ny; nz = -nz; }
  const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
  const d = Math.max(0, nx * L3[0] + ny * L3[1] + nz * L3[2]);
  const hx = L3[0], hy = L3[1], hz = L3[2] + 1, hl = Math.hypot(hx, hy, hz);
  return { nx, ny, nz, d, s: Math.max(0, (nx * hx + ny * hy + nz * hz) / hl) };
}

// a craggy closed outline: radius as a function of the angle (harmonics and flat cleavage planes), max R0
function craggy(rng, R0, irr = 0.12, ncut = 4) {
  const harm = [];
  for (let k = 2; k <= 7; k++) harm.push([k, ((rng() * 0.6 + 0.4) * (rng() < 0.5 ? -1 : 1) * irr) / Math.pow(k, 0.9), rng() * TAU]);
  const cuts = [];
  for (let i = 0; i < ncut; i++) cuts.push([rng() * TAU, lerp(0.84, 0.95, rng())]);
  const raw = (th) => { let r = 1; for (const [k, a, ph] of harm) r += a * Math.cos(k * th + ph); for (const [phi, c] of cuts) { const cc = Math.cos(th - phi); if (cc > 0.05) r = Math.min(r, c / cc); } return r; };
  let mx = 0; for (let i = 0; i < 360; i++) mx = Math.max(mx, raw((i / 360) * TAU));
  return (th) => (R0 * raw(th)) / mx;
}

// a low dome of facets: concentric rings of jittered vertices over `outline`, zipped into triangles
function domeMesh(rng, outline, counts, zmax, jit) {
  const n = counts.length, rings = [];
  for (let k = 0; k < n; k++) {
    const last = k === n - 1, ring = [];
    if (counts[k] === 1) ring.push({ x: 0, y: 0, z: zmax, f: 0, a: 0 });
    else {
      const a0 = rng() * TAU, cnt = counts[k];
      for (let i = 0; i < cnt; i++) {
        const a = a0 + ((i + (rng() - 0.5) * (last ? 0.45 : 0.6)) / cnt) * TAU;
        const f = last ? 1 : (k / (n - 1)) * lerp(0.9, 1.08, rng());
        const r = f * outline(a);
        ring.push({ x: Math.cos(a) * r, y: Math.sin(a) * r, z: zmax * Math.sqrt(Math.max(0, 1 - f * f)) + (last ? 0 : (rng() - 0.5) * jit), f, a: ((a % TAU) + TAU) % TAU });
      }
      ring.sort((p, q) => p.a - q.a);
    }
    rings.push(ring);
  }
  const tris = [];
  for (let k = 0; k < n - 1; k++) {
    const IA = rings[k], OB = rings[k + 1];
    if (IA.length === 1) { for (let j = 0; j < OB.length; j++) tris.push([IA[0], OB[j], OB[(j + 1) % OB.length]]); continue; }
    const base = IA[0].a, step = TAU / OB.length;
    const rel = (p) => { let d = (((p.a - base) % TAU) + TAU) % TAU; if (d >= TAU - step * 0.5) d -= TAU; return d; };
    const Bs = OB.map((p) => [rel(p), p]).sort((u, v) => u[0] - v[0]);
    const UA = IA.map((p) => (((p.a - base) % TAU) + TAU) % TAU); UA.push(TAU);
    const UB = Bs.map((u) => u[0]); UB.push(UB[0] + TAU);
    const gA = (i) => IA[i % IA.length], gB = (j) => Bs[j % Bs.length][1];
    let i = 0, j = 0;
    while (i < IA.length || j < Bs.length) {
      if (j >= Bs.length || (i < IA.length && UA[i + 1] <= UB[j + 1])) { tris.push([gA(i), gA(i + 1), gB(j)]); i++; }
      else { tris.push([gA(i), gB(j + 1), gB(j)]); j++; }
    }
  }
  return { rings, tris };
}

// copies what is drawn inside the world box [x0, y0, x1, y1] to n − 1 positions turned around the sprite centre:
// for a part that spins in the game (its baked light turns with it there anyway), drawn once instead of n times
function radialCopy(P, box, n) {
  const m = P.m;
  for (const [ctx, s, op] of [[P.A, 1, 'source-over'], [P.E, 1, 'lighter'], [P.R, P.rs, 'source-over']]) {
    const k = m[0] * s, cx = m[4] * s, cy = m[5] * s;
    const X0 = Math.floor(cx + box[0] * k), Y0 = Math.floor(cy + box[1] * k);
    const W = Math.ceil((box[2] - box[0]) * k) + 2, H = Math.ceil((box[3] - box[1]) * k) + 2;
    const t = makeCanvas(W, H);
    t.getContext('2d').drawImage(ctx.canvas, X0, Y0, W, H, 0, 0, W, H);
    ctx.save(); ctx.globalCompositeOperation = op; ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    for (let i = 1; i < n; i++) { const a = (i / n) * TAU, c = Math.cos(a), sn = Math.sin(a); ctx.setTransform(c, sn, -sn, c, cx, cy); ctx.drawImage(t, X0 - cx, Y0 - cy); }
    ctx.restore();
  }
}

// darkens the relief all along the inside of a shape's edge (a rounded rim on a large flat-topped mass)
function reliefRim(P, sh, a, blur) {
  const R = P.R, k = P.k() * P.rs;
  R.save(); R.clip(sh.p, sh.rule);
  shadowOnly(R, P.mR(), `rgba(0,0,0,${a})`, blur * k, 0, 0, (c) => c.fill(sh.inv, 'evenodd'));
  R.restore();
}

// a glowing line whose width tapers from w0 to w1 along the polyline
function taper(P, pts, col, w0, w1, o = {}) {
  const n = Math.min(3, pts.length - 1);
  for (let k = 0; k < n; k++) {
    const i0 = Math.floor(((pts.length - 1) * k) / n), i1 = Math.floor(((pts.length - 1) * (k + 1)) / n);
    P.eline(line(pts.slice(i0, i1 + 1)), col, lerp(w0, w1, n > 1 ? k / (n - 1) : 0), { core: o.core ?? 0.7, cw: o.cw, h: o.h, a: o.a });
  }
}

// ===== sector 6 boss "La Comète": the nucleus of the comet Hespéra (faceted ice and dark rock; cyan, white, deep blue)

const ICE = { deep: [22, 46, 98], mid: [70, 134, 196], pale: [186, 224, 248], white: [236, 247, 255], rock: [70, 70, 84], rockD: [34, 35, 46], glow: [40, 214, 255], core: [200, 250, 255] };

def('boss6_noyau', 150, 150, (P) => {
  const { A, E, R } = P, rng = P.rng, N = P.noise;
  const base = craggy(rng, 72.8, 0.12, 3);
  const dips = [];
  for (let i = 0; i < 5; i++) dips.push([rad(i * 72 + 20) + (rng() - 0.5) * 0.6, lerp(0.06, 0.12, rng()), lerp(0.1, 0.2, rng())]);
  const out = (th) => { let r = base(th); for (const [a, d, w] of dips) { const dd = Math.atan2(Math.sin(th - a), Math.cos(th - a)); r *= 1 - d * Math.exp(-(dd * dd) / (w * w)); } return r; };
  const ZM = 46;
  const { rings, tris } = domeMesh(rng, out, [1, 7, 12, 18, 24, 31, 40], ZM, 7);
  const rim = rings[rings.length - 1];
  const sil = poly(rim.map((p) => [p.x, p.y]));
  A.fillStyle = css(ICE.deep); A.fill(sil.p);
  R.fillStyle = gray(0.32); R.fill(sil.p);
  // ---- the heart: a geode of glowing crystals under clear ice
  const cav = smoothShape(Array.from({ length: 9 }, (_, i) => { const a = (i / 9) * TAU, r = 23 + (rng() - 0.5) * 5; return [Math.cos(a) * r, Math.sin(a) * r - 1]; }), 1);
  A.fillStyle = css([8, 22, 52]); A.fill(cav.p);
  const hg = E.createRadialGradient(0, -1, 0, 0, -1, 30);
  hg.addColorStop(0, css(mix(ICE.glow, WHITE, 0.6))); hg.addColorStop(0.25, css(ICE.glow, 0.75)); hg.addColorStop(0.6, css(ICE.glow, 0.32)); hg.addColorStop(1, css(ICE.glow, 0));
  E.fillStyle = hg; E.beginPath(); E.arc(0, -1, 30, 0, TAU); E.fill();
  for (let i = 0; i < 8; i++) {
    const a = rad(-100 + i * 45) + (rng() - 0.5) * 0.35, l = lerp(12, 19, rng());
    crystal(P, Math.cos(a) * 2.5, -1 + Math.sin(a) * 2.5, a + Math.PI / 2, l, l * lerp(0.22, 0.3, rng()), mix(ICE.glow, [160, 236, 255], rng() * 0.6));
  }
  for (let i = 0; i < 5; i++) {
    const a = rad(-70 + i * 72) + (rng() - 0.5) * 0.4, l = lerp(7, 10, rng());
    crystal(P, Math.cos(a) * 8, -1 + Math.sin(a) * 8, a + Math.PI / 2 + (rng() - 0.5) * 0.6, l, l * 0.3, [140, 230, 255]);
  }
  // ---- the facets: clear ice over the heart, blue-white ice, dark crusted rock
  const rockAt = (x, y, f) => f > 0.42 && N.fbm(x * 0.032 + 4, y * 0.032 - 2, 3) > 0.05;
  const seen = new Set();
  const edgesLater = [], grit = [new Shape(), new Shape()], relief = new Map(), glint = new Map(), rockSh = new Shape();
  A.save(); A.lineWidth = 0.3; A.lineJoin = 'round';
  for (const t of tris) {
    const [a, b, c] = t;
    const cx = (a.x + b.x + c.x) / 3, cy = (a.y + b.y + c.y) / 3, f = (a.f + b.f + c.f) / 3;
    const L = facetLight([a.x, a.y, a.z], [b.x, b.y, b.z], [c.x, c.y, c.z]);
    const sh = poly([[a.x, a.y], [b.x, b.y], [c.x, c.y]]);
    const rock = rockAt(cx, cy, f);
    const clear = smooth(0.42, 0.18, f);
    const tone = N.n2(cx * 0.09 + 7, cy * 0.09) * 0.5;
    let col, al = 1;
    if (rock) {
      col = mix(ICE.rockD, ICE.rock, clamp(0.08 + L.d * 1.05 + tone * 0.3));
      col = mix(col, [118, 100, 90], clamp(tone + 0.25) * 0.3);
    } else {
      col = mix(ICE.deep, ICE.pale, clamp(0.06 + L.d * 1.08 + tone * 0.25));
      col = mix(col, WHITE, Math.pow(L.s, 16) * 0.8);
      col = mix(col, [150, 232, 255], clear * 0.5);
      al = lerp(1, 0.34, clear);
    }
    A.globalAlpha = al; A.fillStyle = css(col); A.fill(sh.p); if (al > 0.9) { A.strokeStyle = A.fillStyle; A.stroke(sh.p); } A.globalAlpha = 1;
    if (clear > 0.02) {
      // a glint along the lit edge of each clear facet
      A.save(); A.clip(sh.p); A.globalAlpha = clear * 0.5;
      const g = A.createLinearGradient(cx + L3[0] * 6, cy + L3[1] * 6, cx, cy);
      g.addColorStop(0, 'rgba(255,255,255,0.9)'); g.addColorStop(1, 'rgba(255,255,255,0)');
      A.fillStyle = g; A.fill(sh.p); A.restore();
    }
    const z = (a.z + b.z + c.z) / 3 / (ZM + 4);
    const hk = Math.round((0.3 + z * 0.52 + (rock ? 0.05 : 0)) * 64);
    if (!relief.has(hk)) relief.set(hk, new Shape()); relief.get(hk).poly([[a.x, a.y], [b.x, b.y], [c.x, c.y]]);
    if (rock) rockSh.poly([[a.x, a.y], [b.x, b.y], [c.x, c.y]]);
    else if (clear < 0.98) {
      const ek = Math.round((0.03 + 0.12 * smooth(0.7, 0.3, f)) * (0.3 + 0.7 * L.d) * 100);
      if (!glint.has(ek)) glint.set(ek, new Shape()); glint.get(ek).poly([[a.x, a.y], [b.x, b.y], [c.x, c.y]]);
    }
    for (const [p, q] of [[a, b], [b, c], [c, a]]) {
      const key = p.x < q.x || (p.x === q.x && p.y < q.y) ? `${p.x},${p.y},${q.x},${q.y}` : `${q.x},${q.y},${p.x},${p.y}`;
      if (seen.has(key)) continue; seen.add(key);
      edgesLater.push([p, q, rock, clear]);
    }
    if (rock) {
      for (let i = 0; i < 8; i++) {
        const u = rng(), v = rng() * (1 - u), x = a.x + (b.x - a.x) * u + (c.x - a.x) * v, y = a.y + (b.y - a.y) * u + (c.y - a.y) * v;
        grit[rng() < 0.5 ? 0 : 1].circle(x, y, lerp(0.25, 0.7, rng()));
      }
    }
  }
  A.restore();
  R.save(); R.lineWidth = 0.3; R.lineJoin = 'round';
  for (const [hk, sh] of relief) { R.fillStyle = R.strokeStyle = gray(hk / 64); R.fill(sh.p); R.stroke(sh.p); }
  R.restore();
  E.fillStyle = '#000'; E.fill(rockSh.p);
  E.save(); E.globalCompositeOperation = 'lighter';
  for (const [ek, sh] of glint) { E.fillStyle = css(ICE.glow, ek / 100); E.fill(sh.p); }
  E.restore();
  A.fillStyle = 'rgba(210,230,250,0.45)'; A.fill(grit[0].p); A.fillStyle = 'rgba(0,0,0,0.35)'; A.fill(grit[1].p);
  // crisp facet edges: bright on ice, dark on the crust; over the heart they also cut the glow
  const eA = new Map(), eE = new Map();
  for (const [p, q, rock, clear] of edgesLater) {
    const ka = rock ? -1 : Math.round(clear * 4);
    if (!eA.has(ka)) eA.set(ka, new Shape()); eA.get(ka).M(p.x, p.y).L(q.x, q.y);
    if (clear > 0.05) { const ke = Math.round(clear * 4); if (!eE.has(ke)) eE.set(ke, new Shape()); eE.get(ke).M(p.x, p.y).L(q.x, q.y); }
  }
  A.save(); A.lineCap = 'round';
  for (const [ka, sh] of eA) { A.strokeStyle = ka < 0 ? 'rgba(8,8,16,0.28)' : `rgba(236,250,255,${0.12 + 0.1 * ka})`; A.lineWidth = ka < 0 ? 0.4 : 0.3; A.stroke(sh.p); }
  A.restore();
  E.save(); E.lineWidth = 0.45;
  for (const [ke, sh] of eE) { E.strokeStyle = `rgba(0,0,0,${0.1 * ke})`; E.stroke(sh.p); }
  E.restore();
  // ---- glowing cracks from the heart, along facet edges
  const adj = new Map();
  for (const t of tris) for (let i = 0; i < 3; i++) { const p = t[i], q = t[(i + 1) % 3]; if (!adj.has(p)) adj.set(p, new Set()); if (!adj.has(q)) adj.set(q, new Set()); adj.get(p).add(q); adj.get(q).add(p); }
  const starts = rings[2];
  for (let s = 0; s < starts.length; s += 2) {
    let v = starts[s];
    const path = [[v.x * 0.75, v.y * 0.75], [v.x, v.y]];
    const lim = s % 4 ? 0.97 : 0.8;
    for (let step = 0; step < 7 && v.f < lim; step++) {
      const nb = [...adj.get(v)].filter((u) => u.f > v.f + 0.04).sort((u, w) => w.f - u.f);
      if (!nb.length) break;
      const nx = nb[Math.min(nb.length - 1, rng() < 0.55 ? 0 : 1)];
      path.push([(v.x + nx.x) / 2 + (rng() - 0.5) * 2.2, (v.y + nx.y) / 2 + (rng() - 0.5) * 2.2], [nx.x, nx.y]); v = nx;
    }
    E.save(); E.globalCompositeOperation = 'lighter'; E.strokeStyle = css(ICE.glow, 0.22); E.lineWidth = 4.5; E.lineCap = 'round'; E.lineJoin = 'round'; E.stroke(line(path).p); E.restore();
    taper(P, path, ICE.glow, 1.6, 0.45, { core: 0.75, h: 0.22 });
    if (path.length > 5) {
      const p0 = path[4], a = Math.atan2(p0[1], p0[0]) + (rng() < 0.5 ? -0.8 : 0.8);
      taper(P, [p0, [p0[0] + Math.cos(a) * 5, p0[1] + Math.sin(a) * 5], [p0[0] + Math.cos(a + 0.35) * 10, p0[1] + Math.sin(a + 0.35) * 10]], ICE.glow, 0.8, 0.3, { core: 0.6, h: 0.26 });
    }
  }
  // ---- frost rim
  P.inner(sil, 'rgba(228,248,255,0.85)', 3.4);
  P.rim(sil, 0.75, 0.4, 0.7);
  reliefRim(P, sil, 0.6, 4.5);
  E.save(); E.clip(sil.p); E.globalCompositeOperation = 'lighter';
  shadowOnly(E, P.m, css(ICE.glow, 0.3), 2.4 * P.k(), 0, 0, (c) => c.fill(sil.inv, 'evenodd'));
  E.restore();
  // frost needles on the outline
  for (let i = 0; i < rim.length; i++) {
    if (rng() < 0.45) continue;
    const p = rim[i], a = Math.atan2(p.y, p.x) + (rng() - 0.5) * 0.5, l = lerp(1.6, 3.2, rng());
    const nd = poly([[p.x + Math.cos(a + 1.57) * 0.7, p.y + Math.sin(a + 1.57) * 0.7], [p.x + Math.cos(a) * l * 0.6, p.y + Math.sin(a) * l * 0.6], [p.x - Math.cos(a + 1.57) * 0.7, p.y - Math.sin(a + 1.57) * 0.7], [p.x - Math.cos(a) * l, p.y - Math.sin(a) * l]]);
    A.fillStyle = 'rgba(240,252,255,0.9)'; A.fill(nd.p); R.fillStyle = gray(0.5); R.fill(nd.p);
  }
  for (let i = 0; i < 11; i++) {
    const th = rad(150 + (i - 5) * 14) + (rng() - 0.5) * 0.15, r = out(th) * lerp(0.84, 0.94, rng());
    sparkle(P, Math.cos(th) * r, Math.sin(th) * r, lerp(1.1, 2.4, rng()), 0.85);
  }
  // outgassing vents on the crust
  for (const th of [rad(28), rad(118), rad(232), rad(305)]) {
    const r = out(th) * 0.66, x = Math.cos(th) * r, y = Math.sin(th) * r;
    A.fillStyle = 'rgba(0,0,0,0.55)'; A.beginPath(); A.arc(x + 0.3, y + 0.4, 1.6, 0, TAU); A.fill();
    dot(P, x, y, 2.6, [170, 240, 255], 0.9);
  }
  // the heart's core, seen through the ice
  dot(P, 0, -1, 3.6, [235, 255, 255]);
  sparkle(P, 0, -1, 6.5, 0.9);
});

def('boss6_eclat', 40, 80, (P) => {
  const { A, E, R } = P;
  // a crystal spike: facets between ridge lines, the broken base at the top, the tip at the bottom (+y)
  const tip = [0.4, 39.4];
  const edgeR = [[1.5, -37.6], [5, -35.2], [8.4, -37.8], [11.6, -32.6], [14.6, -20], [14.9, -9], [12.2, 7], [6.4, 25]];
  const edgeL = [[-2.6, -34.6], [-7.4, -37.4], [-12.6, -29.6], [-15, -15], [-13.4, 1], [-7.6, 21.5]];
  const ridgeC = [[0.6, -35], [2.4, -10], [1.6, 12]];
  const ridgeR = [[10.2, -32.4], [9.6, -6], [6.6, 14]];
  const ridgeL = [[-11.4, -29], [-8.6, -4], [-5.4, 13]];
  const facets = [
    [...edgeR.slice(3), tip, ...ridgeR.slice().reverse()],
    [edgeR[0], edgeR[1], edgeR[2], edgeR[3], ...ridgeR, tip, ...ridgeC.slice().reverse()],
    [...ridgeC, tip, ...ridgeL.slice().reverse(), edgeL[0]],
    [...ridgeL, tip, ...edgeL.slice(2).reverse(), edgeL[1], edgeL[0]],
  ];
  const outline = poly([...edgeR, tip, ...edgeL.slice().reverse()]);
  // the light inside the crystal, strongest toward the tip
  const ge = E.createLinearGradient(0, -38, 0, 40);
  ge.addColorStop(0, css(ICE.glow, 0.12)); ge.addColorStop(0.5, css(ICE.glow, 0.22)); ge.addColorStop(0.82, css(ICE.glow, 0.55)); ge.addColorStop(1, css(mix(ICE.glow, WHITE, 0.6)));
  E.fillStyle = ge; E.fill(outline.p);
  const lit = [0.22, 0.45, 0.98, 0.7];
  facets.forEach((pts, i) => {
    const sh = poly(pts), l = lit[i];
    const g = A.createLinearGradient(0, -38, 0, 40);
    const c0 = mix(ICE.deep, ICE.pale, l), c1 = mix(mix(ICE.mid, ICE.pale, l), WHITE, 0.35);
    g.addColorStop(0, css(mix(c0, WHITE, 0.2), 0.9)); g.addColorStop(0.45, css(c0, 0.84)); g.addColorStop(1, css(c1, 0.94));
    A.fillStyle = g; A.fill(sh.p);
    R.fillStyle = gray(0.5 + l * 0.25); R.fill(sh.p);
    E.save(); E.globalCompositeOperation = 'lighter'; E.fillStyle = css(ICE.glow, 0.1 * l); E.fill(sh.p); E.restore();
    P.inner(sh, `rgba(255,255,255,${0.12 + 0.25 * l})`, 1.4);
  });
  // refraction streaks inside
  P.save(); P.clip(outline);
  for (const [x0, y0, x1, y1, a] of [[-7, -20, -3, 18, 0.45], [6, -24, 4, 10, 0.3], [-10, -8, -6, 6, 0.35], [11, -14, 8.5, 2, 0.25]]) {
    A.save(); A.strokeStyle = `rgba(240,252,255,${a})`; A.lineWidth = 0.55; A.lineCap = 'round'; A.beginPath(); A.moveTo(x0, y0); A.lineTo(x1, y1); A.stroke(); A.restore();
  }
  P.restore();
  // glowing ridges and edges
  P.eline(line([...ridgeC, tip]), [170, 245, 255], 1.1, { core: 0.85, h: 0.85 });
  P.eline(line([...ridgeR, tip]), ICE.glow, 0.45, { core: 0.45, h: 0.7 });
  P.eline(line([...ridgeL, tip]), ICE.glow, 0.55, { core: 0.6, h: 0.72 });
  P.save(); P.clip(outline);
  P.eline(line([...edgeR.slice(3), tip, ...edgeL.slice(2).reverse()]), ICE.glow, 1.1, { core: 0.5 });
  P.restore();
  P.rim(outline, 0.75, 0.3, 0.5);
  // the broken base: frosted, white, rough
  const brk = poly([[-7.4, -37.4], [-2.6, -34.6], [0.6, -35], [1.5, -37.6], [5, -35.2], [8.4, -37.8], [11.6, -32.6], [10.2, -32.4], [6, -31.4], [2, -32.2], [-3, -31.2], [-8, -32.6], [-12.6, -29.6]]);
  P.plate(brk, [214, 236, 250], { m: 'white', h: 0.62, bev: 0.6, ao: 0.2, hi: 0.6, lo: 0.25 });
  for (const [x, y, r] of [[-5, -34.2, 1.4], [3, -34.6, 1.6], [8.5, -34.4, 1.1], [-9.5, -32, 1.0]]) sparkle(P, x, y, r, 0.8);
  // the white-hot tip
  dot(P, tip[0], tip[1] - 2.4, 2.8, [230, 255, 255]);
  sparkle(P, tip[0], tip[1] - 2.8, 3.0, 0.9);
});
// ===== sector 7 boss "Le Titan": a furnace war-machine of the foundries of Vulcain (black iron, copper, molten orange)
// The hammer arms attach to the shoulder sockets at (±78, −10) from the torso centre.

const IRON = { k: [27, 24, 24], d: [42, 37, 36], base: [62, 55, 52], l: [92, 83, 78], rust: [112, 60, 34] };
const COPPER = [178, 104, 58], BRASS = [192, 152, 78];
const MOLT = { red: [255, 42, 8], orange: [255, 106, 16], amber: [255, 166, 54], white: [255, 242, 214] };

const iron = (P, sh, c, o = {}) => P.plate(sh, c, { m: 'gun', hi: 0.38, lo: 0.45, ...o });
// a seam that glows dull red with heat
function heatSeam(P, sh, w = 0.5, col = MOLT.red) {
  P.seam(sh, { w: w * 1.2, a: 0.6 });
  P.eline(sh, shade(col, 0.8), w * 0.6, { core: 0.25, h: 0.3 });
}
// molten glow filling a cavity: white core, amber, orange, red rim (elliptic when sy < 1), brighter blobs
function molten(P, sh, cx, cy, r, o = {}) {
  const { A, E, R } = P, sy = o.sy || 1;
  const fill = (ctx, g) => { ctx.save(); ctx.clip(sh.p, sh.rule); ctx.translate(cx, cy); ctx.scale(1, sy); ctx.fillStyle = g; ctx.fillRect(-r * 3, -r * 3 / sy, r * 6, (r * 6) / sy); ctx.restore(); };
  const g = E.createRadialGradient(0, 0, 0, 0, 0, r);
  g.addColorStop(0, css(MOLT.white)); g.addColorStop(0.16, css(mix(MOLT.amber, WHITE, 0.45))); g.addColorStop(0.45, css(MOLT.amber)); g.addColorStop(0.72, css(MOLT.orange)); g.addColorStop(1, css(shade(MOLT.red, 0.7)));
  fill(E, g);
  const ga = A.createRadialGradient(0, 0, 0, 0, 0, r);
  ga.addColorStop(0, css([255, 236, 200])); ga.addColorStop(0.5, css([255, 150, 60])); ga.addColorStop(1, css([150, 40, 12]));
  fill(A, ga);
  R.fillStyle = gray(o.h ?? 0.22); R.fill(sh.p, sh.rule);
  hotspots(P, cx, cy, r * 0.8, o.spots ?? 5);
}
// a round chimney stack seen from above, ember glow inside
function chimney(P, x, y, r) {
  iron(P, circ(x, y, r), IRON.base, { h: 0.75, bev: r * 0.25, gloss: 0.12 });
  P.plate(ring(x, y, r * 0.66, r * 0.86), COPPER, { m: 'gold', h: 0.82, bev: 0.7, ao: 0.3, hi: 0.5 });
  boltRing(P, x, y, r * 0.93, 12, 0.42);
  const inside = circ(x, y, r * 0.66);
  P.recess(inside, IRON.k, { h: 0.25, lo: 0.85, rw: 1 });
  molten(P, circ(x, y, r * 0.55), x, y + r * 0.05, r * 0.6, { spots: 3, h: 0.2 });
  P.save(); P.clip(inside);
  const bars = new Shape(); for (let i = -2; i <= 2; i++) bars.rrect(x + i * r * 0.26 - 0.55, y - r, 1.1, r * 2, 0.3);
  iron(P, bars, IRON.d, { h: 0.45, bev: 0.3, ao: 0.55, hi: 0.25 });
  P.restore();
  P.inner(inside, 'rgba(0,0,0,0.55)', 1.6);
}

def('boss7_corps', 200, 150, (P) => {
  const { A, E, R } = P, rng = P.rng;
  const sil = sym([[0, -73], [36, -73, 4], [50, -69, 4], [71, -67, 5], [81, -56, 4], [84, -37, 3], [96, -28, 5], [99.4, -10, 5], [96, 8, 5], [84, 18, 4], [68, 22, 3], [64, 42, 4], [56, 60, 4], [41, 72.5, 4], [0, 74]]);
  iron(P, sil, IRON.k, { h: 0.34, bev: 3, edge: 0.16, hi: 0.3, ao: 0 });
  // ---- back: intake grilles between the chimneys
  const back = sym([[0, -72], [36, -72, 3], [48, -67, 3], [47, -48, 3], [0, -46]]);
  iron(P, back, IRON.d, { h: 0.5, bev: 1.6 });
  P.vent(-30, -69, 60, 7, 12, { dir: 'v', glow: shade(MOLT.orange, 0.55) });
  P.sym(() => { P.vent(18, -59, 22, 8, 6, { dir: 'v' }); P.rivets([[3, -61], [44, -64], [44, -51], [4, -50]], 0.5); });
  // ---- chimneys on the top corners
  P.sym(() => {
    iron(P, poly([[46, -70, 3], [72, -67, 4], [80, -56, 4], [78, -44, 3], [50, -44, 3]]), IRON.base, { h: 0.55, bev: 1.8 });
    P.hazard(poly([[47, -48, 1], [77, -47, 1], [76, -44, 1], [49, -44, 1]]), { sw: 1.5, h: 0.6 });
    chimney(P, 62.5, -57, 10.5);
  });
  // ---- torso plates
  P.sym(() => {
    const pec = poly([[19, -46, 3], [62, -43, 4], [66, -20, 3], [64, 14, 3], [44, 16, 3], [21, 10, 3]]);
    iron(P, pec, IRON.base, { h: 0.62, bev: 2, edge: 0.3, gloss: 0.08 });
    iron(P, poly([[24, -41, 2], [58, -38.5, 2], [60, -20, 2], [26, -19, 2]]), IRON.l, { h: 0.68, bev: 1.2 });
    iron(P, poly([[26, -15, 2], [60, -16, 2], [59, 10, 2], [44, 12, 2], [27, 7, 2]]), IRON.l, { h: 0.68, bev: 1.2 });
    heatSeam(P, line([[24, -17], [61, -18]]), 0.7);
    heatSeam(P, line([[44, 13], [63, 12]]), 0.6);
    P.rivets([[27, -38.6], [55, -36.8], [28, -22], [57, -22.4], [29, -12.6], [57, -13.4], [29, 4.4], [43, 9.2]], 0.55);
    P.vent(30, -34, 9, 12, 5, { glow: shade(MOLT.red, 0.6) });
    P.vent(42, -34, 9, 12, 5, { glow: shade(MOLT.red, 0.6) });
    // copper pipe from the chimney down to the furnace
    pipe(P, new Shape().M(53, -46).L(67, -40).L(68, -22).Q(68, 12, 50, 20).L(44, 24), 3.2, COPPER, { h: 0.78 });
    for (const [x, y] of [[67.5, -31], [66.6, 0]]) P.plate(rrect(x - 2.6, y - 1.2, 5.2, 2.4, 0.6), BRASS, { m: 'gold', h: 0.84, bev: 0.4, ao: 0.4 });
    // pressure gauge
    P.plate(circ(34, 0, 5.2), BRASS, { m: 'gold', h: 0.8, bev: 1, gloss: 0.3 });
    P.recess(circ(34, 0, 3.8), [230, 220, 196], { h: 0.6, lo: 0.4, m: 'flat' });
    P.eline(line([[34, 0], [36.4, -2.2]]), MOLT.red, 0.45, { core: 0.3 });
    P.plate(circ(34, 0, 0.8), IRON.d, { m: 'gun', h: 0.85, bev: 0.3, ao: 0.2 });
  });
  // ---- the boiler in the middle of the chest
  const boil = sym([[0, -50], [15, -49, 4], [19, -38, 4], [19, 2, 4], [14, 9, 3], [0, 10]]);
  iron(P, boil, IRON.base, { h: 0.74, bev: 3, edge: 0.4, gloss: 0.14 });
  bands(P, boil, [-38, -24, -10], { w: 0.6, a: 0.6 });
  for (const y of [-38, -24, -10]) P.sym(() => P.rivets([[4, y], [10, y], [16, y]], 0.5));
  P.recess(rrect(-9, -47, 18, 6, 2), IRON.k, { h: 0.5, lo: 0.8 });
  P.glow(rrect(-7.5, -45.6, 15, 3.2, 1.4), MOLT.orange, { core: 0.6, h: 0.5 });
  P.plate(rrect(-4, -33, 8, 17, 2), COPPER, { m: 'gold', h: 0.82, bev: 0.8, ao: 0.4, gloss: 0.2 });
  for (const y of [-29, -24, -19]) P.seam(line([[-4, y], [4, y]]), { w: 0.45, a: 0.55, hi: 0.3 });
  // the brow and the two burning eyes of the Titan, above the furnace mouth
  const brow = sym([[0, -11], [17, -12, 2], [18.6, -6, 2], [16, 6, 2], [6, 7.5, 1], [0, 3.6]]);
  iron(P, brow, IRON.d, { h: 0.8, bev: 1.4, gloss: 0.1 });
  P.sym(() => {
    const slit = poly([[3.4, -2.6, 0.6], [15.6, -5.6, 0.8], [14.6, 0.6, 0.8], [5.4, 2.6, 0.6]]);
    P.recess(slit, IRON.k, { h: 0.5, lo: 0.9 });
    const eyeG = poly([[4.6, -1.8, 0.5], [14.6, -4.4, 0.6], [13.8, -0.2, 0.6], [6.0, 1.6, 0.5]]);
    P.glow(eyeG, MOLT.amber, { core: 0.85, cb: 1.6, h: 0.52 });
    P.seam(line([[1.4, -9.6], [16.8, -10.4]]), { w: 0.5, a: 0.5 });
  });
  // ---- shoulders and arm sockets
  P.sym(() => {
    const sh = poly([[62, -40, 3], [82, -38, 4], [96, -28, 5], [99.4, -10, 5], [96, 8, 5], [84, 18, 4], [64, 18, 3], [60, -10, 3]]);
    iron(P, sh, IRON.d, { h: 0.6, bev: 2.4, gloss: 0.08 });
    P.hazard(poly([[84, -36, 2], [95, -27, 2], [92, -24, 1], [82, -32, 1]]), { sw: 1.4, h: 0.66 });
    P.hazard(poly([[85, 15, 1], [95, 7, 2], [92, 4, 1], [83, 11, 1]]), { sw: 1.4, h: 0.66 });
    iron(P, circ(78, -10, 17.2), IRON.base, { h: 0.7, bev: 2.6, gloss: 0.15 });
    P.plate(ring(78, -10, 11.2, 14.6), COPPER, { m: 'gold', h: 0.8, bev: 1, ao: 0.4 });
    boltRing(P, 78, -10, 16, 16, 0.5);
    P.recess(circ(78, -10, 11.2), IRON.k, { h: 0.38, lo: 0.85 });
    P.glow(ring(78, -10, 9.0, 10.3), MOLT.orange, { core: 0.55, h: 0.4 });
    iron(P, circ(78, -10, 8.2), IRON.l, { h: 0.72, bev: 1.4 });
    boltRing(P, 78, -10, 5.6, 6, 0.5, 0.3);
    P.lamp(66.5, -32, 1.2, MOLT.red);
  });
  // ---- the furnace mouth
  const frame = sym([[0, 11], [41, 12, 4], [48, 20, 4], [47, 50, 4], [40, 64, 4], [0, 66]]);
  iron(P, frame, IRON.base, { h: 0.66, bev: 2.4, edge: 0.3, gloss: 0.1 });
  const mouth = sym([[0, 18], [33, 18.5, 3], [39, 24, 3], [38, 47, 3], [32, 58, 3], [0, 59.5]]);
  P.recess(mouth, IRON.k, { h: 0.2, lo: 0.9, rw: 1.4 });
  const fire = sym([[0, 20], [31.5, 20.5, 2.6], [36.6, 25, 2.6], [36, 46.5, 2.6], [30.6, 56.6, 2.6], [0, 58]]);
  molten(P, fire, 0, 42, 40, { sy: 0.7, spots: 8, h: 0.18 });
  P.save(); P.clip(mouth);
  const grille = new Shape(), glints = new Shape();
  for (let i = -3; i <= 3; i++) { const x = i * 9.4; grille.rrect(x - 1.9, 14, 3.8, 50, 1); glints.M(x + 1.9, 22).L(x + 1.9, 56); }
  iron(P, grille, IRON.d, { h: 0.5, bev: 0.8, ao: 0.6, hi: 0.3 });
  P.eline(glints, MOLT.amber, 0.5, { core: 0.6, a: true });
  iron(P, rrect(-40, 35, 80, 3.8, 1), IRON.d, { h: 0.52, bev: 0.8, ao: 0.6, hi: 0.3 });
  P.eline(line([[-38, 38.8], [38, 38.8]]), MOLT.amber, 0.5, { core: 0.6 });
  P.restore();
  P.inner(mouth, 'rgba(60,8,0,0.6)', 2.4);
  // heat on the frame around the mouth
  E.save(); E.globalCompositeOperation = 'lighter'; E.clip(frame.p);
  shadowOnly(E, P.m, css(MOLT.red, 0.85), 4 * P.k(), 0, 0, (c) => c.fill(mouth.p));
  E.restore();
  P.rivets([[-43, 16], [43, 16], [-44, 30], [44, 30], [-43.6, 46], [43.6, 46], [-37, 60], [37, 60]], 0.6);
  // the jaw: hazard-striped lower lip with teeth
  const jaw = sym([[0, 59], [32, 58.5, 2], [40, 64, 3], [41, 72.5, 3], [0, 74]]);
  iron(P, jaw, IRON.d, { h: 0.7, bev: 1.6 });
  P.hazard(sym([[0, 66], [34, 65.6, 1], [37.6, 70.4, 1], [0, 71.4]]), { sw: 2.2, h: 0.72 });
  const teeth = new Shape(); for (let i = -3; i <= 3; i++) teeth.poly([[i * 9.4 - 3, 58.5], [i * 9.4 + 3, 58.5], [i * 9.4, 63.4]], 0.3);
  iron(P, teeth, IRON.l, { m: 'steel', h: 0.8, bev: 0.5, ao: 0.5 });
  // ---- lower flanks
  P.sym(() => {
    iron(P, poly([[48, 20, 2], [64, 22, 3], [62, 42, 3], [55, 58, 3], [44, 60, 2], [48, 44, 2]]), IRON.base, { h: 0.6, bev: 1.6 });
    P.vent(52, 27, 7, 14, 5, { glow: shade(MOLT.orange, 0.5) });
    heatSeam(P, line([[49, 45], [60, 44]]), 0.6);
    P.lamp(53, 51, 1.1, MOLT.red);
  });
  // the whole machine runs hot: a dull red glow inside its edges
  E.save(); E.clip(sil.p); E.globalCompositeOperation = 'lighter';
  shadowOnly(E, P.m, css(MOLT.red, 0.42), 3.2 * P.k(), 0, 0, (c) => c.fill(sil.inv, 'evenodd'));
  E.restore();
  // embers on the hot parts
  for (let i = 0; i < 14; i++) {
    const x = (rng() - 0.5) * 90, y = lerp(16, 60, rng());
    if (Math.abs(x) > 40) continue;
    dot(P, x, y, lerp(0.5, 1.1, rng()), MOLT.amber, 0.9);
  }
});

def('boss7_marteau', 70, 140, (P) => {
  const { A, E, R } = P;
  const py = -58.8;        // the shoulder: pivot [0.5, 0.08]
  // ---- the arm: an iron beam between two hydraulic rams
  const beam = sym([[0, -54], [11, -52, 3], [13.5, -30, 3], [12.5, 14, 3], [9, 22, 2], [0, 23]]);
  iron(P, beam, IRON.d, { h: 0.55, bev: 2.2, ao: 0 });
  P.sym(() => {
    const ram = (x0, y0, x1, y1, w) => {
      const mx = lerp(x0, x1, 0.55), my = lerp(y0, y1, 0.55);
      pipe(P, line([[x0, y0], [mx, my]]), w, IRON.base, { cap: 'butt', h: 0.7 });
      for (const t of [0.15, 0.4]) { const x = lerp(x0, mx, t), y = lerp(y0, my, t); P.plate(rrect(x - w * 0.62, y - 0.9, w * 1.24, 1.8, 0.4), COPPER, { m: 'gold', h: 0.8, bev: 0.3, ao: 0.4 }); }
      pipe(P, line([[mx, my], [x1, y1]]), w * 0.55, [206, 200, 192], { h: 0.76 });
      P.plate(circ(x0, y0, w * 0.64), IRON.l, { m: 'gun', h: 0.78, bev: w * 0.3 });
      P.plate(circ(x1, y1, w * 0.52), BRASS, { m: 'gold', h: 0.8, bev: w * 0.3 });
    };
    ram(16.5, -44, 18.5, 20, 4.6);
    iron(P, poly([[5, -46, 1.4], [11, -44, 1.4], [12, -6, 1.4], [5.5, -6, 1.4]]), IRON.base, { h: 0.64, bev: 1 });
    P.vent(6.6, -40, 4, 14, 6, { glow: shade(MOLT.orange, 0.5) });
    P.rivets([[6.6, -44.6], [10.4, -43.4], [6.8, -8], [10.8, -8]], 0.45);
  });
  const spine = sym([[0, -50], [4.4, -49, 1.4], [4.6, 12, 1.4], [0, 14]]);
  iron(P, spine, IRON.l, { h: 0.7, bev: 1.2, gloss: 0.1 });
  bands(P, spine, [-36, -22, -8], { w: 0.45 });
  pipe(P, new Shape().M(-2, -46).L(-2, 10), 1.6, COPPER, { h: 0.82 });
  heatSeam(P, line([[2.4, -30], [2.4, 6]]), 0.55, MOLT.orange);
  // ---- the collar
  const col = sym([[0, 18], [20, 18.6, 2], [22, 25, 2], [19, 30, 1.6], [0, 30.5]]);
  iron(P, col, IRON.base, { h: 0.7, bev: 1.6 });
  P.hazard(rrect(-20, 21.2, 40, 4.4, 1), { sw: 1.5, h: 0.74 });
  P.sym(() => P.lamp(18, 27.6, 0.9, MOLT.red));
  // ---- the hammer head
  const head = sym([[0, 28.5], [28, 29, 3], [33.6, 34, 3], [34, 60, 2], [31, 66, 2], [0, 66.6]]);
  iron(P, head, IRON.d, { h: 0.62, bev: 3, edge: 0.3, gloss: 0.1 });
  // heat creeping up the head from the striking face
  const hotA = A.createLinearGradient(0, 40, 0, 67);
  hotA.addColorStop(0, 'rgba(150,40,10,0)'); hotA.addColorStop(0.55, 'rgba(190,60,16,0.45)'); hotA.addColorStop(1, 'rgba(255,190,110,0.85)');
  A.save(); A.globalCompositeOperation = 'source-atop'; A.fillStyle = hotA; A.fill(head.p); A.restore();
  P.sym(() => iron(P, poly([[30.6, 31.6, 1], [33.8, 34.4, 1.4], [34, 55, 1], [30.8, 55, 1]]), IRON.l, { m: 'steel', h: 0.7, bev: 0.6, ao: 0.3 }));
  P.sym(() => {
    iron(P, poly([[4, 32, 1.4], [27, 32.4, 1.6], [30.6, 36, 1.6], [30.6, 52, 1.4], [4.6, 52, 1.4]]), IRON.base, { h: 0.7, bev: 1.2 });
    iron(P, rrect(12, 30.4, 5.4, 34, 1.4), IRON.l, { h: 0.78, bev: 0.8, ao: 0.45 });
    P.rivets([[14.7, 33.6], [14.7, 41], [14.7, 48.4]], 0.6);
    P.rivets([[7, 35], [27.6, 36], [7, 49], [27.6, 49]], 0.48);
    heatSeam(P, line([[5, 52.6], [30.6, 52.6]]), 0.7, MOLT.orange);
    // temper colours on the steel above the hot face: straw, bronze, purple, blue
    const tg = A.createLinearGradient(0, 44, 0, 55);
    tg.addColorStop(0, 'rgba(70,90,170,0)'); tg.addColorStop(0.25, 'rgba(80,100,190,0.35)'); tg.addColorStop(0.5, 'rgba(130,70,150,0.35)'); tg.addColorStop(0.75, 'rgba(190,120,60,0.4)'); tg.addColorStop(1, 'rgba(230,190,110,0.45)');
    A.save(); A.globalCompositeOperation = 'source-atop'; A.fillStyle = tg; A.fillRect(4, 44, 27, 11); A.restore();
  });
  iron(P, rrect(-4.2, 30, 8.4, 24, 1.6), IRON.l, { h: 0.8, bev: 1 });
  P.recess(rrect(-2.4, 34, 4.8, 15, 1.2), IRON.k, { h: 0.5, lo: 0.8 });
  P.glow(rrect(-1.4, 35, 2.8, 13, 0.8), MOLT.amber, { core: 0.6, h: 0.5 });
  // the striking face, white-hot
  const face = sym([[0, 55.6], [33.4, 55.6, 0.6], [33.8, 60, 1.2], [31, 66, 2], [0, 66.6]]);
  P.plate(face, [120, 70, 50], { m: 'gun', h: 0.66, bev: 1, ao: 0.4, hi: 0.3 });
  const fe = E.createLinearGradient(0, 55, 0, 66.6);
  fe.addColorStop(0, css(MOLT.red, 0.8)); fe.addColorStop(0.45, css(MOLT.orange)); fe.addColorStop(0.8, css(mix(MOLT.amber, WHITE, 0.4))); fe.addColorStop(1, css(MOLT.white));
  E.save(); E.fillStyle = fe; E.fill(face.p); E.restore();
  const fa = A.createLinearGradient(0, 55, 0, 66.6);
  fa.addColorStop(0, css([200, 80, 30])); fa.addColorStop(0.6, css([255, 170, 90])); fa.addColorStop(1, css([255, 240, 214]));
  A.save(); A.fillStyle = fa; A.fill(face.p); A.restore();
  for (const x of [-24, -12, 0, 12, 24]) P.seam(line([[x, 56], [x + (x > 0 ? 0.8 : -0.8), 66]]), { w: 0.5, a: 0.35, hi: 0.15 });
  hotspots(P, 0, 62, 20, 6);
  // ---- the shoulder joint
  iron(P, circ(0, py, 10.6), IRON.base, { h: 0.74, bev: 2.2, gloss: 0.15 });
  P.plate(ring(0, py, 7.2, 9.2), COPPER, { m: 'gold', h: 0.84, bev: 0.8 });
  boltRing(P, 0, py, 9.9, 12, 0.42);
  P.recess(circ(0, py, 7.4), IRON.k, { h: 0.45 });
  P.glow(ring(0, py, 5.3, 6.3), MOLT.orange, { core: 0.45, h: 0.5 });
  iron(P, circ(0, py, 4.6), IRON.l, { h: 0.78, bev: 1 });
  boltRing(P, 0, py, 3.0, 5, 0.4, 0.4);
}, [0.5, 0.08]);   // pivot: the shoulder joint, (0, −58.8) from the centre
// ===== sector 8 boss "L'Argo": the wreck of the battleship Argo (dead grey metal, ghostly green; bow down)
// Turret mounts (boss8_tourelle sits on them) at (0, 40) and (±55, −10) from the hull centre.

const DEAD = { k: [28, 33, 33], d: [50, 56, 55], base: [82, 88, 85], l: [116, 121, 115], rust: [110, 86, 62], rustD: [64, 49, 38] };
const GHOST = [90, 255, 150], GHOSTP = [196, 255, 218];
const dead = (P, sh, c, o = {}) => P.plate(sh, c, { m: 'gun', hi: 0.3, lo: 0.45, ...o });

// points along a Catmull-Rom curve through pts
function crSample(pts, n) {
  const out = [], m = pts.length - 1;
  for (let i = 0; i <= n; i++) {
    const u = (i / n) * m, k = Math.min(m - 1, Math.floor(u)), t = u - k, t2 = t * t, t3 = t2 * t;
    const p0 = pts[Math.max(0, k - 1)], p1 = pts[k], p2 = pts[k + 1], p3 = pts[Math.min(m, k + 2)];
    const f = (a, b, c, d) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
    out.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]);
  }
  return out;
}
// a closed ribbon along a curve, its width going from w0 to w1
function ribbon(pts, w0, w1, n = 24, curve = true) {
  const s = curve ? crSample(pts, n) : pts, L = [], Rt = [];
  for (let i = 0; i < s.length; i++) {
    const a = s[Math.max(0, i - 1)], b = s[Math.min(s.length - 1, i + 1)], dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1;
    const w = lerp(w0, w1, i / (s.length - 1)) / 2, nx = (-dy / l) * w, ny = (dx / l) * w;
    L.push([s[i][0] + nx, s[i][1] + ny]); Rt.push([s[i][0] - nx, s[i][1] - ny]);
  }
  return poly(L.concat(Rt.reverse()));
}

// ectoplasm: a soft green light with a little albedo (the game only shows light where there is some)
function ecto(P, x, y, r, a = 1) {
  const { A, E } = P;
  const g = E.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, css(GHOSTP, a)); g.addColorStop(0.35, css(GHOST, 0.7 * a)); g.addColorStop(1, css(GHOST, 0));
  E.save(); E.globalCompositeOperation = 'lighter'; E.fillStyle = g; E.beginPath(); E.arc(x, y, r, 0, TAU); E.fill(); E.restore();
  const ga = A.createRadialGradient(x, y, 0, x, y, r);
  ga.addColorStop(0, css([206, 255, 226], 0.75 * a)); ga.addColorStop(0.45, css([120, 230, 170], 0.4 * a)); ga.addColorStop(1, css([80, 200, 140], 0));
  A.fillStyle = ga; A.beginPath(); A.arc(x, y, r, 0, TAU); A.fill();
}
// a tapering wisp of ectoplasm
function wisp(P, pts, w, a = 1) {
  const { A, E } = P;
  const outer = ribbon(pts, w, w * 0.15, 28), inner = ribbon(pts, w * 0.4, w * 0.05, 28);
  A.fillStyle = css([130, 230, 175], 0.28 * a); A.fill(outer.p);
  A.fillStyle = css([210, 255, 228], 0.45 * a); A.fill(inner.p);
  E.save(); E.globalCompositeOperation = 'lighter';
  E.fillStyle = css(GHOST, 0.45 * a); E.fill(outer.p);
  E.fillStyle = css(GHOSTP, 0.6 * a); E.fill(inner.p);
  E.restore();
}
// a torn wound in the armour: bent lips, ribs over a dark (or open) inside lit by ectoplasm
function wound(P, x, y, rx, ry, o = {}) {
  const { A, E, R } = P, rng = P.rng;
  const n = o.n ?? 15, pts = [], lip = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * TAU + (rng() - 0.5) * 0.25, r = i % 2 ? lerp(0.62, 0.8, rng()) : lerp(0.88, 1.05, rng());
    pts.push([x + Math.cos(a) * rx * r, y + Math.sin(a) * ry * r]);
    const r2 = r + lerp(0.12, 0.3, rng());
    lip.push([x + Math.cos(a) * rx * r2, y + Math.sin(a) * ry * r2]);
  }
  const hole = poly(pts), lips = poly(lip);
  dead(P, lips, DEAD.l, { h: 0.7, bev: 0.5, ao: 0.4, hi: 0.55 });
  decal(P, lips, DEAD.rustD, 0.35);
  if (o.through) {
    for (const c of [A, R]) { c.save(); c.globalCompositeOperation = 'destination-out'; c.fillStyle = '#000'; c.fill(hole.p); c.restore(); }
    E.fillStyle = '#000'; E.fill(hole.p);
  } else {
    P.recess(hole, [12, 20, 18], { h: 0.14, lo: 0.9, rw: 0.8 });
    const g = E.createRadialGradient(x, y, 0, x, y, Math.max(rx, ry));
    g.addColorStop(0, css(GHOSTP, 0.9)); g.addColorStop(0.4, css(GHOST, 0.6)); g.addColorStop(1, css(GHOST, 0.08));
    E.save(); E.clip(hole.p); E.fillStyle = g; E.fill(hole.p); E.restore();
    const ga = A.createRadialGradient(x, y, 0, x, y, Math.max(rx, ry));
    ga.addColorStop(0, 'rgba(160,255,200,0.6)'); ga.addColorStop(1, 'rgba(40,90,70,0)');
    A.save(); A.clip(hole.p); A.fillStyle = ga; A.fill(hole.p); A.restore();
  }
  // exposed ribs, some of them broken off
  P.save(); P.clip(hole);
  const ang = o.ang ?? 0, cs = Math.cos(ang), sn = Math.sin(ang), span = Math.max(rx, ry) * 1.3;
  const ribs = [new Shape(), new Shape()];
  for (let k = -2; k <= 2; k++) {
    const off = k * (o.gap ?? 5.4), t0 = rng() < 0.35 ? lerp(-0.2, 0.4, rng()) : -1, t1 = 1;
    const p = (u, d) => [x + cs * (off + d) + sn * span * u, y + sn * (off + d) - cs * span * u];
    ribs[k & 1].poly([p(t0, 0), p(t0, 1.3), p(t1, 1.3), p(t1, 0)]);
  }
  ribs.forEach((rb, i) => dead(P, rb, i ? DEAD.k : DEAD.d, { h: 0.5, bev: 0.4, ao: 0.7, hi: 0.28, lo: 0.3 }));
  P.restore();
  P.inner(hole, 'rgba(0,0,0,0.72)', 2.2);
  // the glow licks the torn edges
  P.save(); P.clip(lips);
  P.eline(hole, GHOST, 0.5, { core: 0.4, h: 0.5 });
  P.restore();
}

def('boss8_coque', 210, 170, (P) => {
  const { A, E, R } = P, rng = P.rng;
  // ---- sponsons (the left one torn off), then the hull with its pointed bow
  const wingR = poly([[58, -66, 2], [94, -57, 3], [104.4, -42, 3], [103.6, -22, 3], [93, -8, 3], [76, 6, 3], [60, 12, 2]]);
  dead(P, wingR, DEAD.d, { h: 0.48, bev: 2.2, edge: 0.2, hi: 0.3, ao: 0 });
  const wingL = poly([[-58, -66, 2], [-84, -59, 2], [-89, -52], [-86, -47], [-95, -41], [-91, -35], [-97, -29], [-90, -22], [-93, -14], [-84, -6], [-74, 4, 2], [-60, 12, 2]]);
  dead(P, wingL, DEAD.d, { h: 0.48, bev: 2.2, edge: 0.2, hi: 0.3, ao: 0 });
  const side = [[0, -83], [30, -83.5, 3], [52, -79, 4], [62, -68, 4], [64.5, -40, 4], [64, -8, 4], [60, 18, 4], [50, 42, 4], [34, 64, 3], [16, 78.6, 2], [0, 83.8]];
  const hull = sym(side);
  dead(P, hull, DEAD.d, { h: 0.46, bev: 2.6, edge: 0.18, hi: 0.32 });
  // wing armour and details
  P.save(); P.clip(wingR);
  for (let x = 66; x < 106; x += 9) P.seam(line([[x, -70], [x - 4, 14]]), { w: 0.4, a: 0.4 });
  P.restore();
  dead(P, poly([[68, -56, 1.5], [92, -50, 2], [99, -40, 2], [98, -24, 2], [70, -24, 1.5]]), DEAD.base, { h: 0.58, bev: 1.2 });
  P.vent(76, -48, 14, 6, 6, { dir: 'v' });
  P.hazard(poly([[96, -38, 1], [100.6, -36, 1], [100, -26, 1], [95.4, -27, 1]]), { sw: 1.3, h: 0.6, c: [170, 140, 70] });
  P.save(); P.clip(wingL);
  for (let x = -66; x > -100; x -= 9) P.seam(line([[x, -70], [x + 4, 14]]), { w: 0.4, a: 0.4 });
  P.restore();
  dead(P, poly([[-68, -56, 1.5], [-84, -52, 1.5], [-86, -30, 1.5], [-70, -26, 1.5]]), DEAD.base, { h: 0.58, bev: 1.2 });
  // portholes along both sides of the hull
  const ports = new Shape(), portRims = new Shape(), portLit = [];
  for (let t = 0.12; t < 0.93; t += 0.028) {
    const [px, py] = sampleLine(side, t), [ax, ay] = sampleLine(side, t - 0.004), [bx, by] = sampleLine(side, t + 0.004);
    const tl = Math.hypot(bx - ax, by - ay) || 1, x = px + ((by - ay) / tl) * 4.2 * -1, y = py - ((bx - ax) / tl) * 4.2 * -1;
    if (Math.abs(x) < 6) continue;
    for (const xx of [x, -x]) { ports.circle(xx, y, 1.05); portRims.M(xx + 1.28, y).arc(xx, y, 1.28, 0, TAU); if (rng() < 0.14) portLit.push([xx, y]); }
  }
  P.recess(ports, DEAD.k, { h: 0.4, lo: 0.7 });
  A.strokeStyle = 'rgba(170,182,176,0.4)'; A.lineWidth = 0.32; A.stroke(portRims.p);
  for (const [x, y] of portLit) P.lamp(x, y, 0.72, GHOST, { socket: false });
  // ---- the deck: long armour plates in a running bond, rust and soot
  const deck = sym([[0, -76], [28, -76.5, 3], [48, -72.5, 3], [56, -63, 3], [58, -40, 3], [57.6, -8, 3], [54, 16, 3], [44.6, 38, 3], [29.6, 58, 3], [13, 71, 2], [0, 76.6]]);
  dead(P, deck, DEAD.base, { h: 0.6, bev: 2, edge: 0.3, gloss: 0.05 });
  P.save(); P.clip(deck);
  const deckSeams = new Shape(), tones = [DEAD.l, DEAD.d, DEAD.rust].map(() => [new Shape(), new Shape(), new Shape()]), gone = new Shape();
  for (let x = -63, col = 0; x < 63; x += 9, col++) {
    for (let y = -80 + (col % 2) * 11; y < 80; y += 22) {
      const r = rng();
      if (r < 0.06) gone.rrect(x + 0.7, y + 0.7, 7.6, 20.6, 0.5);
      else tones[r < 0.45 ? 0 : r < 0.75 ? 1 : 2][Math.floor(rng() * 2.999)].rrect(x, y, 9, 22, 0.5);
      deckSeams.M(x - 1, y).L(x + 10, y);
    }
    deckSeams.M(x, -80).L(x, 80);
  }
  [DEAD.l, DEAD.d, DEAD.rust].forEach((c, i) => tones[i].forEach((sh, j) => { if (sh.ops.length) decal(P, sh, c, [0.08, 0.14, 0.2][j]); }));
  P.recess(gone, DEAD.k, { h: 0.42, lo: 0.7 });
  P.seam(deckSeams, { w: 0.4, a: 0.44 });
  for (let i = 0; i < 30; i++) {
    const x = (rng() - 0.5) * 112, y = (rng() - 0.5) * 150, l = lerp(6, 18, rng());
    const g = A.createLinearGradient(x, y, x, y - l);
    g.addColorStop(0, css(DEAD.rust, 0.5)); g.addColorStop(1, css(DEAD.rust, 0));
    A.save(); A.globalCompositeOperation = 'source-atop'; A.fillStyle = g; A.fillRect(x - lerp(0.5, 1.4, rng()), y - l, lerp(1, 2.6, rng()), l); A.restore();
  }
  for (let i = 0; i < 7; i++) {
    const x = (rng() - 0.5) * 100, y = (rng() - 0.5) * 130, r = lerp(8, 15, rng());
    const g = A.createRadialGradient(x, y, 0, x, y, r); g.addColorStop(0, 'rgba(8,10,10,0.5)'); g.addColorStop(1, 'rgba(8,10,10,0)');
    A.save(); A.globalCompositeOperation = 'source-atop'; A.fillStyle = g; A.fillRect(x - r, y - r, 2 * r, 2 * r); A.restore();
  }
  P.restore();
  // walkway along the keel, hatches, secondary gun tubs
  const walk = sym([[0, -30], [6.4, -30, 1], [6.4, 18, 1], [0, 21]]);
  dead(P, walk, DEAD.l, { h: 0.66, bev: 0.7 });
  const ws = new Shape(); for (const y of [-24, -18, -12, -6, 0, 6, 12]) ws.M(-7, y).L(7, y);
  P.seam(ws, { w: 0.32, a: 0.4, clip: walk });
  for (const [x, y] of [[-24, 10], [24, -30], [-38, 30], [36, 30]]) {
    dead(P, circ(x, y, 4.6), DEAD.d, { h: 0.68, bev: 1, gloss: 0.1 });
    P.recess(circ(x, y, 3), DEAD.k, { h: 0.5 });
    dead(P, rrect(x - 0.6, y, 1.2, 6, 0.3), DEAD.l, { m: 'steel', h: 0.75, bev: 0.3 });
  }
  for (const [x, y] of [[-14, 50], [14, -14], [-30, -26]]) { P.plate(rrect(x - 3.4, y - 2.4, 6.8, 4.8, 0.8), DEAD.l, { m: 'gun', h: 0.7, bev: 0.6, ao: 0.4 }); P.seam(line([[x - 3.4, y], [x + 3.4, y]]), { w: 0.3 }); }
  // ---- stern: cold engines, one still guttering green
  P.sym(() => {
    dead(P, poly([[16, -83.6, 2], [46, -81, 3], [48, -72, 3], [18, -72, 2]]), DEAD.d, { h: 0.62, bev: 1.2 });
    dead(P, oval(32, -79.6, 9, 3.0), DEAD.base, { h: 0.6, bev: 0.8 });
    P.recess(oval(32, -79.6, 6.6, 2.0), DEAD.k, { h: 0.3, lo: 0.85 });
  });
  dead(P, poly([[-12, -83.6, 2], [12, -83.6, 2], [13, -74, 2], [-13, -74, 2]]), DEAD.d, { h: 0.62, bev: 1.2 });
  dead(P, oval(0, -80.4, 8, 2.8), DEAD.base, { h: 0.6, bev: 0.8 });
  P.recess(oval(0, -80.4, 5.8, 1.9), DEAD.k, { h: 0.3, lo: 0.85 });
  P.glow(oval(0, -80.2, 3.6, 0.9), shade(GHOST, 0.6), { core: 0.3, h: 0.3 });
  // ---- wounds; the torn left sponson is open to space
  wound(P, 30, 14, 15, 10.5, { ang: 0.25, gap: 5.6 });
  wound(P, -88, -36, 11, 15, { through: true, ang: 1.45, gap: 4.6 });
  wound(P, -30, 54, 11, 8, { ang: 0.1, gap: 4.6 });
  wound(P, 40, -50, 10, 7.5, { ang: 0.9, gap: 4.6 });
  wound(P, 86, -34, 7, 6, { ang: -0.4, gap: 4 });
  // peeled armour plates, bent outward
  for (const [x, y, a, w, h] of [[-44, 8, -0.5, 13, 6], [44, 34, 0.7, 11, 5], [-12, -40, -0.2, 10, 4.6]]) {
    P.at(x, y, a, () => {
      dead(P, poly([[-w / 2, -h / 2, 0.4], [w / 2, -h / 2 - 1.2, 0.4], [w / 2 + 1.4, h / 2, 0.4], [-w / 2 + 2, h / 2 + 1.6, 0.4]]), DEAD.l, { h: 0.8, bev: 0.7, ao: 0.6, gloss: 0.1 });
      P.seam(line([[-w / 2 + 1, 0], [w / 2, -0.6]]), { w: 0.35, a: 0.4 });
    });
  }
  // ---- turret barbettes
  for (const [x, y] of [[0, 40], [-55, -10], [55, -10]]) {
    dead(P, circ(x, y, 19.4), DEAD.d, { h: 0.66, bev: 2.2, gloss: 0.08 });
    boltRing(P, x, y, 18, 18, 0.5);
    P.recess(ring(x, y, 14.6, 16.6), DEAD.k, { h: 0.45, lo: 0.8 });
    P.glow(ring(x, y, 15.2, 16.0), GHOST, { core: 0.4, h: 0.45 });
    dead(P, circ(x, y, 14.6), DEAD.base, { h: 0.7, bev: 1.2 });
    P.recess(circ(x, y, 9), DEAD.k, { h: 0.5, lo: 0.8 });
    dot(P, x, y, 6, GHOST, 0.55);
  }
  // ---- the bridge tower near the stern and its broken masts
  const tw0 = sym([[0, -72], [24, -71, 3], [28, -52, 3], [22, -34, 3], [0, -31]]);
  dead(P, tw0, DEAD.base, { h: 0.72, bev: 2.4, gloss: 0.08 });
  P.sym(() => P.vent(15, -66, 7, 10, 4));
  const tw1 = sym([[0, -66], [16, -65, 2.5], [19, -52, 2.5], [14.6, -40, 2.5], [0, -38.6]]);
  dead(P, tw1, DEAD.l, { h: 0.8, bev: 1.6, gloss: 0.1 });
  P.sym(() => { for (let i = 0; i < 5; i++) { const x = 3 + i * 2.6; P.recess(rrect(x - 0.9, -42.6, 1.8, 2.2, 0.4), DEAD.k, { h: 0.6 }); if (i === 1 || i === 4) P.glow(rrect(x - 0.6, -42.2, 1.2, 1.4, 0.3), GHOST, { core: 0.5, h: 0.6 }); } });
  const tw2 = sym([[0, -62], [8.6, -61, 2], [9.6, -51, 2], [6.6, -45, 2], [0, -44.6]]);
  dead(P, tw2, DEAD.base, { h: 0.88, bev: 1.2 });
  P.recess(circ(0, -54, 2.6), DEAD.k, { h: 0.7 });
  pipe(P, line([[0, -54], [3, -74], [9, -82.4]]), 1.3, DEAD.l, { h: 0.95 });
  for (const t of [0.3, 0.55]) { const [x, y] = sampleLine([[0, -54], [3, -74]], t); pipe(P, line([[x - 4, y + 1], [x + 4, y - 1]]), 0.6, DEAD.l, { h: 0.95 }); }
  pipe(P, line([[-4, -58], [-16, -68], [-22, -67]]), 0.9, DEAD.l, { h: 0.9 });
  pipe(P, line([[6, -48], [16, -56], [26, -55], [30, -50]]), 0.8, DEAD.base, { h: 0.9 });
  P.plate(ring(-24, -48, 3.6, 4.8), DEAD.l, { m: 'steel', h: 0.85, bev: 0.5, ao: 0.4 });
  P.plate(poly([[-27, -50], [-21, -46.6], [-22.6, -45.2]]), DEAD.l, { m: 'steel', h: 0.85, bev: 0.3, ao: 0.4 });
  P.lamp(9, -82.4, 0.6, GHOST, { socket: false });
  // a broken antenna mast on the right sponson
  pipe(P, line([[90, -50], [99, -64], [101, -69.6]]), 0.9, DEAD.l, { h: 0.9 });
  P.lamp(101, -69.6, 0.5, GHOST, { socket: false });
  // ---- ghostly lights, ectoplasm leaking from the wounds and drifting aft
  P.sym(() => { for (const [x, y] of [[50, -78], [64.2, -30], [57, 24], [30, 68]]) P.lamp(x, y, 0.85, GHOST, { halo: 2.4 }); });
  P.lamp(103, -30, 0.85, GHOST, { halo: 2.4 });
  for (const [x, y, r] of [[32, 6, 10], [-90, -44, 10], [-29, 48, 7], [41, -56, 6.5], [86, -38, 5]]) ecto(P, x, y, r, 0.4);
  wisp(P, [[30, 14], [38, 2], [30, -8], [36, -22]], 9, 0.8);
  wisp(P, [[26, 12], [20, 0], [24, -10]], 5, 0.7);
  wisp(P, [[-88, -36], [-96, -50], [-90, -62], [-98, -76]], 9, 0.8);
  wisp(P, [[-30, 54], [-24, 44], [-32, 34], [-28, 24]], 6.5, 0.7);
  wisp(P, [[40, -50], [46, -60], [40, -70]], 5.5, 0.65);
  // glowing cracks
  taper(P, [[10, 75], [17, 69], [15, 63], [24, 57]], GHOST, 0.9, 0.35, { core: 0.6, h: 0.3 });
  taper(P, [[-70, -50], [-62, -42], [-66, -34], [-58, -30]], GHOST, 0.8, 0.3, { core: 0.6, h: 0.3 });
});

def('boss8_tourelle', 36, 36, (P) => {
  const { A, E } = P;
  dead(P, circ(0, 0, 16.6), DEAD.d, { h: 0.5, bev: 2.2, edge: 0.22, hi: 0.35, ao: 0 });
  boltRing(P, 0, 0, 15.2, 14, 0.42);
  P.recess(ring(0, 0, 12, 13.4), DEAD.k, { h: 0.4, lo: 0.8 });
  P.glow(ring(0, 0, 12.4, 13.0), GHOST, { core: 0.35, h: 0.42 });
  // three barrels, toward the player
  for (const x of [-5, 0, 5]) {
    dead(P, rrect(x - 1.35, 2, 2.7, 15.4, 0.8), DEAD.l, { m: 'steel', h: 0.66, bev: 0.6 });
    dead(P, rrect(x - 1.7, 6.6, 3.4, 1.6, 0.5), DEAD.d, { h: 0.7, bev: 0.3, ao: 0.3 });
    dead(P, rrect(x - 1.75, 14.6, 3.5, 2.8, 0.7), DEAD.base, { h: 0.72, bev: 0.4 });
    P.recess(oval(x, 16.9, 0.95, 0.5), DEAD.k, { h: 0.5 });
    P.glow(oval(x, 16.95, 0.62, 0.3), GHOST, { core: 0.6, h: 0.5 });
  }
  // the turret house
  const house = sym([[0, -12.2], [7.6, -11.6, 2.6], [11, -6, 2.6], [11.2, 4, 2], [8.6, 8.4, 1.4], [0, 8.8]]);
  dead(P, house, DEAD.base, { h: 0.74, bev: 2, gloss: 0.1 });
  decal(P, poly([[-11, -2], [11, -6], [11, 0], [-11, 3]]), DEAD.rust, 0.18);
  const roof = sym([[0, -9.6], [5.4, -9.2, 1.6], [7.6, -4.8, 1.6], [7.4, 1.6, 1.2], [0, 2.2]]);
  dead(P, roof, DEAD.l, { h: 0.82, bev: 1, gloss: 0.12 });
  P.seam(line([[-7.4, -2], [7.4, -2]]), { w: 0.35, a: 0.45 });
  // the breech glows sickly green
  P.recess(sym([[0, 3.6], [8, 3.4, 0.6], [8.4, 6.6, 0.6], [0, 7.2]]), DEAD.k, { h: 0.6, lo: 0.8 });
  P.glow(sym([[0, 4.3], [7.2, 4.1, 0.4], [7.5, 6.0, 0.4], [0, 6.5]]), GHOST, { core: 0.7, h: 0.62 });
  P.vent(-3, -8.4, 6, 3.6, 4, { dir: 'v', glow: shade(GHOST, 0.5) });
  eye(P, 0, -4.4, 1.2, GHOST, { socket: false, blades: 0, h: 0.9 });
  // dents and a little rust
  P.recess(circ(-6.6, -6.2, 0.9), DEAD.d, { h: 0.6, lo: 0.5 });
  decal(P, circ(7.4, 1.2, 1.6), DEAD.rustD, 0.4);
  P.sym(() => P.lamp(10.6, -9.6, 0.5, GHOST, { socket: false }));
});
// ===== sector 9 boss "L'Orage": the storm core in the eye of the gas giant Thalassa (violet plasma, bronze, gold, white lightning)

const STORM = { vi: [170, 86, 255], viL: [216, 172, 255], white: [248, 242, 255], deep: [44, 14, 96], bronze: [168, 112, 58], bronzeL: [216, 164, 96], bronzeD: [98, 60, 30], porcelain: [232, 230, 238] };
const bronze = (P, sh, c = STORM.bronze, o = {}) => P.plate(sh, c, { m: 'gold', hi: 0.6, lo: 0.4, gloss: 0.22, gs: 0.4, ...o });

// a jagged lightning path between two points (midpoint displacement)
function boltPath(rng, x0, y0, x1, y1, rough = 0.28, depth = 5) {
  let pts = [[x0, y0], [x1, y1]], amp = Math.hypot(x1 - x0, y1 - y0) * rough;
  for (let d = 0; d < depth; d++) {
    const np = [pts[0]];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1], dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1, off = (rng() - 0.5) * amp;
      np.push([(a[0] + b[0]) / 2 - (dy / l) * off, (a[1] + b[1]) / 2 + (dx / l) * off], b);
    }
    pts = np; amp *= 0.55;
  }
  return pts;
}
// a lightning stroke: wide violet glow, white core, and an albedo trace so the game shows it
function lightning(P, pts, w, col = STORM.vi, a = 1) {
  const { A, E } = P, sh = line(pts);
  for (const c of [A, E]) { c.save(); c.lineCap = 'round'; c.lineJoin = 'round'; }
  E.globalCompositeOperation = 'lighter';
  E.strokeStyle = css(col, 0.3 * a); E.lineWidth = w * 3.4; E.stroke(sh.p);
  E.strokeStyle = css(mix(col, WHITE, 0.35), 0.8 * a); E.lineWidth = w * 1.3; E.stroke(sh.p);
  E.strokeStyle = css(WHITE, a); E.lineWidth = w * 0.5; E.stroke(sh.p);
  A.strokeStyle = css(mix(col, WHITE, 0.5), 0.5 * a); A.lineWidth = w * 1.7; A.stroke(sh.p);
  A.strokeStyle = css(WHITE, 0.95 * a); A.lineWidth = w * 0.6; A.stroke(sh.p);
  for (const c of [A, E]) c.restore();
}
// a stack of porcelain insulator discs along local +y from y0, seen edge-on (local frame: P.at)
function insulators(P, y0, n, w0, w1, step, h = 2.6) {
  const discs = new Shape(), glaze = new Shape();
  for (let i = 0; i < n; i++) {
    const w = lerp(w0, w1, n > 1 ? i / (n - 1) : 0), y = y0 + i * step;
    discs.rrect(-w / 2, y, w, h, h * 0.48);
    glaze.M(-w / 2 + h * 0.5, y + h * 0.3).L(w / 2 - h * 0.5, y + h * 0.3);
  }
  P.plate(discs, STORM.porcelain, { m: 'ceramic', h: 0.78, bev: 0.7, ao: 0.45, gloss: 0.35, gs: 0.5, rw: 0.35 });
  crease(P, glaze, 0.6, 0.3);
}
// copper windings: dense ridges across a band (local rectangle)
function coil(P, x, y, w, h, n) {
  const sh = rrect(x, y, w, h, Math.min(w, h) * 0.2);
  P.plate(sh, COPPER, { m: 'gold', h: 0.72, bev: 0.8, ao: 0.45, hi: 0.5 });
  const { A, R } = P;
  A.save(); A.clip(sh.p); R.save(); R.clip(sh.p);
  for (let i = 0; i < n; i++) {
    const yy = y + ((i + 0.5) / n) * h;
    A.fillStyle = 'rgba(40,16,4,0.55)'; A.fillRect(x, yy + h / n * 0.18, w, h / n * 0.32);
    A.fillStyle = 'rgba(255,220,170,0.35)'; A.fillRect(x, yy - h / n * 0.32, w, h / n * 0.22);
    R.fillStyle = 'rgba(0,0,0,0.35)'; R.fillRect(x, yy + h / n * 0.18, w, h / n * 0.32);
  }
  A.restore(); R.restore();
}

def('boss9_noyau', 140, 140, (P) => {
  const { A, E, R } = P, rng = P.rng;
  const RS = 45;
  // ---- six insulator arms from the equator band, a plasma glow behind them
  P.radial(6, () => {
    bronze(P, rrect(-3.4, -64, 6.8, 14, 1.6), STORM.bronzeD, { h: 0.6, bev: 0.8, ao: 0 });
    P.at(0, -63, 0, () => insulators(P, 0, 4, 11, 8.4, 3.1, 2.3));
    bronze(P, rrect(-4.6, -69, 9.2, 4.6, 1.8), STORM.bronzeL, { h: 0.82, bev: 0.8 });
    eye(P, 0, -66.7, 1.6, STORM.vi, { socket: false, blades: 0, h: 0.9 });
  }, rad(30));
  // ---- the plasma sphere
  const sph = circ(0, 0, RS);
  P.ao(sph, 0.5, 2, 0.8);
  const ga = A.createRadialGradient(-6, -8, 2, 0, 0, RS);
  ga.addColorStop(0, css([240, 228, 255])); ga.addColorStop(0.18, css([188, 140, 250])); ga.addColorStop(0.5, css([116, 54, 200])); ga.addColorStop(0.85, css([58, 20, 120])); ga.addColorStop(1, css([38, 12, 82]));
  A.fillStyle = ga; A.fill(sph.p);
  const ge = E.createRadialGradient(0, 0, 0, 0, 0, RS);
  ge.addColorStop(0, css(WHITE)); ge.addColorStop(0.1, css(mix(STORM.vi, WHITE, 0.45))); ge.addColorStop(0.28, css(shade(STORM.vi, 0.62))); ge.addColorStop(0.65, css(shade(STORM.vi, 0.34))); ge.addColorStop(1, css(shade(STORM.vi, 0.22)));
  E.fillStyle = ge; E.fill(sph.p);
  P.rel(sph, 0.78, 18, 0.4);
  // turbulence and filaments inside
  P.save(); P.clip(sph);
  for (let i = 0; i < 7; i++) {
    const a0 = (i / 7) * TAU + rng() * 0.5, r0 = lerp(8, 16, rng());
    const pts = []; for (let k = 0; k <= 5; k++) { const a = a0 + k * 0.42, r = lerp(r0, RS * 0.98, k / 5); pts.push([Math.cos(a) * r, Math.sin(a) * r]); }
    const rb = ribbon(pts, lerp(4, 7, rng()), 1, 20);
    A.fillStyle = 'rgba(240,220,255,0.16)'; A.fill(rb.p);
    E.save(); E.globalCompositeOperation = 'lighter'; E.fillStyle = css(STORM.viL, 0.18); E.fill(rb.p); E.restore();
  }
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * TAU + (rng() - 0.5) * 0.4, r1 = RS * lerp(0.85, 1.0, rng());
    const pts = boltPath(rng, Math.cos(a) * 5, Math.sin(a) * 5, Math.cos(a + 0.3) * r1, Math.sin(a + 0.3) * r1, 0.3, 5);
    lightning(P, pts, lerp(0.5, 0.9, rng()), STORM.vi, 0.9);
    const j = 10 + Math.floor(rng() * 10), b = pts[Math.min(pts.length - 1, j)], ba = a + (rng() < 0.5 ? -0.6 : 0.6);
    lightning(P, boltPath(rng, b[0], b[1], b[0] + Math.cos(ba) * 12, b[1] + Math.sin(ba) * 12, 0.35, 4), 0.35, STORM.vi, 0.75);
  }
  P.restore();
  P.inner(sph, 'rgba(30,6,70,0.7)', 4);
  // ---- the geodesic cage over the sphere
  const pts = [], n = 64;
  for (let i = 0; i < n; i++) { const z = 1 - ((i + 0.5) / n) * 2, r = Math.sqrt(1 - z * z), th = i * 2.399963; pts.push([Math.cos(th) * r, Math.sin(th) * r, z]); }
  const vis = pts.filter((p) => p[2] > 0.06);
  const edges = new Map();
  for (let i = 0; i < vis.length; i++) {
    const d = vis.map((q, j) => [Math.hypot(q[0] - vis[i][0], q[1] - vis[i][1], q[2] - vis[i][2]), j]).sort((u, v) => u[0] - v[0]);
    for (let k = 1; k <= 4; k++) { const j = d[k][1]; if (d[k][0] < 0.5) edges.set(Math.min(i, j) + ',' + Math.max(i, j), [vis[i], vis[j]]); }
  }
  const ex = [...edges.values()].sort((u, v) => (u[0][2] + u[1][2]) - (v[0][2] + v[1][2]));
  const RC = RS + 1.5;
  const tiers = [[0, 0.42], [0.42, 0.72], [0.72, 1.01]];
  for (const [z0, z1] of tiers) {
    const st = new Shape(), z = (z0 + z1) / 2;
    for (const [p, q] of ex) { const zz = (p[2] + q[2]) / 2; if (zz >= z0 && zz < z1) st.M(p[0] * RC, p[1] * RC).L(q[0] * RC, q[1] * RC); }
    if (st.ops.length) pipe(P, st, lerp(1.3, 2.4, z), mix(STORM.bronzeD, STORM.bronze, z), { h: lerp(0.8, 0.95, z) });
    const nd = new Shape(), lit = [];
    for (const p of vis) if (p[2] >= z0 && p[2] < z1) { const r = lerp(1.2, 2.3, p[2]); nd.circle(p[0] * RC, p[1] * RC, r); if (p[2] > 0.45 && rng() < 0.45) lit.push([p[0] * RC, p[1] * RC, r]); }
    if (nd.ops.length) bronze(P, nd, mix(STORM.bronze, C.goldL, z * 0.6), { h: 0.95, bev: 0.9, ao: 0.4 });
    for (const [x, y, r] of lit) P.lamp(x, y, r * 0.45, STORM.vi, { socket: false });
  }
  // ---- the equator band
  bronze(P, ring(0, 0, RS + 1.2, RS + 6.4), STORM.bronze, { h: 0.82, bev: 1.4, gloss: 0.3 });
  P.seam(new Shape().circle(0, 0, RS + 3.8), { w: 0.45, a: 0.35, hi: 0.35 });
  boltRing(P, 0, 0, RS + 3.8, 36, 0.42);
  P.radial(6, () => {
    bronze(P, rrect(-4.2, -RS - 7.4, 8.4, 8, 1.6), STORM.bronzeL, { h: 0.88, bev: 0.8 });
    P.lamp(0, -RS - 3.4, 1.1, STORM.vi);
  }, rad(30));
  // ---- the white heart
  dot(P, 0, 0, 9, [255, 255, 255]);
  sparkle(P, 0, 0, 11, 0.95);
});

def('boss9_anneau', 230, 230, (P) => {
  const rng = P.rng;
  const R1 = 97, R2 = 109, RM = 103, gap = rad(12);
  // one segment, at the top; the five others are copies of it (the ring spins in the game)
  const c = -Math.PI / 2, a0 = c - (TAU / 12 - gap / 2), a1 = c + (TAU / 12 - gap / 2);
  const { A, R } = P;
  bronze(P, arcBand(0, 0, R1 - 5, R2 + 2.6, a0, a1, 2.4), STORM.bronzeD, { h: 0.5, bev: 2.2, edge: 0.22, gloss: 0.1, ao: 0 });
  // the windings
  const cb = arcBand(0, 0, R1 + 2.2, R2 - 2.2, a0 + 0.06, a1 - 0.06, 1);
  P.plate(cb, COPPER, { m: 'gold', h: 0.7, bev: 0.9, ao: 0.4, hi: 0.5 });
  A.save(); A.clip(cb.p); R.save(); R.clip(cb.p);
  A.lineWidth = 0.55; R.lineWidth = 0.6;
  A.beginPath(); R.beginPath();
  for (let a = a0 + 0.06; a < a1 - 0.06; a += 0.0105) { const cs = Math.cos(a), sn = Math.sin(a); A.moveTo(cs * R1, sn * R1); A.lineTo(cs * R2, sn * R2); R.moveTo(cs * R1, sn * R1); R.lineTo(cs * R2, sn * R2); }
  A.strokeStyle = 'rgba(46,18,4,0.6)'; A.stroke(); R.strokeStyle = 'rgba(0,0,0,0.4)'; R.stroke();
  A.restore(); R.restore();
  // clamps, outer insulators, a node in the middle
  for (const t of [0.22, 0.5, 0.78]) {
    const a = lerp(a0, a1, t);
    P.save(); P.rotate(a + Math.PI / 2);
    bronze(P, rrect(-2.6, -R2 - 1.6, 5.2, R2 - R1 + 3.2, 1.2), STORM.bronzeL, { h: 0.82, bev: 0.7 });
    P.rivets([[0, -R2 + 0.4], [0, -R1 - 0.4]], 0.55);
    if (t !== 0.5) P.at(0, -R2 - 1.6, Math.PI, () => insulators(P, -0.4, 2, 6.4, 5.2, 2.4, 1.8));
    else { P.recess(circ(0, -RM, 2.2), C.ink, { h: 0.6 }); P.lamp(0, -RM, 1.4, STORM.vi, { socket: false }); }
    P.restore();
  }
  // electrodes at both ends
  const ends = [];
  for (const [a, sg] of [[a0, -1], [a1, 1]]) {
    P.save(); P.rotate(a + Math.PI / 2);
    bronze(P, rrect(-4.2, -R2 - 1.4, 8.4, R2 - R1 + 2.8, 2), STORM.bronze, { h: 0.84, bev: 1 });
    P.restore();
    const x = Math.cos(a + sg * 0.035) * RM, y = Math.sin(a + sg * 0.035) * RM;
    bronze(P, circ(x, y, 5.4), STORM.bronzeL, { h: 0.9, bev: 1.4, gloss: 0.35 });
    eye(P, x, y, 3.4, STORM.vi, { socket: false, blades: 0, h: 0.95 });
    ends.push([x, y]);
  }
  // the energised inner conduit and the outer gold rail
  P.recess(arcBand(0, 0, R1 - 4.4, R1 - 0.4, a0 + 0.03, a1 - 0.03, 1.2), C.ink, { h: 0.36 });
  P.glow(arcBand(0, 0, R1 - 3.1, R1 - 1.7, a0 + 0.04, a1 - 0.04, 0.6), STORM.vi, { core: 0.55, h: 0.4 });
  bronze(P, arcBand(0, 0, R2 + 0.4, R2 + 2.0, a0 + 0.02, a1 - 0.02, 0.6), C.gold, { h: 0.7, bev: 0.4, ao: 0.3 });
  radialCopy(P, [-60, -115, 60, -76], 6);
  // lightning jumping the gaps (each one different)
  const turn = ([x, y], k) => { const a = (k / 6) * TAU; return [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)]; };
  for (let s = 0; s < 6; s++) {
    const p = turn(ends[1], s), q = turn(ends[0], s + 1);
    for (let k = 0; k < 2; k++) lightning(P, boltPath(rng, p[0], p[1], q[0], q[1], 0.45, 5), k ? 0.5 : 0.85, STORM.vi, k ? 0.75 : 1);
  }
});

def('boss9_pylone', 40, 90, (P) => {
  const { A, E } = P, rng = P.rng;
  // the clamp that holds it (top)
  bronze(P, sym([[0, -44.6], [12, -44.2, 2], [13.6, -38, 2], [10, -32.6, 2], [0, -32.2]]), STORM.bronzeD, { h: 0.6, bev: 1.4, ao: 0 });
  bronze(P, rrect(-9, -42.6, 18, 5.4, 1.6), STORM.bronzeL, { h: 0.72, bev: 0.8 });
  P.rivets([[-10.4, -36], [10.4, -36], [-6, -40], [6, -40]], 0.5);
  P.lamp(0, -36.4, 1.0, STORM.vi);
  // the rod
  P.plate(rrect(-2.6, -33, 5.2, 58, 1.2), C.steelD, { m: 'steel', h: 0.6, bev: 0.8 });
  insulators(P, -31, 7, 25, 17, 4.3, 2.8);
  coil(P, -7, 1.6, 14, 15, 11);
  P.plate(rrect(-8.4, 0.4, 16.8, 2.4, 1), STORM.bronzeL, { m: 'gold', h: 0.8, bev: 0.5, ao: 0.4 });
  P.plate(rrect(-8.4, 16.4, 16.8, 2.4, 1), STORM.bronzeL, { m: 'gold', h: 0.8, bev: 0.5, ao: 0.4 });
  // the electrode cone and its tip
  const cone = sym([[0, 19], [6.4, 19.4, 1], [2.2, 33, 0.6], [0, 34]]);
  bronze(P, cone, STORM.bronze, { h: 0.82, bev: 1.4, gloss: 0.35 });
  P.eline(line([[0, 21], [0, 32]]), STORM.vi, 0.6, { core: 0.6 });
  const tip = [0, 38.2];
  const tg = E.createRadialGradient(tip[0], tip[1], 0, tip[0], tip[1], 7);
  tg.addColorStop(0, css(WHITE)); tg.addColorStop(0.35, css(mix(STORM.vi, WHITE, 0.55))); tg.addColorStop(1, css(STORM.vi, 0));
  E.save(); E.globalCompositeOperation = 'lighter'; E.fillStyle = tg; E.beginPath(); E.arc(tip[0], tip[1], 7, 0, TAU); E.fill(); E.restore();
  const tA = A.createRadialGradient(tip[0], tip[1], 0, tip[0], tip[1], 6.6);
  tA.addColorStop(0, 'rgba(255,255,255,1)'); tA.addColorStop(0.45, 'rgba(226,190,255,0.75)'); tA.addColorStop(1, 'rgba(170,90,255,0)');
  A.fillStyle = tA; A.beginPath(); A.arc(tip[0], tip[1], 6.6, 0, TAU); A.fill();
  P.rel(circ(tip[0], tip[1], 3.6), 0.9, 1.8, 0.6);
  for (let i = 0; i < 5; i++) {
    const a = rad(-20 + i * 50) + (rng() - 0.5) * 0.4, l = lerp(4.5, 6.4, rng());
    lightning(P, boltPath(rng, tip[0] + Math.cos(a) * 2.6, tip[1] + Math.sin(a) * 2.6, tip[0] + Math.cos(a) * l, tip[1] + Math.sin(a) * Math.min(l, 6.2), 0.5, 3), 0.32, STORM.vi, 0.85);
  }
  sparkle(P, tip[0], tip[1], 5, 0.95);
});
// ===== sector 10, final boss "L'Architecte": an obsidian mask and its four hands (black, white, gold)

const OBS = { k: [6, 6, 11], d: [15, 15, 23], sheen: [66, 72, 102], spec: [214, 222, 255] };
const KIN = { gold: [232, 182, 92], light: [255, 228, 160], dark: [150, 100, 40], glow: [255, 184, 80] };

// the normal of a flat polygon of [x, y, z] points (Newell) and its key-light terms
function polyLight(pts) {
  let nx = 0, ny = 0, nz = 0;
  for (let i = 0; i < pts.length; i++) { const a = pts[i], b = pts[(i + 1) % pts.length]; nx += (a[1] - b[1]) * (a[2] + b[2]); ny += (a[2] - b[2]) * (a[0] + b[0]); nz += (a[0] - b[0]) * (a[1] + b[1]); }
  if (nz < 0) { nx = -nx; ny = -ny; nz = -nz; }
  const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
  const d = Math.max(0, nx * L3[0] + ny * L3[1] + nz * L3[2]);
  const hx = L3[0], hy = L3[1], hz = L3[2] + 1, hl = Math.hypot(hx, hy, hz);
  return { nx, ny, nz, d, s: Math.max(0, (nx * hx + ny * hy + nz * hz) / hl) };
}
// one polished obsidian facet: flat-shaded from its normal, a glossy ramp, a crisp lit edge
function obsidian(P, pts3, o = {}) {
  const { A, R } = P, L = polyLight(pts3);
  const sh = poly(pts3.map((p) => [p[0], p[1]]));
  let col = mix(OBS.k, OBS.sheen, Math.pow(L.d, 2.4) * (o.sheen ?? 0.95));
  col = mix(col, OBS.spec, Math.pow(L.s, 36) * 0.85);
  const b = sh.b, cx = sh.cx, cy = sh.cy, ex = Math.max(b[2] - b[0], b[3] - b[1]) * 0.6;
  const g = A.createLinearGradient(cx + L3[0] * ex, cy + L3[1] * ex, cx - L3[0] * ex, cy - L3[1] * ex);
  g.addColorStop(0, css(shade(col, 1.5))); g.addColorStop(0.45, css(col)); g.addColorStop(1, css(shade(col, 0.55)));
  A.fillStyle = g; A.strokeStyle = css(col); A.lineWidth = 0.25; A.fill(sh.p); A.stroke(sh.p);
  const z = pts3.reduce((s, p) => s + p[2], 0) / pts3.length;
  R.fillStyle = gray(0.3 + z * (o.zk ?? 0.016)); R.strokeStyle = R.fillStyle; R.lineWidth = 0.25; R.fill(sh.p); R.stroke(sh.p);
  P.occlude(sh);
  return { sh, L };
}
// a kintsugi vein: an irregular gold seam along a jagged path, raised and glowing warm
function kintsugi(P, pts, w, rng) {
  const { A, E, R } = P;
  const L = [], Rt = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)], dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1;
    const t = i / (pts.length - 1), ww = w * lerp(0.55, 1.15, rng()) * (1 - 0.65 * t * t) * 0.5;
    L.push([pts[i][0] - (dy / l) * ww, pts[i][1] + (dx / l) * ww]); Rt.push([pts[i][0] + (dy / l) * ww, pts[i][1] - (dx / l) * ww]);
  }
  const sh = poly(L.concat(Rt.reverse()));
  E.save(); E.globalCompositeOperation = 'lighter'; E.lineCap = 'round'; E.lineJoin = 'round';
  E.strokeStyle = css(KIN.glow, 0.2); E.lineWidth = w * 2.6; E.stroke(line(pts).p);
  E.restore();
  P.ao(sh, 0.5, 0.8, 0.4);
  const g = A.createLinearGradient(-30, -60, 30, 60);
  g.addColorStop(0, css(KIN.light)); g.addColorStop(0.35, css(KIN.gold)); g.addColorStop(0.6, css(KIN.light)); g.addColorStop(1, css(KIN.dark));
  A.fillStyle = g; A.fill(sh.p);
  E.fillStyle = css(shade(KIN.glow, 0.78)); E.fill(sh.p);
  E.save(); E.lineCap = 'round'; E.strokeStyle = css(mix(KIN.glow, WHITE, 0.7)); E.lineWidth = w * 0.3; E.stroke(line(pts).p); E.restore();
  A.save(); A.lineCap = 'round'; A.lineJoin = 'round'; A.translate(-0.2, -0.3); A.strokeStyle = 'rgba(255,246,214,0.85)'; A.lineWidth = w * 0.25; A.stroke(line(pts).p); A.restore();
  R.fillStyle = gray(0.92); R.fill(sh.p);
}
// a jagged crack path from a to b
function crackPath(rng, pts, jit) {
  const out = [pts[0]];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1], n = 3;
    for (let k = 1; k <= n; k++) { const t = k / n; out.push(k === n ? b : [lerp(a[0], b[0], t) + (rng() - 0.5) * jit, lerp(a[1], b[1], t) + (rng() - 0.5) * jit]); }
  }
  return out;
}
// a gold line with a warm glow (the halo, inlays)
function goldLine(P, sh, w, a = 1, ga = 0.7) {
  const { A, E } = P;
  for (const c of [A, E]) { c.save(); c.lineCap = 'round'; c.lineJoin = 'round'; }
  E.globalCompositeOperation = 'lighter';
  E.strokeStyle = css(KIN.glow, 0.35 * ga); E.lineWidth = w * 3; E.stroke(sh.p);
  E.strokeStyle = css(mix(KIN.glow, WHITE, 0.35), ga); E.lineWidth = w; E.stroke(sh.p);
  A.strokeStyle = css(KIN.dark, a); A.lineWidth = w * 1.25; A.stroke(sh.p);
  A.strokeStyle = css(KIN.gold, a); A.lineWidth = w; A.stroke(sh.p);
  A.strokeStyle = css(KIN.light, a); A.lineWidth = w * 0.4; A.translate(-w * 0.15, -w * 0.2); A.stroke(sh.p);
  for (const c of [A, E]) c.restore();
  P.R.save(); P.R.lineCap = 'round'; P.R.strokeStyle = gray(0.8); P.R.lineWidth = w * 1.2; P.R.stroke(sh.p); P.R.restore();
}

def('boss10_masque', 160, 180, (P) => {
  const { A, E, R } = P, rng = P.rng;
  const hc = [0, -18];
  // ---- the halo: thin gold arcs of an astrolabe behind the head
  const arcAt = (r, a0, a1) => new Shape().M(hc[0] + Math.cos(rad(a0)) * r, hc[1] + Math.sin(rad(a0)) * r).arc(hc[0], hc[1], r, rad(a0), rad(a1));
  goldLine(P, arcAt(70.6, 0, 360), 1.1, 1, 0.9);
  for (let i = 0; i < 6; i++) goldLine(P, arcAt(64, i * 60 + 8, i * 60 + 52), 0.75, 1, 0.75);
  for (const [a0, a1] of [[150, 210], [-30, 30], [62, 118]]) goldLine(P, arcAt(77, a0, a1), 0.6, 1, 0.65);
  goldLine(P, arcAt(56.5, 180, 360), 0.5, 1, 0.55);
  const tickL = new Shape(), tickS = new Shape();
  for (let i = 0; i < 72; i++) {
    const a = rad(i * 5), r0 = i % 6 === 0 ? 66 : 68.4, cs = Math.cos(a), sn = Math.sin(a);
    (i % 6 === 0 ? tickL : tickS).M(hc[0] + cs * r0, hc[1] + sn * r0).L(hc[0] + cs * 69.8, hc[1] + sn * 69.8);
  }
  goldLine(P, tickL, 0.55, 1, 0.5); goldLine(P, tickS, 0.32, 1, 0.5);
  for (let i = 0; i < 12; i++) {
    const a = rad(i * 30 + 15), x = hc[0] + Math.cos(a) * 64, y = hc[1] + Math.sin(a) * 64;
    goldPlate(P, poly([[x, y - 2.2], [x + 1.5, y], [x, y + 2.2], [x - 1.5, y]]), { c: KIN.light, h: 0.85, bev: 0.5, ao: 0.2 });
    P.glow(circ(x, y, 0.55), [255, 246, 220], { core: 0.8, h: 0.9 });
  }
  const rays = new Shape();
  for (let i = 0; i < 16; i++) {
    const a = rad(-90 + (i - 7.5) * 11.25), r0 = 73, r1 = i % 2 ? 77.5 : 80;
    const x0 = hc[0] + Math.cos(a) * r0, y0 = hc[1] + Math.sin(a) * r0, x1 = hc[0] + Math.cos(a) * r1, y1 = hc[1] + Math.sin(a) * r1;
    if (y1 < -88.5 || Math.abs(x1) > 78.5) continue;
    rays.M(x0, y0).L(x1, y1);
  }
  goldLine(P, rays, 0.45, 1, 0.6);
  // ---- a crown of obsidian shards
  for (const [bx, by, ang, len, wd] of [[0, -68, 0, 19.8, 6], [-15, -69, -0.36, 19, 5.4], [15, -69, 0.36, 19, 5.4], [-31, -62, -0.72, 17, 4.8], [31, -62, 0.72, 17, 4.8]]) {
    P.at(bx, by, ang, () => {
      const tipY = -len;
      obsidian(P, [[0, tipY, 10], [-wd, -2, 4], [0, 0, 8]], { zk: 0.02 });
      obsidian(P, [[0, tipY, 10], [wd, -2, 4], [0, 0, 8]], { zk: 0.02 });
      goldLine(P, line([[-wd, -2], [0, tipY], [wd, -2]]), 0.5, 1, 0.55);
      goldLine(P, line([[0, tipY + 1], [0, -1]]), 0.3, 0.8, 0.35);
      goldPlate(P, poly([[0, tipY], [1.5, tipY + 3.6], [0, tipY + 5], [-1.5, tipY + 3.6]]), { c: KIN.light, h: 0.95, bev: 0.4, ao: 0.2 });
    });
  }
  // ---- obsidian blades swept back from the temples
  P.sym(() => {
    for (const bl of [[[43, -52, 6], [70, -63, 2], [73, -50, 2], [48, -22, 6]], [[46, -18, 6], [69, -14, 2], [66, -2, 2], [45, 8, 6]]]) {
      const mid = [(bl[1][0] + bl[2][0]) / 2, (bl[1][1] + bl[2][1]) / 2, 8];
      obsidian(P, [bl[0], bl[1], mid], { zk: 0.02 }); obsidian(P, [bl[0], mid, bl[2], bl[3]], { zk: 0.02 });
      goldLine(P, line([bl[0], bl[1], bl[2], bl[3]].map((p) => [p[0], p[1]])), 0.55, 1, 0.55);
      goldLine(P, line([[bl[0][0], bl[0][1]], [mid[0], mid[1]]]), 0.28, 0.8, 0.3);
    }
  });
  // ---- the mask: hand-built facets (x, y, z), right half mirrored
  const V = {
    T0: [0, -74, 14], T1: [22, -72.5, 10], T2: [42, -62, 4], T3: [50, -36, 2], T4: [48.5, -8, 3], T5: [43, 22, 3], T6: [31, 52, 4], T7: [15, 74, 6], T8: [0, 86, 8],
    F0: [0, -53, 22], F1: [25, -53, 15], B0: [0, -29, 31], B1: [21, -31, 25], B2: [40, -31, 11], E0: [0, -16, 19], E1: [22, -17, 14], E2: [41, -16, 6],
    N0: [0, -6, 32], K1: [22, -5, 22], K2: [39, 3, 11], N1: [0, 24, 28], K3: [24, 25, 18], J0: [0, 52, 22], J1: [18, 50, 14], C0: [0, 71, 15],
  };
  const F = [['T0', 'T1', 'F1', 'F0'], ['T1', 'T2', 'F1'], ['T2', 'T3', 'B2', 'F1'], ['F0', 'F1', 'B1', 'B0'], ['F1', 'B2', 'B1'],
    ['B0', 'B1', 'E1', 'E0'], ['B1', 'B2', 'E2', 'E1'], ['B2', 'T3', 'E2'], ['E0', 'E1', 'K1', 'N0'], ['E1', 'E2', 'K2', 'K1'], ['E2', 'T3', 'T4', 'K2'], ['N0', 'K1', 'K3', 'N1'], ['K1', 'K2', 'K3'], ['K2', 'T4', 'T5', 'K3'],
    ['N1', 'K3', 'J1', 'J0'], ['K3', 'T5', 'T6', 'J1'], ['J0', 'J1', 'T7', 'C0'], ['J1', 'T6', 'T7'], ['C0', 'T7', 'T8']];
  const outline = sym(['T0', 'T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8'].map((k) => [V[k][0], V[k][1]]));
  P.ao(outline, 0.6, 3, 1.2);
  A.fillStyle = css(OBS.k); A.fill(outline.p);
  const edges = [];
  for (const sgn of [1, -1]) for (const f of F) {
    const pts = f.map((k) => [V[k][0] * sgn, V[k][1], V[k][2]]);
    obsidian(P, sgn > 0 ? pts : pts.slice().reverse());
    for (let i = 0; i < pts.length; i++) edges.push([pts[i], pts[(i + 1) % pts.length]]);
  }
  // ridges catch a hairline of light
  A.save(); A.lineCap = 'round';
  for (const [p, q] of edges) {
    if (Math.abs(p[0]) > 47.5 && Math.abs(q[0]) > 47.5) continue;
    A.strokeStyle = 'rgba(176,186,236,0.22)'; A.lineWidth = 0.32; A.beginPath(); A.moveTo(p[0], p[1]); A.lineTo(q[0], q[1]); A.stroke();
  }
  A.restore();
  // polished reflections: two long diagonal streaks
  P.save(); P.clip(outline);
  for (const [x, w, a] of [[-26, 7, 0.1], [-12, 2.4, 0.13], [22, 3, 0.06]]) {
    A.save(); A.translate(x, 0); A.rotate(0.38); A.fillStyle = `rgba(200,210,255,${a})`; A.fillRect(-w / 2, -100, w, 200); A.restore();
  }
  // the universe inside the stone: faint stars
  for (let i = 0; i < 70; i++) {
    const x = (rng() - 0.5) * 92, y = lerp(-70, 80, rng()), r = rng() < 0.1 ? 0.45 : 0.22;
    A.fillStyle = `rgba(220,226,255,${lerp(0.25, 0.7, rng())})`; A.beginPath(); A.arc(x, y, r, 0, TAU); A.fill();
    if (r > 0.3) { E.fillStyle = 'rgba(200,210,255,0.5)'; E.beginPath(); E.arc(x, y, r, 0, TAU); E.fill(); }
  }
  P.restore();
  // ---- geometric engravings, inlaid with a thread of gold
  const eng = (sh, glow = 0.45) => { P.seam(sh, { w: 0.6, a: 0.7, hi: 0.12, d: 0.35 }); goldLine(P, sh, 0.28, 0.9, glow); };
  const engA = new Shape(), engB = new Shape(), engC = new Shape();
  engA.circle(0, -50, 9.5); engA.poly([[0, -59.5], [8.2, -45.2], [-8.2, -45.2]]); engA.poly([[0, 60], [4, 66.5], [-4, 66.5]]);
  engB.circle(0, -50, 3.2);
  for (const r of [13.5, 17]) engC.M(Math.cos(rad(200)) * r, -50 + Math.sin(rad(200)) * r).arc(0, -50, r, rad(200), rad(340));
  for (const sg of [1, -1]) {
    for (let i = 0; i < 3; i++) engC.M(sg * (9 + i * 3), 6 + i * 4.5).L(sg * (33 - i * 2), 1 + i * 6);
    engC.M(sg * 30, -46).L(sg * 40, -38).L(sg * 40, -30);
    engC.M(sg * 6, 40).L(sg * 16, 38);
    for (let i = 0; i < 7; i++) { const [x, y] = sampleLine([[42, -62], [50, -36], [48.5, -8], [43, 22], [31, 52]], 0.06 + i * 0.14); engC.M(sg * (x - 3.2), y).L(sg * (x - 1.6), y); }
  }
  eng(engA, 0.45); eng(engB, 0.6); eng(engC, 0.24);
  // a thin gilded edge around the whole mask
  P.save(); P.clip(outline);
  const inset = sym(['T0', 'T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8'].map((k) => [V[k][0] * 0.975, (V[k][1] - 6) * 0.975 + 6]));
  goldLine(P, inset, 0.6, 1, 0.55);
  P.restore();
  P.rim(outline, 0.55, 0.3, 0.6);
  reliefRim(P, outline, 0.5, 3);
  // ---- kintsugi: the mask was broken and mended with gold
  for (const path of [
    [[-5, -74], [-9, -63], [-3, -55], [-11, -42], [-7, -31], [-14, -20]],
    [[49.6, -42], [41, -37], [35, -26], [27, -21]],
    [[13, -12], [19, -1], [11, 11], [20, 23], [15, 35], [24, 47], [19, 60], [25, 70]],
    [[-48, -2], [-38, 5], [-35, 17], [-24, 23], [-27, 37], [-16, 49], [-11, 63], [-3, 75], [0, 85]],
    [[-41, -58], [-30, -53], [-24, -44]],
    [[24, 47], [33, 44], [38, 36]],
    [[-27, 37], [-38, 40], [-41, 33]],
  ]) kintsugi(P, crackPath(rng, path, 3), path.length > 5 ? 1.7 : 1.2, rng);
  // ---- the eye: one horizontal slit, burning white
  const slit = new Shape().M(-43, -16.5).C(-24, -21.5, 24, -21.5, 43, -16.5).C(24, -11.2, -24, -11.2, -43, -16.5).Z();
  const glowS = new Shape().M(-40, -16.5).C(-22, -20, 22, -20, 40, -16.5).C(22, -12.6, -22, -12.6, -40, -16.5).Z();
  P.recess(slit, [4, 4, 8], { h: 0.4, lo: 0.9, rw: 0.7 });
  E.save(); E.clip(outline.p); E.globalCompositeOperation = 'lighter';
  const sp = E.createRadialGradient(0, -16, 0, 0, -16, 46);
  sp.addColorStop(0, 'rgba(255,240,210,0.5)'); sp.addColorStop(0.5, 'rgba(255,200,120,0.18)'); sp.addColorStop(1, 'rgba(255,190,100,0)');
  E.save(); E.translate(0, -16); E.scale(1, 0.32); E.translate(0, 16); E.fillStyle = sp; E.fillRect(-80, -80, 160, 160); E.restore();
  E.restore();
  P.glow(glowS, [255, 236, 200], { core: 0.95, cb: 2.2, aw: 0.9, h: 0.5 });
  const core = new Shape().M(-34, -16.4).C(-18, -18.2, 18, -18.2, 34, -16.4).C(18, -14.6, -18, -14.6, -34, -16.4).Z();
  E.fillStyle = '#fff'; E.fill(core.p); A.fillStyle = '#fff'; A.fill(core.p);
  sparkle(P, 0, -16.4, 9, 1);
  sparkle(P, -38, -16.5, 3, 0.8); sparkle(P, 38, -16.5, 3, 0.8);
  // the jewel under the chin
  goldPlate(P, poly([[0, 79], [4.4, 84], [0, 89.4], [-4.4, 84]], 0.5), { c: KIN.gold, h: 0.9, bev: 0.8, ao: 0.4 });
  P.lamp(0, 84.2, 1.6, [255, 240, 210], { socket: false, halo: 2 });
});

def('boss10_main', 64, 100, (P) => {
  const { A, E, R } = P, rng = P.rng;
  // ---- the cuff (wrist, at the top)
  const cuff = sym([[0, -49.4], [13, -49, 2], [15.6, -42, 2], [15, -33, 2], [0, -32]]);
  obsidian(P, [[0, -49.4, 10], [15.6, -42, 4], [15, -33, 4], [0, -32, 10]]);
  obsidian(P, [[0, -49.4, 10], [-15.6, -42, 4], [-15, -33, 4], [0, -32, 10]]);
  goldPlate(P, rrect(-15.6, -38.6, 31.2, 3.4, 1.2), { c: KIN.gold, h: 0.85, bev: 0.6 });
  goldPlate(P, rrect(-13.4, -48.6, 26.8, 2.2, 1), { c: KIN.dark, h: 0.8, bev: 0.4 });
  // ---- the thumb (left of the palm)
  const thumb = [[-17, -22], [-25, -10], [-28.5, 4], [-28, 14]];
  for (let i = 0; i < 3; i++) {
    const [x0, y0] = thumb[i], [x1, y1] = thumb[i + 1], w0 = 8.6 - i * 1.6, w1 = 7.2 - i * 1.7;
    const dx = x1 - x0, dy = y1 - y0, l = Math.hypot(dx, dy), nx = -dy / l, ny = dx / l;
    obsidian(P, [[x0 + nx * w0 / 2, y0 + ny * w0 / 2, 4], [x1 + nx * w1 / 2, y1 + ny * w1 / 2, 4], [x1, y1, 9], [x0, y0, 9]]);
    obsidian(P, [[x0 - nx * w0 / 2, y0 - ny * w0 / 2, 4], [x1 - nx * w1 / 2, y1 - ny * w1 / 2, 4], [x1, y1, 9], [x0, y0, 9]]);
    if (i < 2) goldPlate(P, oval(x1, y1, w1 * 0.55, 1.6, Math.atan2(dy, dx) + Math.PI / 2), { c: KIN.gold, h: 0.9, bev: 0.5, ao: 0.4 });
  }
  goldPlate(P, poly([[-28, 14], [-26.4, 17.6], [-29.4, 18.8]], 0.3), { c: KIN.light, h: 0.95, bev: 0.3, ao: 0.2 });
  // ---- the fingers, pointing down
  const fingers = [[-14.6, 7.5, 32, 7.6], [-4.9, 8.5, 39.5, 8.4], [4.9, 8.5, 38.6, 8.4], [14.6, 7.5, 34, 7.8]];
  for (const [fx, fy, len, w] of fingers) {
    const joints = [fy, fy + len * 0.4, fy + len * 0.72, fy + len];
    for (let i = 0; i < 3; i++) {
      const y0 = joints[i] + (i ? 1.2 : 0), y1 = joints[i + 1] - (i < 2 ? 1.2 : 0), w0 = w * (1 - i * 0.12), w1 = i < 2 ? w * (1 - (i + 1) * 0.12) : 0.6;
      const xo = fx + (fx > 0 ? 1 : -1) * i * 0.4;
      obsidian(P, [[xo, y0, 10], [xo - w0 / 2, y0 + 0.8, 4], [xo - w1 / 2, y1 - (i < 2 ? 0.8 : 0), 4], [xo, y1, 10]]);
      obsidian(P, [[xo, y0, 10], [xo + w0 / 2, y0 + 0.8, 4], [xo + w1 / 2, y1 - (i < 2 ? 0.8 : 0), 4], [xo, y1, 10]]);
      if (i < 2) goldPlate(P, rrect(xo - w1 / 2 - 0.3, y1 - 0.2, w1 + 0.6, 2.6, 1.1), { c: KIN.gold, h: 0.88, bev: 0.5, ao: 0.4 });
    }
    goldPlate(P, poly([[fx + (fx > 0 ? 0.8 : -0.8), fy + len - 3.4], [fx + (fx > 0 ? 0.8 : -0.8) + 1.3, fy + len - 1], [fx + (fx > 0 ? 0.8 : -0.8), fy + len + 1.2], [fx + (fx > 0 ? 0.8 : -0.8) - 1.3, fy + len - 1]], 0.2), { c: KIN.light, h: 0.95, bev: 0.3, ao: 0.2 });
  }
  // ---- the palm
  const palm = [[0, -33, 6], [15.4, -32.6, 4], [20.6, -14, 3], [19.6, 6, 3], [9.8, 9.6, 5], [0, 10, 6], [-9.8, 9.6, 5], [-19.6, 6, 3], [-20.6, -14, 3], [-15.4, -32.6, 4]];
  const palmSh = poly(palm.map((p) => [p[0], p[1]]));
  P.ao(palmSh, 0.55, 1.6, 0.6);
  const ctr = [0, -12, 1];
  for (let i = 0; i < palm.length; i++) obsidian(P, [palm[i], palm[(i + 1) % palm.length], ctr], { sheen: 0.8 });
  P.save(); P.clip(palmSh); goldLine(P, poly(palm.map((p) => [p[0] * 0.95, (p[1] + 12) * 0.96 - 12])), 0.5, 1, 0.45); P.restore();
  // knuckles: gold caps
  for (const [fx, fy, , w] of fingers) goldPlate(P, oval(fx, fy + 0.4, w * 0.56, 2, 0), { c: KIN.gold, h: 0.9, bev: 0.6, ao: 0.45 });
  // ---- the sigil in the palm, burning white
  const sg = (sh, w) => { E.save(); E.lineCap = 'round'; E.lineJoin = 'round'; E.globalCompositeOperation = 'lighter'; E.strokeStyle = 'rgba(255,236,200,0.45)'; E.lineWidth = w * 3.2; E.stroke(sh.p); E.strokeStyle = '#fff'; E.lineWidth = w; E.stroke(sh.p); E.restore(); A.save(); A.lineCap = 'round'; A.lineJoin = 'round'; A.strokeStyle = '#fff'; A.lineWidth = w; A.stroke(sh.p); A.restore(); R.save(); R.strokeStyle = gray(0.25); R.lineWidth = w * 1.2; R.stroke(sh.p); R.restore(); };
  P.recess(circ(0, -13, 11.4), [4, 4, 9], { h: 0.32, lo: 0.8 });
  const hg = E.createRadialGradient(0, -13, 0, 0, -13, 11.4);
  hg.addColorStop(0, 'rgba(255,240,214,0.5)'); hg.addColorStop(1, 'rgba(255,200,120,0.06)');
  E.fillStyle = hg; E.beginPath(); E.arc(0, -13, 11.4, 0, TAU); E.fill();
  sg(new Shape().circle(0, -13, 9.2), 0.7);
  sg(poly([[0, -21.4], [7.3, -8.8], [-7.3, -8.8]]), 0.55);
  sg(new Shape().M(-4.6, -11.6).Q(0, -15.6, 4.6, -11.6).Q(0, -8, -4.6, -11.6).Z(), 0.45);
  for (let i = 0; i < 8; i++) { const a = rad(i * 45 - 90), cs = Math.cos(a), sn = Math.sin(a); sg(line([[cs * 9.2, -13 + sn * 9.2], [cs * 10.6, -13 + sn * 10.6]]), 0.4); }
  dot(P, 0, -11.6, 1.6, [255, 255, 255]);
  // a vein of gold across the palm
  kintsugi(P, crackPath(rng, [[19.4, -24], [13, -26], [8, -22.6]], 1.6), 1.1, rng);
  kintsugi(P, crackPath(rng, [[-6, 4], [-10, -2], [-16, -3]], 1.4), 1.0, rng);
  goldPlate(P, rrect(-1.4, -31.4, 2.8, 5, 1), { c: KIN.light, h: 0.9, bev: 0.4, ao: 0.3 });
});
// ===== enemies of sectors 6–10 (point down)

def('lancier', 40, 48, (P) => {
  const mg = GLOW.magenta, red = GLOW.red, or = GLOW.orange;
  // swept fins, toward the rear
  P.sym(() => {
    const fin = poly([[3.2, -2, 0.3], [17.8, -19.6, 0.4], [18.6, -16.8, 0.3], [14.6, -10, 0.3], [4.2, 7, 0.3]]);
    P.plate(fin, C.gun, { m: 'gun', h: 0.44, bev: 0.8, ao: 0, hi: 0.5 });
    P.plate(poly([[4.6, -1, 0.3], [13.6, -12.4, 0.3], [13.4, -9.6, 0.3], [5.2, 3, 0.3]]), C.gunL, { m: 'gun', h: 0.5, bev: 0.5 });
    P.hazard(poly([[15.6, -18.6, 0.2], [17.8, -19.6, 0.3], [18.6, -16.8, 0.3], [16.8, -14.6, 0.2]]), { sw: 0.6, h: 0.5, ao: 0 });
    P.eline(line([[5.2, -3.4], [15.8, -16.4]]), mg, 0.4, { h: 0.5 });
    P.lamp(17.2, -16.4, 0.5, red, { socket: false });
    // canards near the lance
    P.plate(poly([[2.2, 8.6, 0.2], [6.6, 6, 0.2], [6.2, 7.6, 0.2], [2.4, 12, 0.2]]), C.gunL, { m: 'gun', h: 0.5, bev: 0.4, ao: 0 });
  });
  // the needle hull
  const body = sym([[0, -21.6], [2.6, -20.6, 0.6], [4.4, -12, 1], [4.6, -2, 1], [3.2, 8, 0.8], [1.6, 16, 0.4], [0.5, 22.8, 0.1], [0, 23.6]]);
  P.plate(body, C.gunL, { m: 'gun', h: 0.68, bev: 1.8, edge: 0.3, gloss: 0.15 });
  const spine = sym([[0, -18.4], [1.6, -17.4, 0.4], [2.2, -4, 0.6], [1.2, 8, 0.4], [0, 10]]);
  P.plate(spine, C.gun, { m: 'gun', h: 0.76, bev: 0.7 });
  bands(P, body, [-14, -9, 12], { a: 0.45 });
  P.vent(-1.6, -15.4, 3.2, 4.4, 3, { glow: shade(or, 0.7) });
  P.recess(sym([[0, -3], [1.4, -2.2, 0.4], [1.2, 2.6, 0.4], [0, 3.6]]), C.ink, { h: 0.5 });
  P.glow(sym([[0, -2.2], [0.8, -1.6, 0.3], [0.6, 1.8, 0.3], [0, 2.6]]), red, { core: 0.7, h: 0.55 });
  // the lance: an energy channel ending in a hot tip
  P.recess(sym([[0, 10.4], [0.9, 11, 0.3], [0.55, 20.4, 0.2], [0, 21.4]]), C.ink, { h: 0.5 });
  P.eline(line([[0, 11.2], [0, 20.8]]), mg, 0.7, { core: 0.75, h: 0.6 });
  dot(P, 0, 22.2, 1.9, [255, 150, 230]);
  // the engine, bright, at the rear
  P.nozzle(oval(0, -20.8, 2.6, 1.3), or, { c: C.gunD });
  dot(P, 0, -21.2, 2.2, [255, 210, 150], 0.9);
});

def('gardien', 70, 64, (P) => {
  const mg = GLOW.magenta, red = GLOW.red, or = GLOW.orange;
  // ---- the shield emitter at the front: a curved bar on two pylons
  P.sym(() => {
    P.plate(poly([[12, 8, 1], [18, 7, 1], [22.6, 19, 1], [17.6, 21, 1]]), C.gunD, { m: 'gun', h: 0.5, bev: 0.7, ao: 0 });
    P.plate(rrect(16.4, 9.6, 2.6, 8.6, 0.6), C.steelD, { m: 'steel', h: 0.62, bev: 0.4 });
  });
  const arcO = (r, a0, a1) => arcBand(0, -24, r - 3.6, r, rad(a0), rad(a1), 1.2);
  const bar = arcO(54.6, 52, 128);
  P.plate(bar, C.gun, { m: 'gun', h: 0.62, bev: 1.4, edge: 0.3, hi: 0.5 });
  P.recess(arcBand(0, -24, 52, 53.8, rad(55), rad(125), 0.6), C.ink, { h: 0.45 });
  P.glow(arcBand(0, -24, 52.3, 53.5, rad(56), rad(124), 0.4), mg, { core: 0.7, cb: 1.2, h: 0.5 });
  for (const a of [64, 90, 116]) {
    const x = Math.cos(rad(a)) * 52.6, y = -24 + Math.sin(rad(a)) * 52.6;
    P.plate(circ(x, y, 2.2), C.gunL, { m: 'gun', h: 0.74, bev: 0.6, ao: 0.3 });
    P.lamp(x, y, 1.1, mg, { socket: false, halo: 2 });
  }
  for (const s of [-1, 1]) { const a = rad(90 + s * 36); P.hazard(poly([[Math.cos(a - 0.05) * 51, -24 + Math.sin(a - 0.05) * 51], [Math.cos(a - 0.05) * 54.6, -24 + Math.sin(a - 0.05) * 54.6], [Math.cos(a + 0.05) * 54.6, -24 + Math.sin(a + 0.05) * 54.6], [Math.cos(a + 0.05) * 51, -24 + Math.sin(a + 0.05) * 51]]), { sw: 0.8, h: 0.66, ao: 0.2 }); }
  // ---- the wide armoured hull
  const hull = sym([[0, -29.4], [14, -29, 2], [26, -24.4, 2.4], [33.4, -14, 2.4], [33, -2, 2.4], [26, 8, 2], [12, 12.4, 2], [0, 13]]);
  P.plate(hull, C.gun, { m: 'gun', h: 0.55, bev: 2.6, edge: 0.22, hi: 0.45 });
  P.sym(() => {
    const ap = poly([[13, -26.4, 1.2], [24.4, -22.4, 1.4], [30.4, -13, 1.4], [30, -3, 1.4], [16, -3, 1.2], [12, -12, 1.2]]);
    P.plate(ap, C.gunL, { m: 'gun', h: 0.64, bev: 1 });
    P.plate(poly([[16, 0, 1.2], [29.4, 0, 1.4], [24.4, 6.6, 1.2], [13.6, 9.6, 1.2]]), C.gunL, { m: 'gun', h: 0.64, bev: 1 });
    P.seam(line([[14, -14], [30, -12]]), { w: 0.28 });
    P.vent(18, -20, 6, 5, 4, { glow: shade(or, 0.6) });
    P.rivets([[14.6, -24.4], [23.4, -21], [28.4, -5], [17.6, -5], [27, 1.6], [15.6, 7.6]], 0.34);
    P.hazard(poly([[26.6, -11, 0.3], [31.2, -10, 0.3], [31, -5, 0.3], [26.4, -5.4, 0.3]]), { sw: 0.8, h: 0.68 });
    P.lamp(31, 0.6, 0.6, red);
    P.nozzle(oval(9.6, -28.6, 3.2, 1.3), or, { c: C.gunD });
  });
  P.nozzle(oval(0, -29, 3, 1.2), or, { c: C.gunD });
  // the central block and its turret
  const core = sym([[0, -26], [8.4, -25, 1.4], [10.4, -8, 1.4], [8.4, 9, 1.4], [0, 11]]);
  P.plate(core, C.gunL, { m: 'gun', h: 0.72, bev: 1.6, gloss: 0.12 });
  bands(P, core, [-19, -14], { a: 0.45 });
  P.plate(circ(0, -1, 5.6), C.gun, { m: 'gun', h: 0.8, bev: 1.4, gloss: 0.15 });
  P.sym(() => P.plate(rrect(0.8, -1, 1.4, 9.6, 0.4), C.steelD, { m: 'steel', h: 0.84, bev: 0.3 }));
  eye(P, 0, -1.6, 2.0, mg, { socket: false, blades: 6, h: 0.9 });
  P.recess(sym([[0, 7.4], [4.4, 7.2, 0.4], [4.2, 9.4, 0.4], [0, 10]]), C.ink, { h: 0.55 });
  P.glow(sym([[0, 7.9], [3.6, 7.8, 0.3], [3.4, 9, 0.3], [0, 9.4]]), red, { core: 0.6, h: 0.55 });
});

def('fantome', 44, 44, (P) => {
  const { A, E, R } = P, rng = P.rng;
  // a ghost of a ship: translucent, torn, threaded with green light; wisps trail behind (top)
  const hull = sym([[0, -13], [5, -12.4, 1], [9, -6, 1], [17.6, 2, 0.6], [19.6, 9.4, 0.4], [14, 8.4, 0.4], [9.4, 11, 0.6], [5, 17.6, 0.6], [1.4, 21, 0.3], [0, 21.4]]);
  P.save();
  A.globalAlpha = 0.62; R.globalAlpha = 0.62;
  P.plate(hull, DEAD.l, { m: 'gun', h: 0.6, bev: 1.6, edge: 0.3, hi: 0.55, ao: 0 });
  P.restore();
  // tatters: torn holes and a ragged rear edge
  for (const c of [A, R]) {
    c.save(); c.globalCompositeOperation = 'destination-out'; c.fillStyle = '#000';
    for (const [x, y, r] of [[-11, 5, 2.2], [12.4, 4.4, 1.6], [-4, 12, 1.4], [7, -5, 1.3], [-14.6, 7.6, 1.2]]) {
      const pts = []; for (let i = 0; i < 7; i++) { const a = (i / 7) * TAU, rr = r * (i % 2 ? 0.55 : 1.1); pts.push([x + Math.cos(a) * rr, y + Math.sin(a) * rr]); }
      c.fill(poly(pts).p);
    }
    const rag = []; for (let i = 0; i <= 10; i++) { const x = lerp(-10, 10, i / 10); rag.push([x, -12 + (i % 2 ? 3.4 : 0.6) + rng() * 1.2]); }
    c.fill(poly([[-12, -16], [12, -16], ...rag.reverse()]).p);
    c.restore();
  }
  // tattered trailing strips of its hull, and the mist that leaves it
  for (const [x0, dx, w] of [[-8, -1.6, 3.4], [-2.6, 0.8, 2.8], [3.2, -0.6, 3], [8.6, 1.8, 3.2]]) {
    const pts = [[x0, -9], [x0 + dx, -13], [x0 - dx * 0.5, -16.6], [x0 + dx * 1.2, -20.2]];
    const st = ribbon(pts, w, w * 0.35, 16);
    A.fillStyle = css(DEAD.l, 0.3); A.fill(st.p);
    E.save(); E.globalCompositeOperation = 'lighter'; E.fillStyle = css(GHOST, 0.22); E.fill(st.p); E.restore();
    R.fillStyle = gray(0.45, 0.5); R.fill(st.p);
  }
  wisp(P, [[-4, -8], [-6, -14], [-3, -17.6], [-5, -20.6]], 3.6, 0.55);
  wisp(P, [[5, -8], [7, -13], [5, -16.6], [7.6, -20.6]], 3.2, 0.5);
  // its bones: ribs and keel, glowing
  P.save(); P.clip(hull);
  for (const y of [-6, 0, 6, 12]) P.eline(new Shape().M(-15 + Math.abs(y) * 0.3, y + 2).Q(0, y - 3, 15 - Math.abs(y) * 0.3, y + 2), GHOST, 0.45, { core: 0.6, h: 0.5 });
  P.restore();
  P.eline(line([[0, -10], [0, 19]]), GHOST, 0.7, { core: 0.7, h: 0.65 });
  // inner glow: the green soul of the ship
  E.save(); E.clip(hull.p); E.globalCompositeOperation = 'lighter';
  shadowOnly(E, P.m, css(GHOST, 0.55), 2.6 * P.k(), 0, 0, (c) => c.fill(hull.inv, 'evenodd'));
  E.restore();
  ecto(P, 0, 3, 8.5, 0.8);
  // a cabin with a ghostly eye, dead portholes
  const cab = sym([[0, -6], [3.6, -5.4, 1], [4.4, 1, 1], [2.6, 5, 0.8], [0, 5.6]]);
  P.save(); A.globalAlpha = 0.75; P.plate(cab, DEAD.base, { m: 'gun', h: 0.72, bev: 1, ao: 0 }); P.restore();
  eye(P, 0, 0, 2.2, GHOST, { socket: false, blades: 0, h: 0.85 });
  P.sym(() => { for (const [x, y] of [[8.4, 3.4], [12, 5.6], [5.6, 10.4]]) P.lamp(x, y, 0.55, GHOST, { socket: false }); });
  P.sym(() => P.lamp(18.6, 8.4, 0.55, GHOSTP, { socket: false, halo: 2.4 }));
  dot(P, 0, 20.4, 1.4, GHOSTP, 0.9);
});

def('foudre', 32, 32, (P) => {
  const { A, E } = P, rng = P.rng;
  const tips = [];
  // three prongs
  P.radial(3, () => {
    P.plate(poly([[-1.6, -7, 0.4], [1.6, -7, 0.4], [0.9, -13.4, 0.3], [-0.9, -13.4, 0.3]]), STORM.bronzeD, { m: 'gold', h: 0.55, bev: 0.5, ao: 0, hi: 0.5 });
    P.plate(rrect(-1.9, -10.6, 3.8, 1.4, 0.5), STORM.porcelain, { m: 'ceramic', h: 0.66, bev: 0.3, ao: 0.3 });
    P.plate(circ(0, -13.4, 1.6), STORM.bronzeL, { m: 'gold', h: 0.75, bev: 0.5, ao: 0.2 });
    P.lamp(0, -13.4, 0.85, STORM.vi, { socket: false });
  }, Math.PI);
  for (let i = 0; i < 3; i++) { const a = Math.PI + (i * TAU) / 3; tips.push([Math.sin(a) * 13.4, -Math.cos(a) * 13.4]); }
  // the sphere and its plasma window
  const sph = circ(0, 0, 8.4);
  P.plate(sph, C.gunL, { m: 'gun', h: 0.72, bev: 3.4, edge: 0.3, gloss: 0.22 });
  P.plate(ring(0, 0, 5.4, 6.6), STORM.bronze, { m: 'gold', h: 0.78, bev: 0.5, ao: 0.35 });
  boltRing(P, 0, 0, 6, 9, 0.28);
  P.recess(circ(0, 0, 5.4), C.ink, { h: 0.5, lo: 0.7 });
  const g = E.createRadialGradient(0, 0, 0, 0, 0, 5);
  g.addColorStop(0, css(WHITE)); g.addColorStop(0.35, css(mix(STORM.vi, WHITE, 0.45))); g.addColorStop(1, css(shade(STORM.vi, 0.5)));
  E.fillStyle = g; E.beginPath(); E.arc(0, 0, 5, 0, TAU); E.fill();
  const ga = A.createRadialGradient(-1, -1.2, 0, 0, 0, 5);
  ga.addColorStop(0, 'rgb(250,240,255)'); ga.addColorStop(0.5, 'rgb(190,130,255)'); ga.addColorStop(1, 'rgb(70,26,140)');
  A.fillStyle = ga; A.beginPath(); A.arc(0, 0, 5, 0, TAU); A.fill();
  P.save(); P.clip(circ(0, 0, 5));
  for (let i = 0; i < 4; i++) { const a = (i / 4) * TAU + rng(); lightning(P, boltPath(rng, 0, 0, Math.cos(a) * 5, Math.sin(a) * 5, 0.4, 3), 0.28, STORM.vi, 0.9); }
  P.restore();
  P.rel(circ(0, 0, 5), 0.8, 2.4, 0.5);
  A.fillStyle = 'rgba(255,255,255,0.85)'; A.beginPath(); A.ellipse(-1.8, -2.2, 1.3, 0.7, -0.6, 0, TAU); A.fill();
  // arcs leaping from prong to prong
  for (let i = 0; i < 3; i++) {
    const p = tips[i], q = tips[(i + 1) % 3];
    const m = [(p[0] + q[0]) * 0.62, (p[1] + q[1]) * 0.62];
    lightning(P, boltPath(rng, p[0], p[1], m[0], m[1], 0.35, 3).concat(boltPath(rng, m[0], m[1], q[0], q[1], 0.35, 3).slice(1)), 0.32, STORM.vi, 0.7);
  }
});
// ===== pickups

// faceted gem: facets shaded flat by their orientation to the light
function gem(P, pts, cx, cy, dark, light, glow) {
  const { A, E } = P;
  const L = P.ll();
  const outline = poly(pts);
  P.ao(outline, 0.5, 0.8, 0.4);
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    const mx = (p[0] + q[0]) / 2 - cx, my = (p[1] + q[1]) / 2 - cy, l = Math.hypot(mx, my) || 1;
    const lit = clamp(0.5 + 0.5 * ((mx / l) * L[0] + (my / l) * L[1]));
    const tri = poly([[cx, cy], p, q]);
    A.fillStyle = css(mix(dark, light, lit)); A.fill(tri.p);
    E.fillStyle = css(shade(glow, 0.35 + 0.65 * lit)); E.fill(tri.p);
  }
  for (const c of [A, E]) {
    c.save(); c.lineJoin = 'round'; c.strokeStyle = c === A ? 'rgba(255,255,255,0.65)' : css(mix(glow, WHITE, 0.7));
    c.lineWidth = 0.22; c.beginPath();
    for (const p of pts) { c.moveTo(cx, cy); c.lineTo(p[0], p[1]); }
    c.stroke(); c.lineWidth = 0.3; c.stroke(outline.p); c.restore();
  }
  P.rel(outline, 0.85, 1.2, 0.5);
}

function sparkle(P, x, y, r, a = 1) {
  const { A, E } = P;
  for (const c of [A, E]) {
    c.save(); c.globalCompositeOperation = c === E ? 'lighter' : 'source-over';
    c.fillStyle = `rgba(255,255,255,${a})`;
    c.beginPath(); c.moveTo(x, y - r); c.quadraticCurveTo(x, y, x + r * 0.7, y); c.quadraticCurveTo(x, y, x, y + r); c.quadraticCurveTo(x, y, x - r * 0.7, y); c.quadraticCurveTo(x, y, x, y - r); c.fill();
    c.restore();
  }
}

def('cristal', 10, 12, (P) => {
  const pts = [[0, -5.7], [3.7, -2.5], [3.5, 2.4], [0, 5.7], [-3.5, 2.4], [-3.7, -2.5]];
  gem(P, pts, -0.5, -0.7, [10, 70, 110], [170, 245, 255], GLOW.cyan);
  sparkle(P, -1.6, -2.6, 2.0, 0.9);
});

def('reparation', 16, 16, (P) => {
  const gr = GLOW.green;
  const hex = []; for (let i = 0; i < 6; i++) { const a = rad(30 + i * 60); hex.push([Math.cos(a) * 7.6, Math.sin(a) * 7.6]); }
  P.plate(poly(hex, 1.2), C.white, { h: 0.6, bev: 1.6, edge: 0.3, gloss: 0.3, rw: 0.35 });
  const inn = []; for (let i = 0; i < 6; i++) { const a = rad(30 + i * 60); inn.push([Math.cos(a) * 5.4, Math.sin(a) * 5.4]); }
  P.recess(poly(inn, 0.8), C.graphite, { h: 0.4, lo: 0.7 });
  const cross = new Shape().poly([[-1.1, -3.9], [1.1, -3.9], [1.1, -1.1], [3.9, -1.1], [3.9, 1.1], [1.1, 1.1], [1.1, 3.9], [-1.1, 3.9], [-1.1, 1.1], [-3.9, 1.1], [-3.9, -1.1], [-1.1, -1.1]], 0.35);
  P.glow(cross, gr, { core: 0.7, cb: 1.4, h: 0.55 });
  P.rivets(hex.map(([x, y]) => [x * 0.86, y * 0.86]), 0.32);
});

def('bombe_bonus', 16, 16, (P) => {
  const or = GLOW.orange;
  const body = rrect(-4.6, -7.2, 9.2, 14.4, 4.2);
  P.plate(body, C.gun, { m: 'gun', h: 0.65, bev: 2.4, edge: 0.3, gloss: 0.25, hi: 0.55 });
  P.plate(rrect(-4.9, -7.4, 9.8, 3.4, 1.4), C.steel, { m: 'steel', h: 0.72, bev: 0.8 });
  P.plate(rrect(-4.9, 4.0, 9.8, 3.4, 1.4), C.steel, { m: 'steel', h: 0.72, bev: 0.8 });
  P.recess(rrect(-2.6, -3.4, 5.2, 6.8, 2.2), C.ink, { h: 0.45, lo: 0.7 });
  P.glow(rrect(-1.9, -2.7, 3.8, 5.4, 1.7), or, { core: 0.7, cb: 1.6, h: 0.5 });
  P.hazard(rrect(-4.75, -4.1, 1.6, 8.2, 0.5), { sw: 0.7, h: 0.66, ao: 0.2 });
  P.hazard(rrect(3.15, -4.1, 1.6, 8.2, 0.5), { sw: 0.7, h: 0.66, ao: 0.2 });
  P.lamp(0, -5.7, 0.5, or, { socket: false });
});

def('orbe_xp', 8, 8, (P) => {
  const { A, E } = P;
  const col = [110, 255, 190];
  const g = E.createRadialGradient(0, 0, 0, 0, 0, 3.9);
  g.addColorStop(0, 'rgb(255,255,255)'); g.addColorStop(0.35, css(mix(col, WHITE, 0.5))); g.addColorStop(0.7, css(col)); g.addColorStop(1, css(col, 0));
  E.fillStyle = g; E.beginPath(); E.arc(0, 0, 3.9, 0, TAU); E.fill();
  const s = circ(0, 0, 2.9);
  const ga = A.createRadialGradient(-0.8, -0.9, 0, 0, 0, 2.9);
  ga.addColorStop(0, 'rgb(250,255,252)'); ga.addColorStop(0.6, css(mix(col, WHITE, 0.4))); ga.addColorStop(1, css(shade(col, 0.6)));
  A.fillStyle = ga; A.fill(s.p);
  P.rel(s, 0.8, 1.4, 0.4);
});

// ===== player projectiles (point up)

// a bolt: emissive head + tapering tail, along y from top (head) to bottom (tail)
function bolt(P, w, h, col, o = {}) {
  const { A, E } = P;
  const hy = -h / 2 + (o.head ?? w * 0.5), r = w / 2;
  const sh = new Shape().M(0, -h / 2).C(r * 1.1, -h / 2, r, hy, r, hy + r * 0.4).C(r * 0.9, h * 0.15, r * 0.25, h / 2 - 0.4, 0, h / 2).C(-r * 0.25, h / 2 - 0.4, -r * 0.9, h * 0.15, -r, hy + r * 0.4).C(-r, hy, -r * 1.1, -h / 2, 0, -h / 2).Z();
  const g = E.createLinearGradient(0, -h / 2, 0, h / 2);
  g.addColorStop(0, css(mix(col, WHITE, 0.9))); g.addColorStop(0.25, css(mix(col, WHITE, 0.55))); g.addColorStop(0.6, css(col)); g.addColorStop(1, css(shade(col, 0.15)));
  E.fillStyle = g; E.fill(sh.p);
  const core = new Shape().M(0, -h / 2 + 0.4).C(r * 0.5, -h / 2 + 0.4, r * 0.45, hy, r * 0.42, hy + r * 0.3).L(0, h * 0.18).L(-r * 0.42, hy + r * 0.3).C(-r * 0.45, hy, -r * 0.5, -h / 2 + 0.4, 0, -h / 2 + 0.4).Z();
  E.fillStyle = 'rgba(255,255,255,0.9)'; E.fill(core.p);
  const ga = A.createLinearGradient(0, -h / 2, 0, h / 2);
  ga.addColorStop(0, 'rgba(255,255,255,1)'); ga.addColorStop(0.4, css(mix(col, WHITE, 0.5), 0.95)); ga.addColorStop(1, css(col, 0.1));
  A.fillStyle = ga; A.fill(sh.p);
  P.R.fillStyle = gray(0.7); P.R.fill(sh.p);
}

def('tir_blaster', 4, 14, (P, w, h) => bolt(P, 3.4, 13.6, GLOW.cyan, { head: 1.9 }));
def('tir_lourd', 7, 16, (P, w, h) => {
  bolt(P, 6.4, 15.6, GLOW.amber, { head: 3.6 });
  P.glow(oval(0, -4.6, 1.6, 2.4), [255, 230, 170], { core: 0.8, a: false });
});
def('tir_rail', 3, 28, (P) => {
  const { A, E } = P;
  const col = [120, 200, 255];
  const sh = new Shape().M(0, -14).C(1.3, -10, 1.3, 8, 0, 14).C(-1.3, 8, -1.3, -10, 0, -14).Z();
  const g = E.createLinearGradient(0, -14, 0, 14);
  g.addColorStop(0, css(mix(col, WHITE, 0.95))); g.addColorStop(0.5, css(mix(col, WHITE, 0.6))); g.addColorStop(1, css(col, 0.3));
  E.fillStyle = g; E.fill(sh.p);
  E.strokeStyle = 'rgba(255,255,255,0.95)'; E.lineWidth = 0.5; E.beginPath(); E.moveTo(0, -13.4); E.lineTo(0, 10); E.stroke();
  A.fillStyle = 'rgba(230,245,255,0.95)'; A.fill(sh.p);
  P.R.fillStyle = gray(0.7); P.R.fill(sh.p);
});
def('missile', 6, 14, (P) => {
  const { A, E } = P;
  // exhaust
  const ex = new Shape().M(-1.1, 3.6).C(-1.2, 5.6, -0.4, 6.6, 0, 7).C(0.4, 6.6, 1.2, 5.6, 1.1, 3.6).Z();
  const ge = E.createLinearGradient(0, 3.4, 0, 7);
  ge.addColorStop(0, 'rgb(255,250,230)'); ge.addColorStop(0.4, css(GLOW.orange)); ge.addColorStop(1, css(GLOW.red, 0));
  E.fillStyle = ge; E.fill(ex.p);
  A.fillStyle = 'rgba(255,200,140,0.8)'; A.fill(ex.p);
  P.sym(() => P.plate(poly([[0.9, 1.0], [2.9, 3.8, 0.2], [2.9, 5.0, 0.2], [0.9, 4.0]]), C.steelD, { m: 'steel', h: 0.5, bev: 0.3, ao: 0 }));
  const body = sym([[0, -6.9], [0.8, -6.0, 0.3], [1.25, -3.6, 0.4], [1.25, 3.6, 0.3], [0.9, 4.2, 0.2], [0, 4.2]]);
  P.plate(body, C.white, { h: 0.7, bev: 0.9, edge: 0.35, gloss: 0.3, rw: 0.3 });
  P.plate(sym([[0, -6.9], [0.8, -6.0, 0.3], [1.1, -4.6, 0.2], [0, -4.4]]), [200, 50, 44], { m: 'gun', h: 0.72, bev: 0.4, ao: 0.2, rw: 0.25 });
  P.seam(line([[-1.25, 0.6], [1.25, 0.6]]), { w: 0.2 });
  P.lamp(0, -2.6, 0.32, GLOW.red, { socket: false });
});
def('plasma', 12, 12, (P) => {
  const { A, E } = P;
  const col = [210, 70, 255];
  const g = E.createRadialGradient(0, 0, 0, 0, 0, 5.9);
  g.addColorStop(0, 'rgb(255,255,255)'); g.addColorStop(0.25, css(mix(col, WHITE, 0.6))); g.addColorStop(0.6, css(col)); g.addColorStop(0.85, css(shade(col, 0.5), 0.6)); g.addColorStop(1, css(col, 0));
  E.fillStyle = g; E.beginPath(); E.arc(0, 0, 5.9, 0, TAU); E.fill();
  for (const c of [A, E]) { c.save(); c.lineCap = 'round'; }
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * TAU + 0.4;
    const s = new Path2D(); s.moveTo(Math.cos(a) * 1.2, Math.sin(a) * 1.2); s.quadraticCurveTo(Math.cos(a + 0.9) * 4.6, Math.sin(a + 0.9) * 4.6, Math.cos(a + 1.9) * 4.9, Math.sin(a + 1.9) * 4.9);
    E.strokeStyle = 'rgba(255,220,255,0.85)'; E.lineWidth = 0.6; E.stroke(s);
    A.strokeStyle = 'rgba(255,230,255,0.9)'; A.lineWidth = 0.6; A.stroke(s);
  }
  for (const c of [A, E]) c.restore();
  const ga = A.createRadialGradient(0, 0, 0, 0, 0, 5.2);
  ga.addColorStop(0, 'rgba(255,255,255,1)'); ga.addColorStop(0.5, css(mix(col, WHITE, 0.4), 0.8)); ga.addColorStop(1, css(col, 0));
  A.save(); A.globalCompositeOperation = 'destination-over'; A.fillStyle = ga; A.beginPath(); A.arc(0, 0, 5.2, 0, TAU); A.fill(); A.restore();
  P.R.fillStyle = gray(0.75); P.R.beginPath(); P.R.arc(0, 0, 4, 0, TAU); P.R.fill();
});
def('eclat', 3, 8, (P) => {
  const { A, E } = P;
  const sh = poly([[0, -3.9], [1.3, -1.2], [0, 3.9], [-1.3, -1.2]]);
  const g = E.createLinearGradient(0, -3.9, 0, 3.9);
  g.addColorStop(0, 'rgb(255,255,255)'); g.addColorStop(0.4, css(mix(GLOW.cyan, WHITE, 0.4))); g.addColorStop(1, css(GLOW.cyan, 0.2));
  E.fillStyle = g; E.fill(sh.p);
  A.fillStyle = 'rgba(220,250,255,0.95)'; A.fill(sh.p);
  P.R.fillStyle = gray(0.7); P.R.fill(sh.p);
});

// ===== enemy projectiles: white / greyscale, tinted by the game

// fill the same shape in albedo and emissive with greyscale gradients
function whiteFill(P, sh, gradA, gradE, h = 0.7) {
  const { A, E, R } = P;
  A.fillStyle = gradA(A); A.fill(sh.p, sh.rule);
  E.fillStyle = gradE(E); E.fill(sh.p, sh.rule);
  R.fillStyle = gray(h); R.fill(sh.p, sh.rule);
}
const radialG = (stops, r, x = 0, y = 0) => (c) => { const g = c.createRadialGradient(x, y, 0, x, y, r); for (const [t, v, a] of stops) g.addColorStop(t, `rgba(${v},${v},${v},${a ?? 1})`); return g; };

def('balle_ronde', 10, 10, (P) => {
  whiteFill(P, circ(0, 0, 4.9),
    radialG([[0, 255], [0.45, 250], [0.62, 200], [0.72, 150], [0.82, 210, 0.9], [1, 160, 0]], 4.9),
    radialG([[0, 255], [0.5, 240], [0.7, 150], [0.82, 200], [1, 60, 0]], 4.9));
  P.A.fillStyle = 'rgba(255,255,255,0.9)'; P.A.beginPath(); P.A.ellipse(-1.2, -1.4, 1.0, 0.6, -0.7, 0, TAU); P.A.fill();
});
def('balle_aiguille', 4, 14, (P) => {
  const sh = new Shape().M(0, -6.9).C(1.6, -3, 1.6, 3, 0, 6.9).C(-1.6, 3, -1.6, -3, 0, -6.9).Z();
  whiteFill(P, sh, () => { const g = P.A.createLinearGradient(-1.6, 0, 1.6, 0); g.addColorStop(0, 'rgba(170,170,170,0.9)'); g.addColorStop(0.5, 'rgb(255,255,255)'); g.addColorStop(1, 'rgba(170,170,170,0.9)'); return g; },
    () => { const g = P.E.createLinearGradient(0, -7, 0, 7); g.addColorStop(0, 'rgb(255,255,255)'); g.addColorStop(0.6, 'rgb(230,230,230)'); g.addColorStop(1, 'rgb(120,120,120)'); return g; });
});
def('balle_etoile', 12, 12, (P) => {
  const pts = [];
  for (let i = 0; i < 8; i++) { const a = (i / 8) * TAU - Math.PI / 2, r = i % 2 ? 2.4 : 5.8; pts.push([Math.cos(a) * r, Math.sin(a) * r, i % 2 ? 0.5 : 0.3]); }
  whiteFill(P, poly(pts), radialG([[0, 255], [0.4, 250], [0.7, 200], [1, 150, 0.85]], 5.8), radialG([[0, 255], [0.45, 235], [1, 110]], 5.8));
  P.E.fillStyle = 'rgba(255,255,255,1)'; P.E.beginPath(); P.E.arc(0, 0, 1.6, 0, TAU); P.E.fill();
});
def('balle_anneau', 14, 14, (P) => {
  whiteFill(P, ring(0, 0, 3.8, 6.6),
    radialG([[0.55, 160, 0.6], [0.7, 255], [0.85, 255], [1, 170, 0.7]], 6.6),
    radialG([[0.55, 90], [0.72, 255], [0.86, 240], [1, 90]], 6.6));
  const { E } = P;
  const g = E.createRadialGradient(0, 0, 0, 0, 0, 3.8); g.addColorStop(0, 'rgba(255,255,255,0.25)'); g.addColorStop(1, 'rgba(255,255,255,0.05)');
  E.fillStyle = g; E.beginPath(); E.arc(0, 0, 3.8, 0, TAU); E.fill();
});
def('balle_losange', 8, 12, (P) => {
  const sh = poly([[0, -5.9, 0.5], [3.8, 0, 0.6], [0, 5.9, 0.5], [-3.8, 0, 0.6]]);
  whiteFill(P, sh, radialG([[0, 255], [0.5, 245], [0.8, 190], [1, 150, 0.9]], 5.8), radialG([[0, 255], [0.5, 230], [1, 100]], 5.8));
  P.A.fillStyle = 'rgba(255,255,255,0.95)'; P.A.fill(poly([[0, -4.2], [1.2, -1.4], [0, -0.6], [-1.2, -1.4]]).p);
});

// ===== FX textures (white / greyscale)

function radialTex(P, r, stops) {
  const { A, E } = P;
  for (const c of [A, E]) {
    const g = c.createRadialGradient(0, 0, 0, 0, 0, r);
    for (const [t, a] of stops) g.addColorStop(t, `rgba(255,255,255,${a})`);
    c.save(); c.globalCompositeOperation = c === E ? 'lighter' : 'source-over'; c.fillStyle = g; c.fillRect(-r, -r, 2 * r, 2 * r); c.restore();
  }
}

def('lueur', 64, 64, (P) => {
  const st = [];
  for (let i = 0; i <= 16; i++) { const t = i / 16; st.push([t, (0.75 * Math.exp(-t * t * 9) + 0.25 * Math.exp(-t * 4)) * (1 - t * t)]); }
  radialTex(P, 32, st);
  P.R.fillStyle = gray(0.5); P.R.fillRect(-32, -32, 64, 64);
});

def('etincelle', 4, 24, (P) => {
  const { A, E } = P;
  const sh = new Shape().M(0, -11.8).C(1.4, -11.8, 1.6, -9.4, 1.2, -6).L(0, 11.8).L(-1.2, -6).C(-1.6, -9.4, -1.4, -11.8, 0, -11.8).Z();
  for (const c of [A, E]) {
    const g = c.createLinearGradient(0, -12, 0, 12);
    g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.2, 'rgba(255,255,255,0.95)'); g.addColorStop(0.55, 'rgba(255,255,255,0.45)'); g.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = g; c.fill(sh.p);
  }
  P.R.fillStyle = gray(0.5); P.R.fill(sh.p);
});

def('fumee', 32, 32, (P) => {
  const N = P.noise;
  P.rasterArrays([-16, -16, 16, 16], (g) => {
    for (let j = 0; j < g.H; j++) for (let i = 0; i < g.W; i++) {
      const x = g.wx(i), y = g.wy(j);
      const d = Math.hypot(x, y) / 15.2;
      const n = N.fbm(x * 0.11 + 3, y * 0.11 - 7, 3), n2 = N.fbm(x * 0.22 + 20, y * 0.22 + 11, 2);
      const edge = 1 - smooth(0.35 + n * 0.4, 1.0, d + n2 * 0.1);
      const dens = clamp(edge * (0.7 + n * 0.5 + n2 * 0.25)) ** 1.15;
      if (dens <= 0.002) continue;
      const o = (j * g.W + i) * 4;
      // billows: brighter toward the key light, darker underneath
      const lit = clamp(0.8 + n2 * 0.35 + n * 0.2 + (x * LX + y * LY) * 0.012);
      const v = 210 * lit;
      g.a[o] = v; g.a[o + 1] = v; g.a[o + 2] = v * 1.02; g.a[o + 3] = dens * 255;
      g.r[o] = g.r[o + 1] = g.r[o + 2] = clamp(0.2 + dens * 0.5 + n2 * 0.2) * 255; g.r[o + 3] = dens * 255;
    }
  });
});

def('onde', 64, 64, (P) => {
  const { A, E } = P;
  for (const c of [A, E]) {
    const g = c.createRadialGradient(0, 0, 0, 0, 0, 31.5);
    const st = [[0, 0], [0.62, 0], [0.82, 0.05], [0.9, 0.16], [0.945, 0.5], [0.965, 1], [0.978, 0.6], [0.99, 0.12], [1, 0]];
    for (const [t, a] of st) g.addColorStop(t, `rgba(255,255,255,${a})`);
    c.save(); c.globalCompositeOperation = c === E ? 'lighter' : 'source-over'; c.fillStyle = g; c.fillRect(-32, -32, 64, 64); c.restore();
  }
  P.R.fillStyle = gray(0.5); P.R.fillRect(-32, -32, 64, 64);
});

def('eclat_lumiere', 64, 64, (P) => {
  const { A, E } = P;
  radialTex(P, 20, [[0, 1], [0.12, 0.85], [0.3, 0.35], [0.6, 0.08], [1, 0]]);
  const spike = (len, wid, ang, a) => {
    for (const c of [A, E]) {
      c.save(); c.rotate(ang); c.globalCompositeOperation = c === E ? 'lighter' : 'source-over';
      const g = c.createLinearGradient(0, 0, len, 0);
      g.addColorStop(0, `rgba(255,255,255,${a})`); g.addColorStop(0.3, `rgba(255,255,255,${a * 0.55})`); g.addColorStop(1, 'rgba(255,255,255,0)');
      c.fillStyle = g;
      c.beginPath(); c.moveTo(0, -wid); c.quadraticCurveTo(len * 0.25, -wid * 0.25, len, 0); c.quadraticCurveTo(len * 0.25, wid * 0.25, 0, wid); c.closePath(); c.fill();
      c.beginPath(); c.moveTo(0, -wid); c.quadraticCurveTo(-len * 0.25, -wid * 0.25, -len, 0); c.quadraticCurveTo(-len * 0.25, wid * 0.25, 0, wid); c.closePath();
      g.addColorStop(0, `rgba(255,255,255,${a})`);
      const g2 = c.createLinearGradient(0, 0, -len, 0); g2.addColorStop(0, `rgba(255,255,255,${a})`); g2.addColorStop(0.3, `rgba(255,255,255,${a * 0.55})`); g2.addColorStop(1, 'rgba(255,255,255,0)');
      c.fillStyle = g2; c.fill();
      c.restore();
    }
  };
  spike(31.5, 1.5, 0, 1); spike(31.5, 1.5, Math.PI / 2, 1);
  spike(17, 0.9, Math.PI / 4, 0.7); spike(17, 0.9, -Math.PI / 4, 0.7);
  for (const c of [A, E]) { c.save(); c.globalCompositeOperation = c === E ? 'lighter' : 'source-over'; c.strokeStyle = 'rgba(255,255,255,0.12)'; c.lineWidth = 0.6; c.beginPath(); c.arc(0, 0, 13, 0, TAU); c.stroke(); c.restore(); }
  P.R.fillStyle = gray(0.5); P.R.fillRect(-32, -32, 64, 64);
});

function debris(P, w, h, col, hot) {
  const rng = P.rng;
  const n = 5 + Math.floor(rng() * 2), pts = [];
  for (let i = 0; i < n; i++) { const a = (i / n) * TAU + (rng() - 0.5) * 0.5; const r = lerp(0.55, 1, rng()); pts.push([Math.cos(a) * r * w * 0.47, Math.sin(a) * r * h * 0.47]); }
  const sh = poly(pts, 0.15);
  P.plate(sh, col, { m: 'steel', h: 0.6, bev: 0.8, ao: 0, hi: 0.6 });
  P.seam(line([[pts[0][0] * 0.6, pts[0][1] * 0.6], [pts[3][0] * 0.5, pts[3][1] * 0.5]]), { w: 0.25, a: 0.5 });
  const plate2 = poly([pts[1], pts[2], [pts[2][0] * 0.3, pts[2][1] * 0.3], [pts[1][0] * 0.3, pts[1][1] * 0.3]], 0.1);
  P.plate(plate2, shade(col, 0.6), { m: 'gun', h: 0.66, bev: 0.4, ao: 0.3 });
  if (hot) {
    const e = line([pts[n - 2], pts[n - 1], pts[0]]);
    P.eline(e, GLOW.orange, 0.5, { core: 0.6 });
  }
}
def('debris_1', 6, 6, (P, w, h) => debris(P, w, h, C.steel, true));
def('debris_2', 8, 7, (P, w, h) => debris(P, w, h, C.gunL, false));
def('debris_3', 10, 8, (P, w, h) => debris(P, w, h, C.ceramic, true));
def('debris_4', 7, 10, (P, w, h) => debris(P, w, h, C.gun, true));

def('bouclier', 64, 64, (P) => {
  const N = P.noise;
  const s3 = Math.sqrt(3);
  P.rasterArrays([-32, -32, 32, 32], (g) => {
    const hexR = 3.6;
    for (let j = 0; j < g.H; j++) for (let i = 0; i < g.W; i++) {
      const x = g.wx(i), y = g.wy(j), r = Math.hypot(x, y);
      if (r > 31.6) continue;
      // bulge the grid like a sphere
      const t = r / 31.5, k = 1 / Math.sqrt(Math.max(0.3, 1 - t * t * 0.7));
      const u = x * k, v = y * k;
      // distance to the nearest hex edge (pointy hexes)
      const q = u / (hexR * s3), rr = v / (hexR * 1.5);
      let best = 1e9, best2 = 1e9;
      const cq = Math.round(q - rr / 2), cr = Math.round(rr);
      for (let dq = -1; dq <= 1; dq++) for (let dr = -1; dr <= 1; dr++) {
        const hq = cq + dq, hr = cr + dr;
        const cx = hexR * s3 * (hq + hr / 2), cy = hexR * 1.5 * hr;
        const d = (u - cx) ** 2 + (v - cy) ** 2;
        if (d < best) { best2 = best; best = d; } else if (d < best2) best2 = d;
      }
      const de = ((Math.sqrt(best2) - Math.sqrt(best)) * 0.5) / k;
      const lw = Math.max(0.3, g.px * 0.9);
      const lineV = 1 - smooth(lw * 0.4, lw * 1.5, de);
      const fres = Math.pow(t, 3.6);
      const alpha = clamp(1 - smooth(31.0, 31.6, r));
      const flick = 0.8 + 0.2 * N.n2(x * 0.15, y * 0.15);
      const lines = lineV * (0.07 + 0.55 * smooth(0.3, 0.85, t)) * (1 - smooth(0.9, 0.99, t));
      const val = clamp((lines + fres * 0.75 + 0.03) * flick) * alpha;
      const o = (j * g.W + i) * 4;
      g.a[o] = g.a[o + 1] = g.a[o + 2] = 255; g.a[o + 3] = val * 255;
      g.e[o] = g.e[o + 1] = g.e[o + 2] = val * 255; g.e[o + 3] = 255;
      g.r[o] = g.r[o + 1] = g.r[o + 2] = (0.4 + 0.3 * Math.sqrt(Math.max(0, 1 - t * t)) + lineV * 0.1) * 255; g.r[o + 3] = val * 255;
    }
  });
});
// ===== upgrade icons: monoline glyphs on a 24-unit square, stroke 1.5 (4 px at 64 px), white, emissive = same

const ICON_W = 1.5;
function icon(name, build) {
  def(name, 24, 24, (P) => {
    const strokes = [], dots = [];
    build((sh) => { strokes.push(sh); return sh; }, (x, y, r) => dots.push([x, y, r]));
    const { A, E, R } = P;
    for (const c of P.cs) { c.save(); c.lineCap = 'round'; c.lineJoin = 'round'; }
    const pass = (c, w, style) => { c.lineWidth = w; c.strokeStyle = style; c.fillStyle = style; for (const s of strokes) c.stroke(s.p); for (const [x, y, r] of dots) { c.beginPath(); c.arc(x, y, r * (w / ICON_W), 0, TAU); c.fill(); } };
    pass(A, ICON_W, 'rgb(250,251,253)');
    pass(E, ICON_W, 'rgb(240,242,246)');
    pass(R, ICON_W, gray(0.5)); pass(R, ICON_W * 0.6, gray(0.75)); pass(R, ICON_W * 0.25, gray(0.92));
    for (const c of P.cs) c.restore();
  });
}
const arcS = (x, y, r, a0, a1, ccw = false) => new Shape().M(x + Math.cos(rad(a0)) * r, y + Math.sin(rad(a0)) * r).arc(x, y, r, rad(a0), rad(a1), ccw);
const chev = (x, y, s, ang) => { // arrowhead at (x,y) pointing along angle (degrees)
  const a = rad(ang), b1 = a + rad(150), b2 = a - rad(150);
  return line([[x + Math.cos(b1) * s, y + Math.sin(b1) * s], [x, y], [x + Math.cos(b2) * s, y + Math.sin(b2) * s]]);
};

icon('ic_cadence', (s) => {
  // three rounds of ammunition, the middle one ahead: rate of fire
  for (const [x, y] of [[-6.2, -2.6], [0, -6.6], [6.2, -2.6]]) {
    s(new Shape().M(x - 1.9, y + 12).L(x - 1.9, y).C(x - 1.9, y - 2.4, x - 0.9, y - 3.6, x, y - 4.4).C(x + 0.9, y - 3.6, x + 1.9, y - 2.4, x + 1.9, y).L(x + 1.9, y + 12));
  }
});
icon('ic_degats', (s) => {
  const pts = [];
  for (let k = 0; k < 16; k++) { const a = rad(-90 + k * 22.5), r = k % 4 === 0 ? 9.8 : k % 2 === 0 ? 5.6 : 2.7; pts.push([Math.cos(a) * r, Math.sin(a) * r]); }
  s(poly(pts));
});
icon('ic_multitir', (s) => {
  s(line([[0, 8.5], [0, -8.5]])); s(chev(0, -8.5, 3, -90));
  s(line([[0, 8.5], [-7.4, -5.2]])); s(chev(-7.4, -5.2, 3, Math.atan2(-13.7, -7.4) * 180 / Math.PI));
  s(line([[0, 8.5], [7.4, -5.2]])); s(chev(7.4, -5.2, 3, Math.atan2(-13.7, 7.4) * 180 / Math.PI));
});
icon('ic_laser', (s) => {
  s(line([[-8, 8.6], [8, 8.6]]));
  s(arcS(0, 8.6, 3.8, 180, 360));
  s(line([[0, 2.4], [0, -9.6]]));
  s(line([[-3, -1.2], [-3, -6.6]])); s(line([[3, -1.2], [3, -6.6]]));
});
icon('ic_missiles', (s) => {
  const r = rad(45), cs = Math.cos(r), sn = Math.sin(r);
  const T = (pts) => pts.map(([x, y]) => [x * cs - y * sn, x * sn + y * cs]);
  s(new Shape().poly(T([[-2.1, 5.2], [-2.1, -3.2], [0, -8.6], [2.1, -3.2], [2.1, 5.2]]), 0.6));
  s(line(T([[-2.1, 1.6], [-4.6, 5.6], [-2.1, 5.2]])));
  s(line(T([[2.1, 1.6], [4.6, 5.6], [2.1, 5.2]])));
  s(line(T([[0, 7.6], [0, 9.4]])));
});
icon('ic_rail', (s) => {
  s(line([[-4.2, -9.5], [-4.2, 9.5]])); s(line([[4.2, -9.5], [4.2, 9.5]]));
  for (const y of [1.6, 5.2, 8.8]) s(line([[-4.2, y], [4.2, y]]));
  s(new Shape().circle(0, -4.6, 1.9));
});
icon('ic_plasma', (s, d) => {
  s(new Shape().circle(0, 0, 7.2));
  s(new Shape().M(-4.2, -1.4).C(-3.2, -5.6, 2.8, -4.8, 0, 0).C(-2.8, 4.8, 3.2, 5.6, 4.2, 1.4));
  d(8.6, -7.2, 1.1); d(-8.6, 7.2, 1.1);
});
icon('ic_eclats', (s) => {
  s(poly([[0, -2.6], [2.2, 0], [0, 2.6], [-2.2, 0]]));
  for (let i = 0; i < 6; i++) { const a = rad(-90 + i * 60 + 30), r0 = i % 2 ? 5.2 : 5.6, r1 = i % 2 ? 8.2 : 9.8; s(line([[Math.cos(a) * r0, Math.sin(a) * r0], [Math.cos(a) * r1, Math.sin(a) * r1]])); }
});
icon('ic_drones', (s) => {
  s(line([[-4.2, 7.4], [0, -0.6], [4.2, 7.4]]));
  s(new Shape().circle(-7, -5, 2.2)); s(new Shape().circle(7, -5, 2.2));
  s(arcS(0, 2, 9.9, 238, 302));
});
icon('ic_trou_noir', (s, d) => {
  const pts = [];
  for (let i = 0; i <= 80; i++) { const t = (i / 80) * 10.2, r = 1.4 * Math.exp(0.183 * t); pts.push([Math.cos(t + 2.2) * r, Math.sin(t + 2.2) * r]); }
  s(new Shape().smooth(pts, false, 1));
  d(0, 0, 1.1);
});
icon('ic_bouclier', (s) => {
  s(new Shape().M(0, -9.4).L(7.6, -6.4).L(7.6, -0.4).C(7.6, 4.8, 4.2, 7.9, 0, 9.6).C(-4.2, 7.9, -7.6, 4.8, -7.6, -0.4).L(-7.6, -6.4).Z());
  s(line([[0, -5.4], [0, 5.6]]));
});
icon('ic_reparation', (s) => {
  const hex = []; for (let i = 0; i < 6; i++) { const a = rad(30 + i * 60); hex.push([Math.cos(a) * 9.4, Math.sin(a) * 9.4]); }
  s(poly(hex, 1.2));
  s(line([[0, -4.4], [0, 4.4]])); s(line([[-4.4, 0], [4.4, 0]]));
});
icon('ic_aimant', (s) => {
  s(new Shape().M(-6, 8.6).L(-6, -1.4).arc(0, -1.4, 6, Math.PI, TAU).L(6, 8.6));
  s(line([[-8.2, 4.6], [-3.8, 4.6]])); s(line([[3.8, 4.6], [8.2, 4.6]]));
});
icon('ic_critique', (s, d) => {
  s(new Shape().circle(0, 0, 6.4));
  s(line([[0, -9.6], [0, -3.6]])); s(line([[0, 3.6], [0, 9.6]])); s(line([[-9.6, 0], [-3.6, 0]])); s(line([[3.6, 0], [9.6, 0]]));
  d(0, 0, 1.2);
});
icon('ic_perforant', (s) => {
  s(line([[0, 9.5], [0, -8.4]])); s(chev(0, -8.4, 3.4, -90));
  s(line([[-9, 1.6], [-3, 1.6]])); s(line([[3, 1.6], [9, 1.6]]));
  s(line([[-3, 1.6], [-2.2, 3.4]])); s(line([[3, 1.6], [2.2, -0.2]]));
});
icon('ic_ricochet', (s) => {
  s(line([[-8.6, -8.6], [3.8, -8.6]]));
  s(line([[-8, 8.6], [-2.4, -6.4], [7.6, 4.2]]));
  s(chev(7.6, 4.2, 3.2, Math.atan2(10.6, 10) * 180 / Math.PI));
});
icon('ic_vitesse', (s) => {
  s(line([[-7.2, 1.2], [0, -6.2], [7.2, 1.2]]));
  s(line([[-7.2, 8.4], [0, 1.0], [7.2, 8.4]]));
});
icon('ic_overdrive', (s, d) => {
  s(arcS(0, 2.6, 8.6, 150, 30));
  for (const a of [210, 270, 330]) s(line([[Math.cos(rad(a)) * 5.4, 2.6 + Math.sin(rad(a)) * 5.4], [Math.cos(rad(a)) * 6.6, 2.6 + Math.sin(rad(a)) * 6.6]]));
  s(line([[0, 2.6], [Math.cos(rad(318)) * 7.2, 2.6 + Math.sin(rad(318)) * 7.2]]));
  d(0, 2.6, 1.5);
});
icon('ic_bombe', (s) => {
  s(new Shape().circle(0, 0, 2.6));
  for (let i = 0; i < 4; i++) s(arcS(0, 0, 5.8, i * 90 + 14, i * 90 + 76));
  for (let i = 0; i < 4; i++) s(arcS(0, 0, 9.4, i * 90 + 59, i * 90 + 121));
});
icon('ic_graze', (s, d) => {
  s(line([[-7.6, 8], [-2.4, -1.6], [2.8, 8]]));
  d(7, -7.4, 1.8);
  s(new Shape().M(6.2, -5.0).Q(3.6, 1.2, 6.6, 9.4));
  s(line([[2.2, 0.6], [3.4, 0.0]])); s(line([[2.6, 3.4], [3.8, 3.6]]));
});
icon('ic_chaine', (s) => {
  for (const [x, y] of [[-7.2, 6.6], [0, -6.6], [7.6, 4.2]]) s(new Shape().circle(x, y, 1.9));
  s(line([[-6.0, 5.0], [-3.2, 0.8], [-4.6, 0.2], [-1.2, -4.8]]));
  s(line([[1.3, -5.0], [3.6, -0.8], [2.2, -0.2], [6.2, 2.6]]));
});
icon('ic_gel', (s) => {
  for (let i = 0; i < 6; i++) {
    const a = rad(-90 + i * 60), cs = Math.cos(a), sn = Math.sin(a);
    const T = ([u, v]) => [u * cs - v * sn, u * sn + v * cs];
    s(line([T([0, 0]), T([9.6, 0])]));
    s(line([T([7.8, -2.6]), T([5.4, 0]), T([7.8, 2.6])]));
  }
});
icon('ic_ralenti', (s) => {
  s(line([[-6.4, -9.2], [6.4, -9.2]])); s(line([[-6.4, 9.2], [6.4, 9.2]]));
  s(new Shape().M(-4.8, -9.2).Q(-4.8, -2.6, 0, 0).Q(-4.8, 2.6, -4.8, 9.2));
  s(new Shape().M(4.8, -9.2).Q(4.8, -2.6, 0, 0).Q(4.8, 2.6, 4.8, 9.2));
  s(line([[-2.4, 6.6], [2.4, 6.6]]));
});
icon('ic_coeur', (s) => {
  s(new Shape().M(0, 8.6).C(-3, 6.2, -9.4, 2.2, -9.4, -2.8).C(-9.4, -6.8, -6.6, -8.8, -4.4, -8.8).C(-2.2, -8.8, -0.8, -7.4, 0, -5.8).C(0.8, -7.4, 2.2, -8.8, 4.4, -8.8).C(6.6, -8.8, 9.4, -6.8, 9.4, -2.8).C(9.4, 2.2, 3, 6.2, 0, 8.6).Z());
  s(line([[-5.6, -0.4], [-2.6, -0.4], [-1.2, -3.2], [0.8, 2.6], [2.2, -0.4], [5.6, -0.4]]));
});
icon('ic_cristal', (s) => {
  s(poly([[-8.6, -3], [-4.6, -8.2], [4.6, -8.2], [8.6, -3], [0, 9.2]], 0.3));
  s(line([[-8.6, -3], [8.6, -3]]));
  s(line([[-2.8, -8.2], [0, -3], [2.8, -8.2]]));
});
icon('ic_orbite', (s, d) => {
  s(new Shape().circle(0, 0, 2.8));
  const rot = rad(-24), rx = 9.6, ry = 4.4;
  s(new Shape().M(rx * Math.cos(rot) * Math.cos(rad(-20)) - ry * Math.sin(rot) * Math.sin(rad(-20)), rx * Math.sin(rot) * Math.cos(rad(-20)) + ry * Math.cos(rot) * Math.sin(rad(-20))).ell(0, 0, rx, ry, rot, rad(-20), rad(300)));
  const t = rad(-50);
  d(rx * Math.cos(rot) * Math.cos(t) - ry * Math.sin(rot) * Math.sin(t), rx * Math.sin(rot) * Math.cos(t) + ry * Math.cos(rot) * Math.sin(t), 1.8);
});

// ===== SPRITES END

// ---------------------------------------------------------------- packing

// skyline bottom-left packer; items get x, y (of the padded slot)
function pack(items, W) {
  const sky = [{ x: 0, y: 0, w: W }];
  const order = items.slice().sort((a, b) => (b.sh - a.sh) || (b.sw - a.sw));
  let height = 0;
  for (const it of order) {
    let best = null;
    for (let i = 0; i < sky.length; i++) {
      if (sky[i].x + it.sw > W) break;
      let y = 0, wl = it.sw, j = i;
      while (wl > 0) { y = Math.max(y, sky[j].y); wl -= sky[j].w; j++; if (wl > 0 && j >= sky.length) { y = Infinity; break; } }
      if (y === Infinity) continue;
      const score = y + it.sh;
      if (!best || score < best.score || (score === best.score && sky[i].x < best.x)) best = { score, x: sky[i].x, y, i };
    }
    if (!best) throw new Error('atlas: cannot pack ' + it.n);
    it.x = best.x; it.y = best.y;
    height = Math.max(height, best.y + it.sh);
    // update skyline
    const nx = best.x, ny = best.y + it.sh, nw = it.sw;
    const out = [];
    for (const s of sky) {
      const s0 = s.x, s1 = s.x + s.w;
      if (s1 <= nx || s0 >= nx + nw) { out.push(s); continue; }
      if (s0 < nx) out.push({ x: s0, y: s.y, w: nx - s0 });
      if (s1 > nx + nw) out.push({ x: nx + nw, y: s.y, w: s1 - nx - nw });
    }
    out.push({ x: nx, y: ny, w: nw });
    out.sort((a, b) => a.x - b.x);
    // merge equal heights
    sky.length = 0;
    for (const s of out) { const l = sky[sky.length - 1]; if (l && l.y === s.y && l.x + l.w === s.x) l.w += s.w; else sky.push(s); }
  }
  return height;
}

// ---------------------------------------------------------------- build

function frameSize(s, scale) { return [Math.max(1, Math.round(s.w * scale)), Math.max(1, Math.round(s.h * scale))]; }

function context2d(c) { return c.getContext('2d', { willReadFrequently: true }); }

const RELIEF_SCALE = 0.5;

// Draws sprite `name` into contexts of at least fw × fh: albedo and relief on transparent, emissive on black.
// The relief is drawn at RELIEF_SCALE into ctxs[2], then scaled up into ctxs[3] (if given).
// It still has its own coverage here; buildAtlas gives it the albedo alpha.
function renderSprite(name, ctxs, fw, fh) {
  const s = SPRITES[name];
  const [A, E, R, RF] = ctxs;
  const rw = Math.ceil(fw * RELIEF_SCALE), rh = Math.ceil(fh * RELIEF_SCALE);
  for (const c of [A, E, R]) {
    const w = c === R ? rw : fw, h = c === R ? rh : fh;
    c.save();
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.globalCompositeOperation = 'source-over';
    c.globalAlpha = 1;
    c.clearRect(0, 0, w, h);
    c.beginPath(); c.rect(0, 0, w, h); c.clip();
  }
  E.fillStyle = '#000'; E.fillRect(0, 0, fw, fh);
  const m = [fw / s.w, 0, 0, fh / s.h, fw / 2, fh / 2];
  const seed = hashStr(name);
  const P = new Painter(A, E, R, m, mulberry32(seed), () => makeNoise(seed ^ 0x9e3779b9), RELIEF_SCALE);
  P.W = s.w; P.H = s.h;
  DRAW[name](P, s.w, s.h);
  for (const c of [A, E, R]) c.restore();
  if (RF) {
    RF.save(); RF.setTransform(1, 0, 0, 1, 0, 0); RF.globalCompositeOperation = 'copy'; RF.imageSmoothingEnabled = true;
    RF.drawImage(R.canvas, 0, 0, fw * RELIEF_SCALE, fh * RELIEF_SCALE, 0, 0, fw, fh);
    RF.restore();
  }
}

const RELIEF_BASE = 46;
const BLACK32 = new Uint32Array(new Uint8Array([0, 0, 0, 255]).buffer)[0];   // height (0..255) under parts that drew colour but no relief

// relief alpha = albedo alpha; where the relief had partial coverage it sits over the base height
function fixRelief(a, r) {
  for (let i = 0; i < a.length; i += 4) {
    const aa = a[i + 3];
    if (aa === 0) { r[i] = r[i + 1] = r[i + 2] = r[i + 3] = 0; continue; }
    const ra = r[i + 3] / 255;
    const v = r[i] * ra + RELIEF_BASE * (1 - ra);
    r[i] = r[i + 1] = r[i + 2] = v;
    r[i + 3] = aa;
  }
}

// writes a frame at (x, y), then repeats its border pixels PAD pixels outward (only where the border
// is not empty: the atlas is already transparent, or black for the emissive map)
function putExtruded(ctx, img, x, y, empty) {
  const fw = img.width, fh = img.height;
  ctx.putImageData(img, x, y);
  const src = new Uint32Array(img.data.buffer, img.data.byteOffset, fw * fh);
  let need = false;
  for (let i = 0; i < fw && !need; i++) need = src[i] !== empty || src[(fh - 1) * fw + i] !== empty;
  for (let j = 0; j < fh && !need; j++) need = src[j * fw] !== empty || src[j * fw + fw - 1] !== empty;
  if (!need) return;
  const W = fw + 2 * PAD;
  const rows = ctx.createImageData(W, PAD), cols = ctx.createImageData(PAD, fh);
  const r32 = new Uint32Array(rows.data.buffer), c32 = new Uint32Array(cols.data.buffer);
  for (const [sj, dy] of [[0, y - PAD], [fh - 1, y + fh]]) {
    for (let j = 0; j < PAD; j++) for (let i = 0; i < W; i++) r32[j * W + i] = src[sj * fw + Math.min(fw - 1, Math.max(0, i - PAD))];
    ctx.putImageData(rows, x - PAD, dy);
  }
  for (const [si, dx] of [[0, x - PAD], [fw - 1, x + fw]]) {
    for (let j = 0; j < fh; j++) for (let i = 0; i < PAD; i++) c32[j * PAD + i] = src[j * fw + si];
    ctx.putImageData(cols, dx, y);
  }
}

export function buildAtlas({ scale = 2.5, profile = false } = {}) {
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const names = Object.keys(SPRITES);
  const items = names.map((n) => { const [fw, fh] = frameSize(SPRITES[n], scale); return { n, fw, fh, sw: fw + 2 * PAD, sh: fh + 2 * PAD }; });
  const used = pack(items, ATLAS_W);
  let height = 64;
  while (height < used) height *= 2;
  if (height > 4096) throw new Error(`atlas: needs ${used} px of height at scale ${scale}, more than 4096`);
  const width = ATLAS_W;
  const albedo = makeCanvas(width, height), emissive = makeCanvas(width, height), relief = makeCanvas(width, height);
  const ca = albedo.getContext('2d'), ce = emissive.getContext('2d'), cr = relief.getContext('2d');
  ce.fillStyle = '#000'; ce.fillRect(0, 0, width, height);
  // scratch canvases (CPU-backed, read back once per sprite) in power-of-two buckets
  const buckets = new Map();
  const scratch = (fw, fh) => {
    let b = 32; while (b < Math.max(fw, fh)) b *= 2;
    const key = b > 512 ? `${fw}x${fh}` : b;   // the rare huge frame gets its own exact-size set
    if (!buckets.has(key)) buckets.set(key, [0, 1, 2, 3].map(() => context2d(b > 512 ? makeCanvas(fw, fh) : makeCanvas(b, b))));
    return buckets.get(key);
  };
  const frames = {}, timings = {};
  for (const it of items) {
    const t0 = profile ? now() : 0;
    const sx = scratch(it.fw, it.fh);
    renderSprite(it.n, sx, it.fw, it.fh);
    const ia = sx[0].getImageData(0, 0, it.fw, it.fh), ie = sx[1].getImageData(0, 0, it.fw, it.fh), ir = sx[3].getImageData(0, 0, it.fw, it.fh);
    fixRelief(ia.data, ir.data);
    const x = it.x + PAD, y = it.y + PAD;
    putExtruded(ca, ia, x, y, 0);
    putExtruded(ce, ie, x, y, BLACK32);
    putExtruded(cr, ir, x, y, 0);
    if (profile) timings[it.n] = now() - t0;
    const pv = SPRITES[it.n].pivot;
    frames[it.n] = { x, y, w: it.fw, h: it.fh, px: pv[0] * it.fw, py: pv[1] * it.fh };
  }
  const atlas = { albedo, emissive, relief, width, height, scale, frames };
  if (profile) atlas.timings = timings;
  return atlas;
}

// A new size × size canvas with the sprite composited (albedo, emissive added on top), centred.
// The sprite is redrawn from its vectors at the needed resolution, so it stays crisp in menus.
export function frameToCanvas(atlas, name, size) {
  const s = SPRITES[name];
  if (!s) throw new Error('atlas: unknown sprite ' + name);
  const out = makeCanvas(size, size, typeof document !== 'undefined');
  const fit = size / Math.max(s.w, s.h);
  const fw = Math.max(1, Math.round(s.w * fit)), fh = Math.max(1, Math.round(s.h * fit));
  const cx = [0, 1, 2].map(() => context2d(makeCanvas(fw, fh)));
  renderSprite(name, cx, fw, fh);
  const a = cx[0].getImageData(0, 0, fw, fh).data;
  const e = cx[1].getImageData(0, 0, fw, fh).data;
  const ctx = out.getContext('2d');
  const img = ctx.createImageData(fw, fh), d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const aa = a[i + 3] / 255;
    const r = (a[i] * aa + e[i]), g = (a[i + 1] * aa + e[i + 1]), b = (a[i + 2] * aa + e[i + 2]);
    const al = Math.min(1, Math.max(aa, Math.max(e[i], e[i + 1], e[i + 2]) / 255));
    if (al <= 0) continue;
    d[i] = Math.min(255, r / al); d[i + 1] = Math.min(255, g / al); d[i + 2] = Math.min(255, b / al); d[i + 3] = al * 255;
  }
  ctx.putImageData(img, Math.round((size - fw) / 2), Math.round((size - fh) / 2));
  return out;
}
