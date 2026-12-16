//! On-disk storage for `<state_dir>/skills/<slug>/SKILL.md`, read-only checkout `.agents/skills`
//! discovery, standard directory import/export, and `herdr-core` Run skill mounts (SIGO-375, SIGO-868).
//!
//! Enforces strict path-traversal and symlink-escape protection on all directory reads and writes.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

#[cfg(unix)]
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};

use sigo_protocol::skills::v1::{SkillBundle, SkillReferenceFile};

use super::{
    MAX_SKILL_FILE_BYTES, MAX_SKILL_REFERENCE_FILES, SkillError, format_skill_markdown,
    is_safe_relative_reference_path, is_valid_skill_slug, normalize_skill_slug,
    parse_skill_markdown,
};
use crate::turns::taint::sha256_hex;

/// Discovered read-only checkout skill loaded from `<checkoutRoot>/.agents/skills/<slug>/SKILL.md`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CheckoutSkillRecord {
    pub id: String,
    pub slug: String,
    pub name: String,
    pub description: String,
    pub skill_markdown: String,
    pub references: Vec<SkillReferenceFile>,
    pub checkout_path: String,
    pub updated_at: i64,
}

/// Materialized skill entry written into a `herdr-core` Run mount directory.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MountedRunSkill {
    pub slug: String,
    pub name: String,
    pub source_kind: String,
    pub tainted: bool,
    pub skill_path: PathBuf,
    pub reference_count: usize,
}

/// Result of mounting a Bot's enabled skills into an isolated Run mount directory.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunSkillMountResult {
    pub mount_dir: PathBuf,
    pub catalog_path: PathBuf,
    pub mounted_skills: Vec<MountedRunSkill>,
}

/// Input item for `SkillFileStore::mount_skills_for_run`.
#[derive(Debug, Clone)]
pub struct RunMountSkillInput {
    pub slug: String,
    pub name: String,
    pub description: String,
    pub source_kind: String,
    pub tainted: bool,
    pub skill_markdown: String,
    pub references: Vec<SkillReferenceFile>,
}

/// On-disk filesystem store backing synced skills, imports/exports, checkout discovery, and run mounts.
#[derive(Debug, Clone)]
pub struct SkillFileStore {
    skills_root: PathBuf,
    run_mounts_root: PathBuf,
}

impl SkillFileStore {
    pub fn new(skills_root: PathBuf, run_mounts_root: Option<PathBuf>) -> Self {
        let mounts = run_mounts_root.unwrap_or_else(|| {
            skills_root
                .parent()
                .unwrap_or_else(|| Path::new("."))
                .join("skills-mounts")
        });
        Self {
            skills_root,
            run_mounts_root: mounts,
        }
    }

    pub fn skills_root(&self) -> &Path {
        &self.skills_root
    }

    pub fn run_mounts_root(&self) -> &Path {
        &self.run_mounts_root
    }

    pub fn skill_directory(&self, slug: &str) -> Result<PathBuf, SkillError> {
        assert_safe_slug(slug)?;
        Ok(self.skills_root.join(slug))
    }

    /// Synchronizes an enabled skill's active `SKILL.md` and whitelisted references to
    /// `<skills_root>/<slug>/`, removing stale files first.
    pub fn sync_active_skill(
        &self,
        slug: &str,
        skill_markdown: &str,
        references: &[SkillReferenceFile],
    ) -> Result<PathBuf, SkillError> {
        let dir = self.skill_directory(slug)?;
        ensure_private_dir(&self.skills_root)?;
        if dir.exists() || dir.symlink_metadata().is_ok() {
            fs::remove_dir_all(&dir)?;
        }
        ensure_private_dir(&dir)?;
        write_private_text_file(&dir.join("SKILL.md"), skill_markdown)?;
        for reference in references {
            if !is_safe_relative_reference_path(&reference.path) {
                return Err(SkillError::InvalidSkill(format!(
                    "Unsafe skill reference path: \"{}\".",
                    reference.path
                )));
            }
            let target = join_relative_segments(&dir, &reference.path)?;
            write_private_text_file(&target, &reference.content)?;
        }
        Ok(dir)
    }

