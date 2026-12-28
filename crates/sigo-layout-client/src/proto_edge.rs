//! Private anti-corruption layer translating `sigo_protocol::layout::v1` <-> pure domain types
//! over `sigo-environment-client` (ADR-0087 sections 9 & 10).

use prost::Message;
use sigo_environment_client::{
    ChannelError, EnvironmentClient, EnvironmentClientError, RpcResponseStreamPort,
};
use sigo_layout_machine::{
    AgentPreset, CloseDisposition, CreateTerminalPlacement, LayoutIntent, MovePaneZone,
    SplitDirection, TerminalLaunch, VersionedLayoutDocument, layout_ids,
};
use sigo_protocol::layout::v1::{
    AgentPreset as ProtoAgentPreset, AgentPresetLaunch, CloseDisposition as ProtoCloseDisposition,
    ClosePaneIntent, CloseTabIntent, CollapseFinishedShellIntent, CommandLaunch,
    CreateTerminalIntent, EditLayoutRequest, EditLayoutResponse, LayoutTopicCursor as ProtoCursor,
    MovePaneIntent, MovePaneTarget, MovePaneZone as ProtoMovePaneZone, MoveTabIntent,
    NewWorktree as ProtoNewWorktree, OpenFilePaneIntent, ReadLayoutRequest, ReadLayoutResponse,
    RenameIntent, RenamePaneIntent, ReorderSpacesIntent, ResizeSplitIntent, RestoreClosedIntent,
    ShellLaunch, SpacePlacement, SplitChildSize as ProtoSplitChildSize,
    SplitCurrentDirectoryPlacement, SplitDirection as ProtoSplitDirection, SplitPaneIntent,
    SplitPlacement, TabCurrentDirectoryPlacement, TabPlacement, TerminalLaunch as ProtoLaunch,
    TerminalPlacement, VersionedLayoutDocument as ProtoVersionedDoc, WatchLayoutRequest,
    WatchLayoutResponse, edit_layout_request, edit_layout_response, layout_service,
    terminal_launch, terminal_placement,
};
use sigo_types::BoxFuture;
use sigo_types::id::{CoreId, LayoutIntentId, PaneId, SpaceId, TabId, TerminalId};

use sigo_types::error::codes;

use crate::port::{LayoutTransportPort, LayoutWatchStreamPort};
use crate::types::{
    LayoutClientError, LayoutEditResult, LayoutReadResult, LayoutTopicCursor, LayoutTransportError,
    LayoutWatchFrame, ReleaseFailureInfo, RestoredLocation, parse_repositories_json,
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

    fn read_layout_with_create(
        &self,
        core_id: &CoreId,
        create_operation_id: Option<LayoutIntentId>,
    ) -> BoxFuture<'static, Result<LayoutReadResult, LayoutClientError>> {
        let env = self.env.clone();
        let req = ReadLayoutRequest {
            core_id: core_id.to_string(),
            create_operation_id: create_operation_id.map(LayoutIntentId::into_inner),
        };
        Box::pin(async move {
            let bytes = env
                .unary_rpc_bytes(
                    layout_service::methods::READ_LAYOUT,
                    req.encode_to_vec(),
                    true,
                )
                .await?;
            let resp = ReadLayoutResponse::decode(bytes.as_slice()).map_err(|err| {
                LayoutClientError::Transport(LayoutTransportError::Decode {
                    method: "ReadLayout",
                    source: err,
                })
            })?;
            map_read_response(resp)
        })
    }
}

