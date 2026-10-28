import { ClairError, diag } from './diagnostics.js';
import { lex } from './lexer.js';

// Binary operator precedence, low to high. `as`, unary and postfix bind tighter.
const PRECEDENCE = {
  '||': 1,
  '&&': 2,
  '==': 3, '!=': 3, '<': 3, '<=': 3, '>': 3, '>=': 3,
  '|': 4,
  '^': 5,
  '&': 6,
  '<<': 7, '>>': 7,
  '+': 8, '-': 8,
  '*': 9, '/': 9, '%': 9,
};
const COMPARISON = new Set(['==', '!=', '<', '<=', '>', '>=']);
const BITWISE = new Set(['|', '^', '&', '<<', '>>']);
const ASSIGN_OPS = new Set(['=', '+=', '-=', '*=', '/=', '%=']);

const FOREIGN_KEYWORDS = {
  function: 'fn', def: 'fn', func: 'fn', fun: 'fn', const: 'let', mut: 'var',
  elif: 'else if', elsif: 'else if', loop: 'while true', do: 'while', switch: 'if / else if', match: 'if / else if',
  struct: null, class: null, import: null, null: null, nil: null, None: null,
};

const span = (a, b) => ({ line: a.line, col: a.col, endLine: b.endLine, endCol: b.endCol });

export function parse(src) {
  return new Parser(lex(src)).program();
}

class Parser {
  constructor(tokens) {
    this.tokens = tokens;
    this.pos = 0;
  }

  get tok() { return this.tokens[this.pos]; }
  get prev() { return this.tokens[this.pos - 1] ?? this.tokens[0]; }
  peek(n = 1) { return this.tokens[Math.min(this.pos + n, this.tokens.length - 1)]; }

  is(value, kind) {
    const t = this.tok;
    return t.value === value && (kind ? t.kind === kind : t.kind === 'op' || t.kind === 'kw');
  }

  next() {
    const t = this.tok;
    if (t.kind !== 'eof') this.pos++;
    return t;
  }

  accept(value) {
    if (this.is(value)) return this.next();
    return null;
  }

  fail(code, message, at = this.tok, hint) {
    throw new ClairError(diag(code, message, at, hint));
  }

  describe(t) {
    if (t.kind === 'eof') return 'end of file';
    if (t.kind === 'str') return 'a string';
    return `\`${t.text}\``;
  }

  expect(value, context) {
    if (this.is(value)) return this.next();
    const t = this.tok;
    if (value === ';') {
      // Point at the end of the previous token, which is where the `;` belongs.
      const p = this.prev;
      const at = { line: p.endLine, col: p.endCol, endLine: p.endLine, endCol: p.endCol + 1 };
      if (t.value === '++' || t.value === '--') {
        this.fail('E0103', `\`${t.value}\` does not exist in Clair`, t, `write \`${p.text} ${t.value[0]}= 1;\``);
      }
      this.fail('E0101', `expected \`;\` ${context ?? 'after statement'}, found ${this.describe(t)}`, at, 'add `;` here');
    }
    if (value === '{' && context) {
      this.fail('E0102', `expected \`{\` to start the body of ${context}, found ${this.describe(t)}`, t, `braces are always required: \`${context} ... { ... }\``);
    }
    this.fail('E0100', `expected \`${value}\`${context ? ' ' + context : ''}, found ${this.describe(t)}`, t);
  }

  ident(context) {
    const t = this.tok;
    if (t.kind === 'ident') return this.next();
    if (t.kind === 'kw') this.fail('E0100', `\`${t.text}\` is a keyword and cannot be used as a name`, t, `pick another name, like \`${t.text}_\``);
    this.fail('E0100', `expected a name ${context ?? ''}, found ${this.describe(t)}`.replace('  ', ' '), t);
  }

