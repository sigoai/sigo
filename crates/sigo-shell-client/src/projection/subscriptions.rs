use super::{
    PaletteIndexSlice, PaneChromeSlice, PaneId, SidebarBotsSlice, SidebarInboxSlice,
    SidebarSpacesSlice, SliceReceiver, SliceSlot, TabBarSlice, WaitingSlice, WindowChromeSlice,
    WorkbenchProjection,
};

impl WorkbenchProjection {
    // ---- Slice subscriptions & current snapshots ----

    #[must_use]
    pub fn window_chrome(&self) -> WindowChromeSlice {
        self.inner.window_chrome.current()
    }

    #[must_use]
    pub fn subscribe_window_chrome(&self) -> SliceReceiver<WindowChromeSlice> {
        self.inner.window_chrome.subscribe()
    }

    #[must_use]
    pub fn window_chrome_notifications(&self) -> u64 {
        self.inner.window_chrome.notification_count()
    }

    #[must_use]
    pub fn sidebar_spaces(&self) -> SidebarSpacesSlice {
        self.inner.sidebar_spaces.current()
    }

    #[must_use]
    pub fn subscribe_sidebar_spaces(&self) -> SliceReceiver<SidebarSpacesSlice> {
        self.inner.sidebar_spaces.subscribe()
    }

    #[must_use]
    pub fn sidebar_spaces_notifications(&self) -> u64 {
        self.inner.sidebar_spaces.notification_count()
    }

    #[must_use]
    pub fn sidebar_bots(&self) -> SidebarBotsSlice {
        self.inner.sidebar_bots.current()
    }

    #[must_use]
    pub fn subscribe_sidebar_bots(&self) -> SliceReceiver<SidebarBotsSlice> {
        self.inner.sidebar_bots.subscribe()
    }

    #[must_use]
    pub fn sidebar_bots_notifications(&self) -> u64 {
        self.inner.sidebar_bots.notification_count()
    }

    #[must_use]
    pub fn sidebar_inbox(&self) -> SidebarInboxSlice {
        self.inner.sidebar_inbox.current()
    }

    #[must_use]
    pub fn subscribe_sidebar_inbox(&self) -> SliceReceiver<SidebarInboxSlice> {
        self.inner.sidebar_inbox.subscribe()
    }

    #[must_use]
    pub fn sidebar_inbox_notifications(&self) -> u64 {
        self.inner.sidebar_inbox.notification_count()
    }

    /// Everything that waits for the person, and how many of it in each Place.
    #[must_use]
    pub fn waiting(&self) -> WaitingSlice {
        self.inner.waiting.current()
    }

    #[must_use]
    pub fn subscribe_waiting(&self) -> SliceReceiver<WaitingSlice> {
        self.inner.waiting.subscribe()
    }

    #[must_use]
    pub fn waiting_notifications(&self) -> u64 {
        self.inner.waiting.notification_count()
    }

    #[must_use]
    pub fn tab_bar(&self) -> TabBarSlice {
        self.inner.tab_bar.current()
    }

    #[must_use]
    pub fn subscribe_tab_bar(&self) -> SliceReceiver<TabBarSlice> {
        self.inner.tab_bar.subscribe()
    }

    #[must_use]
    pub fn tab_bar_notifications(&self) -> u64 {
        self.inner.tab_bar.notification_count()
    }

    #[must_use]
    pub fn pane_chrome(&self, pane_id: &PaneId) -> PaneChromeSlice {
        let mut guard = self
            .inner
            .pane_chromes
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        guard
            .entry(pane_id.to_owned())
            .or_insert_with(|| {
                SliceSlot::new(PaneChromeSlice {
                    pane_id: Some(pane_id.clone()),
                    ..PaneChromeSlice::default()
                })
            })
            .current()
    }

    #[must_use]
    pub fn subscribe_pane_chrome(&self, pane_id: &PaneId) -> SliceReceiver<PaneChromeSlice> {
        let mut guard = self
            .inner
            .pane_chromes
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        guard
            .entry(pane_id.to_owned())
            .or_insert_with(|| {
                SliceSlot::new(PaneChromeSlice {
                    pane_id: Some(pane_id.clone()),
                    ..PaneChromeSlice::default()
                })
            })
            .subscribe()
    }

    #[must_use]
    pub fn pane_chrome_notifications(&self, pane_id: &PaneId) -> u64 {
        let guard = self
            .inner
            .pane_chromes
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        guard.get(pane_id).map_or(0, SliceSlot::notification_count)
    }

    #[must_use]
    pub fn palette_index(&self) -> PaletteIndexSlice {
        self.inner.palette_index.current()
    }

    /// Queries the unified Rust palette index with cross-type ranking, sectioning, highlight
    /// spans, and scope projection (`SIGO-1109`).
    #[must_use]
    pub fn query_palette(
        &self,
        request: &crate::palette::PaletteQueryRequest,
    ) -> crate::palette::PaletteQueryResult {
        let index = self.inner.palette_index.current();
        crate::palette::query_palette(&index, request)
    }

    #[must_use]
    pub fn subscribe_palette_index(&self) -> SliceReceiver<PaletteIndexSlice> {
        self.inner.palette_index.subscribe()
    }

    #[must_use]
    pub fn palette_index_notifications(&self) -> u64 {
        self.inner.palette_index.notification_count()
    }
}
