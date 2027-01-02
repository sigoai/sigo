//! Generated Protobuf control-plane types and service method paths for Sigo (ADR-0072, ADR-0081).

// Integer overflow on untrusted lengths and offsets must be handled, not wrapped (ADR-0097
// section 5). Unit tests run with overflow checks, so an overflow there already fails the test.
#![cfg_attr(not(test), deny(clippy::arithmetic_side_effects))]

pub mod access {
    #[expect(
        clippy::struct_excessive_bools,
        reason = "prost messages mirror the .proto wire contract; reshaping them is a protocol version bump (P4)"
    )]
    pub mod v1 {
        include!(concat!(env!("OUT_DIR"), "/sigo.access.v1.rs"));
    }
}

pub mod bots {
    #[expect(
        clippy::struct_excessive_bools,
        reason = "prost messages mirror the .proto wire contract"
    )]
    pub mod v1 {
        include!(concat!(env!("OUT_DIR"), "/sigo.bots.v1.rs"));
    }
}

mod catalog;

pub mod chat {
    #[expect(
        clippy::struct_excessive_bools,
        reason = "prost messages mirror the .proto wire contract"
    )]
    pub mod v1 {
        include!(concat!(env!("OUT_DIR"), "/sigo.chat.v1.rs"));
    }
}

pub mod chat_apps {
    pub mod v1 {
        include!(concat!(env!("OUT_DIR"), "/sigo.chat_apps.v1.rs"));
    }
}

pub mod connectors {
    pub mod v2 {
        include!(concat!(env!("OUT_DIR"), "/sigo.connectors.v2.rs"));
    }
}

pub mod conversations {
    pub mod v1 {
        include!(concat!(env!("OUT_DIR"), "/sigo.conversations.v1.rs"));
    }
}

pub mod descriptor;

pub mod desktop_bridge {
    pub mod v1 {
        include!(concat!(env!("OUT_DIR"), "/sigo.desktop_bridge.v1.rs"));
    }
}

pub mod runtime_state;

pub mod environment {
    pub mod v1 {
        include!(concat!(env!("OUT_DIR"), "/sigo.environment.v1.rs"));
    }
}

pub mod explainers {
    pub mod v1 {
        include!(concat!(env!("OUT_DIR"), "/sigo.explainers.v1.rs"));
    }
}

pub mod files {
    #[expect(
        clippy::struct_excessive_bools,
        reason = "prost messages mirror the .proto wire contract; reshaping them is a protocol version bump (P4)"
    )]
    pub mod v1 {
        include!(concat!(env!("OUT_DIR"), "/sigo.files.v1.rs"));
    }
}

pub mod layout {
    pub mod v1 {
        include!(concat!(env!("OUT_DIR"), "/sigo.layout.v1.rs"));
    }
}

pub mod model_access {
    pub mod v1 {
        include!(concat!(env!("OUT_DIR"), "/sigo.model_access.v1.rs"));
    }
}

pub mod notifications {
    pub mod v1 {
        include!(concat!(env!("OUT_DIR"), "/sigo.notifications.v1.rs"));
    }
}

pub mod routines {
    #[expect(
        clippy::struct_excessive_bools,
        reason = "prost messages mirror the .proto wire contract; reshaping them is a protocol version bump (P4)"
    )]
    pub mod v1 {
        include!(concat!(env!("OUT_DIR"), "/sigo.routines.v1.rs"));
    }
}

pub mod rpc {
    pub use sigo_rpc::wire as v1;
}

/// Internal daemon persistence. These messages are excluded from the public descriptor.
pub mod handoff {
    #[expect(
        clippy::struct_excessive_bools,
        reason = "A frozen protobuf persistence contract"
    )]
    pub mod v1 {
        include!(concat!(env!("OUT_DIR"), "/sigo.handoff.v1.rs"));
    }
}

pub mod runtime {
    pub mod v1 {
        include!(concat!(env!("OUT_DIR"), "/sigo.runtime.v1.rs"));

        impl std::fmt::Debug for AuthorizeRelayRequestResponse {
            fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("AuthorizeRelayRequestResponse([REDACTED])")
            }
        }
    }
}

pub mod skills {
    #[expect(
        clippy::struct_excessive_bools,
        reason = "prost messages mirror the .proto wire contract; reshaping them is a protocol version bump (P4)"
    )]
    pub mod v1 {
        include!(concat!(env!("OUT_DIR"), "/sigo.skills.v1.rs"));
    }
}

