//! Field-level validation for arguments received from a model.

use serde::{Deserialize, Deserializer};

/// Only the field path and our own description are safe to return to the model.
/// Deserializer messages may contain the rejected value, including credentials.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("Invalid tool argument {field}: {reason}")]
pub struct ToolArgumentError {
    pub field: String,
    pub reason: &'static str,
}

impl ToolArgumentError {
    pub fn new(field: impl Into<String>, reason: &'static str) -> Self {
        Self {
            field: field.into(),
            reason,
        }
    }

    pub fn decode<'de, T: Deserialize<'de>, D: Deserializer<'de>>(input: D) -> Result<T, Self> {
        serde_path_to_error::deserialize(input).map_err(|error| {
            let mut path = error.path().to_string();
            if path == "." {
                path.clear();
            }
            // Missing members have no value for the path tracker to visit.
            let message = error.inner().to_string();
            for (prefix, reason) in [
                ("missing field `", "required field is missing"),
                ("unknown field `", "unexpected field"),
            ] {
                if let Some((key, _)) = message.strip_prefix(prefix).and_then(|s| s.split_once('`'))
                {
                    if path.is_empty() {
                        key.clone_into(&mut path);
                    } else if !path.ends_with(key) {
                        path = format!("{path}.{key}");
                    }
                    return Self::new(path, reason);
                }
            }
            if path.is_empty() {
                "arguments".clone_into(&mut path);
            }
            Self::new(path, "check the value and type")
        })
    }
}
