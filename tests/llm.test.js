import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { memoryFlags, MEMORY64 } from './wasm.js';

// demo/llm/ holds wllama 3 and the loader shared by the language-model demos.
const dir = new URL('../demo/llm/', import.meta.url);
const loader = readFileSync(new URL('llm.js', dir), 'utf8');

test('llm/ ships wllama 3 with a Safari build that iOS can allocate', () => {
  for (const f of ['llm.js', 'wllama3/index.js', 'wllama3/wllama.wasm', 'wllama3/compat/wllama.wasm', 'wllama3/compat/wllama.js', 'wllama3/LICENSE']) {
    assert.ok(statSync(new URL(f, dir)).size > 0, `llm/${f} missing`);
  }
  // Safari has no 64-bit memory: the compat build must be 32-bit.
  const flags = memoryFlags(readFileSync(new URL('wllama3/compat/wllama.wasm', dir)));
  assert.notEqual(flags, null, 'no memory found in the compat build');
  assert.equal(flags & MEMORY64, 0, 'the compat build declares a 64-bit memory');
});

test('the loader patches what it means to patch', () => {
  // The compat glue asks for a 4 GB shared memory, which iOS refuses
  // ("RangeError: Out of memory"); the loader lowers that ceiling by replacing this exact text.
  const glue = readFileSync(new URL('wllama3/compat/wllama.js', dir), 'utf8');
  const memory = /const COMPAT_MEMORY = "([^"]+)";/.exec(loader)?.[1];
  assert.ok(memory, 'COMPAT_MEMORY missing from llm.js');
  assert.equal(glue.split(memory).length - 1, 1, `the compat glue no longer contains "${memory}" exactly once`);
  assert.ok(loader.includes('worker: { code }'), 'the patched glue must be handed to wllama');
  // wllama's own Memory64 check passes on iOS Safari, which then cannot parse the
  // default build: the loader replaces that check, found by this exact text.
  const check = /const MEM64_CHECK = '([^']+)';/.exec(loader)?.[1];
  assert.ok(check, 'MEM64_CHECK missing from llm.js');
  const bundle = readFileSync(new URL('wllama3/index.js', dir), 'utf8');
  assert.equal(bundle.split(check).length - 1, 1, 'the wllama 3 bundle no longer contains its Memory64 check exactly once');
});

test('the loader guards against what wllama does not', () => {
  // wllama 3.8 reports success when llama.cpp could not read the file.
  assert.ok(loader.includes('hparams.nLayer > 0'), 'a load that read no layers must count as a failure');
  // A crashed worker is only logged by wllama, which then waits forever.
  assert.ok(loader.includes('args[0] instanceof Event'), 'a worker error event must fail the attempt');
  assert.ok(/STALL_MS = \d+/.test(loader), 'a silent engine must be given up on');
  // OPFS read-back fails on iOS: models live in the Cache API.
  assert.ok(loader.includes('caches.open(CACHE_NAME)') && !loader.includes('loadModelFromUrl'), 'models must go through the Cache API');
});

test('the language-model demos load through the shared loader', () => {
  for (const demo of ['causette', 'voit', 'lit', 'code']) {
    const page = readFileSync(new URL(`../demo/${demo}/index.html`, import.meta.url), 'utf8');
    assert.ok(page.includes('from "../llm/llm.js"'), `${demo} must use demo/llm/llm.js`);
  }
  // The engine may take ownership of the image bytes it is given: each turn sends a copy.
  const voit = readFileSync(new URL('../demo/voit/index.html', import.meta.url), 'utf8');
  assert.ok(voit.includes('data: image.slice(0)'), 'voit must hand the engine a copy of the photo');
});

test('Causette gathers the other demos: photos through the vision model, documents through Causette lit', () => {
  const page = readFileSync(new URL('../demo/causette/index.html', import.meta.url), 'utf8');
  for (const id of ['plus', 'tool-photo', 'tool-document', 'photo-file', 'doc-file']) assert.ok(page.includes(`id="${id}"`), `#${id} missing`);
  assert.ok(page.includes('import("../lit/document.js")'), 'documents must be read by Causette lit\'s module, loaded on demand');
  assert.ok(page.includes('from "../lit/search.js"'));
  // One model in memory at a time: the previous one is released before the next loads.
  assert.ok(/await engine\?\.release\?\.\(\);\s+engine = null;\s+const ui/.test(page), 'the previous model must be released first');
  assert.ok(loader.includes('release: () =>'), 'llm.js engines must be releasable');
  assert.ok(page.includes('data: m.image.slice(0)'), 'the engine must get a copy of the photo');
  // Translation goes through the translator's module, loaded on demand.
  assert.ok(page.includes('id="tool-translate"') && page.includes('import("../traducteur/translate.js")'));
  // And the karaoke through the separation module.
  assert.ok(page.includes('id="tool-karaoke"') && page.includes('import("../karaoke/separate.js")'));
});
