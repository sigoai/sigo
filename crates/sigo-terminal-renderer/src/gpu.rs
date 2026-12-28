//! wgpu rendering: one instanced pipeline for cells (background, underline, strikethrough, cursor) and another pass for glyphs (`gpu_glyphs`, two-page atlas).
//! Order: cells -> glyphs -> cursor (solid block cursor covers glyphs, matching the existing renderer). Platform-independent: renders into a caller-supplied texture--on wasm,
//! the WebGPU canvas current texture (`web.rs`); on native, a CAMetalLayer drawable (SIGO-190).
//!
//! One device draws multiple panes (SIGO-187): [`GpuShared`] holds the device, queue, two pipelines, and error slot, created once; each pane has a
//! [`GpuRenderer`] holding only its own uniforms, instance buffers, and atlas textures. When a pane is dropped, those are released while the device and pipelines remain for other panes.
//! Pane title bars and divider accent lines are drawn natively ([`crate::gpu_chrome`], SIGO-529) in the same pass, after the panes.
//! Kitty images ([`crate::gpu_kitty`], SIGO-304) draw inside each pane: `z < 0` after cell backgrounds, `z >= 0` after the text.

use std::fmt;
use std::sync::{Arc, Mutex};

use crate::atlas::Atlas;
use crate::color::Rgb;
use crate::gpu_chrome::{ChromeLayer, ChromePipeline};
use crate::gpu_glyphs::{GlyphPages, GlyphPass, GlyphPipeline, Layer};
use crate::gpu_kitty::{ImageStamp, KittyLayer, KittyPipeline};
use crate::numeric::f32_from_u32;
use crate::scene::{Instance, Metrics, Scene, Update};
use crate::scene::{
    flags::{PINNED, SOLID},
    pack,
};

#[derive(Debug)]
pub struct RenderError(pub String);

impl fmt::Display for RenderError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl std::error::Error for RenderError {}

#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, bytemuck::Pod, bytemuck::Zeroable)]
struct Uniforms {
    viewport: [f32; 2],
    underline: [f32; 2],
    strike: [f32; 2],
    /// `[0]` is the sub-row scroll downward offset (device pixels, SIGO-192).
    scroll: [f32; 2],
    /// Cell origin position within the viewport (device pixels): on single-canvas, a pane's viewport is its full clip rect, and cells start after padding (SIGO-286).
    origin: [f32; 2],
    /// Visual content scale `[sx, sy]` (defaults to `[1.0, 1.0]`; used during FLIP pane transitions).
    scale: [f32; 2],
    /// Corner radii `[tl, tr, br, bl]` in device pixels, clamped to pane dimensions.
    radius: [f32; 4],
}

pub(crate) fn sanitize_scale(scale: [f32; 2]) -> [f32; 2] {
    scale.map(|value| {
        if value.is_finite() && value > 0.0 {
            value
        } else {
            1.0
        }
    })
}

fn clamp_radii(radius: [f32; 4], width: f32, height: f32) -> [f32; 4] {
    if !width.is_finite() || !height.is_finite() || width <= 0.0 || height <= 0.0 {
        return [0.0; 4];
    }
    let mut r = radius.map(|value| {
        if value.is_finite() && value > 0.0 {
            value
        } else {
            0.0
        }
    });
    let mut scale = 1.0_f32;
    let pairs = [
        (r[0] + r[1], width),
        (r[3] + r[2], width),
        (r[0] + r[3], height),
        (r[1] + r[2], height),
    ];
    for (sum, span) in pairs {
        if sum > span && sum > 0.0 {
            scale = scale.min(span / sum);
        }
    }
    if scale < 1.0 {
        for value in &mut r {
            *value *= scale;
        }
    }
    r.map(|value| if value == 0.0 { 0.0 } else { value })
}

