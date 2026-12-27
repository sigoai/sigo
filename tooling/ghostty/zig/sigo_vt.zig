//! Sigo's extension to libghostty-vt (ADR-0028, ADR-0087), compiled into the native library and the browser wasm module.
//!
//! Exports a compact packed-buffer C ABI alongside Ghostty's own C API:
//! - Row-packed screen capture, so dirty rows cross the FFI or wasm boundary in bulk instead of cell by cell.
//! - Event buffer for terminal callbacks (bell, title, OSC 52 clipboard write).
//! - Answer buffer that keeps only Kitty graphics answers (`ESC _ G ... ESC \`): herdr-core answers every other query
//!   (DA, DSR, sizes).
//! - Scrollback history reader and case-sensitive or case-insensitive search.
//! - Kitty graphics: placement packing and RGBA pixel readback (PNG decodes through the bundled wuffs module).
//! - `sigo_vt_abi_info`, so Rust FFI tests check constants and C struct layouts against the compiled library.
//!
//! Packed format (`packages/terminal-engine/src/layout.ts`, `sigo-vt-sys`, and `sigo-terminal-renderer` read it; change them together):
//! - Cell: codepoint (0 when empty), foreground, background, style.
//! - Color: bits 24-25 are the source (0 default, 1 palette, 2 truecolor); the low 24 bits are the index or 0xRRGGBB.
//! - Style: bits 0-7 bold, italic, underline, strikethrough, inverse, invisible, blink, faint; bits 8-9 width (0 narrow, 1 wide,
//!   2 wide spacer tail, 3 end-of-line spacer); bit 10 hyperlink; bit 11 extra codepoints; bit 12 overline; bits 13-15 underline style.
//! - Row extras: the low 30 bits of word 0 count the used words after it; bit 31 means records were dropped for lack of space; bit 30
//!   means the row soft-wraps into the next one. Records are `[kind << 24 | len, x | x_end << 16, payload...]`: kind 1 holds `len` extra
//!   codepoints; kinds 2 and 3 hold a hyperlink or output directory URI of `len` UTF-8 bytes for columns `x..=x_end`.
//! - Kitty placement: PLACEMENT_WORDS words in the order of `Placement`. Row 0 is the first active row; history rows are negative.
//!   Pixel sizes follow the cell size given to `sigo_vt_resize`.

const std = @import("std");
const terminal = @import("terminal/main.zig");
const build_options = @import("terminal_options");
const kitty_storage = @import("terminal/kitty/graphics_storage.zig");
const KittyImage = @import("terminal/kitty/graphics_image.zig").Image;
const kitty_unicode = @import("terminal/kitty/graphics_unicode.zig");
const c = terminal.c_api;
const lib = @import("terminal/lib.zig");

const alloc = lib.alloc.default(null);

pub const CELL_WORDS: u32 = 4;
pub const EXTRA_WORDS: u32 = 256;
const MAX_GRAPHEME: u32 = 16;
const USED_MASK: u32 = 0x3fff_ffff;
const WRAP_BIT: u32 = 0x4000_0000;
const TRUNCATED_BIT: u32 = 0x8000_0000;
const MAX_URI: usize = 2048;
const MAX_EVENTS: usize = 4 << 20;
const MAX_CLIPBOARD: usize = 1 << 20;
/// Largest single Kitty answer retained (libghostty encodes answers into a 1 KiB buffer).
const MAX_ANSWER: usize = 4 << 10;
/// Pending answer bytes per terminal before newer answers are dropped.
const MAX_ANSWERS: usize = 64 << 10;

/// Per-terminal Kitty image storage cap in bytes; Ghostty evicts unplaced images LRU beyond this cap.
const KITTY_STORAGE_LIMIT: u64 = 64 << 20;
pub const MAX_PLACEMENTS: u32 = 64;
pub const PLACEMENT_WORDS: u32 = 16;

/// Packed placement field offsets (must match `sigo-vt-sys` and `sigo-terminal-renderer`).
const Placement = struct {
    const image = 0;
    const generation = 1;
    const col = 2;
    const row = 3;
    const x_offset = 4;
    const y_offset = 5;
    const width = 6;
    const height = 7;
    const source_x = 8;
    const source_y = 9;
    const source_width = 10;
    const source_height = 11;
    const z = 12;
    const cell_scaled = 13;
    const image_width = 14;
    const image_height = 15;
};

/// Image readback metadata: exported width, exported height, original width, original height, generation low 32 bits.
const IMAGE_INFO_LEN: u32 = 5;

const INFO_LEN: u32 = 32;
/// Packed info array slot indices (must match `sigo-vt-sys`).
const Info = struct {
    const cols = 0;
    const rows = 1;
    const dirty_rows = 2;
    const full = 3;
    const cursor_x = 4;
    const cursor_y = 5;
    const cursor_flags = 6;
    const cursor_style = 7;
    const modes = 8;
    const kitty = 9;
    const alt_screen = 10;
    const scrollback = 11;
    const held = 12;
    const history_cols = 13;
    const key_flags = 14;
    const placements = 15;
    const scrollback_trimmed = 16;
};

/// Non-DEC key-encoding state bits exposed in `info[Info.key_flags]`.
const KeyFlags = struct {
    /// xterm modifyOtherKeys level 2 (`CSI > 4 ; 2 m`).
    const modify_other_keys_2: u32 = 1;
};

/// DEC private modes packed into `info[Info.modes]` in bit order.
const TRACKED_MODES = [_]u16{ 1, 66, 2004, 9, 1000, 1002, 1003, 1005, 1006, 1015, 1004, 25, 1016, 2026, 7, 6, 12, 45, 67, 1035, 1036, 1007 };

const Event = struct {
    const bell = 1;
    const title = 2;
    const clipboard = 3;
};

/// ABI metadata exported for Rust FFI layout verification tests.
pub const SigoVtAbiInfo = extern struct {
    struct_size: u32,
    cell_words: u32,
    extra_words: u32,
    info_len: u32,
    placement_words: u32,
    max_placements: u32,
    image_info_len: u32,
    tracked_modes_len: u32,
    scrollbar_size: u32,
    scrollbar_align: u32,
    scroll_viewport_size: u32,
    scroll_viewport_align: u32,
    mouse_encoder_size_size: u32,
    mouse_encoder_size_align: u32,
    mouse_position_size: u32,
    mouse_position_align: u32,
};

