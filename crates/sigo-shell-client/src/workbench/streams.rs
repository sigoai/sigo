use super::{Workbench, WorkbenchError};
use sigo_environment_client::{EnvironmentClient, WindowDemandWatcher, WindowWorkLease};
use sigo_terminal_client::{TerminalAddress, TerminalSession};
use tokio_util::sync::CancellationToken;

pub(super) struct FrontSession {
    pub(super) env: EnvironmentClient,
    pub(super) terminals: TerminalSession,
    pub(super) order: Vec<sigo_types::id::PaneId>,
}

#[derive(Default)]
pub(super) enum Streams {
    #[default]
    Idle,
    Running {
        session: FrontSession,
        _lease: WindowWorkLease,
    },
    Suspended(FrontSession),
    Deferred(TerminalAddress),
}

impl Streams {
    pub(super) fn session(&self) -> Option<&FrontSession> {
        match self {
            Self::Running { session, .. } | Self::Suspended(session) => Some(session),
            Self::Idle | Self::Deferred(_) => None,
        }
    }

    pub(super) fn session_mut(&mut self) -> Option<&mut FrontSession> {
        match self {
            Self::Running { session, .. } | Self::Suspended(session) => Some(session),
            Self::Idle | Self::Deferred(_) => None,
        }
    }

    fn into_session(self) -> Option<FrontSession> {
        match self {
            Self::Running { session, .. } | Self::Suspended(session) => Some(session),
            Self::Idle | Self::Deferred(_) => None,
        }
    }
}

impl Workbench {
    pub(super) fn front_is_elsewhere(&self) -> bool {
        self.connected_core()
            .is_some_and(|handle| !handle.origin.is_local())
    }

    pub(super) fn front_environment(&self) -> Result<EnvironmentClient, WorkbenchError> {
        match self
            .connected_core()
            .filter(|handle| !handle.origin.is_local())
        {
            Some(handle) => Ok(handle.env),
            None => self.require_env(),
        }
    }

    fn running(&self, session: FrontSession) -> Streams {
        Streams::Running {
            session,
            _lease: self.inner.window_demand.work("workbench.terminal-streams"),
        }
    }

    pub(super) async fn prepare_local_session(
        &self,
        env: &EnvironmentClient,
        cancel: &CancellationToken,
        fallback: Option<TerminalAddress>,
    ) -> Result<(), WorkbenchError> {
        let _guard = self.inner.stream_lock.lock().await;
        if !self.inner.window_demand.is_open() {
            self.front().streams = fallback.map_or(Streams::Idle, Streams::Deferred);
            return Ok(());
        }
        let session = tokio::select! {
            () = cancel.cancelled() => return Err(WorkbenchError::Cancelled),
            result = TerminalSession::connect(env) => result?,
        };
        if cancel.is_cancelled() || self.front_is_elsewhere() {
            session.shutdown().await;
            return Err(WorkbenchError::Cancelled);
        }
        if !self.inner.window_demand.is_open() {
            session.shutdown().await;
            self.front().streams = fallback.map_or(Streams::Idle, Streams::Deferred);
            return Ok(());
        }
        self.set_session(env, session).await;
        if let Some(terminal) = fallback {
            let _ = self.mount_fallback(env, terminal);
        }
        Ok(())
    }

    async fn set_session(&self, env: &EnvironmentClient, terminals: TerminalSession) {
        let next = self.running(FrontSession {
            env: env.clone(),
            terminals,
            order: Vec::new(),
        });
        let previous = std::mem::replace(&mut self.front().streams, next).into_session();
        if let Some(previous) = previous {
            previous.terminals.shutdown().await;
        }
    }

    pub(super) async fn ensure_session(
        &self,
        env: &EnvironmentClient,
    ) -> Result<(), WorkbenchError> {
        let _guard = self.inner.stream_lock.lock().await;
        if !self.inner.window_demand.is_open() {
            return Err(WorkbenchError::Closed);
        }
        if self
            .front()
            .streams
            .session()
            .is_some_and(|session| session.env.same_client(env))
        {
            return Ok(());
        }
        let session = TerminalSession::connect(env).await?;
        if !self.inner.window_demand.is_open()
            || !self
                .front_environment()
                .is_ok_and(|active| active.same_client(env))
        {
            session.shutdown().await;
            return Err(WorkbenchError::TargetChanged);
        }
        self.set_session(env, session).await;
        Ok(())
    }

    pub(super) async fn shutdown_session(&self) {
        let _guard = self.inner.stream_lock.lock().await;
        let previous = std::mem::take(&mut self.front().streams).into_session();
        if let Some(previous) = previous {
            previous.terminals.shutdown().await;
        }
    }

    pub async fn pause_window_work(&self) {
        let _guard = self.inner.stream_lock.lock().await;
        let mut front = self.front();
        if matches!(front.streams, Streams::Running { .. })
            && let Some(session) = std::mem::take(&mut front.streams).into_session()
        {
            session.terminals.close_streams();
            front.streams = Streams::Suspended(session);
        }
    }

    pub async fn resume_window_work(&self) -> Result<(), WorkbenchError> {
        let _guard = self.inner.stream_lock.lock().await;
        if !self.inner.window_demand.is_open() || self.front_is_elsewhere() {
            return Ok(());
        }
        let Some(env) = self.local_environment() else {
            return Ok(());
        };
        let (resume, fallback) = {
            let front = self.front();
            match &front.streams {
                Streams::Suspended(session) if session.env.same_client(&env) => {
                    (Some(session.terminals.clone()), None)
                }
                Streams::Deferred(terminal) => (None, Some(terminal.clone())),
                _ => return Ok(()),
            }
        };
        if let Some(session) = resume {
            session.recover().await?;
            let mut front = self.front();
            if let Some(session) = std::mem::take(&mut front.streams).into_session() {
                front.streams = self.running(session);
            }
        }
        if let Some(terminal) = fallback {
            let created = TerminalSession::connect(&env).await?;
            if !self.inner.window_demand.is_open() || self.front_is_elsewhere() {
                created.shutdown().await;
                return Ok(());
            }
            self.set_session(&env, created).await;
            let _ = self.mount_fallback(&env, terminal);
        }
        Ok(())
    }

    pub async fn recover_terminal_session(&self, remount: bool) -> Result<(), WorkbenchError> {
        if !self.inner.window_demand.is_open() || self.front_is_elsewhere() {
            return Ok(());
        }
        if matches!(
            self.front().streams,
            Streams::Suspended(_) | Streams::Deferred(_)
        ) {
            return self.resume_window_work().await;
        }
        let env = self.require_env()?;
        let session = self
            .front()
            .streams
            .session()
            .filter(|session| session.env.same_client(&env))
            .map(|session| session.terminals.clone());
        if let Some(session) = session {
            if remount {
                session.remount().await?;
            } else {
                session.recover().await?;
            }
        }
        Ok(())
    }

    pub async fn watch_window(&self, shutdown: CancellationToken) {
        let mut changes = WindowDemandWatcher::new(&self.inner.window_demand);
        // Shutdown also has to interrupt a transition waiting for the stream lock or a Host.
        shutdown
            .run_until_cancelled(async {
                while let Some(open) = changes.next_change().await {
                    if open {
                        if let Err(error) = self.resume_window_work().await {
                            tracing::debug!(%error, "terminal streams resume deferred");
                        }
                    } else {
                        self.pause_window_work().await;
                    }
                }
            })
            .await;
    }
}
