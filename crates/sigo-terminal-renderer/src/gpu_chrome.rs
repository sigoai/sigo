//! GPU side of native pane chrome (SIGO-529, ADR-0049 decision 2): one pipeline per device and one [`ChromeLayer`] per surface holding the
//! chrome sprite page texture (icons), the UI text glyph atlas pages, the frame's instance buffers, and the icon definitions. The surface
//! collects [`ChromeOp`]s between `begin` and `finish`; [`ChromeLayer::prepare`] resolves shapes and icons into chrome instances and text
//! runs into glyph instances ([`crate::chrome_text`]), and the draw is recorded after the panes in the same render pass, in op order, so
//! title bars, divider accent lines, drag dims, and terminal content always present on the same frame.

use std::ops::Range;

use rustc_hash::FxHashMap as HashMap;

use crate::atlas::Atlas;
use crate::chrome::{ChromeInstance, ChromeOp, SpriteAtlas, VectorIcon, build_instances};
use crate::chrome_text::{TextRun, UiPlatform, UiText};
use crate::glyphs::GlyphInstance;
use crate::gpu::surface_glyph_uniforms;
use crate::gpu_glyphs::{GlyphDraw, GlyphPages, GlyphPass, GlyphPipeline, Layer};
use crate::numeric::{draw_index, f32_from_u32};

#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, bytemuck::Pod, bytemuck::Zeroable)]
struct ChromeUniforms {
    viewport: [f32; 2],
    pad: [f32; 2],
}

/// Initial side length of the chrome sprite page; it doubles on demand up to the device limit (at most [`PAGE_LIMIT`]).
const PAGE_INITIAL: u16 = 512;
const PAGE_LIMIT: u32 = 4096;
/// Initial side length of the UI text glyph atlas pages (title bar text needs few glyphs).
const TEXT_ATLAS_INITIAL: u16 = 256;

const ATTRIBUTES: [wgpu::VertexAttribute; 7] = wgpu::vertex_attr_array![
    0 => Float32x4,
    1 => Float32x4,
    2 => Float32x4,
    3 => Float32x4,
    4 => Float32x4,
    5 => Float32x4,
    6 => Float32x4,
];

/// Shared chrome pipeline (one per device).
#[derive(Clone)]
pub struct ChromePipeline {
    pipeline: wgpu::RenderPipeline,
    layout: wgpu::BindGroupLayout,
}

impl ChromePipeline {
    pub fn new(device: &wgpu::Device, format: wgpu::TextureFormat) -> Self {
        let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("pane chrome"),
            source: wgpu::ShaderSource::Wgsl(include_str!("chrome.wgsl").into()),
        });
        let layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("pane chrome"),
            entries: &[
                wgpu::BindGroupLayoutEntry {
                    binding: 0,
                    visibility: wgpu::ShaderStages::VERTEX_FRAGMENT,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Uniform,
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 1,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Float { filterable: false },
                        view_dimension: wgpu::TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
            ],
        });
        let pipeline_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("pane chrome"),
            bind_group_layouts: &[Some(&layout)],
            immediate_size: 0,
        });
        // Premultiplied alpha over the panes or the transparent canvas: out = src + dst * (1 - src_alpha).
        let blend = wgpu::BlendComponent {
            src_factor: wgpu::BlendFactor::One,
            dst_factor: wgpu::BlendFactor::OneMinusSrcAlpha,
            operation: wgpu::BlendOperation::Add,
        };
        let pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("pane chrome"),
            layout: Some(&pipeline_layout),
            vertex: wgpu::VertexState {
                module: &shader,
                entry_point: Some("vs_main"),
                compilation_options: wgpu::PipelineCompilationOptions::default(),
                buffers: &[Some(wgpu::VertexBufferLayout {
                    array_stride: size_of::<ChromeInstance>() as u64,
                    step_mode: wgpu::VertexStepMode::Instance,
                    attributes: &ATTRIBUTES,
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
                    blend: Some(wgpu::BlendState {
                        color: blend,
                        alpha: blend,
                    }),
                    write_mask: wgpu::ColorWrites::ALL,
                })],
            }),
            multiview_mask: None,
            cache: None,
        });
        Self { pipeline, layout }
    }
}

/// One run of consecutive draws of the same kind, in op order.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Segment {
    /// Chrome instances (shapes, icons).
    Chrome(Range<u32>),
    /// Glyph instances (UI text).
    Text(Range<u32>),
}

