//! The Host daemon upgrade decision (ADR-0101).
//!
//! Desktop and the CLI observe the local Host daemon and ask this module what to do. Versions are
//! parsed where they enter the process; a daemon that sends no usable version counts as older.

use sigo_types::version::SemVer;

/// What the Host daemon reports about its own work.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum HostActivity {
    Idle,
    /// A Bot turn is running; a restart would interrupt it.
    BotTurnRunning,
}

/// The Host daemon that serves the state directory.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct ServingDaemon {
    /// `None` when the daemon sent no usable version, which means it is older.
    pub version: Option<SemVer>,
    /// Whether this Desktop and the daemon share a protocol version.
    pub compatible: bool,
    /// `None` when the daemon is too old to report it.
    pub activity: Option<HostActivity>,
}

/// Everything the decision needs to know about the local Host daemon.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct HostDaemonObservation {
    /// `None` when no daemon runs or the installed one cannot start.
    pub serving: Option<ServingDaemon>,
    /// Whether the service runs the serving daemon. A child of Desktop 0.1.30 or a daemon started
    /// by hand is not the service.
    pub service_owned: bool,
    /// The person turned the service off.
    pub turned_off: bool,
}

/// What to do so that the local Host daemon matches the bundled runtime.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Convergence {
    /// The service already serves the bundled version.
    Current,
    /// Install the bundled runtime and restart the service.
    UpgradeNow,
    /// Connect now, and upgrade when the daemon reports [`HostActivity::Idle`].
    UpgradeWhenIdle,
    /// The daemon is newer. Never replace it; ask for a Desktop update.
    DesktopOutdated {
        /// Whether this Desktop can still use the daemon.
        compatible: bool,
    },
    /// Install the bundled runtime and start the service.
    InstallAndStart,
    /// Install the bundled runtime and leave the service off.
    InstallOnly,
}

/// Decides how the local Host daemon converges on the `bundled` version, run by the service. It
/// never downgrades.
#[must_use]
pub fn decide_convergence(bundled: SemVer, observed: &HostDaemonObservation) -> Convergence {
    let Some(serving) = &observed.serving else {
        return if observed.turned_off {
            Convergence::InstallOnly
        } else {
            Convergence::InstallAndStart
        };
    };
    if serving.version == Some(bundled) && observed.service_owned {
        return Convergence::Current;
    }
    if serving.version.is_some_and(|version| version > bundled) {
        return Convergence::DesktopOutdated {
            compatible: serving.compatible,
        };
    }
    if observed.turned_off {
        return Convergence::InstallOnly;
    }
    if serving.compatible && serving.activity == Some(HostActivity::BotTurnRunning) {
        Convergence::UpgradeWhenIdle
    } else {
        Convergence::UpgradeNow
    }
}
