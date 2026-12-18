//! `sigo/pane` GPU renderer. v0.9.0 skeleton: clears to the terminal background
//! (nsh 0.9 re-exports wgpu 29 while sigo-terminal-renderer is on wgpu 30).
use nsh_core::JsonValue;
use nsh_gpu::{GpuFrame, GpuRenderer, wgpu};

#[derive(Default)]
pub struct PaneGpu {
    id: Option<String>,
}

impl GpuRenderer for PaneGpu {
    fn set_prop(&mut self, name: &str, value: Option<&JsonValue>) {
        if name == "paneId" {
            self.id = value.and_then(JsonValue::as_str).map(str::to_owned);
            if let Some(id) = &self.id {
                let _ = crate::panes::pane(id);
            }
        }
    }

    fn render(&mut self, frame: &mut GpuFrame<'_>) {
        let target = frame.target().clone();
        frame.encoder().begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("sigo pane (0.9 skeleton)"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view: &target,
                depth_slice: None,
                resolve_target: None,
                ops: wgpu::Operations {
                    load: wgpu::LoadOp::Clear(wgpu::Color { r: 0.118, g: 0.118, b: 0.118, a: 1.0 }),
                    store: wgpu::StoreOp::Store,
                },
            })],
            ..Default::default()
        });
    }
}
