use super::{
    AffectedRevocationJson, AffectedRevocationSkill, CascadeRevocationPreview,
    CascadeRevocationResult, Connection, HashMap, HashSet, SkillStore, StoreError, VecDeque,
    get_skill_by_id_conn, get_version_by_id_conn, params, short_id_12,
};
use sigo_types::id::{SkillId, SkillVersionId};

impl SkillStore {
    pub(crate) async fn preview_cascade_revocation(
        &self,
        root_skill_id: &SkillId,
        root_version_id: Option<&SkillVersionId>,
    ) -> Result<Option<CascadeRevocationPreview>, StoreError> {
        let root_skill_id = root_skill_id.clone();
        let root_version_id = root_version_id.map(ToOwned::to_owned);
        self.sqlite
            .read_async(move |conn| {
                Ok(
                    compute_revocation_plan(conn, &root_skill_id, root_version_id.as_ref())?
                        .map(|p| p.preview),
                )
            })
            .await
    }

    pub(crate) async fn execute_cascade_revocation(
        &self,
        root_skill_id: &SkillId,
        root_version_id: Option<&SkillVersionId>,
        reason: &str,
        now_ms: i64,
    ) -> Result<Option<CascadeRevocationResult>, StoreError> {
        let root_skill_id = root_skill_id.clone();
        let root_version_id = root_version_id.map(ToOwned::to_owned);
        let reason = reason.to_owned();
        self.sqlite.write_async(move |conn| {
            let tx = conn.transaction()?;
            let Some(plan) =
                compute_revocation_plan(&tx, &root_skill_id, root_version_id.as_ref())?
            else {
                return Ok(None);
            };
            let revocation_id = format!("rev_{}", short_id_12());
            for version_id in &plan.versions_to_revoke {
                tx.execute(
                    "UPDATE skill_versions SET revoked_at = ?1, revocation_id = ?2 WHERE id = ?3",
                    params![now_ms, revocation_id, version_id.as_str()],
                )?;
            }

            let mut reverted_count = 0u32;
            let mut disabled_count = 0u32;
            for affected in &plan.preview.affected_skills {
                if affected.action == "revert"
                    && let Some(ref revert_id) = affected.revert_to_version_id
                    && let Some(clean_version) = get_version_by_id_conn(&tx, &revert_id.parse().map_err(|err| rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(err)))?)?
                {
                    tx.execute(
                        "UPDATE skill_skills
                         SET name = ?1, description = ?2, user_authored_description = ?3,
                             source_kind = ?4, tainted = ?5, taint_source = ?6,
                             active_version_id = ?7, active_version_number = ?8, updated_at = ?9
                         WHERE id = ?10",
                        params![
                            clean_version.name,
                            clean_version.description,
                            i64::from(clean_version.user_authored_description),
                            clean_version.source_kind,
                            i64::from(clean_version.tainted),
                            clean_version.taint_source.as_deref(),
                            clean_version.id,
                            i64::from(clean_version.version_number),
                            now_ms,
                            affected.skill_id,
                        ],
                    )?;
                    reverted_count += 1;
                    continue;
                }

                tx.execute(
                    "UPDATE skill_skills SET enabled = 0, updated_at = ?1 WHERE id = ?2",
                    params![now_ms, affected.skill_id],
                )?;
                disabled_count += 1;
            }

            let affected_json_items: Vec<AffectedRevocationJson<'_>> = plan
                .preview
                .affected_skills
                .iter()
                .map(|a| AffectedRevocationJson {
                    skill_id: &a.skill_id,
                    slug: &a.slug,
                    name: &a.name,
                    current_version_id: &a.current_version_id,
                    current_version_number: a.current_version_number,
                    action: &a.action,
                    revert_to_version_id: a.revert_to_version_id.as_deref(),
                    revert_to_version_number: a.revert_to_version_number,
                    depth: a.depth,
                    taint_source: a.taint_source.as_deref(),
                })
                .collect();
            let affected_json =
                serde_json::to_string(&affected_json_items).unwrap_or_else(|_| "[]".to_owned());

            tx.execute(
                "INSERT INTO skill_revocations (id, root_skill_id, root_version_id, reason, affected_json, executed_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    revocation_id,
                    plan.preview.root_skill_id,
                    plan.preview.root_version_id.as_deref(),
                    reason,
                    affected_json,
                    now_ms,
                ],
            )?;
            tx.commit()?;

            Ok(Some(CascadeRevocationResult {
                revocation_id,
                root_skill_id: plan.preview.root_skill_id,
                root_slug: plan.preview.root_slug,
                reverted_count,
                disabled_count,
                affected_skills: plan.preview.affected_skills,
                executed_at: now_ms,
            }))
        }).await
    }
}

