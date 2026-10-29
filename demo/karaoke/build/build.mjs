// Rebuilds the AI files of demo/karaoke/ (the page, separate.js, worker.js and dsp.js are
// written by hand). Needs Node 18+, npm, python3 with numpy and onnx, and network access to
// raw.githubusercontent.com and the npm registry:
//
//   node demo/karaoke/build/build.mjs
//
// 1. SCNet (MIT weights), as audiojs exported and compacted it (huggingface.co/audiojs/scnet,
//    scnet.int8.onnx, SHA-256 98228931…0845), re-instantiated for 120 frames and committed by
//    Tab-Translator-Pro; checked by its SHA-256, then made length-free by scnet_dynamic.py.
// 2. ONNX Runtime Web 1.18.0, single-threaded: from 1.19 on there is only a threaded build,
//    whose 4 GB shared memory iOS refuses to reserve ("RangeError: Out of memory").
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const out = join(here, '..');
const SOURCE = {
  url: 'https://raw.githubusercontent.com/quantumq1981/Tab-Translator-Pro/main/models/scnet-compact/scnet-f120.int8.onnx',
  sha256: '3a926ef9710754f8bc04b3ded790ac6a0ac10465ca06a50e367382deed53d180',
  frames: 120,
};
const MODEL_SHA256 = '5cfd8dafce5efa1d08d9fb944869264d0d6de874328ec4b550b5cd78d5bb31db';
const sha = (b) => createHash('sha256').update(b).digest('hex');
const tmp = mkdtempSync(join(tmpdir(), 'karaoke-build-'));

try {
  // A local copy can be given instead of the download: node build.mjs path/to/scnet-f120.int8.onnx
  let src = process.argv[2];
  if (!src) {
    src = join(tmp, 'scnet-f120.int8.onnx');
    const res = await fetch(SOURCE.url);
    if (!res.ok) throw new Error(`${SOURCE.url}: HTTP ${res.status}`);
    writeFileSync(src, Buffer.from(await res.arrayBuffer()));
  }
  const got = sha(readFileSync(src));
  if (got !== SOURCE.sha256) throw new Error(`${src} has SHA-256 ${got}, expected ${SOURCE.sha256}`);
  execFileSync('python3', ['-I', join(here, 'scnet_dynamic.py'), src, String(SOURCE.frames), join(out, 'scnet.onnx')], { stdio: 'inherit' });
  const model = sha(readFileSync(join(out, 'scnet.onnx')));
  console.log(model === MODEL_SHA256 ? 'scnet.onnx: identical to the committed file' : `scnet.onnx: SHA-256 ${model} (onnx or numpy version differs from the committed build; check it)`);

  execFileSync('npm', ['pack', 'onnxruntime-web@1.18.0', '--pack-destination', tmp], { stdio: 'inherit' });
  execFileSync('tar', ['-xzf', join(tmp, 'onnxruntime-web-1.18.0.tgz'), '-C', tmp]);
  for (const f of ['ort.wasm-core.min.js', 'ort-wasm-simd.wasm', 'ort-wasm.wasm']) copyFileSync(join(tmp, 'package', 'dist', f), join(out, f));

  writeFileSync(join(out, '.htaccess'), `# Apache (most shared hosts): the right type for WebAssembly and AI model files.
AddType application/wasm .wasm
AddType application/octet-stream .onnx
`);
  console.log(`wrote ${out}: scnet.onnx, ONNX Runtime Web 1.18.0 (single-threaded), .htaccess`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
