//! The `sigo` runtime that Desktop ships, and the only way to run it (SIGO-1206).
//!
//! [`BundledRuntime::verify`] is the single entry for every place that starts the runtime. It
//! returns a [`VerifiedRuntime`], the only type that builds the process command, so an unverified
//! path cannot be executed by mistake.
//!
//! Signed release builds require the runtime to carry Sigo's identifier and a Developer ID
//! signature from the same team as the running app. The build decides this, never the running app:
//! an app that somebody signed again must not be able to turn the check off. Ad hoc signed,
//! automation and development builds have no team to compare with and skip the check.

use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use sigo_types::sync::MutexExt;

use sigo_platform::worker::OwnedWorker;

#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum BundledRuntimeError {
    #[error("Computer service is not available")]
    Missing,
    #[error("Sigo's computer service is damaged or was changed. Reinstall Sigo, then try again.")]
    Rejected,
}

/// A runtime executable that passed this build's signature policy.
#[derive(Debug)]
pub struct VerifiedRuntime {
    executable: PathBuf,
}

impl VerifiedRuntime {
    /// Command that runs the runtime for Desktop, without standard streams.
    pub fn command(&self, state_dir: &Path) -> Command {
        let mut command = Command::new(&self.executable);
        command
            .env("SIGO_STATE_DIR", state_dir)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        command
    }
}

type Locate = Box<dyn Fn() -> Option<PathBuf> + Send + Sync>;
type Trust = Box<dyn Fn(&Path) -> bool + Send + Sync>;

struct Inner {
    locate: Locate,
    /// `None` when this build does not verify signatures.
    trust: Option<Trust>,
    /// The executable that passed last, so an unchanged file is verified once per launch.
    verified: Mutex<Option<Fingerprint>>,
    rejected: AtomicBool,
}

/// Finds and verifies the bundled runtime. Clones share the cached verification.
#[derive(Clone)]
pub struct BundledRuntime {
    inner: Arc<Inner>,
    verification: OwnedWorker,
}

impl BundledRuntime {
    pub fn new(locate: Locate, trust: Option<Trust>) -> Self {
        Self {
            // File fingerprints and codesign must run together, off the async threads.
            verification: OwnedWorker::new("sigo-runtime-signature", 4),
            inner: Arc::new(Inner {
                locate,
                trust,
                verified: Mutex::new(None),
                rejected: AtomicBool::new(false),
            }),
        }
    }

    /// Whether a runtime file exists. It says nothing about its signature.
    pub fn is_present(&self) -> bool {
        (self.inner.locate)().is_some()
    }

    /// Whether the last verification failed, so the shell can say why the computer is offline.
    pub fn is_rejected(&self) -> bool {
        self.inner.rejected.load(Ordering::Acquire)
    }

    /// Verifies the runtime without blocking the caller's thread.
    pub async fn verify(&self) -> Result<VerifiedRuntime, BundledRuntimeError> {
        let runtime = Arc::clone(&self.inner);
        self.verification
            .run(move || runtime.verify())
            .await
            .map_err(|_| BundledRuntimeError::Rejected)?
    }
}

impl Inner {
    fn verify(&self) -> Result<VerifiedRuntime, BundledRuntimeError> {
        let executable = (self.locate)().ok_or(BundledRuntimeError::Missing)?;
        let Some(trust) = &self.trust else {
            return Ok(VerifiedRuntime { executable });
        };
        let result = self.check(&executable, trust);
        self.rejected.store(result.is_err(), Ordering::Release);
        if result.is_err() {
            tracing::error!(
                executable = %executable.display(),
                "refused to run a bundled runtime that failed signature verification"
            );
        }
        result
    }

    fn check(
        &self,
        executable: &Path,
        trust: &Trust,
    ) -> Result<VerifiedRuntime, BundledRuntimeError> {
        // Holding the lock makes a concurrent caller wait for this result instead of repeating it.
        let mut verified = self.verified.lock_unpoisoned();
        let before = Fingerprint::read(executable).ok_or(BundledRuntimeError::Rejected)?;
        if verified.as_ref() != Some(&before) {
            *verified = None;
            // A file replaced during the check was not the file that passed it.
            if !trust(&before.executable) || Fingerprint::read(executable).as_ref() != Some(&before)
            {
                return Err(BundledRuntimeError::Rejected);
            }
        }
        let executable = before.executable.clone();
        *verified = Some(before);
        Ok(VerifiedRuntime { executable })
    }
}

/// Identity of a file's contents. The change time also moves when a writer restores the
/// modification time.
#[derive(Debug, PartialEq, Eq)]
struct Fingerprint {
    executable: PathBuf,
    device: u64,
    inode: u64,
    size: u64,
    modified: (i64, i64),
    changed: (i64, i64),
}

impl Fingerprint {
    fn read(executable: &Path) -> Option<Self> {
        let executable = std::fs::canonicalize(executable).ok()?;
        let meta = std::fs::metadata(&executable).ok()?;
        Some(Self {
            device: meta.dev(),
            inode: meta.ino(),
            size: meta.size(),
            modified: (meta.mtime(), meta.mtime_nsec()),
            changed: (meta.ctime(), meta.ctime_nsec()),
            executable,
        })
    }
}
