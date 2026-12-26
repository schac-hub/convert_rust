// Assembleur WAT (WebAssembly Text) -> binaire .wasm
// Sous-ensemble : module, func (export inline), param, result, local,
// instructions plates et expressions repliees (folded), controle block/loop/if/else/end.

const VAL = { i32: 0x7f, i64: 0x7e, f64: 0x7c };

const OPC = {
  'unreachable': 0x00, 'nop': 0x01, 'block': 0x02, 'loop': 0x03, 'if': 0x04,
  'else': 0x05, 'end': 0x0b, 'br': 0x0c, 'br_if': 0x0d, 'return': 0x0f,
  'call': 0x10, 'drop': 0x1a, 'select': 0x1b,
  'local.get': 0x20, 'local.set': 0x21, 'local.tee': 0x22,
  'i32.const': 0x41, 'i64.const': 0x42, 'f64.const': 0x44,
  'i32.eqz': 0x45, 'i32.eq': 0x46, 'i32.ne': 0x47,
  'i32.lt_s': 0x48, 'i32.lt_u': 0x49, 'i32.gt_s': 0x4a, 'i32.gt_u': 0x4b,
  'i32.le_s': 0x4c, 'i32.le_u': 0x4d, 'i32.ge_s': 0x4e, 'i32.ge_u': 0x4f,
  'i64.eqz': 0x50, 'i64.eq': 0x51, 'i64.ne': 0x52,
  'i64.lt_s': 0x53, 'i64.gt_s': 0x55, 'i64.le_s': 0x57, 'i64.ge_s': 0x59,
  'f64.eq': 0x61, 'f64.ne': 0x62, 'f64.lt': 0x63, 'f64.gt': 0x64,
  'f64.le': 0x65, 'f64.ge': 0x66,
  'i32.add': 0x6a, 'i32.sub': 0x6b, 'i32.mul': 0x6c, 'i32.div_s': 0x6d,
  'i32.div_u': 0x6e, 'i32.rem_s': 0x6f, 'i32.rem_u': 0x70,
  'i32.and': 0x71, 'i32.or': 0x72, 'i32.xor': 0x73,
  'i32.shl': 0x74, 'i32.shr_s': 0x75, 'i32.shr_u': 0x76,
  'i64.add': 0x7c, 'i64.sub': 0x7d, 'i64.mul': 0x7e, 'i64.div_s': 0x7f,
  'i64.rem_s': 0x81, 'i64.and': 0x83, 'i64.or': 0x84,
  'i64.shl': 0x86, 'i64.shr_s': 0x87,
  'f64.add': 0xa0, 'f64.sub': 0xa1, 'f64.mul': 0xa2, 'f64.div': 0xa3,
};

const IMM = { 'i32.const': 1, 'i64.const': 1, 'f64.const': 1, 'local.get': 1,
  'local.set': 1, 'local.tee': 1, 'br': 1, 'br_if': 1, 'call': 1 };

export class WatError extends Error {
  constructor(message, line) { super(message); this.name = 'WatError'; this.line = line; }
}

// ---------- jetons ----------
function tokenize(src) {
  const out = [];
  let i = 0, line = 1;
  while (i < src.length) {
    const c = src[i];
    if (c === '\n') { line++; i++; continue; }
    if (/\s/.test(c)) { i++; continue; }
    if (c === ';' && src[i + 1] === ';') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '(' || c === ')') { out.push({ t: c, line }); i++; continue; }
    if (c === '"') {
      let j = i + 1, s = '';
      while (j < src.length && src[j] !== '"') { s += src[j]; j++; }
      out.push({ t: 'str', v: s, line }); i = j + 1; continue;
    }
    let j = i;
    while (j < src.length && !/[\s()]/.test(src[j])) j++;
    out.push({ t: 'atom', v: src.slice(i, j), line }); i = j;
  }
  return out;
}

function parse(src) {
  const tk = tokenize(src), root = [];
  const stack = [root];
  for (const k of tk) {
    if (k.t === '(') { const n = []; stack[stack.length - 1].push(n); stack.push(n); }
    else if (k.t === ')') {
      if (stack.length === 1) throw new WatError('Parenthèse fermante en trop.', k.line);
      stack.pop();
    } else stack[stack.length - 1].push({ ...k });
  }
  if (stack.length !== 1) throw new WatError('Parenthèse non fermée en fin de fichier.', tk.length ? tk[tk.length - 1].line : 1);
  return root;
}

