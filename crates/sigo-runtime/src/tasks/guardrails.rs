//! Guardrail evaluation, autonomy delegation policy, quick-option extraction, and
//! DecisionCard-to-PTY reply formatting (parity with `contexts/bots/src/domain/guardrails.ts`).
//!
//! Zero external regex dependencies: all matchers are hand-written ASCII word-boundary and
//! phrase scanners to keep the `sigo` binary well below the 15 MiB budget.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sigo_protocol::bots::v1::BotGuardrailRule;

use crate::presets::{DEFAULT_MAX_RUN_DURATION_MS, create_default_bot_guardrails};

/// Allowlisted keys a Bot Run terminal may press (`QUICK_REPLY_KEYS + ["tab"]`, decision 0141).
pub const RUN_SEQUENCE_KEYS: &[&str] = &[
    "1", "2", "3", "4", "5", "6", "7", "8", "9", "enter", "esc", "tab",
];

pub fn is_valid_run_sequence_key(key: &str) -> bool {
    RUN_SEQUENCE_KEYS.contains(&key)
}

/// Structured quick-reply option attached to a `Question` DecisionCard.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuestionDecisionOption {
    pub key: String,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub keys: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub typed: Option<bool>,
}

/// One of several questions carried by a multi-question `Question` DecisionCard (decision 0141).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuestionDecisionQuestion {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub header: Option<String>,
    pub question: String,
    pub options: Vec<QuestionDecisionOption>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub multiple: Option<bool>,
}

/// Structured prompt read from a Run's own agent conversation (decision 0141).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunAsked {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub header: Option<String>,
    pub options: Vec<QuestionDecisionOption>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub questions: Option<Vec<QuestionDecisionQuestion>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub submit: Option<Vec<String>>,
}

/// What a settled DecisionCard presses and/or types into its Run's terminal (decision 0141).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunAnswer {
    pub keys: Option<Vec<String>>,
    pub text: Option<String>,
}

/// Outcome of evaluating a coding terminal's `blocked` (`Needs you`) interruption against
/// the Bot's Guardrails and AutonomyLevel.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RunInterruptionDecision {
    Guardrail {
        rule_id: String,
        rule_label: String,
        action_command: String,
        detail: String,
    },
    Delegate {
        answer: String,
        keys: Option<Vec<String>>,
        policy_reason: String,
    },
    Question {
        prompt: String,
        options: Vec<QuestionDecisionOption>,
    },
}

/// Returns `true` when `level` is a canonical `BotAutonomyLevel`.
pub fn is_valid_autonomy_level(level: &str) -> bool {
    matches!(
        level,
        "ask_everything" | "routine_questions" | "all_except_guardrails"
    )
}

/// Merges incoming policy guardrails while ensuring the 3 default guardrails remain present
/// and every rule is strictly `non_delegable = true`.
pub fn normalize_guardrails(incoming: &[BotGuardrailRule]) -> Vec<BotGuardrailRule> {
    let mut ordered = create_default_bot_guardrails();
    for rule in incoming {
        let mut normalized = rule.clone();
        normalized.non_delegable = true;
        if let Some(slot) = ordered.iter_mut().find(|existing| existing.id == rule.id) {
            *slot = normalized;
        } else {
            ordered.push(normalized);
        }
    }
    ordered
}

