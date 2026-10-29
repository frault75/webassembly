import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import vm from 'node:vm';
import { MODEL_BYTES, MODEL_URL, plan, weight, toWav } from '../demo/karaoke/separate.js';
import { memoryFlags } from './wasm.js';

// demo/karaoke/ is a folder to upload as is; its AI files come from demo/karaoke/build/build.mjs
// (needs Python and the network); these tests check the committed folder without either.
const dir = new URL('../demo/karaoke/', import.meta.url);
const read = (f) => readFileSync(new URL(f, dir));
const text = (f) => readFileSync(new URL(f, dir), 'utf8');

function dsp() {
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(text('dsp.js'), ctx);
  return ctx.KaraokeDSP;
}

test('karaoke/ holds everything a static host needs', () => {
  for (const f of ['index.html', 'separate.js', 'worker.js', 'dsp.js', 'ort.wasm-core.min.js', 'ort-wasm-simd.wasm', 'ort-wasm.wasm', '.htaccess', 'LICENCES.txt', 'build/build.mjs', 'build/scnet_dynamic.py']) {
    assert.ok(statSync(new URL(f, dir)).size > 0, `${f} missing`);
  }
  assert.equal(statSync(new URL('scnet.onnx', dir)).size, MODEL_BYTES, 'scnet.onnx is missing, truncated, or MODEL_BYTES in separate.js is stale');
  const model = read('scnet.onnx');
  assert.ok(model.includes('mix_spec') && model.includes('frames'), 'the model must take mix_spec with a free number of frames');
  assert.ok(text('ort.wasm-core.min.js').includes('ONNX Runtime Web v1.18.0'), 'ONNX Runtime Web must stay at 1.18, the last single-threaded build');
});

// iOS refuses the 4 GB shared memory of the multi-threaded engine ("RangeError: Out of memory")
// and Safari cannot parse a 64-bit one: every WebAssembly file shipped must use ordinary memory.
test('every WebAssembly file in karaoke/ has a non-shared 32-bit memory', () => {
  const files = readdirSync(dir).filter((f) => f.endsWith('.wasm'));
  assert.ok(files.length >= 2);
  for (const f of files) {
    const flags = memoryFlags(read(f));
    assert.notEqual(flags, null, `${f}: no memory section`);
    assert.equal(flags & 2, 0, `${f} declares a shared memory`);
    assert.equal(flags & 4, 0, `${f} declares a 64-bit memory, which Safari cannot parse`);
  }
  const worker = text('worker.js');
  assert.ok(worker.includes('numThreads = 1'), 'the AI must run single-threaded (iOS)');
});

