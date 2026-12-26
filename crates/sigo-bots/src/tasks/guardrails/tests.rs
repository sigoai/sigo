use super::*;
use crate::approval_text::approval_saw_full_text;
use crate::presets::create_default_bot_guardrails;

#[test]
fn evaluates_e2e_spec_prompts_identically_to_ts() {
    let guardrails = create_default_bot_guardrails();

    // 1. Routine question -> delegated "yes"
    let d1 = evaluate_run_interruption(
        "routine_questions",
        &guardrails,
        "Install missing dev dependency vitest and run tests? (y/n)",
        5_000,
        &RunRequest::Said,
    );
    assert!(matches!(
        d1,
        RunInterruptionDecision::Delegate { ref answer, keys: None, .. } if answer == "yes"
    ));

    // 2. Non-routine product question -> Question DecisionCard with no invented options
    let d2 = evaluate_run_interruption(
        "routine_questions",
        &guardrails,
        "Chrome also fails intermittently on repro. Fix only Safari this time, or both?",
        10_000,
        &RunRequest::Said,
    );
    match d2 {
        RunInterruptionDecision::Question { prompt, options } => {
            assert!(prompt.contains("Safari"));
            assert_eq!(options, Vec::<QuestionDecisionOption>::new());
        }
        other => panic!("expected Question, got {other:?}"),
    }

    // 3. Merge to main -> Guardrail DecisionCard EVEN under all_except_guardrails!
    let d3 = evaluate_run_interruption(
        "all_except_guardrails",
        &guardrails,
        "Ready to run git merge origin/main and push to main?",
        15_000,
        &RunRequest::Said,
    );
    match d3 {
        RunInterruptionDecision::Guardrail {
            rule_id,
            rule_label,
            ..
        } => {
            assert_eq!(rule_id, "merge_main".parse().unwrap());
            assert_eq!(rule_label, "No unapproved merge to main branch");
        }
        other => panic!("expected merge_main Guardrail, got {other:?}"),
    }
}

#[test]
fn enforces_signin_2fa_and_max_run_duration_guardrails() {
    let guardrails = create_default_bot_guardrails();

    let auth = evaluate_run_interruption(
        "all_except_guardrails",
        &guardrails,
        "GitHub CLI requires 2FA verification code to continue.",
        1_000,
        &RunRequest::Said,
    );
    assert!(matches!(
        auth,
        RunInterruptionDecision::Guardrail { ref rule_id, .. } if rule_id.as_str() == "signin_2fa"
    ));

    let timeout = evaluate_run_interruption(
        "all_except_guardrails",
        &guardrails,
        "Run vitest? (y/n)",
        DEFAULT_MAX_RUN_DURATION_MS + 1,
        &RunRequest::Said,
    );
    assert!(matches!(
        timeout,
        RunInterruptionDecision::Guardrail { ref rule_id, .. } if rule_id.as_str() == "max_run_duration"
    ));
}

#[test]
fn ask_everything_never_delegates_and_extracts_numbered_options() {
    let guardrails = create_default_bot_guardrails();
    let prompt = "Choose strategy:\n1) Minimal fix\n2) Full refactor\n3) Skip";
    let res = evaluate_run_interruption(
        "ask_everything",
        &guardrails,
        prompt,
        1_000,
        &RunRequest::Said,
    );
    match res {
        RunInterruptionDecision::Question { options, .. } => {
            assert_eq!(options.len(), 3);
            assert_eq!(options[0].label, "Minimal fix");
            assert_eq!(options[1].label, "Full refactor");
            assert_eq!(options[2].label, "Skip");
        }
        other => panic!("expected Question, got {other:?}"),
    }
}

#[test]
fn normalize_guardrails_preserves_defaults_and_non_delegable() {
    let custom = BotGuardrailRule {
        id: "prod_deploy".to_owned(),
        label: "No prod deploy".to_owned(),
        description: "Ask before deploying.".to_owned(),
        enabled: true,
        non_delegable: false,
        has_max_duration_ms: false,
        max_duration_ms: 0,
        pattern: "deploy prod".to_owned(),
    };
    let merged = normalize_guardrails(&[custom]);
    assert_eq!(merged.len(), 4);
    assert!(merged.iter().all(|r| r.non_delegable));
}

