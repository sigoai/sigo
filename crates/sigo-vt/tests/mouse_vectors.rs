//! Bytes of mouse events, encoded against a live terminal the way Desktop does it. The browser's
//! parser must give the same bytes: `packages/terminal-engine/src/mouse.test.ts` reads the same file.
//! Rewrite it with `SIGO_UPDATE_VECTORS=1 cargo test -p sigo-vt --test mouse_vectors`.

use std::fmt::Write as _;
use std::path::Path;

use sigo_vt::{
    KeyMods, MouseAction, MouseButton, MouseEncoder, MouseInput, MouseModes, ScrollbackConfig,
    Terminal,
};

const COLS: u16 = 300;
const ROWS: u16 = 240;
const CELL: (f32, f32) = (9.0, 20.0);

const TRACKING: &[&str] = &["", "\x1b[?9h", "\x1b[?1000h", "\x1b[?1002h", "\x1b[?1003h"];
const FORMATS: &[&str] = &[
    "",
    "\x1b[?1005h",
    "\x1b[?1006h",
    "\x1b[?1015h",
    "\x1b[?1016h",
];

const PRESS: MouseAction = MouseAction::Press;
const RELEASE: MouseAction = MouseAction::Release;
const MOTION: MouseAction = MouseAction::Motion;
const LEFT: Option<MouseButton> = Some(MouseButton::Left);

/// Action, button, modifiers, and the pointer in device pixels. In order: a move inside the cell of
/// the event before it is not reported again.
const EVENTS: &[(MouseAction, Option<MouseButton>, u16, f32, f32)] = &[
    (PRESS, LEFT, 0, 0.0, 0.0),
    (RELEASE, LEFT, 0, 0.0, 0.0),
    (PRESS, LEFT, 0, 25.5, 61.0),
    (MOTION, LEFT, 0, 26.0, 62.0),
    (MOTION, LEFT, 0, 95.0, 130.5),
    (RELEASE, LEFT, 0, 95.0, 130.5),
    (MOTION, None, 0, 200.0, 40.0),
    (PRESS, Some(MouseButton::Right), 2, 200.0, 40.0),
    (RELEASE, Some(MouseButton::Right), 2, 200.0, 40.0),
    (PRESS, Some(MouseButton::Middle), 4, 200.0, 40.0),
    (RELEASE, Some(MouseButton::Middle), 4, 200.0, 40.0),
    (PRESS, Some(MouseButton::WheelUp), 0, 200.0, 40.0),
    (PRESS, Some(MouseButton::WheelDown), 6, 200.0, 40.0),
    (PRESS, Some(MouseButton::Six), 0, 200.0, 40.0),
    (PRESS, Some(MouseButton::Seven), 0, 200.0, 40.0),
    // Beyond column 223, where the oldest format has no byte for the position.
    (PRESS, LEFT, 0, 2600.0, 4700.0),
    // A drag that left the terminal.
    (MOTION, LEFT, 0, -30.0, 5000.0),
    (RELEASE, LEFT, 0, -30.0, 5000.0),
];

fn vectors() -> String {
    let mut out = String::from("[\n");
    let programs: Vec<String> = TRACKING
        .iter()
        .flat_map(|tracking| {
            FORMATS
                .iter()
                .map(move |format| [*tracking, *format].concat())
        })
        .collect();
    for (index, program) in programs.iter().enumerate() {
        let mut terminal =
            Terminal::new(COLS, ROWS, ScrollbackConfig::default()).expect("terminal init");
        terminal.feed(program.as_bytes());
        let modes = terminal.capture(true).expect("capture").modes;
        let modes = MouseModes {
            tracking: modes.mouse_tracking(),
            format: modes.mouse_format(),
            cols: COLS,
            rows: ROWS,
        };
        let mut encoder = MouseEncoder::new().expect("mouse encoder init");
        let events: Vec<String> = EVENTS
            .iter()
            .map(|&(action, button, mods, x, y)| {
                let bytes = encoder.encode(
                    &MouseInput {
                        action,
                        button,
                        mods: KeyMods::from_bits(mods),
                        x,
                        y,
                        cell_width: CELL.0,
                        cell_height: CELL.1,
                        track_last_cell: true,
                    },
                    &modes,
                );
                let hex = bytes.iter().fold(String::new(), |mut hex, byte| {
                    write!(hex, "{byte:02x}").expect("write to a string");
                    hex
                });
                let button = button.map_or(0, |button| button as i32);
                let action = action as i32;
                format!("[{action}, {button}, {mods}, {x}, {y}, \"{hex}\"]")
            })
            .collect();
        let program = program.replace('\x1b', "\\u001b");
        let comma = if index + 1 == programs.len() { "" } else { "," };
        writeln!(
            out,
            "{{\"program\": \"{program}\", \"events\": [\n{}\n]}}{comma}",
            events.join(",\n")
        )
        .expect("write to a string");
    }
    out.push_str("]\n");
    out
}

#[test]
fn mouse_events_match_the_vectors_the_browser_checks() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/mouse-events.json");
    let actual = vectors();
    if std::env::var_os("SIGO_UPDATE_VECTORS").is_some() {
        std::fs::write(&path, &actual).expect("write the vectors");
    }
    let expected = std::fs::read_to_string(&path).expect("read the vectors");
    assert!(
        actual == expected,
        "mouse event bytes changed: see the module comment"
    );
}
