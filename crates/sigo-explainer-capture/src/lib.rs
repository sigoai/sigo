//! Resource capture runs only for an explicit publication. It parses static markup and never runs it.

mod css;
mod http;
mod integrity;

pub use http::{PublicHttpSource, capture_public};

use std::collections::{BTreeSet, HashMap};
use std::future::Future;

use base64::prelude::*;
use html5ever::{ParseOpts, parse_document, tendril::TendrilSink};
use scraper::{Html, HtmlTreeSink, Node, node::Text};
use url::Url;

pub const MAX_HTML_BYTES: usize = 16 * 1024 * 1024;
const MAX_RESOURCES: usize = 256;

#[derive(Debug, thiserror::Error)]
pub enum CaptureError {
    #[error("Could not save resource {resource}: {reason}")]
    Resource {
        resource: String,
        reason: &'static str,
    },
    #[error("Could not reach resource {resource}; the publication is waiting for a connection")]
    Offline { resource: String },
    #[error("The bundled HTML is at least {bytes} bytes. The maximum is 16,777,216 bytes.")]
    TooLarge { bytes: usize },
}

pub struct Resource {
    pub url: Url,
    pub mime: String,
    pub bytes: Vec<u8>,
}

pub trait ResourceSource {
    fn fetch(&self, url: Url) -> impl Future<Output = Result<Resource, CaptureError>>;
}

struct Capture<'a, S> {
    source: &'a S,
    resources: HashMap<Url, Resource>,
    encoded_bytes: usize,
    resource_bytes: usize,
}

impl<S: ResourceSource> Capture<'_, S> {
    async fn resource(&mut self, url: &Url) -> Result<&Resource, CaptureError> {
        if !self.resources.contains_key(url) {
            if self.resources.len() >= MAX_RESOURCES {
                return Err(resource_error(url.as_str(), "too many linked resources"));
            }
            let resource = self.source.fetch(url.clone()).await?;
            self.resource_bytes += resource.bytes.len();
            if self.resource_bytes > 2 * MAX_HTML_BYTES {
                return Err(resource_error(
                    url.as_str(),
                    "linked resources exceed the capture memory limit",
                ));
            }
            self.resources.insert(url.clone(), resource);
        }
        Ok(&self.resources[url])
    }

    async fn embed(
        &mut self,
        value: &str,
        kind: Kind,
        base: Option<&Url>,
    ) -> Result<String, CaptureError> {
        let mut url = resource_url(value, base)?;
        let fragment = url.fragment().map(str::to_owned);
        url.set_fragment(None);
        let resource = self.resource(&url).await?;
        let mime = resource_mime(&resource.mime, kind)
            .ok_or_else(|| resource_error(value, "unexpected content type"))?;
        let encoded = BASE64_STANDARD.encode(&resource.bytes);
        let mut result = format!("data:{mime};base64,{encoded}");
        if let Some(fragment) = fragment {
            result.push('#');
            result.push_str(&fragment);
        }
        self.encoded_bytes += result.len();
        check_size(self.encoded_bytes)?;
        Ok(result)
    }
}

#[derive(Clone, Copy)]
enum Kind {
    Image,
    Script,
    Font,
    Media,
}

fn resource_mime(mime: &str, kind: Kind) -> Option<&str> {
    match kind {
        Kind::Font => match mime {
            "font/woff2" | "font/woff" | "font/ttf" | "font/otf" | "application/font-woff" => {
                Some(mime)
            }
            _ => None,
        },
        Kind::Media => match mime {
            "audio/mpeg" | "audio/mp4" | "audio/ogg" | "audio/wav" | "audio/webm" | "video/mp4"
            | "video/ogg" | "video/webm" | "text/vtt" => Some(mime),
            _ => None,
        },
        Kind::Image => match mime {
            "image/avif"
            | "image/gif"
            | "image/jpeg"
            | "image/png"
            | "image/svg+xml"
            | "image/webp"
            | "image/x-icon"
            | "image/vnd.microsoft.icon" => Some(mime),
            _ => None,
        },
        Kind::Script => match mime {
            "application/javascript"
            | "application/ecmascript"
            | "text/javascript"
            | "text/ecmascript" => Some("text/javascript"),
            _ => None,
        },
    }
}

