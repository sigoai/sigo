//! Codex (`codex-app-server`) coding-plan CLI adapter: argument builder for `codex exec` /
//! `codex exec resume` matching `packages/pi-brain-adapter/src/cli-subprocess-format.ts`.

use super::is_default_model_placeholder;

pub(crate) fn build_codex_args(
    model_id: &str,
    effort: Option<&str>,
    mode_delta: bool,
    cli_session_id: Option<&str>,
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
        args.push(model_id.to_owned());
    }
    if let Some(level) = effort.filter(|s| !s.is_empty()) {
        args.push("-c".to_owned());
        args.push(format!("model_reasoning_effort=\"{level}\""));
    }
    if let Some(sid) = resume {
        args.push(sid.to_owned());
    }
    args.push("-".to_owned());
    args
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codex_args_use_exec_resume_in_delta_mode() {
        let seed = build_codex_args("gpt-5-codex", None, false, Some("thread_1"));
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

        let delta = build_codex_args("gpt-5-codex", None, true, Some("thread_1"));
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

        let explicit_model = build_codex_args("o4-mini", None, true, Some("thread_2"));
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
        let seed = build_codex_args("gpt-6-sol", Some("low"), false, None);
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

        let resume = build_codex_args("default", Some("high"), true, Some("thr_1"));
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
}
