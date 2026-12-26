use sigo_vt::{
    CursorVisibility, KeyMods, KittyPlacement, MouseAction, MouseButton, MouseEncoder, MouseFormat,
    MouseInput, MouseModes, MouseTracking, ScrollViewport, ScrollbackConfig, Terminal,
    TerminalEvent,
};

#[test]
fn feeds_utf8_cjk_graphemes_and_tracks_dirty_rows() {
    let mut term = Terminal::new(20, 4, ScrollbackConfig::default()).expect("terminal init");
    term.feed("hi 你好 e\u{0301}\r\n\x1b[31mred\x1b[0m".as_bytes());

    let first = term.capture(true).expect("initial full capture");
    assert_eq!((first.cols, first.rows), (20, 4));
    assert!(first.full);
    assert_eq!(first.dirty_rows, vec![0, 1, 2, 3]);
    assert_eq!(first.row_text(0), "hi 你好 e\u{0301}");
    assert_eq!(first.row_text(1), "red");
    assert_eq!((first.cursor.x, first.cursor.y), (3, 1));
    assert_eq!(first.cursor.visibility, CursorVisibility::Visible);

    // Capturing again with no input reports zero dirty rows.
    let clean = term.capture(false).expect("clean capture");
    assert!(!clean.full);
    assert_eq!(clean.dirty_rows, Vec::<u16>::new());

    // Updating only row 1 marks only row 1 dirty.
    term.feed(b"!");
    let partial = term.capture(false).expect("partial capture");
    assert!(!partial.full);
    assert_eq!(partial.dirty_rows, vec![1]);
    assert_eq!(partial.row_text(1), "red!");
}

#[test]
fn scrolls_viewport_reads_history_and_tracks_scrollback_trim() {
    let mut term = Terminal::new(20, 5, ScrollbackConfig::default()).expect("terminal init");
    assert!(!term.has_history_state());

    for i in 0..80 {
        term.feed(format!("L{i:03}\r\n").as_bytes());
    }

    let sb_bottom = term.scrollbar();
    assert_eq!(sb_bottom.len, 5);
    assert!(sb_bottom.total >= 80);
    assert!(sb_bottom.is_at_bottom());

    // Scroll up 20 rows and verify viewport content changes.
    term.scroll_viewport(ScrollViewport::Delta(-20));
    let sb_up = term.scrollbar();
    assert_eq!(sb_up.offset, sb_bottom.offset - 20);
    assert!(!sb_up.is_at_bottom());

    let cap_up = term.capture(true).expect("scrolled capture");
    let scrolled_top = cap_up.row_text(0);
    assert!(
        scrolled_top.starts_with('L') && scrolled_top != "L076",
        "unexpected scrolled row: {scrolled_top:?}"
    );

    // Reading history preserves the current scrolled viewport offset.
    let history = term.read_history(0, 5).expect("read history");
    assert_eq!(history.rows, 5);
    assert_eq!(history.row_text(0), "L000");
    assert!(term.has_history_state());
    assert_eq!(term.scrollbar().offset, sb_up.offset);

    // Scroll to top and back to bottom.
    term.scroll_viewport(ScrollViewport::Top);
    assert_eq!(term.scrollbar().offset, 0);
    term.scroll_viewport(ScrollViewport::Row(10));
    assert_eq!(term.scrollbar().offset, 10);
    term.scroll_viewport(ScrollViewport::Bottom);
    assert_eq!(term.scrollbar().offset, sb_bottom.offset);
}

#[test]
fn searches_case_insensitively_and_case_sensitively_across_scrollback() {
    let mut term = Terminal::new(32, 4, ScrollbackConfig::default()).expect("terminal init");
    term.feed(b"Alpha alpha ALPHA\r\n");
    for i in 0..10 {
        term.feed(format!("row-{i} Alpha\r\n").as_bytes());
    }

    let insensitive = term
        .search("alpha", false)
        .expect("case-insensitive search");
    assert_eq!(insensitive.total, 13);
    assert_eq!(insensitive.matches.len(), 13);

    let sensitive = term.search("ALPHA", true).expect("case-sensitive search");
    assert_eq!(sensitive.total, 1);
    assert_eq!(sensitive.matches.len(), 1);
    assert_eq!(sensitive.matches[0].start_row, 0);
    assert_eq!(sensitive.matches[0].start_col, 12);
    assert_eq!(sensitive.matches[0].end_col, 16);

    term.clear_search().expect("clear search");
}

