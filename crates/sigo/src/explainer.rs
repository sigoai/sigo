use std::fs::{self, OpenOptions};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use serde::Serialize;
use sha2::{Digest, Sha256};
use sigo_daemon::client::LocalDaemonClient;
use sigo_daemon::files::remote_machine::build_hardened_readonly_git_args;
use sigo_service_client::explainers::{
    ExplainerConversation, ExplainerOrigin, ExplainerPublication, ExplainerRepository,
    ExplainerTerminal, MAX_EXPLAINER_HTML_BYTES, PublishExplainer,
};
use sigo_service_client::{ServiceClient, ServiceError};
use url::Url;
use uuid::Uuid;

use crate::account::{build_runtime, resolve_account};
use crate::child_env::sanitize_tokio_command;
use crate::codes::{ErrorCode, ExitCode};
use crate::local_state::cli_state_dir;
use crate::output::{CliError, OutputWriter};
use crate::workspace::resolve_service_web_origin;

const HELP: &str = "sigo explainer publish --help";
const SOURCE_NOTE_HELP: &str = "Add --source-note describing what you relied on, what you ruled out, and what you were unsure about.";
const ATTRIBUTION_TIMEOUT: Duration = Duration::from_secs(3);

#[derive(Serialize)]
struct PublishRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    #[serde(flatten)]
    receipt: ExplainerPublication,
    url: &'a str,
}

pub fn run_publish(
    path: &Path,
    source_note: Option<&str>,
    title: Option<&str>,
    id: Option<&str>,
    output: &mut OutputWriter<'_>,
) -> ExitCode {
    let result = (|| {
        let source_note = source_note
            .map(str::trim)
            .filter(|note| !note.is_empty())
            .ok_or_else(|| usage(SOURCE_NOTE_HELP))?;
        if source_note.encode_utf16().count() > 4000 {
            return Err(usage("The source note must be at most 4000 characters."));
        }
        let id = id
            .map(|id| Uuid::parse_str(id).map(|uuid| uuid.to_string()))
            .transpose()
            .map_err(|_| usage("Use an Explainer UUID with --id."))?;
        let title = publication_title(path, title)?;
        let (canonical, html) = read_html(path)?;
        let runtime = build_runtime()?;
        runtime.block_on(publish(
            &canonical,
            &html,
            &title,
            source_note,
            id.as_deref(),
            output,
        ))
    })();
    match result {
        Ok(()) => ExitCode::Success,
        Err(err) => output.failure(&err),
    }
}

fn usage(message: &str) -> CliError {
    CliError::new(ErrorCode::Usage, message, HELP)
}

fn publication_title(path: &Path, title: Option<&str>) -> Result<String, CliError> {
    let title = title.map(str::trim).map(str::to_owned).unwrap_or_else(|| {
        let stem = path
            .file_stem()
            .and_then(|name| name.to_str())
            .unwrap_or("Explainer");
        let mut chars = stem.trim().chars();
        let mut units = 0;
        let shortened: String = chars
            .by_ref()
            .take_while(|character| {
                units += character.len_utf16();
                units <= 240
            })
            .collect();
        if shortened.is_empty() {
            "Explainer".into()
        } else {
            shortened
        }
    });
    if title.trim().is_empty() || title.encode_utf16().count() > 240 {
        return Err(usage("The title must have between 1 and 240 characters."));
    }
    Ok(title)
}