impl LayoutTransportPort for EnvironmentLayoutTransport {
    fn read_layout<'a>(
        &'a self,
        core_id: &'a CoreId,
    ) -> BoxFuture<'a, Result<LayoutReadResult, LayoutClientError>> {
        self.read_layout_with_create(core_id, None)
    }

    fn read_create_placement<'a>(
        &'a self,
        core_id: &'a CoreId,
        operation_id: &'a LayoutIntentId,
    ) -> BoxFuture<'a, Result<LayoutReadResult, LayoutClientError>> {
        self.read_layout_with_create(core_id, Some(operation_id.to_owned()))
    }

    fn edit_layout<'a>(
        &'a self,
        core_id: &'a CoreId,
        version: u64,
        intent: LayoutIntent,
    ) -> BoxFuture<'a, Result<LayoutEditResult, LayoutClientError>> {
        let env = self.env.clone();
        let create_pane_id = match &intent {
            LayoutIntent::CreateTerminal { id, .. } => layout_ids(id).map(|ids| ids.pane_id),
            _ => None,
        };
        if matches!(intent, LayoutIntent::CreateTerminal { .. }) && create_pane_id.is_none() {
            return Box::pin(async {
                Err(LayoutClientError::Rejected {
                    code: codes::INVALID_REQUEST.to_owned(),
                })
            });
        }
        let req = build_edit_request(core_id, version, intent);
        Box::pin(async move {
            // Never auto-replay non-idempotent layout writes on ambiguous disconnect.
            let bytes = env
                .unary_rpc_bytes(
                    layout_service::methods::EDIT_LAYOUT,
                    req.encode_to_vec(),
                    false,
                )
                .await;
            decode_edit_reply(bytes, create_pane_id.as_ref())
        })
    }

    fn watch_layout(
        &self,
        core_ids: Vec<CoreId>,
        resume_cursor: Option<LayoutTopicCursor>,
    ) -> BoxFuture<'_, Result<Box<dyn LayoutWatchStreamPort>, LayoutClientError>> {
        let env = self.env.clone();
        let req = WatchLayoutRequest {
            core_ids: core_ids.into_iter().map(CoreId::into_inner).collect(),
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
            Ok::<Box<dyn LayoutWatchStreamPort>, _>(Box::new(ProtoWatchStream { stream }))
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
                LayoutClientError::Transport(LayoutTransportError::Decode {
                    method: "WatchLayoutResponse",
                    source: err,
                })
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
        verified_create_placement: resp
            .verified_create_placement
            .map(|proof| -> Result<_, LayoutClientError> {
                Ok(crate::VerifiedCreatePlacement {
                    operation_id: proof.operation_id.parse()?,
                    pane_id: proof.pane_id.parse()?,
                    terminal_id: proof.terminal_id.parse()?,
                })
            })
            .transpose()?,
        document: map_proto_doc(resp.snapshot)?,
        places: resp
            .places
            .into_iter()
            .map(|(key, value)| Ok((key.parse()?, value)))
            .collect::<Result<_, LayoutClientError>>()?,
        home: resp.home,
        pending_repositories: resp
            .pending_repositories
            .into_iter()
            .map(|id| id.parse())
            .collect::<Result<_, _>>()?,
        repositories: parse_repositories_json(resp.repositories_json),
    })
}

fn decode_edit_reply(
    bytes: Result<Vec<u8>, EnvironmentClientError>,
    create_pane_id: Option<&PaneId>,
) -> Result<LayoutEditResult, LayoutClientError> {
    let bytes = bytes.map_err(|err| {
        // Neither error tells an unsent request from a lost reply.
        let unanswered = match &err {
            EnvironmentClientError::Channel(err) => matches!(err, ChannelError::Lost(_)),
            EnvironmentClientError::Call(call) => call.is_unanswered(),
            EnvironmentClientError::Closed => false,
        };
        if create_pane_id.is_some() && unanswered {
            return create_reply_unknown();
        }
        err.into()
    })?;
    let decoded = (|| {
        let response = EditLayoutResponse::decode(bytes.as_slice()).map_err(|err| {
            LayoutClientError::Transport(LayoutTransportError::Decode {
                method: "EditLayout",
                source: err,
            })
        })?;
        if let Some(expected) = create_pane_id {
            let unproven_create = match &response.result {
                Some(edit_layout_response::Result::TerminalCreated(created)) => {
                    created.pane_id != expected.as_str()
                }
                Some(edit_layout_response::Result::Settled(settled)) => {
                    settled.created_pane_id.is_some() || settled.created_tab_id.is_some()
                }
                _ => false,
            };
            if unproven_create {
                return Err(LayoutClientError::Transport(
                    LayoutTransportError::InvalidResponse(
                        "EditLayout returned a different terminal creation",
                    ),
                ));
            }
        }
        map_edit_response(response)
    })();
    if create_pane_id.is_some() {
        return decoded.map_err(|_| create_reply_unknown());
    }
    decoded
}

