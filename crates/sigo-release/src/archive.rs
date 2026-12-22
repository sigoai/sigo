//! Deterministic `.tar.gz` release archive packager and hardened safe extractor (ADR-0072).

use std::collections::HashSet;
use std::fmt::Write as _;
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufReader, Read, Write};
use std::path::{Component, Path, PathBuf};

#[cfg(unix)]
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};

use flate2::Compression;
use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use sha2::{Digest, Sha256};
use tar::{Archive, Builder, EntryType, Header};

use crate::ReleaseError;
use crate::manifest::ReleaseArtifact;

/// Default hard ceiling on total uncompressed bytes extracted from a release archive (256 MiB).
pub const DEFAULT_MAX_EXTRACTED_BYTES: u64 = 256 * 1024 * 1024;

/// Default hard ceiling on archive entry count (protects against inode/file-count DoS).
pub const DEFAULT_MAX_ARCHIVE_ENTRIES: usize = 10_000;

/// Safety limits applied during hardened archive extraction.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ArchiveLimits {
    pub max_total_bytes: u64,
    pub max_entries: usize,
}

impl Default for ArchiveLimits {
    fn default() -> Self {
        Self {
            max_total_bytes: DEFAULT_MAX_EXTRACTED_BYTES,
            max_entries: DEFAULT_MAX_ARCHIVE_ENTRIES,
        }
    }
}

/// Inputs for packing a deterministic platform release archive (`sigo` + `web/`).
#[derive(Debug, Clone)]
pub struct PackOptions {
    pub executable_path: PathBuf,
    pub web_assets_dir: PathBuf,
    pub output_path: PathBuf,
}

/// Digest and byte metadata produced when packing a release archive.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PackedArchive {
    pub output_path: PathBuf,
    pub bytes: u64,
    pub sha256: String,
    pub entry_count: usize,
}

/// Paths inside a verified, safely extracted release directory.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExtractedRelease {
    pub root_dir: PathBuf,
    pub executable_path: PathBuf,
    pub web_assets_dir: PathBuf,
    pub extracted_entries: usize,
    pub extracted_bytes: u64,
}

/// Computes the byte length and lowercase hex SHA-256 digest of a file on disk.
pub fn file_size_and_sha256(path: &Path) -> Result<(u64, String), ReleaseError> {
    let file = File::open(path)?;
    let mut reader = BufReader::new(file);
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 64 * 1024];
    let mut total = 0u64;
    loop {
        let n = reader.read(&mut buf)?;
        if n == 0 {
            break;
        }
        let chunk = buf
            .get(..n)
            .ok_or_else(|| io::Error::other("read reported more bytes than the buffer holds"))?;
        hasher.update(chunk);
        total = total.saturating_add(n as u64);
    }
    Ok((total, hex_lower(&hasher.finalize())))
}

/// Verifies an archive's exact byte length and SHA-256 digest against the signed manifest entry.
pub fn verify_archive_digest(
    archive_path: &Path,
    expected: &ReleaseArtifact,
) -> Result<(), ReleaseError> {
    expected.validate()?;
    let (actual_bytes, actual_sha256) = file_size_and_sha256(archive_path)?;
    if actual_bytes != expected.bytes {
        return Err(ReleaseError::ArchiveSizeMismatch {
            expected: expected.bytes,
            actual: actual_bytes,
        });
    }
    if actual_sha256 != expected.sha256 {
        return Err(ReleaseError::ArchiveDigestMismatch {
            expected: expected.sha256.clone(),
            actual: actual_sha256,
        });
    }
    Ok(())
}

