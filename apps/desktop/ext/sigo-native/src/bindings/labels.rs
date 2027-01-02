//! Closed display labels shared by the shell, layout and sidebar projections.

use nsh_core::prelude::PropEnum;
use serde::{Deserialize, Serialize};
use sigo_layout_client::{AgentState, PeekControlMode, PeekFitMode};
use sigo_terminal_client::ControlPhase;

/// A label that the client crates publish as text. Each text stands here once: TSX gets it, and the
/// snapshot is read back from it. A text that is not listed reads as the one after `otherwise`.
macro_rules! text_label {
    ($name:ident, otherwise $fallback:ident { $($text:literal => $variant:ident),+ $(,)? }) => {
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
        pub enum $name {
            $(
                #[serde(rename = $text)]
                #[prop(rename = $text)]
                $variant,
            )+
        }

        impl Default for $name {
            fn default() -> Self {
                Self::$fallback
            }
        }

        impl From<&str> for $name {
            fn from(value: &str) -> Self {
                match value {
                    $($text => Self::$variant,)+
                    _ => Self::$fallback,
                }
            }
        }
    };
}
pub(super) use text_label;

text_label!(AgentLabel, otherwise Idle {
    "Needs you" => NeedsYou,
    "In progress" => InProgress,
    "Done" => Done,
    "Idle" => Idle,
    "Error" => Error,
});

impl From<AgentState> for AgentLabel {
    fn from(value: AgentState) -> Self {
        match value {
            AgentState::NeedsYou => Self::NeedsYou,
            AgentState::InProgress => Self::InProgress,
            AgentState::Done => Self::Done,
            AgentState::Idle => Self::Idle,
            AgentState::Error => Self::Error,
        }
    }
}

text_label!(ControlLabel, otherwise Unmounted {
    "Unmounted" => Unmounted,
    "Mounting" => Mounting,
    "Observing" => Observing,
    "Taking" => Taking,
    "Controlled" => Controlled,
});

impl From<ControlPhase> for ControlLabel {
    fn from(value: ControlPhase) -> Self {
        match value {
            ControlPhase::Unmounted => Self::Unmounted,
            ControlPhase::Mounting => Self::Mounting,
            ControlPhase::Observing => Self::Observing,
            ControlPhase::Taking => Self::Taking,
            ControlPhase::Controlled => Self::Controlled,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
pub enum PeekControl {
    #[default]
    #[serde(rename = "Observing")]
    #[prop(rename = "Observing")]
    Observing,
    #[serde(rename = "Controlled")]
    #[prop(rename = "Controlled")]
    Controlled,
}

impl From<PeekControlMode> for PeekControl {
    fn from(value: PeekControlMode) -> Self {
        match value {
            PeekControlMode::Observing => Self::Observing,
            PeekControlMode::Controlled => Self::Controlled,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
pub enum PeekFit {
    #[default]
    #[serde(rename = "fitted")]
    #[prop(rename = "fitted")]
    Fitted,
    #[serde(rename = "actual")]
    #[prop(rename = "actual")]
    Actual,
}

impl From<PeekFitMode> for PeekFit {
    fn from(value: PeekFitMode) -> Self {
        match value {
            PeekFitMode::Fitted => Self::Fitted,
            PeekFitMode::ActualSize => Self::Actual,
        }
    }
}

text_label!(PeekBoard, otherwise Fitted {
    "menu" => Menu,
    "loading" => Loading,
    "exited" => Exited,
    "nested" => Nested,
    "control" => Control,
    "fitted" => Fitted,
    "observing" => Observing,
});

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
pub enum CloseTarget {
    #[default]
    #[serde(rename = "pane")]
    #[prop(rename = "pane")]
    Pane,
    #[serde(rename = "space")]
    #[prop(rename = "space")]
    Space,
    #[serde(rename = "tab")]
    #[prop(rename = "tab")]
    Tab,
}

text_label!(ConnectionLabel, otherwise Disconnected {
    "disconnected" => Disconnected,
    "connecting" => Connecting,
    "handshaking" => Handshaking,
    "connected" => Connected,
    "reconnecting" => Reconnecting,
    "failed" => Failed,
});

text_label!(ApprovalState, otherwise Unspecified {
    "unspecified" => Unspecified,
    "pending" => Pending,
    "executing" => Executing,
    "approved" => Approved,
    "declined" => Declined,
    "expired" => Expired,
    "unavailable" => Unavailable,
    "outcome_unknown" => OutcomeUnknown,
});

text_label!(WorkspaceKind, otherwise Task {
    "task" => Task,
    "project" => Project,
    "document" => Document,
    "explainer" => Explainer,
    "label" => Label,
});

text_label!(MachineStatus, otherwise Unknown {
    "disconnected" => Disconnected,
    "online" => Online,
    "ready" => Ready,
    "live" => Live,
    "connected" => Connected,
    "connecting" => Connecting,
    "reconnecting" => Reconnecting,
    "unreachable" => Unreachable,
    "offline" => Offline,
    "unknown" => Unknown,
    "identity_mismatch" => IdentityMismatch,
});

text_label!(CorePhase, otherwise Connected {
    "connected" => Connected,
    "not_found" => NotFound,
    "grace" => Grace,
    "reconnecting" => Reconnecting,
    "warning" => Warning,
});

text_label!(PowerStatus, otherwise Idle {
    "idle" => Idle,
    "suspended" => Suspended,
    "probing" => Probing,
});

text_label!(DirectoryStatus, otherwise Fresh {
    "fresh" => Fresh,
    "syncing" => Syncing,
    "stale" => Stale,
});

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "lowercase")]
pub enum PreferredScheme {
    #[default]
    System,
    Dark,
    Light,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "lowercase")]
pub enum ResolvedScheme {
    #[default]
    Dark,
    Light,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "lowercase")]
pub enum DisplayDensity {
    #[default]
    Comfortable,
    Compact,
}

impl From<sigo_account_client::BridgeThemePreference> for PreferredScheme {
    fn from(value: sigo_account_client::BridgeThemePreference) -> Self {
        match value {
            sigo_account_client::BridgeThemePreference::Light => Self::Light,
            sigo_account_client::BridgeThemePreference::Dark => Self::Dark,
            _ => Self::System,
        }
    }
}

impl From<sigo_account_client::BridgeDensityPreference> for DisplayDensity {
    fn from(value: sigo_account_client::BridgeDensityPreference) -> Self {
        match value {
            sigo_account_client::BridgeDensityPreference::Compact => Self::Compact,
            _ => Self::Comfortable,
        }
    }
}

impl From<PreferredScheme> for ResolvedScheme {
    fn from(value: PreferredScheme) -> Self {
        match value {
            PreferredScheme::Light => Self::Light,
            PreferredScheme::Dark | PreferredScheme::System => Self::Dark,
        }
    }
}

impl From<ResolvedScheme> for sigo_layout_machine::ThemeMode {
    fn from(value: ResolvedScheme) -> Self {
        match value {
            ResolvedScheme::Light => Self::Light,
            ResolvedScheme::Dark => Self::Dark,
        }
    }
}

impl From<sigo_layout_machine::ThemeMode> for ResolvedScheme {
    fn from(value: sigo_layout_machine::ThemeMode) -> Self {
        match value {
            sigo_layout_machine::ThemeMode::Light => Self::Light,
            sigo_layout_machine::ThemeMode::Dark => Self::Dark,
        }
    }
}
