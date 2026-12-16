//! Remote `hc machine` Files source (ADR-0038, ADR-0024, SIGO-427, SIGO-859):
//! - Root resolution & directory listing via hardened read-only git over `machine.exec`.
//! - Non-repository roots on remote machines report `remote_machine_unsupported` ("Not available on remote machines").
//! - Text reads via core `file.read` (`on: machine.name`), honoring 512 KiB / 2,000-line truncation.
//! - Images on POSIX targets via `machine.exec` with strict argv `["cat", abs_path]` (zero shell interpolation);
//!   Windows remote machines report `remote_machine_unsupported` without invoking `cat`.
//! - Structured unified diffs via hardened `git status` + `git diff` + `file.read` for untracked files.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::PathBuf;
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64_STD;
use herdr_client::error::CoreError;
use herdr_client::session::{CoreRpcCallOptions, CoreSession};
use herdr_client::types::CoreErrorKind;
use serde::Deserialize;
use serde_json::{Value, json};
use sigo_protocol::files::v1::{
    FilesChangeEntry, FilesChangeStatus, FilesChangesSnapshot, FilesChangesSummary,
    FilesChangesUnavailableReason, FilesDiffStatus, FilesDirEntry, FilesEntryKind,
    FilesFileDiffMeta, FilesFileKind, FilesFileReadMeta, FilesFileReadPurpose, FilesRootKind,
};
use tokio::sync::watch;

use crate::files::FilesError;
use crate::files::classification::{
    FILES_IMAGE_MAX_BYTES, FILES_TEXT_MAX_BYTES, FILES_TEXT_MAX_LINES, classify_file_bytes,
    count_text_lines,
};
use crate::files::diff::{
    FILES_DIFF_MAX_BYTES, FILES_DIFF_MAX_PAYLOAD_BYTES, LocalFileDiffResult, parse_unified_diff,
    synthesize_untracked_diff,
};
use crate::files::git_changes::{
    FILES_CHANGES_MAX_ENTRIES, GIT_EMPTY_TREE_HASH, is_unborn_head_stderr, parse_diff_numstat,
    parse_porcelain_v2_status,
};
use crate::files::local_source::{
    FILES_DIR_LIST_MAX_CHAIN_DEPTH, FILES_DIR_LIST_MAX_ENTRIES, LocalDirListResult, LocalFileBody,
    LocalFileReadPrepared, ResolvedLocalRoot,
};
use crate::files::paths::{is_sensitive_file_path, validate_relative_path};

pub const DEFAULT_REMOTE_EXEC_TIMEOUT_SECS: u32 = 10;
const SNIFF_BYTES: usize = 8 * 1024;
const OVERSIZED_PREVIEW_MAX_BYTES: usize = 2 * 1024 * 1024;

const GIT_HARDENING: &[&str] = &[
    "-c",
    "core.fsmonitor=false",
    "-c",
    "core.hooksPath=/dev/null",
    "-c",
    "diff.external=",
    "-c",
    "core.pager=cat",
];

const POSIX_CANONICALIZE_DIR_SH: &str = "CDPATH= cd -P -- \"$1\" 2>/dev/null && pwd -P";

const POSIX_CANONICALIZE_FILE_SH: &str = concat!(
    "p=\"$1\"; ",
    "if [ ! -e \"$p\" ] && [ ! -L \"$p\" ]; then exit 2; fi; ",
    "if command -v python3 >/dev/null 2>&1 && out=$(python3 -c \"import os,sys; print(os.path.realpath(sys.argv[1]))\" \"$p\" 2>/dev/null) && [ -n \"$out\" ]; then ",
    "  printf \"%s\\n\" \"$out\"; ",
    "elif [ -L \"$p\" ]; then exit 4; ",
    "else ",
    "  dir=$(CDPATH= cd -P -- \"$(dirname -- \"$p\")\" 2>/dev/null && pwd -P) || exit 4; ",
    "  if [ \"$dir\" = \"/\" ]; then printf \"/%s\\n\" \"$(basename -- \"$p\")\"; ",
    "  else printf \"%s/%s\\n\" \"$dir\" \"$(basename -- \"$p\")\"; fi; ",
    "fi"
);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RemotePlatform {
    Posix,
    Windows,
}

#[derive(Clone)]
pub struct ConnectedRemoteMachine {
    pub session: CoreSession,
    pub machine_id: String,
    pub machine_name: String,
}

#[derive(Debug, Deserialize)]
struct WireExecResult {
    #[serde(default)]
    code: Option<i32>,
    #[serde(default)]
    stdout: String,
    #[serde(default)]
    stderr: String,
    #[serde(default)]
    timed_out: bool,
    #[serde(default)]
    truncated: bool,
}

#[derive(Debug)]
pub struct DecodedExecResult {
    pub code: Option<i32>,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    pub timed_out: bool,
    pub truncated: bool,
}

#[derive(Debug, Deserialize)]
pub struct RemoteFileReadResult {
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub first: u64,
    #[serde(default)]
    pub last: u64,
    #[serde(default)]
    pub lines: u64,
}

#[derive(Debug)]
pub enum CoreFileReadFailure {
    NotText,
    Error(FilesError),
}

fn check_cancelled(cancel: &watch::Receiver<bool>) -> Result<(), FilesError> {
    if *cancel.borrow() {
        return Err(FilesError::cancelled());
    }
    Ok(())
}

pub fn is_windows_remote_path(path: &str) -> bool {
    let bytes = path.as_bytes();
    if path.starts_with("\\\\") {
        return true;
    }
    bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'/' || bytes[2] == b'\\')
}

pub fn normalize_remote_root(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed == "/" {
        return "/".to_owned();
    }
    let bytes = trimmed.as_bytes();
    if bytes.len() == 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'/' || bytes[2] == b'\\')
    {
        return trimmed.to_owned();
    }
    trimmed.trim_end_matches(['/', '\\']).to_owned()
}

pub fn remote_base_name(root_path: &str) -> String {
    let normalized = normalize_remote_root(root_path).replace('\\', "/");
    let base = normalized
        .rfind('/')
        .map_or(normalized.as_str(), |idx| &normalized[idx + 1..]);
    if base.is_empty() {
        normalized
    } else {
        base.to_owned()
    }
}

pub fn join_remote_path(root_path: &str, relative_path: &str) -> String {
    let norm = normalize_remote_root(root_path);
    if norm.ends_with('/') || norm.ends_with('\\') {
        format!("{norm}{relative_path}")
    } else if norm.is_empty() {
        format!("/{relative_path}")
    } else {
        format!("{norm}/{relative_path}")
    }
}

pub fn normalize_posix_path(path: &str) -> String {
    let absolute = path.starts_with('/');
    let mut parts: Vec<&str> = Vec::new();
    for seg in path.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                if !parts.is_empty() && *parts.last().unwrap() != ".." {
                    parts.pop();
                } else if !absolute {
                    parts.push("..");
                }
            }
            other => parts.push(other),
        }
    }
    if absolute {
        if parts.is_empty() {
            "/".to_owned()
        } else {
            format!("/{}", parts.join("/"))
        }
    } else if parts.is_empty() {
        ".".to_owned()
    } else {
        parts.join("/")
    }
}

pub fn is_inside_posix_root(root_path: &str, candidate_path: &str) -> bool {
    let norm_root = normalize_posix_path(root_path);
    let norm_cand = normalize_posix_path(candidate_path);
    if norm_cand == norm_root {
        return true;
    }
    let prefix = if norm_root.ends_with('/') {
        norm_root
    } else {
        format!("{norm_root}/")
    };
    norm_cand.starts_with(&prefix)
}

fn is_machine_unavailable_core_error(err: &CoreError) -> bool {
    match err {
        CoreError::Session(_) | CoreError::IdentityChanged(_) => true,
        CoreError::Rpc(rpc) => matches!(
            rpc.kind,
            CoreErrorKind::MachineUnknown | CoreErrorKind::Unavailable | CoreErrorKind::NeedsUpdate
        ),
        _ => false,
    }
}

fn has_image_extension(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    lower.ends_with(".png")
        || lower.ends_with(".jpg")
        || lower.ends_with(".jpeg")
        || lower.ends_with(".gif")
        || lower.ends_with(".webp")
        || lower.ends_with(".svg")
}

