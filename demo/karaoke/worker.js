// One SCNet session per worker. Without SharedArrayBuffer (GitHub Pages sends no COOP/COEP
// headers) ONNX Runtime runs on one thread; several workers, each with its own ordinary
// (non-shared, 32-bit) WebAssembly memory, separate different segments at the same time.
importScripts("ort.wasm-core.min.js", "dsp.js");

// ONNX Runtime Web 1.18, single-threaded: from 1.19 on there is only a threaded build,
// whose 4 GB shared memory iOS refuses to reserve ("RangeError: Out of memory").
ort.env.wasm.wasmPaths = new URL("./", self.location.href).href;
ort.env.wasm.numThreads = 1;
ort.env.wasm.proxy = false;

const VOCALS = 3; // SCNet's sources: drums, bass, other, vocals
let session = null;

function fail(id, err) {
  const message = String((err && err.message) || err);
  postMessage({ type: "error", id, message, memory: /memory|alloc|RangeError|grow/i.test(message) });
}

self.onmessage = async ({ data: m }) => {
  if (m.type === "init") {
    try {
      session = await ort.InferenceSession.create(new Uint8Array(m.model), { executionProviders: ["wasm"] });
      postMessage({ type: "ready" });
    } catch (err) {
      fail(-1, err);
    }
  } else if (m.type === "run") {
    // m.data: the normalized segment, channel 0 then channel 1, (frames - 1) * HOP samples each.
    try {
      const D = KaraokeDSP, T = m.frames, L = (T - 1) * D.HOP;
      const x = m.data;
      const spec = D.spectrogram(x.subarray(0, L), x.subarray(L, 2 * L), T);
      const out = await session.run({ [session.inputNames[0]]: new ort.Tensor("float32", spec, [1, 4, D.BINS, T]) });
      const y = out[session.outputNames[0]];
      // Reuse the input buffer for the vocals: it goes back to the page without a copy.
      D.waveform(y.data, VOCALS * 4, T, x.subarray(0, L), x.subarray(L, 2 * L));
      y.dispose?.();
      postMessage({ type: "done", id: m.id, data: x }, [x.buffer]);
    } catch (err) {
      fail(m.id, err);
    }
  }
};
