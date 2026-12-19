//! Private anti-corruption layer translating `sigo_protocol::layout::v1` <-> pure domain types
//! over `sigo-environment-client` (ADR-0087 sections 9 & 10).

use std::collections::BTreeMap;

use prost::Message;
use sigo_environment_client::{EnvironmentClient, RpcResponseStreamPort};
use sigo_layout_machine::{
    AgentPreset, CloseDisposition, CreateTerminalPlacement, LayoutIntent, MovePaneZone,
    SplitDirection, TerminalLaunch, VersionedLayoutDocument,
};
use sigo_protocol::layout::v1::{
    AgentPreset as ProtoAgentPreset, AgentPresetLaunch, CloseDisposition as ProtoCloseDisposition,
    ClosePaneIntent, CloseTabIntent, CommandLaunch, CreateTerminalIntent, EditLayoutRequest,
    EditLayoutResponse, LayoutTopicCursor as ProtoCursor, MovePaneIntent, MovePaneTarget,
    MovePaneZone as ProtoMovePaneZone, MoveTabIntent, OpenFilePaneIntent, ReadLayoutRequest,
    ReadLayoutResponse, RenameIntent, RenamePaneIntent, ReorderSpacesIntent, ResizeSplitIntent,
    RestoreClosedIntent, ShellLaunch, SpacePlacement, SplitChildSize as ProtoSplitChildSize,
    SplitCurrentDirectoryPlacement, SplitDirection as ProtoSplitDirection, SplitPaneIntent,
    SplitPlacement, TabCurrentDirectoryPlacement, TabPlacement, TerminalLaunch as ProtoLaunch,
    TerminalPlacement, VersionedLayoutDocument as ProtoVersionedDoc, WatchLayoutRequest,
    WatchLayoutResponse, edit_layout_request, edit_layout_response, layout_service,
    terminal_launch, terminal_placement,
};

use crate::port::{BoxFuture, LayoutTransportPort, LayoutWatchStreamPort};
use crate::types::{
    LayoutClientError, LayoutEditResult, LayoutReadResult, LayoutTopicCursor, LayoutWatchFrame,
    ReleaseFailureInfo, RestoredLocation,
};

/// Production [`LayoutTransportPort`] talking to the Host daemon `LayoutService` over
/// [`EnvironmentClient`].
#[derive(Clone)]
pub struct EnvironmentLayoutTransport {
    env: EnvironmentClient,
}

impl EnvironmentLayoutTransport {
    #[must_use]
    pub fn new(env: EnvironmentClient) -> Self {
        Self { env }
    }
}

impl LayoutTransportPort for EnvironmentLayoutTransport {
    fn read_layout<'a>(
        &'a self,
        core_id: &'a str,
    ) -> BoxFuture<'a, Result<LayoutReadResult, LayoutClientError>> {
        let env = self.env.clone();
        let req = ReadLayoutRequest {
            core_id: core_id.to_owned(),
        };
        Box::pin(async move {
            let bytes = env
                .unary_rpc_bytes(
                    layout_service::methods::READ_LAYOUT,
                    req.encode_to_vec(),
                    true,
                )
                .await?;
            let resp = ReadLayoutResponse::decode(bytes.as_slice())
                .map_err(|err| LayoutClientError::Transport(format!("decode ReadLayout: {err}")))?;
            map_read_response(resp)
        })
    }

    fn edit_layout<'a>(
        &'a self,
        core_id: &'a str,
        version: u64,
        intent: LayoutIntent,
    ) -> BoxFuture<'a, Result<LayoutEditResult, LayoutClientError>> {
        let env = self.env.clone();
        let req = build_edit_request(core_id, version, intent);
        Box::pin(async move {
            // Never auto-replay non-idempotent layout writes on ambiguous disconnect.
            let bytes = env
                .unary_rpc_bytes(
                    layout_service::methods::EDIT_LAYOUT,
                    req.encode_to_vec(),
                    false,
                )
                .await?;
            let resp = EditLayoutResponse::decode(bytes.as_slice())
                .map_err(|err| LayoutClientError::Transport(format!("decode EditLayout: {err}")))?;
            map_edit_response(resp)
        })
    }

    fn watch_layout<'a>(
        &'a self,
        core_ids: Vec<String>,
        resume_cursor: Option<LayoutTopicCursor>,
    ) -> BoxFuture<'a, Result<Box<dyn LayoutWatchStreamPort>, LayoutClientError>> {
        let env = self.env.clone();
        let req = WatchLayoutRequest {
            core_ids,
            resume_cursor: resume_cursor.map(|c| ProtoCursor {
                generation: c.generation,
                seq: c.seq,
            }),
        };
        Box::pin(async move {
            let stream = env
                .open_server_stream_bytes(
                    layout_service::methods::WATCH_LAYOUT,
                    req.encode_to_vec(),
                )
                .await?;
            Ok(Box::new(ProtoWatchStream { stream }) as Box<dyn LayoutWatchStreamPort>)
        })
    }
}

