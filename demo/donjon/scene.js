// Drawing: the dungeon room of each floor (painted once, in perspective), the
// torches, the monster and its moods, the spell effects, and over the camera
// image the zones where blows land, the head and the hands the AI sees.
// Everything is drawn on one canvas, in CSS pixels.

import { BIOMES } from "./data.js";
import { ZONES } from "./combat.js";
import { Rng } from "./rng.js";

const EMOJI = '"Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif';
const TITLE = '"Cinzel", Georgia, serif';
const TEXT = '"Alegreya Sans", system-ui, sans-serif';

// ---------- small helpers ----------

const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const ease = (t) => 1 - (1 - t) ** 3;

function hexRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function shade(hex, k, rng = null) {
  const j = rng ? rng.range(-0.09, 0.09) : 0;
  const [r, g, b] = hexRgb(hex).map((c) => clamp(Math.round(c * (k + j)), 0, 255));
  return `rgb(${r},${g},${b})`;
}
const rgba = (hex, a) => {
  const [r, g, b] = hexRgb(hex);
  return `rgba(${r},${g},${b},${a})`;
};

function canvas(w, h) {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.ceil(w));
  c.height = Math.max(1, Math.ceil(h));
  return c;
}

function poly(ctx, pts) {
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.closePath();
}

export function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// ---------- sprites ----------

