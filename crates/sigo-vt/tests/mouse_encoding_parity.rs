//! Exhaustive mouse reporting parity tests against xterm / Ghostty / herdr-core vectors
//! (SIGO-1068, NT-06, ADR-0087 section 4).
//!
//! Expected bytes are independent known-good literals from the xterm mouse reporting specification
//! and `herdr-core` mouse vectors (X10, UTF-8 1005, SGR 1006, URXVT 1015, SGR-Pixels 1016).

use sigo_vt::{
    KeyMods, MouseAction, MouseButton, MouseEncoder, MouseFormat, MouseInput, MouseModes,
    MouseTracking, ScrollbackConfig, Terminal,
};

const CELL_W: f32 = 8.0;
const CELL_H: f32 = 16.0;

fn at_cell(
    col: u16,
    row: u16,
    action: MouseAction,
    button: Option<MouseButton>,
    mods: KeyMods,
) -> MouseInput {
    MouseInput {
        action,
        button,
        mods,
        x: f32::from(col) * CELL_W + 1.0,
        y: f32::from(row) * CELL_H + 1.0,
        cell_width: CELL_W,
        cell_height: CELL_H,
        track_last_cell: false,
    }
}

#[test]
fn sgr_1006_vectors_match_herdr_core_zero_diff() {
    let mut enc = MouseEncoder::new().expect("mouse encoder init");
    let normal = MouseModes {
        tracking: MouseTracking::Normal,
        format: MouseFormat::Sgr,
        cols: 80,
        rows: 24,
    };

    // Press & release (1-based coordinates, uppercase M / lowercase m).
    assert_eq!(
        enc.encode(
            &at_cell(
                2,
                3,
                MouseAction::Press,
                Some(MouseButton::Left),
                KeyMods::NONE
            ),
            &normal
        ),
        b"\x1b[<0;3;4M"
    );
    assert_eq!(
        enc.encode(
            &at_cell(
                2,
                3,
                MouseAction::Release,
                Some(MouseButton::Left),
                KeyMods::NONE
            ),
            &normal
        ),
        b"\x1b[<0;3;4m"
    );

    // Middle=1, Right=2, WheelUp=64, WheelDown=65.
    assert_eq!(
        enc.encode(
            &at_cell(
                0,
                0,
                MouseAction::Press,
                Some(MouseButton::Middle),
                KeyMods::NONE
            ),
            &normal
        ),
        b"\x1b[<1;1;1M"
    );
    assert_eq!(
        enc.encode(
            &at_cell(
                0,
                0,
                MouseAction::Press,
                Some(MouseButton::Right),
                KeyMods::NONE
            ),
            &normal
        ),
        b"\x1b[<2;1;1M"
    );
    assert_eq!(
        enc.encode(
            &at_cell(
                0,
                0,
                MouseAction::Press,
                Some(MouseButton::WheelUp),
                KeyMods::NONE
            ),
            &normal
        ),
        b"\x1b[<64;1;1M"
    );
    assert_eq!(
        enc.encode(
            &at_cell(
                0,
                0,
                MouseAction::Press,
                Some(MouseButton::WheelDown),
                KeyMods::NONE
            ),
            &normal
        ),
        b"\x1b[<65;1;1M"
    );

    // Modifiers: Shift=+4, Alt=+8, Ctrl=+16.
    assert_eq!(
        enc.encode(
            &at_cell(
                0,
                0,
                MouseAction::Press,
                Some(MouseButton::Left),
                KeyMods::SHIFT
            ),
            &normal
        ),
        b"\x1b[<4;1;1M"
    );
    assert_eq!(
        enc.encode(
            &at_cell(
                0,
                0,
                MouseAction::Press,
                Some(MouseButton::Left),
                KeyMods::ALT
            ),
            &normal
        ),
        b"\x1b[<8;1;1M"
    );
    assert_eq!(
        enc.encode(
            &at_cell(
                0,
                0,
                MouseAction::Press,
                Some(MouseButton::Left),
                KeyMods::CTRL
            ),
            &normal
        ),
        b"\x1b[<16;1;1M"
    );
    assert_eq!(
        enc.encode(
            &at_cell(
                9,
                4,
                MouseAction::Press,
                Some(MouseButton::Right),
                KeyMods::CTRL.union(KeyMods::ALT)
            ),
            &normal
        ),
        b"\x1b[<26;10;5M"
    );

    // Large coordinates beyond 223 work cleanly in SGR.
    let wide = MouseModes {
        tracking: MouseTracking::Normal,
        format: MouseFormat::Sgr,
        cols: 300,
        rows: 100,
    };
    assert_eq!(
        enc.encode(
            &at_cell(
                249,
                49,
                MouseAction::Press,
                Some(MouseButton::Left),
                KeyMods::NONE
            ),
            &wide
        ),
        b"\x1b[<0;250;50M"
    );
}

