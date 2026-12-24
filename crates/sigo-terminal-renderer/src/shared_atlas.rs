//! Device-owned glyph atlas sharing across panes (ADR-0087 §4, SIGO-1048).
//!
//! All panes rendered on a [`GpuShared`] device share a single set of wgpu pipelines, and all
//! panes with identical font family, font size, cell metrics, and display scale share one
//! [`Atlas`], [`FontStack`], and GPU [`GlyphPages`] texture pair.

use std::sync::{Arc, Mutex, Weak};

use rustc_hash::FxHashMap;

use crate::atlas::Atlas;
use crate::font::{FaceId, FontStack};
use crate::gpu::{GpuRenderer, GpuShared};
use crate::gpu_glyphs::GlyphPages;
use crate::scene::Metrics;

/// Computes canonical CSS-pixel cell metrics and DPR for a terminal font family and point/CSS size.
pub fn measure_cell_metrics(font_family: &str, font_size_px: f32, dpr: f32) -> Metrics {
    let dpr = if dpr.is_finite() && dpr >= 1.0 {
        dpr
    } else {
        2.0
    };
    let size = if font_size_px.is_finite() {
        font_size_px.clamp(8.0, 48.0)
    } else {
        14.0
    };
    let mut fonts = FontStack::new();
    let family = if font_family.trim().is_empty() {
        "JetBrains Mono"
    } else {
        font_family.trim()
    };
    fonts.set_families(family);
    fonts.set_size(size * dpr);
    let mut shaped = Vec::new();
    let adv_px = fonts.shape_line(FaceId(0), "M", &mut shaped);
    let (ascent_px, descent_px) = fonts.line_metrics(FaceId(0));
    let cell_width = (adv_px / dpr).max(5.0);
    let cell_height = ((ascent_px + descent_px) * 1.18 / dpr).ceil().max(10.0);
    let baseline = (ascent_px / dpr).max(7.0);
    Metrics {
        cell_width,
        cell_height,
        baseline,
        dpr,
    }
}

fn canonical_f32_bits(value: f32) -> u32 {
    if value == 0.0 {
        0.0f32.to_bits()
    } else {
        value.to_bits()
    }
}

/// Metrics key identifying a shared glyph atlas: font family, font size, cell geometry, and DPR.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct GlyphAtlasKey {
    pub font_family: String,
    pub font_size_bits: u32,
    pub cell_width_bits: u32,
    pub cell_height_bits: u32,
    pub baseline_bits: u32,
    pub dpr_bits: u32,
}

impl GlyphAtlasKey {
    pub fn new(font_family: &str, font_size: f32, metrics: Metrics) -> Self {
        Self {
            font_family: font_family.trim().to_owned(),
            font_size_bits: canonical_f32_bits(font_size),
            cell_width_bits: canonical_f32_bits(metrics.cell_width),
            cell_height_bits: canonical_f32_bits(metrics.cell_height),
            baseline_bits: canonical_f32_bits(metrics.baseline),
            dpr_bits: canonical_f32_bits(metrics.dpr),
        }
    }

    pub fn font_size(&self) -> f32 {
        f32::from_bits(self.font_size_bits)
    }

    pub fn dpr(&self) -> f32 {
        f32::from_bits(self.dpr_bits)
    }
}

/// Shared CPU + GPU glyph state for every pane matching a [`GlyphAtlasKey`].
pub struct SharedGlyphEntry {
    pub atlas: Atlas,
    pub pages: GlyphPages,
    pub fonts: FontStack,
}

/// Device-wide pool owning shared pipelines and weak-referenced metrics-keyed glyph atlases.
pub struct DeviceGlyphPool {
    shared: GpuShared,
    entries: Mutex<FxHashMap<GlyphAtlasKey, Weak<Mutex<SharedGlyphEntry>>>>,
}

impl DeviceGlyphPool {
    pub fn new(shared: GpuShared) -> Self {
        Self {
            shared,
            entries: Mutex::new(FxHashMap::default()),
        }
    }

    /// Device-owned pipelines, queue, and surface format shared across all panes.
    pub fn shared(&self) -> &GpuShared {
        &self.shared
    }

