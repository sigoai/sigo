//! A restored rail follows its core and scene until it can name a Space.

use super::{Arc, CancellationToken, Duration, FilesProjection, FilesTarget, SpaceId};
use sigo_environment_client::ConnectedCoreHandle;
use sigo_layout_client::{LayoutSceneView, resolve_target_from_scene};
use tokio::sync::watch;

const RESTORE_WAIT: Duration = Duration::from_secs(5);

pub struct RailSource {
    pub core: watch::Receiver<Option<ConnectedCoreHandle>>,
    pub scene: Option<watch::Receiver<Option<LayoutSceneView>>>,
}

impl RailSource {
    fn target(&self) -> Option<FilesTarget> {
        let core = self.core.borrow();
        let core = core.as_ref()?;
        FilesTarget::new(core.environment_id.clone(), core.core_id.clone()).ok()
    }

    fn open(&self, projection: &Arc<FilesProjection>, space_id: Option<&SpaceId>) -> bool {
        let Some(target) = self.target() else {
            return false;
        };
        let scene = self.scene.as_ref().and_then(|scene| scene.borrow().clone());
        let space = scene
            .as_ref()
            .and_then(|scene| {
                resolve_target_from_scene(scene, target.environment_id(), target.core_id(), None)
                    .map(|root| root.space_id)
            })
            .or_else(|| space_id.cloned())
            .or_else(|| {
                scene
                    .filter(|scene| &scene.core_id == target.core_id())?
                    .active_space_id
            });
        let Some(space) = space else { return false };
        projection.open_rail(&target, &space);
        true
    }
}

impl FilesProjection {
    /// Opens or closes the Files right rail.
    ///
    /// The rail shows the selected core's Space; `space_id` is used only when no focused pane
    /// names one. Without a selected core it opens offline and loads once there is one.
    pub fn set_rail_open(
        self: &Arc<Self>,
        open: bool,
        space_id: Option<SpaceId>,
        source: RailSource,
    ) {
        let wait = self.renew_rail_wait();
        if !open {
            self.close_rail();
            return;
        }
        if source.open(self, space_id.as_ref()) {
            return;
        }
        self.open_rail_offline(source.target().as_ref());
        self.open_rail_once_possible(source, space_id, wait, None);
    }

    /// Opens the rail that was open when the app quit. The core and its Spaces come later, so the
    /// rail shows that it loads until there is a Space to show, or until that takes too long.
    pub fn restore_rail(self: &Arc<Self>, source: RailSource) {
        let wait = self.renew_rail_wait();
        self.open_rail_loading();
        self.open_rail_once_possible(source, None, wait, Some(RESTORE_WAIT));
    }

    /// Tries again whenever the selected core or the layout changes, until the rail opens. After
    /// `offline_after` it counts as offline meanwhile.
    fn open_rail_once_possible(
        self: &Arc<Self>,
        mut source: RailSource,
        space_id: Option<SpaceId>,
        wait: CancellationToken,
        mut offline_after: Option<Duration>,
    ) {
        let this = Arc::clone(self);
        self.connector.spawn(Box::pin(async move {
            let started = tokio::time::Instant::now();
            loop {
                source.core.borrow_and_update();
                if let Some(scene) = &mut source.scene {
                    scene.borrow_and_update();
                }
                if wait.is_cancelled() || source.open(&this, space_id.as_ref()) {
                    return;
                }
                let scene_changed = async {
                    match &mut source.scene {
                        Some(scene) => scene.changed().await,
                        None => std::future::pending().await,
                    }
                };
                let too_long = async {
                    match offline_after {
                        Some(limit) => tokio::time::sleep_until(started + limit).await,
                        None => std::future::pending().await,
                    }
                };
                let changed = tokio::select! {
                    biased;
                    () = wait.cancelled() => return,
                    () = too_long => {
                        offline_after = None;
                        this.open_rail_offline(source.target().as_ref());
                        continue;
                    }
                    changed = source.core.changed() => changed,
                    changed = scene_changed => changed,
                };
                if changed.is_err() {
                    return;
                }
            }
        }));
    }

    fn renew_rail_wait(&self) -> CancellationToken {
        let wait = self.shutdown.child_token();
        self.rail_wait.send_replace(wait.clone()).cancel();
        wait
    }
}
