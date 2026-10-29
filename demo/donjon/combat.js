// A fight, without drawing: the cards in hand, the monster's attacks and what
// the player does about them. update(dt, input) advances it and returns what
// happened (events), which app.js turns into pictures and sounds. The rules
// only read `input`, so the tests can play a fight without a camera.
//
// input: {
//   head:   { x, y } of the player's nose on the mirror (0..1, as seen), or null
//   levels: { action: level } for the actions the game watches (see actions.js)
// }

import { ACTIONS } from "./actions.js";
import { SPELL, AFFIX } from "./data.js";

// Zones of the mirror a blow covers; the head must be out of it when it lands.
export const ZONES = {
  gauche: { x0: 0, x1: 0.58, y0: 0, y1: 1, label: "à gauche", safe: "va à droite" },
  droite: { x0: 0.42, x1: 1, y0: 0, y1: 1, label: "à droite", safe: "va à gauche" },
  centre: { x0: 0.3, x1: 0.7, y0: 0, y1: 1, label: "au centre", safe: "sors du centre" },
  haut: { x0: 0, x1: 1, y0: 0, y1: 0.56, label: "en haut", safe: "baisse-toi" },
};
export const inZone = (head, zone) => !!head && head.x >= ZONES[zone].x0 && head.x <= ZONES[zone].x1 && head.y >= ZONES[zone].y0 && head.y <= ZONES[zone].y1;

const OPPOSITE = { gauche: "droite", droite: "gauche" };
const ARM_TIME = 0.15; // an action must stop this long before a new card can use it
const LOCK = 0.35; // seconds between two spells
const REFILL = 0.45; // seconds before an empty slot gets a new card
const SHIELD_MAX = 3;
const STILL = 0.07; // how far the head may drift during "soleil"
const FACE_ACTIONS = ["sourire", "bouche", "bisou", "sourcils"];

export class Combat {
  // monsters: from gen.js; player: the run's { hp, maxHp, deck: [{ id, lvl }], relics: [] }.
  constructor({ monsters, player, rng, handSize = 3, tutorial = false }) {
    this.queue = [...monsters];
    this.player = player;
    this.rng = rng;
    this.tutorial = tutorial;
    this.relics = new Set(player.relics);
    this.t = 0;
    this.lock = 0;
    this.shield = this.relics.has("casque") ? 1 : 0;
    this.parry = 0;
    this.crit = 0;
    this.bless = 0;
    this.casts = 0;
    this.strikes = 0;
    this.dodges = 0;
    this.hitsTaken = 0;
    this.over = null; // "win" or "lose"
    this.phoenix = player.relics.includes("plume") && !player.phoenixUsed;
    this.lastHead = null;
    this.lastHeadAt = -9;
    // The deck, shuffled; the hand draws from it.
    this.draw = rng.shuffle(player.deck.map((c, i) => ({ uid: i, id: c.id, lvl: c.lvl ?? 0 })));
    this.discard = [];
    this.hand = Array.from({ length: handSize }, () => null);
    this.refill = this.hand.map(() => 0.2);
    this.next();
  }

  // ---------- the monster ----------

  next() {
    const m = this.queue.shift();
    this.m = m;
    m.burn = 0;
    m.poison = 0;
    m.freeze = 0;
    m.stun = 0;
    m.charm = 0;
    m.curse = 0;
    m.tick = 0;
    m.regen = 0;
    m.phase = 0;
    m.moves = m.def.moves;
    m.state = "entree";
    m.timer = this.tutorial ? 2.5 : 1.4;
    m.move = null;
    m.zones = [];
    m.hit = 0;
    m.reflected = false;
    return m;
  }

  // Seconds of windup for a move, given speed and relics.
  windup(seconds) {
    return (seconds / this.m.speed) * (this.relics.has("sablier") ? 1.2 : 1);
  }

  chooseMove() {
    const m = this.m;
    const move = this.rng.weighted(m.moves.map((mv) => [mv, mv.w ?? 1]));
    m.move = move;
    m.hit = 0;
    m.zones = [];
    m.success = false;
    m.failed = false;
    if (move.kind === "frappe" || move.kind === "charge") m.zones = [this.resolveZone(move.zone, null)];
    else if (move.kind === "serie") {
      let prev = null;
      for (const z of move.zones) m.zones.push((prev = this.resolveZone(z, prev)));
    } else if (move.kind === "imite") m.mimic = this.rng.pick(FACE_ACTIONS);
    m.state = "prepa";
    m.total = this.windup(move.windup);
    m.timer = m.total;
    return move;
  }

