// Builds ../retouche/: the photo editor as a folder to upload as is (FTP or any
// static host). index.html carries the Rust kernels inline; ONNX Runtime Web and
// the cut-out model sit next to it.
// Needs Rust (target wasm32-unknown-unknown) and `npm install` in this folder.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const here = fileURLToPath(new URL('.', import.meta.url));
const out = join(here, '..', 'retouche');
const MODEL = 'https://github.com/danielgatis/rembg/releases/download/v0.0.0/silueta.onnx';

const build = (dir, flags) => {
  execFileSync('cargo', ['build', '--release', '--target', 'wasm32-unknown-unknown', '--target-dir', join(here, 'target', dir)], {
    cwd: here,
    stdio: 'inherit',
    env: { ...process.env, RUSTFLAGS: flags },
  });
  return readFileSync(join(here, 'target', dir, 'wasm32-unknown-unknown/release/photo.wasm'));
};

const simd = build('simd', '-C target-feature=+simd128');
const scalar = build('scalar', '');
const kernel = readFileSync(join(here, 'kernel.js'), 'utf8').replace(/^export /m, '');
const page = readFileSync(join(here, 'page.html'), 'utf8')
  .replace('/*WASM_SIMD*/', simd.toString('base64'))
  .replace('/*WASM_SCALAR*/', scalar.toString('base64'))
  .replace('/*KERNEL_JS*/', () => kernel);

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'index.html'), page);
const ort = join(here, 'node_modules', 'onnxruntime-web', 'dist');
for (const f of ['ort.wasm.min.js', 'ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm']) copyFileSync(join(ort, f), join(out, f));
if (!existsSync(join(out, 'silueta.onnx'))) execFileSync('curl', ['-sSL', '-o', join(out, 'silueta.onnx'), MODEL], { stdio: 'inherit' });
writeFileSync(join(out, '.htaccess'), `# Apache (most shared hosts): correct type for WebAssembly, and the isolation
# headers that let the AI use several cores. Harmless where unsupported.
AddType application/wasm .wasm
AddType text/javascript .mjs
<IfModule mod_headers.c>
  Header set Cross-Origin-Opener-Policy "same-origin"
  Header set Cross-Origin-Embedder-Policy "require-corp"
</IfModule>
`);
console.log(`wrote ${out}: index.html ${(page.length / 1024).toFixed(0)} KB (kernels ${simd.length} + ${scalar.length} B), ONNX Runtime, model, .htaccess`);