// ---------- encodage ----------
class Buf {
  constructor() { this.b = []; }
  u8(x) { this.b.push(x & 0xff); return this; }
  bytes(a) { for (const x of a) this.u8(x); return this; }
  u32(v) { let x = v >>> 0; do { let byte = x & 0x7f; x >>>= 7; if (x) byte |= 0x80; this.b.push(byte); } while (x); return this; }
  i32(v) {
    let x = v | 0;
    for (;;) {
      const byte = x & 0x7f; x >>= 7;
      if ((x === 0 && !(byte & 0x40)) || (x === -1 && (byte & 0x40))) { this.b.push(byte); break; }
      this.b.push(byte | 0x80);
    }
    return this;
  }
  i64(v) {
    let x = BigInt(v);
    for (;;) {
      const byte = Number(x & 0x7fn); x >>= 7n;
      if ((x === 0n && !(byte & 0x40)) || (x === -1n && (byte & 0x40))) { this.b.push(byte); break; }
      this.b.push(byte | 0x80);
    }
    return this;
  }
  section(id, payload) { this.u8(id); this.u32(payload.length); this.bytes(payload); return this; }
}

const isInstr = n => Object.prototype.hasOwnProperty.call(OPC, n);

// ---------- corps de fonction ----------
function flatten(items, ctx) {
  const out = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (Array.isArray(it)) {                       // expression repliée
      const head = it[0] && it[0].t === 'atom' ? it[0].v : null;
      if (!head || !isInstr(head)) throw new WatError(`Instruction inconnue dans une expression : « ${head || '?'} ».`, it[0] ? it[0].line : ctx.line);
      for (const sub of it.slice(1)) if (Array.isArray(sub)) flatten([sub], ctx).forEach(x => out.push(x));
      const imm = it.slice(1).filter(x => !Array.isArray(x));
      out.push({ nm: head, imm, line: it[0].line });
      continue;
    }
    if (it.t !== 'atom') continue;
    const nm = it.v;
    if (!isInstr(nm)) throw new WatError(`Instruction non reconnue : « ${nm} ».`, it.line);
    const n = IMM[nm] || 0;
    const imm = items.slice(i + 1, i + 1 + n);
    if (imm.length !== n) throw new WatError(`Il manque un opérande après « ${nm} ».`, it.line);
    out.push({ nm, imm, line: it.line });
    i += n;
  }
  return out;
}

function resolveLocal(name, locals, line) {
  if (/^-?\d+$/.test(name)) return Number(name);
  const k = locals.findIndex(l => l.name === name);
  if (k < 0) throw new WatError(`Variable inconnue : « ${name} ».`, line);
  return k;
}

function encodeBody(ins, ctx) {
  const b = new Buf();
  for (const { nm, imm, line } of ins) {
    const op = OPC[nm];
    b.u8(op);
    if (nm === 'i32.const') {
      const v = Number(imm[0].v);
      if (!Number.isFinite(v)) throw new WatError(`Constante i32 invalide : « ${imm[0].v} ».`, line);
      b.i32(v);
    } else if (nm === 'i64.const') {
      b.i64(BigInt(imm[0].v));
    } else if (nm === 'f64.const') {
      const dv = new DataView(new ArrayBuffer(8));
      dv.setFloat64(0, Number(imm[0].v), true);
      b.bytes(new Uint8Array(dv.buffer));
    } else if (nm === 'local.get' || nm === 'local.set' || nm === 'local.tee') {
      b.u32(resolveLocal(imm[0].v, ctx.locals, line));
    } else if (nm === 'call') {
      const k = ctx.funcIndex.get(imm[0].v);
      if (k === undefined) throw new WatError(`Fonction inconnue : « ${imm[0].v} ».`, line);
      b.u32(k);
    } else if (nm === 'br' || nm === 'br_if') {
      b.u32(Number(imm[0].v));
    } else if (nm === 'block' || nm === 'loop' || nm === 'if') {
      b.u8(0x40);
    }
  }
  return b;
}

