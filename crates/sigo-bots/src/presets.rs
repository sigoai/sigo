//! Bot presets, guardrails, validation constants, and Markdown builders (parity with `@sigo/bots/contract`).

use sigo_protocol::bots::v1::BotGuardrailRule;

/// Major version of the live Bot conversation protocol (`contexts/bots/src/contract/core-schemas.ts`).
pub const BOT_CONVERSATION_PROTOCOL_VERSION: u32 = 2;

/// Maximum character count for `SOUL.md` and `MEMORY.md` documents.
pub(crate) const MAX_BOT_DOCUMENT_CHARS: usize = 256_000;

/// Maximum character count for imported seed documents at Bot creation.
pub(crate) const MAX_BOT_IMPORT_CHARS: usize = 128_000;

/// Maximum character count for a Bot's display name.
pub(crate) const MAX_BOT_NAME_CHARS: usize = 80;

/// Maximum character count for a Bot's responsibility statement.
pub(crate) const MAX_BOT_RESPONSIBILITY_CHARS: usize = 2_000;

/// Default single-run duration ceiling (2 hours per Decision 0052).
pub(crate) const DEFAULT_MAX_RUN_DURATION_MS: i64 = 2 * 60 * 60 * 1000;

/// Default autonomy level for newly created Bots.
pub(crate) const DEFAULT_AUTONOMY_LEVEL: &str = "answer_for_me";

/// How much a Bot decides for its owner. A Guardrail goes to the owner at both levels.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) enum AutonomyLevel {
    AskEverything,
    #[default]
    AnswerForMe,
}

impl AutonomyLevel {
    pub(crate) fn parse(level: &str) -> Option<Self> {
        match level {
            "ask_everything" => Some(Self::AskEverything),
            "answer_for_me" => Some(Self::AnswerForMe),
            _ => None,
        }
    }

    /// Reads a stored level. SIGO-1330 moves the two levels from before ADR-0103, which both let
    /// the Bot answer; until then this is the only place that knows them.
    pub(crate) fn of_stored(level: &str) -> Self {
        Self::parse(level).unwrap_or_default()
    }

    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            Self::AskEverything => "ask_everything",
            Self::AnswerForMe => DEFAULT_AUTONOMY_LEVEL,
        }
    }
}

/// Validates a Bot identifier against `^[a-zA-Z0-9][a-zA-Z0-9_-]{1,63}$`.
pub(crate) fn is_valid_bot_id(bot_id: &str) -> bool {
    let bytes = bot_id.as_bytes();
    if bytes.len() < 2 || bytes.len() > 64 {
        return false;
    }
    let Some((first, rest)) = bytes.split_first() else {
        return false;
    };
    if !first.is_ascii_alphanumeric() {
        return false;
    }
    rest.iter()
        .all(|b| b.is_ascii_alphanumeric() || *b == b'_' || *b == b'-')
}

pub(crate) fn is_valid_preset(preset: &str) -> bool {
    matches!(
        preset,
        "issue-to-pr" | "sentry-hotfix" | "pr-acceptance" | "blank"
    )
}

pub(crate) fn is_valid_runtime_target(runtime: &str) -> bool {
    matches!(runtime, "local" | "cloud")
}

pub(crate) fn is_valid_agent_driver(driver: &str) -> bool {
    matches!(driver, "claude-code" | "codex" | "opencode")
}

pub(crate) fn is_valid_document_kind(kind: &str) -> bool {
    matches!(kind, "soul" | "memory")
}

pub(crate) fn document_file_name(kind: &str) -> Option<&'static str> {
    match kind {
        "soul" => Some("SOUL.md"),
        "memory" => Some("MEMORY.md"),
        _ => None,
    }
}

pub(crate) fn default_preset_responsibility(preset: &str) -> &'static str {
    match preset {
        "sentry-hotfix" => {
            "Monitors Sentry alerts, reproduces crashes on a branch, and opens a verified hotfix PR."
        }
        "pr-acceptance" => {
            "Reviews pull requests against acceptance criteria, runs verification checks, and summarizes delivery evidence."
        }
        "blank" => "",
        _ => {
            "Takes issues assigned to it in Linear and GitHub, fixes them on a branch, and opens a PR with evidence."
        }
    }
}

/// Builds the three default non-delegable guardrails enabled on every new Bot (Decision 0052).
pub(crate) fn create_default_bot_guardrails() -> Vec<BotGuardrailRule> {
    vec![
        BotGuardrailRule {
            id: "merge_main".to_owned(),
            label: "No unapproved merge to main branch".to_owned(),
            description:
                "Merging or pushing directly to the main branch requires explicit approval."
                    .to_owned(),
            enabled: true,
            non_delegable: true,
            has_max_duration_ms: false,
            max_duration_ms: 0,
            pattern: String::new(),
        },
        BotGuardrailRule {
            id: "signin_2fa".to_owned(),
            label: "Pause on sign-in or 2FA prompt".to_owned(),
            description: "Authentication, OAuth, password, and 2FA prompts always pause for you."
                .to_owned(),
            enabled: true,
            non_delegable: true,
            has_max_duration_ms: false,
            max_duration_ms: 0,
            pattern: String::new(),
        },
        BotGuardrailRule {
            id: "max_run_duration".to_owned(),
            label: "Maximum single-session duration".to_owned(),
            description: "Pause and ask before continuing past the single-session duration limit."
                .to_owned(),
            enabled: true,
            non_delegable: true,
            has_max_duration_ms: true,
            max_duration_ms: DEFAULT_MAX_RUN_DURATION_MS,
            pattern: String::new(),
        },
    ]
}