/// Glyph uniforms for text drawn over a whole `viewport` (device pixels): no origin, scroll, scale, or corner clip (pane chrome, SIGO-529).
pub(crate) fn surface_glyph_uniforms(viewport: (u32, u32)) -> [u8; size_of::<Uniforms>()] {
    let uniforms = Uniforms {
        viewport: [
            f32_from_u32(viewport.0.max(1)),
            f32_from_u32(viewport.1.max(1)),
        ],
        underline: [0.0; 2],
        strike: [0.0; 2],
        scroll: [0.0; 2],
        origin: [0.0; 2],
        scale: [1.0; 2],
        radius: [0.0; 4],
    };
    bytemuck::cast(uniforms)
}

impl Uniforms {
    fn build(
        viewport: [f32; 2],
        origin: [f32; 2],
        scroll: f32,
        radius: [f32; 4],
        scale: [f32; 2],
        metrics: &Metrics,
    ) -> Self {
        let norm = |value: f32| if value == 0.0 { 0.0 } else { value };
        let underline = metrics.underline();
        let strike = metrics.strike();
        Self {
            viewport: [norm(viewport[0]), norm(viewport[1])],
            underline: [norm(underline.0), norm(underline.1)],
            strike: [norm(strike.0), norm(strike.1)],
            // Round to device pixels: cell edges and glyph texels align to the pixel grid so scrolling stays sharp.
            scroll: [norm((scroll * metrics.dpr).round()), 0.0],
            origin: [norm(origin[0]), norm(origin[1])],
            scale: sanitize_scale(scale),
            radius: clamp_radii(radius, viewport[0], viewport[1]),
        }
    }
}

fn backdrop_instance(
    viewport: [f32; 2],
    origin: [f32; 2],
    scale: [f32; 2],
    background: Rgb,
) -> Instance {
    let norm = |value: f32| if value == 0.0 { 0.0 } else { value };
    let scale = sanitize_scale(scale);
    Instance {
        rect: [
            norm(-origin[0] / scale[0]),
            norm(-origin[1] / scale[1]),
            norm(viewport[0] / scale[0]),
            norm(viewport[1] / scale[1]),
        ],
        fg: pack(background, 255),
        bg: pack(background, 255),
        flags: SOLID | PINNED,
        pad: 0,
    }
}

const INSTANCE_ATTRIBUTES: [wgpu::VertexAttribute; 4] = wgpu::vertex_attr_array![
    0 => Float32x4,
    1 => Uint32,
    2 => Uint32,
    3 => Uint32,
];

/// Initial atlas page side length: one page holds all 4 ASCII styles at 2x DPR; doubles when more CJK/emoji are added.
const ATLAS_INITIAL: u32 = 512;
/// Maximum atlas page side length (also capped by device limits): 4096^2 = 16 MiB for single-channel, 64 MiB for color; reclaimed when full.
const ATLAS_LIMIT: u32 = 4096;

/// Shared across all panes on a device: device, queue, surface format, two pipelines, and device error slot. Cloning only increments refcounts.
#[derive(Clone)]
pub struct GpuShared {
    device: wgpu::Device,
    queue: wgpu::Queue,
    format: wgpu::TextureFormat,
    pipeline: wgpu::RenderPipeline,
    corner_mask: wgpu::RenderPipeline,
    bind_layout: wgpu::BindGroupLayout,
    glyphs: GlyphPipeline,
    /// Shared 1x1 placeholder pages bound until a pane selects its metrics-keyed atlas.
    empty_glyphs: GlyphPages,
    /// Native pane chrome (title bars, divider accent lines, SIGO-529).
    chrome: ChromePipeline,
    /// Kitty graphics placements (SIGO-304).
    kitty: KittyPipeline,
    /// First uncaptured error reported by the device (validation error, device lost, etc.), taken and reported by the caller.
    error: Arc<Mutex<Option<String>>>,
}

