//! Antigravity (`agy`) Agent settings reader, tracker, and command builder (Decision 0114, SIGO-1038).
//!
//! Reads current settings strictly read-only from what `agy` persists on disk:
//! - `<agy_home>/settings.json` (`model`, `agentMode`)
//! - Per-process `<agy_home>/log/cli-*.log` held open by the terminal's foreground PID
//!   (`Propagating selected model override to backend: label="..."`, `Switching model in session ...`,
//!   `Effort set to ...`, `SetCycleMode called: ...`)
//! - Live `transcript_full.jsonl` entries (`PLANNER_RESPONSE.model` and `USER_INPUT`
//!   `<USER_SETTINGS_CHANGE>` notes)
//!
//! Only settings that `agy` 1.5.32 accepts via an in-session slash command are exposed as
//! `ConfigOption`s (Decision 0114):
//! - `model` -> `/model <value>`
//! - `effort` -> `/effort <level>`
//!
//! Execution mode (`agentMode`: `default`, `accept-edits`, `auto`, `plan`) is parsed into
//! [`AgyObservedSettings::agent_mode`] for diagnostics, but is intentionally omitted from
//! `ConfigOption` because `agy` 1.5.32 has no `/mode` slash command (execution mode only cycles
//! via `Shift+Tab`, which Decision 0114 prohibits driving from Chat).
//!
//! Sigo NEVER writes to or modifies `<agy_home>/settings.json`.

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime};

use serde_json::Value;
use sigo_protocol::conversations::v1::{ConfigChoice, ConfigMore, ConfigOption};

use crate::agy::resolve::resolve_agy_binary;
use crate::proc_files::open_files_for_pid;

/// Maximum choices emitted per `ConfigOption` (matches `CONVERSATIONS_MAX_CONFIG_CHOICES`).
const MAX_CONFIG_CHOICES: usize = 100;
const MODELS_PROBE_TIMEOUT: Duration = Duration::from_secs(4);
const MODELS_CACHE_TTL: Duration = Duration::from_secs(600);
const MAX_SETTINGS_VALUE_CHARS: usize = 256;
const MAX_MODEL_SLUG_CHARS: usize = 128;

/// A single Antigravity model choice (`slug`, `display name`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct AgyModelChoice {
    pub value: String,
    pub name: String,
}

/// Curated agy 1.5.32 model catalog used as an immediate, offline-safe baseline (and in tests).
const BASELINE_AGY_MODELS: &[(&str, &str)] = &[
    ("gemini-4-neon-high", "Gemini 4 Neon (High)"),
    ("gemini-4-neon-xhigh", "Gemini 4 Neon (XHigh)"),
    ("gemini-4-neon-medium", "Gemini 4 Neon (Medium)"),
    ("gemini-4-neon-low", "Gemini 4 Neon (Low)"),
    ("gemini-4-carbon-medium", "Gemini 4 Carbon (Medium)"),
    ("gemini-4-carbon-high", "Gemini 4 Carbon (High)"),
    ("gemini-4-carbon-low", "Gemini 4 Carbon (Low)"),
    ("gemini-4-hydrogen-high", "Gemini 4 Hydrogen (High)"),
    ("gemini-4-hydrogen-xhigh", "Gemini 4 Hydrogen (XHigh)"),
    ("gemini-4-hydrogen-medium", "Gemini 4 Hydrogen (Medium)"),
    ("gemini-4-hydrogen-low", "Gemini 4 Hydrogen (Low)"),
    ("gemini-pro-orchestrator-neon", "Orchestrator (Neon)"),
    ("gemini-pro-orchestrator", "Orchestrator (Carbon)"),
    ("gemini-pro-orchestrator-argon", "Orchestrator (Argon)"),
    ("claude-opus-5-5-low", "Claude Opus 5.5 (Low)"),
    ("claude-opus-5-5-medium", "Claude Opus 5.5 (Medium)"),
    ("claude-opus-5-5-high", "Claude Opus 5.5 (High)"),
    ("claude-sonnet-5-5-low", "Claude Sonnet 5.5 (Low)"),
    ("claude-sonnet-5-5-medium", "Claude Sonnet 5.5 (Medium)"),
    ("claude-sonnet-5-5-high", "Claude Sonnet 5.5 (High)"),
];

/// Canonical reasoning effort levels accepted by `agy`'s `/effort <level>` command.
const AGY_EFFORTS: &[(&str, &str, &str)] = &[
    (
        "none",
        "None",
        "No reasoning for the fastest responses on straightforward tasks",
    ),
    ("low", "Low", "Fast responses with light reasoning"),
    (
        "medium",
        "Medium",
        "Balanced speed and reasoning depth for everyday tasks",
    ),
    ("high", "High", "Deeper reasoning for complex tasks"),
    ("xhigh", "Extra high", "Extended reasoning depth below max"),
    ("max", "Max", "Maximum reasoning depth"),
];

