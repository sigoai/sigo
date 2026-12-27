//! Reads each coding plan's Model and Thinking choices (decision 0137), matching
//! `apps/host-daemon/src/coding-plan-choices.ts` and
//! `contexts/conversations/src/server/{claude-settings,codex-settings}.ts`.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use serde_json::Value;

use super::catalog::{CODING_PLAN_DEFAULT_MODEL_ID, is_valid_effort};

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct CodingPlanChoice {
    pub value: String,
    pub name: String,
    pub description: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct CodingPlanModelChoice {
    pub value: String,
    pub name: String,
    pub description: String,
    pub efforts: Option<Vec<CodingPlanChoice>>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct CodingPlanChoices {
    pub coding_plan: String,
    pub models: Vec<CodingPlanModelChoice>,
    pub efforts: Vec<CodingPlanChoice>,
}

const MAX_CLAUDE_EXTRA_MODELS: usize = 50;
const MAX_CODEX_CATALOG_MODELS: usize = 200;
const MAX_CHOICES_MODELS: usize = 64;
const MAX_CHOICES_EFFORTS: usize = 20;

const CLAUDE_BASE_MODELS: &[(&str, &str, &str)] = &[
    ("opus", "Opus", "Most capable for ambitious work"),
    ("sonnet", "Sonnet", "Most efficient for everyday tasks"),
    ("haiku", "Haiku", "Fastest for quick answers"),
];

const CLAUDE_EFFORTS: &[(&str, &str, &str)] = &[
    (
        "low",
        "Low",
        "Quick, straightforward implementation with minimal overhead",
    ),
    (
        "medium",
        "Medium",
        "Balanced approach with standard implementation and testing",
    ),
    (
        "high",
        "High",
        "Comprehensive implementation with extensive testing and documentation",
    ),
    (
        "xhigh",
        "Extra high",
        "Deeper reasoning than high, just below max",
    ),
    ("max", "Max", "Maximum capability with deepest reasoning"),
];

const ANTIGRAVITY_EFFORTS: &[(&str, &str)] = &[
    ("none", "None"),
    ("low", "Low"),
    ("medium", "Medium"),
    ("high", "High"),
    ("xhigh", "Extra high"),
    ("max", "Max"),
];

/// Reads coding plan Model and Thinking choices from the local Claude and Codex config homes.
pub(crate) fn read_coding_plan_choices() -> Vec<CodingPlanChoices> {
    let claude_home = default_claude_home();
    let codex_home = default_codex_home();
    read_coding_plan_choices_from(&claude_home, &codex_home)
}

/// Reads coding plan choices from explicit Claude and Codex directories (deterministic for tests).
pub(crate) fn read_coding_plan_choices_from(
    claude_home: &Path,
    codex_home: &Path,
) -> Vec<CodingPlanChoices> {
    vec![
        read_claude_choices(claude_home),
        read_codex_choices(codex_home),
        antigravity_choices(),
    ]
}

fn home_dir() -> PathBuf {
    std::env::var_os("HOME")
        .filter(|v| !v.is_empty())
        .map_or_else(|| PathBuf::from("."), PathBuf::from)
}

fn default_claude_home() -> PathBuf {
    if let Some(dir) = std::env::var_os("CLAUDE_CONFIG_DIR").filter(|v| !v.is_empty()) {
        return PathBuf::from(dir);
    }
    home_dir().join(".claude")
}

fn default_codex_home() -> PathBuf {
    if let Some(dir) = std::env::var_os("CODEX_HOME").filter(|v| !v.is_empty()) {
        return PathBuf::from(dir);
    }
    home_dir().join(".codex")
}

fn claude_json_path(claude_home: &Path) -> PathBuf {
    if claude_home.file_name() == Some(OsStr::new(".claude"))
        && let Some(parent) = claude_home.parent()
    {
        return parent.join(".claude.json");
    }
    claude_home.join(".claude.json")
}

fn read_claude_choices(claude_home: &Path) -> CodingPlanChoices {
    let mut models: Vec<CodingPlanModelChoice> = CLAUDE_BASE_MODELS
        .iter()
        .map(|&(value, name, description)| CodingPlanModelChoice {
            value: value.to_owned(),
            name: name.to_owned(),
            description: description.to_owned(),
            efforts: None,
        })
        .collect();

    for extra in read_claude_extra_models(claude_home) {
        if extra.value == CODING_PLAN_DEFAULT_MODEL_ID {
            continue;
        }
        if models.len() >= MAX_CHOICES_MODELS {
            break;
        }
        models.push(extra);
    }

    let efforts = CLAUDE_EFFORTS
        .iter()
        .map(|&(value, name, description)| CodingPlanChoice {
            value: value.to_owned(),
            name: name.to_owned(),
            description: description.to_owned(),
        })
        .collect();

    CodingPlanChoices {
        coding_plan: "claude-code".to_owned(),
        models,
        efforts,
    }
}

fn read_claude_extra_models(claude_home: &Path) -> Vec<CodingPlanModelChoice> {
    let Ok(raw) = std::fs::read_to_string(claude_json_path(claude_home)) else {
        return Vec::new();
    };
    let Ok(parsed) = serde_json::from_str::<Value>(&raw) else {
        return Vec::new();
    };
    let Some(items) = parsed
        .get("additionalModelOptionsCache")
        .and_then(Value::as_array)
    else {
        return Vec::new();
    };
    if items.len() > MAX_CLAUDE_EXTRA_MODELS {
        return Vec::new();
    }

    let mut out = Vec::with_capacity(items.len());
    for item in items {
        let Some(obj) = item.as_object() else {
            return Vec::new();
        };
        let Some(value) = obj.get("value").and_then(Value::as_str) else {
            return Vec::new();
        };
        let Some(label) = obj.get("label").and_then(Value::as_str) else {
            return Vec::new();
        };
        if value.is_empty() || value.len() > 256 || label.is_empty() || label.len() > 256 {
            return Vec::new();
        }
        let description = match obj.get("description") {
            None | Some(Value::Null) => String::new(),
            Some(Value::String(s)) if s.len() <= 300 => s
                .rsplit(" · ")
                .next()
                .map(str::trim)
                .filter(|part| !part.is_empty())
                .unwrap_or_default()
                .to_owned(),
            Some(_) => return Vec::new(),
        };
        out.push(CodingPlanModelChoice {
            value: value.to_owned(),
            name: label.to_owned(),
            description,
            efforts: None,
        });
    }
    out
}

#[derive(Debug, Clone)]
struct ParsedCodexModel {
    slug: String,
    display_name: Option<String>,
    description: Option<String>,
    visibility: Option<String>,
    priority: f64,
    supported_reasoning_levels: Vec<CodingPlanChoice>,
}

fn is_valid_codex_slug(slug: &str) -> bool {
    !slug.is_empty()
        && slug.len() <= 128
        && slug
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b':' | b'-'))
}

