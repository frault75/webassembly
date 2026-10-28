import {
  OP, VAL, BLOCK_VOID, I32_TRUNC_SAT_F64_S, SECTION,
  uleb, sleb, f64Bytes, utf8Bytes, name, vec, section,
} from './wasm.js';

// Loop iterations between two calls to rt.fuel, which checks the time limit.
export const FUEL = 1_000_000;
const MAGIC = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];

const I32_OPS = {
  '+': OP.i32_add, '-': OP.i32_sub, '*': OP.i32_mul, '/': OP.i32_div_s, '%': OP.i32_rem_s,
  '&': OP.i32_and, '|': OP.i32_or, '^': OP.i32_xor, '<<': OP.i32_shl, '>>': OP.i32_shr_s,
  '==': OP.i32_eq, '!=': OP.i32_ne, '<': OP.i32_lt_s, '<=': OP.i32_le_s, '>': OP.i32_gt_s, '>=': OP.i32_ge_s,
};
const F64_OPS = {
  '+': OP.f64_add, '-': OP.f64_sub, '*': OP.f64_mul, '/': OP.f64_div,
  '==': OP.f64_eq, '!=': OP.f64_ne, '<': OP.f64_lt, '<=': OP.f64_le, '>': OP.f64_gt, '>=': OP.f64_ge,
};

const val = (t) => (t === 'f64' ? VAL.f64 : VAL.i32);
const align = (n, a) => Math.ceil(n / a) * a;
const u32le = (v) => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255];

export function generate(info, { tests = false } = {}) {
  return new Generator(info, tests).module();
}

class Generator {
  constructor(info, withTests) {
    this.info = info;
    this.withTests = withTests;
  }

  layout() {
    const image = [];
    const write = (at, bytes) => bytes.forEach((b, k) => { image[at + k] = b; });
    let addr = 8; // keep address 0 free
    this.strAddr = new Map();
    for (const s of this.info.strings.keys()) {
      addr = align(addr, 4);
      const bytes = utf8Bytes(s);
      this.strAddr.set(s, addr);
      write(addr, [...u32le(bytes.length), ...bytes]);
      addr += 4 + bytes.length;
    }
    // Initialized arrays first, so the data segment stops before the zero-filled ones.
    const arrays = [...this.info.arrays].sort((a, b) => Number(!!b.init) - Number(!!a.init));
    for (const arr of arrays) {
      arr.size = arr.elem === 'f64' ? 8 : 4;
      addr = align(addr, 8);
      arr.addr = addr;
      arr.init?.forEach((v, k) => {
        const at = addr + k * arr.size;
        if (arr.elem === 'f64') write(at, f64Bytes(v));
        else if (arr.elem === 'str') write(at, u32le(this.strAddr.get(v)));
        else write(at, u32le(v === true ? 1 : v === false ? 0 : v));
      });
      addr += arr.len * arr.size;
    }
    this.memoryEnd = addr;
    this.image = Array.from(image, (b) => b ?? 0);
  }

