use sigo_types::id::{ExplainerId, ExplainerPublishId};
use std::fs::{self, OpenOptions};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use serde::Serialize;
use sigo_daemon_client::LocalDaemonClient;
use sigo_explainer_capture::explainer_sources::read_source_origin;
use sigo_git::{NO_FETCH_ENV, build_hardened_readonly_git_args};
use sigo_platform::digest::sha256_hex;
use sigo_protocol::explainers::v1::explainer_publication_service;
use sigo_protocol::explainers::v1::{
    SubmitPublicationRequest, SubmitPublicationResponse, submit_publication_response::Outcome,
};
use sigo_rpc::RpcCallOptions;
use sigo_rpc::RpcError;
use sigo_service_client::ServiceOrigin;
use sigo_service_client::explainers::{
    ExplainerPublication, ExplainerPublishWarning, ExplainerRepository, MAX_EXPLAINER_HTML_BYTES,
};
use url::Url;
use uuid::Uuid;

use crate::account::read_service_origin;
use crate::child_env::sanitize_tokio_command;
use crate::codes::{ErrorCode, ExitCode};
use crate::failure::{FailureContext, rpc_failure};
use crate::local_state::cli_state_dir;
use crate::output::{CliError, OutputWriter};
use crate::workspace::resolve_service_web_origin;

pub(crate) const HELP: &str = "sigo explainer publish --help";
const SOURCE_NOTE_HELP: &str = "Add --source-note describing what you relied on, what you ruled out, and what you were unsure about.";
const CONNECT_TIMEOUT: Duration = Duration::from_secs(3);

#[derive(Serialize)]
struct PublishRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    #[serde(flatten)]
    receipt: ExplainerPublication,
    url: Option<&'a str>,
}

pub(crate) struct PublishSources<'a> {
    pub files: &'a [String],
    pub commit: Option<&'a str>,
}

pub(crate) async fn run_publish(
    path: &Path,
    source_note: Option<&str>,
    title: Option<&str>,
    id: Option<&str>,
    sources: PublishSources<'_>,
    output: &mut OutputWriter<'_>,
) -> ExitCode {
    let result = async {
        let source_note = source_note
            .map(str::trim)
            .filter(|note| !note.is_empty())
            .ok_or_else(|| usage(SOURCE_NOTE_HELP))?;
        if source_note.encode_utf16().count() > 4000 {
            return Err(usage("The source note must be at most 4000 characters."));
        }
        let id = id
            .map(|id| {
                Uuid::parse_str(id)
                    .ok()
                    .and_then(|uuid| uuid.to_string().parse::<ExplainerId>().ok())
                    .ok_or_else(|| usage("Use an Explainer UUID with --id."))
            })
            .transpose()?;
        let title = publication_title(path, title)?;
        let (canonical, html) = read_html(path)?;
        publish(
            &canonical,
            &html,
            &title,
            source_note,
            id.as_ref(),
            sources,
            output,
        )
        .await
    }
    .await;
    match result {
        Ok(()) => ExitCode::Success,
        Err(err) => output.failure(&err),
    }
}

fn usage(message: &str) -> CliError {
    CliError::new(ErrorCode::Usage, message, HELP)
}

