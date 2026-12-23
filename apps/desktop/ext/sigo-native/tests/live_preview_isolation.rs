//! Isolation of a Live Preview view, in a real `WKWebView` (decision 0172, SIGO-1215).
//!
//! WebKit needs the main thread, so this target has no test harness. It answers cargo-nextest's
//! `--list` itself and runs as one test. The view modules are compiled in by path because they are
//! private to the crate. The window is far off screen and never takes the keyboard.

#[cfg(target_os = "macos")]
#[expect(
    dead_code,
    reason = "its unit tests and the Relay host run with the crate"
)]
#[path = "../src/live_preview.rs"]
mod live_preview;

#[cfg(target_os = "macos")]
#[expect(unsafe_code, reason = "the modules under test call AppKit and WebKit")]
#[path = "../src/appkit"]
mod appkit {
    #[path = "live_preview.rs"]
    pub(crate) mod live_preview;
    #[path = "webkit.rs"]
    pub(crate) mod webkit;
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.iter().any(|arg| arg == "--list") {
        if !args.iter().any(|arg| arg == "--ignored") {
            println!("preview_view_is_isolated: test");
        }
        return;
    }
    #[cfg(target_os = "macos")]
    macos::run();
}

#[cfg(target_os = "macos")]
#[expect(unsafe_code, reason = "drives AppKit and WebKit views directly")]
mod macos {
    use std::cell::RefCell;
    use std::io::{BufRead as _, BufReader, Write as _};
    use std::net::{TcpListener, TcpStream};
    use std::rc::Rc;
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    use block2::RcBlock;
    use nsh_platform_macos::objc2::rc::{Allocated, Retained};
    use nsh_platform_macos::objc2::runtime::{AnyClass, AnyObject, Bool};
    use nsh_platform_macos::objc2::{MainThreadMarker, msg_send};
    use nsh_platform_macos::objc2_foundation::{NSPoint, NSRect, NSSize, NSString};

    use crate::appkit::live_preview::{PreviewView, PreviewViewEvent};
    use crate::live_preview::{PreviewEntry, PreviewHost};

    const PAGE: &str = "<body style='margin:0'><a id=out href='https://other.example.test/x' \
        style='display:block;width:400px;height:300px'>out</a>";

    #[derive(Clone)]
    struct Request {
        path: String,
        cookie: Option<String>,
    }

    /// Answers like Host daemon: a one-time link that sets a cookie, pages it passes on, and JSON.
    struct Daemon {
        port: u16,
        seen: Arc<Mutex<Vec<Request>>>,
    }

    impl Daemon {
        fn start() -> Self {
            let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
            let port = listener.local_addr().unwrap().port();
            let seen = Arc::new(Mutex::new(Vec::new()));
            let log = Arc::clone(&seen);
            std::thread::spawn(move || {
                for stream in listener.incoming().flatten() {
                    let log = Arc::clone(&log);
                    std::thread::spawn(move || answer(stream, &log));
                }
            });
            Self { port, seen }
        }

        fn entry(&self, grant: &str) -> PreviewEntry {
            let url = format!(
                "http://127.0.0.1:{}/preview/redeem?grant={grant}",
                self.port
            );
            PreviewEntry::check(&url, &PreviewHost::ThisComputer).unwrap()
        }

        fn requests(&self, path: &str) -> Vec<Request> {
            let seen = self.seen.lock().unwrap();
            seen.iter().filter(|r| r.path == path).cloned().collect()
        }
    }