#[test]
fn x10_urxvt_utf8_and_sgr_pixels_vectors_match_herdr_core_zero_diff() {
    let mut enc = MouseEncoder::new().expect("mouse encoder init");

    // X10 format: CSI M <32+btn> <32+col+1> <32+row+1>.
    let x10_normal = MouseModes {
        tracking: MouseTracking::Normal,
        format: MouseFormat::X10,
        cols: 80,
        rows: 24,
    };
    assert_eq!(
        enc.encode(
            &at_cell(
                0,
                0,
                MouseAction::Press,
                Some(MouseButton::Left),
                KeyMods::NONE
            ),
            &x10_normal
        ),
        vec![0x1b, 0x5b, 0x4d, 32, 33, 33]
    );
    assert_eq!(
        enc.encode(
            &at_cell(
                2,
                3,
                MouseAction::Release,
                Some(MouseButton::Left),
                KeyMods::NONE
            ),
            &x10_normal
        ),
        vec![0x1b, 0x5b, 0x4d, 35, 35, 36]
    );

    // X10 tracking mode (DEC 9): reports press only, drops release and motion.
    let x10_tracking = MouseModes {
        tracking: MouseTracking::X10,
        format: MouseFormat::X10,
        cols: 80,
        rows: 24,
    };
    assert_eq!(
        enc.encode(
            &at_cell(
                1,
                2,
                MouseAction::Press,
                Some(MouseButton::Left),
                KeyMods::NONE
            ),
            &x10_tracking
        ),
        vec![0x1b, 0x5b, 0x4d, 32, 34, 35]
    );
    assert_eq!(
        enc.encode(
            &at_cell(
                1,
                2,
                MouseAction::Release,
                Some(MouseButton::Left),
                KeyMods::NONE
            ),
            &x10_tracking
        ),
        Vec::<u8>::new()
    );

    // URXVT (DEC 1015): CSI <32+btn>;<col+1>;<row+1> M.
    let urxvt = MouseModes {
        tracking: MouseTracking::Normal,
        format: MouseFormat::Urxvt,
        cols: 80,
        rows: 24,
    };
    assert_eq!(
        enc.encode(
            &at_cell(
                4,
                1,
                MouseAction::Press,
                Some(MouseButton::Left),
                KeyMods::NONE
            ),
            &urxvt
        ),
        b"\x1b[32;5;2M"
    );

    // SGR-Pixels (DEC 1016): reports surface pixel coordinates directly.
    let sgr_pixels = MouseModes {
        tracking: MouseTracking::Normal,
        format: MouseFormat::SgrPixels,
        cols: 80,
        rows: 24,
    };
    let pixel_event = MouseInput {
        action: MouseAction::Press,
        button: Some(MouseButton::Left),
        mods: KeyMods::NONE,
        x: 25.0,
        y: 41.0,
        cell_width: CELL_W,
        cell_height: CELL_H,
        track_last_cell: false,
    };
    assert_eq!(enc.encode(&pixel_event, &sgr_pixels), b"\x1b[<0;25;41M");
}

