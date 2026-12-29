//! The only code that decodes an image, and the program that it runs in.
//!
//! Anybody in an allowed group can send one, and a release build aborts on a panic. So the Runtime
//! never decodes: it starts `sigo` once for each picture, one at a time for the owner and one for
//! everybody else, and a decoder that panics,
//! hangs or takes too much ends only that program (ADR-0124).

use std::io::{Cursor, Read, Write};
use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;

use image::codecs::jpeg::JpegEncoder;
use image::codecs::png::PngEncoder;
use image::metadata::Orientation;
use image::{DynamicImage, ImageDecoder, ImageEncoder, ImageReader, Limits};
use serde::{Deserialize, Serialize};
use sigo_types::BoxFuture;
use sigo_types::image::{ImageFormat, ImageHeader};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::{Child, Command};
use tokio::sync::Semaphore;

/// Makes `sigo` read one picture from its standard input.
pub const PICTURE_WORKER_ARGUMENT: &str = "--internal-read-picture";

const MAX_PIXELS: u64 = 50_000_000;
/// 50 megapixels with four channels of 16 bits.
const MAX_DECODED_BYTES: u64 = 400_000_000;
const PREVIEW_SIDE: u32 = 512;
const PREVIEW_QUALITY: u8 = 85;
/// What the form for a model takes at most: providers refuse a picture of 5 MB, which this is in the
/// base64 of a request.
const MODEL_SIDE: u32 = 2_000;
const MAX_MODEL_BYTES: usize = 3_932_160;
/// Letters stay sharp in it.
const MODEL_QUALITY: u8 = 90;
/// A larger one is left out. It would count against what a model takes, and no camera or screen has it.
const MAX_PROFILE_BYTES: usize = 512 * 1024;
/// For one picture, without the ones before it.
const TIME_LIMIT: Duration = Duration::from_secs(20);
/// Far more than the two smaller forms can take.
const MAX_ANSWER_BYTES: u64 = 8 * 1024 * 1024;

/// An image that Sigo decoded, in the size that a person sees.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Picture {
    pub format: ImageFormat,
    pub width: u32,
    pub height: u32,
    pub preview: Preview,
    pub for_model: ForModel,
}

/// At most 512 pixels on its longer side, without the metadata of a camera.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Preview(pub Vec<u8>);

/// At most 2,000 pixels on its longer side and 3.75 MiB, without the metadata of a camera.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ForModel(pub Vec<u8>);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, thiserror::Error)]
#[serde(rename_all = "snake_case")]
pub enum PictureRefusal {
    #[error("This is not a PNG, JPEG, GIF or WebP image.")]
    NotAnImage,
    #[error("This image has more than 50 megapixels.")]
    TooManyPixels,
    /// It is broken, or decoding it ran over a bound.
    #[error("I could not open that picture. Send it again.")]
    CannotOpen,
}

/// Reads pictures away from the thread that serves the Runtime.
pub trait PicturePort: Send + Sync {
    /// The outer error says nothing about the picture: nobody looked at it, and another try can.
    fn read<'a>(
        &'a self,
        bytes: &'a [u8],
        from: PictureFrom,
    ) -> BoxFuture<'a, std::io::Result<PictureRead>>;
}

/// Whose conversation a picture came to. The owner's do not wait behind those of a group, where
/// anybody can send one that takes long.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PictureFrom {
    Owner,
    Outside,
}

pub type PictureRead = Result<Picture, PictureRefusal>;

/// Decodes `bytes` on the calling thread. Only a program that may end with them calls it.
pub fn prepare_picture(bytes: &[u8]) -> Result<Picture, PictureRefusal> {
    let header = ImageHeader::read(bytes).ok_or(PictureRefusal::NotAnImage)?;
    if header.pixels() > MAX_PIXELS {
        return Err(PictureRefusal::TooManyPixels);
    }
    decode(bytes, header.format).map_err(|error| {
        tracing::debug!(%error, "A picture could not be decoded");
        PictureRefusal::CannotOpen
    })
}

