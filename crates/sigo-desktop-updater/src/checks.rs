use super::*;

impl UpdaterStore {
    /// Starts an asynchronous update check on the owned Tokio runtime.
    pub fn spawn_check(
        &self,
        runtime: &impl UpdateTasks,
        manual: bool,
    ) -> Result<UpdaterSnapshot, UpdaterError> {
        let Ok(operation) = Arc::clone(&self.operation).try_lock_owned() else {
            return self.snapshot();
        };
        let current_snapshot = self.snapshot()?;
        if current_snapshot.disabled
            || current_snapshot.restarting
            || current_snapshot.kind() == UpdaterStateKind::ReadyToRestart
        {
            return Ok(current_snapshot);
        }
        let checking = self.begin_check(manual)?;
        let store = self.clone();
        runtime.spawn_tracked(async move {
            let _operation = operation;
            store.run_check_locked(manual, false).await;
        });
        Ok(checking)
    }

    /// Checks and explicitly downloads, regardless of the automatic preference.
    pub fn spawn_check_and_download(
        &self,
        runtime: &impl UpdateTasks,
    ) -> Result<UpdaterSnapshot, UpdaterError> {
        let Ok(operation) = Arc::clone(&self.operation).try_lock_owned() else {
            return self.snapshot();
        };
        let current = self.snapshot()?;
        if current.disabled
            || current.restarting
            || current.kind() == UpdaterStateKind::ReadyToRestart
        {
            return Ok(current);
        }
        let checking = self.begin_check(true)?;
        let store = self.clone();
        runtime.spawn_tracked(async move {
            let _operation = operation;
            let checked = store.run_check_locked(true, true).await;
            if matches!(
                checked.state.as_str(),
                "available" | "minimumVersionRequired"
            ) {
                if store.open_download_url().is_err() {
                    let _ = store.state.mutate(|inner| {
                        inner.snapshot.error_message =
                            String::from("Could not open the Desktop download page.");
                    });
                }
            } else if checked.kind() == UpdaterStateKind::UpToDate {
                let _ = store.state.mutate(|inner| {
                    inner.snapshot.error_message =
                        String::from("No newer Desktop version is available.");
                });
            } else if checked.kind() == UpdaterStateKind::Paused {
                let _ = store.state.mutate(|inner| {
                    inner.snapshot.error_message =
                        String::from("Desktop updates are currently paused.");
                });
            }
        });
        Ok(checking)
    }

    /// Executes the full anonymous HTTP feed & minimum-version check asynchronously.
    pub async fn run_check(&self, manual: bool) -> UpdaterSnapshot {
        let Ok(_operation) = self.operation.try_lock() else {
            return self.snapshot_or_fallback();
        };
        let current = self.snapshot_or_fallback();
        if current.disabled
            || current.restarting
            || current.kind() == UpdaterStateKind::ReadyToRestart
        {
            return current;
        }
        let _ = self.begin_check(manual);
        self.run_check_locked(manual, false).await
    }

    /// Shows that a check runs. A background check changes nothing that the user can act on or has
    /// not read yet, such as an available update or the notice of a completed one.
    pub(super) fn begin_check(&self, manual: bool) -> Result<UpdaterSnapshot, UpdaterError> {
        self.state.mutate(|inner| {
            if manual
                || matches!(
                    inner.snapshot.kind(),
                    UpdaterStateKind::UpToDate | UpdaterStateKind::Paused | UpdaterStateKind::Error
                )
            {
                inner.snapshot.state = UpdaterStateKind::Checking;
                inner.snapshot.error_message.clear();
            }
        })
    }