    fn answer(stream: TcpStream, log: &Mutex<Vec<Request>>) {
        let mut lines = BufReader::new(stream.try_clone().unwrap()).lines();
        let Some(Ok(first)) = lines.next() else {
            return;
        };
        let path = first.split(' ').nth(1).unwrap_or_default().to_owned();
        let cookie = lines
            .map_while(Result::ok)
            .take_while(|line| !line.is_empty())
            .find_map(|line| line.strip_prefix("Cookie: ").map(str::to_owned));
        log.lock().unwrap().push(Request {
            path: path.clone(),
            cookie,
        });
        let redirect = |cookie: &str| {
            format!("HTTP/1.1 302 Found\r\nLocation: /preview/app/s/page\r\n{cookie}")
        };
        let (head, body) = match path.as_str() {
            "/preview/redeem?grant=with-cookie" => (
                redirect("Set-Cookie: session=secret; HttpOnly; Path=/preview/app/s/\r\n"),
                "",
            ),
            "/preview/redeem?grant=no-cookie" => (redirect(""), ""),
            "/preview/app/s/page" | "/preview/app/s/next" => (
                "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nX-Sigo-Live-Preview: authenticated\r\n\
                 Content-Security-Policy: sandbox allow-scripts allow-forms allow-popups allow-downloads\r\n"
                    .to_owned(),
                PAGE,
            ),
            _ => (
                "HTTP/1.1 403 Forbidden\r\nContent-Type: application/json\r\n".to_owned(),
                r#"{"error":"preview_grant_invalid"}"#,
            ),
        };
        let _ = write!(
            &stream,
            "{head}Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
    }

    fn pump(duration: Duration) {
        let class = AnyClass::get(c"NSRunLoop").unwrap();
        let date = AnyClass::get(c"NSDate").unwrap();
        // SAFETY: main thread; both class methods return retained objects and `runUntilDate:`
        // takes a live NSDate.
        unsafe {
            let run_loop: Retained<AnyObject> = msg_send![class, currentRunLoop];
            let until: Retained<AnyObject> =
                msg_send![date, dateWithTimeIntervalSinceNow: duration.as_secs_f64()];
            let _: () = msg_send![&run_loop, runUntilDate: &*until];
        }
    }

    fn wait_for(what: &str, mut done: impl FnMut() -> bool) {
        let start = Instant::now();
        while !done() {
            assert!(
                start.elapsed() < Duration::from_secs(20),
                "timed out: {what}"
            );
            pump(Duration::from_millis(20));
        }
    }

    struct Opened {
        view: PreviewView,
        events: Rc<RefCell<Vec<PreviewViewEvent>>>,
    }

    impl Opened {
        fn new(entry: &PreviewEntry) -> Self {
            let events = Rc::new(RefCell::new(Vec::new()));
            let sink = Rc::clone(&events);
            let frame = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(400.0, 300.0));
            let mtm = MainThreadMarker::new().expect("main thread");
            let view = PreviewView::open(
                mtm,
                frame,
                entry,
                Box::new(move |event| sink.borrow_mut().push(event)),
            )
            .expect("WebKit is available");
            Self { view, events }
        }

        fn wait_loaded(&self, pages: usize) {
            wait_for("the page to load", || {
                let events = self.events.borrow();
                let loaded = |event: &&PreviewViewEvent| **event == PreviewViewEvent::PageLoaded;
                events.iter().filter(loaded).count() >= pages
            });
        }

        fn opened_in_browser(&self) -> Vec<PreviewViewEvent> {
            let events = self.events.borrow();
            let outside =
                |e: &&PreviewViewEvent| matches!(e, PreviewViewEvent::OpenInBrowser { .. });
            events.iter().filter(outside).cloned().collect()
        }

        fn web(&self) -> &AnyObject {
            self.view.view()
        }

        /// Runs `script` in the page and returns its result as text.
        fn eval(&self, script: &str) -> String {
            let result = Rc::new(RefCell::new(None));
            let sink = Rc::clone(&result);
            let done = RcBlock::new(move |value: *mut AnyObject, error: *mut AnyObject| {
                assert!(error.is_null(), "the script failed");
                let text = if value.is_null() {
                    String::new()
                } else {
                    // SAFETY: a live object from WebKit; `description` returns an NSString.
                    let text: Retained<NSString> = unsafe { msg_send![value, description] };
                    text.to_string()
                };
                *sink.borrow_mut() = Some(text);
            });
            // SAFETY: main thread; takes an NSString and a completion block and returns void.
            unsafe {
                let _: () = msg_send![
                    self.web(),
                    evaluateJavaScript: &*NSString::from_str(script),
                    completionHandler: &*done
                ];
            }
            wait_for("a script result", || result.borrow().is_some());
            result.take().unwrap()
        }

        fn data_store(&self) -> Retained<AnyObject> {
            // SAFETY: `configuration` and `websiteDataStore` return retained objects.
            unsafe {
                let config: Retained<AnyObject> = msg_send![self.web(), configuration];
                msg_send![&config, websiteDataStore]
            }
        }
    }

    /// Puts the view in a window off screen, which never becomes the key window.
    fn off_screen_window(view: &PreviewView) -> Retained<AnyObject> {
        let app_class = AnyClass::get(c"NSApplication").unwrap();
        let window_class = AnyClass::get(c"NSWindow").unwrap();
        let frame = NSRect::new(NSPoint::new(-4000.0, -4000.0), NSSize::new(400.0, 300.0));
        // SAFETY: main thread; standard NSApplication and NSWindow calls with matching types.
        // 2 = NSApplicationActivationPolicyProhibited, 0 = borderless, 2 = buffered.
        unsafe {
            let app: Retained<AnyObject> = msg_send![app_class, sharedApplication];
            let _: Bool = msg_send![&app, setActivationPolicy: 2isize];
            let alloc: Allocated<AnyObject> = msg_send![window_class, alloc];
            let window: Retained<AnyObject> = msg_send![
                alloc,
                initWithContentRect: frame,
                styleMask: 0usize,
                backing: 2usize,
                defer: Bool::NO
            ];
            let _: () = msg_send![&window, setReleasedWhenClosed: Bool::NO];
            let _: () = msg_send![&window, setContentView: view.view()];
            let _: () = msg_send![&window, orderBack: std::ptr::null::<AnyObject>()];
            window
        }
    }

