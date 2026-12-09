use super::*;

fn layer(path: &str, fill: Option<Paint>) -> VectorLayer {
    VectorLayer {
        path: path.into(),
        fill,
        even_odd: false,
        stroke: None,
        stroke_width: 0.0,
        cap: Cap::Butt,
        join: Join::Miter,
        blur: 0.0,
        clip: None,
    }
}

fn icon(view_box: [f32; 4], layers: Vec<VectorLayer>) -> VectorIcon {
    VectorIcon { view_box, layers }
}

fn pixel(sprite: &Sprite, x: u32, y: u32) -> [u8; 4] {
    let at = ((y * u32::from(sprite.width) + x) * 4) as usize;
    [
        sprite.data[at],
        sprite.data[at + 1],
        sprite.data[at + 2],
        sprite.data[at + 3],
    ]
}

const RED: Rgba = [255, 0, 0, 255];

#[test]
fn solid_square_fills_the_sprite_with_premultiplied_color() {
    let square = icon(
        [0.0, 0.0, 24.0, 24.0],
        vec![layer("M0 0H24V24H0Z", Some(Paint::Solid([0, 0, 255, 128])))],
    );
    let sprite = rasterize_icon(&square, 16, RED).expect("ink");
    assert_eq!(
        (sprite.width, sprite.height, sprite.left, sprite.top),
        (16, 16, 0, 0)
    );
    // Half-transparent blue stays premultiplied: 128 alpha, blue channel 128.
    assert_eq!(pixel(&sprite, 8, 8), [0, 0, 128, 128]);
    assert_eq!(pixel(&sprite, 0, 15), [0, 0, 128, 128]);
}

#[test]
fn view_box_is_centred_with_meet() {
    // A 20x10 viewBox in a 20px square: scale 1, centred vertically with 5px bands above and below.
    let wide = icon(
        [0.0, 0.0, 20.0, 10.0],
        vec![layer("M0 0H20V10H0Z", Some(Paint::Solid(RED)))],
    );
    let sprite = rasterize_icon(&wide, 20, RED).expect("ink");
    assert_eq!(pixel(&sprite, 10, 2)[3], 0);
    assert_eq!(pixel(&sprite, 10, 10), [255, 0, 0, 255]);
    assert_eq!(pixel(&sprite, 10, 17)[3], 0);
    // A viewBox origin offset shifts the user space.
    let offset = icon(
        [2.0, 2.0, 20.0, 20.0],
        vec![layer("M2 2H12V22H2Z", Some(Paint::Solid(RED)))],
    );
    let sprite = rasterize_icon(&offset, 20, RED).expect("ink");
    assert_eq!(pixel(&sprite, 5, 10)[3], 255);
    assert_eq!(pixel(&sprite, 15, 10)[3], 0);
}

#[test]
fn current_color_layers_take_the_tint() {
    let tinted = icon(
        [0.0, 0.0, 10.0, 10.0],
        vec![layer("M0 0H10V10H0Z", Some(Paint::Current))],
    );
    let sprite = rasterize_icon(&tinted, 10, [10, 200, 30, 255]).expect("ink");
    assert_eq!(pixel(&sprite, 5, 5), [10, 200, 30, 255]);
}

#[test]
fn linear_gradients_run_in_user_space() {
    let gradient = Paint::Linear(LinearGradient {
        from: [0.0, 0.0],
        to: [0.0, 20.0],
        stops: vec![(0.0, [255, 0, 0, 255]), (1.0, [0, 0, 255, 255])],
    });
    let shaded = icon(
        [0.0, 0.0, 20.0, 20.0],
        vec![layer("M0 0H20V20H0Z", Some(gradient))],
    );
    let sprite = rasterize_icon(&shaded, 20, RED).expect("ink");
    let top = pixel(&sprite, 10, 0);
    let bottom = pixel(&sprite, 10, 19);
    assert!(top[0] > 240 && top[2] < 15, "top is red: {top:?}");
    assert!(
        bottom[2] > 240 && bottom[0] < 15,
        "bottom is blue: {bottom:?}"
    );
    let middle = pixel(&sprite, 10, 10);
    assert!((110..=145).contains(&middle[0]), "middle mixes: {middle:?}");
}

#[test]
fn strokes_draw_a_ring_and_leave_the_inside_empty() {
    let mut ring = layer("M2 12a10 10 0 1 0 20 0a10 10 0 1 0 -20 0Z", None);
    ring.stroke = Some(Paint::Current);
    ring.stroke_width = 2.0;
    let sprite = rasterize_icon(&icon([0.0, 0.0, 24.0, 24.0], vec![ring]), 24, RED).expect("ink");
    assert_eq!(pixel(&sprite, 12, 12)[3], 0, "inside stays empty");
    assert!(pixel(&sprite, 12, 2)[3] > 200, "ring on the circle");
}

#[test]
fn clip_paths_mask_their_layer() {
    let mut clipped = layer("M0 0H20V20H0Z", Some(Paint::Solid(RED)));
    clipped.clip = Some("M0 0H10V20H0Z".into());
    let sprite =
        rasterize_icon(&icon([0.0, 0.0, 20.0, 20.0], vec![clipped]), 20, RED).expect("ink");
    assert_eq!(pixel(&sprite, 5, 10)[3], 255);
    assert_eq!(pixel(&sprite, 15, 10)[3], 0);
}