fn is_external(value: &str) -> bool {
    let value = value.trim();
    !value.is_empty()
        && !value.starts_with('#')
        && !value
            .get(..5)
            .is_some_and(|prefix| prefix.eq_ignore_ascii_case("data:"))
}

fn resource_url(value: &str, base: Option<&Url>) -> Result<Url, CaptureError> {
    let value = value.trim();
    let url = match base {
        Some(base) => base.join(value),
        None if value.starts_with("//") => Url::parse(&format!("https:{value}")),
        None => Url::parse(value),
    }
    .map_err(|_| resource_error(value, "expected an absolute HTTP or HTTPS resource URL"))?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(resource_error(
            value,
            "expected an unauthenticated HTTP or HTTPS resource URL",
        ));
    }
    Ok(url)
}

fn resource_name(value: &str) -> String {
    let trimmed = value.trim();
    let url = Url::parse(trimmed).or_else(|_| Url::parse(&format!("https:{trimmed}")));
    let name = match url {
        Ok(mut url) if matches!(url.scheme(), "http" | "https") => {
            let _ = url.set_username("");
            let _ = url.set_password(None);
            url.set_query(None);
            url.set_fragment(None);
            format!("{}{}", url.host_str().unwrap_or_default(), url.path())
        }
        Ok(_) => return "from an unsupported URL scheme".to_owned(),
        Err(_) => trimmed
            .split(['?', '#'])
            .next()
            .unwrap_or_default()
            .to_owned(),
    };
    name.chars()
        .filter(|value| !value.is_control())
        .take(120)
        .collect()
}

fn resource_error(value: &str, reason: &'static str) -> CaptureError {
    CaptureError::Resource {
        resource: resource_name(value),
        reason,
    }
}

fn check_size(bytes: usize) -> Result<(), CaptureError> {
    if bytes > MAX_HTML_BYTES {
        return Err(CaptureError::TooLarge { bytes });
    }
    Ok(())
}

