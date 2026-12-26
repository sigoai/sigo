use super::*;

fn metrics() -> Metrics {
    Metrics {
        cell_width: 9.0,
        cell_height: 17.0,
        baseline: 13.0,
        dpr: 2.0,
    }
}

fn placement(image: u32, col: i32, row: i32, z: i32) -> KittyPlacement {
    KittyPlacement {
        image,
        generation: 1,
        col,
        row,
        x_offset: 0,
        y_offset: 0,
        width: 40,
        height: 20,
        source_x: 0,
        source_y: 0,
        source_width: 100,
        source_height: 50,
        z,
        cell_scaled: false,
        image_width: 100,
        image_height: 50,
    }
}

fn words(p: &KittyPlacement) -> [u32; PLACEMENT_WORDS] {
    [
        p.image,
        p.generation,
        p.col.cast_unsigned(),
        p.row.cast_unsigned(),
        p.x_offset,
        p.y_offset,
        p.width,
        p.height,
        p.source_x,
        p.source_y,
        p.source_width,
        p.source_height,
        p.z.cast_unsigned(),
        u32::from(p.cell_scaled),
        p.image_width,
        p.image_height,
    ]
}

#[test]
fn parses_signed_fields_and_ignores_partial_records() {
    let p = KittyPlacement {
        row: -3,
        z: -1,
        cell_scaled: true,
        ..placement(7, 2, 0, 0)
    };
    let mut packed = words(&p).to_vec();
    packed.extend_from_slice(&[1, 2, 3]);
    assert_eq!(parse_placements(&packed), vec![p]);
}

#[test]
fn places_on_cell_edges_with_offsets_and_scrollback() {
    let p = KittyPlacement {
        x_offset: 3,
        y_offset: 4,
        source_x: 25,
        source_width: 50,
        ..placement(1, 3, 2, 0)
    };
    // Column 3 at 9 CSS px x 2 DPR = 54, row 2 at 17 x 2 = 68.
    let at_bottom = instance(&p, &metrics(), 0).unwrap();
    assert_eq!(at_bottom.rect, [57.0, 72.0, 40.0, 20.0]);
    assert_eq!(at_bottom.uv, [0.25, 0.0, 0.75, 1.0]);
    // Scrolled back 5 lines: screen row 2 shows on viewport row 7 (7 x 34 = 238).
    let scrolled = instance(&p, &metrics(), 5).unwrap();
    assert_eq!(scrolled.rect[1], 242.0);
    // A placement in history (row -4) shows on viewport row 1 once scrolled back 5 lines.
    let history = instance(&KittyPlacement { row: -4, ..p }, &metrics(), 5).unwrap();
    assert_eq!(history.rect[1], 38.0);
}

#[test]
fn placeholder_images_stretch_with_fractional_cells() {
    // 9 x 17 px cells at 1.5 DPR paint as 13.5 x 25.5 device pixels; the VT sized the image for 14 x 26 px cells.
    let metrics = Metrics {
        dpr: 1.5,
        ..metrics()
    };
    let direct = KittyPlacement {
        x_offset: 28,
        width: 140,
        height: 52,
        ..placement(1, 2, 0, 0)
    };
    assert_eq!(
        instance(&direct, &metrics, 0).unwrap().rect,
        [55.0, 0.0, 140.0, 52.0]
    );
    let placeholder = KittyPlacement {
        cell_scaled: true,
        ..direct
    };
    // Two cells in and ten cells by two: 27 + 27, 135, and 51 device pixels.
    let [x, y, width, height] = instance(&placeholder, &metrics, 0).unwrap().rect;
    for (actual, expected) in [(x, 54.0), (y, 0.0), (width, 135.0), (height, 51.0)] {
        assert!((actual - expected).abs() < 0.001, "{actual} != {expected}");
    }
}

#[test]
fn skips_empty_placements() {
    let p = KittyPlacement {
        width: 0,
        ..placement(1, 0, 0, 0)
    };
    assert_eq!(instance(&p, &metrics(), 0), None);
}

#[test]
fn batches_split_layers_order_by_z_and_skip_missing_pixels() {
    let placements = [
        placement(1, 0, 0, 5),
        placement(2, 0, 1, -1),
        placement(1, 4, 0, 5),
        placement(3, 0, 2, 0),
        placement(9, 0, 3, 0),
    ];
    let out = batches(&placements, &metrics(), 0, |image, _| image != 9);
    assert_eq!(out.instances.len(), 4);
    assert_eq!(out.below, vec![(2, 0..1)]);
    // z 0 (image 3) draws before z 5 (image 1, two placements merged into one run).
    assert_eq!(out.above, vec![(3, 1..2), (1, 2..4)]);
}

#[test]
fn batches_skip_stale_generations() {
    let placements = [KittyPlacement {
        generation: 2,
        ..placement(1, 0, 0, 0)
    }];
    let out = batches(&placements, &metrics(), 0, |_, generation| generation == 1);
    assert_eq!(out.instances, Vec::<KittyInstance>::new());
}

#[test]
fn stale_images_keep_referenced_and_not_yet_read_pixels() {
    let mut cached = FxHashMap::default();
    let stamp = |frame| ImageStamp {
        generation: 1,
        frame,
    };
    cached.insert(1, stamp(3));
    cached.insert(2, stamp(3));
    cached.insert(3, stamp(9));
    let mut stale = stale_images(&cached, &[placement(1, 0, 0, 0)], 5);
    stale.sort_unstable();
    // Image 2 is unreferenced at frame 5; image 3 arrived for frame 9, which this snapshot predates.
    assert_eq!(stale, vec![2]);
}

#[test]
fn missing_images_are_placed_ones_without_their_current_pixels() {
    let mut cached = FxHashMap::default();
    for (id, generation) in [(1, 1), (2, 1), (4, 1)] {
        cached.insert(
            id,
            ImageStamp {
                generation,
                frame: 1,
            },
        );
    }
    let placements = [
        placement(1, 0, 0, 0),
        // The program sent image 2 again.
        KittyPlacement {
            generation: 2,
            ..placement(2, 0, 1, 0)
        },
        placement(3, 0, 2, 0),
        placement(3, 0, 3, 0),
    ];
    assert_eq!(missing_images(&cached, &placements), [2, 3]);
    // A new renderer holds nothing.
    cached.clear();
    assert_eq!(missing_images(&cached, &placements), [1, 2, 3]);
}