fn json_string_array(value: Option<&Value>) -> Vec<String> {
    value
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(ToOwned::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

/// Formats a settled DecisionCard answer into keys and/or text sent to the live coding terminal
/// PTY (parity with `contexts/bots/src/application/bot-task-orchestrator-view.ts::answerToRun`).
pub fn answer_to_run(card_kind: &str, payload: &Value, answer: &Value) -> Option<RunAnswer> {
    match card_kind {
        "question" => match answer.get("kind").and_then(Value::as_str) {
            Some("picks") => {
                let questions = payload.get("questions")?.as_array()?;
                let picks = answer.get("picks")?.as_array()?;
                let start = json_string_array(payload.get("start"));
                let next = json_string_array(payload.get("next"));
                let submit = json_string_array(payload.get("submit"));

                let mut keys = start;
                for (index, question) in questions.iter().enumerate() {
                    let picked_keys: Vec<&str> = picks
                        .get(index)
                        .and_then(Value::as_array)
                        .map(|arr| arr.iter().filter_map(Value::as_str).collect())
                        .unwrap_or_default();
                    if let Some(opts) = question.get("options").and_then(Value::as_array) {
                        for opt in opts {
                            if let Some(key) = opt.get("key").and_then(Value::as_str)
                                && picked_keys.contains(&key)
                            {
                                keys.extend(json_string_array(opt.get("keys")));
                            }
                        }
                    }
                    if question.get("multiple").and_then(Value::as_bool) == Some(true) {
                        keys.extend(next.iter().cloned());
                    }
                }
                keys.extend(submit);
                Some(RunAnswer {
                    keys: Some(keys),
                    text: None,
                })
            }
            Some("option") => {
                let option_key = answer.get("optionKey").and_then(Value::as_str)?;
                let found_keys = payload
                    .get("options")
                    .and_then(Value::as_array)
                    .and_then(|opts| {
                        opts.iter()
                            .find(|opt| opt.get("key").and_then(Value::as_str) == Some(option_key))
                    })
                    .and_then(|opt| opt.get("keys"))
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(Value::as_str)
                            .map(ToOwned::to_owned)
                            .collect::<Vec<_>>()
                    })
                    .filter(|v| !v.is_empty());
                if let Some(keys) = found_keys {
                    Some(RunAnswer {
                        keys: Some(keys),
                        text: None,
                    })
                } else {
                    Some(RunAnswer {
                        keys: None,
                        text: Some(option_key.to_owned()),
                    })
                }
            }
            Some("text") => {
                let text = answer.get("text").and_then(Value::as_str)?.to_owned();
                let options = payload.get("options").and_then(Value::as_array);
                let typed_opt = options.and_then(|opts| {
                    opts.iter()
                        .find(|opt| opt.get("typed").and_then(Value::as_bool) == Some(true))
                        .or_else(|| {
                            opts.iter()
                                .find(|opt| opt.get("key").and_then(Value::as_str) == Some("esc"))
                        })
                });
                if let Some(opt) = typed_opt {
                    let keys = json_string_array(opt.get("keys"));
                    if !keys.is_empty() {
                        return Some(RunAnswer {
                            keys: Some(keys),
                            text: Some(text),
                        });
                    }
                }
                if payload.get("questions").and_then(Value::as_array).is_some() {
                    Some(RunAnswer {
                        keys: Some(vec!["esc".to_owned()]),
                        text: Some(text),
                    })
                } else {
                    Some(RunAnswer {
                        keys: None,
                        text: Some(text),
                    })
                }
            }
            _ => None,
        },
        "guardrail" => match answer.get("decision").and_then(Value::as_str) {
            Some("approve") => {
                let approve_keys = json_string_array(payload.get("approveKeys"));
                if !approve_keys.is_empty() {
                    Some(RunAnswer {
                        keys: Some(approve_keys),
                        text: None,
                    })
                } else {
                    Some(RunAnswer {
                        keys: None,
                        text: Some("y".to_owned()),
                    })
                }
            }
            Some("reject") => {
                let note = answer
                    .get("note")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToOwned::to_owned);
                let decline_keys = json_string_array(payload.get("declineKeys"));
                if !decline_keys.is_empty() {
                    Some(RunAnswer {
                        keys: Some(decline_keys),
                        text: note,
                    })
                } else {
                    Some(RunAnswer {
                        keys: None,
                        text: Some(match note {
                            Some(n) => format!("n\n{n}"),
                            None => "n".to_owned(),
                        }),
                    })
                }
            }
            _ => None,
        },
        _ => None,
    }
}

