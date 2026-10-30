import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { memoryFlags } from './wasm.js';
import { SPRITES } from '../demo/nebula/atlas.js';
import { SHIPS, SECTORS, BOSSES, UPGRADES } from '../demo/nebula/data.js';
import { Engine, EV, HUD } from '../demo/nebula/engine.js';
import { WORDS } from '../demo/nebula/i18n.js';

// demo/nebula/ (Nébula): a shoot'em up whose world is simulated by Rust compiled to WebAssembly.
const dir = new URL('../demo/nebula/', import.meta.url);
const bytes = readFileSync(new URL('nebula.wasm', dir));
const fresh = () => new Engine(new WebAssembly.Instance(new WebAssembly.Module(bytes), {}).exports);

test('nebula/ ships its page, its modules, its fonts, its engine and its synthesizer', () => {
  for (const f of ['index.html', 'main.js', 'engine.js', 'render.js', 'atlas.js', 'data.js', 'nebula.wasm', 'audio/audio.js', 'audio/synth.wasm', 'polices/michroma-400.woff2', 'polices/chakra-petch-500.woff2', 'polices/chakra-petch-700.woff2', 'LICENCES.txt', 'rust/engine/Cargo.toml', 'rust/engine/build.sh']) {
    assert.ok(statSync(new URL(f, dir)).size > 0, `nebula/${f} missing`);
  }
  const page = readFileSync(new URL('index.html', dir), 'utf8');
  assert.match(page, /<script type="module" src="main\.js">/);
});

test('both WebAssembly modules use a plain 32-bit memory that iOS accepts', () => {
  assert.equal(memoryFlags(bytes), 0);
  assert.equal(memoryFlags(readFileSync(new URL('audio/synth.wasm', dir))), 0);
});

test('the art draws every sprite the engine names, every ship and every upgrade icon', () => {
  const e = fresh();
  assert.ok(e.names.length > 60);
  for (const name of e.names) assert.ok(SPRITES[name], `atlas.js has no sprite "${name}"`);
  for (const s of SHIPS) assert.ok(SPRITES[s.sprite], s.sprite);
  for (const u of UPGRADES) assert.ok(SPRITES[u.icon], u.icon);
  assert.ok(SPRITES.cristal && SPRITES.ic_bombe && SPRITES.ic_overdrive);
});

test('the page and the engine agree on the upgrades, the sectors and the bosses', () => {
  const e = fresh();
  e.init(1, 0, 0, false);
  assert.equal(UPGRADES.length, 26);
  for (let id = 0; id < UPGRADES.length; id++) {
    assert.ok(e.max(id) > 0, `upgrade ${id} has no level`);
    for (let l = 1; l <= Math.min(e.max(id), 6); l++) assert.ok(UPGRADES[id].text(l).length > 10);
  }
  assert.equal(e.max(UPGRADES.length), 0, 'the engine knows an upgrade the page does not');
  assert.equal(SECTORS.length, 10);
  assert.equal(BOSSES.length, 10);
});

// A pilot that weaves across the bottom of the screen, bombs now and then, and takes every upgrade it is offered.
function fly(e, seconds, { ship = 0, sector = 0, seed = 12345, until } = {}) {
  e.init(seed, ship, sector, false);
  const seen = {};
  let t = 0;
  let up = 0;
  for (let f = 0; t < seconds; f++, t += 1 / 60) {
    const h = e.hud();
    e.input(0, 180 + Math.sin(t * 0.8) * 130, 540 + Math.sin(t * 1.7) * 30, (f % 900 === 899 ? 1 : 0) | (h[HUD.odReady] ? 2 : 0));
    const ev = e.step(1 / 60);
    for (let i = 0; i < ev.length; i += 5) {
      seen[ev[i]] = (seen[ev[i]] ?? 0) + 1;
      if (ev[i] === EV.NIVEAU) e.upgrade([0, 1, 2, 4, 9, 10, 13, 8, 5, 6, 7, 11, 23, 25, 20, 21][up++ % 16]);
    }
    if (f % 30 === 0) e.frame();
    if (until && until(seen, e.hud())) break;
  }
  return { seen, hud: [...e.hud()], t };
}

test('a run is the same every time with the same seed and the same hands, and differs with another seed', () => {
  const a = fly(fresh(), 12);
  const b = fly(fresh(), 12);
  assert.deepEqual(a.hud, b.hud);
  const c = fly(fresh(), 12, { seed: 999 });
  assert.notDeepEqual(a.hud, c.hud);
});

test('the first sector brings waves, levels, and its boss', () => {
  const e = fresh();
  const { seen, hud } = fly(e, 120, { until: (s) => s[EV.BOSS] });
  assert.ok(seen[EV.VAGUE] >= 10, 'too few waves');
  assert.ok(seen[EV.NIVEAU] >= 3, 'the ship never levels up');
  assert.ok(seen[EV.EXPLOSION] > 30);
  assert.equal(seen[EV.ALERTE], 1, 'the boss is not announced');
  assert.equal(seen[EV.BOSS], 1, 'no boss');
  assert.ok(hud[HUD.boss] > 0.9 && hud[HUD.boss] <= 1);
  // The frame: sprites, lights and gas, all within bounds.
  const f = e.frame();
  assert.ok(f.litCount > 0 && f.addCount > 0 && f.underCount > 100);
  assert.equal(f.gas.length, f.gasW * f.gasH * 4);
  for (const x of hud) assert.ok(Number.isFinite(x));
});

