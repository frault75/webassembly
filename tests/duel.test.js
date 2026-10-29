import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import { memoryFlags, SHARED, MEMORY64 } from './wasm.js';
import { OBJECTS, sees } from '../demo/duel/jeux/objets.js';
import { POSES, holds } from '../demo/duel/jeux/poses.js';

// demo/duel/ (Duel IA): mini-games against an avatar, with MediaPipe models.
const dir = new URL('../demo/duel/', import.meta.url);

// The labels a .tflite model carries in the zip appended to it.
function labels(file) {
  const b = readFileSync(new URL(file, dir));
  const eocd = b.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = b.readUInt16LE(eocd + 10);
  let p = b.readUInt32LE(eocd + 16);
  for (let i = 0; i < count; i++) {
    const method = b.readUInt16LE(p + 10);
    const size = b.readUInt32LE(p + 20);
    const nameLength = b.readUInt16LE(p + 28);
    const local = b.readUInt32LE(p + 42);
    const name = b.subarray(p + 46, p + 46 + nameLength).toString();
    if (name.endsWith('.txt')) {
      const start = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28);
      const data = b.subarray(start, start + size);
      return new Set((method === 8 ? inflateRawSync(data) : data).toString().split('\n').map((l) => l.trim()).filter(Boolean));
    }
    p += 46 + nameLength + b.readUInt16LE(p + 30) + b.readUInt16LE(p + 32);
  }
  throw new Error(`no labels in ${file}`);
}

test('duel/ ships its engine, its models and every game', () => {
  for (const f of ['index.html', 'app.js', 'core/vision.js', 'core/camera.js', 'core/world.js', 'mediapipe/vision_bundle.mjs', 'LICENCES.txt', '.htaccess']) {
    assert.ok(statSync(new URL(f, dir)).size > 0, `duel/${f} missing`);
  }
  const vision = readFileSync(new URL('core/vision.js', dir), 'utf8');
  for (const [, file] of vision.matchAll(/file: "([^"]+)"/g)) assert.ok(statSync(new URL(file, dir)).size > 100000, `${file} missing`);
  const app = readFileSync(new URL('app.js', dir), 'utf8');
  const games = JSON.parse(/const GAMES = (\[[^\]]+\])/.exec(app)[1].replace(/'/g, '"'));
  for (const g of games) assert.ok(statSync(new URL(`jeux/${g}.js`, dir)).size > 0, `jeux/${g}.js missing`);
});

test('every MediaPipe build has an ordinary 32-bit memory, as iOS needs', () => {
  const wasm = readdirSync(new URL('mediapipe/wasm/', dir)).filter((f) => f.endsWith('.wasm'));
  assert.ok(wasm.length >= 2);
  for (const f of wasm) {
    const flags = memoryFlags(readFileSync(new URL(`mediapipe/wasm/${f}`, dir)));
    assert.notEqual(flags, null, `${f}: no memory`);
    assert.equal(flags & SHARED, 0, `${f} declares a shared memory`);
    assert.equal(flags & MEMORY64, 0, `${f} declares a 64-bit memory`);
  }
});

test('every object of the hunt is known to the models under the labels used', () => {
  const detector = labels('modeles/efficientdet_lite0.tflite');
  const classifier = labels('modeles/efficientnet_lite0.tflite');
  for (const o of OBJECTS) {
    assert.ok(o.detector.length + o.classifier.length > 0, `${o.name}: no label`);
    for (const l of o.detector) assert.ok(detector.has(l), `${o.name}: "${l}" is not a detector class`);
    for (const l of o.classifier) assert.ok(classifier.has(l), `${o.name}: "${l}" is not a classifier class`);
  }
  assert.equal(new Set(OBJECTS.map((o) => o.emoji)).size, OBJECTS.length, 'two objects look the same in the room');
});

test('an object counts when a model sees it with enough confidence', () => {
  const cup = OBJECTS.find((o) => o.name === 'une tasse');
  const pen = OBJECTS.find((o) => o.name === 'un stylo');
  const box = { originX: 0, originY: 0, width: 10, height: 10 };
  assert.ok(sees(cup, [{ boundingBox: box, categories: [{ categoryName: 'cup', score: 0.6 }] }], []));
  assert.equal(sees(cup, [{ boundingBox: box, categories: [{ categoryName: 'cup', score: 0.1 }] }], []), null);
  assert.ok(sees(pen, [], [{ categoryName: 'ballpoint', score: 0.3 }]));
  assert.equal(sees(pen, [], [{ categoryName: 'ballpoint', score: 0.05 }]), null);
  assert.equal(sees(pen, [{ boundingBox: box, categories: [{ categoryName: 'cup', score: 0.9 }] }], []), null);
});

// A body seen by the front camera (normalised image coordinates, y down): the
// person's left side shows on the image's right. Shoulders 0.1 apart.
function body({ le, lw, re, rw, ls = [0.55, 0.4], rs = [0.45, 0.4] }) {
  const lm = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, visibility: 0.9 }));
  const set = (i, [x, y]) => (lm[i] = { x, y, visibility: 0.95 });
  set(0, [0.5, 0.3]);
  set(11, ls);
  set(12, rs);
  set(13, le);
  set(14, re);
  set(15, lw);
  set(16, rw);
  set(23, [0.54, 0.65]);
  set(24, [0.46, 0.65]);
  return lm;
}
const DOWN = { le: [0.57, 0.5], lw: [0.58, 0.6], re: [0.43, 0.5], rw: [0.42, 0.6] };
const BODIES = {
  "Les deux bras en l'air": body({ le: [0.56, 0.24], lw: [0.58, 0.12], re: [0.44, 0.24], rw: [0.42, 0.12] }),
  'Les bras en croix': body({ le: [0.63, 0.4], lw: [0.71, 0.4], re: [0.37, 0.4], rw: [0.29, 0.4] }),
  'Lève la main droite': body({ ...DOWN, re: [0.43, 0.3], rw: [0.42, 0.18] }),
  'Lève la main gauche': body({ ...DOWN, le: [0.57, 0.3], lw: [0.58, 0.18] }),
  'Les mains sur la tête': body({ le: [0.64, 0.37], lw: [0.53, 0.25], re: [0.36, 0.37], rw: [0.47, 0.25] }),
  'Penche-toi sur le côté': body({ ...DOWN, ls: [0.55, 0.36], rs: [0.45, 0.44] }),
  'Croise les bras': body({ le: [0.58, 0.5], lw: [0.44, 0.5], re: [0.42, 0.5], rw: [0.56, 0.5] }),
};

test('each pose is recognised, and only that pose', () => {
  assert.deepEqual(Object.keys(BODIES).sort(), POSES.map((p) => p.name).sort(), 'a pose has no test body');
  for (const [name, lm] of Object.entries(BODIES)) {
    const held = POSES.filter((p) => holds(p, lm)).map((p) => p.name);
    assert.deepEqual(held, [name], `the body for "${name}" holds ${JSON.stringify(held)}`);
  }
  // Standing with arms down is no pose; a body half out of view is none either.
  assert.deepEqual(POSES.filter((p) => holds(p, body(DOWN))).map((p) => p.name), []);
  const hidden = BODIES["Les deux bras en l'air"].map((p) => ({ ...p }));
  hidden[15].visibility = 0.1;
  assert.equal(holds(POSES[0], hidden), false);
  assert.equal(holds(POSES[0], null), false);
});