  resolveZone(z, prev) {
    if (z === "lr") return this.rng.pick(["gauche", "droite"]);
    if (z === "opp") return OPPOSITE[prev] ?? this.rng.pick(["gauche", "droite"]);
    return z;
  }

  // ---------- the loop ----------

  update(dt, input) {
    const ev = [];
    if (this.over) return ev;
    this.t += dt;
    if (input.head) {
      this.lastHead = input.head;
      this.lastHeadAt = this.t;
    }
    this.updateHand(dt, input, ev);
    this.updateStatuses(dt, ev);
    if (!this.over) this.updateMonster(dt, input, ev);
    return ev;
  }

  // Where the head is for a blow: the last place seen in the past second.
  head(input) {
    return input.head ?? (this.t - this.lastHeadAt < 1 ? this.lastHead : null);
  }

  updateMonster(dt, input, ev) {
    const m = this.m;
    if (m.state === "mort") {
      m.timer -= dt;
      if (m.timer <= 0) {
        if (this.queue.length) ev.push({ type: "suivant", monster: this.next() });
        else {
          this.over = "win";
          ev.push({ type: "victoire" });
        }
      }
      return;
    }
    // Frozen or stunned: nothing moves.
    if (m.freeze > 0 || m.stun > 0) return;
    if (m.affixes.includes("regeneration")) {
      m.regen += dt;
      if (m.regen >= 3 && m.hp < m.maxHp) {
        m.regen = 0.001;
        m.hp = Math.min(m.maxHp, m.hp + 1);
        ev.push({ type: "soin_monstre", amount: 1 });
      }
    }
    m.timer -= dt;
    switch (m.state) {
      case "entree":
      case "repos":
        // The tutorial monster waits for the first spell.
        if (m.timer <= 0 && !(this.tutorial && this.casts === 0)) {
          const move = this.chooseMove();
          ev.push({ type: "annonce", move, zones: m.zones, mimic: m.mimic, duration: m.total });
        }
        break;
      case "prepa":
        if (m.move.kind === "imite" && !m.success && (input.levels?.[m.mimic] ?? 0) >= 1) {
          m.mimicHold = (m.mimicHold ?? 0) + dt;
          if (m.mimicHold >= 0.3) {
            m.success = true;
            ev.push({ type: "special", kind: "imite", result: "reussi" });
            this.rest(0.6);
            return;
          }
        } else m.mimicHold = 0;
        if (m.timer <= 0) this.land(input, ev);
        break;
      case "serie":
        if (m.timer <= 0) this.land(input, ev);
        break;
      case "maintien":
        // "soleil": the head must stay still; "rire": no smile.
        if (!m.failed) {
          const h = this.head(input);
          const moved = m.move.kind === "soleil" && (!h || !m.anchor || Math.hypot(h.x - m.anchor.x, h.y - m.anchor.y) > STILL);
          const smiled = m.move.kind === "rire" && (input.levels?.sourire ?? 0) >= 1;
          if (moved || smiled) {
            m.failed = true;
            this.hurt(m.move.dmg, ev, { kind: m.move.kind });
            ev.push({ type: "special", kind: m.move.kind, result: "rate" });
          }
        }
        if (m.timer <= 0) {
          if (!m.failed) ev.push({ type: "special", kind: m.move.kind, result: "reussi" });
          this.rest(0.4);
        }
        break;
      case "recup":
        if (m.timer <= 0) this.rest(0);
        break;
    }
  }

  rest(extra) {
    const m = this.m;
    const [a, b] = m.def.idle;
    m.state = "repos";
    m.move = null;
    m.zones = [];
    m.timer = extra + this.rng.range(a, b) / m.speed;
  }