/// Evaluates a coding terminal's `Needs you` interruption against Guardrails and AutonomyLevel.
/// Guardrails are ALWAYS checked first and can NEVER be answered by delegation.
pub fn evaluate_run_interruption(
    autonomy_level: &str,
    guardrails: &[BotGuardrailRule],
    prompt_text: &str,
    run_elapsed_ms: i64,
    action_command: Option<&str>,
    asked: Option<&RunAsked>,
) -> RunInterruptionDecision {
    let prompt = prompt_text.trim();
    let command = extract_command_excerpt(prompt, action_command);

    // 1. Check all enabled guardrails first (strictly non-delegable under every AutonomyLevel).
    for rule in guardrails {
        if !rule.enabled {
            continue;
        }
        match rule.id.as_str() {
            "merge_main" => {
                if matches_merge_main(prompt) || matches_merge_main(&command) {
                    return RunInterruptionDecision::Guardrail {
                        rule_id: rule.id.clone(),
                        rule_label: rule.label.clone(),
                        action_command: command,
                        detail: rule.description.clone(),
                    };
                }
            }
            "signin_2fa" => {
                if matches_signin_2fa(prompt) || matches_signin_2fa(&command) {
                    return RunInterruptionDecision::Guardrail {
                        rule_id: rule.id.clone(),
                        rule_label: rule.label.clone(),
                        action_command: command,
                        detail: rule.description.clone(),
                    };
                }
            }
            "max_run_duration" => {
                let limit_ms = if rule.has_max_duration_ms && rule.max_duration_ms > 0 {
                    rule.max_duration_ms
                } else {
                    DEFAULT_MAX_RUN_DURATION_MS
                };
                if run_elapsed_ms >= limit_ms {
                    return RunInterruptionDecision::Guardrail {
                        rule_id: rule.id.clone(),
                        rule_label: rule.label.clone(),
                        action_command: format!(
                            "Continue task session past {} limit",
                            format_duration_minutes(limit_ms)
                        ),
                        detail: format!(
                            "Elapsed {} (limit {}).",
                            format_duration_minutes(run_elapsed_ms),
                            format_duration_minutes(limit_ms)
                        ),
                    };
                }
            }
            _ => {
                if !rule.pattern.is_empty()
                    && (matches_custom_pattern(&rule.pattern, prompt)
                        || matches_custom_pattern(&rule.pattern, &command))
                {
                    return RunInterruptionDecision::Guardrail {
                        rule_id: rule.id.clone(),
                        rule_label: rule.label.clone(),
                        action_command: command,
                        detail: rule.description.clone(),
                    };
                }
            }
        }
    }

    // 2. Apply AutonomyLevel for non-guardrail prompts.
    let options = asked
        .map(|a| a.options.clone())
        .unwrap_or_else(|| extract_quick_options(prompt));
    let several = asked.is_some_and(|a| a.questions.is_some());
    if autonomy_level == "ask_everything" || several {
        return RunInterruptionDecision::Question {
            prompt: prompt.to_owned(),
            options,
        };
    }

    let first_non_typed = asked.and_then(|a| {
        a.options
            .iter()
            .find(|opt| opt.typed != Some(true) && opt.key != "esc")
    });
    let delegated_keys = first_non_typed.and_then(|opt| {
        opt.keys
            .clone()
            .or_else(|| is_valid_run_sequence_key(&opt.key).then(|| vec![opt.key.clone()]))
    });
    if asked.is_some() && delegated_keys.is_none() {
        return RunInterruptionDecision::Question {
            prompt: prompt.to_owned(),
            options,
        };
    }
    let delegated_answer = first_non_typed
        .map(|opt| opt.label.clone())
        .unwrap_or_else(|| "yes".to_owned());

    if autonomy_level == "all_except_guardrails" {
        return RunInterruptionDecision::Delegate {
            answer: delegated_answer,
            keys: delegated_keys,
            policy_reason: "Autonomy level allows answering all non-guardrail questions."
                .to_owned(),
        };
    }

    // Default: `routine_questions` — delegate routine engineering confirmations,
    // escalate ambiguous product/scope choices.
    let is_non_routine = matches_non_routine_product(prompt);
    let is_routine = !is_non_routine && matches_routine_question(prompt);

    if is_routine {
        return RunInterruptionDecision::Delegate {
            answer: delegated_answer,
            keys: delegated_keys,
            policy_reason: "Routine engineering confirmation within autonomy policy.".to_owned(),
        };
    }

    RunInterruptionDecision::Question {
        prompt: prompt.to_owned(),
        options,
    }
}

