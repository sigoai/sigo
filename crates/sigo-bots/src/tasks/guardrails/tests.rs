use super::*;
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
        None,
        None,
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
        None,
        None,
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
        None,
        None,
    );
    match d3 {
        RunInterruptionDecision::Guardrail {
            rule_id,
            rule_label,
            ..
        } => {
            assert_eq!(rule_id, "merge_main");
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
        None,
        None,
    );
    assert!(matches!(
        auth,
        RunInterruptionDecision::Guardrail { ref rule_id, .. } if rule_id == "signin_2fa"
    ));

    let timeout = evaluate_run_interruption(
        "all_except_guardrails",
        &guardrails,
        "Run vitest? (y/n)",
        DEFAULT_MAX_RUN_DURATION_MS + 1,
        None,
        None,
    );
    assert!(matches!(
        timeout,
        RunInterruptionDecision::Guardrail { ref rule_id, .. } if rule_id == "max_run_duration"
    ));
}

#[test]
fn ask_everything_never_delegates_and_extracts_numbered_options() {
    let guardrails = create_default_bot_guardrails();
    let prompt = "Choose strategy:\n1) Minimal fix\n2) Full refactor\n3) Skip";
    let res = evaluate_run_interruption("ask_everything", &guardrails, prompt, 1_000, None, None);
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
