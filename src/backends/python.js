import { ConvertError, PRIM } from '../wasm.js';
import { isLinear, BIN, DIV, SHIFT, CMP } from '../emit.js';

// Backend Python : même sémantique que le module WebAssembly d'origine.
// Les entiers sont ramenés à leur largeur (32/64 bits) après chaque opération.

const PY = { i32: 'int', i64: 'int', f64: 'float' };
const CMPOP = { eq: '==', ne: '!=', lt: '<', gt: '>', le: '<=', ge: '>=' };

const HEADER = `# Fichier genere par convert_rust 2.0 - backend Python.
# Etage 1 : comportement identique au module WebAssembly source.
# Les fonctions marquees "non traduite" levent une erreur si elles sont appelees.

def _i32(x):
    x &= 0xFFFFFFFF
    return x - 0x100000000 if x >= 0x80000000 else x


def _i64(x):
    x &= 0xFFFFFFFFFFFFFFFF
    return x - 0x10000000000000000 if x >= 0x8000000000000000 else x


def _udiv(a, b, bits):
    if b == 0:
        raise ZeroDivisionError("division entiere par zero")
    return (abs(a) if a >= 0 else a + (1 << bits)) // (abs(b) if b >= 0 else b + (1 << bits))


def _urem(a, b, bits):
    if b == 0:
        raise ZeroDivisionError("division entiere par zero")
    ua = abs(a) if a >= 0 else a + (1 << bits)
    ub = abs(b) if b >= 0 else b + (1 << bits)
    return ua % ub


def _sdiv(a, b):
    if b == 0:
        raise ZeroDivisionError("division entiere par zero")
    q = abs(a) // abs(b)
    return q if (a >= 0) == (b >= 0) else -q


def _srem(a, b):
    if b == 0:
        raise ZeroDivisionError("division entiere par zero")
    return a - _sdiv(a, b) * b


def _shl(a, b, bits):
    return _wrap(a << (b & (bits - 1)), bits)


def _shr(a, b, bits):
    return _wrap((a if a >= 0 else a + (1 << bits)) >> (b & (bits - 1)), bits)


def _wrap(x, bits):
    return _i32(x) if bits == 32 else _i64(x)

`;

function pyIdent(s, fallback) {
  let r = String(s || '').replace(/[^A-Za-z0-9_]/g, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '');
  if (!r) r = fallback;
  if (/^[0-9]/.test(r)) r = 'f_' + r;
  if (['def', 'class', 'return', 'if', 'else', 'elif', 'while', 'for', 'in', 'is', 'not', 'and', 'or', 'import', 'from', 'pass', 'lambda', 'global', 'None', 'True', 'False'].includes(r)) r += '_fn';
  return r;
}

