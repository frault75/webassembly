// Attrape les étoiles: stars fall on both sides; touch yours with the tip of
// your index finger (front camera, hand landmarks) while the avatar catches
// its own. Gold stars count 3. Most stars after 40 seconds wins.

import { drawRoom, surfaces } from "../core/world.js";

const DURATION = 40;
// The avatar per level: walking speed (widths per second) and how often it catches a star it reaches.
const LEVELS = [
  { speed: 0.35, skill: 0.5 },
  { speed: 0.5, skill: 0.72 },
  { speed: 0.7, skill: 0.9 },
];
const TIPS = [4, 8]; // thumb and index fingertips

export default {
  icon: "⭐",
  title: "Attrape les étoiles",
  pitch: "Des étoiles tombent : attrape-les du bout du doigt. L'avatar attrape les siennes. Le plus d'étoiles en 40 secondes gagne.",
  howto: "Caméra avant. Pose le téléphone, recule un peu et lève les mains : touche les étoiles qui tombent avec le bout de l'index (deux mains, c'est permis). Les étoiles dorées valent 3. 40 secondes.",
  camera: "user",
  models: ["mains"],
  create: (env) => new Stars(env),
};

class Stars {
  constructor(env) {
    this.env = env;
    this.level = LEVELS[env.level];
    this.left = DURATION;
    this.playing = false;
    this.hands = [];
    this.lastRun = 0;
    this.stars = { you: [], ai: [] };
    this.spawn = { you: 0.4, ai: 0.4 };
    this.sparks = [];
    this.reach = null; // the star the avatar goes for
    env.avatar.holding = null;
  }

  go() {
    this.playing = true;
    this.ends = performance.now() / 1000 + DURATION;
  }

  stop() {
    this.env.prompt("");
  }

  look(now) {
    const { video, tasks, stamp } = this.env;
    if (!video.videoWidth || now - this.lastRun < 0.03) return;
    this.lastRun = now;
    this.hands = tasks.mains.detectForVideo(video, stamp()).landmarks ?? [];
  }

  // A new star at the top of a side: x in 0.08..0.92 of its width, falling at its own speed.
  drop(side, r) {
    const gold = Math.random() < 0.12;
    this.stars[side].push({ x: r.x + r.w * (0.08 + Math.random() * 0.84), y: r.y - 20, v: r.h * (0.28 + Math.random() * 0.2), gold, spin: Math.random() * 6, tried: false });
  }

  catchStar(side, star) {
    star.caught = true;
    this.env.point(side, null, { quiet: true, points: star.gold ? 3 : 1 });
    for (let i = 0; i < 16; i++) {
      const a = Math.random() * Math.PI * 2;
      const s = 50 + Math.random() * 180;
      this.sparks.push({ x: star.x, y: star.y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: 0.6, color: star.gold ? "#ffd23f" : side === "you" ? "#3fd18b" : "#ff7a59" });
    }
  }

