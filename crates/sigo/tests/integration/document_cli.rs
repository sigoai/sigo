use std::collections::HashMap;
use std::fs;
use std::io::Write as _;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};

use serde_json::{Value, json};
use sigo_service_client::generate_personal_access_token;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use uuid::Uuid;

#[derive(Clone)]
struct MockDoc {
    id: String,
    short_id: String,
    sort_key: String,
    title: String,
    parent_id: Option<String>,
    project_id: Option<String>,
    created_at: i64,
    updated_at: i64,
    markdown: String,
}

impl MockDoc {
    fn to_list_json(&self) -> Value {
        json!({
            "id": self.id,
            "shortId": self.short_id,
            "parentId": self.parent_id,
            "sortKey": self.sort_key,
            "projectId": self.project_id,
            "title": self.title,
            "icon": null,
            "createdBy": null,
            "lastEditedBy": null,
            "lastEditedAt": self.updated_at,
            "deletedAt": null,
            "deletedBy": null,
            "deletedByName": null,
            "deleteRootId": null,
            "createdAt": self.created_at,
            "updatedAt": self.updated_at,
        })
    }

    fn to_full_json(&self) -> Value {
        json!({
            "id": self.id,
            "shortId": self.short_id,
            "parentId": self.parent_id,
            "sortKey": self.sort_key,
            "projectId": self.project_id,
            "title": self.title,
            "icon": null,
            "createdBy": null,
            "lastEditedBy": null,
            "lastEditedAt": self.updated_at,
            "deletedAt": null,
            "deletedBy": null,
            "deletedByName": null,
            "deleteRootId": null,
            "createdAt": self.created_at,
            "updatedAt": self.updated_at,
            "markdown": self.markdown,
            "plainText": self.markdown,
            "blockCount": 0,
            "wordCount": 0,
            "revisionNumber": 1,
        })
    }
}

struct MockServiceState {
    expected_pat: String,
    origin: String,
    workspace_id: String,
    workspace_role: String,
    documents: HashMap<String, MockDoc>,
    force_conflict: bool,
    web_origin: String,
}

fn spawn_mock_service(
    state: Arc<Mutex<MockServiceState>>,
) -> (String, std::thread::JoinHandle<()>) {
    let (addr_tx, addr_rx) = std::sync::mpsc::channel();
    let handle = std::thread::spawn(move || {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async move {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let origin = format!("http://{addr}");
            state.lock().unwrap().origin.clone_from(&origin);
            addr_tx.send(origin).unwrap();

            loop {
                let Ok((mut stream, _)) = listener.accept().await else {
                    break;
                };
                let state = Arc::clone(&state);
                tokio::spawn(async move {
                    let mut buf = Vec::new();
                    let mut tmp = [0u8; 4096];
                    let header_end;
                    loop {
                        let Ok(n) = stream.read(&mut tmp).await else {
                            return;
                        };
                        if n == 0 {
                            return;
                        }
                        buf.extend_from_slice(&tmp[..n]);
                        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                            header_end = pos + 4;
                            break;
                        }
                    }

                    let header_text = String::from_utf8_lossy(&buf[..header_end]).into_owned();
                    let mut lines = header_text.lines();
                    let request_line = lines.next().unwrap_or("");
                    let mut parts = request_line.split_whitespace();
                    let method = parts.next().unwrap_or("");
                    let path = parts.next().unwrap_or("/");

                    let mut content_length = 0usize;
                    let mut auth_header = String::new();
                    for line in lines {
                        if let Some((k, v)) = line.split_once(':') {
                            if k.eq_ignore_ascii_case("content-length") {
                                content_length = v.trim().parse().unwrap_or(0);
                            } else if k.eq_ignore_ascii_case("authorization") {
                                auth_header = v.trim().to_owned();
                            }
                        }
                    }

                    while buf.len() < header_end + content_length {
                        let Ok(n) = stream.read(&mut tmp).await else {
                            return;
                        };
                        if n == 0 {
                            break;
                        }
                        buf.extend_from_slice(&tmp[..n]);
                    }
                    let body_bytes = &buf[header_end..header_end + content_length];
                    let body_json: Value = serde_json::from_slice(body_bytes).unwrap_or(Value::Null);

                    let (status, response_body) =
                        handle_mock_request(&state, method, path, &auth_header, &body_json);

                    let encoded = serde_json::to_vec(&response_body).unwrap();
                    let resp = format!(
                        "HTTP/1.1 {status} OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        encoded.len()
                    );
                    let _ = stream.write_all(resp.as_bytes()).await;
                    let _ = stream.write_all(&encoded).await;
                });
            }
        });
    });
    let origin = addr_rx.recv().unwrap();
    (origin, handle)
}

