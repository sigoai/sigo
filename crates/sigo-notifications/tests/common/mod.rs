#![allow(
    dead_code,
    reason = "shared by several test targets; each target uses a different subset"
)]
//! Shared test fakes and mock HTTP server for `sigo-notifications` black-box contract tests.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use aws_lc_rs::aead::{AES_256_GCM, Aad, LessSafeKey, Nonce, UnboundKey};
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use serde_json::{Value, json};
use sigo_host_state::SupervisionRegistry;
use sigo_inbox::{
    CoreTerminals, DesktopHandoffTracker, HANDOFF_DWELL_MS, HANDOFF_TTL_MS, HandoffTarget,
    HandoffTitlePort, InboxEntry, InboxEntryIdentity, InboxMarksStore, PersistedMarkAction,
    ProjectedInbox, ProjectionOrigin, TerminalInbox, TerminalReference, project_inbox,
};
use sigo_notifications::{
    AccessEvent, BotLiveActivitySummary, BotPushAlert, BotPushSnapshotPort, DeviceAccessPort,
    DeviceObserveCallback, InboxPort, InboxPublishListener, LinkedEnvironment,
    LinkedEnvironmentPort, TerminalPort,
};
use sigo_service_client::EnvironmentSigner;
use sigo_types::BoxFuture;
use sigo_types::id::{CoreId, DeviceId, EnvironmentId, TerminalId};
use sigo_types::secret::SecretBytes;
use sigo_types::sync::MutexExt;
use sigo_types::time::{Clock, FakeClock, UnixMs};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::{mpsc, watch};
use tokio_util::task::TaskTracker;
use url::Url;
use uuid::Uuid;

pub(crate) const ENV_ID: &str = "env-1";
pub(crate) const CORE_ID: &str = "core-1";

pub(crate) fn now_ms() -> u64 {
    u64::try_from(
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_millis(),
    )
    .unwrap()
}

pub(crate) fn temp_dir(prefix: &str) -> PathBuf {
    let dir = PathBuf::from("/tmp").join(format!(
        "{prefix}-{}-{}",
        std::process::id(),
        Uuid::new_v4()
    ));
    fs::create_dir_all(&dir).unwrap();
    dir
}

pub(crate) fn device_id(seed: char) -> DeviceId {
    DeviceId::try_from(seed.to_string().repeat(64)).unwrap()
}

