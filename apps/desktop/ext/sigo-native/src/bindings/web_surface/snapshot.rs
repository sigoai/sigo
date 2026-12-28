use crate::binding_id::{JsId, OptionalJsId};
use crate::bindings::labels::{DisplayDensity, PreferredScheme, ResolvedScheme};
use crate::bindings::projection::snapshot::PlaceVm;
use nsh_core::prelude::JsObject;
use serde::{Deserialize, Serialize};
use sigo_types::id::{AccountId, TabId};

/// Why the Web surface host cannot show content.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[prop(tag = "kind")]
pub enum WebHostFailure {
    /// Development build started without a launch configuration.
    OriginMissing,
    /// Installed app without its bundled Web app.
    BundleMissing,
    /// The Web app could not be loaded.
    Unreachable,
    /// The WebKit content process crashed repeatedly.
    Crashed,
}

/// What the Web surface host is doing.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[prop(tag = "kind")]
pub enum WebHostPhase {
    /// No Web surface was requested yet.
    #[default]
    Dormant,
    Loading {
        slow: bool,
    },
    Ready,
    Failed {
        reason: WebHostFailure,
    },
}

impl From<sigo_web_surface_client::WebHostPhase> for WebHostPhase {
    fn from(phase: sigo_web_surface_client::WebHostPhase) -> Self {
        use sigo_web_surface_client::{WebHostFailure as Failure, WebHostPhase as Phase};
        match phase {
            Phase::Dormant => Self::Dormant,
            Phase::Loading { slow } => Self::Loading { slow },
            Phase::Ready => Self::Ready,
            Phase::Failed { reason } => Self::Failed {
                reason: match reason {
                    Failure::OriginMissing => WebHostFailure::OriginMissing,
                    Failure::BundleMissing => WebHostFailure::BundleMissing,
                    Failure::Unreachable => WebHostFailure::Unreachable,
                    Failure::Crashed => WebHostFailure::Crashed,
                },
            },
        }
    }
}

/// Acyclic Web tab summary exposed to NSH TSX signals.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct WebTabVm {
    pub tab_id: JsId<TabId>,
    pub route: String,
    pub title: String,
    pub active: bool,
    /// What the page last reported. The page owns the panel.
    pub right_panel: WebRightPanel,
}

/// What a Web page has at its right edge, for the one command that shows and hides it.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[prop(tag = "kind")]
pub enum WebRightPanel {
    #[default]
    None,
    BotHomeClosed,
    BotHomeOpen,
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[prop(tag = "kind")]
pub enum WebSurfacePresentation {
    #[default]
    Workbench,
    Page,
    Peek,
}

/// Where the icons of Bots and Workspaces lead back to; `None` where nothing was open yet.
#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct PlacePagesVm {
    pub bots: Option<String>,
    pub workspaces: Option<String>,
}

/// Acyclic, secret-free Web surface snapshot exposed from Rust to NSH TSX signals.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct WebSurfaceSnapshot {
    pub host: WebHostPhase,
    pub presentation: WebSurfacePresentation,
    pub active_tab_id: OptionalJsId<TabId>,
    pub active_route: String,
    pub active_title: String,
    pub mounted_tabs: u32,
    pub open_tabs: Vec<WebTabVm>,
    /// The panel of the page in front; `None` when no page is.
    pub right_panel: WebRightPanel,
    pub peek_tab_id: OptionalJsId<TabId>,
    pub peek_route: String,
    pub peek_title: String,
    /// The page in front is a dialog over the whole window (such as New Bot), so the stage keeps showing
    /// what was open before: the page at `behind_route`, or the terminals when that is empty.
    pub dialog: bool,
    pub behind_route: String,
    /// The pages that the Places of the current account were left on.
    pub place_pages: PlacePagesVm,
    /// The Place to open because the app just started, or because the page it returned to is gone.
    /// `None` once anything was opened.
    pub opening: Option<PlaceVm>,
    pub theme: PreferredScheme,
    pub resolved_theme: ResolvedScheme,
    pub density: DisplayDensity,
    /// Zoom of all Web content, from 50 to 200.
    pub page_zoom_percent: u32,
    pub reduced_motion: bool,
    pub service_origin: String,
    pub account_id: OptionalJsId<AccountId>,
    pub last_focus_target: String,
    pub blocked_bridge_count: u64,
    pub blocked_navigation_count: u64,
    pub store_wipe_count: u64,
    pub last_wiped_account_id: OptionalJsId<AccountId>,
    pub last_wiped_store_uuid: String,
}

impl Default for WebSurfaceSnapshot {
    fn default() -> Self {
        sigo_web_surface_client::Snapshot::default().into()
    }
}

impl From<sigo_web_surface_client::Snapshot> for WebSurfaceSnapshot {
    fn from(snapshot: sigo_web_surface_client::Snapshot) -> Self {
        use sigo_web_surface_client::Presentation;
        let theme = PreferredScheme::from(snapshot.theme);
        Self {
            host: snapshot.host.into(),
            presentation: match snapshot.presentation {
                Presentation::Workbench => WebSurfacePresentation::Workbench,
                Presentation::Page => WebSurfacePresentation::Page,
                Presentation::Peek => WebSurfacePresentation::Peek,
            },
            active_tab_id: snapshot.active_tab_id.into(),
            active_route: snapshot.active_route,
            active_title: snapshot.active_title,
            mounted_tabs: snapshot.mounted_tabs,
            open_tabs: snapshot
                .open_tabs
                .into_iter()
                .map(|tab| WebTabVm {
                    tab_id: tab.tab_id.into(),
                    route: tab.route,
                    title: tab.title,
                    active: tab.active,
                    right_panel: tab.right_panel.into(),
                })
                .collect(),
            right_panel: snapshot.right_panel.into(),
            peek_tab_id: snapshot.peek_tab_id.into(),
            peek_route: snapshot.peek_route,
            peek_title: snapshot.peek_title,
            dialog: snapshot.dialog,
            behind_route: snapshot.behind_route,
            place_pages: PlacePagesVm {
                bots: snapshot.place_pages.bots,
                workspaces: snapshot.place_pages.workspaces,
            },
            opening: snapshot.opening.map(|place| match place {
                sigo_web_surface_client::Place::Bots => PlaceVm::Bots,
                sigo_web_surface_client::Place::Terminals => PlaceVm::Terminals,
                sigo_web_surface_client::Place::Workspaces => PlaceVm::Workspaces,
            }),
            theme,
            resolved_theme: theme.into(),
            density: snapshot.density.into(),
            page_zoom_percent: snapshot.page_zoom.percent(),
            reduced_motion: snapshot.reduced_motion,
            service_origin: snapshot.service_origin,
            account_id: snapshot.account_id.into(),
            last_focus_target: snapshot.last_focus_target,
            blocked_bridge_count: snapshot.blocked_bridge_count,
            blocked_navigation_count: snapshot.blocked_navigation_count,
            store_wipe_count: snapshot.store_wipe_count,
            last_wiped_account_id: snapshot.last_wiped_account_id.into(),
            last_wiped_store_uuid: snapshot.last_wiped_store_uuid,
        }
    }
}
