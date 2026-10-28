#!/usr/bin/env node
// Command-line interface. Every command accepts --json for machine-readable output.

import { readFileSync, writeFileSync } from 'node:fs';
import { compile, formatDiagnostic, CATALOG } from '../src/compiler.js';
import { runHeadless, runTests } from '../src/headless.js';
import { ClairRuntimeError } from '../src/runtime.js';
import { encodePNG } from '../src/png.js';
import { NAMESPACES, NAMESPACE_CONSTANTS, GLOBAL_BUILTINS, signature } from '../src/builtins.js';

const USAGE = `clair: a small language for AI coding agents, compiled to WebAssembly

usage:
  clair check   <file.clair...>                 type-check and print diagnostics
  clair build   <file.clair> [-o out.wasm]      compile to a .wasm file
  clair run     <file.clair> [--frames N]       run headless, print io.print output
  clair test    <file.clair...>                 run the \`test\` blocks
  clair render  <file.clair> [-o out.png] [--frames N]
                [--width W] [--height H] [--click X,Y] [--key Name]
                                                run headless and save the canvas as a PNG
  clair explain <CODE>                          explain an error code, e.g. E0201
  clair api                                     list every built-in with its signature

options:
  --json       one JSON object on stdout instead of text
  --seed S     seed for math.random (default 1: runs are reproducible)

exit status: 0 success, 1 errors or failing tests, 2 bad usage`;

function parseArgs(argv) {
  const args = { _: [], click: [], key: [] };
  const valued = new Set(['-o', '--out', '--frames', '--seed', '--width', '--height', '--click', '--key', '--dt']);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') args.json = true;
    else if (a === '-h' || a === '--help') args.help = true;
    else if (valued.has(a)) {
      const v = argv[++i];
      if (v === undefined) usage(`${a} needs a value`);
      const k = a === '-o' || a === '--out' ? 'out' : a.slice(2);
      if (k === 'click' || k === 'key') args[k].push(v);
      else args[k] = v;
    } else if (a.startsWith('-')) usage(`unknown option ${a}`);
    else args._.push(a);
  }
  return args;
}

function usage(message) {
  if (message) process.stderr.write(`error: ${message}\n\n`);
  process.stderr.write(USAGE + '\n');
  process.exit(2);
}

function read(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    usage(`cannot read ${file}`);
  }
}

const int = (v, d) => (v === undefined ? d : Number.isFinite(Number(v)) ? Number(v) : usage(`not a number: ${v}`));

function printDiagnostics(diags, source, file) {
  for (const d of diags) {
    process.stdout.write(formatDiagnostic(d, source, file));
    for (const f of d.trace ?? []) process.stdout.write(`    at ${f.fn} (${file}:${f.line ?? '?'})\n`);
    process.stdout.write('\n');
  }
}

function runtimeDiagnostic(error, source) {
  if (error instanceof ClairRuntimeError) return error.toDiagnostic(source);
  return { severity: 'error', code: 'R0009', message: String(error?.message ?? error), line: 1, col: 1, endLine: 1, endCol: 2 };
}

