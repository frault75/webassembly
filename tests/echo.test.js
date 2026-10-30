import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { memoryFlags } from './wasm.js';
import { THEMES, PERKS, PAGES, CREATURES, STEP_SOUND } from '../demo/echo/data.js';
import { Engine, EV, HUD, PERK, BTN } from '../demo/echo/engine.js';

// demo/echo/ (Écho): a horror game seen only through sound; the maze, the sound rays and the creatures are Rust compiled to WebAssembly.
const dir = new URL('../demo/echo/', import.meta.url);
const bytes = readFileSync(new URL('echo.wasm', dir));
const fresh = () => new Engine(new WebAssembly.Instance(new WebAssembly.Module(bytes), {}).exports);
const ones = () => new Array(16).fill(1);

function level(seed, depth, perks = ones()) {
  const e = fresh();
  e.init(seed, depth, perks, false);
  e.step(0);
  return e;
}

// Runs the world for some seconds with the same input every frame; collects the events.
function run(e, seconds, input = [0, 0, 0, 0, 0, 0], each) {
  const seen = {};
  for (let t = 0; t < seconds; t += 1 / 60) {
    e.input(...input);
    const ev = e.step(1 / 60);
    for (let i = 0; i < ev.length; i += 6) seen[ev[i]] = (seen[ev[i]] ?? 0) + 1;
    if (each) each(e, ev);
  }
  return seen;
}

test('echo/ ships its page, its modules, its fonts, its engine and its synthesizer', () => {
  for (const f of ['index.html', 'main.js', 'engine.js', 'render.js', 'data.js', 'echo.wasm', 'audio/audio.js', 'audio/worklet.js', 'audio/synth.wasm', 'audio/synth-nosimd.wasm', 'polices/cormorant.woff2', 'polices/cormorant-italique.woff2', 'polices/manrope.woff2', 'LICENCES.txt', 'rust/engine/Cargo.toml', 'rust/engine/build.sh', 'rust/synth/Cargo.toml']) {
    assert.ok(statSync(new URL(f, dir)).size > 0, `echo/${f} missing`);
  }
  assert.match(readFileSync(new URL('index.html', dir), 'utf8'), /<script type="module" src="main\.js">/);
});

test('every WebAssembly module uses a plain 32-bit memory that iOS accepts', () => {
  assert.equal(memoryFlags(bytes), 0);
  assert.equal(memoryFlags(readFileSync(new URL('audio/synth.wasm', dir))), 0);
  assert.equal(memoryFlags(readFileSync(new URL('audio/synth-nosimd.wasm', dir))), 0);
});

test('the words of the game: five depths, twelve gifts that change something, 24 pages, four creatures', () => {
  assert.equal(THEMES.length, 5);
  assert.equal(PERKS.length, 12);
  assert.equal(PAGES.length, 24);
  assert.equal(CREATURES.length, 4);
  assert.ok(STEP_SOUND.length >= 6);
  for (const p of PERKS) {
    const v = ones();
    const s = { stones: 3 };
    p.apply(v, s);
    assert.ok(v.some((x) => x !== 1) || s.stones !== 3, `${p.name} changes nothing`);
    assert.ok(p.name && p.text.length > 15 && p.g && p.c);
  }
  for (const t of PAGES) assert.ok(t.length > 30);
});

test('every maze is open from the spawn to the way out and to every seal, the same for the same seed', () => {
  for (const seed of [1, 7, 42, 1234, 99991]) {
    for (let depth = 0; depth < 8; depth++) {
      const e = level(seed, depth);
      // A copy: walkable() grows the memory, which empties the views on it.
      const h = [...e.hud()];
      const [x, z] = [h[HUD.x], h[HUD.z]];
      assert.equal(e.w.level_open(x, z), 1, `spawn in the rock (seed ${seed}, depth ${depth})`);
      const toExit = e.w.path_length(x, z, h[HUD.exitX], h[HUD.exitZ]);
      assert.ok(Number.isFinite(toExit) && toExit > 15, `no way out (seed ${seed}, depth ${depth}): ${toExit}`);
      // And on foot, around the furniture: nothing blocks a doorway or hides a seal.
      assert.equal(e.w.walkable(x, z, h[HUD.exitX], h[HUD.exitZ]), 1, `the way out is blocked (seed ${seed}, depth ${depth})`);
      const need = h[HUD.sealsNeed];
      assert.ok(need >= 1 && need <= 4);
      for (let i = 0; i < need; i++) {
        const d = e.w.path_length(x, z, e.w.seal_pos(i, 0), e.w.seal_pos(i, 1));
        assert.ok(Number.isFinite(d), `seal ${i} walled in (seed ${seed}, depth ${depth})`);
        assert.equal(e.w.walkable(x, z, e.w.seal_pos(i, 0), e.w.seal_pos(i, 1)), 1, `seal ${i} out of reach (seed ${seed}, depth ${depth})`);
      }
      assert.ok(h[HUD.creatures] >= 1 && h[HUD.creatures] <= 8);
      assert.ok(h[HUD.size] >= 40 && h[HUD.size] <= 110);
      // Deeper is bigger.
      if (depth === 7) assert.ok(h[HUD.size] > level(seed, 0).hud()[HUD.size]);
    }
  }
  const a = level(5, 2).hud();
  const b = level(5, 2).hud();
  const c = level(6, 2).hud();
  assert.deepEqual([...a.slice(0, 34)], [...b.slice(0, 34)]);
  assert.ok(a[HUD.exitX] !== c[HUD.exitX] || a[HUD.exitZ] !== c[HUD.exitZ], 'another seed, another maze');
});

