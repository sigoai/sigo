use sigo::codes::{ErrorCode, ExitCode};
use sigo::output::{CliError, OutputWriter};
use sigo::table::format_table;

#[test]
fn table_aligns_cjk_and_ascii_by_display_width() {
    let rows = vec![
        vec!["NAME", "STATUS"],
        vec!["构建机", "Needs you"],
        vec!["alpha", "Done"],
    ];
    let lines = format_table(&rows);
    assert_eq!(
        lines,
        vec!["  NAME    STATUS", "  构建机  Needs you", "  alpha   Done",]
    );
}

#[test]
fn table_ignores_ansi_escapes_when_measuring_width() {
    let rows = vec![vec!["\x1b[31m错误\x1b[0m", "detail"], vec!["code", "ok"]];
    let lines = format_table(&rows);
    assert_eq!(lines, vec!["  \x1b[31m错误\x1b[0m  detail", "  code  ok",]);
}

#[test]
fn output_honors_no_color_on_tty_and_styles_when_allowed() {
    let error = CliError::new(ErrorCode::Usage, "Unknown command: stats.", "sigo --help");

    let mut plain_out = Vec::new();
    let mut plain_err = Vec::new();
    let mut writer_no_color = OutputWriter::new(false, true, true, &mut plain_out, &mut plain_err);
    assert_eq!(writer_no_color.failure(&error), ExitCode::Usage);
    assert!(plain_out.is_empty());
    assert_eq!(
        String::from_utf8(plain_err).unwrap(),
        "Unknown command: stats.\nNext: sigo --help\n"
    );

    let mut color_out = Vec::new();
    let mut color_err = Vec::new();
    let mut writer_color = OutputWriter::new(false, true, false, &mut color_out, &mut color_err);
    assert_eq!(writer_color.failure(&error), ExitCode::Usage);
    assert_eq!(
        String::from_utf8(color_err).unwrap(),
        "\x1b[31mUnknown command: stats.\x1b[0m\nNext: sigo --help\n"
    );
}

#[test]
fn output_emits_versioned_json_error_envelope() {
    let error = CliError::new(
        ErrorCode::ComputerOffline,
        "Computer service is not running.",
        "sigo daemon run",
    );
    let mut out = Vec::new();
    let mut err = Vec::new();
    let mut writer = OutputWriter::new(true, true, false, &mut out, &mut err);
    assert_eq!(writer.failure(&error), ExitCode::ComputerOffline);
    assert!(err.is_empty());
    let value: serde_json::Value = serde_json::from_slice(&out).unwrap();
    assert_eq!(
        value,
        serde_json::json!({
            "schemaVersion": 1,
            "type": "error",
            "error": {
                "code": "computer_offline",
                "message": "Computer service is not running.",
                "next": "sigo daemon run"
            }
        })
    );
}
