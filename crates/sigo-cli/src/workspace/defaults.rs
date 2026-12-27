use super::{
    AccountId, CliError, DirBuilderExt, ErrorCode, MetadataExt, OpenOptions, OpenOptionsExt, Path,
    PathBuf, PermissionsExt, Uuid, WorkspaceId, Write, fs,
};

// ---- Workspace default file persistence (daemonless mode) ----

fn workspace_default_path(state_dir: &Path, service: &str, account_id: &AccountId) -> PathBuf {
    let key_json = serde_json::to_string(&[service, account_id.as_str()]).unwrap_or_default();
    state_dir
        .join("workspace-defaults")
        .join(sigo_platform::digest::sha256_hex(key_json.as_bytes()))
}

pub fn read_workspace_default(
    state_dir: &Path,
    service: &str,
    account_id: &AccountId,
) -> Option<WorkspaceId> {
    let path = workspace_default_path(state_dir, service, account_id);
    let meta = fs::symlink_metadata(&path).ok()?;
    if !meta.is_file() || meta.len() > 256 {
        return None;
    }
    #[cfg(unix)]
    {
        if meta.uid() != sigo_platform::host::real_user_id() {
            return None;
        }
    }
    let text = fs::read_to_string(&path).ok()?;
    let trimmed = text.trim();
    if trimmed.is_empty() || trimmed.len() > 64 {
        return None;
    }
    trimmed.parse().ok()
}

pub fn save_workspace_default(
    state_dir: &Path,
    service: &str,
    account_id: &AccountId,
    workspace_id: &WorkspaceId,
) -> Result<(), CliError> {
    let path = workspace_default_path(state_dir, service, account_id);
    let Some(dir) = path.parent() else {
        return Ok(());
    };
    if !dir.exists() {
        let mut builder = fs::DirBuilder::new();
        builder.recursive(true);
        #[cfg(unix)]
        builder.mode(0o700);
        builder.create(dir).map_err(|_| {
            CliError::new(
                ErrorCode::Failed,
                "Could not save default Workspace.",
                "sigo workspace list",
            )
        })?;
    }
    let tmp = path.with_extension(Uuid::new_v4().to_string());
    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    opts.mode(0o600);
    let write_res = (|| -> std::io::Result<()> {
        let mut file = opts.open(&tmp)?;
        #[cfg(unix)]
        file.set_permissions(fs::Permissions::from_mode(0o600))?;
        file.write_all(workspace_id.as_str().as_bytes())?;
        file.sync_all()?;
        drop(file);
        fs::rename(&tmp, &path)?;
        Ok(())
    })();
    let _ = fs::remove_file(&tmp);
    write_res.map_err(|_| {
        CliError::new(
            ErrorCode::Failed,
            "Could not save default Workspace.",
            "sigo workspace list",
        )
    })
}

pub fn forget_workspace_default(state_dir: &Path, service: &str, account_id: &AccountId) {
    let path = workspace_default_path(state_dir, service, account_id);
    let _ = fs::remove_file(path);
}

// ---- Daemon RPC + daemonless HTTP fallback ----
