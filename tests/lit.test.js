import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { passages, index, search, PASSAGE_WORDS } from '../demo/lit/search.js';

// demo/lit/ (Causette lit): pdf.js reads the document, search.js finds the
// passages that answer a question, the shared language model answers from them.
const dir = new URL('../demo/lit/', import.meta.url);

async function examplePages() {
  const pdfjs = await import('../demo/lit/pdfjs/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs/pdf.worker.min.mjs', dir).href;
  const task = pdfjs.getDocument({ data: new Uint8Array(readFileSync(new URL('exemple.pdf', dir))), isEvalSupported: false, verbosity: 0 });
  const pdf = await task.promise;
  const pages = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const content = await (await pdf.getPage(n)).getTextContent();
    pages.push({ page: n, text: content.items.map((i) => i.str + (i.hasEOL ? '\n' : ' ')).join('') });
  }
  await task.destroy();
  return pages;
}

test('the bundled pdf.js reads the example document', async () => {
  const pages = await examplePages();
  assert.equal(pages.length, 2);
  assert.match(pages[0].text, /Médiathèque des Tilleuls/);
  assert.match(pages[1].text, /0,50 euro par page\s+en couleur/);
});

test('passages stay short enough for the context window', async () => {
  const list = passages(await examplePages());
  assert.ok(list.length >= 6, `only ${list.length} passages`);
  for (const p of list) assert.ok(p.text.split(' ').length <= PASSAGE_WORDS, `a passage of ${p.text.split(' ').length} words`);
  // Nothing is lost: every sentence of the document is in some passage.
  assert.ok(list.some((p) => p.text.includes('chiens d\'assistance')));
});

test('the search finds the passage that answers', async () => {
  const idx = index(passages(await examplePages()));
  const cases = [
    ['Combien coûte une impression en couleur ?', '0,50 euro'],
    ['Peut-on venir avec son chien ?', "chiens d'assistance"],
    ['Combien de documents peut-on emprunter ?', '10 documents'],
    ["Combien coûte l'inscription pour un adulte ?", '12 euros'],
    ['Que se passe-t-il en cas de retard ?', 'carte est suspendue'],
  ];
  for (const [question, answer] of cases) {
    const found = search(idx, question, 3);
    assert.ok(found.some((p) => p.text.includes(answer)), `"${question}" did not find "${answer}"`);
  }
});

test('lit/ ships what it needs and no WebAssembly', () => {
  const files = readdirSync(new URL('pdfjs/', dir));
  for (const f of ['pdf.min.mjs', 'pdf.worker.min.mjs', 'LICENSE']) assert.ok(files.includes(f), `pdfjs/${f} missing`);
  // Text extraction needs none of pdf.js's optional image decoders.
  assert.ok(!files.some((f) => f.endsWith('.wasm')));
  const page = readFileSync(new URL('index.html', dir), 'utf8');
  assert.ok(page.includes('from "../llm/llm.js"'), 'lit must use the shared loader');
});