function emitLinear(name, params, results, locs, ins, sigs) {
  const types = [...params, ...locs];
  const assigned = new Set();
  ins.forEach(x => { if (x.nm === 'local.set' || x.nm === 'local.tee') assigned.add(x.a); });
  const vn = k => (assigned.has(k) ? `l${k}` : (k < params.length ? `p${k}` : `l${k}`));
  const lines = [];
  for (let k = 0; k < types.length; k++) {
    const t = PRIM[types[k]];
    if (!t) throw new ConvertError('TYPE_LOCAL', `Type local inconnu dans ${name}.`);
    if (assigned.has(k)) lines.push(`    l${k} = ${k < params.length ? 'p' + k : '0'}`);
    else if (k >= params.length) lines.push(`    l${k} = 0`);
  }
  const st = [];
  const wrap = (s, t) => (t === 'i32' ? `_i32(${s})` : t === 'i64' ? `_i64(${s})` : s);

  for (const x of ins) {
    const nm = x.nm;
    if (nm === 'end' || nm === 'nop' || nm === 'return') continue;
    if (nm === 'i32.const') st.push({ s: String(x.a), t: 'i32' });
    else if (nm === 'i64.const') st.push({ s: String(x.a), t: 'i64' });
    else if (nm === 'f64.const') st.push({ s: String(new DataView(x.a.buffer, x.a.byteOffset, 8).getFloat64(0, true)), t: 'f64' });
    else if (nm === 'local.get') st.push({ s: vn(x.a), t: PRIM[types[x.a]] });
    else if (nm === 'local.set') { const e = st.pop(); lines.push(`    ${vn(x.a)} = ${wrap(e.s, e.t)}`); }
    else if (nm === 'local.tee') { const e = st.pop(); lines.push(`    ${vn(x.a)} = ${wrap(e.s, e.t)}`); st.push({ s: vn(x.a), t: e.t }); }
    else if (nm === 'drop') st.pop();
    else if (nm in BIN) {
      const [t, op] = BIN[nm]; const b = st.pop(), a = st.pop();
      st.push({ s: wrap(`${a.s} ${op} ${b.s}`, t), t });
    } else if (nm in DIV) {
      const cast = DIV[nm]; const b = st.pop(), a = st.pop();
      const bits = cast.endsWith('64') ? 64 : 32;
      const tt = bits === 64 ? 'i64' : 'i32';
      if (cast.startsWith('u')) st.push({ s: `(${nm.includes('rem') ? '_urem' : '_udiv'}(${a.s}, ${b.s}, ${bits}))`, t: tt });
      else st.push({ s: `(${nm.includes('rem') ? '_srem' : '_sdiv'}(${a.s}, ${b.s}))`, t: tt });
    } else if (nm in SHIFT) {
      const t = SHIFT[nm]; const b = st.pop(), a = st.pop();
      const bits = t === 'i64' ? 64 : 32;
      const f = nm.endsWith('shr_u') || nm.endsWith('shr_s') ? '_shr' : '_shl';
      st.push({ s: `${f}(${a.s}, ${b.s}, ${bits})`, t });
    } else if (nm in CMP) {
      const cast = CMP[nm]; const b = st.pop(), a = st.pop();
      const op = CMPOP[nm.split('.').pop().replace(/_s|_u/, '')];
      const u = cast === 'u32' || cast === 'u64';
      const bits = u ? (cast === 'u32' ? 32 : 64) : null;
      const ea = u ? `(${a.s} if ${a.s} >= 0 else ${a.s} + ${Math.pow(2, bits)})` : a.s;
      const eb = u ? `(${b.s} if ${b.s} >= 0 else ${b.s} + ${Math.pow(2, bits)})` : b.s;
      st.push({ s: `(1 if ${ea} ${op} ${eb} else 0)`, t: 'i32' });
    } else if (nm === 'i32.eqz' || nm === 'i64.eqz') {
      const a = st.pop(); st.push({ s: `(1 if ${a.s} == 0 else 0)`, t: 'i32' });
    } else if (nm === 'select') {
      const c = st.pop(), b = st.pop(), a = st.pop();
      st.push({ s: `(${a.s} if ${c.s} != 0 else ${b.s})`, t: a.t });
    } else if (nm === 'call') {
      const sig = sigs.get(x.a);
      if (!sig) throw new ConvertError('APPEL', `Appel non resolu (index ${x.a}) dans ${name}.`, x.off, name);
      const args = sig.ps.map(() => st.pop()).reverse();
      st.push({ s: `${sig.name}(${args.map(a => a.s).join(', ')})`, t: sig.rs.length ? PRIM[sig.rs[0]] : 'i32' });
    } else throw new ConvertError('OPCODE', `Opcode non pris en charge : ${nm} dans ${name}.`, x.off, name);
  }

  const ret = results.length ? PRIM[results[0]] : null;
  const tail = st.length ? st[st.length - 1].s : null;
  const out = [];
  out.push(`def ${name}(${params.map((t, k) => `p${k}`).join(', ')}):`);
  lines.forEach(l => out.push(l));
  if (ret && tail) out.push(`    return ${wrap(tail, ret)}`);
  else if (ret) out.push('    raise RuntimeError("pile vide en fin de fonction")');
  if (!out.length || (out.length === 1 && !lines.length)) out.push('    pass');
  return { code: out.join('\n'), linear: true };
}