test('the engine is a DOM-free module that finds its files from its own URL', () => {
  const src = text('separate.js');
  assert.ok(!/\bdocument\b|\bwindow\./.test(src), 'separate.js must not touch the page');
  assert.ok(MODEL_URL.endsWith('/demo/karaoke/scnet.onnx'), MODEL_URL);
  assert.ok(src.includes('new URL(path, import.meta.url)'), 'paths must resolve against import.meta.url (Causette imports it from another folder)');
  for (const name of ['separate', 'toWav', 'release', 'decode']) assert.match(src, new RegExp(`export (async )?function ${name}\\(`));
  // Nothing is fetched from another site: the song never leaves the device.
  for (const f of ['index.html', 'separate.js', 'worker.js', 'dsp.js']) assert.ok(!/https?:\/\//.test(text(f)), `${f} refers to another site`);
});

test('istft(stft(x)) gives x back, and the stereo STFT matches a direct DFT', () => {
  const D = dsp();
  const T = 24, L = (T - 1) * D.HOP;
  const x0 = Float32Array.from({ length: L }, (_, i) => Math.sin(i * 0.013) * 0.5 + (((i * 7919) % 97) / 400 - 0.12));
  const x1 = Float32Array.from({ length: L }, (_, i) => Math.cos(i * 0.007) * 0.4 + (((i * 104729) % 89) / 300 - 0.15));
  const spec = D.spectrogram(x0, x1, T);
  // a direct DFT of a few bins of the first frame (reflect-padded) and of a middle one
  const plane = D.BINS * T;
  for (const m of [0, 11]) {
    for (const k of [0, 1, 37, 1000, D.BINS - 1]) {
      for (const [c, x] of [[0, x0], [1, x1]]) {
        let re = 0, im = 0;
        for (let i = 0; i < D.N_FFT; i++) {
          const v = x[D.reflectIndex(m * D.HOP - D.N_FFT / 2 + i, L)];
          re += v * Math.cos((2 * Math.PI * k * i) / D.N_FFT);
          im -= v * Math.sin((2 * Math.PI * k * i) / D.N_FFT);
        }
        const o = k * T + m;
        assert.ok(Math.abs(spec[2 * c * plane + o] - re * D.SCALE) < 1e-4, `channel ${c}, frame ${m}, bin ${k}: real part`);
        assert.ok(Math.abs(spec[(2 * c + 1) * plane + o] - im * D.SCALE) < 1e-4, `channel ${c}, frame ${m}, bin ${k}: imaginary part`);
      }
    }
  }
  // the model's output holds 4 sources; put the input spectrogram in the last one (vocals)
  const out = new Float32Array(16 * plane);
  out.set(spec, 12 * plane);
  const y0 = new Float32Array(L), y1 = new Float32Array(L);
  D.waveform(out, 12, T, y0, y1);
  let worst = 0;
  for (let i = 0; i < L; i++) worst = Math.max(worst, Math.abs(y0[i] - x0[i]), Math.abs(y1[i] - x1[i]));
  assert.ok(worst < 1e-5, `round trip error ${worst}`);
});

test('the segments cross-fade to exactly 1 over the whole song', () => {
  const L = 475 * 1024, O = Math.round(L * 0.1);
  for (const N of [1, 1000, L - O, L, 2 * L, 10 * 44100, 3 * 60 * 44100 + 17]) {
    const starts = plan(N, L, O);
    assert.equal(starts[0], -O);
    const sum = new Float64Array(N);
    for (const s of starts) for (let i = Math.max(0, -s); i < Math.min(L, N - s); i++) sum[s + i] += weight(i, L, O);
    let worst = 0;
    for (let i = 0; i < N; i++) worst = Math.max(worst, Math.abs(sum[i] - 1));
    assert.ok(worst < 1e-9, `N = ${N}: weights sum to 1 ± ${worst}`);
  }
  // three minutes take 19 segments of 11 s
  assert.equal(plan(180 * 44100, L, O).length, 19);
});

test('toWav writes a 16-bit PCM WAV', async () => {
  const left = Float32Array.from([0, 0.5, -0.5, 1, -1, 2]);
  const right = Float32Array.from([0.25, -0.25, 0, 0.75, -0.75, -2]);
  const blob = toWav([left, right], 44100);
  assert.equal(blob.type, 'audio/wav');
  const b = Buffer.from(await blob.arrayBuffer());
  assert.equal(b.length, 44 + left.length * 4);
  assert.equal(b.toString('ascii', 0, 4), 'RIFF');
  assert.equal(b.toString('ascii', 8, 16), 'WAVEfmt ');
  assert.equal(b.readUInt16LE(20), 1); // PCM
  assert.equal(b.readUInt16LE(22), 2); // channels
  assert.equal(b.readUInt32LE(24), 44100);
  assert.equal(b.readUInt16LE(34), 16);
  assert.equal(b.readUInt32LE(40), left.length * 4);
  const samples = Array.from({ length: left.length * 2 }, (_, i) => b.readInt16LE(44 + 2 * i));
  assert.deepEqual(samples, [0, 8192, 16384, -8192, -16383, 0, 32767, 24575, -32767, -24575, 32767, -32767]);
});
