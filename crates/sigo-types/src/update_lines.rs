//! The JSON lines that `sigo update --json` writes to stdout, one object per line (ADR-0101).
//!
//! Desktop runs the updater as a separate process and reads these lines, so both sides share the
//! types. Any number of `update_progress` lines come first; one `runtime_update` or `error` line
//! ends a run. Adding a line type or a field keeps the schema version.

use serde::{Deserialize, Serialize};

/// `schemaVersion` of every line.
pub const UPDATE_SCHEMA_VERSION: u32 = 1;

/// What the updater is doing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum UpdateStage {
    /// Copies and verifies the runtime.
    Installing,
    /// Rehearses the store migrations on a copy.
    CheckingData,
    /// Replaces the Host daemon and waits until the new one serves.
    Starting,
    /// The new Host daemon failed, so the previous runtime starts again.
    RollingBack,
}

/// A stage together with its text for people.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UpdateProgress {
    pub stage: UpdateStage,
    pub message: String,
}

impl UpdateProgress {
    pub fn new(stage: UpdateStage, message: impl Into<String>) -> Self {
        Self {
            stage,
            message: message.into(),
        }
    }
}

/// What the update did with the Host daemon service.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ServiceOutcome {
    /// The service runs the selected runtime.
    Running,
    /// The person turned the service off. The runtime is installed and nothing was started.
    TurnedOff,
    /// A newer Host daemon serves, and an update never replaces it.
    NewerDaemon,
    /// This session has no service manager, so only the runtime was installed.
    Unavailable,
}

/// What a bootstrap did with the `sigo` command. It never fails the installation of the runtime.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "outcome", rename_all = "snake_case")]
pub enum CommandOutcome {
    Installed {
        path: String,
    },
    /// It is installed, but Sigo could not put its directory on `PATH`.
    NotOnPath {
        path: String,
    },
    /// Another program has the name, and Sigo keeps it.
    Occupied {
        path: String,
    },
    Failed {
        path: String,
        message: String,
    },
}

/// The failures that a caller handles in its own way.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum UpdateErrorCode {
    /// macOS does not let Sigo run in the background.
    ServiceBlocked,
    /// The new Host daemon failed, and the previous version serves again.
    UpdateRolledBack,
    /// Every other failure; the message has the detail.
    #[serde(other)]
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UpdateLineError {
    pub code: UpdateErrorCode,
    pub message: String,
    /// The next step for the person.
    pub next: String,
}

/// One line without its `schemaVersion`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum UpdateLine {
    UpdateProgress {
        stage: UpdateStage,
        message: String,
    },
    RuntimeUpdate {
        /// The selected runtime version.
        version: String,
        /// Whether this run selected another version.
        changed: bool,
        /// Whether a Host daemon of this version serves.
        active: bool,
        /// Absent when the update does not manage the service, such as in a development build.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        service: Option<ServiceOutcome>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        migration_duration_ms: Option<u64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        command: Option<CommandOutcome>,
    },
    Error {
        error: UpdateLineError,
    },
}

/// A line that this version cannot read. A reader skips it and relies on the exit status.
#[derive(Debug, thiserror::Error)]
pub enum UpdateLineParseError {
    #[error("not an update line: {0}")]
    Invalid(#[from] serde_json::Error),
    #[error("unsupported update line schema version {0}")]
    SchemaVersion(u32),
}

impl UpdateLine {
    pub fn parse(line: &str) -> Result<Self, UpdateLineParseError> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Version {
            schema_version: u32,
        }
        let Version { schema_version } = serde_json::from_str(line)?;
        if schema_version != UPDATE_SCHEMA_VERSION {
            return Err(UpdateLineParseError::SchemaVersion(schema_version));
        }
        Ok(serde_json::from_str(line)?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lines_parse_from_their_documented_form() {
        assert_eq!(
            UpdateLine::parse(
                r#"{"schemaVersion":1,"type":"update_progress","stage":"checking_data","message":"Checking your data."}"#
            )
            .unwrap(),
            UpdateLine::UpdateProgress {
                stage: UpdateStage::CheckingData,
                message: "Checking your data.".to_owned(),
            }
        );
        assert_eq!(
            UpdateLine::parse(
                r#"{"schemaVersion":1,"type":"runtime_update","version":"0.1.31","changed":true,"active":true,"service":"running","migrationDurationMs":12}"#
            )
            .unwrap(),
            UpdateLine::RuntimeUpdate {
                version: "0.1.31".to_owned(),
                changed: true,
                active: true,
                service: Some(ServiceOutcome::Running),
                migration_duration_ms: Some(12),
                command: None,
            }
        );
    }

    #[test]
    fn unknown_error_codes_read_as_failed_and_other_schema_versions_are_refused() {
        let error = |code: &str| {
            let line = format!(
                r#"{{"schemaVersion":1,"type":"error","error":{{"code":"{code}","message":"m","next":"n"}}}}"#
            );
            match UpdateLine::parse(&line).unwrap() {
                UpdateLine::Error { error } => error.code,
                other => panic!("expected an error line, got {other:?}"),
            }
        };
        assert_eq!(error("service_blocked"), UpdateErrorCode::ServiceBlocked);
        assert_eq!(
            error("update_rolled_back"),
            UpdateErrorCode::UpdateRolledBack
        );
        assert_eq!(error("a_later_code"), UpdateErrorCode::Failed);
        assert!(matches!(
            UpdateLine::parse(r#"{"schemaVersion":2,"type":"error"}"#),
            Err(UpdateLineParseError::SchemaVersion(2))
        ));
    }
}