pub mod tasks {
    pub mod v1 {
        include!(concat!(env!("OUT_DIR"), "/sigo.tasks.v1.rs"));
    }
}

pub mod terminals {
    #[expect(
        clippy::struct_excessive_bools,
        clippy::large_enum_variant,
        reason = "prost-generated messages and oneofs mirror the .proto wire contract (P4)"
    )]
    pub mod v1 {
        include!(concat!(env!("OUT_DIR"), "/sigo.terminals.v1.rs"));

        impl LocalTaskAssignee {
            pub fn bot(id: String, name: String) -> Self {
                Self {
                    target: Some(local_task_assignee::Target::Bot(AssigneeBot { id, name })),
                }
            }

            pub fn into_bot(self) -> Option<AssigneeBot> {
                match self.target? {
                    local_task_assignee::Target::Bot(bot) => Some(bot),
                    local_task_assignee::Target::Person(_) => None,
                }
            }
        }
    }
}

pub mod workspaces {
    #[expect(
        clippy::struct_excessive_bools,
        reason = "prost messages mirror the .proto wire contract; reshaping them is a protocol version bump (P4)"
    )]
    pub mod v1 {
        include!(concat!(env!("OUT_DIR"), "/sigo.workspaces.v1.rs"));
    }
}

/// Service names owned by the on-demand `sigo-runtime` process and transparently forwarded by
/// `sigo-daemon` over the private daemon <-> runtime mux. Never includes `RuntimeInternalService`
/// or `LivePreviewService`.
pub const RUNTIME_SERVICE_NAMES: &[&str] = &[
    bots::v1::bots_service::SERVICE_NAME,
    bots::v1::bot_snapshots_service::SERVICE_NAME,
    chat_apps::v1::chat_apps_service::SERVICE_NAME,
    connectors::v2::connectors_service::SERVICE_NAME,
    model_access::v1::model_access_service::SERVICE_NAME,
    routines::v1::routines_service::SERVICE_NAME,
    skills::v1::skills_service::SERVICE_NAME,
    tasks::v1::tasks_service::SERVICE_NAME,
];

/// Returns `true` when `method` belongs to a Runtime-owned external Protobuf service.
pub fn is_runtime_method(method: &str) -> bool {
    method
        .rsplit_once('/')
        .is_some_and(|(service, _)| RUNTIME_SERVICE_NAMES.contains(&service))
}

/// The methods of the services in [`RUNTIME_SERVICE_NAMES`] that only a person may call.
const PERSON_ONLY_RUNTIME_METHODS: &[&[&str]] = &[
    bots::v1::bots_service::PERSON_ONLY_METHODS,
    bots::v1::bot_snapshots_service::PERSON_ONLY_METHODS,
    chat_apps::v1::chat_apps_service::PERSON_ONLY_METHODS,
    connectors::v2::connectors_service::PERSON_ONLY_METHODS,
    model_access::v1::model_access_service::PERSON_ONLY_METHODS,
    routines::v1::routines_service::PERSON_ONLY_METHODS,
    skills::v1::skills_service::PERSON_ONLY_METHODS,
    tasks::v1::tasks_service::PERSON_ONLY_METHODS,
];

/// The methods of the services in [`RUNTIME_SERVICE_NAMES`] that a device may call only while remote
/// writes are on.
const REMOTE_WRITE_RUNTIME_METHODS: &[&[&str]] = &[
    bots::v1::bots_service::REMOTE_WRITE_METHODS,
    bots::v1::bot_snapshots_service::REMOTE_WRITE_METHODS,
    chat_apps::v1::chat_apps_service::REMOTE_WRITE_METHODS,
    connectors::v2::connectors_service::REMOTE_WRITE_METHODS,
    model_access::v1::model_access_service::REMOTE_WRITE_METHODS,
    routines::v1::routines_service::REMOTE_WRITE_METHODS,
    skills::v1::skills_service::REMOTE_WRITE_METHODS,
    tasks::v1::tasks_service::REMOTE_WRITE_METHODS,
];

/// Returns `true` when the Host daemon must refuse `method` to a device while remote writes are off.
/// The Runtime cannot tell: it sees only the daemon.
pub fn is_remote_write_runtime_method(method: &str) -> bool {
    REMOTE_WRITE_RUNTIME_METHODS
        .iter()
        .any(|methods| methods.contains(&method))
}

/// Returns `true` when the Host daemon must refuse `method` to an agent or a Bot. The Runtime
/// cannot tell: it sees only the daemon.
pub fn is_person_only_runtime_method(method: &str) -> bool {
    PERSON_ONLY_RUNTIME_METHODS
        .iter()
        .any(|methods| methods.contains(&method))
}

