//! Guardrail evaluation, autonomy delegation policy, quick-option extraction, and
//! DecisionCard-to-PTY reply formatting.
//!
//! Zero external regex dependencies: all matchers are hand-written ASCII word-boundary and
//! phrase scanners to keep the `sigo` binary well below the 15 MiB budget.
use sigo_types::id::GuardrailRuleId;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sigo_protocol::bots::v1::BotGuardrailRule;
use sigo_types::reveal::reveal_hidden_characters;

use crate::approval_text::{ApprovalText, ApprovalTextTooLong, mark_unreadable};
use crate::presets::{DEFAULT_MAX_RUN_DURATION_MS, create_default_bot_guardrails};
use crate::turns::store::DecisionCardView;

/// Allowlisted keys a Bot Run terminal may press (`QUICK_REPLY_KEYS + ["tab"]`, decision 0141).
pub(crate) const RUN_SEQUENCE_KEYS: &[&str] = &[
    "1", "2", "3", "4", "5", "6", "7", "8", "9", "enter", "esc", "tab",
];

/// How Codex starts the description of a command that asks to reach a host.
pub(crate) const CODEX_NETWORK_PREFIX: &str = "network-access ";
/// Clients reject a whole Bot when the prompt of a question is longer, counted in UTF-16 units.
const MAX_QUESTION_UNITS: usize = 2000;
/// Where the texts of a question are cut when they are read.
pub(crate) const MAX_ASKED_CHARS: usize = 2000;
pub(crate) const MAX_OPTION_LABEL_CHARS: usize = 240;

pub(crate) fn is_valid_run_sequence_key(key: &str) -> bool {
    RUN_SEQUENCE_KEYS.contains(&key)
}

/// Structured quick-reply option attached to a `Question` DecisionCard.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct QuestionDecisionOption {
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
pub(crate) struct QuestionDecisionQuestion {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub header: Option<String>,
    pub question: String,
    pub options: Vec<QuestionDecisionOption>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub multiple: Option<bool>,
}

/// Structured prompt read from a Run's own agent conversation (decision 0141).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct RunAsked {
    /// The tool call that the first option permits. The prompt can name it in the model's words.
    pub permission: Option<RunPermission>,
    pub header: Option<String>,
    pub options: Vec<QuestionDecisionOption>,
    pub questions: Option<Vec<QuestionDecisionQuestion>>,
    pub start: Option<Vec<String>>,
    pub next: Option<Vec<String>>,
    pub submit: Option<Vec<String>>,
}

/// A tool call that a Run's agent asks permission for, as its hook reported it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RunPermission {
    pub tool: String,
    pub cwd: Option<String>,
    pub input: Map<String, Value>,
}

impl RunAsked {
    /// The option that approving picks.
    pub(crate) fn approve_option(&self) -> Option<&QuestionDecisionOption> {
        self.options
            .iter()
            .find(|option| option.typed != Some(true) && option.key != "esc")
    }
}

impl RunPermission {
    fn text(&self, key: &str) -> Option<&str> {
        self.input.get(key).and_then(Value::as_str)
    }

    /// The host that Codex asks to reach, which it names in the description.
    pub(crate) fn network_target(&self) -> Option<&str> {
        (self.tool == "Bash")
            .then(|| self.text("description")?.strip_prefix(CODEX_NETWORK_PREFIX))
            .flatten()
    }

    /// What the call does, for the rules. The content of a file edit does nothing by itself.
    fn action(&self) -> String {
        match self.tool.as_str() {
            "Bash" => self
                .text("command")
                .unwrap_or_default()
                .replace("\\\n", " "),
            "apply_patch" | "Edit" | "MultiEdit" | "Write" | "NotebookEdit" => String::new(),
            _ => Value::Object(self.input.clone()).to_string(),
        }
    }

    /// What a question about the call must show besides its own words.
    fn shown_with_question(&self) -> Option<String> {
        let command = self.text("command")?;
        match self.tool.as_str() {
            "Bash" => Some(reveal_hidden_characters(command).into_owned()),
            "apply_patch" => Some(
                command
                    .lines()
                    .filter(|line| line.starts_with("*** ") && line.contains(": "))
                    .map(|line| reveal_hidden_characters(&line[4..]).into_owned())
                    .collect::<Vec<_>>()
                    .join("\n"),
            ),
            _ => None,
        }
    }
}

