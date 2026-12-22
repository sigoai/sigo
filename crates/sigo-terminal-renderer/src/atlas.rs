//! Glyph atlas (SIGO-184): two pages -- single-channel coverage (font glyphs, geometric sprites) and premultiplied RGBA (color emoji); shelf packing,
//! grows on demand (side length doubles up to max_size; GPU copies old contents into the new texture), and evicts the entire page when full at the cap
//! (cleared and re-rasterized by the scene for the current screen, retaining only glyphs still in use).
//!
//! Glyphs can exceed a cell (italic overhang, ligatures, wide glyphs): slots are allocated by actual bitmap dimensions, offsets are given by [`Entry`],
//! and the scene positions them by offset rather than clipping to the cell.

use rustc_hash::FxHashMap as HashMap;

use crate::grid::TextKey;

/// Bold / italic.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct GlyphStyle(pub u8);

impl GlyphStyle {
    pub const BOLD: u8 = 1;
    pub const ITALIC: u8 = 2;

    pub fn bold(self) -> bool {
        self.0 & Self::BOLD != 0
    }

    pub fn italic(self) -> bool {
        self.0 & Self::ITALIC != 0
    }
}

/// A region inside the atlas (in device pixels).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Slot {
    pub x: u16,
    pub y: u16,
    pub width: u16,
    pub height: u16,
}

/// A rasterized bitmap. `left`/`top` give the top-left position: font glyphs are relative to the baseline origin (`top` positive upward),
/// while geometric sprites and platform glyphs are relative to the cell top-left (both 0).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Bitmap {
    pub width: u16,
    pub height: u16,
    pub left: i16,
    pub top: i16,
    /// Premultiplied RGBA; otherwise single-channel coverage.
    pub color: bool,
    pub data: Vec<u8>,
    /// Row-major foreground weights (`width * height` bytes) for a mixed-color
    /// RGBA glyph. The RGBA alpha already includes this coverage.
    pub foreground: Option<Vec<u8>>,
}

/// Platform rasterizer: draws grapheme clusters absent from the font stack (on wasm, uses the browser font stack for CJK and color emoji).
/// The bitmap is sized `width x height` (one or two cells) placed flush at the cell top-left; returns `None` when fully transparent.
pub trait Rasterizer {
    fn rasterize(
        &mut self,
        text: &str,
        style: GlyphStyle,
        width: u16,
        height: u16,
    ) -> Option<Bitmap>;

    /// Returns `true` when the last [`Self::rasterize`] call produced a temporary placeholder
    /// because the real glyph is still being rasterized off-thread. The renderer never caches
    /// placeholder entries in [`Atlas`], so the next rebuild of that row asks again once ready.
    fn last_was_placeholder(&mut self) -> bool {
        false
    }
}

/// Identifies a glyph inside the atlas.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum GlyphKey {
    /// Glyph from the font stack (face, glyph ID, synthetic bold/italic flags).
    Face {
        face: u16,
        glyph: u16,
        synthesis: u8,
    },
    /// Geometric sprite drawn at cell device-pixel dimensions.
    Sprite { c: char, width: u16, height: u16 },
    /// Grapheme cluster drawn by the platform rasterizer.
    Platform {
        text: TextKey,
        style: GlyphStyle,
        cells: u8,
    },
    /// UI text glyph from the font stack at `size` quarter device pixels (pane chrome, [`crate::chrome_text`]).
    Ui {
        size: u16,
        face: u16,
        glyph: u16,
        synthesis: u8,
    },
    /// UI text cluster drawn by the platform rasterizer (`text` interned by [`crate::chrome_text::UiText`]).
    UiPlatform { text: u32, size: u16, bold: bool },
}

/// An entry in the atlas.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Entry {
    pub slot: Slot,
    pub color: bool,
    pub has_foreground: bool,
    pub left: i16,
    pub top: i16,
}

/// Slot pending upload to a GPU texture.
pub struct Upload {
    pub color: bool,
    pub slot: Slot,
    pub data: Vec<u8>,
}

/// Atlas cannot fit the glyph even at max size: caller calls [`Atlas::reset`] and rebuilds the screen.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AtlasFull;

/// One square page using shelf packing (also packs native pane chrome sprites, [`crate::chrome`]).
#[derive(Clone, Copy, Debug)]
pub(crate) struct Page {
    pub(crate) size: u16,
    cursor_x: u16,
    cursor_y: u16,
    shelf: u16,
}

impl Page {
    pub(crate) fn new(size: u16) -> Self {
        Self {
            size,
            cursor_x: 0,
            cursor_y: 0,
            shelf: 0,
        }
    }

