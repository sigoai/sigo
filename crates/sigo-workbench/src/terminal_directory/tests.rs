use super::layout_swap::replace_terminal_in_document;
use super::machines::connect_failure;
use super::*;
use serde_json::json;

// Minimal valid 1x1 PNG matching `tooling/tests/clipboard-image-fixture.ts`.
const SAMPLE_PNG_B64: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGMQrXj9HwAElgJ4oi6TDwAAAABJRU5ErkJggg==";

#[test]
fn valid_png_accepts_sample_and_rejects_corrupt_crc_or_non_png() {
    let png = BASE64_STANDARD.decode(SAMPLE_PNG_B64).unwrap();
    assert!(valid_terminal_image(&png, TerminalImageType::Png));
    assert!(!valid_terminal_image(&png, TerminalImageType::Jpeg));
    assert!(!valid_terminal_image(
        b"This is not a PNG.",
        TerminalImageType::Png
    ));

    let mut bad_crc = png;
    bad_crc[29] ^= 0xff;
    assert!(!valid_terminal_image(&bad_crc, TerminalImageType::Png));
}

#[test]
fn upload_name_and_extension_validation_matches_contract() {
    assert!(is_valid_upload_name("Screenshot.png"));
    assert!(!is_valid_upload_name(""));
    assert!(!is_valid_upload_name("."));
    assert!(!is_valid_upload_name(".."));
    assert!(!is_valid_upload_name("a/b.png"));
    assert!(!is_valid_upload_name("a\\b.png"));
    assert!(!is_valid_upload_name("bad\n.png"));
    assert_eq!(
        image_type_for_name("SHOT.PNG"),
        Some(TerminalImageType::Png)
    );
    assert_eq!(
        image_type_for_name("photo.jpeg"),
        Some(TerminalImageType::Jpeg)
    );
    assert_eq!(image_type_for_name("notes.txt"), None);
}

#[test]
fn shown_title_strips_leading_prefixed_and_trailing_spinners() {
    assert_eq!(shown_title("⠋ Claude Code"), "Claude Code");
    assert_eq!(shown_title("✳ Working"), "Working");
    assert_eq!(shown_title("CC ⠋ Running"), "CC Running");
    assert_eq!(shown_title("Build ✻"), "Build");
    assert_eq!(shown_title("⠋"), "⠋");
    assert_eq!(shown_title("[ ! ] Action Required"), "Action Required");
    assert_eq!(shown_title("[ . ] Action Required"), "Action Required");
    assert_eq!(shown_title("[ ! ] Other"), "[ ! ] Other");
    assert_eq!(
        shown_title("Antigravity CLI · Test question tool multiple choice"),
        "Test question tool multiple choice"
    );
    assert_eq!(
        shown_title("⚑ 1 needs you · Antigravity CLI · Fix mobile title"),
        "Fix mobile title"
    );
}

#[test]
fn trim_preview_screen_removes_edge_blanks_and_caps_lines_and_chars() {
    assert_eq!(
        trim_preview_screen("\n\n  hello   \n\n  world  \n\n", 10),
        "  hello\n\n  world"
    );
    assert_eq!(trim_preview_screen("a\nb\nc\nd\ne", 2), "d\ne");
    let long = "x".repeat(5000);
    let trimmed = trim_preview_screen(&long, 24);
    assert_eq!(trimmed.len(), MAX_PREVIEW_CHARS);
}

#[test]
fn replace_terminal_in_document_swaps_matching_blocks_and_preserves_unknown_fields() {
    let mut doc = json!({
        "spaces": [{
            "id": "sp-1",
            "x_unknown": 42,
            "tabs": [{
                "id": "tab-1",
                "root": {
                    "id": "row-1",
                    "type": "row",
                    "children": [
                        {
                            "id": "pane-1",
                            "type": "block",
                            "title": "Keep Title",
                            "content": { "terminal": "t8", "extra": true }
                        },
                        {
                            "id": "pane-2",
                            "type": "webview",
                            "url": "https://example.com"
                        }
                    ]
                }
            }]
        }]
    });
    assert!(replace_terminal_in_document(&mut doc, "t8", "t9"));
    assert!(!replace_terminal_in_document(&mut doc, "t8", "t10"));
    assert_eq!(
        doc["spaces"][0]["tabs"][0]["root"]["children"][0]["content"]["terminal"],
        json!("t9")
    );
    assert_eq!(
        doc["spaces"][0]["tabs"][0]["root"]["children"][0]["content"]["extra"],
        json!(true)
    );
    assert_eq!(doc["spaces"][0]["x_unknown"], json!(42));
    assert_eq!(
        doc["spaces"][0]["tabs"][0]["root"]["children"][1]["type"],
        json!("webview")
    );
}

