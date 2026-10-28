import { OP } from './wasm.js';

// Parameter kinds:
//   i32 f64 bool str  exactly that type
//   num               i32 or f64; an i32 is converted to f64 (drawing coordinates, sizes)
//   any               str, i32, f64 or bool (printing)
//   T                 i32 or f64, the same for every T parameter; the result is T
//
// Implementations:
//   op       native WebAssembly instructions applied after the arguments
//   host     a function imported from the page (module, field)
//   hostAny  like host, with the field suffixed by the type of the first argument
//   special  emitted by codegen by name

const p = (name, type) => ({ name, type });

export const NAMESPACES = {
  io: {
    print: { params: [p('value', 'any')], ret: 'void', hostAny: ['io', 'print'], doc: 'print a value on its own line (console panel, or the terminal with `clair run`)' },
  },
  math: {
    sqrt: { params: [p('x', 'f64')], ret: 'f64', op: [OP.f64_sqrt] },
    floor: { params: [p('x', 'f64')], ret: 'f64', op: [OP.f64_floor] },
    ceil: { params: [p('x', 'f64')], ret: 'f64', op: [OP.f64_ceil] },
    trunc: { params: [p('x', 'f64')], ret: 'f64', op: [OP.f64_trunc] },
    round: { params: [p('x', 'f64')], ret: 'f64', special: 'round', doc: 'halves round up, like JavaScript Math.round' },
    abs: { params: [p('x', 'T')], ret: 'T', special: 'abs' },
    min: { params: [p('a', 'T'), p('b', 'T')], ret: 'T', special: 'min' },
    max: { params: [p('a', 'T'), p('b', 'T')], ret: 'T', special: 'max' },
    clamp: { params: [p('x', 'T'), p('lo', 'T'), p('hi', 'T')], ret: 'T', special: 'clamp' },
    sin: { params: [p('x', 'f64')], ret: 'f64', host: ['math', 'sin'] },
    cos: { params: [p('x', 'f64')], ret: 'f64', host: ['math', 'cos'] },
    tan: { params: [p('x', 'f64')], ret: 'f64', host: ['math', 'tan'] },
    atan2: { params: [p('y', 'f64'), p('x', 'f64')], ret: 'f64', host: ['math', 'atan2'] },
    pow: { params: [p('x', 'f64'), p('y', 'f64')], ret: 'f64', host: ['math', 'pow'] },
    exp: { params: [p('x', 'f64')], ret: 'f64', host: ['math', 'exp'] },
    log: { params: [p('x', 'f64')], ret: 'f64', host: ['math', 'log'], doc: 'natural logarithm' },
    random: { params: [], ret: 'f64', host: ['math', 'random'], doc: 'in [0, 1); seeded, so headless runs are reproducible' },
    random_int: { params: [p('lo', 'i32'), p('hi', 'i32')], ret: 'i32', host: ['math', 'random_int'], doc: 'in [lo, hi), hi excluded' },
  },
  draw: {
    clear: { params: [p('color', 'i32')], ret: 'void', host: ['draw', 'clear'], doc: 'fill the whole canvas' },
    rect: { params: [p('x', 'num'), p('y', 'num'), p('w', 'num'), p('h', 'num'), p('color', 'i32')], ret: 'void', host: ['draw', 'rect'], doc: 'filled rectangle, (x, y) is the top-left corner' },
    circle: { params: [p('x', 'num'), p('y', 'num'), p('r', 'num'), p('color', 'i32')], ret: 'void', host: ['draw', 'circle'], doc: 'filled disc centred on (x, y)' },
    line: { params: [p('x1', 'num'), p('y1', 'num'), p('x2', 'num'), p('y2', 'num'), p('width', 'num'), p('color', 'i32')], ret: 'void', host: ['draw', 'line'] },
    text: { params: [p('value', 'any'), p('x', 'num'), p('y', 'num'), p('size', 'num'), p('color', 'i32')], ret: 'void', hostAny: ['draw', 'text'], doc: 'monospace text, (x, y) is the top-left corner, size in pixels' },
    width: { params: [], ret: 'i32', host: ['draw', 'width'], doc: 'canvas width in pixels (640 by default)' },
    height: { params: [], ret: 'i32', host: ['draw', 'height'], doc: 'canvas height in pixels (480 by default)' },
  },
  color: {
    rgb: { params: [p('r', 'i32'), p('g', 'i32'), p('b', 'i32')], ret: 'i32', special: 'rgb', doc: 'each channel 0..255' },
    hsv: { params: [p('h', 'num'), p('s', 'num'), p('v', 'num')], ret: 'i32', host: ['color', 'hsv'], doc: 'h in degrees 0..360, s and v in 0..1' },
  },
  input: {
    key: { params: [p('name', 'str')], ret: 'bool', host: ['input', 'key'], doc: 'true while the key is held; names: "ArrowLeft", "Space", "Enter", "KeyW", or a letter like "w"' },
    pressed: { params: [p('name', 'str')], ret: 'bool', host: ['input', 'pressed'], doc: 'true only on the frame the key went down' },
    mouse_x: { params: [], ret: 'f64', host: ['input', 'mouse_x'] },
    mouse_y: { params: [], ret: 'f64', host: ['input', 'mouse_y'] },
    mouse_down: { params: [], ret: 'bool', host: ['input', 'mouse_down'] },
  },
  time: {
    now: { params: [], ret: 'f64', host: ['time', 'now'], doc: 'seconds since the program started' },
  },
};

