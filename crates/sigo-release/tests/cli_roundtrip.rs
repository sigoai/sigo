use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;

fn temp_dir(prefix: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!("{prefix}-{}-{nanos}", std::process::id()));
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn sigo_release_bin() -> Command {
    Command::new(env!("CARGO_BIN_EXE_sigo-release"))
}

fn create_inputs(root: &Path) -> (PathBuf, PathBuf) {
    let exe = root.join("sigo-bin");
    fs::write(&exe, b"#!/bin/sh\nprintf 'hello-from-sigo\\n'\n").unwrap();
    #[cfg(unix)]
    fs::set_permissions(&exe, fs::Permissions::from_mode(0o755)).unwrap();

    let web = root.join("web-dist");
    fs::create_dir_all(web.join("assets")).unwrap();
    fs::write(
        web.join("index.html"),
        b"<!doctype html><title>Sigo</title>",
    )
    .unwrap();
    fs::write(web.join("assets/main.js"), b"export const ok = true;\n").unwrap();
    (exe, web)
}

#[test]
fn cli_keygen_pack_sign_verify_extract_and_negative_checks() {
    let root = temp_dir("sigo-release-cli");
    let (exe, web) = create_inputs(&root);

    // 1. Keygen
    let keygen = sigo_release_bin().arg("keygen").output().unwrap();
    assert!(
        keygen.status.success(),
        "keygen stderr: {}",
        String::from_utf8_lossy(&keygen.stderr)
    );
    let keys: serde_json::Value = serde_json::from_slice(&keygen.stdout).unwrap();
    let public_key = keys["publicKey"].as_str().unwrap().to_owned();
    let pkcs8_base64 = keys["pkcs8Base64"].as_str().unwrap().to_owned();
    assert_eq!(public_key.len(), 43);

    // 2. Pack
    let archive = root.join("sigo-1.2.3-darwin-arm64.tar.gz");
    let pack = sigo_release_bin()
        .args([
            "pack",
            "--binary",
            exe.to_str().unwrap(),
            "--web-dir",
            web.to_str().unwrap(),
            "--output",
            archive.to_str().unwrap(),
        ])
        .output()
        .unwrap();
    assert!(
        pack.status.success(),
        "pack stderr: {}",
        String::from_utf8_lossy(&pack.stderr)
    );

    // 3. Sign
    let manifest = root.join("manifest.json");
    let published_now = 1_800_000_000u64;
    let sign = sigo_release_bin()
        .args([
            "sign",
            "--version",
            "1.2.3",
            "--ttl-days",
            "30",
            "--now",
            &published_now.to_string(),
            "--output",
            manifest.to_str().unwrap(),
            "--artifact",
            &format!("darwin-arm64={}", archive.display()),
        ])
        .env("SIGO_RUNTIME_SIGNING_KEY", &pkcs8_base64)
        .env("SIGO_RUNTIME_PUBLIC_KEY", &public_key)
        .output()
        .unwrap();
    assert!(
        sign.status.success(),
        "sign stderr: {}",
        String::from_utf8_lossy(&sign.stderr)
    );

    // 4. Verify (valid upgrade from 1.2.2)
    let verify = sigo_release_bin()
        .args([
            "verify",
            "--manifest",
            manifest.to_str().unwrap(),
            "--public-key",
            &public_key,
            "--now",
            &(published_now + 60).to_string(),
            "--installed-version",
            "1.2.2",
            "--archive",
            &format!("darwin-arm64={}", archive.display()),
        ])
        .output()
        .unwrap();
    assert!(
        verify.status.success(),
        "verify stderr: {}",
        String::from_utf8_lossy(&verify.stderr)
    );

    // 5. Negative: expired manifest rejected
    let expired = sigo_release_bin()
        .args([
            "verify",
            "--manifest",
            manifest.to_str().unwrap(),
            "--public-key",
            &public_key,
            "--now",
            &(published_now + 31 * 86_400).to_string(),
        ])
        .output()
        .unwrap();
    assert!(!expired.status.success());
    assert!(
        String::from_utf8_lossy(&expired.stderr).contains("expired"),
        "expected expired error, got: {}",
        String::from_utf8_lossy(&expired.stderr)
    );

    // 6. Negative: downgrade from 1.2.4 -> 1.2.3 rejected
    let downgrade = sigo_release_bin()
        .args([
            "verify",
            "--manifest",
            manifest.to_str().unwrap(),
            "--public-key",
            &public_key,
            "--now",
            &(published_now + 60).to_string(),
            "--installed-version",
            "1.2.4",
        ])
        .output()
        .unwrap();
    assert!(!downgrade.status.success());
    assert!(
        String::from_utf8_lossy(&downgrade.stderr).contains("downgrade"),
        "expected downgrade error, got: {}",
        String::from_utf8_lossy(&downgrade.stderr)
    );

    // 7. Extract verified release
    let dest = root.join("extracted");
    let extract = sigo_release_bin()
        .args([
            "extract",
            "--manifest",
            manifest.to_str().unwrap(),
            "--public-key",
            &public_key,
            "--target",
            "darwin-arm64",
            "--archive",
            archive.to_str().unwrap(),
            "--dest",
            dest.to_str().unwrap(),
            "--now",
            &(published_now + 60).to_string(),
            "--installed-version",
            "1.2.2",
        ])
        .output()
        .unwrap();
    assert!(
        extract.status.success(),
        "extract stderr: {}",
        String::from_utf8_lossy(&extract.stderr)
    );
    assert!(dest.join("sigo").is_file());
    assert!(dest.join("web/index.html").is_file());
    assert!(dest.join("web/assets/main.js").is_file());

    // 8. Negative: tampered archive rejected on extract
    let tampered = root.join("tampered.tar.gz");
    let mut bytes = fs::read(&archive).unwrap();
    bytes[0] ^= 0xff;
    fs::write(&tampered, &bytes).unwrap();
    let dest_bad = root.join("extracted-bad");
    let extract_bad = sigo_release_bin()
        .args([
            "extract",
            "--manifest",
            manifest.to_str().unwrap(),
            "--public-key",
            &public_key,
            "--target",
            "darwin-arm64",
            "--archive",
            tampered.to_str().unwrap(),
            "--dest",
            dest_bad.to_str().unwrap(),
            "--now",
            &(published_now + 60).to_string(),
        ])
        .output()
        .unwrap();
    assert!(!extract_bad.status.success());
    assert!(!dest_bad.exists());

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn cli_reports_usage_and_release_errors_on_stderr() {
    for (args, expected) in [
        (
            &["nope"][..],
            "sigo-release error: unknown subcommand: nope\n",
        ),
        (
            &["verify", "--installed-version", "x"],
            "sigo-release error: invalid semantic version: x\n",
        ),
    ] {
        let output = sigo_release_bin().args(args).output().unwrap();
        assert_eq!(output.status.code(), Some(1));
        let stderr = String::from_utf8(output.stderr).unwrap();
        assert!(stderr.ends_with(expected), "{stderr}");
    }
}