pub(crate) async fn wait_for(timeout: Duration, mut pred: impl FnMut() -> bool) {
    let deadline = tokio::time::Instant::now() + timeout;
    loop {
        if pred() {
            return;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "timed out waiting for condition"
        );
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
}

pub(crate) fn make_terminal(
    address: &str,
    state: &str,
    turn: u64,
    created_ms: u64,
    status_ms: u64,
    title: Option<&str>,
    message: Option<&str>,
) -> herdr_client::types::Terminal {
    let mut status = json!({
        "state": state,
        "app": "claude",
        "title": title.unwrap_or(address),
    });
    if let Some(message) = message {
        status["msg"] = Value::String(message.to_owned());
    }
    serde_json::from_value(json!({
        "address": address,
        "name": address,
        "title": address,
        "cwd": "/tmp",
        "state": "live",
        "screen": "exact",
        "argv": ["python3"],
        "cols": 80,
        "rows": 24,
        "labels": {},
        "keep": false,
        "reported": true,
        "status": status,
        "created_ms": created_ms,
        "status_ms": status_ms,
        "turn": turn,
        "foreground": { "pid": 1, "name": "python3", "argv": [], "cwd": "/tmp" }
    }))
    .expect("valid terminal")
}

pub(crate) fn reference(address: &str) -> TerminalReference {
    TerminalReference::try_new(ENV_ID.to_owned(), CORE_ID.to_owned(), address.to_owned()).unwrap()
}

struct SharedTitle(Arc<Mutex<Option<String>>>);

impl HandoffTitlePort for SharedTitle {
    fn title<'a>(&'a self, _target: &'a HandoffTarget) -> BoxFuture<'a, Option<String>> {
        let title = self.0.lock().unwrap().clone();
        Box::pin(async move { title })
    }
}

struct FakeInboxInner {
    current: Mutex<Option<(ProjectedInbox, ProjectionOrigin)>>,
    version_tx: watch::Sender<u64>,
    listeners: Mutex<Vec<InboxPublishListener>>,
    marks: InboxMarksStore,
    handoff: DesktopHandoffTracker,
    title: Arc<Mutex<Option<String>>>,
}

/// Public-port Inbox fake backed by real `InboxMarksStore` and `DesktopHandoffTracker` using a
/// temporary `inbox.sqlite` and the shared clock.
#[derive(Clone)]
pub(crate) struct FakeInbox {
    inner: Arc<FakeInboxInner>,
}

impl FakeInbox {
    pub(crate) fn new(
        state_dir: &Path,
        tasks: TaskTracker,
        clock: Arc<dyn Clock>,
        snooze_ms: u64,
    ) -> Self {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(state_dir, fs::Permissions::from_mode(0o700));
        }
        let config = sigo_inbox::Config::new(EnvironmentId::from_static(ENV_ID), state_dir, tasks)
            .with_clock(clock);
        let marks =
            InboxMarksStore::with_snooze_ms(config.clone(), SupervisionRegistry::new(), snooze_ms);
        let title = Arc::new(Mutex::new(None));
        let handoff = DesktopHandoffTracker::with_title_port(
            config,
            HANDOFF_DWELL_MS,
            HANDOFF_TTL_MS,
            Arc::new(SharedTitle(Arc::clone(&title))),
        );
        let (version_tx, _) = watch::channel(0u64);
        Self {
            inner: Arc::new(FakeInboxInner {
                current: Mutex::new(None),
                version_tx,
                listeners: Mutex::new(Vec::new()),
                marks,
                handoff,
                title,
            }),
        }
    }

    pub(crate) fn emit(&self, terminal: herdr_client::types::Terminal, origin: ProjectionOrigin) {
        let projected = project_inbox(
            &EnvironmentId::from_static(ENV_ID),
            &[CoreTerminals {
                core_id: CoreId::from_static(CORE_ID),
                core_name: None,
                terminals: vec![terminal],
                placed: None,
                machine: None,
            }],
        );
        if let Some(entry) = projected.inbox.entries.first() {
            *self.inner.title.lock().unwrap() = Some(entry.title.clone());
        }
        *self.inner.current.lock_unpoisoned() = Some((projected.clone(), origin));
        let listeners = self.inner.listeners.lock_unpoisoned().clone();
        for listener in listeners {
            listener(&projected, origin);
        }
        let next = self.inner.version_tx.borrow().wrapping_add(1);
        let _ = self.inner.version_tx.send(next);
    }

    pub(crate) async fn mark_snooze(&self, identity: &InboxEntryIdentity) {
        self.inner
            .marks
            .mark(PersistedMarkAction::Snooze, identity)
            .await
            .unwrap();
    }

    pub(crate) async fn settle(&self) {
        let projected = self
            .inner
            .current
            .lock_unpoisoned()
            .as_ref()
            .map(|(p, _)| p.clone());
        if let Some(projected) = projected {
            let _ = self.inner.marks.settle(&projected).await;
        }
    }

    pub(crate) fn current_entries(&self) -> Vec<InboxEntry> {
        self.inner
            .current
            .lock_unpoisoned()
            .as_ref()
            .map(|(p, _)| p.inbox.entries.clone())
            .unwrap_or_default()
    }

    pub(crate) fn handoff_current(&self) -> Option<sigo_inbox::InboxHandoff> {
        self.inner.handoff.current()
    }

    pub(crate) async fn close(&self) {
        self.inner.marks.close().await;
        self.inner.handoff.close();
    }
}