// An emoji (or a hand-drawn monster) on its own canvas, with a white and a red
// silhouette for hits and windups.
const sprites = new Map();
export function sprite(key, size = 200) {
  const id = `${key}@${size}`;
  if (sprites.has(id)) return sprites.get(id);
  const pad = size * 0.2;
  const c = canvas(size + pad * 2, size + pad * 2);
  const ctx = c.getContext("2d");
  if (key === "#gelee") drawSlime(ctx, pad, size);
  else if (key === "#mimique") drawMimic(ctx, pad, size);
  else {
    ctx.font = `${size * 0.86}px ${EMOJI}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(key, c.width / 2, c.height / 2 + size * 0.05);
  }
  const tint = (color) => {
    const t = canvas(c.width, c.height);
    const tc = t.getContext("2d");
    tc.drawImage(c, 0, 0);
    tc.globalCompositeOperation = "source-in";
    tc.fillStyle = color;
    tc.fillRect(0, 0, t.width, t.height);
    return t;
  };
  // A soft red halo for windups: only the shadow of the image, blurred.
  const glow = canvas(c.width, c.height);
  const gc = glow.getContext("2d");
  gc.shadowColor = "#ff2a10";
  gc.shadowBlur = size * 0.1;
  gc.shadowOffsetX = c.width;
  gc.drawImage(c, -c.width, 0);
  gc.drawImage(c, -c.width, 0);
  const s = { img: c, white: tint("#ffffff"), glow, blue: tint("#8fdcff"), size, pad };
  sprites.set(id, s);
  return s;
}

// The sprite as lit in a room: the torch colour from above, darker toward the feet.
function litSprite(sp, light) {
  sp.lit ??= {};
  if (sp.lit[light]) return sp.lit[light];
  const c = canvas(sp.img.width, sp.img.height);
  const ctx = c.getContext("2d");
  ctx.drawImage(sp.img, 0, 0);
  ctx.globalCompositeOperation = "source-atop";
  const g = ctx.createLinearGradient(0, 0, 0, c.height);
  g.addColorStop(0, rgba(light, 0.22));
  g.addColorStop(0.45, rgba(light, 0));
  g.addColorStop(0.6, "rgba(0,0,0,0)");
  g.addColorStop(1, "rgba(0,0,0,0.42)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, c.width, c.height);
  sp.lit[light] = c;
  return c;
}

function drawSlime(ctx, pad, size) {
  const cx = pad + size / 2;
  const base = pad + size * 0.92;
  const g = ctx.createRadialGradient(cx - size * 0.15, pad + size * 0.45, size * 0.05, cx, pad + size * 0.6, size * 0.5);
  g.addColorStop(0, "#c8ff7a");
  g.addColorStop(0.5, "#5fbf3a");
  g.addColorStop(1, "#2a6b1d");
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.moveTo(cx - size * 0.46, base);
  ctx.bezierCurveTo(cx - size * 0.5, pad + size * 0.45, cx - size * 0.25, pad + size * 0.18, cx, pad + size * 0.2);
  ctx.bezierCurveTo(cx + size * 0.28, pad + size * 0.18, cx + size * 0.5, pad + size * 0.45, cx + size * 0.46, base);
  ctx.quadraticCurveTo(cx, base + size * 0.06, cx - size * 0.46, base);
  ctx.fill();
  ctx.fillStyle = "rgba(255,255,255,0.45)";
  ctx.beginPath();
  ctx.ellipse(cx - size * 0.18, pad + size * 0.36, size * 0.08, size * 0.05, -0.5, 0, Math.PI * 2);
  ctx.fill();
  for (const dx of [-0.13, 0.13]) {
    ctx.fillStyle = "#fff";
    ctx.beginPath();
    ctx.ellipse(cx + size * dx, pad + size * 0.55, size * 0.075, size * 0.09, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#1a1a1a";
    ctx.beginPath();
    ctx.arc(cx + size * dx + size * 0.015, pad + size * 0.57, size * 0.04, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.strokeStyle = "#1a3a10";
  ctx.lineWidth = size * 0.02;
  ctx.beginPath();
  ctx.arc(cx, pad + size * 0.7, size * 0.1, 0.15 * Math.PI, 0.85 * Math.PI);
  ctx.stroke();
}

function drawMimic(ctx, pad, size) {
  const x = pad + size * 0.1;
  const w = size * 0.8;
  const y = pad + size * 0.3;
  const h = size * 0.6;
  // Body
  const wood = ctx.createLinearGradient(0, y, 0, y + h);
  wood.addColorStop(0, "#8a5a2b");
  wood.addColorStop(1, "#4a2c12");
  ctx.fillStyle = wood;
  roundRect(ctx, x, y + h * 0.35, w, h * 0.65, size * 0.04);
  ctx.fill();
  // Open lid, tilted back
  ctx.save();
  ctx.translate(x, y + h * 0.35);
  ctx.rotate(-0.35);
  ctx.fillStyle = "#6d4420";
  roundRect(ctx, 0, -h * 0.4, w, h * 0.4, size * 0.05);
  ctx.fill();
  ctx.fillStyle = "#d4a73a";
  ctx.fillRect(w * 0.12, -h * 0.4, w * 0.07, h * 0.4);
  ctx.fillRect(w * 0.81, -h * 0.4, w * 0.07, h * 0.4);
  ctx.restore();
  // Mouth, teeth, tongue
  ctx.fillStyle = "#2a0505";
  ctx.fillRect(x + w * 0.05, y + h * 0.3, w * 0.9, h * 0.14);
  ctx.fillStyle = "#f2efe2";
  for (let i = 0; i < 8; i++) {
    const tx = x + w * 0.07 + (i * w * 0.86) / 8;
    poly(ctx, [[tx, y + h * 0.36], [tx + w * 0.1, y + h * 0.36], [tx + w * 0.05, y + h * 0.48]]);
    ctx.fill();
  }
  ctx.fillStyle = "#d9465a";
  ctx.beginPath();
  ctx.ellipse(x + w * 0.5, y + h * 0.6, w * 0.16, h * 0.18, 0.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#d4a73a";
  ctx.fillRect(x + w * 0.12, y + h * 0.42, w * 0.07, h * 0.58);
  ctx.fillRect(x + w * 0.81, y + h * 0.42, w * 0.07, h * 0.58);
  // Eyes on the lid
  ctx.fillStyle = "#ffe14d";
  for (const dx of [0.3, 0.7]) {
    ctx.beginPath();
    ctx.arc(x + w * dx, y + h * 0.12, size * 0.04, 0, Math.PI * 2);
    ctx.fill();
  }
}

// ---------- the room ----------

// The room of a biome, painted once per size: walls of stones and a floor of
// flags in perspective, a dark doorway at the back, the biome's props.
function paintRoom(w, h, biome, scale) {
  const c = canvas(w * scale, h * scale);
  const ctx = c.getContext("2d");
  ctx.scale(scale, scale);
  const P = BIOMES[biome % BIOMES.length].palette;
  const rng = new Rng(1000 + biome);
  const VP = [w / 2, h * 0.44];
  const bx0 = w * 0.22;
  const bx1 = w * 0.78;
  const by0 = h * 0.1;
  const by1 = h * 0.64;
  const lw = Math.max(0.6, w / 500);

  // Points along rays from the vanishing point: s = 1 at the back wall.
  const wallPt = (side, s, f) => {
    const bx = side < 0 ? bx0 : bx1;
    const y = by0 + f * (by1 - by0);
    return [VP[0] + (bx - VP[0]) * s, VP[1] + (y - VP[1]) * s];
  };
  const floorPt = (g, s) => [VP[0] + (bx0 + g * (bx1 - bx0) - VP[0]) * s, VP[1] + (by1 - VP[1]) * s];
  const ceilPt = (g, s) => [VP[0] + (bx0 + g * (bx1 - bx0) - VP[0]) * s, VP[1] + (by0 - VP[1]) * s];
  // Depths evenly spaced in the world, not on the screen.
  const depths = (sMax, n) => Array.from({ length: n + 1 }, (_, i) => 1 / (1 - (i / n) * (1 - 1 / sMax)));

  ctx.fillStyle = P.wallDark;
  ctx.fillRect(0, 0, w, h);

  // Ceiling
  const sCeil = depths((VP[1] - 0) / (VP[1] - by0), 5);
  for (let i = 0; i < sCeil.length - 1; i++) {
    for (let g = -2; g < 3; g += 0.5) {
      poly(ctx, [ceilPt(g, sCeil[i]), ceilPt(g + 0.5, sCeil[i]), ceilPt(g + 0.5, sCeil[i + 1]), ceilPt(g, sCeil[i + 1])]);
      ctx.fillStyle = shade(P.wall, 0.42, rng);
      ctx.fill();
      ctx.strokeStyle = rgba(P.wallDark, 0.9);
      ctx.lineWidth = lw;
      ctx.stroke();
    }
  }

  // Side walls: stones in perspective, rows offset by half a stone.
  for (const side of [-1, 1]) {
    const sMax = side < 0 ? VP[0] / (VP[0] - bx0) : (w - VP[0]) / (bx1 - VP[0]);
    const s = depths(sMax * 1.02, 7);
    const rows = 9;
    for (let j = 0; j < rows; j++) {
      const off = j % 2 ? 0.5 : 0;
      for (let i = -1; i < s.length - 1; i++) {
        const a = clamp(i + off, 0, s.length - 1);
        const b = clamp(i + 1 + off, 0, s.length - 1);
        const sa = lerp(s[Math.floor(a)], s[Math.ceil(a)], a % 1);
        const sb = lerp(s[Math.floor(b)], s[Math.ceil(b)], b % 1);
        if (sb <= sa) continue;
        const f0 = j / rows;
        const f1 = (j + 1) / rows;
        poly(ctx, [wallPt(side, sa, f0), wallPt(side, sb, f0), wallPt(side, sb, f1), wallPt(side, sa, f1)]);
        // Nearer stones a bit lighter: the torches are on these walls.
        ctx.fillStyle = shade(P.wall, 0.62 + 0.18 * (i / s.length), rng);
        ctx.fill();
        ctx.strokeStyle = rgba(P.wallDark, 0.95);
        ctx.lineWidth = lw * (0.8 + i * 0.25);
        ctx.stroke();
      }
    }
  }

  // Floor: flagstones.
  const sFloor = depths((h - VP[1]) / (by1 - VP[1]) * 1.02, 7);
  for (let i = 0; i < sFloor.length - 1; i++) {
    for (let g = -3; g < 4; g += 0.34) {
      const off = i % 2 ? 0.17 : 0;
      poly(ctx, [floorPt(g + off, sFloor[i]), floorPt(g + off + 0.34, sFloor[i]), floorPt(g + off + 0.34, sFloor[i + 1]), floorPt(g + off, sFloor[i + 1])]);
      ctx.fillStyle = shade(P.floor, 0.7 + 0.25 * (i / sFloor.length), rng);
      ctx.fill();
      ctx.strokeStyle = rgba(P.wallDark, 0.9);
      ctx.lineWidth = lw * (0.8 + i * 0.3);
      ctx.stroke();
    }
  }

  // Back wall: bricks.
  const rows = 11;
  const bh = (by1 - by0) / rows;
  ctx.fillStyle = P.wallDark;
  ctx.fillRect(bx0, by0, bx1 - bx0, by1 - by0);
  for (let j = 0; j < rows; j++) {
    const bw = (bx1 - bx0) / 6;
    for (let x = bx0 - (j % 2 ? bw / 2 : 0); x < bx1; x += bw) {
      const x0 = Math.max(bx0, x) + lw;
      const x1 = Math.min(bx1, x + bw) - lw;
      if (x1 <= x0) continue;
      ctx.fillStyle = shade(P.wall, 0.78, rng);
      ctx.fillRect(x0, by0 + j * bh + lw, x1 - x0, bh - lw * 2);
      // A darker lower edge gives the bricks some relief.
      ctx.fillStyle = "rgba(0,0,0,0.18)";
      ctx.fillRect(x0, by0 + (j + 1) * bh - lw * 3, x1 - x0, lw * 2);
    }
  }

  // The doorway at the back: an arch on the depths.
  const dw = (bx1 - bx0) * 0.34;
  const dx = w / 2 - dw / 2;
  const dTop = by0 + (by1 - by0) * 0.3;
  const glow = ctx.createLinearGradient(0, dTop, 0, by1);
  glow.addColorStop(0, "#000");
  glow.addColorStop(1, rgba(P.accent, 0.35));
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.moveTo(dx, by1);
  ctx.lineTo(dx, dTop + dw / 2);
  ctx.arc(w / 2, dTop + dw / 2, dw / 2, Math.PI, 0);
  ctx.lineTo(dx + dw, by1);
  ctx.closePath();
  ctx.fill();
  // Voussoirs around the arch.
  for (let k = 0; k <= 8; k++) {
    const a0 = Math.PI + (k / 9) * Math.PI;
    const a1 = Math.PI + ((k + 1) / 9) * Math.PI;
    const r0 = dw / 2;
    const r1 = dw / 2 + bh * 0.9;
    const cy = dTop + dw / 2;
    poly(ctx, [[w / 2 + Math.cos(a0) * r0, cy + Math.sin(a0) * r0], [w / 2 + Math.cos(a0) * r1, cy + Math.sin(a0) * r1], [w / 2 + Math.cos(a1) * r1, cy + Math.sin(a1) * r1], [w / 2 + Math.cos(a1) * r0, cy + Math.sin(a1) * r0]]);
    ctx.fillStyle = shade(P.wall, 1.05, rng);
    ctx.fill();
    ctx.strokeStyle = P.wallDark;
    ctx.lineWidth = lw;
    ctx.stroke();
  }

  props(ctx, w, h, biome, rng, { VP, bx0, bx1, by0, by1, floorPt, wallPt, P, lw });

  // Light: dark at the top and the far corners, warm near the torches.
  const dark = ctx.createLinearGradient(0, 0, 0, h);
  dark.addColorStop(0, "rgba(0,0,0,0.55)");
  dark.addColorStop(0.45, "rgba(0,0,0,0.15)");
  dark.addColorStop(1, "rgba(0,0,0,0.35)");
  ctx.fillStyle = dark;
  ctx.fillRect(0, 0, w, h);
  return c;
}

// Biome props, all drawn with shapes: puddles and barrels in the cellar,
// tombstones and chains in the crypt, lava cracks and stalactites below.
function props(ctx, w, h, biome, rng, g) {
  const { bx0, bx1, by0, by1, floorPt, P, lw } = g;
  if (biome === 0) {
    // Moss on the back wall.
    for (let i = 0; i < 14; i++) {
      ctx.fillStyle = `rgba(110, 160, 60, ${rng.range(0.12, 0.3)})`;
      ctx.beginPath();
      ctx.ellipse(rng.range(bx0, bx1), rng.range(by0 + (by1 - by0) * 0.55, by1), rng.range(4, 14) * (w / 400), rng.range(2, 6) * (w / 400), 0, 0, Math.PI * 2);
      ctx.fill();
    }
    // Barrels on each side.
    for (const [gx, s] of [[-0.25, 1.35], [1.12, 1.25], [1.32, 1.6]]) {
      const [x, y] = floorPt(gx, s);
      const r = 26 * (w / 400) * s;
      const wood = ctx.createLinearGradient(x - r, 0, x + r, 0);
      wood.addColorStop(0, "#3b2512");
      wood.addColorStop(0.5, "#7a5129");
      wood.addColorStop(1, "#3b2512");
      ctx.fillStyle = wood;
      roundRect(ctx, x - r * 0.8, y - r * 2.1, r * 1.6, r * 2.1, r * 0.3);
      ctx.fill();
      ctx.fillStyle = "#2a2a2a";
      ctx.fillRect(x - r * 0.8, y - r * 1.75, r * 1.6, r * 0.12);
      ctx.fillRect(x - r * 0.8, y - r * 0.5, r * 1.6, r * 0.12);
      ctx.fillStyle = "#5e3d1d";
      ctx.beginPath();
      ctx.ellipse(x, y - r * 2.1, r * 0.8, r * 0.22, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    // Puddles reflecting the light.
    for (let i = 0; i < 3; i++) {
      const [x, y] = floorPt(rng.range(0.1, 0.9), rng.range(1.2, 2));
      ctx.fillStyle = "rgba(140, 170, 160, 0.16)";
      ctx.beginPath();
      ctx.ellipse(x, y, rng.range(18, 34) * (w / 400), rng.range(4, 8) * (w / 400), 0, 0, Math.PI * 2);
      ctx.fill();
    }
    // Roots from the ceiling.
    ctx.strokeStyle = "rgba(60, 40, 20, 0.9)";
    for (let i = 0; i < 6; i++) {
      const x = rng.range(w * 0.05, w * 0.95);
      ctx.lineWidth = lw * rng.range(2, 4);
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.bezierCurveTo(x + rng.range(-20, 20), h * 0.05, x + rng.range(-20, 20), h * 0.1, x + rng.range(-10, 10), h * rng.range(0.08, 0.16));
      ctx.stroke();
    }
  } else if (biome === 1) {
    // Tombstones along the back wall.
    for (let i = 0; i < 5; i++) {
      const gx = [0.06, 0.2, 0.8, 0.94, 0.68][i];
      const [x, y] = floorPt(gx, 1.04);
      const s = (w / 400) * rng.range(0.8, 1.1);
      ctx.fillStyle = shade("#6b6a80", 0.8, rng);
      ctx.beginPath();
      ctx.moveTo(x - 12 * s, y);
      ctx.lineTo(x - 12 * s, y - 22 * s);
      ctx.arc(x, y - 22 * s, 12 * s, Math.PI, 0);
      ctx.lineTo(x + 12 * s, y);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = "rgba(0,0,0,0.5)";
      ctx.lineWidth = lw * 1.5;
      ctx.beginPath();
      ctx.moveTo(x, y - 28 * s);
      ctx.lineTo(x, y - 14 * s);
      ctx.moveTo(x - 5 * s, y - 23 * s);
      ctx.lineTo(x + 5 * s, y - 23 * s);
      ctx.stroke();
    }
    // Hanging chains.
    ctx.strokeStyle = "rgba(150, 150, 170, 0.55)";
    for (const x of [w * 0.12, w * 0.3, w * 0.72, w * 0.9]) {
      const len = h * rng.range(0.12, 0.25);
      ctx.lineWidth = lw * 1.5;
      for (let y = 0; y < len; y += 7 * (w / 400)) {
        ctx.beginPath();
        ctx.ellipse(x, y, 2.4 * (w / 400), 3.6 * (w / 400), 0, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    // Torn banners on the side walls.
    for (const side of [-1, 1]) {
      const [x0, y0] = g.wallPt(side, 1.25, 0.08);
      const [x1, y1] = g.wallPt(side, 1.55, 0.08);
      const len = h * 0.26;
      ctx.fillStyle = "rgba(90, 40, 120, 0.85)";
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.lineTo(x1, y1 + len * 1.15);
      ctx.lineTo((x0 + x1) / 2, y0 + len * 0.95);
      ctx.lineTo(x0, y0 + len);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = "rgba(220, 190, 110, 0.7)";
      ctx.font = `${len * 0.22}px ${EMOJI}`;
      ctx.textAlign = "center";
      ctx.fillText("☠", (x0 + x1) / 2, y0 + len * 0.45);
    }
  } else {
    // Lava cracks in the floor, glowing.
    ctx.save();
    ctx.strokeStyle = "#ff7a1a";
    ctx.shadowColor = "#ff5a0a";
    ctx.shadowBlur = 14;
    for (let i = 0; i < 6; i++) {
      let [x, y] = floorPt(rng.range(-0.3, 1.3), rng.range(1.05, 1.8));
      ctx.lineWidth = lw * rng.range(1.5, 3.5);
      ctx.beginPath();
      ctx.moveTo(x, y);
      for (let k = 0; k < 6; k++) {
        x += rng.range(-30, 30) * (w / 400);
        y += rng.range(4, 18) * (w / 400);
        ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    ctx.restore();
    // Stalactites.
    ctx.fillStyle = "#1e0b07";
    for (let i = 0; i < 12; i++) {
      const x = rng.range(0, w);
      const len = h * rng.range(0.04, 0.14);
      const half = rng.range(5, 12) * (w / 400);
      poly(ctx, [[x - half, 0], [x + half, 0], [x + rng.range(-3, 3), len]]);
      ctx.fill();
    }
    // The doorway glows like a furnace.
    const gl = ctx.createRadialGradient(w / 2, by1, 2, w / 2, by1, (bx1 - bx0) * 0.5);
    gl.addColorStop(0, "rgba(255, 120, 40, 0.55)");
    gl.addColorStop(1, "rgba(255, 60, 10, 0)");
    ctx.fillStyle = gl;
    ctx.fillRect(0, 0, w, h);
  }
  void P;
}

// ---------- the scene ----------

export class Scene {
  // full: the room fills the canvas (menus); otherwise room and mirror share it.
  constructor(cv, { full = false } = {}) {
    this.full = full;
    this.cv = cv;
    this.ctx = cv.getContext("2d");
    this.biome = 0;
    this.rooms = new Map();
    this.particles = [];
    this.texts = [];
    this.effects = [];
    this.shakeT = 0;
    this.shakeA = 0;
    this.anim = { hit: 0, lunge: 0, dying: 0, enter: 1, hpTrail: 1, hpShown: 1, roar: 0 };
    this.ambient = [];
    this.resize();
  }

  // Portrait: the room above, the mirror below. Landscape: side by side.
  resize() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = this.cv.clientWidth || window.innerWidth;
    const H = this.cv.clientHeight || window.innerHeight;
    this.cv.width = Math.round(W * dpr);
    this.cv.height = Math.round(H * dpr);
    this.dpr = dpr;
    this.W = W;
    this.H = H;
    this.portrait = H >= W;
    if (this.full) {
      this.room = { x: 0, y: 0, w: W, h: H };
      this.mirror = { x: 0, y: H, w: W, h: 0 };
    } else if (this.portrait) {
      const split = Math.round(H * 0.5);
      this.room = { x: 0, y: 0, w: W, h: split };
      this.mirror = { x: 0, y: split, w: W, h: H - split };
    } else {
      const split = Math.round(W * 0.56);
      this.room = { x: 0, y: 0, w: split, h: H };
      this.mirror = { x: split, y: 0, w: W - split, h: H };
    }
    this.rooms.clear();
    this.vignette = null;
    this.ambient = [];
  }

  setBiome(b) {
    if (b !== this.biome) this.ambient = [];
    this.biome = b;
  }

  roomImage() {
    const key = `${this.biome}:${this.room.w}x${this.room.h}`;
    if (!this.rooms.has(key)) this.rooms.set(key, paintRoom(this.room.w, this.room.h, this.biome % BIOMES.length, this.dpr));
    return this.rooms.get(key);
  }

  // Where things stand in the room.
  get spots() {
    const r = this.room;
    return {
      monster: [r.x + r.w / 2, r.y + r.h * (this.portrait ? 0.86 : 0.8)],
      size: Math.min(r.w * 0.5, r.h * (this.portrait ? 0.56 : 0.5)),
      torches: [[r.x + r.w * 0.11, r.y + r.h * 0.34], [r.x + r.w * 0.89, r.y + r.h * 0.34]],
      door: [r.x + r.w / 2, r.y + r.h * 0.6],
    };
  }

  shake(amount) {
    this.shakeA = Math.max(this.shakeA, amount);
    this.shakeT = 0.35;
  }

  // ---------- per frame ----------

  begin(dt) {
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.W, this.H);
    this.shakeT = Math.max(0, this.shakeT - dt);
    const a = this.shakeT > 0 ? this.shakeA * (this.shakeT / 0.35) : 0;
    if (!a) this.shakeA = 0;
    this.offset = [(Math.random() - 0.5) * 2 * a, (Math.random() - 0.5) * 2 * a];
  }

  // The room with its torches and its air.
  drawRoom(now, dt, { door = 0 } = {}) {
    const ctx = this.ctx;
    const r = this.room;
    ctx.save();
    ctx.beginPath();
    ctx.rect(r.x, r.y, r.w, r.h);
    ctx.clip();
    ctx.translate(this.offset[0], this.offset[1]);
    // The room moves a little against the head, like a window: depth.
    const [lx, ly] = this.parallax(1);
    ctx.drawImage(this.roomImage(), r.x - 12 + lx, r.y - 9 + ly, r.w + 24, r.h + 18);
    ctx.translate(lx, ly);
    const P = BIOMES[this.biome % BIOMES.length].palette;
    const { torches, door: dp } = this.spots;
    // The doorway breathes.
    const pulse = 0.5 + 0.5 * Math.sin(now * 1.3);
    const dg = this.ctx.createRadialGradient(dp[0], dp[1], 2, dp[0], dp[1], r.w * 0.22);
    dg.addColorStop(0, rgba(P.accent, 0.1 + 0.08 * pulse + door * 0.4));
    dg.addColorStop(1, rgba(P.accent, 0));
    ctx.globalCompositeOperation = "lighter";
    ctx.fillStyle = dg;
    ctx.fillRect(r.x, r.y, r.w, r.h);
    // Torch light flickers.
    for (const [i, [x, y]] of torches.entries()) {
      const f = 0.82 + 0.12 * Math.sin(now * 9 + i * 2) + 0.06 * Math.sin(now * 23 + i);
      const lg = ctx.createRadialGradient(x, y, 2, x, y, r.w * 0.42 * f);
      lg.addColorStop(0, rgba(P.light, 0.32 * f));
      lg.addColorStop(0.4, rgba(P.light, 0.1 * f));
      lg.addColorStop(1, rgba(P.light, 0));
      ctx.fillStyle = lg;
      ctx.fillRect(r.x, r.y, r.w, r.h);
    }
    ctx.globalCompositeOperation = "source-over";
    for (const [i, [x, y]] of torches.entries()) this.torch(x, y, now + i * 1.7, P, r.w / 400);
    this.drawAmbient(now, dt, P);
    ctx.restore();
  }

  torch(x, y, t, P, s) {
    const ctx = this.ctx;
    // Sconce
    ctx.fillStyle = "#2b2219";
    ctx.fillRect(x - 3 * s, y, 6 * s, 16 * s);
    ctx.fillStyle = "#4a3b2a";
    ctx.beginPath();
    ctx.moveTo(x - 7 * s, y);
    ctx.lineTo(x + 7 * s, y);
    ctx.lineTo(x + 4 * s, y + 6 * s);
    ctx.lineTo(x - 4 * s, y + 6 * s);
    ctx.fill();
    // Flame: layered tongues that sway.
    const sway = Math.sin(t * 7) * 2 * s;
    const layers = [
      [P.light, 15, 1],
      ["#ffd27a", 10, 0.9],
      ["#fff6d8", 5, 0.95],
    ];
    for (const [color, hgt, a] of layers) {
      const hh = hgt * s * (1 + 0.15 * Math.sin(t * 13 + hgt));
      ctx.globalAlpha = a;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(x - hh * 0.45, y);
      ctx.quadraticCurveTo(x - hh * 0.5, y - hh * 0.9, x + sway, y - hh * 1.8);
      ctx.quadraticCurveTo(x + hh * 0.5, y - hh * 0.9, x + hh * 0.45, y);
      ctx.closePath();
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  // Dust in the cellar, mist in the crypt, embers in the abyss.
  drawAmbient(now, dt, P) {
    const ctx = this.ctx;
    const r = this.room;
    const biome = this.biome % BIOMES.length;
    const want = biome === 1 ? 10 : 34;
    while (this.ambient.length < want) {
      this.ambient.push({ x: r.x + Math.random() * r.w, y: r.y + Math.random() * r.h, v: Math.random(), p: Math.random() * 6 });
    }
    for (const a of this.ambient) {
      if (biome === 0) {
        a.y += dt * (4 + a.v * 6);
        a.x += Math.sin(now + a.p) * dt * 4;
        if (a.y > r.y + r.h) a.y = r.y;
        ctx.fillStyle = `rgba(255, 220, 160, ${0.12 + 0.18 * a.v})`;
        ctx.fillRect(a.x, a.y, 1.6, 1.6);
      } else if (biome === 1) {
        a.x += dt * (6 + a.v * 8);
        if (a.x > r.x + r.w + 120) a.x = r.x - 120;
        const fy = r.y + r.h * (0.55 + 0.35 * a.v);
        const g = ctx.createRadialGradient(a.x, fy, 1, a.x, fy, 70 + 60 * a.v);
        g.addColorStop(0, P.fog);
        g.addColorStop(1, "rgba(0,0,0,0)");
        ctx.fillStyle = g;
        ctx.fillRect(a.x - 140, fy - 140, 280, 280);
      } else {
        a.y -= dt * (18 + a.v * 30);
        a.x += Math.sin(now * 2 + a.p) * dt * 10;
        if (a.y < r.y) {
          a.y = r.y + r.h;
          a.x = r.x + Math.random() * r.w;
        }
        ctx.fillStyle = `rgba(255, ${120 + 80 * a.v}, 40, ${0.35 + 0.4 * a.v})`;
        ctx.fillRect(a.x, a.y, 2, 2);
      }
    }
  }

  // Where the player's head is (on the mirror, 0..1), smoothed: the room and
  // the monster shift against it (depth), the monster turns toward it.
  setHead(head, dt) {
    this.head = head;
    const k = Math.min(1, dt * 5);
    const tx = head ? 0.5 - head.x : 0;
    const ty = head ? 0.45 - head.y : 0;
    this.look ??= { x: 0, y: 0 };
    this.look.x += (tx - this.look.x) * k;
    this.look.y += (ty - this.look.y) * k;
  }

  parallax(depth) {
    const l = this.look ?? { x: 0, y: 0 };
    return [l.x * 22 * depth, l.y * 12 * depth];
  }

  // A line spoken by the monster, in a bubble above it.
  say(text, seconds = 2) {
    this.speech = { text, until: performance.now() / 1000 + seconds };
  }

  drawSpeech(now) {
    const sp = this.speech;
    const box = this.monsterBox;
    if (!sp || !box || now > sp.until) return;
    const ctx = this.ctx;
    ctx.save();
    ctx.font = `800 15px ${TEXT}`;
    const w = Math.min(this.room.w * 0.8, ctx.measureText(sp.text).width + 24);
    const x = clamp(box.x + box.w * 0.25, this.room.x + w / 2 + 8, this.room.x + this.room.w - w / 2 - 8);
    const y = Math.max(this.room.y + (this.safeTop ?? 0) + 150, box.top + box.h * 0.12);
    const k = Math.min(1, (sp.until - now) * 4);
    ctx.globalAlpha = k;
    roundRect(ctx, x - w / 2, y - 30, w, 30, 12);
    ctx.fillStyle = "rgba(246, 236, 214, 0.95)";
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(x - 30, y - 1);
    ctx.lineTo(x - 42, y + 12);
    ctx.lineTo(x - 18, y - 1);
    ctx.fill();
    ctx.fillStyle = "#2a1a10";
    ctx.textAlign = "center";
    ctx.fillText(sp.text, x, y - 10);
    ctx.restore();
  }

  // ---------- the monster ----------

  // m: the combat's monster; intent: combat.intent(); now: seconds.
  drawMonster(m, intent, now, dt) {
    if (!m) return;
    const ctx = this.ctx;
    const A = this.anim;
    const { monster: [mx, my], size } = this.spots;
    const def = m.def;
    const big = def.tier === "boss" ? 1.25 : def.tier === "elite" ? 1.12 : 1;
    const geant = m.affixes?.includes("geant") ? 1.18 : 1;
    // Big monsters stay under the life bar on short screens.
    const room = my - (this.room.y + (this.safeTop ?? 0) + 100);
    const S = Math.min(size * big * geant, room / 1.05);
    const sp = sprite(def.draw ? `#${def.draw}` : def.icon, 220);
    A.hit = Math.max(0, A.hit - dt * 4);
    A.lunge = Math.max(0, A.lunge - dt * 3.2);
    A.enter = Math.min(1, A.enter + dt * 1.2);
    A.roar = Math.max(0, A.roar - dt * 0.8);
    if (m.state === "mort") A.dying = Math.min(1, A.dying + dt * 1.1);
    else A.dying = 0;

    const windup = intent && intent.state === "prepa" ? intent.progress : 0;
    const frozen = m.freeze > 0;
    const stunned = m.stun > 0;
    const still = frozen || stunned;
    // Idle bob, windup tremble, lunge toward the player, knockback when hit.
    const bob = still ? 0 : Math.sin(now * 2.2) * S * 0.015;
    const tremble = windup > 0.2 ? (Math.random() - 0.5) * S * 0.03 * windup : 0;
    const enter = ease(A.enter);
    const lunge = Math.sin(A.lunge * Math.PI);
    let scale = (lerp(0.35, 1, enter) * (1 + 0.28 * lunge - 0.05 * windup + 0.04 * A.roar * Math.sin(now * 30))) * (1 - 0.35 * A.dying);
    const breathe = still ? 1 : 1 + Math.sin(now * 2.2) * 0.025;
    const [px, py] = this.parallax(2.2);
    // It leans toward where the blow will land.
    const zone = intent?.zone;
    const lean = zone === "gauche" ? -1 : zone === "droite" ? 1 : 0;
    let x = lerp(this.spots.door[0], mx, enter) + tremble + this.offset[0] + px + lean * S * 0.14 * windup;
    let y = lerp(this.spots.door[1], my, enter) + bob + S * 0.12 * lunge - S * 0.05 * A.hit + this.offset[1] + py - (zone === "haut" ? S * 0.08 * windup : 0);
    // And it turns toward the player's head.
    const aim = still || !this.head ? 0 : clamp(this.head.x - 0.5, -0.5, 0.5) * 0.2 + lean * 0.12 * windup;
    A.tilt = (A.tilt ?? 0) + (aim - (A.tilt ?? 0)) * Math.min(1, dt * 4);
    if (def.draw === "gelee") scale *= 1 + Math.sin(now * 4) * 0.04;

    ctx.save();
    ctx.beginPath();
    ctx.rect(this.room.x, this.room.y, this.room.w, this.room.h);
    ctx.clip();
    // Shadow on the floor.
    ctx.fillStyle = `rgba(0,0,0,${0.45 * (1 - A.dying)})`;
    ctx.beginPath();
    ctx.ellipse(x, my + this.offset[1] + py, S * 0.36 * scale, S * 0.07 * scale, 0, 0, Math.PI * 2);
    ctx.fill();
    // Aura of bosses.
    if (def.aura || def.tier === "boss") {
      const ag = ctx.createRadialGradient(x, y - S * 0.5 * scale, 4, x, y - S * 0.5 * scale, S * 0.85 * scale);
      ag.addColorStop(0, rgba(def.aura ?? "#ffcf5a", 0.28 + 0.1 * Math.sin(now * 3)));
      ag.addColorStop(1, rgba(def.aura ?? "#ffcf5a", 0));
      ctx.fillStyle = ag;
      ctx.fillRect(x - S, y - S * 1.4, S * 2, S * 1.6);
    }
    const dw = (sp.img.width / sp.size) * S * scale;
    const dh = (sp.img.height / sp.size) * S * scale * breathe;
    // Drawn turned around its feet.
    ctx.translate(x, y);
    ctx.rotate(A.tilt);
    ctx.translate(-x, -y);
    const dx = x - dw / 2;
    const dy = y - dh * 0.88;
    ctx.globalAlpha = 1 - A.dying;
    // The windup glows red behind it.
    if (windup > 0) {
      ctx.globalAlpha = (1 - A.dying) * Math.min(1, 0.3 + windup);
      const k = 1.06 + 0.04 * Math.sin(now * 20);
      ctx.drawImage(sp.glow, x - (dw * k) / 2, y - dh * k * 0.88, dw * k, dh * k);
      ctx.globalAlpha = 1 - A.dying;
    }
    // Lit by the torches of the floor: their colour above, darker at the feet.
    ctx.drawImage(litSprite(sp, BIOMES[this.biome % BIOMES.length].palette.light), dx, dy, dw, dh);
    if (A.hit > 0) {
      ctx.globalAlpha = A.hit * 0.85;
      ctx.drawImage(sp.white, dx, dy, dw, dh);
    }
    if (frozen) {
      ctx.globalAlpha = 0.45;
      ctx.drawImage(sp.blue, dx, dy, dw, dh);
    }
    ctx.globalAlpha = 1;
    // A crown for kings.
    if (def.crown) {
      ctx.font = `${S * 0.3 * scale}px ${EMOJI}`;
      ctx.textAlign = "center";
      ctx.fillText(def.crown, x, dy + dh * 0.24);
    }
    // Statuses around it.
    const head = [x, dy + dh * 0.12];
    if (stunned) {
      for (let i = 0; i < 3; i++) {
        const a = now * 4 + (i * Math.PI * 2) / 3;
        this.star4(head[0] + Math.cos(a) * S * 0.25, head[1] + Math.sin(a) * S * 0.06, S * 0.04, "#ffe066");
      }
    }
    if (m.burn > 0 && Math.random() < dt * 30) this.particle({ x: x + (Math.random() - 0.5) * S * 0.5, y: y - Math.random() * S * 0.7, vx: 0, vy: -60, life: 0.6, size: 4, color: Math.random() < 0.5 ? "#ff7b39" : "#ffd23f", glow: true });
    if (m.poison > 0 && Math.random() < dt * 14) this.particle({ x: x + (Math.random() - 0.5) * S * 0.5, y: y - Math.random() * S * 0.6, vx: 0, vy: -30, life: 0.9, size: 5, color: "#7ee05a", ring: true });
    if (m.charm > 0 && Math.random() < dt * 4) this.text(head[0] + (Math.random() - 0.5) * S * 0.4, head[1], "💗", { size: 18, life: 1.2, vy: -30 });
    if (frozen && Math.random() < dt * 10) this.particle({ x: x + (Math.random() - 0.5) * S * 0.6, y: y - Math.random() * S * 0.8, vx: 0, vy: 10, life: 0.8, size: 3, color: "#dff6ff" });
    ctx.restore();
    this.monsterBox = { x, y: dy + dh * 0.5, top: dy, w: dw, h: dh };
  }

  star4(x, y, r, color) {
    const ctx = this.ctx;
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4;
      const d = i % 2 ? r * 0.35 : r;
      ctx.lineTo(x + Math.cos(a) * d, y + Math.sin(a) * d);
    }
    ctx.closePath();
    ctx.fill();
  }

  // Life bar, name, traits and what it is about to do.
  drawMonsterHud(m, intent, affixes, dt) {
    if (!m || m.state === "mort") return;
    const ctx = this.ctx;
    const r = this.room;
    const A = this.anim;
    const frac = m.hp / m.maxHp;
    A.hpShown = frac;
    A.hpTrail = A.hpTrail > frac ? Math.max(frac, A.hpTrail - dt * 0.6) : frac;
    const w = Math.min(r.w * 0.62, 300);
    const x = r.x + (r.w - w) / 2;
    // Below the HUD line (and the notch).
    const y = r.y + (this.safeTop ?? 0) + (this.portrait ? 74 : 66);
    ctx.save();
    ctx.font = `700 ${this.portrait ? 15 : 17}px ${TITLE}`;
    ctx.textAlign = "center";
    ctx.fillStyle = "#f3e6c4";
    ctx.shadowColor = "rgba(0,0,0,0.9)";
    ctx.shadowBlur = 6;
    const tags = affixes.map((a) => a.icon).join(" ");
    ctx.fillText(`${m.name}${tags ? "  " + tags : ""}`, r.x + r.w / 2, y - 8);
    ctx.shadowBlur = 0;
    roundRect(ctx, x, y, w, 12, 6);
    ctx.fillStyle = "rgba(10, 6, 6, 0.8)";
    ctx.fill();
    ctx.strokeStyle = "rgba(232, 193, 112, 0.7)";
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.save();
    roundRect(ctx, x + 2, y + 2, w - 4, 8, 4);
    ctx.clip();
    ctx.fillStyle = "rgba(255,255,255,0.75)";
    ctx.fillRect(x + 2, y + 2, (w - 4) * A.hpTrail, 8);
    const hg = ctx.createLinearGradient(0, y, 0, y + 12);
    hg.addColorStop(0, "#ff5a4f");
    hg.addColorStop(1, "#a3131c");
    ctx.fillStyle = hg;
    ctx.fillRect(x + 2, y + 2, (w - 4) * frac, 8);
    ctx.restore();
    ctx.font = `800 11px ${TEXT}`;
    ctx.fillStyle = "#fff";
    ctx.fillText(`${Math.ceil(m.hp)} / ${m.maxHp}`, r.x + r.w / 2, y + 10);
    // Armour and statuses next to the bar.
    const chips = [];
    if (m.armor > 0) chips.push(`🛡️${m.armor}`);
    if (m.burn > 0) chips.push(`🔥${Math.ceil(m.burn)}`);
    if (m.poison > 0) chips.push(`🧪${m.poison}`);
    if (m.freeze > 0) chips.push(`❄️${Math.ceil(m.freeze)}`);
    if (m.stun > 0) chips.push(`💫${Math.ceil(m.stun)}`);
    if (m.charm > 0) chips.push(`💗${m.charm}`);
    if (m.curse > 0) chips.push(`💀${Math.ceil(m.curse)}`);
    if (chips.length) {
      ctx.font = `700 12px ${TEXT}`;
      ctx.fillStyle = "#f3e6c4";
      ctx.fillText(chips.join("  "), r.x + r.w / 2, y + 27);
    }
    // The move under way.
    if (intent) {
      const label = intent.move.name;
      ctx.font = `700 ${this.portrait ? 14 : 16}px ${TITLE}`;
      const tw = ctx.measureText(label).width + 26;
      const iy = y + (chips.length ? 36 : 22);
      roundRect(ctx, r.x + r.w / 2 - tw / 2, iy, tw, 24, 12);
      ctx.fillStyle = "rgba(120, 10, 10, 0.75)";
      ctx.fill();
      ctx.strokeStyle = "rgba(255, 120, 100, 0.8)";
      ctx.stroke();
      ctx.fillStyle = "#ffe4dc";
      ctx.fillText(label, r.x + r.w / 2, iy + 17);
    }
    ctx.restore();
  }

  // ---------- over the camera image ----------

  // The mirror's frame: gold lines and dark edges, so the camera image looks like a magic mirror.
  drawMirrorFrame(accent = "#e8c170", { danger = false, now = 0 } = {}) {
    const ctx = this.ctx;
    const m = this.mirror;
    ctx.save();
    if (danger) {
      // Low life: the edges of the mirror beat red.
      const beat = Math.max(0, Math.sin(now * 7)) ** 3;
      const g = ctx.createRadialGradient(m.x + m.w / 2, m.y + m.h / 2, Math.min(m.w, m.h) * 0.3, m.x + m.w / 2, m.y + m.h / 2, Math.max(m.w, m.h) * 0.7);
      g.addColorStop(0, "rgba(160, 0, 0, 0)");
      g.addColorStop(1, `rgba(190, 10, 10, ${0.25 + 0.35 * beat})`);
      ctx.fillStyle = g;
      ctx.fillRect(m.x, m.y, m.w, m.h);
    }
    if (!this.vignette || this.vignette.w !== m.w || this.vignette.h !== m.h) {
      const c = canvas(m.w, m.h);
      const vc = c.getContext("2d");
      const g = vc.createRadialGradient(m.w / 2, m.h / 2, Math.min(m.w, m.h) * 0.35, m.w / 2, m.h / 2, Math.max(m.w, m.h) * 0.75);
      g.addColorStop(0, "rgba(0,0,0,0)");
      g.addColorStop(1, "rgba(10,4,2,0.75)");
      vc.fillStyle = g;
      vc.fillRect(0, 0, m.w, m.h);
      this.vignette = { c, w: m.w, h: m.h };
    }
    ctx.drawImage(this.vignette.c, m.x, m.y, m.w, m.h);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2;
    ctx.globalAlpha = 0.85;
    const inset = 6;
    roundRect(ctx, m.x + inset, m.y + inset, m.w - inset * 2, m.h - inset * 2, 14);
    ctx.stroke();
    ctx.globalAlpha = 0.35;
    ctx.lineWidth = 1;
    roundRect(ctx, m.x + inset + 5, m.y + inset + 5, m.w - inset * 2 - 10, m.h - inset * 2 - 10, 10);
    ctx.stroke();
    ctx.globalAlpha = 1;
    // Diamonds in the corners.
    ctx.fillStyle = accent;
    for (const [cx, cy] of [[m.x + inset, m.y + inset], [m.x + m.w - inset, m.y + inset], [m.x + inset, m.y + m.h - inset], [m.x + m.w - inset, m.y + m.h - inset]]) {
      poly(ctx, [[cx, cy - 7], [cx + 7, cy], [cx, cy + 7], [cx - 7, cy]]);
      ctx.fill();
    }
    // The seam between room and mirror.
    const seam = ctx.createLinearGradient(0, 0, 1, 1);
    void seam;
    ctx.fillStyle = "#120a06";
    if (this.portrait) ctx.fillRect(0, m.y - 2, this.W, 4);
    else ctx.fillRect(m.x - 2, 0, 4, this.H);
    ctx.fillStyle = accent;
    if (this.portrait) ctx.fillRect(0, m.y - 1, this.W, 1);
    else ctx.fillRect(m.x - 1, 0, 1, this.H);
    ctx.restore();
  }

  // A point of the mirror (0..1 as seen) in pixels.
  at(p) {
    const m = this.mirror;
    return [m.x + p.x * m.w, m.y + p.y * m.h];
  }

  // The blow about to land: its zone, red and striped, and the next ones faint.
  drawZones(intent, now) {
    if (!intent) return;
    const ctx = this.ctx;
    const m = this.mirror;
    ctx.save();
    ctx.beginPath();
    ctx.rect(m.x, m.y, m.w, m.h);
    ctx.clip();
    const zoneRect = (z) => {
      const Z = ZONES[z];
      return [m.x + Z.x0 * m.w, m.y + Z.y0 * m.h, (Z.x1 - Z.x0) * m.w, (Z.y1 - Z.y0) * m.h];
    };
    for (const z of intent.upcoming ?? []) {
      const [x, y, w, h] = zoneRect(z);
      ctx.strokeStyle = "rgba(255, 90, 70, 0.35)";
      ctx.setLineDash([8, 8]);
      ctx.lineWidth = 2;
      ctx.strokeRect(x + 4, y + 4, w - 8, h - 8);
      ctx.setLineDash([]);
    }
    if (intent.zone) {
      const [x, y, w, h] = zoneRect(intent.zone);
      const p = intent.progress;
      const blink = 0.5 + 0.5 * Math.sin(now * (8 + 14 * p));
      ctx.fillStyle = `rgba(220, 30, 20, ${0.16 + 0.22 * p + 0.08 * blink})`;
      ctx.fillRect(x, y, w, h);
      // Stripes sliding.
      ctx.save();
      ctx.beginPath();
      ctx.rect(x, y, w, h);
      ctx.clip();
      ctx.strokeStyle = `rgba(255, 60, 40, ${0.18 + 0.2 * p})`;
      ctx.lineWidth = 10;
      const off = (now * 60) % 40;
      for (let k = -h; k < w + h; k += 40) {
        ctx.beginPath();
        ctx.moveTo(x + k + off, y);
        ctx.lineTo(x + k + off - h, y + h);
        ctx.stroke();
      }
      ctx.restore();
      ctx.strokeStyle = `rgba(255, 80, 60, ${0.6 + 0.4 * blink})`;
      ctx.lineWidth = 3;
      ctx.strokeRect(x + 1.5, y + 1.5, w - 3, h - 3);
      // A ring that closes as the blow comes.
      const cx = x + w / 2;
      const cy = y + h / 2;
      const R = Math.min(w, h) * 0.18;
      ctx.lineWidth = 6;
      ctx.strokeStyle = "rgba(255, 220, 200, 0.9)";
      ctx.beginPath();
      ctx.arc(cx, cy, R, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * (1 - p));
      ctx.stroke();
      ctx.font = `${R * 0.9}px ${EMOJI}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("⚠️", cx, cy);
      ctx.textBaseline = "alphabetic";
    }
    ctx.restore();
  }

  // The player's head and hands, as the AI sees them.
  drawPlayer(head, danger, hands, { face = null } = {}) {
    const ctx = this.ctx;
    const m = this.mirror;
    ctx.save();
    ctx.beginPath();
    ctx.rect(m.x, m.y, m.w, m.h);
    ctx.clip();
    if (head) {
      const [x, y] = this.at(head);
      const color = danger ? "#ff5a4f" : "#5fe0a0";
      ctx.strokeStyle = color;
      ctx.lineWidth = 3;
      ctx.shadowColor = color;
      ctx.shadowBlur = 12;
      ctx.beginPath();
      ctx.arc(x, y, 16, 0, Math.PI * 2);
      ctx.stroke();
      ctx.shadowBlur = 0;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x, y, 4, 0, Math.PI * 2);
      ctx.fill();
      if (face) this.chip(x, y + 34, face, "rgba(10, 8, 6, 0.75)");
    }
    for (const h of hands) {
      const [x, y] = this.at(h);
      this.chip(x, y, h.label, h.on ? "rgba(30, 110, 70, 0.85)" : "rgba(10, 8, 6, 0.7)");
    }
    ctx.restore();
  }

  chip(x, y, text, bg) {
    const ctx = this.ctx;
    ctx.font = `800 15px ${TEXT}`;
    const w = ctx.measureText(text).width + 16;
    roundRect(ctx, x - w / 2, y - 13, w, 26, 13);
    ctx.fillStyle = bg;
    ctx.fill();
    ctx.fillStyle = "#fff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, x, y + 1);
    ctx.textBaseline = "alphabetic";
  }

  // The square in the middle where colours count, when a colour card is in hand.
  drawColorPatch(colors, want) {
    const ctx = this.ctx;
    const m = this.mirror;
    // The middle 40 % of the camera image, as the mirror crops it: close enough to the middle of the mirror.
    const s = Math.min(m.w, m.h) * 0.42;
    const x = m.x + m.w / 2 - s / 2;
    const y = m.y + m.h / 2 - s / 2;
    const hues = { rouge: "#ff4040", bleu: "#4a8cff", vert: "#3fd16b", jaune: "#ffd23f" };
    let best = null;
    for (const c of want) if ((colors?.[c] ?? 0) > (best ? colors[best] : 0.05)) best = c;
    ctx.save();
    ctx.setLineDash([10, 8]);
    ctx.lineWidth = 3;
    ctx.strokeStyle = best ? hues[best] : "rgba(255,255,255,0.4)";
    roundRect(ctx, x, y, s, s, 16);
    ctx.stroke();
    ctx.restore();
    void ctx;
  }

  // ---------- micro-défis ----------

  // The order of a micro-défi, big across the room; pop: 0..1 since it appeared.
  drawOrder(text, sub, pop, color = "#fff6dc") {
    const ctx = this.ctx;
    const r = this.room;
    const y = r.y + (this.safeTop ?? 0) + (this.portrait ? 120 : 110);
    const k = pop < 1 ? 0.6 + 0.4 * ease(pop) + 0.12 * Math.sin(pop * Math.PI) : 1;
    ctx.save();
    ctx.translate(r.x + r.w / 2, y);
    ctx.scale(k, k);
    ctx.textAlign = "center";
    let size = Math.min(44, r.w / 9);
    ctx.font = `900 ${size}px "Cinzel Decorative", ${TITLE}`;
    while (ctx.measureText(text).width > r.w * 0.92 && size > 18) {
      size -= 2;
      ctx.font = `900 ${size}px "Cinzel Decorative", ${TITLE}`;
    }
    ctx.lineWidth = 7;
    ctx.strokeStyle = "rgba(0,0,0,0.85)";
    ctx.lineJoin = "round";
    ctx.strokeText(text, 0, 0);
    ctx.fillStyle = color;
    ctx.fillText(text, 0, 0);
    if (sub) {
      ctx.font = `800 17px ${TEXT}`;
      ctx.lineWidth = 5;
      ctx.strokeText(sub, 0, 28);
      ctx.fillStyle = "#f3e6c4";
      ctx.fillText(sub, 0, 28);
    }
    ctx.restore();
  }

  // A burning fuse along the seam between room and mirror: k = 1 full, 0 burnt.
  drawFuse(k, now) {
    if (k <= 0) return;
    const ctx = this.ctx;
    const m = this.mirror;
    const portrait = this.portrait;
    const x0 = portrait ? 12 : m.x - 6;
    const len = portrait ? this.W - 24 : this.H - 24;
    const y0 = portrait ? m.y - 6 : 12;
    ctx.save();
    ctx.lineCap = "round";
    ctx.strokeStyle = "#6b4a2a";
    ctx.lineWidth = 6;
    ctx.beginPath();
    if (portrait) {
      ctx.moveTo(x0, y0);
      ctx.lineTo(x0 + len * k, y0);
    } else {
      ctx.moveTo(x0, y0);
      ctx.lineTo(x0, y0 + len * k);
    }
    ctx.stroke();
    const sx = portrait ? x0 + len * k : x0;
    const sy = portrait ? y0 : y0 + len * k;
    const g = ctx.createRadialGradient(sx, sy, 1, sx, sy, 18);
    g.addColorStop(0, "#fff7d0");
    g.addColorStop(0.3, k < 0.3 ? "#ff4a2a" : "#ffb02a");
    g.addColorStop(1, "rgba(255,120,30,0)");
    ctx.fillStyle = g;
    ctx.fillRect(sx - 18, sy - 18, 36, 36);
    ctx.restore();
    if (Math.random() < 0.7) this.particle({ x: sx, y: sy, vx: (Math.random() - 0.5) * 120, vy: -40 - Math.random() * 90, life: 0.35, size: 2.5, color: "#ffd27a", glow: true, gravity: 300 });
  }

  // Candles for the lives of a burst of défis.
  drawCandles(lives, max, now) {
    const ctx = this.ctx;
    const r = this.room;
    const y = r.y + (this.safeTop ?? 0) + 62;
    ctx.save();
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (let i = 0; i < max; i++) {
      const x = r.x + r.w / 2 + (i - (max - 1) / 2) * 34;
      ctx.globalAlpha = i < lives ? 1 : 0.35;
      ctx.font = `26px ${EMOJI}`;
      ctx.fillText(i < lives ? "🕯️" : "💨", x, y + (i < lives ? Math.sin(now * 3 + i) * 1.5 : 0));
    }
    ctx.restore();
  }

  // ---------- on the player ----------

  // What the player wears and carries, drawn on their face in the mirror.
  // face: pixel points { nose, top, chin, mouth, cheeks, roll, h } (h: forehead to chin).
  drawGear(face, gear, now) {
    if (!face) return;
    const ctx = this.ctx;
    const m = this.mirror;
    const { top, chin, cheeks, roll, h } = face;
    const up = [Math.sin(roll), -Math.cos(roll)]; // the head's "up", tilted
    const at = (p, du, ds = 0) => [p[0] + up[0] * du * h - up[1] * ds * h, p[1] + up[1] * du * h + up[0] * ds * h];
    const emoji = (icon, [x, y], size, angle = roll) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(angle);
      ctx.font = `${size}px ${EMOJI}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(icon, 0, 0);
      ctx.restore();
    };
    ctx.save();
    ctx.beginPath();
    ctx.rect(m.x, m.y, m.w, m.h);
    ctx.clip();
    // A shield: a bubble around the head, one ring per shield.
    if (gear.shield > 0) {
      const [cx, cy] = face.nose;
      for (let i = 0; i < gear.shield; i++) {
        const R = h * (0.95 + i * 0.14);
        ctx.strokeStyle = `rgba(130, 190, 255, ${0.75 - i * 0.15})`;
        ctx.lineWidth = 3;
        ctx.beginPath();
        for (let k = 0; k <= 6; k++) {
          const a = (k * Math.PI) / 3 + now * (0.4 + i * 0.2) * (i % 2 ? -1 : 1);
          ctx.lineTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R);
        }
        ctx.stroke();
      }
      const g = ctx.createRadialGradient(cx, cy, h * 0.6, cx, cy, h * 1.1);
      g.addColorStop(0, "rgba(120, 180, 255, 0)");
      g.addColorStop(1, "rgba(120, 180, 255, 0.18)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(cx, cy, h * 1.1, 0, Math.PI * 2);
      ctx.fill();
    }
    const r = new Set(gear.relics);
    if (r.has("cape")) {
      // A dark hood around the head.
      ctx.save();
      ctx.translate(face.nose[0], face.nose[1]);
      ctx.rotate(roll);
      const g = ctx.createRadialGradient(0, -h * 0.1, h * 0.45, 0, -h * 0.1, h * 0.95);
      g.addColorStop(0, "rgba(30, 10, 40, 0)");
      g.addColorStop(0.7, "rgba(30, 10, 40, 0.55)");
      g.addColorStop(1, "rgba(30, 10, 40, 0)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.ellipse(0, -h * 0.15, h * 0.85, h * 0.95, 0, Math.PI, 0);
      ctx.fill();
      ctx.restore();
    }
    if (r.has("masque")) {
      // War paint under the eyes.
      ctx.strokeStyle = "rgba(200, 20, 20, 0.75)";
      ctx.lineWidth = Math.max(3, h * 0.035);
      ctx.lineCap = "round";
      for (const c of cheeks) {
        const mid = [(c[0] * 2 + face.nose[0]) / 3, (c[1] * 2 + face.nose[1]) / 3];
        for (const k of [-0.05, 0.05]) {
          const p = at(mid, 0.06 + k);
          ctx.beginPath();
          ctx.moveTo(p[0] - h * 0.08, p[1]);
          ctx.lineTo(p[0] + h * 0.08, p[1]);
          ctx.stroke();
        }
      }
    }
    if (r.has("lanterne")) {
      const p = at(cheeks[0], -0.15, 0.55);
      const g = ctx.createRadialGradient(p[0], p[1], 2, p[0], p[1], h * 0.9);
      g.addColorStop(0, `rgba(255, 190, 90, ${0.35 + 0.08 * Math.sin(now * 7)})`);
      g.addColorStop(1, "rgba(255, 190, 90, 0)");
      ctx.globalCompositeOperation = "lighter";
      ctx.fillStyle = g;
      ctx.fillRect(p[0] - h, p[1] - h, h * 2, h * 2);
      ctx.globalCompositeOperation = "source-over";
      emoji("🏮", [p[0], p[1] + Math.sin(now * 2) * 4], h * 0.38, 0);
    }
    if (r.has("couronne")) emoji("👑", at(top, 0.22), h * 0.6);
    else if (r.has("casque")) emoji("🪖", at(top, 0.08), h * 0.95);
    if (r.has("plume")) emoji("🪶", at(top, 0.05, -0.38), h * 0.42, roll + 0.5);
    if (r.has("chat")) emoji("🐈‍⬛", at(chin, -0.25, 0.75), h * 0.55, 0);
    // Buffs waiting: a target for a critical, sparkles for a blessing.
    if (gear.crit > 0) emoji("🎯", [face.nose[0] + Math.cos(now * 2) * h * 0.9, face.nose[1] + Math.sin(now * 2) * h * 0.5], h * 0.25, 0);
    if (gear.parry > 0) emoji("🤺", at(top, -0.2, 0.75), h * 0.3, 0);
    ctx.restore();
  }

  // A blow that lands on the player: claws, flames or a web on the face, and the mirror cracks.
  hurt(style, face, zone) {
    const [x, y] = face ? face.nose : [this.mirror.x + this.mirror.w / 2, this.mirror.y + this.mirror.h / 2];
    const h = face?.h ?? this.mirror.h * 0.3;
    if (style === "feu") this.fireZone(zone, 1.4);
    if (style === "toile") this.effects.push({ kind: "toile", at: [x, y], r: h * 1.4, t: 0, life: 2.2 });
    else this.effects.push({ kind: "griffes", at: [x, y], r: h, t: 0, life: 0.6 });
    // Cracks in the glass, from a point near the face.
    const lines = [];
    const cx = x + (Math.random() - 0.5) * h;
    const cy = y + (Math.random() - 0.5) * h * 0.6;
    for (let i = 0; i < 9; i++) {
      let a = (i / 9) * Math.PI * 2 + Math.random() * 0.4;
      let px = cx;
      let py = cy;
      const pts = [[px, py]];
      const len = h * (0.6 + Math.random() * 1.2);
      for (let k = 0; k < 4; k++) {
        a += (Math.random() - 0.5) * 0.7;
        px += Math.cos(a) * (len / 4);
        py += Math.sin(a) * (len / 4);
        pts.push([px, py]);
      }
      lines.push(pts);
    }
    this.effects.push({ kind: "fissure", lines, t: 0, life: 1.8 });
  }

  // Flames over a zone of the mirror (a dragon's breath, a jet of fire).
  fireZone(zone, k = 1) {
    const m = this.mirror;
    const Z = zone ? ZONES[zone] : { x0: 0, x1: 1, y0: 0, y1: 1 };
    for (let i = 0; i < 70 * k; i++) {
      const x = m.x + (Z.x0 + Math.random() * (Z.x1 - Z.x0)) * m.w;
      const y = m.y + (Z.y0 + Math.random() * (Z.y1 - Z.y0)) * m.h;
      this.particle({ x, y, vx: (Math.random() - 0.5) * 60, vy: -80 - Math.random() * 160, life: 0.5 + Math.random() * 0.6, size: 6 + Math.random() * 10, color: ["#ff5a1a", "#ff9a2a", "#ffd25a"][i % 3], glow: true, drag: 1 });
    }
  }

  // A spell leaves the player: a ring and sparks at the hand or the mouth.
  castFlash(x, y, color) {
    this.effects.push({ kind: "anneau", at: [x, y], color, t: 0, life: 0.45 });
    this.burst(x, y, color, 18, 180, { glow: true, size: 4, life: 0.5 });
  }

  // ---------- effects ----------

  particle(p) {
    this.particles.push({ ...p, t: 0 });
  }

  text(x, y, text, { size = 22, color = "#fff", life = 1, vy = -40, font = TITLE, weight = 800, glow = null } = {}) {
    this.texts.push({ x, y, text, size, color, life, t: 0, vy, font, weight, glow });
  }

  burst(x, y, color, n = 16, speed = 160, { size = 3, life = 0.6, glow = false } = {}) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const s = speed * (0.4 + Math.random() * 0.8);
      this.particle({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: life * (0.6 + Math.random() * 0.6), size, color, glow, drag: 2.5 });
    }
  }

  // A spell from a card to the monster: kind decides the look.
  spell(kind, from, to, color) {
    this.effects.push({ kind, from, to, color, t: 0, life: kind === "eclair" || kind === "lumiere" ? 0.45 : kind === "epee" ? 0.35 : 0.55 });
  }

  // Claw marks across the zone that was hit, or the whole mirror.
  slash(zone, hit) {
    this.effects.push({ kind: "griffe", zone, hit, t: 0, life: 0.45 });
  }

  shieldPulse() {
    this.effects.push({ kind: "bulle", t: 0, life: 0.7 });
  }

  drawEffects(dt) {
    const ctx = this.ctx;
    ctx.save();
    for (const e of this.effects) {
      e.t += dt;
      const k = clamp(e.t / e.life, 0, 1);
      const [fx, fy] = e.from ?? [0, 0];
      const [tx, ty] = e.to ?? [0, 0];
      switch (e.kind) {
        case "feu":
        case "glace":
        case "ombre":
        case "ronces":
        case "charme":
        case "visee":
        case "soin":
        case "rugissement": {
          // A bolt that flies on an arc, leaving a trail.
          const t = ease(k);
          const x = lerp(fx, tx, t);
          const y = lerp(fy, ty, t) - Math.sin(t * Math.PI) * 60;
          const color = e.color;
          ctx.globalCompositeOperation = "lighter";
          const r = e.kind === "feu" ? 16 : 11;
          const g = ctx.createRadialGradient(x, y, 1, x, y, r * 2.2);
          g.addColorStop(0, "#ffffff");
          g.addColorStop(0.3, color);
          g.addColorStop(1, "rgba(0,0,0,0)");
          ctx.fillStyle = g;
          ctx.fillRect(x - r * 2.2, y - r * 2.2, r * 4.4, r * 4.4);
          ctx.globalCompositeOperation = "source-over";
          if (Math.random() < 0.9) this.particle({ x, y, vx: (Math.random() - 0.5) * 40, vy: (Math.random() - 0.5) * 40, life: 0.35, size: 4, color, glow: true });
          break;
        }
        case "eclair": {
          // Lightning from the top of the room to the monster.
          if (k < 0.7) {
            ctx.strokeStyle = "#fffbe0";
            ctx.shadowColor = e.color;
            ctx.shadowBlur = 18;
            ctx.lineWidth = 4 * (1 - k);
            ctx.beginPath();
            let x = tx + (Math.random() - 0.5) * 40;
            let y = this.room.y;
            ctx.moveTo(x, y);
            const steps = 8;
            for (let i = 1; i <= steps; i++) {
              x = lerp(x, tx, 0.35) + (Math.random() - 0.5) * 36;
              y = lerp(this.room.y, ty, i / steps);
              ctx.lineTo(x, y);
            }
            ctx.stroke();
            ctx.shadowBlur = 0;
            ctx.fillStyle = `rgba(255, 250, 220, ${0.25 * (1 - k)})`;
            ctx.fillRect(this.room.x, this.room.y, this.room.w, this.room.h);
          }
          break;
        }
        case "lumiere": {
          // A column of light falls on the monster.
          const w = 60 * (1 - k * 0.6);
          const g = ctx.createLinearGradient(tx - w, 0, tx + w, 0);
          g.addColorStop(0, "rgba(255,240,170,0)");
          g.addColorStop(0.5, `rgba(255,248,210,${0.85 * (1 - k)})`);
          g.addColorStop(1, "rgba(255,240,170,0)");
          ctx.fillStyle = g;
          ctx.fillRect(tx - w, this.room.y, w * 2, ty - this.room.y + 40);
          break;
        }
        case "epee": {
          // Two slashes across the monster.
          ctx.strokeStyle = `rgba(255, 255, 255, ${1 - k})`;
          ctx.shadowColor = "#fff";
          ctx.shadowBlur = 12;
          ctx.lineWidth = 6 * (1 - k);
          for (const s of [-1, 1]) {
            ctx.beginPath();
            ctx.arc(tx + s * 10, ty, 70, -Math.PI * 0.8 + s * 0.3 + k * 0.6, -Math.PI * 0.2 + s * 0.3 + k * 0.6);
            ctx.stroke();
          }
          ctx.shadowBlur = 0;
          break;
        }
        case "griffe": {
          // Three claw marks on the mirror.
          const m = this.mirror;
          const Z = e.zone ? ZONES[e.zone] : { x0: 0, x1: 1, y0: 0, y1: 1 };
          const x0 = m.x + Z.x0 * m.w;
          const y0 = m.y + Z.y0 * m.h;
          const w = (Z.x1 - Z.x0) * m.w;
          const h = (Z.y1 - Z.y0) * m.h;
          ctx.strokeStyle = e.hit ? `rgba(255, 40, 30, ${1 - k})` : `rgba(255, 255, 255, ${0.7 * (1 - k)})`;
          ctx.lineWidth = 7 * (1 - k * 0.5);
          ctx.lineCap = "round";
          const reach = Math.min(1, k * 3);
          for (let i = 0; i < 3; i++) {
            const ox = x0 + w * (0.25 + i * 0.22);
            ctx.beginPath();
            ctx.moveTo(ox, y0 + h * 0.15);
            ctx.lineTo(ox + w * 0.18 * reach, y0 + h * (0.15 + 0.7 * reach));
            ctx.stroke();
          }
          break;
        }
        case "griffes": {
          // Three red claw marks across the face.
          const [x, y] = e.at;
          const reach = Math.min(1, k * 4);
          ctx.strokeStyle = `rgba(220, 20, 20, ${0.9 * (1 - k)})`;
          ctx.lineWidth = Math.max(4, e.r * 0.06);
          ctx.lineCap = "round";
          for (let i = -1; i <= 1; i++) {
            ctx.beginPath();
            ctx.moveTo(x - e.r * 0.6 + i * e.r * 0.25, y - e.r * 0.6);
            ctx.lineTo(x - e.r * 0.6 + i * e.r * 0.25 + e.r * 1.1 * reach, y - e.r * 0.6 + e.r * 1.1 * reach);
            ctx.stroke();
          }
          break;
        }
        case "fissure": {
          ctx.strokeStyle = `rgba(255, 255, 255, ${0.75 * (1 - k * k)})`;
          ctx.lineWidth = 1.5;
          ctx.shadowColor = "rgba(0,0,0,0.8)";
          ctx.shadowBlur = 3;
          for (const pts of e.lines) {
            ctx.beginPath();
            pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
            ctx.stroke();
          }
          ctx.shadowBlur = 0;
          break;
        }
        case "toile": {
          // A spider's web stuck on the glass.
          const [x, y] = e.at;
          ctx.strokeStyle = `rgba(240, 240, 240, ${0.8 * (1 - k * k)})`;
          ctx.lineWidth = 1.5;
          for (let i = 0; i < 10; i++) {
            const a = (i / 10) * Math.PI * 2;
            ctx.beginPath();
            ctx.moveTo(x, y);
            ctx.lineTo(x + Math.cos(a) * e.r, y + Math.sin(a) * e.r);
            ctx.stroke();
          }
          for (let ring = 1; ring <= 5; ring++) {
            ctx.beginPath();
            for (let i = 0; i <= 10; i++) {
              const a = (i / 10) * Math.PI * 2;
              const rr = (e.r * ring) / 5.5;
              ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
            }
            ctx.stroke();
          }
          break;
        }
        case "anneau": {
          const [x, y] = e.at;
          ctx.strokeStyle = e.color;
          ctx.globalAlpha = 1 - k;
          ctx.lineWidth = 4 * (1 - k) + 1;
          ctx.beginPath();
          ctx.arc(x, y, 12 + 60 * ease(k), 0, Math.PI * 2);
          ctx.stroke();
          ctx.globalAlpha = 1;
          break;
        }
        case "bulle": {
          // A shield bubble over the mirror.
          const m = this.mirror;
          ctx.strokeStyle = `rgba(122, 190, 255, ${0.9 * (1 - k)})`;
          ctx.lineWidth = 4;
          const R = Math.max(m.w, m.h) * (0.25 + 0.4 * ease(k));
          ctx.beginPath();
          for (let i = 0; i < 6; i++) {
            const a = (i * Math.PI) / 3 + Math.PI / 6;
            ctx.lineTo(m.x + m.w / 2 + Math.cos(a) * R, m.y + m.h / 2 + Math.sin(a) * R);
          }
          ctx.closePath();
          ctx.stroke();
          break;
        }
      }
    }
    this.effects = this.effects.filter((e) => e.t < e.life);
    ctx.restore();

    // Particles.
    ctx.save();
    for (const p of this.particles) {
      p.t += dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      if (p.drag) {
        p.vx *= 1 - p.drag * dt;
        p.vy *= 1 - p.drag * dt;
      }
      if (p.gravity) p.vy += p.gravity * dt;
      const a = clamp(1 - p.t / p.life, 0, 1);
      ctx.globalAlpha = a;
      if (p.glow) ctx.globalCompositeOperation = "lighter";
      ctx.fillStyle = p.color;
      if (p.ring) {
        ctx.strokeStyle = p.color;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.stroke();
      } else ctx.fillRect(p.x - p.size / 2, p.y - p.size / 2, p.size, p.size);
      ctx.globalCompositeOperation = "source-over";
    }
    ctx.globalAlpha = 1;
    this.particles = this.particles.filter((p) => p.t < p.life);
    if (this.particles.length > 400) this.particles.splice(0, this.particles.length - 400);
    ctx.restore();

    // Floating texts.
    ctx.save();
    ctx.textAlign = "center";
    for (const t of this.texts) {
      t.t += dt;
      const k = t.t / t.life;
      const pop = k < 0.15 ? 0.6 + (k / 0.15) * 0.5 : 1.1 - Math.min(0.1, (k - 0.15) * 0.3);
      ctx.globalAlpha = clamp(1.6 - k * 1.6, 0, 1);
      ctx.font = `${t.weight} ${t.size * pop}px ${t.font === "emoji" ? EMOJI : t.font}`;
      ctx.lineWidth = 4;
      ctx.strokeStyle = "rgba(0,0,0,0.85)";
      const y = t.y + t.vy * t.t;
      if (t.font !== "emoji") ctx.strokeText(t.text, t.x, y);
      ctx.fillStyle = t.color;
      ctx.fillText(t.text, t.x, y);
    }
    ctx.globalAlpha = 1;
    this.texts = this.texts.filter((t) => t.t < t.life);
    ctx.restore();
  }

  // Red at the edges when the player is hurt, gold when healed.
  drawFlash(color, k) {
    if (k <= 0) return;
    const ctx = this.ctx;
    const g = ctx.createRadialGradient(this.W / 2, this.H / 2, Math.min(this.W, this.H) * 0.3, this.W / 2, this.H / 2, Math.max(this.W, this.H) * 0.7);
    g.addColorStop(0, "rgba(0,0,0,0)");
    g.addColorStop(1, rgba(color, 0.65 * k));
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, this.W, this.H);
  }

  // A treasure chest in the room, closed or open.
  drawChest(now, open) {
    const ctx = this.ctx;
    const { monster: [mx, my], size } = this.spots;
    const S = size * 0.75;
    const [px, py] = this.parallax(2.2);
    ctx.save();
    ctx.translate(mx + this.offset[0] + px, my + this.offset[1] + py);
    ctx.fillStyle = "rgba(0,0,0,0.45)";
    ctx.beginPath();
    ctx.ellipse(0, 0, S * 0.5, S * 0.08, 0, 0, Math.PI * 2);
    ctx.fill();
    if (open > 0) {
      // Light pouring out.
      ctx.globalCompositeOperation = "lighter";
      for (let i = 0; i < 7; i++) {
        const a = -Math.PI / 2 + (i - 3) * 0.22 + Math.sin(now + i) * 0.04;
        const g = ctx.createLinearGradient(0, -S * 0.5, Math.cos(a) * S * 1.6, -S * 0.5 + Math.sin(a) * S * 1.6);
        g.addColorStop(0, `rgba(255, 220, 120, ${0.5 * open})`);
        g.addColorStop(1, "rgba(255, 220, 120, 0)");
        ctx.fillStyle = g;
        poly(ctx, [[-S * 0.05, -S * 0.5], [S * 0.05, -S * 0.5], [Math.cos(a + 0.06) * S * 1.6, -S * 0.5 + Math.sin(a + 0.06) * S * 1.6], [Math.cos(a - 0.06) * S * 1.6, -S * 0.5 + Math.sin(a - 0.06) * S * 1.6]]);
        ctx.fill();
      }
      ctx.globalCompositeOperation = "source-over";
    }
    const w = S;
    const h = S * 0.55;
    const wood = ctx.createLinearGradient(0, -h, 0, 0);
    wood.addColorStop(0, "#8f5c2a");
    wood.addColorStop(1, "#4d2c10");
    ctx.fillStyle = wood;
    roundRect(ctx, -w / 2, -h, w, h, S * 0.04);
    ctx.fill();
    ctx.fillStyle = "#d9ab3c";
    ctx.fillRect(-w / 2, -h * 0.62, w, h * 0.08);
    ctx.fillRect(-w * 0.36, -h, w * 0.07, h);
    ctx.fillRect(w * 0.29, -h, w * 0.07, h);
    // The lid: closed, or thrown back.
    ctx.save();
    ctx.translate(0, -h);
    ctx.scale(1, open > 0 ? Math.max(-1, 1 - open * 2.2) : 1);
    ctx.fillStyle = "#7a4a1f";
    ctx.beginPath();
    ctx.moveTo(-w / 2, 0);
    ctx.lineTo(-w / 2, -h * 0.35);
    ctx.quadraticCurveTo(0, -h * 0.75, w / 2, -h * 0.35);
    ctx.lineTo(w / 2, 0);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "#d9ab3c";
    ctx.fillRect(-w * 0.36, -h * 0.55, w * 0.07, h * 0.55);
    ctx.fillRect(w * 0.29, -h * 0.55, w * 0.07, h * 0.55);
    ctx.restore();
    if (!open) {
      ctx.fillStyle = "#f2d16b";
      roundRect(ctx, -w * 0.07, -h * 0.72, w * 0.14, h * 0.22, 3);
      ctx.fill();
      ctx.fillStyle = "#3a2410";
      ctx.fillRect(-w * 0.015, -h * 0.66, w * 0.03, h * 0.09);
    }
    ctx.restore();
    this.monsterBox = { x: mx, y: my - h, top: my - h * 1.5, w, h };
  }

  // A big emoji standing in the room (an event's character). hop: 0..1 a jump of joy, shake: 0..1 a shudder.
  drawFigure(icon, now, { hop = 0, shake = 0 } = {}) {
    const ctx = this.ctx;
    const { monster: [mx, my], size } = this.spots;
    const S = size * 0.85;
    const sp = sprite(icon, 220);
    const bob = Math.sin(now * 1.8) * S * 0.015 - Math.sin(hop * Math.PI) * S * 0.25 + (shake ? (Math.random() - 0.5) * S * 0.06 * shake : 0);
    const [px, py] = this.parallax(2.2);
    ctx.save();
    ctx.translate(px, py);
    ctx.fillStyle = "rgba(0,0,0,0.45)";
    ctx.beginPath();
    ctx.ellipse(mx, my, S * 0.34, S * 0.06, 0, 0, Math.PI * 2);
    ctx.fill();
    const dw = (sp.img.width / sp.size) * S;
    const dh = (sp.img.height / sp.size) * S;
    ctx.drawImage(sp.img, mx - dw / 2, my - dh * 0.88 + bob, dw, dh);
    ctx.restore();
    this.monsterBox = { x: mx, y: my - dh * 0.4, top: my - dh * 0.8, w: dw, h: dh };
  }

  // A big message across the room (boss name, floor name).
  drawBanner(text, sub, k) {
    if (k <= 0) return;
    const ctx = this.ctx;
    const r = this.room;
    ctx.save();
    ctx.globalAlpha = clamp(k, 0, 1);
    const y = r.y + r.h * 0.42;
    const g = ctx.createLinearGradient(r.x, 0, r.x + r.w, 0);
    g.addColorStop(0, "rgba(0,0,0,0)");
    g.addColorStop(0.5, "rgba(0,0,0,0.7)");
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.fillRect(r.x, y - 40, r.w, sub ? 76 : 60);
    ctx.textAlign = "center";
    ctx.font = `900 ${Math.min(34, r.w / 11)}px "Cinzel Decorative", ${TITLE}`;
    ctx.fillStyle = "#f3d58a";
    ctx.shadowColor = "#000";
    ctx.shadowBlur = 10;
    ctx.fillText(text, r.x + r.w / 2, y);
    if (sub) {
      ctx.font = `600 15px ${TEXT}`;
      ctx.fillStyle = "#e9dcc0";
      ctx.fillText(sub, r.x + r.w / 2, y + 26);
    }
    ctx.restore();
  }
}