    /// Allocates a slot; leaves packing state untouched if it does not fit (after doubling the page, packing resumes from the same cursor so newly exposed space to the right of old shelves can still be used).
    pub(crate) fn allocate(&mut self, width: u16, height: u16) -> Option<Slot> {
        if width > self.size || height > self.size {
            return None;
        }
        let mut next = *self;
        if next.cursor_x + width > next.size {
            next.cursor_x = 0;
            next.cursor_y += next.shelf;
            next.shelf = 0;
        }
        if next.cursor_y + height > next.size {
            return None;
        }
        let slot = Slot {
            x: next.cursor_x,
            y: next.cursor_y,
            width,
            height,
        };
        next.cursor_x += width;
        next.shelf = next.shelf.max(height);
        *self = next;
        Some(slot)
    }
}

pub struct Atlas {
    /// [coverage page, color page].
    pages: [Page; 2],
    max_size: u16,
    /// `None` = fully transparent (space, etc.), occupies no slot.
    glyphs: HashMap<GlyphKey, Option<Entry>>,
    uploads: Vec<Upload>,
    /// Reset count: panes sharing the atlas use this to detect when their cells reference invalidated slots (SIGO-286).
    generation: u64,
}

impl Atlas {
    /// Number of resets (incremented on each [`Self::reset`]).
    pub fn generation(&self) -> u64 {
        self.generation
    }

    /// Both pages start at side length `initial`, doubling on demand up to `max_size`.
    pub fn new(initial: u16, max_size: u16) -> Self {
        let initial = initial.clamp(1, max_size.max(1));
        Self {
            pages: [Page::new(initial), Page::new(initial)],
            max_size: max_size.max(initial),
            glyphs: HashMap::default(),
            uploads: Vec::new(),
            generation: 0,
        }
    }

    /// Current side length of a page (used by the GPU side to create/resize textures).
    pub fn page_size(&self, color: bool) -> u16 {
        let [mono, rgba] = &self.pages;
        if color { rgba.size } else { mono.size }
    }

    /// Clears all glyphs (on font, size, or DPR change, or full-page eviction); page side lengths are kept without shrinking.
    pub fn reset(&mut self) {
        for page in &mut self.pages {
            *page = Page::new(page.size);
        }
        self.glyphs.clear();
        self.uploads.clear();
        self.generation += 1;
    }

    pub fn take_uploads(&mut self) -> Vec<Upload> {
        std::mem::take(&mut self.uploads)
    }

    /// Looks up a glyph already in the atlas: `Some(None)` means known transparent; `None` means not yet rasterized.
    pub fn get(&self, key: &GlyphKey) -> Option<Option<Entry>> {
        self.glyphs.get(key).copied()
    }

