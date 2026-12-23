//! Agent limits (ADR-0053): how much of its vendor allowance the terminal's agent last said it used.

use serde::{Deserialize, Serialize};

/// An agent that reports its limits, as the Host daemon names it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum LimitsAgent {
    ClaudeCode,
    Codex,
    Antigravity,
}

impl LimitsAgent {
    /// The agent that core reports as `app`, when it has a source of limits.
    #[must_use]
    pub fn from_app(app: &str) -> Option<Self> {
        [Self::ClaudeCode, Self::Codex, Self::Antigravity]
            .into_iter()
            .find(|agent| agent.id() == app)
    }

    /// Its name in `GetAgentLimitsRequest`.
    #[must_use]
    pub const fn id(self) -> &'static str {
        match self {
            Self::ClaudeCode => "claude-code",
            Self::Codex => "codex",
            Self::Antigravity => "antigravity",
        }
    }
}

/// Which rolling window a limit covers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LimitWindowKind {
    /// Five hours.
    Session,
    Weekly,
    Other,
}

/// One rolling allowance window as the agent reported it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LimitWindow {
    pub kind: LimitWindowKind,
    /// The vendor's pool name when an agent reports several pools.
    pub label: Option<String>,
    /// From 0 to 100.
    pub used_percent: f64,
    /// Epoch milliseconds; `None` when the agent gave no reset time.
    pub resets_at_ms: Option<i64>,
}

/// The windows an agent reported, and when it did.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentLimits {
    pub agent: LimitsAgent,
    pub reported_at_ms: i64,
    /// Never empty.
    pub windows: Vec<LimitWindow>,
}