/// Dedicated raw local Unix socket stream for remote CLI terminal attach bridged over Relay.
pub const METHOD_PEER_ENVIRONMENT_ATTACH: &str =
    "/sigo.environment.v1.PeerEnvironmentService/AttachTerminal";

/// Dedicated raw Relay mux stream for CLI-originated remote terminal attach (`device_only`, write-gated).
pub const METHOD_PEER_ENVIRONMENT_TARGET_TERMINAL_RECORDS: &str =
    "/sigo.environment.v1.PeerEnvironmentTargetService/TerminalRecords";

/// Dedicated raw mux stream path for revision 10 binary terminal records (`InteractiveTerminal`, uncompressed).
pub const METHOD_TERMINAL_RECORDS: &str = "/sigo.terminals.v1.TerminalService/Records";

/// Supported Environment protocol versions for this build.
/// - 1: terminal records up to revision 8.
/// - 2: terminal records revision 9, which older peers cannot decode (ADR-0095).
/// - 3: terminal records revision 10, where every mount states its client's grid.
/// - 4: Bots work on Local Tasks (ADR-0104). The calls and fields for their earlier Tasks are gone.
///   `sigo.connectors.v2` replaces v1, and a Routine condition reads a repository only (ADR-0110).
/// - 5: Bot messages and Question answers carry their source, and Questions specify where to answer.
/// - 6: Bot conversations have independent identities, transcripts and turns (ADR-0105).
/// - 7: Chat apps and Telegram pairing (ADR-0109).
/// - 8: Tasks and Attempts have their own service, and terminals carry the Task Assignee (ADR-0114).
/// - 9: a Bot has a chat account on each chat app, connected with that app's credential (ADR-0119).
/// - 10: Routines share their Bot model and have no model selection of their own (ADR-0122).
/// - 11: typed new_bot proposals and answers (decision 0241).
/// - 12: messages in Bot conversations carry Attachments (ADR-0124).
/// - 13: Workspace Project and Task context no longer carry the Project brief (ADR-0131).
pub const SUPPORTED_PROTOCOL_VERSIONS: &[u32] = &[13];

/// Live Bot conversations and sealed read snapshots (contexts/bots/src/contract/core-schemas.ts).
/// - 7: a message carries Attachments, and an Attachment is put, read and removed (ADR-0124).
/// - 8: `GetBotConversation` is the one read of a conversation of any kind. `GetBot` and the
///   stream snapshot hold no items, and the snapshot names every running turn (ADR-0116).
/// - 9: Side conversations. A message may open the conversation it names, `ListBotConversations`
///   lists the owner's conversations, the stream tells each of them apart with
///   `conversation_updated`, and unread is told for each conversation (ADR-0116).
/// - 10: The owner renames, archives and deletes a Side conversation, and the stream tells of a
///   deleted one with `conversation_deleted` (ADR-0116).
/// - 11: `BotConversationSummary.waiting_turn` names the turn of a conversation that waits for a
///   shared slot of its Bot, and what holds those slots (ADR-0116).
/// - 12: Task conversations. A `task_result` item says what a result says where the owner asked for the
///   Task, and a Decision card says when it is in the conversation of a Task (ADR-0116).
/// - 13: A `memory_receipt` says what the note said before and after, a document names the changes that
///   can be undone and that were, and `UndoBotMemoryChange` takes one back (ADR-0133).
/// - 14: A message of the owner's device names the `operationId` that sent it, so that the device
///   shows one message for both its own copy and the one that arrived (ADR-0133).
///   `BotConversationSummary.summary_failed` tells that the older messages could not be summed up, and
///   an error card may have the cause `context_full` (decision 0277).
///   An item has `waits` while its turn has not started. Its turn and its `seq` are other ones once the
///   turn that runs takes it in or its own turn starts. The part `seen` of a running turn names the
///   messages that its model took in since it wrote last.
///   A part of the kind `withdrawn` is text that was shown and does not count (ADR-0032).
///   A message that no model can answer waits: `waits` and `message_waits_updated` say for what,
///   `ChangeWaitingMessages` changes it, and a `canceled_message` item is one that is no longer wanted.
pub const BOT_CONVERSATION_PROTOCOL_VERSION: u32 = 14;

