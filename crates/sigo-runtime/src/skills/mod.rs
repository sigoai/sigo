//! Rust Skills domain, SQLite store, SKILL.md disk sync, catalog, and Protobuf service (ADR-0031, ADR-0072, SIGO-868).

pub mod catalog;
pub mod files;
pub mod official;
pub mod service;
pub mod store;

use std::collections::BTreeMap;

use sigo_channel::rpc::{StatusCode, Trailer};
use sigo_protocol::{
    DOMAIN_CODE_CHECKOUT_SKILL_READ_ONLY, DOMAIN_CODE_INVALID_REQUEST, DOMAIN_CODE_INVALID_SKILL,
    DOMAIN_CODE_OFFICIAL_SKILL_READ_ONLY, DOMAIN_CODE_SKILL_NOT_FOUND, DOMAIN_CODE_SLUG_CONFLICT,
};
use thiserror::Error;

pub use catalog::{
    DEFAULT_SKILL_CATALOG_MAX_ENTRIES, DEFAULT_SKILL_CATALOG_MAX_TOKENS, build_skill_catalog,
    is_skill_catalog_eligible,
};
pub use files::{CheckoutSkillRecord, MountedRunSkill, RunSkillMountResult, SkillFileStore};
pub use official::{
    OFFICIAL_SKILLS, OfficialReferenceDef, OfficialSkillDef, find_official_skill,
    get_official_skill, is_official_skill_slug, official_skill_for_preset,
};
pub use service::{
    ExecutedSkillTool, PreprocessedSkillMessage, SkillsServiceState, TurnTaintLineage,
    register_skills_handlers,
};
pub use store::{
    BotSkillBindingRow, CommitSkillVersionInput, CommitSkillVersionResult, SKILLS_SCHEMA_PLAN,
    SkillStore, StoredSkillRow,
};

/// Maximum size in bytes for a single `SKILL.md` or reference text file (128 KiB).
pub const MAX_SKILL_FILE_BYTES: usize = 128 * 1024;

/// Maximum number of relative reference text files per skill directory.
pub const MAX_SKILL_REFERENCE_FILES: usize = 24;

/// Whitelisted text file extensions for skill reference attachments.
pub const ALLOWED_SKILL_REFERENCE_EXTENSIONS: &[&str] =
    &[".md", ".txt", ".json", ".yaml", ".yml", ".toml", ".csv"];

