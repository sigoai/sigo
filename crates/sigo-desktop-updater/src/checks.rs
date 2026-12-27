//! Network and archive IO only. The owner applies results to the current preferences.
use super::*;
use machine::Offer;

pub(super) async fn fetch_offer(config: UpdaterConfig) -> Option<Offer> {
    let public_key = config
        .public_key
        .as_deref()
        .filter(|k| !k.trim().is_empty())?;

    let Ok(current_semver) = SemVer::parse(&config.current_version) else {
        return None;
    };

    let Ok(feed_url) = parse_feed_url(&config.feed_url, config.allow_loopback_http) else {
        return None;
    };

    let Ok(client) = build_anonymous_http_client(MANIFEST_TIMEOUT) else {
        return None;
    };

    let verify_opts = DesktopVerifyOptions {
        now_unix_secs: None,
        allow_loopback_http: config.allow_loopback_http,
    };

    // 1. Fetch and verify Sigo-owned signed `minimum-version.json` beside `latest.json`.
    let min_policy = match fetch_minimum_version(&client, &feed_url, public_key, &verify_opts).await
    {
        Ok(policy) => policy,
        Err(err) => {
            tracing::warn!(error = %err, "minimum-version policy verification failed");
            return None;
        }
    };

    if let Some(policy) = min_policy
        && let Ok(min_semver) = SemVer::parse(&policy.minimum_version)
        && min_semver > current_semver
    {
        return Some(Offer::Required(policy));
    }

    // 2. Fetch and verify signed `latest.json` + `latest.json.sig`.
    let manifest =
        match fetch_signed_nsh_manifest(&client, &feed_url, public_key, &verify_opts).await {
            Ok(manifest) => manifest,
            Err(err) => {
                tracing::warn!(error = %err, "desktop update manifest verification failed");
                return None;
            }
        };

    let Ok(candidate_semver) = SemVer::parse(&manifest.version) else {
        return None;
    };
    if candidate_semver <= current_semver {
        return Some(Offer::Current);
    }
    let Some(asset) = manifest.macos_arm64_asset().cloned() else {
        return Some(Offer::Paused);
    };
    let resolved_asset_url = resolve_relative_url(&feed_url, &asset.url);
    let Ok(resolved_asset_url) = resolved_asset_url else {
        return None;
    };

    let release_notes_url = manifest.release_notes_url.clone().unwrap_or_else(|| {
        format!(
            "https://github.com/sigoai/sigo/releases/tag/desktop-v{}",
            manifest.version
        )
    });
    let download_url = if asset.sha256.is_some() {
        release_notes_url.clone()
    } else {
        resolved_asset_url.to_string()
    };
    let can_auto_download = asset.sha256.is_some();

    let candidate = CandidateRelease {
        version: manifest.version.clone(),
        release_notes_url,
        download_url,
        archive_url: can_auto_download.then(|| resolved_asset_url.to_string()),
        archive_sha256: asset.sha256.clone(),
        archive_size: asset.size,
        staged_archive_path: None,
        install_failed: false,
    };

    Some(Offer::Available(
        candidate,
        manifest.notes.unwrap_or_default(),
    ))
}

pub(super) async fn fetch_archive(
    candidate: CandidateRelease,
    data_dir: PathBuf,
    allow_loopback_http: bool,
    progress: watch::Sender<u32>,
) -> Option<PathBuf> {
    let (Some(archive_url_str), Some(expected_sha256)) = (
        candidate.archive_url.as_deref(),
        candidate.archive_sha256.as_deref(),
    ) else {
        return None;
    };

    let Ok(archive_url) = parse_feed_url(archive_url_str, allow_loopback_http) else {
        return None;
    };
    let Ok(client) = build_anonymous_http_client(ARCHIVE_TIMEOUT) else {
        return None;
    };

    let mut response = match client.get(archive_url).send().await {
        Ok(resp) if resp.status().is_success() => resp,
        _ => return None,
    };

    let staged_dir = data_dir.join("staged");
    if tokio::fs::create_dir_all(&staged_dir).await.is_err() {
        return None;
    }
    let dest_path = staged_dir.join(format!("Sigo-{}-macos-aarch64.tar.gz", candidate.version));
    let tmp_path = staged_dir.join(format!(
        "Sigo-{}-macos-aarch64.tar.gz.part",
        candidate.version
    ));

    let mut options = tokio::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    options.mode(0o600);
    let Ok(mut file) = options.open(&tmp_path).await else {
        return None;
    };

    let total_expected = candidate
        .archive_size
        .or_else(|| response.content_length())
        .unwrap_or(0);
    let max_bytes = candidate
        .archive_size
        .unwrap_or(MAX_ARCHIVE_BYTES)
        .min(MAX_ARCHIVE_BYTES);

    let mut hasher = Sha256::new();
    let mut downloaded: u64 = 0;
    let mut last_reported_pct: u32 = 0;

    loop {
        match response.chunk().await {
            Ok(Some(chunk)) => {
                downloaded = downloaded.saturating_add(chunk.len() as u64);
                if downloaded > max_bytes {
                    let _ = tokio::fs::remove_file(&tmp_path).await;
                    return None;
                }
                if file.write_all(&chunk).await.is_err() {
                    let _ = tokio::fs::remove_file(&tmp_path).await;
                    return None;
                }
                hasher.update(&chunk);
                if let Some(raw_pct) = downloaded.saturating_mul(100).checked_div(total_expected) {
                    let pct = raw_pct.min(99) as u32;
                    if pct > last_reported_pct {
                        last_reported_pct = pct;
                        progress.send_replace(pct);
                    }
                }
            }
            Ok(None) => break,
            Err(_) => {
                let _ = tokio::fs::remove_file(&tmp_path).await;
                return None;
            }
        }
    }

    if file.flush().await.is_err() {
        let _ = tokio::fs::remove_file(&tmp_path).await;
        return None;
    }
    drop(file);

    if let Some(expected_size) = candidate.archive_size
        && downloaded != expected_size
    {
        let _ = tokio::fs::remove_file(&tmp_path).await;
        return None;
    }

    let actual_sha256 = hex_lower(&hasher.finalize());
    if actual_sha256 != expected_sha256.to_ascii_lowercase() {
        tracing::warn!(
            expected = expected_sha256,
            actual = actual_sha256,
            "downloaded desktop update archive SHA-256 mismatch"
        );
        let _ = tokio::fs::remove_file(&tmp_path).await;
        return None;
    }

    if tokio::fs::rename(&tmp_path, &dest_path).await.is_err() {
        let _ = tokio::fs::remove_file(&tmp_path).await;
        return None;
    }

    Some(dest_path)
}
