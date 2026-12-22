//! Glyph rendering pass (SIGO-184): two atlas texture pages (R8 coverage, RGBA8 premultiplied color), glyph instance buffers, and pipeline.
//! When an atlas page grows, a new texture is created and old contents are copied over (slots stay unchanged), then new glyphs are written as normal.

use std::ops::Range;

use crate::atlas::{Atlas, Upload};
use crate::glyphs::GlyphInstance;

const ATTRIBUTES: [wgpu::VertexAttribute; 4] = wgpu::vertex_attr_array![
    0 => Float32x4,
    1 => Uint32x2,
    2 => Uint32,
    3 => Uint32,
];

#[derive(Clone)]
struct Page {
    texture: wgpu::Texture,
    format: wgpu::TextureFormat,
    label: &'static str,
}

impl Page {
    fn new(device: &wgpu::Device, size: u32, format: wgpu::TextureFormat) -> Self {
        Self::labeled(device, size, format, "glyph atlas")
    }

    fn labeled(
        device: &wgpu::Device,
        size: u32,
        format: wgpu::TextureFormat,
        label: &'static str,
    ) -> Self {
        let texture = device.create_texture(&wgpu::TextureDescriptor {
            label: Some(label),
            size: wgpu::Extent3d {
                width: size,
                height: size,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format,
            usage: wgpu::TextureUsages::TEXTURE_BINDING
                | wgpu::TextureUsages::COPY_DST
                | wgpu::TextureUsages::COPY_SRC,
            view_formats: &[],
        });
        Self {
            texture,
            format,
            label,
        }
    }

    /// Grow to `size`: allocate new texture and copy old contents to top-left corner. Returns whether the texture changed (bind group must be rebuilt).
    fn grow(&mut self, device: &wgpu::Device, queue: &wgpu::Queue, size: u32) -> bool {
        let old = self.texture.width();
        if size <= old {
            return false;
        }
        let next = Self::labeled(device, size, self.format, self.label);
        let mut encoder = device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
            label: Some("grow glyph atlas"),
        });
        encoder.copy_texture_to_texture(
            self.texture.as_image_copy(),
            next.texture.as_image_copy(),
            wgpu::Extent3d {
                width: old,
                height: old,
                depth_or_array_layers: 1,
            },
        );
        queue.submit([encoder.finish()]);
        *self = next;
        true
    }

    fn write(&self, queue: &wgpu::Queue, upload: &Upload, bytes_per_pixel: u32) {
        let slot = upload.slot;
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
            &upload.data,
            wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(u32::from(slot.width) * bytes_per_pixel),
                rows_per_image: Some(u32::from(slot.height)),
            },
            wgpu::Extent3d {
                width: u32::from(slot.width),
                height: u32::from(slot.height),
                depth_or_array_layers: 1,
            },
        );
    }
}

/// GPU buffer for a batch of glyph instances.
struct Batch {
    buffer: wgpu::Buffer,
    count: u32,
}

impl Batch {
    fn new(device: &wgpu::Device) -> Self {
        Self {
            buffer: GlyphPass::buffer(device, 1),
            count: 0,
        }
    }

    /// Upload the whole batch (reallocate a larger buffer with 1.5x headroom if capacity is insufficient).
    fn upload(&mut self, device: &wgpu::Device, queue: &wgpu::Queue, glyphs: &[GlyphInstance]) {
        let needed = size_of_val(glyphs) as u64;
        if needed > self.buffer.size() {
            self.buffer = GlyphPass::buffer(device, glyphs.len() + glyphs.len() / 2);
        }
        if !glyphs.is_empty() {
            queue.write_buffer(&self.buffer, 0, bytemuck::cast_slice(glyphs));
        }
        self.count = u32::try_from(glyphs.len()).unwrap_or(u32::MAX);
    }

    /// Incrementally upload changed glyph ranges; if reallocation is needed, create a new buffer and upload the whole batch.
    fn upload_ranges(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        glyphs: &[GlyphInstance],
        ranges: &[Range<usize>],
    ) {
        let needed = size_of_val(glyphs) as u64;
        if needed > self.buffer.size() {
            self.buffer = GlyphPass::buffer(device, glyphs.len() + glyphs.len() / 2);
            if !glyphs.is_empty() {
                queue.write_buffer(&self.buffer, 0, bytemuck::cast_slice(glyphs));
            }
        } else {
            for range in ranges {
                if range.is_empty() || range.end > glyphs.len() {
                    continue;
                }
                let offset = (range.start * size_of::<GlyphInstance>()) as u64;
                queue.write_buffer(
                    &self.buffer,
                    offset,
                    bytemuck::cast_slice(glyphs.get(range.clone()).unwrap_or_default()),
                );
            }
        }
        self.count = u32::try_from(glyphs.len()).unwrap_or(u32::MAX);
    }
}

