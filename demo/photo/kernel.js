// The live pipeline of src/lib.rs (`process`), in JavaScript, step for step.
// Used for the WebAssembly vs JavaScript comparison.

const RADIUS = 3;
const SPATIAL = (() => {
  const ws = new Float32Array((2 * RADIUS + 1) ** 2);
  for (let dy = -RADIUS; dy <= RADIUS; dy++) {
    for (let dx = -RADIUS; dx <= RADIUS; dx++) ws[(dy + RADIUS) * (2 * RADIUS + 1) + dx + RADIUS] = Math.exp(-(dx * dx + dy * dy) / 8);
  }
  return ws;
})();

export function processJS(b, p) {
  const { w, h, src, mask, bg, out } = b;
  const [r, g, bl, r2, g2, b2] = b.planes;
  const { top, rows } = p;
  const d0 = Math.max(0, top - 1);
  const d1 = Math.min(h, top + rows + 1);
  const s0 = Math.max(0, d0 - RADIUS);
  const s1 = Math.min(h, d1 + RADIUS);
  for (let i = s0 * w; i < s1 * w; i++) {
    r[i] = src[i * 4];
    g[i] = src[i * 4 + 1];
    bl[i] = src[i * 4 + 2];
  }
  if (p.denoise > 0) {
    const s2 = (4 + 60 * p.denoise) ** 2;
    const rowIdx = new Int32Array(2 * RADIUS + 1);
    for (let y = d0; y < d1; y++) {
      for (let k = 0; k <= 2 * RADIUS; k++) rowIdx[k] = Math.min(h - 1, Math.max(0, y + k - RADIUS)) * w;
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const cr = r[i], cg = g[i], cb = bl[i];
        let sr = 0, sg = 0, sb = 0, sw = 0;
        for (let ky = 0; ky <= 2 * RADIUS; ky++) {
          const row = rowIdx[ky];
          for (let kx = 0; kx <= 2 * RADIUS; kx++) {
            const j = row + Math.min(w - 1, Math.max(0, x + kx - RADIUS));
            const dr = r[j] - cr, dg = g[j] - cg, db = bl[j] - cb;
            const d2 = (dr * dr + dg * dg + db * db) / 3;
            const wt = (SPATIAL[ky * (2 * RADIUS + 1) + kx] * s2) / (s2 + d2);
            sr += wt * r[j];
            sg += wt * g[j];
            sb += wt * bl[j];
            sw += wt;
          }
        }
        r2[i] = sr / sw;
        g2[i] = sg / sw;
        b2[i] = sb / sw;
      }
    }
  } else {
    r2.set(r.subarray(d0 * w, d1 * w), d0 * w);
    g2.set(g.subarray(d0 * w, d1 * w), d0 * w);
    b2.set(bl.subarray(d0 * w, d1 * w), d0 * w);
  }
  for (const [s, d] of [[r2, r], [g2, g], [b2, bl]]) {
    for (let y = top; y < top + rows; y++) {
      const up = Math.max(d0, y - 1) * w, mid = y * w, down = Math.min(d1 - 1, y + 1) * w;
      for (let x = 0; x < w; x++) {
        const l = Math.max(0, x - 1), rr = Math.min(w - 1, x + 1);
        const sum = s[up + l] + s[up + x] + s[up + rr] + s[mid + l] + s[mid + x] + s[mid + rr] + s[down + l] + s[down + x] + s[down + rr];
        const c = s[mid + x];
        d[mid + x] = c + p.sharpen * (c - sum / 9);
      }
    }
  }
  const exposure = 2 ** p.exposure;
  const cx = p.fullW / 2, cy = p.fullH / 2;
  const corner = 1 / (cx * cx + cy * cy);
  const bgc = [p.bgColor & 255, (p.bgColor >> 8) & 255, (p.bgColor >> 16) & 255];
  const c = [0, 0, 0];
  for (let y = top; y < top + rows; y++) {
    const gy = p.y0 + y - top + 0.5 - cy;
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      c[0] = r[i];
      c[1] = g[i];
      c[2] = bl[i];
      const m = mask[i] / 255;
      if (p.bgMode === 2 || p.bgMode === 3) {
        for (let k = 0; k < 3; k++) c[k] = c[k] * m + (p.bgMode === 2 ? bg[i * 4 + k] : bgc[k]) * (1 - m);
      }
      const gx = x + 0.5 - cx;
      const v = 1 - p.vignette * 0.85 * (gx * gx + gy * gy) * corner;
      c[0] += 30 * p.temperature;
      c[2] -= 30 * p.temperature;
      const l = 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
      const o = ((y - top) * w + x) * 4;
      for (let k = 0; k < 3; k++) {
        const s = l + (c[k] - l) * (1 + p.saturation);
        const e = s * exposure;
        const t = (e - 128) * (1 + p.contrast) + 128;
        out[o + k] = Math.min(255, Math.max(0, t * v + 0.5));
      }
      out[o + 3] = p.bgMode === 1 ? mask[i] : 255;
    }
  }
}