const out = (obj) => process.stdout.write(JSON.stringify(obj, null, 2) + '\n');

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const args = parseArgs(rest);
  if (!command || args.help || command === 'help') usage();

  switch (command) {
    case 'check': {
      if (!args._.length) usage('check needs at least one file');
      const files = args._.map((file) => {
        const source = read(file);
        const r = compile(source, { tests: true });
        return { file, ok: r.ok, diagnostics: r.diagnostics, source };
      });
      const ok = files.every((f) => f.ok);
      if (args.json) out({ ok, files: files.map(({ source, ...f }) => f) });
      else {
        for (const f of files) {
          printDiagnostics(f.diagnostics, f.source, f.file);
          if (f.ok) process.stdout.write(`ok: ${f.file}\n`);
        }
      }
      return ok ? 0 : 1;
    }

    case 'build': {
      const file = args._[0] ?? usage('build needs a file');
      const source = read(file);
      const r = compile(source);
      const output = args.out ?? file.replace(/\.clair$/, '') + '.wasm';
      if (r.ok) writeFileSync(output, r.wasm);
      if (args.json) out({ ok: r.ok, file, output: r.ok ? output : null, bytes: r.wasm?.length ?? 0, diagnostics: r.diagnostics });
      else {
        printDiagnostics(r.diagnostics, source, file);
        if (r.ok) process.stdout.write(`wrote ${output} (${r.wasm.length} bytes)\n`);
      }
      return r.ok ? 0 : 1;
    }

    case 'run':
    case 'render': {
      const file = args._[0] ?? usage(`${command} needs a file`);
      const source = read(file);
      const r = compile(source);
      const isRender = command === 'render';
      if (!r.ok) {
        if (args.json) out({ ok: false, file, diagnostics: r.diagnostics, output: [] });
        else printDiagnostics(r.diagnostics, source, file);
        return 1;
      }
      const clicks = args.click.map((c) => c.split(',').map(Number));
      const res = await runHeadless(r, {
        frames: int(args.frames, isRender ? 1 : 0),
        seed: int(args.seed, 1),
        width: int(args.width, 640),
        height: int(args.height, 480),
        dt: args.dt ? Number(args.dt) : 1 / 60,
        clicks,
        keys: args.key,
      });
      const diagnostics = [...r.diagnostics];
      if (res.error) diagnostics.push(runtimeDiagnostic(res.error, source));
      let image = null;
      if (isRender) {
        image = args.out ?? file.replace(/\.clair$/, '') + '.png';
        writeFileSync(image, encodePNG(res.raster.width, res.raster.height, res.raster.pixels));
      }
      const ok = !res.error;
      if (args.json) {
        out({
          ok, file, output: res.output, framesRun: res.framesRun, drawCalls: res.drawCalls, diagnostics,
          ...(isRender ? { image, width: res.raster.width, height: res.raster.height } : {}),
        });
      } else {
        for (const line of res.output) process.stdout.write(line + '\n');
        printDiagnostics(diagnostics, source, file);
        if (isRender) process.stdout.write(`wrote ${image} (${res.raster.width}x${res.raster.height}, ${res.framesRun} frame${res.framesRun === 1 ? '' : 's'}, ${res.drawCalls} draw calls)\n`);
      }
      return ok ? 0 : 1;
    }

    case 'test': {
      if (!args._.length) usage('test needs at least one file');
      const files = [];
      for (const file of args._) {
        const source = read(file);
        const r = compile(source, { tests: true });
        if (!r.ok) {
          files.push({ file, ok: false, diagnostics: r.diagnostics, tests: [], source });
          continue;
        }
        const results = await runTests(r);
        files.push({
          file,
          ok: results.every((t) => t.ok),
          diagnostics: r.diagnostics,
          source,
          tests: results.map((t) => ({
            name: t.name, line: t.line, ok: t.ok, output: t.output,
            ...(t.ok ? {} : { error: runtimeDiagnostic(t.error, source) }),
          })),
        });
      }
      const ok = files.every((f) => f.ok);
      if (args.json) out({ ok, files: files.map(({ source, ...f }) => f) });
      else {
        let passed = 0;
        let failed = 0;
        for (const f of files) {
          printDiagnostics(f.diagnostics, f.source, f.file);
          for (const t of f.tests) {
            if (t.ok) {
              passed++;
              process.stdout.write(`pass  ${f.file}: ${t.name}\n`);
            } else {
              failed++;
              process.stdout.write(`FAIL  ${f.file}: ${t.name}\n`);
              printDiagnostics([t.error], f.source, f.file);
            }
            for (const line of t.output) process.stdout.write(`      | ${line}\n`);
          }
          if (f.ok && !f.tests.length) process.stdout.write(`no tests in ${f.file}\n`);
        }
        process.stdout.write(`\n${passed} passed, ${failed} failed\n`);
      }
      return ok ? 0 : 1;
    }

    case 'explain': {
      const code = (args._[0] ?? usage('explain needs an error code, like E0201')).toUpperCase();
      const entry = CATALOG[code];
      if (!entry) {
        if (args.json) out({ ok: false, code, error: 'unknown code' });
        else process.stdout.write(`unknown code ${code}; codes: ${Object.keys(CATALOG).join(' ')}\n`);
        return 1;
      }
      if (args.json) out({ ok: true, code, ...entry });
      else process.stdout.write(`${code}: ${entry.title}\n\n${entry.text}\n`);
      return 0;
    }

    case 'api': {
      const api = {};
      for (const [ns, members] of Object.entries(NAMESPACES)) {
        api[ns] = Object.entries(members).map(([k, spec]) => ({ signature: signature(`${ns}.${k}`, spec), doc: spec.doc ?? '' }));
        for (const [k, c] of Object.entries(NAMESPACE_CONSTANTS[ns] ?? {})) {
          api[ns].push({ signature: `${ns}.${k}: ${c.type}`, doc: c.type === 'i32' ? `0x${c.value.toString(16).padStart(6, '0')}` : String(c.value) });
        }
      }
      api.global = Object.entries(GLOBAL_BUILTINS).map(([k, spec]) => ({ signature: signature(k, spec), doc: spec.doc ?? '' }));
      if (args.json) out(api);
      else {
        process.stdout.write('parameter kinds: num = i32 or f64 (converted to f64), any = str/i32/f64/bool, T = i32 or f64 (same for all T)\n');
        for (const [ns, entries] of Object.entries(api)) {
          process.stdout.write(`\n${ns}\n`);
          for (const e of entries) process.stdout.write(`  ${e.signature}${e.doc ? '    // ' + e.doc : ''}\n`);
        }
      }
      return 0;
    }

    default:
      usage(`unknown command ${command}`);
  }
}

// exitCode rather than exit(): lets a large JSON report finish writing to a pipe.
main().then((code) => { process.exitCode = code; }, (e) => {
  process.stderr.write(`internal error: ${e?.stack ?? e}\n`);
  process.exitCode = 3;
});
