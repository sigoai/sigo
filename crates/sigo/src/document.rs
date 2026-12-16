//! CLI Document commands: `sigo document list|view|create|edit` (ADR-0063, ADR-0069, SIGO-852).

use std::collections::BTreeMap;
use std::io::{IsTerminal, Read, Write};
use std::path::Path;
use std::time::Duration;

use serde::Serialize;
use serde_json::{Map, Value};
use sigo_daemon::workspace_replica::sort_key::{
    create_document_id, document_link_reference, find_linked_document, generate_trailing_sort_key,
};
use sigo_daemon::workspace_replica::types::{
    CREATE_DOCUMENT_MUTATION, CacheInfo, ReplicaMutation, WorkspaceDocument,
    WorkspaceDocumentListItem, validate_replica_mutation,
};
use sigo_service_client::documents::{
    ConflictChoice, DocumentBlockConflict, DocumentConflictDecision, DocumentEditErrorCode,
    SaveDocumentEditInput, SaveDocumentEditResult,
};
use sigo_service_client::workspaces::{Workspace, WorkspaceRole};
use sigo_service_client::{ServiceClient, ServiceError};
use uuid::Uuid;

use crate::account::resolve_account;
use crate::child_env::{EditorError, MAX_DOCUMENT_MARKDOWN_BYTES, launch_editor};
use crate::codes::{ErrorCode, ExitCode};
use crate::local_state::cli_state_dir;
use crate::output::{CliError, OutputWriter};
#[cfg(unix)]
use crate::workspace::RawModeGuard;
use crate::workspace::{
    DocumentListData, MutationData, PickerOption, WorkspaceOperation, WorkspaceReply,
    build_runtime, cache_text, can_choose_reference, choose_reference, open_workspace_web,
    preferred_workspace_selector, read_catalog, sanitize_display, select_workspace,
    workspace_request, workspace_role_text,
};

const DOCUMENT_EDIT_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Debug, Default)]
pub struct DocumentCreateOptions {
    pub workspace: Option<String>,
    pub no_wait: bool,
    pub parent: Option<String>,
}

#[derive(Debug, Default)]
pub struct DocumentEditOptions {
    pub workspace: Option<String>,
    pub stdin: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DocumentListRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    workspace: &'a Workspace,
    documents: &'a [WorkspaceDocumentListItem],
    cache: &'a Option<CacheInfo>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DocumentViewRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    workspace: &'a Workspace,
    document: &'a WorkspaceDocument,
    cache: &'a Option<CacheInfo>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DocumentCreateRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    id: &'a str,
    mutation_id: &'a str,
    queued: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    document: Option<&'a WorkspaceDocumentListItem>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DocumentEditRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    id: &'a str,
    markdown: &'a str,
}

async fn selected_workspace(
    state_dir: &Path,
    workspace_flag: Option<&str>,
    is_json: bool,
) -> Result<Workspace, CliError> {
    let catalog = read_catalog(state_dir).await?;
    let env_ws = std::env::var("SIGO_WORKSPACE").ok();
    let selector = preferred_workspace_selector(&catalog, workspace_flag, env_ws.as_deref());
    select_workspace(&catalog.workspaces, selector, is_json)
}

async fn list_documents(
    state_dir: &Path,
    workspace_id: &str,
) -> Result<DocumentListData, CliError> {
    match workspace_request(
        state_dir,
        WorkspaceOperation::DocumentList {
            workspace_id: workspace_id.to_owned(),
        },
    )
    .await?
    {
        WorkspaceReply::DocumentList(data) => Ok(data),
        _ => Err(CliError::new(
            ErrorCode::Failed,
            "Could not list Documents.",
            "sigo workspace list",
        )),
    }
}

fn choose_document<'a>(
    documents: &'a [WorkspaceDocumentListItem],
    selector: &str,
) -> Result<&'a WorkspaceDocumentListItem, CliError> {
    if let Some(exact) = documents
        .iter()
        .find(|entry| entry.id == selector)
        .or_else(|| find_linked_document(documents, selector))
    {
        return Ok(exact);
    }
    let title = selector.trim().to_lowercase();
    let matches: Vec<&WorkspaceDocumentListItem> = documents
        .iter()
        .filter(|entry| entry.title.to_lowercase() == title)
        .collect();
    match matches.len() {
        1 => Ok(matches[0]),
        n if n > 1 => Err(CliError::new(
            ErrorCode::Usage,
            "More than one Document has that title. Use its ID.",
            "sigo document list",
        )),
        _ => Err(CliError::new(
            ErrorCode::Usage,
            "No Document matches that reference.",
            "sigo document list",
        )),
    }
}