  checkForeign() {
    const t = this.tok;
    if (t.kind !== 'ident' || !(t.text in FOREIGN_KEYWORDS)) return;
    const next = this.peek();
    // Only complain when it is used like a keyword (`function foo`, `const x`), not as a variable name.
    const keywordLike = next.kind === 'ident' || (t.text === 'loop' && next.value === '{') || (t.text === 'do' && next.value === '{');
    if (!keywordLike && t.text !== 'null' && t.text !== 'nil' && t.text !== 'None') return;
    const replacement = FOREIGN_KEYWORDS[t.text];
    if (replacement) this.fail('E0103', `\`${t.text}\` is not a Clair keyword`, t, `use \`${replacement}\``);
    if (t.text === 'import') this.fail('E0103', 'Clair has no imports', t, 'built-ins are always available: io, math, draw, color, input, time');
    if (t.text === 'struct' || t.text === 'class') this.fail('E0103', `\`${t.text}\` is not supported yet`, t, 'use global arrays, one per field: `var px: [f64; 100]; var py: [f64; 100];`');
    this.fail('E0103', `\`${t.text}\` does not exist in Clair`, t, 'every value has a type; use 0, false or an explicit flag');
  }

  // ---------- items ----------

  program() {
    const items = [];
    while (this.tok.kind !== 'eof') items.push(this.item());
    return { kind: 'Program', items };
  }

  item() {
    this.checkForeign();
    const t = this.tok;
    if (this.is('export')) {
      this.next();
      if (!this.is('fn')) this.fail('E0100', `only functions can be exported, found ${this.describe(this.tok)}`, this.tok, 'write `export fn name() { ... }`');
      return this.fnDecl(true, t);
    }
    if (this.is('fn')) return this.fnDecl(false, t);
    if (this.is('let') || this.is('var')) return this.globalDecl();
    if (this.is('test')) return this.testDecl();
    if (t.kind === 'ident' && this.peek().value === '(') {
      this.fail('E0100', 'statements are only allowed inside functions', t, 'put this call inside `export fn main() { ... }`');
    }
    if (this.is('if') || this.is('while') || this.is('for') || this.is('return')) {
      this.fail('E0100', `\`${t.text}\` is only allowed inside a function`, t, 'put it inside `export fn main() { ... }`');
    }
    this.fail('E0100', `expected \`fn\`, \`let\`, \`var\` or \`test\` at top level, found ${this.describe(t)}`, t);
  }

  fnDecl(exported, startTok) {
    this.expect('fn');
    const nameTok = this.ident('after `fn`');
    this.expect('(', 'after the function name');
    const params = [];
    while (!this.is(')')) {
      const p = this.ident('for a parameter');
      if (!this.is(':')) {
        this.fail('E0100', `parameter \`${p.text}\` needs a type`, this.tok, `write \`${p.text}: i32\` (or f64, bool, str)`);
      }
      this.next();
      params.push({ name: p.text, type: this.type(), loc: span(p, this.prev) });
      if (!this.accept(',')) break;
    }
    this.expect(')', 'to close the parameter list');
    let ret = null;
    if (this.accept('->')) ret = this.type();
    else if (this.is(':')) this.fail('E0100', 'the return type is written with `->`', this.tok, 'write `fn name() -> i32 { ... }`');
    const body = this.block('`fn`');
    return { kind: 'Fn', name: nameTok.text, exported, params, ret, body, loc: span(startTok, nameTok), endLoc: span(this.prev, this.prev) };
  }

  globalDecl() {
    const start = this.next();
    const nameTok = this.ident(`after \`${start.text}\``);
    let type = null;
    if (this.accept(':')) type = this.type();
    let init = null;
    if (this.accept('=')) init = this.is('[') ? this.arrayLiteral() : this.expr();
    this.expect(';', 'after the declaration');
    return { kind: 'Global', mutable: start.value === 'var', name: nameTok.text, type, init, loc: span(start, this.prev), nameLoc: span(nameTok, nameTok) };
  }

  testDecl() {
    const start = this.next();
    if (this.tok.kind !== 'str') this.fail('E0100', 'a test needs a name in double quotes', this.tok, 'write `test "adds numbers" { ... }`');
    const nameTok = this.next();
    const body = this.block('`test`');
    return { kind: 'Test', name: nameTok.value, body, loc: span(start, nameTok) };
  }

