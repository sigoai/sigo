//! On-disk storage for `<state_dir>/skills/<slug>/SKILL.md`, read-only checkout `.agents/skills`
//! discovery, standard directory import/export, and `herdr-core` Run skill mounts (SIGO-375, SIGO-868).
//!
//! Enforces strict path-traversal and symlink-escape protection on all directory reads and writes.

use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;
use tokio::fs::{self, OpenOptions};
use tokio::io::AsyncWriteExt;

#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;

use sigo_protocol::skills::v1::{SkillBundle, SkillReferenceFile};
use sigo_types::id::SkillId;

use crate::error::SkillError;
use crate::model::{
    MAX_SKILL_FILE_BYTES, MAX_SKILL_REFERENCE_FILES, format_skill_markdown,
    is_safe_relative_reference_path, is_valid_skill_slug, normalize_skill_slug,
    parse_skill_markdown, sha256_hex,
};

/// Discovered read-only checkout skill loaded from `<checkoutRoot>/.agents/skills/<slug>/SKILL.md`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct CheckoutSkillRecord {
    pub id: SkillId,
    pub slug: String,
    pub name: String,
    pub description: String,
    pub skill_markdown: String,
    pub references: Vec<SkillReferenceFile>,
    pub checkout_path: String,
    pub updated_at: i64,
}

/// On-disk filesystem store backing synced skills, imports/exports, checkout discovery, and run mounts.
#[derive(Debug, Clone)]
pub(crate) struct SkillFileStore {
    skills_root: PathBuf,
}

impl SkillFileStore {
    pub(crate) fn new(skills_root: PathBuf) -> Self {
        Self { skills_root }
    }

    pub(crate) fn skill_directory(&self, slug: &str) -> Result<PathBuf, SkillError> {
        assert_safe_slug(slug)?;
        Ok(self.skills_root.join(slug))
    }

    /// Synchronizes an enabled skill's active `SKILL.md` and whitelisted references to
    /// `<skills_root>/<slug>/`, removing stale files first.
    pub(crate) async fn sync_active_skill(
        &self,
        slug: &str,
        skill_markdown: &str,
        references: &[SkillReferenceFile],
    ) -> Result<PathBuf, SkillError> {
        let dir = self.skill_directory(slug)?;
        ensure_private_dir(&self.skills_root).await?;
        if fs::symlink_metadata(&dir).await.is_ok() {
            fs::remove_dir_all(&dir).await?;
        }
        ensure_private_dir(&dir).await?;
        write_private_text_file(&dir.join("SKILL.md"), skill_markdown).await?;
        for reference in references {
            if !is_safe_relative_reference_path(&reference.path) {
                return Err(SkillError::InvalidSkill(format!(
                    "Unsafe skill reference path: \"{}\".",
                    reference.path
                )));
            }
            let target = join_relative_segments(&dir, &reference.path)?;
            write_private_text_file(&target, &reference.content).await?;
        }
        Ok(dir)
    }

    /// Removes the synced `<skills_root>/<slug>/` directory if present.
    pub(crate) async fn remove_synced_skill(&self, slug: &str) -> Result<(), SkillError> {
        let dir = self.skill_directory(slug)?;
        if fs::symlink_metadata(&dir).await.is_ok() {
            fs::remove_dir_all(&dir).await?;
        }
        Ok(())
    }

    /// Imports a standard skill directory containing `SKILL.md` and whitelisted references.
    pub(crate) async fn import_directory(dir_path: &str) -> Result<SkillBundle, SkillError> {
        let loaded = read_skill_directory(Path::new(dir_path)).await?;
        Ok(SkillBundle {
            format_version: 1,
            slug: loaded.slug,
            name: loaded.name,
            description: loaded.description,
            skill_markdown: loaded.skill_markdown,
            references: loaded.references,
            source_kind: Some("imported".to_owned()),
            tainted: Some(true),
            taint_source: None,
            user_authored_description: None,
            forked_from_official_slug: None,
        })
    }