  // The end of a windup: the blow lands, or the spell takes effect.
  land(input, ev) {
    const m = this.m;
    const move = m.move;
    const dmg = (move.dmg ?? 0) + m.dmgBonus;
    switch (move.kind) {
      case "frappe":
      case "charge":
      case "serie": {
        const zone = m.zones[m.hit];
        this.strike(zone, dmg, input, ev, move);
        m.hit++;
        if (m.hit < m.zones.length && !this.over) {
          m.state = "serie";
          m.timer = m.total = (move.gap ?? 0.6) / m.speed;
          ev.push({ type: "annonce", move, zones: m.zones.slice(m.hit), duration: m.total, follow: true });
        } else if (!this.over) {
          m.state = "recup";
          m.timer = 0.5;
        }
        break;
      }
      case "regard": {
        const closed = (input.levels?.yeux ?? 0) >= 1;
        if (m.charm > 0) {
          m.charm--;
          ev.push({ type: "coup", zone: null, result: "charme" });
        } else if (closed) ev.push({ type: "special", kind: "regard", result: "reussi" });
        else {
          ev.push({ type: "special", kind: "regard", result: "rate" });
          this.hurt(dmg, ev, { kind: "regard" });
        }
        if (!this.over) this.rest(0.4);
        break;
      }
      case "imite":
        if (m.charm > 0) {
          m.charm--;
          ev.push({ type: "coup", zone: null, result: "charme" });
        } else {
          ev.push({ type: "special", kind: "imite", result: "rate" });
          this.hurt(dmg, ev, { kind: "imite" });
        }
        if (!this.over) this.rest(0.4);
        break;
      case "soleil":
      case "rire":
        m.state = "maintien";
        m.timer = m.total = move.hold;
        m.anchor = this.head(input);
        m.failed = false;
        ev.push({ type: "special", kind: move.kind, result: "debut", duration: move.hold });
        break;
      case "soin": {
        const amount = Math.max(1, Math.round(m.maxHp * move.heal));
        m.hp = Math.min(m.maxHp, m.hp + amount);
        ev.push({ type: "soin_monstre", amount });
        this.rest(0.3);
        break;
      }
      case "garde":
        // Armour gained in a fight stops at 6 above the monster's own.
        m.armor = Math.min((m.def.armor ?? 0) + 6, m.armor + move.armor);
        ev.push({ type: "garde", amount: move.armor });
        this.rest(0.3);
        break;
    }
  }

  // A blow on a zone: dodged, blocked, or it hurts.
  strike(zone, dmg, input, ev, move) {
    const m = this.m;
    this.strikes++;
    const h = this.head(input);
    if (m.charm > 0) {
      m.charm--;
      ev.push({ type: "coup", zone, result: "charme", move });
      return;
    }
    if (h && !inZone(h, zone)) {
      this.dodges++;
      ev.push({ type: "coup", zone, result: "esquive", move });
      if (this.relics.has("bottes")) this.damageMonster(2, "physique", ev, { pierce: true, source: "bottes" });
      if (this.relics.has("cape")) this.crit = Math.max(this.crit, 1);
      return;
    }
    if (this.relics.has("miroir") && !m.reflected) {
      m.reflected = true;
      ev.push({ type: "coup", zone, result: "renvoye", move });
      this.damageMonster(dmg * 3, "physique", ev, { pierce: true, source: "miroir" });
      return;
    }
    if (this.parry > 0) {
      const riposte = this.parry;
      this.parry = 0;
      ev.push({ type: "coup", zone, result: "pare", move });
      this.damageMonster(riposte, "physique", ev, { pierce: true, source: "parade" });
      return;
    }
    if (this.shield > 0) {
      this.shield--;
      ev.push({ type: "coup", zone, result: "bloque", move });
      return;
    }
    if (this.relics.has("chat") && this.rng.chance(0.15)) {
      ev.push({ type: "coup", zone, result: "chat", move });
      return;
    }
    ev.push({ type: "coup", zone, result: "touche", dmg, move });
    this.hurt(dmg, ev, { zone, steal: move?.steal });
  }

  hurt(dmg, ev, { steal = 0 } = {}) {
    const m = this.m;
    const amount = Math.max(1, dmg - (this.relics.has("ecaille") ? 1 : 0));
    this.player.hp -= amount;
    this.hitsTaken++;
    ev.push({ type: "blesse", amount });
    if (steal) ev.push({ type: "vol", gold: steal });
    const drain = (m.def.lifesteal ?? 0) + (m.affixes.includes("vampirique") ? 3 : 0);
    if (drain) {
      m.hp = Math.min(m.maxHp, m.hp + drain);
      ev.push({ type: "soin_monstre", amount: drain });
    }
    if (this.player.hp <= 0) {
      if (this.phoenix) {
        this.phoenix = false;
        this.player.phoenixUsed = true;
        this.player.hp = 3;
        ev.push({ type: "renaissance" });
      } else {
        this.player.hp = 0;
        this.over = "lose";
        ev.push({ type: "defaite" });
      }
    }
  }

