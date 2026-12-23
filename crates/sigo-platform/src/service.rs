//! Control of one per-user OS service: a launchd agent or a `systemd --user` unit.
//!
//! This module only runs the OS tools. Where the definition file comes from, who may change a
//! registration, and whether the service is healthy are decisions of the caller.

use std::fmt;
use std::io;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::thread;
use std::time::{Duration, Instant};

use crate::host::effective_user_id;
use crate::process::is_process_alive;

const LAUNCHCTL: &str = "/bin/launchctl";
const SYSTEMCTL: &str = "/usr/bin/systemctl";
const LOGINCTL: &str = "/usr/bin/loginctl";
const CODESIGN: &str = "/usr/bin/codesign";

/// `launchctl print` exit code for an unknown service.
const LAUNCHD_SERVICE_NOT_FOUND: i32 = 113;
const STOP_TIMEOUT: Duration = Duration::from_secs(12);
const STOP_POLL_INTERVAL: Duration = Duration::from_millis(100);

/// Identity of one service.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ServiceUnit {
    /// launchd label. systemd uses the file name of `definition` instead.
    pub label: String,
    /// LaunchAgent plist or systemd unit file.
    pub definition: PathBuf,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UnitState {
    /// The manager does not know the unit, even if its definition file exists.
    NotLoaded,
    Stopped,
    Starting,
    Running,
    Stopping,
    Failed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UnitStatus {
    pub state: UnitState,
    pub pid: Option<u32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ServiceAction {
    Enable,
    Register,
    Reload,
    Restart,
    Start,
    Stop,
    Unregister,
}

impl fmt::Display for ServiceAction {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Enable => "enable",
            Self::Register => "register",
            Self::Reload => "reload",
            Self::Restart => "restart",
            Self::Start => "start",
            Self::Stop => "stop",
            Self::Unregister => "unregister",
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ServiceControlError {
    /// The manager's command-line tool could not run.
    ToolUnavailable,
    /// The user has no session with the service manager.
    NoUserSession,
    /// The manager refused the action.
    Refused(ServiceAction),
    /// The process was still alive after the manager stopped the service.
    StopTimeout,
}

impl fmt::Display for ServiceControlError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::ToolUnavailable => f.write_str("could not run the service manager tool"),
            Self::NoUserSession => f.write_str("the user has no service manager session"),
            Self::Refused(action) => write!(f, "the service manager refused to {action} the unit"),
            Self::StopTimeout => f.write_str("the service process did not exit in time"),
        }
    }
}

impl std::error::Error for ServiceControlError {}

/// OS service manager of the current user.
pub trait OsServiceManager: Send + Sync {
    fn status(&self, unit: &ServiceUnit) -> Result<UnitStatus, ServiceControlError>;

    /// Registers the unit to start at login and starts it now. `retry_now` also restarts a unit
    /// that the manager is holding back after failures.
    fn register(&self, unit: &ServiceUnit, retry_now: bool) -> Result<(), ServiceControlError>;

    /// Starts a registered unit. `retry_now` has the same meaning as in [`Self::register`].
    fn start(&self, unit: &ServiceUnit, retry_now: bool) -> Result<(), ServiceControlError>;

    fn restart(&self, unit: &ServiceUnit) -> Result<(), ServiceControlError>;

    /// Stops the unit and, on launchd, waits until its process has exited.
    fn stop(&self, unit: &ServiceUnit) -> Result<(), ServiceControlError>;

    /// Stops the unit and removes it from login. The caller then deletes the definition and calls
    /// [`Self::reload`].
    fn unregister(&self, unit: &ServiceUnit) -> Result<(), ServiceControlError>;

    /// Makes the manager notice added or deleted definition files.
    fn reload(&self) -> Result<(), ServiceControlError>;

    /// Whether user services keep running after logout. `None` when the concept does not exist or
    /// the answer is unknown.
    fn lingers(&self) -> Option<bool>;

    /// Verifies the signature and notarization of `executable` against a code requirement. A
    /// platform without code signing accepts everything.
    fn verifies_signature(&self, executable: &Path, requirement: &str) -> bool;

    /// Team that signed `executable`. `None` when it is unsigned, signed ad hoc or unreadable, and
    /// on a platform without code signing.
    fn signing_team(&self, executable: &Path) -> Option<String>;
}

