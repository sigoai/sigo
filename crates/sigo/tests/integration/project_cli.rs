use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::process::Command;
use std::sync::{Arc, Mutex};

use serde_json::{Value, json};
use sigo_service_client::generate_personal_access_token;
use sigo_workspace_replica::{
    ProjectOverlay, WorkspaceProject, apply_project_overlay, create_workspace_project_from_payload,
    deleted_project_message, update_fields_from_payload,
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use uuid::Uuid;

struct MockServiceState {
    expected_pat: String,
    account_id: sigo_types::id::AccountId,
    account_name: String,
    origin: String,
    workspace_id: String,
    workspace_role: String,
    projects: HashMap<String, WorkspaceProject>,
    seq: i64,
    web_origin: String,
    forbid_restore: bool,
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
                "relay": "https://relay.example.test",
            }),
        );
    }

    let mut guard = state.lock().unwrap();
    let expected = format!("Bearer {}", guard.expected_pat);
    if auth != expected {
        return (401, json!({ "error": "unauthorized" }));
    }

    if method == "GET" && path == "/api/auth/get-session" {
        return (
            200,
            json!({
                "user": {
                    "id": guard.account_id,
                    "email": "pay@example.test",
                    "name": guard.account_name,
                },
                "session": {
                    "id": "sess-1",
                    "expiresAt": "2099-01-01T00:00:00.000Z"
                }
            }),
        );
    }

    if method == "GET" && path == "/v1/workspaces" {
        return (
            200,
            json!([{
                "id": guard.workspace_id,
                "name": "Payments",
                "key": "PAY",
                "address": "payments",
                "color": "tile-1",
                "version": 1,
                "role": guard.workspace_role,
                "memberCount": 1,
                "membersCanInvite": true,
                "canInvite": guard.workspace_role == "owner",
                "createdAt": 1_700_000_000_000_i64,
                "updatedAt": 1_700_000_000_000_i64,
            }]),
        );
    }

    if method == "GET" && path == format!("/v1/workspaces/{}/recovery", guard.workspace_id) {
        return (
            200,
            json!({
                "version": 1,
                "phase": "open",
                "recoveryGeneration": 1,
                "timeline": {
                    "pointAt": 1_797_850_800_000_i64,
                    "frozenAt": 1_798_110_000_000_i64,
                    "updatedAt": 1_798_110_000_000_i64,
                },
            }),
        );
    }
    let pull_path = format!("/v1/workspaces/{}/sync/rpc/pull", guard.workspace_id);
    if method == "POST" && path == pull_path {
        let projects: Vec<Value> = guard
            .projects
            .values()
            .map(|p| serde_json::to_value(p).unwrap())
            .collect();
        return (
            200,
            json!({
                "json": {
                    "recoveryGeneration": 1,
                    "mode": "snapshot",
                    "seq": guard.seq,
                    "workspaceKey": "PAY",
                    "role": guard.workspace_role,
                    "collections": [
                        { "collection": "projects", "items": projects },
                        { "collection": "tasks", "items": [] },
                        { "collection": "task_statuses", "items": [] }
                    ]
                }
            }),
        );
    }

    let mutate_path = format!("/v1/workspaces/{}/sync/rpc/mutate", guard.workspace_id);
    if method == "POST" && path == mutate_path {
        if guard.workspace_role == "guest" {
            return (
                403,
                json!({
                    "json": {
                        "code": "GUEST_READ_ONLY",
                        "message": "Guests have read-only access."
                    }
                }),
            );
        }
        let inner = body.get("json").cloned().unwrap_or(Value::Null);
        let mutation_id = inner
            .get("mutationId")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned();
        let mtype = inner.get("type").and_then(Value::as_str).unwrap_or("");
        let payload = inner.get("payload").cloned().unwrap_or(Value::Null);
        let now = 1_700_000_005_000_i64 + guard.seq;

        match mtype {
            "projects.create" => {
                let actor_id = guard.account_id.clone();
                let Some(proj) =
                    create_workspace_project_from_payload(&payload, Some(&actor_id), now)
                else {
                    return (
                        400,
                        json!({
                            "json": {
                                "code": "INVALID_MUTATION",
                                "message": "Invalid Project fields."
                            }
                        }),
                    );
                };
                guard.seq += 1;
                guard.projects.insert(proj.id.to_string(), proj.clone());
                return (
                    200,
                    json!({
                        "json": {
                            "recoveryGeneration": 1,
                            "mutationId": mutation_id,
                            "seq": guard.seq,
                            "result": { "project": proj },
                            "changes": [],
                            "deduplicated": false,
                        }
                    }),
                );
            }
            "projects.update" => {
                let id = payload.get("id").and_then(Value::as_str).unwrap_or("");
                let Some(existing) = guard.projects.get(id).cloned() else {
                    return (
                        404,
                        json!({
                            "json": {
                                "code": "NOT_FOUND",
                                "message": "No Project matches that ID."
                            }
                        }),
                    );
                };
                if existing.deleted_at.is_some() {
                    return (
                        409,
                        json!({
                            "json": {
                                "code": "CONFLICT",
                                "message": deleted_project_message(&existing),
                            }
                        }),
                    );
                }
                let Some(fields) = update_fields_from_payload(&payload) else {
                    return (
                        400,
                        json!({
                            "json": {
                                "code": "INVALID_MUTATION",
                                "message": "Invalid Project fields."
                            }
                        }),
                    );
                };
                let updated =
                    apply_project_overlay(&existing, ProjectOverlay::Update { now, fields });
                guard.seq += 1;
                guard
                    .projects
                    .insert(updated.id.to_string(), updated.clone());
                return (
                    200,
                    json!({
                        "json": {
                            "recoveryGeneration": 1,
                            "mutationId": mutation_id,
                            "seq": guard.seq,
                            "result": { "project": updated },
                            "changes": [],
                            "deduplicated": false,
                        }
                    }),
                );
            }
            "projects.delete" => {
                let id = payload.get("id").and_then(Value::as_str).unwrap_or("");
                let Some(existing) = guard.projects.get(id).cloned() else {
                    return (
                        404,
                        json!({
                            "json": {
                                "code": "NOT_FOUND",
                                "message": "No Project matches that ID."
                            }
                        }),
                    );
                };
                let deleted = apply_project_overlay(
                    &existing,
                    ProjectOverlay::Delete {
                        now,
                        actor_id: Some(guard.account_id.clone()),
                        actor_name: Some(guard.account_name.clone()),
                    },
                );
                guard.seq += 1;
                guard
                    .projects
                    .insert(deleted.id.to_string(), deleted.clone());
                return (
                    200,
                    json!({
                        "json": {
                            "recoveryGeneration": 1,
                            "mutationId": mutation_id,
                            "seq": guard.seq,
                            "result": { "project": deleted },
                            "changes": [],
                            "deduplicated": false,
                        }
                    }),
                );
            }
            "projects.restore" => {
                if guard.forbid_restore {
                    return (
                        403,
                        json!({
                            "json": {
                                "code": "FORBIDDEN",
                                "message": "Only the Project lead or a Workspace Owner can do this."
                            }
                        }),
                    );
                }
                let id = payload.get("id").and_then(Value::as_str).unwrap_or("");
                let Some(existing) = guard.projects.get(id).cloned() else {
                    return (
                        404,
                        json!({
                            "json": {
                                "code": "NOT_FOUND",
                                "message": "No Project matches that ID."
                            }
                        }),
                    );
                };
                let restored = apply_project_overlay(&existing, ProjectOverlay::Restore { now });
                guard.seq += 1;
                guard
                    .projects
                    .insert(restored.id.to_string(), restored.clone());
                return (
                    200,
                    json!({
                        "json": {
                            "recoveryGeneration": 1,
                            "mutationId": mutation_id,
                            "seq": guard.seq,
                            "result": { "project": restored },
                            "changes": [],
                            "deduplicated": false,
                        }
                    }),
                );
            }
            _ => {
                return (400, json!({ "json": { "code": "INVALID_MUTATION" } }));
            }
        }
    }

    (404, json!({ "error": "not_found" }))
}

