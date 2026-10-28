// Diagnostics: every error has a stable code, a precise location and, whenever the
// compiler can tell, a hint that is the actual fix. `clair explain <code>` prints CATALOG.

export class ClairError extends Error {
  constructor(diag) {
    super(diag.message);
    this.diag = diag;
  }
}

export function diag(code, message, loc, hint) {
  const d = {
    severity: code.startsWith('W') ? 'warning' : 'error',
    code,
    message,
    line: loc?.line ?? 1,
    col: loc?.col ?? 1,
    endLine: loc?.endLine ?? loc?.line ?? 1,
    endCol: loc?.endCol ?? (loc?.col ?? 1) + 1,
  };
  if (hint) d.hint = hint;
  return d;
}

// Rust-like text rendering with the offending source line underlined.
export function formatDiagnostic(d, source, file = 'input.clair') {
  const lines = source.split('\n');
  const text = lines[d.line - 1] ?? '';
  const num = String(d.line);
  const pad = ' '.repeat(num.length);
  const width = d.endLine === d.line ? Math.max(1, d.endCol - d.col) : Math.max(1, text.length - d.col + 1);
  let out = `${d.severity}[${d.code}]: ${d.message}\n`;
  out += `${pad}--> ${file}:${d.line}:${d.col}\n`;
  out += `${pad} |\n`;
  out += `${num} | ${text}\n`;
  out += `${pad} | ${' '.repeat(Math.max(0, d.col - 1))}${'^'.repeat(width)}\n`;
  if (d.hint) out += `${pad} = hint: ${d.hint}\n`;
  return out;
}

export function levenshtein(a, b) {
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = tmp;
    }
  }
  return prev[b.length];
}

export function closest(word, candidates) {
  let best = null;
  let bestScore = Infinity;
  const lower = word.toLowerCase();
  for (const c of candidates) {
    const score = levenshtein(lower, c.toLowerCase());
    if (score < bestScore) {
      best = c;
      bestScore = score;
    }
  }
  return best && bestScore <= Math.max(2, Math.floor(word.length / 3)) ? best : null;
}

