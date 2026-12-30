//! Puts the items of an album together. Telegram sends each as an update of its own with the same
//! `media_group_id`, and never says which one is the last.
//!
//! Until an album is whole its updates are not confirmed. Telegram keeps them and sends them again
//! with the next poll, so nothing of a half album is stored here, also not over a restart.

use std::{
    collections::{HashMap, hash_map::Entry},
    time::Duration,
};

use tokio::time::Instant;

use super::{api::Update, inbound};

/// How long after a poll the next one shows whether an album goes on.
pub(super) const NEXT_LOOK: Duration = Duration::from_millis(600);
/// An album is not waited for any longer than this.
const LONGEST_WAIT: Duration = Duration::from_secs(3);

#[derive(Clone, PartialEq, Eq, Hash)]
pub(super) struct AlbumId {
    pub chat: i64,
    pub group: String,
}

/// An album whose updates are not confirmed yet.
struct Open {
    items: usize,
    since: Instant,
}

/// One message as the person sent it.
pub(super) struct Arrived {
    pub update: Update,
    /// The further items, when it is an album.
    pub more: Vec<Update>,
}

pub(super) struct Batch {
    pub arrived: Vec<Arrived>,
    /// The first update that has to come again, because its album may go on.
    pub held: Option<i64>,
}

#[derive(Default)]
pub(super) struct Albums(HashMap<AlbumId, Open>);

impl Albums {
    /// Reads one poll. An album is whole when the poll brought no more of it than the one before.
    /// What comes after one that is not whole waits with it, so that the order stays.
    pub(super) fn join(&mut self, updates: Vec<Update>) -> Batch {
        let mut updates: Vec<_> = updates
            .into_iter()
            .map(|update| (inbound::album(&update), update))
            .collect();
        let whole = self.whole(updates.iter().map(|(album, _)| album.as_ref()));
        let waiting = updates.split_off(whole);
        let mut arrived: Vec<Arrived> = Vec::new();
        let mut places: HashMap<AlbumId, usize> = HashMap::new();
        for (album, update) in updates {
            let place = album.as_ref().and_then(|album| places.get(album));
            if let Some(first) = place.and_then(|place| arrived.get_mut(*place)) {
                first.more.push(update);
                continue;
            }
            if let Some(album) = album {
                places.insert(album, arrived.len());
            }
            arrived.push(Arrived {
                update,
                more: Vec::new(),
            });
        }
        Batch {
            arrived,
            held: waiting.first().map(|(_, update)| update.id),
        }
    }

    /// How many updates, from the first, hold nothing of an album that can still go on.
    fn whole<'a>(&mut self, updates: impl ExactSizeIterator<Item = Option<&'a AlbumId>>) -> usize {
        let mut whole = updates.len();
        let mut albums: HashMap<&AlbumId, Vec<usize>> = HashMap::new();
        for (place, album) in updates.enumerate() {
            if let Some(album) = album {
                albums.entry(album).or_default().push(place);
            }
        }
        self.0.retain(|album, _| albums.contains_key(album));
        for (album, places) in &albums {
            if self.goes_on(album, places.len()) {
                whole = whole.min(places.first().copied().unwrap_or(whole));
            }
        }
        // An album that reaches over that place waits too. Its items are confirmed together.
        while let Some(earlier) = albums
            .values()
            .filter(|places| places.last().is_some_and(|last| *last >= whole))
            .filter_map(|places| places.first().copied())
            .find(|first| *first < whole)
        {
            whole = earlier;
        }
        whole
    }

    fn goes_on(&mut self, album: &AlbumId, items: usize) -> bool {
        let now = Instant::now();
        match self.0.entry(album.clone()) {
            Entry::Vacant(entry) => {
                entry.insert(Open { items, since: now });
                true
            }
            Entry::Occupied(mut entry) => {
                let open = entry.get_mut();
                let more = items > open.items;
                open.items = items;
                more && now.duration_since(open.since) < LONGEST_WAIT
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn update(id: i64, chat: i64, group: Option<&str>) -> Update {
        let mut message = json!({"message_id": id, "chat": {"id": chat, "type": "private"}});
        if let Some(group) = group {
            message["media_group_id"] = json!(group);
        }
        Update {
            id,
            message: Some(message),
            my_chat_member: None,
        }
    }

    /// The updates of each message, and the one that comes again.
    fn read(albums: &mut Albums, updates: Vec<Update>) -> (Vec<Vec<i64>>, Option<i64>) {
        let batch = albums.join(updates);
        let ids = |one: &Arrived| {
            let more = one.more.iter().map(|update| update.id);
            std::iter::once(one.update.id).chain(more).collect()
        };
        (batch.arrived.iter().map(ids).collect(), batch.held)
    }

    #[tokio::test(start_paused = true)]
    async fn an_album_waits_until_a_poll_brings_no_more_of_it() {
        let mut albums = Albums::default();
        let a = |id| update(id, 9, Some("a"));
        let words = |id| update(id, 9, None);
        assert_eq!(
            read(&mut albums, vec![words(1), a(2)]),
            (vec![vec![1]], Some(2))
        );
        assert_eq!(read(&mut albums, vec![a(2), a(3)]), (vec![], Some(2)));
        let last = vec![a(2), a(3), words(4)];
        assert_eq!(read(&mut albums, last), (vec![vec![2, 3], vec![4]], None));
    }

    #[tokio::test(start_paused = true)]
    async fn an_album_that_never_ends_is_taken_after_three_seconds() {
        let mut albums = Albums::default();
        let items = |count| (1..=count).map(|id| update(id, 9, Some("a"))).collect();
        for count in 1..=3 {
            assert_eq!(read(&mut albums, items(count)), (vec![], Some(1)));
            tokio::time::advance(Duration::from_secs(1)).await;
        }
        assert_eq!(read(&mut albums, items(4)), (vec![vec![1, 2, 3, 4]], None));
    }

    /// Two people can send at the same time, and the same id means nothing across chats.
    #[tokio::test(start_paused = true)]
    async fn albums_that_overlap_are_confirmed_together() {
        let mut albums = Albums::default();
        let a = |id| update(id, 8, Some("a"));
        let b = |id| update(id, 9, Some("a"));
        assert_eq!(read(&mut albums, vec![a(1)]), (vec![], Some(1)));
        assert_eq!(
            read(&mut albums, vec![a(1), b(2)]),
            (vec![vec![1]], Some(2))
        );
        let mut albums = Albums::default();
        read(&mut albums, vec![a(1), a(3)]);
        assert_eq!(read(&mut albums, vec![a(1), b(2), a(3)]), (vec![], Some(1)));
        let all = vec![a(1), b(2), a(3)];
        assert_eq!(read(&mut albums, all), (vec![vec![1, 3], vec![2]], None));
    }
}
