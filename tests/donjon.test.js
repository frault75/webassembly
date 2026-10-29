import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { Rng, hash, seedCode } from '../demo/donjon/rng.js';
import * as gen from '../demo/donjon/gen.js';
import { ROWS, FLOORS, SPELLS, SPELL, ELEMENTS, RELICS, RELIC, BOSS_TROPHY, MONSTERS, MONSTER, EVENTS, RIDDLES, UPGRADES, AFFIXES, STARTING_DECK, spellText } from '../demo/donjon/data.js';
import { ACTIONS, analyzeColors, fingerCount, handAnswer, emptyFrame, COLOR_MIN } from '../demo/donjon/actions.js';
import { Combat, ZONES, inZone } from '../demo/donjon/combat.js';
import { makeChallenge } from '../demo/donjon/defis.js';
import { OBJECTS } from '../demo/duel/jeux/objets.js';

// demo/donjon/ (Le Donjon): a roguelite played with the face and the hands.
const dir = new URL('../demo/donjon/', import.meta.url);

test('donjon/ ships its page, its modules, its fonts and the models it loads', () => {
  for (const f of ['index.html', 'app.js', 'audio.js', 'actions.js', 'combat.js', 'data.js', 'defis.js', 'gen.js', 'rafale.js', 'rng.js', 'save.js', 'scene.js', 'senses.js', 'polices/cinzel.woff2', 'polices/cinzel-decorative-900.woff2', 'polices/alegreya-sans-500.woff2', 'polices/alegreya-sans-800.woff2']) {
    assert.ok(statSync(new URL(f, dir)).size > 0, `donjon/${f} missing`);
  }
  // The face and hand models live with Duel IA's, in the shared MediaPipe loader.
  const vision = readFileSync(new URL('../duel/core/vision.js', dir), 'utf8');
  for (const key of ['expressions', 'gestes', 'objets', 'images']) assert.match(vision, new RegExp(`\\n  ${key}: \\{`), `vision.js has no "${key}" model`);
  const page = readFileSync(new URL('index.html', dir), 'utf8');
  assert.match(page, /<script type="module" src="\.\/app\.js">/);
});

test('a seed always gives the same numbers, and a short code', () => {
  const a = new Rng(42);
  const b = new Rng(42);
  for (let i = 0; i < 100; i++) assert.equal(a.next(), b.next());
  assert.notEqual(new Rng(1).next(), new Rng(2).next());
  assert.equal(hash('a', 1), hash('a', 1));
  assert.match(seedCode(123456789), /^[A-Z2-9]{5}$/);
});

test('every floor map is a climb with no dead end, no crossing path, and the rooms it promises', () => {
  for (let seed = 1; seed <= 300; seed++) {
    for (let floor = 0; floor < 5; floor++) {
      const map = gen.makeMap(seed, floor);
      assert.deepEqual(gen.makeMap(seed, floor), map, 'the same seed must give the same map');
      assert.equal(map.rows.length, ROWS + 1);
      const rooms = map.rows.flat();
      const parents = new Map();
      for (const room of rooms) for (const n of room.next) parents.set(n, (parents.get(n) ?? 0) + 1);
      for (const room of rooms) {
        if (room.type !== 'boss') assert.ok(room.next.length > 0, `room ${room.id} leads nowhere (seed ${seed})`);
        if (room.row > 0) assert.ok(parents.get(room.id) > 0, `room ${room.id} cannot be reached (seed ${seed})`);
        for (const n of room.next) {
          const to = gen.findRoom(map, n);
          assert.equal(to.row, room.row + 1);
          if (to.type !== 'boss') assert.ok(Math.abs(to.col - room.col) <= 1);
        }
      }
      // No two paths cross: a step right from c and a step left from c+1 in the same row.
      for (const room of rooms) {
        for (const n of room.next) {
          const to = gen.findRoom(map, n);
          if (to.type === 'boss' || to.col !== room.col + 1) continue;
          const right = map.rows[room.row].find((r) => r.col === room.col + 1);
          assert.ok(!right?.next.includes(`${room.row + 1}-${room.col}`), `paths cross above ${room.id} (seed ${seed})`);
        }
      }
      assert.ok(map.rows[0].every((r) => r.type === 'combat'));
      assert.ok(map.rows[3].every((r) => r.type === 'tresor'));
      assert.ok(map.rows[ROWS - 1].every((r) => r.type === 'camp'));
      assert.equal(map.rows[ROWS][0].type, 'boss');
      assert.ok(rooms.some((r) => r.type === 'marchand'), `no shop (seed ${seed}, floor ${floor})`);
      assert.ok(rooms.some((r) => r.type === 'elite'), `no elite (seed ${seed}, floor ${floor})`);
    }
  }
});

