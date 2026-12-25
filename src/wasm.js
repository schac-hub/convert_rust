// Lecture d'un module WebAssembly : sections, types, fonctions, code.
export class ConvertError extends Error {
  constructor(code, message, offset = null, fn = null) {
    super(message);
    this.code = code; this.offset = offset; this.fn = fn;
  }
}

const PRIM = { 0x7f: 'i32', 0x7e: 'i64', 0x7d: 'f32', 0x7c: 'f64' };
const VAR = { 0x7f: 'I32', 0x7e: 'I64', 0x7c: 'F64' };

class Reader {
  constructor(buf) { this.b = buf; this.i = 0; }
  eof() { return this.i >= this.b.length; }
  u8() {
    if (this.eof()) throw new ConvertError('TRONQUE', `Module tronqué : fin de fichier inattendue à l'offset ${this.i}.`, this.i);
    return this.b[this.i++];
  }
  bytes(n) {
    if (this.i + n > this.b.length) throw new ConvertError('TRONQUE', `Module tronqué : ${n} octets attendus à l'offset ${this.i}.`, this.i);
    const s = this.b.subarray(this.i, this.i + n); this.i += n; return s;
  }
  u32() {
    let r = 0, sh = 0, c;
    do {
      if (sh > 35) throw new ConvertError('LEB128', `Entier non signé trop long à l'offset ${this.i}.`, this.i);
      c = this.u8(); r += (c & 0x7f) * Math.pow(2, sh); sh += 7;
    } while (c & 0x80);
    return r;
  }
  i32() {
    let r = 0, sh = 0, c;
    do {
      if (sh > 35) throw new ConvertError('LEB128', `Entier signé trop long à l'offset ${this.i}.`, this.i);
      c = this.u8(); r += (c & 0x7f) * Math.pow(2, sh); sh += 7;
    } while (c & 0x80);
    if (c & 0x40) r -= Math.pow(2, sh);
    return r;
  }
  i64() { return this.i32(); }
  name() {
    const n = this.u32();
    const s = this.bytes(n);
    return new TextDecoder('utf-8', { fatal: false }).decode(s);
  }
}

export function parse(buf) {
  if (!buf || buf.length < 8)
    throw new ConvertError('TROP_COURT', `Fichier trop court (${buf ? buf.length : 0} octets) : un module WebAssembly fait au minimum 8 octets.`, 0);
  const magic = String.fromCharCode(...buf.subarray(0, 4));
  if (magic !== '\0asm')
    throw new ConvertError('PAS_WASM', 'Ce fichier n\'est pas un module WebAssembly : la signature « \\0asm » est absente. Attendu : un .wasm compilé (wasm32), pas un .zip ni un exécutable natif.', 0);
  const ver = buf[4] | (buf[5] << 8) | (buf[6] << 16) | (buf[7] << 24);
  if (ver !== 1)
    throw new ConvertError('VERSION', `Version WebAssembly ${ver} non prise en charge : seule la version 1 (MVP) est acceptée.`, 4);

  const r = new Reader(buf); r.i = 8;
  const m = { types: [], imports: [], funcs: [], exports: [], codes: [] };

  while (!r.eof()) {
    const sid = r.u8();
    const size = r.u32();
    const end = r.i + size;
    if (end > buf.length)
      throw new ConvertError('SECTION', `Section ${sid} déclarée sur ${size} octets mais le fichier s'arrête avant.`, r.i);

    if (sid === 1) {
      const n = r.u32();
      for (let k = 0; k < n; k++) {
        if (r.u8() !== 0x60)
          throw new ConvertError('TYPE', `Type de fonction invalide (attendu 0x60) à l'offset ${r.i - 1}.`, r.i - 1);
        const np = r.u32(), ps = [];
        for (let j = 0; j < np; j++) ps.push(r.u8());
        const nr = r.u32(), rs = [];
        for (let j = 0; j < nr; j++) rs.push(r.u8());
        m.types.push({ ps, rs });
      }
    } else if (sid === 2) {
      const n = r.u32();
      for (let k = 0; k < n; k++) {
        const mod = r.name(), nm = r.name(), kind = r.u8();
        if (kind === 0) m.imports.push({ mod, nm, kind: 'func', type: r.u32() });
        else if (kind === 1) { r.u8(); const fl = r.u32(); r.u32(); if (fl) r.u32(); }
        else if (kind === 2) { const fl = r.u32(); r.u32(); if (fl) r.u32(); }
        else if (kind === 3) { r.u8(); r.u8(); }
      }
    } else if (sid === 3) {
      const n = r.u32();
      for (let k = 0; k < n; k++) m.funcs.push(r.u32());
    } else if (sid === 7) {
      const n = r.u32();
      for (let k = 0; k < n; k++) {
        const nm = r.name(), kind = r.u8(), idx = r.u32();
        m.exports.push({ name: nm, kind, idx });
      }
    } else if (sid === 10) {
      const n = r.u32();
      for (let k = 0; k < n; k++) {
        const bodySize = r.u32(), bodyEnd = r.i + bodySize;
        const nl = r.u32(), locs = [];
        for (let j = 0; j < nl; j++) { const cnt = r.u32(), t = r.u8(); for (let q = 0; q < cnt; q++) locs.push(t); }
        const code = r.bytes(bodyEnd - r.i);
        m.codes.push({ locs, code });
      }
    }
    r.i = end;
  }
  if (!m.types.length)
    throw new ConvertError('VIDE', 'Module sans section de types : rien à traduire.');
  if (!m.exports.some(e => e.kind === 0))
    throw new ConvertError('SANS_EXPORT', 'Ce module n\'exporte aucune fonction. Compilez avec les fonctions marquées export (en C : attribut de visibilité ; en Rust : #[no_mangle] pub extern "C").');
  return m;
}