  arrayLiteral() {
    const start = this.expect('[');
    const elems = [];
    while (!this.is(']')) {
      elems.push(this.expr());
      if (!this.accept(',')) break;
    }
    if (this.is(';')) this.fail('E0103', '`[value; count]` repeat syntax is not supported', this.tok, 'arrays start zeroed: just write `var a: [i32; 100];` and fill it in main()');
    this.expect(']', 'to close the array literal');
    return { kind: 'ArrayLit', elems, loc: span(start, this.prev) };
  }

  type() {
    const t = this.tok;
    if (this.accept('[')) {
      const elem = this.type();
      if (!this.accept(';')) this.fail('E0100', `expected \`;\` between the element type and the size, found ${this.describe(this.tok)}`, this.tok, 'write `[i32; 100]`');
      const size = this.expr();
      this.expect(']', 'to close the array type');
      return { kind: 'ArrayType', elem, size, loc: span(t, this.prev) };
    }
    const nameTok = this.ident('for a type');
    return { kind: 'NamedType', name: nameTok.text, loc: span(nameTok, nameTok) };
  }

  // ---------- statements ----------

  block(owner) {
    const open = this.tok;
    this.expect('{', owner);
    const stmts = [];
    while (!this.is('}')) {
      if (this.tok.kind === 'eof') this.fail('E0100', 'missing `}`: the file ends inside a block', open, 'this `{` is never closed');
      stmts.push(this.stmt());
    }
    const close = this.next();
    return { kind: 'Block', stmts, loc: span(open, close) };
  }

  stmt() {
    this.checkForeign();
    const t = this.tok;
    if (this.is('let') || this.is('var')) return this.letStmt();
    if (this.is('if')) return this.ifStmt();
    if (this.is('while')) {
      this.next();
      const cond = this.expr();
      return { kind: 'While', cond, body: this.block('`while`'), loc: span(t, cond.loc) };
    }
    if (this.is('for')) return this.forStmt();
    if (this.is('break') || this.is('continue')) {
      this.next();
      this.expect(';', `after \`${t.text}\``);
      return { kind: t.value === 'break' ? 'Break' : 'Continue', loc: span(t, t) };
    }
    if (this.is('return')) {
      this.next();
      const value = this.is(';') || this.is('}') ? null : this.expr();
      this.expect(';', 'after `return`');
      return { kind: 'Return', value, loc: span(t, this.prev) };
    }
    if (this.is('{')) return this.block();
    if (this.is('fn') || this.is('export')) this.fail('E0100', 'functions cannot be nested', t, 'declare the function at top level');
    if (this.is('test')) this.fail('E0100', '`test` blocks must be at top level', t);
    if (this.is('else')) this.fail('E0100', '`else` without a matching `if`', t, 'put `else` right after the closing `}` of the `if` block');

    if ((t.value === '++' || t.value === '--') && t.kind === 'op') {
      const target = this.peek();
      this.fail('E0103', `\`${t.value}\` does not exist in Clair`, t, `write \`${target.text} ${t.value[0]}= 1;\``);
    }

    const expr = this.expr();
    if (this.tok.kind === 'op' && ASSIGN_OPS.has(this.tok.value)) {
      const opTok = this.next();
      if (expr.kind !== 'Ident' && expr.kind !== 'Index') {
        this.fail('E0100', 'only variables and array elements can be assigned', expr.loc);
      }
      const value = this.expr();
      this.expect(';', 'after the assignment');
      return { kind: 'Assign', op: opTok.value, target: expr, value, loc: span(expr.loc, value.loc) };
    }
    if (this.is('++') || this.is('--')) {
      this.fail('E0103', `\`${this.tok.value}\` does not exist in Clair`, this.tok, `write \`${expr.kind === 'Ident' ? expr.name : 'x'} ${this.tok.value[0]}= 1;\``);
    }
    this.expect(';');
    return { kind: 'ExprStmt', expr, loc: expr.loc };
  }

