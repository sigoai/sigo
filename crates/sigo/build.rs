use std::env;
use std::fs;
use std::path::PathBuf;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    println!("cargo:rerun-if-changed=build.rs");

    let profile = env::var("PROFILE").unwrap_or_default();
    let target_os = env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    let target_env = env::var("CARGO_CFG_TARGET_ENV").unwrap_or_default();
    let target_arch = env::var("CARGO_CFG_TARGET_ARCH").unwrap_or_default();

    // Release musl executables build with `panic = "abort"` and `strip = "symbols"`
    // (root Cargo.toml), so the 2+ MiB of DWARF `.eh_frame` / `.eh_frame_hdr` tables
    // emitted by rustc personality hooks and C archives (aws-lc-sys, sqlite3) are unused
    // at runtime. Keep crtbegin/crtend sentinels so startup/fini still link cleanly.
    if profile == "release" && target_os == "linux" && target_env == "musl" {
        let out_dir = PathBuf::from(env::var("OUT_DIR")?);
        let script_path = out_dir.join("discard-eh-frame.ld");
        fs::write(
            &script_path,
            "SECTIONS {\n  /DISCARD/ : {\n    *(EXCLUDE_FILE(*crtbegin*.o *crtend*.o) .eh_frame)\n    *(.eh_frame_hdr)\n  }\n} INSERT AFTER .rodata;\n",
        )?;
        println!("cargo:rustc-link-arg-bin=sigo=-Wl,--no-eh-frame-hdr");
        println!("cargo:rustc-link-arg-bin=sigo=-Wl,-T");
        println!(
            "cargo:rustc-link-arg-bin=sigo=-Wl,{}",
            script_path.display()
        );

        // A static PIE relocates itself at startup. DT_RELR stores the relative relocations as a
        // bitmap (about 11 KiB) instead of 24-byte `.rela.dyn` entries (about 870 KiB). It needs
        // musl 1.2.4 or later, and Rust bundles 1.2.5. x86_64 only: the GNU ld 2.42 of our release
        // runners ignores the option on aarch64.
        if target_arch == "x86_64" {
            println!("cargo:rustc-link-arg-bin=sigo=-Wl,-z,pack-relative-relocs");
        }
    }
    Ok(())
}
