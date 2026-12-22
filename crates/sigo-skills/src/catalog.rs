//! Bounded `SkillCatalog` projection for Bot system prompts (SIGO-375, SIGO-868).
//!
//! Mirrors `contexts/skills/src/domain/catalog.ts`.

use sigo_protocol::skills::v1::{SkillCatalogEntry, SkillCatalogSnapshot, SkillSummary};

use crate::model::estimate_tokens;

/// Default token budget for the compact `SkillCatalog` projected into Bot prompts.
pub(crate) const DEFAULT_SKILL_CATALOG_MAX_TOKENS: u32 = 1200;

/// Default entry cap for the compact `SkillCatalog` projected into Bot prompts.
pub(crate) const DEFAULT_SKILL_CATALOG_MAX_ENTRIES: usize = 32;

fn sanitize_catalog_line(text: &str, max_chars: usize) -> String {
    let collapsed = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let char_count = collapsed.chars().count();
    if char_count <= max_chars {
        return collapsed;
    }
    let keep = max_chars.saturating_sub(1).max(1);
    let mut out: String = collapsed.chars().take(keep).collect();
    out.push('…');
    out
}

fn source_order(source_kind: &str) -> u8 {
    match source_kind {
        "official" => 0,
        "user" => 1,
        "tainted_turn" => 2,
        "imported" => 3,
        "checkout" => 4,
        _ => 5,
    }
}

/// Determines whether a skill is eligible to enter a Bot's `SkillCatalog`:
/// - Must be enabled globally and enabled for the target Bot.
/// - Any tainted skill (imported or saved from a tainted turn) MUST have a
///   `user_authored_description` before it can enter `SkillCatalog`.
#[expect(
    clippy::fn_params_excessive_bools,
    reason = "four independent persisted skill flags; this function is the one place that combines them"
)]
pub(crate) fn is_skill_catalog_eligible(
    enabled: bool,
    enabled_for_bot: bool,
    tainted: bool,
    user_authored_description: bool,
) -> bool {
    if !enabled || !enabled_for_bot {
        return false;
    }
    if tainted && !user_authored_description {
        return false;
    }
    true
}

/// Projects enabled skills into a compact, token-bounded `SkillCatalog` prompt section
/// for progressive on-demand loading via `read_skill` (or `/` slash invocation).
pub(crate) fn build_skill_catalog(
    skills: &[SkillSummary],
    max_tokens: Option<u32>,
    max_entries: Option<usize>,
) -> SkillCatalogSnapshot {
    let max_tokens = max_tokens
        .unwrap_or(DEFAULT_SKILL_CATALOG_MAX_TOKENS)
        .max(128);
    let max_entries = max_entries
        .unwrap_or(DEFAULT_SKILL_CATALOG_MAX_ENTRIES)
        .max(1);

    let mut excluded_tainted_count = 0u32;
    let mut eligible: Vec<&SkillSummary> = Vec::new();

    for skill in skills {
        if !skill.enabled || !skill.enabled_for_bot {
            continue;
        }
        if skill.tainted && !skill.user_authored_description {
            excluded_tainted_count += 1;
            continue;
        }
        eligible.push(skill);
    }

    eligible.sort_by(|a, b| {
        source_order(&a.source_kind)
            .cmp(&source_order(&b.source_kind))
            .then_with(|| a.slug.cmp(&b.slug))
    });

    let mut lines: Vec<String> = vec![
        "Available skills (load full instructions on demand with `read_skill` or invoke with `/<slug>`):"
            .to_owned(),
    ];
    let mut entries: Vec<SkillCatalogEntry> = Vec::new();
    let mut truncated_count = 0u32;

    for skill in eligible {
        if entries.len() >= max_entries {
            truncated_count += 1;
            continue;
        }
        let clean_desc = sanitize_catalog_line(&skill.description, 180);
        let trust_note = if skill.tainted {
            " [untrusted]"
        } else if skill.read_only {
            " [read-only]"
        } else {
            ""
        };
        let line = format!(
            "- /{} ({}{}): {}",
            skill.slug, skill.name, trust_note, clean_desc
        );
        let mut candidate_lines = lines.clone();
        candidate_lines.push(line.clone());
        let candidate_prompt = candidate_lines.join("\n");
        if !entries.is_empty() && estimate_tokens(&candidate_prompt) > max_tokens as usize {
            truncated_count += 1;
            continue;
        }
        lines.push(line);
        entries.push(SkillCatalogEntry {
            id: skill.id.clone(),
            slug: skill.slug.clone(),
            name: skill.name.clone(),
            description: clean_desc,
            source_kind: skill.source_kind.clone(),
            tainted: skill.tainted,
            read_only: skill.read_only,
        });
    }

    if truncated_count > 0 {
        let noun = if truncated_count == 1 {
            "skill"
        } else {
            "skills"
        };
        lines.push(format!(
            "... ({truncated_count} additional enabled {noun} omitted to respect catalog budget)"
        ));
    }

    let prompt_text = if entries.is_empty() {
        String::new()
    } else {
        lines.join("\n")
    };
    let estimated_tokens = if prompt_text.is_empty() {
        0
    } else {
        u32::try_from(estimate_tokens(&prompt_text)).unwrap_or(u32::MAX)
    };

    SkillCatalogSnapshot {
        entries,
        excluded_tainted_count,
        truncated_count,
        estimated_tokens,
        max_tokens,
        prompt_text,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_summary(
        slug: &str,
        source_kind: &str,
        tainted: bool,
        user_authored: bool,
    ) -> SkillSummary {
        SkillSummary {
            id: format!("skill_{slug}"),
            slug: slug.to_owned(),
            name: slug.to_owned(),
            description: format!("Description for {slug}"),
            user_authored_description: user_authored,
            source_kind: source_kind.to_owned(),
            trust_status: if tainted { "untrusted" } else { "trusted" }.to_owned(),
            tainted,
            taint_source: tainted.then(|| "import:manual".to_owned()),
            official_version: None,
            forked_from_official_slug: None,
            enabled: true,
            enabled_for_bot: true,
            in_catalog: is_skill_catalog_eligible(true, true, tainted, user_authored),
            active_version_id: Some("skv_1".to_owned()),
            active_version_number: 1,
            version_count: 1,
            reference_count: 0,
            read_only: source_kind == "official" || source_kind == "checkout",
            checkout_path: None,
            created_at: 1,
            updated_at: 1,
        }
    }

    #[test]
    fn excludes_tainted_without_user_description_and_orders_deterministically() {
        let skills = vec![
            make_summary("repo-helper", "checkout", false, true),
            make_summary("vendor-untrusted", "imported", true, false),
            make_summary("custom-skill", "user", false, true),
            make_summary("issue-to-pr", "official", false, true),
            make_summary("vendor-reviewed", "imported", true, true),
        ];
        let snap = build_skill_catalog(&skills, None, None);
        assert_eq!(snap.excluded_tainted_count, 1);
        assert_eq!(snap.truncated_count, 0);
        let slugs: Vec<&str> = snap.entries.iter().map(|e| e.slug.as_str()).collect();
        assert_eq!(
            slugs,
            vec![
                "issue-to-pr",
                "custom-skill",
                "vendor-reviewed",
                "repo-helper"
            ]
        );
        assert!(snap.prompt_text.contains("[untrusted]"));
        assert!(snap.prompt_text.contains("[read-only]"));
    }
}
