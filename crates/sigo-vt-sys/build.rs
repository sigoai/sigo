use std::env;
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode, Stdio};

fn workspace_root() -> Option<PathBuf> {
    let manifest_dir = PathBuf::from(env::var_os("CARGO_MANIFEST_DIR")?);
    manifest_dir.parent()?.parent().map(Path::to_path_buf)
}

fn resolve_lib_dir(root: &Path, target: &str) -> Result<PathBuf, String> {
    if let Some(override_dir) = env::var_os("SIGO_GHOSTTY_VT_LIB") {
        let dir = PathBuf::from(override_dir);
        let archive = dir.join("libghostty-vt.a");
        if archive.is_file() {
            return dir
                .canonicalize()
                .map_err(|err| format!("failed to canonicalize {}: {err}", dir.display()));
        }
        return Err(format!(
            "SIGO_GHOSTTY_VT_LIB={} does not contain libghostty-vt.a",
            dir.display()
        ));
    }

    let script = root.join("tooling/ghostty/ghostty.ts");
    let node = env::var_os("SIGO_GHOSTTY_NODE").unwrap_or_else(|| "node".into());
    let output = Command::new(&node)
        .arg(&script)
        .arg("--build-native")
        .arg("--target")
        .arg(target)
        .current_dir(root)
        .stdin(Stdio::null())
        .stderr(Stdio::inherit())
        .output()
        .map_err(|err| {
            format!(
                "failed to invoke {} {}: {err}",
                Path::new(&node).display(),
                script.display()
            )
        })?;

    if !output.status.success() {
        return Err(format!(
            "tooling/ghostty/ghostty.ts --build-native --target {target} exited with {}",
            output.status
        ));
    }

    let stdout = String::from_utf8(output.stdout)
        .map_err(|err| format!("ghostty.ts output was not UTF-8: {err}"))?;
    let trimmed = stdout.trim();
    if trimmed.is_empty() {
        return Err("ghostty.ts --build-native returned an empty library path".to_owned());
    }
    let dir = PathBuf::from(trimmed);
    let archive = dir.join("libghostty-vt.a");
    if !archive.is_file() {
        return Err(format!(
            "libghostty-vt.a missing after build at {}",
            archive.display()
        ));
    }
    dir.canonicalize()
        .map_err(|err| format!("failed to canonicalize {}: {err}", dir.display()))
}

#[expect(
    clippy::print_stderr,
    reason = "build script: cargo shows stderr when the build fails, so failure messages go there"
)]
fn main() -> ExitCode {
    println!("cargo:rerun-if-env-changed=SIGO_GHOSTTY_VT_LIB");
    println!("cargo:rerun-if-env-changed=SIGO_GHOSTTY_NODE");
    println!("cargo:rerun-if-env-changed=XDG_CACHE_HOME");
    println!("cargo:rerun-if-env-changed=GHOSTTY_SRC");

    let Some(root) = workspace_root() else {
        eprintln!("sigo-vt-sys: could not determine workspace root from CARGO_MANIFEST_DIR");
        return ExitCode::FAILURE;
    };

    for rel in [
        "tooling/ghostty/ghostty.json",
        "tooling/ghostty/toolchain.ts",
        "tooling/ghostty/pinned-archive.ts",
        "tooling/ghostty/ghostty.ts",
        "tooling/ghostty/patches/search-case-sensitive.patch",
        "tooling/ghostty/patches/wasm-output-cwd.patch",
        "tooling/ghostty/patches/sigo-vt.patch",
        "tooling/ghostty/zig/sigo_vt.zig",
    ] {
        println!("cargo:rerun-if-changed={}", root.join(rel).display());
    }

    let Ok(target) = env::var("TARGET") else {
        eprintln!("sigo-vt-sys: missing TARGET environment variable");
        return ExitCode::FAILURE;
    };

    let lib_dir = match resolve_lib_dir(&root, &target) {
        Ok(dir) => dir,
        Err(err) => {
            eprintln!("sigo-vt-sys: {err}");
            return ExitCode::FAILURE;
        }
    };

    println!("cargo:rustc-link-search=native={}", lib_dir.display());
    println!("cargo:rustc-link-lib=static=ghostty-vt");
    println!(
        "cargo:rerun-if-changed={}",
        lib_dir.join("libghostty-vt.a").display()
    );
    ExitCode::SUCCESS
}
