//! `cargo xtask`: Rust workspace invariants (ADR-0096 section 4).
//!
//! - `cargo xtask invariants` checks every rule and prints each violation as `path:line: message`.
//! - `cargo xtask macos-crates` prints the macOS-specific workspace crates, one per line.

use std::io::{self, Write};
use std::path::Path;
use std::process::ExitCode;

const USAGE: &str = "usage: cargo xtask <invariants | macos-crates>";

fn main() -> ExitCode {
    let root = Path::new(concat!(env!("CARGO_MANIFEST_DIR"), "/../.."));
    let args: Vec<String> = std::env::args().skip(1).collect();
    let lines = match args
        .iter()
        .map(String::as_str)
        .collect::<Vec<_>>()
        .as_slice()
    {
        ["invariants"] => {
            let violations = xtask::invariants(root, xtask::Rule::ALL);
            if violations.is_empty() {
                return ExitCode::SUCCESS;
            }
            let mut lines =
                vec!["Rust invariants failed (ADR-0080, ADR-0082, ADR-0087, ADR-0096):".to_owned()];
            lines.extend(violations.iter().map(ToString::to_string));
            Err(lines)
        }
        ["macos-crates"] => match xtask::macos_crates(root) {
            Ok(crates) => Ok(crates),
            Err(violation) => Err(vec![violation.to_string()]),
        },
        _ => Err(vec![USAGE.to_owned()]),
    };
    // The only output of this binary: results on stdout, failures on stderr.
    let (written, code) = match lines {
        Ok(lines) => (
            write_lines(&mut io::stdout().lock(), &lines),
            ExitCode::SUCCESS,
        ),
        Err(lines) => (
            write_lines(&mut io::stderr().lock(), &lines),
            ExitCode::FAILURE,
        ),
    };
    if written.is_err() {
        return ExitCode::FAILURE;
    }
    code
}

fn write_lines(out: &mut impl Write, lines: &[String]) -> io::Result<()> {
    for line in lines {
        writeln!(out, "{line}")?;
    }
    out.flush()
}
