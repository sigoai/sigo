//! Antigravity (`antigravity-acp`) coding-plan CLI adapter: argument builder for
//! `agy --output-format stream-json [--conversation <id>] --print=<prompt>`.

use super::is_default_model_placeholder;

pub fn build_antigravity_args(
    model_id: &str,
    mode_delta: bool,
    cli_session_id: Option<&str>,
    prompt: &str,
) -> Vec<String> {
    let include_model = !is_default_model_placeholder("antigravity-acp", model_id);
    let mut args = vec!["--output-format".to_owned(), "stream-json".to_owned()];
    if mode_delta && let Some(sid) = cli_session_id {
        args.push("--conversation".to_owned());
        args.push(sid.to_owned());
    }
    if include_model {
        args.push("--model".to_owned());
        args.push(model_id.to_owned());
    }
    args.push(format!("--print={prompt}"));
    args
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn antigravity_args_include_conversation_flag_in_delta_mode() {
        let seed = build_antigravity_args("antigravity-pro", false, Some("conv_9"), "hello");
        assert_eq!(
            seed,
            vec!["--output-format", "stream-json", "--print=hello"]
        );

        let delta = build_antigravity_args("antigravity-pro", true, Some("conv_9"), "next");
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
}
