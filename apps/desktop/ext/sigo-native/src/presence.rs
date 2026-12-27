//! Platform sources for the terminal client's presence tracker.

use sigo_environment_client::PowerEventStream;
pub use sigo_terminal_client::PresenceSources;

pub(crate) fn system_sources(power: PowerEventStream) -> PresenceSources {
    #[cfg(target_os = "macos")]
    {
        crate::appkit::presence::system_sources(power)
    }
    #[cfg(not(target_os = "macos"))]
    {
        PresenceSources {
            sample: Box::new(|| sigo_terminal_client::PresenceSample::Active),
            screen_lock: tokio::sync::watch::channel(None).1,
            power,
        }
    }
}