/// Negotiates `Hello` protocol version and feature intersection between client and daemon.
pub fn negotiate_hello(
    client_versions: &[u32],
    client_features: &[String],
    daemon_versions: &[u32],
    daemon_features: &[String],
) -> Result<(u32, Vec<String>), &'static str> {
    let mut best: Option<u32> = None;
    for &cv in client_versions {
        if daemon_versions.contains(&cv) {
            best = Some(best.map_or(cv, |prev| prev.max(cv)));
        }
    }
    if let Some(version) = best {
        let mut features: Vec<String> = client_features
            .iter()
            .filter(|f| daemon_features.iter().any(|df| df == *f))
            .cloned()
            .collect();
        features.sort();
        features.dedup();
        Ok((version, features))
    } else {
        let max_client = client_versions.iter().copied().max().unwrap_or(0);
        let max_daemon = daemon_versions.iter().copied().max().unwrap_or(0);
        if max_client < max_daemon {
            Err(sigo_types::error::codes::UPDATE_CLIENT)
        } else {
            Err(sigo_types::error::codes::UPDATE_DAEMON)
        }
    }
}

#[cfg(test)]
mod tests {
    use prost::Message;
    use sigo_types::error::codes;

    use super::environment::v1::{
        CoreDiagnostics, CoreHealthState, CoreSourceKind, DaemonDescriptor, DegradedCapability,
        DegradedCapabilityCode, DiagnosticsResponse, HelloRequest, HelloResponse, RelayHealthState,
        StatusResponse,
    };
    use super::*;

    #[test]
    fn hello_roundtrip_encodes_degraded_capabilities() {
        let resp = HelloResponse {
            protocol_version: 1,
            app_version: "0.1.0".to_owned(),
            features: vec!["diagnostics".to_owned()],
            daemon: Some(DaemonDescriptor {
                environment_id: "env-1".to_owned(),
                app_version: "0.1.0".to_owned(),
                protocol_versions: vec![1],
                features: vec!["diagnostics".to_owned()],
                pid: 4242,
                started_at_ms: 1_734_190_000_000,
                host: "cli".to_owned(),
            }),
            degraded: vec![DegradedCapability {
                module: "bots_store".to_owned(),
                code: DegradedCapabilityCode::StoreDegraded as i32,
                message: "Store file is corrupt.".to_owned(),
                recovery_action: "sigo doctor".to_owned(),
            }],
        };
        let encoded = resp.encode_to_vec();
        let decoded = HelloResponse::decode(encoded.as_slice()).unwrap();
        assert_eq!(decoded, resp);
    }

    #[test]
    fn status_and_diagnostics_roundtrip() {
        let status = StatusResponse {
            daemon: Some(DaemonDescriptor {
                environment_id: "env-1".to_owned(),
                app_version: "0.1.0".to_owned(),
                protocol_versions: vec![1],
                features: vec![],
                pid: 123,
                started_at_ms: 1000,
                host: "cli".to_owned(),
            }),
            link_state: "linked".to_owned(),
            service_origin: "https://api.sigo.sh".to_owned(),
            trusted_devices: 2,
            workbench_origin: "http://127.0.0.1:41234".to_owned(),
            degraded: vec![],
            activity: None,
        };
        assert_eq!(
            StatusResponse::decode(status.encode_to_vec().as_slice()).unwrap(),
            status
        );

        let diag = DiagnosticsResponse {
            daemon: status.daemon,
            core: Some(CoreDiagnostics {
                state: CoreHealthState::Reachable as i32,
                source: CoreSourceKind::Explicit as i32,
            }),
            relay: RelayHealthState::Connected as i32,
            degraded: vec![],
        };
        assert_eq!(
            DiagnosticsResponse::decode(diag.encode_to_vec().as_slice()).unwrap(),
            diag
        );

        let req = HelloRequest {
            protocol_versions: vec![1],
            app_version: "0.1.0".to_owned(),
            features: vec!["a".to_owned()],
        };
        assert_eq!(
            HelloRequest::decode(req.encode_to_vec().as_slice()).unwrap(),
            req
        );
    }

    #[test]
    fn negotiate_hello_picks_highest_version_and_classifies_mismatch() {
        let (ver, feats) = negotiate_hello(
            &[1, 2],
            &["z".to_owned(), "a".to_owned(), "a".to_owned()],
            &[1, 2, 3],
            &["a".to_owned(), "z".to_owned()],
        )
        .unwrap();
        assert_eq!(ver, 2);
        assert_eq!(feats, vec!["a".to_owned(), "z".to_owned()]);

        assert_eq!(
            negotiate_hello(&[1], &[], &[2], &[]),
            Err(codes::UPDATE_CLIENT)
        );
        assert_eq!(
            negotiate_hello(&[3], &[], &[1, 2], &[]),
            Err(codes::UPDATE_DAEMON)
        );
    }

