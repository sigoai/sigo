//! How many messages to Bots only the Web storage of this account has. The page reports it, and it is
//! remembered here because signing out has to ask about them before a page was ever open.

use serde::{Deserialize, Serialize};
use sigo_types::id::AccountId;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeptMessages {
    pub account_id: AccountId,
    pub count: u32,
}

fn file(data_dir: &Path) -> PathBuf {
    data_dir.join("web-kept-messages.json")
}

pub(crate) fn load(data_dir: &Path) -> Option<KeptMessages> {
    let raw = std::fs::read_to_string(file(data_dir)).ok()?;
    serde_json::from_str(&raw).ok()
}

pub(crate) fn save(data_dir: &Path, kept: Option<&KeptMessages>) {
    let saved = match kept {
        Some(kept) => std::fs::create_dir_all(data_dir)
            .and_then(|()| std::fs::write(file(data_dir), serde_json::json!(kept).to_string())),
        None => match std::fs::remove_file(file(data_dir)) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            removed => removed,
        },
    };
    if let Err(error) = saved {
        tracing::warn!(%error, "the number of kept messages could not be saved");
    }
}
