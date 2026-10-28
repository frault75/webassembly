import { diag, closest } from './diagnostics.js';
import {
  NAMESPACES, NAMESPACE_CONSTANTS, GLOBAL_BUILTINS, TYPE_NAMES, ENTRY_POINTS, ALIASES, signature,
} from './builtins.js';

const NUMERIC = new Set(['i32', 'f64']);
const ARITH = new Set(['+', '-', '*', '/', '%']);
const BITWISE = new Set(['&', '|', '^', '<<', '>>']);
const COMPARISON = new Set(['==', '!=', '<', '<=', '>', '>=']);
const RESERVED = new Set([...Object.keys(NAMESPACES), ...Object.keys(GLOBAL_BUILTINS), ...TYPE_NAMES]);

const TYPE_ALIASES = {
  int: 'i32', integer: 'i32', i64: 'i32', u32: 'i32', u8: 'i32', usize: 'i32', isize: 'i32', char: 'i32',
  float: 'f64', double: 'f64', f32: 'f64', number: 'f64', Number: 'f64',
  string: 'str', String: 'str', boolean: 'bool', Boolean: 'bool', void: 'no return type (omit `-> ...`)',
};

const MAX_ARRAY_ELEMENTS = 16 * 1024 * 1024;

const isIntLiteral = (n) => n.kind === 'Int' || (n.kind === 'Unary' && n.op === '-' && isIntLiteral(n.operand));
const wasmType = (t) => (t === 'f64' ? 'f64' : 'i32');
const typeName = (t) => (typeof t === 'object' ? `[${t.elem}; ${t.len}]` : t);

export function check(program) {
  const c = new Checker();
  c.run(program);
  return { diagnostics: c.diags, info: c.info };
}

class Checker {
  constructor() {
    this.diags = [];
    this.globals = new Map();
    this.info = {
      functions: [],
      tests: [],
      globals: [],
      arrays: [],
      strings: new Map(),
      imports: new Map(),
      usesFuel: false,
    };
  }

  error(code, message, loc, hint) {
    this.diags.push(diag(code, message, loc, hint));
    return 'error';
  }

  useImport(module, field, params, ret) {
    const key = `${module}.${field}`;
    if (!this.info.imports.has(key)) {
      this.info.imports.set(key, {
        module, field,
        params: params.map(wasmType),
        results: ret === 'void' || ret == null ? [] : [wasmType(ret)],
      });
    }
    return key;
  }

  intern(value) {
    if (!this.info.strings.has(value)) this.info.strings.set(value, this.info.strings.size);
  }

  // ---------- top level ----------

  run(program) {
    for (const item of program.items) {
      if (item.kind === 'Fn') this.declareFunction(item);
    }
    for (const item of program.items) {
      if (item.kind === 'Global') this.declareGlobal(item);
    }
    for (const fn of this.info.functions) this.checkFunction(fn);
    for (const item of program.items) {
      if (item.kind === 'Test') {
        const test = { name: item.name, node: item, params: [], ret: null, localTypes: [], line: item.loc.line };
        this.info.tests.push(test);
        this.checkBody(test, item.body);
      }
    }
    const exported = new Set(this.info.functions.filter((f) => f.exported).map((f) => f.name));
    if (!exported.has('main') && !exported.has('frame') && this.info.tests.length === 0 && this.diags.length === 0) {
      this.diags.push(diag('W0001', 'nothing to run: the program exports neither `main` nor `frame`', { line: 1, col: 1 }, 'add `export fn main() { ... }` (runs once) or `export fn frame(dt: f64) { ... }` (runs every frame)'));
    }
  }

  checkName(name, loc) {
    if (RESERVED.has(name)) {
      this.error('E0215', `\`${name}\` is a reserved name (built-in ${TYPE_NAMES.has(name) ? 'type' : NAMESPACES[name] ? 'namespace' : 'function'})`, loc, `pick another name, like \`my_${name}\``);
      return false;
    }
    if (this.globals.has(name)) {
      this.error('E0208', `\`${name}\` is already defined at top level`, loc, 'rename one of them');
      return false;
    }
    return true;
  }