fn handle_mock_request(
    state: &Arc<Mutex<MockServiceState>>,
    method: &str,
    path: &str,
    auth: &str,
    body: &Value,
) -> (u16, Value) {
    if path == "/.well-known/sigo" {
        let guard = state.lock().unwrap();
        return (
            200,
            json!({
                "service": "sigo",
                "version": 2,
                "providers": ["github"],
                "jwks": format!("{}/.well-known/jwks.json", guard.origin),
                "web": guard.web_origin,
                "relay": "https://relay.example.test"
            }),
        );
    }

    let expected_auth = format!("Bearer {}", state.lock().unwrap().expected_pat);
    if auth != expected_auth {
        return (401, json!({ "error": "unauthorized" }));
    }

    if path == "/api/auth/get-session" {
        return (
            200,
            json!({
                "user": {
                    "id": "acct-doc-test",
                    "name": "Doc Tester",
                    "email": "tester@example.test"
                },
                "session": {
                    "id": "sess-1",
                    "expiresAt": "2099-01-01T00:00:00.000Z"
                }
            }),
        );
    }

    let mut guard = state.lock().unwrap();
    let ws_id = guard.workspace_id.clone();

    if path == "/v1/workspaces" && method == "GET" {
        return (
            200,
            json!([{
                "id": ws_id,
                "name": "Handbook",
                "key": "HAN",
                "color": "tile-1",
                "version": 1,
                "role": guard.workspace_role,
                "memberCount": 1,
                "membersCanInvite": true,
                "canInvite": guard.workspace_role == "owner",
                "createdAt": 1_700_000_000_000_i64,
                "updatedAt": 1_700_000_000_000_i64
            }]),
        );
    }

    if method == "GET" && path == format!("/v1/workspaces/{}/recovery", guard.workspace_id) {
        return (
            200,
            json!({"version":1,"phase":"open","recoveryGeneration":1}),
        );
    }
    let query_path = format!("/v1/workspaces/{ws_id}/sync/rpc/query");
    if path == query_path && method == "POST" {
        let query_type = body
            .pointer("/json/type")
            .and_then(Value::as_str)
            .unwrap_or("");
        if query_type == "documents.list" {
            let items: Vec<Value> = guard
                .documents
                .values()
                .map(MockDoc::to_list_json)
                .collect();
            return (
                200,
                json!({ "json": { "recoveryGeneration":1, "result": items } }),
            );
        }
        if query_type == "documents.get" {
            let doc_id = body
                .pointer("/json/payload")
                .and_then(Value::as_str)
                .unwrap_or("");
            let res = guard
                .documents
                .get(doc_id)
                .map_or(Value::Null, MockDoc::to_full_json);
            return (
                200,
                json!({ "json": { "recoveryGeneration":1, "result": res } }),
            );
        }
    }

    let mutate_path = format!("/v1/workspaces/{ws_id}/sync/rpc/mutate");
    if path == mutate_path && method == "POST" {
        let mutation_id = body
            .pointer("/json/mutationId")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned();
        let mutation_type = body
            .pointer("/json/type")
            .and_then(Value::as_str)
            .unwrap_or("");
        if mutation_type == "documents.create" {
            let id = body
                .pointer("/json/payload/id")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();
            let title = body
                .pointer("/json/payload/title")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();
            let parent_id = body
                .pointer("/json/payload/parentId")
                .and_then(Value::as_str)
                .map(ToOwned::to_owned);
            let sort_key = body
                .pointer("/json/payload/sortKey")
                .and_then(Value::as_str)
                .unwrap_or("aV")
                .to_owned();
            let compact: String = id.chars().filter(|&c| c != '-').collect();
            let short_id = compact[compact.len().saturating_sub(12)..].to_ascii_lowercase();
            let doc = MockDoc {
                id: id.clone(),
                short_id,
                sort_key,
                title,
                parent_id,
                project_id: None,
                created_at: 1_700_000_000_500,
                updated_at: 1_700_000_000_500,
                markdown: String::new(),
            };
            let doc_json = doc.to_list_json();
            guard.documents.insert(id, doc);
            return (
                200,
                json!({
                    "json": {
                        "recoveryGeneration": 1,
                        "mutationId": mutation_id,
                        "seq": 10,
                        "result": { "document": doc_json },
                        "changes": [],
                        "deduplicated": false
                    }
                }),
            );
        }
    }

    let room_prefix = format!("/v1/workspaces/{ws_id}/rooms/document-body%3A");
    if let Some(rest) = path.strip_prefix(&room_prefix)
        && let Some(doc_id) = rest.strip_suffix("/document")
    {
        if method == "GET" {
            if let Some(doc) = guard.documents.get(doc_id) {
                return (
                    200,
                    json!({
                        "base": "AQIDBA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
                        "markdown": doc.markdown
                    }),
                );
            }
            return (404, json!({ "error": "not_found" }));
        }
        if method == "POST" {
            if guard.force_conflict {
                return (
                    409,
                    json!({
                        "kind": "conflict",
                        "conflicts": [{
                            "id": 0,
                            "fingerprint": "a".repeat(64),
                            "mine": "Draft Alpha",
                            "theirs": "Live Alpha"
                        }]
                    }),
                );
            }
            let markdown = body
                .get("markdown")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();
            if let Some(doc) = guard.documents.get_mut(doc_id) {
                doc.markdown.clone_from(&markdown);
                return (200, json!({ "kind": "saved", "markdown": markdown }));
            }
            return (404, json!({ "error": "not_found" }));
        }
    }

    (404, json!({ "error": "not_found" }))
}