  frame(dt, now) {
    const { ctx, avatar, halves } = this.env;
    const { ai, you } = halves();
    this.look(now);
    if (this.playing) {
      // The clock is the real one, however fast the device draws.
      this.left = this.ends - now;
      for (const side of ["you", "ai"]) {
        this.spawn[side] -= dt;
        if (this.spawn[side] <= 0) {
          this.drop(side, side === "you" ? you : ai);
          this.spawn[side] = 0.55 + Math.random() * 0.5;
        }
      }
      if (this.left <= 0) {
        this.playing = false;
        this.left = 0;
        const { you: a, ai: b } = this.env.score;
        avatar.mood = b > a ? "happy" : "sad";
        avatar.say(b > a ? "J'en ai plus que toi !" : "Tu es trop fort !", 2);
        this.env.finish();
      }
    }
    // Stars fall; yours are caught by a fingertip close enough.
    const { map } = this.env.map();
    const tips = this.hands.flatMap((hand) => TIPS.map((i) => map(hand[i].x, hand[i].y)));
    const radius = Math.max(26, Math.min(you.w, you.h) * 0.07);
    for (const side of ["you", "ai"]) {
      const r = side === "you" ? you : ai;
      for (const s of this.stars[side]) {
        s.y += s.v * dt;
        s.spin += dt * 2;
        if (side === "you" && this.playing && !s.caught && tips.some(([x, y]) => Math.hypot(x - s.x, y - s.y) < radius)) this.catchStar("you", s);
      }
      this.stars[side] = this.stars[side].filter((s) => !s.caught && s.y < r.y + r.h + 30);
    }
    this.thinkAI(dt, ai);
    // Draw: the avatar's room and stars, then yours over the camera.
    drawRoom(ctx, ai, now);
    avatar.draw(ctx, ai, { height: 0.5 });
    for (const side of ["ai", "you"]) {
      const r = side === "you" ? you : ai;
      ctx.save();
      ctx.beginPath();
      ctx.rect(r.x, r.y, r.w, r.h);
      ctx.clip();
      for (const s of this.stars[side]) star(ctx, s.x, s.y, radius * (s.gold ? 0.75 : 0.6), s.spin, s.gold ? "#ffd23f" : "#fff6c8");
      ctx.restore();
    }
    // Your fingertips.
    ctx.fillStyle = "rgba(63,209,139,0.9)";
    for (const [x, y] of tips) {
      ctx.beginPath();
      ctx.arc(x, y, 9, 0, Math.PI * 2);
      ctx.fill();
    }
    this.sparks = this.sparks.filter((s) => (s.life -= dt) > 0);
    for (const s of this.sparks) {
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      ctx.globalAlpha = Math.min(1, s.life * 2);
      ctx.fillStyle = s.color;
      ctx.fillRect(s.x - 2, s.y - 2, 4, 4);
    }
    ctx.globalAlpha = 1;
    this.env.prompt(this.playing ? `⏱ ${Math.ceil(this.left)} s${this.hands.length ? "" : " · lève les mains devant la caméra"}` : "");
  }

  // The avatar goes for the lowest star it can still reach, raises an arm when
  // the star is in reach, and catches it, or not, according to its skill.
  thinkAI(dt, r) {
    const avatar = this.env.avatar;
    if (!this.placed) {
      avatar.x = r.x + r.w / 2;
      this.placed = true;
    }
    const H = r.h * 0.5;
    const feet = surfaces(r).floor + r.h * 0.04;
    const handY = feet - H * 1.05; // as high as its raised hand
    const speed = this.level.speed * r.w;
    if (!this.reach || this.reach.caught || this.reach.y > feet) {
      this.reach = this.stars.ai
        .filter((s) => !s.tried && s.y < handY)
        .map((s) => ({ s, t: (handY - s.y) / s.v, walk: Math.abs(s.x - avatar.x) / speed }))
        .filter((c) => c.walk < c.t + 0.1)
        .sort((a, b) => a.t - b.t)[0]?.s;
    }
    if (this.reach) {
      avatar.walkTo(Math.min(r.x + r.w * 0.94, Math.max(r.x + r.w * 0.06, this.reach.x)));
      avatar.speed = this.level.speed;
      const side = this.reach.x >= avatar.x ? 1 : 0;
      const up = Math.max(0, Math.min(1, 1 - (handY - this.reach.y) / (r.h * 0.4)));
      const arms = [[Math.PI * 0.58, 0.05], [Math.PI * 0.42, -0.05]];
      arms[side] = side ? [Math.PI * 0.42 - up * Math.PI * 0.85, -0.05] : [Math.PI * 0.58 + up * Math.PI * 0.85, 0.05];
      avatar.arms = arms;
      if (this.reach.y >= handY - 6 && !this.reach.tried) {
        this.reach.tried = true;
        if (Math.abs(this.reach.x - avatar.x) < r.w * 0.08 && Math.random() < this.level.skill) {
          this.catchStar("ai", this.reach);
          avatar.mood = "happy";
        } else avatar.mood = "surprised";
        this.reach = null;
      }
    } else avatar.arms = null;
    avatar.update(dt, r);
  }
}

function star(ctx, x, y, r, spin, color) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(spin);
  ctx.fillStyle = color;
  ctx.shadowColor = color;
  ctx.shadowBlur = 18;
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const a = (i * Math.PI) / 5 - Math.PI / 2;
    const d = i % 2 ? r * 0.45 : r;
    ctx.lineTo(Math.cos(a) * d, Math.sin(a) * d);
  }
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}
