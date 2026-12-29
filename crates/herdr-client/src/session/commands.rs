use super::{
    BTreeMap, CoreError, CoreRpcCallOptions, CoreSession, DocGetParams, DocGetResult, DocSetParams,
    DocSetResult, Duration, InterruptResult, ListResult, METHOD_DOC_GET, METHOD_DOC_SET,
    METHOD_MACHINE_CONNECT, METHOD_MACHINE_LIST, METHOD_MACHINE_RM, METHOD_SERVER_STATUS,
    METHOD_TERMINAL_GET, METHOD_TERMINAL_INTERRUPT, METHOD_TERMINAL_KEYS, METHOD_TERMINAL_KILL,
    METHOD_TERMINAL_LABEL, METHOD_TERMINAL_LIST, METHOD_TERMINAL_READ, METHOD_TERMINAL_RM,
    METHOD_TERMINAL_RUN, METHOD_TERMINAL_SEND, MachineConnectParams, MachineListResult,
    MachineRmParams, MachineView, ReadResult, RemoveResult, RunResult, SendResult, StatusResult,
    Terminal, TerminalGetParams, TerminalInterruptParams, TerminalKeysParams, TerminalKillParams,
    TerminalLabelParams, TerminalListParams, TerminalReadParams, TerminalRmParams,
    TerminalRunParams, TerminalSendParams, Value, json,
};
use sigo_types::BoxFuture;

impl CoreSession {
    // --- Typed convenience methods covering the core contract ---

    pub async fn server_status(&self) -> Result<StatusResult, CoreError> {
        self.call_typed(
            METHOD_SERVER_STATUS,
            &json!({}),
            CoreRpcCallOptions::default(),
        )
        .await
    }