/// Typed domain errors emitted by `SkillsServiceState` and mapped to stable RPC trailers.
#[derive(Debug, Error)]
pub enum SkillError {
    #[error("{0}")]
    NotFound(String),
    #[error("{0}")]
    OfficialReadOnly(String),
    #[error("{0}")]
    CheckoutReadOnly(String),
    #[error("{0}")]
    SlugConflict(String),
    #[error("{0}")]
    InvalidSkill(String),
    #[error("{0}")]
    InvalidRequest(String),
    #[error("storage error: {0}")]
    Store(#[from] sigo_store::StoreError),
    #[error("sqlite error: {0}")]
    Sqlite(#[from] rusqlite::Error),
    #[error("filesystem error: {0}")]
    Io(#[from] std::io::Error),
}

impl SkillError {
    pub fn to_trailer(&self) -> Trailer {
        match self {
            Self::NotFound(msg) => {
                Trailer::error(StatusCode::NotFound, DOMAIN_CODE_SKILL_NOT_FOUND, msg)
            }
            Self::OfficialReadOnly(msg) => Trailer::error(
                StatusCode::AlreadyExists,
                DOMAIN_CODE_OFFICIAL_SKILL_READ_ONLY,
                msg,
            ),
            Self::CheckoutReadOnly(msg) => Trailer::error(
                StatusCode::FailedPrecondition,
                DOMAIN_CODE_CHECKOUT_SKILL_READ_ONLY,
                msg,
            ),
            Self::SlugConflict(msg) => {
                Trailer::error(StatusCode::AlreadyExists, DOMAIN_CODE_SLUG_CONFLICT, msg)
            }
            Self::InvalidSkill(msg) => {
                Trailer::error(StatusCode::InvalidArgument, DOMAIN_CODE_INVALID_SKILL, msg)
            }
            Self::InvalidRequest(msg) => Trailer::error(
                StatusCode::InvalidArgument,
                DOMAIN_CODE_INVALID_REQUEST,
                msg,
            ),
            Self::Store(err) => Trailer::error(StatusCode::Internal, "", err.to_string()),
            Self::Sqlite(err) => Trailer::error(StatusCode::Internal, "", err.to_string()),
            Self::Io(err) => Trailer::error(StatusCode::Internal, "", err.to_string()),
        }
    }
}

/// Validates a canonical lowercase kebab-case skill slug (`^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$`).
pub fn is_valid_skill_slug(slug: &str) -> bool {
    let bytes = slug.as_bytes();
    if bytes.is_empty() || bytes.len() > 64 {
        return false;
    }
    let first = bytes[0];
    let last = bytes[bytes.len() - 1];
    if !first.is_ascii_lowercase() && !first.is_ascii_digit() {
        return false;
    }
    if !last.is_ascii_lowercase() && !last.is_ascii_digit() {
        return false;
    }
    bytes
        .iter()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-')
}

/// Normalizes a candidate name or slug into a safe lowercase kebab-case skill slug.
pub fn normalize_skill_slug(raw: &str) -> String {
    let mut out = String::new();
    let mut last_hyphen = false;
    for ch in raw.trim().chars() {
        let lower = ch.to_ascii_lowercase();
        if lower.is_ascii_lowercase() || lower.is_ascii_digit() {
            out.push(lower);
            last_hyphen = false;
        } else if !last_hyphen && !out.is_empty() {
            out.push('-');
            last_hyphen = true;
        }
    }
    while out.ends_with('-') {
        out.pop();
    }
    if out.len() > 64 {
        out.truncate(64);
        while out.ends_with('-') {
            out.pop();
        }
    }
    out
}

/// Validates that a skill reference file path is a safe relative text path:
/// - POSIX relative path (no leading `/`, no `\`, no `..`, no NUL bytes, no dot-prefixed segments)
/// - Cannot be `SKILL.md` itself
/// - Must end with one of the whitelisted text extensions.
pub fn is_safe_relative_reference_path(file_path: &str) -> bool {
    if file_path.is_empty() || file_path.len() > 240 {
        return false;
    }
    if file_path.contains('\0') || file_path.contains('\\') {
        return false;
    }
    if file_path.starts_with('/') {
        return false;
    }
    let bytes = file_path.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return false;
    }
    let segments: Vec<&str> = file_path.split('/').collect();
    if segments.is_empty() || segments.len() > 6 {
        return false;
    }
    for segment in segments {
        if segment.is_empty() || segment == "." || segment == ".." || segment.starts_with('.') {
            return false;
        }
        if !segment
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
        {
            return false;
        }
    }
    let lower = file_path.to_ascii_lowercase();
    if lower == "skill.md" {
        return false;
    }
    ALLOWED_SKILL_REFERENCE_EXTENSIONS
        .iter()
        .any(|ext| lower.ends_with(ext))
}

/// Parsed YAML frontmatter and body from a `SKILL.md` document.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedSkillMarkdown {
    pub name: Option<String>,
    pub description: Option<String>,
    pub version: Option<String>,
    pub frontmatter: BTreeMap<String, String>,
    pub body: String,
}

/// Hand-written deterministic YAML-style `---` frontmatter parser (zero external crates).
/// Mirrors `parseSkillMarkdown` in `contexts/skills/src/contract/base-schemas.ts`.
pub fn parse_skill_markdown(raw: &str) -> ParsedSkillMarkdown {
    let normalized = raw.replace("\r\n", "\n");
    if !normalized.starts_with("---\n") {
        return ParsedSkillMarkdown {
            name: None,
            description: None,
            version: None,
            frontmatter: BTreeMap::new(),
            body: normalized.trim().to_owned(),
        };
    }
    let Some(rel_end) = normalized[4..].find("\n---") else {
        return ParsedSkillMarkdown {
            name: None,
            description: None,
            version: None,
            frontmatter: BTreeMap::new(),
            body: normalized.trim().to_owned(),
        };
    };
    let end_idx = 4 + rel_end;
    let header_block = &normalized[4..end_idx];
    let after_end = &normalized[end_idx + 4..];
    let body = after_end.trim_start_matches('\n').trim().to_owned();

    let mut frontmatter = BTreeMap::new();
    for raw_line in header_block.split('\n') {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some(colon) = line.find(':') else {
            continue;
        };
        if colon == 0 {
            continue;
        }
        let key = line[..colon].trim().to_ascii_lowercase();
        let mut value = line[colon + 1..].trim();
        if value.len() >= 2
            && ((value.starts_with('"') && value.ends_with('"'))
                || (value.starts_with('\'') && value.ends_with('\'')))
        {
            value = &value[1..value.len() - 1];
        }
        if !key.is_empty() && !value.is_empty() {
            frontmatter.insert(key, value.to_owned());
        }
    }

    ParsedSkillMarkdown {
        name: frontmatter.get("name").cloned(),
        description: frontmatter.get("description").cloned(),
        version: frontmatter.get("version").cloned(),
        frontmatter,
        body,
    }
}

fn escape_frontmatter_value(value: &str) -> String {
    let single_line = value.replace("\r\n", " ").replace('\n', " ");
    let trimmed = single_line.trim();
    let needs_quotes = trimmed.chars().any(|ch| {
        matches!(
            ch,
            ':' | '#'
                | '['
                | ']'
                | '{'
                | '}'
                | '&'
                | '*'
                | '!'
                | '|'
                | '>'
                | '\''
                | '"'
                | '%'
                | '@'
                | '`'
        )
    });
    if needs_quotes {
        serde_json::to_string(trimmed).unwrap_or_else(|_| format!("\"{trimmed}\""))
    } else {
        trimmed.to_owned()
    }
}

/// Formats canonical `SKILL.md` content with standard YAML frontmatter and body.
/// Mirrors `formatSkillMarkdown` in `contexts/skills/src/contract/base-schemas.ts`.
pub fn format_skill_markdown(
    name: &str,
    description: &str,
    body: &str,
    version: Option<&str>,
) -> String {
    let parsed = parse_skill_markdown(body);
    let clean_body = if parsed.body.is_empty() {
        format!("# {name}")
    } else {
        parsed.body
    };
    let mut header_lines = vec![
        "---".to_owned(),
        format!("name: {}", escape_frontmatter_value(name)),
        format!("description: {}", escape_frontmatter_value(description)),
    ];
    if let Some(ver) = version.filter(|v| !v.is_empty()) {
        header_lines.push(format!("version: {}", escape_frontmatter_value(ver)));
    }
    header_lines.push("---".to_owned());
    format!("{}\n\n{}\n", header_lines.join("\n"), clean_body.trim_end())
}

/// Parsed `/` slash invocation extracted from the beginning of a chat message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SlashSkillInvocation {
    pub slug: String,
    pub args: String,
}

