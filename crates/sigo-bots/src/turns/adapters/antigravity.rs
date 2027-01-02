//! Antigravity (`antigravity-acp`) coding-plan CLI adapter: argument builder for
//! `agy --output-format stream-json [--conversation <id>] --print=<prompt>`.
use sigo_types::id::{CliSessionId, ModelId};

use super::is_default_model_placeholder;

pub(super) const MINIMUM_ISOLATED_VERSION: Option<[u32; 3]> = None;
/// It cannot see: no way to give it a picture was found.
pub(super) const MINIMUM_SEEING_VERSION: Option<[u32; 3]> = None;

/// It never says whether a tool ran.
pub(super) const SHOWS_TEXT_AS_WRITTEN: bool = false;

pub(super) fn unexpected_tool(event: &serde_json::Value) -> bool {
    let step = &event["step_update"];
    matches!(event["event"].as_str(), Some("tool_call" | "tool_use"))
        || (event["event"] == "step_update"
            && (step.get("tool_name").is_some()
                || matches!(
                    step["step_type"].as_str(),
                    Some("tool_call" | "tool_use" | "read_file" | "run_command")
                )))
}

pub(crate) fn build_antigravity_args(
    model_id: &ModelId,
    effort: Option<&str>,
    mode_delta: bool,
    cli_session_id: Option<&CliSessionId>,
    prompt: &str,
) -> Vec<String> {
    let include_model = !is_default_model_placeholder("antigravity-acp", model_id);
    let mut args = vec!["--output-format".to_owned(), "stream-json".to_owned()];
    if mode_delta && let Some(sid) = cli_session_id {
        args.push("--conversation".to_owned());
        args.push(sid.to_string());
    }
    if include_model {
        args.push("--model".to_owned());
        args.push(model_id.to_string());
    }
    if let Some(level) = effort.filter(|s| !s.is_empty()) {
        args.push("--effort".to_owned());
        args.push(level.to_owned());
    }
    args.push(format!("--print={prompt}"));
    args
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn antigravity_args_include_conversation_flag_in_delta_mode() {
        let seed = build_antigravity_args(
            &"antigravity-pro".parse().unwrap(),
            None,
            false,
            Some(&"conv_9".parse().unwrap()),
            "hello",
        );
        assert_eq!(
            seed,
            vec!["--output-format", "stream-json", "--print=hello"]
        );

        let delta = build_antigravity_args(
            &"antigravity-pro".parse().unwrap(),
            None,
            true,
            Some(&"conv_9".parse().unwrap()),
            "next",
        );
        assert_eq!(
            delta,
            vec![
                "--output-format",
                "stream-json",
                "--conversation",
                "conv_9",
                "--print=next"
            ]
        );
    }

    #[test]
    fn antigravity_args_pass_effort_before_prompt() {
        let args =
            build_antigravity_args(&"default".parse().unwrap(), Some("none"), false, None, "hi");
        assert_eq!(
            args,
            vec![
                "--output-format",
                "stream-json",
                "--effort",
                "none",
                "--print=hi"
            ]
        );
    }
}
