import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, mkdtempSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compile } from '../src/compiler.js';
import { runHeadless, runTests } from '../src/headless.js';
import { NAMESPACES, NAMESPACE_CONSTANTS, GLOBAL_BUILTINS } from '../src/builtins.js';
import { CATALOG } from '../src/diagnostics.js';

const root = new URL('..', import.meta.url).pathname;
const read = (p) => readFileSync(join(root, p), 'utf8');

function errorsOf(source) {
  const r = compile(source);
  return r.diagnostics.filter((d) => d.severity === 'error');
}

function expectError(source, code, hintPart) {
  const errors = errorsOf(source);
  assert.ok(errors.length > 0, `expected ${code}, compiled fine:\n${source}`);
  assert.equal(errors[0].code, code, `wrong code for:\n${source}\n${JSON.stringify(errors[0], null, 2)}`);
  if (hintPart) assert.ok((errors[0].hint ?? '').includes(hintPart), `hint "${errors[0].hint}" lacks "${hintPart}"`);
  return errors[0];
}

async function runtimeError(source, options) {
  const r = compile(source);
  assert.ok(r.ok, JSON.stringify(r.diagnostics));
  const res = await runHeadless(r, options);
  assert.ok(res.error, 'expected a runtime error');
  return res.error;
}

test('language semantics (tests/language.clair)', async () => {
  const r = compile(read('tests/language.clair'), { tests: true });
  assert.ok(r.ok, JSON.stringify(r.diagnostics, null, 2));
  const results = await runTests(r);
  assert.ok(results.length >= 11);
  for (const t of results) assert.ok(t.ok, `${t.name}: ${t.error?.message} (line ${t.error?.line})`);
  assert.deepEqual(results.find((t) => t.name === 'arrays').output, ['deux']);
});

test('every example compiles, runs 120 frames and passes its tests', async () => {
  for (const file of readdirSync(join(root, 'examples')).filter((f) => f.endsWith('.clair'))) {
    const r = compile(read(`examples/${file}`), { tests: true });
    assert.ok(r.ok, `${file}: ${JSON.stringify(r.diagnostics)}`);
    assert.deepEqual(r.diagnostics, [], `${file} has warnings`);
    const res = await runHeadless(r, { frames: 120, clicks: [[100, 100]] });
    assert.equal(res.error, null, `${file}: ${res.error?.message}`);
    assert.ok(res.drawCalls > 0, `${file} draws nothing`);
    for (const t of await runTests(r)) assert.ok(t.ok, `${file} / ${t.name}: ${t.error?.message}`);
  }
});

test('headless runs are deterministic', async () => {
  const r = compile(read('examples/balles.clair'));
  const a = await runHeadless(r, { frames: 30 });
  const b = await runHeadless(r, { frames: 30 });
  assert.deepEqual(a.raster.pixels, b.raster.pixels);
});

test('output of io.print', async () => {
  const r = compile('export fn main() { io.print("é"); io.print(3); io.print(2.0); io.print(0.5); io.print(1 < 2); }');
  const res = await runHeadless(r);
  assert.deepEqual(res.output, ['é', '3', '2.0', '0.5', 'true']);
});

test('syntax from other languages gets a precise fix', () => {
  expectError('export fn main() { var x = 1\n x += 1; }', 'E0101', 'add `;`');
  expectError('export fn main() { var x = 0; x++; }', 'E0103', 'x += 1');
  expectError('export fn main() { if 1 === 1 { } }', 'E0103', '==');
  expectError('export fn main() { let x = true ? 1 : 2; }', 'E0103', 'if/else');
  expectError('export fn main() { for (var i = 0; i < 3; i += 1) { } }', 'E0103', '0..n');
  expectError('export fn main() { for i in range(0, 3) { } }', 'E0103', '0..n');
  expectError('export fn main() { for i in 0..=3 { } }', 'E0103', '0..(n + 1)');
  expectError('function main() { }', 'E0103', '`fn`');
  expectError('export fn main() { const x = 1; }', 'E0103', '`let`');
  expectError('export fn main() { let mut x = 1; }', 'E0103', 'var');
  expectError('export fn main() { if true io.print(1); }', 'E0102', 'braces');
  expectError("export fn main() { io.print('a'); }", 'E0002', 'double quotes');
  expectError('export fn main() { let x = math::sqrt(2.0); }', 'E0103', 'math.sqrt');
});

