use std::collections::{HashMap, HashSet};
use std::fmt::Write as _;
use std::fs::{self, File, Metadata};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

#[cfg(unix)]
use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};

use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use url::Url;
use uuid::Uuid;

use crate::completion_scripts::CompletionShell;

const MAX_PREFIX_LEN: usize = 2_048;
const MAX_CACHE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_CACHED_NAMES: usize = 1_000;
const MAX_CANDIDATES: usize = 100;
const MAX_TIMESTAMP: u64 = 8_640_000_000_000_000;
const DEFAULT_SERVICE_ORIGIN: &str = "https://api.sigo.sh";
const LOCAL_AGENT_CACHE_FILE: &str = "local-agents.json";
const REPLICA_DATABASE_FILE: &str = "workspace-replica.sqlite";
const ENVIRONMENT_DATABASE_FILE: &str = "environment.sqlite";

const VALUE_OPTIONS: &[&str] = &[
    "--computer",
    "--workspace",
    "--status",
    "--priority",
    "--owner",
    "--due-date",
    "--title",
    "--text",
    "--key",
    "--until",
    "--timeout",
];

#[derive(Debug, Clone, PartialEq, Eq)]
struct Candidate {
    value: String,
    label: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CompletionKind {
    Computer,
    Task,
    Agent,
}

#[derive(Debug)]
struct TargetRequest {
    kind: CompletionKind,
    computer: Option<String>,
    workspace: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CompletionScope {
    pub service: String,
    pub account_id: String,
    pub receipt_id: String,
    pub local_link_at: Option<i64>,
}

struct CompletionScopeStamp {
    path: PathBuf,
    meta: Metadata,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ScopeFile {
    account_id: String,
    receipt_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct LocalAgentsFile {
    observed_at: u64,
    agents: Vec<LocalAgentEntry>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct LocalAgentEntry {
    name: String,
    #[serde(rename = "needsYou")]
    _needs_you: bool,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ComputersFile {
    observed_at: u64,
    computers: Vec<CachedComputer>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CachedComputer {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub generation: Option<String>,
    pub local: bool,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RemoteAgentsFile {
    observed_at: u64,
    agents: Vec<CachedRemoteAgent>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CachedRemoteAgent {
    pub name: String,
    pub selector: String,
}

pub fn run(args: &[String], stdout: &mut dyn Write) -> i32 {
    run_in_state_dir(&cli_state_dir(), args, stdout)
}

pub(crate) fn run_in_state_dir(state: &Path, args: &[String], stdout: &mut dyn Write) -> i32 {
    let Some((shell_arg, rest)) = args.split_first() else {
        return 0;
    };
    let Some(shell) = CompletionShell::parse(shell_arg) else {
        return 0;
    };
    let Some((prefix, words)) = rest.split_last() else {
        return 0;
    };
    if prefix.len() > MAX_PREFIX_LEN {
        return 0;
    }
    let Some(request) = parse_target(words) else {
        return 0;
    };

    let mut items: Vec<Candidate> = collect_candidates(state, &request, prefix)
        .into_iter()
        .filter(|candidate| {
            is_valid_candidate(candidate)
                && (matches_prefix(&candidate.value, prefix)
                    || matches_prefix(&candidate.label, prefix))
        })
        .collect();
    items.sort_by(|a, b| a.value.cmp(&b.value));

    let mut seen = HashSet::new();
    let mut lines = Vec::new();
    for item in items {
        if !seen.insert(item.value.clone()) {
            continue;
        }
        if shell == CompletionShell::Bash {
            lines.push(item.value);
        } else {
            let label = sanitize_control_chars(&item.label);
            lines.push(format!("{}\t{label}", item.value));
        }
        if lines.len() == MAX_CANDIDATES {
            break;
        }
    }

    if !lines.is_empty() {
        let _ = writeln!(stdout, "{}", lines.join("\n"));
    }
    0
}

fn cli_state_dir() -> PathBuf {
    sigo_daemon::paths::default_state_dir()
}

fn parse_target(words: &[String]) -> Option<TargetRequest> {
    let noun = words.first()?.as_str();
    let verb = words.get(1).map(String::as_str);
    let rest = if noun == "inbox" {
        &words[1..]
    } else if words.len() >= 2 {
        &words[2..]
    } else {
        &[]
    };
    let accepts_computer = matches!(
        noun,
        "inbox" | "agent" | "terminal" | "space" | "device" | "devices"
    );

    let mut computer: Option<String> = None;
    let mut workspace: Option<String> = None;
    let mut operands = 0usize;
    let mut options = true;
    let mut index = 0usize;

    while index < rest.len() {
        let word = rest[index].as_str();
        if word == "--" {
            options = false;
            index += 1;
            continue;
        }
        if options && word.starts_with("--") {
            let (flag, inline_value) = match word.find('=') {
                Some(eq) => (&word[..eq], Some(&word[eq + 1..])),
                None => (word, None),
            };
            if !VALUE_OPTIONS.contains(&flag) {
                index += 1;
                continue;
            }
            let value = match inline_value {
                Some(val) => Some(val),
                None => {
                    index += 1;
                    rest.get(index).map(String::as_str)
                }
            };
            if flag == "--computer" && value.is_none() && accepts_computer {
                return Some(TargetRequest {
                    kind: CompletionKind::Computer,
                    computer: None,
                    workspace: None,
                });
            }
            if flag == "--computer" {
                computer = value.map(ToOwned::to_owned);
            }
            if flag == "--workspace" {
                workspace = value.map(ToOwned::to_owned);
            }
            index += 1;
            continue;
        }
        operands += 1;
        index += 1;
    }

    if operands != 0 {
        return None;
    }
    let verb = verb?;
    let kind = match noun {
        "computer" if matches!(verb, "view" | "connect" | "update" | "rename" | "unlink") => {
            CompletionKind::Computer
        }
        "task" if matches!(verb, "view" | "edit" | "close" | "comment") => CompletionKind::Task,
        "agent" if matches!(verb, "view" | "reply" | "stop" | "wait") => CompletionKind::Agent,
        _ => return None,
    };

    Some(TargetRequest {
        kind,
        computer,
        workspace,
    })
}

fn collect_candidates(state: &Path, request: &TargetRequest, prefix: &str) -> Vec<Candidate> {
    let local_names: Vec<Candidate> = if request.kind == CompletionKind::Agent {
        read_local_agents(state)
            .into_iter()
            .map(|name| Candidate {
                value: encode_selector(&name, CompletionKind::Agent),
                label: name,
            })
            .collect()
    } else {
        Vec::new()
    };

    let fallback = if request.kind == CompletionKind::Agent && request.computer.is_none() {
        local_names.clone()
    } else {
        Vec::new()
    };

    let Some((scope, stamp)) = active_completion_scope(state) else {
        return fallback;
    };

    if request.kind == CompletionKind::Task {
        let env_workspace = std::env::var("SIGO_WORKSPACE").ok();
        let workspace = request.workspace.as_deref().or(env_workspace.as_deref());
        let result = read_task_completion(state, &scope, &prefix.to_lowercase(), workspace);
        return if scope_stamp_unchanged(&stamp) {
            result
        } else {
            Vec::new()
        };
    }

    if completion_receipt_revoked(state, &scope) {
        return fallback;
    }

    let computers = read_completion_computers(state, &scope);
    let result = if request.kind == CompletionKind::Computer {
        let mut counts: HashMap<String, usize> = HashMap::new();
        for computer in &computers {
            *counts.entry(computer.name.to_lowercase()).or_insert(0) += 1;
        }
        computers
            .into_iter()
            .map(|computer| {
                let unique = counts.get(&computer.name.to_lowercase()).copied() == Some(1);
                let raw = if unique { &computer.name } else { &computer.id };
                Candidate {
                    value: encode_selector(raw, CompletionKind::Computer),
                    label: computer.name,
                }
            })
            .collect()
    } else {
        let eligible: Vec<&CachedComputer> = match request.computer.as_deref() {
            None => computers.iter().collect(),
            Some(selected) => computers
                .iter()
                .filter(|c| {
                    selected == c.id
                        || selected == encode_selector(&c.name, CompletionKind::Computer)
                })
                .collect(),
        };
        let mut combined = Vec::new();
        if request.computer.is_none() || eligible.iter().any(|c| c.local) {
            combined.extend(local_names);
        }
        for computer in eligible {
            for agent in read_remote_agents(state, &scope, computer) {
                combined.push(Candidate {
                    value: agent.selector,
                    label: agent.name,
                });
            }
        }
        combined
    };

    if scope_stamp_unchanged(&stamp) {
        result
    } else {
        fallback
    }
}

fn active_completion_scope(state: &Path) -> Option<(CompletionScope, CompletionScopeStamp)> {
    let raw_origin =
        std::env::var("SIGO_SERVICE_ORIGIN").unwrap_or_else(|_| DEFAULT_SERVICE_ORIGIN.to_owned());
    let parsed = Url::parse(&raw_origin).ok()?;
    if !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.path() != "/"
        || parsed.query().is_some()
        || parsed.fragment().is_some()
    {
        return None;
    }
    let service = parsed.origin().ascii_serialization();
    if service == "null" {
        return None;
    }

    let (mut scope, stamp) = read_completion_scope_snapshot(state, &service)?;
    let env_db = state.join(ENVIRONMENT_DATABASE_FILE);
    if !env_db.exists() {
        return Some((scope, stamp));
    }

    let link = read_account_link_snapshot(&env_db)?;
    let Some(link) = link else {
        return Some((scope, stamp));
    };
    if link.unlinked_at.is_some() {
        return Some((scope, stamp));
    }
    if link.service == service && link.account_id == scope.account_id {
        scope.local_link_at = Some(link.linked_at);
        Some((scope, stamp))
    } else {
        None
    }
}

fn read_completion_scope(state: &Path, service: &str) -> Option<CompletionScope> {
    read_completion_scope_snapshot(state, service).map(|(scope, _)| scope)
}

fn read_completion_scope_snapshot(
    state: &Path,
    service: &str,
) -> Option<(CompletionScope, CompletionScopeStamp)> {
    if std::env::var_os("SIGO_TOKEN").is_some() {
        return None;
    }
    let file = hashed_cache_file("scope", &[service]);
    let (saved, path, meta): (ScopeFile, PathBuf, Metadata) =
        read_cli_cache_json_snapshot(state, &file)?;
    if saved.account_id.is_empty()
        || saved.account_id.len() > 256
        || !is_valid_receipt_id(&saved.receipt_id)
    {
        return None;
    }
    let scope = CompletionScope {
        service: service.to_owned(),
        account_id: saved.account_id,
        receipt_id: saved.receipt_id,
        local_link_at: None,
    };
    Some((scope, CompletionScopeStamp { path, meta }))
}

fn scope_stamp_unchanged(stamp: &CompletionScopeStamp) -> bool {
    let Some(current) = fs::symlink_metadata(&stamp.path).ok() else {
        return false;
    };
    if !same_file_snapshot(&stamp.meta, &current) || !is_private_file(&current) {
        return false;
    }
    let Some(cache_dir) = stamp.path.parent() else {
        return false;
    };
    let Some(cache_meta) = fs::symlink_metadata(cache_dir).ok() else {
        return false;
    };
    if !is_private_dir(&cache_meta) {
        return false;
    }
    let Some(state) = cache_dir.parent() else {
        return false;
    };
    let Some(state_meta) = fs::symlink_metadata(state).ok() else {
        return false;
    };
    is_private_dir(&state_meta)
}

fn same_completion_scope(state: &Path, scope: &CompletionScope) -> bool {
    match read_completion_scope(state, &scope.service) {
        Some(current) => {
            current.account_id == scope.account_id && current.receipt_id == scope.receipt_id
        }
        None => false,
    }
}

fn read_local_agents(state: &Path) -> Vec<String> {
    let Some(file): Option<LocalAgentsFile> = read_cli_cache_json(state, LOCAL_AGENT_CACHE_FILE)
    else {
        return Vec::new();
    };
    if file.observed_at > MAX_TIMESTAMP || file.agents.len() > MAX_CACHED_NAMES {
        return Vec::new();
    }
    if file.agents.iter().any(|a| !is_valid_cached_name(&a.name)) {
        return Vec::new();
    }
    file.agents.into_iter().map(|a| a.name).collect()
}

fn read_completion_computers(state: &Path, scope: &CompletionScope) -> Vec<CachedComputer> {
    let file = hashed_cache_file(
        "computers",
        &[&scope.service, &scope.account_id, &scope.receipt_id],
    );
    let Some(parsed): Option<ComputersFile> = read_cli_cache_json(state, &file) else {
        return Vec::new();
    };
    if parsed.observed_at > MAX_TIMESTAMP || parsed.computers.len() > MAX_CACHED_NAMES {
        return Vec::new();
    }
    let valid = parsed.computers.iter().all(|c| {
        is_valid_cached_name(&c.id)
            && is_valid_cached_name(&c.name)
            && c.generation.as_deref().is_none_or(is_valid_cached_name)
    });
    if !valid {
        return Vec::new();
    }
    parsed.computers
}

fn read_remote_agents(
    state: &Path,
    scope: &CompletionScope,
    computer: &CachedComputer,
) -> Vec<CachedRemoteAgent> {
    if computer.local {
        return Vec::new();
    }
    let Some(local_link_at) = scope.local_link_at else {
        return Vec::new();
    };
    let Some(generation) = computer.generation.as_deref() else {
        return Vec::new();
    };
    let link_at_str = local_link_at.to_string();
    let file = hashed_cache_file(
        "remote-agents",
        &[
            &scope.service,
            &scope.account_id,
            &scope.receipt_id,
            &link_at_str,
            &computer.id,
            generation,
        ],
    );
    let Some(parsed): Option<RemoteAgentsFile> = read_cli_cache_json(state, &file) else {
        return Vec::new();
    };
    if parsed.observed_at > MAX_TIMESTAMP || parsed.agents.len() > MAX_CACHED_NAMES {
        return Vec::new();
    }
    let valid = parsed.agents.iter().all(|a| {
        is_valid_cached_name(&a.name) && !a.selector.is_empty() && a.selector.len() <= 2_048
    });
    if !valid {
        return Vec::new();
    }
    parsed.agents
}

struct AccountLinkRow {
    service: String,
    account_id: String,
    linked_at: i64,
    unlinked_at: Option<i64>,
}

/// Returns `Some(Some(row))` if a link row exists, `Some(None)` if the table/row is absent,
/// or `None` on I/O / schema / permission errors (matching TS `readAccountLinkSnapshot` throwing).
fn read_account_link_snapshot(path: &Path) -> Option<Option<AccountLinkRow>> {
    let info = fs::symlink_metadata(path).ok()?;
    if !info.is_file() {
        return None;
    }
    read_sqlite_snapshot(path, &info, |conn| {
        match conn.query_row(
            "SELECT service, account_id, linked_at, unlinked_at FROM account_link WHERE singleton = 1",
            [],
            |row| {
                Ok(AccountLinkRow {
                    service: row.get(0)?,
                    account_id: row.get(1)?,
                    linked_at: row.get(2)?,
                    unlinked_at: row.get(3)?,
                })
            },
        ) {
            Ok(row) => Ok(Some(row)),
            Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
            Err(err) if err.to_string().contains("no such table: account_link") => Ok(None),
            Err(err) => Err(err),
        }
    })
}

fn completion_receipt_revoked(state: &Path, scope: &CompletionScope) -> bool {
    let path = state.join(REPLICA_DATABASE_FILE);
    if !path.exists() {
        return false;
    }
    let Some(scope_id) = workspace_scope_key(scope) else {
        return true;
    };
    let result = read_cached_replica(state, |conn| {
        let found: bool = conn
            .query_row(
                "SELECT 1 FROM replica_revoked_receipts WHERE scope_id = ?1 AND receipt_id = ?2",
                rusqlite::params![scope_id, scope.receipt_id],
                |_| Ok(true),
            )
            .unwrap_or(false);
        Ok(found)
    });
    match result {
        Ok(Some(revoked)) => revoked,
        Ok(None) => false,
        // Fail closed when the replica exists but cannot be read safely.
        Err(()) => true,
    }
}

#[derive(Deserialize)]
struct WorkspaceEntityRow<'a> {
    #[serde(default)]
    key: Option<std::borrow::Cow<'a, str>>,
    #[serde(default)]
    name: Option<std::borrow::Cow<'a, str>>,
}

#[derive(Deserialize)]
struct TaskEntityRow<'a> {
    #[serde(default)]
    title: Option<std::borrow::Cow<'a, str>>,
    #[serde(
        rename = "deletedAt",
        default,
        deserialize_with = "deserialize_deleted_at_is_null"
    )]
    deleted_at_is_null: bool,
}

fn deserialize_deleted_at_is_null<'de, D>(deserializer: D) -> Result<bool, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Ok(Option::<serde::de::IgnoredAny>::deserialize(deserializer)?.is_none())
}

fn format_i64_bytes(mut value: i64, buf: &mut [u8; 24]) -> &[u8] {
    let mut i = buf.len();
    if value == 0 {
        i -= 1;
        buf[i] = b'0';
        return &buf[i..];
    }
    let negative = value < 0;
    while value != 0 {
        i -= 1;
        buf[i] = b'0' + (value % 10).unsigned_abs() as u8;
        value /= 10;
    }
    if negative {
        i -= 1;
        buf[i] = b'-';
    }
    &buf[i..]
}

fn key_number_matches_prefix(ws_key_lower: &str, number: i64, prefix_lower: &str) -> bool {
    if prefix_lower.is_empty() {
        return true;
    }
    let key_bytes = ws_key_lower.as_bytes();
    let prefix_bytes = prefix_lower.as_bytes();
    if prefix_bytes.len() <= key_bytes.len() {
        return key_bytes.starts_with(prefix_bytes);
    }
    if !prefix_bytes.starts_with(key_bytes) || prefix_bytes[key_bytes.len()] != b'-' {
        return false;
    }
    let num_prefix = &prefix_bytes[key_bytes.len() + 1..];
    if num_prefix.is_empty() {
        return true;
    }
    let mut buf = [0u8; 24];
    format_i64_bytes(number, &mut buf).starts_with(num_prefix)
}

fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() {
        return Some(0);
    }
    let first = needle[0];
    let last_start = haystack.len().checked_sub(needle.len())?;
    let mut i = 0;
    while i <= last_start {
        let rel = haystack[i..=last_start].iter().position(|&b| b == first)?;
        let pos = i + rel;
        if &haystack[pos..pos + needle.len()] == needle {
            return Some(pos);
        }
        i = pos + 1;
    }
    None
}

fn raw_json_may_match_ascii_title_prefix(data: &[u8], prefix_lower: &[u8]) -> bool {
    // Fall back to full JSON parsing if any escape sequence exists (such as \uXXXX).
    if data.contains(&b'\\') {
        return true;
    }
    const NEEDLE: &[u8] = b"\"title\"";
    let mut offset = 0;
    while offset + NEEDLE.len() < data.len() {
        let Some(pos) = find_subslice(&data[offset..], NEEDLE) else {
            return false;
        };
        let mut i = offset + pos + NEEDLE.len();
        while i < data.len() && matches!(data[i], b' ' | b'\t' | b'\r' | b'\n') {
            i += 1;
        }
        if i < data.len() && data[i] == b':' {
            i += 1;
            while i < data.len() && matches!(data[i], b' ' | b'\t' | b'\r' | b'\n') {
                i += 1;
            }
            if i < data.len() && data[i] == b'"' {
                let start = i + 1;
                if let Some(window) = data.get(start..start + prefix_lower.len())
                    && window.eq_ignore_ascii_case(prefix_lower)
                {
                    return true;
                }
            }
        }
        offset += pos + NEEDLE.len();
    }
    false
}

fn read_task_completion(
    state: &Path,
    scope: &CompletionScope,
    prefix_lower: &str,
    workspace: Option<&str>,
) -> Vec<Candidate> {
    let Some(scope_id) = workspace_scope_key(scope) else {
        return Vec::new();
    };
    let workspace_lower = workspace.map(str::to_lowercase);
    let prefix_ascii = prefix_lower.is_ascii();
    let result = read_cached_replica(state, |conn| {
        let revoked: bool = conn
            .query_row(
                "SELECT 1 FROM replica_revoked_receipts WHERE scope_id = ?1 AND receipt_id = ?2 LIMIT 1",
                rusqlite::params![&scope_id, &scope.receipt_id],
                |_| Ok(true),
            )
            .unwrap_or(false);
        if revoked {
            return Ok(Some(Vec::new()));
        }

        let mut workspaces: Vec<(String, String, String)> = Vec::new();
        {
            let mut stmt =
                conn.prepare("SELECT id, data FROM replica_workspaces WHERE scope_id = ?1")?;
            let mut rows = stmt.query(rusqlite::params![&scope_id])?;
            while let Some(row) = rows.next()? {
                let id = row.get_ref(0)?.as_str()?;
                let data = row.get_ref(1)?.as_bytes()?;
                let Ok(parsed) = serde_json::from_slice::<WorkspaceEntityRow<'_>>(data) else {
                    continue;
                };
                let Some(key) = parsed.key else {
                    continue;
                };
                if key.is_empty() || key.len() > 32 {
                    continue;
                }
                let key_lower = key.to_lowercase();
                if let Some(ref filter) = workspace_lower {
                    let name_matches = parsed
                        .name
                        .as_deref()
                        .is_some_and(|name| name.to_lowercase() == *filter);
                    if id.to_lowercase() != *filter && key_lower != *filter && !name_matches {
                        continue;
                    }
                }
                workspaces.push((id.to_owned(), key.into_owned(), key_lower));
            }
        }

        if workspaces.is_empty() {
            return Ok(Some(Vec::new()));
        }
        workspaces.sort_by(|a, b| a.1.cmp(&b.1));

        let mut stmt = conn.prepare(
            "SELECT number, data
             FROM replica_entities
             WHERE scope_id = ?1
               AND workspace_id = ?2
               AND collection = 'tasks'
               AND number > 0
             ORDER BY number ASC",
        )?;

        let mut collected: Vec<(String, i64, String)> = Vec::new();
        'workspaces: for (workspace_id, key, key_lower) in &workspaces {
            let mut rows = stmt.query(rusqlite::params![&scope_id, workspace_id])?;
            while let Some(row) = rows.next()? {
                let number = row.get_ref(0)?.as_i64()?;
                let data = row.get_ref(1)?.as_bytes()?;
                let key_matches = key_number_matches_prefix(key_lower, number, prefix_lower);
                if !key_matches
                    && prefix_ascii
                    && !raw_json_may_match_ascii_title_prefix(data, prefix_lower.as_bytes())
                {
                    continue;
                }
                let Ok(parsed) = serde_json::from_slice::<TaskEntityRow<'_>>(data) else {
                    continue;
                };
                if !parsed.deleted_at_is_null {
                    continue;
                }
                let Some(title) = parsed.title else {
                    continue;
                };
                if title.is_empty() || title.len() > 512 {
                    continue;
                }
                if !key_matches && !title.to_lowercase().starts_with(prefix_lower) {
                    continue;
                }
                collected.push((key.clone(), number, title.into_owned()));
                if collected.len() == MAX_CANDIDATES {
                    break 'workspaces;
                }
            }
        }
        Ok(Some(
            collected
                .into_iter()
                .map(|(key, number, title)| Candidate {
                    value: format!("{key}-{number}"),
                    label: title,
                })
                .collect(),
        ))
    });
    match result {
        Ok(Some(Some(items))) => items,
        _ => Vec::new(),
    }
}