test('the content holds together', () => {
  const packs = new Set(['base', ...UPGRADES.map((u) => u.id)]);
  for (const s of SPELLS) {
    assert.ok(ACTIONS[s.action], `${s.id}: unknown action ${s.action}`);
    assert.ok(ELEMENTS[s.element], `${s.id}: unknown element ${s.element}`);
    assert.ok(packs.has(s.pack), `${s.id}: unknown pack ${s.pack}`);
    assert.equal(s.levels.length, 2, `${s.id}: a spell has a level and an improved level`);
    assert.ok(spellText(s, 0) && spellText(s, 1) !== spellText(s, 0), `${s.id}: the improved spell must read differently`);
  }
  for (const id of STARTING_DECK) assert.equal(SPELL[id]?.pack, 'base');
  assert.equal(new Set(SPELLS.map((s) => s.id)).size, SPELLS.length);
  for (const r of RELICS) assert.ok(r.pack === 'boss' || packs.has(r.pack), `${r.id}: unknown pack`);
  for (const [boss, relic] of Object.entries(BOSS_TROPHY)) {
    assert.equal(MONSTER[boss]?.tier, 'boss');
    assert.equal(RELIC[relic]?.pack, 'boss');
  }
  const KINDS = new Set(['frappe', 'serie', 'regard', 'soleil', 'rire', 'imite', 'soin', 'charge', 'garde']);
  const ZONE_WORDS = new Set(['lr', 'opp', ...Object.keys(ZONES)]);
  for (const m of MONSTERS) {
    const moves = [...m.moves, ...(m.phases ?? []).flatMap((p) => p.moves)];
    for (const mv of moves) {
      assert.ok(KINDS.has(mv.kind), `${m.id}: unknown move ${mv.kind}`);
      for (const z of mv.zones ?? (mv.zone ? [mv.zone] : [])) assert.ok(ZONE_WORDS.has(z), `${m.id}: unknown zone ${z}`);
      assert.ok(mv.windup > 0.9, `${m.id}: ${mv.name} gives no time to react`);
    }
    for (const e of [...(m.weak ?? []), ...(m.resist ?? [])]) assert.ok(ELEMENTS[e], `${m.id}: unknown element ${e}`);
    assert.ok(m.lore, `${m.id} has no line in the bestiary`);
  }
  for (const biome of [0, 1, 2]) {
    const of = (tier) => MONSTERS.filter((m) => m.biome === biome && m.tier === tier).length;
    assert.ok(of('normal') >= 5 && of('elite') >= 2 && of('boss') === 1, `biome ${biome} lacks monsters`);
  }
  const names = new Set(OBJECTS.map((o) => o.name));
  for (const name of Object.keys(RIDDLES)) assert.ok(names.has(name), `riddle for "${name}", which the hunt does not know`);
  const TESTS = new Set(['objet', 'couleur', 'sourire', 'sequence', 'pont', 'pfc', 'action']);
  for (const ev of EVENTS) {
    assert.ok(ev.choices.length >= 2, `${ev.id}: an event needs a way out`);
    for (const c of ev.choices) {
      if (c.test) assert.ok(TESTS.has(c.test), `${ev.id}: unknown test ${c.test}`);
      for (const o of c.objects ?? []) assert.ok(RIDDLES[o], `${ev.id}: no riddle for ${o}`);
      if (c.action) assert.ok(ACTIONS[c.action]);
    }
  }
  for (const u of UPGRADES) assert.deepEqual([...u.costs].sort((a, b) => a - b), u.costs);
  assert.equal(new Set(AFFIXES.map((a) => a.id)).size, AFFIXES.length);
});

