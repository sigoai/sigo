//! Codex (`codex-app-server`) coding-plan CLI adapter: argument builder for `codex exec` /
//! `codex exec resume`.
use sigo_types::id::{CliSessionId, ModelId};

use super::is_default_model_placeholder;
use super::mcp_bridge::{MCP_SERVER_NAME, MCP_TOKEN_ENV};

pub(crate) fn build_codex_args(
    model_id: &ModelId,
    effort: Option<&str>,
    mode_delta: bool,
    cli_session_id: Option<&CliSessionId>,
    mcp_url: Option<&str>,
) -> Vec<String> {
    let include_model = !is_default_model_placeholder("codex-app-server", model_id);
    let resume = mode_delta.then_some(cli_session_id).flatten();
    let mut args = if resume.is_some() {
        vec![
            "exec".to_owned(),
            "resume".to_owned(),
            "--json".to_owned(),
            "--skip-git-repo-check".to_owned(),
        ]
    } else {
        vec![
            "exec".to_owned(),
            "--json".to_owned(),
            "--skip-git-repo-check".to_owned(),
            "--sandbox".to_owned(),
            "read-only".to_owned(),
        ]
    };
    if include_model {
        args.push("--model".to_owned());
        args.push(model_id.to_string());
    }
    if let Some(level) = effort.filter(|s| !s.is_empty()) {
        args.push("-c".to_owned());
        args.push(format!("model_reasoning_effort=\"{level}\""));
    }
    if let Some(url) = mcp_url {
        // Nobody can approve a call here, so the tools of the bridge are approved. It serves only
        // those of this turn. Without the bridge the turn must fail, not go on without tools.
        for setting in [
            format!("url=\"{url}\""),
            format!("bearer_token_env_var=\"{MCP_TOKEN_ENV}\""),
            "default_tools_approval_mode=\"approve\"".to_owned(),
            "required=true".to_owned(),
        ] {
            args.push("-c".to_owned());
            args.push(format!("mcp_servers.{MCP_SERVER_NAME}.{setting}"));
        }
    }
    if let Some(sid) = resume {
        args.push(sid.to_string());
    }
    args.push("-".to_owned());
    args
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codex_args_use_exec_resume_in_delta_mode() {
        let seed = build_codex_args(
            &"gpt-5-codex".parse().unwrap(),
            None,
            false,
            Some(&"thread_1".parse().unwrap()),
            None,
        );
        assert_eq!(
            seed,
            vec![
                "exec",
                "--json",
                "--skip-git-repo-check",
                "--sandbox",
                "read-only",
                "-"
            ]
        );

        let delta = build_codex_args(
            &"gpt-5-codex".parse().unwrap(),
            None,
            true,
            Some(&"thread_1".parse().unwrap()),
            None,
        );
        assert_eq!(
            delta,
            vec![
                "exec",
                "resume",
                "--json",
                "--skip-git-repo-check",
                "thread_1",
                "-"
            ]
        );

        let explicit_model = build_codex_args(
            &"o4-mini".parse().unwrap(),
            None,
            true,
            Some(&"thread_2".parse().unwrap()),
            None,
        );
        assert_eq!(
            explicit_model,
            vec![
                "exec",
                "resume",
                "--json",
                "--skip-git-repo-check",
                "--model",
                "o4-mini",
                "thread_2",
                "-"
            ]
        );
    }

    #[test]
    fn codex_args_pass_reasoning_effort_before_session_and_stdin() {
        let seed = build_codex_args(
            &"gpt-6-sol".parse().unwrap(),
            Some("low"),
            false,
            None,
            None,
        );
        assert_eq!(
            seed,
            vec![
                "exec",
                "--json",
                "--skip-git-repo-check",
                "--sandbox",
                "read-only",
                "--model",
                "gpt-6-sol",
                "-c",
                "model_reasoning_effort=\"low\"",
                "-"
            ]
        );

        let resume = build_codex_args(
            &"default".parse().unwrap(),
            Some("high"),
            true,
            Some(&"thr_1".parse().unwrap()),
            None,
        );
        assert_eq!(
            resume,
            vec![
                "exec",
                "resume",
                "--json",
                "--skip-git-repo-check",
                "-c",
                "model_reasoning_effort=\"high\"",
                "thr_1",
                "-"
            ]
        );
    }

    #[test]
    fn codex_args_name_and_approve_only_the_bridge() {
        let args = build_codex_args(
            &"default".parse().unwrap(),
            None,
            true,
            Some(&"thr_1".parse().unwrap()),
            Some("http://127.0.0.1:5/mcp"),
        );
        assert_eq!(
            args,
            vec![
                "exec",
                "resume",
                "--json",
                "--skip-git-repo-check",
                "-c",
                "mcp_servers.sigo.url=\"http://127.0.0.1:5/mcp\"",
                "-c",
                "mcp_servers.sigo.bearer_token_env_var=\"SIGO_MCP_TOKEN\"",
                "-c",
                "mcp_servers.sigo.default_tools_approval_mode=\"approve\"",
                "-c",
                "mcp_servers.sigo.required=true",
                "thr_1",
                "-"
            ]
        );
    }
}