/// Validates read-only git subcommands and prepends ADR-0009 hardening `-c` overrides.
pub fn build_hardened_readonly_git_args(args: &[&str]) -> Result<Vec<String>, FilesError> {
    let mut leading: Vec<&str> = Vec::new();
    let mut idx = 0usize;
    while idx < args.len() && args[idx] == "--no-optional-locks" {
        leading.push("--no-optional-locks");
        idx += 1;
    }
    let Some(&subcommand) = args.get(idx) else {
        return Err(FilesError::internal_error("Missing git subcommand."));
    };
    let allowed = matches!(
        subcommand,
        "rev-parse"
            | "rev-list"
            | "status"
            | "diff"
            | "ls-files"
            | "ls-tree"
            | "cat-file"
            | "config"
            | "check-ignore"
            | "check-ref-format"
            | "symbolic-ref"
            | "show-ref"
            | "worktree"
    );
    if subcommand.starts_with('-') || !allowed {
        return Err(FilesError::internal_error(format!(
            "Disallowed git subcommand: {subcommand}"
        )));
    }
    let rest = &args[idx + 1..];
    let mut out: Vec<String> = Vec::with_capacity(GIT_HARDENING.len() + args.len() + 3);
    for h in GIT_HARDENING {
        out.push((*h).to_owned());
    }
    for l in leading {
        out.push(l.to_owned());
    }
    out.push(subcommand.to_owned());

    if subcommand == "diff" {
        let mut has_no_ext_diff = false;
        let mut has_no_textconv = false;
        for &arg in rest {
            if arg == "--" {
                break;
            }
            if arg == "--ext-diff"
                || arg == "--textconv"
                || arg == "--output"
                || arg.starts_with("--output=")
            {
                return Err(FilesError::internal_error("Disallowed git diff flag."));
            }
            if arg == "--no-ext-diff" {
                has_no_ext_diff = true;
            }
            if arg == "--no-textconv" {
                has_no_textconv = true;
            }
        }
        if !has_no_ext_diff {
            out.push("--no-ext-diff".to_owned());
        }
        if !has_no_textconv {
            out.push("--no-textconv".to_owned());
        }
    } else if subcommand == "cat-file" && !matches!(rest, ["-s", _]) {
        return Err(FilesError::internal_error(
            "Disallowed git cat-file action.",
        ));
    } else if subcommand == "config"
        && !matches!(
            rest,
            ["--local", "--no-includes", "--get", _]
                | ["--local", "--no-includes", "--null", "--get-regexp", _]
        )
    {
        return Err(FilesError::internal_error("Disallowed git config action."));
    } else if subcommand == "worktree" && rest.first().copied() != Some("list") {
        return Err(FilesError::internal_error(
            "Disallowed git worktree action.",
        ));
    }

    for &arg in rest {
        out.push(arg.to_owned());
    }
    Ok(out)
}

pub async fn exec_on_machine(
    machine: &ConnectedRemoteMachine,
    argv: &[String],
    cwd: Option<&str>,
    git_env: bool,
    stdin_bytes: Option<&[u8]>,
    timeout_secs: u32,
    cancel: &mut watch::Receiver<bool>,
) -> Result<DecodedExecResult, FilesError> {
    check_cancelled(cancel)?;
    let mut params = serde_json::Map::new();
    params.insert("argv".to_owned(), json!(argv));
    params.insert("on".to_owned(), json!(machine.machine_name));
    if let Some(dir) = cwd {
        params.insert("cwd".to_owned(), json!(dir));
    }
    if git_env {
        params.insert(
            "env".to_owned(),
            json!({
                "GIT_OPTIONAL_LOCKS": "0",
                "GIT_TERMINAL_PROMPT": "0",
                "GIT_PAGER": "cat",
            }),
        );
    }
    if let Some(input) = stdin_bytes {
        params.insert("input".to_owned(), json!(BASE64_STD.encode(input)));
    }
    let timeout_secs = timeout_secs.max(1);
    params.insert("timeout".to_owned(), json!(timeout_secs));

    let payload = Value::Object(params);
    let rpc_fut = machine.session.call_typed::<Value, WireExecResult>(
        "machine.exec",
        &payload,
        CoreRpcCallOptions {
            write: true,
            timeout: Some(Duration::from_secs(u64::from(timeout_secs) + 2)),
        },
    );

    let res = tokio::select! {
        biased;
        _ = cancel.wait_for(|&c| c) => return Err(FilesError::cancelled()),
        r = rpc_fut => r,
    };

    let wire = match res {
        Ok(w) => w,
        Err(err) if is_machine_unavailable_core_error(&err) => {
            return Err(FilesError::unavailable("Remote machine is disconnected."));
        }
        Err(err) => {
            return Err(FilesError::unavailable(format!(
                "Failed to execute remote command: {err}"
            )));
        }
    };

    check_cancelled(cancel)?;
    Ok(DecodedExecResult {
        code: wire.code,
        stdout: BASE64_STD.decode(&wire.stdout).unwrap_or_default(),
        stderr: BASE64_STD.decode(&wire.stderr).unwrap_or_default(),
        timed_out: wire.timed_out,
        truncated: wire.truncated,
    })
}

pub async fn exec_hardened_remote_git(
    machine: &ConnectedRemoteMachine,
    args: &[&str],
    cwd: &str,
    stdin_bytes: Option<&[u8]>,
    timeout_secs: u32,
    cancel: &mut watch::Receiver<bool>,
) -> Result<DecodedExecResult, FilesError> {
    let hardened = build_hardened_readonly_git_args(args)?;
    let mut argv = Vec::with_capacity(hardened.len() + 1);
    argv.push("git".to_owned());
    argv.extend(hardened);

    let result = exec_on_machine(
        machine,
        &argv,
        Some(cwd),
        true,
        stdin_bytes,
        timeout_secs,
        cancel,
    )
    .await?;
    if result.timed_out {
        return Err(FilesError::timeout("Remote git command timed out."));
    }
    if result.truncated {
        return Err(FilesError::unavailable(
            "Remote git output exceeded maximum buffer.",
        ));
    }
    Ok(result)
}

pub async fn read_core_file_on_machine(
    machine: &ConnectedRemoteMachine,
    abs_path: &str,
    offset: Option<u64>,
    limit: Option<u64>,
    timeout: Duration,
    cancel: &mut watch::Receiver<bool>,
) -> Result<RemoteFileReadResult, CoreFileReadFailure> {
    if *cancel.borrow() {
        return Err(CoreFileReadFailure::Error(FilesError::cancelled()));
    }
    let mut params = serde_json::Map::new();
    params.insert("path".to_owned(), json!(abs_path));
    params.insert("on".to_owned(), json!(machine.machine_name));
    if let Some(o) = offset {
        params.insert("offset".to_owned(), json!(o));
    }
    if let Some(l) = limit {
        params.insert("limit".to_owned(), json!(l));
    }

    let payload = Value::Object(params);
    let rpc_fut = machine.session.call_typed::<Value, RemoteFileReadResult>(
        "file.read",
        &payload,
        CoreRpcCallOptions {
            write: false,
            timeout: Some(timeout),
        },
    );

    let res = tokio::select! {
        biased;
        _ = cancel.wait_for(|&c| c) => {
            return Err(CoreFileReadFailure::Error(FilesError::cancelled()));
        }
        r = rpc_fut => r,
    };

    match res {
        Ok(read) => Ok(read),
        Err(err) if is_machine_unavailable_core_error(&err) => Err(CoreFileReadFailure::Error(
            FilesError::unavailable("Remote machine is disconnected."),
        )),
        Err(CoreError::Rpc(rpc)) => match rpc.kind {
            CoreErrorKind::NotText => Err(CoreFileReadFailure::NotText),
            CoreErrorKind::NotFound => Err(CoreFileReadFailure::Error(FilesError::not_found(
                "File not found.",
            ))),
            CoreErrorKind::InvalidParams => Err(CoreFileReadFailure::Error(FilesError::not_file(
                "Path is not a regular file.",
            ))),
            _ => Err(CoreFileReadFailure::Error(FilesError::unavailable(
                "Could not read remote file.",
            ))),
        },
        Err(_) => Err(CoreFileReadFailure::Error(FilesError::unavailable(
            "Could not read remote file.",
        ))),
    }
}