  module() {
    const { info } = this;
    this.layout();
    if (info.usesFuel) info.imports.set('rt.fuel', { module: 'rt', field: 'fuel', params: ['i32'], results: ['i32'] });
    const imports = [...info.imports.entries()];
    this.importIndex = new Map(imports.map(([key], i) => [key, i]));
    const fns = [...info.functions, ...(this.withTests ? info.tests : [])];
    fns.forEach((fn, i) => { fn.index = imports.length + i; });
    this.fuelGlobal = info.globals.length;

    const bodies = fns.map((fn) => new FnGen(this, fn).generate());

    const types = [];
    const typeKeys = new Map();
    const typeIndex = (params, results) => {
      const key = params.join(',') + '->' + results.join(',');
      if (!typeKeys.has(key)) {
        typeKeys.set(key, types.length);
        types.push([0x60, ...vec(params.map((t) => [val(t)])), ...vec(results.map((t) => [val(t)]))]);
      }
      return typeKeys.get(key);
    };
    const importEntries = imports.map(([, imp]) => [...name(imp.module), ...name(imp.field), 0x00, ...uleb(typeIndex(imp.params, imp.results))]);
    const funcEntries = fns.map((fn) => uleb(typeIndex(fn.params.map((x) => x.type), fn.ret ? [fn.ret] : [])));

    const pages = Math.max(1, Math.ceil(this.memoryEnd / 65536));
    const globals = info.globals.map((g) => [val(g.type), 0x01, ...constInstr(g.type, g.type === 'str' ? this.strAddr.get(g.value) : g.value), OP.end]);
    if (info.usesFuel) globals.push([VAL.i32, 0x01, OP.i32_const, ...sleb(FUEL), OP.end]);

    const exports = [[...name('memory'), 0x02, 0x00]];
    for (const fn of info.functions) if (fn.exported) exports.push([...name(fn.name), 0x00, ...uleb(fn.index)]);
    const tests = this.withTests ? info.tests.map((t, i) => ({ name: t.name, line: t.line, export: `__test_${i}` })) : [];
    tests.forEach((t, i) => exports.push([...name(t.export), 0x00, ...uleb(info.tests[i].index)]));

    const codePayload = [...uleb(bodies.length)];
    const bodyStarts = [];
    for (const b of bodies) {
      codePayload.push(...uleb(b.bytes.length));
      bodyStarts.push(codePayload.length);
      codePayload.push(...b.bytes);
    }

    const out = [...MAGIC];
    out.push(...section(SECTION.type, vec(types)));
    if (importEntries.length) out.push(...section(SECTION.import, vec(importEntries)));
    out.push(...section(SECTION.function, vec(funcEntries)));
    out.push(...section(SECTION.memory, vec([[0x00, ...uleb(pages)]])));
    if (globals.length) out.push(...section(SECTION.global, vec(globals)));
    out.push(...section(SECTION.export, vec(exports)));
    const codeStart = out.length;
    out.push(...section(SECTION.code, codePayload));
    const payloadStart = codeStart + 1 + uleb(codePayload.length).length;
    if (this.image.length > 8) {
      const data = this.image.slice(8);
      out.push(...section(SECTION.data, vec([[0x00, OP.i32_const, ...sleb(8), OP.end, ...uleb(data.length), ...data]])));
    }

    // "name" custom section: engines show these names in stack traces.
    const fnNames = [
      ...imports.map(([key], i) => [...uleb(i), ...name(key)]),
      ...fns.map((fn) => [...uleb(fn.index), ...name(fn.node.kind === 'Test' ? `test ${fn.name}` : fn.name)]),
    ];
    const sub = vec(fnNames);
    out.push(...section(SECTION.custom, [...name('name'), 0x01, ...uleb(sub.length), ...sub]));

    // Byte offset of each statement -> source line, to point runtime traps at the source.
    // A trap at the very start of a body (stack overflow) maps to the function's own line.
    const sourceMap = [];
    bodies.forEach((b, i) => {
      sourceMap.push([payloadStart + bodyStarts[i], fns[i].node.loc.line]);
      for (const [off, line] of b.marks) sourceMap.push([payloadStart + bodyStarts[i] + b.prefix + off, line]);
    });
    sourceMap.sort((a, b) => a[0] - b[0]);

    return {
      bytes: new Uint8Array(out),
      sourceMap,
      tests,
      functionNames: [...imports.map(([key]) => key), ...fns.map((fn) => (fn.node.kind === 'Test' ? `test "${fn.name}"` : fn.name))],
      exports: info.functions.filter((f) => f.exported).map((f) => f.name),
      arrays: info.arrays.map((a) => a.name),
      memoryBytes: this.memoryEnd,
    };
  }
}

function constInstr(type, value) {
  if (type === 'f64') return [OP.f64_const, ...f64Bytes(value)];
  return [OP.i32_const, ...sleb(value === true ? 1 : value === false ? 0 : value)];
}

class FnGen {
  constructor(g, fn) {
    this.g = g;
    this.fn = fn;
    this.code = [];
    this.locals = fn.localTypes.map((t) => (t === 'f64' ? 'f64' : 'i32'));
    this.labels = [];
    this.marks = [];
  }