/// Returns the built-in agy 1.5.32 baseline model catalog.
pub(crate) fn baseline_agy_models() -> Vec<AgyModelChoice> {
    BASELINE_AGY_MODELS
        .iter()
        .map(|&(value, name)| AgyModelChoice {
            value: value.to_owned(),
            name: name.to_owned(),
        })
        .collect()
}

/// Settings observed from one or more `agy` read-only sources.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub(crate) struct AgyObservedSettings {
    pub model: Option<String>,
    pub effort: Option<String>,
    pub agent_mode: Option<String>,
}

/// Shared observer updated incrementally by [`crate::agy::transcript::AgyLineParser`]
/// as `transcript_full.jsonl` lines are parsed.
#[derive(Debug, Default)]
pub(crate) struct TranscriptSettingsState {
    pub revision: u64,
    pub observed: AgyObservedSettings,
}

impl TranscriptSettingsState {
    pub(crate) fn record_model(&mut self, model: &str) {
        let trimmed = model.trim();
        if trimmed.is_empty() || trimmed.len() > MAX_SETTINGS_VALUE_CHARS {
            return;
        }
        if self.observed.model.as_deref() != Some(trimmed) {
            self.observed.model = Some(trimmed.to_owned());
            self.revision = self.revision.saturating_add(1);
        }
    }

    pub(crate) fn record_user_settings_change(&mut self, raw_content: &str) {
        const OPEN: &str = "<USER_SETTINGS_CHANGE>";
        const CLOSE: &str = "</USER_SETTINGS_CHANGE>";
        let mut rest = raw_content;
        while let Some(start) = rest.find(OPEN) {
            let after_open = &rest[start + OPEN.len()..];
            let Some(end) = after_open.find(CLOSE) else {
                break;
            };
            let block = &after_open[..end];
            if let Some(model) = parse_settings_change_model(block) {
                self.record_model(&model);
            }
            if let Some(mode) = parse_settings_change_mode(block)
                && self.observed.agent_mode.as_deref() != Some(mode.as_str())
            {
                self.observed.agent_mode = Some(mode);
                self.revision = self.revision.saturating_add(1);
            }
            rest = &after_open[end + CLOSE.len()..];
        }
    }
}

fn parse_settings_change_model(block: &str) -> Option<String> {
    // Matches agy's note:
    // "The user changed setting `Model Selection` from None to Gemini 4 Neon (High). ..."
    let idx = block.find("`Model Selection`")?;
    let after_key = &block[idx + "`Model Selection`".len()..];
    let to_idx = after_key.find(" to ")?;
    let after_to = &after_key[to_idx + " to ".len()..];
    let candidate = after_to
        .split('\n')
        .next()
        .unwrap_or("")
        .split(". ")
        .next()
        .unwrap_or("")
        .trim()
        .trim_end_matches('.');
    if candidate.is_empty()
        || candidate.eq_ignore_ascii_case("none")
        || candidate.len() > MAX_SETTINGS_VALUE_CHARS
    {
        return None;
    }
    Some(candidate.to_owned())
}

fn parse_settings_change_mode(block: &str) -> Option<String> {
    for line in block.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed
            .strip_prefix("Agent mode:")
            .or_else(|| trimmed.strip_prefix("agentMode:"))
        {
            let value = rest.trim().trim_end_matches('.');
            if !value.is_empty() && value.len() <= 64 {
                return Some(value.to_owned());
            }
        }
    }
    None
}

/// Reads `<agy_home>/settings.json` strictly read-only. Missing or malformed files yield empty
/// settings without error.
pub(crate) fn read_settings_json(agy_home: &Path) -> AgyObservedSettings {
    let path = agy_home.join("settings.json");
    let Ok(raw) = fs::read_to_string(path) else {
        return AgyObservedSettings::default();
    };
    parse_settings_json_str(&raw)
}

/// Parses the JSON contents of `agy`'s `settings.json`.
pub(crate) fn parse_settings_json_str(raw: &str) -> AgyObservedSettings {
    let Ok(Value::Object(obj)) = serde_json::from_str::<Value>(raw) else {
        return AgyObservedSettings::default();
    };
    let model = obj
        .get("model")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= MAX_SETTINGS_VALUE_CHARS)
        .map(ToOwned::to_owned);
    let agent_mode = obj
        .get("agentMode")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 64)
        .map(ToOwned::to_owned);
    AgyObservedSettings {
        model,
        effort: None,
        agent_mode,
    }
}

fn canonical_log_dir(agy_home: &Path) -> PathBuf {
    let log_dir = agy_home.join("log");
    if let Ok(canon) = fs::canonicalize(&log_dir) {
        return canon;
    }
    if let Ok(canon_home) = fs::canonicalize(agy_home) {
        return canon_home.join("log");
    }
    log_dir
}

/// Inspects live open files of `pid` and returns the newest held `<agy_home>/log/cli-*.log` file.
pub(crate) fn find_agy_log_for_pid(pid: u32, agy_home: &Path) -> Option<PathBuf> {
    let open_files = open_files_for_pid(pid).ok()?;
    let log_dir = canonical_log_dir(agy_home);
    select_newest_cli_log(&open_files, &log_dir)
}

