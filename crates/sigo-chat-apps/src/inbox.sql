-- What a stored event still asks for (ADR-0119). The chat app forgets an event once it is stored,
-- so this is the only copy. It is cleared when the event is dealt with.
ALTER TABLE chatapp_events ADD COLUMN work TEXT CHECK (work IS NULL OR turn_id IS NULL);
CREATE INDEX chatapp_events_waiting ON chatapp_events (account_id) WHERE work IS NOT NULL;