/// launchd, controlled through `launchctl`.
#[derive(Debug, Clone, Copy, Default)]
pub struct Launchd {
    run: Runner,
}

impl Launchd {
    pub const fn new() -> Self {
        Self {
            run: Runner(run_tool),
        }
    }
}

/// The systemd user manager, controlled through `systemctl --user`.
#[derive(Debug, Clone, Copy, Default)]
pub struct Systemd {
    run: Runner,
}

impl Systemd {
    pub const fn new() -> Self {
        Self {
            run: Runner(run_tool),
        }
    }
}

impl Launchd {
    /// Returns what `launchctl print` reports, or `None` when the service is not loaded.
    fn print(self, unit: &ServiceUnit) -> Result<Option<String>, ServiceControlError> {
        let output = self
            .run
            .call(LAUNCHCTL, &["print", &service_target(unit)])?;
        if output.code == 0 {
            return Ok(Some(output.stdout));
        }
        let unknown = output.code == LAUNCHD_SERVICE_NOT_FOUND
            || output.stderr.contains("Could not find service");
        // Without a desktop session every service looks unknown, so check the domain as well.
        if unknown && self.run.call(LAUNCHCTL, &["print", &user_domain()])?.code == 0 {
            return Ok(None);
        }
        Err(ServiceControlError::NoUserSession)
    }

    fn require(self, args: &[&str], action: ServiceAction) -> Result<(), ServiceControlError> {
        self.run.require(LAUNCHCTL, args, action)
    }
}

fn user_domain() -> String {
    format!("gui/{}", effective_user_id())
}

fn service_target(unit: &ServiceUnit) -> String {
    format!("{}/{}", user_domain(), unit.label)
}

fn launchd_pid(printed: &str) -> Option<u32> {
    printed
        .lines()
        .filter_map(|line| line.trim().strip_prefix("pid = "))
        .filter_map(|pid| pid.trim().parse().ok())
        .find(|&pid| pid > 0)
}

impl OsServiceManager for Launchd {
    fn status(&self, unit: &ServiceUnit) -> Result<UnitStatus, ServiceControlError> {
        let Some(printed) = self.print(unit)? else {
            return Ok(UnitStatus {
                state: UnitState::NotLoaded,
                pid: None,
            });
        };
        let pid = launchd_pid(&printed);
        let state = match pid {
            Some(_) => UnitState::Running,
            None => UnitState::Starting,
        };
        Ok(UnitStatus { state, pid })
    }

    fn register(&self, unit: &ServiceUnit, retry_now: bool) -> Result<(), ServiceControlError> {
        let loaded = self.print(unit)?;
        let target = service_target(unit);
        self.require(&["enable", &target], ServiceAction::Enable)?;
        match loaded.as_deref().map(launchd_pid) {
            None => {
                let definition = unit.definition.to_string_lossy();
                let args = ["bootstrap", &user_domain(), &definition];
                self.require(&args, ServiceAction::Register)
            }
            Some(None) => self.require(&["kickstart", &target], ServiceAction::Start),
            Some(Some(_)) if retry_now => {
                self.require(&["kickstart", "-k", &target], ServiceAction::Start)
            }
            Some(Some(_)) => Ok(()),
        }
    }

    fn start(&self, unit: &ServiceUnit, retry_now: bool) -> Result<(), ServiceControlError> {
        self.register(unit, retry_now)
    }

    fn restart(&self, unit: &ServiceUnit) -> Result<(), ServiceControlError> {
        self.stop(unit)?;
        self.register(unit, false)
    }

    fn stop(&self, unit: &ServiceUnit) -> Result<(), ServiceControlError> {
        let Some(printed) = self.print(unit)? else {
            return Ok(());
        };
        self.require(&["bootout", &service_target(unit)], ServiceAction::Stop)?;
        launchd_pid(&printed).map_or(Ok(()), wait_for_exit)
    }

    fn unregister(&self, unit: &ServiceUnit) -> Result<(), ServiceControlError> {
        self.stop(unit)
    }

    fn reload(&self) -> Result<(), ServiceControlError> {
        Ok(())
    }

    fn lingers(&self) -> Option<bool> {
        None
    }