export fn sigo_vt_abi_info(out: *SigoVtAbiInfo) callconv(.c) void {
    out.* = .{
        .struct_size = @sizeOf(SigoVtAbiInfo),
        .cell_words = CELL_WORDS,
        .extra_words = EXTRA_WORDS,
        .info_len = INFO_LEN,
        .placement_words = PLACEMENT_WORDS,
        .max_placements = MAX_PLACEMENTS,
        .image_info_len = IMAGE_INFO_LEN,
        .tracked_modes_len = TRACKED_MODES.len,
        .scrollbar_size = @sizeOf(c.terminal.TerminalScrollbar),
        .scrollbar_align = @alignOf(c.terminal.TerminalScrollbar),
        .scroll_viewport_size = @sizeOf(c.terminal.ScrollViewport),
        .scroll_viewport_align = @alignOf(c.terminal.ScrollViewport),
        .mouse_encoder_size_size = @sizeOf(c.mouse_encode.Size),
        .mouse_encoder_size_align = @alignOf(c.mouse_encode.Size),
        .mouse_position_size = @sizeOf(c.mouse_event.Position),
        .mouse_position_align = @alignOf(c.mouse_event.Position),
    };
}

const Pack = struct {
    state: c.render.RenderState = null,
    rows: c.render.RowIterator = null,
    cells: c.render.RowCells = null,
    cell_buf: []u32 = &.{},
    extra_buf: []u32 = &.{},
    dirty: []u8 = &.{},
    cap_rows: u32 = 0,
    cols: u32 = 0,

    fn isReady(self: *const Pack) bool {
        return self.state != null and self.rows != null and self.cells != null;
    }

    fn init(self: *Pack) bool {
        if (self.isReady()) return true;
        if (c.render.new(null, &self.state) != .success or
            c.render.row_iterator_new(null, &self.rows) != .success or
            c.render.row_cells_new(null, &self.cells) != .success)
        {
            self.deinit();
            return false;
        }
        return true;
    }

    fn deinit(self: *Pack) void {
        c.render.row_cells_free(self.cells);
        c.render.row_iterator_free(self.rows);
        c.render.free(self.state);
        if (self.cell_buf.len > 0) alloc.free(self.cell_buf);
        if (self.extra_buf.len > 0) alloc.free(self.extra_buf);
        if (self.dirty.len > 0) alloc.free(self.dirty);
        self.* = .{};
    }

    fn ensure(self: *Pack, cols: u32, rows: u32) bool {
        if (self.cols == cols and self.cap_rows >= rows) return true;
        const cell_buf = alloc.alloc(u32, cols * rows * CELL_WORDS) catch return false;
        const extra_buf = alloc.alloc(u32, rows * EXTRA_WORDS) catch {
            alloc.free(cell_buf);
            return false;
        };
        const dirty = alloc.alloc(u8, rows) catch {
            alloc.free(cell_buf);
            alloc.free(extra_buf);
            return false;
        };
        if (self.cell_buf.len > 0) alloc.free(self.cell_buf);
        if (self.extra_buf.len > 0) alloc.free(self.extra_buf);
        if (self.dirty.len > 0) alloc.free(self.dirty);
        @memset(cell_buf, 0);
        @memset(extra_buf, 0);
        @memset(dirty, 0);
        self.cell_buf = cell_buf;
        self.extra_buf = extra_buf;
        self.dirty = dirty;
        self.cols = cols;
        self.cap_rows = rows;
        return true;
    }
};

const Term = struct {
    raw: c.terminal.Terminal = null,
    screen: Pack = .{},
    history: Pack = .{},
    search: c.search.Search = null,
    /// Requested minimum scrollback lines (plus one standard page of slack in applyScrollback).
    scrollback: u32 = 0,
    /// Maximum scrollback page memory in bytes (0 disables scrollback).
    scrollback_bytes: u32 = 0,
    /// Tracked pin at row 0 of the primary screen's PageList; Ghostty marks it `garbage = true` on eviction.
    oldest_pin: ?*terminal.Pin = null,
    scrollback_trimmed: bool = false,
    events: []u8 = &.{},
    events_len: usize = 0,
    /// Kitty graphics answers since the last drain: repeated `u32 LE length + bytes`.
    answers: []u8 = &.{},
    answers_len: usize = 0,
    info: [INFO_LEN]u32 = [_]u32{0} ** INFO_LEN,
    uri: [MAX_URI]u8 = undefined,
    prev_uri: [MAX_URI]u8 = undefined,
    placements: [MAX_PLACEMENTS * PLACEMENT_WORDS]u32 = [_]u32{0} ** (MAX_PLACEMENTS * PLACEMENT_WORDS),
    image_info: [IMAGE_INFO_LEN]u32 = [_]u32{0} ** IMAGE_INFO_LEN,
    pixels: []u8 = &.{},

    fn pushEvent(self: *Term, kind: u8, sub: u8, payload: []const u8) void {
        const need = self.events_len + 6 + payload.len;
        if (need > MAX_EVENTS) return;
        if (need > self.events.len) {
            const grown = @max(need, self.events.len * 2, 256);
            const next = alloc.realloc(self.events, grown) catch return;
            self.events = next;
        }
        const at = self.events[self.events_len..];
        at[0] = kind;
        at[1] = sub;
        std.mem.writeInt(u32, at[2..6], @intCast(payload.len), .little);
        @memcpy(at[6 .. 6 + payload.len], payload);
        self.events_len = need;
    }

    fn pushAnswer(self: *Term, data: []const u8) void {
        const need = self.answers_len + 4 + data.len;
        if (need > MAX_ANSWERS) return;
        if (need > self.answers.len) {
            const grown = @max(need, self.answers.len * 2, 256);
            const next = alloc.realloc(self.answers, grown) catch return;
            self.answers = next;
        }
        const at = self.answers[self.answers_len..];
        std.mem.writeInt(u32, at[0..4], @intCast(data.len), .little);
        @memcpy(at[4 .. 4 + data.len], data);
        self.answers_len = need;
    }
};

fn termOf(userdata: ?*anyopaque) ?*Term {
    const ptr = userdata orelse return null;
    return @ptrCast(@alignCast(ptr));
}

/// Whether `data` is one complete Kitty graphics answer: `ESC _ G ... ESC \`.
fn isKittyAnswer(data: []const u8) bool {
    return data.len >= 5 and data.len <= MAX_ANSWER and
        std.mem.startsWith(u8, data, "\x1b_G") and std.mem.endsWith(u8, data, "\x1b\\");
}

fn onWritePty(_: c.terminal.Terminal, userdata: ?*anyopaque, ptr: [*]const u8, len: usize) callconv(.c) void {
    const t = termOf(userdata) orelse return;
    const data = ptr[0..len];
    if (isKittyAnswer(data)) t.pushAnswer(data);
}

