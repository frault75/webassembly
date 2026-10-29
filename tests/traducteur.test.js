import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { memoryFlags } from './wasm.js';

// demo/traducteur/ is filled by demo/traducteur/build.mjs (needs npm and the
// network); these tests check the committed folder without either.
const dir = new URL('../demo/traducteur/', import.meta.url);
const read = (f) => readFileSync(new URL(f, dir));
const text = (f) => readFileSync(new URL(f, dir), 'utf8');
const manifest = JSON.parse(text('fichiers.json'));

function filesIn(url, prefix = '') {
  return readdirSync(url, { withFileTypes: true }).flatMap((e) => (e.isDirectory()
    ? filesIn(new URL(`${e.name}/`, url), `${prefix}${e.name}/`)
    : [`${prefix}${e.name}`]));
}

test('traducteur/ holds everything a static host needs', () => {
  for (const f of ['index.html', 'translate.js', 'translate-worker.js', 'sw.js', 'fichiers.json', '.htaccess',
    'bergamot/bergamot-translator-worker.js', 'bergamot/bergamot-translator-worker.wasm', 'bergamot/LICENSE', 'modeles/LICENSE',
    'ocr/tesseract.esm.min.js', 'ocr/worker.min.js', 'ocr/tesseract-core-simd-lstm.js', 'ocr/tesseract-core-simd-lstm.wasm', 'ocr/LICENSE']) {
    assert.ok(statSync(new URL(f, dir)).size > 0, `${f} missing`);
  }
  assert.match(text('modeles/LICENSE'), /^Mozilla Public License Version 2\.0/);
  assert.match(text('ocr/LICENSE'), /Apache License/);
  // The service worker's install fails if one of the files it saves is missing.
  const shell = JSON.parse(/const SHELL = (\[[^\]]+\])/.exec(text('sw.js'))[1]);
  for (const f of shell) if (f !== './') assert.ok(statSync(new URL(f, dir)).size > 0, `sw.js saves ${f}, which is missing`);
});

// iOS refuses a large shared memory ("RangeError: Out of memory") and cannot
// parse a 64-bit one ("Memory64 is not enabled").
test('every WebAssembly file shipped uses ordinary 32-bit memory', () => {
  const wasm = filesIn(dir).filter((f) => f.endsWith('.wasm'));
  assert.ok(wasm.length >= 2, 'the engines are missing');
  for (const f of wasm) {
    const flags = memoryFlags(read(f));
    assert.notEqual(flags, null, `${f}: no memory found`);
    assert.equal(flags & 2, 0, `${f} declares a shared memory`);
    assert.equal(flags & 4, 0, `${f} declares a 64-bit memory`);
  }
});

test('fichiers.json lists the files as they are, and the models are intact', () => {
  const { modeles, ocr, moteurs } = manifest;
  for (const [path, size] of Object.entries(moteurs)) assert.equal(statSync(new URL(path, dir)).size, size, `${path}: size differs from fichiers.json`);
  for (const { path, gz } of Object.values(ocr.langues)) {
    assert.equal(statSync(new URL(path, dir)).size, gz, `${path}: size differs from fichiers.json`);
    assert.deepEqual([...read(path).subarray(0, 2)], [0x1f, 0x8b], `${path} is not gzip`);
  }
  const seen = new Set();
  for (const pair of Object.values(modeles.paires)) {
    for (const { path, size, gz, sha256 } of Object.values(pair)) {
      if (seen.has(path)) continue;
      seen.add(path);
      const packed = read(path);
      assert.equal(packed.length, gz, `${path}: size differs from fichiers.json`);
      const raw = gunzipSync(packed);
      assert.equal(raw.length, size, `${path} is truncated`);
      assert.equal(createHash('sha256').update(raw).digest('hex'), sha256, `${path}: checksum mismatch`);
    }
  }
});