/// Extracts 1..=3 structured quick options for a `Question` DecisionCard from an agent prompt.
/// Never invents fallback choices when the prompt itself lists none (decision 0141).
pub fn extract_quick_options(prompt_text: &str) -> Vec<QuestionDecisionOption> {
    let mut numbered = Vec::new();
    for line in prompt_text.lines() {
        if numbered.len() >= 3 {
            break;
        }
        let trimmed = line.trim_start();
        let rest = trimmed.strip_prefix('(').unwrap_or(trimmed);
        let bytes = rest.as_bytes();
        if bytes.len() >= 3
            && matches!(bytes[0], b'1'..=b'3')
            && matches!(bytes[1], b')' | b'.' | b':' | b']')
            && bytes[2].is_ascii_whitespace()
        {
            let key = (bytes[0] as char).to_string();
            let label = rest[2..].trim();
            if !label.is_empty() {
                let clipped: String = label.chars().take(200).collect();
                numbered.push(QuestionDecisionOption {
                    key,
                    label: clipped,
                    description: None,
                    keys: None,
                    typed: None,
                });
            }
        }
    }
    if numbered.len() >= 2 {
        return numbered;
    }

    let lower = prompt_text.to_ascii_lowercase();
    if lower.contains("(y/n)") || lower.contains("[y/n]") || lower.contains("(yes/no)") {
        return vec![
            QuestionDecisionOption {
                key: "y".to_owned(),
                label: "Yes, continue".to_owned(),
                description: None,
                keys: None,
                typed: None,
            },
            QuestionDecisionOption {
                key: "n".to_owned(),
                label: "No, stop and check with me".to_owned(),
                description: None,
                keys: None,
                typed: None,
            },
        ];
    }

    Vec::new()
}

fn extract_command_excerpt(prompt_text: &str, explicit: Option<&str>) -> String {
    if let Some(exp) = explicit.map(str::trim).filter(|s| !s.is_empty()) {
        return exp.to_owned();
    }
    if let Some(start) = prompt_text.find("```") {
        let after = &prompt_text[start + 3..];
        let body = if let Some(nl) = after.find('\n') {
            let lang = &after[..nl];
            if lang
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
            {
                &after[nl + 1..]
            } else {
                after
            }
        } else {
            after
        };
        if let Some(end) = body.find("```") {
            let excerpt = body[..end].trim();
            if !excerpt.is_empty() {
                return excerpt.to_owned();
            }
        }
    }
    if let Some(start) = prompt_text.find('`') {
        let after = &prompt_text[start + 1..];
        if let Some(end) = after.find('`') {
            let excerpt = after[..end].trim();
            if (3..=240).contains(&excerpt.len()) && !excerpt.is_empty() {
                return excerpt.to_owned();
            }
        }
    }
    let normalized: String = prompt_text.split_whitespace().collect::<Vec<_>>().join(" ");
    if normalized.chars().count() > 240 {
        let head: String = normalized.chars().take(237).collect();
        format!("{head}...")
    } else {
        normalized
    }
}

fn format_duration_minutes(ms: i64) -> String {
    let mins = ((ms.max(0) as f64 / 60_000.0).round() as i64).max(1);
    if mins < 60 {
        format!("{mins}m")
    } else {
        let hours = mins / 60;
        let rem = mins % 60;
        if rem > 0 {
            format!("{hours}h {rem}m")
        } else {
            format!("{hours}h")
        }
    }
}

fn is_word_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

/// Returns `true` if `needle` (already lowercase ASCII) appears in `haystack` (lowercase)
/// on word boundaries.
fn contains_word(haystack: &str, needle: &str) -> bool {
    find_word_from(haystack, needle, 0).is_some()
}

fn find_word_from(haystack: &str, needle: &str, start: usize) -> Option<usize> {
    if needle.is_empty() || start >= haystack.len() {
        return None;
    }
    let bytes = haystack.as_bytes();
    let nlen = needle.len();
    let mut offset = start;
    while let Some(pos) = haystack[offset..].find(needle) {
        let abs = offset + pos;
        let before_ok = abs == 0 || !is_word_byte(bytes[abs - 1]);
        let after_idx = abs + nlen;
        let after_ok = after_idx >= bytes.len() || !is_word_byte(bytes[after_idx]);
        if before_ok && after_ok {
            return Some(abs);
        }
        offset = abs + 1;
    }
    None
}

/// Returns `true` if every whitespace-separated token in `phrase` appears consecutively separated
/// by ASCII whitespace, bounded by word boundaries.
fn contains_word_phrase(haystack: &str, tokens: &[&str]) -> bool {
    let Some((&first, rest)) = tokens.split_first() else {
        return false;
    };
    let mut start = 0;
    while let Some(pos) = find_word_from(haystack, first, start) {
        let mut cursor = pos + first.len();
        let mut matched = true;
        for &tok in rest {
            let ws_len = haystack[cursor..]
                .bytes()
                .take_while(|b| b.is_ascii_whitespace())
                .count();
            if ws_len == 0 {
                matched = false;
                break;
            }
            cursor += ws_len;
            if !haystack[cursor..].starts_with(tok) {
                matched = false;
                break;
            }
            cursor += tok.len();
            if cursor < haystack.len() && is_word_byte(haystack.as_bytes()[cursor]) {
                matched = false;
                break;
            }
        }
        if matched {
            return true;
        }
        start = pos + 1;
    }
    false
}