fn onBell(_: c.terminal.Terminal, userdata: ?*anyopaque) callconv(.c) void {
    const t = termOf(userdata) orelse return;
    t.pushEvent(Event.bell, 0, &.{});
}

fn onReset(_: c.terminal.Terminal, userdata: ?*anyopaque) callconv(.c) void {
    const t = termOf(userdata) orelse return;
    resetPrimaryTrim(t);
}

fn primaryPages(t: *Term) ?*terminal.PageList {
    const wrapper = t.raw orelse return null;
    const primary = wrapper.terminal.screens.get(.primary) orelse return null;
    return &primary.pages;
}

fn untrackOldestPin(t: *Term) void {
    const pin = t.oldest_pin orelse return;
    t.oldest_pin = null;
    if (primaryPages(t)) |pages| {
        pages.untrackPin(pin);
    }
}

fn anchorOldestPin(t: *Term, pages: *terminal.PageList) void {
    const top = pages.getTopLeft(.screen);
    if (t.oldest_pin) |pin| {
        pin.* = top;
        pin.garbage = false;
        return;
    }
    t.oldest_pin = pages.trackPin(top) catch null;
}

fn resetPrimaryTrim(t: *Term) void {
    t.scrollback_trimmed = false;
    if (t.scrollback == 0 or t.scrollback_bytes == 0) {
        untrackOldestPin(t);
        return;
    }
    if (primaryPages(t)) |pages| {
        anchorOldestPin(t, pages);
    }
}

fn syncPrimaryTrim(t: *Term) void {
    if (t.scrollback == 0 or t.scrollback_bytes == 0) {
        t.scrollback_trimmed = false;
        untrackOldestPin(t);
        return;
    }
    const pages = primaryPages(t) orelse return;
    if (pages.total_rows <= pages.rows) {
        t.scrollback_trimmed = false;
        anchorOldestPin(t, pages);
        return;
    }
    if (t.oldest_pin) |pin| {
        if (pin.garbage) {
            t.scrollback_trimmed = true;
        }
    } else {
        anchorOldestPin(t, pages);
    }
}

/// Conservative slice-end check for `CSI ... 3 ... J` (`erase_display_scrollback`), supporting both 7-bit `ESC [` and UTF-8 C1 `\xc2\x9b`.
/// False positives are harmless because `syncPrimaryTrim` only resets `scrollback_trimmed` when primary scrollback rows actually drop to 0.
fn mightEndCsi3J(slice: []const u8) bool {
    if (slice.len == 0 or slice[slice.len - 1] != 'J') return false;
    var saw_three = false;
    var i = slice.len - 1;
    while (i > 0) {
        i -= 1;
        const b = slice[i];
        if (b == '3') {
            saw_three = true;
            continue;
        }
        if (b == '[') {
            if (!saw_three) return false;
            var k = i;
            while (k > 0) {
                k -= 1;
                const p = slice[k];
                if (p == 0x1b) return true;
                if (p < 0x20 or p == 0x7f) continue;
                return false;
            }
            return false;
        }
        if (b == 0x9b) {
            return saw_three and i > 0 and slice[i - 1] == 0xc2;
        }
        if ((b >= 0x20 and b <= 0x3f) or b < 0x1b or (b > 0x1b and b < 0x20) or b == 0x7f) {
            continue;
        }
        return false;
    }
    return false;
}

fn onTitle(_: c.terminal.Terminal, userdata: ?*anyopaque) callconv(.c) void {
    const t = termOf(userdata) orelse return;
    var title: lib.String = undefined;
    if (c.terminal.get(t.raw, .title, @ptrCast(&title)) != .success) {
        t.pushEvent(Event.title, 0, &.{});
        return;
    }
    t.pushEvent(Event.title, 0, title.ptr[0..title.len]);
}

fn onClipboardWrite(_: c.terminal.Terminal, userdata: ?*anyopaque, write: *const c.terminal.ClipboardWrite) callconv(.c) void {
    var accepted = false;
    if (termOf(userdata)) |t| {
        if (write.contents) |contents| {
            for (contents[0..write.contents_len]) |content| {
                const mime = content.mime.ptr[0..content.mime.len];
                if (!std.mem.startsWith(u8, mime, "text/")) continue;
                const data = content.data.ptr[0..content.data.len];
                if (data.len <= MAX_CLIPBOARD) {
                    t.pushEvent(Event.clipboard, @intCast(@intFromEnum(write.location) & 0xff), data);
                    accepted = true;
                }
                break;
            }
        }
    }
    const reply: c.terminal.ClipboardWriteReply = .{
        .size = @sizeOf(c.terminal.ClipboardWriteReply),
        .result = if (accepted) .success else .denied,
        .remember = false,
    };
    write.reply(write, &reply);
}

/// PNG decoder for Kitty graphics (`f=100`) using the bundled wuffs module.
fn decodePng(a: std.mem.Allocator, data: []const u8) terminal.sys.DecodeError!terminal.sys.Image {
    const wuffs = @import("wuffs");
    const result = wuffs.png.decode(a, data) catch |err| switch (err) {
        error.WuffsError => return error.InvalidData,
        error.OutOfMemory => return error.OutOfMemory,
        error.Overflow => return error.InvalidData,
    };
    return .{ .width = result.width, .height = result.height, .data = result.data };
}

export fn sigo_vt_new(
    cols: u16,
    rows: u16,
    scrollback: u32,
    scrollback_bytes: u32,
    track_output_cwd: bool,
) callconv(.c) ?*Term {
    terminal.sys.decode_png = &decodePng;
    const t = alloc.create(Term) catch return null;
    t.* = .{};
    if (c.terminal.new(null, &t.raw, @max(cols, 1), @max(rows, 1)) != .success) {
        alloc.destroy(t);
        return null;
    }
    if (t.raw) |wrapper| wrapper.stream.handler.sigo_track_output_cwd = track_output_cwd;
    if (!t.screen.init()) {
        sigo_vt_free(t);
        return null;
    }
    _ = c.terminal.set(t.raw, .userdata, @ptrCast(t));
    _ = c.terminal.set(t.raw, .write_pty, @ptrCast(&onWritePty));
    _ = c.terminal.set(t.raw, .bell, @ptrCast(&onBell));
    _ = c.terminal.set(t.raw, .reset, @ptrCast(&onReset));
    _ = c.terminal.set(t.raw, .title_changed, @ptrCast(&onTitle));
    _ = c.terminal.set(t.raw, .clipboard_write, @ptrCast(&onClipboardWrite));
    // Direct transmission only: file, temp-file, and shm media belong to the remote host filesystem.
    const off = false;
    _ = c.terminal.set(t.raw, .kitty_image_storage_limit, @ptrCast(&KITTY_STORAGE_LIMIT));
    _ = c.terminal.set(t.raw, .kitty_image_medium_file, @ptrCast(&off));
    _ = c.terminal.set(t.raw, .kitty_image_medium_shared_mem, @ptrCast(&off));
    _ = c.terminal.set(t.raw, .kitty_image_medium_temp_file, null);
    sigo_vt_set_scrollback(t, scrollback, scrollback_bytes);
    return t;
}