function emitMachine(name, params, results, locs, ins, sigs) {
  const types = [...params, ...locs];
  const ends = {};
  const stk = [];
  ins.forEach((x, i) => {
    if (['block', 'loop', 'if'].includes(x.nm)) stk.push(i);
    else if (x.nm === 'end' && stk.length) { const j = stk.pop(); ends[j] = i; ends[i] = j; }
  });
  ins.forEach((x, i) => {
    if (x.nm !== 'else') return;
    for (let j = i - 1; j >= 0; j--) if (ins[j].nm === 'if' && (ends[j] ?? 1e9) > i) { ends[i] = ends[j]; break; }
  });

  const L = [];
  L.push(`def ${name}(${params.map((t, k) => `p${k}`).join(', ')}):`);
  L.push('    st = []');
  L.push('    lb = []');
  L.push('    loc = [0] * ' + types.length);
  params.forEach((t, k) => L.push(`    loc[${k}] = p${k}`));
  L.push('    pc = 0');
  L.push('    a = b = c = 0');
  L.push('    while True:');
  const body = [];
  const tt = t => (t === 'i32' ? 'i32' : t === 'i64' ? 'i64' : 'f64');

  ins.forEach((x, i) => {
    const nm = x.nm, lines = [];
    const nx = `pc = ${i + 1}`;
    if (nm === 'end') { lines.push('if lb: lb.pop()'); lines.push(nx); }
    else if (nm === 'nop') lines.push(nx);
    else if (nm === 'i32.const') { lines.push(`st.append(${x.a})`); lines.push(nx); }
    else if (nm === 'i64.const') { lines.push(`st.append(${x.a})`); lines.push(nx); }
    else if (nm === 'f64.const') { lines.push(`st.append(${Number(new DataView(x.a.buffer, x.a.byteOffset, 8).getFloat64(0, true))})`); lines.push(nx); }
    else if (nm === 'local.get') { lines.push(`st.append(loc[${x.a}])`); lines.push(nx); }
    else if (nm === 'local.set') { lines.push(`loc[${x.a}] = st.pop()`); lines.push(nx); }
    else if (nm === 'local.tee') { lines.push(`loc[${x.a}] = st[-1]`); lines.push(nx); }
    else if (nm === 'drop') { lines.push('st.pop()'); lines.push(nx); }
    else if (nm === 'select') { lines.push('c = st.pop()', 'b = st.pop()', 'a = st.pop()', 'st.append(a if c != 0 else b)'); lines.push(nx); }
    else if (nm in BIN) { const [t, op] = BIN[nm]; lines.push('b = st.pop()', 'a = st.pop()', `st.append(_wrap(a ${op} b, ${t === 'i64' ? 64 : 32}))`); lines.push(nx); }
    else if (nm in DIV) {
      const cast = DIV[nm], bits = cast.endsWith('64') ? 64 : 32;
      lines.push('b = st.pop()', 'a = st.pop()');
      lines.push(cast.startsWith('u') ? `st.append(${nm.includes('rem') ? '_urem' : '_udiv'}(a, b, ${bits}))` : `st.append(${nm.includes('rem') ? '_srem' : '_sdiv'}(a, b))`);
      lines.push(nx);
    } else if (nm in SHIFT) {
      const t = SHIFT[nm], bits = t === 'i64' ? 64 : 32;
      const f = nm.endsWith('shr_u') || nm.endsWith('shr_s') ? '_shr' : '_shl';
      lines.push('b = st.pop()', 'a = st.pop()', `st.append(${f}(a, b, ${bits}))`); lines.push(nx);
    } else if (nm in CMP) {
      const cast = CMP[nm], op = CMPOP[nm.split('.').pop().replace(/_s|_u/, '')];
      const u = cast === 'u32' || cast === 'u64';
      lines.push('b = st.pop()', 'a = st.pop()');
      if (u) { const bits = cast === 'u32' ? 32 : 64; lines.push(`ua = a if a >= 0 else a + ${Math.pow(2, bits)}`, `ub = b if b >= 0 else b + ${Math.pow(2, bits)}`, `st.append(1 if ua ${op} ub else 0)`); }
      else lines.push(`st.append(1 if a ${op} b else 0)`);
      lines.push(nx);
    } else if (nm === 'i32.eqz' || nm === 'i64.eqz') { lines.push('a = st.pop()', 'st.append(1 if a == 0 else 0)'); lines.push(nx); }
    else if (nm === 'block') { lines.push(`lb.append((${ends[i] + 1}, False))`); lines.push(nx); }
    else if (nm === 'loop') { lines.push(`lb.append((${i + 1}, True))`); lines.push(nx); }
    else if (nm === 'if') {
      const els = (() => { for (let k = i + 1; k < ends[i]; k++) if (ins[k].nm === 'else') return k; return -1; })();
      lines.push('c = st.pop()', `lb.append((${ends[i] + 1}, False))`, `pc = ${i + 1} if c != 0 else ${els >= 0 ? els + 1 : ends[i]}`);
    } else if (nm === 'else') { lines.push('if lb: lb.pop()'); lines.push(`pc = ${ends[i] + 1}`); }
    else if (nm === 'br' || nm === 'br_if') {
      if (nm === 'br_if') {
        lines.push('c = st.pop()', 'if c != 0:');
        lines.push(`    d = len(lb) - 1 - ${x.a}`);
        lines.push('    if d >= 0:');
        lines.push('        t = lb[d][0]');
        lines.push('        if lb[d][1]:');
        lines.push('            del lb[d + 1:]');
        lines.push('        else:');
        lines.push('            del lb[d:]');
        lines.push('        pc = t');
        lines.push('    else:');
        lines.push('        break');
        lines.push('else:', `    ${nx}`);
      } else {
        lines.push(`d = len(lb) - 1 - ${x.a}`);
        lines.push('if d >= 0:');
        lines.push('    t = lb[d][0]');
        lines.push('    if lb[d][1]:');
        lines.push('        del lb[d + 1:]');
        lines.push('    else:');
        lines.push('        del lb[d:]');
        lines.push('    pc = t');
        lines.push('else:');
        lines.push('    break');
      }
    } else if (nm === 'return') { lines.push('break'); }
    else if (nm === 'call') {
      const sig = sigs.get(x.a);
      if (!sig) throw new ConvertError('APPEL', `Appel non resolu (index ${x.a}) dans ${name}.`, x.off, name);
      const rev = [...sig.ps].reverse();
      rev.forEach((t, k) => lines.push(`a${k} = st.pop()`));
      const args = sig.ps.map((t, k) => `a${rev.length - 1 - k}`).join(', ');
      if (sig.rs.length) lines.push(`st.append(${sig.name}(${args}))`);
      else lines.push(`${sig.name}(${args})`);
      lines.push(nx);
    } else if (nm === 'unreachable') { lines.push('raise RuntimeError("instruction unreachable atteinte")'); }
    else throw new ConvertError('OPCODE', `Opcode non pris en charge : ${nm} dans ${name}.`, x.off, name);

    body.push(`        ${i === 0 ? 'if' : 'elif'} pc == ${i}:  # ${nm}`);
    lines.forEach(l => body.push('            ' + l));
  });
  body.push('        else:');
  body.push('            break');
  const out = L.concat(body);
  if (results.length) out.push('    if not st:');
  if (results.length) out.push('        raise RuntimeError("aucune valeur de retour")');
  if (results.length) out.push('    return st[-1]');
  return { code: out.join('\n'), linear: false };
}

