//! Black-box contract tests for terminal image validation and shell path quoting.

use sigo_records::records::TerminalImageType;
use sigo_terminal_streams::{terminal_image_path_argument, valid_terminal_image};

fn build_png(width: u32, height: u32, idat: &[u8]) -> Vec<u8> {
    fn crc32(bytes: &[u8]) -> u32 {
        let mut crc = 0xffff_ffffu32;
        for &b in bytes {
            crc ^= u32::from(b);
            for _ in 0..8 {
                crc = if crc & 1 != 0 {
                    0xedb8_8320 ^ (crc >> 1)
                } else {
                    crc >> 1
                };
            }
        }
        !crc
    }
    fn push_chunk(out: &mut Vec<u8>, kind: [u8; 4], data: &[u8]) {
        out.extend_from_slice(&(u32::try_from(data.len()).unwrap()).to_be_bytes());
        let crc_start = out.len();
        out.extend_from_slice(&kind);
        out.extend_from_slice(data);
        let sum = crc32(&out[crc_start..]);
        out.extend_from_slice(&sum.to_be_bytes());
    }
    let mut out = b"\x89PNG\r\n\x1a\n".to_vec();
    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&width.to_be_bytes());
    ihdr.extend_from_slice(&height.to_be_bytes());
    ihdr.extend_from_slice(&[8, 6, 0, 0, 0]);
    push_chunk(&mut out, *b"IHDR", &ihdr);
    if !idat.is_empty() {
        push_chunk(&mut out, *b"IDAT", idat);
    }
    push_chunk(&mut out, *b"IEND", &[]);
    out
}

#[test]
fn validates_png_structure_crc_and_dimensions() {
    let valid = build_png(16, 16, &[0x78, 0x9c, 0x01, 0x00]);
    assert!(valid_terminal_image(&valid, TerminalImageType::Png));
    let mut bad_crc = valid.clone();
    let idx = bad_crc.len() - 18;
    bad_crc[idx] ^= 0xff;
    assert!(!valid_terminal_image(&bad_crc, TerminalImageType::Png));
    assert!(!valid_terminal_image(
        &build_png(16, 16, &[]),
        TerminalImageType::Png
    ));
    assert!(!valid_terminal_image(
        &build_png(8192, 8192, &[1]),
        TerminalImageType::Png
    ));
    let mut trailing = valid;
    trailing.push(0);
    assert!(!valid_terminal_image(&trailing, TerminalImageType::Png));
}

#[test]
fn validates_gif_jpeg_and_webp() {
    let mut gif = b"GIF89a".to_vec();
    gif.extend_from_slice(&10u16.to_le_bytes());
    gif.extend_from_slice(&10u16.to_le_bytes());
    gif.extend_from_slice(&[0, 0, 0, 0x2c, 0, 0x3b]);
    assert!(valid_terminal_image(&gif, TerminalImageType::Gif));
    let mut bad_gif = gif.clone();
    *bad_gif.last_mut().unwrap() = 0x00;
    assert!(!valid_terminal_image(&bad_gif, TerminalImageType::Gif));

    let jpeg: Vec<u8> = vec![
        0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x04, 0x00, 0x08, 0x01, 0x01, 0x11, 0x00,
        0xff, 0xda, 0x00, 0x02, 0xff, 0xd9,
    ];
    assert!(valid_terminal_image(&jpeg, TerminalImageType::Jpeg));
    assert!(!valid_terminal_image(&jpeg[..15], TerminalImageType::Jpeg));

    let mut webp = Vec::new();
    webp.extend_from_slice(b"RIFF");
    webp.extend_from_slice(&22u32.to_le_bytes());
    webp.extend_from_slice(b"WEBP");
    webp.extend_from_slice(b"VP8L");
    webp.extend_from_slice(&10u32.to_le_bytes());
    webp.push(0x2f);
    let bits: u32 = (4 - 1) | ((2 - 1) << 14);
    webp.extend_from_slice(&bits.to_le_bytes());
    webp.extend_from_slice(&[0; 5]);
    assert_eq!(webp.len(), 30);
    assert!(valid_terminal_image(&webp, TerminalImageType::Webp));
    let mut wrong_type = webp.clone();
    wrong_type[20] = 0x00;
    assert!(!valid_terminal_image(&wrong_type, TerminalImageType::Webp));
}

#[test]
fn rejects_truncated_and_oversized_images_without_panicking() {
    let png = build_png(16, 16, &[0x78, 0x9c, 0x01, 0x00]);
    let mut gif = b"GIF89a".to_vec();
    gif.extend_from_slice(&[10, 0, 10, 0, 0, 0, 0, 0x2c, 0, 0x3b]);
    let jpeg: Vec<u8> = vec![
        0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x04, 0x00, 0x08, 0x01, 0x01, 0x11, 0x00,
        0xff, 0xda, 0x00, 0x02, 0xff, 0xd9,
    ];
    let mut webp = b"RIFF".to_vec();
    webp.extend_from_slice(&22u32.to_le_bytes());
    webp.extend_from_slice(b"WEBPVP8X");
    webp.extend_from_slice(&10u32.to_le_bytes());
    webp.extend_from_slice(&[0; 10]);
    for (image, kind) in [
        (&png, TerminalImageType::Png),
        (&gif, TerminalImageType::Gif),
        (&jpeg, TerminalImageType::Jpeg),
        (&webp, TerminalImageType::Webp),
    ] {
        for len in 0..image.len() {
            assert!(
                !valid_terminal_image(&image[..len], kind),
                "{kind:?} prefix of {len} bytes must be rejected"
            );
        }
    }

    // A chunk length close to `u32::MAX` must not wrap into a valid-looking offset.
    let mut huge_chunk = png;
    huge_chunk[33..37].copy_from_slice(&(u32::MAX - 3).to_be_bytes());
    assert!(!valid_terminal_image(&huge_chunk, TerminalImageType::Png));
    let mut huge_segment = jpeg;
    huge_segment[4..6].copy_from_slice(&u16::MAX.to_be_bytes());
    assert!(!valid_terminal_image(
        &huge_segment,
        TerminalImageType::Jpeg
    ));
}

#[test]
fn quotes_posix_and_windows_paths_like_host_daemon() {
    assert_eq!(
        terminal_image_path_argument("/tmp/sigo-clipboard.png", None).as_deref(),
        Some("'/tmp/sigo-clipboard.png'")
    );
    assert_eq!(
        terminal_image_path_argument("/tmp/it's a file.png", None).as_deref(),
        Some("'/tmp/it'\\''s a file.png'")
    );
    assert_eq!(
        terminal_image_path_argument("/tmp/bad\nname.png", None),
        None
    );
    assert_eq!(
        terminal_image_path_argument("C:\\Users\\a'b\\img.png", Some("pwsh.exe")).as_deref(),
        Some("'C:\\Users\\a''b\\img.png'")
    );
    assert_eq!(
        terminal_image_path_argument("C:\\Users\\a\\img.png", Some("cmd.exe")).as_deref(),
        Some("\"C:\\Users\\a\\img.png\"")
    );
    assert_eq!(
        terminal_image_path_argument("C:\\Users\\%TEMP%\\img.png", Some("cmd.exe")),
        None
    );
    assert_eq!(
        terminal_image_path_argument("C:\\Users\\$home\\img.png", None),
        None
    );
    assert_eq!(
        terminal_image_path_argument("relative/path.png", None),
        None
    );
}
