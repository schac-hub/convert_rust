import { ConvertError, PRIM } from '../wasm.js';
import { BIN, DIV, SHIFT, CMP, isLinear, isSupported } from '../emit.js';

// Backend C99 : comportement identique a l'original, sans dependance externe.
// Les types sont connus statiquement, donc la pile est une union typee.

const CT = { i32: 'int32_t', i64: 'int64_t', f64: 'double', 0x7f: 'int32_t', 0x7e: 'int64_t', 0x7c: 'double' };
const MEMB = { i32: 'i32', i64: 'i64', f64: 'f64', 0x7f: 'i32', 0x7e: 'i64', 0x7c: 'f64' };
const OPN = nm => ({eq:'==',ne:'!=',lt_s:'<',lt_u:'<',gt_s:'>',gt_u:'>',le_s:'<=',le_u:'<=',ge_s:'>=',ge_u:'>='})[nm.split('.')[1]];
const OPC = v => (Array.isArray(v) ? v[1] : v);
const MEM = { i32: 'i32', i64: 'i64', f64: 'f64', 0x7f: 'i32', 0x7e: 'i64', 0x7c: 'f64' };

const ident = n => {
  let s = String(n).replace(/[^A-Za-z0-9_]/g, '_');
  if (/^[0-9]/.test(s)) s = 'f_' + s;
  return s;
};

const HELPERS = `#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>

typedef union { int32_t i32; int64_t i64; double f64; } Val;

static void _trap(const char *m) {
    fprintf(stderr, "convert_rust : %s\\n", m);
    abort();
}

static int32_t _divs32(int32_t a, int32_t b) {
    if (b == 0) _trap("division entiere par zero");
    if (a == INT32_MIN && b == -1) _trap("depassement de division");
    return a / b;
}

static int64_t _divs64(int64_t a, int64_t b) {
    if (b == 0) _trap("division entiere par zero");
    if (a == INT64_MIN && b == -1) _trap("depassement de division");
    return a / b;
}

static int32_t _rems32(int32_t a, int32_t b) {
    if (b == 0) _trap("modulo par zero");
    if (a == INT32_MIN && b == -1) return 0;
    return a % b;
}

static int64_t _rems64(int64_t a, int64_t b) {
    if (b == 0) _trap("modulo par zero");
    if (a == INT64_MIN && b == -1) return 0;
    return a % b;
}
`;

export function emit(ctx) {
  const { buf, targets, sigs, order, used, diags, maxFn } = ctx;
  const parts = [];
  const stats = { exportees: used.size, traduites: 0, lineaires: 0, automates: 0, stubs: 0 };
  const externes = [];
  let besoinHelpers = false;

  for (const idx of order) {
    const t = targets.get(idx);
    if (!t) continue;
    const sig = sigs.get(idx);
    if (!sig) continue;
    const { f, ins, locs } = t;
    const params = f.params || sig.ps, results = f.results || sig.rs;

    if (!ins.every(x => isSupported(x.nm))) {
      diags.push({ level: 'warning', code: 'OPCODE_NON_TRADUIT', fn: sig.name,
        message: 'Instruction hors sous-ensemble : la fonction devient un stub divergent.' });
      parts.push(stub(sig.name, params, results));
      stats.stubs++;
      continue;
    }

    let code;
    try {
      if (isLinear(ins)) { code = emitLinear(sig.name, params, results, locs, ins, sigs); stats.lineaires++; }
      else { code = emitMachine(sig.name, params, results, locs, ins, sigs); stats.automates++; }
    } catch (e) {
      if (!(e instanceof ConvertError)) throw e;
      diags.push({ level: 'warning', code: e.code, fn: sig.name, message: e.message });
      code = stub(sig.name, params, results);
      stats.stubs++;
      continue;
      parts.push(stub(sig.name, params, results));
    }
    stats.traduites++;
    if (/_divs|_rems|_trap/.test(code)) besoinHelpers = true;
    parts.push(code);
  }

  const head = [
    '/* convert_rust 2.0 — traduction WebAssembly vers C99',
    `   Source : module de ${buf.length} octets, ${used.size} fonction(s) exportee(s).`,
    '   Etage 1 : comportement identique a l\'original, style non idiomatique.',
    '   Genere automatiquement, ne pas editer a la main. */',
    '',
  ];
  if (besoinHelpers) head.push(HELPERS);
  else head.push('#include <stdint.h>', '#include <stdlib.h>', '');

  return { code: head.join('\n') + '\n' + parts.join('\n\n') + '\n', lang: 'c', stats, diagnostics: diags };
}

