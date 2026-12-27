//! Single writer for Files transitions. No RPC or filesystem work runs on this thread.
//!
//! The native bindings need synchronous view IDs, immediate snapshots and rejection of a
//! link to an offline Computer. A bounded request/reply mailbox preserves that contract even
//! in a single-threaded runtime. Backpressure waits for the current transition, never I/O.

use std::sync::mpsc::{SyncSender, sync_channel};
use std::thread::{self, JoinHandle};

use super::FilesState;

type Transition = Box<dyn FnOnce(&mut FilesState) + Send>;

pub(super) struct Owner {
    commands: Option<SyncSender<Transition>>,
    thread: Option<JoinHandle<()>>,
}

impl Owner {
    #[expect(
        clippy::disallowed_methods,
        reason = "the Files owner joins its state thread on drop"
    )]
    #[expect(
        clippy::expect_used,
        reason = "the projection cannot exist without its state owner"
    )]
    pub(super) fn start(mut state: FilesState) -> Self {
        let (commands, receiver) = sync_channel::<Transition>(32);
        let runtime = tokio::runtime::Handle::try_current().ok();
        let thread = thread::Builder::new()
            .name("sigo-files-state".into())
            .spawn(move || {
                let _entered = runtime.as_ref().map(tokio::runtime::Handle::enter);
                while let Ok(transition) = receiver.recv() {
                    transition(&mut state);
                }
            })
            .expect("start the Files state owner");
        Self {
            commands: Some(commands),
            thread: Some(thread),
        }
    }

    #[expect(
        clippy::expect_used,
        reason = "the owner lives until the last projection is dropped"
    )]
    pub(super) fn apply<T: Send + 'static>(
        &self,
        operation: impl FnOnce(&mut FilesState) -> T + Send + 'static,
    ) -> T {
        let (reply, result) = sync_channel(1);
        let transition = Box::new(move |state: &mut FilesState| {
            let _ = reply.send(operation(state));
        });
        self.commands
            .as_ref()
            .expect("owner is live")
            .send(transition)
            .expect("owner takes commands");
        result.recv().expect("owner replies to each command")
    }
}

impl Drop for Owner {
    fn drop(&mut self) {
        drop(self.commands.take());
        if let Some(thread) = self.thread.take()
            && thread.thread().id() != thread::current().id()
        {
            let _ = thread.join();
        }
    }
}