#[test]
fn blur_softens_edges_and_spreads_outside_ink_in() {
    let mut soft = layer("M-10 -10H10V30H-10Z", Some(Paint::Solid(RED)));
    soft.blur = 2.0;
    let sprite = rasterize_icon(&icon([0.0, 0.0, 20.0, 20.0], vec![soft]), 20, RED).expect("ink");
    let edge = pixel(&sprite, 10, 10)[3];
    assert!((90..=165).contains(&edge), "edge is half covered: {edge}");
    assert!(pixel(&sprite, 2, 10)[3] > 240, "deep inside stays solid");
    assert!(pixel(&sprite, 18, 10)[3] < 15, "far outside stays clear");
}

#[test]
fn fully_transparent_icons_have_no_sprite() {
    assert!(rasterize_icon(&icon([0.0, 0.0, 10.0, 10.0], vec![]), 10, RED).is_none());
    assert!(
        rasterize_icon(
            &icon(
                [0.0, 0.0, 10.0, 10.0],
                vec![layer("M0 0H10V10H0Z", Some(Paint::Solid(RED)))]
            ),
            0,
            RED
        )
        .is_none()
    );
}

struct CountingText(u32);

impl TextRaster for CountingText {
    fn rasterize(&mut self, text: &str, _font: &str, _color: Rgba) -> Option<Sprite> {
        self.0 += 1;
        let width = u16::try_from(text.len() * 6).ok()?;
        Some(Sprite {
            width,
            height: 12,
            left: -1,
            top: -10,
            data: vec![255; usize::from(width) * 12 * 4],
        })
    }
}

fn text_op(text: &str, x: f32, clip: [f32; 2]) -> ChromeOp {
    ChromeOp::Text {
        text: text.into(),
        font: "600 26px sans-serif".into(),
        color: [255, 255, 255, 255],
        x,
        baseline: 40.0,
        clip,
    }
}

#[test]
fn text_runs_are_cached_and_placed_from_the_baseline() {
    let mut atlas = SpriteAtlas::new(256, 256);
    let mut raster = CountingText(0);
    let icons = HashMap::default();
    let ops = [text_op("build", 30.4, [20.0, 90.0])];
    let first = build_instances(&ops, &mut atlas, &icons, &mut raster);
    let again = build_instances(&ops, &mut atlas, &icons, &mut raster);
    assert_eq!(raster.0, 1, "rasterized once");
    assert_eq!(first, again);
    let instance = first[0];
    // Pen rounds to the device pixel (30) and the sprite offset (-1, -10) places its top-left.
    assert_eq!(instance.rect, [29.0, 30.0, 30.0, 12.0]);
    assert_eq!(instance.params[2], 1.0, "sprite kind");
    assert_eq!([instance.clip[0], instance.clip[2]], [20.0, 90.0]);
    assert_eq!(atlas.take_uploads().len(), 1);
}

#[test]
fn rects_carry_premultiplied_paint_and_skip_invisible_ones() {
    let mut atlas = SpriteAtlas::new(64, 64);
    let icons = HashMap::default();
    let ops = [
        ChromeOp::Rect {
            rect: [0.0, 0.0, 100.0, 64.0],
            radius: [32.0, 32.0, 0.0, 0.0],
            fill: [255, 255, 255, 128],
            stroke: [0; 4],
            stroke_width: 0.0,
        },
        ChromeOp::Rect {
            rect: [0.0, 0.0, 100.0, 64.0],
            radius: [0.0; 4],
            fill: [0; 4],
            stroke: [0; 4],
            stroke_width: 2.0,
        },
    ];
    let instances = build_instances(&ops, &mut atlas, &icons, &mut CountingText(0));
    assert_eq!(instances.len(), 1);
    let alpha = 128.0 / 255.0;
    assert_eq!(instances[0].fill, [alpha, alpha, alpha, alpha]);
    assert_eq!(instances[0].radius, [32.0, 32.0, 0.0, 0.0]);
    assert_eq!(instances[0].params[2], 0.0, "shape kind");
}

#[test]
fn a_full_page_grows_and_the_frame_is_rebuilt() {
    let mut atlas = SpriteAtlas::new(64, 128);
    let mut raster = CountingText(0);
    let icons = HashMap::default();
    // Twelve 30x12 runs do not fit a 64px page (two per shelf, at most five shelves): the page doubles and every run is placed again.
    let ops: Vec<ChromeOp> = (0..12)
        .map(|index| text_op(&format!("runs{index}"), 0.0, [0.0, 999.0]))
        .collect();
    let instances = build_instances(&ops, &mut atlas, &icons, &mut raster);
    assert_eq!(instances.len(), 12);
    assert_eq!(atlas.size(), 128);
    assert!(atlas.generation() > 0);
    // Every placed slot lies inside the grown page.
    assert!(
        instances
            .iter()
            .all(|instance| instance.sprite[0] + instance.sprite[2] <= 128.0
                && instance.sprite[1] + instance.sprite[3] <= 128.0)
    );
}

#[test]
fn icons_need_a_definition_and_cache_by_size_and_tint() {
    let mut atlas = SpriteAtlas::new(128, 128);
    let mut icons = HashMap::default();
    icons.insert(
        7,
        icon(
            [0.0, 0.0, 10.0, 10.0],
            vec![layer("M0 0H10V10H0Z", Some(Paint::Current))],
        ),
    );
    let op = |icon: u32, size: u32| ChromeOp::Icon {
        icon,
        x: 4.0,
        y: 6.0,
        size,
        tint: RED,
    };
    let instances = build_instances(
        &[op(7, 16), op(8, 16), op(7, 32)],
        &mut atlas,
        &icons,
        &mut CountingText(0),
    );
    assert_eq!(instances.len(), 2, "undefined icon 8 is skipped");
    assert_eq!(instances[0].rect, [4.0, 6.0, 16.0, 16.0]);
    assert_eq!(instances[1].rect, [4.0, 6.0, 32.0, 32.0]);
    assert_eq!(atlas.take_uploads().len(), 2);
}