    pub(super) async fn run_check_locked(
        &self,
        manual: bool,
        download_requested: bool,
    ) -> UpdaterSnapshot {
        let config = match self.state.inner.read() {
            Ok(guard) => {
                if guard.config.disabled
                    || guard.snapshot.restarting
                    || guard.snapshot.kind() == UpdaterStateKind::ReadyToRestart
                {
                    return guard.snapshot.clone();
                }
                guard.config.clone()
            }
            Err(_) => {
                return UpdaterSnapshot {
                    state: UpdaterStateKind::Error,
                    current_version: APP_VERSION.to_owned(),
                    available_version: String::new(),
                    minimum_version: String::new(),
                    release_notes: String::new(),
                    release_notes_url: String::new(),
                    download_url: String::new(),
                    progress_percent: 0,
                    error_message: REDACTED_CHECK_ERROR.to_owned(),
                    auto_check: true,
                    dismissed_version: String::new(),
                    toast_visible: false,
                    banner_required: false,
                    restarting: false,
                    suppress_connection_notices: false,
                    menu_label: String::from("Check for Updates..."),
                    menu_enabled: true,
                    disabled: false,
                    revision: 0,
                };
            }
        };

        let Some(public_key) = config
            .public_key
            .as_deref()
            .filter(|k| !k.trim().is_empty())
        else {
            return self.finish_check_error(manual);
        };

        let Ok(current_semver) = SemVer::parse(&config.current_version) else {
            return self.finish_check_error(manual);
        };

        let Ok(feed_url) = parse_feed_url(&config.feed_url, config.allow_loopback_http) else {
            return self.finish_check_error(manual);
        };

        let Ok(client) = build_anonymous_http_client(MANIFEST_TIMEOUT) else {
            return self.finish_check_error(manual);
        };

        let verify_opts = DesktopVerifyOptions {
            now_unix_secs: None,
            allow_loopback_http: config.allow_loopback_http,
        };

        // 1. Fetch and verify Sigo-owned signed `minimum-version.json` beside `latest.json`.
        let min_policy =
            match fetch_minimum_version(&client, &feed_url, public_key, &verify_opts).await {
                Ok(policy) => policy,
                Err(err) => {
                    tracing::warn!(error = %err, "minimum-version policy verification failed");
                    return self.finish_check_error(manual);
                }
            };

        if let Some(policy) = min_policy
            && let Ok(min_semver) = SemVer::parse(&policy.minimum_version)
            && min_semver > current_semver
        {
            self.record_completed_check();
            return self
                .apply_minimum_version_required(policy)
                .unwrap_or_else(|_| self.snapshot_or_fallback());
        }

        // 2. Fetch and verify signed `latest.json` + `latest.json.sig`.
        let manifest =
            match fetch_signed_nsh_manifest(&client, &feed_url, public_key, &verify_opts).await {
                Ok(manifest) => manifest,
                Err(err) => {
                    tracing::warn!(error = %err, "desktop update manifest verification failed");
                    return self.finish_check_error(manual);
                }
            };

        let Ok(candidate_semver) = SemVer::parse(&manifest.version) else {
            return self.finish_check_error(manual);
        };
        self.record_completed_check();

        let offers_update =
            candidate_semver > current_semver && manifest.macos_arm64_asset().is_some();
        if !manual && !offers_update && self.shows_update_complete() {
            return self.snapshot_or_fallback();
        }

        if candidate_semver <= current_semver {
            return self
                .state
                .mutate(|inner| {
                    inner.candidate = None;
                    inner.snapshot.state = UpdaterStateKind::UpToDate;
                    inner.snapshot.available_version.clear();
                    inner.snapshot.minimum_version.clear();
                    inner.snapshot.release_notes.clear();
                    inner.snapshot.release_notes_url.clear();
                    inner.snapshot.download_url.clear();
                    inner.snapshot.progress_percent = 0;
                    inner.snapshot.error_message.clear();
                    inner.snapshot.banner_required = false;
                    inner.snapshot.toast_visible = false;
                })
                .unwrap_or_else(|_| self.snapshot_or_fallback());
        }

        let Some(asset) = manifest.macos_arm64_asset().cloned() else {
            // Feed does not offer a macOS arm64 update (paused / withheld).
            return self
                .state
                .mutate(|inner| {
                    inner.candidate = None;
                    inner.snapshot.state = UpdaterStateKind::Paused;
                    inner.snapshot.available_version.clear();
                    inner.snapshot.error_message.clear();
                    inner.snapshot.toast_visible = false;
                })
                .unwrap_or_else(|_| self.snapshot_or_fallback());
        };

        let resolved_asset_url = resolve_relative_url(&feed_url, &asset.url);
        let Ok(resolved_asset_url) = resolved_asset_url else {
            return self.finish_check_error(manual);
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
            release_notes_url: release_notes_url.clone(),
            download_url: download_url.clone(),
            archive_url: can_auto_download.then(|| resolved_asset_url.to_string()),
            archive_sha256: asset.sha256.clone(),
            archive_size: asset.size,
            staged_archive_path: None,
            install_failed: false,
        };

        let auto_check = match self.state.mutate(|inner| {
            inner.candidate = Some(candidate);
            inner.snapshot.state = UpdaterStateKind::Available;
            inner.snapshot.available_version = manifest.version.clone();
            inner.snapshot.minimum_version.clear();
            inner.snapshot.release_notes = manifest.notes.clone().unwrap_or_default();
            inner.snapshot.release_notes_url = release_notes_url;
            inner.snapshot.download_url = download_url;
            inner.snapshot.progress_percent = 0;
            inner.snapshot.error_message.clear();
            inner.snapshot.banner_required = false;
            inner.snapshot.toast_visible =
                inner.preferences.dismissed_version.as_deref() != Some(manifest.version.as_str());
        }) {
            Ok(snap) => snap.auto_check,
            Err(_) => return self.snapshot_or_fallback(),
        };

        if (auto_check || download_requested) && can_auto_download {
            return self.run_download_locked().await;
        }

        self.snapshot_or_fallback()
    }

