//! Inbox handler attribution records and caller holder identity.

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReplyInput {
    Key(String),
    Text(String),
    Keys(Vec<String>),
}

/// Identity of the client that answered or interacted with an agent terminal.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HandlerHolder {
    Computer,
    Device {
        name: Option<String>,
    },
    /// A Bot, in the terminal of one of its Attempts.
    Bot {
        name: String,
    },
}

/// Recorded handler interaction for one terminal while a request is current.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InboxHandlerRecord {
    pub(crate) holder: HandlerHolder,
    pub(crate) at: u64,
    pub(crate) input: Option<ReplyInput>,
}
