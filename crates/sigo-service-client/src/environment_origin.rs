//! What an Environment is on its computer (ADR-0100), and the link proof that signs it.

use aws_lc_rs::hmac;
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::{Deserialize, Serialize};
use sigo_types::id::{AccountId, EnvironmentId, OsUserId};
use sigo_types::secret::SecretString;

/// Longest development label the Service accepts, in UTF-16 code units.
pub const MAX_ORIGIN_LABEL: usize = 64;

const HOST_KEY_DOMAIN: &str = "sigo-host-key.v1";

/// What an Environment may state about itself. Only the Service assigns `cloud`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "lowercase",
    rename_all_fields = "camelCase"
)]
pub enum ReportedEnvironmentOrigin {
    Installed { host_key: String },
    Development { host_key: String, label: String },
}

/// Origin of a persisted `EnvironmentLink`, as the Service lists it.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "lowercase",
    rename_all_fields = "camelCase"
)]
pub enum EnvironmentOrigin {
    Installed { host_key: String },
    Development { host_key: String, label: String },
    Cloud,
}

impl EnvironmentOrigin {
    /// A development instance: release apps list it only in Settings > Devices.
    #[must_use]
    pub const fn is_development(&self) -> bool {
        matches!(self, Self::Development { .. })
    }
}

/// Fingerprint of a computer and OS user that only matches within one Account of one Service.
///
/// `platform_id` is the HMAC key, so the result does not reveal it. Every field is prefixed with
/// its length, so no two inputs share a message.
pub fn derive_host_key(
    platform_id: &SecretString,
    service_origin: &str,
    account_id: &AccountId,
    os_user_id: Option<&OsUserId>,
) -> String {
    let key = hmac::Key::new(hmac::HMAC_SHA256, platform_id.expose_secret().as_bytes());
    let mut context = hmac::Context::with_key(&key);
    for field in [
        HOST_KEY_DOMAIN,
        service_origin,
        account_id.as_str(),
        os_user_id.map_or("", OsUserId::as_str),
    ] {
        // No field comes near 4 GiB; saturating keeps the conversion total.
        let length = u32::try_from(field.len()).unwrap_or(u32::MAX);
        context.update(&length.to_be_bytes());
        context.update(field.as_bytes());
    }
    URL_SAFE_NO_PAD.encode(context.sign())
}

/// Message that the Environment identity key signs to link; mirrors `environmentLinkMessage`.
pub fn environment_link_message(
    service_origin: &str,
    account_id: &AccountId,
    environment_id: &EnvironmentId,
    origin: &ReportedEnvironmentOrigin,
) -> String {
    let origin = match origin {
        ReportedEnvironmentOrigin::Installed { host_key } => format!("installed\0{host_key}"),
        ReportedEnvironmentOrigin::Development { host_key, label } => {
            format!("development\0{host_key}\0{label}")
        }
    };
    format!("Sigo environment link v2\0{service_origin}\0{account_id}\0{environment_id}\0{origin}")
}