  declareFunction(node) {
    const nameLoc = node.loc;
    if (!this.checkName(node.name, nameLoc)) return;
    const params = [];
    const seen = new Set();
    for (const p of node.params) {
      if (seen.has(p.name)) this.error('E0208', `parameter \`${p.name}\` is declared twice`, p.loc);
      seen.add(p.name);
      if (RESERVED.has(p.name)) this.error('E0215', `\`${p.name}\` is a reserved name`, p.loc, `rename it, like \`${p.name}_\``);
      const type = this.resolveType(p.type, false);
      params.push({ name: p.name, type });
    }
    const ret = node.ret ? this.resolveType(node.ret, false) : null;
    const fn = {
      name: node.name, exported: node.exported, params, ret, node,
      localTypes: params.map((x) => x.type),
    };
    this.info.functions.push(fn);
    this.globals.set(node.name, { kind: 'fn', fn });

    if (node.name in ENTRY_POINTS) {
      const expected = ENTRY_POINTS[node.name];
      const want = `export fn ${node.name}(${expected.params.map((t, i) => `${['dt', 'x', 'y'][node.name === 'on_click' ? i + 1 : i]}: ${t}`).join(', ')})`;
      const sameParams = params.length === expected.params.length && params.every((x, i) => x.type === expected.params[i]);
      if (!node.exported) {
        this.error('E0212', `\`${node.name}\` must be exported so the page can call it`, nameLoc, `write \`${want}\``);
      } else if (!sameParams || ret) {
        this.error('E0212', `\`${node.name}\` has the wrong signature for an entry point`, nameLoc, `write \`${want}\``);
      }
    } else if (node.exported) {
      for (const [i, x] of params.entries()) {
        if (x.type === 'str') this.error('E0212', 'exported functions cannot take `str` parameters (the page cannot create Clair strings)', node.params[i].loc);
      }
    }
  }

  resolveType(t, allowArray) {
    if (t.kind === 'ArrayType') {
      if (!allowArray) {
        this.error('E0210', 'arrays can only be declared at top level', t.loc, 'declare `var name: [i32; 10];` outside any function; functions use it by name');
        return 'error';
      }
      const elem = this.resolveType(t.elem, false);
      const sizeType = this.expr(t.size, 'i32');
      let len = this.constValue(t.size);
      if (sizeType !== 'error' && (sizeType !== 'i32' || len === undefined)) {
        this.error('E0217', 'the size of an array must be a constant i32', t.size.loc, 'use a literal or a top-level `let` constant, like `[i32; COLS * ROWS]`');
        len = 1;
      } else if (len !== undefined && (len < 1 || len > MAX_ARRAY_ELEMENTS)) {
        this.error('E0217', `array size ${len} is out of range (1..${MAX_ARRAY_ELEMENTS})`, t.size.loc);
        len = 1;
      }
      return { elem, len: len ?? 1 };
    }
    if (TYPE_NAMES.has(t.name)) return t.name;
    const alias = TYPE_ALIASES[t.name];
    const guess = alias ?? closest(t.name, [...TYPE_NAMES]);
    return this.error('E0216', `unknown type \`${t.name}\``, t.loc, guess ? (alias?.includes(' ') ? `use ${alias}` : `use \`${guess}\``) : 'types are i32, f64, bool, str');
  }

  declareGlobal(node) {
    if (!this.checkName(node.name, node.nameLoc)) return;
    if (node.type?.kind === 'ArrayType') {
      const type = this.resolveType(node.type, true);
      if (type === 'error') return;
      if (typeof type.elem !== 'string' || type.elem === 'error') return;
      let init = null;
      if (node.init) {
        if (node.init.kind !== 'ArrayLit') {
          this.error('E0217', 'an array is initialized with a list `[a, b, c]` or left empty (zero-filled)', node.init.loc);
        } else if (node.init.elems.length !== type.len) {
          this.error('E0217', `the array has size ${type.len} but the list has ${node.init.elems.length} elements`, node.init.loc, `make the size ${node.init.elems.length}, or list ${type.len} values`);
        } else {
          init = node.init.elems.map((e) => {
            const t = this.expr(e, type.elem);
            if (t !== 'error' && t !== type.elem) this.error('E0201', `expected \`${type.elem}\`, found \`${t}\``, e.loc);
            const v = this.constValue(e);
            if (v === undefined && t !== 'error') this.error('E0211', 'array elements must be constants', e.loc);
            if (type.elem === 'str') return e.value;
            return v ?? 0;
          });
        }
      } else if (!node.mutable) {
        this.error('E0217', `\`let\` array \`${node.name}\` is read-only, so it needs initial values`, node.loc, `use \`var ${node.name}: ...;\` for a zero-filled array you write to`);
      }
      const array = { name: node.name, elem: type.elem, len: type.len, mutable: node.mutable, init, id: this.info.arrays.length };
      this.info.arrays.push(array);
      this.globals.set(node.name, { kind: 'array', array });
      return;
    }

    if (node.init?.kind === 'ArrayLit') {
      this.error('E0217', 'an array literal needs an array type', node.loc, `write \`${node.mutable ? 'var' : 'let'} ${node.name}: [i32; ${node.init.elems.length}] = [...];\``);
      return;
    }
    let type = node.type ? this.resolveType(node.type, false) : null;
    let value;
    if (node.init) {
      const t = this.expr(node.init, type ?? undefined);
      if (type && t !== 'error' && type !== 'error' && t !== type) {
        this.error('E0201', `expected \`${type}\`, found \`${typeName(t)}\``, node.init.loc, conversionHint(t, type));
      }
      type = type ?? t;
      value = this.constValue(node.init);
      if (value === undefined && t !== 'error') {
        this.error('E0211', `the initial value of \`${node.name}\` must be a constant`, node.init.loc, node.mutable ? `declare \`var ${node.name}: ${type} = 0;\` and set the real value in \`export fn main()\`` : 'compute it in a function instead');
      }
    } else {
      if (!node.mutable) this.error('E0100', `constant \`${node.name}\` needs a value`, node.loc, `write \`let ${node.name} = ...;\``);
      if (!type) {
        this.error('E0100', `\`${node.name}\` needs a type or an initial value`, node.loc, `write \`var ${node.name}: i32 = 0;\``);
        type = 'error';
      }
    }
    if (type === 'void') type = this.error('E0201', 'this expression has no value', node.init.loc);
    if (type === 'str' && node.init?.kind === 'Str') value = node.init.value;
    value = value ?? (type === 'bool' ? false : 0);
    if (!node.mutable) {
      this.globals.set(node.name, { kind: 'const', type, value, node: node.init });
    } else {
      const global = { name: node.name, type, value, index: this.info.globals.length };
      this.info.globals.push(global);
      this.globals.set(node.name, { kind: 'global', type, mutable: true, global });
    }
  }