fn decode(bytes: &[u8], format: ImageFormat) -> image::ImageResult<Picture> {
    let mut reader = ImageReader::with_format(
        Cursor::new(bytes),
        match format {
            ImageFormat::Png => image::ImageFormat::Png,
            ImageFormat::Jpeg => image::ImageFormat::Jpeg,
            ImageFormat::Gif => image::ImageFormat::Gif,
            ImageFormat::Webp => image::ImageFormat::WebP,
        },
    );
    let mut limits = Limits::default();
    limits.max_alloc = Some(MAX_DECODED_BYTES);
    reader.limits(limits);
    let mut decoder = reader.into_decoder()?;
    let (width, height) = decoder.dimensions();
    // The header that was checked can state less than the picture inside.
    if u64::from(width) * u64::from(height) > MAX_PIXELS
        || decoder.total_bytes() > MAX_DECODED_BYTES
    {
        return Err(image::ImageError::Limits(
            image::error::LimitError::from_kind(image::error::LimitErrorKind::DimensionError),
        ));
    }
    let orientation = decoder.orientation().unwrap_or(Orientation::NoTransforms);
    // It describes the colours, and only those of the three channels that are written again.
    let profile = decoder.icc_profile().ok().flatten().filter(|profile| {
        profile.len() <= MAX_PROFILE_BYTES && writes_as_read(decoder.original_color_type())
    });
    let decoded = DynamicImage::from_decoder(decoder)?;
    let mut seen = shrink(decoded, MODEL_SIDE);
    seen.apply_orientation(orientation);
    let preview = encode(
        &shrink(seen.clone(), PREVIEW_SIDE),
        profile.as_deref(),
        PREVIEW_QUALITY,
    )?;
    let for_model = encode_for_model(seen, format, profile.as_deref())?;
    let (width, height) = if turns(orientation) {
        (height, width)
    } else {
        (width, height)
    };
    Ok(Picture {
        format,
        width,
        height,
        preview: Preview(preview),
        for_model: ForModel(for_model),
    })
}

fn writes_as_read(color: image::ExtendedColorType) -> bool {
    use image::ExtendedColorType::{Rgb8, Rgb16, Rgba8, Rgba16};
    matches!(color, Rgb8 | Rgb16 | Rgba8 | Rgba16)
}

fn turns(orientation: Orientation) -> bool {
    matches!(
        orientation,
        Orientation::Rotate90
            | Orientation::Rotate270
            | Orientation::Rotate90FlipH
            | Orientation::Rotate270FlipH
    )
}

/// Every pixel counts for as much as a person sees of it, so nothing can hide in the ones that are
/// left out or transparent.
fn shrink(image: DynamicImage, side: u32) -> DynamicImage {
    let fits = image.width() <= side && image.height() <= side;
    if !image.color().has_alpha() {
        let image = if fits {
            image
        } else {
            image.thumbnail(side, side)
        };
        return image.into_rgb8().into();
    }
    let mut pixels = image.into_rgba8();
    if fits {
        return pixels.into();
    }
    for pixel in pixels.pixels_mut() {
        let [red, green, blue, alpha] = pixel.0;
        let seen = |channel: u8| scaled(channel, alpha, 255);
        pixel.0 = [seen(red), seen(green), seen(blue), alpha];
    }
    let mut small = DynamicImage::from(pixels)
        .thumbnail(side, side)
        .into_rgba8();
    for pixel in small.pixels_mut() {
        let [red, green, blue, alpha] = pixel.0;
        let shown = |channel: u8| scaled(channel, 255, alpha);
        pixel.0 = [shown(red), shown(green), shown(blue), alpha];
    }
    small.into()
}

/// `value * by / of`, rounded, and nothing of nothing.
fn scaled(value: u8, by: u8, of: u8) -> u8 {
    let (value, by, of) = (u16::from(value), u16::from(by), u16::from(of));
    let scaled = (value * by + of / 2).checked_div(of).unwrap_or(0);
    u8::try_from(scaled).unwrap_or(u8::MAX)
}

