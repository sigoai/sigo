//! ADR-0063 terminal reference syntax (`computer[:target]/space/tab.pane`), formatting,
//! and contextual resolution.

use std::fmt::Write as _;

use crate::WireId;
use serde::{Deserialize, Serialize};
use sigo_types::id::{CoreId, EnvironmentId, PaneId, SpaceId, TabId, TerminalId};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ResourceKind {
    Computer,
    Target,
    Space,
    Tab,
    Pane,
}

pub const RESOURCE_KINDS: [ResourceKind; 5] = [
    ResourceKind::Computer,
    ResourceKind::Target,
    ResourceKind::Space,
    ResourceKind::Tab,
    ResourceKind::Pane,
];

impl ResourceKind {
    pub const fn usage(self) -> &'static str {
        match self {
            Self::Computer => "computer",
            Self::Target => "computer:target",
            Self::Space => "computer[:target]/space",
            Self::Tab => "computer[:target]/space/tab",
            Self::Pane => "computer[:target]/space/tab.pane",
        }
    }
}

#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReferenceParts {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub computer: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub space: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tab: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pane: Option<String>,
}

impl ReferenceParts {
    fn get(&self, kind: ResourceKind) -> Option<&str> {
        match kind {
            ResourceKind::Computer => self.computer.as_deref(),
            ResourceKind::Target => self.target.as_deref(),
            ResourceKind::Space => self.space.as_deref(),
            ResourceKind::Tab => self.tab.as_deref(),
            ResourceKind::Pane => self.pane.as_deref(),
        }
    }

    fn merge(&mut self, other: ReferenceParts) {
        if other.computer.is_some() {
            self.computer = other.computer;
        }
        if other.target.is_some() {
            self.target = other.target;
        }
        if other.space.is_some() {
            self.space = other.space;
        }
        if other.tab.is_some() {
            self.tab = other.tab;
        }
        if other.pane.is_some() {
            self.pane = other.pane;
        }
    }
}

pub fn is_reference_control_char(ch: char) -> bool {
    let code = ch as u32;
    code <= 0x1f || (0x7f..=0x9f).contains(&code)
}

fn hex_val(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

fn percent_decode_utf8(input: &str) -> Option<String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut rest = bytes;
    while let Some((&byte, tail)) = rest.split_first() {
        if byte == b'%' {
            let &[hi, lo, ref after @ ..] = tail else {
                return None;
            };
            out.push((hex_val(hi)? << 4) | hex_val(lo)?);
            rest = after;
        } else {
            out.push(byte);
            rest = tail;
        }
    }
    String::from_utf8(out).ok()
}

fn parse_part(value: &str) -> Result<Option<String>, ()> {
    if value.is_empty() {
        return Ok(None);
    }
    if value.chars().any(is_reference_control_char) {
        return Err(());
    }
    let decoded = percent_decode_utf8(value).ok_or(())?;
    if decoded.trim().is_empty() {
        return Err(());
    }
    Ok(Some(decoded))
}

fn parse_computer(value: &str) -> Result<ReferenceParts, ()> {
    let mut split = value.split(':');
    let computer = split.next().unwrap_or("");
    let target = split.next().unwrap_or("");
    if split.next().is_some() {
        return Err(());
    }
    Ok(ReferenceParts {
        computer: parse_part(computer)?,
        target: parse_part(target)?,
        ..Default::default()
    })
}

fn parse_final(value: &str, kind: ResourceKind) -> Result<ReferenceParts, ()> {
    let single = |assign: fn(&mut ReferenceParts, Option<String>)| {
        let mut out = ReferenceParts::default();
        assign(&mut out, parse_part(value)?);
        Ok(out)
    };
    match kind {
        ResourceKind::Computer => return single(|out, part| out.computer = part),
        ResourceKind::Target => return single(|out, part| out.target = part),
        ResourceKind::Space => return single(|out, part| out.space = part),
        ResourceKind::Tab => return single(|out, part| out.tab = part),
        ResourceKind::Pane => {}
    }
    let mut split = value.split('.');
    let first = split.next().unwrap_or("");
    let second = split.next();
    if split.next().is_some() {
        return Err(());
    }
    match second {
        None => Ok(ReferenceParts {
            pane: parse_part(first)?,
            ..Default::default()
        }),
        Some(pane) => Ok(ReferenceParts {
            tab: parse_part(first)?,
            pane: parse_part(pane)?,
            ..Default::default()
        }),
    }
}