async fn canonicalize_remote_posix_root(
    machine: &ConnectedRemoteMachine,
    raw_root_path: &str,
    timeout_secs: u32,
    cancel: &mut watch::Receiver<bool>,
) -> Result<String, FilesError> {
    let argv = vec!["realpath".to_owned(), raw_root_path.to_owned()];
    match exec_on_machine(
        machine,
        &argv,
        Some(raw_root_path),
        false,
        None,
        timeout_secs,
        cancel,
    )
    .await
    {
        Ok(res) if res.code == Some(0) && !res.timed_out && !res.truncated => {
            let resolved = String::from_utf8_lossy(&res.stdout).trim().to_owned();
            if resolved.starts_with('/') {
                return Ok(normalize_remote_root(&resolved));
            }
        }
        Err(err)
            if err.code == sigo_protocol::DOMAIN_CODE_FILES_CANCELLED
                || err.message.contains("disconnected") =>
        {
            return Err(err);
        }
        _ => {}
    }

    let fallback_argv = vec![
        "/bin/sh".to_owned(),
        "-c".to_owned(),
        POSIX_CANONICALIZE_DIR_SH.to_owned(),
        "sigo-canon".to_owned(),
        raw_root_path.to_owned(),
    ];
    match exec_on_machine(
        machine,
        &fallback_argv,
        Some(raw_root_path),
        false,
        None,
        timeout_secs,
        cancel,
    )
    .await
    {
        Ok(res) if res.code == Some(0) && !res.timed_out && !res.truncated => {
            let resolved = String::from_utf8_lossy(&res.stdout).trim().to_owned();
            if resolved.starts_with('/') {
                return Ok(normalize_remote_root(&resolved));
            }
        }
        Err(err)
            if err.code == sigo_protocol::DOMAIN_CODE_FILES_CANCELLED
                || err.message.contains("disconnected") =>
        {
            return Err(err);
        }
        _ => {}
    }

    Ok(raw_root_path.to_owned())
}

pub async fn verify_posix_path_inside_root(
    machine: &ConnectedRemoteMachine,
    root_path: &str,
    abs_path: &str,
    timeout_secs: u32,
    cancel: &mut watch::Receiver<bool>,
) -> Result<(), FilesError> {
    check_cancelled(cancel)?;
    let argv = vec!["realpath".to_owned(), abs_path.to_owned()];
    match exec_on_machine(
        machine,
        &argv,
        Some(root_path),
        false,
        None,
        timeout_secs,
        cancel,
    )
    .await
    {
        Ok(res) => {
            if res.code == Some(0) && !res.timed_out && !res.truncated {
                let resolved = String::from_utf8_lossy(&res.stdout).trim().to_owned();
                if resolved.is_empty() || !is_inside_posix_root(root_path, &resolved) {
                    return Err(FilesError::outside_root(
                        "Target realpath escapes the Files root.",
                    ));
                }
                return Ok(());
            }
            let stderr = String::from_utf8_lossy(&res.stderr).to_ascii_lowercase();
            let looks_enoent = stderr.contains("no such file")
                || stderr.contains("not found")
                || stderr.contains("enoent");
            if looks_enoent && !stderr.contains("command not found") {
                return Ok(());
            }
        }
        Err(err)
            if err.code == sigo_protocol::DOMAIN_CODE_FILES_CANCELLED
                || err.message.contains("disconnected") =>
        {
            return Err(err);
        }
        Err(_) => {}
    }

    let fallback_argv = vec![
        "/bin/sh".to_owned(),
        "-c".to_owned(),
        POSIX_CANONICALIZE_FILE_SH.to_owned(),
        "sigo-verify".to_owned(),
        abs_path.to_owned(),
    ];
    match exec_on_machine(
        machine,
        &fallback_argv,
        Some(root_path),
        false,
        None,
        timeout_secs,
        cancel,
    )
    .await
    {
        Ok(res) => {
            if res.code == Some(2) && !res.timed_out {
                return Ok(());
            }
            if res.code == Some(0) && !res.timed_out && !res.truncated {
                let resolved = String::from_utf8_lossy(&res.stdout).trim().to_owned();
                if resolved.starts_with('/') && is_inside_posix_root(root_path, &resolved) {
                    return Ok(());
                }
            }
        }
        Err(err)
            if err.code == sigo_protocol::DOMAIN_CODE_FILES_CANCELLED
                || err.message.contains("disconnected") =>
        {
            return Err(err);
        }
        Err(_) => {}
    }

    Err(FilesError::outside_root(
        "Could not verify remote path containment safely.",
    ))
}

/// Resolves a Git repository root on a remote `hc machine`. Non-repo directories return
/// `remote_machine_unsupported` ("Not available on remote machines").
pub async fn resolve_remote_root(
    machine: &ConnectedRemoteMachine,
    cwd: &str,
    timeout_secs: u32,
    cancel: &mut watch::Receiver<bool>,
) -> Result<(ResolvedLocalRoot, RemotePlatform), FilesError> {
    let top_level = exec_hardened_remote_git(
        machine,
        &["rev-parse", "--show-toplevel"],
        cwd,
        None,
        timeout_secs,
        cancel,
    )
    .await?;
    let raw_stdout = String::from_utf8_lossy(&top_level.stdout).trim().to_owned();
    if top_level.code != Some(0) || raw_stdout.is_empty() {
        return Err(FilesError::remote_machine_unsupported());
    }
    let raw_root = normalize_remote_root(&raw_stdout);
    let platform = if is_windows_remote_path(&raw_root) {
        RemotePlatform::Windows
    } else {
        RemotePlatform::Posix
    };
    let root_path = if platform == RemotePlatform::Posix {
        canonicalize_remote_posix_root(machine, &raw_root, timeout_secs, cancel).await?
    } else {
        raw_root
    };

    let branch_res = exec_hardened_remote_git(
        machine,
        &["symbolic-ref", "--quiet", "--short", "HEAD"],
        &root_path,
        None,
        timeout_secs,
        cancel,
    )
    .await?;
    let branch = if branch_res.code == Some(0) {
        let b = String::from_utf8_lossy(&branch_res.stdout)
            .trim()
            .to_owned();
        (!b.is_empty()).then_some(b)
    } else {
        None
    };

    let name = remote_base_name(&root_path);
    Ok((
        ResolvedLocalRoot {
            root_path: PathBuf::from(&root_path),
            name,
            kind: FilesRootKind::Git,
            branch,
        },
        platform,
    ))
}

#[derive(Default)]
struct TreeNode {
    children: HashMap<String, TreeChild>,
}

struct TreeChild {
    kind: FilesEntryKind,
    node: Option<TreeNode>,
}

fn insert_path_into_subtree(
    root_node: &mut TreeNode,
    segments: &[&str],
    leaf_kind: FilesEntryKind,
) {
    let mut cursor = root_node;
    for (i, &seg) in segments.iter().enumerate() {
        if seg.is_empty() || seg == ".git" {
            return;
        }
        let is_last = i + 1 == segments.len();
        if is_last {
            cursor
                .children
                .entry(seg.to_owned())
                .or_insert_with(|| TreeChild {
                    kind: leaf_kind,
                    node: (leaf_kind == FilesEntryKind::Dir).then(TreeNode::default),
                });
            return;
        }
        let entry = cursor
            .children
            .entry(seg.to_owned())
            .or_insert_with(|| TreeChild {
                kind: FilesEntryKind::Dir,
                node: Some(TreeNode::default()),
            });
        if entry.kind != FilesEntryKind::Dir {
            return;
        }
        cursor = entry.node.get_or_insert_with(TreeNode::default);
    }
}

fn compact_from_tree_node(
    parent_rel: &str,
    first_name: &str,
    first_node: Option<&TreeNode>,
    max_depth: usize,
) -> (String, String, Vec<String>) {
    let mut segments = vec![first_name.to_owned()];
    let mut current_rel = if parent_rel.is_empty() {
        first_name.to_owned()
    } else {
        format!("{parent_rel}/{first_name}")
    };
    let mut cursor = first_node;
    while segments.len() < max_depth {
        let Some(node) = cursor else {
            break;
        };
        if node.children.len() != 1 {
            break;
        }
        let Some((child_name, child_meta)) = node.children.iter().next() else {
            break;
        };
        if child_meta.kind != FilesEntryKind::Dir || child_meta.node.is_none() {
            break;
        }
        segments.push(child_name.clone());
        current_rel.push('/');
        current_rel.push_str(child_name);
        cursor = child_meta.node.as_ref();
    }
    if segments.len() > 1 {
        let name = segments.join("/");
        (name, current_rel, segments)
    } else {
        (first_name.to_owned(), current_rel, Vec::new())
    }
}

fn parse_ls_files_stage(stdout: &[u8]) -> HashMap<String, FilesEntryKind> {
    let mut paths = HashMap::new();
    for record in stdout.split(|&b| b == 0) {
        if record.is_empty() {
            continue;
        }
        let text = String::from_utf8_lossy(record);
        let Some((meta, raw_path)) = text.split_once('\t') else {
            continue;
        };
        let Ok(checked) = validate_relative_path(raw_path) else {
            continue;
        };
        if checked.is_empty() {
            continue;
        }
        let kind = if meta.starts_with("120000") {
            FilesEntryKind::Symlink
        } else {
            FilesEntryKind::File
        };
        paths.insert(checked.to_owned(), kind);
    }
    paths
}