pub async fn capture(html: &str, source: &impl ResourceSource) -> Result<String, CaptureError> {
    check_size(html.len())?;
    let mut options = ParseOpts::default();
    options.tree_builder.scripting_enabled = false;
    let mut document = parse_document(HtmlTreeSink::new(Html::new_document()), options).one(html);
    let mut characters = BTreeSet::new();
    for node in document.tree.root().descendants() {
        match node.value() {
            Node::Text(text) => characters.extend(text.chars().map(u32::from)),
            Node::Element(element) => {
                for attribute in ["alt", "title", "placeholder", "value", "aria-label"] {
                    if let Some(value) = element.attr(attribute) {
                        characters.extend(value.chars().map(u32::from));
                    }
                }
            }
            _ => {}
        }
    }
    let inline_styles: Vec<_> = document
        .tree
        .root()
        .descendants()
        .filter_map(|node| {
            let element = node.value().as_element()?;
            if element.name() != "style" {
                return None;
            }
            let css = node
                .children()
                .filter_map(|node| node.value().as_text().map(|text| &**text))
                .collect::<String>();
            Some((node.id(), css))
        })
        .collect();
    let attributes: Vec<_> = document
        .tree
        .root()
        .descendants()
        .filter_map(|node| {
            let element = node.value().as_element()?;
            let matching: Vec<_> = element
                .attrs
                .iter()
                .filter(|(name, _)| {
                    css_attribute(name.local.as_str())
                        || matches!(name.local.as_str(), "srcset" | "imagesrcset")
                })
                .map(|(name, value)| (name.clone(), value.to_string()))
                .collect();
            (!matching.is_empty()).then(|| (node.id(), matching))
        })
        .collect();
    let stylesheets: Vec<_> = document
        .tree
        .root()
        .descendants()
        .filter_map(|node| {
            let element = node.value().as_element()?;
            if element.name() != "link" || !element.attr("rel")?.eq_ignore_ascii_case("stylesheet")
            {
                return None;
            }
            let href = element.attr("href")?;
            is_external(href).then(|| (node.id(), href.to_owned()))
        })
        .collect();
    let mut items = Vec::new();
    for node in document.tree.root().descendants() {
        let Some(element) = node.value().as_element() else {
            continue;
        };
        for (qualifier, value) in &element.attrs {
            let name = qualifier.local.as_str();
            if !is_external(value) || !is_resource_attribute(element.name(), name) {
                continue;
            }
            if element.name() == "link"
                && element
                    .attr("rel")
                    .is_some_and(|rel| rel.eq_ignore_ascii_case("stylesheet"))
                && name == "href"
            {
                continue;
            }
            let kind = html_resource_kind(element, name)
                .ok_or_else(|| resource_error(value, "unsupported resource type"))?;
            if matches!(kind, Kind::Script)
                && element
                    .attr("type")
                    .is_some_and(|value| value.eq_ignore_ascii_case("module"))
            {
                return Err(resource_error(
                    value,
                    "use a self-contained classic script bundle instead of a module",
                ));
            }
            items.push((
                node.id(),
                qualifier.clone(),
                value.to_string(),
                kind,
                element.attr("integrity").map(str::to_owned),
            ));
        }
    }
    let mut capture = Capture {
        source,
        resources: HashMap::new(),
        encoded_bytes: 0,
        resource_bytes: 0,
    };
    let mut changed = false;
    for (id, before) in &inline_styles {
        let css = css::rewrite(&mut capture, before, None, &characters, &mut Vec::new()).await?;
        if css != *before {
            if css.to_ascii_lowercase().contains("</style") {
                return Err(resource_error(
                    "inline CSS",
                    "stylesheet contains an HTML raw text terminator",
                ));
            }
            let children: Vec<_> = document
                .tree
                .get(*id)
                .into_iter()
                .flat_map(|node| node.children().map(|child| child.id()))
                .collect();
            for child in children {
                if let Some(mut node) = document.tree.get_mut(child) {
                    node.detach();
                }
            }
            if let Some(mut node) = document.tree.get_mut(*id) {
                node.append(Node::Text(Text {
                    text: css.as_str().into(),
                }));
            }
            changed = true;
        }
    }
    for (id, attrs) in &attributes {
        for (qualified, value) in attrs {
            let next = if css_attribute(qualified.local.as_str()) {
                css::rewrite(&mut capture, value, None, &characters, &mut Vec::new()).await?
            } else {
                rewrite_srcset(&mut capture, value).await?
            };
            if next != *value
                && let Some(mut node) = document.tree.get_mut(*id)
                && let Node::Element(element) = node.value()
                && let Some((_, value)) =
                    element.attrs.iter_mut().find(|(name, _)| name == qualified)
            {
                changed = true;
                *value = next.as_str().into();
            }
        }
    }
    for (id, href) in &stylesheets {
        let url = resource_url(href, None)?;
        let sri = document
            .tree
            .get(*id)
            .and_then(|node| node.value().as_element()?.attr("integrity"))
            .map(str::to_owned);
        if let Some(sri) = sri {
            let resource = capture.resource(&url).await?;
            integrity::verify(href, &resource.bytes, &sri)?;
        }
        let style = css::stylesheet(&mut capture, url, &characters, &mut Vec::new()).await?;
        if style.to_ascii_lowercase().contains("</style") {
            return Err(resource_error(
                href,
                "stylesheet contains an HTML raw text terminator",
            ));
        }
        if let Some(mut node) = document.tree.get_mut(*id)
            && let Node::Element(element) = node.value()
        {
            element.name.local = "style".into();
            element.attrs.retain(|(name, _)| {
                !matches!(
                    name.local.as_str(),
                    "rel" | "href" | "crossorigin" | "integrity"
                )
            });
            node.append(Node::Text(Text {
                text: style.as_str().into(),
            }));
        }
    }
    for (id, qualifier, src, kind, sri) in &items {
        if let Some(sri) = sri {
            let mut url = resource_url(src, None)?;
            url.set_fragment(None);
            let resource = capture.resource(&url).await?;
            integrity::verify(src, &resource.bytes, sri)?;
        }
        let embedded = capture.embed(src, *kind, None).await?;
        if let Some(mut node) = document.tree.get_mut(*id)
            && let Node::Element(element) = node.value()
            && let Some((_, value)) = element.attrs.iter_mut().find(|(name, _)| name == qualifier)
        {
            *value = embedded.as_str().into();
        }
    }
    if !changed && items.is_empty() && stylesheets.is_empty() {
        return Ok(html.to_owned());
    }
    let bundled = document.html();
    check_size(bundled.len())?;
    Ok(bundled)
}