    fn verifies_signature(&self, executable: &Path, requirement: &str) -> bool {
        let requirement = format!("-R={requirement}");
        let executable = executable.to_string_lossy();
        let args = [
            "--verify",
            "--strict",
            "--check-notarization",
            &requirement,
            &executable,
        ];
        self.run
            .call(CODESIGN, &args)
            .is_ok_and(|output| output.code == 0)
    }

    fn signing_team(&self, executable: &Path) -> Option<String> {
        let executable = executable.to_string_lossy();
        let args = ["--display", "--verbose=2", &executable];
        let output = self.run.call(CODESIGN, &args).ok()?;
        if output.code != 0 {
            return None;
        }
        // codesign prints the description on stderr.
        output
            .stderr
            .lines()
            .find_map(|line| line.strip_prefix("TeamIdentifier="))
            .filter(|team| *team != "not set")
            .map(ToOwned::to_owned)
    }
}

fn wait_for_exit(pid: u32) -> Result<(), ServiceControlError> {
    let deadline = Instant::now() + STOP_TIMEOUT;
    while is_process_alive(pid) {
        if Instant::now() >= deadline {
            return Err(ServiceControlError::StopTimeout);
        }
        thread::sleep(STOP_POLL_INTERVAL);
    }
    Ok(())
}

impl Systemd {
    fn require(self, args: &[&str], action: ServiceAction) -> Result<(), ServiceControlError> {
        self.run.require(SYSTEMCTL, args, action)
    }

    fn reload_if_needed(self, unit: &str) -> Result<(), ServiceControlError> {
        let query = [
            "--user",
            "show",
            "--property=NeedDaemonReload",
            "--value",
            unit,
        ];
        let output = self.run.call(SYSTEMCTL, &query)?;
        if output.code == 0 && output.stdout.trim() == "yes" {
            self.reload()?;
        }
        Ok(())
    }
}

fn unit_name(unit: &ServiceUnit) -> &str {
    let name = unit.definition.file_name();
    name.and_then(|name| name.to_str()).unwrap_or_default()
}

impl OsServiceManager for Systemd {
    fn status(&self, unit: &ServiceUnit) -> Result<UnitStatus, ServiceControlError> {
        let query = [
            "--user",
            "show",
            "--property=LoadState,ActiveState,MainPID",
            unit_name(unit),
        ];
        let output = self.run.call(SYSTEMCTL, &query)?;
        let property = |name: &str| {
            let mut lines = output.stdout.lines();
            lines.find_map(|line| line.strip_prefix(name)?.strip_prefix('='))
        };
        if property("LoadState") == Some("not-found") {
            return Ok(UnitStatus {
                state: UnitState::NotLoaded,
                pid: None,
            });
        }
        if output.code != 0 {
            return Err(ServiceControlError::NoUserSession);
        }
        let state = match property("ActiveState").unwrap_or_default().trim() {
            "active" | "reloading" => UnitState::Running,
            "activating" => UnitState::Starting,
            "deactivating" => UnitState::Stopping,
            "failed" => UnitState::Failed,
            _ => UnitState::Stopped,
        };
        let pid = property("MainPID").and_then(|pid| pid.trim().parse().ok());
        Ok(UnitStatus {
            state,
            pid: pid.filter(|&pid| pid > 0),
        })
    }

    fn register(&self, unit: &ServiceUnit, _retry_now: bool) -> Result<(), ServiceControlError> {
        let definition = unit.definition.to_string_lossy();
        let args = ["--user", "enable", "--now", &definition];
        self.require(&args, ServiceAction::Register)
    }

    fn start(&self, unit: &ServiceUnit, retry_now: bool) -> Result<(), ServiceControlError> {
        let unit = unit_name(unit);
        self.reload_if_needed(unit)?;
        // Only an explicit restart skips the delay before the next automatic one.
        let verb = if retry_now { "restart" } else { "start" };
        self.require(&["--user", verb, unit], ServiceAction::Start)
    }

    fn restart(&self, unit: &ServiceUnit) -> Result<(), ServiceControlError> {
        let unit = unit_name(unit);
        self.reload_if_needed(unit)?;
        self.require(&["--user", "restart", unit], ServiceAction::Restart)
    }

    fn stop(&self, unit: &ServiceUnit) -> Result<(), ServiceControlError> {
        self.require(&["--user", "stop", unit_name(unit)], ServiceAction::Stop)
    }

