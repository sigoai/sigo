//! CLI tool for packing, Ed25519-signing, verifying, and safely extracting Sigo Rust release
//! archives in CI and local verification (ADR-0072).

use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use serde::Serialize;
use sigo_release::{
    ArchiveLimits, MANIFEST_SCHEMA_VERSION, PackOptions, ReleaseArtifact, ReleaseError,
    ReleaseKeyPair, ReleaseManifest, SemVer, SignedManifestEnvelope, TargetArch, TargetPlatform,
    VerifyOptions, format_rfc3339_utc, now_unix_secs, pack_release_archive, sign_manifest,
    verify_and_extract_archive, verify_manifest,
};
use sigo_types::error::{DomainError, ErrorKind, IntoDomainError, codes};
use sigo_types::version::InvalidSemVer;

mod output;

#[derive(Debug, thiserror::Error)]
enum CliError {
    #[error("{0}")]
    Usage(String),
    #[error(transparent)]
    Release(#[from] ReleaseError),
    #[error(transparent)]
    Json(#[from] serde_json::Error),
    #[error(transparent)]
    Io(#[from] std::io::Error),
}

impl From<InvalidSemVer> for CliError {
    fn from(error: InvalidSemVer) -> Self {
        Self::Release(error.into())
    }
}

impl From<&str> for CliError {
    fn from(message: &str) -> Self {
        Self::Usage(message.to_owned())
    }
}

impl From<String> for CliError {
    fn from(message: String) -> Self {
        Self::Usage(message)
    }
}

impl IntoDomainError for CliError {
    fn into_domain_error(self) -> DomainError {
        match self {
            Self::Usage(message) => {
                DomainError::new(ErrorKind::InvalidArgument, codes::INVALID_REQUEST, message)
            }
            Self::Release(err) => err.into_domain_error(),
            Self::Json(err) => DomainError::new(
                ErrorKind::InvalidArgument,
                codes::INVALID_REQUEST,
                err.to_string(),
            ),
            Self::Io(err) => {
                DomainError::new(ErrorKind::Internal, codes::INTERNAL_ERROR, err.to_string())
            }
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct KeygenOutput {
    public_key: String,
    pkcs8_base64: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PackOutput {
    archive: String,
    bytes: u64,
    sha256: String,
    entry_count: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct VerifyOutput {
    version: String,
    published_at: String,
    expires_at: String,
    artifacts: usize,
}

fn main() -> ExitCode {
    let args: Vec<String> = env::args().skip(1).collect();
    match run(&args) {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            output::message(format_args!(
                "sigo-release error: {}",
                DomainError::from(err)
            ));
            ExitCode::FAILURE
        }
    }
}

fn run(args: &[String]) -> Result<(), CliError> {
    let Some((cmd, rest)) = args.split_first() else {
        print_usage();
        return Err("missing subcommand".into());
    };
    match cmd.as_str() {
        "keygen" => cmd_keygen(),
        "pack" => cmd_pack(rest),
        "sign" => cmd_sign(rest),
        "verify" => cmd_verify(rest),
        "extract" => cmd_extract(rest),
        "-h" | "--help" | "help" => {
            print_usage();
            Ok(())
        }
        other => {
            print_usage();
            Err(format!("unknown subcommand: {other}").into())
        }
    }
}

fn print_usage() {
    output::message(
        "Usage:
  sigo-release keygen
  sigo-release pack --binary <path> --web-dir <dir> --output <archive.tar.gz>
  sigo-release sign --version <X.Y.Z> --ttl-days <1..365> --output <manifest.json> \\
      --artifact <platform-arch>=<archive.tar.gz> [--artifact ...]
      (reads SIGO_RUNTIME_SIGNING_KEY and optional SIGO_RUNTIME_PUBLIC_KEY from env)
  sigo-release verify --manifest <manifest.json> --public-key <base64url> \\
      [--installed-version <X.Y.Z>] [--now <unix-secs>] [--archive <platform-arch>=<path> ...]
  sigo-release extract --manifest <manifest.json> --public-key <base64url> \\
      --target <platform-arch> --archive <archive.tar.gz> --dest <dir> \\
      [--installed-version <X.Y.Z>] [--now <unix-secs>]",
    );
}

fn cmd_keygen() -> Result<(), CliError> {
    let (keypair, pkcs8_base64) = ReleaseKeyPair::generate()?;
    let out = KeygenOutput {
        public_key: keypair.public_key_base64url(),
        pkcs8_base64,
    };
    output::result(serde_json::to_string_pretty(&out)?);
    Ok(())
}

fn cmd_pack(args: &[String]) -> Result<(), CliError> {
    let mut binary: Option<PathBuf> = None;
    let mut web_dir: Option<PathBuf> = None;
    let mut output: Option<PathBuf> = None;

    let mut i = 0;
    while let Some(arg) = args.get(i) {
        match arg.as_str() {
            "--binary" => {
                binary = Some(PathBuf::from(next_value(args, &mut i, "--binary")?));
            }
            "--web-dir" => {
                web_dir = Some(PathBuf::from(next_value(args, &mut i, "--web-dir")?));
            }
            "--output" => {
                output = Some(PathBuf::from(next_value(args, &mut i, "--output")?));
            }
            other => return Err(format!("unknown option for pack: {other}").into()),
        }
        i += 1;
    }

    let packed = pack_release_archive(&PackOptions {
        executable_path: binary.ok_or("missing --binary")?,
        web_assets_dir: web_dir.ok_or("missing --web-dir")?,
        output_path: output.ok_or("missing --output")?,
    })?;

    let out = PackOutput {
        archive: packed.output_path.to_string_lossy().into_owned(),
        bytes: packed.bytes,
        sha256: packed.sha256,
        entry_count: packed.entry_count,
    };
    output::result(serde_json::to_string_pretty(&out)?);
    Ok(())
}

fn cmd_sign(args: &[String]) -> Result<(), CliError> {
    let mut version: Option<String> = None;
    let mut ttl_days: u64 = 30;
    let mut output: Option<PathBuf> = None;
    let mut artifact_specs: Vec<String> = Vec::new();
    let mut now_override: Option<u64> = None;

    let mut i = 0;
    while let Some(arg) = args.get(i) {
        match arg.as_str() {
            "--version" => version = Some(next_value(args, &mut i, "--version")?.to_owned()),
            "--ttl-days" => {
                ttl_days = next_value(args, &mut i, "--ttl-days")?
                    .parse::<u64>()
                    .map_err(|_| "invalid --ttl-days")?;
            }
            "--output" => output = Some(PathBuf::from(next_value(args, &mut i, "--output")?)),
            "--artifact" => {
                artifact_specs.push(next_value(args, &mut i, "--artifact")?.to_owned());
            }
            "--now" => {
                now_override = Some(
                    next_value(args, &mut i, "--now")?
                        .parse::<u64>()
                        .map_err(|_| "invalid --now")?,
                );
            }
            other => return Err(format!("unknown option for sign: {other}").into()),
        }
        i += 1;
    }

    let version_str = version.ok_or("missing --version")?;
    SemVer::parse(&version_str)?;
    if ttl_days == 0 || ttl_days > 365 {
        return Err("--ttl-days must be between 1 and 365".into());
    }
    if artifact_specs.is_empty() {
        return Err("at least one --artifact <platform-arch>=<path> is required".into());
    }
    let output_path = output.ok_or("missing --output")?;

    let signing_key = env::var("SIGO_RUNTIME_SIGNING_KEY")
        .ok()
        .filter(|s| !s.is_empty())
        .ok_or("SIGO_RUNTIME_SIGNING_KEY environment variable is required")?;
    let keypair = ReleaseKeyPair::from_pkcs8_base64(&signing_key)?;

    if let Ok(expected_pub) = env::var("SIGO_RUNTIME_PUBLIC_KEY")
        && !expected_pub.trim().is_empty()
        && expected_pub.trim() != keypair.public_key_base64url()
    {
        return Err("SIGO_RUNTIME_SIGNING_KEY does not match SIGO_RUNTIME_PUBLIC_KEY".into());
    }

    let mut artifacts = Vec::with_capacity(artifact_specs.len());
    for spec in &artifact_specs {
        let (target_str, path_str) = spec
            .split_once('=')
            .ok_or_else(|| format!("expected <platform-arch>=<path>, got {spec}"))?;
        let (platform, arch) = parse_target(target_str)?;
        let archive_path = Path::new(path_str);
        let filename = archive_path
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or_else(|| format!("invalid archive filename: {path_str}"))?
            .to_owned();
        let (bytes, sha256) = sigo_release::archive::file_size_and_sha256(archive_path)?;
        artifacts.push(ReleaseArtifact {
            platform,
            arch,
            filename,
            format: "tar.gz".to_owned(),
            bytes,
            sha256,
        });
    }

    let published = now_override.unwrap_or_else(now_unix_secs);
    let expires = published
        .checked_add(ttl_days * 86_400)
        .ok_or("expiry timestamp overflow")?;
    let manifest = ReleaseManifest {
        schema_version: MANIFEST_SCHEMA_VERSION,
        version: version_str,
        published_at: format_rfc3339_utc(published),
        expires_at: format_rfc3339_utc(expires),
        artifacts,
    };

    let envelope = sign_manifest(&manifest, &keypair)?;
    verify_manifest(
        &envelope,
        &keypair.public_key_base64url(),
        &VerifyOptions {
            now_unix_secs: Some(published),
            installed_version: None,
        },
    )?;

    if let Some(parent) = output_path.parent()
        && !parent.as_os_str().is_empty()
    {
        fs::create_dir_all(parent)?;
    }
    let mut encoded = serde_json::to_string_pretty(&envelope)?;
    encoded.push('\n');
    fs::write(&output_path, encoded)?;

    let summary = VerifyOutput {
        version: manifest.version,
        published_at: manifest.published_at,
        expires_at: manifest.expires_at,
        artifacts: manifest.artifacts.len(),
    };
    output::result(serde_json::to_string_pretty(&summary)?);
    Ok(())
}

fn cmd_verify(args: &[String]) -> Result<(), CliError> {
    let mut manifest_path: Option<PathBuf> = None;
    let mut public_key: Option<String> = None;
    let mut installed_version: Option<SemVer> = None;
    let mut now_override: Option<u64> = None;
    let mut archive_specs: Vec<String> = Vec::new();

    let mut i = 0;
    while let Some(arg) = args.get(i) {
        match arg.as_str() {
            "--manifest" => {
                manifest_path = Some(PathBuf::from(next_value(args, &mut i, "--manifest")?));
            }
            "--public-key" => {
                public_key = Some(next_value(args, &mut i, "--public-key")?.to_owned());
            }
            "--installed-version" => {
                installed_version = Some(SemVer::parse(next_value(
                    args,
                    &mut i,
                    "--installed-version",
                )?)?);
            }
            "--now" => {
                now_override = Some(
                    next_value(args, &mut i, "--now")?
                        .parse::<u64>()
                        .map_err(|_| "invalid --now")?,
                );
            }
            "--archive" => {
                archive_specs.push(next_value(args, &mut i, "--archive")?.to_owned());
            }
            other => return Err(format!("unknown option for verify: {other}").into()),
        }
        i += 1;
    }

    let manifest_raw = fs::read_to_string(manifest_path.ok_or("missing --manifest")?)?;
    let envelope: SignedManifestEnvelope = serde_json::from_str(&manifest_raw)?;
    let pub_key = public_key.ok_or("missing --public-key")?;
    let manifest = verify_manifest(
        &envelope,
        &pub_key,
        &VerifyOptions {
            now_unix_secs: now_override,
            installed_version,
        },
    )?;

    for spec in &archive_specs {
        let (target_str, path_str) = spec
            .split_once('=')
            .ok_or_else(|| format!("expected <platform-arch>=<path>, got {spec}"))?;
        let (platform, arch) = parse_target(target_str)?;
        let artifact = manifest.artifact_for(platform, arch)?;
        sigo_release::verify_archive_digest(Path::new(path_str), artifact)?;
    }

    let summary = VerifyOutput {
        version: manifest.version,
        published_at: manifest.published_at,
        expires_at: manifest.expires_at,
        artifacts: manifest.artifacts.len(),
    };
    output::result(serde_json::to_string_pretty(&summary)?);
    Ok(())
}

fn cmd_extract(args: &[String]) -> Result<(), CliError> {
    let mut manifest_path: Option<PathBuf> = None;
    let mut public_key: Option<String> = None;
    let mut target_str: Option<String> = None;
    let mut archive_path: Option<PathBuf> = None;
    let mut dest_dir: Option<PathBuf> = None;
    let mut installed_version: Option<SemVer> = None;
    let mut now_override: Option<u64> = None;

    let mut i = 0;
    while let Some(arg) = args.get(i) {
        match arg.as_str() {
            "--manifest" => {
                manifest_path = Some(PathBuf::from(next_value(args, &mut i, "--manifest")?));
            }
            "--public-key" => {
                public_key = Some(next_value(args, &mut i, "--public-key")?.to_owned());
            }
            "--target" => target_str = Some(next_value(args, &mut i, "--target")?.to_owned()),
            "--archive" => {
                archive_path = Some(PathBuf::from(next_value(args, &mut i, "--archive")?));
            }
            "--dest" => dest_dir = Some(PathBuf::from(next_value(args, &mut i, "--dest")?)),
            "--installed-version" => {
                installed_version = Some(SemVer::parse(next_value(
                    args,
                    &mut i,
                    "--installed-version",
                )?)?);
            }
            "--now" => {
                now_override = Some(
                    next_value(args, &mut i, "--now")?
                        .parse::<u64>()
                        .map_err(|_| "invalid --now")?,
                );
            }
            other => return Err(format!("unknown option for extract: {other}").into()),
        }
        i += 1;
    }

    let manifest_raw = fs::read_to_string(manifest_path.ok_or("missing --manifest")?)?;
    let envelope: SignedManifestEnvelope = serde_json::from_str(&manifest_raw)?;
    let pub_key = public_key.ok_or("missing --public-key")?;
    let manifest = verify_manifest(
        &envelope,
        &pub_key,
        &VerifyOptions {
            now_unix_secs: now_override,
            installed_version,
        },
    )?;

    let (platform, arch) = parse_target(&target_str.ok_or("missing --target")?)?;
    let artifact = manifest.artifact_for(platform, arch)?;
    let extracted = verify_and_extract_archive(
        &archive_path.ok_or("missing --archive")?,
        artifact,
        &dest_dir.ok_or("missing --dest")?,
        ArchiveLimits::default(),
    )?;

    output::result(serde_json::json!({
        "rootDir": extracted.root_dir,
        "executablePath": extracted.executable_path,
        "webAssetsDir": extracted.web_assets_dir,
        "extractedEntries": extracted.extracted_entries,
        "extractedBytes": extracted.extracted_bytes,
    }));
    Ok(())
}

fn next_value<'a>(args: &'a [String], index: &mut usize, flag: &str) -> Result<&'a str, CliError> {
    *index += 1;
    args.get(*index)
        .map(String::as_str)
        .ok_or_else(|| format!("missing value for {flag}").into())
}

fn parse_target(raw: &str) -> Result<(TargetPlatform, TargetArch), CliError> {
    let (p, a) = raw
        .split_once('-')
        .ok_or_else(|| format!("invalid target '{raw}', expected <darwin|linux>-<arm64|x64>"))?;
    Ok((TargetPlatform::parse(p)?, TargetArch::parse(a)?))
}
