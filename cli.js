import fs from 'node:fs';
import { convert, ConvertError } from './src/engine.js';

const args = process.argv.slice(2);
const inp = args.find(a => !a.startsWith('--'));
const targetArg = args.find(a => a.startsWith('--target='));
const target = targetArg ? targetArg.split('=')[1] : 'rust';
const outp = args.filter(a => !a.startsWith('--'))[1] || `sortie.${target === 'python' ? 'py' : target === 'c' ? 'c' : 'rs'}`;

if (!inp) { console.error('usage: node cli.js module.wasm [sortie] [--target=rust|python]'); process.exit(2); }
try {
  const buf = new Uint8Array(fs.readFileSync(inp));
  const r = convert(buf, { target });
  fs.writeFileSync(outp, r.code);
  console.log(JSON.stringify({ ok: true, cible: r.lang, fichier: outp, ...r.stats, diagnostics: r.diagnostics.length }));
} catch (e) {
  if (e instanceof ConvertError) {
    console.error(JSON.stringify({ ok: false, code: e.code, message: e.message, offset: e.offset, fn: e.fn }));
    process.exit(1);
  }
  throw e;
}