    fn unregister(&self, unit: &ServiceUnit) -> Result<(), ServiceControlError> {
        let args = ["--user", "disable", "--now", unit_name(unit)];
        self.require(&args, ServiceAction::Unregister)
    }

    fn reload(&self) -> Result<(), ServiceControlError> {
        self.require(&["--user", "daemon-reload"], ServiceAction::Reload)
    }

    fn lingers(&self) -> Option<bool> {
        let user = effective_user_id().to_string();
        let args = ["show-user", &user, "--property=Linger", "--value"];
        let output = self.run.call(LOGINCTL, &args).ok()?;
        match output.stdout.trim() {
            "yes" if output.code == 0 => Some(true),
            "no" if output.code == 0 => Some(false),
            _ => None,
        }
    }

    fn verifies_signature(&self, _executable: &Path, _requirement: &str) -> bool {
        true
    }

    fn signing_team(&self, _executable: &Path) -> Option<String> {
        None
    }
}

struct ToolOutput {
    code: i32,
    stdout: String,
    stderr: String,
}

type RunTool = fn(&str, &[&str]) -> io::Result<ToolOutput>;

/// Starts the OS tools. Unit tests substitute recorded output.
#[derive(Debug, Clone, Copy)]
struct Runner(RunTool);

impl Default for Runner {
    fn default() -> Self {
        Self(run_tool)
    }
}

impl Runner {
    fn call(self, program: &str, args: &[&str]) -> Result<ToolOutput, ServiceControlError> {
        (self.0)(program, args).map_err(|_| ServiceControlError::ToolUnavailable)
    }

    fn require(
        self,
        program: &str,
        args: &[&str],
        action: ServiceAction,
    ) -> Result<(), ServiceControlError> {
        if self.call(program, args)?.code != 0 {
            return Err(ServiceControlError::Refused(action));
        }
        Ok(())
    }
}

fn run_tool(program: &str, args: &[&str]) -> io::Result<ToolOutput> {
    let output = Command::new(program)
        .args(args)
        .env("LC_ALL", "C")
        .output()?;
    Ok(ToolOutput {
        code: output.status.code().unwrap_or(-1),
        stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
        stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
    })
}

/// Developer ID signature that every executable has in [`FakeServiceManager::signed_by`].
#[cfg(feature = "test-support")]
#[derive(Debug, Clone)]
struct FakeSignature {
    identifier: String,
    team: String,
}

#[cfg(feature = "test-support")]
impl FakeSignature {
    /// Evaluates the identifier and team clauses of `requirement` and fails on a clause it does not
    /// know, so a test never passes on a rule nobody checked.
    fn satisfies(&self, requirement: &str) -> bool {
        requirement.split(" and ").all(|clause| {
            if let Some(identifier) = clause.strip_prefix("identifier ") {
                return identifier == format!("\"{}\"", self.identifier);
            }
            if let Some(team) = clause.strip_prefix("certificate leaf[subject.OU] = ") {
                return team == format!("\"{}\"", self.team);
            }
            matches!(
                clause,
                "anchor apple generic" | "certificate leaf[field.1.2.840.113635.100.6.1.13] exists"
            )
        })
    }
}

/// Service manager that keeps units in memory. A started unit runs as this process.
#[cfg(feature = "test-support")]
#[derive(Debug, Default)]
pub struct FakeServiceManager {
    units: std::sync::Mutex<std::collections::BTreeMap<String, UnitStatus>>,
    calls: std::sync::Mutex<Vec<String>>,
    refused: std::sync::Mutex<Option<ServiceAction>>,
    unsigned: bool,
    signature: Option<FakeSignature>,
}

#[cfg(feature = "test-support")]
impl FakeServiceManager {
    /// Manager that rejects every signature.
    pub fn rejecting_signatures() -> Self {
        Self {
            unsigned: true,
            ..Self::default()
        }
    }

    /// Manager that sees one Developer ID signature on every executable.
    pub fn signed_by(identifier: &str, team: &str) -> Self {
        Self {
            signature: Some(FakeSignature {
                identifier: identifier.to_owned(),
                team: team.to_owned(),
            }),
            ..Self::default()
        }
    }

    /// Makes every later attempt at `action` fail.
    pub fn refuse(&self, action: ServiceAction) {
        use sigo_types::sync::MutexExt;
        *self.refused.lock_unpoisoned() = Some(action);
    }

