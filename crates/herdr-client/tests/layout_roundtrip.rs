use herdr_client::layout::{
    LayoutEditOutcome, LayoutIntent, StartedTerminal, edit_layout_document,
    validate_layout_document,
};
use serde::Deserialize;
use serde_json::Value;
use std::path::PathBuf;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GoldenVectorFile {
    document_version: u64,
    before: Value,
    started: GoldenStarted,
    cases: Vec<GoldenCase>,
}

#[derive(Deserialize)]
struct GoldenStarted {
    address: String,
    cwd: Option<String>,
}

#[derive(Deserialize)]
struct GoldenCase {
    name: String,
    intent: LayoutIntent,
    version: u64,
    outcome: LayoutEditOutcome,
    after: Option<Value>,
}

#[test]
fn all_layout_intent_golden_vectors_match_byte_for_byte_with_key_order() {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../packages/golden-vectors/vectors/layout/intents.json");
    let raw = std::fs::read_to_string(&path)
        .unwrap_or_else(|err| panic!("failed to read {}: {err}", path.display()));
    let fixture: GoldenVectorFile = serde_json::from_str(&raw).expect("parse golden vectors");
    validate_layout_document(&fixture.before).expect("before doc must be valid");
    assert_eq!(
        fixture.cases.len(),
        27,
        "expected all 27 golden vector cases"
    );

    let started = StartedTerminal {
        address: fixture.started.address.parse().unwrap(),
        cwd: fixture.started.cwd,
    };

    for case in &fixture.cases {
        let actual = edit_layout_document(
            fixture.document_version,
            Some(&fixture.before),
            case.version,
            &case.intent,
            Some(&started),
        );
        assert_eq!(
            actual.outcome, case.outcome,
            "outcome mismatch in case `{}`",
            case.name
        );

        match (&actual.after, &case.after) {
            (None, None) => {}
            (Some(actual_doc), Some(expected_doc)) => {
                validate_layout_document(actual_doc)
                    .unwrap_or_else(|err| panic!("invalid after doc in `{}`: {err}", case.name));
                // Compare serialized JSON strings so key order and unknown fields are verified byte-for-byte!
                let actual_json = serde_json::to_string_pretty(actual_doc).unwrap();
                let expected_json = serde_json::to_string_pretty(expected_doc).unwrap();
                assert_eq!(
                    actual_json, expected_json,
                    "ordered JSON mismatch in case `{}`",
                    case.name
                );
            }
            (a, e) => panic!(
                "after presence mismatch in case `{}`: actual={}, expected={}",
                case.name,
                a.is_some(),
                e.is_some()
            ),
        }
    }
}

#[test]
fn locked_herdr_app_sample_document_round_trips_all_untouched_fields_byte_for_byte() {
    // Representative document produced by pinned herdr-app (`src/mirror.rs` + `src/model.rs` +
    // `src/layout.rs` at commit be056017fb72d48012b5c2074abab6e370cf9686), including `floating`,
    // `stack`, `mod` blocks, `padding`, `active`, `recent`, `settled`, `zoomed`, `before`,
    // `focused`, `machine`, and future unknown extension keys.
    let sample_json = r##"{
  "active": "sp-main",
  "recent": [
    {
      "name": "archive",
      "folder": "/Users/dev/archive"
    }
  ],
  "spaces": [
    {
      "id": "sp-main",
      "name": "Workspace",
      "folder": "/Users/dev/repo",
      "machine": null,
      "active": "tb-code",
      "x-herdr-space-theme": {
        "accent": "#38bdf8",
        "density": "compact"
      },
      "tabs": [
        {
          "id": "tb-code",
          "name": "Editor",
          "focused": "p-term-1",
          "before": [
            "p-mod-1"
          ],
          "zoomed": null,
          "settled": 1730000000000,
          "x-herdr-tab-flags": [
            "pinned",
            "auto-title"
          ],
          "root": {
            "id": "tb-code",
            "type": "row",
            "padding": [
              4,
              8,
              4,
              8
            ],
            "floating": [
              {
                "id": "float-1",
                "rect": [
                  10,
                  20,
                  400,
                  300
                ],
                "content": {
                  "terminal": "t99"
                }
              }
            ],
            "children": [
              {
                "id": "p-term-1",
                "type": "block",
                "size": {
                  "weight": 2,
                  "min_px": 160
                },
                "content": {
                  "terminal": "t1",
                  "x-scrollback-pin": false
                }
              },
              {
                "id": "stack-right",
                "type": "stack",
                "active": "p-mod-1",
                "children": [
                  {
                    "id": "p-mod-1",
                    "type": "block",
                    "content": {
                      "mod": "changes",
                      "props": {
                        "diffMode": "split"
                      }
                    }
                  }
                ]
              }
            ]
          }
        }
      ]
    },
    {
      "id": "sp-remote",
      "name": "Build Box",
      "folder": "/srv/build",
      "machine": "rohan",
      "x-remote-meta": {
        "region": "us-east",
        "priority": 1
      },
      "tabs": [
        {
          "id": "tb-remote",
          "name": "Daemon",
          "root": {
            "id": "tb-remote",
            "type": "row",
            "children": [
              {
                "id": "p-remote-1",
                "type": "block",
                "content": {
                  "terminal": "rohan/t7"
                }
              }
            ]
          }
        }
      ]
    }
  ],
  "x-herdr-schema-version": 4
}"##;

    let before: Value = serde_json::from_str(sample_json).expect("parse herdr-app sample");
    validate_layout_document(&before).expect("herdr-app sample validates");

    // 1. Round-trip untouched document byte-for-byte.
    assert_eq!(serde_json::to_string_pretty(&before).unwrap(), sample_json);

    // 2. Rename only `sp-remote`; verify EVERY other byte in the document (including `active`,
    //    `recent`, `floating`, `stack`, `mod`, `padding`, `min_px`, `x-*`, key order) is unchanged!
    let edit = edit_layout_document(
        12,
        Some(&before),
        12,
        &LayoutIntent::Rename {
            space_id: "sp-remote".parse().unwrap(),
            tab_id: None,
            name: "Build Box v2".into(),
        },
        None,
    );
    assert_eq!(
        edit.outcome,
        LayoutEditOutcome::Settled {
            obsolete: false,
            created_tab_id: None,
            created_pane_id: None,
            focused_pane_id: None,
        }
    );
    let after = edit.after.expect("rename must produce updated document");
    let expected_json = sample_json.replacen("\"Build Box\"", "\"Build Box v2\"", 1);
    assert_eq!(serde_json::to_string_pretty(&after).unwrap(), expected_json);
}