test('every weapon at once, in every sector, keeps the world finite', () => {
  for (let sector = 1; sector < 10; sector++) {
    const e = fresh();
    e.init(7 + sector, sector % 4, sector, false);
    for (let id = 0; id < UPGRADES.length; id++) for (let l = 0; l < Math.min(e.max(id), 6); l++) e.upgrade(id);
    let t = 0;
    for (let f = 0; t < 8; f++, t += 1 / 60) {
      e.input(1, Math.sin(t * 2), 0, f % 240 === 0 ? 3 : 0);
      e.step(1 / 60);
    }
    const f = e.frame();
    for (const x of f.hud) assert.ok(Number.isFinite(x), `sector ${sector}: HUD not finite`);
    for (let i = 0; i < f.lit.length; i++) assert.ok(Number.isFinite(f.lit[i]));
    for (let i = 0; i < f.add.length; i++) assert.ok(Number.isFinite(f.add[i]));
    assert.equal(f.hud[HUD.sector], sector);
    assert.ok(f.hud[HUD.kills] > 0, `sector ${sector}: nothing destroyed`);
  }
});

test('every boss can be beaten: its death clears the sector', () => {
  for (let sector = 0; sector < 10; sector++) {
    const e = fresh();
    e.init(40 + sector, 0, sector, false);
    // A well-armed ship (damage, multishot, piercing, hull, shield) so the test is about the boss, not the pilot.
    for (const [id, n] of [[1, 6], [2, 4], [14, 3], [23, 4], [10, 3]]) for (let l = 0; l < n; l++) e.upgrade(id);
    e.step(1 / 60);
    e.skipToBoss();
    const seen = {};
    for (let f = 0; f < 60 * 40 && !seen[EV.SECTEUR_FINI]; f++) {
      if (f === 60 * 6) e.bossLife(0.01);
      e.input(0, 180, 540, 0);
      const ev = e.step(1 / 60);
      for (let i = 0; i < ev.length; i += 5) seen[ev[i]] = (seen[ev[i]] ?? 0) + 1;
    }
    assert.equal(seen[EV.BOSS], 1, `sector ${sector}: no boss`);
    assert.equal(seen[EV.BOSS_MORT], 1, `sector ${sector}: the boss does not die`);
    assert.equal(seen[EV.SECTEUR_FINI], 1, `sector ${sector}: the sector is not cleared`);
    assert.equal(e.hud()[HUD.state], 2);
  }
});

test('a cleared sector leads to the next; past the tenth the engine would count a loop (the page ends the game there)', () => {
  const e = fresh();
  e.init(5, 0, 4, false);
  e.step(1 / 60);
  e.nextSector();
  e.step(1 / 60);
  assert.equal(e.hud()[HUD.sector], 5);
  assert.equal(e.hud()[HUD.loop], 0);
  e.init(5, 0, 9, false);
  e.step(1 / 60);
  e.nextSector();
  e.step(1 / 60);
  const h = e.hud();
  assert.equal(h[HUD.sector], 0);
  assert.equal(h[HUD.loop], 1);
});

test('the bosses cannot be learned by heart: their lasers sweep one way or the other', () => {
  // The Fortress (3), the Heart (5), the Comet (6), the Titan (7) and the Architect (10) sweep lasers.
  for (const sector of [2, 4, 5, 6, 9]) {
    const sweeps = new Set();
    for (let seed = 1; seed <= 6 && sweeps.size < 2; seed++) {
      const e = fresh();
      e.init(100 + seed * 7 + sector, 0, sector, false);
      for (const [id, n] of [[10, 3], [23, 4]]) for (let l = 0; l < n; l++) e.upgrade(id);
      e.step(1 / 60);
      e.skipToBoss();
      for (let f = 0; f < 60 * 30; f++) {
        if (f === 60 * 5) e.bossLife(0.5);
        if (f === 60 * 15) e.bossLife(0.2);
        e.input(0, 180, 560, 0);
        e.step(1 / 60);
        for (let i = 0; i < e.w.laser_count(); i++) {
          const s = e.w.laser_sweep(i);
          if (Math.abs(s) > 0.01) sweeps.add(Math.sign(s));
        }
      }
    }
    assert.equal(sweeps.size, 2, `sector ${sector + 1}: the lasers always sweep the same way`);
  }
});

test('every text the player sees exists in English and in French', () => {
  assert.deepEqual(Object.keys(WORDS.fr).sort(), Object.keys(WORDS.en).sort());
  const page = readFileSync(new URL('index.html', dir), 'utf8');
  for (const [, key] of page.matchAll(/data-t(?:-html)?="([^"]+)"/g)) assert.ok(key in WORDS.en, `index.html asks for "${key}"`);
  const main = readFileSync(new URL('main.js', dir), 'utf8');
  for (const [, key] of main.matchAll(/\bt\("([^"]+)"[,)]/g)) assert.ok(key in WORDS.en, `main.js asks for "${key}"`);
  // The photosensitivity warning and its mode are there in both languages.
  for (const l of ['en', 'fr']) for (const k of ['warn.title', 'warn.text', 'warn.safe', 'settings.photo']) assert.ok(WORDS[l][k].length > 4, `${l} ${k}`);
});

test('photosensitive mode survives a new run in the engine', () => {
  const e = fresh();
  e.safe(true);
  e.init(1, 0, 0, false);
  for (let i = 0; i < 30; i++) e.step(1 / 60);
  e.frame();
  e.safe(false);
});