    #[test]
    fn peers_on_an_older_protocol_are_told_to_update() {
        // Desktop up to 0.1.29 speaks Environment protocol 1 (terminal records 8), 0.1.30 speaks 2
        // (terminal records 9), 0.1.32 speaks 3 (Bots before Local Tasks, `sigo.connectors.v1`).
        for older in 1..=12 {
            assert_eq!(
                negotiate_hello(&[older], &[], SUPPORTED_PROTOCOL_VERSIONS, &[]),
                Err(codes::UPDATE_CLIENT)
            );
            assert_eq!(
                negotiate_hello(SUPPORTED_PROTOCOL_VERSIONS, &[], &[older], &[]),
                Err(codes::UPDATE_DAEMON)
            );
        }
    }

    #[test]
    fn a_device_changes_attachments_only_while_remote_writes_are_on() {
        use bots::v1::bots_service::methods;
        for method in [
            methods::PUT_BOT_ATTACHMENT,
            methods::SEND_BOT_MESSAGE,
            methods::REMOVE_BOT_ATTACHMENT,
        ] {
            assert!(is_remote_write_runtime_method(method));
            assert!(is_person_only_runtime_method(method));
        }
        assert!(!is_remote_write_runtime_method(
            methods::READ_BOT_ATTACHMENT
        ));
        assert!(is_person_only_runtime_method(methods::READ_BOT_ATTACHMENT));
    }

    #[test]
    fn task_calls_keep_their_workbench_permissions() {
        use tasks::v1::tasks_service::methods;
        assert!(is_runtime_method(methods::REPORT_ATTEMPT));
        assert!(!is_person_only_runtime_method(methods::REPORT_ATTEMPT));
        assert!(is_person_only_runtime_method(methods::ACCEPT_DELIVERY));
        assert!(is_person_only_runtime_method(
            methods::DECIDE_AGENT_GUARDRAIL
        ));
        assert!(is_person_only_runtime_method(
            bots::v1::bots_service::methods::DELETE_BOT
        ));
    }

    #[test]
    fn runtime_method_routing_excludes_internal_and_live_preview_services() {
        assert!(is_runtime_method(
            bots::v1::bots_service::methods::LIST_BOTS
        ));
        assert!(is_runtime_method(
            bots::v1::bot_snapshots_service::methods::GET_SNAPSHOT_KEY
        ));
        assert!(is_runtime_method(
            connectors::v2::connectors_service::methods::LIST_CONNECTORS
        ));
        assert!(is_runtime_method(
            model_access::v1::model_access_service::methods::GET_OVERVIEW
        ));
        assert!(is_runtime_method(
            routines::v1::routines_service::methods::LIST_ROUTINES
        ));
        assert!(is_runtime_method(
            skills::v1::skills_service::methods::LIST_SKILLS
        ));
        assert!(!is_runtime_method(
            bots::v1::live_preview_service::methods::OPEN_LIVE_PREVIEW
        ));
        assert!(!is_runtime_method(
            bots::v1::live_preview_service::methods::WAKE_LIVE_PREVIEW
        ));
        assert!(!is_runtime_method(
            runtime::v1::runtime_internal_service::methods::WAKE
        ));
        for method in [
            runtime::v1::runtime_host_service::methods::GET_LINKED_IDENTITY,
            runtime::v1::runtime_host_service::methods::AUTHORIZE_RELAY_REQUEST,
            runtime::v1::runtime_host_service::methods::GET_SAVED_CORE_SOCKET,
        ] {
            assert!(!is_runtime_method(method));
            assert!(
                descriptor::DescriptorRegistry::load()
                    .resolve_method(method)
                    .is_err()
            );
        }
        assert!(
            descriptor::DescriptorRegistry::load()
                .resolve_method(runtime::v1::runtime_internal_service::methods::WAKE)
                .is_err()
        );
    }

    #[test]
    fn raw_binary_stream_paths_stay_aligned_with_generated_service_names() {
        assert!(METHOD_TERMINAL_RECORDS.starts_with(terminals::v1::terminal_service::SERVICE_NAME));
        assert!(
            METHOD_PEER_ENVIRONMENT_ATTACH
                .starts_with(environment::v1::peer_environment_service::SERVICE_NAME)
        );
        assert!(
            METHOD_PEER_ENVIRONMENT_TARGET_TERMINAL_RECORDS
                .starts_with(environment::v1::peer_environment_target_service::SERVICE_NAME)
        );
    }
}