fn select_newest_cli_log(open_files: &[PathBuf], log_dir: &Path) -> Option<PathBuf> {
    let mut best: Option<(String, PathBuf)> = None;
    for path in open_files {
        let Some(parent) = path.parent() else {
            continue;
        };
        if parent != log_dir {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !(name.starts_with("cli-")
            && path
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("log")))
        {
            continue;
        }
        let take = match &best {
            None => true,
            Some((prev_name, _)) => name > prev_name.as_str(),
        };
        if take {
            best = Some((name.to_owned(), path.clone()));
        }
    }
    best.map(|(_, path)| path)
}

/// Parses a single `cli-*.log` line and updates `out` when a model, effort, or mode event appears.
/// Returns `true` if any field changed.
pub(crate) fn parse_agy_log_line(line: &str, out: &mut AgyObservedSettings) -> bool {
    let mut changed = false;
    if let Some(idx) = line.find("Propagating selected model override to backend: label=\"") {
        let rest = &line[idx + "Propagating selected model override to backend: label=\"".len()..];
        if let Some(end) = rest.find('"') {
            let label = rest[..end].trim();
            if !label.is_empty()
                && label.len() <= MAX_SETTINGS_VALUE_CHARS
                && out.model.as_deref() != Some(label)
            {
                out.model = Some(label.to_owned());
                out.effort = None;
                changed = true;
            }
        }
    } else if let Some(idx) = line.find("Switching model in session ") {
        let rest = &line[idx + "Switching model in session ".len()..];
        if let Some(to_idx) = rest.find(" to: ") {
            let after_to = &rest[to_idx + " to: ".len()..];
            let candidate = after_to.split(" (enum:").next().unwrap_or(after_to).trim();
            if !candidate.is_empty()
                && candidate.len() <= MAX_SETTINGS_VALUE_CHARS
                && out.model.as_deref() != Some(candidate)
            {
                out.model = Some(candidate.to_owned());
                out.effort = None;
                changed = true;
            }
        }
    } else if let Some(idx) = line.find("Effort set to ") {
        let rest = &line[idx + "Effort set to ".len()..];
        let level = rest
            .split_whitespace()
            .next()
            .unwrap_or("")
            .trim_end_matches('.')
            .to_ascii_lowercase();
        if is_valid_agy_effort(&level) && out.effort.as_deref() != Some(level.as_str()) {
            out.effort = Some(level);
            changed = true;
        }
    } else if let Some(idx) = line.find("SetCycleMode called: ") {
        let rest = &line[idx + "SetCycleMode called: ".len()..];
        let mode = rest.split_whitespace().next().unwrap_or("").trim();
        if !mode.is_empty() && mode.len() <= 64 && out.agent_mode.as_deref() != Some(mode) {
            out.agent_mode = Some(mode.to_owned());
            changed = true;
        }
    }
    changed
}

/// Incremental byte-offset tailer for a single `agy` process's `cli-*.log`.
#[derive(Debug, Default)]
struct AgyLogTailer {
    path: Option<PathBuf>,
    offset: u64,
    observed: AgyObservedSettings,
}

impl AgyLogTailer {
    /// Refreshes the per-process log tail; returns `true` when any observed setting changed.
    fn refresh(&mut self, pid: u32, agy_home: &Path) -> bool {
        let Some(path) = find_agy_log_for_pid(pid, agy_home) else {
            return false;
        };
        if self.path.as_ref() != Some(&path) {
            self.path = Some(path.clone());
            self.offset = 0;
            self.observed = AgyObservedSettings::default();
        }
        let Ok(mut file) = File::open(&path) else {
            return false;
        };
        let Ok(meta) = file.metadata() else {
            return false;
        };
        let len = meta.len();
        if len < self.offset {
            self.offset = 0;
            self.observed = AgyObservedSettings::default();
        }
        if len == self.offset {
            return false;
        }
        if file.seek(SeekFrom::Start(self.offset)).is_err() {
            return false;
        }
        let mut buf = Vec::new();
        if file.read_to_end(&mut buf).is_err() {
            return false;
        }
        let Some(last_nl) = buf.iter().rposition(|&b| b == b'\n') else {
            return false;
        };
        let complete = buf.get(..=last_nl).unwrap_or_default();
        self.offset = self.offset.saturating_add(complete.len() as u64);
        let text = String::from_utf8_lossy(complete);
        let mut changed = false;
        for line in text.lines() {
            if parse_agy_log_line(line, &mut self.observed) {
                changed = true;
            }
        }
        changed
    }
}