/// A screenshot stays exact when that fits. What does not fit is made smaller until it does.
fn encode_for_model(
    mut image: DynamicImage,
    format: ImageFormat,
    profile: Option<&[u8]>,
) -> image::ImageResult<Vec<u8>> {
    loop {
        if format != ImageFormat::Jpeg && !image.color().has_alpha() {
            let exact = encode_png(&image, profile)?;
            if exact.len() <= MAX_MODEL_BYTES {
                return Ok(exact);
            }
        }
        let bytes = encode(&image, profile, MODEL_QUALITY)?;
        if bytes.len() <= MAX_MODEL_BYTES {
            return Ok(bytes);
        }
        // The bytes go with the area, so one more round is nearly always enough. A round starts with
        // fewer of them than the one before.
        let thousandths = (MAX_MODEL_BYTES * 900_000 / bytes.len()).isqrt();
        let side = image.width().max(image.height()) as usize * thousandths / 1_000;
        image = shrink(image, u32::try_from(side).unwrap_or(MODEL_SIDE));
    }
}

fn encode(
    image: &DynamicImage,
    profile: Option<&[u8]>,
    quality: u8,
) -> image::ImageResult<Vec<u8>> {
    if image.color().has_alpha() {
        return encode_png(image, profile);
    }
    let mut out = Vec::new();
    let encoder = JpegEncoder::new_with_quality(&mut out, quality);
    write(encoder, image, profile)?;
    Ok(out)
}

fn encode_png(image: &DynamicImage, profile: Option<&[u8]>) -> image::ImageResult<Vec<u8>> {
    let mut out = Vec::new();
    write(PngEncoder::new(&mut out), image, profile)?;
    Ok(out)
}

fn write(
    mut encoder: impl ImageEncoder,
    image: &DynamicImage,
    profile: Option<&[u8]>,
) -> image::ImageResult<()> {
    if let Some(profile) = profile {
        // Without it the colours are only a little off.
        let _ = encoder.set_icc_profile(profile.to_vec());
    }
    image.write_with_encoder(encoder)
}

/// The first line that the program answers with. The preview follows it, and then the form for a model.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Answer {
    Picture {
        format: ImageFormat,
        width: u32,
        height: u32,
        preview_size: usize,
    },
    Refused(PictureRefusal),
}

/// The program behind [`PICTURE_WORKER_ARGUMENT`]. Returns its exit code.
pub fn run_picture_worker() -> i32 {
    let mut bytes = Vec::new();
    let limit = super::MAX_ATTACHMENT_BYTES as u64;
    if std::io::stdin()
        .take(limit)
        .read_to_end(&mut bytes)
        .is_err()
    {
        return 1;
    }
    let (answer, forms) = match prepare_picture(&bytes) {
        Ok(picture) => (
            Answer::Picture {
                format: picture.format,
                width: picture.width,
                height: picture.height,
                preview_size: picture.preview.0.len(),
            },
            [picture.preview.0, picture.for_model.0].concat(),
        ),
        Err(refusal) => (Answer::Refused(refusal), Vec::new()),
    };
    let Ok(mut out) = serde_json::to_vec(&answer) else {
        return 1;
    };
    out.push(b'\n');
    out.extend(forms);
    i32::from(std::io::stdout().write_all(&out).is_err())
}

/// Starts `program` for each picture.
pub(crate) struct ProgramPictures {
    /// `None` for the running program.
    program: Option<PathBuf>,
    /// One at a time for the owner and one for everybody else, so that the memory of two is all that
    /// pictures take.
    for_owner: Semaphore,
    for_outside: Semaphore,
    time_limit: Duration,
}

impl ProgramPictures {
    pub(crate) fn new(program: Option<PathBuf>) -> Self {
        Self {
            program,
            for_owner: Semaphore::new(1),
            for_outside: Semaphore::new(1),
            time_limit: TIME_LIMIT,
        }
    }

    fn start(&self) -> std::io::Result<Child> {
        let program = match &self.program {
            Some(program) => program.clone(),
            None => std::env::current_exe()?,
        };
        Command::new(program)
            .arg(PICTURE_WORKER_ARGUMENT)
            .env_clear()
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
    }

