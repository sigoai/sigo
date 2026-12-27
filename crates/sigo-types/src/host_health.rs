//! Wire format of the private Host daemon startup health record (ADR-0068).

use serde::{Deserialize, Serialize};

/// Startup health record persisted at `<state_dir>/daemon-health.json` with mode `0600`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "outcome", rename_all = "snake_case")]
pub enum StartupHealth {
    Serving {
        #[serde(rename = "schemaVersion")]
        schema_version: u32,
        version: String,
        since: i64,
    },
    Failed {
        #[serde(rename = "schemaVersion")]
        schema_version: u32,
        version: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        code: Option<String>,
        message: String,
        #[serde(rename = "consecutiveFailures")]
        consecutive_failures: u32,
        #[serde(rename = "firstFailureAt")]
        first_failure_at: i64,
        #[serde(rename = "lastFailureAt")]
        last_failure_at: i64,
    },
}

impl StartupHealth {
    /// Decodes the existing JSON format. The Host validates the schema and field limits.
    pub fn from_json(raw: &str) -> Option<Self> {
        serde_json::from_str(raw).ok()
    }

    /// Encodes the record without a trailing newline.
    pub fn to_json(&self) -> Result<String, serde_json::Error> {
        serde_json::to_string(self)
    }
}