/// Parses `agy models` stdout into `(slug, display name)` choices, stripping any ANSI/CR spinner
/// prefix on the first line.
pub(crate) fn parse_agy_models_output(raw: &str) -> Vec<AgyModelChoice> {
    let mut out = Vec::new();
    for raw_line in raw.lines() {
        let line = raw_line.rsplit('\r').next().unwrap_or(raw_line).trim();
        if line.is_empty() {
            continue;
        }
        let mut parts = line.split_whitespace();
        let Some(slug) = parts.next() else {
            continue;
        };
        if !is_valid_model_slug(slug) {
            continue;
        }
        let rest = line[slug.len()..].trim();
        if rest.is_empty() || rest.len() > MAX_SETTINGS_VALUE_CHARS {
            continue;
        }
        if out.iter().any(|c: &AgyModelChoice| c.value == slug) {
            continue;
        }
        out.push(AgyModelChoice {
            value: slug.to_owned(),
            name: rest.to_owned(),
        });
        if out.len() >= MAX_CONFIG_CHOICES.saturating_sub(1) {
            break;
        }
    }
    out
}

#[derive(Debug)]
struct ModelsCacheEntry {
    fetched_at: Instant,
    models: Vec<AgyModelChoice>,
    in_flight: bool,
}

fn models_cache() -> &'static Mutex<HashMap<PathBuf, ModelsCacheEntry>> {
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, ModelsCacheEntry>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Returns the model catalog for `agy`.
///
/// When `allow_live_probe` is true (production `AgyAdapter::new()`), serves a cached `agy models`
/// result when fresh and refreshes it asynchronously in the background without blocking Chat open;
/// otherwise returns the deterministic baseline catalog immediately.
pub(crate) fn resolve_agy_model_catalog(
    argv: &[String],
    allow_live_probe: bool,
) -> Vec<AgyModelChoice> {
    if !allow_live_probe {
        return baseline_agy_models();
    }
    let Some(binary) = resolve_agy_binary(argv) else {
        return baseline_agy_models();
    };
    let canonical = fs::canonicalize(&binary).unwrap_or(binary);
    let now = Instant::now();
    let mut should_spawn = false;
    let cached = if let Ok(mut guard) = models_cache().lock() {
        if let Some(entry) = guard.get_mut(&canonical) {
            if !entry.in_flight && now.duration_since(entry.fetched_at) >= MODELS_CACHE_TTL {
                entry.in_flight = true;
                should_spawn = true;
            }
            if entry.models.is_empty() {
                None
            } else {
                Some(entry.models.clone())
            }
        } else {
            guard.insert(
                canonical.clone(),
                ModelsCacheEntry {
                    fetched_at: now,
                    models: Vec::new(),
                    in_flight: true,
                },
            );
            should_spawn = true;
            None
        }
    } else {
        None
    };

    if should_spawn {
        let bin = canonical;
        #[expect(
            clippy::disallowed_methods,
            reason = "one blocking model probe per binary, deduplicated by the in_flight cache entry; it only writes the cache and exits"
        )]
        std::thread::spawn(move || {
            let fetched = probe_agy_models(&bin);
            if let Ok(mut guard) = models_cache().lock()
                && let Some(entry) = guard.get_mut(&bin)
            {
                entry.in_flight = false;
                entry.fetched_at = Instant::now();
                if !fetched.is_empty() {
                    entry.models = fetched;
                }
            }
        });
    }

    cached.unwrap_or_else(baseline_agy_models)
}

fn probe_agy_models(binary: &Path) -> Vec<AgyModelChoice> {
    let Ok(mut child) = Command::new(binary)
        .arg("models")
        .env("AGY_CLI_DISABLE_AUTO_UPDATE", "true")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
    else {
        return Vec::new();
    };
    let deadline = Instant::now() + MODELS_PROBE_TIMEOUT;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                if !status.success() {
                    return Vec::new();
                }
                let Ok(output) = child.wait_with_output() else {
                    return Vec::new();
                };
                return parse_agy_models_output(&String::from_utf8_lossy(&output.stdout));
            }
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Vec::new();
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                return Vec::new();
            }
        }
    }
}

/// Validates a model slug accepted by `/model <slug>` (ASCII alphanumeric + `.` / `_` / `-`).
pub(crate) fn is_valid_model_slug(slug: &str) -> bool {
    !slug.is_empty()
        && slug.len() <= MAX_MODEL_SLUG_CHARS
        && slug
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

/// Returns true if `level` is one of `agy`'s supported `/effort <level>` values.
pub(crate) fn is_valid_agy_effort(level: &str) -> bool {
    AGY_EFFORTS.iter().any(|&(value, _, _)| value == level)
}

/// Maps a requested `(config_id, value)` pair to `agy`'s exact terminal slash command.
/// Returns `None` when the setting or value is unsupported or fails validation.
pub(crate) fn agy_setting_command(config_id: &str, value: &str) -> Option<String> {
    match config_id {
        "model" => {
            if value == "default" || is_valid_model_slug(value) {
                Some(format!("/model {value}"))
            } else {
                None
            }
        }
        "effort" => {
            if is_valid_agy_effort(value) {
                Some(format!("/effort {value}"))
            } else {
                None
            }
        }
        _ => None,
    }
}

/// Extracts an effort suffix (`none`, `low`, `medium`, `high`, `xhigh`, `max`) from a model slug
/// or display label (for example `gemini-4-neon-high` or `Gemini 4 Neon (High)` -> `Some("high")`).
fn extract_effort_from_model(raw: &str) -> Option<&'static str> {
    let trimmed = raw.trim();
    if let Some(open) = trimmed.rfind('(')
        && let Some(inner) = trimmed[open + 1..].strip_suffix(')')
    {
        let lower = inner.trim().to_ascii_lowercase();
        if let Some(&(effort, _, _)) = AGY_EFFORTS.iter().find(|&&(v, _, _)| v == lower) {
            return Some(effort);
        }
    }
    let lower = trimmed.to_ascii_lowercase();
    for &(effort, _, _) in AGY_EFFORTS {
        if lower.ends_with(&format!("-{effort}")) {
            return Some(effort);
        }
    }
    None
}