    fn click(window: &AnyObject) {
        let event_class = AnyClass::get(c"NSEvent").unwrap();
        // 1 = left mouse down, 2 = left mouse up.
        for kind in [1usize, 2] {
            // SAFETY: main thread; the argument types match the NSEvent factory, and `sendEvent:`
            // takes the event it returned.
            unsafe {
                let number: isize = msg_send![window, windowNumber];
                let event: Retained<AnyObject> = msg_send![
                    event_class,
                    mouseEventWithType: kind,
                    location: NSPoint::new(100.0, 100.0),
                    modifierFlags: 0usize,
                    timestamp: 0.0f64,
                    windowNumber: number,
                    context: std::ptr::null::<AnyObject>(),
                    eventNumber: 1isize,
                    clickCount: 1isize,
                    pressure: 1.0f32
                ];
                let _: () = msg_send![window, sendEvent: &*event];
            }
        }
    }

    pub(super) fn run() {
        let daemon = Daemon::start();
        the_page_has_no_bridge_and_no_shared_data(&daemon);
        println!("ok: the page has no bridge and no shared data");
        sigo_answers_are_never_shown(&daemon);
        println!("ok: Sigo's answers are never shown");
        only_a_person_leaves_the_preview(&daemon);
        println!("ok: only a person leaves the preview");
    }

    fn the_page_has_no_bridge_and_no_shared_data(daemon: &Daemon) {
        let first = Opened::new(&daemon.entry("with-cookie"));
        first.wait_loaded(1);
        assert_eq!(
            first.eval(
                "[typeof window.sigoDesktopBridge, typeof window.__sigoDesktopBridgeDeliver, \
                 Object.keys(window.webkit?.messageHandlers ?? {}).length, \
                 typeof window.webkit?.messageHandlers?.sigoDesktopBridge].join()"
            ),
            "undefined,undefined,0,undefined"
        );
        let store = first.data_store();
        // SAFETY: `isPersistent` returns a BOOL.
        let persistent: Bool = unsafe { msg_send![&store, isPersistent] };
        assert!(!persistent.as_bool());

        // The cookie works in its own view, so its absence below means something.
        first.eval("void setTimeout(() => location.href = '/preview/app/s/next', 0)");
        first.wait_loaded(2);
        let next = daemon.requests("/preview/app/s/next");
        assert_eq!(next[0].cookie.as_deref(), Some("session=secret"));

        // Another view beside it, then one opened after it closed.
        let beside = Opened::new(&daemon.entry("no-cookie"));
        beside.wait_loaded(1);
        assert!(!std::ptr::eq(
            Retained::as_ptr(&store),
            Retained::as_ptr(&beside.data_store())
        ));
        drop((store, first, beside));
        pump(Duration::from_millis(200));
        let after = Opened::new(&daemon.entry("no-cookie"));
        after.wait_loaded(1);

        let pages = daemon.requests("/preview/app/s/page");
        let cookies: Vec<_> = pages.iter().map(|page| page.cookie.as_deref()).collect();
        assert_eq!(cookies, [Some("session=secret"), None, None]);
    }

    fn sigo_answers_are_never_shown(daemon: &Daemon) {
        let refused = Opened::new(&daemon.entry("used-up"));
        wait_for("the refusal", || !refused.events.borrow().is_empty());
        pump(Duration::from_millis(200));
        assert_eq!(
            *refused.events.borrow(),
            [PreviewViewEvent::Refused { status: 403 }]
        );
        assert_eq!(refused.eval("document.documentElement.innerText"), "");
    }

    fn only_a_person_leaves_the_preview(daemon: &Daemon) {
        let opened = Opened::new(&daemon.entry("no-cookie"));
        let window = off_screen_window(&opened.view);
        opened.wait_loaded(1);

        for script in [
            "out.click()",
            "out.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, buttons: 1 }))",
            "out.target = '_blank'; out.click(); out.target = ''",
            "location.href = 'https://other.example.test/x'",
            "window.open('https://other.example.test/x')",
            "location.href = '/api/local/session'",
        ] {
            opened.eval(&format!("void setTimeout(() => {{ {script} }}, 0)"));
            pump(Duration::from_millis(250));
            assert_eq!(opened.opened_in_browser(), [], "{script}");
        }
        assert_eq!(daemon.requests("/api/local/session").len(), 0);
        assert!(
            opened
                .eval("location.pathname")
                .ends_with("/preview/app/s/page")
        );

        click(&window);
        wait_for("the clicked link", || {
            !opened.opened_in_browser().is_empty()
        });
        assert_eq!(
            opened.opened_in_browser(),
            [PreviewViewEvent::OpenInBrowser {
                url: "https://other.example.test/x".into()
            }]
        );
        assert!(
            opened
                .eval("location.pathname")
                .ends_with("/preview/app/s/page")
        );
    }
}
