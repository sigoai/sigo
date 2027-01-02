//! WebKit transport is native. Routing and generation checks belong to the Web surface.
use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64_STD};
use sigo_account_client::{
    BridgeIncoming, BridgeOutgoing, BridgePreferences, decode_bridge_incoming,
    encode_bridge_outgoing,
};
use sigo_types::palette::PaletteWebResultItem;
use sigo_types::{
    BoxFuture,
    id::{AttemptId, BotId, CoreId, EnvironmentId, TerminalId},
};

use crate::{CarrierBridge, Command, WebSurface};

pub struct Preview {
    pub environment_id: EnvironmentId,
    pub bot_id: BotId,
    pub attempt_id: AttemptId,
    pub title: String,
    pub wake: bool,
}

/// A terminal that a page asks for.
pub struct RequestedTerminal {
    /// Where it runs. Without one it is looked for in the layout in front.
    pub place: Option<(EnvironmentId, CoreId)>,
    pub terminal_id: TerminalId,
    /// Over the page, also when it has a pane.
    pub peek: bool,
}

#[derive(Debug, thiserror::Error)]
pub enum BridgeError {
    #[error("invalid base64 desktop bridge frame: {0}")]
    InvalidBase64(#[from] base64::DecodeError),
    #[error(transparent)]
    InvalidFrame(#[from] sigo_account_client::BridgeDecodeError),
    #[error("unknown Web tab: {0}")]
    UnknownTab(sigo_types::id::TabId),
    #[error("{0}")]
    Account(String),
}

/// Native owns account state, layout, projections, shortcut persistence and Live Preview.
pub trait BridgePort: Send + Sync {
    fn account_request<'a>(&'a self, frame: &'a str) -> BoxFuture<'a, Result<String, BridgeError>>;
    fn account_jwt(&self) -> BoxFuture<'_, Option<String>>;
    fn open_preview(&self, preview: Preview);
    fn open_terminal(&self, terminal: RequestedTerminal) -> BoxFuture<'_, ()>;
    fn focus_reported_page(&self) -> BoxFuture<'_, ()>;
    fn update_preferences(&self, preferences: BridgePreferences) -> BoxFuture<'_, ()>;
    fn save_shortcuts(&self, preferences: String) -> BoxFuture<'_, ()>;
    fn shortcuts(&self) -> BridgeOutgoing;
    fn sync_visibility(&self);
    fn explainer_summary(&self, available: bool, count: u32, unread: bool);
    fn search_everywhere(&self, query: String);
    fn waiting_mentions(&self, waiting: bool);
    fn unsynced_changes(&self, changes: u32, sync_stopped: bool) -> BoxFuture<'_, ()>;
    fn request_update(&self) -> BoxFuture<'_, ()>;
    fn palette_results(&self, query: String, items: Vec<PaletteWebResultItem>);
    fn deliver(&self, frame: String);
}

#[derive(Clone)]
pub struct BridgeRouter {
    surface: WebSurface,
    carrier: CarrierBridge,
}

pub struct Incoming {
    generation: u64,
    frame: BridgeIncoming,
    raw: String,
}

impl BridgeRouter {
    #[must_use]
    pub fn new(surface: WebSurface, carrier: CarrierBridge) -> Self {
        Self { surface, carrier }
    }

    fn current(&self, generation: u64) -> bool {
        self.surface.snapshot().host_generation == generation
    }

    /// Decode once. Stream data, close/reset and panel reports preserve WebKit callback order.
    pub fn receive(&self, generation: u64, raw: String) -> Result<Option<Incoming>, BridgeError> {
        self.decode(generation, raw, false)
    }

    /// Automation waits for the right-panel result and reports an unknown tab.
    pub async fn dispatch_frame(
        &self,
        port: &dyn BridgePort,
        raw: String,
    ) -> Result<Option<String>, BridgeError> {
        let generation = self.surface.snapshot().host_generation;
        let Some(incoming) = self.decode(generation, raw, true)? else {
            return Ok(None);
        };
        self.dispatch(port, incoming).await
    }

    fn decode(
        &self,
        generation: u64,
        raw: String,
        wait_for_panel: bool,
    ) -> Result<Option<Incoming>, BridgeError> {
        if !self.current(generation) {
            return Ok(None);
        }
        let frame = decode_bridge_incoming(&BASE64_STD.decode(raw.trim())?)?;
        match frame {
            BridgeIncoming::CarrierStreamFrame {
                stream_id,
                data,
                end_stream,
                ..
            } => {
                self.carrier
                    .handle_stream_frame(stream_id, data, end_stream);
            }
            BridgeIncoming::CarrierCloseStream { stream_id, .. } => {
                self.carrier.handle_close_stream(stream_id);
            }
            BridgeIncoming::CarrierResetStream {
                stream_id, reason, ..
            } => self.carrier.handle_reset_stream(stream_id, &reason),
            BridgeIncoming::ReportRightPanel { tab_id, panel } => {
                if wait_for_panel {
                    let command = Command::RightPanel {
                        tab_id: tab_id.clone(),
                        panel,
                    };
                    if !self.surface.apply_from(generation, command).accepted {
                        return Err(BridgeError::UnknownTab(tab_id));
                    }
                } else {
                    self.surface
                        .post_from(generation, Command::RightPanel { tab_id, panel });
                }
            }
            BridgeIncoming::ReportFindInView { available } => {
                self.surface
                    .post_from(generation, Command::FindInViewAvailable(available));
            }
            frame => {
                return Ok(Some(Incoming {
                    generation,
                    frame,
                    raw,
                }));
            }
        }
        Ok(None)
    }

    /// Dropping a pending lookup or confirmation prevents retired documents from opening
    /// streams or acting on a newly signed-in account.
    async fn while_current(
        &self,
        generation: u64,
        operation: impl Future<Output = Option<String>>,
    ) -> Option<String> {
        let mut snapshot = self.surface.subscribe();
        tokio::select! {
            biased;
            _ = snapshot.wait_for(|current| current.host_generation != generation) => None,
            reply = operation => reply,
        }
    }

    pub async fn dispatch(
        &self,
        port: &dyn BridgePort,
        incoming: Incoming,
    ) -> Result<Option<String>, BridgeError> {
        let Incoming {
            generation,
            frame,
            raw,
        } = incoming;
        if !self.current(generation) {
            return Ok(None);
        }
        match frame {
            BridgeIncoming::AccountRequest {
                request_id,
                passive_sign_in,
            } => {
                let snap = self.surface.snapshot();
                let reply = if passive_sign_in && !snap.presentation.shows_web() {
                    BASE64_STD.encode(encode_bridge_outgoing(&BridgeOutgoing::AccountSignedOut {
                        request_id,
                        service_origin: snap.service_origin,
                    }))
                } else {
                    port.account_request(&raw).await?
                };
                if !self.current(generation) {
                    return Ok(None);
                }
                port.deliver(reply.clone());
                return Ok(Some(reply));
            }
            BridgeIncoming::OpenLivePreview {
                environment_id,
                bot_id,
                attempt_id,
                title,
                wake,
                ..
            } => {
                port.open_preview(Preview {
                    environment_id,
                    bot_id,
                    attempt_id,
                    title,
                    wake,
                });
            }
            BridgeIncoming::OpenTerminalPane {
                environment_id,
                core_id,
                terminal_id,
                peek,
                ..
            } => {
                port.open_terminal(RequestedTerminal {
                    place: environment_id.zip(core_id),
                    terminal_id,
                    peek,
                })
                .await;
            }
            BridgeIncoming::ReportWebRoute {
                request_id,
                tab_id,
                route,
                title,
                peek,
            } => {
                let command = Command::Route {
                    request_id,
                    tab_id,
                    route,
                    title,
                    peek,
                };
                if self.surface.apply_from(generation, command).accepted {
                    port.focus_reported_page().await;
                }
            }
            BridgeIncoming::UpdatePreferences { preferences, .. } => {
                port.update_preferences(preferences).await;
            }
            BridgeIncoming::UpdateShortcuts {
                preferences_json, ..
            } => port.save_shortcuts(preferences_json).await,
            BridgeIncoming::WebSurfaceReady {
                route,
                mounted_tabs,
                ..
            } => {
                if self
                    .surface
                    .apply(Command::Ready {
                        generation,
                        route,
                        mounted_tabs,
                    })
                    .accepted
                {
                    port.sync_visibility();
                    let shortcuts = port.shortcuts();
                    let jwt = port.account_jwt().await;
                    self.surface.apply(Command::Synchronize {
                        generation,
                        shortcuts,
                        jwt,
                    });
                }
            }
            BridgeIncoming::CarrierOpenStream {
                stream_id,
                environment_id,
                priority,
                compressible,
                open_header,
                ..
            } => {
                let open = self.carrier.handle_open_stream(
                    stream_id,
                    environment_id,
                    priority,
                    compressible,
                    open_header,
                );
                return Ok(self.while_current(generation, open).await);
            }
            BridgeIncoming::OwnerAccessAction {
                request_id,
                environment_id,
                action,
            } => {
                let execute =
                    self.carrier
                        .handle_owner_access_action(request_id, environment_id, action);
                return Ok(self
                    .while_current(generation, async { Some(execute.await) })
                    .await);
            }
            BridgeIncoming::ReportExplainerSummary {
                available,
                count,
                has_unread,
                ..
            } => port.explainer_summary(available, count, has_unread),
            BridgeIncoming::SearchEverywhere { query } => port.search_everywhere(query),
            BridgeIncoming::ReportWaitingMentions { waiting } => port.waiting_mentions(waiting),
            BridgeIncoming::ReportUnsyncedChanges {
                changes,
                sync_stopped,
            } => port.unsynced_changes(changes, sync_stopped).await,
            BridgeIncoming::ReportKeptMessages { count } => {
                self.surface
                    .post_from(generation, Command::KeptMessages(count));
            }
            BridgeIncoming::RequestDesktopUpdate => port.request_update().await,
            BridgeIncoming::PaletteSearchResponse { query, items, .. } => {
                port.palette_results(query, items);
            }
            BridgeIncoming::Empty { request_id } => {
                let reply = BASE64_STD.encode(encode_bridge_outgoing(&BridgeOutgoing::Error {
                    request_id,
                    code: "empty_payload".into(),
                    message: "Desktop bridge frame had no payload.".into(),
                }));
                port.deliver(reply.clone());
                return Ok(Some(reply));
            }
            // Only receive() constructs Incoming, after handling ordered frames.
            BridgeIncoming::CarrierStreamFrame { .. }
            | BridgeIncoming::CarrierCloseStream { .. }
            | BridgeIncoming::CarrierResetStream { .. }
            | BridgeIncoming::ReportFindInView { .. }
            | BridgeIncoming::ReportRightPanel { .. } => {}
        }
        Ok(None)
    }
}