/// Order the frame's chrome and glyph instances by the ops they came from: `chrome` pairs each instance with its op index, and
/// `text[op]` is the glyph range of text op `op` (empty for other ops).
pub fn segments(
    ops: usize,
    chrome: &[(usize, ChromeInstance)],
    text: &[Range<u32>],
) -> Vec<Segment> {
    let mut out: Vec<Segment> = Vec::new();
    let mut next = 0usize;
    for op in 0..ops {
        let glyphs = text.get(op).cloned().unwrap_or(0..0);
        if !glyphs.is_empty() {
            match out.last_mut() {
                Some(Segment::Text(range)) if range.end == glyphs.start => range.end = glyphs.end,
                _ => out.push(Segment::Text(glyphs)),
            }
        }
        let start = next;
        while chrome.get(next).is_some_and(|(owner, _)| *owner == op) {
            next += 1;
        }
        if next > start {
            let range = draw_index(start)..draw_index(next);
            match out.last_mut() {
                Some(Segment::Chrome(last)) if last.end == range.start => last.end = range.end,
                _ => out.push(Segment::Chrome(range)),
            }
        }
    }
    out
}

/// A recorded chrome draw for one frame: cloned handles so the frame can record it without borrowing the layer.
pub struct ChromeDraw {
    pipeline: wgpu::RenderPipeline,
    bind_group: wgpu::BindGroup,
    instances: wgpu::Buffer,
    text: GlyphDraw,
    segments: Vec<Segment>,
}

impl ChromeDraw {
    /// Record into the single-canvas pass over the whole surface (`surface` is its size in device pixels).
    pub fn record(&self, pass: &mut wgpu::RenderPass<'_>, surface: (u32, u32)) {
        let (width, height) = surface;
        if width == 0 || height == 0 || self.segments.is_empty() {
            return;
        }
        pass.set_viewport(
            0.0,
            0.0,
            f32_from_u32(width),
            f32_from_u32(height),
            0.0,
            1.0,
        );
        pass.set_scissor_rect(0, 0, width, height);
        for segment in &self.segments {
            match segment {
                Segment::Chrome(range) => {
                    pass.set_pipeline(&self.pipeline);
                    pass.set_bind_group(0, &self.bind_group, &[]);
                    pass.set_vertex_buffer(0, self.instances.slice(..));
                    pass.draw(0..4, range.clone());
                }
                Segment::Text(range) => self.text.record(pass, range.clone()),
            }
        }
    }
}

/// UI text of one surface: the glyph atlas (CPU slots and GPU pages), the glyph pass with surface-wide uniforms, and the frame's glyphs.
struct TextLayer {
    atlas: Atlas,
    pages: GlyphPages,
    uniforms: wgpu::Buffer,
    pass: GlyphPass,
    viewport: Option<(u32, u32)>,
    glyphs: Vec<GlyphInstance>,
}

impl TextLayer {
    fn new(device: &wgpu::Device, pipeline: &GlyphPipeline, limit: u32) -> Self {
        let limit = u16::try_from(limit).unwrap_or(u16::MAX);
        let initial = TEXT_ATLAS_INITIAL.min(limit);
        let pages = GlyphPages::labeled(device, u32::from(initial), "pane chrome text atlas");
        let uniforms = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("pane chrome text uniforms"),
            size: surface_glyph_uniforms((1, 1)).len() as u64,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let pass = GlyphPass::new(device, pipeline, &uniforms, &pages);
        Self {
            atlas: Atlas::new(initial, limit),
            pages,
            uniforms,
            pass,
            viewport: None,
            glyphs: Vec::new(),
        }
    }