    /// Exports a `SkillBundle` into `<target_dir>/<slug>/SKILL.md` (+ references), refusing
    /// symlink escapes or unsafe reference paths.
    pub(crate) async fn export_directory(
        bundle: &SkillBundle,
        target_dir: &str,
    ) -> Result<String, SkillError> {
        assert_safe_slug(&bundle.slug)?;
        let resolved_target = resolve_target_dir(Path::new(target_dir))?;
        fs::create_dir_all(&resolved_target).await?;
        let canonical_target = fs::canonicalize(&resolved_target).await?;
        let dest_dir = canonical_target.join(&bundle.slug);
        if let Ok(meta) = fs::symlink_metadata(&dest_dir).await
            && meta.file_type().is_symlink()
        {
            return Err(SkillError::InvalidSkill(
                "Refused to export into a symlinked skill directory.".to_owned(),
            ));
        }
        fs::create_dir_all(&dest_dir).await?;
        let canonical_dest = fs::canonicalize(&dest_dir).await?;
        if !canonical_dest.starts_with(&canonical_target) {
            return Err(SkillError::InvalidSkill(
                "Export destination escaped target directory.".to_owned(),
            ));
        }
        write_text_checked(
            &canonical_dest,
            Path::new("SKILL.md"),
            &bundle.skill_markdown,
        )
        .await?;
        for reference in &bundle.references {
            if !is_safe_relative_reference_path(&reference.path) {
                return Err(SkillError::InvalidSkill(format!(
                    "Unsafe skill reference path: \"{}\".",
                    reference.path
                )));
            }
            write_text_checked(
                &canonical_dest,
                Path::new(&reference.path),
                &reference.content,
            )
            .await?;
        }
        Ok(dest_dir.to_string_lossy().into_owned())
    }

    /// Discovers read-only checkout skills from `<checkout_root>/.agents/skills/<dir>/SKILL.md`.
    pub(crate) async fn discover_checkout_skills(checkout_root: &str) -> Vec<CheckoutSkillRecord> {
        discover_checkout_skill_records(Path::new(checkout_root)).await
    }
}

struct LoadedSkillDirectory {
    slug: String,
    name: String,
    description: String,
    skill_markdown: String,
    references: Vec<SkillReferenceFile>,
    updated_at: i64,
}

fn assert_safe_slug(slug: &str) -> Result<(), SkillError> {
    if !is_valid_skill_slug(slug) {
        return Err(SkillError::InvalidSkill(format!(
            "Invalid skill slug: \"{slug}\"."
        )));
    }
    Ok(())
}

async fn ensure_private_dir(dir: &Path) -> std::io::Result<()> {
    fs::create_dir_all(dir).await?;
    #[cfg(unix)]
    {
        let _ = fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700)).await;
    }
    Ok(())
}

async fn write_private_text_file(file_path: &Path, content: &str) -> std::io::Result<()> {
    if let Some(parent) = file_path.parent() {
        ensure_private_dir(parent).await?;
    }
    #[cfg(unix)]
    let mut file = OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(true)
        .mode(0o600)
        .open(file_path)
        .await?;
    #[cfg(not(unix))]
    let mut file = OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(true)
        .open(file_path)
        .await?;
    file.write_all(content.as_bytes()).await?;
    file.flush().await?;
    #[cfg(unix)]
    {
        let _ = fs::set_permissions(file_path, std::fs::Permissions::from_mode(0o600)).await;
    }
    Ok(())
}

fn join_relative_segments(root: &Path, rel: &str) -> Result<PathBuf, SkillError> {
    let mut path = root.to_path_buf();
    for segment in rel.split('/') {
        if segment.is_empty() || segment == "." || segment == ".." {
            return Err(SkillError::InvalidSkill(format!(
                "Unsafe skill reference path: \"{rel}\"."
            )));
        }
        path.push(segment);
    }
    Ok(path)
}

fn resolve_target_dir(path: &Path) -> Result<PathBuf, SkillError> {
    if path.as_os_str().is_empty() {
        return Err(SkillError::InvalidRequest(
            "Target directory must be non-empty.".to_owned(),
        ));
    }
    if path.is_absolute() {
        Ok(path.to_path_buf())
    } else {
        Ok(std::env::current_dir()?.join(path))
    }
}

