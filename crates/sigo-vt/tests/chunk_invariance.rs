//! Property tests verifying VT feed chunk-invariance (ADR-0085, ADR-0087 §7).
//!
//! Feeding any byte stream all at once or split across arbitrary chunk boundaries (including
//! mid-UTF-8 and mid-escape-sequence splits) must yield identical `RenderState` snapshots.

use proptest::prelude::*;
use sigo_vt::{ScrollbackConfig, Terminal};

fn vt_segment_strategy() -> impl Strategy<Value = Vec<u8>> {
    prop_oneof![
        // Printable ASCII runs and line breaks.
        proptest::collection::vec(
            prop_oneof![0x20u8..=0x7eu8, Just(b'\r'), Just(b'\n')],
            1..24
        ),
        // CJK wide characters and combining grapheme clusters.
        Just("你好世界\r\n".as_bytes().to_vec()),
        Just("e\u{0301}👍🏽a\u{0308}".as_bytes().to_vec()),
        // SGR truecolor, 256-color, bold/italic/underline/inverse/reset.
        (0u8..=7, 0u8..=255, 0u8..=255)
            .prop_map(|(attr, r, g)| { format!("\x1b[{attr};38;2;{r};{g};120m").into_bytes() }),
        Just(b"\x1b[0m".to_vec()),
        // Cursor positioning and erase operations.
        (1u8..=12, 1u8..=40).prop_map(|(r, c)| format!("\x1b[{r};{c}H").into_bytes()),
        prop_oneof![
            Just(b"\x1b[2J".to_vec()),
            Just(b"\x1b[K".to_vec()),
            Just(b"\x1b[1A".to_vec()),
            Just(b"\x1b[1B".to_vec()),
            Just(b"\x1b[1C".to_vec()),
            Just(b"\x1b[1D".to_vec()),
        ],
        // OSC 2 title, OSC 7 output cwd, and OSC 8 hyperlinks.
        Just(b"\x1b]2;chunk-test\x07".to_vec()),
        Just(b"\x1b]7;file://localhost/tmp/work\x07".to_vec()),
        Just(b"\x1b]8;;https://sigo.dev/docs\x1b\\link\x1b]8;;\x1b\\".to_vec()),
        // DEC mode toggles and Kitty keyboard flags.
        prop_oneof![
            Just(b"\x1b[?1h".to_vec()),
            Just(b"\x1b[?1l".to_vec()),
            Just(b"\x1b[?2004h".to_vec()),
            Just(b"\x1b[?2004l".to_vec()),
            Just(b"\x1b[?1049h".to_vec()),
            Just(b"\x1b[?1049l".to_vec()),
            Just(b"\x1b[>5u".to_vec()),
            Just(b"\x1b[<u".to_vec()),
        ],
        // Arbitrary raw bytes (including malformed UTF-8 / control bytes) to stress parser recovery.
        proptest::collection::vec(any::<u8>(), 1..12),
    ]
}

fn vt_stream_strategy() -> impl Strategy<Value = Vec<u8>> {
    proptest::collection::vec(vt_segment_strategy(), 1..32)
        .prop_map(|segments| segments.into_iter().flatten().collect())
}

#[derive(Debug, PartialEq, Eq)]
struct FrozenState {
    cols: u16,
    rows: u16,
    cursor_x: u16,
    cursor_y: u16,
    cursor_visible: bool,
    cursor_in_viewport: bool,
    modes: u32,
    kitty_keyboard_flags: u8,
    modify_other_keys_2: bool,
    alt_screen: bool,
    scrollback_rows: u32,
    scrollbar_total: u64,
    scrollbar_offset: u64,
    scrollbar_len: u64,
    cells: Vec<u32>,
    extras: Vec<u32>,
}

fn freeze(term: &mut Terminal) -> FrozenState {
    let sb = term.scrollbar();
    let cap = term.capture(true).expect("capture failed");
    FrozenState {
        cols: cap.cols,
        rows: cap.rows,
        cursor_x: cap.cursor.x,
        cursor_y: cap.cursor.y,
        cursor_visible: cap.cursor.visible,
        cursor_in_viewport: cap.cursor.in_viewport,
        modes: cap.modes.bits(),
        kitty_keyboard_flags: cap.kitty_keyboard_flags,
        modify_other_keys_2: cap.modify_other_keys_2,
        alt_screen: cap.alt_screen,
        scrollback_rows: cap.scrollback_rows,
        scrollbar_total: sb.total,
        scrollbar_offset: sb.offset,
        scrollbar_len: sb.len,
        cells: cap.cells.to_vec(),
        extras: cap.extras.to_vec(),
    }
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(128))]

    #[test]
    fn random_vt_streams_are_chunk_invariant(
        stream in vt_stream_strategy(),
        chunk_sizes in proptest::collection::vec(1usize..=29, 1..48),
    ) {
        let mut whole = Terminal::new(40, 12, ScrollbackConfig::default()).expect("init whole");
        whole.feed(&stream);
        let expected = freeze(&mut whole);

        let mut chunked = Terminal::new(40, 12, ScrollbackConfig::default()).expect("init chunked");
        let mut offset = 0usize;
        let mut size_idx = 0usize;
        while offset < stream.len() {
            let size = chunk_sizes[size_idx % chunk_sizes.len()];
            let end = offset.saturating_add(size).min(stream.len());
            chunked.feed(&stream[offset..end]);
            offset = end;
            size_idx += 1;
        }
        let actual = freeze(&mut chunked);

        prop_assert_eq!(actual, expected);
    }

    #[test]
    fn single_byte_chunks_match_whole_write(stream in vt_stream_strategy()) {
        let mut whole = Terminal::new(32, 10, ScrollbackConfig::default()).expect("init whole");
        whole.feed(&stream);
        let expected = freeze(&mut whole);

        let mut by_byte = Terminal::new(32, 10, ScrollbackConfig::default()).expect("init byte");
        for byte in &stream {
            by_byte.feed(std::slice::from_ref(byte));
        }
        let actual = freeze(&mut by_byte);

        prop_assert_eq!(actual, expected);
    }
}