    /// Removes the synced `<skills_root>/<slug>/` directory if present.
    pub fn remove_synced_skill(&self, slug: &str) -> Result<(), SkillError> {
        let dir = self.skill_directory(slug)?;
        if dir.exists() || dir.symlink_metadata().is_ok() {
            fs::remove_dir_all(&dir)?;
        }
        Ok(())
    }

    /// Imports a standard skill directory containing `SKILL.md` and whitelisted references.
    pub fn import_directory(&self, dir_path: &str) -> Result<SkillBundle, SkillError> {
        let loaded = read_skill_directory(Path::new(dir_path))?;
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
    pub fn export_directory(
        &self,
        bundle: &SkillBundle,
        target_dir: &str,
    ) -> Result<String, SkillError> {
        assert_safe_slug(&bundle.slug)?;
        let resolved_target = resolve_target_dir(Path::new(target_dir))?;
        fs::create_dir_all(&resolved_target)?;
        let canonical_target = fs::canonicalize(&resolved_target)?;
        let dest_dir = canonical_target.join(&bundle.slug);
        if let Ok(meta) = fs::symlink_metadata(&dest_dir)
            && meta.file_type().is_symlink()
        {
            return Err(SkillError::InvalidSkill(
                "Refused to export into a symlinked skill directory.".to_owned(),
            ));
        }
        fs::create_dir_all(&dest_dir)?;
        let canonical_dest = fs::canonicalize(&dest_dir)?;
        if !canonical_dest.starts_with(&canonical_target) {
            return Err(SkillError::InvalidSkill(
                "Export destination escaped target directory.".to_owned(),
            ));
        }
        write_text_checked(
            &canonical_dest,
            Path::new("SKILL.md"),
            &bundle.skill_markdown,
        )?;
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
            )?;
        }
        Ok(dest_dir.to_string_lossy().into_owned())
    }

    /// Discovers read-only checkout skills from `<checkout_root>/.agents/skills/<dir>/SKILL.md`.
    pub fn discover_checkout_skills(&self, checkout_root: &str) -> Vec<CheckoutSkillRecord> {
        discover_checkout_skill_records(Path::new(checkout_root))
    }

    /// Materializes a Bot's enabled skills into an isolated `herdr-core` Run mount directory.
    pub fn mount_skills_for_run(
        &self,
        run_id: &str,
        skills: &[RunMountSkillInput],
    ) -> Result<RunSkillMountResult, SkillError> {
        let safe_run_id = sanitize_run_id(run_id)?;
        let mount_dir = self.run_mounts_root.join(safe_run_id);
        if mount_dir.exists() || mount_dir.symlink_metadata().is_ok() {
            fs::remove_dir_all(&mount_dir)?;
        }
        ensure_private_dir(&mount_dir)?;

        let mut mounted_skills = Vec::new();
        let mut catalog_lines = vec!["# Mounted Skills".to_owned(), String::new()];

        for skill in skills {
            assert_safe_slug(&skill.slug)?;
            let skill_dir = mount_dir.join(&skill.slug);
            ensure_private_dir(&skill_dir)?;
            let skill_path = skill_dir.join("SKILL.md");
            write_private_text_file(&skill_path, &skill.skill_markdown)?;
            for reference in &skill.references {
                if !is_safe_relative_reference_path(&reference.path) {
                    continue;
                }
                let target = join_relative_segments(&skill_dir, &reference.path)?;
                write_private_text_file(&target, &reference.content)?;
            }
            mounted_skills.push(MountedRunSkill {
                slug: skill.slug.clone(),
                name: skill.name.clone(),
                source_kind: skill.source_kind.clone(),
                tainted: skill.tainted,
                skill_path,
                reference_count: skill.references.len(),
            });
            let trust_tag = if skill.tainted { " [untrusted]" } else { "" };
            catalog_lines.push(format!(
                "- `/{}` ({}{}): {}",
                skill.slug, skill.name, trust_tag, skill.description
            ));
        }

        let catalog_path = mount_dir.join("CATALOG.md");
        write_private_text_file(&catalog_path, &format!("{}\n", catalog_lines.join("\n")))?;

        Ok(RunSkillMountResult {
            mount_dir,
            catalog_path,
            mounted_skills,
        })
    }

    /// Removes a previously created Run skill mount directory.
    pub fn cleanup_run_mount(&self, run_id: &str) -> Result<(), SkillError> {
        let safe_run_id = sanitize_run_id(run_id)?;
        let mount_dir = self.run_mounts_root.join(safe_run_id);
        if mount_dir.exists() || mount_dir.symlink_metadata().is_ok() {
            fs::remove_dir_all(&mount_dir)?;
        }
        Ok(())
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

fn sanitize_run_id(run_id: &str) -> Result<String, SkillError> {
    let safe: String = run_id
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-') {
                ch
            } else {
                '_'
            }
        })
        .take(96)
        .collect();
    if safe.is_empty() || safe == "." || safe == ".." {
        return Err(SkillError::InvalidRequest(format!(
            "Invalid runId for skill mount: \"{run_id}\"."
        )));
    }
    Ok(safe)
}

