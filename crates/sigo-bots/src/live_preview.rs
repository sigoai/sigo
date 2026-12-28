//! The Live Preview that came with the result of an Attempt.

use std::net::{Ipv4Addr, Ipv6Addr};

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use sigo_store::{StoreError, row_optional_id};
use sigo_types::id::{BotId, CoreId, TerminalId, TerminalRef};

use crate::attempt_machine::AttemptId;
use crate::core::BotCore;

const WOKEN: &str = "End-to-end encrypted, opens only on your trusted devices";

/// What came of a wish to open a preview.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LivePreview {
    Ready {
        bot: BotId,
        attempt: AttemptId,
        title: String,
        target_url: String,
        /// The terminal that delivered the result.
        terminal: Option<TerminalRef>,
    },
    NotFound,
    NotPreviewable {
        note: Option<String>,
    },
    Asleep {
        note: Option<String>,
    },
    /// Its address is not on this computer.
    InvalidTarget,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum PreviewState {
    Ready,
    /// Its computer sleeps. Opening it wakes the computer.
    Asleep,
    Unavailable,
}

/// The stored form of one row of `task_delivery_previews`.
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
    terminal: Option<TerminalRef>,
}

/// `None` also for a row that cannot be read: there is nothing to open then.
pub(crate) fn preview_in(
    conn: &Connection,
    attempt: &AttemptId,
) -> rusqlite::Result<Option<DeliveryPreview>> {
    let stored: Option<String> = conn
        .query_row(
            "SELECT preview FROM task_delivery_previews WHERE attempt_id = ?1",
            [attempt.as_str()],
            |row| row.get(0),
        )
        .optional()?;
    Ok(stored.and_then(|text| serde_json::from_str(&text).ok()))
}

fn find(conn: &Connection, bot: &BotId, attempt: &AttemptId) -> Result<Option<Found>, StoreError> {
    let Some(preview) = preview_in(conn, attempt)? else {
        return Ok(None);
    };
    Ok(conn
        .query_row(
            "SELECT words.title, launch.core_id, launch.terminal_id
             FROM bot_attempts attempt
             JOIN task_tasks work ON work.id = attempt.task_id
             JOIN task_requirements words ON words.task_id = attempt.task_id
                AND words.version = attempt.requirements_version
             LEFT JOIN bot_attempt_launches launch ON launch.attempt_id = attempt.id
             WHERE attempt.id = ?1 AND work.assignee_bot = ?2",
            [attempt.as_str(), bot.as_str()],
            |row| {
                let core: Option<CoreId> = row_optional_id(row, 1)?;
                let terminal: Option<TerminalId> = row_optional_id(row, 2)?;
                Ok(Found {
                    preview,
                    task_title: row.get(0)?,
                    terminal: core
                        .zip(terminal)
                        .map(|(core_id, terminal_id)| TerminalRef {
                            core_id,
                            terminal_id,
                        }),
                })
            },
        )
        .optional()?)
}

/// Says whether the preview of a result can be opened and where it is, and wakes it when asked to.
pub(crate) async fn prepare(
    core: &BotCore,
    bot: &BotId,
    attempt: &AttemptId,
    wake: bool,
) -> Result<LivePreview, StoreError> {
    let sqlite = core.store.sqlite();
    let (of_bot, of_attempt) = (bot.clone(), attempt.clone());
    let found = sqlite
        .read_async(move |conn| find(conn, &of_bot, &of_attempt))
        .await?;
    let Some(Found {
        preview,
        task_title,
        terminal,
    }) = found
    else {
        return Ok(LivePreview::NotFound);
    };
    match preview.state {
        PreviewState::Unavailable => {
            return Ok(LivePreview::NotPreviewable { note: preview.note });
        }
        PreviewState::Asleep if !wake => return Ok(LivePreview::Asleep { note: preview.note }),
        PreviewState::Asleep => {
            let woken = DeliveryPreview {
                state: PreviewState::Ready,
                note: Some(WOKEN.to_owned()),
                ..preview.clone()
            };
            let text = serde_json::to_string(&woken).map_err(std::io::Error::other)?;
            let of_attempt = attempt.clone();
            sqlite
                .write_async(move |conn| {
                    conn.execute(
                        "UPDATE task_delivery_previews SET preview = ?2 WHERE attempt_id = ?1",
                        params![of_attempt.as_str(), text],
                    )?;
                    Ok(())
                })
                .await?;
            core.emit_bots_updated().await;
        }
        PreviewState::Ready => {}
    }
    let Some(target_url) = preview
        .target_url
        .filter(|url| is_loopback_preview_url(url))
    else {
        return Ok(LivePreview::InvalidTarget);
    };
    Ok(LivePreview::Ready {
        bot: bot.clone(),
        attempt: attempt.clone(),
        title: preview.title.unwrap_or(task_title),
        target_url,
        terminal,
    })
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