/// Builds initial `SOUL.md` markdown matching `buildInitialSoulMarkdown` in `@sigo/bots/contract`.
pub(crate) fn build_initial_soul_markdown(
    name: &str,
    preset: &str,
    responsibility: &str,
    imported_soul: Option<&str>,
    imported_agents: Option<&str>,
) -> String {
    let mut parts: Vec<String> = Vec::new();
    let custom_soul = imported_soul.map(str::trim).filter(|s| !s.is_empty());
    if let Some(soul) = custom_soul {
        parts.push(soul.to_owned());
    } else {
        let trimmed_role = responsibility.trim();
        let role = if trimmed_role.is_empty() {
            default_preset_responsibility(preset)
        } else {
            trimmed_role
        };
        parts.push(format!("# {name}\n"));
        if !role.is_empty() {
            parts.push(format!("## Responsibility\n\n{role}\n"));
        }
        parts.push(
            [
                "## Default Guardrails",
                "",
                "- Merging to main requires explicit human approval.",
                "- Pause on login, 2FA, or credential prompts.",
                "- Limit each single coding session to at most 2 hours.",
            ]
            .join("\n"),
        );
    }
    if let Some(agents) = imported_agents.map(str::trim).filter(|s| !s.is_empty()) {
        parts.push(format!("\n## Imported AGENTS.md\n\n{agents}"));
    }
    let joined = parts.join("\n\n");
    format!("{}\n", joined.trim_end())
}

/// Builds initial `MEMORY.md` markdown matching `buildInitialMemoryMarkdown` in `@sigo/bots/contract`.
pub(crate) fn build_initial_memory_markdown(imported_memory: Option<&str>) -> String {
    if let Some(custom) = imported_memory.map(str::trim).filter(|s| !s.is_empty()) {
        format!("{custom}\n")
    } else {
        "# Memory\n\nNo saved notes yet.\n".to_owned()
    }
}

/// Counts bulleted memory notes (`- ...` or `* ...`) inside a `MEMORY.md` document.
pub(crate) fn count_memory_notes(markdown: &str) -> u32 {
    let mut count = 0u32;
    for line in markdown.lines() {
        let trimmed = line.trim_start();
        if let Some(rest) = trimmed
            .strip_prefix('-')
            .or_else(|| trimmed.strip_prefix('*'))
        {
            let mut chars = rest.chars();
            if chars.next().is_some_and(char::is_whitespace) && chars.any(|ch| !ch.is_whitespace())
            {
                count = count.saturating_add(1);
            }
        }
    }
    count
}

/// Formats the created separator copy for a newly created Bot.
pub(crate) fn format_bot_created_notice(runtime: &str, computer_name: Option<&str>) -> String {
    let runtime_label = if runtime == "cloud" {
        "the cloud computer"
    } else {
        computer_name
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("this computer")
    };
    format!("Just created \u{00b7} running on {runtime_label}")
}

/// Builds the Bot's opening greeting in its single continuous conversation.
pub(crate) fn build_opening_assistant_message(name: &str) -> String {
    format!(
        "I am {name}. What should I take on? Pick a starter, or just tell me in your own words."
    )
}

/// Extracts a single-line preview excerpt matching `truncatePreview` in `@sigo/bots/contract`.
pub(crate) fn truncate_preview(text: &str, max_length: usize) -> String {
    let normalized = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let count = normalized.chars().count();
    if count <= max_length {
        return normalized;
    }
    let truncated: String = normalized
        .chars()
        .take(max_length.saturating_sub(1))
        .collect();
    format!("{}\u{2026}", truncated.trim_end())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_bot_ids_strictly() {
        assert!(is_valid_bot_id("bot_123456abcdef"));
        assert!(is_valid_bot_id("a1"));
        assert!(!is_valid_bot_id("a"));
        assert!(!is_valid_bot_id("_leading"));
        assert!(!is_valid_bot_id("../escape"));
        assert!(!is_valid_bot_id("bot/slash"));
        assert!(!is_valid_bot_id(&"a".repeat(65)));
    }

    #[test]
    fn counts_memory_notes_accurately() {
        assert_eq!(count_memory_notes("# Memory\n\nNo saved notes yet.\n"), 0);
        assert_eq!(
            count_memory_notes("# Memory\n\n- Note one\n  * Note two\n-   \n*NoSpace\n"),
            2
        );
    }

    #[test]
    fn builds_initial_soul_and_memory_matching_ts_contract() {
        let soul =
            build_initial_soul_markdown("Nova", "blank", "Review PRs", None, Some("Use pnpm"));
        assert!(soul.starts_with("# Nova\n"));
        assert!(soul.contains("## Responsibility\n\nReview PRs\n"));
        assert!(soul.contains("## Default Guardrails"));
        assert!(soul.contains("## Imported AGENTS.md\n\nUse pnpm"));
        assert!(soul.ends_with('\n'));

        let mem = build_initial_memory_markdown(Some("- Always run tests"));
        assert_eq!(mem, "- Always run tests\n");
        assert_eq!(count_memory_notes(&mem), 1);
    }
}
