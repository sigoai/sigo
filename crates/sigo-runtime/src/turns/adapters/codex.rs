//! Codex (`codex-app-server`) coding-plan CLI adapter: argument builder for `codex exec` /
//! `codex exec resume` matching `packages/pi-brain-adapter/src/cli-subprocess-format.ts`.

use super::is_default_model_placeholder;

pub fn build_codex_args(
    model_id: &str,
    mode_delta: bool,
    cli_session_id: Option<&str>,
) -> Vec<String> {
    let include_model = !is_default_model_placeholder("codex-app-server", model_id);
    if mode_delta && let Some(sid) = cli_session_id {
        let mut args = vec![
            "exec".to_owned(),
            "resume".to_owned(),
            "--json".to_owned(),
            "--skip-git-repo-check".to_owned(),
        ];
        if include_model {
            args.push("--model".to_owned());
            args.push(model_id.to_owned());
        }
        args.push(sid.to_owned());
        args.push("-".to_owned());
        return args;
    }

    let mut args = vec![
        "exec".to_owned(),
        "--json".to_owned(),
        "--skip-git-repo-check".to_owned(),
        "--sandbox".to_owned(),
        "read-only".to_owned(),
    ];
    if include_model {
        args.push("--model".to_owned());
        args.push(model_id.to_owned());
    }
    args.push("-".to_owned());
    args
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codex_args_use_exec_resume_in_delta_mode() {
        let seed = build_codex_args("gpt-5-codex", false, Some("thread_1"));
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

        let delta = build_codex_args("gpt-5-codex", true, Some("thread_1"));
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

        let explicit_model = build_codex_args("o4-mini", true, Some("thread_2"));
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
}
