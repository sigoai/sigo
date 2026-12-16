use std::fs;
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;

use rusqlite::Connection;
use sha2::{Digest, Sha256};

fn temp_dir(label: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "sigo-complete-{label}-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn cache_filename(prefix: &str, key: &[&str]) -> String {
    let json = serde_json::to_string(key).unwrap();
    let digest = Sha256::digest(json.as_bytes());
    let mut hex = String::with_capacity(64);
    for byte in digest {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    format!("{prefix}-{hex}.json")
}

fn write_private_file(path: &Path, content: &str) {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
        #[cfg(unix)]
        fs::set_permissions(parent, fs::Permissions::from_mode(0o700)).unwrap();
    }
    fs::write(path, content).unwrap();
    #[cfg(unix)]
    fs::set_permissions(path, fs::Permissions::from_mode(0o600)).unwrap();
}

fn seed_full_state(state: &Path, service: &str, account_id: &str, receipt_id: &str) {
    fs::create_dir_all(state).unwrap();
    #[cfg(unix)]
    fs::set_permissions(state, fs::Permissions::from_mode(0o700)).unwrap();

    let cache = state.join("cli-cache");
    fs::create_dir_all(&cache).unwrap();
    #[cfg(unix)]
    fs::set_permissions(&cache, fs::Permissions::from_mode(0o700)).unwrap();

    // Scope file
    write_private_file(
        &cache.join(cache_filename("scope", &[service])),
        &serde_json::json!({
            "accountId": account_id,
            "receiptId": receipt_id
        })
        .to_string(),
    );

    // Local agents
    write_private_file(
        &cache.join("local-agents.json"),
        &serde_json::json!({
            "observedAt": 1_700_000_000_000u64,
            "agents": [
                { "name": "Build agent", "needsYou": true },
                { "name": "-lead.agent/x:y%z", "needsYou": false }
            ]
        })
        .to_string(),
    );

    // Computers (including duplicate names to test ID disambiguation)
    write_private_file(
        &cache.join(cache_filename(
            "computers",
            &[service, account_id, receipt_id],
        )),
        &serde_json::json!({
            "observedAt": 1_700_000_000_000u64,
            "computers": [
                { "id": "computer", "name": "Build station", "local": true },
                { "id": "remote", "name": "Remote station", "generation": "gen1", "local": false },
                { "id": "dup-1", "name": "Studio", "local": false },
                { "id": "dup-2", "name": "Studio", "local": false }
            ]
        })
        .to_string(),
    );

    // environment.sqlite with account_link
    let linked_at: i64 = 1_700_000_000_123;
    {
        let conn = Connection::open(state.join("environment.sqlite")).unwrap();
        conn.execute_batch(
            "CREATE TABLE account_link (
                singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
                service TEXT NOT NULL,
                account_id TEXT NOT NULL,
                linked_at INTEGER NOT NULL,
                unlinked_at INTEGER,
                account_name TEXT
            );",
        )
        .unwrap();
        conn.execute(
            "INSERT INTO account_link (singleton, service, account_id, linked_at, unlinked_at, account_name)
             VALUES (1, ?1, ?2, ?3, NULL, NULL)",
            rusqlite::params![service, account_id, linked_at],
        )
        .unwrap();
    }

    // Remote agents
    let linked_at_str = linked_at.to_string();
    write_private_file(
        &cache.join(cache_filename(
            "remote-agents",
            &[
                service,
                account_id,
                receipt_id,
                &linked_at_str,
                "remote",
                "gen1",
            ],
        )),
        &serde_json::json!({
            "observedAt": 1_700_000_000_000u64,
            "agents": [
                { "name": "Review Agent", "selector": "remote:core//.t1" }
            ]
        })
        .to_string(),
    );

    // workspace-replica.sqlite
    {
        let conn = Connection::open(state.join("workspace-replica.sqlite")).unwrap();
        conn.execute_batch(
            "CREATE TABLE replica_workspaces (
                scope_id TEXT NOT NULL,
                id TEXT NOT NULL,
                data TEXT NOT NULL,
                PRIMARY KEY (scope_id, id)
            );
            CREATE TABLE replica_entities (
                scope_id TEXT NOT NULL,
                workspace_id TEXT NOT NULL,
                collection TEXT NOT NULL,
                id TEXT NOT NULL,
                number INTEGER,
                data TEXT NOT NULL,
                PRIMARY KEY (scope_id, workspace_id, collection, id)
            );
            CREATE TABLE replica_revoked_receipts (
                scope_id TEXT NOT NULL,
                receipt_id TEXT NOT NULL,
                PRIMARY KEY (scope_id, receipt_id)
            );",
        )
        .unwrap();
        let scope_id = serde_json::to_string(&[service, account_id]).unwrap();
        conn.execute(
            "INSERT INTO replica_workspaces (scope_id, id, data) VALUES (?1, 'payments', ?2)",
            rusqlite::params![
                &scope_id,
                serde_json::json!({ "id": "payments", "name": "Payments", "key": "PAY" })
                    .to_string()
            ],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO replica_entities (scope_id, workspace_id, collection, id, number, data)
             VALUES (?1, 'payments', 'tasks', 'task-499', 499, ?2)",
            rusqlite::params![
                &scope_id,
                serde_json::json!({
                    "id": "task-499",
                    "number": 499,
                    "title": "Reconcile invoices 499",
                    "deletedAt": null
                })
                .to_string()
            ],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO replica_entities (scope_id, workspace_id, collection, id, number, data)
             VALUES (?1, 'payments', 'tasks', 'task-500', 500, ?2)",
            rusqlite::params![
                &scope_id,
                serde_json::json!({
                    "id": "task-500",
                    "number": 500,
                    "title": "Deleted task",
                    "deletedAt": 1_700_000_000_000u64
                })
                .to_string()
            ],
        )
        .unwrap();
    }
}

