//! Wire presence flags belong to the RPC boundary.

use crate::records as domain;
use sigo_protocol::skills::v1 as wire;
use sigo_types::id::{SkillId, SkillRevocationId, SkillVersionId, TurnId};

use super::{SkillDraft, SkillError, SkillImport, optional_id};

impl From<wire::SkillReferenceFile> for domain::SkillReferenceFile {
    fn from(file: wire::SkillReferenceFile) -> Self {
        Self {
            path: file.path,
            content: file.content,
            sha256: file.sha256,
        }
    }
}

impl TryFrom<wire::SaveSkillRequest> for SkillDraft {
    type Error = SkillError;

    fn try_from(request: wire::SaveSkillRequest) -> Result<Self, SkillError> {
        Ok(Self {
            slug: request.slug,
            name: request.name,
            description: request.description,
            body: request.body,
            references: request.references.into_iter().map(Into::into).collect(),
            user_authored_description: request.user_authored_description,
            bot_id: optional_id(request.bot_id.as_deref())?,
        })
    }
}

impl TryFrom<wire::ImportSkillRequest> for SkillImport {
    type Error = SkillError;

    fn try_from(request: wire::ImportSkillRequest) -> Result<Self, SkillError> {
        Ok(Self {
            slug: request.slug,
            name: request.name,
            description: request.description,
            skill_markdown: request.skill_markdown,
            references: request.references.into_iter().map(Into::into).collect(),
            directory_path: request.directory_path,
            source_label: request.source_label,
            user_authored_description: request.user_authored_description,
            bot_id: optional_id(request.bot_id.as_deref())?,
        })
    }
}

impl From<domain::SkillReferenceFile> for wire::SkillReferenceFile {
    fn from(value: domain::SkillReferenceFile) -> Self {
        Self {
            path: value.path,
            content: value.content,
            sha256: value.sha256,
        }
    }
}

impl From<domain::SkillVersion> for wire::SkillVersionRecord {
    fn from(value: domain::SkillVersion) -> Self {
        Self {
            id: value.id.into_inner(),
            skill_id: value.skill_id.into_inner(),
            version_number: value.version_number,
            content_sha256: value.content_sha256,
            name: value.name,
            description: value.description,
            user_authored_description: value.user_authored_description,
            skill_markdown: value.skill_markdown,
            references: value.references.into_iter().map(Into::into).collect(),
            source_kind: value.source_kind,
            tainted: value.tainted,
            taint_source: value.taint_source,
            origin_turn_id: value.origin_turn_id.map(TurnId::into_inner),
            parent_version_id: value.parent_version_id.map(SkillVersionId::into_inner),
            derived_from_skill_id: value.derived_from_skill_id.map(SkillId::into_inner),
            derived_from_version_id: value
                .derived_from_version_id
                .map(SkillVersionId::into_inner),
            created_by: value.created_by,
            created_at: value.created_at,
            has_revoked_at: value.revoked_at.is_some(),
            revoked_at: value.revoked_at.unwrap_or_default(),
            revocation_id: value.revocation_id.map(SkillRevocationId::into_inner),
        }
    }
}

impl From<domain::SkillSummary> for wire::SkillSummary {
    fn from(value: domain::SkillSummary) -> Self {
        Self {
            id: value.id.into_inner(),
            slug: value.slug,
            name: value.name,
            description: value.description,
            user_authored_description: value.user_authored_description,
            source_kind: value.source_kind,
            trust_status: if value.tainted {
                "untrusted"
            } else {
                "trusted"
            }
            .to_owned(),
            tainted: value.tainted,
            taint_source: value.taint_source,
            official_version: value.official_version,
            forked_from_official_slug: value.forked_from_official_slug,
            enabled: value.enabled,
            enabled_for_bot: value.enabled_for_bot,
            in_catalog: value.in_catalog,
            active_version_id: value.active_version_id.map(SkillVersionId::into_inner),
            active_version_number: value.active_version_number,
            version_count: value.version_count,
            reference_count: value.reference_count,
            read_only: value.read_only,
            checkout_path: value.checkout_path,
            created_at: value.created_at,
            updated_at: value.updated_at,
        }
    }
}

impl From<domain::SkillDetail> for wire::SkillDetail {
    fn from(value: domain::SkillDetail) -> Self {
        Self {
            summary: Some(value.summary.into()),
            skill_markdown: value.skill_markdown,
            references: value.references.into_iter().map(Into::into).collect(),
            versions: value.versions.into_iter().map(Into::into).collect(),
        }
    }
}

impl From<domain::SkillCatalogEntry> for wire::SkillCatalogEntry {
    fn from(value: domain::SkillCatalogEntry) -> Self {
        Self {
            id: value.id.into_inner(),
            slug: value.slug,
            name: value.name,
            description: value.description,
            source_kind: value.source_kind,
            tainted: value.tainted,
            read_only: value.read_only,
        }
    }
}

impl From<domain::SkillCatalogSnapshot> for wire::SkillCatalogSnapshot {
    fn from(value: domain::SkillCatalogSnapshot) -> Self {
        Self {
            entries: value.entries.into_iter().map(Into::into).collect(),
            excluded_tainted_count: value.excluded_tainted_count,
            truncated_count: value.truncated_count,
            estimated_tokens: value.estimated_tokens,
            max_tokens: value.max_tokens,
            prompt_text: value.prompt_text,
        }
    }
}

impl From<domain::SkillBundle> for wire::SkillBundle {
    fn from(value: domain::SkillBundle) -> Self {
        Self {
            format_version: value.format_version,
            slug: value.slug,
            name: value.name,
            description: value.description,
            skill_markdown: value.skill_markdown,
            references: value.references.into_iter().map(Into::into).collect(),
            source_kind: value.source_kind,
            tainted: value.tainted,
            taint_source: value.taint_source,
            user_authored_description: value.user_authored_description,
            forked_from_official_slug: value.forked_from_official_slug,
        }
    }
}

impl From<domain::AffectedRevocationSkill> for wire::AffectedRevocationSkill {
    fn from(value: domain::AffectedRevocationSkill) -> Self {
        let action = value.action().to_owned();
        Self {
            skill_id: value.skill_id.into_inner(),
            slug: value.slug,
            name: value.name,
            current_version_id: value.current_version_id.into_inner(),
            current_version_number: value.current_version_number,
            action,
            revert_to_version_id: value.revert_to.as_ref().map(|(id, _)| id.to_string()),
            revert_to_version_number: value.revert_to.map(|(_, number)| number),
            depth: value.depth,
            taint_source: value.taint_source,
        }
    }
}

impl From<domain::CascadeRevocationPreview> for wire::CascadeRevocationPreview {
    fn from(value: domain::CascadeRevocationPreview) -> Self {
        Self {
            root_skill_id: value.root_skill_id.into_inner(),
            root_slug: value.root_slug,
            root_version_id: value.root_version_id.map(SkillVersionId::into_inner),
            affected_skills: value.affected_skills.into_iter().map(Into::into).collect(),
            total_affected: value.total_affected,
        }
    }
}

impl From<domain::CascadeRevocationResult> for wire::CascadeRevocationResult {
    fn from(value: domain::CascadeRevocationResult) -> Self {
        Self {
            revocation_id: value.revocation_id.into_inner(),
            root_skill_id: value.root_skill_id.into_inner(),
            root_slug: value.root_slug,
            reverted_count: value.reverted_count,
            disabled_count: value.disabled_count,
            affected_skills: value.affected_skills.into_iter().map(Into::into).collect(),
            executed_at: value.executed_at,
        }
    }
}
