//! What the first bytes of an image say. Nothing here decodes one.
//!
//! The Chat view and the Bots context both take these four formats and nothing else (ADR-0027,
//! ADR-0123).

/// The image formats that Sigo takes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
#[cfg_attr(feature = "serde", serde(rename_all = "snake_case"))]
pub enum ImageFormat {
    Png,
    Jpeg,
    Gif,
    Webp,
}

impl ImageFormat {
    pub const fn media_type(self) -> &'static str {
        match self {
            Self::Png => "image/png",
            Self::Jpeg => "image/jpeg",
            Self::Gif => "image/gif",
            Self::Webp => "image/webp",
        }
    }

    pub const fn extension(self) -> &'static str {
        match self {
            Self::Png => "png",
            Self::Jpeg => "jpg",
            Self::Gif => "gif",
            Self::Webp => "webp",
        }
    }
}

/// The format of an image and the size it states. Neither is proof that the rest is an image.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ImageHeader {
    pub format: ImageFormat,
    pub width: u32,
    pub height: u32,
}

impl ImageHeader {
    /// `None` for anything that is not one of the four formats, whatever its name says.
    pub fn read(bytes: &[u8]) -> Option<Self> {
        let (format, size) = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
            (ImageFormat::Png, png_size(bytes))
        } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
            (ImageFormat::Gif, gif_size(bytes))
        } else if bytes.starts_with(&[0xff, 0xd8]) {
            (ImageFormat::Jpeg, jpeg_size(bytes))
        } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
            (ImageFormat::Webp, webp_size(bytes))
        } else {
            return None;
        };
        let (width, height) = size.filter(|&(width, height)| width > 0 && height > 0)?;
        Some(Self {
            format,
            width,
            height,
        })
    }

    pub fn pixels(&self) -> u64 {
        u64::from(self.width) * u64::from(self.height)
    }
}

fn array<const N: usize>(bytes: &[u8], at: usize) -> Option<[u8; N]> {
    bytes.get(at..at.checked_add(N)?)?.try_into().ok()
}

fn be_u16(bytes: &[u8], at: usize) -> Option<u32> {
    array(bytes, at).map(u16::from_be_bytes).map(u32::from)
}

fn le_u16(bytes: &[u8], at: usize) -> Option<u32> {
    array(bytes, at).map(u16::from_le_bytes).map(u32::from)
}

fn png_size(bytes: &[u8]) -> Option<(u32, u32)> {
    if array(bytes, 8)? != 13_u32.to_be_bytes() || bytes.get(12..16)? != b"IHDR" {
        return None;
    }
    Some((
        u32::from_be_bytes(array(bytes, 16)?),
        u32::from_be_bytes(array(bytes, 20)?),
    ))
}

fn gif_size(bytes: &[u8]) -> Option<(u32, u32)> {
    Some((le_u16(bytes, 6)?, le_u16(bytes, 8)?))
}

/// Walks the segments up to the first frame.
fn jpeg_size(bytes: &[u8]) -> Option<(u32, u32)> {
    let mut at = 2_usize;
    loop {
        let [0xff, marker] = array(bytes, at)? else {
            return None;
        };
        if marker == 0xff {
            at += 1;
            continue;
        }
        let length = usize::try_from(be_u16(bytes, at + 2)?).ok()?;
        if (0xc0..=0xcf).contains(&marker) && !matches!(marker, 0xc4 | 0xc8 | 0xcc) {
            return (length >= 8)
                .then(|| Some((be_u16(bytes, at + 7)?, be_u16(bytes, at + 5)?)))
                .flatten();
        }
        // The picture itself begins without a frame before it.
        if marker == 0xda || length < 2 {
            return None;
        }
        at = at.checked_add(2 + length)?;
    }
}

fn webp_size(bytes: &[u8]) -> Option<(u32, u32)> {
    match bytes.get(12..16)? {
        b"VP8 " => {
            if array(bytes, 23)? != [0x9d, 0x01, 0x2a] {
                return None;
            }
            Some((le_u16(bytes, 26)? & 0x3fff, le_u16(bytes, 28)? & 0x3fff))
        }
        b"VP8L" => {
            if *bytes.get(20)? != 0x2f {
                return None;
            }
            let bits = u32::from_le_bytes(array(bytes, 21)?);
            Some(((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1))
        }
        b"VP8X" => {
            let [w0, w1, w2, h0, h1, h2] = array(bytes, 24)?;
            Some((
                u32::from_le_bytes([w0, w1, w2, 0]) + 1,
                u32::from_le_bytes([h0, h1, h2, 0]) + 1,
            ))
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(bytes: &[u8]) -> Option<(ImageFormat, u32, u32)> {
        ImageHeader::read(bytes).map(|header| (header.format, header.width, header.height))
    }

    #[test]
    fn each_format_states_its_size() {
        let png = b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR\0\0\x02\x80\0\0\x01\xe0";
        assert_eq!(read(png), Some((ImageFormat::Png, 640, 480)));
        let gif = b"GIF89a\x80\x02\xe0\x01";
        assert_eq!(read(gif), Some((ImageFormat::Gif, 640, 480)));
        // An application segment stands before the frame.
        let jpeg = b"\xff\xd8\xff\xe0\0\x04ab\xff\xc2\0\x0b\x08\x01\xe0\x02\x80\x01";
        assert_eq!(read(jpeg), Some((ImageFormat::Jpeg, 640, 480)));
        let webp = b"RIFF\0\0\0\0WEBPVP8X\x0a\0\0\0\0\0\0\0\x7f\x02\0\xdf\x01\0";
        assert_eq!(read(webp), Some((ImageFormat::Webp, 640, 480)));
    }

    #[test]
    fn a_cut_or_empty_image_and_other_bytes_have_no_header() {
        let png = b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR\0\0\0\0\0\0\x01\xe0";
        for bytes in [
            &png[..],
            &png[..20],
            b"",
            b"%PDF-1.7",
            b"\xff\xd8\xff",
            b"\xff\xd8\xff\xda\0\x08aaaaaa",
            b"<svg xmlns='http://www.w3.org/2000/svg'/>",
        ] {
            assert_eq!(read(bytes), None);
        }
    }
}