fn ensure_private_dir(dir: &Path) -> std::io::Result<()> {
    fs::create_dir_all(dir)?;
    #[cfg(unix)]
    {
        let _ = fs::set_permissions(dir, fs::Permissions::from_mode(0o700));
    }
    Ok(())
}

fn write_private_text_file(file_path: &Path, content: &str) -> std::io::Result<()> {
    if let Some(parent) = file_path.parent() {
        ensure_private_dir(parent)?;
    }
    #[cfg(unix)]
    let mut file = OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(true)
        .mode(0o600)
        .open(file_path)?;
    #[cfg(not(unix))]
    let mut file = OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(true)
        .open(file_path)?;
    file.write_all(content.as_bytes())?;
    #[cfg(unix)]
    {
        let _ = fs::set_permissions(file_path, fs::Permissions::from_mode(0o600));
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

fn write_text_checked(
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
                if let Ok(meta) = fs::symlink_metadata(&cursor)
                    && meta.file_type().is_symlink()
                {
                    return Err(SkillError::InvalidSkill(
                        "Refused to traverse symlink during skill export.".to_owned(),
                    ));
                }
            }
        }
        fs::create_dir_all(parent)?;
        let canonical_parent = fs::canonicalize(parent)?;
        if !canonical_parent.starts_with(canonical_dest) {
            return Err(SkillError::InvalidSkill(
                "Skill export path escaped destination directory.".to_owned(),
            ));
        }
    }
    if let Ok(meta) = fs::symlink_metadata(&full)
        && meta.file_type().is_symlink()
    {
        return Err(SkillError::InvalidSkill(
            "Refused to overwrite symlink during skill export.".to_owned(),
        ));
    }
    fs::write(&full, content)?;
    Ok(())
}

/// Walks a skill directory read-only, collecting whitelisted relative text reference files
/// while refusing symlinks or paths that escape the root directory.
fn read_whitelisted_references(root_dir: &Path) -> Vec<SkillReferenceFile> {
    let Ok(real_root) = fs::canonicalize(root_dir) else {
        return Vec::new();
    };
    let mut refs = Vec::new();
    walk_references(root_dir, root_dir, &real_root, &mut refs);
    refs.sort_by(|a, b| a.path.cmp(&b.path));
    refs
}

