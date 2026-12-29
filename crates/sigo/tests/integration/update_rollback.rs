#![cfg(unix)]

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Write;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use flate2::Compression;
use flate2::write::GzEncoder;
use rusqlite::Connection;
use sigo_cli::daemon_rpc::CliDaemonClient;
use sigo_environment_store::EnvironmentStore;
use sigo_host_state::{STARTUP_HEALTH_FILE, StartupHealth, read_startup_health, runtime_store_dir};
use sigo_platform::process::{Signal, signal_process};
use sigo_records::records::{
    ClientInstanceId, ControlOwner, DownstreamRecord, InputReceiptResult, MountMode, RecordDecoder,
    TerminalGrid, TerminalReference, TerminalResumeCursor, UpstreamRecord, encode_upstream,
};
use sigo_release::{
    MANIFEST_SCHEMA_VERSION, PackOptions, ReleaseArtifact, ReleaseKeyPair, ReleaseManifest,
    TargetArch, TargetPlatform, format_rfc3339_utc, now_unix_secs, pack_release_archive,
    sign_manifest,
};
use sigo_store::read_instance_holder;
use sigo_updater::INTERNAL_MIGRATE_ARGUMENT;
use tar::{Builder, EntryType, Header};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use uuid::Uuid;

struct TempDirGuard(PathBuf);

impl TempDirGuard {
    fn new(prefix: &str) -> Self {
        let dir = PathBuf::from(format!(
            "/tmp/{prefix}-{}",
            &Uuid::new_v4().simple().to_string()[..12]
        ));
        fs::create_dir_all(&dir).expect("create temp dir");
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).expect("chmod temp dir");
        Self(dir)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn sigo_exe() -> PathBuf {
    PathBuf::from(env!("CARGO_BIN_EXE_sigo"))
}

fn write_executable_script(path: &Path, body: &str) {
    fs::write(path, body).expect("write script");
    fs::set_permissions(path, fs::Permissions::from_mode(0o700)).expect("chmod script");
}

fn create_private_dir(path: &Path) {
    fs::create_dir_all(path).expect("create dir");
    fs::set_permissions(path, fs::Permissions::from_mode(0o700)).expect("chmod 0700");
}

fn prepare_store_v100(home: &Path, wrapper_exe: &Path) -> PathBuf {
    let store = runtime_store_dir(home);
    if let Some(parent) = store.parent() {
        create_private_dir(parent);
    }
    create_private_dir(&store);
    create_private_dir(&store.join("versions"));
    create_private_dir(&store.join("versions/1.0.0"));
    let target_exe = store.join("versions/1.0.0/sigo");
    fs::copy(wrapper_exe, &target_exe).expect("copy v1.0.0 wrapper");
    fs::set_permissions(&target_exe, fs::Permissions::from_mode(0o700)).expect("chmod v1.0.0");
    std::os::unix::fs::symlink("versions/1.0.0", store.join("current")).expect("symlink current");
    store
}

fn make_versioned_sigo_wrapper(path: &Path, version: &str) {
    let real = sigo_exe();
    let script = format!(
        "#!/bin/sh\nexport SIGO_RUNTIME_RELEASE_VERSION=\"{version}\"\nexec \"{}\" \"$@\"\n",
        real.display()
    );
    write_executable_script(path, &script);
}

fn make_web_dir(root: &Path, version: &str) -> PathBuf {
    let web = root.join(format!("web-{version}"));
    fs::create_dir_all(&web).expect("create web dir");
    fs::write(
        web.join("index.html"),
        format!("<!doctype html><html><body>Sigo {version}</body></html>"),
    )
    .expect("write index.html");
    web
}

fn pack_and_sign_release(
    root: &Path,
    version: &str,
    exe_path: &Path,
    web_dir: &Path,
    keypair: &ReleaseKeyPair,
    published_secs: u64,
    expires_secs: u64,
) -> (Vec<u8>, String, String) {
    let platform = TargetPlatform::current().unwrap();
    let arch = TargetArch::current().unwrap();
    let filename = format!("sigo-{version}-{platform}-{arch}.tar.gz");
    let archive_path = root.join(&filename);
    let packed = pack_release_archive(&PackOptions {
        executable_path: exe_path.to_path_buf(),
        web_assets_dir: web_dir.to_path_buf(),
        output_path: archive_path.clone(),
    })
    .expect("pack release archive");

    let artifact = ReleaseArtifact {
        platform,
        arch,
        filename: filename.clone(),
        format: "tar.gz".to_owned(),
        bytes: packed.bytes,
        sha256: packed.sha256,
    };
    let manifest = ReleaseManifest {
        schema_version: MANIFEST_SCHEMA_VERSION,
        version: version.to_owned(),
        published_at: format_rfc3339_utc(published_secs),
        expires_at: format_rfc3339_utc(expires_secs),
        artifacts: vec![artifact],
    };
    let envelope = sign_manifest(&manifest, keypair).expect("sign manifest");
    let manifest_json = serde_json::to_string(&envelope).expect("encode envelope");
    let archive_bytes = fs::read(&archive_path).expect("read archive bytes");
    let download_path = format!("/cli/releases/{version}/{filename}");
    (archive_bytes, download_path, manifest_json)
}

struct MockFeedServer {
    origin: String,
    routes: Arc<Mutex<HashMap<String, Vec<u8>>>>,
    task: tokio::task::JoinHandle<()>,
}

impl MockFeedServer {
    async fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind mock feed");
        let addr = listener.local_addr().expect("local addr");
        let routes = Arc::new(Mutex::new(HashMap::<String, Vec<u8>>::new()));
        let routes_bg = Arc::clone(&routes);

        let task = tokio::spawn(async move {
            loop {
                let Ok((mut sock, _)) = listener.accept().await else {
                    break;
                };
                let routes = Arc::clone(&routes_bg);
                tokio::spawn(async move {
                    let mut buf = [0u8; 4096];
                    let Ok(n) = sock.read(&mut buf).await else {
                        return;
                    };
                    if n == 0 {
                        return;
                    }
                    let req = String::from_utf8_lossy(&buf[..n]);
                    let path = req
                        .lines()
                        .next()
                        .and_then(|l| l.split_whitespace().nth(1))
                        .unwrap_or("/");
                    let body = routes.lock().expect("routes lock").get(path).cloned();
                    match body {
                        Some(bytes) => {
                            let header = format!(
                                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                                bytes.len()
                            );
                            let _ = sock.write_all(header.as_bytes()).await;
                            let _ = sock.write_all(&bytes).await;
                        }
                        None => {
                            let _ = sock
                                .write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                                .await;
                        }
                    }
                    let _ = sock.shutdown().await;
                });
            }
        });

        Self {
            origin: format!("http://127.0.0.1:{}", addr.port()),
            routes,
            task,
        }
    }

    fn set_release(&self, manifest_json: &str, download_path: &str, archive_bytes: Vec<u8>) {
        let mut map = self.routes.lock().expect("routes lock");
        map.insert(
            "/cli/latest.json".to_owned(),
            manifest_json.as_bytes().to_vec(),
        );
        map.insert(download_path.to_owned(), archive_bytes);
    }
}

