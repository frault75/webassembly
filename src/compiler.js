import { parse } from './parser.js';
import { check } from './checker.js';
import { generate } from './codegen.js';
import { ClairError } from './diagnostics.js';

export { formatDiagnostic, CATALOG } from './diagnostics.js';

// compile(source) -> { ok, diagnostics, wasm?, meta? }
// `ok` is false when there is at least one error; warnings do not block compilation.
export function compile(source, { tests = false } = {}) {
  let program;
  try {
    program = parse(source);
  } catch (e) {
    if (e instanceof ClairError) return { ok: false, diagnostics: [e.diag] };
    throw e;
  }
  const { diagnostics, info } = check(program);
  diagnostics.sort((a, b) => a.line - b.line || a.col - b.col);
  if (diagnostics.some((d) => d.severity === 'error')) return { ok: false, diagnostics };
  const { bytes, ...meta } = generate(info, { tests });
  return { ok: true, diagnostics, wasm: bytes, meta };
}
