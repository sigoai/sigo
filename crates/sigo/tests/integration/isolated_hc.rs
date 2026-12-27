//! Isolated herdr-core servers for CLI integration tests.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde_json::Value;
use sigo_platform::process::{Signal, is_process_alive, signal_process};

pub(crate) fn find_hc_binary() -> Option<PathBuf> {
    if let Ok(explicit) = std::env::var("SIGO_TEST_HC")
        && !explicit.is_empty()
    {
        let p = PathBuf::from(explicit);
        if p.is_file() {
            return Some(p);
        }
    }
    let out = Command::new("which").arg("hc").output().ok()?;
    if !out.status.success() {
        return None;
    }
    let path = String::from_utf8(out.stdout).ok()?.trim().to_owned();
    (!path.is_empty()).then(|| PathBuf::from(path))
}

pub(crate) struct TempDirGuard(pub(crate) PathBuf);

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub(crate) struct HcServerGuard {
    hc: PathBuf,
    dir: PathBuf,
    socket: PathBuf,
    pid: Option<u32>,
}

impl Drop for HcServerGuard {
    fn drop(&mut self) {
        let _ = Command::new(&self.hc)
            .args(["server", "stop"])
            .env("HOME", &self.dir)
            .env("XDG_RUNTIME_DIR", &self.dir)
            .env("XDG_CONFIG_HOME", &self.dir)
            .env("XDG_DATA_HOME", &self.dir)
            .env("XDG_STATE_HOME", &self.dir)
            .env("XDG_CACHE_HOME", &self.dir)
            .env("HC_SOCKET", &self.socket)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        #[cfg(unix)]
        if let Some(pid) = self.pid {
            // Wait briefly for graceful shutdown; if the isolated server still lingers, terminate it by PID.
            let deadline = Instant::now() + Duration::from_secs(2);
            while Instant::now() < deadline {
                if !is_process_alive(pid) {
                    break;
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            if is_process_alive(pid) {
                let _ = signal_process(pid, Signal::Kill);
            }
        }
    }
}

pub(crate) fn start_isolated_hc(hc: &Path, dir: &Path) -> (HcServerGuard, PathBuf) {
    fs::create_dir_all(dir).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(dir, fs::Permissions::from_mode(0o700));
    }
    let socket = dir.join("hc.sock");
    let out = Command::new(hc)
        .args(["server", "start"])
        .env("HOME", dir)
        .env("XDG_RUNTIME_DIR", dir)
        .env("XDG_CONFIG_HOME", dir)
        .env("XDG_DATA_HOME", dir)
        .env("XDG_STATE_HOME", dir)
        .env("XDG_CACHE_HOME", dir)
        .env("HC_SOCKET", &socket)
        .output()
        .expect("hc server start");
    assert!(
        out.status.success(),
        "hc server start failed: stdout={}, stderr={}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    let pid = Command::new(hc)
        .args(["server", "status", "--json"])
        .env("HOME", dir)
        .env("XDG_RUNTIME_DIR", dir)
        .env("XDG_CONFIG_HOME", dir)
        .env("XDG_DATA_HOME", dir)
        .env("XDG_STATE_HOME", dir)
        .env("XDG_CACHE_HOME", dir)
        .env("HC_SOCKET", &socket)
        .output()
        .ok()
        .and_then(|res| serde_json::from_slice::<Value>(&res.stdout).ok())
        .and_then(|v| v.get("pid").and_then(Value::as_u64))
        .and_then(|p| u32::try_from(p).ok());
    (
        HcServerGuard {
            hc: hc.to_path_buf(),
            dir: dir.to_path_buf(),
            socket: socket.clone(),
            pid,
        },
        socket,
    )
}
