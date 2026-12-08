//! Chrome images on the single canvas (SIGO-303, ADR-0028 "One canvas"): pane title bars are painted by the page into a Canvas 2D bitmap,
//! copied into a texture here, and drawn as one quad in the same pass as the panes, so title bars and terminal content present on the same frame.
//!
//! [`ImagePipeline`] is created once per device; each image owns an RGBA8 texture (premultiplied alpha), a small uniform buffer, and a bind group.
//! The texture grows in [`CAPACITY_STEP`] steps and is reused while the drawn size fits, so resizing a pane does not reallocate on every step.

#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, bytemuck::Pod, bytemuck::Zeroable)]
struct ImageUniforms {
    viewport: [f32; 2],
    origin: [f32; 2],
    size: [f32; 2],
    pad: [f32; 2],
}

/// Texture side lengths round up to this step (device pixels).
const CAPACITY_STEP: u32 = 64;

/// Round a texture side length up to [`CAPACITY_STEP`].
pub fn capacity(value: u32) -> u32 {
    value.max(1).div_ceil(CAPACITY_STEP) * CAPACITY_STEP
}

/// Shared pipeline for chrome images (one per device).
#[derive(Clone)]
pub struct ImagePipeline {
    pipeline: wgpu::RenderPipeline,
    layout: wgpu::BindGroupLayout,
}

impl ImagePipeline {
    pub fn new(device: &wgpu::Device, format: wgpu::TextureFormat) -> Self {
        let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("chrome images"),
            source: wgpu::ShaderSource::Wgsl(include_str!("image.wgsl").into()),
        });
        let layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("chrome images"),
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
            label: Some("chrome images"),
            bind_group_layouts: &[Some(&layout)],
            immediate_size: 0,
        });
        // Premultiplied alpha over the pane backdrop or the transparent canvas: out = src + dst * (1 - src_alpha).
        let blend = wgpu::BlendComponent {
            src_factor: wgpu::BlendFactor::One,
            dst_factor: wgpu::BlendFactor::OneMinusSrcAlpha,
            operation: wgpu::BlendOperation::Add,
        };
        let pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("chrome images"),
            layout: Some(&pipeline_layout),
            vertex: wgpu::VertexState {
                module: &shader,
                entry_point: Some("vs_main"),
                compilation_options: Default::default(),
                buffers: &[],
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

/// One chrome image: texture (capacity at least the drawn size), uniforms, and bind group.
pub struct GpuImage {
    pipeline: ImagePipeline,
    texture: wgpu::Texture,
    uniforms: wgpu::Buffer,
    bind_group: wgpu::BindGroup,
    /// Drawn size in device pixels (the latest copied region).
    size: (u32, u32),
    last: Option<ImageUniforms>,
}

/// A recorded draw of one image: cloned handles so the frame can record it without borrowing the image table.
#[derive(Clone)]
pub struct ImageDraw {
    pipeline: wgpu::RenderPipeline,
    bind_group: wgpu::BindGroup,
}

impl ImageDraw {
    /// Record into the single-canvas pass over the whole surface (`surface` is its size in device pixels).
    pub fn record(&self, pass: &mut wgpu::RenderPass<'_>, surface: (u32, u32)) {
        let (width, height) = surface;
        if width == 0 || height == 0 {
            return;
        }
        pass.set_viewport(0.0, 0.0, width as f32, height as f32, 0.0, 1.0);
        pass.set_scissor_rect(0, 0, width, height);
        pass.set_pipeline(&self.pipeline);
        pass.set_bind_group(0, &self.bind_group, &[]);
        pass.draw(0..4, 0..1);
    }
}

impl GpuImage {
    /// Allocate an image able to hold `width` x `height` device pixels.
    pub fn new(device: &wgpu::Device, pipeline: &ImagePipeline, width: u32, height: u32) -> Self {
        let texture = Self::texture(device, capacity(width), capacity(height));
        let uniforms = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("chrome image uniforms"),
            size: size_of::<ImageUniforms>() as u64,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let bind_group = Self::bind(device, &pipeline.layout, &uniforms, &texture);
        Self {
            pipeline: pipeline.clone(),
            texture,
            uniforms,
            bind_group,
            size: (0, 0),
            last: None,
        }
    }

    fn texture(device: &wgpu::Device, width: u32, height: u32) -> wgpu::Texture {
        device.create_texture(&wgpu::TextureDescriptor {
            label: Some("chrome image"),
            size: wgpu::Extent3d {
                width,
                height,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: wgpu::TextureFormat::Rgba8Unorm,
            // External image copies require RENDER_ATTACHMENT on WebGPU.
            usage: wgpu::TextureUsages::TEXTURE_BINDING
                | wgpu::TextureUsages::COPY_DST
                | wgpu::TextureUsages::RENDER_ATTACHMENT,
            view_formats: &[],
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
            label: Some("chrome image"),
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

    /// Make room for a `width` x `height` copy (reallocating a larger texture when it does not fit) and return the texture to copy into.
    /// Records the new drawn size.
    pub fn reserve(&mut self, device: &wgpu::Device, width: u32, height: u32) -> &wgpu::Texture {
        if width > self.texture.width() || height > self.texture.height() {
            let next_width = capacity(width.max(self.texture.width()));
            let next_height = capacity(height.max(self.texture.height()));
            self.texture = Self::texture(device, next_width, next_height);
            self.bind_group =
                Self::bind(device, &self.pipeline.layout, &self.uniforms, &self.texture);
        }
        self.size = (width, height);
        &self.texture
    }

    /// Drawn size (device pixels).
    pub fn size(&self) -> (u32, u32) {
        self.size
    }

    /// Place the image at `origin` on a surface of `viewport` (device pixels); returns the draw to record, or `None` when empty.
    pub fn place(
        &mut self,
        queue: &wgpu::Queue,
        viewport: (u32, u32),
        origin: (i32, i32),
    ) -> Option<ImageDraw> {
        let (width, height) = self.size;
        if width == 0 || height == 0 || viewport.0 == 0 || viewport.1 == 0 {
            return None;
        }
        let uniforms = ImageUniforms {
            viewport: [viewport.0 as f32, viewport.1 as f32],
            origin: [origin.0 as f32, origin.1 as f32],
            size: [width as f32, height as f32],
            pad: [0.0; 2],
        };
        if self.last != Some(uniforms) {
            queue.write_buffer(&self.uniforms, 0, bytemuck::bytes_of(&uniforms));
            self.last = Some(uniforms);
        }
        Some(ImageDraw {
            pipeline: self.pipeline.pipeline.clone(),
            bind_group: self.bind_group.clone(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::capacity;

    #[test]
    fn capacity_rounds_up_to_whole_steps() {
        assert_eq!(capacity(0), 64);
        assert_eq!(capacity(1), 64);
        assert_eq!(capacity(64), 64);
        assert_eq!(capacity(65), 128);
        assert_eq!(capacity(1201), 1216);
    }
}
