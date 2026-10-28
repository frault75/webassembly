# Working in this repository

Clair is a language for AI coding agents, compiled to WebAssembly. Plain JavaScript (ES modules), no dependencies, Node 18+.

- `LANGUAGE.md` is the complete language reference. Read it before writing Clair.
- Layout: `src/lexer.js` → `src/parser.js` (AST) → `src/checker.js` (types, diagnostics) → `src/codegen.js` (WebAssembly bytes). `src/runtime.js` is the host side (imports), `src/browser.js` the canvas player, `src/headless.js` + `src/raster.js` run without a browser. `src/builtins.js` is the single table of built-ins.
- Playground: `index.html` + `playground/`. Serve with `npm run serve`, then open http://localhost:8080/.
- Tests: `npm test`. `tests/language.clair` holds the semantics tests, written in Clair.

## Writing a Clair program

1. Write the `.clair` file.
2. `node cli/clair.js check file.clair --json`, then fix every diagnostic; the `hint` is usually the exact fix.
3. Add `test "..." { ... }` blocks for the logic and run `node cli/clair.js test file.clair`.
4. Look at the result: `node cli/clair.js render file.clair -o /tmp/out.png --frames 60`, then open the PNG.

## Changing the language

- A new built-in goes in `src/builtins.js` (plus its host function in `src/runtime.js` and `src/raster.js`/`src/browser.js` when it draws), and must be documented in `LANGUAGE.md`; a test fails otherwise.
- A new diagnostic gets a code in `CATALOG` (`src/diagnostics.js`), a row in `LANGUAGE.md`, and a test in `tests/clair.test.js` that checks its hint.
- Keep one way to write each thing. When agents keep writing something that is not Clair, prefer a precise error with the fix over accepting a second syntax.