#[test]
fn resolve_program_matches_agent_and_shell_wrapper_rules() {
    let agent = resolve_program(Some("claude"), &["zsh".to_owned()]);
    assert!(agent.agent);
    assert_eq!(agent.key, "claude");

    let wrapped = resolve_program(
        None,
        &[
            "/bin/zsh".to_owned(),
            "-ic".to_owned(),
            "\"$@\"; exec \"$0\" -i".to_owned(),
            "zsh".to_owned(),
            "node".to_owned(),
            "scripts/vite.js".to_owned(),
        ],
    );
    assert!(!wrapped.agent);
    assert_eq!(wrapped.key, "vite");

    let shell = resolve_program(None, &["-zsh".to_owned()]);
    assert_eq!(shell.key, "shell");
    assert_eq!(shell.name, "zsh");
}

#[test]
fn a_failed_reconnect_says_what_to_do() {
    let machine = |state: &str, why: &str| -> MachineView {
        serde_json::from_value(json!({
            "id": "box-id", "name": "box", "target": "box", "host": "box", "version": "1.0.0",
            "state": state, "why": why,
        }))
        .unwrap()
    };
    let said =
        |state: &str, why: &str| connect_failure(&machine(state, why), &"box-id".parse().unwrap());

    assert_eq!(said("connected", ""), None);
    assert_eq!(
        said("needs_login", "").as_deref(),
        Some("It needs a login. Run `hc machine login box` in a terminal.")
    );
    assert_eq!(
        said(
            "unreachable",
            "cannot reach box: ssh: connect to host box port 22: Operation timed out"
        )
        .as_deref(),
        Some("It did not answer in time. Check that it is on and in reach.")
    );
    assert_eq!(
        said("unreachable", "").as_deref(),
        Some("Check that it is on and in reach.")
    );
    assert!(
        connect_failure(&machine("connected", ""), &"old-id".parse().unwrap())
            .is_some_and(|message| message.contains("Another machine"))
    );
}

#[test]
fn project_terminal_prefers_telling_status_title_and_falls_back_to_first_prompt() {
    let from_status: CoreTerminal = serde_json::from_value(json!({
        "address": "t1",
        "title": "Antigravity",
        "state": "live",
        "cwd": "/repo",
        "argv": ["agy"],
        "labels": { "sigo.prompt": "First prompt" },
        "status": {
            "state": "idle",
            "app": "antigravity",
            "title": "Summarize sidebar spacing"
        }
    }))
    .unwrap();
    let projected = project_terminal(&from_status).unwrap();
    assert_eq!(projected.title, "Summarize sidebar spacing");
    assert_eq!(projected.program.as_ref().unwrap().key, "antigravity");
    assert!(projected.program.as_ref().unwrap().agent);

    let unnamed_status: CoreTerminal = serde_json::from_value(json!({
        "address": "t2",
        "title": "Antigravity",
        "state": "live",
        "cwd": "/repo",
        "argv": ["agy"],
        "labels": { "sigo.prompt": "First prompt" },
        "status": {
            "state": "idle",
            "app": "antigravity",
            "title": "Antigravity"
        }
    }))
    .unwrap();
    assert_eq!(
        project_terminal(&unnamed_status).unwrap().title,
        "First prompt"
    );

    let summarized_agy: CoreTerminal = serde_json::from_value(json!({
        "address": "t3",
        "title": "⚑ 1 needs you · Antigravity CLI · Remove Antigravity prefix",
        "state": "live",
        "cwd": "/repo",
        "argv": ["agy"],
        "labels": { "sigo.prompt": "First prompt" },
        "status": {
            "state": "blocked",
            "app": "antigravity"
        }
    }))
    .unwrap();
    assert_eq!(
        project_terminal(&summarized_agy).unwrap().title,
        "Remove Antigravity prefix"
    );

    let waiting_unnamed_agy: CoreTerminal = serde_json::from_value(json!({
        "address": "t4",
        "title": "⚑ 1 needs you · Antigravity CLI",
        "state": "live",
        "cwd": "/repo",
        "argv": ["agy"],
        "labels": { "sigo.prompt": "First prompt" },
        "status": {
            "state": "blocked",
            "app": "antigravity"
        }
    }))
    .unwrap();
    assert_eq!(
        project_terminal(&waiting_unnamed_agy).unwrap().title,
        "First prompt"
    );
}