test('ambiguous operators need parentheses', () => {
  expectError('export fn main() { let c = 1 << 16 | 2; }', 'E0104', 'parentheses');
  expectError('export fn main() { let b = true || false && true; }', 'E0104');
  expectError('export fn main() { let b = 1 < 2 < 3; }', 'E0105');
  assert.deepEqual(errorsOf('export fn main() { let c = (1 << 16) | 2; let b = true || (false && true); }'), []);
});

test('type errors explain the conversion', () => {
  expectError('export fn main() { let a = 1; let b = 2.5; let c = a * b; }', 'E0201', 'as f64');
  expectError('export fn main() { let x: i32 = 2.5; }', 'E0201', 'as i32');
  expectError('export fn main() { if 1 { } }', 'E0214', '!= 0');
  expectError('export fn main() { let s = "a" + "b"; }', 'E0214', 'concatenated');
  expectError('fn f(x: int) { } export fn main() { }', 'E0216', 'i32');
  expectError('export fn main() { let b = 3 as bool; }', 'E0207', '!= 0');
});

test('unknown names suggest the right one', () => {
  expectError('export fn main() { var score = 0; scroe += 1; }', 'E0200', 'score');
  expectError('export fn main() { print(1); }', 'E0200', 'io.print');
  expectError('export fn main() { draw.fillRect(0, 0, 1, 1, 0); }', 'E0204', 'draw.rect');
  expectError('export fn main() { draw.square(0, 0, 1, 1, 0); }', 'E0204', 'draw.rect(x: num');
  expectError('export fn main() { let x = Math.sqrt(2.0); }', 'E0200', 'math');
  expectError('var a: [i32; 3]; export fn main() { let n = a.length; }', 'E0210', 'len(a)');
});

test('calls are checked against signatures', () => {
  expectError('fn add(a: i32, b: i32) -> i32 { return a + b; } export fn main() { let x = add(1); }', 'E0202', 'fn add(a: i32, b: i32) -> i32');
  expectError('export fn main() { draw.circle(1, 2, 3); }', 'E0202', 'draw.circle(x: num, y: num, r: num, color: i32)');
  expectError('export fn main() { let n = 2; let x = math.sqrt(n); }', 'E0201', 'as f64');
  assert.deepEqual(errorsOf('export fn main() { let x = math.sqrt(2); }'), []);
  assert.deepEqual(errorsOf('export fn main() { let m = math.min(1, 2.5); }'), []);
  expectError('export fn main() { let n = 1; let m = math.min(n, 2.5); }', 'E0201', 'as f64');
});

test('mutability, returns and entry points', () => {
  expectError('export fn main() { let n = 0; n += 1; }', 'E0205', 'var n');
  expectError('fn f(x: i32) { x = 2; } export fn main() { }', 'E0205', 'copy it first');
  expectError('export fn main() { for i in 0..3 { i = 5; } }', 'E0205');
  expectError('let A: [i32; 2] = [1, 2]; export fn main() { A[0] = 3; }', 'E0205', 'var A');
  expectError('fn f(x: i32) -> i32 { if x > 0 { return 1; } } export fn main() { }', 'E0206');
  expectError('fn f() { return 3; } export fn main() { }', 'E0213', '-> i32');
  expectError('export fn frame() { }', 'E0212', 'export fn frame(dt: f64)');
  expectError('fn main() { }', 'E0212', 'export fn main()');
  expectError('export fn main() { break; }', 'E0209');
  expectError('var t = time.now(); export fn main() { }', 'E0211', 'main()');
  expectError('fn draw() { } export fn main() { }', 'E0215');
  expectError('export fn main() { var a: [i32; 3]; }', 'E0210', 'outside the function');
  expectError('let A: [i32; 3] = [1, 2]; export fn main() { }', 'E0217');
});

test('a program with nothing to run gets a warning', () => {
  const r = compile('fn helper() { }');
  assert.ok(r.ok);
  assert.equal(r.diagnostics[0].code, 'W0001');
});