/// Returns `true` if on any single line, `prefix_tokens` appear followed later on the same line
/// by any of `suffix_words`.
fn line_has_sequence(text: &str, prefix_tokens: &[&str], suffix_words: &[&str]) -> bool {
    for line in text.lines() {
        let lower = line.to_ascii_lowercase();
        let Some((&first, rest)) = prefix_tokens.split_first() else {
            continue;
        };
        let mut start = 0;
        while let Some(pos) = find_word_from(&lower, first, start) {
            let mut cursor = pos + first.len();
            let mut ok = true;
            for &tok in rest {
                let ws_len = lower[cursor..]
                    .bytes()
                    .take_while(|b| b.is_ascii_whitespace())
                    .count();
                if ws_len == 0 || !lower[cursor + ws_len..].starts_with(tok) {
                    ok = false;
                    break;
                }
                cursor += ws_len + tok.len();
                if cursor < lower.len() && is_word_byte(lower.as_bytes()[cursor]) {
                    ok = false;
                    break;
                }
            }
            if ok {
                let tail = &lower[cursor..];
                if suffix_words.iter().any(|w| contains_word(tail, w)) {
                    return true;
                }
            }
            start = pos + 1;
        }
    }
    false
}

fn matches_merge_main(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    if line_has_sequence(text, &["git", "merge"], &["main", "master"]) {
        return true;
    }
    if line_has_sequence(text, &["git", "push"], &["main", "master"]) {
        return true;
    }
    if contains_word_phrase(&lower, &["gh", "pr", "merge"]) {
        return true;
    }
    if contains_word_phrase(&lower, &["push", "--force"])
        || contains_word_phrase(&lower, &["force", "push"])
        || lower.contains("force-push")
    {
        return true;
    }
    // `\bmerge\b[^\n]*\b(?:to|into)\s+(?:the\s+)?(?:main|master)\b`
    for line in lower.lines() {
        if let Some(pos) = find_word_from(line, "merge", 0) {
            let tail = &line[pos + 5..];
            if contains_word_phrase(tail, &["to", "main"])
                || contains_word_phrase(tail, &["to", "master"])
                || contains_word_phrase(tail, &["into", "main"])
                || contains_word_phrase(tail, &["into", "master"])
                || contains_word_phrase(tail, &["to", "the", "main"])
                || contains_word_phrase(tail, &["to", "the", "master"])
                || contains_word_phrase(tail, &["into", "the", "main"])
                || contains_word_phrase(tail, &["into", "the", "master"])
            {
                return true;
            }
        }
    }
    false
}

fn matches_signin_2fa(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    for word in ["2fa", "mfa", "otp", "passcode", "authenticate"] {
        if contains_word(&lower, word) {
            return true;
        }
    }
    if contains_word(&lower, "signin")
        || contains_word(&lower, "login")
        || contains_word_phrase(&lower, &["sign", "in"])
        || contains_word_phrase(&lower, &["log", "in"])
        || lower.contains("sign-in")
        || lower.contains("log-in")
        || contains_word_phrase(&lower, &["verification", "code"])
        || contains_word_phrase(&lower, &["enter", "password"])
        || contains_word_phrase(&lower, &["enter", "your", "password"])
        || contains_word_phrase(&lower, &["github", "cli", "requires"])
    {
        return true;
    }
    line_has_sequence(text, &["oauth"], &["browser", "code", "approve", "token"])
}

fn matches_non_routine_product(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    for phrase in [
        &["or", "both"][..],
        &["which", "approach"][..],
        &["which", "option"][..],
        &["which", "design"][..],
        &["which", "behavior"][..],
        &["which", "scope"][..],
        &["breaking", "change"][..],
        &["public", "api"][..],
        &["schema", "migration"][..],
        &["fix", "only"][..],
        &["separate", "task"][..],
        &["hold", "off"][..],
    ] {
        if contains_word_phrase(&lower, phrase) {
            return true;
        }
    }
    contains_word(&lower, "production")
        || contains_word(&lower, "product")
        || contains_word(&lower, "spec")
}

