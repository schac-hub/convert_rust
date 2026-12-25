import { ConvertError, decode, PRIM, VAR } from './wasm.js';

const BIN = {
  'i32.add': ['i32', '+', 6], 'i32.sub': ['i32', '-', 6], 'i32.mul': ['i32', '*', 7],
  'i32.and': ['i32', '&', 5], 'i32.or': ['i32', '|', 3], 'i32.xor': ['i32', '^', 4],
  'i64.add': ['i64', '+', 6], 'i64.sub': ['i64', '-', 6], 'i64.mul': ['i64', '*', 7],
  'i64.and': ['i64', '&', 5], 'i64.or': ['i64', '|', 3], 'i64.xor': ['i64', '^', 4],
  'f64.add': ['f64', '+', 6], 'f64.sub': ['f64', '-', 6], 'f64.mul': ['f64', '*', 7], 'f64.div': ['f64', '/', 7],
};
const DIV = {
  'i32.div_s': 'i32', 'i32.rem_s': 'i32', 'i64.div_s': 'i64', 'i64.rem_s': 'i64',
  'i32.div_u': 'u32', 'i32.rem_u': 'u32', 'i64.div_u': 'u64', 'i64.rem_u': 'u64',
};
const SHIFT = { 'i32.shl': 'i32', 'i32.shr_s': 'i32', 'i32.shr_u': 'i32', 'i64.shl': 'i64', 'i64.shr_s': 'i64', 'i64.shr_u': 'i64' };
const CMP = {
  'i32.eq': 'i32', 'i32.ne': 'i32', 'i32.lt_s': 'i32', 'i32.gt_s': 'i32', 'i32.le_s': 'i32', 'i32.ge_s': 'i32',
  'i32.lt_u': 'u32', 'i32.gt_u': 'u32', 'i32.le_u': 'u32', 'i32.ge_u': 'u32',
  'i64.eq': 'i64', 'i64.ne': 'i64', 'i64.lt_s': 'i64', 'i64.gt_s': 'i64', 'i64.le_s': 'i64', 'i64.ge_s': 'i64',
  'i64.lt_u': 'u64', 'i64.gt_u': 'u64', 'i64.le_u': 'u64', 'i64.ge_u': 'u64',
  'f64.eq': 'f64', 'f64.ne': 'f64', 'f64.lt': 'f64', 'f64.gt': 'f64', 'f64.le': 'f64', 'f64.ge': 'f64',
};
const CMPOP = { eq: '==', ne: '!=', lt: '<', gt: '>', le: '<=', ge: '>=' };
const VBY = { i32: 'I32', i64: 'I64', f64: 'F64' };
const CTRL = new Set(['block', 'loop', 'if', 'else', 'br', 'br_if', 'br_table', 'call_indirect', 'unreachable']);

function isSupported(nm) {
  return nm in BIN || nm in DIV || nm in SHIFT || nm in CMP || nm === 'i32.eqz' || nm === 'i64.eqz' ||
    ['i32.const', 'i64.const', 'f64.const', 'local.get', 'local.set', 'local.tee', 'drop', 'nop',
      'block', 'loop', 'if', 'else', 'end', 'br', 'br_if', 'return', 'call', 'select', 'unreachable'].includes(nm);
}

export function matchBlocks(ins) {
  const ends = {}; const stk = [];
  ins.forEach((x, i) => {
    if (['block', 'loop', 'if'].includes(x.nm)) stk.push(i);
    else if (x.nm === 'end' && stk.length) { const j = stk.pop(); ends[j] = i; ends[i] = j; }
  });
  ins.forEach((x, i) => {
    if (x.nm !== 'else') return;
    for (let j = i - 1; j >= 0; j--)
      if (ins[j].nm === 'if' && (ends[j] ?? 1e9) > i) { ends[i] = ends[j]; break; }
  });
  return ends;
}

// ---------- écriture d'expressions : précédence minimale en parenthèses ----------
const wrap = (e, min) => (e.p < min ? `(${e.s})` : e.s);
const unparen = s => {
  if (!s.startsWith('(') || !s.endsWith(')')) return s;
  let d = 0;
  for (let k = 0; k < s.length; k++) {
    if (s[k] === '(') d++;
    else if (s[k] === ')') { d--; if (d === 0 && k < s.length - 1) return s; }
  }
  return s.slice(1, -1);
};
const lit = (v, t) => ({ s: t === 'f64' ? `${v}` : `${v}${t}`, p: 9, t });

function isLinear(ins) {
  let rets = 0;
  for (let k = 0; k < ins.length; k++) {
    const x = ins[k];
    if (CTRL.has(x.nm)) return false;
    if (x.nm === 'return') {
      rets++;
      if (k !== ins.length - 2 || ins[ins.length - 1].nm !== 'end') return false;
    }
  }
  return rets <= 1;
}