  // ---------- statuses on the monster ----------

  updateStatuses(dt, ev) {
    const m = this.m;
    if (m.state === "mort") return;
    for (const k of ["freeze", "stun", "curse"]) {
      if (m[k] > 0) {
        m[k] = Math.max(0, m[k] - dt);
        if (m[k] === 0 && (k === "freeze" || k === "stun")) ev.push({ type: "reveil" });
      }
    }
    if (m.burn > 0 || m.poison > 0) {
      m.tick += dt;
      if (m.tick >= 1) {
        m.tick -= 1;
        if (m.burn > 0) {
          m.burn = Math.max(0, m.burn - 1);
          this.damageMonster(1, "feu", ev, { pierce: true, source: "brulure" });
        }
        if (m.poison > 0 && m.state !== "mort") {
          const d = Math.ceil(m.poison / 2);
          m.poison--;
          this.damageMonster(d, "nature", ev, { pierce: true, source: "poison" });
        }
      }
    }
  }

  // ---------- the cards ----------

  updateHand(dt, input, ev) {
    this.lock = Math.max(0, this.lock - dt);
    for (let i = 0; i < this.hand.length; i++) {
      if (!this.hand[i]) {
        this.refill[i] -= dt;
        if (this.refill[i] <= 0) this.drawInto(i, ev);
      }
    }
    if (this.m.state === "mort") return;
    let ready = null;
    for (let i = 0; i < this.hand.length; i++) {
      const card = this.hand[i];
      if (!card) continue;
      const a = ACTIONS[SPELL[card.id].action];
      const level = input.levels?.[SPELL[card.id].action] ?? 0;
      const done = level >= 1;
      if (!card.armed) {
        card.off = done ? 0 : card.off + dt;
        if (card.off >= ARM_TIME) card.armed = true;
        card.hold = 0;
        continue;
      }
      card.hold = done ? card.hold + dt : Math.max(0, card.hold - dt * 2);
      card.progress = Math.min(1, card.hold / a.hold);
      if (card.hold >= a.hold && this.lock === 0 && (!ready || level > ready.level)) ready = { i, level };
    }
    if (ready) this.cast(ready.i, ev);
  }

  drawInto(i, ev) {
    if (!this.draw.length) {
      this.draw = this.rng.shuffle(this.discard);
      this.discard = [];
    }
    if (!this.draw.length) return;
    // Two cards with the same action in hand would fire together: take another when possible.
    const inHand = new Set(this.hand.filter(Boolean).map((c) => SPELL[c.id].action));
    let k = this.draw.findIndex((c) => !inHand.has(SPELL[c.id].action));
    if (k < 0) k = 0;
    const [card] = this.draw.splice(k, 1);
    card.armed = false;
    card.off = 0;
    card.hold = 0;
    card.progress = 0;
    this.hand[i] = card;
    ev.push({ type: "pioche", slot: i, card });
  }

