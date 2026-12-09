//! GPU side of native pane chrome (SIGO-529, ADR-0047 decision 2): one pipeline per device and one [`ChromeLayer`] per surface holding the
//! chrome sprite page texture, the frame's instance buffer, and the icon definitions. The surface collects [`ChromeOp`]s between `begin` and
//! `finish`; [`ChromeLayer::prepare`] resolves them into instances (rasterizing new sprites) and the draw is recorded after the panes in the
//! same render pass, so title bars, divider accent lines, and terminal content always present on the same frame.

use rustc_hash::FxHashMap as HashMap;

use crate::chrome::{
    ChromeInstance, ChromeOp, SpriteAtlas, TextRaster, VectorIcon, build_instances,
};

#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, bytemuck::Pod, bytemuck::Zeroable)]
struct ChromeUniforms {
    viewport: [f32; 2],
    pad: [f32; 2],
}

/// Initial side length of the chrome sprite page; it doubles on demand up to the device limit (at most [`PAGE_LIMIT`]).
const PAGE_INITIAL: u16 = 512;
const PAGE_LIMIT: u32 = 4096;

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
                compilation_options: Default::default(),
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
                compilation_options: Default::default(),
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

/// A recorded chrome draw for one frame: cloned handles so the frame can record it without borrowing the layer.
pub struct ChromeDraw {
    pipeline: wgpu::RenderPipeline,
    bind_group: wgpu::BindGroup,
    instances: wgpu::Buffer,
    count: u32,
}

impl ChromeDraw {
    /// Record into the single-canvas pass over the whole surface (`surface` is its size in device pixels).
    pub fn record(&self, pass: &mut wgpu::RenderPass<'_>, surface: (u32, u32)) {
        let (width, height) = surface;
        if width == 0 || height == 0 || self.count == 0 {
            return;
        }
        pass.set_viewport(0.0, 0.0, width as f32, height as f32, 0.0, 1.0);
        pass.set_scissor_rect(0, 0, width, height);
        pass.set_pipeline(&self.pipeline);
        pass.set_bind_group(0, &self.bind_group, &[]);
        pass.set_vertex_buffer(0, self.instances.slice(..));
        pass.draw(0..4, 0..self.count);
    }
}

/// Per-surface chrome state: icon definitions, the sprite page (CPU packing + GPU texture), and the frame's ops and instances.
pub struct ChromeLayer {
    pipeline: ChromePipeline,
    icons: HashMap<u32, VectorIcon>,
    atlas: SpriteAtlas,
    ops: Vec<ChromeOp>,
    texture: wgpu::Texture,
    uniforms: wgpu::Buffer,
    bind_group: wgpu::BindGroup,
    instances: wgpu::Buffer,
    last_uniforms: Option<ChromeUniforms>,
}

impl ChromeLayer {
    pub fn new(device: &wgpu::Device, pipeline: &ChromePipeline) -> Self {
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

    /// Drop every cached sprite (tokens, fonts, or DPR changed).
    pub fn clear_sprites(&mut self) {
        self.atlas.clear();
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
        text: &mut dyn TextRaster,
    ) -> Option<ChromeDraw> {
        if self.ops.is_empty() {
            return None;
        }
        let ops = std::mem::take(&mut self.ops);
        let instances = build_instances(&ops, &mut self.atlas, &self.icons, text);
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
        if instances.is_empty() {
            return None;
        }
        let uniforms = ChromeUniforms {
            viewport: [viewport.0.max(1) as f32, viewport.1.max(1) as f32],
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
        queue.write_buffer(&self.instances, 0, bytemuck::cast_slice(&instances));
        Some(ChromeDraw {
            pipeline: self.pipeline.pipeline.clone(),
            bind_group: self.bind_group.clone(),
            instances: self.instances.clone(),
            count: u32::try_from(instances.len()).unwrap_or(u32::MAX),
        })
    }
}
