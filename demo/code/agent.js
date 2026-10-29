// The coding loop of "Causette code": a small language model writes a Clair
// program from a description; the Clair compiler checks it; every error, with
// its hint (usually the exact fix), goes back to the model until it compiles.
// This is what Clair was designed for: errors precise enough for an AI to fix.

import { compile, formatDiagnostic } from "../../src/compiler.js";

// What the model needs to know about Clair, kept short: small models have a small context.
export const CHEATSHEET = `Clair rules:
- Types: i32, f64, bool, str. Variables never convert implicitly: write (n as f64) or (x as i32). Integer literals adapt: x * 2 is fine when x is f64.
- A float literal has digits on both sides of the dot: 0.5, 2.0.
- Top level only: constants \`let N = 10;\`, mutable globals \`var score = 0;\`, global arrays \`var px: [f64; N];\` (fixed size, zero-filled). No local arrays.
- Inside functions: \`let x = 1.0;\` (immutable), \`var y = 0.0;\` (mutable). Parameters and loop variables are immutable.
- Functions: \`fn name(a: f64, b: i32) -> f64 { return a; }\`. No structs, classes, closures, string concatenation.
- Statements: \`if c { } else if d { } else { }\`, \`while c { }\`, \`for i in 0..n { }\` (n excluded), \`x += 1;\`, \`break;\`. Braces and semicolons are required. No ++, no ternary, no C-style for.
- Parentheses are required to mix && with ||, or a bitwise operator with another one.
- Entry points: \`export fn main() { }\` once at start, \`export fn frame(dt: f64) { }\` every frame (dt in seconds), \`export fn on_click(x: f64, y: f64) { }\` on click or tap.
- Canvas 640x480, y down. Colours are i32 0xRRGGBB.
- draw.clear(c); draw.rect(x, y, w, h, c); draw.circle(x, y, r, c); draw.line(x1, y1, x2, y2, width, c); draw.text(value, x, y, size, c); draw.width() and draw.height() return i32.
- color.rgb(r, g, b), color.hsv(hue, s, v), color.BLACK, WHITE, GRAY, RED, ORANGE, YELLOW, GREEN, CYAN, BLUE, PURPLE, PINK.
- math.sin, cos, sqrt, floor, round, abs, min, max, clamp, atan2, pow, random() in [0, 1), random_int(lo, hi), math.PI, math.TAU.
- input.key("ArrowLeft"), input.pressed("Space"), input.mouse_x(), input.mouse_y(), input.mouse_down(); time.now().`;

// A complete program in the style expected: global arrays, main, frame, on_click.
export const EXAMPLE = `// Catch the falling stars with the mouse.
let MAX = 40;
var sx: [f64; MAX];
var sy: [f64; MAX];
var speed: [f64; MAX];
var score = 0;

fn reset(i: i32) {
  sx[i] = math.random() * 620 + 10;
  sy[i] = -math.random() * 480;
  speed[i] = 80 + math.random() * 120;
}

export fn main() {
  for i in 0..MAX {
    reset(i);
  }
}

export fn frame(dt: f64) {
  let px = input.mouse_x();
  draw.clear(0x0b1026);
  draw.rect(px - 40, 450, 80, 12, color.CYAN);
  for i in 0..MAX {
    sy[i] += speed[i] * dt;
    if sy[i] > 444 && math.abs(sx[i] - px) < 45 {
      score += 1;
      reset(i);
    } else if sy[i] > 480 {
      reset(i);
    }
    draw.circle(sx[i], sy[i], 6, color.YELLOW);
  }
  draw.text("score:", 12, 12, 18, color.WHITE);
  draw.text(score, 90, 12, 18, color.YELLOW);
}

export fn on_click(x: f64, y: f64) {
  score = 0;
}`;

export const SYSTEM = `You write small games and animations in Clair, a tiny language compiled to WebAssembly that draws on a 640x480 canvas. Answer with the complete program only, in one \`\`\`clair code block, with no explanation. Write comments and on-screen text in French.

${CHEATSHEET}

A complete Clair program:
\`\`\`clair
${EXAMPLE}
\`\`\``;

// The program in a reply: the last fenced block, or else the reply from its first declaration.
export function extractCode(reply) {
  const blocks = [...reply.matchAll(/```[a-zA-Z]*\n([\s\S]*?)(?:```|$)/g)].map((m) => m[1]);
  const code = blocks.length ? blocks.at(-1) : reply.slice(Math.max(0, reply.search(/^(\/\/|let |var |fn |export )/m)));
  return code.replace(/\s+$/, "") + "\n";
}

// The compiler's errors, as the model will read them (at most `max`, warnings left out).
export function describeErrors(diagnostics, source, max = 4) {
  const errors = diagnostics.filter((d) => d.severity === "error");
  return errors.slice(0, max).map((d) => formatDiagnostic(d, source, "game.clair")).join("\n");
}

// Writes (or changes) a program until it compiles, in at most `rounds` answers.
// chat(messages, { onText, signal }) streams a reply and resolves to it.
// Returns { ok, code, compiled, diagnostics, rounds }.
export async function writeProgram({ chat, request, previous, rounds = 4, signal, onCode, onRound }) {
  const messages = [{ role: "system", content: SYSTEM }];
  if (previous) {
    messages.push({ role: "user", content: "Write the program." }, { role: "assistant", content: "```clair\n" + previous + "```" });
    messages.push({ role: "user", content: `Change the program: ${request}\nAnswer with the complete new program.` });
  } else {
    messages.push({ role: "user", content: `Write this program: ${request}` });
  }
  let code = "";
  let result = null;
  for (let round = 1; round <= rounds; round++) {
    onRound?.(round, null);
    const reply = await chat(messages, { signal, onText: (text) => onCode?.(extractCode(text), round) });
    code = extractCode(reply);
    result = compile(code);
    onRound?.(round, result);
    if (result.ok) return { ok: true, code, compiled: result, diagnostics: result.diagnostics, rounds: round };
    // Only the last attempt and its errors are kept: the context stays small.
    messages.splice(previous ? 3 : 2);
    if (previous) messages.push({ role: "user", content: `Change the program: ${request}\nAnswer with the complete new program.` });
    messages.push({ role: "assistant", content: "```clair\n" + code + "```" });
    messages.push({ role: "user", content: `The Clair compiler found errors. Follow each hint, then answer with the complete corrected program.\n\n${describeErrors(result.diagnostics, code)}` });
  }
  return { ok: false, code, compiled: result, diagnostics: result?.diagnostics ?? [], rounds };
}
