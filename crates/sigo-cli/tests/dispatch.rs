use sigo_cli::codes::ExitCode;
use sigo_cli::output::OutputWriter;
use sigo_cli::{ProcessCommandRunner, run_with_io};

struct NoDaemon;

impl ProcessCommandRunner for NoDaemon {
    fn run_foreground(&self, _: &mut OutputWriter<'_>) -> ExitCode {
        panic!("unexpected foreground daemon")
    }
}

#[tokio::test]
async fn fast_paths_work_inside_an_existing_runtime() {
    for args in [
        vec!["--help"],
        vec!["version"],
        vec!["__complete", "bash", "version", ""],
    ] {
        let args: Vec<_> = args.into_iter().map(String::from).collect();
        let mut stdout = Vec::new();
        let mut stderr = Vec::new();
        assert_eq!(
            run_with_io(&args, false, true, &mut stdout, &mut stderr, &NoDaemon),
            0
        );
        assert_eq!(stderr, b"");
    }
}

#[tokio::test]
async fn terminal_send_reports_invalid_input_without_starting_another_runtime() {
    let mut stdout = Vec::new();
    let mut stderr = Vec::new();
    let mut output = OutputWriter::new(true, false, true, &mut stdout, &mut stderr);
    let code = sigo_cli::terminal::run_send("t1", String::new(), &mut output).await;
    assert_eq!(code, ExitCode::Usage);
    let record: serde_json::Value = serde_json::from_slice(&stdout).unwrap();
    assert_eq!(record["error"]["code"], "usage");
    assert_eq!(record["error"]["next"], "sigo terminal send --help");
    assert_eq!(stderr, b"");
}