fn sanitize_terminal_markdown(markdown: &str) -> String {
    markdown
        .split('\n')
        .map(|line| {
            line.split('\t')
                .map(sanitize_display)
                .collect::<Vec<_>>()
                .join("\t")
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn truncate_chars(text: &str, max_chars: usize) -> String {
    text.chars().take(max_chars).collect()
}

fn too_much_markdown() -> CliError {
    CliError::new(
        ErrorCode::Usage,
        "Document Markdown exceeds 512 KB.",
        "sigo document edit --help",
    )
}

fn document_conflict_error() -> CliError {
    CliError::new(
        ErrorCode::DocumentConflict,
        "The same Document block changed while you were editing.",
        "Open the Document in a terminal to choose Keep mine or Keep theirs.",
    )
}

fn read_stdin_markdown() -> Result<String, CliError> {
    let mut contents = Vec::new();
    let stdin = std::io::stdin();
    let mut handle = stdin.lock().take((MAX_DOCUMENT_MARKDOWN_BYTES as u64) + 1);
    handle.read_to_end(&mut contents).map_err(|_| {
        CliError::new(
            ErrorCode::Failed,
            "Could not read Document Markdown from standard input.",
            "sigo document edit --help",
        )
    })?;
    if contents.len() > MAX_DOCUMENT_MARKDOWN_BYTES {
        return Err(too_much_markdown());
    }
    String::from_utf8(contents).map_err(|_| {
        CliError::new(
            ErrorCode::Usage,
            "Document is not valid UTF-8.",
            "sigo document edit --help",
        )
    })
}

fn prompt_conflict_choice(conflict: &DocumentBlockConflict) -> Result<ConflictChoice, CliError> {
    let mine_hint = truncate_chars(&sanitize_display(&conflict.mine), 120);
    let theirs_hint = truncate_chars(&sanitize_display(&conflict.theirs), 120);

    #[cfg(unix)]
    let _raw_guard = {
        use std::os::fd::AsRawFd;
        RawModeGuard::enter(std::io::stdin().as_raw_fd()).map_err(|_| document_conflict_error())?
    };

    let mut stderr = std::io::stderr();
    let mut stdin = std::io::stdin();
    let mut selected_idx: usize = 0;

    let render = |stderr: &mut std::io::Stderr, selected_idx: usize| {
        let _ = write!(
            stderr,
            "\r\nThis Document block changed while you were editing.\r\n"
        );
        let options = [
            ("Keep mine", mine_hint.as_str()),
            ("Keep theirs", theirs_hint.as_str()),
        ];
        for (idx, (label, hint)) in options.iter().enumerate() {
            let marker = if idx == selected_idx { ">" } else { " " };
            if hint.is_empty() {
                let _ = write!(stderr, "{marker} {label}\r\n");
            } else {
                let _ = write!(stderr, "{marker} {label} ({hint})\r\n");
            }
        }
        let _ = stderr.flush();
    };

    render(&mut stderr, selected_idx);

    let mut buf = [0u8; 1];
    loop {
        match stdin.read(&mut buf) {
            Ok(0) => return Err(document_conflict_error()),
            Ok(_) => match buf[0] {
                b'\r' | b'\n' => {
                    let _ = write!(stderr, "\r\n");
                    let _ = stderr.flush();
                    return Ok(if selected_idx == 0 {
                        ConflictChoice::Mine
                    } else {
                        ConflictChoice::Theirs
                    });
                }
                0x03 => return Err(document_conflict_error()),
                b'k' => {
                    selected_idx = 0;
                    render(&mut stderr, selected_idx);
                }
                b'j' => {
                    selected_idx = 1;
                    render(&mut stderr, selected_idx);
                }
                0x1b => {
                    let mut seq = [0u8; 2];
                    if stdin.read(&mut seq[0..1]).ok() == Some(1) && seq[0] == b'[' {
                        if stdin.read(&mut seq[1..2]).ok() == Some(1) {
                            if seq[1] == b'A' {
                                selected_idx = selected_idx.saturating_sub(1);
                            } else if seq[1] == b'B' {
                                selected_idx = (selected_idx + 1).min(1);
                            }
                            render(&mut stderr, selected_idx);
                        }
                    } else {
                        return Err(document_conflict_error());
                    }
                }
                _ => {}
            },
            Err(_) => return Err(document_conflict_error()),
        }
    }
}

// ---- Public CLI command entrypoints ----

pub fn run_list(workspace: Option<String>, output: &mut OutputWriter<'_>) -> ExitCode {
    let rt = match build_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };
    match rt.block_on(list_async(workspace.as_deref(), output)) {
        Ok(()) => ExitCode::Success,
        Err(err) => output.failure(&err),
    }
}

async fn list_async(
    workspace_flag: Option<&str>,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let state_dir = cli_state_dir();
    let workspace = selected_workspace(&state_dir, workspace_flag, output.is_json()).await?;
    let mut reply = list_documents(&state_dir, &workspace.id).await?;
    reply.documents.sort_by(|a, b| {
        a.title
            .to_lowercase()
            .cmp(&b.title.to_lowercase())
            .then_with(|| a.title.cmp(&b.title))
            .then_with(|| a.id.cmp(&b.id))
    });

    let mut lines = Vec::new();
    lines.push(format!(
        "{}  {}",
        reply.workspace.key,
        workspace_role_text(&reply.workspace)
    ));
    if reply.documents.is_empty() {
        lines.push("No Documents.".to_owned());
    } else {
        for entry in &reply.documents {
            lines.push(format!("{}  {}", entry.id, sanitize_display(&entry.title)));
        }
    }
    lines.push(String::new());
    lines.push(cache_text(reply.cache));

    output.result(
        &DocumentListRecord {
            record_type: "document_list",
            workspace: &reply.workspace,
            documents: &reply.documents,
            cache: &reply.cache,
        },
        &lines.join("\n"),
    );
    Ok(())
}

pub fn run_view(
    document: Option<String>,
    workspace: Option<String>,
    web: bool,
    output: &mut OutputWriter<'_>,
) -> ExitCode {
    let rt = match build_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };
    match rt.block_on(view_async(
        document.as_deref(),
        workspace.as_deref(),
        web,
        output,
    )) {
        Ok(()) => ExitCode::Success,
        Err(err) => output.failure(&err),
    }
}

async fn view_async(
    selector: Option<&str>,
    workspace_flag: Option<&str>,
    web: bool,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let next = "sigo document list";
    if selector.is_none() && !can_choose_reference(output.is_json()) {
        return Err(CliError::new(
            ErrorCode::Usage,
            "Enter a Document ID or unique title.",
            next,
        ));
    }
    let state_dir = cli_state_dir();
    let workspace = selected_workspace(&state_dir, workspace_flag, output.is_json()).await?;
    let list = list_documents(&state_dir, &workspace.id).await?;
    let chosen = match selector {
        None => {
            let options: Vec<PickerOption> = list
                .documents
                .iter()
                .map(|entry| PickerOption {
                    value: entry.id.clone(),
                    label: sanitize_display(&entry.title),
                    hint: Some(entry.id.clone()),
                })
                .collect();
            let picked = choose_reference("Document", &options, next)?;
            choose_document(&list.documents, &picked)?.clone()
        }
        Some(raw) => choose_document(&list.documents, raw)?.clone(),
    };

    if web {
        let link_ref = document_link_reference(&chosen.title, &chosen.short_id);
        return open_workspace_web(
            &state_dir,
            &workspace.id,
            Some(("document", link_ref.as_str())),
            output,
        )
        .await;
    }

    let result = match workspace_request(
        &state_dir,
        WorkspaceOperation::DocumentView {
            workspace_id: workspace.id,
            document_id: chosen.id,
        },
    )
    .await?
    {
        WorkspaceReply::DocumentView(data) => *data,
        _ => {
            return Err(CliError::new(
                ErrorCode::Failed,
                "Could not read the Document.",
                next,
            ));
        }
    };

    let markdown = if std::io::stdout().is_terminal() {
        sanitize_terminal_markdown(&result.document.markdown)
    } else {
        result.document.markdown.clone()
    };

    output.result(
        &DocumentViewRecord {
            record_type: "document_view",
            workspace: &result.workspace,
            document: &result.document,
            cache: &result.cache,
        },
        &markdown,
    );
    Ok(())
}

pub fn run_create(
    title: String,
    opts: DocumentCreateOptions,
    output: &mut OutputWriter<'_>,
) -> ExitCode {
    let rt = match build_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };
    match rt.block_on(create_async(title, opts, output)) {
        Ok(()) => ExitCode::Success,
        Err(err) => output.failure(&err),
    }
}