    pub(super) fn record_completed_check(&self) {
        if let Ok(mut inner) = self.state.inner.write() {
            inner.last_check = Some(SystemTime::now());
        }
    }

    pub(super) fn shows_update_complete(&self) -> bool {
        self.snapshot_or_fallback().kind() == UpdaterStateKind::UpdateComplete
    }

    /// Starts downloading the currently available archive asynchronously on the owned runtime.
    pub fn spawn_download(
        &self,
        runtime: &impl UpdateTasks,
    ) -> Result<UpdaterSnapshot, UpdaterError> {
        let Ok(operation) = Arc::clone(&self.operation).try_lock_owned() else {
            return self.snapshot();
        };
        let (has_archive, download_url) = {
            let guard = self.state.read()?;
            if guard.snapshot.restarting
                || guard.snapshot.kind() == UpdaterStateKind::ReadyToRestart
            {
                return Ok(guard.snapshot.clone());
            }
            match &guard.candidate {
                Some(candidate) => (
                    candidate.archive_url.is_some() && candidate.archive_sha256.is_some(),
                    candidate.download_url.clone(),
                ),
                None => return Err(UpdaterError::NotReady),
            }
        };
        if !has_archive {
            return self.open_url_internal(&download_url);
        }
        let downloading = self.state.mutate(|inner| {
            inner.snapshot.state = UpdaterStateKind::Downloading;
            inner.snapshot.progress_percent = 0;
            inner.snapshot.error_message.clear();
        })?;
        let store = self.clone();
        runtime.spawn_tracked(async move {
            let _operation = operation;
            store.run_download_locked().await;
        });
        Ok(downloading)
    }

    /// Downloads and verifies the complete-app `.tar.gz` update archive by exact size & SHA-256.
    pub async fn run_download(&self) -> UpdaterSnapshot {
        let Ok(_operation) = self.operation.try_lock() else {
            return self.snapshot_or_fallback();
        };
        let current = self.snapshot_or_fallback();
        if current.disabled
            || current.restarting
            || current.kind() == UpdaterStateKind::ReadyToRestart
        {
            return current;
        }
        self.run_download_locked().await
    }