    /// Lay out every text op of the frame; returns each op's glyph range (empty for other ops). A full atlas is reset and the frame
    /// laid out again; what still does not fit is dropped.
    fn layout(
        &mut self,
        ops: &[ChromeOp],
        text: &mut UiText,
        platform: &mut dyn UiPlatform,
    ) -> Vec<Range<u32>> {
        for attempt in 0..2 {
            self.glyphs.clear();
            let mut ranges = Vec::with_capacity(ops.len());
            let mut full = false;
            for op in ops {
                let start = draw_index(self.glyphs.len());
                if let ChromeOp::Text {
                    text: run,
                    size,
                    bold,
                    color,
                    x,
                    baseline,
                    clip,
                } = op
                    && !full
                    && !run.is_empty()
                    && clip[1] > clip[0]
                {
                    let run = TextRun {
                        text: run,
                        size: *size,
                        bold: *bold,
                        color: *color,
                        x: *x,
                        baseline: *baseline,
                        clip: *clip,
                    };
                    if text
                        .layout(platform, &mut self.atlas, &run, &mut self.glyphs)
                        .is_err()
                    {
                        full = true;
                    }
                }
                ranges.push(start..draw_index(self.glyphs.len()));
            }
            if !full || attempt == 1 {
                return ranges;
            }
            self.atlas.reset();
        }
        Vec::new()
    }

    fn upload(&mut self, device: &wgpu::Device, queue: &wgpu::Queue, viewport: (u32, u32)) {
        self.pages.upload_atlas(device, queue, &mut self.atlas);
        self.pass
            .bind_pages(device, &self.uniforms, &self.pages, false);
        if self.viewport != Some(viewport) {
            queue.write_buffer(&self.uniforms, 0, &surface_glyph_uniforms(viewport));
            self.viewport = Some(viewport);
        }
        self.pass
            .upload_instances(device, queue, Layer::Cells, &self.glyphs);
    }
}

/// Per-surface chrome state: icon definitions, the sprite page (CPU packing + GPU texture), and the frame's ops and instances.
pub struct ChromeLayer {
    pipeline: ChromePipeline,
    icons: HashMap<u32, VectorIcon>,
    atlas: SpriteAtlas,
    text: TextLayer,
    ops: Vec<ChromeOp>,
    texture: wgpu::Texture,
    uniforms: wgpu::Buffer,
    bind_group: wgpu::BindGroup,
    instances: wgpu::Buffer,
    last_uniforms: Option<ChromeUniforms>,
}

impl ChromeLayer {
    pub fn new(
        device: &wgpu::Device,
        pipeline: &ChromePipeline,
        glyphs: &GlyphPipeline,
        atlas_limit: u32,
    ) -> Self {
        let limit = u16::try_from(PAGE_LIMIT.min(device.limits().max_texture_dimension_2d))
            .unwrap_or(u16::MAX);
        let atlas = SpriteAtlas::new(PAGE_INITIAL.min(limit), limit);
        let texture = Self::texture(device, u32::from(atlas.size()));
        let uniforms = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("pane chrome uniforms"),
            size: size_of::<ChromeUniforms>() as u64,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let bind_group = Self::bind(device, &pipeline.layout, &uniforms, &texture);
        Self {
            pipeline: pipeline.clone(),
            icons: HashMap::default(),
            atlas,
            text: TextLayer::new(device, glyphs, atlas_limit),
            ops: Vec::new(),
            texture,
            uniforms,
            bind_group,
            instances: Self::instance_buffer(device, 64),
            last_uniforms: None,
        }
    }