async fn create_async(
    title: String,
    opts: DocumentCreateOptions,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let state_dir = cli_state_dir();
    let workspace =
        selected_workspace(&state_dir, opts.workspace.as_deref(), output.is_json()).await?;
    if workspace.role == WorkspaceRole::Guest {
        return Err(CliError::new(
            ErrorCode::Usage,
            "Guests can only view this Workspace.",
            "sigo document list",
        ));
    }

    let existing = list_documents(&state_dir, &workspace.id).await.ok();
    let parent_id = match opts.parent.as_deref() {
        None => None,
        Some(parent_selector) => {
            let list = match existing.as_ref() {
                Some(cached) => cached.documents.as_slice(),
                None => {
                    let fetched = list_documents(&state_dir, &workspace.id).await?;
                    return create_with_parent_id(
                        &state_dir,
                        workspace,
                        &title,
                        &opts,
                        Some(
                            choose_document(&fetched.documents, parent_selector)?
                                .id
                                .clone(),
                        ),
                        &fetched.documents,
                        output,
                    )
                    .await;
                }
            };
            Some(choose_document(list, parent_selector)?.id.clone())
        }
    };

    let existing_docs = existing
        .as_ref()
        .map(|list| list.documents.as_slice())
        .unwrap_or(&[]);
    create_with_parent_id(
        &state_dir,
        workspace,
        &title,
        &opts,
        parent_id,
        existing_docs,
        output,
    )
    .await
}

