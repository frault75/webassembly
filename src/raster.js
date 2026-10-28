// A small software renderer with the same interface as the browser canvas backend,
// so a program can be drawn without a browser (`clair render` writes it to a PNG).
// Text uses a 3x5 pixel font: approximate, but it shows where text lands and what it says.

const FONT = {
  '0': '111101101101111', '1': '010110010010111', '2': '111001111100111', '3': '111001111001111',
  '4': '101101111001001', '5': '111100111001111', '6': '111100111101111', '7': '111001001001001',
  '8': '111101111101111', '9': '111101111001111',
  A: '010101111101101', B: '110101110101110', C: '011100100100011', D: '110101101101110',
  E: '111100110100111', F: '111100110100100', G: '011100101101011', H: '101101111101101',
  I: '111010010010111', J: '001001001101010', K: '101101110101101', L: '100100100100111',
  M: '101111111101101', N: '110101101101101', O: '010101101101010', P: '110101110100100',
  Q: '010101101110011', R: '110101110101101', S: '011100010001110', T: '111010010010010',
  U: '101101101101111', V: '101101101101010', W: '101101111111101', X: '101101010101101',
  Y: '101101010010010', Z: '111001010100111',
  ' ': '000000000000000', '.': '000000000000010', ',': '000000000010100', ':': '000010000010000',
  ';': '000010000010100', '!': '010010010000010', '?': '110001010000010', '-': '000000111000000',
  '+': '000010111010000', '/': '001001010100100', '(': '010100100100010', ')': '010001001001010',
  '=': '000111000111000', '%': '101001010100101', "'": '010010000000000', '"': '101101000000000',
  '_': '000000000000111', '<': '001010100010001', '>': '100010001010100', '#': '101111101111101',
  '*': '000101010101000', '[': '110100100100110', ']': '011001001001011',
};
const UNKNOWN = '111101101101111';

export class Raster {
  constructor(width = 640, height = 480) {
    this.width = width;
    this.height = height;
    this.pixels = new Uint8ClampedArray(width * height * 4);
    this.calls = 0;
    this.clear(0x000000);
    this.calls = 0;
  }

  put(x, y, r, g, b) {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    const i = (y * this.width + x) * 4;
    this.pixels[i] = r;
    this.pixels[i + 1] = g;
    this.pixels[i + 2] = b;
    this.pixels[i + 3] = 255;
  }

  fillBox(x0, y0, x1, y1, c) {
    const r = (c >> 16) & 255;
    const g = (c >> 8) & 255;
    const b = c & 255;
    x0 = Math.max(0, x0);
    y0 = Math.max(0, y0);
    x1 = Math.min(this.width, x1);
    y1 = Math.min(this.height, y1);
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) this.put(x, y, r, g, b);
  }

  clear(c) {
    this.calls++;
    this.fillBox(0, 0, this.width, this.height, c);
  }

  rect(x, y, w, h, c) {
    this.calls++;
    if (w < 0) { x += w; w = -w; }
    if (h < 0) { y += h; h = -h; }
    this.fillBox(Math.round(x), Math.round(y), Math.round(x + w), Math.round(y + h), c);
  }

  circle(cx, cy, radius, c) {
    this.calls++;
    const r = Math.max(0, radius);
    this.shape(cx - r, cy - r, cx + r, cy + r, c, (px, py) => (px - cx) ** 2 + (py - cy) ** 2 <= r * r);
  }

  line(x1, y1, x2, y2, width, c) {
    this.calls++;
    const half = Math.max(0.5, width / 2);
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len2 = dx * dx + dy * dy;
    this.shape(Math.min(x1, x2) - half, Math.min(y1, y2) - half, Math.max(x1, x2) + half, Math.max(y1, y2) + half, c, (px, py) => {
      const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / len2));
      return (px - x1 - t * dx) ** 2 + (py - y1 - t * dy) ** 2 <= half * half;
    });
  }

  // Fills the pixels whose centre passes `inside`, within a bounding box.
  shape(minX, minY, maxX, maxY, c, inside) {
    const r = (c >> 16) & 255;
    const g = (c >> 8) & 255;
    const b = c & 255;
    const x0 = Math.max(0, Math.floor(minX));
    const y0 = Math.max(0, Math.floor(minY));
    const x1 = Math.min(this.width - 1, Math.ceil(maxX));
    const y1 = Math.min(this.height - 1, Math.ceil(maxY));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (inside(x + 0.5, y + 0.5)) this.put(x, y, r, g, b);
  }

  text(s, x, y, size, c) {
    this.calls++;
    const scale = Math.max(1, Math.round(size * 0.14));
    const top = Math.round(y + (size - 5 * scale) / 2);
    let cx = Math.round(x);
    const plain = String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();
    for (const ch of plain) {
      const glyph = FONT[ch] ?? UNKNOWN;
      for (let row = 0; row < 5; row++) {
        for (let col = 0; col < 3; col++) {
          if (glyph[row * 3 + col] === '1') this.fillBox(cx + col * scale, top + row * scale, cx + (col + 1) * scale, top + (row + 1) * scale, c);
        }
      }
      cx += Math.round(size * 0.6);
    }
  }
}