/// Packs a single deterministic `.tar.gz` archive containing `sigo` (mode `0755`) and `web/**`
/// (Local workbench static assets).
///
/// Entries are sorted lexicographically with normalized timestamps and UID/GID so repeated builds
/// over identical inputs produce identical SHA-256 digests. Symlinks inside `web_assets_dir` are
/// rejected at pack time.
pub fn pack_release_archive(options: &PackOptions) -> Result<PackedArchive, ReleaseError> {
    let exe_meta = fs::symlink_metadata(&options.executable_path)?;
    if !exe_meta.file_type().is_file() {
        return Err(ReleaseError::IncompleteArchive(format!(
            "executable must be a regular file: {}",
            options.executable_path.display()
        )));
    }
    let web_meta = fs::symlink_metadata(&options.web_assets_dir)?;
    if !web_meta.file_type().is_dir() {
        return Err(ReleaseError::IncompleteArchive(format!(
            "web assets path must be a directory: {}",
            options.web_assets_dir.display()
        )));
    }
    let index_path = options.web_assets_dir.join("index.html");
    let index_meta = fs::symlink_metadata(&index_path).map_err(|_| {
        ReleaseError::IncompleteArchive(format!(
            "web assets directory is missing index.html: {}",
            options.web_assets_dir.display()
        ))
    })?;
    if !index_meta.file_type().is_file() {
        return Err(ReleaseError::IncompleteArchive(
            "web/index.html must be a regular file".to_owned(),
        ));
    }

    let mut web_entries = Vec::new();
    collect_web_entries(&options.web_assets_dir, Path::new("web"), &mut web_entries)?;
    web_entries.sort_by(|a, b| a.archive_path.cmp(&b.archive_path));

    if let Some(parent) = options.output_path.parent()
        && !parent.as_os_str().is_empty()
    {
        fs::create_dir_all(parent)?;
    }

    let tmp_path = options
        .output_path
        .with_extension(format!("tar.gz.tmp.{}", std::process::id()));

    let pack_result = (|| -> Result<usize, ReleaseError> {
        let out_file = File::create(&tmp_path)?;
        let gz = GzEncoder::new(out_file, Compression::default());
        let mut builder = Builder::new(gz);
        builder.mode(tar::HeaderMode::Deterministic);

        let mut count = 0usize;

        // 1. Add the `sigo` executable as a regular file with mode 0755.
        append_regular_file(&mut builder, "sigo", &options.executable_path, 0o755)?;
        count += 1;

        // 2. Add top-level `web` directory and all sorted web asset directories/files.
        append_directory(&mut builder, "web", 0o755)?;
        count += 1;

        for entry in &web_entries {
            if entry.is_dir {
                append_directory(&mut builder, &entry.archive_path, 0o755)?;
            } else {
                append_regular_file(&mut builder, &entry.archive_path, &entry.source_path, 0o644)?;
            }
            count += 1;
        }

        let gz = builder.into_inner()?;
        let mut file = gz.finish()?;
        file.flush()?;
        file.sync_all()?;
        drop(file);
        fs::rename(&tmp_path, &options.output_path)?;
        Ok(count)
    })();

    let entry_count = match pack_result {
        Ok(count) => count,
        Err(err) => {
            let _ = fs::remove_file(&tmp_path);
            return Err(err);
        }
    };

    let (bytes, sha256) = file_size_and_sha256(&options.output_path)?;
    Ok(PackedArchive {
        output_path: options.output_path.clone(),
        bytes,
        sha256,
        entry_count,
    })
}

/// Verifies an archive's digest against `expected` and safely extracts it into `dest_dir`.
///
/// Security guarantees:
/// - Verifies exact byte length and SHA-256 digest BEFORE decompressing or touching `dest_dir`.
/// - Rejects symlinks, hard links, device nodes, FIFOs, absolute paths, `..` traversal, backslash
///   smuggling, duplicate paths, entries outside `{sigo, web/**}`, and decompression bombs.
/// - Cleans up `dest_dir` on any extraction failure so no partial untrusted files remain.
pub fn verify_and_extract_archive(
    archive_path: &Path,
    expected: &ReleaseArtifact,
    dest_dir: &Path,
    limits: ArchiveLimits,
) -> Result<ExtractedRelease, ReleaseError> {
    verify_archive_digest(archive_path, expected)?;
    extract_archive_hardened(archive_path, dest_dir, limits)
}