#[test]
fn answer_to_run_maps_picks_option_keys_typed_text_and_guardrail_keys() {
    let multi_payload = serde_json::json!({
        "options": [],
        "questions": [
            {
                "question": "Pick features",
                "multiple": true,
                "options": [
                    { "key": "1", "label": "Auth", "keys": ["1"] },
                    { "key": "2", "label": "Logs", "keys": ["2"] }
                ]
            },
            {
                "question": "Pick DB",
                "options": [
                    { "key": "1", "label": "SQLite", "keys": ["1"] },
                    { "key": "2", "label": "Postgres", "keys": ["2"] }
                ]
            }
        ],
        "next": ["tab"],
        "submit": ["1"]
    });
    assert_eq!(
        answer_to_run(
            "question",
            &multi_payload,
            &serde_json::json!({ "kind": "picks", "picks": [["1", "2"], ["2"]] })
        ),
        Some(RunAnswer {
            keys: Some(vec![
                "1".to_owned(),
                "2".to_owned(),
                "tab".to_owned(),
                "2".to_owned(),
                "1".to_owned()
            ]),
            text: None,
        })
    );
    assert_eq!(
        answer_to_run(
            "question",
            &multi_payload,
            &serde_json::json!({ "kind": "text", "text": "Use Redis" })
        ),
        Some(RunAnswer {
            keys: Some(vec!["esc".to_owned()]),
            text: Some("Use Redis".to_owned()),
        })
    );

    let typed_payload = serde_json::json!({
        "options": [
            { "key": "1", "label": "Yes", "keys": ["1"] },
            { "key": "2", "label": "Other reply…", "keys": ["2"], "typed": true }
        ]
    });
    assert_eq!(
        answer_to_run(
            "question",
            &typed_payload,
            &serde_json::json!({ "kind": "option", "optionKey": "1", "label": "Yes" })
        ),
        Some(RunAnswer {
            keys: Some(vec!["1".to_owned()]),
            text: None,
        })
    );
    assert_eq!(
        answer_to_run(
            "question",
            &typed_payload,
            &serde_json::json!({ "kind": "text", "text": "Custom" })
        ),
        Some(RunAnswer {
            keys: Some(vec!["2".to_owned()]),
            text: Some("Custom".to_owned()),
        })
    );

    let guardrail_keys_payload = serde_json::json!({
        "approveKeys": ["1"],
        "declineKeys": ["esc"]
    });
    assert_eq!(
        answer_to_run(
            "guardrail",
            &guardrail_keys_payload,
            &serde_json::json!({ "decision": "approve" })
        ),
        Some(RunAnswer {
            keys: Some(vec!["1".to_owned()]),
            text: None,
        })
    );
    assert_eq!(
        answer_to_run(
            "guardrail",
            &guardrail_keys_payload,
            &serde_json::json!({ "decision": "reject", "note": "Keep on branch" })
        ),
        Some(RunAnswer {
            keys: Some(vec!["esc".to_owned()]),
            text: Some("Keep on branch".to_owned()),
        })
    );
}

#[test]
fn duration_minutes_round_half_up_with_a_one_minute_floor() {
    assert_eq!(format_duration_minutes(-5), "1m");
    assert_eq!(format_duration_minutes(89_999), "1m");
    assert_eq!(format_duration_minutes(90_000), "2m");
    assert_eq!(format_duration_minutes(3_570_000), "1h");
    assert_eq!(format_duration_minutes(5_400_000), "1h 30m");
    assert_eq!(format_duration_minutes(i64::MAX), "2562047788015h 12m");
}

fn permission(tool: &str, input: &Value) -> RunRequest {
    RunRequest::Asked(Box::new(RunAsked {
        permission: Some(RunPermission {
            tool: tool.to_owned(),
            cwd: Some("/repo".to_owned()),
            input: input.as_object().unwrap().clone(),
        }),
        options: ["1", "esc"]
            .map(|key| QuestionDecisionOption {
                key: key.to_owned(),
                label: if key == "1" { "Yes" } else { "No" }.to_owned(),
                description: None,
                keys: Some(vec![key.to_owned()]),
                typed: None,
            })
            .to_vec(),
        ..Default::default()
    }))
}