test('runtime errors point at the source line', async () => {
  let e = await runtimeError('var a: [i32; 4];\nexport fn main() {\n  for i in 0..5 {\n    a[i] = i;\n  }\n}');
  assert.equal(e.code, 'R0001');
  assert.equal(e.line, 4);
  assert.match(e.message, /index 4 .*`a` \(length 4\)/);

  e = await runtimeError('fn div(a: i32, b: i32) -> i32 {\n  return a / b;\n}\nexport fn main() {\n  io.print(div(1, 0));\n}');
  assert.equal(e.code, 'R0003');
  assert.equal(e.line, 2);
  assert.deepEqual(e.trace.map((f) => [f.fn, f.line]), [['div', 2], ['main', 5]]);

  e = await runtimeError('fn deep(n: i32) -> i32 {\n  return deep(n + 1) + 1;\n}\nexport fn main() {\n  io.print(deep(0));\n}');
  assert.equal(e.code, 'R0006');
  assert.ok(e.line === 1 || e.line === 2, `line ${e.line}`);

  e = await runtimeError('export fn main() {\n  var i = 0;\n  while i < 10 {\n    io.print(i);\n  }\n}', { timeLimitMs: 200 });
  assert.equal(e.code, 'R0005');
  assert.equal(e.line, 3);

  e = await runtimeError('export fn main() {\n  panic("boom");\n}');
  assert.equal(e.code, 'R0004');
  assert.equal(e.line, 2);
});

test('failing assertions show both values', async () => {
  const r = compile('test "x" {\n  assert_eq(1 + 1, 3);\n}', { tests: true });
  const [result] = await runTests(r);
  assert.equal(result.ok, false);
  assert.equal(result.error.line, 2);
  assert.match(result.error.message, /left is 2, right is 3/);
});

test('LANGUAGE.md documents every built-in and every error code', () => {
  const doc = read('LANGUAGE.md');
  for (const [ns, members] of Object.entries(NAMESPACES)) {
    for (const k of Object.keys(members)) assert.ok(doc.includes(`${ns}.${k}`), `LANGUAGE.md misses ${ns}.${k}`);
    for (const k of Object.keys(NAMESPACE_CONSTANTS[ns] ?? {})) assert.ok(doc.includes(`${ns}.${k}`) || doc.includes(k), `LANGUAGE.md misses ${ns}.${k}`);
  }
  for (const k of Object.keys(GLOBAL_BUILTINS)) assert.ok(doc.includes(`${k}(`), `LANGUAGE.md misses ${k}`);
  for (const code of Object.keys(CATALOG)) assert.ok(doc.includes(code), `LANGUAGE.md misses ${code}`);
});

test('CLI: check --json, run, test, render, explain, api', () => {
  const cli = join(root, 'cli/clair.js');
  const dir = mkdtempSync(join(tmpdir(), 'clair-'));
  const bad = join(dir, 'bad.clair');
  execFileSync('node', ['-e', `require('fs').writeFileSync(${JSON.stringify(bad)}, 'export fn main() { let x: i32 = 1.5; }')`]);

  let res = spawnSync('node', [cli, 'check', bad, '--json'], { encoding: 'utf8' });
  assert.equal(res.status, 1);
  const report = JSON.parse(res.stdout);
  assert.equal(report.ok, false);
  assert.equal(report.files[0].diagnostics[0].code, 'E0201');
  assert.equal(report.files[0].diagnostics[0].line, 1);

  res = spawnSync('node', [cli, 'run', join(root, 'examples/bonjour.clair')], { encoding: 'utf8' });
  assert.equal(res.status, 0);
  assert.equal(res.stdout, 'Bonjour depuis Clair\n42\n');

  res = spawnSync('node', [cli, 'test', join(root, 'examples/vie.clair'), '--json'], { encoding: 'utf8' });
  assert.equal(res.status, 0, res.stdout);
  assert.equal(JSON.parse(res.stdout).files[0].tests.length, 2);

  const png = join(dir, 'out.png');
  res = spawnSync('node', [cli, 'render', join(root, 'examples/spirale.clair'), '-o', png, '--frames', '10', '--json'], { encoding: 'utf8' });
  assert.equal(res.status, 0, res.stdout);
  assert.equal(JSON.parse(res.stdout).image, png);
  assert.deepEqual([...readFileSync(png).subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);

  res = spawnSync('node', [cli, 'explain', 'e0201'], { encoding: 'utf8' });
  assert.equal(res.status, 0);
  assert.match(res.stdout, /mismatched types/);

  res = spawnSync('node', [cli, 'api', '--json'], { encoding: 'utf8' });
  assert.ok(JSON.parse(res.stdout).draw.some((e) => e.signature.startsWith('draw.rect(')));
});
