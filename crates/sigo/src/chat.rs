//! `sigo chat <agent>` CLI command — starts the ACP Chat bridge inside the current terminal
//! (ADR-0012, SIGO-860; mirrors `apps/cli/src/chat.ts`).

use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::Serialize;
use sigo_daemon::chat_bridge::{
    BridgeOutputFn, ChatBridgeOptions, bridge_agent_at, is_valid_conversation_id,
    lookup_bridge_agent, run_chat_bridge,
};

use crate::codes::{ErrorCode, ExitCode};
use crate::local_state::cli_state_dir;
use crate::output::{CliError, OutputWriter, SCHEMA_VERSION};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ChatOutputRecord<'a> {
    schema_version: u32,
    #[serde(rename = "type")]
    record_type: &'static str,
    text: &'a str,
}

#[derive(Serialize)]
struct ChatExitRecord {
    #[serde(rename = "type")]
    record_type: &'static str,
    status: i32,
}

pub fn run_chat(
    agent: String,
    executable: String,
    bridges: Option<String>,
    conversation: Option<String>,
    output: &mut OutputWriter<'_>,
) -> ExitCode {
    let Some(base_agent) = lookup_bridge_agent(&agent) else {
        return invalid_usage(output);
    };
    if !Path::new(&executable).is_absolute() {
        return invalid_usage(output);
    }
    if let Some(ref folder) = bridges
        && !Path::new(folder).is_absolute()
    {
        return invalid_usage(output);
    }
    if let Some(ref conv) = conversation
        && !is_valid_conversation_id(conv)
    {
        return invalid_usage(output);
    }

    let bridge_folder = bridges
        .map(PathBuf::from)
        .unwrap_or_else(|| cli_state_dir().join("chat-bridges"));
    let conversation_file = conversation.map(|id| {
        bridge_folder
            .join("conversations")
            .join(format!("{id}.json"))
    });
    let socket_path = bridge_folder.join(format!("{}.sock", std::process::id()));
    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let configured_agent = bridge_agent_at(base_agent, &executable);

    let json_mode = output.is_json();
    let sink: BridgeOutputFn = if json_mode {
        Arc::new(move |text: &str| {
            let record = ChatOutputRecord {
                schema_version: SCHEMA_VERSION,
                record_type: "chat_output",
                text,
            };
            if let Ok(line) = serde_json::to_string(&record) {
                let mut stdout = std::io::stdout().lock();
                let _ = writeln!(stdout, "{line}");
                let _ = stdout.flush();
            }
        })
    } else {
        Arc::new(move |text: &str| {
            let mut stdout = std::io::stdout().lock();
            let _ = stdout.write_all(text.as_bytes());
            let _ = stdout.flush();
        })
    };

    let rt = match tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    {
        Ok(rt) => rt,
        Err(err) => {
            return output.failure(&CliError::new(
                ErrorCode::Failed,
                format!("Could not start async runtime: {err}"),
                "sigo chat --help",
            ));
        }
    };

    let status = rt.block_on(run_chat_bridge(ChatBridgeOptions {
        agent: configured_agent,
        socket_path,
        cwd,
        conversation_file,
        output: sink,
        stdin_rx: None,
        handle_signals: true,
    }));

    if status == 2 {
        return invalid_usage(output);
    }
    if json_mode {
        output.result(
            &ChatExitRecord {
                record_type: "chat_exit",
                status,
            },
            "",
        );
    }
    if status == 0 {
        ExitCode::Success
    } else {
        ExitCode::Custom(status)
    }
}

fn invalid_usage(output: &mut OutputWriter<'_>) -> ExitCode {
    output.failure(&CliError::new(
        ErrorCode::Usage,
        "Invalid agent name, executable path, bridge path, or conversation ID.",
        "sigo chat --help",
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_invalid_chat_arguments_with_usage_exit_code() {
        let mut out = Vec::new();
        let mut err = Vec::new();
        let mut writer = OutputWriter::new(true, false, true, &mut out, &mut err);
        assert_eq!(
            run_chat(
                "unknown-agent".to_owned(),
                "/usr/bin/true".to_owned(),
                None,
                None,
                &mut writer
            ),
            ExitCode::Usage
        );

        let mut out = Vec::new();
        let mut err = Vec::new();
        let mut writer = OutputWriter::new(true, false, true, &mut out, &mut err);
        assert_eq!(
            run_chat(
                "agy".to_owned(),
                "relative/path".to_owned(),
                None,
                None,
                &mut writer
            ),
            ExitCode::Usage
        );

        let mut out = Vec::new();
        let mut err = Vec::new();
        let mut writer = OutputWriter::new(true, false, true, &mut out, &mut err);
        assert_eq!(
            run_chat(
                "agy".to_owned(),
                "/usr/bin/true".to_owned(),
                None,
                Some("../bad".to_owned()),
                &mut writer
            ),
            ExitCode::Usage
        );
    }
}