/// Hardened `.tar.gz` extractor enforcing all path, entry-type, symlink, and budget invariants.
///
/// Prefer [`verify_and_extract_archive`] in production code so digest verification always precedes
/// decompression. This lower-level entrypoint is exposed for direct negative security testing of
/// malicious tar streams.
pub fn extract_archive_hardened(
    archive_path: &Path,
    dest_dir: &Path,
    limits: ArchiveLimits,
) -> Result<ExtractedRelease, ReleaseError> {
    if dest_dir.exists() {
        let mut iter = fs::read_dir(dest_dir)?;
        if iter.next().is_some() {
            return Err(ReleaseError::UnsafeArchiveEntry(format!(
                "extraction destination must be empty: {}",
                dest_dir.display()
            )));
        }
    } else {
        fs::create_dir_all(dest_dir)?;
    }

    let extract_result = (|| -> Result<ExtractedRelease, ReleaseError> {
        let file = File::open(archive_path)?;
        let decoder = GzDecoder::new(BufReader::new(file));
        let mut archive = Archive::new(decoder);
        archive.set_preserve_permissions(false);
        archive.set_preserve_mtime(false);
        archive.set_unpack_xattrs(false);

        let mut seen_paths = HashSet::new();
        let mut extracted_entries = 0usize;
        let mut extracted_bytes = 0u64;
        let mut saw_sigo = false;
        let mut saw_web_index = false;

        let entries = archive.entries()?;
        for raw_entry in entries {
            let mut entry = raw_entry?;
            extracted_entries += 1;
            if extracted_entries > limits.max_entries {
                return Err(ReleaseError::ArchiveLimitExceeded(format!(
                    "entry count exceeds limit of {}",
                    limits.max_entries
                )));
            }

            let entry_type = entry.header().entry_type();
            if entry_type != EntryType::Regular && entry_type != EntryType::Directory {
                return Err(ReleaseError::UnsafeArchiveEntry(format!(
                    "disallowed tar entry type: {entry_type:?}"
                )));
            }

            // Inspect raw path bytes directly to catch NUL, backslashes, `..`, and absolute paths
            // before any platform path normalization can hide them.
            let raw_path_bytes = entry.path_bytes();
            let rel_path = validate_archive_entry_path(&raw_path_bytes, entry_type)?;
            if !seen_paths.insert(rel_path.clone()) {
                return Err(ReleaseError::UnsafeArchiveEntry(format!(
                    "duplicate archive entry: {rel_path}"
                )));
            }

            let target_path = dest_dir.join(&rel_path);
            if entry_type == EntryType::Directory {
                create_real_dir_chain(dest_dir, Path::new(&rel_path))?;
                continue;
            }

            if let Some(parent) = Path::new(&rel_path).parent()
                && !parent.as_os_str().is_empty()
            {
                create_real_dir_chain(dest_dir, parent)?;
            }

            let mode = if rel_path == "sigo" { 0o755 } else { 0o644 };
            let remaining = limits.max_total_bytes.saturating_sub(extracted_bytes);
            let written = write_regular_file_nofollow(&target_path, &mut entry, remaining, mode)?;
            extracted_bytes = extracted_bytes.saturating_add(written);

            if rel_path == "sigo" {
                saw_sigo = true;
            } else if rel_path == "web/index.html" {
                saw_web_index = true;
            }
        }

        if !saw_sigo {
            return Err(ReleaseError::IncompleteArchive(
                "archive is missing required executable 'sigo'".to_owned(),
            ));
        }
        if !saw_web_index {
            return Err(ReleaseError::IncompleteArchive(
                "archive is missing required Local workbench asset 'web/index.html'".to_owned(),
            ));
        }

        let executable_path = dest_dir.join("sigo");
        let web_assets_dir = dest_dir.join("web");
        verify_extracted_layout(&executable_path, &web_assets_dir)?;

        Ok(ExtractedRelease {
            root_dir: dest_dir.to_path_buf(),
            executable_path,
            web_assets_dir,
            extracted_entries,
            extracted_bytes,
        })
    })();

    if extract_result.is_err() {
        let _ = fs::remove_dir_all(dest_dir);
    }
    extract_result
}

struct CollectedWebEntry {
    archive_path: String,
    source_path: PathBuf,
    is_dir: bool,
}

fn collect_web_entries(
    dir: &Path,
    archive_prefix: &Path,
    out: &mut Vec<CollectedWebEntry>,
) -> Result<(), ReleaseError> {
    let mut children: Vec<PathBuf> = fs::read_dir(dir)?
        .collect::<Result<Vec<_>, _>>()?
        .into_iter()
        .map(|entry| entry.path())
        .collect();
    children.sort();

    for child in children {
        let meta = fs::symlink_metadata(&child)?;
        let file_type = meta.file_type();
        if file_type.is_symlink() {
            return Err(ReleaseError::UnsafeArchiveEntry(format!(
                "refusing to pack symlink in web assets: {}",
                child.display()
            )));
        }
        let name = child.file_name().and_then(|n| n.to_str()).ok_or_else(|| {
            ReleaseError::UnsafeArchiveEntry(format!(
                "non-UTF-8 filename in web assets: {}",
                child.display()
            ))
        })?;
        let rel = archive_prefix.join(name);
        let rel_str = rel.to_string_lossy().replace('\\', "/");
        if file_type.is_dir() {
            out.push(CollectedWebEntry {
                archive_path: rel_str,
                source_path: child.clone(),
                is_dir: true,
            });
            collect_web_entries(&child, &rel, out)?;
        } else if file_type.is_file() {
            out.push(CollectedWebEntry {
                archive_path: rel_str,
                source_path: child,
                is_dir: false,
            });
        } else {
            return Err(ReleaseError::UnsafeArchiveEntry(format!(
                "refusing to pack special file in web assets: {}",
                child.display()
            )));
        }
    }
    Ok(())
}

