//! Kitty graphics on the single canvas (SIGO-304, ADR-0028): the parser worker packs each frame's placements into the screen SAB
//! and sends image pixels once per image generation; each pane keeps one texture per image id and draws its placements in the
//! pane pass, `z < 0` between cell backgrounds and glyphs, `z >= 0` above the text.
//!
//! Placement rows are relative to the first screen row (negative once scrolled into history). While the view reads history,
//! screen row `r` shows at viewport row `r + offset` (the overlay's lines scrolled back), shifted by the sub-row scroll like cells.

use rustc_hash::FxHashMap;

use crate::numeric::{draw_index, f32_from_i64, f32_from_u32};
use crate::scene::Metrics;

/// u32 words per packed placement (must match `@sigo/terminal-vt` layout.ts `PLACEMENT_WORDS`).
pub const PLACEMENT_WORDS: usize = 16;

/// One packed placement (field order matches layout.ts `PLACEMENT`). Pixel fields are device pixels.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct KittyPlacement {
    pub image: u32,
    pub generation: u32,
    pub col: i32,
    pub row: i32,
    pub x_offset: u32,
    pub y_offset: u32,
    pub width: u32,
    pub height: u32,
    pub source_x: u32,
    pub source_y: u32,
    pub source_width: u32,
    pub source_height: u32,
    pub z: i32,
    /// Shown by Unicode placeholder cells: the pixel fields stretch with the painted cell.
    pub cell_scaled: bool,
    pub image_width: u32,
    pub image_height: u32,
}

/// Decode packed placements; a trailing partial record is ignored.
pub fn parse_placements(words: &[u32]) -> Vec<KittyPlacement> {
    words
        .as_chunks::<PLACEMENT_WORDS>()
        .0
        .iter()
        .map(|w| KittyPlacement {
            image: w[0],
            generation: w[1],
            col: w[2].cast_signed(),
            row: w[3].cast_signed(),
            x_offset: w[4],
            y_offset: w[5],
            width: w[6],
            height: w[7],
            source_x: w[8],
            source_y: w[9],
            source_width: w[10],
            source_height: w[11],
            z: w[12].cast_signed(),
            cell_scaled: w[13] != 0,
            image_width: w[14],
            image_height: w[15],
        })
        .collect()
}

/// One drawn placement: destination rect relative to the grid origin (device pixels) and normalized source rect.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, bytemuck::Pod, bytemuck::Zeroable)]
pub struct KittyInstance {
    pub rect: [f32; 4],
    pub uv: [f32; 4],
}

/// Geometry of a placement: top-left on the renderer's own cell edges plus the cell offset, size as the VT computed it.
/// The VT sizes placements for whole-pixel cells; `cell_scaled` ones follow the painted cell, so they stay inside their
/// placeholder cells at a fractional display scale.
/// `None` when the placement or its source is empty.
pub fn instance(
    placement: &KittyPlacement,
    metrics: &Metrics,
    offset: i32,
) -> Option<KittyInstance> {
    let p = placement;
    if p.width == 0
        || p.height == 0
        || p.source_width == 0
        || p.source_height == 0
        || p.image_width == 0
        || p.image_height == 0
    {
        return None;
    }
    let edge = |index: i64, size: f32| (f32_from_i64(index) * size * metrics.dpr).round();
    let stretch = |size: f32| {
        let painted = size * metrics.dpr;
        let whole = painted.round();
        if p.cell_scaled && whole > 0.0 {
            painted / whole
        } else {
            1.0
        }
    };
    let (sx, sy) = (stretch(metrics.cell_width), stretch(metrics.cell_height));
    let x = edge(i64::from(p.col), metrics.cell_width) + f32_from_u32(p.x_offset) * sx;
    let y = edge(i64::from(p.row) + i64::from(offset), metrics.cell_height)
        + f32_from_u32(p.y_offset) * sy;
    let (iw, ih) = (f32_from_u32(p.image_width), f32_from_u32(p.image_height));
    Some(KittyInstance {
        rect: [
            x,
            y,
            f32_from_u32(p.width) * sx,
            f32_from_u32(p.height) * sy,
        ],
        uv: [
            f32_from_u32(p.source_x) / iw,
            f32_from_u32(p.source_y) / ih,
            (f32_from_u32(p.source_x) + f32_from_u32(p.source_width)) / iw,
            (f32_from_u32(p.source_y) + f32_from_u32(p.source_height)) / ih,
        ],
    })
}

