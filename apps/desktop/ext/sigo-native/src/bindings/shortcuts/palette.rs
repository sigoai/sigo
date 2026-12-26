//! Device-local palette data. Scores keep the floating-point precision of the
//! decaying visit model, including across a save and restart.

use crate::binding_id::JsId;
use nsh_core::prelude::JsObject;
use serde::{Deserialize, Serialize};
use sigo_types::id::{AccountId, PaletteItemId};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct PaletteVisit {
    pub item_id: JsId<PaletteItemId>,
    pub owner: String,
    pub score: f64,
    pub visited_at: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct PaletteChoice {
    pub scope: String,
    pub query: String,
    pub item_id: JsId<PaletteItemId>,
    pub owner: String,
    pub chosen_at: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct PaletteMemory {
    pub version: u32,
    pub account_id: JsId<AccountId>,
    pub visits: Vec<PaletteVisit>,
    pub choices: Vec<PaletteChoice>,
}

impl Default for PaletteMemory {
    fn default() -> Self {
        Self {
            version: 1,
            account_id: AccountId::from_static("local").into(),
            visits: Vec::new(),
            choices: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct Favorite {
    pub item_id: JsId<PaletteItemId>,
    pub owner: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct Favorites {
    pub version: u32,
    pub account_id: JsId<AccountId>,
    pub items: Vec<Favorite>,
}

impl Default for Favorites {
    fn default() -> Self {
        Self {
            version: 1,
            account_id: AccountId::from_static("local").into(),
            items: Vec::new(),
        }
    }
}

use sigo_command_client as client;

impl From<PaletteVisit> for client::PaletteVisit {
    fn from(value: PaletteVisit) -> Self {
        Self {
            item_id: value.item_id.into_inner(),
            owner: value.owner,
            score: value.score,
            visited_at: value.visited_at,
        }
    }
}

impl From<client::PaletteVisit> for PaletteVisit {
    fn from(value: client::PaletteVisit) -> Self {
        Self {
            item_id: value.item_id.into(),
            owner: value.owner,
            score: value.score,
            visited_at: value.visited_at,
        }
    }
}

impl From<PaletteChoice> for client::PaletteChoice {
    fn from(value: PaletteChoice) -> Self {
        Self {
            scope: value.scope,
            query: value.query,
            item_id: value.item_id.into_inner(),
            owner: value.owner,
            chosen_at: value.chosen_at,
        }
    }
}

impl From<client::PaletteChoice> for PaletteChoice {
    fn from(value: client::PaletteChoice) -> Self {
        Self {
            scope: value.scope,
            query: value.query,
            item_id: value.item_id.into(),
            owner: value.owner,
            chosen_at: value.chosen_at,
        }
    }
}

impl From<PaletteMemory> for client::PaletteMemory {
    fn from(value: PaletteMemory) -> Self {
        Self {
            version: value.version,
            account_id: value.account_id.into_inner(),
            visits: value.visits.into_iter().map(Into::into).collect(),
            choices: value.choices.into_iter().map(Into::into).collect(),
        }
    }
}

impl From<client::PaletteMemory> for PaletteMemory {
    fn from(value: client::PaletteMemory) -> Self {
        Self {
            version: value.version,
            account_id: value.account_id.into(),
            visits: value.visits.into_iter().map(Into::into).collect(),
            choices: value.choices.into_iter().map(Into::into).collect(),
        }
    }
}

impl From<Favorite> for client::Favorite {
    fn from(value: Favorite) -> Self {
        Self {
            item_id: value.item_id.into_inner(),
            owner: value.owner,
        }
    }
}

impl From<client::Favorite> for Favorite {
    fn from(value: client::Favorite) -> Self {
        Self {
            item_id: value.item_id.into(),
            owner: value.owner,
        }
    }
}

impl From<Favorites> for client::Favorites {
    fn from(value: Favorites) -> Self {
        Self {
            version: value.version,
            account_id: value.account_id.into_inner(),
            items: value.items.into_iter().map(Into::into).collect(),
        }
    }
}

impl From<client::Favorites> for Favorites {
    fn from(value: client::Favorites) -> Self {
        Self {
            version: value.version,
            account_id: value.account_id.into(),
            items: value.items.into_iter().map(Into::into).collect(),
        }
    }
}
