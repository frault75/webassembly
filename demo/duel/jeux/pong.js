// Ping-pong tête: your paddle follows your head (the front camera and a face
// detector), the avatar's follows the ball. The court runs across both halves:
// from the avatar's goal line to yours. First to 5 points.

import { roundRect } from "../core/world.js";

const TARGET = 5;
// The avatar per level: paddle speed (court widths per second) and aiming error.
const LEVELS = [
  { speed: 0.55, error: 0.16 },
  { speed: 0.9, error: 0.08 },
  { speed: 1.35, error: 0.035 },
];
const PADDLE = 0.13; // half-width of a paddle, as a fraction of the court's width

export default {
  icon: "🏓",
  title: "Ping-pong tête",
  pitch: "Ta raquette suit ta tête. Renvoie la balle à l'avatar, qui joue de l'autre côté de l'écran.",
  howto: "Caméra avant. Pose le téléphone face à toi, tête bien visible : ta raquette (en bas) suit ta tête de gauche à droite. Le premier à 5 points gagne.",
  camera: "user",
  models: ["visage"],
  create: (env) => new Pong(env),
};

class Pong {
  constructor(env) {
    this.env = env;
    this.level = LEVELS[env.level];
    this.you = 0.5; // paddles, as fractions of the court's width
    this.ai = 0.5;
    this.aim = 0.5;
    this.face = null;
    this.lastRun = 0;
    this.serveIn = 1;
    this.towardYou = true;
    this.ball = null;
    this.playing = false;
    this.sparks = [];
    env.avatar.holding = null;
    // Arms down towards its paddle.
    env.avatar.arms = [
      [Math.PI * 0.62, -0.3],
      [Math.PI * 0.38, 0.3],
    ];
  }

  go() {
    this.playing = true;
  }

  stop() {
    this.env.prompt("");
  }

  // The court: across = the paddles' axis, along = from the avatar's goal (0) to yours (1).
  court() {
    const { ai, you } = this.env.halves();
    const portrait = you.y >= ai.y + ai.h - 1;
    const x0 = Math.min(ai.x, you.x);
    const y0 = Math.min(ai.y, you.y);
    const w = portrait ? ai.w : ai.w + you.w;
    const h = portrait ? ai.h + you.h : ai.h;
    return {
      portrait,
      across: portrait ? w : h,
      along: portrait ? h : w,
      point: (a, l) => (portrait ? [x0 + a, y0 + l] : [x0 + l, y0 + a]),
      // A screen point's position across the court, in pixels.
      acrossOf: (x, y) => (portrait ? x - x0 : y - y0),
    };
  }

  serve(c) {
    const angle = (Math.random() - 0.5) * 0.9;
    const speed = c.along * 0.5;
    const dir = this.towardYou ? 1 : -1;
    this.ball = { a: c.across / 2, l: c.along / 2, va: Math.sin(angle) * speed, vl: Math.cos(angle) * speed * dir, speed };
    this.aim = this.towardYou ? 0.5 : this.guess(c, this.ball);
  }

  // Where the avatar means to be when the ball reaches it: where it lands, give or take its error.
  guess(c, b) {
    return Math.min(1 - PADDLE, Math.max(PADDLE, this.land(c, b) / c.across + (Math.random() - 0.5) * 2 * this.level.error));
  }

  // Your head: the nose of the first face, else the middle of its box.
  look(now) {
    const { video, tasks, stamp } = this.env;
    if (!video.videoWidth || now - this.lastRun < 0.03) return;
    this.lastRun = now;
    const face = tasks.visage.detectForVideo(video, stamp()).detections[0];
    if (!face) {
      this.face = null;
      return;
    }
    const nose = face.keypoints?.[2];
    const b = face.boundingBox;
    this.face = nose ? [nose.x, nose.y] : [(b.originX + b.width / 2) / video.videoWidth, (b.originY + b.height / 2) / video.videoHeight];
  }

  frame(dt, now) {
    const { ctx, avatar } = this.env;
    const c = this.court();
    this.look(now);
    // Your paddle goes where your head is, smoothly.
    if (this.face) {
      const [x, y] = this.env.map().map(...this.face);
      const target = Math.min(1 - PADDLE, Math.max(PADDLE, c.acrossOf(x, y) / c.across));
      this.you += (target - this.you) * Math.min(1, dt * 14);
    }
    this.env.prompt(this.face ? "" : "Montre ta tête à la caméra 🙂");
    // The ball.
    const r = Math.max(8, c.across * 0.022);
    // Room above the avatar's line for the avatar itself.
    const lineAI = c.along * 0.16;
    const lineYou = c.along * 0.92;
    if (this.playing && !this.ball) {
      this.serveIn -= dt;
      if (this.serveIn <= 0) this.serve(c);
    }
    // The ball moves in small steps, so a fast ball cannot pass through a paddle.
    const steps = Math.ceil(dt / (1 / 120));
    for (let i = 0; i < steps && this.ball; i++) this.step(c, r, lineAI, lineYou, dt / steps);
    const b = this.ball;
    // The avatar's paddle: towards where the ball will land, at its own speed.
    const goal = b && b.vl < 0 ? this.aim : 0.5;
    const step = this.level.speed * dt;
    this.ai += Math.max(-step, Math.min(step, goal - this.ai));
    this.draw(c, r, lineAI, lineYou, dt);
  }