test('the actions read the camera as intended', () => {
  const f = emptyFrame();
  f.blend = { mouthSmileLeft: 0.9, mouthSmileRight: 0.85, eyeBlinkLeft: 0.1, eyeBlinkRight: 0.1 };
  assert.ok(ACTIONS.sourire.level(f) >= 1);
  assert.ok(ACTIONS.clin.level(f) < 1);
  f.blend = { eyeBlinkLeft: 0.8, eyeBlinkRight: 0.1 };
  assert.ok(ACTIONS.clin.level(f) >= 1, 'one eye shut is a wink');
  assert.ok(ACTIONS.yeux.level(f) < 1, 'one eye shut is not both');
  f.hands = [{ gesture: 'Victory', score: 0.8, fingers: 2 }];
  assert.ok(ACTIONS.victoire.level(f) >= 1);
  assert.ok(ACTIONS.poing.level(f) < 1);
  // Colours: a saturated patch counts, skin does not.
  const patch = (rgb, n = 100) => {
    const a = new Uint8ClampedArray(n * 4);
    for (let i = 0; i < n; i++) a.set([...rgb, 255], i * 4);
    return a;
  };
  assert.equal(analyzeColors(patch([210, 30, 35])).rouge, 1);
  assert.equal(analyzeColors(patch([40, 90, 210])).bleu, 1);
  assert.equal(analyzeColors(patch([60, 170, 70])).vert, 1);
  assert.equal(analyzeColors(patch([240, 210, 40])).jaune, 1);
  for (const skin of [[224, 172, 140], [198, 134, 66], [141, 85, 36], [200, 120, 90]]) {
    const c = analyzeColors(patch(skin));
    assert.ok(Math.max(c.rouge, c.jaune, c.vert, c.bleu) < COLOR_MIN, `skin ${skin} reads as a colour`);
  }
  // Answers with the hand.
  assert.equal(handAnswer({ hands: [{ gesture: 'Victory', score: 0.9, fingers: 2 }] }, true), 2);
  assert.equal(handAnswer({ hands: [{ gesture: 'Thumb_Up', score: 0.9, fingers: 1 }] }, false), 'oui');
  assert.equal(handAnswer({ hands: [{ gesture: 'Thumb_Up', score: 0.9, fingers: 1 }] }, true), 1);
  assert.equal(handAnswer({ hands: [{ gesture: 'Open_Palm', score: 0.9, fingers: 5 }] }, true), 'non');
  assert.equal(handAnswer({ hands: [{ gesture: 'None', score: 0.9, fingers: 3 }] }, true), 3);
  assert.equal(handAnswer({ hands: [{ gesture: 'Closed_Fist', score: 0.9, fingers: 0 }] }, true), null);
});

test('fingers are counted on a hand, thumb included', () => {
  // A flat hand pointing up: wrist at the bottom, fingers spread upward.
  const hand = (out) => {
    const p = Array.from({ length: 21 }, () => ({ x: 0.5, y: 0.8, z: 0 }));
    const base = [0.35, 0.45, 0.5, 0.55, 0.6];
    // thumb 1-4, index 5-8, middle 9-12, ring 13-16, pinky 17-20
    for (let f = 0; f < 5; f++) {
      for (let j = 0; j < 4; j++) {
        const i = 1 + f * 4 + j;
        const along = out[f] ? 0.6 - j * 0.12 : 0.6 - j * 0.03 + (j > 1 ? 0.05 : 0);
        p[i] = f === 0 ? { x: out[0] ? 0.42 - j * 0.06 : 0.45 + j * 0.01, y: 0.7 - j * (out[0] ? 0.03 : 0.02), z: 0 } : { x: base[f], y: along, z: 0 };
      }
    }
    p[0] = { x: 0.5, y: 0.8, z: 0 };
    return p;
  };
  assert.equal(fingerCount(hand([0, 1, 1, 0, 0])), 2);
  assert.equal(fingerCount(hand([0, 1, 1, 1, 1])), 4);
  assert.equal(fingerCount(hand([0, 0, 0, 0, 0])), 0);
});

// A fight played by a script: where the head is and what it does, each 1/30 s.
function fight(monsters, { player = { hp: 6, maxHp: 6, deck: STARTING_DECK.map((id) => ({ id, lvl: 0 })), relics: [] }, dodge = true, act = true, seconds = 120, seed = 3, extra = () => ({}) } = {}) {
  const c = new Combat({ monsters, player, rng: new Rng(seed) });
  let acting = null;
  let t = 0;
  for (; t < seconds && !c.over; t += 1 / 30) {
    const it = c.intent();
    let head = { x: 0.5, y: 0.42 };
    if (dodge && it?.zone) head = { gauche: { x: 0.85, y: 0.42 }, droite: { x: 0.15, y: 0.42 }, centre: { x: 0.12, y: 0.42 }, haut: { x: 0.5, y: 0.8 } }[it.zone];
    const levels = {};
    if (act) {
      const card = c.hand.find((x) => x?.armed);
      if (!acting && card) acting = { a: SPELL[card.id].action, t: 0 };
      if (acting) {
        levels[acting.a] = 2;
        acting.t += 1 / 30;
        if (acting.t > 0.5) acting = null;
      }
    }
    if (dodge && it?.move.kind === 'regard') levels.yeux = 2;
    if (dodge && it?.move.kind === 'imite') levels[it.mimic] = 2;
    Object.assign(levels, extra(c, t));
    c.update(1 / 30, { head, levels });
  }
  return { c, player, t };
}

