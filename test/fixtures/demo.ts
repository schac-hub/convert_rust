export function add(a: i32, b: i32): i32 { return a + b; }

export function factorielle(n: i32): i32 {
  let r: i32 = 1;
  let i: i32 = 1;
  while (i <= n) { r = r * i; i = i + 1; }
  return r;
}

export function pgcd(a0: i32, b0: i32): i32 {
  let a: i32 = a0;
  let b: i32 = b0;
  while (b != 0) { let t: i32 = b; b = a % b; a = t; }
  return a;
}

export function fib(n: i32): i32 {
  let a: i32 = 0;
  let b: i32 = 1;
  let i: i32 = 0;
  while (i < n) { let t: i32 = a + b; a = b; b = t; i = i + 1; }
  return a;
}

export function max3(a: i32, b: i32, c: i32): i32 {
  let m: i32 = a;
  if (b > m) { m = b; }
  if (c > m) { m = c; }
  return m;
}
