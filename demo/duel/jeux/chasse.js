// Chasse aux objets: an object is asked; you look for it at home and show it
// to the back camera, while the avatar walks through its room scanning its
// objects one by one with its tablet. First to find it wins the round.

import { drawRoom, drawItem, SLOTS, slotPosition, roundRect } from "../core/world.js";
import { OBJECTS, FRENCH, sees } from "./objets.js";

const ROUNDS = 5;
// The avatar per level: walking speed (widths per second), scan time, pause between objects,
// and how often it goes straight to the right object.
const LEVELS = [
  { speed: 0.2, scan: 2.2, pause: 0.8, insight: 0 },
  { speed: 0.3, scan: 1.3, pause: 0.35, insight: 0.25 },
  { speed: 0.42, scan: 0.8, pause: 0.15, insight: 0.55 },
];
// Consecutive sightings needed before a find counts, so a passing glimpse does not.
const NEEDED = 3;
// The classifier looks at the centre of the image, where the player aims.
const CENTRE = { left: 0.1, top: 0.1, right: 0.9, bottom: 0.9 };

const shuffle = (a) => {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

export default {
  icon: "🔎",
  title: "Chasse aux objets",
  pitch: "Trouve chez toi l'objet demandé et montre-le à la caméra avant que l'avatar le trouve dans sa pièce.",
  howto: "Caméra arrière. Un objet est demandé (une tasse, un stylo…) : trouve-le chez toi et vise-le. Pendant ce temps, l'avatar scanne sa pièce pour trouver le même. 5 manches ; « Je n'en ai pas » change d'objet.",
  camera: "environment",
  models: ["objets", "images"],
  create: (env) => new Hunt(env),
};

class Hunt {
  constructor(env) {
    this.env = env;
    this.level = LEVELS[env.level];
    this.round = 0;
    this.used = new Set();
    this.state = "ready"; // "ready", "search", "between", "over"
    this.hits = 0;
    this.seen = { detections: [], categories: [] };
    this.lastRun = 0;
    this.turn = 0; // which model runs next: they take turns, one per frame
    this.items = [];
    this.next();
    env.skip("Je n'en ai pas", () => this.state === "search" && this.next(true));
  }

  // A new target, and a new room for the avatar with the target somewhere in it.
  next(skipped = false) {
    if (!skipped) this.round += 1;
    let choices = OBJECTS.filter((o) => !this.used.has(o.name));
    if (!choices.length) {
      this.used.clear();
      choices = OBJECTS;
    }
    this.target = choices[Math.floor(Math.random() * choices.length)];
    this.used.add(this.target.name);
    const others = shuffle(OBJECTS.filter((o) => o !== this.target)).slice(0, 7);
    const slots = shuffle([...SLOTS]);
    this.items = shuffle([this.target, ...others]).map((o, i) => ({ ...o, slot: slots[i], mark: null, dim: false }));
    // The avatar's plan: the order in which it will scan the objects.
    this.plan = shuffle([...this.items]);
    if (Math.random() < this.level.insight) {
      const t = this.plan.findIndex((i) => i.name === this.target.name);
      const [found] = this.plan.splice(t, 1);
      this.plan.splice(Math.floor(Math.random() * Math.min(2, this.plan.length)), 0, found);
    }
    this.hits = 0;
    this.scan = null;
    this.wait = 0.6;
    this.env.prompt(`Trouve ${this.target.emoji} <b>${this.target.name}</b>`);
    const avatar = this.env.avatar;
    avatar.mood = "calm";
    avatar.beam = null;
    avatar.say(skipped ? `D'accord, autre chose : ${this.target.name} !` : `Je cherche ${this.target.name}…`, 2.2);
    if (this.state !== "ready") this.state = "search";
  }

  go() {
    this.state = "search";
  }

  stop() {
    this.env.skip(null);
    this.env.prompt("");
  }

  // ---------- the player's side ----------

  look(now) {
    const { video, tasks, stamp } = this.env;
    if (!video.videoWidth || now - this.lastRun < 0.06) return;
    this.lastRun = now;
    // One model per frame: half the work, the same number of looks per second for each.
    if (this.turn++ % 2 === 0) this.seen.detections = tasks.objets.detectForVideo(video, stamp()).detections;
    else this.seen.categories = tasks.images.classifyForVideo(video, stamp(), { regionOfInterest: CENTRE }).classifications[0]?.categories ?? [];
    if (this.state !== "search") return;
    const found = sees(this.target, this.seen.detections, this.seen.categories);
    this.hits = found ? this.hits + 1 : Math.max(0, this.hits - 1);
    this.found = found;
    if (this.hits >= NEEDED) this.win("you");
  }

  drawYou() {
    const { ctx, video, halves } = this.env;
    const r = halves().you;
    const { map } = this.env.map();
    const vw = video.videoWidth || 1;
    const vh = video.videoHeight || 1;
    ctx.save();
    ctx.lineWidth = 3;
    ctx.font = "600 13px system-ui, sans-serif";
    for (const d of this.seen.detections) {
      const c = d.categories[0];
      const good = this.target.detector.includes(c.categoryName);
      const b = d.boundingBox;
      const [x1, y1] = map(b.originX / vw, b.originY / vh);
      const [x2, y2] = map((b.originX + b.width) / vw, (b.originY + b.height) / vh);
      ctx.strokeStyle = good ? "#3fd18b" : "rgba(255,255,255,0.55)";
      ctx.strokeRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
      const label = `${FRENCH[c.categoryName] ?? c.categoryName} ${Math.round(c.score * 100)} %`;
      ctx.fillStyle = good ? "#3fd18b" : "rgba(0,0,0,0.6)";
      const w = ctx.measureText(label).width + 10;
      ctx.fillRect(Math.min(x1, x2), Math.min(y1, y2) - 20, w, 20);
      ctx.fillStyle = good ? "#04210f" : "#fff";
      ctx.fillText(label, Math.min(x1, x2) + 5, Math.min(y1, y2) - 6);
    }
    // The aim: where the classifier looks, and how close the find is.
    const cx = r.x + r.w / 2;
    const cy = r.y + r.h / 2;
    const s = Math.min(r.w, r.h) * 0.32;
    ctx.strokeStyle = this.found ? "#3fd18b" : "rgba(255,255,255,0.7)";
    ctx.lineWidth = 4;
    for (const [dx, dy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      ctx.beginPath();
      ctx.moveTo(cx + dx * s, cy + dy * s * 0.6);
      ctx.lineTo(cx + dx * s, cy + dy * s);
      ctx.lineTo(cx + dx * s * 0.6, cy + dy * s);
      ctx.stroke();
    }
    if (this.hits > 0 && this.state === "search") {
      ctx.strokeStyle = "#3fd18b";
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.arc(cx, cy, s * 0.35, -Math.PI / 2, -Math.PI / 2 + (Math.PI * 2 * this.hits) / NEEDED);
      ctx.stroke();
    }
    // What the classifier thinks it sees, in small, at the bottom.
    const best = this.seen.categories[0];
    if (best) {
      ctx.font = "13px system-ui, sans-serif";
      ctx.fillStyle = "rgba(0,0,0,0.55)";
      const text = `L'IA voit : ${best.categoryName} (${Math.round(best.score * 100)} %)`;
      // Above the "TOI" tag, clear of the skip button in the other corner.
      const w = ctx.measureText(text).width + 12;
      roundRect(ctx, r.x + 10, r.y + r.h - 70, w, 24, 12);
      ctx.fill();
      ctx.fillStyle = "#fff";
      ctx.fillText(text, r.x + 16, r.y + r.h - 53);
    }
    ctx.restore();
  }

  // ---------- the avatar's side ----------

  think(dt, r) {
    const avatar = this.env.avatar;
    avatar.update(dt, r);
    if (this.state !== "search") return;
    if (this.wait > 0) {
      this.wait -= dt;
      return;
    }
    if (!this.scan) {
      const item = this.plan.shift();
      if (!item) return;
      const { x } = slotPosition(r, item.slot);
      // It stands beside the object, on the side it comes from.
      const side = x > avatar.x ? -1 : 1;
      this.scan = { item, stand: Math.min(r.x + r.w * 0.95, Math.max(r.x + r.w * 0.05, x + side * r.w * 0.12)), progress: 0 };
      avatar.walkTo(this.scan.stand);
      avatar.beam = null;
      return;
    }
    if (avatar.walking) return;
    const { item } = this.scan;
    const at = slotPosition(r, item.slot);
    avatar.dir = Math.sign(at.x - avatar.x) || avatar.dir;
    this.scan.progress += dt / this.level.scan;
    avatar.beam = { x: at.x, y: at.y - Math.min(r.w, r.h) * 0.05, progress: Math.min(1, this.scan.progress) };
    if (this.scan.progress < 1) return;
    avatar.beam = null;
    if (item.name === this.target.name) {
      item.mark = "✓";
      this.win("ai");
    } else {
      item.mark = "✗";
      item.dim = true;
      avatar.say(["Non, ça c'est pas ça…", "Hmm, non.", "Pas ça !", "Toujours pas…"][Math.floor(Math.random() * 4)], 1.2);
      this.scan = null;
      this.wait = this.level.pause;
    }
  }

  win(who) {
    if (this.state !== "search") return;
    this.state = "between";
    const avatar = this.env.avatar;
    avatar.beam = null;
    avatar.walkTo(null);
    avatar.goal = null;
    if (who === "you") {
      avatar.mood = "sad";
      avatar.say("Oh non, tu l'as trouvé avant moi !", 2);
      this.env.point("you", `Trouvé ! ${this.target.emoji}`);
    } else {
      avatar.mood = "happy";
      avatar.say(`Trouvé ! ${this.target.emoji}`, 2);
      this.env.point("ai", "L'IA l'a trouvé !");
    }
    setTimeout(() => {
      if (this.round >= ROUNDS) {
        this.state = "over";
        this.env.prompt("");
        this.env.finish();
      } else {
        this.state = "search";
        this.next();
      }
    }, 2200);
  }

  frame(dt, now) {
    const { ctx, halves } = this.env;
    const { ai } = halves();
    if (!this.placed) {
      this.env.avatar.x = ai.x + ai.w * 0.5;
      this.placed = true;
    }
    this.look(now);
    this.think(dt, ai);
    drawRoom(ctx, ai, now);
    for (const item of this.items) drawItem(ctx, ai, item);
    this.env.avatar.draw(ctx, ai);
    this.drawYou();
    // Round counter, in the corner of the AI's side.
    ctx.save();
    ctx.font = "600 13px system-ui, sans-serif";
    ctx.fillStyle = "rgba(255,255,255,0.75)";
    ctx.textAlign = "right";
    ctx.fillText(`Manche ${Math.min(this.round, ROUNDS)} / ${ROUNDS}`, ai.x + ai.w - 60, ai.y + 26);
    ctx.restore();
  }
}