fn parse_nul_path_list(stdout: &[u8]) -> Vec<String> {
    stdout
        .split(|&b| b == 0)
        .filter(|raw| !raw.is_empty())
        .map(|raw| String::from_utf8_lossy(raw).into_owned())
        .collect()
}

/// Lists a directory inside a remote `hc machine` Git repository via hardened `git ls-files`.
pub async fn list_remote_dir(
    machine: &ConnectedRemoteMachine,
    root: &ResolvedLocalRoot,
    relative_path: &str,
    timeout_secs: u32,
    cancel: &mut watch::Receiver<bool>,
) -> Result<LocalDirListResult, FilesError> {
    check_cancelled(cancel)?;
    let checked = validate_relative_path(relative_path).map_err(FilesError::invalid_path)?;
    let root_str = root.root_path.to_string_lossy().into_owned();

    let mut stage_args = vec!["ls-files", "-z", "--stage"];
    let mut deleted_args = vec!["ls-files", "-z", "--deleted"];
    let mut others_args = vec!["ls-files", "-z", "--others", "--exclude-standard"];
    let mut ignored_args = vec![
        "ls-files",
        "-z",
        "--others",
        "--ignored",
        "--exclude-standard",
        "--directory",
    ];
    if !checked.is_empty() {
        stage_args.extend(["--", checked]);
        deleted_args.extend(["--", checked]);
        others_args.extend(["--", checked]);
        ignored_args.extend(["--", checked]);
    }

    let mut c1 = cancel.clone();
    let mut c2 = cancel.clone();
    let mut c3 = cancel.clone();
    let mut c4 = cancel.clone();
    let (stage_res, deleted_res, others_res, ignored_res) = tokio::try_join!(
        exec_hardened_remote_git(machine, &stage_args, &root_str, None, timeout_secs, &mut c1),
        exec_hardened_remote_git(
            machine,
            &deleted_args,
            &root_str,
            None,
            timeout_secs,
            &mut c2
        ),
        exec_hardened_remote_git(
            machine,
            &others_args,
            &root_str,
            None,
            timeout_secs,
            &mut c3
        ),
        exec_hardened_remote_git(
            machine,
            &ignored_args,
            &root_str,
            None,
            timeout_secs,
            &mut c4
        ),
    )?;

    if stage_res.code != Some(0)
        || deleted_res.code != Some(0)
        || others_res.code != Some(0)
        || ignored_res.code != Some(0)
    {
        return Err(FilesError::unavailable(
            "Failed to list remote repository directory.",
        ));
    }

    let deleted_set: HashSet<String> = parse_nul_path_list(&deleted_res.stdout)
        .into_iter()
        .collect();
    let staged = parse_ls_files_stage(&stage_res.stdout);
    let untracked = parse_nul_path_list(&others_res.stdout);
    let mut ignored_entries = parse_nul_path_list(&ignored_res.stdout);

    // When expanding inside an ignored directory, `--directory` collapses the query to `<dir>/`.
    if !checked.is_empty()
        && ignored_entries.len() == 1
        && ignored_entries[0] == format!("{checked}/")
    {
        let expanded = exec_hardened_remote_git(
            machine,
            &[
                "ls-files",
                "-z",
                "--others",
                "--ignored",
                "--exclude-standard",
                "--",
                checked,
            ],
            &root_str,
            None,
            timeout_secs,
            cancel,
        )
        .await?;
        if expanded.code == Some(0) {
            ignored_entries = parse_nul_path_list(&expanded.stdout);
        }
    }

    let prefix = if checked.is_empty() {
        String::new()
    } else {
        format!("{checked}/")
    };
    let mut subtree = TreeNode::default();
    let mut ignored_direct = HashSet::new();
    let mut exact_non_dir_match = false;

    let mut add_relative = |full_path: &str, kind: FilesEntryKind, mark_ignored: bool| {
        if !checked.is_empty() && full_path == checked {
            exact_non_dir_match = true;
            return;
        }
        let remainder = if prefix.is_empty() {
            full_path
        } else if let Some(rest) = full_path.strip_prefix(&prefix) {
            rest
        } else {
            return;
        };
        if remainder.is_empty() {
            return;
        }
        let segments: Vec<&str> = remainder.split('/').filter(|s| !s.is_empty()).collect();
        let Some(&first) = segments.first() else {
            return;
        };
        if first == ".git" {
            return;
        }
        insert_path_into_subtree(&mut subtree, &segments, kind);
        if mark_ignored {
            let direct_rel = if checked.is_empty() {
                first.to_owned()
            } else {
                format!("{checked}/{first}")
            };
            ignored_direct.insert(direct_rel);
        }
    };

    for (tracked_path, kind) in &staged {
        if deleted_set.contains(tracked_path) {
            continue;
        }
        add_relative(tracked_path, *kind, false);
    }
    for raw_path in &untracked {
        if let Ok(norm) = validate_relative_path(raw_path)
            && !norm.is_empty()
        {
            add_relative(norm, FilesEntryKind::File, false);
        }
    }
    for raw_ignored in &ignored_entries {
        let is_dir_entry = raw_ignored.ends_with('/');
        let trimmed = raw_ignored.strip_suffix('/').unwrap_or(raw_ignored);
        if let Ok(norm) = validate_relative_path(trimmed)
            && !norm.is_empty()
        {
            add_relative(
                norm,
                if is_dir_entry {
                    FilesEntryKind::Dir
                } else {
                    FilesEntryKind::File
                },
                true,
            );
        }
    }

    if !checked.is_empty() && subtree.children.is_empty() {
        if exact_non_dir_match {
            return Err(FilesError::not_directory("Target path is not a directory."));
        }
        return Err(FilesError::not_found("Path not found."));
    }

    struct RawEntry {
        name: String,
        rel_path: String,
        kind: FilesEntryKind,
    }
    let mut raw: Vec<RawEntry> = subtree
        .children
        .iter()
        .map(|(name, meta)| RawEntry {
            name: name.clone(),
            rel_path: if checked.is_empty() {
                name.clone()
            } else {
                format!("{checked}/{name}")
            },
            kind: meta.kind,
        })
        .collect();
    raw.sort_by(|a, b| {
        let a_dir = if a.kind == FilesEntryKind::Dir {
            0u8
        } else {
            1u8
        };
        let b_dir = if b.kind == FilesEntryKind::Dir {
            0u8
        } else {
            1u8
        };
        a_dir
            .cmp(&b_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.name.cmp(&b.name))
    });

    let truncated = raw.len() > FILES_DIR_LIST_MAX_ENTRIES;
    if truncated {
        raw.truncate(FILES_DIR_LIST_MAX_ENTRIES);
    }

    let checked_ignored: HashSet<String> = if !raw.is_empty() {
        let mut stdin = Vec::new();
        for item in &raw {
            stdin.extend_from_slice(item.rel_path.as_bytes());
            stdin.push(0);
        }
        let check_res = exec_hardened_remote_git(
            machine,
            &["check-ignore", "-z", "--stdin"],
            &root_str,
            Some(&stdin),
            timeout_secs,
            cancel,
        )
        .await?;
        if check_res.code == Some(0) {
            parse_nul_path_list(&check_res.stdout).into_iter().collect()
        } else {
            HashSet::new()
        }
    } else {
        HashSet::new()
    };

    let mut entries = Vec::with_capacity(raw.len());
    for item in raw {
        let is_ignored =
            checked_ignored.contains(&item.rel_path) || ignored_direct.contains(&item.rel_path);
        if item.kind == FilesEntryKind::Dir && !is_ignored {
            let first_node = subtree
                .children
                .get(&item.name)
                .and_then(|c| c.node.as_ref());
            let (name, path, chain) = compact_from_tree_node(
                checked,
                &item.name,
                first_node,
                FILES_DIR_LIST_MAX_CHAIN_DEPTH,
            );
            entries.push(FilesDirEntry {
                name,
                path,
                kind: FilesEntryKind::Dir as i32,
                chain,
                size: 0,
                has_size: false,
                ignored: false,
                has_ignored: false,
            });
        } else {
            entries.push(FilesDirEntry {
                name: item.name,
                path: item.rel_path,
                kind: item.kind as i32,
                chain: Vec::new(),
                size: 0,
                has_size: false,
                ignored: is_ignored,
                has_ignored: is_ignored,
            });
        }
    }

    Ok(LocalDirListResult { entries, truncated })
}

fn trim_preview_budget(bytes: &[u8]) -> Vec<u8> {
    let end = bytes.len().min(OVERSIZED_PREVIEW_MAX_BYTES);
    bytes[..end].to_vec()
}

