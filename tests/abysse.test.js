import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { memoryFlags } from './wasm.js';
import { SPRITES } from '../demo/abysse/atlas.js';
import { ZONES, SPECIES, SUBS, UPGRADES, ITEMS, RELICS, CONTRACTS, scanReward } from '../demo/abysse/data.js';
import { Engine, EV, HUD, STAT, BTN } from '../demo/abysse/engine.js';

// demo/abysse/ (Abysse): an underwater roguelite whose cave and ocean are simulated by Rust compiled to WebAssembly.
const dir = new URL('../demo/abysse/', import.meta.url);
const bytes = readFileSync(new URL('abysse.wasm', dir));
const fresh = () => new Engine(new WebAssembly.Instance(new WebAssembly.Module(bytes), {}).exports);

// The engine's stat array for a sub, without upgrades (what the page sends).
function stats(sub) {
  const s = SUBS[sub].base;
  const out = new Float32Array(24);
  for (const [k, i] of Object.entries(STAT)) if (k in s) out[i] = s[k];
  out[STAT.sprite] = sub + 0.0001;
  out[STAT.special] = s.special + 0.0001;
  out[STAT.lampX] = s.w * 0.46;
  out[STAT.propX] = -s.w * 0.5;
  return out;
}

test('abysse/ ships its page, its modules, its fonts, its engine and its synthesizer', () => {
  for (const f of ['index.html', 'main.js', 'engine.js', 'render.js', 'atlas.js', 'data.js', 'abysse.wasm', 'audio/audio.js', 'audio/synth.wasm', 'polices/sora.woff2', 'polices/manrope.woff2', 'LICENCES.txt', 'rust/engine/Cargo.toml', 'rust/engine/build.sh']) {
    assert.ok(statSync(new URL(f, dir)).size > 0, `abysse/${f} missing`);
  }
  assert.match(readFileSync(new URL('index.html', dir), 'utf8'), /<script type="module" src="main\.js">/);
});

test('both WebAssembly modules use a plain 32-bit memory that iOS accepts', () => {
  assert.equal(memoryFlags(bytes), 0);
  assert.equal(memoryFlags(readFileSync(new URL('audio/synth.wasm', dir))), 0);
});

test('the art draws every sprite the engine names, every sub, item and upgrade icon', () => {
  const e = fresh();
  assert.ok(e.names.length > 70);
  for (const name of e.names) assert.ok(SPRITES[name], `atlas.js has no sprite "${name}"`);
  for (const s of SUBS) assert.ok(SPRITES[s.sprite], s.sprite);
  for (const u of UPGRADES) assert.ok(SPRITES[u.icon], u.icon);
  for (const i of ITEMS) assert.ok(SPRITES[i.icon], i.icon);
  for (const n of ['ic_sonar', 'ic_fusee', 'ic_lampe', 'ic_remonter', 'ic_credits', 'ic_scan', 'ic_profondeur', 'ic_contrat', 'ic_foret', 'ic_moteur', 'ic_drone']) assert.ok(SPRITES[n], n);
});

test('the page and the engine agree on the species, the zones and the content', () => {
  const e = fresh();
  assert.equal(SPECIES.length, e.w.species_count());
  assert.equal(ZONES.length, 5);
  assert.equal(RELICS.length, 20);
  for (const s of SPECIES) assert.ok(s.name && s.text.length > 20 && s.zone >= 0 && s.zone < 5);
  for (const c of CONTRACTS) for (const n of c.values) assert.ok(c.text(n).length > 5 && c.reward(n) > 0);
  assert.ok(scanReward(4, true, 0) > scanReward(0, true, 0));
  assert.ok(scanReward(0, true, 1) > scanReward(0, true, 0));
  // Each sub goes deeper than the one before, and costs more.
  for (let i = 1; i < SUBS.length; i++) {
    assert.ok(SUBS[i].base.rating > SUBS[i - 1].base.rating);
    assert.ok(SUBS[i].price > SUBS[i - 1].price);
  }
});

test('the cave is open from the surface to the bottom, the same for the same seed', () => {
  const a = fresh();
  const b = fresh();
  a.init(42, stats(4), false);
  b.init(42, stats(4), false);
  let prev = null;
  for (let m = 10; m < 3950; m += 15) {
    a.teleport(m);
    a.step(0);
    const h = a.hud();
    const d = a.sdf(h[HUD.x], h[HUD.y]);
    assert.ok(d > 20, `the shaft is closed at ${m} m (distance ${d.toFixed(1)})`);
    // Consecutive points of the way down see each other: no wall in between.
    if (prev) {
      const steps = 12;
      for (let k = 1; k < steps; k++) {
        const x = prev[0] + (h[HUD.x] - prev[0]) * (k / steps);
        const y = prev[1] + (h[HUD.y] - prev[1]) * (k / steps);
        assert.ok(a.sdf(x, y) > 0, `rock between ${m - 15} m and ${m} m`);
      }
    }
    prev = [h[HUD.x], h[HUD.y]];
    b.teleport(m);
    b.step(0);
    assert.equal(b.sdf(h[HUD.x] + 37, h[HUD.y] + 11), a.sdf(h[HUD.x] + 37, h[HUD.y] + 11));
  }
  const c = fresh();
  c.init(43, stats(4), false);
  c.teleport(800);
  c.step(0);
  a.teleport(800);
  a.step(0);
  assert.notEqual(c.hud()[HUD.x], a.hud()[HUD.x], 'another seed, another cave');
});