fn walk_references(
    root_dir: &Path,
    current_dir: &Path,
    real_root: &Path,
    refs: &mut Vec<SkillReferenceFile>,
) {
    let Ok(entries) = fs::read_dir(current_dir) else {
        return;
    };
    for entry in entries.flatten() {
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
        let Ok(lstat) = fs::symlink_metadata(&full_path) else {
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
            walk_references(root_dir, &full_path, real_root, refs);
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
        let Ok(real_file) = fs::canonicalize(&full_path) else {
            continue;
        };
        if real_file != real_root && !real_file.starts_with(real_root) {
            continue;
        }
        let Ok(bytes) = fs::read(&full_path) else {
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

fn read_skill_directory(dir_path: &Path) -> Result<LoadedSkillDirectory, SkillError> {
    let resolved = if dir_path.is_absolute() {
        dir_path.to_path_buf()
    } else {
        std::env::current_dir()?.join(dir_path)
    };
    let dir_meta = fs::metadata(&resolved).map_err(|_| {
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
    let lstat = fs::symlink_metadata(&skill_md_path).map_err(|_| {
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
    let raw_bytes = fs::read(&skill_md_path)?;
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
    let slug = if !slug_from_folder.is_empty() {
        slug_from_folder
    } else {
        normalize_skill_slug(parsed.name.as_deref().unwrap_or("imported-skill"))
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

    let references = read_whitelisted_references(&resolved);
    let updated_at = lstat
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_millis() as i64);

    Ok(LoadedSkillDirectory {
        slug,
        name,
        description,
        skill_markdown,
        references,
        updated_at,
    })
}

fn discover_checkout_skill_records(checkout_root: &Path) -> Vec<CheckoutSkillRecord> {
    let resolved_root = if checkout_root.is_absolute() {
        checkout_root.to_path_buf()
    } else {
        match std::env::current_dir() {
            Ok(cwd) => cwd.join(checkout_root),
            Err(_) => return Vec::new(),
        }
    };
    let agents_skills_dir = resolved_root.join(".agents").join("skills");
    let Ok(dir_meta) = fs::metadata(&agents_skills_dir) else {
        return Vec::new();
    };
    if !dir_meta.is_dir() {
        return Vec::new();
    }
    let Ok(canonical_agents_dir) = fs::canonicalize(&agents_skills_dir) else {
        return Vec::new();
    };

    let Ok(entries) = fs::read_dir(&agents_skills_dir) else {
        return Vec::new();
    };
    let mut results = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name_str) = name.to_str() else {
            continue;
        };
        if name_str.starts_with('.') {
            continue;
        }
        let candidate_dir = entry.path();
        let Ok(lstat) = fs::symlink_metadata(&candidate_dir) else {
            continue;
        };
        if lstat.file_type().is_symlink() || !lstat.is_dir() {
            continue;
        }
        let Ok(canonical_candidate) = fs::canonicalize(&candidate_dir) else {
            continue;
        };
        if !canonical_candidate.starts_with(&canonical_agents_dir) {
            continue;
        }
        if !candidate_dir.join("SKILL.md").exists() {
            continue;
        }
        if let Ok(loaded) = read_skill_directory(&candidate_dir) {
            results.push(CheckoutSkillRecord {
                id: format!("checkout:{}", loaded.slug),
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
    use uuid::Uuid;

    #[test]
    fn sync_export_import_and_checkout_discovery_prevent_symlink_escape() {
        let root = std::env::temp_dir().join(format!("sigo-skills-fs-{}", Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let file_store = SkillFileStore::new(root.join("skills"), None);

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
            .unwrap();
        assert!(synced.join("SKILL.md").exists());
        assert!(synced.join("references").join("checklist.md").exists());

        // 2. Reject path traversal on sync.
        let bad = file_store.sync_active_skill(
            "my-skill",
            "# Body",
            &[SkillReferenceFile {
                path: "../escape.md".to_owned(),
                content: "nope".to_owned(),
                sha256: None,
            }],
        );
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

        let discovered = file_store.discover_checkout_skills(checkout.to_str().unwrap());
        assert_eq!(discovered.len(), 1);
        assert_eq!(discovered[0].slug, "repo-helper");
        assert_eq!(discovered[0].references.len(), 1);
        assert_eq!(discovered[0].references[0].path, "references/guide.md");

        // 4. Export & re-import directory.
        let bundle = file_store
            .import_directory(skill_dir.to_str().unwrap())
            .unwrap();
        assert_eq!(bundle.slug, "repo-helper");
        let export_root = root.join("exported");
        let exported_path = file_store
            .export_directory(&bundle, export_root.to_str().unwrap())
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