  step(c, r, lineAI, lineYou, dt) {
    const { avatar } = this.env;
    const b = this.ball;
    b.a += b.va * dt;
    b.l += b.vl * dt;
    if (b.a < r || b.a > c.across - r) {
      b.va = -b.va;
      b.a = Math.min(c.across - r, Math.max(r, b.a));
    }
    for (const [line, who, sign] of [[lineAI, "ai", -1], [lineYou, "you", 1]]) {
      const crossing = sign > 0 ? b.vl > 0 && b.l + r >= line && b.l + r - b.vl * dt < line + 1 : b.vl < 0 && b.l - r <= line && b.l - r - b.vl * dt > line - 1;
      if (!crossing) continue;
      const center = (who === "you" ? this.you : this.ai) * c.across;
      const offset = (b.a - center) / (PADDLE * c.across);
      if (Math.abs(offset) <= 1.15) {
        // A hit: the farther from the paddle's centre, the steeper the return.
        b.speed = Math.min(c.along * 1.25, b.speed * 1.07);
        const angle = offset * 0.95;
        b.va = Math.sin(angle) * b.speed;
        b.vl = -sign * Math.cos(angle) * b.speed;
        b.l = sign > 0 ? line - r : line + r;
        this.burst(c.point(b.a, b.l), who === "you" ? "#3fd18b" : "#ff7a59");
        if (who === "ai") avatar.mood = "happy";
        else this.aim = this.guess(c, b);
      }
    }
    if (b.l < -r * 2 || b.l > c.along + r * 2) {
      const winner = b.l < 0 ? "you" : "ai";
      this.ball = null;
      this.serveIn = 1.2;
      this.towardYou = winner === "you";
      avatar.mood = winner === "ai" ? "happy" : "sad";
      avatar.say(winner === "ai" ? "Point pour moi !" : "Bien joué…", 1.4);
      this.env.point(winner);
      if (this.env.score[winner] >= TARGET) {
        this.playing = false;
        this.env.finish();
      }
    }
  }

  // Where the ball will cross the avatar's line, bouncing off the side walls.
  land(c, b) {
    const t = (b.l - c.along * 0.16) / Math.abs(b.vl);
    const span = c.across;
    let a = (b.a + b.va * t) % (2 * span);
    if (a < 0) a += 2 * span;
    return a > span ? 2 * span - a : a;
  }

  burst([x, y], color) {
    for (let i = 0; i < 14; i++) {
      const a = Math.random() * Math.PI * 2;
      const s = 60 + Math.random() * 160;
      this.sparks.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: 0.5, color });
    }
  }

  draw(c, r, lineAI, lineYou, dt) {
    const { ctx, avatar, halves } = this.env;
    const { ai } = halves();
    // The avatar's side: a court, and the avatar behind its paddle.
    ctx.save();
    const g = ctx.createLinearGradient(ai.x, ai.y, ai.x, ai.y + ai.h);
    g.addColorStop(0, "#1b2a6b");
    g.addColorStop(1, "#2b3d8f");
    ctx.fillStyle = g;
    ctx.fillRect(ai.x, ai.y, ai.w, ai.h);
    ctx.strokeStyle = "rgba(255,255,255,0.25)";
    ctx.lineWidth = 3;
    ctx.setLineDash([12, 12]);
    ctx.beginPath();
    const [m1x, m1y] = c.point(0, c.along / 2);
    const [m2x, m2y] = c.point(c.across, c.along / 2);
    ctx.moveTo(m1x, m1y);
    ctx.lineTo(m2x, m2y);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
    const [ax, ay] = c.point(this.ai * c.across, lineAI);
    avatar.update(dt, ai);
    if (c.portrait) {
      avatar.x = ax;
      avatar.draw(ctx, ai, { height: 0.3, feet: ay + 6 });
    } else {
      avatar.x = ai.x + ai.w * 0.12;
      avatar.draw(ctx, ai, { height: 0.38, feet: ay + ai.h * 0.17 });
    }
    // Paddles.
    for (const [pos, line, color] of [[this.ai, lineAI, "#ff7a59"], [this.you, lineYou, "#3fd18b"]]) {
      const [px, py] = c.point(pos * c.across, line);
      const len = PADDLE * 2 * c.across;
      const thick = Math.max(10, c.across * 0.028);
      ctx.fillStyle = color;
      ctx.shadowColor = color;
      ctx.shadowBlur = 16;
      if (c.portrait) roundRect(ctx, px - len / 2, py - thick / 2, len, thick, thick / 2);
      else roundRect(ctx, px - thick / 2, py - len / 2, thick, len, thick / 2);
      ctx.fill();
      ctx.shadowBlur = 0;
    }
    // Your head, as the camera sees it.
    if (this.face) {
      const [x, y] = this.env.map().map(...this.face);
      ctx.strokeStyle = "rgba(63,209,139,0.8)";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(x, y, 12, 0, Math.PI * 2);
      ctx.stroke();
    }
    // The ball and the sparks.
    if (this.ball) {
      const [bx, by] = c.point(this.ball.a, this.ball.l);
      ctx.fillStyle = "#fff";
      ctx.shadowColor = "#fff";
      ctx.shadowBlur = 20;
      ctx.beginPath();
      ctx.arc(bx, by, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowBlur = 0;
    }
    this.sparks = this.sparks.filter((s) => (s.life -= dt) > 0);
    for (const s of this.sparks) {
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      ctx.globalAlpha = s.life * 2;
      ctx.fillStyle = s.color;
      ctx.fillRect(s.x - 2, s.y - 2, 4, 4);
    }
    ctx.globalAlpha = 1;
  }
}
