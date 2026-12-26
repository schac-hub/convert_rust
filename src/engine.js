import { ConvertError, parse, decode, PRIM } from './wasm.js';
import * as backendRust from './backends/rust.js';
import * as backendPython from './backends/python.js';
import * as backendC from './backends/c.js';

const KEYWORDS = new Set(('as break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while async await box do final macro override priv typeof unsized virtual yield try abstract become').split(' '));

function ident(s, fallback) {
  let r = String(s || '').replace(/[^A-Za-z0-9_]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
  if (!r) r = fallback;
  if (/^[0-9]/.test(r)) r = 'f_' + r;
  if (KEYWORDS.has(r)) r = r + '_fn';
  return r;
}

const BACKENDS = { rust: backendRust, python: backendPython, c: backendC };

export function convert(buf, opts = {}) {
  const target = String(opts.target || 'rust').toLowerCase();
  const backend = BACKENDS[target];
  if (!backend)
    throw new ConvertError('CIBLE', `Cible inconnue : « ${target} ». Cibles disponibles : ${Object.keys(BACKENDS).join(', ')}.`);
  const maxFn = opts.maxFunctions || 400;
  const diags = [];
  const m = parse(buf);
  const nimp = m.imports.filter(i => i.kind === 'func').length;

  const sigs = new Map();
  const used = new Map();
  for (const e of m.exports) if (e.kind === 0) used.set(e.idx, e.name);
  for (const [idx, nm] of used) {
    if (idx < nimp) throw new ConvertError('IMPORT_EXPORT', `La fonction exportée « ${nm} » vient d'un module importé : elle n'a pas de code à traduire.`);
  }

  const fnOf = idx => {
    const t = m.funcs[idx - nimp];
    if (t === undefined) throw new ConvertError('INDEX', `Référence de fonction hors limites (${idx}).`);
    return m.types[t];
  };

  // noms et signatures
  const nameOf = new Map();
  for (const e of m.exports) if (e.kind === 0) nameOf.set(e.idx, ident(e.name, 'f' + e.idx));
  const all = [];
  for (let idx = nimp; idx < nimp + m.funcs.length; idx++) {
    const ty = fnOf(idx);
    all.push({ idx, ps: ty.ps, rs: ty.rs, name: nameOf.get(idx) || `f_${idx}` });
  }
  for (const f of all) sigs.set(f.idx, f);

  // fermeture des appels
  const targets = new Map();
  const queue = [...used.keys()].sort((a, b) => a - b);
  while (queue.length) {
    const idx = queue.shift();
    if (targets.has(idx)) continue;
    const f = sigs.get(idx);
    if (!f) throw new ConvertError('INDEX', `Fonction ${idx} introuvable.`);
    const { locs, code } = m.codes[idx - nimp] || {};
    if (!code) throw new ConvertError('CODE', `Aucun corps de code pour la fonction ${f.name}.`);
    const ins = decode(code);
    targets.set(idx, { f, ins, locs });
    for (const x of ins) if (x.nm === 'call') {
      if (x.a < nimp) {
        diags.push({ level: 'warning', code: 'APPEL_IMPORTE', fn: f.name, offset: x.off, message: `Appel vers une fonction importée (index ${x.a}) : non traduisible.` });
        continue;
      }
      if (!targets.has(x.a)) queue.push(x.a);
    }
  }

  const order = [...targets.keys()].sort((a, b) => {
    const ea = used.has(a) ? 0 : 1, eb = used.has(b) ? 0 : 1;
    return ea - eb || a - b;
  });
  const ctx = { buf, m, targets, sigs, order, used, diags, maxFn, nimp };
  const out = backend.emit(ctx);
  return { target, code: out.code, rust: target === 'rust' ? out.code : null, lang: out.lang, stats: out.stats, diagnostics: out.diagnostics, bytes: buf.length };
}

export { ConvertError };
