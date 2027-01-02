//! Decodes what a page finds for the native Command palette.

use sigo_protocol::desktop_bridge::v1::{PaletteSearchItemKind, PaletteSearchResponse};
use sigo_types::palette::{PaletteWebResultItem, PaletteWebResultKind, PaletteWebResultLabel};

use crate::bridge::{decode_id, optional_id};
use crate::error::BridgeDecodeError;

/// The query that the page answers, and what it found.
pub(crate) fn decode_palette_results(
    resp: PaletteSearchResponse,
) -> Result<(String, Vec<PaletteWebResultItem>), BridgeDecodeError> {
    const MAX_PALETTE_ITEMS: usize = 100;
    const MAX_QUERY_LEN: usize = 512;
    if resp.query.len() > MAX_QUERY_LEN {
        return Err(BridgeDecodeError::InvalidFrame(
            "PaletteSearchResponse query exceeds maximum length.".into(),
        ));
    }
    if resp.items.len() > MAX_PALETTE_ITEMS {
        return Err(BridgeDecodeError::InvalidFrame(
            "PaletteSearchResponse exceeds maximum item count.".into(),
        ));
    }
    let mut items = Vec::with_capacity(resp.items.len());
    for item in resp.items {
        let kind = match PaletteSearchItemKind::try_from(item.kind) {
            Ok(PaletteSearchItemKind::Task) => PaletteWebResultKind::Task,
            Ok(PaletteSearchItemKind::Document) => PaletteWebResultKind::Document,
            Ok(PaletteSearchItemKind::Explainer) => PaletteWebResultKind::Explainer,
            Ok(PaletteSearchItemKind::Project) => PaletteWebResultKind::Project,
            _ => {
                return Err(BridgeDecodeError::InvalidFrame(
                    "PaletteSearchResultItem has invalid or unspecified kind.".into(),
                ));
            }
        };
        if item.id.trim().is_empty() || item.title.trim().is_empty() {
            return Err(BridgeDecodeError::InvalidFrame(
                "PaletteSearchResultItem requires non-empty id and title.".into(),
            ));
        }
        if item.labels.iter().any(|label| label.name.trim().is_empty()) {
            return Err(BridgeDecodeError::InvalidFrame(
                "PaletteSearchLabel requires a non-empty name.".into(),
            ));
        }
        if !item.route.starts_with('/') || item.route.starts_with("//") {
            return Err(BridgeDecodeError::InvalidFrame(
                "PaletteSearchResultItem route must be an in-app relative path.".into(),
            ));
        }
        items.push(PaletteWebResultItem {
            kind,
            id: decode_id(&item.id)?,
            title: item.title,
            subtitle: item.subtitle,
            route: item.route,
            workspace_id: optional_id(&item.workspace_id)?,
            workspace_name: item.workspace_name,
            unread: item.unread,
            labels: item
                .labels
                .into_iter()
                .map(|label| PaletteWebResultLabel {
                    name: label.name,
                    color: label.color,
                })
                .collect(),
        });
    }
    Ok((resp.query, items))
}
