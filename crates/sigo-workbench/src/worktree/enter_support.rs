use super::{
    BranchIntent, CheckoutError, CoreSession, CoreTerminal, Digest, EnterWorktreeResponse,
    GitCatalog, HERDR_SPACE_LABEL, HERDR_TAB_LABEL, HashMap, HashSet, Sha256, StatusCode,
    TerminalListParams, TerminalState, Trailer, Value, VersionedSnapshot, WorktreeBranchPlanKind,
    WorktreeIntent, WorktreeIntentKind, checkout_worktree, codes, compute_branch_intent,
    git_location, layout_shows_terminal, read_git_catalog,
};
use sigo_types::id::{CoreId, LayoutIntentId, SpaceId, TabId, TerminalId};

pub(super) async fn resolve_or_create_branch_checkout(
    catalog: &GitCatalog,
    branch: &str,
    expected_kind: WorktreeBranchPlanKind,
    expected_path: &str,
    may_control: bool,
) -> Result<String, Trailer> {
    let intent = compute_branch_intent(catalog, branch).await.map_err(|()| {
        Trailer::error(
            StatusCode::Unavailable,
            codes::WORKTREE_OPEN_FAILED,
            "Could not evaluate branch intent.",
        )
    })?;

    let (target_path, create_branch) = match intent {
        BranchIntent::Invalid => {
            return Err(Trailer::error(
                StatusCode::FailedPrecondition,
                codes::INVALID_BRANCH,
                "Invalid Git branch name.",
            ));
        }
        BranchIntent::Conflict(_) => {
            return Err(Trailer::error(
                StatusCode::FailedPrecondition,
                codes::WORKTREE_EXISTS,
                "The target directory already exists.",
            ));
        }
        BranchIntent::Open(path) => {
            return if path == expected_path {
                Ok(path)
            } else {
                Err(Trailer::error(
                    StatusCode::FailedPrecondition,
                    codes::WORKTREE_STATE_CHANGED,
                    "This branch changed.",
                ))
            };
        }
        BranchIntent::ExistingBranch(path) => {
            if expected_kind != WorktreeBranchPlanKind::ExistingBranch || path != expected_path {
                return Err(Trailer::error(
                    StatusCode::FailedPrecondition,
                    codes::WORKTREE_STATE_CHANGED,
                    "This branch changed.",
                ));
            }
            (path, false)
        }
        BranchIntent::NewBranch(path) => {
            if expected_kind != WorktreeBranchPlanKind::NewBranch || path != expected_path {
                return Err(Trailer::error(
                    StatusCode::FailedPrecondition,
                    codes::WORKTREE_STATE_CHANGED,
                    "This branch changed.",
                ));
            }
            (path, true)
        }
    };

    if !may_control {
        return Err(Trailer::error(
            StatusCode::PermissionDenied,
            codes::CONTROL_DENIED,
            "Control permission is required to create a worktree.",
        ));
    }

    let checked_out = checkout_worktree(
        &catalog.source.checkout,
        &target_path,
        branch,
        create_branch,
    )
    .await;

    // Re-read after git returns (even if timed out or another client raced to add the same branch).
    let after = read_git_catalog(&catalog.source).await.map_err(|()| {
        Trailer::error(
            StatusCode::Unavailable,
            codes::WORKTREE_OPEN_FAILED,
            "Could not re-read worktree catalog.",
        )
    })?;
    let next = compute_branch_intent(&after, branch).await.map_err(|()| {
        Trailer::error(
            StatusCode::Unavailable,
            codes::WORKTREE_OPEN_FAILED,
            "Could not verify created worktree.",
        )
    })?;
    match next {
        BranchIntent::Open(path) if path == target_path => Ok(path),
        BranchIntent::Open(_) => Err(Trailer::error(
            StatusCode::FailedPrecondition,
            codes::WORKTREE_STATE_CHANGED,
            "This branch changed.",
        )),
        BranchIntent::Conflict(_) => Err(Trailer::error(
            StatusCode::FailedPrecondition,
            codes::WORKTREE_EXISTS,
            "The target directory already exists.",
        )),
        _ => Err(Trailer::error(
            StatusCode::FailedPrecondition,
            codes::WORKTREE_FAILED,
            match checked_out {
                Err(refused @ CheckoutError::Refused(_)) => refused.to_string(),
                _ => "Git could not create the checkout.".to_owned(),
            },
        )),
    }
}

pub(super) async fn find_spaces_for_checkouts(
    doc: Option<&Value>,
    places: &HashMap<String, String>,
    common_dir: &str,
    paths: &HashSet<String>,
) -> HashMap<String, (SpaceId, Option<String>)> {
    let mut found = HashMap::new();
    let Some(spaces) = doc.and_then(|d| d.get("spaces")).and_then(Value::as_array) else {
        return found;
    };
    for space in spaces {
        let Some(space_id) = space
            .get("id")
            .and_then(Value::as_str)
            .and_then(|id| id.parse::<SpaceId>().ok())
        else {
            continue;
        };
        let Some(cwd) = places.get(space_id.as_str()) else {
            continue;
        };
        if let Ok(Some(loc)) = git_location(cwd).await
            && loc.common_dir == common_dir
            && paths.contains(&loc.checkout)
            && !found.contains_key(&loc.checkout)
        {
            let name = space
                .get("name")
                .and_then(Value::as_str)
                .map(ToOwned::to_owned);
            found.insert(loc.checkout, (space_id, name));
        }
    }
    found
}