/// Which batch of glyphs to draw.
#[derive(Clone, Copy)]
pub(crate) enum Layer {
    /// Screen cell glyphs (after cells, before cursor).
    Cells,
    /// Glyphs above the interaction overlay (preedit string).
    Overlay,
}

/// Recorded handles of a glyph batch: draws instance ranges of it.
pub(crate) struct GlyphDraw {
    pipeline: wgpu::RenderPipeline,
    bind_group: wgpu::BindGroup,
    buffer: wgpu::Buffer,
}

impl GlyphDraw {
    pub(crate) fn record(&self, pass: &mut wgpu::RenderPass<'_>, instances: Range<u32>) {
        if instances.is_empty() {
            return;
        }
        pass.set_pipeline(&self.pipeline);
        pass.set_bind_group(0, &self.bind_group, &[]);
        pass.set_vertex_buffer(0, self.buffer.slice(..));
        pass.draw(0..4, instances);
    }
}

/// Glyph pipeline and bind group layout: created once per device and shared across all panes (SIGO-187).
#[derive(Clone)]
pub struct GlyphPipeline {
    pipeline: wgpu::RenderPipeline,
    layout: wgpu::BindGroupLayout,
}

/// Two GPU texture pages of the glyph atlas (R8 coverage, RGBA8 premultiplied color). Shared by panes with the same glyph metrics on single-canvas (SIGO-286);
/// separate-canvas panes each have their own. `generation` increments when a texture is replaced (grown), so panes using it know to rebuild their bind groups.
#[derive(Clone)]
pub struct GlyphPages {
    coverage: Page,
    color: Page,
    generation: u64,
}

impl GlyphPages {
    pub fn new(device: &wgpu::Device, initial: u32) -> Self {
        Self {
            coverage: Page::new(device, initial, wgpu::TextureFormat::R8Unorm),
            color: Page::new(device, initial, wgpu::TextureFormat::Rgba8Unorm),
            generation: 0,
        }
    }

    /// Pages at `initial` side length with their own texture label (pane chrome text, SIGO-529).
    pub fn labeled(device: &wgpu::Device, initial: u32, label: &'static str) -> Self {
        Self {
            coverage: Page::labeled(device, initial, wgpu::TextureFormat::R8Unorm, label),
            color: Page::labeled(device, initial, wgpu::TextureFormat::Rgba8Unorm, label),
            generation: 0,
        }
    }

    /// Tiny 1x1 placeholder bound to newly opened panes before `setMetrics` assigns their shared atlas.
    pub fn placeholder(device: &wgpu::Device) -> Self {
        Self {
            coverage: Page::labeled(device, 1, wgpu::TextureFormat::R8Unorm, "glyph placeholder"),
            color: Page::labeled(
                device,
                1,
                wgpu::TextureFormat::Rgba8Unorm,
                "glyph placeholder",
            ),
            generation: 0,
        }
    }

    /// Sync atlas page sizes with the CPU side (copy-growing if needed), then write new glyphs.
    pub fn upload_atlas(&mut self, device: &wgpu::Device, queue: &wgpu::Queue, atlas: &mut Atlas) {
        let grew_coverage = self
            .coverage
            .grow(device, queue, u32::from(atlas.page_size(false)));
        let grew_color = self
            .color
            .grow(device, queue, u32::from(atlas.page_size(true)));
        if grew_coverage || grew_color {
            self.generation += 1;
        }
        for upload in atlas.take_uploads() {
            if upload.color {
                self.color.write(queue, &upload, 4);
            } else {
                self.coverage.write(queue, &upload, 1);
            }
        }
    }
}

/// Per-pane glyph resources: bind group (pane's own uniform + two atlas pages) and two instance buffers.
pub(crate) struct GlyphPass {
    pipeline: GlyphPipeline,
    bind_group: wgpu::BindGroup,
    /// Atlas page generation this bind group was built against.
    bound: u64,
    cells: Batch,
    overlay: Batch,
}