/// Parameters for [`prepare_remote_file_read`].
pub struct RemoteFileReadRequest<'a> {
    pub root: &'a ResolvedLocalRoot,
    pub platform: RemotePlatform,
    pub root_handle: &'a str,
    pub revision: u64,
    pub relative_path: &'a str,
    pub max_bytes: Option<u64>,
    pub purpose: FilesFileReadPurpose,
    pub timeout_secs: u32,
}

struct RemoteTextReplyArgs<'a> {
    platform: RemotePlatform,
    root_handle: &'a str,
    revision: u64,
    checked: &'a str,
    abs_path: &'a str,
    first_read: RemoteFileReadResult,
    max_bytes: Option<u64>,
    purpose: FilesFileReadPurpose,
    sensitive: bool,
    timeout: Duration,
}

struct RemoteBinaryReplyArgs<'a> {
    root_str: &'a str,
    platform: RemotePlatform,
    root_handle: &'a str,
    revision: u64,
    checked: &'a str,
    abs_path: &'a str,
    max_bytes: Option<u64>,
    sensitive: bool,
    timeout_secs: u32,
}

/// Reads a file on a remote `hc machine` via core `file.read` (text) and POSIX argv `cat` (images).
pub async fn prepare_remote_file_read(
    machine: &ConnectedRemoteMachine,
    req: RemoteFileReadRequest<'_>,
    cancel: &mut watch::Receiver<bool>,
) -> Result<LocalFileReadPrepared, FilesError> {
    let RemoteFileReadRequest {
        root,
        platform,
        root_handle,
        revision,
        relative_path,
        max_bytes,
        purpose,
        timeout_secs,
    } = req;
    check_cancelled(cancel)?;
    let checked = validate_relative_path(relative_path).map_err(FilesError::invalid_path)?;
    if checked.is_empty() {
        return Err(FilesError::not_file("Path is a directory."));
    }
    let sensitive = is_sensitive_file_path(checked);
    if purpose == FilesFileReadPurpose::Prefetch && sensitive {
        return Err(FilesError::sensitive_prefetch_denied());
    }

    let root_str = root.root_path.to_string_lossy().into_owned();
    let abs_path = join_remote_path(&root_str, checked);

    if platform == RemotePlatform::Posix {
        verify_posix_path_inside_root(machine, &root_str, &abs_path, timeout_secs, cancel).await?;
    }

    let timeout = Duration::from_secs(u64::from(timeout_secs.max(1)));
    match read_core_file_on_machine(
        machine,
        &abs_path,
        Some(1),
        Some(FILES_TEXT_MAX_LINES),
        timeout,
        cancel,
    )
    .await
    {
        Ok(first_read) => {
            prepare_remote_text_reply(
                machine,
                RemoteTextReplyArgs {
                    platform,
                    root_handle,
                    revision,
                    checked,
                    abs_path: &abs_path,
                    first_read,
                    max_bytes,
                    purpose,
                    sensitive,
                    timeout,
                },
                cancel,
            )
            .await
        }
        Err(CoreFileReadFailure::NotText) => {
            prepare_remote_binary_or_image(
                machine,
                RemoteBinaryReplyArgs {
                    root_str: &root_str,
                    platform,
                    root_handle,
                    revision,
                    checked,
                    abs_path: &abs_path,
                    max_bytes,
                    sensitive,
                    timeout_secs,
                },
                cancel,
            )
            .await
        }
        Err(CoreFileReadFailure::Error(err)) => Err(err),
    }
}

async fn prepare_remote_text_reply(
    machine: &ConnectedRemoteMachine,
    args: RemoteTextReplyArgs<'_>,
    cancel: &mut watch::Receiver<bool>,
) -> Result<LocalFileReadPrepared, FilesError> {
    let RemoteTextReplyArgs {
        platform,
        root_handle,
        revision,
        checked,
        abs_path,
        first_read,
        max_bytes,
        purpose,
        sensitive,
        timeout,
    } = args;
    let first_bytes = first_read.text.as_bytes();
    if first_read.lines == 0 && first_bytes.is_empty() {
        return Ok(LocalFileReadPrepared {
            meta: FilesFileReadMeta {
                root: root_handle.to_owned(),
                path: checked.to_owned(),
                size: 0,
                kind: FilesFileKind::Text as i32,
                mime: "text/plain".to_owned(),
                line_count: 0,
                has_line_count: true,
                total_line_count: 0,
                has_total_line_count: true,
                truncated: false,
                git_state: String::new(),
                revision,
                mtime_ms: 0,
                sensitive,
            },
            partial: false,
            body: LocalFileBody::Empty,
        });
    }

    let sniff = &first_bytes[..first_bytes.len().min(SNIFF_BYTES)];
    let classified = classify_file_bytes(sniff, first_bytes.len() as u64);
    let text_mime = if classified.mime == "application/xml" {
        "application/xml"
    } else {
        "text/plain"
    };

    // SVG files are valid UTF-8 text so core `file.read` succeeds; classify them as images.
    if classified.kind == FilesFileKind::Image && classified.mime == "image/svg+xml" {
        if platform == RemotePlatform::Windows {
            return Err(FilesError::remote_machine_unsupported());
        }
        let svg_bytes = if first_read.last < first_read.lines {
            match read_core_file_on_machine(machine, abs_path, None, None, timeout, cancel).await {
                Ok(full) => full.text.into_bytes(),
                Err(CoreFileReadFailure::Error(err)) => return Err(err),
                Err(CoreFileReadFailure::NotText) => first_bytes.to_vec(),
            }
        } else {
            first_bytes.to_vec()
        };
        if svg_bytes.len() as u64 > FILES_IMAGE_MAX_BYTES {
            return Ok(LocalFileReadPrepared {
                meta: FilesFileReadMeta {
                    root: root_handle.to_owned(),
                    path: checked.to_owned(),
                    size: svg_bytes.len() as u64,
                    kind: FilesFileKind::Binary as i32,
                    mime: "image/svg+xml".to_owned(),
                    line_count: 0,
                    has_line_count: false,
                    total_line_count: 0,
                    has_total_line_count: false,
                    truncated: false,
                    git_state: String::new(),
                    revision,
                    mtime_ms: 0,
                    sensitive,
                },
                partial: false,
                body: LocalFileBody::Empty,
            });
        }
        let total = svg_bytes.len();
        let limit = max_bytes.map_or(total, |m| total.min(m as usize));
        let partial = max_bytes.is_some_and(|m| (m as usize) < total);
        return Ok(LocalFileReadPrepared {
            meta: FilesFileReadMeta {
                root: root_handle.to_owned(),
                path: checked.to_owned(),
                size: total as u64,
                kind: FilesFileKind::Image as i32,
                mime: "image/svg+xml".to_owned(),
                line_count: 0,
                has_line_count: false,
                total_line_count: 0,
                has_total_line_count: false,
                truncated: false,
                git_state: String::new(),
                revision,
                mtime_ms: 0,
                sensitive,
            },
            partial,
            body: LocalFileBody::Buffered(svg_bytes[..limit].to_vec()),
        });
    }

    // Case 1: entire file returned within 2,000 lines.
    if first_read.last >= first_read.lines {
        let total_size = first_bytes.len() as u64;
        if total_size <= FILES_TEXT_MAX_BYTES {
            let limit = max_bytes.map_or(first_bytes.len(), |m| first_bytes.len().min(m as usize));
            let partial = max_bytes.is_some_and(|m| m < total_size);
            let slice = first_bytes[..limit].to_vec();
            let line_count = count_text_lines(&slice);
            return Ok(LocalFileReadPrepared {
                meta: FilesFileReadMeta {
                    root: root_handle.to_owned(),
                    path: checked.to_owned(),
                    size: total_size,
                    kind: FilesFileKind::Text as i32,
                    mime: text_mime.to_owned(),
                    line_count,
                    has_line_count: true,
                    total_line_count: if partial { 0 } else { first_read.lines },
                    has_total_line_count: !partial,
                    truncated: false,
                    git_state: String::new(),
                    revision,
                    mtime_ms: 0,
                    sensitive,
                },
                partial,
                body: LocalFileBody::Buffered(slice),
            });
        }

        let is_prefetch_window = purpose == FilesFileReadPurpose::Prefetch && max_bytes.is_some();
        let preview = if let Some(m) = max_bytes.filter(|_| is_prefetch_window) {
            first_bytes[..first_bytes.len().min(m as usize)].to_vec()
        } else {
            trim_preview_budget(first_bytes)
        };
        let line_count = count_text_lines(&preview);
        return Ok(LocalFileReadPrepared {
            meta: FilesFileReadMeta {
                root: root_handle.to_owned(),
                path: checked.to_owned(),
                size: total_size,
                kind: FilesFileKind::Text as i32,
                mime: text_mime.to_owned(),
                line_count,
                has_line_count: true,
                total_line_count: if is_prefetch_window {
                    0
                } else {
                    first_read.lines
                },
                has_total_line_count: !is_prefetch_window,
                truncated: true,
                git_state: String::new(),
                revision,
                mtime_ms: 0,
                sensitive,
            },
            partial: is_prefetch_window,
            body: LocalFileBody::Buffered(preview),
        });
    }

    // Case 2: file has > 2,000 lines.
    if purpose == FilesFileReadPurpose::Prefetch
        && let Some(m) = max_bytes
    {
        let slice = first_bytes[..first_bytes.len().min(m as usize)].to_vec();
        let line_count = count_text_lines(&slice);
        return Ok(LocalFileReadPrepared {
            meta: FilesFileReadMeta {
                root: root_handle.to_owned(),
                path: checked.to_owned(),
                size: first_bytes.len() as u64,
                kind: FilesFileKind::Text as i32,
                mime: text_mime.to_owned(),
                line_count,
                has_line_count: true,
                total_line_count: 0,
                has_total_line_count: false,
                truncated: true,
                git_state: String::new(),
                revision,
                mtime_ms: 0,
                sensitive,
            },
            partial: true,
            body: LocalFileBody::Buffered(slice),
        });
    }

    if first_bytes.len() as u64 > FILES_TEXT_MAX_BYTES {
        let preview = trim_preview_budget(first_bytes);
        let line_count = count_text_lines(&preview);
        return Ok(LocalFileReadPrepared {
            meta: FilesFileReadMeta {
                root: root_handle.to_owned(),
                path: checked.to_owned(),
                size: first_bytes.len() as u64,
                kind: FilesFileKind::Text as i32,
                mime: text_mime.to_owned(),
                line_count,
                has_line_count: true,
                total_line_count: first_read.lines,
                has_total_line_count: true,
                truncated: true,
                git_state: String::new(),
                revision,
                mtime_ms: 0,
                sensitive,
            },
            partial: false,
            body: LocalFileBody::Buffered(preview),
        });
    }

    // First 2,000 lines fit within 512 KiB: check whether the full file is <= 512 KiB.
    let full_bytes =
        match read_core_file_on_machine(machine, abs_path, None, None, timeout, cancel).await {
            Ok(full) => Some(full.text.into_bytes()),
            Err(CoreFileReadFailure::Error(err))
                if err.code == sigo_protocol::DOMAIN_CODE_FILES_CANCELLED
                    || err.message.contains("disconnected") =>
            {
                return Err(err);
            }
            Err(_) => None,
        };

    if let Some(ref full) = full_bytes
        && full.len() as u64 <= FILES_TEXT_MAX_BYTES
    {
        return Ok(LocalFileReadPrepared {
            meta: FilesFileReadMeta {
                root: root_handle.to_owned(),
                path: checked.to_owned(),
                size: full.len() as u64,
                kind: FilesFileKind::Text as i32,
                mime: text_mime.to_owned(),
                line_count: first_read.lines,
                has_line_count: true,
                total_line_count: first_read.lines,
                has_total_line_count: true,
                truncated: false,
                git_state: String::new(),
                revision,
                mtime_ms: 0,
                sensitive,
            },
            partial: false,
            body: LocalFileBody::Buffered(full.clone()),
        });
    }

    let preview = trim_preview_budget(first_bytes);
    let line_count = count_text_lines(&preview);
    let size = full_bytes
        .as_ref()
        .map_or(first_bytes.len() as u64, |b| b.len() as u64);
    Ok(LocalFileReadPrepared {
        meta: FilesFileReadMeta {
            root: root_handle.to_owned(),
            path: checked.to_owned(),
            size,
            kind: FilesFileKind::Text as i32,
            mime: text_mime.to_owned(),
            line_count,
            has_line_count: true,
            total_line_count: first_read.lines,
            has_total_line_count: true,
            truncated: true,
            git_state: String::new(),
            revision,
            mtime_ms: 0,
            sensitive,
        },
        partial: false,
        body: LocalFileBody::Buffered(preview),
    })
}