impl Drop for MockFeedServer {
    fn drop(&mut self) {
        self.task.abort();
    }
}

fn find_hc_binary() -> Option<PathBuf> {
    if let Ok(explicit) = std::env::var("SIGO_TEST_HC") {
        let p = PathBuf::from(explicit);
        if p.is_file() {
            return Some(p);
        }
    }
    if let Ok(path_var) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let candidate = dir.join("hc");
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    if let Ok(home) = std::env::var("HOME") {
        let fallback = PathBuf::from(home).join(".local/bin/hc");
        if fallback.is_file() {
            return Some(fallback);
        }
    }
    None
}

struct IsolatedHc {
    hc_bin: PathBuf,
    home: PathBuf,
    socket_path: PathBuf,
}

impl IsolatedHc {
    fn start(root: &Path) -> Option<Self> {
        let hc_bin = find_hc_binary()?;
        let home = root.join("hc-home");
        fs::create_dir_all(&home).ok()?;
        let socket_path = home.join("herdr.sock");
        let status = Command::new(&hc_bin)
            .args(["server", "start"])
            .env("HOME", &home)
            .env("HC_SOCKET", &socket_path)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .ok()?;
        if !status.success() {
            return None;
        }
        let deadline = Instant::now() + Duration::from_secs(5);
        while !socket_path.exists() && Instant::now() < deadline {
            std::thread::yield_now();
        }
        socket_path.exists().then_some(Self {
            hc_bin,
            home,
            socket_path,
        })
    }

    fn run_bg(&self, name: &str, args: &[&str]) {
        let status = Command::new(&self.hc_bin)
            .args([
                "run",
                "--bg",
                "--no-parent",
                "--no-notify",
                "--name",
                name,
                "--",
            ])
            .args(args)
            .env("HOME", &self.home)
            .env("HC_SOCKET", &self.socket_path)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .expect("spawn hc bg terminal");
        assert!(status.success(), "hc run --bg failed for {name}");
    }
}

impl Drop for IsolatedHc {
    fn drop(&mut self) {
        let _ = Command::new(&self.hc_bin)
            .args(["server", "stop"])
            .env("HOME", &self.home)
            .env("HC_SOCKET", &self.socket_path)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
}

fn stop_daemon_in_state_dir(state_dir: &Path) {
    if let Ok(Some(holder)) = read_instance_holder(state_dir, false) {
        let _ = signal_process(holder.pid, Signal::Terminate);
        let deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < deadline {
            if read_instance_holder(state_dir, false)
                .ok()
                .flatten()
                .is_none()
            {
                break;
            }
            std::thread::yield_now();
        }
    }
}

fn start_daemon_child(
    exe: &Path,
    home: &Path,
    state_dir: &Path,
    hc_socket: Option<&Path>,
    extra_env: &[(&str, &str)],
) -> Child {
    let mut cmd = Command::new(exe);
    cmd.args(["daemon", "run"])
        .env("HOME", home)
        .env("SIGO_STATE_DIR", state_dir)
        .env("SIGO_PORT", "0")
        .env_remove("SIGO_TOKEN")
        .env_remove("SIGO_RELAY_ORIGIN")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    if let Some(sock) = hc_socket {
        cmd.env("HC_SOCKET", sock);
    } else {
        cmd.env("HC_SOCKET", state_dir.join("absent-core.sock"));
    }
    for (k, v) in extra_env {
        cmd.env(k, v);
    }
    cmd.spawn().expect("spawn daemon")
}

async fn wait_daemon_ready(state_dir: &Path, timeout: Duration) -> (u32, String) {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if let Ok(client) = CliDaemonClient::connect(state_dir, Duration::from_millis(400)).await
            && let Ok(hello) = client
                .hello(
                    "0.0.0",
                    vec!["status".to_owned()],
                    Duration::from_millis(400),
                )
                .await
        {
            let pid = hello
                .daemon
                .as_ref()
                .map_or(0, |d| u32::try_from(d.pid).unwrap());
            let ver = hello.app_version.clone();
            client.close();
            if pid > 0 {
                return (pid, ver);
            }
        }
        tokio::task::yield_now().await;
    }
    panic!("daemon did not become ready at {}", state_dir.display());
}

fn build_malicious_tar_gz(path: &Path, write_fn: impl FnOnce(&mut Builder<GzEncoder<File>>)) {
    let file = File::create(path).unwrap();
    let gz = GzEncoder::new(file, Compression::fast());
    let mut builder = Builder::new(gz);
    write_fn(&mut builder);
    let gz = builder.into_inner().unwrap();
    gz.finish().unwrap();
}