impl GlyphPipeline {
    pub fn new(device: &wgpu::Device, format: wgpu::TextureFormat) -> Self {
        let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("glyphs"),
            source: wgpu::ShaderSource::Wgsl(include_str!("glyph.wgsl").into()),
        });
        let texture_entry = |binding| wgpu::BindGroupLayoutEntry {
            binding,
            visibility: wgpu::ShaderStages::FRAGMENT,
            ty: wgpu::BindingType::Texture {
                sample_type: wgpu::TextureSampleType::Float { filterable: false },
                view_dimension: wgpu::TextureViewDimension::D2,
                multisampled: false,
            },
            count: None,
        };
        let layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("glyphs"),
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
                texture_entry(1),
                texture_entry(2),
            ],
        });
        let pipeline_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("glyphs"),
            bind_group_layouts: &[Some(&layout)],
            immediate_size: 0,
        });
        // Premultiplied alpha: out = src + dst * (1 - src_alpha). Coverage glyphs output (text_color * a, a) in the shader, matching Canvas 2D's
        // gamma-space compositing (non-sRGB surface format).
        let blend = wgpu::BlendComponent {
            src_factor: wgpu::BlendFactor::One,
            dst_factor: wgpu::BlendFactor::OneMinusSrcAlpha,
            operation: wgpu::BlendOperation::Add,
        };
        let pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("glyphs"),
            layout: Some(&pipeline_layout),
            vertex: wgpu::VertexState {
                module: &shader,
                entry_point: Some("vs_main"),
                compilation_options: wgpu::PipelineCompilationOptions::default(),
                buffers: &[Some(wgpu::VertexBufferLayout {
                    array_stride: size_of::<GlyphInstance>() as u64,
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

impl GlyphPass {
    pub(crate) fn new(
        device: &wgpu::Device,
        pipeline: &GlyphPipeline,
        uniforms: &wgpu::Buffer,
        pages: &GlyphPages,
    ) -> Self {
        Self {
            pipeline: pipeline.clone(),
            bind_group: Self::bind(device, &pipeline.layout, uniforms, pages),
            bound: pages.generation,
            cells: Batch::new(device),
            overlay: Batch::new(device),
        }
    }

    fn bind(
        device: &wgpu::Device,
        layout: &wgpu::BindGroupLayout,
        uniforms: &wgpu::Buffer,
        pages: &GlyphPages,
    ) -> wgpu::BindGroup {
        let coverage_view = pages
            .coverage
            .texture
            .create_view(&wgpu::TextureViewDescriptor::default());
        let color_view = pages
            .color
            .texture
            .create_view(&wgpu::TextureViewDescriptor::default());
        device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("glyphs"),
            layout,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: uniforms.as_entire_binding(),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: wgpu::BindingResource::TextureView(&coverage_view),
                },
                wgpu::BindGroupEntry {
                    binding: 2,
                    resource: wgpu::BindingResource::TextureView(&color_view),
                },
            ],
        })
    }

    fn buffer(device: &wgpu::Device, count: usize) -> wgpu::Buffer {
        device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("glyph instances"),
            size: (count.max(1) * size_of::<GlyphInstance>()) as u64,
            usage: wgpu::BufferUsages::VERTEX | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        })
    }

    /// Atlas pages replaced a texture (or this pane switched to another atlas): rebuild bind group.
    pub(crate) fn bind_pages(
        &mut self,
        device: &wgpu::Device,
        uniforms: &wgpu::Buffer,
        pages: &GlyphPages,
        force: bool,
    ) {
        if !force && self.bound == pages.generation {
            return;
        }
        self.bind_group = Self::bind(device, &self.pipeline.layout, uniforms, pages);
        self.bound = pages.generation;
    }

    /// Upload the full batch of glyph instances for a layer.
    pub(crate) fn upload_instances(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        layer: Layer,
        glyphs: &[GlyphInstance],
    ) {
        match layer {
            Layer::Cells => self.cells.upload(device, queue, glyphs),
            Layer::Overlay => self.overlay.upload(device, queue, glyphs),
        }
    }

    /// Incrementally upload screen-cell glyph instances by range (re-uploads everything on reallocation).
    pub(crate) fn upload_cell_ranges(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        glyphs: &[GlyphInstance],
        ranges: &[Range<usize>],
    ) {
        self.cells.upload_ranges(device, queue, glyphs, ranges);
    }

    /// Cloned handles to draw ranges of a layer later without borrowing this pass (pane chrome text, SIGO-529).
    pub(crate) fn handles(&self, layer: Layer) -> GlyphDraw {
        let batch = match layer {
            Layer::Cells => &self.cells,
            Layer::Overlay => &self.overlay,
        };
        GlyphDraw {
            pipeline: self.pipeline.pipeline.clone(),
            bind_group: self.bind_group.clone(),
            buffer: batch.buffer.clone(),
        }
    }

    pub(crate) fn draw(&self, pass: &mut wgpu::RenderPass<'_>, layer: Layer) {
        let batch = match layer {
            Layer::Cells => &self.cells,
            Layer::Overlay => &self.overlay,
        };
        if batch.count == 0 {
            return;
        }
        pass.set_pipeline(&self.pipeline.pipeline);
        pass.set_bind_group(0, &self.bind_group, &[]);
        pass.set_vertex_buffer(0, batch.buffer.slice(..));
        pass.draw(0..4, 0..batch.count);
    }
}