struct ProtoWatchStream {
    stream: Box<dyn RpcResponseStreamPort>,
}

impl LayoutWatchStreamPort for ProtoWatchStream {
    fn next_frame(&mut self) -> BoxFuture<'_, Result<Option<LayoutWatchFrame>, LayoutClientError>> {
        Box::pin(async move {
            let Some(bytes) = self.stream.recv().await? else {
                return Ok(None);
            };
            let msg = WatchLayoutResponse::decode(bytes.as_slice()).map_err(|err| {
                LayoutClientError::Transport(format!("decode WatchLayoutResponse: {err}"))
            })?;
            Ok(Some(map_watch_frame(msg)?))
        })
    }

    fn cancel(&self) {
        self.stream.cancel();
    }
}

fn map_proto_doc(
    doc: Option<ProtoVersionedDoc>,
) -> Result<VersionedLayoutDocument, LayoutClientError> {
    match doc {
        Some(d) => Ok(VersionedLayoutDocument::from_json(
            d.version,
            d.value_json.as_deref(),
        )?),
        None => Ok(VersionedLayoutDocument::empty(0)),
    }
}

fn map_read_response(resp: ReadLayoutResponse) -> Result<LayoutReadResult, LayoutClientError> {
    Ok(LayoutReadResult {
        document: map_proto_doc(resp.snapshot)?,
        places: resp.places.into_iter().collect::<BTreeMap<_, _>>(),
        home: resp.home,
    })
}

fn map_edit_response(resp: EditLayoutResponse) -> Result<LayoutEditResult, LayoutClientError> {
    match resp.result {
        Some(edit_layout_response::Result::Settled(s)) => Ok(LayoutEditResult::Settled {
            document: map_proto_doc(s.snapshot)?,
            obsolete: s.obsolete,
            created_tab_id: s.created_tab_id,
            created_pane_id: s.created_pane_id,
            focused_pane_id: s.focused_pane_id,
            release_failures: s
                .release_failures
                .into_iter()
                .map(|f| ReleaseFailureInfo {
                    terminal_id: f.terminal_id,
                    operation: f.operation,
                    reason: f.reason,
                })
                .collect(),
            restored: s.restored.map(|r| RestoredLocation {
                space_id: r.space_id,
                tab_id: r.tab_id,
                pane_id: r.pane_id,
                moved: r.moved,
                already_open: r.already_open,
                exited: r.exited,
            }),
            needs_confirmation: s.needs_confirmation,
        }),
        Some(edit_layout_response::Result::Conflict(c)) => Ok(LayoutEditResult::Conflict {
            latest: map_proto_doc(c.snapshot)?,
        }),
        Some(edit_layout_response::Result::Rejected(r)) => {
            Ok(LayoutEditResult::Rejected { code: r.code })
        }
        None => Err(LayoutClientError::Transport(String::from(
            "EditLayout returned empty result",
        ))),
    }
}