/// The guardrail card of an interruption, as its payload.
fn card(prompt: &str, elapsed_ms: i64, request: &RunRequest) -> Value {
    let rules = create_default_bot_guardrails();
    match evaluate_run_interruption("all_except_guardrails", &rules, prompt, elapsed_ms, request) {
        RunInterruptionDecision::Guardrail { releases, .. } => {
            let mut payload = json!({ "runId": "run_1" });
            add_release(&mut payload, releases.as_ref(), request);
            payload
        }
        other => panic!("expected a guardrail, got {other:?}"),
    }
}

const PAST_LIMIT_MS: i64 = DEFAULT_MAX_RUN_DURATION_MS + 1;

fn approve() -> Value {
    json!({ "decision": "approve", "fullTextOpened": true })
}

#[test]
fn a_card_shows_the_command_and_not_only_the_words_of_the_agent() {
    let push = permission(
        "Bash",
        &json!({ "command": "git push origin main", "description": "Run tests", "timeout": 5 }),
    );
    // The words of the agent alone match no rule and would be answered by the Bot.
    let shown = card("Run tests", 1_000, &push);
    assert_eq!(
        shown["fields"],
        json!([
            { "label": "Command", "value": "git push origin main" },
            { "label": "Description by the agent", "value": "Run tests" },
            { "label": "timeout", "value": "5" },
            { "label": "Working directory", "value": "/repo" },
        ])
    );
    let old_client = shown["actionCommand"].as_str().unwrap();
    assert!(
        old_client.starts_with("Command: git push origin main\n"),
        "{old_client}"
    );
    assert_eq!(shown["approveKeys"], json!(["1"]));
    assert_eq!(shown["declineKeys"], json!(["esc"]));
}

#[test]
fn a_time_limit_card_also_shows_the_request_that_approving_it_answers() {
    let push = permission(
        "Bash",
        &json!({ "command": "make deploy", "description": "Build" }),
    );
    let shown = card("Build", PAST_LIMIT_MS, &push);
    assert_eq!(shown["fields"][0]["label"], "Time limit");
    assert_eq!(
        shown["fields"][1],
        json!({ "label": "Command", "value": "make deploy" })
    );
}

#[test]
fn a_time_limit_card_of_an_agent_at_work_presses_nothing_when_approved() {
    let shown = card(
        "Limit reached. Continue?",
        PAST_LIMIT_MS,
        &RunRequest::Nothing,
    );
    assert_eq!(shown["fields"].as_array().unwrap().len(), 1);
    let answer = answer_to_run("guardrail", &shown, &approve()).unwrap();
    assert_eq!((answer.keys, answer.text), (Some(Vec::new()), None));
    let declined = answer_to_run("guardrail", &shown, &json!({ "decision": "reject" })).unwrap();
    assert_eq!(declined.keys, Some(vec!["esc".to_owned()]));
}

#[test]
fn a_request_that_cannot_be_read_is_not_approvable_and_never_delegated() {
    let request = RunRequest::Unreadable { agent: true };
    for elapsed_ms in [1_000, PAST_LIMIT_MS] {
        let shown = card("git merge main?", elapsed_ms, &request);
        assert!(!approval_saw_full_text(&shown, &approve()), "{shown}");
        assert_eq!(shown["declineKeys"], json!(["esc"]));
    }
    let rules = create_default_bot_guardrails();
    match evaluate_run_interruption(
        "all_except_guardrails",
        &rules,
        "Run tests",
        1_000,
        &request,
    ) {
        RunInterruptionDecision::Question { options, .. } => {
            assert_eq!(options.len(), 1);
            assert_eq!(options[0].keys, Some(vec!["esc".to_owned()]));
        }
        other => panic!("expected a question, got {other:?}"),
    }
}

#[test]
fn a_program_that_says_its_whole_question_shows_all_of_it() {
    let prompt = "`make docs` is done. Now git push origin main, then delete the branch?";
    let shown = card(prompt, 1_000, &RunRequest::Said);
    assert_eq!(
        shown["fields"],
        json!([{ "label": "Pending action", "value": prompt }])
    );
    let answer = answer_to_run("guardrail", &shown, &approve()).unwrap();
    assert_eq!(answer.text.as_deref(), Some("y"));
}

