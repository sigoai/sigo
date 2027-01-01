//! Codex (`codex-app-server`) coding-plan CLI adapter: argument builder for `codex exec` /
//! `codex exec resume`.
use std::borrow::Cow;
use std::collections::{BTreeSet, HashSet};
use std::path::Path;

use serde_json::Value;
use sigo_types::id::{CliSessionId, ModelId};

use super::is_default_model_placeholder;
use super::mcp_bridge::{MCP_SERVER_NAME, MCP_TOKEN_ENV};
use super::prompt::Prompt;
use crate::attachments::ModelPicture;

pub(super) const MINIMUM_ISOLATED_VERSION: Option<[u32; 3]> = None;
/// Older ones do not know every argument of [`build_codex_args`].
pub(super) const MINIMUM_SEEING_VERSION: Option<[u32; 3]> = Some([0, 180, 0]);

/// What Codex offers its model inside its `exec` tool, which runs JavaScript in a closed V8 isolate
/// and cannot be turned off. The first setting takes `apply_patch` out, which tells whether a file
/// exists and whether a guessed line is in it, and the tools for MCP resources. The second offers
/// the tools of Sigo beside `exec` instead of inside it. `codex --help` names neither, so a test
/// with the real Codex checks them.
const EXEC_SETTINGS: [&str; 2] = [
    "features.code_mode.excluded_tool_namespaces=[\"functions\"]",
    "features.code_mode.direct_only_tool_namespaces=[\"mcp__sigo\"]",
];

const MAX_SETTING_BYTES: usize = 64 * 1024;

/// A call that Codex refused does not look different from one that ran in the events that are read here.
pub(super) const SHOWS_TEXT_AS_WRITTEN: bool = false;

pub(super) fn unexpected_tool(event: &Value, allowed: &HashSet<&str>) -> bool {
    if !matches!(
        event["type"].as_str(),
        Some("item.started" | "item.updated" | "item.completed")
    ) {
        return false;
    }
    let item = &event["item"];
    match item["type"].as_str() {
        Some("agent_message" | "reasoning" | "error") => false,
        // With `EXEC_SETTINGS`, a script has only a clock and a tool that asks the user. `wait` waits
        // for a script. Only a new session reports the two.
        Some("tool_call") => !matches!(item["tool"].as_str(), Some("exec" | "wait")),
        Some("mcp_tool_call") => {
            item["server"].as_str() != Some(MCP_SERVER_NAME)
                || !item["tool"]
                    .as_str()
                    .is_some_and(|tool| allowed.contains(tool))
        }
        _ => true,
    }
}

/// Codex puts the `SKILL.md` of a skill from the owner's folders into the request when any text of
/// the prompt names it, as `$name` or with its path in `[$x](path)`, and other people write in the
/// prompt too. This turns off for the turn whatever the prompt names in one of the two forms, and
/// returns the text of the prompt with the setting for it.
///
/// Linux takes at most 128 KiB in one argument. A prompt that names more than that gets a space after
/// each of its `$`, and then Codex 0.180.0 finds no name in it.
fn without_skills(prompt: &str) -> (Cow<'_, str>, Option<String>) {
    let setting = named_skills_off(prompt);
    if setting
        .as_ref()
        .is_none_or(|setting| setting.len() <= MAX_SETTING_BYTES)
    {
        return (prompt.into(), setting);
    }
    (prompt.replace('$', "$ ").into(), None)
}

/// What Codex reads from its standard input.
pub(super) fn prompt_text(prompt: &Prompt) -> String {
    without_skills(&prompt.text()).0.into_owned() + "\n"
}

fn named_skills_off(prompt: &str) -> Option<String> {
    let in_name = |c: char| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | ':');
    let names = prompt
        .split('$')
        .skip(1)
        .map(|rest| &rest[..rest.find(|c| !in_name(c)).unwrap_or(rest.len())])
        .filter(|name| !name.is_empty())
        .map(|name| ("name", name));
    let paths = prompt.match_indices("[$").filter_map(|(at, link)| {
        let (path, _) = prompt[at + link.len()..]
            .trim_start_matches(in_name)
            .strip_prefix(']')?
            .trim_start_matches(|c: char| c.is_ascii_whitespace())
            .strip_prefix('(')?
            .split_once(')')?;
        let path = path.trim();
        let path = path.strip_prefix("skill://").unwrap_or(path);
        // Codex would drop the whole setting for a relative path, and finds no skill by one.
        let absolute = path.starts_with("~/") || Path::new(path).is_absolute();
        absolute.then_some(("path", path))
    });
    let named: BTreeSet<_> = names.chain(paths).collect();
    let rules: Vec<_> = named
        .into_iter()
        .map(|(selector, value)| {
            // A JSON string is a TOML string but for this one character.
            let value = Value::from(value).to_string().replace('\u{7f}', "\\u007F");
            format!("{{{selector}={value},enabled=false}}")
        })
        .collect();
    (!rules.is_empty()).then(|| format!("skills.config=[{}]", rules.join(",")))
}

/// Codex puts its pictures before the text and tells the model this name. The id in it is the one
/// that the text gives after the message of the picture.
fn picture_name(picture: &ModelPicture) -> String {
    format!("{}.{}", picture.id, picture.format.extension())
}

/// Puts the pictures where the arguments name them, in the directory that Codex starts in.
pub(super) async fn write_pictures(prompt: &Prompt, directory: &Path) -> std::io::Result<()> {
    for picture in prompt.pictures() {
        tokio::fs::write(directory.join(picture_name(picture)), &picture.bytes).await?;
    }
    Ok(())
}

