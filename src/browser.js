// Running a compiled program on a <canvas>: Canvas 2D drawing, keyboard and
// pointer input, requestAnimationFrame loop. Also runs <script type="text/clair"> tags.

import { instantiate, InputState } from './runtime.js';
import { compile, formatDiagnostic } from './compiler.js';

export class CanvasBackend {
  constructor(ctx) {
    this.ctx = ctx;
    this.colors = new Map();
  }

  get width() { return this.ctx.canvas.width; }
  get height() { return this.ctx.canvas.height; }

  css(c) {
    let s = this.colors.get(c);
    if (!s) {
      s = '#' + (c & 0xffffff).toString(16).padStart(6, '0');
      this.colors.set(c, s);
    }
    return s;
  }

  clear(c) {
    this.ctx.fillStyle = this.css(c);
    this.ctx.fillRect(0, 0, this.width, this.height);
  }

  rect(x, y, w, h, c) {
    this.ctx.fillStyle = this.css(c);
    this.ctx.fillRect(x, y, w, h);
  }

  circle(x, y, r, c) {
    const { ctx } = this;
    ctx.fillStyle = this.css(c);
    ctx.beginPath();
    ctx.arc(x, y, Math.max(0, r), 0, Math.PI * 2);
    ctx.fill();
  }

  line(x1, y1, x2, y2, w, c) {
    const { ctx } = this;
    ctx.strokeStyle = this.css(c);
    ctx.lineWidth = w;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }

  text(s, x, y, size, c) {
    const { ctx } = this;
    ctx.fillStyle = this.css(c);
    ctx.font = `${size}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
    ctx.textBaseline = 'top';
    ctx.fillText(s, x, y);
  }
}

const GAME_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space']);
const isTyping = (e) => e.target instanceof Element && e.target.closest('textarea, input, select, [contenteditable]');

// play(compiled, canvas, { print, onError, seed }) -> { stop() }
// Calls main() once, then frame(dt) every animation frame, and on_click(x, y) on clicks.
export async function play(compiled, canvas, { print = (s) => console.log(s), onError = (e) => console.error(e), seed } = {}) {
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const draw = new CanvasBackend(ctx);
  const input = new InputState();
  const m = await instantiate(compiled, { draw, input, print, seed });

  let running = true;
  let raf = 0;
  const listeners = [];
  const listen = (target, type, fn) => {
    target.addEventListener(type, fn);
    listeners.push([target, type, fn]);
  };
  const stop = () => {
    running = false;
    cancelAnimationFrame(raf);
    for (const [target, type, fn] of listeners) target.removeEventListener(type, fn);
  };
  const safe = (fn) => {
    try {
      fn();
      return true;
    } catch (e) {
      stop();
      onError(e);
      return false;
    }
  };
  const pos = (e) => {
    const r = canvas.getBoundingClientRect();
    input.mouseX = ((e.clientX - r.left) * canvas.width) / r.width;
    input.mouseY = ((e.clientY - r.top) * canvas.height) / r.height;
  };

  listen(window, 'keydown', (e) => {
    if (isTyping(e)) return;
    if (GAME_KEYS.has(e.code)) e.preventDefault();
    input.keyDown(e.code, e.key);
  });
  listen(window, 'keyup', (e) => input.keyUp(e.code, e.key));
  listen(window, 'blur', () => input.down.clear());
  listen(canvas, 'pointermove', pos);
  listen(canvas, 'pointerdown', (e) => {
    pos(e);
    input.mouseDown = true;
    if (m.has('on_click')) safe(() => m.call('on_click', input.mouseX, input.mouseY));
  });
  listen(window, 'pointerup', () => { input.mouseDown = false; });

  const controller = { stop, get running() { return running; } };
  if (m.has('main') && !safe(() => m.call('main'))) return controller;
  if (m.has('frame')) {
    let last = performance.now();
    const tick = (t) => {
      if (!running) return;
      const dt = Math.min(0.1, Math.max(0, (t - last) / 1000));
      last = t;
      if (!safe(() => m.call('frame', dt))) return;
      input.endFrame();
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
  }
  return controller;
}

// Compiles and runs every <script type="text/clair"> (inline or with src=) in a canvas placed after it.
export async function autoRun(root = document) {
  for (const script of root.querySelectorAll('script[type="text/clair"]')) {
    const file = script.getAttribute('src') ?? 'inline.clair';
    const source = script.src ? await (await fetch(script.src)).text() : script.textContent;
    const canvas = document.createElement('canvas');
    canvas.width = Number(script.dataset.width ?? 640);
    canvas.height = Number(script.dataset.height ?? 480);
    canvas.tabIndex = 0;
    canvas.className = 'clair-canvas';
    canvas.style.maxWidth = '100%';
    script.after(canvas);
    const showError = (text) => {
      const pre = document.createElement('pre');
      pre.className = 'clair-error';
      pre.style.color = '#ff6b6b';
      pre.textContent = text;
      canvas.after(pre);
    };
    const result = compile(source);
    if (!result.ok) {
      showError(result.diagnostics.map((d) => formatDiagnostic(d, source, file)).join('\n'));
      continue;
    }
    play(result, canvas, { onError: (e) => showError(formatDiagnostic(e.toDiagnostic(source), source, file)) });
  }
}