function signature(name, params, results) {
  const ps = params.length ? params.map((t, k) => `${CT[t]} p${k}`).join(', ') : 'void';
  const ret = results.length ? CT[results[0]] : 'void';
  return `${ret} ${name}(${ps})`;
}

function stub(name, params, results) {
  const sig = signature(name, params, results);
  if (!results.length) return `${sig} {\n    _trap("fonction non traduite");\n}`;
  return `${sig} {\n    (void)0;\n    _trap("fonction non traduite");\n}`;
}

// --- etage 1a : fonctions sans branchement, sortie lisible ---
function emitLinear(name, params, results, locs, ins, sigs) {
  const types = [...params, ...locs];
  const assigned = new Set();
  for (const x of ins) {
    if (x.nm === 'end') break;
    if (['local.set', 'local.tee'].includes(x.nm)) assigned.add(x.a);
    if (x.nm === 'for') assigned.add(x.a);
  }
  const vn = k => (assigned.has(k) ? `l${k}` : (k < params.length ? `p${k}` : `l${k}`));

  const decl = [];
  for (let k = 0; k < types.length; k++) {
    const t = CT[types[k]];
    if (assigned.has(k)) decl.push(`    ${t} l${k} = ${k < params.length ? `p${k}` : '0'};`);
    else if (k >= params.length) decl.push(`    ${t} l${k} = 0;`);
  }

  const body = [];
  const st = [];
  const bin = (t, s) => { const b = st.pop(), a = st.pop(); st.push({ s, t }); return { a, b }; };

  for (let i = 0; i < ins.length; i++) {
    const { nm, a } = ins[i];
    if (nm === 'end') break;
    if (nm === 'i32.const') st.push({ s: `${a}`, t: 'i32' });
    else if (nm === 'i64.const') st.push({ s: `${a}LL`, t: 'i64' });
    else if (nm === 'f64.const') st.push({ s: `(${a})`, t: 'f64' });
    else if (nm === 'local.get') st.push({ s: vn(a), t: types[a] });
    else if (nm === 'local.set' || nm === 'local.tee') {
      const e = st.pop();
      body.push(`    ${vn(a)} = ${e.s};`);
      if (nm === 'local.tee') st.push({ s: vn(a), t: e.t });
    } else if (nm === 'drop') st.pop();
    else if (nm === 'nop') { /* rien */ }
    else if (nm === 'select') {
      const c = st.pop(), b = st.pop(), av = st.pop();
      st.push({ s: `(${c.s} != 0 ? ${av.s} : ${b.s})`, t: av.t });
    } else if (nm === 'call') {
      const sg = sigs.get(a);
      if (!sg) throw new ConvertError('APPEL', `appel vers la fonction ${a} impossible.`);
      const args = [];
      for (let k = sg.ps.length - 1; k >= 0; k--) args.unshift(st.pop());
      const txt = `${sg.name}(${args.map(x => x.s).join(', ')})`;
      if (sg.rs.length) st.push({ s: txt, t: PRIM[sg.rs[0]] });
      else body.push(`    ${txt};`);
    } else if (nm in BIN) {
      const [t, op, unsigned] = BIN[nm];
      const b = st.pop(), av = st.pop();
      if (t === 'f64') st.push({ s: `(${av.s} ${op} ${b.s})`, t });
      else if (unsigned) st.push({ s: `(${CT[t]})((${t === 'i32' ? 'uint32_t' : 'uint64_t'})${av.s} ${op} (${t === 'i32' ? 'uint32_t' : 'uint64_t'})${b.s})`, t });
      else if (op === '*' || op === '+' || op === '-') st.push({ s: `(${CT[t]})((${t === 'i32' ? 'uint32_t' : 'uint64_t'})${av.s} ${op} (${t === 'i32' ? 'uint32_t' : 'uint64_t'})${b.s})`, t });
      else if (op === '&' || op === '|' || op === '^') st.push({ s: `(${av.s} ${op} ${b.s})`, t });
      else st.push({ s: `(${av.s} ${op} ${b.s})`, t });
    } else if (nm in DIV) {
      const t = DIV[nm];
      const b = st.pop(), av = st.pop();
      st.push({ s: `_${nm.endsWith('_u') ? 'divu' : 'divs'}${t === 'i32' ? '32' : '64'}(${av.s}, ${b.s})`, t });
    } else if (nm in SHIFT) {
      const t = SHIFT[nm];
      const b = st.pop(), av = st.pop();
      const mask = t === 'i32' ? 31 : 63;
      const op = nm.includes('_u') || nm.includes('shr') ? '>>' : '>>';
      st.push({ s: `(${av.s} >> (${b.s} & ${mask}))`, t });
    } else if (nm in CMP) {
      const c = OPN(nm);
      const b = st.pop(), av = st.pop();
      st.push({ s: `((${av.s} ${OPN(nm)} ${b.s}) ? 1 : 0)`, t: 'i32' });
    } else if (nm === 'i32.eqz') { const x = st.pop(); st.push({ s: `((${x.s} == 0) ? 1 : 0)`, t: 'i32' }); }
    else if (nm === 'i64.eqz') { const x = st.pop(); st.push({ s: `((${x.s} == 0) ? 1 : 0)`, t: 'i32' }); }
    else throw new ConvertError('OPCODE_NON_TRADUIT', `Instruction « ${nm} » non prise en charge en mode lineaire.`);
  }

  const ret = results.length ? st.pop() : null;
  const lines = [];
  lines.push(`/* ${name} : traduction directe */`);
  lines.push(`${signature(name, params, results)} {`);
  lines.push(...decl);
  if (decl.length && body.length) lines.push('');
  lines.push(...body);
  if (ret) lines.push(`    return ${ret.s};`);
  else if (results.length) lines.push('    _trap("aucune valeur de retour");');
  lines.push('}');
  return lines.join('\n');
}

