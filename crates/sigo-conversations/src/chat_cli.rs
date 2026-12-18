//! `sigo chat <agent>` CLI personality — starts the ACP Chat bridge inside the current terminal
//! (ADR-0012, SIGO-860). Process personality lives here so the thin `sigo` binary can dispatch
//! `sigo chat` directly to `sigo-conversations` (ADR-0082).

use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::Serialize;

use crate::{
    BridgeOutputFn, ChatBridgeOptions, bridge_agent_at, is_valid_conversation_id,
    lookup_bridge_agent, run_chat_bridge,
};

const SCHEMA_VERSION: u32 = 1;
const CHAT_HELP_NEXT: &str = "sigo chat --help";

/// Output boundary supplied by the `sigo` binary's CLI presentation layer.
pub trait ChatCliOutput {
    fn is_json(&self) -> bool;
    fn stderr_is_tty(&self) -> bool;
    fn no_color(&self) -> bool;
    fn write_stdout(&mut self, bytes: &[u8]);
    fn write_stderr(&mut self, bytes: &[u8]);
}

/// Parsed `sigo chat` arguments plus the resolved CLI state directory.
#[derive(Debug, Clone)]
pub struct ChatCommand<'a> {
    pub agent: &'a str,
    pub executable: &'a str,
    pub bridges: Option<&'a str>,
    pub conversation: Option<&'a str>,
    pub state_dir: &'a Path,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ChatOutputRecord<'a> {
    schema_version: u32,
    #[serde(rename = "type")]
    record_type: &'static str,
    text: &'a str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ChatExitRecord {
    #[serde(rename = "type")]
    record_type: &'static str,
    status: i32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ErrorEnvelope<'a> {
    schema_version: u32,
    #[serde(rename = "type")]
    record_type: &'static str,
    error: CliErrorBody<'a>,
}

#[derive(Serialize)]
struct CliErrorBody<'a> {
    code: &'static str,
    message: &'a str,
    next: &'a str,
}

fn emit_record<T: Serialize>(output: &mut dyn ChatCliOutput, body: &T) {
    if let Ok(line) = serde_json::to_string(body) {
        output.write_stdout(line.as_bytes());
        output.write_stdout(b"\n");
    }
}

fn failure(
    output: &mut dyn ChatCliOutput,
    code: &'static str,
    exit_code: i32,
    message: &str,
    next: &str,
) -> i32 {
    if output.is_json() {
        let record = ErrorEnvelope {
            schema_version: SCHEMA_VERSION,
            record_type: "error",
            error: CliErrorBody {
                code,
                message,
                next,
            },
        };
        emit_record(output, &record);
    } else if output.stderr_is_tty() && !output.no_color() {
        let line = format!("\x1b[31m{message}\x1b[0m\nNext: {next}\n");
        output.write_stderr(line.as_bytes());
    } else {
        let line = format!("{message}\nNext: {next}\n");
        output.write_stderr(line.as_bytes());
    }
    exit_code
}

fn invalid_usage(output: &mut dyn ChatCliOutput) -> i32 {
    failure(
        output,
        "usage",
        2,
        "Invalid agent name, executable path, bridge path, or conversation ID.",
        CHAT_HELP_NEXT,
    )
}

/// Runs `sigo chat <agent>` and returns the process exit code.
pub fn run_chat_command(command: ChatCommand<'_>, output: &mut dyn ChatCliOutput) -> i32 {
    let Some(base_agent) = lookup_bridge_agent(command.agent) else {
        return invalid_usage(output);
    };
    if !Path::new(command.executable).is_absolute() {
        return invalid_usage(output);
    }
    if let Some(folder) = command.bridges
        && !Path::new(folder).is_absolute()
    {
        return invalid_usage(output);
    }
    if let Some(conv) = command.conversation
        && !is_valid_conversation_id(conv)
    {
        return invalid_usage(output);
    }

    let bridge_folder = command
        .bridges
        .map(PathBuf::from)
        .unwrap_or_else(|| command.state_dir.join("chat-bridges"));
    let conversation_file = command.conversation.map(|id| {
        bridge_folder
            .join("conversations")
            .join(format!("{id}.json"))
    });
    let socket_path = bridge_folder.join(format!("{}.sock", std::process::id()));
    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let configured_agent = bridge_agent_at(base_agent, command.executable);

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
            return failure(
                output,
                "failed",
                1,
                &format!("Could not start async runtime: {err}"),
                CHAT_HELP_NEXT,
            );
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
        emit_record(
            output,
            &ChatExitRecord {
                record_type: "chat_exit",
                status,
            },
        );
    }
    if status == 0 { 0 } else { status }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TestOutput {
        json: bool,
        tty: bool,
        no_color: bool,
        stdout: Vec<u8>,
        stderr: Vec<u8>,
    }

    impl TestOutput {
        fn new(json: bool) -> Self {
            Self {
                json,
                tty: false,
                no_color: true,
                stdout: Vec::new(),
                stderr: Vec::new(),
            }
        }
    }

    impl ChatCliOutput for TestOutput {
        fn is_json(&self) -> bool {
            self.json
        }
        fn stderr_is_tty(&self) -> bool {
            self.tty
        }
        fn no_color(&self) -> bool {
            self.no_color
        }
        fn write_stdout(&mut self, bytes: &[u8]) {
            self.stdout.extend_from_slice(bytes);
        }
        fn write_stderr(&mut self, bytes: &[u8]) {
            self.stderr.extend_from_slice(bytes);
        }
    }

    fn run(args: (&str, &str, Option<&str>, Option<&str>), output: &mut TestOutput) -> i32 {
        let state = std::env::temp_dir();
        run_chat_command(
            ChatCommand {
                agent: args.0,
                executable: args.1,
                bridges: args.2,
                conversation: args.3,
                state_dir: &state,
            },
            output,
        )
    }

    #[test]
    fn rejects_invalid_chat_arguments_with_usage_exit_code() {
        let mut out = TestOutput::new(true);
        assert_eq!(
            run(("unknown-agent", "/usr/bin/true", None, None), &mut out),
            2
        );
        let value: serde_json::Value = serde_json::from_slice(&out.stdout).unwrap();
        assert_eq!(value["schemaVersion"], 1);
        assert_eq!(value["type"], "error");
        assert_eq!(value["error"]["code"], "usage");

        let mut out = TestOutput::new(true);
        assert_eq!(run(("agy", "relative/path", None, None), &mut out), 2);

        let mut out = TestOutput::new(true);
        assert_eq!(
            run(("agy", "/usr/bin/true", None, Some("../bad")), &mut out),
            2
        );
    }
}