#[test]
fn tracks_osc7_output_cwd_and_osc8_hyperlink_precedence() {
    let mut term = Terminal::new(60, 4, ScrollbackConfig::default()).expect("terminal init");
    term.feed(b"\x1b]7;file://host/Users/dev/repo\x07src/lib.rs ");
    term.feed(b"\x1b]8;;https://example.com\x07docs\x1b]8;;\x07 end\r\n");
    // DECSTR clears tracked cwd for subsequent prints until another OSC 7 arrives.
    term.feed(b"\x1b[!pafter-reset");

    let cap = term.capture(true).expect("capture cwd and links");
    assert_eq!(
        cap.output_cwd_at(0, 0).as_deref(),
        Some("file://host/Users/dev/repo")
    );
    assert_eq!(
        cap.output_cwd_at(16, 0).as_deref(),
        Some("file://host/Users/dev/repo")
    );
    let links = cap.row_hyperlinks(0);
    assert_eq!(links.len(), 1);
    assert_eq!(links[0].value, "https://example.com");
    assert_eq!(links[0].start_col, 11);
    assert_eq!(links[0].end_col, 14);
    assert_eq!(cap.output_cwd_at(0, 1), None);

    // Verify OSC 7 & OSC 8 survive scrollback, search, history reads, and subsequent feeds.
    for i in 0..40 {
        term.feed(format!("HISTORY-{i:03}\r\n").as_bytes());
    }
    term.feed(b"\x1b]7;file:///tmp/demo\x07src/lib.rs:1 \x1b]8;;https://sigo.ai/docs\x07the docs\x1b]8;;\x07 LINK_A\r\n");
    term.scroll_viewport(ScrollViewport::Top);
    let _ = term.capture(true).expect("cap top");
    let _ = term.search("HISTORY", false).expect("search");
    term.clear_search().expect("clear search");
    term.scroll_viewport(ScrollViewport::Bottom);
    let _ = term.read_history(0, 4).expect("read history");
    let cap2 = term.capture(true).expect("cap bottom");
    let row_a = (0..cap2.rows)
        .find(|&r| cap2.row_text(r).contains("LINK_A"))
        .expect("LINK_A row");
    assert_eq!(
        cap2.row_hyperlinks(row_a).len(),
        1,
        "post-scroll hyperlinks"
    );
    assert_eq!(
        cap2.output_cwd_at(2, row_a).as_deref(),
        Some("file:///tmp/demo"),
        "post-scroll cwd"
    );

    // Also verify after Kitty graphics APC + resizing wider (139x25) + feeding OSC 7 + OSC 8.
    term.feed(b"\x1b_Gi=42,f=32,s=1,v=1,a=T;/wAA/w==\x1b\\\r\n");
    assert!(term.resize(139, 25, 16, 36));
    term.scroll_viewport(ScrollViewport::Top);
    let _ = term.capture(true).expect("cap top 2");
    term.scroll_viewport(ScrollViewport::Bottom);
    let _ = term.read_history(0, 4).expect("read history 2");
    term.feed(b"\r\n\x1b]7;file:///tmp/demo\x07src/lib.rs:1 \x1b]8;;https://sigo.ai/docs\x07the docs\x1b]8;;\x07 \x1b]8;;javascript:alert(1)\x07bad\x1b]8;;\x07 LINK_LIVE\r\n");
    let cap3 = term.capture(true).expect("cap resized");
    let row_b = (0..cap3.rows)
        .find(|&r| cap3.row_text(r).contains("LINK_LIVE"))
        .expect("LINK_LIVE row");
    let links_b = cap3.row_hyperlinks(row_b);
    assert_eq!(links_b.len(), 2, "post-resize hyperlinks: {links_b:?}");
    assert_eq!(links_b[0].value, "https://sigo.ai/docs");
    assert_eq!(
        cap3.output_cwd_at(2, row_b).as_deref(),
        Some("file:///tmp/demo"),
        "post-resize cwd"
    );
}

#[test]
fn handles_kitty_graphics_placements_rgba_readback_and_query_answers() {
    let mut term = Terminal::new(20, 6, ScrollbackConfig::default()).expect("terminal init");
    assert!(term.resize(20, 6, 8, 16));

    // Direct 1x1 red RGBA pixel (f=32, s=1, v=1, i=42, a=T). Base64 of [255, 0, 0, 255] = "/wAA/w==".
    term.feed(b"\x1b_Gi=42,f=32,s=1,v=1,a=T;/wAA/w==\x1b\\");

    let answers = term.take_answers();
    assert_eq!(answers.len(), 1);
    assert_eq!(answers[0], b"\x1b_Gi=42;OK\x1b\\");
    assert_eq!(term.take_answers(), Vec::<Vec<u8>>::new());

    let cap = term.capture(true).expect("capture kitty placement");
    assert_eq!(cap.placements.len(), 1);
    assert_eq!(cap.placements[0].image_id, 42);
    assert_eq!(cap.placements[0].image_width, 1);
    assert_eq!(cap.placements[0].image_height, 1);

    let image = term.kitty_image(42, 64, 4096).expect("kitty image pixels");
    assert_eq!((image.width, image.height), (1, 1));
    assert_eq!(image.rgba, vec![255, 0, 0, 255]);
}