export function assembleWat(src) {
  const ast = parse(src);
  const mod = ast.find(n => Array.isArray(n) && n[0] && n[0].v === 'module');
  if (!mod) throw new WatError('Le code doit commencer par (module ...).', 1);

  const funcs = [];
  const funcIndex = new Map();
  for (const node of mod.slice(1)) {
    if (!Array.isArray(node) || !node[0]) continue;
    if (node[0].v !== 'func') continue;
    let i = 1, name = null;
    if (node[i] && node[i].t === 'atom' && node[i].v.startsWith('$')) { name = node[i].v; i++; }
    const params = [], results = [], locals = [], exports = [];
    let body = [];
    for (; i < node.length; i++) {
      const it = node[i];
      if (Array.isArray(it) && it[0] && it[0].v === 'param') {
        let j = 1;
        if (it[j] && it[j].t === 'atom' && it[j].v.startsWith('$')) {
          params.push({ name: it[j].v, type: it[j + 1].v, line: it[0].line }); j += 2;
        } else for (; j < it.length; j++) params.push({ name: null, type: it[j].v, line: it[0].line });
      } else if (Array.isArray(it) && it[0] && it[0].v === 'result') {
        for (let j = 1; j < it.length; j++) results.push(it[j].v);
      } else if (Array.isArray(it) && it[0] && it[0].v === 'local') {
        let j = 1;
        if (it[j] && it[j].t === 'atom' && it[j].v.startsWith('$')) {
          locals.push({ name: it[j].v, type: it[j + 1].v, line: it[0].line }); j += 2;
        } else for (; j < it.length; j++) locals.push({ name: null, type: it[j].v, line: it[0].line });
      } else if (Array.isArray(it) && it[0] && it[0].v === 'export') {
        exports.push(it[1].v);
      } else body.push(it);
    }
    for (const t of [...params.map(p => p.type), ...results, ...locals.map(l => l.type)])
      if (!(t in VAL)) throw new WatError(`Type non pris en charge : « ${t} ». Utilisez i32, i64 ou f64.`, 1);
    const idx = funcs.length;
    if (name) funcIndex.set(name, idx);
    funcs.push({ name: name || `f${idx}`, exportName: exports[0] || null, params, results, locals, body });
  }

  if (!funcs.length) throw new WatError('Aucune fonction trouvée. Ajoutez (func ...) dans le module.', 1);

  // signature unique -> index de type
  const sigKey = f => f.params.map(p => p.type).join(',') + '->' + f.results.join(',');
  const typeIdx = new Map(), types = [];
  for (const f of funcs) {
    const k = sigKey(f);
    if (!typeIdx.has(k)) { typeIdx.set(k, types.length); types.push(f); }
  }

  const b = new Buf();
  b.bytes([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);

  // 1 : types
  const t = new Buf(); t.u32(types.length);
  for (const f of types) {
    t.u8(0x60); t.u32(f.params.length);
    for (const p of f.params) t.u8(VAL[p.type]);
    t.u32(f.results.length);
    for (const r of f.results) t.u8(VAL[r]);
  }
  b.section(1, t.b);

  // 3 : fonctions
  const fn = new Buf(); fn.u32(funcs.length);
  for (const f of funcs) fn.u32(typeIdx.get(sigKey(f)));
  b.section(3, fn.b);

  // 7 : exports
  const exps = funcs.map((f, k) => ({ name: f.exportName, idx: k })).filter(e => e.name);
  if (exps.length) {
    const e = new Buf(); e.u32(exps.length);
    for (const x of exps) {
      const nb = [...x.name].map(ch => ch.charCodeAt(0));
      e.u32(nb.length); e.bytes(nb); e.u8(0x00); e.u32(x.idx);
    }
    b.section(7, e.b);
  }

  // 10 : code
  const code = new Buf(); code.u32(funcs.length);
  for (const f of funcs) {
    const ctx = { locals: [...f.params, ...f.locals], funcIndex };
    const ins = flatten(f.body, { line: 1 });
    const body = encodeBody(ins, ctx);
    const cb = new Buf();
    cb.u32(f.locals.length);
    for (const l of f.locals) { cb.u32(1); cb.u8(VAL[l.type]); }
    cb.bytes(body.b);
    cb.u8(0x0b);
    code.u32(cb.b.length); code.bytes(cb.b);
  }
  b.section(10, code.b);

  return new Uint8Array(b.b);
}