fn append_regular_file<W: Write>(
    builder: &mut Builder<W>,
    archive_path: &str,
    source_path: &Path,
    mode: u32,
) -> Result<(), ReleaseError> {
    let mut file = File::open(source_path)?;
    let len = file.metadata()?.len();
    let mut header = Header::new_ustar();
    header.set_entry_type(EntryType::Regular);
    header.set_size(len);
    header.set_mode(mode);
    header.set_uid(0);
    header.set_gid(0);
    header.set_mtime(0);
    header.set_cksum();
    builder.append_data(&mut header, archive_path, &mut file)?;
    Ok(())
}

fn append_directory<W: Write>(
    builder: &mut Builder<W>,
    archive_path: &str,
    mode: u32,
) -> Result<(), ReleaseError> {
    let mut header = Header::new_ustar();
    header.set_entry_type(EntryType::Directory);
    header.set_size(0);
    header.set_mode(mode);
    header.set_uid(0);
    header.set_gid(0);
    header.set_mtime(0);
    header.set_cksum();
    builder.append_data(&mut header, archive_path, io::empty())?;
    Ok(())
}

fn validate_archive_entry_path(
    raw_bytes: &[u8],
    entry_type: EntryType,
) -> Result<String, ReleaseError> {
    if raw_bytes.is_empty() || raw_bytes.contains(&0) {
        return Err(ReleaseError::UnsafeArchiveEntry(
            "empty or NUL-containing archive path".to_owned(),
        ));
    }
    let raw = std::str::from_utf8(raw_bytes)
        .map_err(|_| ReleaseError::UnsafeArchiveEntry("non-UTF-8 archive path".to_owned()))?;
    if raw.starts_with('/') || raw.contains('\\') {
        return Err(ReleaseError::UnsafeArchiveEntry(format!(
            "absolute or backslash path rejected: {raw}"
        )));
    }
    let trimmed = if entry_type == EntryType::Directory {
        raw.trim_end_matches('/')
    } else {
        raw
    };
    if trimmed.is_empty() || trimmed.ends_with('/') {
        return Err(ReleaseError::UnsafeArchiveEntry(format!(
            "invalid archive path: {raw}"
        )));
    }

    let mut segments = Vec::new();
    for segment in trimmed.split('/') {
        if segment.is_empty() || segment == "." || segment == ".." {
            return Err(ReleaseError::UnsafeArchiveEntry(format!(
                "path traversal or empty segment rejected: {raw}"
            )));
        }
        if segment.chars().any(char::is_control) {
            return Err(ReleaseError::UnsafeArchiveEntry(format!(
                "control character in archive path: {raw}"
            )));
        }
        segments.push(segment);
    }

    // Confirm Rust's Path parser agrees that every component is strictly normal.
    let normalized = segments.join("/");
    if Path::new(&normalized)
        .components()
        .any(|c| !matches!(c, Component::Normal(_)))
    {
        return Err(ReleaseError::UnsafeArchiveEntry(format!(
            "non-normal path component rejected: {raw}"
        )));
    }

    // Strict content allowlist: only `sigo` (regular file), `web` (directory), or `web/...`.
    match (segments.as_slice(), entry_type) {
        (["sigo"], EntryType::Regular) => Ok(normalized),
        (["sigo", ..], _) => Err(ReleaseError::UnsafeArchiveEntry(format!(
            "invalid entry at sigo path: {raw}"
        ))),
        (["web"], EntryType::Regular) => Err(ReleaseError::UnsafeArchiveEntry(format!(
            "web must be a directory: {raw}"
        ))),
        (["web", ..], _) => Ok(normalized),
        _ => Err(ReleaseError::UnsafeArchiveEntry(format!(
            "unexpected top-level archive path: {raw}"
        ))),
    }
}