async fn create_with_parent_id(
    state_dir: &Path,
    workspace: Workspace,
    title: &str,
    opts: &DocumentCreateOptions,
    parent_id: Option<String>,
    existing_docs: &[WorkspaceDocumentListItem],
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let trimmed_title = title.trim();
    if trimmed_title.is_empty() || trimmed_title.chars().count() > 256 {
        return Err(CliError::new(
            ErrorCode::Usage,
            "A Document title must contain 1 to 256 characters.",
            "sigo document create --help",
        ));
    }

    let mut max_sort_key: Option<&str> = None;
    for sibling in existing_docs {
        if sibling.deleted_at.is_none()
            && sibling.parent_id == parent_id
            && max_sort_key.is_none_or(|cur| sibling.sort_key.as_str() > cur)
        {
            max_sort_key = Some(sibling.sort_key.as_str());
        }
    }

    let id = create_document_id();
    let sort_key = generate_trailing_sort_key(max_sort_key);
    let mutation_id = Uuid::new_v4().to_string();
    let mut payload = Map::new();
    payload.insert("id".to_owned(), Value::String(id.clone()));
    payload.insert("title".to_owned(), Value::String(trimmed_title.to_owned()));
    payload.insert("sortKey".to_owned(), Value::String(sort_key));
    if let Some(pid) = parent_id {
        payload.insert("parentId".to_owned(), Value::String(pid));
    }

    let mutation = ReplicaMutation {
        mutation_id: mutation_id.clone(),
        mutation_type: CREATE_DOCUMENT_MUTATION.to_owned(),
        payload: Value::Object(payload),
    };
    if validate_replica_mutation(&mutation).is_err() {
        return Err(CliError::new(
            ErrorCode::Usage,
            "A Document title must contain 1 to 256 characters.",
            "sigo document create --help",
        ));
    }

    let reply = workspace_request(
        state_dir,
        WorkspaceOperation::Mutate {
            workspace_id: workspace.id,
            mutation,
            wait: !opts.no_wait,
        },
    )
    .await?;

    let WorkspaceReply::Mutation(outcome) = reply else {
        return Err(CliError {
            code: ErrorCode::Failed,
            message: "Could not confirm the Workspace write.".to_owned(),
            next: "sigo document list".to_owned(),
            request_id: Some(mutation_id),
        });
    };

    match outcome {
        MutationData::Queued {
            mutation_id: confirmed_id,
        } => {
            if confirmed_id != mutation_id {
                return Err(CliError {
                    code: ErrorCode::Failed,
                    message: "Could not confirm the Workspace write.".to_owned(),
                    next: "sigo document list".to_owned(),
                    request_id: Some(mutation_id),
                });
            }
            output.result(
                &DocumentCreateRecord {
                    record_type: "document_create",
                    id: &id,
                    mutation_id: &confirmed_id,
                    queued: true,
                    document: None,
                },
                &format!("Document creation queued: {id}"),
            );
            Ok(())
        }
        MutationData::Confirmed {
            mutation_id: confirmed_id,
            result,
        } => {
            if confirmed_id != mutation_id {
                return Err(CliError {
                    code: ErrorCode::Failed,
                    message: "Could not confirm the Workspace write.".to_owned(),
                    next: "sigo document list".to_owned(),
                    request_id: Some(mutation_id),
                });
            }
            let document: WorkspaceDocumentListItem = result
                .get("document")
                .cloned()
                .and_then(|v| serde_json::from_value::<WorkspaceDocumentListItem>(v).ok())
                .map(WorkspaceDocumentListItem::with_defaults)
                .ok_or_else(|| {
                    CliError::new(
                        ErrorCode::Failed,
                        "Could not confirm the Workspace write.",
                        "sigo document list",
                    )
                })?;
            output.result(
                &DocumentCreateRecord {
                    record_type: "document_create",
                    id: &id,
                    mutation_id: &confirmed_id,
                    queued: false,
                    document: Some(&document),
                },
                &format!("Document created: {id}"),
            );
            Ok(())
        }
    }
}

