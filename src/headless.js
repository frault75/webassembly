// Running a compiled program without a browser: deterministic (seeded random,
// virtual clock advancing by dt each frame), drawing into a software Raster.

import { instantiate, InputState } from './runtime.js';
import { Raster } from './raster.js';

export async function runHeadless(compiled, {
  frames = 0, dt = 1 / 60, seed = 1, width = 640, height = 480, timeLimitMs = 5000, clicks = [], keys = [],
} = {}) {
  const raster = new Raster(width, height);
  const output = [];
  const input = new InputState();
  let framesRun = 0;
  let error = null;
  try {
    const m = await instantiate(compiled, {
      draw: raster, print: (s) => output.push(s), seed, input, timeLimitMs, clock: () => framesRun * dt,
    });
    if (m.has('main')) m.call('main');
    for (const [x, y] of clicks) if (m.has('on_click')) m.call('on_click', x, y);
    for (const k of keys) input.keyDown(k, k);
    if (m.has('frame')) {
      for (let i = 0; i < frames; i++) {
        m.call('frame', dt);
        framesRun++;
        input.endFrame();
      }
    }
  } catch (e) {
    error = e;
  }
  return { output, error, framesRun, raster, drawCalls: raster.calls };
}

// Each test runs in a fresh instance, so global state never leaks between tests.
export async function runTests(compiled, { seed = 1, timeLimitMs = 5000 } = {}) {
  const results = [];
  for (const t of compiled.meta.tests) {
    const output = [];
    try {
      const m = await instantiate(compiled, { draw: new Raster(64, 64), print: (s) => output.push(s), seed, timeLimitMs, clock: () => 0 });
      m.call(t.export);
      results.push({ name: t.name, line: t.line, ok: true, output });
    } catch (e) {
      results.push({ name: t.name, line: t.line, ok: false, error: e, output });
    }
  }
  return results;
}