function emitLinear(name, params, results, locs, ins, sigs) {
  const assigned = new Set();
  ins.forEach(x => { if (x.nm === 'local.set' || x.nm === 'local.tee') assigned.add(x.a); });
  const types = [...params, ...locs];
  const st = [];
  const body = [];
  const vn = k => (assigned.has(k) ? `l${k}` : (k < params.length ? `p${k}` : `l${k}`));

  const decl = [];
  for (let k = 0; k < types.length; k++) {
    const t = PRIM[types[k]];
    if (!t) throw new ConvertError('TYPE_LOCAL', `Type de variable locale inconnu (0x${types[k].toString(16)}) dans ${name}.`);
    if (assigned.has(k)) decl.push(`    let mut l${k}: ${t} = ${k < params.length ? 'p' + k : `0${t}`};`);
    else if (k >= params.length) decl.push(`    let l${k}: ${t} = 0${t};`);
  }

  for (const x of ins) {
    const nm = x.nm;
    if (nm === 'end' || nm === 'nop' || nm === 'return') continue;
    if (nm === 'i32.const') st.push(lit(x.a, 'i32'));
    else if (nm === 'i64.const') st.push(lit(x.a, 'i64'));
    else if (nm === 'f64.const') st.push({ s: String(new DataView(x.a.buffer, x.a.byteOffset, 8).getFloat64(0, true)), p: 9, t: 'f64' });
    else if (nm === 'local.get') { const k = x.a; st.push({ s: vn(k), p: 9, t: PRIM[types[k]] }); }
    else if (nm === 'local.set') { const e = st.pop(); if (!e) throw new ConvertError('PILE', `Pile vide sur local.set dans ${name}.`); body.push(`    ${vn(x.a)} = ${unparen(e.s)};`); }
    else if (nm === 'local.tee') { const e = st.pop(); if (!e) throw new ConvertError('PILE', `Pile vide sur local.tee dans ${name}.`); body.push(`    ${vn(x.a)} = ${unparen(e.s)};`); st.push({ s: vn(x.a), p: 9, t: e.t }); }
    else if (nm === 'drop') st.pop();
    else if (nm in BIN) {
      const [t, op, p] = BIN[nm]; const b = st.pop(), a = st.pop();
      if (!a || !b) throw new ConvertError('PILE', `Pile vide sur ${nm} dans ${name}.`);
      st.push({ s: `${wrap(a, p)} ${op} ${wrap(b, p + 1)}`, p, t });
    } else if (nm in DIV) {
      const cast = DIV[nm]; const b = st.pop(), a = st.pop();
      if (!a || !b) throw new ConvertError('PILE', `Pile vide sur ${nm} dans ${name}.`);
      const op = nm.includes('rem') ? '%' : '/';
      if (cast === 'u32' || cast === 'u64')
        st.push({ s: `((${a.s} as ${cast}) ${op} (${b.s} as ${cast})) as ${cast === 'u32' ? 'i32' : 'i64'}`, p: 8, t: cast === 'u32' ? 'i32' : 'i64' });
      else st.push({ s: `${wrap(a, 7)} ${op} ${wrap(b, 8)}`, p: 7, t: cast });
    } else if (nm in SHIFT) {
      const t = SHIFT[nm]; const b = st.pop(), a = st.pop();
      const f = nm.endsWith('shr_u') ? 'wrapping_shr' : nm.endsWith('shr_s') ? 'wrapping_shr' : 'wrapping_shl';
      st.push({ s: `${wrap(a, 9)}.${f}(${b.s} as u32)`, p: 9, t });
    } else if (nm in CMP) {
      const cast = CMP[nm]; const b = st.pop(), a = st.pop();
      const op = CMPOP[nm.split('.').pop().replace(/_s|_u/, '')];
      const u = cast === 'u32' || cast === 'u64';
      const ea = u ? `(${a.s} as ${cast})` : a.s, eb = u ? `(${b.s} as ${cast})` : b.s;
      st.push({ s: `((${ea} ${op} ${eb}) as i32)`, p: 8, t: 'i32' });
    } else if (nm === 'i32.eqz' || nm === 'i64.eqz') {
      const a = st.pop();
      st.push({ s: `((${a.s} == 0) as i32)`, p: 8, t: 'i32' });
    } else if (nm === 'select') {
      const c = st.pop(), b = st.pop(), a = st.pop();
      st.push({ s: `(if ${c.s} != 0 { ${a.s} } else { ${b.s} })`, p: 8, t: a.t });
    } else if (nm === 'call') {
      const sig = sigs.get(x.a);
      if (!sig) throw new ConvertError('APPEL', `Appel vers une fonction non résolue (index ${x.a}) dans ${name}.`, x.off, name);
      const args = sig.ps.map(() => st.pop()).reverse();
      if (args.some(a => !a)) throw new ConvertError('PILE', `Arguments manquants sur call dans ${name}.`);
      const ret = sig.rs.length ? PRIM[sig.rs[0]] : '()';
      st.push({ s: `${sig.name}(${args.map(a => a.s).join(', ')})`, p: 9, t: ret === '()' ? 'i32' : ret });
    } else {
      throw new ConvertError('OPCODE', `Opcode non pris en charge : ${nm} dans ${name}.`, x.off, name);
    }
  }

  const ret = results.length ? PRIM[results[0]] : null;
  const tail = st.length ? st[st.length - 1].s : null;
  if (ret && !tail) throw new ConvertError('SORTIE', `${name} doit renvoyer ${ret} mais la pile est vide à la fin.`);
  const lines = [];
  lines.push(`pub fn ${name}(${params.map((t, k) => `p${k}: ${PRIM[t]}`).join(', ')})${ret ? ' -> ' + ret : ''} {`);
  decl.forEach(d => lines.push(d));
  body.forEach(b => lines.push(b));
  if (ret) lines.push(`    ${unparen(tail)}`);
  lines.push('}');
  return { code: lines.join('\n'), linear: true };
}

