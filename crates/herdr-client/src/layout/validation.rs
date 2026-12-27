use serde_json::Value;
use thiserror::Error;

/// Validation failure when checking known fields of a `herdr-app` layout document.
#[derive(Clone, Debug, Error, PartialEq, Eq)]
#[error("invalid layout document at {path}: {reason}")]
pub struct LayoutValidationError {
    pub path: String,
    pub reason: String,
}

/// Validate only the known structural fields of a `herdr-app` document while tolerating all
/// unknown top-level, space, tab, node, size, and content properties and unknown node types.
pub fn validate_layout_document(doc: &Value) -> Result<(), LayoutValidationError> {
    let obj = doc.as_object().ok_or_else(|| LayoutValidationError {
        path: "$".into(),
        reason: "document must be a JSON object".into(),
    })?;
    let spaces =
        obj.get("spaces")
            .and_then(Value::as_array)
            .ok_or_else(|| LayoutValidationError {
                path: "$.spaces".into(),
                reason: "missing spaces array".into(),
            })?;
    for (si, space) in spaces.iter().enumerate() {
        let sp_path = format!("$.spaces[{si}]");
        let sp = space.as_object().ok_or_else(|| LayoutValidationError {
            path: sp_path.clone(),
            reason: "space must be an object".into(),
        })?;
        require_non_empty_string(sp.get("id"), &format!("{sp_path}.id"))?;
        check_optional_nullable_string(sp.get("name"), &format!("{sp_path}.name"))?;
        check_optional_nullable_string(sp.get("folder"), &format!("{sp_path}.folder"))?;
        let tabs =
            sp.get("tabs")
                .and_then(Value::as_array)
                .ok_or_else(|| LayoutValidationError {
                    path: format!("{sp_path}.tabs"),
                    reason: "missing tabs array".into(),
                })?;
        for (ti, tab) in tabs.iter().enumerate() {
            let tb_path = format!("{sp_path}.tabs[{ti}]");
            let tb = tab.as_object().ok_or_else(|| LayoutValidationError {
                path: tb_path.clone(),
                reason: "tab must be an object".into(),
            })?;
            require_non_empty_string(tb.get("id"), &format!("{tb_path}.id"))?;
            check_optional_nullable_string(tb.get("name"), &format!("{tb_path}.name"))?;
            let root = tb.get("root").ok_or_else(|| LayoutValidationError {
                path: format!("{tb_path}.root"),
                reason: "missing root node".into(),
            })?;
            validate_node(root, &format!("{tb_path}.root"))?;
        }
    }
    Ok(())
}

fn validate_node(node: &Value, path: &str) -> Result<(), LayoutValidationError> {
    let obj = node.as_object().ok_or_else(|| LayoutValidationError {
        path: path.into(),
        reason: "node must be an object".into(),
    })?;
    require_non_empty_string(obj.get("id"), &format!("{path}.id"))?;
    let node_type =
        obj.get("type")
            .and_then(Value::as_str)
            .ok_or_else(|| LayoutValidationError {
                path: format!("{path}.type"),
                reason: "missing string type".into(),
            })?;
    if matches!(node_type, "block" | "row" | "column") {
        check_optional_nullable_string(obj.get("title"), &format!("{path}.title"))?;
        if let Some(size) = obj.get("size")
            && !size.is_null()
        {
            let size_obj = size.as_object().ok_or_else(|| LayoutValidationError {
                path: format!("{path}.size"),
                reason: "size must be an object or null".into(),
            })?;
            if let Some(weight) = size_obj.get("weight") {
                let w = weight.as_f64().ok_or_else(|| LayoutValidationError {
                    path: format!("{path}.size.weight"),
                    reason: "weight must be a positive number".into(),
                })?;
                if !(w.is_finite() && w > 0.0) {
                    return Err(LayoutValidationError {
                        path: format!("{path}.size.weight"),
                        reason: "weight must be positive".into(),
                    });
                }
            }
        }
    }
    match node_type {
        "block" => {
            if let Some(content) = obj.get("content")
                && !content.is_null()
            {
                let cobj = content.as_object().ok_or_else(|| LayoutValidationError {
                    path: format!("{path}.content"),
                    reason: "content must be an object or null".into(),
                })?;
                if let Some(term) = cobj.get("terminal") {
                    require_non_empty_string(Some(term), &format!("{path}.content.terminal"))?;
                }
                if let Some(file) = cobj.get("file") {
                    let fobj = file.as_object().ok_or_else(|| LayoutValidationError {
                        path: format!("{path}.content.file"),
                        reason: "file must be an object".into(),
                    })?;
                    require_non_empty_string(
                        fobj.get("path"),
                        &format!("{path}.content.file.path"),
                    )?;
                }
            }
        }
        "row" | "column" => {
            let children = obj
                .get("children")
                .and_then(Value::as_array)
                .ok_or_else(|| LayoutValidationError {
                    path: format!("{path}.children"),
                    reason: "split node missing children array".into(),
                })?;
            for (ci, child) in children.iter().enumerate() {
                validate_node(child, &format!("{path}.children[{ci}]"))?;
            }
        }
        _ => {
            // Unknown node types (e.g. `webview`, `stack`, future herdr-app nodes) are preserved untouched.
        }
    }
    Ok(())
}

fn require_non_empty_string(val: Option<&Value>, path: &str) -> Result<(), LayoutValidationError> {
    let s = val
        .and_then(Value::as_str)
        .ok_or_else(|| LayoutValidationError {
            path: path.into(),
            reason: "expected non-empty string".into(),
        })?;
    if s.is_empty() {
        return Err(LayoutValidationError {
            path: path.into(),
            reason: "expected non-empty string".into(),
        });
    }
    Ok(())
}

fn check_optional_nullable_string(
    val: Option<&Value>,
    path: &str,
) -> Result<(), LayoutValidationError> {
    if let Some(v) = val
        && !v.is_null()
        && !v.is_string()
    {
        return Err(LayoutValidationError {
            path: path.into(),
            reason: "expected string or null".into(),
        });
    }
    Ok(())
}