fn read_html(path: &Path) -> Result<(PathBuf, String), CliError> {
    let unreadable = |_| usage("Choose a readable, regular HTML file.");
    let canonical = fs::canonicalize(path).map_err(unreadable)?;
    if !fs::metadata(&canonical).map_err(unreadable)?.is_file() {
        return Err(usage("Choose a readable, regular HTML file."));
    }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        options.custom_flags(libc::O_NONBLOCK | libc::O_NOFOLLOW);
    }
    let file = options.open(&canonical).map_err(unreadable)?;
    let metadata = file.metadata().map_err(unreadable)?;
    if !metadata.is_file() {
        return Err(usage("Choose a readable, regular HTML file."));
    }
    let oversized = || usage("The HTML file must be at most 16 MiB.");
    if metadata.len() > MAX_EXPLAINER_HTML_BYTES as u64 {
        return Err(oversized());
    }
    let mut bytes = Vec::new();
    file.take((MAX_EXPLAINER_HTML_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(unreadable)?;
    if bytes.len() > MAX_EXPLAINER_HTML_BYTES {
        return Err(oversized());
    }
    if bytes.is_empty() {
        return Err(usage("The HTML file is empty."));
    }
    let html = String::from_utf8(bytes).map_err(|_| usage("The HTML file must be UTF-8."))?;
    Ok((canonical, html))
}

async fn publish(
    path: &Path,
    html: &str,
    title: &str,
    source_note: &str,
    id: Option<&str>,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let state_dir = cli_state_dir();
    let account = resolve_account(&state_dir, false).await?;
    let mut url = resolve_service_web_origin(&account.service)
        .await
        .and_then(|origin| Url::parse(&origin).ok())
        .ok_or_else(|| {
            CliError::new(
                ErrorCode::Failed,
                "No Account Web origin is configured for this Service.",
                "Check the Service configuration.",
            )
        })?;
    url.set_path("/");
    let client =
        ServiceClient::with_timeout(account.service, Duration::from_secs(60)).map_err(|_| {
            CliError::new(
                ErrorCode::Failed,
                "Could not connect to Sigo.",
                "sigo status",
            )
        })?;
    let (mut origin, repository) = tokio::join!(
        native_origin(&state_dir, client.origin().as_str(), &account.account.id),
        repository(path)
    );
    origin.repository = repository;
    let file_key = origin
        .conversation
        .as_ref()
        .map(|_| format!("{:x}", Sha256::digest(path.as_os_str().as_encoded_bytes())));
    let has_origin = origin.environment_id.is_some() || origin.repository.is_some();
    let publish_id = Uuid::new_v4().to_string();
    let receipt = client
        .publish_explainer(
            &account.credential.bearer,
            &PublishExplainer {
                publish_id: &publish_id,
                id,
                title,
                html,
                source_note,
                origin: has_origin.then_some(&origin),
                file_key: file_key.as_deref(),
            },
        )
        .await
        .map_err(|err| publish_error(err, publish_id))?;
    url.query_pairs_mut()
        .append_pair("explainers", &receipt.id)
        .append_pair("service", client.origin().as_str());
    if receipt.warning.is_some() {
        output.progress("Published. The page scrolls horizontally at phone width.");
    }
    output.result(
        &PublishRecord {
            record_type: "explainer_publish",
            receipt,
            url: url.as_str(),
        },
        url.as_str(),
    );
    Ok(())
}

async fn native_origin(
    state_dir: &Path,
    service_origin: &str,
    account_id: &str,
) -> ExplainerOrigin {
    let Ok(client) = LocalDaemonClient::connect(state_dir, ATTRIBUTION_TIMEOUT).await else {
        return ExplainerOrigin::default();
    };
    let context = client.caller_context(ATTRIBUTION_TIMEOUT).await;
    client.close();
    let Ok(context) = context else {
        return ExplainerOrigin::default();
    };
    if context.service_origin.as_deref() != Some(service_origin)
        || context.account_id.as_deref() != Some(account_id)
        || context.environment_id.is_empty()
    {
        return ExplainerOrigin::default();
    }
    let terminal = context
        .terminal
        .filter(|terminal| terminal.environment_id == context.environment_id)
        .map(|terminal| ExplainerTerminal {
            core_id: terminal.core_id,
            address: terminal.address,
        });
    let conversation = terminal
        .as_ref()
        .and(context.conversation)
        .map(|conversation| ExplainerConversation {
            agent: conversation.agent,
            id: conversation.id,
        });
    ExplainerOrigin {
        environment_id: Some(context.environment_id),
        terminal,
        conversation,
        repository: None,
    }
}

async fn repository(file: &Path) -> Option<ExplainerRepository> {
    if let Ok(cwd) = std::env::current_dir()
        && let Some(repository) = git_repository(&cwd).await
    {
        return Some(repository);
    }
    git_repository(file.parent()?).await
}

async fn git_repository(cwd: &Path) -> Option<ExplainerRepository> {
    let args =
        build_hardened_readonly_git_args(&["rev-parse", "--show-toplevel", "--verify", "HEAD"])
            .ok()?;
    let mut command = tokio::process::Command::new("git");
    command
        .args(args)
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    sanitize_tokio_command(&mut command);
    for (key, _) in std::env::vars_os() {
        if key.to_string_lossy().starts_with("GIT_") {
            command.env_remove(key);
        }
    }
    command
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_TERMINAL_PROMPT", "0");
    let output = tokio::time::timeout(Duration::from_secs(2), command.output())
        .await
        .ok()?
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let stdout = String::from_utf8(output.stdout).ok()?;
    let (root, commit) = stdout.trim_end_matches('\n').rsplit_once('\n')?;
    if !root.starts_with('/')
        || root.encode_utf16().count() > 4096
        || !matches!(commit.len(), 40 | 64)
        || !commit.bytes().all(|byte| byte.is_ascii_hexdigit())
    {
        return None;
    }
    Some(ExplainerRepository {
        root: root.into(),
        commit: commit.to_ascii_lowercase(),
    })
}

fn publish_error(err: ServiceError, publish_id: String) -> CliError {
    match err {
        ServiceError::Unauthorized => CliError::new(
            ErrorCode::SignInRequired,
            "Sign in to publish Explainers.",
            "sigo login",
        ),
        ServiceError::RateLimited => CliError::new(
            ErrorCode::Failed,
            "The Service is rate limiting publications.",
            "Try again in a minute.",
        ),
        ServiceError::Status { code, status, .. } => match (code.as_deref(), status) {
            (Some("SOURCE_NOTE_REQUIRED"), _) => usage(SOURCE_NOTE_HELP),
            (Some("SOURCE_NOTE_TOO_LONG"), _) => {
                usage("The source note must be at most 4000 characters.")
            }
            (Some("HTML_TOO_LARGE"), _) | (_, 413) => {
                usage("The HTML upload exceeds the size limit.")
            }
            (Some("EXTERNAL_RESOURCE"), _) => usage(
                "Embed external scripts, styles, fonts, and images in the HTML file before publishing.",
            ),
            (Some("NOT_FOUND"), _) => {
                usage("The Explainer is unavailable. Check the ID and your account.")
            }
            _ => CliError::new(
                ErrorCode::Failed,
                "Sigo could not publish the Explainer.",
                "Check your Service status.",
            ),
        },
        _ => CliError {
            code: ErrorCode::Failed,
            message:
                "Could not confirm the publication. Check your Explainer list before retrying."
                    .into(),
            next: "Open Explainers in Sigo.".into(),
            request_id: Some(publish_id),
        },
    }
}
