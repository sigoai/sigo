//! Headless smoke: spawn `zsh -f`, print ASCII/CJK/ANSI, render one pane offscreen on Metal, dump PPM.
use std::time::Duration;

use poc_term::{PaneCore, PaneRenderer};

fn main() {
    let core = PaneCore::spawn(&["/bin/zsh", "-f"], 80, 24).unwrap();
    std::thread::sleep(Duration::from_millis(300));
    core.send_text("printf 'hello \\e[31mred\\e[0m 你好世界 😀\\n'\r");
    std::thread::sleep(Duration::from_millis(500));
    let instance = wgpu::Instance::new(wgpu::InstanceDescriptor::new_without_display_handle());
    let (_, device, queue) = pollster::block_on(sigo_terminal_renderer::gpu::request_device(&instance, None)).unwrap();
    let (w, h, scale) = (1280u32, 600u32, 2.0f32);
    let format = wgpu::TextureFormat::Rgba8Unorm;
    let tex = device.create_texture(&wgpu::TextureDescriptor {
        label: None,
        size: wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
        mip_level_count: 1,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format,
        usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC,
        view_formats: &[],
    });
    let view = tex.create_view(&Default::default());
    let mut r = PaneRenderer::new(core.clone(), 14.0);
    let mut stats = Vec::new();
    for _ in 0..3 {
        let mut enc = device.create_command_encoder(&Default::default());
        stats.push(r.render(&device, &queue, format, &view, &mut enc, w, h, scale, true));
        queue.submit([enc.finish()]);
    }
    println!("stats {stats:?}");
    println!("gpu error {:?}", r.take_error());
    println!("screen:\n{}", r.screen_text());
    let buf = device.create_buffer(&wgpu::BufferDescriptor { label: None, size: u64::from(w * h * 4), usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ, mapped_at_creation: false });
    let mut enc = device.create_command_encoder(&Default::default());
    enc.copy_texture_to_buffer(
        tex.as_image_copy(),
        wgpu::TexelCopyBufferInfo { buffer: &buf, layout: wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(w * 4), rows_per_image: Some(h) } },
        wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
    );
    queue.submit([enc.finish()]);
    buf.slice(..).map_async(wgpu::MapMode::Read, |_| {});
    device.poll(wgpu::PollType::wait_indefinitely()).unwrap();
    let data = buf.slice(..).get_mapped_range().unwrap().to_vec();
    let out = std::env::args().nth(1).unwrap_or_else(|| "target/headless.ppm".into());
    let mut ppm = format!("P6 {w} {h} 255\n").into_bytes();
    for px in data.chunks(4) { ppm.extend_from_slice(&px[..3]); }
    std::fs::write(&out, ppm).unwrap();
    println!("wrote {out}");
}
