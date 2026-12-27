//! Terminal commands are gated during an atomic switch to another Computer.

use super::{ComputerError, ComputersManager, DEFAULT_IMAGE_PASTE_TIMEOUT};
use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64_STD};
use sigo_environment_client::{CreateTerminalSpec, LayoutEditOutcome};
use sigo_terminal_client::{
    KeyAction, KeyInput, KeyMods, OptionAsAlt, PasteResult, TerminalImageType, TerminalPane, keys,
};
use sigo_types::id::{CoreId, EnvironmentId, PaneId, SpaceId};
use std::sync::Arc;

pub struct NewTerminal {
    pub space_id: Option<SpaceId>,
    pub space_name: Option<String>,
    pub folder: Option<String>,
    pub worktree: Option<String>,
    pub command: Option<String>,
    pub name: Option<String>,
}

impl ComputersManager {
    pub fn pane(
        &self,
        environment_id: &EnvironmentId,
        pane_id: &PaneId,
    ) -> Result<Arc<TerminalPane>, ComputerError> {
        self.state()
            .computers
            .get(environment_id)
            .and_then(|entry| entry.connection.pane(pane_id))
            .ok_or_else(|| ComputerError::PaneNotFound(format!("{environment_id}/{pane_id}")))
    }

    fn pane_for_input(
        &self,
        environment_id: &EnvironmentId,
        pane_id: &PaneId,
    ) -> Result<Arc<TerminalPane>, ComputerError> {
        let state = self.state();
        if state.opening.is_some() {
            return Err(ComputerError::InvalidIntent(
                "input gated while opening target computer".to_owned(),
            ));
        }
        state
            .computers
            .get(environment_id)
            .and_then(|entry| entry.connection.pane(pane_id))
            .ok_or_else(|| ComputerError::PaneNotFound(format!("{environment_id}/{pane_id}")))
    }

    /// Sends text input to a mounted Computer pane (gated while an atomic switch is opening).
    pub fn send_pane_input(
        &self,
        environment_id: &EnvironmentId,
        pane_id: &PaneId,
        text: &str,
    ) -> Result<usize, ComputerError> {
        let pane = self.pane_for_input(environment_id, pane_id)?;
        Ok(pane.send_text(text))
    }

    /// Encodes and sends a keyboard event to a mounted Computer pane (taking control if Observing).
    pub fn send_pane_key(
        &self,
        environment_id: &EnvironmentId,
        pane_id: &PaneId,
        code: &str,
        text: Option<&str>,
        mods: Option<u16>,
    ) -> Result<usize, ComputerError> {
        let pane = self.pane_for_input(environment_id, pane_id)?;
        let (key, unshifted) = keys::from_w3c_code(code);
        let text_ref = text.unwrap_or("");
        let key_mods = KeyMods::from_bits(mods.unwrap_or(0));
        Ok(pane.send_key(
            &KeyInput {
                action: KeyAction::Press,
                key,
                mods: key_mods,
                consumed_mods: KeyMods::NONE,
                composing: false,
                text: text_ref,
                unshifted_codepoint: unshifted,
            },
            OptionAsAlt::True,
        ))
    }

    /// Uploads a base64-encoded image over the Relay / local rev-7 records stream (`DP-090`).
    pub async fn paste_pane_image(
        &self,
        environment_id: &EnvironmentId,
        pane_id: &PaneId,
        mime_type: &str,
        data_base64: &str,
        bracketed: bool,
    ) -> Result<PasteResult, ComputerError> {
        let pane = self.pane_for_input(environment_id, pane_id)?;
        let image_type = match mime_type {
            "image/png" => TerminalImageType::Png,
            "image/jpeg" => TerminalImageType::Jpeg,
            "image/gif" => TerminalImageType::Gif,
            "image/webp" => TerminalImageType::Webp,
            other => {
                return Err(ComputerError::InvalidIntent(format!(
                    "unsupported image MIME type: {other}"
                )));
            }
        };
        let bytes = BASE64_STD
            .decode(data_base64)
            .map_err(|err| ComputerError::InvalidIntent(format!("invalid base64 image: {err}")))?;
        let outcome = pane
            .paste_image(image_type, bytes, bracketed, DEFAULT_IMAGE_PASTE_TIMEOUT)
            .await?;
        Ok(outcome)
    }

    /// Creates a new Space or terminal tab on the target Computer (DP-034).
    pub async fn create_terminal_on_computer(
        &self,
        environment_id: &EnvironmentId,
        core_id: Option<CoreId>,
        request: NewTerminal,
    ) -> Result<(CoreId, LayoutEditOutcome), ComputerError> {
        let client = self.require_writable_computer(environment_id)?;
        let catalog = client.get_catalog().await?;
        let target = match core_id {
            Some(ref cid) => catalog.targets.iter().find(|t| &t.id == cid),
            None => catalog
                .targets
                .iter()
                .find(|t| t.status == "ready")
                .or_else(|| catalog.targets.first()),
        }
        .ok_or_else(|| ComputerError::Workbench(format!("no ready core on {environment_id}")))?;
        let resolved_core_id = target.id.clone();

        let layout = client.read_layout(&resolved_core_id).await?;
        let spec = CreateTerminalSpec {
            intent_id: uuid::Uuid::new_v4().to_string().parse().map_err(|_| {
                ComputerError::InvalidIntent("Try creating the terminal again.".into())
            })?,
            space_name: request.space_name,
            folder: request.folder,
            tab_space_id: request.space_id,
            worktree: request.worktree,
            command: request.command,
            name: request.name,
        };
        let outcome = client
            .create_terminal(&resolved_core_id, layout.version, spec)
            .await?;

        self.refresh_remote_metadata(environment_id, &client).await;

        Ok((resolved_core_id, outcome))
    }

    /// Renames an existing Space on `environment_id`'s core (`DP-034`).
    pub async fn rename_space_on_computer(
        &self,
        environment_id: &EnvironmentId,
        core_id: Option<CoreId>,
        space_id: &SpaceId,
        name: &str,
    ) -> Result<LayoutEditOutcome, ComputerError> {
        let client = self.require_writable_computer(environment_id)?;
        let catalog = client.get_catalog().await?;
        let resolved_core_id = match core_id {
            Some(cid) => cid,
            None => catalog
                .targets
                .iter()
                .find(|t| t.spaces.iter().any(|s| &s.id == space_id))
                .or_else(|| catalog.targets.first())
                .map(|t| t.id.clone())
                .ok_or_else(|| {
                    ComputerError::Workbench(format!("no core found on {environment_id}"))
                })?,
        };
        let layout = client.read_layout(&resolved_core_id).await?;
        let outcome = client
            .rename_space(&resolved_core_id, layout.version, space_id, name)
            .await?;
        self.refresh_remote_metadata(environment_id, &client).await;

        Ok(outcome)
    }
}
