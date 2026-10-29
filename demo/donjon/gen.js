// The procedural part: each floor's map, and what waits in each room. Every
// choice comes from a generator seeded by (run seed, floor, room), so a saved
// run, or the daily dungeon, comes out the same every time.

import { Rng, hash } from "./rng.js";
import { ROWS, FLOORS, MONSTERS, MONSTER, AFFIXES, SPELLS, RELICS, EVENTS, BOSS_TROPHY, biomeOf } from "./data.js";

const COLS = 5;

// ---------- the map ----------

// A floor: rows of rooms from the bottom (row 0) to the boss (row ROWS).
// Paths go up one row at a time, to the room above or next to it, and never cross.
export function makeMap(seed, floor) {
  const rng = new Rng(hash(seed, "carte", floor));
  const edges = new Set(); // "r,c>c2"
  const used = new Set(); // "r,c"
  const paths = rng.int(3, 4);
  const starts = rng.sample([0, 1, 2, 3, 4], Math.min(paths, 4));
  for (let p = 0; p < paths; p++) {
    let c = starts[p % starts.length];
    used.add(`0,${c}`);
    for (let r = 1; r < ROWS; r++) {
      const options = rng.shuffle([c - 1, c, c + 1].filter((x) => x >= 0 && x < COLS));
      // Never cross an existing path: a step to the right is blocked by a step left from the next column.
      const next = options.find((n) => !(n > c && edges.has(`${r - 1},${c + 1}>${c}`)) && !(n < c && edges.has(`${r - 1},${c - 1}>${c}`))) ?? c;
      edges.add(`${r - 1},${c}>${next}`);
      used.add(`${r},${next}`);
      c = next;
    }
  }
  const rows = [];
  for (let r = 0; r < ROWS; r++) {
    const row = [];
    for (let c = 0; c < COLS; c++) if (used.has(`${r},${c}`)) row.push({ id: `${r}-${c}`, row: r, col: c, next: [] });
    rows.push(row);
  }
  for (const e of edges) {
    const [, r, c, n] = /(\d+),(\d+)>(\d+)/.exec(e).map(Number);
    rows[r].find((x) => x.col === c).next.push(`${r + 1}-${n}`);
  }
  for (const row of rows) for (const room of row) room.next.sort();
  const boss = { id: `${ROWS}-2`, row: ROWS, col: 2, next: [], type: "boss" };
  for (const room of rows[ROWS - 1]) room.next = [boss.id];
  rows.push([boss]);
  assignTypes(rows, rng);
  return { floor, rows };
}

// Room types: the first row fights, the middle row holds treasure, the last
// rest; elsewhere a weighted draw, with no two special rooms in a row on a path.
function assignTypes(rows, rng) {
  const parents = new Map();
  for (const room of rows.flat()) for (const n of room.next) (parents.get(n) ?? parents.set(n, []).get(n)).push(room);
  const special = new Set(["elite", "marchand", "camp", "tresor", "epreuve"]);
  for (let r = 0; r < ROWS; r++) {
    for (const room of rows[r]) {
      if (r === 0) room.type = "combat";
      else if (r === 3) room.type = "tresor";
      else if (r === ROWS - 1) room.type = "camp";
      else {
        const weights = [
          ["combat", 44],
          ["mystere", 24],
          ["epreuve", 12],
          ["elite", r >= 2 ? 16 : 0],
          ["marchand", r >= 2 ? 10 : 0],
          ["camp", r === 4 ? 6 : 0],
        ].filter(([type, w]) => w > 0 && !(special.has(type) && (parents.get(room.id) ?? []).some((p) => p.type === type)));
        room.type = rng.weighted(weights);
      }
    }
  }
  // Every floor has a shop and an elite somewhere: an ordinary room of rows 2 or 4
  // becomes one, or failing that any room of those rows not already needed.
  for (const type of ["marchand", "elite"]) {
    if (rows.flat().some((r) => r.type === type)) continue;
    const middle = [...rows[2], ...rows[4]];
    const ordinary = middle.filter((r) => r.type === "combat" || r.type === "mystere");
    const other = type === "marchand" ? "elite" : "marchand";
    const pool = ordinary.length ? ordinary : middle.filter((r) => r.type !== other || rows.flat().filter((x) => x.type === other).length > 1);
    rng.pick(pool).type = type;
  }
}

export function findRoom(map, id) {
  for (const row of map.rows) for (const room of row) if (room.id === id) return room;
  return null;
}

// The rooms the player may enter next.
export function nextRooms(map, at) {
  if (!at) return map.rows[0];
  return (findRoom(map, at)?.next ?? []).map((id) => findRoom(map, id));
}

// ---------- monsters ----------

// Monsters are tuned for their own floor. Below the third floor (the endless
// mode) the biomes come back, stronger each time: life is brought up to the
// Abysses' level and grows, blows hit harder, attacks come faster.
const DEEP_LIFE = [2.3, 1.6, 1];
const DEEP_DMG = [1, 1, 0];

export function scaling(floor, biome = biomeOf(floor)) {
  if (floor < FLOORS) return { hp: 1, dmg: 0, speed: 1 };
  const deep = floor - FLOORS + 1;
  return { hp: DEEP_LIFE[biome] * (1 + 0.3 * deep), dmg: DEEP_DMG[biome] + Math.floor((deep - 1) / 2), speed: 1 / Math.max(0.7, 0.92 ** deep) };
}

