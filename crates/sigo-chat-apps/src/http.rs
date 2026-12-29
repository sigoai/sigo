//! HTTPS to the chat apps: our own root certificates, no proxy and no redirects.

use std::{sync::Arc, time::Duration};

use reqwest::redirect::Policy;
use rustls::{ClientConfig, RootCertStore, crypto::aws_lc_rs};

use crate::{Error, Result};

pub(crate) fn tls() -> Result<ClientConfig> {
    Ok(
        ClientConfig::builder_with_provider(Arc::new(aws_lc_rs::default_provider()))
            .with_safe_default_protocol_versions()
            .map_err(|_| Error::Unavailable)?
            .with_root_certificates(RootCertStore::from_iter(
                webpki_roots::TLS_SERVER_ROOTS.iter().cloned(),
            ))
            .with_no_client_auth(),
    )
}

pub(crate) fn client(tls: ClientConfig, timeout: Duration) -> Result<reqwest::Client> {
    reqwest::Client::builder()
        .redirect(Policy::none())
        .no_proxy()
        .connect_timeout(Duration::from_secs(5))
        .timeout(timeout)
        .use_preconfigured_tls(tls)
        .build()
        .map_err(|error| transport(&error))
}

/// No connection came about. It says nothing about what was asked for.
const OFFLINE: &str = "connection";

impl Error {
    pub(crate) fn is_offline(&self) -> bool {
        matches!(self, Self::Transport(OFFLINE))
    }
}

/// The kind of a failure. The request, its URL and the answer never leave the module of the chat
/// app, since any of them can hold a credential.
pub(crate) fn transport(error: &reqwest::Error) -> Error {
    let cause = if error.is_timeout() {
        "timeout"
    } else if error.is_connect() {
        OFFLINE
    } else if error.is_body() {
        "body"
    } else {
        "request"
    };
    Error::Transport(cause)
}

/// The body of a response, within `limit` bytes.
pub(crate) async fn body(response: reqwest::Response, limit: usize) -> Result<Vec<u8>> {
    body_within(response, limit)
        .await?
        .ok_or(Error::Unavailable)
}

/// `None` when the body has more than `limit` bytes. No more than that is read of it.
pub(crate) async fn body_within(
    mut response: reqwest::Response,
    limit: usize,
) -> Result<Option<Vec<u8>>> {
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|error| transport(&error))? {
        if bytes.len().saturating_add(chunk.len()) > limit {
            return Ok(None);
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(Some(bytes))
}