test('a fight is won by casting and dodging, and lost standing still', () => {
  for (let seed = 1; seed <= 5; seed++) {
    const { c, player } = fight(gen.encounter(seed, 0, '1-1', 'combat'), { seed });
    assert.equal(c.over, 'win', `seed ${seed}: the fight should be won`);
    assert.equal(player.hp, 6, `seed ${seed}: a perfect dodger is never hit`);
    assert.ok(c.dodges > 0);
  }
  const still = fight(gen.encounter(1, 0, '1-1', 'boss'), { dodge: false, act: false, seconds: 200 });
  assert.equal(still.c.over, 'lose', 'a player who does nothing dies');
  assert.ok(still.c.hitsTaken > 0);
});

test('an action held does not cast twice: it must stop first', () => {
  const player = { hp: 6, maxHp: 6, deck: [{ id: 'epee', lvl: 0 }], relics: [] };
  const c = new Combat({ monsters: gen.encounter(1, 0, '1-1', 'boss'), player, rng: new Rng(1), handSize: 1 });
  for (let i = 0; i < 300; i++) c.update(1 / 30, { head: { x: 0.12, y: 0.9 }, levels: { poing: 2 } });
  assert.equal(c.casts, 0, 'a fist held from the start never casts');
  c.update(0.3, { head: { x: 0.12, y: 0.9 }, levels: {} });
  for (let i = 0; i < 300; i++) c.update(1 / 30, { head: { x: 0.12, y: 0.9 }, levels: { poing: 2 } });
  assert.equal(c.casts, 1, 'released then made again: one spell, and the next card waits for a new release');
});

test('the monsters\' tricks follow their rules', () => {
  const lone = (id, moveIndex = 0) => {
    const m = gen.makeMonster(MONSTER[id], MONSTER[id].biome);
    m.def = { ...m.def, moves: [m.def.moves[moveIndex]], idle: [0.5, 0.5] };
    return [m];
  };
  const quiet = { hp: 20, maxHp: 20, deck: [{ id: 'bouclier', lvl: 0 }], relics: [] };
  // Medusa's gaze: eyes shut, no harm; eyes open, hurt.
  let r = fight(lone('meduse', 0), { player: { ...quiet }, act: false, seconds: 10 });
  assert.equal(r.player.hp, 20);
  r = fight(lone('meduse', 0), { player: { ...quiet }, act: false, dodge: false, seconds: 10 });
  assert.ok(r.player.hp < 20);
  // The gargoyle's "soleil": a head that moves is hurt.
  r = fight(lone('gargouille', 0), { player: { ...quiet }, act: false, dodge: false, seconds: 10 });
  assert.equal(r.player.hp, 20, 'a head that stays put is safe');
  const moving = { hp: 20, maxHp: 20, deck: [{ id: 'bouclier', lvl: 0 }], relics: [] };
  const c = new Combat({ monsters: lone('gargouille', 0), player: moving, rng: new Rng(2) });
  for (let t = 0; t < 10; t += 1 / 30) c.update(1 / 30, { head: { x: 0.5 + 0.2 * Math.sin(t * 6), y: 0.42 }, levels: {} });
  assert.ok(moving.hp < 20, 'a head that moves during "soleil" is hurt');
  // The ghost's curse: smiling hurts.
  r = fight(lone('fantome', 1), { player: { ...quiet }, act: false, dodge: false, seconds: 10, extra: () => ({ sourire: 2 }) });
  assert.ok(r.player.hp < 20);
  r = fight(lone('fantome', 1), { player: { ...quiet }, act: false, dodge: false, seconds: 10 });
  assert.equal(r.player.hp, 20);
});