/// Splits a catalog slug into `(family_prefix, effort)` when it ends with `-<effort>`.
fn split_slug_effort(slug: &str) -> Option<(&str, &'static str)> {
    let effort = extract_effort_from_model(slug)?;
    let prefix = slug.strip_suffix(&format!("-{effort}"))?;
    (!prefix.is_empty()).then_some((prefix, effort))
}

/// Synthesizes a readable label for a model slug not in the local catalog
/// (for example `gemini-3-pro-high` -> `Gemini 3 Pro (High)`).
fn humanize_model_slug(slug: &str) -> String {
    let (base, effort_label) = match split_slug_effort(slug) {
        Some((prefix, eff)) => {
            let label = match eff {
                "xhigh" => "XHigh",
                other => AGY_EFFORTS
                    .iter()
                    .find(|&&(v, _, _)| v == other)
                    .map_or(other, |&(_, name, _)| name),
            };
            (prefix, Some(label))
        }
        None => (slug, None),
    };
    let words: Vec<String> = base
        .split('-')
        .filter(|part| !part.is_empty())
        .map(|part| {
            let mut chars = part.chars();
            match chars.next() {
                Some(first) => {
                    let mut out = String::new();
                    out.extend(first.to_uppercase());
                    out.push_str(chars.as_str());
                    out
                }
                None => String::new(),
            }
        })
        .collect();
    let title = words.join(" ");
    match effort_label {
        Some(eff) if !title.is_empty() => format!("{title} ({eff})"),
        _ if !title.is_empty() => title,
        _ => slug.to_owned(),
    }
}

fn find_catalog_match<'a>(
    raw_model: &str,
    catalog: &'a [AgyModelChoice],
) -> Option<&'a AgyModelChoice> {
    let trimmed = raw_model.trim();
    catalog.iter().find(|choice| {
        choice.value.eq_ignore_ascii_case(trimmed) || choice.name.eq_ignore_ascii_case(trimmed)
    })
}

fn effort_choices_for_model(
    resolved_slug: &str,
    current_effort: &str,
    catalog: &[AgyModelChoice],
) -> Vec<ConfigChoice> {
    let family_efforts: Vec<&'static str> = match split_slug_effort(resolved_slug) {
        Some((family, _)) => {
            let mut levels: Vec<&'static str> = catalog
                .iter()
                .filter_map(|c| {
                    let (prefix, eff) = split_slug_effort(&c.value)?;
                    (prefix == family).then_some(eff)
                })
                .collect();
            if levels.is_empty() {
                vec!["low", "medium", "high", "xhigh", "max"]
            } else {
                levels.sort_by_key(|eff| {
                    AGY_EFFORTS
                        .iter()
                        .position(|&(v, _, _)| v == *eff)
                        .unwrap_or(99)
                });
                levels.dedup();
                levels
            }
        }
        None => vec!["low", "medium", "high", "xhigh", "max"],
    };

    let mut levels = family_efforts;
    if let Some(&(eff, _, _)) = AGY_EFFORTS.iter().find(|&&(v, _, _)| v == current_effort)
        && !levels.contains(&eff)
    {
        levels.push(eff);
        levels.sort_by_key(|e| {
            AGY_EFFORTS
                .iter()
                .position(|&(v, _, _)| v == *e)
                .unwrap_or(99)
        });
    }

    levels
        .into_iter()
        .filter_map(|level| {
            let &(value, name, desc) = AGY_EFFORTS.iter().find(|&&(v, _, _)| v == level)?;
            Some(ConfigChoice {
                value: value.to_owned(),
                name: name.to_owned(),
                description: Some(desc.to_owned()),
                danger: false,
            })
        })
        .collect()
}

