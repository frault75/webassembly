import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { processJS } from '../demo/photo/kernel.js';

// demo/retouche/ is built by demo/photo/build.mjs (needs Rust and npm); these
// tests check the committed folder without either.
const dir = new URL('../demo/retouche/', import.meta.url);
const html = readFileSync(new URL('index.html', dir), 'utf8');

// Flags of the first memory a WebAssembly module imports or declares
// (bit 1: shared, bit 2: 64-bit), or null if it has none.
function memoryFlags(b) {
  let p = 8;
  const u = () => { let r = 0, s = 0, x; do { x = b[p++]; r += (x & 0x7f) * 2 ** s; s += 7; } while (x & 0x80); return r; };
  const name = () => { const n = u(); p += n; };
  while (p < b.length) {
    const id = b[p++];
    const end = u() + p;
    if (id === 2) {
      for (let i = 0, n = u(); i < n; i++) {
        name();
        name();
        const kind = b[p++];
        if (kind === 0) u();
        else if (kind === 1) { p++; const f = b[p++]; u(); if (f & 1) u(); }
        else if (kind === 2) return b[p];
        else if (kind === 3) p += 2;
        else if (kind === 4) { p++; u(); }
      }
    }
    if (id === 5 && u() > 0) return b[p];
    p = end;
  }
  return null;
}

async function kernels(name) {
  const m = new RegExp(`const ${name} = "([A-Za-z0-9+/=]+)"`).exec(html);
  assert.ok(m, `${name} is not embedded: run node demo/photo/build.mjs`);
  return (await WebAssembly.instantiate(Buffer.from(m[1], 'base64'))).instance.exports;
}

test('retouche/ holds everything a static host needs', () => {
  for (const f of ['index.html', 'ort.wasm-core.min.js', 'ort-wasm-simd.wasm', 'ort-wasm.wasm', '.htaccess']) {
    assert.ok(statSync(new URL(f, dir)).size > 0, `${f} missing`);
  }
  assert.ok(statSync(new URL('silueta.onnx', dir)).size > 40e6, 'the precise cut-out model is missing or truncated');
  assert.ok(statSync(new URL('u2netp.onnx', dir)).size > 4e6, 'the light cut-out model is missing or truncated');
});

// iOS refuses the 4 GB shared memory of the multi-threaded AI engine
// ("RangeError: Out of memory"): the shipped engine must use ordinary memory.
test('the AI engine shipped does not need a shared memory', () => {
  for (const f of ['ort-wasm-simd.wasm', 'ort-wasm.wasm']) {
    const flags = memoryFlags(readFileSync(new URL(f, dir)));
    assert.notEqual(flags, null, `${f}: no memory section`);
    assert.equal(flags & 2, 0, `${f} declares a shared memory`);
    assert.equal(flags & 4, 0, `${f} declares a 64-bit memory, which Safari cannot parse`);
  }
  assert.ok(!html.includes('/*WASM_') && !html.includes('/*KERNEL_JS*/'), 'build placeholders left in index.html');
});

test('the WebAssembly pipeline and its JavaScript twin give the same picture', async () => {
  const [w, h] = [97, 41];
  const src = Uint8Array.from({ length: w * h * 4 }, (_, i) => (Math.sin(i * 0.37) * 70 + 128 + ((i * 7919) % 37)) & 255);
  const mask = Uint8Array.from({ length: w * h }, (_, i) => ((i % w) < w / 2 ? 255 : 20));
  const bg = new Uint8Array(w * h * 4).fill(80);
  const p = { top: 4, rows: h - 8, y0: 100, fullW: w, fullH: 300, denoise: 0.6, sharpen: 0.7, exposure: 0.4, contrast: 0.3, saturation: -0.2, temperature: 0.5, vignette: 0.6, bgMode: 2, bgColor: 0x204060 };
  const b = { w, h, src, mask, bg, out: new Uint8ClampedArray(w * h * 4), planes: Array.from({ length: 6 }, () => new Float32Array(w * h)) };
  processJS(b, p);
  for (const [name, simd] of [['WASM_SIMD', 1], ['WASM_SCALAR', 0]]) {
    const e = await kernels(name);
    assert.equal(e.has_simd(), simd);
    e.band_alloc(w, h);
    const mem = new Uint8Array(e.memory.buffer);
    mem.set(src, e.band_src());
    mem.set(mask, e.band_mask());
    mem.set(bg, e.band_bg());
    e.process(p.top, p.rows, p.y0, p.fullW, p.fullH, p.denoise, p.sharpen, p.exposure, p.contrast, p.saturation, p.temperature, p.vignette, p.bgMode, p.bgColor);
    const out = new Uint8Array(e.memory.buffer, e.band_out(), w * p.rows * 4);
    let worst = 0;
    for (let i = 0; i < out.length; i++) worst = Math.max(worst, Math.abs(out[i] - b.out[i]));
    assert.ok(worst <= 1, `${name} differs from JavaScript by ${worst}/255`);
  }
});

