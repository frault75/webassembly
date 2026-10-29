// Abysse — procedural sprite atlas.
//
// Every sprite is drawn at load time with Canvas 2D vector paths into three aligned atlases:
//   albedo   — the colour, RGBA on a transparent background (translucent creatures use partial alpha:
//              the renderer blends premultiplied);
//   emissive — only what glows, in its glow colour, on OPAQUE BLACK (add .rgb in the shader;
//              alpha is always 1, so premultiplication does not matter);
//   relief   — a height map in R (white = high), alpha = albedo alpha.
// Sizes are world units; `scale` = atlas pixels per world unit. Side view: every submarine and creature
// faces right (+x); the game mirrors with a negative width. Props stand upright on their base.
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
    const t = tempCanvas(W, H), tc = t.getContext('2d', { willReadFrequently: true });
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


// ---------------------------------------------------------------- texture tiles
// Tileable noise fields shared by every sprite (built once per page), used as canvas patterns laid in
// world units: weathering, mottling, rust, silt, pores. A coloured tile is cached per (kind, colour, range).

const TILE = 128;
let FIELDS = null;
const TILE_CACHE = new Map();

function fields() {
  if (FIELDS) return FIELDS;
  const rnd = mulberry32(0x5eab1e55);
  const N = TILE * TILE;
  // value noise with a lattice of px × py cells over the tile (both divide TILE), so it wraps
  const octave = (px, py = px) => {
    const g = new Float32Array(px * py);
    for (let i = 0; i < g.length; i++) g[i] = rnd();
    const out = new Float32Array(N), cx = TILE / px, cy = TILE / py;
    for (let j = 0; j < TILE; j++) {
      const fy = j / cy, y0 = Math.floor(fy), ty = fy - y0, v = ty * ty * (3 - 2 * ty);
      const r0 = (y0 % py) * px, r1 = ((y0 + 1) % py) * px;
      for (let i = 0; i < TILE; i++) {
        const fx = i / cx, x0 = Math.floor(fx), tx = fx - x0, u = tx * tx * (3 - 2 * tx);
        const x1 = (x0 + 1) % px;
        out[j * TILE + i] = lerp(lerp(g[r0 + x0], g[r0 + x1], u), lerp(g[r1 + x0], g[r1 + x1], u), v);
      }
    }
    return out;
  };
  const fbm = (oct) => {
    const out = new Float32Array(N);
    for (const [px, py, w] of oct) { const o = octave(px, py); for (let i = 0; i < N; i++) out[i] += o[i] * w; }
    return out;
  };
  const norm = (f) => {
    let lo = 1e9, hi = -1e9;
    for (let i = 0; i < N; i++) { if (f[i] < lo) lo = f[i]; if (f[i] > hi) hi = f[i]; }
    for (let i = 0; i < N; i++) f[i] = (f[i] - lo) / (hi - lo);
    return f;
  };
  const blotch = norm(fbm([[4, 4, 1], [8, 8, 0.55], [16, 16, 0.3], [32, 32, 0.16]]));
  const grain = norm(fbm([[32, 32, 1], [64, 64, 0.7], [128, 128, 0.45]]));
  const streak = norm(fbm([[32, 2, 1], [64, 4, 0.6], [128, 8, 0.35]]));
  // cellular: distance to the nearest of a jittered grid of points (F1), and to the cell border (F2 - F1)
  const n = 8, cs = TILE / n, pts = [];
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) pts.push([(i + 0.15 + rnd() * 0.7) * cs, (j + 0.15 + rnd() * 0.7) * cs]);
  const cell = new Float32Array(N), edge = new Float32Array(N);
  for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) {
    const ci = Math.floor(x / cs), cj = Math.floor(y / cs);
    let f1 = 1e9, f2 = 1e9;
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      const ii = (ci + di + n) % n, jj = (cj + dj + n) % n, p = pts[jj * n + ii];
      const px = p[0] + (ci + di - ii) * cs, py = p[1] + (cj + dj - jj) * cs;
      const ex = x + 0.5 - px, ey = y + 0.5 - py, d = Math.sqrt(ex * ex + ey * ey);
      if (d < f1) { f2 = f1; f1 = d; } else if (d < f2) f2 = d;
    }
    cell[y * TILE + x] = f1 / cs; edge[y * TILE + x] = (f2 - f1) / cs;
  }
  norm(cell); norm(edge);
  FIELDS = { blotch, grain, streak, cell, edge };
  return FIELDS;
}

// a TILE × TILE canvas of colour `col` whose alpha is smooth(lo, hi, field): one alpha mask per (field, range),
// tinted with native canvas operations (CPU-backed, like the scratch canvases)
const MASK_CACHE = new Map();
function tileCanvas(kind, col, lo, hi) {
  const key = kind + '|' + col.join(',') + '|' + lo + '|' + hi;
  let c = TILE_CACHE.get(key);
  if (c) return c;
  const mk = kind + '|' + lo + '|' + hi;
  let m = MASK_CACHE.get(mk);
  if (!m) {
    const f = fields()[kind];
    m = makeCanvas(TILE, TILE);
    const mx = m.getContext('2d', { willReadFrequently: true });
    const img = mx.createImageData(TILE, TILE), d = new Uint32Array(img.data.buffer);
    for (let i = 0; i < f.length; i++) d[i] = ((smooth(lo, hi, f[i]) * 255) << 24 | 0xffffff) >>> 0;   // lo > hi inverts the ramp
    mx.putImageData(img, 0, 0);
    MASK_CACHE.set(mk, m);
  }
  c = makeCanvas(TILE, TILE);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = css(col); ctx.fillRect(0, 0, TILE, TILE);
  ctx.globalCompositeOperation = 'destination-in'; ctx.drawImage(m, 0, 0);
  TILE_CACHE.set(key, c);
  return c;
}

// one CanvasPattern per tile, reused (a pattern is not tied to the context that made it)
const PAT_CACHE = new Map();
function tilePattern(ctx, kind, col, lo, hi) {
  const key = kind + '|' + col.join(',') + '|' + lo + '|' + hi;
  let p = PAT_CACHE.get(key);
  if (!p) { p = ctx.createPattern(tileCanvas(kind, col, lo, hi), 'repeat'); PAT_CACHE.set(key, p); }
  return p;
}

// Lays a noise tile, coloured `col`, over what is already drawn inside `sh` (or everywhere if sh is null).
// o: s (world units per tile), sx/sy (stretch), rot, lo/hi (alpha ramp of the field), a (opacity),
//    op (composite, default source-atop), ctx (default albedo), ox/oy (offset, default random)
Painter.prototype.tex = function (sh, kind, col, o = {}) {
  if (typeof DOMMatrix === 'undefined') return;
  const ctx = o.ctx || this.A;
  const pat = tilePattern(ctx, kind, col, o.lo ?? 0.45, o.hi ?? 0.75);
  const s = (o.s ?? 16) / TILE, sx = s * (o.sx ?? 1), sy = s * (o.sy ?? 1);
  const rot = o.rot || 0, cs = Math.cos(rot), sn = Math.sin(rot);
  const ox = o.ox ?? this.rng() * 97, oy = o.oy ?? this.rng() * 97;
  pat.setTransform(new DOMMatrix([cs * sx, sn * sx, -sn * sy, cs * sy, ox, oy]));
  ctx.save();
  if (sh) ctx.clip(sh.p, sh.rule);
  ctx.globalCompositeOperation = o.op || 'source-atop';
  ctx.globalAlpha = o.a ?? 1;
  ctx.fillStyle = pat;
  if (sh) ctx.fill(sh.p, sh.rule);
  else {
    // the canvas bounds mapped back into the current user space (a huge rect is slow with a turned pattern)
    const m = ctx === this.R ? this.mR() : this.m, det = m[0] * m[3] - m[1] * m[2];
    const W = ctx.canvas.width, H = ctx.canvas.height;
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    for (const [dx, dy] of [[0, 0], [W, 0], [0, H], [W, H]]) {
      const ux = (m[3] * (dx - m[4]) - m[2] * (dy - m[5])) / det, uy = (-m[1] * (dx - m[4]) + m[0] * (dy - m[5])) / det;
      x0 = Math.min(x0, ux); y0 = Math.min(y0, uy); x1 = Math.max(x1, ux); y1 = Math.max(y1, uy);
    }
    ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
  }
  ctx.restore();
};
// the same into the relief: white raises, black lowers
Painter.prototype.texR = function (sh, kind, o = {}) { this.tex(sh, kind, o.down ? BLACK : WHITE, { ...o, ctx: this.R }); };

// Rhombic armour scales: one shaded square tile, turned 45° and stretched by the pattern transform into a
// diamond lattice. Both tiles are neutral grey around 128 and laid with 'overlay': albedo shading, relief domes.
let SCALE_TILES = null;
function scaleTiles() {
  if (SCALE_TILES) return SCALE_TILES;
  const n = 64, a = makeCanvas(n, n), r = makeCanvas(n, n);
  const xa = a.getContext('2d', { willReadFrequently: true }), xr = r.getContext('2d', { willReadFrequently: true });
  const ia = xa.createImageData(n, n), ir = xr.createImageData(n, n);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const u = (x + 0.5) / n, v = (y + 0.5) / n, o = (y * n + x) * 4;
    const e = Math.min(u, v, 1 - u, 1 - v);                       // distance to the scale border
    const gap = smooth(0.0, 0.05, e);
    // lit toward the top corner once turned (u small and v small = top-left of the tile)
    const lit = 1 - (u + v) * 0.5;
    const rim = smooth(0.05, 0.1, e) * (1 - smooth(0.1, 0.16, e)) * smooth(0.45, 0.75, lit);
    const dome = Math.sqrt(clamp(1 - Math.pow(1 - e * 2, 2)));
    const g = clamp((96 + 70 * lit + 40 * dome) * gap + 30 * (1 - gap) + 70 * rim, 0, 255);
    ia.data[o] = ia.data[o + 1] = ia.data[o + 2] = g; ia.data[o + 3] = 255;
    const h = clamp(128 + 110 * (dome - 0.45) * gap - 80 * (1 - gap), 0, 255);
    ir.data[o] = ir.data[o + 1] = ir.data[o + 2] = h; ir.data[o + 3] = 255;
  }
  xa.putImageData(ia, 0, 0); xr.putImageData(ir, 0, 0);
  SCALE_TILES = { a, r };
  return SCALE_TILES;
}
// lays rhombic scales of width w and height h (world units) over sh; o.a albedo strength, o.r relief strength
Painter.prototype.armour = function (sh, w, h, o = {}) {
  if (typeof DOMMatrix === 'undefined') return;
  const T = scaleTiles(), k = 0.5 / 64;
  const m = new DOMMatrix([w * k, h * k, -w * k, h * k, o.ox ?? 0, o.oy ?? 0]);
  if (!T.pa) { T.pa = this.A.createPattern(T.a, 'repeat'); T.pr = this.A.createPattern(T.r, 'repeat'); }
  for (const [ctx, pat, op, al] of [[this.A, T.pa, 'overlay', o.a ?? 0.8], [this.R, T.pr, 'overlay', o.r ?? 0.8]]) {
    if (al <= 0) continue;
    pat.setTransform(m);
    ctx.save(); ctx.clip(sh.p, sh.rule); if (o.clip) ctx.clip(o.clip.p, o.clip.rule);
    ctx.globalCompositeOperation = op; ctx.globalAlpha = al; ctx.fillStyle = pat; ctx.fill(sh.p, sh.rule); ctx.restore();
  }
};

// ---------------------------------------------------------------- palette

const C = {
  white: [240, 242, 244], ceramic: [222, 227, 231], pearl: [236, 233, 226], bone: [226, 218, 198],
  steelL: [192, 200, 208], steel: [150, 160, 170], steelD: [100, 108, 118], titan: [124, 130, 140],
  graphite: [52, 56, 62], ink: [16, 19, 24], gunL: [96, 102, 112], gun: [68, 73, 82], gunD: [46, 50, 57], gunK: [30, 33, 38],
  brassL: [236, 200, 120], brass: [196, 150, 70], brassD: [130, 92, 40], copper: [184, 104, 62],
  yellow: [250, 196, 38], yellowD: [214, 150, 20], orange: [240, 110, 32], hazard: [244, 146, 24],
  red: [206, 52, 40], teal: [22, 168, 170], tealD: [12, 110, 118], navy: [24, 40, 72], navyD: [14, 24, 46],
  rust: [150, 70, 32], rustL: [196, 108, 50], rustD: [86, 40, 22], silt: [150, 136, 112], siltD: [96, 86, 70],
  algae: [86, 112, 46], algaeD: [44, 66, 30], coralline: [200, 110, 140],
};
const GLOW = {
  lamp: [255, 238, 205], warm: [255, 196, 120], cyan: [40, 220, 255], teal: [20, 255, 200], blue: [60, 140, 255],
  violet: [150, 80, 255], magenta: [255, 50, 190], pink: [255, 110, 200], red: [255, 40, 40], amber: [255, 150, 30],
  orange: [255, 100, 20], green: [60, 255, 120], gold: [255, 200, 90], white: [255, 255, 255],
};

// ---------------------------------------------------------------- sprites

const DRAW = {};
export const SPRITES = {};
function def(name, w, h, draw, pivot = [0.5, 0.5]) { SPRITES[name] = { w, h, pivot }; DRAW[name] = draw; }

// ===== SPRITES BEGIN
// ----- shared drawing helpers

// open Catmull-Rom through pts, appended to shape s from its current point (which should be pts[0])
function curveTo(s, pts, t = 1) {
  const n = pts.length, Q = (i) => pts[i < 0 ? 0 : i > n - 1 ? n - 1 : i];
  for (let i = 0; i < n - 1; i++) {
    const p0 = Q(i - 1), p1 = Q(i), p2 = Q(i + 1), p3 = Q(i + 2);
    s.C(p1[0] + ((p2[0] - p0[0]) / 6) * t, p1[1] + ((p2[1] - p0[1]) / 6) * t, p2[0] - ((p3[0] - p1[0]) / 6) * t, p2[1] - ((p3[1] - p1[1]) / 6) * t, p2[0], p2[1]);
  }
  return s;
}
const blob = (pts, t = 1) => new Shape().smooth(pts, true, t);
const path = (pts, t = 1) => curveTo(new Shape().M(pts[0][0], pts[0][1]), pts, t);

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
// points along a Catmull-Rom curve through pts (n samples), for placing details along curved edges
function curvePts(pts, n, t = 1) {
  const out = [], m = pts.length, Q = (i) => pts[i < 0 ? 0 : i > m - 1 ? m - 1 : i];
  for (let i = 0; i < m - 1; i++) {
    const p0 = Q(i - 1), p1 = Q(i), p2 = Q(i + 1), p3 = Q(i + 2);
    const c1 = [p1[0] + ((p2[0] - p0[0]) / 6) * t, p1[1] + ((p2[1] - p0[1]) / 6) * t], c2 = [p2[0] - ((p3[0] - p1[0]) / 6) * t, p2[1] - ((p3[1] - p1[1]) / 6) * t];
    const k = Math.max(2, Math.round(n / (m - 1)));
    for (let j = 0; j < k; j++) {
      const u = j / k, v = 1 - u;
      out.push([v * v * v * p1[0] + 3 * v * v * u * c1[0] + 3 * v * u * u * c2[0] + u * u * u * p2[0], v * v * v * p1[1] + 3 * v * v * u * c1[1] + 3 * v * u * u * c2[1] + u * u * u * p2[1]]);
    }
  }
  out.push(pts[m - 1]);
  return out;
}

// paints a flat decal (accent paint) on top of what is drawn, no relief
function decal(P, sh, col, a = 1) {
  const A = P.A; A.save(); A.globalCompositeOperation = 'source-atop'; A.fillStyle = css(col, a); A.fill(sh.p, sh.rule); A.restore();
}
// thin hairline highlight along an open path (sharp crease catching light)
function crease(P, sh, a = 0.35, w = 0.18) {
  const A = P.A; A.save(); A.globalCompositeOperation = 'source-atop'; A.strokeStyle = `rgba(255,255,255,${a})`; A.lineWidth = w; A.lineCap = 'round'; A.stroke(sh.p); A.restore();
}
// a soft painted stroke over what is drawn (no relief): shading accents, stripes, streaks
function stroke(P, sh, col, w, a = 1, o = {}) {
  const A = o.ctx || P.A; A.save(); A.globalCompositeOperation = o.op || 'source-atop'; A.strokeStyle = css(col, a); A.lineWidth = w; A.lineCap = o.cap || 'round'; A.lineJoin = 'round';
  A.stroke(sh.p); A.restore();
}
// a soft blurred fill over what is drawn: shading masses (cheap airbrush)
function airbrush(P, sh, col, a, blur, o = {}) {
  const A = o.ctx || P.A;
  A.save();
  if (o.clip) A.clip(o.clip.p, o.clip.rule);
  A.globalCompositeOperation = o.op || 'source-atop';
  shadowOnly(A, o.ctx === P.R ? P.mR() : P.m, css(col, a), blur * P.k() * (o.ctx === P.R ? P.rs : 1), 0, 0, (c) => c.fill(sh.p, sh.rule));
  A.restore();
}

// a round pipe along an open path: shadow, cylinder shading, highlight, rounded relief
function pipe(P, sh, w, col, o = {}) {
  const { A, E, R } = P, k = P.k(), L = P.ll();
  for (const c of P.cs) { c.save(); c.lineCap = o.cap || 'round'; c.lineJoin = 'round'; }
  if (o.ao !== 0) shadowOnly(A, P.m, 'rgba(0,0,0,0.45)', w * 0.8 * k, -LX * w * 0.4 * k, -LY * w * 0.4 * k, (c) => { c.lineCap = 'round'; c.lineWidth = w; c.stroke(sh.p); }, 'source-atop');
  A.strokeStyle = css(shade(col, 0.55), o.a ?? 1); A.lineWidth = w; A.stroke(sh.p);
  A.strokeStyle = css(col, o.a ?? 1); A.lineWidth = w * 0.68; A.stroke(sh.p);
  A.save(); A.translate(L[0] * w * 0.2, L[1] * w * 0.2);
  A.strokeStyle = css(shade(col, 1.45), 0.85 * (o.a ?? 1)); A.lineWidth = w * 0.22; A.stroke(sh.p);
  A.restore();
  if (o.occ !== false) { E.strokeStyle = '#000'; E.lineWidth = w; E.stroke(sh.p); }
  const h = o.h ?? 0.7;
  R.strokeStyle = gray(h - 0.25); R.lineWidth = w; R.stroke(sh.p);
  R.strokeStyle = gray(h - 0.1); R.lineWidth = w * 0.7; R.stroke(sh.p);
  R.strokeStyle = gray(h); R.lineWidth = w * 0.35; R.stroke(sh.p);
  for (const c of P.cs) c.restore();
}
// a tapered organic strand (tentacle, stalk, blade) along pts, from width w0 to w1: a closed shape
function strand(pts, w0, w1, t = 1) {
  const n = pts.length, L = [], Rr = [];
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)];
    const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1;
    const w = lerp(w0, w1, i / (n - 1)) / 2;
    L.push([pts[i][0] - (dy / l) * w, pts[i][1] + (dx / l) * w]);
    Rr.push([pts[i][0] + (dy / l) * w, pts[i][1] - (dx / l) * w]);
  }
  const s = new Shape().M(L[0][0], L[0][1]);
  curveTo(s, L, t);
  const tip = pts[n - 1];
  if (w1 < 0.05) s.L(tip[0], tip[1]);
  s.L(Rr[n - 1][0], Rr[n - 1][1]);
  curveTo(s, Rr.slice().reverse(), t);
  return s.Z();
}

function bands(P, sh, ys, o = {}) {
  for (const y of ys) P.seam(line([[sh.b[0] - 1, y], [sh.b[2] + 1, y]]), { w: o.w ?? 0.3, a: o.a ?? 0.5, clip: sh });
}
function boltRing(P, x, y, r, n, br = 0.4, a0 = 0, c) {
  const pts = [];
  for (let i = 0; i < n; i++) { const a = a0 + (i / n) * TAU; pts.push([x + Math.cos(a) * r, y + Math.sin(a) * r]); }
  P.rivets(pts, br, c);
}

// bioluminescent line: emissive with soft albedo trace
function bioline(P, sh, col, w, a = 1, o = {}) {
  const { A, E } = P;
  for (const c of [A, E]) { c.save(); c.lineCap = 'round'; c.lineJoin = 'round'; }
  E.globalAlpha = a; E.strokeStyle = css(col); E.lineWidth = w; E.stroke(sh.p);
  E.strokeStyle = css(mix(col, WHITE, 0.6)); E.lineWidth = w * 0.35; E.stroke(sh.p);
  if (o.albedo !== false) { A.globalCompositeOperation = o.over ? 'source-over' : 'source-atop'; A.globalAlpha = (o.aa ?? 0.7) * a; A.strokeStyle = css(mix(col, WHITE, 0.55)); A.lineWidth = w; A.stroke(sh.p); }
  for (const c of [A, E]) c.restore();
}
// glowing dot (photophore, lure): soft emissive falloff with a pale core in the albedo
function dot(P, x, y, r, col, a = 1, o = {}) {
  const { A, E } = P;
  const g = E.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, css(mix(col, WHITE, o.core ?? 0.8), a)); g.addColorStop(0.45, css(col, a)); g.addColorStop(1, css(col, 0));
  E.save(); E.globalCompositeOperation = 'lighter'; E.fillStyle = g; E.beginPath(); E.arc(x, y, r, 0, TAU); E.fill(); E.restore();
  if (o.albedo !== false) { A.save(); A.globalCompositeOperation = o.over ? 'source-over' : 'source-atop'; A.fillStyle = css(mix(col, WHITE, 0.6), (o.aa ?? 0.85) * a); A.beginPath(); A.arc(x, y, r * 0.42, 0, TAU); A.fill(); A.restore(); }
}
// a photophore organ: dark pigment cup, glowing lens
function photophore(P, x, y, r, col, o = {}) {
  const { A, R } = P;
  A.save(); A.globalCompositeOperation = 'source-atop';
  A.fillStyle = css(o.cup || [20, 16, 26], 0.85); A.beginPath(); A.arc(x, y + r * 0.15, r * 1.25, 0, TAU); A.fill();
  A.restore();
  dot(P, x, y, r * (o.spread ?? 2.2), col, o.a ?? 1, { core: 0.85, aa: 0 });
  A.save(); A.globalCompositeOperation = 'source-atop';
  const g = A.createRadialGradient(x - r * 0.3, y - r * 0.3, 0, x, y, r);
  g.addColorStop(0, css(mix(col, WHITE, 0.85))); g.addColorStop(1, css(mix(col, WHITE, 0.25)));
  A.fillStyle = g; A.beginPath(); A.arc(x, y, r, 0, TAU); A.fill(); A.restore();
  R.fillStyle = gray(o.h ?? 0.8); R.beginPath(); R.arc(x, y, r, 0, TAU); R.fill();
}

// translucent tissue: partial alpha (thin in the middle, denser at the fresnel rim), relief dome, optional glow
function jelly(P, sh, o = {}) {
  const { A, E } = P, b = sh.b;
  const w = b[2] - b[0], h = b[3] - b[1];
  const c = o.c || [200, 200, 230];
  const cx = o.cx ?? sh.cx, cy = o.cy ?? sh.cy, r = o.r ?? Math.max(w, h) * 0.6;
  const g = A.createRadialGradient(cx, cy, 0, cx, cy, r);
  g.addColorStop(0, css(o.c0 || c, o.a0 ?? 0.16)); g.addColorStop(0.7, css(c, lerp(o.a0 ?? 0.16, o.a1 ?? 0.4, 0.55))); g.addColorStop(1, css(o.c1 || c, o.a1 ?? 0.4));
  A.fillStyle = g; A.fill(sh.p, sh.rule);
  if (o.tex) { A.save(); A.clip(sh.p, sh.rule); o.tex(P, sh); A.restore(); }
  P.inner(sh, css(o.rim || mix(c, WHITE, 0.55), o.ra ?? 0.55), o.rb ?? Math.min(w, h) * 0.08);
  if (o.gloss !== 0) {
    const L = P.ll(), gx = cx + L[0] * w * 0.25, gy = cy + L[1] * h * 0.3;
    const gg = A.createRadialGradient(gx, gy, 0, gx, gy, Math.max(w, h) * (o.gs ?? 0.4));
    gg.addColorStop(0, `rgba(255,255,255,${o.gloss ?? 0.22})`); gg.addColorStop(1, 'rgba(255,255,255,0)');
    A.save(); A.clip(sh.p, sh.rule); A.fillStyle = gg; A.fill(sh.p, sh.rule); A.restore();
  }
  if (o.glow) {
    E.save(); E.clip(sh.p, sh.rule); E.globalCompositeOperation = 'lighter';
    shadowOnly(E, P.m, css(o.glow, o.ga ?? 0.45), (o.gb ?? Math.min(w, h) * 0.1) * P.k(), 0, 0, (cc) => cc.fill(sh.inv, 'evenodd'));
    E.restore();
  }
  P.rel(sh, o.h ?? 0.6, o.bev ?? Math.min(w, h) * 0.35, o.edge ?? 0.3);
  return sh;
}

// ----- fish anatomy

// A fin membrane between the root r0 → r1 (along the body) and an edge curve through `edge` (from the r0
// side to the r1 side): opaque at the root, translucent toward the edge, with rays.
function fin(P, r0, r1, edge, o = {}) {
  const { A, R } = P;
  const sh = new Shape().M(r0[0], r0[1]);
  curveTo(sh, [r0, ...edge, r1], o.t ?? 1);
  sh.Z();
  const c = o.c || [150, 150, 150], c2 = o.c2 || c;
  const mx = (r0[0] + r1[0]) / 2, my = (r0[1] + r1[1]) / 2;
  let fx = edge[0][0], fy = edge[0][1], fd = 0;
  for (const p of edge) { const d = Math.hypot(p[0] - mx, p[1] - my); if (d > fd) { fd = d; fx = p[0]; fy = p[1]; } }
  if (o.ao) P.ao(sh, o.ao, 1, 0.4);
  const a0 = o.a ?? 0.92, a1 = o.a2 ?? 0.55;
  const g = A.createLinearGradient(mx, my, fx, fy);
  g.addColorStop(0, css(c, a0)); g.addColorStop(0.6, css(mix(c, c2, 0.55), lerp(a0, a1, 0.5))); g.addColorStop(1, css(c2, a1));
  A.fillStyle = g; A.fill(sh.p);
  if (o.tex) { A.save(); A.clip(sh.p); o.tex(P, sh); A.restore(); }
  const n = o.rays ?? 0, k = P.k();
  if (n && (o.rw ?? 0.14) * k > 0.12) {
    const dk = new Shape(), lt = new Shape();
    const bend = o.bend ?? 0.08, L = P.ll();
    for (let i = 1; i < n; i++) {
      const t = i / n;
      const a = [lerp(r0[0], r1[0], t), lerp(r0[1], r1[1], t)];
      const e = sampleLine(edge, t), bx = e[0] + (e[0] - a[0]) * 0.08, by = e[1] + (e[1] - a[1]) * 0.08;
      const mx2 = (a[0] + bx) / 2 - (by - a[1]) * bend, my2 = (a[1] + by) / 2 + (bx - a[0]) * bend;
      dk.M(a[0], a[1]).Q(mx2, my2, bx, by);
      const ox = L[0] * (o.rw ?? 0.14) * 0.9, oy = L[1] * (o.rw ?? 0.14) * 0.9;
      lt.M(a[0] + ox, a[1] + oy).Q(mx2 + ox, my2 + oy, bx + ox, by + oy);
    }
    A.save(); A.clip(sh.p); A.lineCap = 'round';
    A.strokeStyle = css(o.rc || shade(c, 0.5), o.ra ?? 0.45); A.lineWidth = o.rw ?? 0.14; A.stroke(dk.p);
    A.strokeStyle = `rgba(255,255,255,${o.rl ?? 0.16})`; A.lineWidth = (o.rw ?? 0.14) * 0.8; A.stroke(lt.p);
    A.restore();
    R.save(); R.clip(sh.p); R.strokeStyle = 'rgba(255,255,255,0.22)'; R.lineWidth = (o.rw ?? 0.14) * 1.6; R.stroke(dk.p); R.restore();
  }
  if (o.edgeC) P.inner(sh, css(o.edgeC, o.edgeA ?? 0.6), o.edgeB ?? 0.5);
  if (o.glow) { P.E.save(); P.E.clip(sh.p); shadowOnly(P.E, P.m, css(o.glow, o.ga ?? 0.6), (o.gb ?? 0.6) * k, 0, 0, (cc) => cc.fill(sh.inv, 'evenodd')); P.E.restore(); }
  P.occlude(sh);
  P.rel(sh, o.h ?? 0.42, o.bev ?? 0.5, o.edgeH ?? (o.h ?? 0.42) - 0.12);
  return sh;
}

// overlapping scale arcs (free edge toward the tail, on the left), fading toward the belly and with resolution
function scales(P, sh, o) {
  const k = P.k(), s = o.s;
  if (s * k < 1.6) return;
  const A = P.A, b = sh.b;
  const fade = clamp((s * k - 1.6) / 3);
  const d = new Shape(), dx = s * 0.72, dy = s * 0.82;
  for (let i = 0, x = (o.x1 ?? b[2]); x > (o.x0 ?? b[0]) - s; i++, x -= dx) {
    for (let y = b[1] + (i % 2 ? dy / 2 : 0) - s; y < b[3] + s; y += dy) {
      d.M(x, y - s * 0.5).arc(x, y, s * 0.5, -Math.PI / 2, Math.PI / 2, true);
    }
  }
  A.save(); A.clip(sh.p, sh.rule); if (o.clip) A.clip(o.clip.p, o.clip.rule);
  A.globalCompositeOperation = 'source-atop';
  const g = A.createLinearGradient(0, b[1], 0, b[3]);
  const a = (o.a ?? 0.3) * fade, c = o.c || [0, 0, 0];
  g.addColorStop(0, css(c, a)); g.addColorStop(o.mid ?? 0.55, css(c, a * 0.7)); g.addColorStop(1, css(c, a * (o.belly ?? 0.15)));
  A.strokeStyle = g; A.lineWidth = s * (o.w ?? 0.11); A.stroke(d.p);
  if (o.light !== 0) {
    const L = P.ll(); A.translate(-L[0] * s * 0.12, -L[1] * s * 0.12);
    const g2 = A.createLinearGradient(0, b[1], 0, b[3]);
    g2.addColorStop(0, `rgba(255,255,255,${(o.light ?? 0.16) * fade})`); g2.addColorStop(1, `rgba(255,255,255,${(o.light ?? 0.16) * fade * 0.5})`);
    A.strokeStyle = g2; A.lineWidth = s * 0.07; A.stroke(d.p);
  }
  A.restore();
}

// A fish body: countershaded (back → flank → belly), patterned, rounded by a soft inner shade, sheen along
// the back, domed relief.
function fishBody(P, sh, o = {}) {
  const { A } = P, b = sh.b, h = b[3] - b[1];
  if (o.ao !== 0) P.ao(sh, o.ao ?? 0.4, 1.4, 0.6);
  const g = A.createLinearGradient(0, b[1] + (o.gy0 ?? 0) * h, 0, b[3] - (o.gy1 ?? 0) * h);
  const st = o.stops || [[0, o.back], [o.mid ?? 0.45, o.flank], [1, o.belly]];
  for (const [t, c] of st) g.addColorStop(t, css(c, o.alpha ?? 1));
  A.fillStyle = g; A.fill(sh.p, sh.rule);
  A.save(); A.clip(sh.p, sh.rule);
  if (o.pattern) o.pattern(P, sh);
  A.restore();
  if (o.scales) scales(P, sh, o.scales);
  if (o.sheen !== 0) {
    const sg = A.createLinearGradient(0, b[1], 0, b[1] + h * 0.7);
    sg.addColorStop(0, 'rgba(255,255,255,0)'); sg.addColorStop(0.32, `rgba(255,255,255,${o.sheen ?? 0.14})`); sg.addColorStop(1, 'rgba(255,255,255,0)');
    A.save(); A.globalCompositeOperation = 'source-atop'; A.fillStyle = sg; A.fill(sh.p, sh.rule); A.restore();
  }
  if (o.in !== 0) P.inner(sh, css(o.inC || [0, 0, 0], o.in ?? 0.3), o.inB ?? h * 0.16);
  P.rim(sh, o.hi ?? 0.28, o.lo ?? 0.16, o.rw ?? Math.min(0.4, h * 0.05));
  P.occlude(sh);
  P.rel(sh, o.h ?? 0.72, o.bev ?? h * 0.42, o.edge ?? 0.3);
  return sh;
}

// a fish eye: dark socket shade, metallic iris, pupil, wet highlights; optional eye-shine glow
function fishEye(P, x, y, r, o = {}) {
  const { A, E } = P;
  const iris = o.iris || [196, 172, 112];
  const sr = o.sr ?? 1.35;
  A.save(); A.globalCompositeOperation = 'source-atop';
  const gs = A.createRadialGradient(x, y, r * 0.85, x, y, r * sr);
  gs.addColorStop(0, `rgba(0,0,0,${o.sa ?? 0.45})`); gs.addColorStop(1, 'rgba(0,0,0,0)');
  A.fillStyle = gs; A.beginPath(); A.arc(x, y, r * sr, 0, TAU); A.fill(); A.restore();
  if (o.ring) { A.fillStyle = css(o.ring); A.beginPath(); A.arc(x, y, r * 1.12, 0, TAU); A.fill(); }
  const ball = circ(x, y, r);
  const gi = A.createRadialGradient(x - r * 0.25, y - r * 0.4, r * 0.05, x, y, r);
  gi.addColorStop(0, css(mix(iris, WHITE, 0.45))); gi.addColorStop(0.5, css(iris)); gi.addColorStop(1, css(shade(iris, 0.4)));
  A.fillStyle = gi; A.fill(ball.p);
  const pr = r * (o.pupil ?? 0.58), px = x + r * (o.px ?? 0.08), py = y + r * (o.py ?? 0.02);
  const gp = A.createRadialGradient(px, py, 0, px, py, pr);
  gp.addColorStop(0, css(o.pc || [4, 6, 10])); gp.addColorStop(0.8, css(o.pc || [4, 6, 10])); gp.addColorStop(1, css(o.pc || [4, 6, 10], 0.6));
  A.fillStyle = gp; A.beginPath(); A.arc(px, py, pr, 0, TAU); A.fill();
  P.occlude(ball);
  if (o.glow) {
    const ge = E.createRadialGradient(px, py, 0, px, py, pr * 1.05);
    ge.addColorStop(0, css(mix(o.glow, WHITE, 0.5))); ge.addColorStop(0.6, css(o.glow, 0.8)); ge.addColorStop(1, css(o.glow, 0));
    E.fillStyle = ge; E.beginPath(); E.arc(px, py, pr * 1.05, 0, TAU); E.fill();
  }
  A.fillStyle = `rgba(255,255,255,${o.hl ?? 0.92})`;
  A.beginPath(); A.ellipse(x - r * 0.28, y - r * 0.34, r * 0.19, r * 0.12, -0.55, 0, TAU); A.fill();
  A.fillStyle = 'rgba(255,255,255,0.22)';
  A.beginPath(); A.arc(x + r * 0.3, y + r * 0.32, r * 0.08, 0, TAU); A.fill();
  A.strokeStyle = 'rgba(255,255,255,0.22)'; A.lineWidth = r * 0.1;
  A.beginPath(); A.arc(x, y, r * 0.86, rad(110), rad(160)); A.stroke();
  P.rel(ball, o.h ?? 0.86, r * 0.7, (o.h ?? 0.86) - 0.22);
}

// a row of teeth along a jaw polyline; dir = +1 points down (upper jaw), -1 up (lower jaw)
function teeth(P, pts, n, len, w, dir, o = {}) {
  const { A, R } = P, rng = P.rng;
  for (let i = 0; i < n; i++) {
    const t = (i + 0.5) / n, [x, y] = sampleLine(pts, t);
    const l = len * (o.vary ? lerp(1 - o.vary, 1 + o.vary * 0.5, rng()) : 1) * (o.taper ? lerp(o.taper, 1, t) : 1);
    const lean = (o.lean ?? 0) * l, ww = w * (o.taper ? lerp(o.taper, 1, t) : 1);
    const tip = [x + lean, y + dir * l];
    const sh = new Shape().M(x - ww / 2, y).Q(x - ww * 0.35 + lean * 0.4, y + dir * l * 0.6, tip[0], tip[1]).Q(x + ww * 0.35 + lean * 0.5, y + dir * l * 0.5, x + ww / 2, y).Z();
    const g = A.createLinearGradient(x, y, tip[0], tip[1]);
    const c = o.c || [236, 230, 214];
    g.addColorStop(0, css(shade(c, 0.8), o.a ?? 1)); g.addColorStop(0.4, css(c, o.a ?? 1)); g.addColorStop(1, css(mix(c, WHITE, 0.4), (o.a ?? 1) * (o.tipA ?? 0.75)));
    A.fillStyle = g; A.fill(sh.p);
    if (o.e) { P.E.fillStyle = css(o.e); P.E.fill(sh.p); } else P.occlude(sh);
    R.fillStyle = gray(o.h ?? 0.75); R.fill(sh.p);
  }
}

// operculum / gill slit line: dark groove with a lit lip
function gill(P, sh, o = {}) { P.seam(sh, { w: o.w ?? 0.24, a: o.a ?? 0.32, hi: o.hi ?? 0.14, d: o.d ?? 0.22, clip: o.clip }); }

// scattered soft spots inside the current clip (call within a fishBody pattern)
function spots(P, box, n, r0, r1, col, a, o = {}) {
  const A = P.A, rng = P.rng;
  A.save(); A.globalCompositeOperation = o.op || 'source-atop';
  for (let i = 0; i < n; i++) {
    const x = lerp(box[0], box[2], rng()), y = lerp(box[1], box[3], o.yb ? Math.pow(rng(), o.yb) : rng());
    const r = lerp(r0, r1, rng());
    if (o.soft) {
      const g = A.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, css(col, a)); g.addColorStop(0.6, css(col, a * 0.7)); g.addColorStop(1, css(col, 0));
      A.fillStyle = g;
    } else A.fillStyle = css(col, a * lerp(0.7, 1, rng()));
    A.beginPath(); A.ellipse(x, y, r * (o.sx ?? 1), r * (o.sy ?? 1), o.rot ?? 0, 0, TAU); A.fill();
  }
  A.restore();
}

// ----- weathering

// barnacles: little volcano shells with a dark opening
function barnacles(P, pts, r, o = {}) {
  const { A, R } = P, rng = P.rng, L = P.ll();
  const c = o.c || [214, 208, 192];
  for (const [x, y, s = 1] of pts) {
    const rr = r * s * lerp(0.7, 1.2, rng());
    const sh = circ(x, y, rr);
    P.ao(sh, 0.45, 0.6, 0.35);
    const g = A.createRadialGradient(x + L[0] * rr * 0.5, y + L[1] * rr * 0.5, 0, x, y, rr);
    g.addColorStop(0, css(mix(c, WHITE, 0.3))); g.addColorStop(0.7, css(c)); g.addColorStop(1, css(shade(c, 0.6)));
    A.fillStyle = g; A.fill(sh.p);
    if (rr * P.k() > 3) {
      A.strokeStyle = 'rgba(60,50,40,0.35)'; A.lineWidth = rr * 0.12; A.beginPath();
      for (let i = 0; i < 6; i++) { const a = (i / 6) * TAU + rng(); A.moveTo(x + Math.cos(a) * rr * 0.35, y + Math.sin(a) * rr * 0.35); A.lineTo(x + Math.cos(a) * rr * 0.95, y + Math.sin(a) * rr * 0.95); }
      A.stroke();
    }
    A.fillStyle = 'rgba(24,20,18,0.85)'; A.beginPath(); A.ellipse(x, y, rr * 0.34, rr * 0.22, rng() * 3, 0, TAU); A.fill();
    P.occlude(sh);
    R.fillStyle = gray(o.h ?? 0.75); R.fill(sh.p);
    R.fillStyle = gray((o.h ?? 0.75) - 0.25); R.beginPath(); R.arc(x, y, rr * 0.3, 0, TAU); R.fill();
  }
}
// short fuzzy algae strands growing up from a polyline (along top edges of wrecks and rocks)
function fuzz(P, pts, len, n, col, o = {}) {
  const { A, R } = P, rng = P.rng;
  const sh = new Shape(), sh2 = new Shape();
  for (let i = 0; i < n; i++) {
    const [x, y] = sampleLine(pts, rng());
    const l = len * lerp(0.4, 1, rng()), a = -Math.PI / 2 + (rng() - 0.5) * (o.spread ?? 0.9);
    const bx = x + Math.cos(a) * l, by = y + Math.sin(a) * l;
    (rng() < 0.5 ? sh : sh2).M(x, y + (o.root ?? 0.3)).Q(x + Math.cos(a + 0.4) * l * 0.5, y + Math.sin(a + 0.4) * l * 0.5, bx, by);
  }
  A.save(); A.lineCap = 'round';
  A.strokeStyle = css(shade(col, 0.7), o.a ?? 0.9); A.lineWidth = o.w ?? 0.35; A.stroke(sh.p);
  A.strokeStyle = css(mix(col, WHITE, 0.15), o.a ?? 0.9); A.lineWidth = (o.w ?? 0.35) * 0.8; A.stroke(sh2.p);
  A.restore();
  P.E.save(); P.E.strokeStyle = '#000'; P.E.lineWidth = o.w ?? 0.35; P.E.stroke(sh.p); P.E.stroke(sh2.p); P.E.restore();
  R.save(); R.strokeStyle = gray(o.h ?? 0.55); R.lineWidth = (o.w ?? 0.35) * 1.2; R.lineCap = 'round'; R.stroke(sh.p); R.stroke(sh2.p); R.restore();
}
// rust running down from a point
function rustRun(P, x, y, len, w, col, a = 0.5) {
  const A = P.A;
  const g = A.createLinearGradient(x, y, x, y + len);
  g.addColorStop(0, css(col, a)); g.addColorStop(0.4, css(col, a * 0.6)); g.addColorStop(1, css(col, 0));
  A.save(); A.globalCompositeOperation = 'source-atop'; A.fillStyle = g;
  A.beginPath(); A.moveTo(x - w / 2, y); A.quadraticCurveTo(x - w * 0.3, y + len * 0.6, x, y + len); A.quadraticCurveTo(x + w * 0.35, y + len * 0.6, x + w / 2, y); A.closePath(); A.fill();
  A.restore();
}

// ----- stone (per-pixel): an irregular boulder or outcrop seen from the side, resting on a flat base

const L3 = (() => { const v = [-0.42, -0.72, 0.55]; const l = Math.hypot(...v); return v.map((x) => x / l); })();

// o: base (flatness of the bottom), irr, tone colours (c0 dark, c1 light), cracks, encrust (0..1), silt (0..1)
function stone(P, w, h, o = {}) {
  const rng = P.rng, N = P.noise;
  const ax = (w / 2) * (o.fx ?? 0.97), ay = (h / 2) * (o.fy ?? 0.97), cy0 = o.cy ?? 0;
  const harm = [];
  for (let k = 2; k <= 7; k++) harm.push([k, ((rng() * 0.6 + 0.4) * (rng() < 0.5 ? -1 : 1) * (o.irr ?? 0.14)) / Math.pow(k, 0.85), rng() * TAU]);
  const cuts = [];
  for (let i = 0; i < (o.cuts ?? 3); i++) cuts.push([-Math.PI / 2 + (rng() - 0.5) * 2.6, lerp(0.82, 0.94, rng())]);
  if (o.base !== 0) cuts.push([Math.PI / 2, o.base ?? 0.8]);
  const raw = (th) => {
    let r = 1; for (const [k, a, ph] of harm) r += a * Math.cos(k * th + ph);
    r += N.fbm(Math.cos(th) * 1.7 + 7, Math.sin(th) * 1.7 + 3, 3) * 0.1;
    for (const [phi, c] of cuts) { const cc = Math.cos(th - phi); if (cc > 0.05) r = Math.min(r, (c * 1.06) / cc); }
    return r;
  };
  const LUT = new Float32Array(513);
  let mx = 0; for (let i = 0; i <= 512; i++) { LUT[i] = raw((i / 512) * TAU - Math.PI); mx = Math.max(mx, LUT[i]); }
  for (let i = 0; i <= 512; i++) LUT[i] /= mx;
  const radius = (th) => { const f = ((th + Math.PI) / TAU) * 512, i = Math.floor(f) & 511; return lerp(LUT[i], LUT[i + 1], f - Math.floor(f)); };
  const R0 = Math.min(ax, ay), S = R0 * 0.9;
  const c0 = o.c0 || [58, 60, 62], c1 = o.c1 || [118, 112, 100], c2 = o.c2 || [150, 140, 122];
  const enc = o.encrust ?? 0.4, silt = o.silt ?? 0.5, crk = o.cracks ?? 0.6;
  const encC = o.encC || C.coralline, algC = o.algC || [92, 110, 58], siltC = o.siltC || [168, 156, 130];
  P.rasterArrays([-w / 2, -h / 2, w / 2, h / 2], (g) => {
    const W = g.W, H = g.H, px = g.px, x0 = g.wx(0), y0 = g.wy(0);
    const gs = px * 2, GW = (W >> 1) + 4, GH = (H >> 1) + 4, gx0 = x0 - gs, gy0 = y0 - gs;
    const hh = new Float32Array(GW * GH), tone = new Float32Array(GW * GH), cav = new Float32Array(GW * GH);
    for (let j = 0; j < GH; j++) {
      const y = gy0 + j * gs;
      for (let i = 0; i < GW; i++) {
        const x = gx0 + i * gs, k = j * GW + i;
        const nx = x / ax, ny = (y - cy0) / ay, d = Math.sqrt(nx * nx + ny * ny);
        const r = radius(Math.atan2(ny, nx));
        const t = d / r < 1 ? d / r : 1;
        const lump = N.fbm(x * 0.07 + 13, y * 0.07, 3), mid = N.fbm(x * 0.2, y * 0.2, 3);
        // strata: faint horizontal layering plus fractures
        const strata = Math.sin((y + lump * 3) * (o.strata ?? 0.9)) * 0.015;
        let H0 = Math.sqrt(1 - t * t) * 0.5 + 0.2 + lump * 0.22 + mid * 0.12 + N.n2(x * 0.6 + 9, y * 0.6) * 0.03 + strata;
        let cv = 0;
        if (crk) {
          const v = 1 - Math.abs(N.n2(x * 0.16 + 30, y * 0.16 - 12) + N.n2(x * 0.5, y * 0.5 + 5) * 0.12);
          const cr = smooth(0.955, 0.99, v) * crk * smooth(0.15, 0.5, 1 - t);
          H0 -= cr * 0.16; cv = Math.max(cv, cr * 0.8);
        }
        hh[k] = H0; cav[k] = cv;
        tone[k] = clamp(0.5 + N.n2(x * 0.09 + 31, y * 0.09 - 17) * 0.8 + mid * 0.7);
      }
    }
    const sx = new Float32Array(GW * GH), sy = new Float32Array(GW * GH);
    for (let j = 1; j < GH - 1; j++) for (let i = 1; i < GW - 1; i++) {
      const k = j * GW + i;
      sx[k] = ((hh[k + 1] - hh[k - 1]) / (2 * gs)) * S; sy[k] = ((hh[k + GW] - hh[k - GW]) / (2 * gs)) * S;
    }
    for (let j = 0; j < H; j++) {
      const y = y0 + j * px, fy = (y - gy0) / gs, jy = Math.floor(fy), ty = fy - jy;
      for (let i = 0; i < W; i++) {
        const x = x0 + i * px;
        const nx0 = x / ax, ny0 = (y - cy0) / ay, d = Math.sqrt(nx0 * nx0 + ny0 * ny0);
        const r = radius(Math.atan2(ny0, nx0));
        const al = clamp(((r - d) * R0) / px + 0.5);
        if (al <= 0) continue;
        const fx = (x - gx0) / gs, ix = Math.floor(fx), tx = fx - ix, k = jy * GW + ix;
        const Hv = lerp(lerp(hh[k], hh[k + 1], tx), lerp(hh[k + GW], hh[k + GW + 1], tx), ty);
        let nx = -lerp(lerp(sx[k], sx[k + 1], tx), lerp(sx[k + GW], sx[k + GW + 1], tx), ty);
        let ny = -lerp(lerp(sy[k], sy[k + 1], tx), lerp(sy[k + GW], sy[k + GW + 1], tx), ty), nz = 1;
        // the silhouette curves away: tilt the normal outward near the rim
        const rimT = smooth(0.55, 1, d / r) * 0.9;
        nx += nx0 / (d || 1) * rimT; ny += ny0 / (d || 1) * rimT;
        const l = Math.sqrt(nx * nx + ny * ny + nz * nz); nx /= l; ny /= l; nz /= l;
        const cv = lerp(lerp(cav[k], cav[k + 1], tx), lerp(cav[k + GW], cav[k + GW + 1], tx), ty);
        const tn = lerp(lerp(tone[k], tone[k + 1], tx), lerp(tone[k + GW], tone[k + GW + 1], tx), ty);
        const diff = Math.max(0, nx * L3[0] + ny * L3[1] + nz * L3[2]);
        const shd = (0.62 + 0.55 * diff) * (1 - cv * 0.55) + N.n2(x * 2.6, y * 2.6) * 0.07;
        const hi = clamp((Hv - 0.6) * 1.3) * 0.45;
        let cr = lerp(c0[0], c1[0], tn), cg = lerp(c0[1], c1[1], tn), cb = lerp(c0[2], c1[2], tn);
        cr = lerp(cr, c2[0], hi); cg = lerp(cg, c2[1], hi); cb = lerp(cb, c2[2], hi);
        // surfaces facing up collect silt and algae
        const up = clamp(-ny * 1.6 - 0.15) * smooth(0.0, 0.4, 1 - d / r + 0.3);
        if (silt > 0) {
          const s2 = up * silt * smooth(0.35, 0.65, N.fbm(x * 0.25 + 3, y * 0.25 + 7, 2) + 0.35);
          cr = lerp(cr, siltC[0], s2); cg = lerp(cg, siltC[1], s2); cb = lerp(cb, siltC[2], s2);
        }
        if (enc > 0) {
          const e1 = smooth(0.62, 0.74, N.fbm(x * 0.18 - 20, y * 0.18 + 40, 3) + enc * 0.25) * (1 - cv);
          cr = lerp(cr, encC[0], e1 * 0.85); cg = lerp(cg, encC[1], e1 * 0.85); cb = lerp(cb, encC[2], e1 * 0.85);
          const e2 = up * smooth(0.5, 0.7, N.fbm(x * 0.3 + 60, y * 0.3, 2) + enc * 0.2) * (o.algae ?? 1);
          cr = lerp(cr, algC[0], e2 * 0.8); cg = lerp(cg, algC[1], e2 * 0.8); cb = lerp(cb, algC[2], e2 * 0.8);
        }
        const o4 = (j * W + i) * 4;
        g.a[o4] = cr * shd; g.a[o4 + 1] = cg * shd; g.a[o4 + 2] = cb * shd; g.a[o4 + 3] = al * 255;
        g.r[o4] = g.r[o4 + 1] = g.r[o4 + 2] = clamp(Hv) * 255; g.r[o4 + 3] = al * 255;
      }
    }
  });
  return { radius, ax, ay, cy: cy0 };
}

// ----- crystals: hexagonal prisms with a pointed termination, three visible faces, glowing core

function prism(P, x, y, ang, len, wid, col, o = {}) {
  P.at(x, y, ang, () => {
    const { A, E, R } = P;
    const tipL = wid * (o.tip ?? 1.1), wl = wid * 0.5;
    const out = poly([[0, -len], [wid, -len + tipL], [wid, 0], [0, wid * 0.3], [-wid, 0], [-wid, -len + tipL]]);
    P.ao(out, 0.5, 0.8, 0.4);
    const L = P.ll(), litLeft = L[0] < 0;
    const faces = [
      [[-wid, -len + tipL], [-wl, -len + tipL * 0.9], [-wl, wid * 0.15], [-wid, 0]],
      [[-wl, -len + tipL * 0.9], [wl, -len + tipL * 0.9], [wl, wid * 0.15], [-wl, wid * 0.15]],
      [[wl, -len + tipL * 0.9], [wid, -len + tipL], [wid, 0], [wl, wid * 0.15]],
      [[0, -len], [-wid, -len + tipL], [-wl, -len + tipL * 0.9]],
      [[0, -len], [-wl, -len + tipL * 0.9], [wl, -len + tipL * 0.9]],
      [[0, -len], [wl, -len + tipL * 0.9], [wid, -len + tipL]],
    ];
    const lit = litLeft ? [0.62, 0.34, 0.12, 0.9, 0.7, 0.4] : [0.12, 0.34, 0.62, 0.4, 0.7, 0.9];
    const dark = o.dark || shade(col, 0.35), light = o.light || mix(col, WHITE, 0.55);
    faces.forEach((f, i) => {
      const sh = poly(f);
      const g = A.createLinearGradient(0, -len, 0, wid * 0.3);
      g.addColorStop(0, css(mix(dark, light, Math.min(1, lit[i] + 0.15)), o.a ?? 0.96)); g.addColorStop(1, css(mix(dark, light, lit[i] * 0.6), o.a ?? 0.96));
      A.fillStyle = g; A.fill(sh.p);
      const ge = E.createLinearGradient(0, -len, 0, wid * 0.3);
      const ek = o.glow ?? 1;
      ge.addColorStop(0, css(shade(mix(col, WHITE, 0.3), (0.55 + 0.45 * lit[i]) * ek))); ge.addColorStop(0.6, css(shade(col, (0.35 + 0.5 * lit[i]) * ek))); ge.addColorStop(1, css(shade(col, 0.12 * ek)));
      E.fillStyle = ge; E.fill(sh.p);
    });
    // inner core glow line and crisp edges
    E.save(); E.globalCompositeOperation = 'lighter'; E.strokeStyle = css(mix(col, WHITE, 0.6), 0.45 * (o.glow ?? 1)); E.lineWidth = wid * 0.16; E.lineCap = 'round';
    E.beginPath(); E.moveTo(0, -len + tipL * 0.6); E.lineTo(0, -wid * 0.4); E.stroke(); E.restore();
    A.save(); A.strokeStyle = 'rgba(255,255,255,0.42)'; A.lineWidth = Math.max(0.06, wid * 0.06); A.lineJoin = 'round';
    A.beginPath(); A.moveTo(litLeft ? -wl : wl, wid * 0.15); A.lineTo(litLeft ? -wl : wl, -len + tipL * 0.9); A.lineTo(0, -len); A.stroke();
    A.strokeStyle = 'rgba(255,255,255,0.25)'; A.beginPath(); A.moveTo(litLeft ? wl : -wl, wid * 0.15); A.lineTo(litLeft ? wl : -wl, -len + tipL * 0.9); A.stroke();
    A.restore();
    P.rel(out, o.h ?? 0.85, wid * 0.7, (o.h ?? 0.85) - 0.3);
    R.fillStyle = 'rgba(255,255,255,0.18)'; R.beginPath(); R.moveTo(0, -len); R.lineTo(wl, -len + tipL); R.lineTo(wl * 0.4, 0); R.lineTo(-wl * 0.4, 0); R.lineTo(-wl, -len + tipL); R.fill();
  });
}

// ----- FX helpers (white / greyscale)

function radialTex(P, r, stops, o = {}) {
  const { A, E } = P;
  for (const c of [A, E]) {
    if (c === E && o.e === false) continue;
    const g = c.createRadialGradient(0, 0, 0, 0, 0, r);
    for (const [t, a] of stops) g.addColorStop(t, `rgba(255,255,255,${a * (c === E ? (o.ek ?? 1) : 1)})`);
    c.save(); c.globalCompositeOperation = c === E ? 'lighter' : 'source-over'; c.fillStyle = g; c.fillRect(-r, -r, 2 * r, 2 * r); c.restore();
  }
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
// ===== submarines (face right): painted composite hulls, acrylic domes, LED floodlights, ducted thrusters
//
// Attachment points, world units from the sprite centre (+x forward, +y down), for the page's `mount`:
//   sub            lamp (main, upper)   second lamp      prop (centre of "helice", drawn behind the hull)
//   sub_luciole    [14.0, -10.9]        [14.3,  8.6]     [-19.0, -0.2]
//   sub_marlin     [22.0,   3.6]        —                [-24.0,  0.0]
//   sub_foreuse    [14.9, -12.0]        [14.2, 10.4]     [-25.8, -0.6]
//   sub_sonde      [17.7,  -9.8]        [16.4,  7.2]     [-22.4, -0.2]
//   sub_abysse     [26.3,  -2.0]        [25.6, 14.6]     [-29.3, -9.0]
//   drone_sonde    [ 4.3,  -1.25] (camera eye at [4.1, 1.3]); no propeller.
// Every lamp points along +x. "helice" (5 × 12) is the propeller seen edge-on: squash its height to turn it.

// painted composite: glossy clear-coat over a smooth gradient
function paint(P, sh, col, o = {}) {
  P.plate(sh, col, { m: o.m || 'ceramic', h: o.h ?? 0.66, bev: o.bev ?? 2.0, edge: o.edge ?? 0.3, gloss: o.gloss ?? 0.24, gs: o.gs ?? 0.5, ga: o.ga ?? 0.32, hi: o.hi ?? 0.42, lo: o.lo ?? 0.28, rw: o.rw ?? 0.4, ao: o.ao, in: o.in, inB: o.inB, tex: o.tex });
  const b = sh.b, h = b[3] - b[1], A = P.A;
  if (o.horizon !== 0 && P.spx(sh) > 14) {
    // lacquer: the bright surface reflected above a soft horizon, the dark depths below it
    const g = A.createLinearGradient(0, b[1], 0, b[3]), k = o.horizon ?? 1;
    g.addColorStop(0, `rgba(255,255,255,${0.16 * k})`); g.addColorStop(0.36, `rgba(255,255,255,${0.07 * k})`); g.addColorStop(0.47, 'rgba(255,255,255,0)');
    g.addColorStop(0.53, `rgba(0,10,20,${0.12 * k})`); g.addColorStop(1, `rgba(0,10,20,${0.22 * k})`);
    A.save(); A.globalCompositeOperation = 'source-atop'; A.fillStyle = g; A.fill(sh.p, sh.rule); A.restore();
  }
  if (o.grime !== 0 && P.spx(sh) > 10) P.tex(sh, 'blotch', shade(col, 0.55), { s: 14, lo: 0.62, hi: 0.95, a: 0.14 * (o.grime ?? 1) });
  return sh;
}

// a seated pilot in profile facing right, head centre (x, y), head radius s; lit from below-front by the console
function pilot(P, x, y, s, o = {}) {
  const { A, E } = P;
  const suit = o.suit || [44, 56, 72], skin = o.skin || [124, 96, 80], seat = o.seat || [34, 38, 46];
  // seat back and headrest
  const sb = new Shape().M(x - 2.3 * s, y - 1.5 * s).C(x - 1.1 * s, y - 1.9 * s, x - 0.9 * s, y - 0.6 * s, x - 1.2 * s, y + 0.6 * s)
    .L(x - 0.9 * s, y + 4.6 * s).L(x - 2.6 * s, y + 4.8 * s).C(x - 3.0 * s, y + 2.4 * s, x - 3.2 * s, y - 0.6 * s, x - 2.3 * s, y - 1.5 * s).Z();
  A.fillStyle = css(seat, 0.95); A.fill(sb.p);
  stroke(P, new Shape().M(x - 2.6 * s, y - 1.0 * s).L(x - 2.0 * s, y + 4.4 * s), [120, 130, 140], s * 0.16, 0.35);
  // torso and arm reaching to the controls
  const torso = new Shape().M(x - 1.2 * s, y + 1.0 * s).C(x + 0.2 * s, y + 0.7 * s, x + 1.4 * s, y + 1.2 * s, x + 1.6 * s, y + 2.4 * s)
    .C(x + 1.8 * s, y + 3.4 * s, x + 1.6 * s, y + 4.4 * s, x + 1.2 * s, y + 5.0 * s).L(x - 1.3 * s, y + 5.0 * s).C(x - 1.7 * s, y + 3.4 * s, x - 1.8 * s, y + 1.8 * s, x - 1.2 * s, y + 1.0 * s).Z();
  const gt = A.createLinearGradient(x - 1.5 * s, 0, x + 1.8 * s, 0);
  gt.addColorStop(0, css(shade(suit, 0.7), 0.97)); gt.addColorStop(1, css(mix(suit, [90, 140, 160], 0.35), 0.97));
  A.fillStyle = gt; A.fill(torso.p);
  const arm = strand([[x + 0.2 * s, y + 1.7 * s], [x + 1.6 * s, y + 2.9 * s], [x + 3.0 * s, y + 3.1 * s]], s * 0.85, s * 0.6);
  A.fillStyle = css(mix(suit, [80, 120, 140], 0.25), 0.97); A.fill(arm.p);
  A.fillStyle = css(skin, 0.95); A.beginPath(); A.arc(x + 3.1 * s, y + 3.1 * s, s * 0.36, 0, TAU); A.fill();
  // neck, head, headset
  A.fillStyle = css(shade(skin, 0.75), 0.97); A.fillRect(x - 0.35 * s, y + 0.5 * s, 0.75 * s, 0.8 * s);
  const hd = new Shape().M(x + 0.95 * s, y - 0.1 * s).C(x + 1.05 * s, y - 0.9 * s, x + 0.5 * s, y - 1.05 * s, x - 0.05 * s, y - 1.0 * s)
    .C(x - 0.9 * s, y - 0.95 * s, x - 1.05 * s, y - 0.1 * s, x - 0.95 * s, y + 0.35 * s).C(x - 0.8 * s, y + 0.95 * s, x - 0.1 * s, y + 1.05 * s, x + 0.4 * s, y + 0.95 * s)
    .L(x + 0.75 * s, y + 0.7 * s).L(x + 0.8 * s, y + 0.35 * s).L(x + 1.12 * s, y + 0.12 * s).Z();
  const gh = A.createLinearGradient(x - s, y, x + 1.1 * s, y + 0.4 * s);
  gh.addColorStop(0, css(shade(skin, 0.55), 0.98)); gh.addColorStop(0.7, css(skin, 0.98)); gh.addColorStop(1, css(mix(skin, [170, 230, 240], 0.3), 0.98));
  A.fillStyle = gh; A.fill(hd.p);
  A.fillStyle = css(o.hair || [30, 26, 24], 0.97);
  A.beginPath(); A.moveTo(x + 0.75 * s, y - 0.55 * s); A.bezierCurveTo(x + 0.4 * s, y - 1.25 * s, x - 1.2 * s, y - 1.2 * s, x - 1.0 * s, y + 0.2 * s); A.lineTo(x - 0.55 * s, y + 0.1 * s); A.bezierCurveTo(x - 0.3 * s, y - 0.5 * s, x + 0.2 * s, y - 0.75 * s, x + 0.75 * s, y - 0.55 * s); A.fill();
  A.strokeStyle = css([28, 30, 34], 0.95); A.lineWidth = s * 0.2; A.beginPath(); A.arc(x - 0.1 * s, y - 0.05 * s, s * 1.02, rad(-160), rad(-20)); A.stroke();
  A.fillStyle = css([36, 38, 42], 0.97); A.beginPath(); A.ellipse(x - 0.15 * s, y + 0.05 * s, s * 0.32, s * 0.42, 0, 0, TAU); A.fill();
  // console glow catching the face and hands
  E.save(); E.globalCompositeOperation = 'lighter';
  const ge = E.createRadialGradient(x + 1.2 * s, y + 0.6 * s, 0, x + 1.2 * s, y + 0.6 * s, s * 1.3);
  ge.addColorStop(0, css(o.glow || GLOW.cyan, 0.22)); ge.addColorStop(1, css(o.glow || GLOW.cyan, 0));
  E.fillStyle = ge; E.fill(hd.p); E.restore();
}

// instrument console in the lower front of a cockpit: dark slab, glowing screens
function consoleDesk(P, pts, screens, col = GLOW.cyan) {
  const { A, E } = P;
  const sh = poly(pts, 0.3);
  A.fillStyle = css([22, 26, 32], 0.97); A.fill(sh.p);
  for (const [x, y, w, h, c] of screens) {
    const s = rrect(x, y, w, h, Math.min(w, h) * 0.2);
    const cc = c || col;
    A.fillStyle = css(mix(cc, WHITE, 0.4), 0.9); A.fill(s.p);
    const g = E.createLinearGradient(x, y, x + w, y + h);
    g.addColorStop(0, css(mix(cc, WHITE, 0.3))); g.addColorStop(1, css(shade(cc, 0.6)));
    E.fillStyle = g; E.fill(s.p);
  }
}

// a big acrylic dome seen from the side: see-through (partial alpha), the cockpit inside, reflections on top
function dome(P, sh, o = {}) {
  const { A, E } = P, b = sh.b;
  const w = b[2] - b[0], h = b[3] - b[1], cx = o.cx ?? sh.cx, cy = o.cy ?? sh.cy, r = Math.max(w, h) / 2;
  const L = P.ll();
  const tint = o.tint || [16, 52, 66];
  P.ao(sh, 0.5, 1.2, 0.4);
  const g = A.createRadialGradient(cx + w * 0.1, cy + h * 0.08, 0, cx, cy, r * 1.02);
  g.addColorStop(0, css(tint, o.a0 ?? 0.42)); g.addColorStop(0.72, css(shade(tint, 0.85), o.a1 ?? 0.58)); g.addColorStop(1, css(shade(tint, 0.6), 0.86));
  // clear whatever hull was below so the dome stays see-through
  A.save(); A.globalCompositeOperation = 'destination-out'; A.fillStyle = '#000'; A.fill(sh.p); A.restore();
  A.fillStyle = g; A.fill(sh.p);
  P.occlude(sh);
  A.save(); A.clip(sh.p); E.save(); E.clip(sh.p);
  if (o.inside) o.inside(P);
  E.restore();
  // the acrylic veil over the contents, thicker toward the rim
  const v = A.createRadialGradient(cx, cy, r * 0.35, cx, cy, r);
  v.addColorStop(0, 'rgba(40,110,130,0.10)'); v.addColorStop(0.8, 'rgba(50,120,140,0.24)'); v.addColorStop(1, 'rgba(120,190,210,0.5)');
  A.fillStyle = v; A.fill(sh.p);
  // broad soft reflection of the surface light (upper left), following the curvature
  A.save();
  A.translate(cx, cy); A.rotate(o.ra ?? -0.6);
  const rg = A.createRadialGradient(-r * 0.15, -r * 0.62, 0, -r * 0.15, -r * 0.62, r * 0.62);
  rg.addColorStop(0, 'rgba(235,250,255,0.55)'); rg.addColorStop(0.5, 'rgba(210,240,250,0.2)'); rg.addColorStop(1, 'rgba(200,235,250,0)');
  A.fillStyle = rg; A.beginPath(); A.ellipse(-r * 0.15, -r * 0.62, r * 0.68, r * 0.36, 0, 0, TAU); A.fill();
  // crisp softbox highlight
  A.fillStyle = 'rgba(255,255,255,0.85)';
  A.beginPath(); A.ellipse(-r * 0.2, -r * 0.74, r * 0.3, r * 0.075, 0, 0, TAU); A.fill();
  A.fillStyle = 'rgba(255,255,255,0.5)';
  A.beginPath(); A.ellipse(r * 0.18, -r * 0.7, r * 0.09, r * 0.05, 0.2, 0, TAU); A.fill();
  A.restore();
  // thin rim reflection along the lit edge and a faint teal bounce at the bottom
  A.strokeStyle = 'rgba(235,250,255,0.55)'; A.lineWidth = Math.max(0.12, r * 0.035);
  A.beginPath(); A.arc(cx, cy, r * 0.93, rad(o.rimA0 ?? 195), rad(o.rimA1 ?? 255)); A.stroke();
  A.strokeStyle = 'rgba(120,230,230,0.35)'; A.lineWidth = Math.max(0.12, r * 0.05);
  A.beginPath(); A.arc(cx, cy, r * 0.9, rad(30), rad(110)); A.stroke();
  A.restore();
  P.rel(sh, o.h ?? 0.92, o.bev ?? r * 0.75, o.edge ?? 0.5);
  return sh;
}

// LED floodlight pointing right: housing, heat-sink fins, lens with emitters
function floodlight(P, x, y, len, hgt, o = {}) {
  const { A, E } = P;
  const hs = rrect(x - len / 2, y - hgt / 2, len, hgt, hgt * 0.38);
  P.plate(hs, o.c || C.graphite, { m: 'gun', h: o.h ?? 0.7, bev: hgt * 0.35, hi: 0.45, lo: 0.35, ao: o.ao });
  for (let i = 1; i <= 3; i++) P.seam(line([[x - len / 2 + i * len * 0.12, y - hgt / 2 + 0.15], [x - len / 2 + i * len * 0.12, y + hgt / 2 - 0.15]]), { w: Math.min(0.2, hgt * 0.1), a: 0.5, clip: hs });
  const bz = rrect(x + len / 2 - hgt * 0.42, y - hgt * 0.5, hgt * 0.42, hgt, hgt * 0.2);
  P.plate(bz, C.steelL, { m: 'steel', h: (o.h ?? 0.7) + 0.06, bev: hgt * 0.15, ao: 0.2, hi: 0.55, lo: 0.35 });
  const lens = oval(x + len / 2 - hgt * 0.1, y, hgt * 0.16, hgt * 0.4);
  const col = o.col || GLOW.lamp;
  A.fillStyle = css(mix(col, WHITE, 0.6)); A.fill(lens.p);
  const ge = E.createLinearGradient(x + len / 2 - hgt * 0.3, 0, x + len / 2 + hgt * 0.05, 0);
  ge.addColorStop(0, css(col)); ge.addColorStop(1, css(mix(col, WHITE, 0.85)));
  E.fillStyle = ge; E.fill(lens.p);
  // emitter dots behind the lens
  for (let i = -1; i <= 1; i++) dot(P, x + len / 2 - hgt * 0.1, y + i * hgt * 0.24, hgt * 0.14, col, 1, { core: 0.95 });
  P.R.fillStyle = gray((o.h ?? 0.7) + 0.08); P.R.fill(lens.p);
  return [x + len / 2, y];
}

// small status LED
function led(P, x, y, r, col) { P.lamp(x, y, r, col, { socket: true, sc: [26, 28, 32], h: 0.7 }); }

// shading of a horizontal cylinder across its height (overlay on what is drawn inside sh)
function cylShade(P, sh, y0, y1, k = 1) {
  const A = P.A, g = A.createLinearGradient(0, y0, 0, y1);
  g.addColorStop(0, `rgba(0,0,0,${0.3 * k})`); g.addColorStop(0.2, `rgba(255,255,255,${0.3 * k})`); g.addColorStop(0.34, 'rgba(255,255,255,0)');
  g.addColorStop(0.72, `rgba(0,0,0,${0.14 * k})`); g.addColorStop(1, `rgba(0,0,0,${0.5 * k})`);
  A.save(); A.globalCompositeOperation = 'source-atop'; A.fillStyle = g; A.fill(sh.p, sh.rule); A.restore();
}

// horizontal ducted thruster seen from the side (axis along x), centre (x, y)
function duct(P, x, y, len, r, col, o = {}) {
  const body = rrect(x - len / 2, y - r, len, 2 * r, r * 0.6);
  P.plate(body, col, { m: 'flat', h: 0.66, bev: r * 0.7, hi: 0.3, lo: 0.2, gloss: o.paint ? 0.12 : 0 });
  cylShade(P, body, y - r, y + r);
  const lip = o.lip || C.graphite;
  for (const lx of [x + len / 2 - r * 0.5, x - len / 2]) {
    const l = rrect(lx, y - r * 1.05, r * 0.5, r * 2.1, r * 0.22);
    P.plate(l, lip, { m: 'flat', h: 0.72, bev: r * 0.2, ao: 0.3, hi: 0.3, lo: 0.2 });
    cylShade(P, l, y - r * 1.05, y + r * 1.05);
  }
  if (o.band !== false) { const bd = rrect(x - len * 0.1, y - r, len * 0.12, 2 * r, 0); P.A.save(); P.A.clip(body.p); decal(P, bd, o.bandC || shade(col, 0.75), 0.8); P.A.restore(); }
  P.recess(oval(x - len / 2 - r * 0.02, y, r * 0.28, r * 0.86), C.ink, { h: 0.35, lo: 0.7 });
  P.glow(oval(x - len / 2 - r * 0.02, y, r * 0.17, r * 0.64), o.glow || GLOW.cyan, { core: 0.55, h: 0.4, aw: 0.45 });
}

// a vertical thruster seen edge-on (a short horizontal ring with a grille)
function vthruster(P, x, y, w, h, col) {
  const s = rrect(x - w / 2, y - h / 2, w, h, h * 0.45);
  P.plate(s, col, { m: 'gun', h: 0.7, bev: h * 0.3, hi: 0.4, lo: 0.4 });
  for (let i = 1; i < 6; i++) P.seam(line([[x - w / 2 + (w * i) / 6, y - h * 0.32], [x - w / 2 + (w * i) / 6, y + h * 0.32]]), { w: 0.14, a: 0.45, clip: s });
}

// skid runner along pts with vertical struts
function skid(P, pts, struts, w = 1.0, col = C.steel) {
  for (const [x, y0, y1] of struts) pipe(P, line([[x, y0], [x, y1]]), w * 0.7, shade(col, 0.85), { h: 0.55, cap: 'butt' });
  pipe(P, path(pts), w, col, { h: 0.62 });
}

// stern shaft cap where the propeller (sprite "helice") is attached
function hub(P, x, y, r, col = C.graphite) {
  const sh = new Shape().M(x + r * 1.6, y - r).L(x + r * 0.2, y - r * 0.9).Q(x - r * 0.6, y, x + r * 0.2, y + r * 0.9).L(x + r * 1.6, y + r).Z();
  P.plate(sh, col, { m: 'steel', h: 0.6, bev: r * 0.5, hi: 0.6, lo: 0.35 });
}

// a stripe band clipped to a hull (decal) with a hairline edge
function stripe(P, hull, sh, col, a = 1) {
  P.A.save(); P.A.clip(hull.p, hull.rule); decal(P, sh, col, a); P.A.restore();
}

// ---------------------------------------------------------------- Luciole: friendly starter, sunny yellow and white

def('sub_luciole', 40, 26, (P) => {
  const Y = C.yellow, Wt = C.white, cyan = GLOW.cyan;
  const dc = [6.6, -1.2], dr = 8.2;
  // skids, under everything
  skid(P, [[-12.6, 11.3], [-4, 11.5], [8, 11.4], [12.4, 10.6], [13.6, 9.2]], [[-8.6, 7.6, 11.3], [4.6, 7.6, 11.3]], 1.05, C.steelL);
  // far thruster (behind)
  P.save(); P.translate(-0.9, -1.5); duct(P, -6.8, 1.4, 8.0, 2.05, shade(C.white, 0.62), { paint: true, band: false }); P.restore();
  // battery / ballast pod
  const pod = rrect(-12.2, 3.4, 19.4, 5.0, 2.4);
  paint(P, pod, C.ceramic, { h: 0.55, bev: 1.6, gloss: 0.18 });
  P.seam(line([[-5, 3.6], [-5, 8.2]]), { w: 0.2, a: 0.3, clip: pod });
  P.vent(-10.6, 5.0, 3.2, 1.8, 4, { dir: 'v' });
  // stern fins
  const fin1 = poly([[-11.8, -7.0, 0.4], [-15.2, -11.2, 0.5], [-17.4, -11.0, 0.5], [-16.6, -5.4, 0.4]]);
  paint(P, fin1, Y, { h: 0.5, bev: 0.8 });
  P.plate(poly([[-15.4, -11.2, 0.4], [-17.4, -11.0, 0.4], [-17.2, -9.6, 0.3], [-15.0, -10.0, 0.3]]), C.graphite, { m: 'gun', h: 0.55, bev: 0.3 });
  const fin2 = poly([[-12.6, 3.6, 0.4], [-15.6, 7.6, 0.5], [-17.2, 7.4, 0.5], [-16.4, 2.4, 0.4]]);
  paint(P, fin2, shade(Y, 0.9), { h: 0.48, bev: 0.8 });
  // hull fairing
  const hull = new Shape().M(5.2, -9.6);
  curveTo(hull, [[5.2, -9.6], [0, -10.4], [-6, -9.8], [-11.2, -7.6], [-15.4, -4.6], [-17.2, -1.4], [-17.0, 1.2], [-15.0, 3.8], [-10.6, 5.6], [-3.6, 6.9], [5.2, 7.5]]);
  hull.Q(6.1, -1.1, 5.2, -9.6).Z();
  paint(P, hull, Y, { h: 0.66, bev: 3.4, gloss: 0.3, gs: 0.6 });
  P.tex(hull, 'blotch', [255, 255, 255], { s: 22, lo: 0.6, hi: 0.95, a: 0.08 });
  // white upper band and a graphite rubbing strake
  stripe(P, hull, new Shape().M(6, -6.2).C(-2, -8.2, -10, -7.4, -18, -3.0).L(-18, -1.6).C(-10, -5.8, -2, -6.6, 6, -4.8).Z(), Wt, 0.95);
  stripe(P, hull, new Shape().M(6, -4.4).C(-2, -6.2, -10, -5.4, -18, -1.2).L(-18, -0.7).C(-10, -4.8, -2, -5.6, 6, -3.9).Z(), [40, 44, 50], 0.6);
  stripe(P, hull, new Shape().M(6, 5.6).C(-2, 5.6, -10, 4.6, -18, 1.8).L(-18, 4.8).L(6, 8).Z(), C.graphite, 0.9);
  for (const sx of [-2.6, -10.2]) P.seam(new Shape().M(sx, -10.4).Q(sx - 1.0, -2, sx, 6.6), { w: 0.2, a: 0.35, clip: hull });
  P.seam(new Shape().M(5.0, -9.4).Q(5.9, -1.1, 5.0, 7.4), { w: 0.3, a: 0.5, clip: hull });
  // hatch, mast and status lights
  const hatch = rrect(-5.2, -11.6, 6.4, 1.9, 0.9);
  paint(P, hatch, Wt, { h: 0.78, bev: 0.7, gloss: 0.2 });
  P.rivets([[-4.4, -10.7], [0.4, -10.7]], 0.22);
  pipe(P, line([[-9.6, -8.4], [-10.2, -12.0]]), 0.5, C.steelL, { h: 0.7 });
  pipe(P, line([[-10.2, -12.0], [-11.2, -12.6]]), 0.22, C.steel, { h: 0.7 });
  led(P, -10.2, -12.0, 0.42, GLOW.green);
  led(P, -15.8, -10.6, 0.3, GLOW.red);
  // near side thruster
  duct(P, -6.8, 1.6, 8.0, 2.15, C.white, { paint: true, bandC: Y });
  // stern cap (propeller "helice" goes behind it)
  hub(P, -18.2, -0.2, 1.1);
  // the dome
  dome(P, circ(dc[0], dc[1], dr), {
    inside: (Q) => {
      pilot(Q, 6.0, -3.4, 1.55, { glow: cyan });
      consoleDesk(Q, [[8.6, 3.0], [12.8, 1.6], [14.6, 4.4], [9.6, 6.4]], [[10.2, 2.6, 1.6, 0.9], [12.2, 2.4, 1.1, 0.7, GLOW.amber], [10.8, 4.2, 2.2, 0.7]], cyan);
    },
  });
  // flange where the dome is bolted on, and its ring of LEDs
  const fl = new Shape().M(4.2, -9.4).Q(5.3, -1.2, 4.2, 7.2).L(5.6, 7.1).Q(6.6, -1.2, 5.6, -9.3).Z();
  P.plate(fl, C.ceramic, { m: 'steel', h: 0.8, bev: 0.5, hi: 0.6, lo: 0.4 });
  for (let i = 0; i < 7; i++) { const t = (i + 0.5) / 7; const yy = lerp(-8.2, 6.0, t); P.rivets([[4.9 + 0.45 * Math.sin(t * Math.PI), yy]], 0.2); }
  // floodlights on brackets above and below the dome
  pipe(P, path([[2.6, -9.4], [6.4, -10.8], [9.6, -10.9]]), 0.7, C.steel, { h: 0.66 });
  floodlight(P, 11.6, -10.9, 4.8, 2.1);
  pipe(P, path([[3.6, 6.8], [7.4, 8.4], [10.4, 8.6]]), 0.7, C.steel, { h: 0.66 });
  floodlight(P, 12.2, 8.6, 4.2, 1.8);
});

// ---------------------------------------------------------------- the propeller, seen edge-on (squashed by the game to turn)

def('helice', 5, 12, (P) => {
  const { A } = P;
  const br = [200, 152, 80];
  // a bronze blade seen edge-on: the twist shows its lit face on one side of an S-curve, its back on the other
  const blade = (s) => {
    const sh = new Shape().M(-0.35, s * 1.0).C(-1.5, s * 2.2, -1.9, s * 4.2, -0.6, s * 5.75).C(-0.2, s * 6.0, 0.6, s * 5.95, 0.95, s * 5.5).C(2.0, s * 4.0, 1.6, s * 2.0, 0.45, s * 1.0).Z();
    P.plate(sh, br, { m: 'gold', h: 0.62, bev: 0.7, hi: 0.55, lo: 0.3, ao: 0 });
    const back = new Shape().M(-0.35, s * 1.0).C(-1.5, s * 2.2, -1.9, s * 4.2, -0.6, s * 5.75).C(-0.6, s * 4.4, 0.6, s * 2.6, -0.35, s * 1.0).Z();
    A.save(); A.clip(sh.p); A.fillStyle = 'rgba(40,22,6,0.42)'; A.fill(back.p); A.restore();
    crease(P, new Shape().M(-0.35, s * 1.05).C(0.6, s * 2.6, -0.6, s * 4.4, -0.6, s * 5.7), 0.55, 0.16);
    P.tex(sh, 'grain', [90, 60, 20], { s: 5, lo: 0.6, hi: 0.95, a: 0.25 });
  };
  blade(-1); blade(1);
  const hb = new Shape().M(2.3, -1.3).L(-0.4, -1.2).Q(-2.4, 0, -0.4, 1.2).L(2.3, 1.3).Z();
  P.plate(hb, [176, 132, 70], { m: 'gold', h: 0.78, bev: 0.7, hi: 0.6 });
  P.plate(rrect(1.2, -1.5, 1.2, 3.0, 0.4), C.graphite, { m: 'steel', h: 0.8, bev: 0.3 });
});

// ---------------------------------------------------------------- Marlin: fast scout, red-orange, sleek, swept fins

def('sub_marlin', 50, 18, (P) => {
  const Rd = [226, 72, 36], Wt = C.white, G = C.graphite, cyan = GLOW.cyan;
  // swept hydroplane (far side) peeking above, and the ventral fin
  const wingF = poly([[-1, -1.6, 0.5], [-10.4, -6.6, 0.4], [-12.8, -6.4, 0.4], [-8, -1.2, 0.5]]);
  P.plate(wingF, shade(Rd, 0.55), { m: 'gun', h: 0.4, bev: 0.6, ao: 0 });
  const vfin = poly([[-12.2, 2.8, 0.4], [-18.6, 7.6, 0.4], [-21.0, 7.5, 0.4], [-18.6, 2.2, 0.4]]);
  P.plate(vfin, G, { m: 'gun', h: 0.48, bev: 0.6, ao: 0 });
  // tail fin, swept
  const tfin = poly([[-11.8, -3.0, 0.5], [-19.2, -8.4, 0.5], [-22.0, -8.6, 0.6], [-20.6, -2.4, 0.4]]);
  paint(P, tfin, Rd, { h: 0.5, bev: 0.9 });
  P.plate(poly([[-19.0, -8.4, 0.4], [-22.0, -8.6, 0.5], [-21.6, -7.2, 0.3], [-18.8, -7.3, 0.3]]), Wt, { h: 0.55, bev: 0.3 });
  led(P, -21.0, -7.8, 0.32, GLOW.red);
  // fuselage
  const hull = new Shape().M(24.4, 0.6);
  curveTo(hull, [[24.4, 0.6], [22.6, -2.6], [16, -4.6], [6, -5.2], [-6, -4.2], [-15, -3.0], [-21.4, -1.8], [-22.6, 0], [-21.4, 1.8], [-15, 2.8], [-6, 4.0], [6, 4.6], [16, 4.2], [22.4, 2.8], [24.4, 0.6]]);
  hull.Z();
  paint(P, hull, Rd, { h: 0.66, bev: 3.0, gloss: 0.34, gs: 0.6, ga: 0.42 });
  // white belly with a crisp graphite division line, swept forward like a fish
  stripe(P, hull, new Shape().M(26, 0.8).C(14, 0.4, 0, 1.4, -24, 0.2).L(-24, 6).L(26, 6).Z(), Wt, 0.96);
  stripe(P, hull, new Shape().M(26, 0.6).C(14, 0.2, 0, 1.2, -24, 0.0).L(-24, 0.55).C(0, 1.75, 14, 0.75, 26, 1.1).Z(), G, 0.95);
  stripe(P, hull, new Shape().M(26, -0.6).C(18, -1.6, 8, -2.0, 0, -1.2).L(0, -0.6).C(8, -1.3, 18, -0.9, 26, 0.0).Z(), Wt, 0.85);
  // graphite nose cap
  const nose = new Shape().M(24.4, 0.6);
  curveTo(nose, [[24.4, 0.6], [23.2, -1.9], [20.8, -3.3]]);
  nose.Q(21.8, 0.6, 20.6, 3.4);
  curveTo(nose, [[20.6, 3.4], [23.2, 2.3], [24.4, 0.6]]);
  nose.Z();
  P.plate(nose, G, { m: 'gun', h: 0.72, bev: 1.2, gloss: 0.25, hi: 0.55 });
  for (const sx of [12.0, -2.0, -12.0]) P.seam(new Shape().M(sx, -5.4).Q(sx - 0.8, 0, sx, 5.0), { w: 0.18, a: 0.32, clip: hull });
  P.vent(-14.8, -1.4, 3.6, 1.4, 5, { dir: 'v', glow: shade(cyan, 0.5) });
  // canopy: an elongated bubble with the pilot reclined inside
  const can = new Shape().M(1.6, -4.6).C(4.0, -8.4, 13.6, -8.6, 18.4, -4.0).Q(10, -3.6, 1.6, -4.6).Z();
  dome(P, can, {
    cx: 10, cy: -5.4, rimA0: 200, rimA1: 245, bev: 1.6, h: 0.9,
    inside: (Q) => {
      pilot(Q, 10.4, -5.8, 0.95, { glow: cyan });
      consoleDesk(Q, [[13.2, -4.6], [17.6, -4.4], [16.4, -3.4], [12.6, -3.6]], [[14.2, -4.5, 1.6, 0.5]], cyan);
    },
  });
  P.seam(new Shape().M(1.6, -4.6).Q(10, -3.6, 18.4, -4.0), { w: 0.28, a: 0.55 });
  // near hydroplane, swept back and down
  const wing = poly([[8.4, 1.8, 0.6], [-1.6, 8.2, 0.5], [-4.4, 8.4, 0.5], [-3.0, 6.6, 0.3], [0.4, 2.0, 0.5]]);
  paint(P, wing, Rd, { h: 0.72, bev: 0.9, gloss: 0.25 });
  P.plate(poly([[-1.6, 8.2, 0.4], [-4.4, 8.4, 0.4], [-3.2, 6.8, 0.3], [-0.8, 7.0, 0.3]]), Wt, { h: 0.74, bev: 0.3 });
  P.eline(line([[6.6, 2.6], [-1.2, 7.4]]), shade(cyan, 0.8), 0.22, { core: 0.5, h: 0.74 });
  // chin floodlight and stern cap
  floodlight(P, 20.2, 3.6, 3.6, 1.3, { c: G });
  led(P, 2.6, 3.2, 0.26, GLOW.green);
  hub(P, -23.2, 0, 0.95);
});

// ---------------------------------------------------------------- Foreuse: heavy miner, hazard orange and graphite, drill at the nose

function drill(P, x0, x1, cy, r) {
  const { A, E, R } = P;
  // cone
  const cone = new Shape().M(x0, cy - r).L(x1 - 0.6, cy - 0.35).Q(x1, cy, x1 - 0.6, cy + 0.35).L(x0, cy + r).Z();
  P.plate(cone, C.steel, { m: 'steel', h: 0.72, bev: r * 0.6, edge: 0.35, hi: 0.6, lo: 0.4 });
  // cylinder shading across the cone (it is round)
  A.save(); A.clip(cone.p);
  const g = A.createLinearGradient(0, cy - r, 0, cy + r);
  g.addColorStop(0, 'rgba(0,0,0,0.25)'); g.addColorStop(0.22, 'rgba(255,255,255,0.32)'); g.addColorStop(0.45, 'rgba(255,255,255,0)'); g.addColorStop(0.8, 'rgba(0,0,0,0.3)'); g.addColorStop(1, 'rgba(0,0,0,0.5)');
  A.fillStyle = g; A.fill(cone.p);
  A.restore();
  P.tex(cone, 'grain', [40, 40, 44], { s: 10, lo: 0.55, hi: 0.85, a: 0.35 });
  // double-start helical flutes: a dark groove and a lit ridge on each visible turn
  const turns = 4.2, len = x1 - x0;
  const fl = new Shape();
  for (let f = 0; f < 2; f++) {
    let first = true;
    for (let i = 0; i <= 160; i++) {
      const t = i / 160, x = x0 + t * len, rr = r * (1 - t) * 0.97;
      const ph = t * turns * TAU + f * Math.PI;
      if (Math.sin(ph) < -0.05) { first = true; continue; }
      const y = cy - Math.cos(ph) * rr;
      if (first) { fl.M(x, y); first = false; } else fl.L(x, y);
    }
  }
  A.save(); A.clip(cone.p); A.lineCap = 'round'; A.lineJoin = 'round';
  A.strokeStyle = 'rgba(8,10,14,0.7)'; A.lineWidth = r * 0.2; A.stroke(fl.p);
  A.save(); A.translate(0.25, -0.3); A.strokeStyle = 'rgba(255,255,255,0.5)'; A.lineWidth = r * 0.06; A.stroke(fl.p); A.restore();
  A.save(); A.translate(-0.3, 0.35); A.strokeStyle = 'rgba(0,0,0,0.3)'; A.lineWidth = r * 0.08; A.stroke(fl.p); A.restore();
  A.restore();
  R.save(); R.clip(cone.p); R.strokeStyle = gray(0.45); R.lineWidth = r * 0.2; R.lineCap = 'round'; R.stroke(fl.p); R.restore();
  // hardened tip
  const tip = new Shape().M(x1 - 2.6, cy - 0.9).L(x1 - 0.5, cy - 0.25).Q(x1, cy, x1 - 0.5, cy + 0.25).L(x1 - 2.6, cy + 0.9).Z();
  P.plate(tip, [60, 62, 68], { m: 'steel', h: 0.85, bev: 0.3, ao: 0, hi: 0.7 });
}

def('sub_foreuse', 54, 28, (P) => {
  const O = [232, 112, 22], G = C.graphite, GK = C.gunK, amber = GLOW.amber;
  // skids / track frame
  skid(P, [[-19, 12.4], [-6, 12.6], [8, 12.5], [12.6, 11.4]], [[-14.6, 9.2, 12.4], [-2, 9.2, 12.6], [8.4, 9.2, 12.5]], 1.3, C.steelD);
  // far thruster pod
  P.save(); P.translate(-0.8, -1.6); duct(P, -15.2, 2.4, 9.0, 2.5, shade(G, 0.7), { band: false }); P.restore();
  // lower armoured belly (graphite)
  const belly = new Shape().M(11.4, 9.6).L(-17.0, 9.6).C(-20.6, 9.6, -22.2, 6.8, -22.4, 3.0).L(10.6, 2.0).Z();
  P.plate(belly, G, { m: 'gun', h: 0.56, bev: 1.6, hi: 0.4, lo: 0.4 });
  P.tex(belly, 'grain', [20, 20, 22], { s: 12, lo: 0.55, hi: 0.8, a: 0.4 });
  P.vent(-12, 4.6, 7, 3.2, 6, { dir: 'v', glow: shade(amber, 0.4) });
  P.vent(-1.6, 4.6, 7, 3.2, 6, { dir: 'v' });
  // hull, armoured and boxy with rounded corners
  const hull = poly([[12.2, -10.6, 2.6], [-6, -11.8, 3], [-18.6, -9.4, 3], [-24.0, -3.6, 2.4], [-23.4, 3.6, 2], [11.4, 3.6, 1.6]]);
  paint(P, hull, O, { h: 0.66, bev: 3.0, gloss: 0.18, gs: 0.6, m: 'matte' });
  P.tex(hull, 'blotch', [120, 60, 20], { s: 18, lo: 0.62, hi: 0.95, a: 0.25 });
  P.tex(hull, 'grain', [60, 40, 30], { s: 9, lo: 0.78, hi: 0.98, a: 0.18 });
  // armour plates with bolts, a hazard bumper, scuffs
  const plates = [
    poly([[-4.6, -10.6, 1], [-17.4, -8.6, 1.4], [-21.8, -3.4, 1], [-5.0, -3.4, 0.6]]),
    poly([[-3.6, -10.8, 0.6], [5.0, -10.4, 0.8], [5.4, -3.6, 0.6], [-3.8, -3.4, 0.6]]),
    poly([[-21.8, -2.2, 0.8], [-22.0, 2.6, 0.8], [-5.0, 2.6, 0.6], [-5.0, -2.2, 0.6]]),
  ];
  for (const pl of plates) {
    P.plate(pl, shade(O, 0.95), { m: 'matte', h: 0.74, bev: 0.8, ao: 0.4, hi: 0.5, lo: 0.4, rw: 0.35 });
    P.tex(pl, 'grain', [70, 40, 20], { s: 8, lo: 0.8, hi: 0.98, a: 0.22 }); P.tex(pl, 'blotch', [255, 230, 200], { s: 10, lo: 0.8, hi: 1.0, a: 0.15 });
    const b = pl.b; P.rivets([[b[0] + 1, b[1] + 1.1], [b[2] - 1, b[1] + 1.1], [b[0] + 1, b[3] - 0.9], [b[2] - 1, b[3] - 0.9]], 0.28, C.steelL);
  }
  P.hazard(poly([[-24.0, -3.2, 0.8], [-24.6, 0.4, 0.6], [-23.4, 3.6, 0.8], [-21.6, 3.4, 0.4], [-22.0, -3.0, 0.4]]), { c: O, c2: GK, sw: 0.8 });
  P.hazard(rrect(-3.4, 0.6, 8.0, 1.8, 0.4), { c: O, c2: GK, sw: 0.75, h: 0.75 });
  // hydraulic rams driving the drill
  pipe(P, line([[0, -7], [10.4, -6.0]]), 1.1, C.gun, { h: 0.78, cap: 'butt' });
  pipe(P, line([[6, -6.4], [11.6, -5.8]]), 0.6, C.steelL, { h: 0.82 });
  // armoured cockpit with a thick viewport
  const ck = poly([[3.2, -11.6, 2], [11.6, -11.0, 2.4], [13.2, -4.6, 1.6], [3.0, -4.2, 1.2]]);
  P.plate(ck, G, { m: 'gun', h: 0.76, bev: 1.4, gloss: 0.15, hi: 0.5 });
  const vp = new Shape().M(6.0, -10.2).C(9.2, -10.6, 11.8, -9.4, 12.2, -6.2).L(6.4, -5.6).Z();
  dome(P, vp, {
    cx: 8.8, cy: -7.8, rimA0: 200, rimA1: 260, bev: 1.2, h: 0.86, tint: [30, 46, 50],
    inside: (Q) => { pilot(Q, 8.6, -8.0, 0.9, { glow: amber, suit: [60, 56, 50] }); consoleDesk(Q, [[10.2, -6.6], [12.4, -6.8], [12.2, -5.6], [10.0, -5.6]], [[10.6, -6.6, 1.2, 0.5, amber]]); },
  });
  P.plate(new Shape('evenodd').add(rrect(5.4, -10.9, 7.6, 5.8, 1.6)).add(vp), C.gunL, { m: 'gun', h: 0.8, bev: 0.4, ao: 0.3, hi: 0.5 });
  P.rivets([[5.8, -10.2], [12.4, -9.6], [6.0, -5.6], [12.6, -5.8]], 0.25, C.steelL);
  // drill collar (motor) and the drill
  const col = rrect(10.2, -8.6, 4.4, 17.0, 1.4);
  P.plate(col, C.gun, { m: 'gun', h: 0.7, bev: 1.2, hi: 0.5, lo: 0.4 });
  for (const y of [-6.4, -2.8, 0.8, 4.4]) P.seam(line([[10.4, y], [14.4, y]]), { w: 0.25, a: 0.5, clip: col });
  P.vent(10.9, -1.8, 2.8, 4.4, 4, { glow: shade(amber, 0.55) });
  drill(P, 14.2, 26.8, 0.2, 7.4);
  P.plate(rrect(13.6, -7.8, 1.6, 16.0, 0.6), C.steelL, { m: 'steel', h: 0.82, bev: 0.5, ao: 0.4 });
  // near thruster pod
  duct(P, -15.2, 2.4, 9.0, 2.6, G, {});
  // floodlights
  floodlight(P, 12.4, -12.0, 5.0, 2.2, { c: GK });
  floodlight(P, 12.0, 10.4, 4.4, 2.0, { c: GK });
  led(P, -20.0, -7.2, 0.35, GLOW.amber);
  led(P, -6.8, -11.0, 0.32, GLOW.green);
  hub(P, -24.8, -0.6, 1.3);
});

// ---------------------------------------------------------------- Sonde: research, white and teal, sonar dish, sample arm

def('sub_sonde', 48, 28, (P) => {
  const Wt = C.white, T = C.teal, G = C.graphite, cyan = GLOW.cyan, teal = GLOW.teal;
  const dc = [10.2, -0.6], dr = 8.0;
  skid(P, [[-16, 12.0], [0, 12.2], [12, 12.0], [16.4, 10.8]], [[-11, 8.0, 12.0], [5, 8.0, 12.2]], 1.0, C.steelL);
  // sample basket under the hull
  const bk = rrect(-8.4, 7.4, 10.6, 3.8, 0.6);
  P.plate(bk, C.steelD, { m: 'steel', h: 0.5, bev: 0.5, hi: 0.4 });
  P.recess(rrect(-7.8, 7.9, 9.4, 2.8, 0.4), C.ink, { h: 0.35 });
  for (let i = 0; i < 6; i++) {
    const x = -7.0 + i * 1.6;
    const tb = rrect(x, 7.0 + (i % 2) * 0.4, 0.9, 3.6, 0.4);
    P.plate(tb, i % 3 === 1 ? [120, 200, 190] : [210, 220, 222], { m: 'glass', h: 0.6, bev: 0.3, ao: 0.4 });
    P.plate(rrect(x - 0.1, 6.8 + (i % 2) * 0.4, 1.1, 0.7, 0.2), T, { m: 'gun', h: 0.65, bev: 0.2 });
  }
  for (let i = 0; i <= 5; i++) P.seam(line([[-8.2 + i * 2.1, 7.6], [-8.2 + i * 2.1, 11.0]]), { w: 0.18, a: 0.5 });
  // far thruster
  P.save(); P.translate(-0.8, -1.5); duct(P, -10.0, 1.2, 8.0, 2.1, shade(Wt, 0.62), { paint: true, band: false, glow: teal }); P.restore();
  // sonar mast and dish (on top)
  pipe(P, line([[-4.2, -6.4], [-4.6, -11.0]]), 0.9, C.steelL, { h: 0.7 });
  pipe(P, line([[-4.6, -11.0], [-2.8, -12.0]]), 0.55, C.steel, { h: 0.72 });
  const dish = new Shape().M(-8.6, -12.4).Q(-4.4, -9.0, 1.6, -11.8).L(2.2, -12.6).Q(-4.6, -10.4, -9.0, -13.2).Z();
  P.plate(dish, Wt, { h: 0.78, bev: 0.5, hi: 0.6, lo: 0.35 });
  const face = new Shape().M(-9.0, -13.2).Q(-4.6, -10.4, 2.2, -12.6).Q(-3.4, -14.6, -9.0, -13.2).Z();
  P.plate(face, [200, 214, 218], { m: 'ceramic', h: 0.74, bev: 0.6, hi: 0.4 });
  A_ring(P, face);
  pipe(P, line([[-3.2, -11.6], [-3.4, -13.4]]), 0.3, C.steelD, { h: 0.8 });
  P.lamp(-3.4, -13.5, 0.36, teal, { socket: false });
  // hull
  const hull = new Shape().M(8.6, -7.6);
  curveTo(hull, [[8.6, -7.6], [2, -8.0], [-6, -7.4], [-14, -5.6], [-19.8, -2.6], [-21.0, 0], [-19.8, 2.6], [-14, 5.4], [-4, 7.4], [8.6, 7.4]]);
  hull.Q(9.4, -0.1, 8.6, -7.6).Z();
  paint(P, hull, Wt, { h: 0.66, bev: 3.2, gloss: 0.3, gs: 0.6 });
  stripe(P, hull, new Shape().M(10, -2.4).C(0, -3.0, -10, -2.6, -22, -0.8).L(-22, 0.8).C(-10, -0.8, 0, -1.4, 10, -1.0).Z(), T, 0.95);
  stripe(P, hull, new Shape().M(10, -0.4).C(0, -1.0, -10, -0.4, -22, 1.4).L(-22, 1.9).C(-10, 0.2, 0, -0.5, 10, 0.1).Z(), C.tealD, 0.9);
  stripe(P, hull, new Shape().M(10, 5.6).C(0, 6.0, -10, 5.0, -22, 2.4).L(-22, 8).L(10, 8).Z(), [200, 206, 210], 0.8);
  for (const sx of [1.6, -7.8, -15.0]) P.seam(new Shape().M(sx, -8.2).Q(sx - 0.8, 0, sx, 7.8), { w: 0.18, a: 0.3, clip: hull });
  P.seam(new Shape().M(8.4, -7.4).Q(9.2, -0.1, 8.4, 7.2), { w: 0.28, a: 0.45, clip: hull });
  // instruments: CTD probe, beacon
  pipe(P, line([[-12.4, -5.0], [-14.6, -8.6]]), 0.35, C.steelD, { h: 0.7 });
  led(P, -14.6, -8.8, 0.32, GLOW.red);
  P.plate(rrect(-2.2, -9.0, 5.0, 1.8, 0.8), [210, 216, 220], { h: 0.76, bev: 0.5, gloss: 0.2 });
  led(P, 1.6, -8.1, 0.28, teal);
  led(P, -0.2, -8.1, 0.28, GLOW.green);
  // near thruster
  duct(P, -10.0, 1.6, 8.0, 2.2, Wt, { paint: true, glow: teal });
  hub(P, -21.6, -0.2, 1.05);
  // dome
  dome(P, circ(dc[0], dc[1], dr), {
    inside: (Q) => {
      pilot(Q, 9.4, -2.8, 1.5, { glow: teal, suit: [60, 74, 80] });
      consoleDesk(Q, [[12.0, 3.0], [16.4, 1.4], [18.0, 4.0], [13.0, 6.0]], [[13.4, 2.4, 1.8, 0.9, teal], [15.6, 2.2, 1.0, 0.8, GLOW.blue], [13.8, 4.0, 2.4, 0.7, teal]], teal);
    },
  });
  const fl = new Shape().M(7.8, -7.6).Q(8.9, -0.6, 7.8, 6.4).L(9.3, 6.4).Q(10.4, -0.6, 9.3, -7.6).Z();
  P.plate(fl, C.ceramic, { m: 'steel', h: 0.8, bev: 0.5, hi: 0.6, lo: 0.4 });
  P.eline(new Shape().M(8.55, -6.8).Q(9.6, -0.6, 8.55, 5.6), teal, 0.24, { core: 0.6, h: 0.82 });
  // manipulator arm folded under the dome, gripping a sample tube
  piston(P, 7.8, 7.0, 13.4, 10.0, 1.0);
  pipe(P, line([[13.4, 10.0], [18.4, 9.4]]), 0.9, Wt, { h: 0.76 });
  P.plate(circ(13.4, 10.0, 0.9), G, { m: 'gun', h: 0.82, bev: 0.4 });
  const claw1 = new Shape().M(18.4, 9.0).Q(20.2, 8.0, 21.0, 9.2).L(20.4, 9.4).Q(19.8, 8.8, 18.6, 9.6).Z();
  const claw2 = new Shape().M(18.4, 9.8).Q(20.2, 11.0, 21.0, 9.8).L(20.4, 9.6).Q(19.8, 10.2, 18.6, 9.4).Z();
  P.plate(claw1, C.steelD, { m: 'steel', h: 0.8, bev: 0.2 }); P.plate(claw2, C.steelD, { m: 'steel', h: 0.8, bev: 0.2 });
  P.plate(circ(18.4, 9.4, 0.7), C.gun, { m: 'gun', h: 0.84, bev: 0.3 });
  // floodlights on the flange arms
  pipe(P, path([[5.4, -7.6], [9.4, -9.6], [13.4, -9.8]]), 0.7, C.steel, { h: 0.66 });
  floodlight(P, 15.4, -9.8, 4.6, 2.0, { c: G });
  pipe(P, path([[6.4, 6.6], [10.6, 7.4], [12.8, 7.2]]), 0.6, C.steel, { h: 0.66 });
  floodlight(P, 14.6, 7.2, 3.6, 1.5, { c: G });
});

// a crisp concentric ring on a sonar dish
function A_ring(P, face) {
  const A = P.A; A.save(); A.clip(face.p); A.strokeStyle = 'rgba(0,0,0,0.25)'; A.lineWidth = 0.18;
  A.beginPath(); A.ellipse(-3.4, -12.5, 3.6, 0.9, -0.06, 0, TAU); A.stroke();
  A.beginPath(); A.ellipse(-3.4, -12.4, 1.8, 0.45, -0.06, 0, TAU); A.stroke(); A.restore();
}

// hydraulic piston from (x0, y0) (sleeve) to (x1, y1) (rod end)
function piston(P, x0, y0, x1, y1, w) {
  const mx = lerp(x0, x1, 0.55), my = lerp(y0, y1, 0.55);
  pipe(P, line([[x0, y0], [mx, my]]), w, C.gun, { cap: 'butt', h: 0.7 });
  pipe(P, line([[mx, my], [x1, y1]]), w * 0.55, C.steelL, { h: 0.75 });
  P.plate(circ(x0, y0, w * 0.62), C.gunL, { m: 'gun', h: 0.78, bev: w * 0.3 });
}

// ---------------------------------------------------------------- Abysse: the ultimate bathyscaphe, deep navy and brass

def('sub_abysse', 58, 34, (P) => {
  const Nv = [30, 48, 86], B = C.brass, BL = C.brassL, warm = GLOW.warm;
  const sc = [8.6, 6.2], sr = 9.8;
  // aft ballast silo under the float
  const silo = new Shape().M(-15.0, -4.4).L(-7.4, -4.4).L(-7.4, 4.6).Q(-9.4, 9.2, -11.2, 9.6).Q(-13.0, 9.2, -15.0, 4.6).Z();
  paint(P, silo, shade(Nv, 0.82), { h: 0.6, bev: 2.4, gloss: 0.22, m: 'steel' });
  P.tex(silo, 'blotch', [8, 12, 24], { s: 12, lo: 0.6, hi: 0.95, a: 0.35 });
  P.plate(rrect(-15.6, -2.6, 8.8, 1.1, 0.4), B, { m: 'gold', h: 0.72, bev: 0.3, ao: 0.35 });
  P.plate(rrect(-15.4, 3.0, 8.4, 0.9, 0.4), B, { m: 'gold', h: 0.72, bev: 0.3, ao: 0.35 });
  P.plate(rrect(-12.0, 9.0, 1.6, 1.6, 0.4), C.gunD, { m: 'gun', h: 0.65, bev: 0.3 });
  P.plate(rrect(-12.6, 10.2, 2.8, 0.7, 0.3), B, { m: 'gold', h: 0.68, bev: 0.2 });
  // the cradle that holds the sphere: brass-capped struts and a trunk
  pipe(P, line([[-3.0, -3.6], [1.6, 6.0]]), 1.3, C.gunD, { h: 0.6 });
  pipe(P, line([[20.6, -3.6], [16.4, 4.2]]), 1.3, C.gunD, { h: 0.6 });
  P.plate(rrect(4.4, -5.0, 8.4, 4.0, 1.0), C.gunD, { m: 'gun', h: 0.6, bev: 0.8 });
  // floodlight arms reaching forward from the sphere
  pipe(P, path([[15.2, 0.0], [19.6, -1.8], [22.4, -2.0]]), 1.0, B, { h: 0.7 });
  pipe(P, path([[15.8, 13.6], [19.8, 14.6], [22.0, 14.6]]), 0.9, B, { h: 0.7 });
  // the pressure sphere: forged steel, navy paint, brass equator and bolt circles
  const sph = circ(sc[0], sc[1], sr);
  paint(P, sph, [42, 60, 96], { m: 'steel', h: 0.8, bev: sr * 0.85, edge: 0.3, gloss: 0.36, gs: 0.45, ga: 0.3, hi: 0.5 });
  P.tex(sph, 'blotch', [10, 18, 34], { s: 14, lo: 0.6, hi: 0.95, a: 0.35 });
  airbrush(P, circ(sc[0] + 3.4, sc[1] + 3.8, sr * 0.72), [4, 8, 20], 0.5, sr * 0.55, { clip: sph });
  const eq = new Shape().M(sc[0] - sr, sc[1] - 0.7).Q(sc[0], sc[1] + 2.8, sc[0] + sr, sc[1] - 0.7).L(sc[0] + sr, sc[1] + 0.9).Q(sc[0], sc[1] + 4.4, sc[0] - sr, sc[1] + 0.9).Z();
  P.save(); P.clip(sph); P.plate(eq, B, { m: 'gold', h: 0.86, bev: 0.4, ao: 0.45, hi: 0.7 }); P.restore();
  for (let i = 0; i < 12; i++) { const t = (i + 0.5) / 12, x = lerp(sc[0] - sr * 0.93, sc[0] + sr * 0.93, t); const y = sc[1] + 1.05 + 1.75 * (1 - Math.pow(2 * t - 1, 2)); P.rivets([[x, y]], 0.24, BL); }
  // meridian seam and the upper hatch ring
  P.seam(new Shape().M(sc[0] - 1.2, sc[1] - sr).Q(sc[0] - 4.6, sc[1], sc[0] - 1.2, sc[1] + sr), { w: 0.24, a: 0.4, clip: sph });
  P.plate(ring(sc[0] - 0.6, sc[1] - 7.0, 1.6, 2.4), B, { m: 'gold', h: 0.88, bev: 0.3, ao: 0.4 });
  boltRing(P, sc[0] - 0.6, sc[1] - 7.0, 2.0, 9, 0.17, 0, BL);
  // small side viewport
  P.plate(circ(sc[0] - 4.4, sc[1] - 2.4, 1.6), B, { m: 'gold', h: 0.86, bev: 0.35, ao: 0.45 });
  P.recess(circ(sc[0] - 4.4, sc[1] - 2.4, 1.05), [20, 24, 30], { h: 0.6 });
  P.glow(circ(sc[0] - 4.4, sc[1] - 2.4, 0.72), warm, { core: 0.4, h: 0.6, aw: 0.5 });
  // the great forward viewport: a thick cone window, warm cabin light, the pilot at the glass
  const vx = sc[0] + 6.6, vy = sc[1] + 1.4;
  P.plate(oval(vx, vy, 3.0, 4.6, 0.18), B, { m: 'gold', h: 0.9, bev: 1.0, ao: 0.55, hi: 0.7, lo: 0.4 });
  boltRing(P, vx, vy, 2.55, 12, 0.2, 0, BL);
  P.recess(oval(vx + 0.3, vy, 2.1, 3.6, 0.18), [40, 30, 20], { h: 0.7 });
  const win = oval(vx + 0.6, vy, 1.55, 3.05, 0.18);
  dome(P, win, {
    tint: [70, 50, 30], a0: 0.88, a1: 0.92, bev: 0.9, h: 0.92, rimA0: 200, rimA1: 250,
    inside: (Q) => {
      const g = Q.E.createRadialGradient(vx + 0.4, vy, 0, vx + 0.4, vy, 3.2);
      g.addColorStop(0, css(mix(warm, WHITE, 0.35))); g.addColorStop(0.6, css(shade(warm, 0.75))); g.addColorStop(1, css(shade(warm, 0.25)));
      Q.E.fillStyle = g; Q.E.fill(win.p);
      Q.A.fillStyle = 'rgba(255,214,160,0.75)'; Q.A.fill(win.p);
      pilot(Q, vx + 0.1, vy - 0.7, 0.8, { glow: warm, suit: [50, 44, 40] });
    },
  });
  // the float: a long cigar of navy steel with brass strakes, rivet seams and a deck rail
  const fl = new Shape().M(26.6, -9.4);
  curveTo(fl, [[26.6, -9.4], [24.8, -13.8], [16, -15.6], [0, -16.0], [-14, -15.6], [-23.6, -13.6], [-27.4, -10.6], [-27.8, -8.4], [-25.8, -5.6], [-16, -4.0], [0, -3.4], [16, -3.8], [24.6, -5.4], [26.6, -9.4]]);
  fl.Z();
  paint(P, fl, Nv, { h: 0.66, bev: 3.8, gloss: 0.34, gs: 0.6, ga: 0.38, m: 'ceramic' });
  P.tex(fl, 'blotch', [6, 12, 26], { s: 24, lo: 0.55, hi: 0.9, a: 0.4 });
  P.tex(fl, 'streak', [8, 14, 30], { s: 20, lo: 0.6, hi: 0.9, a: 0.25 });
  for (const [y0, y1] of [[-12.6, -12.2], [-6.9, -6.5]]) {
    const st = new Shape().M(27, y0).C(10, y0 - 1.2, -10, y0 - 1.2, -28, y0 + 0.6).L(-28, y1 + 0.6).C(-10, y1 - 1.2, 10, y1 - 1.2, 27, y1).Z();
    P.save(); P.clip(fl); P.plate(st, B, { m: 'gold', h: 0.74, bev: 0.25, ao: 0.4, hi: 0.7, lo: 0.3 }); P.restore();
  }
  for (const sx of [-17, -5, 7, 18]) {
    P.seam(new Shape().M(sx, -16.0).Q(sx - 0.6, -9.6, sx, -3.4), { w: 0.22, a: 0.45, clip: fl });
    for (let y = -14.8; y < -4.2; y += 1.3) P.rivets([[sx + 0.5, y]], 0.13, BL);
  }
  for (const x of [-13, -9, 1]) {
    P.plate(circ(x, -9.6, 0.95), B, { m: 'gold', h: 0.8, bev: 0.3, ao: 0.4 });
    P.recess(circ(x, -9.6, 0.62), [14, 18, 24], { h: 0.55 });
    P.glow(circ(x, -9.6, 0.42), shade(GLOW.cyan, 0.6), { core: 0.3, h: 0.55, aw: 0.3 });
  }
  // underside running lights
  for (const x of [-20, -2, 14]) P.lamp(x, -4.2, 0.3, GLOW.cyan, { socket: false });
  // conning tower, rail, rudder, propeller cap, bow ring with a sonar window
  const tw = poly([[-3.0, -15.6, 0.6], [-1.8, -18.2, 0.8], [6.2, -18.2, 0.8], [8.0, -15.6, 0.6]]);
  paint(P, tw, shade(Nv, 0.9), { h: 0.8, bev: 1.0, gloss: 0.25 });
  P.plate(rrect(-1.4, -18.4, 7.2, 0.7, 0.3), B, { m: 'gold', h: 0.86, bev: 0.2 });
  for (const [x, c] of [[0.8, GLOW.cyan], [2.6, GLOW.cyan], [4.4, GLOW.green]]) led(P, x, -16.8, 0.32, c);
  const rail = new Shape();
  for (let x = -22; x <= 21; x += 3.6) rail.M(x, -15.6 - 0.012 * Math.abs(x)).L(x, -16.9 - 0.012 * Math.abs(x));
  rail.M(-22, -17.15).Q(0, -16.85, 21, -17.15);
  P.A.save(); P.A.strokeStyle = css(B, 0.95); P.A.lineWidth = 0.26; P.A.lineCap = 'round'; P.A.stroke(rail.p); P.A.restore();
  P.R.save(); P.R.strokeStyle = gray(0.7); P.R.lineWidth = 0.3; P.R.stroke(rail.p); P.R.restore();
  const rud = poly([[-23.0, -13.8, 0.4], [-26.2, -17.0, 0.4], [-28.4, -16.8, 0.4], [-27.6, -11.6, 0.4]]);
  paint(P, rud, shade(Nv, 0.8), { h: 0.55, bev: 0.7 });
  P.plate(poly([[-25.8, -16.9, 0.3], [-28.4, -16.8, 0.3], [-28.2, -15.7, 0.2], [-25.4, -15.9, 0.2]]), B, { m: 'gold', h: 0.6, bev: 0.2 });
  hub(P, -28.4, -9.0, 1.2, B);
  const nr = new Shape().M(24.6, -13.8).Q(28.0, -9.4, 24.8, -5.0).L(23.6, -5.4).Q(26.4, -9.4, 23.4, -13.4).Z();
  P.plate(nr, B, { m: 'gold', h: 0.8, bev: 0.4, hi: 0.7 });
  P.recess(oval(25.6, -9.4, 0.7, 2.2), [10, 16, 24], { h: 0.6 });
  P.glow(oval(25.7, -9.4, 0.4, 1.7), shade(GLOW.cyan, 0.7), { core: 0.4, h: 0.6, aw: 0.35 });
  led(P, 22.4, -14.2, 0.34, GLOW.red);
  // floodlights on the sphere arms
  floodlight(P, 24.0, -2.0, 4.6, 2.4, { c: C.gunD });
  floodlight(P, 23.6, 14.6, 4.0, 2.0, { c: C.gunD });
});

// ---------------------------------------------------------------- drone_sonde: a tiny tethered scout ROV with a lamp

def('drone_sonde', 10, 8, (P) => {
  const O = [246, 126, 28], G = C.graphite;
  // open frame with a thruster and the battery can inside
  const fr = rrect(-4.5, -0.4, 8.2, 3.4, 0.7);
  P.plate(fr, C.gunD, { m: 'gun', h: 0.5, bev: 0.6 });
  P.recess(rrect(-3.8, 0.2, 6.8, 2.2, 0.5), C.ink, { h: 0.35 });
  P.plate(rrect(-1.0, 0.45, 3.6, 1.7, 0.6), C.steelD, { m: 'steel', h: 0.6, bev: 0.4 });
  cylShade(P, rrect(-1.0, 0.45, 3.6, 1.7, 0.6), 0.45, 2.15, 0.8);
  duct(P, -2.9, 1.3, 2.2, 0.85, G, { band: false });
  pipe(P, line([[-4.3, 3.3], [3.4, 3.3]]), 0.45, C.steel, { h: 0.55 });
  // syntactic foam float on top
  const fb = new Shape().M(3.9, -0.4).L(-4.5, -0.4).C(-4.7, -2.6, -3.6, -3.3, -1.8, -3.3).L(2.4, -3.3).C(3.7, -3.3, 4.3, -2.2, 3.9, -0.4).Z();
  paint(P, fb, O, { h: 0.7, bev: 1.2, gloss: 0.25, m: 'matte' });
  P.tex(fb, 'grain', [140, 60, 10], { s: 6, lo: 0.65, hi: 0.92, a: 0.25 });
  stripe(P, fb, rrect(-5, -1.5, 10, 0.45, 0), C.white, 0.9);
  vthruster(P, -0.6, -3.55, 3.0, 0.7, G);
  P.lamp(-3.6, -2.2, 0.24, GLOW.green, { socket: false });
  // camera dome and lamp at the nose
  const cam = new Shape().M(3.5, -0.1).C(5.0, -0.1, 5.0, 2.7, 3.5, 2.7).Z();
  dome(P, cam, { cx: 3.9, cy: 1.3, bev: 0.5, h: 0.85, tint: [20, 30, 40], a0: 0.8, a1: 0.85, inside: (Q) => { Q.recess(circ(4.0, 1.3, 0.55), C.ink, { h: 0.6 }); dot(Q, 4.1, 1.3, 0.5, GLOW.cyan, 0.85); } });
  floodlight(P, 3.1, -1.25, 2.4, 1.0, { c: G });
});
// ===== zone 0, the reef (0–150 m): natural, rich colours (face right)

// mouth: a dark gape line with a lit lip above it
function mouth(P, sh, o = {}) { P.seam(sh, { w: o.w ?? 0.2, a: o.a ?? 0.55, hi: o.hi ?? 0.25, d: 0.3, clip: o.clip }); }

// small reef fish, greyscale (tinted per school by the game), dark vertical bars
def('poisson_corail', 8, 5, (P) => {
  const fc = [205, 210, 214], ft = [160, 166, 172];
  fin(P, [-2.55, -0.45], [-2.55, 0.45], [[-3.2, -1.0], [-3.95, -1.85], [-3.55, -0.6], [-3.25, 0.0], [-3.55, 0.6], [-3.95, 1.85], [-3.2, 1.0]], { c: fc, c2: ft, a: 0.95, a2: 0.7, rays: 9, rw: 0.06, t: 0.7 });
  fin(P, [1.4, -1.6], [-2.3, -0.75], [[0.8, -2.15], [-0.6, -2.35], [-1.8, -2.0], [-2.6, -1.2]], { c: fc, c2: ft, a: 0.95, a2: 0.65, rays: 10, rw: 0.05 });
  fin(P, [-0.4, 1.45], [-2.3, 0.75], [[-1.0, 2.15], [-2.0, 2.05], [-2.6, 1.25]], { c: fc, c2: ft, a: 0.95, a2: 0.65, rays: 7, rw: 0.05 });
  const body = blob([[3.8, 0.05], [3.35, -0.85], [2.3, -1.6], [0.7, -1.95], [-0.9, -1.75], [-2.1, -1.1], [-2.75, -0.42], [-2.75, 0.42], [-2.1, 1.0], [-0.8, 1.55], [0.8, 1.72], [2.3, 1.32], [3.35, 0.65]]);
  fishBody(P, body, {
    back: [150, 156, 162], flank: [222, 226, 228], belly: [244, 244, 242], mid: 0.42,
    pattern: (Q) => {
      for (const [x, w] of [[2.15, 0.42], [0.95, 0.55], [-0.35, 0.55], [-1.55, 0.5]]) {
        const bar = new Shape().M(x + 0.25, -2.2).C(x - 0.1, -0.6, x + 0.15, 0.6, x - 0.1, 2.0).L(x - 0.1 - w, 2.0).C(x + 0.15 - w, 0.6, x - 0.1 - w, -0.6, x + 0.25 - w, -2.2).Z();
        decal(Q, bar, [52, 56, 62], 0.72);
      }
      Q.tex(null, 'blotch', [255, 255, 255], { s: 4, lo: 0.6, hi: 0.95, a: 0.18 });
    },
    scales: { s: 0.36, a: 0.25 }, sheen: 0.2, h: 0.7,
  });
  gill(P, new Shape().M(2.0, -1.15).Q(1.45, 0.0, 2.0, 1.1), { w: 0.12, a: 0.3 });
  mouth(P, new Shape().M(3.78, 0.1).Q(3.45, 0.32, 3.2, 0.28), { w: 0.1 });
  fin(P, [1.8, 0.15], [1.6, 0.6], [[1.0, 0.0], [0.2, 0.3], [0.5, 0.9]], { c: [235, 238, 240], c2: [200, 205, 210], a: 0.7, a2: 0.35, rays: 5, rw: 0.04, h: 0.78 });
  fin(P, [1.3, 1.45], [0.8, 1.6], [[0.6, 2.2], [0.1, 2.3]], { c: fc, c2: ft, a: 0.9, a2: 0.6, h: 0.5 });
  fishEye(P, 2.62, -0.38, 0.4, { iris: [200, 196, 180] });
});

// queen angelfish: blue body with yellow-rimmed scales, yellow tail, electric blue edges, the crown spot
def('poisson_ange', 12, 13, (P) => {
  const blue = [44, 104, 168], eb = [70, 190, 255], yel = [252, 204, 40];
  // dorsal and anal fins sweeping back into long filaments
  const fdo = { c: [40, 96, 150], c2: [60, 140, 190], a: 0.97, a2: 0.85, rays: 16, rw: 0.06, edgeC: eb, edgeA: 0.85, edgeB: 0.35, ra: 0.3 };
  fin(P, [3.0, -2.9], [-3.3, -1.2], [[2.2, -4.0], [0.4, -4.9], [-1.8, -5.2], [-4.0, -5.7], [-5.9, -6.3], [-4.6, -4.4], [-3.9, -2.4]], fdo);
  fin(P, [2.2, 3.0], [-3.3, 1.2], [[1.4, 4.1], [-0.4, 4.9], [-2.2, 5.2], [-4.2, 5.7], [-5.9, 6.3], [-4.6, 4.4], [-3.9, 2.4]], fdo);
  // tail
  fin(P, [-3.4, -1.25], [-3.4, 1.25], [[-4.2, -2.2], [-5.5, -2.4], [-5.75, -1.0], [-5.8, 0.0], [-5.75, 1.0], [-5.5, 2.4], [-4.2, 2.2]], { c: [240, 180, 30], c2: yel, a: 0.98, a2: 0.92, rays: 12, rw: 0.06, ra: 0.25, t: 0.8 });
  const body = blob([[5.2, 0.35], [4.75, -1.0], [3.7, -2.55], [1.9, -3.45], [-0.4, -3.55], [-2.3, -2.75], [-3.35, -1.4], [-3.6, 0.0], [-3.35, 1.4], [-2.3, 2.75], [-0.4, 3.55], [1.8, 3.5], [3.6, 2.6], [4.75, 1.5]]);
  fishBody(P, body, {
    stops: [[0, [30, 76, 128]], [0.35, blue], [0.75, [70, 140, 170]], [1, [96, 160, 150]]],
    pattern: (Q) => {
      // the face is bluer, with a lighter lip
      const face = new Shape().M(6, -3).L(3.2, -3).Q(2.2, 0, 3.4, 3).L(6, 3).Z();
      decal(Q, face, [50, 120, 170], 0.5);
      Q.tex(null, 'blotch', [20, 50, 90], { s: 6, lo: 0.55, hi: 0.9, a: 0.3 });
    },
    scales: { s: 0.62, a: 0.7, c: [255, 206, 60], w: 0.15, belly: 0.5, light: 0.1 },
    sheen: 0.16, h: 0.74, in: 0.35,
  });
  P.tex(body, 'blotch', [40, 100, 160], { s: 5, lo: 0.45, hi: 0.85, a: 0.45 });
  P.tex(body, 'blotch', [250, 200, 70], { s: 7, lo: 0.7, hi: 0.95, a: 0.25 });
  // electric blue gill-cover spine and lip
  stroke(P, new Shape().M(3.15, -1.8).Q(2.6, 0.2, 3.2, 1.9), eb, 0.14, 0.55);
  stroke(P, new Shape().M(2.9, 1.6).L(2.2, 2.4), eb, 0.18, 0.9);
  mouth(P, new Shape().M(5.18, 0.4).Q(4.85, 0.75, 4.55, 0.65), { w: 0.14 });
  stroke(P, new Shape().M(5.1, 0.1).Q(5.2, 0.6, 4.8, 0.95), [120, 200, 255], 0.16, 0.7);
  // the crown: a dark spot ringed with electric blue on the forehead
  airbrush(P, circ(3.05, -2.25, 0.62), eb, 0.8, 0.2);
  airbrush(P, circ(3.05, -2.25, 0.4), [16, 26, 60], 0.9, 0.15);
  // pectoral and pelvic fins, yellow
  fin(P, [2.6, 0.1], [2.4, 1.0], [[1.6, -0.2], [0.4, 0.3], [0.3, 1.0], [1.2, 1.4]], { c: [250, 196, 40], c2: [255, 220, 90], a: 0.85, a2: 0.6, rays: 7, rw: 0.05, h: 0.8 });
  fin(P, [2.6, 3.0], [1.8, 3.3], [[2.4, 4.6], [1.6, 6.0], [1.2, 4.4]], { c: [240, 190, 40], c2: [80, 170, 240], a: 0.95, a2: 0.85, rays: 4, rw: 0.05, h: 0.6 });
  fishEye(P, 3.85, -0.6, 0.52, { iris: [236, 160, 40] });
});

// seahorse, upright, snout to the right; tail curled under
def('hippocampe', 7, 13, (P) => {
  const gold = [230, 154, 52], dark = [150, 84, 30], pale = [252, 222, 150];
  const { A } = P;
  // tail: a tapered strand curling forward
  const tailPts = [[-0.2, 1.6], [-0.6, 3.0], [-0.7, 4.3], [-0.2, 5.4], [0.7, 5.95], [1.55, 5.65], [1.75, 4.85], [1.25, 4.35], [0.7, 4.6]];
  const tail = strand(tailPts, 1.7, 0.25, 1);
  fishBody(P, tail, { stops: [[0, gold], [1, shade(gold, 0.8)]], sheen: 0.1, h: 0.62, bev: 0.5, in: 0.25, inB: 0.35, lo: 0.1 });
  // dorsal fin on the back (behind the trunk)
  fin(P, [-1.15, -1.6], [-1.3, 0.6], [[-2.1, -1.8], [-2.55, -0.8], [-2.4, 0.4]], { c: [250, 210, 140], c2: [255, 236, 190], a: 0.75, a2: 0.4, rays: 9, rw: 0.05, h: 0.5 });
  // trunk and head in one outline
  const body = blob([
    [0.15, -6.05], [0.7, -5.75], [1.15, -5.05], [1.6, -4.75], [2.6, -4.55], [3.25, -4.45], [3.3, -3.95], [2.6, -3.95], [1.5, -3.75], [1.0, -3.35],
    [1.1, -2.7], [1.65, -1.9], [2.05, -0.7], [1.95, 0.6], [1.2, 1.55], [0.5, 2.0], [-0.55, 1.95], [-1.25, 1.1], [-1.45, -0.4], [-1.3, -1.9], [-0.85, -3.0], [-0.55, -3.8], [-0.7, -4.7], [-0.4, -5.6],
  ], 0.9);
  fishBody(P, body, {
    stops: [[0, [214, 134, 40]], [0.5, gold], [1, [240, 186, 90]]],
    pattern: (Q) => {
      Q.tex(null, 'blotch', dark, { s: 5, lo: 0.55, hi: 0.85, a: 0.45 });
      // the belly is paler
      const bl = new Shape().M(2.4, -2.6).Q(1.4, -0.4, 2.4, 1.6).L(3, 1.6).L(3, -2.6).Z();
      Q.A.save(); Q.A.globalCompositeOperation = 'source-atop'; const g = Q.A.createLinearGradient(0.6, 0, 2.1, 0); g.addColorStop(0, css(pale, 0)); g.addColorStop(1, css(pale, 0.6)); Q.A.fillStyle = g; Q.A.fillRect(-2, -3, 4.5, 5); Q.A.restore();
      spots(Q, [-1.4, -5.6, 2.0, 1.8], 26, 0.07, 0.16, [255, 245, 220], 0.85);
    },
    sheen: 0.18, h: 0.74, bev: 0.9, in: 0.3, inB: 0.4,
  });
  // bony rings across the trunk and the tail, with little knobs
  const rings = new Shape();
  for (let i = 0; i < 9; i++) { const y = -2.6 + i * 0.52; rings.M(-1.6, y - 0.2).Q(0.3, y + 0.25, 2.2, y - 0.1); }
  for (let i = 1; i < tailPts.length - 2; i++) {
    const p = tailPts[i], q = tailPts[i + 1], dx = q[0] - p[0], dy = q[1] - p[1], l = Math.hypot(dx, dy) || 1;
    for (const f of [0, 0.5]) { const x = p[0] + dx * f, y = p[1] + dy * f, nx = -dy / l, ny = dx / l, w = lerp(0.85, 0.2, i / tailPts.length); rings.M(x - nx * w, y - ny * w).L(x + nx * w, y + ny * w); }
  }
  for (const s2 of [body, tail]) P.seam(rings, { w: 0.09, a: 0.4, hi: 0.2, clip: s2 });
  const knobs = [];
  for (let i = 0; i < 8; i++) knobs.push([-1.3 + Math.sin(i * 0.7) * 0.15, -2.4 + i * 0.52], [1.75 - Math.abs(i - 4) * 0.08, -2.2 + i * 0.5]);
  for (const [x, y] of knobs) { P.A.fillStyle = css(pale, 0.7); P.A.beginPath(); P.A.arc(x, y, 0.1, 0, TAU); P.A.fill(); P.R.fillStyle = gray(0.85); P.R.beginPath(); P.R.arc(x, y, 0.12, 0, TAU); P.R.fill(); }
  // coronet
  const cor = poly([[-0.25, -5.75], [-0.1, -6.45, 0.1], [0.25, -6.0], [0.5, -6.4, 0.1], [0.65, -5.7]]);
  P.plate(cor, gold, { m: 'matte', h: 0.8, bev: 0.15, hi: 0.4, lo: 0.3, ao: 0.3 });
  // snout tip and a small pectoral fin
  mouth(P, new Shape().M(3.28, -4.2).L(3.0, -4.15), { w: 0.1 });
  fin(P, [0.3, -3.65], [0.1, -3.1], [[-0.4, -3.9], [-0.7, -3.4], [-0.45, -2.9]], { c: pale, c2: [255, 240, 210], a: 0.7, a2: 0.4, rays: 5, rw: 0.04, h: 0.8 });
  gill(P, new Shape().M(0.55, -4.5).Q(0.15, -4.0, 0.5, -3.55), { w: 0.1, a: 0.35 });
  fishEye(P, 0.95, -4.85, 0.36, { iris: [210, 150, 60], sr: 1.5 });
});

// sea turtle swimming: domed carapace with radiating scutes, scaled flippers and head
const TURTLE = { shell: [104, 82, 46], shellL: [168, 130, 64], shellD: [50, 38, 22], skin: [116, 112, 80], skinL: [206, 194, 142], plast: [222, 200, 132] };

// polygonal scales on skin: a cellular pattern with pale seams
function scaleSkin(P, sh, s, o = {}) {
  P.tex(sh, 'edge', o.seam || TURTLE.skinL, { s, lo: 0.18, hi: 0.0, a: o.a ?? 0.85 });
  P.tex(sh, 'cell', [0, 0, 0], { s, lo: 0.3, hi: 0.9, a: o.d ?? 0.25 });
  P.texR(sh, 'edge', { s, lo: 0.2, hi: 0.0, a: 0.35, down: true });
}

def('tortue', 34, 22, (P) => {
  const T = TURTLE, { A } = P;
  // far-side flippers: sea turtles stroke both front flippers together, so the far one sits just behind
  const ffar = new Shape().M(6.4, -0.2).C(5.4, 3.2, 1.0, 7.2, -6.8, 8.8).C(-6.4, 7.8, -3.8, 5.6, 2.0, 1.8).C(3.0, 1.0, 4.0, 0.4, 3.6, -0.4).Z();
  fishBody(P, ffar, { stops: [[0, shade(T.skin, 0.62)], [1, shade(T.skinL, 0.55)]], sheen: 0, h: 0.45, bev: 0.8, in: 0.2, inB: 0.4, hi: 0.15, lo: 0.1 });
  scaleSkin(P, ffar, 6, { a: 0.4 });
  const rfar = new Shape().M(-10.4, 0.8).C(-12.4, 0.6, -15.0, 1.2, -16.2, 2.6).C(-14.4, 3.4, -12.0, 3.0, -10.2, 2.2).Z();
  fishBody(P, rfar, { stops: [[0, shade(T.skin, 0.7)], [1, shade(T.skinL, 0.6)]], sheen: 0, h: 0.42, bev: 0.5, in: 0.2, hi: 0.1, lo: 0.1 });
  // neck and head
  const neck = new Shape().M(6.0, -2.4).C(8.6, -3.0, 10.2, -2.6, 11.0, -1.8).L(11.2, 1.6).C(9.6, 2.6, 7.6, 2.8, 6.0, 2.6).Z();
  fishBody(P, neck, { stops: [[0, shade(T.skin, 0.8)], [0.6, T.skin], [1, T.skinL]], sheen: 0.08, h: 0.6, bev: 1.2, in: 0.25 });
  P.tex(neck, 'blotch', [60, 60, 40], { s: 4, lo: 0.5, hi: 0.9, a: 0.4 });
  const head = blob([[16.8, -0.3], [16.4, -1.8], [14.9, -3.0], [12.6, -3.3], [10.5, -2.7], [9.8, -0.9], [10.3, 1.0], [12.2, 1.8], [14.5, 1.7], [16.0, 0.9]]);
  fishBody(P, head, { stops: [[0, [98, 96, 66]], [0.55, [128, 122, 84]], [1, [200, 186, 130]]], sheen: 0.16, h: 0.76, bev: 1.2, in: 0.28, inB: 0.5 });
  // big head scutes
  const hs = new Shape();
  hs.M(15.6, -1.6).L(14.2, -1.0).L(12.6, -2.6); hs.M(14.2, -1.0).L(13.4, 0.2).L(11.6, -0.4).L(12.6, -2.6); hs.M(11.6, -0.4).L(10.6, -1.8); hs.M(13.4, 0.2).L(14.6, 1.2); hs.M(11.6, -0.4).L(11.2, 1.0);
  P.seam(hs, { w: 0.14, a: 0.25, hi: 0.35, clip: head });
  P.tex(head, 'blotch', [70, 62, 40], { s: 4.5, lo: 0.6, hi: 0.95, a: 0.4 });
  // beak
  const beak = new Shape().M(16.6, -0.4).Q(16.7, 0.6, 15.6, 1.0).L(14.6, 0.7).Q(15.8, 0.2, 16.6, -0.4).Z();
  P.plate(beak, [176, 160, 110], { m: 'matte', h: 0.8, bev: 0.3, ao: 0.2, hi: 0.4 });
  mouth(P, new Shape().M(16.2, 0.25).Q(15.0, 0.75, 13.6, 0.75), { w: 0.14, a: 0.5 });
  fishEye(P, 13.9, -1.0, 0.55, { iris: [120, 80, 40], pupil: 0.62, sr: 1.6, sa: 0.6 });
  P.seam(new Shape().M(13.0, -1.7).Q(13.9, -2.1, 14.8, -1.5), { w: 0.16, a: 0.35, hi: 0.3 });
  // plastron (the pale underside) and the carapace
  const pl = new Shape().M(7.0, 0.6).C(5.0, 4.6, -6, 5.2, -10.8, 2.2).L(-10, 0.6).Z();
  P.plate(pl, T.plast, { m: 'matte', h: 0.55, bev: 1.2, hi: 0.3, lo: 0.3 });
  P.seam(new Shape().M(4.0, 3.2).Q(-2, 4.6, -8.0, 2.8), { w: 0.18, a: 0.25 });
  for (const x of [2.0, -2.0, -6.0]) P.seam(line([[x, 1.6], [x - 0.4, 4.2]]), { w: 0.16, a: 0.3, clip: pl });
  const shell = new Shape().M(8.4, 0.4);
  curveTo(shell, [[8.4, 0.4], [8.0, -2.6], [5.6, -6.0], [1.4, -8.2], [-3.4, -8.6], [-8.0, -7.0], [-11.6, -3.8], [-13.4, -0.4], [-12.6, 1.4]]);
  // scalloped marginal edge
  const marg = [[-12.6, 1.4], [-11.4, 1.0], [-10.2, 1.9], [-8.8, 1.4], [-7.2, 2.2], [-5.4, 1.8], [-3.4, 2.4], [-1.4, 2.0], [0.8, 2.4], [3.0, 1.8], [5.2, 2.0], [7.0, 1.4], [8.4, 0.4]];
  for (const [x, y] of marg.slice(1)) shell.L(x, y);
  shell.Z();
  P.plate(shell, T.shell, { m: 'chitin', h: 0.8, bev: 4.0, edge: 0.4, gloss: 0.22, gs: 0.45, hi: 0.4, lo: 0.3, rw: 0.4 });
  // scutes: vertebral along the top, costal on the flank, marginal along the edge
  const scutes = [
    [[6.6, -1.2], [5.6, -4.8], [2.4, -5.0], [2.6, -1.0]],
    [[2.6, -1.0], [2.4, -5.0], [-2.4, -5.4], [-2.2, -0.6]],
    [[-2.2, -0.6], [-2.4, -5.4], [-7.0, -4.6], [-6.8, -0.4]],
    [[-6.8, -0.4], [-7.0, -4.6], [-10.6, -2.8], [-11.2, 0.0]],
    [[5.6, -4.8], [1.2, -8.0], [-3.4, -8.4], [-2.4, -5.4], [2.4, -5.0]],
    [[-2.4, -5.4], [-3.4, -8.4], [-8.0, -6.8], [-10.6, -2.8], [-7.0, -4.6]],
  ];
  A.save(); A.clip(shell.p);
  for (let i = 0; i < scutes.length; i++) {
    const s = poly(scutes[i], 0.6), cx = s.cx, cy = s.cy;
    // radiating amber streaks from the scute's growth centre
    A.save(); A.clip(s.p);
    const rg = A.createRadialGradient(cx, cy + 0.8, 0, cx, cy + 0.8, 4.4);
    rg.addColorStop(0, css(T.shellL, 0.55)); rg.addColorStop(1, css(T.shellD, 0.35));
    A.fillStyle = rg; A.fill(s.p);
    A.strokeStyle = css([226, 180, 96], 0.4); A.lineWidth = 0.22; A.lineCap = 'round';
    A.beginPath();
    for (let k = 0; k < 14; k++) { const a = P.rng() * TAU, l = lerp(1.6, 3.6, P.rng()); A.moveTo(cx + Math.cos(a) * 0.4, cy + 0.8 + Math.sin(a) * 0.4); A.quadraticCurveTo(cx + Math.cos(a + 0.3) * l * 0.5, cy + 0.8 + Math.sin(a + 0.3) * l * 0.5, cx + Math.cos(a) * l, cy + 0.8 + Math.sin(a) * l); }
    A.stroke();
    A.restore();
  }
  A.restore();
  P.tex(shell, 'blotch', T.shellD, { s: 9, lo: 0.55, hi: 0.9, a: 0.4 });
  const seams = new Shape();
  for (const sc of scutes) { seams.M(sc[0][0], sc[0][1]); for (const p of sc.slice(1)) seams.L(p[0], p[1]); seams.Z(); }
  for (let i = 1; i < marg.length - 1; i += 2) seams.M(marg[i][0], marg[i][1]).L(marg[i][0] + 0.2, marg[i][1] - 1.4);
  P.seam(seams, { w: 0.2, a: 0.55, hi: 0.22, clip: shell });
  P.seam(new Shape().M(8.0, -0.2).C(2, 0.6, -6, 0.6, -12.4, -0.6), { w: 0.2, a: 0.45, clip: shell });
  P.rim(shell, 0.4, 0.0, 0.5);
  // near flippers: the big front one in mid-stroke, the rear paddle
  const fnear = new Shape().M(7.4, 1.0).C(6.6, 4.4, 2.4, 8.6, -5.6, 10.4).C(-5.2, 9.4, -2.8, 7.0, 3.0, 3.0).C(4.0, 2.2, 5.0, 1.6, 4.6, 0.8).Z();
  fishBody(P, fnear, { stops: [[0, [100, 98, 70]], [0.5, T.skin], [1, [170, 160, 112]]], sheen: 0.14, h: 0.72, bev: 1.0, in: 0.25, inB: 0.5 });
  scaleSkin(P, fnear, 6);
  stroke(P, new Shape().M(6.8, 1.4).C(5.8, 4.2, 2.4, 8.0, -4.8, 9.9), T.skinL, 0.35, 0.55);
  const rnear = new Shape().M(-9.6, 2.0).C(-11.8, 2.6, -14.6, 3.4, -16.6, 5.2).C(-14.4, 5.8, -11.6, 4.8, -9.4, 3.6).Z();
  fishBody(P, rnear, { stops: [[0, T.skin], [1, T.skinL]], sheen: 0.1, h: 0.65, bev: 0.6, in: 0.2 });
  scaleSkin(P, rnear, 5, { a: 0.7 });
  P.plate(poly([[-12.4, 0.8, 0.2], [-13.8, 0.6, 0.2], [-13.0, 1.6, 0.2]]), T.skin, { m: 'matte', h: 0.5, bev: 0.2, ao: 0.2 });
});

// eagle ray in three-quarter view: dark spotted back, duck-bill snout, long whip tail
def('raie', 44, 18, (P) => {
  const top = [36, 44, 58], topL = [74, 86, 104], belly = [228, 232, 234];
  const wingShade = (Q, lead, trail) => {
    // the wing is a curved surface: lit along its thick leading edge, darker toward the thin trailing edge
    stroke(Q, lead, [200, 214, 230], 1.2, 0.22);
    stroke(Q, trail, [0, 0, 0], 1.6, 0.25);
  };
  // tail whip
  const tail = strand([[-0.6, 0.5], [-6, 1.0], [-12, 0.3], [-17.5, 1.0], [-21.7, 0.6]], 1.0, 0.08);
  fishBody(P, tail, { stops: [[0, top], [1, shade(top, 0.8)]], sheen: 0.12, h: 0.5, bev: 0.2, in: 0, hi: 0.2, lo: 0.1, ao: 0 });
  // far wing, raised (we see its top, foreshortened)
  const wf = new Shape().M(13.6, -2.0).C(9.6, -4.6, 4.0, -7.6, -1.6, -8.6).C(-3.6, -8.9, -5.0, -8.9, -5.8, -8.6).C(-3.8, -7.6, -2.6, -6.0, -2.2, -4.4).C(-1.8, -3.0, -0.4, -2.2, 1.6, -1.8).Z();
  fishBody(P, wf, { stops: [[0, shade(top, 0.7)], [1, shade(topL, 0.8)]], sheen: 0.06, h: 0.5, bev: 1.4, in: 0.25, ao: 0,
    pattern: (Q) => { spots(Q, [-5, -8.8, 13, -1.6], 30, 0.16, 0.4, [214, 220, 226], 0.75, { sy: 0.75 }); wingShade(Q, new Shape().M(13.6, -2.0).C(9.6, -4.6, 4.0, -7.6, -1.6, -8.6), new Shape().M(-5.8, -8.6).C(-3.8, -7.6, -2.6, -6.0, -2.2, -4.4).C(-1.8, -3.0, -0.4, -2.2, 1.6, -1.8)); } });
  // body: thick at the shoulders, tapering to the tail
  const body = blob([[16.4, -1.6], [12.0, -2.9], [6.0, -2.8], [1.4, -1.9], [-1.6, -0.5], [-1.8, 1.2], [1.4, 2.5], [6.0, 3.0], [12.0, 2.7], [16.4, 2.0]], 0.9);
  fishBody(P, body, { stops: [[0, top], [0.5, topL], [0.8, [118, 126, 138]], [1, belly]], sheen: 0.22, h: 0.78, bev: 1.8, in: 0.3,
    pattern: (Q) => spots(Q, [0, -2.8, 16, 1.0], 26, 0.16, 0.36, [230, 234, 238], 0.85) });
  // head: a rounded cranium with the eyes on its sides, then the flat duck-bill snout
  const head = blob([[20.0, 0.1], [19.0, -1.5], [17.0, -2.4], [14.8, -2.3], [13.8, -0.4], [14.6, 1.8], [16.8, 2.4], [19.0, 1.6]], 1);
  fishBody(P, head, { stops: [[0, [40, 48, 62]], [0.55, [82, 94, 110]], [1, [196, 202, 208]]], sheen: 0.26, h: 0.86, bev: 1.4, in: 0.3,
    pattern: (Q) => spots(Q, [14.4, -2.2, 18.6, 0.6], 7, 0.14, 0.26, [230, 234, 238], 0.85) });
  const sn = new Shape().M(19.2, -0.7).C(20.6, -0.9, 21.8, -0.3, 21.9, 0.5).C(21.9, 1.2, 20.8, 1.5, 19.4, 1.3).Z();
  fishBody(P, sn, { stops: [[0, [64, 72, 86]], [1, [168, 172, 178]]], sheen: 0.3, h: 0.86, bev: 0.5, in: 0.2 });
  // near wing, sweeping down and back; its pale underside shows along the trailing edge
  const lead = new Shape().M(15.4, 1.6).C(11.6, 4.0, 4.6, 7.0, -1.2, 8.2).C(-3.2, 8.6, -4.8, 8.8, -6.0, 8.7);
  const trail = new Shape().M(-6.0, 8.7).C(-4.0, 7.8, -2.8, 6.4, -2.4, 4.8).C(-2.0, 3.4, -0.6, 2.4, 1.8, 2.1);
  const wn = new Shape().M(15.4, 1.6).C(11.6, 4.0, 4.6, 7.0, -1.2, 8.2).C(-3.2, 8.6, -4.8, 8.8, -6.0, 8.7).C(-4.0, 7.8, -2.8, 6.4, -2.4, 4.8).C(-2.0, 3.4, -0.6, 2.4, 1.8, 2.1).Z();
  fishBody(P, wn, { stops: [[0, top], [0.5, topL], [1, [100, 112, 128]]], sheen: 0.2, h: 0.7, bev: 1.8, in: 0.26,
    pattern: (Q) => {
      spots(Q, [-5, 1.8, 15, 8.8], 40, 0.18, 0.5, [232, 236, 240], 0.85, { sx: 1.25 });
      wingShade(Q, lead, trail);
      const ed = new Shape().M(-6.0, 8.7).C(-4.0, 7.8, -2.8, 6.4, -2.4, 4.8).C(-2.0, 3.4, -0.6, 2.4, 1.8, 2.1).L(1.8, 2.8).C(-0.8, 3.4, -1.6, 4.6, -1.8, 5.6).C(-2.0, 7.0, -3.4, 8.2, -6.0, 8.7).Z();
      decal(Q, ed, belly, 0.92);
    } });
  P.plate(poly([[-0.6, 1.4, 0.3], [-3.2, 2.6, 0.3], [-2.6, 0.9, 0.3]]), shade(top, 0.9), { m: 'matte', h: 0.6, bev: 0.3, ao: 0.3 });
  fishEye(P, 17.4, -1.1, 0.55, { iris: [80, 76, 60], pupil: 0.66, sr: 1.5 });
  P.recess(oval(15.6, -1.9, 0.42, 0.22), [20, 24, 30], { h: 0.6 });
  mouth(P, new Shape().M(21.6, 1.1).Q(20.6, 1.6, 19.6, 1.5), { w: 0.12, a: 0.4 });
});

// barracuda: silver torpedo, underbite with fangs, slanting bars, dark spots near the tail
def('barracuda', 32, 8, (P) => {
  const finC = [90, 100, 110], finD = [40, 46, 54];
  fin(P, [-11.6, -0.55], [-11.6, 0.55], [[-13.0, -1.6], [-15.8, -3.6], [-14.8, -1.2], [-13.6, 0.0], [-14.8, 1.2], [-15.8, 3.6], [-13.0, 1.6]], { c: [70, 78, 88], c2: finD, a: 0.97, a2: 0.92, rays: 14, rw: 0.08, t: 0.6, edgeC: [220, 226, 230], edgeA: 0.35, edgeB: 0.3 });
  fin(P, [2.8, -2.1], [-0.8, -2.25], [[2.0, -3.4], [0.8, -3.95], [-0.6, -2.9]], { c: finC, c2: finD, a: 0.95, a2: 0.75, rays: 5, rw: 0.07 });
  fin(P, [-6.0, -1.95], [-8.2, -1.5], [[-6.8, -2.9], [-7.8, -3.3], [-8.6, -1.8]], { c: finC, c2: finD, a: 0.95, a2: 0.75, rays: 6, rw: 0.06 });
  fin(P, [-6.2, 1.9], [-8.4, 1.4], [[-7.0, 2.8], [-8.0, 3.2], [-8.8, 1.7]], { c: [150, 156, 160], c2: [110, 118, 124], a: 0.9, a2: 0.65, rays: 6, rw: 0.06 });
  const body = blob([[15.95, 0.58], [15.3, -0.08], [13.8, -0.95], [11, -1.85], [6, -2.3], [0, -2.38], [-6, -2.0], [-10, -1.15], [-11.85, -0.62], [-11.85, 0.62], [-10, 1.05], [-6, 1.85], [0, 2.25], [6, 2.2], [11, 1.75], [13.9, 1.25], [15.5, 0.85]], 0.9);
  fishBody(P, body, {
    stops: [[0, [62, 78, 92]], [0.3, [128, 142, 150]], [0.55, [206, 214, 218]], [1, [240, 242, 240]]],
    pattern: (Q) => {
      // slanting dark bars on the upper flank
      for (let i = 0; i < 18; i++) {
        const x = 9.5 - i * 1.15, bar = new Shape().M(x, -2.6).L(x + 0.42, -2.6).L(x - 0.25, -0.2).L(x - 0.65, -0.2).Z();
        decal(Q, bar, [40, 50, 62], 0.42);
      }
      spots(Q, [-11, -0.4, -3, 1.6], 10, 0.12, 0.28, [20, 22, 26], 0.75);
      // mirror-like silver flank
      const g = Q.A.createLinearGradient(0, -0.6, 0, 1.0);
      g.addColorStop(0, 'rgba(255,255,255,0)'); g.addColorStop(0.5, 'rgba(255,255,255,0.35)'); g.addColorStop(1, 'rgba(255,255,255,0)');
      Q.A.fillStyle = g; Q.A.fillRect(-12, -0.6, 28, 1.6);
    },
    scales: { s: 0.42, a: 0.22, belly: 0.4 }, sheen: 0.22, h: 0.72,
  });
  // the underbite: lower jaw projecting, fangs along the gape
  const jaw = [[15.95, 0.62], [14.4, 0.62], [12.0, 0.75]];
  teeth(P, [[15.1, 0.12], [13.0, 0.5], [11.8, 0.66]], 7, 0.42, 0.18, 1, { vary: 0.4, lean: -0.3 });
  teeth(P, [[15.7, 0.6], [13.4, 0.72], [12.2, 0.78]], 6, 0.36, 0.16, -1, { vary: 0.4, lean: 0.2 });
  mouth(P, path([[15.5, 0.25], [13.6, 0.58], [11.8, 0.72]]), { w: 0.14, a: 0.7 });
  P.seam(line(jaw), { w: 0.1, a: 0.3, hi: 0.3 });
  gill(P, new Shape().M(10.6, -1.5).Q(9.6, 0.2, 10.4, 1.6), { w: 0.14, a: 0.3 });
  fin(P, [9.4, 0.5], [9.2, 1.0], [[8.4, 0.5], [7.2, 1.1], [8.0, 1.5]], { c: [200, 206, 210], c2: [150, 158, 166], a: 0.75, a2: 0.45, rays: 5, rw: 0.05, h: 0.8 });
  fin(P, [1.2, 2.1], [0.4, 2.2], [[0.0, 3.0], [-0.8, 3.1]], { c: [210, 214, 216], c2: [170, 176, 180], a: 0.85, a2: 0.6, h: 0.55 });
  fishEye(P, 12.4, -0.75, 0.72, { iris: [214, 206, 150], pupil: 0.6 });
});
// ===== zone 1, the slope (150–500 m): cobalt light (face right)

// silver schooling fish, greyscale for tinting
def('sardine', 7, 3, (P) => {
  fin(P, [-2.3, -0.28], [-2.3, 0.28], [[-2.8, -0.7], [-3.45, -1.25], [-3.0, -0.3], [-2.8, 0.0], [-3.0, 0.3], [-3.45, 1.25], [-2.8, 0.7]], { c: [150, 156, 162], c2: [120, 126, 132], a: 0.95, a2: 0.75, rays: 7, rw: 0.04, t: 0.6 });
  fin(P, [0.5, -0.85], [-0.5, -0.82], [[0.1, -1.35], [-0.6, -1.25]], { c: [140, 146, 152], c2: [120, 126, 132], a: 0.9, a2: 0.6, h: 0.5 });
  const body = blob([[3.45, 0.12], [3.0, -0.45], [1.8, -0.88], [0, -0.98], [-1.6, -0.72], [-2.4, -0.3], [-2.4, 0.3], [-1.6, 0.66], [0, 0.98], [1.8, 0.88], [3.0, 0.55]], 0.9);
  fishBody(P, body, {
    stops: [[0, [96, 106, 114]], [0.38, [170, 178, 184]], [0.6, [228, 232, 234]], [1, [248, 248, 248]]],
    pattern: (Q) => {
      for (let i = 0; i < 6; i++) { Q.A.fillStyle = 'rgba(30,34,40,0.55)'; Q.A.beginPath(); Q.A.arc(1.3 - i * 0.55, -0.32 + i * 0.02, 0.1, 0, TAU); Q.A.fill(); }
      const g = Q.A.createLinearGradient(0, -0.3, 0, 0.5); g.addColorStop(0, 'rgba(255,255,255,0)'); g.addColorStop(0.5, 'rgba(255,255,255,0.45)'); g.addColorStop(1, 'rgba(255,255,255,0)');
      Q.A.fillStyle = g; Q.A.fillRect(-3, -0.3, 7, 0.8);
    },
    scales: { s: 0.28, a: 0.2 }, sheen: 0.25, h: 0.7, in: 0.25,
  });
  gill(P, new Shape().M(2.1, -0.6).Q(1.75, 0.1, 2.1, 0.75), { w: 0.08, a: 0.3 });
  mouth(P, new Shape().M(3.42, 0.16).L(3.0, 0.2), { w: 0.07 });
  fishEye(P, 2.62, -0.12, 0.3, { iris: [210, 214, 216] });
});

// moon jelly: translucent saucer bell, four horseshoe gonads seen through it, fringe, frilly oral arms
def('meduse_lune', 16, 22, (P) => {
  const { A, E } = P;
  const lil = [196, 200, 238], pink = [236, 160, 214], gl = [170, 150, 255];
  // oral arms: four frilly translucent ribbons hanging from the centre
  const arms = [[-1.6, 0.5, -3.2], [-0.5, 0.2, -1.2], [0.6, -0.1, 1.0], [1.6, -0.4, 3.0]];
  for (const [x0, ph, dx] of arms) {
    const pts = []; for (let i = 0; i <= 8; i++) { const t = i / 8; pts.push([x0 + dx * t * 0.6 + Math.sin(t * 5 + ph) * 0.6, -3.4 + t * 13.6]); }
    const arm = strand(pts, 1.5, 0.3, 1);
    jelly(P, arm, { c: [220, 214, 244], a0: 0.3, a1: 0.5, rb: 0.3, gloss: 0, h: 0.5, bev: 0.4 });
    // ruffled edges along both sides of the ribbon
    const fr = new Shape();
    for (const sd of [-1, 1]) {
      fr.M(pts[0][0] + sd * 0.6, pts[0][1]);
      for (let i = 1; i <= 24; i++) { const t = i / 24, [x, y] = sampleLine(pts, t), w = lerp(0.75, 0.2, t); fr.L(x + sd * (w + Math.sin(i * 2.3 + ph) * 0.18), y); }
    }
    stroke(P, fr, [244, 240, 255], 0.12, 0.6, { op: 'source-over' });
  }
  // marginal tentacles: a fine fringe
  const fringe = new Shape();
  for (let i = 0; i <= 44; i++) {
    const t = i / 44, x = lerp(-7.3, 7.3, t), y0 = -4.2 + 0.9 * Math.pow(Math.abs(2 * t - 1), 2), l = lerp(1.4, 2.6, P.rng());
    fringe.M(x, y0).Q(x + Math.sin(i * 1.7) * 0.4, y0 + l * 0.5, x + Math.sin(i * 0.9) * 0.6, y0 + l);
  }
  for (const c of [A, E]) { c.save(); c.lineCap = 'round'; c.strokeStyle = c === A ? 'rgba(230,232,250,0.5)' : css(gl, 0.25); c.lineWidth = 0.08; c.stroke(fringe.p); c.restore(); }
  // the bell
  const bell = new Shape().M(-7.5, -3.6).C(-7.6, -7.4, -4.0, -10.6, 0, -10.6).C(4.0, -10.6, 7.6, -7.4, 7.5, -3.6).C(5.0, -2.6, -5.0, -2.6, -7.5, -3.6).Z();
  jelly(P, bell, { c: lil, c0: [214, 220, 250], a0: 0.16, a1: 0.42, rb: 0.9, ra: 0.6, gloss: 0.28, gs: 0.35, h: 0.66, bev: 2.6, edge: 0.3, glow: gl, ga: 0.22, gb: 0.8 });
  // the subumbrella cavity seen from slightly below
  const sub = new Shape().M(-6.6, -3.9).C(-4, -5.6, 4, -5.6, 6.6, -3.9).C(4, -2.9, -4, -2.9, -6.6, -3.9).Z();
  A.save(); A.globalCompositeOperation = 'source-atop'; A.fillStyle = 'rgba(120,110,190,0.18)'; A.fill(sub.p); A.restore();
  // four horseshoe gonads in perspective, glowing faintly
  for (const [x, y, rx, ry, rot, a] of [[-2.6, -5.6, 1.9, 1.15, -0.25, 1], [2.6, -5.6, 1.9, 1.15, 0.25, 1], [-1.3, -7.6, 1.5, 0.75, -0.1, 0.65], [1.3, -7.6, 1.5, 0.75, 0.1, 0.65]]) {
    const hs = new Shape(); hs.M(x + rx * Math.cos(rot + 0.5), y + rx * Math.sin(rot + 0.5)); hs.ell(x, y, rx, ry, rot, 0.5, TAU - 0.5);
    for (const [c, w, al] of [[A, 0.7, 0.42], [E, 0.75, 0.32]]) { c.save(); c.lineCap = 'round'; c.strokeStyle = c === A ? css(pink, al * a) : css(GLOW.pink, al * a * 0.6); c.lineWidth = w; c.stroke(hs.p); c.lineWidth = w * 0.45; c.strokeStyle = c === A ? css([255, 220, 245], al * a) : css(GLOW.pink, al * a); c.stroke(hs.p); c.restore(); }
  }
  // radial canals
  const rc = new Shape();
  for (let i = 0; i < 16; i++) { const t = i / 15, x = lerp(-6.8, 6.8, t); rc.M(x * 0.15, -10.0).Q(x * 0.8, -8.4, x, -3.9); }
  A.save(); A.clip(bell.p); A.strokeStyle = 'rgba(240,240,255,0.3)'; A.lineWidth = 0.08; A.stroke(rc.p); A.restore();
  // ring canal along the margin
  bioline(P, new Shape().M(-7.4, -3.7).C(-5, -2.75, 5, -2.75, 7.4, -3.7), gl, 0.18, 0.5, { over: true, aa: 0.6 });
});

// nautilus: tiger-striped coiled shell, leathery hood, eye, a crown of tentacles
def('nautile', 13, 12, (P) => {
  const { A } = P;
  const cream = [236, 222, 196], stripe = [150, 66, 34];
  // tentacles (behind the hood)
  const tn = new Shape(), tn2 = new Shape();
  for (let i = 0; i < 26; i++) {
    const t = i / 25, y0 = lerp(-0.6, 2.6, t), ang = lerp(-0.55, 0.75, t) + (P.rng() - 0.5) * 0.25, l = lerp(1.6, 3.0, P.rng());
    const x0 = 3.4 + P.rng() * 0.6;
    (i % 2 ? tn : tn2).M(x0, y0).Q(x0 + Math.cos(ang) * l * 0.5, y0 + Math.sin(ang) * l * 0.5 - 0.3, x0 + Math.cos(ang) * l, y0 + Math.sin(ang) * l);
  }
  for (const [s2, c] of [[tn2, [196, 156, 136]], [tn, [226, 192, 170]]]) {
    pipe(P, s2, 0.32, c, { h: 0.6, ao: 0 });
  }
  // shell: the outer whorl and its aperture
  const sh = blob([[4.0, -3.6], [2.4, -5.4], [-0.4, -5.9], [-3.4, -5.2], [-5.6, -3.0], [-6.2, 0.0], [-5.4, 3.0], [-3.2, 5.0], [-0.4, 5.6], [2.2, 4.8], [3.8, 3.2], [4.3, 1.2], [3.2, -0.6]], 1);
  fishBody(P, sh, {
    stops: [[0, [226, 210, 182]], [0.5, cream], [1, [214, 196, 168]]],
    pattern: (Q) => {
      // flame stripes radiating from the umbilicus, on the posterior/top part, fading ventrally
      const cx = -1.2, cy = 0.2;
      for (let i = 0; i < 15; i++) {
        const a0 = rad(-30 - i * 16), w = rad(lerp(4, 7, Q.rng()));
        const s2 = new Shape();
        const pts = [];
        for (let k = 0; k <= 10; k++) { const t = k / 10, r = lerp(1.6, 7.0, t), a = a0 - Math.sin(t * 2.2) * 0.35 - t * 0.25; pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]); }
        const st = strand(pts, 0.25, lerp(0.7, 1.3, Q.rng()), 1);
        const fade = clamp(1 - Math.max(0, (i - 9) / 5));
        decal(Q, st, stripe, 0.85 * fade);
      }
      Q.tex(null, 'streak', [120, 70, 40], { s: 6, lo: 0.6, hi: 0.95, a: 0.3, rot: 1.2 });
    },
    sheen: 0.2, h: 0.78, bev: 2.2, in: 0.3,
  });
  // growth lines following the coil
  const gl2 = new Shape();
  for (let i = 0; i < 9; i++) { const a = rad(-40 - i * 26); gl2.M(-1.2 + Math.cos(a) * 1.6, 0.2 + Math.sin(a) * 1.6).Q(-1.2 + Math.cos(a - 0.3) * 4.4, 0.2 + Math.sin(a - 0.3) * 4.4, -1.2 + Math.cos(a - 0.45) * 6.8, 0.2 + Math.sin(a - 0.45) * 6.8); }
  P.seam(gl2, { w: 0.08, a: 0.18, hi: 0.15, clip: sh });
  // umbilical callus: dark nacre with a pearly sheen
  const um = circ(-1.2, 0.2, 0.85);
  P.recess(um, [120, 96, 90], { h: 0.62, lo: 0.4 });
  const pg = A.createRadialGradient(-1.45, -0.05, 0, -1.2, 0.2, 0.85);
  pg.addColorStop(0, 'rgba(240,244,255,0.75)'); pg.addColorStop(0.5, 'rgba(190,170,210,0.4)'); pg.addColorStop(1, 'rgba(120,90,90,0)');
  A.fillStyle = pg; A.fill(um.p);
  // aperture lip and the hood
  const ap = new Shape().M(3.6, -3.8).C(5.0, -2.6, 5.2, 1.6, 3.8, 3.3).L(3.2, 2.8).C(4.2, 1.2, 4.0, -2.0, 3.0, -3.2).Z();
  P.plate(ap, [80, 60, 56], { m: 'chitin', h: 0.6, bev: 0.4, ao: 0.3, hi: 0.4 });
  const hood = new Shape().M(2.2, -4.6).C(4.2, -5.2, 6.0, -3.8, 6.2, -1.8).C(6.2, -0.9, 5.4, -0.6, 4.6, -0.9).C(3.8, -1.4, 3.0, -2.4, 2.0, -2.8).Z();
  fishBody(P, hood, { stops: [[0, [128, 80, 58]], [1, [176, 120, 90]]], sheen: 0.15, h: 0.82, bev: 0.8, in: 0.3,
    pattern: (Q) => spots(Q, [2, -5, 6.2, -1], 14, 0.12, 0.3, [240, 226, 210], 0.8) });
  fishEye(P, 4.3, 0.2, 0.55, { iris: [60, 56, 54], pupil: 0.45, sr: 1.4, py: 0.1 });
});

// squid: mantle tip and fins to the right (it jets that way), arms and tentacles trailing left
def('calmar', 26, 10, (P) => {
  const { A } = P;
  const sk = [214, 120, 112], skD = [150, 60, 60], pale = [244, 214, 204];
  // two long tentacles with clubs
  for (const [dy, ph] of [[-0.9, 0], [1.0, 1.4]]) {
    const pts = []; for (let i = 0; i <= 10; i++) { const t = i / 10; pts.push([-1.6 - t * 10.6, dy * (0.4 + t) + Math.sin(t * 4 + ph) * 0.6]); }
    pipe(P, path(pts), 0.32, sk, { h: 0.55, ao: 0, a: 0.85 });
    const e = pts[pts.length - 1];
    const club = oval(e[0] + 0.5, e[1], 0.9, 0.38, 0.1);
    fishBody(P, club, { stops: [[0, sk], [1, pale]], sheen: 0.1, h: 0.6, bev: 0.3, in: 0.2, alpha: 0.9 });
  }
  // eight arms, bunched and tapering
  for (let i = 0; i < 8; i++) {
    const t = i / 7, y0 = lerp(-1.2, 1.2, t), l = lerp(5.4, 7.6, Math.sin(t * Math.PI));
    const pts = []; for (let k = 0; k <= 6; k++) { const u = k / 6; pts.push([-1.4 - u * l, y0 * (1 - u * 0.4) + Math.sin(u * 3 + i) * 0.3 * u]); }
    const arm = strand(pts, 0.55, 0.06, 1);
    fishBody(P, arm, { stops: [[0, shade(sk, 0.9 + (i % 2) * 0.1)], [1, pale]], sheen: 0.1, h: 0.55, bev: 0.25, in: 0.15, alpha: 0.92, ao: 0.25, lo: 0.1 });
  }
  // fins at the mantle tip (near one below, far one above, as seen slightly from above)
  const ff = new Shape().M(12.6, -0.3).C(11.4, -2.6, 9.6, -3.8, 7.2, -3.6).C(7.6, -2.6, 8.4, -1.6, 9.0, -1.0).Z();
  fin(P, [12.6, -0.4], [8.0, -1.4], [[11.2, -2.6], [9.2, -3.7], [7.2, -3.4]], { c: shade(sk, 0.8), c2: pale, a: 0.75, a2: 0.4, h: 0.5 });
  // mantle
  const man = blob([[12.9, 0.05], [11.6, -1.2], [8, -2.1], [4, -2.3], [1.4, -2.0], [0.8, -0.4], [1.0, 1.4], [3.6, 2.1], [8, 2.0], [11.6, 1.1]], 0.9);
  fishBody(P, man, {
    stops: [[0, [176, 74, 70]], [0.4, sk], [1, pale]], alpha: 0.95,
    pattern: (Q) => {
      spots(Q, [1, -2.3, 12.5, 2], 70, 0.08, 0.22, [140, 40, 40], 0.6);
      spots(Q, [1, -2.3, 12.5, 2], 40, 0.06, 0.14, [90, 20, 30], 0.7);
      // iridescent sheen
      if (Q.A.createConicGradient) { const cg = Q.A.createConicGradient(0, 6, 0); [[0, [120, 220, 255]], [0.3, [255, 160, 220]], [0.6, [160, 255, 200]], [1, [120, 220, 255]]].forEach(([t, c]) => cg.addColorStop(t, css(c, 0.18))); Q.A.fillStyle = cg; Q.A.fillRect(0, -3, 14, 6); }
    },
    sheen: 0.24, h: 0.72, bev: 1.6, in: 0.25,
  });
  P.seam(new Shape().M(12.4, -0.1).Q(7, -0.6, 1.4, -0.2), { w: 0.12, a: 0.18, hi: 0.2 });
  fin(P, [12.6, 0.4], [8.0, 1.4], [[11.2, 2.8], [9.2, 3.9], [7.0, 3.6]], { c: shade(sk, 0.9), c2: pale, a: 0.8, a2: 0.45, h: 0.6 });
  // head and the great eye
  const hd = blob([[1.6, -1.6], [0.2, -1.7], [-1.6, -1.2], [-2.0, 0.0], [-1.6, 1.2], [0.2, 1.7], [1.6, 1.5]], 0.9);
  fishBody(P, hd, { stops: [[0, [190, 90, 84]], [1, pale]], alpha: 0.95, sheen: 0.2, h: 0.7, bev: 0.9, in: 0.2,
    pattern: (Q) => spots(Q, [-2, -1.7, 1.6, 1.7], 18, 0.07, 0.18, [140, 40, 40], 0.6) });
  fishEye(P, -0.3, -0.35, 0.9, { iris: [120, 150, 160], pupil: 0.6, sr: 1.3, sa: 0.3, ring: [230, 210, 160] });
});

// shark: grey-bronze back, sharp countershading, falcate fins, five gill slits, a hint of teeth
def('requin', 64, 22, (P) => {
  const finC = [80, 88, 94], finD = [34, 40, 46], white = [230, 232, 228];
  const fo = { c: finC, c2: shade(finC, 0.85), a: 1, a2: 0.96, rays: 0, h: 0.55, bev: 0.9 };
  // far pectoral (behind)
  fin(P, [14.0, 4.2], [9.6, 5.4], [[11.6, 7.4], [7.4, 9.8], [5.0, 10.2]], { ...fo, c: shade(finC, 0.62), c2: shade(finC, 0.55) });
  // caudal: heterocercal, the upper lobe long and sickle-shaped
  const cf = fin(P, [-20.4, -1.7], [-20.4, 1.3], [[-23.4, -4.4], [-27.0, -8.0], [-31.4, -10.8], [-30.4, -8.4], [-28.0, -3.4], [-27.0, -0.8], [-28.4, 2.6], [-29.0, 7.4], [-25.8, 5.0], [-22.8, 2.8]], { ...fo, t: 0.85 });
  P.inner(cf, css(finD, 0.6), 1.0);
  const d1 = fin(P, [11.0, -6.4], [0.4, -6.3], [[8.8, -8.4], [5.8, -10.6], [3.6, -10.9], [2.8, -9.6], [1.6, -7.4], [-1.4, -6.8]], { ...fo, t: 0.9 });
  P.inner(d1, css(finD, 0.35), 0.9);
  fin(P, [-12.4, -3.9], [-15.6, -3.2], [[-13.8, -5.2], [-15.4, -6.0], [-15.8, -4.8], [-16.8, -3.5]], fo);
  fin(P, [-13.8, 3.1], [-16.8, 2.4], [[-15.0, 4.2], [-16.6, 5.0], [-17.8, 3.2]], { ...fo, c: [120, 126, 130] });
  // a thick torpedo body with a conical snout
  const body = blob([[31.7, 0.7], [31.0, -0.9], [28.6, -2.8], [23.0, -5.2], [15.0, -6.6], [6.0, -6.8], [-4.0, -5.9], [-12.0, -4.3], [-17.6, -2.7], [-20.8, -1.7], [-20.8, 1.3], [-17.6, 2.2], [-12.0, 3.4], [-4.0, 5.1], [6.0, 6.0], [14.0, 5.6], [20.0, 4.7], [25.4, 3.5], [29.0, 2.5], [31.1, 1.6]], 0.85);
  fishBody(P, body, {
    stops: [[0, [58, 64, 70]], [0.28, [78, 86, 92]], [0.5, [108, 116, 120]], [0.6, [146, 152, 154]], [0.67, white], [1, white]],
    pattern: (Q) => {
      Q.tex(null, 'blotch', [40, 46, 52], { s: 14, lo: 0.55, hi: 0.95, a: 0.3 });
      Q.tex(null, 'grain', [24, 28, 34], { s: 6, lo: 0.65, hi: 0.95, a: 0.18 });
      // the ragged countershading border
      Q.tex(null, 'streak', [96, 104, 110], { s: 9, lo: 0.55, hi: 0.85, a: 0.5, sy: 0.5, oy: 2 });
      for (const [x, y, l] of [[8, -3.6, 2.6], [-3, -2.8, 1.8], [12, -1.6, 1.3], [17, -3.4, 1.0]]) stroke(Q, new Shape().M(x, y).Q(x - l * 0.4, y + 0.3, x - l, y + 0.1), [190, 196, 194], 0.14, 0.45);
    },
    sheen: 0.16, h: 0.74, bev: 4.4, in: 0.32, inB: 1.5,
  });
  const gs = new Shape();
  for (let i = 0; i < 5; i++) { const x = 19.6 - i * 1.05; gs.M(x + 0.2, -2.2 + i * 0.1).Q(x - 0.45, 0.4, x + 0.1, 2.8 - i * 0.12); }
  P.seam(gs, { w: 0.22, a: 0.55, hi: 0.18, clip: body });
  const mo = new Shape().M(28.2, 2.6).C(27.0, 3.8, 24.6, 4.1, 22.6, 3.7).C(24.4, 3.3, 26.8, 3.1, 28.2, 2.6).Z();
  P.recess(mo, [30, 18, 22], { h: 0.5, lo: 0.6 });
  teeth(P, [[27.8, 2.8], [25.6, 3.45], [23.2, 3.6]], 12, 0.42, 0.3, 1, { vary: 0.3, c: [240, 236, 224] });
  P.seam(new Shape().M(28.2, 2.6).C(27.0, 3.8, 24.6, 4.1, 22.6, 3.7), { w: 0.14, a: 0.3, hi: 0.3 });
  P.recess(oval(29.8, 1.0, 0.42, 0.2), [30, 30, 34], { h: 0.6 });
  const pc = fin(P, [16.6, 3.4], [11.4, 5.0], [[13.8, 6.9], [9.4, 9.6], [6.2, 10.9], [7.2, 8.8], [8.6, 6.0]], { ...fo, h: 0.7, t: 0.9 });
  P.inner(pc, css(finD, 0.4), 0.9);
  fin(P, [-6.6, 4.7], [-9.8, 4.0], [[-8.0, 6.2], [-10.8, 7.2], [-11.2, 5.0]], { ...fo, h: 0.62 });
  fishEye(P, 25.0, -1.0, 0.62, { iris: [36, 40, 38], pupil: 0.8, sr: 1.9, sa: 0.55, glow: [40, 120, 90] });
  P.seam(new Shape().M(24.1, -1.85).Q(25.0, -2.1, 25.9, -1.65), { w: 0.15, a: 0.4 });
});

// grouper: heavy mottled body, big jaw, rounded fins, barred
def('merou', 28, 16, (P) => {
  const base = [140, 112, 78], dark = [72, 54, 36], pale = [214, 198, 166];
  const fo = { c: [120, 94, 64], c2: [150, 120, 84], a: 1, a2: 0.9, rays: 12, rw: 0.08, ra: 0.3, edgeC: [90, 70, 48], edgeA: 0.25, edgeB: 0.5,
    tex: (Q, sh) => spots(Q, sh.b, 24, 0.12, 0.3, dark, 0.6) };
  fin(P, [-10.0, -2.0], [-10.0, 1.9], [[-11.6, -3.6], [-13.4, -4.0], [-13.9, -1.6], [-13.9, 1.6], [-13.4, 4.0], [-11.6, 3.6]], { ...fo, rays: 14 });
  // spiny then soft dorsal fin
  fin(P, [8.2, -4.4], [0.0, -5.5], [[7.4, -5.8], [6.0, -6.9], [4.4, -7.3], [2.8, -7.4], [1.0, -7.2], [0.0, -6.8]], { ...fo, rays: 11, rw: 0.1, ra: 0.45, a2: 0.95 });
  fin(P, [0.4, -5.5], [-8.6, -3.6], [[-1.6, -7.2], [-4.4, -7.7], [-7.0, -6.8], [-8.6, -4.6]], fo);
  fin(P, [-3.0, 4.8], [-8.2, 3.4], [[-4.0, 6.4], [-6.4, 6.8], [-8.4, 4.8]], fo);
  const body = blob([[13.9, 1.3], [13.4, 0.0], [11.6, -2.6], [8, -4.7], [2, -5.7], [-4, -5.2], [-8.4, -3.6], [-10.2, -2.0], [-10.2, 1.8], [-8, 3.4], [-2, 5.0], [4, 5.4], [9, 4.6], [12.2, 3.2], [13.7, 2.1]], 0.9);
  fishBody(P, body, {
    stops: [[0, [92, 72, 48]], [0.4, base], [0.8, [180, 156, 118]], [1, pale]],
    pattern: (Q) => {
      Q.tex(null, 'blotch', dark, { s: 9, lo: 0.5, hi: 0.85, a: 0.45 });
      Q.tex(null, 'blotch', pale, { s: 11, lo: 0.7, hi: 0.95, a: 0.35 });
      for (const [x, w] of [[7.4, 1.6], [3.4, 1.8], [-0.8, 1.8], [-5.0, 1.6]]) {
        const bar = new Shape().M(x + 0.6, -6).C(x, -2, x + 0.4, 2, x - 0.4, 6).L(x - 0.4 - w, 6).C(x + 0.4 - w, 2, x - w, -2, x + 0.6 - w, -6).Z();
        airbrush(Q, bar, dark, 0.22, 0.6);
      }
      spots(Q, [8, -3, 13, 2], 16, 0.1, 0.18, [40, 28, 20], 0.7);
      // a dark saddle before the tail
      decal(Q, oval(-8.8, -2.6, 1.2, 0.9), [30, 22, 16], 0.75);
    },
    scales: { s: 0.5, a: 0.28, belly: 0.3 }, sheen: 0.14, h: 0.74, in: 0.3,
  });
  // operculum with flat spines, the lip line, eye stripe
  gill(P, new Shape().M(7.4, -3.8).C(6.2, -1.6, 6.4, 1.6, 7.8, 3.8), { w: 0.2, a: 0.4 });
  P.seam(new Shape().M(6.4, -0.6).L(5.2, -0.2).M(6.3, 0.6).L(5.0, 1.2), { w: 0.14, a: 0.35 });
  const lip = new Shape().M(13.95, 1.25).C(12.6, 2.1, 10.4, 2.4, 8.8, 1.9);
  mouth(P, lip, { w: 0.22, a: 0.65 });
  stroke(P, new Shape().M(13.8, 0.2).C(12.6, 1.0, 11.0, 1.2, 9.8, 1.4), [220, 200, 170], 0.18, 0.5);
  stroke(P, new Shape().M(12.6, -2.4).L(8.6, -0.6), [40, 30, 22], 0.35, 0.45);
  // pectoral and pelvic
  fin(P, [6.8, 0.6], [6.4, 2.2], [[5.2, 0.4], [3.0, 0.8], [2.0, 2.0], [3.4, 3.0]], { ...fo, a: 0.9, a2: 0.75, h: 0.8, rays: 10 });
  fin(P, [6.4, 4.9], [5.0, 5.2], [[5.8, 6.6], [4.4, 7.6], [3.8, 6.0]], { ...fo, h: 0.6, rays: 5 });
  fishEye(P, 10.6, -1.6, 0.8, { iris: [170, 140, 90], pupil: 0.55 });
});
// ===== zone 2, twilight (500–1200 m): silver, red and black bodies, photophores in emissive (face right)

// lanternfish: blunt head, big eye, rows of blue photophores along the belly
def('lanterne', 9, 4, (P) => {
  const cy = [70, 200, 255];
  fin(P, [-2.85, -0.38], [-2.85, 0.38], [[-3.4, -0.9], [-4.4, -1.6], [-3.9, -0.4], [-3.6, 0.0], [-3.9, 0.4], [-4.4, 1.6], [-3.4, 0.9]], { c: [60, 66, 82], c2: [90, 100, 120], a: 0.9, a2: 0.55, rays: 8, rw: 0.04, t: 0.6 });
  fin(P, [0.8, -1.15], [-0.8, -1.05], [[0.4, -1.7], [-0.6, -1.75], [-1.1, -1.2]], { c: [60, 66, 82], c2: [100, 110, 130], a: 0.85, a2: 0.5, rays: 6, rw: 0.04 });
  fin(P, [-0.6, 1.05], [-2.2, 0.62], [[-1.2, 1.55], [-2.2, 1.3]], { c: [70, 76, 92], c2: [100, 110, 130], a: 0.8, a2: 0.5 });
  const body = blob([[4.35, 0.25], [4.0, -0.75], [2.6, -1.25], [0.6, -1.28], [-1.4, -1.0], [-2.85, -0.42], [-2.85, 0.42], [-1.4, 0.82], [0.6, 1.18], [2.6, 1.2], [3.9, 0.9]], 0.9);
  fishBody(P, body, {
    stops: [[0, [34, 38, 52]], [0.35, [92, 102, 124]], [0.6, [150, 160, 180]], [1, [96, 104, 120]]],
    pattern: (Q) => {
      if (Q.A.createConicGradient) { const cg = Q.A.createConicGradient(0.5, 1, 0); [[0, [120, 200, 255]], [0.33, [200, 140, 255]], [0.66, [120, 255, 220]], [1, [120, 200, 255]]].forEach(([t, c]) => cg.addColorStop(t, css(c, 0.22))); Q.A.fillStyle = cg; Q.A.fillRect(-4, -2, 9, 4); }
    },
    scales: { s: 0.4, a: 0.3, c: [10, 14, 22] }, sheen: 0.25, h: 0.7,
  });
  gill(P, new Shape().M(2.7, -0.9).Q(2.3, 0.1, 2.7, 1.0), { w: 0.08, a: 0.35 });
  mouth(P, new Shape().M(4.35, 0.3).Q(3.6, 0.65, 2.9, 0.55), { w: 0.08 });
  // photophores: a ventral row, a lateral row, a few on the head
  for (let i = 0; i < 9; i++) photophore(P, 3.0 - i * 0.68, 0.95 - Math.max(0, i - 6) * 0.15, 0.16, cy, { spread: 2.6 });
  for (let i = 0; i < 5; i++) photophore(P, 1.6 - i * 0.85, 0.35 - i * 0.05, 0.13, cy, { spread: 2.5 });
  photophore(P, 3.7, -0.15, 0.14, cy, { spread: 2.2 });
  photophore(P, -2.6, -0.2, 0.12, cy, { spread: 2 });
  fishEye(P, 3.15, -0.25, 0.48, { iris: [120, 130, 150], pupil: 0.66, glow: [40, 160, 200] });
});

// hatchetfish: a thin silver mirror shaped like a hatchet blade, tubular eyes, a keel of photophores
def('poisson_hache', 10, 9, (P) => {
  const { A } = P, bl = [80, 170, 255];
  fin(P, [-2.6, -0.35], [-2.6, 0.35], [[-3.4, -1.1], [-4.8, -1.6], [-4.2, -0.2], [-4.2, 0.2], [-4.8, 1.6], [-3.4, 1.1]], { c: [150, 160, 176], c2: [190, 200, 214], a: 0.7, a2: 0.35, rays: 7, rw: 0.04, t: 0.6 });
  fin(P, [-0.6, -1.95], [-1.9, -1.4], [[-0.9, -2.8], [-1.6, -2.7], [-2.2, -1.7]], { c: [150, 160, 176], c2: [200, 210, 220], a: 0.7, a2: 0.3, rays: 5, rw: 0.04 });
  // the hatchet: straight back, plunging silver keel
  const body = new Shape().M(4.3, -1.3);
  curveTo(body, [[4.3, -1.3], [3.4, -2.1], [1.6, -2.3], [-0.6, -2.0], [-2.0, -1.3], [-2.75, -0.38]]);
  curveTo(body.L(-2.75, 0.38), [[-2.75, 0.38], [-1.8, 0.9], [-0.6, 2.2], [0.8, 3.4], [2.0, 3.7], [3.4, 2.8], [4.2, 1.2], [4.5, -0.3], [4.3, -1.3]]);
  body.Z();
  fishBody(P, body, {
    stops: [[0, [38, 44, 60]], [0.16, [120, 130, 150]], [0.3, [222, 228, 236]], [0.55, [170, 182, 200]], [0.8, [236, 240, 246]], [1, [180, 190, 206]]],
    pattern: (Q) => {
      // mirror plates: crisp vertical reflections across the flank
      for (const [x, w, a] of [[2.6, 0.6, 0.55], [1.2, 0.35, 0.35], [-0.4, 0.5, 0.3]]) {
        const g = Q.A.createLinearGradient(x - w, 0, x + w, 0);
        g.addColorStop(0, 'rgba(255,255,255,0)'); g.addColorStop(0.5, `rgba(255,255,255,${a})`); g.addColorStop(1, 'rgba(255,255,255,0)');
        Q.A.fillStyle = g; Q.A.fillRect(x - w, -3, 2 * w, 7);
      }
      if (Q.A.createConicGradient) { const cg = Q.A.createConicGradient(1.2, 1.5, 0.6); [[0, [150, 220, 255]], [0.4, [220, 170, 255]], [0.7, [160, 255, 230]], [1, [150, 220, 255]]].forEach(([t, c]) => cg.addColorStop(t, css(c, 0.25))); Q.A.fillStyle = cg; Q.A.fillRect(-3, -3, 8, 7); }
      Q.seam(new Shape().M(3.6, -1.6).L(-2.0, -1.0), { w: 0.12, a: 0.3 });
    },
    sheen: 0.3, h: 0.72, bev: 1.4, in: 0.3,
  });
  // abdominal plates lines
  const pl = new Shape();
  for (let i = 0; i < 6; i++) { const x = 2.8 - i * 0.6; pl.M(x, 0.2 + i * 0.1).Q(x - 0.3, 1.6, x - 0.1, 3.6 - Math.abs(i - 1.5) * 0.4); }
  P.seam(pl, { w: 0.07, a: 0.25, hi: 0.2, clip: body });
  gill(P, new Shape().M(3.3, -1.6).Q(2.6, 0.2, 3.4, 2.6), { w: 0.1, a: 0.3 });
  mouth(P, new Shape().M(4.4, -1.0).L(3.7, -0.4), { w: 0.1 });
  // keel photophores: a bright row along the belly edge, and a group by the tail
  const keel = [[3.8, 2.0], [3.3, 2.75], [2.6, 3.3], [1.9, 3.5], [1.2, 3.3], [0.5, 2.9], [-0.2, 2.35], [-0.9, 1.75], [-1.5, 1.2]];
  for (const [x, y] of keel) photophore(P, x, y - 0.18, 0.18, bl, { spread: 2.1 });
  for (const [x, y] of [[-2.1, 0.55], [-2.45, 0.4]]) photophore(P, x, y, 0.13, bl, { spread: 2 });
  // tubular eye looking up
  P.plate(oval(3.0, -1.6, 0.75, 0.95), [60, 66, 80], { m: 'gun', h: 0.85, bev: 0.3, ao: 0.3, hi: 0.4 });
  fishEye(P, 3.0, -2.0, 0.6, { iris: [190, 196, 200], pupil: 0.7, glow: [80, 150, 200] });
});

// vampire squid: red-black, great blue eyes, ear fins, a webbed cloak of arms trailing back, blue photophores
def('calmar_vampire', 24, 16, (P) => {
  const { A } = P;
  const red = [104, 16, 30], redL = [156, 40, 54], blk = [16, 4, 10], blu = [70, 150, 255];
  // ear fins on the mantle (far one first)
  const finF = new Shape().M(-5.4, -3.0).C(-5.8, -5.6, -7.6, -7.6, -10.0, -7.4).C(-10.8, -5.8, -9.6, -3.8, -7.8, -2.6).Z();
  fishBody(P, finF, { stops: [[0, shade(redL, 0.8)], [1, shade(red, 0.8)]], alpha: 0.92, sheen: 0.12, h: 0.5, bev: 0.8, in: 0.3 });
  // the mantle, apex to the left
  const man = blob([[-0.6, -2.8], [-3.6, -3.9], [-7.4, -3.7], [-10.4, -2.4], [-11.7, 0.0], [-10.4, 2.4], [-7.4, 3.7], [-3.6, 3.9], [-0.6, 2.8], [0.4, 0]], 1);
  fishBody(P, man, {
    stops: [[0, [70, 12, 22]], [0.35, redL], [0.7, red], [1, [60, 10, 20]]],
    pattern: (Q) => { spots(Q, [-11.6, -4, 0, 4], 46, 0.08, 0.22, [40, 4, 12], 0.6); Q.tex(null, 'blotch', [200, 70, 90], { s: 6, lo: 0.7, hi: 0.95, a: 0.25 }); },
    sheen: 0.22, h: 0.72, bev: 2.0, in: 0.3,
  });
  for (const fy of [-2.5, 2.5]) photophore(P, -6.6, fy, 0.42, blu, { spread: 2.6 });
  photophore(P, -11.0, 0, 0.3, blu, { spread: 2.2 });
  // the cloak: an umbrella of webbed arms opening forward
  const cup = new Shape().M(0.6, -2.4).C(2.6, -4.6, 5.6, -6.8, 9.0, -7.2).C(10.4, -7.3, 11.0, -6.6, 10.8, -5.8)
    .C(11.6, -2.6, 11.6, 2.6, 10.8, 5.8).C(11.0, 6.6, 10.4, 7.3, 9.0, 7.2).C(5.6, 6.8, 2.6, 4.6, 0.6, 2.4).Z();
  fishBody(P, cup, { stops: [[0, blk], [0.25, red], [0.5, [124, 26, 40]], [0.75, red], [1, blk]], sheen: 0.14, h: 0.62, bev: 2.4, in: 0.4, inB: 1.0,
    pattern: (Q) => Q.tex(null, 'blotch', [170, 50, 66], { s: 7, lo: 0.65, hi: 0.95, a: 0.3 }) });
  const ridges = new Shape();
  for (const ty of [-6.4, -3.6, -1.2, 1.2, 3.6, 6.4]) ridges.M(1.4, ty * 0.28).C(4.0, ty * 0.75, 7.0, ty * 1.02, 10.4, ty);
  P.seam(ridges, { w: 0.24, a: 0.35, hi: 0.22, clip: cup });
  // the open rim: the black inner face of the web with its pale cirri
  const rim = new Shape().M(11.2, -6.0).C(9.0, -5.0, 8.4, 5.0, 11.2, 6.0).C(12.0, 3.0, 12.0, -3.0, 11.2, -6.0).Z();
  P.recess(rim, blk, { h: 0.4, lo: 0.8 });
  const ci = new Shape();
  for (let i = 0; i < 14; i++) { const t = (i + 0.5) / 14, y = lerp(-5.2, 5.2, t), x = 10.2 + 0.9 * Math.cos((t - 0.5) * Math.PI) * 0.9; ci.M(x, y).Q(x + 0.3, y + 0.1, x + 0.45, y + (y > 0 ? 0.35 : -0.35)); }
  A.save(); A.clip(rim.p); A.strokeStyle = 'rgba(190,120,140,0.45)'; A.lineWidth = 0.1; A.lineCap = 'round'; A.stroke(ci.p); A.restore();
  // arm tips curling out of the web, each with a light
  for (const [tx, ty, cx2, cy2] of [[11.4, -7.0, 12.0, -7.6], [11.9, -3.8, 12.0, -4.4], [11.95, -1.2, 11.98, -1.6], [11.95, 1.2, 11.98, 1.6], [11.9, 3.8, 12.0, 4.4], [11.4, 7.0, 12.0, 7.6]]) {
    pipe(P, new Shape().M(tx - 0.8, ty * 0.92).Q(tx, ty, (tx + cx2) / 2, (ty + cy2) / 2), 0.34, red, { h: 0.6 });
    photophore(P, (tx + cx2) / 2 - 0.15, (ty + cy2) / 2, 0.24, blu, { spread: 2.4 });
  }
  // near ear fin
  const finN = new Shape().M(-5.4, 3.0).C(-5.8, 5.6, -7.6, 7.6, -10.0, 7.4).C(-10.8, 5.8, -9.6, 3.8, -7.8, 2.6).Z();
  fishBody(P, finN, { stops: [[0, redL], [1, red]], alpha: 0.94, sheen: 0.12, h: 0.6, bev: 0.8, in: 0.3 });
  // the great eye
  fishEye(P, -0.6, -0.5, 1.3, { iris: [60, 120, 200], pupil: 0.5, sr: 1.35, sa: 0.5, glow: [40, 110, 220], px: 0.1 });
});

// crown jelly (Atolla): deep red disc with a coronal groove, lappets, a ring of blue lights, long tentacles
def('meduse_couronne', 18, 18, (P) => {
  const { A, E } = P;
  const red = [150, 22, 34], redD = [80, 8, 18], blu = [60, 150, 255];
  // tentacles, one of them hypertrophied and long
  const tn = new Shape();
  for (let i = 0; i < 20; i++) {
    const t = i / 19, x = lerp(-7.4, 7.4, t), y0 = -0.8 + Math.abs(t - 0.5) * 0.6, l = lerp(4.0, 7.0, P.rng());
    tn.M(x, y0).Q(x + Math.sin(i * 1.3) * 0.8, y0 + l * 0.5, x + Math.sin(i * 0.7) * 1.3, y0 + l);
  }
  for (const c of [A, E]) { c.save(); c.lineCap = 'round'; c.strokeStyle = c === A ? 'rgba(190,60,80,0.55)' : 'rgba(80,20,60,0.5)'; c.lineWidth = 0.14; c.stroke(tn.p); c.restore(); }
  const long = path([[1.0, -0.4], [1.6, 2.6], [0.4, 5.4], [1.8, 7.6], [3.2, 8.8]]);
  pipe(P, long, 0.36, [200, 70, 90], { h: 0.55, ao: 0, a: 0.8 });
  // lappets: a scalloped skirt below the groove
  const sk = new Shape().M(-8.4, -2.4);
  const nL = 16;
  for (let i = 0; i < nL; i++) { const x0 = lerp(-8.4, 8.4, i / nL), x1 = lerp(-8.4, 8.4, (i + 1) / nL), yy = -0.4 + Math.pow(Math.abs((x0 + x1) / 16.8), 2) * -0.6; sk.Q((x0 + x1) / 2, yy + 1.4, x1, -2.2 + Math.pow(Math.abs(x1 / 8.4), 2) * -0.4); }
  sk.L(8.4, -3.0).L(-8.4, -3.0).Z();
  jelly(P, sk, { c: red, c0: [180, 40, 60], a0: 0.62, a1: 0.85, rb: 0.5, ra: 0.4, rim: [255, 120, 140], gloss: 0.15, h: 0.55, bev: 0.8 });
  // the bell: a low crowned disc
  const bell = new Shape().M(-8.4, -2.6).C(-8.6, -5.2, -6.4, -6.6, -3.6, -6.9).C(-2.4, -8.6, 2.4, -8.6, 3.6, -6.9).C(6.4, -6.6, 8.6, -5.2, 8.4, -2.6).C(4.0, -1.6, -4.0, -1.6, -8.4, -2.6).Z();
  jelly(P, bell, { c: red, c0: [196, 50, 70], c1: redD, a0: 0.7, a1: 0.9, rb: 0.7, ra: 0.4, rim: [255, 140, 160], gloss: 0.3, gs: 0.3, h: 0.7, bev: 2.2, edge: 0.35, glow: [140, 30, 120], ga: 0.3, gb: 0.6 });
  // radial pedalia ridges on the crown
  const rd = new Shape();
  for (let i = 0; i < 14; i++) { const t = (i + 0.5) / 14, x = lerp(-8.0, 8.0, t); rd.M(x * 0.42, -7.4 + Math.abs(t - 0.5) * 1.4).Q(x * 0.85, -5.2, x, -2.6 + Math.abs(t - 0.5) * -0.4); }
  P.seam(rd, { w: 0.18, a: 0.35, hi: 0.18, clip: bell });
  // the coronal groove and its ring of blue lights
  const grv = new Shape().M(-8.2, -3.6).C(-4, -2.5, 4, -2.5, 8.2, -3.6);
  P.seam(grv, { w: 0.3, a: 0.55, hi: 0.2 });
  for (let i = 0; i < 15; i++) { const t = (i + 0.5) / 15, x = lerp(-7.8, 7.8, t), y = -3.4 + 0.75 * Math.sin(t * Math.PI); dot(P, x, y, 0.55, i % 3 ? blu : [140, 110, 255], 0.95, { aa: 0.6 }); }
  // the stomach, dark violet, glowing faintly through the disc
  const st = oval(0, -5.2, 2.6, 1.3);
  A.save(); A.globalCompositeOperation = 'source-atop'; A.fillStyle = 'rgba(40,6,40,0.55)'; A.fill(st.p); A.restore();
  dot(P, 0, -5.3, 2.6, [120, 30, 140], 0.45, { albedo: false });
});

// siphonophore: the head (float and swimming bells) and a repeating stem segment; the stem runs along y = 0
// (it leaves the head at x = -5; segments are 8 wide edge to edge: space them 7.5–8)
def('siphono_tete', 10, 10, (P) => {
  const { E } = P;
  const gl = [120, 230, 255], vi = [180, 120, 255];
  // stem leaving to the left
  bioline(P, line([[-5, 0], [-1, 0]]), shade(gl, 0.7), 0.3, 0.8, { over: true, aa: 0.45 });
  // nectophores: translucent swimming bells stacked behind the float
  for (const [x, y, r, rot] of [[-2.4, -1.9, 1.7, -0.4], [-2.4, 1.9, 1.7, 0.4], [-0.6, -2.4, 1.9, -0.3], [-0.6, 2.4, 1.9, 0.3], [1.2, -1.8, 1.8, -0.2], [1.2, 1.8, 1.8, 0.2]]) {
    const b = new Shape().M(x + r * 1.1, y).C(x + r * 0.9, y - r * 1.0, x - r * 0.9, y - r * 1.0, x - r * 1.1, y).C(x - r * 0.9, y + r * 1.0, x + r * 0.9, y + r * 1.0, x + r * 1.1, y).Z();
    P.save(); P.translate(x, y); P.rotate(rot); P.translate(-x, -y);
    jelly(P, b, { c: [170, 210, 240], a0: 0.12, a1: 0.42, rb: 0.3, ra: 0.6, gloss: 0.3, h: 0.6, bev: 0.8, glow: gl, ga: 0.3, gb: 0.3 });
    const ost = oval(x + r * 0.55, y, r * 0.3, r * 0.55);
    P.A.save(); P.A.globalCompositeOperation = 'source-atop'; P.A.fillStyle = 'rgba(20,40,60,0.35)'; P.A.fill(ost.p); P.A.restore();
    P.restore();
  }
  // the gas float at the front, with a glowing apical spot
  const fl = blob([[4.6, 0], [4.0, -1.2], [2.6, -1.5], [1.8, 0], [2.6, 1.5], [4.0, 1.2]]);
  jelly(P, fl, { c: [220, 160, 220], a0: 0.35, a1: 0.65, rb: 0.3, ra: 0.6, gloss: 0.4, h: 0.75, bev: 0.8, glow: vi, ga: 0.4, gb: 0.4 });
  dot(P, 4.2, -0.2, 1.1, [255, 150, 255], 1, { over: true });
  dot(P, 4.2, -0.2, 0.45, [255, 255, 255], 1, { over: true });
});

def('siphono_seg', 8, 8, (P) => {
  const { A, E } = P;
  const gl = [120, 230, 255], or = [255, 140, 90];
  // the stem, glowing faintly, edge to edge
  const stem = rrect(-4.0, -0.13, 8.0, 0.26, 0.13);
  jelly(P, stem, { c: [170, 200, 230], a0: 0.22, a1: 0.38, rb: 0.06, gloss: 0, h: 0.6, bev: 0.1 });
  bioline(P, line([[-4, 0], [4, 0]]), shade(gl, 0.5), 0.12, 0.8, { aa: 0.25 });
  // a leaf-like bract above, a feeding polyp and its tentacle below
  const br = new Shape().M(1.0, -0.15).C(2.0, -0.9, 1.9, -2.4, 0.6, -3.1).C(-0.2, -3.4, -1.2, -2.8, -1.5, -1.8).C(-1.6, -1.0, -1.3, -0.4, -0.8, -0.15).Z();
  jelly(P, br, { c: [180, 220, 250], a0: 0.12, a1: 0.38, rb: 0.3, ra: 0.6, gloss: 0.35, h: 0.6, bev: 0.7, glow: gl, ga: 0.25, gb: 0.3 });
  bioline(P, new Shape().M(0, -0.4).Q(0.2, -2.0, -0.4, -3.2), gl, 0.12, 0.6, { over: true, aa: 0.5 });
  const gz = new Shape().M(-0.6, 0.2).C(-0.2, 1.0, 0.2, 2.0, -0.1, 2.8).C(-0.6, 3.0, -1.2, 2.4, -1.2, 1.6).C(-1.2, 1.0, -1.0, 0.5, -0.6, 0.2).Z();
  jelly(P, gz, { c: or, a0: 0.45, a1: 0.7, rb: 0.2, ra: 0.5, gloss: 0.3, h: 0.6, bev: 0.4 });
  // the tentacle with its luminous lures (tentilla)
  const tp = [[0.6, 0.2], [1.2, 1.4], [0.8, 2.6], [1.4, 3.8]];
  for (const c of [A, E]) { c.save(); c.lineCap = 'round'; c.strokeStyle = c === A ? 'rgba(230,220,240,0.6)' : css(gl, 0.4); c.lineWidth = 0.1; c.stroke(path(tp).p); c.restore(); }
  for (const [x, y] of [[1.1, 1.2], [0.85, 2.4], [1.35, 3.6]]) { dot(P, x + 0.4, y, 0.5, gl, 1, { over: true }); }
  dot(P, -0.6, 2.5, 0.45, or, 0.8, { over: true });
});

// goblin shark: flabby pink body, a long flat blade of a snout, the jaws slung forward with nail-like teeth
def('requin_lutin', 54, 16, (P) => {
  const pink = [206, 156, 156], pinkD = [150, 104, 112], blueG = [130, 140, 160];
  const fo = { c: blueG, c2: [160, 170, 190], a: 0.96, a2: 0.85, h: 0.5, bev: 0.7 };
  // long caudal fin with almost no lower lobe
  fin(P, [-16.0, -1.4], [-16.0, 1.2], [[-19.0, -2.6], [-23.4, -3.8], [-26.8, -3.4], [-26.4, -1.6], [-24.4, 0.6], [-21.0, 1.8], [-18.6, 2.4]], { ...fo, t: 0.9 });
  fin(P, [-4.0, -4.0], [-8.4, -3.2], [[-5.2, -5.6], [-7.2, -6.0], [-9.0, -3.6]], fo);
  fin(P, [-10.0, -2.6], [-13.0, -1.9], [[-10.8, -4.0], [-12.4, -4.2], [-13.6, -2.0]], fo);
  fin(P, [-9.4, 2.4], [-13.0, 1.7], [[-10.6, 4.0], [-12.6, 4.2], [-13.8, 2.0]], fo);
  // the protruded lower jaw, slung forward under the snout
  const jaw = new Shape().M(19.8, 1.8).C(21.6, 2.6, 22.4, 4.6, 21.6, 5.8).C(19.4, 6.0, 16.4, 5.0, 14.6, 3.8).Z();
  fishBody(P, jaw, { stops: [[0, [160, 100, 110]], [1, [220, 170, 170]]], sheen: 0.1, h: 0.62, bev: 0.8, in: 0.25 });
  const gum = new Shape().M(20.8, 2.6).C(21.4, 3.6, 21.2, 4.6, 20.4, 4.9).C(18.8, 4.6, 17.0, 4.0, 15.6, 3.4).Z();
  P.recess(gum, [90, 30, 44], { h: 0.5, lo: 0.6 });
  teeth(P, [[20.6, 4.4], [18.6, 4.2], [16.2, 3.6]], 12, 0.7, 0.16, -1, { vary: 0.4, lean: 0.25, c: [236, 230, 216] });
  // body
  const body = blob([[20.0, -0.8], [17.0, -2.4], [12.0, -3.7], [4.0, -4.3], [-4.0, -4.0], [-10.0, -2.8], [-15.0, -1.6], [-16.6, -1.2], [-16.6, 1.0], [-15.0, 1.5], [-10.0, 2.6], [-4.0, 3.8], [4.0, 4.2], [12.0, 3.6], [16.6, 2.8], [19.8, 1.6]], 0.9);
  fishBody(P, body, {
    stops: [[0, [176, 136, 140]], [0.4, pink], [0.75, [226, 186, 182]], [1, [214, 176, 176]]],
    pattern: (Q) => { Q.tex(null, 'blotch', [180, 110, 120], { s: 10, lo: 0.5, hi: 0.9, a: 0.4 }); Q.tex(null, 'blotch', [240, 210, 205], { s: 6, lo: 0.75, hi: 0.95, a: 0.3 }); },
    sheen: 0.2, h: 0.7, bev: 3.0, in: 0.25, inB: 1.0,
  });
  // the blade-like snout
  const sn = new Shape().M(17.4, -2.4).C(20.6, -2.6, 24.4, -2.2, 26.6, -1.5).C(26.9, -1.2, 26.6, -0.8, 26.0, -0.7).C(23.6, -0.4, 20.4, -0.2, 18.4, 0.6).Z();
  fishBody(P, sn, { stops: [[0, [190, 146, 150]], [1, [232, 196, 194]]], sheen: 0.3, h: 0.74, bev: 0.6, in: 0.2 });
  P.tex(sn, 'grain', [140, 90, 100], { s: 3, lo: 0.7, hi: 0.95, a: 0.4 });
  spots(P, [18, -2.4, 26, -0.6], 14, 0.05, 0.1, [120, 70, 80], 0.6);
  // gill slits, the upper jaw line, a small eye
  const gs = new Shape();
  for (let i = 0; i < 5; i++) { const x = 12.6 - i * 0.9; gs.M(x + 0.2, -1.4).Q(x - 0.3, 0.4, x + 0.1, 2.2); }
  P.seam(gs, { w: 0.16, a: 0.45, hi: 0.2, clip: body });
  mouth(P, new Shape().M(19.6, 1.2).C(18.4, 2.2, 16.6, 2.6, 15.0, 2.6), { w: 0.18 });
  teeth(P, [[19.2, 1.5], [17.4, 2.3], [15.6, 2.6]], 9, 0.55, 0.14, 1, { vary: 0.4, lean: -0.2, c: [236, 230, 216] });
  fin(P, [10.0, 2.6], [7.0, 3.4], [[8.4, 5.0], [6.0, 6.2], [5.4, 4.6]], { ...fo, h: 0.62 });
  fishEye(P, 16.4, -1.4, 0.42, { iris: [40, 50, 60], pupil: 0.8, sr: 1.6, glow: [60, 120, 160] });
});
// ===== zone 3, the abyss (1200–2500 m): dark, translucent bodies, crisp bioluminescence (face right)

// deep-sea red shrimp, translucent, with blue photophores; schooling
def('crevette', 6, 3, (P) => {
  const { A } = P;
  const red = [204, 44, 44], redL = [250, 140, 120], bl = [90, 170, 255];
  // long antennae sweeping back over the body
  const an = new Shape().M(2.4, -0.55).C(1.0, -1.45, -1.2, -1.45, -2.95, -1.2).M(2.3, -0.45).C(0.8, -1.15, -1.0, -1.0, -2.7, -0.7);
  stroke(P, an, [240, 150, 140], 0.03, 0.6, { op: 'source-over' });
  // legs and swimmerets
  const lg = new Shape();
  for (let i = 0; i < 5; i++) { const x = 1.9 - i * 0.32; lg.M(x, 0.25).Q(x + 0.1, 0.8, x - 0.2, 1.2); }
  for (let i = 0; i < 4; i++) { const x = 0.2 - i * 0.55; lg.M(x, 0.35).L(x - 0.25, 0.85); }
  stroke(P, lg, [236, 120, 110], 0.035, 0.6, { op: 'source-over' });
  // tail fan
  const fan = new Shape().M(-1.9, -0.1).L(-2.9, -0.65).Q(-3.0, 0.0, -2.9, 0.62).L(-1.9, 0.25).Z();
  jelly(P, fan, { c: red, a0: 0.55, a1: 0.8, rb: 0.1, gloss: 0, h: 0.5, bev: 0.2 });
  // abdomen segments, then the carapace with its rostrum
  for (let i = 5; i >= 0; i--) {
    const x = -1.9 + i * 0.46, hgt = lerp(0.62, 1.15, i / 5), y = 0.12 - i * 0.04;
    const sg = new Shape().M(x + 0.52, y - hgt / 2).Q(x + 0.2, y - hgt / 2 - 0.1, x - 0.06, y - hgt / 2 + 0.05).L(x - 0.06, y + hgt / 2).Q(x + 0.3, y + hgt / 2 + 0.06, x + 0.52, y + hgt / 2 - 0.08).Z();
    jelly(P, sg, { c: red, c0: redL, a0: 0.7, a1: 0.9, rb: 0.08, ra: 0.5, gloss: 0.3, gs: 0.6, h: 0.6, bev: 0.25 });
  }
  const cp = new Shape().M(2.5, -0.45).L(2.98, -0.72).L(2.6, -0.2).C(2.6, 0.2, 2.2, 0.45, 1.6, 0.48).L(0.75, 0.5).C(0.55, 0.0, 0.6, -0.6, 0.85, -0.82).C(1.4, -0.95, 2.1, -0.8, 2.5, -0.45).Z();
  jelly(P, cp, { c: red, c0: redL, a0: 0.72, a1: 0.92, rb: 0.1, ra: 0.5, gloss: 0.35, gs: 0.5, h: 0.65, bev: 0.35 });
  for (let i = 0; i < 5; i++) photophore(P, 1.8 - i * 0.72, 0.42 - Math.max(0, i - 2) * 0.03, 0.08, bl, { spread: 2.6 });
  photophore(P, 2.15, -0.25, 0.09, bl, { spread: 2.8 });
  fishEye(P, 2.3, -0.4, 0.17, { iris: [30, 30, 34], pupil: 0.8, sr: 1.2, sa: 0.2, glow: [255, 120, 80] });
});

// anglerfish: a dark globe of a body, an enormous mouth full of needle teeth, the lure glowing above
// (esca centre [11.4, -7.6] from the sprite centre, radius 0.9; the gape opens around [7, 1.8])
def('baudroie', 28, 22, (P) => {
  const { A, E } = P;
  const skin = [40, 32, 34], skinL = [74, 60, 60], lure = [130, 255, 230];
  // tail and rear fins
  fin(P, [-8.6, -1.6], [-8.6, 2.2], [[-10.6, -3.0], [-13.4, -3.4], [-13.8, 0.4], [-13.2, 4.2], [-10.6, 3.8]], { c: [44, 36, 38], c2: [70, 58, 60], a: 0.97, a2: 0.8, rays: 10, rw: 0.1, ra: 0.4 });
  fin(P, [-5.2, -6.4], [-8.0, -3.6], [[-6.6, -7.6], [-8.4, -6.8], [-9.0, -4.4]], { c: [44, 36, 38], c2: [70, 58, 60], a: 0.95, a2: 0.75, rays: 6, rw: 0.1 });
  fin(P, [-5.0, 7.6], [-7.8, 5.0], [[-6.6, 8.8], [-8.6, 7.6], [-9.0, 5.6]], { c: [44, 36, 38], c2: [70, 58, 60], a: 0.95, a2: 0.75, rays: 6, rw: 0.1 });
  // the body
  const body = blob([[6.0, -5.4], [2.6, -7.6], [-2.0, -8.2], [-6.4, -6.6], [-9.2, -2.8], [-9.4, 2.0], [-7.4, 6.4], [-3.2, 9.0], [1.8, 9.4], [6.6, 8.0], [10.2, 5.0], [11.8, 1.6], [11.0, 0.4], [9.6, -1.4]], 1);
  fishBody(P, body, {
    stops: [[0, [30, 24, 26]], [0.4, skin], [0.8, [52, 42, 44]], [1, [36, 28, 30]]],
    pattern: (Q) => {
      Q.tex(null, 'blotch', [90, 74, 72], { s: 10, lo: 0.6, hi: 0.95, a: 0.35 });
      Q.tex(null, 'cell', [16, 12, 14], { s: 4, lo: 0.2, hi: 0.6, a: 0.35 });
      spots(Q, [-9, -8, 8, 9], 30, 0.08, 0.16, [150, 130, 130], 0.5);
    },
    sheen: 0.1, h: 0.74, bev: 5.0, in: 0.4, inB: 1.6, hi: 0.2,
  });
  P.texR(body, 'cell', { s: 4, lo: 0.6, hi: 0.1, a: 0.25 });
  // lateral line pores
  for (let i = 0; i < 9; i++) { const t = i / 8, x = lerp(-7.6, 3.4, t), y = -1.6 + Math.sin(t * 3) * 0.8; P.A.fillStyle = 'rgba(170,150,150,0.55)'; P.A.beginPath(); P.A.arc(x, y, 0.16, 0, TAU); P.A.fill(); }
  // the open mouth: a dark cavity between the upper jaw and the jutting lower jaw
  const cav = new Shape().M(10.2, -1.2).C(6.6, -0.4, 3.2, 1.6, 2.4, 3.6).C(4.8, 4.2, 8.4, 3.6, 11.6, 1.8).Z();
  P.recess(cav, [24, 6, 10], { h: 0.35, lo: 0.8 });
  P.A.save(); P.A.clip(cav.p); P.A.fillStyle = 'rgba(80,14,24,0.6)'; P.A.beginPath(); P.A.ellipse(5.4, 2.8, 2.6, 1.0, -0.3, 0, TAU); P.A.fill(); P.A.restore();
  const lowJ = new Shape().M(2.6, 3.6).C(5.6, 4.6, 9.4, 3.8, 11.9, 1.6).C(12.4, 2.6, 11.8, 4.6, 10.2, 5.6).C(7.4, 7.0, 4.0, 6.4, 2.6, 3.6).Z();
  fishBody(P, lowJ, { stops: [[0, [56, 46, 48]], [1, [30, 24, 26]]], sheen: 0.12, h: 0.78, bev: 1.2, in: 0.3 });
  // needle teeth: long fangs along both jaws, glassy
  teeth(P, [[10.0, -1.1], [7.6, -0.4], [5.2, 0.6], [3.4, 2.0]], 9, 1.9, 0.26, 1, { vary: 0.5, lean: -0.15, c: [222, 220, 210], tipA: 0.5, a: 0.92 });
  teeth(P, [[11.5, 1.9], [9.0, 3.4], [6.4, 3.9], [3.6, 3.7]], 10, 2.2, 0.28, -1, { vary: 0.5, lean: 0.2, c: [226, 224, 214], tipA: 0.5, a: 0.92 });
  // the upper lip / snout over the cavity
  const up = new Shape().M(10.4, -1.3).C(7.4, -0.8, 4.6, 0.4, 3.0, 2.2).C(3.4, 0.0, 5.4, -2.2, 8.6, -2.6).C(9.8, -2.6, 10.6, -2.0, 10.4, -1.3).Z();
  fishBody(P, up, { stops: [[0, skinL], [1, skin]], sheen: 0.15, h: 0.8, bev: 0.8, in: 0.25 });
  // the illicium: a filament rising from the forehead, arching forward
  const il = new Shape().M(4.2, -6.4).C(5.4, -10.0, 9.6, -10.6, 11.2, -8.2);
  pipe(P, il, 0.42, [70, 58, 58], { h: 0.6 });
  // the esca: a glowing bulb with fine filaments
  const ex = 11.4, ey = -7.6;
  dot(P, ex, ey, 2.6, lure, 0.45, { albedo: false });
  const esca = circ(ex, ey, 0.9);
  P.plate(esca, [220, 255, 240], { m: 'glass', h: 0.8, bev: 0.5, ao: 0.3, hi: 0.6, lo: 0.1 });
  P.glow(esca, lure, { core: 0.8, cb: 0.9, h: 0.8, aw: 0.7 });
  dot(P, ex + 0.1, ey - 0.1, 0.7, [255, 255, 255], 1);
  const fil = new Shape();
  for (let i = 0; i < 5; i++) { const a = rad(30 + i * 25); fil.M(ex + Math.cos(a) * 0.8, ey + Math.sin(a) * 0.8).Q(ex + Math.cos(a) * 1.6, ey + Math.sin(a) * 1.4 + 0.4, ex + Math.cos(a + 0.3) * 2.2, ey + Math.sin(a + 0.3) * 2.0 + 0.7); }
  bioline(P, fil, lure, 0.12, 0.8, { aa: 0.8 });
  // pectoral fin and the tiny eye
  fin(P, [-1.6, 2.0], [-1.4, 3.8], [[-3.0, 1.8], [-4.6, 2.6], [-4.4, 4.2], [-2.8, 4.6]], { c: [56, 46, 48], c2: [90, 76, 76], a: 0.95, a2: 0.75, rays: 7, rw: 0.08, h: 0.8 });
  fishEye(P, 5.0, -3.6, 0.5, { iris: [60, 70, 70], pupil: 0.7, sr: 1.6, sa: 0.5, glow: [60, 140, 130] });
});

// black dragonfish: fanged jaws, a red light behind the eye, a glowing chin barbel; the body chains behind
// (neck tube 3.6 tall on y = 0 at x = -7; head → first segment ≈ 9.5, segment → segment ≈ 5.5–6; red light [2, -0.6],
// barbel lure [0, 3.1])
const DRAGON = { blk: [18, 16, 24], sheen: [70, 60, 120], ph: [130, 110, 255], red: [255, 50, 40], lure: [140, 230, 255] };

function dragonBody(P, sh, h) {
  fishBody(P, sh, {
    stops: [[0, [10, 10, 16]], [0.3, [34, 30, 46]], [0.7, DRAGON.blk], [1, [8, 8, 12]]],
    pattern: (Q) => {
      Q.tex(null, 'blotch', DRAGON.sheen, { s: 5, lo: 0.6, hi: 0.95, a: 0.3 });
      if (Q.A.createConicGradient) { const cg = Q.A.createConicGradient(0, 0, -h); [[0, [80, 120, 255]], [0.5, [180, 80, 255]], [1, [80, 120, 255]]].forEach(([t, c]) => cg.addColorStop(t, css(c, 0.12))); Q.A.fillStyle = cg; Q.A.fillRect(-8, -4, 16, 8); }
    },
    sheen: 0.18, h: 0.66, bev: h * 0.45, in: 0.4, hi: 0.2, lo: 0.1,
  });
}

def('dragon_tete', 14, 8, (P) => {
  const D = DRAGON;
  // the neck matches the segment: a 3.6-unit tube centred on y = 0 at the left edge
  const head = new Shape().M(-7.0, -1.8);
  curveTo(head, [[-7.0, -1.8], [-3.0, -2.1], [0.6, -2.5], [3.6, -2.3], [5.6, -1.4], [6.6, -0.5]]);
  head.L(1.6, 0.6);
  curveTo(head, [[1.6, 0.6], [5.0, 1.1], [6.4, 1.5], [5.4, 2.4], [2.4, 2.4], [-1.0, 2.1], [-4.0, 1.9], [-7.0, 1.8]]);
  head.Q(-7.6, 0, -7.0, -1.8).Z();
  dragonBody(P, head, 4.4);
  // gape and fangs
  P.recess(new Shape().M(6.4, -0.4).C(4.6, 0.0, 2.8, 0.4, 1.4, 0.7).C(3.0, 1.0, 4.8, 1.2, 6.2, 1.4).Z(), [30, 6, 20], { h: 0.4, lo: 0.7 });
  teeth(P, [[6.2, -0.4], [4.4, 0.0], [2.4, 0.5]], 6, 0.85, 0.16, 1, { vary: 0.5, lean: -0.1, c: [220, 220, 230], tipA: 0.4 });
  teeth(P, [[6.1, 1.4], [4.2, 1.2], [2.4, 0.9]], 5, 0.8, 0.15, -1, { vary: 0.5, lean: 0.1, c: [220, 220, 230], tipA: 0.4 });
  gill(P, new Shape().M(0.2, -1.8).Q(-0.6, 0.2, 0.0, 1.9), { w: 0.12, a: 0.4 });
  // ventral photophores continuing along the body
  for (let i = 0; i < 8; i++) photophore(P, -0.4 - i * 0.85, 1.35, 0.13, D.ph, { spread: 2.2 });
  // the red light behind the eye and the eye itself
  photophore(P, 2.0, -0.6, 0.38, D.red, { spread: 2.0, cup: [30, 6, 10] });
  fishEye(P, 3.5, -1.0, 0.55, { iris: [60, 70, 90], pupil: 0.7, sr: 1.4, sa: 0.5, glow: [60, 110, 200] });
  // the chin barbel with its luminous bulb
  const bb = path([[3.4, 2.0], [2.8, 2.9], [1.4, 3.3], [0.2, 3.1]]);
  bioline(P, bb, shade(D.lure, 0.5), 0.14, 0.7, { aa: 0.5 });
  pipe(P, bb, 0.14, [40, 40, 60], { h: 0.5, ao: 0, occ: false });
  dot(P, 0.0, 3.1, 1.2, D.lure, 0.6, { albedo: false });
  P.glow(circ(0.0, 3.1, 0.42), D.lure, { core: 0.8, h: 0.6, aw: 0.7 });
});

def('dragon_seg', 8, 6, (P) => {
  const D = DRAGON;
  // a capsule: overlapping segments hide their round ends
  const sg = rrect(-4.0, -1.8, 8.0, 3.6, 1.8);
  dragonBody(P, sg, 3.6);
  // faint myomere chevrons, a ventral row of photophores, a thin dorsal fringe
  const my = new Shape();
  for (let x = -3; x <= 3; x += 1.5) my.M(x + 0.4, -1.7).L(x - 0.3, 0).L(x + 0.4, 1.7);
  P.seam(my, { w: 0.1, a: 0.3, hi: 0.08, clip: sg });
  for (let i = 0; i < 5; i++) photophore(P, -3.2 + i * 1.6, 1.3, 0.13, D.ph, { spread: 2.2 });
  for (let i = 0; i < 3; i++) photophore(P, -2.4 + i * 2.4, 0.45, 0.09, shade(D.ph, 0.8), { spread: 2 });
});

// giant isopod crawling: armoured pale plates, compound eyes, many legs; stands on y = +4 (pivot 0.9)
def('isopode', 18, 10, (P) => {
  const { A } = P;
  const sh = [196, 178, 170], shD = [130, 112, 110], legC = [180, 160, 150];
  // legs: seven pairs, the far ones darker, all reaching the ground at y = 4
  const legs = (far) => {
    for (let i = 0; i < 7; i++) {
      const x0 = 5.0 - i * 1.55 + (far ? -0.5 : 0), sgn = i < 3 ? 1 : -1;
      const kx = x0 + sgn * 0.9, ky = 2.4 + (far ? -0.2 : 0), fx = x0 + sgn * 1.4, fy = 3.95;
      pipe(P, line([[x0, 1.0], [kx, ky]]), far ? 0.42 : 0.5, far ? shade(legC, 0.6) : legC, { h: 0.55, ao: 0 });
      pipe(P, line([[kx, ky], [fx, fy]]), far ? 0.32 : 0.38, far ? shade(legC, 0.55) : shade(legC, 0.9), { h: 0.5, ao: 0 });
    }
  };
  legs(true);
  // uropods and the tail plate
  const ur = new Shape().M(-6.4, 0.2).C(-7.8, 0.4, -8.8, 1.2, -8.9, 2.0).C(-8.0, 1.8, -7.0, 1.4, -6.2, 1.2).Z();
  P.plate(ur, shade(sh, 0.85), { m: 'chitin', h: 0.5, bev: 0.3, hi: 0.4, lo: 0.3, ao: 0.2 });
  // the body: a long low dome of overlapping plates
  const body = new Shape().M(7.6, 1.2);
  curveTo(body, [[7.6, 1.2], [7.8, -0.8], [6.6, -2.6], [4.0, -3.5], [0, -3.8], [-4.0, -3.4], [-6.6, -2.4], [-8.0, -0.6], [-8.2, 1.0]]);
  body.Q(0, 2.1, 7.6, 1.2).Z();
  P.plate(body, sh, { m: 'chitin', h: 0.75, bev: 2.0, edge: 0.35, gloss: 0.3, gs: 0.5, hi: 0.5, lo: 0.3 });
  P.tex(body, 'blotch', [170, 140, 150], { s: 6, lo: 0.5, hi: 0.9, a: 0.35 });
  P.tex(body, 'grain', [110, 90, 90], { s: 3, lo: 0.7, hi: 0.95, a: 0.3 });
  // plate edges: each segment overlaps the next toward the tail
  const xs = [5.4, 3.6, 1.8, 0.0, -1.8, -3.6, -5.0, -6.2];
  for (let i = 0; i < xs.length; i++) {
    const x = xs[i];
    const edge = new Shape().M(x + 0.4, -4.0).C(x - 0.2, -2.0, x - 0.4, 0.0, x - 0.1, 2.0);
    P.seam(edge, { w: 0.2, a: 0.5, hi: 0.35, clip: body });
    airbrush(P, new Shape().M(x - 0.1, -4).L(x - 0.9, -4).C(x - 1.0, -2, x - 1.2, 0, x - 0.9, 2).L(x - 0.1, 2).C(x - 0.4, 0, x - 0.2, -2, x - 0.1, -4).Z(), [60, 40, 40], 0.22, 0.4, { clip: body });
  }
  // lateral plate tips (epimera) along the lower edge
  for (let i = 0; i < 7; i++) {
    const x = 5.2 - i * 1.6, ep = new Shape().M(x, 0.6).Q(x - 0.5, 1.6, x - 1.1, 1.9).L(x - 1.3, 0.8).Z();
    P.plate(ep, shade(sh, 0.92), { m: 'chitin', h: 0.6, bev: 0.25, ao: 0.3, hi: 0.4, lo: 0.3 });
  }
  legs(false);
  // head with antennae and a big compound eye
  const hd = new Shape().M(7.4, -2.0).C(8.6, -1.6, 9.0, 0.2, 8.4, 1.2).L(6.8, 1.4).C(6.6, -0.4, 6.6, -1.4, 7.4, -2.0).Z();
  P.plate(hd, shade(sh, 0.95), { m: 'chitin', h: 0.78, bev: 0.6, hi: 0.5, lo: 0.3, ao: 0.35 });
  pipe(P, path([[8.4, -0.6], [8.9, -1.2], [8.95, -3.4], [8.2, -4.6]]), 0.26, legC, { h: 0.6 });
  pipe(P, path([[8.6, 0.2], [8.95, 0.8], [8.9, 2.2]]), 0.22, legC, { h: 0.6 });
  const ey = oval(7.6, -0.7, 0.75, 0.9);
  const g = A.createRadialGradient(7.4, -1.0, 0, 7.6, -0.7, 0.95);
  g.addColorStop(0, 'rgb(120,110,90)'); g.addColorStop(0.5, 'rgb(40,36,30)'); g.addColorStop(1, 'rgb(14,12,10)');
  A.fillStyle = g; A.fill(ey.p);
  A.save(); A.clip(ey.p); A.strokeStyle = 'rgba(160,150,120,0.35)'; A.lineWidth = 0.05; A.beginPath();
  for (let yy = -1.6; yy < 0.3; yy += 0.22) for (let xx = 6.8; xx < 8.4; xx += 0.25) { A.moveTo(xx + 0.11 + ((yy * 10) % 2) * 0.12, yy); A.arc(xx + ((yy * 10) % 2) * 0.12, yy, 0.11, 0, TAU); }
  A.stroke(); A.restore();
  A.fillStyle = 'rgba(255,255,255,0.75)'; A.beginPath(); A.ellipse(7.35, -1.1, 0.22, 0.12, -0.5, 0, TAU); A.fill();
  P.rel(ey, 0.85, 0.4, 0.65);
});

// dumbo octopus: pale pink, translucent, ear fins, big eyes, a webbed skirt with cirri
def('poulpe_dumbo', 20, 18, (P) => {
  const pk = [236, 170, 170], pkD = [196, 116, 128], pkL = [252, 222, 216];
  P.save(); P.rotate(0.12);
  const earF = new Shape().M(-3.0, -6.0).C(-5.8, -8.6, -8.6, -7.8, -8.4, -5.4).C(-8.0, -3.8, -5.4, -3.8, -3.6, -4.4).Z();
  jelly(P, earF, { c: pkD, a0: 0.6, a1: 0.8, rb: 0.3, ra: 0.4, rim: pkL, gloss: 0.2, h: 0.5, bev: 1.0 });
  // the skirt: a smooth flared umbrella, shallow scallops between the arm tips
  const tips = [[-8.8, 4.8], [-6.4, 7.4], [-2.4, 8.6], [2.0, 8.6], [6.0, 7.2], [8.6, 4.6]];
  const sk = new Shape().M(-4.4, -1.6);
  sk.C(-6.6, -0.4, -8.6, 2.0, tips[0][0], tips[0][1]);
  for (let i = 1; i < tips.length; i++) { const a = tips[i - 1], b = tips[i]; const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2, l = Math.hypot(mx, my - 1); sk.Q(mx - (mx / l) * 0.7, my - ((my - 1) / l) * 0.7, b[0], b[1]); }
  sk.C(8.6, 2.0, 6.6, -0.4, 4.4, -1.6).Z();
  jelly(P, sk, { c: pk, c0: pkL, a0: 0.42, a1: 0.8, rb: 0.6, ra: 0.45, rim: [255, 236, 230], gloss: 0.22, h: 0.55, bev: 2.2,
    tex: (Q) => {
      spots(Q, [-9, -1, 9, 9], 30, 0.1, 0.22, pkD, 0.4);
      // the inner face shows darker along the hem
      const hem = new Shape().M(-8.8, 4.8).Q(-6, 7.6, 0, 8.8).Q(6, 7.6, 8.6, 4.6).L(8.6, 6.4).Q(0, 11, -8.8, 6.4).Z();
      airbrush(Q, hem, pkD, 0.5, 0.8);
    } });
  const ar = new Shape(), ci = new Shape();
  for (const [tx, ty] of tips) {
    ar.M(tx * 0.2, -0.8).Q(tx * 0.75, ty * 0.4, tx * 0.97, ty * 0.97);
    for (let k = 1; k <= 6; k++) { const t = k / 7, x = lerp(tx * 0.25, tx * 0.95, t), y = lerp(-0.6, ty * 0.95, t); ci.M(x, y).L(x + (tx > 0 ? 0.28 : -0.28), y + 0.32); }
  }
  P.seam(ar, { w: 0.24, a: 0.18, hi: 0.3, clip: sk });
  stroke(P, ci, [255, 238, 232], 0.11, 0.65);
  for (const [tx, ty] of tips) P.A.save(), P.A.fillStyle = css(pkL, 0.85), P.A.beginPath(), P.A.arc(tx, ty, 0.32, 0, TAU), P.A.fill(), P.A.restore();
  // the mantle: a soft bell
  const man = blob([[0, -8.9], [3.4, -8.2], [5.2, -5.6], [5.0, -2.4], [3.2, -0.6], [0, -0.1], [-3.2, -0.6], [-5.0, -2.4], [-5.2, -5.6], [-3.4, -8.2]], 1);
  jelly(P, man, { c: pk, c0: pkL, a0: 0.6, a1: 0.86, rb: 0.6, ra: 0.5, rim: [255, 236, 232], gloss: 0.35, gs: 0.4, h: 0.72, bev: 2.6,
    tex: (Q) => { spots(Q, [-5, -9, 5, 0], 26, 0.1, 0.25, pkD, 0.4); Q.tex(null, 'blotch', [250, 230, 225], { s: 6, lo: 0.6, hi: 0.95, a: 0.3 }); } });
  const earN = new Shape().M(3.0, -6.4).C(5.8, -9.0, 8.8, -8.2, 8.8, -5.8).C(8.6, -4.2, 6.0, -4.0, 4.2, -4.6).Z();
  jelly(P, earN, { c: pk, c0: pkL, a0: 0.62, a1: 0.85, rb: 0.4, ra: 0.5, rim: [255, 236, 232], gloss: 0.3, h: 0.7, bev: 1.2 });
  P.seam(new Shape().M(4.0, -5.6).Q(6.2, -6.4, 8.2, -6.0), { w: 0.12, a: 0.15, hi: 0.3 });
  P.restore();
  fishEye(P, 3.3, -2.5, 1.05, { iris: [40, 34, 40], pupil: 0.7, sr: 1.5, sa: 0.35, glow: [120, 80, 140] });
});

// giant tube worm: a white chitin tube, a blood-red plume at the top (pivot at the base)
def('ver_tube', 6, 22, (P) => {
  const { A, E } = P;
  // the tube, slightly bent, with growth rings and mineral staining at the base
  const tube = strand([[0.2, 11.0], [0.4, 6.0], [0.1, 1.0], [-0.2, -3.6], [0.0, -5.2]], 2.6, 2.0, 1);
  P.plate(tube, [228, 224, 214], { m: 'white', h: 0.72, bev: 1.0, edge: 0.4, gloss: 0.2, gs: 0.6, hi: 0.45, lo: 0.3 });
  cylShadeV(P, tube, -1.4, 1.6);
  P.tex(tube, 'streak', [150, 120, 90], { s: 6, lo: 0.55, hi: 0.9, a: 0.35, rot: Math.PI / 2 });
  const stain = new Shape().M(-2, 11).L(2, 11).L(2, 5).Q(0, 7.0, -2, 5.6).Z();
  airbrush(P, stain, [120, 90, 50], 0.6, 1.2, { clip: tube });
  const rings = new Shape();
  for (let i = 0; i < 15; i++) { const y = 10.0 - i * 1.0 + Math.sin(i * 2.1) * 0.2, x = Math.sin(y * 0.3) * 0.2; rings.M(x - 1.4, y).Q(x, y + 0.35, x + 1.4, y - 0.05); }
  P.seam(rings, { w: 0.12, a: 0.3, hi: 0.35, clip: tube });
  // the collar where the worm leaves its tube
  P.plate(oval(0.0, -5.0, 1.15, 0.45), [200, 60, 60], { m: 'matte', h: 0.8, bev: 0.3, ao: 0.4, hi: 0.4, lo: 0.3 });
  // the plume: blood-red lamellae fanning upward
  const red = [210, 24, 34], redD = [120, 8, 20], redL = [255, 120, 110];
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < 14; i++) {
      const t = i / 13, a = lerp(-1.05, 1.05, t) + (P.rng() - 0.5) * 0.12, l = lerp(4.4, 5.8, 1 - Math.abs(t - 0.5) * 1.2) * (pass ? 0.85 : 1);
      const x0 = lerp(-0.6, 0.6, t), y0 = -5.2;
      const pts = [[x0, y0], [x0 + Math.sin(a) * l * 0.4, y0 - Math.cos(a) * l * 0.45], [x0 + Math.sin(a) * l * 0.75, y0 - Math.cos(a) * l * 0.8], [x0 + Math.sin(a * 1.1) * l, y0 - Math.cos(a) * l]];
      const lam = strand(pts, 0.55, 0.15, 1);
      fishBody(P, lam, { stops: [[0, pass ? red : redD], [1, pass ? redL : red]], sheen: 0.25, h: 0.7 + pass * 0.1, bev: 0.25, in: 0.25, inB: 0.15, hi: 0.3, lo: 0.15, ao: 0.3 });
      E.save(); E.globalCompositeOperation = 'lighter'; E.fillStyle = css([90, 6, 12], 0.5); E.fill(lam.p); E.restore();
    }
  }
});

// shading of a vertical cylinder across its width
function cylShadeV(P, sh, x0, x1, k = 1) {
  const A = P.A, g = A.createLinearGradient(x0, 0, x1, 0);
  g.addColorStop(0, `rgba(0,0,0,${0.25 * k})`); g.addColorStop(0.25, `rgba(255,255,255,${0.3 * k})`); g.addColorStop(0.4, 'rgba(255,255,255,0)');
  g.addColorStop(0.75, `rgba(0,0,0,${0.15 * k})`); g.addColorStop(1, `rgba(0,0,0,${0.45 * k})`);
  A.save(); A.globalCompositeOperation = 'source-atop'; A.fillStyle = g; A.fill(sh.p, sh.rule); A.restore();
}
// ===== zone 4, the trench (2500 m+): ghostly, translucent, and the leviathan (face right)

// ghost fish: a nearly transparent snailfish, skeleton and organs showing through
def('poisson_fantome', 22, 10, (P) => {
  const { A, E } = P;
  const skin = [236, 222, 230], bone = [250, 246, 236], boneE = [80, 150, 180];
  // long soft dorsal and anal fins merging with the tail
  fin(P, [3.0, -3.6], [-10.2, -0.3], [[1.0, -4.6], [-3.0, -3.9], [-7.0, -2.4], [-10.6, -0.9]], { c: skin, c2: [220, 230, 245], a: 0.22, a2: 0.12, rays: 26, rw: 0.06, rc: bone, ra: 0.4, rl: 0.1, h: 0.4, edgeC: [240, 245, 255], edgeA: 0.3, edgeB: 0.3 });
  fin(P, [2.6, 3.3], [-10.2, 0.4], [[0.6, 4.4], [-3.2, 3.8], [-7.0, 2.4], [-10.6, 1.0]], { c: skin, c2: [220, 230, 245], a: 0.22, a2: 0.12, rays: 24, rw: 0.06, rc: bone, ra: 0.4, rl: 0.1, h: 0.4, edgeC: [240, 245, 255], edgeA: 0.3, edgeB: 0.3 });
  const body = blob([[10.7, 0.5], [10.2, -1.6], [8.2, -3.5], [4.6, -4.1], [0.6, -3.5], [-4, -2.3], [-8, -1.0], [-10.8, -0.2], [-10.8, 0.4], [-8, 1.2], [-4, 2.3], [0.6, 3.4], [4.6, 4.0], [8.4, 3.4], [10.2, 2.0]], 1);
  jelly(P, body, { c: skin, c0: [230, 214, 226], a0: 0.12, a1: 0.42, rb: 0.6, ra: 0.55, rim: [255, 250, 255], gloss: 0.3, gs: 0.3, h: 0.6, bev: 2.0, glow: [90, 160, 200], ga: 0.25, gb: 0.6 });
  // organs: gills, heart, liver, coiled gut
  const gl = new Shape();
  for (let i = 0; i < 4; i++) gl.M(6.9 - i * 0.35, -1.6).Q(6.3 - i * 0.35, 0.2, 6.8 - i * 0.35, 1.8);
  stroke(P, gl, [220, 70, 90], 0.28, 0.55, { op: 'source-over' });
  const liver = blob([[5.4, 1.0], [4.4, 0.4], [2.6, 0.6], [1.6, 1.6], [2.4, 2.8], [4.2, 2.9], [5.4, 2.2]]);
  jelly(P, liver, { c: [150, 70, 60], a0: 0.45, a1: 0.6, rb: 0.3, ra: 0.3, rim: [230, 140, 120], gloss: 0.25, h: 0.62, bev: 0.6 });
  const gut = path([[2.0, 1.2], [0.6, 1.6], [-0.6, 1.0], [0.0, 2.2], [-1.6, 2.3], [-2.6, 1.6]]);
  stroke(P, gut, [170, 120, 100], 0.45, 0.45, { op: 'source-over' });
  stroke(P, gut, [230, 190, 170], 0.15, 0.4, { op: 'source-over' });
  A.fillStyle = 'rgba(220,40,60,0.6)'; A.beginPath(); A.ellipse(6.6, 2.5, 0.55, 0.42, 0, 0, TAU); A.fill();
  // skeleton: skull, jaw, vertebral column with spines, ribs
  const bones = new Shape();
  bones.M(9.6, -2.6).C(8.2, -3.4, 6.2, -3.0, 5.8, -1.4).C(5.6, -0.2, 6.6, 0.4, 7.4, 0.2);
  bones.M(10.4, 0.9).Q(8.6, 1.6, 7.4, 1.0);
  bones.M(10.0, -0.4).L(7.8, 0.0);
  const vert = [];
  for (let i = 0; i < 26; i++) { const t = i / 25, x = lerp(5.6, -10.2, t), y = lerp(-0.7, 0.1, t) + Math.sin(t * 3) * 0.15; vert.push([x, y, lerp(0.34, 0.12, t)]); }
  for (const [x, y, r] of vert) {
    bones.M(x, y - r * 0.8).L(x + 0.12, y - r * 0.8 - lerp(1.4, 3.0, (x + 10) / 16) * 0.55 * (x > -9 ? 1 : 0.5));
    bones.M(x, y + r * 0.8).L(x - 0.1, y + r * 0.8 + lerp(1.0, 2.6, (x + 10) / 16) * 0.5);
  }
  for (let i = 0; i < 7; i++) { const x = 5.0 - i * 0.7; bones.M(x, -0.4).Q(x - 0.9, 1.6, x - 0.5, 3.0 - i * 0.12); }
  for (const c of [A, E]) {
    c.save(); c.lineCap = 'round'; c.lineJoin = 'round';
    c.strokeStyle = c === A ? css(bone, 0.6) : css(boneE, 0.35); c.lineWidth = 0.14; c.stroke(bones.p);
    for (const [x, y, r] of vert) { c.fillStyle = c === A ? css(bone, 0.75) : css(boneE, 0.5); c.beginPath(); c.ellipse(x, y, r * 1.1, r * 0.8, 0, 0, TAU); c.fill(); }
    c.restore();
  }
  P.R.save(); P.R.strokeStyle = 'rgba(255,255,255,0.3)'; P.R.lineWidth = 0.2; P.R.stroke(bones.p); P.R.restore();
  // the eye in its bony orbit
  stroke(P, new Shape().M(8.4 + 1.2, -1.2).arc(8.4, -1.2, 1.2), bone, 0.12, 0.5, { op: 'source-over' });
  fishEye(P, 8.4, -1.2, 0.85, { iris: [150, 160, 170], pupil: 0.62, sr: 1.2, sa: 0.15, glow: [70, 150, 200] });
});

// sea pig holothurian: plump translucent pink body, tube-feet legs, papillae, gut showing (stands on its feet)
def('holothurie', 16, 7, (P) => {
  const { A } = P;
  const pk = [236, 150, 170], pkD = [190, 100, 124], pkL = [255, 214, 222];
  const legs = (far) => {
    const xs = [5.4, 3.5, 1.4, -0.9, -3.1, -5.2];
    for (let i = 0; i < 6; i++) {
      const x = xs[i] + (far ? -0.8 : 0), lean = (i - 2.5) * 0.12 + (P.rng() - 0.5) * 0.2;
      const lg = strand([[x, 0.6], [x + lean * 0.5, 1.8], [x + lean, 2.85]], far ? 0.95 : 1.1, far ? 0.72 : 0.85, 1);
      const o2 = { c: far ? pkD : pk, c0: far ? pkD : pkL, a0: 0.62, a1: 0.86, rb: 0.2, ra: 0.4, gloss: 0.25, h: 0.5, bev: 0.35 };
      jelly(P, lg, o2);
      jelly(P, oval(x + lean, 2.95, far ? 0.42 : 0.5, 0.36), { ...o2, h: 0.55 });
    }
  };
  legs(true);
  // dorsal papillae (behind the body silhouette)
  for (const [x, l, a] of [[5.6, 2.9, 0.35], [4.4, 2.5, 0.15], [1.2, 1.2, -0.1], [-1.8, 1.0, -0.15], [-4.4, 0.9, -0.2]]) {
    const pts = [[x, -2.0], [x + Math.sin(a) * l * 0.5, -2.0 - l * 0.5], [x + Math.sin(a) * l + 0.3, -2.0 - l * 0.85]];
    const pp = strand(pts, 0.6, 0.18, 1);
    jelly(P, pp, { c: pk, c0: pkL, a0: 0.6, a1: 0.85, rb: 0.12, ra: 0.5, gloss: 0.25, h: 0.6, bev: 0.25 });
  }
  const body = blob([[7.4, 0.0], [6.6, -2.0], [4.0, -2.9], [0, -3.0], [-4.0, -2.6], [-6.8, -1.4], [-7.4, 0.4], [-6.0, 1.6], [-2.0, 1.9], [2.0, 1.9], [5.6, 1.7]], 1);
  jelly(P, body, { c: pk, c0: pkL, a0: 0.5, a1: 0.82, rb: 0.6, ra: 0.5, rim: [255, 230, 236], gloss: 0.32, gs: 0.35, h: 0.7, bev: 1.8,
    tex: (Q) => { spots(Q, [-7, -2.5, 7.4, 1.9], 40, 0.08, 0.22, pkD, 0.4); Q.tex(null, 'blotch', [255, 235, 240], { s: 5, lo: 0.6, hi: 0.95, a: 0.3 }); } });
  // the gut, full of sediment, seen through the body
  const gut = path([[6.0, 0.4], [3.6, -0.4], [1.0, 0.2], [-1.6, -0.6], [-4.0, 0.0], [-6.4, -0.2]]);
  stroke(P, gut, [110, 70, 60], 0.7, 0.4);
  stroke(P, gut, [160, 110, 90], 0.3, 0.35);
  // mouth tentacles at the front
  const mt = new Shape();
  for (let i = 0; i < 6; i++) { const a = rad(-30 + i * 22); mt.M(7.1, 0.6).Q(7.6 + Math.cos(a) * 0.5, 0.6 + Math.sin(a) * 0.5, 7.4 + Math.cos(a) * 0.9, 0.8 + Math.sin(a) * 0.9); }
  stroke(P, mt, pkL, 0.16, 0.9, { op: 'source-over' });
  legs(false);
});

// giant phantom jelly: an enormous wine-dark bell, four long curtain arms, faint inner lights
def('meduse_geante', 46, 64, (P) => {
  const { A, E } = P;
  const wine = [124, 36, 70], wineD = [70, 16, 44], wineL = [190, 90, 130], vi = [150, 80, 255], cy = [70, 200, 255];
  // a curtain arm: a broad sinuous drape with ruffled edges, soft folds and sparse lights
  const curtain = (x0, w0, ph, amp, len, a, back) => {
    const pts = []; for (let i = 0; i <= 14; i++) { const t = i / 14; pts.push([x0 * (1 + t * 0.7) + Math.sin(t * 3.0 + ph) * amp * Math.sqrt(t), -14 + t * len]); }
    const sh = strand(pts, w0, w0 * 0.42, 1);
    jelly(P, sh, { c: back ? [110, 34, 66] : [150, 54, 92], c0: wineL, a0: a * 0.45, a1: a, rb: 1.0, ra: 0.45, rim: [240, 160, 200], gloss: 0.14, h: 0.5, bev: 2.0,
      tex: (Q) => {
        for (let k = -2; k <= 2; k++) {
          const fp = pts.map(([x, y], i) => [x + k * w0 * 0.18 + Math.sin(i * 0.9 + k * 1.7 + ph) * w0 * 0.08, y]);
          stroke(Q, path(fp), k % 2 ? [40, 8, 30] : [255, 200, 230], k % 2 ? 1.1 : 0.6, k % 2 ? 0.22 : 0.16);
        }
      } });
    const ed = new Shape();
    for (const sd of [-1, 1]) { ed.M(pts[0][0] + sd * w0 / 2, pts[0][1]); for (let i = 1; i <= 48; i++) { const t = i / 48, [x, y] = sampleLine(pts, t), w = lerp(w0, w0 * 0.42, t) / 2; ed.L(x + sd * (w + Math.sin(i * 1.9 + ph) * 0.5), y); } }
    stroke(P, ed, [246, 180, 216], 0.18, back ? 0.25 : 0.42, { op: 'source-over' });
    for (let i = 0; i < 12; i++) { const t = 0.08 + i * 0.075, [x, y] = sampleLine(pts, t); const sd = i % 2 ? 1 : -1, w = lerp(w0, w0 * 0.72, t) / 2; dot(P, x + sd * w * lerp(0.2, 0.85, P.rng()), y, 0.7, i % 3 ? vi : cy, back ? 0.35 : 0.6, { over: true, aa: 0.55 }); }
  };
  curtain(-7.0, 9.0, 1.2, 4.0, 44, 0.4, true);
  curtain(7.4, 9.4, 2.6, 4.4, 45, 0.4, true);
  // the bell
  const bell = new Shape().M(-22.2, -14.0).C(-22.8, -24.5, -12.4, -31.6, 0, -31.6).C(12.4, -31.6, 22.8, -24.5, 22.2, -14.0);
  const nl = 12;
  for (let i = 0; i < nl; i++) { const x0 = lerp(22.2, -22.2, i / nl), x1 = lerp(22.2, -22.2, (i + 1) / nl); bell.Q((x0 + x1) / 2, -11.0 - Math.cos(((x0 + x1) / 44) * Math.PI) * 0.8, x1, -14.0 + Math.pow(Math.abs(x1 / 22.2), 3) * 0.2); }
  bell.Z();
  jelly(P, bell, { c: wine, c0: [170, 70, 110], c1: wineD, a0: 0.38, a1: 0.78, rb: 1.6, ra: 0.45, rim: [240, 150, 190], gloss: 0.3, gs: 0.32, h: 0.7, bev: 7, edge: 0.3, glow: [120, 40, 160], ga: 0.3, gb: 1.6,
    tex: (Q) => { Q.tex(null, 'blotch', [210, 110, 150], { s: 18, lo: 0.6, hi: 0.95, a: 0.35 }); Q.tex(null, 'cell', [60, 10, 40], { s: 7, lo: 0.25, hi: 0.7, a: 0.25 }); } });
  // the subumbrella: a dark cavity under the margin
  const sub = new Shape().M(-20.6, -14.6).C(-12, -19.4, 12, -19.4, 20.6, -14.6).C(12, -11.8, -12, -11.8, -20.6, -14.6).Z();
  A.save(); A.globalCompositeOperation = 'source-atop'; A.fillStyle = 'rgba(30,4,20,0.4)'; A.fill(sub.p); A.restore();
  // radial canals and a ring of faint lights
  const rc = new Shape();
  for (let i = 0; i < 18; i++) { const t = (i + 0.5) / 18, x = lerp(-21, 21, t); rc.M(x * 0.12, -30.4).C(x * 0.55, -29.0, x * 0.95, -22.0, x, -14.4); }
  P.save(); P.clip(bell);
  bioline(P, rc, shade(vi, 0.55), 0.24, 0.45, { aa: 0.35, over: true });
  P.restore();
  for (let i = 0; i < 26; i++) {
    const a = P.rng(), b = P.rng(), x = lerp(-18, 18, a), y = lerp(-28, -15, b) + Math.abs(x) * 0.25 * (1 - b);
    dot(P, x, y, lerp(0.4, 0.9, P.rng()), P.rng() < 0.6 ? vi : cy, 0.55, { over: true, aa: 0.55 });
  }
  bioline(P, new Shape().M(-21.6, -13.6).C(-12, -10.4, 12, -10.4, 21.6, -13.6), vi, 0.35, 0.5, { aa: 0.45, over: true });
  // the two front curtains
  curtain(-3.4, 11.0, 0.2, 4.8, 45.5, 0.5, false);
  curtain(3.8, 10.4, 3.6, 4.2, 44.6, 0.5, false);
  // the manubrium, a dark knot where the curtains meet the bell
  const mn = oval(0.4, -14.0, 5.6, 2.4);
  jelly(P, mn, { c: wineD, a0: 0.7, a1: 0.85, rb: 0.6, ra: 0.3, rim: [200, 110, 150], gloss: 0.2, h: 0.62, bev: 1.4 });
});

// ===== the leviathan: a colossal ancient serpent-fish. Segments chain behind the head, to the left.
// Body tube: 30 units tall, centred on y = 0 (head neck, every segment, tail root). Round ends hide the joins.
// Chain (centre to centre along the body): head → first segment 66, segment → segment 42 (38–46 works),
// last segment → tail 40. Draw the tail first, then the segments from the tail toward the head, the head last.
// Head landmarks (from its centre): mouth gape centre [36, 4] (fang tips [44.4, -3.2] / chin [42.8, 12.4]),
// throat glow [10, 4.4], eyes [8.6, -8.4] r 2.5, [15.6, -9.6] r 2, [21.6, -10.4] r 1.6, [26.6, -10.6] r 1.2,
// gill lights x -34 … -21, chin lures [14.6, 26] and [25, 25].
const LEV = {
  dark: [26, 34, 40], slate: [46, 58, 64], sheen: [70, 150, 146], belly: [92, 98, 92], bone: [98, 102, 94], boneD: [52, 56, 54],
  eye: [40, 255, 210], gill: [150, 90, 255], ph: [60, 200, 255], throat: [255, 90, 30], mem: [30, 40, 50],
};

function levBody(P, sh, o = {}) {
  fishBody(P, sh, {
    stops: [[0, [18, 24, 30]], [0.22, LEV.slate], [0.55, [52, 66, 70]], [0.82, LEV.belly], [1, [60, 64, 62]]],
    pattern: (Q) => {
      Q.tex(null, 'blotch', LEV.sheen, { s: 22, lo: 0.6, hi: 0.95, a: 0.35 });
      Q.tex(null, 'blotch', [10, 14, 18], { s: 14, lo: 0.55, hi: 0.9, a: 0.35 });
    },
    sheen: 0.12, h: 0.72, bev: o.bev ?? 9, in: 0.4, inB: 2.6, hi: 0.22, lo: 0.12, ao: o.ao,
  });
  P.armour(sh, o.sw ?? 5.2, o.sh ?? 4.0, { a: 0.5, r: 0.8, ox: o.ox ?? 0, oy: o.oy ?? 0, clip: o.clip });
  P.tex(sh, 'blotch', [8, 12, 16], { s: 16, lo: 0.45, hi: 0.85, a: 0.45 });
  P.tex(sh, 'blotch', LEV.sheen, { s: 11, lo: 0.72, hi: 0.95, a: 0.22 });
  P.tex(sh, 'grain', [12, 16, 20], { s: 9, lo: 0.7, hi: 0.95, a: 0.25 });
}
// dorsal crest: raked spines joined by a dark translucent membrane
function levCrest(P, x0, x1, yb, hts, o = {}) {
  const n = hts.length, { A } = P;
  const mem = new Shape().M(x0, yb + 2);
  const tips = [];
  for (let i = 0; i < n; i++) { const x = lerp(x0, x1, (i + 0.5) / n); tips.push([x - hts[i] * 0.45, yb - hts[i]]); }
  mem.L(tips[0][0], tips[0][1]);
  for (let i = 1; i < n; i++) { const a = tips[i - 1], b = tips[i]; mem.Q((a[0] + b[0]) / 2 + 0.8, Math.max(a[1], b[1]) + (b[1] - yb) * -0.45, b[0], b[1]); }
  mem.L(x1, yb + 2).Z();
  jelly(P, mem, { c: LEV.mem, c0: [50, 70, 80], a0: 0.55, a1: 0.8, rb: 0.8, ra: 0.35, rim: [120, 200, 200], gloss: 0.1, h: 0.45, bev: 1.0 });
  for (let i = 0; i < n; i++) {
    const x = lerp(x0, x1, (i + 0.5) / n), t = tips[i];
    const sp = strand([[x + 1.4, yb + 2], [lerp(x, t[0], 0.6), lerp(yb, t[1], 0.6)], t], o.w ?? 2.4, 0.05, 1);
    P.plate(sp, LEV.bone, { m: 'chitin', h: 0.62, bev: 0.6, hi: 0.5, lo: 0.35, ao: 0.35 });
    P.tex(sp, 'streak', LEV.boneD, { s: 6, lo: 0.5, hi: 0.9, a: 0.4, rot: 0.4 });
    if (o.glow) dot(P, t[0] + 0.3, t[1] + 1.0, 1.0, LEV.ph, 0.5, { albedo: false });
  }
}
// a row of photophores along the lateral line
function levLights(P, pts, r, col = LEV.ph) { for (const [x, y, s = 1] of pts) photophore(P, x, y, r * s, col, { spread: 2.4, cup: [8, 12, 16] }); }

def('leviathan_seg', 64, 46, (P) => {
  levCrest(P, -26, 24, -13.6, [6.0, 8.2, 8.8, 8.0, 6.6]);
  // ventral finlets
  const vf = new Shape().M(-10, 13.4).C(-14, 17.0, -19.0, 20.6, -22.4, 21.6).C(-20.0, 18.0, -18.4, 15.6, -18.0, 13.0).Z();
  jelly(P, vf, { c: LEV.mem, c0: [50, 70, 80], a0: 0.55, a1: 0.8, rb: 0.6, ra: 0.35, rim: [120, 200, 200], gloss: 0.1, h: 0.45, bev: 0.8 });
  const tube = rrect(-32, -15, 64, 30, 15);
  levBody(P, tube, { ox: 0, oy: 0 });
  // the rear collar: larger scales overlapping the next segment
  const col = new Shape().M(-17, -15).C(-22.4, -8, -22.4, 8, -17, 15).L(-24, 15).C(-31, 10, -31, -10, -24, -15).Z();
  P.seam(new Shape().M(-17, -14.6).C(-22.4, -8, -22.4, 8, -17, 14.6), { w: 0.5, a: 0.55, hi: 0.25, clip: tube });
  airbrush(P, col, [8, 10, 14], 0.35, 2.0, { clip: tube });
  levLights(P, [[-24, 3.4, 0.9], [-14, 3.0], [-4, 2.8], [6, 2.8], [16, 3.0], [26, 3.4, 0.9]], 0.62);
  levLights(P, [[-10, 9.6, 0.7], [10, 9.6, 0.7]], 0.62, LEV.gill);
  // old scars and a few barnacles
  stroke(P, new Shape().M(4, -9).Q(9, -7.6, 14, -8.8), [130, 140, 130], 0.3, 0.35);
  barnacles(P, [[-6, -12.6], [-4.4, -13.2, 0.7], [20, 11.8, 0.8]], 0.7, { c: [170, 168, 150] });
});

def('leviathan_queue', 60, 34, (P) => {
  const { E } = P;
  // the caudal fin: a great crescent with glowing rays
  const cf = new Shape().M(-6, -2.2).C(-12, -7.0, -20, -12.4, -29.4, -16.2).C(-25.6, -10.4, -23.4, -4.6, -23.2, 0).C(-23.4, 4.6, -25.6, 10.4, -29.4, 16.2).C(-20, 12.4, -12, 7.0, -6, 2.2).Z();
  jelly(P, cf, { c: LEV.mem, c0: [50, 74, 84], a0: 0.6, a1: 0.85, rb: 0.8, ra: 0.4, rim: [110, 210, 210], gloss: 0.15, h: 0.5, bev: 1.6 });
  const rays = new Shape();
  for (let i = 0; i < 13; i++) { const t = (i + 0.5) / 13, ty = lerp(-15.4, 15.4, t), tx = -29.0 + Math.abs(ty) * 0.0 + (1 - Math.abs(t - 0.5) * 2) * 5.6; rays.M(-7, ty * 0.12).Q(-15, ty * 0.6, tx, ty); }
  P.save(); P.clip(cf);
  P.seam(rays, { w: 0.4, a: 0.4, hi: 0.2 });
  bioline(P, rays, shade(LEV.ph, 0.6), 0.22, 0.55, { aa: 0.35 });
  P.restore();
  levCrest(P, -4, 20, -11.6, [3.6, 4.6, 4.2], { w: 1.8 });
  // the tail stock: from the 30-unit tube at the root (right, round end) down to the peduncle
  const tl = new Shape().M(30, 0).C(30, -8.3, 23.3, -15, 15, -15).C(6, -14.2, -2, -6.8, -8.6, -3.2).L(-8.6, 3.2).C(-2, 6.8, 6, 14.2, 15, 15).C(23.3, 15, 30, 8.3, 30, 0).Z();
  levBody(P, tl, { bev: 7, sw: 4.6, sh: 3.6 });
  levLights(P, [[24, 3.4, 0.9], [14, 3.0, 0.85], [5, 2.4, 0.7], [-2, 1.6, 0.55]], 0.62);
  P.seam(new Shape().M(-7.6, -3.2).Q(-9.6, 0, -7.6, 3.2), { w: 0.4, a: 0.5, clip: tl });
});

def('leviathan_tete', 90, 56, (P) => {
  const { A, E } = P;
  // crest on the neck and skull
  levCrest(P, -40, -2, -13.6, [5.0, 7.0, 9.0, 11.4], { w: 2.6 });
  // chin barbels with glowing tips (behind the jaw)
  for (const [x0, y0, x1, y1] of [[20, 17.0, 14.6, 26.0], [28, 15.0, 25.0, 25.0]]) {
    const bb = path([[x0, y0], [lerp(x0, x1, 0.5) + 1.4, lerp(y0, y1, 0.5)], [x1, y1]]);
    pipe(P, bb, 0.9, [54, 62, 66], { h: 0.55 });
    dot(P, x1, y1, 1.6, LEV.eye, 0.85, { albedo: false });
    P.glow(circ(x1, y1, 0.6), LEV.eye, { core: 0.7, h: 0.6, aw: 0.6 });
  }
  // the lower jaw, hanging open
  const lj = new Shape().M(4.0, 6.0).C(16, 7.4, 30, 9.6, 41.6, 10.4).C(43.6, 10.6, 44.0, 12.6, 42.6, 13.8).C(34, 17.4, 22, 20.6, 8, 21.8).C(3, 22.0, -1.4, 18.0, 4.0, 6.0).Z();
  levBody(P, lj, { bev: 4, sw: 3.8, sh: 3.0 });
  P.plate(new Shape().M(10, 14.6).C(20, 13.6, 32, 12.2, 41.6, 11.2).L(42.4, 12.8).C(32, 15.6, 20, 18.4, 10, 19.0).Z(), LEV.bone, { m: 'chitin', h: 0.75, bev: 1.2, hi: 0.4, lo: 0.4, ao: 0.4 });
  // the mouth: a deep cavity with a furnace glow in the throat
  const cav = new Shape().M(43.2, -3.6).C(32, -1.0, 18, 1.4, 6.0, 4.2).C(18, 6.6, 30, 8.6, 41.8, 10.0).C(42.6, 4.0, 43.6, 0, 43.2, -3.6).Z();
  P.recess(cav, [20, 6, 8], { h: 0.3, lo: 0.85 });
  P.save(); P.clip(cav);
  const tg = E.createRadialGradient(10, 4.4, 0, 10, 4.4, 16);
  tg.addColorStop(0, css(mix(LEV.throat, WHITE, 0.25))); tg.addColorStop(0.35, css(LEV.throat, 0.8)); tg.addColorStop(1, css(LEV.throat, 0));
  E.fillStyle = tg; E.fill(cav.p);
  const ta = A.createRadialGradient(10, 4.4, 0, 10, 4.4, 16);
  ta.addColorStop(0, 'rgba(255,150,80,0.75)'); ta.addColorStop(0.5, 'rgba(120,30,20,0.5)'); ta.addColorStop(1, 'rgba(20,6,8,0)');
  A.fillStyle = ta; A.fill(cav.p);
  // palate ridges
  P.seam(new Shape().M(40, -2.0).C(30, 0.4, 20, 2.4, 10, 4.2).M(38, 1.0).C(28, 3.0, 18, 4.6, 12, 5.2), { w: 0.4, a: 0.4, hi: 0.15 });
  P.restore();
  // fangs: jagged, bony, the front ones huge
  teeth(P, [[42.4, -3.0], [34, -1.0], [24, 0.8], [14, 2.8], [8, 3.8]], 13, 3.6, 1.3, 1, { vary: 0.55, lean: -0.12, c: [214, 208, 186], tipA: 0.7, taper: 0.35 });
  teeth(P, [[41.6, 9.6], [32, 8.6], [22, 7.2], [12, 5.8]], 11, 3.4, 1.2, -1, { vary: 0.5, lean: 0.12, c: [206, 200, 178], tipA: 0.7, taper: 0.4 });
  for (const [x, y, l, d] of [[40.2, -2.2, 6.4, 1], [39.4, 9.6, 5.6, -1], [30.6, -0.2, 5.0, 1]]) teeth(P, [[x - 0.6, y], [x + 0.6, y]], 1, l, 1.8, d, { lean: d > 0 ? -0.18 : 0.18, c: [226, 220, 198], tipA: 0.75 });
  // the skull and neck
  const head = new Shape().M(-45, -12.0);
  curveTo(head, [[-45, -12.0], [-38, -14.6], [-24, -17.2], [-8, -20.6], [8, -21.4], [20, -19.6], [30, -15.4], [38, -10.4], [43.6, -5.2], [44.6, -3.0]]);
  head.C(34, -1.6, 18, 1.0, 5.0, 4.4).C(2.0, 8.0, 0.0, 12.4, -4.0, 15.2);
  curveTo(head, [[-4.0, 15.2], [-16, 15.6], [-30, 14.8], [-40, 13.2], [-45, 12.0]]);
  head.C(-49, 6, -49, -6, -45, -12.0).Z();
  levBody(P, head, { bev: 10 });
  // bony skull plates with sutures, pitted like old bone
  const plates = [
    new Shape().M(-6, -20.4).C(6, -21.8, 20, -20.4, 30, -15.4).C(22, -13.4, 10, -12.6, -2, -13.0).Z(),
    new Shape().M(30, -15.4).C(36, -12.0, 41, -8.4, 44.2, -4.4).C(38, -4.6, 31, -5.2, 26, -6.4).C(26.6, -9.6, 28.0, -12.6, 30, -15.4).Z(),
    new Shape().M(-2, -13.0).C(10, -12.6, 22, -13.0, 30, -15.4).C(28, -11.6, 26.4, -8.6, 26, -6.4).C(16, -4.2, 8, -2.0, 2.0, 0.6).C(-1.0, -4.0, -2.0, -8.6, -2, -13.0).Z(),
    new Shape().M(-17, -17.4).C(-10, -19.6, -5, -20.4, -2, -13.0).C(-2.0, -6.0, 0.6, 2.0, 3.2, 6.8).C(-2.0, 10.4, -6.0, 13.0, -12.0, 14.6).C(-17.6, 6.0, -19.0, -6.0, -17, -17.4).Z(),
  ];
  for (const pl of plates) {
    P.plate(pl, LEV.bone, { m: 'chitin', h: 0.8, bev: 2.2, edge: 0.55, hi: 0.4, lo: 0.4, ao: 0.5, rw: 0.6 });
    P.tex(pl, 'cell', [40, 40, 36], { s: 3.2, lo: 0.3, hi: 0.0, a: 0.5 });
    P.tex(pl, 'blotch', [60, 70, 66], { s: 10, lo: 0.45, hi: 0.85, a: 0.55 });
    P.tex(pl, 'blotch', LEV.sheen, { s: 14, lo: 0.7, hi: 0.95, a: 0.25 });
    P.texR(pl, 'cell', { s: 3.2, lo: 0.25, hi: 0.0, a: 0.3, down: true });
  }
  P.seam(new Shape().M(-17, -17.4).C(-19, -6, -17.6, 6, -12, 14.6), { w: 0.6, a: 0.6, hi: 0.2 });
  // gill slits glowing behind the skull
  const gs = new Shape();
  for (let i = 0; i < 5; i++) { const x = -21.6 - i * 3.2; gs.M(x + 0.8, -10.4 + i * 0.5).C(x - 1.4, -3, x - 1.2, 4, x + 0.6, 11.0 - i * 0.6); }
  for (const c of [A, E]) { c.save(); c.lineCap = 'round'; c.strokeStyle = c === A ? 'rgba(10,10,20,0.9)' : css(LEV.gill); c.lineWidth = 1.3; c.stroke(gs.p); c.strokeStyle = c === A ? css(mix(LEV.gill, WHITE, 0.3), 0.85) : css(mix(LEV.gill, WHITE, 0.5)); c.lineWidth = 0.45; c.stroke(gs.p); c.restore(); }
  P.seam(gs, { w: 1.6, a: 0.3, hi: 0.25 });
  // lateral photophores continuing the body's line
  levLights(P, [[-38, 3.4, 0.9], [-30, 3.0], [-12, 9.0, 0.8], [-6, 11.4, 0.7]], 0.62);
  // the row of glowing eyes, largest first
  const eyes = [[8.6, -8.4, 2.5], [15.6, -9.6, 2.0], [21.6, -10.4, 1.6], [26.6, -10.6, 1.2]];
  for (const [x, y, r] of eyes) {
    P.recess(oval(x, y, r * 1.45, r * 1.25), [8, 10, 12], { h: 0.5, lo: 0.8 });
    dot(P, x, y, r * 2.6, LEV.eye, 0.55, { albedo: false });
    const ball = oval(x, y, r, r * 0.9);
    const ge = E.createRadialGradient(x - r * 0.2, y - r * 0.2, 0, x, y, r);
    ge.addColorStop(0, css(mix(LEV.eye, WHITE, 0.7))); ge.addColorStop(0.5, css(LEV.eye)); ge.addColorStop(1, css(shade(LEV.eye, 0.4)));
    E.fillStyle = ge; E.fill(ball.p);
    const ga = A.createRadialGradient(x - r * 0.2, y - r * 0.2, 0, x, y, r);
    ga.addColorStop(0, 'rgb(210,255,240)'); ga.addColorStop(0.6, 'rgb(40,190,160)'); ga.addColorStop(1, 'rgb(10,60,56)');
    A.fillStyle = ga; A.fill(ball.p);
    // slit pupil
    const sl = new Shape().M(x + r * 0.12, y - r * 0.85).Q(x - r * 0.3, y, x + r * 0.12, y + r * 0.85).Q(x + r * 0.42, y, x + r * 0.12, y - r * 0.85).Z();
    A.fillStyle = 'rgb(4,10,10)'; A.fill(sl.p); E.fillStyle = 'rgba(0,0,0,0.85)'; E.fill(sl.p);
    A.fillStyle = 'rgba(255,255,255,0.85)'; A.beginPath(); A.ellipse(x - r * 0.38, y - r * 0.4, r * 0.2, r * 0.12, -0.5, 0, TAU); A.fill();
    P.rel(ball, 0.86, r * 0.6, 0.62);
    // heavy brow ridge
    P.seam(new Shape().M(x - r * 1.4, y - r * 1.1).Q(x, y - r * 1.9, x + r * 1.5, y - r * 1.05), { w: 0.5, a: 0.5, hi: 0.35 });
  }
  // nostril pits and scars on the snout
  for (const [x, y] of [[39.6, -6.2], [37.4, -7.2]]) P.recess(oval(x, y, 0.7, 0.35, -0.4), C.ink, { h: 0.5 });
  stroke(P, new Shape().M(14, -17.6).Q(20, -16.4, 25, -17.4), [150, 156, 140], 0.35, 0.35);
  barnacles(P, [[-26, -12.4], [-24.4, -13.0, 0.7], [-34, 11.6, 0.8], [-31.6, 12.2, 0.6]], 0.8, { c: [170, 168, 150] });
});
// ===== flora: kelp, seagrass, corals, anemone, sponge, clam, shell (upright, base at the bottom)

// a sand mound at the base of a prop
function mound(P, x, y, w, h, col = [168, 150, 118]) {
  const sh = new Shape().M(x - w / 2, y).C(x - w * 0.3, y - h, x + w * 0.3, y - h, x + w / 2, y).Z();
  P.plate(sh, col, { m: 'matte', h: 0.35, bev: h * 0.6, edge: 0.15, hi: 0.25, lo: 0.1, ao: 0 });
  P.tex(sh, 'grain', shade(col, 0.6), { s: 3, lo: 0.6, hi: 0.95, a: 0.5 });
  P.tex(sh, 'grain', mix(col, WHITE, 0.4), { s: 2.4, lo: 0.75, hi: 0.98, a: 0.4 });
  return sh;
}

// kelp: a stipe running edge to edge (1 unit wide at the top and the bottom, so segments stack every 18 units;
// mirror every other one), a gas bladder and a blade
def('algue_seg', 7, 18, (P) => {
  const st = [124, 98, 44], bl = [158, 126, 52], blD = [104, 84, 34];
  // blade: long, wavy, with a midrib; translucent toward its ruffled edge
  const mid = [[0.6, 3.4], [1.1, 0.0], [1.6, -3.6], [1.9, -6.6], [1.8, -8.8]];
  const L = [], R = [];
  for (let i = 0; i <= 24; i++) {
    const t = i / 24, [x, y] = sampleLine(mid, t), w = Math.sin(Math.min(1, t * 1.1) * Math.PI) * 2.5 + 0.22;
    const ru = Math.sin(i * 1.9) * 0.18 * t;
    L.push([x - w * 0.82 + ru, y - w * 0.3]); R.push([x + w * 0.62 - ru, y + w * 0.22]);
  }
  const blade = new Shape().M(L[0][0], L[0][1]);
  curveTo(blade, L); curveTo(blade.L(R[R.length - 1][0], R[R.length - 1][1]), R.slice().reverse()); blade.Z();
  fishBody(P, blade, { stops: [[0, mix(bl, WHITE, 0.1)], [0.5, bl], [1, blD]], alpha: 0.9, sheen: 0.2, h: 0.5, bev: 0.8, in: 0.25, inC: [60, 40, 10], hi: 0.3, lo: 0.12,
    pattern: (Q) => { Q.tex(null, 'streak', [90, 70, 24], { s: 5, lo: 0.5, hi: 0.9, a: 0.4, rot: -0.3 }); Q.tex(null, 'blotch', [210, 180, 90], { s: 4, lo: 0.65, hi: 0.95, a: 0.35 }); } });
  const edge = new Shape().M(L[0][0], L[0][1]); curveTo(edge, L); edge.M(R[0][0], R[0][1]); curveTo(edge, R);
  stroke(P, edge, [220, 196, 120], 0.16, 0.5);
  stroke(P, path(mid), [100, 80, 30], 0.18, 0.6);
  stroke(P, path(mid.map(([x, y]) => [x - 0.1, y - 0.06])), [230, 210, 140], 0.07, 0.5);
  // the stipe, straight down the middle
  const stipe = strand([[0, 9.0], [0.2, 4.5], [0.0, 0.0], [-0.2, -4.5], [0, -9.0]], 1.0, 1.0, 1);
  P.plate(stipe, st, { m: 'matte', h: 0.6, bev: 0.3, hi: 0.4, lo: 0.3, ao: 0.3 });
  cylShadeV(P, stipe, -0.5, 0.5, 0.8);
  // gas bladder where the blade joins
  const gb = oval(0.65, 4.2, 0.95, 1.25, 0.3);
  P.plate(gb, [176, 146, 66], { m: 'glass', h: 0.75, bev: 0.6, hi: 0.6, lo: 0.3, ao: 0.4 });
  stroke(P, new Shape().M(0.4, 5.2).Q(0.2, 4.6, 0.6, 3.2), [100, 80, 30], 0.14, 0.7);
});

// seagrass tuft: ribbon blades rising from a little sand mound
def('herbe', 12, 9, (P) => {
  const rng = P.rng;
  const blades = [];
  for (let i = 0; i < 11; i++) {
    const t = i / 10, x0 = lerp(-2.6, 2.6, t) + (rng() - 0.5) * 0.4, h = lerp(5.5, 8.6, Math.sin(t * Math.PI)) * lerp(0.8, 1.05, rng());
    const lean = (t - 0.5) * 6.4 + (rng() - 0.5) * 1.6;
    blades.push({ x0, h, lean, w: lerp(0.5, 0.7, rng()), d: rng() });
  }
  blades.sort((a, b) => a.d - b.d);
  for (const b of blades) {
    const pts = [[b.x0, 4.4], [b.x0 + b.lean * 0.2, 4.4 - b.h * 0.4], [b.x0 + b.lean * 0.6, 4.4 - b.h * 0.78], [b.x0 + b.lean, 4.4 - b.h]];
    const sh = strand(pts, b.w, 0.08, 1);
    const g = lerp(0.75, 1.1, b.d);
    fishBody(P, sh, { stops: [[0, shade([150, 186, 90], g)], [0.5, shade([84, 140, 70], g)], [1, shade([44, 84, 44], g)]], gy1: 0, sheen: 0.15, h: 0.45 + b.d * 0.2, bev: 0.2, in: 0.15, inB: 0.15, hi: 0.3, lo: 0.1, ao: 0.25,
      pattern: (Q) => spots(Q, sh.b, 3, 0.08, 0.16, [210, 200, 150], 0.6) });
    stroke(P, path(pts), [200, 230, 150], 0.06, 0.35);
  }
  mound(P, 0, 4.5, 8.4, 1.3);
});

// a branching coral: tapering branches with pale growing tips, polyps along them
function branchCoral(P, base, len, ang, w, depth, col, tip, rng, out) {
  const x1 = base[0] + Math.sin(ang) * len, y1 = base[1] - Math.cos(ang) * len;
  const bend = (rng() - 0.5) * 0.4;
  const mid = [base[0] + Math.sin(ang + bend) * len * 0.5, base[1] - Math.cos(ang + bend) * len * 0.5];
  out.push({ pts: [base, mid, [x1, y1]], w0: w, w1: w * 0.72, depth });
  if (depth <= 0) { out.push({ tip: [x1, y1], w: w * 0.72 }); return; }
  const n = depth > 2 ? 2 : rng() < 0.6 ? 2 : 3;
  for (let i = 0; i < n; i++) {
    const a = ang + lerp(-0.62, 0.62, n === 1 ? 0.5 : i / (n - 1)) + (rng() - 0.5) * 0.3;
    branchCoral(P, [x1, y1], len * lerp(0.62, 0.8, rng()), a, w * 0.72, depth - 1, col, tip, rng, out);
  }
}

def('corail_branche', 26, 22, (P) => {
  const rng = P.rng, col = [150, 76, 150], colD = [96, 44, 104], tip = [240, 196, 232];
  const segs = [];
  for (const [x, a, l] of [[-1.2, -0.75, 5.0], [0.6, 0.0, 5.6], [1.6, 0.7, 4.8], [-0.2, -0.25, 5.2]]) branchCoral(P, [x, 10.4], l, a, 2.0, 3, col, tip, rng, segs);
  const branches = segs.filter((s) => s.pts).sort((a, b) => b.depth - a.depth);
  // all branches as one union shape: one shading pass, one relief pass
  const all = new Shape();
  for (const s of branches) all.add(strand(s.pts, s.w0, s.w1, 1));
  fishBody(P, all, { stops: [[0, mix(colD, col, 0.9)], [0.6, mix(colD, col, 0.6)], [1, shade(colD, 0.8)]], sheen: 0.15, h: 0.62, bev: 0.7, in: 0.28, inB: 0.35, hi: 0.3, lo: 0.15, ao: 0.4,
    pattern: (Q) => Q.tex(null, 'cell', mix(col, WHITE, 0.3), { s: 2.2, lo: 0.25, hi: 0.0, a: 0.4 }) });
  P.texR(all, 'cell', { s: 2.2, lo: 0.3, hi: 0.0, a: 0.3, down: true });
  // thicker trunks read as nearer: darken the deep forks a little
  for (const s of branches) if (s.depth >= 2) stroke(P, path(s.pts), colD, s.w0 * 0.5, 0.18);
  // pale growing tips
  for (const s of segs.filter((q) => q.tip)) {
    const [x, y] = s.tip;
    const tp = oval(x, y, s.w * 0.62, s.w * 0.75);
    P.plate(tp, tip, { m: 'matte', h: 0.8, bev: 0.3, ao: 0.2, hi: 0.4, lo: 0.2 });
    P.E.save(); P.E.globalCompositeOperation = 'lighter'; P.E.fillStyle = css([120, 60, 120], 0.35); P.E.fill(tp.p); P.E.restore();
  }
  // polyp cups dotted along the branches
  for (const s of branches) for (let k = 0; k < 4; k++) {
    const [x, y] = sampleLine(s.pts, rng()), r = s.w0 * 0.16;
    P.A.fillStyle = css(mix(col, WHITE, 0.45), 0.9); P.A.beginPath(); P.A.arc(x + (rng() - 0.5) * s.w0 * 0.5, y, r, 0, TAU); P.A.fill();
  }
  // the base: an old coral rock
  const base = new Shape().M(-6.4, 11).C(-5.6, 8.6, -2.4, 8.2, 0.4, 8.6).C(3.4, 8.4, 6.0, 9.0, 6.8, 11).Z();
  P.plate(base, [130, 116, 100], { m: 'matte', h: 0.5, bev: 1.0, hi: 0.3, lo: 0.2, ao: 0.4 });
  P.tex(base, 'cell', [90, 80, 70], { s: 2.4, lo: 0.3, hi: 0.0, a: 0.6 });
  P.tex(base, 'blotch', C.coralline, { s: 5, lo: 0.6, hi: 0.9, a: 0.5 });
});

// sea fan (gorgonian): a flat net of fine branches spreading from one trunk
def('corail_eventail', 26, 24, (P) => {
  const rng = P.rng, col = [206, 68, 48], colD = [130, 34, 28], pol = [255, 226, 210];
  const segs = [];
  const grow = (p, ang, len, w, d) => {
    const x1 = p[0] + Math.sin(ang) * len, y1 = p[1] - Math.cos(ang) * len;
    const m = [p[0] + Math.sin(ang + (rng() - 0.5) * 0.3) * len * 0.5, p[1] - Math.cos(ang) * len * 0.5];
    segs.push({ pts: [p, m, [x1, y1]], w, d });
    if (d >= 6) return;
    const spread = lerp(0.62, 0.36, d / 6);
    grow([x1, y1], ang - spread * lerp(0.7, 1.2, rng()), len * lerp(0.8, 0.94, rng()), w * 0.74, d + 1);
    grow([x1, y1], ang + spread * lerp(0.7, 1.2, rng()), len * lerp(0.8, 0.94, rng()), w * 0.74, d + 1);
  };
  grow([0, 11.2], 0.05, 3.6, 1.5, 0);
  // fine cross-links make it a net
  const tipsD = segs.filter((s) => s.d >= 4).map((s) => s.pts[2]);
  const net = new Shape();
  for (let i = 0; i < tipsD.length; i++) for (let j = i + 1; j < tipsD.length; j++) {
    const a = tipsD[i], b = tipsD[j], d = Math.hypot(a[0] - b[0], a[1] - b[1]);
    if (d < 2.6 && rng() < 0.6) net.M(a[0], a[1]).Q((a[0] + b[0]) / 2 + (rng() - 0.5) * 0.6, (a[1] + b[1]) / 2 + (rng() - 0.5) * 0.6, b[0], b[1]);
  }
  pipe(P, net, 0.16, shade(col, 0.85), { h: 0.5, ao: 0 });
  segs.sort((a, b) => b.d - a.d);
  for (const s of segs) pipe(P, path(s.pts), Math.max(0.16, s.w), s.d < 2 ? colD : mix(col, colD, 0.3 - s.d * 0.04), { h: 0.5 + s.d * 0.03, ao: s.d < 3 ? 1 : 0 });
  // white polyps along the outer branches
  for (const s of segs) if (s.d >= 3) for (let k = 0; k < 2; k++) {
    const [x, y] = sampleLine(s.pts, rng());
    P.A.fillStyle = css(pol, 0.85); P.A.beginPath(); P.A.arc(x, y, 0.13, 0, TAU); P.A.fill();
  }
  const hf = new Shape().M(-2.6, 12).C(-2.0, 10.4, 2.0, 10.4, 2.6, 12).Z();
  P.plate(hf, colD, { m: 'matte', h: 0.45, bev: 0.5, ao: 0.3 });
});

// anemone: a column and a crown of bubble-tipped tentacles that fluoresce faintly
def('anemone', 13, 12, (P) => {
  const rng = P.rng, tn = [90, 170, 150], tip = [250, 120, 170], fl = [80, 255, 180];
  const col = new Shape().M(-2.6, 6.0).C(-2.4, 3.0, -3.0, 0.6, -3.6, -0.6).L(3.6, -0.6).C(3.0, 0.6, 2.4, 3.0, 2.6, 6.0).Z();
  fishBody(P, col, { stops: [[0, [190, 110, 90]], [1, [140, 70, 60]]], sheen: 0.1, h: 0.6, bev: 1.4, in: 0.3,
    pattern: (Q) => { for (let i = 0; i < 9; i++) stroke(Q, line([[-3.4 + i * 0.85, -0.6], [-2.4 + i * 0.6, 6]]), [230, 170, 150], 0.2, 0.35); } });
  const tents = [];
  for (let i = 0; i < 42; i++) {
    const t = rng(), a = lerp(-1.35, 1.35, t) + (rng() - 0.5) * 0.2, l = lerp(3.0, 5.0, rng()) * (1 - Math.abs(t - 0.5) * 0.5);
    tents.push({ a, l, d: rng(), x0: lerp(-3.0, 3.0, t) });
  }
  tents.sort((a, b) => a.d - b.d);
  for (const T of tents) {
    const bx = T.x0, by = -0.4 + Math.abs(T.x0) * 0.1;
    const ex = bx + Math.sin(T.a) * T.l, ey = by - Math.cos(T.a) * T.l * 0.95;
    const pts = [[bx, by], [bx + Math.sin(T.a * 0.6) * T.l * 0.5, by - Math.cos(T.a * 0.6) * T.l * 0.55], [ex, ey]];
    const s = strand(pts, 0.62, 0.45, 1);
    const g = lerp(0.7, 1.1, T.d);
    jelly(P, s, { c: shade(tn, g), c0: mix(tn, WHITE, 0.2), a0: 0.75, a1: 0.92, rb: 0.12, ra: 0.4, gloss: 0.3, h: 0.6 + T.d * 0.2, bev: 0.25 });
    const b = circ(ex, ey, 0.36);
    jelly(P, b, { c: tip, c0: mix(tip, WHITE, 0.4), a0: 0.85, a1: 0.95, rb: 0.1, ra: 0.3, gloss: 0.5, h: 0.75 + T.d * 0.15, bev: 0.2 });
    dot(P, ex, ey, 0.6, fl, 0.25 + T.d * 0.2, { albedo: false });
  }
  P.recess(oval(0, -0.3, 1.0, 0.35), [60, 20, 30], { h: 0.5 });
});

// barrel sponge: a ridged vase, porous, with a dark mouth at the top
def('eponge', 14, 18, (P) => {
  const col = [176, 92, 70], colD = [110, 52, 40], colL = [220, 140, 110];
  const body = new Shape().M(-4.2, 9.0).C(-5.2, 4.0, -6.8, -2.0, -6.4, -7.0).Q(0, -9.0, 6.4, -7.0).C(6.8, -2.0, 5.2, 4.0, 4.2, 9.0).Z();
  P.plate(body, col, { m: 'matte', h: 0.62, bev: 2.4, hi: 0.35, lo: 0.25 });
  cylShadeV(P, body, -6.6, 6.6, 1.0);
  P.tex(body, 'cell', colD, { s: 1.8, lo: 0.3, hi: 0.05, a: 0.6 });
  P.tex(body, 'blotch', colL, { s: 6, lo: 0.6, hi: 0.95, a: 0.35 });
  P.texR(body, 'cell', { s: 1.8, lo: 0.3, hi: 0.05, a: 0.4, down: true });
  // vertical ridges
  const rd = new Shape();
  for (let i = 0; i < 7; i++) { const t = (i + 0.5) / 7, x = lerp(-5.6, 5.6, t); rd.M(x * 0.7, 8.8).C(x * 0.9, 4, x * 1.06, -2, x, -7.2); }
  P.seam(rd, { w: 0.4, a: 0.45, hi: 0.3, clip: body });
  // the rim and the dark osculum
  const rim = new Shape().M(-6.4, -7.0).Q(0, -9.0, 6.4, -7.0).Q(0, -4.6, -6.4, -7.0).Z();
  P.plate(rim, colL, { m: 'matte', h: 0.78, bev: 0.5, ao: 0.2, hi: 0.4 });
  const os = new Shape().M(-5.2, -7.0).Q(0, -8.4, 5.2, -7.0).Q(0, -5.6, -5.2, -7.0).Z();
  P.recess(os, [36, 16, 14], { h: 0.3, lo: 0.8 });
  mound(P, 0, 9.0, 12.4, 1.2);
});

// giant clam, slightly open: fluted valves, an iridescent mantle in the gap, a pearl glowing inside
def('huitre', 13, 8, (P) => {
  const { A } = P;
  const sh = [222, 214, 196], shD = [146, 136, 118], hx = -5.6, hy = 2.2;
  // fluted valve: a fan of bold ribs radiating from the hinge (at the back, left)
  const valve = (sh0, ribs, up) => {
    P.plate(sh0, sh, { m: 'matte', h: up ? 0.76 : 0.6, bev: 1.2, hi: 0.45, lo: 0.25, gloss: up ? 0.12 : 0 });
    const rb = new Shape();
    for (let i = 0; i < ribs; i++) { const a = up ? rad(-62 + i * 10) : rad(-14 + i * 8.5), r = 13; rb.M(hx, hy).L(hx + Math.cos(a) * r, hy + Math.sin(a) * r); }
    P.seam(rb, { w: 0.55, a: 0.32, hi: 0.4, clip: sh0 });
    P.tex(sh0, 'streak', shD, { s: 3, lo: 0.5, hi: 0.9, a: 0.45, sy: 0.3 });
    P.tex(sh0, 'blotch', [190, 170, 150], { s: 4, lo: 0.6, hi: 0.95, a: 0.4 });
  };
  // lower valve
  const lo = new Shape().M(hx, hy).C(-6.4, 3.8, -2.0, 4.0, 2.4, 3.9).C(5.0, 3.8, 6.4, 3.0, 6.3, 1.0);
  for (let i = 0; i < 5; i++) { const x0 = lerp(6.3, -4.0, i / 5), x1 = lerp(6.3, -4.0, (i + 1) / 5), y0 = lerp(1.0, 1.9, i / 5), y1 = lerp(1.0, 1.9, (i + 1) / 5); lo.Q((x0 + x1) / 2, (y0 + y1) / 2 - 0.9, x1, y1); }
  lo.Z();
  valve(lo, 12, false);
  // the open gap: the fleshy iridescent mantle, the pearl glowing in the shadow
  const gap = new Shape().M(hx + 0.6, hy - 0.2).L(6.2, 0.9).C(5.6, -1.2, 4.6, -2.4, 3.4, -2.8).Z();
  P.recess(gap, [24, 30, 40], { h: 0.4, lo: 0.7 });
  const mant = new Shape().M(-3.4, 1.4).C(0, 0.6, 3.8, 0.4, 6.0, 0.9).C(5.0, 1.6, 0.4, 2.0, -3.4, 1.4).Z();
  fishBody(P, mant, { stops: [[0, [50, 150, 190]], [1, [30, 90, 140]]], sheen: 0.3, h: 0.55, bev: 0.3, in: 0.3,
    pattern: (Q) => { spots(Q, mant.b, 14, 0.06, 0.14, [140, 250, 240], 0.85); } });
  dot(P, 2.6, -0.4, 2.2, GLOW.warm, 0.55, { albedo: false });
  const pearl = circ(2.6, -0.3, 0.68);
  P.plate(pearl, [250, 244, 236], { m: 'white', h: 0.8, bev: 0.4, ao: 0.4, hi: 0.7, gloss: 0.5 });
  const ge = P.E.createRadialGradient(2.4, -0.5, 0, 2.6, -0.3, 0.7); ge.addColorStop(0, 'rgb(255,246,230)'); ge.addColorStop(1, 'rgb(120,96,70)');
  P.E.fillStyle = ge; P.E.fill(pearl.p);
  A.fillStyle = 'rgba(255,255,255,0.9)'; A.beginPath(); A.arc(2.36, -0.55, 0.17, 0, TAU); A.fill();
  // upper valve, lifted on its hinge
  const up = new Shape().M(hx, hy - 0.4).C(-6.6, -2.4, -3.6, -3.9, 0.0, -3.9).C(2.0, -3.9, 3.2, -3.4, 3.6, -3.0);
  for (let i = 0; i < 5; i++) { const t0 = i / 5, t1 = (i + 1) / 5; const x0 = lerp(3.6, hx + 0.8, t0), y0 = lerp(-3.0, hy - 0.6, t0), x1 = lerp(3.6, hx + 0.8, t1), y1 = lerp(-3.0, hy - 0.6, t1); up.Q((x0 + x1) / 2 + 0.7, (y0 + y1) / 2 + 0.5, x1, y1); }
  up.Z();
  valve(up, 9, true);
  // the mantle spills over the lip in a vivid scalloped edge
  const lipM = new Shape().M(3.6, -3.0).Q(4.4, -2.0, 5.0, -1.2).Q(4.0, -1.6, 3.2, -2.3).Z();
  fishBody(P, lipM, { stops: [[0, [70, 200, 210]], [1, [40, 110, 170]]], sheen: 0.3, h: 0.7, bev: 0.2, in: 0.2 });
  barnacles(P, [[-3.6, -2.2, 0.6], [-1.4, 3.0, 0.5]], 0.4, { c: [200, 196, 180] });
});

// a spiral shell lying on the sand: cream with brown bands, a pearly pink aperture
def('coquillage', 6, 5, (P) => {
  const { A } = P;
  const sh = blob([[2.9, 1.0], [2.0, -0.6], [0.4, -1.4], [-1.4, -1.9], [-2.9, -2.2], [-2.4, -1.0], [-1.6, 0.2], [-0.6, 1.4], [1.0, 2.0], [2.4, 1.8]], 1);
  fishBody(P, sh, { stops: [[0, [242, 228, 204]], [1, [206, 184, 150]]], sheen: 0.25, h: 0.75, bev: 0.9, in: 0.3,
    pattern: (Q) => { for (let i = 0; i < 6; i++) { const x = 2.2 - i * 0.85; stroke(Q, new Shape().M(x + 0.4, -2).Q(x - 0.3, 0, x + 0.3, 2.2), [170, 90, 50], 0.28, 0.55); } spots(Q, sh.b, 18, 0.05, 0.12, [120, 60, 30], 0.7); } });
  // spire whorls
  P.seam(new Shape().M(-0.6, -1.5).Q(-1.6, -1.4, -2.2, -1.9).M(0.8, -1.0).Q(-0.4, -0.6, -1.2, -1.2), { w: 0.1, a: 0.4, hi: 0.3 });
  // aperture
  const ap = new Shape().M(2.9, 1.0).C(2.4, 0.2, 1.2, 0.2, 0.6, 1.0).C(1.0, 1.8, 2.2, 2.0, 2.9, 1.0).Z();
  P.plate(ap, [246, 196, 196], { m: 'glass', h: 0.65, bev: 0.3, ao: 0.3, hi: 0.6, lo: 0.2, gloss: 0.4 });
  mound(P, 0, 2.5, 6.0, 0.7);
});
// ===== minerals: collectible crystal clusters on a rock base (bright emissive cores), ore nodule, pearl

function rockLump(P, pts, col = [74, 72, 70]) {
  const sh = blob(pts, 1);
  P.plate(sh, col, { m: 'matte', h: 0.5, bev: 1.0, edge: 0.25, hi: 0.3, lo: 0.25, ao: 0.4 });
  P.tex(sh, 'blotch', shade(col, 0.55), { s: 4, lo: 0.5, hi: 0.85, a: 0.6 });
  P.tex(sh, 'grain', mix(col, WHITE, 0.35), { s: 2.2, lo: 0.7, hi: 0.95, a: 0.5 });
  P.tex(sh, 'blotch', [150, 140, 110], { s: 5, lo: 0.7, hi: 0.95, a: 0.4 });
  P.texR(sh, 'grain', { s: 2.4, lo: 0.6, hi: 0.95, a: 0.3 });
  return sh;
}

function crystalCluster(P, col, dark, light, s = 1) {
  const rng = P.rng, by = 5.0 * s;
  dot(P, 0, by - 1.2 * s, 4.6 * s, col, 0.35, { albedo: false });
  rockLump(P, [[-4.6, 6.6 * s], [-4.2, 4.6 * s], [-2.0, 3.8 * s], [1.2, 3.9 * s], [3.8, 4.4 * s], [4.7, 6.6 * s]]);
  // a fan of prisms at varied angles and lengths, back to front, the tallest in the middle
  const n = 7, parts = [];
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1), a = lerp(-0.78, 0.78, t) + (rng() - 0.5) * 0.18;
    const len = lerp(3.4, 10.0, Math.pow(1 - Math.abs(t - 0.5) * 2, 0.8)) * lerp(0.78, 1.08, rng());
    parts.push({ x: lerp(-2.8, 2.8, t) + (rng() - 0.5) * 0.6, a, len, w: lerp(0.62, 1.55, len / 10), d: rng() });
  }
  parts.sort((p, q) => p.d - q.d);
  for (const p of parts) prism(P, p.x * s, by - 0.2 * s, p.a, p.len * s, p.w * s, col, { dark, light, glow: lerp(0.7, 1.0, p.d), h: 0.8 + p.d * 0.06, tip: lerp(0.9, 1.4, rng()) });
  prism(P, -1.9 * s, 6.0 * s, -1.1, 1.8 * s, 0.5 * s, col, { dark, light, glow: 0.8 });
  prism(P, 2.3 * s, 6.1 * s, 1.15, 1.5 * s, 0.45 * s, col, { dark, light, glow: 0.8 });
  sparkle(P, -0.8 * s, -3.0 * s, 1.0 * s, 0.75);
}

def('cristal_bleu', 10, 14, (P) => crystalCluster(P, [70, 160, 255], [16, 36, 100], [210, 236, 255]));
def('cristal_rouge', 10, 14, (P) => crystalCluster(P, [255, 60, 84], [96, 8, 28], [255, 196, 206]));
def('cristal_vert', 10, 14, (P) => crystalCluster(P, [60, 255, 150], [8, 86, 52], [204, 255, 226]));
def('cristal_or', 9, 12, (P) => { P.scale(0.86); crystalCluster(P, [255, 196, 70], [120, 70, 10], [255, 244, 200]); });

// polymetallic nodule: a dark lumpy ore with bronze glints and faintly glowing veins
def('minerai', 11, 8, (P) => {
  const { A } = P;
  const sh = blob([[5.2, 0.6], [4.4, -2.4], [1.6, -3.6], [-1.8, -3.5], [-4.6, -2.0], [-5.2, 0.8], [-3.6, 3.2], [0.0, 3.7], [3.4, 3.2]], 1);
  P.plate(sh, [58, 54, 52], { m: 'steel', h: 0.7, bev: 2.0, edge: 0.3, hi: 0.4, lo: 0.3, gloss: 0.2 });
  P.tex(sh, 'cell', [30, 28, 28], { s: 2.6, lo: 0.3, hi: 0.0, a: 0.6 });
  P.tex(sh, 'blotch', [150, 110, 70], { s: 4, lo: 0.6, hi: 0.9, a: 0.5 });
  P.tex(sh, 'blotch', [190, 196, 200], { s: 3, lo: 0.75, hi: 0.95, a: 0.45 });
  P.texR(sh, 'cell', { s: 2.6, lo: 0.6, hi: 0.1, a: 0.45 });
  // metallic veins, hot gold in the emissive: a branching crack network
  const vn = new Shape(), rng = P.rng;
  const walk = (x, y, a, n, depth) => { vn.M(x, y); for (let i = 0; i < n; i++) { a += (rng() - 0.5) * 0.9; x += Math.cos(a) * 0.9; y += Math.sin(a) * 0.9; vn.L(x, y); if (depth < 2 && rng() < 0.22) { walk(x, y, a + (rng() < 0.5 ? 1 : -1) * 0.9, 3, depth + 1); vn.M(x, y); } } };
  walk(-4.0, -0.8, -0.25, 9, 0); walk(-1.2, 2.6, -0.6, 5, 1);
  P.A.save(); P.A.clip(sh.p); P.eline(vn, [255, 170, 60], 0.26, { core: 0.6, h: 0.75 }); P.A.restore();
  for (const [x, y, r] of [[2.6, -2.0, 0.5], [-3.0, 1.7, 0.36], [0.4, 2.2, 0.3], [-1.0, -2.6, 0.28]]) {
    const nd = circ(x, y, r);
    P.plate(nd, [220, 180, 110], { m: 'gold', h: 0.85, bev: 0.25, ao: 0.4, hi: 0.7 });
  }
  dot(P, 0.4, -0.6, 3.4, [255, 150, 50], 0.25, { albedo: false });
  sparkle(P, -1.6, -2.4, 0.9, 0.8);
});

// a lustrous pearl
def('perle', 5, 5, (P) => {
  const { A, E } = P;
  dot(P, 0, 0, 2.5, [255, 236, 220], 0.22, { albedo: false });
  const sh = circ(0, 0, 2.0);
  P.plate(sh, [222, 216, 210], { m: 'ceramic', h: 0.9, bev: 1.4, edge: 0.4, hi: 0.6, lo: 0.3, gloss: 0.5, gs: 0.4 });
  if (A.createConicGradient) {
    const cg = A.createConicGradient(0.6, 0, 0);
    [[0, [255, 210, 230]], [0.3, [210, 230, 255]], [0.6, [230, 255, 230]], [1, [255, 210, 230]]].forEach(([t, c]) => cg.addColorStop(t, css(c, 0.4)));
    A.save(); A.clip(sh.p); A.globalCompositeOperation = 'source-atop'; A.fillStyle = cg; A.fillRect(-2, -2, 4, 4); A.restore();
  }
  airbrush(P, circ(0.8, 0.9, 1.5), [96, 88, 104], 0.5, 0.8, { clip: sh });
  A.fillStyle = 'rgba(255,255,255,0.95)'; A.beginPath(); A.ellipse(-0.7, -0.75, 0.55, 0.32, -0.6, 0, TAU); A.fill();
  A.fillStyle = 'rgba(255,255,255,0.4)'; A.beginPath(); A.arc(0.7, 0.8, 0.25, 0, TAU); A.fill();
  const pg = P.E.createRadialGradient(-0.5, -0.5, 0, 0, 0, 2.0);
  pg.addColorStop(0, 'rgb(70,66,62)'); pg.addColorStop(0.6, 'rgb(30,28,27)'); pg.addColorStop(1, 'rgb(12,12,12)');
  P.E.save(); P.E.globalCompositeOperation = 'lighter'; P.E.fillStyle = pg; P.E.fill(sh.p); P.E.restore();
});
// ===== wrecks and ruins: weathered steel, rust, barnacles, algae; eroded stone with faint runes (base at the bottom)

// weathered steel plating over a shape: rust blooms, runs, grime, sparse growth
function rustSteel(P, sh, o = {}) {
  const k = o.rust ?? 1;
  P.plate(sh, o.c || [74, 66, 60], { m: 'matte', h: o.h ?? 0.6, bev: o.bev ?? 1.6, edge: o.edge ?? 0.3, hi: 0.3, lo: 0.3, ao: o.ao ?? 0.4 });
  P.tex(sh, 'blotch', C.rustD, { s: o.s ?? 16, lo: 0.4, hi: 0.8, a: 0.55 * k });
  P.tex(sh, 'blotch', C.rust, { s: (o.s ?? 16) * 0.7, lo: 0.55, hi: 0.9, a: 0.6 * k });
  P.tex(sh, 'streak', C.rustL, { s: (o.s ?? 16) * 0.8, lo: 0.62, hi: 0.95, a: 0.45 * k, sy: 2.5 });
  P.tex(sh, 'streak', [30, 24, 20], { s: (o.s ?? 16) * 0.6, lo: 0.6, hi: 0.95, a: 0.35, sy: 3 });
  P.tex(sh, 'grain', [20, 18, 16], { s: 5, lo: 0.6, hi: 0.95, a: 0.4 });
  P.tex(sh, 'blotch', [90, 110, 70], { s: 10, lo: 0.75, hi: 0.95, a: 0.35 });
  P.texR(sh, 'blotch', { s: 7, lo: 0.6, hi: 0.95, a: 0.25 });
  P.texR(sh, 'grain', { s: 4, lo: 0.7, hi: 0.95, a: 0.2, down: true });
}
function porthole(P, x, y, r) {
  P.plate(circ(x, y, r * 1.35), [96, 70, 50], { m: 'gold', h: 0.72, bev: r * 0.4, ao: 0.4, hi: 0.4, lo: 0.4 });
  P.recess(circ(x, y, r), [14, 18, 20], { h: 0.45, lo: 0.8 });
  P.A.fillStyle = 'rgba(120,160,150,0.25)'; P.A.beginPath(); P.A.ellipse(x - r * 0.3, y - r * 0.3, r * 0.4, r * 0.25, -0.6, 0, TAU); P.A.fill();
  rustRun(P, x, y + r * 1.2, r * 4, r * 0.9, C.rustL, 0.5);
}
// a growth of anemones and sponges on a wreck (small, cheap)
function growth(P, pts, s = 1) {
  const rng = P.rng;
  for (const [x, y] of pts) {
    const k = rng();
    if (k < 0.4) { const sh = oval(x, y - 0.5 * s, 0.9 * s, 0.6 * s); P.plate(sh, k < 0.2 ? [128, 98, 62] : [112, 70, 82], { m: 'matte', h: 0.7, bev: 0.3, ao: 0.45, hi: 0.2, lo: 0.25 }); P.tex(sh, 'cell', [80, 40, 40], { s: 1.2, lo: 0.3, hi: 0.0, a: 0.5 }); }
    else if (k < 0.7) { const t = new Shape(); for (let i = 0; i < 7; i++) { const a = rad(-160 + i * 23); t.M(x, y).Q(x + Math.cos(a) * 0.6 * s, y + Math.sin(a) * 0.9 * s, x + Math.cos(a) * 1.1 * s, y + Math.sin(a) * 1.0 * s - 0.4 * s); } stroke(P, t, [214, 150, 170], 0.22 * s, 0.8, { op: 'source-over' }); }
    else barnacles(P, [[x, y, s]], 0.45);
  }
}

// the sunken ship, broken in two, settled in the silt
def('epave', 140, 56, (P) => {
  const { A } = P;
  const deckFuzz = [96, 112, 54];
  // the stern half (left), settled slightly nose-down
  P.save(); P.translate(-36, 1.2); P.rotate(-0.045);
  const sternHouse = new Shape().M(-24, -8).L(-23, -20.6).L(-6, -21.4).L(-4.6, -12.0).L(-2.4, -12.4).L(-2.0, -8).Z();
  rustSteel(P, sternHouse, { c: [104, 106, 96], s: 12 });
  for (let x = -21; x < -6; x += 3.6) { P.recess(rrect(x, -18.8, 2.2, 1.8, 0.3), [12, 16, 18], { h: 0.4 }); rustRun(P, x + 1.1, -17, 4, 1.4, C.rust, 0.45); }
  for (let x = -21; x < -4; x += 3.0) porthole(P, x, -13.2, 0.55);
  // collapsed funnel leaning back
  const fun = poly([[-17.6, -21.0, 0.4], [-15.4, -29.6, 0.6], [-10.6, -29.0, 0.6], [-11.4, -21.2, 0.4]]);
  rustSteel(P, fun, { c: [86, 60, 48], s: 10 });
  P.seam(line([[-16.6, -26.4], [-11.0, -26.0]]), { w: 0.4, a: 0.5 });
  const hullS = new Shape().M(-33.4, -9.0).L(27.8, -8.6).L(29.4, -6.2).L(27.0, -3.0).L(27.6, -1.4).L(26.0, 1.6).L(29.2, 3.2).L(27.8, 5.0).L(28.6, 8.6).L(25.6, 11.4).L(26.4, 13.2).L(24.8, 16.8).L(27.0, 19.4).L(25.6, 24.0)
    .L(-26.0, 24.6).C(-31.0, 22.0, -33.6, 14.0, -34.2, 6.0).C(-34.6, -1.0, -34.4, -6.0, -33.4, -9.0).Z();
  rustSteel(P, hullS, { s: 18, bev: 2.4, c: [60, 60, 60], rust: 0.62 });
  // old antifouling paint near the keel
  const af = new Shape().M(-36, 10).C(-10, 12.4, 10, 12.0, 30, 11.4).L(30, 26).L(-36, 26).Z();
  A.save(); A.clip(hullS.p); decal(P, af, [100, 46, 36], 0.32); A.restore();
  P.tex(hullS, 'blotch', [60, 26, 20], { s: 12, lo: 0.5, hi: 0.9, a: 0.4 });
  // strakes, frames and rivets
  const st = new Shape();
  for (const y of [-3.0, 6.0, 15.0]) st.M(-35, y + 0.0).L(29, y - 0.2);
  for (let x = -26; x < 26; x += 11.0) st.M(x, -8.8).L(x - 0.2, 24.4);
  P.seam(st, { w: 0.3, a: 0.3, hi: 0.1, clip: hullS });
  for (let x = -29; x < 26; x += 2.5) for (const y of [-2.6, 6.4]) if (P.rng() > 0.3) P.rivets([[x, y]], 0.16, [120, 100, 86]);
  for (let x = -28; x < 24; x += 4.6) porthole(P, x, -5.6, 0.7);
  // the torn end: exposed frames, the dark inside, bent plates
  const torn = new Shape().M(27.8, -8.6).L(29.4, -6.2).L(27.0, -3.0).L(27.6, -1.4).L(26.0, 1.6).L(29.2, 3.2).L(27.8, 5.0).L(28.6, 8.6).L(25.6, 11.4).L(26.4, 13.2).L(24.8, 16.8).L(27.0, 19.4).L(25.6, 24.0).L(22.0, 24.0).L(23.4, 19.6).L(21.6, 15.0).L(22.4, 10.6).L(21.0, 7.0).L(23.6, 3.4).L(22.0, -1.0).L(23.0, -5.4).L(22.6, -8.6).Z();
  P.recess(torn, [16, 12, 10], { h: 0.3, lo: 0.8 });
  for (const y of [-3.0, 3.6, 10.4, 17.0]) pipe(P, line([[22.0, y], [27.6, y + 0.6]]), 0.7, [90, 60, 44], { h: 0.6 });
  for (const x of [23.0, 25.6]) pipe(P, line([[x, -8], [x - 0.6, 23]]), 0.8, [86, 58, 42], { h: 0.6 });
  for (const [y0, y1, dx] of [[-8.4, -3.2, 3.2], [4.0, 9.4, 2.6], [15.6, 20.8, 3.6]]) {
    const fl = new Shape().M(26.6, y0).C(28.6, y0 - 0.4, 29.6 + dx * 0.4, (y0 + y1) / 2 - 1, 27.4 + dx, (y0 + y1) / 2 + 0.6).C(28.4, y1 - 0.6, 27.6, y1, 26.2, y1).Z();
    rustSteel(P, fl, { c: [64, 60, 58], s: 6, bev: 0.4, rust: 0.8 });
  }
  stroke(P, torn, [200, 150, 110], 0.22, 0.45, { op: 'source-over' });
  // deck edge with a rail and its growth
  pipe(P, line([[-33.4, -9.4], [27.6, -9.0]]), 0.9, [92, 80, 70], { h: 0.7 });
  const rail = new Shape();
  for (let x = -32; x < 26; x += 3.0) if (P.rng() > 0.25) rail.M(x, -9.4).L(x + (P.rng() - 0.5) * 0.6, -11.8 + P.rng() * 0.8);
  rail.M(-32, -11.7).L(-4, -11.6).M(4, -11.5).L(16, -11.2);
  stroke(P, rail, [90, 70, 56], 0.3, 0.95, { op: 'source-over' });
  fuzz(P, [[-33, -9.6], [27, -9.2]], 1.2, 70, deckFuzz, { w: 0.3 });
  fuzz(P, [[-23, -20.8], [-6, -21.6]], 1.0, 24, deckFuzz, { w: 0.28 });
  P.tex(hullS, 'blotch', [70, 92, 46], { s: 14, lo: 0.62, hi: 0.9, a: 0.55 });
  growth(P, [[-28, 2], [-12, 4], [-2, 20], [8, 9], [16, 16], [20, 3]], 1.2);
  barnacles(P, [[-26, 16], [-24.6, 17.2, 0.7], [-8, 18.2], [6, 17], [4.4, 18.4, 0.7]], 0.7, { c: [160, 156, 142] });
  P.restore();
  // the bow half (right), tilted up as it settled
  P.save(); P.translate(36, -0.4); P.rotate(-0.1);
  const hullB = new Shape().M(-27.2, -6.2).L(-25.8, -4.6).L(-28.4, -1.6).L(-26.6, 0.4).L(-27.2, 3.8).L(-24.6, 6.2).L(-27.6, 9.4).L(-26.2, 12.6).L(-28.2, 15.4).L(-25.4, 19.0).L(-26.0, 21.4).L(-24.4, 24.0)
    .L(14.0, 24.0).C(24.0, 22.0, 30.4, 12.0, 32.6, -4.0).C(33.2, -9.0, 33.4, -12.6, 33.0, -15.0).C(24, -11.6, 8, -9.6, -27.2, -8.4).Z();
  rustSteel(P, hullB, { s: 18, bev: 2.4, c: [60, 60, 60], rust: 0.62 });
  const af2 = new Shape().M(-30, 11.8).C(0, 12.0, 20, 10.0, 34, 2.0).L(34, 26).L(-30, 26).Z();
  A.save(); A.clip(hullB.p); decal(P, af2, [100, 46, 36], 0.32); A.restore();
  const st2 = new Shape();
  for (const y of [-1.6, 7.4, 16.4]) st2.M(-29, y).C(0, y - 0.4, 18, y - 1.6 - (y + 3) * 0.05, 34, y - 4 - (y + 3) * 0.3);
  for (let x = -18; x < 30; x += 11.0) st2.M(x, -9.6 - Math.max(0, x) * 0.12).L(x - 0.2 - Math.max(0, x - 14) * 0.2, 24.4);
  P.seam(st2, { w: 0.3, a: 0.3, hi: 0.1, clip: hullB });
  for (let x = -22; x < 26; x += 4.6) porthole(P, x, -5.0 - Math.max(0, x) * 0.08, 0.7);
  const torn2 = new Shape().M(-27.2, -8.4).L(-27.2, -6.2).L(-25.8, -4.6).L(-28.4, -1.6).L(-26.6, 0.4).L(-27.2, 3.8).L(-24.6, 6.2).L(-27.6, 9.4).L(-26.2, 12.6).L(-28.2, 15.4).L(-25.4, 19.0).L(-26.0, 21.4).L(-24.4, 24.0).L(-20.8, 24.0).L(-22.6, 19.4).L(-21.0, 15.8).L(-22.8, 11.0).L(-20.6, 6.4).L(-22.2, 2.0).L(-20.8, -2.6).L(-22.4, -8.4).Z();
  P.recess(torn2, [16, 12, 10], { h: 0.3, lo: 0.8 });
  for (const y of [-3.0, 3.6, 10.4, 17.0]) pipe(P, line([[-26.6, y + 0.4], [-21.4, y]]), 0.7, [90, 60, 44], { h: 0.6 });
  for (const [y0, y1, dx] of [[-7.6, -2.0, 3.0], [7.0, 12.4, 3.4], [17.6, 22.6, 2.4]]) {
    const fl = new Shape().M(-25.6, y0).C(-27.8, y0 - 0.4, -28.8 - dx * 0.4, (y0 + y1) / 2 - 1, -26.6 - dx, (y0 + y1) / 2 + 0.6).C(-27.6, y1 - 0.6, -26.8, y1, -25.2, y1).Z();
    rustSteel(P, fl, { c: [64, 60, 58], s: 6, bev: 0.4, rust: 0.8 });
  }
  stroke(P, torn2, [200, 150, 110], 0.22, 0.45, { op: 'source-over' });
  // forecastle and a broken mast stump, the anchor hawse
  const fc = poly([[14, -10.4, 0.4], [14.8, -14.6, 0.4], [30.6, -17.0, 0.4], [33.0, -15.0, 0.4]]);
  rustSteel(P, fc, { c: [88, 84, 76], s: 10 });
  const stump = poly([[2.0, -9.6, 0.2], [2.4, -20.4], [3.4, -21.6], [4.0, -19.6], [4.6, -20.8], [4.4, -9.8, 0.2]]);
  rustSteel(P, stump, { c: [80, 70, 62], s: 6, bev: 0.6 });
  cylShadeV(P, stump, 2.0, 4.6);
  P.recess(circ(27.4, -9.4, 1.1), [16, 12, 10], { h: 0.4 });
  rustRun(P, 27.4, -8.2, 6, 1.6, C.rustL, 0.6);
  pipe(P, path([[-27, -8.8], [0, -9.7], [20, -11.4], [32.8, -15.3]]), 0.9, [92, 80, 70], { h: 0.7 });
  fuzz(P, [[-26, -9.0], [0, -9.9], [20, -11.6], [32, -15.4]], 1.2, 60, deckFuzz, { w: 0.3 });
  P.tex(hullB, 'blotch', [70, 92, 46], { s: 14, lo: 0.62, hi: 0.9, a: 0.55 });
  growth(P, [[-18, 3], [0, 6], [10, 18], [24, 12], [-14, 10]], 1.2);
  barnacles(P, [[-14, 18], [-12.6, 19.2, 0.7], [16, 17], [24, 8]], 0.7, { c: [160, 156, 142] });
  P.restore();
  // debris in the gap and the silt that half buries it all
  for (const [x, y, w, h, a] of [[-6, 19, 9, 1.6, 0.4], [1, 21, 7, 1.4, -0.5], [-2, 16.4, 6, 1.2, 1.1]]) P.at(x, y, a, () => rustSteel(P, rrect(-w / 2, -h / 2, w, h, 0.3), { s: 6, bev: 0.4 }));
  const silt = new Shape().M(-70, 28).C(-68, 24.6, -62, 23.0, -56, 23.6).C(-48, 24.4, -44, 21.8, -36, 22.8).C(-26, 24.0, -16, 21.0, -6, 22.4).C(2, 23.6, 6, 21.6, 14, 22.6).C(24, 23.8, 30, 21.4, 40, 22.8).C(50, 24.0, 58, 22.6, 64, 24.0).C(67, 24.8, 69, 26.0, 70, 28).Z();
  airbrush(P, new Shape().rect(-70, 20.4, 140, 3.6), [10, 8, 6], 0.45, 2.0);
  P.plate(silt, [132, 120, 98], { m: 'matte', h: 0.4, bev: 2.0, edge: 0.2, hi: 0.2, lo: 0.1, ao: 0.5 });
  P.tex(silt, 'grain', C.siltD, { s: 4, lo: 0.5, hi: 0.95, a: 0.55 });
  P.tex(silt, 'blotch', [86, 78, 62], { s: 14, lo: 0.45, hi: 0.85, a: 0.5 });
  P.tex(silt, 'blotch', [176, 164, 136], { s: 9, lo: 0.7, hi: 0.95, a: 0.35 });
});

// a broken steel mast with a crosstree and hanging cables (base at the bottom)
def('epave_mat', 10, 70, (P) => {
  const top = -28.6;
  // hanging cable remnants (behind)
  stroke(P, path([[-3.8, -17.4], [-3.0, -6], [-1.6, 6], [-2.4, 18]]), [60, 50, 44], 0.28, 0.9, { op: 'source-over' });
  stroke(P, path([[3.9, -17.0], [3.2, -10], [4.0, -2], [3.4, 4]]), [60, 50, 44], 0.24, 0.9, { op: 'source-over' });
  const mast = new Shape().M(-1.3, 34.0).L(-0.75, top + 1.6).L(-0.4, top - 0.4).L(0.0, top + 0.8).L(0.35, top - 1.2).L(0.75, top + 1.0).L(1.3, 34.0).Z();
  rustSteel(P, mast, { c: [84, 74, 66], s: 8, bev: 0.6 });
  cylShadeV(P, mast, -1.3, 1.3, 1.1);
  for (let y = 30; y > top + 4; y -= 7.0) { P.seam(line([[-1.4, y], [1.4, y]]), { w: 0.2, a: 0.5, clip: mast }); P.rivets([[-0.7, y - 0.6], [0.7, y - 0.6]], 0.14, [120, 100, 86]); }
  // crosstree with its braces
  P.at(0, -17.4, -0.06, () => {
    const ct = rrect(-4.6, -0.45, 9.2, 0.9, 0.3);
    rustSteel(P, ct, { c: [84, 74, 66], s: 6, bev: 0.3 });
    pipe(P, line([[-3.4, 0.4], [-0.8, 3.6]]), 0.32, [80, 66, 56], { h: 0.6 });
    pipe(P, line([[3.4, 0.4], [0.8, 3.6]]), 0.32, [80, 66, 56], { h: 0.6 });
  });
  // a lamp bracket, growth and fuzz
  P.plate(rrect(0.9, -9.0, 1.6, 1.0, 0.3), [70, 60, 54], { m: 'matte', h: 0.7, bev: 0.2 });
  growth(P, [[-1.0, 8], [1.0, -4], [-0.8, 20], [0.9, 27], [-1.0, -12]], 0.9);
  fuzz(P, [[-4.4, -17.9], [4.4, -18.4]], 1.1, 20, [96, 112, 54], { w: 0.22 });
  // deck plate and silt at the base
  const dp = poly([[-4.8, 35], [-4.4, 32.6, 0.3], [4.6, 32.4, 0.3], [4.8, 35]]);
  rustSteel(P, dp, { s: 6, bev: 0.4 });
  P.plate(rrect(-2.0, 31.2, 4.0, 1.6, 0.4), [80, 70, 62], { m: 'matte', h: 0.7, bev: 0.3 });
  mound(P, 0, 35, 10, 1.6, C.silt);
});

// iron-bound chest, the lid ajar, gold glinting in the gap
def('coffre', 18, 13, (P) => {
  const { A, E } = P;
  const wood = [92, 64, 42], woodD = [52, 36, 24], iron = [70, 62, 58];
  const box = rrect(-8.0, -1.6, 16.0, 7.6, 0.6);
  P.plate(box, wood, { m: 'matte', h: 0.6, bev: 1.0, hi: 0.3, lo: 0.3 });
  P.tex(box, 'streak', woodD, { s: 6, lo: 0.45, hi: 0.85, a: 0.6, rot: Math.PI / 2, sy: 3 });
  P.tex(box, 'blotch', [50, 60, 30], { s: 6, lo: 0.65, hi: 0.95, a: 0.4 });
  for (const y of [0.9, 3.4]) P.seam(line([[-8, y], [8, y]]), { w: 0.18, a: 0.5, clip: box });
  // the gap under the lid: darkness and gold light
  const gap = new Shape().M(-7.6, -1.6).L(7.6, -1.6).L(7.2, -2.5).L(-7.2, -2.9).Z();
  P.recess(gap, [20, 12, 6], { h: 0.4 });
  P.glow(new Shape().M(-7.0, -1.7).L(7.0, -1.7).L(6.8, -2.3).L(-6.8, -2.6).Z(), [255, 190, 70], { core: 0.7, h: 0.45, aw: 0.6 });
  for (const [x, r] of [[-3.6, 0.7], [-1.4, 0.6], [1.2, 0.75], [3.8, 0.6]]) { P.plate(oval(x, -2.0, r, r * 0.4), [236, 184, 80], { m: 'gold', h: 0.6, bev: 0.15, ao: 0.2, hi: 0.7 }); }
  dot(P, 0, -1.9, 4.0, [255, 180, 60], 0.45, { albedo: false });
  // the lid: a barrel top raised slightly
  P.at(-8.0, -2.6, -0.06, () => {
    const lid = new Shape().M(0, 0).L(0, -2.2).C(0.6, -4.4, 15.4, -4.4, 16.0, -2.2).L(16.0, 0).Z();
    P.plate(lid, shade(wood, 1.05), { m: 'matte', h: 0.72, bev: 1.0, hi: 0.35, lo: 0.3 });
    P.tex(lid, 'streak', woodD, { s: 6, lo: 0.45, hi: 0.85, a: 0.6, sy: 3 });
    for (const x of [1.2, 7.4, 13.8]) { const b = rrect(x, -4.2, 1.2, 4.3, 0.2); P.plate(b, iron, { m: 'gun', h: 0.8, bev: 0.25, ao: 0.4, hi: 0.4 }); P.tex(b, 'blotch', C.rust, { s: 3, lo: 0.5, hi: 0.85, a: 0.6 }); P.rivets([[x + 0.6, -3.4], [x + 0.6, -1.0]], 0.18, [110, 96, 88]); }
  });
  // iron bands, corner brackets, the lock
  for (const x of [-6.8, -0.6, 5.6]) { const b = rrect(x, -1.6, 1.2, 7.6, 0.2); P.plate(b, iron, { m: 'gun', h: 0.72, bev: 0.25, ao: 0.4, hi: 0.4 }); P.tex(b, 'blotch', C.rust, { s: 3, lo: 0.5, hi: 0.85, a: 0.6 }); P.rivets([[x + 0.6, 0.0], [x + 0.6, 2.6], [x + 0.6, 5.0]], 0.17, [110, 96, 88]); }
  const lk = rrect(-1.2, -1.2, 2.4, 2.8, 0.4);
  P.plate(lk, [120, 96, 60], { m: 'gold', h: 0.8, bev: 0.3, ao: 0.4, hi: 0.5 });
  P.recess(new Shape().circle(0, -0.2, 0.32).add(rrect(-0.14, -0.1, 0.28, 0.8, 0.1)), [10, 8, 6], { h: 0.5 });
  barnacles(P, [[-7.0, 5.0, 0.8], [6.6, 4.6, 0.7], [7.2, 3.6, 0.5]], 0.5);
  fuzz(P, [[-8, -3.0], [8, -3.6]], 0.8, 22, [96, 112, 54], { w: 0.2 });
  mound(P, 0, 6.5, 18.0, 1.2, C.silt);
});

// amphora, upright, its foot sunk in silt, encrusted
def('amphore', 8, 15, (P) => {
  const tc = [176, 96, 58];
  // handles (behind the neck shape edges)
  for (const s of [-1, 1]) pipe(P, path([[s * 0.9, -5.6], [s * 2.6, -5.2], [s * 2.7, -3.4], [s * 2.0, -2.4]]), 0.6, shade(tc, 0.9), { h: 0.6 });
  const body = new Shape().M(-1.0, -6.6).L(-0.9, -4.6).C(-3.4, -3.6, -3.7, 0.4, -2.6, 3.6).C(-1.8, 5.4, -0.6, 6.2, 0, 7.2).C(0.6, 6.2, 1.8, 5.4, 2.6, 3.6).C(3.7, 0.4, 3.4, -3.6, 0.9, -4.6).L(1.0, -6.6).Z();
  P.plate(body, tc, { m: 'matte', h: 0.7, bev: 1.6, hi: 0.35, lo: 0.25, gloss: 0.08 });
  cylShadeV(P, body, -3.6, 3.6, 1.0);
  P.tex(body, 'blotch', [120, 60, 34], { s: 5, lo: 0.5, hi: 0.9, a: 0.5 });
  P.tex(body, 'blotch', C.coralline, { s: 4, lo: 0.7, hi: 0.92, a: 0.6 });
  P.tex(body, 'blotch', [210, 200, 170], { s: 3, lo: 0.75, hi: 0.95, a: 0.5 });
  P.texR(body, 'grain', { s: 2, lo: 0.7, hi: 0.95, a: 0.3 });
  P.plate(rrect(-1.4, -7.3, 2.8, 0.9, 0.4), shade(tc, 1.05), { m: 'matte', h: 0.8, bev: 0.3, ao: 0.3 });
  P.recess(oval(0, -7.2, 0.9, 0.25), [40, 20, 12], { h: 0.5 });
  P.seam(new Shape().M(-3.1, -2.2).Q(0, -1.4, 3.1, -2.2), { w: 0.14, a: 0.3, hi: 0.2, clip: body });
  barnacles(P, [[-2.0, 1.0, 0.8], [1.8, 2.6], [2.4, 1.6, 0.7], [-1.2, 3.8, 0.7], [0.6, -2.6, 0.6]], 0.45);
  mound(P, 0, 7.5, 8.0, 1.6, C.silt);
});

// an eroded statue of an unknown civilisation: a tall-headed robed figure holding an orb, faint runes glowing
const RUNE = [70, 220, 255];
function runes(P, x, y, w, h, n, a = 0.75) {
  const rng = P.rng, sh = new Shape();
  const cw = w / n;
  for (let i = 0; i < n; i++) {
    const cx = x + cw * (i + 0.5), s = Math.min(cw, h) * 0.38;
    // abstract glyphs built from rings, eyes, spirals and waves: never letters
    const k = Math.floor(rng() * 5);
    if (k === 0) { sh.M(cx + s, y).arc(cx, y, s, 0, TAU); sh.M(cx + s * 0.3, y).arc(cx, y, s * 0.3, 0, TAU); }
    else if (k === 1) { sh.M(cx - s, y).Q(cx, y - s * 1.1, cx + s, y).Q(cx, y + s * 1.1, cx - s, y); sh.M(cx + s * 0.25, y).arc(cx, y, s * 0.25, 0, TAU); }
    else if (k === 2) { const pts = []; for (let j = 0; j <= 14; j++) { const t = j / 14, a = t * 9.5, r = s * (0.15 + 0.85 * t); pts.push([cx + Math.cos(a) * r, y + Math.sin(a) * r]); } sh.M(pts[0][0], pts[0][1]); for (const q of pts.slice(1)) sh.L(q[0], q[1]); }
    else if (k === 3) { sh.M(cx - s, y - s * 0.4).Q(cx - s * 0.5, y - s, cx, y - s * 0.4).Q(cx + s * 0.5, y + s * 0.2, cx + s, y - s * 0.4); sh.M(cx - s, y + s * 0.5).Q(cx - s * 0.5, y - s * 0.1, cx, y + s * 0.5).Q(cx + s * 0.5, y + s * 1.1, cx + s, y + s * 0.5); }
    else { sh.M(cx + s, y + s * 0.7).arc(cx, y + s * 0.7, s, 0, Math.PI, true); sh.M(cx + s * 0.2, y - s * 0.5).arc(cx, y - s * 0.5, s * 0.2, 0, TAU); }
  }
  P.seam(sh, { w: 0.22, a: 0.5, hi: 0.1 });
  bioline(P, sh, RUNE, 0.18, a, { aa: 0.35 });
}
function stoneSurface(P, sh, o = {}) {
  const c = o.c || [112, 118, 108];
  P.plate(sh, c, { m: 'matte', h: o.h ?? 0.66, bev: o.bev ?? 1.6, edge: 0.3, hi: 0.3, lo: 0.3, ao: o.ao ?? 0.45 });
  P.tex(sh, 'blotch', shade(c, 0.6), { s: o.s ?? 10, lo: 0.45, hi: 0.85, a: 0.55 });
  P.tex(sh, 'grain', shade(c, 0.5), { s: 4, lo: 0.6, hi: 0.95, a: 0.5 });
  P.tex(sh, 'blotch', [86, 110, 70], { s: 8, lo: 0.65, hi: 0.95, a: 0.45 });
  P.tex(sh, 'blotch', mix(c, WHITE, 0.3), { s: 6, lo: 0.72, hi: 0.95, a: 0.35 });
  P.texR(sh, 'blotch', { s: 5, lo: 0.5, hi: 0.95, a: 0.3 });
  P.texR(sh, 'grain', { s: 3, lo: 0.6, hi: 0.95, a: 0.25, down: true });
}
function cracks(P, sh, pts, w = 0.25) {
  const s = new Shape();
  for (const line2 of pts) { s.M(line2[0][0], line2[0][1]); for (const p of line2.slice(1)) s.L(p[0], p[1]); }
  P.seam(s, { w, a: 0.65, hi: 0.15, clip: sh });
}

def('statue', 22, 34, (P) => {
  // pedestal with a band of runes
  const ped = poly([[-9.6, 17], [-9.0, 11.4, 0.4], [9.0, 11.4, 0.4], [9.6, 17]]);
  stoneSurface(P, ped, { c: [100, 104, 96], s: 8 });
  P.plate(rrect(-8.6, 10.4, 17.2, 1.6, 0.4), [116, 120, 110], { m: 'matte', h: 0.75, bev: 0.4, ao: 0.4 });
  runes(P, -7.4, 14.2, 14.8, 2.4, 9, 0.7);
  // the robed body: a monolith widening to the shoulders
  const body = new Shape().M(-6.4, 10.6).C(-6.8, 4.0, -7.4, -3.0, -6.2, -6.4).C(-5.4, -8.0, -3.0, -8.6, 0, -8.6).C(3.0, -8.6, 5.4, -8.0, 6.2, -6.4).C(7.4, -3.0, 6.8, 4.0, 6.4, 10.6).Z();
  stoneSurface(P, body, { c: [112, 118, 108] });
  // robe folds
  const fo = new Shape();
  for (const x of [-4.0, -1.6, 1.4, 3.8]) fo.M(x, -2.0).C(x - 0.4, 3.0, x + 0.4, 6.0, x - 0.2, 10.4);
  P.seam(fo, { w: 0.35, a: 0.4, hi: 0.2, clip: body });
  // arms folded over the chest, cradling the orb; one forearm broken off
  const armL = new Shape().M(-6.0, -5.6).C(-6.8, -2.0, -5.6, 0.6, -2.4, 0.8).L(-2.2, -1.2).C(-4.2, -1.4, -4.6, -3.0, -4.4, -5.6).Z();
  stoneSurface(P, armL, { c: [118, 124, 114], bev: 0.8 });
  const armR = new Shape().M(6.0, -5.6).C(6.8, -3.2, 6.4, -1.6, 5.2, -1.0).L(3.8, -1.8).C(4.6, -2.8, 4.6, -4.0, 4.4, -5.6).Z();
  stoneSurface(P, armR, { c: [118, 124, 114], bev: 0.8 });
  cracks(P, armR, [[[5.2, -1.0], [4.8, -1.8], [5.4, -2.2], [4.4, -2.0]]], 0.3);
  // the orb, still glowing
  dot(P, 0, -1.6, 4.4, RUNE, 0.45, { albedo: false });
  const orb = circ(0, -1.6, 2.0);
  P.plate(orb, [150, 200, 210], { m: 'glass', h: 0.82, bev: 0.9, ao: 0.5, hi: 0.6, lo: 0.3 });
  P.glow(circ(0, -1.6, 1.5), RUNE, { core: 0.6, cb: 1.2, h: 0.82, aw: 0.45 });
  // head: tall, elongated, with a crested headdress; a calm face worn smooth
  const neck = rrect(-1.8, -10.4, 3.6, 2.4, 0.6);
  stoneSurface(P, neck, { c: [104, 110, 100], bev: 0.6 });
  const head = new Shape().M(-3.0, -9.6).C(-3.6, -12.6, -3.4, -15.6, -2.2, -16.6).C(-1.0, -17.2, 1.0, -17.2, 2.2, -16.6).C(3.4, -15.6, 3.6, -12.6, 3.0, -9.6).C(2.0, -8.8, -2.0, -8.8, -3.0, -9.6).Z();
  stoneSurface(P, head, { c: [120, 126, 116], bev: 1.2 });
  P.recess(new Shape().M(-2.2, -12.8).Q(-1.2, -13.4, -0.4, -12.8).Q(-1.2, -12.4, -2.2, -12.8).Z(), [40, 44, 40], { h: 0.6 });
  P.recess(new Shape().M(2.2, -12.8).Q(1.2, -13.4, 0.4, -12.8).Q(1.2, -12.4, 2.2, -12.8).Z(), [40, 44, 40], { h: 0.6 });
  P.glow(new Shape().M(-1.9, -12.8).Q(-1.2, -13.1, -0.6, -12.8).Q(-1.2, -12.6, -1.9, -12.8).Z(), RUNE, { core: 0.5, h: 0.6, aw: 0.4 });
  P.glow(new Shape().M(1.9, -12.8).Q(1.2, -13.1, 0.6, -12.8).Q(1.2, -12.6, 1.9, -12.8).Z(), RUNE, { core: 0.5, h: 0.6, aw: 0.4 });
  P.seam(new Shape().M(0, -12.4).L(0.2, -10.8).L(-0.4, -10.6), { w: 0.25, a: 0.4, hi: 0.3 });
  P.seam(new Shape().M(-0.9, -9.9).Q(0, -9.6, 0.9, -9.9), { w: 0.2, a: 0.35, hi: 0.2 });
  // headdress crest, chipped
  const crest = poly([[-2.6, -16.0, 0.3], [-1.2, -16.8], [-0.6, -16.2], [0.4, -16.9], [1.2, -16.6], [2.6, -16.0, 0.3], [2.0, -15.4], [-2.0, -15.4]]);
  stoneSurface(P, crest, { c: [110, 116, 106], bev: 0.4 });
  runes(P, -2.2, -14.9, 4.4, 1.2, 3, 0.6);
  // chest runes, cracks, growth on the shoulders
  runes(P, -4.6, 4.4, 9.2, 2.6, 5, 0.6);
  cracks(P, body, [[[-6.2, -2.0], [-4.4, 0.6], [-4.8, 2.6], [-3.6, 5.4]], [[5.8, 3.0], [4.2, 5.6], [4.8, 8.4]], [[-1.0, 7.0], [0.8, 8.6], [0.2, 10.4]]]);
  cracks(P, head, [[[2.6, -15.0], [1.6, -14.0], [2.2, -12.6]]], 0.2);
  fuzz(P, [[-6.2, -6.6], [-3.0, -8.4]], 1.0, 14, [90, 116, 60], { w: 0.25 });
  fuzz(P, [[3.0, -8.4], [6.2, -6.6]], 1.0, 14, [90, 116, 60], { w: 0.25 });
  growth(P, [[-5.8, -6.6], [5.6, -6.8], [-8.2, 11.0], [8.4, 11.2], [-2.0, -16.6]], 0.8);
  mound(P, 0, 17, 22, 1.8, C.silt);
});

// broken column: plinth, fluted shaft, a jagged break at the top (base at the bottom)
def('colonne', 14, 54, (P) => {
  const c = [184, 178, 160];
  const plinth = poly([[-6.8, 27], [-6.6, 23.0, 0.3], [6.6, 23.0, 0.3], [6.8, 27]]);
  stoneSurface(P, plinth, { c: shade(c, 0.85), s: 8 });
  const torus = rrect(-5.8, 20.8, 11.6, 2.6, 1.2);
  stoneSurface(P, torus, { c: shade(c, 0.92), bev: 1.0 });
  // shaft with entasis, broken diagonally near the top
  const shaft = new Shape().M(-4.6, 21.0).C(-4.9, 8.0, -4.7, -8.0, -4.2, -20.6).L(-3.0, -22.0).L(-1.8, -20.8).L(-0.6, -23.6).L(0.8, -22.4).L(1.8, -25.6).L(3.2, -24.0).L(4.2, -22.4).C(4.7, -8.0, 4.9, 8.0, 4.6, 21.0).Z();
  stoneSurface(P, shaft, { c, s: 12 });
  cylShadeV(P, shaft, -4.8, 4.8, 1.0);
  // flutes
  const fl = new Shape();
  for (let i = 0; i < 7; i++) { const t = (i + 0.5) / 7, x = lerp(-4.0, 4.0, t); fl.M(x * 1.0, 20.6).C(x * 1.04, 8, x * 1.0, -8, x * 0.92, -26); }
  P.seam(fl, { w: 0.55, a: 0.32, hi: 0.22, clip: shaft });
  // missing chips, cracks, growth at the break and down the shaft
  for (const [x, y, r] of [[-4.0, 6.0, 1.1], [3.8, -6.0, 0.9], [4.0, 15.0, 0.7]]) P.recess(blob([[x - r, y], [x, y - r * 0.8], [x + r * 0.6, y], [x, y + r]]), shade(c, 0.55), { h: 0.45 });
  cracks(P, shaft, [[[-2.0, -21.0], [-1.2, -15.0], [-2.4, -9.0], [-1.6, -4.0]], [[2.8, 4.0], [1.8, 9.0], [3.0, 13.0]], [[0.4, -23.0], [0.8, -18.0]]]);
  fuzz(P, [[-4.2, -20.8], [-3.0, -22.2], [-0.6, -23.8], [1.8, -25.8], [4.2, -22.6]], 1.2, 30, [90, 116, 60], { w: 0.28 });
  growth(P, [[-3.6, -18.0], [3.4, -19.6], [-4.4, 2.0], [4.6, 10.0], [-5.6, 22.6], [5.6, 22.8]], 0.9);
  mound(P, 0, 27, 14, 1.6, C.silt);
});

// a mysterious relic: a glowing orb caged in old bronze
def('artefact', 11, 11, (P) => {
  const { A, E } = P;
  const br = [150, 112, 62], brL = [214, 176, 110], vi = [150, 90, 255], cy = [80, 220, 255];
  dot(P, 0, 0, 5.4, cy, 0.55, { albedo: false });
  // the orb with a swirling light inside
  const orb = circ(0, 0.2, 3.1);
  P.plate(orb, [90, 120, 170], { m: 'glass', h: 0.85, bev: 1.6, ao: 0.4, hi: 0.6, lo: 0.3 });
  const g = E.createRadialGradient(-0.4, -0.2, 0, 0, 0.2, 3.1);
  g.addColorStop(0, 'rgb(255,255,255)'); g.addColorStop(0.3, css(cy)); g.addColorStop(0.7, css(vi)); g.addColorStop(1, css(shade(vi, 0.35)));
  E.fillStyle = g; E.fill(orb.p);
  const sw = new Shape().M(-2.2, 0.6).C(-1.6, -1.8, 1.4, -1.6, 0.8, 0.4).C(0.2, 2.0, -1.6, 1.4, -0.6, 0.0);
  bioline(P, sw, [255, 255, 255], 0.26, 0.9, { aa: 0.6 });
  A.save(); A.clip(orb.p); A.globalCompositeOperation = 'source-atop';
  const ga = A.createRadialGradient(-0.4, -0.2, 0, 0, 0.2, 3.1);
  ga.addColorStop(0, 'rgba(240,255,255,0.9)'); ga.addColorStop(0.5, 'rgba(120,200,255,0.6)'); ga.addColorStop(1, 'rgba(70,40,150,0.5)');
  A.fillStyle = ga; A.fill(orb.p); A.restore();
  // the cage: meridians, an equator ring, ornate knots, a ring on top
  const cage = new Shape();
  for (const rx of [3.85, 2.3]) { cage.M(rx, 0.2); cage.ell(0, 0.2, rx, 3.85); }
  cage.M(0.35, -3.6).Q(0.6, 0.2, 0.35, 4.0);
  pipe(P, cage, 0.42, br, { h: 0.85 });
  pipe(P, new Shape().M(-3.7, 0.4).Q(0, 1.6, 3.7, 0.4), 0.5, br, { h: 0.9 });
  for (const [x, y] of [[-3.6, 0.5], [3.6, 0.5], [0, 1.25], [0, -3.7], [0, 4.1]]) P.plate(circ(x, y, 0.55), brL, { m: 'gold', h: 0.92, bev: 0.25, ao: 0.4, hi: 0.7 });
  P.plate(ring(0, -4.4, 0.45, 0.85), br, { m: 'gold', h: 0.9, bev: 0.2, ao: 0.3 });
  P.plate(poly([[-1.4, 3.9, 0.3], [1.4, 3.9, 0.3], [1.0, 5.2, 0.3], [-1.0, 5.2, 0.3]]), br, { m: 'gold', h: 0.8, bev: 0.3, ao: 0.4 });
  sparkle(P, -1.2, -1.2, 1.0, 0.9);
});
// ===== geology and the surface: black smoker, boulders, the support ship

// hydrothermal chimney: mineral crust, knobs and ledges, a hot glowing mouth at the top (base at the bottom)
def('cheminee', 26, 44, (P) => {
  const { A, E } = P;
  const blk = [40, 34, 32], ochre = [176, 96, 40], sulf = [214, 192, 72], anh = [212, 206, 194], hot = [255, 130, 30];
  const crust = (sh, o = {}) => {
    P.plate(sh, o.c || blk, { m: 'matte', h: o.h ?? 0.62, bev: o.bev ?? 2.0, edge: 0.3, hi: 0.28, lo: 0.3, ao: o.ao ?? 0.45 });
    P.tex(sh, 'streak', ochre, { s: 10, lo: 0.55, hi: 0.9, a: 0.55, sy: 2.2 });
    P.tex(sh, 'blotch', [120, 70, 34], { s: 16, lo: 0.5, hi: 0.85, a: 0.35 });
    P.tex(sh, 'cell', [16, 12, 12], { s: 2.6, lo: 0.3, hi: 0.0, a: 0.55 });
    P.tex(sh, 'blotch', anh, { s: 7, lo: 0.72, hi: 0.95, a: 0.45 });
    P.tex(sh, 'grain', [10, 8, 8], { s: 4, lo: 0.55, hi: 0.95, a: 0.45 });
    P.texR(sh, 'cell', { s: 2.6, lo: 0.6, hi: 0.1, a: 0.4 });
    P.texR(sh, 'blotch', { s: 5, lo: 0.5, hi: 0.95, a: 0.3 });
  };
  // a smaller spire on the left
  const sp = new Shape().M(-11.0, 14.0).C(-10.6, 6.0, -10.2, -1.0, -9.2, -5.6).L(-8.6, -6.6).L(-6.4, -6.2).C(-6.0, -1.0, -5.6, 6.0, -4.6, 14.0).Z();
  crust(sp, { c: [48, 40, 36], bev: 1.4 });
  P.recess(oval(-7.8, -6.3, 1.2, 0.45), [30, 10, 6], { h: 0.4 });
  P.glow(oval(-7.8, -6.3, 0.85, 0.28), hot, { core: 0.6, h: 0.45, aw: 0.55 });
  // the main chimney, tapering, lumpy
  const ch = new Shape().M(-12.6, 22.0);
  curveTo(ch, [[-12.6, 22.0], [-9.4, 16.0], [-7.0, 9.0], [-6.2, 2.0], [-5.0, -6.0], [-4.6, -12.0], [-4.0, -17.0], [-4.8, -19.6]]);
  ch.L(4.6, -19.8);
  curveTo(ch, [[4.6, -19.8], [3.8, -17.0], [4.6, -11.0], [5.6, -4.0], [6.6, 3.0], [7.6, 10.0], [9.8, 16.0], [12.8, 22.0]]);
  ch.Z();
  crust(ch, { bev: 3.0 });
  // sulfur stains around the top, hot glowing cracks below the mouth
  P.tex(ch, 'blotch', sulf, { s: 6, lo: 0.6, hi: 0.9, a: 0.55, oy: 2 });
  const ck = new Shape().M(-2.6, -17.6).L(-1.8, -14.0).L(-2.4, -11.0).M(1.4, -18.0).L(2.0, -15.6).L(1.2, -13.2).L(1.8, -10.6);
  P.seam(ck, { w: 0.35, a: 0.6, clip: ch });
  bioline(P, ck, hot, 0.22, 0.55, { aa: 0.5 });
  // knobs and beehive ledges
  const rng = P.rng;
  for (let i = 0; i < 10; i++) {
    const t = rng(), y = lerp(-14, 18, t), hw = lerp(4.2, 9.6, (y + 14) / 32), side = rng() < 0.5 ? -1 : 1;
    const x = side * hw * lerp(0.6, 0.95, rng()), r = lerp(0.8, 1.8, rng());
    const kn = blob([[x - r, y + r * 0.3], [x - r * 0.4, y - r * 0.8], [x + r * 0.6, y - r * 0.6], [x + r, y + r * 0.4], [x, y + r * 0.8]]);
    crust(kn, { c: rng() < 0.3 ? [70, 50, 36] : blk, bev: 0.6, h: 0.72, ao: 0.4 });
  }
  for (const [y, w] of [[-6.8, 5.6], [2.4, 7.0], [11.6, 9.2]]) {
    const lg = new Shape().M(-w, y).C(-w * 0.5, y - 1.2, w * 0.5, y - 1.0, w + 0.6, y + 0.2).C(w * 0.5, y + 1.0, -w * 0.5, y + 0.8, -w, y).Z();
    crust(lg, { c: [56, 46, 40], bev: 0.6, h: 0.75 });
  }
  // the mouth: a ragged lip around a furnace glow
  const lip = new Shape().M(-5.4, -19.4).C(-4.0, -21.8, 4.0, -22.0, 5.4, -19.6).C(4.0, -18.0, -4.0, -18.0, -5.4, -19.4).Z();
  crust(lip, { c: [60, 46, 38], bev: 0.8, h: 0.8 });
  const mo = new Shape().M(-3.8, -19.6).C(-2.6, -21.0, 2.6, -21.2, 3.8, -19.8).C(2.6, -19.0, -2.6, -19.0, -3.8, -19.6).Z();
  P.recess(mo, [40, 12, 4], { h: 0.4, lo: 0.6 });
  P.glow(mo, hot, { core: 0.85, cb: 0.6, h: 0.5, aw: 0.7 });
  dot(P, 0, -20.0, 4.4, hot, 0.5, { albedo: false });
  dot(P, 0, -20.1, 1.8, [255, 230, 160], 0.8, { albedo: false });
  // white bacterial mats and silt at the foot
  const mat = new Shape().M(-13, 22).C(-10, 19.2, -4, 19.6, 0, 20.4).C(5, 19.4, 10, 19.0, 13, 22).Z();
  P.plate(mat, [196, 190, 174], { m: 'matte', h: 0.45, bev: 1.0, hi: 0.2, lo: 0.1, ao: 0.4 });
  P.tex(mat, 'blotch', [120, 110, 90], { s: 5, lo: 0.45, hi: 0.85, a: 0.6 });
  P.tex(mat, 'grain', [240, 236, 224], { s: 3, lo: 0.7, hi: 0.95, a: 0.6 });
});

// loose boulders, resting on a flattened base
function boulder(P, w, h, o) {
  stone(P, w, h, o);
  const all = new Shape().rect(-w / 2, -h / 2, w, h);
  P.tex(all, 'grain', [30, 30, 32], { s: 5, lo: 0.55, hi: 0.95, a: 0.45 });
  P.tex(all, 'grain', [200, 196, 186], { s: 4, lo: 0.75, hi: 0.98, a: 0.35 });
  P.tex(all, 'cell', [40, 40, 42], { s: 6, lo: 0.12, hi: 0.0, a: 0.35 });
  P.texR(all, 'grain', { s: 4, lo: 0.6, hi: 0.95, a: 0.25 });
  P.texR(all, 'cell', { s: 6, lo: 0.15, hi: 0.0, a: 0.3, down: true });
}
def('rocher_a', 30, 22, (P, w, h) => boulder(P, w, h, { base: 0.78, irr: 0.16, encrust: 0.55, silt: 0.7, cracks: 0.7, c0: [52, 54, 58], c1: [110, 106, 98], c2: [150, 142, 124] }));
def('rocher_b', 18, 14, (P, w, h) => boulder(P, w, h, { base: 0.8, irr: 0.14, encrust: 0.35, silt: 0.6, cracks: 0.5, c0: [60, 58, 56], c1: [118, 110, 100], c2: [156, 146, 128] }));

// the surface support ship "L'Albatros", seen from the side as it floats; waterline at 55 % of the height
def('navire', 180, 70, (P) => {
  const { A, E } = P;
  const WL = 3.5;
  const navy = [30, 48, 82], white = [232, 234, 232], af = [158, 52, 42], boot = [28, 30, 34], orange = [236, 104, 32], yel = [236, 178, 40];
  const hull = new Shape().M(-86.6, -6.6);
  curveTo(hull, [[-86.6, -6.6], [-40, -7.8], [10, -9.0], [50, -10.8], [78, -13.6], [87.4, -15.0]]);
  hull.C(86.0, -6.0, 83.6, 2.0, 82.0, 9.4).C(84.6, 10.6, 86.2, 13.6, 84.6, 16.6).C(83.0, 19.4, 78.0, 20.0, 73.0, 21.6).L(-52.0, 22.0)
    .C(-60.0, 21.4, -64.0, 16.0, -66.0, 10.4).L(-74.0, 8.6).C(-80.0, 7.0, -85.0, 4.6, -86.6, 1.8).Z();
  P.plate(hull, navy, { m: 'ceramic', h: 0.62, bev: 4.0, edge: 0.3, hi: 0.35, lo: 0.3, gloss: 0.15 });
  // below the waterline: antifouling red; boot-top band; white sheer stripe
  const under = new Shape().M(-92, WL + 1.8).C(-30, WL + 1.8, 30, WL + 1.8, 92, WL + 1.8).L(92, 30).L(-92, 30).Z();
  const bootS = new Shape().M(-92, WL - 1.4).L(92, WL - 1.4).L(92, WL + 1.8).L(-92, WL + 1.8).Z();
  A.save(); A.clip(hull.p); decal(P, under, af, 1); decal(P, bootS, boot, 1); A.restore();
  const sheer = new Shape().M(-87, -5.2).C(-40, -6.4, 10, -7.6, 50, -9.4).C(70, -10.6, 82, -12.4, 88, -13.4).L(88, -11.8).C(82, -10.8, 70, -9.0, 50, -7.8).C(10, -6.0, -40, -4.8, -87, -3.6).Z();
  A.save(); A.clip(hull.p); decal(P, sheer, white, 0.95); A.restore();
  P.tex(hull, 'streak', [16, 24, 40], { s: 20, lo: 0.6, hi: 0.95, a: 0.3, sy: 2 });
  P.tex(under, 'blotch', [100, 40, 34], { s: 16, lo: 0.5, hi: 0.9, a: 0.35 });
  // plating, portholes, the bow thruster tunnel and an anchor
  const st = new Shape();
  for (const y of [-1.0, 9.0, 15.0]) st.M(-86, y).L(86, y - 0.4);
  for (let x = -70; x < 80; x += 10) st.M(x, -9 - Math.max(0, x) * 0.05).L(x, 21.6);
  P.seam(st, { w: 0.3, a: 0.3, hi: 0.1, clip: hull });
  for (let x = -60; x < 64; x += 5.2) { P.plate(circ(x, -3.0 - Math.max(0, x) * 0.012, 0.8), [200, 204, 206], { m: 'steel', h: 0.75, bev: 0.25, ao: 0.4 }); P.recess(circ(x, -3.0 - Math.max(0, x) * 0.012, 0.55), [16, 22, 30], { h: 0.6 }); }
  P.recess(circ(70, 12.8, 2.0), [20, 12, 12], { h: 0.4, lo: 0.7 });
  P.plate(ring(70, 12.8, 2.0, 2.5), shade(af, 0.8), { m: 'matte', h: 0.6, bev: 0.3, ao: 0.3 });
  P.recess(oval(80.4, -8.6, 1.4, 0.9), [14, 16, 20], { h: 0.5 });
  const anc = new Shape().M(80.2, -7.8).L(80.0, -3.4).M(78.4, -4.6).Q(80.0, -2.2, 81.6, -4.6);
  stroke(P, anc, [60, 62, 66], 0.5, 1, { op: 'source-over' });
  // stern gear: rudder and propeller below the waterline
  const rud = poly([[-73.4, 9.0, 0.6], [-79.0, 9.4, 0.8], [-79.6, 20.6, 0.8], [-73.6, 20.2, 0.6]]);
  P.plate(rud, af, { m: 'matte', h: 0.6, bev: 0.8, hi: 0.3, lo: 0.3, ao: 0.4 });
  P.plate(rrect(-71.6, 13.6, 6.0, 1.6, 0.8), [80, 70, 60], { m: 'steel', h: 0.65, bev: 0.4 });
  for (const s of [-1, 1]) { const bl = oval(-71.0, 14.4 + s * 3.4, 1.3, 3.2, s * 0.25); P.plate(bl, [190, 150, 80], { m: 'gold', h: 0.7, bev: 0.5, ao: 0.4, hi: 0.6 }); }
  P.plate(circ(-71.0, 14.4, 1.2), [170, 130, 70], { m: 'gold', h: 0.75, bev: 0.4 });
  // bulwark along the deck edge
  const bw = new Shape().M(-86.6, -6.6);
  curveTo(bw, [[-86.6, -6.6], [-40, -7.8], [10, -9.0], [50, -10.8], [78, -13.6], [87.4, -15.0]]);
  curveTo(bw.L(87.4, -17.0), [[87.4, -17.0], [78, -15.6], [50, -12.8], [10, -11.0], [-40, -9.8], [-86.6, -8.6]]);
  bw.Z();
  P.plate(bw, white, { m: 'white', h: 0.7, bev: 0.5, hi: 0.4, lo: 0.3, ao: 0.4 });
  // superstructure: deck house, upper deck, the bridge with its band of windows
  const sup = (pts, c = white, h = 0.72) => { const s = poly(pts, 0.6); P.plate(s, c, { m: 'white', h, bev: 1.0, hi: 0.4, lo: 0.3, ao: 0.45 }); P.tex(s, 'streak', [150, 150, 140], { s: 10, lo: 0.65, hi: 0.95, a: 0.35, sy: 2 }); return s; };
  const d1 = sup([[-22, -8.2], [-22, -16.4], [44, -18.4], [46, -10.4]]);
  const d2 = sup([[-14, -16.2], [-13, -22.4], [36, -23.8], [38, -18.2]], white, 0.78);
  const br = sup([[4, -23.4], [5.2, -29.4], [33.6, -30.2], [36.6, -23.8]], white, 0.84);
  for (let x = -18; x < 42; x += 4.2) { P.recess(rrect(x, -14.6 - x * 0.03, 2.4, 1.6, 0.3), [24, 34, 46], { h: 0.6 }); }
  for (let x = -10; x < 34; x += 4.4) P.recess(rrect(x, -21.0 - x * 0.025, 2.6, 1.6, 0.3), [24, 34, 46], { h: 0.66 });
  const win = new Shape().M(7.0, -28.4).L(33.4, -29.0).L(34.8, -26.0).L(7.2, -25.4).Z();
  P.recess(win, [20, 30, 44], { h: 0.7, lo: 0.6 });
  A.save(); A.clip(win.p);
  const wg = A.createLinearGradient(0, -29, 0, -25.4); wg.addColorStop(0, 'rgba(200,230,255,0.55)'); wg.addColorStop(0.4, 'rgba(90,130,170,0.25)'); wg.addColorStop(1, 'rgba(10,20,30,0.2)');
  A.fillStyle = wg; A.fill(win.p);
  for (let x = 9; x < 34; x += 3.4) { A.fillStyle = 'rgba(230,240,245,0.85)'; A.fillRect(x, -29.2, 0.35, 4.2); }
  A.restore();
  P.glow(new Shape().M(8.0, -26.6).L(33.0, -27.2).L(33.6, -26.0).L(8.2, -25.6).Z(), [255, 210, 150], { core: 0.3, h: 0.7, a: false });
  // bridge wing and its green starboard light, the funnel, the mast with radar and domes
  P.plate(rrect(33.6, -26.2, 6.4, 1.4, 0.4), white, { m: 'white', h: 0.86, bev: 0.3, ao: 0.4 });
  P.lamp(39.0, -27.2, 0.55, GLOW.green, { socket: true, sc: [30, 32, 36] });
  const fun = poly([[-12.0, -22.2, 0.6], [-11.0, -33.2, 0.8], [-1.6, -33.4, 0.8], [-0.6, -22.6, 0.6]]);
  P.plate(fun, white, { m: 'white', h: 0.82, bev: 1.0, hi: 0.4, lo: 0.3, ao: 0.45 });
  P.save(); P.clip(fun); P.plate(rrect(-13, -30.2, 14, 2.6, 0), orange, { m: 'matte', h: 0.82, bev: 0.2, ao: 0.2 }); P.plate(rrect(-13, -34, 14, 1.8, 0), boot, { m: 'matte', h: 0.84, bev: 0.2, ao: 0.2 }); P.restore();
  pipe(P, line([[22, -30.0], [22.6, -34.4]]), 0.9, [210, 214, 216], { h: 0.8 });
  P.plate(rrect(17.6, -34.6, 10.4, 0.7, 0.3), [60, 62, 66], { m: 'gun', h: 0.86, bev: 0.2 });
  for (const [x, r] of [[14.6, 1.5], [29.4, 1.2]]) { pipe(P, line([[x, -30.0], [x, -31.8]]), 0.5, [200, 204, 206], { h: 0.8 }); P.plate(circ(x, -32.6, r), white, { m: 'white', h: 0.9, bev: r * 0.6, hi: 0.5, gloss: 0.3 }); }
  P.lamp(22.6, -34.8, 0.45, GLOW.lamp, { socket: false });
  // lifeboat on davits
  const lb = new Shape().M(-20.6, -18.0).C(-20.6, -20.4, -11.4, -20.6, -10.6, -18.6).C(-11.0, -16.4, -19.6, -16.2, -20.6, -18.0).Z();
  P.plate(lb, orange, { m: 'ceramic', h: 0.86, bev: 0.8, hi: 0.4, lo: 0.3, gloss: 0.25, ao: 0.4 });
  P.seam(line([[-20.2, -18.2], [-11.0, -18.4]]), { w: 0.25, a: 0.4, clip: lb });
  for (const x of [-19.2, -12.0]) pipe(P, path([[x, -16.4], [x - 0.6, -20.8], [x + 0.4, -21.6]]), 0.32, [200, 204, 206], { h: 0.85 });
  // the stern A-frame that launches the submarines, its winch and cable
  const af1 = [[-80.6, -8.6], [-77.4, -28.6]], af2 = [[-62.4, -8.8], [-66.2, -28.8]];
  pipe(P, line(af1), 1.5, orange, { h: 0.82 });
  pipe(P, line(af2), 1.5, orange, { h: 0.82 });
  pipe(P, line([[-78.6, -28.4], [-65.0, -28.6]]), 1.7, orange, { h: 0.86 });
  P.plate(circ(-71.8, -27.4, 1.3), [70, 72, 76], { m: 'steel', h: 0.88, bev: 0.4, ao: 0.3 });
  stroke(P, line([[-71.8, -26.2], [-72.0, -12.0]]), [40, 42, 46], 0.22, 0.9, { op: 'source-over' });
  P.plate(rrect(-58, -12.6, 8.0, 3.6, 0.6), [90, 96, 104], { m: 'gun', h: 0.78, bev: 0.5, ao: 0.4 });
  P.plate(rrect(-57, -13.2, 6.0, 1.0, 0.4), orange, { m: 'matte', h: 0.8, bev: 0.2 });
  // lab container on the aft deck
  const ct = rrect(-48, -15.8, 18, 7.4, 0.4);
  P.plate(ct, [56, 120, 130], { m: 'matte', h: 0.74, bev: 0.6, hi: 0.3, lo: 0.3, ao: 0.45 });
  for (let x = -47; x < -30; x += 1.2) P.seam(line([[x, -15.6], [x, -8.6]]), { w: 0.12, a: 0.3, clip: ct });
  // foredeck knuckle-boom crane
  P.plate(rrect(52.0, -16.4, 3.4, 5.4, 0.6), yel, { m: 'matte', h: 0.8, bev: 0.5, ao: 0.4 });
  pipe(P, line([[53.6, -15.6], [58.6, -25.4]]), 1.3, yel, { h: 0.84 });
  pipe(P, line([[58.6, -25.4], [66.4, -21.4]]), 1.0, yel, { h: 0.86 });
  P.plate(circ(58.6, -25.4, 0.9), [80, 80, 84], { m: 'steel', h: 0.9, bev: 0.3 });
  // deck rails and floodlights, all lit in emissive
  const rl = new Shape();
  for (let x = -84; x < 84; x += 2.4) { const y = -8.6 - Math.max(0, x) * 0.075 - Math.max(0, x - 50) * 0.04; rl.M(x, y).L(x, y - 1.6); }
  rl.M(-84, -10.2).C(-40, -11.2, 10, -12.6, 50, -14.4).C(70, -15.6, 80, -17.0, 86, -18.2);
  stroke(P, rl, [220, 224, 226], 0.18, 0.9, { op: 'source-over' });
  for (const [x, y] of [[-77.0, -28.0], [-66.8, -28.2], [-22.0, -16.8], [44.6, -18.6], [37.0, -24.6]]) P.lamp(x, y, 0.5, GLOW.lamp, { socket: true, sc: [40, 42, 46], halo: 2.4 });
  for (let x = -16; x < 40; x += 8.4) { const wn = rrect(x, -14.4 - x * 0.03, 2.0, 1.2, 0.2); P.glow(wn, [255, 214, 150], { core: 0.2, h: 0.6, a: false }); }
  P.lamp(86.4, -17.2, 0.45, GLOW.lamp, { socket: false });
});
// ===== FX textures (white / greyscale, tinted by the game), debris chips (coloured)

def('lueur', 64, 64, (P) => {
  const st = [];
  for (let i = 0; i <= 16; i++) { const t = i / 16; st.push([t, (0.75 * Math.exp(-t * t * 9) + 0.25 * Math.exp(-t * 4)) * (1 - t * t)]); }
  radialTex(P, 32, st);
  P.R.fillStyle = gray(0.5); P.R.fillRect(-32, -32, 64, 64);
});

// a bubble: clear inside, a bright rim, a crescent highlight and a small glint
def('bulle', 8, 8, (P) => {
  const { A, E, R } = P;
  const r = 3.7;
  const g = A.createRadialGradient(0, 0, 0, 0, 0, r);
  g.addColorStop(0, 'rgba(255,255,255,0.04)'); g.addColorStop(0.7, 'rgba(255,255,255,0.1)'); g.addColorStop(0.9, 'rgba(255,255,255,0.45)'); g.addColorStop(0.97, 'rgba(255,255,255,0.85)'); g.addColorStop(1, 'rgba(255,255,255,0)');
  A.fillStyle = g; A.beginPath(); A.arc(0, 0, r, 0, TAU); A.fill();
  const ge = E.createRadialGradient(0, 0, r * 0.6, 0, 0, r);
  ge.addColorStop(0, 'rgba(255,255,255,0)'); ge.addColorStop(0.85, 'rgba(255,255,255,0.18)'); ge.addColorStop(0.97, 'rgba(255,255,255,0.4)'); ge.addColorStop(1, 'rgba(255,255,255,0)');
  E.fillStyle = ge; E.beginPath(); E.arc(0, 0, r, 0, TAU); E.fill();
  // crescent highlight (upper left) and a faint lower reflection
  for (const c of [A, E]) {
    c.save(); c.globalCompositeOperation = c === E ? 'lighter' : 'source-over';
    c.fillStyle = `rgba(255,255,255,${c === E ? 0.5 : 0.9})`;
    c.beginPath(); c.arc(0, 0, r * 0.78, rad(190), rad(260)); c.arc(0.25, 0.3, r * 0.66, rad(258), rad(192), true); c.fill();
    c.fillStyle = `rgba(255,255,255,${c === E ? 0.6 : 1})`; c.beginPath(); c.arc(-1.5, -1.9, 0.42, 0, TAU); c.fill();
    c.strokeStyle = `rgba(255,255,255,${c === E ? 0.15 : 0.35})`; c.lineWidth = 0.3; c.beginPath(); c.arc(0, 0, r * 0.75, rad(20), rad(80)); c.stroke();
    c.restore();
  }
  R.fillStyle = gray(0.6); R.beginPath(); R.arc(0, 0, r, 0, TAU); R.fill();
});

def('etincelle', 4, 20, (P) => {
  const { A, E } = P;
  const sh = new Shape().M(0, -9.8).C(1.3, -9.8, 1.5, -7.6, 1.1, -4.6).L(0, 9.8).L(-1.1, -4.6).C(-1.5, -7.6, -1.3, -9.8, 0, -9.8).Z();
  for (const c of [A, E]) {
    const g = c.createLinearGradient(0, -10, 0, 10);
    g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.2, 'rgba(255,255,255,0.95)'); g.addColorStop(0.55, 'rgba(255,255,255,0.45)'); g.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = g; c.fill(sh.p);
  }
  P.R.fillStyle = gray(0.5); P.R.fill(sh.p);
});

// density field helper for soft clouds (silt, ink)
function cloud(P, R, o) {
  const N = P.noise;
  P.rasterArrays([-R, -R, R, R], (g) => {
    for (let j = 0; j < g.H; j++) for (let i = 0; i < g.W; i++) {
      const x = g.wx(i), y = g.wy(j);
      const d = Math.hypot(x, y) / (R * 0.95);
      const n = N.fbm(x * o.f + 3, y * o.f - 7, 3), n2 = N.fbm(x * o.f * 2 + 20, y * o.f * 2 + 11, 2);
      let dens = o.dens(x, y, d, n, n2);
      if (dens <= 0.002) continue;
      dens = Math.min(1, dens);
      const k = (j * g.W + i) * 4;
      const lit = clamp(0.78 + n2 * 0.3 + n * 0.2 - (y / R) * 0.12);
      const v = o.v * lit;
      g.a[k] = v; g.a[k + 1] = v; g.a[k + 2] = v; g.a[k + 3] = dens * 255;
      g.r[k] = g.r[k + 1] = g.r[k + 2] = clamp(0.25 + dens * 0.45 + n2 * 0.2) * 255; g.r[k + 3] = dens * 255;
    }
  });
}

// a soft puff of silt
def('limon', 32, 32, (P) => {
  cloud(P, 16, { f: 0.13, v: 214, dens: (x, y, d, n, n2) => clamp(1 - smooth(0.3 + n * 0.45, 1.0, d + n2 * 0.12)) * (0.62 + n * 0.5 + n2 * 0.3) * 0.95 });
});

// an ink cloud with curling tendrils
def('encre', 32, 32, (P) => {
  const N = P.noise;
  cloud(P, 16, { f: 0.12, v: 200, dens: (x, y, d, n, n2) => {
    const a = Math.atan2(y, x);
    const curl = N.fbm(Math.cos(a) * 1.6 + d * 2.4, Math.sin(a) * 1.6 + d * 1.2, 3);
    const tend = smooth(0.55, 0.85, 1 - Math.abs(curl - 0.05) * 3.2) * (1 - smooth(0.6, 1.0, d)) * 0.8;
    const core = clamp(1 - smooth(0.2 + n * 0.35, 0.78, d + n2 * 0.08)) * (1.0 + n * 0.5);
    return Math.max(core, tend);
  } });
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

// the core of a flare: white-hot, a soft falloff, faint rays
def('fusee', 8, 8, (P) => {
  radialTex(P, 4, [[0, 1], [0.18, 1], [0.35, 0.75], [0.6, 0.28], [1, 0]]);
  const { A, E } = P;
  for (const c of [A, E]) {
    c.save(); c.globalCompositeOperation = c === E ? 'lighter' : 'source-over';
    for (const a of [0, Math.PI / 2, Math.PI / 4, -Math.PI / 4]) {
      const l = a % (Math.PI / 2) ? 2.6 : 3.9, w = a % (Math.PI / 2) ? 0.18 : 0.3;
      c.save(); c.rotate(a);
      const g = c.createLinearGradient(-l, 0, l, 0); g.addColorStop(0, 'rgba(255,255,255,0)'); g.addColorStop(0.5, 'rgba(255,255,255,0.8)'); g.addColorStop(1, 'rgba(255,255,255,0)');
      c.fillStyle = g; c.beginPath(); c.moveTo(-l, 0); c.quadraticCurveTo(0, -w, l, 0); c.quadraticCurveTo(0, w, -l, 0); c.fill();
      c.restore();
    }
    c.restore();
  }
  P.R.fillStyle = gray(0.6); P.R.beginPath(); P.R.arc(0, 0, 1.4, 0, TAU); P.R.fill();
});

// tiny soft plankton mote
def('plancton', 4, 4, (P) => {
  radialTex(P, 2, [[0, 1], [0.3, 0.8], [0.65, 0.25], [1, 0]]);
  P.R.fillStyle = gray(0.5); P.R.beginPath(); P.R.arc(0, 0, 1, 0, TAU); P.R.fill();
});

// debris: a rock chip, a rusted plate fragment, a piece of painted hull
function chip(P, w, h, kind) {
  const rng = P.rng;
  const n = 6 + Math.floor(rng() * 2), pts = [];
  const a0 = rng() * TAU;
  for (let i = 0; i < n; i++) { const a = a0 + (i / n) * TAU + (rng() - 0.5) * 0.5; const r = lerp(0.62, 1, rng()); pts.push([Math.cos(a) * r * w * 0.46, Math.sin(a) * r * h * 0.46, 0.1]); }
  const sh = poly(pts);
  if (kind === 'rock') {
    P.plate(sh, [104, 100, 94], { m: 'matte', h: 0.6, bev: 0.8, hi: 0.5, lo: 0.35, ao: 0 });
    P.tex(sh, 'grain', [60, 58, 54], { s: 3, lo: 0.5, hi: 0.9, a: 0.6 });
    P.tex(sh, 'blotch', [150, 140, 120], { s: 4, lo: 0.6, hi: 0.9, a: 0.5 });
    const f = poly([pts[0], pts[1], [pts[1][0] * 0.2, pts[1][1] * 0.2], [pts[0][0] * 0.2, pts[0][1] * 0.2]]);
    P.plate(f, [140, 134, 124], { m: 'matte', h: 0.7, bev: 0.3, ao: 0.3 });
  } else if (kind === 'rust') {
    rustSteel(P, sh, { s: 5, bev: 0.5, ao: 0 });
    P.seam(line([[pts[0][0] * 0.7, pts[0][1] * 0.7], [pts[3][0] * 0.6, pts[3][1] * 0.6]]), { w: 0.2, a: 0.5 });
    P.rivets([[pts[2][0] * 0.5, pts[2][1] * 0.5]], 0.25, [120, 100, 86]);
  } else {
    P.plate(sh, C.yellow, { m: 'ceramic', h: 0.62, bev: 0.7, hi: 0.5, lo: 0.35, ao: 0, gloss: 0.25 });
    const band = new Shape().M(-w, -0.4).L(w, -1.2).L(w, 0.2).L(-w, 1.0).Z();
    P.A.save(); P.A.clip(sh.p); decal(P, band, C.white, 0.95); P.A.restore();
    const torn = line([pts[n - 2], pts[n - 1], pts[0]]);
    P.seam(torn, { w: 0.35, a: 0.5 });
    P.tex(sh, 'grain', [90, 70, 40], { s: 3, lo: 0.7, hi: 0.95, a: 0.4 });
  }
}
def('debris_1', 6, 6, (P, w, h) => chip(P, w, h, 'rock'));
def('debris_2', 8, 7, (P, w, h) => chip(P, w, h, 'rust'));
def('debris_3', 9, 8, (P, w, h) => chip(P, w, h, 'hull'));
// ===== UI icons: monoline glyphs on a 24-unit square, stroke 1.5 (4 px at 64 px), white; emissive = same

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

// hull integrity: a submarine hull with its dome and a seam
icon('ic_coque', (s) => {
  s(new Shape().M(3.6, -4.6).L(-6.6, -4.6).C(-10.6, -4.6, -10.6, 4.6, -6.6, 4.6).L(3.6, 4.6));
  s(arcS(3.6, 0, 4.6, -90, 90));
  s(new Shape().M(-5.6, -4.6).L(-4.6, -8.2).L(-0.8, -8.2).L(0.2, -4.6));
  s(line([[-10.6, 0], [-10.6, 0]]));
  s(line([[-7.8, 8.6], [6.8, 8.6]]));
  s(line([[-4.4, 4.6], [-4.4, 8.6]])); s(line([[2.4, 4.6], [2.4, 8.6]]));
});
icon('ic_batterie', (s) => {
  s(new Shape().rrect(-9.6, -5.4, 17.2, 10.8, 2.2));
  s(line([[10.2, -2.2], [10.2, 2.2]]));
  for (const x of [-5.8, -1.6, 2.6]) s(line([[x, -1.8], [x, 1.8]]));
});
// motor: a three-blade propeller inside its duct
icon('ic_moteur', (s, d) => {
  s(new Shape().circle(0, 0, 9.4));
  for (let i = 0; i < 3; i++) {
    const a = rad(-90 + i * 120);
    const T = ([u, v]) => [u * Math.cos(a) - v * Math.sin(a), u * Math.sin(a) + v * Math.cos(a)];
    const p0 = T([2.4, 0]), c1 = T([4.8, -2.8]), p1 = T([6.8, -1.2]), c2 = T([6.0, 1.6]), p2 = T([2.4, 0]);
    s(new Shape().M(p0[0], p0[1]).Q(c1[0], c1[1], p1[0], p1[1]).Q(c2[0], c2[1], p2[0], p2[1]));
  }
  s(new Shape().circle(0, 0, 2.2));
});
// lamp: a floodlight housing throwing its beam to the right
icon('ic_lampe', (s) => {
  s(new Shape().rrect(-9.8, -3.6, 7.6, 7.2, 1.6));
  s(line([[-2.2, -5.2], [-2.2, 5.2]]));
  s(line([[1.6, -3.4], [9.6, -7.2]])); s(line([[2.0, 0], [10.0, 0]])); s(line([[1.6, 3.4], [9.6, 7.2]]));
});
// cargo hold: a crate in three-quarter view
icon('ic_soute', (s) => {
  s(poly([[-8.6, -2.6], [3.4, -2.6], [3.4, 8.6], [-8.6, 8.6]], 1.0));
  s(line([[-8.6, -2.6], [-3.6, -8.2], [8.6, -8.2], [3.4, -2.6]]));
  s(line([[8.6, -8.2], [8.6, 3.0], [3.4, 8.6]]));
  s(line([[-5.4, 3.0], [0.2, 3.0]]));
});
icon('ic_sonar', (s, d) => {
  d(-8.4, 0, 1.6);
  for (const r of [5.0, 9.6, 14.2]) s(arcS(-8.4, 0, r, -42, 42));
});
// flare: a flare stick with a burst of light
icon('ic_fusee', (s, d) => {
  s(new Shape().rrect(-2.2, -1.2, 4.4, 10.6, 1.4));
  s(line([[-2.2, 2.6], [2.2, 2.6]]));
  for (let i = 0; i < 5; i++) { const a = rad(-90 + (i - 2) * 34); s(line([[Math.cos(a) * 4.2, -4.6 + Math.sin(a) * 4.2], [Math.cos(a) * 7.0, -4.6 + Math.sin(a) * 7.0]])); }
  d(0, -4.6, 1.3);
});
// harpoon: a barbed head on a shaft, its line coiling back
icon('ic_harpon', (s) => {
  s(line([[-8.0, 8.0], [6.4, -6.4]]));
  s(poly([[9.2, -9.2], [3.6, -7.0], [7.0, -3.6]], 0.4));
  s(line([[3.4, -3.4], [0.8, -1.2]]));
  s(new Shape().M(-8.0, 8.0).C(-11.4, 4.6, -6.0, 1.4, -4.6, 4.6));
});
// drill: a cone with its helical flute
icon('ic_foret', (s) => {
  s(poly([[-8.6, -6.6], [9.4, 0], [-8.6, 6.6]], 0.8));
  s(line([[-4.6, -5.0], [-2.6, 4.2]])); s(line([[-0.4, -3.4], [1.4, 2.6]])); s(line([[3.6, -1.8], [4.8, 1.2]]));
  s(line([[-8.6, -3.0], [-10.6, -3.0]])); s(line([[-8.6, 3.0], [-10.6, 3.0]]));
});
// drone: a tiny scout with a light
icon('ic_drone', (s, d) => {
  s(new Shape().rrect(-7.6, -4.0, 12.4, 8.0, 2.6));
  s(arcS(4.8, 0, 3.4, -90, 90));
  s(line([[-7.6, 0], [-10.2, 0]])); s(line([[-10.2, -3.0], [-10.2, 3.0]]));
  s(line([[-4.4, -4.0], [-4.4, -7.6]])); s(line([[-6.4, -7.6], [-2.4, -7.6]]));
  d(5.6, 0, 1.2);
});
// scan: a viewfinder with a sweep line
icon('ic_scan', (s, d) => {
  for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) s(line([[x * 9.4, y * 4.6], [x * 9.4, y * 9.4], [x * 4.6, y * 9.4]]));
  s(line([[-6.4, 0], [6.4, 0]]));
  d(0, -3.4, 1.2);
});
// depth: waves above an arrow plunging down
icon('ic_profondeur', (s) => {
  s(new Shape().M(-9.4, -7.6).Q(-7.0, -9.8, -4.7, -7.6).Q(-2.35, -5.4, 0, -7.6).Q(2.35, -9.8, 4.7, -7.6).Q(7.0, -5.4, 9.4, -7.6));
  s(line([[0, -2.6], [0, 9.2]])); s(chev(0, 9.2, 4.2, 90));
});
// credits: a coin with a raised rim and a wave emblem
icon('ic_credits', (s) => {
  s(new Shape().circle(0, 0, 9.4));
  s(new Shape().circle(0, 0, 6.2));
  s(new Shape().M(-3.8, 0.8).Q(-1.9, -1.8, 0, 0.8).Q(1.9, 3.4, 3.8, 0.8));
});
icon('ic_tresor', (s) => {
  s(new Shape().M(-9.4, -1.0).L(-9.4, 8.4).L(9.4, 8.4).L(9.4, -1.0));
  s(new Shape().M(-9.4, -1.0).L(-9.4, -3.4).C(-9.4, -9.4, 9.4, -9.4, 9.4, -3.4).L(9.4, -1.0).Z());
  s(new Shape().rrect(-2.0, -2.4, 4.0, 4.6, 0.8));
  s(line([[-5.4, -7.2], [-5.4, 8.4]])); s(line([[5.4, -7.2], [5.4, 8.4]]));
});
// contract: a document with a folded corner, text lines and a seal
icon('ic_contrat', (s) => {
  s(new Shape().M(3.4, -9.6).L(-7.6, -9.6).L(-7.6, 9.6).L(7.6, 9.6).L(7.6, -5.4).Z());
  s(line([[3.4, -9.6], [3.4, -5.4], [7.6, -5.4]]));
  for (const [y, l] of [[-4.6, 6.4], [-1.0, 10.4], [2.6, 10.4]]) s(line([[-4.6, y], [-4.6 + l, y]]));
  s(new Shape().circle(2.8, 6.2, 1.6));
});
// codex: an open book, a fish drawn on its page
icon('ic_codex', (s) => {
  s(new Shape().M(0, -6.4).C(-3.6, -8.6, -7.4, -8.4, -10.2, -7.2).L(-10.2, 7.6).C(-7.4, 6.4, -3.6, 6.6, 0, 8.6).C(3.6, 6.6, 7.4, 6.4, 10.2, 7.6).L(10.2, -7.2).C(7.4, -8.4, 3.6, -8.6, 0, -6.4).Z());
  s(line([[0, -6.4], [0, 8.6]]));
  s(new Shape().M(2.6, 0.6).Q(5.2, -2.6, 8.0, 0.4).Q(5.2, 3.4, 2.6, 0.6).M(2.6, 0.6).L(1.8, -0.6).M(2.6, 0.6).L(1.8, 1.8));
  for (const y of [-3.0, 0.6, 4.2]) s(line([[-7.6, y], [-2.6, y + 0.4]]));
});
// surface: an arrow rising to the waterline
icon('ic_remonter', (s) => {
  s(new Shape().M(-9.4, -8.0).Q(-7.0, -10.2, -4.7, -8.0).Q(-2.35, -5.8, 0, -8.0).Q(2.35, -10.2, 4.7, -8.0).Q(7.0, -5.8, 9.4, -8.0));
  s(line([[0, 9.4], [0, -2.6]])); s(chev(0, -2.6, 4.2, -90));
});
icon('ic_cristal', (s) => {
  s(poly([[0, -9.6], [5.6, -3.6], [3.6, 9.0], [-3.6, 9.0], [-5.6, -3.6]], 0.4));
  s(line([[-5.6, -3.6], [5.6, -3.6]]));
  s(line([[0, -9.6], [-1.4, -3.6], [0, 9.0]]));
});

// ----- pivots (fractions of the frame): props, plants and bottom dwellers stand on their base
for (const [n, p] of Object.entries({
  isopode: [0.5, 0.9], ver_tube: [0.5, 1.0], holothurie: [0.5, 1.0],
  algue_seg: [0.5, 1.0], herbe: [0.5, 1.0], corail_branche: [0.5, 1.0], corail_eventail: [0.5, 1.0], anemone: [0.5, 1.0],
  eponge: [0.5, 1.0], huitre: [0.5, 1.0], coquillage: [0.5, 1.0],
  cristal_bleu: [0.5, 0.95], cristal_rouge: [0.5, 0.95], cristal_vert: [0.5, 0.95], cristal_or: [0.5, 0.95],
  epave: [0.5, 1.0], epave_mat: [0.5, 1.0], coffre: [0.5, 1.0], amphore: [0.5, 1.0], statue: [0.5, 1.0], colonne: [0.5, 1.0],
  cheminee: [0.5, 1.0],
})) if (SPRITES[n]) SPRITES[n].pivot = p;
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