/// Kitty's first row and column diacritics (rowcolumn-diacritics.txt): the index is the encoded number.
const PLACEHOLDER_DIACRITICS: [char; 4] = ['\u{305}', '\u{30d}', '\u{30e}', '\u{310}'];

/// Unicode placeholders for one line of image `id`: image row `row` and the columns in `cols`.
fn placeholders(id: u8, row: usize, cols: std::ops::Range<usize>) -> String {
    let cells: String = cols
        .flat_map(|col| {
            [
                '\u{10eeee}',
                PLACEHOLDER_DIACRITICS[row],
                PLACEHOLDER_DIACRITICS[col],
            ]
        })
        .collect();
    format!("\x1b[38;2;0;0;{id}m{cells}\x1b[39m")
}

/// A 20 x 6 terminal with 10 x 20 px cells and a 20 x 10 px gray image `id` for each of `ids`, sent the way Claude Code sends
/// its previews: a virtual placement of 4 columns x 2 rows that shows nothing until placeholders are printed.
fn terminal_with_virtual_images(ids: &[u8]) -> Terminal {
    let mut term = Terminal::new(20, 6, ScrollbackConfig::default()).expect("terminal init");
    assert!(term.resize(20, 6, 10, 20));
    // 20 * 10 RGB pixels are 600 zero bytes: 800 base64 characters.
    let pixels = "A".repeat(800);
    for id in ids {
        term.feed(
            format!("\x1b_Ga=T,U=1,f=24,s=20,v=10,i={id},c=4,r=2,q=2;{pixels}\x1b\\").as_bytes(),
        );
    }
    term
}

fn boxes(term: &mut Terminal) -> Vec<(u32, i32, i32, u32, u32)> {
    let cap = term.capture(false).expect("capture placements");
    let mut boxes: Vec<_> = cap
        .placements
        .iter()
        .map(|p| (p.image_id, p.col, p.row, p.width, p.height))
        .collect();
    boxes.sort_unstable();
    boxes
}

#[test]
fn placeholder_block_draws_one_centered_image_and_no_text() {
    let mut term = terminal_with_virtual_images(&[7]);
    assert_eq!(boxes(&mut term), []);

    // Underline color carries a placement id (0 here: any) and SGR 4 and 9 must not leave lines behind.
    let (first, second) = (placeholders(7, 0, 0..4), placeholders(7, 1, 0..4));
    term.feed(format!("\x1b[2;3Ha\x1b[4;9m{first}\x1b[0mb\x1b[3;4H{second}").as_bytes());

    let cap = term.capture(true).expect("capture");
    assert_eq!(cap.row_text(1), "  a    b");
    assert_eq!(cap.row_text(2), "");
    // The 40 x 40 px block fits the 20 x 10 image at scale 2: 40 x 20 px with 10 px free above and below.
    let [placement] = cap.placements[..] else {
        panic!("expected one placement, got {:?}", cap.placements);
    };
    assert_eq!(
        placement,
        KittyPlacement {
            image_id: 7,
            generation: placement.generation,
            col: 3,
            row: 1,
            x_offset: 0,
            y_offset: 10,
            width: 40,
            height: 20,
            source_x: 0,
            source_y: 0,
            source_width: 20,
            source_height: 10,
            z: -1,
            cell_scaled: true,
            image_width: 20,
            image_height: 10,
        }
    );
    assert!(term.kitty_image(7, 64, 4096).is_some());
}

#[test]
fn placeholder_images_side_by_side_follow_scrolled_and_erased_cells() {
    let mut term = terminal_with_virtual_images(&[7, 8]);
    for row in 0..2 {
        let line = format!(
            "\x1b[{};1H{}{}",
            row + 1,
            placeholders(7, row, 0..4),
            placeholders(8, row, 0..4)
        );
        term.feed(line.as_bytes());
    }
    assert_eq!(boxes(&mut term), [(7, 0, 0, 40, 20), (8, 4, 0, 40, 20)]);

    // From row 1, four line feeds reach the last row and one more scrolls the block into history by a row.
    term.feed(b"\n\n\n\n\n");
    assert_eq!(boxes(&mut term), [(7, 0, -1, 40, 20), (8, 4, -1, 40, 20)]);

    // Erasing the lower line leaves the upper half of each image.
    term.feed(b"\x1b[1;1H\x1b[2K");
    assert_eq!(boxes(&mut term), [(7, 0, -1, 40, 10), (8, 4, -1, 40, 10)]);
}