pub(super) fn layout_has_space(doc: Option<&Value>, space_id: &SpaceId) -> bool {
    doc.and_then(|d| d.get("spaces"))
        .and_then(Value::as_array)
        .is_some_and(|spaces| {
            spaces
                .iter()
                .any(|sp| sp.get("id").and_then(Value::as_str) == Some(space_id.as_str()))
        })
}

pub(super) async fn recover_worktree_terminal(
    session: &CoreSession,
    doc: Option<&Value>,
    space_id: &SpaceId,
    tab_id: &TabId,
    cwd: &str,
) -> Result<Option<TerminalId>, Trailer> {
    let list = session
        .terminal_list(TerminalListParams {
            all: Some(true),
            labels: None,
        })
        .await
        .map_err(|_| {
            Trailer::error(
                StatusCode::DeadlineExceeded,
                codes::OUTCOME_UNKNOWN,
                "Could not verify worktree terminal directory.",
            )
        })?;
    let matches: Vec<&CoreTerminal> = list
        .terminals
        .iter()
        .filter(|t| {
            t.labels.get(HERDR_SPACE_LABEL).map(String::as_str) == Some(space_id.as_str())
                && t.labels.get(HERDR_TAB_LABEL).map(String::as_str) == Some(tab_id.as_str())
        })
        .collect();
    if matches.is_empty() {
        return Ok(None);
    }
    let &[matched] = matches.as_slice() else {
        return Err(Trailer::error(
            StatusCode::DeadlineExceeded,
            codes::OUTCOME_UNKNOWN,
            "Ambiguous worktree terminal recovery state.",
        ));
    };
    let shown = doc.is_some_and(|d| layout_shows_terminal(d, &matched.address));
    if matched.state != TerminalState::Live || matched.cwd != cwd || shown {
        return Err(Trailer::error(
            StatusCode::DeadlineExceeded,
            codes::OUTCOME_UNKNOWN,
            "Uncertain worktree terminal recovery state.",
        ));
    }
    parse_worktree_address(&matched.address).map(Some)
}

pub(super) fn parse_worktree_address(address: &str) -> Result<TerminalId, Trailer> {
    address.parse().map_err(|_| {
        Trailer::error(
            StatusCode::DeadlineExceeded,
            codes::OUTCOME_UNKNOWN,
            "Invalid worktree terminal address.",
        )
    })
}

pub(super) fn deterministic_worktree_intent_id(
    core_id: &CoreId,
    common_dir: &str,
    path: &str,
) -> Result<LayoutIntentId, Trailer> {
    let payload = serde_json::to_string(&[core_id.as_str(), common_dir, path]).unwrap_or_default();
    let digest = Sha256::digest(payload.as_bytes());
    let mut hex = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{b:02x}");
    }
    format!(
        "{}-{}-8{}-8{}-{}",
        &hex[0..8],
        &hex[8..12],
        &hex[13..16],
        &hex[17..20],
        &hex[20..32]
    )
    .parse()
    .map_err(|_| super::invalid_req("Invalid worktree intent."))
}

pub(super) fn build_enter_response(
    space_id: SpaceId,
    checkout: String,
    snapshot: &VersionedSnapshot,
) -> Result<EnterWorktreeResponse, Trailer> {
    let snapshot_value_json = match &snapshot.value {
        Some(v) => Some(serde_json::to_string(v).map_err(|_| {
            Trailer::error(
                StatusCode::Internal,
                codes::WORKTREE_OPEN_FAILED,
                "Failed to serialize layout snapshot.",
            )
        })?),
        None => None,
    };
    Ok(EnterWorktreeResponse {
        space_id: space_id.into_inner(),
        checkout,
        snapshot_version: snapshot.version,
        snapshot_value_json,
    })
}

pub(super) fn branch_intent_to_proto(intent: &BranchIntent) -> WorktreeIntent {
    match intent {
        BranchIntent::Invalid => WorktreeIntent {
            kind: WorktreeIntentKind::Invalid as i32,
            path: None,
        },
        BranchIntent::Conflict(path) => WorktreeIntent {
            kind: WorktreeIntentKind::Conflict as i32,
            path: Some(path.clone()),
        },
        BranchIntent::Open(path) => WorktreeIntent {
            kind: WorktreeIntentKind::Open as i32,
            path: Some(path.clone()),
        },
        BranchIntent::ExistingBranch(path) => WorktreeIntent {
            kind: WorktreeIntentKind::ExistingBranch as i32,
            path: Some(path.clone()),
        },
        BranchIntent::NewBranch(path) => WorktreeIntent {
            kind: WorktreeIntentKind::NewBranch as i32,
            path: Some(path.clone()),
        },
    }
}
