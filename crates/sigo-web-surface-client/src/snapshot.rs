use sigo_types::page_route::Place;

use crate::{PageZoomLevel, PlacePages, WebHostPhase};
use sigo_account_client::{
    AccountIdentity, BridgeDensityPreference, BridgeRightPanel, BridgeThemePreference,
};
use sigo_types::id::{AccountId, TabId};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Tab {
    pub tab_id: TabId,
    pub route: String,
    pub title: String,
    pub active: bool,
    /// What the page last reported. The page owns the panel.
    pub right_panel: BridgeRightPanel,
}

/// What a Web page has at its right edge, for the one command that shows and hides it.

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub enum Presentation {
    #[default]
    Workbench,
    Page,
    Peek,
}

/// Acyclic, secret-free Web surface snapshot exposed from Rust to NSH TSX signals.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Snapshot {
    pub host_generation: u64,
    pub navigation_epoch: u64,
    pub focus_generation: u64,
    pub focus_ready: bool,
    pub host: WebHostPhase,
    pub presentation: Presentation,
    pub active_tab_id: Option<TabId>,
    pub active_route: String,
    pub active_title: String,
    pub mounted_tabs: u32,
    pub open_tabs: Vec<Tab>,
    /// The panel of the page in front; `None` when no page is.
    pub right_panel: BridgeRightPanel,
    pub peek_tab_id: Option<TabId>,
    pub peek_route: String,
    pub peek_title: String,
    /// The page in front is a dialog over the whole window (such as New Bot), so the stage keeps showing
    /// what was open before: the page at `behind_route`, or the terminals when that is empty.
    pub dialog: bool,
    pub behind_route: String,
    /// Where the icons of Bots and Workspaces lead back to, for the current account.
    pub place_pages: PlacePages,
    /// The Place to open because the app just started, or because the page it returned to is gone.
    /// `None` once anything was opened, and where the terminals are to stay.
    pub opening: Option<Place>,
    pub theme: BridgeThemePreference,
    pub density: BridgeDensityPreference,
    /// Zoom of all Web content, from 50 to 200.
    pub page_zoom: PageZoomLevel,
    pub reduced_motion: bool,
    pub service_origin: String,
    pub account_id: Option<AccountId>,
    /// Whose page the host shows. It stays the last account until that page is replaced, so what the
    /// page still reports is not taken for the next one.
    pub page_account: Option<AccountIdentity>,
    pub last_focus_target: String,
    pub blocked_bridge_count: u64,
    pub blocked_navigation_count: u64,
    pub store_wipe_count: u64,
    pub last_wiped_account_id: Option<AccountId>,
    pub last_wiped_store_uuid: String,
}
impl Presentation {
    /// Whether `sigo.webview` is on screen.
    pub const fn shows_web(self) -> bool {
        matches!(self, Self::Page | Self::Peek)
    }

    /// Whether the terminals are on screen. A page replaces them; a Peek floats above.
    pub const fn shows_terminals(self) -> bool {
        matches!(self, Self::Workbench | Self::Peek)
    }
}

impl Default for Snapshot {
    fn default() -> Self {
        Self {
            host: WebHostPhase::Dormant,
            presentation: Presentation::Workbench,
            active_tab_id: None,
            active_route: "/".into(),
            active_title: String::new(),
            mounted_tabs: 0,
            open_tabs: Vec::new(),
            right_panel: BridgeRightPanel::None,
            peek_tab_id: None,
            peek_route: String::new(),
            peek_title: String::new(),
            dialog: false,
            behind_route: String::new(),
            place_pages: PlacePages::default(),
            opening: None,
            theme: BridgeThemePreference::System,
            density: BridgeDensityPreference::Comfortable,
            page_zoom: PageZoomLevel::default(),
            reduced_motion: false,
            service_origin: String::new(),
            account_id: None,
            page_account: None,
            last_focus_target: "pane".into(),
            blocked_bridge_count: 0,
            blocked_navigation_count: 0,
            store_wipe_count: 0,
            last_wiped_account_id: None,
            last_wiped_store_uuid: String::new(),
            host_generation: 0,
            navigation_epoch: 0,
            focus_generation: 0,
            focus_ready: false,
        }
    }
}

impl Snapshot {
    /// `None` while signed out.
    #[must_use]
    pub fn account(&self) -> Option<AccountIdentity> {
        self.account_id.clone().map(|account_id| AccountIdentity {
            service_origin: self.service_origin.clone(),
            account_id,
        })
    }

    /// Whether the page that the host shows was opened by who uses the app now.
    #[must_use]
    pub fn page_is_of_account(&self) -> bool {
        self.page_account == self.account()
    }

    #[must_use]
    pub fn focus_target(&self, expected: Option<u64>) -> Option<(u64, TabId, String)> {
        if expected.is_some_and(|epoch| self.navigation_epoch != epoch) {
            return None;
        }
        let (tab, route) = match self.presentation {
            Presentation::Workbench => return None,
            Presentation::Page => (&self.active_tab_id, &self.active_route),
            Presentation::Peek => (&self.peek_tab_id, &self.peek_route),
        };
        Some((self.navigation_epoch, tab.clone()?, route.clone()))
    }
}