  emit(...bytes) { this.code.push(...bytes); }
  i32(v) { this.emit(OP.i32_const, ...sleb(v)); }
  f64(v) { this.emit(OP.f64_const, ...f64Bytes(v)); }
  temp(type) { return this.locals.push(type === 'f64' ? 'f64' : 'i32') - 1; }
  get(local) { this.emit(OP.local_get, ...uleb(local)); }
  set(local) { this.emit(OP.local_set, ...uleb(local)); }
  callImport(key) { this.emit(OP.call, ...uleb(this.g.importIndex.get(key))); }

  depth(kind) {
    for (let i = this.labels.length - 1; i >= 0; i--) if (this.labels[i] === kind) return this.labels.length - 1 - i;
    throw new Error(`internal: no ${kind} label`);
  }

  generate() {
    for (const s of this.fn.node.body.stmts) this.stmt(s);
    if (this.fn.ret) this.emit(OP.unreachable);
    this.emit(OP.end);

    const groups = [];
    for (const t of this.locals.slice(this.fn.params.length)) {
      const last = groups[groups.length - 1];
      if (last && last[1] === t) last[0]++;
      else groups.push([1, t]);
    }
    const prefix = vec(groups.map(([n, t]) => [...uleb(n), val(t)]));
    return { bytes: [...prefix, ...this.code], prefix: prefix.length, marks: this.marks };
  }

  block(b) {
    for (const s of b.stmts) this.stmt(s);
  }

  stmt(s) {
    this.marks.push([this.code.length, s.loc.line]);
    switch (s.kind) {
      case 'Let':
        this.expr(s.init);
        this.set(s.id);
        return;
      case 'Assign':
        return this.assign(s);
      case 'If':
        this.expr(s.cond);
        this.emit(OP.if, BLOCK_VOID);
        this.labels.push('if');
        this.block(s.then);
        if (s.else) {
          this.emit(OP.else);
          if (s.else.kind === 'If') this.stmt(s.else);
          else this.block(s.else);
        }
        this.emit(OP.end);
        this.labels.pop();
        return;
      case 'While':
        this.loop(s, () => {
          this.expr(s.cond);
          this.emit(OP.i32_eqz, OP.br_if, ...uleb(this.depth('break')));
        }, () => {});
        return;
      case 'For': {
        const end = this.temp('i32');
        this.expr(s.from);
        this.set(s.varId);
        this.expr(s.to);
        this.set(end);
        this.loop(s, () => {
          this.get(s.varId);
          this.get(end);
          this.emit(OP.i32_ge_s, OP.br_if, ...uleb(this.depth('break')));
        }, () => {
          this.get(s.varId);
          this.i32(1);
          this.emit(OP.i32_add);
          this.set(s.varId);
        });
        return;
      }
      case 'Break':
        this.emit(OP.br, ...uleb(this.depth('break')));
        return;
      case 'Continue':
        this.emit(OP.br, ...uleb(this.depth('continue')));
        return;
      case 'Return':
        if (s.value) this.expr(s.value);
        this.emit(OP.return);
        return;
      case 'Block':
        return this.block(s);
      case 'ExprStmt':
        this.expr(s.expr);
        if (s.expr.type !== 'void') this.emit(OP.drop);
        return;
    }
  }

  // block $break { loop $loop { <test>; block $continue { body } <step>; fuel; br $loop } }
  loop(s, test, step) {
    this.emit(OP.block, BLOCK_VOID);
    this.labels.push('break');
    this.emit(OP.loop, BLOCK_VOID);
    this.labels.push('loop');
    test();
    this.emit(OP.block, BLOCK_VOID);
    this.labels.push('continue');
    this.block(s.body);
    this.emit(OP.end);
    this.labels.pop();
    step();
    this.fuel(s.loc.line);
    this.emit(OP.br, ...uleb(this.depth('loop')));
    this.emit(OP.end);
    this.labels.pop();
    this.emit(OP.end);
    this.labels.pop();
  }

