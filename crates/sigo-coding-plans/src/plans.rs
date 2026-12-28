//! The coding plans that Sigo knows, matching `contexts/model-access/src/contract-readiness.ts`.

use sigo_types::id::CliAgentId;

/// A coding CLI observed on the local computer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DetectedCliAgent {
    pub id: CliAgentId,
    pub binary: String,
    pub display_name: String,
    pub detected: bool,
    pub status: String,
    pub executable_path: String,
    pub version: String,
    pub brain_adapter_kind: String,
    pub coding_run_command: String,
    pub updated_at: i64,
}

pub const CLI_SUBSCRIPTION_KINDS: &[&str] = &["claude-code", "codex", "antigravity"];

#[derive(Debug, Clone, Copy)]
pub struct CodingPlanSetup {
    pub id: &'static str,
    pub display_name: &'static str,
    pub install_command: Option<&'static str>,
    pub install_guide_url: &'static str,
    pub sign_in_command: &'static str,
    pub binaries: &'static [&'static str],
    pub login_status_args: &'static str,
    pub brain_adapter_kind: &'static str,
}

impl CodingPlanSetup {
    /// The binary named first in `binaries`, falling back to the setup id when none is listed.
    pub fn primary_binary(&self) -> &'static str {
        self.binaries.first().copied().unwrap_or(self.id)
    }
}

pub(crate) const CODING_PLAN_SETUPS: &[CodingPlanSetup] = &[
    CodingPlanSetup {
        id: "claude-code",
        display_name: "Claude Code",
        install_command: Some("npm install -g @anthropic-ai/claude-code"),
        install_guide_url: "https://docs.anthropic.com/en/docs/claude-code/setup",
        sign_in_command: "claude auth login",
        binaries: &["claude"],
        login_status_args: "auth status",
        brain_adapter_kind: "claude-agent-sdk",
    },
    CodingPlanSetup {
        id: "codex",
        display_name: "Codex",
        install_command: Some("npm install -g @openai/codex"),
        install_guide_url: "https://developers.openai.com/codex/cli",
        sign_in_command: "codex login",
        binaries: &["codex"],
        login_status_args: "login status",
        brain_adapter_kind: "codex-app-server",
    },
    CodingPlanSetup {
        id: "antigravity",
        display_name: "Antigravity",
        install_command: None,
        install_guide_url: "https://antigravity.google/download",
        sign_in_command: "agy login",
        binaries: &["agy", "antigravity"],
        login_status_args: "login --status",
        brain_adapter_kind: "antigravity-acp",
    },
];

pub fn get_coding_plan_setup(id: &str) -> Option<&'static CodingPlanSetup> {
    CODING_PLAN_SETUPS.iter().find(|c| c.id == id)
}

pub fn brain_adapter_for_cli_kind(cli_kind: &str) -> &'static str {
    get_coding_plan_setup(cli_kind).map_or("claude-agent-sdk", |s| s.brain_adapter_kind)
}

pub fn undiscovered_host_runtimes(now_ms: i64) -> Vec<DetectedCliAgent> {
    CODING_PLAN_SETUPS
        .iter()
        .map(|setup| DetectedCliAgent {
            id: CliAgentId::from_static(setup.id),
            binary: setup.primary_binary().to_owned(),
            display_name: setup.display_name.to_owned(),
            detected: false,
            status: "not_found".to_owned(),
            executable_path: String::new(),
            version: String::new(),
            brain_adapter_kind: setup.brain_adapter_kind.to_owned(),
            coding_run_command: setup.primary_binary().to_owned(),
            updated_at: now_ms,
        })
        .collect()
}
