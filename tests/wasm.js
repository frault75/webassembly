// Helpers for the tests that check the WebAssembly files the demos ship.

// iOS Safari refuses a shared memory with a large maximum ("RangeError: Out of
// memory") and cannot parse a 64-bit one ("Memory64 is not enabled").
export const SHARED = 2;
export const MEMORY64 = 4;

// Flags of the first memory a WebAssembly module imports or declares
// (bit 1: shared, bit 2: 64-bit), or null if it has none.
export function memoryFlags(b) {
  let p = 8;
  const u = () => { let r = 0, s = 0, x; do { x = b[p++]; r += (x & 0x7f) * 2 ** s; s += 7; } while (x & 0x80); return r; };
  const name = () => { const n = u(); p += n; };
  while (p < b.length) {
    const id = b[p++];
    const end = u() + p;
    if (id === 2) {
      for (let i = 0, n = u(); i < n; i++) {
        name();
        name();
        const kind = b[p++];
        if (kind === 0) u();
        else if (kind === 1) { p++; const f = b[p++]; u(); if (f & 1) u(); }
        else if (kind === 2) return b[p];
        else if (kind === 3) p += 2;
        else if (kind === 4) { p++; u(); }
      }
    }
    if (id === 5 && u() > 0) return b[p];
    p = end;
  }
  return null;
}