export function emit(ctx) {
  const { buf, targets, sigs, order, used, diags, maxFn } = ctx;
  const parts = [];
  const stats = { exportees: used.size, traduites: 0, lineaires: 0, automates: 0, stubs: 0 };

  for (const idx of order) {
    if (stats.traduites + stats.stubs >= maxFn)
      throw new ConvertError('LIMITE', `Module trop volumineux : plus de ${maxFn} fonctions à traduire.`);
    const { f, ins, locs } = targets.get(idx);
    const nom = pyIdent(f.name, 'f' + idx);
    const sigRust = `(${f.ps.map(t => PRIM[t]).join(', ')})${f.rs.length ? ' -> ' + PRIM[f.rs[0]] : ''}`;
    try {
      const out = isLinear(ins)
        ? emitLinear(nom, f.ps, f.rs, locs, ins, sigs)
        : emitMachine(nom, f.ps, f.rs, locs, ins, sigs);
      parts.push(`# \`${f.name}\` — source ${sigRust}\n${out.code}`);
      if (out.linear) stats.lineaires++; else stats.automates++;
      stats.traduites++;
    } catch (e) {
      if (!(e instanceof ConvertError)) throw e;
      diags.push({ level: 'warning', code: e.code, fn: f.name, offset: e.offset, message: `${e.message} ${f.name} devient un stub.` });
      const params = f.ps.map((t, k) => `p${k}`).join(', ');
      parts.push(`# \`${f.name}\` — non traduite (${e.code})\ndef ${nom}(${params}):\n    raise RuntimeError("${nom} n'a pas pu etre traduite")`);
      stats.stubs++;
    }
  }

  return {
    code: HEADER + parts.join('\n\n') + '\n',
    lang: 'python',
    stats,
    diagnostics: diags,
  };
}
