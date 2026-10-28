import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// demo/galaxies.html is built by demo/galaxies/build.mjs (needs Rust); this test
// checks the committed file without Rust: both embedded modules load and compute
// the same gravity as a plain JavaScript reference.
const html = readFileSync(new URL('../demo/galaxies.html', import.meta.url), 'utf8');

function embedded(name) {
  const m = new RegExp(`const ${name} = "([A-Za-z0-9+/=]+)"`).exec(html);
  assert.ok(m, `${name} is not embedded: run node demo/galaxies/build.mjs`);
  return Buffer.from(m[1], 'base64');
}

test('galaxies.html embeds both WebAssembly variants, matching plain JavaScript', async () => {
  const n = 64;
  const eps2 = 0.0025;
  const pos = Float32Array.from({ length: n * 4 }, (_, i) => (i >= 3 * n ? 0.5 + ((i * 7) % 5) / 10 : Math.sin(i * 12.9898) * 2));
  const expected = new Float64Array(n * 3);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const dx = pos[j] - pos[i];
      const dy = pos[n + j] - pos[n + i];
      const dz = pos[2 * n + j] - pos[2 * n + i];
      const r2 = dx * dx + dy * dy + dz * dz + eps2;
      const inv = pos[3 * n + j] / (r2 * Math.sqrt(r2));
      expected[i] += dx * inv;
      expected[n + i] += dy * inv;
      expected[2 * n + i] += dz * inv;
    }
  }
  for (const [name, simd] of [['WASM_SIMD', 1], ['WASM_SCALAR', 0]]) {
    const { instance } = await WebAssembly.instantiate(embedded(name));
    const e = instance.exports;
    assert.equal(e.has_simd(), simd, `${name} has the wrong SIMD flag`);
    const ptr = e.alloc(n);
    const f = new Float32Array(e.memory.buffer, ptr, n * 7);
    f.set(pos);
    e.accel(n, 0, n, eps2);
    for (let k = 0; k < n * 3; k++) {
      const got = f[4 * n + k];
      assert.ok(Math.abs(got - expected[k]) <= 1e-3 * Math.max(1, Math.abs(expected[k])), `${name}: acceleration ${k} is ${got}, expected ${expected[k]}`);
    }
  }
});

test('galaxies.html has no build placeholders left', () => {
  assert.ok(!html.includes('/*WASM_'));
});
