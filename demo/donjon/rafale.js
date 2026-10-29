// Micro-défis: a burst of tiny challenges, a few seconds each and faster
// and faster, WarioWare-style. Used by the ⚡ trial rooms, by bosses when
// they change phase, and by the arcade mode of the title screen.
//
// Each défi reads the same frame as the spells (see actions.js) and the head
// on the mirror. kind:
//   reach  done as soon as the condition holds for `hold` seconds
//   keep   the condition must hold until the end (it starts true)
//   end    decided when time runs out

import { ACTIONS } from "./actions.js";

const lvl = (a) => (f) => ACTIONS[a].level(f) >= 1;
const fingers = (n) => (f) => f.hands.some((h) => h.fingers === n && h.gesture !== "Closed_Fist");
const JOKES = [
  "Pourquoi les squelettes ne se battent jamais ? Ils n'ont pas de tripes.",
  "Le comble pour un fantôme ? Avoir les jetons.",
  "Un troll entre dans une bibliothèque… et mange le dictionnaire.",
  "Que dit un vampire à la cantine ? « Ça manque de sang ! »",
  "Le dragon s'est brûlé la langue. Avec sa propre soupe.",
  "Comment appelle-t-on un rat qui chante ? Un rat-p.",
];

export const DEFIS = [
  { id: "sourire", text: "SOURIS !", sub: "le bouffon veut un sourire", figure: "🤡", kind: "reach", check: lvl("sourire") },
  { id: "bouche", text: "FAIS PEUR AU FANTÔME !", sub: "ouvre grand la bouche", figure: "👻", kind: "reach", check: lvl("bouche") },
  { id: "bisou", text: "UN BISOU !", sub: "la grenouille est peut-être un prince", figure: "🐸", kind: "reach", check: lvl("bisou") },
  { id: "clin", text: "CLIN D'ŒIL !", sub: "au pirate", figure: "🦜", kind: "reach", check: lvl("clin") },
  { id: "sourcils", text: "ÉTONNE-TOI !", sub: "lève les sourcils", figure: "🎩", kind: "reach", check: lvl("sourcils") },
  { id: "yeux", text: "FERME LES YEUX !", sub: "la Méduse te regarde", figure: "🐍", kind: "reach", hold: 0.4, check: lvl("yeux") },
  { id: "serieux", text: "NE SOURIS PAS !", figure: "🃏", kind: "keep", check: (f) => !lvl("sourire")(f), joke: true },
  { id: "gauche", text: "À GAUCHE !", sub: "une flèche arrive", figure: "🏹", kind: "reach", check: (f, h) => !!h && h.x < 0.32, target: "gauche" },
  { id: "droite", text: "À DROITE !", sub: "une flèche arrive", figure: "🏹", kind: "reach", check: (f, h) => !!h && h.x > 0.68, target: "droite" },
  { id: "baisse", text: "BAISSE-TOI !", sub: "une chauve-souris fonce sur toi", figure: "🦇", kind: "reach", check: (f, h) => !!h && h.y > 0.62, target: "bas" },
  { id: "esquive", text: "ESQUIVE LA BOULE DE FEU !", sub: "bouge avant qu'elle tombe", figure: "🐉", kind: "end", setup: "viseur", check: (f, h, d) => !!h && Math.hypot(h.x - d.aim.x, h.y - d.aim.y) > 0.2 },
  { id: "piece", text: "ATTRAPE LA PIÈCE !", sub: "avec le bout du nez", figure: "🪙", kind: "reach", setup: "piece", check: (f, h, d) => !!h && Math.hypot((h.x - d.coin.x) * 1.2, h.y - d.coin.y) < 0.1 },
  { id: "statue", text: "NE BOUGE PLUS !", sub: "la gargouille te surveille", figure: "🗿", kind: "keep", setup: "ancre", check: (f, h, d) => !!h && (!d.anchor || Math.hypot(h.x - d.anchor.x, h.y - d.anchor.y) < 0.08) },
  { id: "cache", text: "CACHE-TOI !", sub: "le troll arrive", figure: "🧌", kind: "reach", hold: 0.4, check: (f, h) => !h },
  { id: "oui", text: "DIS OUI AU ROI !", sub: "hoche la tête", figure: "👑", kind: "reach", setup: "hochement", check: (f, h, d) => nod(d, h?.y) },
  { id: "non", text: "DIS NON AU DÉMON !", sub: "secoue la tête", figure: "😈", kind: "reach", setup: "hochement", check: (f, h, d) => nod(d, h?.x) },
  { id: "poing", text: "CASSE LA PLANCHE !", sub: "un coup de poing", figure: "🪵", kind: "reach", check: lvl("poing") },
  { id: "pouce", text: "POUCE LEVÉ !", sub: "le sorcier attend ton accord", figure: "🧙", kind: "reach", check: lvl("pouce") },
  { id: "victoire", text: "FAIS LE V !", sub: "pour la victoire", figure: "🏆", kind: "reach", check: lvl("victoire") },
  { id: "paume", text: "STOP !", sub: "main ouverte devant le sanglier", figure: "🐗", kind: "reach", check: lvl("paume") },
  { id: "index", text: "UNE IDÉE !", sub: "lève l'index", figure: "💡", kind: "reach", check: lvl("index") },
  { id: "cornes", text: "ROCK'N'ROLL !", sub: "pouce, index et petit doigt", figure: "🎸", kind: "reach", check: lvl("cornes") },
  { id: "trois", text: "MONTRE 3 DOIGTS !", figure: "3️⃣", kind: "reach", check: fingers(3) },
  { id: "quatre", text: "MONTRE 4 DOIGTS !", figure: "4️⃣", kind: "reach", check: fingers(4) },
  { id: "rouge", text: "DU ROUGE !", sub: "montre-le au taureau", figure: "🐂", kind: "reach", slow: 1.7, color: true, check: lvl("rouge") },
  { id: "bleu", text: "DU BLEU !", sub: "le génie a soif", figure: "🧞", kind: "reach", slow: 1.7, color: true, check: lvl("bleu") },
  { id: "vert", text: "DU VERT !", sub: "pour le dinosaure végétarien", figure: "🦕", kind: "reach", slow: 1.7, color: true, check: lvl("vert") },
  { id: "jaune", text: "DU JAUNE !", sub: "le poussin cherche sa maman", figure: "🐥", kind: "reach", slow: 1.7, color: true, check: lvl("jaune") },
];
export const DEFI = Object.fromEntries(DEFIS.map((d) => [d.id, d]));

