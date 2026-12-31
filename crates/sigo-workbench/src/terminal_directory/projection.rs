use super::{
    BUILT_IN_INTERPRETERS, BUILT_IN_PROGRAMS, BUILT_IN_SHELLS, BuiltInProgramSpec,
    CHAT_BRIDGE_LABEL, CODEX_CHAT_LABEL, CoreTerminal, HashMap, MAX_PREVIEW_CHARS, MachineView,
    PROGRAM_TEXT_MAX, PreviewDelta, ProjectedMachineTarget, ProjectedTerminal,
    ProjectedTerminalProgram, ProjectedTerminalScratch, SCRATCH_LABEL, TerminalState,
};

// --- Terminal projection helpers (program resolution, title spinner stripping, preview trim) ---

pub(super) fn project_machine(m: &MachineView, id: super::CoreId) -> ProjectedMachineTarget {
    ProjectedMachineTarget {
        id,
        name: m.name.clone(),
        state: m.state.as_str().to_owned(),
        raw_state: None,
        since_ms: m.since_ms.map(|v| i64::try_from(v).unwrap_or(i64::MAX)),
        why: m.why.clone(),
        host: (!m.host.is_empty()).then(|| m.host.clone()),
        version: (!m.version.is_empty()).then(|| m.version.clone()),
        generation: None,
        last_synced_at_ms: None,
        expected_id: None,
        actual_id: None,
    }
}

pub(crate) fn project_terminal(term: &CoreTerminal) -> Option<ProjectedTerminal> {
    let is_finished = term.state != TerminalState::Live;
    let state = if is_finished {
        super::TerminalLifecycle::Finished
    } else {
        super::TerminalLifecycle::Live
    };
    let name = term
        .name
        .as_deref()
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let fg_cwd = term
        .foreground
        .as_ref()
        .map(|fg| fg.cwd.as_str())
        .filter(|s| !s.is_empty());
    let cwd = fg_cwd
        .or_else(|| (!term.cwd.is_empty()).then_some(term.cwd.as_str()))
        .map(str::to_owned);

    let running_argv: &[String] = term
        .foreground
        .as_ref()
        .map(|fg| fg.argv.as_slice())
        .filter(|a| !a.is_empty())
        .unwrap_or(&term.argv);
    let app = term
        .status
        .as_ref()
        .and_then(|s| s.app.as_deref())
        .filter(|s| !s.is_empty());
    let program = resolve_program(app, running_argv);

    let scratch = term
        .labels
        .get(SCRATCH_LABEL)
        .filter(|root| !root.is_empty() && root.len() <= 4096)
        .map(|root| {
            let foreground_busy = if is_finished {
                Some(false)
            } else {
                term.foreground.as_ref().map(|fg| {
                    if let (Some(root_pid), Ok(fg_pid)) = (term.pid, u32::try_from(fg.pid)) {
                        fg_pid != root_pid
                    } else if !fg.argv.is_empty() && !term.argv.is_empty() {
                        fg.argv != term.argv
                    } else {
                        program.key != "shell"
                    }
                })
            };
            ProjectedTerminalScratch {
                root: root.clone(),
                foreground_busy,
            }
        });

    let chat_hook = term
        .labels
        .get(CODEX_CHAT_LABEL)
        .is_some_and(|v| !v.is_empty())
        || term
            .labels
            .get(CHAT_BRIDGE_LABEL)
            .is_some_and(|v| !v.is_empty());

    let status_title = term
        .status
        .as_ref()
        .and_then(|s| s.title.as_deref())
        .map(herdr_client::tab_label::shown_title)
        .filter(|title| !herdr_client::tab_label::is_unnamed_session(title));
    let title = status_title
        .unwrap_or_else(|| herdr_client::tab_label::session_title(&term.title, &term.labels));

    Some(ProjectedTerminal {
        terminal_id: term.address.parse().ok()?,
        name,
        title,
        state,
        cwd,
        exit_code: if is_finished { term.exit_code } else { None },
        finished_at_ms: if is_finished {
            term.finished_ms
                .map(|v| i64::try_from(v).unwrap_or(i64::MAX))
        } else {
            None
        },
        program: Some(program),
        chat_hook,
        scratch,
        shell_completion: None,
    })
}

/// Strips leading, prefixed, and trailing agent spinner frames and Codex's blinking attention mark
/// while preserving bare spinner-only titles (matches `contexts/environment/src/shown-title.ts`).
pub fn shown_title(title: &str) -> String {
    herdr_client::tab_label::shown_title(title)
}

pub(super) fn executable_name(word: &str) -> String {
    let last = word.rsplit(['/', '\\']).next().unwrap_or(word);
    let stripped = last.trim_start_matches('-');
    if stripped.to_ascii_lowercase().ends_with(".exe") {
        stripped[..stripped.len() - 4].to_owned()
    } else {
        stripped.to_owned()
    }
}