// A pilot that follows the open water down, pings the sonar, and keeps its lamp ahead.
function dive(e, seconds, { sub = 0, seed = 7, until, buttons } = {}) {
  e.init(seed, stats(sub), false);
  const seen = {};
  let t = 0;
  for (let f = 0; t < seconds; f++, t += 1 / 60) {
    const h = e.hud();
    const [x, y] = [h[HUD.x], h[HUD.y]];
    let best = Math.PI / 2;
    let bd = -1e9;
    for (let a = 0.25; a <= Math.PI - 0.25; a += 0.15) {
      let clear = 1e9;
      for (let r = 20; r <= 120; r += 20) clear = Math.min(clear, e.sdf(x + Math.cos(a) * r, y + Math.sin(a) * r));
      const score = clear + Math.sin(a) * 30;
      if (score > bd) [bd, best] = [score, a];
    }
    const press = (f % 360 === 0 ? BTN.SONAR : 0) | (buttons ? buttons(t, h) : 0);
    e.input(Math.cos(best), Math.sin(best), 0, 0, press, 0);
    const ev = e.step(1 / 60);
    for (let i = 0; i < ev.length; i += 5) seen[ev[i]] = (seen[ev[i]] ?? 0) + 1;
    if (f % 20 === 0) e.frame();
    if (until && until(seen, e.hud())) break;
  }
  return { seen, hud: [...e.hud()], t };
}

test('a dive is the same every time with the same seed and the same hands', () => {
  const a = dive(fresh(), 10);
  const b = dive(fresh(), 10);
  assert.deepEqual(a.hud, b.hud);
});

test('the Luciole meets the reef and the slope, scans, and is crushed below its rating', () => {
  const e = fresh();
  const { seen, hud } = dive(e, 200, { sub: 0, until: (s, h) => h[HUD.state] !== 0 });
  assert.ok(seen[EV.ZONE] >= 1, 'never left the reef');
  assert.ok(seen[EV.SONAR] > 2);
  assert.ok((seen[EV.SCAN] ?? 0) >= 1, 'nothing scanned');
  assert.ok(seen[EV.CREAK] > 0, 'no creaks beyond the rating');
  // 300 m rated: the pressure or the battery ends the dive.
  assert.ok(hud[HUD.state] === 2 || hud[HUD.state] === 3, `state ${hud[HUD.state]}`);
  const f = e.frame();
  assert.ok(f.litCount > 0 && f.lights.length > 0);
  for (const x of hud) assert.ok(Number.isFinite(x));
});

test('holding "remonter" brings the sub back with its cargo', () => {
  const e = fresh();
  const { seen, hud } = dive(e, 40, { sub: 4, buttons: (t) => (t > 8 && t < 8.1 ? BTN.ASCEND : 0), until: (s) => s[EV.SURFACED] });
  assert.equal(seen[EV.ASCENT], 1);
  assert.equal(seen[EV.SURFACED], 1);
  assert.equal(hud[HUD.state], 1);
});

test('the Abysse reaches the trench and meets what lives there', () => {
  const e = fresh();
  const { seen, hud } = dive(e, 400, { sub: 4, until: (s, h) => h[HUD.depth] > 3000 || h[HUD.state] !== 0 });
  assert.ok(hud[HUD.depth] > 3000, `stopped at ${hud[HUD.depth]} m`);
  assert.equal(seen[EV.ZONE], 4, 'not all the zones on the way down');
  assert.ok(seen[EV.SCAN] >= 4, 'too few scans');
});

test('the Foreuse cuts the rock and keeps what it finds', () => {
  const e = fresh();
  e.init(9, stats(2), false);
  e.teleport(600);
  e.step(0);
  const h0 = [...e.hud()];
  // Face a wall: head left until the rock is close, then drill into it.
  let removed = 0;
  for (let f = 0; f < 60 * 12; f++) {
    const h = e.hud();
    const near = e.sdf(h[HUD.x] - 40, h[HUD.y]) < 4;
    e.input(-1, 0, 0, 0, 0, near ? BTN.SPECIAL_HELD : 0);
    e.step(1 / 60);
    if (near) removed++;
  }
  const h = e.hud();
  assert.ok(removed > 30, 'never reached a wall');
  assert.ok(h[HUD.x] < h0[HUD.x] - 120, 'the drill did not open a way');
});
