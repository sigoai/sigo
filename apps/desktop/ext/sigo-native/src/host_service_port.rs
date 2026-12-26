use sigo_desktop_supervisor::bundled_runtime::{BUILD, Build};
use sigo_desktop_supervisor::host_service_port::refuses_state_dir;

use crate::updater::APP_VERSION;

/// Stops a build that would open the state of the installed Sigo: a preview, a development app or a
/// component test that got no directory of its own. It has to run before anything reads or writes
/// that directory.
pub(crate) fn refuse_installed_state() {
    if !refuses_state_dir(
        &sigo_environment_client::default_local_state_dir(),
        APP_VERSION,
    ) {
        return;
    }
    let next = "It does not open the data of the installed Sigo. Open Sigo from Applications, or \
                start this build from a terminal with SIGO_STATE_DIR set to another folder.";
    // Tools start a development build and read its output, so an alert would only make them wait.
    if BUILD == Build::Development {
        crate::agent_output::fail(format_args!(
            "ERROR This is a development build of Sigo. {next}"
        ));
    }
    let title = "This is a preview build of Sigo";
    crate::agent_output::fail_after(format_args!("ERROR {title}. {next}"), || {
        crate::appkit::alert::show(title, next, "Quit");
    });
}