async fn write_text_checked(
    canonical_dest: &Path,
    rel_path: &Path,
    content: &str,
) -> Result<(), SkillError> {
    let full = canonical_dest.join(rel_path);
    if let Some(parent) = full.parent() {
        // Ensure no ancestor inside canonical_dest is a symlink.
        let mut cursor = canonical_dest.to_path_buf();
        if let Ok(rel_parent) = parent.strip_prefix(canonical_dest) {
            for comp in rel_parent.components() {
                cursor.push(comp);
                if let Ok(meta) = fs::symlink_metadata(&cursor).await
                    && meta.file_type().is_symlink()
                {
                    return Err(SkillError::InvalidSkill(
                        "Refused to traverse symlink during skill export.".to_owned(),
                    ));
                }
            }
        }
        fs::create_dir_all(parent).await?;
        let canonical_parent = fs::canonicalize(parent).await?;
        if !canonical_parent.starts_with(canonical_dest) {
            return Err(SkillError::InvalidSkill(
                "Skill export path escaped destination directory.".to_owned(),
            ));
        }
    }
    if let Ok(meta) = fs::symlink_metadata(&full).await
        && meta.file_type().is_symlink()
    {
        return Err(SkillError::InvalidSkill(
            "Refused to overwrite symlink during skill export.".to_owned(),
        ));
    }
    fs::write(&full, content).await?;
    Ok(())
}

/// Walks a skill directory read-only, collecting whitelisted relative text reference files
/// while refusing symlinks or paths that escape the root directory.
async fn read_whitelisted_references(root_dir: &Path) -> Vec<SkillReferenceFile> {
    let Ok(real_root) = fs::canonicalize(root_dir).await else {
        return Vec::new();
    };
    let mut refs = Vec::new();
    walk_references(root_dir, root_dir, &real_root, &mut refs).await;
    refs.sort_by(|a, b| a.path.cmp(&b.path));
    refs
}

async fn walk_references(
    root_dir: &Path,
    current_dir: &Path,
    real_root: &Path,
    refs: &mut Vec<SkillReferenceFile>,
) {
    let Ok(mut entries) = fs::read_dir(current_dir).await else {
        return;
    };
    while let Ok(Some(entry)) = entries.next_entry().await {
        if refs.len() >= MAX_SKILL_REFERENCE_FILES {
            return;
        }
        let file_name = entry.file_name();
        let Some(name_str) = file_name.to_str() else {
            continue;
        };
        if name_str.starts_with('.') {
            continue;
        }
        let full_path = entry.path();
        let Ok(lstat) = fs::symlink_metadata(&full_path).await else {
            continue;
        };
        if lstat.file_type().is_symlink() {
            continue;
        }
        let Ok(rel_os) = full_path.strip_prefix(root_dir) else {
            continue;
        };
        let rel_path = rel_os
            .components()
            .filter_map(|c| c.as_os_str().to_str())
            .collect::<Vec<_>>()
            .join("/");
        if lstat.is_dir() {
            Box::pin(walk_references(root_dir, &full_path, real_root, refs)).await;
            continue;
        }
        if !lstat.is_file() {
            continue;
        }
        if rel_path.eq_ignore_ascii_case("skill.md") {
            continue;
        }
        if !is_safe_relative_reference_path(&rel_path) {
            continue;
        }
        if lstat.len() > MAX_SKILL_FILE_BYTES as u64 {
            continue;
        }
        let Ok(real_file) = fs::canonicalize(&full_path).await else {
            continue;
        };
        if real_file != real_root && !real_file.starts_with(real_root) {
            continue;
        }
        let Ok(bytes) = fs::read(&full_path).await else {
            continue;
        };
        if bytes.contains(&0) {
            continue;
        }
        let Ok(content) = String::from_utf8(bytes) else {
            continue;
        };
        let hash = sha256_hex(content.as_bytes());
        refs.push(SkillReferenceFile {
            path: rel_path,
            content,
            sha256: Some(hash),
        });
    }
}