  // ---------- functions and statements ----------

  checkFunction(fn) {
    this.checkBody(fn, fn.node.body, fn.node.params);
    if (fn.ret && fn.ret !== 'error' && !alwaysReturns(fn.node.body)) {
      this.error('E0206', `function \`${fn.name}\` must return a \`${fn.ret}\` on every path`, fn.node.endLoc, 'add a `return ...;` before the closing `}`');
    }
  }

  checkBody(fn, body, params = []) {
    const scope = new Map();
    params.forEach((p, i) => scope.set(p.name, { kind: 'local', type: fn.params[i].type, mutable: false, id: i, param: true }));
    this.ctx = { fn, scopes: [scope], loops: 0 };
    this.block(body, false);
    this.ctx = null;
  }

  lookup(name) {
    if (this.ctx) {
      for (let i = this.ctx.scopes.length - 1; i >= 0; i--) {
        const s = this.ctx.scopes[i].get(name);
        if (s) return s;
      }
    }
    return this.globals.get(name);
  }

  visibleNames() {
    const names = new Set(this.globals.keys());
    if (this.ctx) for (const s of this.ctx.scopes) for (const k of s.keys()) names.add(k);
    return [...names];
  }

  declareLocal(name, type, mutable, loc, extra = {}) {
    const scope = this.ctx.scopes[this.ctx.scopes.length - 1];
    if (RESERVED.has(name)) this.error('E0215', `\`${name}\` is a reserved name`, loc, `rename it, like \`${name}_\``);
    if (scope.has(name)) this.error('E0208', `\`${name}\` is already declared in this block`, loc, `assign it with \`${name} = ...;\` (declared with \`var\`), or pick another name`);
    const id = this.ctx.fn.localTypes.push(type === 'error' ? 'i32' : type) - 1;
    scope.set(name, { kind: 'local', type, mutable, id, ...extra });
    return id;
  }

  block(node, newScope = true) {
    if (newScope) this.ctx.scopes.push(new Map());
    for (const s of node.stmts) this.stmt(s);
    if (newScope) this.ctx.scopes.pop();
  }

  condition(expr, what) {
    const t = this.expr(expr, 'bool');
    if (t !== 'bool' && t !== 'error') {
      this.error('E0214', `the condition of \`${what}\` must be a bool, found \`${typeName(t)}\``, expr.loc, NUMERIC.has(t) ? 'compare explicitly, like `n != 0`' : undefined);
    }
  }