#[test]
fn placeholders_show_the_part_of_the_image_they_name() {
    let mut term = terminal_with_virtual_images(&[7]);
    term.feed(placeholders(7, 1, 2..4).as_bytes());
    let cap = term.capture(true).expect("capture");
    let [p] = cap.placements[..] else {
        panic!("expected one placement, got {:?}", cap.placements);
    };
    // Lower right quarter of the block: 10 px of image, then the free band.
    assert_eq!((p.col, p.row, p.x_offset, p.y_offset), (0, 0, 0, 0));
    assert_eq!((p.width, p.height), (20, 10));
    assert_eq!(
        (p.source_x, p.source_y, p.source_width, p.source_height),
        (10, 5, 10, 5)
    );
}

#[test]
fn placeholders_without_their_image_stay_blank() {
    let mut term = Terminal::new(20, 6, ScrollbackConfig::default()).expect("terminal init");
    assert!(term.resize(20, 6, 10, 20));
    term.feed(format!("a{}b", placeholders(9, 0, 0..2)).as_bytes());
    let cap = term.capture(true).expect("capture");
    assert_eq!(cap.row_text(0), "a  b");
    assert_eq!(cap.placements, []);
}

#[test]
fn collects_bell_title_and_osc52_clipboard_events() {
    let mut term = Terminal::new(40, 4, ScrollbackConfig::default()).expect("terminal init");
    // Bell + OSC 2 title + OSC 52 clipboard write ("hello" = "aGVsbG8=").
    term.feed(b"\x07\x1b]2;Sigo Terminal\x07\x1b]52;c;aGVsbG8=\x07");

    let events = term.take_events();
    assert!(events.contains(&TerminalEvent::Bell));
    assert!(events.contains(&TerminalEvent::Title("Sigo Terminal".to_owned())));
    assert!(events.iter().any(|ev| matches!(
        ev,
        TerminalEvent::ClipboardWrite { data, .. } if data == b"hello"
    )));
    assert_eq!(term.take_events(), Vec::<TerminalEvent>::new());
}

#[test]
fn mouse_encoder_emits_sgr_x10_and_wheel_sequences() {
    let mut enc = MouseEncoder::new().expect("mouse encoder init");
    let sgr_modes = MouseModes {
        tracking: MouseTracking::Normal,
        format: MouseFormat::Sgr,
        cols: 80,
        rows: 24,
    };

    let press = enc.encode(
        &MouseInput {
            action: MouseAction::Press,
            button: Some(MouseButton::Left),
            mods: KeyMods::NONE,
            x: 17.0,
            y: 33.0,
            cell_width: 8.0,
            cell_height: 16.0,
            track_last_cell: false,
        },
        &sgr_modes,
    );
    assert_eq!(press, b"\x1b[<0;3;3M");

    let release = enc.encode(
        &MouseInput {
            action: MouseAction::Release,
            button: Some(MouseButton::Left),
            mods: KeyMods::SHIFT,
            x: 17.0,
            y: 33.0,
            cell_width: 8.0,
            cell_height: 16.0,
            track_last_cell: false,
        },
        &sgr_modes,
    );
    assert_eq!(release, b"\x1b[<4;3;3m");

    let wheel = enc.encode(
        &MouseInput {
            action: MouseAction::Press,
            button: Some(MouseButton::WheelUp),
            mods: KeyMods::NONE,
            x: 0.0,
            y: 0.0,
            cell_width: 8.0,
            cell_height: 16.0,
            track_last_cell: false,
        },
        &sgr_modes,
    );
    assert_eq!(wheel, b"\x1b[<64;1;1M");

    let disabled = enc.encode(
        &MouseInput {
            action: MouseAction::Press,
            button: Some(MouseButton::Left),
            mods: KeyMods::NONE,
            x: 0.0,
            y: 0.0,
            cell_width: 8.0,
            cell_height: 16.0,
            track_last_cell: false,
        },
        &MouseModes {
            tracking: MouseTracking::None,
            format: MouseFormat::Sgr,
            cols: 80,
            rows: 24,
        },
    );
    assert_eq!(disabled, Vec::<u8>::new());
}

#[test]
fn tracks_dec_1007_alternate_scroll_which_defaults_on() {
    let mut term = Terminal::new(20, 4, ScrollbackConfig::default()).expect("terminal init");
    assert!(
        term.capture(true)
            .expect("capture")
            .modes
            .alternate_scroll()
    );

    term.feed(b"\x1b[?1007l");
    assert!(
        !term
            .capture(false)
            .expect("capture")
            .modes
            .alternate_scroll()
    );

    term.feed(b"\x1b[?1007h");
    assert!(
        term.capture(false)
            .expect("capture")
            .modes
            .alternate_scroll()
    );
}