fn map_watch_frame(msg: WatchLayoutResponse) -> Result<LayoutWatchFrame, LayoutClientError> {
    let document = match msg.snapshot {
        Some(snap) => Some(map_proto_doc(Some(snap))?),
        None => None,
    };
    let cursor = msg
        .cursor
        .or_else(|| msg.caught_up.as_ref().and_then(|c| c.cursor.clone()))
        .map(|c| LayoutTopicCursor {
            generation: c.generation,
            seq: c.seq,
        });
    let patch_json = msg.patch.map(|p| p.patch_json);
    Ok(LayoutWatchFrame {
        core_id: msg.core_id,
        document,
        places: msg.places.into_iter().collect::<BTreeMap<_, _>>(),
        home: msg.home,
        cursor,
        caught_up: msg.caught_up.is_some(),
        patch_json,
    })
}

fn to_proto_direction(dir: SplitDirection) -> i32 {
    match dir {
        SplitDirection::Right => ProtoSplitDirection::Right as i32,
        SplitDirection::Down => ProtoSplitDirection::Down as i32,
        SplitDirection::Left => ProtoSplitDirection::Left as i32,
        SplitDirection::Up => ProtoSplitDirection::Up as i32,
    }
}

fn to_proto_disposition(disp: CloseDisposition) -> i32 {
    match disp {
        CloseDisposition::Keep => ProtoCloseDisposition::Keep as i32,
        CloseDisposition::End => ProtoCloseDisposition::End as i32,
        CloseDisposition::EndIfIdle => ProtoCloseDisposition::EndIfIdle as i32,
    }
}

fn to_proto_zone(zone: MovePaneZone) -> i32 {
    match zone {
        MovePaneZone::Center => ProtoMovePaneZone::Center as i32,
        MovePaneZone::Left => ProtoMovePaneZone::Left as i32,
        MovePaneZone::Right => ProtoMovePaneZone::Right as i32,
        MovePaneZone::Top => ProtoMovePaneZone::Top as i32,
        MovePaneZone::Bottom => ProtoMovePaneZone::Bottom as i32,
    }
}

