import { convert, ConvertError } from '../../src/engine.js';
import { assembleWat, WatError } from '../../src/wat.js';

const MAX_OCTETS = 8 * 1024 * 1024;
const VERSION = '2.0.0';
const CIBLES = ['rust', 'python', 'c'];

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

const fail = (code, message, status, extra = {}) =>
  json({ ok: false, error: { code, message, ...extra } }, status);

const LANGAGES = {
  compiles: ['C', 'C++', 'Rust', 'Zig', 'Go (TinyGo)', 'Swift', 'Kotlin', 'Java (TeaVM)', 'C#', 'Dart', 'TypeScript (AssemblyScript)', 'Haskell', 'Fortran', 'Ada'],
  dedies: ['Python (AST directe)'],
  interpretes: ['Ruby', 'PHP', 'Lua'],
};

export async function onRequest(context) {
  const { request } = context;
  const url = new URL(request.url);
  const route = '/' + (context.params.route || []).join('/');

  if (route === '/health')
    return json({ ok: true, service: 'convert_rust', version: VERSION, cibles: CIBLES });

  if (route === '/languages')
    return json({ ok: true, version: VERSION, cibles: CIBLES, ...LANGAGES });

  if (route === '/convert') {
    if (request.method !== 'POST')
      return fail('METHODE', 'Utilisez POST avec le contenu binaire du module .wasm dans le corps.', 405);

    const annonce = Number(request.headers.get('content-length') || 0);
    if (annonce > MAX_OCTETS)
      return fail('TROP_GROS', `Module trop volumineux (${(annonce / 1048576).toFixed(1)} Mo). Limite : 8 Mo.`, 413);

    let buf;
    try {
      buf = new Uint8Array(await request.arrayBuffer());
    } catch {
      return fail('LECTURE', "Le corps de la requête n'a pas pu être lu. Envoyez le binaire brut du .wasm.", 400);
    }
    if (!buf.length) return fail('VIDE', 'Corps vide : envoyez le contenu binaire du module .wasm.', 400);

    // Entrée texte (WAT) : on assemble en binaire avant de convertir
    const ct = (request.headers.get('content-type') || '').toLowerCase();
    if (ct.includes('text/plain') || ct.includes('application/json') || buf[0] === 0x28) {
      const brut = new TextDecoder().decode(buf);
      let texte = brut;
      try { if (brut.trim().startsWith('{')) texte = JSON.parse(brut).wat || ''; } catch { /* texte brut */ }
      try {
        buf = assembleWat(texte);
      } catch (e) {
        if (e instanceof WatError) return fail('WAT', e.message, 422, { ligne: e.line ?? null });
        return fail('WAT', "Le code WAT n'a pas pu être assemblé : " + (e && e.message ? e.message : 'erreur inconnue'), 422);
      }
    }
    if (buf.length > MAX_OCTETS)
      return fail('TROP_GROS', `Module trop volumineux (${(buf.length / 1048576).toFixed(1)} Mo). Limite : 8 Mo.`, 413);

    const cible = (url.searchParams.get('target') || 'rust').toLowerCase();
    if (!CIBLES.includes(cible))
      return fail('CIBLE', `Cible inconnue : « ${cible} ». Cibles disponibles : ${CIBLES.join(', ')}.`, 400);

    try {
      const r = convert(buf, { maxFunctions: 400, target: cible });
      return json({
        ok: true,
        version: VERSION,
        cible: r.lang,
        octets: r.bytes,
        code: r.code,
        rust: r.lang === 'rust' ? r.code : null,
        stats: r.stats,
        diagnostics: r.diagnostics,
      });
    } catch (e) {
      if (e instanceof ConvertError)
        return fail(e.code, e.message, 422, { offset: e.offset ?? null, fn: e.fn ?? null });
      return fail('INTERNE', 'Le convertisseur a rencontré une erreur inattendue : ' + (e && e.message ? e.message : 'inconnue'), 500);
    }
  }

  return fail('ROUTE', `Route inconnue : /api${route}. Disponibles : /api/health, /api/languages, /api/convert.`, 404);
}
