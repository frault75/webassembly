// The host side of a Clair program: the functions its WebAssembly imports
// (io, math, draw, color, input, time, rt), shared by the browser and by Node.

import { FUEL } from './codegen.js';
import { CATALOG } from './diagnostics.js';

const decoder = new TextDecoder();

const RUNTIME_HINTS = {
  R0001: 'check the index against `len(array)` before using it',
  R0003: 'guard the division with `if d != 0 { ... }`',
  R0005: 'make sure the loop condition eventually becomes false (or add a `break`)',
  R0006: 'check the base case of the recursive function',
};

export class ClairRuntimeError extends Error {
  constructor(code, message, line) {
    super(message);
    this.code = code;
    this.line = line;
    this.trace = [];
  }

  // Same shape as a compile-time diagnostic, plus the call trace.
  toDiagnostic(source) {
    const text = source?.split('\n')[(this.line ?? 1) - 1] ?? '';
    const col = text.length - text.trimStart().length + 1;
    const d = {
      severity: 'error',
      code: this.code,
      message: this.message,
      line: this.line ?? 1,
      col,
      endLine: this.line ?? 1,
      endCol: Math.max(col + 1, text.trimEnd().length + 1),
    };
    const hint = RUNTIME_HINTS[this.code];
    if (hint) d.hint = hint;
    if (this.trace.length) d.trace = this.trace;
    return d;
  }
}

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hsv(h, s, v) {
  h = (((h % 360) + 360) % 360) / 60;
  s = Math.min(1, Math.max(0, s));
  v = Math.min(1, Math.max(0, v));
  const c = v * s;
  const x = c * (1 - Math.abs((h % 2) - 1));
  const m = v - c;
  const [r, g, b] = h < 1 ? [c, x, 0] : h < 2 ? [x, c, 0] : h < 3 ? [0, c, x] : h < 4 ? [0, x, c] : h < 5 ? [x, 0, c] : [c, 0, x];
  const to = (n) => Math.round((n + m) * 255);
  return (to(r) << 16) | (to(g) << 8) | to(b);
}

export function formatF64(v) {
  return Number.isInteger(v) && Math.abs(v) < 1e21 ? v.toFixed(1) : String(v);
}

const KEY_ALIASES = { ' ': 'space', spacebar: 'space', left: 'arrowleft', right: 'arrowright', up: 'arrowup', down: 'arrowdown', esc: 'escape', return: 'enter' };
const normKey = (k) => {
  const lower = String(k).toLowerCase();
  return KEY_ALIASES[lower] ?? lower;
};

// Keyboard and pointer state. Each key is known by its physical code ("KeyW", so
// WASD works on AZERTY too), by the letter at that position ("w"), and by the
// character it types ("z" on AZERTY).
export class InputState {
  constructor() {
    this.down = new Set();
    this.justPressed = new Set();
    this.mouseX = 0;
    this.mouseY = 0;
    this.mouseDown = false;
  }

  static names(code, key) {
    const names = new Set([normKey(code), normKey(key)]);
    const m = /^(Key|Digit|Numpad)(.)$/.exec(code ?? '');
    if (m) names.add(m[2].toLowerCase());
    names.delete('');
    names.delete('undefined');
    return names;
  }

  keyDown(code, key) {
    for (const n of InputState.names(code, key)) {
      if (!this.down.has(n)) this.justPressed.add(n);
      this.down.add(n);
    }
  }

  keyUp(code, key) {
    for (const n of InputState.names(code, key)) this.down.delete(n);
  }

  key(name) { return this.down.has(normKey(name)); }
  pressed(name) { return this.justPressed.has(normKey(name)); }
  endFrame() { this.justPressed.clear(); }
}

