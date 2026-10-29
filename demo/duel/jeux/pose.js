// Imite la pose: the avatar calls a pose and starts doing it; copy it with
// your body (front camera, body landmarks) before it has finished. 7 rounds.

import { drawRoom } from "../core/world.js";
import { POSES, NEUTRAL, holds, BONES } from "./poses.js";

const ROUNDS = 7;
// The avatar per level: seconds it takes to do the pose (its reaction included).
const LEVELS = [{ time: 4 }, { time: 2.8 }, { time: 1.9 }];
const HOLD = 0.35; // seconds a pose must be held to count

const shuffle = (a) => {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};
const ease = (t) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);

export default {
  icon: "🕺",
  title: "Imite la pose",
  pitch: "L'avatar annonce une pose et commence à la faire. Copie-la avec ton corps avant lui.",
  howto: "Caméra avant. Pose le téléphone et recule d'un ou deux mètres : il faut voir ta tête, tes épaules et tes bras. L'avatar fait une pose ; fais-la avant qu'il ait fini. 7 manches.",
  camera: "user",
  models: ["corps"],
  create: (env) => new Mimic(env),
};

class Mimic {
  constructor(env) {
    this.env = env;
    this.level = LEVELS[env.level];
    this.order = [];
    this.round = 0;
    this.state = "ready"; // "ready", "pose", "between", "over"
    this.landmarks = null;
    this.held = 0;
    this.lastRun = 0;
    env.avatar.holding = null;
    env.avatar.arms = NEUTRAL;
  }

  go() {
    this.next();
  }

  stop() {
    this.env.prompt("");
  }

  next() {
    this.round += 1;
    if (!this.order.length) this.order = shuffle([...POSES]);
    this.pose = this.order.pop();
    this.state = "pose";
    this.started = performance.now() / 1000;
    this.held = 0;
    this.side = Math.random() < 0.5 ? -1 : 1;
    const avatar = this.env.avatar;
    avatar.mood = "calm";
    avatar.arms = NEUTRAL;
    avatar.tilt = 0;
    avatar.say(`${this.pose.name} !`, 1.6);
    this.env.prompt(`Imite : <b>${this.pose.name}</b>`);
  }

  look(now) {
    const { video, tasks, stamp } = this.env;
    if (!video.videoWidth || now - this.lastRun < 0.04) return;
    this.lastRun = now;
    this.landmarks = tasks.corps.detectForVideo(video, stamp()).landmarks[0] ?? null;
  }

  win(who) {
    if (this.state !== "pose") return;
    this.state = "between";
    const avatar = this.env.avatar;
    avatar.mood = who === "ai" ? "happy" : "sad";
    avatar.say(who === "ai" ? "Trop lent !" : "Bravo, plus rapide que moi !", 1.6);
    this.env.point(who, who === "you" ? "Bien copié !" : "L'IA a été plus rapide");
    setTimeout(() => {
      if (this.round >= ROUNDS) {
        this.state = "over";
        this.env.prompt("");
        this.env.finish();
      } else this.next();
    }, 1800);
  }

  frame(dt, now) {
    const { ctx, avatar, halves } = this.env;
    const { ai, you } = halves();
    this.look(now);
    if (this.state === "pose") {
      // The avatar moves into the pose; done, it scores, unless you did it first.
      // The avatar's clock is the real one, however fast the device draws.
      const t = (now - this.started) / this.level.time;
      const k = ease(Math.min(1, Math.max(0, (t - 0.25) / 0.75)));
      avatar.arms = NEUTRAL.map((n, i) => n.map((v, j) => v + (this.pose.arms[i][j] - v) * k));
      avatar.tilt = (this.pose.tilt ?? 0) * this.side * k;
      const matching = holds(this.pose, this.landmarks);
      this.held = matching ? this.held + dt : 0;
      if (this.held >= HOLD) this.win("you");
      else if (t >= 1) this.win("ai");
    }
    avatar.update(dt, ai);
    drawRoom(ctx, ai, now);
    avatar.x = ai.x + ai.w / 2;
    avatar.draw(ctx, ai, { height: 0.66 });
    // Your skeleton over the camera, green when the pose is right.
    if (this.landmarks) {
      const { map } = this.env.map();
      const good = this.state === "pose" && this.held > 0;
      ctx.save();
      ctx.strokeStyle = good ? "#3fd18b" : "rgba(255,255,255,0.85)";
      ctx.lineWidth = 6;
      ctx.lineCap = "round";
      for (const [a, b] of BONES) {
        const p = this.landmarks[a];
        const q = this.landmarks[b];
        if ((p.visibility ?? 1) < 0.3 || (q.visibility ?? 1) < 0.3) continue;
        ctx.beginPath();
        ctx.moveTo(...map(p.x, p.y));
        ctx.lineTo(...map(q.x, q.y));
        ctx.stroke();
      }
      ctx.fillStyle = good ? "#3fd18b" : "#fff";
      for (const i of [0, 15, 16]) {
        const [x, y] = map(this.landmarks[i].x, this.landmarks[i].y);
        ctx.beginPath();
        ctx.arc(x, y, i === 0 ? 10 : 8, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
      if (this.state === "pose" && this.held > 0) {
        ctx.strokeStyle = "#3fd18b";
        ctx.lineWidth = 8;
        ctx.beginPath();
        ctx.arc(you.x + you.w / 2, you.y + 40, 22, -Math.PI / 2, -Math.PI / 2 + (Math.PI * 2 * this.held) / HOLD);
        ctx.stroke();
      }
    }
    if (this.state === "pose") this.env.prompt(`Imite : <b>${this.pose.name}</b>${this.landmarks ? "" : "<br><small>Recule : la caméra doit voir ta tête et tes bras</small>"}`);
    ctx.save();
    ctx.font = "600 13px system-ui, sans-serif";
    ctx.fillStyle = "rgba(255,255,255,0.75)";
    ctx.textAlign = "right";
    ctx.fillText(`Manche ${Math.max(1, this.round)} / ${ROUNDS}`, ai.x + ai.w - 60, ai.y + 26);
    ctx.restore();
  }
}