    /// Acquire (or create) the shared glyph atlas, GPU pages, and font stack for `key`.
    #[cfg_attr(
        target_arch = "wasm32",
        expect(
            clippy::arc_with_non_send_sync,
            reason = "wgpu handles are not Send in the browser, where there is one thread"
        )
    )]
    pub fn acquire(&self, key: GlyphAtlasKey) -> Arc<Mutex<SharedGlyphEntry>> {
        let mut map = self
            .entries
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        map.retain(|_, weak| weak.strong_count() > 0);
        if let Some(existing) = map.get(&key).and_then(Weak::upgrade) {
            return existing;
        }
        let (initial, limit) = self.shared.atlas_sizes();
        let mut fonts = FontStack::new();
        fonts.set_families(&key.font_family);
        fonts.set_size(key.font_size() * key.dpr().max(1.0));
        let entry = Arc::new(Mutex::new(SharedGlyphEntry {
            atlas: Atlas::new(initial, limit),
            pages: self.shared.glyph_pages(),
            fonts,
        }));
        map.insert(key, Arc::downgrade(&entry));
        entry
    }

    /// Create a pane [`GpuRenderer`] bound to the shared device pipelines and metrics-keyed atlas.
    pub fn create_pane(&self, key: GlyphAtlasKey) -> (GpuRenderer, Arc<Mutex<SharedGlyphEntry>>) {
        let entry = self.acquire(key);
        let guard = entry
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let renderer = GpuRenderer::new(&self.shared, &guard.pages);
        drop(guard);
        (renderer, entry)
    }

    /// Number of currently live shared atlas page sets held by active panes.
    pub fn active_atlas_count(&self) -> usize {
        let mut map = self
            .entries
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        map.retain(|_, weak| weak.strong_count() > 0);
        map.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::atlas::{Bitmap, GlyphKey, GlyphStyle, Rasterizer};
    use crate::color::Theme;
    use crate::grid::{Grid, TextKey};
    use crate::overlay::Overlay;
    use crate::scene::{CursorLook, Inputs, Scene};
    use crate::test_screen::{DEFAULT, Screen};

    #[test]
    fn glyph_atlas_key_normalizes_negative_zero_and_whitespace() {
        let a = GlyphAtlasKey::new(
            " JetBrains Mono ",
            14.0,
            Metrics {
                cell_width: 8.0,
                cell_height: 16.0,
                baseline: -0.0,
                dpr: 2.0,
            },
        );
        let b = GlyphAtlasKey::new(
            "JetBrains Mono",
            14.0,
            Metrics {
                cell_width: 8.0,
                cell_height: 16.0,
                baseline: 0.0,
                dpr: 2.0,
            },
        );
        assert_eq!(a, b);
    }

    #[test]
    fn measure_cell_metrics_scales_monotonically_with_font_size() {
        let small = measure_cell_metrics("JetBrains Mono", 10.0, 2.0);
        let medium = measure_cell_metrics("JetBrains Mono", 14.0, 2.0);
        let large = measure_cell_metrics("JetBrains Mono", 20.0, 2.0);
        assert!(small.cell_width < medium.cell_width);
        assert!(medium.cell_width < large.cell_width);
        assert!(small.cell_height < medium.cell_height);
        assert!(medium.cell_height < large.cell_height);
    }

    struct AsyncPlaceholderRasterizer {
        ready: bool,
        calls: usize,
        last_placeholder: bool,
    }

    impl Rasterizer for AsyncPlaceholderRasterizer {
        fn rasterize(
            &mut self,
            _text: &str,
            _style: GlyphStyle,
            width: u16,
            height: u16,
        ) -> Option<Bitmap> {
            self.calls += 1;
            if !self.ready {
                self.last_placeholder = true;
                return Some(Bitmap {
                    width,
                    height,
                    left: 0,
                    top: 0,
                    color: false,
                    foreground: None,
                    data: vec![0x22; usize::from(width) * usize::from(height)],
                });
            }
            self.last_placeholder = false;
            Some(Bitmap {
                width,
                height,
                left: 0,
                top: 0,
                color: false,
                foreground: None,
                data: vec![0xff; usize::from(width) * usize::from(height)],
            })
        }

        fn last_was_placeholder(&mut self) -> bool {
            self.last_placeholder
        }
    }

    #[test]
    fn placeholder_glyphs_are_never_written_to_atlas_and_retry_when_ready() {
        let mut grid = Grid::new(1, 1);
        // CJK character delegates to the platform rasterizer (absent from built-in JetBrains Mono).
        let screen = Screen::new(3, 1)
            .cursor((0, 0, 0), 0)
            .line(0, &[(0, DEFAULT, DEFAULT, &[(2, "中"), (0, ""), (1, "")])]);
        screen.apply(&mut grid);

        let mut fonts = FontStack::new();
        let mut atlas = Atlas::new(256, 1024);
        let mut scene = Scene::default();
        let theme = Theme::default();
        let metrics = Metrics::default();
        let cursor = CursorLook::default();
        let overlay = Overlay::default();
        let mut rasterizer = AsyncPlaceholderRasterizer {
            ready: false,
            calls: 0,
            last_placeholder: false,
        };

        let key = GlyphKey::Platform {
            text: TextKey('中' as u32),
            style: GlyphStyle(0),
            cells: 2,
        };

        // Pass 1: rasterizer returns a placeholder -> atlas MUST remain empty with zero uploads.
        let _ = scene.update(
            &mut grid,
            &mut Inputs {
                theme: &theme,
                metrics,
                cursor,
                overlay: &overlay,
                fonts: &mut fonts,
                atlas: &mut atlas,
                rasterizer: &mut rasterizer,
            },
        );
        assert_eq!(rasterizer.calls, 1);
        assert_eq!(atlas.get(&key), None, "placeholder must never enter atlas");
        assert!(
            atlas.take_uploads().is_empty(),
            "placeholder must never queue GPU atlas upload"
        );

        // Pass 2: off-thread rasterizer finishes -> rebuilding row caches the real glyph.
        rasterizer.ready = true;
        grid.mark_row_dirty(0);
        let _ = scene.update(
            &mut grid,
            &mut Inputs {
                theme: &theme,
                metrics,
                cursor,
                overlay: &overlay,
                fonts: &mut fonts,
                atlas: &mut atlas,
                rasterizer: &mut rasterizer,
            },
        );
        assert_eq!(rasterizer.calls, 2);
        assert!(
            matches!(atlas.get(&key), Some(Some(_))),
            "completed glyph must be cached in atlas"
        );
        assert_eq!(atlas.take_uploads().len(), 1);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn twelve_panes_with_same_font_share_one_pipeline_and_one_atlas_page_set() {
        let instance = wgpu::Instance::new(wgpu::InstanceDescriptor {
            backends: wgpu::Backends::METAL,
            ..wgpu::InstanceDescriptor::new_without_display_handle()
        });
        let Ok(adapter) =
            futures_poll_once(instance.request_adapter(&wgpu::RequestAdapterOptions {
                power_preference: wgpu::PowerPreference::HighPerformance,
                force_fallback_adapter: false,
                compatible_surface: None,
                apply_limit_buckets: false,
            }))
        else {
            return;
        };
        let Ok((device, queue)) =
            futures_poll_once(adapter.request_device(&wgpu::DeviceDescriptor {
                label: Some("sigo-shared-atlas-test"),
                ..Default::default()
            }))
        else {
            return;
        };

        let shared = GpuShared::new(device, queue, wgpu::TextureFormat::Bgra8Unorm);
        let pool = DeviceGlyphPool::new(shared);
        let key_default = GlyphAtlasKey::new("JetBrains Mono", 14.0, Metrics::default());

        let panes: Vec<_> = (0..12)
            .map(|_| pool.create_pane(key_default.clone()))
            .collect();
        assert_eq!(pool.active_atlas_count(), 1);
        for (_, entry) in &panes[1..] {
            assert!(
                Arc::ptr_eq(&panes[0].1, entry),
                "all 12 same-font panes must share the exact same atlas page set"
            );
        }

        // A pane with a different font size allocates a second atlas set while keeping the same device pipelines.
        let key_large = GlyphAtlasKey::new("JetBrains Mono", 18.0, Metrics::default());
        let (_large_pane, large_entry) = pool.create_pane(key_large);
        assert_eq!(pool.active_atlas_count(), 2);
        assert!(!Arc::ptr_eq(&panes[0].1, &large_entry));

        // Dropping all 12 default panes releases their shared atlas entry cleanly.
        drop(panes);
        assert_eq!(pool.active_atlas_count(), 1);
    }

    #[cfg(target_os = "macos")]
    fn futures_poll_once<F: Future>(future: F) -> F::Output {
        use std::pin::pin;
        use std::task::{Context, Poll, Waker};

        let waker = Waker::noop();
        let mut cx = Context::from_waker(waker);
        let mut pinned = pin!(future);
        loop {
            if let Poll::Ready(output) = pinned.as_mut().poll(&mut cx) {
                return output;
            }
            std::thread::yield_now();
        }
    }
}