  fuel(line) {
    const gi = uleb(this.g.fuelGlobal);
    this.emit(OP.global_get, ...gi);
    this.i32(1);
    this.emit(OP.i32_sub, OP.global_set, ...gi, OP.global_get, ...gi, OP.i32_eqz, OP.if, BLOCK_VOID);
    this.i32(line);
    this.callImport('rt.fuel');
    this.emit(OP.global_set, ...gi, OP.end);
  }

  assign(s) {
    const target = s.target;
    const op = s.op === '=' ? null : s.op.slice(0, -1);
    if (target.kind === 'Ident') {
      const ref = target.ref;
      const get = () => (ref.kind === 'local' ? this.get(ref.id) : this.emit(OP.global_get, ...uleb(ref.global.index)));
      if (op) this.binop(op, s.type, get, () => this.expr(s.value));
      else this.expr(s.value);
      if (ref.kind === 'local') this.set(ref.id);
      else this.emit(OP.global_set, ...uleb(ref.global.index));
      return;
    }
    const arr = target.array.ref.array;
    const a = this.temp('i32');
    this.address(target);
    this.set(a);
    this.get(a);
    if (op) {
      this.binop(op, s.type, () => { this.get(a); this.load(arr); }, () => this.expr(s.value));
    } else {
      this.expr(s.value);
    }
    this.store(arr);
  }

  // Pushes the byte offset of a[i] relative to the array base, after a bounds check.
  address(n) {
    const arr = n.array.ref.array;
    const t = this.temp('i32');
    this.expr(n.index);
    this.emit(OP.local_tee, ...uleb(t));
    this.i32(arr.len);
    this.emit(OP.i32_ge_u, OP.if, BLOCK_VOID);
    this.get(t);
    this.i32(arr.len);
    this.i32(arr.id);
    this.i32(n.loc.line);
    this.callImport('rt.oob');
    this.emit(OP.unreachable, OP.end);
    this.get(t);
    this.i32(arr.size);
    this.emit(OP.i32_mul);
  }

  load(arr) {
    if (arr.elem === 'f64') this.emit(OP.f64_load, 3, ...uleb(arr.addr));
    else this.emit(OP.i32_load, 2, ...uleb(arr.addr));
  }

  store(arr) {
    if (arr.elem === 'f64') this.emit(OP.f64_store, 3, ...uleb(arr.addr));
    else this.emit(OP.i32_store, 2, ...uleb(arr.addr));
  }

  constant(type, value) {
    if (type === 'f64') this.f64(value);
    else if (type === 'str') this.i32(this.g.strAddr.get(value));
    else this.i32(value === true ? 1 : value === false ? 0 : value);
  }

  expr(n) {
    switch (n.kind) {
      case 'Int':
        if (n.type === 'f64') this.f64(n.value);
        else this.i32(n.value);
        break;
      case 'Float':
        this.f64(n.value);
        break;
      case 'Bool':
        this.i32(n.value ? 1 : 0);
        break;
      case 'Str':
        this.i32(this.g.strAddr.get(n.value));
        break;
      case 'Ident': {
        const r = n.ref;
        if (r.kind === 'local') this.get(r.id);
        else if (r.kind === 'global') this.emit(OP.global_get, ...uleb(r.global.index));
        else this.constant(r.type, r.value);
        break;
      }
      case 'Member':
        this.constant(n.constant.type, n.constant.value);
        break;
      case 'Unary':
        if (n.op === '!') {
          this.expr(n.operand);
          this.emit(OP.i32_eqz);
        } else if (n.type === 'f64') {
          this.expr(n.operand);
          this.emit(OP.f64_neg);
        } else {
          this.i32(0);
          this.expr(n.operand);
          this.emit(OP.i32_sub);
        }
        break;
      case 'Binary':
        if (n.op === '&&') {
          this.expr(n.left);
          this.emit(OP.if, VAL.i32);
          this.expr(n.right);
          this.emit(OP.else);
          this.i32(0);
          this.emit(OP.end);
        } else if (n.op === '||') {
          this.expr(n.left);
          this.emit(OP.if, VAL.i32);
          this.i32(1);
          this.emit(OP.else);
          this.expr(n.right);
          this.emit(OP.end);
        } else {
          this.binop(n.op, n.left.type, () => this.expr(n.left), () => this.expr(n.right));
        }
        break;
      case 'Cast':
        this.expr(n.expr);
        if (n.expr.type === 'i32' && n.type === 'f64') this.emit(OP.f64_convert_i32_s);
        else if (n.expr.type === 'f64' && n.type === 'i32') this.emit(...I32_TRUNC_SAT_F64_S);
        break;
      case 'Call':
        this.call(n);
        break;
      case 'Index':
        this.address(n);
        this.load(n.array.ref.array);
        break;
      default:
        throw new Error(`internal: cannot generate ${n.kind}`);
    }
    if (n.toF64) this.emit(OP.f64_convert_i32_s);
  }

