//! Terminal write/exec commands and resume-scope eviction on `TerminalStreams`.

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64_STD;
use herdr_client::types::{TerminalAttachParams, TerminalState};
use sigo_protocol::terminals::v1::{
    ExecProgramRequest, ExecProgramResponse, SendInputRequest, SendInputResponse,
};

use crate::manager::TerminalStreams;
use crate::stream::SharedTerminalStream;
use crate::util::is_not_found_or_finished;

/// Maximum combined stdout + stderr bytes returned by `sigo terminal exec` (512 KiB).
pub const TERMINAL_EXEC_OUTPUT_BYTES: usize = 512 * 1024;

/// Default `sigo terminal exec` timeout in seconds.
const DEFAULT_EXEC_TIMEOUT_SECS: u32 = 10;

impl TerminalStreams {
    pub async fn send_input(&self, req: SendInputRequest) -> SendInputResponse {
        tracing::debug!(
            payload = %sigo_host_core::RedactedTerminalPayload(req.data.len()),
            "forwarding terminal input RPC"
        );
        let Some(reference) = req.reference else {
            return SendInputResponse {
                accepted: false,
                error_code: "terminal_unavailable".to_owned(),
            };
        };
        if reference.environment_id != self.local_environment_id().await.as_str()
            || reference.terminal_id.contains('/')
        {
            return SendInputResponse {
                accepted: false,
                error_code: "terminal_unavailable".to_owned(),
            };
        }
        let Ok(core_id) = reference.core_id.parse() else {
            return SendInputResponse {
                accepted: false,
                error_code: "core_unavailable".to_owned(),
            };
        };
        let Some((_, session)) = self.find_core(&core_id).await else {
            return SendInputResponse {
                accepted: false,
                error_code: "core_unavailable".to_owned(),
            };
        };
        let term = match session.terminal_get(&reference.terminal_id).await {
            Ok(t) => t,
            Err(err) => {
                let code = if is_not_found_or_finished(&err) {
                    "terminal_unavailable"
                } else {
                    "core_unavailable"
                };
                return SendInputResponse {
                    accepted: false,
                    error_code: code.to_owned(),
                };
            }
        };
        if term.state != TerminalState::Live {
            return SendInputResponse {
                accepted: false,
                error_code: "terminal_unavailable".to_owned(),
            };
        }
        if term.cols == 0 || term.rows == 0 {
            return SendInputResponse {
                accepted: false,
                error_code: "unsupported".to_owned(),
            };
        }

        let attach_params = TerminalAttachParams {
            caller: None,
            cols: term.cols,
            display: None,
            history: Some(0),
            observe: Some(false),
            resize_notifications: Some(false),
            resumed: None,
            rows: term.rows,
            terminal: reference.terminal_id.clone(),
            size_control: None,
        };
        let mut channel = match session
            .attach_terminal(attach_params, Some(Duration::from_secs(5)))
            .await
        {
            Ok(ch) => ch,
            Err(err) => {
                let code = if is_not_found_or_finished(&err) {
                    "terminal_unavailable"
                } else {
                    "core_unavailable"
                };
                return SendInputResponse {
                    accepted: false,
                    error_code: code.to_owned(),
                };
            }
        };
        if channel.send_input(&req.data).is_err() {
            channel.close();
            return SendInputResponse {
                accepted: false,
                error_code: "outcome_unknown".to_owned(),
            };
        }
        // Issue a fast round-trip `terminal.get` on the same framed socket so all queued outbound
        // `DATA` frames are guaranteed written and processed by `herdr-core` before closing.
        let _ = session.terminal_get(&reference.terminal_id).await;
        channel.close();
        SendInputResponse {
            accepted: true,
            error_code: String::new(),
        }
    }