pub(super) fn find_program_spec(name: &str) -> Option<&'static BuiltInProgramSpec> {
    let lower = name.to_ascii_lowercase();
    let by_key = BUILT_IN_PROGRAMS
        .iter()
        .find(|spec| spec.key == name || spec.key.to_ascii_lowercase() == lower);
    let by_match = BUILT_IN_PROGRAMS.iter().find(|spec| {
        spec.aliases
            .iter()
            .any(|alias| *alias == name || alias.to_ascii_lowercase() == lower)
    });
    if let (Some(k), Some(m)) = (by_key, by_match)
        && k.key == "agent"
    {
        return Some(m);
    }
    by_key.or(by_match)
}

pub(super) fn named_spec(key: &str) -> Option<&'static BuiltInProgramSpec> {
    BUILT_IN_PROGRAMS.iter().find(|spec| spec.key == key)
}

pub(super) fn truncate_chars(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

pub(super) fn program_shown(
    key: &str,
    spec: Option<&BuiltInProgramSpec>,
    agent: bool,
    override_name: Option<&str>,
) -> ProjectedTerminalProgram {
    let shown = override_name
        .or_else(|| spec.and_then(|s| s.name))
        .unwrap_or(key);
    ProjectedTerminalProgram {
        key: truncate_chars(key, PROGRAM_TEXT_MAX),
        name: truncate_chars(shown, PROGRAM_TEXT_MAX),
        agent,
    }
}

pub(super) const SCRIPT_SUFFIXES: &[&str] = &[".js", ".mjs", ".cjs", ".ts", ".py", ".rb"];

/// Identifies a terminal's UI program from agent-reported `app` or running `argv`
/// (matches `contexts/terminals/src/programs.ts`).
pub fn resolve_program(app: Option<&str>, argv: &[String]) -> ProjectedTerminalProgram {
    if let Some(app_name) = app.filter(|s| !s.is_empty()) {
        return match find_program_spec(app_name) {
            Some(spec) => program_shown(spec.key, Some(spec), true, None),
            None => program_shown("agent", named_spec("agent"), true, Some(app_name)),
        };
    }

    if let [first, flag, script, _, command @ ..] = argv
        && !command.is_empty()
    {
        let first = executable_name(first);
        if BUILT_IN_SHELLS.contains(&first.as_str())
            && flag.starts_with('-')
            && flag.ends_with('c')
            && (script.contains("\"$@\"")
                || script == "command $argv[2..]; exec $argv[1] -i"
                || script == "command $argv[2..]; exec $argv[1] -li")
        {
            return resolve_program(None, command);
        }
    }

    let Some((first, args)) = argv.split_first() else {
        return program_shown("shell", named_spec("shell"), false, None);
    };

    let program = executable_name(first);
    if BUILT_IN_INTERPRETERS.contains(&program.as_str()) {
        for arg in args {
            if arg.starts_with('-') {
                continue;
            }
            let name = executable_name(arg);
            let stem = SCRIPT_SUFFIXES
                .iter()
                .find_map(|suffix| name.strip_suffix(suffix))
                .unwrap_or(&name);
            if let Some(spec) = find_program_spec(stem)
                && !BUILT_IN_INTERPRETERS.contains(&spec.key)
            {
                return program_shown(spec.key, Some(spec), false, None);
            }
        }
    }

    if let Some(spec) = find_program_spec(&program) {
        return program_shown(spec.key, Some(spec), false, None);
    }
    if BUILT_IN_SHELLS.contains(&program.as_str()) {
        return program_shown("shell", named_spec("shell"), false, Some(&program));
    }
    program_shown("program", named_spec("program"), false, Some(&program))
}

/// Trims leading/trailing empty lines and caps line count and UTF-8 character budget for previews
/// (matches `contexts/terminals/src/infrastructure/core-directory.ts:trimPreviewScreen`).
pub fn trim_preview_screen(text: &str, max_lines: usize) -> String {
    let mut lines: Vec<&str> = text.split('\n').map(str::trim_end).collect();
    while lines.last().is_some_and(|l| l.is_empty()) {
        lines.pop();
    }
    let start_non_empty = lines
        .iter()
        .position(|l| !l.is_empty())
        .unwrap_or(lines.len());
    let trimmed = lines.get(start_non_empty..).unwrap_or_default();
    let slice_start = trimmed.len().saturating_sub(max_lines);
    let joined = trimmed.get(slice_start..).unwrap_or_default().join("\n");
    let char_count = joined.chars().count();
    if char_count <= MAX_PREVIEW_CHARS {
        joined
    } else {
        joined
            .chars()
            .skip(char_count - MAX_PREVIEW_CHARS)
            .collect()
    }
}

pub(super) fn diff_preview_maps(
    before: &HashMap<String, String>,
    after: &HashMap<String, String>,
) -> Option<PreviewDelta> {
    let mut upserts = HashMap::new();
    let mut removes = Vec::new();
    for (k, v) in after {
        if before.get(k) != Some(v) {
            upserts.insert(k.clone(), v.clone());
        }
    }
    for k in before.keys() {
        if !after.contains_key(k) {
            removes.push(k.clone());
        }
    }
    if upserts.is_empty() && removes.is_empty() {
        None
    } else {
        removes.sort();
        Some(PreviewDelta { upserts, removes })
    }
}