fn build_edit_request(core_id: &str, version: u64, intent: LayoutIntent) -> EditLayoutRequest {
    let proto_intent = match intent {
        LayoutIntent::CreateTerminal {
            id,
            placement,
            run,
            name,
        } => {
            let placement = TerminalPlacement {
                kind: Some(match placement {
                    CreateTerminalPlacement::Space { name, folder } => {
                        terminal_placement::Kind::Space(SpacePlacement { name, folder })
                    }
                    CreateTerminalPlacement::Tab { space_id } => {
                        terminal_placement::Kind::Tab(TabPlacement { space_id })
                    }
                    CreateTerminalPlacement::TabCurrentDirectory { space_id, terminal } => {
                        terminal_placement::Kind::TabCurrentDirectory(
                            TabCurrentDirectoryPlacement { space_id, terminal },
                        )
                    }
                    CreateTerminalPlacement::Split {
                        space_id,
                        tab_id,
                        pane_id,
                        direction,
                    } => terminal_placement::Kind::Split(SplitPlacement {
                        space_id,
                        tab_id,
                        pane_id,
                        direction: to_proto_direction(direction),
                    }),
                    CreateTerminalPlacement::SplitCurrentDirectory {
                        space_id,
                        tab_id,
                        pane_id,
                        direction,
                        terminal,
                    } => terminal_placement::Kind::SplitCurrentDirectory(
                        SplitCurrentDirectoryPlacement {
                            space_id,
                            tab_id,
                            pane_id,
                            direction: to_proto_direction(direction),
                            terminal,
                        },
                    ),
                }),
            };
            let run = ProtoLaunch {
                kind: Some(match run {
                    TerminalLaunch::Shell => terminal_launch::Kind::Shell(ShellLaunch {}),
                    TerminalLaunch::Command { command } => {
                        terminal_launch::Kind::Command(CommandLaunch { command })
                    }
                    TerminalLaunch::AgentPreset { preset } => {
                        let proto_preset = match preset {
                            AgentPreset::Claude => ProtoAgentPreset::Claude as i32,
                            AgentPreset::Codex => ProtoAgentPreset::Codex as i32,
                            AgentPreset::OpenCode => ProtoAgentPreset::Opencode as i32,
                            AgentPreset::Antigravity => ProtoAgentPreset::Antigravity as i32,
                        };
                        terminal_launch::Kind::AgentPreset(AgentPresetLaunch {
                            preset: proto_preset,
                        })
                    }
                }),
            };
            edit_layout_request::Intent::CreateTerminal(CreateTerminalIntent {
                id,
                placement: Some(placement),
                run: Some(run),
                worktree: None,
                new_worktree: None,
                name,
            })
        }
        LayoutIntent::SplitPane {
            id,
            space_id,
            tab_id,
            pane_id,
            terminal,
            direction,
            ..
        } => edit_layout_request::Intent::SplitPane(SplitPaneIntent {
            id,
            space_id,
            tab_id,
            pane_id,
            terminal,
            direction: to_proto_direction(direction),
        }),
        LayoutIntent::OpenFilePane {
            id,
            space_id,
            tab_id,
            pane_id,
            path,
            direction,
        } => edit_layout_request::Intent::OpenFilePane(OpenFilePaneIntent {
            id,
            space_id,
            tab_id,
            pane_id,
            path,
            direction: to_proto_direction(direction),
        }),
        LayoutIntent::ClosePane {
            space_id,
            tab_id,
            pane_id,
            disposition,
        } => edit_layout_request::Intent::ClosePane(ClosePaneIntent {
            space_id,
            tab_id,
            pane_id,
            disposition: to_proto_disposition(disposition),
        }),
        LayoutIntent::CloseTab {
            space_id,
            tab_id,
            disposition,
        } => edit_layout_request::Intent::CloseTab(CloseTabIntent {
            space_id,
            tab_id,
            disposition: to_proto_disposition(disposition),
        }),
        LayoutIntent::Rename {
            space_id,
            tab_id,
            name,
        } => edit_layout_request::Intent::Rename(RenameIntent {
            space_id,
            tab_id,
            name,
        }),
        LayoutIntent::RenamePane {
            space_id,
            tab_id,
            pane_id,
            name,
        } => edit_layout_request::Intent::RenamePane(RenamePaneIntent {
            space_id,
            tab_id,
            pane_id,
            name,
        }),
        LayoutIntent::MoveTab {
            space_id,
            tab_id,
            index,
        } => edit_layout_request::Intent::MoveTab(MoveTabIntent {
            space_id,
            tab_id,
            index: index as u32,
        }),
        LayoutIntent::ResizeSplit {
            space_id,
            tab_id,
            split_id,
            sizes,
        } => edit_layout_request::Intent::ResizeSplit(ResizeSplitIntent {
            space_id,
            tab_id,
            split_id,
            sizes: sizes
                .into_iter()
                .map(|s| ProtoSplitChildSize {
                    id: s.id,
                    weight: s.weight,
                })
                .collect(),
        }),
        LayoutIntent::ReorderSpaces { order } => {
            edit_layout_request::Intent::ReorderSpaces(ReorderSpacesIntent { order })
        }
        LayoutIntent::MovePane {
            id,
            space_id,
            tab_id,
            pane_id,
            target,
        } => edit_layout_request::Intent::MovePane(MovePaneIntent {
            id,
            space_id,
            tab_id,
            pane_id,
            target: Some(MovePaneTarget {
                pane_id: target.pane_id,
                zone: to_proto_zone(target.zone),
            }),
        }),
        LayoutIntent::RestoreClosed { entry } => {
            edit_layout_request::Intent::RestoreClosed(RestoreClosedIntent {
                id: entry.id,
                closed_space_json: entry.closed_space_json,
                pane_id: entry.pane_id,
                space_index: entry.space_index as u32,
                tab_index: entry.tab_index as u32,
                shared_terminals: entry.shared_terminals,
            })
        }
    };
    EditLayoutRequest {
        core_id: core_id.to_owned(),
        version,
        intent: Some(proto_intent),
    }
}