  letStmt() {
    const start = this.next();
    if (this.tok.kind === 'ident' && this.tok.text === 'mut') this.fail('E0103', '`let mut` is written `var` in Clair', this.tok, 'write `var x = ...;`');
    const nameTok = this.ident(`after \`${start.text}\``);
    let type = null;
    if (this.accept(':')) type = this.type();
    if (type?.kind === 'ArrayType') {
      this.fail('E0210', 'arrays can only be declared at top level', type.loc, `move \`var ${nameTok.text}: [...];\` outside the function; functions use it by name`);
    }
    if (!this.is('=')) {
      this.fail('E0100', `local \`${nameTok.text}\` must be initialized`, this.tok, `write \`${start.text} ${nameTok.text} = 0;\``);
    }
    this.next();
    if (this.is('[')) this.fail('E0210', 'arrays can only be declared at top level', this.tok, 'move the declaration outside the function');
    const init = this.expr();
    this.expect(';', 'after the declaration');
    return { kind: 'Let', mutable: start.value === 'var', name: nameTok.text, type, init, loc: span(start, this.prev), nameLoc: span(nameTok, nameTok) };
  }

  ifStmt() {
    const start = this.next();
    const cond = this.expr();
    const then = this.block('`if`');
    let otherwise = null;
    if (this.accept('else')) {
      if (this.is('if')) otherwise = this.ifStmt();
      else otherwise = this.block('`else`');
    }
    return { kind: 'If', cond, then, else: otherwise, loc: span(start, cond.loc) };
  }

  forStmt() {
    const start = this.next();
    if (this.is('(')) {
      this.fail('E0103', 'C-style `for (...;...;...)` loops do not exist in Clair', this.tok, 'write `for i in 0..n { ... }` (n excluded), or use `while`');
    }
    const varTok = this.ident('after `for`');
    if (!this.is('in')) this.fail('E0100', `expected \`in\` after the loop variable, found ${this.describe(this.tok)}`, this.tok, `write \`for ${varTok.text} in 0..n { ... }\``);
    this.next();
    const from = this.expr();
    if (!this.is('..')) {
      if (from.kind === 'Call' && from.callee.kind === 'Ident' && from.callee.name === 'range') {
        this.fail('E0103', '`range()` does not exist in Clair', from.loc, 'write `for i in 0..n { ... }`');
      }
      this.fail('E0100', `expected \`..\` in the range, found ${this.describe(this.tok)}`, this.tok, `write \`for ${varTok.text} in 0..n { ... }\` (arrays: \`0..len(a)\`)`);
    }
    this.next();
    if (this.is('=')) this.fail('E0103', 'inclusive ranges `..=` are not supported', this.tok, 'ranges exclude the end: write `0..(n + 1)`');
    const to = this.expr();
    const body = this.block('`for`');
    return { kind: 'For', var: varTok.text, varLoc: span(varTok, varTok), from, to, body, loc: span(start, to.loc) };
  }

  // ---------- expressions ----------

  expr(minPrec = 1) {
    let left = this.unaryWithCast();
    for (;;) {
      const t = this.tok;
      if (t.kind === 'op' && (t.value === '===' || t.value === '!==')) {
        this.fail('E0103', `\`${t.value}\` does not exist in Clair`, t, `use \`${t.value.slice(0, 2)}\``);
      }
      if (t.kind === 'op' && t.value === '?') {
        this.fail('E0103', 'the ternary operator `a ? b : c` does not exist in Clair', t, 'use an if/else statement: `var r = c; if a { r = b; }`');
      }
      const prec = t.kind === 'op' ? PRECEDENCE[t.value] : undefined;
      if (prec === undefined || prec < minPrec) return left;
      this.next();
      const right = this.expr(prec + 1);
      const node = { kind: 'Binary', op: t.value, left, right, loc: span(left.loc, right.loc), opLoc: span(t, t) };
      this.checkAmbiguity(node);
      left = node;
    }
  }

  checkAmbiguity(node) {
    const { op, left, right } = node;
    for (const side of [left, right]) {
      if (side.kind !== 'Binary' || side.paren) continue;
      if (COMPARISON.has(op) && COMPARISON.has(side.op)) {
        this.fail('E0105', `comparisons cannot be chained (\`${side.op}\` then \`${op}\`)`, node.loc, 'write `a < b && b < c`');
      }
      if ((op === '||' && side.op === '&&') || (op === '&&' && side.op === '||')) {
        this.fail('E0104', '`&&` and `||` mixed without parentheses', node.loc, 'add parentheses to say which one applies first, like `a || (b && c)`');
      }
      if (BITWISE.has(op) && side.op !== op && (BITWISE.has(side.op) || PRECEDENCE[side.op] >= 8)) {
        this.fail('E0104', `\`${op}\` mixed with \`${side.op}\` without parentheses`, node.loc, `add parentheses around the \`${side.op}\` part, like \`(a ${side.op} b) ${op} c\``);
      }
    }
  }