    async fn ask(mut child: Child, bytes: &[u8]) -> std::io::Result<Vec<u8>> {
        let (Some(mut stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
            return Err(std::io::ErrorKind::BrokenPipe.into());
        };
        let send = async move {
            stdin.write_all(bytes).await?;
            stdin.shutdown().await
        };
        let mut answer = Vec::new();
        let mut stdout = stdout.take(MAX_ANSWER_BYTES);
        let (sent, read) = tokio::join!(send, stdout.read_to_end(&mut answer));
        sent?;
        read?;
        if child.wait().await?.success() {
            Ok(answer)
        } else {
            Err(std::io::Error::other("the program ended early"))
        }
    }
}

fn read_answer(answer: &[u8]) -> Option<PictureRead> {
    let end = answer.iter().position(|&byte| byte == b'\n')?;
    let (line, forms) = answer.split_at_checked(end)?;
    Some(match serde_json::from_slice(line).ok()? {
        Answer::Refused(refusal) => Err(refusal),
        Answer::Picture {
            format,
            width,
            height,
            preview_size,
        } => {
            let (preview, for_model) = forms.get(1..)?.split_at_checked(preview_size)?;
            Ok(Picture {
                format,
                width,
                height,
                preview: Preview(preview.to_vec()),
                for_model: ForModel(for_model.to_vec()),
            })
        }
    })
}

impl PicturePort for ProgramPictures {
    fn read<'a>(
        &'a self,
        bytes: &'a [u8],
        from: PictureFrom,
    ) -> BoxFuture<'a, std::io::Result<PictureRead>> {
        Box::pin(async move {
            // What the header already refuses needs no program.
            let Some(header) = ImageHeader::read(bytes) else {
                return Ok(Err(PictureRefusal::NotAnImage));
            };
            if header.pixels() > MAX_PIXELS {
                return Ok(Err(PictureRefusal::TooManyPixels));
            }
            let turn = match from {
                PictureFrom::Owner => &self.for_owner,
                PictureFrom::Outside => &self.for_outside,
            };
            let _turn = turn.acquire().await.map_err(std::io::Error::other)?;
            let answer = Self::ask(self.start()?, bytes);
            let answer = match tokio::time::timeout(self.time_limit, answer).await {
                Ok(Ok(answer)) => read_answer(&answer),
                Ok(Err(error)) => {
                    tracing::warn!(%error, "A picture could not be read");
                    None
                }
                Err(_) => {
                    tracing::warn!("Reading a picture took too long");
                    None
                }
            };
            Ok(answer.unwrap_or(Err(PictureRefusal::CannotOpen)))
        })
    }
}

#[cfg(test)]
mod tests {
    use image::{Rgb, RgbImage, Rgba, RgbaImage};

    use super::*;

    fn encoded(image: impl Into<DynamicImage>, format: image::ImageFormat) -> Vec<u8> {
        let mut out = Cursor::new(Vec::new());
        image.into().write_to(&mut out, format).unwrap();
        out.into_inner()
    }

    fn small(picture: &Picture) -> DynamicImage {
        image::load_from_memory(&picture.preview.0).unwrap()
    }

    #[test]
    fn each_format_becomes_a_picture_with_a_small_preview() {
        let image = RgbImage::from_pixel(1200, 300, Rgb([200, 30, 30]));
        for (format, name) in [
            (ImageFormat::Png, image::ImageFormat::Png),
            (ImageFormat::Jpeg, image::ImageFormat::Jpeg),
            (ImageFormat::Gif, image::ImageFormat::Gif),
            (ImageFormat::Webp, image::ImageFormat::WebP),
        ] {
            let picture = prepare_picture(&encoded(image.clone(), name)).unwrap();
            assert_eq!(picture.format, format);
            assert_eq!((picture.width, picture.height), (1200, 300));
            let preview = small(&picture);
            assert_eq!((preview.width(), preview.height()), (512, 128));
            let Rgb([red, green, _]) = *preview.to_rgb8().get_pixel(256, 64);
            assert!(red > 190 && green < 45, "{format:?}: {red} {green}");
        }
        let tiny = encoded(RgbImage::new(3, 2), image::ImageFormat::Png);
        let picture = prepare_picture(&tiny).unwrap();
        assert_eq!((small(&picture).width(), small(&picture).height()), (3, 2));
    }