fn is_resource_attribute(tag: &str, name: &str) -> bool {
    (name == "href" && !matches!(tag, "a" | "area"))
        || matches!(
            name,
            "background"
                | "cite"
                | "classid"
                | "code"
                | "codebase"
                | "data"
                | "icon"
                | "longdesc"
                | "manifest"
                | "poster"
                | "profile"
                | "src"
                | "usemap"
        )
}

fn html_resource_kind(element: &scraper::node::Element, name: &str) -> Option<Kind> {
    match (element.name(), name) {
        ("script", "src" | "href") => Some(Kind::Script),
        ("audio" | "video" | "track" | "source", "src") => Some(Kind::Media),
        ("img" | "input", "src") | ("image" | "feImage", "href") | (_, "background" | "poster") => {
            Some(Kind::Image)
        }
        ("link", "href") => match element.attr("rel")? {
            "icon" | "apple-touch-icon" => Some(Kind::Image),
            "preload" => match element.attr("as")? {
                "font" => Some(Kind::Font),
                "image" => Some(Kind::Image),
                "script" => Some(Kind::Script),
                _ => None,
            },
            _ => None,
        },
        _ => None,
    }
}

fn css_attribute(name: &str) -> bool {
    matches!(
        name,
        "style"
            | "fill"
            | "stroke"
            | "filter"
            | "clip-path"
            | "mask"
            | "cursor"
            | "marker"
            | "marker-start"
            | "marker-mid"
            | "marker-end"
    )
}

async fn rewrite_srcset(
    capture: &mut Capture<'_, impl ResourceSource>,
    value: &str,
) -> Result<String, CaptureError> {
    let mut input = value;
    let mut candidates = Vec::new();
    let mut changed = false;
    while !input.is_empty() {
        input = input.trim_start_matches(|ch: char| ch == ',' || ch.is_ascii_whitespace());
        if input.is_empty() {
            break;
        }
        let end = input
            .find(|ch: char| ch.is_ascii_whitespace())
            .unwrap_or(input.len());
        let (token, suffix) = input.split_at(end);
        let url = token.trim_end_matches(',');
        let (descriptor, suffix) = if url.len() < token.len() {
            ("", suffix)
        } else {
            suffix.split_once(',').unwrap_or((suffix, ""))
        };
        input = suffix;
        let captured = if is_external(url) {
            changed = true;
            capture.embed(url, Kind::Image, None).await?
        } else {
            url.to_owned()
        };
        if descriptor.trim().is_empty() {
            candidates.push(captured);
        } else {
            candidates.push(format!("{captured} {}", descriptor.trim()));
        }
    }
    Ok(if changed {
        candidates.join(", ")
    } else {
        value.to_owned()
    })
}
