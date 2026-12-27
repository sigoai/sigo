//! Owner-only bounded rotating `tracing` log sink with credential and terminal-content redaction
//! (ADR-0072).
//!
//! Design constraints:
//! - Synchronous `Mutex`-guarded writer with ZERO background threads and ZERO timers so daemon
//!   idle wakeups remain 0/min and idle physical footprint stays minimal.
//! - Log directory is created/verified `0700` and every active/rotated log file is created `0600`
//!   with `O_NOFOLLOW` so logs are never world-readable even briefly and symlinks cannot redirect
//!   writes.
//! - Redaction runs at the sink boundary on every formatted record before hitting disk, preventing
//!   accidental leaks from either Sigo crates or third-party dependencies (`hyper`, `reqwest`, etc.).

mod core;

pub use core::{CoreLog, CoreLogEntry, CoreLogRecord, MAX_LOG_ENTRIES};

use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::str::FromStr;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt};

use sigo_types::sync::MutexExt;
use tracing::level_filters::LevelFilter;
use tracing::{Level, Metadata, Subscriber};
use tracing_subscriber::Layer;
use tracing_subscriber::filter::{FilterExt, Targets, filter_fn};
use tracing_subscriber::fmt::MakeWriter;
use tracing_subscriber::layer::SubscriberExt;

/// Subdirectory inside `<state_dir>` storing Host daemon and Runtime logs (`0700`).
pub const DAEMON_LOG_DIR_NAME: &str = "logs";

/// Active Host daemon `tracing` log filename inside `<state_dir>/logs/` (`0600`).
pub const DAEMON_LOG_FILE_NAME: &str = "daemon.log";

/// Active Runtime `tracing` log filename inside `<state_dir>/logs/` (`0600`). Runtime is a separate
/// process, and two processes cannot rotate one file.
pub const RUNTIME_LOG_FILE_NAME: &str = "runtime.log";

/// Active Desktop native `tracing` log filename inside `<state_dir>/logs/` (`0600`).
pub const DESKTOP_LOG_FILE_NAME: &str = "desktop.log";

/// Desktop log files retained: today's and six earlier ones.
pub const DESKTOP_MAX_LOG_FILES: usize = 7;

/// Default maximum bytes per log file before rotating (5 MiB).
pub const DEFAULT_MAX_LOG_FILE_BYTES: u64 = 5 * 1024 * 1024;

/// Default maximum number of log files retained (1 active + 4 rotated = 25 MiB ceiling).
pub const DEFAULT_MAX_LOG_FILES: usize = 5;

/// Hard per-record line cap to prevent oversized error messages from exhausting disk space.
pub const MAX_LOG_LINE_BYTES: usize = 4 * 1024;

/// Minimum allowed rotation size when overridden via `SIGO_LOG_MAX_BYTES`.
const MIN_LOG_FILE_BYTES: u64 = 1024;

/// Maximum allowed rotation size when overridden via `SIGO_LOG_MAX_BYTES` (50 MiB).
const MAX_ALLOWED_LOG_FILE_BYTES: u64 = 50 * 1024 * 1024;

/// Maximum retained rotated files when overridden via `SIGO_LOG_MAX_FILES`.
const MAX_ALLOWED_LOG_FILES: usize = 20;

/// Configuration for the bounded owner-only rotating log sink.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LogRotationConfig {
    pub log_path: PathBuf,
    pub max_file_bytes: u64,
    pub max_files: usize,
    /// Also starts a new file on the first record of each UTC day.
    pub daily: bool,
}

impl LogRotationConfig {
    /// Builds the default `<state_dir>/logs/daemon.log` rotation config, honoring optional
    /// `SIGO_LOG_MAX_BYTES` and `SIGO_LOG_MAX_FILES` overrides (clamped to safe bounds).
    pub fn for_state_dir(state_dir: &Path) -> Self {
        Self::for_log_path(daemon_log_path(state_dir), DEFAULT_MAX_LOG_FILES)
    }

    /// Builds the `<state_dir>/logs/desktop.log` config: a new file each day, seven files kept. The
    /// size limit still applies, so a repeating failure cannot fill the disk within one day.
    pub fn for_desktop(state_dir: &Path) -> Self {
        Self {
            daily: true,
            ..Self::for_log_path(desktop_log_path(state_dir), DESKTOP_MAX_LOG_FILES)
        }
    }

    /// Builds the same rotation config for another log file.
    fn for_log_path(log_path: PathBuf, default_max_files: usize) -> Self {
        let max_file_bytes = std::env::var("SIGO_LOG_MAX_BYTES")
            .ok()
            .and_then(|v| v.parse::<u64>().ok())
            .map_or(DEFAULT_MAX_LOG_FILE_BYTES, |v| {
                v.clamp(MIN_LOG_FILE_BYTES, MAX_ALLOWED_LOG_FILE_BYTES)
            });
        let max_files = std::env::var("SIGO_LOG_MAX_FILES")
            .ok()
            .and_then(|v| v.parse::<usize>().ok())
            .map_or(default_max_files, |v| v.clamp(1, MAX_ALLOWED_LOG_FILES));
        Self {
            log_path,
            max_file_bytes,
            max_files,
            daily: false,
        }
    }
}

/// Returns the canonical path `<state_dir>/logs/daemon.log`.
pub fn daemon_log_path(state_dir: &Path) -> PathBuf {
    state_dir
        .join(DAEMON_LOG_DIR_NAME)
        .join(DAEMON_LOG_FILE_NAME)
}

/// Returns the canonical path `<state_dir>/logs/runtime.log`.
pub fn runtime_log_path(state_dir: &Path) -> PathBuf {
    state_dir
        .join(DAEMON_LOG_DIR_NAME)
        .join(RUNTIME_LOG_FILE_NAME)
}

/// Returns the canonical path `<state_dir>/logs/desktop.log`.
pub fn desktop_log_path(state_dir: &Path) -> PathBuf {
    state_dir
        .join(DAEMON_LOG_DIR_NAME)
        .join(DESKTOP_LOG_FILE_NAME)
}

/// Returns the rotated file path for `generation` (`1` -> `daemon.log.1`, etc.).
pub fn rotated_log_path(base: &Path, generation: usize) -> PathBuf {
    let mut os = base.as_os_str().to_os_string();
    os.push(format!(".{generation}"));
    PathBuf::from(os)
}