  stmt(s) {
    switch (s.kind) {
      case 'Let': {
        let type = s.type ? this.resolveType(s.type, false) : undefined;
        const t = this.expr(s.init, type);
        if (t === 'void') {
          this.error('E0201', 'this call returns nothing, so it cannot initialize a variable', s.init.loc);
        } else if (type && type !== 'error' && t !== 'error' && t !== type) {
          this.error('E0201', `\`${s.name}\` is declared \`${type}\` but the value is \`${typeName(t)}\``, s.init.loc, conversionHint(t, type, s.init));
        }
        type = type ?? (t === 'void' ? 'error' : t);
        s.id = this.declareLocal(s.name, type, s.mutable, s.nameLoc);
        return;
      }
      case 'Assign':
        return this.assign(s);
      case 'If':
        this.condition(s.cond, 'if');
        this.block(s.then);
        if (s.else) {
          if (s.else.kind === 'If') this.stmt(s.else);
          else this.block(s.else);
        }
        return;
      case 'While':
        this.info.usesFuel = true;
        this.condition(s.cond, 'while');
        this.ctx.loops++;
        this.block(s.body);
        this.ctx.loops--;
        return;
      case 'For': {
        this.info.usesFuel = true;
        for (const bound of [s.from, s.to]) {
          const t = this.expr(bound, 'i32');
          if (t !== 'i32' && t !== 'error') this.error('E0201', `range bounds must be \`i32\`, found \`${typeName(t)}\``, bound.loc, t === 'f64' ? 'convert with `as i32`, or use a `while` loop for f64 steps' : undefined);
        }
        this.ctx.scopes.push(new Map());
        s.varId = this.declareLocal(s.var, 'i32', false, s.varLoc, { loopVar: true });
        this.ctx.loops++;
        this.block(s.body);
        this.ctx.loops--;
        this.ctx.scopes.pop();
        return;
      }
      case 'Break':
      case 'Continue':
        if (this.ctx.loops === 0) this.error('E0209', `\`${s.kind.toLowerCase()}\` outside of a loop`, s.loc);
        return;
      case 'Return': {
        const ret = this.ctx.fn.ret;
        if (!ret) {
          if (s.value) {
            const t = this.expr(s.value);
            const where = this.ctx.fn.node.kind === 'Test' ? 'a test' : `function \`${this.ctx.fn.name}\``;
            this.error('E0213', `${where} has no return type, so \`return\` cannot carry a value`, s.value.loc,
              this.ctx.fn.node.kind === 'Test' ? undefined : `add \`-> ${t === 'error' ? 'i32' : typeName(t)}\` after the parameter list, or write \`return;\``);
          }
          return;
        }
        if (!s.value) {
          this.error('E0213', `function \`${this.ctx.fn.name}\` must return a \`${ret}\``, s.loc, `write \`return value;\``);
          return;
        }
        const t = this.expr(s.value, ret);
        if (t !== 'error' && ret !== 'error' && t !== ret) {
          this.error('E0201', `function \`${this.ctx.fn.name}\` returns \`${ret}\` but this value is \`${typeName(t)}\``, s.value.loc, conversionHint(t, ret, s.value));
        }
        return;
      }
      case 'Block':
        return this.block(s);
      case 'ExprStmt': {
        const e = s.expr;
        this.expr(e);
        if (e.kind !== 'Call') {
          this.error('E0100', 'this expression is computed and then thrown away', e.loc,
            e.kind === 'Binary' && e.op === '==' ? 'to assign, write `=` instead of `==`' : 'assign it to a variable or remove it');
        }
        return;
      }
    }
  }

