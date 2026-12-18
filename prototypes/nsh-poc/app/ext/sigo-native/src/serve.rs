//! Tiny loopback static server for Web surfaces (PROTOTYPE). ADR-0086 wants a `url_scheme`
//! (`sigo-app://web/`); nsh only allows http(s) top-level WebView sources, see the PoC report.
use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::path::PathBuf;
use std::sync::LazyLock;

/// Stand-in for the short-lived Account JWT that Rust `sigo-account-client` would mint (ADR-0086):
/// held natively, handed to Web surfaces over the bridge, checked by `/api/whoami`.
pub static SESSION_TOKEN: LazyLock<String> = LazyLock::new(|| {
    let t = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default();
    format!("poc.{:x}{:x}", t.as_nanos(), std::process::id())
});

fn mime(path: &str) -> &'static str {
    match path.rsplit('.').next().unwrap_or("") {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript",
        "css" => "text/css",
        "json" | "webmanifest" => "application/json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "woff2" => "font/woff2",
        "wasm" => "application/wasm",
        _ => "application/octet-stream",
    }
}

/// Serve `root` on 127.0.0.1 (ephemeral port) with an SPA fallback to index.html. Returns the origin.
pub fn serve(root: String) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    let port = listener.local_addr().expect("addr").port();
    let root = PathBuf::from(root);
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let root = root.clone();
            std::thread::spawn(move || {
                let mut reader = BufReader::new(&stream);
                let mut line = String::new();
                if reader.read_line(&mut line).is_err() {
                    return;
                }
                let mut auth = String::new();
                loop {
                    let mut h = String::new();
                    if reader.read_line(&mut h).map(|n| n <= 2).unwrap_or(true) {
                        break;
                    }
                    if let Some(v) = h.strip_prefix("Authorization:").or_else(|| h.strip_prefix("authorization:")) {
                        auth = v.trim().to_owned();
                    }
                }
                let path = line.split_whitespace().nth(1).unwrap_or("/").split('?').next().unwrap_or("/").to_owned();
                if path == "/api/whoami" {
                    let ok = auth == format!("Bearer {}", *SESSION_TOKEN);
                    let body = if ok { r#"{"user":"poc-user"}"# } else { r#"{"error":"unauthorized"}"# };
                    let mut s = &stream;
                    let _ = write!(
                        s,
                        "HTTP/1.1 {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        if ok { "200 OK" } else { "401 Unauthorized" },
                        body.len(),
                        body
                    );
                    return;
                }
                let rel = path.trim_start_matches('/');
                let mut file = root.join(if rel.is_empty() { "index.html" } else { rel });
                if rel.contains("..") || !file.is_file() {
                    file = root.join("index.html");
                }
                let body = std::fs::read(&file).unwrap_or_default();
                let mut s = &stream;
                let _ = write!(
                    s,
                    "HTTP/1.1 200 OK\r\nContent-Type: {}\r\nContent-Length: {}\r\nConnection: close\r\nCache-Control: no-store\r\n\r\n",
                    mime(&file.to_string_lossy()),
                    body.len()
                );
                let _ = s.write_all(&body);
            });
        }
    });
    format!("http://127.0.0.1:{port}")
}