    #[test]
    fn a_preview_shows_the_average_and_no_hidden_colour() {
        // Lines of one pixel, which a sampled preview would show as one of the two colours.
        let lines = RgbImage::from_fn(
            1024,
            1024,
            |x, _| Rgb([if x % 2 == 0 { 255 } else { 0 }; 3]),
        );
        let picture = prepare_picture(&encoded(lines, image::ImageFormat::Png)).unwrap();
        let Rgb([gray, ..]) = *small(&picture).to_rgb8().get_pixel(100, 100);
        assert!((120..=135).contains(&gray), "{gray}");
        // Red in the pixels that nobody sees.
        let hidden = RgbaImage::from_fn(1024, 1024, |x, _| {
            Rgba(if x % 2 == 0 {
                [255, 0, 0, 0]
            } else {
                [0, 0, 255, 255]
            })
        });
        let picture = prepare_picture(&encoded(hidden, image::ImageFormat::Png)).unwrap();
        let Rgba([red, _, blue, alpha]) = *small(&picture).to_rgba8().get_pixel(100, 100);
        assert_eq!((red, blue), (0, 255));
        assert!((126..=129).contains(&alpha), "{alpha}");
    }

    /// A camera writes how it was held beside the pixels.
    #[test]
    fn a_photo_is_as_large_as_a_person_sees_it() {
        let jpeg = encoded(RgbImage::new(40, 20), image::ImageFormat::Jpeg);
        let tiff = b"Exif\0\0MM\0\x2a\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0\x06\0\0\0\0\0\0";
        let mut turned = jpeg[..2].to_vec();
        turned.extend([0xff, 0xe1]);
        turned.extend(u16::try_from(tiff.len() + 2).unwrap().to_be_bytes());
        turned.extend(tiff);
        turned.extend(&jpeg[2..]);
        let picture = prepare_picture(&turned).unwrap();
        assert_eq!((picture.width, picture.height), (20, 40));
        assert_eq!(
            (small(&picture).width(), small(&picture).height()),
            (20, 40)
        );
        for form in [&picture.preview.0, &picture.for_model.0] {
            assert!(!form.windows(4).any(|bytes| bytes == b"Exif"));
        }
        let given = image::load_from_memory(&picture.for_model.0).unwrap();
        assert_eq!((given.width(), given.height()), (20, 40));
    }

    /// Bytes that no encoder makes smaller.
    fn noise(width: u32, height: u32) -> Vec<u8> {
        let mut state = 1_u32;
        let bytes = std::iter::repeat_with(|| {
            state ^= state << 13;
            state ^= state >> 17;
            state ^= state << 5;
            state.to_le_bytes()[0]
        });
        bytes.take((width * height * 4) as usize).collect()
    }

    #[test]
    fn a_model_gets_at_most_2000_pixels_and_3_75_mib() {
        // A screenshot stays exact, with its letters.
        let screenshot =
            RgbImage::from_fn(2400, 1200, |x, _| Rgb([if x < 1200 { 9 } else { 240 }; 3]));
        let picture = prepare_picture(&encoded(screenshot, image::ImageFormat::Png)).unwrap();
        let given = &picture.for_model.0;
        assert_eq!(ImageHeader::read(given).unwrap().format, ImageFormat::Png);
        let given = image::load_from_memory(given).unwrap().into_rgb8();
        assert_eq!(given.dimensions(), (2000, 1000));
        assert_eq!(given.get_pixel(10, 10), &Rgb([9; 3]));

        let see_through = RgbaImage::from_raw(1800, 1800, noise(1800, 1800)).unwrap();
        let png = encoded(see_through, image::ImageFormat::Png);
        assert!(png.len() > 12 * 1024 * 1024, "{}", png.len());
        let picture = prepare_picture(&png).unwrap();
        assert!(picture.for_model.0.len() <= MAX_MODEL_BYTES);
        let given = image::load_from_memory(&picture.for_model.0).unwrap();
        assert!(
            given.color().has_alpha() && given.width() >= 900,
            "{}",
            given.width()
        );
    }