function lineAt(sourceMap, offset) {
  let lo = 0;
  let hi = sourceMap.length - 1;
  let line;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (sourceMap[mid][0] <= offset) {
      line = sourceMap[mid][1];
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return line;
}

// Clair frames from an engine stack trace (V8 and Firefox both print `wasm-function[i]:0xoffset`).
function clairTrace(stack, meta) {
  const frames = [];
  for (const m of String(stack ?? '').matchAll(/wasm-function\[(\d+)\]:0x([0-9a-f]+)/g)) {
    const name = meta.functionNames?.[Number(m[1])] ?? `function ${m[1]}`;
    if (name.includes('.')) continue; // an import (rt.oob, io.print_i32...), not user code
    frames.push({ fn: name, line: lineAt(meta.sourceMap, parseInt(m[2], 16)) });
  }
  return frames;
}

export function toRuntimeError(e, meta) {
  let err = e;
  if (!(e instanceof ClairRuntimeError)) {
    const msg = String(e?.message ?? e);
    if (e instanceof RangeError && /call stack/i.test(msg)) {
      err = new ClairRuntimeError('R0006', 'stack overflow: recursion too deep');
    } else if (/divide by zero|remainder by zero|division by zero/i.test(msg)) {
      err = new ClairRuntimeError('R0003', 'integer division by zero');
    } else if (/overflow/i.test(msg)) {
      err = new ClairRuntimeError('R0003', 'integer overflow in division (-2147483648 / -1)');
    } else {
      err = new ClairRuntimeError('R0009', `runtime trap: ${msg}`);
    }
  }
  err.trace = clairTrace(e?.stack, meta);
  if (err.line == null) err.line = err.trace[0]?.line;
  return err;
}

// instantiate(compiled, options) -> { instance, call(name, ...args), has(name) }
// options.draw is a backend with clear/rect/circle/line/text and width/height
// (CanvasBackend in the browser, Raster headless).
export async function instantiate(compiled, {
  draw,
  print = (s) => console.log(s),
  seed = (Math.random() * 2 ** 32) >>> 0,
  input = new InputState(),
  clock,
  timeLimitMs = 5000,
} = {}) {
  const { meta } = compiled;
  let memory = null;
  let callStart = 0;
  const wall = () => (globalThis.performance ?? Date).now();
  const start = wall();
  const now = clock ?? (() => (wall() - start) / 1000);
  const random = mulberry32(seed);

  const str = (ptr) => {
    const len = new DataView(memory.buffer).getUint32(ptr, true);
    return decoder.decode(new Uint8Array(memory.buffer, ptr + 4, len));
  };
  const fail = (code, message, line) => {
    throw new ClairRuntimeError(code, message, line);
  };
  const text = (value, x, y, size, color) => draw.text(value, x, y, size, color);

  const imports = {
    io: {
      print_str: (p) => print(str(p)),
      print_i32: (v) => print(String(v)),
      print_f64: (v) => print(formatF64(v)),
      print_bool: (v) => print(v ? 'true' : 'false'),
    },
    math: {
      sin: Math.sin, cos: Math.cos, tan: Math.tan, atan2: Math.atan2, pow: Math.pow, exp: Math.exp, log: Math.log,
      random: () => random(),
      random_int: (lo, hi) => (hi <= lo ? lo : lo + Math.floor(random() * (hi - lo))),
    },
    draw: {
      clear: (c) => draw.clear(c),
      rect: (x, y, w, h, c) => draw.rect(x, y, w, h, c),
      circle: (x, y, r, c) => draw.circle(x, y, r, c),
      line: (x1, y1, x2, y2, w, c) => draw.line(x1, y1, x2, y2, w, c),
      text_str: (p, x, y, s, c) => text(str(p), x, y, s, c),
      text_i32: (v, x, y, s, c) => text(String(v), x, y, s, c),
      text_f64: (v, x, y, s, c) => text(formatF64(v), x, y, s, c),
      text_bool: (v, x, y, s, c) => text(v ? 'true' : 'false', x, y, s, c),
      width: () => draw.width,
      height: () => draw.height,
    },
    color: { hsv },
    input: {
      key: (p) => (input.key(str(p)) ? 1 : 0),
      pressed: (p) => (input.pressed(str(p)) ? 1 : 0),
      mouse_x: () => input.mouseX,
      mouse_y: () => input.mouseY,
      mouse_down: () => (input.mouseDown ? 1 : 0),
    },
    time: { now: () => now() },
    rt: {
      oob: (i, len, id, line) => fail('R0001', `index ${i} is out of bounds for \`${meta.arrays[id]}\` (length ${len})`, line),
      assert_fail: (line) => fail('R0002', 'assertion failed', line),
      assert_eq_i32: (a, b, line) => { if (a !== b) fail('R0002', `assert_eq failed: left is ${a}, right is ${b}`, line); },
      assert_eq_bool: (a, b, line) => { if (!!a !== !!b) fail('R0002', `assert_eq failed: left is ${!!a}, right is ${!!b}`, line); },
      assert_eq_f64: (a, b, line) => {
        const close = Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b)) || (Number.isNaN(a) && Number.isNaN(b));
        if (!close) fail('R0002', `assert_eq failed: left is ${formatF64(a)}, right is ${formatF64(b)}`, line);
      },
      panic: (p, line) => fail('R0004', `panic: ${str(p)}`, line),
      fuel: (line) => {
        if (wall() - callStart > timeLimitMs) fail('R0005', `still running after ${timeLimitMs / 1000} s: infinite loop?`, line);
        return FUEL;
      },
    },
  };

  const { instance } = await WebAssembly.instantiate(compiled.wasm, imports);
  memory = instance.exports.memory;
  return {
    instance,
    has: (name) => typeof instance.exports[name] === 'function',
    call(name, ...args) {
      callStart = wall();
      try {
        return instance.exports[name](...args);
      } catch (e) {
        throw toRuntimeError(e, meta);
      }
    },
  };
}

export function explain(code) {
  return CATALOG[code];
}
