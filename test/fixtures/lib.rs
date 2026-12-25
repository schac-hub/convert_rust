#[no_mangle]
pub extern "C" fn add(a: i32, b: i32) -> i32 { a + b }

#[no_mangle]
pub extern "C" fn factorielle(n: i32) -> i32 {
    let mut r: i32 = 1;
    let mut i: i32 = 1;
    while i <= n { r = r * i; i = i + 1; }
    r
}

#[no_mangle]
pub extern "C" fn pgcd(mut a: i32, mut b: i32) -> i32 {
    while b != 0 { let t = b; b = a % b; a = t; }
    a
}

#[no_mangle]
pub extern "C" fn fib(n: i32) -> i32 {
    let mut a: i32 = 0;
    let mut b: i32 = 1;
    let mut i: i32 = 0;
    while i < n { let t = a + b; a = b; b = t; i = i + 1; }
    a
}

#[no_mangle]
pub extern "C" fn somme_carres(n: i64) -> i64 {
    let mut s: i64 = 0;
    let mut i: i64 = 1;
    while i <= n { s = s + i * i; i = i + 1; }
    s
}

#[no_mangle]
pub extern "C" fn max3(a: i32, b: i32, c: i32) -> i32 {
    let mut m = a;
    if b > m { m = b; }
    if c > m { m = c; }
    m
}
