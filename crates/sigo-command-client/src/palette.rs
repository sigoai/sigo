//! Device-local palette data. Scores keep the floating-point precision of the
//! decaying visit model, including across a save and restart.

use serde::{Deserialize, Serialize};
use sigo_types::id::{AccountId, PaletteItemId};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaletteVisit {
    pub item_id: PaletteItemId,
    pub owner: String,
    pub score: f64,
    pub visited_at: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaletteChoice {
    pub scope: String,
    pub query: String,
    pub item_id: PaletteItemId,
    pub owner: String,
    pub chosen_at: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaletteMemory {
    pub version: u32,
    pub account_id: AccountId,
    pub visits: Vec<PaletteVisit>,
    pub choices: Vec<PaletteChoice>,
}

impl Default for PaletteMemory {
    fn default() -> Self {
        Self {
            version: 1,
            account_id: AccountId::from_static("local"),
            visits: Vec::new(),
            choices: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Favorite {
    pub item_id: PaletteItemId,
    pub owner: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Favorites {
    pub version: u32,
    pub account_id: AccountId,
    pub items: Vec<Favorite>,
}

impl Default for Favorites {
    fn default() -> Self {
        Self {
            version: 1,
            account_id: AccountId::from_static("local"),
            items: Vec::new(),
        }
    }
}

use sigo_types::id::SpaceId;

/// Visit order first, then the remaining visible Spaces. The active Space is last.
#[must_use]
pub fn ordered_spaces(
    mut visits: Vec<SpaceId>,
    visible: &[SpaceId],
    active: Option<&SpaceId>,
) -> Vec<SpaceId> {
    visits.retain(|id| Some(id) != active && visible.contains(id));
    for space in visible {
        if Some(space) != active && !visits.contains(space) {
            visits.push(space.clone());
        }
    }
    if let Some(active) = active.filter(|id| visible.contains(id)) {
        visits.push(active.clone());
    }
    visits
}

pub fn step_selection<T: Clone + AsRef<str>>(ids: &[T], current: &str, delta: isize) -> Option<T> {
    if ids.is_empty() {
        return None;
    }
    let len = isize::try_from(ids.len()).ok()?;
    let index = ids
        .iter()
        .position(|id| id.as_ref() == current)
        .map_or(Some(if delta > 0 { -1 } else { 0 }), |i| {
            isize::try_from(i).ok()
        })?;
    let next = (index + delta).rem_euclid(len) as usize;
    ids.get(next).cloned()
}