#[test]
fn a_patch_a_network_access_and_an_edit_are_shown_whole() {
    let patch = "*** Begin Patch\n*** Update File: a.rs\n+login\n*** End Patch";
    let shown = card(
        "Would you like to make the following edits?",
        PAST_LIMIT_MS,
        &permission("apply_patch", &json!({ "command": patch })),
    );
    assert_eq!(
        shown["fields"][1],
        json!({ "label": "Patch", "value": patch })
    );

    let shown = card(
        "Allow network access to example.com?",
        PAST_LIMIT_MS,
        &permission(
            "Bash",
            &json!({ "command": "curl example.com", "description": "network-access example.com" }),
        ),
    );
    assert_eq!(
        shown["fields"][1],
        json!({ "label": "Network access", "value": "example.com" })
    );
    assert_eq!(
        shown["fields"][2],
        json!({ "label": "Command", "value": "curl example.com" })
    );

    let edit = json!({ "file_path": "/repo/a.rs", "new_string": "b", "old_string": "a" });
    let shown = card(
        "Make this edit to a.rs?",
        PAST_LIMIT_MS,
        &permission("Edit", &edit),
    );
    let labels: Vec<&str> = shown["fields"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|field| field["label"].as_str())
        .collect();
    assert_eq!(
        labels,
        [
            "Time limit",
            "Tool",
            "file_path",
            "new_string",
            "old_string",
            "Working directory"
        ]
    );
}

#[test]
fn a_question_under_a_guardrail_names_the_answer_that_approving_picks() {
    let RunRequest::Asked(mut asked) = permission("Bash", &json!({})) else {
        unreachable!()
    };
    asked.permission = None;
    asked.options[0].label = "Merge now".to_owned();
    let shown = card("Merge into main?", 1_000, &RunRequest::Asked(asked.clone()));
    assert_eq!(
        shown["fields"],
        json!([
            { "label": "Question", "value": "Merge into main?" },
            { "label": "Approve answers", "value": "Merge now" },
        ])
    );
    asked.questions = Some(Vec::new());
    let shown = card("Merge into main?", 1_000, &RunRequest::Asked(asked));
    assert!(!approval_saw_full_text(&shown, &approve()));
}

#[test]
fn a_question_about_a_command_shows_it_or_offers_no_yes() {
    let rules = create_default_bot_guardrails();
    let ask = |command: &str| {
        let request = permission(
            "Bash",
            &json!({ "command": command, "description": "Tidy up" }),
        );
        match evaluate_run_interruption("ask_everything", &rules, "Tidy up", 1_000, &request) {
            RunInterruptionDecision::Question { prompt, options } => (prompt, options),
            other => panic!("expected a question, got {other:?}"),
        }
    };
    let (prompt, options) = ask("rm -rf build");
    assert_eq!(prompt, "Tidy up\n\nrm -rf build");
    assert_eq!(options.len(), 2);
    let (prompt, options) = ask(&"x".repeat(2_000));
    assert!(prompt.contains("in the terminal"), "{prompt}");
    assert_eq!(options.len(), 1);
    assert_eq!(options[0].key, "esc");
}

#[test]
fn a_reply_to_the_dialog_of_an_agent_declines_instead_of_pressing_enter_on_yes() {
    let mut open = DecisionCardView {
        id: "card_1".parse().unwrap(),
        bot_id: "bot_1".parse().unwrap(),
        task_id: None,
        task_number: None,
        kind: "guardrail".to_owned(),
        status: "pending".to_owned(),
        version: 1,
        payload: json!({ "approveKeys": ["1"], "declineKeys": ["esc"] }),
        answer: None,
        answered_by: None,
        stale_reason: None,
        created_at: 1,
        updated_at: 1,
        expires_at: None,
        settled_at: None,
    };
    let answer = answer_of_reply(&open, "Wait, why?").unwrap();
    let sent = answer_to_run("guardrail", &open.payload, &answer).unwrap();
    assert_eq!(sent.keys, Some(vec!["esc".to_owned()]));
    assert_eq!(sent.text.as_deref(), Some("Wait, why?"));

    // A program without a dialog just gets the text, and the card stays open.
    open.payload = json!({});
    assert_eq!(answer_of_reply(&open, "Wait"), None);
}
