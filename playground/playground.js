import { compile, formatDiagnostic } from '../src/compiler.js';
import { play } from '../src/browser.js';
import { runTests } from '../src/headless.js';

const EXAMPLES = [
  ['balles', 'Balles rebondissantes'],
  ['spirale', 'Spirale'],
  ['vie', 'Jeu de la vie'],
  ['serpent', 'Serpent'],
  ['bonjour', 'Bonjour'],
];

const $ = (id) => document.getElementById(id);
const code = $('code');
const gutter = $('gutter');
const out = $('console');
const status = $('status');
const canvas = $('screen');
const select = $('example');

let current = null;
let runId = 0;
let lastWasm = null;
let errorLines = new Set();
let debounce = 0;

function log(text, cls) {
  const div = document.createElement('div');
  div.textContent = text;
  if (cls) div.className = cls;
  out.append(div);
  out.scrollTop = out.scrollHeight;
  return div;
}

function setStatus(text, cls = '') {
  status.textContent = text;
  status.className = cls;
}

function showDiagnostic(d) {
  const div = log(formatDiagnostic(d, code.value, 'programme.clair').trimEnd(), `diag ${d.severity}`);
  div.title = 'Aller à la ligne';
  div.addEventListener('click', () => goToLine(d.line, d.col));
  for (const f of d.trace ?? []) log(`    dans ${f.fn} (ligne ${f.line ?? '?'})`, 'hint');
}

function goToLine(line, col = 1) {
  const lines = code.value.split('\n');
  let pos = 0;
  for (let i = 0; i < line - 1 && i < lines.length; i++) pos += lines[i].length + 1;
  code.focus();
  code.setSelectionRange(pos + col - 1, pos + (lines[line - 1]?.length ?? 0));
  code.scrollTop = Math.max(0, (line - 5) * parseFloat(getComputedStyle(code).lineHeight));
}

function updateGutter() {
  const n = code.value.split('\n').length;
  let html = '';
  for (let i = 1; i <= n; i++) html += errorLines.has(i) ? `<span class="err">${i}</span>\n` : `${i}\n`;
  gutter.innerHTML = html;
  gutter.scrollTop = code.scrollTop;
}

function stop() {
  current?.stop();
  current = null;
}

function compileAndReport(options) {
  const t0 = performance.now();
  const result = compile(code.value, options);
  const ms = performance.now() - t0;
  errorLines = new Set(result.diagnostics.filter((d) => d.severity === 'error').map((d) => d.line));
  updateGutter();
  out.textContent = '';
  result.diagnostics.forEach(showDiagnostic);
  if (!result.ok) {
    const n = result.diagnostics.filter((d) => d.severity === 'error').length;
    setStatus(`${n} erreur${n > 1 ? 's' : ''} de compilation`, 'error');
  } else {
    setStatus(`compilé en ${ms.toFixed(1)} ms · ${result.wasm.length} octets de WebAssembly`, 'ok');
  }
  return result;
}

function runtimeError(e) {
  errorLines = new Set(e.line ? [e.line] : []);
  updateGutter();
  if (e.toDiagnostic) showDiagnostic(e.toDiagnostic(code.value));
  else log(String(e), 'error');
  setStatus("erreur pendant l'exécution", 'error');
}

// While typing, a program that does not compile leaves the previous one running.
async function run({ fromTyping = false } = {}) {
  const result = compileAndReport();
  if (!result.ok) {
    if (!fromTyping) stop();
    return;
  }
  stop();
  lastWasm = result.wasm;
  const id = ++runId;
  const controller = await play(result, canvas, { print: (s) => log(s), onError: runtimeError });
  if (id !== runId) controller.stop();
  else current = controller;
  if (!fromTyping) canvas.focus();
}

async function test() {
  stop();
  const result = compileAndReport({ tests: true });
  if (!result.ok) return;
  if (!result.meta.tests.length) {
    log('Aucun test ici. Écrivez par exemple :\ntest "deux et deux" { assert_eq(2 + 2, 4); }', 'hint');
    return;
  }
  const results = await runTests(result);
  for (const r of results) {
    if (r.ok) log(`✓ ${r.name}`, 'pass');
    else {
      log(`✗ ${r.name}`, 'fail');
      if (r.error.toDiagnostic) showDiagnostic(r.error.toDiagnostic(code.value));
      else log(String(r.error), 'error');
    }
    for (const line of r.output) log(`  | ${line}`, 'hint');
  }
  const failed = results.filter((r) => !r.ok).length;
  setStatus(`${results.length - failed}/${results.length} tests réussis`, failed ? 'error' : 'ok');
}

const toBase64 = (s) => {
  let bin = '';
  for (const b of new TextEncoder().encode(s)) bin += String.fromCharCode(b);
  return btoa(bin).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
};
const fromBase64 = (s) => {
  const bin = atob(s.replaceAll('-', '+').replaceAll('_', '/'));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
};

async function loadExample(name) {
  const res = await fetch(`examples/${name}.clair`);
  code.value = await res.text();
  code.scrollTop = 0;
  history.replaceState(null, '', location.pathname);
  updateGutter();
  run();
}

for (const [value, label] of EXAMPLES) select.add(new Option(label, value));
select.addEventListener('change', () => loadExample(select.value));
$('run').addEventListener('click', () => run());
$('stop').addEventListener('click', () => {
  stop();
  setStatus('arrêté');
});
$('test').addEventListener('click', test);
$('download').addEventListener('click', () => {
  if (!lastWasm) return;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([lastWasm], { type: 'application/wasm' }));
  a.download = 'programme.wasm';
  a.click();
  URL.revokeObjectURL(a.href);
});
$('share').addEventListener('click', async () => {
  const url = `${location.origin}${location.pathname}#code=${toBase64(code.value)}`;
  history.replaceState(null, '', url);
  try {
    await navigator.clipboard.writeText(url);
    setStatus('lien copié dans le presse-papiers', 'ok');
  } catch {
    setStatus("lien prêt dans la barre d'adresse", 'ok');
  }
});

code.addEventListener('input', () => {
  updateGutter();
  if (!$('auto').checked) return;
  clearTimeout(debounce);
  debounce = setTimeout(() => run({ fromTyping: true }), 400);
});
code.addEventListener('scroll', () => { gutter.scrollTop = code.scrollTop; });
code.addEventListener('keydown', (e) => {
  if (e.key === 'Tab' && !e.shiftKey) {
    e.preventDefault();
    code.setRangeText('  ', code.selectionStart, code.selectionEnd, 'end');
    code.dispatchEvent(new Event('input'));
  } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    run();
  }
});

const shared = /#code=([\w-]+)/.exec(location.hash);
if (shared) {
  try {
    code.value = fromBase64(shared[1]);
    updateGutter();
    run();
  } catch {
    loadExample(EXAMPLES[0][0]);
  }
} else {
  loadExample(EXAMPLES[0][0]);
}
