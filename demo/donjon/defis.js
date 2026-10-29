// The challenges of the "?" rooms: something to do in front of the camera.
// Each one says which senses it needs, gives its instruction, and update()
// returns "win" or "lose" once decided.

import { ACTIONS } from "./actions.js";
import { RIDDLES } from "./data.js";
import { OBJECTS, sees, FRENCH } from "../duel/jeux/objets.js";

const SEQUENCE_ACTIONS = ["sourire", "bouche", "bisou", "sourcils", "poing", "paume", "victoire", "pouce", "index"];
const COLORS = ["rouge", "bleu", "vert", "jaune"];
const COLOR_NAMES = { rouge: "rouge", bleu: "bleu", vert: "vert", jaune: "jaune" };
const PFC = { Closed_Fist: "pierre", Open_Palm: "feuille", Victory: "ciseaux" };
const PFC_ICON = { pierre: "✊", feuille: "✋", ciseaux: "✌️" };
const BEATS = { pierre: "ciseaux", feuille: "pierre", ciseaux: "feuille" };

export function makeChallenge(choice, rng) {
  switch (choice.test) {
    case "objet":
      return new ObjectHunt(choice, rng);
    case "couleur":
      return new ShowColor(choice, rng);
    case "sourire":
      return new HoldAction("sourire", choice.seconds ?? 3, 20, "Souris, et garde ton sourire !");
    case "action":
      return new HoldAction(choice.action, 0.6, 15, `${ACTIONS[choice.action].label} ${ACTIONS[choice.action].icon}`);
    case "sequence":
      return new Sequence(choice.count ?? 3, rng);
    case "pont":
      return new Bridge(choice.seconds ?? 7, rng);
    case "pfc":
      return new RockPaperScissors(rng);
    default:
      throw new Error(`défi inconnu: ${choice.test}`);
  }
}

class Challenge {
  constructor(limit) {
    this.limit = limit;
    this.t = 0;
    this.progress = 0;
    this.result = null;
  }

  get left() {
    return Math.max(0, this.limit - this.t);
  }

  tick(dt) {
    this.t += dt;
    if (this.t >= this.limit && !this.result) this.result = "lose";
  }
}

// Show an object that answers a riddle; the answer appears after a while.
class ObjectHunt extends Challenge {
  constructor(choice, rng) {
    super(75);
    this.senses = ["objets", "expressions"];
    const names = choice.objects ?? Object.keys(RIDDLES);
    const name = rng.pick(names.filter((n) => RIDDLES[n]));
    this.target = OBJECTS.find((o) => o.name === name);
    this.riddle = rng.pick(RIDDLES[name]);
    this.direct = !!choice.objects;
    this.streak = 0;
    this.seen = "";
    this.icon = this.target.emoji;
  }

  get title() {
    if (this.direct) return `Montre <b>${this.target.name}</b> à la caméra`;
    const answer = this.t > 25 ? `<br><small>Indice : c'est ${this.target.name} ${this.target.emoji}</small>` : "";
    return `« ${this.riddle} »${answer}`;
  }

  update(dt, frame) {
    this.tick(dt);
    if (this.result) return this.result;
    const found = sees(this.target, frame.objects, frame.categories);
    // What the AI sees, in French, to help the player.
    const names = [...(frame.objects ?? []).map((d) => d.categories[0]?.categoryName).filter((n) => n && n !== "person").map((n) => FRENCH[n] ?? n)];
    this.seen = [...new Set(names)].slice(0, 3).join(", ");
    if (found) this.streak++;
    else this.streak = Math.max(0, this.streak - 0.5);
    this.progress = Math.min(1, this.streak / 3);
    if (this.streak >= 3) this.result = "win";
    return this.result;
  }
}

class ShowColor extends Challenge {
  constructor(choice, rng) {
    super(35);
    this.senses = ["couleurs", "expressions"];
    this.color = choice.color === "hasard" ? rng.pick(COLORS) : choice.color;
    this.hold = 0;
    this.icon = ACTIONS[this.color].icon;
  }

  get title() {
    return `Montre quelque chose de <b>${COLOR_NAMES[this.color]}</b> ${ACTIONS[this.color].icon}, tout près de la caméra`;
  }

  update(dt, frame) {
    this.tick(dt);
    if (this.result) return this.result;
    const on = ACTIONS[this.color].level(frame) >= 1;
    this.hold = on ? this.hold + dt : Math.max(0, this.hold - dt);
    this.progress = Math.min(1, this.hold / 0.8);
    if (this.hold >= 0.8) this.result = "win";
    return this.result;
  }
}

class HoldAction extends Challenge {
  constructor(action, seconds, limit, title) {
    super(limit);
    this.action = action;
    this.seconds = seconds;
    this.senses = [ACTIONS[action].sense, "expressions"];
    this.hold = 0;
    this.title = title;
    this.icon = ACTIONS[action].icon;
  }

  update(dt, frame) {
    this.tick(dt);
    if (this.result) return this.result;
    const on = ACTIONS[this.action].level(frame) >= 1;
    this.hold = on ? this.hold + dt : Math.max(0, this.hold - dt * 0.5);
    this.progress = Math.min(1, this.hold / this.seconds);
    if (this.hold >= this.seconds) this.result = "win";
    return this.result;
  }
}