test('the same seed and the same hands give the same descent', () => {
  const go = () => {
    const e = level(77, 3);
    run(e, 6, [0.2, 0.8, 0.01, 0, 0, BTN.RUN], (e2, ev) => {});
    e.input(0, 0, 0, 0, BTN.CLAP, 0);
    run(e, 3);
    return [...e.hud().slice(0, 34)];
  };
  assert.deepEqual(go(), go());
});

test('a clap sends thousands of rays: the points lie on the walls, and the edges come out as lines', () => {
  const e = level(11, 0);
  run(e, 1.5);
  e.input(0, 0, 0, 0, BTN.CLAP, 0);
  let spans = 0;
  const seen = run(e, 1.2, [0, 0, 0, 0, 0, 0], () => (spans += e.w.spans_count()));
  assert.equal(seen[EV.CLAP], 1);
  assert.ok(spans > 0);
  const h = e.hud();
  const { data } = e.points();
  let alive = 0;
  let lines = 0;
  let stray = 0;
  for (let i = 0; i < e.capacity; i++) {
    const o = i * 6;
    const life = data[o + 4];
    if (life <= 0 || h[HUD.time] - data[o + 3] > life) continue;
    alive++;
    if (Math.floor(data[o + 5]) >= 64) lines++;
    const [x, y, z] = [data[o], data[o + 1], data[o + 2]];
    // On a surface: an open cell, or right at its edge (walls lie on cell boundaries).
    const open = [[0, 0], [0.06, 0], [-0.06, 0], [0, 0.06], [0, -0.06]].some(([dx, dz]) => e.w.level_open(x + dx, z + dz));
    if (!open || y < -0.05 || y > 6) stray++;
  }
  assert.ok(alive > 20000, `only ${alive} points`);
  assert.ok(lines > alive * 0.1, `only ${lines} points on edges out of ${alive}`);
  assert.ok(stray < alive * 0.002, `${stray} points inside the rock`);
});

test('the blind ones hear: a loud sound close by brings them, a whisper far away does not', () => {
  const e = level(21, 2);
  const c = e.creatures();
  const [x, z] = [c[0], c[2]];
  assert.equal(e.w.creature_state(0), 0, 'it should start wandering');
  // A faint sound across the maze.
  const h = e.hud();
  e.w.test_noise(h[HUD.x], 0.2, h[HUD.z], 1);
  assert.equal(e.w.creature_state(0), 0);
  // A loud one right beside it: it hunts.
  e.w.test_noise(x + 1, 1, z, 20);
  assert.equal(e.w.creature_state(0), 3);
  // And it goes there.
  const before = Math.hypot(c[0] - (x + 1), c[2] - z);
  run(e, 0.6);
  const after = e.creatures();
  assert.ok(Math.hypot(after[0] - (x + 1), after[2] - z) <= before + 0.05);
});

test('running is loud, creeping is quiet', () => {
  const steps = (held, mz) => {
    const e = level(3, 0);
    let loud = 0;
    let n = 0;
    run(e, 4, [0, mz, 0, 0, 0, held], (_, ev) => {
      for (let i = 0; i < ev.length; i += 6) if (ev[i] === EV.STEP) (loud += ev[i + 5]), n++;
    });
    return { n, loud: loud / Math.max(1, n) };
  };
  const creep = steps(BTN.SNEAK, 1);
  const runs = steps(BTN.RUN, 1);
  assert.ok(creep.n > 0 && runs.n > 0);
  assert.ok(runs.loud > creep.loud * 3, `run ${runs.loud} vs creep ${creep.loud}`);
});