    /// Calls other than status queries so far, such as `stop <label>`.
    pub fn calls(&self) -> Vec<String> {
        use sigo_types::sync::MutexExt;
        self.calls.lock_unpoisoned().clone()
    }

    fn record(
        &self,
        call: &str,
        action: ServiceAction,
        unit: &ServiceUnit,
        state: Option<UnitState>,
    ) -> Result<(), ServiceControlError> {
        use sigo_types::sync::MutexExt;
        let mut calls = self.calls.lock_unpoisoned();
        calls.push(format!("{call} {}", unit.label));
        if *self.refused.lock_unpoisoned() == Some(action) {
            return Err(ServiceControlError::Refused(action));
        }
        let mut units = self.units.lock_unpoisoned();
        match state {
            Some(state) => {
                let pid = (state == UnitState::Running).then(std::process::id);
                units.insert(unit.label.clone(), UnitStatus { state, pid });
            }
            None => {
                units.remove(&unit.label);
            }
        }
        Ok(())
    }
}

#[cfg(feature = "test-support")]
impl OsServiceManager for FakeServiceManager {
    fn status(&self, unit: &ServiceUnit) -> Result<UnitStatus, ServiceControlError> {
        use sigo_types::sync::MutexExt;
        let units = self.units.lock_unpoisoned();
        Ok(units.get(&unit.label).copied().unwrap_or(UnitStatus {
            state: UnitState::NotLoaded,
            pid: None,
        }))
    }

    fn register(&self, unit: &ServiceUnit, _retry_now: bool) -> Result<(), ServiceControlError> {
        self.record(
            "register",
            ServiceAction::Register,
            unit,
            Some(UnitState::Running),
        )
    }

    fn start(&self, unit: &ServiceUnit, retry_now: bool) -> Result<(), ServiceControlError> {
        let call = if retry_now { "retry" } else { "start" };
        self.record(call, ServiceAction::Start, unit, Some(UnitState::Running))
    }

    fn restart(&self, unit: &ServiceUnit) -> Result<(), ServiceControlError> {
        self.record(
            "restart",
            ServiceAction::Restart,
            unit,
            Some(UnitState::Running),
        )
    }

    fn stop(&self, unit: &ServiceUnit) -> Result<(), ServiceControlError> {
        self.record("stop", ServiceAction::Stop, unit, Some(UnitState::Stopped))
    }

    fn unregister(&self, unit: &ServiceUnit) -> Result<(), ServiceControlError> {
        self.record("unregister", ServiceAction::Unregister, unit, None)
    }

    fn reload(&self) -> Result<(), ServiceControlError> {
        use sigo_types::sync::MutexExt;
        self.calls.lock_unpoisoned().push("reload".to_owned());
        Ok(())
    }

    fn lingers(&self) -> Option<bool> {
        None
    }

    fn verifies_signature(&self, _executable: &Path, requirement: &str) -> bool {
        !self.unsigned
            && self
                .signature
                .as_ref()
                .is_none_or(|signature| signature.satisfies(requirement))
    }

    fn signing_team(&self, _executable: &Path) -> Option<String> {
        self.signature
            .as_ref()
            .map(|signature| signature.team.clone())
    }
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;
    use std::collections::VecDeque;

    use super::*;

    thread_local! {
        static SCRIPT: RefCell<VecDeque<(String, i32, String)>> = const { RefCell::new(VecDeque::new()) };
    }

    /// Sets the tool calls that must happen next, with their exit codes and output.
    fn expect_calls(calls: &[(&str, i32, &str)]) {
        let user = effective_user_id().to_string();
        let calls = calls.iter().map(|&(command, code, stdout)| {
            (command.replace("{uid}", &user), code, stdout.to_owned())
        });
        SCRIPT.with_borrow_mut(|script| script.extend(calls));
    }

