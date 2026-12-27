use super::{
    CLEANUP_TIMEOUT, CoreError, CoreErrorKind, CoreRpcCallOptions, CoreSession, DocGetParams,
    DocGetResult, DocSetParams, DocSetResult, HERDR_APP_DOC_NAME, METHOD_DOC_GET, METHOD_DOC_SET,
    REPLACE_ATTEMPTS, Value, VersionedSnapshot, validate_layout_document,
};

// --- Core layout replacement helpers (for RerunTerminal) ---

pub(super) async fn read_layout_doc_for_target(
    session: &CoreSession,
    machine_name: Option<&str>,
) -> Result<VersionedSnapshot, CoreError> {
    let params = DocGetParams {
        name: HERDR_APP_DOC_NAME.to_owned(),
        on: machine_name.map(ToOwned::to_owned),
    };
    let res: Result<DocGetResult, CoreError> = session
        .call_typed(METHOD_DOC_GET, &params, CoreRpcCallOptions::default())
        .await;
    match res {
        Ok(doc) => {
            let value = if doc.value.is_null() {
                None
            } else {
                validate_layout_document(&doc.value).map_err(|err| {
                    herdr_client::error::CoreProtocolError::new(format!(
                        "serialization error: {err}"
                    ))
                    .with_source(err)
                })?;
                Some(doc.value)
            };
            Ok(VersionedSnapshot {
                version: doc.version,
                value,
            })
        }
        Err(CoreError::Rpc(rpc)) if rpc.kind == CoreErrorKind::NotFound => Ok(VersionedSnapshot {
            version: 0,
            value: None,
        }),
        Err(err) => Err(err),
    }
}

pub(super) async fn write_layout_doc_for_target(
    session: &CoreSession,
    machine_name: Option<&str>,
    version: u64,
    value: Value,
) -> Result<Option<u64>, CoreError> {
    let params = DocSetParams {
        name: HERDR_APP_DOC_NAME.to_owned(),
        version,
        value,
        on: machine_name.map(ToOwned::to_owned),
    };
    let res: Result<DocSetResult, CoreError> = session
        .call_typed(
            METHOD_DOC_SET,
            &params,
            CoreRpcCallOptions {
                write: true,
                ..Default::default()
            },
        )
        .await;
    match res {
        Ok(set) => Ok(Some(set.version)),
        Err(CoreError::Rpc(rpc)) if rpc.kind == CoreErrorKind::Conflict => Ok(None),
        Err(err) => Err(err),
    }
}

/// Replaces all pane blocks pointing at `from` with `to` in-place while preserving all unknown
/// fields and existing key order (`serde_json` `preserve_order`). Returns `true` if modified.
pub(super) fn replace_terminal_in_document(doc: &mut Value, from: &str, to: &str) -> bool {
    let Some(spaces) = doc.get_mut("spaces").and_then(Value::as_array_mut) else {
        return false;
    };
    let mut changed = false;
    for space in spaces {
        let Some(tabs) = space.get_mut("tabs").and_then(Value::as_array_mut) else {
            continue;
        };
        for tab in tabs {
            if let Some(root) = tab.get_mut("root")
                && swap_terminal_in_node(root, from, to)
            {
                changed = true;
            }
        }
    }
    changed
}

pub(super) fn swap_terminal_in_node(node: &mut Value, from: &str, to: &str) -> bool {
    let node_type = node
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    if node_type == "row" || node_type == "column" {
        let Some(children) = node.get_mut("children").and_then(Value::as_array_mut) else {
            return false;
        };
        let mut changed = false;
        for child in children {
            if swap_terminal_in_node(child, from, to) {
                changed = true;
            }
        }
        return changed;
    }
    if node_type != "block" {
        return false;
    }
    let Some(content) = node.get_mut("content").and_then(Value::as_object_mut) else {
        return false;
    };
    if content.get("terminal").and_then(Value::as_str) != Some(from) {
        return false;
    }
    content.insert("terminal".to_owned(), Value::String(to.to_owned()));
    true
}

pub(super) async fn replace_terminal_in_layout(
    session: &CoreSession,
    machine_name: Option<&str>,
    from: &str,
    to: &str,
) -> Result<Option<VersionedSnapshot>, CoreError> {
    for attempt in 0..REPLACE_ATTEMPTS {
        let snapshot = read_layout_doc_for_target(session, machine_name).await?;
        let Some(mut doc) = snapshot.value else {
            return Ok(None);
        };
        if !replace_terminal_in_document(&mut doc, from, to) {
            return Ok(None);
        }
        if let Some(new_version) =
            write_layout_doc_for_target(session, machine_name, snapshot.version, doc.clone())
                .await?
        {
            return Ok(Some(VersionedSnapshot {
                version: new_version,
                value: Some(doc),
            }));
        }
        if attempt + 1 >= REPLACE_ATTEMPTS {
            return Err(CoreError::Protocol(
                herdr_client::error::CoreProtocolError::new("Layout kept changing."),
            ));
        }
    }
    Ok(None)
}

pub(super) async fn best_effort_remove_terminal(session: &CoreSession, routed_address: &str) {
    let _ = tokio::time::timeout(CLEANUP_TIMEOUT, session.terminal_kill(routed_address)).await;
    let _ = tokio::time::timeout(CLEANUP_TIMEOUT, session.terminal_rm(routed_address)).await;
}