fn parse_codex_catalog(codex_home: &Path) -> Vec<ParsedCodexModel> {
    let Ok(raw) = std::fs::read_to_string(codex_home.join("models_cache.json")) else {
        return Vec::new();
    };
    let Ok(parsed) = serde_json::from_str::<Value>(&raw) else {
        return Vec::new();
    };
    let Some(items) = parsed.get("models").and_then(Value::as_array) else {
        return Vec::new();
    };
    if items.len() > MAX_CODEX_CATALOG_MODELS {
        return Vec::new();
    }

    let mut models = Vec::with_capacity(items.len());
    for item in items {
        let Some(obj) = item.as_object() else {
            return Vec::new();
        };
        let Some(slug) = obj.get("slug").and_then(Value::as_str) else {
            return Vec::new();
        };
        if !is_valid_codex_slug(slug) {
            return Vec::new();
        }
        let display_name = match obj.get("display_name") {
            None => None,
            Some(Value::String(s)) if !s.is_empty() && s.len() <= 128 => Some(s.clone()),
            Some(_) => return Vec::new(),
        };
        let description = match obj.get("description") {
            None => None,
            Some(Value::String(s)) if s.len() <= 300 => Some(s.clone()),
            Some(_) => return Vec::new(),
        };
        let visibility = match obj.get("visibility") {
            None => None,
            Some(Value::String(s)) => Some(s.clone()),
            Some(_) => return Vec::new(),
        };
        let priority = match obj.get("priority") {
            None => 0.0,
            Some(v) => match v.as_f64() {
                Some(n) if n.is_finite() => n,
                _ => return Vec::new(),
            },
        };
        if let Some(default_level) = obj.get("default_reasoning_level") {
            let Some(level_str) = default_level.as_str() else {
                return Vec::new();
            };
            if !is_valid_effort(level_str) {
                return Vec::new();
            }
        }
        let mut levels = Vec::new();
        if let Some(raw_levels) = obj.get("supported_reasoning_levels") {
            let Some(arr) = raw_levels.as_array() else {
                return Vec::new();
            };
            if arr.len() > MAX_CHOICES_EFFORTS {
                return Vec::new();
            }
            for entry in arr {
                let Some(entry_obj) = entry.as_object() else {
                    return Vec::new();
                };
                let Some(effort) = entry_obj.get("effort").and_then(Value::as_str) else {
                    return Vec::new();
                };
                if !is_valid_effort(effort) {
                    return Vec::new();
                }
                let level_desc = match entry_obj.get("description") {
                    None => String::new(),
                    Some(Value::String(s)) if s.len() <= 300 => s.clone(),
                    Some(_) => return Vec::new(),
                };
                levels.push(CodingPlanChoice {
                    value: effort.to_owned(),
                    name: effort.to_owned(),
                    description: level_desc,
                });
            }
        }

        models.push(ParsedCodexModel {
            slug: slug.to_owned(),
            display_name,
            description,
            visibility,
            priority,
            supported_reasoning_levels: levels,
        });
    }
    models
}