async fn read_skill_directory(dir_path: &Path) -> Result<LoadedSkillDirectory, SkillError> {
    let resolved = if dir_path.is_absolute() {
        dir_path.to_path_buf()
    } else {
        std::env::current_dir()?.join(dir_path)
    };
    let dir_meta = fs::metadata(&resolved).await.map_err(|_| {
        SkillError::InvalidSkill(format!(
            "Skill directory does not exist: {}",
            dir_path.display()
        ))
    })?;
    if !dir_meta.is_dir() {
        return Err(SkillError::InvalidSkill(format!(
            "Skill directory does not exist: {}",
            dir_path.display()
        )));
    }
    let skill_md_path = resolved.join("SKILL.md");
    let lstat = fs::symlink_metadata(&skill_md_path).await.map_err(|_| {
        SkillError::InvalidSkill(format!("Missing SKILL.md inside {}", dir_path.display()))
    })?;
    if lstat.file_type().is_symlink() || !lstat.is_file() {
        return Err(SkillError::InvalidSkill(format!(
            "SKILL.md must be a regular file inside {}",
            dir_path.display()
        )));
    }
    if lstat.len() > MAX_SKILL_FILE_BYTES as u64 {
        return Err(SkillError::InvalidSkill(format!(
            "SKILL.md exceeds {MAX_SKILL_FILE_BYTES} bytes limit."
        )));
    }
    let raw_bytes = fs::read(&skill_md_path).await?;
    if raw_bytes.contains(&0) {
        return Err(SkillError::InvalidSkill(
            "SKILL.md must be valid UTF-8 text.".to_owned(),
        ));
    }
    let raw_markdown = String::from_utf8(raw_bytes)
        .map_err(|_| SkillError::InvalidSkill("SKILL.md must be valid UTF-8 text.".to_owned()))?;
    let parsed = parse_skill_markdown(&raw_markdown);
    let folder_name = resolved
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("imported-skill");
    let slug_from_folder = normalize_skill_slug(folder_name);
    let slug = if slug_from_folder.is_empty() {
        normalize_skill_slug(parsed.name.as_deref().unwrap_or("imported-skill"))
    } else {
        slug_from_folder
    };
    assert_safe_slug(&slug)?;

    let name = parsed
        .name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(folder_name)
        .to_owned();
    let description = parsed
        .description
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .or_else(|| {
            parsed.body.lines().find_map(|line| {
                let cleaned = line.trim_start_matches('#').trim();
                if cleaned.is_empty() {
                    None
                } else {
                    Some(cleaned.chars().take(240).collect::<String>())
                }
            })
        })
        .unwrap_or_else(|| format!("Imported skill {name}"));

    let skill_markdown = if raw_markdown.starts_with("---\n") || raw_markdown.starts_with("---\r\n")
    {
        raw_markdown
    } else {
        format_skill_markdown(&name, &description, &raw_markdown, None)
    };

    let references = read_whitelisted_references(&resolved).await;
    let updated_at = lstat
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX));

    Ok(LoadedSkillDirectory {
        slug,
        name,
        description,
        skill_markdown,
        references,
        updated_at,
    })
}