test('weakness, armour, piercing and stuns work as the cards say', () => {
  const run = (id, spell) => {
    const m = gen.makeMonster(MONSTER[id], MONSTER[id].biome);
    const player = { hp: 9, maxHp: 9, deck: [{ id: spell, lvl: 0 }], relics: [] };
    const c = new Combat({ monsters: [m], player, rng: new Rng(1), handSize: 1 });
    const ev = [];
    for (let t = 0; t < 2 && !c.casts; t += 1 / 30) ev.push(...c.update(1 / 30, { head: { x: 0.5, y: 0.9 }, levels: { [SPELL[spell].action]: t > 0.5 ? 2 : 0 } }));
    return ev.filter((e) => e.type === 'degats');
  };
  assert.equal(run('squelette', 'epee')[0].amount, 1, 'a sword (3) on a skeleton\'s armour (2) does 1');
  assert.equal(run('squelette', 'etincelle')[0].amount, 2, 'a spark goes through armour');
  assert.equal(run('gelee', 'epee')[0].amount, 2, 'the jelly resists swords (3 / 2, rounded)');
  // Stunning stops an attack being prepared.
  const m = gen.makeMonster(MONSTER.zombie, 1);
  const player = { hp: 9, maxHp: 9, deck: [{ id: 'rugissement', lvl: 0 }], relics: [] };
  const c = new Combat({ monsters: [m], player, rng: new Rng(4), handSize: 1 });
  let interrupted = false;
  for (let t = 0; t < 15 && !interrupted; t += 1 / 30) {
    const preparing = c.intent()?.state === 'prepa';
    const ev = c.update(1 / 30, { head: { x: 0.5, y: 0.42 }, levels: { bouche: preparing ? 2 : 0 } });
    interrupted = ev.some((e) => e.type === 'interrompu');
  }
  assert.ok(interrupted, 'a roar during a windup interrupts it');
});

test('bosses change phase as they weaken', () => {
  const boss = gen.encounter(9, 0, '6-2', 'boss');
  const { c } = fight(boss, { player: { hp: 99, maxHp: 99, deck: STARTING_DECK.map((id) => ({ id, lvl: 1 })), relics: [] }, seconds: 300 });
  assert.equal(c.over, 'win');
  assert.ok(c.m.phase >= 1, 'the Rat King called his swarm');
});

test('the camera challenges of the "?" rooms can be won and lost', () => {
  const rng = new Rng(5);
  const head = (x) => ({ x, y: 0.42 });
  // The bridge: following the band wins, standing aside loses.
  let ch = makeChallenge({ test: 'pont', seconds: 4 }, rng);
  let r = null;
  for (let t = 0; t < 6 && !r; t += 1 / 30) r = ch.update(1 / 30, emptyFrame(), head(ch.band().c));
  assert.equal(r, 'win');
  ch = makeChallenge({ test: 'pont', seconds: 4 }, rng);
  r = null;
  for (let t = 0; t < 6 && !r; t += 1 / 30) r = ch.update(1 / 30, emptyFrame(), head(ch.band().c > 0.5 ? 0.02 : 0.98));
  assert.equal(r, 'lose');
  // A smile held three seconds.
  ch = makeChallenge({ test: 'sourire', seconds: 3 }, rng);
  const smiling = { ...emptyFrame(), blend: { mouthSmileLeft: 0.9, mouthSmileRight: 0.9 } };
  r = null;
  for (let t = 0; t < 5 && !r; t += 1 / 30) r = ch.update(1 / 30, smiling);
  assert.equal(r, 'win');
  // An object: three sightings of the target.
  ch = makeChallenge({ test: 'objet', objects: ['une tasse'] }, rng);
  const cup = { ...emptyFrame(), objects: [{ boundingBox: {}, categories: [{ categoryName: 'cup', score: 0.8 }] }] };
  r = null;
  for (let i = 0; i < 5 && !r; i++) r = ch.update(0.1, cup);
  assert.equal(r, 'win');
  // A sequence fails when the player does nothing.
  ch = makeChallenge({ test: 'sequence', count: 3 }, rng);
  r = null;
  for (let t = 0; t < 8 && !r; t += 1 / 30) r = ch.update(1 / 30, emptyFrame());
  assert.equal(r, 'lose');
});