fn read_codex_choices(codex_home: &Path) -> CodingPlanChoices {
    let mut listed: Vec<ParsedCodexModel> = parse_codex_catalog(codex_home)
        .into_iter()
        .filter(|m| m.visibility.as_deref() == Some("list"))
        .collect();
    listed.sort_by(|left, right| left.priority.total_cmp(&right.priority));
    listed.truncate(MAX_CHOICES_MODELS);

    let shared_efforts = if let Some(first) = listed.first() {
        first
            .supported_reasoning_levels
            .iter()
            .filter(|candidate| {
                listed.iter().all(|model| {
                    model
                        .supported_reasoning_levels
                        .iter()
                        .any(|level| level.value == candidate.value)
                })
            })
            .cloned()
            .collect()
    } else {
        Vec::new()
    };

    let models = listed
        .into_iter()
        .map(|model| CodingPlanModelChoice {
            name: model.display_name.unwrap_or_else(|| model.slug.clone()),
            value: model.slug,
            description: model.description.unwrap_or_default(),
            efforts: Some(model.supported_reasoning_levels),
        })
        .collect();

    CodingPlanChoices {
        coding_plan: "codex".to_owned(),
        models,
        efforts: shared_efforts,
    }
}

fn antigravity_choices() -> CodingPlanChoices {
    CodingPlanChoices {
        coding_plan: "antigravity".to_owned(),
        models: Vec::new(),
        efforts: ANTIGRAVITY_EFFORTS
            .iter()
            .map(|&(value, name)| CodingPlanChoice {
                value: value.to_owned(),
                name: name.to_owned(),
                description: String::new(),
            })
            .collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    struct TempDir(PathBuf);
    impl TempDir {
        fn new(prefix: &str) -> Self {
            let path = std::env::temp_dir().join(format!("{prefix}-{}", Uuid::new_v4()));
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }
        fn path(&self) -> &Path {
            &self.0
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn reads_claude_codex_and_antigravity_choices() {
        let claude_dir = TempDir::new("sigo-claude-choices");
        let codex_dir = TempDir::new("sigo-codex-choices");

        std::fs::write(
            claude_dir.path().join(".claude.json"),
            serde_json::json!({
                "additionalModelOptionsCache": [
                    {
                        "value": "claude-fable-5-2[1m]",
                        "label": "Fable",
                        "description": "Fable 5.2 · Most capable for long work"
                    },
                    {
                        "value": "default",
                        "label": "Default"
                    }
                ]
            })
            .to_string(),
        )
        .unwrap();

        std::fs::write(
            codex_dir.path().join("models_cache.json"),
            serde_json::json!({
                "models": [
                    {
                        "slug": "gpt-b",
                        "visibility": "list",
                        "priority": 2,
                        "supported_reasoning_levels": [
                            { "effort": "low", "description": "low effort" }
                        ]
                    },
                    {
                        "slug": "hidden",
                        "visibility": "hide",
                        "priority": 0
                    },
                    {
                        "slug": "gpt-a",
                        "display_name": "GPT A",
                        "visibility": "list",
                        "priority": 1,
                        "supported_reasoning_levels": [
                            { "effort": "low", "description": "low effort" },
                            { "effort": "high", "description": "high effort" }
                        ]
                    }
                ]
            })
            .to_string(),
        )
        .unwrap();

        let choices = read_coding_plan_choices_from(claude_dir.path(), codex_dir.path());
        assert_eq!(choices.len(), 3);

        let claude = &choices.first().unwrap();
        assert_eq!(claude.coding_plan, "claude-code");
        let claude_model_values: Vec<&str> =
            claude.models.iter().map(|m| m.value.as_str()).collect();
        assert_eq!(
            claude_model_values,
            vec!["opus", "sonnet", "haiku", "claude-fable-5-2[1m]"]
        );
        assert_eq!(
            claude.models.get(3).unwrap().description,
            "Most capable for long work"
        );
        assert!(claude.models.iter().all(|m| m.efforts.is_none()));
        let claude_efforts: Vec<&str> = claude.efforts.iter().map(|e| e.value.as_str()).collect();
        assert_eq!(
            claude_efforts,
            vec!["low", "medium", "high", "xhigh", "max"]
        );

        let codex = &choices.get(1).unwrap();
        assert_eq!(codex.coding_plan, "codex");
        assert_eq!(codex.models.len(), 2);
        assert_eq!(codex.models.first().unwrap().name, "GPT A");
        assert!(codex.models.first().unwrap().efforts.is_some());
        assert_eq!(
            codex
                .models
                .first()
                .unwrap()
                .efforts
                .as_ref()
                .unwrap()
                .iter()
                .map(|e| e.value.as_str())
                .collect::<Vec<_>>(),
            vec!["low", "high"]
        );
        assert_eq!(codex.models.get(1).unwrap().name, "gpt-b");
        assert_eq!(
            codex
                .efforts
                .iter()
                .map(|e| e.value.as_str())
                .collect::<Vec<_>>(),
            vec!["low"]
        );

        let agy = &choices.get(2).unwrap();
        assert_eq!(agy.coding_plan, "antigravity");
        assert_eq!(agy.models, Vec::<CodingPlanModelChoice>::new());
        assert_eq!(
            agy.efforts
                .iter()
                .map(|e| e.value.as_str())
                .collect::<Vec<_>>(),
            vec!["none", "low", "medium", "high", "xhigh", "max"]
        );
    }

    #[test]
    fn claude_dot_claude_dir_reads_sibling_dot_claude_json() {
        let root = TempDir::new("sigo-claude-sibling");
        let dot_claude = root.path().join(".claude");
        std::fs::create_dir_all(&dot_claude).unwrap();
        std::fs::write(
            root.path().join(".claude.json"),
            r#"{"additionalModelOptionsCache":[{"value":"custom-1","label":"Custom 1"}]}"#,
        )
        .unwrap();

        let choices = read_coding_plan_choices_from(&dot_claude, root.path());
        assert!(
            choices
                .first()
                .unwrap()
                .models
                .iter()
                .any(|m| m.value == "custom-1")
        );
    }
}
