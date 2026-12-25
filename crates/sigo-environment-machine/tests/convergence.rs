//! The Host daemon upgrade decision table of ADR-0101, as examples and as properties.

use proptest::prelude::*;
use sigo_environment_machine::{
    Convergence, HostActivity, HostDaemonObservation, ServingDaemon, decide_convergence,
};
use sigo_types::version::SemVer;

const BUNDLED: SemVer = SemVer {
    major: 0,
    minor: 1,
    patch: 31,
};

fn decide(version: Option<&str>, compatible: bool, activity: Option<HostActivity>) -> Convergence {
    decide_convergence(
        BUNDLED,
        &HostDaemonObservation {
            serving: Some(ServingDaemon {
                version: version.map(|raw| SemVer::parse(raw).unwrap()),
                compatible,
                activity,
            }),
            service_owned: true,
            turned_off: false,
        },
    )
}

#[test]
fn every_row_of_the_decision_table_has_its_result() {
    use Convergence::{Current, DesktopOutdated, UpgradeNow, UpgradeWhenIdle};
    let idle = Some(HostActivity::Idle);
    let turn = Some(HostActivity::BotTurnRunning);
    let rows = [
        // The same version is current whatever else it reports.
        (Some("0.1.31"), true, idle, Current),
        (Some("0.1.31"), true, turn, Current),
        (Some("0.1.31"), true, None, Current),
        // Older and incompatible: the Desktop cannot use it, so a Bot turn does not delay it.
        (Some("0.1.30"), false, idle, UpgradeNow),
        (Some("0.1.30"), false, turn, UpgradeNow),
        (Some("0.1.30"), false, None, UpgradeNow),
        // Older and compatible: only a running Bot turn delays the upgrade.
        (Some("0.1.30"), true, idle, UpgradeNow),
        (Some("0.1.30"), true, turn, UpgradeWhenIdle),
        (Some("0.1.30"), true, None, UpgradeNow),
        // A daemon without a version is older than every release.
        (None, true, idle, UpgradeNow),
        (None, true, turn, UpgradeWhenIdle),
        (None, true, None, UpgradeNow),
        (None, false, turn, UpgradeNow),
        // A newer daemon stays; the Desktop is the outdated side.
        (
            Some("0.2.0"),
            true,
            idle,
            DesktopOutdated { compatible: true },
        ),
        (
            Some("0.2.0"),
            true,
            turn,
            DesktopOutdated { compatible: true },
        ),
        (
            Some("0.2.0"),
            false,
            idle,
            DesktopOutdated { compatible: false },
        ),
        (
            Some("0.2.0"),
            false,
            None,
            DesktopOutdated { compatible: false },
        ),
    ];
    for (version, compatible, activity, expected) in rows {
        assert_eq!(
            decide(version, compatible, activity),
            expected,
            "version {version:?}, compatible {compatible}, activity {activity:?}"
        );
    }
}

#[test]
fn a_computer_without_a_daemon_installs_and_starts_it_unless_it_is_turned_off() {
    let absent = |turned_off| {
        decide_convergence(
            BUNDLED,
            &HostDaemonObservation {
                serving: None,
                service_owned: false,
                turned_off,
            },
        )
    };
    assert_eq!(absent(false), Convergence::InstallAndStart);
    assert_eq!(absent(true), Convergence::InstallOnly);
}

#[test]
fn a_daemon_outside_the_service_moves_into_it_at_the_same_version() {
    let outside = |activity, turned_off| {
        decide_convergence(
            BUNDLED,
            &HostDaemonObservation {
                serving: Some(ServingDaemon {
                    version: Some(BUNDLED),
                    compatible: true,
                    activity: Some(activity),
                }),
                service_owned: false,
                turned_off,
            },
        )
    };
    assert_eq!(outside(HostActivity::Idle, false), Convergence::UpgradeNow);
    // Moving it restarts it, which would end the turn.
    assert_eq!(
        outside(HostActivity::BotTurnRunning, false),
        Convergence::UpgradeWhenIdle
    );
    assert_eq!(outside(HostActivity::Idle, true), Convergence::InstallOnly);
}

fn arb_version() -> impl Strategy<Value = SemVer> {
    // Small components make equal and adjacent versions common.
    (0_u32..3, 0_u32..3, 1_u32..4).prop_map(|(major, minor, patch)| SemVer {
        major,
        minor,
        patch,
    })
}

fn arb_serving() -> impl Strategy<Value = ServingDaemon> {
    (
        prop::option::of(arb_version()),
        any::<bool>(),
        prop::option::of(prop_oneof![
            Just(HostActivity::Idle),
            Just(HostActivity::BotTurnRunning)
        ]),
    )
        .prop_map(|(version, compatible, activity)| ServingDaemon {
            version,
            compatible,
            activity,
        })
}

fn replaces_runtime(decision: Convergence) -> bool {
    matches!(
        decision,
        Convergence::UpgradeNow
            | Convergence::UpgradeWhenIdle
            | Convergence::InstallAndStart
            | Convergence::InstallOnly
    )
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(2_000))]

    #[test]
    fn prop_a_newer_daemon_is_never_replaced(bundled in arb_version(), serving in arb_serving(), service_owned: bool, turned_off: bool) {
        let newer = serving.version.is_some_and(|version| version > bundled);
        let compatible = serving.compatible;
        let decision = decide_convergence(bundled, &HostDaemonObservation { serving: Some(serving), service_owned, turned_off });
        if newer {
            prop_assert!(!replaces_runtime(decision), "{decision:?}");
            prop_assert_eq!(decision, Convergence::DesktopOutdated { compatible });
        } else {
            let outdated = matches!(decision, Convergence::DesktopOutdated { .. });
            prop_assert!(!outdated, "{decision:?}");
        }
    }

    #[test]
    fn prop_a_turned_off_daemon_is_never_started(bundled in arb_version(), serving in prop::option::of(arb_serving()), service_owned: bool) {
        let decision = decide_convergence(bundled, &HostDaemonObservation { serving, service_owned, turned_off: true });
        let starts = matches!(
            decision,
            Convergence::InstallAndStart | Convergence::UpgradeNow | Convergence::UpgradeWhenIdle
        );
        prop_assert!(!starts, "{decision:?}");
    }

    #[test]
    fn prop_an_upgrade_waits_only_for_a_running_bot_turn_on_a_usable_daemon(bundled in arb_version(), serving in prop::option::of(arb_serving()), service_owned: bool, turned_off: bool) {
        let decision = decide_convergence(bundled, &HostDaemonObservation { serving: serving.clone(), service_owned, turned_off });
        if decision == Convergence::UpgradeWhenIdle {
            let serving = serving.unwrap();
            prop_assert!(serving.compatible);
            prop_assert_eq!(serving.activity, Some(HostActivity::BotTurnRunning));
        }
    }

    #[test]
    fn prop_an_older_running_daemon_always_converges(bundled in arb_version(), mut serving in arb_serving(), service_owned: bool) {
        serving.version = serving.version.filter(|version| *version < bundled);
        let decision = decide_convergence(bundled, &HostDaemonObservation { serving: Some(serving), service_owned, turned_off: false });
        let converges = matches!(decision, Convergence::UpgradeNow | Convergence::UpgradeWhenIdle);
        prop_assert!(converges, "{decision:?}");
    }
}