  assign(s) {
    const target = s.target;
    let type;
    if (target.kind === 'Ident') {
      const sym = this.lookup(target.name);
      if (!sym) {
        this.unknownName(target);
        this.expr(s.value);
        return;
      }
      target.ref = sym;
      if (sym.kind === 'array') {
        this.error('E0210', `cannot assign a whole array (\`${target.name}\`)`, target.loc, `assign elements one by one: \`${target.name}[i] = ...;\``);
        return;
      }
      if (sym.kind === 'fn') {
        this.error('E0205', `\`${target.name}\` is a function`, target.loc);
        return;
      }
      if (!sym.mutable) {
        const why = sym.loopVar ? 'the loop variable' : sym.param ? 'parameter' : 'it is declared with `let`';
        const hint = sym.loopVar ? 'use a `while` loop with a `var` counter if you need to change it'
          : sym.param ? `copy it first: \`var ${target.name}_ = ${target.name};\``
          : `declare it with \`var ${target.name} = ...;\``;
        this.error('E0205', `cannot assign to \`${target.name}\`: ${sym.loopVar || sym.param ? `\`${target.name}\` is ${why}` : why}`, target.loc, hint);
      }
      type = sym.type;
    } else {
      type = this.index(target);
      const array = target.array.ref?.array;
      if (array && !array.mutable) {
        this.error('E0205', `\`${array.name}\` is declared with \`let\`, so its elements are read-only`, target.loc, `declare it with \`var ${array.name}: ...\``);
      }
    }
    if (s.op !== '=' && type !== 'error' && !NUMERIC.has(type)) {
      this.error('E0214', `\`${s.op}\` needs a number, but \`${target.kind === 'Ident' ? target.name : 'this element'}\` is \`${type}\``, s.loc);
      return;
    }
    const t = this.expr(s.value, type === 'error' ? undefined : type);
    if (t !== 'error' && type !== 'error' && t !== type) {
      this.error('E0201', `cannot assign \`${typeName(t)}\` to \`${type}\``, s.value.loc, conversionHint(t, type, s.value));
    }
    s.type = type;
  }

  // ---------- expressions ----------

  expr(n, expected) {
    const t = this.exprInner(n, expected);
    n.type = t;
    return t;
  }

  exprInner(n, expected) {
    switch (n.kind) {
      case 'Int': return expected === 'f64' ? 'f64' : 'i32';
      case 'Float': return 'f64';
      case 'Bool': return 'bool';
      case 'Str': this.intern(n.value); return 'str';
      case 'Ident': {
        const sym = this.lookup(n.name);
        if (!sym) return this.unknownName(n);
        n.ref = sym;
        if (sym.kind === 'array') return this.error('E0210', `array \`${n.name}\` cannot be used as a value`, n.loc, `read an element with \`${n.name}[i]\`, or its size with \`len(${n.name})\``);
        if (sym.kind === 'fn') return this.error('E0203', `\`${n.name}\` is a function`, n.loc, `call it: \`${n.name}(${sym.fn.params.map((x) => x.name).join(', ')})\``);
        return sym.type;
      }
      case 'Member': return this.member(n);
      case 'ArrayLit': return this.error('E0210', 'array literals are only allowed to initialize a top-level array', n.loc);
      case 'Unary': {
        if (n.op === '-') {
          const t = this.expr(n.operand, NUMERIC.has(expected) ? expected : undefined);
          if (t !== 'error' && !NUMERIC.has(t)) return this.error('E0214', `cannot negate a \`${typeName(t)}\``, n.loc);
          return t;
        }
        const t = this.expr(n.operand, 'bool');
        if (t !== 'error' && t !== 'bool') return this.error('E0214', `\`!\` needs a bool, found \`${typeName(t)}\``, n.loc, NUMERIC.has(t) ? 'write `x == 0`' : undefined);
        return 'bool';
      }
      case 'Binary': return this.binary(n, expected);
      case 'Cast': {
        const from = this.expr(n.expr);
        const to = this.resolveType(n.type, false);
        if (from === 'error' || to === 'error') return 'error';
        const ok = from === to || (from === 'i32' && to === 'f64') || (from === 'f64' && to === 'i32') || (from === 'bool' && to === 'i32');
        if (!ok) {
          return this.error('E0207', `cannot cast \`${typeName(from)}\` to \`${to}\``, n.loc,
            from === 'i32' && to === 'bool' ? 'write `x != 0`' : 'allowed: i32 as f64, f64 as i32, bool as i32');
        }
        return to;
      }
      case 'Call': return this.call(n, expected);
      case 'Index': return this.index(n);
    }
    return this.error('E0100', `unexpected ${n.kind}`, n.loc);
  }

  unknownName(n) {
    const alias = ALIASES[n.name];
    if (alias) return this.error('E0200', `unknown name \`${n.name}\``, n.loc, `use \`${alias}\``);
    if (NAMESPACES[n.name]) return this.error('E0200', `\`${n.name}\` is a namespace, not a value`, n.loc, `use one of its members, like \`${n.name}.${Object.keys(NAMESPACES[n.name])[0]}(...)\``);
    if (n.name === 'self' || n.name === 'this') return this.error('E0200', `\`${n.name}\` does not exist in Clair`, n.loc, 'there are no objects; use global variables and arrays');
    const guess = closest(n.name, [...this.visibleNames(), ...Object.keys(GLOBAL_BUILTINS)]);
    return this.error('E0200', `unknown name \`${n.name}\``, n.loc, guess ? `did you mean \`${guess}\`?` : 'declare it first with `let` or `var`');
  }

  namespaceError(n) {
    const sym = this.lookup(n.ns);
    if (sym?.kind === 'array' && (n.name === 'len' || n.name === 'length' || n.name === 'size')) {
      return this.error('E0210', 'arrays have no fields', n.loc, `write \`len(${n.ns})\``);
    }
    if (sym) return this.error('E0100', `\`${n.ns}\` is a ${sym.kind === 'local' ? 'variable' : sym.kind}, it has no members`, n.loc, 'Clair has no objects or methods; only namespaces like `math.` and `draw.` have members');
    const alias = ALIASES[n.ns];
    const guess = alias && NAMESPACES[alias] ? alias : closest(n.ns, Object.keys(NAMESPACES));
    return this.error('E0200', `unknown namespace \`${n.ns}\``, n.nsLoc, guess ? `did you mean \`${guess}\`?` : `namespaces: ${Object.keys(NAMESPACES).join(', ')}`);
  }

  memberList(ns) {
    const fns = Object.entries(NAMESPACES[ns]).map(([k, spec]) => signature(`${ns}.${k}`, spec));
    const consts = Object.keys(NAMESPACE_CONSTANTS[ns] ?? {}).map((k) => `${ns}.${k}`);
    return [...fns, ...consts].join(', ');
  }

  member(n) {
    if (!NAMESPACES[n.ns]) return this.namespaceError(n);
    const constant = NAMESPACE_CONSTANTS[n.ns]?.[n.name];
    if (constant) {
      n.constant = constant;
      return constant.type;
    }
    if (NAMESPACES[n.ns][n.name]) return this.error('E0203', `\`${n.ns}.${n.name}\` is a function`, n.loc, `call it: \`${signature(`${n.ns}.${n.name}`, NAMESPACES[n.ns][n.name])}\``);
    return this.unknownMember(n);
  }

  unknownMember(n) {
    const names = [...Object.keys(NAMESPACES[n.ns]), ...Object.keys(NAMESPACE_CONSTANTS[n.ns] ?? {})];
    const guess = closest(n.name, names) ?? (ALIASES[n.name]?.startsWith(n.ns + '.') ? ALIASES[n.name].slice(n.ns.length + 1) : null);
    const other = !guess && ALIASES[n.name];
    return this.error('E0204', `\`${n.ns}\` has no member \`${n.name}\``, n.loc,
      guess ? `did you mean \`${n.ns}.${guess}\`?` : other ? `did you mean \`${other}\`?` : `available: ${this.memberList(n.ns)}`);
  }

  // An integer literal takes the type of the other operand: `x * 2` is f64 when x is.
  numericOperands(n, expected) {
    const exp = NUMERIC.has(expected) ? expected : undefined;
    let tl = this.expr(n.left, exp);
    let tr = this.expr(n.right, NUMERIC.has(tl) ? tl : exp);
    if (tl !== tr) {
      if (isIntLiteral(n.left) && NUMERIC.has(tr)) tl = this.expr(n.left, tr);
      else if (isIntLiteral(n.right) && NUMERIC.has(tl)) tr = this.expr(n.right, tl);
    }
    return [tl, tr];
  }

  binary(n, expected) {
    const { op } = n;
    if (op === '&&' || op === '||') {
      for (const side of [n.left, n.right]) {
        const t = this.expr(side, 'bool');
        if (t !== 'bool' && t !== 'error') this.error('E0214', `\`${op}\` needs bool operands, found \`${typeName(t)}\``, side.loc, NUMERIC.has(t) ? 'compare explicitly, like `n != 0`' : undefined);
      }
      return 'bool';
    }
    const [tl, tr] = this.numericOperands(n, COMPARISON.has(op) ? undefined : expected);
    if (tl === 'error' || tr === 'error') return COMPARISON.has(op) ? 'bool' : 'error';
    if (COMPARISON.has(op)) {
      if (tl !== tr) return this.mismatch(n, tl, tr) && 'bool';
      if (tl === 'str') return this.error('E0214', 'strings cannot be compared', n.loc);
      if (tl === 'bool' && op !== '==' && op !== '!=') return this.error('E0214', `\`${op}\` cannot compare bools`, n.loc);
      return 'bool';
    }
    if (BITWISE.has(op)) {
      if (tl !== 'i32' || tr !== 'i32') {
        return this.error('E0214', `\`${op}\` needs i32 operands, found \`${typeName(tl)}\` and \`${typeName(tr)}\``, n.opLoc, tl === 'f64' || tr === 'f64' ? 'convert with `as i32` first' : undefined);
      }
      return 'i32';
    }
    if (ARITH.has(op)) {
      if (!NUMERIC.has(tl) || !NUMERIC.has(tr)) {
        const hint = op === '+' && (tl === 'str' || tr === 'str') ? 'strings cannot be concatenated; draw or print the parts separately' : undefined;
        return this.error('E0214', `\`${op}\` needs numbers, found \`${typeName(tl)}\` and \`${typeName(tr)}\``, n.opLoc, hint);
      }
      if (tl !== tr) return this.mismatch(n, tl, tr);
      return tl;
    }
    return this.error('E0100', `unknown operator \`${op}\``, n.opLoc);
  }

  mismatch(n, tl, tr) {
    const fix = tl === 'i32' ? n.left : n.right;
    const hint = NUMERIC.has(tl) && NUMERIC.has(tr) ? `convert explicitly: \`${describeExpr(fix)} as f64\` (or the other side \`as i32\`)` : undefined;
    return this.error('E0201', `mismatched types: \`${typeName(tl)}\` ${n.op} \`${typeName(tr)}\``, n.opLoc, hint);
  }

  index(n) {
    const name = n.array.name;
    const sym = this.lookup(name);
    if (!sym) {
      this.unknownName(n.array);
      this.expr(n.index, 'i32');
      return 'error';
    }
    n.array.ref = sym;
    const it = this.expr(n.index, 'i32');
    if (it !== 'i32' && it !== 'error') this.error('E0201', `an index must be \`i32\`, found \`${typeName(it)}\``, n.index.loc, it === 'f64' ? `write \`${name}[${describeExpr(n.index)} as i32]\`` : undefined);
    if (sym.kind !== 'array') return this.error('E0210', `\`${name}\` is not an array`, n.array.loc);
    this.useImport('rt', 'oob', ['i32', 'i32', 'i32', 'i32'], 'void');
    return sym.array.elem;
  }

  call(n, expected) {
    const callee = n.callee;
    if (callee.kind === 'Member') {
      if (!NAMESPACES[callee.ns]) {
        n.args.forEach((a) => this.expr(a));
        return this.namespaceError(callee);
      }
      const spec = NAMESPACES[callee.ns][callee.name];
      if (!spec) {
        n.args.forEach((a) => this.expr(a));
        if (NAMESPACE_CONSTANTS[callee.ns]?.[callee.name]) return this.error('E0203', `\`${callee.ns}.${callee.name}\` is a constant, not a function`, n.loc, `remove the parentheses: \`${callee.ns}.${callee.name}\``);
        return this.unknownMember(callee);
      }
      n.builtin = spec;
      return this.builtinCall(n, `${callee.ns}.${callee.name}`, spec);
    }

    const name = callee.name;
    const sym = this.lookup(name);
    if (!sym && GLOBAL_BUILTINS[name]) {
      n.builtin = GLOBAL_BUILTINS[name];
      n.builtinName = name;
      return this.builtinCall(n, name, GLOBAL_BUILTINS[name]);
    }
    if (!sym) {
      n.args.forEach((a) => this.expr(a));
      return this.unknownName(callee);
    }
    if (sym.kind !== 'fn') {
      n.args.forEach((a) => this.expr(a));
      return this.error('E0203', `\`${name}\` is ${sym.kind === 'array' ? 'an array' : 'a variable'}, not a function`, callee.loc, sym.kind === 'array' ? `index it with \`${name}[i]\`` : undefined);
    }
    const fn = sym.fn;
    n.fn = fn;
    const sig = `fn ${fn.name}(${fn.params.map((x) => `${x.name}: ${typeName(x.type)}`).join(', ')})${fn.ret ? ' -> ' + fn.ret : ''}`;
    if (n.args.length !== fn.params.length) {
      n.args.forEach((a) => this.expr(a));
      this.error('E0202', `\`${fn.name}\` takes ${fn.params.length} argument${fn.params.length === 1 ? '' : 's'} but ${n.args.length} ${n.args.length === 1 ? 'was' : 'were'} given`, n.loc, `signature: \`${sig}\``);
      return fn.ret ?? 'void';
    }
    n.args.forEach((a, i) => {
      const want = fn.params[i].type;
      const t = this.expr(a, want);
      if (t !== 'error' && want !== 'error' && t !== want) {
        this.error('E0201', `argument \`${fn.params[i].name}\` of \`${fn.name}\` is \`${want}\`, found \`${typeName(t)}\``, a.loc, conversionHint(t, want, a) ?? `signature: \`${sig}\``);
      }
    });
    return fn.ret ?? 'void';
  }

  builtinCall(n, qualified, spec) {
    const sig = signature(qualified, spec);
    if (n.args.length !== spec.params.length) {
      n.args.forEach((a) => (a.kind === 'Ident' && this.lookup(a.name)?.kind === 'array' ? null : this.expr(a)));
      this.error('E0202', `\`${qualified}\` takes ${spec.params.length} argument${spec.params.length === 1 ? '' : 's'} but ${n.args.length} ${n.args.length === 1 ? 'was' : 'were'} given`, n.loc, `signature: \`${sig}\``);
      return spec.ret === 'T' ? 'error' : spec.ret;
    }

    // Generic T: one numeric type shared by all T parameters.
    let T = null;
    const tIndexes = spec.params.flatMap((x, i) => (x.type === 'T' ? [i] : []));
    if (tIndexes.length) {
      const types = tIndexes.map((i) => this.expr(n.args[i]));
      if (types.includes('f64')) {
        tIndexes.forEach((i, k) => { if (types[k] === 'i32' && isIntLiteral(n.args[i])) types[k] = this.expr(n.args[i], 'f64'); });
      }
      const allowed = qualified === 'assert_eq' ? ['i32', 'f64', 'bool'] : ['i32', 'f64'];
      if (types.includes('error')) {
        T = 'error';
      } else if (!types.every((t) => t === types[0]) || !allowed.includes(types[0])) {
        const shown = types.map((t) => `\`${typeName(t)}\``).join(', ');
        T = this.error('E0201', `\`${qualified}\` needs arguments of the same type (${allowed.join(' or ')}), found ${shown}`, n.loc,
          types.includes('i32') && types.includes('f64') ? 'convert the i32 ones with `as f64`' : `signature: \`${sig}\``);
      } else {
        T = types[0];
      }
      n.T = T;
    }

    n.args.forEach((a, i) => {
      const want = spec.params[i].type;
      const pname = spec.params[i].name;
      if (want === 'T') return;
      if (want === 'array') {
        const sym = a.kind === 'Ident' ? this.lookup(a.name) : null;
        if (sym?.kind !== 'array') {
          if (a.kind !== 'Ident') this.expr(a);
          this.error('E0210', `\`${qualified}\` needs an array name`, a.loc);
        } else {
          a.ref = sym;
        }
        return;
      }
      if (want === 'num') {
        let t = this.expr(a);
        if (t === 'i32' && isIntLiteral(a)) t = this.expr(a, 'f64');
        if (t === 'i32') a.toF64 = true;
        else if (t !== 'f64' && t !== 'error') this.error('E0201', `argument \`${pname}\` of \`${qualified}\` must be a number, found \`${typeName(t)}\``, a.loc, `signature: \`${sig}\``);
        return;
      }
      if (want === 'any') {
        const t = this.expr(a);
        if (t !== 'error' && !['str', 'i32', 'f64', 'bool'].includes(t)) this.error('E0201', `\`${qualified}\` cannot show a \`${typeName(t)}\``, a.loc);
        n.anyType = t;
        return;
      }
      const t = this.expr(a, want);
      if (t !== 'error' && t !== want) {
        this.error('E0201', `argument \`${pname}\` of \`${qualified}\` must be \`${want}\`, found \`${typeName(t)}\``, a.loc, conversionHint(t, want, a) ?? `signature: \`${sig}\``);
      }
    });

    const ret = spec.ret === 'T' ? T ?? 'error' : spec.ret;
    const line = n.loc.line;
    n.line = line;
    if (spec.host) {
      n.importKey = this.useImport(spec.host[0], spec.host[1], spec.params.map((x) => (x.type === 'num' ? 'f64' : x.type)), spec.ret);
    } else if (spec.hostAny && n.anyType && n.anyType !== 'error') {
      const params = spec.params.map((x) => (x.type === 'any' ? n.anyType : x.type === 'num' ? 'f64' : x.type));
      n.importKey = this.useImport(spec.hostAny[0], `${spec.hostAny[1]}_${n.anyType}`, params, spec.ret);
    } else if (n.builtinName === 'assert') {
      n.importKey = this.useImport('rt', 'assert_fail', ['i32'], 'void');
    } else if (n.builtinName === 'assert_eq' && T && T !== 'error') {
      n.importKey = this.useImport('rt', `assert_eq_${T}`, [T, T, 'i32'], 'void');
    } else if (n.builtinName === 'panic') {
      n.importKey = this.useImport('rt', 'panic', ['str', 'i32'], 'void');
    }
    return ret;
  }

  // Compile-time value of an already type-checked expression, or undefined.
  constValue(n) {
    switch (n.kind) {
      case 'Int': return n.value;
      case 'Float': return n.value;
      case 'Bool': return n.value;
      case 'Str': return n.value;
      case 'Ident': return n.ref?.kind === 'const' ? n.ref.value : undefined;
      case 'Member': return n.constant?.value;
      case 'Unary': {
        const v = this.constValue(n.operand);
        if (v === undefined) return undefined;
        if (n.op === '!') return !v;
        return n.type === 'i32' ? -v | 0 : -v;
      }
      case 'Cast': {
        const v = this.constValue(n.expr);
        if (v === undefined) return undefined;
        if (n.type === 'f64') return Number(v);
        if (n.type === 'i32') {
          if (typeof v === 'boolean') return v ? 1 : 0;
          if (Number.isNaN(v)) return 0;
          return Math.max(-2147483648, Math.min(2147483647, Math.trunc(v)));
        }
        return v;
      }
      case 'Binary': {
        const a = this.constValue(n.left);
        const b = this.constValue(n.right);
        if (a === undefined || b === undefined) return undefined;
        const int = n.left.type === 'i32';
        switch (n.op) {
          case '+': return int ? (a + b) | 0 : a + b;
          case '-': return int ? (a - b) | 0 : a - b;
          case '*': return int ? Math.imul(a, b) : a * b;
          case '/': if (int) return b === 0 ? undefined : Math.trunc(a / b) | 0; return a / b;
          case '%': if (int) return b === 0 ? undefined : (a % b) | 0; return a % b;
          case '&': return a & b;
          case '|': return a | b;
          case '^': return a ^ b;
          case '<<': return a << b;
          case '>>': return a >> b;
          case '==': return a === b;
          case '!=': return a !== b;
          case '<': return a < b;
          case '<=': return a <= b;
          case '>': return a > b;
          case '>=': return a >= b;
          case '&&': return a && b;
          case '||': return a || b;
        }
        return undefined;
      }
    }
    return undefined;
  }
}