fn utc_day(at: SystemTime) -> u64 {
    at.duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_secs() / (24 * 60 * 60))
}

/// Redacts one formatted record and bounds its length.
fn sanitize_record(raw: &[u8]) -> String {
    let mut sanitized = redact_log_message(&String::from_utf8_lossy(raw));
    if sanitized.len() > MAX_LOG_LINE_BYTES {
        let suffix = "...[truncated]\n";
        let budget = MAX_LOG_LINE_BYTES.saturating_sub(suffix.len());
        let mut cut = budget.min(sanitized.len());
        while cut > 0 && !sanitized.is_char_boundary(cut) {
            cut -= 1;
        }
        sanitized.truncate(cut);
        sanitized.push_str(suffix);
    }
    sanitized
}

struct SinkState {
    config: LogRotationConfig,
    file: File,
    current_size: u64,
    /// UTC day of the newest record in the active file.
    current_day: u64,
}

impl SinkState {
    fn open(config: LogRotationConfig) -> io::Result<Self> {
        let max_files = config.max_files.max(1);
        let max_file_bytes = config.max_file_bytes.max(128);
        let normalized = LogRotationConfig {
            log_path: config.log_path,
            max_file_bytes,
            max_files,
            daily: config.daily,
        };
        if let Some(parent) = normalized.log_path.parent() {
            ensure_owner_only_dir(parent)?;
        }
        let (file, current_size) = open_owner_only_log_file(&normalized.log_path)?;
        let current_day = utc_day(file.metadata()?.modified()?);
        Ok(Self {
            config: normalized,
            file,
            current_size,
            current_day,
        })
    }

    fn write_record(&mut self, raw: &[u8], now: SystemTime) -> io::Result<()> {
        let sanitized = sanitize_record(raw);
        self.write_sanitized(&sanitized, now)
    }

    fn write_sanitized(&mut self, sanitized: &str, now: SystemTime) -> io::Result<()> {
        let bytes = sanitized.as_bytes();
        let next_size = self.current_size.saturating_add(bytes.len() as u64);
        let day = utc_day(now);
        let new_day = self.config.daily && day != self.current_day;
        if self.current_size > 0 && (new_day || next_size > self.config.max_file_bytes) {
            self.rotate()?;
        }
        self.current_day = day;
        self.file.write_all(bytes)?;
        self.file.flush()?;
        self.current_size = self.current_size.saturating_add(bytes.len() as u64);
        Ok(())
    }

    fn rotate(&mut self) -> io::Result<()> {
        let _ = self.file.flush();
        let max_files = self.config.max_files;
        if max_files <= 1 {
            // Single-file bounded mode: replace the active file cleanly.
            let _ = fs::remove_file(&self.config.log_path);
            let (file, size) = open_owner_only_log_file(&self.config.log_path)?;
            self.file = file;
            self.current_size = size;
            return Ok(());
        }

        // Remove the oldest generation that would exceed `max_files`.
        let oldest = rotated_log_path(&self.config.log_path, max_files - 1);
        let _ = fs::remove_file(&oldest);

        // Shift `.(N-2)` -> `.(N-1)` down to `.1` -> `.2`.
        for generation in (1..(max_files - 1)).rev() {
            let from = rotated_log_path(&self.config.log_path, generation);
            let to = rotated_log_path(&self.config.log_path, generation + 1);
            if from.exists() {
                let _ = fs::rename(&from, &to);
            }
        }

        // Move active log -> `.1`.
        let first_rotated = rotated_log_path(&self.config.log_path, 1);
        let _ = fs::rename(&self.config.log_path, &first_rotated);

        let (file, size) = open_owner_only_log_file(&self.config.log_path)?;
        self.file = file;
        self.current_size = size;
        Ok(())
    }
}

/// Thread-safe `tracing` `MakeWriter` backed by an owner-only size-rotating redacting file sink.
#[derive(Clone)]
pub struct RotatingOwnerLogWriter {
    state: Arc<Mutex<SinkState>>,
}

impl RotatingOwnerLogWriter {
    pub fn new(config: LogRotationConfig) -> io::Result<Self> {
        let state = SinkState::open(config)?;
        Ok(Self {
            state: Arc::new(Mutex::new(state)),
        })
    }
}

/// Receives one redacted record: its level, target and text. Desktop passes it on to NSH.
pub type LogForwarder = fn(Level, &str, &str);

enum EventSink {
    File(Arc<Mutex<SinkState>>),
    Desktop(DesktopWriter),
    Forward {
        forward: LogForwarder,
        level: Level,
        target: String,
    },
}

/// Line-buffered per-event writer returned by [`RotatingOwnerLogWriter::make_writer`].
///
/// Buffers the single formatted `tracing` event in memory and flushes it atomically through the
/// redactor on `Drop` so multi-write events (timestamp + level + target + fields) cannot split a
/// secret across two separate `write()` calls.
pub struct RedactingEventWriter {
    sink: EventSink,
    buffer: Vec<u8>,
}

impl RedactingEventWriter {
    fn new(sink: EventSink) -> Self {
        Self {
            sink,
            buffer: Vec::with_capacity(256),
        }
    }
}

impl Write for RedactingEventWriter {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        // Bound in-memory buffer slightly above MAX_LOG_LINE_BYTES so pathological inputs cannot
        // allocate unbounded RAM before redaction/truncation.
        let cap = MAX_LOG_LINE_BYTES.saturating_mul(4);
        if self.buffer.len() < cap {
            let take = (cap - self.buffer.len()).min(buf.len());
            self.buffer.extend(buf.iter().take(take));
        }
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

impl Drop for RedactingEventWriter {
    fn drop(&mut self) {
        if self.buffer.is_empty() {
            return;
        }
        match &self.sink {
            EventSink::File(state) => {
                let _ = state
                    .lock_unpoisoned()
                    .write_record(&self.buffer, SystemTime::now());
            }
            EventSink::Desktop(writer) => {
                let record = sanitize_record(&self.buffer);
                if let Some(sender) = writer.0.lock_unpoisoned().as_ref() {
                    let _ = sender.try_send((record, SystemTime::now()));
                }
            }
            EventSink::Forward {
                forward,
                level,
                target,
            } => forward(*level, target, sanitize_record(&self.buffer).trim_end()),
        }
    }
}

impl<'a> MakeWriter<'a> for RotatingOwnerLogWriter {
    type Writer = RedactingEventWriter;