/// Parse a user selector string for the expected `kind`, returning `None` if invalid.
pub fn parse_reference(selector: &str, kind: ResourceKind) -> Option<ReferenceParts> {
    let path: Vec<&str> = selector.split('/').collect();
    let first = path.first().copied().unwrap_or("");
    let res = match kind {
        ResourceKind::Computer | ResourceKind::Target => {
            if path.len() != 1 || (kind == ResourceKind::Computer && first.contains(':')) {
                return None;
            }
            if kind == ResourceKind::Target && !first.contains(':') {
                Ok(ReferenceParts {
                    target: parse_part(first).ok()?,
                    ..Default::default()
                })
            } else {
                parse_computer(first)
            }
        }
        ResourceKind::Space => match path.len() {
            1 => {
                if first.contains(':') {
                    parse_computer(first)
                } else {
                    Ok(ReferenceParts {
                        space: parse_part(first).ok()?,
                        ..Default::default()
                    })
                }
            }
            2 => {
                let mut parts = parse_computer(first).ok()?;
                parts.space = parse_part(path.get(1)?).ok()?;
                Ok(parts)
            }
            _ => return None,
        },
        ResourceKind::Tab | ResourceKind::Pane => match path.len() {
            3 => {
                let mut parts = parse_computer(first).ok()?;
                parts.space = parse_part(path.get(1)?).ok()?;
                parts.merge(parse_final(path.get(2)?, kind).ok()?);
                Ok(parts)
            }
            2 => {
                let mut parts = if first.contains(':') {
                    parse_computer(first).ok()?
                } else {
                    ReferenceParts {
                        space: parse_part(first).ok()?,
                        ..Default::default()
                    }
                };
                parts.merge(parse_final(path.get(1)?, kind).ok()?);
                Ok(parts)
            }
            1 => {
                if first.contains(':') {
                    parse_computer(first)
                } else {
                    parse_final(first, kind)
                }
            }
            _ => return None,
        },
    };
    res.ok()
}