async fn prepare_remote_binary_or_image(
    machine: &ConnectedRemoteMachine,
    args: RemoteBinaryReplyArgs<'_>,
    cancel: &mut watch::Receiver<bool>,
) -> Result<LocalFileReadPrepared, FilesError> {
    let RemoteBinaryReplyArgs {
        root_str,
        platform,
        root_handle,
        revision,
        checked,
        abs_path,
        max_bytes,
        sensitive,
        timeout_secs,
    } = args;
    if platform == RemotePlatform::Windows {
        if has_image_extension(checked) {
            return Err(FilesError::remote_machine_unsupported());
        }
        return Ok(LocalFileReadPrepared {
            meta: FilesFileReadMeta {
                root: root_handle.to_owned(),
                path: checked.to_owned(),
                size: 0,
                kind: FilesFileKind::Binary as i32,
                mime: "application/octet-stream".to_owned(),
                line_count: 0,
                has_line_count: false,
                total_line_count: 0,
                has_total_line_count: false,
                truncated: false,
                git_state: String::new(),
                revision,
                mtime_ms: 0,
                sensitive,
            },
            partial: false,
            body: LocalFileBody::Empty,
        });
    }

    // Strictly pass argv `["cat", abs_path]` with zero shell interpolation.
    let argv = vec!["cat".to_owned(), abs_path.to_owned()];
    let exec_res = exec_on_machine(
        machine,
        &argv,
        Some(root_str),
        false,
        None,
        timeout_secs,
        cancel,
    )
    .await?;
    if exec_res.timed_out {
        return Err(FilesError::timeout("Remote file read timed out."));
    }
    if exec_res.code != Some(0) {
        let stderr = String::from_utf8_lossy(&exec_res.stderr).to_ascii_lowercase();
        if stderr.contains("no such file")
            || stderr.contains("not found")
            || stderr.contains("enoent")
        {
            return Err(FilesError::not_found("File not found."));
        }
        if stderr.contains("is a directory") || stderr.contains("eisdir") {
            return Err(FilesError::not_file("Path is a directory."));
        }
        return Err(FilesError::unavailable("Could not read remote file."));
    }

    let raw_bytes = exec_res.stdout;
    let total_size = if exec_res.truncated {
        FILES_IMAGE_MAX_BYTES + 1
    } else {
        raw_bytes.len() as u64
    };
    let sniff = &raw_bytes[..raw_bytes.len().min(SNIFF_BYTES)];
    let classified = classify_file_bytes(sniff, total_size);

    if classified.kind == FilesFileKind::Image
        && !exec_res.truncated
        && (raw_bytes.len() as u64) <= FILES_IMAGE_MAX_BYTES
    {
        let total = raw_bytes.len();
        let limit = max_bytes.map_or(total, |m| total.min(m as usize));
        let partial = max_bytes.is_some_and(|m| (m as usize) < total);
        return Ok(LocalFileReadPrepared {
            meta: FilesFileReadMeta {
                root: root_handle.to_owned(),
                path: checked.to_owned(),
                size: total as u64,
                kind: FilesFileKind::Image as i32,
                mime: classified.mime.to_owned(),
                line_count: 0,
                has_line_count: false,
                total_line_count: 0,
                has_total_line_count: false,
                truncated: false,
                git_state: String::new(),
                revision,
                mtime_ms: 0,
                sensitive,
            },
            partial,
            body: LocalFileBody::Buffered(raw_bytes[..limit].to_vec()),
        });
    }

    let mime = if classified.kind == FilesFileKind::Text {
        "application/octet-stream"
    } else {
        classified.mime
    };
    Ok(LocalFileReadPrepared {
        meta: FilesFileReadMeta {
            root: root_handle.to_owned(),
            path: checked.to_owned(),
            size: raw_bytes.len() as u64,
            kind: FilesFileKind::Binary as i32,
            mime: mime.to_owned(),
            line_count: 0,
            has_line_count: false,
            total_line_count: 0,
            has_total_line_count: false,
            truncated: false,
            git_state: String::new(),
            revision,
            mtime_ms: 0,
            sensitive,
        },
        partial: false,
        body: LocalFileBody::Empty,
    })
}

fn map_change_status_to_diff(status: FilesChangeStatus) -> FilesDiffStatus {
    match status {
        FilesChangeStatus::Added => FilesDiffStatus::Added,
        FilesChangeStatus::Deleted => FilesDiffStatus::Deleted,
        FilesChangeStatus::Modified | FilesChangeStatus::Unspecified => FilesDiffStatus::Modified,
    }
}

struct DiffMetaSpec<'a> {
    root: &'a str,
    path: &'a str,
    status: FilesDiffStatus,
    added: u64,
    removed: u64,
    binary: bool,
    oversized: bool,
    untracked: bool,
    revision: u64,
}