test('every pair of languages can be translated, through English if need be', async () => {
  const { LANGUAGES } = await import('../demo/traducteur/translate.js');
  const { langues, paires, pivot } = manifest.modeles;
  assert.deepEqual(LANGUAGES.map((l) => l.code), langues, 'translate.js and fichiers.json disagree on the languages');
  for (const { code, name } of LANGUAGES) {
    assert.ok(name && name === name.toLowerCase(), `${code}: French name missing`);
    assert.ok(manifest.ocr.langues[code], `no OCR data for ${code}`);
  }
  for (const a of langues) {
    for (const b of langues) {
      if (a !== b) assert.ok(paires[a + b] || (paires[a + pivot] && paires[pivot + b]), `no way to translate ${a} → ${b}`);
    }
  }
});

// Marian reserves memory in 128 MiB chunks, which costs a phone about 400 MB
// per model; build.mjs sets the chunk to 16 MiB in TensorAllocator.
test('the translation engine carries the smaller memory chunks', () => {
  const wasm = read('bergamot/bergamot-translator-worker.wasm');
  // v128.const holding the i32 fields CHUNK = 128, MBYTE = 1 MiB, GROW, ALIGN = 256;
  // GROW's top byte is 0x01 for 16 MiB, 0x08 for 128 MiB.
  const allocator = (top) => Buffer.from([0xfd, 0x0c, 0x80, 0, 0, 0, 0, 0, 0x10, 0, 0, 0, 0, top, 0, 1, 0, 0]);
  const count = (needle) => {
    let n = 0;
    for (let i = wasm.indexOf(needle); i >= 0; i = wasm.indexOf(needle, i + 1)) n++;
    return n;
  };
  assert.equal(count(allocator(0x01)), 2, 'TensorAllocator does not use 16 MiB chunks: run node demo/traducteur/build.mjs');
  assert.equal(count(allocator(0x08)), 0, 'TensorAllocator still uses 128 MiB chunks');
  assert.ok(WebAssembly.validate(wasm), 'the patched engine does not validate');
  assert.match(text('translate-worker.js'), /^workspace: 32$/m, 'the engine should start with a small workspace');
});

test('the module works from any folder and fetches nothing from elsewhere', async () => {
  const module = text('translate.js');
  const page = text('index.html');
  assert.ok(page.includes('import * as T from "./translate.js"'), 'the page must use the module');
  // Every file is found next to the module, whatever page imports it.
  assert.ok(module.includes('new URL(path, import.meta.url)'), 'paths must be resolved from the module');
  // Tesseract's defaults point to a CDN: all three must be set.
  for (const option of ['workerPath:', 'corePath:', 'langPath:']) assert.ok(module.includes(option), `Tesseract ${option} not set`);
  for (const [name, source] of [['index.html', page], ['translate.js', module], ['translate-worker.js', text('translate-worker.js')], ['sw.js', text('sw.js')]]) {
    assert.ok(!/https?:\/\/(?!www\.w3\.org)/.test(source.replace(/^\s*\/\/.*$/gm, '')), `${name} refers to another site`);
    assert.ok(!source.includes('SharedArrayBuffer'), `${name} needs a shared memory`);
  }
});

test('the module helpers run without a page', async () => {
  const T = await import('../demo/traducteur/translate.js');
  assert.equal(T.detectLanguage('Où se trouve la gare la plus proche ?'), 'fr');
  assert.equal(T.detectLanguage('Where is the nearest train station?'), 'en');
  assert.equal(T.detectLanguage('¿Dónde está la estación más cercana?'), 'es');
  assert.equal(T.detectLanguage('ok'), null);
  assert.equal(T.tidyOcrText("MENU\n|\nSoupe à l'oi-\ngnon gratinée\n~ ~\nLe service est\ncompris.\n12,50 €"), "MENU\nSoupe à l'oignon gratinée\nLe service est compris.\n12,50 €");
  assert.equal(await T.translate('Salut', 'fr', 'fr'), 'Salut');
  await assert.rejects(T.translate('Hallo', 'xx', 'fr'), /langue non prise en charge/);
  assert.equal(await T.memory(), null);
});

test('the folder stays small enough for GitHub and a phone', () => {
  let total = 0;
  for (const f of filesIn(dir)) {
    const size = statSync(new URL(f, dir)).size;
    assert.ok(size < 50e6, `${f} is ${Math.round(size / 1e6)} MB`);
    total += size;
  }
  assert.ok(total < 85e6, `the folder weighs ${Math.round(total / 1e6)} MB`);
});
