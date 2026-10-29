// Seeded randomness: the same seed gives the same dungeon, which makes the
// daily dungeon the same for everyone and lets a saved run come back as it was.

export function hash(...parts) {
  let h = 2166136261;
  for (const ch of parts.join("|")) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export class Rng {
  constructor(seed) {
    this.s = (typeof seed === "number" ? seed : hash(seed)) >>> 0 || 1;
  }

  // mulberry32
  next() {
    let t = (this.s = (this.s + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  range(a, b) {
    return a + (b - a) * this.next();
  }

  int(a, b) {
    return a + Math.floor(this.next() * (b - a + 1));
  }

  chance(p) {
    return this.next() < p;
  }

  pick(list) {
    return list[Math.floor(this.next() * list.length)];
  }

  // items: [[value, weight], ...]
  weighted(items) {
    const total = items.reduce((n, [, w]) => n + w, 0);
    let r = this.next() * total;
    for (const [v, w] of items) if ((r -= w) < 0) return v;
    return items[items.length - 1][0];
  }

  shuffle(list) {
    const a = [...list];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(this.next() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  // n distinct items
  sample(list, n) {
    return this.shuffle(list).slice(0, n);
  }
}

// A short code to show and share a seed: 4 letters and digits, no look-alikes.
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export function seedCode(seed) {
  let s = seed >>> 0;
  let out = "";
  for (let i = 0; i < 5; i++) {
    out += ALPHABET[s % 32];
    s = Math.floor(s / 32);
  }
  return out;
}
