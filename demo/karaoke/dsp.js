// Signal processing around the SCNet model, shared by worker.js (importScripts) and the
// tests (node:vm). A classic script on purpose: ONNX Runtime 1.18 is one too, and a
// classic worker loads both with importScripts, which every Safari since iOS 11 has.
//
// SCNet's STFT is torch.stft(n_fft 4096, hop 1024, window=None (all ones), center=True,
// pad_mode 'reflect', normalized=True), and its inverse torch.istft with the same settings.
// Two real channels go through one complex FFT (x + i·y) and are told apart afterwards.
(function (root) {
  "use strict";

  const N_FFT = 4096;
  const HOP = 1024;
  const BINS = N_FFT / 2 + 1;
  const SCALE = 1 / Math.sqrt(N_FFT); // normalized=True

  const tables = new Map();
  function fftTables(n) {
    let t = tables.get(n);
    if (t) return t;
    const bits = Math.log2(n);
    if (!Number.isInteger(bits)) throw new Error("FFT size must be a power of 2");
    const rev = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
      let r = 0;
      for (let b = 0, x = i; b < bits; b++, x >>= 1) r = (r << 1) | (x & 1);
      rev[i] = r;
    }
    const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) {
      cos[i] = Math.cos((2 * Math.PI * i) / n);
      sin[i] = Math.sin((2 * Math.PI * i) / n);
    }
    t = { rev, cos, sin };
    tables.set(n, t);
    return t;
  }

  // In-place radix-2 FFT of (re, im); inverse includes the 1/n.
  function fft(re, im, inverse) {
    const n = re.length;
    const { rev, cos, sin } = fftTables(n);
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    const sign = inverse ? 1 : -1;
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1, step = n / size;
      for (let start = 0; start < n; start += size) {
        for (let k = 0, w = 0; k < half; k++, w += step) {
          const wr = cos[w], wi = sign * sin[w];
          const a = start + k, b = a + half;
          const xr = re[b] * wr - im[b] * wi;
          const xi = re[b] * wi + im[b] * wr;
          re[b] = re[a] - xr; im[b] = im[a] - xi;
          re[a] += xr; im[a] += xi;
        }
      }
    }
    if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
  }

  // numpy/torch 'reflect' index: mirrors without repeating the edge sample, any distance.
  function reflectIndex(i, n) {
    if (n === 1) return 0;
    const period = 2 * (n - 1);
    i = ((i % period) + period) % period;
    return i < n ? i : period - i;
  }

  // Stereo segment (two Float32Array of L = (T - 1) * HOP samples) -> the model input
  // [1, 4, BINS, T]: channel c's real part at plane 2c, imaginary at 2c + 1, T innermost.
  function spectrogram(x0, x1, T, out) {
    const L = x0.length, n = N_FFT, half = n / 2;
    if (L !== (T - 1) * HOP) throw new Error(`segment of ${L} samples, expected ${(T - 1) * HOP}`);
    out = out || new Float32Array(4 * BINS * T);
    const re = new Float64Array(n), im = new Float64Array(n);
    const plane = BINS * T;
    for (let m = 0; m < T; m++) {
      const pos = m * HOP - half;
      for (let i = 0; i < n; i++) {
        let j = pos + i;
        if (j < 0 || j >= L) j = reflectIndex(j, L);
        re[i] = x0[j];
        im[i] = x1[j];
      }
      fft(re, im, false);
      for (let k = 0; k < BINS; k++) {
        const a = re[k], b = im[k];
        const c = re[(n - k) & (n - 1)], d = im[(n - k) & (n - 1)];
        const o = k * T + m;
        out[o] = 0.5 * (a + c) * SCALE; // channel 0 = (Z[k] + conj Z[n-k]) / 2
        out[plane + o] = 0.5 * (b - d) * SCALE;
        out[2 * plane + o] = 0.5 * (b + d) * SCALE; // channel 1 = (Z[k] - conj Z[n-k]) / 2i
        out[3 * plane + o] = 0.5 * (c - a) * SCALE;
      }
    }
    return out;
  }

  // Overlap-add envelope of T all-ones windows, cropped like torch.istft(center=True).
  const envelopes = new Map();
  function envelope(T) {
    let e = envelopes.get(T);
    if (e) return e;
    const L = (T - 1) * HOP, full = new Float64Array(L + N_FFT);
    for (let m = 0; m < T; m++) for (let i = 0; i < N_FFT; i++) full[m * HOP + i] += 1;
    e = full.subarray(N_FFT / 2, N_FFT / 2 + L);
    envelopes.set(T, e);
    return e;
  }

  // Inverse of spectrogram() for one source: `spec` holds [planes][BINS][T]; the source's
  // channel 0 is at planes p0 (real) and p0 + 1 (imaginary), channel 1 at p0 + 2 and p0 + 3.
  // Writes L = (T - 1) * HOP samples per channel to y0, y1 (times `gain`).
  function waveform(spec, p0, T, y0, y1, gain) {
    const n = N_FFT, half = n / 2, L = (T - 1) * HOP, plane = BINS * T;
    const g = (gain === undefined ? 1 : gain) / SCALE;
    const re = new Float64Array(n), im = new Float64Array(n);
    const acc0 = new Float64Array(L + n), acc1 = new Float64Array(L + n);
    const r0 = p0 * plane, i0 = r0 + plane, r1 = i0 + plane, i1 = r1 + plane;
    for (let m = 0; m < T; m++) {
      for (let k = 0; k < BINS; k++) {
        const o = k * T + m;
        const edge = k === 0 || k === half; // irfft ignores the imaginary part of DC and Nyquist
        const xr = spec[r0 + o], xi = edge ? 0 : spec[i0 + o];
        const yr = spec[r1 + o], yi = edge ? 0 : spec[i1 + o];
        re[k] = xr - yi; // Z = X + iY
        im[k] = xi + yr;
        if (!edge) {
          re[n - k] = xr + yi; // Z[n-k] = conj X + i conj Y
          im[n - k] = yr - xi;
        }
      }
      fft(re, im, true);
      const at = m * HOP;
      for (let i = 0; i < n; i++) { acc0[at + i] += re[i]; acc1[at + i] += im[i]; }
    }
    const env = envelope(T);
    for (let i = 0; i < L; i++) {
      y0[i] = (acc0[half + i] / env[i]) * g;
      y1[i] = (acc1[half + i] / env[i]) * g;
    }
  }

  root.KaraokeDSP = { N_FFT, HOP, BINS, SCALE, fft, reflectIndex, spectrogram, waveform };
})(typeof self !== "undefined" ? self : globalThis);