test('mask enlargement, refinement and background blur run', async () => {
  const e = await kernels('WASM_SIMD');
  const [w, h] = [120, 80];
  e.image_alloc(w, h);
  const small = e.small_alloc(16);
  new Uint8Array(e.memory.buffer).set([0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255, 255], small);
  e.upscale_mask(4, 4, w, h);
  let m = new Uint8Array(e.memory.buffer, e.mask_ptr(), w * h);
  assert.equal(m[0], 0);
  assert.equal(m[w - 1], 255);
  e.refine_mask(w, h, 3, 0.0008);
  m = new Uint8Array(e.memory.buffer, e.mask_ptr(), w * h);
  assert.ok(m[w - 1] > 200 && m[0] < 50);
  e.bokeh(w, h, 12);
  assert.equal(new Uint8Array(e.memory.buffer, e.out_ptr(), 4)[3], 255);
});

test('relief/ holds the depth AI and the single-threaded engine', () => {
  const relief = new URL('../demo/relief/', import.meta.url);
  for (const f of ['index.html', 'ort.wasm-core.min.js', 'ort-wasm-simd.wasm', 'ort-wasm.wasm', '.htaccess']) {
    assert.ok(statSync(new URL(f, relief)).size > 0, `relief/${f} missing`);
  }
  assert.ok(statSync(new URL('depth-anything-v2-small-q8.onnx', relief)).size > 30e6, 'the depth model is missing or truncated');
  const page = readFileSync(new URL('index.html', relief), 'utf8');
  assert.ok(page.includes('numThreads = 1'), 'the AI must run single-threaded (iOS)');
});

test('causette/ ships the chat engine with an iOS-safe single-threaded build', () => {
  const dir = new URL('../demo/causette/', import.meta.url);
  for (const f of ['index.html', 'wllama/index.js', 'wllama/single-thread/wllama.wasm', 'wllama/multi-thread/wllama.wasm', '.htaccess']) {
    assert.ok(statSync(new URL(f, dir)).size > 0, `causette/${f} missing`);
  }
  // The single-threaded engine must use ordinary 32-bit memory: iOS refuses a
  // 4 GB shared one, and Safari cannot parse a 64-bit one ("Memory64 is not enabled").
  const flags = memoryFlags(readFileSync(new URL('wllama/single-thread/wllama.wasm', dir)));
  assert.notEqual(flags, null, 'no memory found');
  assert.equal(flags & 2, 0, 'the single-threaded engine declares a shared memory');
  assert.equal(flags & 4, 0, 'the single-threaded engine declares a 64-bit memory');
  const page = readFileSync(new URL('index.html', dir), 'utf8');
  assert.ok(page.includes('n_threads: 1'), 'iOS must be kept on one thread');
  // A Wllama instance cannot load twice ("Module is already initialized"):
  // each attempt must use a fresh instance and shut the failed one down.
  const attemptBody = page.slice(page.indexOf('async function attemptV2(url, settings) {'), page.indexOf('// ---------- wllama 3'));
  assert.ok(attemptBody.includes('const w = new Wllama('), 'each attempt must create its own Wllama instance');
  assert.ok(page.includes('w.exit()'), 'a failed instance must be shut down');
  // iOS: reading the model back from OPFS fails ("UnknownError"), so the model
  // is streamed straight into the engine instead of going through wllama's cache.
  assert.ok(page.includes('w.loadModel([opened.source]'), 'the model must be streamed into the engine');
  assert.ok(!page.includes('loadModelFromUrl'), 'loadModelFromUrl goes through OPFS, which fails on iOS');
});

test('causette/ ?moteur=v3 ships wllama 3 with a Safari build that iOS can allocate', () => {
  const dir = new URL('../demo/causette/', import.meta.url);
  for (const f of ['wllama3/index.js', 'wllama3/wllama.wasm', 'wllama3/compat/wllama.wasm', 'wllama3/compat/wllama.js']) {
    assert.ok(statSync(new URL(f, dir)).size > 0, `causette/${f} missing`);
  }
  // Safari has no 64-bit memory: the compat build must be 32-bit.
  const flags = memoryFlags(readFileSync(new URL('wllama3/compat/wllama.wasm', dir)));
  assert.notEqual(flags, null, 'no memory found in the compat build');
  assert.equal(flags & 4, 0, 'the compat build declares a 64-bit memory');
  // Its glue asks for a 4 GB shared memory, which iOS refuses ("RangeError: Out of memory");
  // the page lowers that ceiling by replacing this exact text.
  const page = readFileSync(new URL('index.html', dir), 'utf8');
  const pattern = /const COMPAT_MEMORY = "([^"]+)";/.exec(page)?.[1];
  assert.ok(pattern, 'COMPAT_MEMORY missing from index.html');
  const glue = readFileSync(new URL('wllama3/compat/wllama.js', dir), 'utf8');
  assert.equal(glue.split(pattern).length - 1, 1, `the compat glue no longer contains "${pattern}" exactly once`);
  assert.ok(page.includes('worker: { code }'), 'the patched glue must be handed to wllama');
  // wllama's own Memory64 check passes on iOS Safari, which then cannot parse the
  // default build: the page replaces that check, found by this exact text.
  const check = /const MEM64_CHECK = '([^']+)';/.exec(page)?.[1];
  assert.ok(check, 'MEM64_CHECK missing from index.html');
  const bundle = readFileSync(new URL('wllama3/index.js', dir), 'utf8');
  assert.equal(bundle.split(check).length - 1, 1, 'the wllama 3 bundle no longer contains its Memory64 check exactly once');
  // wllama 3.8 reports success when llama.cpp could not read the file.
  assert.ok(page.includes('hparams.nLayer > 0'), 'a load that read no layers must count as a failure');
});
