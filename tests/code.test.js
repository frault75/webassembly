import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compile } from '../src/compiler.js';
import { EXAMPLE, SYSTEM, extractCode, writeProgram } from '../demo/code/agent.js';

// demo/code/ (Causette code): a small model writes Clair, the compiler's
// errors and hints go back to it until the program compiles.

test('the example the model learns from compiles', () => {
  const r = compile(EXAMPLE);
  assert.ok(r.ok, r.diagnostics.map((d) => d.message).join('; '));
  // Small models have a small context: instructions + example stay short.
  assert.ok(SYSTEM.length < 4000, `the instructions are ${SYSTEM.length} characters`);
});

test('the program is taken from the reply', () => {
  assert.equal(extractCode('Voici :\n```clair\nvar a = 1;\n```\nVoilà.'), 'var a = 1;\n');
  assert.equal(extractCode('```\nvar a = 1;\n```'), 'var a = 1;\n');
  // A reply cut before the closing fence still gives its code.
  assert.equal(extractCode('```clair\nvar a = 1;\nvar b'), 'var a = 1;\nvar b\n');
  assert.equal(extractCode('Le programme :\nvar a = 1;\nexport fn main() {\n}'), 'var a = 1;\nexport fn main() {\n}\n');
});

test('compiler errors and their hints go back to the model until it compiles', async () => {
  const replies = [
    '```clair\nvar n = 0;\nexport fn frame(dt: f64) {\n  n++;\n}\n```',
    '```clair\nvar n = 0.0;\nvar k = 0;\nexport fn frame(dt: f64) {\n  n += k;\n}\n```',
    '```clair\nvar n = 0.0;\nvar k = 0;\nexport fn frame(dt: f64) {\n  n += k as f64;\n  draw.clear(color.BLACK);\n}\n```',
  ];
  const prompts = [];
  const result = await writeProgram({
    request: 'un compteur',
    chat: async (messages) => {
      prompts.push(messages.map((m) => ({ ...m })));
      return replies[prompts.length - 1];
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.rounds, 3);
  // The second prompt holds the first error and its exact fix.
  const second = prompts[1].at(-1).content;
  assert.match(second, /E0103/);
  assert.match(second, /n \+= 1;/);
  assert.match(prompts[2].at(-1).content, /E0201/);
  // Only the last attempt is kept: system, request, attempt, errors.
  assert.equal(prompts[2].length, 4);
});

test('the loop gives up after the allowed rounds, and changes keep the previous program', async () => {
  let calls = 0;
  const result = await writeProgram({ request: 'x', rounds: 2, chat: async () => (calls++, 'pas du code') });
  assert.equal(result.ok, false);
  assert.equal(calls, 2);
  let seen;
  await writeProgram({ request: 'plus vite', previous: EXAMPLE, chat: async (messages) => ((seen = messages), '```clair\n' + EXAMPLE + '```') });
  assert.ok(seen.some((m) => m.role === 'assistant' && m.content.includes('let MAX = 40;')));
  assert.match(seen.at(-1).content, /plus vite/);
});

test('code/ uses the shared loader and the Clair compiler', () => {
  const page = readFileSync(new URL('../demo/code/index.html', import.meta.url), 'utf8');
  assert.ok(page.includes('from "../llm/llm.js"'));
  assert.ok(page.includes('from "../../src/compiler.js"'));
});