  unaryWithCast() {
    let e = this.unary();
    while (this.is('as')) {
      this.next();
      const type = this.type();
      e = { kind: 'Cast', expr: e, type, loc: span(e.loc, type.loc) };
    }
    return e;
  }

  unary() {
    const t = this.tok;
    if (t.kind === 'op' && (t.value === '-' || t.value === '!')) {
      this.next();
      const operand = this.unary();
      return { kind: 'Unary', op: t.value, operand, loc: span(t, operand.loc) };
    }
    if (t.kind === 'op' && (t.value === '++' || t.value === '--')) {
      this.fail('E0103', `\`${t.value}\` does not exist in Clair`, t, `write \`x ${t.value[0]}= 1;\` as its own statement`);
    }
    return this.postfix();
  }

  postfix() {
    let e = this.primary();
    for (;;) {
      if (this.is('(')) {
        const open = this.next();
        const args = [];
        while (!this.is(')')) {
          args.push(this.expr());
          if (!this.accept(',')) break;
        }
        if (!this.is(')')) this.expect(')', 'or `,` in the argument list');
        const close = this.next();
        if (e.kind !== 'Ident' && e.kind !== 'Member') this.fail('E0203', 'this expression cannot be called', open);
        e = { kind: 'Call', callee: e, args, loc: span(e.loc, close) };
      } else if (this.is('[')) {
        this.next();
        const index = this.expr();
        const close = this.expect(']', 'to close the index');
        if (e.kind !== 'Ident') this.fail('E0210', 'only array names can be indexed', e.loc, 'arrays are global: write `cells[i]`');
        e = { kind: 'Index', array: e, index, loc: span(e.loc, close) };
      } else if (this.is('.')) {
        this.next();
        const member = this.ident('after `.`');
        if (e.kind !== 'Ident') this.fail('E0100', 'only namespaces have members, like `math.sqrt` or `draw.rect`', member);
        e = { kind: 'Member', ns: e.name, name: member.text, nsLoc: e.loc, loc: span(e.loc, member) };
      } else if (this.is('::')) {
        this.fail('E0103', '`::` is written `.` in Clair', this.tok, 'write `math.sqrt(x)`');
      } else {
        return e;
      }
    }
  }

  primary() {
    const t = this.tok;
    switch (t.kind) {
      case 'int':
        this.next();
        return { kind: 'Int', value: t.value, loc: span(t, t) };
      case 'float':
        this.next();
        return { kind: 'Float', value: t.value, loc: span(t, t) };
      case 'str':
        this.next();
        return { kind: 'Str', value: t.value, loc: span(t, t) };
      case 'ident':
        this.checkForeign();
        this.next();
        return { kind: 'Ident', name: t.text, loc: span(t, t) };
      case 'kw':
        if (t.value === 'true' || t.value === 'false') {
          this.next();
          return { kind: 'Bool', value: t.value === 'true', loc: span(t, t) };
        }
        if (t.value === 'if') this.fail('E0103', '`if` is a statement, not an expression', t, 'declare the variable first, then assign it in each branch');
        break;
      case 'op':
        if (t.value === '(') {
          this.next();
          const e = this.expr();
          const close = this.expect(')', 'to close the parenthesis');
          e.paren = true;
          e.loc = span(t, close);
          return e;
        }
        if (t.value === '[') this.fail('E0210', 'array literals are only allowed to initialize a top-level array', t, 'declare `let name: [i32; 3] = [1, 2, 3];` at top level');
        if (t.value === '{') this.fail('E0100', 'unexpected `{` in an expression', t);
        break;
    }
    this.fail('E0100', `expected an expression, found ${this.describe(t)}`, t);
  }
}
