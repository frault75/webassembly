// Écho: the audio-thread side. Runs the Rust synthesizer (synth.wasm) inside an
// AudioWorkletProcessor. audio.js posts the wasm bytes at construction (processorOptions.wasm)
// and then small arrays of commands; the binaural world, the room, the composers, every effect
// and every looping voice are scheduled sample-accurately inside the wasm, so timing never
// depends on the main thread.
//
// processorOptions: { wasm: ArrayBuffer, seed?: number, state?: command[],
//                     script?: [timeSeconds, command][] (tests: commands applied at exact times),
//                     stats?: boolean (post process() timings about once a second) }
// commands: ['music', scene|null, theme, seed] ['int', x] ['heart', x] ['breath', x]
//           ['room', size, damping] ['vol', music, sfx]
//           ['sfx', name, az, el, dist, gain, pitch]
//           ['v', id, name, az, el, dist, gain, pitch] ['vs', id]
//           ['stop'] ['stats', bool] ['mute', mask]

const BLOCK = 128;
const PERF = typeof globalThis.performance === "object" && typeof globalThis.performance.now === "function";
const clock = PERF ? () => globalThis.performance.now() : () => Date.now();

class EchoSynth extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.ok = false;
    // Commands apply as they arrive: this scope is single-threaded, so never in the middle of
    // process().
    this.port.onmessage = (e) => {
      const d = e.data;
      if (!this.ok || !Array.isArray(d)) return;
      for (let i = 0; i < d.length; i++) {
        try {
          this.apply(d[i]);
        } catch {}
      }
    };
    const o = (options && options.processorOptions) || {};
    this.script = Array.isArray(o.script) ? o.script.slice().sort((a, b) => a[0] - b[0]) : null;
    this.si = 0;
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
      const pub = x.public_sfx();
      this.port.postMessage({ type: "ready", sampleRate, sfx: [...this.sfxIds.keys()].slice(0, pub), scenes: [...this.sceneIds.keys()] });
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
      case "v": {
        const id = this.sfxIds.get(c[2]);
        if (id !== undefined) x.voice(c[1] | 0, id, +c[3] || 0, +c[4] || 0, c[5] == null ? 1 : +c[5], c[6] == null ? 1 : +c[6], +c[7] || 1);
        break;
      }
      case "vs":
        x.voice_stop(c[1] | 0);
        break;
      case "sfx": {
        const id = this.sfxIds.get(c[1]);
        if (id !== undefined) x.sfx(id, +c[2] || 0, +c[3] || 0, c[4] == null ? 1 : +c[4], c[5] == null ? 1 : +c[5], +c[6] || 1);
        break;
      }
      case "music": {
        if (c[1] == null) x.music(-1, 0, 0);
        else {
          const id = this.sceneIds.get(c[1]);
          if (id !== undefined) x.music(id, c[2] | 0, c[3] >>> 0);
        }
        break;
      }
      case "int":
        x.intensity(+c[1] || 0);
        break;
      case "heart":
        x.heartbeat(+c[1] || 0);
        break;
      case "breath":
        x.breath(+c[1] || 0);
        break;
      case "room":
        x.room(+c[1] || 6, +c[2] || 0);
        break;
      case "vol":
        x.volumes(+c[1], +c[2]);
        break;
      case "stop":
        x.stop();
        break;
      case "stats":
        this.statsOn = !!c[1];
        break;
      case "mute":
        x.mute(c[1] >>> 0);
        break;
    }
  }

  process(inputs, outputs) {
    const out = outputs[0];
    if (!this.ok || !out || !out[0]) return true;
    try {
      if (this.script) {
        const sc = this.script;
        while (this.si < sc.length && sc[this.si][0] <= currentTime + 1e-9) this.apply(sc[this.si++][1]);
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
      const x = this.x;
      this.port.postMessage({
        type: "stats",
        calls: s.n,
        avgMs: s.sum / s.n,
        maxMs: s.max,
        load: s.sum / budget,
        musicVoices: x.info(3),
        sfxVoices: x.info(4),
        emitters: x.info(5),
        loops: x.info(6),
        limiter: x.info(7),
        peak: x.info(8),
        roomRt: x.info(9),
        roomSize: x.info(10),
        tension: x.info(11),
        heartBpm: x.info(12),
        clock: PERF ? "performance" : "date",
      });
      this.st = { n: 0, sum: 0, max: 0, frames: 0, since: currentTime };
    }
  }
}

registerProcessor("echo-synth", EchoSynth);
