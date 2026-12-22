use sigo_cli::codes::{ErrorCode, ExitCode};
use sigo_cli::output::{CliError, OutputWriter};
use sigo_cli::table::format_table;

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
fn table_aligns_cjk_emoji_and_ascii_by_display_width() {
    let rows = vec![
        vec!["This computer", "审阅 🚀 构建", "Needs you", "c:t/s/1.t1"],
        vec!["This computer", "alpha", "In progress", "c:t/s/1.t2"],
        vec!["This computer", "测试 ✅", "Done", "c:t/s/1.t3"],
    ];
    let lines = format_table(&rows);
    let state_cols: Vec<usize> = lines
        .iter()
        .map(|line| {
            let marker = if line.contains("Needs you") {
                "Needs you"
            } else if line.contains("In progress") {
                "In progress"
            } else {
                "Done"
            };
            let prefix = &line[..line.find(marker).unwrap()];
            sigo_cli::table::display_width(prefix)
        })
        .collect();
    assert_eq!(state_cols[0], state_cols[1]);
    assert_eq!(state_cols[1], state_cols[2]);

    let selector_cols: Vec<usize> = lines
        .iter()
        .map(|line| {
            let prefix = &line[..line.find("c:t/s/1.").unwrap()];
            sigo_cli::table::display_width(prefix)
        })
        .collect();
    assert_eq!(selector_cols[0], selector_cols[1]);
    assert_eq!(selector_cols[1], selector_cols[2]);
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
    assert_eq!(plain_out, Vec::<u8>::new());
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
    assert_eq!(err, Vec::<u8>::new());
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