export fn sigo_vt_free(t: *Term) callconv(.c) void {
    untrackOldestPin(t);
    if (t.search != null) c.search.free(t.search);
    if (t.raw != null) c.terminal.free(t.raw);
    t.screen.deinit();
    t.history.deinit();
    if (t.events.len > 0) alloc.free(t.events);
    if (t.answers.len > 0) alloc.free(t.answers);
    if (t.pixels.len > 0) alloc.free(t.pixels);
    alloc.destroy(t);
}

/// Configure dual scrollback caps (lines and bytes).
/// Ghostty prunes scrollback by whole pages, so the line limit gets one standard page of slack (scaled to the column count) while the
/// byte limit applies as given.
export fn sigo_vt_set_scrollback(t: *Term, lines: u32, max_bytes: u32) callconv(.c) void {
    t.scrollback = lines;
    t.scrollback_bytes = max_bytes;
    applyScrollback(t);
    syncPrimaryTrim(t);
}

fn applyScrollback(t: *Term) void {
    if (t.scrollback == 0 or t.scrollback_bytes == 0) {
        const zero: usize = 0;
        _ = c.terminal.set(t.raw, .scrollback_max_bytes, @ptrCast(&zero));
        _ = c.terminal.set(t.raw, .scrollback_max_lines, @ptrCast(&zero));
        return;
    }
    var cols: u16 = 0;
    _ = c.terminal.get(t.raw, .cols, @ptrCast(&cols));
    const std_capacity = terminal.page.std_capacity;
    const page_rows: usize = if (std_capacity.adjust(.{ .cols = @max(cols, 1) })) |capacity| capacity.rows else |_| std_capacity.rows;
    const max_lines: usize = @as(usize, t.scrollback) + page_rows;
    const max_bytes: usize = t.scrollback_bytes;
    _ = c.terminal.set(t.raw, .scrollback_max_bytes, @ptrCast(&max_bytes));
    _ = c.terminal.set(t.raw, .scrollback_max_lines, @ptrCast(&max_lines));
}

export fn sigo_vt_raw(t: *Term) callconv(.c) c.terminal.Terminal {
    return t.raw;
}

export fn sigo_vt_write(t: *Term, ptr: [*]const u8, len: usize) callconv(.c) void {
    if (len == 0) return;
    if (t.oldest_pin == null) syncPrimaryTrim(t);
    var data = ptr[0..len];
    var ground = false;
    if (c.terminal.get(t.raw, .vt_ground, @ptrCast(&ground)) == .success and !ground) {
        var consumed: usize = 0;
        switch (c.terminal.vt_write_until_ground(t.raw, data.ptr, data.len, &consumed)) {
            .success => {
                syncPrimaryTrim(t);
                if (consumed >= data.len) return;
                data = data[consumed..];
            },
            // The whole slice was consumed without reaching ground (e.g. mid-sequence Kitty APC payload).
            // Feeding it again would duplicate the bytes inside the unfinished sequence.
            .no_value => {
                syncPrimaryTrim(t);
                return;
            },
            else => {},
        }
    }
    var start: usize = 0;
    var search: usize = 0;
    while (std.mem.indexOfScalarPos(u8, data, search, 'J')) |j| {
        search = j + 1;
        if (mightEndCsi3J(data[start..search])) {
            const chunk = data[start..search];
            c.terminal.vt_write(t.raw, chunk.ptr, chunk.len);
            syncPrimaryTrim(t);
            start = search;
        }
    }
    if (start < data.len) {
        const tail = data[start..];
        c.terminal.vt_write(t.raw, tail.ptr, tail.len);
        syncPrimaryTrim(t);
    }
}

/// Resize terminal grid and update device-pixel cell dimensions used for Kitty graphics placement sizing.
export fn sigo_vt_resize(t: *Term, cols: u16, rows: u16, cell_width: u32, cell_height: u32) callconv(.c) bool {
    const ok = c.terminal.resize(t.raw, @max(cols, 1), @max(rows, 1), cell_width, cell_height) == .success;
    applyScrollback(t);
    syncPrimaryTrim(t);
    return ok;
}

export fn sigo_vt_info(t: *Term) callconv(.c) [*]u32 {
    return &t.info;
}

export fn sigo_vt_events(t: *Term) callconv(.c) [*]u8 {
    return t.events.ptr;
}

export fn sigo_vt_events_len(t: *Term) callconv(.c) usize {
    return t.events_len;
}

export fn sigo_vt_events_clear(t: *Term) callconv(.c) void {
    t.events_len = 0;
}

export fn sigo_vt_answers(t: *Term) callconv(.c) [*]u8 {
    return t.answers.ptr;
}

export fn sigo_vt_answers_len(t: *Term) callconv(.c) usize {
    return t.answers_len;
}

export fn sigo_vt_answers_clear(t: *Term) callconv(.c) void {
    t.answers_len = 0;
}

/// Buffer address selector: 0 = cells, 1 = row extras, 2 = row dirty flags.
export fn sigo_vt_buffer(t: *Term, which: u32, history: bool) callconv(.c) usize {
    const pack = if (history) &t.history else &t.screen;
    return switch (which) {
        0 => @intFromPtr(pack.cell_buf.ptr),
        1 => @intFromPtr(pack.extra_buf.ptr),
        else => @intFromPtr(pack.dirty.ptr),
    };
}

fn pushExtra(extra: []u32, kind: u32, x: u32, x_end: u32, len: u32, payload_words: []const u32) void {
    const used = extra[0] & USED_MASK;
    const need = 2 + payload_words.len;
    if (1 + used + need > extra.len) {
        extra[0] |= TRUNCATED_BIT;
        return;
    }
    const at = 1 + used;
    extra[at] = (kind << 24) | len;
    extra[at + 1] = x | (x_end << 16);
    @memcpy(extra[at + 2 .. at + 2 + payload_words.len], payload_words);
    extra[0] = (extra[0] & ~USED_MASK) | @as(u32, @intCast(used + need));
}

