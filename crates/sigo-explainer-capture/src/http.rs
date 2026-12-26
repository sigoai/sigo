use std::error::Error as _;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::Mutex;
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use reqwest::header::{CONTENT_TYPE, LOCATION};
use url::{Host, Url};

use crate::{
    CaptureError, MAX_HTML_BYTES, Resource, ResourceSource, capture, resource_error, resource_name,
    resource_url,
};

const MAX_REDIRECTS: usize = 4;
const FETCH_TIMEOUT: Duration = Duration::from_secs(8);
const CAPTURE_TIMEOUT: Duration = Duration::from_secs(25);

#[derive(Default)]
pub struct PublicHttpSource {
    current: Mutex<Option<String>>,
}

impl PublicHttpSource {
    pub fn new() -> Self {
        Self::default()
    }
}

pub async fn capture_public(html: &str) -> Result<String, CaptureError> {
    let source = PublicHttpSource::new();
    tokio::time::timeout(CAPTURE_TIMEOUT, capture(html, &source))
        .await
        .unwrap_or_else(|_| {
            Err(CaptureError::Offline {
                resource: source
                    .current
                    .into_inner()
                    .ok()
                    .flatten()
                    .unwrap_or_else(|| "linked assets".into()),
            })
        })
}

impl ResourceSource for PublicHttpSource {
    async fn fetch(&self, url: Url) -> Result<Resource, CaptureError> {
        let mut target = url;
        for hop in 0..=MAX_REDIRECTS {
            if let Ok(mut current) = self.current.lock() {
                *current = Some(resource_name(target.as_str()));
            }
            let response = tokio::time::timeout(FETCH_TIMEOUT, request(&target))
                .await
                .map_err(|_| offline(&target))??;
            if response.status().is_redirection() {
                let location = response
                    .headers()
                    .get(LOCATION)
                    .and_then(|value| value.to_str().ok());
                let Some(location) = location.filter(|_| hop < MAX_REDIRECTS) else {
                    return Err(resource_error(
                        target.as_str(),
                        "invalid or excessive redirects",
                    ));
                };
                target = resource_url(location, Some(&target))?;
                continue;
            }
            if !response.status().is_success() {
                if response.status().is_server_error() || response.status().as_u16() == 429 {
                    return Err(offline(&target));
                }
                return Err(resource_error(
                    target.as_str(),
                    "the server did not return the resource",
                ));
            }
            return read_resource(response, target).await;
        }
        Err(resource_error(target.as_str(), "too many redirects"))
    }
}

async fn request(url: &Url) -> Result<reqwest::Response, CaptureError> {
    resource_url(url.as_str(), None)?;
    let host = url
        .host_str()
        .ok_or_else(|| resource_error(url.as_str(), "missing host"))?;
    let port = url
        .port_or_known_default()
        .ok_or_else(|| resource_error(url.as_str(), "missing port"))?;
    let mut builder = reqwest::Client::builder()
        .timeout(FETCH_TIMEOUT)
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .use_preconfigured_tls(tls_config(url)?.clone());
    let addresses = match url.host() {
        Some(Host::Ipv4(ip)) => vec![SocketAddr::new(ip.into(), port)],
        Some(Host::Ipv6(ip)) => vec![SocketAddr::new(ip.into(), port)],
        Some(Host::Domain(_)) => {
            if reserved_name(host) {
                return Err(resource_error(url.as_str(), "destination is not public"));
            }
            tokio::net::lookup_host((host, port))
                .await
                .map_err(|_| offline(url))?
                .take(65)
                .collect::<Vec<_>>()
        }
        None => return Err(resource_error(url.as_str(), "missing host")),
    };
    if addresses.is_empty()
        || addresses.len() > 64
        || addresses.iter().any(|endpoint| !public_ip(endpoint.ip()))
    {
        return Err(resource_error(url.as_str(), "destination is not public"));
    }
    if matches!(url.host(), Some(Host::Domain(_))) {
        builder = builder.resolve_to_addrs(host, &addresses);
    }
    let client = builder
        .build()
        .map_err(|_| resource_error(url.as_str(), "could not start a safe HTTP connection"))?;
    client.get(url.clone()).send().await.map_err(|err| {
        if has_permanent_connection_error(&err) {
            resource_error(url.as_str(), "the destination could not be authenticated")
        } else if err.is_connect() || err.is_timeout() {
            offline(url)
        } else {
            resource_error(url.as_str(), "could not read the HTTP response")
        }
    })
}