    /// Inserts a rasterized glyph (`None` recorded as transparent) and queues upload. Doubles the page if full; returns [`AtlasFull`] if still too large at the cap.
    pub fn insert(
        &mut self,
        key: GlyphKey,
        bitmap: Option<Bitmap>,
    ) -> Result<Option<Entry>, AtlasFull> {
        let Some(bitmap) = bitmap.filter(|bitmap| bitmap.width > 0 && bitmap.height > 0) else {
            self.glyphs.insert(key, None);
            return Ok(None);
        };
        let has_foreground = bitmap.foreground.is_some();
        debug_assert!(!has_foreground || bitmap.color);
        let packed_width = if has_foreground {
            bitmap.width.checked_mul(2).ok_or(AtlasFull)?
        } else {
            bitmap.width
        };
        let [mono, rgba] = &mut self.pages;
        let page = if bitmap.color { rgba } else { mono };
        let slot = loop {
            if let Some(slot) = page.allocate(packed_width, bitmap.height) {
                break slot;
            }
            if page.size >= self.max_size {
                return Err(AtlasFull);
            }
            page.size = page.size.saturating_mul(2).min(self.max_size);
        };
        let slot = Slot {
            width: bitmap.width,
            ..slot
        };
        let entry = Entry {
            slot,
            color: bitmap.color,
            has_foreground,
            left: bitmap.left,
            top: bitmap.top,
        };
        self.glyphs.insert(key, Some(entry));
        self.uploads.push(Upload {
            color: bitmap.color,
            slot,
            data: bitmap.data,
        });
        if let Some(foreground) = bitmap.foreground {
            self.uploads.push(Upload {
                color: true,
                slot: Slot {
                    x: slot.x + slot.width,
                    ..slot
                },
                data: foreground
                    .into_iter()
                    .flat_map(|weight| [weight, 0, 0, 0])
                    .collect(),
            });
        }
        Ok(Some(entry))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sprite(c: char) -> GlyphKey {
        GlyphKey::Sprite {
            c,
            width: 8,
            height: 16,
        }
    }

    fn bitmap(width: u16, height: u16, color: bool) -> Bitmap {
        Bitmap {
            width,
            height,
            left: 1,
            top: 12,
            color,
            foreground: None,
            data: vec![255; usize::from(width) * usize::from(height) * if color { 4 } else { 1 }],
        }
    }

    #[test]
    fn mixed_glyph_keeps_its_width_and_uploads_adjacent_foreground_weights() {
        let mut atlas = Atlas::new(32, 32);
        let mut mixed_bitmap = bitmap(2, 1, true);
        mixed_bitmap.foreground = Some(vec![17, 94]);
        let mixed = atlas
            .insert(sprite('a'), Some(mixed_bitmap))
            .unwrap()
            .unwrap();
        let next = atlas
            .insert(sprite('b'), Some(bitmap(1, 1, true)))
            .unwrap()
            .unwrap();
        assert_eq!(mixed.slot.width, 2);
        assert!(mixed.has_foreground);
        assert_eq!(next.slot.x, 4);
        let uploads = atlas.take_uploads();
        assert_eq!(uploads[1].slot.x, 2);
        assert_eq!(uploads[1].data, [17, 0, 0, 0, 94, 0, 0, 0]);
    }

    #[test]
    fn remembers_glyphs_and_blank_ones_without_taking_space() {
        let mut atlas = Atlas::new(64, 64);
        assert_eq!(atlas.get(&sprite('a')), None);
        let a = atlas
            .insert(sprite('a'), Some(bitmap(8, 16, false)))
            .unwrap();
        assert_eq!(atlas.get(&sprite('a')), Some(a));
        assert_eq!(atlas.insert(sprite(' '), None), Ok(None));
        assert_eq!(atlas.get(&sprite(' ')), Some(None));
        let b = atlas
            .insert(sprite('b'), Some(bitmap(8, 16, false)))
            .unwrap()
            .unwrap();
        assert_eq!(
            b.slot,
            Slot {
                x: 8,
                y: 0,
                width: 8,
                height: 16
            }
        );
        assert_eq!((b.left, b.top), (1, 12));
        assert_eq!(atlas.take_uploads().len(), 2);
        assert!(atlas.take_uploads().is_empty());
    }

    #[test]
    fn colour_glyphs_go_to_their_own_page() {
        let mut atlas = Atlas::new(32, 32);
        let mono = atlas
            .insert(sprite('a'), Some(bitmap(8, 16, false)))
            .unwrap()
            .unwrap();
        let emoji = atlas
            .insert(sprite('e'), Some(bitmap(16, 16, true)))
            .unwrap()
            .unwrap();
        assert!(!mono.color);
        assert!(emoji.color);
        // Both pages start packing from their top-left corner independently.
        assert_eq!((emoji.slot.x, emoji.slot.y), (0, 0));
        let uploads = atlas.take_uploads();
        assert_eq!(uploads[1].data.len(), 16 * 16 * 4);
    }

    #[test]
    fn grows_by_doubling_and_keeps_existing_slots() {
        let mut atlas = Atlas::new(16, 64);
        let first = atlas
            .insert(sprite('a'), Some(bitmap(16, 16, false)))
            .unwrap();
        assert_eq!(atlas.page_size(false), 16);
        let second = atlas
            .insert(sprite('b'), Some(bitmap(16, 16, false)))
            .unwrap()
            .unwrap();
        assert_eq!(atlas.page_size(false), 32);
        assert_eq!(atlas.get(&sprite('a')), Some(first), "增长后旧槽位不动");
        assert_ne!(Some(second.slot), first.map(|entry| entry.slot));
        assert_eq!(atlas.page_size(true), 16, "彩色页不跟着长");
    }

    #[test]
    fn reports_full_at_the_size_limit_and_recovers_after_reset() {
        let mut atlas = Atlas::new(16, 32);
        for c in ['a', 'b', 'c', 'd'] {
            assert!(atlas.insert(sprite(c), Some(bitmap(16, 16, false))).is_ok());
        }
        assert_eq!(
            atlas.insert(sprite('z'), Some(bitmap(16, 16, false))),
            Err(AtlasFull)
        );
        // A bitmap larger than the whole page can never fit.
        assert_eq!(
            atlas.insert(sprite('y'), Some(bitmap(40, 8, false))),
            Err(AtlasFull)
        );
        atlas.reset();
        assert_eq!(atlas.get(&sprite('a')), None, "回收后要重新光栅");
        assert_eq!(atlas.page_size(false), 32, "回收不缩页");
        assert!(
            atlas
                .insert(sprite('z'), Some(bitmap(16, 16, false)))
                .is_ok()
        );
    }
}