fn linkAt(t: *Term, x: u32, y: u32) usize {
    var ref: c.grid_ref.CGridRef = .{};
    if (c.terminal.grid_ref(t.raw, .{ .tag = .viewport, .value = .{ .viewport = .{ .x = @intCast(x), .y = y } } }, &ref) != .success) return 0;
    var len: usize = 0;
    if (c.grid_ref.grid_ref_hyperlink_uri(&ref, &t.uri, MAX_URI, &len) != .success) return 0;
    return len;
}

fn flushLink(t: *Term, extra: []u32, directories: []u32, start: u32, end: u32, len: usize) void {
    if (len == 0) return;
    var words: [MAX_URI / 4]u32 = undefined;
    const directory = t.prev_uri[0] == 0;
    const bytes = t.prev_uri[@intFromBool(directory)..len];
    const n = (bytes.len + 3) / 4;
    @memset(words[0..n], 0);
    @memcpy(std.mem.sliceAsBytes(words[0..n])[0..bytes.len], bytes);
    pushExtra(if (directory) directories else extra, if (directory) 3 else 2, start, end, @intCast(bytes.len), words[0..n]);
}

fn appendDirectories(extra: []u32, directories: []const u32) void {
    const used = extra[0] & USED_MASK;
    const directory_words = directories[0] & USED_MASK;
    if (used + directory_words >= extra.len or directories[0] & TRUNCATED_BIT != 0) {
        return;
    }
    if (directory_words == 0) return;
    @memcpy(extra[1 + used ..][0..directory_words], directories[1 .. 1 + directory_words]);
    extra[0] += directory_words;
}

fn styleColor(color: terminal.Style.Color) u32 {
    return switch (color) {
        .none => 0,
        .palette => |index| (1 << 24) | @as(u32, index),
        .rgb => |rgb| (2 << 24) | (@as(u32, rgb.r) << 16) | (@as(u32, rgb.g) << 8) | rgb.b,
    };
}

/// Pack the current iterator row into `pack` at row index `y`.
///
/// Hot path: it reads the cells, styles, and grapheme slices that the render state already resolved instead of making several C API
/// calls per cell. That depends on internals of the pinned Ghostty commit, which the VT tests cover on an upgrade.
fn packRow(t: *Term, pack: *Pack, y: u32, viewport_y: u32) void {
    const cols = pack.cols;
    const out = pack.cell_buf[y * cols * CELL_WORDS ..][0 .. cols * CELL_WORDS];
    const extra = pack.extra_buf[y * EXTRA_WORDS ..][0..EXTRA_WORDS];
    @memset(out, 0);
    @memset(extra, 0);
    var directories: [EXTRA_WORDS]u32 = undefined;
    directories[0] = 0;
    var row: c.row.CRow = 0;
    var wrap = false;
    if (c.render.row_get(pack.rows, .raw, @ptrCast(&row)) == .success and
        c.row.get(row, .wrap, @ptrCast(&wrap)) == .success and wrap) extra[0] = WRAP_BIT;
    if (c.render.row_get(pack.rows, .cells, @ptrCast(&pack.cells)) != .success) return;
    const rc = pack.cells orelse return;
    const n: u32 = @intCast(@min(rc.raws.len, cols));
    var link_start: u32 = 0;
    var link_len: usize = 0;
    var x: u32 = 0;
    while (x < n) : (x += 1) {
        const o = out[x * CELL_WORDS ..][0..CELL_WORDS];
        const cell = rc.raws[x];
        var flags: u32 = @as(u32, @intFromEnum(cell.wide)) << 8;
        var bg: u32 = 0;
        if (cell.hasStyling()) {
            const style = rc.styles[x];
            const f = style.flags;
            if (f.bold) flags |= 1;
            if (f.italic) flags |= 2;
            if (f.underline != .none) flags |= 4;
            if (f.strikethrough) flags |= 8;
            if (f.inverse) flags |= 16;
            if (f.invisible) flags |= 32;
            if (f.blink) flags |= 64;
            if (f.faint) flags |= 128;
            if (f.overline) flags |= 1 << 12;
            flags |= (@as(u32, @intFromEnum(f.underline)) & 7) << 13;
            o[1] = styleColor(style.fg_color);
            bg = styleColor(style.bg_color);
        }
        switch (cell.content_tag) {
            .bg_color_palette => bg = (1 << 24) | @as(u32, cell.content.color_palette.data),
            .bg_color_rgb => {
                const rgb = cell.content.color_rgb;
                bg = (2 << 24) | (@as(u32, rgb.r) << 16) | (@as(u32, rgb.g) << 8) | rgb.b;
            },
            else => {},
        }
        o[2] = bg;

        // Kitty placeholder cells only position an image: colors and diacritics encode ids, so nothing but the background is text.
        if (cell.codepoint() == kitty_unicode.placeholder) {
            o[1] = 0;
            o[3] = @as(u32, @intFromEnum(cell.wide)) << 8;
            if (link_len > 0) {
                flushLink(t, extra, &directories, link_start, x - 1, link_len);
                link_len = 0;
            }
            continue;
        }

        if (cell.wide != .spacer_tail and cell.wide != .spacer_head and cell.hasText()) {
            o[0] = cell.codepoint();
            if (cell.hasGrapheme()) {
                const rest = rc.graphemes[x];
                const extra_n: u32 = @intCast(@min(rest.len, MAX_GRAPHEME));
                if (extra_n > 0) {
                    var graphemes: [MAX_GRAPHEME]u32 = undefined;
                    for (rest[0..extra_n], 0..) |cp, i| graphemes[i] = cp;
                    flags |= 1 << 11;
                    pushExtra(extra, 1, x, x, extra_n, graphemes[0..extra_n]);
                }
            }
        }

        if (cell.hyperlink) {
            const len = linkAt(t, x, viewport_y);
            if (len == 0 or t.uri[0] != 0) flags |= 1 << 10;
            const same = len > 0 and len == link_len and std.mem.eql(u8, t.uri[0..len], t.prev_uri[0..len]);
            if (!same) {
                flushLink(t, extra, &directories, link_start, x -| 1, link_len);
                link_start = x;
                link_len = len;
                @memcpy(t.prev_uri[0..len], t.uri[0..len]);
            }
        } else if (link_len > 0) {
            flushLink(t, extra, &directories, link_start, x - 1, link_len);
            link_len = 0;
        }
        o[3] = flags;
    }
    if (link_len > 0) flushLink(t, extra, &directories, link_start, x -| 1, link_len);
    appendDirectories(extra, &directories);
}