/// Per-pane GPU resources: uniforms (viewport size changes with canvas), cell instance buffer, and glyph instance buffers (atlas textures live in [`GlyphPages`]).
pub struct GpuRenderer {
    shared: GpuShared,
    uniforms: wgpu::Buffer,
    bind_group: wgpu::BindGroup,
    glyphs: GlyphPass,
    /// Backdrop color filling the pane's clip rect on single-canvas (one instance, SIGO-286).
    backdrop: wgpu::Buffer,
    instances: wgpu::Buffer,
    instance_count: u32,
    /// Cell instance count: subsequent cursor and overlay instances are drawn above glyphs.
    cell_count: u32,
    /// Cell instances for the row just above the viewport (SIGO-192), drawn with cells before glyphs.
    above: std::ops::Range<u32>,
    /// Whether the row above the viewport is currently non-empty and active (skips empty draw calls when inactive).
    above_active: bool,
    /// Sub-row scroll downward offset (CSS pixels, SIGO-192).
    scroll: f32,
    /// Whether any corner radius is positive for this pane's latest prepared layout.
    has_radius: bool,
    /// Last uniforms and backdrop instance written to the GPU (skips `queue.write_buffer` when unchanged).
    last_uniforms: Option<Uniforms>,
    last_backdrop: Option<Instance>,
    /// Kitty images of this pane (SIGO-304).
    kitty: KittyLayer,
}

/// Request a high-performance adapter and device. WebGPU and native do not bind to a surface (each target manages its own canvas); WebGL2 adapters
/// are bound to a canvas's GL context and require `surface` (SIGO-187 fallback).
pub async fn request_device(
    instance: &wgpu::Instance,
    surface: Option<&wgpu::Surface<'_>>,
) -> Result<(wgpu::Adapter, wgpu::Device, wgpu::Queue), RenderError> {
    let adapter = instance
        .request_adapter(&wgpu::RequestAdapterOptions {
            power_preference: wgpu::PowerPreference::HighPerformance,
            force_fallback_adapter: false,
            compatible_surface: surface,
            apply_limit_buckets: false,
        })
        .await
        .map_err(|error| RenderError(format!("没有可用的 GPU 适配器：{error}")))?;
    let (device, queue) = adapter
        .request_device(&wgpu::DeviceDescriptor {
            label: Some("sigo-terminal"),
            required_limits: wgpu::Limits::downlevel_webgl2_defaults()
                .using_resolution(adapter.limits()),
            ..Default::default()
        })
        .await
        .map_err(|error| RenderError(format!("建 GPU 设备失败：{error}")))?;
    Ok((adapter, device, queue))
}