impl InboxPort for FakeInbox {
    fn current_with_origin(&self) -> Option<(ProjectedInbox, ProjectionOrigin)> {
        self.inner.current.lock_unpoisoned().clone()
    }

    fn add_publish_listener(&self, listener: InboxPublishListener) {
        self.inner.listeners.lock_unpoisoned().push(listener);
    }

    fn subscribe_projection(&self) -> watch::Receiver<u64> {
        self.inner.version_tx.subscribe()
    }

    fn ensure_projected(&self) -> BoxFuture<'_, ()> {
        Box::pin(std::future::ready(()))
    }

    fn subscribe_marks(&self) -> watch::Receiver<u64> {
        self.inner.marks.subscribe()
    }

    fn subscribe_handoff(&self) -> watch::Receiver<u64> {
        self.inner.handoff.subscribe()
    }

    fn decorate<'a>(&'a self, inbox: &'a TerminalInbox) -> BoxFuture<'a, TerminalInbox> {
        Box::pin(self.inner.marks.decorate(inbox))
    }

    fn mark<'a>(
        &'a self,
        action: PersistedMarkAction,
        identity: &'a InboxEntryIdentity,
    ) -> BoxFuture<'a, Result<(), sigo_types::error::DomainError>> {
        Box::pin(self.inner.marks.mark(action, identity))
    }

    fn read_inbox_fresh(&self) -> BoxFuture<'_, Option<ProjectedInbox>> {
        let current = self
            .inner
            .current
            .lock_unpoisoned()
            .as_ref()
            .map(|(p, _)| p.clone());
        Box::pin(async move { current })
    }

    fn handoff_opened(&self, core_id: &CoreId, terminal_id: &TerminalId) {
        self.inner.handoff.opened(core_id, terminal_id);
    }

    fn handoff_focus(&self, target: Option<HandoffTarget>, since: UnixMs) {
        self.inner.handoff.focus(target, since);
    }

    fn handoff_presence(&self, away: bool, at: UnixMs) {
        self.inner.handoff.presence(away, at);
    }

    fn is_away(&self) -> bool {
        self.inner.handoff.is_away()
    }

    fn close_handoff(&self) {
        self.inner.handoff.close();
    }
}

/// Fake narrow TerminalPort with observable tail, observation state, and device-observe callback.
#[derive(Default)]
pub(crate) struct FakeTerminal {
    tail: Mutex<Vec<String>>,
    observed: AtomicBool,
    on_observe: Mutex<Option<DeviceObserveCallback>>,
}

impl FakeTerminal {
    pub(crate) fn new() -> Self {
        Self::default()
    }

    pub(crate) fn set_tail(&self, lines: Vec<String>) {
        *self.tail.lock_unpoisoned() = lines;
    }

    pub(crate) fn set_observed(&self, observed: bool) {
        self.observed.store(observed, Ordering::SeqCst);
    }

    pub(crate) fn device_opened(&self, core_id: &CoreId, terminal_id: &TerminalId) {
        let callback = self.on_observe.lock_unpoisoned().clone();
        if let Some(callback) = callback {
            callback(core_id, terminal_id);
        }
    }
}

impl TerminalPort for FakeTerminal {
    fn read_tail<'a>(
        &'a self,
        _reference: &'a TerminalReference,
        max_lines: usize,
    ) -> BoxFuture<'a, Vec<String>> {
        let mut lines = self.tail.lock_unpoisoned().clone();
        if lines.len() > max_lines {
            lines.drain(0..lines.len() - max_lines);
        }
        Box::pin(async move { lines })
    }

    fn is_observed_by_device<'a>(
        &'a self,
        _reference: &'a TerminalReference,
    ) -> BoxFuture<'a, bool> {
        let observed = self.observed.load(Ordering::SeqCst);
        Box::pin(async move { observed })
    }

    fn set_on_device_observe(&self, callback: DeviceObserveCallback) {
        *self.on_observe.lock_unpoisoned() = Some(callback);
    }
}