// A nod (or a shake): the head goes one way then back, twice, by a fair amount.
function nod(d, v) {
  if (v === undefined) return false;
  d.track ??= { min: v, max: v, dir: 0, turns: 0 };
  const t = d.track;
  t.min = Math.min(t.min, v);
  t.max = Math.max(t.max, v);
  if (t.dir >= 0 && v < t.max - 0.035) {
    if (t.dir > 0) t.turns++;
    t.dir = -1;
    t.min = v;
  } else if (t.dir <= 0 && v > t.min + 0.035) {
    if (t.dir < 0) t.turns++;
    t.dir = 1;
    t.max = v;
  }
  return t.turns >= 2;
}

export class Rafale {
  // count: number of défis (Infinity for the arcade); lives: candles.
  constructor({ rng, count = 10, lives = 3, start = 4, colors = false, avoid = [] } = {}) {
    this.rng = rng;
    this.count = count;
    this.lives = lives;
    this.maxLives = lives;
    this.duration = start;
    this.pool = DEFIS.filter((d) => (colors || !d.color) && !avoid.includes(d.id));
    this.round = 0;
    this.score = 0;
    this.state = "intro";
    this.t = 0;
    this.stateT = 2.2;
    this.current = null;
    this.recent = [];
    this.over = false;
  }

  next(ev) {
    if (this.round >= this.count || this.lives <= 0) {
      this.state = "fin";
      this.over = true;
      ev.push({ type: "fin", score: this.score });
      return;
    }
    this.round++;
    // Faster every round, down to two seconds.
    if (this.round > 1) this.duration = Math.max(2, this.duration * 0.93);
    const fresh = this.pool.filter((d) => !this.recent.includes(d.id));
    const def = this.rng.pick(fresh.length ? fresh : this.pool);
    this.recent = [...this.recent.slice(-5), def.id];
    const data = {};
    if (def.setup === "piece") data.coin = { x: this.rng.range(0.22, 0.78), y: this.rng.range(0.25, 0.7) };
    if (def.joke) data.joke = this.rng.pick(JOKES);
    this.current = { def, data, t: 0, total: this.duration * (def.slow ?? 1), hold: 0, ok: null };
    this.state = "defi";
    this.stateT = this.current.total;
    ev.push({ type: "defi", def, round: this.round, faster: this.round > 1 && this.round % 5 === 1 });
  }

  // frame: the senses' frame; head: the nose on the mirror (0..1) or null.
  update(dt, frame, head) {
    const ev = [];
    if (this.over) return ev;
    this.t += dt;
    this.stateT -= dt;
    if (this.state === "intro" || this.state === "resultat") {
      if (this.stateT <= 0) this.next(ev);
      return ev;
    }
    const c = this.current;
    c.t += dt;
    const d = c.def;
    const data = c.data;
    // What the défi needs to know at its start.
    if (d.setup === "viseur" && !data.aim && c.t > 0.25) data.aim = head ? { ...head } : { x: 0.5, y: 0.45 };
    if (d.setup === "ancre" && !data.anchor && c.t > 0.5) data.anchor = head ? { ...head } : null;
    let result = null;
    if (d.kind === "reach") {
      const on = d.check(frame, head, data);
      c.hold = on ? c.hold + dt : 0;
      if (c.hold >= (d.hold ?? 0.2)) result = "reussi";
      else if (this.stateT <= 0) result = "rate";
    } else if (d.kind === "keep") {
      // A short grace at the start, to read the order.
      if (c.t > 0.6 && !d.check(frame, head, data)) result = "rate";
      else if (this.stateT <= 0) result = "reussi";
    } else if (this.stateT <= 0) result = data.aim && d.check(frame, head, data) ? "reussi" : "rate";
    if (result) {
      c.ok = result === "reussi";
      if (c.ok) this.score++;
      else this.lives--;
      this.state = "resultat";
      this.stateT = 0.9;
      ev.push({ type: result, def: d, lives: this.lives, score: this.score });
    }
    return ev;
  }

  // 1 when the time starts, 0 when it runs out.
  get fuse() {
    return this.state === "defi" ? Math.max(0, this.stateT / this.current.total) : 0;
  }
}