fn modeOn(raw: c.terminal.Terminal, mode: u16) bool {
    var config: c.terminal.ModeConfig = .{ .mode = mode & 0x7fff, .value = false };
    return c.terminal.get(raw, .mode, @ptrCast(&config)) == .success and config.value;
}

fn fillInfo(t: *Term, cols: u32, rows: u32) void {
    t.info[Info.cols] = cols;
    t.info[Info.rows] = rows;
    var cursor: c.render.Cursor = undefined;
    cursor.size = @sizeOf(c.render.Cursor);
    if (c.render.get(t.screen.state, .cursor, @ptrCast(&cursor)) == .success) {
        t.info[Info.cursor_x] = cursor.viewport_x;
        t.info[Info.cursor_y] = cursor.viewport_y;
        t.info[Info.cursor_flags] = @as(u32, @intFromBool(cursor.viewport_has_value)) |
            (@as(u32, @intFromBool(cursor.visible)) << 1) |
            (@as(u32, @intFromBool(cursor.blinking)) << 2) |
            (@as(u32, @intFromBool(cursor.wide_tail)) << 3) |
            (@as(u32, @intFromBool(cursor.password_input)) << 4);
        t.info[Info.cursor_style] = @intCast(@intFromEnum(cursor.visual_style));
    }
    var modes: u32 = 0;
    for (TRACKED_MODES, 0..) |mode, i| {
        if (modeOn(t.raw, mode)) modes |= @as(u32, 1) << @intCast(i);
    }
    t.info[Info.modes] = modes;
    var kitty: u8 = 0;
    _ = c.terminal.get(t.raw, .kitty_keyboard_flags, @ptrCast(&kitty));
    t.info[Info.kitty] = kitty;
    var key_flags: u32 = 0;
    if (t.raw) |wrapper| {
        if (wrapper.terminal.flags.modify_other_keys_2) key_flags |= KeyFlags.modify_other_keys_2;
    }
    t.info[Info.key_flags] = key_flags;
    var screen: c_int = 0;
    _ = c.terminal.get(t.raw, .active_screen, @ptrCast(&screen));
    t.info[Info.alt_screen] = @intCast(screen);
    var scrollback: usize = 0;
    _ = c.terminal.get(t.raw, .scrollback_rows, @ptrCast(&scrollback));
    t.info[Info.scrollback] = @intCast(scrollback);
    t.info[Info.scrollback_trimmed] = @intFromBool(t.scrollback_trimmed);
}

/// Capture the visible viewport: all rows when `force_full`, otherwise dirty rows only.
/// Returns the packed row count, or -1 on allocation failure.
export fn sigo_vt_capture(t: *Term, force_full: bool) callconv(.c) i32 {
    const pack = &t.screen;
    if (c.render.update(pack.state, t.raw) != .success) return -1;
    var cols: u16 = 0;
    var rows: u16 = 0;
    _ = c.render.get(pack.state, .cols, @ptrCast(&cols));
    _ = c.render.get(pack.state, .rows, @ptrCast(&rows));
    const resized = pack.cols != cols or pack.cap_rows < rows;
    if (!pack.ensure(cols, rows)) return -1;
    var dirty: c.render.Dirty = .false;
    _ = c.render.get(pack.state, .dirty, @ptrCast(&dirty));
    const full = force_full or resized or dirty == .full;
    @memset(pack.dirty[0..rows], 0);
    var count: u32 = 0;
    if (full or dirty != .false) {
        _ = c.render.get(pack.state, .row_iterator, @ptrCast(&pack.rows));
        if (full) {
            var y: u32 = 0;
            while (c.render.row_iterator_next(pack.rows)) : (y += 1) {
                if (y >= rows) break;
                packRow(t, pack, y, y);
                pack.dirty[y] = 1;
                count += 1;
            }
        } else {
            var y: u16 = 0;
            while (c.render.row_iterator_next_dirty(pack.rows, &y)) {
                if (y >= rows) break;
                packRow(t, pack, y, y);
                pack.dirty[y] = 1;
                count += 1;
            }
        }
    }
    _ = c.render.clean(pack.state);
    fillInfo(t, cols, rows);
    t.info[Info.placements] = packPlacements(t);
    t.info[Info.dirty_rows] = count;
    t.info[Info.full] = @intFromBool(full);
    return @intCast(count);
}

export fn sigo_vt_has_history_state(t: *Term) callconv(.c) bool {
    return t.history.isReady();
}

/// Pack up to one screen of scrollback rows starting at `start` (0 = oldest) into the history buffer. Both render states share the
/// terminal's dirty flags, so pending screen changes go into `t.screen` before the viewport scrolls.
export fn sigo_vt_history(t: *Term, start: u32, count: u32) callconv(.c) i32 {
    var total: usize = 0;
    _ = c.terminal.get(t.raw, .scrollback_rows, @ptrCast(&total));
    if (start >= total or count == 0) return 0;
    const pack = &t.history;
    if (!pack.init()) return -1;
    var rows: u16 = 0;
    var cols: u16 = 0;
    _ = c.terminal.get(t.raw, .rows, @ptrCast(&rows));
    _ = c.terminal.get(t.raw, .cols, @ptrCast(&cols));
    const want: u32 = @intCast(@min(@as(usize, count), total - start, rows));
    if (!pack.ensure(cols, rows)) return -1;
    _ = c.render.update(t.screen.state, t.raw);
    t.info[Info.history_cols] = cols;
    var saved_scrollbar: c.terminal.TerminalScrollbar = .{ .total = 0, .offset = 0, .len = 0 };
    const had_scrollbar = c.terminal.get(t.raw, .scrollbar, @ptrCast(&saved_scrollbar)) == .success;
    c.terminal.scroll_viewport(t.raw, .{ .tag = .row, .value = .{ .row = start } });
    var n: u32 = 0;
    if (c.render.update(pack.state, t.raw) == .success) {
        _ = c.render.get(pack.state, .row_iterator, @ptrCast(&pack.rows));
        while (n < want and c.render.row_iterator_next(pack.rows)) : (n += 1) {
            packRow(t, pack, n, n);
        }
    }
    if (had_scrollbar and saved_scrollbar.offset + saved_scrollbar.len < saved_scrollbar.total) {
        c.terminal.scroll_viewport(t.raw, .{ .tag = .row, .value = .{ .row = @intCast(saved_scrollbar.offset) } });
    } else {
        c.terminal.scroll_viewport(t.raw, .{ .tag = .bottom, .value = .{ .bottom = {} } });
    }
    _ = c.render.update(pack.state, t.raw);
    _ = c.render.clean(pack.state);
    return @intCast(n);
}