    fn make_writer(&'a self) -> Self::Writer {
        RedactingEventWriter::new(EventSink::File(Arc::clone(&self.state)))
    }
}

struct ForwardingWriter(LogForwarder);

impl<'a> MakeWriter<'a> for ForwardingWriter {
    type Writer = RedactingEventWriter;

    fn make_writer(&'a self) -> Self::Writer {
        self.writer(Level::WARN, "")
    }

    fn make_writer_for(&'a self, metadata: &Metadata<'_>) -> Self::Writer {
        self.writer(*metadata.level(), metadata.target())
    }
}

impl ForwardingWriter {
    fn writer(&self, level: Level, target: &str) -> RedactingEventWriter {
        RedactingEventWriter::new(EventSink::Forward {
            forward: self.0,
            level,
            target: target.to_owned(),
        })
    }
}

/// Parses a `SIGO_LOG` / `RUST_LOG` filter string into `tracing_subscriber::filter::Targets`
/// without pulling in `regex`.
///
/// Defaults to `info` for Sigo crates and `warn` for noisy transport crates (`h2`, `hyper`,
/// `rustls`, `tungstenite`).
pub fn parse_log_filter(spec: Option<&str>) -> Targets {
    if let Some(raw) = spec.map(str::trim).filter(|s| !s.is_empty())
        && let Ok(parsed) = Targets::from_str(raw)
    {
        return parsed;
    }
    Targets::new()
        .with_default(LevelFilter::INFO)
        .with_target("h2", LevelFilter::WARN)
        .with_target("hyper", LevelFilter::WARN)
        .with_target("hyper_util", LevelFilter::WARN)
        .with_target("rustls", LevelFilter::WARN)
        .with_target("tungstenite", LevelFilter::WARN)
}

/// Builds a `tracing::Subscriber` writing redacted, ANSI-free structured events to the owner-only
/// bounded rotating sink.
pub fn build_daemon_subscriber(
    config: LogRotationConfig,
    filter_spec: Option<&str>,
) -> io::Result<impl Subscriber + Send + Sync> {
    let writer = RotatingOwnerLogWriter::new(config)?;
    let filter = parse_log_filter(filter_spec);
    let fmt_layer = tracing_subscriber::fmt::layer()
        .with_writer(writer)
        .with_ansi(false)
        .with_target(true)
        .with_level(true)
        .with_thread_ids(false)
        .with_thread_names(false);
    Ok(tracing_subscriber::registry().with(filter).with(fmt_layer))
}

/// Installs the global `tracing` subscriber for long-lived `sigo daemon run` execution.
///
/// NEVER call this on fast synchronous CLI commands (`--help`, `version`, `completion`, `status`)
/// so CLI cold-start budgets remain untouched (ADR-0072).
pub fn init_daemon_logging(state_dir: &Path) -> io::Result<()> {
    let config = LogRotationConfig::for_state_dir(state_dir);
    let subscriber = build_daemon_subscriber(config, env_filter_spec().as_deref())?;
    let _ = tracing::subscriber::set_global_default(subscriber);
    Ok(())
}

/// Installs the global `tracing` subscriber of the on-demand Runtime process, which writes to
/// [`runtime_log_path`] under the same bounds, permissions, and redaction as the Host daemon.
pub fn init_runtime_logging(state_dir: &Path) -> io::Result<()> {
    let config =
        LogRotationConfig::for_log_path(runtime_log_path(state_dir), DEFAULT_MAX_LOG_FILES);
    let subscriber = build_runtime_subscriber(config, env_filter_spec().as_deref())?;
    let _ = tracing::subscriber::set_global_default(subscriber);
    Ok(())
}

/// Installs the global `tracing` subscriber of the Desktop native layer, which writes to
/// [`desktop_log_path`] and hands every warning and error to `forward`. When the file cannot be
/// opened, warnings are still forwarded and the error is returned.
/// Desktop owns the worker outside the global subscriber. A full queue drops
/// file records so a slow disk cannot stall AppKit or terminal rendering.
#[derive(Clone)]
struct DesktopWriter(Arc<Mutex<Option<DesktopSender>>>);

type DesktopSender = std::sync::mpsc::SyncSender<(String, SystemTime)>;

impl<'a> MakeWriter<'a> for DesktopWriter {
    type Writer = RedactingEventWriter;

