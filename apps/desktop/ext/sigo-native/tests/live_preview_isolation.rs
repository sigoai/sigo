//! Runs the Live Preview isolation scenario on the main thread (decision 0172, SIGO-1215).
//!
//! WebKit needs the main thread, so this target has no test harness. It answers cargo-nextest's
//! `--list` itself and runs as one test.

#![expect(
    clippy::print_stdout,
    reason = "cargo-nextest reads the list from stdout"
)]

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.iter().any(|arg| arg == "--list") {
        if !args.iter().any(|arg| arg == "--ignored") {
            println!("preview_view_is_isolated: test");
        }
    } else {
        #[cfg(target_os = "macos")]
        sigo_native::run_live_preview_isolation(|step| println!("ok: {step}"));
    }
}