fn publication_title(path: &Path, title: Option<&str>) -> Result<String, CliError> {
    let title = title.map(str::trim).map_or_else(
        || {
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
        },
        str::to_owned,
    );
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
    let oversized = |size| {
        usage(&format!(
            "The HTML file is at least {size} bytes. The maximum is 16,777,216 bytes."
        ))
    };
    if metadata.len() > MAX_EXPLAINER_HTML_BYTES as u64 {
        return Err(oversized(metadata.len()));
    }
    let mut bytes = Vec::new();
    file.take((MAX_EXPLAINER_HTML_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(unreadable)?;
    if bytes.len() > MAX_EXPLAINER_HTML_BYTES {
        return Err(oversized(bytes.len() as u64));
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
    id: Option<&ExplainerId>,
    sources: PublishSources<'_>,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let state_dir = cli_state_dir();
    let expected_service = std::env::var_os("SIGO_SERVICE_ORIGIN")
        .map(|_| read_service_origin())
        .transpose()?;
    let repo = if sources.files.is_empty() {
        repository(path).await
    } else {
        let cwd = std::env::current_dir()
            .map_err(|_| usage("Open the source checkout to publish its files."))?;
        let requested = sources.commit.map(str::to_ascii_lowercase);
        let (_cancel, mut receiver) = tokio::sync::watch::channel(false);
        let listed = Box::pin(read_source_origin(
            &cwd,
            requested.as_deref(),
            sources.files,
            &mut receiver,
        ))
        .await
        .map_err(|error| usage(&error.to_string()))?;
        Some(ExplainerRepository {
            root: listed.root,
            commit: listed.commit,
            identity: listed.identity,
            source_files: listed.source_files,
        })
    };
    let client = LocalDaemonClient::connect(&state_dir, CONNECT_TIMEOUT)
        .await
        .map_err(|_| {
            CliError::new(
                ErrorCode::ComputerOffline,
                "Start the Host daemon before publishing Explainers.",
                "sigo daemon start",
            )
        })?;
    let request = SubmitPublicationRequest {
        service_origin: expected_service
            .as_ref()
            .map_or("", ServiceOrigin::as_str)
            .to_owned(),
        explainer_id: id.map(ToString::to_string),
        title: title.to_owned(),
        html: html.to_owned(),
        source_note: source_note.to_owned(),
        file_key: Some(sha256_hex(path.as_os_str().as_encoded_bytes())),
        repository_root: repo.as_ref().map(|repo| repo.root.clone()),
        repository_commit: repo.as_ref().map(|repo| repo.commit.clone()),
        source_files: repo.map(|repo| repo.source_files).unwrap_or_default(),
    };
    let result: Result<SubmitPublicationResponse, _> = client
        .rpc()
        .unary(
            explainer_publication_service::methods::SUBMIT_PUBLICATION,
            &request,
            RpcCallOptions {
                deadline_ms: 75_000,
                ..Default::default()
            },
        )
        .await;
    client.close();
    let response = result.map_err(publish_error)?;
    match Outcome::try_from(response.outcome) {
        Ok(Outcome::WaitingForOwner) => queued(
            output,
            &response.publish_id.parse().map_err(|_| unconfirmed())?,
            "waiting_for_owner",
            if cfg!(target_os = "macos") {
                "Waiting for you to confirm the first Explainer from this Mac."
            } else {
                "Waiting for you to confirm the first Explainer from this Computer."
            },
        ),
        Ok(Outcome::Queued) => queued(
            output,
            &response.publish_id.parse().map_err(|_| unconfirmed())?,
            "queued",
            "Explainer saved on this Computer. Sigo will retry the upload.",
        ),
        Ok(Outcome::Published) if response.version != 0 => {
            let id: ExplainerId = response
                .explainer_id
                .ok_or_else(unconfirmed)?
                .parse()
                .map_err(|_| unconfirmed())?;
            let service =
                ServiceOrigin::parse(&response.service_origin).map_err(|_| unconfirmed())?;
            let url = resolve_service_web_origin(&service)
                .await
                .and_then(|origin| {
                    let mut url = Url::parse(&origin).ok()?;
                    url.query_pairs_mut()
                        .append_pair("explainers", id.as_str())
                        .append_pair("service", service.as_str());
                    Some(url)
                });
            let receipt = ExplainerPublication {
                id,
                version: response.version,
                thumbnail: None,
                warning: response
                    .phone_overflow
                    .then_some(ExplainerPublishWarning::PhoneHorizontalOverflow),
            };
            if receipt.warning.is_some() {
                output.progress("Published. The page scrolls horizontally at phone width.");
            }
            output.result(
                &PublishRecord {
                    record_type: "explainer_publish",
                    receipt,
                    url: url.as_ref().map(Url::as_str),
                },
                url.as_ref().map_or("Explainer published.", Url::as_str),
            );
        }
        _ => return Err(unconfirmed()),
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct QueuedPublication<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    publish_id: &'a ExplainerPublishId,
    status: &'static str,
}

fn queued(
    output: &mut OutputWriter<'_>,
    id: &ExplainerPublishId,
    status: &'static str,
    message: &str,
) {
    output.result(
        &QueuedPublication {
            record_type: "explainer_publish_queued",
            publish_id: id,
            status,
        },
        message,
    );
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
        .env("GIT_TERMINAL_PROMPT", "0")
        .envs(NO_FETCH_ENV.iter().copied());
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
        identity: None,
        source_files: Vec::new(),
    })
}

fn publish_error(error: RpcError) -> CliError {
    CliError::from_domain(rpc_failure(error), FailureContext::ExplainerPublication)
}

pub(crate) fn unconfirmed() -> CliError {
    CliError::new(
        ErrorCode::Failed,
        "Could not confirm the publication request.",
        "Check the Workbench Inbox and Explainers before retrying.",
    )
}
