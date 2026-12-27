//! Apply WatchLayout patches to the cached topic view.
use crate::model::LayoutMachineError;
use alloc::borrow::ToOwned;
use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec::Vec;
use serde_json::{Map, Value};

/// Applies a bounded `WatchLayout` JSON topic patch (`op: "set" | "remove"`) to a cached view value.
pub fn apply_topic_patch(view: &mut Value, patch_json: &str) -> Result<(), LayoutMachineError> {
    let ops: Vec<Value> = serde_json::from_str(patch_json)
        .map_err(|err| LayoutMachineError::InvalidPatch(err.to_string()))?;
    for op in ops {
        let obj = op
            .as_object()
            .ok_or_else(|| LayoutMachineError::InvalidPatch(String::from("op must be object")))?;
        let kind = obj
            .get("op")
            .and_then(Value::as_str)
            .ok_or_else(|| LayoutMachineError::InvalidPatch(String::from("missing op kind")))?;
        let path = obj
            .get("path")
            .and_then(Value::as_array)
            .ok_or_else(|| LayoutMachineError::InvalidPatch(String::from("missing path array")))?;
        match kind {
            "set" => {
                let value = obj.get("value").cloned().unwrap_or(Value::Null);
                apply_patch_set(view, path, value)?;
            }
            "remove" => {
                apply_patch_remove(view, path)?;
            }
            other => {
                return Err(LayoutMachineError::InvalidPatch(format!(
                    "unsupported patch op '{other}'"
                )));
            }
        }
    }
    Ok(())
}

fn apply_patch_set(
    target: &mut Value,
    path: &[Value],
    value: Value,
) -> Result<(), LayoutMachineError> {
    let Some((last, parents)) = path.split_last() else {
        *target = value;
        return Ok(());
    };
    let mut cursor = target;
    for segment in parents {
        cursor = step_mut(cursor, segment)?;
    }
    if let Some(key) = last.as_str() {
        let obj = cursor.as_object_mut().ok_or_else(|| {
            LayoutMachineError::InvalidPatch(format!("expected object before key '{key}'"))
        })?;
        obj.insert(key.to_owned(), value);
        Ok(())
    } else if let Some(idx) = last.as_u64() {
        let arr = cursor.as_array_mut().ok_or_else(|| {
            LayoutMachineError::InvalidPatch(format!("expected array before index {idx}"))
        })?;
        let slot = usize::try_from(idx)
            .ok()
            .and_then(|i| arr.get_mut(i))
            .ok_or_else(|| {
                LayoutMachineError::InvalidPatch(format!("array index {idx} out of bounds"))
            })?;
        *slot = value;
        Ok(())
    } else {
        Err(LayoutMachineError::InvalidPatch(String::from(
            "invalid path segment",
        )))
    }
}

fn apply_patch_remove(target: &mut Value, path: &[Value]) -> Result<(), LayoutMachineError> {
    let Some((last, parents)) = path.split_last() else {
        *target = Value::Null;
        return Ok(());
    };
    let mut cursor = target;
    for segment in parents {
        cursor = step_mut(cursor, segment)?;
    }
    if let Some(key) = last.as_str() {
        if let Some(obj) = cursor.as_object_mut() {
            obj.remove(key);
        }
        Ok(())
    } else if let Some(idx) = last.as_u64() {
        if let Some(arr) = cursor.as_array_mut()
            && let Ok(idx) = usize::try_from(idx)
            && idx < arr.len()
        {
            arr.remove(idx);
        }
        Ok(())
    } else {
        Err(LayoutMachineError::InvalidPatch(String::from(
            "invalid path segment",
        )))
    }
}

fn step_mut<'a>(
    cursor: &'a mut Value,
    segment: &Value,
) -> Result<&'a mut Value, LayoutMachineError> {
    if let Some(key) = segment.as_str() {
        let obj = cursor.as_object_mut().ok_or_else(|| {
            LayoutMachineError::InvalidPatch(format!("expected object at '{key}'"))
        })?;
        Ok(obj
            .entry(key.to_owned())
            .or_insert_with(|| Value::Object(Map::new())))
    } else if let Some(idx) = segment.as_u64() {
        let arr = cursor.as_array_mut().ok_or_else(|| {
            LayoutMachineError::InvalidPatch(format!("expected array at index {idx}"))
        })?;
        usize::try_from(idx)
            .ok()
            .and_then(|i| arr.get_mut(i))
            .ok_or_else(|| LayoutMachineError::InvalidPatch(format!("index {idx} out of bounds")))
    } else {
        Err(LayoutMachineError::InvalidPatch(String::from(
            "invalid path segment",
        )))
    }
}