fn sigo_bin() -> PathBuf {
    PathBuf::from(env!("CARGO_BIN_EXE_sigo"))
}

fn run_sigo(
    state_dir: &PathBuf,
    origin: &str,
    token: &str,
    extra_env: &[(&str, &str)],
    args: &[&str],
) -> (i32, String, String) {
    let mut cmd = Command::new(sigo_bin());
    cmd.args(args)
        .env("PATH", crate::path_with_fake_opener())
        .env_remove("CODEX_CI")
        .env_remove("CODEX_THREAD_ID")
        .env_remove("CODEX_SANDBOX")
        .env("SIGO_STATE_DIR", state_dir)
        .env("SIGO_SERVICE_ORIGIN", origin)
        .env("SIGO_TOKEN", token)
        .env("SIGO_WORKSPACE", "PAY")
        .env("SIGO_CORE_SOCKETS", "[]")
        .env("SIGO_DAEMON_MANAGED", "");
    for (k, v) in extra_env {
        cmd.env(k, v);
    }
    let output = cmd.output().expect("spawn sigo");
    (
        output.status.code().unwrap_or(-1),
        String::from_utf8_lossy(&output.stdout).into_owned(),
        String::from_utf8_lossy(&output.stderr).into_owned(),
    )
}

#[test]
fn project_cli_crud_delete_restore_errors_and_web_links() {
    let pat = generate_personal_access_token()
        .unwrap()
        .expose_secret()
        .to_owned();
    let state = Arc::new(Mutex::new(MockServiceState {
        expected_pat: pat.clone(),
        account_id: "acct_owner".parse().unwrap(),
        account_name: "Alice".to_owned(),
        origin: String::new(),
        workspace_id: Uuid::new_v4().to_string(),
        workspace_role: "owner".to_owned(),
        projects: HashMap::new(),
        seq: 1,
        web_origin: "https://web.example.test".to_owned(),
        forbid_restore: false,
    }));
    let (origin, _handle) = spawn_mock_service(Arc::clone(&state));
    let root = PathBuf::from("/tmp").join(format!("sigo-project-cli-test-{}", Uuid::new_v4()));
    let state_dir = root.join("state");
    fs::create_dir_all(&root).unwrap();

    let (code, stdout, stderr) = run_sigo(
        &state_dir,
        &origin,
        &pat,
        &[("TZ", "Asia/Shanghai")],
        &["workspace", "recovery"],
    );
    assert_eq!(code, 0, "{stderr}");
    assert!(
        stdout.contains("2026-12-21 19:00") && stdout.contains("2026-12-24 19:00"),
        "{stdout}"
    );
    assert!(stdout.contains("sigo workspace unsent"));

    for verb in ["create", "edit"] {
        let (code, stdout, _) = run_sigo(
            &state_dir,
            &origin,
            &pat,
            &[],
            &[
                "project",
                verb,
                "Payments v2",
                "--status",
                "backlog",
                "--json",
            ],
        );
        assert_eq!(code, 2, "{stdout}");
        let rejected: Value = serde_json::from_str(&stdout).unwrap();
        assert_eq!(
            rejected["error"]["message"],
            "Choose a Project status: planned, in_progress, paused, completed, or canceled."
        );
    }

    // 1. Create with metadata & SCP repo normalization
    let (code, stdout, stderr) = run_sigo(
        &state_dir,
        &origin,
        &pat,
        &[],
        &[
            "project",
            "create",
            "Payments v2",
            "--status",
            "planned",
            "--color",
            "tile-3",
            "--summary",
            "Reconcile payments",
            "--repository",
            "git@github.com:acme/pay.git",
            "--json",
        ],
    );
    assert_eq!(code, 0, "stderr={stderr} stdout={stdout}");
    let created: Value = serde_json::from_str(&stdout).unwrap();
    assert_eq!(created["schemaVersion"], 1);
    assert_eq!(created["type"], "project_write");
    assert_eq!(created["operation"], "create");
    assert_eq!(created["queued"], false);
    assert_eq!(created["project"]["name"], "Payments v2");
    assert_eq!(created["project"]["color"], "tile-3");
    assert_eq!(
        created["project"]["repositories"],
        json!(["github.com/acme/pay"])
    );
    let short_id = created["project"]["shortId"].as_str().unwrap().to_owned();
    let project_id = created["project"]["id"].as_str().unwrap().to_owned();

    // 2. List & Edit
    let (code, stdout, _) = run_sigo(
        &state_dir,
        &origin,
        &pat,
        &[],
        &["project", "list", "--json"],
    );
    assert_eq!(code, 0);
    let listed: Value = serde_json::from_str(&stdout).unwrap();
    assert_eq!(listed["type"], "project_list");
    assert!(listed["cache"].is_null());
    assert_eq!(listed["projects"].as_array().unwrap().len(), 1);

    let (code, stdout, stderr) = run_sigo(
        &state_dir,
        &origin,
        &pat,
        &[],
        &[
            "project",
            "edit",
            &short_id,
            "--name",
            "12345678-1234-4234-8234",
            "--status",
            "In Progress",
            "--target-date",
            "2027-01-14",
            "--json",
        ],
    );
    assert_eq!(code, 0, "stderr={stderr} stdout={stdout}");
    let edited: Value = serde_json::from_str(&stdout).unwrap();
    assert_eq!(edited["operation"], "edit");
    assert_eq!(edited["project"]["status"], "in_progress");
    assert_eq!(edited["project"]["targetDate"], "2027-01-14");

    // 3. Invalid repository rejected with exit code 2
    let (code, _, _) = run_sigo(
        &state_dir,
        &origin,
        &pat,
        &[],
        &[
            "project",
            "edit",
            &short_id,
            "--repository",
            "/github.com/acme/local",
            "--json",
        ],
    );
    assert_eq!(code, 2);

    // 4. Delete requires --yes in non-TTY
    let (code, stdout, _) = run_sigo(
        &state_dir,
        &origin,
        &pat,
        &[],
        &["project", "delete", &project_id, "--json"],
    );
    assert_eq!(code, 2);
    let err_json: Value = serde_json::from_str(&stdout).unwrap();
    assert_eq!(
        err_json["error"]["message"],
        "This operation requires confirmation."
    );

    // 5. Delete with --yes succeeds and preserves server error messages on edit/forbidden restore
    let (code, stdout, _) = run_sigo(
        &state_dir,
        &origin,
        &pat,
        &[],
        &["project", "delete", &project_id, "--yes", "--json"],
    );
    assert_eq!(code, 0);
    let deleted: Value = serde_json::from_str(&stdout).unwrap();
    assert_eq!(deleted["operation"], "delete");
    assert_eq!(deleted["project"]["deletedByName"], "Alice");

    let (code, stdout, _) = run_sigo(
        &state_dir,
        &origin,
        &pat,
        &[],
        &[
            "project",
            "edit",
            &project_id,
            "--status",
            "completed",
            "--json",
        ],
    );
    assert_eq!(code, 2);
    let edit_deleted: Value = serde_json::from_str(&stdout).unwrap();
    assert_eq!(
        edit_deleted["error"]["message"],
        "12345678-1234-4234-8234 was deleted by Alice."
    );

    state.lock().unwrap().forbid_restore = true;
    let (code, stdout, _) = run_sigo(
        &state_dir,
        &origin,
        &pat,
        &[],
        &["project", "restore", &project_id, "--json"],
    );
    assert_eq!(code, 2);
    let denied_restore: Value = serde_json::from_str(&stdout).unwrap();
    assert_eq!(
        denied_restore["error"]["message"],
        "Only the Project lead or a Workspace Owner can do this."
    );

    state.lock().unwrap().forbid_restore = false;
    let (code, stdout, _) = run_sigo(
        &state_dir,
        &origin,
        &pat,
        &[],
        &["project", "restore", &project_id, "--json"],
    );
    assert_eq!(code, 0);
    let restored: Value = serde_json::from_str(&stdout).unwrap();
    assert_eq!(restored["operation"], "restore");
    assert!(restored["project"]["deletedAt"].is_null());

    // 6. --web uses projectLinkReference with UUID-shaped name disambiguation
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let bin_dir = root.join("bin");
        fs::create_dir_all(&bin_dir).unwrap();
        let launcher_name = if cfg!(target_os = "macos") {
            "open"
        } else {
            "xdg-open"
        };
        let launcher = bin_dir.join(launcher_name);
        let url_out = root.join("browser-url");
        fs::write(
            &launcher,
            "#!/bin/sh\nprintf \"%s\" \"$1\" > \"$SIGO_TEST_URL\"\n",
        )
        .unwrap();
        fs::set_permissions(&launcher, fs::Permissions::from_mode(0o700)).unwrap();
        let path_env = format!(
            "{}:{}",
            bin_dir.display(),
            std::env::var("PATH").unwrap_or_default()
        );
        let url_out_str = url_out.to_string_lossy().into_owned();
        let (code, stdout, stderr) = run_sigo(
            &state_dir,
            &origin,
            &pat,
            &[("PATH", &path_env), ("SIGO_TEST_URL", &url_out_str)],
            &[
                "project",
                "view",
                "12345678-1234-4234-8234",
                "--web",
                "--json",
            ],
        );
        assert_eq!(code, 0, "stderr={stderr} stdout={stdout}");
        let web_json: Value = serde_json::from_str(&stdout).unwrap();
        assert_eq!(web_json["type"], "web_open");
        let expected_ref = format!("project-12345678-1234-4234-8234-{short_id}");
        let url = web_json["url"].as_str().unwrap();
        let link = url::Url::parse(url).unwrap();
        assert_eq!(link.path(), format!("/payments/projects/{expected_ref}"));
        assert_eq!(fs::read_to_string(&url_out).unwrap(), url);
    }

    // 7. Guest read-only enforcement
    state.lock().unwrap().workspace_role = "guest".to_owned();
    let (code, stdout, _) = run_sigo(
        &state_dir,
        &origin,
        &pat,
        &[],
        &[
            "project",
            "edit",
            &project_id,
            "--status",
            "completed",
            "--json",
        ],
    );
    assert_eq!(code, 2);
    let guest_err: Value = serde_json::from_str(&stdout).unwrap();
    assert_eq!(
        guest_err["error"]["message"],
        "Guests can only view and comment in this Workspace."
    );

    let _ = fs::remove_dir_all(&root);
}