fn create_real_dir_chain(root: &Path, rel: &Path) -> Result<(), ReleaseError> {
    let mut current = root.to_path_buf();
    for component in rel.components() {
        let Component::Normal(segment) = component else {
            return Err(ReleaseError::UnsafeArchiveEntry(
                "non-normal directory component".to_owned(),
            ));
        };
        current.push(segment);
        match fs::symlink_metadata(&current) {
            Ok(meta) => {
                if !meta.file_type().is_dir() {
                    return Err(ReleaseError::UnsafeArchiveEntry(format!(
                        "expected real directory at {}",
                        current.display()
                    )));
                }
            }
            Err(err) if err.kind() == io::ErrorKind::NotFound => {
                fs::create_dir(&current)?;
                #[cfg(unix)]
                fs::set_permissions(&current, fs::Permissions::from_mode(0o755))?;
            }
            Err(err) => return Err(ReleaseError::Io(err)),
        }
    }
    Ok(())
}

fn write_regular_file_nofollow<R: Read>(
    target: &Path,
    reader: &mut R,
    remaining_budget: u64,
    mode: u32,
) -> Result<u64, ReleaseError> {
    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        opts.mode(mode);
        opts.custom_flags(libc::O_NOFOLLOW);
    }
    let mut file = opts.open(target)?;
    #[cfg(unix)]
    file.set_permissions(fs::Permissions::from_mode(mode))?;

    let mut limited = reader.take(remaining_budget.saturating_add(1));
    let written = io::copy(&mut limited, &mut file)?;
    if written > remaining_budget {
        return Err(ReleaseError::ArchiveLimitExceeded(
            "uncompressed archive size exceeds safety limit".to_owned(),
        ));
    }
    file.sync_all()?;
    Ok(written)
}

fn verify_extracted_layout(executable: &Path, web_dir: &Path) -> Result<(), ReleaseError> {
    let exe_meta = fs::symlink_metadata(executable)?;
    if !exe_meta.file_type().is_file() {
        return Err(ReleaseError::IncompleteArchive(
            "extracted sigo is not a regular file".to_owned(),
        ));
    }
    #[cfg(unix)]
    if (exe_meta.permissions().mode() & 0o111) == 0 {
        return Err(ReleaseError::IncompleteArchive(
            "extracted sigo is not executable".to_owned(),
        ));
    }
    let index_meta = fs::symlink_metadata(web_dir.join("index.html"))?;
    if !index_meta.file_type().is_file() {
        return Err(ReleaseError::IncompleteArchive(
            "extracted web/index.html is not a regular file".to_owned(),
        ));
    }
    Ok(())
}

