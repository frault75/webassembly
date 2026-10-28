# Clair language reference

Clair is a small, statically typed language that compiles to WebAssembly, in the browser or in Node, with no dependencies. It was designed to be **written by AI coding agents**. This page is the whole language: read it once and you can write correct Clair.

Design rules, and what they buy an agent:

| Rule | Why it helps |
|---|---|
| One way to write each thing | No style choice to make, nothing to guess |
| Familiar syntax (Rust/TypeScript-like) | Fluent from the first line |
| No implicit conversions between `i32` and `f64` | Numeric bugs become compile errors |
| Braces always required, `;` always required | No ambiguity, nothing that depends on layout |
| Mixing `&&`/`||` or bitwise with other operators needs parentheses | Precedence bugs cannot happen |
| Every error has a code, a line, a column and usually the exact fix | One compile-fix round instead of several |
| `test` blocks in the language | Behaviour can be checked headless |
| Headless runs are deterministic (seeded random, virtual clock) | Same input, same output, same PNG |
| `clair render` saves the canvas as a PNG | The agent can look at what it drew |

## A complete program

```
let MAX = 100;                 // compile-time constant
var x: [f64; MAX];             // global array, zero-filled
var count = 0;                 // mutable global

export fn main() {             // called once at start
  count = 10;
  for i in 0..count {          // 0, 1, ..., 9
    x[i] = (i as f64) * 50;
  }
}

export fn frame(dt: f64) {     // called every animation frame, dt in seconds
  draw.clear(color.BLACK);
  for i in 0..count {
    x[i] = (x[i] + 100 * dt) % 640;
    draw.circle(x[i], 240, 10, color.hsv(x[i], 0.8, 1));
  }
}

test "start positions" {
  main();
  assert_eq(x[3], 150.0);
}
```

## Types

| Type | Values | Notes |
|---|---|---|
| `i32` | 32-bit signed integers | wraps on overflow; `/` and `%` truncate toward zero |
| `f64` | 64-bit floats | `%` behaves like JavaScript |
| `bool` | `true`, `false` | |
| `str` | string literals | immutable; can be printed and drawn, not concatenated or compared |
| `[T; N]` | global arrays of `i32`, `f64`, `bool` or `str` | top level only, fixed size, zero-filled |

Literals: `42`, `-7`, `0xff8800`, `1_000_000`, `3.14`, `2.0`, `1e-3`, `true`, `"text"` (escapes `\n \t \" \\ \0`). A float always has a digit on both sides of the dot (`0.5`, `2.0`).

**Integer literals adapt** to the other operand or the expected type: `x * 2` is f64 when `x` is, `let y: f64 = 0;` works. **Variables never convert implicitly**: write `n as f64` or `x as i32`.

Casts: `i32 as f64`, `f64 as i32` (truncates toward zero, saturates, NaN gives 0), `bool as i32`. For i32 to bool write `n != 0`.

## Declarations

```
let NAME = 10;                    // top level: compile-time constant (literals, other constants, arithmetic)
var score = 0;                    // top level: mutable global, constant initial value
var grid: [i32; 64 * 48];         // top level: array, size is a constant expression
let palette: [i32; 3] = [0xff0000, 0x00ff00, 0x0000ff];   // read-only array with values

fn name(a: i32, b: f64) -> f64 { ... }    // function; `-> type` only if it returns a value
export fn main() { ... }                  // exported: the page can call it
test "description" { ... }                // test block, run by `clair test`
```

Inside functions: `let x = expr;` (immutable) and `var x = expr;` (mutable), both initialized. The type is inferred, or written: `var t: f64 = 0;`. Names declared in a block are visible until its `}`; an inner block may shadow an outer name. Functions can be called before their declaration. Parameters and `for` variables are immutable.

## Statements

```
x = expr;   x += expr;   x -= expr;   x *= expr;   x /= expr;   x %= expr;
a[i] = expr;   a[i] += expr;
if cond { ... } else if cond { ... } else { ... }     // cond must be bool
while cond { ... }
for i in start..end { ... }       // i32 range, end excluded; use 0..len(a) for arrays
break;   continue;   return;   return expr;
f(args);                          // a call is the only expression allowed as a statement
```

## Operators

From lowest to highest precedence:

| Operators | Operands | Result |
|---|---|---|
| `\|\|` | bool | bool (short-circuit) |
| `&&` | bool | bool (short-circuit) |
| `== != < <= > >=` | two numbers of the same type (`==`/`!=` also bool) | bool, cannot be chained |
| `\|` then `^` then `&` | i32 | i32 |
| `<< >>` | i32 | i32 (`>>` keeps the sign) |
| `+ -` | same numeric type | that type |
| `* / %` | same numeric type | that type |
| `as` | | cast |
| `-x  !x` | number / bool | |

Parentheses are **required** when mixing `&&` with `||` (`a || (b && c)`), and when a bitwise or shift operator meets any other binary operator (`(r << 16) | (g << 8) | b`).

## Entry points

The page (or `clair run` / `clair render`) calls these exports when they exist:

| Signature | Called |
|---|---|
| `export fn main()` | once at start |
| `export fn frame(dt: f64)` | every animation frame; `dt` is the time since the previous frame, in seconds (at most 0.1) |
| `export fn on_click(x: f64, y: f64)` | on click or tap, in canvas pixels |

The canvas is 640×480 by default, origin top-left, y down. Colours are `i32` in `0xRRGGBB`.

## Built-ins

Parameter kinds: `num` accepts `i32` or `f64` (converted to f64); `any` accepts `str`, `i32`, `f64` or `bool`; `T` is `i32` or `f64`, the same for every `T` parameter, and the result has that type.

