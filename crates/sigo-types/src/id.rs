//! Parse-once identifier newtypes.
//!
//! Values are validated when constructed and never trimmed or normalized. Identifiers used by a
//! single crate stay in that crate.

use std::borrow::Borrow;
use std::fmt;
use std::str::FromStr;
use std::sync::Arc;

use crate::error::{DomainError, ErrorKind, IntoDomainError, codes};

/// Why a string is not a valid identifier. Never contains the rejected value.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum IdError {
    #[error("{id_type} must not be empty.")]
    Empty { id_type: &'static str },
    #[error("{id_type} must be at most {max_bytes} bytes.")]
    TooLong {
        id_type: &'static str,
        max_bytes: usize,
    },
    #[error("{id_type} has an invalid format.")]
    InvalidFormat { id_type: &'static str },
}

impl IntoDomainError for IdError {
    fn into_domain_error(self) -> DomainError {
        DomainError::new(
            ErrorKind::InvalidArgument,
            codes::INVALID_REQUEST,
            self.to_string(),
        )
    }
}

fn validate(
    id_type: &'static str,
    value: &str,
    max_bytes: usize,
    has_valid_format: fn(&str) -> bool,
) -> Result<(), IdError> {
    if value.is_empty() {
        return Err(IdError::Empty { id_type });
    }
    if value.len() > max_bytes {
        return Err(IdError::TooLong { id_type, max_bytes });
    }
    if !has_valid_format(value) {
        return Err(IdError::InvalidFormat { id_type });
    }
    Ok(())
}

/// Any text without control characters, for IDs whose shape another system owns.
fn is_opaque(value: &str) -> bool {
    !value.chars().any(char::is_control)
}

/// Match the Workspace UUID contract, including nil and max UUIDs.
pub fn is_strict_uuid(value: &str) -> bool {
    let b = value.as_bytes();
    if b.len() != 36 || [8, 13, 18, 23].iter().any(|&idx| b.get(idx) != Some(&b'-')) {
        return false;
    }
    for (idx, &ch) in b.iter().enumerate() {
        if matches!(idx, 8 | 13 | 18 | 23) {
            continue;
        }
        if !ch.is_ascii_hexdigit() {
            return false;
        }
    }
    if value.eq_ignore_ascii_case("00000000-0000-0000-0000-000000000000")
        || value.eq_ignore_ascii_case("ffffffff-ffff-ffff-ffff-ffffffffffff")
    {
        return true;
    }
    let (Some(&version), Some(&variant)) = (b.get(14), b.get(19)) else {
        return false;
    };
    (b'1'..=b'8').contains(&version)
        && matches!(variant.to_ascii_lowercase(), b'8' | b'9' | b'a' | b'b')
}

// Workspace contracts limit string lengths in UTF-16 units.
fn is_workspace_bot_id(value: &str) -> bool {
    value.encode_utf16().count() <= 128
}

fn is_task_label_id(value: &str) -> bool {
    value.encode_utf16().count() <= 64
}

/// Visible ASCII, as required by the Noise handshake identifier encoding.
fn is_visible_ascii(value: &str) -> bool {
    value.bytes().all(|b| b.is_ascii_graphic())
}

fn is_decimal(value: &str) -> bool {
    value.bytes().all(|byte| byte.is_ascii_digit())
}

/// A SHA-256 digest as 64 lowercase hex digits.
fn is_lower_hex_digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// The 43-character base64url reference used by Desktop and CLI sign-in.
fn is_sign_in_reference(value: &str) -> bool {
    value.len() == 43
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

/// `^[a-zA-Z0-9][a-zA-Z0-9_-]+$`
fn is_slug(value: &str) -> bool {
    value.len() >= 2
        && value.starts_with(|c: char| c.is_ascii_alphanumeric())
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}

/// `^[a-zA-Z0-9._-]+$`
fn is_dotted_token(value: &str) -> bool {
    value
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

macro_rules! define_ids {
    ($($(#[$doc:meta])* $name:ident: $max_bytes:literal, $format:ident;)+) => {$(
        $(#[$doc])*
        #[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
        pub struct $name(Arc<str>);

        impl $name {
            /// Construct a validated ID from a built-in catalog or constant.
            pub fn from_static(value: &'static str) -> Self {
                Self::try_from(value).expect("valid built-in identifier")
            }

            pub fn as_str(&self) -> &str {
                &self.0
            }

            pub fn into_inner(self) -> String {
                self.0.to_string()
            }
        }

        impl TryFrom<String> for $name {
            type Error = IdError;

            fn try_from(value: String) -> Result<Self, Self::Error> {
                Self::try_from(value.as_str())
            }
        }

        impl TryFrom<&str> for $name {
            type Error = IdError;

            fn try_from(value: &str) -> Result<Self, Self::Error> {
                validate(stringify!($name), value, $max_bytes, $format)?;
                Ok(Self(Arc::from(value)))
            }
        }

        impl FromStr for $name {
            type Err = IdError;

            fn from_str(value: &str) -> Result<Self, Self::Err> {
                Self::try_from(value)
            }
        }

        impl Borrow<str> for $name {
            fn borrow(&self) -> &str {
                &self.0
            }
        }

        impl AsRef<str> for $name {
            fn as_ref(&self) -> &str {
                &self.0
            }
        }

        impl fmt::Display for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str(&self.0)
            }
        }

        #[cfg(feature = "serde")]
        impl serde::Serialize for $name {
            fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                serializer.serialize_str(&self.0)
            }
        }

        #[cfg(feature = "serde")]
        impl<'de> serde::Deserialize<'de> for $name {
            fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
                let value = <String as serde::Deserialize>::deserialize(deserializer)?;
                Self::try_from(value).map_err(serde::de::Error::custom)
            }
        }
    )+};
}

define_ids! {
    /// An **Environment**, shown as a computer in the UI.
    EnvironmentId: 255, is_visible_ascii;
    /// A trusted device: the SHA-256 digest of its public key.
    DeviceId: 64, is_lower_hex_digest;
    /// A Sigo **Account**.
    AccountId: 256, is_opaque;
    /// A `herdr-core` instance on an Environment.
    CoreId: 256, is_opaque;
    /// A shared **Workspace** that holds Tasks and Documents.
    WorkspaceId: 256, is_opaque;
    /// A **Space** in a core.
    SpaceId: 256, is_opaque;
    /// A **Tab** in a Space.
    TabId: 256, is_opaque;
    /// A **Pane** in a Tab.
    PaneId: 256, is_opaque;
    /// A native Live Preview window.
    PreviewWindowId: 256, is_opaque;
    /// A **Terminal**, unique only within its core; see [`TerminalRef`].
    TerminalId: 256, is_opaque;
    /// A **Bot**.
    BotId: 64, is_slug;
    /// A Bot reference in a Workspace Task assignment.
    WorkspaceBotId: 384, is_workspace_bot_id;
    /// A **Task**.
    TaskId: 128, is_opaque;
    /// A Task status in a Workspace.
    TaskStatusId: 128, is_opaque;
    /// A Task label in a Workspace.
    TaskLabelId: 192, is_task_label_id;
    /// A comment on a Task.
    TaskCommentId: 128, is_opaque;
    /// A **Project**.
    ProjectId: 128, is_opaque;
    /// An outcome in a **Project**.
    ProjectOutcomeId: 36, is_strict_uuid;
    /// A **Routine**.
    RoutineId: 64, is_slug;
    /// A connector **Connection**.
    ConnectionId: 128, is_dotted_token;
    /// A **Skill**.
    SkillId: 128, is_opaque;
    /// A **Bot turn**.
    TurnId: 128, is_opaque;
    DecisionCardId: 128, is_opaque;
    ToolCallId: 1024, is_opaque;
    TurnMessageId: 128, is_opaque;
    /// A Bot conversation or an Outside conversation.
    ConversationId: 128, is_opaque;
    ConversationItemId: 128, is_opaque;
    /// A note in the memory of a Bot. It stays the same when its words are corrected.
    MemoryNoteId: 128, is_opaque;
    OperationId: 128, is_opaque;
    /// An image or a file that came with a message in a Bot's conversation. It names files too.
    AttachmentId: 64, is_slug;
    /// An **Attempt** of a Bot on a Local Task.
    AttemptId: 128, is_opaque;
    /// Delivery evidence captured at the end of an Attempt.
    EvidenceId: 128, is_opaque;
    CliSessionId: 1024, is_opaque;
    /// A detected coding CLI, distinct from its individual conversation sessions.
    CliAgentId: 128, is_opaque;
    RunId: 128, is_opaque;
    DelegatedAnswerId: 128, is_opaque;
    TaskCriterionId: 128, is_opaque;
    ProofMediaId: 128, is_opaque;
    GuardrailRuleId: 128, is_opaque;
    ReplyPartId: 128, is_opaque;
    ConstraintId: 128, is_opaque;
    ProviderMessageId: 1024, is_opaque;
    RoutineProposalId: 128, is_opaque;
    WebhookRouteId: 128, is_opaque;
    WebhookDeliveryId: 128, is_opaque;
    RoutineHitId: 128, is_opaque;
    SkillVersionId: 128, is_opaque;
    SkillRevocationId: 128, is_opaque;
    SnapshotKeyId: 128, is_opaque;
    /// The JWS key identifier in a Service's public signing-key set.
    ServiceSigningKeyId: 256, is_opaque;
    ArchivePageId: 128, is_opaque;
    MigrationId: 128, is_opaque;
    CredentialId: 128, is_opaque;
    ModelId: 200, is_opaque;
    ConnectorId: 128, is_opaque;
    McpSessionId: 1024, is_opaque;
    ExternalAccountId: 1024, is_opaque;
    OAuthClientId: 1024, is_opaque;
    /// A layout operation, shared by the core client and Workbench.
    LayoutIntentId: 256, is_opaque;
    /// A group of panes in a layout.
    GroupId: 256, is_opaque;
    /// A split in a layout.
    SplitId: 256, is_opaque;
    /// A pane, split or forward-compatible child of a layout split.
    SplitChildId: 256, is_opaque;
    /// One Host daemon incarnation.
    DaemonId: 256, is_opaque;
    /// A terminal stream within a daemon.
    StreamId: 256, is_opaque;
    /// A composite Command palette result key, including its source namespace.
    PaletteItemId: 16384, is_opaque;
    /// A live preview lease issued by an Environment.
    PreviewSessionId: 256, is_opaque;
    /// A Files view session under a Workbench caller.
    FilesSessionId: 256, is_opaque;
    /// The incarnation of an Inbox stream cursor.
    InboxCursorId: 256, is_opaque;
    /// A pending Inbox operation approval.
    ApprovalRequestId: 256, is_opaque;
    /// A sign-in request shared by the Desktop and CLI account flows.
    SignInRequestId: 43, is_sign_in_reference;
    /// A personal access token's public handle, distinct from the token secret.
    PersonalAccessTokenId: 128, is_opaque;
    /// A change record's entity, qualified by its Workspace collection.
    WorkspaceEntityId: 1024, is_opaque;
    /// A pending transfer of Workspace ownership.
    WorkspaceTransferId: 128, is_opaque;
    /// A Workspace mutation, checked for UUID syntax at admission.
    WorkspaceMutationId: 128, is_opaque;
    /// An account credential receipt.
    ReceiptId: 256, is_opaque;
    /// A Workspace replica partition identified by service and account.
    WorkspaceScopeId: 4096, is_opaque;
    /// A tool invocation in a provider transcript.
    ProviderToolId: 4096, is_opaque;
    /// An external transcript task, independent of a durable Sigo Bot task.
    ProviderTaskId: 1024, is_opaque;
    /// A row or detail in a Chat conversation.
    ChatRowId: 4096, is_opaque;
    /// One question in an answerable Chat request.
    ChatQuestionId: 1024, is_opaque;
    /// One selectable answer in a Chat question.
    ChatOptionId: 1024, is_opaque;
    /// A send attempt in a Chat session.
    ChatSendId: 1024, is_opaque;
    /// An answerable request in a Chat session.
    ChatRequestId: 1024, is_opaque;
    /// A panel in a Chat session.
    ChatPanelId: 1024, is_opaque;
    /// A file transfer to a terminal.
    TransferId: 128, is_opaque;
    /// An Explainer published by a Workspace participant.
    ExplainerId: 128, is_opaque;
    /// One idempotent Explainer publication.
    ExplainerPublishId: 128, is_opaque;
    /// The local owner's pending consent for queued publications.
    ExplainerConsentId: 128, is_opaque;
    /// A follow-up request against an Explainer.
    FollowUpId: 128, is_opaque;
    /// An entry referenced by an Explainer comment quote.
    ExplainerEntryId: 128, is_opaque;
    /// A discussion thread referenced by an Explainer comment quote.
    ExplainerThreadId: 128, is_opaque;
    /// A Cloud usage settlement shared between heartbeat and hibernation.
    CloudSettlementId: 128, is_opaque;
    /// An instance allocated by a Cloud container runtime.
    CloudContainerInstanceId: 256, is_opaque;
    /// Exact decimal OS user identity in the host-key proof, including leading zeroes.
    OsUserId: 32, is_decimal;
    /// A **Document**.
    DocumentId: 128, is_opaque;
}

impl ConversationId {
    /// Initial Main ID for a newly created Bot. Resolve stored conversations by scope.
    pub fn owner(bot: &BotId) -> Self {
        Self(Arc::clone(&bot.0))
    }
}

impl From<u32> for OsUserId {
    fn from(value: u32) -> Self {
        Self(Arc::from(value.to_string()))
    }
}

// A pane or split can appear in a split's weight list. Both have the same
// validity constraints as a child key, so conversion can share the allocation.
impl From<&PaneId> for SplitChildId {
    fn from(value: &PaneId) -> Self {
        Self(Arc::clone(&value.0))
    }
}

impl From<&SplitId> for SplitChildId {
    fn from(value: &SplitId) -> Self {
        Self(Arc::clone(&value.0))
    }
}

impl ChatRowId {
    /// Share the validated row key with a native view without copying its text.
    pub fn as_arc(&self) -> Arc<str> {
        Arc::clone(&self.0)
    }
}

/// A Terminal qualified by the core that owns it.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
#[cfg_attr(
    feature = "serde",
    derive(serde::Serialize, serde::Deserialize),
    serde(rename_all = "camelCase")
)]
pub struct TerminalRef {
    pub core_id: CoreId,
    pub terminal_id: TerminalId,
}

/// The authenticated workbench caller used to partition session state.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum WorkbenchSession {
    Local,
    /// Forwarded by the Host daemon over the private Runtime socket.
    Runtime,
    /// A Bot at work in the Runtime, by the name its owner gave it.
    Bot(String),
    Relay(DeviceId),
}

impl WorkbenchSession {
    pub fn device_id(&self) -> Option<&DeviceId> {
        match self {
            Self::Local | Self::Runtime | Self::Bot(_) => None,
            Self::Relay(device) => Some(device),
        }
    }
}

impl fmt::Display for WorkbenchSession {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Local => f.write_str("local"),
            Self::Runtime => f.write_str("runtime"),
            Self::Bot(name) => write!(f, "bot:{name}"),
            Self::Relay(device) => write!(f, "relay:{device}"),
        }
    }
}