// A monster ready to fight: its definition, life and traits.
export function makeMonster(def, floor, { affix = null } = {}) {
  const s = def.biome < 0 ? { hp: 1 + 0.7 * floor, dmg: Math.floor(floor / 2), speed: 1 } : scaling(floor, def.biome);
  const m = {
    id: def.id,
    def,
    name: def.name,
    maxHp: Math.round(def.hp * (def.id === "rat_tuto" ? 1 : s.hp)),
    armor: def.armor ?? 0,
    dmgBonus: s.dmg,
    speed: s.speed, // more than 1: faster
    affixes: affix ? [affix] : [],
  };
  for (const a of m.affixes) {
    if (a === "enrage") m.dmgBonus += 1;
    if (a === "rapide") m.speed *= 1.25;
    if (a === "blinde") m.armor += 2;
    if (a === "geant") m.maxHp = Math.round(m.maxHp * 1.5);
  }
  m.hp = m.maxHp;
  return m;
}

// What fights in a combat or elite room.
export function encounter(seed, floor, roomId, type) {
  const rng = new Rng(hash(seed, "salle", floor, roomId));
  const biome = biomeOf(floor);
  const deep = floor >= FLOORS;
  if (type === "boss") {
    const def = MONSTERS.find((m) => m.biome === biome && m.tier === "boss");
    return [makeMonster(def, floor, { affix: deep ? rng.pick(AFFIXES).id : null })];
  }
  const tier = type === "elite" ? "elite" : "normal";
  const pool = MONSTERS.filter((m) => m.biome === biome && m.tier === tier);
  const def = rng.pick(pool);
  let affix = null;
  if (tier === "elite" || deep) affix = rng.pick(AFFIXES).id;
  else if (floor >= 1 && rng.chance(0.25)) affix = rng.pick(AFFIXES).id;
  const list = [makeMonster(def, floor, { affix })];
  // Small monsters sometimes come in pairs, one after the other.
  if (tier === "normal" && def.hp <= 12 && rng.chance(0.4)) list.push(makeMonster(rng.pick(pool.filter((m) => m.hp <= 15)), floor));
  return list;
}

export const tutorialMonster = () => [makeMonster(MONSTER.rat_tuto, 0)];
export const mimicMonster = (floor) => [makeMonster(MONSTER.mimique, floor)];

// ---------- rewards ----------

const packOk = (item, unlocked) => item.pack === "base" || unlocked.has(item.pack);

// Spells offered after a fight: rare ones more often after elites and bosses.
export function spellChoices(rng, unlocked, count = 3, { rareChance = 0.15 } = {}) {
  const pool = SPELLS.filter((s) => s.rarity !== "depart" && packOk(s, unlocked));
  const out = [];
  const tries = 50;
  for (let i = 0; i < tries && out.length < count; i++) {
    const rare = rng.chance(rareChance);
    const options = pool.filter((s) => (rare ? s.rarity === "rare" : s.rarity !== "rare") && !out.includes(s.id));
    const any = options.length ? options : pool.filter((s) => !out.includes(s.id));
    if (!any.length) break;
    out.push(rng.pick(any).id);
  }
  return out;
}

export function relicChoice(rng, unlocked, owned) {
  const pool = RELICS.filter((r) => r.pack !== "boss" && packOk(r, unlocked) && !owned.includes(r.id));
  return pool.length ? rng.pick(pool).id : null;
}

export const bossTrophy = (bossId) => BOSS_TROPHY[bossId] ?? null;

// The event of a "?" room.
export function eventFor(seed, floor, roomId, seen = []) {
  const rng = new Rng(hash(seed, "mystere", floor, roomId));
  const fresh = EVENTS.filter((e) => !seen.includes(e.id));
  return rng.pick(fresh.length ? fresh : EVENTS).id;
}

// Gold for a won fight.
export function goldFor(type, floor, rng) {
  const base = type === "boss" ? 70 : type === "elite" ? 32 : 12;
  return Math.round((base + rng.int(0, base / 2)) * (1 + 0.25 * floor));
}

// A shop: spells, relics, and services, priced by floor.
export function shopFor(seed, floor, roomId, unlocked, owned) {
  const rng = new Rng(hash(seed, "marchand", floor, roomId));
  const spells = spellChoices(rng, unlocked, 3, { rareChance: 0.3 });
  const relics = [];
  for (let i = 0; i < 2; i++) {
    const r = relicChoice(rng, unlocked, [...owned, ...relics]);
    if (r) relics.push(r);
  }
  const k = 1 + 0.15 * floor;
  return {
    items: [
      ...spells.map((id) => ({ kind: "sort", id, price: Math.round((SPELLS.find((s) => s.id === id).rarity === "rare" ? 90 : 50) * k + rng.int(-5, 5)) })),
      ...relics.map((id) => ({ kind: "relique", id, price: Math.round(120 * k + rng.int(-10, 10)) })),
      { kind: "soin", price: Math.round(35 * k) },
      { kind: "oubli", price: Math.round(60 * k) },
    ],
  };
}