**io**
- `io.print(value: any)`: prints a line (console panel, or the terminal with `clair run`)

**draw**
- `draw.clear(color: i32)`: fills the whole canvas
- `draw.rect(x: num, y: num, w: num, h: num, color: i32)`: filled rectangle, top-left corner at (x, y)
- `draw.circle(x: num, y: num, r: num, color: i32)`: filled disc centred on (x, y)
- `draw.line(x1: num, y1: num, x2: num, y2: num, width: num, color: i32)`
- `draw.text(value: any, x: num, y: num, size: num, color: i32)`: monospace text, top-left at (x, y), size in pixels
- `draw.width() -> i32`, `draw.height() -> i32`

**color**
- `color.rgb(r: i32, g: i32, b: i32) -> i32`: channels 0..255
- `color.hsv(h: num, s: num, v: num) -> i32`: hue in degrees, s and v in 0..1
- constants: `color.BLACK`, `color.WHITE`, `color.GRAY`, `color.RED`, `color.ORANGE`, `color.YELLOW`, `color.GREEN`, `color.CYAN`, `color.BLUE`, `color.PURPLE`, `color.PINK`

**math**
- `math.sqrt`, `math.floor`, `math.ceil`, `math.trunc`, `math.round`: `(x: f64) -> f64` (`round` sends halves up, like JavaScript)
- `math.sin`, `math.cos`, `math.tan`, `math.exp`, `math.log`: `(x: f64) -> f64`
- `math.atan2(y: f64, x: f64) -> f64`, `math.pow(x: f64, y: f64) -> f64`
- `math.abs(x: T) -> T`, `math.min(a: T, b: T) -> T`, `math.max(a: T, b: T) -> T`, `math.clamp(x: T, lo: T, hi: T) -> T`
- `math.random() -> f64` in [0, 1), `math.random_int(lo: i32, hi: i32) -> i32` in [lo, hi)
- constants: `math.PI`, `math.TAU`, `math.E`

**input**
- `input.key(name: str) -> bool`: true while the key is held
- `input.pressed(name: str) -> bool`: true only during the frame the key went down
- `input.mouse_x() -> f64`, `input.mouse_y() -> f64`, `input.mouse_down() -> bool`

Key names are case-insensitive: `"ArrowLeft"`, `"ArrowRight"`, `"ArrowUp"`, `"ArrowDown"` (or `"left"`...), `"Space"`, `"Enter"`, `"Escape"`, digits `"1"`, and letters. A letter names a **physical position**: `"w"`, `"a"`, `"s"`, `"d"` are WASD on QWERTY and ZQSD on AZERTY. The typed character also works (`"z"` on AZERTY).

**time**
- `time.now() -> f64`: seconds since the program started (virtual time in headless runs)

**Global functions**
- `len(array) -> i32`: number of elements, known at compile time
- `assert(cond: bool)`: stops with R0002 if false
- `assert_eq(actual: T, expected: T)`: for i32, f64 (relative tolerance 1e-9) or bool; shows both values when they differ
- `panic(message: str)`: stops the program with a message

## What Clair does not have (yet)

Structs, methods, closures, string operations, dynamic allocation, local arrays, modules and imports. Use one global array per field (`var px: [f64; N]; var py: [f64; N];`) and plain functions.

## Command line

```
node cli/clair.js check  file.clair [--json]                 # type-check
node cli/clair.js test   file.clair [--json]                 # run test blocks
node cli/clair.js run    file.clair [--frames N] [--json]    # run headless, print output
node cli/clair.js render file.clair -o out.png [--frames N] [--click X,Y] [--key Name] [--json]
node cli/clair.js build  file.clair -o out.wasm
node cli/clair.js explain E0201
node cli/clair.js api                                        # every built-in with its signature
```

With `--json`, diagnostics are objects: `{ "severity", "code", "message", "line", "col", "endLine", "endCol", "hint"?, "trace"? }`. Exit status: 0 success, 1 errors or failing tests, 2 bad usage.

## Error codes

Compile errors:

| Code | Meaning |
|---|---|
| E0001 | unexpected character |
| E0002 | unterminated or single-quoted string |
| E0003 | invalid number literal |
| E0100 | syntax error |
| E0101 | missing `;` |
| E0102 | braces required around a body |
| E0103 | syntax from another language (`++`, `===`, ternary, C `for`, `function`, `const`, `let mut`...) |
| E0104 | operators mixed without parentheses |
| E0105 | chained comparison |
| E0200 | unknown name (hint: closest name, or the right built-in) |
| E0201 | mismatched types (hint: the cast to add) |
| E0202 | wrong number of arguments (hint: the signature) |
| E0203 | not a function |
| E0204 | unknown member of a namespace (hint: closest member, or the full list) |
| E0205 | assignment to something immutable |
| E0206 | missing `return` on some path |
| E0207 | invalid cast |
| E0208 | duplicate definition |
| E0209 | `break`/`continue` outside a loop |
| E0210 | invalid use of an array |
| E0211 | global initializer is not a constant |
| E0212 | wrong signature for `main`, `frame` or `on_click`, or not exported |
| E0213 | `return` with or without a value in the wrong function |
| E0214 | invalid operand types |
| E0215 | reserved name |
| E0216 | unknown type |
| E0217 | invalid array declaration |
| W0001 | warning: nothing to run (no `main` or `frame`) |

Runtime errors carry the source line and the chain of calls:

| Code | Meaning |
|---|---|
| R0001 | index out of bounds |
| R0002 | assertion failed |
| R0003 | integer division by zero |
| R0004 | `panic` |
| R0005 | still running after the time limit (infinite loop?) |
| R0006 | stack overflow (runaway recursion) |
| R0009 | other WebAssembly trap |