/// Search screen and scrollback; empty `needle` clears the active search.
/// Writes up to `cap` matches as 4 u32s `(start_row, start_col, end_row, end_col)` in screen coordinates.
export fn sigo_vt_search(t: *Term, needle: [*]const u8, len: usize, case_sensitive: bool, out: [*]u32, cap: u32) callconv(.c) i32 {
    if (t.search == null and c.search.new(null, &t.search, t.raw) != .success) return -1;
    if (len == 0) {
        _ = c.search.set(t.search, .needle, null);
        return 0;
    }
    const value: lib.String = .{ .ptr = needle, .len = len };
    const set = if (case_sensitive)
        c.search.setCaseSensitiveNeedleV1(t.search, &value)
    else
        c.search.set(t.search, .needle, @ptrCast(&value));
    if (set != .success or c.search.run(t.search) != .success) return -1;
    var buffer: c.selection.CSelectionBuffer = .{};
    _ = c.search.get(t.search, .matches, @ptrCast(&buffer));
    const total = buffer.len;
    if (total == 0) return 0;
    const storage = alloc.alloc(c.selection.CSelection, total) catch return -1;
    defer alloc.free(storage);
    for (storage) |*s| s.* = .{ .start = .{}, .end = .{} };
    buffer = .{ .ptr = storage.ptr, .cap = total, .len = 0 };
    if (c.search.get(t.search, .matches, @ptrCast(&buffer)) != .success) return -1;
    var written: u32 = 0;
    for (storage[0..buffer.len]) |sel| {
        if (written >= cap) break;
        var a: terminal.point.Coordinate = .{};
        var b: terminal.point.Coordinate = .{};
        if (c.terminal.point_from_grid_ref(t.raw, &sel.start, .screen, &a) != .success) continue;
        if (c.terminal.point_from_grid_ref(t.raw, &sel.end, .screen, &b) != .success) continue;
        if (a.y > b.y or (a.y == b.y and a.x > b.x)) std.mem.swap(terminal.point.Coordinate, &a, &b);
        const o = out[written * 4 ..][0..4];
        o[0] = a.y;
        o[1] = a.x;
        o[2] = b.y;
        o[3] = b.x;
        written += 1;
    }
    return @intCast(@min(total, std.math.maxInt(i32)));
}

export fn sigo_vt_placements(t: *Term) callconv(.c) [*]u32 {
    return &t.placements;
}

export fn sigo_vt_image_info(t: *Term) callconv(.c) [*]u32 {
    return &t.image_info;
}

/// Where a placement starts. Virtual placements have no position of their own: placeholder cells show them.
const Origin = struct { pin: *const terminal.Pin, col: i32 = 0, row: i32 = 0 };

fn placementOrigin(storage: *const kitty_storage.ImageStorage, p: *const kitty_storage.ImageStorage.Placement) ?Origin {
    return switch (p.location) {
        .pin => |pin| .{ .pin = pin },
        .virtual => null,
        .relative => |rel| origin: {
            const chain = storage.resolveChain(rel) orelse return null;
            break :origin switch (chain.root.location) {
                .pin => |pin| .{ .pin = pin, .col = chain.horizontal_offset, .row = chain.vertical_offset },
                else => null,
            };
        },
    };
}

/// One placement ready to pack; `row` is relative to the first active screen row (negative in history).
const PackedPlacement = struct {
    image: *const KittyImage,
    col: i32,
    row: i64,
    x_offset: u32,
    y_offset: u32,
    width: u32,
    height: u32,
    source_x: u32,
    source_y: u32,
    source_width: u32,
    source_height: u32,
    z: i32,
    /// Pixel fields stretch with the painted cell (placements over placeholder cells).
    cell_scaled: bool,
};

/// Fills `t.placements`; beyond MAX_PLACEMENTS the ones closest to the screen bottom are kept.
const PlacementPacker = struct {
    t: *Term,
    len: u32 = 0,

    fn rowAt(self: *const PlacementPacker, slot: u32) i32 {
        return @bitCast(self.t.placements[slot * PLACEMENT_WORDS + Placement.row]);
    }

    fn push(self: *PlacementPacker, p: PackedPlacement) void {
        const row: i32 = @intCast(std.math.clamp(p.row, std.math.minInt(i32), std.math.maxInt(i32)));
        var slot = self.len;
        if (self.len == MAX_PLACEMENTS) {
            // Full: replace the topmost placement if the new one is lower.
            slot = 0;
            var i: u32 = 1;
            while (i < MAX_PLACEMENTS) : (i += 1) {
                if (self.rowAt(i) < self.rowAt(slot)) slot = i;
            }
            if (row <= self.rowAt(slot)) return;
        } else self.len += 1;
        const o = self.t.placements[slot * PLACEMENT_WORDS ..][0..PLACEMENT_WORDS];
        o[Placement.image] = p.image.id;
        o[Placement.generation] = @truncate(p.image.generation);
        o[Placement.col] = @bitCast(p.col);
        o[Placement.row] = @bitCast(row);
        o[Placement.x_offset] = p.x_offset;
        o[Placement.y_offset] = p.y_offset;
        o[Placement.width] = p.width;
        o[Placement.height] = p.height;
        o[Placement.source_x] = p.source_x;
        o[Placement.source_y] = p.source_y;
        o[Placement.source_width] = p.source_width;
        o[Placement.source_height] = p.source_height;
        o[Placement.z] = @bitCast(p.z);
        o[Placement.cell_scaled] = @intFromBool(p.cell_scaled);
        o[Placement.image_width] = p.image.width;
        o[Placement.image_height] = p.image.height;
    }
};