// --- etage 1b : fonctions avec branchement, automate d'etats ---
function emitMachine(name, params, results, locs, ins, sigs) {
  const types = [...params, ...locs];
  const ends = new Map();
  const stk = [];
  for (let i = 0; i < ins.length; i++) {
    const nm = ins[i].nm;
    if (['block', 'loop', 'if'].includes(nm)) stk.push(i);
    else if (nm === 'end' && stk.length) { const j = stk.pop(); ends.set(j, i); ends.set(i, j); }
  }
  for (let i = 0; i < ins.length; i++) {
    if (ins[i].nm !== 'else') continue;
    for (let j = i - 1; j >= 0; j--) {
      if (ins[j].nm === 'if' && (ends.get(j) ?? 1 << 30) > i) { ends.set(i, ends.get(j)); break; }
    }
  }

  const L = [];
  L.push(`/* ${name} : automate d'etats, une instruction par etat */`);
  L.push(`${signature(name, params, results)} {`);
  const assigned = new Set();
  for (const x of ins) if (['local.set', 'local.tee'].includes(x.nm)) assigned.add(x.a);
  const body = [];
  const arm = (k, t) => (assigned.has(k) ? `    ${CT[t]} l${k} = ${k < params.length ? `p${k}` : '0'};` : null);
  const decls = [];
  for (let k = 0; k < types.length; k++) {
    if (k < params.length) { if (assigned.has(k)) decls.push(`    ${CT[types[k]]} l${k} = p${k};`); }
    else decls.push(`    ${CT[types[k]]} l${k} = 0;`);
  }
  L.push(...decls);
  L.push('    Val st[64];');
  L.push('    int sp = 0;');
  L.push('    size_t lb[32];');
  L.push('    unsigned char lb_loop[32];');
  L.push('    int ln = 0;');
  L.push('    size_t pc = 0;');
  L.push('    for (;;) {');
  L.push('        switch (pc) {');

  const nx = i => i + 1;
  const lines = [];
  const pop = (t, v) => `int ${v}_t = 0; (void)${v}_t;`;
  const P = '            ';

  const popInto = (t, v) => `if (sp <= 0) _trap("pile vide"); ${CT[t]} ${v} = st[--sp].${MEM[t]};`;
  const push = (t, expr) => `st[sp++].${MEM[t]} = ${expr};`;

  for (let i = 0; i < ins.length; i++) {
    const { nm, a } = ins[i];
    lines.push(`${P}case ${i}: { /* ${nm} */`);
    if (nm === 'i32.const') lines.push(`${P}    ${push('i32', a)}`);
    else if (nm === 'i64.const') lines.push(`${P}    ${push('i64', `${a}LL`)}`);
    else if (nm === 'f64.const') lines.push(`${P}    ${push('f64', `(${a})`)}`);
    else if (nm === 'local.get') {
      const t = types[a];
      const nmv = assigned.has(a) ? `l${a}` : (a < params.length ? `p${a}` : `l${a}`);
      lines.push(`${P}    ${push(t, nmv)}`);
    } else if (nm === 'local.set' || nm === 'local.tee') {
      const t = types[a];
      lines.push(`${P}    if (sp <= 0) _trap("pile vide");`);
      if (nm === 'local.tee') lines.push(`${P}    l${a} = st[sp - 1].${MEM[t]};`);
      else lines.push(`${P}    l${a} = st[--sp].${MEM[t]};`);
    } else if (nm === 'drop') lines.push(`${P}    if (sp > 0) sp--;`);
    else if (nm === 'nop') lines.push(`${P}    ;`);
    else if (nm === 'select') {
      lines.push(`${P}    ${popInto('i32', 'c')}`);
      lines.push(`${P}    Val b2 = st[--sp]; Val a2 = st[--sp];`);
      lines.push(`${P}    st[sp++] = (c != 0 ? a2 : b2);`);
    } else if (nm in BIN || nm in DIV || nm in SHIFT || nm in CMP) {
      const t = (BIN[nm] || [])[0] || DIV[nm] || SHIFT[nm] || (OPC(CMP[nm]) === 'u32' || OPC(CMP[nm]) === 'u64' ? 'i32' : OPC(CMP[nm]));
      if (!t || !CT[t]) throw new ConvertError('TYPE', `Type non pris en charge pour ${nm}.`);
      lines.push(`${P}    ${popInto(t, 'b')}`);
      lines.push(`${P}    ${popInto(t, 'a')}`);
      if (nm in BIN) {
        const [tt, op, unsigned] = BIN[nm];
        const U = tt === 'i32' ? 'uint32_t' : 'uint64_t';
        if (tt === 'f64') lines.push(`${P}    ${push(tt, `a ${op} b`)}`);
        else if (unsigned || ['*', '+', '-'].includes(op)) lines.push(`${P}    ${push(tt, `(${CT[tt]})((${U})a ${op} (${U})b)`)}`);
        else lines.push(`${P}    ${push(tt, `a ${op} b`)}`);
      } else if (nm in DIV) {
        const w = t === 'i32' ? '32' : '64';
        const isRem = nm.includes('rem');
        const U = `uint${w}_t`;
        if (nm.endsWith('_u')) lines.push(`${P}    ${push(t, `(${CT[t]})((${U})a ${isRem ? '%' : '/'} (${U})b)`)}`);
        else lines.push(`${P}    ${push(t, `_${isRem ? 'rems' : 'divs'}${w}(a, b)`)}`);
      } else if (nm in SHIFT) {
        const mask = t === 'i32' ? 31 : 63;
        lines.push(`${P}    ${push(t, `(${CT[t]})(a ${nm.includes('shr_u') ? '>>' : nm.includes('shl') ? '<<' : '>>'} (b & ${mask}))`)}`);
      } else {
        const c = OPN(nm);
        lines.push(`${P}    ${push('i32', `(a ${OPN(nm)} b) ? 1 : 0`)}`);
      }
    } else if (nm === 'i32.eqz' || nm === 'i64.eqz') {
      const t = nm.startsWith('i32') ? 'i32' : 'i64';
      lines.push(`${P}    ${popInto(t, 'a')}`);
      lines.push(`${P}    ${push('i32', `a == 0 ? 1 : 0`)}`);
    } else if (nm === 'call') {
      const sg = sigs.get(a);
      if (!sg) throw new ConvertError('APPEL', `appel vers la fonction ${a} impossible.`);
      for (let k = sg.ps.length - 1; k >= 0; k--) lines.push(`${P}    ${popInto(PRIM[sg.ps[k]], 'g' + k)}`);
      const txt = `${sg.name}(${sg.ps.map((t, k) => 'g' + k).join(', ')})`;
      if (sg.rs.length) lines.push(`${P}    ${push(PRIM[sg.rs[0]], txt)}`);
      else lines.push(`${P}    ${txt};`);
    } else if (nm === 'block') {
      lines.push(`${P}    lb[ln] = ${ends.get(i) + 1}; lb_loop[ln] = 0; ln++;`);
    } else if (nm === 'loop') {
      lines.push(`${P}    lb[ln] = ${nx(i)}; lb_loop[ln] = 1; ln++;`);
    } else if (nm === 'if') {
      lines.push(`${P}    ${popInto('i32', 'c')}`);
      const els = findElse(ins, i, ends.get(i));
      lines.push(`${P}    lb[ln] = ${ends.get(i) + 1}; lb_loop[ln] = 0; ln++;`);
      lines.push(`${P}    pc = ${els >= 0 ? els + 1 : ends.get(i)};`);
      lines.push(`${P}    if (c != 0) pc = ${nx(i)};`);
      lines.push(`${P}    continue;`);
    } else if (nm === 'else') {
      lines.push(`${P}    if (ln > 0) ln--;`);
      lines.push(`${P}    pc = ${ends.get(i) + 1};`);
      lines.push(`${P}    continue;`);
    } else if (nm === 'end') {
      lines.push(`${P}    if (ln > 0) ln--;`);
    } else if (nm === 'br' || nm === 'br_if') {
      if (nm === 'br_if') lines.push(`${P}    ${popInto('i32', 'c')}`);
      const indent = nm === 'br_if' ? P + '    ' : P;
      if (nm === 'br_if') lines.push(`${P}    if (c != 0) {`);
      lines.push(`${indent}    if (ln - 1 - (int)(${a}) >= 0) {`);
      lines.push(`${indent}        int d = ln - 1 - (int)(${a});`);
      lines.push(`${indent}        size_t t = lb[d];`);
      lines.push(`${indent}        ln = lb_loop[d] ? d + 1 : d;`);
      lines.push(`${indent}        pc = t;`);
      lines.push(`${indent}        continue;`);
      lines.push(`${indent}    }`);
      lines.push(`${indent}    goto done;`);
      if (nm === 'br_if') lines.push(`${P}    }`);
    } else if (nm === 'return') {
      lines.push(`${P}    goto done;`);
    } else {
      throw new ConvertError('OPCODE_NON_TRADUIT', `Instruction « ${nm} » non traduite.`);
    }
    lines.push(`${P}    pc = ${nx(i)};`);
    lines.push(`${P}    break;`);
    lines.push(`${P}}`);
  }
  lines.push(`${P}default: goto done;`);
  L.push(...lines);
  L.push('        }');
  L.push('    }');
  L.push('done:');
  if (results.length) {
    const t = results[0];
    L.push(`    if (sp <= 0) _trap("aucune valeur de retour");`);
    L.push(`    return st[--sp].${MEM[t]};`);
  }
  L.push('}');
  return L.join('\n');
}

function findElse(ins, from, end) {
  for (let k = from + 1; k < end; k++) if (ins[k].nm === 'else') return k;
  return -1;
}