function emitMachine(name, params, results, locs, ins, sigs) {
  const ends = matchBlocks(ins);
  const types = [...params, ...locs];
  const L = [];
  const ret = results.length ? PRIM[results[0]] : '()';
  const sig = params.map((t, k) => `p${k}: ${PRIM[t]}`).join(', ');
  L.push(`pub fn ${name}(${sig})${results.length ? ' -> ' + ret : ''} {`);
  L.push('    let mut pc: usize = 0;');
  L.push('    loop {');
  L.push('        match pc {');
  const nx = k => `pc = ${k};`;

  const pop = (t, v) => {
    if (!(t in VBY)) throw new ConvertError('TYPE', `Type ${t} non pris en charge dans ${name}.`);
    return `let ${v} = match st.pop() { Some(V::${VBY[t]}(x)) => x, _ => panic!("Vers-Rust : pile invalide sur ${name}") };`;
  };

  ins.forEach((x, i) => {
    const nm = x.nm;
    const lines = [];
    if (nm === 'end') { lines.push('lb.pop();', nx(i + 1)); }
    else if (nm === 'nop') { lines.push(nx(i + 1)); }
    else if (nm === 'i32.const') { lines.push(`st.push(V::I32(${x.a}));`, nx(i + 1)); }
    else if (nm === 'i64.const') { lines.push(`st.push(V::I64(${x.a}));`, nx(i + 1)); }
    else if (nm === 'f64.const') { lines.push(`st.push(V::F64(${Number(new DataView(x.a.buffer, x.a.byteOffset, 8).getFloat64(0, true))}));`, nx(i + 1)); }
    else if (nm === 'local.get') { lines.push(`st.push(loc[${x.a}]);`, nx(i + 1)); }
    else if (nm === 'local.set') { lines.push('loc[' + x.a + '] = st.pop().unwrap();', nx(i + 1)); }
    else if (nm === 'local.tee') { lines.push(`loc[${x.a}] = *st.last().unwrap();`, nx(i + 1)); }
    else if (nm === 'drop') { lines.push('st.pop();', nx(i + 1)); }
    else if (nm === 'select') {
      lines.push(pop('i32', 'c'), 'let vb = st.pop().unwrap();', 'let va = st.pop().unwrap();',
        'st.push(if c != 0 { va } else { vb });', nx(i + 1));
    } else if (nm in BIN || nm in DIV || nm in SHIFT || nm in CMP) {
      const t = (BIN[nm] || [null])[0] || DIV[nm] || SHIFT[nm] || (CMP[nm] === 'u32' ? 'i32' : CMP[nm] === 'u64' ? 'i64' : CMP[nm]);
      const tt = t === 'u32' ? 'i32' : t === 'u64' ? 'i64' : t;
      lines.push(pop(tt, 'b'), pop(tt, 'a'));
      if (nm in BIN) { const op = BIN[nm][1]; lines.push(`st.push(V::${VBY[tt]}(a ${op} b));`); }
      else if (nm in DIV) {
        const cast = DIV[nm], op = nm.includes('rem') ? '%' : '/';
        if (cast === 'u32' || cast === 'u64') lines.push(`st.push(V::${VBY[tt]}(((a as ${cast}) ${op} (b as ${cast})) as ${tt}));`);
        else lines.push(`st.push(V::${VBY[tt]}(a ${op} b));`);
      } else if (nm in SHIFT) {
        const f = nm.endsWith('shr_u') || nm.endsWith('shr_s') ? 'wrapping_shr' : 'wrapping_shl';
        lines.push(`st.push(V::${VBY[tt]}(a.${f}(b as u32)));`);
      } else {
        const cast = CMP[nm], op = CMPOP[nm.split('.').pop().replace(/_s|_u/, '')];
        const u = cast === 'u32' || cast === 'u64';
        lines.push(`st.push(V::I32(if ${u ? `(a as ${cast})` : 'a'} ${op} ${u ? `(b as ${cast})` : 'b'} { 1 } else { 0 }));`);
      }
      lines.push(nx(i + 1));
    } else if (nm === 'i32.eqz' || nm === 'i64.eqz') {
      const tt = nm === 'i32.eqz' ? 'i32' : 'i64';
      lines.push(pop(tt, 'a'), 'st.push(V::I32(if a == 0 { 1 } else { 0 }));', nx(i + 1));
    } else if (nm === 'block') { lines.push(`lb.push((${ends[i] + 1}, false));`, nx(i + 1)); }
    else if (nm === 'loop') { lines.push(`lb.push((${i + 1}, true));`, nx(i + 1)); }
    else if (nm === 'if') {
      const els = (() => { for (let k = i + 1; k < ends[i]; k++) if (ins[k].nm === 'else') return k; return -1; })();
      lines.push(pop('i32', 'c'), `lb.push((${ends[i] + 1}, false));`,
        `pc = if c != 0 { ${i + 1} } else { ${els >= 0 ? els + 1 : ends[i]} };`);
    } else if (nm === 'else') { lines.push('lb.pop();', nx(ends[i] + 1)); }
    else if (nm === 'br' || nm === 'br_if') {
      if (nm === 'br_if') lines.push(pop('i32', 'c'));
      lines.push('{', `    let d = lb.len() - 1 - ${x.a};`, '    if d < lb.len() {',
        '        let (t, is_loop) = lb[d];', '        lb.truncate(if is_loop { d + 1 } else { d });',
        '        pc = t;', '    } else { pc = usize::MAX; }', '}');
      lines.push(nm === 'br_if' ? `if c == 0 { ${nx(i + 1)} }` : '');
    } else if (nm === 'return') { lines.push('break;'); }
    else if (nm === 'call') {
      const sig = sigs.get(x.a);
      if (!sig) throw new ConvertError('APPEL', `Appel vers une fonction non résolue (index ${x.a}) dans ${name}.`, x.off, name);
      const rev = [...sig.ps].reverse();
      rev.forEach((t, k) => lines.push(pop(t, 'a' + k)));
      const args = sig.ps.map((t, k) => 'a' + (rev.length - 1 - k)).join(', ');
      if (sig.rs.length) {
        lines.push(`let r = ${sig.name}(${args});`, `st.push(V::${VAR[sig.rs[0]]}(r));`);
      } else lines.push(`${sig.name}(${args});`);
      lines.push(nx(i + 1));
    } else if (nm === 'unreachable') { lines.push('panic!("Vers-Rust : instruction unreachable atteinte");'); }
    else throw new ConvertError('OPCODE', `Opcode non pris en charge : ${nm} dans ${name}.`, x.off, name);

    L.push(`            ${i} => { // ${nm}`);
    lines.filter(s => s !== '').forEach(s => L.push('                ' + s));
    L.push('            }');
  });
  L.push('            _ => break,');
  L.push('        }');
  L.push('    }');
  // declarations utiles seulement (sortie sans avertissement)
  const corps = L.slice(2).join('\n');
  const usesSt = /(^|[^A-Za-z0-9_])st[.\[]/.test(corps) || results.length > 0;
  const usesLb = /(^|[^A-Za-z0-9_])lb[.\[]/.test(corps);
  const usesLoc = /(^|[^A-Za-z0-9_])loc\[/.test(corps);
  const decls = [];
  if (usesSt) decls.push('    let mut st: Vec<V> = Vec::with_capacity(8);');
  if (usesLoc) {
    decls.push(`    let mut loc: [V; ${types.length}] = [${types.map(t => `V::${VAR[t]}(0)`).join(', ')}];`);
    params.forEach((t, k) => decls.push(`    loc[${k}] = V::${VAR[t]}(p${k});`));
  }
  if (usesLb) decls.push('    let mut lb: Vec<(usize, bool)> = Vec::new();');
  if (!usesLoc && params.length) L[0] = L[0].replace(/\bp(\d+):/g, '_p$1:');
  L.splice(1, 0, ...decls);
  if (results.length) {
    L.push(`    match st.pop() {`);
    L.push(`        Some(V::${VAR[results[0]]}(x)) => x,`);
    L.push(`        _ => panic!("Vers-Rust : aucune valeur de retour sur ${name}"),`);
    L.push('    }');
  }
  L.push('}');
  return { code: L.join('\n'), linear: false };
}

export { emitLinear, emitMachine, isSupported, isLinear, BIN, DIV, SHIFT, CMP };