    pub fn terminal_list(
        &self,
        params: TerminalListParams,
    ) -> BoxFuture<'_, Result<ListResult, CoreError>> {
        Box::pin(async move {
            self.call_typed(METHOD_TERMINAL_LIST, &params, CoreRpcCallOptions::default())
                .await
        })
    }

    pub async fn terminal_get(&self, terminal: impl Into<String>) -> Result<Terminal, CoreError> {
        let params = TerminalGetParams {
            caller: None,
            terminal: terminal.into(),
        };
        self.call_typed(METHOD_TERMINAL_GET, &params, CoreRpcCallOptions::default())
            .await
    }

    pub async fn terminal_run(&self, params: TerminalRunParams) -> Result<RunResult, CoreError> {
        self.call_typed(
            METHOD_TERMINAL_RUN,
            &params,
            CoreRpcCallOptions {
                write: true,
                ..Default::default()
            },
        )
        .await
    }

    pub async fn terminal_kill(&self, terminal: impl Into<String>) -> Result<Terminal, CoreError> {
        let params = TerminalKillParams {
            caller: None,
            terminal: terminal.into(),
        };
        self.call_typed(
            METHOD_TERMINAL_KILL,
            &params,
            CoreRpcCallOptions {
                write: true,
                ..Default::default()
            },
        )
        .await
    }

    pub async fn terminal_rm(
        &self,
        terminal: impl Into<String>,
    ) -> Result<RemoveResult, CoreError> {
        let params = TerminalRmParams {
            caller: None,
            terminal: terminal.into(),
        };
        self.call_typed(
            METHOD_TERMINAL_RM,
            &params,
            CoreRpcCallOptions {
                write: true,
                ..Default::default()
            },
        )
        .await
    }

    pub async fn terminal_label(
        &self,
        terminal: impl Into<String>,
        labels: BTreeMap<String, String>,
    ) -> Result<Terminal, CoreError> {
        let params = TerminalLabelParams {
            labels,
            terminal: terminal.into(),
        };
        self.call_typed(
            METHOD_TERMINAL_LABEL,
            &params,
            CoreRpcCallOptions {
                write: true,
                ..Default::default()
            },
        )
        .await
    }

    pub async fn terminal_read(&self, params: TerminalReadParams) -> Result<ReadResult, CoreError> {
        self.call_typed(METHOD_TERMINAL_READ, &params, CoreRpcCallOptions::default())
            .await
    }

    pub async fn terminal_send(&self, params: TerminalSendParams) -> Result<SendResult, CoreError> {
        self.call_typed(
            METHOD_TERMINAL_SEND,
            &params,
            CoreRpcCallOptions {
                write: true,
                ..Default::default()
            },
        )
        .await
    }

    pub async fn terminal_keys(
        &self,
        params: TerminalKeysParams,
    ) -> Result<crate::types::KeysResult, CoreError> {
        self.call_typed(
            METHOD_TERMINAL_KEYS,
            &params,
            CoreRpcCallOptions {
                write: true,
                ..Default::default()
            },
        )
        .await
    }

    /// Execute a program directly on the core host (`machine.exec`).
    pub async fn machine_exec(
        &self,
        argv: &[String],
        cwd: Option<&str>,
        on: Option<&str>,
        timeout_seconds: Option<u32>,
        rpc_timeout: Option<Duration>,
    ) -> Result<crate::types::ExecResult, CoreError> {
        let mut params = serde_json::Map::new();
        params.insert("argv".to_owned(), json!(argv));
        if let Some(dir) = cwd {
            params.insert("cwd".to_owned(), json!(dir));
        }
        if let Some(machine) = on {
            params.insert("on".to_owned(), json!(machine));
        }
        if let Some(secs) = timeout_seconds {
            params.insert("timeout".to_owned(), json!(secs));
        }
        self.call_typed(
            "machine.exec",
            &Value::Object(params),
            CoreRpcCallOptions {
                write: true,
                timeout: rpc_timeout,
            },
        )
        .await
    }

    pub async fn terminal_interrupt(
        &self,
        params: TerminalInterruptParams,
    ) -> Result<InterruptResult, CoreError> {
        self.call_typed(
            METHOD_TERMINAL_INTERRUPT,
            &params,
            CoreRpcCallOptions {
                write: true,
                ..Default::default()
            },
        )
        .await
    }

    pub async fn doc_get(&self, name: impl Into<String>) -> Result<DocGetResult, CoreError> {
        let params = DocGetParams {
            name: name.into(),
            on: None,
        };
        self.call_typed(METHOD_DOC_GET, &params, CoreRpcCallOptions::default())
            .await
    }

    pub async fn doc_set(
        &self,
        name: impl Into<String>,
        version: u64,
        value: Value,
    ) -> Result<DocSetResult, CoreError> {
        let params = DocSetParams {
            name: name.into(),
            on: None,
            value,
            version,
        };
        self.call_typed(
            METHOD_DOC_SET,
            &params,
            CoreRpcCallOptions {
                write: true,
                ..Default::default()
            },
        )
        .await
    }

    pub async fn machine_list(&self) -> Result<MachineListResult, CoreError> {
        self.call_typed(
            METHOD_MACHINE_LIST,
            &json!({}),
            CoreRpcCallOptions::default(),
        )
        .await
    }

    /// Dials a remote machine now and reports its line. A failed dial is an answer, not an error:
    /// the machine then comes back as `unreachable` or `needs_login`.
    pub async fn machine_connect(
        &self,
        name: impl Into<String>,
        timeout: Duration,
    ) -> Result<MachineView, CoreError> {
        self.call_typed(
            METHOD_MACHINE_CONNECT,
            &MachineConnectParams {
                machine: name.into(),
            },
            CoreRpcCallOptions {
                write: true,
                timeout: Some(timeout),
            },
        )
        .await
    }

    /// Forgets a remote machine. Its terminals keep running there.
    pub async fn machine_rm(&self, name: impl Into<String>) -> Result<RemoveResult, CoreError> {
        self.call_typed(
            METHOD_MACHINE_RM,
            &MachineRmParams {
                machine: name.into(),
            },
            CoreRpcCallOptions {
                write: true,
                ..Default::default()
            },
        )
        .await
    }
}