fn build_diff_meta(spec: DiffMetaSpec<'_>) -> FilesFileDiffMeta {
    FilesFileDiffMeta {
        root: spec.root.to_owned(),
        path: spec.path.to_owned(),
        status: spec.status as i32,
        added: spec.added,
        removed: spec.removed,
        binary: spec.binary,
        oversized: spec.oversized,
        untracked: spec.untracked,
        sensitive: is_sensitive_file_path(spec.path),
        revision: spec.revision,
    }
}

/// Parameters for [`compute_remote_file_diff`].
pub struct RemoteFileDiffRequest<'a> {
    pub root: &'a ResolvedLocalRoot,
    pub platform: RemotePlatform,
    pub root_handle: &'a str,
    pub revision: u64,
    pub relative_path: &'a str,
    pub timeout_secs: u32,
}

/// Computes a structured unified diff relative to `HEAD` on a remote `hc machine` Git root.
pub async fn compute_remote_file_diff(
    machine: &ConnectedRemoteMachine,
    req: RemoteFileDiffRequest<'_>,
    cancel: &mut watch::Receiver<bool>,
) -> Result<LocalFileDiffResult, FilesError> {
    let RemoteFileDiffRequest {
        root,
        platform,
        root_handle,
        revision,
        relative_path,
        timeout_secs,
    } = req;
    check_cancelled(cancel)?;
    if root.kind != FilesRootKind::Git {
        return Err(FilesError::unavailable(
            "Diff is only available inside a Git repository.",
        ));
    }
    let checked = validate_relative_path(relative_path).map_err(FilesError::invalid_path)?;
    if checked.is_empty() {
        return Err(FilesError::not_file("Path is a directory."));
    }

    let root_str = root.root_path.to_string_lossy().into_owned();
    let abs_path = join_remote_path(&root_str, checked);

    if platform == RemotePlatform::Posix {
        verify_posix_path_inside_root(machine, &root_str, &abs_path, timeout_secs, cancel).await?;
    }

    let status_res = exec_hardened_remote_git(
        machine,
        &[
            "--no-optional-locks",
            "status",
            "--porcelain=v2",
            "-z",
            "--untracked-files=all",
            "--no-renames",
            "--",
            checked,
        ],
        &root_str,
        None,
        timeout_secs,
        cancel,
    )
    .await?;
    if status_res.code != Some(0) {
        return Err(FilesError::unavailable(
            "Could not inspect remote Git status.",
        ));
    }

    let status_entry = parse_porcelain_v2_status(&status_res.stdout)
        .into_iter()
        .find(|e| e.path == checked);

    let timeout = Duration::from_secs(u64::from(timeout_secs.max(1)));

    // Untracked remote file: read via core `file.read` and synthesize all-added hunk.
    if status_entry.as_ref().is_some_and(|e| e.untracked) {
        let first_read = match read_core_file_on_machine(
            machine,
            &abs_path,
            Some(1),
            Some(FILES_TEXT_MAX_LINES),
            timeout,
            cancel,
        )
        .await
        {
            Ok(r) => r,
            Err(CoreFileReadFailure::NotText) => {
                return Ok(LocalFileDiffResult {
                    meta: build_diff_meta(DiffMetaSpec {
                        root: root_handle,
                        path: checked,
                        status: FilesDiffStatus::Untracked,
                        added: 0,
                        removed: 0,
                        binary: true,
                        oversized: false,
                        untracked: true,
                        revision,
                    }),
                    hunks: Vec::new(),
                });
            }
            Err(CoreFileReadFailure::Error(err)) => return Err(err),
        };

        let mut text = first_read.text;
        let mut byte_size = text.len() as u64;
        if byte_size > FILES_DIFF_MAX_BYTES {
            return Ok(LocalFileDiffResult {
                meta: build_diff_meta(DiffMetaSpec {
                    root: root_handle,
                    path: checked,
                    status: FilesDiffStatus::Untracked,
                    added: 0,
                    removed: 0,
                    binary: false,
                    oversized: true,
                    untracked: true,
                    revision,
                }),
                hunks: Vec::new(),
            });
        }
        if first_read.last < first_read.lines {
            match read_core_file_on_machine(machine, &abs_path, None, None, timeout, cancel).await {
                Ok(full) => {
                    text = full.text;
                    byte_size = text.len() as u64;
                }
                Err(CoreFileReadFailure::Error(err))
                    if err.code == sigo_protocol::DOMAIN_CODE_FILES_CANCELLED
                        || err.message.contains("disconnected") =>
                {
                    return Err(err);
                }
                Err(_) => {
                    byte_size = FILES_DIFF_MAX_BYTES + 1;
                }
            }
            if byte_size > FILES_DIFF_MAX_BYTES {
                return Ok(LocalFileDiffResult {
                    meta: build_diff_meta(DiffMetaSpec {
                        root: root_handle,
                        path: checked,
                        status: FilesDiffStatus::Untracked,
                        added: 0,
                        removed: 0,
                        binary: false,
                        oversized: true,
                        untracked: true,
                        revision,
                    }),
                    hunks: Vec::new(),
                });
            }
        }

        let raw_bytes = text.as_bytes();
        let sniff = &raw_bytes[..raw_bytes.len().min(SNIFF_BYTES)];
        let classified = classify_file_bytes(sniff, raw_bytes.len() as u64);
        if classified.kind != FilesFileKind::Text {
            return Ok(LocalFileDiffResult {
                meta: build_diff_meta(DiffMetaSpec {
                    root: root_handle,
                    path: checked,
                    status: FilesDiffStatus::Untracked,
                    added: 0,
                    removed: 0,
                    binary: true,
                    oversized: false,
                    untracked: true,
                    revision,
                }),
                hunks: Vec::new(),
            });
        }

        let synthesized = synthesize_untracked_diff(&text);
        return Ok(LocalFileDiffResult {
            meta: build_diff_meta(DiffMetaSpec {
                root: root_handle,
                path: checked,
                status: FilesDiffStatus::Untracked,
                added: synthesized.added,
                removed: synthesized.removed,
                binary: false,
                oversized: false,
                untracked: true,
                revision,
            }),
            hunks: synthesized.hunks,
        });
    }

    let fallback_status = status_entry
        .as_ref()
        .map_or(FilesDiffStatus::Unchanged, |e| {
            map_change_status_to_diff(e.status)
        });

    // Best-effort POSIX size pre-check so >512 KiB modified files skip `git diff` cleanly.
    if platform == RemotePlatform::Posix && fallback_status != FilesDiffStatus::Deleted {
        let wc_argv = vec!["wc".to_owned(), "-c".to_owned(), abs_path.clone()];
        match exec_on_machine(
            machine,
            &wc_argv,
            Some(&root_str),
            false,
            None,
            timeout_secs,
            cancel,
        )
        .await
        {
            Ok(wc) if wc.code == Some(0) && !wc.timed_out && !wc.truncated => {
                let text = String::from_utf8_lossy(&wc.stdout);
                if let Some(size) = text
                    .split_whitespace()
                    .next()
                    .and_then(|tok| tok.parse::<u64>().ok())
                    && size > FILES_DIFF_MAX_BYTES
                {
                    let is_binary = matches!(
                        read_core_file_on_machine(
                            machine,
                            &abs_path,
                            Some(1),
                            Some(1),
                            timeout,
                            cancel,
                        )
                        .await,
                        Err(CoreFileReadFailure::NotText)
                    );
                    return Ok(LocalFileDiffResult {
                        meta: build_diff_meta(DiffMetaSpec {
                            root: root_handle,
                            path: checked,
                            status: fallback_status,
                            added: 0,
                            removed: 0,
                            binary: is_binary,
                            oversized: !is_binary,
                            untracked: false,
                            revision,
                        }),
                        hunks: Vec::new(),
                    });
                }
            }
            Err(err)
                if err.code == sigo_protocol::DOMAIN_CODE_FILES_CANCELLED
                    || err.message.contains("disconnected") =>
            {
                return Err(err);
            }
            _ => {}
        }
    }

    // Run hardened `git diff` against HEAD (falling back to empty tree on unborn HEAD).
    let mut diff_res = exec_hardened_remote_git(
        machine,
        &[
            "--no-optional-locks",
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            "--no-renames",
            "-U3",
            "HEAD",
            "--",
            checked,
        ],
        &root_str,
        None,
        timeout_secs,
        cancel,
    )
    .await;

    if let Ok(ref res) = diff_res
        && res.code != Some(0)
        && is_unborn_head_stderr(&res.stderr)
    {
        diff_res = exec_hardened_remote_git(
            machine,
            &[
                "--no-optional-locks",
                "diff",
                "--no-ext-diff",
                "--no-textconv",
                "--no-color",
                "--no-renames",
                "-U3",
                GIT_EMPTY_TREE_HASH,
                "--",
                checked,
            ],
            &root_str,
            None,
            timeout_secs,
            cancel,
        )
        .await;
    }

    let diff_out = match diff_res {
        Ok(res) if res.code == Some(0) => {
            if res.stdout.len() > FILES_DIFF_MAX_PAYLOAD_BYTES {
                return Ok(LocalFileDiffResult {
                    meta: build_diff_meta(DiffMetaSpec {
                        root: root_handle,
                        path: checked,
                        status: if fallback_status == FilesDiffStatus::Unchanged {
                            FilesDiffStatus::Modified
                        } else {
                            fallback_status
                        },
                        added: 0,
                        removed: 0,
                        binary: false,
                        oversized: true,
                        untracked: false,
                        revision,
                    }),
                    hunks: Vec::new(),
                });
            }
            String::from_utf8_lossy(&res.stdout).into_owned()
        }
        Ok(_) => {
            return Err(FilesError::unavailable(
                "Could not compute remote Git diff.",
            ));
        }
        Err(err) => return Err(err),
    };

    let parsed = parse_unified_diff(&diff_out);
    let default_status = if !parsed.hunks.is_empty() || parsed.binary {
        FilesDiffStatus::Modified
    } else {
        FilesDiffStatus::Unchanged
    };
    let resolved_status = status_entry
        .as_ref()
        .map(|e| map_change_status_to_diff(e.status))
        .or(parsed.detected_status)
        .unwrap_or(default_status);

    if parsed.binary {
        return Ok(LocalFileDiffResult {
            meta: build_diff_meta(DiffMetaSpec {
                root: root_handle,
                path: checked,
                status: resolved_status,
                added: 0,
                removed: 0,
                binary: true,
                oversized: false,
                untracked: false,
                revision,
            }),
            hunks: Vec::new(),
        });
    }

    Ok(LocalFileDiffResult {
        meta: build_diff_meta(DiffMetaSpec {
            root: root_handle,
            path: checked,
            status: resolved_status,
            added: parsed.added,
            removed: parsed.removed,
            binary: false,
            oversized: false,
            untracked: false,
            revision,
        }),
        hunks: parsed.hunks,
    })
}