impl GpuShared {
    /// Build pipelines on the given device. `format` is the surface texture format (should be non-sRGB: the shader blends in gamma space to match Canvas 2D
    /// compositing). Device uncaptured errors are handled here (a device can only have one handler).
    pub fn new(device: wgpu::Device, queue: wgpu::Queue, format: wgpu::TextureFormat) -> Self {
        let error: Arc<Mutex<Option<String>>> = Arc::default();
        let sink = Arc::clone(&error);
        device.on_uncaptured_error(Arc::new(move |reported: wgpu::Error| {
            if let Ok(mut slot) = sink.lock() {
                slot.get_or_insert_with(|| reported.to_string());
            }
        }));
        let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("terminal"),
            source: wgpu::ShaderSource::Wgsl(include_str!("shader.wgsl").into()),
        });
        let bind_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("terminal"),
            entries: &[wgpu::BindGroupLayoutEntry {
                binding: 0,
                visibility: wgpu::ShaderStages::VERTEX_FRAGMENT,
                ty: wgpu::BindingType::Buffer {
                    ty: wgpu::BufferBindingType::Uniform,
                    has_dynamic_offset: false,
                    min_binding_size: None,
                },
                count: None,
            }],
        });
        let layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("terminal"),
            bind_group_layouts: &[Some(&bind_layout)],
            immediate_size: 0,
        });
        let pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("terminal"),
            layout: Some(&layout),
            vertex: wgpu::VertexState {
                module: &shader,
                entry_point: Some("vs_main"),
                compilation_options: wgpu::PipelineCompilationOptions::default(),
                buffers: &[Some(wgpu::VertexBufferLayout {
                    array_stride: size_of::<Instance>() as u64,
                    step_mode: wgpu::VertexStepMode::Instance,
                    attributes: &INSTANCE_ATTRIBUTES,
                })],
            },
            primitive: wgpu::PrimitiveState {
                topology: wgpu::PrimitiveTopology::TriangleStrip,
                ..Default::default()
            },
            depth_stencil: None,
            multisample: wgpu::MultisampleState::default(),
            fragment: Some(wgpu::FragmentState {
                module: &shader,
                entry_point: Some("fs_main"),
                compilation_options: wgpu::PipelineCompilationOptions::default(),
                targets: &[Some(wgpu::ColorTargetState {
                    format,
                    blend: None,
                    write_mask: wgpu::ColorWrites::ALL,
                })],
            }),
            multiview_mask: None,
            cache: None,
        });
        let corner_shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("terminal corner mask"),
            source: wgpu::ShaderSource::Wgsl(include_str!("corner.wgsl").into()),
        });
        let mask_blend = wgpu::BlendComponent {
            src_factor: wgpu::BlendFactor::Zero,
            dst_factor: wgpu::BlendFactor::SrcAlpha,
            operation: wgpu::BlendOperation::Add,
        };
        let corner_mask = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("terminal corner mask"),
            layout: Some(&layout),
            vertex: wgpu::VertexState {
                module: &corner_shader,
                entry_point: Some("vs_main"),
                compilation_options: wgpu::PipelineCompilationOptions::default(),
                buffers: &[],
            },
            primitive: wgpu::PrimitiveState {
                topology: wgpu::PrimitiveTopology::TriangleStrip,
                ..Default::default()
            },
            depth_stencil: None,
            multisample: wgpu::MultisampleState::default(),
            fragment: Some(wgpu::FragmentState {
                module: &corner_shader,
                entry_point: Some("fs_main"),
                compilation_options: wgpu::PipelineCompilationOptions::default(),
                targets: &[Some(wgpu::ColorTargetState {
                    format,
                    blend: Some(wgpu::BlendState {
                        color: mask_blend,
                        alpha: mask_blend,
                    }),
                    write_mask: wgpu::ColorWrites::ALL,
                })],
            }),
            multiview_mask: None,
            cache: None,
        });
        let glyphs = GlyphPipeline::new(&device, format);
        let empty_glyphs = GlyphPages::placeholder(&device);
        let chrome = ChromePipeline::new(&device, format);
        let kitty = KittyPipeline::new(&device, format);
        Self {
            device,
            queue,
            format,
            pipeline,
            corner_mask,
            bind_layout,
            glyphs,
            empty_glyphs,
            chrome,
            kitty,
            error,
        }
    }

    /// Take the reported device error, if any.
    pub fn take_error(&self) -> Option<String> {
        self.error.lock().ok().and_then(|mut slot| slot.take())
    }

    pub fn device(&self) -> &wgpu::Device {
        &self.device
    }

    pub fn queue(&self) -> &wgpu::Queue {
        &self.queue
    }

    pub fn format(&self) -> wgpu::TextureFormat {
        self.format
    }

    fn limit(&self) -> u32 {
        ATLAS_LIMIT.min(self.device.limits().max_texture_dimension_2d)
    }

    /// Atlas page (initial side length, limit): CPU-side [`Atlas`] is built with these two sizes.
    pub fn atlas_sizes(&self) -> (u16, u16) {
        let limit = self.limit();
        let clamp = |value: u32| u16::try_from(value).unwrap_or(u16::MAX);
        (clamp(ATLAS_INITIAL.min(limit)), clamp(limit))
    }

    /// Per-surface native chrome state (SIGO-529).
    pub fn chrome(&self) -> ChromeLayer {
        ChromeLayer::new(&self.device, &self.chrome, &self.glyphs, self.limit())
    }

    /// Allocate a new set of atlas textures (two pages at initial side length).
    pub fn glyph_pages(&self) -> GlyphPages {
        GlyphPages::new(&self.device, ATLAS_INITIAL.min(self.limit()))
    }

    /// Shared 1x1 placeholder atlas pages used before a pane selects its metrics-keyed atlas.
    pub fn empty_glyph_pages(&self) -> &GlyphPages {
        &self.empty_glyphs
    }
}