test('a sound behind a wall seems farther than one in plain air', () => {
  const e = level(8, 1);
  const h = e.hud();
  const [x, z] = [h[HUD.x], h[HUD.z]];
  let behind = null;
  for (let r = 3; r < 20 && !behind; r += 1) {
    for (let a = 0; a < Math.PI * 2; a += 0.2) {
      const [sx, sz] = [x + Math.sin(a) * r, z + Math.cos(a) * r];
      if (!e.w.level_open(sx, sz)) continue;
      const d = e.hearDist(sx, 1.5, sz);
      if (d > Math.hypot(sx - x, sz - z, 1.5 - h[HUD.eye]) + 2) {
        behind = d;
        break;
      }
    }
  }
  assert.ok(behind, 'no sound around a corner sounded farther');
});

test('a level: the door stays shut until every seal is taken, then the way out ends it', () => {
  const e = level(13, 1);
  const h = e.hud();
  const [ex, ez] = [h[HUD.exitX], h[HUD.exitZ]];
  e.w.place_player(ex, ez);
  let seen = run(e, 0.3);
  assert.equal(seen[EV.EXIT_LOCKED], 1);
  assert.equal(e.hud()[HUD.state], 0);
  const need = e.hud()[HUD.sealsNeed];
  seen = {};
  for (let i = 0; i < need; i++) {
    e.w.place_player(e.w.seal_pos(i, 0), e.w.seal_pos(i, 1));
    const s = run(e, 0.2);
    for (const k in s) seen[k] = (seen[k] ?? 0) + s[k];
  }
  assert.equal(seen[EV.SEAL], need);
  assert.equal(seen[EV.EXIT_OPEN], 1);
  assert.equal(e.hud()[HUD.exitOpen], 1);
  e.w.place_player(ex, ez);
  seen = run(e, 0.3);
  assert.equal(seen[EV.LEVEL_DONE], 1);
  assert.equal(e.hud()[HUD.state], 2);
});

test('one that was only wandering feels you first and freezes: time to slip away', () => {
  const e = level(17, 0);
  const c = e.creatures();
  e.w.place_player(c[0] + 1.2, c[2]);
  const seen = run(e, 0.5);
  assert.equal(seen[EV.SENSE], 1);
  assert.equal(seen[EV.GRAB], undefined);
  assert.equal(e.w.creature_state(0), 1, 'it should stand and listen');
  // Stay there, and it comes to feel where the air moved.
  const later = run(e, 4);
  assert.equal(later[EV.GRAB], 1);
});

// A creature that has heard you, and you right against it.
function cornered(perks) {
  const e = level(17, 0, perks);
  const c = e.creatures();
  e.w.test_noise(c[0] + 0.2, 1, c[2], 20);
  e.w.place_player(c[0] + 0.2, c[2]);
  return e;
}

test('caught: the grab ends the descent, unless a second breath saves you once', () => {
  const caught = cornered(ones());
  let seen = run(caught, 0.3);
  assert.equal(seen[EV.GRAB], 1);
  assert.equal(caught.hud()[HUD.state], 1);
  const perks = ones();
  PERKS.find((p) => p.name === 'Second souffle').apply(perks, { stones: 3 });
  const saved = cornered(perks);
  assert.equal(saved.hud()[HUD.chances], 1);
  seen = run(saved, 0.3);
  assert.equal(seen[EV.SURVIVE], 1);
  assert.equal(saved.hud()[HUD.state], 0);
  assert.equal(saved.hud()[HUD.chances], 0);
});

test('stones fly, land with a sound the creatures hear, and can be picked up again', () => {
  const e = level(4, 0);
  const s0 = e.hud()[HUD.stones];
  e.input(0, 0, 0, -0.2, BTN.THROW, 0);
  const seen = run(e, 2.5);
  assert.equal(seen[EV.THROW], 1);
  assert.ok(seen[EV.IMPACT] >= 1, 'the stone never landed');
  // One fewer, unless a pebble was picked up on the way.
  assert.equal(e.hud()[HUD.stones], s0 - 1 + (seen[EV.PEBBLE] ?? 0));
  const p = PERKS.find((q) => q.name === 'Poches profondes');
  const v = ones();
  p.apply(v, { stones: 3 });
  v[PERK.startStones] = 6;
  assert.equal(level(4, 0, v).hud()[HUD.maxStones], 6);
});