    #[expect(
        clippy::unnecessary_wraps,
        reason = "stands in for a real tool through the `RunTool` function pointer, which returns `io::Result`"
    )]
    fn scripted(program: &str, args: &[&str]) -> io::Result<ToolOutput> {
        let tool = program.rsplit('/').next().unwrap();
        let actual = format!("{tool} {}", args.join(" "));
        let next = SCRIPT.with_borrow_mut(VecDeque::pop_front);
        let (expected, code, stdout) = next.unwrap_or_else(|| panic!("unexpected call: {actual}"));
        assert_eq!(actual, expected);
        Ok(ToolOutput {
            code,
            stdout,
            stderr: String::new(),
        })
    }

    fn assert_all_called() {
        SCRIPT.with_borrow(|script| assert!(script.is_empty(), "missing calls: {script:?}"));
    }

    const LAUNCHD: Launchd = Launchd {
        run: Runner(scripted),
    };
    const SYSTEMD: Systemd = Systemd {
        run: Runner(scripted),
    };
    /// Above the highest PID of every supported platform, so no such process exists.
    const DEAD: &str = "\tpid = 99999999\n";

    fn unit(extension: &str) -> ServiceUnit {
        ServiceUnit {
            label: "sh.sigo.test".to_owned(),
            definition: PathBuf::from(format!("/units/sh.sigo.test.{extension}")),
        }
    }

    #[test]
    fn launchd_status_distinguishes_unloaded_waiting_and_running_agents() {
        let unit = unit("plist");
        expect_calls(&[
            ("launchctl print gui/{uid}/sh.sigo.test", 113, ""),
            ("launchctl print gui/{uid}", 0, ""),
            (
                "launchctl print gui/{uid}/sh.sigo.test",
                0,
                "\tstate = waiting\n",
            ),
            ("launchctl print gui/{uid}/sh.sigo.test", 0, "\tpid = 42\n"),
            ("launchctl print gui/{uid}/sh.sigo.test", 113, ""),
            ("launchctl print gui/{uid}", 125, ""),
        ]);
        let status = |state, pid| Ok(UnitStatus { state, pid });
        assert_eq!(LAUNCHD.status(&unit), status(UnitState::NotLoaded, None));
        assert_eq!(LAUNCHD.status(&unit), status(UnitState::Starting, None));
        assert_eq!(LAUNCHD.status(&unit), status(UnitState::Running, Some(42)));
        let error = Err(ServiceControlError::NoUserSession);
        assert_eq!(LAUNCHD.status(&unit), error);
        assert_all_called();
    }

    #[test]
    fn launchd_start_bootstraps_kicks_or_retries_as_the_agent_needs() {
        let unit = unit("plist");
        expect_calls(&[
            ("launchctl print gui/{uid}/sh.sigo.test", 113, ""),
            ("launchctl print gui/{uid}", 0, ""),
            ("launchctl enable gui/{uid}/sh.sigo.test", 0, ""),
            (
                "launchctl bootstrap gui/{uid} /units/sh.sigo.test.plist",
                0,
                "",
            ),
        ]);
        LAUNCHD.register(&unit, false).unwrap();
        expect_calls(&[
            ("launchctl print gui/{uid}/sh.sigo.test", 0, ""),
            ("launchctl enable gui/{uid}/sh.sigo.test", 0, ""),
            ("launchctl kickstart gui/{uid}/sh.sigo.test", 0, ""),
        ]);
        LAUNCHD.start(&unit, false).unwrap();
        expect_calls(&[
            ("launchctl print gui/{uid}/sh.sigo.test", 0, "pid = 42"),
            ("launchctl enable gui/{uid}/sh.sigo.test", 0, ""),
        ]);
        LAUNCHD.start(&unit, false).unwrap();
        expect_calls(&[
            ("launchctl print gui/{uid}/sh.sigo.test", 0, "pid = 42"),
            ("launchctl enable gui/{uid}/sh.sigo.test", 0, ""),
            ("launchctl kickstart -k gui/{uid}/sh.sigo.test", 1, ""),
        ]);
        let error = Err(ServiceControlError::Refused(ServiceAction::Start));
        assert_eq!(LAUNCHD.start(&unit, true), error);
        assert_all_called();
    }

    #[test]
    fn launchd_restart_boots_the_agent_out_first() {
        expect_calls(&[
            ("launchctl print gui/{uid}/sh.sigo.test", 0, DEAD),
            ("launchctl bootout gui/{uid}/sh.sigo.test", 0, ""),
            ("launchctl print gui/{uid}/sh.sigo.test", 113, ""),
            ("launchctl print gui/{uid}", 0, ""),
            ("launchctl enable gui/{uid}/sh.sigo.test", 0, ""),
            (
                "launchctl bootstrap gui/{uid} /units/sh.sigo.test.plist",
                0,
                "",
            ),
        ]);
        LAUNCHD.restart(&unit("plist")).unwrap();
        assert_all_called();
    }

    #[test]
    fn signature_check_passes_the_requirement_to_codesign() {
        let call = "codesign --verify --strict --check-notarization -R=anchor apple /bin/tool";
        expect_calls(&[(call, 0, ""), (call, 3, "")]);
        let verify = || LAUNCHD.verifies_signature(Path::new("/bin/tool"), "anchor apple");
        assert!(verify());
        assert!(!verify());
        assert_all_called();
    }

    #[test]
    fn signing_team_reads_what_codesign_prints_on_stderr() {
        fn described(description: &str, code: i32) -> ToolOutput {
            ToolOutput {
                code,
                stdout: String::new(),
                stderr: description.to_owned(),
            }
        }
        let team = |run: RunTool| Launchd { run: Runner(run) }.signing_team(Path::new("/bin/tool"));
        assert_eq!(
            team(|program, args| {
                assert_eq!(program, "/usr/bin/codesign");
                assert_eq!(args, ["--display", "--verbose=2", "/bin/tool"]);
                Ok(described(
                    "Identifier=tool\nTeamIdentifier=AB12CD34EF\nSealed Resources=none\n",
                    0,
                ))
            }),
            Some("AB12CD34EF".to_owned())
        );
        assert_eq!(
            team(|_, _| Ok(described("Signature=adhoc\nTeamIdentifier=not set\n", 0))),
            None
        );
        assert_eq!(
            team(|_, _| Ok(described(
                "/bin/tool: code object is not signed at all\n",
                1
            ))),
            None
        );
    }

    #[test]
    fn systemd_status_maps_every_active_state() {
        let query =
            "systemctl --user show --property=LoadState,ActiveState,MainPID sh.sigo.test.service";
        let status = |code, stdout: &str| {
            expect_calls(&[(query, code, stdout)]);
            SYSTEMD.status(&unit("service"))
        };
        let expected = |state, pid| Ok(UnitStatus { state, pid });
        assert_eq!(
            status(1, "LoadState=not-found\nActiveState=inactive\nMainPID=0\n"),
            expected(UnitState::NotLoaded, None)
        );
        assert_eq!(status(1, ""), Err(ServiceControlError::NoUserSession));
        for (name, state) in [
            ("active", UnitState::Running),
            ("reloading", UnitState::Running),
            ("activating", UnitState::Starting),
            ("deactivating", UnitState::Stopping),
            ("failed", UnitState::Failed),
            ("inactive", UnitState::Stopped),
        ] {
            let stdout = format!("LoadState=loaded\nActiveState={name}\nMainPID=7\n");
            assert_eq!(status(0, &stdout), expected(state, Some(7)), "{name}");
        }
        assert_all_called();
    }

    #[test]
    fn systemd_start_reloads_a_changed_unit_and_restarts_only_to_retry() {
        let unit = unit("service");
        let needs_reload =
            "systemctl --user show --property=NeedDaemonReload --value sh.sigo.test.service";
        expect_calls(&[
            (needs_reload, 0, "yes\n"),
            ("systemctl --user daemon-reload", 0, ""),
            ("systemctl --user start sh.sigo.test.service", 0, ""),
            (needs_reload, 0, "no\n"),
            ("systemctl --user restart sh.sigo.test.service", 0, ""),
            (
                "systemctl --user enable --now /units/sh.sigo.test.service",
                0,
                "",
            ),
            ("systemctl --user disable --now sh.sigo.test.service", 1, ""),
        ]);
        SYSTEMD.start(&unit, false).unwrap();
        SYSTEMD.start(&unit, true).unwrap();
        SYSTEMD.register(&unit, false).unwrap();
        let error = Err(ServiceControlError::Refused(ServiceAction::Unregister));
        assert_eq!(SYSTEMD.unregister(&unit), error);
        assert_all_called();
    }

    #[test]
    fn linger_is_unknown_unless_loginctl_answers() {
        let query = "loginctl show-user {uid} --property=Linger --value";
        expect_calls(&[(query, 0, "yes\n"), (query, 0, "no\n"), (query, 1, "yes\n")]);
        assert_eq!(SYSTEMD.lingers(), Some(true));
        assert_eq!(SYSTEMD.lingers(), Some(false));
        assert_eq!(SYSTEMD.lingers(), None);
        assert_all_called();
    }
}
