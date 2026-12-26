use std::process::Command;

fn sigo_bin() -> Command {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_sigo"));
    cmd.env_remove("SIGO_TOKEN");
    cmd.env_remove("SIGO_WORKSPACE");
    cmd
}

#[test]
fn help_and_json_help_follow_contract() {
    let human = sigo_bin().arg("--help").output().unwrap();
    assert_eq!(human.status.code(), Some(0));
    let stdout = String::from_utf8(human.stdout).unwrap();
    assert!(stdout.contains("completion"));
    assert!(stdout.contains("version"));
    assert!(stdout.contains("status"));
    assert!(stdout.contains("--json"));
    assert_eq!(human.stderr, Vec::<u8>::new());

    let alias = sigo_bin().arg("help").output().unwrap();
    assert_eq!(alias.status.code(), Some(0));
    assert_eq!(String::from_utf8(alias.stdout).unwrap(), stdout);

    let json = sigo_bin().args(["--help", "--json"]).output().unwrap();
    assert_eq!(json.status.code(), Some(0));
    assert_eq!(json.stderr, Vec::<u8>::new());
    let value: serde_json::Value = serde_json::from_slice(&json.stdout).unwrap();
    assert_eq!(value["schemaVersion"], 1);
    assert_eq!(value["type"], "help");
    assert_eq!(value["text"].as_str().unwrap(), stdout.trim_end());
}

#[test]
fn version_command_supports_human_and_json_output() {
    let human = sigo_bin().arg("version").output().unwrap();
    assert_eq!(human.status.code(), Some(0));
    assert_eq!(human.stderr, Vec::<u8>::new());
    let expected = format!("{}\n", env!("CARGO_PKG_VERSION"));
    assert_eq!(String::from_utf8(human.stdout).unwrap(), expected);

    let json = sigo_bin().args(["version", "--json"]).output().unwrap();
    assert_eq!(json.status.code(), Some(0));
    assert_eq!(json.stderr, Vec::<u8>::new());
    let value: serde_json::Value = serde_json::from_slice(&json.stdout).unwrap();
    assert_eq!(
        value,
        serde_json::json!({
            "schemaVersion": 1,
            "type": "version",
            "version": env!("CARGO_PKG_VERSION"),
            "signed": false
        })
    );
}

#[test]
fn completion_scripts_support_bash_zsh_fish_and_json() {
    for shell in ["bash", "zsh", "fish"] {
        let script = sigo_bin().args(["completion", shell]).output().unwrap();
        assert_eq!(script.status.code(), Some(0));
        assert_eq!(script.stderr, Vec::<u8>::new());
        let text = String::from_utf8(script.stdout).unwrap();
        assert!(text.contains(&format!("__complete {shell}")));

        let json = sigo_bin()
            .args(["completion", shell, "--json"])
            .output()
            .unwrap();
        assert_eq!(json.status.code(), Some(0));
        assert_eq!(json.stderr, Vec::<u8>::new());
        let value: serde_json::Value = serde_json::from_slice(&json.stdout).unwrap();
        assert_eq!(
            value,
            serde_json::json!({
                "schemaVersion": 1,
                "type": "completion",
                "shell": shell,
                "script": text
            })
        );
    }
}

#[test]
fn unknown_command_reports_usage_error_and_typo_suggestion() {
    let human = sigo_bin().arg("stats").output().unwrap();
    assert_eq!(human.status.code(), Some(2));
    assert_eq!(human.stdout, Vec::<u8>::new());
    let stderr = String::from_utf8(human.stderr).unwrap();
    assert!(
        stderr.contains("Did you mean status"),
        "stderr was: {stderr}"
    );
    assert!(stderr.contains("Next: sigo --help"), "stderr was: {stderr}");

    let json = sigo_bin().args(["stats", "--json"]).output().unwrap();
    assert_eq!(json.status.code(), Some(2));
    assert_eq!(json.stderr, Vec::<u8>::new());
    let value: serde_json::Value = serde_json::from_slice(&json.stdout).unwrap();
    assert_eq!(value["schemaVersion"], 1);
    assert_eq!(value["type"], "error");
    assert_eq!(value["error"]["code"], "usage");
    assert_eq!(value["error"]["next"], "sigo --help");
    assert!(
        value["error"]["message"]
            .as_str()
            .unwrap()
            .contains("Did you mean status")
    );
}