    /// Handles `TerminalService/ExecProgram` RPC (executes argv in terminal's foreground cwd,
    /// truncating stdout + stderr combined to 512 KiB).
    pub async fn exec_program(&self, req: ExecProgramRequest) -> ExecProgramResponse {
        let err_resp = |code: &str| ExecProgramResponse {
            stdout: Vec::new(),
            stderr: Vec::new(),
            has_exit_code: false,
            exit_code: 0,
            timed_out: false,
            truncated: false,
            error_code: code.to_owned(),
        };

        let Some(reference) = req.reference else {
            return err_resp("terminal_unavailable");
        };
        if reference.environment_id != self.local_environment_id().await.as_str()
            || reference.terminal_id.contains('/')
            || req.argv.is_empty()
        {
            return err_resp("terminal_unavailable");
        }
        let Ok(core_id) = reference.core_id.parse() else {
            return err_resp("core_unavailable");
        };
        let Some((_, session)) = self.find_core(&core_id).await else {
            return err_resp("core_unavailable");
        };
        let term = match session.terminal_get(&reference.terminal_id).await {
            Ok(t) => t,
            Err(err) => {
                return err_resp(if is_not_found_or_finished(&err) {
                    "terminal_unavailable"
                } else {
                    "core_unavailable"
                });
            }
        };
        if term.state != TerminalState::Live {
            return err_resp("terminal_unavailable");
        }
        let cwd = term
            .foreground
            .as_ref()
            .map(|fg| fg.cwd.as_str())
            .filter(|s| !s.is_empty())
            .unwrap_or(term.cwd.as_str());
        if cwd.is_empty() || !Path::new(cwd).is_absolute() {
            return err_resp("unsupported");
        }

        let timeout_secs = if req.timeout_seconds == 0 {
            DEFAULT_EXEC_TIMEOUT_SECS
        } else {
            req.timeout_seconds
        };
        let rpc_timeout = Duration::from_secs(u64::from(timeout_secs).saturating_add(5));
        let exec_res = match session
            .machine_exec(
                &req.argv,
                Some(cwd),
                None,
                Some(timeout_secs),
                Some(rpc_timeout),
            )
            .await
        {
            Ok(res) => res,
            Err(herdr_client::error::CoreError::Rpc(rpc)) => {
                let code = match rpc.kind {
                    herdr_client::types::CoreErrorKind::NotFound
                    | herdr_client::types::CoreErrorKind::Finished => "terminal_unavailable",
                    herdr_client::types::CoreErrorKind::SpawnFailed => "exec_failed",
                    _ if rpc.rpc_code == Some(-32601) => "unsupported",
                    _ => "core_unavailable",
                };
                return err_resp(code);
            }
            Err(herdr_client::error::CoreError::Session(s)) if s.outcome_unknown => {
                return err_resp("outcome_unknown");
            }
            Err(_) => return err_resp("core_unavailable"),
        };

        let raw_stdout = BASE64_STD.decode(&exec_res.stdout).unwrap_or_default();
        let raw_stderr = BASE64_STD.decode(&exec_res.stderr).unwrap_or_default();
        let kept_stdout_len = raw_stdout.len().min(TERMINAL_EXEC_OUTPUT_BYTES);
        let kept_stderr_len = raw_stderr
            .len()
            .min(TERMINAL_EXEC_OUTPUT_BYTES.saturating_sub(kept_stdout_len));
        let truncated = exec_res.truncated
            || kept_stdout_len < raw_stdout.len()
            || kept_stderr_len < raw_stderr.len();

        ExecProgramResponse {
            stdout: raw_stdout
                .get(..kept_stdout_len)
                .unwrap_or_default()
                .to_vec(),
            stderr: raw_stderr
                .get(..kept_stderr_len)
                .unwrap_or_default()
                .to_vec(),
            has_exit_code: exec_res.code.is_some(),
            exit_code: exec_res.code.unwrap_or(0),
            timed_out: exec_res.timed_out,
            truncated,
            error_code: String::new(),
        }
    }

    /// Evicts and closes all retained resumable terminal streams belonging to `resume_scope`
    /// (fencing pre-revocation cursors immediately when a device is revoked).
    pub async fn evict_resume_scope(&self, resume_scope: &str) {
        let evicted: Vec<Arc<SharedTerminalStream>> = {
            let mut map = self.inner.streams.lock().await;
            let keys: Vec<sigo_types::id::StreamId> = map
                .iter()
                .filter(|(_, s)| s.resume_scope == resume_scope)
                .map(|(k, _)| k.clone())
                .collect();
            keys.into_iter().filter_map(|k| map.remove(&k)).collect()
        };
        for stream in evicted {
            self.emit_stream_closed(&stream.stream_id);
            stream.close_and_drop_reader().await;
        }
    }
}