fn write_raw_traversal_tar_gz(path: &Path, raw_entry_name: &[u8], body: &[u8]) {
    let mut tar_bytes = Vec::new();
    let mut header = [0u8; 512];
    header[..raw_entry_name.len()].copy_from_slice(raw_entry_name);
    header[100..108].copy_from_slice(b"0000644\0");
    header[108..116].copy_from_slice(b"0000000\0");
    header[116..124].copy_from_slice(b"0000000\0");
    let size_octal = format!("{:011o}\0", body.len());
    header[124..136].copy_from_slice(size_octal.as_bytes());
    header[136..148].copy_from_slice(b"00000000000\0");
    header[148..156].copy_from_slice(b"        ");
    header[156] = b'0';
    header[257..263].copy_from_slice(b"ustar\0");
    header[263..265].copy_from_slice(b"00");
    let checksum: u32 = header.iter().map(|&b| u32::from(b)).sum();
    let checksum_str = format!("{checksum:06o}\0 ");
    header[148..156].copy_from_slice(checksum_str.as_bytes());
    tar_bytes.extend_from_slice(&header);
    tar_bytes.extend_from_slice(body);
    let rem = body.len() % 512;
    if rem != 0 {
        tar_bytes.resize(tar_bytes.len() + (512 - rem), 0);
    }
    tar_bytes.resize(tar_bytes.len() + 1024, 0);

    let file = File::create(path).unwrap();
    let mut gz = GzEncoder::new(file, Compression::fast());
    gz.write_all(&tar_bytes).unwrap();
    gz.finish().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn signed_update_enforces_signature_expiry_digest_downgrade_extraction_and_install_command() {
    let root = TempDirGuard::new("sigo-upd-sec");
    let home = root.path().join("home");
    let state_dir = root.path().join("state");
    let bin_dir = root.path().join("bin");
    fs::create_dir_all(&home).unwrap();
    fs::create_dir_all(&state_dir).unwrap();

    // 1. `--bin-dir` without `--bootstrap` -> usage exit code 2.
    let usage = Command::new(sigo_exe())
        .args(["update", "--bin-dir", bin_dir.to_str().unwrap()])
        .env("HOME", &home)
        .env("SIGO_STATE_DIR", &state_dir)
        .output()
        .unwrap();
    assert_eq!(usage.status.code(), Some(2));
    assert!(String::from_utf8_lossy(&usage.stderr).contains("--bin-dir requires --bootstrap"));

    // 2. Unsigned dev build without loopback feed config -> clean failure.
    let no_key = Command::new(sigo_exe())
        .args(["update", "--json"])
        .env("HOME", &home)
        .env("SIGO_STATE_DIR", &state_dir)
        .env_remove("SIGO_RUNTIME_PUBLIC_KEY")
        .env_remove("SIGO_RUNTIME_UPDATE_ORIGIN")
        .output()
        .unwrap();
    assert_eq!(no_key.status.code(), Some(1));
    assert!(String::from_utf8_lossy(&no_key.stdout).contains("no release signing key"));

    // 3. `--bootstrap --bin-dir` seeds the runtime store at 1.0.0 and installs the command.
    let boot = Command::new(sigo_exe())
        .args([
            "update",
            "--bootstrap",
            "--bin-dir",
            bin_dir.to_str().unwrap(),
            "--json",
        ])
        .env("HOME", &home)
        .env("SIGO_STATE_DIR", &state_dir)
        .env("SIGO_RUNTIME_RELEASE_VERSION", "1.0.0")
        .output()
        .unwrap();
    assert_eq!(
        boot.status.code(),
        Some(0),
        "bootstrap failed: stdout={} stderr={}",
        String::from_utf8_lossy(&boot.stdout),
        String::from_utf8_lossy(&boot.stderr)
    );
    let boot_lines: Vec<serde_json::Value> = String::from_utf8(boot.stdout)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    let (boot_json, progress) = boot_lines.split_last().unwrap();
    let mut stages: Vec<_> = progress.iter().map(|line| &line["stage"]).collect();
    // A slow rehearsal reports more than once.
    stages.dedup();
    assert_eq!(stages, ["installing", "checking_data"]);
    for line in progress {
        assert_eq!(line["schemaVersion"], 1);
        assert_eq!(line["type"], "update_progress");
    }
    assert_eq!(boot_json["type"], "runtime_update");
    assert_eq!(boot_json["version"], "1.0.0");
    assert_eq!(boot_json["changed"], true);
    let command_path = bin_dir.join("sigo");
    assert_eq!(
        boot_json["command"],
        serde_json::json!({ "outcome": "installed", "path": command_path })
    );
    // An unsigned build touches no other directory.
    assert!(!home.join(".local").exists());

    // Execute the installed command and verify that it runs the staged binary!
    let command_version = Command::new(&command_path)
        .args(["version", "--json"])
        .env("HOME", &home)
        .env("SIGO_STATE_DIR", &state_dir)
        .output()
        .unwrap();
    assert_eq!(command_version.status.code(), Some(0));

    // The updater finds its own file also when the symlink started it.
    let again = Command::new(&command_path)
        .args(["update", "--bootstrap", "--bin-dir"])
        .arg(&bin_dir)
        .env("HOME", &home)
        .env("SIGO_STATE_DIR", &state_dir)
        .env("SIGO_RUNTIME_RELEASE_VERSION", "1.0.0")
        .output()
        .unwrap();
    assert_eq!(
        again.status.code(),
        Some(0),
        "{}",
        String::from_utf8_lossy(&again.stderr)
    );

    // Refuses to clobber a different command at another bin dir.
    let busy_bin = root.path().join("busy-bin");
    fs::create_dir_all(&busy_bin).unwrap();
    write_executable_script(&busy_bin.join("sigo"), "#!/bin/sh\necho other\n");
    let clobber = Command::new(sigo_exe())
        .args([
            "update",
            "--bootstrap",
            "--bin-dir",
            busy_bin.to_str().unwrap(),
        ])
        .env("HOME", &home)
        .env("SIGO_STATE_DIR", &state_dir)
        .env("SIGO_RUNTIME_RELEASE_VERSION", "1.0.0")
        .output()
        .unwrap();
    // The runtime is installed, and the output says what is in the way.
    assert_eq!(clobber.status.code(), Some(0));
    assert!(String::from_utf8_lossy(&clobber.stdout).contains("another program is at"));
    assert_eq!(
        fs::read_to_string(busy_bin.join("sigo")).unwrap(),
        "#!/bin/sh\necho other\n"
    );

    // Start local loopback signed release feed.
    let feed = MockFeedServer::start().await;
    let (keypair, _) = ReleaseKeyPair::generate().unwrap();
    let (other_keypair, _) = ReleaseKeyPair::generate().unwrap();
    let pub_key = keypair.public_key_base64url();
    let now = now_unix_secs();

    let v120_exe = root.path().join("wrapper-1.2.0.sh");
    make_versioned_sigo_wrapper(&v120_exe, "1.2.0");
    let v120_web = make_web_dir(root.path(), "1.2.0");

    let run_update = |ver: &str| {
        Command::new(sigo_exe())
            .args(["update", "--json"])
            .env("HOME", &home)
            .env("SIGO_STATE_DIR", &state_dir)
            .env("SIGO_RUNTIME_RELEASE_VERSION", ver)
            .env("SIGO_RUNTIME_PUBLIC_KEY", &pub_key)
            .env("SIGO_RUNTIME_UPDATE_ORIGIN", &feed.origin)
            .output()
            .unwrap()
    };

    // 4. Reject bad Ed25519 signature (signed by wrong keypair).
    let (arc_120, dl_120, wrong_sig_manifest) = pack_and_sign_release(
        root.path(),
        "1.2.0",
        &v120_exe,
        &v120_web,
        &other_keypair,
        now - 60,
        now + 3600,
    );
    feed.set_release(&wrong_sig_manifest, &dl_120, arc_120.clone());
    let bad_sig = run_update("1.0.0");
    assert_eq!(bad_sig.status.code(), Some(1));
    assert!(String::from_utf8_lossy(&bad_sig.stdout).contains("signature"));

    // 5. Reject expired manifest.
    let (_, _, expired_manifest) = pack_and_sign_release(
        root.path(),
        "1.2.0",
        &v120_exe,
        &v120_web,
        &keypair,
        now - 7200,
        now - 60,
    );
    feed.set_release(&expired_manifest, &dl_120, arc_120.clone());
    let expired = run_update("1.0.0");
    assert_eq!(expired.status.code(), Some(1));
    assert!(String::from_utf8_lossy(&expired.stdout).contains("expired"));

    // 6. Reject tampered archive SHA-256 digest.
    let (_, _, valid_120_manifest) = pack_and_sign_release(
        root.path(),
        "1.2.0",
        &v120_exe,
        &v120_web,
        &keypair,
        now - 60,
        now + 3600,
    );
    let mut tampered = arc_120.clone();
    let last = tampered.len() - 1;
    tampered[last] ^= 0xff;
    feed.set_release(&valid_120_manifest, &dl_120, tampered);
    let bad_digest = run_update("1.0.0");
    assert_eq!(bad_digest.status.code(), Some(1));
    assert!(String::from_utf8_lossy(&bad_digest.stdout).contains("digest"));

    // 7. Reject malicious symlink inside an otherwise validly signed .tar.gz!
    let sym_path = root.path().join("symlink-attack.tar.gz");
    build_malicious_tar_gz(&sym_path, |builder| {
        let mut h = Header::new_gnu();
        h.set_entry_type(EntryType::Symlink);
        h.set_size(0);
        h.set_mode(0o777);
        builder
            .append_link(&mut h, "web/evil", "/etc/passwd")
            .unwrap();
    });
    let (sym_bytes, sym_sha) = sigo_release::archive::file_size_and_sha256(&sym_path).unwrap();
    let platform = TargetPlatform::current().unwrap();
    let arch = TargetArch::current().unwrap();
    let sym_fname = format!("sigo-1.2.1-{platform}-{arch}.tar.gz");
    let sym_manifest = sign_manifest(
        &ReleaseManifest {
            schema_version: MANIFEST_SCHEMA_VERSION,
            version: "1.2.1".to_owned(),
            published_at: format_rfc3339_utc(now - 60),
            expires_at: format_rfc3339_utc(now + 3600),
            artifacts: vec![ReleaseArtifact {
                platform,
                arch,
                filename: sym_fname.clone(),
                format: "tar.gz".to_owned(),
                bytes: sym_bytes,
                sha256: sym_sha,
            }],
        },
        &keypair,
    )
    .unwrap();
    feed.set_release(
        &serde_json::to_string(&sym_manifest).unwrap(),
        &format!("/cli/releases/1.2.1/{sym_fname}"),
        fs::read(&sym_path).unwrap(),
    );
    let sym_res = run_update("1.0.0");
    assert_eq!(sym_res.status.code(), Some(1));
    assert!(String::from_utf8_lossy(&sym_res.stdout).contains("unsafe archive entry"));

    // 8. Reject path traversal (`web/../../escape.txt`) inside a validly signed .tar.gz!
    let trav_path = root.path().join("trav-attack.tar.gz");
    write_raw_traversal_tar_gz(&trav_path, b"web/../../escape.txt", b"pwned");
    let (trav_bytes, trav_sha) = sigo_release::archive::file_size_and_sha256(&trav_path).unwrap();
    let trav_fname = format!("sigo-1.2.2-{platform}-{arch}.tar.gz");
    let trav_manifest = sign_manifest(
        &ReleaseManifest {
            schema_version: MANIFEST_SCHEMA_VERSION,
            version: "1.2.2".to_owned(),
            published_at: format_rfc3339_utc(now - 60),
            expires_at: format_rfc3339_utc(now + 3600),
            artifacts: vec![ReleaseArtifact {
                platform,
                arch,
                filename: trav_fname.clone(),
                format: "tar.gz".to_owned(),
                bytes: trav_bytes,
                sha256: trav_sha,
            }],
        },
        &keypair,
    )
    .unwrap();
    feed.set_release(
        &serde_json::to_string(&trav_manifest).unwrap(),
        &format!("/cli/releases/1.2.2/{trav_fname}"),
        fs::read(&trav_path).unwrap(),
    );
    let trav_res = run_update("1.0.0");
    assert_eq!(trav_res.status.code(), Some(1));
    assert!(String::from_utf8_lossy(&trav_res.stdout).contains("unsafe archive entry"));

    // Current must still be 1.0.0 after all security rejections!
    let store = runtime_store_dir(&home);
    assert_eq!(
        fs::read_link(store.join("current")).unwrap(),
        PathBuf::from("versions/1.0.0")
    );

    // 9. Valid signed 1.2.0 archive installs cleanly and updates `current` + `web/index.html`.
    feed.set_release(&valid_120_manifest, &dl_120, arc_120);
    let ok_120 = run_update("1.0.0");
    assert_eq!(
        ok_120.status.code(),
        Some(0),
        "valid update failed: stdout={} stderr={}",
        String::from_utf8_lossy(&ok_120.stdout),
        String::from_utf8_lossy(&ok_120.stderr)
    );
    let ok_json: serde_json::Value = serde_json::from_slice(&ok_120.stdout).unwrap();
    assert_eq!(ok_json["version"], "1.2.0");
    assert_eq!(ok_json["changed"], true);
    assert_eq!(
        fs::read_link(store.join("current")).unwrap(),
        PathBuf::from("versions/1.2.0")
    );
    assert!(store.join("versions/1.2.0/web/index.html").is_file());

    // The command now runs 1.2.0!
    let command_v120 = Command::new(&command_path)
        .args(["version", "--json"])
        .env("HOME", &home)
        .env("SIGO_STATE_DIR", &state_dir)
        .output()
        .unwrap();
    assert_eq!(command_v120.status.code(), Some(0));
    let command_v120_json: serde_json::Value =
        serde_json::from_slice(&command_v120.stdout).unwrap();
    assert_eq!(command_v120_json["version"], "1.2.0");

    // 10. Reject downgrade (validly signed 1.1.0 when 1.2.0 is installed)!
    let v110_exe = root.path().join("wrapper-1.1.0.sh");
    make_versioned_sigo_wrapper(&v110_exe, "1.1.0");
    let v110_web = make_web_dir(root.path(), "1.1.0");
    let (arc_110, dl_110, manifest_110) = pack_and_sign_release(
        root.path(),
        "1.1.0",
        &v110_exe,
        &v110_web,
        &keypair,
        now - 60,
        now + 3600,
    );
    feed.set_release(&manifest_110, &dl_110, arc_110);
    let downgrade = run_update("1.0.0");
    assert_eq!(downgrade.status.code(), Some(1));
    assert!(String::from_utf8_lossy(&downgrade.stdout).contains("downgrade"));
    assert_eq!(
        fs::read_link(store.join("current")).unwrap(),
        PathBuf::from("versions/1.2.0")
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn migration_rehearsal_failure_aborts_upgrade_without_mutating_live_wal_stores_or_daemon() {
    let root = TempDirGuard::new("sigo-upd-mig-abort");
    let home = root.path().join("home");
    let state_dir = root.path().join("state");
    create_private_dir(&home);
    create_private_dir(&state_dir);

    // Seed live SQLite WAL store with an active uncheckpointed writer!
    let live_bots_db = state_dir.join("bots.sqlite");
    let live_conn = Connection::open(&live_bots_db).unwrap();
    live_conn
        .execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA wal_autocheckpoint = 0;
             CREATE TABLE custom_seed (id INTEGER PRIMARY KEY, val TEXT NOT NULL);
             INSERT INTO custom_seed VALUES (1, 'uncheckpointed-wal-record');",
        )
        .unwrap();
    assert!(state_dir.join("bots.sqlite-wal").exists());

    // Bootstrap v1.0.0 and start a live v1.0.0 Host daemon.
    let v100_wrapper = root.path().join("v100.sh");
    make_versioned_sigo_wrapper(&v100_wrapper, "1.0.0");
    let store = prepare_store_v100(&home, &v100_wrapper);

    let mut daemon_child = start_daemon_child(
        &store.join("versions/1.0.0/sigo"),
        &home,
        &state_dir,
        None,
        &[],
    );
    let (before_pid, before_ver) = wait_daemon_ready(&state_dir, Duration::from_secs(5)).await;
    assert_eq!(before_ver, "1.0.0");

    // Serve a signed v1.1.0 release whose candidate verifies WAL snapshot visibility and then fails rehearsal!
    let feed = MockFeedServer::start().await;
    let (keypair, _) = ReleaseKeyPair::generate().unwrap();
    let now = now_unix_secs();
    let failing_candidate = root.path().join("candidate-mig-fail.sh");
    write_executable_script(
        &failing_candidate,
        r#"#!/bin/sh
set -eu
if [ "$1" = "--internal-rehearse-migrations" ]; then
  python3 -c '
import os, sqlite3, sys
conn = sqlite3.connect(os.path.join(sys.argv[1], "bots.sqlite"))
rows = conn.execute("SELECT id, val FROM custom_seed").fetchall()
assert rows == [(1, "uncheckpointed-wal-record")], f"WAL missing in snapshot: {rows}"
conn.execute("INSERT INTO custom_seed VALUES (2, \"dirty-copy-write\")")
conn.commit()
' "$2"
  printf 'schema v99 constraint violation\n' >&2
  exit 1
fi
exit 0
"#,
    );
    let web_110 = make_web_dir(root.path(), "1.1.0");
    let (arc_110, dl_110, manifest_110) = pack_and_sign_release(
        root.path(),
        "1.1.0",
        &failing_candidate,
        &web_110,
        &keypair,
        now - 60,
        now + 3600,
    );
    feed.set_release(&manifest_110, &dl_110, arc_110);

    let out = Command::new(sigo_exe())
        .args(["update", "--json"])
        .env("HOME", &home)
        .env("SIGO_STATE_DIR", &state_dir)
        .env("SIGO_RUNTIME_RELEASE_VERSION", "1.0.0")
        .env("SIGO_RUNTIME_PUBLIC_KEY", keypair.public_key_base64url())
        .env("SIGO_RUNTIME_UPDATE_ORIGIN", &feed.origin)
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(1));
    assert!(
        String::from_utf8_lossy(&out.stdout).contains("schema v99 constraint violation"),
        "stdout={}",
        String::from_utf8_lossy(&out.stdout)
    );

    // Original daemon MUST still be running at the exact same PID, current unchanged, live DB untouched!
    assert_eq!(
        fs::read_link(store.join("current")).unwrap(),
        PathBuf::from("versions/1.0.0")
    );
    let (after_pid, after_ver) = wait_daemon_ready(&state_dir, Duration::from_secs(3)).await;
    assert_eq!(after_pid, before_pid);
    assert_eq!(after_ver, "1.0.0");

    let live_rows: Vec<(i64, String)> = live_conn
        .prepare("SELECT id, val FROM custom_seed ORDER BY id")
        .unwrap()
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    assert_eq!(live_rows, vec![(1, "uncheckpointed-wal-record".to_owned())]);

    // Also test real Rust `sigo --internal-rehearse-migrations` directly on a valid copy vs corrupt copy!
    let copy_ok = root.path().join("rehearse-ok");
    create_private_dir(&copy_ok);
    sigo_store::snapshot_sqlite_database(&live_bots_db, &copy_ok.join("bots.sqlite")).unwrap();
    let ok_reh = Command::new(sigo_exe())
        .args([INTERNAL_MIGRATE_ARGUMENT, copy_ok.to_str().unwrap()])
        .output()
        .unwrap();
    assert_eq!(
        ok_reh.status.code(),
        Some(0),
        "real --internal-rehearse-migrations failed: {}",
        String::from_utf8_lossy(&ok_reh.stderr)
    );

    let copy_corrupt = root.path().join("rehearse-corrupt");
    fs::create_dir_all(&copy_corrupt).unwrap();
    fs::write(copy_corrupt.join("bots.sqlite"), b"corrupt-sqlite-bytes").unwrap();
    let bad_reh = Command::new(sigo_exe())
        .args([INTERNAL_MIGRATE_ARGUMENT, copy_corrupt.to_str().unwrap()])
        .output()
        .unwrap();
    assert_eq!(bad_reh.status.code(), Some(1));

    drop(live_conn);
    stop_daemon_in_state_dir(&state_dir);
    let _ = daemon_child.wait();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn live_signed_upgrade_under_continuous_terminal_io_has_zero_gaps_zero_duplicates_and_fast_resume()
 {
    let root = TempDirGuard::new("sigo-upd-live-io");
    let Some(hc) = IsolatedHc::start(root.path()) else {
        eprintln!("skipping continuous-I/O live upgrade test: `hc` binary not found");
        return;
    };

    // Continuous sequence emitter + interactive echo marker in isolated herdr-core PTY!
    hc.run_bg(
        "upgrade-stream",
        &[
            "python3",
            "-u",
            "-c",
            r#"import os,select,sys,termios,tty,time
fd=sys.stdin.fileno()
tty.setraw(fd)
sys.stdout.write(f"PTY_PID={os.getpid()}\r\n")
sys.stdout.flush()
seq=0
while True:
    r,_,_=select.select([fd],[],[],0.012)
    if r:
        data=os.read(fd,64)
        if data:
            sys.stdout.write(f"ECHO[{data.decode('latin1')}]\r\n")
            sys.stdout.flush()
    seq+=1
    sys.stdout.write(f"SEQ-{seq:06d}\r\n")
    sys.stdout.flush()
"#,
        ],
    );

    let home = root.path().join("home");
    let state_dir = root.path().join("state");
    create_private_dir(&home);
    create_private_dir(&state_dir);

    // Stage v1.0.0 into runtime store and start live v1.0.0 Host daemon.
    let v100_wrapper = root.path().join("v100.sh");
    make_versioned_sigo_wrapper(&v100_wrapper, "1.0.0");
    let store = prepare_store_v100(&home, &v100_wrapper);
    let v100_exe = store.join("versions/1.0.0/sigo");

    let mut old_child =
        start_daemon_child(&v100_exe, &home, &state_dir, Some(&hc.socket_path), &[]);
    let (old_pid, old_ver) = wait_daemon_ready(&state_dir, Duration::from_secs(5)).await;
    assert_eq!(old_ver, "1.0.0");

    // Discover terminal reference via CliDaemonClient.
    let client = CliDaemonClient::connect(&state_dir, Duration::from_secs(2))
        .await
        .expect("connect to v1.0.0 daemon");
    let mut target_ref = None;
    for _ in 0..40 {
        let catalog = client
            .get_workbench_catalog(Duration::from_secs(2))
            .await
            .unwrap()
            .catalog
            .unwrap();
        for target in &catalog.targets {
            if let Some(t) = target.terminals.iter().find(|t| t.name == "upgrade-stream") {
                target_ref = Some(TerminalReference {
                    environment_id: catalog.environment_id.clone().into(),
                    core_id: target.id.clone().into(),
                    address: t.terminal_id.clone().into(),
                });
                break;
            }
        }
        if target_ref.is_some() {
            break;
        }
        tokio::task::yield_now().await;
    }
    let reference = target_ref.expect("upgrade-stream terminal found");

    // Mount and receive initial lines + PTY_PID on v1.0.0.
    let stream = client.open_terminal_records_stream().unwrap();
    let mut decoder = RecordDecoder::downstream();
    let mut cursor: Option<TerminalResumeCursor> = None;
    let mut collected = Vec::<u8>::new();
    let mut term_cols = 80u16;
    let mut term_rows = 24u16;

    let initial_deadline = Instant::now() + Duration::from_secs(5);
    while Instant::now() < initial_deadline {
        let raw = tokio::time::timeout(Duration::from_secs(2), stream.recv())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        for rec in decoder.push(&raw).unwrap() {
            match rec {
                DownstreamRecord::Hello { .. } => {
                    stream
                        .send(
                            encode_upstream(&UpstreamRecord::Mount {
                                mount_id: 1,
                                client: ClientInstanceId([1; 16]),
                                visible: true,
                                screen_only: false,
                                reference: reference.clone(),
                                grid: TerminalGrid {
                                    cols: 100,
                                    rows: 30,
                                },
                                mode: MountMode::Resume(None),
                            })
                            .unwrap(),
                        )
                        .await
                        .unwrap();
                }
                DownstreamRecord::Size { cols, rows, .. } => {
                    term_cols = cols;
                    term_rows = rows;
                }
                DownstreamRecord::ResumeStarted { cursor: c, .. } => {
                    cursor = Some(c);
                }
                DownstreamRecord::Output { data, .. } => {
                    if let Some(c) = cursor.as_mut() {
                        c.offset += data.len() as u64;
                    }
                    collected.extend_from_slice(&data);
                }
                _ => {}
            }
        }
        if String::from_utf8_lossy(&collected).contains("SEQ-000015") {
            break;
        }
    }

    // Prepare signed v1.1.0 release archive on loopback feed.
    let feed = MockFeedServer::start().await;
    let (keypair, _) = ReleaseKeyPair::generate().unwrap();
    let now = now_unix_secs();
    let v110_src = root.path().join("v110-wrapper.sh");
    make_versioned_sigo_wrapper(&v110_src, "1.1.0");
    let v110_web = make_web_dir(root.path(), "1.1.0");
    let (arc_110, dl_110, manifest_110) = pack_and_sign_release(
        root.path(),
        "1.1.0",
        &v110_src,
        &v110_web,
        &keypair,
        now - 60,
        now + 3600,
    );
    feed.set_release(&manifest_110, &dl_110, arc_110);

    // Spawn `sigo update --json` in a blocking thread while we keep reading continuous I/O!
    let home_upd = home.clone();
    let state_upd = state_dir.clone();
    let pub_key = keypair.public_key_base64url();
    let feed_origin = feed.origin.clone();
    let update_handle = tokio::task::spawn_blocking(move || {
        Command::new(sigo_exe())
            .args(["update", "--json"])
            .env("HOME", &home_upd)
            .env("SIGO_STATE_DIR", &state_upd)
            .env("SIGO_RUNTIME_RELEASE_VERSION", "1.0.0")
            .env("SIGO_RUNTIME_PUBLIC_KEY", &pub_key)
            .env("SIGO_RUNTIME_UPDATE_ORIGIN", &feed_origin)
            .output()
            .expect("run sigo update")
    });

    // Keep draining output from v1.0.0 until PrepareRestart closes the old client mux stream!
    let drain_deadline = Instant::now() + Duration::from_secs(10);
    while Instant::now() < drain_deadline {
        match tokio::time::timeout(Duration::from_secs(2), stream.recv()).await {
            Ok(Ok(Some(raw))) => {
                for rec in decoder.push(&raw).unwrap() {
                    if let DownstreamRecord::Output { data, .. } = rec {
                        if let Some(c) = cursor.as_mut() {
                            c.offset += data.len() as u64;
                        }
                        collected.extend_from_slice(&data);
                    }
                }
            }
            _ => break,
        }
    }
    let disconnect_at = Instant::now();
    let pre_upgrade_len = collected.len();
    stream.close();
    client.close();

    // Immediately reconnect into the inherited listener fd on v1.1.0 with our saved cursor!
    let mut resumed_client = None;
    let reconnect_deadline = Instant::now() + Duration::from_secs(5);
    while Instant::now() < reconnect_deadline {
        if let Ok(c) = CliDaemonClient::connect(&state_dir, Duration::from_millis(200)).await {
            resumed_client = Some(c);
            break;
        }
        tokio::task::yield_now().await;
    }
    let client2 = resumed_client.expect("reconnect after seamless upgrade handoff");
    let stream2 = client2.open_terminal_records_stream().unwrap();
    let mut decoder2 = RecordDecoder::downstream();
    let mut saw_lossless_resume = false;
    let mut resume_ms = u128::MAX;
    let mut sent_post_input = false;
    let mut saw_post_echo = false;
    let mut post_receipt = false;

    let post_deadline = Instant::now() + Duration::from_secs(8);
    while Instant::now() < post_deadline {
        let raw = tokio::time::timeout(Duration::from_secs(2), stream2.recv())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        for rec in decoder2.push(&raw).unwrap() {
            match rec {
                DownstreamRecord::Hello { .. } => {
                    stream2
                        .send(
                            encode_upstream(&UpstreamRecord::Mount {
                                mount_id: 1,
                                client: ClientInstanceId([1; 16]),
                                visible: true,
                                screen_only: false,
                                reference: reference.clone(),
                                grid: TerminalGrid {
                                    cols: 100,
                                    rows: 30,
                                },
                                mode: MountMode::Resume(cursor.clone()),
                            })
                            .unwrap(),
                        )
                        .await
                        .unwrap();
                }
                DownstreamRecord::ResumeStarted {
                    cursor: c,
                    snapshot,
                    ..
                } => {
                    resume_ms = disconnect_at.elapsed().as_millis();
                    assert!(
                        !snapshot,
                        "seamless handoff upgrade MUST resume in-ring with snapshot=false"
                    );
                    cursor = Some(c);
                    saw_lossless_resume = true;
                    stream2
                        .send(
                            encode_upstream(&UpstreamRecord::Take {
                                mount_id: 1,
                                take_id: 2,
                                cols: term_cols,
                                rows: term_rows,
                                resume: false,
                            })
                            .unwrap(),
                        )
                        .await
                        .unwrap();
                }
                DownstreamRecord::Control {
                    epoch: ep,
                    owner: ControlOwner::SelfOwned,
                    ..
                } => {
                    if !sent_post_input {
                        sent_post_input = true;
                        stream2
                            .send(
                                encode_upstream(&UpstreamRecord::Input {
                                    mount_id: 1,
                                    epoch: ep,
                                    seq: 1,
                                    data: b"OK".to_vec(),
                                    trace: false,
                                })
                                .unwrap(),
                            )
                            .await
                            .unwrap();
                    }
                }
                DownstreamRecord::InputReceipt {
                    seq: 1,
                    result: InputReceiptResult::Accepted { .. },
                    ..
                } => {
                    post_receipt = true;
                }
                DownstreamRecord::Output { data, .. } => {
                    if let Some(c) = cursor.as_mut() {
                        c.offset += data.len() as u64;
                    }
                    collected.extend_from_slice(&data);
                    if String::from_utf8_lossy(&collected).contains("ECHO[OK]") {
                        saw_post_echo = true;
                    }
                }
                _ => {}
            }
        }
        if saw_lossless_resume
            && post_receipt
            && saw_post_echo
            && String::from_utf8_lossy(&collected).contains("SEQ-000050")
        {
            break;
        }
    }

    let update_out = update_handle.await.unwrap();
    assert_eq!(
        update_out.status.code(),
        Some(0),
        "live upgrade failed: stdout={} stderr={}",
        String::from_utf8_lossy(&update_out.stdout),
        String::from_utf8_lossy(&update_out.stderr)
    );
    let update_json: serde_json::Value = serde_json::from_slice(&update_out.stdout).unwrap();
    assert_eq!(update_json["version"], "1.1.0");
    assert_eq!(update_json["changed"], true);
    assert_eq!(update_json["active"], true);

    assert!(saw_lossless_resume, "must resume losslessly across upgrade");
    assert!(
        post_receipt && saw_post_echo,
        "post-upgrade input echo must succeed"
    );
    eprintln!("LIVE_UPGRADE_RESUME_MS={resume_ms}");
    assert!(
        resume_ms < 500,
        "local resume latency should be fast (< 100ms target, < 500ms debug ceiling), got {resume_ms}ms"
    );

    // Verify ZERO gaps and ZERO duplicates across the entire continuous I/O stream!
    let pre_text = String::from_utf8_lossy(&collected[..pre_upgrade_len]);
    let post_text = String::from_utf8_lossy(&collected[pre_upgrade_len..]);
    let parse_seqs = |s: &str| -> Vec<u32> {
        let mut out = Vec::new();
        for part in s.split("SEQ-").skip(1) {
            if part.len() >= 6
                && let Ok(n) = part[..6].parse::<u32>()
            {
                out.push(n);
            }
        }
        out
    };
    let pre_seqs = parse_seqs(&pre_text);
    let post_seqs = parse_seqs(&post_text);
    eprintln!(
        "PRE_SEQS(len={}): first={:?} last={:?} | POST_SEQS(len={}): first={:?} last={:?}",
        pre_seqs.len(),
        pre_seqs.first(),
        pre_seqs.last(),
        post_seqs.len(),
        post_seqs.first(),
        post_seqs.last()
    );
    let full = String::from_utf8_lossy(&collected);
    let seqs = parse_seqs(&full);
    assert!(
        seqs.len() >= 40,
        "expected >= 40 contiguous lines, got {}",
        seqs.len()
    );
    for pair in seqs.windows(2) {
        assert_eq!(
            pair[1],
            pair[0] + 1,
            "detected gap or duplicate across live upgrade boundary: {} -> {} (pre={pre_seqs:?}, post={post_seqs:?})",
            pair[0],
            pair[1]
        );
    }

    // Verify new daemon is serving v1.1.0 with a new PID!
    let (new_pid, new_ver) = wait_daemon_ready(&state_dir, Duration::from_secs(3)).await;
    assert_ne!(new_pid, old_pid);
    assert_eq!(new_ver, "1.1.0");

    stream2.close();
    client2.close();
    stop_daemon_in_state_dir(&state_dir);
    let _ = old_child.wait();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn unhealthy_candidate_crash_and_timeout_automatically_roll_back_and_status_converges() {
    let root = TempDirGuard::new("sigo-upd-rollback");
    let home = root.path().join("home");
    let state_dir = root.path().join("state");
    create_private_dir(&home);
    create_private_dir(&state_dir);

    // Seed environment.sqlite to confirm rollback preserves live state.
    EnvironmentStore::new(&state_dir)
        .set_environment_id(&"preserve-me".parse().unwrap())
        .await
        .unwrap();

    // Stage healthy v1.0.0 in runtime store and start live v1.0.0 daemon.
    let v100_wrapper = root.path().join("v100.sh");
    make_versioned_sigo_wrapper(&v100_wrapper, "1.0.0");
    let store = prepare_store_v100(&home, &v100_wrapper);
    let v100_exe = store.join("versions/1.0.0/sigo");

    let mut old_child = start_daemon_child(&v100_exe, &home, &state_dir, None, &[]);
    let (v100_pid, v100_ver) = wait_daemon_ready(&state_dir, Duration::from_secs(5)).await;
    assert_eq!(v100_ver, "1.0.0");

    let feed = MockFeedServer::start().await;
    let (keypair, _) = ReleaseKeyPair::generate().unwrap();
    let pub_key = keypair.public_key_base64url();
    let now = now_unix_secs();

    // Subcase A: Candidate passes migration rehearsal, then crashes immediately (`exit 23`) on `daemon run`!
    let crash_candidate = root.path().join("candidate-crash.sh");
    write_executable_script(
        &crash_candidate,
        "#!/bin/sh\nif [ \"$1\" = \"--internal-rehearse-migrations\" ]; then exit 0; fi\nexit 23\n",
    );
    let web_110 = make_web_dir(root.path(), "1.1.0");
    let (arc_110, dl_110, manifest_110) = pack_and_sign_release(
        root.path(),
        "1.1.0",
        &crash_candidate,
        &web_110,
        &keypair,
        now - 60,
        now + 3600,
    );
    feed.set_release(&manifest_110, &dl_110, arc_110);

    let crash_out = Command::new(sigo_exe())
        .args(["update", "--json"])
        .env("HOME", &home)
        .env("SIGO_STATE_DIR", &state_dir)
        .env("SIGO_RUNTIME_RELEASE_VERSION", "1.0.0")
        .env("SIGO_RUNTIME_PUBLIC_KEY", &pub_key)
        .env("SIGO_RUNTIME_UPDATE_ORIGIN", &feed.origin)
        .output()
        .unwrap();
    assert_eq!(crash_out.status.code(), Some(1));
    let crash_stdout = String::from_utf8_lossy(&crash_out.stdout);
    assert!(
        crash_stdout.contains("rolled back to Sigo 1.0.0"),
        "expected rollback message, got: {crash_stdout}"
    );

    // Current symlink MUST be rolled back to versions/1.0.0, and v1.0.0 daemon MUST be serving again!
    assert_eq!(
        fs::read_link(store.join("current")).unwrap(),
        PathBuf::from("versions/1.0.0")
    );
    let (restored_pid, restored_ver) = wait_daemon_ready(&state_dir, Duration::from_secs(5)).await;
    assert_eq!(restored_ver, "1.0.0");
    assert_ne!(restored_pid, v100_pid);

    // Verify ADR-0068 health record captured the failed candidate cleanly with owner-only permissions.
    let health = read_startup_health(&state_dir)
        .unwrap()
        .expect("health record exists");
    assert!(matches!(
        health,
        StartupHealth::Failed {
            ref version,
            code: Some(ref code),
            ..
        } if version == "1.1.0" && code == "upgrade_candidate_unhealthy"
    ));
    let health_mode = fs::metadata(state_dir.join(STARTUP_HEALTH_FILE))
        .unwrap()
        .permissions()
        .mode()
        & 0o777;
    assert_eq!(health_mode, 0o600);

    // Subcase B: Candidate hangs on `daemon run` (never serves hello) -> timeout kills it and rolls back!
    let hang_candidate = root.path().join("candidate-hang.sh");
    write_executable_script(
        &hang_candidate,
        "#!/bin/sh\nif [ \"$1\" = \"--internal-rehearse-migrations\" ]; then exit 0; fi\nsleep 60\n",
    );
    let web_111 = make_web_dir(root.path(), "1.1.1");
    let (arc_111, dl_111, manifest_111) = pack_and_sign_release(
        root.path(),
        "1.1.1",
        &hang_candidate,
        &web_111,
        &keypair,
        now - 60,
        now + 3600,
    );
    feed.set_release(&manifest_111, &dl_111, arc_111);

    let hang_out = Command::new(sigo_exe())
        .args(["update", "--json"])
        .env("HOME", &home)
        .env("SIGO_STATE_DIR", &state_dir)
        .env("SIGO_RUNTIME_RELEASE_VERSION", "1.0.0")
        .env("SIGO_RUNTIME_PUBLIC_KEY", &pub_key)
        .env("SIGO_RUNTIME_UPDATE_ORIGIN", &feed.origin)
        .env("SIGO_CUTOVER_HEALTH_TIMEOUT_MS", "700")
        .output()
        .unwrap();
    assert_eq!(hang_out.status.code(), Some(1));
    assert!(String::from_utf8_lossy(&hang_out.stdout).contains("rolled back to Sigo 1.0.0"));
    assert_eq!(
        fs::read_link(store.join("current")).unwrap(),
        PathBuf::from("versions/1.0.0")
    );
    let (_restored2_pid, restored2_ver) =
        wait_daemon_ready(&state_dir, Duration::from_secs(5)).await;
    assert_eq!(restored2_ver, "1.0.0");

    // Subcase C: Newer CLI `sigo status --json` auto-converges older running v1.0.0 daemon to healthy v1.2.0!
    let v120_src = root.path().join("v120-wrapper.sh");
    make_versioned_sigo_wrapper(&v120_src, "1.2.0");
    let web_120 = make_web_dir(root.path(), "1.2.0");
    let (arc_120, dl_120, manifest_120) = pack_and_sign_release(
        root.path(),
        "1.2.0",
        &v120_src,
        &web_120,
        &keypair,
        now - 60,
        now + 3600,
    );
    feed.set_release(&manifest_120, &dl_120, arc_120);

    let status_out = Command::new(sigo_exe())
        .args(["status", "--json"])
        .env("HOME", &home)
        .env("SIGO_STATE_DIR", &state_dir)
        .env("SIGO_RUNTIME_RELEASE_VERSION", "1.2.0")
        .env("SIGO_RUNTIME_PUBLIC_KEY", &pub_key)
        .env("SIGO_RUNTIME_UPDATE_ORIGIN", &feed.origin)
        .output()
        .unwrap();
    assert_eq!(
        status_out.status.code(),
        Some(0),
        "status convergence failed: stdout={} stderr={}",
        String::from_utf8_lossy(&status_out.stdout),
        String::from_utf8_lossy(&status_out.stderr)
    );
    assert!(String::from_utf8_lossy(&status_out.stderr).contains("Updating the Host daemon."));
    let (v120_pid, v120_ver) = wait_daemon_ready(&state_dir, Duration::from_secs(5)).await;
    assert_eq!(v120_ver, "1.2.0");
    let status_json: serde_json::Value = serde_json::from_slice(&status_out.stdout).unwrap();
    assert_eq!(status_json["holder"]["pid"], u64::from(v120_pid));

    // Subcase D: Direct `--internal-runtime-cutover` fails and rolls back on broken candidate.
    let cutover_broken_dir = store.join("versions/1.3.0");
    create_private_dir(&cutover_broken_dir);
    write_executable_script(&cutover_broken_dir.join("sigo"), "#!/bin/sh\nexit 23\n");
    let cutover_out = Command::new(sigo_exe())
        .args([
            sigo_updater::INTERNAL_CUTOVER_ARGUMENT,
            "1.3.0",
            "versions/1.2.0",
        ])
        .env("HOME", &home)
        .env("SIGO_STATE_DIR", &state_dir)
        .output()
        .unwrap();
    assert_eq!(cutover_out.status.code(), Some(1));
    assert!(String::from_utf8_lossy(&cutover_out.stderr).contains("rolled back to Sigo 1.2.0"));
    assert_eq!(
        fs::read_link(store.join("current")).unwrap(),
        PathBuf::from("versions/1.2.0")
    );
    let (_after_cutover_pid, after_cutover_ver) =
        wait_daemon_ready(&state_dir, Duration::from_secs(5)).await;
    assert_eq!(after_cutover_ver, "1.2.0");

    // Confirm original environment.sqlite row survived all crash/hang rollbacks and final upgrade!
    let val = EnvironmentStore::new(&state_dir)
        .read_environment_id()
        .await
        .unwrap()
        .unwrap();
    assert_eq!(val.as_str(), "preserve-me");

    stop_daemon_in_state_dir(&state_dir);
    let _ = old_child.wait();
}

/// Desktop starts the updater and may quit before it ends.
#[test]
fn bootstrap_leaves_the_process_group_of_its_caller_and_survives_a_closed_stdout() {
    use std::io::BufRead;

    let root = TempDirGuard::new("sigo-boot-group");
    let home = root.path().join("home");
    let state_dir = root.path().join("state");
    create_private_dir(&home);
    create_private_dir(&state_dir);
    let mut updater = Command::new(sigo_exe())
        .args(["update", "--bootstrap", "--json"])
        .env("HOME", &home)
        .env("SIGO_STATE_DIR", &state_dir)
        .env("SIGO_RUNTIME_RELEASE_VERSION", "1.0.0")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let mut stdout = std::io::BufReader::new(updater.stdout.take().unwrap());
    let mut first = String::new();
    stdout.read_line(&mut first).unwrap();
    assert!(first.contains("\"stage\":\"installing\""), "{first}");
    let identity = sigo_platform::process::inspect_process(updater.id()).unwrap();
    assert_eq!(identity.group, updater.id());

    drop(stdout);
    assert!(updater.wait().unwrap().success());
    let current = fs::read_link(runtime_store_dir(&home).join("current")).unwrap();
    assert_eq!(current, Path::new("versions/1.0.0"));
}