    pub(super) async fn run_download_locked(&self) -> UpdaterSnapshot {
        let (candidate, data_dir, allow_loopback_http) = match self.state.inner.read() {
            Ok(guard) => match &guard.candidate {
                Some(candidate) => (
                    candidate.clone(),
                    guard.config.data_dir.clone(),
                    guard.config.allow_loopback_http,
                ),
                None => return guard.snapshot.clone(),
            },
            Err(_) => return self.snapshot_or_fallback(),
        };

        let (Some(archive_url_str), Some(expected_sha256)) = (
            candidate.archive_url.as_deref(),
            candidate.archive_sha256.as_deref(),
        ) else {
            return self.snapshot_or_fallback();
        };

        let _ = self.state.mutate(|inner| {
            inner.snapshot.state = UpdaterStateKind::Downloading;
            inner.snapshot.progress_percent = 0;
            inner.snapshot.error_message.clear();
        });

        let Ok(archive_url) = parse_feed_url(archive_url_str, allow_loopback_http) else {
            return self.finish_download_error();
        };
        let Ok(client) = build_anonymous_http_client(ARCHIVE_TIMEOUT) else {
            return self.finish_download_error();
        };

        let mut response = match client.get(archive_url).send().await {
            Ok(resp) if resp.status().is_success() => resp,
            _ => return self.finish_download_error(),
        };

        let staged_dir = data_dir.join("staged");
        if tokio::fs::create_dir_all(&staged_dir).await.is_err() {
            return self.finish_download_error();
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
            return self.finish_download_error();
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
                        return self.finish_download_error();
                    }
                    if file.write_all(&chunk).await.is_err() {
                        let _ = tokio::fs::remove_file(&tmp_path).await;
                        return self.finish_download_error();
                    }
                    hasher.update(&chunk);
                    if let Some(raw_pct) =
                        downloaded.saturating_mul(100).checked_div(total_expected)
                    {
                        let pct = raw_pct.min(99) as u32;
                        if pct > last_reported_pct {
                            last_reported_pct = pct;
                            let _ = self.state.mutate(|inner| {
                                inner.snapshot.progress_percent = pct;
                            });
                        }
                    }
                }
                Ok(None) => break,
                Err(_) => {
                    let _ = tokio::fs::remove_file(&tmp_path).await;
                    return self.finish_download_error();
                }
            }
        }

        if file.flush().await.is_err() {
            let _ = tokio::fs::remove_file(&tmp_path).await;
            return self.finish_download_error();
        }
        drop(file);

        if let Some(expected_size) = candidate.archive_size
            && downloaded != expected_size
        {
            let _ = tokio::fs::remove_file(&tmp_path).await;
            return self.finish_download_error();
        }

        let actual_sha256 = hex_lower(&hasher.finalize());
        if actual_sha256 != expected_sha256.to_ascii_lowercase() {
            tracing::warn!(
                expected = expected_sha256,
                actual = actual_sha256,
                "downloaded desktop update archive SHA-256 mismatch"
            );
            let _ = tokio::fs::remove_file(&tmp_path).await;
            return self.finish_download_error();
        }

        if tokio::fs::rename(&tmp_path, &dest_path).await.is_err() {
            let _ = tokio::fs::remove_file(&tmp_path).await;
            return self.finish_download_error();
        }

        self.state
            .mutate(|inner| {
                if let Some(c) = &mut inner.candidate {
                    c.staged_archive_path = Some(dest_path);
                }
                inner.snapshot.state = UpdaterStateKind::ReadyToRestart;
                inner.snapshot.progress_percent = 100;
                inner.snapshot.error_message.clear();
                inner.snapshot.toast_visible = inner.preferences.dismissed_version.as_deref()
                    != Some(candidate.version.as_str());
            })
            .unwrap_or_else(|_| self.snapshot_or_fallback())
    }

    /// Holds the operation lock through handoff even if a caller drops the reply.
    pub(super) async fn install(
        &self,
        operation: tokio::sync::OwnedMutexGuard<()>,
        silent: bool,
        relaunch: Relaunch,
        wanted: impl Fn() -> bool + Send + 'static,
    ) -> Result<UpdaterSnapshot, UpdaterError> {
        let state = Arc::clone(&self.state);
        self.worker
            .run(move || {
                let _operation = operation;
                state.install_locked(silent, relaunch, &wanted)
            })
            .await
            .map_err(|_| install_error())?
    }
}