async fn discover_checkout_skill_records(checkout_root: &Path) -> Vec<CheckoutSkillRecord> {
    let resolved_root = if checkout_root.is_absolute() {
        checkout_root.to_path_buf()
    } else {
        match std::env::current_dir() {
            Ok(cwd) => cwd.join(checkout_root),
            Err(_) => return Vec::new(),
        }
    };
    let agents_skills_dir = resolved_root.join(".agents").join("skills");
    let Ok(dir_meta) = fs::metadata(&agents_skills_dir).await else {
        return Vec::new();
    };
    if !dir_meta.is_dir() {
        return Vec::new();
    }
    let Ok(canonical_agents_dir) = fs::canonicalize(&agents_skills_dir).await else {
        return Vec::new();
    };

    let Ok(mut entries) = fs::read_dir(&agents_skills_dir).await else {
        return Vec::new();
    };
    let mut results = Vec::new();
    while let Ok(Some(entry)) = entries.next_entry().await {
        let name = entry.file_name();
        let Some(name_str) = name.to_str() else {
            continue;
        };
        if name_str.starts_with('.') {
            continue;
        }
        let candidate_dir = entry.path();
        let Ok(lstat) = fs::symlink_metadata(&candidate_dir).await else {
            continue;
        };
        if lstat.file_type().is_symlink() || !lstat.is_dir() {
            continue;
        }
        let Ok(canonical_candidate) = fs::canonicalize(&candidate_dir).await else {
            continue;
        };
        if !canonical_candidate.starts_with(&canonical_agents_dir) {
            continue;
        }
        if !fs::try_exists(candidate_dir.join("SKILL.md"))
            .await
            .unwrap_or(false)
        {
            continue;
        }
        if let Ok(loaded) = read_skill_directory(&candidate_dir).await {
            let Ok(id) = format!("checkout:{}", loaded.slug).parse() else {
                continue;
            };
            results.push(CheckoutSkillRecord {
                id,
                slug: loaded.slug,
                name: loaded.name,
                description: loaded.description,
                skill_markdown: loaded.skill_markdown,
                references: loaded.references,
                checkout_path: candidate_dir.to_string_lossy().into_owned(),
                updated_at: loaded.updated_at,
            });
        }
    }
    results.sort_by(|a, b| a.slug.cmp(&b.slug));
    results
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use uuid::Uuid;

    #[tokio::test]
    async fn sync_export_import_and_checkout_discovery_prevent_symlink_escape() {
        let root = std::env::temp_dir().join(format!("sigo-skills-fs-{}", Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let file_store = SkillFileStore::new(root.join("skills"));

        // 1. Sync active skill & verify disk layout.
        let synced = file_store
            .sync_active_skill(
                "my-skill",
                "---\nname: My Skill\ndescription: Test\n---\n\n# Body\n",
                &[SkillReferenceFile {
                    path: "references/checklist.md".to_owned(),
                    content: "- item 1\n".to_owned(),
                    sha256: None,
                }],
            )
            .await
            .unwrap();
        assert!(synced.join("SKILL.md").exists());
        assert!(synced.join("references").join("checklist.md").exists());

        // 2. Reject path traversal on sync.
        let bad = file_store
            .sync_active_skill(
                "my-skill",
                "# Body",
                &[SkillReferenceFile {
                    path: "../escape.md".to_owned(),
                    content: "nope".to_owned(),
                    sha256: None,
                }],
            )
            .await;
        assert!(bad.is_err());

        // 3. Checkout discovery ignores symlinked files and escapes.
        let checkout = root.join("repo");
        let skill_dir = checkout.join(".agents").join("skills").join("repo-helper");
        fs::create_dir_all(skill_dir.join("references")).unwrap();
        fs::write(
            skill_dir.join("SKILL.md"),
            "---\nname: Repo Helper\ndescription: Helps in repo\n---\n\n# Repo Helper\n",
        )
        .unwrap();
        fs::write(skill_dir.join("references").join("guide.md"), "# Guide\n").unwrap();

        let outside_secret = root.join("outside.txt");
        fs::write(&outside_secret, "TOP SECRET").unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(
                &outside_secret,
                skill_dir.join("references").join("leak.txt"),
            )
            .unwrap();
        }

        let discovered = SkillFileStore::discover_checkout_skills(checkout.to_str().unwrap()).await;
        assert_eq!(discovered.len(), 1);
        assert_eq!(discovered[0].slug, "repo-helper");
        assert_eq!(discovered[0].references.len(), 1);
        assert_eq!(discovered[0].references[0].path, "references/guide.md");

        // 4. Export & re-import directory.
        let bundle = SkillFileStore::import_directory(skill_dir.to_str().unwrap())
            .await
            .unwrap();
        assert_eq!(bundle.slug, "repo-helper");
        let export_root = root.join("exported");
        let exported_path =
            SkillFileStore::export_directory(&bundle, export_root.to_str().unwrap())
                .await
                .unwrap();
        assert!(Path::new(&exported_path).join("SKILL.md").exists());
        assert!(
            Path::new(&exported_path)
                .join("references")
                .join("guide.md")
                .exists()
        );

        let _ = fs::remove_dir_all(&root);
    }
}