    #[test]
    fn other_bytes_broken_pictures_and_huge_ones_are_refused() {
        let png = encoded(RgbImage::new(64, 64), image::ImageFormat::Png);
        assert_eq!(
            prepare_picture(b"%PDF-1.7"),
            Err(PictureRefusal::NotAnImage)
        );
        let half = &png[..png.len() / 2];
        assert_eq!(prepare_picture(half), Err(PictureRefusal::CannotOpen));
        let mut huge = png.clone();
        huge[16..24].copy_from_slice(&[0, 0, 0x20, 0, 0, 0, 0x20, 0]);
        assert_eq!(prepare_picture(&huge), Err(PictureRefusal::TooManyPixels));
        // The canvas is small, and the frame inside states 16383 by 16383.
        let webp = b"RIFF\x1e\0\0\0WEBPVP8X\x0a\0\0\0\0\0\0\0\0\0\0\0\0\0VP8L\0\0\0\0";
        assert_eq!(prepare_picture(webp), Err(PictureRefusal::CannotOpen));
    }

    fn program(script: &str) -> (PathBuf, ProgramPictures) {
        use std::os::unix::fs::PermissionsExt;
        let path = std::env::temp_dir().join(format!("sigo-picture-{}", uuid::Uuid::new_v4()));
        std::fs::write(&path, format!("#!/bin/sh\n{script}\n")).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).unwrap();
        (path.clone(), ProgramPictures::new(Some(path)))
    }

    #[tokio::test]
    async fn a_program_that_dies_or_talks_nonsense_refuses_only_its_picture() {
        let png = encoded(RgbImage::new(64, 64), image::ImageFormat::Png);
        for script in [
            "kill -ABRT $$",
            "/bin/cat > /dev/null; echo nonsense",
            "exit 0",
        ] {
            let (path, pictures) = program(script);
            let read = pictures.read(&png, PictureFrom::Owner).await.unwrap();
            assert_eq!(read, Err(PictureRefusal::CannotOpen), "{script}");
            std::fs::remove_file(path).unwrap();
        }
        let (path, pictures) = program(
            r#"/bin/cat > /dev/null; printf '{"picture":{"format":"png","width":64,"height":32,"preview_size":5}}\nsmallmodel'"#,
        );
        let picture = pictures
            .read(&png, PictureFrom::Owner)
            .await
            .unwrap()
            .unwrap();
        assert_eq!((picture.width, picture.height), (64, 32));
        assert_eq!(picture.preview, Preview(b"small".to_vec()));
        assert_eq!(picture.for_model, ForModel(b"model".to_vec()));
        std::fs::remove_file(path).unwrap();
    }

    #[tokio::test]
    async fn a_picture_that_takes_too_long_is_given_up() {
        let png = encoded(RgbImage::new(64, 64), image::ImageFormat::Png);
        let (path, mut pictures) = program("exec /bin/sleep 600");
        pictures.time_limit = Duration::from_millis(200);
        let read = pictures.read(&png, PictureFrom::Outside).await.unwrap();
        assert_eq!(read, Err(PictureRefusal::CannotOpen));
        std::fs::remove_file(path).unwrap();
    }

    /// As after an update that moved the program away while the Runtime runs.
    #[tokio::test]
    async fn a_program_that_does_not_start_says_nothing_about_the_picture() {
        let png = encoded(RgbImage::new(64, 64), image::ImageFormat::Png);
        let (path, pictures) = program("exit 0");
        std::fs::remove_file(&path).unwrap();
        let read = pictures.read(&png, PictureFrom::Owner).await;
        assert_eq!(read.unwrap_err().kind(), std::io::ErrorKind::NotFound);
        // What needs no program is known without it.
        let read = pictures
            .read(b"%PDF-1.7", PictureFrom::Owner)
            .await
            .unwrap();
        assert_eq!(read, Err(PictureRefusal::NotAnImage));
    }

    #[tokio::test]
    async fn a_picture_of_the_owner_does_not_wait_behind_a_slow_one_of_a_group() {
        let png = encoded(RgbImage::new(64, 64), image::ImageFormat::Png);
        let slow = [png.as_slice(), b"slow"].concat();
        let (path, pictures) = program("/usr/bin/grep -aq slow && exec /bin/sleep 600; echo no");
        let mut group = pictures.read(&slow, PictureFrom::Outside);
        let mut owner = pictures.read(&png, PictureFrom::Owner);
        tokio::select! {
            biased;
            _ = &mut group => panic!("the slow one is through"),
            read = &mut owner => assert_eq!(read.unwrap(), Err(PictureRefusal::CannotOpen)),
        }
        std::fs::remove_file(path).unwrap();
    }
}