  binop(op, type, left, right) {
    if (type === 'f64' && op === '%') {
      // a - b * trunc(a / b), like JavaScript's %.
      const a = this.temp('f64');
      const b = this.temp('f64');
      left();
      this.set(a);
      right();
      this.set(b);
      this.get(a);
      this.get(a);
      this.get(b);
      this.emit(OP.f64_div, OP.f64_trunc);
      this.get(b);
      this.emit(OP.f64_mul, OP.f64_sub);
      return;
    }
    left();
    right();
    this.emit(type === 'f64' ? F64_OPS[op] : I32_OPS[op]);
  }

  minMax(type, a, b, isMin) {
    if (type === 'f64') {
      a();
      b();
      this.emit(isMin ? OP.f64_min : OP.f64_max);
      return;
    }
    const ta = this.temp('i32');
    const tb = this.temp('i32');
    a();
    this.set(ta);
    b();
    this.set(tb);
    this.get(ta);
    this.get(tb);
    this.get(ta);
    this.get(tb);
    this.emit(isMin ? OP.i32_lt_s : OP.i32_gt_s, OP.select);
  }

  call(n) {
    if (n.fn) {
      n.args.forEach((a) => this.expr(a));
      this.emit(OP.call, ...uleb(n.fn.index));
      return;
    }
    const spec = n.builtin;
    const args = n.args;
    const arg = (i) => () => this.expr(args[i]);
    switch (spec.special ?? n.builtinName) {
      case 'round':
        this.expr(args[0]);
        this.f64(0.5);
        this.emit(OP.f64_add, OP.f64_floor);
        return;
      case 'abs':
        if (n.T === 'f64') {
          this.expr(args[0]);
          this.emit(OP.f64_abs);
        } else {
          const t = this.temp('i32');
          this.expr(args[0]);
          this.set(t);
          this.i32(0);
          this.get(t);
          this.emit(OP.i32_sub);
          this.get(t);
          this.get(t);
          this.i32(0);
          this.emit(OP.i32_lt_s, OP.select);
        }
        return;
      case 'min':
      case 'max':
        this.minMax(n.T, arg(0), arg(1), spec.special === 'min');
        return;
      case 'clamp':
        this.minMax(n.T, () => this.minMax(n.T, arg(0), arg(1), false), arg(2), true);
        return;
      case 'rgb':
        args.forEach((a, i) => {
          this.expr(a);
          this.i32(255);
          this.emit(OP.i32_and);
          if (i < 2) {
            this.i32(i === 0 ? 16 : 8);
            this.emit(OP.i32_shl);
          }
          if (i > 0) this.emit(OP.i32_or);
        });
        return;
      case 'len':
        this.i32(args[0].ref.array.len);
        return;
      case 'assert':
        this.expr(args[0]);
        this.emit(OP.i32_eqz, OP.if, BLOCK_VOID);
        this.i32(n.line);
        this.callImport(n.importKey);
        this.emit(OP.end);
        return;
      case 'assert_eq':
        this.expr(args[0]);
        this.expr(args[1]);
        this.i32(n.line);
        this.callImport(n.importKey);
        return;
      case 'panic':
        this.expr(args[0]);
        this.i32(n.line);
        this.callImport(n.importKey);
        this.emit(OP.unreachable);
        return;
    }
    args.forEach((a) => this.expr(a));
    if (spec.op) this.emit(...spec.op);
    else this.callImport(n.importKey);
  }
}
