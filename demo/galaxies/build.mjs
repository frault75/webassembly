// Builds ../galaxies.html: one self-contained file (page + both WebAssembly
// variants in base64), ready for FTP or a double-click.
// Needs Rust with the wasm32-unknown-unknown target: rustup target add wasm32-unknown-unknown
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const here = fileURLToPath(new URL('.', import.meta.url));
const build = (dir, flags) => {
  execFileSync('cargo', ['build', '--release', '--target', 'wasm32-unknown-unknown', '--target-dir', join(here, 'target', dir)], {
    cwd: here,
    stdio: 'inherit',
    env: { ...process.env, RUSTFLAGS: flags },
  });
  return readFileSync(join(here, 'target', dir, 'wasm32-unknown-unknown/release/galaxies.wasm'));
};

const simd = build('simd', '-C target-feature=+simd128');
const scalar = build('scalar', '');
const page = readFileSync(join(here, 'page.html'), 'utf8')
  .replace('/*WASM_SIMD*/', simd.toString('base64'))
  .replace('/*WASM_SCALAR*/', scalar.toString('base64'));

const out = join(here, '..', 'galaxies.html');
writeFileSync(out, page);
console.log(`wrote ${out}: ${(page.length / 1024).toFixed(0)} KB (wasm SIMD ${simd.length} B, wasm ${scalar.length} B)`);