function describeExpr(n) {
  if (n.kind === 'Ident') return n.name;
  if (n.kind === 'Int' || n.kind === 'Float') return String(n.value);
  if (n.kind === 'Index') return `${n.array.name}[...]`;
  if (n.kind === 'Call') return 'call(...)';
  return '(...)';
}

function conversionHint(from, to, node) {
  const text = node ? describeExpr(node) : 'value';
  const wrapped = node && node.kind !== 'Ident' && node.kind !== 'Int' && node.kind !== 'Float' && node.kind !== 'Index' && node.kind !== 'Call' ? `(${text})` : text;
  if (from === 'i32' && to === 'f64') return `convert with \`${wrapped} as f64\``;
  if (from === 'f64' && to === 'i32') return `convert with \`${wrapped} as i32\` (truncates toward zero)`;
  if (from === 'bool' && to === 'i32') return `convert with \`${wrapped} as i32\``;
  if (from === 'i32' && to === 'bool') return `compare instead: \`${wrapped} != 0\``;
  return undefined;
}

function alwaysReturns(s) {
  switch (s.kind) {
    case 'Return': return true;
    case 'Block': return s.stmts.some(alwaysReturns);
    case 'If': return !!s.else && alwaysReturns(s.then) && alwaysReturns(s.else);
    case 'While': return s.cond.kind === 'Bool' && s.cond.value && !containsBreak(s.body);
    case 'ExprStmt': return s.expr.kind === 'Call' && s.expr.callee.kind === 'Ident' && s.expr.callee.name === 'panic';
  }
  return false;
}

function containsBreak(s) {
  switch (s.kind) {
    case 'Break': return true;
    case 'Block': return s.stmts.some(containsBreak);
    case 'If': return containsBreak(s.then) || (!!s.else && containsBreak(s.else));
  }
  return false; // breaks inside nested loops belong to those loops
}