impl GpuRenderer {
    /// Create resources for a pane on the shared device; glyphs are sampled from `pages`.
    pub fn new(shared: &GpuShared, pages: &GlyphPages) -> Self {
        let device = &shared.device;
        let uniforms = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("terminal uniforms"),
            size: size_of::<Uniforms>() as u64,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let bind_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("terminal"),
            layout: &shared.bind_layout,
            entries: &[wgpu::BindGroupEntry {
                binding: 0,
                resource: uniforms.as_entire_binding(),
            }],
        });
        let glyphs = GlyphPass::new(device, &shared.glyphs, &uniforms, pages);
        let instances = Self::instance_buffer(device, 1);
        let backdrop = Self::instance_buffer(device, 1);
        let kitty = KittyLayer::new(device, &shared.kitty);
        Self {
            shared: shared.clone(),
            uniforms,
            bind_group,
            glyphs,
            backdrop,
            instances,
            instance_count: 0,
            cell_count: 0,
            above: 0..0,
            above_active: false,
            scroll: 0.0,
            has_radius: false,
            last_uniforms: None,
            last_backdrop: None,
            kitty,
        }
    }

    /// Shared state (device, queue, pipelines).
    pub fn shared(&self) -> &GpuShared {
        &self.shared
    }

    fn instance_buffer(device: &wgpu::Device, count: usize) -> wgpu::Buffer {
        device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("terminal instances"),
            size: (count.max(1) * size_of::<Instance>()) as u64,
            usage: wgpu::BufferUsages::VERTEX | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        })
    }

    /// Write new glyphs into the atlas textures (growing textures first if pages grew), and update bind groups to match. `switched`: this pane just switched to another atlas.
    pub fn upload_glyphs(&mut self, pages: &mut GlyphPages, atlas: &mut Atlas, switched: bool) {
        pages.upload_atlas(&self.shared.device, &self.shared.queue, atlas);
        self.glyphs
            .bind_pages(&self.shared.device, &self.uniforms, pages, switched);
    }

    /// Upload only changed instance ranges; if the grid resized, recreate the buffer and upload everything.
    pub fn upload_instances(&mut self, scene: &Scene, update: &Update) {
        let instances = scene.instances();
        if update.resized {
            self.instances = Self::instance_buffer(&self.shared.device, instances.len());
            self.shared
                .queue
                .write_buffer(&self.instances, 0, bytemuck::cast_slice(instances));
        } else {
            for range in &update.ranges {
                let offset = (range.start * size_of::<Instance>()) as u64;
                self.shared.queue.write_buffer(
                    &self.instances,
                    offset,
                    bytemuck::cast_slice(instances.get(range.clone()).unwrap_or_default()),
                );
            }
        }
        self.instance_count = u32::try_from(instances.len()).unwrap_or(u32::MAX);
        self.cell_count = u32::try_from(scene.cell_count()).unwrap_or(u32::MAX);
        let above = scene.above_range();
        self.above = u32::try_from(above.start).unwrap_or(u32::MAX)
            ..u32::try_from(above.end).unwrap_or(u32::MAX);
        self.above_active = scene.above_active();
        if update.glyphs {
            self.glyphs.upload_cell_ranges(
                &self.shared.device,
                &self.shared.queue,
                scene.glyphs(),
                &update.glyph_ranges,
            );
        }
        if update.overlay_glyphs {
            self.glyphs.upload_instances(
                &self.shared.device,
                &self.shared.queue,
                Layer::Overlay,
                scene.overlay_glyphs(),
            );
        }
    }

    /// Store kitty image pixels (straight-alpha RGBA) for image `id` (SIGO-304).
    pub fn set_kitty_image(
        &mut self,
        id: u32,
        stamp: ImageStamp,
        width: u32,
        height: u32,
        rgba: &[u8],
    ) {
        self.kitty.set_image(
            &self.shared.device,
            &self.shared.queue,
            id,
            stamp,
            width,
            height,
            rgba,
        );
    }

    /// Kitty placements of SAB frame `frame` (packed words, SIGO-304).
    pub fn set_kitty_placements(&mut self, words: &[u32], frame: u32) {
        self.kitty.set_placements(words, frame);
    }

    /// Images of the latest kitty placements to set with [`Self::set_kitty_image`] before they can draw.
    pub fn missing_kitty_images(&self) -> Vec<u32> {
        self.kitty.missing()
    }

    /// Lines the view is scrolled back into history (kitty placements follow the text, SIGO-304).
    pub fn set_kitty_offset(&mut self, offset: i32) {
        self.kitty.set_offset(offset);
    }

    /// Rebuild kitty placement geometry if anything changed; `metrics_changed` forces it.
    pub fn upload_kitty(&mut self, metrics: &Metrics, metrics_changed: bool) {
        if metrics_changed {
            self.kitty.invalidate();
        }
        self.kitty
            .upload(&self.shared.device, &self.shared.queue, metrics);
    }

    /// Sub-row scroll (SIGO-192): shifts cells and glyphs down by `pixels` CSS pixels (scrollbar stays put), taking effect on the next draw.
    pub fn set_scroll(&mut self, pixels: f32) {
        self.scroll = pixels;
    }

    /// Prepare uniforms and the pane backdrop instance before drawing: skips `queue.write_buffer` when identical to the last write.
    /// Returns false if the clip width or height is 0.
    pub fn prepare_draw(
        &mut self,
        clip: [u32; 4],
        origin: [f32; 2],
        radius: [f32; 4],
        scale: [f32; 2],
        background: Rgb,
        metrics: &Metrics,
    ) -> bool {
        let [_, _, width, height] = clip;
        if width == 0 || height == 0 {
            return false;
        }
        let viewport = [f32_from_u32(width), f32_from_u32(height)];
        let uniforms = Uniforms::build(viewport, origin, self.scroll, radius, scale, metrics);
        self.has_radius = uniforms.radius.iter().any(|&r| r > 0.0);
        if self.last_uniforms != Some(uniforms) {
            self.shared
                .queue
                .write_buffer(&self.uniforms, 0, bytemuck::bytes_of(&uniforms));
            self.last_uniforms = Some(uniforms);
        }
        self.kitty.prepare(
            &self.shared.queue,
            viewport,
            [
                uniforms.origin[0],
                uniforms.origin[1] + uniforms.scroll[0] * uniforms.scale[1],
            ],
            uniforms.scale,
        );
        let backdrop = backdrop_instance(viewport, origin, uniforms.scale, background);
        if self.last_backdrop != Some(backdrop) {
            self.shared
                .queue
                .write_buffer(&self.backdrop, 0, bytemuck::bytes_of(&backdrop));
            self.last_backdrop = Some(backdrop);
        }
        true
    }

    /// Record this pane into the caller's active single-canvas RenderPass: backdrop -> cells -> above-viewport row -> kitty images below text
    /// -> glyphs -> cursor & overlay -> overlay glyphs -> kitty images above text -> corner mask.
    pub fn record_pane(&self, pass: &mut wgpu::RenderPass<'_>, clip: [u32; 4]) {
        let [x, y, width, height] = clip;
        if width == 0 || height == 0 {
            return;
        }
        pass.set_viewport(
            f32_from_u32(x),
            f32_from_u32(y),
            f32_from_u32(width),
            f32_from_u32(height),
            0.0,
            1.0,
        );
        pass.set_scissor_rect(x, y, width, height);
        pass.set_pipeline(&self.shared.pipeline);
        pass.set_bind_group(0, &self.bind_group, &[]);
        pass.set_vertex_buffer(0, self.backdrop.slice(..));
        pass.draw(0..4, 0..1);

        let cells = self.cell_count.min(self.instance_count);
        let above =
            self.above.start.min(self.instance_count)..self.above.end.min(self.instance_count);
        let overlay = cells..above.start.max(cells);
        if cells > 0 || (self.above_active && !above.is_empty()) {
            pass.set_vertex_buffer(0, self.instances.slice(..));
            if cells > 0 {
                pass.draw(0..4, 0..cells);
            }
            if self.above_active && !above.is_empty() {
                pass.draw(0..4, above);
            }
        }
        if !self.kitty.is_empty() {
            self.kitty.record(pass, false);
        }
        self.glyphs.draw(pass, Layer::Cells);
        if !overlay.is_empty() {
            pass.set_pipeline(&self.shared.pipeline);
            pass.set_bind_group(0, &self.bind_group, &[]);
            pass.set_vertex_buffer(0, self.instances.slice(..));
            pass.draw(0..4, overlay);
        }
        self.glyphs.draw(pass, Layer::Overlay);
        if !self.kitty.is_empty() {
            self.kitty.record(pass, true);
        }
        if self.has_radius {
            pass.set_pipeline(&self.shared.corner_mask);
            pass.set_bind_group(0, &self.bind_group, &[]);
            pass.draw(0..4, 0..4);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uniforms_and_backdrop_normalize_negative_zero_for_caching() {
        let metrics = Metrics::default();
        let a = Uniforms::build(
            [100.0, 200.0],
            [0.0, -0.0],
            -0.0,
            [-0.0, 0.0, 16.0, 16.0],
            [1.0, 1.0],
            &metrics,
        );
        let b = Uniforms::build(
            [100.0, 200.0],
            [0.0, 0.0],
            0.0,
            [0.0, 0.0, 16.0, 16.0],
            [1.0, 1.0],
            &metrics,
        );
        assert_eq!(a, b);
        assert_eq!(bytemuck::bytes_of(&a), bytemuck::bytes_of(&b));

        let bg_a = backdrop_instance([100.0, 200.0], [0.0, 0.0], [1.0, 1.0], Rgb(1, 2, 3));
        let bg_b = backdrop_instance([100.0, 200.0], [-0.0, -0.0], [1.0, 1.0], Rgb(1, 2, 3));
        assert_eq!(bg_a, bg_b);
        assert_eq!(bytemuck::bytes_of(&bg_a), bytemuck::bytes_of(&bg_b));
    }

    #[test]
    fn uniforms_sanitize_scale_and_backdrop_inverts_scale() {
        let metrics = Metrics::default();
        let sanitized = Uniforms::build(
            [100.0, 200.0],
            [8.0, 16.0],
            0.0,
            [0.0; 4],
            [0.0, f32::NAN],
            &metrics,
        );
        assert_eq!(sanitized.scale, [1.0, 1.0]);

        let scaled = Uniforms::build(
            [100.0, 200.0],
            [8.0, 16.0],
            0.0,
            [0.0; 4],
            [0.5, 2.0],
            &metrics,
        );
        assert_eq!(scaled.scale, [0.5, 2.0]);

        let bg = backdrop_instance([100.0, 200.0], [8.0, 16.0], [0.5, 2.0], Rgb(1, 2, 3));
        assert_eq!(bg.rect, [-16.0, -8.0, 200.0, 100.0]);
    }

    #[test]
    fn clamp_radii_sanitizes_and_scales_overlapping_corners_per_css_spec() {
        assert_eq!(
            clamp_radii([-4.0, f32::NAN, 16.0, f32::INFINITY], 100.0, 80.0),
            [0.0, 0.0, 16.0, 0.0]
        );
        // Bottom corners sum to 64 on a 32px-wide pane -> both halve to 16.
        assert_eq!(
            clamp_radii([0.0, 0.0, 32.0, 32.0], 32.0, 100.0),
            [0.0, 0.0, 16.0, 16.0]
        );
        // All four corners share the tightest scale factor (height 20 vs sum 40 -> 0.5x).
        assert_eq!(
            clamp_radii([10.0, 20.0, 20.0, 30.0], 100.0, 20.0),
            [5.0, 10.0, 10.0, 15.0]
        );
        // Zero or negative pane dimensions yield zero radii.
        assert_eq!(clamp_radii([16.0; 4], 0.0, 100.0), [0.0; 4]);
        assert_eq!(clamp_radii([16.0; 4], 100.0, -5.0), [0.0; 4]);
    }
}
