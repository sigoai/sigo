//! Black-box contract tests for Workspace Project validation, overlays, links, and progress.

use serde_json::json;
use sigo_service_client::WorkspaceRole;
use sigo_workspace_replica::*;

#[test]
fn normalizes_and_rejects_git_repository_remotes() {
    assert_eq!(
        normalize_project_repository("git@github.com:acme/pay.git"),
        Some("github.com/acme/pay".to_owned())
    );
    assert_eq!(
        normalize_project_repository("https://github.com/acme/pay.git/"),
        Some("github.com/acme/pay".to_owned())
    );
    assert_eq!(
        normalize_project_repository("github.com/acme/pay"),
        Some("github.com/acme/pay".to_owned())
    );
    assert_eq!(
        normalize_project_repository("ssh://git@gitlab.example.com:2222/team/app.git"),
        Some("gitlab.example.com:2222/team/app".to_owned())
    );
    assert_eq!(
        normalize_project_repository("http://localhost:3000/acme/pay"),
        Some("localhost:3000/acme/pay".to_owned())
    );
    // Invalid remotes
    assert_eq!(normalize_project_repository("/github.com/acme/local"), None);
    assert_eq!(
        normalize_project_repository("https://user@github.com/acme/pay"),
        None
    );
    assert_eq!(
        normalize_project_repository("ssh://git:secret@github.com/acme/pay"),
        None
    );
    assert_eq!(
        normalize_project_repository("https://github.com/acme/pay?a=1"),
        None
    );
    assert_eq!(
        normalize_project_repository("https://github.com/acme/pay#main"),
        None
    );
    assert_eq!(
        normalize_project_repository("https://intranet/acme/pay"),
        None
    );
}

#[test]
fn project_link_reference_handles_uuid_shaped_names_and_diacritics() {
    assert_eq!(
        project_link_reference("Payments v2", &"000000000001".to_owned().into()),
        "payments-v2-000000000001"
    );
    assert_eq!(
        project_link_reference("12345678-1234-4234-8234", &"000000000001".to_owned().into()),
        "project-12345678-1234-4234-8234-000000000001"
    );
    assert_eq!(
        project_link_reference("Café résumé", &"abcdef012345".to_owned().into()),
        "cafe-resume-abcdef012345"
    );
    assert_eq!(
        project_link_reference("中文项目", &"abcdef012345".to_owned().into()),
        "project-abcdef012345"
    );
}

#[test]
fn keeps_project_attribution_on_the_wire_only() {
    let id = "abcdef01-1234-4abc-8abc-123456789abc";
    let create = json!({ "id": id, "name": "Payments", "via": "Codex" });
    assert_eq!(normalize_create_project_payload(&create).unwrap(), create);
    let project = create_workspace_project_from_payload(&create, None, 10).unwrap();
    assert!(serde_json::to_value(project).unwrap().get("via").is_none());
    let edit = json!({ "id": id, "status": "paused", "via": "Codex" });
    assert_eq!(normalize_update_project_payload(&edit).unwrap(), edit);
    let lifecycle = json!({ "id": id, "via": "Codex" });
    assert!(validate_project_lifecycle_payload(&lifecycle).is_ok());
    assert!(normalize_update_project_payload(&lifecycle).is_err());
    assert!(validate_project_lifecycle_payload(&json!({ "id": id, "via": " " })).is_err());
}