/// Percent-encode only the level delimiters and control characters, preserving Unicode names.
pub fn reference_part(value: &str, delimiters: &[char]) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        if delimiters.contains(&ch) || is_reference_control_char(ch) {
            let mut buf = [0u8; 4];
            let encoded = ch.encode_utf8(&mut buf);
            for byte in encoded.as_bytes() {
                let _ = write!(&mut out, "%{byte:02X}");
            }
        } else {
            out.push(ch);
        }
    }
    out
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReferencePane {
    pub id: WireId<PaneId>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub terminal_address: Option<WireId<TerminalId>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReferenceTab {
    pub id: WireId<TabId>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub panes: Vec<ReferencePane>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReferenceSpace {
    pub id: WireId<SpaceId>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub checkout_directory: Option<String>,
    #[serde(default)]
    pub tabs: Vec<ReferenceTab>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReferenceTarget {
    pub id: WireId<CoreId>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub default: bool,
    #[serde(default)]
    pub socket_path: Option<String>,
    #[serde(default)]
    pub spaces: Vec<ReferenceSpace>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReferenceComputer {
    pub id: WireId<EnvironmentId>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub targets: Vec<ReferenceTarget>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReferenceContextPane {
    pub socket_path: String,
    pub terminal_address: WireId<TerminalId>,
}

#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReferenceContext {
    #[serde(default)]
    pub pane: Option<ReferenceContextPane>,
    #[serde(default)]
    pub checkout_directory: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReferenceLocation {
    pub computer_id: WireId<EnvironmentId>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_id: Option<WireId<CoreId>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub space_id: Option<WireId<SpaceId>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tab_id: Option<WireId<TabId>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pane_id: Option<WireId<PaneId>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub terminal_address: Option<WireId<TerminalId>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReferenceCandidate {
    pub selector: String,
    pub label: String,
    pub location: ReferenceLocation,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ReferenceResolution {
    Resolved {
        location: ReferenceLocation,
    },
    Invalid,
    Missing {
        candidates: Vec<ReferenceCandidate>,
    },
    Ambiguous {
        candidates: Vec<ReferenceCandidate>,
    },
    Unmatched {
        resource: ResourceKind,
        value: String,
    },
}

/// Format a `ReferenceLocation` into its canonical ADR-0063 selector string.
pub fn reference_selector(loc: &ReferenceLocation) -> String {
    let mut out = reference_part(loc.computer_id.as_str(), &['%', ':', '/']);
    if let Some(target_id) = &loc.target_id {
        out.push(':');
        out.push_str(&reference_part(target_id.as_str(), &['%', ':', '/']));
    }
    if let Some(space_id) = &loc.space_id {
        out.push('/');
        out.push_str(&reference_part(space_id.as_str(), &['%', '/']));
    }
    if let Some(tab_id) = &loc.tab_id {
        out.push('/');
        if loc.pane_id.is_some() {
            out.push_str(&reference_part(tab_id.as_str(), &['%', '/', '.']));
        } else {
            out.push_str(&reference_part(tab_id.as_str(), &['%', '/']));
        }
    }
    if let Some(pane_id) = &loc.pane_id {
        out.push('.');
        out.push_str(&reference_part(pane_id.as_str(), &['%', '/', '.']));
    }
    out
}

#[derive(Clone, Copy)]
struct ResourcePath<'a> {
    computer: &'a ReferenceComputer,
    target: Option<&'a ReferenceTarget>,
    space: Option<&'a ReferenceSpace>,
    tab: Option<&'a ReferenceTab>,
    pane: Option<&'a ReferencePane>,
}

impl<'a> ResourcePath<'a> {
    fn location(&self) -> ReferenceLocation {
        ReferenceLocation {
            computer_id: self.computer.id.clone(),
            target_id: self.target.map(|t| t.id.clone()),
            space_id: self.space.map(|s| s.id.clone()),
            tab_id: self.tab.map(|t| t.id.clone()),
            pane_id: self.pane.map(|p| p.id.clone()),
            terminal_address: self.pane.and_then(|p| p.terminal_address.clone()),
        }
    }

    fn ptr_eq_at(&self, other: &Self, kind: ResourceKind) -> bool {
        match kind {
            ResourceKind::Computer => std::ptr::eq(self.computer, other.computer),
            ResourceKind::Target => match (self.target, other.target) {
                (Some(a), Some(b)) => std::ptr::eq(a, b),
                _ => false,
            },
            ResourceKind::Space => match (self.space, other.space) {
                (Some(a), Some(b)) => std::ptr::eq(a, b),
                _ => false,
            },
            ResourceKind::Tab => match (self.tab, other.tab) {
                (Some(a), Some(b)) => std::ptr::eq(a, b),
                _ => false,
            },
            ResourceKind::Pane => match (self.pane, other.pane) {
                (Some(a), Some(b)) => std::ptr::eq(a, b),
                _ => false,
            },
        }
    }

    fn same_through(&self, other: &Self, kind: ResourceKind) -> bool {
        for level in RESOURCE_KINDS {
            if !self.ptr_eq_at(other, level) {
                return false;
            }
            if level == kind {
                return true;
            }
        }
        false
    }

    fn id_and_name(&self, kind: ResourceKind) -> Option<(&'a str, Option<&'a str>)> {
        match kind {
            ResourceKind::Computer => {
                Some((self.computer.id.as_str(), self.computer.name.as_deref()))
            }
            ResourceKind::Target => self.target.map(|t| (t.id.as_str(), t.name.as_deref())),
            ResourceKind::Space => self.space.map(|s| (s.id.as_str(), s.name.as_deref())),
            ResourceKind::Tab => self.tab.map(|t| (t.id.as_str(), t.name.as_deref())),
            ResourceKind::Pane => self.pane.map(|p| (p.id.as_str(), p.name.as_deref())),
        }
    }
}

fn expand(paths: Vec<ResourcePath<'_>>, level: ResourceKind) -> Vec<ResourcePath<'_>> {
    let mut out = Vec::new();
    for path in paths {
        match level {
            ResourceKind::Computer => out.push(path),
            ResourceKind::Target => {
                for target in &path.computer.targets {
                    out.push(ResourcePath {
                        target: Some(target),
                        ..path
                    });
                }
            }
            ResourceKind::Space => {
                if let Some(target) = path.target {
                    for space in &target.spaces {
                        out.push(ResourcePath {
                            space: Some(space),
                            ..path
                        });
                    }
                }
            }
            ResourceKind::Tab => {
                if let Some(space) = path.space {
                    for tab in &space.tabs {
                        out.push(ResourcePath {
                            tab: Some(tab),
                            ..path
                        });
                    }
                }
            }
            ResourceKind::Pane => {
                if let Some(tab) = path.tab {
                    for pane in &tab.panes {
                        out.push(ResourcePath {
                            pane: Some(pane),
                            ..path
                        });
                    }
                }
            }
        }
    }
    out
}

fn paths_through<'a>(
    catalog: &'a [ReferenceComputer],
    kind: ResourceKind,
) -> Vec<ResourcePath<'a>> {
    let mut paths: Vec<ResourcePath<'a>> = catalog
        .iter()
        .map(|computer| ResourcePath {
            computer,
            target: None,
            space: None,
            tab: None,
            pane: None,
        })
        .collect();
    for level in RESOURCE_KINDS {
        paths = expand(paths, level);
        if level == kind {
            break;
        }
    }
    paths
}

fn sanitize_label(name: &str) -> String {
    name.chars()
        .map(|ch| {
            if is_reference_control_char(ch) {
                ' '
            } else {
                ch
            }
        })
        .collect()
}

fn candidates_of(matches: &[ResourcePath<'_>]) -> Vec<ReferenceCandidate> {
    let mut candidates: Vec<ReferenceCandidate> = matches
        .iter()
        .map(|path| {
            let location = path.location();
            let selector = reference_selector(&location);
            let mut label_parts = Vec::new();
            for kind in RESOURCE_KINDS {
                if let Some((_, Some(name))) = path.id_and_name(kind)
                    && !name.is_empty()
                {
                    label_parts.push(sanitize_label(name));
                }
            }
            ReferenceCandidate {
                selector,
                label: label_parts.join(" / "),
                location,
            }
        })
        .collect();
    candidates.sort_by(|a, b| a.selector.cmp(&b.selector));
    candidates
}

fn match_rank(path: &ResourcePath<'_>, kind: ResourceKind, value: &str) -> u8 {
    let Some((id, name)) = path.id_and_name(kind) else {
        return 0;
    };
    if id == value {
        return 3;
    }
    let lower = value.to_lowercase();
    let name_lower = name.map(str::to_lowercase);
    let addr_lower = if kind == ResourceKind::Pane {
        path.pane
            .and_then(|p| p.terminal_address.as_ref().map(WireId::as_str))
            .map(str::to_lowercase)
    } else {
        None
    };
    if name_lower.as_deref() == Some(lower.as_str())
        || addr_lower.as_deref() == Some(lower.as_str())
    {
        return 2;
    }
    if id.to_lowercase().starts_with(&lower)
        || name_lower.as_deref().is_some_and(|n| n.starts_with(&lower))
        || addr_lower.as_deref().is_some_and(|a| a.starts_with(&lower))
    {
        return 1;
    }
    0
}

fn best_matches<'a>(
    matches: Vec<ResourcePath<'a>>,
    kind: ResourceKind,
    value: &str,
) -> Vec<ResourcePath<'a>> {
    let mut best_rank = 0u8;
    let mut ranked = Vec::with_capacity(matches.len());
    for path in matches {
        let rank = match_rank(&path, kind, value);
        if rank > best_rank {
            best_rank = rank;
        }
        ranked.push((path, rank));
    }
    if best_rank == 0 {
        return Vec::new();
    }
    ranked
        .into_iter()
        .filter_map(|(path, rank)| (rank == best_rank).then_some(path))
        .collect()
}

struct ContextPaths<'a> {
    pane: Vec<ResourcePath<'a>>,
    checkout: Vec<ResourcePath<'a>>,
}

fn infer<'a>(
    matches: &[ResourcePath<'a>],
    kind: ResourceKind,
    ctx: &ContextPaths<'a>,
) -> Vec<ResourcePath<'a>> {
    let in_pane: Vec<ResourcePath<'a>> = matches
        .iter()
        .copied()
        .filter(|path| ctx.pane.iter().any(|src| path.same_through(src, kind)))
        .collect();
    if !in_pane.is_empty() {
        return in_pane;
    }
    matches
        .iter()
        .copied()
        .filter(|path| ctx.checkout.iter().any(|src| path.same_through(src, kind)))
        .collect()
}

/// Resolve an optional user selector against a catalog and optional local context.
pub fn resolve_reference(
    catalog: &[ReferenceComputer],
    kind: ResourceKind,
    selector: Option<&str>,
    context: Option<&ReferenceContext>,
) -> ReferenceResolution {
    let Some(parts) = parse_reference(selector.unwrap_or(""), kind) else {
        return ReferenceResolution::Invalid;
    };
    let ctx = ContextPaths {
        pane: match context.and_then(|c| c.pane.as_ref()) {
            Some(pane_ctx) => paths_through(catalog, ResourceKind::Pane)
                .into_iter()
                .filter(|p| {
                    p.target.and_then(|t| t.socket_path.as_deref())
                        == Some(pane_ctx.socket_path.as_str())
                        && p.pane
                            .and_then(|pane| pane.terminal_address.as_ref().map(WireId::as_str))
                            == Some(pane_ctx.terminal_address.as_str())
                })
                .collect(),
            None => Vec::new(),
        },
        checkout: match context.and_then(|c| c.checkout_directory.as_deref()) {
            Some(dir) => paths_through(catalog, ResourceKind::Space)
                .into_iter()
                .filter(|p| {
                    p.target.and_then(|t| t.socket_path.as_deref()).is_some()
                        && p.space.and_then(|s| s.checkout_directory.as_deref()) == Some(dir)
                })
                .collect(),
            None => Vec::new(),
        },
    };

    let mut matches: Vec<ResourcePath<'_>> = catalog
        .iter()
        .map(|computer| ResourcePath {
            computer,
            target: None,
            space: None,
            tab: None,
            pane: None,
        })
        .collect();

    for level in RESOURCE_KINDS {
        matches = expand(matches, level);
        if let Some(value) = parts.get(level) {
            matches = best_matches(matches, level, value);
            if matches.is_empty() {
                return ReferenceResolution::Unmatched {
                    resource: level,
                    value: value.to_owned(),
                };
            }
            if matches.len() > 1 {
                return ReferenceResolution::Ambiguous {
                    candidates: candidates_of(&matches),
                };
            }
        } else {
            let inferred = infer(&matches, level, &ctx);
            let inferred_len = inferred.len();
            if inferred_len > 0 {
                matches = inferred;
            } else if level == ResourceKind::Target && parts.computer.is_some() && level != kind {
                let defaults: Vec<ResourcePath<'_>> = matches
                    .iter()
                    .copied()
                    .filter(|p| p.target.is_some_and(|t| t.default))
                    .collect();
                if defaults.is_empty() {
                    matches.retain(|p| p.target.is_some_and(|t| t.name.is_none()));
                } else {
                    matches = defaults;
                }
            }
            if level == kind && inferred_len != 1 {
                return ReferenceResolution::Missing {
                    candidates: candidates_of(&matches),
                };
            }
        }
        if level == kind {
            break;
        }
    }

    match matches.first() {
        Some(first) => ReferenceResolution::Resolved {
            location: first.location(),
        },
        None => ReferenceResolution::Missing {
            candidates: Vec::new(),
        },
    }
}
