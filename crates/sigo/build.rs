use std::env;
use std::fs;
use std::path::PathBuf;

fn main() {
    println!("cargo:rerun-if-changed=build.rs");

    let profile = env::var("PROFILE").unwrap_or_default();
    let target_os = env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    let target_env = env::var("CARGO_CFG_TARGET_ENV").unwrap_or_default();

    // Release musl executables build with `panic = "abort"` and `strip = "symbols"`
    // (root Cargo.toml), so the 2+ MiB of DWARF `.eh_frame` / `.eh_frame_hdr` tables
    // emitted by rustc personality hooks and C archives (aws-lc-sys, sqlite3) are unused
    // at runtime. Keep crtbegin/crtend sentinels so startup/fini still link cleanly.
    if profile == "release" && target_os == "linux" && target_env == "musl" {
        let out_dir = PathBuf::from(env::var_os("OUT_DIR").expect("OUT_DIR must be set"));
        let script_path = out_dir.join("discard-eh-frame.ld");
        fs::write(
            &script_path,
            "SECTIONS {\n  /DISCARD/ : {\n    *(EXCLUDE_FILE(*crtbegin*.o *crtend*.o) .eh_frame)\n    *(.eh_frame_hdr)\n  }\n} INSERT AFTER .rodata;\n",
        )
        .expect("failed to write linker script");
        println!("cargo:rustc-link-arg-bin=sigo=-Wl,--no-eh-frame-hdr");
        println!("cargo:rustc-link-arg-bin=sigo=-Wl,-T");
        println!(
            "cargo:rustc-link-arg-bin=sigo=-Wl,{}",
            script_path.display()
        );
    }
}