/// Builds canonical Decision 0114 `ConfigOption`s for `agy` from observed settings and model
/// catalog. Returns an empty list when no current model can be determined (so Chat omits selectors
/// cleanly without error).
pub(crate) fn build_agy_config_options(
    observed: &AgyObservedSettings,
    catalog: &[AgyModelChoice],
) -> Vec<ConfigOption> {
    let Some(raw_model) = observed
        .model
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return Vec::new();
    };

    let mut model_choices = Vec::with_capacity(catalog.len().min(MAX_CONFIG_CHOICES) + 1);
    model_choices.push(ConfigChoice {
        value: "default".to_owned(),
        name: "Default".to_owned(),
        description: Some("Use the default model".to_owned()),
        danger: false,
    });
    for entry in catalog {
        if model_choices.len() >= MAX_CONFIG_CHOICES {
            break;
        }
        if entry.value == "default" {
            continue;
        }
        model_choices.push(ConfigChoice {
            value: entry.value.clone(),
            name: entry.name.clone(),
            description: None,
            danger: false,
        });
    }

    let (resolved_value, label) = if raw_model.eq_ignore_ascii_case("default") {
        ("default".to_owned(), None)
    } else if let Some(matched) = find_catalog_match(raw_model, catalog) {
        (matched.value.clone(), None)
    } else {
        let pretty = if is_valid_model_slug(raw_model) {
            humanize_model_slug(raw_model)
        } else {
            raw_model.to_owned()
        };
        let label = (pretty != raw_model && pretty.len() <= 128).then_some(pretty);
        (raw_model.to_owned(), label)
    };

    let mut options = vec![ConfigOption {
        id: "model".to_owned(),
        name: "Model".to_owned(),
        category: Some("model".to_owned()),
        value: resolved_value.clone(),
        label,
        note: Some("Antigravity also keeps this as its default for new sessions".to_owned()),
        more: Some(ConfigMore {
            name: "More models in terminal".to_owned(),
            command: "model".to_owned(),
        }),
        choices: model_choices,
    }];

    let current_effort = observed
        .effort
        .as_deref()
        .filter(|e| is_valid_agy_effort(e))
        .or_else(|| extract_effort_from_model(&resolved_value))
        .or_else(|| extract_effort_from_model(raw_model));

    if let Some(effort) = current_effort {
        let choices = effort_choices_for_model(&resolved_value, effort, catalog);
        if !choices.is_empty() {
            options.push(ConfigOption {
                id: "effort".to_owned(),
                name: "Effort".to_owned(),
                category: Some("thought_level".to_owned()),
                value: effort.to_owned(),
                label: None,
                note: Some("For this session only".to_owned()),
                more: None,
                choices,
            });
        }
    }

    options
}

/// Reads a one-shot initial config snapshot for `NotStarted` (before a transcript exists).
pub(crate) fn read_initial_agy_config(
    pid: Option<u32>,
    agy_home: &Path,
    argv: &[String],
    allow_live_probe: bool,
) -> Vec<ConfigOption> {
    let mut observed = read_settings_json(agy_home);
    if let Some(pid) = pid {
        let mut tailer = AgyLogTailer::default();
        tailer.refresh(pid, agy_home);
        if tailer.observed.model.is_some() {
            observed.model = tailer.observed.model;
            observed.effort = tailer.observed.effort;
        } else if tailer.observed.effort.is_some() {
            observed.effort = tailer.observed.effort;
        }
        if tailer.observed.agent_mode.is_some() {
            observed.agent_mode = tailer.observed.agent_mode;
        }
    }
    let catalog = resolve_agy_model_catalog(argv, allow_live_probe);
    build_agy_config_options(&observed, &catalog)
}

type FileFingerprint = (Option<SystemTime>, u64);

fn file_fingerprint(path: &Path) -> Option<FileFingerprint> {
    let meta = fs::metadata(path).ok()?;
    Some((meta.modified().ok(), meta.len()))
}

/// Stateful live tracker combining `<agy_home>/settings.json`, per-process `log/cli-*.log`, and
/// the active conversation's [`TranscriptSettingsState`].
pub(crate) struct AgySettingsTracker {
    pid: u32,
    agy_home: PathBuf,
    argv: Vec<String>,
    allow_live_probe: bool,
    settings_fp: Option<FileFingerprint>,
    settings_state: AgyObservedSettings,
    log_tailer: AgyLogTailer,
    transcript_state: Arc<Mutex<TranscriptSettingsState>>,
    last_transcript_rev: u64,
    effective: AgyObservedSettings,
    last_emitted: Vec<ConfigOption>,
}