/// Fake DeviceAccessPort with trusted device set and DeviceRevoked event dispatch.
#[derive(Default)]
pub(crate) struct FakeAccess {
    trusted: Mutex<HashSet<DeviceId>>,
    subscribers: Mutex<Vec<mpsc::Sender<AccessEvent>>>,
}

impl FakeAccess {
    pub(crate) fn new() -> Self {
        Self::default()
    }

    pub(crate) fn add_trusted(&self, device: DeviceId) {
        self.trusted.lock_unpoisoned().insert(device);
    }

    pub(crate) fn revoke(&self, device: &DeviceId) {
        self.trusted.lock_unpoisoned().remove(device);
        let mut subscribers = self.subscribers.lock_unpoisoned();
        subscribers.retain(|tx| {
            tx.try_send(AccessEvent::DeviceRevoked(device.clone()))
                .is_ok()
        });
    }

    pub(crate) fn trusted_ids(&self) -> Vec<DeviceId> {
        self.trusted.lock_unpoisoned().iter().cloned().collect()
    }
}

impl DeviceAccessPort for FakeAccess {
    fn trusted_device_ids(&self) -> BoxFuture<'_, Vec<DeviceId>> {
        Box::pin(std::future::ready(
            self.trusted.lock_unpoisoned().iter().cloned().collect(),
        ))
    }

    fn is_trusted<'a>(&'a self, device_id: &'a DeviceId) -> BoxFuture<'a, bool> {
        Box::pin(std::future::ready(
            self.trusted.lock_unpoisoned().contains(device_id),
        ))
    }

    fn subscribe_access_events(&self) -> mpsc::Receiver<AccessEvent> {
        let (tx, rx) = mpsc::channel(64);
        self.subscribers.lock_unpoisoned().push(tx);
        rx
    }
}

/// Fake LinkedEnvironmentPort; tests set the linked Environment identity explicitly.
#[derive(Default)]
pub(crate) struct FakeLink {
    pub(crate) reads: AtomicUsize,
    current: Mutex<Option<LinkedEnvironment>>,
}

impl FakeLink {
    pub(crate) fn new() -> Self {
        Self::default()
    }

    pub(crate) fn set_linked(&self, env_id: &str, service_origin: &str) {
        let signer = EnvironmentSigner::generate().unwrap();
        let identity_pkcs8: SecretBytes = signer.pkcs8_der().clone();
        *self.current.lock_unpoisoned() = Some(LinkedEnvironment {
            environment_id: EnvironmentId::try_from(env_id.to_owned()).unwrap(),
            service_origin: service_origin.to_owned(),
            unlinked_at: None,
            identity_pkcs8: Some(identity_pkcs8),
        });
    }
}

impl LinkedEnvironmentPort for FakeLink {
    fn linked_environment(&self) -> BoxFuture<'_, Option<LinkedEnvironment>> {
        self.reads.fetch_add(1, Ordering::Relaxed);
        Box::pin(async move { self.current.lock_unpoisoned().clone() })
    }
}

/// Stub BotPushSnapshotPort for Bot alert and Live Activity tests.
#[derive(Default)]
pub(crate) struct StubBots {
    pub alerts: Mutex<Vec<BotPushAlert>>,
    pub live_activity: Mutex<BotLiveActivitySummary>,
}

impl BotPushSnapshotPort for StubBots {
    fn list_alerts(&self) -> Vec<BotPushAlert> {
        self.alerts.lock_unpoisoned().clone()
    }

    fn live_activity(&self) -> BotLiveActivitySummary {
        self.live_activity.lock_unpoisoned().clone()
    }
}

#[derive(Debug, Clone)]
pub(crate) struct RecordedHttpRequest {
    pub method: String,
    pub path: String,
    pub auth: Option<String>,
    pub body: String,
}

pub(crate) type MockHttpHandler = Arc<dyn Fn(&RecordedHttpRequest) -> (u16, String) + Send + Sync>;