pub fn run_edit(
    document: String,
    opts: DocumentEditOptions,
    output: &mut OutputWriter<'_>,
) -> ExitCode {
    let rt = match build_runtime() {
        Ok(rt) => rt,
        Err(err) => return output.failure(&err),
    };
    match rt.block_on(edit_async(&document, opts, output)) {
        Ok(()) => ExitCode::Success,
        Err(err) => output.failure(&err),
    }
}

async fn edit_async(
    selector: &str,
    opts: DocumentEditOptions,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let state_dir = cli_state_dir();
    let workspace =
        selected_workspace(&state_dir, opts.workspace.as_deref(), output.is_json()).await?;
    if workspace.role == WorkspaceRole::Guest {
        return Err(CliError::new(
            ErrorCode::Usage,
            "Guests can only view this Workspace.",
            "sigo document list",
        ));
    }

    let list = list_documents(&state_dir, &workspace.id).await?;
    let id = choose_document(&list.documents, selector)?.id.clone();

    let account = resolve_account(&state_dir, true).await?;
    let client =
        ServiceClient::with_timeout(account.service, DOCUMENT_EDIT_TIMEOUT).map_err(|_| {
            CliError::new(
                ErrorCode::Failed,
                "Could not open the Document editor.",
                format!("sigo document view {id}"),
            )
        })?;

    let snapshot = client
        .get_document_edit(
            account.credential.bearer.expose_secret(),
            &workspace.id,
            &id,
        )
        .await
        .map_err(|err| map_document_edit_service_error(err, &id, false))?;
    if snapshot.base.is_empty() {
        return Err(CliError::new(
            ErrorCode::Failed,
            "The Service did not return a Document editor base.",
            format!("sigo document view {id}"),
        ));
    }

    let markdown = if opts.stdin || !std::io::stdin().is_terminal() {
        read_stdin_markdown()?
    } else {
        launch_editor(&snapshot.markdown).map_err(|err| match err {
            EditorError::TooLarge => too_much_markdown(),
            EditorError::InvalidUtf8 => CliError::new(
                ErrorCode::Usage,
                "Document is not valid UTF-8.",
                "sigo document edit --help",
            ),
            EditorError::Io(_) | EditorError::NonZeroExit(_) => CliError::new(
                ErrorCode::Failed,
                "The editor did not finish successfully.",
                "Check $EDITOR and retry.",
            ),
        })?
    };

    let mut decisions: BTreeMap<u64, DocumentConflictDecision> = BTreeMap::new();
    loop {
        let input = SaveDocumentEditInput {
            base: snapshot.base.clone(),
            markdown: markdown.clone(),
            decisions: decisions.values().cloned().collect(),
        };
        let save_result = client
            .save_document_edit(
                account.credential.bearer.expose_secret(),
                &workspace.id,
                &id,
                &input,
            )
            .await
            .map_err(|err| map_document_edit_service_error(err, &id, true))?;

        match save_result {
            SaveDocumentEditResult::Saved {
                markdown: saved_markdown,
            } => {
                output.result(
                    &DocumentEditRecord {
                        record_type: "document_edit",
                        id: &id,
                        markdown: &saved_markdown,
                    },
                    &format!("Document saved: {id}"),
                );
                return Ok(());
            }
            SaveDocumentEditResult::Error { code, message } => {
                let next = match code {
                    DocumentEditErrorCode::NotFound => "sigo document list".to_owned(),
                    _ => format!("sigo document view {id}"),
                };
                let display_msg = if message.trim().is_empty() {
                    match code {
                        DocumentEditErrorCode::NotFound => {
                            "The Document is no longer available.".to_owned()
                        }
                        DocumentEditErrorCode::ReadOnly => {
                            "You do not have permission to edit this Document.".to_owned()
                        }
                        DocumentEditErrorCode::SizeLimitExceeded => {
                            "Document Markdown exceeds 512 KB.".to_owned()
                        }
                        DocumentEditErrorCode::InvalidEdit => {
                            "The Service could not save the Document.".to_owned()
                        }
                    }
                } else {
                    sanitize_display(&message)
                };
                return Err(CliError::new(ErrorCode::Usage, display_msg, next));
            }
            SaveDocumentEditResult::Conflict { conflicts } => {
                if !can_choose_reference(output.is_json()) || conflicts.is_empty() {
                    return Err(document_conflict_error());
                }
                for conflict in conflicts {
                    let choice = prompt_conflict_choice(&conflict)?;
                    decisions.insert(
                        conflict.id,
                        DocumentConflictDecision {
                            id: conflict.id,
                            fingerprint: conflict.fingerprint,
                            choice,
                        },
                    );
                }
            }
        }
    }
}