struct RevocationPlan {
    preview: CascadeRevocationPreview,
    versions_to_revoke: Vec<SkillVersionId>,
}

struct VersionLineage {
    id: SkillVersionId,
    skill_id: SkillId,
    version_number: u32,
    tainted: bool,
    has_revoked_at: bool,
    parent_version_id: Option<SkillVersionId>,
    derived_from_skill_id: Option<SkillId>,
    derived_from_version_id: Option<SkillVersionId>,
}

fn lineage_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<VersionLineage> {
    use sigo_store::{row_id, row_optional_id};
    Ok(VersionLineage {
        id: row_id(row, 0)?,
        skill_id: row_id(row, 1)?,
        version_number: super::saturating_u32(row.get(2)?),
        tainted: row.get::<_, i64>(3)? != 0,
        has_revoked_at: row.get::<_, Option<i64>>(4)?.is_some(),
        parent_version_id: row_optional_id(row, 5)?,
        derived_from_skill_id: row_optional_id(row, 6)?,
        derived_from_version_id: row_optional_id(row, 7)?,
    })
}

fn compute_revocation_plan(
    conn: &Connection,
    root_skill_id: &SkillId,
    root_version_id: Option<&SkillVersionId>,
) -> rusqlite::Result<Option<RevocationPlan>> {
    let Some(root_skill) = get_skill_by_id_conn(conn, root_skill_id)? else {
        return Ok(None);
    };

    let mut stmt = conn.prepare(
        "SELECT id, skill_id, version_number, tainted, revoked_at,
                NULLIF(parent_version_id, ''), NULLIF(derived_from_skill_id, ''),
                NULLIF(derived_from_version_id, '')
         FROM skill_versions ORDER BY version_number ASC",
    )?;
    let all_versions: Vec<VersionLineage> = stmt
        .query_map([], lineage_from_row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    let mut versions_by_skill: HashMap<SkillId, Vec<&VersionLineage>> = HashMap::new();
    for version in &all_versions {
        versions_by_skill
            .entry(version.skill_id.clone())
            .or_default()
            .push(version);
    }

    let mut revoked_version_ids: HashSet<SkillVersionId> = HashSet::new();
    let mut revoked_order: Vec<SkillVersionId> = Vec::new();
    let mut affected_depth: HashMap<SkillId, u32> = HashMap::new();
    let mut queue: VecDeque<(SkillId, SkillVersionId, u32)> = VecDeque::new();

    let empty = Vec::new();
    let root_versions = versions_by_skill.get(root_skill_id).unwrap_or(&empty);
    if let Some(target_ver_id) = root_version_id {
        let Some(target) = root_versions.iter().find(|v| &v.id == target_ver_id) else {
            return Ok(None);
        };
        for v in root_versions {
            if v.version_number >= target.version_number && !v.has_revoked_at {
                if revoked_version_ids.insert(v.id.clone()) {
                    revoked_order.push(v.id.clone());
                }
                queue.push_back((root_skill_id.clone(), v.id.clone(), 0));
            }
        }
    } else {
        let tainted_root: Vec<&VersionLineage> = root_versions
            .iter()
            .copied()
            .filter(|v| v.tainted && !v.has_revoked_at)
            .collect();
        let targets: Vec<&VersionLineage> = if tainted_root.is_empty() {
            root_versions
                .iter()
                .copied()
                .filter(|v| !v.has_revoked_at)
                .collect()
        } else {
            tainted_root
        };
        for v in targets {
            if revoked_version_ids.insert(v.id.clone()) {
                revoked_order.push(v.id.clone());
            }
            queue.push_back((root_skill_id.clone(), v.id.clone(), 0));
        }
    }
    affected_depth.insert(root_skill_id.clone(), 0);

    while let Some((cur_skill_id, cur_version_id, cur_depth)) = queue.pop_front() {
        for candidate in &all_versions {
            if candidate.has_revoked_at || revoked_version_ids.contains(&candidate.id) {
                continue;
            }
            let derived_from_cur_ver = candidate.derived_from_version_id.as_ref()
                == Some(&cur_version_id)
                || candidate.parent_version_id.as_ref() == Some(&cur_version_id);
            let derived_from_cur_skill = candidate.derived_from_skill_id.as_ref()
                == Some(&cur_skill_id)
                && candidate
                    .derived_from_version_id
                    .as_ref()
                    .is_none_or(|dv| revoked_version_ids.contains(dv));
            if !derived_from_cur_ver && !derived_from_cur_skill {
                continue;
            }
            if revoked_version_ids.insert(candidate.id.clone()) {
                revoked_order.push(candidate.id.clone());
            }
            let next_depth = if candidate.skill_id == cur_skill_id {
                cur_depth
            } else {
                cur_depth + 1
            };
            affected_depth
                .entry(candidate.skill_id.clone())
                .and_modify(|d| {
                    if next_depth < *d {
                        *d = next_depth;
                    }
                })
                .or_insert(next_depth);
            queue.push_back((candidate.skill_id.clone(), candidate.id.clone(), next_depth));
        }
    }

    let mut affected_skills = Vec::new();
    for (skill_id, depth) in affected_depth {
        let Some(skill) = get_skill_by_id_conn(conn, &skill_id)? else {
            continue;
        };
        let Some(active_version_id) = skill.active_version_id.clone() else {
            continue;
        };
        let skill_versions = versions_by_skill.get(&skill_id).unwrap_or(&empty);
        if !skill_versions
            .iter()
            .any(|v| revoked_version_ids.contains(&v.id))
        {
            continue;
        }
        let revert_target = skill_versions
            .iter()
            .rev()
            .find(|v| !v.has_revoked_at && !revoked_version_ids.contains(&v.id) && !v.tainted);

        affected_skills.push(AffectedRevocationSkill {
            skill_id: skill.id.to_string(),
            slug: skill.slug,
            name: skill.name,
            current_version_id: active_version_id.into_inner(),
            current_version_number: skill.active_version_number,
            action: if revert_target.is_some() {
                "revert".to_owned()
            } else {
                "disable".to_owned()
            },
            revert_to_version_id: revert_target.map(|v| v.id.to_string()),
            revert_to_version_number: revert_target.map(|v| v.version_number),
            depth,
            taint_source: skill.taint_source,
        });
    }

    affected_skills.sort_by(|a, b| a.depth.cmp(&b.depth).then_with(|| a.slug.cmp(&b.slug)));
    let total_affected = u32::try_from(affected_skills.len()).unwrap_or(u32::MAX);

    Ok(Some(RevocationPlan {
        preview: CascadeRevocationPreview {
            root_skill_id: root_skill.id.into_inner(),
            root_slug: root_skill.slug,
            root_version_id: root_version_id.map(ToString::to_string),
            affected_skills,
            total_affected,
        },
        versions_to_revoke: revoked_order,
    }))
}
