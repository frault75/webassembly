// WebAssembly binary encoding: LEB128, value types, opcodes, sections.
// Everything is built as plain arrays of bytes and turned into a Uint8Array at the end.

export const VAL = { i32: 0x7f, f64: 0x7c };
export const BLOCK_VOID = 0x40;

export const OP = {
  unreachable: 0x00, block: 0x02, loop: 0x03, if: 0x04, else: 0x05, end: 0x0b,
  br: 0x0c, br_if: 0x0d, return: 0x0f, call: 0x10, drop: 0x1a, select: 0x1b,
  local_get: 0x20, local_set: 0x21, local_tee: 0x22, global_get: 0x23, global_set: 0x24,
  i32_load: 0x28, f64_load: 0x2b, i32_store: 0x36, f64_store: 0x39,
  i32_const: 0x41, f64_const: 0x44,
  i32_eqz: 0x45, i32_eq: 0x46, i32_ne: 0x47, i32_lt_s: 0x48, i32_gt_s: 0x4a,
  i32_le_s: 0x4c, i32_ge_s: 0x4e, i32_ge_u: 0x4f,
  f64_eq: 0x61, f64_ne: 0x62, f64_lt: 0x63, f64_gt: 0x64, f64_le: 0x65, f64_ge: 0x66,
  i32_add: 0x6a, i32_sub: 0x6b, i32_mul: 0x6c, i32_div_s: 0x6d, i32_rem_s: 0x6f,
  i32_and: 0x71, i32_or: 0x72, i32_xor: 0x73, i32_shl: 0x74, i32_shr_s: 0x75,
  f64_abs: 0x99, f64_neg: 0x9a, f64_ceil: 0x9b, f64_floor: 0x9c, f64_trunc: 0x9d,
  f64_sqrt: 0x9f, f64_add: 0xa0, f64_sub: 0xa1, f64_mul: 0xa2, f64_div: 0xa3,
  f64_min: 0xa4, f64_max: 0xa5,
  f64_convert_i32_s: 0xb7,
  prefix_fc: 0xfc,
};

// 0xFC 0x02: i32.trunc_sat_f64_s (saturating, never traps).
export const I32_TRUNC_SAT_F64_S = [OP.prefix_fc, 0x02];

export function uleb(value) {
  const out = [];
  let v = value >>> 0;
  do {
    let byte = v & 0x7f;
    v >>>= 7;
    if (v !== 0) byte |= 0x80;
    out.push(byte);
  } while (v !== 0);
  return out;
}

export function sleb(value) {
  const out = [];
  let v = value | 0;
  for (;;) {
    const byte = v & 0x7f;
    v >>= 7;
    const signBit = byte & 0x40;
    if ((v === 0 && !signBit) || (v === -1 && signBit)) {
      out.push(byte);
      return out;
    }
    out.push(byte | 0x80);
  }
}

export function f64Bytes(x) {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, x, true);
  return Array.from(new Uint8Array(view.buffer));
}

const utf8 = new TextEncoder();

export function utf8Bytes(s) {
  return Array.from(utf8.encode(s));
}

export function name(s) {
  const bytes = utf8Bytes(s);
  return [...uleb(bytes.length), ...bytes];
}

export function vec(items) {
  const out = uleb(items.length);
  for (const item of items) out.push(...item);
  return out;
}

export function section(id, payload) {
  return [id, ...uleb(payload.length), ...payload];
}

export const SECTION = {
  custom: 0, type: 1, import: 2, function: 3, memory: 5, global: 6, export: 7, code: 10, data: 11,
};
