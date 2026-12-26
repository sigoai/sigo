use super::{Arc, AtomicBool, Ordering, STDIN_POLL_INTERVAL, mpsc, read_timeout};

#[cfg(unix)]
pub(super) struct StdinReaderHandle {
    pub(super) rx: mpsc::Receiver<Vec<u8>>,
    stop: Arc<AtomicBool>,
    thread: Option<std::thread::JoinHandle<()>>,
}

#[cfg(unix)]
impl StdinReaderHandle {
    pub(super) fn spawn() -> Self {
        // A full queue pauses stdin reads. The reader keeps the current chunk until accepted.
        let (tx, rx) = mpsc::channel(4);
        let stop = Arc::new(AtomicBool::new(false));
        let stop_flag = Arc::clone(&stop);
        #[expect(
            clippy::disallowed_methods,
            reason = "blocking stdin reads need an OS thread; StdinReaderHandle stops and joins it on drop"
        )]
        let thread = std::thread::Builder::new()
            .name("sigo-attach-stdin".to_owned())
            .stack_size(128 * 1024)
            .spawn(move || {
                let mut buf = [0u8; 4096];
                while !stop_flag.load(Ordering::Relaxed) {
                    match read_timeout(std::io::stdin(), &mut buf, STDIN_POLL_INTERVAL) {
                        Ok(None) => {}
                        Ok(Some(0)) | Err(_) => break,
                        Ok(Some(len)) => {
                            let Some(read) = buf.get(..len) else {
                                break;
                            };
                            if tx.blocking_send(read.to_vec()).is_err() {
                                break;
                            }
                        }
                    }
                }
            })
            .ok();
        Self { rx, stop, thread }
    }
}

#[cfg(unix)]
impl Drop for StdinReaderHandle {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        // Wake a blocked sender before joining, including when the attach future is dropped.
        self.rx.close();
        if let Some(handle) = self.thread.take() {
            let _ = handle.join();
        }
    }
}