    fn make_writer(&'a self) -> Self::Writer {
        RedactingEventWriter::new(EventSink::Desktop(self.clone()))
    }
}

/// Stops submissions and flushes accepted records before Desktop shuts down.
pub struct DesktopLogGuard {
    writer: DesktopWriter,
    worker: Option<std::thread::JoinHandle<()>>,
}

impl Drop for DesktopLogGuard {
    fn drop(&mut self) {
        self.writer.0.lock_unpoisoned().take();
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

pub fn init_desktop_logging(
    state_dir: &Path,
    forward: LogForwarder,
) -> io::Result<DesktopLogGuard> {
    let config = LogRotationConfig::for_desktop(state_dir);
    match build_desktop_subscriber(config, env_filter_spec().as_deref(), forward) {
        Ok((subscriber, guard)) => {
            let _ = tracing::subscriber::set_global_default(subscriber);
            Ok(guard)
        }
        Err(err) => {
            let subscriber = tracing_subscriber::registry().with(forward_layer(forward));
            let _ = tracing::subscriber::set_global_default(subscriber);
            Err(err)
        }
    }
}

/// Builds the Desktop subscriber. `filter_spec` applies to the file only, so narrowing it to one
/// crate never hides a warning from `forward`.
pub fn build_desktop_subscriber(
    config: LogRotationConfig,
    filter_spec: Option<&str>,
    forward: LogForwarder,
) -> io::Result<(impl Subscriber + Send + Sync, DesktopLogGuard)> {
    let mut sink = SinkState::open(config)?;
    let (sender, receiver) = std::sync::mpsc::sync_channel::<(String, SystemTime)>(256);
    #[expect(
        clippy::disallowed_methods,
        reason = "Desktop owns and joins a dedicated worker for file rotation and flushes"
    )]
    let worker = std::thread::Builder::new()
        .name("sigo-desktop-log".into())
        .spawn(move || {
            while let Ok((record, now)) = receiver.recv() {
                let _ = sink.write_sanitized(&record, now);
            }
        })?;
    let writer = DesktopWriter(Arc::new(Mutex::new(Some(sender))));
    let guard = DesktopLogGuard {
        writer: writer.clone(),
        worker: Some(worker),
    };
    let file_filter = parse_log_filter(filter_spec).and(filter_fn(is_sigo_event_or_warning));
    let file_layer = tracing_subscriber::fmt::layer()
        .with_writer(writer)
        .with_ansi(false)
        .with_filter(file_filter);
    let subscriber = tracing_subscriber::registry()
        .with(file_layer)
        .with(forward_layer(forward));
    Ok((subscriber, guard))
}

/// Formats warnings and errors without time, level and target: the receiver adds its own.
fn forward_layer<S>(forward: LogForwarder) -> impl Layer<S> + Send + Sync
where
    S: Subscriber + for<'span> tracing_subscriber::registry::LookupSpan<'span>,
{
    tracing_subscriber::fmt::layer()
        .with_writer(ForwardingWriter(forward))
        .with_ansi(false)
        .without_time()
        .with_level(false)
        .with_target(false)
        .with_filter(filter_fn(is_forwarded))
}

/// Warnings and errors, and the spans that say which connection or lane they belong to.
fn is_forwarded(metadata: &Metadata<'_>) -> bool {
    let sigo_span = metadata.is_span() && metadata.target().starts_with("sigo");
    *metadata.level() <= if sigo_span { Level::INFO } else { Level::WARN }
}

fn build_runtime_subscriber(
    config: LogRotationConfig,
    filter_spec: Option<&str>,
) -> io::Result<impl Subscriber + Send + Sync> {
    Ok(build_daemon_subscriber(config, filter_spec)?.with(filter_fn(is_sigo_event_or_warning)))
}

/// Runtime and Desktop send credentials and agent output through HTTP crates. Their verbose events can
/// contain headers and bodies in forms the redactor does not know, so `SIGO_LOG` cannot enable them.
fn is_sigo_event_or_warning(metadata: &Metadata<'_>) -> bool {
    metadata.target().starts_with("sigo") || *metadata.level() <= Level::WARN
}

fn env_filter_spec() -> Option<String> {
    ["SIGO_LOG", "RUST_LOG"]
        .into_iter()
        .filter_map(|name| std::env::var(name).ok())
        .find(|spec| !spec.trim().is_empty())
}

/// Reads the last `max_lines` from `<state_dir>/logs/daemon.log` (seamlessly spanning rotated
/// `.1`, `.2`, ... files when the active file has fewer than `max_lines` lines).
pub fn read_daemon_log_tail(state_dir: &Path, max_lines: usize) -> io::Result<String> {
    if max_lines == 0 {
        return Ok(String::new());
    }
    let active = daemon_log_path(state_dir);
    let mut files = Vec::new();
    for generation in (1..MAX_ALLOWED_LOG_FILES).rev() {
        let rotated = rotated_log_path(&active, generation);
        if rotated.is_file() {
            files.push(rotated);
        }
    }
    if active.is_file() {
        files.push(active);
    }
    if files.is_empty() {
        return Ok(String::new());
    }

    let mut all_lines: Vec<String> = Vec::new();
    let mut ends_with_newline = false;
    for path in files {
        let contents = match fs::read_to_string(&path) {
            Ok(text) => text,
            Err(err) if err.kind() == io::ErrorKind::NotFound => continue,
            Err(err) => return Err(err),
        };
        ends_with_newline = contents.ends_with('\n');
        for line in contents.lines() {
            all_lines.push(line.to_owned());
        }
    }
    let start = all_lines.len().saturating_sub(max_lines);
    let mut out = all_lines.get(start..).unwrap_or_default().join("\n");
    if !out.is_empty() && ends_with_newline {
        out.push('\n');
    }
    Ok(out)
}

fn ensure_owner_only_dir(dir: &Path) -> io::Result<()> {
    match fs::symlink_metadata(dir) {
        Ok(meta) => {
            if !meta.file_type().is_dir() {
                return Err(io::Error::new(
                    io::ErrorKind::PermissionDenied,
                    format!("log directory must be a real directory: {}", dir.display()),
                ));
            }
            #[cfg(unix)]
            {
                if meta.uid() != sigo_platform::host::effective_user_id() {
                    return Err(io::Error::new(
                        io::ErrorKind::PermissionDenied,
                        format!("log directory has wrong owner: {}", dir.display()),
                    ));
                }
                if (meta.permissions().mode() & 0o777) != 0o700 {
                    fs::set_permissions(dir, fs::Permissions::from_mode(0o700))?;
                }
            }
            Ok(())
        }
        Err(err) if err.kind() == io::ErrorKind::NotFound => {
            let mut builder = fs::DirBuilder::new();
            builder.recursive(true);
            #[cfg(unix)]
            builder.mode(0o700);
            builder.create(dir)?;
            #[cfg(unix)]
            fs::set_permissions(dir, fs::Permissions::from_mode(0o700))?;
            Ok(())
        }
        Err(err) => Err(err),
    }
}

fn open_owner_only_log_file(path: &Path) -> io::Result<(File, u64)> {
    if let Ok(meta) = fs::symlink_metadata(path) {
        if !meta.file_type().is_file() {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                format!("log path must be a regular file: {}", path.display()),
            ));
        }
        #[cfg(unix)]
        if meta.uid() != sigo_platform::host::effective_user_id() {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                format!("log file has wrong owner: {}", path.display()),
            ));
        }
    }

    let mut opts = OpenOptions::new();
    opts.create(true).append(true);
    #[cfg(unix)]
    {
        opts.mode(0o600);
        opts.custom_flags(libc::O_NOFOLLOW);
    }
    let file = opts.open(path)?;
    #[cfg(unix)]
    file.set_permissions(fs::Permissions::from_mode(0o600))?;
    let len = file.metadata()?.len();
    Ok((file, len))
}

