// Abysse: the audio-thread side. Runs the Rust synthesizer (synth.wasm) inside an
// AudioWorkletProcessor. audio.js posts the wasm bytes at construction (processorOptions.wasm)
// and then small arrays of commands; the composer, every note, every effect and the sea are
// scheduled sample-accurately inside the wasm, so timing never depends on the main thread.
//
// processorOptions: { wasm: ArrayBuffer, seed?: number, state?: command[],
//                     script?: [timeSeconds, command][] (tests: commands applied at exact times),
//                     stats?: boolean (post process() timings about once a second) }
// commands: ['music', scene|null, zone, seed] ['depth', m] ['motor', x] ['drill', bool]
//           ['danger', x] ['stress', x] ['lowpower', bool] ['slow', bool] ['vol', music, sfx]
//           ['sfx', name, pan, pitch, gain] ['stop'] ['stats', bool]

const BLOCK = 128;
const PERF = typeof globalThis.performance === "object" && typeof globalThis.performance.now === "function";
const clock = PERF ? () => globalThis.performance.now() : () => Date.now();

class AbysseSynth extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.ok = false;
    // Commands apply as they arrive: this scope is single-threaded, so never in the middle of
    // process(). (The main thread drops effects while the context is not running.)
    this.port.onmessage = (e) => {
      const d = e.data;
      if (!this.ok || !Array.isArray(d)) return;
      try {
        for (let i = 0; i < d.length; i++) this.apply(d[i]);
      } catch {}
    };
    const o = (options && options.processorOptions) || {};
    this.script = Array.isArray(o.script) ? o.script.slice().sort((a, b) => a[0] - b[0]) : null;
    this.statsOn = !!o.stats;
    this.st = { n: 0, sum: 0, max: 0, frames: 0, since: currentTime };
    try {
      const inst = new WebAssembly.Instance(new WebAssembly.Module(o.wasm), {});
      const x = inst.exports;
      x.init(sampleRate, (o.seed >>> 0) || 1);
      this.x = x;
      this.mem = x.memory;
      const names = (k) => {
        const bytes = new Uint8Array(this.mem.buffer, x.names_ptr(k), x.names_len(k));
        let s = "";
        for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
        return s.split("\n").filter(Boolean);
      };
      this.sfxIds = new Map(names(0).map((n, i) => [n, i]));
      this.sceneIds = new Map(names(1).map((n, i) => [n, i]));
      this.views();
      if (Array.isArray(o.state)) for (const c of o.state) this.apply(c);
      this.ok = true;
      this.port.postMessage({ type: "ready", sampleRate, sfx: [...this.sfxIds.keys()], scenes: [...this.sceneIds.keys()] });
    } catch (err) {
      this.port.postMessage({ type: "error", message: String((err && err.message) || err) });
    }
  }

  views() {
    this.buf = this.mem.buffer;
    this.L = new Float32Array(this.buf, this.x.out_l(), BLOCK);
    this.R = new Float32Array(this.buf, this.x.out_r(), BLOCK);
  }

  apply(c) {
    if (!Array.isArray(c)) return;
    const x = this.x;
    switch (c[0]) {
      case "music": {
        if (c[1] == null) x.music(-1, 0, 0);
        else {
          const id = this.sceneIds.get(c[1]);
          if (id !== undefined) x.music(id, c[2] | 0, c[3] >>> 0);
        }
        break;
      }
      case "depth":
        x.depth(+c[1] || 0);
        break;
      case "motor":
        x.motor(+c[1] || 0);
        break;
      case "drill":
        x.drill(c[1] ? 1 : 0);
        break;
      case "danger":
        x.danger(+c[1] || 0);
        break;
      case "stress":
        x.stress(+c[1] || 0);
        break;
      case "lowpower":
        x.lowpower(c[1] ? 1 : 0);
        break;
      case "slow":
        x.slowmo(c[1] ? 1 : 0);
        break;
      case "vol":
        x.volumes(+c[1], +c[2]);
        break;
      case "sfx": {
        const id = this.sfxIds.get(c[1]);
        if (id !== undefined) x.sfx(id, +c[2] || 0, +c[3] || 1, c[4] == null ? 1 : +c[4]);
        break;
      }
      case "stop":
        x.stop();
        break;
      case "stats":
        this.statsOn = !!c[1];
        break;
    }
  }

  process(inputs, outputs) {
    const out = outputs[0];
    if (!this.ok || !out || !out[0]) return true;
    try {
      if (this.script) {
        while (this.script.length && this.script[0][0] <= currentTime + 1e-9) this.apply(this.script.shift()[1]);
      }
      const t0 = this.statsOn ? clock() : 0;
      const L = out[0];
      const R = out.length > 1 ? out[1] : null;
      const n = L.length;
      for (let off = 0; off < n; off += BLOCK) {
        const m = Math.min(BLOCK, n - off);
        this.x.process(m);
        if (this.mem.buffer !== this.buf) this.views();
        if (R) {
          L.set(m === BLOCK ? this.L : this.L.subarray(0, m), off);
          R.set(m === BLOCK ? this.R : this.R.subarray(0, m), off);
        } else {
          for (let i = 0; i < m; i++) L[off + i] = 0.5 * (this.L[i] + this.R[i]);
        }
      }
      if (this.statsOn) this.stat(clock() - t0, n);
    } catch (err) {
      this.ok = false;
      this.port.postMessage({ type: "error", message: String((err && err.message) || err) });
    }
    return true;
  }

  stat(ms, frames) {
    const s = this.st;
    s.n++;
    s.sum += ms;
    s.frames += frames;
    if (ms > s.max) s.max = ms;
    if (currentTime - s.since >= 1) {
      const budget = (1000 * s.frames) / sampleRate;
      this.port.postMessage({
        type: "stats",
        calls: s.n,
        avgMs: s.sum / s.n,
        maxMs: s.max,
        load: s.sum / budget,
        voices: this.x.info(4),
        sfxVoices: this.x.info(5),
        limiter: this.x.info(6),
        zone: this.x.info(9),
        tension: this.x.info(11),
        depth: this.x.info(12),
        musicLp: this.x.info(13),
        peak: this.x.info(8),
        clock: PERF ? "performance" : "date",
      });
      this.st = { n: 0, sum: 0, max: 0, frames: 0, since: currentTime };
    }
  }
}

registerProcessor("abysse-synth", AbysseSynth);
