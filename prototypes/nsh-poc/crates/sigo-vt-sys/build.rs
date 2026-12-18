use std::path::PathBuf;

fn main() {
    let lib = std::env::var("SIGO_GHOSTTY_VT_LIB").map(PathBuf::from).unwrap_or_else(|_| {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../target/ghostty-vt/zig-out/lib")
    });
    let lib = lib.canonicalize().expect("run prototypes/nsh-poc/scripts/build-ghostty-vt.sh first");
    println!("cargo:rustc-link-search=native={}", lib.display());
    println!("cargo:rustc-link-lib=static=ghostty-vt");
    println!("cargo:rustc-link-lib=dylib=c++");
    println!("cargo:rerun-if-changed={}", lib.join("libghostty-vt.a").display());
}
