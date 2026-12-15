//! Minimal loopback HTTP/1.1 listener for Local workbench assets and diagnostic fallback (ADR-0072).

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::net::SocketAddr;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, OnceLock};

#[cfg(unix)]
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};

use serde::{Deserialize, Serialize};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;
use uuid::Uuid;

use crate::relay_responder::{LOCAL_CHANNEL_PATH, handle_local_channel_upgrade};
use crate::rpc_server::DaemonRpcState;

/// Persisted owner-only loopback credential file (`0600`) so `sigo open` and restarted daemons
/// agree on the Local workbench origin and secret.
pub const LOCAL_OWNER_FILE: &str = "local-owner.json";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalOwnerInfo {
    pub origin: String,
    pub secret: String,
}

const DIAGNOSTIC_HTML: &str = "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><title>Sigo Local Workbench</title><script src=\"/appearance-boot.js\"></script></head><body><div id=\"root\">Sigo Host daemon is running. Local workbench assets are not installed.</div></body></html>";
const DIAGNOSTIC_BOOT_JS: &str = "/* Sigo diagnostic appearance boot */\n";

/// Binds the loopback HTTP listener on `127.0.0.1:<port>` (0 picks an ephemeral port)
/// and spawns the lightweight HTTP/1.1 accept loop (including `/api/channel/local` WebSocket upgrade).
pub async fn start_loopback_listener(
    state_dir: &Path,
    port: u16,
    rpc_state_slot: Arc<OnceLock<Arc<DaemonRpcState>>>,
    shutdown: watch::Receiver<bool>,
) -> std::io::Result<(SocketAddr, LocalOwnerInfo)> {
    let listener = TcpListener::bind(("127.0.0.1", port)).await?;
    let addr = listener.local_addr()?;
    let origin = format!("http://127.0.0.1:{}", addr.port());
    let secret = load_or_create_secret(state_dir)?;
    let info = LocalOwnerInfo {
        origin,
        secret: secret.clone(),
    };
    write_local_owner_info(state_dir, &info)?;

    let assets_dir = resolve_web_assets_dir();
    let expected_host = format!("127.0.0.1:{}", addr.port());

    tokio::spawn(async move {
        let mut loop_shutdown = shutdown.clone();
        loop {
            tokio::select! {
                accepted = listener.accept() => {
                    let Ok((stream, _)) = accepted else {
                        break;
                    };
                    let assets = assets_dir.clone();
                    let host = expected_host.clone();
                    let owner_secret = secret.clone();
                    let rpc_slot = Arc::clone(&rpc_state_slot);
                    let conn_shutdown = shutdown.clone();
                    tokio::spawn(async move {
                        let _ = handle_http_connection(
                            stream,
                            &host,
                            &owner_secret,
                            assets.as_deref(),
                            rpc_slot.get().cloned(),
                            conn_shutdown,
                        )
                        .await;
                    });
                }
                _ = loop_shutdown.wait_for(|&v| v) => break,
            }
        }
    });

    Ok((addr, info))
}

/// Reads the persisted `local-owner.json` without creating files.
pub fn read_local_owner_info(state_dir: &Path) -> Option<LocalOwnerInfo> {
    let raw = fs::read_to_string(state_dir.join(LOCAL_OWNER_FILE)).ok()?;
    serde_json::from_str(&raw).ok()
}

fn load_or_create_secret(state_dir: &Path) -> std::io::Result<String> {
    if let Some(existing) = read_local_owner_info(state_dir)
        && !existing.secret.is_empty()
    {
        return Ok(existing.secret);
    }
    // Use UUID v4 (getrandom) to avoid triggering aws-lc-rs RNG seeding on startup (ADR-0072).
    Ok(format!(
        "{}{}",
        Uuid::new_v4().simple(),
        Uuid::new_v4().simple()
    ))
}

fn write_local_owner_info(state_dir: &Path, info: &LocalOwnerInfo) -> std::io::Result<()> {
    let target = state_dir.join(LOCAL_OWNER_FILE);
    let staged = state_dir.join(format!("{LOCAL_OWNER_FILE}.{}.tmp", Uuid::new_v4()));
    let encoded = serde_json::to_string(info)
        .map_err(|err| std::io::Error::new(std::io::ErrorKind::InvalidData, err))?;

    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    opts.mode(0o600);

    let res = (|| -> std::io::Result<()> {
        let mut file = opts.open(&staged)?;
        #[cfg(unix)]
        file.set_permissions(fs::Permissions::from_mode(0o600))?;
        file.write_all(encoded.as_bytes())?;
        file.sync_all()?;
        drop(file);
        fs::rename(&staged, &target)?;
        Ok(())
    })();
    if res.is_err() {
        let _ = fs::remove_file(&staged);
    }
    res
}

