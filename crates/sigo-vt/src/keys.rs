//! Maps macOS virtual key codes to Ghostty's `GhosttyKey` enum values and US-layout unshifted code
//! points. Desktop shares the W3C table with the Web workbench.

pub use sigo_terminal_input::keys::{from_w3c_code, us_codepoint};

/// Map a macOS Carbon/AppKit virtual keycode to `(GhosttyKey, us_unshifted_codepoint)`.
pub fn from_macos_keycode(code: u16) -> (i32, u32) {
    match code {
        0 => (20, 'a' as u32),   // KeyA
        1 => (38, 's' as u32),   // KeyS
        2 => (23, 'd' as u32),   // KeyD
        3 => (25, 'f' as u32),   // KeyF
        4 => (27, 'h' as u32),   // KeyH
        5 => (26, 'g' as u32),   // KeyG
        6 => (45, 'z' as u32),   // KeyZ
        7 => (43, 'x' as u32),   // KeyX
        8 => (22, 'c' as u32),   // KeyC
        9 => (41, 'v' as u32),   // KeyV
        11 => (21, 'b' as u32),  // KeyB
        12 => (36, 'q' as u32),  // KeyQ
        13 => (42, 'w' as u32),  // KeyW
        14 => (24, 'e' as u32),  // KeyE
        15 => (37, 'r' as u32),  // KeyR
        16 => (44, 'y' as u32),  // KeyY
        17 => (39, 't' as u32),  // KeyT
        18 => (7, '1' as u32),   // Digit1
        19 => (8, '2' as u32),   // Digit2
        20 => (9, '3' as u32),   // Digit3
        21 => (10, '4' as u32),  // Digit4
        22 => (12, '6' as u32),  // Digit6
        23 => (11, '5' as u32),  // Digit5
        24 => (16, '=' as u32),  // Equal
        25 => (15, '9' as u32),  // Digit9
        26 => (13, '7' as u32),  // Digit7
        27 => (46, '-' as u32),  // Minus
        28 => (14, '8' as u32),  // Digit8
        29 => (6, '0' as u32),   // Digit0
        30 => (4, ']' as u32),   // BracketRight
        31 => (34, 'o' as u32),  // KeyO
        32 => (40, 'u' as u32),  // KeyU
        33 => (3, '[' as u32),   // BracketLeft
        34 => (28, 'i' as u32),  // KeyI
        35 => (35, 'p' as u32),  // KeyP
        36 => (58, 0),           // Enter
        37 => (31, 'l' as u32),  // KeyL
        38 => (29, 'j' as u32),  // KeyJ
        39 => (48, '\'' as u32), // Quote
        40 => (30, 'k' as u32),  // KeyK
        41 => (49, ';' as u32),  // Semicolon
        42 => (2, '\\' as u32),  // Backslash
        43 => (5, ',' as u32),   // Comma
        44 => (50, '/' as u32),  // Slash
        45 => (33, 'n' as u32),  // KeyN
        46 => (32, 'm' as u32),  // KeyM
        47 => (47, '.' as u32),  // Period
        48 => (64, 0),           // Tab
        49 => (63, ' ' as u32),  // Space
        50 => (1, '`' as u32),   // Backquote
        51 => (53, 0),           // Backspace
        53 => (120, 0),          // Escape
        76 => (97, 0),           // NumpadEnter
        96 => (125, 0),          // F5
        97 => (126, 0),          // F6
        98 => (127, 0),          // F7
        99 => (123, 0),          // F3
        100 => (128, 0),         // F8
        101 => (129, 0),         // F9
        103 => (131, 0),         // F11
        109 => (130, 0),         // F10
        111 => (132, 0),         // F12
        115 => (71, 0),          // Home
        116 => (74, 0),          // PageUp
        117 => (68, 0),          // Delete
        118 => (124, 0),         // F4
        119 => (69, 0),          // End
        120 => (122, 0),         // F2
        121 => (73, 0),          // PageDown
        122 => (121, 0),         // F1
        123 => (76, 0),          // ArrowLeft
        124 => (77, 0),          // ArrowRight
        125 => (75, 0),          // ArrowDown
        126 => (78, 0),          // ArrowUp
        _ => (0, 0),
    }
}
