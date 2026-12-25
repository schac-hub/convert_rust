#!/usr/bin/env python3
"""Test differentiel v2 : moteur JS (engine.js) vs moteur de reference wasmtime."""
import subprocess, json, random, sys, os, tempfile

PLAT = os.path.dirname(os.path.abspath(__file__))
WASM = os.path.join(PLAT, 'fixtures')

CASES = {
    'demo.wasm': {
        'add': ('i32', 2, lambda r: (r.randint(-10**6, 10**6), r.randint(-10**6, 10**6))),
        'factorielle': ('i32', 1, lambda r: (r.randint(0, 12),)),
        'pgcd': ('i32', 2, lambda r: (r.randint(-500, 500) or 7, r.randint(-500, 500) or 3)),
        'fib': ('i32', 1, lambda r: (r.randint(0, 40),)),
        'max3': ('i32', 3, lambda r: tuple(r.randint(-999, 999) for _ in range(3))),
        'somme_carres': ('i64', 1, lambda r: (r.randint(0, 2000),)),
    },
    'as_demo.wasm': {
        'add': ('i32', 2, lambda r: (r.randint(-10**6, 10**6), r.randint(-10**6, 10**6))),
        'factorielle': ('i32', 1, lambda r: (r.randint(0, 12),)),
        'pgcd': ('i32', 2, lambda r: (r.randint(-500, 500) or 7, r.randint(-500, 500) or 3)),
        'fib': ('i32', 1, lambda r: (r.randint(0, 40),)),
        'max3': ('i32', 3, lambda r: tuple(r.randint(-999, 999) for _ in range(3))),
    },
}

def run(mod, n=200):
    import wasmtime
    eng = wasmtime.Engine(); st = wasmtime.Store(eng)
    inst = wasmtime.Instance(st, wasmtime.Module.from_file(eng, os.path.join(WASM, mod)), [])
    ex = inst.exports(st)
    rnd = random.Random(1234)
    calls, expected = [], []
    for fn, (t, ar, gen) in CASES[mod].items():
        f = ex[fn]
        for _ in range(n):
            args = gen(rnd)
            try:
                v = f(st, *args)
            except Exception:
                continue
            calls.append((fn, args)); expected.append(v)

    rs = subprocess.run(['node', os.path.join(PLAT, 'cli.js'), os.path.join(WASM, mod), 'gen_test.rs'],
                        capture_output=True, text=True)
    if rs.returncode != 0:
        print(f'{mod}: ECHEC MOTEUR {rs.stderr[:300]}'); return 1, 0

    main = ['mod gen_test;', 'use gen_test::*;', 'fn main() {']
    for fn, args in calls:
        main.append(f'    println!("{{}}", {fn}({", ".join(str(a) for a in args)}));')
    main.append('}')
    with open('main_test2.rs', 'w') as fh: fh.write('\n'.join(main))

    r = subprocess.run(['rustc', '--edition', '2021', '-O', '-D', 'warnings',
                        '-o', 'bin_test2', 'main_test2.rs'], capture_output=True, text=True,
                       env={**os.environ, 'PATH': os.path.expanduser('~/.cargo/bin') + ':' + os.environ['PATH']})
    if r.returncode != 0:
        print(f'{mod}: COMPILATION KO')
        print('\n'.join(l for l in r.stderr.splitlines() if 'error' in l or 'warning' in l)[:600])
        return 1, 0

    out = subprocess.run(['./bin_test2'], capture_output=True, text=True).stdout.split()
    got = [int(x) if not x.startswith('-') or x[1:].isdigit() else float(x) for x in out]
    bad = [(calls[i], expected[i], got[i]) for i in range(min(len(expected), len(got)))
           if str(expected[i]) != str(got[i])]
    print(f'{mod:16s} {len(calls)} appels compares | ecarts : {len(bad)}')
    for b in bad[:4]: print('   ', b)
    return 0, len(bad)

if __name__ == '__main__':
    tot = 0
    for m in CASES:
        rc, bad = run(m)
        tot += bad
    print('TOTAL ecarts :', tot)
    sys.exit(1 if tot else 0)