/// Placements split by layer, each run grouped by image so one bind group draws a contiguous instance range.
#[derive(Debug, Default, PartialEq)]
pub struct KittyBatches {
    pub instances: Vec<KittyInstance>,
    /// `(image, instance range)` drawn below the text, in z order.
    pub below: Vec<(u32, std::ops::Range<u32>)>,
    /// `(image, instance range)` drawn above the text, in z order.
    pub above: Vec<(u32, std::ops::Range<u32>)>,
}

/// Build draw batches for the placements whose image pixels are present (`ready(image, generation)`), ordered by z then
/// screen position so overlapping placements stack like the kitty protocol says (higher z on top).
pub fn batches(
    placements: &[KittyPlacement],
    metrics: &Metrics,
    offset: i32,
    ready: impl Fn(u32, u32) -> bool,
) -> KittyBatches {
    let mut drawn: Vec<(&KittyPlacement, KittyInstance)> = placements
        .iter()
        .filter(|p| ready(p.image, p.generation))
        .filter_map(|p| instance(p, metrics, offset).map(|i| (p, i)))
        .collect();
    drawn.sort_by_key(|(p, _)| (p.z, p.row, p.col, p.image));
    let mut out = KittyBatches::default();
    for (p, inst) in drawn {
        let index = draw_index(out.instances.len());
        out.instances.push(inst);
        let runs = if p.z < 0 {
            &mut out.below
        } else {
            &mut out.above
        };
        match runs.last_mut() {
            Some((image, range)) if *image == p.image && range.end == index => range.end += 1,
            _ => runs.push((p.image, index..index + 1)),
        }
    }
    out
}

/// Received pixels of one image: generation and the SAB frame that first referenced it (for pruning).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ImageStamp {
    pub generation: u32,
    pub frame: u32,
}

/// Which cached images to drop after reading placements of `frame`: those not referenced whose pixels were sent for a frame
/// no newer than `frame` (pixels for a newer frame belong to a snapshot not read yet).
pub fn stale_images<S>(
    cached: &std::collections::HashMap<u32, ImageStamp, S>,
    placements: &[KittyPlacement],
    frame: u32,
) -> Vec<u32> {
    cached
        .iter()
        .filter(|(id, stamp)| stamp.frame <= frame && !placements.iter().any(|p| p.image == **id))
        .map(|(id, _)| *id)
        .collect()
}

/// Placed images without cached pixels of the placed generation, each once.
pub fn missing_images<S: std::hash::BuildHasher>(
    cached: &std::collections::HashMap<u32, ImageStamp, S>,
    placements: &[KittyPlacement],
) -> Vec<u32> {
    let mut missing = Vec::new();
    for p in placements {
        let held = cached
            .get(&p.image)
            .is_some_and(|stamp| stamp.generation == p.generation);
        if !held && !missing.contains(&p.image) {
            missing.push(p.image);
        }
    }
    missing
}

#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, bytemuck::Pod, bytemuck::Zeroable)]
struct KittyUniforms {
    /// Pane clip size (device pixels); the pass viewport is the clip rect.
    viewport: [f32; 2],
    /// Grid origin within the clip, including the sub-row scroll (device pixels).
    origin: [f32; 2],
    /// Visual content scale `[sx, sy]` (defaults to `[1.0, 1.0]`).
    scale: [f32; 2],
    pad: [f32; 2],
}

const KITTY_ATTRIBUTES: [wgpu::VertexAttribute; 2] = wgpu::vertex_attr_array![
    0 => Float32x4,
    1 => Float32x4,
];

/// Shared pipeline for kitty images (one per device).
#[derive(Clone)]
pub struct KittyPipeline {
    pipeline: wgpu::RenderPipeline,
    layout: wgpu::BindGroupLayout,
    sampler: wgpu::Sampler,
}

