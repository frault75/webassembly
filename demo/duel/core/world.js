// The AI's side of the screen: a room, and the avatar who plays against you.
// Everything is drawn on a canvas, in the rectangle r = { x, y, w, h } given
// by the game, so it fits a half screen in portrait or in landscape.

const TAU = Math.PI * 2;

// ---------- the room ----------

// Where things stand, in the room's own units: the floor, a low table and two shelves.
export function surfaces(r) {
  const floor = r.y + r.h * 0.88;
  return {
    floor,
    table: floor - r.h * 0.15,
    shelf1: r.y + r.h * 0.44,
    shelf2: r.y + r.h * 0.27,
  };
}

// Slots for objects: x as a fraction of the width, and the surface they sit on.
export const SLOTS = [
  { x: 0.1, on: "floor" },
  { x: 0.27, on: "table" },
  { x: 0.39, on: "table" },
  { x: 0.6, on: "shelf2" },
  { x: 0.74, on: "shelf2" },
  { x: 0.88, on: "shelf2" },
  { x: 0.64, on: "shelf1" },
  { x: 0.8, on: "shelf1" },
  { x: 0.52, on: "floor" },
  { x: 0.93, on: "floor" },
];

export function slotPosition(r, slot) {
  const s = surfaces(r);
  return { x: r.x + slot.x * r.w, y: s[slot.on] };
}

export function drawRoom(ctx, r, t = 0) {
  const s = surfaces(r);
  ctx.save();
  ctx.beginPath();
  ctx.rect(r.x, r.y, r.w, r.h);
  ctx.clip();
  // Wall and floor.
  const wall = ctx.createLinearGradient(0, r.y, 0, s.floor);
  wall.addColorStop(0, "#2b3366");
  wall.addColorStop(1, "#3c4682");
  ctx.fillStyle = wall;
  ctx.fillRect(r.x, r.y, r.w, s.floor - r.y);
  ctx.fillStyle = "#6b4a33";
  ctx.fillRect(r.x, s.floor, r.w, r.y + r.h - s.floor);
  ctx.strokeStyle = "rgba(0,0,0,0.18)";
  ctx.lineWidth = 1;
  for (let i = 1; i < 8; i++) {
    const x = r.x + (i * r.w) / 8 + ((i % 2) * r.w) / 16;
    ctx.beginPath();
    ctx.moveTo(x, s.floor);
    ctx.lineTo(x - r.w * 0.04, r.y + r.h);
    ctx.stroke();
  }
  ctx.fillStyle = "#1f2550";
  ctx.fillRect(r.x, s.floor - r.h * 0.015, r.w, r.h * 0.015);
  // A window with a slow sky.
  const wx = r.x + r.w * 0.06;
  const wy = r.y + r.h * 0.12;
  const ww = r.w * 0.3;
  const wh = r.h * 0.34;
  const sky = ctx.createLinearGradient(0, wy, 0, wy + wh);
  sky.addColorStop(0, "#1b2b6b");
  sky.addColorStop(1, "#7a5ca8");
  ctx.fillStyle = sky;
  ctx.fillRect(wx, wy, ww, wh);
  ctx.fillStyle = "#fff6c8";
  ctx.beginPath();
  ctx.arc(wx + ww * (0.3 + 0.05 * Math.sin(t / 9)), wy + wh * 0.35, Math.min(ww, wh) * 0.12, 0, TAU);
  ctx.fill();
  ctx.fillStyle = "rgba(255,255,255,0.8)";
  for (let i = 0; i < 6; i++) {
    const sx = wx + ((i * 0.37 + 0.1) % 1) * ww;
    const sy = wy + ((i * 0.61 + 0.2) % 1) * wh * 0.8;
    ctx.globalAlpha = 0.4 + 0.4 * Math.sin(t * 2 + i);
    ctx.fillRect(sx, sy, 2, 2);
  }
  ctx.globalAlpha = 1;
  ctx.strokeStyle = "#d8c7a6";
  ctx.lineWidth = Math.max(3, r.w * 0.008);
  ctx.strokeRect(wx, wy, ww, wh);
  ctx.beginPath();
  ctx.moveTo(wx + ww / 2, wy);
  ctx.lineTo(wx + ww / 2, wy + wh);
  ctx.moveTo(wx, wy + wh / 2);
  ctx.lineTo(wx + ww, wy + wh / 2);
  ctx.stroke();
  // Shelves.
  ctx.fillStyle = "#8a6446";
  for (const y of [s.shelf1, s.shelf2]) ctx.fillRect(r.x + r.w * 0.52, y, r.w * 0.44, r.h * 0.018);
  // A low table.
  ctx.fillStyle = "#7a553a";
  ctx.fillRect(r.x + r.w * 0.2, s.table, r.w * 0.26, r.h * 0.022);
  ctx.fillRect(r.x + r.w * 0.22, s.table, r.w * 0.015, s.floor - s.table);
  ctx.fillRect(r.x + r.w * 0.425, s.table, r.w * 0.015, s.floor - s.table);
  ctx.restore();
}