// Several actions in a row, each before its own time runs out.
class Sequence extends Challenge {
  constructor(count, rng) {
    super(999);
    this.steps = [];
    let prev = null;
    for (let i = 0; i < count; i++) {
      const a = rng.pick(SEQUENCE_ACTIONS.filter((x) => x !== prev));
      this.steps.push(a);
      prev = a;
    }
    this.senses = ["expressions", "gestes"];
    this.i = 0;
    this.stepT = 0;
    this.hold = 0;
    this.armed = true;
  }

  get step() {
    return this.steps[this.i];
  }

  get icon() {
    return ACTIONS[this.step]?.icon ?? "🪞";
  }

  get title() {
    const done = this.steps.map((s, k) => (k < this.i ? "✅" : k === this.i ? ACTIONS[s].icon : "▫️")).join(" ");
    return `${done}<br>${ACTIONS[this.step]?.label ?? ""}`;
  }

  get left() {
    return Math.max(0, 5 - this.stepT);
  }

  update(dt, frame) {
    if (this.result) return this.result;
    this.stepT += dt;
    const a = ACTIONS[this.step];
    const on = a.level(frame) >= 1;
    this.hold = on ? this.hold + dt : 0;
    this.progress = Math.min(1, this.hold / a.hold);
    if (this.hold >= a.hold) {
      this.i++;
      this.stepT = 0;
      this.hold = 0;
      this.passed = true;
      if (this.i >= this.steps.length) this.result = "win";
    } else if (this.stepT > 5) this.result = "lose";
    return this.result;
  }
}

// The rope bridge: a band that sways; the head must stay in it.
class Bridge extends Challenge {
  constructor(seconds, rng) {
    super(seconds);
    this.senses = ["expressions"];
    this.phase = rng.range(0, 6);
    this.outside = 0;
    this.icon = "🪢";
    this.title = "Garde ta tête dans la bande verte !";
  }

  band(t = this.t) {
    const c = 0.5 + 0.22 * Math.sin(t * 1.05 + this.phase) + 0.06 * Math.sin(t * 2.7 + this.phase * 2);
    return { c, half: 0.14 };
  }

  update(dt, frame, head) {
    if (this.result) return this.result;
    this.t += dt;
    const { c, half } = this.band();
    const inside = head && Math.abs(head.x - c) <= half;
    this.inside = !!inside;
    this.outside = inside ? Math.max(0, this.outside - dt * 0.3) : this.outside + dt;
    this.progress = Math.min(1, this.t / this.limit);
    if (this.outside > 0.9) this.result = "lose";
    else if (this.t >= this.limit) this.result = "win";
    return this.result;
  }
}

// Rock, paper, scissors against the goblin: first to two.
class RockPaperScissors extends Challenge {
  constructor(rng) {
    super(999);
    this.rng = rng;
    this.senses = ["gestes"];
    this.you = 0;
    this.them = 0;
    this.round = 0;
    this.phase = "compte";
    this.phaseT = 0;
    this.icon = "👺";
    this.shown = null;
    this.message = "";
  }

  get title() {
    if (this.phase === "compte") return `Manche ${this.round + 1} · ${["Pierre…", "Feuille…", "Ciseaux…"][Math.min(2, Math.floor(this.phaseT))]}<br><small>Prépare ta main : ✊ ✋ ✌️</small>`;
    if (this.phase === "montre") return "<b>MAINTENANT !</b> ✊ ✋ ✌️";
    return `${this.message}<br><small>Toi ${this.you} · ${this.them} Gobelin</small>`;
  }

  get left() {
    return 0;
  }

  update(dt, frame) {
    if (this.result) return this.result;
    this.phaseT += dt;
    if (this.phase === "compte" && this.phaseT >= 3) {
      this.phase = "montre";
      this.phaseT = 0;
      this.goblin = this.rng.pick(["pierre", "feuille", "ciseaux"]);
    } else if (this.phase === "montre") {
      const h = frame.hands.find((x) => PFC[x.gesture] && x.score > 0.5);
      if (h || this.phaseT > 2.5) {
        const mine = h ? PFC[h.gesture] : null;
        this.shown = { mine, goblin: this.goblin };
        if (!mine) {
          this.message = "Trop lent ! Le gobelin gagne la manche.";
          this.them++;
        } else if (mine === this.goblin) this.message = `${PFC_ICON[mine]} contre ${PFC_ICON[this.goblin]} : égalité !`;
        else if (BEATS[mine] === this.goblin) {
          this.message = `${PFC_ICON[mine]} bat ${PFC_ICON[this.goblin]} : manche gagnée !`;
          this.you++;
        } else {
          this.message = `${PFC_ICON[this.goblin]} bat ${PFC_ICON[mine]} : manche perdue…`;
          this.them++;
        }
        this.phase = "resultat";
        this.phaseT = 0;
        this.icon = PFC_ICON[this.goblin];
      }
    } else if (this.phase === "resultat" && this.phaseT > 2.2) {
      if (this.you >= 2) this.result = "win";
      else if (this.them >= 2) this.result = "lose";
      else {
        this.round++;
        this.phase = "compte";
        this.phaseT = 0;
        this.icon = "👺";
      }
    }
    this.progress = this.phase === "compte" ? this.phaseT / 3 : 1;
    return this.result;
  }
}