fn temp_dir(prefix: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "{prefix}-{}-{}",
        std::process::id(),
        Uuid::new_v4()
    ));
    fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn document_cli_full_lifecycle_json_cjk_web_and_conflict() {
    let test_pat = generate_personal_access_token()
        .unwrap()
        .expose_secret()
        .to_owned();
    let state = Arc::new(Mutex::new(MockServiceState {
        expected_pat: test_pat.clone(),
        origin: String::new(),
        workspace_id: "ws-han-1".to_owned(),
        workspace_role: "owner".to_owned(),
        documents: HashMap::new(),
        force_conflict: false,
        web_origin: "https://web.example.test".to_owned(),
    }));
    let (origin, _server) = spawn_mock_service(Arc::clone(&state));
    let root = temp_dir("sigo-doc-cli-lifecycle");
    let state_dir = root.join("state");

    let run = |args: &[&str], stdin_data: Option<&str>, extra_path: Option<&str>| {
        let mut cmd = Command::new(env!("CARGO_BIN_EXE_sigo"));
        cmd.args(args)
            .env("PATH", crate::path_with_fake_opener())
            .env("HOME", &root)
            .env("SIGO_STATE_DIR", &state_dir)
            .env("SIGO_SERVICE_ORIGIN", &origin)
            .env("SIGO_TOKEN", &test_pat)
            .env("SIGO_WORKSPACE", "HAN")
            .env("NO_COLOR", "1");
        if let Some(p) = extra_path {
            cmd.env("PATH", p);
        }
        if stdin_data.is_some() {
            cmd.stdin(Stdio::piped());
        } else {
            cmd.stdin(Stdio::null());
        }
        cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut child = cmd.spawn().unwrap();
        if let Some(data) = stdin_data {
            // A refusal can end the program before it reads its input; the exit code then tells the result.
            if let Err(error) = child.stdin.take().unwrap().write_all(data.as_bytes()) {
                assert_eq!(error.kind(), std::io::ErrorKind::BrokenPipe);
            }
        }
        child.wait_with_output().unwrap()
    };

    // 1. Omitted selector on non-TTY -> exit 2 (usage).
    let missing_sel = run(&["document", "view", "--json"], None, None);
    assert_eq!(missing_sel.status.code(), Some(2));
    let body: Value = serde_json::from_slice(&missing_sel.stdout).unwrap();
    assert_eq!(body["schemaVersion"], 1);
    assert_eq!(body["type"], "error");
    assert_eq!(body["error"]["code"], "usage");
    assert_eq!(body["error"]["next"], "sigo document list");

    // 2. Empty list.
    let empty_list = run(&["document", "list", "--json"], None, None);
    assert_eq!(empty_list.status.code(), Some(0));
    let list_json: Value = serde_json::from_slice(&empty_list.stdout).unwrap();
    assert_eq!(list_json["schemaVersion"], 1);
    assert_eq!(list_json["type"], "document_list");
    assert_eq!(list_json["documents"].as_array().unwrap().len(), 0);
    assert!(list_json["cache"].is_null());

    // 3. Create CJK document and child document by CJK parent title.
    let created = run(
        &["document", "create", "中文操作手册", "--json"],
        None,
        None,
    );
    assert_eq!(created.status.code(), Some(0));
    let created_json: Value = serde_json::from_slice(&created.stdout).unwrap();
    assert_eq!(created_json["schemaVersion"], 1);
    assert_eq!(created_json["type"], "document_create");
    assert_eq!(created_json["queued"], false);
    assert_eq!(created_json["document"]["title"], "中文操作手册");
    assert!(created_json["document"]["parentId"].is_null());
    assert!(created_json["document"]["projectId"].is_null());
    assert!(created_json["document"]["markdown"].is_null());
    let doc_id = created_json["id"].as_str().unwrap().to_owned();
    let doc_short_id = created_json["document"]["shortId"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(Uuid::parse_str(&doc_id).unwrap().get_version_num(), 7);
    assert_eq!(doc_short_id.len(), 12);

    let child = run(
        &[
            "document",
            "create",
            "备份步骤",
            "--parent",
            "中文操作手册",
            "--json",
        ],
        None,
        None,
    );
    assert_eq!(child.status.code(), Some(0));
    let child_json: Value = serde_json::from_slice(&child.stdout).unwrap();
    assert_eq!(child_json["document"]["parentId"], doc_id);

    // 4. Edit via --stdin with CJK Markdown.
    let edited = run(
        &["document", "edit", &doc_id, "--stdin", "--json"],
        Some("## 恢复步骤\n\n从备份开始。"),
        None,
    );
    assert_eq!(edited.status.code(), Some(0));
    let edited_json: Value = serde_json::from_slice(&edited.stdout).unwrap();
    assert_eq!(edited_json["schemaVersion"], 1);
    assert_eq!(edited_json["type"], "document_edit");
    assert_eq!(edited_json["id"], doc_id);
    assert_eq!(edited_json["markdown"], "## 恢复步骤\n\n从备份开始。");

    // 5. View by CJK title (human + JSON).
    let viewed_text = run(&["document", "view", "中文操作手册"], None, None);
    assert_eq!(viewed_text.status.code(), Some(0));
    assert_eq!(
        String::from_utf8(viewed_text.stdout).unwrap(),
        "## 恢复步骤\n\n从备份开始。\n"
    );

    let viewed_json = run(&["document", "view", "中文操作手册", "--json"], None, None);
    assert_eq!(viewed_json.status.code(), Some(0));
    let vj: Value = serde_json::from_slice(&viewed_json.stdout).unwrap();
    assert_eq!(vj["schemaVersion"], 1);
    assert_eq!(vj["type"], "document_view");
    assert_eq!(vj["document"]["id"], doc_id);
    assert_eq!(vj["document"]["markdown"], "## 恢复步骤\n\n从备份开始。");

    // 6. `--web` launches browser with exact `page=<id>` URL and strips `SIGO_TOKEN` from browser env.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let launcher_name = if cfg!(target_os = "macos") {
            "open"
        } else {
            "xdg-open"
        };
        let launcher = root.join(launcher_name);
        let url_out = root.join("browser-url");
        let tok_out = root.join("browser-token");
        fs::write(
            &launcher,
            format!(
                "#!/bin/sh\nprintf '%s' \"$1\" > \"{}\"\nprintf '%s' \"${{SIGO_TOKEN-UNSET}}\" > \"{}\"\n",
                url_out.display(),
                tok_out.display()
            ),
        )
        .unwrap();
        fs::set_permissions(&launcher, fs::Permissions::from_mode(0o700)).unwrap();

        let path_env = format!(
            "{}:{}",
            root.display(),
            std::env::var("PATH").unwrap_or_default()
        );
        let web_out = run(
            &["document", "view", "中文操作手册", "--web", "--json"],
            None,
            Some(&path_env),
        );
        assert_eq!(
            web_out.status.code(),
            Some(0),
            "stderr: {}",
            String::from_utf8_lossy(&web_out.stderr)
        );
        let web_json: Value = serde_json::from_slice(&web_out.stdout).unwrap();
        assert_eq!(web_json["schemaVersion"], 1);
        assert_eq!(web_json["type"], "web_open");
        let href = web_json["url"].as_str().unwrap();
        assert_eq!(fs::read_to_string(&url_out).unwrap(), href);
        assert_eq!(fs::read_to_string(&tok_out).unwrap(), "UNSET");
        let parsed = url::Url::parse(href).unwrap();
        assert_eq!(
            parsed.origin().ascii_serialization(),
            "https://web.example.test"
        );
        let params: HashMap<String, String> = parsed.query_pairs().into_owned().collect();
        assert_eq!(
            params.get("workspaces").map(String::as_str),
            Some("ws-han-1")
        );
        let expected_doc_ref = format!("document-{doc_short_id}");
        assert_eq!(
            params.get("document").map(String::as_str),
            Some(expected_doc_ref.as_str())
        );
        assert!(!params.contains_key("page"));
        assert_eq!(
            params.get("service").map(String::as_str),
            Some(origin.as_str())
        );
        assert!(!params.contains_key("token"));
    }

    // 7. Oversized > 512 KiB stdin fails with exit 2 (usage).
    let oversized = "x".repeat(512 * 1024 + 10);
    let too_big = run(
        &["document", "edit", &doc_id, "--stdin", "--json"],
        Some(&oversized),
        None,
    );
    assert_eq!(too_big.status.code(), Some(2));
    let too_big_json: Value = serde_json::from_slice(&too_big.stdout).unwrap();
    assert_eq!(too_big_json["error"]["code"], "usage");

    // 8. Non-TTY edit conflict fails closed with exit 8 (`document_conflict`).
    state.lock().unwrap().force_conflict = true;
    let conflict = run(
        &["document", "edit", &doc_id, "--stdin", "--json"],
        Some("Draft Alpha"),
        None,
    );
    assert_eq!(conflict.status.code(), Some(8));
    let conflict_json: Value = serde_json::from_slice(&conflict.stdout).unwrap();
    assert_eq!(conflict_json["schemaVersion"], 1);
    assert_eq!(conflict_json["error"]["code"], "document_conflict");

    // 9. Guest workspace rejects create & edit with exit 2 (usage).
    state.lock().unwrap().workspace_role = "guest".to_owned();
    let guest_create = run(&["document", "create", "Blocked", "--json"], None, None);
    assert_eq!(guest_create.status.code(), Some(2));
    let guest_edit = run(
        &["document", "edit", &doc_id, "--stdin", "--json"],
        Some("x"),
        None,
    );
    assert_eq!(guest_edit.status.code(), Some(2));

    let _ = fs::remove_dir_all(&root);
}

