// Fills this folder with what the translator needs, so that it can be uploaded
// as is (GitHub Pages, FTP): the Bergamot translation engine and its models,
// the Tesseract OCR engine and its language data. The page then fetches nothing
// from anywhere else. Needs npm and curl:  node demo/traducteur/build.mjs
//
// Adding a language: put its code in LANGUAGES (two models, about 30 MB
// compressed; see MODELS_BASE/registry.json) and bump CACHE in sw.js.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const here = fileURLToPath(new URL('.', import.meta.url));
const LANGUAGES = ['fr', 'en', 'es'];
const PIVOT = 'en';
const OCR = { fr: 'fra', en: 'eng', es: 'spa', de: 'deu', it: 'ita' };
// Mozilla's "tiny" Firefox Translations models (MPL 2.0). The bucket stores
// them gzip-compressed: they are kept that way and inflated by the browser.
const MODELS_BASE = 'https://storage.googleapis.com/bergamot-models-sandbox/0.3.4';
const PACKAGES = {
  bergamot: '@browsermt/bergamot-translator@0.4.9',
  tesseract: 'tesseract.js@7.0.0',
  core: 'tesseract.js-core@7.0.0',
  data: (code) => `@tesseract.js-data/${code}@1.0.0`,
};

const tmp = mkdtempSync(join(tmpdir(), 'traducteur-'));
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 1 << 26 }).toString();
const sha256 = (b) => createHash('sha256').update(b).digest('hex');
const size = (rel) => statSync(join(here, rel)).size;
const put = (rel, data) => {
  mkdirSync(join(here, rel, '..'), { recursive: true });
  writeFileSync(join(here, rel), data);
};
const copy = (from, rel) => put(rel, readFileSync(from));
// Source maps are not shipped: drop the comment that would make browsers ask for them.
const copyJs = (from, rel) => put(rel, readFileSync(from, 'utf8').replace(/\n\/\/# sourceMappingURL=\S+\s*$/, '\n'));

// npm pack + tar only: nothing from the archives is run.
function unpack(spec) {
  const dir = mkdtempSync(join(tmp, 'pkg-'));
  const file = run('npm', ['pack', spec, '--silent'], dir).trim().split('\n').pop();
  run('tar', ['xzf', file], dir);
  return join(dir, 'package');
}

// ---------- Bergamot (MPL 2.0) ----------
//
// One change to the engine, for phones. Marian (the neural network library
// inside) reserves memory in chunks of 128 MiB, a size fixed at compile time
// (TensorAllocator::GROW in marian-dev src/tensors/tensor_allocator.h). Each
// model then takes about 400 MB of WebAssembly memory, 900 MB for a pivot
// (two models). With 16 MiB chunks it takes about 240 MB (420 MB for a pivot),
// and translates the same: checked on 112 sentences; only a pivot's batching
// varies, as it already does whenever the memory layout moves.
// The constant sits in TensorAllocator's two constructors, as the vector
// constant {CHUNK=128, MBYTE=1 MiB, GROW=128 MiB, ALIGN=256}, and once as an
// inlined i32.const right after the second one.
const BERGAMOT_WASM_SHA256 = '95a2b58dd6773bf1b3f345d71f9149928b9f75f4ec9c9064c0b3e42c298671b2';
const GROW_MIB = 16;
function smallerChunks(wasm) {
  if (sha256(wasm) !== BERGAMOT_WASM_SHA256) throw new Error('not the Bergamot build this patch was written for');
  const b = Buffer.from(wasm);
  // v128.const (0xfd 0x0c) and four little-endian i32: 128, 1 MiB, 128 MiB, 256.
  const vector = Buffer.from([0xfd, 0x0c, 0x80, 0, 0, 0, 0, 0, 0x10, 0, 0, 0, 0, 0x08, 0, 1, 0, 0]);
  const sites = [];
  for (let i = b.indexOf(vector); i >= 0; i = b.indexOf(vector, i + 1)) sites.push(i);
  if (sites.length !== 2) throw new Error(`expected 2 TensorAllocator constants, found ${sites.length}`);
  for (const s of sites) b.writeUInt32LE(GROW_MIB << 20, s + 10);
  // i32.const 134217728 (opcode + 5-byte LEB128), rewritten as a padded 5-byte LEB128.
  const inlined = Buffer.from([0x41, 0x80, 0x80, 0x80, 0xc0, 0x00]);
  const near = [];
  for (let i = b.indexOf(inlined, sites[1]); i >= 0 && i < sites[1] + 200; i = b.indexOf(inlined, i + 1)) near.push(i);
  if (near.length !== 1) throw new Error(`expected 1 inlined GROW after the second constructor, found ${near.length}`);
  const at = near[0];
  let v = GROW_MIB << 20;
  for (let k = 0; k < 5; k++, v >>>= 7) b[at + 1 + k] = (v & 0x7f) | (k < 4 ? 0x80 : 0);
  if (!WebAssembly.validate(b)) throw new Error('patched engine does not validate');
  return b;
}
const bergamot = unpack(PACKAGES.bergamot);
copyJs(join(bergamot, 'worker/bergamot-translator-worker.js'), 'bergamot/bergamot-translator-worker.js');
put('bergamot/bergamot-translator-worker.wasm', smallerChunks(readFileSync(join(bergamot, 'worker/bergamot-translator-worker.wasm'))));

// ---------- translation models: every language to and from the pivot ----------
const registry = JSON.parse(run('curl', ['-sSf', `${MODELS_BASE}/registry.json`]));
const pairs = {};
for (const a of LANGUAGES) {
  for (const b of LANGUAGES) {
    if (a === b || (a !== PIVOT && b !== PIVOT)) continue;
    const pair = a + b;
    const entry = registry[pair];
    if (!entry) throw new Error(`no ${pair} model in ${MODELS_BASE}`);
    pairs[pair] = {};
    for (const part of ['model', 'lex', 'vocab']) {
      const { name, size: bytes, expectedSha256Hash } = entry[part];
      // Both directions of a language share one vocabulary: it is stored once.
      const path = part === 'vocab' ? `modeles/${name}.gz` : `modeles/${pair}/${name}.gz`;
      const ok = () => {
        if (!existsSync(join(here, path))) return false;
        const raw = gunzipSync(readFileSync(join(here, path)));
        return raw.length === bytes && sha256(raw) === expectedSha256Hash;
      };
      if (!ok()) {
        mkdirSync(join(here, path, '..'), { recursive: true });
        // Asking for gzip gets the stored bytes as they are.
        run('curl', ['-sSf', '-H', 'Accept-Encoding: gzip', '-o', join(here, path), `${MODELS_BASE}/${pair}/${name}`]);
        if (!ok()) throw new Error(`${path}: checksum mismatch`);
      }
      // size: inflated bytes (what the engine gets); gz: bytes to download.
      pairs[pair][part] = { path, size: bytes, gz: size(path), sha256: expectedSha256Hash };
    }
  }
}

// ---------- Tesseract OCR (Apache 2.0) ----------
const tesseract = unpack(PACKAGES.tesseract);
copyJs(join(tesseract, 'dist/tesseract.esm.min.js'), 'ocr/tesseract.esm.min.js');
copyJs(join(tesseract, 'dist/worker.min.js'), 'ocr/worker.min.js');
for (const f of ['worker.min.js.LICENSE.txt', 'tesseract.min.js.LICENSE.txt']) copy(join(tesseract, 'dist', f), `ocr/${f}`);
copy(join(tesseract, 'LICENSE.md'), 'ocr/LICENSE');
// The single-threaded SIMD build with the LSTM engine only (the smallest), as
// .js + .wasm: the .wasm.js variants carry the same binary in base64, a third bigger.
const core = unpack(PACKAGES.core);
copyJs(join(core, 'tesseract-core-simd-lstm.js'), 'ocr/tesseract-core-simd-lstm.js');
copy(join(core, 'tesseract-core-simd-lstm.wasm'), 'ocr/tesseract-core-simd-lstm.wasm');
// Tesseract's "best" LSTM models in integer form (from tessdata_best).
for (const lang of LANGUAGES) {
  const data = unpack(PACKAGES.data(OCR[lang]));
  copy(join(data, `4.0.0_best_int/${OCR[lang]}.traineddata.gz`), `ocr/langues/${OCR[lang]}.traineddata.gz`);
}

// The engine and the models share the MPL 2.0; its text comes from the models' repository.
const mpl = run('curl', ['-sSf', 'https://raw.githubusercontent.com/mozilla/firefox-translations-models/main/LICENSE']);
if (!mpl.startsWith('Mozilla Public License Version 2.0')) throw new Error('unexpected MPL text');
put('bergamot/LICENSE', mpl);
put('modeles/LICENSE', mpl);

// The big files the page loads, with sizes: read by the page (progress, offline
// download) and the translation worker, and checked by tests/traducteur.test.js.
// (The page's own small files are cached by sw.js when it installs.)
const ENGINES = ['bergamot/bergamot-translator-worker.js', 'bergamot/bergamot-translator-worker.wasm',
  'ocr/tesseract.esm.min.js', 'ocr/worker.min.js', 'ocr/tesseract-core-simd-lstm.js', 'ocr/tesseract-core-simd-lstm.wasm'];
put('fichiers.json', JSON.stringify({
  modeles: {
    source: `${MODELS_BASE}/ (Firefox Translations, Mozilla, modèles « tiny »)`,
    licence: 'MPL-2.0',
    pivot: PIVOT,
    langues: LANGUAGES,
    paires: pairs,
  },
  ocr: {
    source: 'tessdata_best (Tesseract OCR), paquets npm @tesseract.js-data/*@1.0.0',
    licence: 'Apache-2.0',
    langues: Object.fromEntries(LANGUAGES.map((l) => {
      const path = `ocr/langues/${OCR[l]}.traineddata.gz`;
      return [l, { code: OCR[l], path, gz: size(path) }];
    })),
  },
  moteurs: Object.fromEntries(ENGINES.map((f) => [f, size(f)])),
}, null, 1) + '\n');

rmSync(tmp, { recursive: true, force: true });
console.log(`wrote ${here}: Bergamot, ${Object.keys(pairs).length} models (${Object.keys(pairs).join(' ')}), Tesseract (${LANGUAGES.map((l) => OCR[l]).join(' ')}), fichiers.json`);
