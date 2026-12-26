//! The Live Preview that came with the result of an Attempt.

use std::net::{Ipv4Addr, Ipv6Addr};

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use sigo_protocol::runtime::v1::{PrepareLivePreviewRequest, PrepareLivePreviewResponse};
use sigo_rpc::{StatusCode, Trailer};
use sigo_store::StoreError;
use sigo_types::error::codes;

use crate::core::BotCore;
use crate::presets::is_valid_bot_id;

const WOKEN: &str = "End-to-end encrypted, opens only on your trusted devices";
const NOT_LOCAL: &str = "Preview target must be a local environment service.";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum PreviewState {
    Ready,
    /// Its computer sleeps. Opening it wakes the computer.
    Asleep,
    Unavailable,
}

/// The stored form of one row of `bot_delivery_previews`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DeliveryPreview {
    pub(crate) state: PreviewState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) note: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    target_url: Option<String>,
}

struct Found {
    preview: DeliveryPreview,
    task_title: String,
    /// The computer and the address of the terminal that delivered the result.
    terminal: Option<(String, String)>,
}

/// `None` also for a row that cannot be read: there is nothing to open then.
pub(crate) fn preview_in(
    conn: &Connection,
    attempt: &str,
) -> rusqlite::Result<Option<DeliveryPreview>> {
    let stored: Option<String> = conn
        .query_row(
            "SELECT preview FROM bot_delivery_previews WHERE attempt_id = ?1",
            [attempt],
            |row| row.get(0),
        )
        .optional()?;
    Ok(stored.and_then(|text| serde_json::from_str(&text).ok()))
}

fn find(conn: &Connection, bot: &str, attempt: &str) -> Result<Option<Found>, StoreError> {
    let Some(preview) = preview_in(conn, attempt)? else {
        return Ok(None);
    };
    Ok(conn
        .query_row(
            "SELECT words.title, launch.core_id, launch.terminal_id
             FROM bot_attempts attempt
             JOIN bot_task_work work USING (task_id)
             JOIN task_requirements words ON words.task_id = attempt.task_id
                AND words.version = attempt.requirements_version
             LEFT JOIN bot_attempt_launches launch ON launch.attempt_id = attempt.id
             WHERE attempt.id = ?1 AND work.bot_id = ?2",
            [attempt, bot],
            |row| {
                let (core, address): (Option<String>, Option<String>) = (row.get(1)?, row.get(2)?);
                Ok(Found {
                    preview,
                    task_title: row.get(0)?,
                    terminal: core.zip(address),
                })
            },
        )
        .optional()?)
}

/// Says whether the preview of a result can be opened and where it is, and wakes it when asked to.
pub(crate) fn prepare(
    core: &BotCore,
    request: &PrepareLivePreviewRequest,
) -> Result<PrepareLivePreviewResponse, Trailer> {
    let (bot, attempt) = (request.bot_id.trim(), request.attempt_id.trim());
    if !is_valid_bot_id(bot) || attempt.is_empty() || attempt.len() > 128 {
        return Err(Trailer::error(
            StatusCode::InvalidArgument,
            codes::INVALID_REQUEST,
            "Invalid OpenLivePreviewRequest.",
        ));
    }
    let sqlite = core.store.sqlite();
    let internal = |error: StoreError| Trailer::error(StatusCode::Internal, "", error.to_string());
    let (of_bot, of_attempt) = (bot.to_owned(), attempt.to_owned());
    let found = sqlite
        .read(move |conn| find(conn, &of_bot, &of_attempt))
        .map_err(internal)?;
    let Some(Found {
        preview,
        task_title,
        terminal,
    }) = found
    else {
        return Ok(refused("not_found", None));
    };
    match preview.state {
        PreviewState::Unavailable => return Ok(refused("not_previewable", preview.note)),
        PreviewState::Asleep if !request.wake => return Ok(refused("asleep", preview.note)),
        PreviewState::Asleep => {
            let woken = DeliveryPreview {
                state: PreviewState::Ready,
                note: Some(WOKEN.to_owned()),
                ..preview.clone()
            };
            let text = serde_json::to_string(&woken)
                .map_err(|error| internal(StoreError::Io(std::io::Error::other(error))))?;
            let of_attempt = attempt.to_owned();
            sqlite
                .write(move |conn| {
                    conn.execute(
                        "UPDATE bot_delivery_previews SET preview = ?2 WHERE attempt_id = ?1",
                        params![of_attempt, text],
                    )?;
                    Ok(())
                })
                .map_err(internal)?;
            core.emit_bots_updated();
        }
        PreviewState::Ready => {}
    }
    let Some(target) = preview
        .target_url
        .filter(|url| is_loopback_preview_url(url))
    else {
        return Ok(refused("invalid_target", Some(NOT_LOCAL.to_owned())));
    };
    let (terminal_core_id, terminal_address) = terminal.unzip();
    Ok(PrepareLivePreviewResponse {
        ok: true,
        bot_id: Some(bot.to_owned()),
        attempt_id: Some(attempt.to_owned()),
        title: Some(preview.title.unwrap_or(task_title)),
        target_url: Some(target),
        terminal_core_id,
        terminal_address,
        ..PrepareLivePreviewResponse::default()
    })
}

fn refused(reason: &str, note: Option<String>) -> PrepareLivePreviewResponse {
    PrepareLivePreviewResponse {
        reason: Some(reason.to_owned()),
        note,
        ..PrepareLivePreviewResponse::default()
    }
}

/// Whether a Live Preview may be fetched from `raw_url`: only a loopback HTTP(S) address, so no
/// other host, no credentials and no other scheme.
fn is_loopback_preview_url(raw_url: &str) -> bool {
    let Ok(parsed) = url::Url::parse(raw_url) else {
        return false;
    };
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return false;
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return false;
    }
    if parsed.port_or_known_default().is_none_or(|port| port == 0) {
        return false;
    }
    match parsed.host() {
        Some(url::Host::Ipv4(ip)) => ip == Ipv4Addr::LOCALHOST,
        Some(url::Host::Ipv6(ip)) => ip == Ipv6Addr::LOCALHOST,
        Some(url::Host::Domain(domain)) => domain.eq_ignore_ascii_case("localhost"),
        None => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_loopback_address_is_a_preview_target() {
        for allowed in [
            "http://127.0.0.1:3000/pay",
            "http://localhost:5173/",
            "http://[::1]:8080/app",
        ] {
            assert!(is_loopback_preview_url(allowed), "{allowed}");
        }
        for refused in [
            "http://169.254.169.254/latest/meta-data",
            "http://10.0.0.1:3000/",
            "http://0.0.0.0:3000/",
            "http://example.com/",
            "http://user:pass@127.0.0.1:3000/",
            "file:///etc/passwd",
            "http://127.0.0.1:0/",
        ] {
            assert!(!is_loopback_preview_url(refused), "{refused}");
        }
    }
}