fn hex_lower(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

#[cfg(test)]
mod tests {
    use std::time::{SystemTime, UNIX_EPOCH};

    use super::*;
    use crate::manifest::{
        MANIFEST_SCHEMA_VERSION, ReleaseKeyPair, ReleaseManifest, TargetArch, TargetPlatform,
        VerifyOptions, sign_manifest, verify_manifest,
    };
    use crate::time::format_rfc3339_utc;

    fn temp_dir(prefix: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("{prefix}-{}-{nanos}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn create_sample_inputs(root: &Path) -> (PathBuf, PathBuf) {
        let exe = root.join("bin-sigo");
        fs::write(&exe, b"#!/bin/sh\necho sigo-release-smoke\n").unwrap();
        #[cfg(unix)]
        fs::set_permissions(&exe, fs::Permissions::from_mode(0o755)).unwrap();

        let web = root.join("web-dist");
        fs::create_dir_all(web.join("assets")).unwrap();
        fs::write(web.join("index.html"), b"<!doctype html><html></html>").unwrap();
        fs::write(
            web.join("_headers"),
            b"/*\n  Cross-Origin-Opener-Policy: same-origin\n",
        )
        .unwrap();
        fs::write(web.join("assets/app.js"), b"console.log('sigo');\n").unwrap();
        (exe, web)
    }

    fn build_custom_tar_gz(path: &Path, write_entries: impl FnOnce(&mut Builder<GzEncoder<File>>)) {
        let file = File::create(path).unwrap();
        let gz = GzEncoder::new(file, Compression::fast());
        let mut builder = Builder::new(gz);
        write_entries(&mut builder);
        let gz = builder.into_inner().unwrap();
        gz.finish().unwrap();
    }

    #[test]
    fn pack_sign_verify_and_extract_round_trip_is_deterministic() {
        let root = temp_dir("sigo-rel-roundtrip");
        let (exe, web) = create_sample_inputs(&root);

        let archive_a = root.join("a.tar.gz");
        let archive_b = root.join("b.tar.gz");
        let packed_a = pack_release_archive(&PackOptions {
            executable_path: exe.clone(),
            web_assets_dir: web.clone(),
            output_path: archive_a.clone(),
        })
        .unwrap();
        let packed_b = pack_release_archive(&PackOptions {
            executable_path: exe,
            web_assets_dir: web,
            output_path: archive_b,
        })
        .unwrap();

        assert_eq!(packed_a.bytes, packed_b.bytes);
        assert_eq!(packed_a.sha256, packed_b.sha256);

        let (keypair, _) = ReleaseKeyPair::generate().unwrap();
        let now = 1_800_000_000;
        let artifact = ReleaseArtifact {
            platform: TargetPlatform::Linux,
            arch: TargetArch::X64,
            filename: "sigo-1.2.3-linux-x64.tar.gz".to_owned(),
            format: "tar.gz".to_owned(),
            bytes: packed_a.bytes,
            sha256: packed_a.sha256,
        };
        let manifest = ReleaseManifest {
            schema_version: MANIFEST_SCHEMA_VERSION,
            version: "1.2.3".to_owned(),
            published_at: format_rfc3339_utc(now - 60),
            expires_at: format_rfc3339_utc(now + 86_400),
            artifacts: vec![artifact],
        };
        let envelope = sign_manifest(&manifest, &keypair).unwrap();
        let verified = verify_manifest(
            &envelope,
            &keypair.public_key_base64url(),
            &VerifyOptions {
                now_unix_secs: Some(now),
                installed_version: None,
            },
        )
        .unwrap();
        let target = verified
            .artifact_for(TargetPlatform::Linux, TargetArch::X64)
            .unwrap();

        let dest = root.join("extracted");
        let extracted =
            verify_and_extract_archive(&archive_a, target, &dest, ArchiveLimits::default())
                .unwrap();

        assert_eq!(
            fs::read(&extracted.executable_path).unwrap(),
            b"#!/bin/sh\necho sigo-release-smoke\n"
        );
        assert_eq!(
            fs::read(extracted.web_assets_dir.join("index.html")).unwrap(),
            b"<!doctype html><html></html>"
        );
        assert_eq!(
            fs::read(extracted.web_assets_dir.join("assets/app.js")).unwrap(),
            b"console.log('sigo');\n"
        );
        #[cfg(unix)]
        {
            let mode = fs::metadata(&extracted.executable_path)
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o755);
        }

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn verify_and_extract_rejects_tampered_archive_without_creating_dest() {
        let root = temp_dir("sigo-rel-tamper");
        let (exe, web) = create_sample_inputs(&root);
        let archive = root.join("release.tar.gz");
        let packed = pack_release_archive(&PackOptions {
            executable_path: exe,
            web_assets_dir: web,
            output_path: archive.clone(),
        })
        .unwrap();

        // Flip one byte in the archive while keeping length identical.
        let mut raw = fs::read(&archive).unwrap();
        let last = raw.len() - 1;
        raw[last] ^= 0xff;
        fs::write(&archive, &raw).unwrap();

        let expected = ReleaseArtifact {
            platform: TargetPlatform::Darwin,
            arch: TargetArch::Arm64,
            filename: "sigo-1.2.3-darwin-arm64.tar.gz".to_owned(),
            format: "tar.gz".to_owned(),
            bytes: packed.bytes,
            sha256: packed.sha256,
        };

        let dest = root.join("out");
        let err = verify_and_extract_archive(&archive, &expected, &dest, ArchiveLimits::default())
            .unwrap_err();
        assert!(matches!(err, ReleaseError::ArchiveDigestMismatch { .. }));
        assert!(!dest.exists());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn extractor_rejects_symlinks_hardlinks_traversal_absolute_and_zip_bombs() {
        let root = temp_dir("sigo-rel-attacks");

        // 1. Symlink entry.
        let sym_archive = root.join("symlink.tar.gz");
        build_custom_tar_gz(&sym_archive, |builder| {
            let mut h = Header::new_gnu();
            h.set_entry_type(EntryType::Symlink);
            h.set_size(0);
            h.set_mode(0o777);
            builder
                .append_link(&mut h, "web/evil-link", "/etc/passwd")
                .unwrap();
        });
        let dest = root.join("out-sym");
        let err =
            extract_archive_hardened(&sym_archive, &dest, ArchiveLimits::default()).unwrap_err();
        assert!(matches!(err, ReleaseError::UnsafeArchiveEntry(_)));
        assert!(!dest.exists());

        // 2. Hard link entry.
        let link_archive = root.join("hardlink.tar.gz");
        build_custom_tar_gz(&link_archive, |builder| {
            let mut h = Header::new_gnu();
            h.set_entry_type(EntryType::Link);
            h.set_size(0);
            h.set_mode(0o644);
            builder.append_link(&mut h, "web/hardlink", "sigo").unwrap();
        });
        let dest = root.join("out-hard");
        let err =
            extract_archive_hardened(&link_archive, &dest, ArchiveLimits::default()).unwrap_err();
        assert!(matches!(err, ReleaseError::UnsafeArchiveEntry(_)));
        assert!(!dest.exists());

        // 3. Path traversal (`web/../../escape`) crafted directly into a tar header.
        let trav_archive = root.join("traversal.tar.gz");
        write_raw_tar_gz_with_path(&trav_archive, b"web/../../escape.txt", b"pwned");
        let dest = root.join("out-trav");
        let err =
            extract_archive_hardened(&trav_archive, &dest, ArchiveLimits::default()).unwrap_err();
        assert!(matches!(err, ReleaseError::UnsafeArchiveEntry(_)));
        assert!(!dest.exists());
        assert!(!root.join("escape.txt").exists());

        // 4. Absolute path (`/tmp/escape.txt`).
        let abs_archive = root.join("absolute.tar.gz");
        write_raw_tar_gz_with_path(&abs_archive, b"/tmp/sigo-abs-escape.txt", b"pwned");
        let dest = root.join("out-abs");
        let err =
            extract_archive_hardened(&abs_archive, &dest, ArchiveLimits::default()).unwrap_err();
        assert!(matches!(err, ReleaseError::UnsafeArchiveEntry(_)));
        assert!(!dest.exists());

        // 5. Disallowed top-level path (`evil.sh`).
        let rogue_archive = root.join("rogue.tar.gz");
        write_raw_tar_gz_with_path(&rogue_archive, b"evil.sh", b"#!/bin/sh");
        let dest = root.join("out-rogue");
        let err =
            extract_archive_hardened(&rogue_archive, &dest, ArchiveLimits::default()).unwrap_err();
        assert!(matches!(err, ReleaseError::UnsafeArchiveEntry(_)));
        assert!(!dest.exists());

        // 6. Uncompressed byte budget exceeded (zip bomb defense).
        let bomb_archive = root.join("bomb.tar.gz");
        let big = vec![b'A'; 4096];
        write_raw_tar_gz_with_path(&bomb_archive, b"sigo", &big);
        let dest = root.join("out-bomb");
        let err = extract_archive_hardened(
            &bomb_archive,
            &dest,
            ArchiveLimits {
                max_total_bytes: 1024,
                max_entries: 100,
            },
        )
        .unwrap_err();
        assert!(matches!(err, ReleaseError::ArchiveLimitExceeded(_)));
        assert!(!dest.exists());

        let _ = fs::remove_dir_all(&root);
    }

    // Crafts a raw ustar tar header directly so `tar::Builder`'s own path checks don't block us
    // from synthesizing adversarial inputs (absolute paths, `..` traversal).
    fn write_raw_tar_gz_with_path(out_path: &Path, entry_name: &[u8], payload: &[u8]) {
        let mut header = [0u8; 512];
        header[..entry_name.len()].copy_from_slice(entry_name);
        header[100..108].copy_from_slice(b"0000644\0");
        header[108..116].copy_from_slice(b"0000000\0");
        header[116..124].copy_from_slice(b"0000000\0");
        let size_octal = format!("{:011o}\0", payload.len());
        header[124..136].copy_from_slice(size_octal.as_bytes());
        header[136..148].copy_from_slice(b"00000000000\0");
        header[148..156].fill(b' ');
        header[156] = b'0'; // Regular file
        header[257..263].copy_from_slice(b"ustar\0");
        header[263..265].copy_from_slice(b"00");
        let cksum: u32 = header.iter().map(|&b| u32::from(b)).sum();
        let cksum_str = format!("{cksum:06o}\0 ");
        header[148..156].copy_from_slice(cksum_str.as_bytes());

        let file = File::create(out_path).unwrap();
        let mut gz = GzEncoder::new(file, Compression::fast());
        gz.write_all(&header).unwrap();
        gz.write_all(payload).unwrap();
        let pad = (512 - (payload.len() % 512)) % 512;
        if pad > 0 {
            gz.write_all(&vec![0u8; pad]).unwrap();
        }
        gz.write_all(&[0u8; 1024]).unwrap();
        gz.finish().unwrap();
    }
}

/// Path-validation properties (ADR-0085 section 2, P1 item 7). They live here because the validator
/// is private.
#[cfg(test)]
mod prop_tests {
    use proptest::collection::vec;
    use proptest::prelude::*;
    use proptest::sample::select;
    use sigo_types::test_support::PropTier;

    use super::*;

    fn entry_type() -> impl Strategy<Value = EntryType> {
        select(vec![EntryType::Regular, EntryType::Directory])
    }

    /// A path segment the validator must accept anywhere below `web/`.
    fn safe_segment() -> impl Strategy<Value = String> {
        let ch = prop_oneof![
            4 => proptest::char::range('a', 'z'),
            2 => select(vec!['.', '-', '_', ' ', ':', '~', '%']),
            2 => proptest::char::range('\u{4e00}', '\u{9fff}'),
        ];
        vec(ch, 1..8)
            .prop_map(String::from_iter)
            .prop_filter("dot segment", |segment| segment != "." && segment != "..")
    }

    /// Arbitrary bytes, arbitrary text, and near-valid paths with hostile segments.
    fn raw_path() -> impl Strategy<Value = Vec<u8>> {
        let hostile = select(vec![
            "", ".", "..", "/", "\\", "..\\", "\0", "\n", "\u{7f}", "\u{85}", "C:", "sigo", "web",
        ])
        .prop_map(str::to_owned);
        let segments = vec(prop_oneof![2 => hostile, 3 => safe_segment()], 0..4);
        let near_valid = (select(vec!["sigo", "web", "web/", "/web", ""]), segments).prop_map(
            |(root, segments)| {
                let mut parts = vec![root.to_owned()];
                parts.extend(segments);
                parts.join("/").into_bytes()
            },
        );
        prop_oneof![
            1 => vec(any::<u8>(), 0..64),
            1 => any::<String>().prop_map(String::into_bytes),
            6 => near_valid,
        ]
    }

    proptest! {
        #![proptest_config(sigo_types::proptest_config!(PropTier::Unit))]

        #[test]
        fn prop_accepted_archive_paths_stay_inside_the_release_layout(
            raw in raw_path(),
            entry_type in entry_type(),
        ) {
            if let Ok(rel) = validate_archive_entry_path(&raw, entry_type) {
                match rel.as_str() {
                    "sigo" => prop_assert_eq!(entry_type, EntryType::Regular),
                    "web" => prop_assert_eq!(entry_type, EntryType::Directory),
                    _ => prop_assert!(rel.starts_with("web/"), "outside the layout: {:?}", rel),
                }
                prop_assert!(!rel.contains('\\') && !rel.contains(char::is_control));
                prop_assert!(rel.split('/').all(|segment| !matches!(segment, "" | "." | "..")));

                let dest = Path::new("/release");
                let target = dest.join(&rel);
                let inside = target.strip_prefix(dest).unwrap();
                prop_assert!(inside.components().all(|c| matches!(c, Component::Normal(_))));
                prop_assert_eq!(inside, Path::new(&rel));
            }
        }

        #[test]
        fn prop_safe_web_paths_are_accepted_unchanged(
            segments in vec(safe_segment(), 1..5),
            entry_type in entry_type(),
        ) {
            let path = format!("web/{}", segments.join("/"));
            let raw = match entry_type {
                EntryType::Directory => format!("{path}/"),
                _ => path.clone(),
            };
            prop_assert_eq!(
                validate_archive_entry_path(raw.as_bytes(), entry_type).unwrap(),
                path
            );
        }
    }
}
