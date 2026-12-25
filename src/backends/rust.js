import { ConvertError, PRIM } from '../wasm.js';
import { emitLinear, emitMachine, isLinear, isSupported } from '../emit.js';

// Backend Rust : comportement identique, style non idiomatique (etage 1).
export function emit(ctx) {
  const { buf, targets, sigs, order, used, diags, maxFn } = ctx;
  const parts = [];
  const stats = { exportees: used.size, traduites: 0, lineaires: 0, automates: 0, stubs: 0 };

  for (const idx of order) {
    if (stats.traduites + stats.stubs >= maxFn)
      throw new ConvertError('LIMITE', `Module trop volumineux : plus de ${maxFn} fonctions à traduire.`);
    const { f, ins, locs } = targets.get(idx);
    const ok = ins.every(x => isSupported(x.nm));
    if (!ok) {
      const bad = ins.find(x => !isSupported(x.nm));
      diags.push({ level: 'warning', code: 'OPCODE_NON_TRADUIT', fn: f.name, offset: bad.off, message: `Instruction « ${bad.nm} » non traduite : ${f.name} devient un stub divergent. Le module compile, mais tout appel à cette fonction panique à l'exécution.` });
      const sig = f.ps.map((t, k) => `_p${k}: ${PRIM[t]}`).join(', ');
      const ret = f.rs.length ? ` -> ${PRIM[f.rs[0]]}` : '';
      parts.push(`/// \`${f.name}\` — non traduite (instruction ${bad.nm}).\npub fn ${f.name}(${sig})${ret} {\n    panic!("Vers-Rust : ${f.name} n'a pas pu être traduite (${bad.nm})")\n}`);
      stats.stubs++;
      continue;
    }
    try {
      const out = isLinear(ins)
        ? emitLinear(f.name, f.ps, f.rs, locs, ins, sigs)
        : emitMachine(f.name, f.ps, f.rs, locs, ins, sigs);
      const sig = `(${f.ps.map(t => PRIM[t]).join(', ')})${f.rs.length ? ' -> ' + PRIM[f.rs[0]] : ''}`;
      parts.push(`/// \`${f.name}\` — export était ${sig}\n${out.code}`);
      if (out.linear) stats.lineaires++; else stats.automates++;
      stats.traduites++;
    } catch (err) {
      if (!(err instanceof ConvertError)) throw err;
      diags.push({ level: 'warning', code: err.code, fn: f.name, offset: err.offset, message: `${err.message} ${f.name} devient un stub divergent.` });
      const sig = f.ps.map((t, k) => `_p${k}: ${PRIM[t]}`).join(', ');
      const ret = f.rs.length ? ` -> ${PRIM[f.rs[0]]}` : '';
      parts.push(`/// \`${f.name}\` — non traduite (${err.code}).\npub fn ${f.name}(${sig})${ret} {\n    panic!("Vers-Rust : ${f.name} n'a pas pu être traduite")\n}`);
      stats.stubs++;
    }
  }

  const code = parts.join('\n\n');
  const variantes = ['I32', 'I64', 'F64'].filter(v => code.includes('V::' + v));
  const needV = variantes.length > 0;
  const head = [
    '// Fichier généré par Vers-Rust 2.0 — traduction WebAssembly vers Rust.',
    `// Source : module de ${buf.length} octets, ${stats.exportees} fonction(s) exportée(s).`,
    '// Étage 1 : comportement identique à l\'original, style volontairement non idiomatique.',
    '// Les fonctions marquées « non traduite » compilent mais paniquent si elles sont appelées.',
    '#![allow(dead_code)]',
    '',
  ];
  if (needV) {
    const corps = variantes.map(v => ({ I32: 'I32(i32)', I64: 'I64(i64)', F64: 'F64(f64)' })[v]).join(', ');
    head.push('#[derive(Clone, Copy, Debug)]', `pub enum V { ${corps} }`, '');
  }

  const code_out = head.join('\n') + code + '\n';
  return { code: code_out, lang: 'rust', stats, diagnostics: diags };
}