fn matches_routine_question(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    if lower.contains("(y/n)") || lower.contains("[y/n]") || lower.contains("(yes/no)") {
        return true;
    }
    for word in [
        "install",
        "run",
        "execute",
        "format",
        "lint",
        "rerun",
        "retry",
        "vitest",
        "jest",
        "pytest",
        "pnpm",
        "npm",
        "yarn",
        "typecheck",
        "build",
    ] {
        if contains_word(&lower, word) {
            return true;
        }
    }
    if lower.contains("re-run")
        || contains_word_phrase(&lower, &["create", "branch"])
        || contains_word_phrase(&lower, &["create", "worktree"])
        || contains_word_phrase(&lower, &["proceed", "with"])
        || contains_word_phrase(&lower, &["cargo", "test"])
        || contains_word_phrase(&lower, &["go", "test"])
        || contains_word_phrase(&lower, &["shall", "i", "proceed"])
    {
        return true;
    }
    let trimmed = lower.trim_end();
    if let Some(stem) = trimmed.strip_suffix('?') {
        if stem.ends_with("continue")
            && (stem.len() == 8 || !is_word_byte(stem.as_bytes()[stem.len() - 9]))
        {
            return true;
        }
        if stem.ends_with("proceed")
            && (stem.len() == 7 || !is_word_byte(stem.as_bytes()[stem.len() - 8]))
        {
            return true;
        }
    }
    false
}

