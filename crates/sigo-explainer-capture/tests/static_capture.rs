use std::cell::RefCell;

use sigo_explainer_capture::{CaptureError, Resource, ResourceSource, capture};
use url::Url;

#[derive(Default)]
struct Fixture {
    requests: RefCell<Vec<String>>,
}

impl ResourceSource for Fixture {
    fn fetch(&self, url: Url) -> impl Future<Output = Result<Resource, CaptureError>> {
        self.requests.borrow_mut().push(url.path().to_owned());
        let (mime, bytes): (&str, &[u8]) = match url.path() {
            "/script.js" => ("text/javascript", b"console.log('test')"),
            "/image.png" => ("image/png", b"\x89PNG\r\n\x1a\nfixture"),
            "/main.css" => (
                "text/css",
                br#"@import "font.css"; h1 { background-image: url(image.png); }"#,
            ),
            "/font.css" => (
                "text/css",
                br"@font-face { font-family: Demo; src: url(cjk.woff2); unicode-range: U+4E00-9FFF; }
                    @font-face { font-family: Demo; src: url(emoji.woff2); unicode-range: U+1F600-1F64F; }",
            ),
            "/cjk.woff2" => ("font/woff2", b"wOF2fixture"),
            _ => panic!("Unexpected resource"),
        };
        std::future::ready(Ok(Resource {
            url,
            mime: mime.to_owned(),
            bytes: bytes.to_vec(),
        }))
    }
}

#[tokio::test]
async fn seals_declared_images_and_scripts_in_the_authored_page() {
    let source = Fixture::default();
    let html = capture(
        r#"<!doctype html><h1>你好</h1>
        <img src="https://cdn.example/image.png" alt="示意">
        <script defer src="https://cdn.example/script.js"></script>"#,
        &source,
    )
    .await
    .unwrap();
    assert!(!html.contains("https://cdn.example"));
    assert!(html.contains("src=\"data:image/png;base64,iVBORw0KGgpmaXh0dXJl\""));
    assert!(html.contains("src=\"data:text/javascript;base64,Y29uc29sZS5sb2coJ3Rlc3QnKQ==\""));
    assert!(html.contains("defer=\"\""));
    assert!(html.contains("你好"));
    assert_eq!(*source.requests.borrow(), ["/image.png", "/script.js"]);
}

#[tokio::test]
async fn captures_relative_css_and_skips_fonts_outside_the_page_character_ranges() {
    let source = Fixture::default();
    let html = capture(
        r#"<!doctype html><link rel="stylesheet" media="screen" href="https://cdn.example/main.css"><h1>你好</h1>"#,
        &source,
    )
    .await
    .unwrap();
    assert!(!html.contains("cdn.example"));
    assert!(html.contains("<style media=\"screen\">"));
    assert!(html.contains("data:font/woff2;base64,d09GMmZpeHR1cmU="));
    assert!(html.contains("data:image/png;base64,iVBORw0KGgpmaXh0dXJl"));
    assert!(html.contains("unicode-range: U+4E00-9FFF"));
    assert!(!html.contains("emoji.woff2"));
    assert_eq!(
        *source.requests.borrow(),
        ["/main.css", "/font.css", "/cjk.woff2", "/image.png"]
    );
}

#[tokio::test]
async fn rejects_local_and_private_destinations_before_fetch() {
    use sigo_explainer_capture::PublicHttpSource;

    let source = PublicHttpSource::new();
    for address in [
        "127.0.0.1",
        "localhost",
        "100.64.1.8",
        "169.254.169.254",
        "192.168.1.8",
        "[::ffff:127.0.0.1]",
        "[fd00::1]",
    ] {
        let url = Url::parse(&format!("http://{address}/asset.png?token=secret")).unwrap();
        let error = source.fetch(url).await.err().unwrap().to_string();
        assert!(
            error.contains("destination is not public"),
            "{address} yielded {error}"
        );
        assert!(error.contains("/asset.png"));
        assert!(!error.contains("secret"));
    }
}

#[tokio::test]
async fn captures_inline_css_and_each_responsive_image_candidate() {
    let source = Fixture::default();
    let html = capture(
        r#"<style>.diagram{background-image:image-set("https://cdn.example/image.png" 1x)}</style>
        <picture><source srcset="https://cdn.example/image.png 2x"><img
        style="background:url(https://cdn.example/image.png)"
        srcset="data:image/png;base64,dGlueQ== 1x, https://cdn.example/image.png 2x"></picture>"#,
        &source,
    )
    .await
    .unwrap();
    assert!(!html.contains("cdn.example"));
    assert!(html.contains(
        "data:image/png;base64,dGlueQ== 1x, data:image/png;base64,iVBORw0KGgpmaXh0dXJl 2x"
    ));
    assert_eq!(*source.requests.borrow(), ["/image.png"]);
}

#[tokio::test]
async fn names_a_resource_with_bad_integrity_without_leaking_query_parameters() {
    let source = Fixture::default();
    let failure = capture(
        r#"<script src="https://cdn.example/script.js?credential=secret" integrity="sha256-wrong"></script>"#,
        &source,
    )
    .await
    .unwrap_err()
    .to_string();
    assert!(failure.contains("cdn.example/script.js"));
    assert!(failure.contains("subresource integrity mismatch"));
    assert!(!failure.contains("secret"));
}

#[tokio::test]
async fn measures_encoded_html_against_the_publication_limit() {
    struct LargeImage;
    impl ResourceSource for LargeImage {
        fn fetch(&self, url: Url) -> impl Future<Output = Result<Resource, CaptureError>> {
            std::future::ready(Ok(Resource {
                url,
                mime: "image/png".into(),
                bytes: vec![b'x'; 7 * 1024 * 1024],
            }))
        }
    }
    let error = capture(
        r#"<img src="https://cdn.example/large.png"><img src="https://cdn.example/large.png">"#,
        &LargeImage,
    )
    .await
    .unwrap_err()
    .to_string();
    assert!(error.contains("19573468 bytes"));
    assert!(error.contains("16,777,216 bytes"));
}