pub(crate) struct MockHttp {
    pub origin: Url,
    pub recorded: Arc<Mutex<Vec<RecordedHttpRequest>>>,
    task: tokio::task::JoinHandle<()>,
}

impl MockHttp {
    pub(crate) async fn start(handler: MockHttpHandler) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let recorded = Arc::new(Mutex::new(Vec::new()));
        let rec_clone = Arc::clone(&recorded);
        let task = tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let rec = Arc::clone(&rec_clone);
                let h = Arc::clone(&handler);
                tokio::spawn(async move {
                    let mut buf = Vec::new();
                    let mut tmp = [0u8; 4096];
                    let mut header_end = None;
                    let mut content_length = 0usize;
                    loop {
                        let Ok(n) = stream.read(&mut tmp).await else {
                            return;
                        };
                        if n == 0 {
                            break;
                        }
                        buf.extend_from_slice(&tmp[..n]);
                        if header_end.is_none()
                            && let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n")
                        {
                            header_end = Some(pos + 4);
                            let headers_str = String::from_utf8_lossy(&buf[..pos]);
                            for line in headers_str.lines() {
                                if let Some((k, v)) = line.split_once(':')
                                    && k.trim().eq_ignore_ascii_case("content-length")
                                {
                                    content_length = v.trim().parse().unwrap_or(0);
                                }
                            }
                        }
                        if let Some(end) = header_end
                            && buf.len() >= end + content_length
                        {
                            break;
                        }
                    }
                    let Some(end) = header_end else {
                        return;
                    };
                    let head = String::from_utf8_lossy(&buf[..end - 4]).into_owned();
                    let body =
                        String::from_utf8_lossy(&buf[end..(end + content_length).min(buf.len())])
                            .into_owned();
                    let mut lines = head.lines();
                    let first = lines.next().unwrap_or("");
                    let mut parts = first.split_whitespace();
                    let method = parts.next().unwrap_or("").to_owned();
                    let path = parts.next().unwrap_or("").to_owned();
                    let mut auth = None;
                    for line in lines {
                        if let Some((k, v)) = line.split_once(':')
                            && k.trim().eq_ignore_ascii_case("authorization")
                        {
                            auth = Some(v.trim().to_owned());
                        }
                    }
                    let req = RecordedHttpRequest {
                        method,
                        path,
                        auth,
                        body,
                    };
                    let (status, resp_body) = h(&req);
                    rec.lock_unpoisoned().push(req);
                    let resp = format!(
                        "HTTP/1.1 {status} OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{resp_body}",
                        resp_body.len()
                    );
                    let _ = stream.write_all(resp.as_bytes()).await;
                });
            }
        });
        Self {
            origin: Url::parse(&format!("http://127.0.0.1:{}", addr.port())).unwrap(),
            recorded,
            task,
        }
    }

    pub(crate) fn stop(self) {
        self.task.abort();
    }
}

pub(crate) fn decrypt_sealed(key_bytes: &[u8; 32], registration: &str, sealed_b64: &str) -> Value {
    let packet = STANDARD.decode(sealed_b64).unwrap();
    let iv: [u8; 12] = packet[..12].try_into().unwrap();
    let mut ct_tag = packet[12..].to_vec();
    let key = LessSafeKey::new(UnboundKey::new(&AES_256_GCM, key_bytes).unwrap());
    let plain = key
        .open_in_place(
            Nonce::assume_unique_for_key(iv),
            Aad::from(
                sigo_notifications::push_associated_data(&registration.parse().unwrap()).as_bytes(),
            ),
            &mut ct_tag,
        )
        .unwrap();
    serde_json::from_slice(plain).unwrap()
}

pub(crate) fn clock_now(clock: &Arc<FakeClock>) -> UnixMs {
    clock.now()
}

pub(crate) fn parse_device(seed: char) -> DeviceId {
    device_id(seed)
}