export const NAMESPACE_CONSTANTS = {
  math: {
    PI: { type: 'f64', value: Math.PI },
    TAU: { type: 'f64', value: Math.PI * 2 },
    E: { type: 'f64', value: Math.E },
  },
  color: {
    BLACK: { type: 'i32', value: 0x000000 },
    WHITE: { type: 'i32', value: 0xffffff },
    GRAY: { type: 'i32', value: 0x808080 },
    RED: { type: 'i32', value: 0xff3b30 },
    ORANGE: { type: 'i32', value: 0xff9500 },
    YELLOW: { type: 'i32', value: 0xffcc00 },
    GREEN: { type: 'i32', value: 0x34c759 },
    CYAN: { type: 'i32', value: 0x32d2f0 },
    BLUE: { type: 'i32', value: 0x007aff },
    PURPLE: { type: 'i32', value: 0xaf52de },
    PINK: { type: 'i32', value: 0xff2d55 },
  },
};

export const GLOBAL_BUILTINS = {
  len: { params: [p('array', 'array')], ret: 'i32', doc: 'number of elements of a global array (a compile-time constant)' },
  assert: { params: [p('cond', 'bool')], ret: 'void', doc: 'stop with an error if cond is false' },
  assert_eq: { params: [p('actual', 'T'), p('expected', 'T')], ret: 'void', doc: 'stop with an error showing both values if they differ (i32, f64 or bool)' },
  panic: { params: [p('message', 'str')], ret: 'void', doc: 'stop the program with a message' },
};

export const TYPE_NAMES = new Set(['i32', 'f64', 'bool', 'str']);

// Entry points the page calls, with their required signatures.
export const ENTRY_POINTS = {
  main: { params: [], ret: null },
  frame: { params: ['f64'], ret: null },
  on_click: { params: ['f64', 'f64'], ret: null },
};

export function signature(qualified, spec) {
  const params = spec.params.map((x) => `${x.name}: ${x.type}`).join(', ');
  return `${qualified}(${params})${spec.ret && spec.ret !== 'void' ? ' -> ' + spec.ret : ''}`;
}

// Bare names an agent might reach for, mapped to the real built-in.
export const ALIASES = {
  print: 'io.print', println: 'io.print', console: 'io.print', log: 'io.print',
  sqrt: 'math.sqrt', floor: 'math.floor', ceil: 'math.ceil', round: 'math.round', abs: 'math.abs',
  min: 'math.min', max: 'math.max', clamp: 'math.clamp', sin: 'math.sin', cos: 'math.cos',
  tan: 'math.tan', atan2: 'math.atan2', pow: 'math.pow', random: 'math.random', rand: 'math.random',
  rgb: 'color.rgb', hsv: 'color.hsv', rect: 'draw.rect', fillRect: 'draw.rect', circle: 'draw.circle',
  clear: 'draw.clear', line: 'draw.line', text: 'draw.text', fillText: 'draw.text', now: 'time.now',
  PI: 'math.PI', Math: 'math', canvas: 'draw', ctx: 'draw', console_log: 'io.print', length: 'len',
};
