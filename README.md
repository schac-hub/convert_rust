# convert_rust

Convertisseur inter-langages, avec Rust comme première cible.

Tout programme compilé en **WebAssembly** entre dans un format intermédiaire commun, puis ressort dans le langage de votre choix. Aujourd'hui : **Rust** et **Python**. Les constructions non traduisibles sont signalées explicitement, jamais devinées.

## Ce qui est vérifié

| Backend | Preuve | Résultat |
|---|---|---|
| Rust | 2 200 appels comparés au moteur de référence wasmtime, modules issus de rustc et d'AssemblyScript | 0 écart, compilation `-D warnings` sans avertissement |
| Python | 2 195 appels comparés au même moteur de référence | 0 écart |

Les deux modules de test proviennent de deux langages sources différents (Rust et TypeScript), ce qui valide la chaîne inter-langages et pas seulement un cas isolé.

## Architecture

```
source (C, Rust, Go, Zig, TS…)  ──compilateur──▶  .wasm
                                                   │
                                          src/wasm.js      lecture du binaire, diagnostic d'erreur
                                                   │
                                          src/engine.js    IR commun : fonctions, instructions, appels
                                                   │
                        ┌──────────────────────────┴──────────────────────────┐
                 src/backends/rust.js                              src/backends/python.js
```

Ajouter une cible, c'est ajouter un fichier dans `src/backends/` qui expose `emit(ctx)` et renvoie `{ code, lang, stats, diagnostics }`.

## Utilisation

```bash
node cli.js module.wasm sortie.rs                     # Rust
node cli.js module.wasm sortie.py --target=python     # Python
```

Service HTTP :

```bash
curl -X POST --data-binary @module.wasm \
  "https://convert-rust.<compte>.workers.dev/api/convert?target=rust"
```

Réponse : `{ ok, cible, code, stats, diagnostics }`. En cas d'erreur : `{ ok: false, error: { code, message, offset, fn } }`.

## Langages sources

**Via WebAssembly** : C, C++, Rust, Zig, Go (TinyGo), Swift, Kotlin, Java (TeaVM), C#, Dart, TypeScript (AssemblyScript), Haskell, Fortran, Ada.

**Front-end dédié** : Python (arbre syntaxique).

**À faire** : Ruby, PHP, Lua, dont la version WebAssembly embarque un interpréteur.

Produire un `.wasm` :

```bash
rustc --target wasm32-unknown-unknown --crate-type cdylib -O -o module.wasm lib.rs
clang --target=wasm32 -nostdlib -Wl,--no-entry -o module.wasm prog.c
zig build-lib -target wasm32-freestanding -dynamic -OReleaseFast prog.zig
tinygo build -target=wasm -o module.wasm prog.go
asc prog.ts -o module.wasm --optimize
```

## Erreurs traitées

Signature `\0asm` absente, version non prise en charge, fichier tronqué, LEB128 malformé, section incohérente, module sans export, appel non résolu, opcode hors sous-ensemble, pile invalide, module trop volumineux (8 Mo), cible inconnue, corps vide, mauvaise méthode HTTP. Chaque message est en français, avec l'offset et la fonction concernée.

## Limites assumées

L'étage 1 garantit le **comportement**, pas le style. Une fonction à flux de contrôle devient un automate d'états ; une fonction linéaire devient une expression directe. L'étage 2, la stylisation idiomatique, reste à écrire.

La mémoire linéaire, les allocations et les appels indirects ne sont pas traduits : les fonctions concernées deviennent des stubs divergents, signalés dans `diagnostics`.

## Tests

```bash
python3 test/diff2.py          # backends Rust et Python contre wasmtime
```

Nécessite `wasmtime` (pip), `rustc` et `node`.