impl KittyPipeline {
    pub fn new(device: &wgpu::Device, format: wgpu::TextureFormat) -> Self {
        let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("kitty images"),
            source: wgpu::ShaderSource::Wgsl(include_str!("kitty.wgsl").into()),
        });
        let layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("kitty images"),
            entries: &[
                wgpu::BindGroupLayoutEntry {
                    binding: 0,
                    visibility: wgpu::ShaderStages::VERTEX,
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
                        sample_type: wgpu::TextureSampleType::Float { filterable: true },
                        view_dimension: wgpu::TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 2,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                    count: None,
                },
            ],
        });
        let pipeline_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("kitty images"),
            bind_group_layouts: &[Some(&layout)],
            immediate_size: 0,
        });
        // The shader premultiplies straight-alpha texels: out = src + dst * (1 - src_alpha).
        let blend = wgpu::BlendComponent {
            src_factor: wgpu::BlendFactor::One,
            dst_factor: wgpu::BlendFactor::OneMinusSrcAlpha,
            operation: wgpu::BlendOperation::Add,
        };
        let pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("kitty images"),
            layout: Some(&pipeline_layout),
            vertex: wgpu::VertexState {
                module: &shader,
                entry_point: Some("vs_main"),
                compilation_options: wgpu::PipelineCompilationOptions::default(),
                buffers: &[Some(wgpu::VertexBufferLayout {
                    array_stride: size_of::<KittyInstance>() as u64,
                    step_mode: wgpu::VertexStepMode::Instance,
                    attributes: &KITTY_ATTRIBUTES,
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
        let sampler = device.create_sampler(&wgpu::SamplerDescriptor {
            label: Some("kitty images"),
            mag_filter: wgpu::FilterMode::Linear,
            min_filter: wgpu::FilterMode::Linear,
            ..Default::default()
        });
        Self {
            pipeline,
            layout,
            sampler,
        }
    }
}

struct KittyTexture {
    stamp: ImageStamp,
    bind_group: wgpu::BindGroup,
}

/// Per-pane kitty image state: textures by image id, the latest placements, and the instance buffer built from them.
pub struct KittyLayer {
    pipeline: KittyPipeline,
    uniforms: wgpu::Buffer,
    textures: FxHashMap<u32, KittyTexture>,
    stamps: FxHashMap<u32, ImageStamp>,
    placements: Vec<KittyPlacement>,
    offset: i32,
    /// Inputs changed since the instance buffer was last built.
    stale: bool,
    instances: wgpu::Buffer,
    capacity: usize,
    batches: KittyBatches,
    last_uniforms: Option<KittyUniforms>,
}

impl KittyLayer {
    pub fn new(device: &wgpu::Device, pipeline: &KittyPipeline) -> Self {
        let uniforms = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("kitty uniforms"),
            size: size_of::<KittyUniforms>() as u64,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        Self {
            pipeline: pipeline.clone(),
            uniforms,
            textures: FxHashMap::default(),
            stamps: FxHashMap::default(),
            placements: Vec::new(),
            offset: 0,
            stale: false,
            instances: Self::instance_buffer(device, 1),
            capacity: 1,
            batches: KittyBatches::default(),
            last_uniforms: None,
        }
    }

    fn instance_buffer(device: &wgpu::Device, count: usize) -> wgpu::Buffer {
        device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("kitty instances"),
            size: (count.max(1) * size_of::<KittyInstance>()) as u64,
            usage: wgpu::BufferUsages::VERTEX | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        })
    }

    /// Store pixels (8-bit straight-alpha RGBA, `width` x `height`) for image `id`, replacing any older generation.
    #[expect(
        clippy::too_many_arguments,
        reason = "parameter struct waits for a second use"
    )]
    pub fn set_image(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        id: u32,
        stamp: ImageStamp,
        width: u32,
        height: u32,
        rgba: &[u8],
    ) {
        let limit = device.limits().max_texture_dimension_2d;
        if width == 0 || height == 0 || width > limit || height > limit {
            return;
        }
        if rgba.len() < (width as usize) * (height as usize) * 4 {
            return;
        }
        let size = wgpu::Extent3d {
            width,
            height,
            depth_or_array_layers: 1,
        };
        let texture = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("kitty image"),
            size,
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: wgpu::TextureFormat::Rgba8Unorm,
            usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
            view_formats: &[],
        });
        queue.write_texture(
            wgpu::TexelCopyTextureInfo {
                texture: &texture,
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            rgba,
            wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(width * 4),
                rows_per_image: Some(height),
            },
            size,
        );
        let view = texture.create_view(&wgpu::TextureViewDescriptor::default());
        let bind_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("kitty image"),
            layout: &self.pipeline.layout,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: self.uniforms.as_entire_binding(),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: wgpu::BindingResource::TextureView(&view),
                },
                wgpu::BindGroupEntry {
                    binding: 2,
                    resource: wgpu::BindingResource::Sampler(&self.pipeline.sampler),
                },
            ],
        });
        self.textures.insert(id, KittyTexture { stamp, bind_group });
        self.stamps.insert(id, stamp);
        self.stale = true;
    }

    /// Placements of SAB frame `frame` (packed words); drops cached images this frame no longer references.
    pub fn set_placements(&mut self, words: &[u32], frame: u32) {
        let placements = parse_placements(words);
        for id in stale_images(&self.stamps, &placements, frame) {
            self.stamps.remove(&id);
            self.textures.remove(&id);
        }
        if placements != self.placements {
            self.placements = placements;
            self.stale = true;
        }
    }

    /// Images of the latest placements whose current pixels this layer does not hold.
    pub fn missing(&self) -> Vec<u32> {
        missing_images(&self.stamps, &self.placements)
    }

    /// Lines the view is scrolled back into history.
    pub fn set_offset(&mut self, offset: i32) {
        if offset != self.offset {
            self.offset = offset;
            self.stale = true;
        }
    }

    /// Rebuild instances when placements, pixels, offset, or metrics changed (metrics changes mark the layer stale via `invalidate`).
    pub fn upload(&mut self, device: &wgpu::Device, queue: &wgpu::Queue, metrics: &Metrics) {
        if !self.stale {
            return;
        }
        self.stale = false;
        let textures = &self.textures;
        self.batches = batches(
            &self.placements,
            metrics,
            self.offset,
            |image, generation| {
                textures
                    .get(&image)
                    .is_some_and(|t| t.stamp.generation == generation)
            },
        );
        let count = self.batches.instances.len();
        if count == 0 {
            return;
        }
        if count > self.capacity {
            self.capacity = count.next_power_of_two();
            self.instances = Self::instance_buffer(device, self.capacity);
        }
        queue.write_buffer(
            &self.instances,
            0,
            bytemuck::cast_slice(&self.batches.instances),
        );
    }

    /// Cell metrics changed: rebuild placement geometry on the next upload.
    pub fn invalidate(&mut self) {
        self.stale = true;
    }

    /// Whether any placement draws this frame.
    pub fn is_empty(&self) -> bool {
        self.batches.instances.is_empty()
    }

    /// Write the clip size, grid origin (sub-row scroll included), and visual content scale before recording.
    pub fn prepare(
        &mut self,
        queue: &wgpu::Queue,
        viewport: [f32; 2],
        origin: [f32; 2],
        scale: [f32; 2],
    ) {
        if self.is_empty() {
            return;
        }
        let uniforms = KittyUniforms {
            viewport,
            origin,
            scale,
            pad: [0.0; 2],
        };
        if self.last_uniforms != Some(uniforms) {
            queue.write_buffer(&self.uniforms, 0, bytemuck::bytes_of(&uniforms));
            self.last_uniforms = Some(uniforms);
        }
    }

    /// Record one layer into the pane pass (viewport and scissor are already the pane clip).
    pub fn record(&self, pass: &mut wgpu::RenderPass<'_>, above: bool) {
        let runs = if above {
            &self.batches.above
        } else {
            &self.batches.below
        };
        if runs.is_empty() {
            return;
        }
        pass.set_pipeline(&self.pipeline.pipeline);
        pass.set_vertex_buffer(0, self.instances.slice(..));
        for (image, range) in runs {
            if let Some(texture) = self.textures.get(image) {
                pass.set_bind_group(0, &texture.bind_group, &[]);
                pass.draw(0..4, range.clone());
            }
        }
    }
}

#[cfg(test)]
#[path = "gpu_kitty_tests.rs"]
mod tests;