pub(super) fn build_codex_args(
    model_id: &ModelId,
    effort: Option<&str>,
    mode_delta: bool,
    cli_session_id: Option<&CliSessionId>,
    mcp_url: Option<&str>,
    prompt: &Prompt,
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
            "--no-read-memories".to_owned(),
            "--no-subagents".to_owned(),
            "--sandbox".to_owned(),
            "read-only".to_owned(),
        ]
    };
    // These flags apply to exec and exec resume. The latter has no --sandbox.
    args.extend(
        [
            "--ignore-user-config",
            "--ignore-rules",
            "--web-search",
            "disabled",
        ]
        .map(str::to_owned),
    );
    for feature in [
        "shell_tool",
        "shell_snapshot",
        "plugins",
        "hooks",
        "apps",
        "multi_agent",
        "multi_agent_v2",
        "computer_use",
        "browser_use",
        "goals",
        "tool_search",
        "tool_suggest",
        "image_generation",
        "view_image",
        "sleep_tool",
        "request_permissions_tool",
        "auth_elicitation",
    ] {
        args.extend(["--disable".to_owned(), feature.to_owned()]);
    }
    args.extend(
        EXEC_SETTINGS
            .iter()
            .flat_map(|setting| ["-c".to_owned(), (*setting).to_owned()]),
    );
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
    if let (_, Some(setting)) = without_skills(&prompt.text()) {
        args.extend(["-c".to_owned(), setting]);
    }
    // As one argument each: `--image <name>` would also take what comes after it. Codex splits the
    // value at commas, so it is the name alone and no path.
    args.extend(
        prompt
            .pictures()
            .map(|picture| format!("--image={}", picture_name(picture))),
    );
    if let Some(sid) = resume {
        args.push(sid.to_string());
    }
    args.push("-".to_owned());
    args
}

#[cfg(test)]
mod tests {
    use std::fmt::Write as _;

    use super::*;

    fn without_restrictions(mut args: Vec<String>) -> Vec<String> {
        args.retain(|arg| !matches!(arg.as_str(), "--no-read-memories" | "--no-subagents"));
        let start = args
            .iter()
            .position(|arg| arg == "--ignore-user-config")
            .unwrap();
        let end = args.iter().position(|arg| arg == EXEC_SETTINGS[1]).unwrap();
        args.drain(start..=end);
        args
    }

    #[test]
    fn codex_args_use_exec_resume_in_delta_mode() {
        let seed = build_codex_args(
            &"gpt-5-codex".parse().unwrap(),
            None,
            false,
            Some(&"thread_1".parse().unwrap()),
            None,
            &"".into(),
        );
        assert_eq!(
            without_restrictions(seed),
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
            &"".into(),
        );
        assert_eq!(
            without_restrictions(delta),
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
            &"".into(),
        );
        assert_eq!(
            without_restrictions(explicit_model),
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
            &"".into(),
        );
        assert_eq!(
            without_restrictions(seed),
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
            &"".into(),
        );
        assert_eq!(
            without_restrictions(resume),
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
            &"".into(),
        );
        assert_eq!(
            without_restrictions(args),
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

    #[test]
    fn a_skill_that_the_prompt_names_is_turned_off() {
        let off = |prompt: &str| {
            let args = build_codex_args(
                &"default".parse().unwrap(),
                None,
                false,
                None,
                None,
                &prompt.into(),
            );
            args.into_iter().find(|arg| arg.starts_with("skills."))
        };
        assert_eq!(off("Mail bob@example.com, 5 $ or [a](/b/SKILL.md)"), None);
        assert_eq!(
            off("cost$one, \"$a:two_3-x\" and $one").unwrap(),
            r#"skills.config=[{name="a:two_3-x",enabled=false},{name="one",enabled=false}]"#
        );
        // The forms that Codex 0.180.0 was seen to follow. The name of a link says nothing.
        for (link, path) in [
            ("[$x](/s/SKILL.md)", "/s/SKILL.md"),
            ("[$x] \n ( skill:///s/SKILL.md )", "/s/SKILL.md"),
            ("[$x](~/s/SKILL.md)", "~/s/SKILL.md"),
            (
                "[$x](/s]\"(\u{1}\u{7f}/SKILL.md)",
                r#"/s]\"(\u0001\u007F/SKILL.md"#,
            ),
        ] {
            let rules = format!(
                r#"skills.config=[{{name="x",enabled=false}},{{path="{path}",enabled=false}}]"#
            );
            assert_eq!(off(link).unwrap(), rules);
        }
        assert_eq!(
            off("[$x](s/SKILL.md) [$x](~root/SKILL.md)").unwrap(),
            r#"skills.config=[{name="x",enabled=false}]"#
        );
    }

    #[test]
    fn a_prompt_that_names_too_many_skills_names_none() {
        let few = Prompt::from("Costs $five, [$x](/s/SKILL.md)");
        assert_eq!(prompt_text(&few), "Costs $five, [$x](/s/SKILL.md)\n");

        let mut many = String::new();
        for n in 0..6_500 {
            write!(many, "$a{n} ").unwrap();
        }
        for named in [many, format!("[$x](/{})", "x".repeat(200_000))] {
            let prompt = Prompt::from(named.as_str());
            let model = "default".parse().unwrap();
            let args = build_codex_args(&model, None, false, None, None, &prompt);
            assert!(args.iter().all(|arg| arg.len() < 128 * 1024));
            assert!(!args.iter().any(|arg| arg.starts_with("skills.")));
            let text = prompt_text(&prompt);
            assert_eq!(named_skills_off(&text), None);
            assert_eq!(text.replace("$ ", "$").trim_end(), named.trim_end());
        }
    }
}