  cast(i, ev) {
    const card = this.hand[i];
    const spell = SPELL[card.id];
    const e = spell.levels[Math.min(card.lvl, spell.levels.length - 1)];
    const m = this.m;
    this.hand[i] = null;
    this.refill[i] = REFILL;
    this.discard.push(card);
    this.lock = LOCK;
    for (const c of this.hand) if (c) c.hold = 0;
    this.casts++;
    ev.push({ type: "sort", slot: i, card, spell, effect: e });

    if (e.self) this.hurt(e.self, ev);
    if (this.over) return;
    if (e.heal) this.heal(e.heal + (this.relics.has("anneau") ? 1 : 0), ev);
    if (e.shield) {
      this.shield = Math.min(SHIELD_MAX, this.shield + e.shield);
      ev.push({ type: "bouclier", amount: e.shield });
    }
    if (e.parry) this.parry = e.parry;
    if (e.crit) this.crit += e.crit;
    if (e.bless) this.bless += e.bless;
    if (e.charm) m.charm += e.charm;
    if (e.curse) m.curse = Math.max(m.curse, e.curse);
    const first = this.casts === 1 && this.relics.has("horloge");
    if (e.dmg) {
      // A critical spell doubles all its hits.
      let crit = false;
      if (this.crit > 0) {
        this.crit--;
        crit = true;
      } else if (this.relics.has("trefle") && this.rng.chance(0.15)) crit = true;
      for (let h = 0; h < (e.hits ?? 1); h++) {
        let base = e.dmg + this.bless + (this.relics.has("phylactere") ? 1 : 0);
        if (spell.element === "physique" && this.relics.has("pierre")) base += 1;
        if (spell.element === "lumiere" && this.relics.has("chapelet")) base += 3;
        this.damageMonster(base, spell.element, ev, { pierce: e.pierce, crit, source: spell.id, hit: h });
        if (m.state === "mort") break;
      }
    }
    if (m.state === "mort") return;
    if (e.burn) {
      m.burn = Math.max(m.burn, e.burn * (this.relics.has("braise") ? 2 : 1));
      ev.push({ type: "statut", status: "brulure" });
    }
    if (e.poison) {
      m.poison += e.poison;
      ev.push({ type: "statut", status: "poison" });
    }
    const freeze = e.freeze ? e.freeze + (this.relics.has("givre") ? 2 : 0) : 0;
    const stun = (e.stun ?? 0) + (first ? 2 : 0);
    if (freeze || stun) {
      // Freezing or stunning stops the attack being prepared.
      if (m.state === "prepa" || m.state === "serie") {
        ev.push({ type: "interrompu", move: m.move });
        m.state = "repos";
        m.move = null;
        m.zones = [];
        m.timer = 0.6;
      }
      if (freeze) {
        m.freeze = Math.max(m.freeze, freeze);
        ev.push({ type: "statut", status: "gel" });
      }
      if (stun) {
        m.stun = Math.max(m.stun, stun);
        ev.push({ type: "statut", status: "etourdi" });
      }
    }
  }

  heal(amount, ev) {
    const before = this.player.hp;
    this.player.hp = Math.min(this.player.maxHp, this.player.hp + amount);
    ev.push({ type: "soin", amount: this.player.hp - before });
  }

  damageMonster(base, element, ev, { pierce = false, crit = false, source = null, hit = 0 } = {}) {
    const m = this.m;
    if (m.state === "mort" || m.state === "transition") return 0;
    let mult = 1;
    const weak = m.def.weak?.includes(element);
    const resist = m.def.resist?.includes(element);
    if (weak) mult *= 2;
    if (resist) mult *= 0.5;
    if (m.def.undead && this.relics.has("ail")) mult *= 1.5;
    if (m.curse > 0) mult *= 1.5;
    if (this.relics.has("masque")) mult *= 1.5;
    if (crit) mult *= 2;
    const raw = Math.round(base * mult);
    const amount = Math.max(0, raw - (pierce ? 0 : m.armor));
    m.hp = Math.max(0, m.hp - amount);
    ev.push({ type: "degats", amount, element, crit, weak, resist, blocked: amount === 0 && raw > 0, source, hit });
    if (m.hp <= 0) this.kill(ev);
    else this.checkPhase(ev);
    return amount;
  }

  checkPhase(ev) {
    const m = this.m;
    const phases = m.def.phases ?? [];
    const next = phases[m.phase];
    if (next && m.hp / m.maxHp <= next.at) {
      m.phase++;
      m.moves = next.moves;
      m.speed *= next.speed ?? 1;
      // The boss roars: the attack under way stops.
      m.state = "repos";
      m.move = null;
      m.zones = [];
      m.timer = 2;
      ev.push({ type: "phase", text: next.text });
    }
  }

  kill(ev) {
    const m = this.m;
    m.state = "mort";
    m.timer = 1.4;
    m.move = null;
    m.zones = [];
    ev.push({ type: "mort", monster: m });
    if (this.relics.has("calice")) this.heal(1, ev);
  }

  // ---------- for drawing ----------

  // What the monster is doing, for the scene and the mirror.
  intent() {
    const m = this.m;
    if (!m.move || !["prepa", "serie", "maintien"].includes(m.state)) return null;
    const hidden = m.affixes.includes("sournois") && m.state === "prepa" && m.timer > m.total * 0.6;
    return {
      move: m.move,
      state: m.state,
      zone: hidden ? null : m.zones[m.hit] ?? null,
      upcoming: m.zones.slice(m.hit + 1),
      progress: 1 - m.timer / m.total,
      left: m.timer,
      mimic: m.mimic,
      failed: m.failed,
    };
  }

  get affixes() {
    return this.m.affixes.map((a) => AFFIX[a]);
  }
}