/// Scrubs credentials, private keys, session cookies, auth headers, ANSI/VT escape sequences,
/// and terminal content fields from a log record before it is written to disk.
pub fn redact_log_message(input: &str) -> String {
    let step1 = strip_terminal_escapes_and_controls(input);
    let step2 = redact_pem_private_keys(&step1);
    let step3 = redact_pat_tokens(&redact_telegram_urls(&step2));
    let step4 = redact_auth_schemes(&step3);
    let step5 = redact_cookie_headers(&step4);
    redact_sensitive_key_values(&step5)
}

fn strip_terminal_escapes_and_controls(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;
    while let Some(&b) = bytes.get(i) {
        if b == 0x1b {
            // Strip CSI (`ESC [ ... final`), OSC (`ESC ] ... BEL|ST`), or 2-byte ESC sequence.
            i += 1;
            if let Some(&introducer) = bytes.get(i) {
                match introducer {
                    b'[' => {
                        i += 1;
                        while bytes
                            .get(i)
                            .is_some_and(|byte| !(0x40..=0x7e).contains(byte))
                        {
                            i += 1;
                        }
                        if i < bytes.len() {
                            i += 1;
                        }
                    }
                    b']' => {
                        i += 1;
                        while let Some(&byte) = bytes.get(i) {
                            if byte == 0x07 {
                                i += 1;
                                break;
                            }
                            if byte == 0x1b && bytes.get(i + 1) == Some(&b'\\') {
                                i += 2;
                                break;
                            }
                            i += 1;
                        }
                    }
                    _ => {
                        i += 1;
                    }
                }
            }
            continue;
        }
        if b < 0x20 && !matches!(b, b'\n' | b'\r' | b'\t') || b == 0x7f {
            i += 1;
            continue;
        }
        let ch = input[i..].chars().next().unwrap_or('\u{FFFD}');
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn redact_pem_private_keys(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(begin_pos) = rest.find("-----BEGIN ") {
        let after_begin = &rest[begin_pos..];
        let Some(header_end) = after_begin.find("-----") else {
            break;
        };
        let header_after_first = &after_begin[header_end + 5..];
        let Some(second_dashes) = header_after_first.find("-----") else {
            break;
        };
        let label = &header_after_first[..second_dashes];
        let full_header_len = header_end + 5 + second_dashes + 5;
        if !label.to_ascii_uppercase().contains("PRIVATE KEY") {
            out.push_str(&rest[..begin_pos + full_header_len]);
            rest = &rest[begin_pos + full_header_len..];
            continue;
        }

        out.push_str(&rest[..begin_pos]);
        out.push_str("[REDACTED:private_key]");
        let body = &after_begin[full_header_len..];
        let end_marker = format!("-----END {label}-----");
        if let Some(end_pos) = body.find(&end_marker) {
            rest = &body[end_pos + end_marker.len()..];
        } else if let Some(nl) = body.find('\n') {
            rest = &body[nl..];
        } else {
            rest = "";
        }
    }
    out.push_str(rest);
    out
}

fn redact_telegram_urls(input: &str) -> String {
    const PREFIX: &str = "/bot";
    let mut output = String::new();
    let mut rest = input;
    while let Some((before, after)) = rest.split_once(PREFIX) {
        output.push_str(before);
        output.push_str(PREFIX);
        rest = after;
        let Some((id, secret)) = rest.split_once(':') else {
            break;
        };
        if id.is_empty() || !id.bytes().all(|b| b.is_ascii_digit()) {
            continue;
        }
        let len = secret
            .bytes()
            .take_while(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
            .count();
        output.push_str("[redacted]");
        rest = &secret[len..];
    }
    output.push_str(rest);
    output
}

fn redact_pat_tokens(input: &str) -> String {
    const PREFIX: &str = "sigo_pat_";
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(pos) = rest.find(PREFIX) {
        out.push_str(&rest[..pos]);
        out.push_str("[REDACTED:sigo_pat]");
        let after = &rest[pos + PREFIX.len()..];
        let token_len = after.bytes().take_while(|&b| is_token_char(b)).count();
        rest = &after[token_len..];
    }
    out.push_str(rest);
    out
}

fn redact_auth_schemes(input: &str) -> String {
    let mut current = redact_scheme_case_insensitive(input, "bearer ");
    current = redact_scheme_case_insensitive(&current, "basic ");
    current
}

fn redact_scheme_case_insensitive(input: &str, scheme_lower: &str) -> String {
    let lower = input.to_ascii_lowercase();
    let mut out = String::with_capacity(input.len());
    let mut cursor = 0usize;
    let bytes = input.as_bytes();
    while let Some(rel) = lower[cursor..].find(scheme_lower) {
        let start = cursor + rel;
        let boundary_ok = !start
            .checked_sub(1)
            .and_then(|prev| bytes.get(prev))
            .is_some_and(u8::is_ascii_alphanumeric);
        let val_start = start + scheme_lower.len();
        if !boundary_ok || val_start >= bytes.len() {
            out.push_str(&input[cursor..val_start]);
            cursor = val_start;
            continue;
        }
        // Skip extra horizontal spaces after `Bearer`.
        let mut tok_start = val_start;
        while bytes.get(tok_start) == Some(&b' ') {
            tok_start += 1;
        }
        let tok_len = bytes
            .get(tok_start..)
            .unwrap_or_default()
            .iter()
            .take_while(|&&b| is_token_char(b))
            .count();
        if tok_len == 0 {
            out.push_str(&input[cursor..tok_start]);
            cursor = tok_start;
            continue;
        }
        out.push_str(&input[cursor..tok_start]);
        out.push_str("[REDACTED]");
        cursor = tok_start + tok_len;
    }
    out.push_str(&input[cursor..]);
    out
}

fn redact_cookie_headers(input: &str) -> String {
    let mut out = input.to_owned();
    for header in ["set-cookie:", "cookie:"] {
        out = redact_header_value_to_eol(&out, header);
    }
    out
}

fn redact_header_value_to_eol(input: &str, header_lower: &str) -> String {
    let lower = input.to_ascii_lowercase();
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut cursor = 0usize;
    while let Some(rel) = lower[cursor..].find(header_lower) {
        let start = cursor + rel;
        let boundary_ok = !start
            .checked_sub(1)
            .and_then(|prev| bytes.get(prev))
            .is_some_and(|prev| prev.is_ascii_alphanumeric() || *prev == b'-');
        let after_colon = start + header_lower.len();
        if !boundary_ok {
            out.push_str(&input[cursor..after_colon]);
            cursor = after_colon;
            continue;
        }
        let mut val_start = after_colon;
        while matches!(bytes.get(val_start), Some(b' ' | b'\t')) {
            val_start += 1;
        }
        // Redact until newline or closing quote/brace in structured logs.
        let mut val_end = val_start;
        while bytes
            .get(val_end)
            .is_some_and(|byte| !matches!(byte, b'\n' | b'\r' | b'"' | b'}'))
        {
            val_end += 1;
        }
        out.push_str(&input[cursor..val_start]);
        if val_end > val_start {
            out.push_str("[REDACTED]");
        }
        cursor = val_end;
    }
    out.push_str(&input[cursor..]);
    out
}

const SENSITIVE_KEYS: &[&str] = &[
    "sigo_token",
    "sigo_session",
    // One-time grant of a Live Preview link.
    "grant",
    "sigo-session",
    "better-auth.session_token",
    "__secure-better-auth.session_token",
    "authorization",
    "x-api-key",
    "api_key",
    "apikey",
    "access_token",
    "accesstoken",
    "refresh_token",
    "refreshtoken",
    "session_token",
    "sessiontoken",
    "id_token",
    "idtoken",
    "bootstrap_token",
    "bootstraptoken",
    "device_token",
    "devicetoken",
    "token",
    "local_owner_secret",
    "client_secret",
    "clientsecret",
    "shared_secret",
    "secret",
    "password",
    "passwd",
    "private_key",
    "privatekey",
    "signing_key",
    "signingkey",
    "noise_key",
    "noisekey",
    "noise_private_key",
    "static_private_key",
    "channel_key",
    "session_key",
    "cookie",
    "set-cookie",
    // Terminal content fields (defense-in-depth alongside RedactedTerminalPayload).
    "terminal_data",
    "terminal_content",
    "terminal_payload",
    "terminal_bytes",
    "pty_output",
    "pty_input",
    "pty_bytes",
    "screen_text",
    "raw_bytes",
    "raw_output",
    "raw_input",
];

fn redact_sensitive_key_values(input: &str) -> String {
    let bytes = input.as_bytes();
    let lower = input.to_ascii_lowercase();
    let lower_bytes = lower.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut i = 0usize;

    while i < bytes.len() {
        // Check if a sensitive key starts at index `i` on a valid key boundary.
        let prev_ok = i
            .checked_sub(1)
            .and_then(|prev| bytes.get(prev))
            .is_none_or(|prev| {
                matches!(
                    prev,
                    b' ' | b'\t'
                        | b'\n'
                        | b'\r'
                        | b'"'
                        | b'\''
                        | b'?'
                        | b'&'
                        | b';'
                        | b','
                        | b'{'
                        | b'('
                        | b'['
                )
            });

        if prev_ok
            && let Some((key_end, val_start, val_end)) = match_sensitive_kv(bytes, lower_bytes, i)
        {
            out.push_str(&input[i..val_start]);
            out.push_str("[REDACTED]");
            let _ = key_end;
            i = val_end;
            continue;
        }

        let ch = input[i..].chars().next().unwrap_or('\u{FFFD}');
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn match_sensitive_kv(
    bytes: &[u8],
    lower_bytes: &[u8],
    start: usize,
) -> Option<(usize, usize, usize)> {
    let matched_key = SENSITIVE_KEYS.iter().find(|key| {
        let kb = key.as_bytes();
        lower_bytes
            .get(start..)
            .is_some_and(|rest| rest.starts_with(kb))
    })?;
    let mut pos = start + matched_key.len();

    // Optional closing quote around JSON/structured key name (`"token": "..."`).
    if matches!(bytes.get(pos), Some(b'"' | b'\'')) {
        pos += 1;
    }
    // Skip optional spaces before `=` or `:`.
    while bytes.get(pos) == Some(&b' ') {
        pos += 1;
    }
    if !matches!(bytes.get(pos), Some(b'=' | b':')) {
        return None;
    }
    pos += 1; // consume `=` or `:`
    while bytes.get(pos) == Some(&b' ') {
        pos += 1;
    }
    let first = *bytes.get(pos)?;

    // Quoted value (`"..."` or `'...'`): redact inner content, preserving quotes.
    if matches!(first, b'"' | b'\'') {
        let quote = first;
        let val_start = pos + 1;
        let mut end = val_start;
        let mut escaped = false;
        while let Some(&b) = bytes.get(end) {
            if escaped {
                escaped = false;
                end += 1;
                continue;
            }
            if b == b'\\' {
                escaped = true;
                end += 1;
                continue;
            }
            if b == quote || b == b'\n' || b == b'\r' {
                break;
            }
            end += 1;
        }
        return Some((start + matched_key.len(), val_start, end));
    }

    // Byte slice debug form (`[72, 101, 108, ...]`): redact the entire bracketed array.
    if first == b'[' {
        let mut end = pos + 1;
        while bytes
            .get(end)
            .is_some_and(|byte| !matches!(byte, b']' | b'\n'))
        {
            end += 1;
        }
        if bytes.get(end) == Some(&b']') {
            end += 1;
        }
        return Some((start + matched_key.len(), pos, end));
    }

    // Unquoted value: consume until whitespace or structural delimiter.
    let val_start = pos;
    let mut end = val_start;
    while bytes.get(end).is_some_and(|byte| {
        !matches!(
            byte,
            b' ' | b'\t' | b'\n' | b'\r' | b'&' | b';' | b',' | b'}' | b')' | b'"' | b'\''
        )
    }) {
        end += 1;
    }
    if end == val_start {
        return None;
    }
    Some((start + matched_key.len(), val_start, end))
}

fn is_token_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-' | b'~' | b'+' | b'/' | b'=')
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use sigo_types::RedactedTerminalPayload;

    use super::*;

    fn temp_state(prefix: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = PathBuf::from("/tmp").join(format!("{prefix}-{}-{nanos}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        #[cfg(unix)]
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).unwrap();
        dir
    }

    #[test]
    fn rotating_sink_enforces_owner_only_permissions_and_bounds_rotation() {
        let state = temp_state("sigo-log-rot");
        let log_path = daemon_log_path(&state);
        let config = LogRotationConfig {
            log_path: log_path.clone(),
            max_file_bytes: 512,
            max_files: 3,
            daily: false,
        };
        let subscriber = build_daemon_subscriber(config, Some("trace")).unwrap();

        tracing::subscriber::with_default(subscriber, || {
            for idx in 0..40 {
                tracing::info!(iteration = idx, "daemon heartbeat event payload marker");
            }
        });

        let log_dir = log_path.parent().unwrap();
        #[cfg(unix)]
        {
            let dir_mode = fs::symlink_metadata(log_dir).unwrap().permissions().mode() & 0o777;
            assert_eq!(dir_mode, 0o700, "log directory must be 0700");
        }

        // Active + up to 2 rotated files (`daemon.log`, `daemon.log.1`, `daemon.log.2`) exist,
        // and `.3` must never exist when `max_files = 3`.
        assert!(log_path.is_file());
        assert!(rotated_log_path(&log_path, 1).is_file());
        assert!(rotated_log_path(&log_path, 2).is_file());
        assert!(!rotated_log_path(&log_path, 3).exists());

        #[cfg(unix)]
        for path in [
            log_path.clone(),
            rotated_log_path(&log_path, 1),
            rotated_log_path(&log_path, 2),
        ] {
            let mode = fs::symlink_metadata(&path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600, "{} must be 0600", path.display());
            let size = fs::metadata(&path).unwrap().len();
            assert!(
                size <= 512 + 256,
                "{} exceeded bounded rotation cap: {size}",
                path.display()
            );
        }

        // `read_daemon_log_tail` reads across rotated files seamlessly.
        let tail = read_daemon_log_tail(&state, 15).unwrap();
        assert!(tail.contains("iteration=39"));
        assert!(tail.lines().count() <= 15);
        assert!(tail.lines().count() >= 5);

        let _ = fs::remove_dir_all(&state);
    }

    #[test]
    fn runtime_log_is_separate_and_drops_verbose_dependency_events() {
        let state = temp_state("sigo-runtime-log");
        let log_path = runtime_log_path(&state);
        let config = LogRotationConfig::for_log_path(log_path.clone(), DEFAULT_MAX_LOG_FILES);
        let subscriber = build_runtime_subscriber(config, Some("trace")).unwrap();

        tracing::subscriber::with_default(subscriber, || {
            tracing::debug!(target: "sigo_rpc::server", token = "owner-secret", "runtime event");
            tracing::trace!(target: "h2::codec", "x-goog-api-key: provider-secret");
            tracing::warn!(target: "hyper_util::client", "connection failed");
        });

        let contents = fs::read_to_string(&log_path).unwrap();
        assert!(contents.contains("runtime event"));
        assert!(contents.contains("connection failed"));
        assert!(!contents.contains("owner-secret") && !contents.contains("provider-secret"));
        assert!(!daemon_log_path(&state).exists());
        #[cfg(unix)]
        {
            let mode = fs::metadata(&log_path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }

        let _ = fs::remove_dir_all(&state);
    }

    fn day(number: u64) -> SystemTime {
        UNIX_EPOCH + Duration::from_secs(number * 24 * 60 * 60 + 12 * 60 * 60)
    }

    #[test]
    fn desktop_log_starts_a_file_each_day_and_keeps_seven() {
        let state = temp_state("sigo-desktop-log-days");
        let log_path = desktop_log_path(&state);
        let mut sink = SinkState::open(LogRotationConfig::for_desktop(&state)).unwrap();
        for number in 0..9 {
            sink.write_record(format!("first {number}\n").as_bytes(), day(20_000 + number))
                .unwrap();
            sink.write_record(
                format!("second {number}\n").as_bytes(),
                day(20_000 + number),
            )
            .unwrap();
        }

        assert_eq!(
            fs::read_to_string(&log_path).unwrap(),
            "first 8\nsecond 8\n"
        );
        assert_eq!(
            fs::read_to_string(rotated_log_path(&log_path, 6)).unwrap(),
            "first 2\nsecond 2\n"
        );
        assert!(!rotated_log_path(&log_path, 7).exists());
        let _ = fs::remove_dir_all(&state);
    }

    #[test]
    fn desktop_log_of_an_earlier_day_rotates_when_the_app_starts_again() {
        let state = temp_state("sigo-desktop-log-restart");
        let log_path = desktop_log_path(&state);
        let log = |message: &str| {
            let config = LogRotationConfig::for_desktop(&state);
            let (subscriber, guard) = build_desktop_subscriber(config, None, |_, _, _| {}).unwrap();
            tracing::subscriber::with_default(subscriber, || tracing::info!("{message}"));
            drop(guard);
        };
        log("yesterday");
        File::options()
            .write(true)
            .open(&log_path)
            .unwrap()
            .set_modified(SystemTime::now() - Duration::from_hours(24))
            .unwrap();
        log("today");
        log("later today");

        let active = fs::read_to_string(&log_path).unwrap();
        assert!(active.contains("today") && active.contains("later today"));
        assert!(!active.contains("yesterday"));
        let rotated = fs::read_to_string(rotated_log_path(&log_path, 1)).unwrap();
        assert!(rotated.contains("yesterday"));
        let _ = fs::remove_dir_all(&state);
    }

    #[test]
    fn desktop_forwards_redacted_warnings_whatever_the_file_filter_is() {
        static FORWARDED: Mutex<Vec<(Level, String, String)>> = Mutex::new(Vec::new());
        let state = temp_state("sigo-desktop-log-forward");
        let config = LogRotationConfig::for_desktop(&state);
        let (subscriber, guard) = build_desktop_subscriber(
            config,
            Some("sigo_terminal_client=debug"),
            |level, target, message| {
                FORWARDED
                    .lock_unpoisoned()
                    .push((level, target.to_owned(), message.to_owned()));
            },
        )
        .unwrap();

        tracing::subscriber::with_default(subscriber, || {
            tracing::debug!(target: "sigo_terminal_client::session", "lane ended");
            tracing::info!(target: "sigo_native", "ordinary event");
            let channel =
                tracing::info_span!(target: "sigo_native", "secure_channel", generation = 3);
            channel.in_scope(|| {
                tracing::warn!(target: "sigo_native", token = "owner-secret", "needs attention");
            });
        });
        drop(guard);

        assert_eq!(
            *FORWARDED.lock_unpoisoned(),
            [(
                Level::WARN,
                "sigo_native".to_owned(),
                "secure_channel{generation=3}: needs attention token=\"[REDACTED]\"".to_owned()
            )]
        );
        let contents = fs::read_to_string(desktop_log_path(&state)).unwrap();
        assert!(contents.contains("lane ended"));
        assert!(!contents.contains("ordinary event"));
        let _ = fs::remove_dir_all(&state);
    }

    #[test]
    fn desktop_log_drops_verbose_dependency_events() {
        let state = temp_state("sigo-desktop-log-deps");
        let config = LogRotationConfig::for_desktop(&state);
        let (subscriber, guard) =
            build_desktop_subscriber(config, Some("trace"), |_, _, _| {}).unwrap();
        tracing::subscriber::with_default(subscriber, || {
            tracing::trace!(target: "h2::codec", "x-goog-api-key: provider-secret");
            tracing::debug!(target: "sigo_native", url = "http://127.0.0.1:1/preview/redeem?grant=once-secret", "own event");
        });
        drop(guard);
        let contents = fs::read_to_string(desktop_log_path(&state)).unwrap();
        assert!(contents.contains("own event"));
        assert!(!contents.contains("provider-secret") && !contents.contains("once-secret"));
        let _ = fs::remove_dir_all(&state);
    }

    #[cfg(unix)]
    #[test]
    fn rotating_sink_refuses_symlinked_log_file_or_directory() {
        use std::os::unix::fs::symlink;

        let state = temp_state("sigo-log-sym");
        let victim = state.join("victim.txt");
        fs::write(&victim, "untouched").unwrap();

        let logs_dir = state.join(DAEMON_LOG_DIR_NAME);
        fs::create_dir_all(&logs_dir).unwrap();
        fs::set_permissions(&logs_dir, fs::Permissions::from_mode(0o700)).unwrap();

        let sym_log = logs_dir.join(DAEMON_LOG_FILE_NAME);
        symlink(&victim, &sym_log).unwrap();

        let err = RotatingOwnerLogWriter::new(LogRotationConfig::for_state_dir(&state))
            .err()
            .expect("symlinked log file must be rejected");
        assert_eq!(err.kind(), io::ErrorKind::PermissionDenied);
        assert_eq!(fs::read_to_string(&victim).unwrap(), "untouched");

        let _ = fs::remove_dir_all(&state);
    }

    #[test]
    fn telegram_bot_urls_never_log_the_token() {
        let token = "123456789:fixture_telegram_bot_token_0123456789";
        let message = format!("POST https://api.telegram.org/bot{token}/getUpdates failed");
        assert!(!redact_log_message(&message).contains(token));
    }

    #[test]
    fn tracing_sink_redacts_credentials_keys_cookies_and_terminal_content_at_trace_level() {
        let state = temp_state("sigo-log-redact");
        let log_path = daemon_log_path(&state);
        let config = LogRotationConfig {
            log_path: log_path.clone(),
            max_file_bytes: 64 * 1024,
            max_files: 2,
            daily: false,
        };
        let subscriber = build_daemon_subscriber(config, Some("trace")).unwrap();

        let pat = "sigo_pat_live_99887766554433221100AABBCC";
        let bearer = "eyJhbGciOiJFZERTQSJ9.supersecretpayload.sig12345";
        let cookie = "sigo_session=sess_top_secret_value_778899; Path=/; HttpOnly";
        let env_token = "SIGO_TOKEN=tok_env_secret_554433";
        let owner_url = "http://127.0.0.1:43210/?token=deadbeefcafe1234567890abcdef";
        let pem = concat!(
            "-----BEGIN ",
            "PRIVATE KEY-----\nMC4CAQAwBQYDK2VwBCIEINoiseSecretMaterial\n-----END PRIVATE KEY-----"
        );
        let noise_key = "noise_private_key=9f8e7d6c5b4a39281716";
        let terminal_secret = "SUPER_SECRET_TERMINAL_OUTPUT_LINE_42";
        let ansi_payload = "\x1b[31mRED_PTY_BYTES\x1b[0m\x1b]0;secret-title\x07";
        let raw_pty = vec![72u8, 101, 108, 108, 111, 33];

        tracing::subscriber::with_default(subscriber, || {
            tracing::info!(
                auth = format!("Bearer {bearer}"),
                pat = pat,
                url = owner_url,
                "request metadata"
            );
            tracing::debug!(
                cookie_header = format!("Cookie: {cookie}"),
                set_cookie = format!("Set-Cookie: {cookie}"),
                env = env_token,
                key = noise_key,
                pem = pem,
                "auth diagnostics"
            );
            tracing::trace!(
                terminal_data = terminal_secret,
                pty_output = ansi_payload,
                raw_bytes = ?raw_pty,
                payload = %RedactedTerminalPayload(raw_pty.len()),
                "terminal frame received"
            );
        });

        let contents = fs::read_to_string(&log_path).unwrap();

        // None of the sensitive values or raw terminal payloads may appear anywhere in the log.
        for forbidden in [
            "99887766554433221100AABBCC",
            "supersecretpayload",
            "sess_top_secret_value_778899",
            "tok_env_secret_554433",
            "deadbeefcafe1234567890abcdef",
            "MC4CAQAwBQYDK2VwBCIEINoiseSecretMaterial",
            "9f8e7d6c5b4a39281716",
            "SUPER_SECRET_TERMINAL_OUTPUT_LINE_42",
            "RED_PTY_BYTES",
            "secret-title",
            "[72, 101, 108, 108, 111, 33]",
            "\x1b",
        ] {
            assert!(
                !contents.contains(forbidden),
                "log file leaked sensitive substring {forbidden:?}:\n{contents}"
            );
        }

        // Legitimate observability metadata stays intact.
        assert!(contents.contains("request metadata"));
        assert!(contents.contains("terminal frame received"));
        assert!(contents.contains("<redacted 6 bytes>"));
        assert!(contents.contains("[REDACTED:sigo_pat]"));
        assert!(contents.contains("[REDACTED:private_key]"));
        assert!(contents.contains("[REDACTED]"));

        let _ = fs::remove_dir_all(&state);
    }
}