fn run_complete(
    state: &Path,
    service: &str,
    args: &[&str],
    extra_env: &[(&str, &str)],
) -> (Option<i32>, String, String) {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_sigo"));
    cmd.arg("__complete")
        .args(args)
        .env("SIGO_STATE_DIR", state)
        .env("SIGO_SERVICE_ORIGIN", service)
        .env_remove("SIGO_TOKEN")
        .env_remove("SIGO_WORKSPACE");
    for (k, v) in extra_env {
        cmd.env(k, v);
    }
    let output = cmd.output().unwrap();
    (
        output.status.code(),
        String::from_utf8(output.stdout).unwrap(),
        String::from_utf8(output.stderr).unwrap(),
    )
}

#[test]
fn empty_state_returns_empty_output_with_exit_zero() {
    let root = temp_dir("empty");
    let state = root.join("missing");
    let (code, stdout, stderr) = run_complete(
        &state,
        "http://127.0.0.1:1",
        &["bash", "computer", "view", ""],
        &[],
    );
    assert_eq!(code, Some(0));
    assert_eq!(stdout, "");
    assert_eq!(stderr, "");
    let _ = fs::remove_dir_all(root);
}

#[test]
fn completes_computers_tasks_local_and_remote_agents_from_cache() {
    let root = temp_dir("full");
    let state = root.join("state");
    let service = "http://127.0.0.1:1";
    seed_full_state(&state, service, "sample-account", "legacy");

    // 1. Computer bash
    let (code, stdout, stderr) =
        run_complete(&state, service, &["bash", "computer", "view", "Build"], &[]);
    assert_eq!(
        (code, stdout.as_str(), stderr.as_str()),
        (Some(0), "Build station\n", "")
    );

    // Duplicate computer names disambiguate to ID
    let (code, stdout, stderr) =
        run_complete(&state, service, &["zsh", "computer", "view", "Studio"], &[]);
    assert_eq!(
        (code, stdout.as_str(), stderr.as_str()),
        (Some(0), "dup-1\tStudio\ndup-2\tStudio\n", "")
    );

    // --computer option completion on inbox
    let (code, stdout, stderr) = run_complete(
        &state,
        service,
        &["bash", "inbox", "--computer", "Rem"],
        &[],
    );
    assert_eq!(
        (code, stdout.as_str(), stderr.as_str()),
        (Some(0), "Remote station\n", "")
    );

    // 2. Task zsh (skips deleted tasks)
    let (code, stdout, stderr) =
        run_complete(&state, service, &["zsh", "task", "view", "PAY-499"], &[]);
    assert_eq!(
        (code, stdout.as_str(), stderr.as_str()),
        (Some(0), "PAY-499\tReconcile invoices 499\n", "")
    );
    let (code, stdout, stderr) =
        run_complete(&state, service, &["zsh", "task", "view", "PAY-500"], &[]);
    assert_eq!((code, stdout.as_str(), stderr.as_str()), (Some(0), "", ""));
    for prefix in ["PAY-4", "PA", "Reconcile"] {
        let (code, stdout, stderr) =
            run_complete(&state, service, &["zsh", "task", "view", prefix], &[]);
        assert_eq!(
            (code, stdout.as_str(), stderr.as_str()),
            (Some(0), "PAY-499\tReconcile invoices 499\n", ""),
            "prefix {prefix}"
        );
    }

    // 3. Local agent fish + delimiter percent-encoding
    let (code, stdout, stderr) =
        run_complete(&state, service, &["fish", "agent", "view", "Build"], &[]);
    assert_eq!(
        (code, stdout.as_str(), stderr.as_str()),
        (Some(0), "Build agent\tBuild agent\n", "")
    );
    let (code, stdout, stderr) =
        run_complete(&state, service, &["zsh", "agent", "view", "-lead"], &[]);
    assert_eq!(
        (code, stdout.as_str(), stderr.as_str()),
        (
            Some(0),
            "%2Dlead%2Eagent%2Fx%3Ay%25z\t-lead.agent/x:y%z\n",
            ""
        )
    );

    // 4. Remote agent filtered by --computer
    let (code, stdout, stderr) = run_complete(
        &state,
        service,
        &[
            "zsh",
            "agent",
            "view",
            "--computer",
            "Remote station",
            "Review",
        ],
        &[],
    );
    assert_eq!(
        (code, stdout.as_str(), stderr.as_str()),
        (Some(0), "remote:core//.t1\tReview Agent\n", "")
    );

    // 5. SIGO_TOKEN skips account scope but preserves local agents
    let (code, stdout, stderr) = run_complete(
        &state,
        service,
        &["bash", "computer", "view", "Build"],
        &[("SIGO_TOKEN", "pat-123")],
    );
    assert_eq!((code, stdout.as_str(), stderr.as_str()), (Some(0), "", ""));
    let (code, stdout, stderr) = run_complete(
        &state,
        service,
        &["bash", "agent", "view", "Build"],
        &[("SIGO_TOKEN", "pat-123")],
    );
    assert_eq!(
        (code, stdout.as_str(), stderr.as_str()),
        (Some(0), "Build agent\n", "")
    );

    let _ = fs::remove_dir_all(root);
}