/// Pack the placements of the active screen and its history into `t.placements` and return their count.
/// Rows count from the first active row wherever the viewport is scrolled.
fn packPlacements(t: *Term) u32 {
    if (comptime !build_options.kitty_graphics) return 0;
    const wrapper = t.raw orelse return 0;
    const term = wrapper.terminal;
    const screen = term.screens.active;
    const storage = &screen.kitty_images;
    if (storage.placements.count() == 0) return 0;
    const pages = &screen.pages;
    const top = pages.pointFromPin(.screen, pages.getTopLeft(.active)) orelse return 0;
    const top_y: i64 = @intCast(top.screen.y);
    var packer: PlacementPacker = .{ .t = t };
    var has_virtual = false;
    var it = storage.placements.iterator();
    while (it.next()) |entry| {
        const p = entry.value_ptr;
        if (p.location == .virtual) has_virtual = true;
        const image = storage.imageById(entry.key_ptr.image_id) orelse continue;
        const origin = placementOrigin(storage, p) orelse continue;
        if (origin.pin.garbage) continue;
        const at = pages.pointFromPin(.screen, origin.pin.*) orelse continue;
        const row = @as(i64, @intCast(at.screen.y)) - top_y + origin.row;
        const col = @as(i64, @intCast(at.screen.x)) + origin.col;
        const grid = p.gridSize(image, term);
        // Skip placements entirely below or beside the screen.
        if (row >= term.rows or col >= term.cols or col + grid.cols <= 0) continue;
        const size = p.pixelSize(image, term);
        const source = p.sourceRect(image);
        packer.push(.{
            .image = &image,
            .col = @intCast(col),
            .row = row,
            .x_offset = p.x_offset,
            .y_offset = p.y_offset,
            .width = size.width,
            .height = size.height,
            .source_x = source.x,
            .source_y = source.y,
            .source_width = source.width,
            .source_height = source.height,
            .z = p.z,
            .cell_scaled = false,
        });
    }
    if (has_virtual) packVirtualPlacements(&packer, term, top_y);
    return packer.len;
}

/// Placeholder rows merged into one rectangle of cells; `y` is the screen row of its first line.
const PlaceholderBlock = struct {
    run: kitty_unicode.Placement,
    y: i64,

    /// Extend the block by `run` if it continues the same image columns on the next line.
    fn append(self: *PlaceholderBlock, run: *const kitty_unicode.Placement, y: i64) bool {
        const b = &self.run;
        if (y != self.y + b.height or run.row != b.row + b.height or
            run.pin.x != b.pin.x or run.col != b.col or run.width != b.width or
            run.image_id != b.image_id or run.placement_id != b.placement_id) return false;
        b.height += 1;
        return true;
    }
};

/// Pack virtual placements where Unicode placeholder cells show them. Ghostty yields one run per line; lines of the same image are
/// merged first, so an image is one quad without seams between rows and takes one slot of MAX_PLACEMENTS.
fn packVirtualPlacements(packer: *PlacementPacker, term: *terminal.Terminal, top_y: i64) void {
    const cell_width = term.width_px / term.cols;
    const cell_height = term.height_px / term.rows;
    if (cell_width == 0 or cell_height == 0) return;
    const screen = term.screens.active;
    const pages = &screen.pages;
    // Ring of the latest blocks: a block leaves once MAX_PLACEMENTS newer ones exist.
    var blocks: [MAX_PLACEMENTS]PlaceholderBlock = undefined;
    var count: usize = 0;
    var it = kitty_unicode.placementIterator(pages.getTopLeft(.screen), null);
    next: while (it.next()) |run| {
        const at = pages.pointFromPin(.screen, run.pin) orelse continue;
        const y: i64 = @intCast(at.screen.y);
        for (blocks[0..@min(count, blocks.len)]) |*block| {
            if (block.append(&run, y)) continue :next;
        }
        blocks[count % blocks.len] = .{ .run = run, .y = y };
        count += 1;
    }
    for (blocks[0..@min(count, blocks.len)]) |*block| {
        const run = &block.run;
        const image = screen.kitty_images.imageById(run.image_id) orelse continue;
        const placed = run.renderPlacement(&screen.kitty_images, &image, cell_width, cell_height) catch continue;
        if (placed.dest_width == 0 or placed.dest_height == 0) continue;
        packer.push(.{
            .image = &image,
            .col = run.pin.x,
            .row = block.y - top_y,
            .x_offset = placed.offset_x,
            .y_offset = placed.offset_y,
            .width = placed.dest_width,
            .height = placed.dest_height,
            .source_x = placed.source_x,
            .source_y = placed.source_y,
            .source_width = placed.source_width,
            .source_height = placed.source_height,
            // Placeholder cells hold no text; like Ghostty, ignore the placement's own z and stay under the cursor.
            .z = -1,
            .cell_scaled = true,
        });
    }
}

/// Export Kitty image `id` as straight-alpha 8-bit RGBA, downsampling by integer stride if exceeding `max_side` or `max_bytes`.
export fn sigo_vt_image(t: *Term, id: u32, max_side: u32, max_bytes: u32) callconv(.c) usize {
    if (comptime !build_options.kitty_graphics) return 0;
    const wrapper = t.raw orelse return 0;
    const storage = &wrapper.terminal.screens.active.kitty_images;
    const image = storage.imageById(id) orelse return 0;
    return exportPixels(t, image, @max(max_side, 1), @max(max_bytes, 4));
}

fn exportPixels(t: *Term, image: KittyImage, max_side: u32, max_bytes: u32) usize {
    const data = image.renderData().bytes() orelse return 0;
    const channels: usize = switch (image.format) {
        .rgb => 3,
        .rgba => 4,
        .gray => 1,
        .gray_alpha => 2,
        else => return 0,
    };
    const w: usize = image.width;
    const h: usize = image.height;
    if (w == 0 or h == 0 or data.len < w * h * channels) return 0;
    var step: usize = 1;
    while ((w + step - 1) / step > max_side or (h + step - 1) / step > max_side or
        ((w + step - 1) / step) * ((h + step - 1) / step) * 4 > max_bytes) step += 1;
    const ow = (w + step - 1) / step;
    const oh = (h + step - 1) / step;
    const need = ow * oh * 4;
    if (t.pixels.len < need) {
        const next = alloc.realloc(t.pixels, need) catch return 0;
        t.pixels = next;
    }
    var y: usize = 0;
    while (y < oh) : (y += 1) {
        var x: usize = 0;
        while (x < ow) : (x += 1) {
            const src = data[((y * step) * w + x * step) * channels ..][0..channels];
            const dst = t.pixels[(y * ow + x) * 4 ..][0..4];
            switch (channels) {
                4 => @memcpy(dst, src),
                3 => {
                    @memcpy(dst[0..3], src);
                    dst[3] = 255;
                },
                2 => {
                    @memset(dst[0..3], src[0]);
                    dst[3] = src[1];
                },
                else => {
                    @memset(dst[0..3], src[0]);
                    dst[3] = 255;
                },
            }
        }
    }
    t.image_info = .{ @intCast(ow), @intCast(oh), image.width, image.height, @truncate(image.generation) };
    return @intFromPtr(t.pixels.ptr);
}
