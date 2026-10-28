import { ClairError, diag } from './diagnostics.js';

export const KEYWORDS = new Set([
  'fn', 'export', 'let', 'var', 'if', 'else', 'while', 'for', 'in',
  'break', 'continue', 'return', 'true', 'false', 'as', 'test',
]);

// Longest first, so `<<=` style prefixes resolve correctly.
const OPERATORS = [
  '===', '!==',
  '->', '..', '==', '!=', '<=', '>=', '&&', '||', '<<', '>>',
  '+=', '-=', '*=', '/=', '%=', '++', '--', '=>', '::',
  '+', '-', '*', '/', '%', '=', '<', '>', '!', '&', '|', '^',
  '(', ')', '{', '}', '[', ']', ',', ';', ':', '.', '?',
];

const isDigit = (c) => c >= '0' && c <= '9';
const isIdentStart = (c) => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_';
const isIdentChar = (c) => isIdentStart(c) || isDigit(c);
const isHex = (c) => isDigit(c) || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F');

export function lex(src) {
  const tokens = [];
  let i = 0;
  let line = 1;
  let col = 1;

  const advance = (n = 1) => {
    for (let k = 0; k < n; k++) {
      if (src[i] === '\n') {
        line++;
        col = 1;
      } else {
        col++;
      }
      i++;
    }
  };

  while (i < src.length) {
    const c = src[i];
    if (c === ' ' || c === '\t' || c === '\r' || c === '\n') {
      advance();
      continue;
    }
    if (c === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') advance();
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      const start = { line, col };
      advance(2);
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) advance();
      if (i >= src.length) {
        throw new ClairError(diag('E0100', 'unterminated block comment', start, 'close it with `*/`'));
      }
      advance(2);
      continue;
    }

    const start = { line, col };
    const startIndex = i;
    const finish = (kind, value) => {
      const text = src.slice(startIndex, i);
      tokens.push({ kind, value, text, line: start.line, col: start.col, endLine: line, endCol: col });
    };

    if (isIdentStart(c)) {
      while (i < src.length && isIdentChar(src[i])) advance();
      const text = src.slice(startIndex, i);
      finish(KEYWORDS.has(text) ? 'kw' : 'ident', text);
      continue;
    }

    if (isDigit(c) || (c === '.' && isDigit(src[i + 1] ?? '') && src[i - 1] !== '.')) {
      if (c === '.') {
        throw new ClairError(diag('E0003', 'a float literal needs a digit before the dot', start, 'write `0.5`, not `.5`'));
      }
      if (c === '0' && (src[i + 1] === 'x' || src[i + 1] === 'X')) {
        advance(2);
        while (i < src.length && (isHex(src[i]) || src[i] === '_')) advance();
        const digits = src.slice(startIndex + 2, i).replaceAll('_', '');
        const value = parseInt(digits, 16);
        if (!digits || value > 0xffffffff) {
          throw new ClairError(diag('E0003', 'invalid hexadecimal literal', { ...start, endLine: line, endCol: col }, 'hex literals hold at most 8 digits, like `0xff8800`'));
        }
        finish('int', value | 0);
        continue;
      }
      while (i < src.length && (isDigit(src[i]) || src[i] === '_')) advance();
      let isFloat = false;
      // `0..10` is a range, not a float: only take the dot when a digit follows.
      if (src[i] === '.' && isDigit(src[i + 1] ?? '')) {
        isFloat = true;
        advance();
        while (i < src.length && (isDigit(src[i]) || src[i] === '_')) advance();
      }
      if ((src[i] === 'e' || src[i] === 'E') && (isDigit(src[i + 1] ?? '') || ((src[i + 1] === '-' || src[i + 1] === '+') && isDigit(src[i + 2] ?? '')))) {
        isFloat = true;
        advance(2);
        while (i < src.length && isDigit(src[i])) advance();
      }
      if (src[i] === '.' && !isFloat && src[i + 1] !== '.') {
        throw new ClairError(diag('E0003', 'a float literal needs a digit after the dot', { ...start, endLine: line, endCol: col + 1 }, `write \`${src.slice(startIndex, i)}.0\``));
      }
      if (isIdentStart(src[i] ?? '')) {
        const suffixStart = i;
        while (i < src.length && isIdentChar(src[i])) advance();
        const suffix = src.slice(suffixStart, i);
        throw new ClairError(diag('E0003', `number literals have no suffix (found \`${suffix}\`)`, { ...start, endLine: line, endCol: col },
          suffix === 'f' || suffix === 'f64' || suffix === 'f32' ? `write a float with a dot: \`${src.slice(startIndex, suffixStart)}.0\`` : 'remove the suffix'));
      }
      const text = src.slice(startIndex, i).replaceAll('_', '');
      if (isFloat) {
        finish('float', Number(text));
      } else {
        const value = Number(text);
        if (value > 2147483648) {
          throw new ClairError(diag('E0003', `integer literal ${text} does not fit in i32`, { ...start, endLine: line, endCol: col }, 'i32 holds -2147483648..2147483647; use an f64 literal like `3000000000.0` if you need a larger number'));
        }
        finish('int', value);
      }
      continue;
    }

    if (c === '"') {
      advance();
      let value = '';
      for (;;) {
        if (i >= src.length || src[i] === '\n') {
          throw new ClairError(diag('E0002', 'unterminated string literal', start, 'close the string with `"` on the same line'));
        }
        const ch = src[i];
        if (ch === '"') {
          advance();
          break;
        }
        if (ch === '\\') {
          const esc = src[i + 1];
          const map = { n: '\n', t: '\t', '"': '"', '\\': '\\', '0': '\0' };
          if (!(esc in map)) {
            throw new ClairError(diag('E0002', `unknown escape \`\\${esc ?? ''}\` in string`, { line, col }, 'supported escapes: \\n \\t \\" \\\\ \\0'));
          }
          value += map[esc];
          advance(2);
          continue;
        }
        value += ch;
        advance();
      }
      finish('str', value);
      continue;
    }

    if (c === "'" || c === '`') {
      throw new ClairError(diag('E0002', `strings use double quotes, not ${c}`, start, 'use double quotes: "text"'));
    }

    const op = OPERATORS.find((o) => src.startsWith(o, i));
    if (op) {
      advance(op.length);
      finish('op', op);
      continue;
    }

    throw new ClairError(diag('E0001', `unexpected character \`${c}\``, start,
      c === '#' ? 'comments start with `//`' : c === '@' || c === '$' ? 'names contain only letters, digits and `_`' : undefined));
  }

  tokens.push({ kind: 'eof', value: '', text: '', line, col, endLine: line, endCol: col });
  return tokens;
}