impl AgySettingsTracker {
    /// Initializes the tracker from current disk state and the already-loaded initial transcript.
    pub(crate) fn new(
        pid: u32,
        agy_home: PathBuf,
        argv: Vec<String>,
        allow_live_probe: bool,
        transcript_state: Arc<Mutex<TranscriptSettingsState>>,
    ) -> Self {
        let settings_path = agy_home.join("settings.json");
        let settings_fp = file_fingerprint(&settings_path);
        let settings_state = read_settings_json(&agy_home);

        let mut log_tailer = AgyLogTailer::default();
        log_tailer.refresh(pid, &agy_home);

        let (last_transcript_rev, transcript_obs) = transcript_state
            .lock()
            .map(|g| (g.revision, g.observed.clone()))
            .unwrap_or_default();

        // Precedence on initial load (Decision 0114):
        // conversation transcript -> live per-process log -> saved settings.json default.
        let effective = AgyObservedSettings {
            model: transcript_obs
                .model
                .or_else(|| log_tailer.observed.model.clone())
                .or_else(|| settings_state.model.clone()),
            effort: log_tailer.observed.effort.clone(),
            agent_mode: log_tailer
                .observed
                .agent_mode
                .clone()
                .or(transcript_obs.agent_mode)
                .or_else(|| settings_state.agent_mode.clone()),
        };

        let catalog = resolve_agy_model_catalog(&argv, allow_live_probe);
        let initial = build_agy_config_options(&effective, &catalog);

        Self {
            pid,
            agy_home,
            argv,
            allow_live_probe,
            settings_fp,
            settings_state,
            log_tailer,
            transcript_state,
            last_transcript_rev,
            effective,
            last_emitted: initial,
        }
    }

    /// Returns the most recently built `ConfigOption` snapshot.
    pub(crate) fn current_options(&self) -> Vec<ConfigOption> {
        self.last_emitted.clone()
    }

    /// Switches to a new conversation's transcript observer after `/clear` or `/resume`, returning
    /// the refreshed `ConfigOption` snapshot to emit with the reopened conversation.
    pub(crate) fn switch_transcript(
        &mut self,
        next_transcript: Arc<Mutex<TranscriptSettingsState>>,
    ) -> Vec<ConfigOption> {
        self.transcript_state = next_transcript;
        let (rev, obs) = self
            .transcript_state
            .lock()
            .map(|g| (g.revision, g.observed.clone()))
            .unwrap_or_default();
        self.last_transcript_rev = rev;
        if let Some(model) = obs.model {
            self.effective.model = Some(model);
            self.effective.effort = None;
        }
        if let Some(mode) = obs.agent_mode {
            self.effective.agent_mode = Some(mode);
        }
        let catalog = resolve_agy_model_catalog(&self.argv, self.allow_live_probe);
        let next = build_agy_config_options(&self.effective, &catalog);
        self.last_emitted.clone_from(&next);
        next
    }

    /// Checks all three sources for live changes; returns `Some(options)` only when the emitted
    /// `Vec<ConfigOption>` actually changed.
    pub(crate) fn poll_update(&mut self) -> Option<Vec<ConfigOption>> {
        let mut source_changed = false;

        // 1. Transcript updates (`PLANNER_RESPONSE.model`, `<USER_SETTINGS_CHANGE>`).
        if let Ok(guard) = self.transcript_state.lock()
            && guard.revision != self.last_transcript_rev
        {
            self.last_transcript_rev = guard.revision;
            if let Some(model) = guard.observed.model.clone() {
                self.effective.model = Some(model);
                self.effective.effort = None;
                source_changed = true;
            }
            if let Some(mode) = guard.observed.agent_mode.clone() {
                self.effective.agent_mode = Some(mode);
                source_changed = true;
            }
        }

        // 2. Per-process `log/cli-*.log` incremental tail.
        if self.log_tailer.refresh(self.pid, &self.agy_home) {
            if let Some(model) = self.log_tailer.observed.model.clone() {
                self.effective.model = Some(model);
                self.effective.effort = self.log_tailer.observed.effort.clone();
                source_changed = true;
            } else if let Some(effort) = self.log_tailer.observed.effort.clone() {
                self.effective.effort = Some(effort);
                source_changed = true;
            }
            if let Some(mode) = self.log_tailer.observed.agent_mode.clone() {
                self.effective.agent_mode = Some(mode);
                source_changed = true;
            }
        }

        // 3. `<agy_home>/settings.json` changes (e.g. `agy` persisted a `/model` or `/settings` change).
        let settings_path = self.agy_home.join("settings.json");
        let next_fp = file_fingerprint(&settings_path);
        if next_fp != self.settings_fp {
            self.settings_fp = next_fp;
            let next_settings = read_settings_json(&self.agy_home);
            if next_settings.model != self.settings_state.model
                && let Some(model) = next_settings.model.clone()
            {
                self.effective.model = Some(model);
                self.effective.effort = None;
                source_changed = true;
            }
            if next_settings.agent_mode != self.settings_state.agent_mode
                && let Some(mode) = next_settings.agent_mode.clone()
            {
                self.effective.agent_mode = Some(mode);
                source_changed = true;
            }
            self.settings_state = next_settings;
        }

        if !source_changed {
            return None;
        }

        let catalog = resolve_agy_model_catalog(&self.argv, self.allow_live_probe);
        let next = build_agy_config_options(&self.effective, &catalog);
        if next == self.last_emitted {
            return None;
        }
        self.last_emitted.clone_from(&next);
        Some(next)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture_dir() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/conversations/agy/1.5.32")
    }

