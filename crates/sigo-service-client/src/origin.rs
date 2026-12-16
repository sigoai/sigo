use std::fmt;

use url::Url;

use crate::error::{ServiceError, ServiceResult};

pub const DEFAULT_SERVICE_ORIGIN: &str = "https://api.sigo.sh";

/// Validated Sigo Service or Relay origin (`https://` or `http://127.0.0.1` only,
/// with no path other than `/`, no query, no fragment, and no userinfo).
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct ServiceOrigin {
    url: Url,
    origin: String,
    host: String,
}

impl ServiceOrigin {
    pub fn parse(raw: &str) -> ServiceResult<Self> {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Err(ServiceError::InvalidOrigin("empty origin".to_owned()));
        }
        let url = Url::parse(trimmed)
            .map_err(|err| ServiceError::InvalidOrigin(format!("parse failed: {err}")))?;
        let allowed_scheme = url.scheme() == "https"
            || (url.scheme() == "http" && url.host_str() == Some("127.0.0.1"));
        if !allowed_scheme
            || url.path() != "/"
            || url.query().is_some()
            || url.fragment().is_some()
            || !url.username().is_empty()
            || url.password().is_some()
        {
            return Err(ServiceError::InvalidOrigin(trimmed.to_owned()));
        }
        let origin = url.origin().ascii_serialization();
        if origin == "null" {
            return Err(ServiceError::InvalidOrigin(trimmed.to_owned()));
        }
        let host = match url.port() {
            Some(port) => format!("{}:{port}", url.host_str().unwrap_or_default()),
            None => url.host_str().unwrap_or_default().to_owned(),
        };
        Ok(Self { url, origin, host })
    }

    pub fn from_env() -> ServiceResult<Self> {
        match std::env::var("SIGO_SERVICE_ORIGIN") {
            Ok(value) => Self::parse(&value),
            Err(_) => Self::parse(DEFAULT_SERVICE_ORIGIN),
        }
    }

    /// Canonical origin string without trailing slash (e.g. `https://api.sigo.sh` or `http://127.0.0.1:8787`).
    pub fn as_str(&self) -> &str {
        &self.origin
    }

    /// Host (with explicit non-default port if present), matching JS `URL.host`.
    pub fn host(&self) -> &str {
        &self.host
    }

    pub fn url(&self) -> &Url {
        &self.url
    }

    pub fn join(&self, path: &str) -> ServiceResult<Url> {
        Ok(self.url.join(path)?)
    }

    pub fn ws_url(&self, path: &str) -> ServiceResult<Url> {
        let mut url = self.join(path)?;
        let ws_scheme = if self.url.scheme() == "https" {
            "wss"
        } else {
            "ws"
        };
        url.set_scheme(ws_scheme)
            .map_err(|()| ServiceError::InvalidOrigin("cannot convert scheme to ws".to_owned()))?;
        Ok(url)
    }
}

impl fmt::Display for ServiceOrigin {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.origin)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_https_and_loopback_ipv4() {
        let official = ServiceOrigin::parse("https://api.sigo.sh").unwrap();
        assert_eq!(official.as_str(), "https://api.sigo.sh");
        assert_eq!(official.host(), "api.sigo.sh");
        assert_eq!(
            official.ws_url("/v2/environments/abc").unwrap().as_str(),
            "wss://api.sigo.sh/v2/environments/abc"
        );

        let local = ServiceOrigin::parse("http://127.0.0.1:8787/").unwrap();
        assert_eq!(local.as_str(), "http://127.0.0.1:8787");
        assert_eq!(local.host(), "127.0.0.1:8787");
        assert_eq!(
            local.ws_url("/v1/workspaces/w1/sync").unwrap().as_str(),
            "ws://127.0.0.1:8787/v1/workspaces/w1/sync"
        );
    }

    #[test]
    fn rejects_non_https_paths_queries_and_userinfo() {
        for invalid in [
            "",
            "http://api.sigo.sh",
            "http://localhost:8787",
            "https://api.sigo.sh/v1",
            "https://api.sigo.sh?a=1",
            "https://api.sigo.sh#hash",
            "https://user:pass@api.sigo.sh",
            "ftp://api.sigo.sh",
        ] {
            assert!(
                ServiceOrigin::parse(invalid).is_err(),
                "expected invalid origin: {invalid}"
            );
        }
    }
}