/// What a Run's terminal waits for when its Bot decides about it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum RunRequest {
    /// Nothing: its agent is at work.
    Nothing,
    /// The agent's own request, read from its conversation or its hook.
    Asked(Box<RunAsked>),
    /// The whole question in the words of a program that takes a typed answer.
    Said,
    /// Sigo cannot read what is asked.
    Unreadable {
        /// A coding agent's dialog, where Enter approves whatever was typed.
        agent: bool,
    },
}

/// What a settled DecisionCard presses and/or types into its Run's terminal (decision 0141).
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RunAnswer {
    pub keys: Option<Vec<String>>,
    pub text: Option<String>,
}

/// Outcome of evaluating a coding terminal's `blocked` (`Needs you`) interruption against
/// the Bot's Guardrails and AutonomyLevel.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum RunInterruptionDecision {
    Guardrail {
        rule_id: GuardrailRuleId,
        rule_label: String,
        /// All that approving releases, or `None` when Sigo cannot show that.
        releases: Option<ApprovalText>,
        detail: String,
    },
    Delegate {
        question: String,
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
pub(crate) fn is_valid_autonomy_level(level: &str) -> bool {
    matches!(
        level,
        "ask_everything" | "routine_questions" | "all_except_guardrails"
    )
}

/// Merges incoming policy guardrails while ensuring the 3 default guardrails remain present
/// and every rule is strictly `non_delegable = true`.
pub(crate) fn normalize_guardrails(incoming: &[BotGuardrailRule]) -> Vec<BotGuardrailRule> {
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

/// The answer that a quoted reply gives to an open card, or `None` when it only sends the text.
///
/// In the permission dialog of a coding agent the Enter after a typed text approves, so a reply to
/// that guardrail card declines with the text as its note.
pub(crate) fn answer_of_reply(card: &DecisionCardView, text: &str) -> Option<Value> {
    if card.status != "pending" {
        return None;
    }
    match card.kind.as_str() {
        "question" => Some(json!({ "kind": "text", "text": text })),
        "guardrail" if card.payload.get("declineKeys").is_some() => {
            Some(json!({ "decision": "reject", "note": text }))
        }
        _ => None,
    }
}

/// Formats a settled DecisionCard answer into keys and/or text sent to the live coding terminal
/// PTY.
pub(crate) fn answer_to_run(card_kind: &str, payload: &Value, answer: &Value) -> Option<RunAnswer> {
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
            // The agent is at work, so a typed answer would reach whatever it asks later.
            Some("approve")
                if payload.get("nothingAsked").and_then(Value::as_bool) == Some(true) =>
            {
                Some(RunAnswer {
                    keys: Some(Vec::new()),
                    text: None,
                })
            }
            Some("approve") => {
                let approve_keys = json_string_array(payload.get("approveKeys"));
                if approve_keys.is_empty() {
                    Some(RunAnswer {
                        keys: None,
                        text: Some("y".to_owned()),
                    })
                } else {
                    Some(RunAnswer {
                        keys: Some(approve_keys),
                        text: None,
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
                if decline_keys.is_empty() {
                    Some(RunAnswer {
                        keys: None,
                        text: Some(match note {
                            Some(n) => format!("n\n{n}"),
                            None => "n".to_owned(),
                        }),
                    })
                } else {
                    Some(RunAnswer {
                        keys: Some(decline_keys),
                        text: note,
                    })
                }
            }
            _ => None,
        },
        _ => None,
    }
}

/// Everything that approving a guardrail card releases, or `None` when that cannot be shown.
fn released_by_approval(
    time_limit: Option<&str>,
    prompt: &str,
    request: &RunRequest,
) -> Option<ApprovalText> {
    let released = match request {
        RunRequest::Nothing if time_limit.is_some() => None,
        RunRequest::Nothing | RunRequest::Said => Some(ApprovalText::for_agent_request(prompt)),
        RunRequest::Unreadable { .. } => return None,
        RunRequest::Asked(asked) => {
            if let Some(permission) = &asked.permission {
                let text = ApprovalText::for_permission(permission);
                return with_time_limit(time_limit, Some(text));
            }
            // Approving picks one option, so it cannot answer several questions.
            let picked = asked.approve_option()?;
            let cut = prompt.chars().count() >= MAX_ASKED_CHARS
                || picked.label.chars().count() >= MAX_OPTION_LABEL_CHARS;
            if asked.questions.is_some() || cut {
                return None;
            }
            Some(ApprovalText::for_question(prompt, &picked.label))
        }
    };
    with_time_limit(time_limit, released)
}

fn with_time_limit(
    time_limit: Option<&str>,
    released: Option<Result<ApprovalText, ApprovalTextTooLong>>,
) -> Option<ApprovalText> {
    let text = match (time_limit, released) {
        (Some(limit), Some(released)) => {
            released.and_then(|text| ApprovalText::for_time_limit(limit).followed_by(text))
        }
        (Some(limit), None) => Ok(ApprovalText::for_time_limit(limit)),
        (None, released) => released?,
    };
    text.ok()
}

/// Adds to a guardrail card what approving it releases, and how its Run is answered.
pub(crate) fn add_release(
    payload: &mut Value,
    releases: Option<&ApprovalText>,
    request: &RunRequest,
) {
    match releases {
        Some(text) => text.add_to(payload),
        None => mark_unreadable(payload),
    }
    match request {
        RunRequest::Asked(asked) => {
            if let Some(keys) = asked
                .approve_option()
                .and_then(|option| option.keys.as_ref())
            {
                payload["approveKeys"] = json!(keys);
            }
        }
        RunRequest::Nothing => payload["nothingAsked"] = Value::Bool(true),
        RunRequest::Unreadable { agent: true } => {}
        // These take a typed `y` or `n`.
        RunRequest::Said | RunRequest::Unreadable { agent: false } => return,
    }
    payload["declineKeys"] = json!(["esc"]);
}

/// The prompt of a question with the action it asks about, and the options that may be offered.
/// The prompt is `None` when it is too long to show whole.
fn shown_question(
    prompt: &str,
    request: &RunRequest,
) -> (Option<String>, Vec<QuestionDecisionOption>) {
    match request {
        RunRequest::Asked(asked) => {
            let Some(action) = asked
                .permission
                .as_ref()
                .and_then(RunPermission::shown_with_question)
                .filter(|action| !action.is_empty())
            else {
                return (Some(prompt.to_owned()), asked.options.clone());
            };
            let shown = format!("{prompt}\n\n{action}");
            if shown.encode_utf16().count() <= MAX_QUESTION_UNITS {
                return (Some(shown), asked.options.clone());
            }
            let decline = asked.options.iter().filter(|option| option.key == "esc");
            (None, decline.cloned().collect())
        }
        RunRequest::Unreadable { agent: true } => (
            Some(prompt.to_owned()),
            vec![QuestionDecisionOption {
                key: "esc".to_owned(),
                label: "No".to_owned(),
                description: None,
                keys: Some(vec!["esc".to_owned()]),
                typed: None,
            }],
        ),
        _ => (Some(prompt.to_owned()), extract_quick_options(prompt)),
    }
}

/// Evaluates a coding terminal's `Needs you` interruption against Guardrails and AutonomyLevel.
/// Guardrails are ALWAYS checked first and can NEVER be answered by delegation.
pub(crate) fn evaluate_run_interruption(
    autonomy_level: &str,
    guardrails: &[BotGuardrailRule],
    prompt_text: &str,
    run_elapsed_ms: i64,
    request: &RunRequest,
) -> RunInterruptionDecision {
    let prompt = prompt_text.trim();
    let asked = match request {
        RunRequest::Asked(asked) => Some(asked.as_ref()),
        _ => None,
    };
    let one_line = prompt.split_whitespace().collect::<Vec<_>>().join(" ");
    let action = asked
        .and_then(|asked| asked.permission.as_ref())
        .map(RunPermission::action)
        .unwrap_or_default();
    let matches_any = |matcher: &dyn Fn(&str) -> bool| {
        [prompt, one_line.as_str(), action.as_str()]
            .into_iter()
            .any(matcher)
    };

    // 1. Check all enabled guardrails first (strictly non-delegable under every AutonomyLevel).
    for rule in guardrails {
        if !rule.enabled {
            continue;
        }
        let (time_limit, detail) = match rule.id.as_str() {
            "merge_main" if matches_any(&matches_merge_main) => (None, rule.description.clone()),
            "signin_2fa" if matches_any(&matches_signin_2fa) => (None, rule.description.clone()),
            "merge_main" | "signin_2fa" => continue,
            "max_run_duration" => {
                let limit_ms = if rule.has_max_duration_ms && rule.max_duration_ms > 0 {
                    rule.max_duration_ms
                } else {
                    DEFAULT_MAX_RUN_DURATION_MS
                };
                if run_elapsed_ms < limit_ms {
                    continue;
                }
                let limit = format_duration_minutes(limit_ms);
                (
                    Some(format!("Continue task session past {limit} limit")),
                    format!(
                        "Elapsed {} (limit {limit}).",
                        format_duration_minutes(run_elapsed_ms)
                    ),
                )
            }
            _ if !rule.pattern.is_empty()
                && matches_any(&|text| matches_custom_pattern(&rule.pattern, text)) =>
            {
                (None, rule.description.clone())
            }
            _ => continue,
        };
        let rule_id = rule
            .id
            .parse()
            .unwrap_or_else(|_| GuardrailRuleId::from_static("invalid_rule"));
        return RunInterruptionDecision::Guardrail {
            rule_id,
            rule_label: rule.label.clone(),
            releases: released_by_approval(time_limit.as_deref(), prompt, request),
            detail,
        };
    }

    // 2. Apply AutonomyLevel for non-guardrail prompts.
    let (question, options) = shown_question(prompt, request);
    let ask = || RunInterruptionDecision::Question {
        prompt: question.clone().unwrap_or_else(|| {
            "Sigo cannot show the whole request here. Read it in the terminal, or decline it."
                .to_owned()
        }),
        options: options.clone(),
    };
    let several = asked.is_some_and(|a| a.questions.is_some());
    // The rules cannot be checked against a request that Sigo cannot read.
    if autonomy_level == "ask_everything"
        || several
        || matches!(request, RunRequest::Unreadable { agent: true })
    {
        return ask();
    }

    let first_non_typed = asked.and_then(RunAsked::approve_option);
    let delegated_keys = first_non_typed.and_then(|opt| {
        opt.keys
            .clone()
            .or_else(|| is_valid_run_sequence_key(&opt.key).then(|| vec![opt.key.clone()]))
    });
    if asked.is_some() && delegated_keys.is_none() {
        return ask();
    }
    let answer = first_non_typed.map_or_else(|| "yes".to_owned(), |opt| opt.label.clone());

    // `routine_questions` delegates routine engineering confirmations and escalates ambiguous
    // product and scope choices.
    let policy_reason = if autonomy_level == "all_except_guardrails" {
        "Autonomy level allows answering all non-guardrail questions."
    } else if !matches_non_routine_product(prompt) && matches_routine_question(prompt) {
        "Routine engineering confirmation within autonomy policy."
    } else {
        return ask();
    };
    RunInterruptionDecision::Delegate {
        question: question.unwrap_or_else(|| prompt.to_owned()),
        answer,
        keys: delegated_keys,
        policy_reason: policy_reason.to_owned(),
    }
}

/// Extracts 1..=3 structured quick options for a `Question` DecisionCard from an agent prompt.
/// Never invents fallback choices when the prompt itself lists none (decision 0141).
pub(crate) fn extract_quick_options(prompt_text: &str) -> Vec<QuestionDecisionOption> {
    let mut numbered = Vec::new();
    for line in prompt_text.lines() {
        if numbered.len() >= 3 {
            break;
        }
        let trimmed = line.trim_start();
        let rest = trimmed.strip_prefix('(').unwrap_or(trimmed);
        if let &[digit @ b'1'..=b'3', b')' | b'.' | b':' | b']', space, ..] = rest.as_bytes()
            && space.is_ascii_whitespace()
        {
            let key = char::from(digit).to_string();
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

fn format_duration_minutes(ms: i64) -> String {
    // Whole minutes, rounding half up.
    let mins = (ms.max(0).saturating_add(30_000) / 60_000).max(1);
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
        let before_ok = abs
            .checked_sub(1)
            .and_then(|idx| bytes.get(idx))
            .is_none_or(|&b| !is_word_byte(b));
        let after_ok = bytes.get(abs + nlen).is_none_or(|&b| !is_word_byte(b));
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
                .take_while(u8::is_ascii_whitespace)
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
            if haystack
                .as_bytes()
                .get(cursor)
                .is_some_and(|&b| is_word_byte(b))
            {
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
                    .take_while(u8::is_ascii_whitespace)
                    .count();
                if ws_len == 0 || !lower[cursor + ws_len..].starts_with(tok) {
                    ok = false;
                    break;
                }
                cursor += ws_len + tok.len();
                if lower
                    .as_bytes()
                    .get(cursor)
                    .is_some_and(|&b| is_word_byte(b))
                {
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
            && stem
                .len()
                .checked_sub(9)
                .and_then(|idx| stem.as_bytes().get(idx))
                .is_none_or(|&b| !is_word_byte(b))
        {
            return true;
        }
        if stem.ends_with("proceed")
            && stem
                .len()
                .checked_sub(8)
                .and_then(|idx| stem.as_bytes().get(idx))
                .is_none_or(|&b| !is_word_byte(b))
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
mod tests;