const NAMES = {
  0x00: 'unreachable', 0x01: 'nop', 0x02: 'block', 0x03: 'loop', 0x04: 'if', 0x05: 'else',
  0x0b: 'end', 0x0c: 'br', 0x0d: 'br_if', 0x0e: 'br_table', 0x0f: 'return', 0x10: 'call',
  0x11: 'call_indirect', 0x1a: 'drop', 0x1b: 'select', 0x1c: 'select_t',
  0x20: 'local.get', 0x21: 'local.set', 0x22: 'local.tee', 0x23: 'global.get', 0x24: 'global.set',
  0x41: 'i32.const', 0x42: 'i64.const', 0x43: 'f32.const', 0x44: 'f64.const',
  0x45: 'i32.eqz', 0x46: 'i32.eq', 0x47: 'i32.ne', 0x48: 'i32.lt_s', 0x49: 'i32.lt_u',
  0x4a: 'i32.gt_s', 0x4b: 'i32.gt_u', 0x4c: 'i32.le_s', 0x4d: 'i32.le_u', 0x4e: 'i32.ge_s',
  0x4f: 'i32.ge_u', 0x50: 'i64.eqz', 0x51: 'i64.eq', 0x52: 'i64.ne', 0x53: 'i64.lt_s',
  0x54: 'i64.lt_u', 0x55: 'i64.gt_s', 0x56: 'i64.gt_u', 0x57: 'i64.le_s', 0x58: 'i64.le_u',
  0x59: 'i64.ge_s', 0x5a: 'i64.ge_u',
  0x67: 'i32.clz', 0x68: 'i32.ctz', 0x69: 'i32.popcnt', 0x6a: 'i32.add', 0x6b: 'i32.sub',
  0x6c: 'i32.mul', 0x6d: 'i32.div_s', 0x6e: 'i32.div_u', 0x6f: 'i32.rem_s', 0x70: 'i32.rem_u',
  0x71: 'i32.and', 0x72: 'i32.or', 0x73: 'i32.xor', 0x74: 'i32.shl', 0x75: 'i32.shr_s',
  0x76: 'i32.shr_u', 0x77: 'i32.rotl', 0x78: 'i32.rotr',
  0x79: 'i64.clz', 0x7a: 'i64.ctz', 0x7b: 'i64.popcnt', 0x7c: 'i64.add', 0x7d: 'i64.sub',
  0x7e: 'i64.mul', 0x7f: 'i64.div_s', 0x80: 'i64.div_u', 0x81: 'i64.rem_s', 0x82: 'i64.rem_u',
  0x83: 'i64.and', 0x84: 'i64.or', 0x85: 'i64.xor', 0x86: 'i64.shl', 0x87: 'i64.shr_s',
  0x88: 'i64.shr_u', 0x89: 'i64.rotl', 0x8a: 'i64.rotr',
  0x92: 'f64.add', 0x93: 'f64.sub', 0x94: 'f64.mul', 0x95: 'f64.div',
  0x61: 'f64.eq', 0x62: 'f64.ne', 0x63: 'f64.lt', 0x64: 'f64.gt', 0x65: 'f64.le', 0x66: 'f64.ge',
  0x28: 'i32.load', 0x36: 'i32.store', 0x29: 'i64.load', 0x37: 'i64.store',
  0x2b: 'f64.load', 0x39: 'f64.store', 0x3f: 'memory.size', 0x40: 'memory.grow',
  0xd0: 'ref.null', 0xd2: 'ref.func', 0xfc: 'prefixe',
};
const MEMOPS = new Set([0x28, 0x29, 0x2a, 0x2b, 0x2c, 0x2d, 0x2e, 0x2f, 0x30, 0x31, 0x32, 0x33, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x3b, 0x3c, 0x3d, 0x3e]);

export function decode(code) {
  const r = new Reader(code);
  const ins = [];
  while (!r.eof()) {
    const off = r.i, op = r.u8();
    const nm = NAMES[op] || ('op_' + op.toString(16));
    let a = null;
    if (op === 0x02 || op === 0x03 || op === 0x04) a = r.i32();
    else if (op === 0x0c || op === 0x0d) a = r.u32();
    else if (op === 0x10 || op === 0x20 || op === 0x21 || op === 0x22 || op === 0x23 || op === 0x24 || op === 0xd2) a = r.u32();
    else if (op === 0x0e) { const n = r.u32(); a = []; for (let k = 0; k <= n; k++) a.push(r.u32()); }
    else if (op === 0x41) a = r.i32();
    else if (op === 0x42) a = r.i64();
    else if (op === 0x44) a = r.bytes(8);
    else if (op === 0x43) a = r.bytes(4);
    else if (MEMOPS.has(op)) { r.u32(); r.u32(); }
    else if (op === 0x3f || op === 0x40) r.u8();
    else if (op === 0x11) { r.u32(); r.u32(); }
    else if (op === 0x1c) { const n = r.u32(); for (let k = 0; k < n; k++) r.u8(); }
    else if (op === 0xd0) r.u8();
    else if (op === 0xfc) { const s = r.u32(); if (s <= 7) r.u32(); }
    ins.push({ i: ins.length, off, nm, a, op });
  }
  return ins;
}

export { PRIM, VAR };