#[test]
fn status_and_bare_overview_run_in_fresh_state() {
    let unique = format!(
        "sigo-cli-test-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    );
    let temp = std::env::temp_dir().join(unique);
    let state = temp.join("state");

    let status_out = sigo_bin()
        .arg("status")
        .env("HOME", &temp)
        .env("SIGO_STATE_DIR", &state)
        .output()
        .unwrap();
    assert_eq!(status_out.status.code(), Some(0));
    let text = String::from_utf8(status_out.stdout).unwrap();
    assert!(text.contains("Computer service is not running."));

    let status_json = sigo_bin()
        .args(["status", "--json"])
        .env("HOME", &temp)
        .env("SIGO_STATE_DIR", &state)
        .output()
        .unwrap();
    assert_eq!(status_json.status.code(), Some(0));
    let value: serde_json::Value = serde_json::from_slice(&status_json.stdout).unwrap();
    assert_eq!(
        value,
        serde_json::json!({
            "schemaVersion": 1,
            "type": "status",
            "holder": null,
            "link": "not_linked",
            "service": null,
            "trustedDevices": 0
        })
    );

    let overview = sigo_bin()
        .env("HOME", &temp)
        .env("SIGO_STATE_DIR", &state)
        .output()
        .unwrap();
    assert_eq!(overview.status.code(), Some(0));
    let overview_text = String::from_utf8(overview.stdout).unwrap();
    assert!(overview_text.contains("Computer service is not running."));
    assert!(overview_text.contains("sigo daemon run"));
}

#[test]
fn no_color_suppresses_ansi_escapes_for_help_and_errors() {
    for value in ["1", ""] {
        let help = sigo_bin()
            .arg("--help")
            .env("NO_COLOR", value)
            .env("CLICOLOR_FORCE", "1")
            .output()
            .unwrap();
        assert_eq!(help.status.code(), Some(0));
        assert!(!String::from_utf8(help.stdout).unwrap().contains('\x1b'));

        let err = sigo_bin()
            .arg("stats")
            .env("NO_COLOR", value)
            .env("CLICOLOR_FORCE", "1")
            .output()
            .unwrap();
        assert_eq!(err.status.code(), Some(2));
        assert!(!String::from_utf8(err.stderr).unwrap().contains('\x1b'));
    }
}

#[cfg(target_os = "macos")]
#[test]
fn macos_binary_does_not_link_security_or_core_foundation() {
    let output = Command::new("otool")
        .args(["-L", env!("CARGO_BIN_EXE_sigo")])
        .output()
        .unwrap();
    assert!(output.status.success());
    let libs = String::from_utf8(output.stdout).unwrap();
    assert!(
        !libs.contains("Security.framework"),
        "Security.framework must not be linked into sigo startup path:\n{libs}"
    );
    assert!(
        !libs.contains("CoreFoundation.framework"),
        "CoreFoundation.framework must not be linked into sigo startup path:\n{libs}"
    );
}

#[test]
fn account_commands_enforce_exit_codes_and_local_validation() {
    let unique = format!(
        "sigo-account-test-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    );
    let temp = std::env::temp_dir().join(unique);
    let state = temp.join("state");

    // Signed-out whoami -> exit 3 (sign_in_required) with schemaVersion 1.
    let whoami = sigo_bin()
        .args(["whoami", "--json"])
        .env("HOME", &temp)
        .env("SIGO_STATE_DIR", &state)
        .env("SIGO_SERVICE_ORIGIN", "http://127.0.0.1:1")
        .output()
        .unwrap();
    assert_eq!(whoami.status.code(), Some(3));
    let body: serde_json::Value = serde_json::from_slice(&whoami.stdout).unwrap();
    assert_eq!(body["schemaVersion"], 1);
    assert_eq!(body["type"], "error");
    assert_eq!(body["error"]["code"], "sign_in_required");
    assert_eq!(body["error"]["next"], "sigo login");

    // Invalid SIGO_SERVICE_ORIGIN -> exit 2 (usage).
    let bad_origin = sigo_bin()
        .args(["whoami", "--json"])
        .env("HOME", &temp)
        .env("SIGO_STATE_DIR", &state)
        .env("SIGO_SERVICE_ORIGIN", "http://example.com/path")
        .output()
        .unwrap();
    assert_eq!(bad_origin.status.code(), Some(2));
    let body: serde_json::Value = serde_json::from_slice(&bad_origin.stdout).unwrap();
    assert_eq!(body["error"]["code"], "usage");

    // Malformed PAT fails locally (exit 1) without contacting the unreachable service.
    let bad_pat = sigo_bin()
        .args(["login", "--token", "sigo_pat_short", "--json"])
        .env("HOME", &temp)
        .env("SIGO_STATE_DIR", &state)
        .env("SIGO_SERVICE_ORIGIN", "http://127.0.0.1:1")
        .output()
        .unwrap();
    assert_eq!(bad_pat.status.code(), Some(1));
    let body: serde_json::Value = serde_json::from_slice(&bad_pat.stdout).unwrap();
    assert!(
        body["error"]["message"]
            .as_str()
            .unwrap()
            .contains("not a Sigo personal access token")
    );

    // Passing SIGO_TOKEN together with --token -> exit 2 (usage).
    let conflict_env = sigo_bin()
        .args(["login", "--token", "sigo_pat_short", "--json"])
        .env("HOME", &temp)
        .env("SIGO_STATE_DIR", &state)
        .env("SIGO_SERVICE_ORIGIN", "http://127.0.0.1:1")
        .env("SIGO_TOKEN", "sigo_pat_short")
        .output()
        .unwrap();
    assert_eq!(conflict_env.status.code(), Some(2));
    let body: serde_json::Value = serde_json::from_slice(&conflict_env.stdout).unwrap();
    assert_eq!(body["error"]["code"], "usage");
    assert!(
        body["error"]["message"]
            .as_str()
            .unwrap()
            .contains("Unset SIGO_TOKEN")
    );

    let _ = std::fs::remove_dir_all(&temp);
}

#[test]
fn explainer_publish_help_and_missing_source_note_follow_cli_contract() {
    let help = sigo_bin()
        .args(["explainer", "publish", "--help", "--json"])
        .output()
        .unwrap();
    assert_eq!(help.status.code(), Some(0));
    let help: serde_json::Value = serde_json::from_slice(&help.stdout).unwrap();
    assert_eq!(help["type"], "help");
    let text = help["text"].as_str().unwrap();
    assert!(text.contains("--source-note"));
    assert!(text.contains("--source-file"));
    assert!(text.contains("--source-commit"));
    assert!(text.contains("--id"));

    let missing = sigo_bin()
        .args(["explainer", "publish", "never-read.html", "--json"])
        .output()
        .unwrap();
    assert_eq!(missing.status.code(), Some(2));
    assert_eq!(missing.stderr, Vec::<u8>::new());
    let error: serde_json::Value = serde_json::from_slice(&missing.stdout).unwrap();
    assert_eq!(error["schemaVersion"], 1);
    assert_eq!(error["type"], "error");
    assert_eq!(error["error"]["code"], "usage");
    let message = error["error"]["message"].as_str().unwrap();
    assert!(message.contains("relied on"));
    assert!(message.contains("ruled out"));
    assert!(message.contains("unsure"));
}

/// Runs the report command an agent was given, against a Sigo that is not there.
fn report(extra: &[&str]) -> (i32, String) {
    let nowhere = std::env::temp_dir().join(format!("sigo-nowhere-{}", uuid::Uuid::new_v4()));
    let ran = sigo_bin()
        .args(["attempt", "report", "--token", "sgr_x", "--state-dir"])
        .arg(nowhere)
        .args(extra)
        .output()
        .unwrap();
    assert_eq!(ran.stdout, Vec::<u8>::new());
    let stderr = String::from_utf8(ran.stderr).unwrap();
    assert!(stderr.contains("Not reported."), "{stderr}");
    (ran.status.code().unwrap(), stderr)
}

#[test]
fn a_report_that_cannot_be_read_says_what_is_missing_and_what_to_do() {
    for (args, reason) in [
        (&["--done"][..], "--summary"),
        (&["--summary", "Fixed"], "--done"),
        (
            &["--done", "--gave-up", "--summary", "Fixed"],
            "cannot be used with",
        ),
        (&["--done", "--summary", "Fixed", "it"], "'it'"),
    ] {
        let (code, stderr) = report(args);
        assert_eq!(code, 2, "{stderr}");
        assert!(stderr.contains(reason), "{stderr}");
        assert!(stderr.contains("Copy the whole command"), "{stderr}");
        assert!(stderr.contains("sigo attempt report --help"), "{stderr}");
    }
}

#[test]
fn a_report_without_sigo_is_not_called_delivered() {
    // A summary can start like an option, as a list does.
    let (code, stderr) = report(&["--gave-up", "--summary", "- no access"]);
    assert_ne!(code, 0);
    assert!(
        stderr.contains("Sigo is not running on this computer."),
        "{stderr}"
    );
    assert!(stderr.contains("run the same command again"), "{stderr}");
}