fn map_document_edit_service_error(err: ServiceError, id: &str, saving: bool) -> CliError {
    match err {
        ServiceError::Unauthorized => CliError::new(
            ErrorCode::SignInRequired,
            "Sign in to your Sigo account.",
            "sigo login",
        ),
        ServiceError::Forbidden { .. } => CliError::new(
            ErrorCode::Usage,
            "You do not have permission to edit this Document.",
            format!("sigo document view {id}"),
        ),
        ServiceError::NotFound => CliError::new(
            ErrorCode::Usage,
            "The Document is no longer available.",
            "sigo document list",
        ),
        ServiceError::InvalidResponse(_) => CliError::new(
            ErrorCode::Failed,
            if saving {
                "The Service could not save the Document."
            } else {
                "The Service did not return a Document editor base."
            },
            format!("sigo document view {id}"),
        ),
        _ => CliError::new(
            ErrorCode::Failed,
            if saving {
                "Could not confirm the Document save."
            } else {
                "Could not open the Document editor."
            },
            format!("sigo document view {id}"),
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_doc(id: &str, title: &str) -> WorkspaceDocumentListItem {
        sigo_daemon::workspace_replica::types::create_workspace_document_list_item(
            id.to_owned(),
            title.to_owned(),
            None,
            None,
            None,
            None,
            1_700_000_000_000,
            None,
        )
    }

    #[test]
    fn choose_document_matches_exact_id_link_ref_and_unique_case_insensitive_title() {
        let docs = vec![
            sample_doc("11111111-1111-4111-8111-111111111111", "Field guide"),
            sample_doc("22222222-2222-4222-8222-222222222222", "Duplicate"),
            sample_doc("33333333-3333-4333-8333-333333333333", "duplicate"),
            sample_doc("44444444-4444-4444-8444-444444444444", "中文操作手册"),
        ];

        assert_eq!(
            choose_document(&docs, "11111111-1111-4111-8111-111111111111")
                .unwrap()
                .title,
            "Field guide"
        );
        assert_eq!(
            choose_document(&docs, "field-guide-111111111111")
                .unwrap()
                .id,
            "11111111-1111-4111-8111-111111111111"
        );
        assert_eq!(
            choose_document(&docs, "111111111111").unwrap().id,
            "11111111-1111-4111-8111-111111111111"
        );
        assert_eq!(
            choose_document(&docs, "  FIELD GUIDE ").unwrap().id,
            "11111111-1111-4111-8111-111111111111"
        );
        assert_eq!(
            choose_document(&docs, "中文操作手册").unwrap().id,
            "44444444-4444-4444-8444-444444444444"
        );

        let ambiguous = choose_document(&docs, "duplicate").unwrap_err();
        assert_eq!(ambiguous.code, ErrorCode::Usage);
        assert!(ambiguous.message.contains("More than one Document"));

        let missing = choose_document(&docs, "missing").unwrap_err();
        assert_eq!(missing.code, ErrorCode::Usage);
        assert!(missing.message.contains("No Document matches"));
    }

    #[test]
    fn sanitize_terminal_markdown_strips_control_chars_while_preserving_newlines_and_tabs() {
        let raw = "Header\x1b[31mRed\n\tIndented\x07Bell\n中文段落";
        assert_eq!(
            sanitize_terminal_markdown(raw),
            "Header [31mRed\n\tIndented Bell\n中文段落"
        );
    }
}