#[test]
fn rejects_insecure_permissions_and_revoked_receipts() {
    let root = temp_dir("security");
    let state = root.join("state");
    let service = "http://127.0.0.1:1";
    seed_full_state(&state, service, "sample-account", "legacy");

    // Revoke the receipt in workspace-replica.sqlite
    {
        let conn = Connection::open(state.join("workspace-replica.sqlite")).unwrap();
        let scope_id = serde_json::to_string(&[service, "sample-account"]).unwrap();
        conn.execute(
            "INSERT INTO replica_revoked_receipts (scope_id, receipt_id) VALUES (?1, 'legacy')",
            rusqlite::params![&scope_id],
        )
        .unwrap();
    }
    let (code, stdout, stderr) =
        run_complete(&state, service, &["bash", "computer", "view", "Build"], &[]);
    assert_eq!((code, stdout.as_str(), stderr.as_str()), (Some(0), "", ""));
    let (code, stdout, stderr) =
        run_complete(&state, service, &["zsh", "task", "view", "PAY-499"], &[]);
    assert_eq!((code, stdout.as_str(), stderr.as_str()), (Some(0), "", ""));

    // Group/world-readable cache dir rejects even local agents
    #[cfg(unix)]
    {
        fs::set_permissions(state.join("cli-cache"), fs::Permissions::from_mode(0o755)).unwrap();
        let (code, stdout, stderr) =
            run_complete(&state, service, &["bash", "agent", "view", "Build"], &[]);
        assert_eq!((code, stdout.as_str(), stderr.as_str()), (Some(0), "", ""));
    }

    let _ = fs::remove_dir_all(root);
}