/// Detects a leading `/skill-slug [optional prompt]` invocation in a chat message.
/// Mirrors `parseSlashSkillInvocation` in `contexts/skills/src/contract/base-schemas.ts`.
pub fn parse_slash_skill_invocation(message: &str) -> Option<SlashSkillInvocation> {
    let trimmed = message.trim();
    let rest = trimmed.strip_prefix('/')?;
    let split_idx = rest.find(char::is_whitespace).unwrap_or(rest.len());
    let raw_slug = &rest[..split_idx];
    let slug = raw_slug.to_ascii_lowercase();
    if !is_valid_skill_slug(&slug) {
        return None;
    }
    let args = rest[split_idx..].trim().to_owned();
    Some(SlashSkillInvocation { slug, args })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_and_validates_skill_slugs() {
        assert!(is_valid_skill_slug("issue-to-pr"));
        assert!(is_valid_skill_slug("a"));
        assert!(!is_valid_skill_slug(""));
        assert!(!is_valid_skill_slug("-leading"));
        assert!(!is_valid_skill_slug("trailing-"));
        assert!(!is_valid_skill_slug("Upper"));
        assert!(!is_valid_skill_slug("../escape"));
        assert_eq!(
            normalize_skill_slug("  Vendor Playbook! v2  "),
            "vendor-playbook-v2"
        );
    }

    #[test]
    fn rejects_unsafe_reference_paths() {
        assert!(is_safe_relative_reference_path(
            "references/pr-checklist.md"
        ));
        assert!(is_safe_relative_reference_path("notes.txt"));
        assert!(!is_safe_relative_reference_path("SKILL.md"));
        assert!(!is_safe_relative_reference_path("skill.md"));
        assert!(!is_safe_relative_reference_path("../secret.md"));
        assert!(!is_safe_relative_reference_path("/etc/passwd.txt"));
        assert!(!is_safe_relative_reference_path(".hidden/notes.md"));
        assert!(!is_safe_relative_reference_path("bin/run.sh"));
        assert!(!is_safe_relative_reference_path("a\\b.md"));
        assert!(!is_safe_relative_reference_path("C:notes.md"));
    }

    #[test]
    fn parses_and_formats_yaml_frontmatter() {
        let md = format_skill_markdown(
            "Issue -> PR",
            "Handle: edge cases",
            "# Issue -> PR\n\nFollow steps.",
            Some("1.0.0"),
        );
        assert!(md.contains("description: \"Handle: edge cases\""));
        let parsed = parse_skill_markdown(&md);
        assert_eq!(parsed.name.as_deref(), Some("Issue -> PR"));
        assert_eq!(parsed.description.as_deref(), Some("Handle: edge cases"));
        assert_eq!(parsed.version.as_deref(), Some("1.0.0"));
        assert_eq!(parsed.body, "# Issue -> PR\n\nFollow steps.");
    }

    #[test]
    fn parses_slash_skill_invocations() {
        assert_eq!(
            parse_slash_skill_invocation("/issue-to-pr-custom Fix billing webhook"),
            Some(SlashSkillInvocation {
                slug: "issue-to-pr-custom".to_owned(),
                args: "Fix billing webhook".to_owned(),
            })
        );
        assert_eq!(
            parse_slash_skill_invocation("  /Vendor-Playbook  "),
            Some(SlashSkillInvocation {
                slug: "vendor-playbook".to_owned(),
                args: String::new(),
            })
        );
        assert_eq!(parse_slash_skill_invocation("hello /issue-to-pr"), None);
        assert_eq!(parse_slash_skill_invocation("/../escape"), None);
    }
}