/// Searches for Local workbench static assets per ADR-0072:
/// `SIGO_WEB_ASSETS`, next to the executable, runtime store, or workspace build directory.
fn resolve_web_assets_dir() -> Option<PathBuf> {
    if let Ok(explicit) = std::env::var("SIGO_WEB_ASSETS")
        && !explicit.is_empty()
    {
        let p = PathBuf::from(explicit);
        if p.join("index.html").is_file() {
            return Some(p);
        }
    }
    if let Ok(exe) = std::env::current_exe()
        && let Some(dir) = exe.parent()
    {
        let next_to_exe = dir.join("web");
        if next_to_exe.join("index.html").is_file() {
            return Some(next_to_exe);
        }
        // Development checkout layout (`target/{debug,release}/sigo` -> `apps/web/dist`).
        if let Some(root) = dir.parent().and_then(Path::parent) {
            let repo_web = root.join("apps/web/dist");
            if repo_web.join("index.html").is_file() {
                return Some(repo_web);
            }
        }
    }
    None
}

async fn handle_http_connection(
    mut stream: TcpStream,
    expected_host: &str,
    expected_secret: &str,
    assets_dir: Option<&Path>,
    rpc_state: Option<Arc<DaemonRpcState>>,
    shutdown: watch::Receiver<bool>,
) -> std::io::Result<()> {
    let mut buf = [0u8; 4096];
    let n = stream.read(&mut buf).await?;
    if n == 0 {
        return Ok(());
    }
    let req = String::from_utf8_lossy(&buf[..n]);
    let mut lines = req.lines();
    let request_line = lines.next().unwrap_or("");
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let raw_target = parts.next().unwrap_or("/");

    let mut host_ok = false;
    let mut is_ws_upgrade = false;
    for line in lines {
        if line.is_empty() {
            break;
        }
        if let Some((name, value)) = line.split_once(':') {
            if name.eq_ignore_ascii_case("host") {
                let h = value.trim();
                if h == expected_host || h.starts_with("localhost:") {
                    host_ok = true;
                }
            } else if name.eq_ignore_ascii_case("upgrade")
                && value.trim().eq_ignore_ascii_case("websocket")
            {
                is_ws_upgrade = true;
            }
        }
    }
    if !host_ok {
        return write_response(
            &mut stream,
            "403 Forbidden",
            "text/plain; charset=utf-8",
            b"Invalid Host header.",
        )
        .await;
    }

    let path_only = raw_target.split('?').next().unwrap_or("/");
    if method == "GET" && is_ws_upgrade && path_only == LOCAL_CHANNEL_PATH {
        if let Some(state) = rpc_state {
            return handle_local_channel_upgrade(
                stream,
                &req,
                expected_host,
                expected_secret,
                state,
                shutdown,
            )
            .await;
        }
        return write_response(
            &mut stream,
            "503 Service Unavailable",
            "text/plain; charset=utf-8",
            b"Local channel unavailable.",
        )
        .await;
    }

    if method != "GET" && method != "HEAD" {
        return write_response(
            &mut stream,
            "405 Method Not Allowed",
            "text/plain; charset=utf-8",
            b"Method not allowed.",
        )
        .await;
    }

    let (status, content_type, body): (&str, &str, Vec<u8>) =
        if let Some((ct, bytes)) = read_static_asset(assets_dir, path_only) {
            ("200 OK", ct, bytes)
        } else if path_only == "/" || path_only == "/index.html" {
            (
                "200 OK",
                "text/html; charset=utf-8",
                DIAGNOSTIC_HTML.as_bytes().to_vec(),
            )
        } else if path_only == "/appearance-boot.js" {
            (
                "200 OK",
                "application/javascript; charset=utf-8",
                DIAGNOSTIC_BOOT_JS.as_bytes().to_vec(),
            )
        } else {
            (
                "404 Not Found",
                "text/plain; charset=utf-8",
                b"Not found.".to_vec(),
            )
        };

    let reply_body = if method == "HEAD" { &[][..] } else { &body };
    write_response(&mut stream, status, content_type, reply_body).await
}

fn read_static_asset(
    assets_dir: Option<&Path>,
    request_path: &str,
) -> Option<(&'static str, Vec<u8>)> {
    let root = assets_dir?;
    let trimmed = request_path.trim_start_matches('/');
    let rel = if trimmed.is_empty() {
        PathBuf::from("index.html")
    } else {
        PathBuf::from(trimmed)
    };
    // Reject path traversal outside assets directory.
    if rel.components().any(|c| {
        matches!(
            c,
            Component::ParentDir | Component::RootDir | Component::Prefix(_)
        )
    }) {
        return None;
    }
    let full = root.join(&rel);
    let bytes = fs::read(&full).ok()?;
    let ct = match full.extension().and_then(|e| e.to_str()) {
        Some("html") => "text/html; charset=utf-8",
        Some("js" | "mjs") => "application/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json") => "application/json; charset=utf-8",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("woff2") => "font/woff2",
        _ => "application/octet-stream",
    };
    Some((ct, bytes))
}

async fn write_response(
    stream: &mut TcpStream,
    status: &str,
    content_type: &str,
    body: &[u8],
) -> std::io::Result<()> {
    let header = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(header.as_bytes()).await?;
    stream.write_all(body).await?;
    stream.flush().await
}