#[cfg(unix)]
#[test]
fn document_edit_editor_strips_sigo_token_and_uses_0600_temp_file() {
    use std::os::unix::fs::PermissionsExt;

    if Command::new("python3")
        .args(["-c", "import pty"])
        .status()
        .is_err_and(|_| true)
    {
        return;
    }

    let doc_id = Uuid::new_v4().to_string();
    let mut docs = HashMap::new();
    docs.insert(
        doc_id.clone(),
        MockDoc {
            id: doc_id.clone(),
            short_id: doc_id.replace('-', "")[20..32].to_ascii_lowercase(),
            sort_key: "aV".to_owned(),
            title: "Runbook".to_owned(),
            parent_id: None,
            project_id: None,
            created_at: 1_700_000_000_000,
            updated_at: 1_700_000_000_000,
            markdown: "Initial body".to_owned(),
        },
    );
    let test_pat = generate_personal_access_token()
        .unwrap()
        .expose_secret()
        .to_owned();
    let state = Arc::new(Mutex::new(MockServiceState {
        expected_pat: test_pat.clone(),
        origin: String::new(),
        workspace_id: "ws-han-2".to_owned(),
        workspace_role: "owner".to_owned(),
        documents: docs,
        force_conflict: false,
        web_origin: "https://web.example.test".to_owned(),
    }));
    let (origin, _server) = spawn_mock_service(Arc::clone(&state));
    let root = temp_dir("sigo-doc-editor-security");
    let state_dir = root.join("state");
    let report_file = root.join("editor-report.txt");
    let editor_script = root.join("mock-editor.sh");

    fs::write(
        &editor_script,
        format!(
            "#!/bin/sh\n\
             tag=\"$1\"\n\
             target=\"$2\"\n\
             dir=$(dirname \"$target\")\n\
             file_mode=$(python3 -c 'import os,sys; print(oct(os.stat(sys.argv[1]).st_mode & 0o777))' \"$target\")\n\
             dir_mode=$(python3 -c 'import os,sys; print(oct(os.stat(sys.argv[1]).st_mode & 0o777))' \"$dir\")\n\
             printf 'tag=%s\\ntoken=%s\\nfile_mode=%s\\ndir_mode=%s\\ndir=%s\\n' \"$tag\" \"${{SIGO_TOKEN-UNSET}}\" \"$file_mode\" \"$dir_mode\" \"$dir\" > \"{}\"\n\
             printf 'Edited via $EDITOR\\n' > \"$target\"\n",
            report_file.display()
        ),
    )
    .unwrap();
    fs::set_permissions(&editor_script, fs::Permissions::from_mode(0o700)).unwrap();

    // Run `sigo document edit <id>` inside a real pseudo-terminal so stdin is a TTY and `$EDITOR` is launched.
    let pty_runner = r#"
import os, pty, select, sys
pid, master = pty.fork()
if pid == 0:
    os.execv(sys.argv[1], sys.argv[1:])
chunks = []
while True:
    r, _, _ = select.select([master], [], [], 10.0)
    if not r:
        break
    try:
        data = os.read(master, 4096)
    except OSError:
        break
    if not data:
        break
    chunks.append(data)
_, status = os.waitpid(pid, 0)
sys.stdout.buffer.write(b"".join(chunks))
sys.exit(os.waitstatus_to_exitcode(status))
"#;

    let editor_cmd = format!("{} --flag-ok", editor_script.display());
    let out = Command::new("python3")
        .args([
            "-c",
            pty_runner,
            env!("CARGO_BIN_EXE_sigo"),
            "document",
            "edit",
            &doc_id,
        ])
        .env("HOME", &root)
        .env("SIGO_STATE_DIR", &state_dir)
        .env("SIGO_SERVICE_ORIGIN", &origin)
        .env("SIGO_TOKEN", &test_pat)
        .env("SIGO_WORKSPACE", "HAN")
        .env("EDITOR", &editor_cmd)
        .output()
        .unwrap();

    assert_eq!(
        out.status.code(),
        Some(0),
        "editor edit failed: {}",
        String::from_utf8_lossy(&out.stdout)
    );
    let report = fs::read_to_string(&report_file).unwrap();
    assert!(report.contains("tag=--flag-ok\n"), "report:\n{report}");
    assert!(
        report.contains("token=UNSET\n"),
        "SIGO_TOKEN leaked to $EDITOR!\n{report}"
    );
    assert!(
        report.contains("file_mode=0o600\n"),
        "temp file was not 0600!\n{report}"
    );
    assert!(
        report.contains("dir_mode=0o700\n"),
        "temp dir was not 0700!\n{report}"
    );

    // Temp directory must be cleaned up after editor exits.
    let temp_dir_line = report
        .lines()
        .find_map(|l| l.strip_prefix("dir="))
        .expect("dir= line in report");
    assert!(
        !PathBuf::from(temp_dir_line).exists(),
        "temp editor directory was not cleaned up: {temp_dir_line}"
    );

    // Saved Markdown reached the mock Service.
    assert_eq!(
        state
            .lock()
            .unwrap()
            .documents
            .get(&doc_id)
            .unwrap()
            .markdown,
        "Edited via $EDITOR\n"
    );

    let _ = fs::remove_dir_all(&root);
}
