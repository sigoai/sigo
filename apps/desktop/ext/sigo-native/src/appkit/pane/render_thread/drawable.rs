//! Keep surface configuration and acquisition failures local to the drawable lifecycle.

use super::{FRAME_LATENCY, GpuContext, PaneRenderShared, SURFACE_FORMAT, present_mode};
use sigo_terminal_client::TerminalPane;
use sigo_terminal_renderer::wgpu;
use std::time::{Duration, Instant};

pub(super) struct Drawable<'a> {
    gpu: &'a GpuContext,
    surface: &'a wgpu::Surface<'a>,
    rt_handle: &'a tokio::runtime::Handle,
    mode: wgpu::PresentMode,
    pub(super) configured: (u32, u32),
}

impl<'a> Drawable<'a> {
    pub(super) fn new(
        gpu: &'a GpuContext,
        surface: &'a wgpu::Surface<'a>,
        rt_handle: &'a tokio::runtime::Handle,
    ) -> Self {
        Self {
            gpu,
            surface,
            rt_handle,
            mode: present_mode(),
            configured: (0, 0),
        }
    }

    pub(super) fn acquire(
        &mut self,
        pane: &TerminalPane,
        shared: &PaneRenderShared,
        width: u32,
        height: u32,
        period: Duration,
    ) -> Option<(Instant, wgpu::SurfaceTexture)> {
        if (width, height) != self.configured {
            let validation = self
                .gpu
                .pool()
                .shared()
                .device()
                .push_error_scope(wgpu::ErrorFilter::Validation);
            self.gpu.configure_surface(
                self.surface,
                &wgpu::SurfaceConfiguration {
                    usage: wgpu::TextureUsages::RENDER_ATTACHMENT,
                    format: SURFACE_FORMAT,
                    color_space: wgpu::SurfaceColorSpace::Srgb,
                    width,
                    height,
                    present_mode: self.mode,
                    desired_maximum_frame_latency: FRAME_LATENCY,
                    alpha_mode: wgpu::CompositeAlphaMode::Opaque,
                    view_formats: vec![],
                },
            );
            if let Some(error) = self.rt_handle.block_on(validation.pop()) {
                tracing::warn!(pane_id = %pane.pane_id(), %error, "Metal surface configuration failed");
                self.configured = (0, 0);
                std::thread::sleep(period);
                shared.signal();
                return None;
            }
            self.configured = (width, height);
        }

        let t0 = Instant::now();
        let frame = match self.surface.get_current_texture() {
            wgpu::CurrentSurfaceTexture::Success(f)
            | wgpu::CurrentSurfaceTexture::Suboptimal(f) => f,
            wgpu::CurrentSurfaceTexture::Outdated | wgpu::CurrentSurfaceTexture::Lost => {
                self.configured = (0, 0);
                shared.signal();
                return None;
            }
            _ => {
                std::thread::sleep(period);
                shared.signal();
                return None;
            }
        };

        Some((t0, frame))
    }
}