export const CATALOG = {
  E0001: {
    title: 'unexpected character',
    text: 'The source contains a character that is not part of Clair (for example `@`, `$`, `#` or a backtick).',
  },
  E0002: {
    title: 'unterminated string',
    text: 'String literals use double quotes and must close on the same line.\n  wrong: let s = "hello;\n  right: let s = "hello";',
  },
  E0003: {
    title: 'invalid number literal',
    text: 'Integer literals must fit in i32 (-2147483648..4294967295 for hex). Floats need digits on both sides of the dot.\n  wrong: let x = .5;\n  right: let x = 0.5;',
  },
  E0100: {
    title: 'syntax error',
    text: 'The parser expected something else here. The message says what it expected.',
  },
  E0101: {
    title: 'missing semicolon',
    text: 'Every statement ends with `;`. Blocks (`if`, `while`, `for`, `fn`) do not.\n  wrong: var x = 1\n  right: var x = 1;',
  },
  E0102: {
    title: 'braces required',
    text: 'The body of `if`, `else`, `while`, `for` and `fn` is always a `{ ... }` block. Parentheses around the condition are optional.\n  wrong: if x > 0 return 1;\n  right: if x > 0 { return 1; }',
  },
  E0103: {
    title: 'syntax from another language',
    text: 'Clair has exactly one way to write each thing. Common substitutions:\n  function/def/func  -> fn\n  const x = 1        -> let x = 1;   (immutable)\n  let mut x = 1      -> var x = 1;   (mutable)\n  x++ / x--          -> x += 1; / x -= 1;\n  ===, !==           -> ==, !=\n  a ? b : c          -> an if/else statement\n  for (i=0;i<n;i++)  -> for i in 0..n { }\n  i in 0..=n         -> i in 0..(n + 1)',
  },
  E0104: {
    title: 'ambiguous operators: parentheses required',
    text: 'Mixing `&&` with `||`, or a bitwise/shift operator with any other binary operator, needs explicit parentheses. Precedence bugs cannot happen.\n  wrong: r << 16 | g << 8 | b\n  right: (r << 16) | (g << 8) | b',
  },
  E0105: {
    title: 'chained comparison',
    text: '`a < b < c` does not mean what it looks like. Write `a < b && b < c`.',
  },
  E0200: {
    title: 'unknown name',
    text: 'The name is not a local variable, parameter, global, function or built-in. The hint suggests the closest known name. Built-ins live in namespaces: io.print, math.sqrt, draw.rect, color.rgb, input.key, time.now.',
  },
  E0201: {
    title: 'mismatched types',
    text: 'Clair never converts between i32 and f64 implicitly (except integer literals like `2`, which adapt to f64, and the `num` parameters of built-ins). Convert with `as`.\n  wrong: let y: f64 = x * 2.5;      // x: i32\n  right: let y: f64 = (x as f64) * 2.5;',
  },
  E0202: {
    title: 'wrong number of arguments',
    text: 'The call passes a different number of arguments than the function declares. The message shows the signature.',
  },
  E0203: {
    title: 'not a function',
    text: 'Only functions and built-ins can be called.',
  },
  E0204: {
    title: 'unknown member of a built-in namespace',
    text: 'The namespace exists but has no member with that name. The message lists everything the namespace offers.',
  },
  E0205: {
    title: 'assignment to an immutable binding',
    text: '`let` bindings, parameters and `for` loop variables cannot be reassigned. Declare with `var` to make it mutable.\n  wrong: let n = 0; n += 1;\n  right: var n = 0; n += 1;',
  },
  E0206: {
    title: 'missing return',
    text: 'A function with a return type must return a value on every path. Add a final `return` or an `else` branch.',
  },
  E0207: {
    title: 'invalid cast',
    text: 'Allowed casts: i32 as f64, f64 as i32 (truncates toward zero, saturates), bool as i32. For i32 -> bool write `x != 0`.',
  },
  E0208: {
    title: 'duplicate definition',
    text: 'Two top-level items, two parameters or two variables in the same block have the same name.',
  },
  E0209: {
    title: 'break or continue outside a loop',
    text: '`break` and `continue` only work inside `while` or `for`.',
  },
  E0210: {
    title: 'invalid use of an array',
    text: 'Arrays are global, fixed-size, and used only as `a[i]`, `a[i] = v` and `len(a)`. They cannot be copied, passed or returned.',
  },
  E0211: {
    title: 'global initializer is not constant',
    text: 'Top-level `let`/`var` initializers must be computable at compile time (literals, other constants, arithmetic, math.PI...). Compute other values in `export fn main()`.',
  },
  E0212: {
    title: 'wrong signature for a host entry point',
    text: 'The page calls these exports:\n  export fn main()                     once at start\n  export fn frame(dt: f64)             every animation frame, dt in seconds\n  export fn on_click(x: f64, y: f64)   on click/tap, canvas coordinates',
  },
  E0213: {
    title: 'wrong return',
    text: 'A function without `-> type` cannot return a value, and a function with one must return a value of that type.',
  },
  E0214: {
    title: 'invalid operand types',
    text: 'Arithmetic needs two numbers of the same type, `&&`/`||`/`!` need bool, bitwise operators need i32, conditions need bool.\n  wrong: if n { }\n  right: if n != 0 { }',
  },
  E0215: {
    title: 'reserved name',
    text: 'Namespaces (io, math, draw, color, input, time), types and built-in functions cannot be redefined.',
  },
  E0216: {
    title: 'unknown type',
    text: 'Types: i32, f64, bool, str, and global arrays [T; N].\n  int -> i32, float/double/number -> f64, string -> str, boolean -> bool',
  },
  E0217: {
    title: 'invalid array declaration',
    text: 'Arrays are declared at top level with a constant size: `var cells: [i32; 100];` or `let colors: [i32; 3] = [0xff0000, 0x00ff00, 0x0000ff];`',
  },
  W0001: {
    title: 'nothing to run',
    text: 'The program exports neither `main` nor `frame`, so the page has nothing to call. Add `export fn main() { ... }`.',
  },
  R0001: { title: 'index out of bounds', text: 'An array index was negative or >= len(array). The message gives the index, the length and the line.' },
  R0002: { title: 'assertion failed', text: '`assert(cond)` or `assert_eq(a, b)` failed. assert_eq shows both values.' },
  R0003: { title: 'integer division by zero', text: 'i32 division or remainder by zero. Guard with `if d != 0 { ... }`. (f64 division by zero gives infinity instead.)' },
  R0004: { title: 'panic', text: 'The program called `panic("message")`.' },
  R0005: { title: 'too slow (infinite loop?)', text: 'A call into the program ran longer than the time limit without returning, usually a `while` whose condition never becomes false.' },
  R0006: { title: 'stack overflow', text: 'Recursion too deep, usually a recursive function missing its base case.' },
  R0009: { title: 'runtime trap', text: 'WebAssembly stopped the program. The message comes from the engine.' },
};