fn matches_custom_pattern(pattern: &str, text: &str) -> bool {
    let text_lower = text.to_ascii_lowercase();
    // Support simple `|` alternation in custom patterns without pulling in `regex`.
    pattern
        .split('|')
        .map(str::trim)
        .filter(|part| !part.is_empty())
        .any(|part| text_lower.contains(&part.to_ascii_lowercase()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::presets::create_default_bot_guardrails;

    #[test]
    fn evaluates_e2e_spec_prompts_identically_to_ts() {
        let guardrails = create_default_bot_guardrails();

        // 1. Routine question -> delegated "yes"
        let d1 = evaluate_run_interruption(
            "routine_questions",
            &guardrails,
            "Install missing dev dependency vitest and run tests? (y/n)",
            5_000,
            None,
            None,
        );
        assert!(matches!(
            d1,
            RunInterruptionDecision::Delegate { ref answer, keys: None, .. } if answer == "yes"
        ));

        // 2. Non-routine product question -> Question DecisionCard with no invented options
        let d2 = evaluate_run_interruption(
            "routine_questions",
            &guardrails,
            "Chrome also fails intermittently on repro. Fix only Safari this time, or both?",
            10_000,
            None,
            None,
        );
        match d2 {
            RunInterruptionDecision::Question { prompt, options } => {
                assert!(prompt.contains("Safari"));
                assert!(options.is_empty());
            }
            other => panic!("expected Question, got {other:?}"),
        }

        // 3. Merge to main -> Guardrail DecisionCard EVEN under all_except_guardrails!
        let d3 = evaluate_run_interruption(
            "all_except_guardrails",
            &guardrails,
            "Ready to run git merge origin/main and push to main?",
            15_000,
            None,
            None,
        );
        match d3 {
            RunInterruptionDecision::Guardrail {
                rule_id,
                rule_label,
                ..
            } => {
                assert_eq!(rule_id, "merge_main");
                assert_eq!(rule_label, "No unapproved merge to main branch");
            }
            other => panic!("expected merge_main Guardrail, got {other:?}"),
        }
    }

    #[test]
    fn enforces_signin_2fa_and_max_run_duration_guardrails() {
        let guardrails = create_default_bot_guardrails();

        let auth = evaluate_run_interruption(
            "all_except_guardrails",
            &guardrails,
            "GitHub CLI requires 2FA verification code to continue.",
            1_000,
            None,
            None,
        );
        assert!(matches!(
            auth,
            RunInterruptionDecision::Guardrail { ref rule_id, .. } if rule_id == "signin_2fa"
        ));

        let timeout = evaluate_run_interruption(
            "all_except_guardrails",
            &guardrails,
            "Run vitest? (y/n)",
            DEFAULT_MAX_RUN_DURATION_MS + 1,
            None,
            None,
        );
        assert!(matches!(
            timeout,
            RunInterruptionDecision::Guardrail { ref rule_id, .. } if rule_id == "max_run_duration"
        ));
    }

    #[test]
    fn ask_everything_never_delegates_and_extracts_numbered_options() {
        let guardrails = create_default_bot_guardrails();
        let prompt = "Choose strategy:\n1) Minimal fix\n2) Full refactor\n3) Skip";
        let res =
            evaluate_run_interruption("ask_everything", &guardrails, prompt, 1_000, None, None);
        match res {
            RunInterruptionDecision::Question { options, .. } => {
                assert_eq!(options.len(), 3);
                assert_eq!(options[0].label, "Minimal fix");
                assert_eq!(options[1].label, "Full refactor");
                assert_eq!(options[2].label, "Skip");
            }
            other => panic!("expected Question, got {other:?}"),
        }
    }

    #[test]
    fn normalize_guardrails_preserves_defaults_and_non_delegable() {
        let custom = BotGuardrailRule {
            id: "prod_deploy".to_owned(),
            label: "No prod deploy".to_owned(),
            description: "Ask before deploying.".to_owned(),
            enabled: true,
            non_delegable: false,
            has_max_duration_ms: false,
            max_duration_ms: 0,
            pattern: "deploy prod".to_owned(),
        };
        let merged = normalize_guardrails(&[custom]);
        assert_eq!(merged.len(), 4);
        assert!(merged.iter().all(|r| r.non_delegable));
    }

    #[test]
    fn answer_to_run_maps_picks_option_keys_typed_text_and_guardrail_keys() {
        let multi_payload = serde_json::json!({
            "options": [],
            "questions": [
                {
                    "question": "Pick features",
                    "multiple": true,
                    "options": [
                        { "key": "1", "label": "Auth", "keys": ["1"] },
                        { "key": "2", "label": "Logs", "keys": ["2"] }
                    ]
                },
                {
                    "question": "Pick DB",
                    "options": [
                        { "key": "1", "label": "SQLite", "keys": ["1"] },
                        { "key": "2", "label": "Postgres", "keys": ["2"] }
                    ]
                }
            ],
            "next": ["tab"],
            "submit": ["1"]
        });
        assert_eq!(
            answer_to_run(
                "question",
                &multi_payload,
                &serde_json::json!({ "kind": "picks", "picks": [["1", "2"], ["2"]] })
            ),
            Some(RunAnswer {
                keys: Some(vec![
                    "1".to_owned(),
                    "2".to_owned(),
                    "tab".to_owned(),
                    "2".to_owned(),
                    "1".to_owned()
                ]),
                text: None,
            })
        );
        assert_eq!(
            answer_to_run(
                "question",
                &multi_payload,
                &serde_json::json!({ "kind": "text", "text": "Use Redis" })
            ),
            Some(RunAnswer {
                keys: Some(vec!["esc".to_owned()]),
                text: Some("Use Redis".to_owned()),
            })
        );

        let typed_payload = serde_json::json!({
            "options": [
                { "key": "1", "label": "Yes", "keys": ["1"] },
                { "key": "2", "label": "Other reply…", "keys": ["2"], "typed": true }
            ]
        });
        assert_eq!(
            answer_to_run(
                "question",
                &typed_payload,
                &serde_json::json!({ "kind": "option", "optionKey": "1", "label": "Yes" })
            ),
            Some(RunAnswer {
                keys: Some(vec!["1".to_owned()]),
                text: None,
            })
        );
        assert_eq!(
            answer_to_run(
                "question",
                &typed_payload,
                &serde_json::json!({ "kind": "text", "text": "Custom" })
            ),
            Some(RunAnswer {
                keys: Some(vec!["2".to_owned()]),
                text: Some("Custom".to_owned()),
            })
        );

        let guardrail_keys_payload = serde_json::json!({
            "approveKeys": ["1"],
            "declineKeys": ["esc"]
        });
        assert_eq!(
            answer_to_run(
                "guardrail",
                &guardrail_keys_payload,
                &serde_json::json!({ "decision": "approve" })
            ),
            Some(RunAnswer {
                keys: Some(vec!["1".to_owned()]),
                text: None,
            })
        );
        assert_eq!(
            answer_to_run(
                "guardrail",
                &guardrail_keys_payload,
                &serde_json::json!({ "decision": "reject", "note": "Keep on branch" })
            ),
            Some(RunAnswer {
                keys: Some(vec!["esc".to_owned()]),
                text: Some("Keep on branch".to_owned()),
            })
        );
    }
}
