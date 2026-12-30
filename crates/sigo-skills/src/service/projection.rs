use super::{
    BotSkillBindingRow, CheckoutSkillRecord, HashMap, MAX_SKILL_FILE_BYTES,
    MAX_SKILL_REFERENCE_FILES, OfficialSkillDef, SkillDetail, SkillError, SkillReferenceFile,
    SkillSummary, SkillVersion, StoredSkillRow, is_safe_relative_reference_path,
    is_skill_catalog_eligible,
};
use sigo_types::id::SkillId;

// A proposal opts out of the usual global defaults, including Skills added later.
// This policy travels with the Bot's other bindings on migration.
pub(super) const STORED_SKILLS_DEFAULT: &str = "skill:*";

pub(super) fn validate_references(references: &[SkillReferenceFile]) -> Result<(), SkillError> {
    if references.len() > MAX_SKILL_REFERENCE_FILES {
        return Err(SkillError::InvalidRequest(format!(
            "Skill cannot contain more than {MAX_SKILL_REFERENCE_FILES} reference files."
        )));
    }
    for reference in references {
        if !is_safe_relative_reference_path(reference.path.trim()) {
            return Err(SkillError::InvalidRequest(format!(
                "Reference path \"{}\" must be a safe relative text file.",
                reference.path
            )));
        }
        if reference.content.len() > MAX_SKILL_FILE_BYTES {
            return Err(SkillError::InvalidRequest(format!(
                "Reference file \"{}\" exceeds 128 KiB limit.",
                reference.path
            )));
        }
    }
    Ok(())
}

pub(super) fn binding_map_for(bindings: &[BotSkillBindingRow]) -> HashMap<String, bool> {
    bindings
        .iter()
        .map(|row| (row.skill_ref.clone(), row.enabled))
        .collect()
}

pub(super) fn to_official_summary(
    def: &OfficialSkillDef,
    bot_bindings: Option<&HashMap<String, bool>>,
) -> SkillSummary {
    let enabled_for_bot = match bot_bindings {
        Some(map) => map.get(def.id).copied().unwrap_or(false),
        None => true,
    };
    SkillSummary {
        id: SkillId::from_static(def.id),
        slug: def.slug.to_owned(),
        name: def.name.to_owned(),
        description: def.description.to_owned(),
        user_authored_description: true,
        source_kind: "official".to_owned(),
        tainted: false,
        taint_source: None,
        official_version: Some(def.version.to_owned()),
        forked_from_official_slug: None,
        enabled: true,
        enabled_for_bot,
        in_catalog: is_skill_catalog_eligible(true, enabled_for_bot, false, true),
        active_version_id: None,
        active_version_number: 1,
        version_count: 1,
        reference_count: u32::try_from(def.references.len()).unwrap_or(u32::MAX),
        read_only: true,
        checkout_path: None,
        created_at: 0,
        updated_at: 0,
    }
}

pub(super) fn to_official_detail(
    def: &OfficialSkillDef,
    bot_bindings: Option<&HashMap<String, bool>>,
) -> SkillDetail {
    SkillDetail {
        summary: to_official_summary(def, bot_bindings),
        skill_markdown: def.skill_markdown.to_owned(),
        references: def
            .references
            .iter()
            .map(|r| SkillReferenceFile {
                path: r.path.to_owned(),
                content: r.content.to_owned(),
                sha256: None,
            })
            .collect(),
        versions: Vec::new(),
    }
}

pub(super) fn to_checkout_summary(record: &CheckoutSkillRecord) -> SkillSummary {
    SkillSummary {
        id: record.id.clone(),
        slug: record.slug.clone(),
        name: record.name.clone(),
        description: record.description.clone(),
        user_authored_description: true,
        source_kind: "checkout".to_owned(),
        tainted: false,
        taint_source: None,
        official_version: None,
        forked_from_official_slug: None,
        enabled: true,
        enabled_for_bot: true,
        in_catalog: is_skill_catalog_eligible(true, true, false, true),
        active_version_id: None,
        active_version_number: 1,
        version_count: 1,
        reference_count: u32::try_from(record.references.len()).unwrap_or(u32::MAX),
        read_only: true,
        checkout_path: Some(record.checkout_path.clone()),
        created_at: record.updated_at,
        updated_at: record.updated_at,
    }
}

pub(super) fn to_checkout_detail(record: &CheckoutSkillRecord) -> SkillDetail {
    SkillDetail {
        summary: to_checkout_summary(record),
        skill_markdown: record.skill_markdown.clone(),
        references: record.references.clone(),
        versions: Vec::new(),
    }
}

pub(super) fn to_stored_summary(
    row: &StoredSkillRow,
    versions: &[SkillVersion],
    bot_bindings: Option<&HashMap<String, bool>>,
) -> SkillSummary {
    let active_version = row
        .active_version_id
        .as_ref()
        .and_then(|id| versions.iter().find(|v| &v.id == id))
        .or_else(|| versions.first());
    let ref_key = format!("skill:{}", row.id);
    let enabled_for_bot = match bot_bindings.and_then(|m| m.get(&ref_key).copied()) {
        Some(explicit) => explicit,
        None => bot_bindings
            .and_then(|m| m.get(STORED_SKILLS_DEFAULT).copied())
            .unwrap_or(row.enabled),
    };
    SkillSummary {
        id: row.id.clone(),
        slug: row.slug.clone(),
        name: row.name.clone(),
        description: row.description.clone(),
        user_authored_description: row.user_authored_description,
        source_kind: row.source_kind.clone(),
        tainted: row.tainted,
        taint_source: row.taint_source.clone(),
        official_version: None,
        forked_from_official_slug: row.forked_from_official_slug.clone(),
        enabled: row.enabled,
        enabled_for_bot,
        in_catalog: is_skill_catalog_eligible(
            row.enabled,
            enabled_for_bot,
            row.tainted,
            row.user_authored_description,
        ),
        active_version_id: row.active_version_id.clone(),
        active_version_number: row.active_version_number,
        version_count: u32::try_from(versions.len()).unwrap_or(u32::MAX),
        reference_count: active_version
            .map_or(0, |v| u32::try_from(v.references.len()).unwrap_or(u32::MAX)),
        read_only: false,
        checkout_path: None,
        created_at: row.created_at,
        updated_at: row.updated_at,
    }
}