// An object of the room: an emoji standing on its surface, with an optional mark.
export function drawItem(ctx, r, item) {
  const size = Math.min(r.w, r.h) * 0.11;
  const { x, y } = slotPosition(r, item.slot);
  ctx.save();
  ctx.font = `${size}px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "bottom";
  if (item.dim) ctx.globalAlpha = 0.45;
  ctx.fillText(item.emoji, x, y + size * 0.08);
  ctx.globalAlpha = 1;
  if (item.mark) {
    ctx.font = `bold ${size * 0.55}px system-ui, sans-serif`;
    ctx.fillStyle = item.mark === "✓" ? "#3fd18b" : "#ff6b6b";
    ctx.fillText(item.mark, x + size * 0.45, y - size * 0.7);
  }
  ctx.restore();
  return { x, y: y - size * 0.45, size };
}

// ---------- the avatar ----------

export class Avatar {
  constructor() {
    this.x = 0;
    this.goal = null; // x to walk to
    this.dir = 1; // 1: facing right, -1: facing left
    this.speed = 0.35; // fraction of the width per second
    this.phase = 0; // walking cycle
    this.holding = "tablet"; // "tablet", "paddle" or null
    this.arms = null; // [[shoulder, elbow] left, [shoulder, elbow] right] in radians, or null for the default
    this.mood = "calm"; // "calm", "happy", "sad", "surprised"
    this.speech = "";
    this.speechUntil = 0;
    this.blinkAt = 2;
    this.beam = null; // { x, y, progress } while scanning
    this.tilt = 0; // leaning sideways, in radians, around the feet
    this.time = 0;
  }

  say(text, seconds = 2.5) {
    this.speech = text;
    this.speechUntil = this.time + seconds;
  }

  walkTo(x) {
    this.goal = x;
  }

  get walking() {
    return this.goal !== null;
  }

  update(dt, r) {
    this.time += dt;
    if (this.goal !== null) {
      const step = this.speed * r.w * dt;
      const d = this.goal - this.x;
      this.dir = Math.sign(d) || this.dir;
      if (Math.abs(d) <= step) {
        this.x = this.goal;
        this.goal = null;
      } else {
        this.x += Math.sign(d) * step;
        this.phase += dt * 9;
      }
    }
    if (this.time > this.blinkAt + 0.15) this.blinkAt = this.time + 2 + Math.random() * 3;
  }

  // Draws the avatar standing at this.x on the floor of r; height as a fraction of r.h.
  draw(ctx, r, { height = 0.55, feet = surfaces(r).floor + r.h * 0.04 } = {}) {
    const H = r.h * height;
    const x = this.x;
    const walk = this.goal !== null ? Math.sin(this.phase) : 0;
    const bob = this.goal !== null ? Math.abs(Math.cos(this.phase)) * H * 0.015 : Math.sin(this.time * 2) * H * 0.004;
    const hip = feet - H * 0.42 - bob;
    const shoulder = feet - H * 0.76 - bob;
    const headY = feet - H * 0.89 - bob;
    const lw = Math.max(3, H * 0.055);
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    // Shadow.
    ctx.fillStyle = "rgba(0,0,0,0.25)";
    ctx.beginPath();
    ctx.ellipse(x, feet, H * 0.17, H * 0.03, 0, 0, TAU);
    ctx.fill();
    if (this.tilt) {
      ctx.translate(x, feet);
      ctx.rotate(this.tilt);
      ctx.translate(-x, -feet);
    }
    // Legs.
    ctx.strokeStyle = "#2b2f4a";
    ctx.lineWidth = lw * 1.3;
    for (const side of [-1, 1]) {
      const a = walk * 0.45 * side;
      ctx.beginPath();
      ctx.moveTo(x + side * H * 0.05, hip);
      ctx.lineTo(x + side * H * 0.05 + Math.sin(a) * H * 0.4, hip + Math.cos(a) * H * 0.4);
      ctx.stroke();
      ctx.fillStyle = "#e9eefc";
      ctx.beginPath();
      ctx.ellipse(x + side * H * 0.05 + Math.sin(a) * H * 0.4 + this.dir * H * 0.03, hip + Math.cos(a) * H * 0.4, H * 0.055, H * 0.03, 0, 0, TAU);
      ctx.fill();
    }
    // Body.
    ctx.fillStyle = "#7c5cff";
    roundRect(ctx, x - H * 0.15, shoulder - H * 0.03, H * 0.3, hip - shoulder + H * 0.08, H * 0.08);
    ctx.fill();
    ctx.fillStyle = "rgba(255,255,255,0.18)";
    ctx.beginPath();
    ctx.arc(x, shoulder + H * 0.1, H * 0.05, 0, TAU);
    ctx.fill();
    // Arms: given angles, or holding the tablet / paddle in front.
    const arms = this.arms ?? [
      [Math.PI * 0.62, -0.9],
      [Math.PI * 0.38, 0.9],
    ];
    const hands = [];
    ctx.strokeStyle = "#f2c6a0";
    ctx.lineWidth = lw;
    for (const [i, side] of [-1, 1].entries()) {
      const [a1, a2] = arms[i];
      const sx = x + side * H * 0.14;
      const ex = sx + Math.cos(a1) * H * 0.19;
      const ey = shoulder + Math.sin(a1) * H * 0.19;
      const hx = ex + Math.cos(a1 + a2) * H * 0.17;
      const hy = ey + Math.sin(a1 + a2) * H * 0.17;
      ctx.beginPath();
      ctx.moveTo(sx, shoulder + H * 0.02);
      ctx.lineTo(ex, ey);
      ctx.lineTo(hx, hy);
      ctx.stroke();
      hands.push([hx, hy]);
    }
    // What it holds, between its hands.
    const hx = (hands[0][0] + hands[1][0]) / 2;
    const hy = (hands[0][1] + hands[1][1]) / 2;
    if (this.holding === "tablet") {
      ctx.fillStyle = "#1a1d2e";
      roundRect(ctx, hx - H * 0.13, hy - H * 0.11, H * 0.26, H * 0.17, H * 0.025);
      ctx.fill();
      ctx.fillStyle = this.beam ? "#6ff3ff" : "#3a7bd5";
      roundRect(ctx, hx - H * 0.11, hy - H * 0.09, H * 0.22, H * 0.13, H * 0.015);
      ctx.fill();
      if (this.beam) {
        // The scan: a cone of light from the tablet to the object.
        const { x: tx, y: ty, progress } = this.beam;
        const g = ctx.createLinearGradient(hx, hy, tx, ty);
        g.addColorStop(0, "rgba(111,243,255,0.55)");
        g.addColorStop(1, "rgba(111,243,255,0.05)");
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.moveTo(hx, hy - H * 0.05);
        ctx.lineTo(tx - H * 0.09, ty - H * 0.09);
        ctx.lineTo(tx + H * 0.09, ty + H * 0.09);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = "#6ff3ff";
        ctx.lineWidth = Math.max(2, H * 0.015);
        ctx.beginPath();
        ctx.arc(tx, ty, H * 0.1, -Math.PI / 2, -Math.PI / 2 + TAU * progress);
        ctx.stroke();
      }
    } else if (this.holding === "paddle") {
      ctx.fillStyle = "#ff7a59";
      roundRect(ctx, hx - H * 0.2, hy - H * 0.04, H * 0.4, H * 0.07, H * 0.03);
      ctx.fill();
    }
    // Head.
    ctx.fillStyle = "#f2c6a0";
    ctx.beginPath();
    ctx.arc(x, headY, H * 0.13, 0, TAU);
    ctx.fill();
    ctx.fillStyle = "#3a2618";
    ctx.beginPath();
    ctx.arc(x, headY - H * 0.02, H * 0.135, Math.PI * 1.02, Math.PI * 1.98);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(x - this.dir * H * 0.06, headY - H * 0.1, H * 0.08, H * 0.04, -0.3 * this.dir, 0, TAU);
    ctx.fill();
    // Face: eyes looking where it goes, blinking now and then.
    const look = this.dir * H * 0.025;
    const blink = this.time > this.blinkAt && this.time < this.blinkAt + 0.15;
    ctx.fillStyle = "#1a1d2e";
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.ellipse(x + side * H * 0.045 + look, headY + H * 0.005, H * 0.016, blink ? H * 0.003 : H * 0.024, 0, 0, TAU);
      ctx.fill();
    }
    ctx.strokeStyle = "#7a3b2e";
    ctx.lineWidth = Math.max(2, H * 0.014);
    ctx.beginPath();
    const my = headY + H * 0.06;
    if (this.mood === "happy") ctx.arc(x + look, my - H * 0.015, H * 0.04, 0.15 * Math.PI, 0.85 * Math.PI);
    else if (this.mood === "sad") ctx.arc(x + look, my + H * 0.02, H * 0.035, 1.2 * Math.PI, 1.8 * Math.PI);
    else if (this.mood === "surprised") ctx.ellipse(x + look, my, H * 0.015, H * 0.022, 0, 0, TAU);
    else {
      ctx.moveTo(x + look - H * 0.03, my);
      ctx.quadraticCurveTo(x + look, my + H * 0.015, x + look + H * 0.03, my);
    }
    ctx.stroke();
    // Speech bubble.
    if (this.speech && this.time < this.speechUntil) {
      const size = Math.max(12, Math.min(r.w * 0.045, H * 0.09));
      ctx.font = `600 ${size}px system-ui, -apple-system, sans-serif`;
      const w = ctx.measureText(this.speech).width + size * 1.2;
      const bx = Math.max(r.x + 6, Math.min(r.x + r.w - w - 6, x - w / 2));
      const by = Math.max(r.y + 6, headY - H * 0.2 - size * 1.8);
      ctx.fillStyle = "rgba(255,255,255,0.95)";
      roundRect(ctx, bx, by, w, size * 1.8, size * 0.6);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(Math.min(Math.max(x, bx + 14), bx + w - 14) - 6, by + size * 1.8);
      ctx.lineTo(Math.min(Math.max(x, bx + 14), bx + w - 14) + 6, by + size * 1.8);
      ctx.lineTo(x, by + size * 2.4);
      ctx.fill();
      ctx.fillStyle = "#1a1d2e";
      ctx.textBaseline = "middle";
      ctx.fillText(this.speech, bx + size * 0.6, by + size * 0.92);
    }
    ctx.restore();
    return { head: [x, headY], hands, size: H };
  }
}

export function roundRect(ctx, x, y, w, h, radius) {
  const r = Math.min(radius, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