/// Computes a remote Git working-tree changes snapshot for `RemoteFilesPoller`.
pub async fn compute_remote_working_tree_changes(
    machine: &ConnectedRemoteMachine,
    root_handle: &str,
    root_path: &str,
    timeout_secs: u32,
    cancel: &mut watch::Receiver<bool>,
) -> Result<FilesChangesSnapshot, FilesChangesUnavailableReason> {
    let status_res = match exec_hardened_remote_git(
        machine,
        &[
            "--no-optional-locks",
            "status",
            "--porcelain=v2",
            "-z",
            "--untracked-files=all",
            "--no-renames",
        ],
        root_path,
        None,
        timeout_secs,
        cancel,
    )
    .await
    {
        Ok(r) if r.code == Some(0) => r,
        Err(err) if err.code == sigo_protocol::DOMAIN_CODE_FILES_TIMEOUT => {
            return Err(FilesChangesUnavailableReason::Timeout);
        }
        _ => return Err(FilesChangesUnavailableReason::Failed),
    };

    let mut numstat_res = exec_hardened_remote_git(
        machine,
        &["--no-optional-locks", "diff", "--numstat", "-z", "HEAD"],
        root_path,
        None,
        timeout_secs,
        cancel,
    )
    .await;

    if let Ok(ref res) = numstat_res
        && res.code != Some(0)
        && is_unborn_head_stderr(&res.stderr)
    {
        numstat_res = exec_hardened_remote_git(
            machine,
            &[
                "--no-optional-locks",
                "diff",
                "--numstat",
                "-z",
                GIT_EMPTY_TREE_HASH,
            ],
            root_path,
            None,
            timeout_secs,
            cancel,
        )
        .await;
    }

    let numstat_stdout = match numstat_res {
        Ok(r) if r.code == Some(0) => r.stdout,
        Err(err) if err.code == sigo_protocol::DOMAIN_CODE_FILES_TIMEOUT => {
            return Err(FilesChangesUnavailableReason::Timeout);
        }
        _ => return Err(FilesChangesUnavailableReason::Failed),
    };

    let status_entries = parse_porcelain_v2_status(&status_res.stdout);
    let numstats = parse_diff_numstat(&numstat_stdout);

    let mut by_path: BTreeMap<String, FilesChangeEntry> = BTreeMap::new();
    for item in status_entries {
        if item.untracked {
            by_path.insert(
                item.path.clone(),
                FilesChangeEntry {
                    path: item.path,
                    status: item.status as i32,
                    untracked: true,
                    added: 0,
                    has_added: false,
                    removed: 0,
                    has_removed: false,
                    binary: false,
                },
            );
            continue;
        }
        let stat = numstats.get(&item.path);
        let (added, has_added, removed, has_removed, binary) = match stat {
            Some(s) if s.binary => (0, false, 0, false, true),
            Some(s) => (
                s.added.unwrap_or(0),
                s.added.is_some(),
                s.removed.unwrap_or(0),
                s.removed.is_some(),
                false,
            ),
            None => (0, false, 0, false, false),
        };
        by_path.insert(
            item.path.clone(),
            FilesChangeEntry {
                path: item.path,
                status: item.status as i32,
                untracked: false,
                added,
                has_added,
                removed,
                has_removed,
                binary,
            },
        );
    }

    let total_entries = by_path.len();
    let truncated = total_entries > FILES_CHANGES_MAX_ENTRIES;
    let entries: Vec<FilesChangeEntry> = by_path
        .into_values()
        .take(FILES_CHANGES_MAX_ENTRIES)
        .collect();

    let mut sum_added = 0u64;
    let mut sum_removed = 0u64;
    for e in &entries {
        if e.has_added {
            sum_added = sum_added.saturating_add(e.added);
        }
        if e.has_removed {
            sum_removed = sum_removed.saturating_add(e.removed);
        }
    }

    Ok(FilesChangesSnapshot {
        root: root_handle.to_owned(),
        is_git_repo: true,
        entries,
        summary: Some(FilesChangesSummary {
            file_count: total_entries as u64,
            added: sum_added,
            removed: sum_removed,
        }),
        truncated,
        unavailable: false,
        unavailable_reason: FilesChangesUnavailableReason::Unspecified as i32,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_windows_paths_and_normalizes_posix_containment() {
        assert!(is_windows_remote_path("C:/workspace/repo"));
        assert!(is_windows_remote_path("D:\\repo"));
        assert!(is_windows_remote_path("\\\\server\\share"));
        assert!(!is_windows_remote_path("/home/dev/repo"));

        assert_eq!(normalize_remote_root("/home/dev/repo///"), "/home/dev/repo");
        assert_eq!(
            normalize_remote_root("C:/workspace/repo/"),
            "C:/workspace/repo"
        );
        assert_eq!(remote_base_name("C:/workspace/repo"), "repo");
        assert_eq!(remote_base_name("/home/dev/my-repo"), "my-repo");

        assert!(is_inside_posix_root("/srv/repo", "/srv/repo/src/lib.rs"));
        assert!(is_inside_posix_root("/srv/repo", "/srv/repo/a/../b.rs"));
        assert!(!is_inside_posix_root("/srv/repo", "/srv/repo-evil/secret"));
        assert!(!is_inside_posix_root("/srv/repo", "/srv/repo/../outside"));
    }

    #[test]
    fn hardens_readonly_git_args_and_blocks_unsafe_flags() {
        let rev = build_hardened_readonly_git_args(&["rev-parse", "--show-toplevel"]).unwrap();
        assert_eq!(&rev[0..2], &["-c", "core.fsmonitor=false"]);
        assert_eq!(&rev[8..], &["rev-parse", "--show-toplevel"]);

        let diff = build_hardened_readonly_git_args(&["diff", "HEAD", "--", "a.rs"]).unwrap();
        assert!(diff.contains(&"--no-ext-diff".to_owned()));
        assert!(diff.contains(&"--no-textconv".to_owned()));

        assert!(build_hardened_readonly_git_args(&["diff", "--ext-diff", "HEAD"]).is_err());
        assert!(build_hardened_readonly_git_args(&["diff", "--output=/tmp/x", "HEAD"]).is_err());
        assert!(build_hardened_readonly_git_args(&["commit", "-m", "nope"]).is_err());
        assert!(build_hardened_readonly_git_args(&["-c", "foo=bar", "status"]).is_err());
    }
}