    fn texture(device: &wgpu::Device, size: u32) -> wgpu::Texture {
        device.create_texture(&wgpu::TextureDescriptor {
            label: Some("pane chrome sprites"),
            size: wgpu::Extent3d {
                width: size,
                height: size,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: wgpu::TextureFormat::Rgba8Unorm,
            usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
            view_formats: &[],
        })
    }

    fn instance_buffer(device: &wgpu::Device, capacity: u64) -> wgpu::Buffer {
        device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("pane chrome instances"),
            size: capacity * size_of::<ChromeInstance>() as u64,
            usage: wgpu::BufferUsages::VERTEX | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        })
    }

    fn bind(
        device: &wgpu::Device,
        layout: &wgpu::BindGroupLayout,
        uniforms: &wgpu::Buffer,
        texture: &wgpu::Texture,
    ) -> wgpu::BindGroup {
        let view = texture.create_view(&wgpu::TextureViewDescriptor::default());
        device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("pane chrome"),
            layout,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: uniforms.as_entire_binding(),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: wgpu::BindingResource::TextureView(&view),
                },
            ],
        })
    }

    /// Define (or replace) vector icon `id`; replacing drops cached sprites so the new shape shows.
    pub fn define_icon(&mut self, id: u32, icon: VectorIcon) {
        if self.icons.insert(id, icon).is_some() {
            self.atlas.clear();
        }
    }

    /// Drop every cached sprite and text glyph (tokens, fonts, or DPR changed).
    pub fn clear_sprites(&mut self) {
        self.atlas.clear();
        self.text.atlas.reset();
    }

    /// Queue one chrome op for the current frame.
    pub fn push(&mut self, op: ChromeOp) {
        self.ops.push(op);
    }

    /// Discard queued ops (a frame was abandoned).
    pub fn discard(&mut self) {
        self.ops.clear();
    }

    /// Resolve this frame's ops, upload new sprites and instances, and return the draw (or `None` when nothing is queued).
    pub fn prepare(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        viewport: (u32, u32),
        text: &mut UiText,
        platform: &mut dyn UiPlatform,
    ) -> Option<ChromeDraw> {
        if self.ops.is_empty() {
            return None;
        }
        let ops = std::mem::take(&mut self.ops);
        let owned = build_instances(&ops, &mut self.atlas, &self.icons);
        let text_ranges = self.text.layout(&ops, text, platform);
        let segments = segments(ops.len(), &owned, &text_ranges);
        let instances: Vec<ChromeInstance> =
            owned.into_iter().map(|(_, instance)| instance).collect();
        let size = u32::from(self.atlas.size());
        if self.texture.width() != size {
            self.texture = Self::texture(device, size);
            self.bind_group =
                Self::bind(device, &self.pipeline.layout, &self.uniforms, &self.texture);
        }
        for (slot, data) in self.atlas.take_uploads() {
            queue.write_texture(
                wgpu::TexelCopyTextureInfo {
                    texture: &self.texture,
                    mip_level: 0,
                    origin: wgpu::Origin3d {
                        x: u32::from(slot.x),
                        y: u32::from(slot.y),
                        z: 0,
                    },
                    aspect: wgpu::TextureAspect::All,
                },
                &data,
                wgpu::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(u32::from(slot.width) * 4),
                    rows_per_image: Some(u32::from(slot.height)),
                },
                wgpu::Extent3d {
                    width: u32::from(slot.width),
                    height: u32::from(slot.height),
                    depth_or_array_layers: 1,
                },
            );
        }
        if segments.is_empty() {
            return None;
        }
        self.text.upload(device, queue, viewport);
        let uniforms = ChromeUniforms {
            viewport: [
                f32_from_u32(viewport.0.max(1)),
                f32_from_u32(viewport.1.max(1)),
            ],
            pad: [0.0; 2],
        };
        if self.last_uniforms != Some(uniforms) {
            queue.write_buffer(&self.uniforms, 0, bytemuck::bytes_of(&uniforms));
            self.last_uniforms = Some(uniforms);
        }
        let needed = instances.len() as u64 * size_of::<ChromeInstance>() as u64;
        if self.instances.size() < needed {
            self.instances =
                Self::instance_buffer(device, (instances.len() as u64).next_power_of_two());
        }
        if !instances.is_empty() {
            queue.write_buffer(&self.instances, 0, bytemuck::cast_slice(&instances));
        }
        Some(ChromeDraw {
            pipeline: self.pipeline.pipeline.clone(),
            bind_group: self.bind_group.clone(),
            instances: self.instances.clone(),
            text: self.text.pass.handles(Layer::Cells),
            segments,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chrome(op: usize) -> (usize, ChromeInstance) {
        (op, bytemuck::Zeroable::zeroed())
    }

    #[test]
    fn text_and_shapes_draw_in_op_order_with_runs_merged() {
        // Ops: title bar rect, icon, title text, subtitle text, divider rect, drag dim rect (the dim must cover the text).
        let instances = [chrome(0), chrome(1), chrome(4), chrome(5)];
        let text = [0..0, 0..0, 0..5, 5..9, 9..9, 9..9];
        assert_eq!(
            segments(6, &instances, &text),
            vec![
                Segment::Chrome(0..2),
                Segment::Text(0..9),
                Segment::Chrome(2..4)
            ]
        );
    }

    #[test]
    fn ops_that_draw_nothing_leave_no_segment() {
        let instances = [chrome(2)];
        let text = [0..0, 0..0, 0..0, 0..3];
        assert_eq!(
            segments(4, &instances, &text),
            vec![Segment::Chrome(0..1), Segment::Text(0..3)]
        );
        assert_eq!(segments(2, &[], &[]), Vec::<Segment>::new());
    }
}
