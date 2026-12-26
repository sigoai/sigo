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