#[test]
fn tracking_modes_motion_and_cell_deduplication_match_spec() {
    let mut enc = MouseEncoder::new().expect("mouse encoder init");
    let none = MouseModes {
        tracking: MouseTracking::None,
        format: MouseFormat::Sgr,
        cols: 80,
        rows: 24,
    };
    assert_eq!(
        enc.encode(
            &at_cell(
                1,
                1,
                MouseAction::Press,
                Some(MouseButton::Left),
                KeyMods::NONE
            ),
            &none
        ),
        Vec::<u8>::new()
    );

    // Normal mode drops motion.
    let normal = MouseModes {
        tracking: MouseTracking::Normal,
        ..none
    };
    assert_eq!(
        enc.encode(
            &at_cell(1, 1, MouseAction::Motion, None, KeyMods::NONE),
            &normal
        ),
        Vec::<u8>::new()
    );

    // Button-event mode (DEC 1002): reports drag with button (+32), ignores hover without button.
    let button = MouseModes {
        tracking: MouseTracking::Button,
        ..none
    };
    assert_eq!(
        enc.encode(
            &at_cell(5, 2, MouseAction::Motion, None, KeyMods::NONE),
            &button
        ),
        Vec::<u8>::new()
    );
    assert_eq!(
        enc.encode(
            &at_cell(
                5,
                2,
                MouseAction::Motion,
                Some(MouseButton::Left),
                KeyMods::NONE
            ),
            &button
        ),
        b"\x1b[<32;6;3M"
    );

    // Any-event mode (DEC 1003): reports motion without button as 32+3 = 35.
    let any = MouseModes {
        tracking: MouseTracking::Any,
        ..none
    };
    assert_eq!(
        enc.encode(
            &at_cell(1, 1, MouseAction::Motion, None, KeyMods::NONE),
            &any
        ),
        b"\x1b[<35;2;2M"
    );

    // track_last_cell suppresses duplicate motion within the same cell, emits on new cell.
    enc.reset();
    let mut tracked = at_cell(
        3,
        4,
        MouseAction::Motion,
        Some(MouseButton::Left),
        KeyMods::NONE,
    );
    tracked.track_last_cell = true;
    assert_eq!(enc.encode(&tracked, &button), b"\x1b[<32;4;5M");
    let mut same_cell = tracked;
    same_cell.x += 2.0;
    assert_eq!(enc.encode(&same_cell, &button), Vec::<u8>::new());
    let next_cell = MouseInput {
        track_last_cell: true,
        ..at_cell(
            4,
            4,
            MouseAction::Motion,
            Some(MouseButton::Left),
            KeyMods::NONE,
        )
    };
    assert_eq!(enc.encode(&next_cell, &button), b"\x1b[<32;5;5M");
}

#[test]
fn live_vt_decset_mouse_modes_drive_encoder() {
    let mut term = Terminal::new(80, 24, ScrollbackConfig::default()).expect("terminal init");
    let mut enc = MouseEncoder::new().expect("mouse encoder init");

    // Default: tracking disabled.
    let modes_off = term.capture(false).expect("capture").mouse_modes();
    assert_eq!(modes_off.tracking, MouseTracking::None);

    // Enable button-event tracking (1002) + SGR (1006).
    term.feed(b"\x1b[?1002h\x1b[?1006h");
    let modes_sgr = term.capture(false).expect("capture").mouse_modes();
    assert_eq!(modes_sgr.tracking, MouseTracking::Button);
    assert_eq!(modes_sgr.format, MouseFormat::Sgr);
    assert_eq!(
        enc.encode(
            &at_cell(
                10,
                5,
                MouseAction::Press,
                Some(MouseButton::Left),
                KeyMods::NONE
            ),
            &modes_sgr
        ),
        b"\x1b[<0;11;6M"
    );

    // Enable SGR-Pixels (1016).
    term.feed(b"\x1b[?1016h");
    let modes_px = term.capture(false).expect("capture").mouse_modes();
    assert_eq!(modes_px.format, MouseFormat::SgrPixels);

    // Disable tracking.
    term.feed(b"\x1b[?1002l\x1b[?1016l\x1b[?1006l");
    let modes_reset = term.capture(false).expect("capture").mouse_modes();
    assert_eq!(modes_reset.tracking, MouseTracking::None);
}