    #[test]
    fn parses_recorded_settings_json_cli_log_and_models_fixtures() {
        let settings_raw = fs::read_to_string(fixture_dir().join("settings.json")).unwrap();
        let settings = parse_settings_json_str(&settings_raw);
        assert_eq!(settings.model.as_deref(), Some("Gemini 4 Neon (High)"));
        assert_eq!(settings.agent_mode.as_deref(), Some("accept-edits"));

        let log_raw = fs::read_to_string(fixture_dir().join("cli.log")).unwrap();
        let mut from_log = AgyObservedSettings::default();
        for line in log_raw.lines() {
            parse_agy_log_line(line, &mut from_log);
        }
        assert_eq!(from_log.model.as_deref(), Some("Gemini 4 Neon (High)"));
        assert_eq!(from_log.agent_mode.as_deref(), Some("accept-edits"));

        let models_raw = fs::read_to_string(fixture_dir().join("models.txt")).unwrap();
        let with_spinner = format!("\r⠋ Fetching available models...\r{models_raw}");
        let models = parse_agy_models_output(&with_spinner);
        assert_eq!(models.len(), 20);
        assert_eq!(models[0].value, "gemini-4-neon-high");
        assert_eq!(models[0].name, "Gemini 4 Neon (High)");
        assert_eq!(models[19].value, "claude-sonnet-5-5-high");
        assert_eq!(models[19].name, "Claude Sonnet 5.5 (High)");
    }

    #[test]
    fn builds_model_and_effort_options_and_omits_effort_for_non_effort_models() {
        let catalog = baseline_agy_models();

        let neon = build_agy_config_options(
            &AgyObservedSettings {
                model: Some("Gemini 4 Neon (High)".to_owned()),
                effort: None,
                agent_mode: Some("accept-edits".to_owned()),
            },
            &catalog,
        );
        assert_eq!(neon.len(), 2);
        assert_eq!(neon[0].id, "model");
        assert_eq!(neon[0].value, "gemini-4-neon-high");
        assert_eq!(neon[0].label, None);
        assert_eq!(neon[1].id, "effort");
        assert_eq!(neon[1].value, "high");
        let neon_efforts: Vec<&str> = neon[1].choices.iter().map(|c| c.value.as_str()).collect();
        assert_eq!(neon_efforts, vec!["low", "medium", "high", "xhigh"]);

        let orch = build_agy_config_options(
            &AgyObservedSettings {
                model: Some("Orchestrator (Neon)".to_owned()),
                effort: None,
                agent_mode: None,
            },
            &catalog,
        );
        assert_eq!(orch.len(), 1);
        assert_eq!(orch[0].id, "model");
        assert_eq!(orch[0].value, "gemini-pro-orchestrator-neon");

        let unlisted = build_agy_config_options(
            &AgyObservedSettings {
                model: Some("gemini-3-pro-high".to_owned()),
                effort: None,
                agent_mode: None,
            },
            &catalog,
        );
        assert_eq!(unlisted.len(), 2);
        assert_eq!(unlisted[0].value, "gemini-3-pro-high");
        assert_eq!(unlisted[0].label.as_deref(), Some("Gemini 3 Pro (High)"));
        assert_eq!(unlisted[1].value, "high");

        assert_eq!(
            build_agy_config_options(&AgyObservedSettings::default(), &catalog),
            Vec::<ConfigOption>::new()
        );
    }

    #[test]
    fn parses_transcript_user_settings_change_notes() {
        let mut state = TranscriptSettingsState::default();
        state.record_user_settings_change(
            "<USER_REQUEST>\nhi\n</USER_REQUEST>\n<USER_SETTINGS_CHANGE>\nThe user changed setting `Model Selection` from None to Gemini 4 Neon (High). No need to comment.\n</USER_SETTINGS_CHANGE>",
        );
        assert_eq!(
            state.observed.model.as_deref(),
            Some("Gemini 4 Neon (High)")
        );
        assert_eq!(state.revision, 1);

        state.record_user_settings_change(
            "<USER_SETTINGS_CHANGE>\nAgent mode: fast.\n</USER_SETTINGS_CHANGE>",
        );
        assert_eq!(state.observed.agent_mode.as_deref(), Some("fast"));
        assert_eq!(state.revision, 2);
    }

    #[test]
    fn maps_valid_setting_commands_and_rejects_unsafe_or_unsupported_values() {
        assert_eq!(
            agy_setting_command("model", "claude-sonnet-5-5-medium").as_deref(),
            Some("/model claude-sonnet-5-5-medium")
        );
        assert_eq!(
            agy_setting_command("model", "default").as_deref(),
            Some("/model default")
        );
        assert_eq!(
            agy_setting_command("effort", "low").as_deref(),
            Some("/effort low")
        );
        assert_eq!(agy_setting_command("mode", "plan"), None);
        assert_eq!(agy_setting_command("model", "bad model\nrm -rf"), None);
        assert_eq!(agy_setting_command("model", ""), None);
        assert_eq!(agy_setting_command("effort", "turbo"), None);
    }
}
