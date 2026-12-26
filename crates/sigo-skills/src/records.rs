//! Domain records shared by the Skills catalog, file store and version history.

use sigo_types::id::{SkillId, SkillRevocationId, SkillVersionId, TurnId};

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct SkillReferenceFile {
    pub path: String,
    pub content: String,
    pub sha256: Option<String>,
}

#[derive(Clone, Debug)]
pub(crate) struct SkillVersion {
    pub id: SkillVersionId,
    pub skill_id: SkillId,
    pub version_number: u32,
    pub content_sha256: String,
    pub name: String,
    pub description: String,
    pub user_authored_description: bool,
    pub skill_markdown: String,
    pub references: Vec<SkillReferenceFile>,
    pub source_kind: String,
    pub tainted: bool,
    pub taint_source: Option<String>,
    pub origin_turn_id: Option<TurnId>,
    pub parent_version_id: Option<SkillVersionId>,
    pub derived_from_skill_id: Option<SkillId>,
    pub derived_from_version_id: Option<SkillVersionId>,
    pub created_by: String,
    pub created_at: i64,
    pub revoked_at: Option<i64>,
    pub revocation_id: Option<SkillRevocationId>,
}

#[derive(Clone, Debug)]
#[expect(
    clippy::struct_excessive_bools,
    reason = "Independent persisted and per-Bot flags"
)]
pub(crate) struct SkillSummary {
    pub id: SkillId,
    pub slug: String,
    pub name: String,
    pub description: String,
    pub user_authored_description: bool,
    pub source_kind: String,
    pub tainted: bool,
    pub taint_source: Option<String>,
    pub official_version: Option<String>,
    pub forked_from_official_slug: Option<String>,
    pub enabled: bool,
    pub enabled_for_bot: bool,
    pub in_catalog: bool,
    pub active_version_id: Option<SkillVersionId>,
    pub active_version_number: u32,
    pub version_count: u32,
    pub reference_count: u32,
    pub read_only: bool,
    pub checkout_path: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

pub(crate) struct SkillDetail {
    pub summary: SkillSummary,
    pub skill_markdown: String,
    pub references: Vec<SkillReferenceFile>,
    pub versions: Vec<SkillVersion>,
}

pub(crate) struct SkillCatalogEntry {
    pub id: SkillId,
    pub slug: String,
    pub name: String,
    pub description: String,
    pub source_kind: String,
    pub tainted: bool,
    pub read_only: bool,
}

pub(crate) struct SkillCatalogSnapshot {
    pub entries: Vec<SkillCatalogEntry>,
    pub excluded_tainted_count: u32,
    pub truncated_count: u32,
    pub estimated_tokens: u32,
    pub max_tokens: u32,
    pub prompt_text: String,
}

pub(crate) struct SkillBundle {
    pub format_version: u32,
    pub slug: String,
    pub name: String,
    pub description: String,
    pub skill_markdown: String,
    pub references: Vec<SkillReferenceFile>,
    pub source_kind: Option<String>,
    pub tainted: Option<bool>,
    pub taint_source: Option<String>,
    pub user_authored_description: Option<bool>,
    pub forked_from_official_slug: Option<String>,
}

pub(crate) struct AffectedRevocationSkill {
    pub skill_id: SkillId,
    pub slug: String,
    pub name: String,
    pub current_version_id: SkillVersionId,
    pub current_version_number: u32,
    pub revert_to: Option<(SkillVersionId, u32)>,
    pub depth: u32,
    pub taint_source: Option<String>,
}

impl AffectedRevocationSkill {
    pub(crate) fn action(&self) -> &'static str {
        if self.revert_to.is_some() {
            "revert"
        } else {
            "disable"
        }
    }
}

pub(crate) struct CascadeRevocationPreview {
    pub root_skill_id: SkillId,
    pub root_slug: String,
    pub root_version_id: Option<SkillVersionId>,
    pub affected_skills: Vec<AffectedRevocationSkill>,
    pub total_affected: u32,
}

pub(crate) struct CascadeRevocationResult {
    pub revocation_id: SkillRevocationId,
    pub root_skill_id: SkillId,
    pub root_slug: String,
    pub reverted_count: u32,
    pub disabled_count: u32,
    pub affected_skills: Vec<AffectedRevocationSkill>,
    pub executed_at: i64,
}
