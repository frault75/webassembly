// Drop-in entry point for any web page:
//   <script type="module" src="clair.js"></script>
//   <script type="text/clair"> export fn frame(dt: f64) { ... } </script>
// Every <script type="text/clair"> is compiled to WebAssembly and run in a canvas.

export { compile, formatDiagnostic } from './src/compiler.js';
export { play, autoRun } from './src/browser.js';
import { autoRun } from './src/browser.js';

if (typeof document !== 'undefined') autoRun();