fn read_cached_replica<T>(
    state: &Path,
    read: impl FnOnce(&Connection) -> rusqlite::Result<T>,
) -> Result<Option<T>, ()> {
    let path = state.join(REPLICA_DATABASE_FILE);
    let Ok(info) = fs::symlink_metadata(&path) else {
        return Ok(None);
    };
    let Ok(parent) = fs::symlink_metadata(state) else {
        return Err(());
    };
    if !is_private_dir(&parent) || !info.is_file() || !is_owned_by_current_uid(&info) {
        return Err(());
    }
    read_sqlite_snapshot(&path, &info, read).map(Some).ok_or(())
}

fn read_sqlite_snapshot<T>(
    path: &Path,
    initial: &Metadata,
    read: impl FnOnce(&Connection) -> rusqlite::Result<T>,
) -> Option<T> {
    let mut wal_os = path.as_os_str().to_os_string();
    wal_os.push("-wal");
    let wal_path = PathBuf::from(wal_os);
    let has_wal = wal_path.exists();

    let conn = if has_wal {
        Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .ok()?
    } else {
        let mut uri = Url::from_file_path(path).ok()?;
        uri.set_query(Some("immutable=1"));
        Connection::open_with_flags(
            uri.as_str(),
            OpenFlags::SQLITE_OPEN_READ_ONLY
                | OpenFlags::SQLITE_OPEN_URI
                | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .ok()?
    };
    let _ = conn.busy_timeout(std::time::Duration::ZERO);
    let value = read(&conn).ok()?;
    drop(conn);

    if !has_wal {
        let current = fs::symlink_metadata(path).ok()?;
        if !same_file_snapshot(initial, &current) || wal_path.exists() {
            return None;
        }
    }
    Some(value)
}

fn same_file_snapshot(a: &Metadata, b: &Metadata) -> bool {
    #[cfg(unix)]
    {
        a.ino() == b.ino()
            && a.len() == b.len()
            && a.mtime() == b.mtime()
            && a.mtime_nsec() == b.mtime_nsec()
    }
    #[cfg(not(unix))]
    {
        a.len() == b.len() && a.modified().ok() == b.modified().ok()
    }
}

/// Atomically publishes the active completion scope for a stored account credential.
pub fn publish_completion_scope(state: &Path, service: &str, account_id: &str, receipt_id: &str) {
    if account_id.is_empty() || account_id.len() > 256 || !is_valid_receipt_id(receipt_id) {
        return;
    }
    let file = hashed_cache_file("scope", &[service]);
    let payload = ScopeFile {
        account_id: account_id.to_owned(),
        receipt_id: receipt_id.to_owned(),
    };
    let _ = write_cli_cache_json(state, &file, &payload);
}

/// Removes the stored completion scope and its cached Computers snapshot on logout.
pub fn clear_completion_scope(state: &Path, service: &str) {
    let scope_file = hashed_cache_file("scope", &[service]);
    if let Some(saved) = read_cli_cache_json::<ScopeFile>(state, &scope_file) {
        let computers_file = hashed_cache_file(
            "computers",
            &[service, &saved.account_id, &saved.receipt_id],
        );
        remove_cli_cache_file(state, &computers_file);
    }
    remove_cli_cache_file(state, &scope_file);
}

/// Atomically updates the offline Computer completion cache for the active stored account scope.
pub fn save_completion_computers(
    state: &Path,
    scope: &CompletionScope,
    computers: &[CachedComputer],
    observed_at_ms: u64,
) {
    if !same_completion_scope(state, scope) {
        return;
    }
    let file = hashed_cache_file(
        "computers",
        &[&scope.service, &scope.account_id, &scope.receipt_id],
    );
    let trimmed: Vec<CachedComputer> = computers
        .iter()
        .filter(|c| {
            is_valid_cached_name(&c.id)
                && is_valid_cached_name(&c.name)
                && c.generation.as_deref().is_none_or(is_valid_cached_name)
        })
        .take(MAX_CACHED_NAMES)
        .cloned()
        .collect();
    let payload = ComputersFile {
        observed_at: observed_at_ms.min(MAX_TIMESTAMP),
        computers: trimmed,
    };
    let _ = write_cli_cache_json(state, &file, &payload);
}

/// Atomically updates the offline remote Agent completion cache for one linked Computer generation.
pub fn save_remote_agent_names(
    state: &Path,
    scope: &CompletionScope,
    computer_id: &str,
    generation: &str,
    agents: &[CachedRemoteAgent],
    observed_at_ms: u64,
) {
    if !same_completion_scope(state, scope)
        || !is_valid_cached_name(computer_id)
        || !is_valid_cached_name(generation)
    {
        return;
    }
    let file = hashed_cache_file(
        "remote-agents",
        &[
            &scope.service,
            &scope.account_id,
            &scope.receipt_id,
            computer_id,
            generation,
        ],
    );
    let trimmed: Vec<CachedRemoteAgent> = agents
        .iter()
        .filter(|a| is_valid_cached_name(&a.name) && is_valid_cached_name(&a.selector))
        .take(MAX_CACHED_NAMES)
        .cloned()
        .collect();
    let payload = RemoteAgentsFile {
        observed_at: observed_at_ms.min(MAX_TIMESTAMP),
        agents: trimmed,
    };
    let _ = write_cli_cache_json(state, &file, &payload);
}

fn ensure_private_cache_dir(state: &Path) -> Option<PathBuf> {
    if !state.exists() {
        let mut builder = fs::DirBuilder::new();
        builder.recursive(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.create(state).ok()?;
    }
    let state_meta = fs::symlink_metadata(state).ok()?;
    if !is_private_dir(&state_meta) {
        return None;
    }
    let cache_dir = state.join("cli-cache");
    if !cache_dir.exists() {
        let mut builder = fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.create(&cache_dir).ok()?;
    }
    let cache_meta = fs::symlink_metadata(&cache_dir).ok()?;
    if !is_private_dir(&cache_meta) {
        return None;
    }
    Some(cache_dir)
}

fn write_cli_cache_json<T: Serialize>(state: &Path, file_name: &str, value: &T) -> Option<()> {
    let cache_dir = ensure_private_cache_dir(state)?;
    let bytes = serde_json::to_vec(value).ok()?;
    if bytes.len() as u64 > MAX_CACHE_BYTES {
        return None;
    }
    let staged = cache_dir.join(format!("{file_name}.{}.tmp", Uuid::new_v4()));
    let target = cache_dir.join(file_name);

    let mut opts = fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    opts.mode(0o600);

    let res = (|| -> std::io::Result<()> {
        let mut file = opts.open(&staged)?;
        #[cfg(unix)]
        file.set_permissions(fs::Permissions::from_mode(0o600))?;
        file.write_all(&bytes)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&staged, &target)?;
        Ok(())
    })();
    if res.is_err() {
        let _ = fs::remove_file(&staged);
        return None;
    }
    Some(())
}

fn remove_cli_cache_file(state: &Path, file_name: &str) {
    let cache_dir = state.join("cli-cache");
    if let Ok(state_meta) = fs::symlink_metadata(state)
        && let Ok(cache_meta) = fs::symlink_metadata(&cache_dir)
        && is_private_dir(&state_meta)
        && is_private_dir(&cache_meta)
    {
        let _ = fs::remove_file(cache_dir.join(file_name));
    }
}

fn read_cli_cache_json<T: for<'de> Deserialize<'de>>(state: &Path, file_name: &str) -> Option<T> {
    read_cli_cache_json_snapshot(state, file_name).map(|(value, _, _)| value)
}

fn read_cli_cache_json_snapshot<T: for<'de> Deserialize<'de>>(
    state: &Path,
    file_name: &str,
) -> Option<(T, PathBuf, Metadata)> {
    let cache_dir = state.join("cli-cache");
    let state_meta = fs::symlink_metadata(state).ok()?;
    let cache_meta = fs::symlink_metadata(&cache_dir).ok()?;
    if !is_private_dir(&state_meta) || !is_private_dir(&cache_meta) {
        return None;
    }

    let path = cache_dir.join(file_name);
    let file = open_no_follow(&path)?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || !is_private_file(&meta) || meta.len() > MAX_CACHE_BYTES {
        return None;
    }

    let expected_len = usize::try_from(meta.len()).ok()?;
    let mut bytes = Vec::with_capacity(expected_len + 1);
    file.take(MAX_CACHE_BYTES + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() != expected_len {
        return None;
    }
    serde_json::from_slice(&bytes)
        .ok()
        .map(|value| (value, path, meta))
}

fn open_no_follow(path: &Path) -> Option<File> {
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    options.open(path).ok()
}

#[cfg(unix)]
fn current_uid() -> u32 {
    // SAFETY: `getuid` has no preconditions and always returns the process real UID.
    unsafe { libc::getuid() }
}

fn is_owned_by_current_uid(meta: &Metadata) -> bool {
    #[cfg(unix)]
    {
        meta.uid() == current_uid()
    }
    #[cfg(not(unix))]
    {
        let _ = meta;
        true
    }
}

fn is_private_dir(meta: &Metadata) -> bool {
    if !meta.is_dir() || !is_owned_by_current_uid(meta) {
        return false;
    }
    #[cfg(unix)]
    {
        (meta.permissions().mode() & 0o077) == 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

fn is_private_file(meta: &Metadata) -> bool {
    if !meta.is_file() || !is_owned_by_current_uid(meta) {
        return false;
    }
    #[cfg(unix)]
    {
        (meta.permissions().mode() & 0o077) == 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

fn hashed_cache_file(prefix: &str, key: &[&str]) -> String {
    let json = serde_json::to_string(key).unwrap_or_default();
    let digest = Sha256::digest(json.as_bytes());
    let mut hex = String::with_capacity(64);
    for byte in digest {
        let _ = write!(&mut hex, "{byte:02x}");
    }
    format!("{prefix}-{hex}.json")
}

fn workspace_scope_key(scope: &CompletionScope) -> Option<String> {
    serde_json::to_string(&[scope.service.as_str(), scope.account_id.as_str()]).ok()
}

fn is_valid_cached_name(value: &str) -> bool {
    !value.is_empty() && value.len() <= 512
}

fn is_valid_receipt_id(value: &str) -> bool {
    if value == "legacy" {
        return true;
    }
    let bytes = value.as_bytes();
    if bytes.len() != 36 {
        return false;
    }
    for (idx, &b) in bytes.iter().enumerate() {
        if matches!(idx, 8 | 13 | 18 | 23) {
            if b != b'-' {
                return false;
            }
        } else if !b.is_ascii_hexdigit() {
            return false;
        }
    }
    true
}

fn is_control_char(ch: char) -> bool {
    matches!(ch, '\u{0000}'..='\u{001f}' | '\u{007f}'..='\u{009f}')
}

fn sanitize_control_chars(value: &str) -> String {
    value
        .chars()
        .map(|ch| if is_control_char(ch) { ' ' } else { ch })
        .collect()
}

fn encode_selector(name: &str, kind: CompletionKind) -> String {
    let escape_dot = kind == CompletionKind::Agent;
    let mut encoded = String::with_capacity(name.len());
    for ch in name.chars() {
        let should_escape =
            matches!(ch, '%' | ':' | '/') || (escape_dot && ch == '.') || is_control_char(ch);
        if should_escape {
            let mut buf = [0u8; 4];
            let bytes = ch.encode_utf8(&mut buf).as_bytes();
            for &byte in bytes {
                let _ = write!(&mut encoded, "%{byte:02X}");
            }
        } else {
            encoded.push(ch);
        }
    }
    if let Some(rest) = encoded.strip_prefix('-') {
        format!("%2D{rest}")
    } else {
        encoded
    }
}

fn is_valid_candidate(candidate: &Candidate) -> bool {
    !candidate.value.trim().is_empty() && !candidate.value.chars().any(is_control_char)
}

fn matches_prefix(value: &str, prefix: &str) -> bool {
    value.to_lowercase().starts_with(&prefix.to_lowercase())
}