fn has_permanent_connection_error(error: &reqwest::Error) -> bool {
    let mut cause = error.source();
    while let Some(error) = cause {
        if error.downcast_ref::<rustls::Error>().is_some()
            || error.downcast_ref::<std::io::Error>().is_some_and(|err| {
                matches!(
                    err.kind(),
                    std::io::ErrorKind::InvalidData
                        | std::io::ErrorKind::InvalidInput
                        | std::io::ErrorKind::PermissionDenied
                )
            })
        {
            return true;
        }
        cause = error.source();
    }
    false
}

fn tls_config(url: &Url) -> Result<&'static rustls::ClientConfig, CaptureError> {
    static CONFIG: OnceLock<Result<rustls::ClientConfig, rustls::Error>> = OnceLock::new();
    let config = CONFIG.get_or_init(|| {
        let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
        let mut roots = rustls::RootCertStore::empty();
        roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
        Ok(rustls::ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()?
            .with_root_certificates(roots)
            .with_no_client_auth())
    });
    config
        .as_ref()
        .map_err(|_| resource_error(url.as_str(), "TLS is not available"))
}

async fn read_resource(
    mut response: reqwest::Response,
    url: Url,
) -> Result<Resource, CaptureError> {
    if let Some(bytes) = response
        .content_length()
        .filter(|bytes| *bytes > MAX_HTML_BYTES as u64)
    {
        return Err(CaptureError::TooLarge {
            bytes: usize::try_from(bytes).unwrap_or(usize::MAX),
        });
    }
    let mime = response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| offline(&url))? {
        let size = bytes.len() + chunk.len();
        if size > MAX_HTML_BYTES {
            return Err(CaptureError::TooLarge { bytes: size });
        }
        bytes.extend_from_slice(&chunk);
    }
    if bytes.is_empty() {
        return Err(resource_error(url.as_str(), "empty resource"));
    }
    Ok(Resource { url, mime, bytes })
}

fn offline(url: &Url) -> CaptureError {
    CaptureError::Offline {
        resource: resource_name(url.as_str()),
    }
}

fn reserved_name(host: &str) -> bool {
    let name = host.trim_end_matches('.');
    !name.contains('.')
        || [".localhost", ".local", ".home.arpa", ".internal"]
            .iter()
            .any(|suffix| name.ends_with(suffix))
}

fn public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => public_v4(ip),
        IpAddr::V6(ip) => public_v6(ip),
    }
}

fn public_v4(ip: Ipv4Addr) -> bool {
    let [a, b, c, _] = ip.octets();
    !ip.is_private()
        && !ip.is_loopback()
        && !ip.is_link_local()
        && !ip.is_documentation()
        && !matches!(
            (a, b, c),
            (0 | 224..=255, _, _)
                | (100, 64..=127, _)
                | (192, 0, 0)
                | (192, 88, 99)
                | (198, 18 | 19, _)
        )
}

fn public_v6(ip: Ipv6Addr) -> bool {
    let [a, b, ..] = ip.segments();
    // Only currently allocated global unicast. Reject transition and documentation ranges.
    (0x2000..=0x3fff).contains(&a)
        && a != 0x2002
        && a != 0x3fff
        && !(a == 0x2001 && (b <= 0x01ff || b == 0x0db8))
}