fn create_reply_unknown() -> LayoutClientError {
    LayoutClientError::Domain {
        code: codes::OUTCOME_UNKNOWN.to_owned(),
        message: "Terminal creation is unconfirmed. Check the layout and terminal list for the original terminal."
            .to_owned(),
    }
}

fn map_edit_response(resp: EditLayoutResponse) -> Result<LayoutEditResult, LayoutClientError> {
    match resp.result {
        Some(edit_layout_response::Result::Settled(s)) => Ok(LayoutEditResult::Settled {
            document: map_proto_doc(s.snapshot)?,
            obsolete: s.obsolete,
            created_tab_id: s.created_tab_id.map(|id| id.parse()).transpose()?,
            created_pane_id: s.created_pane_id.map(|id| id.parse()).transpose()?,
            focused_pane_id: s.focused_pane_id.map(|id| id.parse()).transpose()?,
            release_failures: s
                .release_failures
                .into_iter()
                .map(|f| -> Result<_, LayoutClientError> {
                    Ok(ReleaseFailureInfo {
                        terminal_id: f.terminal_id.parse()?,
                        operation: f.operation,
                        reason: f.reason,
                    })
                })
                .collect::<Result<_, _>>()?,
            restored: s
                .restored
                .map(|r| -> Result<_, LayoutClientError> {
                    Ok(RestoredLocation {
                        space_id: r.space_id.parse()?,
                        tab_id: r.tab_id.parse()?,
                        pane_id: r.pane_id.parse()?,
                        moved: r.moved,
                        already_open: r.already_open,
                        exited: r.exited,
                    })
                })
                .transpose()?,
            needs_confirmation: s.needs_confirmation,
        }),
        Some(edit_layout_response::Result::TerminalCreated(created)) => {
            let document = map_proto_doc(created.snapshot)?;
            let pane_id: PaneId = created.pane_id.parse()?;
            let tab_id: TabId = created.tab_id.parse()?;
            let space_id: SpaceId = created.space_id.parse()?;
            let valid_position =
                document
                    .model
                    .locate_pane(&pane_id)
                    .is_some_and(|(space, tab, pane)| {
                        space.id == space_id && tab.id == tab_id && pane.terminal_id().is_some()
                    });
            if !valid_position {
                return Err(LayoutClientError::Transport(
                    LayoutTransportError::InvalidResponse(
                        "EditLayout returned a terminal position missing from its snapshot",
                    ),
                ));
            }
            Ok(LayoutEditResult::Settled {
                document,
                obsolete: false,
                created_tab_id: created.tab_created.then_some(tab_id),
                created_pane_id: Some(pane_id),
                focused_pane_id: None,
                release_failures: Vec::new(),
                restored: None,
                needs_confirmation: false,
            })
        }
        Some(edit_layout_response::Result::Conflict(c)) => Ok(LayoutEditResult::Conflict {
            latest: map_proto_doc(c.snapshot)?,
        }),
        Some(edit_layout_response::Result::Rejected(r)) => {
            Ok(LayoutEditResult::Rejected { code: r.code })
        }
        None => Err(LayoutClientError::Transport(
            LayoutTransportError::InvalidResponse("EditLayout returned empty result"),
        )),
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
        core_id: (!msg.core_id.is_empty())
            .then(|| msg.core_id.parse())
            .transpose()?,
        document,
        places: msg
            .places
            .into_iter()
            .map(|(key, value)| Ok((key.parse()?, value)))
            .collect::<Result<_, LayoutClientError>>()?,
        home: msg.home,
        pending_repositories: msg
            .pending_repositories
            .into_iter()
            .map(|id| id.parse())
            .collect::<Result<_, _>>()?,
        repositories: parse_repositories_json(msg.repositories_json),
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

fn build_edit_request(core_id: &CoreId, version: u64, intent: LayoutIntent) -> EditLayoutRequest {
    let proto_intent = match intent {
        LayoutIntent::CreateTerminal {
            id,
            placement,
            run,
            worktree,
            new_worktree,
            name,
        } => {
            let placement = TerminalPlacement {
                kind: Some(match placement {
                    CreateTerminalPlacement::Space { name, folder } => {
                        terminal_placement::Kind::Space(SpacePlacement { name, folder })
                    }
                    CreateTerminalPlacement::Tab { space_id } => {
                        terminal_placement::Kind::Tab(TabPlacement {
                            space_id: space_id.into_inner(),
                        })
                    }
                    CreateTerminalPlacement::TabCurrentDirectory { space_id, terminal } => {
                        terminal_placement::Kind::TabCurrentDirectory(
                            TabCurrentDirectoryPlacement {
                                space_id: space_id.into_inner(),
                                terminal: terminal.map(TerminalId::into_inner),
                            },
                        )
                    }
                    CreateTerminalPlacement::Split {
                        space_id,
                        tab_id,
                        pane_id,
                        direction,
                    } => terminal_placement::Kind::Split(SplitPlacement {
                        space_id: space_id.into_inner(),
                        tab_id: tab_id.into_inner(),
                        pane_id: pane_id.into_inner(),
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
                            space_id: space_id.into_inner(),
                            tab_id: tab_id.into_inner(),
                            pane_id: pane_id.into_inner(),
                            direction: to_proto_direction(direction),
                            terminal: terminal.map(TerminalId::into_inner),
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
                    TerminalLaunch::AgentPreset { preset, prompt } => {
                        let proto_preset = match preset {
                            AgentPreset::Claude => ProtoAgentPreset::Claude as i32,
                            AgentPreset::Codex => ProtoAgentPreset::Codex as i32,
                            AgentPreset::OpenCode => ProtoAgentPreset::Opencode as i32,
                            AgentPreset::Antigravity => ProtoAgentPreset::Antigravity as i32,
                            AgentPreset::Pi => ProtoAgentPreset::Pi as i32,
                        };
                        terminal_launch::Kind::AgentPreset(AgentPresetLaunch {
                            preset: proto_preset,
                            prompt,
                        })
                    }
                }),
            };
            edit_layout_request::Intent::CreateTerminal(CreateTerminalIntent {
                id: id.into_inner(),
                placement: Some(placement),
                run: Some(run),
                worktree,
                new_worktree: new_worktree.map(|wt| ProtoNewWorktree {
                    name: wt.name,
                    branch: wt.branch,
                }),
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
            id: id.into_inner(),
            space_id: space_id.into_inner(),
            tab_id: tab_id.into_inner(),
            pane_id: pane_id.into_inner(),
            terminal: terminal.into_inner(),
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
            id: id.into_inner(),
            space_id: space_id.into_inner(),
            tab_id: tab_id.into_inner(),
            pane_id: pane_id.into_inner(),
            path,
            direction: to_proto_direction(direction),
        }),
        LayoutIntent::ClosePane {
            space_id,
            tab_id,
            pane_id,
            disposition,
        } => edit_layout_request::Intent::ClosePane(ClosePaneIntent {
            space_id: space_id.into_inner(),
            tab_id: tab_id.into_inner(),
            pane_id: pane_id.into_inner(),
            disposition: to_proto_disposition(disposition),
        }),
        LayoutIntent::CollapseFinishedShell {
            space_id,
            tab_id,
            pane_id,
            terminal,
            created_ms,
            finished_ms,
        } => edit_layout_request::Intent::CollapseFinishedShell(CollapseFinishedShellIntent {
            space_id: space_id.into_inner(),
            tab_id: tab_id.into_inner(),
            pane_id: pane_id.into_inner(),
            terminal: terminal.into_inner(),
            created_ms,
            finished_ms,
        }),
        LayoutIntent::CloseTab {
            space_id,
            tab_id,
            disposition,
        } => edit_layout_request::Intent::CloseTab(CloseTabIntent {
            space_id: space_id.into_inner(),
            tab_id: tab_id.into_inner(),
            disposition: to_proto_disposition(disposition),
        }),
        LayoutIntent::Rename {
            space_id,
            tab_id,
            name,
        } => edit_layout_request::Intent::Rename(RenameIntent {
            space_id: space_id.into_inner(),
            tab_id: tab_id.map(TabId::into_inner),
            name,
        }),
        LayoutIntent::RenamePane {
            space_id,
            tab_id,
            pane_id,
            name,
        } => edit_layout_request::Intent::RenamePane(RenamePaneIntent {
            space_id: space_id.into_inner(),
            tab_id: tab_id.into_inner(),
            pane_id: pane_id.into_inner(),
            name,
        }),
        LayoutIntent::MoveTab {
            space_id,
            tab_id,
            index,
        } => edit_layout_request::Intent::MoveTab(MoveTabIntent {
            space_id: space_id.into_inner(),
            tab_id: tab_id.into_inner(),
            index: u32::try_from(index).unwrap_or(u32::MAX),
        }),
        LayoutIntent::ResizeSplit {
            space_id,
            tab_id,
            split_id,
            sizes,
        } => edit_layout_request::Intent::ResizeSplit(ResizeSplitIntent {
            space_id: space_id.into_inner(),
            tab_id: tab_id.into_inner(),
            split_id: split_id.into_inner(),
            sizes: sizes
                .into_iter()
                .map(|s| ProtoSplitChildSize {
                    id: s.id.into_inner(),
                    weight: s.weight,
                })
                .collect(),
        }),
        LayoutIntent::ReorderSpaces { order } => {
            edit_layout_request::Intent::ReorderSpaces(ReorderSpacesIntent {
                order: order.into_iter().map(SpaceId::into_inner).collect(),
            })
        }
        LayoutIntent::MovePane {
            id,
            space_id,
            tab_id,
            pane_id,
            target,
        } => edit_layout_request::Intent::MovePane(MovePaneIntent {
            id: id.map(LayoutIntentId::into_inner),
            space_id: space_id.into_inner(),
            tab_id: tab_id.into_inner(),
            pane_id: pane_id.into_inner(),
            target: Some(MovePaneTarget {
                pane_id: target.pane_id.into_inner(),
                zone: to_proto_zone(target.zone),
            }),
        }),
        LayoutIntent::RestoreClosed { entry } => {
            edit_layout_request::Intent::RestoreClosed(RestoreClosedIntent {
                id: entry.id.into_inner(),
                closed_space_json: entry.closed_space_json,
                pane_id: entry.pane_id.map(PaneId::into_inner),
                space_index: u32::try_from(entry.space_index).unwrap_or(u32::MAX),
                tab_index: u32::try_from(entry.tab_index).unwrap_or(u32::MAX),
                shared_terminals: entry
                    .shared_terminals
                    .into_iter()
                    .map(TerminalId::into_inner)
                    .collect(),
            })
        }
    };
    EditLayoutRequest {
        core_id: core_id.to_string(),
        version,
        intent: Some(proto_intent),
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use sigo_environment_client::{CallError, ErrorKind};
    use sigo_layout_machine::NewWorktreeSpec;

    use super::*;

    #[test]
    fn lost_or_invalid_create_reply_has_unknown_outcome() {
        for reply in [
            Err(EnvironmentClientError::Channel(ChannelError::Lost(
                "channel closed".into(),
            ))),
            Err(CallError::unanswered("stream reset").into()),
            Err(CallError::deadline().into()),
            Ok(vec![0xff]),
            Ok(EditLayoutResponse { result: None }.encode_to_vec()),
            Ok(EditLayoutResponse {
                result: Some(edit_layout_response::Result::TerminalCreated(
                    sigo_protocol::layout::v1::LayoutTerminalCreated {
                        pane_id: "p-other".into(),
                        ..Default::default()
                    },
                )),
            }
            .encode_to_vec()),
        ] {
            assert!(matches!(
                decode_edit_reply(reply, Some(&PaneId::from_static("p-original"))),
                Err(LayoutClientError::Domain { code, .. }) if code == codes::OUTCOME_UNKNOWN
            ));
        }
        assert!(matches!(
            decode_edit_reply(
                Err(EnvironmentClientError::Call(CallError::domain(ErrorKind::Unavailable, codes::CORE_UNAVAILABLE.to_owned(), "Computer unavailable"))),
                Some(&PaneId::from_static("p-original")),
            ),
            Err(LayoutClientError::Domain { code, .. }) if code == codes::CORE_UNAVAILABLE
        ));
        assert!(matches!(
            decode_edit_reply(
                Err(EnvironmentClientError::Channel(ChannelError::Lost(
                    "channel closed".into()
                ))),
                None,
            ),
            Err(LayoutClientError::Transport(_))
        ));
    }

    #[test]
    fn maps_read_and_watch_repositories_and_skips_malformed_entries() {
        let valid_json = serde_json::json!({
            "commonDir": "/Users/dev/sigo/.git",
            "branch": "main",
            "head": "abc1234",
            "behind": 0,
            "worktrees": [
                { "path": "/Users/dev/sigo", "branch": "main", "head": "abc1234" },
                { "path": "/Users/dev/sigo/.worktrees/feat", "branch": "feat/x", "head": "def5678" }
            ],
            "checkout": {
                "path": "/Users/dev/sigo/.worktrees/feat",
                "branch": "feat/x",
                "head": "def5678",
                "behind": 2,
                "linked": true
            }
        })
        .to_string();

        let mut repos = HashMap::new();
        repos.insert(String::from("sp-1"), valid_json);
        repos.insert(String::from("sp-bad"), String::from("{not-valid-json"));

        let read_resp = ReadLayoutResponse {
            snapshot: None,
            places: HashMap::from([(
                String::from("sp-1"),
                String::from("/Users/dev/sigo/.worktrees/feat"),
            )]),
            home: Some(String::from("/Users/dev")),
            pending_repositories: vec![String::from("sp-2")],
            repositories_json: repos.clone(),
            verified_create_placement: None,
        };
        let mapped = map_read_response(read_resp).expect("map read response");
        assert_eq!(
            mapped.pending_repositories,
            vec![SpaceId::from_static("sp-2")]
        );
        assert_eq!(mapped.repositories.len(), 1);
        let repo = mapped.repositories.get("sp-1").expect("sp-1 repo decoded");
        assert_eq!(repo.common_dir, "/Users/dev/sigo/.git");
        assert_eq!(repo.branch.as_deref(), Some("main"));
        assert_eq!(repo.head.as_deref(), Some("abc1234"));
        assert_eq!(repo.behind, Some(0));
        assert_eq!(repo.worktrees.len(), 2);
        assert!(repo.checkout.linked);
        assert_eq!(repo.checkout.branch.as_deref(), Some("feat/x"));
        assert_eq!(repo.checkout.behind, Some(2));

        let watch_resp = WatchLayoutResponse {
            core_id: String::from("core-1"),
            snapshot: None,
            places: HashMap::new(),
            home: Some(String::from("/Users/dev")),
            cursor: None,
            caught_up: None,
            patch: None,
            repositories_json: repos,
            pending_repositories: vec![String::from("sp-2")],
        };
        let frame = map_watch_frame(watch_resp).expect("map watch frame");
        assert_eq!(
            frame.pending_repositories,
            vec![SpaceId::from_static("sp-2")]
        );
        assert_eq!(frame.repositories.get("sp-1"), Some(repo));
    }

    #[test]
    fn encodes_create_terminal_worktree_and_new_worktree_fields() {
        let intent = LayoutIntent::CreateTerminal {
            id: LayoutIntentId::from_static("intent-1"),
            placement: CreateTerminalPlacement::Space {
                name: Some(String::from("feat-wt")),
                folder: Some(String::from("/Users/dev/sigo")),
            },
            run: TerminalLaunch::Shell,
            worktree: Some(String::from("/Users/dev/sigo/.worktrees/existing")),
            new_worktree: Some(NewWorktreeSpec {
                name: String::from("feat-new"),
                branch: String::from("feat/new-branch"),
            }),
            name: Some(String::from("shell")),
        };

        let req = build_edit_request(&CoreId::from_static("core-1"), 7, intent);
        match req.intent {
            Some(edit_layout_request::Intent::CreateTerminal(ct)) => {
                assert_eq!(
                    ct.worktree.as_deref(),
                    Some("/Users/dev/sigo/.worktrees/existing")
                );
                let nw = ct.new_worktree.expect("new_worktree encoded");
                assert_eq!(nw.name, "feat-new");
                assert_eq!(nw.branch, "feat/new-branch");
            }
            other => panic!("expected CreateTerminal intent, got {other:?}"),
        }
    }
}