#[test]
fn overlay_handles_update_delete_restore_and_auto_start() {
    let id = "abcdef01-1234-4abc-8abc-123456789abc";
    let created = create_workspace_project_from_payload(
        &json!({ "id": id, "name": "Offline Project", "status": "planned" }),
        Some(&"acct_1".parse().unwrap()),
        1000,
    )
    .expect("valid create payload");
    assert_eq!(created.short_id.as_str(), "abcdef011234");
    assert_eq!(created.status, ProjectStatus::Planned);
    assert_eq!(
        created
            .lead_account_id
            .as_ref()
            .map(sigo_types::id::AccountId::as_str),
        Some("acct_1")
    );

    let auto_started = apply_project_overlay(&created, ProjectOverlay::AutoStart { now: 1500 });
    assert_eq!(auto_started.status, ProjectStatus::InProgress);
    assert_eq!(auto_started.started_at, Some(1500));

    let deleted = apply_project_overlay(
        &auto_started,
        ProjectOverlay::Delete {
            now: 2000,
            actor_id: Some("acct_2".parse().unwrap()),
            actor_name: Some("Alice".to_owned()),
        },
    );
    assert_eq!(deleted.deleted_at, Some(2000));
    assert_eq!(
        deleted_project_message(&deleted),
        "Offline Project was deleted by Alice."
    );

    // Update on deleted project is ignored by overlay.
    let update_ignored = apply_project_overlay(
        &deleted,
        ProjectOverlay::Update {
            now: 2500,
            fields: ProjectUpdateFields {
                status: Some(ProjectStatus::Completed),
                ..Default::default()
            },
        },
    );
    assert_eq!(update_ignored.status, ProjectStatus::InProgress);

    // Restore rules
    assert!(can_restore_project(
        &deleted,
        Some(&"acct_1".parse().unwrap()),
        WorkspaceRole::Member,
        2500
    ));
    assert!(!can_restore_project(
        &deleted,
        Some(&"acct_2".parse().unwrap()),
        WorkspaceRole::Member,
        2500
    ));
    assert!(can_restore_project(
        &deleted,
        Some(&"acct_2".parse().unwrap()),
        WorkspaceRole::Owner,
        2500
    ));
    assert!(!can_restore_project(
        &deleted,
        Some(&"acct_1".parse().unwrap()),
        WorkspaceRole::Member,
        2000 + PROJECT_RESTORE_WINDOW_MS
    ));

    let restored = apply_project_overlay(&deleted, ProjectOverlay::Restore { now: 3000 });
    assert_eq!(restored.deleted_at, None);
    assert_eq!(restored.deleted_by, None);
}

#[test]
fn counts_only_active_outcomes_and_round_trips_their_state() {
    let outcome = ProjectOutcome {
        project_id: "11111111-1111-4111-8111-111111111111".parse().unwrap(),
        id: "22222222-2222-4222-8222-222222222222".parse().unwrap(),
        sentence: "A receipt is delivered".to_owned(),
        note: Some("Check refunds".to_owned()),
        order_key: "aV".to_owned(),
        met_by: Some("acct_1".parse().unwrap()),
        met_at: Some(0),
        deleted_at: None,
    };
    assert_eq!(
        project_outcome_from_proto(project_outcome_to_proto(&outcome)).unwrap(),
        outcome
    );
    let mut malformed = project_outcome_to_proto(&outcome);
    malformed.id = "invalid".to_owned();
    assert!(project_outcome_from_proto(malformed).is_err());
    let progress = calculate_project_progress(&[
        outcome.clone(),
        ProjectOutcome {
            met_by: None,
            met_at: None,
            ..outcome.clone()
        },
        ProjectOutcome {
            deleted_at: Some(999),
            ..outcome
        },
    ]);
    assert_eq!(progress.completed, 1);
    assert_eq!(progress.total, 2);
    assert_eq!(progress.ratio, Some(0.5));
    assert_eq!(calculate_project_progress(&[]).ratio, None);
}

#[test]
fn proto_roundtrip_preserves_all_project_fields() {
    let project = create_workspace_project_from_payload(
        &json!({
            "id": "abcdef01-1234-4abc-8abc-123456789abc",
            "name": "Payments v2",
            "summary": "Reconcile payments",
            "icon": "credit-card",
            "color": "tile-3",
            "status": "in_progress",
            "targetDate": "2027-01-14",
            "repositories": ["git@github.com:acme/pay.git"],
        }),
        Some(&"acct_1".parse().unwrap()),
        1000,
    )
    .expect("project");
    let roundtripped = project_from_proto(project_to_proto(&project)).unwrap();
    assert_eq!(roundtripped, project);
}
