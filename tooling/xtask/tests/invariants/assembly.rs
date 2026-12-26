//! The daemon and Desktop composition roots (ADR-0103 sections 3 and 4).

use crate::support::Fixture;
use xtask::Rule;

#[test]
fn daemon_assembly_cannot_take_back_subsystems() {
    let fixture = Fixture::new("assembly-daemon");
    fixture
        .member("sigo-daemon", "")
        .write(
            "crates/sigo-daemon/src/lib.rs",
            "mod daemon; mod drain; mod live_preview; #[cfg(test)] mod relay_responder;",
        )
        .write("crates/sigo-daemon/src/daemon.rs", "struct DaemonWiring {}");
    let errors = fixture.violations(&[Rule::Assembly]);
    assert_eq!(errors.len(), 2, "{errors:?}");
    assert!(errors.iter().any(|error| error.contains("live_preview")));
    assert!(errors.iter().any(|error| error.contains("DaemonWiring")));
}

#[test]
fn desktop_keeps_platform_access_and_controllers_apart() {
    let fixture = Fixture::new("assembly-desktop");
    fixture
        .member("sigo-native", "")
        .write(
            "crates/sigo-native/src/appkit/ports.rs",
            r"
use sigo_live_preview_client::{PreviewHost, LivePreviewController as Control};
fn start() { crate::controller::open(); }
",
        )
        .write(
            "crates/sigo-native/src/lib.rs",
            r#"
#[cfg(feature = "automation")] mod automation;
#[cfg(all(target_os = "macos", feature = "automation"))] mod automation_terminal;
#[cfg(any(feature = "automation", target_os = "macos"))] mod automation_release;
"#,
        )
        .member("sigo-shell-client", "")
        .write(
            "crates/sigo-shell-client/src/lib.rs",
            "use nsh_core as native; #[cfg(test)] use nsh_platform_macos;",
        );
    let errors = fixture.violations(&[Rule::Assembly]);
    assert_eq!(errors.len(), 4, "{errors:?}");
    assert_eq!(
        errors
            .iter()
            .filter(|error| error.contains("AppKit"))
            .count(),
        2
    );
    assert!(errors.iter().any(|error| error.contains("NSH")));
    assert!(
        errors
            .iter()
            .any(|error| error.contains("automation module"))
    );
}