test('rewards and shops only offer what is unlocked', () => {
  const rng = new Rng(8);
  for (let i = 0; i < 200; i++) {
    for (const id of gen.spellChoices(rng, new Set(), 3, { rareChance: 0.5 })) assert.equal(SPELL[id].pack, 'base', `${id} is not unlocked yet`);
  }
  const shop = gen.shopFor(1, 0, '2-2', new Set(['couleurs']), []);
  for (const it of shop.items) {
    if (it.kind === 'sort') assert.ok(['base', 'couleurs'].includes(SPELL[it.id].pack));
    if (it.kind === 'relique') assert.equal(RELIC[it.id].pack, 'base');
    assert.ok(it.price > 0);
  }
  assert.ok(inZone({ x: 0.2, y: 0.5 }, 'gauche') && !inZone({ x: 0.8, y: 0.5 }, 'gauche'));
  assert.equal(FLOORS, 3);
});

test('micro-défis: a quick player clears them all, a still one runs out of candles', async () => {
  const { Rafale, DEFIS } = await import('../demo/donjon/rafale.js');
  const KINDS = new Set(['reach', 'keep', 'end']);
  for (const d of DEFIS) {
    assert.ok(KINDS.has(d.kind), `${d.id}: unknown kind`);
    assert.equal(d.text, d.text.toUpperCase(), `${d.id}: an order is shouted`);
    assert.ok(d.figure, `${d.id}: nothing to show in the room`);
  }
  // A player who does what each order says.
  const answer = (d, data, t) => {
    const f = emptyFrame();
    let head = { x: 0.5, y: 0.45 };
    f.blend = {};
    const hand = (gesture, fingers = 0) => f.hands.push({ gesture, score: 0.9, fingers });
    switch (d.id) {
      case 'sourire': f.blend.mouthSmileLeft = f.blend.mouthSmileRight = 0.9; break;
      case 'bouche': f.blend.jawOpen = 0.9; break;
      case 'bisou': f.blend.mouthPucker = 0.9; break;
      case 'clin': f.blend.eyeBlinkLeft = 0.9; break;
      case 'sourcils': f.blend.browInnerUp = 0.9; break;
      case 'yeux': f.blend.eyeBlinkLeft = f.blend.eyeBlinkRight = 0.9; break;
      case 'gauche': head = { x: 0.1, y: 0.45 }; break;
      case 'droite': head = { x: 0.9, y: 0.45 }; break;
      case 'baisse': head = { x: 0.5, y: 0.8 }; break;
      case 'piece': head = { ...data.coin }; break;
      case 'esquive': if (data.aim) head = { x: data.aim.x > 0.5 ? 0.1 : 0.9, y: 0.45 }; break;
      case 'cache': head = null; break;
      case 'oui': head = { x: 0.5, y: 0.45 + 0.08 * Math.sin(t * 10) }; break;
      case 'non': head = { x: 0.5 + 0.1 * Math.sin(t * 10), y: 0.45 }; break;
      case 'poing': hand('Closed_Fist'); break;
      case 'pouce': hand('Thumb_Up'); break;
      case 'victoire': hand('Victory', 2); break;
      case 'paume': hand('Open_Palm', 5); break;
      case 'index': hand('Pointing_Up', 1); break;
      case 'cornes': hand('ILoveYou', 3); break;
      case 'trois': hand('None', 3); break;
      case 'quatre': hand('None', 4); break;
      case 'rouge': case 'bleu': case 'vert': case 'jaune': f.colors = { rouge: 0, bleu: 0, vert: 0, jaune: 0, [d.id]: 0.6 }; break;
    }
    return { f, head };
  };
  const quick = new Rafale({ rng: new Rng(3), count: 40, colors: true });
  for (let t = 0; t < 400 && !quick.over; t += 1 / 30) {
    const c = quick.current;
    const { f, head } = c && quick.state === 'defi' ? answer(c.def, c.data, c.t) : { f: emptyFrame(), head: { x: 0.5, y: 0.45 } };
    for (const e of quick.update(1 / 30, f, head)) if (e.type === 'rate') assert.fail(`the order "${e.def.id}" was answered but failed`);
  }
  assert.ok(quick.over);
  assert.equal(quick.score, 40);
  assert.equal(quick.lives, 3);
  // Faster and faster, but never below two seconds.
  assert.ok(quick.duration >= 2 && quick.duration < 4);
  const still = new Rafale({ rng: new Rng(4), count: Infinity });
  for (let t = 0; t < 200 && !still.over; t += 1 / 30) still.update(1 / 30, emptyFrame(), { x: 0.5, y: 0.45 });
  assert.ok(still.over, 'a player who does nothing loses');
  assert.equal(still.lives, 0);
});
